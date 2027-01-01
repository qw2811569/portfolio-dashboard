// @ts-check
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRINT_PAYLOAD_KEY_PREFIX,
  PRINT_PAYLOAD_TTL_MS,
  PRINT_PAYLOAD_SCHEMA_VERSION,
  buildAccountabilityDigest,
  buildIndustryAllocation,
  buildThemeSections,
  normalizeDailyPrintPayload,
  pickTopHolding,
  computeThemeReturnPct,
  formatSignedPctForNarrative,
  isPrintableDailyReport,
  normalizeCutoffDateKey,
  pruneExpiredPrintPayloads,
  pruneOldestPrintPayloads,
  resolvePdfExportErrorMessage,
  sumHoldingsMarketValue,
  summarizeChangeCounts,
  writeDailyPrintPayload,
} from '../../src/lib/dailyPrintPayload.js'
import { readDayValuation, tagDayQuotes } from '../../src/lib/dayValuation.js'

/**
 * In-memory localStorage stand-in. Lets a single test seed multiple
 * keys (incl. corrupt ones) without depending on jsdom.
 */
function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    get length() {
      return store.size
    },
    key(i) {
      return Array.from(store.keys())[i] ?? null
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null
    },
    setItem(k, v) {
      store.set(k, String(v))
    },
    removeItem(k) {
      store.delete(k)
    },
    clear() {
      store.clear()
    },
  }
}

const SAMPLE_REPORT = {
  id: 'daily-2026-05-07',
  date: '2026/05/07',
  time: '15:00',
  totalTodayPnl: 5170,
  analysisStage: 't1-confirmed',
  analysisStageLabel: '資料確認版',
  analysisStatus: 'succeeded',
  analysisVersion: 2,
  finmindConfirmation: { status: 'confirmed', expectedMarketDate: '2026-05-07', pendingCodes: [] },
  aiInsight: '今日重點：警示集中在 2330 + 2454。',
  stockSignalMeta: {
    contractEnabled: true,
    targetCount: 2,
    validCount: 2,
    source: 'ai-stock-signals',
  },
  stockBreakdownRows: [
    { code: '2330', name: '台積電', signal: '順風 · 加碼有理', rowKind: 'ai', aiStatus: 'ok' },
    { code: '2454', name: '聯發科', signal: '逆風 · 留意停損', rowKind: 'ai', aiStatus: 'ok' },
  ],
  changes: [
    { code: '2330', name: '台積電', price: 990, changePct: 4.2, todayPnl: 4200, type: '股票' },
    { code: '2454', name: '聯發科', price: 1255, changePct: -3.5, todayPnl: -90, type: '股票' },
    { code: '2603', name: '長榮', price: 169, changePct: 2.5, todayPnl: 450, type: '股票' },
  ],
  anomalies: [{ code: '2330', changePct: 4.2 }],
  eventCorrelations: [],
  eventAssessments: [],
  needsReview: [],
  tomorrowActionCard: { title: '明日動作卡', immediateActions: [] },
}

const SAMPLE_HOLDINGS = [
  { code: '2330', name: '台積電', industry: '半導體' },
  { code: '2454', name: '聯發科', industry: '半導體' },
  { code: '2603', name: '長榮', industry: '航運' },
  { code: '2882', name: '國泰金' /* no industry on this row */ },
]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('formatSignedPctForNarrative · rounds-to-zero has no misleading sign (SWEEP-20 #34)', () => {
  it('renders a tiny magnitude that rounds to zero as "0.00%", never "-0.00%"', () => {
    expect(formatSignedPctForNarrative(-0.001)).toBe('0.00%') // was "-0.00%"
    expect(formatSignedPctForNarrative(-0.004)).toBe('0.00%')
    expect(formatSignedPctForNarrative(0.001)).toBe('0.00%') // was "+0.00%"
    expect(formatSignedPctForNarrative(0)).toBe('0.00%')
    expect(formatSignedPctForNarrative(-0)).toBe('0.00%') // true negative zero
  })

  it('keeps the sign for real magnitudes', () => {
    expect(formatSignedPctForNarrative(2.5)).toBe('+2.50%')
    expect(formatSignedPctForNarrative(-2.5)).toBe('-2.50%')
    expect(formatSignedPctForNarrative(0.01)).toBe('+0.01%')
    expect(formatSignedPctForNarrative(-0.01)).toBe('-0.01%')
  })

  it('returns the placeholder for a non-finite / missing / blank value', () => {
    expect(formatSignedPctForNarrative(null)).toBe('--')
    expect(formatSignedPctForNarrative(undefined)).toBe('--')
    expect(formatSignedPctForNarrative(Number.NaN)).toBe('--')
    expect(formatSignedPctForNarrative('abc')).toBe('--')
    expect(formatSignedPctForNarrative('')).toBe('--') // blank string (Number('')===0 trap)
    expect(formatSignedPctForNarrative('   ')).toBe('--') // whitespace-only
  })
})

describe('computeThemeReturnPct · all-missing group is unknown, not 0 (SWEEP-20 #34 R2)', () => {
  it('returns null when NO row has a resolvable changePct (was fabricated 0)', () => {
    expect(
      computeThemeReturnPct([
        { changePct: null, qty: 10, price: 0 },
        { changePct: undefined, qty: 5, price: 0 },
        { changePct: 'N/A', qty: 3, price: 0 },
      ])
    ).toBeNull()
    // → narrative renders "群平均報酬 --" instead of a fabricated "群平均報酬 0.00%".
    expect(formatSignedPctForNarrative(computeThemeReturnPct([{ changePct: null }]))).toBe('--')
  })

  it('still averages when at least one row has a real changePct', () => {
    // equal-weight (no positive today-pnl weight): (2 + 4) / 2 = 3
    expect(computeThemeReturnPct([{ changePct: 2 }, { changePct: 4 }, { changePct: null }])).toBe(3)
  })

  it('returns null for an empty group', () => {
    expect(computeThemeReturnPct([])).toBeNull()
  })

  it('integration: buildThemeSections renders 群平均報酬 -- (groupReturnPct null) for an all-missing group', () => {
    // Build rows inline (the row() helper coerces changePct ?? 0) so changePct is genuinely null. Non-zero
    // todayPnl keeps the section; every row missing changePct → computeThemeReturnPct → null → '--'.
    const missingRow = (code, name) => ({
      code,
      name,
      industry: '其他',
      industryGroup: 'ai_semi',
      changePct: null,
      todayPnl: 4200,
      cumulativePnl: 9000,
      daysHeld: null,
    })
    const sections = buildThemeSections(
      [missingRow('2330', '台積電'), missingRow('2454', '聯發科')],
      {}
    )
    expect(sections).toHaveLength(1)
    expect(sections[0].groupReturnPct).toBeNull()
    expect(sections[0].narrative).toContain('群平均報酬 --')
    expect(sections[0].narrative).not.toContain('群平均報酬 0.00%')
  })
})

describe('dailyPrintPayload · v2 handoff §3.7 bridge', () => {
  describe('normalizeDailyPrintPayload', () => {
    it('produces a stable, schema-versioned payload with derived top contributors and grouped holdings', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: SAMPLE_REPORT,
        portfolioName: '小奎主要投資',
        totalVal: 1234567,
        holdings: SAMPLE_HOLDINGS,
      })

      expect(payload.schemaVersion).toBe(PRINT_PAYLOAD_SCHEMA_VERSION)
      expect(payload.sourceReportId).toBe('daily-2026-05-07')
      expect(payload.portfolioName).toBe('小奎主要投資')
      expect(payload.totalVal).toBe(1234567)
      expect(payload.holdingsCount).toBe(4)
      expect(payload.totalTodayPnl).toBe(5170)
      expect(payload.analysisStage).toBe('t1-confirmed')
      expect(payload.changes).toHaveLength(3)
      expect(payload.rollCallRows.map((row) => row.code)).toEqual(['2330', '2454', '2603', '2882'])
      expect(payload.themeSections.map((section) => section.id)).toEqual(['ai_semi', 'other'])
      expect(payload.aiInsight).toBe('今日重點：警示集中在 2330 + 2454。')
      // Top contributors sorted by abs(todayPnl), max 3
      expect(payload.topContributors.map((c) => c.code)).toEqual(['2330', '2603', '2454'])
      // Grouped holdings respects explicit industry; missing industry → "其他"
      const industries = Object.fromEntries(
        payload.groupedHoldings.map((g) => [g.industry, g.codes])
      )
      expect(industries['半導體']).toEqual(['2330', '2454'])
      expect(industries['航運']).toEqual(['2603'])
      expect(industries['其他']).toEqual(['2882'])
    })

    it('caps aiInsight at 20 000 chars to bound localStorage usage', () => {
      const long = 'x'.repeat(25_000)
      const payload = normalizeDailyPrintPayload({
        dailyReport: { ...SAMPLE_REPORT, aiInsight: long },
      })
      expect(payload.aiInsight).toHaveLength(20_000)
    })

    it('drops every per-stock field when viewMode is `insider-compressed` (Codex §3.7 commit 2 R1 #2 + R2 #4)', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: SAMPLE_REPORT,
        portfolioName: '小奎',
        totalVal: 1234567,
        holdings: SAMPLE_HOLDINGS,
        viewMode: 'insider-compressed',
      })
      expect(payload.viewMode).toBe('insider-compressed')
      // Aggregate fields stay
      expect(payload.totalVal).toBe(1234567)
      expect(payload.totalTodayPnl).toBe(5170)
      expect(payload.holdingsCount).toBe(SAMPLE_HOLDINGS.length)
      // Per-stock fields are stripped
      expect(payload.changes).toEqual([])
      expect(payload.rollCallRows).toEqual([])
      expect(payload.themeSections).toEqual([])
      expect(payload.topContributors).toEqual([])
      expect(payload.anomalies).toEqual([])
      expect(payload.eventCorrelations).toEqual([])
      expect(payload.eventAssessments).toEqual([])
      expect(payload.needsReview).toEqual([])
      expect(payload.groupedHoldings).toEqual([])
      // R2 #4 — AI free-form narrative routinely names individual codes
      // ("警示集中在 2330 + 2454"); compressed-mode users promised
      // aggregate-only must NOT receive that narrative. aiInsight is
      // stripped entirely; tomorrowActionCard (also AI-authored, often
      // per-holding) follows the same policy.
      expect(payload.aiInsight).toBe('')
      expect(payload.tomorrowActionCard).toBeNull()
    })

    it('keeps per-stock fields when viewMode is retail / owner / unset', () => {
      ;['retail', 'owner', undefined].forEach((viewMode) => {
        const payload = normalizeDailyPrintPayload({
          dailyReport: SAMPLE_REPORT,
          holdings: SAMPLE_HOLDINGS,
          viewMode,
        })
        expect(payload.changes.length, `viewMode=${viewMode}`).toBeGreaterThan(0)
        expect(payload.rollCallRows.length, `viewMode=${viewMode}`).toBeGreaterThan(0)
        expect(payload.groupedHoldings.length, `viewMode=${viewMode}`).toBeGreaterThan(0)
      })
    })

    it('falls back to safe defaults when fields are missing or wrong type', () => {
      const payload = normalizeDailyPrintPayload({ dailyReport: {} })
      expect(payload.portfolioName).toBe('我的組合')
      expect(payload.totalTodayPnl).toBeNull()
      expect(payload.totalVal).toBe(0)
      expect(payload.portfolioReturnPct).toBeNull()
      expect(payload.holdingsCount).toBe(0)
      expect(payload.changes).toEqual([])
      expect(payload.rollCallRows).toEqual([])
      expect(payload.themeSections).toEqual([])
      expect(payload.topContributors).toEqual([])
      expect(payload.aiInsight).toBe('')
      expect(payload.tomorrowActionCard).toBeNull()
      expect(payload.finmindConfirmation).toBeNull()
    })

    it('keeps all-missing holding value/P&L/return nullable instead of fabricating zeroes', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          totalTodayPnl: 0,
          pricedTodayPnlCount: 0,
          missingTodayPnlCount: 2,
          changes: [
            { code: '6488', todayPnl: null },
            { code: '3661', todayPnl: null },
          ],
        },
        totalVal: 0,
        holdings: [
          { code: '6488', qty: 10, cost: 500, price: null },
          { code: '3661', qty: 5, cost: 3000, price: 0 },
        ],
      })

      expect(payload).toMatchObject({
        totalVal: null,
        totalTodayPnl: null,
        portfolioReturnPct: null,
      })
    })

    it('PD-93 A1: reads legacy missing todayPnl coverage without mutating report', () => {
      const allMissingReport = {
        id: 'legacy-20-missing',
        date: '2026/05/07',
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          todayPnl: null,
        })),
      }
      const beforeAllMissing = structuredClone(allMissingReport)
      const allMissingPayload = normalizeDailyPrintPayload({ dailyReport: allMissingReport })
      expect(allMissingPayload.totalTodayPnl).toBeNull()
      expect(allMissingPayload.portfolioReturnPct).toBeNull()
      expect(allMissingPayload.todayPnlCoverageNote).toBe('20 檔今日無報價，未計入')
      expect(allMissingReport).toEqual(beforeAllMissing)

      const partialReport = {
        id: 'legacy-5-missing',
        date: '2026/05/07',
        totalTodayPnl: 1700,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          todayPnl: i < 5 ? null : 110,
        })),
      }
      const partialPayload = normalizeDailyPrintPayload({ dailyReport: partialReport })
      expect(partialPayload.totalTodayPnl).toBe(1700)
      expect(partialPayload.todayPnlCoverageNote).toBe('5 檔今日無報價，未計入')

      const partialZeroPayload = normalizeDailyPrintPayload({
        dailyReport: {
          ...partialReport,
          totalTodayPnl: 0,
        },
      })
      expect(partialZeroPayload.totalTodayPnl).toBe(0)
      expect(partialZeroPayload.todayPnlCoverageNote).toBe('5 檔今日無報價，未計入')

      const oneCountMissingPayload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'one-count-missing',
          date: '2026/05/07',
          totalTodayPnl: 1700,
          pricedTodayPnlCount: 5,
          changes: Array.from({ length: 8 }, (_, i) => ({
            code: String(2300 + i),
            todayPnl: i < 3 ? null : 100,
          })),
        },
      })
      expect(oneCountMissingPayload.totalTodayPnl).toBe(1700)
      expect(oneCountMissingPayload.todayPnlCoverageNote).toBe('3 檔今日無報價，未計入')

      const noChangesPayload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'no-changes',
          date: '2026/05/07',
          totalTodayPnl: 1700,
        },
      })
      expect(noChangesPayload.totalTodayPnl).toBe(1700)
      expect(noChangesPayload.todayPnlCoverageNote).toBe('沒存幾檔沒報價')

      const formattedPayload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'formatted-pnl',
          date: '2026/05/07',
          totalTodayPnl: '1,080',
          pricedTodayPnlCount: 2,
          missingTodayPnlCount: 0,
        },
      })
      expect(formattedPayload.totalTodayPnl).toBe(1080)
      expect(formattedPayload.todayPnlCoverageNote).toBe('')
    })

    it('PD-93 fix-1 m1: omits fixed-report dayPnl total and return % when all holdings lack today P&L', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'fixed-all-missing',
          date: '2026/05/07',
          reportFormat: 'fixed',
          pricedTodayPnlCount: 0,
          missingTodayPnlCount: 5,
          totalTodayPnl: 0,
          fixedMarketNote: {
            blocks: [
              {
                id: 'stats',
                items: [{ key: 'dayPnl', rawValue: 0, rawPct: 0 }],
              },
            ],
          },
          changes: Array.from({ length: 5 }, (_, i) => ({
            code: String(2300 + i),
            name: `股${i}`,
            change: null,
            changePct: null,
            todayPnl: 0,
          })),
        },
      })
      expect(payload.totalTodayPnl).toBeNull()
      expect(payload.portfolioReturnPct).toBeNull()
      expect(payload.todayPnlCoverageNote).toBe('5 檔今日無報價，未計入')
    })

    it('sets `expiresAtMs = createdAtMs + 15min` so the print page can drop stale entries', () => {
      const payload = normalizeDailyPrintPayload({ dailyReport: SAMPLE_REPORT })
      expect(payload.expiresAtMs - payload.createdAtMs).toBe(PRINT_PAYLOAD_TTL_MS)
      expect(PRINT_PAYLOAD_TTL_MS).toBe(15 * 60_000)
    })

    // Sprint 5 Phase 2 C1 R4 (Qwen R3 F1 / Codex R3 P3) — print payload
    // must include `accuracyDebriefAudit` so the PDF / print page can
    // surface the compliance gate the same way the UI does.
    describe('accuracyDebriefAudit', () => {
      it('flows valid audit into the payload', () => {
        const payload = normalizeDailyPrintPayload({
          dailyReport: {
            ...SAMPLE_REPORT,
            accuracyDebriefAudit: {
              provided: true,
              complied: true,
              citedDates: ['2026-05-19'],
              citedTitles: ['聯發科法說'],
            },
          },
        })
        expect(payload.accuracyDebriefAudit).toEqual({
          provided: true,
          complied: true,
          citedDates: ['2026-05-19'],
          citedTitles: ['聯發科法說'],
        })
      })

      it('returns null when the source report has no audit (legacy reports)', () => {
        const { ...rest } = SAMPLE_REPORT
        const payload = normalizeDailyPrintPayload({ dailyReport: rest })
        expect(payload.accuracyDebriefAudit).toBeNull()
      })

      it('drops citation arrays in insider-compressed view but keeps tri-state booleans', () => {
        const payload = normalizeDailyPrintPayload({
          dailyReport: {
            ...SAMPLE_REPORT,
            accuracyDebriefAudit: {
              provided: true,
              complied: false,
              citedDates: ['2026-05-19'],
              citedTitles: ['聯發科法說'],
            },
          },
          viewMode: 'insider-compressed',
        })
        // Stock-name titles + dates could leak per-stock info, so compress strips them.
        expect(payload.accuracyDebriefAudit).toEqual({
          provided: true,
          complied: false,
          citedDates: [],
          citedTitles: [],
        })
      })

      it('enforces tri-state invariant: provided=false forces complied=null + empty arrays', () => {
        const payload = normalizeDailyPrintPayload({
          dailyReport: {
            ...SAMPLE_REPORT,
            accuracyDebriefAudit: {
              provided: 'yes', // truthy-but-not-strict-true
              complied: true,
              citedDates: ['2026-05-19'],
              citedTitles: ['聯發科法說'],
            },
          },
        })
        expect(payload.accuracyDebriefAudit).toEqual({
          provided: false,
          complied: null,
          citedDates: [],
          citedTitles: [],
        })
      })
    })
  })

  describe('§3.6.B derived schema (Codex §3.6.B R0 corrections)', () => {
    const HOLDINGS_WITH_VALUE = [
      { code: '2330', name: '台積電', industry: '半導體', value: 950000, qty: 10, price: 950 },
      { code: '2454', name: '聯發科', industry: '半導體', value: 240000, qty: 200, price: 1200 },
      { code: '2603', name: '長榮', industry: '航運', value: 84500, qty: 500, price: 169 },
      { code: '2882', name: '國泰金', value: 0, qty: 1000, price: 50 }, // industry missing → 其他
    ]
    const TOTAL = 950000 + 240000 + 84500 + 50000

    it('pickTopHolding returns the highest market-value holding with weight%', () => {
      const top = pickTopHolding(HOLDINGS_WITH_VALUE, TOTAL)
      expect(top?.code).toBe('2330')
      expect(top?.value).toBe(950000)
      expect(top?.industry).toBe('半導體')
      expect(top?.weightPct).toBeCloseTo((950000 / TOTAL) * 100, 5)
    })

    it('pickTopHolding returns null when no holding has a usable market value', () => {
      expect(pickTopHolding([], 0)).toBeNull()
      expect(pickTopHolding([{ code: '2330' }], 0)).toBeNull()
      expect(pickTopHolding(null, 0)).toBeNull()
    })

    it('buildIndustryAllocation aggregates market value, count, and today P&L per industry', () => {
      const changes = [
        { code: '2330', changePct: 4, todayPnl: 4000 },
        { code: '2454', changePct: -3.5, todayPnl: -800 },
        { code: '2603', changePct: 2, todayPnl: 800 },
        { code: '2882', changePct: 1, todayPnl: 200 },
      ]
      const rows = buildIndustryAllocation(HOLDINGS_WITH_VALUE, changes, TOTAL)
      const semiconductor = rows.find((r) => r.industry === '半導體')
      expect(semiconductor).toMatchObject({ count: 2, todayPnl: 3200 })
      expect(semiconductor.value).toBe(1190000)
      expect(semiconductor.weightPct).toBeCloseTo((1190000 / TOTAL) * 100, 5)
      const shipping = rows.find((r) => r.industry === '航運')
      expect(shipping).toMatchObject({ count: 1, todayPnl: 800, value: 84500 })
      // sorted by value desc — semiconductor first
      expect(rows[0].industry).toBe('半導體')
    })

    it('marks missing-price industry subtotals as priced coverage instead of a complete total', () => {
      const rows = buildIndustryAllocation(
        [
          { code: '2317', name: '鴻海', industry: '電子', qty: 10, cost: 100, price: 120 },
          { code: '6488', name: '環球晶', industry: '電子', qty: 100, cost: 600, price: null },
        ],
        [
          { code: '2317', todayPnl: 200 },
          { code: '6488', todayPnl: null },
        ],
        1200
      )

      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        industry: '電子',
        count: 2,
        pricedCount: 1,
        todayPnlCount: 1,
        value: 1200,
        todayPnl: 200,
      })
    })

    it('SWEEP-45: buckets +/-/real-0; an UNKNOWN delta (null/garbage) is skipped, NOT counted as 持平', () => {
      const changes = [
        { changePct: 5 },
        { changePct: 2 },
        { changePct: 0 }, // → flat (a real finite 0)
        { changePct: -3.5 },
        { changePct: -1 },
        { changePct: null }, // → SKIP (unknown delta, e.g. no 昨收 baseline — not 持平)
        { changePct: 'oops' }, // → SKIP (non-finite, unknown)
      ]
      expect(summarizeChangeCounts(changes)).toEqual({
        positiveCount: 2,
        negativeCount: 2,
        flatCount: 1, // only the real 0, not the null/garbage rows
        alertCount: 2,
      })
    })

    it('summarizeChangeCounts boundary — exact 3 / -3 must NOT alert; 3.01 / -3.01 alerts (Codex C1 R1 #1)', () => {
      // Strict `>3` / `<-3` aligns with src/lib/dailyAnalysisRuntime.js:292
      // anomaly definition. Boundary 3 falls into positive bucket but
      // alertCount stays 0; 3.01 alerts.
      const onBoundary = [{ changePct: 3 }, { changePct: -3 }]
      expect(summarizeChangeCounts(onBoundary)).toEqual({
        positiveCount: 1,
        negativeCount: 1,
        flatCount: 0,
        alertCount: 0,
      })
      const past = [{ changePct: 3.01 }, { changePct: -3.01 }]
      expect(summarizeChangeCounts(past)).toEqual({
        positiveCount: 1,
        negativeCount: 1,
        flatCount: 0,
        alertCount: 2,
      })
    })

    it('buildIndustryAllocation routes change codes absent from holdings to the 其他 bucket (Codex C1 R1 #2)', () => {
      const holdings = [{ code: '2330', industry: '半導體', value: 950000 }]
      const changes = [
        { code: '2330', changePct: 4, todayPnl: 4000 },
        { code: '9999', changePct: -2, todayPnl: -500 }, // not in holdings
      ]
      const rows = buildIndustryAllocation(holdings, changes, 950000)
      const semi = rows.find((r) => r.industry === '半導體')
      const other = rows.find((r) => r.industry === '其他')
      expect(semi).toMatchObject({ count: 1, todayPnl: 4000, value: 950000 })
      expect(other).toMatchObject({ count: 0, value: 0, todayPnl: -500 })
    })

    it('enrichChangeRows defaults unknown change codes to industry "其他" with value 0 (Codex C1 R1 #3)', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          ...SAMPLE_REPORT,
          changes: [{ code: '9999', name: '幻影股', changePct: 1, todayPnl: 100 }],
        },
        holdings: HOLDINGS_WITH_VALUE,
        totalVal: TOTAL,
      })
      const phantom = payload.changes.find((c) => c.code === '9999')
      expect(phantom).toMatchObject({ industry: '其他', value: 0, weightPct: 0 })
    })

    it('builds P7 rollCallRows from holdings, including holdings absent from changes', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          ...SAMPLE_REPORT,
          changes: [{ code: '2330', name: '台積電', changePct: 1.5, todayPnl: 1500 }],
        },
        holdings: SAMPLE_HOLDINGS,
        totalVal: 1000000,
      })
      expect(payload.rollCallRows.map((row) => row.code)).toEqual(['2330', '2454', '2603', '2882'])
      const tsmc = payload.rollCallRows.find((row) => row.code === '2330')
      expect(tsmc).toMatchObject({ changePct: 1.5, todayPnl: 1500 })
      const missingChange = payload.rollCallRows.find((row) => row.code === '2454')
      expect(missingChange).toMatchObject({ changePct: null, todayPnl: null, daysHeld: null })
      const missingIndustry = payload.rollCallRows.find((row) => row.code === '2882')
      expect(missingIndustry).toMatchObject({ industry: '其他', industryGroup: 'other' })
    })

    it('resolves rollCallRows cumulativePnl from holding.pnl before deriving with getHoldingUnrealizedPnl', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { ...SAMPLE_REPORT, changes: [] },
        holdings: [
          { code: '9101', name: 'Stored PnL', pnl: 777, price: 20, qty: 10, cost: 1 },
          { code: '9102', name: 'Derived PnL', price: 15, qty: 10, cost: 10 },
        ],
      })
      expect(payload.rollCallRows.find((row) => row.code === '9101')?.cumulativePnl).toBe(777)
      expect(payload.rollCallRows.find((row) => row.code === '9102')?.cumulativePnl).toBe(50)
    })

    it('reduces rollCallRows into the canonical 4 industry buckets with STOCK_META first', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { ...SAMPLE_REPORT, changes: [] },
        holdings: [
          { code: '9001', name: 'IC', industry: 'IC 設計' },
          { code: '9002', name: 'Cooler', industry: '散熱' },
          { code: '9003', name: 'ODM', industry: '代工' },
          { code: '9004', name: 'PCB', industry: 'PCB/材料' },
          { code: '9005', name: 'Bank', industry: '銀行' },
          { code: '9006', name: 'Retail', industry: '零售' },
          { code: '1717', name: 'Meta Wins', industry: '航運' },
        ],
      })
      const byCode = Object.fromEntries(payload.rollCallRows.map((row) => [row.code, row]))
      expect(byCode['9001'].industryGroup).toBe('ai_semi')
      expect(byCode['9002'].industryGroup).toBe('semi_downstream')
      expect(byCode['9003'].industryGroup).toBe('semi_downstream')
      expect(byCode['9004'].industryGroup).toBe('semi_downstream')
      expect(byCode['9005'].industryGroup).toBe('finance')
      expect(byCode['9006'].industryGroup).toBe('other')
      expect(byCode['1717']).toMatchObject({
        industry: 'PCB/材料',
        industryGroup: 'semi_downstream',
      })
    })

    describe('buildThemeSections', () => {
      const row = (overrides) => ({
        code: overrides.code,
        name: overrides.name || overrides.code,
        industry: overrides.industry || '其他',
        industryGroup: overrides.industryGroup,
        changePct: overrides.changePct ?? 0,
        todayPnl: overrides.todayPnl ?? 0,
        cumulativePnl: overrides.cumulativePnl ?? overrides.todayPnl ?? 0,
        daysHeld: null,
      })

      it('returns 0 sections for 0 holdings', () => {
        expect(buildThemeSections([], {})).toEqual([])
      })

      it('returns 1 section with deterministic narrative for one populated group', () => {
        const sections = buildThemeSections(
          [
            row({
              code: '2330',
              name: '台積電',
              industryGroup: 'ai_semi',
              changePct: 4.2,
              todayPnl: 4200,
              cumulativePnl: 9000,
            }),
            row({
              code: '2454',
              name: '聯發科',
              industryGroup: 'ai_semi',
              changePct: -3.5,
              todayPnl: -90,
              cumulativePnl: -1200,
            }),
          ],
          {}
        )
        expect(sections).toHaveLength(1)
        expect(sections[0]).toMatchObject({
          id: 'ai_semi',
          title: 'AI · 半導體',
          groupContribution: 4110,
        })
        expect(sections[0].groupReturnPct).toBeCloseTo((4.2 * 4200 + -3.5 * 90) / (4200 + 90), 5)
        expect(sections[0].narrative).toContain('今天 AI · 半導體 群 2 檔')
        expect(sections[0].narrative).toContain('領頭: 台積電 +4.20%; 拖累: 聯發科 -3.50%')
      })

      it('caps 4 populated canonical groups to 3 sections, skipping the lowest other bucket first', () => {
        const sections = buildThemeSections(
          [
            row({ code: '2330', industryGroup: 'ai_semi', todayPnl: 1000 }),
            row({ code: '3017', industryGroup: 'semi_downstream', todayPnl: 800 }),
            row({ code: '2881', industryGroup: 'finance', todayPnl: 600 }),
            row({ code: '2603', industryGroup: 'other', todayPnl: 10 }),
          ],
          {}
        )
        expect(sections).toHaveLength(3)
        expect(sections.map((section) => section.id)).toEqual([
          'ai_semi',
          'semi_downstream',
          'finance',
        ])
      })

      it('uses LLM narrative override when dailyReport.themeNarratives[id] exists', () => {
        const sections = buildThemeSections(
          [row({ code: '2881', name: '富邦金', industryGroup: 'finance', todayPnl: 600 })],
          { themeNarratives: { finance: { narrative: '金融今天由壽險股撐住。' } } }
        )
        expect(sections).toHaveLength(1)
        expect(sections[0].narrative).toBe('金融今天由壽險股撐住。')
      })

      it('normalizeDailyPrintPayload emits empty themeSections in insider-compressed mode', () => {
        const payload = normalizeDailyPrintPayload({
          dailyReport: SAMPLE_REPORT,
          holdings: SAMPLE_HOLDINGS,
          viewMode: 'insider-compressed',
        })
        expect(payload.themeSections).toEqual([])
      })

      it('defaults missing industryGroup to other', () => {
        const sections = buildThemeSections(
          [
            {
              code: '9999',
              name: '未知股',
              industry: '',
              changePct: 1,
              todayPnl: 100,
              cumulativePnl: 300,
              daysHeld: null,
            },
          ],
          {}
        )
        expect(sections).toHaveLength(1)
        expect(sections[0].id).toBe('other')
        expect(sections[0].holdings[0]).toMatchObject({ industryGroup: 'other' })
      })
    })

    it('keeps return null when totalVal=0 — derived fields stay nullable/empty (Codex C1 R1 #4)', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { ...SAMPLE_REPORT, changes: [] },
        holdings: [],
        totalVal: 0,
      })
      expect(payload.portfolioReturnPct).toBeNull()
      expect(payload.topHolding).toBeNull()
      expect(payload.industryAllocation).toEqual([])
      expect(payload.rollCallRows).toEqual([])
      expect(payload.themeSections).toEqual([])
      expect(payload.changeSummary).toEqual({
        positiveCount: 0,
        negativeCount: 0,
        flatCount: 0,
        alertCount: 0,
      })
    })

    it('normalizeDailyPrintPayload threads portfolioReturnPct / topHolding / industryAllocation / changeSummary into the payload', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          ...SAMPLE_REPORT,
          changes: [
            { code: '2330', name: '台積電', changePct: 4.2, todayPnl: 4200 },
            { code: '2454', name: '聯發科', changePct: -3.5, todayPnl: -90 },
            { code: '2603', name: '長榮', changePct: 2.5, todayPnl: 450 },
          ],
        },
        holdings: HOLDINGS_WITH_VALUE,
        totalVal: TOTAL,
        portfolioName: '小奎',
      })
      expect(payload.totalVal).toBe(TOTAL)
      expect(payload.portfolioReturnPct).toBeCloseTo((5170 / (TOTAL - 5170)) * 100, 4)
      expect(payload.topHolding?.code).toBe('2330')
      expect(payload.topHolding?.weightPct).toBeGreaterThan(0)
      expect(payload.industryAllocation.length).toBeGreaterThanOrEqual(2)
      expect(payload.themeSections.map((section) => section.id)).toEqual(['ai_semi', 'other'])
      expect(payload.changeSummary).toEqual({
        positiveCount: 2,
        negativeCount: 1,
        flatCount: 0,
        alertCount: 2,
      })
      // changes enriched with industry / value / weightPct
      const tsmc = payload.changes.find((c) => c.code === '2330')
      expect(tsmc?.industry).toBe('半導體')
      expect(tsmc?.value).toBe(950000)
      expect(tsmc?.weightPct).toBeGreaterThan(0)
    })

    it('compressed mode strips topHolding / industryAllocation / changeSummary alongside other per-stock fields', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: SAMPLE_REPORT,
        holdings: HOLDINGS_WITH_VALUE,
        totalVal: TOTAL,
        viewMode: 'insider-compressed',
      })
      expect(payload.topHolding).toBeNull()
      expect(payload.industryAllocation).toEqual([])
      expect(payload.rollCallRows).toEqual([])
      expect(payload.themeSections).toEqual([])
      expect(payload.changeSummary).toEqual({
        positiveCount: 0,
        negativeCount: 0,
        flatCount: 0,
        alertCount: 0,
      })
      // aggregate fields stay
      expect(payload.portfolioReturnPct).toBeGreaterThan(0)
      expect(payload.totalVal).toBe(TOTAL)
    })
  })

  it('passes the normalized HPI verdict through in compressed and normal payloads', () => {
    const hpi = { status: 'timeout', reason: 'timeout', disclosures: [] }
    for (const viewMode of ['retail', 'insider-compressed']) {
      const payload = normalizeDailyPrintPayload({
        dailyReport: SAMPLE_REPORT,
        holdings: SAMPLE_HOLDINGS,
        totalVal: 1000000,
        viewMode,
        renderContext: { portfolioId: '9990', holdingsPriceIndex: hpi },
      })
      expect(payload.portfolioId).toBe('9990')
      expect(payload.holdingsPriceIndex).toBe(hpi)
      expect(payload).not.toHaveProperty('marketBenchmark')
      expect(payload).not.toHaveProperty('marketBenchmarkStatus')
    }
  })

  describe('sumHoldingsMarketValue (route-shell totalVal fallback · Codex §3.7 commit 2 R1 #1)', () => {
    it("uses each holding's explicit `value` when present", () => {
      const holdings = [
        { code: '2330', value: 950000 },
        { code: '2454', value: 240000 },
      ]
      expect(sumHoldingsMarketValue(holdings)).toBe(1190000)
    })

    it('falls back to `price * qty` when `value` is missing or zero', () => {
      const holdings = [
        { code: '2330', price: 950, qty: 1000 },
        { code: '2454', value: 0, price: 1200, qty: 200 },
      ]
      expect(sumHoldingsMarketValue(holdings)).toBe(950 * 1000 + 1200 * 200)
    })

    it('skips holdings with no usable price/qty pair', () => {
      const holdings = [
        { code: '2330', price: 950, qty: 1000 },
        { code: '2454', price: null, qty: null },
        { code: '2603' },
      ]
      expect(sumHoldingsMarketValue(holdings)).toBe(950000)
    })

    it('returns 0 for empty / null / undefined inputs', () => {
      expect(sumHoldingsMarketValue([])).toBe(0)
      expect(sumHoldingsMarketValue(null)).toBe(0)
      expect(sumHoldingsMarketValue(undefined)).toBe(0)
    })
  })

  describe('isPrintableDailyReport · PDF full-only policy', () => {
    it('partial summary report is not printable', () => {
      const report = {
        analysisStatus: 'partial',
        analysisStage: 't1-confirmed',
        aiInsight: 'partial insight',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
      }
      expect(isPrintableDailyReport(report)).toBe(false)
    })

    it('summary usable report is not printable', () => {
      const report = {
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        aiInsight: 'summary insight',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
      }
      expect(isPrintableDailyReport(report)).toBe(false)
    })

    it('full usable t0-preliminary report is not printable', () => {
      const report = {
        analysisStatus: 'succeeded',
        analysisStage: 't0-preliminary',
        aiInsight: 'full insight',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 5,
          validCount: 5,
          source: 'ai-stock-signals',
        },
      }
      expect(isPrintableDailyReport(report)).toBe(false)
    })

    it('full usable t1-confirmed report is printable', () => {
      const report = {
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        aiInsight: 'full insight',
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 5,
          validCount: 5,
          source: 'ai-stock-signals',
        },
      }
      expect(isPrintableDailyReport(report)).toBe(true)
    })

    it('data-only report is not printable', () => {
      const report = {
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        aiInsight: null,
        stockSignalMeta: {
          contractEnabled: true,
          targetCount: 5,
          validCount: 5,
          source: 'ai-stock-signals',
        },
      }
      expect(isPrintableDailyReport(report)).toBe(false)
    })
  })

  describe('writeDailyPrintPayload', () => {
    it('writes a uuid-keyed entry under the namespaced prefix and returns the id', () => {
      const storage = makeMemoryStorage()
      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)
      expect(id).toBeTruthy()
      expect(id).toMatch(UUID_RE)
      expect(reason).toBeNull()
      const stored = storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}${id}`)
      expect(stored).toBeTruthy()
      const parsed = JSON.parse(/** @type {string} */ (stored))
      expect(parsed.sourceReportId).toBe('daily-2026-05-07')
    })

    it('rejects summary exports as not-printable even when a quick marker is requested', () => {
      const storage = makeMemoryStorage()
      const { id, reason } = writeDailyPrintPayload(
        {
          dailyReport: {
            ...SAMPLE_REPORT,
            analysisStatus: 'partial',
            stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 0 },
            stockBreakdownRows: [],
          },
          isQuickPdf: true,
        },
        storage
      )
      expect(id).toBeNull()
      expect(reason).toBe('not-printable')
      expect(storage.length).toBe(0)
    })

    it('returns not-printable when the daily report is missing AI insight', () => {
      const storage = makeMemoryStorage()
      const { id, reason } = writeDailyPrintPayload(
        { dailyReport: { ...SAMPLE_REPORT, aiInsight: '' } },
        storage
      )
      expect(id).toBeNull()
      expect(reason).toBe('not-printable')
      expect(storage.length).toBe(0)
    })

    it('returns no-storage when storage is unavailable so callers can surface a retryable status', () => {
      const { id, reason } = writeDailyPrintPayload(
        { dailyReport: SAMPLE_REPORT },
        /** @type {any} */ (null)
      )
      expect(id).toBeNull()
      expect(reason).toBe('no-storage')
    })

    it('returns write-failed (not quota) when setItem throws a generic Error without name/code', () => {
      // A bare Error with message "QuotaExceededError" is NOT a real
      // DOMException; isQuotaExceededError checks name/code, not message.
      // This path must surface 'write-failed' so the UI does not falsely
      // claim "已嘗試清理舊資料" when no cleanup was attempted.
      const storage = makeMemoryStorage()
      storage.setItem = vi.fn(() => {
        throw new Error('QuotaExceededError')
      })
      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)
      expect(id).toBeNull()
      expect(reason).toBe('write-failed')
    })

    // 2026-06-03 W2 (Codex pre-flight §Step 3): a renderContext where the
    // archive report date doesn't match today AND at least one of
    // holdings/morning-note tier is still 'current' must be refused at
    // the writer boundary. Stable failure reason is 'archive-context-not-synced'.
    it('allows cross-date archive PDF even when context is still current (2026-06-09 dogfood revert)', () => {
      // Pre-2026-06-09: the W2 defence-in-depth gate refused this write
      // and surfaced `archive-context-not-synced`. User flagged it as a
      // dogfood blocker — every past 收盤分析 was unrecoverable. The PDF
      // template serializes the report's own snapshot, so a cross-date
      // export with current dashboard context is still content-correct.
      const storage = makeMemoryStorage()
      const { id, reason } = writeDailyPrintPayload(
        {
          dailyReport: SAMPLE_REPORT,
          renderContext: {
            reportDateKey: '2026/05/07', // archive report
            todayDateKey: '2026/06/03', // today
            holdingsSnapshotTier: 'current',
            morningNoteSnapshotTier: 'current',
          },
        },
        storage
      )
      expect(id).toBeTruthy()
      expect(reason).toBeNull()
      expect(storage.length).toBe(1)
    })

    // Same-day archive (e.g. t1-confirmed replacing today's t0) must
    // remain exportable — the context is "today" regardless of which
    // tier the user picked from the archive picker.
    it('allows same-day archive PDF when reportDateKey matches todayDateKey', () => {
      const storage = makeMemoryStorage()
      const { id, reason } = writeDailyPrintPayload(
        {
          dailyReport: SAMPLE_REPORT,
          renderContext: {
            reportDateKey: '2026/05/07',
            todayDateKey: '2026/05/07', // same day
            holdingsSnapshotTier: 'current',
            morningNoteSnapshotTier: 'current',
          },
        },
        storage
      )
      expect(id).toBeTruthy()
      expect(reason).toBeNull()
    })

    it('prunes expired entries before writing', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}stale`]: JSON.stringify({
          schemaVersion: 1,
          createdAtMs: Date.now() - PRINT_PAYLOAD_TTL_MS * 2,
          expiresAtMs: Date.now() - PRINT_PAYLOAD_TTL_MS,
        }),
      })
      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)
      expect(id).toBeTruthy()
      expect(reason).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}stale`)).toBeNull()
    })

    it('retries once after QuotaExceededError by pruning oldest print payloads', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}oldest`]: JSON.stringify({ expiresAtMs: 1000 }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}newer`]: JSON.stringify({ expiresAtMs: 2000 }),
      })
      const originalSetItem = storage.setItem.bind(storage)
      const removeItemSpy = vi.spyOn(storage, 'removeItem')
      let attempts = 0
      storage.setItem = vi.fn((key, value) => {
        attempts += 1
        if (attempts === 1) throw { name: 'QuotaExceededError' }
        originalSetItem(key, value)
      })

      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)

      expect(id).toBeTruthy()
      expect(reason).toBeNull()
      expect(storage.setItem).toHaveBeenCalledTimes(2)
      expect(removeItemSpy).toHaveBeenCalled()
      expect(removeItemSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}${id}`)).toBeTruthy()
    })

    it('returns quota-exceeded when quota retry still cannot write', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}old`]: JSON.stringify({ expiresAtMs: 1000 }),
      })
      storage.setItem = vi.fn(() => {
        throw { name: 'QuotaExceededError' }
      })

      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)

      expect(id).toBeNull()
      expect(reason).toBe('quota-exceeded')
      expect(storage.setItem).toHaveBeenCalledTimes(2)
    })

    it('treats numeric code 22 as quota and retries the write path', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}old`]: JSON.stringify({ expiresAtMs: 1000 }),
      })
      const originalSetItem = storage.setItem.bind(storage)
      let attempts = 0
      storage.setItem = vi.fn((key, value) => {
        attempts += 1
        if (attempts === 1) throw { code: 22 }
        originalSetItem(key, value)
      })

      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)

      expect(id).toBeTruthy()
      expect(reason).toBeNull()
      expect(storage.setItem).toHaveBeenCalledTimes(2)
    })

    it('returns write-failed (not quota) for a real DOMException SecurityError and does NOT trigger quota prune retry', () => {
      // Future-dated prefilled entry so pruneExpiredPrintPayloads leaves
      // it alone; any removeItem call would then have to come from
      // pruneOldestPrintPayloads (which must NOT run for non-quota errors).
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}fresh`]: JSON.stringify({
          expiresAtMs: Date.now() + PRINT_PAYLOAD_TTL_MS,
        }),
      })
      const removeItemSpy = vi.spyOn(storage, 'removeItem')
      storage.setItem = vi.fn(() => {
        throw new DOMException('storage locked', 'SecurityError')
      })

      const { id, reason } = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)

      expect(id).toBeNull()
      expect(reason).toBe('write-failed')
      expect(storage.setItem).toHaveBeenCalledTimes(1)
      expect(removeItemSpy).not.toHaveBeenCalled()
    })
  })

  describe('pruneExpiredPrintPayloads', () => {
    it('drops corrupt JSON entries during prune (Codex R0 #2)', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}good`]: JSON.stringify({
          schemaVersion: 1,
          createdAtMs: Date.now(),
          expiresAtMs: Date.now() + PRINT_PAYLOAD_TTL_MS,
        }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}corrupt`]: '{not valid json',
        [`${PRINT_PAYLOAD_KEY_PREFIX}empty`]: '',
        [`${PRINT_PAYLOAD_KEY_PREFIX}expired`]: JSON.stringify({
          expiresAtMs: Date.now() - 1,
        }),
        'pf-shun-cover-v1': 'd', // unrelated namespace · must not be touched
      })
      pruneExpiredPrintPayloads(storage)
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}good`)).toBeTruthy()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}corrupt`)).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}empty`)).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}expired`)).toBeNull()
      expect(storage.getItem('pf-shun-cover-v1')).toBe('d')
    })
  })

  describe('pruneOldestPrintPayloads', () => {
    it('removes the oldest entries by expiresAtMs and keeps the newest payloads', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}p1`]: JSON.stringify({ expiresAtMs: 1000 }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}p2`]: JSON.stringify({ expiresAtMs: 2000 }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}p3`]: JSON.stringify({ expiresAtMs: 3000 }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}p4`]: JSON.stringify({ expiresAtMs: 4000 }),
        [`${PRINT_PAYLOAD_KEY_PREFIX}p5`]: JSON.stringify({ expiresAtMs: 5000 }),
        'pf-shun-cover-v1': 'd',
      })

      const removed = pruneOldestPrintPayloads(storage, 3)

      expect(removed).toBe(3)
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p1`)).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p2`)).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p3`)).toBeNull()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p4`)).toBeTruthy()
      expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p5`)).toBeTruthy()
      expect(storage.getItem('pf-shun-cover-v1')).toBe('d')
    })
  })

  describe('resolvePdfExportErrorMessage', () => {
    it('maps writer failure reasons to user-facing messages with fallback copy', () => {
      expect(resolvePdfExportErrorMessage('quota-exceeded')).toContain('儲存空間已滿')
      expect(resolvePdfExportErrorMessage('not-printable')).toContain('今日報告未滿足列印條件')
      expect(resolvePdfExportErrorMessage('no-storage')).toContain('瀏覽器禁用本機儲存')
      expect(resolvePdfExportErrorMessage('write-failed')).toContain('瀏覽器儲存寫入失敗')
      expect(resolvePdfExportErrorMessage('payload-too-large')).toContain(
        '這份報告太長，沒辦法用列印頁輸出'
      )
      expect(resolvePdfExportErrorMessage('payload-too-large')).not.toContain('預覽報告')
      expect(resolvePdfExportErrorMessage('payload-too-large')).not.toContain('請聯絡開發')
      expect(resolvePdfExportErrorMessage('popup-blocked')).toContain('瀏覽器擋住了新分頁')
      expect(resolvePdfExportErrorMessage(null)).toContain('瀏覽器儲存空間暫時不可用')
      expect(resolvePdfExportErrorMessage('unknown')).toContain('瀏覽器儲存空間暫時不可用')
    })
  })

  describe('prunePrintPayloadsExceptCurrent (2026-06-10 quota recovery escalation)', () => {
    // Renamed wrapper to keep ES module import order; we re-import below.
    let prunePrintPayloadsExceptCurrent
    beforeAll(async () => {
      ;({ prunePrintPayloadsExceptCurrent } = await import('../../src/lib/dailyPrintPayload.js'))
    })

    it('drops EVERY print-payload entry in our namespace', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}p1`]: 'a',
        [`${PRINT_PAYLOAD_KEY_PREFIX}p2`]: 'b',
        [`${PRINT_PAYLOAD_KEY_PREFIX}p3`]: 'c',
        [`${PRINT_PAYLOAD_KEY_PREFIX}p4`]: 'd',
        [`${PRINT_PAYLOAD_KEY_PREFIX}p5`]: 'e',
        [`${PRINT_PAYLOAD_KEY_PREFIX}p6`]: 'f',
      })
      const removed = prunePrintPayloadsExceptCurrent(storage)
      expect(removed).toBe(6)
      for (let i = 1; i <= 6; i += 1) {
        expect(storage.getItem(`${PRINT_PAYLOAD_KEY_PREFIX}p${i}`)).toBeNull()
      }
    })

    it('does NOT touch keys in other namespaces (holdings filter cache, prefs, etc.)', () => {
      const storage = makeMemoryStorage({
        [`${PRINT_PAYLOAD_KEY_PREFIX}p1`]: 'a',
        'pf-holdings-filter-cache': 'x',
        'pf-shun-cover-v1': 'y',
        'pf-user-prefs': 'z',
      })
      prunePrintPayloadsExceptCurrent(storage)
      expect(storage.getItem('pf-holdings-filter-cache')).toBe('x')
      expect(storage.getItem('pf-shun-cover-v1')).toBe('y')
      expect(storage.getItem('pf-user-prefs')).toBe('z')
    })

    it('returns 0 and does nothing on null storage', () => {
      // null storage: defensive contract for SSR / disabled storage.
      expect(prunePrintPayloadsExceptCurrent(null)).toBe(0)
    })
  })

  describe('writeDailyPrintPayload payload size guard (2026-06-10 quota recovery escalation)', () => {
    it('returns payload-too-large for oversized reports BEFORE attempting setItem', () => {
      // Build a report whose serialized form exceeds 2.5 MB. Use the
      // `tomorrowActionCard` field — preserved verbatim from caller
      // (line 1016-1020 in dailyPrintPayload.js) — to inflate past the
      // 2.5 MB threshold without relying on a field that caps.
      const big = 'X'.repeat(3 * 1024 * 1024)
      const storage = makeMemoryStorage()
      const result = writeDailyPrintPayload(
        { dailyReport: { ...SAMPLE_REPORT, tomorrowActionCard: { body: big } } },
        storage
      )
      expect(result).toEqual({ id: null, reason: 'payload-too-large' })
      // Storage must NOT have been written to.
      let count = 0
      for (let i = 0; i < storage.length; i += 1) {
        if (storage.key(i)?.startsWith(PRINT_PAYLOAD_KEY_PREFIX)) count += 1
      }
      expect(count).toBe(0)
    })

    it('quota recovery now uses prunePrintPayloadsExceptCurrent (sweeps namespace, not just 5)', () => {
      // Pre-seed 10 stale payloads; setItem throws QuotaExceededError on first
      // attempt, succeeds on retry after the namespace sweep.
      let attempts = 0
      const realStore = new Map()
      for (let i = 1; i <= 10; i += 1) {
        realStore.set(`${PRINT_PAYLOAD_KEY_PREFIX}stale-${i}`, '{}')
      }
      const storage = {
        get length() {
          return realStore.size
        },
        key(idx) {
          return Array.from(realStore.keys())[idx] ?? null
        },
        getItem(k) {
          return realStore.has(k) ? realStore.get(k) : null
        },
        setItem(k, v) {
          attempts += 1
          if (attempts === 1) {
            const err = new Error('quota exceeded')
            err.name = 'QuotaExceededError'
            err.code = 22
            throw err
          }
          realStore.set(k, v)
        },
        removeItem(k) {
          realStore.delete(k)
        },
      }
      const result = writeDailyPrintPayload({ dailyReport: SAMPLE_REPORT }, storage)
      expect(result.reason).toBeNull()
      expect(result.id).toBeTruthy()
      expect(attempts).toBe(2) // first throws quota, second succeeds after sweep
      // Every pre-seeded stale entry was dropped by the sweep.
      for (let i = 1; i <= 10; i += 1) {
        expect(realStore.has(`${PRINT_PAYLOAD_KEY_PREFIX}stale-${i}`)).toBe(false)
      }
    })
  })

  // Sprint 3 commit 6 — 7d/30d accountability digest plumbed from
  // analysisHistory so P8 stops claiming a placeholder hit-rate.
  describe('buildAccountabilityDigest', () => {
    it('PR-H excludes undated rows from both print detail and 7/30 rates', () => {
      expect(
        buildAccountabilityDigest([
          { id: 1, hitRate: 100 },
          { id: 2, date: 'invalid', hitRate: 100 },
          { id: 3, date: '2026-10-01', hitRate: 0 },
        ])
      ).toEqual({
        pastDays: [{ date: '2026-10-01', predicted: 1, actual: 0, correct: false, ratePct: 0 }],
        hitRate7d: 0,
        hitRate30d: 0,
        streakCorrect: 0,
      })
    })

    it('PR-H uses the same latest same-day row and unscored selection in print detail and rates', () => {
      expect(
        buildAccountabilityDigest([
          { id: 1, date: '2026-10-01', time: '14:00', hitRate: 100 },
          { id: 2, date: '2026-10-01', time: '18:00', hitRate: 0 },
          { id: 3, date: '2026-09-30', eventAssessments: [{ correct: null }] },
          { id: 4, date: '2026-09-29', hitRate: 100 },
        ])
      ).toEqual({
        pastDays: [
          { date: '2026-10-01', predicted: 1, actual: 0, correct: false, ratePct: 0 },
          { date: '2026-09-30', predicted: 0, actual: 0, correct: null, ratePct: null },
          { date: '2026-09-29', predicted: 1, actual: 1, correct: true, ratePct: 100 },
        ],
        hitRate7d: 50,
        hitRate30d: 50,
        streakCorrect: 0,
      })
    })

    it('returns an empty digest when history is missing or empty', () => {
      expect(buildAccountabilityDigest(undefined)).toEqual({
        pastDays: [],
        hitRate7d: null,
        hitRate30d: null,
        streakCorrect: 0,
      })
      expect(buildAccountabilityDigest([])).toEqual({
        pastDays: [],
        hitRate7d: null,
        hitRate30d: null,
        streakCorrect: 0,
      })
    })

    it('aggregates assessment-tier hits into per-day predicted/actual/correct + 7/30 rates', () => {
      const history = [
        {
          id: 5,
          date: '2026-05-09',
          eventAssessments: [{ correct: true }, { correct: true }, { correct: false }],
        },
        {
          id: 4,
          date: '2026-05-08',
          eventAssessments: [{ correct: true }],
        },
        {
          id: 3,
          date: '2026-05-07',
          eventAssessments: [{ correct: false }, { correct: false }],
        },
      ]
      const digest = buildAccountabilityDigest(history)
      // Sprint 5 Phase 1 D1 R1 — assessment-tier rows carry `ratePct: null`
      // because the per-day rate is derivable from predicted/actual.
      expect(digest.pastDays).toEqual([
        { date: '2026-05-09', predicted: 3, actual: 2, correct: true, ratePct: null },
        { date: '2026-05-08', predicted: 1, actual: 1, correct: true, ratePct: null },
        { date: '2026-05-07', predicted: 2, actual: 0, correct: false, ratePct: null },
      ])
      expect(digest.streakCorrect).toBe(2)
      // SWEEP-9 (#6): per-DAY mean (each day weight 1), matching the pastDays it returns alongside.
      // day1 2/3≈0.667, day2 1/1=1.0, day3 0/2=0 → mean=(0.667+1.0+0)/3=0.556→56. The old 50 was the
      // per-assessment blend (3/6) — the same headline-vs-detail contradiction #6 fixes upstream.
      expect(digest.hitRate7d).toBe(56)
      expect(digest.hitRate30d).toBe(56)
    })

    it('breaks the streak on first non-correct (false or null) day', () => {
      const history = [
        { id: 2, date: '2026-05-09', eventAssessments: [{ correct: true }] },
        { id: 1, date: '2026-05-08' },
        { id: 0, date: '2026-05-07', eventAssessments: [{ correct: true }] },
      ]
      const digest = buildAccountabilityDigest(history)
      expect(digest.pastDays[0]).toMatchObject({ correct: true })
      expect(digest.pastDays[1]).toMatchObject({ correct: null, predicted: 0, actual: 0 })
      expect(digest.streakCorrect).toBe(1)
    })

    it('keeps up to the latest 30 trading days while 7d rate only scores the latest 7', () => {
      const history = Array.from({ length: 31 }, (_, index) => {
        const day = 31 - index
        const date = `2026-05-${String(day).padStart(2, '0')}`
        const correct = index < 7 ? true : false
        return {
          id: day,
          date,
          eventAssessments: [{ correct }],
        }
      })

      const digest = buildAccountabilityDigest(history)

      expect(digest.pastDays).toHaveLength(30)
      expect(digest.pastDays[0]).toMatchObject({
        date: '2026-05-31',
        predicted: 1,
        actual: 1,
        correct: true,
      })
      expect(digest.pastDays.at(-1)?.date).toBe('2026-05-02')
      expect(digest.hitRate7d).toBe(100)
      expect(digest.hitRate30d).toBe(23)
      expect(digest.streakCorrect).toBe(7)
    })

    it('maps legacy day-level hitRate fallback into scored pastDays', () => {
      const digest = buildAccountabilityDigest([
        { id: 2, date: '2026-05-09', hitRate: 75 },
        { id: 1, date: '2026-05-08', hitRate: '1/4' },
      ])

      // Sprint 5 Phase 1 D1 R1 — legacy hitRate fallback rows carry
      // `ratePct` so the Research chart can show 75% / 25% directly
      // instead of collapsing to 100% / 0% via the binary `correct` flag.
      expect(digest.pastDays).toEqual([
        { date: '2026-05-09', predicted: 1, actual: 1, correct: true, ratePct: 75 },
        { date: '2026-05-08', predicted: 1, actual: 0, correct: false, ratePct: 25 },
      ])
      expect(digest.hitRate7d).toBe(50)
      expect(digest.streakCorrect).toBe(1)
    })
  })

  describe('normalizeDailyPrintPayload · accountability surface', () => {
    it('embeds accountability digest when analysisHistory passed', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { id: 'd-1', date: '2026-05-09', totalTodayPnl: 0 },
        analysisHistory: [
          {
            id: 9,
            date: '2026-05-09',
            eventAssessments: [{ correct: true }, { correct: true }],
          },
        ],
      })
      expect(payload.accountability.pastDays).toHaveLength(1)
      expect(payload.accountability.pastDays[0].correct).toBe(true)
      expect(payload.accountability.streakCorrect).toBe(1)
      expect(payload.accountability.hitRate7d).toBe(100)
    })

    it('collapses accountability to empty in insider-compressed mode', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: { id: 'd-1', date: '2026-05-09' },
        viewMode: 'insider-compressed',
        analysisHistory: [{ id: 1, date: '2026-05-09', eventAssessments: [{ correct: true }] }],
      })
      expect(payload.accountability).toEqual({
        pastDays: [],
        hitRate7d: null,
        hitRate30d: null,
        streakCorrect: 0,
      })
    })
  })

  describe('B-3 expanded: day-quoted-only topHolding, industryAllocation, weightPct, and totalVal', () => {
    const TWO_HOLDINGS = [
      {
        code: '2330',
        name: '測試甲',
        industry: '半導體',
        qty: 100,
        cost: 80,
        price: 100,
        value: 10000,
        dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
      },
      {
        code: '2317',
        name: '測試乙',
        industry: '電子',
        qty: 100,
        cost: 80,
        price: 150,
        value: 15000,
        dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
      },
    ]

    it('pickTopHolding skips unquoted holdings so stale 15,000 never exceeds 10,000 total (150%)', () => {
      const top = pickTopHolding(TWO_HOLDINGS, 10000)
      expect(top?.code).toBe('2330')
      expect(top?.value).toBe(10000)
      expect(top?.weightPct).toBeCloseTo(100, 5)
    })

    it('buildIndustryAllocation excludes unquoted holdings from value, pricedCount, and weightPct', () => {
      const rows = buildIndustryAllocation(
        TWO_HOLDINGS,
        [
          { code: '2330', todayPnl: 500 },
          { code: '2317', todayPnl: 900 },
        ],
        10000
      )
      const semi = rows.find((row) => row.industry === '半導體')
      const elec = rows.find((row) => row.industry === '電子')
      expect(semi).toMatchObject({ pricedCount: 1, value: 10000, weightPct: 100, todayPnl: 500 })
      expect(elec).toMatchObject({ pricedCount: 0, value: null, weightPct: null, todayPnl: null })
    })

    it('normalizeDailyPrintPayload uses only day-quoted totalVal and sets stale row weightPct to null', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'd-b3',
          date: '2026-12-23',
          totalTodayPnl: 500,
          changes: [
            { code: '2330', name: '測試甲', price: 100, changePct: 5.26, todayPnl: 500 },
            { code: '2317', name: '測試乙', price: 150, changePct: 6.38, todayPnl: 900 },
          ],
        },
        holdings: TWO_HOLDINGS,
      })
      expect(payload.totalVal).toBe(10000)
      expect(payload.topHolding?.code).toBe('2330')
      expect(payload.topHolding?.weightPct).toBeCloseTo(100, 5)
      expect(payload.changes.find((row) => row.code === '2330')?.weightPct).toBeCloseTo(100, 5)
      expect(payload.changes.find((row) => row.code === '2317')?.weightPct).toBeNull()
    })
  })

  describe('normalizeDailyPrintPayload · fixed-format reports print only their own numbers', () => {
    const fixedReport = {
      id: 'fixed-2026-12-28',
      date: '2026/12/28',
      time: '22:35',
      reportFormat: 'fixed',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '固定格式確認版',
      totalTodayPnl: 91000,
      changes: [
        { code: '2330', name: '台積電', qty: 1000, price: 1090, changePct: 9.0, todayPnl: 90000 },
        { code: '2317', name: '鴻海', qty: 1000, price: 401, changePct: 0.25, todayPnl: 1000 },
      ],
      fixedMarketNote: {
        schemaVersion: 1,
        kind: 'closing',
        dataDate: '2026-12-28',
        blocks: [
          {
            id: 'stats',
            type: 'stats',
            items: [
              { key: 'dayPnl', label: '當日損益', rawValue: 91000, rawPct: 6.5 },
              { key: 'marketValue', label: '市值', rawValue: 1491000, rawPct: null },
            ],
          },
        ],
      },
    }

    it('reads totalVal and portfolioReturnPct straight from fixed stats and blanks cumulativePnl', () => {
      const payload = normalizeDailyPrintPayload({
        dailyReport: fixedReport,
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1200, pnl: 300000 },
        ],
        totalVal: 1200000,
      })

      expect(payload.totalVal).toBe(1491000)
      expect(payload.totalTodayPnl).toBe(91000)
      expect(payload.portfolioReturnPct).toBe(6.5)
      expect(payload.rollCallRows.every((row) => row.cumulativePnl === null)).toBe(true)
      expect(payload.holdingsCount).toBe(2)
    })

    it('stays identical when live holdings and live totalVal are mutated', () => {
      const before = normalizeDailyPrintPayload({
        dailyReport: fixedReport,
        holdings: [
          { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1090, pnl: 190000 },
        ],
        totalVal: 1491000,
      })
      const after = normalizeDailyPrintPayload({
        dailyReport: fixedReport,
        holdings: [
          { code: '2454', name: '聯發科', qty: 5000, cost: 500, price: 9999, pnl: 9999999 },
        ],
        totalVal: 49995000,
      })

      expect({ ...after, createdAtMs: 0, expiresAtMs: 0 }).toEqual({
        ...before,
        createdAtMs: 0,
        expiresAtMs: 0,
      })
    })
  })

  describe('normalizeDailyPrintPayload · shared dayValuation return % parity with daily page', () => {
    const cache = {
      marketDate: '2026-12-29',
      prices: {
        9901: {
          price: 104,
          change: 2,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T13:45:00+08:00',
        },
        9902: {
          price: 50,
          change: null,
          asOf: '2026-12-29',
          fetchedAt: '2026-12-29T13:45:00+08:00',
        },
      },
    }

    it('matches readDayValuation for legacy AI reports with partial daily-change coverage', () => {
      const holdings = [
        { code: '9901', name: '測試甲', qty: 1000, cost: 90, price: 104 },
        { code: '9902', name: '測試乙', qty: 1000, cost: 45, price: 50 },
      ]
      const daily = readDayValuation(holdings, cache)
      const tagged = tagDayQuotes(holdings, cache)
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'legacy-partial-2026-12-29',
          date: '2026/12/29',
          totalTodayPnl: 2000,
          changes: [],
        },
        holdings: tagged,
        totalVal: 154000,
      })

      expect(daily.today.todayRetPct).toBeCloseTo((2000 / 102000) * 100, 6)
      expect(payload.portfolioReturnPct).toBe(daily.today.todayRetPct)
      expect(payload.portfolioReturnPct).not.toBeCloseTo((2000 / 152000) * 100, 4)
      expect(payload.portfolioReturnPct).not.toBeCloseTo((2000 / 154000) * 100, 4)
    })

    it('matches readDayValuation for untagged single-stock legacy AI reports (prior-close basis)', () => {
      const singleHolding = [{ code: '9901', name: '測試甲', qty: 1000, cost: 90, price: 104 }]
      const daily = readDayValuation(singleHolding, {
        marketDate: '2026-12-29',
        prices: { 9901: cache.prices[9901] },
      })
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'legacy-untagged-2026-12-29',
          date: '2026/12/29',
          totalTodayPnl: 2000,
          changes: [],
        },
        holdings: singleHolding,
        totalVal: 104000,
      })

      expect(payload.portfolioReturnPct).toBe(daily.today.todayRetPct)
      expect(payload.portfolioReturnPct).toBeCloseTo((2000 / 102000) * 100, 6)
      expect(payload.portfolioReturnPct).not.toBeCloseTo((2000 / 104000) * 100, 4)
    })

    it('keeps fixed-format closing reports pinned to their stored rawPct from readDayValuation', () => {
      const singleHolding = [{ code: '9901', name: '測試甲', qty: 1000, cost: 90, price: 104 }]
      const daily = readDayValuation(singleHolding, {
        marketDate: '2026-12-29',
        prices: { 9901: cache.prices[9901] },
      })
      const fixedReport = {
        id: 'fixed-2026-12-29',
        date: '2026/12/29',
        reportFormat: 'fixed',
        totalTodayPnl: 2000,
        changes: [{ code: '9901', name: '測試甲', qty: 1000, price: 104, todayPnl: 2000 }],
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-29',
          blocks: [
            {
              id: 'stats',
              type: 'stats',
              items: [
                {
                  key: 'dayPnl',
                  label: '當日損益',
                  rawValue: 2000,
                  rawPct: daily.today.todayRetPct,
                },
                { key: 'marketValue', label: '市值', rawValue: 104000, rawPct: null },
              ],
            },
          ],
        },
      }
      const payload = normalizeDailyPrintPayload({
        dailyReport: fixedReport,
        holdings: [{ code: '9902', name: '變動股', qty: 5000, cost: 10, price: 999 }],
        totalVal: 4995000,
      })

      expect(payload.portfolioReturnPct).toBe(daily.today.todayRetPct)
      expect(payload.totalVal).toBe(104000)
    })
  })

  describe('PD-70 item #3 · missingPriceCount disclosure', () => {
    it('exposes missingPriceCount when the largest holding lacks a day quote', () => {
      const holdings = [
        {
          code: '9901',
          name: '測試甲',
          industry: '半導體',
          qty: 1000,
          cost: 900,
          price: 1000,
          value: 1000000,
          dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
        },
        {
          code: '9902',
          name: '測試乙',
          industry: '電子',
          qty: 1000,
          cost: 400,
          price: 500,
          value: 500000,
          dayQuote: { day: '2026-12-23', current: true, price: 500, change: 10 },
        },
      ]
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'r-pd70-3',
          date: '2026-12-23',
          totalTodayPnl: 10000,
          changes: [{ code: '9902', name: '測試乙', price: 500, changePct: 2.04, todayPnl: 10000 }],
        },
        holdings,
      })

      expect(payload.missingPriceCount).toBe(1)
      expect(payload.totalVal).toBe(500000)
      expect(payload.topHolding?.code).toBe('9902')
    })
  })

  describe('PD-70 item #8 · unquoted group contribution is null, not 0', () => {
    it('sets groupContribution to null and renders — for an all-unquoted theme group', () => {
      const sections = buildThemeSections(
        [
          {
            code: '9901',
            name: '測試甲',
            industry: '金融',
            industryGroup: 'finance',
            changePct: null,
            todayPnl: null,
            cumulativePnl: null,
          },
        ],
        {}
      )
      expect(sections).toHaveLength(1)
      expect(sections[0].groupContribution).toBeNull()
      expect(sections[0].missingTodayPnlCount).toBe(1)
      expect(sections[0].narrative).toContain('群淨貢獻 —')
      expect(sections[0].narrative).not.toContain('群淨貢獻 +0')
    })

    it('tracks missingTodayPnlCount on partially-quoted theme groups', () => {
      const sections = buildThemeSections(
        [
          {
            code: '9902',
            name: '測試乙',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: 2,
            todayPnl: 4000,
            cumulativePnl: 10000,
          },
          {
            code: '9903',
            name: '測試丙',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: null,
            todayPnl: null,
            cumulativePnl: 5000,
          },
        ],
        {}
      )
      expect(sections[0].groupContribution).toBe(4000)
      expect(sections[0].missingTodayPnlCount).toBe(1)
      expect(sections[0].narrative).toContain('少算 1 檔無報價')
    })

    it('separates invalid-qty and missing-price omission reasons in theme narratives (C-fix-5 #5)', () => {
      const onlyInvalid = buildThemeSections(
        [
          {
            code: '9901',
            name: '測試甲',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: 2,
            todayPnl: 4000,
          },
          {
            code: '9902',
            name: '測試乙',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: 1,
            todayPnl: null,
            invalidQty: true,
          },
        ],
        {}
      )
      expect(onlyInvalid[0].missingQtyCount).toBe(1)
      expect(onlyInvalid[0].missingPriceCount).toBeUndefined()
      expect(onlyInvalid[0].narrative).toContain('（少算 1 檔股數讀不到）')
      expect(onlyInvalid[0].narrative).not.toContain('無報價')

      const both = buildThemeSections(
        [
          {
            code: '9901',
            name: '測試甲',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: 2,
            todayPnl: 4000,
          },
          {
            code: '9902',
            name: '測試乙',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: 1,
            todayPnl: null,
            invalidQty: true,
          },
          {
            code: '9903',
            name: '測試丙',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: null,
            todayPnl: null,
          },
          {
            code: '9904',
            name: '測試丁',
            industry: '半導體',
            industryGroup: 'ai_semi',
            changePct: null,
            todayPnl: null,
          },
        ],
        {}
      )
      expect(both[0].missingPriceCount).toBe(2)
      expect(both[0].missingQtyCount).toBe(1)
      expect(both[0].narrative).toContain('（少算 2 檔無報價、少算 1 檔股數讀不到）')
    })
  })
})

describe('PD-80 TDD · payload honesty (P-T3, P-T4, STOCK_META, laggard, popup-blocked)', () => {
  it('P-T3: accountability digest for a 2026/12/18 report excludes entries after 2026-12-18', () => {
    const history = [
      { id: 1, date: '2026/12/23', eventAssessments: [{ correct: true }] },
      { id: 2, date: '2026/12/22', eventAssessments: [{ correct: true }] },
      { id: 3, date: '2026/12/21', eventAssessments: [{ correct: true }] },
      { id: 4, date: '2026/12/18', eventAssessments: [{ correct: false }] },
      { id: 5, date: '2026/12/14', eventAssessments: [{ correct: true }] },
    ]
    const payload = normalizeDailyPrintPayload({
      dailyReport: { id: 'ai-1218', date: '2026/12/18', marketDate: '2026-12-18' },
      analysisHistory: history,
    })
    expect(payload.accountability.pastDays[0].date).toBe('2026/12/18')
    expect(payload.accountability.pastDays.map((d) => d.date)).toEqual(['2026/12/18', '2026/12/14'])
    expect(payload.accountability.hitRate7d).toBe(50)
    expect(payload.accountability.hitRate30d).toBe(50)
  })

  it('P-T4: fixed report with partial quotes carries note/footnote and hides topHolding and industry weightPct', () => {
    const fixedPartial = {
      id: 'fixed-partial',
      date: '2026/12/21',
      marketDate: '2026-12-21',
      reportFormat: 'fixed',
      analysisStage: 't0-preliminary',
      totalTodayPnl: 2000,
      pricedTodayPnlCount: 1,
      missingTodayPnlCount: 1,
      dataCoverage: { quotedCount: 1, quotableCount: 2 },
      changes: [
        { code: '2308', name: '台達電', qty: 1000, price: 100, changePct: 2, todayPnl: 2000 },
        { code: '9901', name: '測試甲', qty: 1000, price: null, changePct: null, todayPnl: null },
      ],
      fixedMarketNote: {
        schemaVersion: 1,
        kind: 'closing',
        dataDate: '2026-12-21',
        blocks: [
          {
            id: 'stats',
            type: 'stats',
            coverage: '1/2 檔有報價',
            footnote: '三個數字不含 1 檔沒有 12/21 收盤價的持股。',
            items: [
              { key: 'dayPnl', label: '當日損益', rawValue: 2000, rawPct: 2.04 },
              {
                key: 'marketValue',
                label: '市值',
                rawValue: 100000,
                note: '1/2 檔有報價',
                rawPct: null,
              },
            ],
          },
        ],
      },
    }
    const payload = normalizeDailyPrintPayload({
      dailyReport: fixedPartial,
      holdings: [
        { code: '2308', name: '台達電', industry: '錯誤產業' },
        { code: '9901', name: '測試甲', industry: '錯誤產業' },
      ],
    })
    expect(payload.totalVal).toBe(100000)
    expect(payload.fixedMarketValueNote).toBe('1/2 檔有報價')
    expect(payload.fixedStatsFootnote).toBe('三個數字不含 1 檔沒有 12/21 收盤價的持股。')
    expect(payload.topHolding).toBeNull()
    expect(payload.industryAllocation.every((row) => row.weightPct === null)).toBe(true)
  })

  it('uses STOCK_META industry for fixed reports and ignores live holdings industry', () => {
    const payload = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'fixed-meta',
        date: '2026/12/21',
        reportFormat: 'fixed',
        changes: [
          {
            code: '2308',
            name: '台達電',
            industry: '報告錯誤產業',
            qty: 1000,
            price: 100,
            todayPnl: 1000,
          },
          {
            code: '9901',
            name: '測試甲',
            industry: '報告錯誤產業',
            qty: 1000,
            price: 50,
            todayPnl: 500,
          },
        ],
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-21',
          blocks: [
            {
              id: 'stats',
              type: 'stats',
              items: [
                { key: 'dayPnl', rawValue: 1500, rawPct: 1.01 },
                { key: 'marketValue', rawValue: 150000, note: '2/2 檔有報價' },
              ],
            },
          ],
        },
      },
      holdings: [
        { code: '2308', industry: '現金' },
        { code: '9901', industry: '金融' },
      ],
    })
    expect(payload.rollCallRows.find((r) => r.code === '2308')?.industry).toBe('AI/伺服器')
    expect(payload.rollCallRows.find((r) => r.code === '9901')?.industry).toBe('其他')
  })

  it('omits 拖累 in theme narrative when the worst row did not lose money or is missing todayPnl', () => {
    const sections = buildThemeSections(
      [
        {
          code: '9901',
          name: '測試甲',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 3,
          todayPnl: 3000,
        },
        {
          code: '9902',
          name: '測試乙',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 0,
          todayPnl: 0,
        },
      ],
      {}
    )
    expect(sections[0].narrative).not.toContain('拖累')
  })

  it('maps popup-blocked and drops 預覽報告 from payload-too-large', () => {
    expect(resolvePdfExportErrorMessage('popup-blocked')).toContain('瀏覽器擋住了新分頁')
    expect(resolvePdfExportErrorMessage('payload-too-large')).not.toContain('預覽報告')
  })

  it('m3: payload-too-large says report is too long and drops clean-tabs advice', () => {
    const msg = resolvePdfExportErrorMessage('payload-too-large')
    expect(msg).toContain('這份報告太長，沒辦法用列印頁輸出')
    expect(msg).not.toContain('清理')
    expect(msg).not.toContain('分頁')
  })

  it('M2: omits topHolding and all weightPct when market value is null/0 or quotes are partial (legacy AI)', () => {
    const legacyNoMv = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-no-mv',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        analysisStage: 't1-confirmed',
        changes: [
          { code: '2330', name: '台積電', qty: 1000, price: 1000, changePct: 1, todayPnl: 10000 },
        ],
      },
      isPastArchiveExport: true,
    })
    expect(legacyNoMv.totalVal).toBeNull()
    expect(legacyNoMv.topHolding).toBeNull()
    expect(legacyNoMv.industryAllocation.every((row) => row.weightPct === null)).toBe(true)
    expect(legacyNoMv.changes.every((row) => row.weightPct === null)).toBe(true)

    const legacyZeroMv = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-zero-mv',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        totalVal: 0,
        analysisStage: 't1-confirmed',
        changes: [
          { code: '2330', name: '台積電', qty: 1000, price: 1000, changePct: 1, todayPnl: 10000 },
        ],
      },
      isPastArchiveExport: true,
    })
    expect(legacyZeroMv.topHolding).toBeNull()
    expect(legacyZeroMv.industryAllocation.every((row) => row.weightPct === null)).toBe(true)
    expect(legacyZeroMv.changes.every((row) => row.weightPct === null)).toBe(true)

    const legacyPartial = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'legacy-partial',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        totalVal: 100000,
        analysisStage: 't1-confirmed',
        changes: [
          { code: '2330', name: '台積電', qty: 100, price: 1000, changePct: 1, todayPnl: 1000 },
          { code: '2317', name: '鴻海', qty: 1000, price: null, changePct: null, todayPnl: null },
        ],
      },
      isPastArchiveExport: true,
    })
    expect(legacyPartial.partialQuotes).toBe(true)
    expect(legacyPartial.missingPriceCount).toBe(1)
    expect(legacyPartial.topHolding).toBeNull()
    expect(legacyPartial.industryAllocation.every((row) => row.weightPct === null)).toBe(true)
    expect(legacyPartial.changes.every((row) => row.weightPct === null)).toBe(true)
  })

  it('M3: classifies each rollCallRow missingReason consistently across payload counts, themes, and ignores quotedCount-todayCoveredCount subtraction', () => {
    const payload = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm3-missing-prev-close',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        changes: [
          { code: '3017', name: '奇鋐', qty: 1000, price: 600, changePct: 3.45, todayPnl: 8000 },
          { code: '2308', name: '台達電', qty: 1000, price: 420, changePct: null, todayPnl: null },
        ],
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-18',
          blocks: [
            {
              id: 'stats',
              type: 'stats',
              coverage: '2/2 檔有報價',
              items: [
                { key: 'marketValue', rawValue: 1020000, note: '2/2 檔有報價' },
                { key: 'dayPnl', rawValue: 8000, rawPct: 0.79 },
              ],
            },
          ],
        },
      },
    })
    expect(payload.missingPriceCount).toBe(0)
    expect(payload.missingPrevCloseCount).toBe(1)
    const row2308 = payload.rollCallRows.find((r) => r.code === '2308')
    const row3017 = payload.rollCallRows.find((r) => r.code === '3017')
    expect(row2308.missingReason).toBe('missing-prev-close')
    expect(row3017.missingReason).toBeNull()
    expect(payload.themeSections[0].missingPrevCloseCount).toBe(1)
    expect(payload.themeSections[0].missingPriceCount).toBeUndefined()
    expect(payload.themeSections[0].narrative).toContain('缺前一天收盤')
    expect(payload.themeSections[0].narrative).not.toContain('無報價')

    // Missing price only
    const missingPriceOnly = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm3-missing-price',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        changes: [
          { code: '3017', name: '奇鋐', qty: 1000, price: 600, changePct: 2, todayPnl: 4000 },
          { code: '2308', name: '台達電', qty: 1000, price: null, changePct: null, todayPnl: null },
        ],
      },
    })
    expect(missingPriceOnly.missingPriceCount).toBe(1)
    expect(missingPriceOnly.missingPrevCloseCount).toBe(0)
    expect(missingPriceOnly.rollCallRows.find((r) => r.code === '2308').missingReason).toBe(
      'missing-price'
    )
    expect(missingPriceOnly.themeSections[0].narrative).toContain('無報價')
    expect(missingPriceOnly.themeSections[0].narrative).not.toContain('缺前一天收盤')

    // Both missing price AND missing prev close in same industry
    const both = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm3-both',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        changes: [
          { code: '3017', name: '奇鋐', qty: 1000, price: 600, changePct: 2, todayPnl: 4000 },
          { code: '2308', name: '台達電', qty: 1000, price: 420, changePct: null, todayPnl: null },
          { code: '2313', name: '華通', qty: 1000, price: 0, changePct: null, todayPnl: null },
        ],
      },
    })
    expect(both.missingPriceCount).toBe(1)
    expect(both.missingPrevCloseCount).toBe(1)
    const semi = both.themeSections.find((s) => s.id === 'semi_downstream')
    expect(semi.narrative).toContain('1 檔無報價')
    expect(semi.narrative).toContain('1 檔缺前一天收盤')

    // dataCoverage subtraction quotedCount - todayCoveredCount must NOT fabricate missingPrevCloseCount
    const noSub = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm3-no-subtraction',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        dataCoverage: { totalCount: 2, quotedCount: 2, todayCoveredCount: 1 },
        changes: [
          { code: '3017', name: '奇鋐', qty: 1000, price: 600, changePct: 2, todayPnl: 4000 },
          { code: '2308', name: '台達電', qty: 1000, price: 420, changePct: 1, todayPnl: 4200 },
        ],
      },
    })
    expect(noSub.missingPrevCloseCount).toBe(0)
  })

  it('M4: scrubs PRIVATE_SENTINEL from entire compressed payload and strips arbitrary query params from returnUrl for all portfolios', () => {
    const SENTINEL = 'PRIVATE_SENTINEL'
    const compressed = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm4-compressed',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        reportFormat: 'fixed',
        analysisStage: 't1-confirmed',
        analysisStageLabel: SENTINEL,
        summary: `摘要含 ${SENTINEL}`,
        plainText: `正文含 ${SENTINEL}`,
        aiInsight: `AI含 ${SENTINEL}`,
        finmindConfirmation: { status: 'confirmed', note: SENTINEL },
        tomorrowActionCard: { title: SENTINEL },
        anomalies: [{ name: SENTINEL }],
        eventCorrelations: [{ name: SENTINEL }],
        eventAssessments: [{ title: SENTINEL }],
        needsReview: [{ title: SENTINEL }],
        accuracyDebriefAudit: {
          provided: true,
          complied: false,
          citedDates: ['2026-12-17'],
          citedTitles: [SENTINEL],
        },
        changes: [
          { code: '9999', name: SENTINEL, qty: 100, price: 100, changePct: 1, todayPnl: 100 },
        ],
        fixedMarketNote: {
          schemaVersion: 1,
          kind: 'closing',
          dataDate: '2026-12-18',
          complianceMode: 'insider',
          blocks: [
            { id: 'summary', type: 'summary', text: SENTINEL },
            {
              id: 'stats',
              type: 'stats',
              coverage: SENTINEL,
              footnote: SENTINEL,
              items: [
                { key: 'marketValue', rawValue: 10000, note: SENTINEL },
                { key: 'dayPnl', rawValue: 100, rawPct: 1 },
              ],
            },
            {
              id: 'missing',
              type: 'list',
              title: '缺漏',
              items: [`沒算進損益和市值：${SENTINEL}。`],
            },
          ],
        },
      },
      holdings: [{ code: '9999', name: SENTINEL, qty: 100, price: 100 }],
      viewMode: 'insider-compressed',
      portfolioId: 'demo',
      returnUrl: `/portfolio/demo/daily?expandedStock=${SENTINEL}&date=2026-12-18`,
    })
    expect(JSON.stringify(compressed)).not.toContain(SENTINEL)
    expect(compressed.returnUrl).toBe('/portfolio/demo/daily?date=2026-12-18')

    const retail = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'm4-retail',
        date: '2026/12/18',
        marketDate: '2026-12-18',
        analysisStage: 't1-confirmed',
        changes: [],
      },
      portfolioId: 'me',
      returnUrl: '/portfolio/me/daily?expandedStock=2330&date=2026-12-18&extra=bad',
    })
    expect(retail.returnUrl).toBe('/portfolio/me/daily?date=2026-12-18')
  })

  it('§11.5: unreadable report date yields insufficientData accountability instead of full history', () => {
    const payload = normalizeDailyPrintPayload({
      dailyReport: {
        id: 'bad-date-acc',
        date: 'invalid-date',
        marketDate: '',
        analysisStage: 't1-confirmed',
        changes: [],
      },
      analysisHistory: [
        { date: '2026/12/18', hitRate: 80 },
        { date: '2026/12/23', hitRate: 100 },
      ],
    })
    expect(payload.accountability).toEqual({
      pastDays: [],
      hitRate7d: null,
      hitRate30d: null,
      streakCorrect: 0,
      insufficientData: true,
    })
  })

  it('O6: summarizeChangeCounts treats blank/missing/-- changePct as unknown, not flat, while keeping real 0 and numeric strings', () => {
    expect(
      summarizeChangeCounts([
        { changePct: '' },
        { changePct: '   ' },
        { changePct: null },
        { changePct: undefined },
        { changePct: '--' },
        {},
        { changePct: 0 },
        { changePct: '0' },
        { changePct: '1.2' },
        { changePct: '-3.5' },
      ])
    ).toEqual({
      positiveCount: 1,
      negativeCount: 1,
      flatCount: 2,
      alertCount: 1,
    })
  })

  it('fix-4: past-archive legacy r.totalVal matches old behavior across all 13 numeric/edge inputs', () => {
    /** @type {Array<{ label: string, input: unknown, expected: number | null }>} */
    const cases = [
      { label: 'number', input: 125000, expected: 125000 },
      { label: 'zero', input: 0, expected: 0 },
      { label: 'negative', input: -500, expected: -500 },
      { label: 'numeric-string', input: '1050', expected: null },
      { label: 'empty-string', input: '', expected: null },
      { label: 'space-string', input: ' ', expected: null },
      { label: 'null', input: null, expected: null },
      { label: 'undefined', input: undefined, expected: null },
      { label: 'NaN', input: NaN, expected: null },
      { label: 'Infinity', input: Infinity, expected: null },
      { label: 'alpha-string', input: 'abc', expected: null },
      { label: 'boolean-true', input: true, expected: null },
      { label: 'array', input: [], expected: null },
    ]
    for (const c of cases) {
      const payload = normalizeDailyPrintPayload({
        dailyReport: /** @type {any} */ ({
          id: `fix4-${c.label}`,
          date: '2026/12/18',
          marketDate: '2026-12-18',
          analysisStage: 't1-confirmed',
          totalVal: c.input,
          changes: [],
        }),
        isPastArchiveExport: true,
      })
      expect(payload.totalVal, c.label).toBe(c.expected)
    }
  })

  it('fix-4: normalizeCutoffDateKey string comparison matches old behavior on valid/invalid/blank dates', () => {
    expect(normalizeCutoffDateKey('2026-1-5')).toBe('2026-01-05')
    expect(normalizeCutoffDateKey('2026/01/05')).toBe('2026-01-05')
    expect(normalizeCutoffDateKey('2026-13-01')).toBe('')
    expect(normalizeCutoffDateKey('2026-01-32')).toBe('')
    expect(normalizeCutoffDateKey('2026-00-10')).toBe('')
    expect(normalizeCutoffDateKey('')).toBe('')
    expect(normalizeCutoffDateKey('   ')).toBe('')
    expect(normalizeCutoffDateKey(null)).toBe('')
  })
})

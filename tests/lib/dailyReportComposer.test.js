import { describe, expect, it } from 'vitest'
import { buildDailyChanges } from '../../src/lib/dailyAnalysisRuntime.js'
import { composeDailyReportRitual } from '../../src/lib/dailyReportComposer.js'
import { GOOD_DAILY_REPORT_2026_05_12 } from '../fixtures/dailyReports.js'

function fullReport(overrides = {}) {
  return {
    analysisStatus: 'succeeded',
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
    ],
    ...overrides,
  }
}

function buildMissingAndFlatChangeRows() {
  const holdings = [
    { code: '2313', name: '華通', type: '股票', cost: 50, qty: 1000, price: 50 },
    { code: '00637L', name: '滬深300正2', type: 'ETF', cost: 20, qty: 1000, price: 20 },
  ]
  const changes = buildDailyChanges({
    holdings,
    priceMap: {
      '00637L': { price: 20, yesterday: 20, change: 0, changePct: 0 },
    },
    resolveHoldingPrice: (holding) => holding.price,
    getHoldingUnrealizedPnl: (holding) => (holding.price - holding.cost) * holding.qty,
    getHoldingReturnPct: (holding) => Math.round((holding.price / holding.cost - 1) * 10000) / 100,
  })
  return { holdings, changes }
}

describe('lib/dailyReportComposer', () => {
  it('builds hero, pillars, per-holding actions, archive, and hit rows', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'd1',
        date: '2026/04/26',
        time: '18:40',
        aiInsight: '今日收盤先看基本面與事件驗證。',
        changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
      }),
      analysisHistory: [
        fullReport({
          id: 'd0',
          date: '2026/04/25',
          hitRate: 67,
          eventAssessments: [{ correct: true }, { correct: false }],
        }),
      ],
    })

    expect(ritual.hero.text).toContain('今日收盤')
    expect(ritual.pillars.map((pillar) => pillar.title)).toEqual(['基本面', '事件', '風險'])
    expect(ritual.holdingActions[0]).toMatchObject({ code: '2330', action: '續抱' })
    expect(ritual.archive.map((item) => item.date)).toEqual(['2026/04/26', '2026/04/25'])
    expect(ritual.hitRows[0].rate).toBe(50)
  })

  it('SWEEP-11 (#5): preserves decimals in numbers — never splits hero at a decimal point', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'dec1',
        date: '2026/04/26',
        time: '18:40',
        aiInsight: '營收年增 3.5%，毛利率 42.7%，CPI 3.2% 符合預期。延續觀察。',
        changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
      }),
      analysisHistory: [],
    })
    // Old splitter cut at the first ASCII '.' → '營收年增 3'. Decimals must survive.
    expect(ritual.hero.text).toContain('3.5%')
    expect(ritual.hero.text).toContain('42.7%')
    expect(ritual.hero.text).not.toBe('營收年增 3')
  })

  // Phase 6.6 R3 fix #2 (Charter P3 triangulated P0 · user-flagged
  // "前一天看不到"): widened archive eligibility from
  // `hasGenuineAiStockSignals` (TRUE only when full AI stock signals
  // exist) to `getReportUsableTier !== UNUSABLE` (TRUE for SUMMARY,
  // DATA_ONLY, or FULL — only excludes UNUSABLE reports with no
  // aiInsight, no signals, AND no datasets).
  //
  // Pre-R3 the archive timeline silently hid SUMMARY/DATA_ONLY/
  // quota-degraded historical reports — the user couldn't open them
  // via archive timeline OR `?date=` deep-link. Per Codex R2 NEW-4 +
  // Qwen R2 CV-3, widening is safe because downstream READY rendering
  // still gates on `isFullUsableDailyReport`, so a SUMMARY archive
  // entry routes through PARTIAL not READY.
  //
  // This test was renamed to lock the new (post-widening) behavior.
  it('archive includes SUMMARY/legacy reports but excludes UNUSABLE (R3 fix #2)', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'genuine-latest',
        date: '2026/05/17',
        aiInsight: '今日全檔 AI 判定完成。',
      }),
      analysisHistory: [
        fullReport({
          id: 'genuine-yesterday',
          date: '2026/05/16',
          aiInsight: '昨日 AI 判定完成。',
        }),
        // SUMMARY: aiInsight present but no stockSignalMeta — pre-R3
        // was filtered out, post-R3 should appear in archive.
        {
          id: 'legacy-pre-contract',
          date: '2026/05/11',
          analysisStatus: 'succeeded',
          aiInsight: '舊報告，當時尚無逐檔 AI 判定。',
        },
        // SUMMARY: legacy-upgraded with stockSignalMeta but
        // contractEnabled=false and validCount=0. Has aiInsight.
        // Pre-R3 filtered out, post-R3 should appear.
        {
          id: 'legacy-upgraded',
          date: '2026/05/10',
          analysisStatus: 'succeeded',
          aiInsight: '舊報告被前端 upgrade。',
          stockSignalMeta: { contractEnabled: false, source: 'legacy-upgrade', validCount: 0 },
        },
        // SUMMARY: explicit partial report with empty contract remains
        // usable in archive. The new hard gate only fails
        // targetCount > 0 && validCount === 0.
        {
          id: 'partial-empty-contract',
          date: '2026/05/09',
          analysisStatus: 'partial',
          aiInsight: '空合約 partial 報告。',
          stockSignalMeta: { contractEnabled: true, targetCount: 0, validCount: 0 },
        },
        // UNUSABLE: failed + no aiInsight + missing-stock-signals-block.
        // Should STILL be excluded post-R3 (no useful content).
        {
          id: 'failed-missing-block',
          date: '2026/05/08',
          analysisStatus: 'failed',
          aiInsight: '失敗診斷保留給操作者，不進可用 archive。',
          stockSignalMeta: {
            contractEnabled: true,
            source: 'missing-stock-signals-block',
            targetCount: 20,
            validCount: 0,
          },
        },
      ],
    })

    // Post-R3: SUMMARY archive entries are visible to the user.
    expect(ritual.archive.map((item) => item.date)).toEqual([
      '2026/05/17',
      '2026/05/16',
      '2026/05/11',
      '2026/05/10',
      '2026/05/09',
    ])
    expect(ritual.archive.map((item) => item.report.id)).toEqual([
      'genuine-latest',
      'genuine-yesterday',
      'legacy-pre-contract',
      'legacy-upgraded',
      'partial-empty-contract',
    ])
    // Failed diagnostics should remain excluded even when preserving
    // operator-facing insight/error context on the report object.
    expect(ritual.archive.find((item) => item.report.id === 'failed-missing-block')).toBeUndefined()
  })

  // 2026-06-02 W1-B-P0 R2 (Codex hostile review pushback): cover
  // selection paths the initial PR did not assert. These tests prove
  // (a) `panelDailyReport=null + history` flows through canonical sort
  // not insertion order, (b) tier-before-stage contract is intentional,
  // (c) tied same-date same-stage rows fall to insertion order from
  // `[dailyReport, ...history]`, (d) malformed history entries do not
  // reach the comparator, (e) the 90-entry cap drops oldest entries
  // after the canonical sort.
  describe('archive selection edge cases (W1-B-P0 R2)', () => {
    it('selects the canonical newest archive entry when dailyReport is null', () => {
      const ritual = composeDailyReportRitual({
        dailyReport: null,
        analysisHistory: [
          fullReport({ id: 'r-old', date: '2026/05/14' }),
          fullReport({ id: 'r-mid', date: '2026/05/15' }),
          fullReport({ id: 'r-latest', date: '2026/05/16' }),
        ],
      })
      expect(ritual.archive.map((item) => item.date)).toEqual([
        '2026/05/16',
        '2026/05/15',
        '2026/05/14',
      ])
      // The composer's selectedReport fallback (`archive[0]`) must reflect
      // the canonical newest entry, not insertion order from the array.
      expect(ritual.report?.id).toBe('r-latest')
    })

    it('honors tier-before-stage: same-date FULL t0 beats SUMMARY t1', () => {
      // Tier-rank precedes stage-rank in compareDailyReportsByCanonicalPriority
      // (dailyReportContract.js:344-355). This is the canonical contract: a
      // FULL t0-preliminary report carries richer signals than a SUMMARY-only
      // t1-confirmed (which by definition has aiInsight without stockSignalMeta).
      // The composer dedup honors this contract without re-implementing it.
      //
      // Note: the `fullReport({})` test helper alone returns a DATA_ONLY tier
      // (stockSignalMeta + stockBreakdownRows + analysisStatus succeeded, but
      // no aiInsight). Add aiInsight to push the row up to FULL tier so the
      // contract test reflects real production input shape.
      const fullT0 = fullReport({
        id: 'today-full-t0',
        date: '2026/05/17',
        analysisStage: 't0-preliminary',
        aiInsight: 'Today FULL t0 preliminary insight with signals.',
      })
      const summaryT1 = {
        id: 'today-summary-t1',
        date: '2026/05/17',
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        aiInsight: 'Today summary t1 confirmed but no signals.',
      }
      const ritual = composeDailyReportRitual({
        dailyReport: fullT0,
        analysisHistory: [summaryT1],
      })
      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('today-full-t0')
    })

    it('keeps insertion order when same-date entries tie on tier and stage', () => {
      // When two same-date rows share tier (FULL) and stage (t1-confirmed),
      // compareDailyReportsByCanonicalPriority falls through to
      // reportSortValue (numeric id → generatedAt → marketDate → date).
      // For legacy rows without a numeric id or generatedAt, the result is
      // 0 and `bestByDate.set` preserves the first insertion. The composer
      // builds the candidate list from `[dailyReport, ...history]`, so the
      // current report wins ties, which is the desired UX (don't
      // accidentally fall back to history on a draw).
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({
          id: 'today-1800',
          date: '2026/05/17',
          time: '18:00',
          analysisStage: 't1-confirmed',
        }),
        analysisHistory: [
          fullReport({
            id: 'today-1840',
            date: '2026/05/17',
            time: '18:40',
            analysisStage: 't1-confirmed',
          }),
        ],
      })
      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('today-1800')
    })

    it('treats analysisStageLabel-only legacy rows as ties (falls to insertion order)', () => {
      // Legacy rows may carry only `analysisStageLabel` (display string) and
      // no canonical `analysisStage` rank field. The comparator only reads
      // `analysisStage`, so legacy collisions default to insertion-order
      // tie-break. Current report still wins, preserving the today-vs-history
      // invariant.
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({
          id: 'today-legacy-label',
          date: '2026/05/17',
          analysisStageLabel: 't1 確認',
        }),
        analysisHistory: [
          fullReport({
            id: 'history-legacy-label',
            date: '2026/05/17',
            analysisStageLabel: 't0 預檢',
          }),
        ],
      })
      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('today-legacy-label')
    })

    it('filters out malformed history entries before the comparator runs', () => {
      // `.filter(Boolean)` removes null/undefined; the tier check rejects
      // strings/numbers/arrays (they coerce to UNUSABLE). The comparator
      // never sees malformed values, so dedup remains stable.
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({ id: 'r-today', date: '2026/05/17' }),
        analysisHistory: [
          null,
          undefined,
          'not-a-report',
          [],
          { invalid: true },
          fullReport({ id: 'r-yesterday', date: '2026/05/16' }),
        ],
      })
      expect(ritual.archive.map((item) => item.date)).toEqual(['2026/05/17', '2026/05/16'])
    })

    it('drops oldest entries when total exceeds the canonical 90-cap', () => {
      // The cap is applied AFTER the canonical sort, so the trimmed entries
      // are guaranteed to be the chronologically oldest. Callers that rely
      // on selecting a specific historical date must ensure the date stays
      // within the 90-day window; selection outside the window falls back
      // to archive[0] (newest). This is documented as a pre-existing
      // contract; W1-B-P0 R2 locks the behavior with this test.
      //
      // Build 120 unique sortable dates using a 4-month span (no string-sort
      // pitfalls from invalid `2026/02/89` style fakes that earlier broke
      // lexical comparison).
      const history = []
      let day = 1
      const months = [
        { mm: '01', total: 31 }, // Jan 2026
        { mm: '02', total: 28 },
        { mm: '03', total: 31 },
        { mm: '04', total: 30 },
      ]
      for (const { mm, total } of months) {
        for (let d = 1; d <= total; d += 1) {
          const dd = String(d).padStart(2, '0')
          history.push(
            fullReport({ id: `r-${String(day).padStart(3, '0')}`, date: `2026/${mm}/${dd}` })
          )
          day += 1
        }
      }
      expect(history.length).toBe(120)
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({ id: 'r-today', date: '2026/05/17' }),
        analysisHistory: history,
      })
      expect(ritual.archive.length).toBe(90)
      // The retained tail is the 89 most-recent history dates after
      // today's report, not the first 89 by array order — proves
      // "sort then slice", not "slice then sort".
      const dates = ritual.archive.map((item) => item.date)
      expect(dates[0]).toBe('2026/05/17') // today still leads
      // After today, history sorted desc: 2026/04/30, 04/29, ..., earliest 30 days dropped
      expect(dates[1]).toBe('2026/04/30')
      const earliestKept = dates[dates.length - 1]
      // Kept 89 history rows out of 120 → drops oldest 31 → earliest kept
      // = 120 - 89 + 1 = day 32 in the iteration order = 2026/02/01
      expect(earliestKept).toBe('2026/02/01')
    })
  })

  // 2026-06-02 W1-B-P0 fix (cross-LLM deep scan P0):
  // Pre-fix `.findIndex` kept first occurrence per date. `[dailyReport,
  // ...history]` puts in-flight t0-preliminary first; when t1-confirmed
  // later landed in `history`, t1 was silently dropped. Users saw the
  // partial state on refresh even though confirmation had succeeded.
  // The fix uses canonical priority comparator so the best report per
  // date wins independent of array insertion order.
  describe('same-date archive dedup uses canonical priority comparator (W1-B-P0)', () => {
    it('prefers t1-confirmed over t0-preliminary even when t0 is first in the array', () => {
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({
          id: 't0-preliminary-today',
          date: '2026/05/17',
          analysisStage: 't0-preliminary',
          analysisStageLabel: 't0 預檢',
          aiInsight: 't0 preliminary insight.',
        }),
        analysisHistory: [
          fullReport({
            id: 't1-confirmed-today',
            date: '2026/05/17',
            analysisStage: 't1-confirmed',
            analysisStageLabel: 't1 確認',
            aiInsight: 't1 confirmed insight.',
          }),
        ],
      })

      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('t1-confirmed-today')
    })

    it('still picks t1-confirmed when the order is reversed (regression guard)', () => {
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({
          id: 't1-confirmed-today',
          date: '2026/05/17',
          analysisStage: 't1-confirmed',
        }),
        analysisHistory: [
          fullReport({
            id: 't0-preliminary-today',
            date: '2026/05/17',
            analysisStage: 't0-preliminary',
          }),
        ],
      })

      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('t1-confirmed-today')
    })

    it('keeps the higher tier (FULL over SUMMARY) when both share the same date', () => {
      const fullToday = fullReport({
        id: 'today-full',
        date: '2026/05/17',
        aiInsight: 'Today full report.',
      })
      // Same date but SUMMARY tier (no stockSignalMeta with valid signals).
      const summaryToday = {
        id: 'today-summary',
        date: '2026/05/17',
        analysisStatus: 'succeeded',
        aiInsight: 'Today summary only.',
      }
      const ritual = composeDailyReportRitual({
        dailyReport: summaryToday,
        analysisHistory: [fullToday],
      })
      const todayItem = ritual.archive.find((item) => item.date === '2026/05/17')
      expect(todayItem?.report.id).toBe('today-full')
    })

    it('keeps separate entries when the same id appears under different dates', () => {
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({ id: 'r-1', date: '2026/05/17' }),
        analysisHistory: [
          fullReport({ id: 'r-2', date: '2026/05/16' }),
          fullReport({ id: 'r-3', date: '2026/05/15' }),
        ],
      })

      expect(ritual.archive.map((item) => item.date)).toEqual([
        '2026/05/17',
        '2026/05/16',
        '2026/05/15',
      ])
    })

    it('preserves the existing across-date sort order (latest first) after the comparator-based dedup', () => {
      const ritual = composeDailyReportRitual({
        // Mixed order on purpose — comparator should re-sort by date desc.
        dailyReport: fullReport({ id: 'r-mid', date: '2026/05/16' }),
        analysisHistory: [
          fullReport({ id: 'r-old', date: '2026/05/14' }),
          fullReport({ id: 'r-latest', date: '2026/05/17' }),
        ],
      })

      expect(ritual.archive.map((item) => item.date)).toEqual([
        '2026/05/17',
        '2026/05/16',
        '2026/05/14',
      ])
    })

    it('caps the archive at the canonical 90-entry window', () => {
      const history = Array.from({ length: 120 }, (_, idx) => {
        const date = new Date(Date.UTC(2026, 0, idx + 1))
        const dateKey = [
          date.getUTCFullYear(),
          String(date.getUTCMonth() + 1).padStart(2, '0'),
          String(date.getUTCDate()).padStart(2, '0'),
        ].join('/')
        return fullReport({ id: `r-${idx + 1}`, date: dateKey })
      })
      const ritual = composeDailyReportRitual({
        dailyReport: fullReport({ id: 'r-today', date: '2026/05/17' }),
        analysisHistory: history,
      })
      expect(ritual.archive.length).toBe(90)
    })
  })

  it('archive excludes diagnostic reports by default and includes them when explicitly requested', () => {
    const input = {
      dailyReport: fullReport({
        id: 'genuine-latest',
        date: '2026/05/17',
        aiInsight: '今日全檔 AI 判定完成。',
      }),
      analysisHistory: [
        {
          id: 'tagged-failed',
          date: '2026/05/16',
          _diagnosticOnly: true,
          analysisStatus: 'failed',
          aiError: { message: 'AI failed' },
          changes: [{ code: '2330', name: '台積電', changePct: 1.2 }],
        },
        {
          id: 'legacy-failed',
          date: '2026/05/15',
          analysisStatus: 'failed',
          aiError: { message: 'legacy AI failed' },
          changes: [{ code: '2330', name: '台積電', changePct: -1.2 }],
        },
      ],
    }

    const strictArchive = composeDailyReportRitual(input).archive.map((item) => item.report.id)
    const diagnosticArchive = composeDailyReportRitual(input, {
      excludeDiagnostic: false,
    }).archive.map((item) => item.report.id)

    expect(strictArchive).toEqual(['genuine-latest'])
    expect(diagnosticArchive).toEqual(['genuine-latest', 'tagged-failed', 'legacy-failed'])
  })

  it('archive items are holding-sanitized before composer pickup', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'current-report',
        date: '2026/05/16',
        time: '18:40',
        aiInsight: '今日台積電維持計畫。',
        changes: [{ code: '2330', name: '台積電', changePct: 1.2 }],
      }),
      analysisHistory: [
        fullReport({
          id: 'archive-report',
          date: '2026/05/15',
          time: '18:20',
          aiInsight: '聯發科 2454 拉回，但台積電 2330 續強。',
          changes: [
            { code: '2454', name: '聯發科', changePct: -2.8 },
            { code: '2330', name: '台積電', changePct: 1.7 },
          ],
          stockSignalMeta: { contractEnabled: true, targetCount: 2, validCount: 2 },
          stockBreakdownRows: [
            { code: '2454', name: '聯發科', signal: '逆風 · 留意停損', rowKind: 'signal' },
            { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
          ],
        }),
      ],
      holdings: [{ code: '2330', name: '台積電' }],
      selectedDate: '2026-05-15',
    })

    expect(ritual.report).toMatchObject({ id: 'archive-report', date: '2026/05/15' })
    expect(ritual.report.aiInsight).toContain('非持倉標的')
    expect(ritual.report.aiInsight).not.toContain('聯發科')
    expect(ritual.report.aiInsight).not.toContain('2454')
    expect(ritual.report.stockBreakdownRows).toEqual([
      expect.objectContaining({ code: '2330', name: '台積電' }),
    ])
    expect(ritual.holdingActions).toEqual([
      expect.objectContaining({ code: '2330', name: '台積電' }),
    ])
    expect(ritual.state).toBe('ready')
  })

  it('says no displayable latest analysis when report insight is missing', () => {
    const ritual = composeDailyReportRitual({ dailyReport: null })

    expect(ritual.hero.waiting).toBe(true)
    expect(ritual.hero.text).toBe('目前沒有可顯示的最新收盤分析')
  })

  it('keeps ready hero plain while preserving raw markdown in copied daily text', () => {
    const insight = [
      '## 今日重點',
      '大盤站穩季線，半導體權值股反彈。',
      '',
      '| 個股 | 影響 |',
      '| --- | --- |',
      '| 2330 | 高 |',
      '',
      '- 明天先看量能。',
    ].join('\n')

    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...fullReport({
          id: 'markdown-report',
          date: '2026/05/01',
          time: '18:40',
          aiInsight: insight,
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
        }),
      },
    })

    expect(ritual.state).toBe('ready')
    expect(ritual.hero.text.length).toBeLessThanOrEqual(90)
    expect(ritual.hero.text).toContain('大盤站穩季線')
    expect(ritual.hero.text).not.toMatch(/#|\| |\*\*|- 明天|\n\n/)
    expect(ritual.copyText).toContain('## 今日重點')
    expect(ritual.copyText).toContain('| 個股 | 影響 |')
  })

  it('uses a concise hero sentence and a distinct fallback sentence for fundamentals', () => {
    const longFirstSentence = '第一句很長'.repeat(25)
    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...fullReport({
          id: 'long-markdown-report',
          date: '2026/05/01',
          time: '18:40',
          aiInsight: [
            '# 今日收盤報告',
            `${longFirstSentence}。`,
            '第二句改談基本面，讓三支柱不要複製 hero。',
          ].join('\n'),
          changes: [{ code: '2330', name: '台積電', changePct: 2.1, todayPnl: 100 }],
        }),
      },
    })

    expect(ritual.hero.text.length).toBeLessThanOrEqual(90)
    expect(ritual.hero.text.endsWith('…')).toBe(true)
    expect(ritual.pillars[0].body).toContain('第二句改談基本面')
    expect(ritual.pillars[0].body).not.toBe(ritual.hero.text)
  })

  it('derives less trigger-happy holding actions and includes actions plus hit rows in copy', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...fullReport({
          date: '2026-04-26',
          aiInsight: '今日摘要完整。',
          changes: [
            { code: '2330', name: '台積電', changePct: 7, todayPnl: 1000 },
            { code: '2454', name: '聯發科', changePct: 9, todayPnl: 2000 },
            { code: '3037', name: '欣興', changePct: -5, todayPnl: -500 },
            { code: '2308', name: '台達電', changePct: -9, todayPnl: -1200 },
          ],
        }),
      },
      analysisHistory: [{ date: '2026-04-25', hitRate: 75 }],
      selectedDate: '2026-04-26',
    })

    expect(ritual.holdingActions.map((item) => item.action)).toEqual([
      '續抱',
      '減碼分批',
      '續抱',
      '減碼或停損',
    ])
    expect(ritual.copyText).toContain('每檔今日該做')
    expect(ritual.copyText).toContain('台積電 2330')
    expect(ritual.copyText).toContain('命中率')
    expect(ritual.copyText).toContain('每檔今日該做：\n台積電 2330：')
    expect(ritual.copyText).toContain('\n聯發科 2454')
    expect(ritual.copyText).not.toContain('每檔今日該做：；')
    expect(ritual.copyText).not.toContain('；台積電')
    expect(ritual.copyText).not.toContain(
      '台積電 2330：續抱：今日漲跌 7.0%，先照原計畫檢查。；聯發科'
    )
  })

  it('renders missing quote changePct as NA while true zero remains flat copy', () => {
    const { holdings, changes } = buildMissingAndFlatChangeRows()

    expect(changes.find((change) => change.code === '2313')?.changePct).toBeNull()
    expect(changes.find((change) => change.code === '00637L')?.changePct).toBe(0)

    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...GOOD_DAILY_REPORT_2026_05_12,
        id: 'number-null-regression',
        changes,
      },
      holdings,
    })

    const missingQuoteAction = ritual.holdingActions.find((item) => item.code === '2313')
    const flatQuoteAction = ritual.holdingActions.find((item) => item.code === '00637L')

    expect(missingQuoteAction?.reason).toContain('今日漲跌 NA')
    expect(missingQuoteAction?.reason).not.toContain('今日漲跌 0')
    expect(flatQuoteAction?.reason).toContain('今日漲跌 0')
    expect(ritual.copyText).toContain('華通 2313：續抱：今日漲跌 NA')
    expect(ritual.copyText).toContain('滬深300正2 00637L：續抱：今日漲跌 0')
  })

  it('uses whitelisted signal and verdict for holding action copy', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...fullReport({
          date: '2026-05-11',
          aiInsight: '今日摘要完整。',
          changes: [
            {
              code: '2330',
              name: '台積電',
              signal: '順風 · 加碼有理',
              verdict: '外資續買且月營收仍新鮮。',
              action: '續抱',
            },
          ],
        }),
      },
    })

    expect(ritual.holdingActions[0]).toMatchObject({
      action: '順風 · 加碼有理',
      reason: '外資續買且月營收仍新鮮',
    })
  })

  it('keeps non-whitelisted legacy action copy without treating it as a stock signal', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: {
        ...fullReport({
          date: '2026-05-11',
          aiInsight: '今日摘要完整。',
          changes: [
            {
              code: '2454',
              name: '聯發科',
              signal: '看多',
              action: '減碼',
              reason: '跌破短線支撐。',
            },
          ],
        }),
      },
    })

    expect(ritual.holdingActions[0]).toMatchObject({
      action: '減碼',
      reason: '跌破短線支撐',
    })
  })

  // Phase 4D — composer hit-rows now use the canonical
  // `resolveAccountabilityHit` (same as dashboardWeeklyHitRate.scoreEntry).
  // Pre-R4 the composer only honoured `correct === true/false`, ignoring
  // `hit/isHit/mark/check/check_or_x` aliases — same data showed
  // different hit rates on different surfaces.
  it('hit rows count `mark`/`hit`/`isHit`/`check` aliases via shared resolver', () => {
    const ritual = composeDailyReportRitual({
      dailyReport: fullReport({
        id: 'd-main',
        date: '2026/04/28',
        aiInsight: '今日摘要',
      }),
      analysisHistory: [
        {
          id: 'h-aliases',
          date: '2026/04/27',
          eventAssessments: [
            { correct: true }, // canonical
            { hit: true }, // alias
            { mark: '✓' }, // glyph
            { check: '✗' }, // glyph (miss)
            { isHit: false }, // alias (miss)
            { mark: '○' }, // unknown (excluded)
          ],
        },
      ],
    })

    // 3 hits + 2 misses out of 5 scored → 60%. Pre-R4 only counted
    // `correct: true` → 1/1 = 100%; the new behaviour matches
    // dashboardWeeklyHitRate.scoreEntry semantics.
    expect(ritual.hitRows.find((row) => row.label === '04/27')?.rate).toBe(60)
  })

  it('counts one canonical hit-rate row when history contains same-day t0 and t1 reports', () => {
    const ritual = composeDailyReportRitual({
      analysisHistory: [
        {
          id: 101,
          date: '2026/07/18',
          analysisStage: 't0-preliminary',
          analysisVersion: 1,
          eventAssessments: [{ correct: false }],
        },
        {
          id: 202,
          marketDate: '2026-07-18',
          analysisStage: 't1-confirmed',
          analysisVersion: 2,
          eventAssessments: [{ correct: true }],
        },
      ],
    })

    expect(ritual.hitRows).toEqual([{ label: '07/18', rate: 100 }])
    expect(ritual.copyText).toContain('命中率：07/18 100%')
    expect(ritual.copyText.match(/07\/18/g)).toHaveLength(1)
  })
})

// ROOT-A migration (canary triage cluster #2): a day with no scorable eventAssessments used to fall to
// `Number(report.hitRate) || 0`, fabricating 0% from a real '3/4'/'60%' day and turning a genuine "no data"
// row into a real 0% that dragged the DailyHitRateChart average down and lied in the clipboard 命中率 line.
// It now reuses the canonical `parseHitRate` (null for missing/'-'/'N/A'/''), preserving a genuine 0.
describe('dailyReportComposer · ROOT-A hit-rate honesty (no-scorable fallback)', () => {
  const entry = (over) => ({ date: '2026-06-20', ...over })
  const firstRate = (history) =>
    composeDailyReportRitual({ analysisHistory: history }).hitRows[0]?.rate
  const hitRateLine = (history) =>
    String(composeDailyReportRitual({ analysisHistory: history }).copyText)
      .split('\n')
      .find((s) => s.includes('命中率')) || ''

  it('keeps a real stored fraction hitRate (3/4 → 75%) instead of fabricating 0%', () => {
    expect(firstRate([entry({ hitRate: '3/4' })])).toBe(75)
  })

  it('keeps a percent-string hitRate (60% → 60)', () => {
    expect(firstRate([entry({ hitRate: '60%' })])).toBe(60)
  })

  it('returns null (→「無資料」) for a missing/blank/dash hitRate, never a fabricated 0%', () => {
    for (const v of [null, undefined, '', '   ', '-', 'N/A']) {
      expect(firstRate([entry({ hitRate: v })]), `hitRate=${JSON.stringify(v)}`).toBeNull()
    }
  })

  it('renders 「無資料」, not 0%, in the clipboard 命中率 line for a missing hitRate', () => {
    const line = hitRateLine([entry({ hitRate: null })])
    expect(line).toContain('無資料')
    expect(line).not.toContain('0%')
  })

  it('preserves a genuine numeric 0 hit-rate as 0 (a real zero day is not "no data")', () => {
    expect(firstRate([entry({ hitRate: 0 })])).toBe(0)
  })

  it('still computes the rate from scorable assessments when present (unchanged path)', () => {
    expect(
      firstRate([
        entry({ hitRate: null, eventAssessments: [{ correct: true }, { correct: false }] }),
      ])
    ).toBe(50)
  })
})

// @ts-check
import { describe, expect, it } from 'vitest'
import {
  readReportTodayPnl,
  resolveRowExactTodayPnl,
  summarizeTodayPnlCoverage,
  withTodayPnlCoverage,
} from '../../src/lib/dailyPnlAggregate.js'
import { sanitizeDailyReportForHoldings } from '../../src/lib/dailyReportVisibility.js'
import { normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import {
  HOLDINGS_GLANCE_METRIC_MODES,
  summarizeHoldingsGlance,
} from '../../src/lib/holdingsGlanceMetrics.js'
import { buildResearchHistoryPromptSummary } from '../../src/lib/researchPromptSummary.js'

function makeChanges(count, missingCount, { pricedValue = 100 } = {}) {
  return Array.from({ length: count }, (_, idx) => ({
    code: String(2300 + idx),
    name: `測試${idx}`,
    todayPnl: idx < missingCount ? null : pricedValue,
  }))
}

describe('lib/dailyPnlAggregate', () => {
  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])('對照：summarizeTodayPnlCoverage 遇 %s 仍視為缺報價（不變）', (_label, badPnl) => {
    const row = { code: '2330', name: '台積電' }
    if (badPnl !== undefined) row.todayPnl = badPnl
    const result = summarizeTodayPnlCoverage([row])
    expect(result).toEqual({
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 1,
    })
  })

  it('summarizeTodayPnlCoverage parses comma-formatted "1,080" as 1080', () => {
    const result = summarizeTodayPnlCoverage([
      { code: '2330', name: '台積電', todayPnl: '1,080' },
      { code: '2317', name: '鴻海', todayPnl: 0 },
    ])
    expect(result).toEqual({
      totalTodayPnl: 1080,
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
    })
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])('readReportTodayPnl treats %s stored totalTodayPnl as null', (_label, badTotal) => {
    const report = { changes: [] }
    if (badTotal !== undefined) report.totalTodayPnl = badTotal
    const res = readReportTodayPnl(report)
    expect(res.totalTodayPnl).toBeNull()
    expect(res.isUnavailable).toBe(false)
    expect(res.coverageUnknown).toBe(true)
    expect(res.coverageSuffix).toBe('')
  })

  it('readReportTodayPnl parses formatted "1,080" stored totalTodayPnl as 1080', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: '1,080',
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
    })
    expect(res).toEqual({
      totalTodayPnl: 1080,
      pricedTodayPnlCount: 2,
      missingTodayPnlCount: 0,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '',
      coverageSuffix: '',
    })
  })

  it('keeps genuine 0 with complete counts unchanged', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 0,
    })
    expect(res).toEqual({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 0,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '',
      coverageSuffix: '',
    })
  })

  it('marks legacy 20-holding all-missing report with stored 0 as unavailable without mutating report', () => {
    const report = {
      id: 'legacy-20-missing',
      totalTodayPnl: 0,
      changes: makeChanges(20, 20),
    }
    const before = structuredClone(report)
    const res = readReportTodayPnl(report)
    expect(res).toEqual({
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 20,
      isUnavailable: true,
      coverageUnknown: false,
      coverageNote: '20 檔今日無報價，未計入',
      coverageSuffix: '（20 檔今日無報價，未計入）',
    })
    expect(report).toEqual(before)
  })

  it('keeps stored total (without re-summing) and flags missing count on legacy 5-of-20 missing report', () => {
    const report = {
      id: 'legacy-5-missing',
      totalTodayPnl: 1700,
      changes: makeChanges(20, 5, { pricedValue: 110 }), // sum would be 1650
    }
    const before = structuredClone(report)
    const res = readReportTodayPnl(report)
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 15,
      missingTodayPnlCount: 5,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '5 檔今日無報價，未計入',
      coverageSuffix: '（5 檔今日無報價，未計入）',
    })
    expect(report).toEqual(before)
  })

  it('keeps genuine 0 with missing count suffix on legacy partial-missing report', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 0,
      changes: makeChanges(20, 5, { pricedValue: 0 }),
    })
    expect(res).toEqual({
      totalTodayPnl: 0,
      pricedTodayPnlCount: 15,
      missingTodayPnlCount: 5,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '5 檔今日無報價，未計入',
      coverageSuffix: '（5 檔今日無報價，未計入）',
    })
  })

  it('uses stored counts verbatim when both are valid (new report)', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 17,
      missingTodayPnlCount: 3,
      changes: makeChanges(2, 2),
    })
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 17,
      missingTodayPnlCount: 3,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '3 檔今日無報價，未計入',
      coverageSuffix: '（3 檔今日無報價，未計入）',
    })
  })

  it('recounts from changes when only one count field is missing', () => {
    const res = readReportTodayPnl({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 5,
      changes: makeChanges(8, 3),
    })
    expect(res).toEqual({
      totalTodayPnl: 1700,
      pricedTodayPnlCount: 5,
      missingTodayPnlCount: 3,
      isUnavailable: false,
      coverageUnknown: false,
      coverageNote: '3 檔今日無報價，未計入',
      coverageSuffix: '（3 檔今日無報價，未計入）',
    })
  })

  it('marks coverage unknown when counts and changes are both absent and total is readable', () => {
    const res = readReportTodayPnl({ totalTodayPnl: 2000 })
    expect(res).toEqual({
      totalTodayPnl: 2000,
      pricedTodayPnlCount: null,
      missingTodayPnlCount: null,
      isUnavailable: false,
      coverageUnknown: true,
      coverageNote: '沒存幾檔沒報價',
      coverageSuffix: '（沒存幾檔沒報價）',
    })
  })

  describe('PD-93 fix-1 · legacy unquoted zero rows and total fallback chain', () => {
    it('treats 20 legacy rows with change: null, changePct: null, todayPnl: 0 as all-missing', () => {
      const report = {
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          change: null,
          changePct: null,
          todayPnl: 0,
        })),
      }
      const before = structuredClone(report)
      expect(readReportTodayPnl(report)).toEqual({
        totalTodayPnl: null,
        pricedTodayPnlCount: 0,
        missingTodayPnlCount: 20,
        isUnavailable: true,
        coverageUnknown: false,
        coverageNote: '20 檔今日無報價，未計入',
        coverageSuffix: '（20 檔今日無報價，未計入）',
      })
      expect(report).toEqual(before)
    })

    it('keeps 15 genuine flat rows and counts 5 all-null rows as missing with stored total 0', () => {
      const changes = Array.from({ length: 20 }, (_, i) =>
        i < 15
          ? { code: String(2300 + i), change: 0, changePct: 0, todayPnl: 0 }
          : { code: String(2300 + i), change: null, changePct: null, todayPnl: null }
      )
      expect(readReportTodayPnl({ totalTodayPnl: 0, changes })).toEqual({
        totalTodayPnl: 0,
        pricedTodayPnlCount: 15,
        missingTodayPnlCount: 5,
        isUnavailable: false,
        coverageUnknown: false,
        coverageNote: '5 檔今日無報價，未計入',
        coverageSuffix: '（5 檔今日無報價，未計入）',
      })
    })

    it('emits no annotation for 20 priced rows mixing genuine flats and movers without stored counts', () => {
      const changes = Array.from({ length: 20 }, (_, i) =>
        i < 6
          ? { code: String(2300 + i), change: 0, changePct: 0, todayPnl: 0 }
          : { code: String(2300 + i), change: 5, changePct: 0.5, todayPnl: 500 }
      )
      expect(readReportTodayPnl({ totalTodayPnl: 7000, changes })).toEqual({
        totalTodayPnl: 7000,
        pricedTodayPnlCount: 20,
        missingTodayPnlCount: 0,
        isUnavailable: false,
        coverageUnknown: false,
        coverageNote: '',
        coverageSuffix: '',
      })
    })

    it('keeps rows lacking change/changePct keys with todayPnl: 0 priced, and keeps producer default unchanged', () => {
      expect(
        readReportTodayPnl({
          totalTodayPnl: 0,
          changes: [{ code: '2330', todayPnl: 0 }],
        })
      ).toMatchObject({
        totalTodayPnl: 0,
        pricedTodayPnlCount: 1,
        missingTodayPnlCount: 0,
        isUnavailable: false,
        coverageNote: '',
      })

      // Producer default path must remain unchanged.
      expect(
        summarizeTodayPnlCoverage([{ code: '2330', change: null, changePct: null, todayPnl: 0 }])
      ).toEqual({
        totalTodayPnl: 0,
        pricedTodayPnlCount: 1,
        missingTodayPnlCount: 0,
      })
    })

    it('chains parseFormattedNumber across totalTodayPnl -> todayTotalPnl -> fallbackTotal (m3)', () => {
      expect(
        readReportTodayPnl({
          totalTodayPnl: null,
          todayTotalPnl: '1,080',
          pricedTodayPnlCount: 2,
          missingTodayPnlCount: 0,
        }).totalTodayPnl
      ).toBe(1080)

      expect(
        readReportTodayPnl(
          {
            totalTodayPnl: '—',
            todayTotalPnl: '',
            pricedTodayPnlCount: 2,
            missingTodayPnlCount: 0,
          },
          { fallbackTotal: '1,080' }
        ).totalTodayPnl
      ).toBe(1080)
    })
  })

  describe('PD-93 fix-2 · withTodayPnlCoverage single display-copy entry', () => {
    it('returns the exact same reference for new reports with readable counts or empty changes', () => {
      const newReport = {
        totalTodayPnl: 1200,
        pricedTodayPnlCount: 15,
        missingTodayPnlCount: 5,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          change: null,
          changePct: null,
          todayPnl: 0,
        })),
      }
      expect(withTodayPnlCoverage(newReport)).toBe(newReport)

      const emptyChanges = { totalTodayPnl: 500, changes: [] }
      expect(withTodayPnlCoverage(emptyChanges)).toBe(emptyChanges)

      const noChanges = { totalTodayPnl: 500 }
      expect(withTodayPnlCoverage(noChanges)).toBe(noChanges)
    })

    it('normalizes legacy 20-row fake-zero report to todayPnl: null without mutating input and is idempotent', () => {
      const legacy = {
        id: 'legacy-20-fake-zero',
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          price: 100,
          change: null,
          changePct: null,
          todayPnl: 0,
        })),
      }
      const before = structuredClone(legacy)
      const normalized = withTodayPnlCoverage(legacy)

      expect(normalized).not.toBe(legacy)
      expect(normalized.pricedTodayPnlCount).toBe(0)
      expect(normalized.missingTodayPnlCount).toBe(20)
      expect(normalized.changes.every((row) => row.todayPnl === null)).toBe(true)
      expect(legacy).toEqual(before)
      expect(withTodayPnlCoverage(normalized)).toBe(normalized)
    })

    it('preserves 15 genuine flat rows (0/0/0) while nulling 5 legacy fake-zero rows', () => {
      const legacyMixed = {
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) =>
          i < 15
            ? { code: String(2300 + i), name: `平${i}`, change: 0, changePct: 0, todayPnl: 0 }
            : { code: String(2300 + i), name: `缺${i}`, change: null, changePct: null, todayPnl: 0 }
        ),
      }
      const normalized = withTodayPnlCoverage(legacyMixed)
      expect(normalized.pricedTodayPnlCount).toBe(15)
      expect(normalized.missingTodayPnlCount).toBe(5)
      expect(normalized.changes.slice(0, 15).every((row) => row.todayPnl === 0)).toBe(true)
      expect(normalized.changes.slice(15).every((row) => row.todayPnl === null)).toBe(true)
    })

    it('sanitizeDailyReportForHoldings nulls fake-zero rows and stamps pre-filter counts without mutating', () => {
      const legacy = {
        date: '2026/05/12',
        totalTodayPnl: 0,
        changes: [
          { code: '2330', name: '台積電', change: 0, changePct: 0, todayPnl: 0 },
          { code: '2317', name: '鴻海', change: null, changePct: null, todayPnl: 0 },
          { code: '2454', name: '聯發科', change: null, changePct: null, todayPnl: 0 },
        ],
      }
      const before = structuredClone(legacy)
      const sanitized = sanitizeDailyReportForHoldings(legacy, [{ code: '2330' }, { code: '2317' }])
      expect(sanitized.pricedTodayPnlCount).toBe(1)
      expect(sanitized.missingTodayPnlCount).toBe(2)
      expect(sanitized.changes).toHaveLength(2)
      expect(sanitized.changes.find((c) => c.code === '2330')?.todayPnl).toBe(0)
      expect(sanitized.changes.find((c) => c.code === '2317')?.todayPnl).toBeNull()
      expect(legacy).toEqual(before)
    })
  })

  describe('PD-93 fix-3 · readReportTodayPnl delegates recounting to withTodayPnlCoverage', () => {
    it.each([
      [
        'complete counts',
        { totalTodayPnl: 1200, pricedTodayPnlCount: 15, missingTodayPnlCount: 5 },
      ],
      [
        'missing counts with changes',
        { totalTodayPnl: 1700, changes: makeChanges(20, 5, { pricedValue: 110 }) },
      ],
      [
        'legacy 20-row fake-zero',
        {
          totalTodayPnl: 0,
          changes: Array.from({ length: 20 }, (_, i) => ({
            code: String(2300 + i),
            name: `股${i}`,
            change: null,
            changePct: null,
            todayPnl: 0,
          })),
        },
      ],
      ['missing counts without changes', { totalTodayPnl: 2000 }],
    ])(
      'readReportTodayPnl(report) matches readReportTodayPnl(withTodayPnlCoverage(report)) for %s',
      (/** @type {string} */ _label, /** @type {any} */ report) => {
        const before = structuredClone(report)
        expect(readReportTodayPnl(report)).toEqual(readReportTodayPnl(withTodayPnlCoverage(report)))
        expect(report).toEqual(before)
      }
    )
  })

  describe('Fix-10 Major 2 · formatted todayPnl consistency across every surface', () => {
    /**
     * @param {any} firstTodayPnl
     */
    function buildFixture(firstTodayPnl) {
      const holdings = [
        {
          code: '2330',
          name: '台積電',
          industry: '半導體',
          qty: 1000,
          price: 51.08,
          cost: 50,
          type: '股票',
        },
        {
          code: '2317',
          name: '鴻海',
          industry: '半導體',
          qty: 1000,
          price: 51.3,
          cost: 50,
          type: '股票',
        },
      ]
      const changes = [
        {
          code: '2330',
          name: '台積電',
          qty: 1000,
          price: 51.08,
          change: 1.08,
          changePct: 2.16,
          todayPnl: firstTodayPnl,
        },
        {
          code: '2317',
          name: '鴻海',
          qty: 1000,
          price: 51.3,
          change: 0.02,
          changePct: 0.039,
          todayPnl: 20,
        },
      ]
      const dailyReport = {
        id: 'fix10-m2-formatted-pnl',
        date: '2026/05/08',
        time: '18:30',
        analysisStatus: 'succeeded',
        analysisStage: 't1-confirmed',
        totalTodayPnl: 1100,
        pricedTodayPnlCount: 2,
        missingTodayPnlCount: 0,
        aiInsight: '台積電收漲。',
        changes,
      }
      return { holdings, changes, dailyReport }
    }

    it('reads comma-formatted todayPnl "1,080" consistently with plain 1080 across glance, print, AI history, and dossier', () => {
      const formatted = buildFixture('1,080')
      const numeric = buildFixture(1080)

      const evaluate = (/** @type {ReturnType<typeof buildFixture>} */ fx) => {
        const glance = summarizeHoldingsGlance(
          fx.holdings,
          fx.dailyReport,
          HOLDINGS_GLANCE_METRIC_MODES.TODAY
        )
        const exactFirst = resolveRowExactTodayPnl(fx.changes[0])
        const historySummary = buildResearchHistoryPromptSummary([fx.dailyReport])
        const payload = normalizeDailyPrintPayload({
          dailyReport: fx.dailyReport,
          holdings: fx.holdings,
          isPastArchiveExport: false,
          viewMode: 'retail',
        })
        const dossier = buildHoldingDetailDossier({
          now: new Date('2026-05-08T12:00:00Z'),
          code: '2330',
          holdings: fx.holdings,
          holdingDossiers: [{ code: '2330', name: '台積電', position: { price: 51.08 } }],
          dailyReport: fx.dailyReport,
          researchHistory: [],
        })
        const mentionText = dossier.recentDailyMentions?.map((m) => m.mention || '').join(' ') || ''
        return {
          glanceNetPnl: glance.netPnl,
          glanceCovered: glance.coveredCount,
          glanceMissing: glance.missingCount,
          exactFirst,
          historySummary,
          coverTotal: payload.totalTodayPnl,
          themeContribution: payload.themeSections[0]?.groupContribution ?? null,
          themeNarrative: payload.themeSections[0]?.narrative ?? '',
          industryPnl: payload.industryAllocation[0]?.todayPnl ?? null,
          industryCount: payload.industryAllocation[0]?.todayPnlCount ?? null,
          rollCallGroupTotal: payload.rollCallGroupTotals.ai_semi,
          rollCallFirstPnl: payload.rollCallRows.find((r) => r.code === '2330')?.todayPnl ?? null,
          rollCallFirstMissing:
            payload.rollCallRows.find((r) => r.code === '2330')?.missingReason ?? null,
          enrichedFirstPnl: payload.changes.find((c) => c.code === '2330')?.todayPnl ?? null,
          topContributorPnl: payload.topContributors[0]?.todayPnl ?? null,
          mentionText,
        }
      }

      const formattedOut = evaluate(formatted)
      const numericOut = evaluate(numeric)

      expect(formattedOut).toEqual(numericOut)
      expect(formattedOut.glanceNetPnl).toBe(1100)
      expect(formattedOut.glanceCovered).toBe(2)
      expect(formattedOut.glanceMissing).toBe(0)
      expect(formattedOut.exactFirst).toBe(1080)
      expect(formattedOut.historySummary).toContain('損益+1100')
      expect(formattedOut.coverTotal).toBe(1100)
      expect(formattedOut.themeContribution).toBe(1100)
      expect(formattedOut.themeNarrative).not.toContain('少算')
      expect(formattedOut.industryPnl).toBe(1100)
      expect(formattedOut.industryCount).toBe(2)
      expect(formattedOut.rollCallGroupTotal).toBe(1100)
      expect(formattedOut.rollCallFirstPnl).toBe(1080)
      expect(formattedOut.rollCallFirstMissing).toBeNull()
      expect(formattedOut.enrichedFirstPnl).toBe(1080)
      expect(formattedOut.topContributorPnl).toBe(1080)
      expect(formattedOut.mentionText).toContain('日損益 +1080')
    })

    it.each([
      ['boolean true', true],
      ['em-dash', '—'],
      ['empty string', ''],
    ])('treats invalid todayPnl (%s) as null everywhere, never 0 or 1', (_label, badPnl) => {
      const fx = buildFixture(badPnl)
      expect(resolveRowExactTodayPnl(fx.changes[0])).toBeNull()
      const payload = normalizeDailyPrintPayload({
        dailyReport: fx.dailyReport,
        holdings: fx.holdings,
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      expect(payload.rollCallRows.find((r) => r.code === '2330')?.todayPnl).toBeNull()
      expect(payload.changes.find((c) => c.code === '2330')?.todayPnl).toBeNull()
      expect(payload.rollCallGroupTotals.ai_semi).toBe(20)

      const dossier = buildHoldingDetailDossier({
        now: new Date('2026-05-08T12:00:00Z'),
        code: '2330',
        holdings: fx.holdings,
        holdingDossiers: [{ code: '2330', name: '台積電', position: { price: 51.08 } }],
        dailyReport: fx.dailyReport,
        researchHistory: [],
      })
      const mentionText = dossier.recentDailyMentions?.map((m) => m.mention || '').join(' ') || ''
      expect(mentionText).not.toContain('日損益')
    })
  })
})

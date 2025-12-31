import { describe, expect, it } from 'vitest'
import {
  computeWeeklyHitRate,
  computeWeeklyHitRateDetails,
  pickRecentTradingEntries,
  scoreEntry,
} from '../../src/lib/dashboardWeeklyHitRate.js'

describe('lib/dashboardWeeklyHitRate.js', () => {
  it('returns null when analysis history is empty or invalid', () => {
    expect(computeWeeklyHitRate()).toBeNull()
    expect(computeWeeklyHitRate([])).toBeNull()
    expect(computeWeeklyHitRate('schema-drift')).toBeNull()
  })

  it('computes raw hits over scored event assessments and ignores pending assessments', () => {
    const history = [
      {
        date: '2026/05/06',
        eventAssessments: [{ correct: true }, { correct: false }, { correct: null }],
      },
      {
        date: '2026/05/05',
        eventAssessments: [{ correct: true }, { correct: true }],
      },
    ]

    expect(computeWeeklyHitRate(history)).toBe(75)
  })

  it('uses the latest five unique trading days and keeps the latest entry per day', () => {
    const history = [
      { date: '2026/05/02', time: '18:40', eventAssessments: [{ correct: false }] },
      { date: '2026/05/03', time: '18:40', eventAssessments: [{ correct: true }] },
      { date: '2026/05/04', time: '18:40', eventAssessments: [{ correct: true }] },
      { date: '2026/05/05', time: '18:40', eventAssessments: [{ correct: true }] },
      { date: '2026/05/06', time: '18:40', eventAssessments: [{ correct: true }] },
      { date: '2026/05/07', time: '14:03', eventAssessments: [{ correct: false }] },
      { date: '2026/05/07', time: '18:40', eventAssessments: [{ correct: true }] },
    ]

    expect(computeWeeklyHitRate(history)).toBe(100)
  })

  it('falls back to entry.hitRate when an entry has no scored assessments', () => {
    const history = [
      { id: 3, date: '2026-05-07', hitRate: '3/4', eventAssessments: [] },
      { id: 2, date: '2026-05-06', hitRate: '60%' },
      { id: 1, date: '2026-05-05', hitRate: 80 },
    ]

    expect(computeWeeklyHitRate(history)).toBe(72)
  })

  it('mixes hitRate fallback as one daily sample only for entries without scored assessments', () => {
    const history = [
      { date: '2026/05/07', eventAssessments: [{ correct: true }, { correct: false }] },
      { date: '2026/05/06', hitRate: 100, eventAssessments: [] },
    ]

    // SWEEP-9 (#6): per-DAY mean, each day weight 1 — day1 rate 1/2=0.5, day2 fallback 100→1.0,
    // mean=(0.5+1.0)/2=0.75 → 75. The old blend gave 67 by dividing 2 assessment hits by a
    // (2 assessments + 1 fallback-day) mixed denominator, contradicting the per-day hitDays/totalDays.
    expect(computeWeeklyHitRate(history)).toBe(75)
  })

  it('returns null when recent entries have no scored assessments or usable hitRate fallback', () => {
    const history = [
      { date: '2026/05/07', eventAssessments: [{ correct: null }], hitRate: 'n/a' },
      { date: '2026/05/06', eventAssessments: [] },
    ]

    expect(computeWeeklyHitRate(history)).toBeNull()
  })

  describe('PR-H selected record period', () => {
    const zeroExclusions = { missingDate: 0, invalidDate: 0, invalidEntry: 0 }

    it('distinguishes the two producer-probe periods with identical scores', () => {
      const a = computeWeeklyHitRateDetails([
        { date: '2026-09-30', eventAssessments: [{ correct: true }] },
        { date: '2026-10-01', eventAssessments: [{ correct: false }] },
      ])
      const b = computeWeeklyHitRateDetails([
        { date: '2026-09-23', eventAssessments: [{ correct: true }] },
        { date: '2026-09-24', eventAssessments: [{ correct: false }] },
      ])
      expect(a).toEqual({
        hitRate: 50,
        assessmentHits: 1,
        assessmentTotal: 2,
        hitDays: 1,
        totalDays: 2,
        fallbackCount: 0,
        consideredEntries: 2,
        scoredEntries: 2,
        historyStatus: 'confirmed',
        selectedRecordDays: ['2026-09-30', '2026-10-01'],
        periodStart: '2026-09-30',
        periodEnd: '2026-10-01',
        resolvedTradingDay: '2026-10-01',
        excludedEntries: 0,
        exclusionReasons: zeroExclusions,
      })
      expect(b).toEqual({
        hitRate: 50,
        assessmentHits: 1,
        assessmentTotal: 2,
        hitDays: 1,
        totalDays: 2,
        fallbackCount: 0,
        consideredEntries: 2,
        scoredEntries: 2,
        historyStatus: 'confirmed',
        selectedRecordDays: ['2026-09-23', '2026-09-24'],
        periodStart: '2026-09-23',
        periodEnd: '2026-09-24',
        resolvedTradingDay: '2026-09-24',
        excludedEntries: 0,
        exclusionReasons: zeroExclusions,
      })
      expect(a).not.toEqual(b)
    })

    it.each([null, undefined, 'schema-drift', {}])('keeps %s unconfirmed', (history) => {
      expect(computeWeeklyHitRateDetails(history)).toEqual({
        hitRate: null,
        assessmentHits: 0,
        assessmentTotal: 0,
        hitDays: 0,
        totalDays: 0,
        fallbackCount: 0,
        consideredEntries: 0,
        scoredEntries: 0,
        historyStatus: 'unconfirmed',
        selectedRecordDays: [],
        periodStart: null,
        periodEnd: null,
        resolvedTradingDay: null,
        excludedEntries: 0,
        exclusionReasons: zeroExclusions,
      })
    })

    it('confirms an explicitly empty input collection', () => {
      expect(computeWeeklyHitRateDetails([])).toEqual({
        hitRate: null,
        assessmentHits: 0,
        assessmentTotal: 0,
        hitDays: 0,
        totalDays: 0,
        fallbackCount: 0,
        consideredEntries: 0,
        scoredEntries: 0,
        historyStatus: 'confirmed',
        selectedRecordDays: [],
        periodStart: null,
        periodEnd: null,
        resolvedTradingDay: null,
        excludedEntries: 0,
        exclusionReasons: zeroExclusions,
      })
    })

    it('excludes missing and unparseable dates and reports whole-input reasons', () => {
      const history = [
        { date: '2026-10-01', hitRate: 0 },
        { id: 1, hitRate: '100%' },
        { id: 2, date: 'invalid', eventAssessments: [{ correct: true }] },
        null,
        [],
        'invalid-row',
      ]
      expect(computeWeeklyHitRateDetails(history)).toMatchObject({
        hitRate: 0,
        hitDays: 0,
        totalDays: 1,
        fallbackCount: 1,
        consideredEntries: 1,
        scoredEntries: 1,
        historyStatus: 'confirmed',
        selectedRecordDays: ['2026-10-01'],
        periodStart: '2026-10-01',
        periodEnd: '2026-10-01',
        resolvedTradingDay: '2026-10-01',
        excludedEntries: 5,
        exclusionReasons: { missingDate: 1, invalidDate: 1, invalidEntry: 3 },
      })
      expect(computeWeeklyHitRate([{ id: 1, hitRate: '50%' }])).toBeNull()
      expect(pickRecentTradingEntries(history)).toEqual([{ date: '2026-10-01', hitRate: 0 }])
    })

    it.each(['marketDate', 'createdAt', 'timestamp'])(
      'classifies an unparseable %s without date as invalidDate',
      (field) => {
        expect(computeWeeklyHitRateDetails([{ [field]: 'invalid' }])).toMatchObject({
          consideredEntries: 0,
          excludedEntries: 1,
          exclusionReasons: { missingDate: 0, invalidDate: 1, invalidEntry: 0 },
        })
      }
    )

    it('keeps confirmed but entirely undated history distinct from confirmed empty', () => {
      expect(computeWeeklyHitRateDetails([{ id: 1, hitRate: '50%' }])).toMatchObject({
        hitRate: null,
        consideredEntries: 0,
        scoredEntries: 0,
        totalDays: 0,
        historyStatus: 'confirmed',
        selectedRecordDays: [],
        periodStart: null,
        periodEnd: null,
        resolvedTradingDay: null,
        excludedEntries: 1,
        exclusionReasons: { missingDate: 1, invalidDate: 0, invalidEntry: 0 },
      })
    })

    it('selects record days across a weekend without collapsing weekend records into Friday', () => {
      const history = [
        { date: '2026-06-11', hitRate: 0 },
        { date: '2026-06-12', hitRate: 100 },
        { date: '2026-06-13', hitRate: 0 },
        { date: '2026-06-14', hitRate: 100 },
        { date: '2026-06-15', hitRate: 0 },
      ]
      expect(computeWeeklyHitRateDetails(history, { recentTradingDays: 4 })).toMatchObject({
        selectedRecordDays: ['2026-06-12', '2026-06-13', '2026-06-14', '2026-06-15'],
        periodStart: '2026-06-12',
        periodEnd: '2026-06-15',
        resolvedTradingDay: '2026-06-15',
        consideredEntries: 4,
        scoredEntries: 4,
        hitDays: 2,
        totalDays: 4,
        hitRate: 50,
      })
      expect(computeWeeklyHitRateDetails(history.slice(0, 4))).toMatchObject({
        selectedRecordDays: ['2026-06-11', '2026-06-12', '2026-06-13', '2026-06-14'],
        periodEnd: '2026-06-14',
        resolvedTradingDay: '2026-06-12',
      })
    })

    it('resolves a holiday record end with the canonical market calendar', () => {
      expect(computeWeeklyHitRateDetails([{ date: '2026-06-19', hitRate: 100 }])).toMatchObject({
        selectedRecordDays: ['2026-06-19'],
        periodEnd: '2026-06-19',
        resolvedTradingDay: '2026-06-18',
      })
    })

    it('keeps latest same-day time/id and stable input order on ties', () => {
      const history = [
        { id: 99, date: '2026-10-01', time: '14:00', hitRate: 100 },
        { id: 1, date: '2026-10-01', time: '18:00', hitRate: 0 },
        { id: 2, date: '2026-10-01', time: '18:00', hitRate: 60 },
        { id: 2, date: '2026-10-01', time: '18:00', hitRate: 100 },
        { date: '2026-09-30', hitRate: 100 },
      ]
      expect(pickRecentTradingEntries(history)).toEqual([
        { id: 2, date: '2026-10-01', time: '18:00', hitRate: 60 },
        { date: '2026-09-30', hitRate: 100 },
      ])
      expect(computeWeeklyHitRateDetails(history)).toMatchObject({
        selectedRecordDays: ['2026-09-30', '2026-10-01'],
        consideredEntries: 2,
        scoredEntries: 2,
        hitRate: 80,
        excludedEntries: 0,
      })
    })

    it('retains unscored selected days in the period without reaching back for a score', () => {
      expect(
        computeWeeklyHitRateDetails(
          [
            { date: '2026-09-29', hitRate: 100 },
            { date: '2026-09-30', hitRate: 0 },
            { date: '2026-10-01', eventAssessments: [{ correct: null }] },
          ],
          { recentTradingDays: 2 }
        )
      ).toMatchObject({
        selectedRecordDays: ['2026-09-30', '2026-10-01'],
        periodEnd: '2026-10-01',
        resolvedTradingDay: '2026-10-01',
        consideredEntries: 2,
        scoredEntries: 1,
        totalDays: 1,
        hitRate: 0,
      })
    })

    it('preserves date field fallbacks and emits normalized ordered day keys', () => {
      expect(
        computeWeeklyHitRateDetails([
          { date: 'invalid', marketDate: '2026/10/01', hitRate: 100 },
          { createdAt: new Date(2026, 8, 30, 18), hitRate: 0 },
          { timestamp: new Date(2026, 8, 29, 18).getTime(), hitRate: 50 },
        ])
      ).toMatchObject({
        selectedRecordDays: ['2026-09-29', '2026-09-30', '2026-10-01'],
        hitRate: 50,
        excludedEntries: 0,
      })
    })

    it('preserves scoredEntries and per-day weights for mixed assessments, fallback zero and pending', () => {
      expect(
        computeWeeklyHitRateDetails([
          {
            date: '2026-09-29',
            hitRate: 100,
            eventAssessments: [{ correct: true }, { correct: false }],
          },
          { date: '2026-09-30', hitRate: 0 },
          { date: '2026-10-01', eventAssessments: [{ correct: null }] },
        ])
      ).toMatchObject({
        selectedRecordDays: ['2026-09-29', '2026-09-30', '2026-10-01'],
        hitRate: 25,
        assessmentHits: 1,
        assessmentTotal: 2,
        hitDays: 1,
        totalDays: 2,
        fallbackCount: 1,
        consideredEntries: 3,
        scoredEntries: 2,
      })
    })

    it('zero limit selects nothing but still reports invalid input rows', () => {
      expect(
        computeWeeklyHitRateDetails([{ date: '2026-10-01', hitRate: 100 }, { hitRate: 100 }], {
          recentTradingDays: 0,
        })
      ).toMatchObject({
        selectedRecordDays: [],
        periodStart: null,
        periodEnd: null,
        resolvedTradingDay: null,
        consideredEntries: 0,
        scoredEntries: 0,
        hitRate: null,
        excludedEntries: 1,
      })
    })
  })

  // Phase 4A R3 (Codex R2 P2) — pin the dashboard scoring contract.
  // R2 wired `scoreEntry` to use the shared `resolveAccountabilityHit`
  // helper so `mark` glyphs count (F6). The resolver also accepts
  // `hit`/`isHit` booleans + `check`/`check_or_x` glyphs as equivalent
  // hit signals — this is an *intentional* contract expansion (one truth
  // for hits across UI + dashboard). Codex R2 asked for an explicit
  // policy-locking test; here it is.
  describe('scoreEntry · canonical hit signal contract (Phase 4A R3)', () => {
    it('counts every alias field equally: correct / hit / isHit / mark / check / check_or_x', () => {
      const score = scoreEntry({
        eventAssessments: [
          { correct: true },
          { hit: true },
          { isHit: true },
          { mark: '✓' },
          { check: '✓' },
          { check_or_x: '✓' },
        ],
      })
      expect(score).toEqual({ assessmentHits: 6, assessmentTotal: 6, fallbackRate: null })
    })

    it('counts misses equally across alias fields', () => {
      const score = scoreEntry({
        eventAssessments: [
          { correct: false },
          { hit: false },
          { isHit: false },
          { mark: '✗' },
          { check: '✗' },
          { check_or_x: '✗' },
        ],
      })
      expect(score).toEqual({ assessmentHits: 0, assessmentTotal: 6, fallbackRate: null })
    })

    it('suppresses hitRate fallback once any alias field is scored', () => {
      // Pre-R2: only `correct` suppressed hitRate; rows with mark/check
      // dropped through to fallback. R2 unifies — any recognized signal
      // suppresses hitRate.
      expect(scoreEntry({ hitRate: '40%', eventAssessments: [{ mark: '✓' }] })).toEqual({
        assessmentHits: 1,
        assessmentTotal: 1,
        fallbackRate: null,
      })
      expect(scoreEntry({ hitRate: '40%', eventAssessments: [{ check: '✓' }] })).toEqual({
        assessmentHits: 1,
        assessmentTotal: 1,
        fallbackRate: null,
      })
    })

    it('ignores unknown signals and falls back to hitRate', () => {
      // Truthy ints / string booleans / unknown glyphs are NOT scored
      // (strict boolean check). Confirms the resolver does not silently
      // expand the scoring surface to ad-hoc API quirks.
      expect(
        scoreEntry({
          hitRate: '40%',
          eventAssessments: [{ correct: 1 }, { hit: 'yes' }, { mark: '○' }],
        })
      ).toEqual({ assessmentHits: 0, assessmentTotal: 0, fallbackRate: 40 })
    })

    it('correct=true wins when fields conflict (resolver priority)', () => {
      expect(scoreEntry({ eventAssessments: [{ correct: true, mark: '✗', check: '✗' }] })).toEqual({
        assessmentHits: 1,
        assessmentTotal: 1,
        fallbackRate: null,
      })
    })
  })
})

import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  CHIPS_GROUP_POLICIES,
  buildFinmindReconcileInput,
  isChipsCorrectnessGateComplete,
  renderReportMarkdown,
  resolveChipsCorrectnessCliExitCode,
  runChipsCorrectnessCron,
} from '../../scripts/chips-correctness-cron.mjs'
import { countTradingDaysBetween, isTradingDay } from '../../src/lib/market.js'

// Helper: a daily snapshot from a {code: {inst,margin,big}} map.
const snap = (date, holdings) => ({ date, holdings })

// Consecutive Taiwan trading days. Fixtures date their snapshots on the same
// calendar production uses, because "is this pair one day apart" is now answered by
// that calendar rather than by position in an array — placeholder labels like `d0`
// cannot be placed on it and would make every pair unusable.
const TRADING_DAYS = (() => {
  const out = []
  const cursor = new Date('2026-06-01T00:00:00Z') // Monday
  while (out.length < 40) {
    const key = cursor.toISOString().slice(0, 10)
    if (isTradingDay(key)) out.push(key)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return out
})()
/** @param {number} i */
const day = (i) => TRADING_DAYS[i]

// --- Test 0: the group policies must mirror the ACTIVE roster ---
//
// `docs/podcast/tracking-universe.md` is the roster authority; this constant is a
// COPY of it (the third one — the others are the markdown table and podcast-cron's
// own groupPolicies). 3693 營邦 settled out on 2026-07-27, so a stale copy here
// makes the group denominator wrong in BOTH directions:
//   - membership: a code that is no longer tracked still counts toward the group;
//   - ratio: 0.75 over a 4-member list meant "3 of 4 move together"; over the
//     surviving 3 members it silently becomes "3 of 3", i.e. STRICTER than the
//     documented intent (scripts/lib/quality-gate.mjs:33), so a real 族群輪動
//     stops being downgraded and is reported as a real mutation.
// Assert the VALUES written out, not that some policy exists.
describe('CHIPS_GROUP_POLICIES mirrors the active roster', () => {
  it('真重疊 group is the 3 surviving codes at the 2-of-3 ratio', () => {
    const trueOverlap = CHIPS_GROUP_POLICIES[1]
    expect([...trueOverlap.groupCodes]).toEqual(['3231', '6669', '2356'])
    expect(trueOverlap.minSyncedRatio).toBe(0.66)
    expect(trueOverlap.catalystSigma).toBe(2)
  })

  it('no policy still carries the settled-out 3693', () => {
    const stale = CHIPS_GROUP_POLICIES.filter((p) => [...p.groupCodes].includes('3693'))
    expect(stale).toEqual([])
  })

  it('創意圖卡 group is unchanged (3 members, same 2-of-3 convention)', () => {
    const creative = CHIPS_GROUP_POLICIES[0]
    expect([...creative.groupCodes]).toEqual(['3037', '8046', '3189'])
    expect(creative.minSyncedRatio).toBe(0.66)
  })
})

// --- Test 1: invariant — today missing → skip + markFailure, never green ---
describe('invariant: newest snapshot date ≠ targetDate → skip', () => {
  it('today missing on a trading day → ran:false, skipReason:no_today_snapshot, markFailure called', async () => {
    const yesterday = '2026-06-11'
    const targetDate = '2026-06-12' // today in Taipei
    const readRecentSnapshots = vi.fn().mockResolvedValue([snap(yesterday, {})])
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    const report = await runChipsCorrectnessCron({
      now: new Date('2026-06-12T10:00:00Z'), // UTC, Taipei is 18:00 same day
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: {
        readRecentSnapshots,
        markSuccess,
        markFailure,
        writeArtifact,
        logger,
      },
    })

    expect(report.ran).toBe(false)
    expect(report.skipReason).toBe('no_today_snapshot')
    expect(report.newestSnapshotDate).toBe(yesterday)
    expect(report.newestSnapshotDate).not.toBe(report.targetDate)
    expect(markFailure).toHaveBeenCalledTimes(1)
    expect(markFailure.mock.calls[0][0]).toMatchObject({ reason: 'no_today_snapshot' })
    expect(markSuccess).not.toHaveBeenCalled()
    expect(writeArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        ran: false,
        skipReason: 'no_today_snapshot',
        newestSnapshotDate: yesterday,
        targetDate,
      })
    )
  })
})

// --- Test 2: insufficient_history / cold_start ---
describe('insufficient history and cold start', () => {
  it('only 1 day → insufficient_history', async () => {
    const today = '2026-06-12'
    const readRecentSnapshots = vi
      .fn()
      .mockResolvedValue([snap(today, { A: { inst: 100, margin: 2, big: 0.5 } })])
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date('2026-06-12T10:00:00Z'),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, markSuccess, markFailure, writeArtifact },
    })

    expect(report.ran).toBe(false)
    expect(report.skipReason).toBe('insufficient_history')
    expect(isChipsCorrectnessGateComplete(report)).toBe(false)
    expect(markFailure).toHaveBeenCalledTimes(1)
    expect(markSuccess).not.toHaveBeenCalled()
  })

  it('2 days but <minValidPoints → cold_start', async () => {
    const today = '2026-06-12'
    const ordered = [
      snap('2026-06-11', { A: { inst: 100, margin: 2, big: 0.5 } }),
      snap(today, { A: { inst: 110, margin: 2.2, big: 0.55 } }),
    ]
    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date('2026-06-12T10:00:00Z'),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, markSuccess, markFailure, writeArtifact },
    })

    expect(report.ran).toBe(false)
    expect(report.skipReason).toBe('cold_start')
    expect(isChipsCorrectnessGateComplete(report)).toBe(false)
    expect(markFailure).toHaveBeenCalledTimes(1)
    expect(markSuccess).not.toHaveBeenCalled()
  })
})

describe('baseline read provenance', () => {
  it('preserves exact 18/20 coverage and degraded status when two calendar reads fail', async () => {
    const today = day(17)
    const ordered = Array.from({ length: 18 }, (_, dayIndex) => {
      const holdings = Object.fromEntries(
        Array.from({ length: 10 }, (_unused, stockIndex) => [
          `S${stockIndex}`,
          { inst: 1000 + dayIndex * 10, margin: 2, big: 1 },
        ])
      )
      return snap(day(dayIndex), holdings)
    })
    const baselineResult = {
      status: 'degraded',
      snapshots: ordered,
      coverage: { covered: 18, requested: 20, failed: 2 },
      errors: [
        { date: '2026-06-05', code: 'storage_read_failed', message: 'read 503' },
        { date: '2026-06-07', code: 'storage_read_failed', message: 'read timeout' },
      ],
    }

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: async () => baselineResult,
        readCollectMarker: async () => null,
        markSuccess: async () => {},
        markFailure: async () => {},
        writeArtifact: async () => {},
      },
    })

    expect(report.status).toBe('degraded')
    expect(report.baseline).toEqual({
      status: 'degraded',
      coverage: { covered: 18, requested: 20, failed: 2 },
      errors: baselineResult.errors,
    })
    expect(report.snapshotDays).toBe(18)
  })

  it('treats a legacy 18-row array as degraded 18/20 instead of minting live 18/18', async () => {
    const today = day(17)
    const ordered = Array.from({ length: 18 }, (_, dayIndex) => {
      const holdings = Object.fromEntries(
        Array.from({ length: 10 }, (_unused, stockIndex) => [
          `S${stockIndex}`,
          { inst: 1000 + dayIndex * 10, margin: 2, big: 1 },
        ])
      )
      return snap(day(dayIndex), holdings)
    })

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: async () => ordered,
        readCollectMarker: async () => null,
        markSuccess: async () => {},
        markFailure: async () => {},
        writeArtifact: async () => {},
      },
    })

    expect(report.baseline).toEqual({
      status: 'degraded',
      coverage: { covered: 18, requested: 20, failed: 2 },
      errors: [],
    })
    expect(report.status).toBe('degraded')
    expect(report.status).not.toBe('live')
    expect(report.snapshotDays).toBe(18)
  })
})

// --- Test 3: today present + sufficient history → ran:true with mutations/gaps/stats ---
describe('today present + sufficient history → ran:true', () => {
  it('realistic 12-day series with outlier → realMutationCount, baselineStats, gaps', async () => {
    const days = 12
    // The window ends ON today; day-over-day continuity is judged on the calendar,
    // so a fixture that jumped to today would suppress the very delta under test.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        // +10 lots/day for the baseline cohort.
        holdings[`S${s}`] = { inst: 1000 + d * 10 + (s % 2 === 0 ? 5 : -5), margin: 2, big: 1 }
      }
      // OUTLIER stock: flat ~1000 then an anomalous +900 lots jump on last day.
      holdings.OUT = { inst: d === days - 1 ? 1900 : 1000, margin: 2, big: 1 }
      ordered.push(snap(day(d), holdings))
    }

    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, markSuccess, markFailure, writeArtifact },
    })

    expect(report.ran).toBe(true)
    expect(report.realMutationCount).toBeGreaterThan(0)
    expect(report.mutation.baselineStats).toBeTruthy()
    expect(Object.keys(report.mutation.baselineStats)).toContain('delta_inst')
    // The outlier should be flagged as a mutation.
    const outMutation = report.mutation.mutations.find(
      (m) => m.code === 'OUT' && m.field === 'delta_inst'
    )
    expect(outMutation).toBeTruthy()
    expect(outMutation.delta).toBe(900)
    expect(Math.abs(outMutation.zscore)).toBeGreaterThan(2)
  })
})

// --- Test 4: gate internal throw → markFailure called + re-throw ---
describe('gate internal failure → markFailure + re-throw', () => {
  it('readRecentSnapshots rejects → markFailure called, error re-thrown', async () => {
    const readRecentSnapshots = vi.fn().mockRejectedValue(new Error('snapshot read failed'))
    const markSuccess = vi.fn()
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn()

    await expect(
      runChipsCorrectnessCron({
        now: new Date('2026-06-12T10:00:00Z'),
        dryRun: true,
        reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
        deps: { readRecentSnapshots, markSuccess, markFailure, writeArtifact },
      })
    ).rejects.toThrow('snapshot read failed')

    expect(markFailure).toHaveBeenCalledTimes(1)
    expect(markSuccess).not.toHaveBeenCalled()
  })
})

// --- Test 5: writeArtifact receives complete report fields ---
describe('writeArtifact receives complete report', () => {
  it('report has generatedAt/targetDate/newestSnapshotDate/snapshotDays/dryRun/ran/collectMarkerAgeMin', async () => {
    const days = 12
    // Derived from the same sequence the rows use: overwriting the last row with an
    // unrelated date would step backwards on the calendar now that continuity is
    // judged there.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const collectMarkerTime = new Date(`${day(days - 1)}T09:30:00Z`)
    const readCollectMarker = vi
      .fn()
      .mockResolvedValue({ lastSuccessAt: collectMarkerTime.toISOString() })
    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, readCollectMarker, markSuccess, markFailure, writeArtifact },
    })

    expect(report.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    expect(report.targetDate).toBe(today)
    expect(report.newestSnapshotDate).toBe(today)
    expect(report.snapshotDays).toBe(days)
    expect(report.dryRun).toBe(true)
    expect(report.ran).toBe(true)
    // collectMarkerAgeMin: 30 min (10:00 - 09:30)
    expect(report.collectMarkerAgeMin).toBe(30)
  })
})

// --- Test 5b: the artifact says who was measured and what was skipped ---
//
// The two membership rules (baseline scoped to today's roster; today's delta must
// come from today's snapshot) both work by NOT reporting things. An artifact that
// only prints findings reads identically whether nothing moved or a stock was
// silently dropped, so the counts have to reach the operator — in the Markdown a
// human actually opens, not only in the JSON.
describe('artifact surfaces mutation semantics and skipped population', () => {
  const buildOrdered = () => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      // Left the roster two days ago: still in the window, absent from today.
      if (d <= days - 3) holdings.EXITED = { inst: 1000 }
      ordered.push(snap(day(d), holdings))
    }
    return ordered
  }

  it('JSON report carries semantics version, baseline population and suppressions', async () => {
    const today = day(11)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)
    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: vi.fn().mockResolvedValue(buildOrdered()),
        readCollectMarker: vi.fn().mockResolvedValue(null),
        markSuccess: vi.fn().mockResolvedValue(undefined),
        markFailure: vi.fn().mockResolvedValue(undefined),
        writeArtifact,
      },
    })

    expect(report.mutationSemanticsVersion).toBe('chips-mutation/v2')
    expect(report.mutation.population.activeCodeCount).toBe(10)
    expect(report.mutation.population.inactiveCodesExcluded).toBe(1)
    expect(report.mutation.suppressions).toContainEqual({
      code: 'EXITED',
      field: null,
      reason: 'absent_from_newest',
    })
    // The same object is what gets persisted.
    expect(writeArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ mutationSemanticsVersion: 'chips-mutation/v2' })
    )
  })

  it('Markdown report prints them too', async () => {
    const today = day(11)
    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: vi.fn().mockResolvedValue(buildOrdered()),
        readCollectMarker: vi.fn().mockResolvedValue(null),
        markSuccess: vi.fn().mockResolvedValue(undefined),
        markFailure: vi.fn().mockResolvedValue(undefined),
        writeArtifact: vi.fn().mockResolvedValue(undefined),
      },
    })
    const md = renderReportMarkdown(report)
    expect(md).toContain('chips-mutation/v2')
    expect(md).toMatch(/baseline population.*10 active.*1 excluded/i)
    expect(md).toMatch(/absent_from_newest.*1/)
  })
})

// --- Test 5c: an empty snapshot for today is not a healthy run ---
//
// The date invariant only asks whether today's snapshot exists, not whether it
// holds anything. A file dated today with no stocks in it satisfies that check,
// after which every stock reads as "absent from newest" and the detector judges
// nothing at all. Reporting that as success tells the operator the chips signal
// was checked today when it was not.
describe('a snapshot that leaves nothing to check', () => {
  // The baseline read is deliberately a full 20/20 `live` result. An earlier version
  // of this test passed 13 rows, which `normalizeBaselineRead` already downgrades to
  // `degraded` — so the status assertion held even with the cron's own downgrade
  // removed, and proved nothing.
  // `today` is the 20th day of the same sequence, so appending it continues the
  // window instead of stepping back onto an earlier date.
  const liveBaseline = (todayHoldings, today) => {
    const snapshots = []
    for (let d = 0; d < 19; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      snapshots.push(snap(day(d), holdings))
    }
    snapshots.push(snap(today, todayHoldings))
    return {
      status: 'live',
      snapshots,
      coverage: { covered: 20, requested: 20, failed: 0 },
      errors: [],
    }
  }

  const allNullRows = () => {
    const rows = {}
    for (let s = 0; s < 10; s += 1) rows[`S${s}`] = { inst: null, margin: 'bad', big: undefined }
    return rows
  }

  const cases = [
    ['no stocks at all', {}, 'empty_newest_snapshot'],
    ['stocks present but no usable number', allNullRows(), 'no_usable_newest_metrics'],
  ]

  for (const [label, todayHoldings, expectedReason] of cases) {
    it(`${label} → degraded + markFailure, never a green marker`, async () => {
      const today = day(19)
      const baseline = liveBaseline(todayHoldings, today)
      // Guard the guard: the input really is live, so a degraded output can only
      // have come from the cron's own downgrade.
      expect(baseline.status).toBe('live')
      expect(baseline.coverage).toEqual({ covered: 20, requested: 20, failed: 0 })

      const markSuccess = vi.fn().mockResolvedValue(undefined)
      const markFailure = vi.fn().mockResolvedValue(undefined)
      const writeArtifact = vi.fn().mockResolvedValue(undefined)
      const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
      const report = await runChipsCorrectnessCron({
        now: new Date(`${today}T10:00:00Z`),
        dryRun: true,
        reconcile: false,
        deps: {
          readRecentSnapshots: vi.fn().mockResolvedValue(baseline),
          readCollectMarker: vi.fn().mockResolvedValue(null),
          markSuccess,
          markFailure,
          writeArtifact,
          logger,
        },
      })

      expect(report.ran).toBe(false)
      expect(report.skipReason).toBe(expectedReason)
      expect(report.status).toBe('degraded')
      expect(markFailure).toHaveBeenCalledTimes(1)
      expect(markSuccess).not.toHaveBeenCalled()
      expect(writeArtifact).toHaveBeenCalledTimes(1)
      expect(renderReportMarkdown(report)).toMatch(new RegExp(`ran: false.*${expectedReason}`))
      // The log line reports the baseline read's status, which is the INPUT. Without
      // the suffix it would say `live` for a run that ended up degraded, so whoever
      // reads journald and whoever reads the artifact would see different verdicts.
      const infoLine = logger.info.mock.calls.map(([line]) => line).join('\n')
      expect(infoLine).toContain(`reportStatus=degraded(${expectedReason})`)
    })
  }

  it('a healthy run says nothing about being degraded', () => {
    // The twin for the suffix above: on a normal run it must be absent, otherwise
    // the assertion above would pass on any string that always contains it.
    const today = day(11)
    const ordered = []
    for (let d = 0; d < 12; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
      ordered.push(snap(day(d), holdings))
    }
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    return runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: vi.fn().mockResolvedValue(ordered),
        readCollectMarker: vi.fn().mockResolvedValue(null),
        markSuccess: vi.fn().mockResolvedValue(undefined),
        markFailure: vi.fn().mockResolvedValue(undefined),
        writeArtifact: vi.fn().mockResolvedValue(undefined),
        logger,
      },
    }).then((report) => {
      expect(report.ran).toBe(true)
      const infoLine = logger.info.mock.calls.map(([line]) => line).join('\n')
      expect(infoLine).not.toContain('reportStatus=degraded')
    })
  })
})

// --- the persisted artifact survives serialisation ---
//
// The assertions above look at the in-memory report and at rendered Markdown.
// Neither would notice a field that cannot round-trip through JSON — a Set, an
// undefined, a Map — which is what actually lands on disk and what a future
// promotion check will read back.
describe('artifact round-trip through disk', () => {
  it('semantics version, population and suppressions survive write then read', async () => {
    // The window has to end ON today, not jump to it: continuity is judged on the
    // calendar now, so a fixture that skips days would suppress its own deltas.
    const today = day(11)
    const dir = await mkdtemp(path.join(tmpdir(), 'chips-artifact-'))
    try {
      const ordered = []
      for (let d = 0; d < 12; d += 1) {
        const holdings = {}
        for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 10 }
        if (d <= 9) holdings.EXITED = { inst: 1000 }
        ordered.push(snap(day(d), holdings))
      }

      await runChipsCorrectnessCron({
        now: new Date(`${today}T10:00:00Z`),
        dryRun: true,
        reconcile: false,
        deps: {
          readRecentSnapshots: vi.fn().mockResolvedValue(ordered),
          readCollectMarker: vi.fn().mockResolvedValue(null),
          markSuccess: vi.fn().mockResolvedValue(undefined),
          markFailure: vi.fn().mockResolvedValue(undefined),
          writeArtifact: async (report) => {
            await writeFile(path.join(dir, 'latest.json'), JSON.stringify(report, null, 2), 'utf8')
            await writeFile(path.join(dir, 'latest.md'), renderReportMarkdown(report), 'utf8')
          },
        },
      })

      const persisted = JSON.parse(await readFile(path.join(dir, 'latest.json'), 'utf8'))
      expect(persisted.mutationSemanticsVersion).toBe('chips-mutation/v2')
      expect(persisted.mutation.population).toEqual({
        activeCodeCount: 10,
        inactiveCodesExcluded: 1,
        endpointPairsHeldOut: 10,
      })
      expect(persisted.mutation.suppressions).toContainEqual({
        code: 'EXITED',
        field: null,
        reason: 'absent_from_newest',
      })

      const md = await readFile(path.join(dir, 'latest.md'), 'utf8')
      expect(md).toContain('chips-mutation/v2')
      expect(md).toMatch(/absent_from_newest=1/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// --- the roster group policies are actually in force, not just correct ---
//
// The parity gate proves the two copies match the roster. It cannot prove either
// cron still passes them to the detector: drop the argument and the constants stay
// perfectly correct while every 族群輪動 gets reported as a real mutation.
describe('chips cron applies the roster group policies by default', () => {
  const build = (movers) => {
    const days = 12
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      // Quiet cohort so the baseline is tight.
      for (let s = 0; s < 10; s += 1) holdings[`S${s}`] = { inst: 1000 + d * 5 }
      for (const [code, direction] of Object.entries(movers)) {
        holdings[code] = { inst: d === days - 1 ? 1000 + 700 * direction : 1000 }
      }
      ordered.push(snap(day(d), holdings))
    }
    return ordered
  }
  const runWith = (movers, deps = {}) =>
    runChipsCorrectnessCron({
      now: new Date(`${day(11)}T10:00:00Z`),
      dryRun: true,
      reconcile: false,
      deps: {
        readRecentSnapshots: vi.fn().mockResolvedValue(build(movers)),
        readCollectMarker: vi.fn().mockResolvedValue(null),
        markSuccess: vi.fn().mockResolvedValue(undefined),
        markFailure: vi.fn().mockResolvedValue(undefined),
        writeArtifact: vi.fn().mockResolvedValue(undefined),
        ...deps,
      },
    })

  // Both roster groups, not just the one that changed. An argument that drops the
  // first policy leaves the second one working perfectly.
  const GROUPS = [
    ['ABF 第3層', ['3037', '8046', '3189']],
    ['真重疊', ['3231', '6669', '2356']],
  ]

  it.each(GROUPS)('%s: two of three moving together is a catalyst', async (_label, codes) => {
    const report = await runWith({ [codes[0]]: 1, [codes[1]]: 1 })
    expect(report.ran).toBe(true)
    const moved = report.mutation.mutations.filter((m) => codes.slice(0, 2).includes(m.code))
    expect(moved).toHaveLength(2)
    expect(moved.every((m) => m.isGroupCatalyst)).toBe(true)
    expect(report.realMutationCount).toBe(0)
  })

  it.each(GROUPS)('%s: one of three moving alone stays a finding', async (_label, codes) => {
    // The negative twin. Without it, a ratio low enough to downgrade a single stock
    // would look just as green as the correct one.
    const report = await runWith({ [codes[0]]: 1 })
    expect(report.ran).toBe(true)
    const lone = report.mutation.mutations.find((m) => m.code === codes[0])
    expect(lone).toBeTruthy()
    expect(lone.isGroupCatalyst).toBe(false)
    expect(report.realMutationCount).toBe(1)
  })
})

// The behaviour above proves a correct policy is in force. It cannot tell whether
// the cron reads the shared constant or a copy of today's values pasted inline —
// identical until the roster changes, which is the one moment this matters.
describe('chips cron reads the shared policy binding, not a copy of its values', () => {
  it('follows the leaf module when it names different codes', async () => {
    vi.resetModules()
    vi.doMock('../../scripts/lib/roster-group-policies.mjs', () => ({
      PODCAST_GROUP_POLICIES: Object.freeze([]),
      // Nothing to do with the real roster: if the cron is bound to this module,
      // these are the codes that get downgraded.
      CHIPS_GROUP_POLICIES: Object.freeze([
        { groupCodes: ['S1', 'S2', 'S3'], minSyncedRatio: 0.66, catalystSigma: 2 },
      ]),
    }))
    try {
      const mod = await import('../../scripts/chips-correctness-cron.mjs')
      const days = 12
      const ordered = []
      for (let d = 0; d < days; d += 1) {
        const holdings = {}
        for (let s = 0; s < 10; s += 1) {
          const jumps = ['S1', 'S2'].includes(`S${s}`) && d === days - 1
          holdings[`S${s}`] = { inst: jumps ? 1700 : 1000 + d * 5 }
        }
        ordered.push(snap(day(d), holdings))
      }
      const report = await mod.runChipsCorrectnessCron({
        now: new Date(`${day(11)}T10:00:00Z`),
        dryRun: true,
        reconcile: false,
        deps: {
          readRecentSnapshots: vi.fn().mockResolvedValue(ordered),
          readCollectMarker: vi.fn().mockResolvedValue(null),
          markSuccess: vi.fn().mockResolvedValue(undefined),
          markFailure: vi.fn().mockResolvedValue(undefined),
          writeArtifact: vi.fn().mockResolvedValue(undefined),
        },
      })
      const moved = report.mutation.mutations.filter((m) => ['S1', 'S2'].includes(m.code))
      expect(moved).toHaveLength(2)
      expect(moved.every((m) => m.isGroupCatalyst)).toBe(true)
    } finally {
      vi.doUnmock('../../scripts/lib/roster-group-policies.mjs')
      vi.resetModules()
    }
  })
})

// --- Test 6: collectMarker age computation ---
describe('collectMarker age computation', () => {
  it('fresh marker → collectMarkerAgeMin computed correctly', async () => {
    const days = 12
    // Derived from the same sequence the rows use: overwriting the last row with an
    // unrelated date would step backwards on the calendar now that continuity is
    // judged there.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const collectMarkerTime = new Date(`${day(days - 1)}T09:00:00Z`)
    const readCollectMarker = vi
      .fn()
      .mockResolvedValue({ lastSuccessAt: collectMarkerTime.toISOString() })
    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, readCollectMarker, markSuccess, markFailure, writeArtifact },
    })

    expect(report.collectMarkerAgeMin).toBe(60) // 10:00 - 09:00 = 60 min
  })

  it('missing marker → collectMarkerAgeMin is null', async () => {
    const days = 12
    // Derived from the same sequence the rows use: overwriting the last row with an
    // unrelated date would step backwards on the calendar now that continuity is
    // judged there.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const readCollectMarker = vi.fn().mockResolvedValue(null)
    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, readCollectMarker, markSuccess, markFailure, writeArtifact },
    })

    expect(report.collectMarkerAgeMin).toBeNull()
  })

  it('old marker (>2hr) → collectMarkerAgeMin large, but gate still runs if today snapshot present', async () => {
    const days = 12
    // Derived from the same sequence the rows use: overwriting the last row with an
    // unrelated date would step backwards on the calendar now that continuity is
    // judged there.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const oldMarkerTime = new Date(`${day(days - 1)}T06:00:00Z`) // 4 hours ago
    const readCollectMarker = vi
      .fn()
      .mockResolvedValue({ lastSuccessAt: oldMarkerTime.toISOString() })
    const readRecentSnapshots = vi.fn().mockResolvedValue(ordered)
    const markSuccess = vi.fn().mockResolvedValue(undefined)
    const markFailure = vi.fn().mockResolvedValue(undefined)
    const writeArtifact = vi.fn().mockResolvedValue(undefined)

    const report = await runChipsCorrectnessCron({
      now: new Date(`${today}T10:00:00Z`),
      dryRun: true,
      reconcile: false, // legacy 2σ/marker tests predate cross-source reconcile
      deps: { readRecentSnapshots, readCollectMarker, markSuccess, markFailure, writeArtifact },
    })

    expect(report.collectMarkerAgeMin).toBe(240) // 10:00 - 06:00 = 240 min
    expect(report.ran).toBe(true) // gate still runs; marker age is diagnostic only
  })
})

// --- Test 7: gate module tests — gaps, baselineStats, baselineOpts passthrough ---
describe('gate module: gaps, baselineStats, baselineOpts', () => {
  it('runChipsMutationGate returns gaps when series have missing days', async () => {
    const { runChipsMutationGate: runGateRaw } =
      await import('../../scripts/lib/chips-correctness-gate.mjs')
    const runChipsMutationGate = (input) =>
      runGateRaw({ tradingDaysBetween: countTradingDaysBetween, ...input })
    const days = 12
    // Derived from the same sequence the rows use: overwriting the last row with an
    // unrelated date would step backwards on the calendar now that continuity is
    // judged there.
    const today = day(days - 1)
    const ordered = []
    for (let d = 0; d < days; d += 1) {
      const holdings = {}
      for (let s = 0; s < 10; s += 1) {
        holdings[`S${s}`] = { inst: 1000 + d * 10, margin: 2, big: 1 }
      }
      // One stock absent on some days → gap.
      if (d !== 5 && d !== 7) {
        holdings.GAP_STOCK = { inst: 500 + d * 5, margin: 1, big: 0.5 }
      }
      ordered.push(snap(day(d), holdings))
    }
    const result = runChipsMutationGate({
      orderedSnapshots: ordered,
      codes: ['GAP_STOCK'],
      // Scoped to a single stock with two missing days. Pairs that span those days
      // are no longer pooled — a daily delta has to cover one day — so the usable
      // pairs drop from 9 to 6 and the default floor of 8 would end the run at
      // cold_start before any gap accounting is produced.
      baselineOpts: { minValidPoints: 4 },
    })

    expect(result.ran).toBe(true)
    expect(result.gaps.total).toBeGreaterThan(0)
    expect(result.gaps.byField.inst).toBeGreaterThan(0)
    expect(result.baselineStats).toBeTruthy()
    // The same holes that produce the gap count also keep those pairs out of the
    // baseline; the two views of one fact must agree.
    expect(result.baselineStats.delta_inst.count).toBe(6)
  })

  it('runChipsCorrectnessGate passes baselineOpts to mutation gate', async () => {
    const { runChipsCorrectnessGate: runCorrectnessRaw } =
      await import('../../scripts/lib/chips-correctness-gate.mjs')
    const runChipsCorrectnessGate = (input) =>
      runCorrectnessRaw({ tradingDaysBetween: countTradingDaysBetween, ...input })
    const today = '2026-06-12'
    // Only 2 days, 1 stock → normally cold_start with default minValidPoints=8.
    const ordered = [
      snap('2026-06-11', { A: { inst: 100, margin: 2, big: 0.5 } }),
      snap(today, { A: { inst: 110, margin: 2.2, big: 0.55 } }),
    ]

    // With low minValidPoints, the gate should still return cold_start because
    // 2 days × 1 stock = 1 delta point < even a low threshold like 2.
    const resultLow = runChipsCorrectnessGate({
      orderedSnapshots: ordered,
      baselineOpts: { minValidPoints: 2 },
    })

    expect(resultLow.mutation.ran).toBe(false)
    expect(resultLow.mutation.reason).toBe('cold_start')

    // With higher minValidPoints (default 8), also cold_start.
    const resultDefault = runChipsCorrectnessGate({
      orderedSnapshots: ordered,
    })

    expect(resultDefault.mutation.ran).toBe(false)
    expect(resultDefault.mutation.reason).toBe('cold_start')
  })
})

// --- Test 8: cross-source reconcile (Phase 2 FinMind) ---
const RC_TARGET = '2026-06-18'
const RC_MARGIN_BASE = '2026-06-12'
const RC_NOW = '2026-06-18T06:00:00Z' // Taipei 14:00 → 2026-06-18

// One Foreign_Investor row per date; when given a single date string, expands to 5 trading days
// ending on that date so the 5-day institutional window is complete and totals `totalLots` 張.
// When given an explicit array of dates, uses those exact dates with `lotsPerDate` 張 each.
const rcFiveTradingDays = (endDate) => {
  if (endDate === '2026-06-17') {
    return ['2026-06-17', '2026-06-16', '2026-06-15', '2026-06-12', '2026-06-11']
  }
  return ['2026-06-18', '2026-06-17', '2026-06-16', '2026-06-15', '2026-06-12']
}
const rcInstRows = (dates, lots = 1500) => {
  if (Array.isArray(dates)) {
    return dates.map((date) => ({
      date,
      name: 'Foreign_Investor',
      buy: lots * 1000,
      sell: 0,
    }))
  }
  const windowDates = rcFiveTradingDays(dates)
  return windowDates.map((date, idx) => ({
    date,
    name: 'Foreign_Investor',
    buy: idx === 0 ? lots * 1000 : 0,
    sell: 0,
  }))
}
// Margin rows: latest RC_TARGET + baseline RC_MARGIN_BASE → (10300-10000)/10000*100 = 3%.
const rcMarginRows = (latestBal = 10300, baseBal = 10000) => [
  { date: RC_TARGET, MarginPurchaseTodayBalance: latestBal },
  { date: '2026-06-17', MarginPurchaseTodayBalance: 10200 },
  { date: '2026-06-16', MarginPurchaseTodayBalance: 10100 },
  { date: '2026-06-15', MarginPurchaseTodayBalance: 10050 },
  { date: RC_MARGIN_BASE, MarginPurchaseTodayBalance: baseBal },
]
// Snapshot holding whose asOf + asOfWindow match the FinMind windows. Margin
// records the two endpoints of its complete five-row input window.
const rcHolding = (asOfDate = RC_TARGET, opts = {}) => {
  const {
    inst = 1500,
    margin = 3,
    instWindow = rcFiveTradingDays(asOfDate),
    marginWindow = [asOfDate, RC_MARGIN_BASE],
  } = opts
  return {
    inst,
    margin,
    asOf: { inst: asOfDate, margin: asOfDate, big: '2026-06-13' },
    asOfWindow: { inst: instWindow, margin: marginWindow },
  }
}

describe('buildFinmindReconcileInput · window guard + resilience', () => {
  const baseOpts = {
    targetDate: RC_TARGET,
    pauseMs: 0,
    sleepFn: async () => {},
    logger: { warn() {}, info() {} },
  }

  it('checks a metric only when latest date AND full window membership match', async () => {
    const today = { holdings: { 2330: rcHolding(RC_TARGET) } }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(finmindByCode['2330'].inst).toBe(1500)
    expect(finmindByCode['2330'].margin).toBeCloseTo(3, 6)
    expect(stats.instChecked).toBe(1)
    expect(stats.marginChecked).toBe(1)
    expect(stats.asOfMismatch).toBe(0)
    expect(stats.windowGap).toBe(0)
  })

  it('drops a metric whose FinMind latest date is behind (asOfMismatch, per-metric)', async () => {
    const today = { holdings: { 2330: rcHolding(RC_TARGET) } }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.resolve(rcInstRows('2026-06-17', 1500)), // a day behind
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(finmindByCode['2330'].inst).toBeNull()
    expect(stats.instChecked).toBe(0)
    expect(stats.asOfMismatch).toBe(1)
    expect(stats.windowGap).toBe(0)
    expect(stats.marginChecked).toBe(1) // margin aligned → still checked
  })

  it('BLOCKER FIX: same latest date but a MISSING INTERIOR DAY → windowGap drop, NOT a mismatch', async () => {
    // Snapshot inst summed TWSE dates 06-18/17/16/13/12; FinMind has same latest
    // 06-18 but missing the interior 06-12 (has 06-11 instead) → different 5-day set.
    const twseWindow = ['2026-06-18', '2026-06-17', '2026-06-16', '2026-06-13', '2026-06-12']
    const finmindWindow = ['2026-06-18', '2026-06-17', '2026-06-16', '2026-06-13', '2026-06-11']
    const today = { holdings: { 2330: rcHolding(RC_TARGET, { instWindow: twseWindow }) } }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.resolve(rcInstRows(finmindWindow, 300)), // value differs too
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(finmindByCode['2330'].inst).toBeNull() // dropped → cannot become a false mismatch
    expect(stats.windowGap).toBe(1)
    expect(stats.asOfMismatch).toBe(0)
    expect(stats.instChecked).toBe(0)
    expect(stats.marginChecked).toBe(1)
  })

  it('legacy snapshot WITHOUT asOfWindow → conservative drop (windowGap), never a false mismatch', async () => {
    const today = {
      holdings: { 2330: { inst: 1500, margin: 3, asOf: { inst: RC_TARGET, margin: RC_TARGET } } },
    }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(finmindByCode['2330']).toBeUndefined()
    expect(stats.windowGap).toBe(2) // both metrics: latest matched, window unknown → drop
    expect(stats.instChecked).toBe(0)
    expect(stats.marginChecked).toBe(0)
  })

  it('holdings without asOf at all → asOfMismatch drop, never throws', async () => {
    const today = { holdings: { 2330: { inst: 1500, margin: 3 } } } // no asOf, no asOfWindow
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(finmindByCode['2330']).toBeUndefined()
    expect(stats.asOfMismatch).toBe(2)
    expect(stats.instChecked).toBe(0)
    expect(stats.marginChecked).toBe(0)
  })

  it('only reconciles codes the snapshot carries a usable metric for', async () => {
    const today = {
      holdings: {
        2330: rcHolding(RC_TARGET),
        9999: {
          inst: null,
          margin: null,
          asOf: { inst: null, margin: null, big: null },
          asOfWindow: { inst: [], margin: [] },
        },
      },
    }
    const fetchInstitutional = vi.fn(() => Promise.resolve(rcInstRows(RC_TARGET, 1500)))
    const { stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional,
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(stats.candidateCodes).toBe(1) // all-null 9999 excluded
    expect(fetchInstitutional).toHaveBeenCalledTimes(1)
    expect(fetchInstitutional).toHaveBeenCalledWith('2330', expect.any(String), RC_TARGET)
  })

  it('PER-DATASET resilience: an inst fetch failure does NOT drop a valid margin check', async () => {
    const today = { holdings: { 2330: rcHolding(RC_TARGET) } }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      fetchInstitutional: () => Promise.reject(new Error('FinMind 429')),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(stats.fetchErrors).toBe(1) // one dataset failed
    expect(finmindByCode['2330'].inst).toBeNull() // inst unavailable
    expect(finmindByCode['2330'].margin).toBeCloseTo(3, 6) // margin still checked
    expect(stats.marginChecked).toBe(1)
  })

  it('other codes proceed when one code’s datasets both fail', async () => {
    const today = { holdings: { 2330: rcHolding(RC_TARGET), 2317: rcHolding(RC_TARGET) } }
    const { finmindByCode, stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      batchSize: 1,
      fetchInstitutional: (code) =>
        code === '2330'
          ? Promise.reject(new Error('429'))
          : Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: (code) =>
        code === '2330' ? Promise.reject(new Error('429')) : Promise.resolve(rcMarginRows()),
    })
    expect(stats.fetchErrors).toBe(2) // 2330: both datasets failed
    expect(finmindByCode['2330']).toBeUndefined()
    expect(finmindByCode['2317']).toBeDefined()
  })

  it('respects the FinMind sub-budget (skippedTimeBudget)', async () => {
    const today = { holdings: { 2330: rcHolding(RC_TARGET), 2317: rcHolding(RC_TARGET) } }
    const clockValues = [0, 0, 5000] // start, iter1 check (ok), iter2 check (over budget)
    const clock = () => (clockValues.length > 1 ? clockValues.shift() : clockValues[0])
    const { stats } = await buildFinmindReconcileInput(today, {
      ...baseOpts,
      batchSize: 1,
      maxFinmindMs: 1000,
      clock,
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    expect(stats.skippedTimeBudget).toBe(1)
  })
})

describe('runChipsCorrectnessCron · reconcile wiring', () => {
  const rcTradingDays = (() => {
    const out = []
    const cursor = new Date(`${RC_TARGET}T00:00:00Z`)
    while (out.length < 12) {
      const iso = cursor.toISOString().slice(0, 10)
      if (isTradingDay(iso)) out.push(iso)
      cursor.setUTCDate(cursor.getUTCDate() - 1)
    }
    return out.reverse()
  })()

  function rcLiveBaseline(todayHolding = rcHolding(RC_TARGET)) {
    const snapshots = rcTradingDays.map((date, idx) => ({
      date,
      holdings: {
        2330:
          date === RC_TARGET
            ? todayHolding
            : rcHolding(date, { inst: 1400 + idx * 10, margin: 2 + (idx % 2) * 0.2 }),
      },
    }))
    return {
      status: 'live',
      snapshots,
      coverage: { covered: 20, requested: 20, failed: 0 },
      errors: [],
    }
  }

  function rcDeps(overrides = {}) {
    return {
      readRecentSnapshots: async () => rcLiveBaseline(),
      readCollectMarker: async () => ({ lastSuccessAt: RC_NOW }),
      writeArtifact: async () => {},
      markSuccess: vi.fn(async () => {}),
      markFailure: vi.fn(async () => {}),
      logger: { info() {}, warn() {}, error() {} },
      ...overrides,
    }
  }

  it('wires finmindByCode into the gate; an aligned-window delta is a mismatch but dryRun never alerts', async () => {
    const d = rcDeps({
      // FinMind inst far from snapshot (1500 vs 100 張), SAME latest + window → real mismatch.
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, dryRun: true, deps: d })
    expect(report.reconcileEnabled).toBe(true)
    expect(report.reconcile.checkedCount).toBe(1)
    expect(report.reconcile.mismatchCount).toBe(1)
    expect(report.reconcile.mismatches[0].code).toBe('2330')
    expect(report.reconcile.mismatches[0].instMismatch).toBe(true)
    expect(report.hasFinding).toBe(true)
    expect(report.reconcileShouldAlert).toBe(false)
    expect(report.mutationShouldAlert).toBe(false)
    expect(report.shouldAlert).toBe(false) // dryRun observe-only
    expect(d.markSuccess).toHaveBeenCalledTimes(1)
  })

  it('cross-source PROMOTED (reconcileDryRun:false): a real mismatch pages P1 and records delivery', async () => {
    const notifyAlert = vi.fn(async () => ({ ok: true, action: 'created', url: 'https://x/1' }))
    const d = rcDeps({
      // FinMind inst far from snapshot (1500 vs 100 張), same latest+window → real mismatch.
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
      notifyAlert,
    })
    const report = await runChipsCorrectnessCron({
      now: RC_NOW,
      reconcileDryRun: false, // cross-source promoted to live
      mutationDryRun: true, // 2σ half keeps observing
      deps: d,
    })
    expect(report.reconcile.mismatchCount).toBe(1)
    expect(report.reconcileShouldAlert).toBe(true)
    expect(notifyAlert).toHaveBeenCalledTimes(1)
    const alert = notifyAlert.mock.calls[0][0]
    expect(alert.severity).toBe('P1')
    expect(alert.source).toBe('chips-correctness')
    expect(alert.topic).toBe('cross-source-mismatch')
    expect(alert.dedupeKey).toContain(RC_TARGET)
    expect(alert.labels).toContain('P1')
    expect(alert.body).toContain('2330')
    // Delivery outcome persisted in the report (observability).
    expect(report.reconcileAlert).toMatchObject({
      attempted: true,
      delivered: true,
      skipped: false,
      action: 'created',
    })
    expect(d.markSuccess).toHaveBeenCalledTimes(1) // gate cron still healthy
  })

  it('a SILENTLY SKIPPED P1 (notifyAlert returns {skipped}) is recorded, cron stays healthy', async () => {
    // notifyAlert returns { skipped:true, reason } (NOT a throw) when it cannot deliver —
    // e.g. missing GITHUB_TOKEN. A due P1 then silently no-ops; without recording it, the
    // report is green and nobody knows the alert never fired.
    const notifyAlert = vi.fn(async () => ({ skipped: true, reason: 'missing_github_token' }))
    const d = rcDeps({
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
      notifyAlert,
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, reconcileDryRun: false, deps: d })
    expect(report.reconcileShouldAlert).toBe(true)
    expect(report.reconcileAlert).toMatchObject({
      attempted: true,
      delivered: false,
      skipped: true,
      reason: 'missing_github_token',
    })
    expect(d.markSuccess).toHaveBeenCalledTimes(1) // undelivered alert ≠ cron failure, but it IS visible
    expect(d.markFailure).not.toHaveBeenCalled()
  })

  it('entry-point shape { reconcileDryRun:false, mutationDryRun:true } (no dryRun key) promotes reconcile only', async () => {
    // Locks the systemd ExecStart call shape: overall dryRun defaults true, per-half override.
    // A precedence regression (?? → ||) would silently re-dry-run reconcile and kill P1.
    const notifyAlert = vi.fn(async () => ({ ok: true, action: 'created' }))
    const d = rcDeps({
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
      notifyAlert,
    })
    const report = await runChipsCorrectnessCron({
      now: RC_NOW,
      reconcileDryRun: false,
      mutationDryRun: true,
      deps: d, // NB: no `dryRun` key
    })
    expect(report.dryRun).toBe(true) // overall default
    expect(report.reconcileDryRun).toBe(false) // promoted
    expect(report.mutationDryRun).toBe(true) // observing
    expect(report.reconcileShouldAlert).toBe(true)
    expect(notifyAlert).toHaveBeenCalledTimes(1)
  })

  it('cross-source in dryRun does NOT page even on a real mismatch (observe-only)', async () => {
    const notifyAlert = vi.fn(async () => {})
    const d = rcDeps({
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
      notifyAlert,
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, dryRun: true, deps: d })
    expect(report.reconcile.mismatchCount).toBe(1)
    expect(report.reconcileShouldAlert).toBe(false)
    expect(notifyAlert).not.toHaveBeenCalled()
  })

  it('a notifyAlert failure does NOT fail the gate cron (the check itself ran)', async () => {
    const notifyAlert = vi.fn(async () => {
      throw new Error('pager down')
    })
    const d = rcDeps({
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 100)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
      notifyAlert,
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, reconcileDryRun: false, deps: d })
    expect(notifyAlert).toHaveBeenCalledTimes(1)
    expect(report.reconcile.mismatchCount).toBe(1)
    // A throw is captured as an undelivered outcome (not lost).
    expect(report.reconcileAlert).toMatchObject({ attempted: true, delivered: false })
    expect(report.reconcileAlert.reason).toMatch(/pager down/)
    expect(d.markSuccess).toHaveBeenCalledTimes(1) // notify failure ≠ cron failure
    expect(d.markFailure).not.toHaveBeenCalled()
  })

  it('a window gap does NOT surface as a cross-source mismatch (blocker fix, end-to-end)', async () => {
    const twseWindow = ['2026-06-18', '2026-06-17', '2026-06-16', '2026-06-13', '2026-06-12']
    const finmindWindow = ['2026-06-18', '2026-06-17', '2026-06-16', '2026-06-13', '2026-06-11']
    const d = rcDeps({
      readRecentSnapshots: async () => [
        { date: '2026-06-17', holdings: { 2330: rcHolding('2026-06-17') } },
        { date: RC_TARGET, holdings: { 2330: rcHolding(RC_TARGET, { instWindow: twseWindow }) } },
      ],
      // FinMind: same latest, missing interior 06-12, and a wildly different value.
      fetchInstitutional: () => Promise.resolve(rcInstRows(finmindWindow, 50)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, dryRun: true, deps: d })
    expect(report.reconcileStats.windowGap).toBe(1)
    // inst dropped → only margin checked, and margin aligns → NO mismatch.
    expect(report.reconcile.mismatchCount).toBe(0)
  })

  it('PD-92 test 8: interior day missing on FinMind side OR TWSE side counts as windowGap, never mismatch', async () => {
    const completeWindow = ['2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-06']
    const gappedWindow = ['2026-11-12', '2026-11-11', '2026-11-10', '2026-11-09', '2026-11-05']
    const marginNov = [
      { date: '2026-11-12', MarginPurchaseTodayBalance: 10300 },
      { date: '2026-11-11', MarginPurchaseTodayBalance: 10200 },
      { date: '2026-11-10', MarginPurchaseTodayBalance: 10100 },
      { date: '2026-11-09', MarginPurchaseTodayBalance: 10050 },
      { date: '2026-11-06', MarginPurchaseTodayBalance: 10000 },
    ]
    const novNow = '2026-11-12T06:00:00Z'

    // Case A: TWSE complete 5 days, FinMind missing 11/06 (has 11/05)
    const dFinmindGap = rcDeps({
      readRecentSnapshots: async () => [
        { date: '2026-11-11', holdings: { 2330: rcHolding('2026-11-11') } },
        {
          date: '2026-11-12',
          holdings: {
            2330: rcHolding('2026-11-12', {
              inst: 1500,
              instWindow: completeWindow,
              marginWindow: ['2026-11-12', '2026-11-06'],
            }),
          },
        },
      ],
      readCollectMarker: async () => ({ lastSuccessAt: novNow }),
      fetchInstitutional: () => Promise.resolve(rcInstRows(gappedWindow, 50)),
      fetchMargin: () => Promise.resolve(marginNov),
    })
    const reportA = await runChipsCorrectnessCron({ now: novNow, dryRun: true, deps: dFinmindGap })
    expect(reportA.reconcileStats.windowGap).toBe(1)
    expect(reportA.reconcileStats.instChecked).toBe(0)
    expect(reportA.reconcile.mismatchCount).toBe(0)

    // Case B: FinMind complete 5 days, TWSE missing 11/06 (inst: null, 4-day window)
    const dTwseGap = rcDeps({
      readRecentSnapshots: async () => [
        { date: '2026-11-11', holdings: { 2330: rcHolding('2026-11-11') } },
        {
          date: '2026-11-12',
          holdings: {
            2330: rcHolding('2026-11-12', {
              inst: null,
              instWindow: gappedWindow.slice(0, 4),
              marginWindow: ['2026-11-12', '2026-11-06'],
            }),
          },
        },
      ],
      readCollectMarker: async () => ({ lastSuccessAt: novNow }),
      fetchInstitutional: () => Promise.resolve(rcInstRows(completeWindow, 300)),
      fetchMargin: () => Promise.resolve(marginNov),
    })
    const reportB = await runChipsCorrectnessCron({ now: novNow, dryRun: true, deps: dTwseGap })
    expect(reportB.reconcileStats.windowGap).toBe(1)
    expect(reportB.reconcileStats.instChecked).toBe(0)
    expect(reportB.reconcile.mismatchCount).toBe(0)
  })

  it('reconcile:false disables cross-source entirely (no fetch)', async () => {
    const fetchInstitutional = vi.fn()
    const d = rcDeps({ fetchInstitutional, fetchMargin: vi.fn() })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, reconcile: false, deps: d })
    expect(report.reconcileEnabled).toBe(false)
    expect(report.reconcile.checkedCount).toBe(0)
    expect(fetchInstitutional).not.toHaveBeenCalled()
  })

  it('a catastrophic reconcile failure degrades the report and marks failure (never green with 0 checked)', async () => {
    const d = rcDeps({
      buildReconcileInput: async () => {
        throw new Error('governor exploded')
      },
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, deps: d })
    expect(report.status).toBe('degraded')
    expect(report.reconcileStats.error).toMatch(/governor exploded/)
    expect(report.reconcile.checkedCount).toBe(0)
    expect(d.markFailure).toHaveBeenCalledTimes(1)
    expect(d.markFailure.mock.calls[0][0]).toMatchObject({ reason: 'reconcile_failed' })
    expect(d.markSuccess).not.toHaveBeenCalled()
  })

  it('all FinMind reconcile fetches failing (checkedCount=0) marks degraded and failure', async () => {
    const d = rcDeps({
      fetchInstitutional: () => Promise.reject(new Error('FinMind 503')),
      fetchMargin: () => Promise.reject(new Error('FinMind 503')),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, deps: d })
    expect(report.status).toBe('degraded')
    expect(report.reconcile.checkedCount).toBe(0)
    expect(report.reconcileStats.fetchErrors).toBe(2)
    expect(d.markFailure).toHaveBeenCalledTimes(1)
    expect(d.markFailure.mock.calls[0][0]).toMatchObject({ reason: 'reconcile_zero_checked' })
    expect(d.markSuccess).not.toHaveBeenCalled()
  })

  it('PD-102 M3: degraded baseline marks failure (matching executeJob) even when FinMind reconciles', async () => {
    const live = rcLiveBaseline()
    const d = rcDeps({
      readRecentSnapshots: async () => ({
        ...live,
        status: 'degraded',
        coverage: { covered: 19, requested: 20, failed: 1 },
        errors: [{ date: '2026-06-05', code: 'storage_read_failed', message: 'read 503' }],
      }),
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, deps: d })
    expect(report.status).toBe('degraded')
    expect(report.ran).toBe(true)
    expect(report.reconcile.checkedCount).toBe(1)
    expect(isChipsCorrectnessGateComplete(report)).toBe(false)
    expect(d.markFailure).toHaveBeenCalledTimes(1)
    expect(d.markFailure.mock.calls[0][0]).toMatchObject({ reason: 'baseline_degraded' })
    expect(d.markSuccess).not.toHaveBeenCalled()
  })

  it('PD-102 M3: cold_start marks failure (matching executeJob) even when FinMind reconciles', async () => {
    const d = rcDeps({
      readRecentSnapshots: async () => ({
        status: 'live',
        snapshots: [
          { date: '2026-06-17', holdings: { 2330: rcHolding('2026-06-17') } },
          { date: RC_TARGET, holdings: { 2330: rcHolding(RC_TARGET) } },
        ],
        coverage: { covered: 20, requested: 20, failed: 0 },
        errors: [],
      }),
      fetchInstitutional: () => Promise.resolve(rcInstRows(RC_TARGET, 1500)),
      fetchMargin: () => Promise.resolve(rcMarginRows()),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, deps: d })
    expect(report.ran).toBe(false)
    expect(report.skipReason).toBe('cold_start')
    expect(report.reconcile.checkedCount).toBe(1)
    expect(isChipsCorrectnessGateComplete(report)).toBe(false)
    expect(d.markFailure).toHaveBeenCalledTimes(1)
    expect(d.markFailure.mock.calls[0][0]).toMatchObject({ reason: 'cold_start' })
    expect(d.markSuccess).not.toHaveBeenCalled()
  })

  it('PD-102 M3: zero reconcile candidates (big-only snapshot) with reconcile enabled marks degraded and failure', async () => {
    const bigOnlySnapshots = rcTradingDays.map((date, idx) => ({
      date,
      holdings: Object.fromEntries(
        Array.from({ length: 10 }, (_, s) => [
          `S${s}`,
          { inst: null, margin: null, big: 10 + (idx % 3), asOf: { big: date } },
        ])
      ),
    }))
    const d = rcDeps({
      readRecentSnapshots: async () => ({
        status: 'live',
        snapshots: bigOnlySnapshots,
        coverage: { covered: 20, requested: 20, failed: 0 },
        errors: [],
      }),
      fetchInstitutional: vi.fn(),
      fetchMargin: vi.fn(),
    })
    const report = await runChipsCorrectnessCron({ now: RC_NOW, deps: d })
    expect(report.status).toBe('degraded')
    expect(report.reconcileStats.candidateCodes).toBe(0)
    expect(isChipsCorrectnessGateComplete(report)).toBe(false)
    expect(d.markFailure).toHaveBeenCalledTimes(1)
    expect(d.markFailure.mock.calls[0][0]).toMatchObject({ reason: 'reconcile_no_candidates' })
    expect(d.markSuccess).not.toHaveBeenCalled()
  })
})

describe('PD-102 CLI exit code (resolveChipsCorrectnessCliExitCode + direct execution)', () => {
  it('returns 0 only for complete runs and market_closed_day skips, and 1 otherwise', () => {
    expect(
      resolveChipsCorrectnessCliExitCode({ ran: true, status: 'live', skipReason: null })
    ).toBe(0)
    expect(
      resolveChipsCorrectnessCliExitCode({
        ran: false,
        status: 'skipped',
        skipReason: 'market_closed_day',
      })
    ).toBe(0)
    expect(
      resolveChipsCorrectnessCliExitCode({
        ran: false,
        status: 'skipped',
        skipReason: 'no_today_snapshot',
      })
    ).toBe(1)
    expect(
      resolveChipsCorrectnessCliExitCode({ ran: false, status: 'live', skipReason: 'cold_start' })
    ).toBe(1)
    expect(
      resolveChipsCorrectnessCliExitCode({ ran: true, status: 'degraded', skipReason: null })
    ).toBe(1)
    expect(resolveChipsCorrectnessCliExitCode(null)).toBe(1)
  })

  it('direct CLI exits 1 on incomplete trading day and 0 on market holiday', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'pd-chips-gate-cli-'))
    const scriptPath = path.resolve('scripts/chips-correctness-cron.mjs')
    const runWithFixedClock = async (fixedIso, fileName) => {
      const preloadPath = path.join(dir, fileName)
      const preloadSource = [
        'const fixedMs = Date.parse(' + JSON.stringify(fixedIso) + ')',
        'const RealDate = Date',
        'class FixedDate extends RealDate {',
        '  constructor(...args) {',
        '    if (args.length === 0) super(fixedMs)',
        '    else super(...args)',
        '  }',
        '  static now() { return fixedMs }',
        '}',
        'globalThis.Date = FixedDate',
      ].join('\n')
      await writeFile(preloadPath, preloadSource, 'utf8')
      return spawnSync(
        process.execPath,
        ['--import', pathToFileURL(preloadPath).href, scriptPath],
        {
          cwd: dir,
          encoding: 'utf8',
          env: {
            ...process.env,
            STORAGE_LOCAL_DATA_DIR: dir,
            PD_STORAGE_LOCAL_ONLY: '1',
            BLOB_READ_WRITE_TOKEN: '',
            R2_ENDPOINT: '',
            FINMIND_TOKEN: '',
          },
        }
      )
    }

    try {
      const tradingDayRun = await runWithFixedClock(
        '2026-12-30T22:45:00+08:00',
        'clock-trading.mjs'
      )
      expect(tradingDayRun.status).toBe(1)
      expect(tradingDayRun.stdout).toContain('skip=no_today_snapshot')
      const marker = JSON.parse(
        await readFile(path.join(dir, 'last-success-chips-correctness-gate.json'), 'utf8')
      )
      expect(marker).toMatchObject({
        job: 'chips-correctness-gate',
        lastAttemptStatus: 'failed',
        reason: 'no_today_snapshot',
      })

      const holidayRun = await runWithFixedClock('2027-01-01T22:45:00+08:00', 'clock-holiday.mjs')
      expect(holidayRun.status).toBe(0)
      expect(holidayRun.stdout).toContain('skip=market_closed_day')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

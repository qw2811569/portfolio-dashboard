// @ts-check
// @vitest-environment node
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runServerHealthReport } from '../../scripts/server-health-report.mjs'
import { validateManifestCompleteness } from '../../scripts/run-monthly-restore-rehearsal.mjs'
import {
  FIXED_DAY,
  FIXED_NOW_RUN1,
  FIXED_NOW_RUN2,
  createIsolatedDataRoot,
  killActiveCronChildren,
  readJsonInRoot,
  readWriteLog,
  runCronChild,
  snapshotDataTree,
  writeJsonInRoot,
} from './helpers/cron-rerun-harness.mjs'

const tempBases = []

const SILENT_DROP_LOG_FILE = 'silent-drop-log__2026-12__2026-12-30.json'

function summarizeSilentDrops(dataRoot) {
  const full = path.join(dataRoot, SILENT_DROP_LOG_FILE)
  if (!existsSync(full)) return []
  const payload = JSON.parse(readFileSync(full, 'utf8'))
  return (Array.isArray(payload?.entries) ? payload.entries : []).map((entry) => ({
    context: entry.context ?? null,
    source: entry.source ?? null,
    reason: entry.reason ?? null,
    code: entry.code ?? null,
    dataset: entry.dataset ?? null,
    status: entry.status ?? null,
  }))
}

function seedDailySnapshotInputs(dataRoot, { includeClosePrice = true } = {}) {
  writeJsonInRoot(dataRoot, 'holdings.json', [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
  ])
  writeJsonInRoot(dataRoot, 'research-index.json', { schemaVersion: 1, items: [] })
  writeJsonInRoot(dataRoot, 'strategy-brain.json', { schemaVersion: 4, rules: [] })
  writeJsonInRoot(dataRoot, 'analysis-history-index.json', {
    schemaVersion: 1,
    syncedAt: FIXED_NOW_RUN1,
    reports: [],
  })
  if (includeClosePrice) {
    writeJsonInRoot(dataRoot, `close-price/${FIXED_DAY}.json`, {
      date: FIXED_DAY,
      asOf: `${FIXED_DAY}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 950, ts: `${FIXED_DAY}T13:30:00+08:00`, exchange: 'TSE' },
        2317: { close: 180, ts: `${FIXED_DAY}T13:30:00+08:00`, exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'scripts/shioaji/collect_close.py',
        collectedAt: `${FIXED_DAY}T14:00:00.000Z`,
        universeCount: 2,
        trackedTotal: 2,
        skippedNonEquity: 0,
        noDataSkips: 0,
        noDataSkipCodes: [],
        diagnostics: 0,
        priceCount: 2,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
        universeCoverage: {
          status: 'complete',
          missingHoldingsPortfolios: [],
          conflictingHoldingsPortfolios: [],
          unresolvedIdentityCodes: [],
        },
      },
    })
  }
}

function createSeededRoot(opts) {
  const ctx = createIsolatedDataRoot('pd-s1-snapshot-')
  tempBases.push(ctx.base)
  seedDailySnapshotInputs(ctx.dataRoot, opts)
  return ctx
}

afterEach(() => {
  killActiveCronChildren()
  while (tempBases.length > 0) {
    rmSync(tempBases.pop(), { recursive: true, force: true })
  }
})

describe('PD-101 S1: daily-snapshot real run-cron crash/rerun & source-failure honesty', () => {
  it('benchmark source failure marks failed (no manifest or dated txt, keeps backups) and same-day retry converges to baseline', async () => {
    const baseline = createSeededRoot()
    const baselineRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN1,
    })
    expect(baselineRun.code).toBe(0)
    const baselineDrops = summarizeSilentDrops(baseline.dataRoot)
    // `logs/daily-snapshot-2026-12.jsonl` and `silent-drop-log__2026-12__2026-12-30.json`
    // are append-only audit logs: a failed first attempt legitimately appends its own
    // failure/fetch-drop records before the second attempt succeeds, so exclude only these
    // two exact paths from whole-tree equality and assert their entries explicitly below.
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      ignorePaths: ['logs/daily-snapshot-2026-12.jsonl', SILENT_DROP_LOG_FILE],
    })

    const scenario = createSeededRoot()
    const failRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { TEST_BENCHMARK_MODE: 'fail' },
    })
    expect(failRun.code).toBe(3)
    const dropsAfterFail = summarizeSilentDrops(scenario.dataRoot)
    // First failed run hits the two FinMind benchmark datasets first (Promise.allSettled),
    // then proceeds to the normal offline-fixture TWSE drop prefix/tail (baselineDrops).
    // Assert exact reason/dataset/code for the extra entries and exact equality for the rest.
    const expectedBenchmarkFailDrops = [
      {
        context: 'finmind-governor.queryFinMindDataset',
        source: null,
        reason: 'upstream_error',
        code: '0050',
        dataset: 'TaiwanStockPrice',
        status: null,
      },
      {
        context: 'finmind-governor.queryFinMindDataset',
        source: null,
        reason: 'upstream_error',
        code: '0050',
        dataset: 'TaiwanStockPriceAdj',
        status: null,
      },
    ]
    const failBenchmarkDrops = dropsAfterFail
      .slice(0, expectedBenchmarkFailDrops.length)
      .sort((a, b) => String(a.dataset || '').localeCompare(String(b.dataset || '')))
    expect(failBenchmarkDrops).toEqual(expectedBenchmarkFailDrops)
    expect(dropsAfterFail.slice(expectedBenchmarkFailDrops.length)).toEqual(baselineDrops)

    // Failure markers must agree with jobs.mjs exit 3.
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastSuccessAt: null,
      lastAttemptStatus: 'failed',
      reason: 'benchmark_adjusted_unavailable',
    })
    expect(
      existsSync(path.join(scenario.dataRoot, `last-success/daily-snapshot/${FIXED_DAY}.txt`))
    ).toBe(false)
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`))
    ).toBe(false)
    expect(
      existsSync(path.join(scenario.dataRoot, `cron-runs/daily-snapshot/${FIXED_DAY}.json`))
    ).toBe(false)

    // Already-written backup artifacts must stay intact.
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/localStorage-checkpoint/${FIXED_DAY}.json`))
    ).toBe(true)
    expect(
      existsSync(
        path.join(
          scenario.dataRoot,
          `portfolio-snapshots/portfolios__me__snapshots__${FIXED_DAY}.json`
        )
      )
    ).toBe(true)

    const logAfterFail = readFileSync(
      path.join(scenario.dataRoot, 'logs/daily-snapshot-2026-12.jsonl'),
      'utf8'
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(logAfterFail).toHaveLength(1)
    expect(logAfterFail[0]).toMatchObject({
      snapshotDate: FIXED_DAY,
      status: 'failed',
      reason: 'benchmark_adjusted_unavailable',
    })

    // Same-day retry after benchmark recovers must fill benchmark and mark success.
    const recoverRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { TEST_BENCHMARK_MODE: 'ok' },
    })
    expect(recoverRun.code).toBe(0)
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'success',
    })
    expect(
      existsSync(path.join(scenario.dataRoot, `last-success/daily-snapshot/${FIXED_DAY}.txt`))
    ).toBe(true)
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`))
    ).toBe(true)

    const logAfterRecover = readFileSync(
      path.join(scenario.dataRoot, 'logs/daily-snapshot-2026-12.jsonl'),
      'utf8'
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(logAfterRecover).toHaveLength(2)
    expect(logAfterRecover[0].status).toBe('failed')
    expect(logAfterRecover[1].status).toBe('success')

    // Silent-drop log must contain ONLY the first failed run's drops followed by the
    // exact recovery run's baseline drops (no duplicates, no missing entries).
    const dropsAfterRecover = summarizeSilentDrops(scenario.dataRoot)
    expect(dropsAfterRecover).toEqual([...dropsAfterFail, ...baselineDrops])

    expect(
      snapshotDataTree(scenario.dataRoot, {
        ignorePaths: ['logs/daily-snapshot-2026-12.jsonl', SILENT_DROP_LOG_FILE],
      })
    ).toEqual(baselineTree)
  }, 90_000)

  it('portfolio snapshot failure marks daily-snapshot failed (keeps backups) and recovers when close price arrives', async () => {
    const scenario = createSeededRoot({ includeClosePrice: false })
    const failRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
    })
    expect(failRun.code).toBe(3)
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'failed',
      reason: 'portfolio_snapshot_failed',
    })
    expect(
      existsSync(path.join(scenario.dataRoot, `last-success/daily-snapshot/${FIXED_DAY}.txt`))
    ).toBe(false)
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`))
    ).toBe(false)
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/localStorage-checkpoint/${FIXED_DAY}.json`))
    ).toBe(true)

    seedDailySnapshotInputs(scenario.dataRoot, { includeClosePrice: true })
    const recoverRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(recoverRun.code).toBe(0)
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-daily-snapshot.json')).toMatchObject({
      job: 'daily-snapshot',
      lastAttemptStatus: 'success',
    })
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`))
    ).toBe(true)
  }, 90_000)

  it('[原本就對、不能弄壞] SIGKILL mid-run at exact write count then rerun, and running twice same day, match baseline tree', async () => {
    const baseline = createSeededRoot()
    const writeLogFile = path.join(baseline.base, 'writes.jsonl')
    const baselineRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      writeLogFile,
    })
    expect(baselineRun.code).toBe(0)
    const writes = readWriteLog(writeLogFile)
    const checkpointWrite = writes.find((entry) =>
      entry.rel.includes(`localStorage-checkpoint/${FIXED_DAY}.json`)
    )
    expect(checkpointWrite).toBeTruthy()
    const baselineDrops = summarizeSilentDrops(baseline.dataRoot)
    // Exclude only this specific append-only fetch-drop audit file from tree equality and
    // assert its exact entry-by-entry match below (SIGKILL before resolveSnapshotQuotes
    // adds zero extra drops, so rerun drops must equal baseline drops).
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      ignorePaths: [SILENT_DROP_LOG_FILE],
    })

    // Same-day twice must short-circuit via cron-runs and leave identical tree.
    const secondSameDay = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(secondSameDay.code).toBe(0)
    expect(secondSameDay.stdout).toContain('already done')
    expect(summarizeSilentDrops(baseline.dataRoot)).toEqual(baselineDrops)
    expect(snapshotDataTree(baseline.dataRoot, { ignorePaths: [SILENT_DROP_LOG_FILE] })).toEqual(
      baselineTree
    )

    // SIGKILL right after checkpoint write, then rerun.
    const killed = createSeededRoot()
    const run1 = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: checkpointWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    expect(run1.killInfo?.writeCount).toBe(checkpointWrite.writeCount)
    expect(run1.killInfo?.rel).toBe(`snapshot/localStorage-checkpoint/${FIXED_DAY}.json`)
    expect(summarizeSilentDrops(killed.dataRoot)).toEqual([])

    const run2 = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    expect(summarizeSilentDrops(killed.dataRoot)).toEqual(baselineDrops)
    expect(snapshotDataTree(killed.dataRoot, { ignorePaths: [SILENT_DROP_LOG_FILE] })).toEqual(
      baselineTree
    )
  }, 90_000)

  it('server-health reports unhealthy with reason when benchmark failed (both missing manifest and degraded manifest) and passes with restore-rehearsal-valid manifest after recovery', async () => {
    const nextMorning = new Date('2026-12-31T08:00:00+08:00')

    // 1. Real benchmark-failed run: no manifest written, marker records benchmark_adjusted_unavailable.
    const scenario = createSeededRoot()
    const failRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { TEST_BENCHMARK_MODE: 'fail' },
    })
    expect(failRun.code).toBe(3)

    const failedHealth = await runServerHealthReport({
      localRoot: scenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const failedCheck = failedHealth.report.checks.find((item) => item.id === 'daily-snapshot')
    expect(failedHealth.report.ok).toBe(false)
    expect(failedCheck).toMatchObject({
      id: 'daily-snapshot',
      status: 'fail',
      details: expect.objectContaining({ reason: 'benchmark_adjusted_unavailable' }),
    })
    expect(failedCheck.label).toContain('benchmark_adjusted_unavailable')

    // 2. Even if an older degraded manifest for that day already sits on disk with matching snapshotDate,
    // server-health must evaluate it with the shared S1 predicate and report fail + reason.
    writeJsonInRoot(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`, {
      schemaVersion: 1,
      snapshotDate: FIXED_DAY,
      status: 'complete',
      artifactFailures: [],
      canonicalPortfolioSnapshots: { failed: 0 },
      benchmarkLane: {
        storageDate: FIXED_DAY,
        status: 'degraded',
        reason: 'adjusted_unavailable',
        keyWritten: false,
      },
    })
    const degradedManifestHealth = await runServerHealthReport({
      localRoot: scenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const degradedCheck = degradedManifestHealth.report.checks.find(
      (item) => item.id === 'daily-snapshot'
    )
    expect(degradedCheck).toMatchObject({
      id: 'daily-snapshot',
      status: 'fail',
      details: expect.objectContaining({ reason: 'benchmark_adjusted_unavailable' }),
    })
    expect(degradedCheck.label).toContain('benchmark_adjusted_unavailable')

    // 3. After same-day recovery succeeds, manifest is written, passes restore-rehearsal validation,
    // and server-health reports daily-snapshot pass.
    const recoverRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { TEST_BENCHMARK_MODE: 'ok' },
    })
    expect(recoverRun.code).toBe(0)

    const manifestPath = `snapshot/daily-manifest/${FIXED_DAY}.json`
    expect(existsSync(path.join(scenario.dataRoot, manifestPath))).toBe(true)
    const recoveredManifest = readJsonInRoot(scenario.dataRoot, manifestPath)
    expect(() =>
      validateManifestCompleteness(recoveredManifest, { now: nextMorning })
    ).not.toThrow()

    const recoveredHealth = await runServerHealthReport({
      localRoot: scenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const recoveredCheck = recoveredHealth.report.checks.find(
      (item) => item.id === 'daily-snapshot'
    )
    expect(recoveredCheck).toMatchObject({
      id: 'daily-snapshot',
      status: 'pass',
    })
  }, 90_000)

  it('SIGKILL after manifest write then rerun with benchmark failure makes server-health fail with reason, and ignores other-day failure markers', async () => {
    const nextMorning = new Date('2026-12-31T08:00:00+08:00')

    // Discover the exact write count where daily-manifest is committed.
    const probe = createSeededRoot()
    const writeLogFile = path.join(probe.base, 'writes.jsonl')
    expect(
      (
        await runCronChild({
          job: 'daily-snapshot',
          dataRoot: probe.dataRoot,
          nowIso: FIXED_NOW_RUN1,
          writeLogFile,
        })
      ).code
    ).toBe(0)
    const manifestWrite = readWriteLog(writeLogFile).find(
      (entry) => entry.rel === `snapshot/daily-manifest/${FIXED_DAY}.json`
    )
    expect(manifestWrite).toBeTruthy()

    // 1. SIGKILL right after daily-manifest is written (before cron-runs).
    const scenario = createSeededRoot()
    const killedRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: manifestWrite.writeCount,
    })
    expect(killedRun.signal).toBe('SIGKILL')
    expect(killedRun.killInfo?.rel).toBe(`snapshot/daily-manifest/${FIXED_DAY}.json`)
    expect(
      existsSync(path.join(scenario.dataRoot, `snapshot/daily-manifest/${FIXED_DAY}.json`))
    ).toBe(true)

    // 2. Same-day rerun fails benchmark: prior complete manifest stays on disk, latest marker is failed for 2026-12-30.
    const rerunFail = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { TEST_BENCHMARK_MODE: 'fail' },
    })
    expect(rerunFail.code).toBe(3)

    const redHealth = await runServerHealthReport({
      localRoot: scenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const redCheck = redHealth.report.checks.find((item) => item.id === 'daily-snapshot')
    expect(redCheck).toMatchObject({
      id: 'daily-snapshot',
      status: 'fail',
      details: expect.objectContaining({ reason: 'benchmark_adjusted_unavailable' }),
    })
    expect(redCheck.label).toContain('benchmark_adjusted_unavailable')

    // 3. Same-day rerun succeeds -> server-health turns green.
    const rerunOk = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: '2026-12-30T22:17:00+08:00',
      env: { TEST_BENCHMARK_MODE: 'ok' },
    })
    expect(rerunOk.code).toBe(0)

    const greenHealth = await runServerHealthReport({
      localRoot: scenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const greenCheck = greenHealth.report.checks.find((item) => item.id === 'daily-snapshot')
    expect(greenCheck).toMatchObject({ id: 'daily-snapshot', status: 'pass' })

    // 4. A failed marker from a DIFFERENT Taipei day must never bleed into yesterday's check.
    const otherDayScenario = createSeededRoot()
    writeJsonInRoot(otherDayScenario.dataRoot, 'last-success-daily-snapshot.json', {
      job: 'daily-snapshot',
      lastSuccessAt: null,
      lastAttemptAt: '2026-12-29T22:15:00+08:00',
      lastAttemptStatus: 'failed',
      reason: 'benchmark_adjusted_unavailable',
    })
    const otherDayHealth = await runServerHealthReport({
      localRoot: otherDayScenario.dataRoot,
      now: nextMorning,
      writeFiles: false,
    })
    const otherDayCheck = otherDayHealth.report.checks.find((item) => item.id === 'daily-snapshot')
    expect(otherDayCheck).toMatchObject({
      id: 'daily-snapshot',
      status: 'fail',
      details: expect.objectContaining({ reason: 'manifest_missing' }),
    })
    expect(otherDayCheck.label).not.toContain('benchmark_adjusted_unavailable')
  }, 90_000)
})

// @ts-check
// @vitest-environment node
import { existsSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FIXED_DAY,
  FIXED_NOW_RUN1,
  FIXED_NOW_RUN2,
  createIsolatedDataRoot,
  readJsonInRoot,
  readWriteLog,
  runCronChild,
  snapshotDataTree,
  writeJsonInRoot,
} from './helpers/cron-rerun-harness.mjs'

const tempBases = []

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
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      ignorePaths: ['logs/daily-snapshot-2026-12.jsonl'],
    })

    const scenario = createSeededRoot()
    const failRun = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { TEST_BENCHMARK_MODE: 'fail' },
    })
    expect(failRun.code).toBe(3)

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
      existsSync(
        path.join(scenario.dataRoot, `snapshot/localStorage-checkpoint/${FIXED_DAY}.json`)
      )
    ).toBe(true)
    expect(
      existsSync(
        path.join(scenario.dataRoot, `portfolio-snapshots/portfolios__me__snapshots__${FIXED_DAY}.json`)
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

    expect(
      snapshotDataTree(scenario.dataRoot, {
        ignorePaths: ['logs/daily-snapshot-2026-12.jsonl'],
      })
    ).toEqual(baselineTree)
  }, 30_000)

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
      existsSync(
        path.join(scenario.dataRoot, `snapshot/localStorage-checkpoint/${FIXED_DAY}.json`)
      )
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
  }, 30_000)

  it('SIGKILL mid-run at exact write count then rerun, and running twice same day, match baseline tree', async () => {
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
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    // Same-day twice must short-circuit via cron-runs and leave identical tree.
    const secondSameDay = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(secondSameDay.code).toBe(0)
    expect(secondSameDay.stdout).toContain('already done')
    expect(snapshotDataTree(baseline.dataRoot)).toEqual(baselineTree)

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

    const run2 = await runCronChild({
      job: 'daily-snapshot',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    expect(snapshotDataTree(killed.dataRoot)).toEqual(baselineTree)
  }, 30_000)
})

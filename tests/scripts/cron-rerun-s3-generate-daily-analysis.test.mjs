// @ts-check
// @vitest-environment node
import { spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { writeClosePrices } from '../../api/_lib/close-price-store.js'
import {
  FIXED_DAY,
  FIXED_NOW_RUN1,
  FIXED_NOW_RUN2,
  assertAnalysisHistoryTreeConsistent,
  createIsolatedDataRoot,
  killActiveCronChildren,
  readJsonInRoot,
  readWriteLog,
  runCronChild,
  snapshotDataTree,
  writeJsonInRoot,
} from './helpers/cron-rerun-harness.mjs'

const tempBases = []
const liveChildren = []

async function seedClosePriceWithProducer(dataRoot) {
  const prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
  const prevDataDir = process.env.STORAGE_LOCAL_DATA_DIR
  const prevCloseDir = process.env.CLOSE_PRICE_DATA_DIR
  process.env.PD_STORAGE_LOCAL_ONLY = '1'
  process.env.STORAGE_LOCAL_DATA_DIR = dataRoot
  delete process.env.CLOSE_PRICE_DATA_DIR
  try {
    const stamp = `${FIXED_DAY}T13:30:00+08:00`
    await writeClosePrices(FIXED_DAY, {
      date: FIXED_DAY,
      asOf: stamp,
      basis: 'shioaji-raw',
      prices: {
        2330: { close: 950, ts: stamp, exchange: 'TSE' },
        2317: { close: 180, ts: stamp, exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'scripts/shioaji/collect_close.py',
        collectedAt: FIXED_NOW_RUN1,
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
  } finally {
    if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
    if (prevDataDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = prevDataDir
    if (prevCloseDir === undefined) delete process.env.CLOSE_PRICE_DATA_DIR
    else process.env.CLOSE_PRICE_DATA_DIR = prevCloseDir
  }
}

async function createSeededRoot({ includeClosePrice = true } = {}) {
  const ctx = createIsolatedDataRoot('pd-s3-analysis-')
  tempBases.push(ctx.base)
  writeJsonInRoot(ctx.dataRoot, 'holdings.json', [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
  ])
  if (includeClosePrice) {
    await seedClosePriceWithProducer(ctx.dataRoot)
  }
  return ctx
}

afterEach(() => {
  killActiveCronChildren()
  while (liveChildren.length > 0) {
    const child = liveChildren.pop()
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
  while (tempBases.length > 0) {
    rmSync(tempBases.pop(), { recursive: true, force: true })
  }
})

describe('PD-101 S3: generate-daily-analysis dead-PID running marker recovery via cron-lock', () => {
  it('SIGKILL right after writing running marker unblocks immediately on rerun 1m later and matches baseline', async () => {
    const baseline = await createSeededRoot()
    const writeLogFile = path.join(baseline.base, 'writes.jsonl')
    const baselineRun = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      writeLogFile,
    })
    expect(baselineRun.code).toBe(0)
    const writes = readWriteLog(writeLogFile)
    const runningMarkerWrite = writes.find(
      (entry) => entry.rel === 'last-success-generate-daily-analysis.json'
    )
    expect(runningMarkerWrite).toBeTruthy()
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      normalizeAnalysisHistoryKeys: true,
    })

    // Same-day twice short-circuits and matches baseline.
    const sameDaySecond = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(sameDaySecond.code).toBe(0)
    expect(sameDaySecond.stdout).toContain('already done')
    expect(snapshotDataTree(baseline.dataRoot, { normalizeAnalysisHistoryKeys: true })).toEqual(
      baselineTree
    )

    // SIGKILL immediately after writing the 'running' marker.
    const killed = await createSeededRoot()
    const run1 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: runningMarkerWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    expect(run1.killInfo?.rel).toBe('last-success-generate-daily-analysis.json')

    const killedMarker = readJsonInRoot(
      killed.dataRoot,
      'last-success-generate-daily-analysis.json'
    )
    expect(killedMarker).toMatchObject({
      job: 'generate-daily-analysis',
      lastAttemptStatus: 'running',
      pid: run1.killInfo.pid,
      hostname: os.hostname(),
    })

    // Rerun 1 minute later (well inside 10-minute window) must proceed because killed PID is dead.
    const run2 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(killed.dataRoot)
    expect(
      readJsonInRoot(killed.dataRoot, 'last-success-generate-daily-analysis.json')
    ).toMatchObject({
      job: 'generate-daily-analysis',
      lastAttemptStatus: 'success',
    })
    expect(snapshotDataTree(killed.dataRoot, { normalizeAnalysisHistoryKeys: true })).toEqual(
      baselineTree
    )
  }, 90_000)

  it('[原本就對、不能弄壞] still blocks within 10 minutes for a live local pid and for legacy markers without pid/hostname', async () => {
    // 1. Real live local process holding the running marker.
    const liveRoot = await createSeededRoot()
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore',
    })
    liveChildren.push(sleeper)
    writeJsonInRoot(liveRoot.dataRoot, 'last-success-generate-daily-analysis.json', {
      job: 'generate-daily-analysis',
      lastSuccessAt: null,
      lastAttemptAt: FIXED_NOW_RUN1,
      lastAttemptStatus: 'running',
      attemptedAt: FIXED_NOW_RUN1,
      pid: sleeper.pid,
      hostname: os.hostname(),
      expectedCadence: 'weekday-daily',
    })
    const liveBlocked = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: liveRoot.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(liveBlocked.code).toBe(3)
    expect(
      existsSync(
        path.join(liveRoot.dataRoot, `cron-runs/generate-daily-analysis/${FIXED_DAY}.json`)
      )
    ).toBe(false)

    // 2. Legacy running marker without pid/hostname still waits 10 minutes.
    const legacyRoot = await createSeededRoot()
    writeJsonInRoot(legacyRoot.dataRoot, 'last-success-generate-daily-analysis.json', {
      job: 'generate-daily-analysis',
      lastSuccessAt: null,
      lastAttemptAt: FIXED_NOW_RUN1,
      lastAttemptStatus: 'running',
      attemptedAt: FIXED_NOW_RUN1,
      expectedCadence: 'weekday-daily',
    })
    const legacyBlocked = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: legacyRoot.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(legacyBlocked.code).toBe(3)

    // After 10 minutes, a legacy running marker expires and the run proceeds.
    const legacyExpiredRoot = await createSeededRoot()
    writeJsonInRoot(legacyExpiredRoot.dataRoot, 'last-success-generate-daily-analysis.json', {
      job: 'generate-daily-analysis',
      lastSuccessAt: null,
      lastAttemptAt: FIXED_NOW_RUN1,
      lastAttemptStatus: 'running',
      attemptedAt: FIXED_NOW_RUN1,
      expectedCadence: 'weekday-daily',
    })
    const legacyExpired = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: legacyExpiredRoot.dataRoot,
      nowIso: '2026-12-30T22:26:00+08:00',
    })
    expect(legacyExpired.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(legacyExpiredRoot.dataRoot)
  }, 90_000)

  it('[原本就對、不能弄壞] source failure (missing close-price) then recovery converges to baseline tree', async () => {
    const baseline = await createSeededRoot({ includeClosePrice: true })
    expect(
      (
        await runCronChild({
          job: 'generate-daily-analysis',
          dataRoot: baseline.dataRoot,
          nowIso: FIXED_NOW_RUN1,
        })
      ).code
    ).toBe(0)
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      normalizeAnalysisHistoryKeys: true,
    })

    const scenario = await createSeededRoot({ includeClosePrice: false })
    const failRun = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
    })
    expect(failRun.code).toBe(3)
    expect(
      readJsonInRoot(scenario.dataRoot, 'last-success-generate-daily-analysis.json')
    ).toMatchObject({
      job: 'generate-daily-analysis',
      lastAttemptStatus: 'failed',
      reason: 'no_price_data',
    })

    await seedClosePriceWithProducer(scenario.dataRoot)
    const recoverRun = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(recoverRun.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(scenario.dataRoot)
    expect(snapshotDataTree(scenario.dataRoot, { normalizeAnalysisHistoryKeys: true })).toEqual(
      baselineTree
    )
  }, 90_000)
})

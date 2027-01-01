// @ts-check
// @vitest-environment node
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hashRecord } from '../../api/_lib/jcs.js'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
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

function writeCollectorScript(baseDir, payload, { exitCode = 0 } = {}) {
  const scriptPath = path.join(baseDir, 'fake-shioaji-collector.sh')
  const body =
    exitCode === 0
      ? `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(payload)}'\n`
      : `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify(payload)}'\nexit ${exitCode}\n`
  writeFileSync(scriptPath, body, { mode: 0o700 })
  return scriptPath
}

function defaultClosePayload(pricesOverride = null) {
  const stamp = `${FIXED_DAY}T13:30:00+08:00`
  return {
    date: FIXED_DAY,
    asOf: stamp,
    prices: pricesOverride || {
      2330: { close: 950, ts: stamp, exchange: 'TSE' },
      2317: { close: 180, ts: stamp, exchange: 'TSE' },
    },
    errors: [],
  }
}

async function createSeededRoot(collectorPayload = defaultClosePayload(), collectorOpts = {}) {
  const ctx = createIsolatedDataRoot('pd-s2-close-')
  tempBases.push(ctx.base)
  writeJsonInRoot(ctx.dataRoot, 'holdings.json', [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
  ])
  const prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
  const prevDataDir = process.env.STORAGE_LOCAL_DATA_DIR
  process.env.PD_STORAGE_LOCAL_ONLY = '1'
  process.env.STORAGE_LOCAL_DATA_DIR = ctx.dataRoot
  try {
    await writeTrackedStocksSnapshot(
      'me',
      buildTrackedStocksSnapshot({
        portfolioId: 'me',
        stocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
        ],
        now: new Date(FIXED_NOW_RUN1),
      })
    )
  } finally {
    if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
    if (prevDataDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = prevDataDir
  }
  const collectorPath = writeCollectorScript(ctx.base, collectorPayload, collectorOpts)
  return { ...ctx, collectorPath }
}

afterEach(() => {
  while (tempBases.length > 0) {
    rmSync(tempBases.pop(), { recursive: true, force: true })
  }
})

describe('PD-101 S2: collect-close real run-cron SIGKILL after close write & rerun idempotency', () => {
  it('SIGKILL right after close-price write then rerun at later timestamp returns sealed_noop and matches baseline', async () => {
    const baseline = await createSeededRoot()
    const writeLogFile = path.join(baseline.base, 'writes.jsonl')
    const baselineRun = await runCronChild({
      job: 'collect-close',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { SHIOAJI_COLLECTOR_PYTHON: baseline.collectorPath },
      writeLogFile,
    })
    expect(baselineRun.code).toBe(0)
    const writes = readWriteLog(writeLogFile)
    const closeWrite = writes.find((entry) => entry.rel === `close-price/${FIXED_DAY}.json`)
    expect(closeWrite).toBeTruthy()
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    // Same-day twice short-circuits and matches baseline.
    const sameDaySecond = await runCronChild({
      job: 'collect-close',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { SHIOAJI_COLLECTOR_PYTHON: baseline.collectorPath },
    })
    expect(sameDaySecond.code).toBe(0)
    expect(sameDaySecond.stdout).toContain('already done')
    expect(snapshotDataTree(baseline.dataRoot)).toEqual(baselineTree)

    // SIGKILL immediately after writing close-price/2026-12-30.json (before cron-runs).
    const killed = await createSeededRoot()
    const run1 = await runCronChild({
      job: 'collect-close',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { SHIOAJI_COLLECTOR_PYTHON: killed.collectorPath },
      killAfterWrite: closeWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    expect(run1.killInfo?.rel).toBe(`close-price/${FIXED_DAY}.json`)

    const closePath = path.join(killed.dataRoot, `close-price/${FIXED_DAY}.json`)
    const bytesBeforeRerun = readFileSync(closePath, 'utf8')
    const hashBeforeRerun = hashRecord(JSON.parse(bytesBeforeRerun))
    expect(
      existsSync(path.join(killed.dataRoot, `cron-runs/collect-close/${FIXED_DAY}.json`))
    ).toBe(false)

    // Rerun 1 minute later (different meta.collectedAt!) must treat identical prices as sealed_noop.
    const run2 = await runCronChild({
      job: 'collect-close',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { SHIOAJI_COLLECTOR_PYTHON: killed.collectorPath },
    })
    expect(run2.code).toBe(0)
    // First-sealed file bytes and stored hash must be completely untouched.
    expect(readFileSync(closePath, 'utf8')).toBe(bytesBeforeRerun)
    expect(hashRecord(readJsonInRoot(killed.dataRoot, `close-price/${FIXED_DAY}.json`))).toBe(
      hashBeforeRerun
    )
    expect(readJsonInRoot(killed.dataRoot, 'last-success-collect-close.json')).toMatchObject({
      job: 'collect-close',
      lastAttemptStatus: 'success',
    })
    expect(snapshotDataTree(killed.dataRoot)).toEqual(baselineTree)
  }, 30_000)

  it('[原本就對、不能弄壞] real price change after close-price seal still triggers sealed_conflict without overwriting first-sealed file', async () => {
    const scenario = await createSeededRoot()
    const writeLogFile = path.join(scenario.base, 'writes.jsonl')
    const probe = await createSeededRoot()
    await runCronChild({
      job: 'collect-close',
      dataRoot: probe.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { SHIOAJI_COLLECTOR_PYTHON: probe.collectorPath },
      writeLogFile,
    })
    const closeWrite = readWriteLog(writeLogFile).find(
      (entry) => entry.rel === `close-price/${FIXED_DAY}.json`
    )

    const run1 = await runCronChild({
      job: 'collect-close',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { SHIOAJI_COLLECTOR_PYTHON: scenario.collectorPath },
      killAfterWrite: closeWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    const closePath = path.join(scenario.dataRoot, `close-price/${FIXED_DAY}.json`)
    const firstBytes = readFileSync(closePath, 'utf8')

    // Second run returns a genuinely different close price for 2330.
    const stamp = `${FIXED_DAY}T13:30:00+08:00`
    const changedCollector = writeCollectorScript(
      scenario.base,
      defaultClosePayload({
        2330: { close: 955, ts: stamp, exchange: 'TSE' },
        2317: { close: 180, ts: stamp, exchange: 'TSE' },
      })
    )
    const run2 = await runCronChild({
      job: 'collect-close',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { SHIOAJI_COLLECTOR_PYTHON: changedCollector },
    })
    expect(run2.code).toBe(3)
    expect(readFileSync(closePath, 'utf8')).toBe(firstBytes)
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-collect-close.json')).toMatchObject({
      job: 'collect-close',
      lastAttemptStatus: 'failed',
    })
  }, 30_000)

  it('[原本就對、不能弄壞] source failure then recovery converges to baseline tree', async () => {
    const baseline = await createSeededRoot()
    expect(
      (
        await runCronChild({
          job: 'collect-close',
          dataRoot: baseline.dataRoot,
          nowIso: FIXED_NOW_RUN1,
          env: { SHIOAJI_COLLECTOR_PYTHON: baseline.collectorPath },
        })
      ).code
    ).toBe(0)
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    const scenario = await createSeededRoot(
      {
        date: FIXED_DAY,
        asOf: null,
        prices: {},
        errors: [{ code: null, stage: 'login', message: 'down' }],
      },
      { exitCode: 1 }
    )
    const failRun = await runCronChild({
      job: 'collect-close',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      env: { SHIOAJI_COLLECTOR_PYTHON: scenario.collectorPath },
    })
    expect(failRun.code).toBe(4)
    expect(existsSync(path.join(scenario.dataRoot, `close-price/${FIXED_DAY}.json`))).toBe(false)
    expect(readJsonInRoot(scenario.dataRoot, 'last-success-collect-close.json')).toMatchObject({
      job: 'collect-close',
      lastAttemptStatus: 'failed',
    })

    const recoveredCollector = writeCollectorScript(scenario.base, defaultClosePayload())
    const recoverRun = await runCronChild({
      job: 'collect-close',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
      env: { SHIOAJI_COLLECTOR_PYTHON: recoveredCollector },
    })
    expect(recoverRun.code).toBe(0)
    expect(snapshotDataTree(scenario.dataRoot)).toEqual(baselineTree)
  }, 30_000)
})

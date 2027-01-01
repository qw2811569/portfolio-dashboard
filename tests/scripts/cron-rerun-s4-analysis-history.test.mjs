// @ts-check
// @vitest-environment node
import { readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
} from '../../api/_lib/analysis-history.js'
import { writeAnalysisHistoryRecord } from '../../api/_lib/analysis-history-store.js'
import { writeClosePrices } from '../../api/_lib/close-price-store.js'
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

async function withLocalRoot(dataRoot, fn) {
  const prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
  const prevDataDir = process.env.STORAGE_LOCAL_DATA_DIR
  const prevCloseDir = process.env.CLOSE_PRICE_DATA_DIR
  process.env.PD_STORAGE_LOCAL_ONLY = '1'
  process.env.STORAGE_LOCAL_DATA_DIR = dataRoot
  delete process.env.CLOSE_PRICE_DATA_DIR
  try {
    return await fn()
  } finally {
    if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
    if (prevDataDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = prevDataDir
    if (prevCloseDir === undefined) delete process.env.CLOSE_PRICE_DATA_DIR
    else process.env.CLOSE_PRICE_DATA_DIR = prevCloseDir
  }
}

async function createSeededRoot({ withFreshPreviousDayIndex = false } = {}) {
  const ctx = createIsolatedDataRoot('pd-s4-orphan-')
  tempBases.push(ctx.base)
  writeJsonInRoot(ctx.dataRoot, 'holdings.json', [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
  ])
  await withLocalRoot(ctx.dataRoot, async () => {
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
    if (withFreshPreviousDayIndex) {
      await saveAnalysisHistoryReport(
        {
          id: 1798525800000,
          date: '2026/12/29',
          marketDate: '2026-12-29',
          time: '22:15',
          analysisStage: 't1-confirmed',
          analysisStatus: 'succeeded',
          reportFormat: 'fixed-closing',
          headline: '前一日收盤確認版',
        },
        { now: new Date('2026-12-30T20:00:00+08:00') }
      )
    }
  })
  return ctx
}

function listReportFilesForDay(dataRoot, slashDay = '2026/12/30') {
  const flatPrefix = `analysis-history__${slashDay.replace(/\//g, '__')}-`
  return readdirSync(dataRoot)
    .filter((name) => name.startsWith(flatPrefix) && name.endsWith('.json'))
    .sort()
}

afterEach(() => {
  while (tempBases.length > 0) {
    rmSync(tempBases.pop(), { recursive: true, force: true })
  }
})

describe('PD-101 S4: analysis-history SIGKILL between record write and index update', () => {
  it('reclaims same-day same-scope orphan on rerun (fresh index) while keeping other reports untouched and matching baseline', async () => {
    const baseline = await createSeededRoot({ withFreshPreviousDayIndex: true })
    const writeLogFile = path.join(baseline.base, 'writes.jsonl')
    const baselineRun = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      writeLogFile,
    })
    expect(baselineRun.code).toBe(0)
    const recordWrite = readWriteLog(writeLogFile).find((entry) =>
      entry.rel.startsWith('analysis-history__2026__12__30-')
    )
    expect(recordWrite).toBeTruthy()
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      normalizeAnalysisHistoryKeys: true,
    })

    // SIGKILL immediately after writing the 2026/12/30 report file, BEFORE analysis-history-index.json updates.
    const killed = await createSeededRoot({ withFreshPreviousDayIndex: true })
    const run1 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: recordWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    expect(run1.killInfo?.rel).toMatch(/^analysis-history__2026__12__30-\d+\.json$/)

    const filesAfterKill = listReportFilesForDay(killed.dataRoot)
    expect(filesAfterKill).toHaveLength(1)
    const orphanFileName = filesAfterKill[0]
    // Index still has only 2026/12/29 because SIGKILL happened before index update.
    expect(readJsonInRoot(killed.dataRoot, 'analysis-history-index.json').reports).toHaveLength(1)

    // Rerun 1 minute later creates a new id and must reclaim the unindexed orphan.
    const run2 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)

    const filesAfterRerun = listReportFilesForDay(killed.dataRoot)
    expect(filesAfterRerun).toHaveLength(1)
    expect(filesAfterRerun[0]).not.toBe(orphanFileName)
    expect(
      snapshotDataTree(killed.dataRoot, { normalizeAnalysisHistoryKeys: true })
    ).toEqual(baselineTree)

    // Even after index cache TTL expires (>6h later), readRecentAnalysisHistory sees only 1 report for 2026/12/30.
    const historyAfterExpiry = await withLocalRoot(killed.dataRoot, () =>
      readRecentAnalysisHistory({ now: new Date('2026-12-31T08:00:00+08:00') })
    )
    expect(historyAfterExpiry.filter((item) => item.date === '2026/12/30')).toHaveLength(1)
    expect(historyAfterExpiry.filter((item) => item.date === '2026/12/29')).toHaveLength(1)
  }, 30_000)

  it('heals missing analysis-history-index.json on rerun when SIGKILL happened with no prior index', async () => {
    const baseline = await createSeededRoot({ withFreshPreviousDayIndex: false })
    const writeLogFile = path.join(baseline.base, 'writes.jsonl')
    expect(
      (
        await runCronChild({
          job: 'generate-daily-analysis',
          dataRoot: baseline.dataRoot,
          nowIso: FIXED_NOW_RUN1,
          writeLogFile,
        })
      ).code
    ).toBe(0)
    const recordWrite = readWriteLog(writeLogFile).find((entry) =>
      entry.rel.startsWith('analysis-history__2026__12__30-')
    )
    const baselineTree = snapshotDataTree(baseline.dataRoot, {
      normalizeAnalysisHistoryKeys: true,
    })

    const killed = await createSeededRoot({ withFreshPreviousDayIndex: false })
    const run1 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: recordWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    expect(listReportFilesForDay(killed.dataRoot)).toHaveLength(1)

    const run2 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    expect(listReportFilesForDay(killed.dataRoot)).toHaveLength(1)
    expect(readJsonInRoot(killed.dataRoot, 'analysis-history-index.json').reports).toHaveLength(1)
    expect(
      snapshotDataTree(killed.dataRoot, { normalizeAnalysisHistoryKeys: true })
    ).toEqual(baselineTree)
  }, 30_000)

  it('never deletes other-stage, other-portfolio, or other-format reports on same day during orphan cleanup', async () => {
    const scenario = await createSeededRoot({ withFreshPreviousDayIndex: true })
    await withLocalRoot(scenario.dataRoot, async () => {
      await writeAnalysisHistoryRecord({
        id: 1798611000001,
        date: '2026/12/30',
        analysisStage: 't1-confirmed',
        reportFormat: 'fixed-closing',
        headline: 't1 report',
      })
      await writeAnalysisHistoryRecord({
        id: 1798611000002,
        date: '2026/12/30',
        portfolioId: 'p2',
        analysisStage: 't0-preliminary',
        reportFormat: 'fixed-closing',
        headline: 'p2 report',
      })
      await writeAnalysisHistoryRecord({
        id: 1798611000003,
        date: '2026/12/30',
        analysisStage: 't0-preliminary',
        headline: 'legacy ai report',
      })
      await writeAnalysisHistoryRecord({
        id: 1798611000004,
        date: '2026/12/30',
        analysisStage: 't0-preliminary',
        reportFormat: 'fixed-closing',
        headline: 'same-scope orphan',
      })
    })

    const run = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run.code).toBe(0)

    const remaining = listReportFilesForDay(scenario.dataRoot)
    expect(remaining).toContain('analysis-history__2026__12__30-1798611000001.json')
    expect(remaining).toContain('analysis-history__2026__12__30-1798611000002.json')
    expect(remaining).toContain('analysis-history__2026__12__30-1798611000003.json')
    expect(remaining).not.toContain('analysis-history__2026__12__30-1798611000004.json')
    expect(remaining).toHaveLength(4)
  }, 30_000)
})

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
import { FIXED_DAILY_REPORT_FORMAT } from '../../src/lib/fixedClosingReport.js'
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

async function seedClosePrice(dataRoot) {
  await withLocalRoot(dataRoot, async () => {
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
  })
}

async function createSeededRoot({
  withFreshPreviousDayIndex = false,
  includeClosePrice = true,
} = {}) {
  const ctx = createIsolatedDataRoot('pd-s4-adopt-')
  tempBases.push(ctx.base)
  writeJsonInRoot(ctx.dataRoot, 'holdings.json', [
    { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 },
    { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
  ])
  if (includeClosePrice) {
    await seedClosePrice(ctx.dataRoot)
  }
  if (withFreshPreviousDayIndex) {
    await withLocalRoot(ctx.dataRoot, async () => {
      await saveAnalysisHistoryReport(
        {
          id: 1798525800000,
          date: '2026/12/29',
          marketDate: '2026-12-29',
          time: '22:15',
          analysisStage: 't1-confirmed',
          analysisStatus: 'succeeded',
          reportFormat: FIXED_DAILY_REPORT_FORMAT,
          headline: '前一日收盤確認版',
        },
        { now: new Date('2026-12-30T20:00:00+08:00') }
      )
    })
  }
  return ctx
}

function listReportFilesForDay(dataRoot, slashDay = '2026/12/30') {
  const flatPrefix = `analysis-history__${slashDay.replace(/\//g, '__')}-`
  return readdirSync(dataRoot)
    .filter((name) => name.startsWith(flatPrefix) && name.endsWith('.json'))
    .sort()
}

afterEach(() => {
  killActiveCronChildren()
  while (tempBases.length > 0) {
    rmSync(tempBases.pop(), { recursive: true, force: true })
  }
})

describe('PD-101 S4: scheduled rerun adopts unindexed analysis-history report without deleting files', () => {
  it('SIGKILL after writing report (fresh index) then rerun adopts existing file into index without creating a second file', async () => {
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
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    // SIGKILL immediately after writing 2026/12/30 report file, BEFORE analysis-history-index.json updates.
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
    const firstFileName = filesAfterKill[0]
    const firstReport = readJsonInRoot(killed.dataRoot, firstFileName)
    expect(readJsonInRoot(killed.dataRoot, 'analysis-history-index.json').reports).toHaveLength(1)

    // Rerun 1 minute later must adopt the exact first file into index (no second file created, none deleted).
    const run2 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(killed.dataRoot)

    const filesAfterRerun = listReportFilesForDay(killed.dataRoot)
    expect(filesAfterRerun).toEqual([firstFileName])
    const indexAfterRerun = readJsonInRoot(killed.dataRoot, 'analysis-history-index.json')
    expect(indexAfterRerun.reports.map((item) => item.id)).toEqual([firstReport.id, 1798525800000])
    expect(snapshotDataTree(killed.dataRoot)).toEqual(baselineTree)

    // Even after 6h index TTL expires, readRecentAnalysisHistory sees only 1 report for 2026/12/30.
    const historyAfterExpiry = await withLocalRoot(killed.dataRoot, () =>
      readRecentAnalysisHistory({ now: new Date('2026-12-31T08:00:00+08:00') })
    )
    expect(historyAfterExpiry.filter((item) => item.date === '2026/12/30')).toHaveLength(1)
    expect(historyAfterExpiry.filter((item) => item.date === '2026/12/29')).toHaveLength(1)
  }, 90_000)

  it('SIGKILL after writing report with no prior index then rerun adopts file into index and matches baseline', async () => {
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
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    const killed = await createSeededRoot({ withFreshPreviousDayIndex: false })
    const run1 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN1,
      killAfterWrite: recordWrite.writeCount,
    })
    expect(run1.signal).toBe('SIGKILL')
    const [firstFileName] = listReportFilesForDay(killed.dataRoot)
    const firstReport = readJsonInRoot(killed.dataRoot, firstFileName)

    const run2 = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: killed.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run2.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(killed.dataRoot)
    expect(listReportFilesForDay(killed.dataRoot)).toEqual([firstFileName])
    expect(
      readJsonInRoot(killed.dataRoot, 'analysis-history-index.json').reports.map((item) => item.id)
    ).toEqual([firstReport.id])
    expect(snapshotDataTree(killed.dataRoot)).toEqual(baselineTree)
  }, 90_000)

  it('never deletes other-stage, other-portfolio, other-format, or older unindexed reports during scheduled rerun', async () => {
    // Produce a genuine fixed-closing report first so the unindexed files have real shape.
    const producer = await createSeededRoot({ withFreshPreviousDayIndex: false })
    expect(
      (
        await runCronChild({
          job: 'generate-daily-analysis',
          dataRoot: producer.dataRoot,
          nowIso: FIXED_NOW_RUN1,
        })
      ).code
    ).toBe(0)
    const [producedFile] = listReportFilesForDay(producer.dataRoot)
    const realFixedReport = readJsonInRoot(producer.dataRoot, producedFile)

    const scenario = await createSeededRoot({ withFreshPreviousDayIndex: true })
    // Deliberately give the newer generatedAt a SMALLER id so sorting by id alone fails.
    const olderLargerId = {
      ...realFixedReport,
      id: 1798611000009,
      generatedAt: '2026-12-30T14:10:00.000Z',
    }
    const newerSmallerId = {
      ...realFixedReport,
      id: 1798611000005,
      generatedAt: '2026-12-30T14:15:00.000Z',
    }

    await withLocalRoot(scenario.dataRoot, async () => {
      await writeAnalysisHistoryRecord({
        ...realFixedReport,
        id: 1798611000001,
        analysisStage: 't1-confirmed',
        analysisStatus: 'succeeded',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
        generatedAt: '2026-12-30T14:55:00.000Z',
      })
      await writeAnalysisHistoryRecord({
        ...realFixedReport,
        id: 1798611000002,
        portfolioId: 'p2',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
        generatedAt: '2026-12-30T14:15:00.000Z',
      })
      await writeAnalysisHistoryRecord({
        id: 1798611000003,
        date: '2026/12/30',
        analysisStage: 't0-preliminary',
        analysisStatus: 'succeeded',
        aiInsight: 'legacy ai report',
        generatedAt: '2026-12-30T14:15:00.000Z',
      })
      await writeAnalysisHistoryRecord(olderLargerId)
      await writeAnalysisHistoryRecord(newerSmallerId)
    })

    const run = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(run.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(scenario.dataRoot, {
      allowUnindexed: [
        'analysis-history__2026__12__30-1798611000001.json',
        'analysis-history__2026__12__30-1798611000002.json',
        'analysis-history__2026__12__30-1798611000003.json',
        'analysis-history__2026__12__30-1798611000009.json',
      ],
    })

    // Adopts the newest generatedAt report (1798611000005, even though 1798611000009 has a larger id),
    // creates NO new file, deletes NOTHING.
    const remaining = listReportFilesForDay(scenario.dataRoot)
    expect(remaining).toEqual([
      'analysis-history__2026__12__30-1798611000001.json',
      'analysis-history__2026__12__30-1798611000002.json',
      'analysis-history__2026__12__30-1798611000003.json',
      'analysis-history__2026__12__30-1798611000005.json',
      'analysis-history__2026__12__30-1798611000009.json',
    ])
    expect(
      readJsonInRoot(scenario.dataRoot, 'analysis-history-index.json').reports.map(
        (item) => item.id
      )
    ).toEqual([1798611000005, 1798525800000])
  }, 90_000)

  it('[原本就對、不能弄壞] same-day twice and source-fail then recover keep single report file and matching index', async () => {
    const baseline = await createSeededRoot({ withFreshPreviousDayIndex: true })
    expect(
      (
        await runCronChild({
          job: 'generate-daily-analysis',
          dataRoot: baseline.dataRoot,
          nowIso: FIXED_NOW_RUN1,
        })
      ).code
    ).toBe(0)
    const baselineTree = snapshotDataTree(baseline.dataRoot)

    const second = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: baseline.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(second.code).toBe(0)
    expect(second.stdout).toContain('already done')
    assertAnalysisHistoryTreeConsistent(baseline.dataRoot)
    expect(snapshotDataTree(baseline.dataRoot)).toEqual(baselineTree)

    const scenario = await createSeededRoot({
      withFreshPreviousDayIndex: true,
      includeClosePrice: false,
    })
    const failed = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN1,
    })
    expect(failed.code).toBe(3)
    expect(listReportFilesForDay(scenario.dataRoot)).toEqual([])

    await seedClosePrice(scenario.dataRoot)
    const recovered = await runCronChild({
      job: 'generate-daily-analysis',
      dataRoot: scenario.dataRoot,
      nowIso: FIXED_NOW_RUN2,
    })
    expect(recovered.code).toBe(0)
    assertAnalysisHistoryTreeConsistent(scenario.dataRoot)
    expect(listReportFilesForDay(scenario.dataRoot)).toHaveLength(1)
    expect(snapshotDataTree(scenario.dataRoot, { normalizeAnalysisHistoryKeys: true })).toEqual(
      snapshotDataTree(baseline.dataRoot, { normalizeAnalysisHistoryKeys: true })
    )
  }, 90_000)
})

describe('assertAnalysisHistoryTreeConsistent (6-case bidirectional matrix)', () => {
  it('passes when date and id match (slash and hyphen spellings, including non-numeric ids)', () => {
    const slashCtx = createIsolatedDataRoot('pd-s4-consistent-slash-')
    tempBases.push(slashCtx.base)
    const slashReport = { id: '1798612200000', date: '2026/12/30' }
    writeJsonInRoot(
      slashCtx.dataRoot,
      'analysis-history__2026__12__30-1798612200000.json',
      slashReport
    )
    writeJsonInRoot(slashCtx.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      syncedAt: FIXED_NOW_RUN1,
      reports: [slashReport],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(slashCtx.dataRoot)).not.toThrow()

    const hyphenCtx = createIsolatedDataRoot('pd-s4-consistent-hyphen-')
    tempBases.push(hyphenCtx.base)
    const hyphenReport = { id: 'run-abc-1', date: '2026-12-30' }
    writeJsonInRoot(hyphenCtx.dataRoot, 'analysis-history__2026-12-30-run-abc-1.json', hyphenReport)
    writeJsonInRoot(hyphenCtx.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      syncedAt: FIXED_NOW_RUN1,
      reports: [hyphenReport],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(hyphenCtx.dataRoot)).not.toThrow()
  })

  it('throws on mismatched index date, empty index, missing index, and hyphen-dated file with empty index', () => {
    // 1. Same id, different date in index.
    const dateMismatch = createIsolatedDataRoot('pd-s4-mismatch-date-')
    tempBases.push(dateMismatch.base)
    writeJsonInRoot(dateMismatch.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    writeJsonInRoot(dateMismatch.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [{ id: 1001, date: '2026/12/29' }],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(dateMismatch.dataRoot)).toThrow(
      /without matching file on disk/
    )

    // 2. Report on disk, empty index array.
    const emptyIndex = createIsolatedDataRoot('pd-s4-empty-index-')
    tempBases.push(emptyIndex.base)
    writeJsonInRoot(emptyIndex.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    writeJsonInRoot(emptyIndex.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(emptyIndex.dataRoot)).toThrow(
      /without a matching entry in analysis-history-index\.json/
    )

    // 3. Report on disk, missing index file entirely.
    const missingIndex = createIsolatedDataRoot('pd-s4-missing-index-')
    tempBases.push(missingIndex.base)
    writeJsonInRoot(missingIndex.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    expect(() => assertAnalysisHistoryTreeConsistent(missingIndex.dataRoot)).toThrow(
      /without a matching entry in analysis-history-index\.json/
    )

    // 4. Hyphen-dated report on disk, empty index array.
    const hyphenEmpty = createIsolatedDataRoot('pd-s4-hyphen-empty-')
    tempBases.push(hyphenEmpty.base)
    writeJsonInRoot(hyphenEmpty.dataRoot, 'analysis-history__2026-12-30-abc-1.json', {
      id: 'abc-1',
      date: '2026-12-30',
    })
    writeJsonInRoot(hyphenEmpty.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(hyphenEmpty.dataRoot)).toThrow(
      /without a matching entry in analysis-history-index\.json/
    )
  })

  it('throws on duplicate disk files, duplicate index entries, untrimmed id mismatch, multi-candidate wrong index date, and stale allowUnindexed', () => {
    // 1. Same day + same id stored under both slash and hyphen filenames.
    const dupDisk = createIsolatedDataRoot('pd-s4-dup-disk-')
    tempBases.push(dupDisk.base)
    writeJsonInRoot(dupDisk.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: '1001',
      date: '2026/12/30',
    })
    writeJsonInRoot(dupDisk.dataRoot, 'analysis-history__2026-12-30-1001.json', {
      id: '1001',
      date: '2026-12-30',
    })
    writeJsonInRoot(dupDisk.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [{ id: '1001', date: '2026/12/30' }],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(dupDisk.dataRoot)).toThrow(
      /duplicate analysis-history file/
    )

    // 2. Duplicate entry in analysis-history-index.json.
    const dupIndex = createIsolatedDataRoot('pd-s4-dup-index-')
    tempBases.push(dupIndex.base)
    writeJsonInRoot(dupIndex.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    writeJsonInRoot(dupIndex.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [
        { id: 1001, date: '2026/12/30' },
        { id: 1001, date: '2026/12/30' },
      ],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(dupIndex.dataRoot)).toThrow(
      /duplicate analysis-history-index\.json entry/
    )

    // 3. Exact id comparison rejects whitespace-padded payload id " 1001 " vs filename 1001.
    const paddedId = createIsolatedDataRoot('pd-s4-padded-id-')
    tempBases.push(paddedId.base)
    writeJsonInRoot(paddedId.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: ' 1001 ',
      date: '2026/12/30',
    })
    writeJsonInRoot(paddedId.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [{ id: ' 1001 ', date: '2026/12/30' }],
    })
    expect(() => assertAnalysisHistoryTreeConsistent(paddedId.dataRoot)).toThrow(
      /does not match payload\.id/
    )

    // 4. Multi-candidate case where the indexed entry points to the wrong date (previous day).
    const multiWrongDate = createIsolatedDataRoot('pd-s4-multi-wrong-date-')
    tempBases.push(multiWrongDate.base)
    writeJsonInRoot(multiWrongDate.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    writeJsonInRoot(multiWrongDate.dataRoot, 'analysis-history__2026__12__30-1002.json', {
      id: 1002,
      date: '2026/12/30',
    })
    writeJsonInRoot(multiWrongDate.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [{ id: 1002, date: '2026/12/29' }],
    })
    expect(() =>
      assertAnalysisHistoryTreeConsistent(multiWrongDate.dataRoot, {
        allowUnindexed: ['analysis-history__2026__12__30-1001.json'],
      })
    ).toThrow(/without matching file on disk/)

    // 5. allowUnindexed lists a non-existent file OR a file that is already indexed.
    const badAllow = createIsolatedDataRoot('pd-s4-bad-allow-')
    tempBases.push(badAllow.base)
    writeJsonInRoot(badAllow.dataRoot, 'analysis-history__2026__12__30-1001.json', {
      id: 1001,
      date: '2026/12/30',
    })
    writeJsonInRoot(badAllow.dataRoot, 'analysis-history-index.json', {
      schemaVersion: 1,
      reports: [{ id: 1001, date: '2026/12/30' }],
    })
    expect(() =>
      assertAnalysisHistoryTreeConsistent(badAllow.dataRoot, {
        allowUnindexed: ['analysis-history__2026__12__30-9999.json'],
      })
    ).toThrow(/does not exist on disk/)
    expect(() =>
      assertAnalysisHistoryTreeConsistent(badAllow.dataRoot, {
        allowUnindexed: ['analysis-history__2026__12__30-1001.json'],
      })
    ).toThrow(/already present in index/)
  })
})

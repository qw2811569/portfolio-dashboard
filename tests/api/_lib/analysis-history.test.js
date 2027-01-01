// @ts-check
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  FIXED_DAILY_REPORT_FORMAT,
  buildFixedClosingReport,
} from '../../../src/lib/fixedClosingReport.js'
import {
  adoptUnindexedAnalysisHistoryReport,
  deleteAnalysisHistoryReportsByDate,
  deleteStoredAnalysisHistoryReport,
  deleteSupersededAnalysisHistoryReports,
  normalizeHistoryReports,
  readNormalizedAnalysisHistoryIndex,
  readRecentAnalysisHistory,
  readRecentAnalysisHistoryWithMeta,
  restoreAnalysisHistoryIndexRecord,
  restoreAnalysisHistoryIndexRecords,
  saveAnalysisHistoryReport,
} from '../../../api/_lib/analysis-history.js'
import {
  analysisHistoryStore,
  getAnalysisHistoryKey,
  readAnalysisHistoryIndex,
  readAnalysisHistoryRecord,
  writeAnalysisHistoryIndex,
  writeAnalysisHistoryRecord,
} from '../../../api/_lib/analysis-history-store.js'
import { createGcsMock } from './helpers/gcs-mock.js'

const originalCwd = process.cwd()
const originalPrivateBucket = process.env.GCS_BUCKET_PRIVATE

const GCS_POLICY = {
  primary: 'gcs',
  shadowRead: false,
  shadowWrite: false,
}

function buildRemoteSafeOptions() {
  const gcs = createGcsMock()
  const vercelPayloads = new Map()

  return {
    token: 'test-token',
    storagePolicyOverride: GCS_POLICY,
    putImpl: vi.fn().mockImplementation(async (key, body) => {
      vercelPayloads.set(String(key), String(body))
      return { url: `https://blob.test/${String(key)}` }
    }),
    getImpl: vi.fn().mockResolvedValue(null),
    delImpl: vi.fn().mockImplementation(async (key) => {
      vercelPayloads.delete(String(key))
    }),
    gcsReadImpl: gcs.gcsReadImpl,
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
    gcsWriteImpl: gcs.gcsWriteImpl,
    gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl,
    gcsListPrefixImpl: gcs.gcsListPrefixImpl,
    gcsDeleteManyImpl: gcs.gcsDeleteManyImpl,
    logger: { warn: vi.fn() },
  }
}

function buildReport(overrides = {}) {
  return {
    id: 1,
    date: '2026/06/05',
    time: '14:30',
    analysisStage: 't0-preliminary',
    analysisVersion: 1,
    analysisStatus: 'succeeded',
    aiInsight: '收盤快版摘要',
    ...overrides,
  }
}

describe('api/_lib/analysis-history.js', () => {
  beforeEach(async () => {
    process.env.GCS_BUCKET_PRIVATE = 'analysis-history-test'
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'analysis-history-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    if (originalPrivateBucket === undefined) {
      delete process.env.GCS_BUCKET_PRIVATE
    } else {
      process.env.GCS_BUCKET_PRIVATE = originalPrivateBucket
    }
    process.chdir(originalCwd)
    vi.restoreAllMocks()
  })

  it.each(['gcs-index', 'vercel-index', 'gcs-record'])(
    'hybrid-analysis/typed reason %s uses real parser and history helper',
    async (lane) => {
      const report = buildReport()
      const cached = { reports: [report], syncedAt: '2026-06-01T00:00:00Z' }
      await analysisHistoryStore.write('analysis-history-index.json', cached, {
        storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false },
      })
      const gcs = createGcsMock()
      if (lane === 'gcs-record') {
        gcs.setObject('analysis-history-test', 'analysis-history-index.json', cached)
        gcs.setRawObject(
          'analysis-history-test',
          getAnalysisHistoryKey(report),
          'network timeout broken json'
        )
      } else
        gcs.setRawObject(
          'analysis-history-test',
          'analysis-history-index.json',
          'network timeout broken json'
        )
      const result = await readRecentAnalysisHistoryWithMeta({
        token: 'fixture',
        now: new Date('2026-06-05T09:00:00Z'),
        storagePolicyOverride:
          lane === 'vercel-index'
            ? { primary: 'vercel', shadowRead: false, shadowWrite: false }
            : GCS_POLICY,
        gcsReadImpl: gcs.gcsReadImpl,
        gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
        gcsListPrefixImpl: gcs.gcsListPrefixImpl,
        getImpl: async () => ({ stream: new Response('network timeout broken json').body }),
        logger: { warn: vi.fn(), error: vi.fn() },
      })
      expect(result.history).toEqual(lane === 'vercel-index' ? null : [report])
      expect(result.storage).toMatchObject({
        degraded: true,
        degradedReason: 'remote-corrupt',
        writable: false,
        lastKnown: lane !== 'vercel-index',
      })
    }
  )

  it('keeps same-date t0 and t1 records in storage and index', async () => {
    const options = buildRemoteSafeOptions()
    const t0 = buildReport({
      id: 1001,
      analysisStage: 't0-preliminary',
      aiInsight: 'T0 retained for diff evidence',
    })
    const t1 = buildReport({
      id: 1002,
      time: '21:30',
      analysisStage: 't1-confirmed',
      rerunReason: 'finmind-confirmed',
      aiInsight: 'T1 confirmed report',
    })

    await saveAnalysisHistoryReport(t0, options)
    await saveAnalysisHistoryReport(t1, options)

    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([1002, 1001])
    expect(await readAnalysisHistoryRecord(t0.date, t0.id, options)).toMatchObject({
      id: 1001,
      analysisStage: 't0-preliminary',
    })
    expect(await readAnalysisHistoryRecord(t1.date, t1.id, options)).toMatchObject({
      id: 1002,
      analysisStage: 't1-confirmed',
    })
  })

  it('supersedes only older same-stage same-date rows on rerun', async () => {
    const options = buildRemoteSafeOptions()
    const oldT0 = buildReport({
      id: 1001,
      analysisStage: 't0-preliminary',
      aiInsight: 'old preliminary',
    })
    const t1 = buildReport({
      id: 1002,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'confirmed sibling',
    })
    const newT0 = buildReport({
      id: 1003,
      time: '15:05',
      analysisStage: 't0-preliminary',
      aiInsight: 'new preliminary',
    })

    await saveAnalysisHistoryReport(oldT0, options)
    await saveAnalysisHistoryReport(t1, options)
    await saveAnalysisHistoryReport(newT0, options)

    const index = await readAnalysisHistoryIndex(options)
    expect(index.map((item) => item.id)).toEqual([1003, 1002])
    expect(index.map((item) => item.analysisStage)).toEqual(['t0-preliminary', 't1-confirmed'])
    expect(await readAnalysisHistoryRecord(oldT0.date, oldT0.id, options)).toBeNull()
    expect(await readAnalysisHistoryRecord(t1.date, t1.id, options)).toMatchObject({
      id: 1002,
      analysisStage: 't1-confirmed',
    })
    expect(await readAnalysisHistoryRecord(newT0.date, newT0.id, options)).toMatchObject({
      id: 1003,
      analysisStage: 't0-preliminary',
    })
  })

  it('PD-101 S4: adoptUnindexedAnalysisHistoryReport restores newest generatedAt (even with smaller id) without deleting files and ignores other scopes', async () => {
    const options = buildRemoteSafeOptions()
    const makeUsableFixedReport = (overrides = {}) =>
      buildFixedClosingReport({
        dataDate: '2026-06-05',
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
        closePrices: { 2330: { close: 950, ts: '2026-06-05T13:30:00+08:00', exchange: 'TSE' } },
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
        ...overrides,
      })

    const previousDay = makeUsableFixedReport({
      dataDate: '2026-06-04',
      id: 4001,
      generatedAt: '2026-06-04T14:35:00.000Z',
    })
    const sameDayT1 = makeUsableFixedReport({
      id: 4002,
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      generatedAt: '2026-06-05T14:55:00.000Z',
    })
    const sameDayOtherPortfolio = {
      ...makeUsableFixedReport({
        id: 4003,
        generatedAt: '2026-06-05T14:40:00.000Z',
      }),
      portfolioId: 'p2',
    }
    const sameDayOtherFormat = buildReport({
      id: 4004,
      date: '2026/06/05',
      analysisStage: 't0-preliminary',
      generatedAt: '2026-06-05T14:45:00.000Z',
    })
    // Deliberately give the newer generatedAt a SMALLER numeric id so sorting by id alone fails.
    const olderLargerId = makeUsableFixedReport({
      id: 4009,
      generatedAt: '2026-06-05T14:30:00.000Z',
    })
    const newerSmallerId = makeUsableFixedReport({
      id: 4005,
      generatedAt: '2026-06-05T14:35:00.000Z',
    })

    await saveAnalysisHistoryReport(previousDay, options)
    await writeAnalysisHistoryRecord(sameDayT1, null, null, options)
    await writeAnalysisHistoryRecord(sameDayOtherPortfolio, null, null, options)
    await writeAnalysisHistoryRecord(sameDayOtherFormat, null, null, options)
    await writeAnalysisHistoryRecord(olderLargerId, null, null, options)
    await writeAnalysisHistoryRecord(newerSmallerId, null, null, options)

    options.gcsDeleteManyImpl.mockClear()
    const result = await adoptUnindexedAnalysisHistoryReport(
      {
        date: '2026/06/05',
        portfolioId: 'me',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      options
    )

    expect(result.adopted).toMatchObject({ id: 4005, analysisStatus: 'partial' })
    expect(result.restored).toBe(true)
    expect(result.candidateCount).toBe(2)
    expect(result.reports.map((item) => item.id)).toEqual([4005, 4001])
    expect(options.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('adopting newest id=4005')
    )
    // Never deletes any report file.
    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect(
      await readAnalysisHistoryRecord(olderLargerId.date, olderLargerId.id, options)
    ).toMatchObject({ id: 4009 })
    expect(
      await readAnalysisHistoryRecord(newerSmallerId.date, newerSmallerId.id, options)
    ).toMatchObject({ id: 4005 })
    expect(await readAnalysisHistoryRecord(sameDayT1.date, sameDayT1.id, options)).toMatchObject({
      id: 4002,
    })
    expect(
      await readAnalysisHistoryRecord(sameDayOtherPortfolio.date, sameDayOtherPortfolio.id, options)
    ).toMatchObject({ id: 4003 })
    expect(
      await readAnalysisHistoryRecord(sameDayOtherFormat.date, sameDayOtherFormat.id, options)
    ).toMatchObject({ id: 4004 })

    // Repeating restoreAnalysisHistoryIndexRecord when already indexed is a no-op with restored: false.
    const secondRestore = await restoreAnalysisHistoryIndexRecord(newerSmallerId, options)
    expect(secondRestore.restored).toBe(false)
    expect(secondRestore.reports.map((item) => item.id)).toEqual([4005, 4001])
  })

  it('PD-101 S4: skips unindexed candidates with mismatched filename/payload id and logs warning', async () => {
    const options = buildRemoteSafeOptions()
    const validReport = buildFixedClosingReport({
      dataDate: '2026-06-05',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      closePrices: { 2330: { close: 950, ts: '2026-06-05T13:30:00+08:00', exchange: 'TSE' } },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 4301,
      generatedAt: '2026-06-05T14:35:00.000Z',
    })
    // Store payload with id=4301 under a different filename id=4399.
    await writeAnalysisHistoryRecord('2026/06/05', 4399, validReport, options)

    const result = await adoptUnindexedAnalysisHistoryReport(
      {
        date: '2026/06/05',
        portfolioId: 'me',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      options
    )

    expect(result.adopted).toBeNull()
    expect(result.restored).toBe(false)
    expect(options.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('storage key does not match payload id=4301')
    )
  })

  it('PD-101 S4: skips unusable unindexed reports (failed, diagnostic, or missing note) while keeping valid partial closing reports', async () => {
    const options = buildRemoteSafeOptions()
    const baseFixed = buildFixedClosingReport({
      dataDate: '2026-06-05',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      closePrices: { 2330: { close: 950, ts: '2026-06-05T13:30:00+08:00', exchange: 'TSE' } },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 4401,
      generatedAt: '2026-06-05T14:30:00.000Z',
    })
    const failedReport = {
      ...baseFixed,
      id: 4402,
      analysisStatus: 'failed',
      generatedAt: '2026-06-05T14:36:00.000Z',
    }
    const diagnosticReport = {
      ...baseFixed,
      id: 4403,
      _diagnosticOnly: true,
      generatedAt: '2026-06-05T14:37:00.000Z',
    }
    const emptyBodyReport = {
      ...baseFixed,
      id: 4404,
      fixedMarketNote: null,
      changes: [],
      generatedAt: '2026-06-05T14:38:00.000Z',
    }

    await writeAnalysisHistoryRecord(failedReport, null, null, options)
    await writeAnalysisHistoryRecord(diagnosticReport, null, null, options)
    await writeAnalysisHistoryRecord(emptyBodyReport, null, null, options)

    const skippedOnly = await adoptUnindexedAnalysisHistoryReport(
      {
        date: '2026/06/05',
        portfolioId: 'me',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      options
    )
    expect(skippedOnly.adopted).toBeNull()
    expect(skippedOnly.restored).toBe(false)
    expect(options.logger.warn).toHaveBeenCalledWith(expect.stringContaining('report is unusable'))

    // Once a valid partial fixed closing report exists, adoption picks it cleanly.
    await writeAnalysisHistoryRecord(baseFixed, null, null, options)
    const adoptedPartial = await adoptUnindexedAnalysisHistoryReport(
      {
        date: '2026/06/05',
        portfolioId: 'me',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      options
    )
    expect(adoptedPartial.adopted).toMatchObject({ id: 4401, analysisStatus: 'partial' })
    expect(adoptedPartial.restored).toBe(true)
  })

  it('PD-101 S4: concurrent save of another same-stage report during rerun adoption keeps both files and both index entries', async () => {
    const options = buildRemoteSafeOptions()
    const unindexedFirst = buildFixedClosingReport({
      dataDate: '2026-06-05',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      closePrices: { 2330: { close: 950, ts: '2026-06-05T13:30:00+08:00', exchange: 'TSE' } },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 4101,
      generatedAt: '2026-06-05T14:35:00.000Z',
    })
    const concurrentSameStage = buildFixedClosingReport({
      dataDate: '2026-06-05',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      closePrices: { 2330: { close: 950, ts: '2026-06-05T13:30:00+08:00', exchange: 'TSE' } },
      analysisStage: 't0-preliminary',
      analysisStatus: 'partial',
      id: 4102,
      generatedAt: '2026-06-05T14:36:00.000Z',
    })

    // Seed unindexedFirst as if a prior run was killed before updating index.
    await writeAnalysisHistoryRecord(unindexedFirst, null, null, options)

    // Interleave a concurrent writer saving another same-stage report right as
    // adoption tries its first CAS write on analysis-history-index.json.
    const realWriteIfGen = options.gcsWriteIfGenerationImpl.getMockImplementation()
    let injectedConcurrent = false
    options.gcsWriteIfGenerationImpl.mockImplementation(async (...args) => {
      if (!injectedConcurrent && args[1] === 'analysis-history-index.json') {
        injectedConcurrent = true
        await saveAnalysisHistoryReport(concurrentSameStage, {
          ...options,
          gcsWriteIfGenerationImpl: realWriteIfGen,
        })
      }
      return realWriteIfGen(...args)
    })

    const adoption = await adoptUnindexedAnalysisHistoryReport(
      {
        date: '2026/06/05',
        portfolioId: 'me',
        analysisStage: 't0-preliminary',
        reportFormat: FIXED_DAILY_REPORT_FORMAT,
      },
      options
    )

    expect(injectedConcurrent).toBe(true)
    expect(adoption.adopted).toMatchObject({ id: 4101 })
    expect(adoption.restored).toBe(true)

    // Both report files stay intact on disk, and both entries are present in the index.
    expect(
      await readAnalysisHistoryRecord(unindexedFirst.date, unindexedFirst.id, options)
    ).toMatchObject({ id: 4101 })
    expect(
      await readAnalysisHistoryRecord(concurrentSameStage.date, concurrentSameStage.id, options)
    ).toMatchObject({ id: 4102 })
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([4102, 4101])
  })

  it('PD-101 S4: restoreAnalysisHistoryIndexRecords reports restored boolean and merged list', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 4201,
      date: '2026/06/05',
      analysisStage: 't0-preliminary',
      reportFormat: 'fixed-closing',
    })
    await writeAnalysisHistoryRecord(report, null, null, options)

    const first = await restoreAnalysisHistoryIndexRecords([report], options)
    expect(first.restored).toBe(true)
    expect(first.reports.map((item) => item.id)).toEqual([4201])

    const second = await restoreAnalysisHistoryIndexRecords([report], options)
    expect(second.restored).toBe(false)
    expect(second.reports.map((item) => item.id)).toEqual([4201])
  })

  it('removes deleted same-date reports from the history index', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2001,
      aiInsight: 'delete target',
    })

    await saveAnalysisHistoryReport(report, options)

    const deleted = await deleteAnalysisHistoryReportsByDate(report.date, null, options)

    expect(deleted).toEqual([expect.objectContaining({ id: 2001 })])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).not.toContain(2001)
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toBeNull()
  })

  it('matches hyphen and slash date spellings when deleting reports', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2002,
      date: '2026/06/05',
      aiInsight: 'delete target with slash date',
    })

    await saveAnalysisHistoryReport(report, options)

    const deleted = await deleteAnalysisHistoryReportsByDate('2026-06-05', null, options)

    expect(deleted).toEqual([expect.objectContaining({ id: 2002 })])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toBeNull()
  })

  it.each(['', '20260605', new Date('2026-06-05').toISOString()])(
    'rejects unsupported delete date format %j',
    async (date) => {
      const options = buildRemoteSafeOptions()

      await expect(deleteAnalysisHistoryReportsByDate(date, null, options)).rejects.toMatchObject({
        code: 'INVALID_DATE_FORMAT',
      })
    }
  )

  it.each(['2026/06/05', '2026-06-05'])('accepts supported delete date format %j', async (date) => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2003,
      date: '2026/06/05',
      aiInsight: 'delete target with supported date format',
    })

    await saveAnalysisHistoryReport(report, options)

    const deleted = await deleteAnalysisHistoryReportsByDate(date, null, options)

    expect(deleted).toEqual([expect.objectContaining({ id: 2003 })])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toBeNull()
  })

  it('keeps only the requested same-date report in the history index', async () => {
    const options = buildRemoteSafeOptions()
    const deletedReport = buildReport({
      id: 2101,
      analysisStage: 't0-preliminary',
      aiInsight: 'delete target',
    })
    const keptReport = buildReport({
      id: 2102,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'kept target',
    })

    await saveAnalysisHistoryReport(deletedReport, options)
    await saveAnalysisHistoryReport(keptReport, options)

    const deleted = await deleteAnalysisHistoryReportsByDate(
      deletedReport.date,
      String(keptReport.id),
      options
    )

    expect(deleted.map((item) => item.id)).toEqual([2101])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2102])
    expect(
      await readAnalysisHistoryRecord(deletedReport.date, deletedReport.id, options)
    ).toBeNull()
    expect(await readAnalysisHistoryRecord(keptReport.date, keptReport.id, options)).toMatchObject({
      id: 2102,
      analysisStage: 't1-confirmed',
    })
  })

  it('returns fresh recent history after deleting a report', async () => {
    const options = buildRemoteSafeOptions()
    const deletedReport = buildReport({
      id: 2201,
      date: '2026/06/05',
      aiInsight: 'delete target',
    })
    const keptReport = buildReport({
      id: 2202,
      date: '2026/06/06',
      aiInsight: 'still recent',
    })

    await saveAnalysisHistoryReport(deletedReport, options)
    await saveAnalysisHistoryReport(keptReport, options)

    await deleteAnalysisHistoryReportsByDate(deletedReport.date, null, options)

    expect((await readRecentAnalysisHistory(options)).map((item) => item.id)).toEqual([2202])
  })

  it('deleteStoredAnalysisHistoryReport removes the index entry before deleting the object', async () => {
    const options = buildRemoteSafeOptions()
    const deletedReport = buildReport({
      id: 2211,
      aiInsight: 'single delete target',
    })
    const keptReport = buildReport({
      id: 2212,
      date: '2026/06/06',
      aiInsight: 'single delete kept sibling',
    })

    await saveAnalysisHistoryReport(deletedReport, options)
    await saveAnalysisHistoryReport(keptReport, options)

    const next = await deleteStoredAnalysisHistoryReport(deletedReport, options)

    expect(next.map((item) => item.id)).toEqual([2212])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2212])
    expect(
      await readAnalysisHistoryRecord(deletedReport.date, deletedReport.id, options)
    ).toBeNull()
    expect(await readAnalysisHistoryRecord(keptReport.date, keptReport.id, options)).toMatchObject({
      id: 2212,
    })
  })

  it('deleteStoredAnalysisHistoryReport retries CAS conflicts and keeps concurrent saves', async () => {
    const options = buildRemoteSafeOptions()
    const deletedReport = buildReport({
      id: 2213,
      aiInsight: 'single delete conflict target',
    })
    const concurrentReport = buildReport({
      id: 2214,
      date: '2026/06/07',
      aiInsight: 'single delete concurrent save',
    })

    await saveAnalysisHistoryReport(deletedReport, options)

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    const injectedConflict = new Error('version conflict')
    injectedConflict.code = 'VERSION_CONFLICT'
    let injectedConcurrentSave = false
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockImplementation(async (...args) => {
      if (!injectedConcurrentSave) {
        injectedConcurrentSave = true
        await saveAnalysisHistoryReport(concurrentReport, options)
        throw injectedConflict
      }
      return writeIfVersionImpl(...args)
    })

    const next = await deleteStoredAnalysisHistoryReport(deletedReport, options)

    expect(next.map((item) => item.id)).toEqual([2214])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2214])
    expect(
      await readAnalysisHistoryRecord(deletedReport.date, deletedReport.id, options)
    ).toBeNull()
    expect(
      await readAnalysisHistoryRecord(concurrentReport.date, concurrentReport.id, options)
    ).toMatchObject({
      id: 2214,
    })
  })

  it('deleteStoredAnalysisHistoryReport surfaces context when CAS retries exhaust', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2216,
      aiInsight: 'single delete conflict exhaustion target',
    })
    const conflict = new Error('version conflict')
    conflict.code = 'VERSION_CONFLICT'

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockClear()
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockRejectedValue(conflict)

    await expect(deleteStoredAnalysisHistoryReport(report, options)).rejects.toMatchObject({
      code: 'VERSION_CONFLICT_RETRIES_EXHAUSTED',
      cause: conflict,
      reportId: '2216',
      reportKey: getAnalysisHistoryKey(report),
      attemptCount: 3,
      context: {
        action: 'delete stored analysis history',
        reportId: '2216',
        reportKey: getAnalysisHistoryKey(report),
        attemptCount: 3,
        lastErrorCode: 'VERSION_CONFLICT',
      },
    })

    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2216])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2216,
    })
  })

  it('deleteStoredAnalysisHistoryReport restores the index when object deletion fails', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2215,
      aiInsight: 'single delete rollback target',
    })
    const deleteFailure = new Error('single delete failed')

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockRejectedValueOnce(deleteFailure)

    await expect(deleteStoredAnalysisHistoryReport(report, options)).rejects.toMatchObject({
      code: 'DELETE_FAILED',
      cause: deleteFailure,
    })

    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2215])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2215,
    })
  })

  it('restores superseded reports when superseded object deletion fails', async () => {
    const options = buildRemoteSafeOptions()
    const oldReport = buildReport({
      id: 2221,
      analysisStage: 't0-preliminary',
      aiInsight: 'old same-stage report',
    })
    const newReport = buildReport({
      id: 2222,
      analysisStage: 't0-preliminary',
      aiInsight: 'new same-stage report',
    })
    const deleteFailure = new Error('superseded delete failed')

    await saveAnalysisHistoryReport(oldReport, options)
    options.gcsDeleteManyImpl.mockRejectedValueOnce(deleteFailure)

    await expect(saveAnalysisHistoryReport(newReport, options)).rejects.toMatchObject({
      code: 'DELETE_FAILED',
      cause: deleteFailure,
    })

    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2221])
    expect(await readAnalysisHistoryRecord(oldReport.date, oldReport.id, options)).toMatchObject({
      id: 2221,
    })
    expect(await readAnalysisHistoryRecord(newReport.date, newReport.id, options)).toBeNull()
  })

  it('readRecentAnalysisHistoryWithMeta rebuilds from listed records without writing the index', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 3001,
      aiInsight: 'listed record only',
    })

    await writeAnalysisHistoryRecord(report, null, null, options)
    vi.clearAllMocks()

    const result = await readRecentAnalysisHistoryWithMeta(options)

    expect(result.history).toEqual([expect.objectContaining({ id: 3001 })])
    expect(result.storage).toMatchObject({ degraded: false })
    expect(options.gcsWriteImpl).not.toHaveBeenCalled()
    expect(options.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('readNormalizedAnalysisHistoryIndex normalizes in memory without repairing the index', async () => {
    const options = buildRemoteSafeOptions()
    const duplicate = buildReport({
      id: 3101,
      aiInsight: 'deduped duplicate',
    })
    const retained = {
      ...duplicate,
      aiInsight: 'retained duplicate',
    }

    await writeAnalysisHistoryIndex([retained, duplicate], {
      ...options,
      now: new Date('2026-06-16T00:00:00.000Z'),
    })
    vi.clearAllMocks()

    const result = await readNormalizedAnalysisHistoryIndex({
      ...options,
      now: new Date('2026-06-16T00:01:00.000Z'),
    })

    expect(result).toEqual([retained])
    expect(options.gcsWriteImpl).not.toHaveBeenCalled()
    expect(options.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('readRecentAnalysisHistory rebuilds from listed records without writing the index', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 3002,
      aiInsight: 'listed record only for plain read',
    })

    await writeAnalysisHistoryRecord(report, null, null, options)
    vi.clearAllMocks()

    const result = await readRecentAnalysisHistory(options)

    expect(result).toEqual([expect.objectContaining({ id: 3002 })])
    expect(options.gcsWriteImpl).not.toHaveBeenCalled()
    expect(options.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('does not let a plain read rebuild clobber a concurrent save', async () => {
    const options = buildRemoteSafeOptions()
    const listedReport = buildReport({
      id: 3003,
      aiInsight: 'listed before read',
    })
    const concurrentReport = buildReport({
      id: 3004,
      date: '2026/06/06',
      aiInsight: 'concurrent save survives read rebuild',
    })

    await writeAnalysisHistoryRecord(listedReport, null, null, options)
    const readImpl = options.gcsReadImpl.getMockImplementation()
    let injectedConcurrentSave = false
    options.gcsReadImpl.mockImplementation(async (...args) => {
      if (!injectedConcurrentSave && args[1] === getAnalysisHistoryKey(listedReport)) {
        injectedConcurrentSave = true
        await saveAnalysisHistoryReport(concurrentReport, options)
      }
      return readImpl(...args)
    })

    const result = await readRecentAnalysisHistory(options)

    expect(result.map((item) => item.id)).toEqual([3003])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([3004])
    expect(
      await readAnalysisHistoryRecord(concurrentReport.date, concurrentReport.id, options)
    ).toMatchObject({
      id: 3004,
    })
  })

  it('readRecentAnalysisHistoryWithMeta returns degraded unavailable instead of throwing on list failure', async () => {
    const options = buildRemoteSafeOptions()
    options.gcsListPrefixImpl.mockRejectedValueOnce(new Error('list unavailable'))

    const result = await readRecentAnalysisHistoryWithMeta(options)

    expect(result).toMatchObject({
      history: null,
      storage: {
        source: 'analysis-history-list',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: false,
      },
    })
  })

  it('does not delete report objects when the primary index CAS write fails', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2251,
      aiInsight: 'delete target with failed index write',
    })
    const indexWriteFailure = new Error('gcs index write failed')

    await saveAnalysisHistoryReport(report, options)
    options.gcsWriteIfGenerationImpl.mockClear()
    options.gcsDeleteManyImpl.mockClear()
    options.gcsWriteIfGenerationImpl.mockRejectedValueOnce(indexWriteFailure)

    await expect(deleteAnalysisHistoryReportsByDate(report.date, null, options)).rejects.toBe(
      indexWriteFailure
    )

    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2251])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2251,
    })
  })

  it('rolls back a failed index write by merging deleted records into the latest index', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2254,
      aiInsight: 'delete target with concurrent rollback insert',
    })
    const concurrentReport = buildReport({
      id: 2255,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'concurrent insert during rollback',
    })

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockClear()

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let writeIfVersionCalls = 0
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockImplementation(async (...args) => {
      writeIfVersionCalls += 1
      const result = await writeIfVersionImpl(...args)
      if (writeIfVersionCalls === 1) {
        await saveAnalysisHistoryReport(concurrentReport, options)
        return {
          ...result,
          remoteResults: [],
          remoteErrors: [],
        }
      }
      return result
    })

    await expect(
      deleteAnalysisHistoryReportsByDate(report.date, null, options)
    ).rejects.toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
    })

    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2255, 2254])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2254,
    })
    expect(
      await readAnalysisHistoryRecord(concurrentReport.date, concurrentReport.id, options)
    ).toMatchObject({
      id: 2255,
    })
  })

  it('does not delete report objects when the index write lacks primary confirmation', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2252,
      aiInsight: 'delete target with unconfirmed index write',
    })

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockClear()

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let writeIfVersionCalls = 0
    const writeIfVersionSpy = vi
      .spyOn(analysisHistoryStore, 'writeIfVersion')
      .mockImplementation(async (...args) => {
        writeIfVersionCalls += 1
        if (writeIfVersionCalls !== 1) return writeIfVersionImpl(...args)
        const result = await writeIfVersionImpl(...args)
        return {
          ...result,
          remoteResults: [],
          remoteErrors: [],
        }
      })

    await expect(
      deleteAnalysisHistoryReportsByDate(report.date, null, options)
    ).rejects.toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
    })

    expect(writeIfVersionSpy).toHaveBeenCalledTimes(2)
    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2252])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2252,
    })
  })

  it('does not delete report objects when only a shadow index write is confirmed', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2253,
      aiInsight: 'delete target with only shadow index confirmation',
    })

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockClear()

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let writeIfVersionCalls = 0
    const writeIfVersionSpy = vi
      .spyOn(analysisHistoryStore, 'writeIfVersion')
      .mockImplementation(async (...args) => {
        writeIfVersionCalls += 1
        if (writeIfVersionCalls !== 1) return writeIfVersionImpl(...args)
        const result = await writeIfVersionImpl(...args)
        return {
          ...result,
          remoteResults: [{ backend: 'vercel', status: 'written' }],
          remoteErrors: [],
        }
      })

    await expect(
      deleteAnalysisHistoryReportsByDate(report.date, null, options)
    ).rejects.toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
    })

    expect(writeIfVersionSpy).toHaveBeenCalledTimes(2)
    expect(options.gcsDeleteManyImpl).not.toHaveBeenCalled()
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2253])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2253,
    })
  })

  it('commits stored-report deletion when gcs primary succeeds and vercel shadow index write fails', async () => {
    const options = {
      ...buildRemoteSafeOptions(),
      storagePolicyOverride: {
        primary: 'gcs',
        shadowRead: false,
        shadowWrite: true,
      },
    }
    const report = buildReport({
      id: 2256,
      aiInsight: 'delete target with failed vercel shadow index write',
    })
    const shadowFailure = new Error('vercel shadow index write failed')

    await saveAnalysisHistoryReport(report, options)
    options.putImpl.mockClear()
    options.gcsDeleteManyImpl.mockClear()
    options.putImpl.mockRejectedValueOnce(shadowFailure)

    const next = await deleteStoredAnalysisHistoryReport(report, options)

    expect(next).toEqual([])
    expect(options.putImpl).toHaveBeenCalled()
    expect(options.gcsDeleteManyImpl).toHaveBeenCalledWith('analysis-history-test', [
      getAnalysisHistoryKey(report),
    ])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toBeNull()
  })

  it('commits superseded deletion when gcs primary succeeds and vercel shadow index write fails', async () => {
    const options = {
      ...buildRemoteSafeOptions(),
      storagePolicyOverride: {
        primary: 'gcs',
        shadowRead: false,
        shadowWrite: true,
      },
    }
    const oldReport = buildReport({
      id: 2257,
      analysisStage: 't0-preliminary',
      aiInsight: 'superseded target with failed vercel shadow index write',
    })
    const incomingReport = buildReport({
      id: 2258,
      analysisStage: 't0-preliminary',
      aiInsight: 'incoming report only used for superseded prune',
    })
    const shadowFailure = new Error('vercel shadow index write failed')

    await saveAnalysisHistoryReport(oldReport, options)
    options.putImpl.mockClear()
    options.gcsDeleteManyImpl.mockClear()
    options.putImpl.mockRejectedValueOnce(shadowFailure)

    const deleted = await deleteSupersededAnalysisHistoryReports(incomingReport, options)

    expect(deleted.map((item) => item.id)).toEqual([2257])
    expect(options.putImpl).toHaveBeenCalled()
    expect(options.gcsDeleteManyImpl).toHaveBeenCalledWith('analysis-history-test', [
      getAnalysisHistoryKey(oldReport),
    ])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([])
    expect(await readAnalysisHistoryRecord(oldReport.date, oldReport.id, options)).toBeNull()
  })

  it('retries the index rewrite and deletes new same-date records visible on retry', async () => {
    const options = buildRemoteSafeOptions()
    const keptReport = buildReport({
      id: 2301,
      date: '2026/06/06',
      aiInsight: 'unrelated report',
    })
    const deletedReport = buildReport({
      id: 2302,
      date: '2026/06/05',
      aiInsight: 'delete target',
    })
    const concurrentReport = buildReport({
      id: 2303,
      date: '2026/06/05',
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'concurrent same-date report',
    })

    await saveAnalysisHistoryReport(keptReport, options)
    await saveAnalysisHistoryReport(deletedReport, options)

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    const injectedConflict = new Error('version conflict')
    injectedConflict.code = 'VERSION_CONFLICT'
    let writeIfVersionCalls = 0
    const writeIfVersionSpy = vi
      .spyOn(analysisHistoryStore, 'writeIfVersion')
      .mockImplementation(async (...args) => {
        writeIfVersionCalls += 1
        if (writeIfVersionCalls !== 1) return writeIfVersionImpl(...args)
        await saveAnalysisHistoryReport(concurrentReport, options)
        throw injectedConflict
      })

    const deleted = await deleteAnalysisHistoryReportsByDate(deletedReport.date, null, options)

    expect(
      writeIfVersionSpy.mock.calls.map(([, payload]) =>
        (Array.isArray(payload?.reports) ? payload.reports : []).map((item) => item.id)
      )
    ).toEqual([[2301], [2303, 2302, 2301], [2301]])
    expect(deleted.map((item) => item.id).sort()).toEqual([2302, 2303])
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2301])
    expect(
      await readAnalysisHistoryRecord(deletedReport.date, deletedReport.id, options)
    ).toBeNull()
    expect(
      await readAnalysisHistoryRecord(concurrentReport.date, concurrentReport.id, options)
    ).toBeNull()
  })

  it('preserves concurrent index saves from independent local roots sharing remote storage', async () => {
    const options = buildRemoteSafeOptions()
    const firstRoot = process.cwd()
    const secondRoot = await mkdtemp(path.join(os.tmpdir(), 'analysis-history-second-'))
    const verifyRoot = await mkdtemp(path.join(os.tmpdir(), 'analysis-history-verify-'))
    const baseReport = buildReport({
      id: 2601,
      date: '2026/06/05',
      aiInsight: 'base report',
    })
    const firstRootReport = buildReport({
      id: 2603,
      date: '2026/06/07',
      aiInsight: 'first root report',
    })
    const secondRootReport = buildReport({
      id: 2602,
      date: '2026/06/06',
      aiInsight: 'second root report',
    })

    await saveAnalysisHistoryReport(baseReport, options)

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let injectedConcurrentSave = false
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockImplementation(async (...args) => {
      if (!injectedConcurrentSave) {
        injectedConcurrentSave = true
        process.chdir(secondRoot)
        try {
          await saveAnalysisHistoryReport(secondRootReport, options)
        } finally {
          process.chdir(firstRoot)
        }
      }
      return writeIfVersionImpl(...args)
    })

    await saveAnalysisHistoryReport(firstRootReport, options)

    process.chdir(verifyRoot)
    const index = await readAnalysisHistoryIndex(options)

    expect(index.map((item) => item.id)).toEqual([2603, 2602, 2601])
    expect(
      await readAnalysisHistoryRecord(firstRootReport.date, firstRootReport.id, options)
    ).toMatchObject({
      id: 2603,
    })
    expect(
      await readAnalysisHistoryRecord(secondRootReport.date, secondRootReport.id, options)
    ).toMatchObject({
      id: 2602,
    })
  })

  it('restores the index entry when object deletion fails after index rewrite', async () => {
    const options = buildRemoteSafeOptions()
    const report = buildReport({
      id: 2401,
      aiInsight: 'delete target with remote failure',
    })
    const deleteFailure = new Error('remote delete failed')

    await saveAnalysisHistoryReport(report, options)
    options.gcsDeleteManyImpl.mockRejectedValueOnce(deleteFailure)

    await expect(
      deleteAnalysisHistoryReportsByDate(report.date, null, options)
    ).rejects.toMatchObject({
      code: 'DELETE_FAILED',
      cause: deleteFailure,
    })

    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2401])
    expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
      id: 2401,
    })
    expect((await readRecentAnalysisHistory(options)).map((item) => item.id)).toEqual([2401])
  })

  it('keeps primary gcs delete errors fatal when vercel shadow delete succeeds', async () => {
    const previousBucket = process.env.GCS_BUCKET_PRIVATE
    process.env.GCS_BUCKET_PRIVATE = 'analysis-history-test'
    try {
      const options = {
        ...buildRemoteSafeOptions(),
        storagePolicyOverride: {
          primary: 'gcs',
          shadowRead: false,
          shadowWrite: true,
        },
      }
      const report = buildReport({
        id: 2402,
        aiInsight: 'gcs primary delete failure',
      })
      const gcsDeleteFailure = new Error('GCS bucket is required for analysis history')

      await saveAnalysisHistoryReport(report, options)
      options.gcsDeleteManyImpl.mockRejectedValueOnce(gcsDeleteFailure)

      await expect(
        deleteAnalysisHistoryReportsByDate(report.date, null, options)
      ).rejects.toMatchObject({
        code: 'DELETE_FAILED',
        cause: gcsDeleteFailure,
      })

      expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2402])
      expect(await readAnalysisHistoryRecord(report.date, report.id, options)).toMatchObject({
        id: 2402,
      })
    } finally {
      if (previousBucket === undefined) {
        delete process.env.GCS_BUCKET_PRIVATE
      } else {
        process.env.GCS_BUCKET_PRIVATE = previousBucket
      }
    }
  })

  it('restores all same-date reports when a later object deletion fails', async () => {
    const options = buildRemoteSafeOptions()
    const firstReport = buildReport({
      id: 2411,
      analysisStage: 't0-preliminary',
      aiInsight: 'first delete target',
    })
    const secondReport = buildReport({
      id: 2412,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'second delete target',
    })
    const deleteFailure = new Error('second delete failed')

    await saveAnalysisHistoryReport(firstReport, options)
    await saveAnalysisHistoryReport(secondReport, options)
    options.gcsDeleteManyImpl.mockReset()
    options.gcsDeleteManyImpl
      .mockResolvedValueOnce({ deletedKeys: [getAnalysisHistoryKey(secondReport)], failedKeys: [] })
      .mockRejectedValueOnce(deleteFailure)
      .mockImplementation(async (_bucket, keys) => ({ deletedKeys: keys, failedKeys: [] }))

    await expect(
      deleteAnalysisHistoryReportsByDate(firstReport.date, null, options)
    ).rejects.toMatchObject({
      code: 'DELETE_FAILED',
      cause: deleteFailure,
    })

    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).toEqual([2412, 2411])
    expect(
      await readAnalysisHistoryRecord(firstReport.date, firstReport.id, options)
    ).toMatchObject({
      id: 2411,
    })
    expect(
      await readAnalysisHistoryRecord(secondReport.date, secondReport.id, options)
    ).toMatchObject({
      id: 2412,
    })
  })

  it('reports lost keys when rollback cannot restore a confirmed deleted object', async () => {
    const options = buildRemoteSafeOptions()
    const confirmedDeletedReport = buildReport({
      id: 2422,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'delete succeeds before rollback loss',
    })
    const failedDeleteReport = buildReport({
      id: 2421,
      analysisStage: 't0-preliminary',
      aiInsight: 'delete fails after prior success',
    })
    const deleteFailure = new Error('later delete failed')
    const rollbackFailure = new Error('rollback object write failed')

    await saveAnalysisHistoryReport(failedDeleteReport, options)
    await saveAnalysisHistoryReport(confirmedDeletedReport, options)
    options.gcsWriteImpl.mockClear()
    options.gcsDeleteManyImpl.mockReset()
    options.gcsDeleteManyImpl
      .mockResolvedValueOnce({
        deletedKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
        failedKeys: [],
      })
      .mockRejectedValueOnce(deleteFailure)
      .mockImplementation(async (_bucket, keys) => ({ deletedKeys: keys, failedKeys: [] }))
    options.gcsWriteImpl.mockRejectedValueOnce(rollbackFailure)

    let thrown
    try {
      await deleteAnalysisHistoryReportsByDate(confirmedDeletedReport.date, null, options)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      code: 'DELETE_ROLLBACK_PARTIAL_LOSS',
      failedDeleteKeys: [getAnalysisHistoryKey(failedDeleteReport)],
      confirmedDeletedKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      lostKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      rollbackReportKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
    })
    expect(thrown?.cause).toMatchObject({
      code: 'REMOTE_WRITE_FAILED',
      cause: rollbackFailure,
    })
    expect(thrown?.deleteErrors).toHaveLength(1)
    expect(thrown?.rollbackErrors).toHaveLength(1)
    expect(thrown?.rollbackFailures).toEqual([
      {
        key: getAnalysisHistoryKey(confirmedDeletedReport),
        error: expect.objectContaining({
          code: 'REMOTE_WRITE_FAILED',
          cause: rollbackFailure,
        }),
      },
    ])
  })

  it('fails loudly and removes the restored object when rollback restores object but not index', async () => {
    const options = buildRemoteSafeOptions()
    const confirmedDeletedReport = buildReport({
      id: 2432,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'delete succeeds before index restore failure',
    })
    const failedDeleteReport = buildReport({
      id: 2431,
      analysisStage: 't0-preliminary',
      aiInsight: 'delete fails and triggers rollback',
    })
    const deleteFailure = new Error('later delete failed')
    const indexRestoreFailure = new Error('restore index failed')

    await saveAnalysisHistoryReport(failedDeleteReport, options)
    await saveAnalysisHistoryReport(confirmedDeletedReport, options)
    const deleteManyImpl = options.gcsDeleteManyImpl.getMockImplementation()
    let deleteCalls = 0
    options.gcsDeleteManyImpl.mockImplementation(async (...args) => {
      deleteCalls += 1
      if (deleteCalls === 2) throw deleteFailure
      return deleteManyImpl(...args)
    })

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let writeIfVersionCalls = 0
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockImplementation(async (...args) => {
      writeIfVersionCalls += 1
      if (writeIfVersionCalls === 2) throw indexRestoreFailure
      return writeIfVersionImpl(...args)
    })

    let thrown
    try {
      await deleteAnalysisHistoryReportsByDate(confirmedDeletedReport.date, null, options)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      code: 'DELETE_ROLLBACK_PARTIAL_LOSS',
      failedDeleteKeys: [getAnalysisHistoryKey(failedDeleteReport)],
      confirmedDeletedKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      lostKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      rollbackReportKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
    })
    expect(thrown?.cause).toMatchObject({
      code: 'RESTORE_INDEX_FAILED_AFTER_OBJECT_RESTORE',
      cause: indexRestoreFailure,
      restoredKey: getAnalysisHistoryKey(confirmedDeletedReport),
      objectRollbackResult: expect.objectContaining({
        key: getAnalysisHistoryKey(confirmedDeletedReport),
      }),
    })
    expect(
      await readAnalysisHistoryRecord(
        confirmedDeletedReport.date,
        confirmedDeletedReport.id,
        options
      )
    ).toBeNull()
  })

  it('escalates an orphan when index restore and restored-object cleanup both fail', async () => {
    const options = buildRemoteSafeOptions()
    const confirmedDeletedReport = buildReport({
      id: 2434,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'delete succeeds before orphan rollback failure',
    })
    const failedDeleteReport = buildReport({
      id: 2433,
      analysisStage: 't0-preliminary',
      aiInsight: 'delete fails and triggers orphan rollback',
    })
    const deleteFailure = new Error('later delete failed')
    const indexRestoreFailure = new Error('restore index failed')
    const rollbackDeleteFailure = new Error('delete restored object failed')

    await saveAnalysisHistoryReport(failedDeleteReport, options)
    await saveAnalysisHistoryReport(confirmedDeletedReport, options)
    const deleteManyImpl = options.gcsDeleteManyImpl.getMockImplementation()
    let deleteCalls = 0
    options.gcsDeleteManyImpl.mockImplementation(async (...args) => {
      deleteCalls += 1
      if (deleteCalls === 2) throw deleteFailure
      if (deleteCalls === 3) throw rollbackDeleteFailure
      return deleteManyImpl(...args)
    })

    const writeIfVersionImpl = analysisHistoryStore.writeIfVersion.bind(analysisHistoryStore)
    let writeIfVersionCalls = 0
    vi.spyOn(analysisHistoryStore, 'writeIfVersion').mockImplementation(async (...args) => {
      writeIfVersionCalls += 1
      if (writeIfVersionCalls === 2) throw indexRestoreFailure
      return writeIfVersionImpl(...args)
    })

    let thrown
    try {
      await deleteAnalysisHistoryReportsByDate(confirmedDeletedReport.date, null, options)
    } catch (error) {
      thrown = error
    }

    expect(thrown).toMatchObject({
      code: 'DELETE_ROLLBACK_PARTIAL_LOSS',
      failedDeleteKeys: [getAnalysisHistoryKey(failedDeleteReport)],
      confirmedDeletedKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      lostKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
      rollbackReportKeys: [getAnalysisHistoryKey(confirmedDeletedReport)],
    })
    expect(thrown?.cause).toMatchObject({
      code: 'DELETE_ROLLBACK_ORPHAN_CREATED',
      restoredKey: getAnalysisHistoryKey(confirmedDeletedReport),
      objectWriteResult: expect.objectContaining({
        key: getAnalysisHistoryKey(confirmedDeletedReport),
      }),
      objectRollbackError: expect.objectContaining({
        code: 'DELETE_FAILED',
        cause: rollbackDeleteFailure,
      }),
    })
    expect(thrown?.cause?.cause).toBe(indexRestoreFailure)
    expect(thrown?.cause?.indexRestoreError).toBe(indexRestoreFailure)
    expect(
      await readAnalysisHistoryRecord(
        confirmedDeletedReport.date,
        confirmedDeletedReport.id,
        options
      )
    ).toMatchObject({
      id: 2434,
    })
    expect((await readAnalysisHistoryIndex(options)).map((item) => item.id)).not.toContain(2434)
  })

  it('normalizes by record id so same-date t0 and t1 survive exact-id dedupe', () => {
    const t0 = buildReport({
      id: 1001,
      analysisStage: 't0-preliminary',
      aiInsight: 'preliminary',
    })
    const t1 = buildReport({
      id: 1002,
      time: '21:30',
      analysisStage: 't1-confirmed',
      aiInsight: 'confirmed fresh',
    })
    const duplicateT1 = {
      ...t1,
      aiInsight: 'confirmed stale duplicate',
    }

    const normalized = normalizeHistoryReports([t1, duplicateT1, t0])

    expect(normalized).toEqual([t1, t0])
  })

  it('produces unique keys when id, generatedAt, and time are missing', () => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.2)
    const a = {
      date: '2026-06-05',
      analysisStage: 't0-preliminary',
      analysisVersion: 1,
    }
    const b = {
      date: '2026-06-05',
      analysisStage: 't0-preliminary',
      analysisVersion: 1,
    }

    const normalized = normalizeHistoryReports([a, b])

    expect(normalized).toHaveLength(2)
    expect(normalized).toContain(a)
    expect(normalized).toContain(b)
    expect(Math.random).toHaveBeenCalledTimes(2)
  })
})

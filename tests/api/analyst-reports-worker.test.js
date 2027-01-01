import { beforeEach, describe, expect, it, vi } from 'vitest'

const runAnalystReportsPipeline = vi.fn()
const writeAnalystReportsSnapshot = vi.fn()
const writeTargetPriceSnapshot = vi.fn()

// Keep the real resolveStockInput + buildTargetPriceSnapshot; stub only the pipeline and the store writes. The
// out-of-order write guard now lives at the store boundary (writeTargetPriceSnapshot / writeAnalystReportsSnapshot
// via writeSnapshotIfNotStale), so it is unit-tested there — the worker just calls the guarded write.
vi.mock('../../api/analyst-reports.js', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, runAnalystReportsPipeline, writeAnalystReportsSnapshot }
})
vi.mock('../../api/_lib/target-prices-store.js', () => ({ writeTargetPriceSnapshot }))

const { createAnalystReportsWorker } =
  await import('../../agent-bridge-standalone/workers/analyst-reports-worker.mjs')

const silentLogger = { info() {}, error() {} }
const healthyRssSourceHealth = {
  status: 'fetched',
  sources: [{ url: 'mock://rss', outcome: 'empty', itemCount: 0 }],
  failed: [],
}

describe('analyst-reports-worker: target-prices materialization on completion', () => {
  beforeEach(() => {
    // resetAllMocks (not clearAllMocks) so a per-test mockResolvedValue — e.g. the A5 skipped-publish case — does
    // not leak its return value into a later test that relies on the default (undefined → publish accepted).
    vi.resetAllMocks()
  })

  it('materializes the target-prices snapshot when the job completes (convergence guarantee)', async () => {
    runAnalystReportsPipeline.mockResolvedValue({
      items: [
        {
          firm: '元大投顧',
          target: 1300,
          targetType: 'price-target',
          publishedAt: '2026-04-15',
          url: 'https://example.test/report',
          tags: ['gemini-merged'],
        },
      ],
      targetPriceSource: 'gemini',
      targetPriceCount: 1,
      fetchedAt: '2026-04-15T00:00:00.000Z',
    })
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('completed')
    expect(writeAnalystReportsSnapshot).toHaveBeenCalledWith('2330', expect.any(Object))
    // The whole point: the worker ALSO wrote target-prices for this stock, so a caller whose poll timed out into
    // a 503 still converges — no re-run of the pipeline needed.
    expect(writeTargetPriceSnapshot).toHaveBeenCalledTimes(1)
    const [code, snapshot] = writeTargetPriceSnapshot.mock.calls[0]
    expect(code).toBe('2330')
    expect(snapshot.type).toBe('股票') // instrument type forwarded via job.input
    expect(snapshot.targets.reports).toEqual([
      {
        firm: '元大投顧',
        target: 1300,
        date: null,
        sourceUrl: 'https://example.test/report',
        provenance: { evidenceKind: 'unknown', ingestionChannel: 'gemini' },
      },
    ])
    expect(snapshot.targets.source).toBe('gemini')
  })

  it('A5: does NOT materialize target-prices when the analyst publish was SKIPPED (stale generation)', async () => {
    runAnalystReportsPipeline.mockResolvedValue({
      items: [],
      targetPriceSource: 'rss',
      fetchedAt: '2026-04-15T00:00:00.000Z',
      rssSourceHealth: healthyRssSourceHealth,
    })
    // The store guard skipped the analyst write: a newer refresh already published a fresher generation, so THIS
    // result was not accepted as the authority.
    writeAnalystReportsSnapshot.mockResolvedValue({ skipped: true, reason: 'stale-generation' })
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('completed')
    expect(writeAnalystReportsSnapshot).toHaveBeenCalledTimes(1)
    // Must NOT write target from a non-accepted result — that would drift target off the analyst authority
    // (analyst=T10 while target=T9), the A5 cross-keyspace bug.
    expect(writeTargetPriceSnapshot).not.toHaveBeenCalled()
  })

  it('A7: a pipeline that exceeds the hard deadline FAILS the job and publishes nothing', async () => {
    runAnalystReportsPipeline.mockImplementation(() => new Promise(() => {})) // never resolves
    const worker = createAnalystReportsWorker({ logger: silentLogger, jobDeadlineMs: 10 })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('failed')
    expect(job.error).toMatch(/deadline/i)
    // An expired run must reach neither publish — no half-written snapshot after the caller has given up.
    expect(writeAnalystReportsSnapshot).not.toHaveBeenCalled()
    expect(writeTargetPriceSnapshot).not.toHaveBeenCalled()
  })

  it('A7: a job that finishes within the deadline is unaffected and still publishes', async () => {
    runAnalystReportsPipeline.mockResolvedValue({
      items: [],
      targetPriceSource: 'rss',
      rssSourceHealth: healthyRssSourceHealth,
    })
    const worker = createAnalystReportsWorker({ logger: silentLogger, jobDeadlineMs: 60_000 })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('completed')
    expect(writeAnalystReportsSnapshot).toHaveBeenCalledTimes(1)
    expect(writeTargetPriceSnapshot).toHaveBeenCalledTimes(1)
  })

  it('A7: a deadline-failed job FREES the single-flight slot — a new same-code submit starts a fresh job', async () => {
    const worker = createAnalystReportsWorker({ logger: silentLogger, jobDeadlineMs: 10 })
    // First job: never-resolving pipeline → deadline fires → job fails.
    runAnalystReportsPipeline.mockImplementationOnce(() => new Promise(() => {}))
    const failed = await worker.submit(
      { code: '2330', name: '台積電', type: '股票' },
      { wait: true }
    )
    expect(failed.status).toBe('failed')

    // Second submit for the SAME code must NOT join the dead job (which would poison the code forever) — it
    // starts a fresh job that completes.
    runAnalystReportsPipeline.mockResolvedValueOnce({
      items: [],
      targetPriceSource: 'rss',
      rssSourceHealth: healthyRssSourceHealth,
    })
    const fresh = await worker.submit(
      { code: '2330', name: '台積電', type: '股票' },
      { wait: true }
    )
    expect(fresh.status).toBe('completed')
    expect(fresh.jobId).not.toBe(failed.jobId)
  })

  it('best-effort: a target-prices write failure does NOT fail the job (analyst-reports already written)', async () => {
    runAnalystReportsPipeline.mockResolvedValue({
      items: [],
      targetPriceSource: 'rss',
      rssSourceHealth: healthyRssSourceHealth,
    })
    writeTargetPriceSnapshot.mockRejectedValueOnce(new Error('blob unavailable'))
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('completed')
    expect(writeAnalystReportsSnapshot).toHaveBeenCalledTimes(1)
  })

  it('does not materialize target-prices when the pipeline itself fails', async () => {
    runAnalystReportsPipeline.mockRejectedValue(new Error('pipeline blew up'))
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const job = await worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: true })

    expect(job.status).toBe('failed')
    expect(writeTargetPriceSnapshot).not.toHaveBeenCalled()
  })

  it('single-flight: a concurrent submit for the same code JOINS the in-flight job (pipeline runs once)', async () => {
    let resolvePipeline
    runAnalystReportsPipeline.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePipeline = resolve
        })
    )
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    // Two overlapping refreshes for the SAME code. The second must join the first, not start a duplicate job.
    const [jobA, jobB] = await Promise.all([
      worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: false }),
      worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: false }),
    ])

    expect(jobA.jobId).toBe(jobB.jobId) // same job — no duplicate pipeline / double provider cost
    expect(runAnalystReportsPipeline).toHaveBeenCalledTimes(1)

    resolvePipeline({ items: [], rssSourceHealth: healthyRssSourceHealth })
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  it('single-flight: a DIFFERENT code starts its own job (only same-code refreshes are deduped)', async () => {
    runAnalystReportsPipeline.mockImplementation(() => new Promise(() => {})) // never resolves; stays running
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const [a, b] = await Promise.all([
      worker.submit({ code: '2330', name: '台積電', type: '股票' }, { wait: false }),
      worker.submit({ code: '2454', name: '聯發科', type: '股票' }, { wait: false }),
    ])

    expect(a.jobId).not.toBe(b.jobId)
    expect(runAnalystReportsPipeline).toHaveBeenCalledTimes(2)
  })

  it('single-flight: once a job COMPLETES, a new same-code submit starts a fresh job (only in-flight is joined)', async () => {
    runAnalystReportsPipeline.mockResolvedValue({
      items: [],
      rssSourceHealth: healthyRssSourceHealth,
    })
    const worker = createAnalystReportsWorker({ logger: silentLogger })

    const first = await worker.submit(
      { code: '2330', name: '台積電', type: '股票' },
      { wait: true }
    )
    const second = await worker.submit(
      { code: '2330', name: '台積電', type: '股票' },
      { wait: true }
    )

    expect(first.jobId).not.toBe(second.jobId) // the first already finished, so the second is a real new refresh
    expect(runAnalystReportsPipeline).toHaveBeenCalledTimes(2)
  })
})

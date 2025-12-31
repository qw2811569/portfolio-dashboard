import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  list,
  put,
  get,
  head,
  del,
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
  loadActivePortfolioIds,
} = vi.hoisted(() => ({
  list: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  del: vi.fn(),
  readRecentAnalysisHistory: vi.fn(),
  saveAnalysisHistoryReport: vi.fn(),
  loadActivePortfolioIds: vi.fn(),
}))

vi.mock('../../../api/_lib/vercel-blob-store.js', () => ({
  blobList: list,
  blobPut: put,
  blobGet: get,
  blobHead: head,
  blobDel: del,
}))

vi.mock('../../../api/_lib/analysis-history.js', () => ({
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
}))

vi.mock('../../../api/cron/snapshot-portfolios.js', () => ({
  loadActivePortfolioIds,
}))

const AFTER_CUTOFF = new Date('2026-05-11T13:45:00.000Z')
const BEFORE_NEXT_CUTOFF = new Date('2026-05-11T17:10:00.000Z')
const TEST_CRON_SECRET = 'test-cron-secret'
const nativeFetch = global.fetch

function createT0Report(overrides = {}) {
  return {
    id: 101,
    date: '2026/05/11',
    time: '18:03',
    totalTodayPnl: 1200,
    changes: [{ code: '2330', name: '台積電', type: '股票', price: 950 }],
    aiInsight: '既有 AI 分析內容，不應被 cron 重跑或改寫。',
    analysisStage: 't0-preliminary',
    analysisStageLabel: '收盤快版',
    analysisVersion: 1,
    finmindConfirmation: {
      expectedMarketDate: '2026-05-11',
      status: 'preliminary',
      applicableDatasets: 4,
      confirmedDatasets: 0,
      pendingCodes: ['2330'],
    },
    ...overrides,
  }
}

function createDossier(date, finmindOverrides = {}) {
  return {
    code: '2330',
    name: '台積電',
    type: '股票',
    position: { type: '股票' },
    finmind: {
      institutional: [{ date, foreign: 120 }],
      valuation: [{ date, per: 18.2 }],
      margin: [{ date, marginBalance: 1200 }],
      shareholding: [{ date, foreignShareRatio: 61.5 }],
      datasets: {},
      ...finmindOverrides,
    },
  }
}

function createLogger() {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader: vi.fn(function setHeader(key, value) {
      this.headers[key] = value
    }),
    status: vi.fn(function status(code) {
      this.statusCode = code
      return this
    }),
    json: vi.fn(function json(payload) {
      this.payload = payload
      return this
    }),
    end: vi.fn(function end() {
      return this
    }),
  }
}

function createCronRequest(query = {}) {
  return {
    method: 'GET',
    headers: { authorization: `Bearer ${TEST_CRON_SECRET}` },
    query,
  }
}

describe('api/cron/confirm-daily-report', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = TEST_CRON_SECRET
  })

  afterEach(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.CRON_SECRET
    delete process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE
    delete process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS
    delete process.env.STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS
    global.fetch = nativeFetch
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('handler rejects with 401 when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET
    const { default: handler } = await import('../../../api/cron/confirm-daily-report.js')
    const res = createMockResponse()

    await handler({ method: 'GET', headers: {}, query: {} }, res)

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(loadActivePortfolioIds).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('handler rejects with 401 when the configured secret receives a wrong Bearer token', async () => {
    const { default: handler } = await import('../../../api/cron/confirm-daily-report.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer wrong-secret' },
        query: {},
      },
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(loadActivePortfolioIds).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it('upgrades a same-day t0 report when all applicable datasets are confirmed', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report()
    const writeDailyReport = vi.fn()

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 1,
      stillT0: 0,
      failed: 0,
    })
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
    const upgraded = writeDailyReport.mock.calls[0][1]
    expect(upgraded).toMatchObject({
      id: 101,
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 1,
      aiInsight: report.aiInsight,
      changes: report.changes,
      finmindConfirmation: expect.objectContaining({
        status: 'confirmed',
        expectedMarketDate: '2026-05-11',
        confirmedDatasets: 4,
        applicableDatasets: 4,
        pendingCodes: [],
      }),
    })
  })

  it('skips a failed diagnostic t0 report instead of marking it confirmed', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report({
      analysisStatus: 'failed',
      _diagnosticOnly: true,
      aiInsight: '',
      aiError: { message: 'analysis failed' },
    })
    const writeDailyReport = vi.fn()
    const fetchDossierData = vi.fn(async () => createDossier('2026-05-11'))

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData,
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 0,
      stillT0: 0,
      skipped: 1,
      failed: 0,
      results: [
        expect.objectContaining({
          status: 'skipped',
          reason: 'diagnostic_report',
          reportId: 101,
        }),
      ],
    })
    expect(report.analysisStage).toBe('t0-preliminary')
    expect(fetchDossierData).not.toHaveBeenCalled()
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('skips a failed t0 report without explicit diagnostic flags', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report({ analysisStatus: 'failed' })
    const writeDailyReport = vi.fn()

    expect(report).not.toHaveProperty('_diagnosticOnly')
    expect(report).not.toHaveProperty('historyVisibility')

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary.results[0]).toMatchObject({
      status: 'skipped',
      reason: 'diagnostic_report',
      reportId: 101,
    })
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('skips a t0 report marked _diagnosticOnly without an analysis status', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report({ _diagnosticOnly: true })
    const writeDailyReport = vi.fn()

    expect(report).not.toHaveProperty('analysisStatus')

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary.results[0]).toMatchObject({
      status: 'skipped',
      reason: 'diagnostic_report',
      reportId: 101,
    })
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('does not block a clean succeeded t0 report as diagnostic', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report({ analysisStatus: 'succeeded' })
    const writeDailyReport = vi.fn()

    expect(report).not.toHaveProperty('_diagnosticOnly')
    expect(report).not.toHaveProperty('historyVisibility')

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary.results[0]).toMatchObject({
      status: 'upgraded',
      reportId: 101,
    })
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
  })

  it('skips a failed FinMind-confirmed t0 report despite the diagnostic carve-out', async () => {
    const [{ confirmDailyReports }, { isDiagnosticDailyReport }] = await Promise.all([
      import('../../../api/cron/confirm-daily-report.js'),
      import('../../../src/lib/dailyReportContract.js'),
    ])
    const report = createT0Report({
      finmindConfirmation: {
        status: 'confirmed',
        coreConfirmed: true,
      },
      stockBreakdownRows: [{ code: '2330', name: '台積電', signal: '順風' }],
      _diagnosticOnly: true,
      analysisStatus: 'failed',
    })
    const writeDailyReport = vi.fn()

    expect(isDiagnosticDailyReport(report)).toBe(false)

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary.results[0]).toMatchObject({
      status: 'skipped',
      reason: 'diagnostic_report',
      reportId: 101,
    })
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('upgrades when required daily datasets are confirmed even if shareholding is missing', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report()
    const writeDailyReport = vi.fn()

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11', { shareholding: [] })),
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 1,
      stillT0: 0,
      failed: 0,
    })
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
    const upgraded = writeDailyReport.mock.calls[0][1]
    expect(upgraded).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      finmindConfirmation: expect.objectContaining({
        status: 'confirmed',
        coreConfirmed: true,
        fullConfirmed: false,
        confirmedDatasets: 3,
        applicableDatasets: 4,
        requiredConfirmedDatasets: 3,
        requiredApplicableDatasets: 3,
        pendingCodes: ['2330'],
        shareholdingPendingCodes: ['2330'],
      }),
    })
  })

  it('keeps a same-day t0 report when a required margin dataset is missing', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const writeDailyReport = vi.fn()

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11', { margin: [] })),
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 0,
      stillT0: 1,
      failed: 0,
      results: [
        expect.objectContaining({
          status: 'still_t0',
          reason: 'datasets_not_ready',
          confirmation: expect.objectContaining({
            status: 'preliminary',
            coreConfirmed: false,
            pendingCodes: ['2330'],
          }),
        }),
      ],
    })
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('uses the prior Taipei market date for missed-timer catch-up before the next cutoff', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report()
    const writeDailyReport = vi.fn()
    const loadDailyReport = vi.fn(async () => ({ report }))

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: BEFORE_NEXT_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport,
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(loadDailyReport).toHaveBeenCalledWith(
      'me',
      expect.objectContaining({
        todayMarketDate: '2026-05-11',
        dateSlash: '2026/05/11',
      })
    )
    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 1,
      stillT0: 0,
      failed: 0,
    })
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
    expect(writeDailyReport.mock.calls[0][1]).toMatchObject({
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
    })
  })

  it('treats existing coverage totalDatasets as applicable datasets for cron compatibility', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const report = createT0Report({
      finmindConfirmation: {
        status: 'preliminary',
        expectedMarketDate: '2026-05-11',
        confirmedDatasets: 2,
        pendingCodes: ['2330'],
        coverage: [
          {
            code: '2330',
            confirmedCount: 2,
            totalDatasets: 4,
            fullyConfirmed: false,
          },
        ],
      },
    })
    const writeDailyReport = vi.fn()

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 1,
      stillT0: 0,
      failed: 0,
    })
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
  })

  it('keeps a same-day t0 report when confirmation datasets are stale', async () => {
    const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
    const writeDailyReport = vi.fn()

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
      writeDailyReport,
      fetchDossierData: vi.fn(async () => createDossier('2026-05-10')),
      logger: createLogger(),
    })

    expect(summary).toMatchObject({
      processed: 1,
      upgraded: 0,
      stillT0: 1,
      failed: 0,
    })
    expect(summary.results[0]).toMatchObject({
      status: 'still_t0',
      reason: 'datasets_not_ready',
      confirmation: expect.objectContaining({
        status: 'preliminary',
        pendingCodes: ['2330'],
      }),
    })
    expect(writeDailyReport).not.toHaveBeenCalled()
  })

  it('probes FinMind confirmation through the data route and never calls the AI endpoint', async () => {
    const { confirmDailyReports, fetchDailyConfirmationDossier } =
      await import('../../../api/cron/confirm-daily-report.js')
    const writeDailyReport = vi.fn()
    const fetchImpl = vi.fn(async (url) => {
      expect(String(url)).toContain('/api/finmind')
      expect(String(url)).toContain('cache_ok=1')
      expect(String(url)).not.toContain('/api/analyze')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ date: '2026-05-11' }],
        }),
      }
    })

    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      origin: 'http://jcv-dev.local',
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
      writeDailyReport,
      fetchDossierData: (code, options) =>
        fetchDailyConfirmationDossier(code, {
          ...options,
          origin: 'http://jcv-dev.local',
          fetchImpl,
        }),
      logger: createLogger(),
    })

    expect(summary.upgraded).toBe(1)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(fetchImpl.mock.calls.every(([url]) => !String(url).includes('/api/analyze'))).toBe(true)
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
  })

  it('fetches monthly availability with a range window instead of same-day confirmation', async () => {
    const { fetchMonthlyAvailabilityDossier } =
      await import('../../../api/cron/confirm-daily-report.js')
    const fetchImpl = vi.fn(async (url) => {
      const dataset = new URL(String(url)).searchParams.get('dataset')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          source: 'cache',
          data:
            dataset === 'revenue'
              ? [{ date: '2026-05-01', revenuePeriod: '2026-05', revenueYoY: 12 }]
              : [{ date: '2026-03-31', totalAssets: 100 }],
        }),
      }
    })

    const dossier = await fetchMonthlyAvailabilityDossier('2330', {
      origin: 'http://jcv-dev.local',
      fetchImpl,
      marketDate: '2026-06-05',
    })

    expect(fetchImpl).toHaveBeenCalledTimes(4)
    const urls = fetchImpl.mock.calls.map(([url]) => new URL(String(url)))
    const byDataset = Object.fromEntries(urls.map((url) => [url.searchParams.get('dataset'), url]))
    expect(byDataset.revenue.searchParams.get('start_date')).toBe('2025-05-05')
    expect(byDataset.revenue.searchParams.get('end_date')).toBe('2026-06-05')
    expect(byDataset.financials.searchParams.get('start_date')).toBe('2025-06-05')
    expect(byDataset.financials.searchParams.get('end_date')).toBe('2026-06-05')
    expect(byDataset.balanceSheet.searchParams.get('start_date')).toBe('2025-06-05')
    expect(byDataset.balanceSheet.searchParams.get('end_date')).toBe('2026-06-05')
    expect(byDataset.cashFlow.searchParams.get('start_date')).toBe('2025-06-05')
    expect(byDataset.cashFlow.searchParams.get('end_date')).toBe('2026-06-05')
    expect(dossier.finmind.revenue).toHaveLength(1)
    expect(dossier.finmind.datasets.revenue).toMatchObject({
      cadence: 'monthly',
      latestDate: '2026-05-01',
    })
    expect(dossier.finmind.datasets.financials).toMatchObject({ cadence: 'quarterly' })
    expect(dossier.finmind.datasets.balanceSheet).toMatchObject({ cadence: 'quarterly' })
    expect(dossier.finmind.datasets.cashFlow).toMatchObject({ cadence: 'quarterly' })
  })

  it('handler writes the confirm-daily-report last-success marker after successful confirmation', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'vercel'
    process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS = 'false'
    process.env.STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS = 'false'
    vi.useFakeTimers()
    vi.setSystemTime(AFTER_CUTOFF)

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = createT0Report()

    loadActivePortfolioIds.mockResolvedValue(['me'])
    readRecentAnalysisHistory.mockResolvedValue([report])
    saveAnalysisHistoryReport.mockResolvedValue(undefined)
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'confirm-daily-report',
          lastSuccessAt: '2026-05-10T13:45:00.000Z',
        })
      ).body,
    })
    put.mockResolvedValue({ url: 'https://blob.test/last-success-confirm-daily-report.json' })
    global.fetch = vi.fn(async (url) => {
      expect(String(url)).toContain('/api/finmind')
      expect(String(url)).not.toContain('/api/analyze')
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: [{ date: '2026-05-11' }],
        }),
      }
    })

    const { default: handler } = await import('../../../api/cron/confirm-daily-report.js')
    const req = createCronRequest({ portfolioIds: 'me' })
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      ok: true,
      processed: 1,
      upgraded: 1,
      failed: 0,
    })
    expect(get).toHaveBeenCalledWith('last-success-confirm-daily-report.json', {
      token: 'blob-token',
      access: 'private',
      useCache: false,
    })
    expect(put).toHaveBeenCalledWith(
      'last-success-confirm-daily-report.json',
      expect.any(String),
      expect.objectContaining({
        token: 'blob-token',
        addRandomSuffix: false,
        allowOverwrite: true,
        access: 'private',
        contentType: 'application/json',
      })
    )
    expect(JSON.parse(put.mock.calls.at(-1)[1])).toMatchObject({
      job: 'confirm-daily-report',
      lastAttemptStatus: 'success',
    })
    expect(infoSpy).toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  // RC2 normal-return wiring: the pure predicate + fetchOutage propagation are unit-tested, but this drives the
  // DEFAULT handler end-to-end (loadActivePortfolioIds → confirmDailyReports → resolveConfirmCronOutcome →
  // markCronOutcome) so a wiring regression (forgetting to call the marker, or overwriting the outcome) is
  // caught. Every FinMind dataset fetch 500s → all-required-blocked still_t0 → the handler must write a FAILED
  // marker even though it returns HTTP 200 (confirm's own contract). Fail-on-old: the old handler markCronSuccess.
  it('handler writes a FAILED marker when every FinMind dataset fetch fails (total outage)', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'vercel'
    process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS = 'false'
    process.env.STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS = 'false'
    vi.useFakeTimers()
    vi.setSystemTime(AFTER_CUTOFF)

    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    loadActivePortfolioIds.mockResolvedValue(['me'])
    readRecentAnalysisHistory.mockResolvedValue([createT0Report()])
    saveAnalysisHistoryReport.mockResolvedValue(undefined)
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({ job: 'confirm-daily-report', lastSuccessAt: '2026-05-10T13:45:00.000Z' })
      ).body,
    })
    put.mockResolvedValue({ url: 'https://blob.test/last-success-confirm-daily-report.json' })
    // Every /api/finmind dataset fetch 500s → every required dataset errors → fetchOutage → blocked still_t0.
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes('/api/finmind')) {
        return { ok: false, status: 500, json: async () => ({ error: 'upstream 500' }) }
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) }
    })

    const { default: handler } = await import('../../../api/cron/confirm-daily-report.js')
    const res = createMockResponse()
    await handler(createCronRequest({ portfolioIds: 'me' }), res)

    // RC2 parity: a total outage returns HTTP 500 so systemd curl -f surfaces it immediately, AND the
    // freshness marker records the failure.
    expect(res.statusCode).toBe(500)
    const markerCall = put.mock.calls.find(
      (call) => call[0] === 'last-success-confirm-daily-report.json'
    )
    expect(markerCall).toBeTruthy()
    expect(JSON.parse(markerCall[1])).toMatchObject({
      job: 'confirm-daily-report',
      lastAttemptStatus: 'failed',
    })
  })

  it('handler writes a FAILED last-success marker when confirmDailyReports throws (RC2 catch path)', async () => {
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
    process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'vercel'
    process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS = 'false'
    process.env.STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS = 'false'
    vi.useFakeTimers()
    vi.setSystemTime(AFTER_CUTOFF)

    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Earliest-throwable dependency: loadActivePortfolioIds is awaited at the very top of
    // confirmDailyReports (before any per-portfolio try/catch), so a rejection propagates straight out to
    // the handler catch — exercising the RC2 exception → markCronOutcome({produced:false}) path.
    loadActivePortfolioIds.mockRejectedValue(new Error('portfolio directory unavailable'))
    // Prior GREEN marker exists; the failure write must PRESERVE lastSuccessAt while flipping status.
    get.mockResolvedValue({
      stream: new Response(
        JSON.stringify({
          job: 'confirm-daily-report',
          lastSuccessAt: '2026-05-10T13:45:00.000Z',
        })
      ).body,
    })
    put.mockResolvedValue({ url: 'https://blob.test/last-success-confirm-daily-report.json' })

    const { default: handler } = await import('../../../api/cron/confirm-daily-report.js')
    const req = createCronRequest({ portfolioIds: 'me' })
    const res = createMockResponse()

    await handler(req, res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toMatchObject({ error: 'portfolio directory unavailable' })
    // Load-bearing: the OLD catch wrote NO marker at all, so this put would never happen on old code.
    expect(put).toHaveBeenCalled()
    expect(put).toHaveBeenCalledWith(
      'last-success-confirm-daily-report.json',
      expect.any(String),
      expect.objectContaining({ token: 'blob-token', access: 'private' })
    )
    const failureMarker = JSON.parse(put.mock.calls.at(-1)[1])
    expect(failureMarker).toMatchObject({
      job: 'confirm-daily-report',
      lastAttemptStatus: 'failed',
      // markCronFailure preserves the prior green timestamp instead of advancing it.
      lastSuccessAt: '2026-05-10T13:45:00.000Z',
    })
    expect(errorSpy).toHaveBeenCalled()
  })

  // ── RC2: freshness-marker honesty ──────────────────────────────────────────────────────────────────
  // Pre-RC2 the handler called markCronSuccess unconditionally, so a run where every dossier fetch 429'd
  // (surfacing as still_t0, NOT summary.failed) stamped the marker green over a real FinMind outage.
  describe('RC2 resolveConfirmCronOutcome (freshness predicate)', () => {
    it('returns null (leave marker) when nothing was processed', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      expect(resolveConfirmCronOutcome({ processed: 0, failed: 0, results: [] })).toBeNull()
    })

    it('advances (produced:true) when at least one portfolio upgraded', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 0,
        results: [{ status: 'upgraded' }],
      })
      expect(outcome).toMatchObject({ produced: true, error: null })
    })

    it('marks FAILURE when EVERY portfolio is a still_t0 total fetch outage (fetchOutage:true)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 2,
        failed: 0,
        results: [
          { status: 'still_t0', reason: 'fetch_or_quota_pending', fetchOutage: true },
          { status: 'still_t0', reason: 'fetch_or_quota_pending', fetchOutage: true },
        ],
      })
      expect(outcome.produced).toBe(false)
      expect(outcome.error).toBeInstanceOf(Error)
    })

    it('marks FAILURE when every portfolio threw (status:failed)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 1,
        results: [{ status: 'failed', reason: 'exception' }],
      })
      expect(outcome.produced).toBe(false)
    })

    it('marks FAILURE on a still_t0/no_codes (broken report that can never confirm)', async () => {
      // applicableDatasets>0 but the T0 report carries zero codes → it can never confirm. Advancing the marker
      // would hide the stuck report forever, so no_codes is a hard failure (fail-closed).
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 0,
        results: [{ status: 'still_t0', reason: 'no_codes' }],
      })
      expect(outcome.produced).toBe(false)
    })

    it('advances on a still_t0/no_applicable_datasets (legit nothing-to-confirm, NOT a failure)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 0,
        results: [{ status: 'still_t0', reason: 'no_applicable_datasets', fetchOutage: false }],
      })
      expect(outcome.produced).toBe(true)
    })

    it('marks FAILURE when the only executable portfolio fetch-outages, even alongside a legit skip', async () => {
      // Skip-denominator hole: owner has a fetchOutage; a second portfolio is a legit skip. `hardFailures ===
      // processed` would be false (1 !== 2) and stamp green. Counting PROGRESS (zero here) marks it failed.
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 2,
        failed: 0,
        results: [
          { status: 'still_t0', reason: 'fetch_or_quota_pending', fetchOutage: true },
          { status: 'skipped', reason: 'not_today' },
        ],
      })
      expect(outcome.produced).toBe(false)
    })

    it('marks FAILURE on a malformed_confirmation_metadata report (codes but zero applicable datasets)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 0,
        results: [{ status: 'still_t0', reason: 'malformed_confirmation_metadata' }],
      })
      expect(outcome.produced).toBe(false)
    })

    it('propagates malformed_confirmation_metadata from confirmDailyReports when a report has codes but no datasets', async () => {
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const malformed = createT0Report({ finmindConfirmation: undefined }) // has changes/codes, no metadata
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: malformed })),
        writeDailyReport: vi.fn(),
        fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
        logger: createLogger(),
      })
      expect(summary.results[0]).toMatchObject({
        status: 'still_t0',
        reason: 'malformed_confirmation_metadata',
      })
    })

    it('does NOT false-alarm on a partial dataset error (chronically Sponsor-gated large-holder)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      // still_t0 where only SOME datasets errored (e.g. gated large-holder) → fetchOutage:false → not a
      // hard failure. This is the exact false-red the naive reason==='fetch_or_quota_pending' count caused.
      const outcome = resolveConfirmCronOutcome({
        processed: 1,
        failed: 0,
        results: [{ status: 'still_t0', reason: 'fetch_or_quota_pending', fetchOutage: false }],
      })
      expect(outcome.produced).toBe(true)
    })

    it('advances when the outage is only partial across portfolios (some legit still_t0)', async () => {
      const { resolveConfirmCronOutcome } =
        await import('../../../api/cron/confirm-daily-report.js')
      const outcome = resolveConfirmCronOutcome({
        processed: 3,
        failed: 0,
        results: [
          { status: 'still_t0', reason: 'fetch_or_quota_pending', fetchOutage: true },
          { status: 'still_t0', reason: 'datasets_not_ready', fetchOutage: false },
          { status: 'skipped', reason: 'already_confirmed' },
        ],
      })
      expect(outcome.produced).toBe(true)
    })
  })

  describe('RC2 fetchOutage flag propagation (confirmDailyReports)', () => {
    // Uses canonical dataset keys (institutional/valuation/margin/shareholding) so the applicability-aware
    // blocking detector is genuinely exercised — non-canonical keys would never match the REQUIRED set.
    it('sets fetchOutage:true when a REQUIRED applicable dataset errored (blocking outage)', async () => {
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
        writeDailyReport: vi.fn(),
        // Required datasets all 429'd (429/timeout across the board) and no confirming data → still_t0 blocked.
        fetchDossierData: vi.fn(async () => ({
          code: '2330',
          name: '台積電',
          type: '股票',
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
            datasets: {
              institutional: { error: { reason: 'quota_exhausted' } },
              valuation: { error: { reason: 'quota_exhausted' } },
              margin: { error: { reason: 'quota_exhausted' } },
            },
          },
        })),
        logger: createLogger(),
      })

      expect(summary).toMatchObject({ processed: 1, stillT0: 1, failed: 0 })
      expect(summary.results[0]).toMatchObject({
        status: 'still_t0',
        reason: 'fetch_or_quota_pending',
        fetchOutage: true,
      })
    })

    it('sets fetchOutage:true when even ONE required dataset errored (a single blocker is enough)', async () => {
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
        writeDailyReport: vi.fn(),
        // Only `institutional` (a REQUIRED dataset) timed out; the others fetched fine but data isn't published
        // yet. This is the ETF/single-core-blocker case the naive "all datasets errored" check would miss.
        fetchDossierData: vi.fn(async () => ({
          code: '2330',
          name: '台積電',
          type: '股票',
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
            datasets: {
              institutional: { error: { reason: 'timeout' } },
              valuation: {},
              margin: {},
            },
          },
        })),
        logger: createLogger(),
      })

      expect(summary.results[0]).toMatchObject({
        status: 'still_t0',
        fetchOutage: true,
      })
    })

    it('REAL ETF: fetchOutage:true when the applicable institutional dataset times out', async () => {
      // For an ETF, valuation/margin/shareholding are NOT applicable (DATASET_APPLICABILITY) but institutional
      // IS. So an institutional timeout blocks core confirmation even though the non-applicable datasets also
      // "error". If isDatasetNotApplicableForDossier were removed, this would wrongly stay green.
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const etfReport = createT0Report({
        changes: [{ code: '0050', name: '元大台灣50', type: 'ETF', price: 180 }],
        finmindConfirmation: {
          expectedMarketDate: '2026-05-11',
          status: 'preliminary',
          applicableDatasets: 1,
          confirmedDatasets: 0,
          pendingCodes: ['0050'],
        },
      })
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: etfReport })),
        writeDailyReport: vi.fn(),
        fetchDossierData: vi.fn(async () => ({
          code: '0050',
          name: '元大台灣50',
          type: 'ETF',
          position: { type: 'ETF' },
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
            datasets: {
              institutional: { error: { reason: 'timeout' } },
              valuation: { error: { reason: 'timeout' } },
              margin: { error: { reason: 'timeout' } },
              shareholding: { error: { reason: 'timeout' } },
            },
          },
        })),
        logger: createLogger(),
      })

      expect(summary.results[0]).toMatchObject({ status: 'still_t0', fetchOutage: true })
    })

    it('REAL ETF: fetchOutage:false when ONLY non-applicable valuation/margin errored (institutional fine)', async () => {
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const etfReport = createT0Report({
        changes: [{ code: '0050', name: '元大台灣50', type: 'ETF', price: 180 }],
        finmindConfirmation: {
          expectedMarketDate: '2026-05-11',
          status: 'preliminary',
          applicableDatasets: 1,
          confirmedDatasets: 0,
          pendingCodes: ['0050'],
        },
      })
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: etfReport })),
        writeDailyReport: vi.fn(),
        // institutional (the only applicable ETF dataset) fetched fine; valuation/margin errored but are
        // NOT applicable for an ETF → not a blocking outage.
        fetchDossierData: vi.fn(async () => ({
          code: '0050',
          name: '元大台灣50',
          type: 'ETF',
          position: { type: 'ETF' },
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
            datasets: {
              institutional: {},
              valuation: { error: { reason: 'timeout' } },
              margin: { error: { reason: 'timeout' } },
            },
          },
        })),
        logger: createLogger(),
      })

      expect(summary.results[0]).toMatchObject({ status: 'still_t0', fetchOutage: false })
    })

    it('sets fetchOutage:false when only an OPTIONAL (Sponsor-gated shareholding) dataset errored', async () => {
      const { confirmDailyReports } = await import('../../../api/cron/confirm-daily-report.js')
      const summary = await confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(async () => ({ report: createT0Report() })),
        writeDailyReport: vi.fn(),
        // Required datasets fetched fine (empty, just not published yet); only the chronically Sponsor-gated
        // large-holder `shareholding` (NOT a required dataset) errored → NOT a blocking outage.
        fetchDossierData: vi.fn(async () => ({
          code: '2330',
          name: '台積電',
          type: '股票',
          finmind: {
            institutional: [],
            valuation: [],
            margin: [],
            shareholding: [],
            datasets: {
              institutional: {},
              valuation: {},
              margin: {},
              shareholding: { error: { reason: 'sponsor_gated' } },
            },
          },
        })),
        logger: createLogger(),
      })

      expect(summary.results[0]).toMatchObject({
        status: 'still_t0',
        reason: 'fetch_or_quota_pending',
        fetchOutage: false,
      })
    })
  })
})

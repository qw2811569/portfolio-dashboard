import { describe, it, expect, vi, afterEach } from 'vitest'

import {
  confirmDailyReports,
  resolveConfirmCronOutcome,
} from '../../../api/cron/confirm-daily-report.js'

afterEach(() => {
  vi.restoreAllMocks()
})

const AFTER_CUTOFF = new Date('2026-05-11T13:45:00.000Z')

function createT0Report() {
  return {
    id: 101,
    date: '2026/05/11',
    time: '18:03',
    totalTodayPnl: 1200,
    changes: [{ code: '2330', name: '台積電', type: '股票', price: 950 }],
    aiInsight: '既有 AI 分析',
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
  }
}
function createDossier(date) {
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
    },
  }
}
const logger = { info() {}, warn() {}, error() {} }

describe('confirm-daily-report whole-run deadline (Codex #4)', () => {
  it('defers a portfolio mid-confirmation when the deadline is hit — does NOT confirm on a partial dossier set', async () => {
    const report = createT0Report()
    const writeDailyReport = vi.fn()
    const fetchDossierData = vi.fn(async () => createDossier('2026-05-11'))
    // nowMsFn calls: [0]=entry startDeadline(→120s), [1]=portfolio check(proceed), [2]=code-loop check(defer)
    let calls = 0
    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData,
      nowMsFn: () => (calls++ < 2 ? 0 : 200_000),
      logger,
    })
    expect(summary.processed).toBe(1)
    expect(summary.deferred).toBe(1)
    expect(summary.upgraded).toBe(0)
    expect(writeDailyReport).not.toHaveBeenCalled() // never confirmed a partial report
    expect(fetchDossierData).not.toHaveBeenCalled() // deferred before the first code fetch
    expect(summary.results[0]).toMatchObject({
      status: 'deferred',
      reason: 'run_deadline_deferred',
    })
  })

  it('defers remaining PORTFOLIOS once the deadline is hit (does not even load their reports) AND records them', async () => {
    const report = createT0Report()
    const loadDailyReport = vi.fn(async () => ({ report }))
    // [0]=startDeadline(entry), [1]=portfolio1 check(proceed), [2]=portfolio1 code check(proceed→confirm), [3]=portfolio2 check(defer)
    let calls = 0
    const summary = await confirmDailyReports({
      portfolioIds: ['me', 'demoinsider'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport,
      writeDailyReport: vi.fn(),
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      nowMsFn: () => (calls++ < 3 ? 0 : 200_000),
      logger,
    })
    expect(summary.processed).toBe(1) // only the first portfolio started
    expect(summary.upgraded).toBe(1)
    expect(loadDailyReport).toHaveBeenCalledTimes(1) // the deferred portfolio's report was never even loaded
    // The un-started portfolio MUST be recorded as deferred so the marker predicate sees the incomplete work.
    expect(summary.deferred).toBe(1)
    expect(summary.results).toContainEqual({
      portfolioId: 'demoinsider',
      status: 'deferred',
      reason: 'run_deadline_deferred',
    })
  })

  it('counts the (bounded) registry loader against the budget — a slow loader defers the FIRST portfolio', async () => {
    // Clock is anchored at ENTRY, before the loader. A loader that burns the budget must leave nothing for the
    // portfolio loop → the very first portfolio defers (proves the deadline is not started AFTER the loader).
    let clock = 0
    const loadDailyReport = vi.fn(async () => ({ report: createT0Report() }))
    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => {
        clock = 200_000 // the loader itself consumed more than the whole-run budget
        return requestedPortfolioIds
      }),
      loadDailyReport,
      writeDailyReport: vi.fn(),
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      nowMsFn: () => clock,
      logger,
    })
    expect(summary.processed).toBe(0) // nothing started — the loader already blew the budget
    expect(summary.deferred).toBe(1)
    expect(loadDailyReport).not.toHaveBeenCalled()
    expect(summary.results[0]).toMatchObject({
      status: 'deferred',
      reason: 'run_deadline_deferred',
    })
  })

  it('does NOT false-green: a run that only SKIPPED one portfolio then deferred the rest leaves the marker', async () => {
    // Codex PR-A3 P1 repro: portfolio A resolves skipped:not_today (no confirmation progress), the deadline hits
    // before portfolio B. If B were not recorded as deferred, resolveConfirmCronOutcome would see deferred===0,
    // no hard failure, and stamp produced:true — advancing lastSuccessAt over a run that confirmed NOTHING.
    const staleReport = { ...createT0Report(), date: '2026/05/09' } // date ≠ today → skipped:not_today
    let calls = 0
    const summary = await confirmDailyReports({
      portfolioIds: ['me', 'demoinsider'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report: staleReport })),
      writeDailyReport: vi.fn(),
      fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
      nowMsFn: () => (calls++ < 2 ? 0 : 200_000), // [0]=entry, [1]='me' guard(proceed→skip), [2]='demoinsider' guard(defer)
      logger,
    })
    expect(summary.results.map((r) => r.status)).toEqual(['skipped', 'deferred'])
    expect(summary.upgraded).toBe(0)
    expect(summary.deferred).toBe(1)
    // The whole point: NO progress was made, so the run must leave the marker (null), not advance it.
    expect(resolveConfirmCronOutcome(summary)).toBeNull()
  })

  it('with TWO codes, defers on the SECOND without confirming on the first dossier (partial-confirm safety)', async () => {
    // Codex PR-A3 test gap: the dangerous path is "code A fetched → dossier pushed → code B guard defers". A
    // single-code report that expires before its first fetch cannot exercise it. Here A fetches, THEN the deadline
    // trips before B — the run must NOT confirm on the 1-of-2 dossier set.
    const report = {
      ...createT0Report(),
      changes: [
        { code: '2330', name: '台積電', type: '股票', price: 950 },
        { code: '2317', name: '鴻海', type: '股票', price: 200 },
      ],
      finmindConfirmation: {
        ...createT0Report().finmindConfirmation,
        pendingCodes: ['2330', '2317'],
      },
    }
    const writeDailyReport = vi.fn()
    const fetchDossierData = vi.fn(async () => createDossier('2026-05-11'))
    let calls = 0
    const summary = await confirmDailyReports({
      portfolioIds: ['me'],
      now: AFTER_CUTOFF,
      token: 'test-token',
      loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
      loadDailyReport: vi.fn(async () => ({ report })),
      writeDailyReport,
      fetchDossierData,
      nowMsFn: () => (calls++ < 3 ? 0 : 200_000), // [0]entry [1]portfolio [2]code A(fetch) [3]code B(defer)
      logger,
    })
    expect(fetchDossierData).toHaveBeenCalledTimes(1) // ONLY code A was fetched
    expect(writeDailyReport).not.toHaveBeenCalled() // NEVER confirmed on the partial (1-of-2) dossier set
    expect(summary.deferred).toBe(1)
    expect(summary.upgraded).toBe(0)
    expect(summary.results[0]).toMatchObject({
      status: 'deferred',
      reason: 'run_deadline_deferred',
    })
  })

  it('bounds a stalled report READ (raceDeadline abandons it) instead of hanging the run', async () => {
    // Codex PR-A3 P1: the start-gate deadline cannot interrupt an already-admitted portfolio's blob read. A
    // never-settling loadDailyReport must be abandoned by raceDeadline(30s) so the run RETURNS with an honest
    // per-portfolio failure rather than pinning the handler open forever.
    vi.useFakeTimers()
    try {
      const settled = confirmDailyReports({
        portfolioIds: ['me'],
        now: AFTER_CUTOFF,
        token: 'test-token',
        loadActivePortfolioIdsFn: vi.fn(async ({ requestedPortfolioIds }) => requestedPortfolioIds),
        loadDailyReport: vi.fn(() => new Promise(() => {})), // never settles (models a stalled blobGet)
        writeDailyReport: vi.fn(),
        fetchDossierData: vi.fn(async () => createDossier('2026-05-11')),
        nowMsFn: () => 0, // deadline never trips — the READ is what must be bounded, not a start gate
        logger,
      }).then(
        (s) => ({ s }),
        (err) => ({ err })
      )
      await vi.advanceTimersByTimeAsync(31_000) // past UPSTREAM_FETCH_TIMEOUT_MS (30s)
      const outcome = await settled
      expect(outcome.err).toBeUndefined() // the run RETURNED — the stall was contained, not propagated
      expect(outcome.s.failed).toBe(1)
      expect(outcome.s.results[0]).toMatchObject({ status: 'failed', reason: 'exception' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does NOT defer when the deadline is never reached (normal run confirms)', async () => {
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
      nowMsFn: () => 0, // clock never advances → deadline never hit
      logger,
    })
    expect(summary.deferred).toBe(0)
    expect(summary.upgraded).toBe(1)
    expect(writeDailyReport).toHaveBeenCalledTimes(1)
  })
})

describe('resolveConfirmCronOutcome — deferred is neither false-green nor false-failure (Codex #4)', () => {
  it('LEAVES the marker (null) when the run deferred work but made NO progress', () => {
    expect(
      resolveConfirmCronOutcome({
        results: [{ status: 'deferred', reason: 'run_deadline_deferred' }],
      })
    ).toBeNull()
  })

  it('counts produced:true when deferred but SOME portfolio progressed', () => {
    expect(
      resolveConfirmCronOutcome({
        results: [{ status: 'upgraded' }, { status: 'deferred', reason: 'run_deadline_deferred' }],
      })
    ).toEqual({ produced: true, error: null })
  })

  it('still marks FAILURE on a hard failure with no progress — a deferral does not rescue an outage', () => {
    const out = resolveConfirmCronOutcome({
      results: [
        { status: 'failed', reason: 'exception' },
        { status: 'deferred', reason: 'run_deadline_deferred' },
      ],
    })
    expect(out?.produced).toBe(false)
  })
})

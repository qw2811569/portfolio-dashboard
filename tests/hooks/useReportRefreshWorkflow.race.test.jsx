// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useReportRefreshWorkflow } from '../../src/hooks/useReportRefreshWorkflow.js'

// Mock only fetchJsonWithTimeout so we can hold the ~9s analyst-report fetch open and switch
// portfolios mid-await; everything else (reportRefreshRuntime merges, error normalization) stays real.
vi.mock('../../src/lib/utils.js', async (importActual) => {
  const actual = await importActual()
  return { ...actual, fetchJsonWithTimeout: vi.fn() }
})
import { fetchJsonWithTimeout } from '../../src/lib/utils.js'

/** @type {(value: any) => void} */
let resolveFetch = () => {}
/** @type {(reason?: any) => void} */
let rejectFetch = () => {}

function deferFetch() {
  fetchJsonWithTimeout.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        resolveFetch = resolve
        rejectFetch = reject
      })
  )
}

function makeOptions(activePortfolioId, overrides = {}) {
  return {
    activePortfolioId,
    holdings: [{ code: '2330', name: '台積電' }],
    analystReports: {},
    reportRefreshMeta: {},
    reportRefreshCandidates: [{ holding: { code: '2330', name: '台積電' }, checkedToday: false }],
    todayRefreshKey: '2026-06-26',
    setAnalystReports: vi.fn(),
    setReportRefreshMeta: vi.fn(),
    flashSaved: vi.fn(),
    ...overrides,
  }
}

describe('useReportRefreshWorkflow — portfolio-switch race (regression for the refresh-meta contamination bug)', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('abandons stale writes when the user switches portfolios mid-refresh (A→B): B is NOT contaminated', async () => {
    deferFetch()
    const setReportRefreshMeta = vi.fn()
    const setAnalystReports = vi.fn()
    const optsA = makeOptions('A', { setReportRefreshMeta, setAnalystReports })

    const { result, rerender } = renderHook((props) => useReportRefreshWorkflow(props), {
      initialProps: optsA,
    })

    // Start a refresh for portfolio A; it suspends on the (mocked, still-pending) fetch.
    let refreshPromise
    act(() => {
      refreshPromise = result.current.refreshAnalystReports({ force: true })
    })
    expect(fetchJsonWithTimeout).toHaveBeenCalledTimes(1)

    // User switches A → B WHILE the fetch is still in flight (switchPortfolio is not blocked).
    rerender(makeOptions('B', { setReportRefreshMeta, setAnalystReports }))

    // Now the fetch for A's holding finally resolves successfully.
    await act(async () => {
      resolveFetch({ response: { ok: true }, data: { items: [], newCount: 0, fetchedAt: 'x' } })
      await refreshPromise
    })

    // The guard must have broken before any global write — A's batch/meta never lands on B.
    expect(setReportRefreshMeta).not.toHaveBeenCalled()
    expect(setAnalystReports).not.toHaveBeenCalled()
  })

  it('also abandons the stale FAILURE-meta write on switch (no spurious upstream-failure banner on B)', async () => {
    deferFetch()
    const setReportRefreshMeta = vi.fn()
    const optsA = makeOptions('A', { setReportRefreshMeta })

    const { result, rerender } = renderHook((props) => useReportRefreshWorkflow(props), {
      initialProps: optsA,
    })

    let refreshPromise
    act(() => {
      refreshPromise = result.current.refreshAnalystReports({ force: true })
    })

    rerender(makeOptions('B', { setReportRefreshMeta }))

    await act(async () => {
      rejectFetch(new Error('upstream 500'))
      await refreshPromise
    })

    // Failure path is guarded too: no lastStatus:'failed' meta stamped onto portfolio B.
    expect(setReportRefreshMeta).not.toHaveBeenCalled()
  })

  it('negative control: with NO switch, the success write DOES land (guard is not over-aggressive)', async () => {
    deferFetch()
    const setReportRefreshMeta = vi.fn()
    const setAnalystReports = vi.fn()
    const optsA = makeOptions('A', { setReportRefreshMeta, setAnalystReports })

    const { result } = renderHook((props) => useReportRefreshWorkflow(props), {
      initialProps: optsA,
    })

    let refreshPromise
    act(() => {
      refreshPromise = result.current.refreshAnalystReports({ force: true })
    })

    await act(async () => {
      resolveFetch({ response: { ok: true }, data: { items: [], newCount: 0, fetchedAt: 'x' } })
      await refreshPromise
    })

    // Same portfolio throughout → the analyst-report meta write happens normally.
    expect(setReportRefreshMeta).toHaveBeenCalledTimes(1)
  })

  it('SCAN-R5: enrichResearchToDossier abandons its commit when the portfolio switches mid-extract (A→B)', async () => {
    deferFetch()
    const upsertTargetReport = vi.fn(() => true)
    const report = { code: '2330', mode: 'single' }

    const { result, rerender } = renderHook((props) => useReportRefreshWorkflow(props), {
      initialProps: makeOptions('A', { upsertTargetReport }),
    })

    let pending
    await act(async () => {
      pending = result.current.enrichResearchToDossier(report, { silent: true })
    })
    // Switch to B mid-extract.
    await act(async () => {
      rerender(makeOptions('B', { upsertTargetReport }))
    })
    // A's ~8.5s RESEARCH_EXTRACT resolves with a payload that WOULD upsert B's target reports.
    await act(async () => {
      resolveFetch({
        response: { ok: true },
        data: { targets: { reports: [{ firm: '外資X', target: 1000, date: '2026/06/26' }] } },
      })
      await pending
    })

    // The guard must have abandoned the commit — portfolio A's research never reaches portfolio B's dossier.
    expect(upsertTargetReport).not.toHaveBeenCalled()
  })

  it('SCAN-R5 control: enrichResearchToDossier commits normally when the portfolio does NOT change', async () => {
    deferFetch()
    const upsertTargetReport = vi.fn(() => true)
    const { result } = renderHook((props) => useReportRefreshWorkflow(props), {
      initialProps: makeOptions('A', { upsertTargetReport }),
    })

    let pending
    await act(async () => {
      pending = result.current.enrichResearchToDossier(
        { code: '2330', mode: 'single' },
        { silent: true }
      )
    })
    await act(async () => {
      resolveFetch({
        response: { ok: true },
        data: { targets: { reports: [{ firm: '外資X', target: 1000, date: '2026/06/26' }] } },
      })
      await pending
    })

    // Same portfolio throughout → the research commit happens normally.
    expect(upsertTargetReport).toHaveBeenCalled()
  })
})

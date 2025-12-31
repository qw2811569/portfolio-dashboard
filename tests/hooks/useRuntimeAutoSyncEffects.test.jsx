import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePostCloseSelfHealSync } from '../../src/hooks/usePostCloseSelfHealSync.js'
import { useResearchAutoRefresh } from '../../src/hooks/useResearchAutoRefresh.js'
import { __resetAuthSessionForTests, bootstrapAuthSession } from '../../src/lib/authSession.js'

describe('runtime auto sync effects hooks', () => {
  afterEach(() => {
    __resetAuthSessionForTests()
    document.cookie = 'portfolio_auth_claim=; Max-Age=0; Path=/'
  })

  it('runs post-close self-heal sync only once for the same heal key', async () => {
    const syncPostClosePrices = vi.fn().mockResolvedValue(undefined)
    const priceSelfHealRef = { current: {} }
    const baseProps = {
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      shouldTriggerPostCloseSelfHeal: true,
      activePortfolioId: 'me',
      todayMarketClock: {
        isWeekend: false,
        marketDate: '2026-03-30',
        minutes: 860,
      },
      priceSelfHealRef,
      syncPostClosePrices,
    }

    const { rerender } = renderHook((props) => usePostCloseSelfHealSync(props), {
      initialProps: baseProps,
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
      expect(syncPostClosePrices).toHaveBeenCalledWith({ silent: true, force: true })
    })

    rerender({
      ...baseProps,
      todayMarketClock: {
        ...baseProps.todayMarketClock,
        minutes: 861,
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
  })

  it('warns when post-close self-heal fails instead of silently swallowing it', async () => {
    const failure = new Error('network down')
    const syncPostClosePrices = vi.fn().mockRejectedValue(failure)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    renderHook((props) => usePostCloseSelfHealSync(props), {
      initialProps: {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        shouldTriggerPostCloseSelfHeal: true,
        activePortfolioId: 'me',
        todayMarketClock: {
          isWeekend: false,
          marketDate: '2026-03-30',
          minutes: 860,
        },
        priceSelfHealRef: { current: {} },
        syncPostClosePrices,
      },
    })

    await waitFor(() => {
      expect(syncPostClosePrices).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(warnSpy).toHaveBeenCalledWith('[pf] post-close self-heal sync failed', failure)
    warnSpy.mockRestore()
  })

  it('commits the heal key only after success so a failed attempt can retry', async () => {
    const failure = new Error('first attempt failed')
    const syncPostClosePrices = vi
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(undefined)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const priceSelfHealRef = { current: {} }
    const baseProps = {
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      shouldTriggerPostCloseSelfHeal: true,
      activePortfolioId: 'me',
      todayMarketClock: {
        isWeekend: false,
        marketDate: '2026-03-30',
        minutes: 860,
      },
      priceSelfHealRef,
      syncPostClosePrices,
    }

    const { rerender } = renderHook((props) => usePostCloseSelfHealSync(props), {
      initialProps: baseProps,
    })

    await waitFor(() => expect(syncPostClosePrices).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(priceSelfHealRef.current['me:2026-03-30']).toBeUndefined())

    rerender({
      ...baseProps,
      todayMarketClock: {
        ...baseProps.todayMarketClock,
        minutes: 861,
      },
    })

    await waitFor(() => expect(syncPostClosePrices).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(priceSelfHealRef.current['me:2026-03-30']).toBe(true))
    expect(warnSpy).toHaveBeenCalledWith('[pf] post-close self-heal sync failed', failure)
    warnSpy.mockRestore()
  })

  it('auto refreshes analyst reports only when research tab is eligible', async () => {
    const refreshFn = vi.fn().mockResolvedValue(undefined)
    const refreshAnalystReportsRef = { current: refreshFn }

    const { rerender } = renderHook((props) => useResearchAutoRefresh(props), {
      initialProps: {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        tab: 'holdings',
        canAutoRefreshReports: true,
        reportRefreshing: false,
        reportRefreshMeta: {},
        todayRefreshKey: '2026-03-30',
        reportRefreshCandidates: [{ code: '2330' }],
        refreshAnalystReportsRef,
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refreshFn).not.toHaveBeenCalled()

    rerender({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      tab: 'research',
      canAutoRefreshReports: true,
      reportRefreshing: false,
      reportRefreshMeta: {},
      todayRefreshKey: '2026-03-30',
      reportRefreshCandidates: [{ code: '2330' }],
      refreshAnalystReportsRef,
    })

    await waitFor(() => {
      expect(refreshFn).toHaveBeenCalledTimes(1)
      expect(refreshFn).toHaveBeenCalledWith({ silent: true })
    })

    rerender({
      ready: true,
      viewMode: 'portfolio',
      portfolioViewMode: 'portfolio',
      tab: 'research',
      canAutoRefreshReports: true,
      reportRefreshing: false,
      reportRefreshMeta: { __daily: { date: '2026-03-30' } },
      todayRefreshKey: '2026-03-30',
      reportRefreshCandidates: [{ code: '2330' }],
      refreshAnalystReportsRef,
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refreshFn).toHaveBeenCalledTimes(1)
  })

  it('does not auto refresh analyst reports without an auth-readable session', async () => {
    const refreshFn = vi.fn().mockResolvedValue(undefined)
    const refreshAnalystReportsRef = { current: refreshFn }

    renderHook((props) => useResearchAutoRefresh(props), {
      initialProps: {
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        tab: 'research',
        canAutoRefreshReports: false,
        reportRefreshing: false,
        reportRefreshMeta: {},
        todayRefreshKey: '2026-03-30',
        reportRefreshCandidates: [{ code: '2330' }],
        refreshAnalystReportsRef,
      },
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(refreshFn).not.toHaveBeenCalled()
  })

  it('uses bootstrap readiness when a malformed readable legacy alias is opaque', async () => {
    document.cookie = `portfolio_auth_claim=${encodeURIComponent(
      JSON.stringify({ exp: null })
    )}; Path=/`
    await bootstrapAuthSession({
      fetchImpl: vi.fn(async () => ({ ok: true, status: 200 })),
      timeoutMs: 0,
    })
    const refreshFn = vi.fn().mockResolvedValue(undefined)

    renderHook(() =>
      useResearchAutoRefresh({
        ready: true,
        viewMode: 'portfolio',
        portfolioViewMode: 'portfolio',
        tab: 'research',
        reportRefreshing: false,
        reportRefreshMeta: {},
        todayRefreshKey: '2026-03-30',
        reportRefreshCandidates: [{ code: '2330' }],
        refreshAnalystReportsRef: { current: refreshFn },
      })
    )

    await waitFor(() => {
      expect(refreshFn).toHaveBeenCalledWith({ silent: true })
      expect(refreshFn).toHaveBeenCalledTimes(1)
    })
  })
})

// @vitest-environment jsdom

import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppPanels from '../../src/components/AppPanels.jsx'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { APP_ERROR_BOUNDARY_COPY } from '../../src/lib/appMessages.js'

function renderWithPanelContexts(ui, { data = {}, actions = {} } = {}) {
  return render(
    <PortfolioPanelsProvider data={data} actions={actions}>
      {ui}
    </PortfolioPanelsProvider>
  )
}

const emptyPanelData = {
  overview: {},
  holdings: {},
  holdingsTable: {},
  watchlist: {},
  events: {},
  daily: {},
  research: {},
  trade: {},
  log: {},
  news: {},
  dashboard: {},
}

const emptyPanelActions = {
  overview: {},
  holdings: {},
  holdingsTable: {},
  watchlist: {},
  events: {},
  daily: {},
  research: {},
  trade: {},
  log: {},
  news: {},
  dashboard: {},
}

describe('AppPanels · holdings chunk idle prefetch (Item 1 · Codex R1 + Qwen R3 reconciled)', () => {
  let idleSpy
  let cancelSpy
  let originalConnection

  beforeEach(() => {
    idleSpy = vi.fn((cb) => {
      // Do not run cb · we want to assert the schedule call, not the import.
      return 42
    })
    cancelSpy = vi.fn()
    window.requestIdleCallback = idleSpy
    window.cancelIdleCallback = cancelSpy
    originalConnection = Object.getOwnPropertyDescriptor(navigator, 'connection')
  })

  afterEach(() => {
    delete window.requestIdleCallback
    delete window.cancelIdleCallback
    if (originalConnection) {
      Object.defineProperty(navigator, 'connection', originalConnection)
    } else {
      try {
        delete navigator.connection
      } catch {
        // ignore
      }
    }
  })

  it('schedules an idle prefetch when active panel is dashboard', () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
    expect(idleSpy.mock.calls[0][1]).toMatchObject({ timeout: 5000 })
  })

  it('does not schedule a prefetch when the active panel is already holdings', () => {
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="holdings"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).not.toHaveBeenCalled()
  })

  it('skips prefetch entirely on a metered (saveData) connection', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: true, effectiveType: '4g' },
    })
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).not.toHaveBeenCalled()
  })

  it('skips prefetch on a 2g (very slow) effective connection type', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: false, effectiveType: '2g' },
    })
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).not.toHaveBeenCalled()
  })

  it('falls back to setTimeout when requestIdleCallback is unavailable (Safari)', () => {
    vi.useFakeTimers()
    delete window.requestIdleCallback
    const setSpy = vi.spyOn(window, 'setTimeout')

    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )

    const prefetchSet = setSpy.mock.calls.find((call) => call[1] === 2000)
    expect(prefetchSet).toBeTruthy()
    setSpy.mockRestore()
    vi.useRealTimers()
  })

  it('cancels the scheduled prefetch on unmount via cancelIdleCallback', () => {
    const { unmount } = renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
    unmount()
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(cancelSpy.mock.calls[0][0]).toBe(42)
  })

  it('cancels pending prefetch when user switches away from dashboard before it fires (Qwen R5 fix)', () => {
    const { rerender } = render(
      <PortfolioPanelsProvider data={emptyPanelData} actions={emptyPanelActions}>
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="dashboard"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)

    rerender(
      <PortfolioPanelsProvider data={emptyPanelData} actions={emptyPanelActions}>
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="events"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    )
    expect(cancelSpy).toHaveBeenCalledTimes(1)
  })

  it('does not re-schedule a second prefetch after the initial dashboard mount has already scheduled (Qwen R5 fix)', () => {
    const { rerender } = render(
      <PortfolioPanelsProvider data={emptyPanelData} actions={emptyPanelActions}>
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="dashboard"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)

    // dashboard → events (cancel) → dashboard again should NOT re-schedule:
    // ref is marked as soon as scheduling is attempted, so churn-bouncing
    // panel switches cannot burn idle-callback slots.
    rerender(
      <PortfolioPanelsProvider data={emptyPanelData} actions={emptyPanelActions}>
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="events"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    )
    rerender(
      <PortfolioPanelsProvider data={emptyPanelData} actions={emptyPanelActions}>
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab="dashboard"
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
  })

  it('allows prefetch on 3g (non-slow) connections per the reconcile boundary (Qwen R5 follow-up)', () => {
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: { saveData: false, effectiveType: '3g' },
    })
    renderWithPanelContexts(
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="dashboard"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />,
      { data: emptyPanelData, actions: emptyPanelActions }
    )
    expect(idleSpy).toHaveBeenCalledTimes(1)
  })
})

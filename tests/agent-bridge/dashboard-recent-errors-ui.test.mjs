// @ts-check

import { afterEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

function installRecentErrorsDom() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <p data-recent-errors-count></p>
    <p data-recent-errors-error hidden></p>
    <ul data-recent-errors-list></ul>
  </body></html>`, {
    url: 'http://127.0.0.1/dashboard/',
  })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  return dom
}

function createEntry(index, overrides = {}) {
  return {
    id: `client-error-${index}`,
    timestamp: new Date(Date.UTC(2026, 5, 1, 0, index, 0)).toISOString(),
    kind: index % 2 === 0 ? 'window-error' : 'unhandled-rejection',
    level: 'error',
    error: {
      name: 'Error',
      message: `client boom ${index}`,
    },
    context: {
      scope: 'DashboardPanel',
      title: `HoldingsView ${index}`,
    },
    ...overrides,
  }
}

function listItems() {
  return Array.from(document.querySelectorAll('[data-recent-errors-list] li'))
}

afterEach(() => {
  vi.resetModules()
  delete globalThis.window
  delete globalThis.document
})

describe('dashboard recent client errors widget', () => {
  it('renders the genuine healthy empty state', async () => {
    installRecentErrorsDom()
    const { createRecentErrorsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-recent-errors-v1.js'
    )
    const controller = createRecentErrorsController()

    controller.setPayload({
      entries: [],
      error: '',
      fetchedAt: '2026-06-01T00:00:00.000Z',
    })

    expect(document.querySelector('[data-recent-errors-count]')?.textContent).toContain('0 errors')
    expect(document.querySelector('[data-recent-errors-count]')?.textContent).toContain('更新於')
    expect(document.querySelector('[data-recent-errors-error]')?.hidden).toBe(true)
    expect(listItems()).toHaveLength(1)
    expect(listItems()[0]?.textContent).toBe('目前沒有客戶端錯誤')
  })

  it('renders telemetry unavailable instead of a silent empty list', async () => {
    installRecentErrorsDom()
    const { createRecentErrorsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-recent-errors-v1.js'
    )
    const controller = createRecentErrorsController()

    controller.setPayload({
      entries: [],
      error: 'HTTP 401 Unauthorized: Unauthorized',
      fetchedAt: '2026-06-01T00:00:00.000Z',
    })

    const error = document.querySelector('[data-recent-errors-error]')
    expect(error?.hidden).toBe(false)
    expect(error?.textContent).toContain('Telemetry unavailable: HTTP 401 Unauthorized')
    expect(error?.textContent).toContain('last attempt')
    expect(document.querySelector('[data-recent-errors-list]')?.textContent).not.toContain(
      '目前沒有客戶端錯誤'
    )
    expect(listItems()).toHaveLength(0)
  })

  it('renders telemetry degraded with last-known entries still visible', async () => {
    installRecentErrorsDom()
    const { createRecentErrorsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-recent-errors-v1.js'
    )
    const controller = createRecentErrorsController()

    controller.setPayload({
      entries: [createEntry(1)],
      error: '',
      fetchedAt: '2026-06-01T00:00:00.000Z',
      degraded: true,
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        lastKnown: true,
      },
    })

    const error = document.querySelector('[data-recent-errors-error]')
    expect(error?.hidden).toBe(false)
    expect(error?.textContent).toContain('Telemetry degraded')
    expect(error?.textContent).toContain('last-known local-cache')
    expect(document.querySelector('[data-recent-errors-count]')?.textContent).toContain(
      'last-known · 降級'
    )
    expect(listItems()).toHaveLength(1)
    expect(listItems()[0]?.textContent).toContain('client boom 1')
  })

  it('renders five recent error entries', async () => {
    installRecentErrorsDom()
    const { createRecentErrorsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-recent-errors-v1.js'
    )
    const controller = createRecentErrorsController()

    controller.setPayload({
      entries: Array.from({ length: 5 }, (_, index) => createEntry(index)),
      fetchedAt: '2026-06-01T01:00:00.000Z',
    })

    expect(document.querySelector('[data-recent-errors-count]')?.textContent).toContain('5 errors')
    expect(listItems()).toHaveLength(5)
    expect(listItems()[0]?.textContent).toContain('[window-error]')
    expect(listItems()[0]?.textContent).toContain('[DashboardPanel / HoldingsView 4]')
    expect(listItems()[0]?.textContent).toContain('client boom 4')
  })

  it('keeps the UI list truncated to ten rows from a 20-entry snapshot', async () => {
    installRecentErrorsDom()
    const { createRecentErrorsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-recent-errors-v1.js'
    )
    const controller = createRecentErrorsController()

    controller.setPayload({
      entries: Array.from({ length: 20 }, (_, index) => createEntry(index)),
      fetchedAt: '2026-06-01T01:00:00.000Z',
    })

    const items = listItems()
    const renderedText = document.querySelector('[data-recent-errors-list]')?.textContent || ''
    expect(document.querySelector('[data-recent-errors-count]')?.textContent).toContain('20 errors')
    expect(items).toHaveLength(10)
    expect(items[0]?.textContent).toContain('client boom 19')
    expect(renderedText).toContain('client boom 10')
    expect(renderedText).not.toContain('client boom 9')
  })
})

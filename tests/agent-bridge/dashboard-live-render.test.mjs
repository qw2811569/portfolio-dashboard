// @ts-check

import { afterEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

function installDashboardDom() {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
    url: 'http://127.0.0.1/dashboard/',
  })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.localStorage = dom.window.localStorage
  window.__AGENT_BRIDGE_DASHBOARD_TEST__ = true
  return dom
}

afterEach(() => {
  vi.resetModules()
  delete globalThis.window
  delete globalThis.document
  delete globalThis.localStorage
})

describe('dashboard live render helpers', () => {
  it('renders one heartbeat row for a not-configured agent', async () => {
    installDashboardDom()
    const { buildHeartbeatLines } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-live-v5.js'
    )

    const lines = buildHeartbeatLines([
      {
        id: 'claude',
        label: 'Claude',
        status: 'not-configured',
        icon: '⏸',
      },
    ])

    expect(lines).toEqual([
      {
        left: '⏸ Claude',
        right: '未配置 · 看 HOOKS-INSTALL.md',
      },
    ])
  })
})

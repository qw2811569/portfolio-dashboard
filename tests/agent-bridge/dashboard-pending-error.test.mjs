// @ts-check

import { afterEach, describe, expect, it, vi } from 'vitest'
import { JSDOM } from 'jsdom'

function installPendingDom() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <p data-pending-count></p>
    <div data-pending-list></div>
    <div data-pending-empty hidden>
      <p data-pending-empty-label>No Questions</p>
      <span data-pending-empty-kicker>目前沒題目</span>
      <h2 data-pending-empty-headline>Claude / Codex 自動跑中</h2>
      <p data-pending-empty-copy>主畫面目前不用你按，系統會在下一個決策點再叫你。</p>
      <p data-pending-empty-hint>下一次問你：L8 signoff 前 · 預計 3 天後</p>
      <button data-pending-retry type="button" hidden>Retry now</button>
    </div>
    <div data-pending-toast hidden></div>
  </body></html>`, {
    url: 'http://127.0.0.1/dashboard/',
  })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.Element = dom.window.Element
  globalThis.HTMLButtonElement = dom.window.HTMLButtonElement
  return dom
}

async function flushPromises() {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

afterEach(() => {
  vi.resetModules()
  delete globalThis.window
  delete globalThis.document
  delete globalThis.Element
  delete globalThis.HTMLButtonElement
})

describe('dashboard pending feed error state', () => {
  it('preserves upstream error and retries the pending endpoint', async () => {
    installPendingDom()
    const apiFetch = vi.fn(async () =>
      new Response(JSON.stringify({
        decisions: [],
        summary: { pendingCount: 0, nextExpectedDecisionAt: 'soon' },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    )
    const { createPendingDecisionsController } = await import(
      '../../agent-bridge-standalone/dashboard/dashboard-pending-v5.js'
    )

    const controller = createPendingDecisionsController({ apiFetch })
    controller.setPayload({
      decisions: [],
      summary: { pendingCount: 0 },
      error: 'upstream 500',
    })

    expect(document.querySelector('[data-pending-empty]')?.hidden).toBe(false)
    expect(document.querySelector('[data-pending-empty-label]')?.textContent).toBe(
      'Feed unavailable: upstream 500'
    )
    expect(document.querySelector('[data-pending-empty-hint]')?.textContent).toBe(
      'Feed unavailable: upstream 500'
    )
    const retry = document.querySelector('[data-pending-retry]')
    expect(retry?.hidden).toBe(false)

    retry?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(apiFetch).toHaveBeenCalledWith('/api/pending-decisions')
    expect(document.querySelector('[data-pending-empty-label]')?.textContent).toBe('No Questions')
    expect(document.querySelector('[data-pending-retry]')?.hidden).toBe(true)
  })
})

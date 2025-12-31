import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'

const BASE_URL = String(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').trim()
const FIXTURE_ROOT = new URL('./bug-repros/mdd-cash-flow-unadjusted/', import.meta.url)
const SCREENSHOT_ROOT = '.tmp/mdd-cashflow-fix/screenshots'

async function readFixture(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, FIXTURE_ROOT), 'utf8'))
}

async function installReplay(page) {
  const storage = await readFixture('storage.json')
  const mdd = await readFixture('api/portfolio-mdd.json')
  const hpi = await readFixture('api/holdings-price-index.json')
  const mddRequests = []

  await page.addInitScript((seed) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed.raw)) {
      window.localStorage.setItem(key, String(value))
    }
    for (const [key, value] of Object.entries(seed.json)) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  }, storage)

  await page.route('**/api/**', async (route) => {
    if (!['fetch', 'xhr'].includes(route.request().resourceType())) {
      await route.fallback()
      return
    }

    const url = new URL(route.request().url())
    let payload = {}
    if (url.pathname === '/api/portfolio-mdd') {
      mddRequests.push(url.href)
      payload = mdd
    }
    if (url.pathname === '/api/holdings-price-index') payload = hpi
    if (url.pathname === '/api/session/bootstrap') payload = { ok: true }
    if (url.pathname === '/api/brain') {
      payload = {
        holdings: storage.json['pf-me-holdings-v2'],
        events: [],
        history: [],
        brain: null,
      }
    }
    if (url.pathname === '/api/research') payload = { reports: [] }
    if (url.pathname === '/api/tracked-stocks') {
      payload = {
        trackedStocks: storage.json['pf-me-holdings-v2'].map(({ code, name, type }) => ({
          code,
          name,
          type,
        })),
      }
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
  return { mddRequests }
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 375, height: 812 },
]) {
  // HPI-6a（OVERVIEW 契約 4）: the half-sale book-value series is still served, but the overview
  // card no longer reads it — the old card is gone and the endpoint gets zero requests.
  test(`MDD cash-flow replay · ${viewport.name} never reaches the book-value series`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    const { mddRequests } = await installReplay(page)
    await page.goto(new URL('/portfolio/me/overview', BASE_URL).href, {
      waitUntil: 'domcontentloaded',
    })

    const card = page.locator('[data-kpi-label="持股價格回撤"]')
    await expect(card).toBeVisible()
    await expect(page.locator('[data-kpi-label="最大回撤"]')).toHaveCount(0)
    await expect(card).toHaveAttribute('aria-disabled', 'true')
    await expect(card).toContainText('暫不可用')
    await expect(card).toContainText('目前沒有可顯示的持股價格指數。')
    await expect(card).not.toContainText('需要歷史快照')
    await expect(card).not.toContainText(/天快照/)
    await expect(card).not.toContainText(/[−-]50\.0%|0\.0%/)

    const layout = await card.evaluate((element) => {
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        cardClientWidth: element.clientWidth,
        cardScrollWidth: element.scrollWidth,
      }
    })
    expect(layout.documentWidth).toBe(layout.viewportWidth)
    expect(layout.cardScrollWidth).toBeLessThanOrEqual(layout.cardClientWidth + 1)
    expect(mddRequests).toEqual([])
    await card.screenshot(
      guardScreenshotOptions({ path: `${SCREENSHOT_ROOT}/mdd-${viewport.name}.png` })
    )
  })
}

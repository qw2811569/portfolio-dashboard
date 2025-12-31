// @ts-check
// #884 CHIPS LOCK contract 0. Synthetic UI inputs; local loopback only.
import { expect, test } from '@playwright/test'
import { disclosurePayload } from '../fixtures/chipsFlowDisclosure.mjs'
import { savePageScreenshot } from './support/qaHelpers.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3884'
const holdings = [
  {
    code: '2330',
    name: '台積電',
    qty: 1,
    price: 100,
    cost: 100,
    value: 100,
    pnl: 0,
    pct: 0,
    type: '股票',
  },
]
for (const scenario of ['fallback', 'degraded-no-date']) {
  test(`#884 formal page name and date disclosure at 375px: ${scenario}`, async ({
    page,
  }, testInfo) => {
    const url = new URL(base)
    expect(url.protocol).toBe('http:')
    expect(url.hostname).toBe('127.0.0.1')
    await page.setViewportSize({ width: 375, height: 900 })
    // No requests reach an external host or a local data API handler.
    await page.route('**/*', (route) => {
      const request = route.request()
      const target = new URL(request.url())
      if (target.origin !== url.origin) return route.abort()
      if (target.pathname.startsWith('/api/') && request.resourceType() !== 'script')
        return route.fulfill({ json: {} })
      return route.continue()
    })
    await page.route('**/api/brain**', (route) => {
      const body = route.request().postDataJSON() || {}
      return route.fulfill({
        json:
          body.action === 'load-holdings'
            ? { holdings, version: 'page-name-fixture' }
            : body.action === 'load-events'
              ? { events: [], version: null }
              : {},
      })
    })
    await page.addInitScript((holdings) => {
      localStorage.clear()
      sessionStorage.clear()
      const seed = {
        'pf-portfolios-v1': [
          { id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' },
          { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-01' },
        ],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-me-holdings-v2': holdings,
        'pf-9990-holdings-v2': holdings,
        'pf-me-log-v2': [],
        'pf-9990-log-v2': [],
        'pf-me-targets-v1': {},
        'pf-9990-targets-v1': {},
        'pf-me-watchlist-v1': [],
        'pf-9990-watchlist-v1': [],
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    }, holdings)
    await page.route('**/api/chips-overview', (route) => {
      const request = route.request().postDataJSON() || {}
      const payload =
        scenario === 'fallback'
          ? disclosurePayload({
              sectorDay: '2026-06-09',
              coreDay: '2026-06-09',
              status: 'ok',
              sourceStatus: 'fallback',
              responseStatus: 'fallback',
              portfolioId: request.portfolioId || 'me',
            })
          : disclosurePayload({
              tier: 'tier3',
              coreDay: null,
              responseStatus: 'degraded',
              portfolioId: request.portfolioId || 'me',
            })
      if (scenario !== 'fallback') payload.meta.bigAsOf = null
      return route.fulfill({ json: payload })
    })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(base, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    const panel = page.getByTestId('chips-panel')
    const kicker = panel
      .locator('.daily-ritual-section-title')
      .first()
      .locator('.daily-ritual-section-kicker')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('header-mobile-route-label')).toContainText('籌碼')
    await expect(panel).not.toContainText('籌碼面')
    if (scenario === 'fallback') {
      await expect(kicker).toContainText('籌碼 · 截至 6/9 · 停在前一交易日')
    } else {
      const badgeText = await kicker.getByTestId('chips-storage-degraded-badge').textContent()
      expect(await kicker.textContent()).toBe('籌碼' + badgeText)
      await expect(kicker).not.toContainText('籌碼 ·')
      await expect(kicker.getByTestId('chips-storage-degraded-badge')).toContainText(
        '資料日期未確認'
      )
    }
    await page.evaluate(() => document.fonts.ready)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    expect(overflow).toBe(false)
    expect(errors).toEqual([])
    await savePageScreenshot(page, testInfo, `chips-page-name-${scenario}-375.png`)
  })
}

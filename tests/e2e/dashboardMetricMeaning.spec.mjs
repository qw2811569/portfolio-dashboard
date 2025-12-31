// @ts-check
import { INIT_HOLDINGS } from '../../src/seedData.js'
// Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/DASHBOARD-PAGE-DESIGN-LOCK.md §6/7 and HOLDINGS-PAGE-DESIGN-LOCK.md §8.
import { expect, test } from '@playwright/test'
import {
  savePageScreenshot,
  stubOwnerCloudBootstrap,
  stubQuietHoldingUpstreams,
} from './support/qaHelpers.mjs'
const base = new URL(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3106')
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1')
  throw new Error('D3 browser witness requires http://127.0.0.1:<port>')
const holdings = [
  { code: '2330', name: '測試股票', type: '股票', qty: 2, cost: 10, price: 20 },
  { code: '0050', name: '測試ETF', type: 'ETF', qty: 1, cost: 10, price: 20 },
  { code: '0001', name: '已清倉', type: '權證', qty: 0, cost: 10, price: 20 },
]
const history = ['2026-04-22', '2026-04-23'].map((date) => ({
  date,
  analysisStatus: 'succeeded',
  hitRate: 50,
  eventAssessments: [{ correct: true }, { correct: false }],
}))
test.use({ trace: 'off', video: 'off' })
async function boot(page, pid) {
  const portfolioHoldings = pid === 'me' ? INIT_HOLDINGS : holdings
  await page.setViewportSize({ width: 375, height: 900 })
  await page.clock.setFixedTime(new Date('2026-04-24T09:00:00+08:00'))
  // Every non-local request is blocked; API JSON is a declared fixture, never market evidence.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base.origin) return route.abort()
    if (url.pathname.startsWith('/api/') && route.request().resourceType() !== 'script')
      return route.fulfill({ json: { ok: true } })
    return route.continue()
  })
  await stubOwnerCloudBootstrap(page, { holdings: portfolioHoldings, history })
  await page.route('**/api/brain**', (route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('action') === 'history') return route.fulfill({ json: { history } })
    if (
      route.request().method() === 'POST' &&
      JSON.parse(route.request().postData() || '{}').action === 'load-holdings'
    )
      return route.fulfill({ json: { holdings: portfolioHoldings, version: 1 } })
    return route.fulfill({ json: { ok: true, brain: null, events: [] } })
  })
  await stubQuietHoldingUpstreams(page, { holdings: portfolioHoldings, marketDate: '2026-04-23' })
  await page.addInitScript(
    ({ pid, holdings, history }) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      const seed = {
        'pf-portfolios-v1': [
          { id: 'me', name: '我', isOwner: true },
          { id: '9990', name: '示範乙', isOwner: false, viewMode: 'insider-compressed' },
        ],
        'pf-active-portfolio-v1': pid,
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-onboarding-completed-v1': '2026-04-23T02:00:00Z',
      }
      for (const id of ['me', '9990']) {
        seed[`pf-${id}-holdings-v2`] = holdings
        seed[`pf-${id}-log-v2`] = []
        seed[`pf-${id}-analysis-history-v1`] = history
        seed[`pf-${id}-news-events-v1`] = []
      }
      for (const [key, value] of Object.entries(seed))
        localStorage.setItem(key, JSON.stringify(value))
    },
    { pid, holdings: portfolioHoldings, history }
  )
  await page.goto(`${base.origin}/portfolio/${pid}/dashboard`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('header-root')).toBeVisible()
  // Wait for registry/bootstrap through the real portfolio control.
  await page.getByTestId('header-mobile-overflow-toggle').click()
  await expect(page.getByTestId('portfolio-select')).toBeEnabled()
  await page.getByTestId('portfolio-select').selectOption(pid)
  await expect(page.getByTestId('portfolio-select')).toHaveValue(pid)
  await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
  // The browser fixture owns these keys. Reload exercises the real typed reader,
  // including normalizing history; remove only this fixture's encrypted sidecars.
  await page.evaluate(
    ({ pid, holdings, history }) => {
      for (const [suffix, value] of [
        ['holdings-v2', holdings],
        ['analysis-history-v1', history],
      ]) {
        const key = `pf-${pid}-${suffix}`
        localStorage.removeItem(`${key}.encrypted`)
        localStorage.setItem(key, JSON.stringify(value))
      }
    },
    { pid, holdings: portfolioHoldings, history }
  )
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByTestId('tab-dashboard').click()
}
for (const pid of ['me', '9990'])
  test(`D3 375px natural ${pid} dashboard → holdings`, async ({ page }, testInfo) => {
    await boot(page, pid)
    await expect(page.getByTestId('dashboard-total-assets-value-helper')).toHaveText(
      '這些錢還在市場裡，會跟著漲跌'
    )
    await expect(page.getByTestId('dashboard-weekly-hit-rate-value')).toHaveText('50%')
    await expect(page.getByTestId('dashboard-recent-hit-period')).toContainText('最近 2 個紀錄日')
    await expect(page.getByTestId('dashboard-recent-hit-period')).toContainText('截至 4/23')
    await expect(page.getByTestId('dashboard-weekly-hit-rate-value-helper')).toHaveText(
      '只有一兩天的樣本，還看不出穩不穩'
    )
    const helpers = await page.locator('[data-testid$="-helper"]').allTextContents()
    expect(helpers.join(' ')).not.toMatch(/需今晚|即時報價|先看持倉總值/)
    await page.getByTestId('dashboard-weekly-hit-rate-value').scrollIntoViewIfNeeded()
    const detailsToggle = page.getByTestId('dashboard-recent-hit-details-toggle')
    expect((await detailsToggle.boundingBox()).height).toBeGreaterThanOrEqual(44)
    await detailsToggle.click()
    await expect(page.getByTestId('dashboard-recent-hit-period')).toContainText('2026-04-22')
    await savePageScreenshot(page, testInfo, `d3-${pid}-dashboard-375.png`)
    await page.getByTestId('tab-holdings').click()
    await expect(page.getByTestId('holdings-glance-type-breakdown')).toHaveText(
      pid === 'me' ? '股票 16 · 權證 3 · ETF 1' : 'ETF 1 · 股票 1'
    )
    await expect(page.getByTestId('holdings-glance-type-breakdown')).toBeVisible()
    await savePageScreenshot(page, testInfo, `d3-${pid}-holdings-375.png`)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true)
  })

import { expect, test } from '@playwright/test'
import {
  savePageScreenshot,
  stubOwnerCloudBootstrap,
  stubQuietHoldingUpstreams,
} from './support/qaHelpers.mjs'
import { maybeAcceptTradeDisclaimer } from './support/tradeHelpers.mjs'

const BASE_URL = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
const base = new URL(BASE_URL)
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') {
  throw new Error('#1419 witness requires http://127.0.0.1:<port>')
}
const FIXED_NOW = '2026-04-24T02:55:00.000Z'
const HOLDING = { code: '2308', name: '台達電', qty: 1, cost: 900, price: 950 }
const STALE_EVENT = {
  id: 'macro-1',
  source: 'dgbas-calendar',
  type: 'macro',
  date: '2026-04-30',
  time: '16:00',
  title: '2026 Q1 GDP 概估',
  detail: '主計總處更新第一季經濟成長輪廓',
  sourceUpdatedAt: '2026-04-22T01:20:00.000Z',
}

test.use({ trace: 'off', video: 'off' })

async function boot(page, holdings = [HOLDING], events = []) {
  const fallbackRequests = []
  await page.clock.setFixedTime(new Date(FIXED_NOW))
  // Clock and the initial owner storage are fixtures; HTTP is stubbed. The real
  // App owns new-portfolio creation, local persistence, readings and derived data.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base.origin) return route.abort()
    if (url.pathname.startsWith('/api/') && route.request().resourceType() !== 'script') {
      fallbackRequests.push(`${route.request().method()} ${url.pathname}`)
      return route.fulfill({ json: { ok: true } })
    }
    return route.continue()
  })
  await stubOwnerCloudBootstrap(page, { holdings, events })
  await stubQuietHoldingUpstreams(page, { holdings, marketDate: '2026-04-24' })
  await page.route('**/api/daily-snapshot-status', (route) =>
    route.fulfill({
      json: { ok: true, stale: false, badgeStatus: 'fresh', lastSuccessAt: FIXED_NOW },
    })
  )
  await page.addInitScript(
    ({ holdings, events }) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
      const seed = {
        'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-24' }],
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        'pf-onboarding-completed-v1': '2026-04-24T02:00:00.000Z',
        'pf-me-holdings-v2': holdings,
        'pf-me-log-v2': [],
        'pf-me-analysis-history-v1': [],
        'pf-me-news-events-v1': events,
      }
      for (const [key, value] of Object.entries(seed)) {
        localStorage.setItem(key, JSON.stringify(value))
      }
    },
    { holdings, events }
  )
  await page.goto(`${base.origin}/portfolio/me/dashboard`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByTestId('header-root')).toBeVisible()
  return fallbackRequests
}

async function expectEmptyDashboard(page) {
  // Positive confirmed-empty witness for #1472. Unknown/failed reads are covered
  // by tests/components/dashboardReadings.test.jsx under DASHBOARD LOCK contract 6.
  await expect(page.getByText('還沒加股', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '上傳成交單', exact: true })).toBeVisible()
  await expect(page.getByTestId('daily-principle-card')).toBeVisible()
  await expect(page.getByTestId('daily-principle-copy')).not.toBeEmpty()
  await expect(page.getByTestId('today-in-markets-card')).toBeVisible()
  await expect(page.getByTestId('dashboard-poster-hero')).toHaveCount(0)
  await expect(page.getByText('你的部位在順風帶', { exact: false })).toHaveCount(0)
}

for (const width of [375, 1280]) {
  test(`${width}: a UI-created empty portfolio survives reload and reaches upload from home`, async ({
    page,
  }, testInfo) => {
    // The current Header exposes creation only in its mobile actions. Create
    // there, then verify the homepage at the requested viewport.
    await page.setViewportSize({ width: 375, height: 900 })
    const fallbackRequests = await boot(page)
    await expect(page.getByTestId('dashboard-poster-hero')).toBeVisible()
    await page.getByTestId('header-mobile-overflow-toggle').click()
    const createButton = page.getByRole('button', { name: '＋ 新組合', exact: true })
    await expect(createButton).toBeEnabled()
    const before = await page.evaluate(() => {
      const portfolios = JSON.parse(localStorage.getItem('pf-portfolios-v1'))
      return portfolios.map(({ id }) => ({
        id,
        holdings: JSON.parse(localStorage.getItem(`pf-${id}-holdings-v2`)),
      }))
    })
    // Bootstrap also allocates a p-Date.now id for 示範乙. Keep deterministic
    // time, but allocate the user-created portfolio in a different minute.
    await page.clock.setFixedTime(new Date('2026-04-24T02:56:00.000Z'))
    await createButton.click()
    const dialog = page.getByRole('dialog', { name: '建立新組合', exact: true })
    await dialog.getByLabel('組合名稱', { exact: true }).fill('E2E 空組合')
    await dialog.getByRole('button', { name: '建立組合', exact: true }).click()
    await expect(dialog).toBeHidden()
    await page.getByRole('button', { name: '關閉更多操作', exact: true }).click()
    await expect(page.getByTestId('header-mobile-active-portfolio')).toHaveText('E2E 空組合')
    await page.setViewportSize({ width, height: 900 })
    const created = await page.evaluate(() => {
      const portfolios = JSON.parse(localStorage.getItem('pf-portfolios-v1'))
      const portfolio = portfolios.find((entry) => entry.name === 'E2E 空組合')
      return {
        portfolio,
        ids: portfolios.map((entry) => entry.id),
        existing: portfolios
          .filter((entry) => entry.id !== portfolio?.id)
          .map(({ id }) => ({
            id,
            holdings: JSON.parse(localStorage.getItem(`pf-${id}-holdings-v2`)),
          })),
        active: JSON.parse(localStorage.getItem('pf-active-portfolio-v1')),
        holdings: JSON.parse(localStorage.getItem(`pf-${portfolio?.id}-holdings-v2`)),
      }
    })
    expect(created.portfolio.id).toMatch(/^p-/)
    expect(created.ids).toHaveLength(before.length + 1)
    expect(new Set(created.ids).size).toBe(created.ids.length)
    expect(before.map((entry) => entry.id)).not.toContain(created.portfolio.id)
    expect(created.existing).toEqual(before)
    expect(created.portfolio.isOwner).toBe(false)
    expect(created.active).toBe(created.portfolio.id)
    expect(created.holdings).toEqual([])
    await page.getByTestId('tab-dashboard').click()
    await expectEmptyDashboard(page)
    await savePageScreenshot(page, testInfo, `empty-dashboard-${width}.png`)
    // Reload must consume the app-created portfolio, not re-seed a fake empty owner.
    await page.reload({ waitUntil: 'domcontentloaded' })
    await expectEmptyDashboard(page)
    const reloaded = await page.evaluate(
      (id) => ({
        portfolio: JSON.parse(localStorage.getItem('pf-portfolios-v1')).filter(
          (entry) => entry.id === id
        ),
        active: JSON.parse(localStorage.getItem('pf-active-portfolio-v1')),
        holdings: JSON.parse(localStorage.getItem(`pf-${id}-holdings-v2`)),
      }),
      created.portfolio.id
    )
    expect(reloaded.portfolio).toEqual([created.portfolio])
    expect(reloaded.active).toBe(created.portfolio.id)
    expect(reloaded.holdings).toEqual([])
    await page.getByRole('button', { name: '上傳成交單', exact: true }).click()
    // Mobile navigation collapses on upload. Verify the mounted workflow and
    // its usable upload control after accepting the real first-visit disclaimer.
    await expect(page.getByTestId('trade-panel')).toBeVisible()
    await expect(page.getByTestId('trade-disclaimer-modal')).toBeVisible()
    await maybeAcceptTradeDisclaimer(page)
    await expect(page.getByTestId('trade-wizard-upload-zone')).toBeVisible()
    await testInfo.attach('http-fallbacks', {
      body: JSON.stringify(fallbackRequests),
      contentType: 'application/json',
    })
  })
}

// Restore #1419's repair-blocked B5/B6 homepage case from #1436. These
// timestamps are fixtures, past both the card's 4h and R120 Q-D2's 1d threshold.
test('confirmed-empty owner keeps B5 principle and B6 stale market-calendar badge', async ({
  page,
}) => {
  await boot(page, [], [STALE_EVENT])
  await expectEmptyDashboard(page)
  await expect(page.getByTestId('today-in-markets-stale-badge')).toContainText(/昨天|\d+\s*天前/)
})

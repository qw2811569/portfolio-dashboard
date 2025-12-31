import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  stubQuietHoldingUpstreams,
} from './support/qaHelpers.mjs'

const PORTFOLIO_ID = 'me'
const FIXED_NOW = '2026-04-24T10:40:00.000Z'
// Historical seed-code fixture used to avoid #1526's destructive boot heuristic.
// #1526 removes that replacement; this remains a valid data-error fixture.
const HOLDING = { code: '2308', name: '台達電', qty: 1, cost: 900, price: 950 }

const SEEDED_STORAGE = {
  'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
  'pf-active-portfolio-v1': PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [HOLDING],
  [`pf-${PORTFOLIO_ID}-log-v2`]: [],
  [`pf-${PORTFOLIO_ID}-targets-v1`]: {},
  [`pf-${PORTFOLIO_ID}-fundamentals-v1`]: {},
  [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [],
  [`pf-${PORTFOLIO_ID}-holding-dossiers-v1`]: [],
  [`pf-${PORTFOLIO_ID}-analyst-reports-v1`]: {},
  [`pf-${PORTFOLIO_ID}-news-events-v1`]: [],
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [],
  [`pf-${PORTFOLIO_ID}-research-history-v1`]: [],
  [`pf-${PORTFOLIO_ID}-report-refresh-meta-v1`]: {},
}

async function settle(page, waitMs = 1600) {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(waitMs)
}

// Only the failure under test reaches the page: a second failing upstream would fold the section error
// into the UpstreamHealthBanner instead (`shouldCollapseBanners`, src/hooks/useUpstreamHealth.js).
async function seedQuietPortfolio(page) {
  await page.clock.setFixedTime(new Date(FIXED_NOW))
  await page.addInitScript((seed) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed || {})) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  }, SEEDED_STORAGE)
  await stubOwnerCloudBootstrap(page, { holdings: [HOLDING] })
  await stubQuietHoldingUpstreams(page, { holdings: [HOLDING], marketDate: '2026-04-24' })
}

async function openPortfolioHome(page) {
  await page.goto(PORTFOLIO_BASE_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  })
  await settle(page, 2200)
}

async function clickTabById(page, key) {
  const tab = page.getByTestId(`tab-${key}`).first()
  await expect(tab).toBeVisible()
  await tab.click()
  await settle(page, 1800)
  await expect(tab).toHaveAttribute('aria-current', 'page')
}

// UX-09 (6558f3cdc) / docs/design-handoff/2026-04-30-dashboard-architecture-and-content.md §0.6 DataError:
// 404 = resource-specific empty-unavailable copy with retry; mounted on holdings (HoldingsPanel).
// The two 401 scenarios that used to live here were retired in #882: a same-origin /api/ 401 now goes to
// the app-wide auth boundary (src/lib/authFetchBoundary.js, 6a1409160; AuthExpiredOverlay in
// OVERLAY-DESIGN-LOCK 現況與責任界線), and the analyst-report one also lost its page with the research page
// (CHIPS-PAGE-SPEC §0.1/§0.3, #889).
test('holdings page surfaces target-price 404 as visible error UI', async ({ page }) => {
  await seedQuietPortfolio(page)
  await page.route('**/api/target-prices*', async (route) => {
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'no target-price snapshot' }),
    })
  })

  await openPortfolioHome(page)
  await clickTabById(page, 'holdings')
  await expect(page.getByTestId('holdings-panel')).toBeVisible()

  await expect(page.locator('[data-error="target-prices"]').first()).toBeVisible({ timeout: 15000 })
  await expect(page.locator('[data-error="target-prices"]').first()).toContainText('無券商目標價')
})

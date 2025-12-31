import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
import { relative } from 'node:path'
import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  expectNoBlockingQaErrors,
  installQaMonitor,
  mergeQaEvidence,
  saveLocatorScreenshot,
} from './support/qaHelpers.mjs'

async function stubStableApis(page) {
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (
      request.resourceType() === 'script' ||
      url.pathname.endsWith('.js') ||
      url.pathname.endsWith('.jsx')
    ) {
      await route.continue()
      return
    }
    let payload = { ok: true, data: [] }

    if (url.pathname === '/api/brain') {
      payload = { holdings: [], events: [], history: [], brain: null }
    } else if (url.pathname === '/api/research') {
      payload = { reports: [] }
    } else if (url.pathname === '/api/analyst-reports') {
      payload = { items: [], reports: [] }
    } else if (url.pathname === '/api/tracked-stocks') {
      payload = { ok: true, trackedStocks: [] }
    } else if (url.pathname === '/api/daily-snapshot-status') {
      payload = { ok: true, stale: false, badgeStatus: 'fresh' }
    } else if (url.pathname === '/api/close-price') {
      payload = {
        ok: true,
        status: 'walkback-resolved',
        requestedDate: '2026-07-18',
        resolvedDate: '2026-07-17',
        asOf: '2026-07-17',
        serverToday: '2026-07-18',
        isFallback: true,
        prices: {},
      }
    } else if (url.pathname === '/api/finmind') {
      payload = { success: true, degraded: false, data: [] }
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

async function openViteShell(page) {
  await stubStableApis(page)
  await page.goto(PORTFOLIO_BASE_URL, {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  })
  await expect(page).toHaveTitle(/持倉看板/)
  await expect(page.locator('body')).not.toBeEmpty()
  await expect(page.locator('vite-error-overlay')).toHaveCount(0)
}

async function resolveReactVersionHash(page, componentPath) {
  const source = await (
    await page.request.get(new URL(componentPath, PORTFOLIO_BASE_URL).toString())
  ).text()
  const hash = source.match(/react\.js\?v=([^"';]+)/)?.[1]
  if (!hash) throw new Error(`Unable to resolve Vite React module hash from ${componentPath}`)
  return hash
}

async function prepareHarness(page, props) {
  await page.evaluate((nextProps) => {
    document.body.innerHTML = '<main id="b5-freshness-dogfood"></main>'
    document.body.className = ''
    document.body.style.overflow = ''
    window.__B5_FRESHNESS_DOGFOOD_PROPS__ = nextProps
  }, props)
}

test.afterEach(async ({}, testInfo) => {
  expectNoBlockingQaErrors(testInfo)
})

test('Saturday dashboard shows the last complete close and cumulative P&L basis', async ({
  page,
}, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'b5-saturday-dashboard-freshness' })
  installQaMonitor(testInfo, page)
  await openViteShell(page)

  const componentPath = '/src/components/overview/DashboardPanel.jsx'
  const reactVersionHash = await resolveReactVersionHash(page, componentPath)
  await prepareHarness(page, {
    holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
    holdingDossiers: [],
    dataRefreshRows: [],
    morningNote: null,
    dailyReport: null,
    holdingsDailyReport: null,
    analysisHistory: [],
    resolvedTradingDay: '2026-07-17',
    asOfIsFallback: false,
    asOfUpdateAvailability: 'available',
    todayTotalPnl: null,
    todayPnlHasPriceData: false,
    todayPnlIsStale: false,
    totalVal: 950,
    totalCost: 900,
    winners: [],
    losers: [],
    newsEvents: [],
    portfolioName: '我',
    portfolioId: 'me',
    reportRefreshMeta: {},
    marketPriceSync: {
      status: 'success',
      marketDate: '2026-07-17',
      serverToday: '2026-07-18',
    },
  })
  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactVersionHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactVersionHash}";
      import { DashboardPanel } from "${componentPath}";

      const root = ReactDOMClient.createRoot(document.getElementById("b5-freshness-dogfood"));
      root.render(React.createElement(DashboardPanel, window.__B5_FRESHNESS_DOGFOOD_PROPS__));
      window.__B5_FRESHNESS_DOGFOOD_ROOT__ = root;
    `,
  })

  const hero = page.getByTestId('dashboard-poster-hero')
  await expect(hero).toBeVisible()
  await expect(page.getByTestId('dashboard-hero-status')).toContainText(
    '資料已更新 · 截至 7/17 收盤'
  )
  await expect(hero).toContainText('累積 P&L')
  await expect(hero.getByText('+5.56% · 累積報酬', { exact: true })).toBeVisible()
  await expect(hero).not.toContainText('較昨日收盤')
  await expect(hero).not.toContainText('停在前一交易日')
  await page.waitForTimeout(1300)
  await expect(page.getByTestId('dashboard-today-pnl-value')).toHaveAttribute('aria-label', '+$50')
  await saveLocatorScreenshot(hero, testInfo, 'b5-saturday-dashboard-freshness.png')
})

const OVERVIEW_COMPONENT_PATH = '/src/components/overview/OverviewPanel.jsx'
// a TWSE holiday (6/19) with the last complete close on 6/18; no pending events or duplicates, so the
// overview has no headline to show (OVERVIEW LOCK contract 5)
const HOLIDAY_OVERVIEW_PROPS = {
  portfolioCount: 2,
  totalValue: 9700,
  totalPnl: 700,
  portfolios: [
    {
      id: 'me',
      name: '我',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingCount: 1,
      totalValue: 950,
      totalPnl: 50,
      retPct: 5.56,
      todayRetPct: null,
      todayHasPriceData: false,
      pendingEvents: [],
      notes: {},
    },
    {
      id: '9990',
      name: '示範乙',
      holdings: [{ code: '2489', name: '瑞軒', qty: 100, cost: 40, price: 42 }],
      holdingCount: 1,
      totalValue: 4200,
      totalPnl: 200,
      retPct: 5,
      todayRetPct: null,
      todayHasPriceData: false,
      pendingEvents: [],
      notes: {},
    },
  ],
  activePortfolioId: 'me',
  duplicateHoldings: [],
  pendingItems: [],
  watchlistCount: 0,
  missingTargetCount: 0,
  staleStatus: 'fresh',
  resolvedTradingDay: '2026-06-18',
  asOfIsFallback: false,
  asOfUpdateAvailability: 'available',
}

// The overview evidence goes to Playwright's ignored per-test output, not the tracked comparison-baseline
// tree, so a rerun in another browser cannot rewrite a tracked PNG.
async function saveOverviewEvidence(target, testInfo, fileName, options = {}) {
  const absolutePath = testInfo.outputPath(fileName)
  await target.screenshot(guardScreenshotOptions({ path: absolutePath, ...options }))
  mergeQaEvidence(testInfo, { screenshots: [relative(process.cwd(), absolutePath)] })
}

// mounts the real OverviewPanel alone (a component harness, not the app route)
async function mountOverview(page, props) {
  const reactVersionHash = await resolveReactVersionHash(page, OVERVIEW_COMPONENT_PATH)
  await prepareHarness(page, props)
  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactVersionHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactVersionHash}";
      import { OverviewPanel } from "${OVERVIEW_COMPONENT_PATH}";

      const props = window.__B5_FRESHNESS_DOGFOOD_PROPS__;
      const root = ReactDOMClient.createRoot(document.getElementById("b5-freshness-dogfood"));
      root.render(React.createElement(OverviewPanel, props));
      window.__B5_FRESHNESS_DOGFOOD_ROOT__ = root;
    `,
  })
}

test('TWSE holiday overview keeps the last complete close, no 盤前, no cross-portfolio headline', async ({
  page,
}, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'b5-holiday-overview-freshness' })
  installQaMonitor(testInfo, page)
  await openViteShell(page)
  await mountOverview(page, HOLIDAY_OVERVIEW_PROPS)

  // wait for the panel first, so the zero-count headline check below cannot pass on an empty page
  await expect(page.getByText('截至 6/18', { exact: true })).toBeVisible()
  await expect(page.getByTestId('overview-summary-metrics-grid')).toBeVisible()
  await expect(page.getByTestId('overview-dashboard-headline')).toHaveCount(0)
  await expect(page.locator('body')).not.toContainText('盤前')
  await expect(page.locator('body')).not.toContainText(/今日休市 · 兩組合|今天比|今天更穩|今日差距/)
  await saveOverviewEvidence(page, testInfo, 'b5-holiday-overview-freshness.png', {
    fullPage: true,
  })
})

// moved from the deleted m-view compare-strip spec (#1099): the one check there that no other path
// covers (its dashboard-to-overview click went with the retired strip and has no replacement here);
// that spec reached the overview through the retired compare strip, this one mounts the panel directly
test('overview summary metrics collapse to one column at 375px', async ({ page }, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'b5-overview-summary-grid-375' })
  installQaMonitor(testInfo, page)
  await page.setViewportSize({ width: 375, height: 667 })
  await openViteShell(page)
  await mountOverview(page, HOLIDAY_OVERVIEW_PROPS)

  const summaryGrid = page.getByTestId('overview-summary-metrics-grid')
  await expect(summaryGrid).toBeVisible()
  const gridTemplateColumns = await summaryGrid.evaluate(
    (element) => element.style.gridTemplateColumns
  )
  expect(gridTemplateColumns.replace(/\s+/g, '')).toBe('minmax(0px,1fr)')
  await summaryGrid.scrollIntoViewIfNeeded()
  await saveOverviewEvidence(summaryGrid, testInfo, 'b5-overview-summary-grid-375.png')
})

import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  expectNoBlockingQaErrors,
  installQaMonitor,
  mergeQaEvidence,
} from './support/qaHelpers.mjs'

const PORTFOLIO_ID = 'me'
const HOLDINGS_ROUTE = `/portfolio/${PORTFOLIO_ID}/holdings`

const SEEDED_STORAGE = {
  'pf-onboarding-completed-v1': '2026-05-10T00:00:00.000Z',
  'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
  'pf-active-portfolio-v1': PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [
    { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500, type: '股票' },
    { code: '2454', name: '聯發科', qty: 4, cost: 1180, price: 1250, value: 5000, type: '股票' },
  ],
  [`pf-${PORTFOLIO_ID}-holding-dossiers-v1`]: [
    {
      code: '2330',
      name: '台積電',
      thesis: {
        summary: 'AI 需求延續',
        updatedAt: '2026-04-24T08:30:00.000Z',
        pillars: [
          { id: 'p1', label: '先進製程需求', status: 'on_track', lastChecked: '2026-04-24' },
          { id: 'p2', label: 'CoWoS 產能', status: 'watch', lastChecked: '2026-04-23' },
        ],
      },
      position: { price: 950 },
      targets: [{ firm: '元大', target: 1180, date: '2026-04-22' }],
      targetAggregate: { lowerBound: 900, upperBound: 1200, rateDate: '2026-04-22' },
      fundamentals: { updatedAt: '2026-04-20T08:00:00.000Z' },
      freshness: { targets: 'fresh', fundamentals: 'aging' },
      finmind: {
        valuation: [{ per: 24.5, pbr: 7.2, dividendYield: 0.021 }],
        institutional: [
          { date: '2026-04-24', foreign: 1200, investment: 100, dealer: -80 },
          { date: '2026-04-23', foreign: 800, investment: 50, dealer: -20 },
          { date: '2026-04-22', foreign: -300, investment: 20, dealer: 10 },
        ],
      },
    },
  ],
  [`pf-${PORTFOLIO_ID}-news-events-v1`]: [
    {
      id: 'evt-earnings',
      title: '台積電法說會',
      eventDate: '2026-04-25',
      status: 'pending',
      stocks: ['2330 台積電'],
      type: '法說',
    },
  ],
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [
    {
      id: 'daily-t0',
      date: '2026-04-23',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      changes: [{ code: '2330', price: 940, changePct: -0.8, todayPnl: -80 }],
    },
  ],
  [`pf-${PORTFOLIO_ID}-daily-report-v1`]: {
    id: 'daily-t1',
    date: '2026-04-24',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    changes: [{ code: '2330', price: 950, changePct: 1.2, todayPnl: 128 }],
    eventAssessments: [
      {
        eventId: 'evt-earnings',
        title: '台積電法說後追蹤',
        summary: '台積電法說顯示先進製程需求仍穩。',
      },
    ],
    aiInsight: '2330 法說後先看先進製程與 CoWoS 動能是否延續。',
  },
  [`pf-${PORTFOLIO_ID}-research-history-v1`]: [
    {
      id: 'research-1',
      timestamp: Date.parse('2026-04-24T09:10:00.000Z'),
      title: '台積電研究',
      summary: '整體研究摘要',
      stockSummaries: [{ code: '2330', summary: '先進製程擴產節奏仍在主線上。' }],
    },
  ],
  [`pf-${PORTFOLIO_ID}-brain-v1`]: {
    lastUpdate: '2026-04-24',
    evolution: '先進製程主線穩，但要追蹤 CoWoS 產能。',
    rules: [],
    candidateRules: [],
  },
  [`pf-${PORTFOLIO_ID}-targets-v1`]: {},
  [`pf-${PORTFOLIO_ID}-fundamentals-v1`]: {},
  [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [],
  [`pf-${PORTFOLIO_ID}-analyst-reports-v1`]: {},
  [`pf-${PORTFOLIO_ID}-log-v2`]: [],
  [`pf-${PORTFOLIO_ID}-reversal-v1`]: {},
  [`pf-${PORTFOLIO_ID}-notes-v1`]: {},
}

const DATA_BOUNDARY_BY_METRIC = {
  revenue: {
    source: 'mops',
    period: '2026-04',
    value: 272_523_000,
    revenueYoY: 25.3,
  },
  financials: {
    source: 'finmind',
    period: '2026Q1',
    value: {
      eps: 2.5,
      roe: 8.7,
    },
  },
  balanceSheet: {
    source: 'finmind',
    period: '2026Q1',
    value: {
      totalAssets: 8_660_949_685_000,
      shareholderEquity: 5_932_388_921_000,
    },
  },
  cashFlow: {
    source: 'finmind',
    period: '2026Q1',
    value: {
      operatingCF: 698_976_265_000,
    },
  },
}

const DATA_BOUNDARY_DAILY_REPORT = {
  id: 'daily-pr-gamma-data-boundary',
  date: '2026-06-05',
  analysisStatus: 'succeeded',
  analysisStage: 't1-confirmed',
  analysisStageLabel: '資料確認版',
  aiInsight: '個股判定完成。',
  stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
  stockBreakdownRows: [
    {
      code: '8227',
      name: '巨有科技',
      signal: '穩 · 按計畫檢查',
      rowKind: 'ai',
      verdict: '累計-12.7%已虧損，2026Q1 ROE僅8.7%，先看5月營收是否補公告。',
      missingData: ['5月營收'],
    },
  ],
  analysisTrace: {
    steps: {
      fundamentalHydration: {
        byCode: {
          8227: {
            byMetric: DATA_BOUNDARY_BY_METRIC,
          },
        },
      },
    },
  },
}

const DATA_BOUNDARY_STORAGE = {
  ...SEEDED_STORAGE,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [
    ...SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-holdings-v2`],
    {
      code: '8227',
      name: '巨有科技',
      qty: 3,
      cost: 358,
      price: 312,
      value: 936,
      pnl: -138,
      pct: -12.67,
      type: '股票',
      industry: '半導體',
    },
  ],
  [`pf-${PORTFOLIO_ID}-holding-dossiers-v1`]: [
    ...SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-holding-dossiers-v1`],
    {
      code: '8227',
      name: '巨有科技',
      displayName: '巨有科技',
      stockMeta: { industry: '半導體', strategy: '成長股' },
      position: {
        qty: 3,
        cost: 358,
        price: 312,
        value: 936,
        pnl: -138,
        pct: -12.67,
        type: '股票',
        industry: '半導體',
      },
      thesis: {
        text: '高階測試介面與 AI 需求仍在，但虧損部位要等資料補齊。',
        pillars: [{ id: 'p1', label: '訂單動能', status: 'watch', trend: '等5月營收' }],
      },
      valuation: { currentPrice: 312 },
      freshness: {
        statuses: { targets: 'missing', fundamentals: 'fresh', daily: 'fresh', events: 'missing' },
        targets: null,
        fundamentals: '2026-04',
        daily: '2026-06-05',
        events: null,
      },
      fundamentals: {
        revenue: {
          value: 272_523_000,
          period: '2026-04',
          revenueYoY: 25.3,
        },
        quarterly: {
          period: '2026Q1',
          eps: 2.5,
          roe: 8.7,
        },
        balanceSheet: [
          {
            period: '2026Q1',
            totalAssets: 8_660_949_685_000,
            shareholderEquity: 5_932_388_921_000,
          },
        ],
        cashFlow: [{ period: '2026Q1', operatingCF: 698_976_265_000 }],
      },
    },
  ],
  [`pf-${PORTFOLIO_ID}-daily-report-v1`]: DATA_BOUNDARY_DAILY_REPORT,
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [DATA_BOUNDARY_DAILY_REPORT],
}

async function seedStorage(page, storage = SEEDED_STORAGE) {
  await page.addInitScript((seed) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed || {})) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  }, storage)
}

/** @type {WeakMap<import('@playwright/test').Page, string[]>} */
const legacyPerformanceRequests = new WeakMap()

async function stubApis(page, storage = SEEDED_STORAGE) {
  legacyPerformanceRequests.set(page, [])
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (request.resourceType() === 'script' || pathname.endsWith('.js')) {
      await route.continue()
      return
    }
    if (pathname === '/api/twse') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ msgArray: [] }),
      })
      return
    }
    if (pathname === '/api/daily-snapshot-status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, status: 'ready', snapshots: [] }),
      })
      return
    }
    // #1214: the two legacy performance endpoints are retired. A request is recorded and answered
    // with the API server's 404 instead of falling into the generic {} below, and afterEach fails it.
    if (/^\/api\/portfolio-(mdd|benchmark-zscore)\/?$/.test(pathname)) {
      legacyPerformanceRequests.get(page)?.push(request.url())
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Not found' }),
      })
      return
    }
    if (pathname === '/api/brain') {
      let action = ''
      if (request.method() === 'POST') {
        try {
          action = JSON.parse(request.postData() || '{}')?.action || ''
        } catch {
          action = ''
        }
      }
      const payload =
        action === 'load-holdings'
          ? { holdings: storage[`pf-${PORTFOLIO_ID}-holdings-v2`] || [] }
          : action === 'load-events'
            ? { events: storage[`pf-${PORTFOLIO_ID}-news-events-v1`] || [] }
            : { holdings: [], events: [], history: [], brain: null }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(payload),
      })
      return
    }
    if (pathname === '/api/tracked-stocks') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ trackedStocks: [] }),
      })
      return
    }
    if (pathname === '/api/valuation') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          valuation: {
            lowerBound: 900,
            upperBound: 1200,
          },
        }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  })
}

async function openHoldingsRoute(page, search = '') {
  const url = new URL(`${HOLDINGS_ROUTE}${search}`, PORTFOLIO_BASE_URL).toString()
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForLoadState('networkidle').catch(() => {})
  await expect(page.getByTestId('holding-row-2330')).toBeVisible()
}

async function renderDataBoundaryHarness(page) {
  await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForLoadState('networkidle').catch(() => {})
  const componentModuleUrl = new URL(
    '/src/components/holdings/HoldingDetailPane.jsx',
    PORTFOLIO_BASE_URL
  )
  const componentModule = await page.request.get(componentModuleUrl.toString())
  const componentSource = await componentModule.text()
  const reactVersionHash = componentSource.match(/react\.js\?v=([^"';]+)/)?.[1]
  if (!reactVersionHash) throw new Error('Unable to resolve Vite React module hash')

  const detail = DATA_BOUNDARY_STORAGE[`pf-${PORTFOLIO_ID}-holding-dossiers-v1`].find(
    (item) => item.code === '8227'
  )
  const dailyReport = DATA_BOUNDARY_STORAGE[`pf-${PORTFOLIO_ID}-daily-report-v1`]

  await page.evaluate(
    ({ nextDetail, nextDailyReport }) => {
      document.body.innerHTML = '<div id="pr-gamma-data-boundary-harness"></div>'
      document.body.style.overflow = ''
      document.body.className = ''
      window.__PR_GAMMA_DETAIL__ = nextDetail
      window.__PR_GAMMA_DAILY_REPORT__ = nextDailyReport
    },
    { nextDetail: detail, nextDailyReport: dailyReport }
  )

  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactVersionHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactVersionHash}";
      import HoldingDetailPane from "/src/components/holdings/HoldingDetailPane.jsx";

      const { createRoot } = ReactDOMClient;
      const detail = window.__PR_GAMMA_DETAIL__;
      const dailyReport = window.__PR_GAMMA_DAILY_REPORT__;

      function Harness() {
        const [open, setOpen] = React.useState(false);
        return React.createElement(
          React.Fragment,
          null,
          React.createElement(
            "button",
            {
              type: "button",
              "data-testid": "open-8227-data-boundary",
              onClick: () => setOpen(true),
            },
            "Open 8227"
          ),
          React.createElement(HoldingDetailPane, {
            open,
            detail,
            dailyReport,
            portfolioTotalValue: 10000,
            onClose: () => setOpen(false),
          })
        );
      }

      createRoot(document.getElementById("pr-gamma-data-boundary-harness")).render(
        React.createElement(Harness)
      );
    `,
  })

  await expect(page.getByTestId('open-8227-data-boundary')).toBeVisible()
}

test.afterEach(async ({ page }, testInfo) => {
  expectNoBlockingQaErrors(testInfo)
  expect(legacyPerformanceRequests.get(page) ?? []).toEqual([])
})

test('desktop detail pane opens from row, closes via X and ESC, traps focus, and syncs browser history', async ({
  page,
}, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'holding-detail-pane-desktop' })
  installQaMonitor(testInfo, page)
  await seedStorage(page)
  await stubApis(page)
  await page.setViewportSize({ width: 1440, height: 1100 })
  await openHoldingsRoute(page)

  const trigger = page.getByTestId('holding-expanded-detail-2330')
  await trigger.click()

  const pane = page.getByTestId('holding-detail-pane-desktop')
  await expect(pane).toBeVisible()
  await expect(page).toHaveURL(/stock=2330/)
  await expect(page.getByRole('dialog', { name: '台積電' })).toBeVisible()

  const axeResults = await new AxeBuilder({ page })
    .include('[data-testid="holding-detail-pane-desktop"]')
    .disableRules(['color-contrast'])
    .analyze()
  expect(axeResults.violations).toEqual([])

  await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  // V2 PR 3 (2026-06-01): bottom row reduced to single inline 技術線圖 link.
  // 編輯論述 moved to the Thesis section. Shift+Tab from close cycles back to
  // the last focusable element — the technical-chart link.
  await expect(
    page.getByTestId('holding-drawer-actions').getByRole('link', { name: /技術線圖/ })
  ).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()

  await page.goBack()
  await expect(pane).toHaveCount(0)
  await page.goForward()
  await expect(pane).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(pane).toHaveCount(0)
  await expect(trigger).toBeFocused()

  await trigger.click()
  await expect(pane).toBeVisible()
  await page.getByTestId('holding-detail-pane-close-top').click()
  await expect(pane).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('deep link auto-opens the detail pane with ?stock=2330', async ({ page }, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'holding-detail-pane-deeplink' })
  installQaMonitor(testInfo, page)
  await seedStorage(page)
  await stubApis(page)
  await openHoldingsRoute(page, '?stock=2330')

  await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible()
  await expect(page.getByRole('dialog', { name: '台積電' })).toBeVisible()
})

test('mobile detail pane opens as a full-height side drawer and closes from the top button', async ({
  page,
}, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'holding-detail-pane-mobile' })
  installQaMonitor(testInfo, page)
  await seedStorage(page)
  await stubApis(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await openHoldingsRoute(page)

  await page.getByTestId('holding-expanded-detail-2330').click()

  const drawer = page.getByTestId('holding-detail-pane-mobile')

  await expect(drawer).toBeVisible()
  const drawerBox = await drawer.boundingBox()
  const viewport = page.viewportSize()
  if (!drawerBox || !viewport) throw new Error('missing mobile drawer box')
  expect(drawerBox.height).toBeLessThanOrEqual(viewport.height + 1)

  await page.getByTestId('holding-detail-pane-close-top').click()
  await expect(drawer).toHaveCount(0)
})

test('iOS Safari real tap opens 8227 drawer with data-boundary chips visible', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'ios-safari', 'iOS Safari pointer coverage only')
  mergeQaEvidence(testInfo, { scenario: 'holding-detail-pane-ios-data-boundary' })
  installQaMonitor(testInfo, page)
  await stubApis(page, DATA_BOUNDARY_STORAGE)
  await page.setViewportSize({ width: 390, height: 844 })
  await renderDataBoundaryHarness(page)

  const trigger = page.getByTestId('open-8227-data-boundary')
  await expect(trigger).toBeVisible()
  await trigger.tap()

  await expect(page.getByTestId('holding-detail-pane-mobile')).toBeVisible()
  await expect(page.getByTestId('holding-drawer-data-boundary-verdict')).toContainText(
    '累計-12.7%已虧損'
  )
  const chips = page.getByTestId('holding-drawer-data-boundary-chips')
  await expect(chips).toContainText('5月營收待公告')
  await expect(chips).toContainText('月營收 2026-04 NT$272.5M')
  await expect(chips).toContainText('2026Q1 EPS=2.5 單季ROE=8.7%')
  await expect(chips).toContainText('總資產=8.66T 股東權益=5.93T')
  await expect(chips).toContainText('營業CF=699B')
})

// Regression for the user-reported R31+1 bug: 個股摘要 modal 滾不到下方 on iOS Safari.
// Root cause: outer overlay used `inset: 0` (layout viewport) and inner panel was `90vh`,
// which pushed the bottom (last section + close button) below the visual viewport when
// the URL bar was visible. Fix: outer overlay uses `100dvh`, inner panel uses `90%` of
// overlay so it tracks the *visual* viewport.
//
// This e2e suite expects a hosted preview (Vercel / VM) — local dev seed flow differs
// and isn't reliable here. The unit test in `tests/components/holdingDetailPane.layout.test.jsx`
// covers the inline-style invariant and runs on every commit.
test('mobile detail pane content can scroll all the way to the bottom close button', async ({
  page,
}, testInfo) => {
  mergeQaEvidence(testInfo, { scenario: 'holding-detail-pane-mobile-scroll-to-bottom' })
  installQaMonitor(testInfo, page)
  await seedStorage(page)
  await stubApis(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await openHoldingsRoute(page)

  await page.getByTestId('holding-expanded-detail-2330').click()

  const drawer = page.getByTestId('holding-detail-pane-mobile')
  await expect(drawer).toBeVisible()

  const overlay = page.getByTestId('holding-detail-pane-overlay')
  const overlayBox = await overlay.boundingBox()
  const drawerBox = await drawer.boundingBox()
  const viewport = page.viewportSize()
  if (!overlayBox || !drawerBox || !viewport) {
    throw new Error('missing layout boxes for modal scroll regression')
  }

  expect(overlayBox.height).toBeLessThanOrEqual(viewport.height + 1)
  expect(drawerBox.y + drawerBox.height).toBeLessThanOrEqual(viewport.height + 1)

  await drawer.evaluate((el) => {
    el.scrollTo({ top: el.scrollHeight, behavior: 'auto' })
  })

  const actions = page.getByTestId('holding-drawer-actions')
  await expect(actions).toBeVisible()
  const actionsBox = await actions.boundingBox()
  if (!actionsBox) throw new Error('drawer action row bounding box missing')
  expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(viewport.height + 1)

  await page.getByTestId('holding-detail-pane-close-top').click()
  await expect(drawer).toHaveCount(0)
})

test('Phase F · collapsed holding-acc subtree is inert + pointer-events disabled (tab/click regression)', async ({
  page,
}, testInfo) => {
  // Iter 2 #3 (Codex Round 2): the always-rendered Holdings expanded subtree
  // must not capture focus or pointer when collapsed. Verifies that
  // .holding-acc[data-expanded='false'] has both `inert` set + pointer-events:
  // none — modern browsers honour inert (focus + AT + pointer all blocked);
  // CSS rule is the defence-in-depth fallback for legacy Safari that ignores
  // the inert attribute.
  installQaMonitor(testInfo, page)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addInitScript((seed) => {
    for (const [key, value] of Object.entries(seed)) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  }, SEEDED_STORAGE)
  await page.goto(`${PORTFOLIO_BASE_URL}${HOLDINGS_ROUTE}`, { waitUntil: 'domcontentloaded' })

  const collapsedAcc = page.locator('.holding-acc[data-expanded="false"]').first()
  await collapsedAcc.waitFor({ state: 'attached', timeout: 5000 })

  const inertAttr = await collapsedAcc.getAttribute('inert')
  expect(inertAttr).not.toBeNull()

  const ariaHidden = await collapsedAcc.getAttribute('aria-hidden')
  expect(ariaHidden).toBe('true')

  const pointerEvents = await collapsedAcc.evaluate(
    (element) => window.getComputedStyle(element).pointerEvents
  )
  expect(pointerEvents).toBe('none')

  // Codex Round 3 #3: attribute checks alone aren't a real regression —
  // exercise the actual focus + pointer paths that the contract protects.

  // 1) Keyboard tab cycle must NEVER land inside a collapsed accordion.
  //    Press Tab up to 60 times from the page body and assert that no
  //    activeElement is contained in any .holding-acc[data-expanded='false'].
  await page.evaluate(() => document.body.focus())
  let tabHitsInsideCollapsed = 0
  for (let i = 0; i < 60; i += 1) {
    await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => {
      const active = document.activeElement
      if (!active) return false
      const acc = active.closest('.holding-acc[data-expanded="false"]')
      return Boolean(acc)
    })
    if (inside) tabHitsInsideCollapsed += 1
  }
  expect(tabHitsInsideCollapsed, 'Tab should never reach a collapsed accordion').toBe(0)

  // 2) Mouse click on a focusable child (e.g. inner button) inside a
  //    collapsed accordion must not fire (pointer-events: none + inert).
  //    We register a global capture listener counting clicks that fall
  //    within a collapsed wrapper, then attempt to click into one.
  const collapsedClickHandler = await page.evaluate(() => {
    /** @type {{ count: number }} */
    const state = { count: 0 }
    const handler = (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('.holding-acc[data-expanded="false"]')) {
        state.count += 1
      }
    }
    document.addEventListener('click', handler, true)
    Object.assign(window, { __collapsedClickState: state })
    return true
  })
  expect(collapsedClickHandler).toBe(true)
  // Force-click bypassing pointer-events to confirm even an invasive
  // synthetic click is filtered by inert (modern) or pointer-events
  // (legacy fallback). NOTE: when the row was never expanded, the
  // first-expand-once latch (HoldingsTable.jsx:898-915) keeps the
  // subtree unmounted, so there may be no focusable child — that's
  // expected and the locator count short-circuits the click. We do
  // NOT swallow click errors with `.catch`: any real Playwright
  // actionability rejection should surface (Codex Round 4 #3).
  const collapsedFocusable = collapsedAcc
    .locator('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    .first()
  const focusableCount = await collapsedFocusable.count()
  if (focusableCount > 0) {
    await collapsedFocusable.click({ force: true, timeout: 1000 })
  }
  const clickCount = await page.evaluate(
    () => /** @type {any} */ (window).__collapsedClickState?.count ?? 0
  )
  expect(
    clickCount,
    `click should not propagate into collapsed accordion (focusableCount=${focusableCount})`
  ).toBe(0)

  await mergeQaEvidence(testInfo, {
    notes: [
      'Phase F collapsed accordion inert + aria-hidden + pointer-events guard',
      `Tab cycle hits inside collapsed: ${tabHitsInsideCollapsed}`,
      `Click hits inside collapsed: ${clickCount}`,
    ],
  })
  await expectNoBlockingQaErrors(testInfo, page)
})

import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  stubQuietHoldingUpstreams,
} from './support/qaHelpers.mjs'

const SEEDED_PORTFOLIO_ID = 'me'
// 18:40 Taipei on the report's own trading day: the daily page routes by clock (DAILY-PAGE-SPEC §1
// partial = 13:30–08:30), so an unpinned run lands in a different ritual state depending on the hour.
const FIXED_NOW = '2026-04-24T10:40:00.000Z'

const SEEDED_STORAGE = {
  'pf-portfolios-v1': [
    { id: SEEDED_PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' },
  ],
  'pf-active-portfolio-v1': SEEDED_PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  [`pf-${SEEDED_PORTFOLIO_ID}-holdings-v2`]: [
    { code: '2308', name: '台達電', qty: 1, cost: 900, price: 950 },
  ],
  [`pf-${SEEDED_PORTFOLIO_ID}-log-v2`]: [],
  [`pf-${SEEDED_PORTFOLIO_ID}-targets-v1`]: {},
  [`pf-${SEEDED_PORTFOLIO_ID}-fundamentals-v1`]: {},
  [`pf-${SEEDED_PORTFOLIO_ID}-watchlist-v1`]: [],
  [`pf-${SEEDED_PORTFOLIO_ID}-analyst-reports-v1`]: {},
  [`pf-${SEEDED_PORTFOLIO_ID}-holding-dossiers-v1`]: [
    {
      code: '2308',
      name: '台達電',
      thesis: { pillars: [{ status: 'stable' }] },
      freshness: {
        fundamentals: 'missing',
        targets: 'missing',
        research: 'missing',
      },
      position: { price: 950 },
    },
  ],
  [`pf-${SEEDED_PORTFOLIO_ID}-news-events-v1`]: [
    {
      id: 'market-1',
      source: 'market-cache',
      type: 'market-summary',
      date: '2026-04-24',
      title: '台股收高 0.8%',
      detail: '電子權值股撐盤。',
    },
  ],
  [`pf-${SEEDED_PORTFOLIO_ID}-analysis-history-v1`]: [
    {
      id: 'daily-gate',
      date: '2026/04/24',
      time: '18:40',
      totalTodayPnl: 128,
      changes: [{ code: '2308', name: '台達電', price: 950, changePct: 1.2, todayPnl: 128 }],
      anomalies: [],
      eventCorrelations: [],
      eventAssessments: [],
      needsReview: [],
      aiInsight: '先看今天是否該加碼。',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      finmindConfirmation: {
        expectedMarketDate: '2026-04-24',
        status: 'preliminary',
        pendingCodes: ['2308'],
      },
    },
  ],
  [`pf-${SEEDED_PORTFOLIO_ID}-daily-report-v1`]: {
    id: 'daily-gate',
    date: '2026/04/24',
    time: '18:40',
    totalTodayPnl: 128,
    changes: [{ code: '2308', name: '台達電', price: 950, changePct: 1.2, todayPnl: 128 }],
    anomalies: [],
    eventCorrelations: [],
    eventAssessments: [],
    needsReview: [],
    aiInsight: '先看今天是否該加碼。',
    analysisStage: 't0-preliminary',
    analysisStageLabel: '收盤快版',
    analysisVersion: 1,
    finmindConfirmation: {
      expectedMarketDate: '2026-04-24',
      status: 'preliminary',
      pendingCodes: ['2308'],
    },
  },
  [`pf-${SEEDED_PORTFOLIO_ID}-research-history-v1`]: [],
  [`pf-${SEEDED_PORTFOLIO_ID}-brain-v1`]: null,
  [`pf-${SEEDED_PORTFOLIO_ID}-reversal-v1`]: {},
  [`pf-${SEEDED_PORTFOLIO_ID}-notes-v1`]: {},
  [`pf-${SEEDED_PORTFOLIO_ID}-report-refresh-meta-v1`]: {},
}
// This fixture historically used a seed code to avoid #1526's destructive boot heuristic.
// #1526 removes that replacement; the existing code remains a valid accuracy-gate fixture.
const HOLDING = SEEDED_STORAGE[`pf-${SEEDED_PORTFOLIO_ID}-holdings-v2`][0]

async function settle(page, waitMs = 1800) {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(waitMs)
}

async function seedApp(page, storage = SEEDED_STORAGE) {
  await page.addInitScript((seed) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed || {})) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  }, storage)
}

async function openSeededApp(page) {
  await page.clock.setFixedTime(new Date(FIXED_NOW))
  await seedApp(page)
  await stubOwnerCloudBootstrap(page, {
    holdings: SEEDED_STORAGE[`pf-${SEEDED_PORTFOLIO_ID}-holdings-v2`],
    events: SEEDED_STORAGE[`pf-${SEEDED_PORTFOLIO_ID}-news-events-v1`],
    history: SEEDED_STORAGE[`pf-${SEEDED_PORTFOLIO_ID}-analysis-history-v1`],
  })
  await stubQuietHoldingUpstreams(page, { holdings: [HOLDING], marketDate: '2026-04-24' })

  await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await settle(page, 2400)
}

async function clickTabById(page, key) {
  const tab = page.getByTestId(`tab-${key}`).first()
  await expect(tab).toBeVisible()
  await tab.click()
  await settle(page, 1200)
  await expect(tab).toHaveAttribute('aria-current', 'page')
}

// B7 (3f255d57e) / R120 Q-D4 (docs/decisions/2026-04-24-r120-scope-batch.md): hard-block + explicit
// reason, section-level not full-page. The research-page third of this scenario was retired with that
// page (CHIPS-PAGE-SPEC §0.1/§0.3; ResearchPanel deleted in #889) — see #882.
test('accuracy gate hard-blocks only affected sections and keeps CTA flows working', async ({
  page,
}) => {
  await openSeededApp(page)

  const storedCodes = await page.evaluate(
    (key) => JSON.parse(window.localStorage.getItem(key) || '[]').map((row) => row?.code),
    `pf-${SEEDED_PORTFOLIO_ID}-holdings-v2`
  )
  expect(storedCodes).toEqual([HOLDING.code])

  const dashboardBlock = page.locator(
    '[data-testid="accuracy-gate-block"][data-resource="dashboard"]'
  )
  await expect(dashboardBlock).toBeVisible()
  // Q-D4's "explicit reason" is the copy the user reads, so it is pinned word for word. Expected text is
  // the copy registry in src/lib/accuracyGateUi.js (RESOURCE_LABELS.dashboard, REASON_LABELS
  // 'fundamentals-incomplete', buildDashboardBody) applied to this fixture: one dossier whose
  // fundamentals are 'missing' — written out here, not computed from the model at runtime.
  await expect(dashboardBlock).toHaveAttribute('data-reason', 'fundamentals-incomplete')
  await expect(dashboardBlock).toContainText('首頁 headline · 財報 / 營收未齊')
  await expect(dashboardBlock).toContainText(
    '目前有 1 檔持倉的首頁依據還沒站穩，財報 / 營收欄位缺資料，現有依據不足以支持首頁重點。'
  )
  // DASHBOARD-PAGE-DESIGN-LOCK (PR-HPI-6 table): 「gate 橫幅顯示中 | 無 headline／subcopy／口徑行／揭露」
  await expect(page.getByTestId('dashboard-headline')).toHaveCount(0)
  await expect(page.getByTestId('dashboard-headline-subcopy')).toHaveCount(0)
  await expect(page.getByTestId('dashboard-hero-comparison-basis')).toHaveCount(0)
  await expect(page.getByTestId('dashboard-hero-disclosure')).toHaveCount(0)
  // The hero cells sit outside the blocked headline (LOCK 契約 6), so the block is not page-wide.
  await expect(page.getByTestId('dashboard-total-assets-value')).toBeVisible()

  await clickTabById(page, 'daily')

  // A t0-preliminary report never reaches READY (docs/specs/2026-05-13-daily-analysis-state-contract.md
  // §4.3); it renders in the blocked PARTIAL state (router variant 'partial-gate'), whose gate slot,
  // waiting-status pill and 「看部位再決定」 CTA are DAILY-PAGE-SPEC §5.2.
  const dailyBlock = page
    .getByTestId('daily-partial-accuracy-gate-slot')
    .locator('[data-testid="accuracy-gate-block"][data-resource="daily"]')
  await expect(dailyBlock).toBeVisible()
  // Same registry: RESOURCE_LABELS.daily, REASON_LABELS 'stale-data', buildDailyStaleBody for the
  // fixture's t0-preliminary report (expectedMarketDate 2026-04-24, pendingCodes ['2308']).
  await expect(dailyBlock).toHaveAttribute('data-reason', 'stale-data')
  await expect(dailyBlock).toContainText('收盤分析 · 資料不足以支持完整分析')
  await expect(dailyBlock).toContainText(
    '2026/04/24 這輪先停在這裡，還有 1 檔尚未完成資料確認。現有資料不足以支持完整結論。'
  )
  // The pill shows the hint DailyReportStateRouter hands the partial-gate variant
  // (ctaPolicy.autoConfirmHint). It says the gate did not pass; it is not evidence that auto-confirm ran.
  await expect(page.getByTestId('daily-partial-auto-confirm-status')).toHaveText('準確性閘門未通過')

  await dailyBlock.getByTestId('accuracy-gate-dismiss').click()
  await expect(dailyBlock).toBeHidden()
  const reviewHoldings = page.getByTestId('daily-partial-review-holdings-cta')
  await expect(reviewHoldings).toBeEnabled()
  await reviewHoldings.click()
  await expect(page.getByTestId('tab-holdings').first()).toHaveAttribute('aria-current', 'page')
})

test('accuracy gate block does not cause horizontal overflow on mobile viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openSeededApp(page)

  const dashboardBlock = page.locator(
    '[data-testid="accuracy-gate-block"][data-resource="dashboard"]'
  )
  await expect(dashboardBlock).toBeVisible()

  const hasOverflow = await page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth > window.innerWidth
  })

  expect(hasOverflow).toBe(false)

  // html/body carry `overflow-x: hidden` (src/index.css), so a too-wide block is clipped rather than
  // scrollable and the scrollWidth check above stays green. Measure the painted extent instead, the way
  // the chips spec does for #1318: every box and text run in the block lies inside the viewport.
  const outsideViewport = await dashboardBlock.evaluate((block) => {
    const limit = window.innerWidth + 0.5
    const rects = [block, ...block.querySelectorAll('*')].map((node) =>
      node.getBoundingClientRect()
    )
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      rects.push(range.getBoundingClientRect())
    }
    return rects.filter(
      (rect) => rect.width > 0 && rect.height > 0 && (rect.left < -0.5 || rect.right > limit)
    ).length
  })
  expect(outsideViewport).toBe(0)
})

// @ts-check

import {
  CANONICAL_HOLDINGS,
  CANONICAL_LOG_ROWS,
  CANONICAL_NEWS_EVENTS,
  SCREENSHOT_PARITY_NOW_ISO,
  SCREENSHOT_PARITY_PORTFOLIO_ID,
  seedScreenshotParityState,
} from '../../visual/screenshot-parity/fixtures.mjs'

/**
 * Runtime checkpoints covered by the global tap-target gate.
 *
 * Keep this catalog free of Playwright imports: the static inventory checker
 * imports it during `verify:local:static` to prove every source candidate maps
 * to a real, named browser checkpoint.
 */
export const GLOBAL_TAP_TARGET_SCENARIOS = Object.freeze([
  // Shell and body portals.
  { id: 'shell.base', rootFamily: 'page' },
  { id: 'shell.mobile-actions', rootFamily: 'page' },
  { id: 'shell.mobile-tabs', rootFamily: 'page' },
  { id: 'shell.cmdk.empty', rootFamily: 'overlay' },
  { id: 'shell.cmdk.results', rootFamily: 'overlay' },
  { id: 'shell.onboarding.step1', rootFamily: 'overlay' },
  { id: 'shell.onboarding.step2', rootFamily: 'overlay' },
  { id: 'shell.onboarding.step3', rootFamily: 'overlay' },
  { id: 'shell.onboarding.step4', rootFamily: 'overlay' },
  { id: 'shell.sync-conflict', rootFamily: 'page' },
  { id: 'shell.upstream-health', rootFamily: 'page' },
  { id: 'shell.auth-expired', rootFamily: 'page' },
  { id: 'shell.data-error', rootFamily: 'page' },
  { id: 'shell.confirm-dialog', rootFamily: 'overlay' },
  { id: 'shell.text-dialog', rootFamily: 'overlay' },

  // Ten live route surfaces.
  { id: 'route.dashboard', rootFamily: 'page' },
  { id: 'route.overview', rootFamily: 'page' },
  { id: 'route.holdings', rootFamily: 'page' },
  { id: 'route.news', rootFamily: 'page' },
  { id: 'route.daily', rootFamily: 'page' },
  { id: 'route.trade', rootFamily: 'page' },
  { id: 'route.log', rootFamily: 'page' },
  { id: 'route.watchlist', rootFamily: 'page' },
  { id: 'route.events', rootFamily: 'page' },
  { id: 'route.research', rootFamily: 'page' },

  // Holdings.
  { id: 'holdings.list', rootFamily: 'page' },
  { id: 'holdings.agate', rootFamily: 'page' },
  { id: 'holdings.spectrum', rootFamily: 'page' },
  { id: 'holdings.drawer.base', rootFamily: 'overlay' },
  { id: 'holdings.drawer.news', rootFamily: 'overlay' },
  { id: 'holdings.drawer.hidden-filter', rootFamily: 'overlay' },
  { id: 'holdings.thesis-modal', rootFamily: 'overlay' },

  // News and events.
  { id: 'news.empty', rootFamily: 'page' },
  { id: 'news.populated', rootFamily: 'page' },
  { id: 'news.timeline.lanes', rootFamily: 'page' },
  { id: 'news.timeline.window.editorial-9d', rootFamily: 'page' },
  { id: 'news.timeline.window.week', rootFamily: 'page' },
  { id: 'news.timeline.window.month', rootFamily: 'page' },
  { id: 'news.timeline.window.quarter', rootFamily: 'page' },
  { id: 'news.timeline.window.all', rootFamily: 'page' },
  {
    id: 'news.timeline.tooltip',
    rootFamily: 'page',
    stateRoot: '.info-cta-tooltip-wrap:has(.info-cta-tooltip)',
  },
  { id: 'news.event-drawer', rootFamily: 'overlay' },

  // Daily state machine.
  { id: 'daily.waiting', rootFamily: 'page' },
  { id: 'daily.partial', rootFamily: 'page' },
  { id: 'daily.ready', rootFamily: 'page' },
  { id: 'daily.archive', rootFamily: 'page', stateRoot: '[data-testid="daily-archive-timeline"]' },
  {
    id: 'daily.breakdown.collapsed',
    rootFamily: 'page',
    stateRoot:
      '[data-testid="stock-breakdown-collapsed"]:has([data-testid="stock-breakdown-expand-button"])',
  },
  {
    id: 'daily.breakdown.expanded',
    rootFamily: 'page',
    stateRoot:
      '[data-testid="stock-breakdown-collapsed"]:has([data-testid="stock-breakdown-collapsed-list"])',
  },

  // Trade wizard.
  { id: 'trade.disclaimer', rootFamily: 'overlay' },
  { id: 'trade.step1.file', rootFamily: 'page' },
  { id: 'trade.step1.text', rootFamily: 'page' },
  { id: 'trade.step1.manual', rootFamily: 'page' },
  {
    id: 'trade.step1.screenshot-unavailable',
    rootFamily: 'page',
    stateRoot: '.trade-functional-panel:has([data-testid="trade-screenshot-unavailable"])',
  },
  { id: 'trade.step2', rootFamily: 'page' },
  { id: 'trade.step3', rootFamily: 'page' },
  { id: 'trade.step4', rootFamily: 'page' },

  // Log.
  { id: 'log.empty', rootFamily: 'page' },
  { id: 'log.populated', rootFamily: 'page' },
  { id: 'log.search', rootFamily: 'page' },
  { id: 'log.filter', rootFamily: 'page' },
  { id: 'log.selected-row', rootFamily: 'page' },

  // Watchlist.
  { id: 'watchlist.empty', rootFamily: 'page' },
  { id: 'watchlist.populated', rootFamily: 'page' },
  { id: 'watchlist.expanded', rootFamily: 'page' },
  { id: 'watchlist.editor', rootFamily: 'page' },
  { id: 'watchlist.delete-confirm', rootFamily: 'overlay' },
])

export const GLOBAL_TAP_TARGET_SCENARIO_IDS = Object.freeze(
  GLOBAL_TAP_TARGET_SCENARIOS.map((scenario) => scenario.id)
)

export const GLOBAL_TAP_TARGET_ROOT_FAMILIES = Object.freeze(
  Array.from(new Set(GLOBAL_TAP_TARGET_SCENARIOS.map((scenario) => scenario.rootFamily)))
)

/**
 * Checkpoints reached through an interaction that can silently not happen (#886 F5). The spec
 * refuses to audit one unless its state root is visible and holds at least one measured
 * control: a body-wide audit stays green when the state never rendered, because the rest of
 * the page still has controls.
 */
export const GLOBAL_TAP_TARGET_STATE_ROOTS = Object.freeze(
  Object.fromEntries(
    GLOBAL_TAP_TARGET_SCENARIOS.filter((scenario) => scenario.stateRoot).map((scenario) => [
      scenario.id,
      scenario.stateRoot,
    ])
  )
)

/**
 * Named fixture groups executed at both 320px and 375px. The union of their
 * checkpoints must exactly equal the scenario catalog above.
 */
export const GLOBAL_TAP_TARGET_RUNTIME_FIXTURES = Object.freeze([
  {
    id: 'shell-chrome',
    scenarioIds: ['shell.base', 'shell.mobile-actions', 'shell.mobile-tabs'],
  },
  {
    id: 'shell-cmdk',
    scenarioIds: ['shell.cmdk.empty', 'shell.cmdk.results'],
  },
  {
    id: 'shell-onboarding',
    scenarioIds: [
      'shell.onboarding.step1',
      'shell.onboarding.step2',
      'shell.onboarding.step3',
      'shell.onboarding.step4',
    ],
  },
  {
    id: 'shell-system-surfaces',
    scenarioIds: [
      'shell.sync-conflict',
      'shell.upstream-health',
      'shell.auth-expired',
      'shell.data-error',
      'shell.confirm-dialog',
      'shell.text-dialog',
    ],
  },
  {
    id: 'route-matrix',
    scenarioIds: [
      'route.dashboard',
      'route.overview',
      'route.holdings',
      'route.news',
      'route.daily',
      'route.trade',
      'route.log',
      'route.watchlist',
      'route.events',
      'route.research',
    ],
  },
  {
    id: 'holdings-views',
    scenarioIds: ['holdings.list', 'holdings.agate', 'holdings.spectrum'],
  },
  {
    id: 'holdings-drawer',
    scenarioIds: ['holdings.drawer.base', 'holdings.drawer.news', 'holdings.drawer.hidden-filter'],
  },
  { id: 'holdings-thesis', scenarioIds: ['holdings.thesis-modal'] },
  { id: 'news-empty', scenarioIds: ['news.empty'] },
  { id: 'news-populated', scenarioIds: ['news.populated'] },
  {
    id: 'news-timeline',
    scenarioIds: [
      'news.timeline.lanes',
      'news.timeline.window.editorial-9d',
      'news.timeline.window.week',
      'news.timeline.window.month',
      'news.timeline.window.quarter',
      'news.timeline.window.all',
      'news.timeline.tooltip',
      'news.event-drawer',
    ],
  },
  { id: 'daily-waiting', scenarioIds: ['daily.waiting'] },
  { id: 'daily-partial', scenarioIds: ['daily.partial'] },
  {
    id: 'daily-ready',
    scenarioIds: [
      'daily.ready',
      'daily.archive',
      'daily.breakdown.collapsed',
      'daily.breakdown.expanded',
    ],
  },
  {
    id: 'trade-wizard',
    scenarioIds: [
      'trade.disclaimer',
      'trade.step1.file',
      'trade.step1.text',
      'trade.step1.manual',
      'trade.step1.screenshot-unavailable',
      'trade.step2',
      'trade.step3',
      'trade.step4',
    ],
  },
  {
    id: 'log-states',
    scenarioIds: ['log.empty', 'log.populated', 'log.search', 'log.filter', 'log.selected-row'],
  },
  { id: 'watchlist-empty', scenarioIds: ['watchlist.empty'] },
  {
    id: 'watchlist-populated',
    scenarioIds: [
      'watchlist.populated',
      'watchlist.expanded',
      'watchlist.editor',
      'watchlist.delete-confirm',
    ],
  },
])

/**
 * Compare the checkpoints a fixture declares with the ones its handler actually audited. A
 * handler that skips a state, or audits one twice, would otherwise pass on its failures alone.
 *
 * @param {string} fixtureId
 * @param {readonly string[]} declared
 * @param {readonly string[]} audited
 * @returns {string | null} null when every declared checkpoint was audited exactly once
 */
export function describeCheckpointCoverageMismatch(fixtureId, declared, audited) {
  const remaining = [...audited]
  const missing = []
  for (const scenarioId of declared) {
    const index = remaining.indexOf(scenarioId)
    if (index === -1) missing.push(scenarioId)
    else remaining.splice(index, 1)
  }
  if (missing.length === 0 && remaining.length === 0) return null
  return [
    `[global-tap-target] ${fixtureId}: audited checkpoints differ from the fixture declaration`,
    `  declared but never audited: ${JSON.stringify(missing)}`,
    `  audited but not declared, or audited again: ${JSON.stringify(remaining)}`,
  ].join('\n')
}

export const GLOBAL_TAP_TARGET_FIXTURE_BASE_URL = String(
  process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/'
).trim()

export const GLOBAL_TAP_TARGET_WATCHLIST = Object.freeze([
  {
    code: '2454',
    name: '聯發科',
    currentPrice: 1120,
    currentPriceAsOf: '2026-04-28',
    entryPrice: 1080,
    status: '追蹤中',
    catalyst: '法說後確認毛利率走勢',
    note: '站回月線再評估',
    scKey: '觀察',
  },
])

export { CANONICAL_HOLDINGS, CANONICAL_LOG_ROWS, CANONICAL_NEWS_EVENTS, SCREENSHOT_PARITY_NOW_ISO }

const GLOBAL_TAP_TARGET_READY_ROWS = Object.freeze([
  {
    code: '2330',
    name: '台積電',
    changePct: 1.8,
    todayPct: 1.8,
    weight: 42,
    signal: '順風 · 加碼有理',
    rowKind: 'ai',
    signalStatus: 'ok',
    aiJudgment: '外資回補且站穩季線，按原計畫續抱。',
    verdictLine: '結論：順風，按原計畫續抱。',
    evidenceBullets: ['外資轉買', '站穩季線'],
  },
  {
    code: '3017',
    name: '奇鋐',
    changePct: -1.2,
    todayPct: -1.2,
    weight: 24,
    signal: '逆風 · 留意停損',
    rowKind: 'ai',
    signalStatus: 'ok',
    aiJudgment: '量價轉弱，先檢查原本停損條件。',
    verdictLine: '結論：逆風，檢查停損條件。',
    evidenceBullets: ['量能下降', '跌破五日線'],
  },
])

function buildGlobalTapTargetReadyReport({
  id = 'global-tap-ready-20260428',
  date = '2026/04/28',
  time = '13:36',
} = {}) {
  return {
    id,
    date,
    time,
    totalTodayPnl: 18420,
    totalTodayPnlPct: 0.61,
    changes: GLOBAL_TAP_TARGET_READY_ROWS,
    perfRows: GLOBAL_TAP_TARGET_READY_ROWS,
    stockBreakdownRows: GLOBAL_TAP_TARGET_READY_ROWS,
    stockSignalMeta: {
      source: 'ai-stock-signals',
      validCount: GLOBAL_TAP_TARGET_READY_ROWS.length,
    },
    analysisStatus: 'succeeded',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    aiInsight: '收盤資料與個股訊號都已確認，先按原計畫檢查。',
    conclusionHeadline: '今天先守住紀律，再決定下一步。',
    conclusionAccent: '守住紀律',
    conclusionPullquote: '訊號已確認；明天開盤前，逐檔檢查原本的加減碼條件。',
    signalSummary: '兩檔訊號已完成確認。',
    weeklyHitRate: 80,
    weeklyHitRateBreakdown: { hits: 4, total: 5 },
  }
}

export const GLOBAL_TAP_TARGET_READY_REPORT = Object.freeze(buildGlobalTapTargetReadyReport())
export const GLOBAL_TAP_TARGET_READY_HISTORY = Object.freeze([
  buildGlobalTapTargetReadyReport({
    id: 'global-tap-ready-20260427',
    date: '2026/04/27',
    time: '18:40',
  }),
])
export const GLOBAL_TAP_TARGET_READY_STORAGE = Object.freeze({
  [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-daily-report-v1`]: GLOBAL_TAP_TARGET_READY_REPORT,
  [`pf-${SCREENSHOT_PARITY_PORTFOLIO_ID}-analysis-history-v1`]: GLOBAL_TAP_TARGET_READY_HISTORY,
})

function appUrl(pathname) {
  return new URL(pathname, GLOBAL_TAP_TARGET_FIXTURE_BASE_URL).toString()
}

/**
 * Keep browser module loading on Vite while isolating runtime API data.
 *
 * Exported as a pure route handler so the resource-type split has a fast
 * mutation tooth without opening a browser.
 *
 * @param {import('@playwright/test').Route} route
 */
export async function handleApiFallbackRoute(route) {
  // The live app imports shared browser modules from api/_lib. Only stub
  // runtime data requests; module scripts must continue through Vite.
  if (!['fetch', 'xhr'].includes(route.request().resourceType())) {
    await route.fallback()
    return
  }
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true }),
  })
}

async function installApiFallback(page) {
  await page.route('**/api/**', handleApiFallbackRoute)
}

async function installReadyAuthBootstrap(page) {
  await page.route('**/api/session/bootstrap', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    })
  })
}

async function replaceBrainFixture(page, { holdings, events, history = [] }) {
  // This removes only the named brain fixture. The separately registered
  // `**/api/**` fallback remains underneath it.
  await page.unroute('**/api/brain**')
  await page.route('**/api/brain**', async (route) => {
    const request = route.request()
    const method = request.method().toUpperCase()
    let action = ''
    if (method === 'GET') {
      action = new URL(request.url()).searchParams.get('action') || ''
    } else {
      try {
        action = JSON.parse(request.postData() || '{}')?.action || ''
      } catch {
        action = ''
      }
    }

    let payload = { ok: true }
    if (method === 'GET' || action.startsWith('load-')) {
      if (action === 'brain' || action === 'load-brain') payload = { brain: null }
      else if (action === 'history' || action === 'load-history') payload = { history }
      else if (action === 'load-holdings') payload = { holdings }
      else if (action === 'load-events') payload = { events }
      else payload = { holdings, events, history, brain: null }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

/**
 * Seed the real `src/main.jsx` runtime with deterministic data.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{
 *   pathname: string
 *   marker: string
 *   captureState?: Record<string, unknown>
 *   jsonStorage?: Record<string, unknown>
 *   rawStorage?: Record<string, string | number>
 *   removeStorage?: string[]
 *   holdings?: any[]
 *   events?: any[]
 *   history?: any[]
 *   targetReports?: any[]
 *   keepScreenshotParityState?: boolean
 * }} options
 */
export async function openGlobalTapTargetApp(page, options) {
  const captureState = {
    tab: 'dashboard',
    dailyState: 'ready',
    device: 'mobile',
    ...(options.captureState || {}),
  }
  // Register the broad fallback first. Playwright runs later matching routes
  // first, so the typed fixtures below still own their explicit endpoints.
  await installApiFallback(page)
  await installReadyAuthBootstrap(page)
  await seedScreenshotParityState(page, {
    surfaceId: `global-tap-target:${captureState.tab}`,
    captureState,
  })
  await page.addInitScript(
    ({ jsonStorage, rawStorage, removeStorage, keepScreenshotParityState }) => {
      // Keep deterministic design-state inputs (trade step / log selection)
      // but do not enable canonical capture mode: that mode intentionally hides
      // Cmd-K, onboarding, and the disclaimer, which this matrix must audit.
      if (!keepScreenshotParityState) delete window.__screenshotParityState
      for (const [key, value] of Object.entries(jsonStorage)) {
        window.localStorage.setItem(key, JSON.stringify(value))
      }
      for (const [key, value] of Object.entries(rawStorage)) {
        window.localStorage.setItem(key, String(value))
      }
      for (const key of removeStorage) window.localStorage.removeItem(key)
    },
    {
      jsonStorage: options.jsonStorage || {},
      rawStorage: options.rawStorage || {},
      removeStorage: options.removeStorage || [],
      keepScreenshotParityState: options.keepScreenshotParityState === true,
    }
  )

  const holdings = options.holdings || CANONICAL_HOLDINGS
  const events = options.events || CANONICAL_NEWS_EVENTS
  if (options.holdings || options.events || options.history) {
    await replaceBrainFixture(page, {
      holdings,
      events,
      history: options.history || [],
    })
  }

  if (options.targetReports) {
    await page.unroute('**/api/target-prices*')
    await page.route('**/api/target-prices*', async (route) => {
      const code = new URL(route.request().url()).searchParams.get('code') || '3443'
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          code,
          targets: { reports: options.targetReports, updatedAt: SCREENSHOT_PARITY_NOW_ISO },
        }),
      })
    })
  }

  await page.goto(appUrl(options.pathname), {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  })
  await page.locator(options.marker).first().waitFor({
    state: 'visible',
    timeout: 30000,
  })
  await page.waitForTimeout(80)
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} scenario
 */
export async function openGlobalTapTargetHarness(page, scenario) {
  const url = new URL(
    '/tests/e2e/fixtures/global-tap-target-harness.html',
    GLOBAL_TAP_TARGET_FIXTURE_BASE_URL
  )
  url.searchParams.set('scenario', scenario)
  await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForTimeout(50)
}

// Deliberately reference-only: no owner attestation or operational distance.
export const GLOBAL_TAP_TARGET_DRAWER_REPORTS = Object.freeze([
  {
    code: '3443',
    firm: '來源尺寸參考',
    target: 100,
    date: null,
    sourceUrl: 'https://reports.example/drawer/reference',
  },
])

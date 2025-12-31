// @ts-check

const PORTFOLIO_ID = 'me'
const CANONICAL_NOW_MS = Date.parse('2026-04-24T12:40:00+08:00')
const CANONICAL_NOW_ISO = '2026-04-24T04:40:00.000Z'
const CANONICAL_MARKET_DATE = '2026-04-24'

const CANONICAL_HOLDINGS = [
  { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500, type: '股票' },
  { code: '2308', name: '台達電', qty: 4, cost: 820, price: 866, value: 3464, type: '股票' },
]

const CANONICAL_HISTORY = [
  {
    id: 'daily-history-20260423',
    date: '2026/04/23',
    time: '18:40',
    totalTodayPnl: 640,
    totalTodayPnlPct: 0.42,
    changes: [
      {
        code: '2330',
        name: '台積電',
        price: 950,
        changePct: 1.2,
        todayPnl: 480,
        aiSummary: '權值股續強，隔日先確認量能。',
      },
    ],
    eventAssessments: [
      {
        eventId: 'close-check-2330',
        title: '台積電量能延續',
        todayImpact: 'positive',
        summary: '昨日判斷方向正確，今日續看外資買盤。',
        correct: true,
      },
    ],
    aiInsight: '昨日判斷命中，今天先等盤後資料完成再做新結論。',
    analysisStage: 'legacy',
    analysisStageLabel: '既有版本',
    analysisVersion: 1,
  },
]

const CANONICAL_PARTIAL_REPORT = {
  id: 'daily-partial-20260424',
  date: '2026/04/24',
  time: '14:30',
  totalTodayPnl: 520,
  totalTodayPnlPct: 0.41,
  changes: [{ code: '2330', name: '台積電', changePct: 1.2, todayPnl: 480 }],
  analysisStage: 't0-preliminary',
}

const CANONICAL_READY_REPORT = {
  ...CANONICAL_PARTIAL_REPORT,
  id: 'daily-ready-20260424',
  time: '18:40',
  aiInsight: '權值股續強但隔日仍需確認量能，先守既有持倉紀律。',
  analysisStage: 'legacy',
  analysisStageLabel: '既有版本',
  eventAssessments: CANONICAL_HISTORY[0].eventAssessments,
}

const CANONICAL_BRAIN = null
const CANONICAL_EVENTS = []
const CANONICAL_RESEARCH_REPORTS = []

/**
 * Seed deterministic runtime state for production canonical visual specs.
 *
 * Capture-state schema:
 * - `tab`: portfolio route tab to open and persist in `pf-{portfolioId}-last-active-tab-v1`;
 *   this keeps route state and sticky tab state aligned after reloads.
 * - `dailyState`: one of `waiting`, `partial`, or `ready`; used by the spec URL and by the
 *   sticky `pf-{portfolioId}-daily-report-v1` fallback below.
 * - `device`: forwarded to `window.__designState` for parity with the canvas capture schema.
 * - `dailyReport`: optional explicit sticky daily report. When omitted, `waiting` seeds `null`,
 *   while `partial` and `ready` seed stable fixture reports.
 *
 * Storage seed schema and purpose:
 * - `pf-portfolios-v1`, `pf-active-portfolio-v1`, `pf-view-mode-v1`, `pf-schema-version`:
 *   minimum portfolio shell contract for the production route.
 * - `pf-onboarding-completed-v1`: raw ISO string so the onboarding overlay never covers pixels.
 * - `pf-{portfolioId}-last-active-tab-v1`: raw tab string, matching tabPersistence writes.
 * - `pf-{portfolioId}-holdings-v2`, market price cache/sync, history, research, brain,
 *   targets, fundamentals, dossiers, and refresh metadata: JSON payloads matching the app
 *   persistence schema so portfolio metrics and history are deterministic.
 * - `pf-{portfolioId}-daily-report-v1`: sticky report/null used when a row needs to prove
 *   ready/partial/waiting behavior without leaking user-local state into screenshots.
 *
 * API stub schema and purpose:
 * - `/api/brain`: deterministic holdings/events/history/brain load plus no-op save responses.
 * - `/api/research`: deterministic empty research list.
 * - `/api/target-prices`, `/api/portfolio-snapshots`, `/api/twse-market-data`,
 *   `/api/analyst-reports`, `/api/tracked-stocks`: deterministic empty read models for
 *   secondary panels that may mount during the route.
 *
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} captureState
 */
export async function seedCanonicalState(page, captureState) {
  const designState = normalizeCaptureState(captureState)
  const jsonStorage = buildJsonStorage(designState)
  const rawStorage = buildRawStorage(designState)

  // Freeze Date without freezing the timers needed by the production splash/React.
  await page.clock.setFixedTime(CANONICAL_NOW_MS)
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return route.abort()
    if (url.pathname === '/api/session/bootstrap') return fulfillJson(route, { ok: true })
    if (url.pathname.startsWith('/api/'))
      return route.fulfill({ status: 404, json: { error: 'fixture: unavailable' } })
    return route.continue()
  })
  await page.addInitScript(
    ({ designState, jsonStorage, rawStorage }) => {
      window.localStorage.clear()
      window.sessionStorage.clear()
      window.__designState = designState

      for (const [key, value] of Object.entries(jsonStorage)) {
        window.localStorage.setItem(key, JSON.stringify(value))
      }
      for (const [key, value] of Object.entries(rawStorage)) {
        window.localStorage.setItem(key, String(value))
      }
    },
    { designState, jsonStorage, rawStorage }
  )

  await stubBrainApi(page)
  await stubResearchApi(page)
  await stubSecondaryApis(page)
}

/**
 * @param {Record<string, unknown>} captureState
 */
function normalizeCaptureState(captureState) {
  const state = captureState && typeof captureState === 'object' ? captureState : {}
  const tab = normalizeString(state.tab) || 'daily'
  const dailyState = normalizeDailyState(state.dailyState)
  const device = normalizeString(state.device) || 'desktop'

  return {
    ...state,
    tab,
    dailyState,
    device,
  }
}

/**
 * @param {unknown} value
 */
function normalizeDailyState(value) {
  const state = normalizeString(value)
  return ['waiting', 'partial', 'ready'].includes(state) ? state : 'waiting'
}

/**
 * @param {unknown} value
 */
function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * @param {Record<string, unknown>} designState
 */
function buildRawStorage(designState) {
  return {
    'pf-onboarding-completed-v1': CANONICAL_NOW_ISO,
    [`pf-${PORTFOLIO_ID}-last-active-tab-v1`]: designState.tab,
  }
}

/**
 * @param {Record<string, unknown>} designState
 */
function buildJsonStorage(designState) {
  return {
    'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
    'pf-active-portfolio-v1': PORTFOLIO_ID,
    'pf-view-mode-v1': 'portfolio',
    'pf-schema-version': 3,
    'pf-cloud-sync-at': String(CANONICAL_NOW_MS),
    'pf-analysis-cloud-sync-at': String(CANONICAL_NOW_MS),
    'pf-research-cloud-sync-at': String(CANONICAL_NOW_MS),
    'pf-market-price-cache-v1': {
      marketDate: CANONICAL_MARKET_DATE,
      syncedAt: CANONICAL_NOW_ISO,
      source: 'twse',
      status: 'success',
      prices: {
        2330: { price: 950, yesterday: 939, change: 11, changePct: 1.2 },
        2308: { price: 866, yesterday: 869, change: -3, changePct: -0.4 },
      },
    },
    'pf-market-price-sync-v1': {
      marketDate: CANONICAL_MARKET_DATE,
      syncedAt: CANONICAL_NOW_ISO,
      status: 'success',
      codes: ['2330', '2308'],
      failedCodes: [],
    },
    [`pf-${PORTFOLIO_ID}-holdings-v2`]: CANONICAL_HOLDINGS,
    [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [],
    [`pf-${PORTFOLIO_ID}-news-events-v1`]: CANONICAL_EVENTS,
    [`pf-${PORTFOLIO_ID}-daily-report-v1`]: resolveDailyReportSeed(designState),
    [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: CANONICAL_HISTORY,
    [`pf-${PORTFOLIO_ID}-research-history-v1`]: [],
    [`pf-${PORTFOLIO_ID}-brain-v1`]: CANONICAL_BRAIN,
    [`pf-${PORTFOLIO_ID}-targets-v1`]: {},
    [`pf-${PORTFOLIO_ID}-fundamentals-v1`]: {},
    [`pf-${PORTFOLIO_ID}-analyst-reports-v1`]: {},
    [`pf-${PORTFOLIO_ID}-holding-dossiers-v1`]: [],
    [`pf-${PORTFOLIO_ID}-report-refresh-meta-v1`]: {},
  }
}

/**
 * @param {Record<string, unknown>} designState
 */
function resolveDailyReportSeed(designState) {
  if (Object.hasOwn(designState, 'dailyReport')) return designState.dailyReport ?? null
  if (designState.dailyState === 'partial') return CANONICAL_PARTIAL_REPORT
  if (designState.dailyState === 'ready') return CANONICAL_READY_REPORT
  return null
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function stubBrainApi(page) {
  await page.route('**/api/brain**', async (route) => {
    const request = route.request()
    const method = request.method().toUpperCase()
    const url = new URL(request.url())

    if (method === 'GET') {
      const action = url.searchParams.get('action')
      if (action === 'brain') return fulfillJson(route, { brain: CANONICAL_BRAIN })
      if (action === 'history') return fulfillJson(route, { history: CANONICAL_HISTORY })
      return fulfillJson(route, {
        holdings: CANONICAL_HOLDINGS,
        events: CANONICAL_EVENTS,
        history: CANONICAL_HISTORY,
        brain: CANONICAL_BRAIN,
      })
    }

    if (method === 'POST') {
      const action = parsePostAction(request.postData())
      if (action === 'load-holdings') return fulfillJson(route, { holdings: CANONICAL_HOLDINGS })
      if (action === 'load-events') return fulfillJson(route, { events: CANONICAL_EVENTS })
      if (action === 'load-brain') return fulfillJson(route, { brain: CANONICAL_BRAIN })
      if (action === 'load-history') return fulfillJson(route, { history: CANONICAL_HISTORY })
      return fulfillJson(route, { ok: true })
    }

    return fulfillJson(route, { ok: true })
  })
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function stubResearchApi(page) {
  await page.route('**/api/research*', async (route) => {
    await fulfillJson(route, { reports: CANONICAL_RESEARCH_REPORTS })
  })
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function stubSecondaryApis(page) {
  await page.route('**/api/target-prices*', async (route) => {
    const code = new URL(route.request().url()).searchParams.get('code') || ''
    await fulfillJson(route, { code, reports: [], updatedAt: null, isNew: false })
  })
  await page.route('**/api/portfolio-snapshots*', async (route) => {
    await fulfillJson(route, { snapshots: [] })
  })
  await page.route('**/api/twse-market-data*', async (route) => {
    await fulfillJson(route, { items: [] })
  })
  await page.route('**/api/analyst-reports*', async (route) => {
    await fulfillJson(route, { items: [], reports: [] })
  })
  await page.route('**/api/tracked-stocks*', async (route) => {
    await fulfillJson(route, { trackedStocks: [] })
  })
}

/**
 * @param {string | null} raw
 */
function parsePostAction(raw) {
  try {
    return normalizeString(JSON.parse(raw || '{}')?.action)
  } catch {
    return ''
  }
}

/**
 * @param {import('@playwright/test').Route} route
 * @param {unknown} payload
 */
async function fulfillJson(route, payload) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  })
}

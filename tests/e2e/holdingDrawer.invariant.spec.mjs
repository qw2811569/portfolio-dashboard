import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runAxeProbe } from './helpers/axe-probe.mjs'
import { PORTFOLIO_BASE_URL } from './support/qaHelpers.mjs'

const PORTFOLIO_ID = 'me'
const HOLDINGS_ROUTE = `/portfolio/${PORTFOLIO_ID}/holdings`
const ARTIFACT_DIR = resolve(process.cwd(), '.tmp/w3-f2-f5-batch')
const PR_B_ARTIFACT_DIR = resolve(process.cwd(), '.tmp/w3-pr-b-f4-f6-batch')
const DOSSIER_STORAGE_KEY = `pf-${PORTFOLIO_ID}-holding-dossiers-v1`
const DRAWER_QUERY_KEYS = ['stock', 'drawer', 'expandedStock', 'expandedHoldingCode']
const OPEN_DRAWER_QUERY_KEYS = ['stock', 'drawer']
const DRAWER_MUTATION_CASE = String(process.env.W3_DRAWER_MUTATION_CASE || '').trim()
const DRAWER_MUTATION_CASES = ['url', 'focus', 'body', 'scroll', 'cache', 'chip']

const HOLDINGS = [
  {
    code: '2330',
    name: '台積電',
    qty: 10,
    cost: 900,
    price: 950,
    value: 9500,
    type: '股票',
    industry: '半導體',
  },
  {
    code: '2454',
    name: '聯發科',
    qty: 4,
    cost: 1180,
    price: 1250,
    value: 5000,
    type: '股票',
    industry: 'IC 設計',
  },
]

const DOSSIERS = [
  {
    code: '2330',
    name: '台積電',
    displayName: '台積電',
    stockMeta: { industry: '半導體', strategy: '成長股', themes: ['AI', '先進製程'] },
    position: {
      qty: 10,
      cost: 900,
      price: 950,
      value: 9500,
      pnl: 500,
      pct: 5.56,
      type: '股票',
      industry: '半導體',
    },
    thesis: {
      summary: 'AI 需求延續，先進製程與 CoWoS 是主軸。',
      text: 'AI 需求延續，先進製程與 CoWoS 是主軸。',
      pillars: [
        { id: 'p1', label: '先進製程需求', status: 'on_track', note: '接單穩定' },
        { id: 'p2', label: 'CoWoS 產能', status: 'watch', note: '月營收需追蹤' },
      ],
    },
    valuation: {
      currentPrice: 950,
      per: 24.5,
      pbr: 7.2,
      dividendYield: 0.021,
      targetPrice: 1180,
      targetDate: '2026-04-24',
      targetSource: '元大',
      peBand: { lower: 18, upper: 30 },
    },
    targets: [{ firm: '元大', target: 1180, date: '2026-04-24' }],
    targetAggregate: { lowerBound: 900, upperBound: 1200, rateDate: '2026-04-24' },
    freshness: {
      statuses: { targets: 'fresh', fundamentals: 'aging', daily: 'fresh', events: 'fresh' },
      targets: '2026-04-24',
      fundamentals: '2026-04-20',
      daily: '2026-04-24',
      events: '2026-04-25',
    },
    risk: {
      active: [
        {
          type: 'warning',
          startDate: '2026-04-24',
          reason: 'W3 invariant risk chip fixture',
          daysRemaining: 2,
        },
      ],
    },
    fundamentals: { updatedAt: '2026-04-20T08:00:00.000Z' },
    recentDailyMentions: [
      { date: '2026-04-24', body: '台積電先看先進製程接單是否續強。' },
      { date: '2026-04-23', body: 'CoWoS 產能仍是追蹤重點。' },
    ],
    latestResearchSlice: {
      date: '2026-04-24',
      headline: '台積電研究',
      summary: '先進製程擴產節奏仍在主線上。',
      sourceReportId: 'research-2330',
    },
    relatedEvents: [
      { date: '2026-04-25', label: '法說會追蹤', status: 'tracking', source: 'calendar' },
    ],
    institutionalFlow: {
      recent: [
        { date: '2026-04-24', foreign: 1200, investment: 100, dealer: -80 },
        { date: '2026-04-23', foreign: 800, investment: 50, dealer: -20 },
      ],
    },
    shareholding: [
      { date: '2026-05-06', foreignShareRatio: 61.85, foreignUpperLimitRatio: 100 },
      { date: '2026-05-05', foreignShareRatio: 61.72, foreignUpperLimitRatio: 100 },
      { date: '2026-05-04', foreignShareRatio: 61.64, foreignUpperLimitRatio: 100 },
      { date: '2026-05-03', foreignShareRatio: 61.51, foreignUpperLimitRatio: 100 },
      { date: '2026-05-02', foreignShareRatio: 61.3, foreignUpperLimitRatio: 100 },
    ],
    shareholdingFlow: {
      lastUpdated: '2026-05-06',
      currentForeignRatio: 61.85,
      deltaForeignRatio5d: 0.55,
      upperLimitRatio: 100,
      proximity: 61.85,
      series: [
        { date: '2026-05-02', foreignShareRatio: 61.3 },
        { date: '2026-05-03', foreignShareRatio: 61.51 },
        { date: '2026-05-04', foreignShareRatio: 61.64 },
        { date: '2026-05-05', foreignShareRatio: 61.72 },
        { date: '2026-05-06', foreignShareRatio: 61.85 },
      ],
    },
  },
  {
    code: '2454',
    name: '聯發科',
    displayName: '聯發科',
    stockMeta: { industry: 'IC 設計', strategy: '成長股', themes: ['手機', '邊緣 AI'] },
    position: {
      qty: 4,
      cost: 1180,
      price: 1250,
      value: 5000,
      pnl: 280,
      pct: 5.93,
      type: '股票',
      industry: 'IC 設計',
    },
    thesis: {
      summary: '手機復甦與邊緣 AI 產品週期提供支撐。',
      text: '手機復甦與邊緣 AI 產品週期提供支撐。',
      pillars: [
        { id: 'p1', label: '旗艦晶片', status: 'on_track', note: '新品週期支撐' },
        { id: 'p2', label: '毛利率', status: 'watch', note: '產品組合需追蹤' },
      ],
    },
    valuation: {
      currentPrice: 1250,
      per: 18.2,
      pbr: 4.1,
      dividendYield: 0.035,
      targetPrice: 1420,
      targetDate: '2026-04-24',
      targetSource: '凱基',
      peBand: { lower: 12, upper: 22 },
    },
    targets: [{ firm: '凱基', target: 1420, date: '2026-04-24' }],
    targetAggregate: { lowerBound: 1100, upperBound: 1500, rateDate: '2026-04-24' },
    freshness: {
      statuses: { targets: 'fresh', fundamentals: 'fresh', daily: 'aging', events: 'aging' },
      targets: '2026-04-24',
      fundamentals: '2026-04-22',
      daily: '2026-04-20',
      events: '2026-04-26',
    },
    fundamentals: { updatedAt: '2026-04-22T08:00:00.000Z' },
    recentDailyMentions: [
      { date: '2026-04-24', body: '聯發科看手機復甦與 AI SoC 進度。' },
      { date: '2026-04-23', body: '毛利率與庫存水位仍要同步追蹤。' },
    ],
    latestResearchSlice: {
      date: '2026-04-24',
      headline: '聯發科研究',
      summary: '邊緣 AI 產品週期帶動估值重估。',
      sourceReportId: 'research-2454',
    },
    relatedEvents: [
      { date: '2026-04-26', label: '新品發表', status: 'tracking', source: 'calendar' },
    ],
    institutionalFlow: {
      recent: [
        { date: '2026-04-24', foreign: 600, investment: 80, dealer: 40 },
        { date: '2026-04-23', foreign: 120, investment: 60, dealer: -10 },
      ],
    },
  },
]

const NULL_FRESHNESS_HARNESS_DETAIL = {
  code: '2330',
  displayName: '台積電',
  position: {
    qty: 10,
    cost: 900,
    price: 950,
    value: 9500,
    pnl: 500,
    pct: 5.56,
    type: '股票',
    industry: '半導體',
  },
  valuation: {
    currentPrice: 950,
    targetPrice: 1180,
    dividendYield: 0.021,
  },
  freshness: null,
  completeness: {
    targets: 'present',
    fundamentals: 'absent',
    news: 'absent',
    kb: 'absent',
    valuation: 'present',
    institutional: 'absent',
  },
  thesis: { text: 'AI 需求延續，先進製程與 CoWoS 是主軸。', pillars: [] },
  recentDailyMentions: [],
  relatedEvents: [],
  institutionalFlow: null,
}

const RISK_ACTIVE_HARNESS_DETAIL = {
  ...NULL_FRESHNESS_HARNESS_DETAIL,
  freshness: {
    statuses: { targets: 'fresh', fundamentals: 'fresh', daily: 'fresh', events: 'fresh' },
    targets: '2026-06-04',
    fundamentals: '2026-06-04',
    daily: '2026-06-04',
    events: '2026-06-04',
  },
  risk: {
    active: [
      {
        type: 'warning',
        startDate: '2026-06-01',
        reason: 'W3 invariant risk chip fixture',
        daysRemaining: null,
      },
    ],
  },
}

const NO_RISK_HARNESS_DETAIL = {
  ...RISK_ACTIVE_HARNESS_DETAIL,
  code: '2454',
  displayName: '聯發科',
  position: {
    qty: 4,
    cost: 1180,
    price: 1250,
    value: 5000,
    pnl: 280,
    pct: 5.93,
    type: '股票',
    industry: 'IC 設計',
  },
  valuation: {
    currentPrice: 1250,
    targetPrice: 1420,
    dividendYield: 0.035,
  },
  risk: { active: [] },
}

const SEEDED_STORAGE = {
  'pf-onboarding-completed-v1': '2026-04-24T00:00:00.000Z',
  'trade-disclaimer-v1-ack-at': '2026-04-24T00:00:00.000Z',
  'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
  'pf-active-portfolio-v1': PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: HOLDINGS,
  [DOSSIER_STORAGE_KEY]: DOSSIERS,
  [`pf-${PORTFOLIO_ID}-news-events-v1`]: [
    {
      id: 'evt-2330',
      title: '台積電法說會',
      eventDate: '2026-04-25',
      status: 'pending',
      stocks: ['2330 台積電'],
      type: '法說',
    },
    {
      id: 'evt-2454',
      title: '聯發科新品發表',
      eventDate: '2026-04-26',
      status: 'pending',
      stocks: ['2454 聯發科'],
      type: '產品',
    },
  ],
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [
    {
      id: 'daily-t0',
      date: '2026-04-23',
      analysisStage: 't0-preliminary',
      changes: [
        { code: '2330', price: 940, changePct: -0.8, todayPnl: -80 },
        { code: '2454', price: 1220, changePct: 1.1, todayPnl: 55 },
      ],
    },
  ],
  [`pf-${PORTFOLIO_ID}-daily-report-v1`]: {
    id: 'daily-t1',
    date: '2026-04-24',
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    changes: [
      { code: '2330', price: 950, changePct: 1.2, todayPnl: 128 },
      { code: '2454', price: 1250, changePct: 0.9, todayPnl: 45 },
    ],
    eventAssessments: [
      {
        eventId: 'evt-2330',
        title: '台積電法說後追蹤',
        summary: '台積電法說顯示先進製程需求仍穩。',
      },
    ],
    aiInsight: '2330 與 2454 都維持主線，但估值節奏不同。',
  },
  [`pf-${PORTFOLIO_ID}-research-history-v1`]: [
    {
      id: 'research-2330',
      timestamp: Date.parse('2026-04-24T09:10:00.000Z'),
      title: '台積電研究',
      summary: '整體研究摘要',
      stockSummaries: [{ code: '2330', summary: '先進製程擴產節奏仍在主線上。' }],
    },
    {
      id: 'research-2454',
      timestamp: Date.parse('2026-04-24T09:20:00.000Z'),
      title: '聯發科研究',
      summary: 'IC 設計研究摘要',
      stockSummaries: [{ code: '2454', summary: '邊緣 AI 產品週期帶動估值重估。' }],
    },
  ],
  [`pf-${PORTFOLIO_ID}-brain-v1`]: {
    lastUpdate: '2026-04-24',
    evolution: 'AI 半導體主線穩，但各股估值節奏不同。',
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

function routeUrl({ search = '', viewMode = 'spectrum' } = {}) {
  const url = new URL(HOLDINGS_ROUTE, PORTFOLIO_BASE_URL)
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''))
  params.set('__w3view', viewMode)
  url.search = params.toString()
  return url.toString()
}

function drawerKeysFromUrl(href, keys = DRAWER_QUERY_KEYS) {
  const params = new URL(href).searchParams
  return keys.filter((key) => params.has(key))
}

function writeJsonArtifact(fileName, payload) {
  mkdirSync(ARTIFACT_DIR, { recursive: true })
  writeFileSync(resolve(ARTIFACT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`)
}

function writePrBJsonArtifact(fileName, payload) {
  mkdirSync(PR_B_ARTIFACT_DIR, { recursive: true })
  writeFileSync(resolve(PR_B_ARTIFACT_DIR, fileName), `${JSON.stringify(payload, null, 2)}\n`)
}

function createDeferred() {
  let resolveDeferred = () => {}
  const promise = new Promise((resolvePromise) => {
    resolveDeferred = resolvePromise
  })
  return { promise, resolve: resolveDeferred }
}

function valuationPayloadFor(code, marker) {
  const dossier = DOSSIERS.find((item) => item.code === code) || DOSSIERS[0]
  const targetByMarker = {
    'A-prime': 1888,
    'F2-deferred': 1999,
    'F2-preserve': 2111,
    'F5-cross': 2444,
    'B-edge-hit': 2555,
    'B-edge-miss': 2888,
    'B-miss': 2777,
    'A-race-late': 3333,
    'B-race': 2666,
  }
  const currentByCode = code === '2454' ? 1333 : 944
  return {
    ...dossier.valuation,
    currentPrice: currentByCode,
    targetPrice: targetByMarker[marker] || (code === '2454' ? 2555 : 1777),
    targetSource: 'fresh',
    updatedAt: marker,
  }
}

function createValuationRouteController(state) {
  const queues = new Map()
  const pending = []
  let autoIndex = 0

  function enqueue(code, { marker, defer = false } = {}) {
    const normalizedCode = String(code || '').trim()
    const queue = queues.get(normalizedCode) || []
    queue.push({ marker, defer })
    queues.set(normalizedCode, queue)
  }

  function nextScript(code) {
    const queue = queues.get(code) || []
    const script = queue.shift()
    if (queue.length === 0) queues.delete(code)
    else queues.set(code, queue)
    if (script) return script
    autoIndex += 1
    return { marker: `${code}-auto-${autoIndex}`, defer: false }
  }

  async function fulfillPending(code, marker) {
    const index = pending.findIndex(
      (item) => item.code === code && (!marker || item.marker === marker)
    )
    if (index < 0)
      throw new Error(`No pending valuation route for ${code}${marker ? `/${marker}` : ''}`)
    const [item] = pending.splice(index, 1)
    item.release()
    await item.done
  }

  return { enqueue, nextScript, pending, fulfillPending }
}

function valuationTraceCount(state, { phase, code, marker }) {
  return state.valuationTrace.filter(
    (entry) =>
      (!phase || entry.phase === phase) &&
      (!code || entry.code === code) &&
      (!marker || entry.marker === marker)
  ).length
}

async function routeValuationForDrawerInvariants(page, state, controller) {
  await page.route('**/api/valuation?code=*', async (route) => {
    const url = new URL(route.request().url())
    const code = url.searchParams.get('code') || ''
    const script = controller.nextScript(code)
    const marker = script.marker
    state.apiRequests.push('/api/valuation')
    state.valuationTrace.push({ phase: 'request', code, marker })

    const fulfill = async () => {
      state.valuationTrace.push({ phase: 'fulfill', code, marker })
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(valuationPayloadFor(code, marker)),
      })
    }

    if (script.defer) {
      const deferred = createDeferred()
      const done = deferred.promise.then(fulfill)
      controller.pending.push({ code, marker, release: deferred.resolve, done })
      await done
      return
    }

    await fulfill()
  })
}

async function seedStorage(page) {
  await page.addInitScript(
    ({ seed, portfolioId, dossierStorageKey }) => {
      const params = new URL(window.location.href).searchParams
      const viewMode = params.get('__w3view') || 'spectrum'
      const storageSeed = JSON.parse(JSON.stringify(seed || {}))
      if (params.get('__w3freshness') === 'null') {
        storageSeed[dossierStorageKey] = (storageSeed[dossierStorageKey] || []).map((dossier) =>
          dossier?.code === '2330' ? { ...dossier, freshness: null } : dossier
        )
      }
      window.localStorage.clear()
      window.sessionStorage.clear()
      for (const [key, value] of Object.entries(storageSeed)) {
        window.localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
      }
      window.localStorage.setItem(`pf-${portfolioId}-holdings-view-v1`, viewMode)
      window.localStorage.setItem(`pf-${portfolioId}-holdings-view-mobile-v2`, viewMode)
      window.localStorage.setItem(`pf-${portfolioId}-holdings-metric-v1`, 'cumulative')
    },
    { seed: SEEDED_STORAGE, portfolioId: PORTFOLIO_ID, dossierStorageKey: DOSSIER_STORAGE_KEY }
  )
}

async function stubApis(page, state, { valuationDelayMs = 500, skipValuation = false } = {}) {
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    let payload = null

    if (
      !url.pathname.startsWith('/api/') ||
      url.pathname.startsWith('/api/_lib/') ||
      url.pathname.endsWith('.js')
    ) {
      await route.continue()
      return
    }

    state.apiRequests.push(url.pathname)

    if (url.pathname === '/api/valuation' && skipValuation) {
      await route.fallback()
      return
    }

    if (url.pathname === '/api/valuation') {
      const code = url.searchParams.get('code') || ''
      const dossier = DOSSIERS.find((item) => item.code === code) || DOSSIERS[0]
      await new Promise((resolveDelay) => setTimeout(resolveDelay, valuationDelayMs))
      payload = dossier.valuation
    } else if (url.pathname === '/api/brain') {
      if (request.method() === 'GET') {
        const action = url.searchParams.get('action')
        if (action === 'brain') payload = { brain: SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-brain-v1`] }
        else if (action === 'history') {
          payload = { history: SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-analysis-history-v1`] }
        } else payload = { holdings: HOLDINGS, events: [], history: [], brain: null }
      } else if (request.method() === 'POST') {
        let action = ''
        try {
          action = JSON.parse(request.postData() || '{}')?.action || ''
        } catch {
          action = ''
        }
        if (action === 'load-holdings') payload = { holdings: HOLDINGS }
        else if (action === 'load-events') {
          payload = { events: SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-news-events-v1`] }
        } else if (['save-holdings', 'save-events', 'save-brain'].includes(action)) {
          payload = { ok: true }
        } else payload = { holdings: [], events: [], history: [], brain: null }
      }
    } else if (url.pathname === '/api/research') {
      payload = { reports: SEEDED_STORAGE[`pf-${PORTFOLIO_ID}-research-history-v1`] }
    } else if (url.pathname === '/api/analyst-reports') {
      payload = { items: [], reports: [] }
    } else if (url.pathname === '/api/tracked-stocks') {
      payload = { trackedStocks: [] }
    } else if (url.pathname === '/api/target-prices') {
      payload = { reports: [], updatedAt: null, isNew: false }
    } else if (url.pathname === '/api/morning-note') {
      payload = { note: null }
    } else if (url.pathname === '/api/twse') {
      payload = { msgArray: [] }
    } else {
      payload = {}
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

function createArtifactState(page) {
  mkdirSync(ARTIFACT_DIR, { recursive: true })
  const state = {
    activeElement: [],
    urlQuery: [],
    bodyOverflow: [],
    consoleErrors: [],
    pageErrors: [],
    responseErrors: [],
    apiRequests: [],
    chipState: [],
    axeTrace: [],
    valuationTrace: [],
    scrollTrace: [],
    desktopScreenshotWritten: false,
    mobileScreenshotWritten: false,
    chipSkeletonScreenshotWritten: false,
    chipFinalScreenshotWritten: false,
  }

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/^Failed to load resource:/i.test(text)) return
    state.consoleErrors.push(text)
  })
  page.on('pageerror', (error) => {
    state.pageErrors.push(error.message)
  })
  page.on('response', (response) => {
    if (response.status() < 400) return
    state.responseErrors.push(
      `${response.status()} ${response.request().resourceType()} ${response.url()}`
    )
  })

  return state
}

async function recordState(page, state, label) {
  const activeElement = await page.evaluate(() => {
    const active = document.activeElement
    if (!active) return null
    return {
      tagName: active.tagName,
      testId: active.closest('[data-testid]')?.getAttribute('data-testid') || '',
      id: active.id || '',
      role: active.getAttribute('role') || '',
      ariaLabel: active.getAttribute('aria-label') || '',
      text: String(active.textContent || '')
        .trim()
        .slice(0, 120),
    }
  })
  const bodyOverflow = await page.evaluate(() => ({
    overflow: document.body.style.overflow,
    drawerOpenClass: document.body.classList.contains('drawer-open'),
  }))
  const href = page.url()
  const query = Object.fromEntries(new URL(href).searchParams.entries())

  state.activeElement.push({ label, activeElement })
  state.urlQuery.push({
    label,
    href,
    query,
    presentDrawerKeys: drawerKeysFromUrl(href),
  })
  state.bodyOverflow.push({ label, ...bodyOverflow })
}

async function flushArtifacts(page, state) {
  mkdirSync(ARTIFACT_DIR, { recursive: true })
  writeJsonArtifact('playwright-active-element-trace.json', state.activeElement)
  writeJsonArtifact('playwright-url-query-trace.json', state.urlQuery)
  writeJsonArtifact('playwright-body-overflow-trace.json', state.bodyOverflow)
  writeJsonArtifact('playwright-chip-state-trace.json', state.chipState)
  writeJsonArtifact('playwright-cache-key-trace.json', state.valuationTrace)
  writeJsonArtifact('playwright-scroll-trace.json', state.scrollTrace)
  writeFileSync(
    resolve(ARTIFACT_DIR, 'console-errors.log'),
    [
      ...state.consoleErrors.map((message) => `console: ${message}`),
      ...state.pageErrors.map((message) => `pageerror: ${message}`),
      ...state.responseErrors.map((message) => `response: ${message}`),
    ].join('\n')
  )

  if (!state.desktopScreenshotWritten) {
    await page
      .screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'desktop-drawer-close.png'),
          fullPage: true,
        })
      )
      .catch(() => {})
  }
  if (!state.mobileScreenshotWritten) {
    await page
      .screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'mobile-drawer-close.png'),
          fullPage: true,
        })
      )
      .catch(() => {})
  }
}

async function openRoute(page, { search = '', viewMode = 'spectrum', viewport = null } = {}) {
  if (viewport) await page.setViewportSize(viewport)
  await page.goto(routeUrl({ search, viewMode }), {
    waitUntil: 'domcontentloaded',
    timeout: 120000,
  })
  await page.waitForLoadState('networkidle').catch(() => {})
  if (viewMode === 'list') await expect(page.getByTestId('holding-row-2330')).toBeVisible()
  else await expect(page.getByTestId('holdings-glance-spectrum-bar-2330')).toBeVisible()
}

async function renderHoldingDetailHarness(
  page,
  detail,
  { viewport = { width: 1440, height: 900 } } = {}
) {
  await page.setViewportSize(viewport)
  await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
  const componentModuleUrl = new URL(
    '/src/components/holdings/HoldingDetailPane.jsx',
    PORTFOLIO_BASE_URL
  )
  const componentModule = await page.request.get(componentModuleUrl.toString())
  const componentSource = await componentModule.text()
  const reactVersionHash = componentSource.match(/react\.js\?v=([^"';]+)/)?.[1]
  if (!reactVersionHash) throw new Error('Unable to resolve Vite React module hash')

  await page.evaluate((nextDetail) => {
    document.body.innerHTML = '<div id="f1-holding-detail-harness"></div>'
    document.body.style.overflow = ''
    document.body.className = ''
    window.__F1_HOLDING_DETAIL__ = nextDetail
  }, detail)

  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactVersionHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactVersionHash}";
      import HoldingDetailPane from "/src/components/holdings/HoldingDetailPane.jsx";
      const { createRoot } = ReactDOMClient;
      const root = createRoot(document.getElementById("f1-holding-detail-harness"));
      let renderIndex = 0;
      let currentRenderKey = "0";

      function Harness({ detail }) {
        const [open, setOpen] = React.useState(true);
        return React.createElement(HoldingDetailPane, {
          open,
          detail,
          portfolioTotalValue: 14400,
          onClose: () => setOpen(false),
        });
      }

      window.__F1_RENDER_HOLDING_DETAIL__ = (nextDetail) => {
        renderIndex += 1;
        currentRenderKey = String(renderIndex);
        root.render(
          React.createElement(Harness, {
            key: currentRenderKey,
            detail: nextDetail,
          })
        );
      };

      window.__F1_UPDATE_HOLDING_DETAIL__ = (nextDetail) => {
        root.render(
          React.createElement(Harness, {
            key: currentRenderKey,
            detail: nextDetail,
          })
        );
      };

      window.__F1_RENDER_HOLDING_DETAIL__(window.__F1_HOLDING_DETAIL__);
    `,
  })
  await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible({ timeout: 10000 })
}

async function rerenderHoldingDetailHarness(page, detail) {
  await page.evaluate((nextDetail) => {
    window.__F1_RENDER_HOLDING_DETAIL__(nextDetail)
  }, detail)
  await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible({ timeout: 10000 })
  await expect(page.getByTestId('holding-drawer-canonical-code')).toContainText(detail.code)
}

async function updateHoldingDetailHarness(page, detail) {
  await page.evaluate((nextDetail) => {
    window.__F1_UPDATE_HOLDING_DETAIL__(nextDetail)
  }, detail)
  await expect(page.getByTestId('holding-detail-pane-desktop')).toBeVisible({ timeout: 10000 })
  await expect(page.getByTestId('holding-drawer-canonical-code')).toContainText(detail.code)
}

async function expectDrawerFor(page, code, { mobile = false } = {}) {
  const pane = page.getByTestId(
    mobile ? 'holding-detail-pane-mobile' : 'holding-detail-pane-desktop'
  )
  await expect(pane).toBeVisible({ timeout: 10000 })
  await expect(page.getByTestId('holding-drawer-canonical-code')).toContainText(code)
  await expect.poll(() => new URL(page.url()).searchParams.get('stock')).toBe(code)
  return pane
}

async function openFromSpectrum(page, code) {
  const trigger = page.getByTestId(`holdings-glance-spectrum-bar-${code}`)
  await trigger.click()
  await expectDrawerFor(page, code)
  return trigger
}

async function openFromExpandedCta(page, code, { mobile = false } = {}) {
  const row = page.getByTestId(`holding-row-${code}`)
  await row.scrollIntoViewIfNeeded()
  await row.click()
  const cta = page.getByTestId(`holding-expanded-detail-${code}`)
  await expect(cta).toBeVisible({ timeout: 10000 })
  await cta.click()
  await expectDrawerFor(page, code, { mobile })
  return cta
}

async function expectClosed(page) {
  await expect(
    page.locator(
      '[data-testid="holding-detail-pane-desktop"], [data-testid="holding-detail-pane-mobile"]'
    )
  ).toHaveCount(0, { timeout: 10000 })
}

async function expectNoDrawerKeys(page) {
  await expect.poll(() => drawerKeysFromUrl(page.url())).toEqual([])
}

async function expectNoOpenDrawerKeys(page) {
  await expect.poll(() => drawerKeysFromUrl(page.url(), OPEN_DRAWER_QUERY_KEYS)).toEqual([])
}

async function expectBodyUnlocked(page) {
  await expect
    .poll(async () => page.evaluate(() => document.body.classList.contains('drawer-open')))
    .toBe(false)
  const overflow = await page.evaluate(() => document.body.style.overflow)
  expect(['', 'auto']).toContain(overflow)
}

async function expectBodyLocked(page) {
  await expect.poll(async () => page.evaluate(() => document.body.style.overflow)).toBe('hidden')
  await expect
    .poll(async () => page.evaluate(() => document.body.classList.contains('drawer-open')))
    .toBe(true)
}

async function readFreshnessChipSnapshot(page, label) {
  const list = page.getByTestId('holding-drawer-freshness-list')
  await expect(list).toHaveCount(1)
  return list.evaluate((node, snapshotLabel) => {
    const chips = Array.from(
      node.querySelectorAll('[data-testid^="holding-drawer-freshness-chip-"]')
    ).map((chip) => {
      const id = chip.getAttribute('data-testid') || ''
      return {
        id,
        key: id.replace('holding-drawer-freshness-chip-', ''),
        className: chip.getAttribute('class') || '',
        text: String(chip.textContent || '').trim(),
      }
    })
    const skeletons = Array.from(
      node.querySelectorAll('[data-testid^="holding-drawer-freshness-skeleton-"]')
    ).map((chip) => chip.getAttribute('data-testid') || '')
    return {
      label: snapshotLabel,
      phase: node.getAttribute('data-chip-phase') || '',
      ariaBusy: node.getAttribute('aria-busy') || '',
      text: String(node.textContent || '').trim(),
      chipCount: chips.length,
      chipIds: chips.map((chip) => chip.id),
      chipKeys: chips.map((chip) => chip.key),
      chipClasses: chips.map((chip) => chip.className),
      chips,
      skeletonCount: skeletons.length,
      skeletonIds: skeletons,
    }
  }, label)
}

async function recordFreshnessSnapshots(page, state, label, { samples = 6, intervalMs = 50 } = {}) {
  const snapshots = []
  for (let i = 0; i < samples; i += 1) {
    const snapshot = await readFreshnessChipSnapshot(page, `${label}:sample-${i}`)
    snapshots.push(snapshot)
    state.chipState.push({ kind: 'freshness', ...snapshot })
    await page.waitForTimeout(intervalMs)
  }
  return snapshots
}

async function readRiskChipSnapshot(page, label) {
  const row = page.getByTestId('holding-drawer-risk-row')
  await expect(row).toHaveCount(1)
  return row.evaluate((node, snapshotLabel) => {
    const chips = Array.from(node.querySelectorAll('[data-testid="holding-drawer-risk-chip"]')).map(
      (chip) => ({
        className: chip.getAttribute('class') || '',
        text: String(chip.textContent || '').trim(),
      })
    )
    return {
      label: snapshotLabel,
      phase: node.getAttribute('data-chip-phase') || '',
      hidden: node.hasAttribute('hidden'),
      rowClassName: node.getAttribute('class') || '',
      chipCount: chips.length,
      chips,
    }
  }, label)
}

async function recordRiskSnapshots(page, state, label, { samples = 8, intervalMs = 60 } = {}) {
  const snapshots = []
  for (let i = 0; i < samples; i += 1) {
    const snapshot = await readRiskChipSnapshot(page, `${label}:sample-${i}`)
    snapshots.push(snapshot)
    state.chipState.push({ kind: 'risk', ...snapshot })
    await page.waitForTimeout(intervalMs)
  }
  return snapshots
}

async function closeWithTopButton(page, state, label) {
  await recordState(page, state, `${label}:open`)
  await page.getByTestId('holding-detail-pane-close-top').click()
  await expectClosed(page)
  await expectNoDrawerKeys(page)
  await expectBodyUnlocked(page)
  await recordState(page, state, `${label}:closed`)
}

async function resetBrowserValuationCache(page) {
  await page.evaluate(async () => {
    if (window.location.href === 'about:blank') return
    const module = await import('/src/hooks/useHoldingValuation.js')
    module.__resetHoldingValuationCacheForTests()
  })
}

async function readDrawerScrollSnapshot(page, testId, label) {
  const pane = page.getByTestId(testId)
  await expect(pane).toBeVisible({ timeout: 10000 })
  return pane.evaluate((el, snapshotLabel) => {
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight)
    return {
      label: snapshotLabel,
      testId: el.getAttribute('data-testid') || '',
      top: el.scrollTop,
      maxTop,
      clientHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    }
  }, label)
}

async function waitForStableDrawerScroll(page, testId, stableMs = 160) {
  const deadline = Date.now() + 5000
  let lastTop = null
  let stableStart = Date.now()
  let latest = null

  while (Date.now() < deadline) {
    latest = await readDrawerScrollSnapshot(page, testId, 'stable-sample')
    if (lastTop === null || Math.abs(latest.top - lastTop) > 0.5) {
      lastTop = latest.top
      stableStart = Date.now()
    } else if (Date.now() - stableStart >= stableMs) {
      return latest
    }
    await page.waitForTimeout(25)
  }

  throw new Error(`Drawer scroll did not settle within 5000ms for ${testId}`)
}

function expectScrollPreserved(before, after, tolerance = 6) {
  const expectedTop = Math.min(before.top, after.maxTop)
  expect(after.top).toBeGreaterThanOrEqual(Math.max(0, expectedTop - tolerance))
  expect(after.top).toBeLessThanOrEqual(expectedTop + tolerance)
}

function expectScrollReset(snapshot, tolerance = 4) {
  expect(snapshot.top).toBeLessThanOrEqual(tolerance)
}

async function recordStableDrawerScroll(
  page,
  state,
  label,
  { testId = 'holding-detail-pane-desktop' } = {}
) {
  const snapshot = {
    ...(await waitForStableDrawerScroll(page, testId, 160)),
    label,
  }
  state.scrollTrace.push({ kind: 'snapshot', label, snapshot })
  return snapshot
}

async function wheelDrawerToMiddle(
  page,
  state,
  label,
  { testId = 'holding-detail-pane-desktop', minTop = 120 } = {}
) {
  const pane = page.getByTestId(testId)
  await expect(pane).toBeVisible({ timeout: 10000 })
  const initial = await readDrawerScrollSnapshot(page, testId, `${label}:initial`)
  expect(initial.maxTop).toBeGreaterThan(minTop)

  const box = await pane.boundingBox()
  if (!box) throw new Error(`Drawer panel ${testId} has no bounding box`)
  await pane.hover({
    position: {
      x: Math.floor(box.width / 2),
      y: Math.floor(Math.min(box.height / 2, box.height - 8)),
    },
  })
  for (let index = 0; index < 4; index += 1) {
    await page.mouse.wheel(0, 360)
    await page.waitForTimeout(30)
  }

  await expect
    .poll(async () => {
      const snapshot = await readDrawerScrollSnapshot(page, testId, `${label}:threshold`)
      return snapshot.top
    })
    .toBeGreaterThan(minTop)

  const stable = {
    ...(await waitForStableDrawerScroll(page, testId, 160)),
    label: `${label}:stable-mid`,
  }
  state.scrollTrace.push({ kind: 'wheel-mid', label, initial, stable })
  return stable
}

async function runScrollPreservationHarness(
  page,
  state,
  label,
  triggerRerender,
  { testId = 'holding-detail-pane-desktop', midScreenshot = null, afterScreenshot = null } = {}
) {
  const before = await wheelDrawerToMiddle(page, state, `${label}:wheel`, { testId })
  if (midScreenshot) {
    await page.screenshot(
      guardScreenshotOptions({ path: resolve(ARTIFACT_DIR, midScreenshot), fullPage: true })
    )
  }

  await triggerRerender(before)

  const after = {
    ...(await waitForStableDrawerScroll(page, testId, 160)),
    label: `${label}:after`,
  }
  expectScrollPreserved(before, after)
  state.scrollTrace.push({
    kind: 'preserve',
    label,
    before,
    after,
    expectedTop: Math.min(before.top, after.maxTop),
  })
  if (afterScreenshot) {
    await page.screenshot(
      guardScreenshotOptions({ path: resolve(ARTIFACT_DIR, afterScreenshot), fullPage: true })
    )
  }
  await recordState(page, state, label)
  return { before, after }
}

async function setDrawerStockViaHistory(page, code) {
  await page.evaluate((nextCode) => {
    const url = new URL(window.location.href)
    url.searchParams.set('stock', nextCode)
    window.history.pushState({}, '', url)
    window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
  }, code)
  await expectDrawerFor(page, code)
}

async function setupDrawerInvariantRoutes(page) {
  await seedStorage(page)
  const state = createArtifactState(page)
  const valuationRoute = createValuationRouteController(state)
  await routeValuationForDrawerInvariants(page, state, valuationRoute)
  await stubApis(page, state, { skipValuation: true })
  return { state, valuationRoute }
}

test('shareholding section renders with data-state=ready when flow data present', async ({
  page,
}) => {
  const { state } = await setupDrawerInvariantRoutes(page)

  try {
    await renderHoldingDetailHarness(page, DOSSIERS[0])

    const section = page.getByTestId('holding-drawer-shareholding-flow')
    await expect(section).toBeVisible()
    await expect(section).toHaveAttribute('data-state', 'ready')
    await expect(section.locator('.holding-drawer-shareholding-bar').first()).toBeVisible()
    expect(
      await section.locator('.holding-drawer-shareholding-bar').count()
    ).toBeGreaterThanOrEqual(1)

    const deltaAriaLabel = await page
      .getByTestId('holding-drawer-shareholding-delta')
      .getAttribute('aria-label')
    expect(deltaAriaLabel).toBeTruthy()
    await expect(page.getByTestId('holding-drawer-shareholding-meta')).toContainText(
      /上限|已使用|更新/
    )
    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('shareholding section renders with data-state=empty when flow data absent', async ({
  page,
}) => {
  const { state } = await setupDrawerInvariantRoutes(page)

  try {
    await renderHoldingDetailHarness(page, { ...DOSSIERS[1], shareholding: [] })

    const section = page.getByTestId('holding-drawer-shareholding-empty')
    await expect(section).toBeVisible()
    await expect(section).toHaveAttribute('data-state', 'empty')
    await expect(section).toContainText('這一檔沒有外資持股資料')
    await expect(page.getByTestId('holding-drawer-shareholding-flow')).toHaveCount(0)
    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 drawer invariant replay · 10 inherited probes + F-1 chip probes', async ({ page }) => {
  await seedStorage(page)
  const state = createArtifactState(page)
  const valuationRoute = createValuationRouteController(state)
  await routeValuationForDrawerInvariants(page, state, valuationRoute)
  await stubApis(page, state, { skipValuation: true })

  try {
    await test.step('Probe 1 · desktop X close from spectrum trigger', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      const trigger = await openFromSpectrum(page, '2330')
      await expectBodyLocked(page)
      await expect(page.getByTestId('holding-detail-pane-desktop')).toHaveCSS('opacity', '1')
      const drawerAxe = await runAxeProbe(page, {
        include: '[data-testid="holding-detail-pane-desktop"]',
      })
      state.axeTrace.push({
        scope: 'drawer',
        include: '[data-testid="holding-detail-pane-desktop"]',
        violationCount: drawerAxe.violationCount,
        summary: drawerAxe.summary,
        details: drawerAxe.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.map((node) => ({
            target: node.target,
            html: node.html,
            failureSummary: node.failureSummary,
            any: node.any,
          })),
        })),
      })
      writePrBJsonArtifact('playwright-axe-trace.drawer.json', state.axeTrace)
      expect(drawerAxe.violationCount).toBe(0)

      const topClose = page.getByTestId('holding-detail-pane-close-top')
      await expect(topClose).toBeFocused()
      const closeFocusStyle = await topClose.evaluate((node) => {
        const style = window.getComputedStyle(node)
        return {
          outlineStyle: style.outlineStyle,
          outlineWidth: style.outlineWidth,
        }
      })
      expect(closeFocusStyle.outlineStyle).not.toBe('none')
      expect(closeFocusStyle.outlineWidth).not.toBe('0px')
      mkdirSync(PR_B_ARTIFACT_DIR, { recursive: true })
      await page.screenshot(
        guardScreenshotOptions({
          path: resolve(PR_B_ARTIFACT_DIR, 'desktop-drawer-focus-visible.png'),
          fullPage: true,
        })
      )
      await closeWithTopButton(page, state, 'probe1-x-close')
      await expect(trigger).toBeFocused()
      await page.screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'desktop-drawer-close.png'),
          fullPage: true,
        })
      )
      state.desktopScreenshotWritten = true

      await page.goBack()
      await expectClosed(page)
      await expectNoOpenDrawerKeys(page)
      await recordState(page, state, 'probe1-close-then-back:no-reopen')
    })

    await test.step('Probe 2 · desktop Escape close from spectrum trigger', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      const trigger = await openFromSpectrum(page, '2330')
      await recordState(page, state, 'probe2-escape:open')
      await page.keyboard.press('Escape')
      await expectClosed(page)
      await expectNoDrawerKeys(page)
      await expectBodyUnlocked(page)
      await expect(trigger).toBeFocused()
      await recordState(page, state, 'probe2-escape:closed')
    })

    await test.step('Probe 3 · desktop backdrop outside coordinate closes', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      await openFromSpectrum(page, '2330')
      await recordState(page, state, 'probe3-backdrop:open')
      await page.mouse.click(20, 20)
      await expectClosed(page)
      await expectNoDrawerKeys(page)
      await expectBodyUnlocked(page)
      await recordState(page, state, 'probe3-backdrop:closed')
    })

    await test.step('Probe 4 · browser Back while drawer is open closes path', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      await openFromSpectrum(page, '2330')
      await recordState(page, state, 'probe4-history-back:open')
      await page.goBack()
      await expectClosed(page)
      await expectNoOpenDrawerKeys(page)
      await expectBodyUnlocked(page)
      await recordState(page, state, 'probe4-history-back:closed')
    })

    await test.step('Probe 5 · stock A close then stock B open has fresh URL and content', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      await openFromSpectrum(page, '2330')
      const valuationA = await page.getByTestId('holding-drawer-valuation-grid').textContent()
      await closeWithTopButton(page, state, 'probe5-stock-a-close')
      await openFromSpectrum(page, '2454')
      await expect(page.getByTestId('holding-drawer-canonical-title')).toContainText('聯發科')
      await expect.poll(() => new URL(page.url()).searchParams.get('stock')).toBe('2454')
      const valuationB = await page.getByTestId('holding-drawer-valuation-grid').textContent()
      expect(valuationB).not.toBe(valuationA)
      await recordState(page, state, 'probe5-stock-b:open')
      await closeWithTopButton(page, state, 'probe5-stock-b-close')
    })

    await test.step('Probe 6 · drawer scroll survives production deferred valuation re-render', async () => {
      await resetBrowserValuationCache(page)
      valuationRoute.enqueue('2330', { marker: 'F2-deferred', defer: true })
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'F2-deferred' })
        )
        .toBe(1)
      await runScrollPreservationHarness(
        page,
        state,
        'probe6-f2-deferred-valuation-scroll-preserved',
        async () => {
          await valuationRoute.fulfillPending('2330', 'F2-deferred')
          await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$1,999')
        },
        {
          midScreenshot: 'desktop-scroll-mid.png',
          afterScreenshot: 'desktop-scroll-after-rerender.png',
        }
      )
      await recordState(page, state, 'probe6-scroll-preserved')
      await closeWithTopButton(page, state, 'probe6-scroll-close')
    })

    await test.step('Probe 7 · F-1 chip atomic false-pass probes', async () => {
      await test.step('F-1 false-pass 1 · no fake freshness endpoint; valuation is delayed re-render trigger', async () => {
        const apiStart = state.apiRequests.length
        await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
        await openFromSpectrum(page, '2330')
        await expect.poll(() => state.apiRequests.slice(apiStart)).toContain('/api/valuation')
        const apiPaths = state.apiRequests.slice(apiStart)
        expect(apiPaths).toContain('/api/valuation')
        expect(apiPaths).not.toContain('/api/holdings/freshness')
        await recordState(page, state, 'probe7-f1-no-fake-freshness-endpoint')
        await closeWithTopButton(page, state, 'probe7-f1-no-fake-freshness-close')
      })

      await test.step('F-1 false-pass 2 · null freshness renders skeleton, not latest/pending final', async () => {
        await renderHoldingDetailHarness(page, NULL_FRESHNESS_HARNESS_DETAIL, {
          viewport: { width: 1440, height: 360 },
        })
        const skeletonSnapshot = await readFreshnessChipSnapshot(page, 'probe7-f1-null-freshness')
        state.chipState.push({ kind: 'freshness', ...skeletonSnapshot })
        expect(skeletonSnapshot.phase).toBe('skeleton')
        expect(skeletonSnapshot.ariaBusy).toBe('true')
        expect(skeletonSnapshot.chipCount).toBe(0)
        expect(skeletonSnapshot.skeletonCount).toBe(4)
        expect(skeletonSnapshot.text).not.toMatch(/最新\s*(?:待補|未蒐集)/)
        await recordFreshnessSnapshots(page, state, 'probe7-f1-null-freshness-sustained', {
          samples: 4,
          intervalMs: 60,
        })
        await page.screenshot(
          guardScreenshotOptions({
            path: resolve(ARTIFACT_DIR, 'desktop-chip-skeleton.png'),
            fullPage: true,
          })
        )
        state.chipSkeletonScreenshotWritten = true
        const skeletonScrollBefore = await wheelDrawerToMiddle(
          page,
          state,
          'probe7-f1-null-freshness-skeleton-mid'
        )
        await updateHoldingDetailHarness(page, DOSSIERS[0])
        const fulfilledSnapshot = await readFreshnessChipSnapshot(
          page,
          'probe7-f1-null-freshness-fulfilled'
        )
        state.chipState.push({ kind: 'freshness', ...fulfilledSnapshot })
        expect(fulfilledSnapshot.phase).toBe('final')
        expect(fulfilledSnapshot.ariaBusy).toBe('false')
        const skeletonScrollAfter = await recordStableDrawerScroll(
          page,
          state,
          'probe7-f1-null-freshness-fulfilled-scroll'
        )
        expectScrollPreserved(skeletonScrollBefore, skeletonScrollAfter)
        state.scrollTrace.push({
          kind: 'freshness-skeleton-to-final',
          label: 'probe7-f1-null-freshness',
          before: skeletonScrollBefore,
          after: skeletonScrollAfter,
        })
        await recordState(page, state, 'probe7-f1-null-freshness-fulfilled')
        await page.getByTestId('holding-detail-pane-close-top').click()
        await expectClosed(page)
        await recordState(page, state, 'probe7-f1-null-freshness-closed')
      })

      await test.step('F-1 false-pass 3 · final snapshot has exact chip ids/classes/count/order', async () => {
        await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
        await openFromSpectrum(page, '2330')
        const snapshots = await recordFreshnessSnapshots(page, state, 'probe7-f1-final-snapshot', {
          samples: 6,
          intervalMs: 60,
        })
        const finalSnapshot = snapshots.at(-1)
        expect(snapshots.map((snapshot) => snapshot.phase)).toEqual(
          Array.from({ length: snapshots.length }, () => 'final')
        )
        expect(snapshots.every((snapshot) => snapshot.ariaBusy === 'false')).toBe(true)
        expect(finalSnapshot?.chipCount).toBe(4)
        expect(finalSnapshot?.chipKeys).toEqual(['targets', 'fundamentals', 'daily', 'events'])
        expect(finalSnapshot?.chipIds).toEqual([
          'holding-drawer-freshness-chip-targets',
          'holding-drawer-freshness-chip-fundamentals',
          'holding-drawer-freshness-chip-daily',
          'holding-drawer-freshness-chip-events',
        ])
        expect(
          finalSnapshot?.chipClasses.every((className) =>
            className.includes('holding-drawer-fresh-chip')
          )
        ).toBe(true)
        await page.screenshot(
          guardScreenshotOptions({
            path: resolve(ARTIFACT_DIR, 'desktop-chip-final.png'),
            fullPage: true,
          })
        )
        state.chipFinalScreenshotWritten = true
        await recordState(page, state, 'probe7-f1-final-chip-snapshot')
        await closeWithTopButton(page, state, 'probe7-f1-final-chip-close')
      })

      await test.step('F-1 false-pass 4 · 2330 active risk cannot leak into 2454 no-risk row', async () => {
        await renderHoldingDetailHarness(page, RISK_ACTIVE_HARNESS_DETAIL)
        const activeRisk = await readRiskChipSnapshot(page, 'probe7-f1-risk-2330-active')
        state.chipState.push({ kind: 'risk', ...activeRisk })
        expect(activeRisk.phase).toBe('final')
        expect(activeRisk.chipCount).toBeGreaterThan(0)
        await page.getByTestId('holding-detail-pane-close-top').click()
        await expectClosed(page)
        await recordState(page, state, 'probe7-f1-risk-2330-close')

        await rerenderHoldingDetailHarness(page, NO_RISK_HARNESS_DETAIL)
        const immediateNoRisk = await readRiskChipSnapshot(page, 'probe7-f1-risk-2454-immediate')
        state.chipState.push({ kind: 'risk', ...immediateNoRisk })
        expect(immediateNoRisk.phase).toBe('final')
        expect(immediateNoRisk.hidden).toBe(true)
        expect(immediateNoRisk.chipCount).toBe(0)
        const noRiskSamples = await recordRiskSnapshots(
          page,
          state,
          'probe7-f1-risk-2454-sustained',
          {
            samples: 10,
            intervalMs: 60,
          }
        )
        expect(noRiskSamples.every((snapshot) => snapshot.chipCount === 0)).toBe(true)
        await recordState(page, state, 'probe7-f1-risk-2454-no-leak')
        await page.getByTestId('holding-detail-pane-close-top').click()
        await expectClosed(page)
        await recordState(page, state, 'probe7-f1-risk-2454-close')
      })
    })

    await test.step('Probe 8 · mobile real-pointer CTA close releases URL/body lock', async () => {
      await openRoute(page, {
        viewMode: 'list',
        viewport: { width: 375, height: 812 },
      })
      await openFromExpandedCta(page, '2454', { mobile: true })
      await expectBodyLocked(page)
      await recordState(page, state, 'probe8-mobile:open')
      await page.getByTestId('holding-detail-pane-close-top').click()
      await expectClosed(page)
      await expectNoDrawerKeys(page)
      await expectBodyUnlocked(page)
      await recordState(page, state, 'probe8-mobile:closed')
      await page.screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'mobile-drawer-close.png'),
          fullPage: true,
        })
      )
      state.mobileScreenshotWritten = true
    })

    await test.step('Probe 9 · desktop deeplink no-trigger close focuses fallback panel', async () => {
      await openRoute(page, {
        search: '?stock=2330',
        viewMode: 'spectrum',
        viewport: { width: 1440, height: 900 },
      })
      await expectDrawerFor(page, '2330')
      await recordState(page, state, 'probe9-deeplink:open')
      await page.getByTestId('holding-detail-pane-close-top').click()
      await expectClosed(page)
      await expectNoDrawerKeys(page)
      await expectBodyUnlocked(page)
      await expect(page.getByTestId('holdings-panel-with-rail')).toBeFocused()
      await recordState(page, state, 'probe9-deeplink:closed')
    })

    await test.step('Probe 10 · inside drawer click does not close, outside click does', async () => {
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
      const pane = await openFromSpectrum(page, '2330')
      await recordState(page, state, 'probe10-negative-geometry:open')
      const titleBox = await page.getByTestId('holding-drawer-canonical-title').boundingBox()
      if (!titleBox) throw new Error('desktop drawer title bounding box missing')
      await page.mouse.click(titleBox.x + titleBox.width / 2, titleBox.y + titleBox.height / 2)
      await expect(pane).toBeVisible()
      await expect.poll(() => new URL(page.url()).searchParams.get('stock')).toBe('2330')
      await recordState(page, state, 'probe10-negative-geometry:inside-click-kept-open')
      await page.mouse.click(20, 20)
      await expectClosed(page)
      await expectNoDrawerKeys(page)
      await expectBodyUnlocked(page)
      await recordState(page, state, 'probe10-negative-geometry:outside-click-closed')
    })

    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-3 Probe 11 · valuation cache TTL trace + B5 dual-path scroll', async ({ page }) => {
  await seedStorage(page)
  const state = createArtifactState(page)
  const valuationRoute = createValuationRouteController(state)
  await routeValuationForDrawerInvariants(page, state, valuationRoute)
  await stubApis(page, state, { skipValuation: true })

  try {
    await test.step('Probe 11 · cache miss, same-stock cache hit, and B cache miss', async () => {
      valuationRoute.enqueue('2330', { marker: 'A-prime' })
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await resetBrowserValuationCache(page)

      await openFromSpectrum(page, '2330')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'A-prime' })
        )
        .toBe(1)
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'fulfill', code: '2330', marker: 'A-prime' })
        )
        .toBe(1)
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$1,888')
      await page.screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'valuation-stock-a-final.png'),
          fullPage: true,
        })
      )
      await closeWithTopButton(page, state, 'probe11-a-prime-close')

      const aRequestCountAfterPrime = valuationTraceCount(state, {
        phase: 'request',
        code: '2330',
      })
      await openFromSpectrum(page, '2330')
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$1,888')
      await page.waitForTimeout(250)
      expect(valuationTraceCount(state, { phase: 'request', code: '2330' })).toBe(
        aRequestCountAfterPrime
      )

      await runScrollPreservationHarness(
        page,
        state,
        'probe11-b5-cache-hit-scroll-no-valuation-rerender',
        async () => {
          await page.setViewportSize({ width: 1439, height: 360 })
          await page.waitForTimeout(150)
        }
      )
      expect(valuationTraceCount(state, { phase: 'request', code: '2330' })).toBe(
        aRequestCountAfterPrime
      )
      await closeWithTopButton(page, state, 'probe11-a-cache-hit-close')

      valuationRoute.enqueue('2454', { marker: 'B-miss', defer: true })
      await openFromSpectrum(page, '2454')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2454', marker: 'B-miss' })
        )
        .toBe(1)

      await runScrollPreservationHarness(
        page,
        state,
        'probe11-b5-cache-miss-scroll-with-valuation-rerender',
        async () => {
          await valuationRoute.fulfillPending('2454', 'B-miss')
          await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,777')
        }
      )
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'fulfill', code: '2454', marker: 'B-miss' })
        )
        .toBe(1)
      await closeWithTopButton(page, state, 'probe11-b-cache-miss-close')
    })

    await test.step('Probe 11 · deferred A to B race keeps the DOM on B after late A', async () => {
      await resetBrowserValuationCache(page)
      valuationRoute.enqueue('2330', { marker: 'A-race-late', defer: true })
      valuationRoute.enqueue('2454', { marker: 'B-race' })

      await openFromSpectrum(page, '2330')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'A-race-late' })
        )
        .toBe(1)
      await closeWithTopButton(page, state, 'probe11-race-a-close-pending')

      await openFromSpectrum(page, '2454')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2454', marker: 'B-race' })
        )
        .toBe(1)
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'fulfill', code: '2454', marker: 'B-race' })
        )
        .toBe(1)
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,666')

      await valuationRoute.fulfillPending('2330', 'A-race-late')
      await page.waitForTimeout(150)
      await expect(page.getByTestId('holding-drawer-canonical-code')).toContainText('2454')
      const finalValuationText = await page
        .getByTestId('holding-drawer-valuation-grid')
        .textContent()
      expect(finalValuationText).toContain('$2,666')
      expect(finalValuationText).not.toContain('$3,333')
      await page.screenshot(
        guardScreenshotOptions({
          path: resolve(ARTIFACT_DIR, 'valuation-stock-b-final.png'),
          fullPage: true,
        })
      )
      await recordState(page, state, 'probe11-race-b-stays-final')
      await closeWithTopButton(page, state, 'probe11-race-b-close')
    })

    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-5 cross-invariant race · scroll preservation plus valuation cache', async ({ page }) => {
  const { state, valuationRoute } = await setupDrawerInvariantRoutes(page)

  try {
    await resetBrowserValuationCache(page)
    valuationRoute.enqueue('2330', { marker: 'F5-cross', defer: true })
    await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
    await openFromSpectrum(page, '2330')
    await expect
      .poll(() =>
        valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'F5-cross' })
      )
      .toBe(1)

    await runScrollPreservationHarness(page, state, 'f5-cross-scroll-cache-deferred', async () => {
      await valuationRoute.fulfillPending('2330', 'F5-cross')
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,444')
    })
    expect(valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'F5-cross' })).toBe(
      1
    )
    expect(valuationTraceCount(state, { phase: 'fulfill', code: '2330', marker: 'F5-cross' })).toBe(
      1
    )

    await closeWithTopButton(page, state, 'f5-cross-a-close-after-fill')
    await openFromSpectrum(page, '2330')
    await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,444')
    await page.waitForTimeout(250)
    expect(valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'F5-cross' })).toBe(
      1
    )
    const reopened = await recordStableDrawerScroll(page, state, 'f5-cross-cache-hit-reopen-reset')
    expectScrollReset(reopened)
    await closeWithTopButton(page, state, 'f5-cross-cache-hit-close')

    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-5 stock A to B edge probes · cache hit and cache miss from mid-scroll', async ({
  page,
}) => {
  const { state, valuationRoute } = await setupDrawerInvariantRoutes(page)

  try {
    await test.step('F-5 A to B cache-hit edge starts from A mid-scroll and resets B', async () => {
      await resetBrowserValuationCache(page)
      valuationRoute.enqueue('2454', { marker: 'B-edge-hit' })
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2454')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'fulfill', code: '2454', marker: 'B-edge-hit' })
        )
        .toBe(1)
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,555')
      const bRequestCountAfterWarm = valuationTraceCount(state, { phase: 'request', code: '2454' })
      await closeWithTopButton(page, state, 'f5-a-to-b-cache-hit-warm-b-close')

      await openFromSpectrum(page, '2330')
      const beforeSwitch = await wheelDrawerToMiddle(page, state, 'f5-a-to-b-cache-hit-a-mid')
      await setDrawerStockViaHistory(page, '2454')
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,555')
      await page.waitForTimeout(250)
      expect(valuationTraceCount(state, { phase: 'request', code: '2454' })).toBe(
        bRequestCountAfterWarm
      )
      const afterSwitch = await recordStableDrawerScroll(page, state, 'f5-a-to-b-cache-hit-b-reset')
      expectScrollReset(afterSwitch)
      state.scrollTrace.push({
        kind: 'stock-switch-cache-hit',
        label: 'f5-a-to-b-cache-hit',
        beforeSwitch,
        afterSwitch,
      })
      await closeWithTopButton(page, state, 'f5-a-to-b-cache-hit-b-close')
    })

    await test.step('F-5 A to B cache-miss edge starts from A mid-scroll and resets B', async () => {
      await resetBrowserValuationCache(page)
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      const beforeSwitch = await wheelDrawerToMiddle(page, state, 'f5-a-to-b-cache-miss-a-mid')
      const bRequestCountBeforeMiss = valuationTraceCount(state, { phase: 'request', code: '2454' })
      valuationRoute.enqueue('2454', { marker: 'B-edge-miss', defer: true })
      await setDrawerStockViaHistory(page, '2454')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2454', marker: 'B-edge-miss' })
        )
        .toBe(1)
      expect(valuationTraceCount(state, { phase: 'request', code: '2454' })).toBe(
        bRequestCountBeforeMiss + 1
      )
      const afterSwitch = await recordStableDrawerScroll(
        page,
        state,
        'f5-a-to-b-cache-miss-b-reset'
      )
      expectScrollReset(afterSwitch)
      await valuationRoute.fulfillPending('2454', 'B-edge-miss')
      await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,888')
      const afterFulfill = await recordStableDrawerScroll(
        page,
        state,
        'f5-a-to-b-cache-miss-b-after-fulfill'
      )
      expectScrollReset(afterFulfill)
      state.scrollTrace.push({
        kind: 'stock-switch-cache-miss',
        label: 'f5-a-to-b-cache-miss',
        beforeSwitch,
        afterSwitch,
        afterFulfill,
      })
      await closeWithTopButton(page, state, 'f5-a-to-b-cache-miss-b-close')
    })

    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-5 inherited impact probe · URL focus body scroll cache chip in one run', async ({
  page,
}) => {
  const { state, valuationRoute } = await setupDrawerInvariantRoutes(page)

  try {
    await resetBrowserValuationCache(page)
    valuationRoute.enqueue('2330', { marker: 'A-prime' })
    await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
    const trigger = await openFromSpectrum(page, '2330')
    await expectBodyLocked(page)
    await expect
      .poll(() => valuationTraceCount(state, { phase: 'fulfill', code: '2330', marker: 'A-prime' }))
      .toBe(1)
    await recordState(page, state, 'f5-impact-open-url-focus-body')
    const chipSnapshot = await readFreshnessChipSnapshot(page, 'f5-impact-chip-final')
    state.chipState.push({ kind: 'freshness', ...chipSnapshot })
    expect(chipSnapshot.phase).toBe('final')
    const scrollSnapshot = await wheelDrawerToMiddle(page, state, 'f5-impact-scroll-mid')
    expect(scrollSnapshot.top).toBeGreaterThan(120)
    await closeWithTopButton(page, state, 'f5-impact-close')
    await expect(trigger).toBeFocused()
    await recordState(page, state, 'f5-impact-closed-focus-return')

    expect(state.urlQuery.length).toBeGreaterThan(0)
    expect(state.activeElement.length).toBeGreaterThan(0)
    expect(state.bodyOverflow.length).toBeGreaterThan(0)
    expect(state.scrollTrace.length).toBeGreaterThan(0)
    expect(state.valuationTrace.length).toBeGreaterThan(0)
    expect(state.chipState.length).toBeGreaterThan(0)
    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-2 B1 scroll memory reset and preserve fixtures', async ({ page }) => {
  const { state, valuationRoute } = await setupDrawerInvariantRoutes(page)

  try {
    await test.step('B1a · open A, wheel mid, close, reopen A resets to top', async () => {
      await resetBrowserValuationCache(page)
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      const beforeClose = await wheelDrawerToMiddle(page, state, 'b1a-close-reopen-a-mid')
      await closeWithTopButton(page, state, 'b1a-a-close')
      await openFromSpectrum(page, '2330')
      const reopened = await recordStableDrawerScroll(page, state, 'b1a-a-reopen-reset')
      expectScrollReset(reopened)
      state.scrollTrace.push({ kind: 'close-reopen-reset', label: 'b1a', beforeClose, reopened })
      await closeWithTopButton(page, state, 'b1a-a-reopen-close')
    })

    await test.step('B1b · open A, wheel mid, fulfill valuation preserves scroll', async () => {
      await resetBrowserValuationCache(page)
      valuationRoute.enqueue('2330', { marker: 'F2-preserve', defer: true })
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      await expect
        .poll(() =>
          valuationTraceCount(state, { phase: 'request', code: '2330', marker: 'F2-preserve' })
        )
        .toBe(1)
      await runScrollPreservationHarness(
        page,
        state,
        'b1b-valuation-fulfill-preserve',
        async () => {
          await valuationRoute.fulfillPending('2330', 'F2-preserve')
          await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$2,111')
        },
        {
          midScreenshot: 'desktop-scroll-mid.png',
          afterScreenshot: 'desktop-scroll-after-rerender.png',
        }
      )
      await closeWithTopButton(page, state, 'b1b-a-close')
    })

    await test.step('B1c · open A, wheel mid, open B resets to top', async () => {
      await resetBrowserValuationCache(page)
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      const beforeSwitch = await wheelDrawerToMiddle(page, state, 'b1c-a-mid-before-b')
      await setDrawerStockViaHistory(page, '2454')
      const afterSwitch = await recordStableDrawerScroll(page, state, 'b1c-b-open-reset')
      expectScrollReset(afterSwitch)
      state.scrollTrace.push({
        kind: 'stock-switch-reset',
        label: 'b1c',
        beforeSwitch,
        afterSwitch,
      })
      await closeWithTopButton(page, state, 'b1c-b-close')
    })

    await test.step('B1d · open A, wheel mid, resize viewport preserves clamped scroll', async () => {
      await resetBrowserValuationCache(page)
      await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
      await openFromSpectrum(page, '2330')
      const beforeResize = await wheelDrawerToMiddle(page, state, 'b1d-a-mid-before-resize')
      await page.setViewportSize({ width: 1280, height: 300 })
      const afterResize = await recordStableDrawerScroll(
        page,
        state,
        'b1d-a-after-resize-preserved'
      )
      expectScrollPreserved(beforeResize, afterResize)
      state.scrollTrace.push({ kind: 'resize-preserve', label: 'b1d', beforeResize, afterResize })
      await closeWithTopButton(page, state, 'b1d-a-close')
    })

    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test('W3 F-2 C1 close-button focus re-fires on stock A to B switch (Qwen R3 a11y regression)', async ({
  page,
}) => {
  const { state } = await setupDrawerInvariantRoutes(page)

  try {
    await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
    await openFromSpectrum(page, '2330')
    await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
    await page.evaluate(() => {
      const sink = document.createElement('button')
      sink.setAttribute('data-testid', 'c1-focus-sink')
      sink.textContent = 'focus sink'
      document.body.appendChild(sink)
      sink.focus()
    })
    await expect(page.getByTestId('c1-focus-sink')).toBeFocused()
    await setDrawerStockViaHistory(page, '2454')
    await expect(page.getByTestId('holding-detail-pane-close-top')).toBeFocused()
    expect([...state.consoleErrors, ...state.pageErrors, ...state.responseErrors]).toEqual([])
  } finally {
    await flushArtifacts(page, state)
  }
})

test.describe('W3 F-5 mutation probes · fail expected only with W3_DRAWER_MUTATION_CASE', () => {
  for (const mutationCase of DRAWER_MUTATION_CASES) {
    test(`mutation · ${mutationCase} invariant fails when corrupted`, async ({ page }) => {
      test.skip(
        DRAWER_MUTATION_CASE !== mutationCase,
        `Set W3_DRAWER_MUTATION_CASE=${mutationCase} to run this fail-expected probe.`
      )
      const { state, valuationRoute } = await setupDrawerInvariantRoutes(page)

      try {
        if (mutationCase === 'url') {
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
          await openFromSpectrum(page, '2330')
          await page.evaluate(() => {
            const url = new URL(window.location.href)
            url.searchParams.delete('stock')
            window.history.replaceState({}, '', url)
          })
          await expect.poll(() => new URL(page.url()).searchParams.get('stock')).toBe('2330')
        } else if (mutationCase === 'focus') {
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
          const trigger = await openFromSpectrum(page, '2330')
          await closeWithTopButton(page, state, 'mutation-focus-close')
          const triggerFocusedAfterMutation = await trigger.evaluate((node) => {
            const button = document.createElement('button')
            button.setAttribute('data-testid', 'mutation-focus-sink')
            button.textContent = 'focus sink'
            document.body.appendChild(button)
            button.focus()
            return document.activeElement === node
          })
          expect(triggerFocusedAfterMutation).toBe(true)
        } else if (mutationCase === 'body') {
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
          await openFromSpectrum(page, '2330')
          await closeWithTopButton(page, state, 'mutation-body-close')
          await page.evaluate(() => {
            document.body.style.overflow = 'hidden'
            document.body.classList.add('drawer-open')
          })
          await expectBodyUnlocked(page)
        } else if (mutationCase === 'scroll') {
          await resetBrowserValuationCache(page)
          valuationRoute.enqueue('2330', { marker: 'F2-deferred', defer: true })
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
          await openFromSpectrum(page, '2330')
          const before = await wheelDrawerToMiddle(page, state, 'mutation-scroll-mid')
          await valuationRoute.fulfillPending('2330', 'F2-deferred')
          await expect(page.getByTestId('holding-drawer-valuation-grid')).toContainText('$1,999')
          await page.getByTestId('holding-detail-pane-desktop').evaluate((el) => {
            el.scrollTop = 0
          })
          const after = await recordStableDrawerScroll(
            page,
            state,
            'mutation-scroll-after-corruption'
          )
          expectScrollPreserved(before, after)
        } else if (mutationCase === 'cache') {
          await resetBrowserValuationCache(page)
          valuationRoute.enqueue('2330', { marker: 'A-prime' })
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 360 } })
          await openFromSpectrum(page, '2330')
          await expect
            .poll(() =>
              valuationTraceCount(state, { phase: 'fulfill', code: '2330', marker: 'A-prime' })
            )
            .toBe(1)
          const requestCountAfterWarm = valuationTraceCount(state, {
            phase: 'request',
            code: '2330',
          })
          await closeWithTopButton(page, state, 'mutation-cache-warm-close')
          await resetBrowserValuationCache(page)
          await openFromSpectrum(page, '2330')
          await page.waitForTimeout(250)
          expect(valuationTraceCount(state, { phase: 'request', code: '2330' })).toBe(
            requestCountAfterWarm
          )
        } else if (mutationCase === 'chip') {
          await openRoute(page, { viewMode: 'spectrum', viewport: { width: 1440, height: 900 } })
          await openFromSpectrum(page, '2330')
          await page.evaluate(() => {
            const chip = document.querySelector(
              '[data-testid="holding-drawer-freshness-chip-targets"]'
            )
            chip?.setAttribute('data-testid', 'holding-drawer-freshness-chip-mutated')
          })
          const snapshot = await readFreshnessChipSnapshot(page, 'mutation-chip-corrupted')
          state.chipState.push({ kind: 'freshness', ...snapshot })
          expect(snapshot.chipIds).toEqual([
            'holding-drawer-freshness-chip-targets',
            'holding-drawer-freshness-chip-fundamentals',
            'holding-drawer-freshness-chip-daily',
            'holding-drawer-freshness-chip-events',
          ])
        }
      } finally {
        await flushArtifacts(page, state)
      }
    })
  }
})

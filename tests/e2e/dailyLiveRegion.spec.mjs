// @ts-check
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runAxeProbe } from './helpers/axe-probe.mjs'
import { PORTFOLIO_BASE_URL } from './support/qaHelpers.mjs'

const PORTFOLIO_ID = 'me'
const ARTIFACT_DIR = resolve(process.cwd(), '.tmp/w3-pr-b-f4-f6-batch')

const BASE_SEED = {
  'pf-portfolios-v1': [{ id: PORTFOLIO_ID, name: '我', isOwner: true, createdAt: '2026-04-24' }],
  'pf-active-portfolio-v1': PORTFOLIO_ID,
  'pf-view-mode-v1': 'portfolio',
  'pf-onboarding-completed-v1': '2026-04-26T00:00:00.000Z',
  'pf-schema-version': 3,
  [`pf-${PORTFOLIO_ID}-holdings-v2`]: [
    { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
  ],
  [`pf-${PORTFOLIO_ID}-watchlist-v1`]: [],
  [`pf-${PORTFOLIO_ID}-news-events-v1`]: [],
  [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [
    {
      id: 'history-ready',
      date: '2026/04/25',
      aiInsight: '昨日摘要',
      hitRate: 80,
      eventAssessments: [{ correct: true }],
    },
  ],
  [`pf-${PORTFOLIO_ID}-research-history-v1`]: [],
}

function buildPartialReport(overrides = {}) {
  return {
    id: 'daily-partial-live',
    date: '2026/04/26',
    changes: [{ code: '2330', name: '台積電', changePct: 3.2 }],
    analysisStage: 't0-preliminary',
    ...overrides,
  }
}

function buildReadyReport(overrides = {}) {
  return {
    id: 'daily-ready-live',
    date: '2026/04/26',
    time: '18:40',
    totalTodayPnl: 3200,
    aiInsight: '今日台積電維持原計畫。',
    changes: [{ code: '2330', name: '台積電', changePct: 3.2, todayPnl: 3200 }],
    anomalies: [],
    eventCorrelations: [{ code: '2330', summary: '外資買超延續' }],
    eventAssessments: [{ correct: true }],
    needsReview: [],
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    analysisStatus: 'succeeded',
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: 1,
      validCount: 1,
      source: 'ai-stock-signals-batched',
    },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'ai' },
    ],
    ...overrides,
  }
}

function buildFailedDiagnosticReport(overrides = {}) {
  return buildReadyReport({
    id: 'daily-failed-diagnostic-live',
    time: '18:05',
    aiInsight: '',
    analysisStatus: 'failed',
    _diagnosticOnly: true,
    aiError: { message: 'AI diagnostic run failed' },
    stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
    stockBreakdownRows: [],
    injectedKnowledgeIds: [],
    ...overrides,
  })
}

function buildDailyPanelProps(overrides = {}) {
  const props = {
    portfolioId: PORTFOLIO_ID,
    portfolioName: '我',
    dailyReport: null,
    morningNote: null,
    analysisHistory: BASE_SEED[`pf-${PORTFOLIO_ID}-analysis-history-v1`],
    newsEvents: [],
    strategyBrain: null,
    staleStatus: 'fresh',
    operatingContext: { portfolio: { id: PORTFOLIO_ID, name: '我' }, portfolioLabel: '我' },
    maybeAutoConfirmDailyReport: null,
    analyzing: false,
    analyzeStep: '',
    holdings: BASE_SEED[`pf-${PORTFOLIO_ID}-holdings-v2`],
    totalVal: 9500,
    todayTotalPnl: 0,
    marketSnapshot: null,
    previewEvents: undefined,
    ...overrides,
  }
  return {
    ...props,
    previewEvents: Array.isArray(props.previewEvents)
      ? props.previewEvents
      : props.dailyReport?.previewEvents,
  }
}

function installConsoleCapture(page) {
  const state = {
    consoleErrors: [],
    pageErrors: [],
    responseErrors: [],
  }

  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/^Failed to load resource:/i.test(text)) return
    const location = msg.location()
    state.consoleErrors.push([text, location?.url].filter(Boolean).join(' @ '))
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

function flushConsoleArtifact(state) {
  mkdirSync(ARTIFACT_DIR, { recursive: true })
  writeFileSync(
    resolve(ARTIFACT_DIR, 'console-errors.log'),
    [
      ...state.consoleErrors.map((message) => `console: ${message}`),
      ...state.pageErrors.map((message) => `pageerror: ${message}`),
      ...state.responseErrors.map((message) => `response: ${message}`),
    ].join('\n')
  )
}

async function stubDailyApis(page) {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith('/api/') || url.pathname.endsWith('.js')) {
      await route.fallback()
      return
    }
    let payload = {}
    if (url.pathname === '/api/brain') {
      payload = { holdings: [], events: [], history: [], brain: null }
    } else if (url.pathname === '/api/research') {
      payload = { reports: [] }
    } else if (url.pathname === '/api/analyst-reports') {
      payload = { items: [], reports: [] }
    } else if (url.pathname === '/api/tracked-stocks') {
      payload = { trackedStocks: [] }
    } else if (url.pathname === '/api/target-prices') {
      payload = { reports: [], updatedAt: null, isNew: false }
    } else if (url.pathname === '/api/morning-note') {
      payload = { note: null }
    } else if (url.pathname === '/api/status-datasets') {
      payload = { byDataset: [] }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

async function seedStorage(page, dailyReport, extra = {}) {
  await page.addInitScript(
    ({ seed, report, extraSeed }) => {
      window.localStorage.clear()
      window.sessionStorage.clear()
      for (const [key, value] of Object.entries({ ...seed, ...extraSeed })) {
        window.localStorage.setItem(key, JSON.stringify(value))
      }
      window.localStorage.setItem(`pf-${'me'}-daily-report-v1`, JSON.stringify(report))
    },
    { seed: BASE_SEED, report: dailyReport, extraSeed: extra }
  )
}

function readDepHash(source, depFile) {
  const escaped = depFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`${escaped}\\.js\\?v=([a-zA-Z0-9_-]+)`))
  if (!match) throw new Error(`Unable to resolve Vite dep hash for ${depFile}`)
  return match[1]
}

async function readViteSource(page, path) {
  const response = await page.request.get(new URL(path, PORTFOLIO_BASE_URL).toString())
  if (!response.ok()) throw new Error(`Unable to read ${path}: ${response.status()}`)
  return response.text()
}

async function mountCanonicalDailySurface(page, contextOverrides = {}) {
  await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
  const [appShellSource, mainSource] = await Promise.all([
    readViteSource(page, '/src/components/AppShellFrame.jsx'),
    readViteSource(page, '/src/main.jsx'),
  ])
  const reactHash = readDepHash(appShellSource, 'react')
  const reactDomClientHash = readDepHash(mainSource, 'react-dom_client')
  const dailyPanelProps = buildDailyPanelProps(contextOverrides)

  await page.evaluate((initialDailyPanelProps) => {
    document.body.innerHTML = '<div id="canonical-app-shell-daily-harness"></div>'
    document.body.className = ''
    document.body.style.overflow = ''
    window.__screenshotParityState = { captureState: {} }
    window.__DAILY_APP_SHELL_DAILY_PROPS__ = initialDailyPanelProps
  }, dailyPanelProps)

  await page.addScriptTag({
    type: 'module',
    content: `
      import React from "/node_modules/.vite/deps/react.js?v=${reactHash}";
      import ReactDOMClient from "/node_modules/.vite/deps/react-dom_client.js?v=${reactDomClientHash}";
      import AppShellFrame from "/src/components/AppShellFrame.jsx";

      const { createElement: h } = React;
      const { createRoot } = ReactDOMClient;
      const noop = () => {};
      const errorBoundaryCopy = Object.fromEntries(
        ["dashboard", "overview", "holdings", "watchlist", "events", "daily", "trade", "log", "news"]
          .map((key) => [key, { title: key === "daily" ? "每日盤後" : key }])
      );

      function Harness() {
        const [dailyProps, setDailyProps] = React.useState(window.__DAILY_APP_SHELL_DAILY_PROPS__);
        React.useEffect(() => {
          window.__DAILY_APP_SHELL_SET_DAILY_PROPS__ = setDailyProps;
        }, []);
        return h(AppShellFrame, {
          ready: true,
          headerBoundaryCopy: { title: "主選單", description: "canonical AppShell harness" },
          headerProps: {
            ready: true,
            cloudSync: false,
            saved: "",
            refreshing: false,
            priceSyncStatusTone: "idle",
            priceSyncStatusLabel: "",
            activePortfolioId: "${PORTFOLIO_ID}",
            portfolioSwitching: false,
            portfolioSummaries: [{ id: "${PORTFOLIO_ID}", name: "我", isOwner: true }],
            viewMode: "portfolio",
            portfolioNotes: {},
            setPortfolioNotes: noop,
            PORTFOLIO_VIEW_MODE: "portfolio",
            OVERVIEW_VIEW_MODE: "overview",
            OWNER_PORTFOLIO_ID: "${PORTFOLIO_ID}",
            urgentCount: 0,
            todayAlertSummary: "",
            TABS: [{ k: "daily", label: "收盤分析" }],
            tab: "daily",
            setTab: noop,
          },
          holdingsSync: {},
          panelsData: { daily: dailyProps },
          panelsActions: { daily: {} },
          panelsProps: {
            viewMode: "portfolio",
            overviewViewMode: "overview",
            tab: "daily",
            errorBoundaryCopy,
          },
          confirmDialogProps: { open: false },
        });
      }

      createRoot(document.getElementById("canonical-app-shell-daily-harness")).render(h(Harness));
    `,
  })
  await expect(page.getByTestId('daily-live-region')).toHaveCount(1)
}

async function updateCanonicalDailySurface(page, contextOverrides = {}) {
  await page.evaluate((nextDailyPanelProps) => {
    window.__DAILY_APP_SHELL_SET_DAILY_PROPS__(nextDailyPanelProps)
  }, buildDailyPanelProps(contextOverrides))
}

test('F-6 daily aria-live messages cover waiting partial analyzing ready and preview debounce', async ({
  page,
}) => {
  const consoleState = installConsoleCapture(page)
  await stubDailyApis(page)
  await seedStorage(page, null, { [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [] })

  try {
    await mountCanonicalDailySurface(page, {
      dailyReport: null,
      analysisHistory: [],
    })
    const liveRegion = page.getByTestId('daily-live-region')
    await expect(liveRegion).toHaveAttribute('aria-live', 'polite')
    await expect(liveRegion).toHaveAttribute('aria-atomic', 'true')
    await expect(liveRegion).toHaveText('目前沒有可顯示的最新收盤分析。')

    await updateCanonicalDailySurface(page, { dailyReport: buildPartialReport() })
    await expect(liveRegion).toHaveText('收盤分析目前沒有 AI 結論。')

    await updateCanonicalDailySurface(page, {
      dailyReport: buildPartialReport(),
      analyzing: true,
      analyzeStep: '整理法人買賣',
    })
    await expect(liveRegion).toHaveText('AI 正在整理收盤資料：整理法人買賣。')

    await updateCanonicalDailySurface(page, { dailyReport: buildReadyReport() })
    await expect(liveRegion).toHaveText('已有收盤分析：2026/04/26。')

    await updateCanonicalDailySurface(page, {
      dailyReport: buildPartialReport({
        id: 'daily-preview-one',
        previewEvents: [{ tag: '法人', body: '外資買超延續', weight: '高' }],
      }),
    })
    await expect(liveRegion).toHaveText('預覽事件共 1 件。')

    await updateCanonicalDailySurface(page, {
      dailyReport: buildPartialReport({
        id: 'daily-preview-three',
        previewEvents: [
          { tag: '法人', body: '外資買超延續', weight: '高' },
          { tag: '指數', body: '加權指數收高', weight: '中' },
          { tag: '個股', body: '台積電量增', weight: '低' },
        ],
      }),
    })
    await expect(liveRegion).toHaveText('預覽事件共 1 件。', { timeout: 250 })
    await expect(liveRegion).toHaveText('預覽事件共 3 件。', { timeout: 3000 })
    await page.screenshot(
      guardScreenshotOptions({
        path: resolve(ARTIFACT_DIR, 'desktop-daily-live-region.png'),
        fullPage: true,
      })
    )

    expect([
      ...consoleState.consoleErrors,
      ...consoleState.pageErrors,
      ...consoleState.responseErrors,
    ]).toEqual([])
  } finally {
    flushConsoleArtifact(consoleState)
  }
})

test('F-6 daily aria-live error stays empty while alert owns retry copy', async ({ page }) => {
  const consoleState = installConsoleCapture(page)
  await stubDailyApis(page)
  const errorReport = buildFailedDiagnosticReport({
    id: 'daily-error-live',
    aiError: { message: 'backend failed' },
  })
  await seedStorage(page, errorReport, { [`pf-${PORTFOLIO_ID}-analysis-history-v1`]: [] })

  try {
    await mountCanonicalDailySurface(page, {
      dailyReport: errorReport,
      analysisHistory: [],
    })
    await expect(page.getByRole('alert')).toBeVisible()
    const liveRegion = page.getByTestId('daily-live-region')
    await expect(liveRegion).toHaveText('')
    await expect(liveRegion).not.toContainText('重新開始 AI 分析')
    await expect(liveRegion).not.toContainText('有一次 AI 分析沒有完成')

    expect([
      ...consoleState.consoleErrors,
      ...consoleState.pageErrors,
      ...consoleState.responseErrors,
    ]).toEqual([])
  } finally {
    flushConsoleArtifact(consoleState)
  }
})

test('F-6 daily a11y axe probe includes polite live region', async ({ page }) => {
  const consoleState = installConsoleCapture(page)
  await stubDailyApis(page)
  await seedStorage(page, buildReadyReport())

  try {
    await mountCanonicalDailySurface(page, { dailyReport: buildReadyReport() })
    await expect(page.getByTestId('daily-live-region')).toHaveText('已有收盤分析：2026/04/26。')
    const axeResult = await runAxeProbe(page, {
      include: '[data-testid="daily-live-region"]',
    })
    mkdirSync(ARTIFACT_DIR, { recursive: true })
    writeFileSync(
      resolve(ARTIFACT_DIR, 'playwright-axe-trace.daily.json'),
      `${JSON.stringify(
        [
          {
            scope: 'daily',
            include: '[data-testid="daily-live-region"]',
            violationCount: axeResult.violationCount,
            summary: axeResult.summary,
          },
        ],
        null,
        2
      )}\n`
    )
    expect(axeResult.violationCount).toBe(0)
    expect([
      ...consoleState.consoleErrors,
      ...consoleState.pageErrors,
      ...consoleState.responseErrors,
    ]).toEqual([])
  } finally {
    flushConsoleArtifact(consoleState)
  }
})

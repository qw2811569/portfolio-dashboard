#!/usr/bin/env node
// @ts-check

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { classifyRequestFailure, summarizeRequestFailures } from './capture-screenshot-parity.mjs'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const DEFAULT_BASE_URL = 'http://127.0.0.1:3002'
const DEFAULT_OUTPUT_DIR = '.tmp/coercion-receipt'
const VIEWPORTS = Object.freeze([
  { label: 'desktop-1440x1000', width: 1440, height: 1000 },
  { label: 'mobile-375x812', width: 375, height: 812 },
])

/**
 * This manually maintained list is the bounded inventory produced by the
 * source-to-route review recorded in SURFACE_DERIVATION below. Co-locating the
 * mapping and checkpoints makes inconsistencies reviewable; it does not discover
 * a mounted state omitted from both lists and therefore is not a surface-closure gate.
 */
export const COERCION_RECEIPT_BROWSER_SURFACES = Object.freeze([
  'dashboard',
  'overview',
  'holdings-list',
  'holdings-agate',
  'holdings-spectrum',
  'holdings-drawer',
  'holdings-aggregate-only',
  'daily-waiting',
  'daily-partial',
  'daily-ready',
  'daily-breakdown',
  'news-stream',
  'news-timeline',
  'news-event-drawer',
  'trade-upload',
  'trade-parse',
  'trade-preview',
  'trade-done',
  'trade-log',
  'watchlist',
  'events',
  'research',
  'auth-required',
])

export const COERCION_RECEIPT_ARTIFACT_SURFACES = Object.freeze(['weekly-pdf'])

export const UNREACHABLE_CHANGED_PRODUCTION_FILES = Object.freeze([
  {
    path: 'src/components/holdings/HoldingDrillPane.jsx',
    reason: 'No production importer; only the dedicated component test imports it.',
  },
  {
    path: 'src/components/ops/SilentDropLogBadge.jsx',
    reason: 'No production importer; only the dedicated component test imports it.',
  },
  {
    path: 'src/lib/pdfNarrativeTemplate.js',
    reason: 'No production importer; only tests import its narrative template exports.',
  },
])

export const UNREACHABLE_CHANGED_COMPONENTS = Object.freeze(
  UNREACHABLE_CHANGED_PRODUCTION_FILES.filter((item) => item.path.startsWith('src/components/'))
)

export const SURFACE_DERIVATION = Object.freeze({
  inventory_scope: 'manually-maintained-bounded-inventory',
  limitations: [
    'assessSurfaceDerivation cross-checks changed production files against two manually maintained mappings; it does not discover routes or mounted states from the runtime graph.',
    'A new surface or materially different mounted state omitted from both the mapping and declared surface list can pass with zero undeclared or declared-but-unmapped surfaces.',
  ],
  method: [
    'Start from production files changed between merge-base(origin/main, HEAD) and HEAD.',
    'Reviewers manually trace changed API, component, hook and shared lib files through import consumers to browser, artifact or non-browser terminal sinks.',
    'Reviewers manually split routes when a changed component has materially different mounted states.',
    'Record model/API/persistence terminal sinks separately as bounded consumer inventory, not browser surfaces.',
    'Add an artifact surface only when the production UI itself invokes the output path.',
  ],
  mappings: [
    {
      source_family: 'authentication bootstrap boundary',
      evidence: ['src/lib/authSession.js', 'src/main.jsx'],
      surfaces: ['auth-required'],
    },
    {
      source_family: 'shared shell and holding/numeric boundaries',
      evidence: [
        'src/components/Header.jsx',
        'src/lib/numericUtils.js',
        'src/lib/holdingDisplayMetrics.js',
        'src/hooks/usePortfolioDerivedData.js',
        'src/hooks/usePortfolioManagement.js',
      ],
      surfaces: [
        'dashboard',
        'overview',
        'holdings-list',
        'daily-ready',
        'news-stream',
        'trade-upload',
        'trade-log',
        'watchlist',
        'events',
        'research',
      ],
    },
    {
      source_family: 'holdings components',
      evidence: [
        'src/components/holdings/HoldingsTable.jsx',
        'src/components/holdings/HoldingsGlanceViews.jsx',
        'src/components/holdings/HoldingDetailPane.jsx',
        'src/components/holdings/HoldingsAggregateOnlyPanel.jsx',
      ],
      surfaces: [
        'holdings-list',
        'holdings-agate',
        'holdings-spectrum',
        'holdings-drawer',
        'holdings-aggregate-only',
      ],
    },
    {
      source_family: 'holding math, detail, filtering and ranking',
      evidence: [
        'src/lib/holdingDetailDossier.js',
        'src/lib/holdingMath.js',
        'src/lib/holdingsFilters.js',
        'src/lib/institutionalStreak.js',
        'src/lib/numberSelection.js',
        'src/lib/peerRanking.js',
        'src/lib/priceDeviation.js',
        'src/lib/stockClassifier.js',
        'src/lib/targetConsensus.js',
        'src/lib/valuationEngine.js',
      ],
      surfaces: [
        'holdings-list',
        'holdings-agate',
        'holdings-spectrum',
        'holdings-drawer',
        'holdings-aggregate-only',
        'daily-ready',
        'daily-breakdown',
        'research',
      ],
    },
    {
      source_family: 'daily state machine and breakdown',
      evidence: [
        'src/components/reports/DailyWaitingState.jsx',
        'src/components/reports/DailyPartialState.jsx',
        'src/components/reports/DailyReadyState.jsx',
        'src/components/reports/DailyReportPanel.jsx',
        'src/components/reports/StockBreakdownSection.jsx',
      ],
      surfaces: ['daily-waiting', 'daily-partial', 'daily-ready', 'daily-breakdown'],
    },
    {
      source_family: 'daily analysis, report and retry runtimes',
      evidence: [
        'src/hooks/useDailyAnalysisWorkflow.js',
        'src/lib/analysisRetry.js',
        'src/lib/analysisStatus.js',
        'src/lib/dailyAnalysisRuntime.js',
        'src/lib/dailyPrintPayload.js',
        'src/lib/dailyReportContract.js',
        'src/lib/dailyRitualHelpers.js',
        'src/lib/dashboardWeeklyHitRate.js',
        'src/lib/institutionalStreak.js',
        'src/lib/reportUtils.js',
        'src/lib/stockSignalBatchRunner.js',
        'src/lib/targetConsensus.js',
      ],
      surfaces: [
        'dashboard',
        'overview',
        'daily-waiting',
        'daily-partial',
        'daily-ready',
        'daily-breakdown',
      ],
    },
    {
      source_family: 'news and event timeline',
      evidence: [
        'src/components/news/CanonicalNewsSurface.jsx',
        'src/components/news/NewsTimelineViews.jsx',
        'src/lib/newsTimelineHelpers.js',
      ],
      surfaces: ['news-stream', 'news-timeline', 'news-event-drawer', 'events'],
    },
    {
      source_family: 'trade application and log',
      evidence: [
        'src/lib/tradeParseUtils.js',
        'src/lib/holdings.js',
        'src/components/log/LogPanel.jsx',
      ],
      surfaces: ['trade-upload', 'trade-parse', 'trade-preview', 'trade-done', 'trade-log'],
    },
    {
      source_family: 'overview panels',
      evidence: [
        'src/components/overview/DashboardPanel.jsx',
        'src/components/overview/OverviewPanel.jsx',
      ],
      surfaces: ['dashboard', 'overview'],
    },
    {
      source_family: 'portfolio panel composition and overview metrics',
      evidence: [
        'src/hooks/usePortfolioPanelsContextComposer.js',
        'src/lib/concentrationMetrics.js',
        'src/lib/dashboardHeadline.js',
        'src/lib/dashboardHeadlineEngine.js',
        'src/lib/dashboardWeeklyHitRate.js',
        'src/lib/overviewCompare.js',
        'src/lib/portfolioMetrics.js',
        'src/lib/todayPriorityRanking.js',
        'src/lib/valuationEngine.js',
      ],
      surfaces: ['dashboard', 'overview', 'holdings-list', 'daily-ready'],
    },
    {
      source_family: 'research workflow and dossier enrichment',
      evidence: [
        'src/hooks/useResearchWorkflow.js',
        'src/lib/brainRuntime.js',
        'src/lib/dossierUtils.js',
        'src/lib/holdingDetailDossier.js',
        'src/lib/knowledgeAvailability.js',
        'src/lib/researchRequestRuntime.js',
        'src/lib/stockClassifier.js',
        'src/lib/targetConsensus.js',
      ],
      surfaces: ['daily-ready', 'daily-breakdown', 'events', 'research'],
    },
    {
      source_family: 'portfolio lifecycle and shared position state',
      evidence: [
        'src/hooks/usePortfolioManagement.js',
        'src/lib/brain.js',
        'src/lib/holdingMath.js',
        'src/lib/holdings.js',
        'src/lib/portfolioUtils.js',
      ],
      surfaces: [
        'dashboard',
        'overview',
        'holdings-list',
        'holdings-agate',
        'holdings-spectrum',
        'holdings-drawer',
        'holdings-aggregate-only',
        'daily-ready',
        'trade-upload',
        'trade-parse',
        'trade-preview',
        'trade-done',
        'trade-log',
        'watchlist',
        'events',
        'research',
      ],
    },
    {
      source_family: 'shared time and runtime diagnostics',
      evidence: ['src/lib/datetime.js', 'src/lib/runtimeLogger.js'],
      surfaces: [...COERCION_RECEIPT_BROWSER_SURFACES],
    },
    {
      source_family: 'weekly export UI',
      evidence: [
        'src/components/Header.jsx',
        'src/hooks/useWeeklyReportClipboard.js',
        'src/lib/weeklyPdfBuilder.js',
      ],
      surfaces: ['weekly-pdf'],
    },
  ],
  non_browser_terminal_sinks: [
    {
      sink: 'persisted holdings migration',
      evidence: [
        'src/lib/holdingMath.js',
        'src/lib/holdings.js',
        'src/lib/portfolioUtils.js',
        'tests/lib/portfolioUtils.test.js',
      ],
    },
    {
      sink: 'daily, stress-test, event-review, research and weekly model prompts',
      evidence: [
        'src/lib/dossierUtils.js',
        'src/lib/brainRuntime.js',
        'src/lib/contracts/index.js',
        'src/lib/contracts/index.mjs',
        'src/lib/holdingDetailDossier.js',
        'src/lib/knowledgeAvailability.js',
        'src/lib/promptTemplateCatalog.js',
        'src/lib/reportUtils.js',
        'src/lib/researchRequestRuntime.js',
        'src/lib/stockSignalBatchRunner.js',
        'src/lib/targetConsensus.js',
        'api/cron/generate-daily-analysis.js',
        'api/research.js',
      ],
    },
    {
      sink: 'server-rendered report HTML',
      evidence: ['api/report.js', 'tests/api/report.remote-gcs.test.js'],
    },
    {
      sink: 'research extraction model prompt',
      evidence: [
        'api/research-extract.js',
        'src/lib/contracts/index.js',
        'src/lib/contracts/index.mjs',
        'src/lib/dossierUtils.js',
      ],
    },
    {
      sink: 'daily analysis cron payload and persisted report',
      evidence: [
        'api/cron/generate-daily-analysis.js',
        'src/hooks/useDailyAnalysisWorkflow.js',
        'src/lib/analysisRetry.js',
        'src/lib/analysisStatus.js',
        'src/lib/dailyAnalysisRuntime.js',
        'src/lib/dailyReportContract.js',
        'src/lib/reportUtils.js',
        'src/lib/stockSignalBatchRunner.js',
      ],
    },
    {
      sink: 'target-price snapshot storage and API payload',
      evidence: ['api/_lib/target-price-snapshot.js'],
    },
    {
      sink: 'FinMind and shareholding adapter API payloads',
      evidence: [
        'src/lib/dataAdapters/tdccLargeHolderAdapter.js',
        'src/lib/dataAdapters/twseOfficialUtils.js',
        'src/lib/dataAdapters/twseShareholdingAdapter.js',
      ],
    },
    {
      sink: 'portfolio benchmark z-score API response',
      evidence: ['src/lib/x1ZScore.js'],
    },
  ],
  unreachable_changed_production_files: UNREACHABLE_CHANGED_PRODUCTION_FILES,
  unreachable_changed_components: UNREACHABLE_CHANGED_COMPONENTS,
})

/**
 * Fail closed within the bounded inventory when the branch changes an API,
 * component, hook, or shared lib that the manual mapping neither classifies nor
 * proves unreachable. This cannot detect a mounted state missing from both the
 * mapping and declared-surface list, so a clean result does not prove closure.
 *
 * @param {string[]} changedFiles
 */
export function assessSurfaceDerivation(changedFiles) {
  const isProductionFile = (file) =>
    /^(?:api\/.*\.[cm]?js|src\/(?:components|hooks|lib)\/.*\.(?:[cm]?js|jsx))$/.test(file)
  const changedProductionFiles = changedFiles.filter(isProductionFile)
  const changedComponents = changedProductionFiles.filter(
    (file) => file.startsWith('src/components/') && file.endsWith('.jsx')
  )
  const surfacesByFile = new Map()
  for (const mapping of SURFACE_DERIVATION.mappings) {
    for (const file of mapping.evidence) {
      const surfaces = surfacesByFile.get(file) || new Set()
      mapping.surfaces.forEach((surface) => surfaces.add(surface))
      surfacesByFile.set(file, surfaces)
    }
  }
  const terminalSinksByFile = new Map()
  for (const terminal of SURFACE_DERIVATION.non_browser_terminal_sinks) {
    for (const file of terminal.evidence) {
      const sinks = terminalSinksByFile.get(file) || new Set()
      sinks.add(terminal.sink)
      terminalSinksByFile.set(file, sinks)
    }
  }
  const unreachableProductionFiles = new Set(
    UNREACHABLE_CHANGED_PRODUCTION_FILES.map((item) => item.path)
  )
  const fileDerivations = changedProductionFiles.map((file) => ({
    file,
    surfaces: [...(surfacesByFile.get(file) || [])],
    terminal_sinks: [...(terminalSinksByFile.get(file) || [])],
  }))
  const mappedProductionFiles = fileDerivations
    .filter((item) => item.surfaces.length > 0 || item.terminal_sinks.length > 0)
    .map((item) => item.file)
  const mappedProductionFileSet = new Set(mappedProductionFiles)
  const derivedSurfaces = new Set(
    SURFACE_DERIVATION.mappings.flatMap((mapping) => mapping.surfaces)
  )
  const declaredSurfaces = new Set([
    ...COERCION_RECEIPT_BROWSER_SURFACES,
    ...COERCION_RECEIPT_ARTIFACT_SURFACES,
  ])

  return {
    changed_production_files: changedProductionFiles,
    mapped_production_files: mappedProductionFiles,
    unreachable_production_files: changedProductionFiles.filter((file) =>
      unreachableProductionFiles.has(file)
    ),
    unclassified_production_files: changedProductionFiles.filter(
      (file) => !mappedProductionFileSet.has(file) && !unreachableProductionFiles.has(file)
    ),
    file_derivations: fileDerivations,
    changed_components: changedComponents,
    mapped_components: changedComponents.filter((file) => mappedProductionFileSet.has(file)),
    unreachable_components: changedComponents.filter((file) =>
      unreachableProductionFiles.has(file)
    ),
    unclassified_components: changedComponents.filter(
      (file) => !mappedProductionFileSet.has(file) && !unreachableProductionFiles.has(file)
    ),
    undeclared_derived_surfaces: [...derivedSurfaces].filter(
      (surface) => !declaredSurfaces.has(surface)
    ),
    declared_but_unmapped_surfaces: [...declaredSurfaces].filter(
      (surface) => !derivedSurfaces.has(surface)
    ),
  }
}

/**
 * The receipt deliberately mounts the pre-App authentication boundary by
 * fulfilling the bootstrap request with a 401. Keep that fixture response in
 * the evidence stream, but do not confuse it with an unplanned HTTP failure.
 *
 * @param {{ page_group?: string, status: number, url: string }} response
 */
export function classifyHttpError(response) {
  let pathname = ''
  try {
    pathname = new URL(response.url).pathname
  } catch {
    // An unparsable response URL is unexpected and is retained below.
  }
  const isExpectedAuthGate =
    response.page_group === 'auth' &&
    response.status === 401 &&
    pathname === '/api/session/bootstrap'

  return {
    ...response,
    expected: isExpectedAuthGate,
    classification: isExpectedAuthGate ? 'expected-auth-gate' : 'unexpected-http-error',
  }
}

/**
 * POST is blocking by default. The chips overview endpoint is an aggregation query whose hook
 * is restarted by React dev StrictMode; it is eligible for replacement proof only when the
 * collector also matches the exact request body hash in the same page generation.
 *
 * @param {{ method?: string, url?: string }} request
 */
export function isSemanticallyIdempotentReceiptRead(request) {
  const method = String(request.method || '').toUpperCase()
  if (method === 'GET') return true
  if (method !== 'POST') return false
  try {
    return new URL(String(request.url || '')).pathname === '/api/chips-overview'
  } catch {
    return false
  }
}

function parseArgs(argv) {
  const value = (flag, fallback) => {
    const index = argv.indexOf(flag)
    if (index < 0) return fallback
    const next = argv[index + 1]
    if (!next || next.startsWith('--')) throw new Error(`Missing value for ${flag}`)
    return next
  }
  return {
    baseUrl: value('--base-url', DEFAULT_BASE_URL),
    outputDir: value('--output-dir', DEFAULT_OUTPUT_DIR),
    browserChannel: value('--browser-channel', ''),
    headed: argv.includes('--headed'),
  }
}

function absoluteUrl(baseUrl, pathname) {
  return new URL(pathname, baseUrl).toString()
}

function slug(value) {
  return String(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

async function settle(page) {
  await page.waitForLoadState('domcontentloaded').catch(() => {})
  await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {})
  await page.waitForTimeout(120)
}

async function fileEvidence(filePath) {
  const bytes = await readFile(filePath)
  return {
    path: filePath,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function errorText(error) {
  return error instanceof Error ? error.stack || error.message : String(error)
}

async function gitValue(args) {
  const { stdout } = await execFileAsync('git', args, { cwd: REPO_ROOT })
  return stdout.trim()
}

/** @param {import('playwright').Request} request */
function requestPage(request) {
  try {
    return request.frame().page()
  } catch {
    return null
  }
}

/** @param {import('playwright').Request} request */
function requestFrameUrl(request) {
  try {
    return request.frame().url()
  } catch {
    return ''
  }
}

/**
 * @param {import('playwright').Page} page
 * @param {Record<string, any>} state
 * @param {string} targetUrl
 * @param {string} marker
 */
async function navigateForReceipt(page, state, targetUrl, marker) {
  state.navigationGeneration = (state.navigationGeneration || 0) + 1
  const transition = {
    kind: 'receipt-route-navigation',
    from_url: page.url(),
    to_url: targetUrl,
    landed: false,
    generation: state.navigationGeneration,
  }
  state.plannedNavigation = transition
  try {
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 })
    await page.locator(marker).first().waitFor({ state: 'visible', timeout: 30000 })
    await settle(page)
    transition.landed = true
  } finally {
    state.plannedNavigation = null
  }
}

/**
 * @param {import('playwright').Page} page
 * @param {Record<string, any>} state
 * @param {Record<string, any>} receipt
 * @param {{ id: string, marker: string, viewport: { label: string } }} checkpoint
 * @param {string} outputDir
 */
async function captureCheckpoint(page, state, receipt, checkpoint, outputDir) {
  state.surfaceVerified = false
  state.surfaceId = checkpoint.id
  const marker = page.locator(checkpoint.marker).first()
  await marker.waitFor({ state: 'visible', timeout: 30000 })
  await page.locator('#root > *').first().waitFor({ state: 'visible', timeout: 30000 })
  await settle(page)

  const bodyText = await page.locator('body').innerText()
  if (/\b(?:NaN|Infinity|undefined|null)\b/.test(bodyText)) {
    throw new Error(`${checkpoint.id} rendered a raw missing/non-finite token`)
  }

  const screenshotPath = path.join(
    outputDir,
    'screenshots',
    `${slug(checkpoint.id)}--${checkpoint.viewport.label}.png`
  )
  await mkdir(path.dirname(screenshotPath), { recursive: true })
  await page.screenshot({ path: screenshotPath, fullPage: false, animations: 'disabled' })
  const evidence = await fileEvidence(screenshotPath)
  receipt.surfaces.push({
    surface_id: checkpoint.id,
    viewport: checkpoint.viewport.label,
    url: page.url(),
    marker: checkpoint.marker,
    evidence,
  })
  state.surfaceVerified = true
}

/**
 * @param {import('playwright').Page} page
 * @param {Record<string, any>} state
 */
async function closeVerifiedPage(page, state) {
  state.lifecyclePhase = state.surfaceVerified ? 'verified-page-close' : 'failed-page-close'
  await page.close()
}

export async function captureCoercionReceipt(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  const outputDir = path.resolve(REPO_ROOT, args.outputDir)
  await mkdir(outputDir, { recursive: true })
  process.env.PORTFOLIO_BASE_URL = `${args.baseUrl.replace(/\/$/, '')}/`

  const fixture = await import('../tests/e2e/helpers/globalTapTargetFixtures.mjs')
  const {
    CANONICAL_HOLDINGS,
    CANONICAL_LOG_ROWS,
    GLOBAL_TAP_TARGET_READY_STORAGE,
    GLOBAL_TAP_TARGET_WATCHLIST,
    openGlobalTapTargetApp,
  } = fixture
  const { seedScreenshotParityState } =
    await import('../tests/visual/screenshot-parity/fixtures.mjs')
  const receiptHoldings = CANONICAL_HOLDINGS.map((holding) =>
    holding.code === '2308'
      ? {
          ...holding,
          cost: null,
          pnl: null,
          pct: null,
          integrityIssue: 'missing-cost',
        }
      : holding
  )
  const openReceiptApp = (page, options) =>
    openGlobalTapTargetApp(page, {
      ...options,
      holdings: receiptHoldings,
      jsonStorage: {
        'pf-me-holdings-v2': receiptHoldings,
        ...(options.jsonStorage || {}),
      },
    })
  const mergeBase = await gitValue(['merge-base', 'origin/main', 'HEAD'])
  const changedFilesText = await gitValue(['diff', '--name-only', mergeBase])
  const changedFiles = changedFilesText.split('\n').filter(Boolean)
  const surfaceDerivationAudit = assessSurfaceDerivation(changedFiles)

  const receipt = {
    schema_version: 2,
    status: 'running',
    started_at: new Date().toISOString(),
    repo_root: REPO_ROOT,
    head: await gitValue(['rev-parse', 'HEAD']),
    branch: await gitValue(['branch', '--show-current']),
    base_url: args.baseUrl,
    browser_channel: args.browserChannel || 'playwright-bundled',
    output_dir: outputDir,
    surface_derivation: {
      ...SURFACE_DERIVATION,
      merge_base: mergeBase,
      changed_files: changedFiles,
    },
    expected_browser_surfaces: COERCION_RECEIPT_BROWSER_SURFACES,
    expected_artifact_surfaces: COERCION_RECEIPT_ARTIFACT_SURFACES,
    viewports: VIEWPORTS,
    surfaces: [],
    request_failures: [],
    request_failure_summary: summarizeRequestFailures([]),
    console_errors: [],
    page_errors: [],
    http_errors: [],
    traces: [],
    checks: { surface_derivation: surfaceDerivationAudit },
  }

  const browser = await chromium.launch({
    headless: !args.headed,
    ...(args.browserChannel ? { channel: args.browserChannel } : {}),
  })
  let runError = null
  try {
    const derivationFailures = [
      ...surfaceDerivationAudit.unclassified_production_files.map(
        (file) => `unclassified changed production file: ${file}`
      ),
      ...surfaceDerivationAudit.undeclared_derived_surfaces.map(
        (surface) => `derived surface is not declared: ${surface}`
      ),
      ...surfaceDerivationAudit.declared_but_unmapped_surfaces.map(
        (surface) => `declared surface has no dataflow mapping: ${surface}`
      ),
    ]
    if (derivationFailures.length > 0) throw new Error(derivationFailures.join('; '))

    for (const viewport of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        isMobile: viewport.width <= 480,
        hasTouch: viewport.width <= 480,
        acceptDownloads: true,
      })
      const pageStates = new Map()
      const requestMetadata = new WeakMap()
      const successfulReadRequests = new Set()
      const rawRequestFailures = []
      const readRequestKey = ({ pageGroup, generation, method, url, bodySha256 }) =>
        `${pageGroup || 'unknown'}\u0000${generation || 0}\u0000${method || ''}\u0000${url || ''}\u0000${bodySha256 || ''}`
      context.on('request', (request) => {
        const page = requestPage(request)
        const state = page ? pageStates.get(page) : null
        const method = request.method()
        const semanticallyIdempotentRead = isSemanticallyIdempotentReceiptRead({
          method,
          url: request.url(),
        })
        const bodySha256 = createHash('sha256')
          .update(request.postData() || '')
          .digest('hex')
        requestMetadata.set(request, {
          pageUrl: page?.url() || requestFrameUrl(request),
          pageGroup: state?.pageGroup || 'unknown',
          surfaceId: state?.surfaceId || 'unknown',
          generation: state?.navigationGeneration || 0,
          plannedNavigation: state?.plannedNavigation || null,
          startedDuringPlannedNavigation: state?.plannedNavigation != null,
          semanticallyIdempotentRead,
          bodySha256,
        })
      })
      context.on('requestfailed', (request) => {
        const page = requestPage(request)
        const state = page ? pageStates.get(page) : null
        const metadata = requestMetadata.get(request) || {}
        const failure = request.failure()
        rawRequestFailures.push({
          viewport: viewport.label,
          page_group: metadata.pageGroup || state?.pageGroup || 'unknown',
          surface_id: metadata.surfaceId || state?.surfaceId || 'unknown',
          url: request.url(),
          method: request.method(),
          resource_type: request.resourceType(),
          is_navigation_request: request.isNavigationRequest(),
          error_text: failure?.errorText || 'unknown',
          frame_url: requestFrameUrl(request),
          request_page_url_at_start: metadata.pageUrl || '',
          page_url_at_failure: page?.url() || '',
          request_generation: metadata.generation || 0,
          request_body_sha256: metadata.bodySha256 || '',
          semantically_idempotent_read: metadata.semanticallyIdempotentRead === true,
          lifecycle_phase: state?.lifecyclePhase || 'capture',
          surface_verified: state?.surfaceVerified === true,
          planned_navigation: metadata.plannedNavigation || state?.plannedNavigation || null,
          started_during_planned_navigation: metadata.startedDuringPlannedNavigation === true,
        })
      })
      context.on('response', (response) => {
        const request = response.request()
        const metadata = requestMetadata.get(request) || {}
        if (
          response.status() < 400 &&
          metadata.semanticallyIdempotentRead === true &&
          ['fetch', 'xhr'].includes(request.resourceType())
        ) {
          successfulReadRequests.add(
            readRequestKey({
              pageGroup: metadata.pageGroup,
              generation: metadata.generation,
              method: request.method(),
              url: response.url(),
              bodySha256: metadata.bodySha256,
            })
          )
          return
        }
        if (response.status() < 400) return
        const page = requestPage(request)
        const state = page ? pageStates.get(page) : null
        receipt.http_errors.push(
          classifyHttpError({
            viewport: viewport.label,
            page_group: metadata.pageGroup || state?.pageGroup || 'unknown',
            status: response.status(),
            url: response.url(),
          })
        )
      })

      await context.tracing.start({ screenshots: true, snapshots: true, sources: false })

      const createObservedPage = async (pageGroup) => {
        const page = await context.newPage()
        const state = {
          pageGroup,
          surfaceId: 'initializing',
          surfaceVerified: false,
          lifecyclePhase: 'capture',
          plannedNavigation: null,
          navigationGeneration: 0,
        }
        pageStates.set(page, state)
        page.on('console', (message) => {
          if (message.type() !== 'error') return
          receipt.console_errors.push({
            viewport: viewport.label,
            page_group: pageGroup,
            surface_id: state.surfaceId,
            message: message.text(),
            location: message.location(),
          })
        })
        page.on('pageerror', (error) => {
          receipt.page_errors.push({
            viewport: viewport.label,
            page_group: pageGroup,
            surface_id: state.surfaceId,
            page_url: page.url(),
            message: errorText(error),
          })
        })
        return { page, state }
      }

      try {
        // Auth is a pre-App surface reached from the changed authSession boundary.
        {
          const { page, state } = await createObservedPage('auth')
          await seedScreenshotParityState(page, {
            surfaceId: 'coercion-receipt:auth-required',
            captureState: { tab: 'dashboard' },
          })
          await page.route('**/api/session/bootstrap', async (route) => {
            await route.fulfill({
              status: 401,
              contentType: 'application/json',
              headers: { 'WWW-Authenticate': 'Basic realm="candidate6-receipt"' },
              body: JSON.stringify({ ok: false }),
            })
          })
          await page.goto(absoluteUrl(args.baseUrl, '/portfolio/me/dashboard'), {
            waitUntil: 'domcontentloaded',
            timeout: 120000,
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'auth-required', marker: '[role="alertdialog"]', viewport },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // Shared Header and the five top-level routes without stateful subviews.
        {
          const { page, state } = await createObservedPage('route-matrix')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/dashboard',
            marker: '[data-testid="dashboard-poster-hero"]',
            captureState: { tab: 'dashboard' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'dashboard', marker: '[data-testid="dashboard-poster-hero"]', viewport },
            outputDir
          )

          // The export controls are intentionally mounted in the real mobile overflow drawer;
          // desktop has no weekly-export-pdf element. Exercise the reachable UI instead of
          // pretending a direct builder call proves the surface.
          if (viewport.width <= 480) {
            await page.getByTestId('header-mobile-overflow-toggle').click()
            await page.getByTestId('header-mobile-actions-drawer').waitFor({ state: 'visible' })
            const [download] = await Promise.all([
              page.waitForEvent('download', { timeout: 60000 }),
              page.getByTestId('weekly-export-pdf').click(),
            ])
            const pdfPath = path.join(outputDir, 'candidate6-part1b-weekly.pdf')
            await download.saveAs(pdfPath)
            const evidence = await fileEvidence(pdfPath)
            const prefix = (await readFile(pdfPath)).subarray(0, 5).toString('ascii')
            if (prefix !== '%PDF-') throw new Error('weekly PDF download is not a PDF')
            receipt.surfaces.push({
              surface_id: 'weekly-pdf',
              viewport: viewport.label,
              url: page.url(),
              marker: '[data-testid="weekly-export-pdf"]',
              evidence,
            })
          }

          const simpleRoutes = [
            {
              id: 'watchlist',
              pathname: '/portfolio/me/watchlist',
              marker: '[data-testid="watchlist-panel"]',
            },
            {
              id: 'events',
              pathname: '/portfolio/me/events',
              marker: '[data-testid="events-panel"]',
            },
          ]
          await page.addInitScript(
            ({ watchlist }) => {
              localStorage.setItem('pf-me-watchlist-v1', JSON.stringify(watchlist))
            },
            { watchlist: GLOBAL_TAP_TARGET_WATCHLIST }
          )
          for (const route of simpleRoutes) {
            state.surfaceVerified = false
            await navigateForReceipt(
              page,
              state,
              absoluteUrl(args.baseUrl, route.pathname),
              route.marker
            )
            await captureCheckpoint(
              page,
              state,
              receipt,
              { id: route.id, marker: route.marker, viewport },
              outputDir
            )
          }
          await closeVerifiedPage(page, state)
        }

        // Research launches a POST-backed chips overview request. Give it an isolated page so a
        // route-matrix transition or close cannot manufacture an abort that would be unsafe to
        // classify as navigation noise.
        {
          const { page, state } = await createObservedPage('research')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/research',
            marker: '[data-testid="chips-panel"]',
            captureState: { tab: 'research' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'research', marker: '[data-testid="chips-panel"]', viewport },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // Overview has its own persisted view mode. Isolate it so that state cannot redirect
        // the subsequent portfolio routes back to the overview shell.
        {
          const { page, state } = await createObservedPage('overview')
          // the headline can be absent (OVERVIEW LOCK contract 5); the summary grid is in the header of
          // both the data and the empty branch once loading ends
          const marker =
            '[data-testid="overview-summary-metrics-grid"], [data-testid="overview-empty-state"]'
          await openReceiptApp(page, {
            pathname: '/portfolio/me/overview',
            marker,
            captureState: { tab: 'overview' },
            jsonStorage: { 'pf-view-mode-v1': 'overview' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'overview', marker, viewport },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // Holdings list variants and drawer share the same seeded missing-cost row.
        {
          const { page, state } = await createObservedPage('holdings')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/holdings',
            marker: '[data-testid="holdings-panel"]',
            captureState: { tab: 'holdings' },
            rawStorage: { 'pf-me-holdings-view-v1': 'list' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'holdings-list', marker: '[data-testid="holdings-panel"]', viewport },
            outputDir
          )
          const missingCostRow = page.getByTestId('holding-row-2308')
          await missingCostRow.waitFor({ state: 'visible' })
          const missingCostText = await missingCostRow.innerText()
          if (/成本\s*(?:0(?:\.0+)?|null)/.test(missingCostText)) {
            throw new Error(`holdings row fabricated missing cost: ${missingCostText}`)
          }
          receipt.checks[`${viewport.label}:missing-cost-row`] = missingCostText

          await page.getByTestId('holdings-glance-view-switcher-agate').click()
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'holdings-agate', marker: '[data-testid="holdings-glance-agate"]', viewport },
            outputDir
          )
          await page.getByTestId('holdings-glance-view-switcher-spectrum').click()
          await captureCheckpoint(
            page,
            state,
            receipt,
            {
              id: 'holdings-spectrum',
              marker: '[data-testid="holdings-glance-spectrum"]',
              viewport,
            },
            outputDir
          )
          state.surfaceVerified = false
          await navigateForReceipt(
            page,
            state,
            absoluteUrl(args.baseUrl, '/portfolio/me/holdings?stock=2308'),
            '[data-testid="holding-drawer-canonical-title"]'
          )
          await captureCheckpoint(
            page,
            state,
            receipt,
            {
              id: 'holdings-drawer',
              marker: '[data-testid="holding-drawer-canonical-title"]',
              viewport,
            },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // Mount the directly changed aggregate-only branch in the real runtime.
        // A canonical insider portfolio drives the same resolveViewMode path as
        // production; a component-only assertion is not browser receipt proof.
        {
          const { page, state } = await createObservedPage('holdings-insider')
          await openReceiptApp(page, {
            pathname: '/portfolio/9990/holdings',
            marker: '[data-testid="holdings-aggregate-only-panel"]',
            captureState: { tab: 'holdings' },
            jsonStorage: {
              'pf-portfolios-v1': [
                { id: 'me', name: '小奎主要投資', isOwner: true, createdAt: '2026-04-01' },
                { id: '9990', name: '示範乙', isOwner: false, createdAt: '2026-04-01' },
              ],
              'pf-active-portfolio-v1': '9990',
              'pf-9990-holdings-v2': receiptHoldings,
            },
            rawStorage: { 'pf-9990-holdings-view-v1': 'list' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            {
              id: 'holdings-aggregate-only',
              marker: '[data-testid="holdings-aggregate-only-panel"]',
              viewport,
            },
            outputDir
          )
          if ((await page.locator('[data-testid^="holding-row-"]').count()) !== 0) {
            throw new Error('aggregate-only receipt leaked per-stock holding rows')
          }
          await closeVerifiedPage(page, state)
        }

        // Daily three-state machine plus the expanded stock breakdown.
        {
          const { page, state } = await createObservedPage('daily')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/daily?dailyDemoState=waiting',
            marker: '[data-testid="daily-waiting-state"]',
            captureState: { tab: 'daily', dailyState: 'waiting' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'daily-waiting', marker: '[data-testid="daily-waiting-state"]', viewport },
            outputDir
          )
          const dailyStates = [
            {
              id: 'daily-partial',
              state: 'partial',
              marker: '[data-testid="daily-partial-state"]',
            },
            {
              id: 'daily-ready',
              state: 'ready',
              marker: '[data-testid="daily-ready-state"]',
            },
          ]
          await page.addInitScript(
            ({ readyStorage }) => {
              for (const [key, value] of Object.entries(readyStorage)) {
                localStorage.setItem(key, JSON.stringify(value))
              }
            },
            { readyStorage: GLOBAL_TAP_TARGET_READY_STORAGE }
          )
          for (const daily of dailyStates) {
            state.surfaceVerified = false
            await navigateForReceipt(
              page,
              state,
              absoluteUrl(
                args.baseUrl,
                `/portfolio/me/daily?capture=canonical&dailyDemoToggle=1&dailyDemoState=${daily.state}`
              ),
              daily.marker
            )
            await captureCheckpoint(
              page,
              state,
              receipt,
              { id: daily.id, marker: daily.marker, viewport },
              outputDir
            )
          }
          const expand = page.getByTestId('stock-breakdown-expand-button')
          if (await expand.isVisible().catch(() => false)) await expand.click()
          await captureCheckpoint(
            page,
            state,
            receipt,
            {
              id: 'daily-breakdown',
              marker: '[data-testid="stock-breakdown-section"]',
              viewport,
            },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // News stream, timeline and event drawer.
        {
          const { page, state } = await createObservedPage('news')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/news?newsView=stream',
            marker: '[data-testid="news-layout"]',
            captureState: { tab: 'news', newsView: 'stream' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'news-stream', marker: '[data-testid="news-layout"]', viewport },
            outputDir
          )
          await page
            .getByTestId('information-view-switch')
            .getByText('時間軸', { exact: true })
            .click()
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'news-timeline', marker: '[data-testid="information-timeline"]', viewport },
            outputDir
          )
          const eventCard = page
            .locator(
              '[data-testid="information-timeline-mobile-event"], [data-testid="information-timeline-desktop"] button.event-card'
            )
            .first()
          await eventCard.waitFor({ state: 'visible' })
          await eventCard.click()
          await captureCheckpoint(
            page,
            state,
            receipt,
            {
              id: 'news-event-drawer',
              marker: '[data-testid="information-event-drawer"]',
              viewport,
            },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }

        // Trade wizard stages are full route transitions and deliberately exercise cancellation classification.
        {
          const { page, state } = await createObservedPage('trade')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/trade?tradeStep=upload',
            marker: '[data-testid="trade-wizard-upload-zone"]',
            captureState: { tab: 'trade', tradeStep: 'upload' },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'trade-upload', marker: '[data-testid="trade-wizard-upload-zone"]', viewport },
            outputDir
          )
          const tradeSteps = [
            { id: 'trade-parse', step: 'parse', marker: '[data-testid="trade-parse-results"]' },
            {
              id: 'trade-preview',
              step: 'preview',
              marker: '[data-testid="trade-preview-panel"]',
            },
            { id: 'trade-done', step: 'done', marker: '[data-testid="trade-wizard-applied"]' },
          ]
          for (const trade of tradeSteps) {
            state.surfaceVerified = false
            await navigateForReceipt(
              page,
              state,
              absoluteUrl(args.baseUrl, `/portfolio/me/trade?tradeStep=${trade.step}`),
              trade.marker
            )
            await captureCheckpoint(
              page,
              state,
              receipt,
              { id: trade.id, marker: trade.marker, viewport },
              outputDir
            )
          }
          await closeVerifiedPage(page, state)
        }

        // Populated log state exercises the changed number rendering path.
        {
          const { page, state } = await createObservedPage('log')
          await openReceiptApp(page, {
            pathname: '/portfolio/me/log',
            marker: '[data-testid="trade-log-list"]',
            captureState: { tab: 'log', selectedLogId: CANONICAL_LOG_ROWS[0].id },
            jsonStorage: { 'pf-me-log-v2': CANONICAL_LOG_ROWS },
          })
          await captureCheckpoint(
            page,
            state,
            receipt,
            { id: 'trade-log', marker: '[data-testid="trade-log-list"]', viewport },
            outputDir
          )
          await closeVerifiedPage(page, state)
        }
      } finally {
        for (const [page, state] of pageStates) {
          if (!page.isClosed()) await closeVerifiedPage(page, state).catch(() => {})
        }
        const tracePath = path.join(outputDir, `${viewport.label}-trace.zip`)
        await context.tracing.stop({ path: tracePath })
        receipt.traces.push(await fileEvidence(tracePath))
        await context.close()
        receipt.request_failures.push(
          ...rawRequestFailures.map((failure) =>
            classifyRequestFailure({
              ...failure,
              replacement_succeeded: successfulReadRequests.has(
                readRequestKey({
                  pageGroup: failure.page_group,
                  generation: failure.request_generation,
                  method: failure.method,
                  url: failure.url,
                  bodySha256: failure.request_body_sha256,
                })
              ),
            })
          )
        )
      }
    }

    const capturedTargets = new Set(
      receipt.surfaces.map((surface) => `${surface.surface_id}@${surface.viewport}`)
    )
    const requiredTargets = VIEWPORTS.flatMap((viewport) =>
      COERCION_RECEIPT_BROWSER_SURFACES.map((surface) => `${surface}@${viewport.label}`)
    )
    requiredTargets.push('weekly-pdf@mobile-375x812')
    const missingTargets = requiredTargets.filter((target) => !capturedTargets.has(target))

    receipt.request_failure_summary = summarizeRequestFailures(receipt.request_failures)
    receipt.checks.surface_coverage = {
      required: requiredTargets,
      captured: [...capturedTargets].sort(),
      missing: missingTargets,
    }
    receipt.checks.request_failures = receipt.request_failure_summary
    receipt.checks.console_errors = receipt.console_errors.length
    receipt.checks.page_errors = receipt.page_errors.length
    const unexpectedHttpErrors = receipt.http_errors.filter((entry) => entry.expected !== true)
    receipt.checks.http_errors = {
      total: receipt.http_errors.length,
      expected: receipt.http_errors.length - unexpectedHttpErrors.length,
      unexpected: unexpectedHttpErrors.length,
    }

    const unexpectedConsoleErrors = receipt.console_errors.filter((entry) => {
      if (
        entry.page_group === 'auth' &&
        /server responded with a status of 401/i.test(entry.message) &&
        new URL(entry.location?.url || args.baseUrl, args.baseUrl).pathname ===
          '/api/session/bootstrap'
      ) {
        return false
      }
      if (!/Failed to load resource.*ERR_ABORTED/i.test(entry.message)) return true
      return !receipt.request_failures.some(
        (failure) =>
          failure.expected === true &&
          failure.viewport === entry.viewport &&
          failure.page_group === entry.page_group
      )
    })
    const unexpectedPageErrors = receipt.page_errors.filter(
      (entry) =>
        !(
          entry.page_url === 'about:blank' &&
          /(?:localStorage|access is denied|SecurityError)/i.test(entry.message)
        )
    )
    receipt.checks.error_classification = {
      unexpected_console_errors: unexpectedConsoleErrors,
      expected_page_errors: receipt.page_errors.filter(
        (entry) => !unexpectedPageErrors.includes(entry)
      ),
      unexpected_page_errors: unexpectedPageErrors,
    }

    const failures = []
    if (missingTargets.length > 0) failures.push(`missing surfaces: ${missingTargets.join(', ')}`)
    if (receipt.request_failure_summary.unexpected > 0) {
      failures.push(`${receipt.request_failure_summary.unexpected} unexpected request failures`)
    }
    if (unexpectedConsoleErrors.length > 0) {
      failures.push(`${unexpectedConsoleErrors.length} unexpected console errors`)
    }
    if (unexpectedPageErrors.length > 0) {
      failures.push(`${unexpectedPageErrors.length} unexpected page errors`)
    }
    if (unexpectedHttpErrors.length > 0) {
      failures.push(`${unexpectedHttpErrors.length} unexpected HTTP errors`)
    }
    if (failures.length > 0) throw new Error(failures.join('; '))

    receipt.status = 'passed'
  } catch (error) {
    runError = error
    receipt.status = 'failed'
    receipt.failure = errorText(error)
  } finally {
    receipt.finished_at = new Date().toISOString()
    receipt.request_failure_summary = summarizeRequestFailures(receipt.request_failures)
    await browser.close()
    const receiptPath = path.join(outputDir, 'receipt.json')
    await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8')
    console.log(JSON.stringify({ status: receipt.status, receipt: receiptPath }))
  }

  if (runError) throw runError
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await captureCoercionReceipt()
  } catch (error) {
    console.error(errorText(error))
    process.exitCode = 1
  }
}

#!/usr/bin/env node
// @ts-check
// ⚠ 2026-08-25：這支腳本目前**沒有接線**——不在 package.json 的 script、不在任何 CI workflow，
// tests/visual/ 底下也沒有 Playwright spec。它是手動腳本，不是 gate。
// 而且它讀的 matrix（docs/charters/canonical-visual-acceptance-v3.yml）的 canonical_render
// 指向 2026-05-05 那個交接 bundle，**那不是最後一版**——2026-06-09 才是，兩版之間
// holdings.jsx 從 324 行變成 1115 行。跑它之前先讀該 charter 檔頭的更正說明。

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'
import { surfaceIdToSlug } from './capture-canonical-baselines.mjs'
import {
  getScreenshotParitySurface,
  seedScreenshotParityState,
} from '../tests/visual/screenshot-parity/fixtures.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')

export const DEFAULT_MATRIX_PATH = 'docs/charters/canonical-visual-acceptance-v3.yml'
export const DEFAULT_BASE_URL = 'http://127.0.0.1:3002'
export const DEFAULT_OUTPUT_DIR = '.tmp/screenshot-parity/current'
export const DEFAULT_REPORT_PATH = '.tmp/screenshot-parity/report.json'
export const DEFAULT_SETTLE_MS = 500

const SUPPRESSED_OVERLAY_SELECTORS = Object.freeze([
  '[data-testid="trade-disclaimer-modal"]',
  '[data-testid="onboarding-tour"]',
  '.cmd-k-fab',
  '.cmd-k-modal',
  '#cmd-k-palette',
])

/**
 * @typedef {Record<string, unknown>} Dict
 * @typedef {{
 *   browser: 'chromium' | 'webkit',
 *   viewportLabel: string,
 *   width: number,
 *   height: number,
 *   deviceScaleFactor?: number,
 *   isMobile?: boolean,
 *   hasTouch?: boolean,
 * }} ScreenshotViewport
 * @typedef {{
 *   surfaceId: string,
 *   referenceStatus: string,
 *   productionUrl: string,
 *   captureState: Dict,
 *   screenshotReference: { desktop?: string | null, mobile?: string | null },
 *   visualGate: { blocking: boolean, threshold: number },
 *   expectedSelectors: string[],
 *   expectedText: string[],
 * }} ScreenshotRow
 * @typedef {ScreenshotViewport & {
 *   row: ScreenshotRow,
 *   outputPath: string,
 *   printedOutputPath: string,
 * }} ScreenshotTarget
 * @typedef {{
 *   url: string,
 *   method: string,
 *   resource_type: string,
 *   is_navigation_request: boolean,
 *   error_text: string,
 *   frame_url?: string,
 *   request_page_url_at_start?: string,
 *   page_url_at_failure?: string,
 *   lifecycle_phase?: string,
 *   surface_verified?: boolean,
 *   started_during_planned_navigation?: boolean,
 *   replacement_succeeded?: boolean,
 *   semantically_idempotent_read?: boolean,
 *   planned_navigation?: {
 *     kind?: string,
 *     from_url?: string,
 *     to_url?: string,
 *     landed?: boolean,
 *   },
 * }} RequestFailure
 */

export class UsageError extends Error {}

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    throw new UsageError(usage())
  }

  return {
    matrixPath: readStringFlag(argv, '--matrix') || DEFAULT_MATRIX_PATH,
    baseUrl: readStringFlag(argv, '--base-url') || DEFAULT_BASE_URL,
    outputDir: readStringFlag(argv, '--output-dir') || DEFAULT_OUTPUT_DIR,
    reportPath: readStringFlag(argv, '--report') || DEFAULT_REPORT_PATH,
    surfaces: readRepeatedStringFlag(argv, '--surface'),
    browsers: readRepeatedStringFlag(argv, '--browser'),
    dryRun: argv.includes('--dry-run'),
    includeNonBlocking: argv.includes('--include-nonblocking'),
    allowMissing: argv.includes('--allow-missing'),
    quiet: argv.includes('--quiet'),
  }
}

/**
 * @param {{
 *   matrixPath?: string,
 *   baseUrl?: string,
 *   outputDir?: string,
 *   reportPath?: string,
 *   surfaces?: string[],
 *   browsers?: string[],
 *   dryRun?: boolean,
 *   includeNonBlocking?: boolean,
 *   allowMissing?: boolean,
 *   quiet?: boolean,
 * }} options
 */
export async function captureScreenshotParity(options = {}) {
  const matrixPath = options.matrixPath || DEFAULT_MATRIX_PATH
  const baseUrl = options.baseUrl || DEFAULT_BASE_URL
  const outputDir = options.outputDir || DEFAULT_OUTPUT_DIR
  const reportPath = options.reportPath || DEFAULT_REPORT_PATH
  const matrix = await loadMatrix(matrixPath)
  const rows = normalizeScreenshotRows(matrix, {
    includeNonBlocking: Boolean(options.includeNonBlocking),
    surfaceFilter: options.surfaces || [],
  })
  const viewports = normalizeBrowserMatrix(matrix.browser_matrix, {
    browserFilter: options.browsers || [],
  })
  const targets = resolveScreenshotTargets(rows, viewports, outputDir)

  const report = {
    status: options.dryRun ? 'dry-run' : 'pending',
    matrix_path: path.relative(REPO_ROOT, path.resolve(REPO_ROOT, matrixPath)),
    base_url: baseUrl,
    output_dir: path.relative(REPO_ROOT, path.resolve(REPO_ROOT, outputDir)),
    generated_at: new Date().toISOString(),
    surfaces: rows.map((row) => ({
      surface_id: row.surfaceId,
      reference_status: row.referenceStatus,
      production_url: row.productionUrl,
      expected_selectors: row.expectedSelectors,
      expected_text: row.expectedText,
    })),
    targets: targets.map((target) => ({
      surface_id: target.row.surfaceId,
      browser: target.browser,
      viewport_label: target.viewportLabel,
      output_path: target.printedOutputPath,
      status: options.dryRun ? 'dry-run' : 'pending',
      request_failure_summary: summarizeRequestFailures([]),
      request_failures: [],
    })),
    request_failure_summary: summarizeRequestFailures([]),
  }

  if (options.dryRun) {
    await writeJsonReport(reportPath, report)
    return report
  }

  const playwright = await loadPlaywright()
  const results = []
  for (const target of targets) {
    if (!options.quiet) {
      console.error(
        `[capture] ${target.row.surfaceId} ${target.browser}/${target.viewportLabel} -> ${target.printedOutputPath}`
      )
    }
    results.push(await captureTarget(playwright, target, baseUrl))
  }

  report.targets = results
  report.request_failure_summary = summarizeRequestFailures(
    results.flatMap((item) => item.request_failures || [])
  )
  report.status = results.some((item) => item.request_failure_summary?.unexpected > 0)
    ? 'request-failed'
    : results.some((item) => item.status === 'capture-error')
      ? 'capture-error'
      : results.some((item) => item.status !== 'ok')
        ? 'state-mismatch'
        : 'ok'
  await writeJsonReport(reportPath, report)

  if (report.status !== 'ok' && !options.allowMissing) {
    const failed = results
      .filter((item) => item.status !== 'ok')
      .map((item) => `${item.surface_id} ${item.browser}/${item.viewport_label}: ${item.status}`)
      .join('\n')
    throw new Error(`Screenshot parity capture found missing or blocked states:\n${failed}`)
  }

  return report
}

/**
 * @param {string} matrixPath
 */
export async function loadMatrix(matrixPath) {
  const absolutePath = path.resolve(REPO_ROOT, matrixPath)
  if (!existsSync(absolutePath)) throw new Error(`Matrix file not found: ${absolutePath}`)

  let parsed
  try {
    parsed = YAML.parse(await readFile(absolutePath, 'utf8'))
  } catch (error) {
    throw new Error(`Invalid YAML in matrix ${absolutePath}: ${errorMessage(error)}`)
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Matrix ${absolutePath} must be a YAML object.`)
  }
  return /** @type {Dict} */ (parsed)
}

/**
 * @param {unknown} rawSurfaces
 * @param {{ includeNonBlocking?: boolean, surfaceFilter?: string[] }} [options]
 * @returns {ScreenshotRow[]}
 */
export function normalizeScreenshotRows(rawMatrix, options = {}) {
  const matrix = assertRecord(rawMatrix, 'matrix')
  const rawSurfaces = matrix.surfaces
  if (!Array.isArray(rawSurfaces)) throw new Error('Matrix must define surfaces[].')
  const requested = new Set((options.surfaceFilter || []).filter(Boolean))

  return rawSurfaces
    .map((surface, index) => normalizeScreenshotRow(surface, index))
    .filter((row) => {
      if (requested.size && !requested.has(row.surfaceId)) return false
      if (options.includeNonBlocking) return true
      return row.referenceStatus === 'active-screenshot' && row.visualGate.blocking === true
    })
}

/**
 * @param {unknown} raw
 * @param {number} index
 * @returns {ScreenshotRow}
 */
function normalizeScreenshotRow(raw, index) {
  const row = assertRecord(raw, `surfaces[${index}]`)
  const surfaceId = readRequiredString(row, 'surface_id', `surfaces[${index}]`)
  const referenceStatus = readRequiredString(row, 'reference_status', surfaceId)
  const fixture = getScreenshotParitySurface(surfaceId)
  const visualGate = normalizeVisualGate(row.visual_gate)
  const canonicalRef = assertRecord(row.canonical_ref, `${surfaceId}.canonical_ref`)
  const screenshotReference = assertRecord(
    canonicalRef.screenshot_reference,
    `${surfaceId}.canonical_ref.screenshot_reference`
  )
  const captureState = assertRecord(canonicalRef.capture_state, `${surfaceId}.capture_state`)
  const productionUrl = readRequiredString(row, 'production_url', surfaceId)

  if (referenceStatus === 'active-screenshot' && !fixture) {
    throw new Error(`${surfaceId} is active-screenshot but has no screenshot parity fixture.`)
  }
  if (referenceStatus === 'active-screenshot') {
    for (const device of ['desktop', 'mobile']) {
      const ref = screenshotReference[device]
      if (typeof ref !== 'string' || ref.trim() === '') {
        throw new Error(`${surfaceId} active row must define ${device} screenshot_reference.`)
      }
      if (!existsSync(path.resolve(REPO_ROOT, ref))) {
        throw new Error(`${surfaceId} ${device} screenshot reference does not exist: ${ref}`)
      }
    }
  }

  return {
    surfaceId,
    referenceStatus,
    productionUrl,
    captureState,
    screenshotReference: {
      desktop: typeof screenshotReference.desktop === 'string' ? screenshotReference.desktop : null,
      mobile: typeof screenshotReference.mobile === 'string' ? screenshotReference.mobile : null,
    },
    visualGate,
    expectedSelectors: fixture?.expectedSelectors || [],
    expectedText: fixture?.expectedText || [],
  }
}

/**
 * @param {unknown} rawBrowserMatrix
 * @param {{ browserFilter?: string[] }} [options]
 * @returns {ScreenshotViewport[]}
 */
export function normalizeBrowserMatrix(rawBrowserMatrix, options = {}) {
  if (!Array.isArray(rawBrowserMatrix)) throw new Error('Matrix must define browser_matrix[].')
  const requested = new Set((options.browserFilter || []).filter(Boolean))

  return rawBrowserMatrix
    .map((raw, index) => {
      const viewport = assertRecord(raw, `browser_matrix[${index}]`)
      const browser = readRequiredString(viewport, 'browser', `browser_matrix[${index}]`)
      if (browser !== 'chromium' && browser !== 'webkit') {
        throw new Error(`Unsupported browser ${browser} in browser_matrix[${index}].`)
      }
      return {
        browser,
        viewportLabel: readRequiredString(viewport, 'viewport_label', `browser_matrix[${index}]`),
        width: readPositiveInteger(viewport, 'width', `browser_matrix[${index}]`),
        height: readPositiveInteger(viewport, 'height', `browser_matrix[${index}]`),
        ...(typeof viewport.deviceScaleFactor === 'number'
          ? { deviceScaleFactor: viewport.deviceScaleFactor }
          : {}),
        ...(typeof viewport.isMobile === 'boolean' ? { isMobile: viewport.isMobile } : {}),
        ...(typeof viewport.hasTouch === 'boolean' ? { hasTouch: viewport.hasTouch } : {}),
      }
    })
    .filter((viewport) => !requested.size || requested.has(viewport.browser))
}

/**
 * @param {ScreenshotRow[]} rows
 * @param {ScreenshotViewport[]} viewports
 * @param {string} outputDir
 * @returns {ScreenshotTarget[]}
 */
export function resolveScreenshotTargets(rows, viewports, outputDir = DEFAULT_OUTPUT_DIR) {
  const absoluteOutputDir = path.resolve(REPO_ROOT, outputDir)
  return rows.flatMap((row) =>
    viewports.map((viewport) => {
      const fileName = `${surfaceIdToSlug(row.surfaceId)}--${viewport.browser}--${viewport.viewportLabel}.png`
      const outputPath = path.join(absoluteOutputDir, viewport.browser, fileName)
      return {
        ...viewport,
        row,
        outputPath,
        printedOutputPath: path.relative(REPO_ROOT, outputPath),
      }
    })
  )
}

/**
 * @param {string} baseUrl
 * @param {ScreenshotRow} row
 */
export function buildTargetUrl(baseUrl, row) {
  return new URL(row.productionUrl, baseUrl).toString()
}

/**
 * A cancelled request is expected only when the collector proves that the same
 * request succeeded in the same page generation, or a different document
 * navigation was superseded after the requested target became the final page.
 * Route landing alone never proves replacement; un-replaced failures stay blocking.
 *
 * @param {RequestFailure} failure
 * @param {{ expectedPageUrl?: string, finalPageUrl?: string }} [context]
 */
export function classifyRequestFailure(failure, context = {}) {
  const errorText = String(failure.error_text || '')
  const isAborted = /net::err_aborted/i.test(errorText)
  const isDocumentNavigation =
    failure.is_navigation_request === true && failure.resource_type === 'document'
  const targetReached =
    Boolean(context.expectedPageUrl) &&
    sameUrlIgnoringHash(context.finalPageUrl, context.expectedPageUrl)
  const requestWasSuperseded =
    Boolean(failure.url) && !sameUrlIgnoringHash(failure.url, context.finalPageUrl)
  const plannedNavigation = failure.planned_navigation
  const plannedNavigationCancellation =
    isAborted &&
    failure.method === 'GET' &&
    ['document', 'fetch', 'xhr'].includes(failure.resource_type) &&
    failure.replacement_succeeded === true &&
    plannedNavigation?.kind === 'receipt-route-navigation' &&
    plannedNavigation?.landed === true &&
    Boolean(plannedNavigation.from_url) &&
    Boolean(plannedNavigation.to_url) &&
    !sameUrlIgnoringHash(plannedNavigation.from_url, plannedNavigation.to_url) &&
    failure.started_during_planned_navigation === true &&
    sameOrigin(failure.url, plannedNavigation.to_url)

  if (plannedNavigationCancellation) {
    return {
      ...failure,
      classification: 'expected-navigation-cancellation',
      expected: true,
      reason:
        'A read-only request was cancelled during an explicit route transition, and the same request completed in the same page generation.',
    }
  }

  if (
    isAborted &&
    failure.method === 'GET' &&
    failure.lifecycle_phase === 'verified-page-close' &&
    failure.surface_verified === true
  ) {
    return {
      ...failure,
      classification: 'expected-page-teardown-cancellation',
      expected: true,
      reason:
        'A read-only request was cancelled only after the surface passed and its page closed.',
    }
  }

  if (
    isAborted &&
    (failure.method === 'GET' || failure.semantically_idempotent_read === true) &&
    ['fetch', 'xhr'].includes(failure.resource_type) &&
    failure.replacement_succeeded === true
  ) {
    return {
      ...failure,
      classification: 'expected-superseded-read-request',
      expected: true,
      reason:
        'An idempotent read was cancelled, and the same request completed in the same page generation.',
    }
  }

  if (isAborted && isDocumentNavigation && targetReached && requestWasSuperseded) {
    return {
      ...failure,
      classification: 'expected-superseded-navigation',
      expected: true,
      reason: 'A different document navigation was aborted after the receipt target loaded.',
    }
  }

  return {
    ...failure,
    classification: isAborted ? 'unexpected-aborted-request' : 'unexpected-request-failure',
    expected: false,
    reason: isAborted
      ? 'ERR_ABORTED was not a superseded document navigation with a verified target page.'
      : 'The request failed for a reason other than an expected navigation replacement.',
  }
}

/**
 * @param {Array<RequestFailure & { classification?: string, expected?: boolean }>} failures
 */
export function summarizeRequestFailures(failures) {
  const byClassification = {}
  let expected = 0
  let unexpected = 0
  for (const failure of failures) {
    const classification = failure.classification || 'unclassified'
    byClassification[classification] = (byClassification[classification] || 0) + 1
    if (failure.expected === true) expected += 1
    else unexpected += 1
  }
  return {
    total: failures.length,
    expected,
    unexpected,
    by_classification: byClassification,
  }
}

/**
 * @param {unknown} playwright
 * @param {ScreenshotTarget} target
 * @param {string} baseUrl
 */
async function captureTarget(playwright, target, baseUrl) {
  const browserType = /** @type {Record<string, import('playwright').BrowserType>} */ (playwright)[
    target.browser
  ]
  if (!browserType) throw new Error(`Unsupported browser ${target.browser}.`)

  const expectedPageUrl = buildTargetUrl(baseUrl, target.row)
  const rawRequestFailures = []
  let finalPageUrl = ''
  await mkdir(path.dirname(target.outputPath), { recursive: true })
  const browser = await browserType.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: target.width, height: target.height },
      deviceScaleFactor: target.deviceScaleFactor ?? 1,
      isMobile: target.isMobile ?? target.width <= 480,
      hasTouch: target.hasTouch ?? target.width <= 480,
    })
    try {
      const page = await context.newPage()
      const requestPageUrls = new WeakMap()
      const onRequest = (request) => {
        requestPageUrls.set(request, page.url())
      }
      const onRequestFailed = (request) => {
        const failure = request.failure()
        rawRequestFailures.push({
          url: request.url(),
          method: request.method(),
          resource_type: request.resourceType(),
          is_navigation_request: request.isNavigationRequest(),
          error_text: failure?.errorText || 'unknown',
          frame_url: requestFrameUrl(request),
          request_page_url_at_start: requestPageUrls.get(request) || '',
          page_url_at_failure: page.url(),
        })
      }
      page.on('request', onRequest)
      page.on('requestfailed', onRequestFailed)
      try {
        await seedScreenshotParityState(page, {
          surfaceId: target.row.surfaceId,
          captureState: target.row.captureState,
        })
        const url = expectedPageUrl
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
        await waitForNetworkIdleOrSettle(page)
        await waitForFonts(page)
        await page.waitForSelector('#root > *', { timeout: 30_000 })
        await applyCaptureSuppression(page)
        await page.waitForTimeout(DEFAULT_SETTLE_MS)

        const assessment = await assessRuntimeState(page, target.row)
        await page.screenshot({
          path: target.outputPath,
          fullPage: false,
          animations: 'disabled',
        })

        finalPageUrl = page.url()
        const requestFailures = rawRequestFailures.map((failure) =>
          classifyRequestFailure(failure, { expectedPageUrl, finalPageUrl })
        )
        const requestFailureSummary = summarizeRequestFailures(requestFailures)

        const stateMismatch =
          assessment.missing_selectors.length ||
          assessment.missing_text.length ||
          assessment.visible_suppressed_overlays.length
        const status = stateMismatch
          ? requestFailureSummary.unexpected > 0
            ? 'state-mismatch+request-failed'
            : 'state-mismatch'
          : requestFailureSummary.unexpected > 0
            ? 'request-failed'
            : 'ok'

        return {
          surface_id: target.row.surfaceId,
          browser: target.browser,
          viewport_label: target.viewportLabel,
          url,
          output_path: target.printedOutputPath,
          status,
          ...assessment,
          request_failure_summary: requestFailureSummary,
          request_failures: requestFailures,
        }
      } finally {
        page.off('request', onRequest)
        page.off('requestfailed', onRequestFailed)
      }
    } finally {
      await context.close()
    }
  } catch (error) {
    const requestFailures = rawRequestFailures.map((failure) =>
      classifyRequestFailure(failure, { expectedPageUrl, finalPageUrl })
    )
    return {
      surface_id: target.row.surfaceId,
      browser: target.browser,
      viewport_label: target.viewportLabel,
      url: expectedPageUrl,
      output_path: target.printedOutputPath,
      status: 'capture-error',
      error: errorMessage(error),
      request_failure_summary: summarizeRequestFailures(requestFailures),
      request_failures: requestFailures,
    }
  } finally {
    await browser.close()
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
 * @param {unknown} left
 * @param {unknown} right
 */
function sameUrlIgnoringHash(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return false
  try {
    const leftUrl = new URL(left)
    const rightUrl = new URL(right)
    leftUrl.hash = ''
    rightUrl.hash = ''
    return leftUrl.toString() === rightUrl.toString()
  } catch {
    return left === right
  }
}

/**
 * @param {unknown} left
 * @param {unknown} right
 */
function sameOrigin(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left || !right) return false
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

/**
 * @param {import('playwright').Page} page
 */
export async function applyCaptureSuppression(page) {
  await page.addStyleTag({
    content: `
      ${SUPPRESSED_OVERLAY_SELECTORS.join(',\n      ')} {
        display: none !important;
        visibility: hidden !important;
        pointer-events: none !important;
      }
      * {
        caret-color: transparent !important;
      }
    `,
  })
  await page.evaluate(() => {
    document.documentElement.dataset.screenshotParityCapture = '1'
  })
}

/**
 * @param {import('playwright').Page} page
 * @param {ScreenshotRow} row
 */
export async function assessRuntimeState(page, row) {
  const missingSelectors = []
  for (const selector of row.expectedSelectors) {
    const visible = await page
      .locator(selector)
      .first()
      .isVisible({ timeout: 1000 })
      .catch(() => false)
    if (!visible) missingSelectors.push(selector)
  }

  const bodyText = await page
    .locator('body')
    .innerText({ timeout: 1000 })
    .catch(() => '')
  const missingText = row.expectedText.filter((text) => !bodyText.includes(text))
  const visibleSuppressedOverlays = []
  for (const selector of SUPPRESSED_OVERLAY_SELECTORS) {
    const visible = await page
      .locator(selector)
      .first()
      .isVisible({ timeout: 500 })
      .catch(() => false)
    if (visible) visibleSuppressedOverlays.push(selector)
  }

  return {
    missing_selectors: missingSelectors,
    missing_text: missingText,
    visible_suppressed_overlays: visibleSuppressedOverlays,
  }
}

/**
 * @param {string} reportPath
 * @param {unknown} report
 */
async function writeJsonReport(reportPath, report) {
  const absolutePath = path.resolve(REPO_ROOT, reportPath)
  await mkdir(path.dirname(absolutePath), { recursive: true })
  await writeFile(absolutePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
}

/**
 * @returns {Promise<typeof import('playwright')>}
 */
async function loadPlaywright() {
  try {
    return await import('playwright')
  } catch (error) {
    if (/** @type {{ code?: string }} */ (error)?.code === 'ERR_MODULE_NOT_FOUND') {
      throw new Error('Playwright is not installed. Run `npm i` and try again.')
    }
    throw error
  }
}

/**
 * @param {import('playwright').Page} page
 */
async function waitForNetworkIdleOrSettle(page) {
  try {
    await page.waitForLoadState('networkidle', { timeout: 10_000 })
  } catch {
    await page.waitForTimeout(DEFAULT_SETTLE_MS)
  }
}

/**
 * @param {import('playwright').Page} page
 */
async function waitForFonts(page) {
  await page.evaluate(async () => {
    if (!document.fonts?.ready) return
    await Promise.race([
      document.fonts.ready,
      new Promise((resolve) => {
        window.setTimeout(resolve, 10_000)
      }),
    ])
  })
}

/**
 * @param {unknown} raw
 * @param {string} label
 * @returns {Dict}
 */
function assertRecord(raw, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${label} must be an object.`)
  }
  return /** @type {Dict} */ (raw)
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} label
 */
function readRequiredString(record, key, label) {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must define non-empty string ${key}.`)
  }
  return value.trim()
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} label
 */
function readPositiveInteger(record, key, label) {
  const value = record[key]
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must define positive integer ${key}.`)
  }
  return value
}

/**
 * @param {unknown} raw
 */
function normalizeVisualGate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { blocking: true, threshold: 0.02 }
  }
  const config = /** @type {Dict} */ (raw)
  const threshold = readThreshold(config.threshold)
  return {
    blocking: typeof config.blocking === 'boolean' ? config.blocking : true,
    threshold,
  }
}

/**
 * @param {unknown} raw
 */
function readThreshold(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 0.02
  const config = /** @type {Dict} */ (raw)
  const defaultThreshold = config.default
  if (
    defaultThreshold &&
    typeof defaultThreshold === 'object' &&
    !Array.isArray(defaultThreshold)
  ) {
    const value = /** @type {Dict} */ (defaultThreshold).maxDiffPixelRatio
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  if (typeof config.maxDiffPixelRatio === 'number' && Number.isFinite(config.maxDiffPixelRatio)) {
    return config.maxDiffPixelRatio
  }
  return 0.02
}

/**
 * @param {string[]} argv
 * @param {string} flag
 */
function readStringFlag(argv, flag) {
  const index = argv.indexOf(flag)
  if (index === -1) return ''
  const value = argv[index + 1]
  if (!value || value.startsWith('--'))
    throw new UsageError(`Missing value for ${flag}\n${usage()}`)
  return value
}

/**
 * @param {string[]} argv
 * @param {string} flag
 */
function readRepeatedStringFlag(argv, flag) {
  const values = []
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] !== flag) continue
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) {
      throw new UsageError(`Missing value for ${flag}\n${usage()}`)
    }
    values.push(value)
  }
  return values
}

function usage() {
  return [
    'Usage: node scripts/capture-screenshot-parity.mjs [options]',
    '',
    'Options:',
    `  --matrix <path>       Matrix YAML. Default: ${DEFAULT_MATRIX_PATH}`,
    `  --base-url <url>      Running app URL. Default: ${DEFAULT_BASE_URL}`,
    `  --output-dir <dir>    Screenshot output dir. Default: ${DEFAULT_OUTPUT_DIR}`,
    `  --report <path>       JSON report path. Default: ${DEFAULT_REPORT_PATH}`,
    '  --surface <id>       Capture one surface. Repeatable.',
    '  --browser <name>     Capture one browser (chromium/webkit). Repeatable.',
    '  --dry-run            Validate matrix/fixtures and write a target report without launching browsers.',
    '  --allow-missing      Exit 0 even when state markers are missing; report still records mismatch.',
    '  --include-nonblocking Include blocked/deferred rows.',
    '  --quiet              Suppress per-target progress logs.',
  ].join('\n')
}

/**
 * @param {unknown} error
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const report = await captureScreenshotParity(args)
    console.log(`${report.status}: ${report.targets.length} screenshot parity targets`)
    if (report.status !== 'ok' && report.status !== 'dry-run' && !args.allowMissing) {
      process.exitCode = 1
    }
  } catch (error) {
    console.error(errorMessage(error))
    process.exitCode = error instanceof UsageError ? 2 : 1
  }
}

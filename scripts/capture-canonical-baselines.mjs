#!/usr/bin/env node
// @ts-check
// Historical May-canvas capture tool. The active Visual Canonical Gate compares
// pinned production PR base vs exact head; it imports this module's row helpers only.
// See docs/runbooks/visual-regression-gate.md. These historical PNGs do not prove
// parity with the June design handoff.

import { createReadStream, existsSync } from 'node:fs'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, '..')

export const DEFAULT_CANVAS_HTML = path.join(
  REPO_ROOT,
  'docs/design-handoff/2026-05-05設計交接檔/project/v2/index.html'
)
const DEFAULT_CANVAS_DIR = path.dirname(DEFAULT_CANVAS_HTML)
export const DEFAULT_OUTPUT_DIR = path.join(REPO_ROOT, 'tests/visual/canonical-baselines')

const VALID_BROWSERS = new Set(['chromium', 'webkit'])
const DEFAULT_SETTLE_MS = 500

/**
 * @typedef {Record<string, unknown>} Dict
 * @typedef {{
 *   browser: 'chromium' | 'webkit',
 *   label: string,
 *   width: number,
 *   height: number,
 *   deviceScaleFactor?: number,
 *   isMobile?: boolean,
 *   hasTouch?: boolean,
 * }} CanonicalViewport
 * @typedef {{
 *   surfaceId: string,
 *   captureState: Dict,
 *   viewports: CanonicalViewport[],
 *   visualGate: { threshold: number, blocking: boolean },
 *   rowPath: string,
 * }} CanonicalRow
 * @typedef {CanonicalViewport & {
 *   surfaceId: string,
 *   outputPath: string,
 *   printedOutputPath: string,
 * }} CaptureTarget
 */

export class UsageError extends Error {}

/**
 * @param {string[]} argv
 * @returns {{ rowPath: string }}
 */
export function parseArgs(argv) {
  const help = argv.includes('--help') || argv.includes('-h')
  if (help) throw new UsageError(usage())

  const rowFlag = argv.indexOf('--row')
  if (rowFlag === -1 || !argv[rowFlag + 1] || argv[rowFlag + 1].startsWith('--')) {
    throw new UsageError(usage())
  }

  return { rowPath: argv[rowFlag + 1] }
}

/**
 * @param {string} id
 */
export function surfaceIdToSlug(id) {
  const slug = String(id)
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '-')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')

  return slug || 'root'
}

/**
 * @param {string} rowPath
 * @returns {Promise<CanonicalRow>}
 */
export async function loadRow(rowPath) {
  const absoluteRowPath = path.resolve(REPO_ROOT, rowPath)

  if (!existsSync(absoluteRowPath)) {
    throw new Error(`Row file not found: ${absoluteRowPath}`)
  }

  let parsed
  try {
    parsed = YAML.parse(await readFile(absoluteRowPath, 'utf8'))
  } catch (error) {
    throw new Error(`Invalid YAML in row file ${absoluteRowPath}: ${errorMessage(error)}`)
  }

  return normalizeRow(parsed, absoluteRowPath)
}

/**
 * @param {CanonicalRow} row
 * @param {{ outputDir?: string }} [options]
 * @returns {CaptureTarget[]}
 */
export function resolveCaptureTargets(row, options = {}) {
  const outputDir = options.outputDir
    ? path.resolve(REPO_ROOT, options.outputDir)
    : DEFAULT_OUTPUT_DIR
  const surfaceSlug = surfaceIdToSlug(row.surfaceId)

  return row.viewports.map((viewport) => {
    const fileName = `${surfaceSlug}--${viewport.browser}--${viewport.label}.png`
    const outputPath = path.join(outputDir, fileName)
    return {
      ...viewport,
      surfaceId: row.surfaceId,
      outputPath,
      printedOutputPath: path.relative(REPO_ROOT, outputPath),
    }
  })
}

/**
 * @param {{ rowPath: string }} args
 * @returns {Promise<CaptureTarget[]>}
 */
export async function captureCanonicalBaselines(args) {
  const row = await loadRow(args.rowPath)
  const playwright = await loadPlaywright()
  const targets = resolveCaptureTargets(row)
  const server = await startStaticServer(DEFAULT_CANVAS_DIR)

  try {
    for (const target of targets) {
      await captureViewport(playwright, row.captureState, target, server.url)
      console.log(target.printedOutputPath)
    }
  } finally {
    await server.close()
  }

  return targets
}

/**
 * @param {unknown} playwright
 * @param {Dict} captureState
 * @param {CaptureTarget} target
 * @param {string} canvasUrl
 */
async function captureViewport(playwright, captureState, target, canvasUrl) {
  const browserType = /** @type {Record<string, import('playwright').BrowserType>} */ (playwright)[
    target.browser
  ]
  if (!browserType)
    throw new Error(`Unsupported browser "${target.browser}". Use chromium or webkit.`)

  await mkdir(path.dirname(target.outputPath), { recursive: true })

  let browser
  try {
    browser = await browserType.launch()
  } catch (error) {
    throw new Error(
      `Unable to launch Playwright browser "${target.browser}". Run ` +
        `npx playwright install ${target.browser} and try again. ${errorMessage(error)}`
    )
  }

  try {
    const context = await browser.newContext({
      viewport: { width: target.width, height: target.height },
      deviceScaleFactor: target.deviceScaleFactor ?? 1,
      isMobile: target.isMobile ?? target.width <= 480,
      hasTouch: target.hasTouch ?? target.width <= 480,
    })
    const page = await context.newPage()

    await page.addInitScript((state) => {
      window.__designState = state
    }, captureState)

    await page.goto(canvasUrl, {
      waitUntil: 'load',
      timeout: 60_000,
    })
    await waitForNetworkIdleOrSettle(page)
    await waitForFonts(page)
    await page.waitForSelector('#root > *', { timeout: 30_000 })
    await page.waitForTimeout(DEFAULT_SETTLE_MS)
    await page.screenshot({
      path: target.outputPath,
      fullPage: false,
      animations: 'disabled',
    })
    await context.close()
  } finally {
    await browser.close()
  }
}

/**
 * @param {string} rootDir
 * @returns {Promise<{ url: string, close: () => Promise<void> }>}
 */
async function startStaticServer(rootDir) {
  const absoluteRootDir = path.resolve(rootDir)
  const server = createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1')
      const pathname = decodeURIComponent(requestUrl.pathname)
      const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
      const filePath = path.resolve(absoluteRootDir, relativePath)

      if (!isInsideDir(filePath, absoluteRootDir)) {
        response.writeHead(403)
        response.end('Forbidden')
        return
      }

      const fileStat = await stat(filePath)
      if (!fileStat.isFile()) {
        response.writeHead(404)
        response.end('Not found')
        return
      }

      response.writeHead(200, { 'Content-Type': contentTypeFor(filePath) })
      createReadStream(filePath).pipe(response)
    } catch {
      response.writeHead(404)
      response.end('Not found')
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(undefined)
    })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Unable to start local static server for canonical canvas.')
  }

  return {
    url: `http://127.0.0.1:${address.port}/index.html`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}

/**
 * @param {string} filePath
 * @param {string} rootDir
 */
function isInsideDir(filePath, rootDir) {
  const relative = path.relative(rootDir, filePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/**
 * @param {string} filePath
 */
function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.js':
    case '.jsx':
    case '.mjs':
      return 'application/javascript; charset=utf-8'
    case '.json':
      return 'application/json; charset=utf-8'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.svg':
      return 'image/svg+xml; charset=utf-8'
    default:
      return 'application/octet-stream'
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
 * @returns {Promise<typeof import('playwright')>}
 */
async function loadPlaywright() {
  try {
    return await import('playwright')
  } catch (error) {
    if (/** @type {{ code?: string }} */ (error)?.code === 'ERR_MODULE_NOT_FOUND') {
      throw new Error(
        'Playwright is not installed. Install dev dependencies with `npm i`, or run ' +
          '`npm i -D playwright @playwright/test` before capturing baselines.'
      )
    }
    throw error
  }
}

/**
 * @param {unknown} raw
 * @param {string} rowPath
 * @returns {CanonicalRow}
 */
function normalizeRow(raw, rowPath) {
  const row = assertRecord(raw, `Row ${rowPath}`)
  const surfaceId = readRequiredString(row, 'surface_id', rowPath)
  const canonicalRef = assertRecord(row.canonical_ref, `canonical_ref in ${rowPath}`)
  const captureState = assertRecord(
    canonicalRef.capture_state,
    `canonical_ref.capture_state in ${rowPath}`
  )
  if (captureState.drawer !== null && captureState.drawer !== undefined) {
    validateStockDrawerPayload(captureState.drawer, rowPath)
  }
  if (captureState.eventDrawer !== null && captureState.eventDrawer !== undefined) {
    validateEventDrawerPayload(captureState.eventDrawer, rowPath)
  }
  const rawViewports = row.viewports

  if (!Array.isArray(rawViewports) || rawViewports.length === 0) {
    throw new Error(`Row ${rowPath} must define at least one viewport in viewports.`)
  }

  return {
    surfaceId,
    captureState,
    viewports: rawViewports.map((viewport, index) => normalizeViewport(viewport, index, rowPath)),
    visualGate: normalizeVisualGate(row.visual_gate, rowPath),
    rowPath,
  }
}

/**
 * Per Codex retro PR #55 R1 review: `drawer.jsx` DrawerBody (the holdings stock
 * drawer) reads `stock.{code,name,industry,kind,pnl,pct,shares,market,cost,price}`
 * for first-screen render and arithmetic (e.g. `stock.market / PORTFOLIO.totalMarket`,
 * `stock.pct.toFixed(2)`, `stock.shares.toLocaleString()`). Missing any of these
 * crashes mid-capture. Fail fast at normalization, not at Playwright runtime.
 *
 * @param {unknown} value
 * @param {string} rowPath
 */
function validateStockDrawerPayload(value, rowPath) {
  if (typeof value !== 'object' || Array.isArray(value) || value === null) {
    throw new Error(
      `capture_state.drawer in ${rowPath} must be a stock-shaped object, ` +
        `not a ${Array.isArray(value) ? 'array' : typeof value}. ` +
        `DrawerBody (project/v2/drawer.jsx · "持倉詳情" surface) renders a full stock object. ` +
        `Required schema: { code, name, industry, kind, pnl, pct, shares, market, cost, price }.`
    )
  }
  const stock = /** @type {Record<string, unknown>} */ (value)
  for (const field of ['code', 'name', 'industry', 'kind']) {
    if (typeof stock[field] !== 'string' || stock[field] === '') {
      throw new Error(
        `capture_state.drawer.${field} in ${rowPath} must be a non-empty string. ` +
          `DrawerBody dereferences stock.${field} for first-screen render.`
      )
    }
  }
  for (const field of ['pnl', 'pct', 'shares', 'market', 'cost', 'price']) {
    if (typeof stock[field] !== 'number' || !Number.isFinite(stock[field])) {
      throw new Error(
        `capture_state.drawer.${field} in ${rowPath} must be a finite number. ` +
          `DrawerBody runs arithmetic / .toFixed() / .toLocaleString() on stock.${field} ` +
          `(P&L hero + POSITION grid).`
      )
    }
  }
}

/**
 * EventDrawerBody (project/v2/drawer.jsx 「事件詳情」 surface) consumes the
 * canonical event schema from project/v2/data.js EVENTS:
 *   { id, lane, dayOffset, time, title, source, impact[, ticker] }
 *
 * eventDrawer is NOT stock-shaped — Claude conflated the two contracts in retro
 * R1, Codex caught it in retro PR #55 review. This validator enforces the right
 * schema so a row injecting `{ id, lane, dayOffset, time, title, source, impact }`
 * passes, and a row missing any required field is rejected before Playwright runs.
 *
 * @param {unknown} value
 * @param {string} rowPath
 */
function validateEventDrawerPayload(value, rowPath) {
  if (typeof value !== 'object' || Array.isArray(value) || value === null) {
    throw new Error(
      `capture_state.eventDrawer in ${rowPath} must be an event-shaped object, ` +
        `not a ${Array.isArray(value) ? 'array' : typeof value}. ` +
        `EventDrawerBody (project/v2/drawer.jsx · "事件詳情" surface) renders a canonical event. ` +
        `Required schema: { id, lane, dayOffset, time, title, source, impact[, ticker] }.`
    )
  }
  const event = /** @type {Record<string, unknown>} */ (value)
  for (const field of ['id', 'lane', 'title', 'source', 'impact']) {
    if (typeof event[field] !== 'string' || event[field] === '') {
      throw new Error(
        `capture_state.eventDrawer.${field} in ${rowPath} must be a non-empty string. ` +
          `EventDrawerBody dereferences event.${field}.`
      )
    }
  }
  for (const field of ['dayOffset', 'time']) {
    if (typeof event[field] !== 'number' || !Number.isFinite(event[field])) {
      throw new Error(
        `capture_state.eventDrawer.${field} in ${rowPath} must be a finite number. ` +
          `EventDrawerBody uses event.${field} for date / time positioning.`
      )
    }
  }
  if (event.ticker !== undefined && event.ticker !== null && typeof event.ticker !== 'string') {
    throw new Error(
      `capture_state.eventDrawer.ticker in ${rowPath} must be a string when present (or null).`
    )
  }
}

/**
 * @param {unknown} raw
 * @param {number} index
 * @param {string} rowPath
 * @returns {CanonicalViewport}
 */
function normalizeViewport(raw, index, rowPath) {
  const viewport = assertRecord(raw, `viewports[${index}] in ${rowPath}`)
  const browser = readRequiredString(viewport, 'browser', rowPath)
  if (!VALID_BROWSERS.has(browser)) {
    throw new Error(
      `Invalid browser "${browser}" in ${rowPath} viewports[${index}]. Use chromium or webkit.`
    )
  }

  const normalized = {
    browser: /** @type {'chromium' | 'webkit'} */ (browser),
    label: readRequiredString(viewport, 'label', rowPath),
    width: readRequiredPositiveInteger(viewport, 'width', rowPath),
    height: readRequiredPositiveInteger(viewport, 'height', rowPath),
  }

  const deviceScaleFactor = readOptionalPositiveNumber(viewport, 'deviceScaleFactor', rowPath)
  const isMobile = readOptionalBoolean(viewport, 'isMobile', rowPath)
  const hasTouch = readOptionalBoolean(viewport, 'hasTouch', rowPath)

  return {
    ...normalized,
    ...(deviceScaleFactor == null ? {} : { deviceScaleFactor }),
    ...(isMobile == null ? {} : { isMobile }),
    ...(hasTouch == null ? {} : { hasTouch }),
  }
}

/**
 * @param {unknown} raw
 * @param {string} rowPath
 * @returns {{ threshold: number, blocking: boolean }}
 */
function normalizeVisualGate(raw, rowPath) {
  if (raw == null) return { threshold: 0.02, blocking: true }

  const config = assertRecord(raw, `visual_gate in ${rowPath}`)
  const threshold = readOptionalRatio(config, 'threshold', rowPath) ?? 0.02
  const blocking = readOptionalBoolean(config, 'blocking', rowPath) ?? true

  return { threshold, blocking }
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {Dict}
 */
function assertRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`)
  }
  return /** @type {Dict} */ (value)
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} rowPath
 */
function readRequiredString(record, key, rowPath) {
  const value = record[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Row ${rowPath} must define string "${key}".`)
  }
  return value.trim()
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} rowPath
 */
function readRequiredPositiveInteger(record, key, rowPath) {
  const value = record[key]
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Row ${rowPath} must define positive integer "${key}".`)
  }
  return value
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} rowPath
 */
function readOptionalPositiveNumber(record, key, rowPath) {
  const value = record[key]
  if (value == null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Row ${rowPath} optional "${key}" must be a positive number.`)
  }
  return value
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} rowPath
 */
function readOptionalRatio(record, key, rowPath) {
  const value = record[key]
  if (value == null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Row ${rowPath} optional "${key}" must be a number from 0 to 1.`)
  }
  return value
}

/**
 * @param {Dict} record
 * @param {string} key
 * @param {string} rowPath
 */
function readOptionalBoolean(record, key, rowPath) {
  const value = record[key]
  if (value == null) return undefined
  if (typeof value !== 'boolean') {
    throw new Error(`Row ${rowPath} optional "${key}" must be a boolean.`)
  }
  return value
}

function usage() {
  return 'Usage: node scripts/capture-canonical-baselines.mjs --row <matrix-row.yml>'
}

/**
 * @param {unknown} error
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    await captureCanonicalBaselines(parseArgs(process.argv.slice(2)))
  } catch (error) {
    console.error(errorMessage(error))
    process.exitCode = error instanceof UsageError ? 2 : 1
  }
}

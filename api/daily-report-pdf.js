// @ts-check
/**
 * VM-side daily-report PDF render.
 *
 * Replaces the localStorage bridge (PR #423/#425 quota-fix path) with a
 * server-rendered PDF. Client POSTs the normalized print payload, this
 * endpoint spawns headless chromium, loads the static
 * `daily-report-print.html`, injects the payload before the renderer
 * runs, captures the PDF, returns it as a binary stream.
 *
 * Why VM-render (user directive 2026-06-10):
 *   - localStorage 5 MB origin-wide quota was the bottleneck. PR #423/#425
 *     escalated namespace recovery + size-guarded the threshold, but the
 *     quota is shared with holdings filter cache / prefs / saved views,
 *     so the print path will keep tripping it under heavy use.
 *   - VM has the canonical cron-confirmed daily reports already (AI
 *     analysis + payloads have always crossed the server boundary), so
 *     rendering the PDF here adds no privacy regression.
 *   - WYSIWYG (client posts the exact panel-computed payload), so the
 *     UI state the user actually clicked on prints — no risk of server
 *     drift vs the panel state.
 *
 * Architecture (per Qwen R0 consensus 2026-06-10):
 *   - Singleton `chromium.launch()` per pm2 process. ~300 MB RAM, ~1.5 s
 *     cold-start; reused across requests so first PDF pays the cost,
 *     subsequent PDFs reuse the browser. Auto-relaunch on disconnect.
 *   - Concurrency cap 2 — VM is small (4 GB RAM); >2 concurrent PDFs
 *     risks OOM. Excess requests queue, not reject.
 *   - 20 s render timeout — single PDF should take 3-8 s; longer is a
 *     stuck navigation / font load and should fail loud.
 *   - Generated PDF buffered then sent in one chunk. 20 MB ceiling on
 *     the resulting blob to bound RAM.
 */
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { requirePortfolioOrLocalDev, PortfolioAccessError } from './_lib/require-portfolio.js'

const __filename = fileURLToPath(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(__filename), '..')

const MAX_CONCURRENT = 2
const RENDER_TIMEOUT_MS = 20_000
const MAX_PDF_BYTES = 20 * 1024 * 1024
const PRINT_PAGE_URL =
  process.env.DAILY_REPORT_PRINT_URL || 'http://127.0.0.1/daily-report-print.html'

let browserInstance = /** @type {import('playwright').Browser | null} */ (null)
let activeRequests = 0
const waitQueue = /** @type {Array<() => void>} */ ([])

async function getBrowser() {
  if (browserInstance && browserInstance.isConnected()) return browserInstance
  if (browserInstance) {
    try {
      await browserInstance.close()
    } catch {
      /* best-effort cleanup of disconnected handle */
    }
  }
  browserInstance = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  })
  return browserInstance
}

/**
 * Run `task` under the global concurrency cap. Excess invocations are
 * queued FIFO; they resolve in admission order, NOT call order.
 *
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
async function withConcurrencyLimit(task) {
  if (activeRequests >= MAX_CONCURRENT) {
    await new Promise((resolve) => waitQueue.push(/** @type {() => void} */ (resolve)))
  }
  activeRequests += 1
  try {
    return await task()
  } finally {
    activeRequests -= 1
    const next = waitQueue.shift()
    if (next) next()
  }
}

/**
 * Normalize the optional C/D cover selection from the client. Invalid
 * values intentionally fall through to the print page's existing default.
 *
 * @param {unknown} value
 * @returns {'c' | 'd' | null}
 */
function normalizeCoverVariant(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return normalized === 'c' || normalized === 'd' ? normalized : null
}

/**
 * @param {Record<string, any>} payload
 * @param {'c' | 'd' | null} [coverVariant]
 * @returns {string}
 */
function buildDailyPrintInitScript(payload, coverVariant = null) {
  const serializedPayload = JSON.stringify(payload).replace(/</g, '\\u003c')
  const normalizedCoverVariant = normalizeCoverVariant(coverVariant)
  const coverScript = normalizedCoverVariant
    ? `window.__DAILY_PRINT_COVER__ = ${JSON.stringify(normalizedCoverVariant)};\n`
    : ''
  return `${coverScript}window.__DAILY_PRINT_PAYLOAD__ = ${serializedPayload};`
}

/**
 * Render one daily-report payload to a PDF buffer.
 *
 * @param {Record<string, any>} payload
 * @param {{ coverVariant?: unknown }} [options]
 * @returns {Promise<Buffer>}
 */
async function renderDailyReportPdf(payload, options = {}) {
  const browser = await getBrowser()
  const context = await browser.newContext()
  const page = await context.newPage()
  try {
    // Inject the payload BEFORE any document scripts run so the
    // existing loader IIFE in daily-report-print.html resolves the
    // payload from `window.__DAILY_PRINT_PAYLOAD__` instead of going
    // through localStorage. addInitScript runs in every frame on every
    // navigation, so the inline assignment is the last thing executed
    // before page parsing begins.
    await page.addInitScript(buildDailyPrintInitScript(payload, options.coverVariant))

    await page.goto(PRINT_PAGE_URL, {
      waitUntil: 'networkidle',
      timeout: RENDER_TIMEOUT_MS,
    })
    // Small extra delay so self-hosted fonts finish loading before
    // page.pdf() snapshots the rendered DOM (the .html page links
    // public/fonts/*.woff2; networkidle covers the requests but Chromium
    // sometimes paints before glyph substitution settles).
    await page.waitForTimeout(600)

    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' },
    })
    if (pdf.length > MAX_PDF_BYTES) {
      throw new Error(`generated PDF exceeds ${MAX_PDF_BYTES} bytes`)
    }
    return pdf
  } finally {
    // Always close page + context to prevent zombie leak — even if pdf()
    // threw mid-render.
    await page.close().catch(() => {})
    await context.close().catch(() => {})
  }
}

async function handleDailyReportPdfRequest(req, res, options = {}) {
  const renderPdf =
    typeof options.renderPdf === 'function' ? options.renderPdf : renderDailyReportPdf
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'POST only' })
    return
  }

  const body = req.body || {}
  const { payload, portfolioId, date } = body
  if (!payload || typeof payload !== 'object') {
    res.status(400).json({ error: 'payload required' })
    return
  }
  const coverVariant = normalizeCoverVariant(body.coverVariant)

  // 2026-06-10 — match the helper other authenticated routes use
  // (`api/analyze.js`, etc): `requirePortfolioOrLocalDev` keeps the
  // strict auth claim check for real browsers but lets localhost /
  // server-to-server calls through. The post-merge dogfood verifier
  // hits the endpoint from localhost; without the localDev bypass it
  // never gets past 401 to actually render a PDF.
  try {
    requirePortfolioOrLocalDev(req, portfolioId, { allowMissing: false })
  } catch (err) {
    if (err instanceof PortfolioAccessError) {
      res.status(err.status).json({ error: err.message, code: err.code })
      return
    }
    throw err
  }

  try {
    const pdf = await withConcurrencyLimit(() => renderPdf(payload, { coverVariant }))
    const filename = `daily-report-${String(date || 'today').replace(/[^\w-]/g, '')}.pdf`
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`)
    res.setHeader('Cache-Control', 'no-store, max-age=0')
    res.setHeader('X-PDF-Source', 'vm-render')
    if (coverVariant) res.setHeader('X-PDF-Cover', coverVariant.toUpperCase())
    res.status(200).end(pdf)
  } catch (err) {
    console.error('[daily-report-pdf] render failed:', err)
    res.status(500).json({
      error: 'PDF generation failed',
      detail: err?.message?.slice?.(0, 200) || 'unknown error',
    })
  }
}

async function handler(req, res) {
  return handleDailyReportPdfRequest(req, res)
}

export default handler

// Internal exports for tests only.
export const __internal = {
  REPO_ROOT,
  MAX_CONCURRENT,
  RENDER_TIMEOUT_MS,
  MAX_PDF_BYTES,
  PRINT_PAGE_URL,
  buildDailyPrintInitScript,
  handleDailyReportPdfRequest,
  normalizeCoverVariant,
  renderDailyReportPdf,
  withConcurrencyLimit,
}

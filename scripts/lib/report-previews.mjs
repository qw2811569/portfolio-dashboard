// @ts-check
import { rm } from 'node:fs/promises'
import { createPreviewRun, previewOutputArgument } from './preview-output.mjs'
import { chromium, webkit } from 'playwright'

const profiles = [
  { name: 'desktop', engine: chromium, viewport: { width: 1440, height: 900 } },
  {
    name: 'mobile',
    engine: webkit,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
]

export async function renderReportPreviews(reports) {
  const configuredUrl = process.env.PORTFOLIO_REPORT_BASE_URL
  if (!configuredUrl) throw new Error('Set PORTFOLIO_REPORT_BASE_URL to the report source URL.')
  const baseUrl = new URL(configuredUrl)
  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new Error('PORTFOLIO_REPORT_BASE_URL must be an http(s) URL without credentials.')
  }
  baseUrl.pathname = `${baseUrl.pathname.replace(/\/$/, '')}/`
  if (baseUrl.search || baseUrl.hash)
    throw new Error('Use a report base URL without a query or fragment.')
  if (reports.some((name) => !['architecture', 'todo'].includes(name)))
    throw new Error('Unknown report name.')

  const run = await createPreviewRun(
    previewOutputArgument(
      process.env.PORTFOLIO_REPORT_PREVIEW_DIR || '.tmp/portfolio-report-previews'
    )
  )
  const stagingDir = run.runDir
  const runDir = stagingDir
  try {
    for (const profile of profiles) {
      const browser = await profile.engine.launch({ headless: true })
      try {
        const context = await browser.newContext({
          viewport: profile.viewport,
          deviceScaleFactor: 1,
          isMobile: profile.isMobile || false,
          hasTouch: profile.hasTouch || false,
          ignoreHTTPSErrors: true,
        })
        for (const name of reports) {
          const page = await context.newPage()
          const sourceErrors = []
          page.on('response', (response) => {
            if (response.status() >= 400)
              sourceErrors.push(`HTTP ${response.status()}: ${response.url()}`)
          })
          page.on('requestfailed', (request) =>
            sourceErrors.push(`${request.failure()?.errorText}: ${request.url()}`)
          )
          page.on('pageerror', (error) => sourceErrors.push(`Page script: ${error.message}`))
          const checkSources = () => {
            if (sourceErrors.length)
              throw new Error(`Report resource failed: ${sourceErrors.join('; ')}`)
          }
          try {
            const url = new URL(`${name}.html`, baseUrl)
            url.searchParams.set('v', `${Date.now()}-${profile.name}`)
            const response = await page.goto(url.href, { waitUntil: 'networkidle', timeout: 30000 })
            if (!response?.ok())
              throw new Error(
                `Report source returned HTTP ${response?.status() ?? 'unknown'}: ${url.href}`
              )
            // Markdown portals can start loading after networkidle; wait for their content.
            if (await page.locator('body[data-md]').count()) {
              await page.waitForFunction(
                () =>
                  document.querySelector('[data-doc]')?.children.length > 0 ||
                  document.querySelector('.load-error'),
                null,
                { timeout: 30000 }
              )
            }
            await page.evaluate(() => document.fonts.ready)
            if (await page.locator('.load-error').count())
              throw new Error(`Report content failed to load: ${url.href}`)
            checkSources()
            const filename = `${name}-${profile.name}.png`
            const bytes = await page.screenshot({ fullPage: false, animations: 'disabled' })
            checkSources()
            await run.write(filename, bytes, {
              report: name,
              profile: profile.name,
              browser: browser.version(),
              width: bytes.readUInt32BE(16),
              height: bytes.readUInt32BE(20),
            })
          } finally {
            await page.close()
          }
        }
        await context.close()
      } finally {
        await browser.close()
      }
    }
    await run.finish()
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true })
    throw error
  }
  console.log(`Viewport previews in ${runDir}; full reports remain at ${baseUrl.href}`)
  return runDir
}

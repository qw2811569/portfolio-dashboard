import { createPreviewRun, previewOutputArgument } from './lib/preview-output.mjs'
import { webkit } from 'playwright'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const run = await createPreviewRun(previewOutputArgument('.tmp/portfolio-mobile-top3'))
const pages = [
  ['dashboard', 'mobile-dashboard-preview.png'],
  ['holdings', 'mobile-holdings-preview.png'],
  ['daily', 'mobile-daily-preview.png'],
  ['log', 'mobile-log-preview.png'],
]

const browser = await webkit.launch()
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 1,
  isMobile: true,
  hasTouch: true,
})

for (const [name, asset] of pages) {
  const page = await context.newPage()
  const url = pathToFileURL(
    path.resolve(root, `docs/portfolio-spec-report/pages/${name}.html`)
  ).href
  await page.goto(url)
  const bytes = await page.screenshot({
    fullPage: false,
  })
  await run.write(asset, bytes)
  await page.close()
}

await browser.close()

await run.finish()

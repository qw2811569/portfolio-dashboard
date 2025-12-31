import { createPreviewRun, previewOutputArgument } from './lib/preview-output.mjs'
import { chromium } from 'playwright'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const htmlPath = path.resolve(root, 'design-mockups/inspiration-2026-04-17/badge-comparison.html')
const run = await createPreviewRun(previewOutputArgument('.tmp/render-badge-comparison'))
const outputName = 'badge-comparison.png'

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({
  viewport: { width: 1440, height: 520 },
  deviceScaleFactor: 1,
  colorScheme: 'light',
})

await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' })
const bytes = await page.screenshot({ fullPage: false })
await run.write(outputName, bytes)
await browser.close()

console.log(run.runDir)

await run.finish()

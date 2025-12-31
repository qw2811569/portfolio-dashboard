// @ts-check
import { expect, test } from '@playwright/test'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

// Local fixture server: Vite with configFile:false/envFile:false; no API bridge or credentials.
const base = 'http://127.0.0.1:31128'
const cap = '系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。'

let server
test.beforeAll(async () => {
  server = await createServer({
    configFile: false,
    envFile: false,
    cacheDir: '.tmp/wave3-1128/vite-cache',
    plugins: [react()],
    optimizeDeps: { entries: ['tests/fixtures/holdingNewsCoverage.html'] },
    server: {
      host: '127.0.0.1',
      port: 31128,
      strictPort: true,
      watch: { ignored: ['**/.playwright-artifacts/**', '**/.tmp/**'] },
    },
  })
  await server.listen()
})
test.afterAll(async () => {
  await server?.close()
})

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1280, height: 900 },
]) {
  test(`historical news coverage through the real holding drawer at ${viewport.width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport)
    await page.clock.install({ time: new Date('2026-10-12T12:00:00+08:00') })
    const errors = []
    let requests = 0
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== base) return route.abort()
      if (/^\/api\/[a-z-]+$/.test(url.pathname)) {
        if (url.pathname === '/api/news-feed') requests++
        const data =
          url.pathname === '/api/news-feed'
            ? {
                items: [],
                qualityPolicyMode: 'off',
                coverage: { byStock: { 2330: { emptyReason: 'cap-truncated' } } },
                collectedAt: '2026-10-12T08:00:00Z',
              }
            : { prices: {}, items: [], events: [] }
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
      }
      return route.continue()
    })
    await page.goto(`${base}/tests/fixtures/holdingNewsCoverage.html`)
    await page.getByTestId('holdings-glance-spectrum-bar-2330').click()
    const pane = page.getByTestId(
      viewport.width === 375 ? 'holding-detail-pane-mobile' : 'holding-detail-pane-desktop'
    )
    const card = pane.getByTestId('industry-news-card')
    await expect(pane).toBeVisible()
    await expect(card).toHaveAttribute('data-state', 'empty')
    await expect(card).toContainText(cap)
    await card.scrollIntoViewIfNeeded()
    await expect(card).toBeVisible()
    const geometry = await card.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return {
        left: rect.left,
        right: rect.right,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        viewport: window.innerWidth,
      }
    })
    expect(geometry.left).toBeGreaterThanOrEqual(0)
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport)
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth)
    expect(requests).toBe(1)
    expect(errors).toEqual([])
    await page.screenshot(
      guardScreenshotOptions({ path: testInfo.outputPath(`holding-news-${viewport.width}.png`) })
    )
  })
}

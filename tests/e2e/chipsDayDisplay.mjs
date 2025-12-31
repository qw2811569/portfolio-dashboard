// #1385 LOCK 5.2 painted-extent witness, real App → hook → fixed API JSON.
import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  saveLocatorScreenshot,
} from './support/qaHelpers.mjs'
import { dayPayload, dayRow, PRIOR } from '../fixtures/chipsDayDisplay.mjs'
const holdings = [
  { code: '2330', name: '台積電', qty: 1, kind: 'stock' },
  { code: '2454', name: '聯發科', qty: 1, kind: 'stock' },
  { code: '2308', name: '台達電', qty: 1, kind: 'stock' },
]
for (const width of [375, 1280]) {
  for (const scene of ['row-date', 'footnote', 'unresolved', 'all-current']) {
    test(`#1385 ${scene} at ${width}`, async ({ page, context }, testInfo) => {
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(PORTFOLIO_BASE_URL))
        throw new Error('loopback required')
      const external = [],
        errors = []
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url())
        if (url.hostname !== '127.0.0.1') {
          external.push(url.origin)
          return route.abort()
        }
        if (url.pathname.startsWith('/api/') && route.request().resourceType() !== 'script')
          return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
        return route.continue()
      })
      await page.setViewportSize({ width, height: 900 })
      const visibleHoldings = scene === 'unresolved' ? holdings : holdings.slice(0, 2)
      await stubOwnerCloudBootstrap(page, { holdings: visibleHoldings })
      await page.addInitScript((holdings) => {
        localStorage.clear()
        sessionStorage.clear()
        const seed = {
          'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
          'pf-active-portfolio-v1': 'me',
          'pf-view-mode-v1': 'portfolio',
          'pf-schema-version': 3,
          'pf-me-holdings-v2': holdings,
          'pf-me-log-v2': [],
          'pf-me-targets-v1': {},
          'pf-me-watchlist-v1': [],
        }
        for (const [key, value] of Object.entries(seed))
          localStorage.setItem(key, JSON.stringify(value))
      }, visibleHoldings)
      const payload = dayPayload({
        unresolved: scene === 'unresolved',
        older: scene !== 'all-current',
        awaiting: scene !== 'all-current',
      })
      if (scene === 'row-date') payload.holdings[1] = dayRow('2454', PRIOR, false)
      await page.route('**/api/chips-overview', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(payload),
        })
      )
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
      await page.getByRole('button', { name: '籌碼', exact: true }).click()
      const section = page.getByTestId('chips-holdings-section')
      await expect(section).toBeVisible()
      await expect(page.getByTestId('chip-holding-row-2454')).toContainText('聯發科')
      await page.evaluate(async () => {
        await document.fonts.ready
      })
      const markers = page.getByTestId('chip-holding-day-lag')
      await expect(markers).toHaveCount(scene === 'all-current' ? 0 : 1)
      if (scene !== 'all-current') {
        await expect(markers).toBeVisible()
        await expect(markers).toHaveText('停在 9/17')
        await expect(page.getByTestId('chips-holdings-footnote')).toContainText(
          '1 檔法人／融資停在較早交易日，已逐列標示。'
        )
      } else
        await expect(page.getByTestId('chips-holdings-footnote')).not.toContainText(
          '停在較早交易日'
        )
      if (scene === 'unresolved')
        await expect(page.getByTestId('chip-holding-row-2308')).toContainText('資料未齊')
      const geometry = await page.evaluate(() => {
        const edges = (el) =>
          [...el.children].map((c) => {
            const r = c.getBoundingClientRect()
            return [r.left, r.right]
          })
        return {
          header: edges(document.querySelector('[data-testid="chips-holdings-header"]')),
          rows: [...document.querySelectorAll('[data-testid^="chip-holding-row-"]')].map(edges),
          markers: [...document.querySelectorAll('[data-testid="chip-holding-day-lag"]')].map(
            (el) => {
              const cell = el.parentElement.getBoundingClientRect(),
                box = el.getBoundingClientRect()
              const range = document.createRange()
              range.selectNodeContents(el)
              const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
              return {
                width: box.width,
                height: box.height,
                parts: rects.length,
                insideLeft: Math.min(...rects.map((r) => r.left)) - cell.left,
                insideRight: cell.right - Math.max(...rects.map((r) => r.right)),
                insideTop: Math.min(...rects.map((r) => r.top)) - cell.top,
                insideBottom: cell.bottom - Math.max(...rects.map((r) => r.bottom)),
                size: getComputedStyle(el).fontSize,
                wrap: getComputedStyle(el).whiteSpace,
              }
            }
          ),
          pageWidth: document.documentElement.scrollWidth,
        }
      })
      for (const marker of geometry.markers) {
        expect(marker.width).toBeGreaterThan(0)
        expect(marker.height).toBeGreaterThan(0)
        expect(marker.parts).toBeGreaterThan(0)
        for (const key of ['insideLeft', 'insideRight', 'insideTop', 'insideBottom'])
          expect(marker[key]).toBeGreaterThanOrEqual(-0.5)
        expect(marker.size).toBe('10px')
        expect(marker.wrap).toBe('nowrap')
      }
      for (const row of geometry.rows)
        row.forEach(([l, r], i) => {
          expect(Math.abs(l - geometry.header[i][0])).toBeLessThan(0.5)
          expect(Math.abs(r - geometry.header[i][1])).toBeLessThan(0.5)
        })
      expect(geometry.pageWidth).toBeLessThanOrEqual(width)
      expect(errors).toEqual([])
      geometry.blockedExternalOrigins = external
      mkdirSync('.tmp/wo-1385/evidence', { recursive: true })
      writeFileSync(
        `.tmp/wo-1385/evidence/geometry-${scene}-${width}.json`,
        JSON.stringify(geometry, null, 2)
      )
      await saveLocatorScreenshot(section, testInfo, `chips-1385-${scene}-${width}.png`)
    })
  }
}

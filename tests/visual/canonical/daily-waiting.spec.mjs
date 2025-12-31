// @ts-check
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import {
  loadRow,
  resolveCaptureTargets,
  surfaceIdToSlug,
} from '../../../scripts/capture-canonical-baselines.mjs'
import { seedCanonicalState } from './_fixtures/seed.mjs'
import { guardScreenshotOptions } from '../../e2e/support/evidenceOutput.mjs'

const CANONICAL_ROW = process.env.CANONICAL_ROW || 'docs/charters/sample-row-daily-waiting.yml'
const BASE_URL = process.env.VISUAL_BASE_URL
const HEAD_URL = process.env.CANONICAL_BASE_URL

/** @param {string | undefined} value */
function localUrl(value) {
  if (!value) throw new Error('Both VISUAL_BASE_URL and CANONICAL_BASE_URL are required')
  const url = new URL(value)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname))
    throw new Error('Visual regression only serves local builds')
  return url
}

test('daily-waiting production head matches the pinned PR base', async ({ browser }, testInfo) => {
  const base = localUrl(BASE_URL)
  const head = localUrl(HEAD_URL)
  expect(base.origin, 'base and head must be independent builds').not.toBe(head.origin)
  const rowPath = resolve(CANONICAL_ROW)
  const row = await loadRow(rowPath)
  expect(row.visualGate.blocking, 'required visual rows cannot be informational').toBe(true)
  expect(row.visualGate.threshold, 'pixel regressions must not be hidden by a ratio budget').toBe(0)
  expect(surfaceIdToSlug(row.surfaceId)).toBe('daily-waiting')
  const browserName = testInfo.project.name.includes('webkit') ? 'webkit' : 'chromium'
  const targets = resolveCaptureTargets(row).filter((target) => target.browser === browserName)
  expect(targets, 'exactly one required viewport per browser').toHaveLength(1)

  for (const target of targets) {
    await test.step(`${target.browser}/${target.label}`, async () => {
      const contexts = []
      const pages = []
      try {
        for (const origin of [base, head]) {
          const context = await browser.newContext({
            viewport: { width: target.width, height: target.height },
            deviceScaleFactor: target.deviceScaleFactor ?? 1,
            isMobile: target.isMobile ?? target.width <= 480,
            hasTouch: target.hasTouch ?? target.width <= 480,
            locale: 'zh-TW',
            timezoneId: 'Asia/Taipei',
            reducedMotion: 'reduce',
            serviceWorkers: 'block',
          })
          contexts.push(context)
          const page = await context.newPage()
          pages.push(page)
          await seedCanonicalState(page, row.captureState)
          const url = new URL('/portfolio/me/daily', origin)
          url.searchParams.set('dailyDemoState', 'waiting')
          url.searchParams.set('dailyDemoToggle', '1')
          await page.goto(url.toString(), { waitUntil: 'networkidle', timeout: 60_000 })
          await page.evaluate(() => document.fonts.ready)
          await expect(page.getByTestId('daily-waiting-state')).toBeVisible()
          await expect(page.getByTestId('daily-waiting-state')).toHaveCSS('opacity', '1')
        }
        const screenshotName = `daily-waiting--${target.browser}--${target.label}.png`
        const reference = testInfo.snapshotPath(screenshotName)
        await mkdir(dirname(reference), { recursive: true })
        // Both pages use THIS head's fixture. Only the independent base build writes the reference.
        const first = await pages[0].screenshot(
          guardScreenshotOptions({
            path: reference,
            scale: 'device',
            animations: 'disabled',
            caret: 'hide',
          })
        )
        const second = await pages[0].screenshot({
          scale: 'device',
          animations: 'disabled',
          caret: 'hide',
        })
        expect(second.equals(first), 'nondeterministic PR-base capture').toBe(true)
        await expect(pages[1]).toHaveScreenshot(screenshotName, {
          maxDiffPixels: 0,
          scale: 'device',
          animations: 'disabled',
          caret: 'hide',
        })
        await testInfo.attach('pr-base-reference', { path: reference, contentType: 'image/png' })
        console.log(`VISUAL_COMPARED ${target.browser}/${target.label}: base -> head`)
      } finally {
        for (const context of contexts) await context.close()
      }
    })
  }
})

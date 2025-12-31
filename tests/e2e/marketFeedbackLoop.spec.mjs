import { test, expect } from '@playwright/test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import seed from './fixtures/marketFeedbackSeed.mjs'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:4427'
if (new URL(base).hostname !== '127.0.0.1')
  throw new Error('Market feedback witness requires loopback')
const dir = process.env.MARKET_FEEDBACK_RECEIPT_DIR || '.tmp/p1-header-status-e2e/browser'
mkdirSync(dir, { recursive: true })
test.use({ trace: 'off', video: 'off' })
const UNLISTED = '9990'

async function boot(browser, width, { blocked = false, success = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 900 },
    serviceWorkers: 'block',
  })
  await context.addInitScript((values) => {
    for (const [key, value] of Object.entries(values))
      localStorage.setItem(key, JSON.stringify(value))
  }, seed)
  const page = await context.newPage()
  await page.clock.install({ time: new Date('2026-10-14T15:30:00+08:00') })
  const requests = [],
    errors = [],
    rejectedExternal = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    const u = new URL(req.url())
    if (/^\/api\/(twse|close-price)$/.test(u.pathname))
      requests.push({ ms: performance.now(), path: u.pathname, query: u.search })
  })
  let release,
    waiting = blocked
  const hold = new Promise((resolve) => {
    release = resolve
  })
  await context.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url())
    if (u.origin !== base) {
      rejectedExternal.push(u.origin + u.pathname)
      await route.abort()
      return
    }
    if (
      !u.pathname.startsWith('/api/') ||
      req.resourceType() === 'script' ||
      u.pathname.endsWith('.js')
    ) {
      await route.continue()
      return
    }
    let body = { ok: true, snapshots: [], msgArray: [], trackedStocks: [] }
    if (u.searchParams.get('action') === 'events') body = { events: seed['pf-me-news-events-v1'] }
    if (u.pathname === '/api/brain') {
      const action = req.postDataJSON()?.action
      body =
        action === 'load-holdings'
          ? { holdings: seed['pf-me-holdings-v2'], version: 'overlay-v1' }
          : action === 'load-events'
            ? { events: seed['pf-me-news-events-v1'] }
            : { holdings: [], events: [], history: [], brain: null }
    }
    if (u.pathname === '/api/twse') {
      if (waiting) await hold
      if (success) {
        // MIS lists only tse_/otc_ codes it knows; the seed's 興櫃 9990 never gets a row.
        const codes = [
          ...new Set(
            (u.searchParams.get('ex_ch') || '')
              .split('|')
              .map((x) => x.match(/_([A-Z0-9]+)\.tw/)?.[1])
              .filter(Boolean)
          ),
        ].filter((c) => c !== UNLISTED)
        body = {
          serverToday: '2026-10-14',
          msgArray: codes.map((c) => ({ c, d: '20261014', t: '13:31:00', z: '950', y: '940' })),
        }
      }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  })
  await page.goto(base + '/portfolio/me/holdings', {
    waitUntil: 'domcontentloaded',
    timeout: 90000,
  })
  await page.getByTestId('header-root').waitFor({ state: 'visible', timeout: 90000 })
  await page.evaluate(async (holdings) => {
    const { useHoldingsStore } = await import('/src/stores/holdingsStore.js')
    useHoldingsStore.setState({ holdings })
  }, seed['pf-me-holdings-v2'])
  await page.getByRole('tab', { name: '清單', exact: true }).click({ timeout: 90000 })
  await page
    .locator('[data-testid^="holding-row-"]')
    .first()
    .waitFor({ state: 'visible', timeout: 90000 })
  if (width === 375) await page.getByTestId('header-mobile-overflow-toggle').click()
  const manual =
    width === 375
      ? page
          .getByTestId('header-mobile-actions-drawer')
          .getByRole('button', { name: '同步收盤價', exact: true })
      : page.getByTestId('holdings-refresh-prices')
  await expect(manual).toBeVisible()
  return {
    context,
    page,
    requests,
    errors,
    rejectedExternal,
    manual,
    release: () => {
      waiting = false
      release()
    },
  }
}

test('375/1280: weekday failed-price event path remains within the frozen 300-second request ceiling', async ({
  browser,
}, info) => {
  test.setTimeout(430000)
  await Promise.all(
    [375, 1280].map(async (width) => {
      const run = await boot(browser, width)
      try {
        await run.manual.click()
        await expect(run.manual).toBeEnabled({ timeout: 90000 })
        await run.page.screenshot(
          guardScreenshotOptions({ path: info.outputPath(`market-failed-${width}.png`) })
        )
        const start = performance.now()
        for (let minute = 1; minute <= 5; minute++) {
          while (performance.now() - start < minute * 60000) {
            const wait = minute * 60000 - (performance.now() - start)
            await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.ceil(wait))))
          }
          const interval = run.requests.filter(
            (r) => r.ms >= start + (minute - 1) * 60000 && r.ms < start + minute * 60000
          )
          console.log('MARKET_MINUTE', width, minute, interval.length)
        }
        const elapsedMs = performance.now() - start
        const windowRequests = run.requests.filter((r) => r.ms >= start && r.ms < start + 300000)
        const twse = windowRequests.filter((r) => r.path === '/api/twse').length
        const close = windowRequests.filter((r) => r.path === '/api/close-price').length
        const storage = await run.page.evaluate(() =>
          Object.fromEntries(
            [
              'pf-market-price-cache-v1',
              'pf-market-price-sync-v1',
              'pf-me-news-events-v1',
              'pf-market-auto-attempts-v1',
            ].map((key) => [key, JSON.parse(localStorage.getItem(key))])
          )
        )
        writeFileSync(
          `${dir}/five-minute-${width}.json`,
          JSON.stringify(
            {
              syntheticDate: '2026-10-14(Wed) 15:30 Asia/Taipei',
              width,
              elapsedMs,
              ceiling: { twse: 6, close: 3, total: 9 },
              twse,
              close,
              start,
              requests: run.requests,
              windowRequests,
              storage,
              errors: run.errors,
              rejectedExternal: run.rejectedExternal,
            },
            null,
            2
          )
        )
        expect(elapsedMs).toBeGreaterThanOrEqual(300000)
        expect(twse).toBeLessThanOrEqual(6)
        expect(close).toBeLessThanOrEqual(3)
        expect(windowRequests.length).toBeLessThanOrEqual(9)
        expect(storage['pf-market-price-sync-v1'].marketDate).toBe(null)
        expect(storage['pf-me-news-events-v1'].some((event) => event.status === 'pending')).toBe(
          true
        )
        expect(run.errors).toEqual([])
      } finally {
        await run.context.close()
      }
    })
  )
})

test('375/1280: manual click during silent in-flight exposes its own success and failure', async ({
  browser,
}, info) => {
  test.setTimeout(180000)
  for (const width of [375, 1280])
    for (const success of [false, true]) {
      const run = await boot(browser, width, { blocked: true, success })
      try {
        await expect
          .poll(() => run.requests.filter((r) => r.path === '/api/twse').length)
          .toBeGreaterThan(0)
        await run.manual.click()
        await expect(
          width === 375
            ? run.page
                .getByTestId('header-mobile-actions-drawer')
                .getByRole('button', { name: '同步中...', exact: true })
            : run.manual
        ).toBeDisabled()
        const before = run.requests.length
        run.release()
        await expect(run.manual).toBeEnabled({ timeout: 90000 })
        await expect(run.page.getByTestId('header-saved-status')).toHaveText(
          success ? '⚠️ 收盤價部分同步（15/16 檔）' : '⚠️ 收盤價同步失敗'
        )
        const message = await run.page.getByTestId('header-saved-status').textContent()
        await run.page.screenshot(
          guardScreenshotOptions({ path: info.outputPath(`manual-joined-${width}-${success}.png`) })
        )
        writeFileSync(
          `${dir}/manual-${width}-${success}.json`,
          JSON.stringify(
            {
              width,
              success,
              before,
              requests: run.requests,
              message,
              errors: run.errors,
              rejectedExternal: run.rejectedExternal,
            },
            null,
            2
          )
        )
        expect(run.errors).toEqual([])
      } finally {
        run.release()
        await run.context.close()
      }
    }
})

test('375/1280: shipped policy successful sync makes zero price requests for the next 300 seconds', async ({
  browser,
}, info) => {
  test.setTimeout(430000)
  await Promise.all(
    [375, 1280].map(async (width) => {
      const run = await boot(browser, width, { blocked: true, success: true })
      try {
        // Hold the initial successful response until the real page has hydrated.
        // Join it manually, then release; no second-sync confirmation is opened.
        await expect
          .poll(() => run.requests.filter((r) => r.path === '/api/twse').length)
          .toBeGreaterThan(0)
        await run.manual.click()
        run.release()
        await expect(run.manual).toBeEnabled({ timeout: 90000 })
        await expect
          .poll(() =>
            run.page.evaluate(
              () => JSON.parse(localStorage.getItem('pf-market-price-sync-v1'))?.status
            )
          )
          .toBe('success')
        await run.page.screenshot(
          guardScreenshotOptions({ path: info.outputPath(`market-success-${width}.png`) })
        )
        const start = performance.now()
        for (let minute = 1; minute <= 5; minute++) {
          const remaining = minute * 60000 - (performance.now() - start)
          if (remaining > 0)
            await new Promise((resolve) => setTimeout(resolve, Math.ceil(remaining)))
          console.log(
            'MARKET_SUCCESS_MINUTE',
            width,
            minute,
            run.requests.filter((r) => r.ms >= start).length
          )
        }
        const elapsedMs = performance.now() - start
        const windowRequests = run.requests.filter((r) => r.ms >= start && r.ms < start + 300000)
        const storage = await run.page.evaluate(() =>
          Object.fromEntries(
            ['pf-market-price-cache-v1', 'pf-market-price-sync-v1', 'pf-me-news-events-v1'].map(
              (key) => [key, JSON.parse(localStorage.getItem(key))]
            )
          )
        )
        writeFileSync(
          `${dir}/success-five-minute-${width}.json`,
          JSON.stringify(
            {
              syntheticDate: '2026-10-14(Wed) 15:30 Asia/Taipei',
              clock: 'install (time advances)',
              width,
              elapsedMs,
              ceiling: { twse: 0, close: 0, total: 0 },
              start,
              requests: run.requests,
              windowRequests,
              storage,
              errors: run.errors,
              rejectedExternal: run.rejectedExternal,
            },
            null,
            2
          )
        )
        expect(elapsedMs).toBeGreaterThanOrEqual(300000)
        expect(windowRequests).toEqual([])
        expect(storage['pf-market-price-sync-v1']).toMatchObject({
          marketDate: '20261014',
          status: 'success',
          unquotedCodes: [UNLISTED],
        })
        expect(storage['pf-me-news-events-v1'].some((event) => event.status === 'tracking')).toBe(
          true
        )
        expect(run.errors).toEqual([])
      } finally {
        await run.context.close()
      }
    })
  )
})

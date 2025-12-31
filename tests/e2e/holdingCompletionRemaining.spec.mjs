// @ts-check
// #1635: real local App/storage/FinMind client path. All numbers/API responses below are SYNTHETIC,
// not market or live FinMind evidence; no component props or domain helpers are mocked.
import { test, expect } from '@playwright/test'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import { officialFixture, mis } from '../fixtures/price-envelope.js'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:31635'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('#1635 requires 127.0.0.1')
test.use({ trace: 'off', video: 'off' })

async function boot(browser, width, scenario, pid = 'me') {
  const context = await browser.newContext({
    viewport: { width, height: width === 375 ? 812 : 900 },
    serviceWorkers: 'block',
  })
  const requests = [],
    pending = new Set(),
    errors = []
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base) return route.abort()
    if (route.request().resourceType() === 'script' || !url.pathname.startsWith('/api/'))
      return route.continue()
    requests.push({ path: url.pathname, dataset: url.searchParams.get('dataset'), synthetic: true })
    let json = { ok: true }
    if (url.pathname === '/api/analyst-reports') json = { items: [], newCount: 0 }
    else if (url.pathname === '/api/twse')
      json = { msgArray: [mis('2330')], serverToday: '2026-10-19' }
    else if (url.pathname === '/api/close-price')
      json = officialFixture({ 2330: 100 }, '2026-10-16')
    else if (url.pathname === '/api/finmind') {
      const dataset = url.searchParams.get('dataset')
      json =
        scenario === 'B01' && dataset === 'revenue'
          ? { data: 'SYNTHETIC malformed revenue fixture' }
          : { data: [], source: 'synthetic-test', freshness: 'live' }
    } else if (url.pathname === '/api/brain') {
      const action = route.request().postDataJSON()?.action
      json =
        action === 'load-holdings'
          ? { holdings: [], version: 'synthetic-v1' }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, ok: true, version: 'synthetic-v1' }
    } else if (url.pathname.includes('research') || url.pathname.includes('target'))
      json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    return route.fulfill({ json })
  })
  await context.addInitScript(
    ({ fields, scenario, pid }) => {
      localStorage.clear()
      const set = (key, value) => localStorage.setItem(key, JSON.stringify(value))
      set('pf-portfolios-v1', [
        { id: 'me', name: '我', isOwner: true },
        { id: '9990', name: '示範乙' },
      ])
      set('pf-active-portfolio-v1', pid)
      set('pf-view-mode-v1', 'portfolio')
      for (const id of ['me', '9990']) {
        for (const field of fields) set(`pf-${id}-${field.suffix}`, field.value)
        const position = {
          code: '2330',
          name: '合成測試股（非真實持倉）',
          type: '股票',
          qty: 1,
          cost: 100,
          price: 100,
        }
        set(
          `pf-${id}-holdings-v2`,
          scenario === 'B03' ? [position, { ...position, targetPrice: 150 }] : [position]
        )
        if (scenario === 'B01') set(`pf-${id}-fundamentals-v1`, { 2330: { code: '2330', eps: 0 } })
        if (scenario === 'B02')
          set(`pf-${id}-holding-dossiers-v1`, [
            { code: '2330', name: '合成測試股（非真實持倉）', targetMeanPrice: 150 },
          ])
      }
      set('pf-schema-version', '3')
      set('pf-onboarding-completed-v1', '2026-10-19T14:00:00+08:00')
    },
    {
      fields: PORTFOLIO_STORAGE_FIELDS.map((f) => ({ suffix: f.suffix, value: f.emptyFallback() })),
      scenario,
      pid,
    }
  )
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (['fetch', 'xhr'].includes(r.resourceType())) pending.add(r)
  })
  page.on('requestfinished', (r) => pending.delete(r))
  page.on('requestfailed', (r) => pending.delete(r))
  await page.clock.setFixedTime(new Date('2026-10-19T14:00:00+08:00'))
  await page.goto(`${base}/portfolio/${pid}/holdings`)
  const section = page.getByTestId('holdings-completion-details')
  await page.getByTestId('header-root').waitFor({ state: 'visible', timeout: 30000 })
  await expect(section).toBeVisible()
  // Settle requests AND the completion read before interpreting the screen.
  await page.waitForLoadState('networkidle')
  await expect.poll(() => pending.size).toBe(0)
  await expect(section.getByTestId('holdings-completion-aggregate')).toContainText(
    '狀態待確認 0 檔'
  )
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  return { context, page, section, requests, errors }
}

for (const width of [375, 1280])
  for (const scenario of ['B01', 'B02', 'B03']) {
    test(`#1635 ${scenario} local real-page synthetic witness ${width}px`, async ({
      browser,
    }, info) => {
      const { context, page, section, requests, errors } = await boot(browser, width, scenario)
      try {
        await section.getByTestId('holdings-completion-toggle').click()
        const row = section.getByTestId('holding-completion-row')
        await expect(row).toHaveCount(1)
        if (scenario === 'B01') {
          await expect(
            row.locator('[data-dataset="revenue"] [data-testid="finmind-degraded-message"]')
          ).toHaveText('FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。')
          await expect(row).toContainText('EPS 0')
          await expect(section.getByTestId('holdings-completion-aggregate')).toContainText(
            '財報缺 0 檔'
          )
        } else {
          await expect(row.locator('[data-dataset="target"]')).toHaveAttribute(
            'data-state',
            'reference-only'
          )
          await expect(row).toContainText('登錄目標（來源未確認） 150')
          await expect(row).toContainText(
            '在手動目標價欄修改數值即設為個人目標；要保留原數字，可先調整再改回。'
          )
          await expect(section.getByTestId('holdings-completion-aggregate')).toHaveText(
            '待補齊 1 檔目標價缺 0 檔財報缺 1 檔狀態待確認 0 檔'
          )
        }
        if (scenario === 'B03') {
          const canonical = await page.evaluate(() =>
            JSON.parse(localStorage.getItem('pf-me-holdings-v2'))
          )
          expect(canonical).toHaveLength(2)
          expect(canonical[0].targetPrice ?? null).toBeNull()
          expect(canonical[1].targetPrice).toBe(150)
          const overflow = page.getByTestId('header-mobile-overflow-toggle')
          if (await overflow.isVisible()) await overflow.click()
          await page.getByTestId('header-notice-toggle').click()
          await expect(page.getByTestId('header-notice-drawer')).toBeVisible()
          await expect(
            page
              .getByTestId('header-notice-drawer')
              .getByRole('button', { name: '重新整理目標價', exact: true })
          ).toHaveCount(0)
          await page.getByTestId('header-completion-details-action').click()
        }
        await section.scrollIntoViewIfNeeded()
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        ).toBe(true)
        await page.screenshot(
          guardScreenshotOptions({
            path: info.outputPath(`${scenario}-${width}.png`),
            fullPage: true,
          })
        )
        const trigger = row.getByTestId('holding-completion-open-detail')
        await trigger.click()
        await expect(page.getByTestId('holding-detail-pane-overlay')).toBeVisible()
        await page.waitForLoadState('networkidle')
        await page.screenshot(
          guardScreenshotOptions({
            path: info.outputPath(`${scenario}-drawer-${width}.png`),
            fullPage: true,
          })
        )
        await page.keyboard.press('Escape')
        await expect(trigger).toBeFocused()
        expect(errors).toEqual([])
        await info.attach('synthetic-request-receipt', {
          body: JSON.stringify({ fixture: 'SYNTHETIC_NOT_LIVE_FINMIND', requests, errors }),
          contentType: 'application/json',
        })
      } finally {
        await context.close()
      }
    })
  }

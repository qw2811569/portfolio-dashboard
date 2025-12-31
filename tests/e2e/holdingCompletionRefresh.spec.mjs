// @ts-check
// Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md §11.5.
// Positive real-runtime witness: a confirmed target gap exposes the existing refresh handler.
import { test, expect } from '@playwright/test'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import { officialFixture, mis } from '../fixtures/price-envelope.js'
const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('#881 requires 127.0.0.1')
test.use({ trace: 'off', video: 'off' })

const completionCodes = ['1101', '1216', '1301', '2002', '2308', '2317', '2330', '2454']

async function bootCompletion(
  browser,
  viewport,
  { insider = false, financialOnly = false, startTab = 'holdings' } = {}
) {
  const errors = []
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' })
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base) return route.abort()
    if (route.request().resourceType() === 'script' || !url.pathname.startsWith('/api/'))
      return route.continue()
    let json = { ok: true }
    if (url.pathname === '/api/analyst-reports') json = { items: [], newCount: 0 }
    else if (url.pathname === '/api/twse')
      json = { msgArray: completionCodes.map((c) => mis(c)), serverToday: '2026-10-19' }
    else if (url.pathname === '/api/close-price')
      json = officialFixture(Object.fromEntries(completionCodes.map((c) => [c, 100])), '2026-10-16')
    else if (url.pathname === '/api/brain') {
      const action = route.request().postDataJSON()?.action
      json =
        action === 'load-holdings'
          ? { holdings: [], version: 'fixture-v1' }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, ok: true, version: 'fixture-v1' }
    } else if (url.pathname.includes('research') || url.pathname.includes('target'))
      json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    return route.fulfill({ json })
  })
  await context.addInitScript(
    ({ fields, completionCodes, insider, financialOnly }) => {
      localStorage.clear()
      const set = (key, value) => localStorage.setItem(key, JSON.stringify(value))
      set('pf-portfolios-v1', [
        { id: 'me', name: '我', isOwner: true },
        { id: '9990', name: '示範乙' },
      ])
      set('pf-active-portfolio-v1', insider ? '9990' : 'me')
      set('pf-view-mode-v1', 'portfolio')
      for (const pid of ['me', '9990']) {
        for (const field of fields) set(`pf-${pid}-${field.suffix}`, field.value)
        set(
          `pf-${pid}-holdings-v2`,
          completionCodes.map((code) => ({
            code,
            name: `測試長名稱股份有限公司${code}`,
            qty: 1,
            cost: 90,
            price: 100,
            type: '股票',
          }))
        )
        if (financialOnly)
          set(
            `pf-${pid}-targets-v1`,
            Object.fromEntries(completionCodes.map((c) => [c, { reports: [{ targetPrice: 120 }] }]))
          )
      }
      set('pf-schema-version', '3')
      set('pf-onboarding-completed-v1', '2026-10-19T14:00:00Z')
    },
    {
      fields: PORTFOLIO_STORAGE_FIELDS.map((f) => ({ suffix: f.suffix, value: f.emptyFallback() })),
      completionCodes,
      insider,
      financialOnly,
    }
  )
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    errors.push(error.message)
  })
  await page.clock.setFixedTime(new Date('2026-10-19T14:00:00+08:00'))
  await page.goto(`${base}/portfolio/${insider ? '9990' : 'me'}/${startTab}`)
  await page.getByTestId('header-root').waitFor({ state: 'visible', timeout: 30000 })
  return { page, context, errors }
}

async function openCompletionNotice(page) {
  const overflow = page.getByTestId('header-mobile-overflow-toggle')
  if (
    (await overflow.isVisible()) &&
    !(await page.getByTestId('header-mobile-actions-drawer').isVisible())
  )
    await overflow.click()
  await page.getByTestId('header-notice-toggle').click()
  await expect(page.getByTestId('header-notice-drawer')).toBeVisible()
}

for (const width of [375, 1280]) {
  test(`#881 target gaps expose a working runtime refresh action at ${width}px`, async ({
    browser,
  }) => {
    const { page, context, errors } = await bootCompletion(browser, { width, height: 900 })
    try {
      await expect(page.getByTestId('holdings-completion-aggregate')).toContainText('目標價缺 8 檔')
      await openCompletionNotice(page)
      const refresh = page
        .getByTestId('header-notice-drawer')
        .getByRole('button', { name: '重新整理目標價', exact: true })
      await expect(refresh).toBeVisible()
      const request = page.waitForRequest(
        (request) =>
          new URL(request.url()).pathname === '/api/analyst-reports' && request.method() === 'POST'
      )
      await refresh.click()
      const body = (await request).postDataJSON()
      expect(body.portfolioId).toBe('me')
      expect(completionCodes).toContain(body.code)
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  })
}

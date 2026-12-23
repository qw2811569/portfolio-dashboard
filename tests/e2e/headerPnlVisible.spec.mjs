// @ts-check
import { test, expect } from '@playwright/test'
import { PORTFOLIO_STORAGE_FIELDS } from '../../src/constants.js'
import {
  encryptLocalStorageValue,
  getEncryptedPortfolioFieldKey,
} from '../../src/lib/localStorageCrypto.js'
import { officialFixture, mis } from '../fixtures/price-envelope.js'
import { guardScreenshotOptions } from './support/evidenceOutput.mjs'

const base = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002'
if (new URL(base).hostname !== '127.0.0.1') throw new Error('D8 requires 127.0.0.1')
test.use({ trace: 'off', video: 'off' })

// Synthetic approved QS evidence exercises the real App producer/consumer path;
// this fixture does not enable the disabled production certification policy.
async function boot(
  browser,
  viewport,
  {
    huge = false,
    unverified = false,
    delayed = false,
    asOf = '2026-10-07',
    conflict = false,
    capture = false,
    twseRows = null,
    closePricePayload = null,
    holdings = null,
    fixedTime = '2026-10-07T14:00:00+08:00',
  } = {}
) {
  let release
  const gate = delayed
    ? new Promise((resolve) => {
        release = resolve
      })
    : Promise.resolve()
  const control = { readStarted: false, failed: false, unverified, release: () => release?.() }
  const defaultHoldings = [
    { code: '2308', name: '台達電', qty: huge ? 1e12 : 1, cost: 100, price: 999 },
  ]
  const activeHoldings = holdings || defaultHoldings
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    hasTouch: viewport.width === 844,
    serviceWorkers: 'block',
  })
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== base) return route.abort()
    if (route.request().resourceType() === 'script' || !url.pathname.startsWith('/api/'))
      return route.continue()
    let json = { ok: true }
    if (url.pathname === '/api/twse') {
      control.readStarted = true
      await gate
      json = {
        msgArray: control.failed ? [] : twseRows !== null ? twseRows : [mis('2308')],
        serverToday: '2026-10-07',
      }
    } else if (url.pathname === '/api/close-price')
      json = control.failed
        ? { status: 'unavailable' }
        : closePricePayload !== null
          ? closePricePayload
          : control.unverified
            ? { status: 'resolved', asOf: '2026-10-07', prices: { 2308: { close: 110 } } }
            : officialFixture({ 2308: 110 }, asOf)
    else if (url.pathname === '/api/brain') {
      const action = route.request().postDataJSON()?.action
      json =
        action === 'load-holdings'
          ? {
              holdings: conflict ? [] : activeHoldings,
              version: 'fixture-v1',
            }
          : action === 'load-events'
            ? { events: [] }
            : { brain: null, ok: true, version: 'fixture-v1' }
    } else if (url.pathname.includes('research')) json = { reports: [] }
    else if (url.pathname.includes('history')) json = { history: [] }
    return route.fulfill({ json })
  })
  await context.addInitScript(
    ({ activeHoldings, fields }) => {
      if (location.protocol !== 'http:') return
      localStorage.clear()
      const set = (key, value) => localStorage.setItem(key, JSON.stringify(value))
      set('pf-portfolios-v1', [
        { id: 'me', name: '我', isOwner: true },
        { id: 'jin-test', name: '示範乙' },
      ])
      set('pf-active-portfolio-v1', 'me')
      set('pf-view-mode-v1', 'portfolio')
      for (const pid of ['me', 'jin-test'])
        for (const field of fields) set(`pf-${pid}-${field.suffix}`, field.value)
      localStorage.setItem('pf-schema-version', '3')
      localStorage.setItem('pf-onboarding-completed-v1', '2026-10-07T14:00:00Z')
      set('pf-me-holdings-v2', activeHoldings)
      set('pf-jin-test-holdings-v2', [
        { code: '2308', name: '台達電', qty: 2, cost: 120, price: 999 },
      ])
    },
    {
      activeHoldings,
      fields: PORTFOLIO_STORAGE_FIELDS.map((f) => ({ suffix: f.suffix, value: f.emptyFallback() })),
    }
  )
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date(fixedTime))
  await page.goto(base + '/portfolio/me/holdings' + (capture ? '?capture=canonical' : ''), {
    waitUntil: 'domcontentloaded',
  })
  return { context, page, control }
}

async function visibleGlyphs(page, testId) {
  const element = page.getByTestId(testId)
  await expect(element).toBeVisible()
  const result = await element.evaluate((element) => {
    const style = getComputedStyle(element)
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const boxes = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.textContent.length; i++) {
        if (!node.textContent[i].trim()) continue
        const range = document.createRange()
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        const r = range.getBoundingClientRect()
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
        boxes.push(
          r.width > 0 &&
            r.height > 0 &&
            r.left >= 0 &&
            r.right <= innerWidth + 1 &&
            r.top >= 0 &&
            r.bottom <= innerHeight &&
            element.contains(hit)
        )
      }
    }
    return {
      fontSize: parseFloat(style.fontSize),
      opacity: style.opacity,
      visible: boxes.length > 0 && boxes.every(Boolean),
      noOverflow: document.documentElement.scrollWidth <= innerWidth,
    }
  })
  expect(result.fontSize).toBeGreaterThan(0)
  expect(result.opacity).not.toBe('0')
  expect(result.visible, testId + ' glyph clipping/hit-test').toBe(true)
  expect(result.noOverflow).toBe(true)
}

for (const viewport of [
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
  { width: 769, height: 900 },
  { width: 1280, height: 900 },
]) {
  test(`D8 natural App close valuation visible ${viewport.width} (synthetic 2026-10-07(Wed))`, async ({
    browser,
  }, testInfo) => {
    const { context, page } = await boot(browser, viewport)
    await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10', {
      timeout: 60000,
    })
    await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText('截至 10/7 收盤')
    const mobile = viewport.width <= 768 || viewport.width === 844
    await expect(page.getByTestId('header-portfolio-pnl-percent')).toHaveCount(mobile ? 0 : 1)
    if (!mobile)
      await expect(page.getByTestId('header-portfolio-pnl-percent')).toHaveText('+10.00%')
    for (const id of [
      'header-portfolio-pnl-money',
      'header-portfolio-pnl-asof',
      'header-product-name',
    ])
      await visibleGlyphs(page, id)
    if (!mobile) await visibleGlyphs(page, 'header-portfolio-pnl-percent')
    if (mobile) {
      const header = await page.getByTestId('header-root').boundingBox()
      const spacer = await page.getByTestId('header-scroll-zone').boundingBox()
      expect(spacer.y + spacer.height).toBeGreaterThanOrEqual(header.y + header.height)
    }
    if (viewport.width === 375 || viewport.width === 1280)
      await page.screenshot(
        guardScreenshotOptions({
          path: testInfo.outputPath('screenshots', `header-${viewport.width}.png`),
        })
      )
    await expect(page.getByText('本機與雲端持倉第一次同步時不同', { exact: true })).toHaveCount(0)
    // Natural registry switch via existing drawer select (including mobile).
    await page.setViewportSize({ width: 375, height: 812 })
    await page.getByTestId('header-mobile-overflow-toggle').click()
    const header = await page.getByTestId('header-root').boundingBox()
    const drawer = await page.getByTestId('header-mobile-actions-drawer').boundingBox()
    expect(drawer.y).toBeGreaterThanOrEqual(header.y + header.height)

    // Hold real encrypted snapshot I/O, not Header props or the producer.
    await page.evaluate(async () => {
      const key = 'pf-jin-test-holdings-v2'
      const { encryptLocalStorageValue } = await import('/src/lib/localStorageCrypto.js')
      const rows = [{ code: '2308', name: '台達電', qty: 2, cost: 120, price: 999 }]
      const envelope = await encryptLocalStorageValue(rows, { userIdentity: 'jin-test', aad: key })
      localStorage.setItem(key + '.encrypted', JSON.stringify(envelope))
      const original = crypto.subtle.decrypt.bind(crypto.subtle)
      let release
      const gate = new Promise((resolve) => {
        release = resolve
      })
      window.__d8ReleaseSwitch = () => {
        crypto.subtle.decrypt = original
        release()
      }
      crypto.subtle.decrypt = async (algorithm, ...args) => {
        if (new TextDecoder().decode(algorithm.additionalData) === key) {
          window.__d8SwitchReadStarted = true
          await gate
        }
        return original(algorithm, ...args)
      }
    })
    await page.getByTestId('portfolio-select').selectOption('jin-test')
    await page.waitForFunction(() => window.__d8SwitchReadStarted === true)
    await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveCount(0)
    await expect(page.getByTestId('header-portfolio-pnl-state')).toHaveText('正在讀取組合資料')
    await page.evaluate(() => window.__d8ReleaseSwitch())

    await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('-$20')
    await expect(page.getByTestId('header-mobile-active-portfolio')).toHaveText('示範乙組合')
    await context.close()
  })
}

test('375 full long amount wraps without clipping (synthetic 2026-10-07(Wed))', async ({
  browser,
}, testInfo) => {
  const { context, page } = await boot(browser, { width: 375, height: 812 }, { huge: true })
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10,000,000,000,000', {
    timeout: 60000,
  })
  await visibleGlyphs(page, 'header-portfolio-pnl-money')
  await visibleGlyphs(page, 'header-portfolio-pnl-asof')
  await page.screenshot(
    guardScreenshotOptions({ path: testInfo.outputPath('screenshots', 'header-375-long.png') })
  )
  await context.close()
})

test('natural App refuses unverified close and does not date a partial sum', async ({
  browser,
}) => {
  const { context, page } = await boot(
    browser,
    { width: 375, height: 812 },
    { unverified: true, twseRows: [] }
  )
  await expect(page.getByTestId('header-portfolio-pnl-state')).toHaveText(
    '持股收盤價尚未完整確認，暫不合計',
    { timeout: 60000 }
  )
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveCount(0)
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveCount(0)
  await context.close()
})

test('natural delayed read, stale complete fallback and a failed retry remain honest', async ({
  browser,
}) => {
  const { context, page, control } = await boot(
    browser,
    { width: 375, height: 812 },
    { delayed: true, asOf: '2026-10-05', twseRows: [] }
  )
  await expect.poll(() => control.readStarted, { timeout: 60000 }).toBe(true)
  await expect(page.getByTestId('header-portfolio-pnl-state')).toHaveText('正在讀取組合資料', {
    timeout: 60000,
  })
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveCount(0)
  control.release()
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10')
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText(
    '截至 10/5 · 資料停在 2 個交易日前 收盤'
  )
  control.failed = true
  await page.getByTestId('header-mobile-overflow-toggle').click()
  const mobileActions = page.getByTestId('header-mobile-actions-drawer')
  await expect(mobileActions).toBeVisible()
  await mobileActions.getByRole('button', { name: '同步收盤價', exact: true }).click()
  // Without any 10/7 TWSE quote cached (alreadySyncedToday === false), retry runs directly without the already-synced dialog.
  await expect(page.getByTestId('header-portfolio-pnl')).toContainText('本次價格更新未完成')
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10')
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText(
    '截至 10/5 · 資料停在 2 個交易日前 收盤'
  )
  // Both requests return no usable rows: the request failed while the prior
  // complete holdings valuation remains valid. The fixed clock is 10/7 14:00 Taipei.
  await expect(mobileActions.getByTestId('header-price-sync-meta')).toHaveText(
    '同步失敗 10/7 14:00 · 收盤價截至 10/5 · 資料停在 2 個交易日前'
  )
  await context.close()
})

test('confirmed local holdings remain explicit under an unresolved cloud conflict', async ({
  browser,
}) => {
  const { context, page } = await boot(browser, { width: 375, height: 812 }, { conflict: true })
  await expect(page.getByText('本機與雲端持倉第一次同步時不同', { exact: true })).toBeVisible({
    timeout: 60000,
  })
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10')
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText('截至 10/7 收盤')
  await context.close()
})

test('natural App prints quoted subset and coverage count when only one of two holdings has a 10/7 quote', async ({
  browser,
}) => {
  const { context, page } = await boot(
    browser,
    { width: 375, height: 812 },
    {
      holdings: [
        { code: '2308', name: '測試甲', qty: 1, cost: 100, price: 999 },
        { code: '2317', name: '測試乙', qty: 1, cost: 100, price: 999 },
      ],
      twseRows: [mis('2308', '20261007')],
      closePricePayload: { status: 'unavailable' },
    }
  )
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10', {
    timeout: 60000,
  })
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText('截至 10/7 收盤')
  await expect(page.getByTestId('header-portfolio-pnl-coverage')).toHaveText(
    '1/2 檔有報價，1 檔沒算在裡面'
  )
  await context.close()
})

test('natural App keeps pre-13:30 quotes out of the header', async ({ browser }) => {
  const { context, page } = await boot(
    browser,
    { width: 375, height: 812 },
    {
      fixedTime: '2026-10-07T10:00:00+08:00',
      twseRows: [mis('2308', '20261007', { t: '10:00:00', z: '110', y: '100' })],
      closePricePayload: { status: 'unavailable' },
    }
  )
  await expect(page.getByTestId('header-portfolio-pnl-state')).toHaveText(
    '持股收盤價尚未完整確認，暫不合計',
    { timeout: 60000 }
  )
  await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveCount(0)
  await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveCount(0)
  await context.close()
})

for (const width of [390, 1280]) {
  test(`canonical capture D8 geometry ${width}`, async ({ browser }, testInfo) => {
    const { context, page } = await boot(browser, { width, height: 844 }, { capture: true })
    await expect(page.getByTestId('header-root')).toHaveAttribute('data-canonical-capture', 'true')
    await expect(page.getByTestId('header-portfolio-pnl-money')).toHaveText('+$10', {
      timeout: 60000,
    })
    await expect(page.getByTestId('header-portfolio-pnl-asof')).toHaveText('截至 10/7 收盤')
    await visibleGlyphs(page, 'header-portfolio-pnl-money')
    await visibleGlyphs(page, 'header-portfolio-pnl-asof')
    if (width < 768) {
      const header = await page.getByTestId('header-root').boundingBox()
      const spacer = await page.getByTestId('header-scroll-zone').boundingBox()
      expect(spacer.y + spacer.height).toBeGreaterThanOrEqual(header.y + header.height)
    }
    await page.screenshot(
      guardScreenshotOptions({
        path: testInfo.outputPath('screenshots', `canonical-header-${width}.png`),
      })
    )
    await context.close()
  })
}

// #881: completion CTA and drawer witnesses share this existing CI browser entry.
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
    if (url.pathname === '/api/twse')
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

for (const width of [375, 1280])
  test(`#881 true runtime completion CTA ${width}px`, async ({ browser }, testInfo) => {
    const { page, context, errors } = await bootCompletion(browser, {
      width,
      height: width === 375 ? 812 : 900,
    })
    try {
      const section = page.getByTestId('holdings-completion-details')
      await expect(section).toBeVisible()
      await expect(section.getByTestId('holdings-completion-toggle')).toHaveAttribute(
        'aria-expanded',
        'false'
      )
      await expect(section.getByTestId('holdings-completion-aggregate')).toContainText(
        '待補齊 8 檔'
      )
      await openCompletionNotice(page)
      await expect(page.getByTestId('header-notice-drawer')).toContainText(
        '另有 2 檔，查看補齊細節可見全部'
      )
      await page.getByTestId('header-completion-details-action').click()
      await expect(page).toHaveURL(/\/portfolio\/me\/holdings/)
      await expect(page.getByTestId('header-notice-drawer')).toHaveCount(0)
      await expect(section.getByTestId('holdings-completion-heading')).toBeFocused()
      await expect(section.getByTestId('holding-completion-row')).toHaveCount(8)
      await expect(section.getByTestId('holding-completion-row').first()).toContainText(
        '目標價：缺少可用資料'
      )
      await expect(section.getByTestId('holding-completion-row').first()).toContainText(
        '財報：缺少可用資料'
      )
      const noOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
      expect(noOverflow).toBe(true)
      await page.screenshot(
        guardScreenshotOptions({
          path: testInfo.outputPath(`completion-${width}.png`),
          fullPage: true,
        })
      )
      const trigger = section.getByTestId('holding-completion-open-detail').first()
      await trigger.click()
      await expect(page.getByTestId('holding-detail-pane-overlay')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(trigger).toBeFocused()
      await section.getByTestId('holdings-completion-toggle').click()
      await openCompletionNotice(page)
      await page.getByTestId('header-completion-details-action').click()
      await expect(section.getByTestId('holdings-completion-heading')).toBeFocused()
      await expect(section.getByTestId('holding-completion-row')).toHaveCount(8)
      expect(errors).toEqual([])
    } finally {
      await context.close()
    }
  })

test('#881 insider Header and holdings have aggregates only; financial-only cannot refresh targets', async ({
  browser,
}, testInfo) => {
  const { page, context, errors } = await bootCompletion(
    browser,
    { width: 375, height: 812 },
    { insider: true, financialOnly: true }
  )
  try {
    const section = page.getByTestId('holdings-completion-details')
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('財報缺 8 檔')
    await openCompletionNotice(page)
    const notice = page.getByTestId('header-notice-drawer')
    await expect(notice.getByText('重新整理目標價', { exact: true })).toHaveCount(0)
    const assertPrivate = async (locator) => {
      const html = await locator.evaluate((node) => node.outerHTML)
      for (const code of completionCodes) expect(html).not.toContain(code)
      expect(html).not.toContain('測試長名稱')
    }
    await assertPrivate(notice)
    await page.getByTestId('header-completion-details-action').click()
    await expect(section.getByTestId('holdings-completion-heading')).toBeFocused()
    await assertPrivate(section)
    await expect(section.getByTestId('holding-completion-row')).toHaveCount(0)
    await page.screenshot(
      guardScreenshotOptions({
        path: testInfo.outputPath('completion-insider.png'),
        fullPage: true,
      })
    )
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('#881 dashboard CTA opens lazy holdings; all views and filters keep the full completion list', async ({
  browser,
}) => {
  const { page, context, errors } = await bootCompletion(
    browser,
    { width: 1280, height: 900 },
    { startTab: 'dashboard' }
  )
  try {
    await expect(page.getByTestId('header-notice-toggle')).toBeVisible()
    await openCompletionNotice(page)
    await page.getByTestId('header-completion-details-action').click()
    const section = page.getByTestId('holdings-completion-details')
    await expect(page).toHaveURL(/\/portfolio\/me\/holdings/)
    await expect(section.getByTestId('holdings-completion-heading')).toBeFocused()
    for (const label of ['報紙', '光譜', '清單']) {
      await page
        .getByTestId('holdings-glance-view-switcher')
        .getByRole('tab', { name: label, exact: true })
        .click()
      await expect(section.getByTestId('holding-completion-row')).toHaveCount(8)
    }
    await page.getByTestId('holdings-filter-primary-negative').click()
    await expect(section.getByTestId('holding-completion-row')).toHaveCount(8)
    const trigger = section.getByTestId('holding-completion-open-detail').first()
    await trigger.click()
    await expect(page.getByTestId('holding-detail-pane-overlay')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

// Use the real encrypted transport in Node, then exercise the browser storage-event consumer.
// No dev-only browser module imports: this runs against the same built app in CI.
async function saveCompletionBook(page, rows) {
  const plainKey = 'pf-me-holdings-v2'
  const envelope = await encryptLocalStorageValue(rows, { userIdentity: 'me', aad: plainKey })
  if (!envelope) throw new Error('Synthetic completion transport could not encrypt')
  await page.evaluate(
    ({ key, value }) => {
      localStorage.setItem(key, value)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    },
    { key: getEncryptedPortfolioFieldKey(plainKey), value: JSON.stringify(envelope) }
  )
}

test('#881 current-book edits and persona switch keep the full list, fallback focus and selected-portfolio CTA', async ({
  browser,
}) => {
  const { page, context, errors } = await bootCompletion(browser, { width: 375, height: 812 })
  try {
    const section = page.getByTestId('holdings-completion-details')
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 8 檔')
    await openCompletionNotice(page)
    await page.getByTestId('header-completion-details-action').click()
    const rows = [
      { code: '2308', name: '合成持股A', qty: 1, cost: 90, price: 100, type: '股票' },
      { code: '2317', name: '合成持股B', qty: 1, cost: 90, price: 100, type: '股票' },
    ]
    await saveCompletionBook(page, rows)
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 2 檔')
    await expect(section.getByTestId('holdings-completion-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    await openCompletionNotice(page)
    await page.getByTestId('header-completion-details-action').click()
    await expect(section.getByTestId('holding-completion-row')).toHaveCount(2)
    await section.getByTestId('holding-completion-open-detail').first().click()
    await expect(page.getByTestId('holding-detail-pane-overlay')).toBeVisible()
    await saveCompletionBook(page, [])
    await expect(section.getByTestId('holdings-completion-status')).toHaveText(
      '目前沒有持股，沒有待補齊項目。'
    )
    await expect(page.getByTestId('holding-detail-pane-overlay')).toHaveCount(0)
    await expect(page.getByTestId('holdings-panel-with-rail')).toBeFocused()
    await saveCompletionBook(page, [
      ...rows,
      { code: '2330', name: '合成持股C', qty: 2, cost: 90, price: 100, type: '股票' },
    ])
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 3 檔')
    // The existing code deep-link can re-open when that stock returns; close it normally.
    if (await page.getByTestId('holding-detail-pane-overlay').isVisible())
      await page.keyboard.press('Escape')
    await page.getByTestId('header-mobile-overflow-toggle').click()
    await page.getByTestId('portfolio-select').selectOption('9990')
    await expect(page.getByTestId('portfolio-select')).toHaveValue('9990')
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 8 檔')
    await expect(section.getByTestId('holdings-completion-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    await openCompletionNotice(page)
    await page.getByTestId('header-completion-details-action').click()
    await expect(page).toHaveURL(/\/portfolio\/9990\/holdings/)
    await expect(section.getByTestId('holdings-completion-heading')).toBeFocused()
    const html = await section.evaluate((node) => node.outerHTML)
    expect(html).not.toContain('合成持股')
    for (const code of completionCodes) expect(html).not.toContain(code)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true)
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

test('#881 same-code storage reread preserves manual expansion through pending confirmation', async ({
  browser,
}) => {
  const { page, context, errors } = await bootCompletion(browser, { width: 1280, height: 900 })
  try {
    const section = page.getByTestId('holdings-completion-details')
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 8 檔')
    const toggle = section.getByTestId('holdings-completion-toggle')
    await toggle.click()
    await saveCompletionBook(
      page,
      completionCodes.map((code) => ({
        code,
        name: `測試長名稱股份有限公司${code}`,
        qty: code === '2330' ? 3 : 1,
        cost: 90,
        price: 100,
        type: '股票',
      }))
    )
    // Fixture close=110, cost=90, total qty=10 after edit: 10 * (110-90).
    await expect(page.locator('.holdings-glance-header')).toContainText('+$200')
    await expect(section.getByTestId('holdings-completion-aggregate')).toContainText('待補齊 8 檔')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

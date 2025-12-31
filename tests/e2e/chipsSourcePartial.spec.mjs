// @ts-check
import { completeFixture } from '../fixtures/chips-complete-day.js'
import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  saveLocatorScreenshot,
} from './support/qaHelpers.mjs'

const complete = { status: 'ok', source: 'twse', freshness: 'live', isPartial: false, errors: [] }
const base = {
  inst: 1200,
  margin: -2,
  big: 1,
  verdict: '集中',
  tone: 'cta',
  status: 'ok',
  sources: { institutional: complete, margin: complete },
}
const holdings = ['2330', '2454', '2308', '2317', '6505'].map((code, i) => ({
  code,
  name: ['台積電', '聯發科', '台達電', '鴻海', '台塑化'][i],
  qty: 1,
  price: 100,
  cost: 100,
  value: 100,
  pnl: 0,
  pct: 0,
  type: '股票',
}))
const rows = [
  {
    ...base,
    code: '2330',
    status: 'partial',
    sources: {
      ...base.sources,
      institutional: {
        ...complete,
        status: 'partial',
        isPartial: true,
        freshness: 'fallback',
        errors: [{ date: '2026-06-09', reason: 'shape-mismatch' }],
      },
    },
  },
  completeFixture({ ...base, code: '2454', status: 'partial', big: null }, '2026-06-09'),
  {
    ...base,
    code: '2308',
    sources: {
      ...base.sources,
      margin: { ...complete, status: 'fallback', source: 'finmind', freshness: 'fallback' },
    },
  },
  { ...base, code: '2317', sources: { institutional: 'ok', margin: 'ok' } },
  {
    ...base,
    code: '6505',
    status: 'partial',
    big: null,
    sources: { institutional: 'ok', margin: 'ok' },
  },
]

// This archived-shape regression remains offline; non-DC rows cannot become LKG.
test.beforeEach(async ({ context }) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(PORTFOLIO_BASE_URL)) throw new Error('loopback required')
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.hostname !== '127.0.0.1') return route.abort()
    if (url.pathname.startsWith('/api/') && route.request().resourceType() !== 'script')
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    return route.continue()
  })
})

for (const width of [375, 1280]) {
  test(`F2 natural chips navigation/gap counts/history/LKG ${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await stubOwnerCloudBootstrap(page, { holdings })
    await page.addInitScript((holdings) => {
      if (localStorage.getItem('pf-portfolios-v1')) return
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
    }, holdings)
    let degraded = false
    await page.route('**/api/chips-overview', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          date: '2026-06-10',
          holdings: degraded ? [] : rows,
          sectorFlow: null,
          focusSeries: null,
          provenance: {
            status: degraded ? 'degraded' : 'fallback',
            portfolioId: 'me',
            resolvedTradingDay: '2026-06-09',
            version: 'F2-fixture-history',
            coverage: { requested: rows.length, resolved: rows.length },
          },
          meta: {
            status: degraded ? 'degraded' : 'ok',
            snapshotDate: '2026-06-09',
            cacheHit: true,
          },
        }),
      })
    )
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    const panel = page.getByTestId('chips-panel')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('chips-holdings-footnote')).toContainText('4 檔籌碼資料未齊。')
    await expect(page.getByTestId('chips-holdings-footnote')).toContainText(
      '1 檔大戶資料補齊中（TDCC 週更）。'
    )
    await expect(page.locator('[data-testid^="chips-source-"]')).toHaveCount(0)
    await expect(page.getByTestId('chips-holdings-footnote')).not.toContainText('來源格式異常')
    await expect(page.getByTestId('chip-holding-row-2308')).toContainText('資料未齊')
    await expect(page.getByTestId('chip-holding-row-2317')).toContainText('資料未齊')
    await expect(page.getByText(/截至 6\/9/).first()).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
    ).toBe(true)
    expect(errors).toEqual([])
    await saveLocatorScreenshot(panel, testInfo, `f2-chips-${width}.png`)
    const storedCodes = await page.evaluate(() =>
      Object.values(JSON.parse(localStorage.getItem('pf-chips-overview-lkg-v1')).entries).flatMap(
        (entry) => entry.payload.holdings.map((row) => row.code)
      )
    )
    expect(storedCodes).toEqual(['2454'])
    degraded = true
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: '籌碼', exact: true }).click()
    await expect(page.getByTestId('chips-holdings-footnote')).toContainText('4 檔籌碼資料未齊。')
    await expect(page.getByTestId('chips-holdings-footnote')).toContainText(
      '1 檔大戶資料補齊中（TDCC 週更）。'
    )
    await expect(page.locator('[data-testid^="chips-source-"]')).toHaveCount(0)
    expect(errors).toEqual([])
    await saveLocatorScreenshot(
      page.getByTestId('chips-holdings-section'),
      testInfo,
      `f2-lkg-${width}.png`
    )
  })
}

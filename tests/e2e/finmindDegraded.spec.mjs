// @ts-check
import { expect, test } from '@playwright/test'
import { savePageScreenshot } from './support/qaHelpers.mjs'

const baseURL = process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3478'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL))
  throw new Error('#1478 browser fixture requires localhost')

const leads = {
  'quota-exceeded': 'FinMind 本輪查詢額度已用盡。',
  'api-timeout': 'FinMind 本輪查詢逾時。',
  'upstream-schema-error': 'FinMind 本輪回傳資料格式異常。',
}

async function seed(page, portfolioId) {
  await page.addInitScript(
    ({ portfolioId }) => {
      const portfolios = [
        { id: 'me', name: '我', isOwner: true },
        { id: 'demoinsider', name: '示範乙', isOwner: false },
      ]
      const values = {
        'pf-portfolios-v1': portfolios,
        'pf-active-portfolio-v1': portfolioId,
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
      }
      for (const { id } of portfolios) {
        values[`pf-${id}-holdings-v2`] = [
          { code: '2330', name: '台積電', qty: 1, price: 1000, cost: 900, type: '股票' },
        ]
        values[`pf-${id}-holding-dossiers-v1`] = [
          {
            code: '2330',
            name: '台積電',
            finmind: { valuation: [{ date: '2026-10-15', per: 20 }] },
            freshness: { fundamentals: 'stale', targets: 'missing' },
            position: { type: '股票', qty: 1 },
          },
        ]
        for (const suffix of [
          'log-v2',
          'watchlist-v1',
          'news-events-v1',
          'analysis-history-v1',
          'research-history-v1',
        ])
          values[`pf-${id}-${suffix}`] = []
        for (const suffix of [
          'targets-v1',
          'fundamentals-v1',
          'analyst-reports-v1',
          'report-refresh-meta-v1',
          'reversal-v1',
          'notes-v1',
        ])
          values[`pf-${id}-${suffix}`] = {}
      }
      localStorage.clear()
      sessionStorage.clear()
      for (const [key, value] of Object.entries(values))
        localStorage.setItem(key, JSON.stringify(value))
    },
    { portfolioId }
  )
}

for (const reason of Object.keys(leads)) {
  for (const history of ['known', 'unknown', 'zero']) {
    for (const width of [375, 1280])
      for (const portfolioId of ['me', 'demoinsider'])
        test(`#1478 ${reason}/${history}/${width}/${portfolioId}: real client → hook → composer → both panels`, async ({
          page,
        }, testInfo) => {
          await page.setViewportSize({ width, height: width === 375 ? 812 : 900 })
          await seed(page, portfolioId)
          await page.route('**/*', (route) =>
            new URL(route.request().url()).hostname === '127.0.0.1'
              ? route.continue()
              : route.abort()
          )
          await page.route('**/api/**', (route) =>
            route.request().resourceType() === 'script'
              ? route.continue()
              : route.fulfill({
                  status: 200,
                  contentType: 'application/json',
                  body: JSON.stringify({
                    success: true,
                    data: [],
                    targets: { reports: [] },
                    events: [],
                    stocks: [],
                    holdings: [],
                  }),
                })
          )
          await page.route('**/api/finmind*', (route) => {
            const dataset = new URL(route.request().url()).searchParams.get('dataset')
            const data =
              history === 'zero'
                ? []
                : dataset === 'institutional'
                  ? [
                      {
                        ...(history === 'known' ? { date: '2026-10-15' } : {}),
                        foreign: 12,
                        investment: 0,
                        dealer: -2,
                      },
                    ]
                  : []
            return route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                success: true,
                degraded: true,
                source: 'finmind-degraded',
                data,
                degradedMeta: { reason },
                fetchedAt: '2026-10-17T12:00:00+08:00',
              }),
            })
          })
          await page.goto(baseURL, { waitUntil: 'domcontentloaded' })
          await expect
            .poll(() =>
              page.evaluate(() => JSON.parse(localStorage.getItem('pf-active-portfolio-v1')))
            )
            .toBe(portfolioId)
          const row = page.locator(
            '[data-testid="finmind-degraded-row"][data-dataset="institutional"]'
          )
          const message =
            leads[reason] +
            (history === 'known'
              ? '沿用已保存資料。截至 10/15。本輪未取得資料。'
              : history === 'unknown'
                ? '沿用已保存資料。來源日期未知。本輪未取得資料。'
                : '本機沒有可用歷史資料，本輪未取得資料。')
          await expect(row.getByTestId('finmind-degraded-message')).toHaveText(message, {
            timeout: 60000,
          })
          await expect(page.getByTestId('dashboard-headline-confidence-chip')).toHaveCount(0)
          for (const panel of ['首頁', '持倉']) {
            await page.getByRole('button', { name: panel, exact: true }).click()
            await expect(row.getByTestId('finmind-degraded-message')).toHaveText(message)
            if (portfolioId === 'demoinsider') {
              await expect(row).not.toHaveAttribute('data-code')
              await expect(row.getByTestId('finmind-history-values')).toHaveCount(0)
              await expect(row).not.toContainText(/2330|台積電|外資:|自營商:/)
            } else {
              await expect(row).toHaveAttribute('data-code', '2330')
              if (history !== 'zero')
                await expect(row.getByTestId('finmind-history-values')).toHaveText(
                  '外資: 12 · 投信: 0 · 自營商: -2'
                )
              else await expect(row.getByTestId('finmind-history-values')).toHaveCount(0)
            }
            await expect(row).not.toContainText(/前一版|資料更新中|10\/17/)
            expect(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
            ).toBe(true)
            await savePageScreenshot(page, testInfo, `${panel}-${width}.png`)
          }
        })
  }
}

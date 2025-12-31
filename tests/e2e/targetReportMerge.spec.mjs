// @ts-check
import { expect, test } from '@playwright/test'
import { openGlobalTapTargetApp } from './helpers/globalTapTargetFixtures.mjs'

// No current automatic source proves its day; this keeps the receipt path for one that does.
const proven = (target) => ({
  code: '3443',
  firm: 'SYNTH firm',
  target,
  date: '2026-10-09',
  sourceUrl: 'https://example.test/original',
  provenance: {
    evidenceKind: 'original-source-matched',
    binding: {
      code: '3443',
      firm: 'SYNTH firm',
      target,
      reportDate: '2026-10-09',
      source: 'https://example.test/original',
    },
  },
})
const report = proven(120)

for (const width of [1280, 375]) {
  test(`PR2 actual runtime preserves target conflict and reports news separately at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const base = new URL(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').origin
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      return url.origin === base ? route.continue() : route.abort()
    })
    const holdings = [
      { code: '3443', name: 'SYNTH fixture', qty: 1, cost: 100, price: 100, type: '股票' },
    ]
    await openGlobalTapTargetApp(page, {
      pathname: '/portfolio/me/dashboard',
      marker: '[data-testid="dashboard-poster-hero"]',
      captureState: { tab: 'dashboard' },
      holdings,
      events: [],
      jsonStorage: {
        'pf-me-holdings-v2': holdings,
        'pf-me-report-refresh-meta-v1': {},
        'pf-me-fundamentals-v1': {},
        'pf-me-targets-v1': { 3443: { reports: [report] } },
      },
    })
    await page.route('**/api/analyst-reports*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          fetchedAt: '2026-10-11T00:00:00Z',
          newCount: 1,
          items: [
            {
              ...proven(140),
              id: 'synthetic-news',
              title: 'SYNTH news',
              url: 'https://example.test/new',
              publishedAt: '2026-10-11',
            },
          ],
        }),
      })
    )
    await page.getByTestId('accuracy-gate-block').getByTestId('accuracy-gate-retry').click()
    const toast = page.getByText(
      /已刷新 1 檔公開報告索引.*3443：同日報告數值衝突，待釐清；這次沒有寫入任何目標/
    )
    await expect(toast).toBeVisible()
    await expect(toast).not.toContainText('其他券商')
    await expect(toast).not.toContainText('之後刷新')
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const read = (key) => JSON.parse(localStorage.getItem(key) || '{}')
          return {
            targets: read('pf-me-targets-v1'),
            news: read('pf-me-analyst-reports-v1'),
            receipt: read('pf-me-report-refresh-meta-v1')['3443']?.targetResult,
          }
        })
      )
      .toMatchObject({
        targets: {
          3443: {
            reports: [{ target: 120 }],
            targetConflicts: [
              { resolved: false, observations: [{ target: 120 }, { target: 140 }] },
            ],
          },
        },
        news: { 3443: { items: [{ title: 'SYNTH news', target: 140 }] } },
        receipt: {
          status: 'conflict',
          committedCount: 0,
          persistedCount: 0,
          persistenceStatus: 'saved',
          conflictPersistenceStatus: 'saved',
        },
      })
    expect(errors).toEqual([])
  })
}

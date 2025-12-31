// @ts-check
import { expect, test } from '@playwright/test'
import {
  PORTFOLIO_BASE_URL,
  stubOwnerCloudBootstrap,
  savePageScreenshot,
} from './support/qaHelpers.mjs'

async function seedSingleStockPortfolio(page) {
  await page.addInitScript(() => {
    const seed = {
      'pf-portfolios-v1': [{ id: 'me', name: '我', isOwner: true, createdAt: '2026-04-01' }],
      'pf-active-portfolio-v1': 'me',
      'pf-view-mode-v1': 'portfolio',
      'pf-schema-version': 3,
      'pf-me-holdings-v2': [
        {
          code: '2308',
          name: '台達電',
          qty: 1,
          price: 980,
          cost: 900,
          value: 980,
          pnl: 80,
          pct: 8.9,
          type: '股票',
        },
      ],
      'pf-me-log-v2': [],
      'pf-me-targets-v1': {},
      'pf-me-fundamentals-v1': {},
      'pf-me-watchlist-v1': [],
      'pf-me-analyst-reports-v1': {},
      'pf-me-report-refresh-meta-v1': {},
      'pf-me-holding-dossiers-v1': [],
      'pf-me-news-events-v1': [],
      'pf-me-analysis-history-v1': [],
      'pf-me-daily-report-v1': null,
      'pf-me-reversal-v1': {},
      'pf-me-brain-v1': null,
      'pf-me-research-history-v1': [],
      'pf-me-notes-v1': {},
    }

    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, value] of Object.entries(seed)) {
      window.localStorage.setItem(key, JSON.stringify(value))
    }
  })
}

async function routeChipsDegraded(page, kind) {
  await page.route('**/api/chips-overview', async (route) => {
    const payload = {
      date: '2026-06-15',
      holdings: [
        {
          code: '2308',
          inst: 2400,
          big: null,
          margin: -2.5,
          verdict: '集中',
          tone: 'cta',
          reason: '大戶資料補齊中',
          isFallback: true,
          status: 'partial',
          asOf: { inst: '2026-06-12', margin: '2026-06-12', big: null },
          sources: { institutional: 'ok', margin: 'ok', tdcc: 'sponsor-gated' },
        },
      ],
      sectorFlow: {
        version: 1,
        rows: [{ sectorCode: '24', sector: '半導體業', amt: 86, held: true }],
        resolvedTradingDay: '2026-06-12',
        heldHero: { inflow: 4, total: 4 },
        provenance: {
          tier: 'tier2',
          status: 'degraded',
          resolvedTradingDay: '2026-06-12',
          coverage: { mode: 'full' },
        },
      },
      focusSeries: null,
      provenance: {
        status: 'degraded',
        portfolioId: 'me',
        resolvedTradingDay: '2026-06-12',
        version: 'snapshot-2026-06-12-v1',
        coverage: { requested: 1, resolved: 1, unavailable: 0 },
      },
      meta: {
        cacheHit: false,
        snapshotDate: '2026-06-12',
        cachedAt: '2026-06-12T14:00:00.000+08:00',
        generatedAt: '2026-06-15T10:00:00.000+08:00',
        bigAsOf: '2026-06-05',
        bigAsOfCoverage: { dated: 1, undated: 0, weeks: ['2026-06-05'] },
        freshness: {
          status: 'stale',
          action: 'serve',
          asOf: '2026-06-12',
          reason: 'storage-stale',
        },
        storage: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'remote-unavailable',
          cacheUpdatedAt: '2026-06-12T14:00:00.000+08:00',
          remoteGeneration: '123',
        },
        sections: {
          sectorFlow: {
            tier: 'tier2',
            status: 'degraded',
            resolvedTradingDay: '2026-06-12',
            historyStatus: 'has-history',
          },
        },
      },
    }
    if (kind !== 'storage') {
      payload.meta.storage = { source: 'remote', degraded: false }
      payload.meta.cacheHit = false
    }
    if (kind === 'stale') {
      payload.date = '2026-06-17'
      payload.meta.generatedAt = '2026-06-17T10:00:00.000+08:00'
      payload.provenance.status = 'fallback'
      payload.sectorFlow.provenance.status = 'fallback'
      payload.meta.sections.sectorFlow.status = 'fallback'
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
}

for (const kind of ['storage', 'general', 'stale']) {
  for (const viewport of [
    { name: 'desktop', size: { width: 1280, height: 900 } },
    { name: 'mobile-375', size: { width: 375, height: 900 } },
  ]) {
    test(`chips ${kind} badge keeps content visible · ${viewport.name}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize(viewport.size)
      // This fixture acceptance must never reach a production or third-party endpoint.
      await page.route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()
      )

      const holding = {
        code: '2308',
        name: '台達電',
        qty: 1,
        price: 980,
        cost: 900,
        value: 980,
        pnl: 80,
        pct: 8.9,
        type: '股票',
      }
      await stubOwnerCloudBootstrap(page, { holdings: [holding] })
      await seedSingleStockPortfolio(page)
      await routeChipsDegraded(page, kind)

      await page.goto(PORTFOLIO_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 120000 })
      await page.getByRole('button', { name: '籌碼', exact: true }).click()

      await expect(page.getByTestId('chips-panel')).toBeVisible({ timeout: 30000 })
      const badge = page.getByTestId(
        kind === 'stale' ? 'chips-storage-stale-badge' : 'chips-storage-degraded-badge'
      )
      await expect(badge).toBeVisible({ timeout: 30000 })
      await expect(badge).toHaveAttribute(
        'title',
        kind === 'storage'
          ? /雲端暫時不可用/
          : kind === 'stale'
            ? /每日籌碼快照偏舊/
            : /籌碼資料暫時無法更新/
      )
      await expect(badge).toHaveAttribute('title', /非即時/)
      await expect(badge).toContainText(
        `顯示最近一次成功${kind === 'storage' ? '快取' : '資料'}，非即時；截至 6/12`
      )
      await expect(badge).toHaveAttribute('title', /大戶資料截至 6\/5/)
      await expect(badge).toHaveAttribute('aria-label', /非即時/)
      const copy = await badge.textContent()
      expect(copy).not.toMatch(/自動補正|自動補上|下一次排程檢查/)
      await expect(badge).toHaveAttribute('title', copy)
      await expect(badge).toHaveAttribute('aria-label', copy)
      await page.evaluate(() => document.fonts.ready)
      const letterSpacing = await badge.evaluate((el) => getComputedStyle(el).letterSpacing)
      expect(['normal', '0px']).toContain(letterSpacing)
      if (viewport.name === 'mobile-375') {
        const box = await badge.evaluate((el) => ({
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        }))
        expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1)
      }
      await expect(page.locator('.daily-ritual-section-kicker').first()).toContainText('截至 6/12')
      await expect(page.getByTestId('chips-flow-source-lkg')).toContainText(
        kind === 'stale' ? '可驗證歷史資料 · 前期資料' : '降級來源'
      )
      await expect(page.getByTestId('chips-ink-hero')).toContainText('非即時')
      await expect(page.getByTestId('chip-holding-row-2308')).toBeVisible()
      await expect(page.getByTestId('chip-holding-row-2308')).toContainText('台達電')
      const geometry = await badge.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return {
          left: box.left,
          right: box.right,
          width: innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        }
      })
      expect(geometry.left).toBeGreaterThanOrEqual(0)
      expect(geometry.right).toBeLessThanOrEqual(geometry.width)
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width)
      await savePageScreenshot(page, testInfo, `chips-${kind}-${viewport.size.width}.png`)
    })
  }
}

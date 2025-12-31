// @ts-check
import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'

import { GOOD_DAILY_REPORT_2026_05_12 } from '../fixtures/dailyReports.js'

/**
 * Issue #1203: /api/holdings-price-index reaches the three consumers through the real app — the
 * hook's own fetch, useAppRuntimeWorkflows, the panels composer and AppPanels — not through props a
 * test injects. One HPI response per describe; each surface is read off the rendered page:
 *   Overview KPI  → the 持股價格回撤 card (drawdown admission)
 *   Dashboard hero → headline + comparison basis (vsBenchmark admission)
 *   Daily print   → the payload the export posts, then the print page it falls back to
 * The two misaligned responses keep a ready drawdown but take vsBenchmark off the index dates, so the
 * readings are admitted separately: the card shows, the comparisons do not. One moves the latest date
 * (Daily's report-date check catches it first); the other keeps the latest date on the report day and
 * moves only the previous date, so Daily can only withhold it through admission (period_misaligned).
 *
 * Not in the verify:local chain; run against a dev server:
 *   PORTFOLIO_BASE_URL=http://127.0.0.1:3012/ npx playwright test tests/e2e/hpiConsumersEndToEnd.spec.mjs --project=chromium
 */

const BASE_URL = String(process.env.PORTFOLIO_BASE_URL || 'http://127.0.0.1:3002/').trim()
const FIXTURE_ROOT = new URL('./bug-repros/mdd-cash-flow-unadjusted/', import.meta.url)
const DAY = '2026-09-30' // a Wednesday, a TWSE trading day
const PREV = '2026-09-29'
const NOW = new Date('2026-09-30T16:00:00+08:00') // after the close, so the report is today's
// every date field of the report moves to the HPI day: Daily keys the report by marketDate first
// (DailyReportPanel reportDateKey = marketDate || displayDate || date)
const REPORT = {
  ...GOOD_DAILY_REPORT_2026_05_12,
  id: 'hpi-e2e-report',
  date: '2026/09/30',
  displayDate: '2026/09/30',
  marketDate: DAY,
  generatedAt: '2026-09-30T07:30:00.000Z',
}
const CONSERVATIVE = '今天先不跟大盤比'
// the card's visible lines for this fixture's ready drawdown, in order (OVERVIEW 契約 4)
const DRAWDOWN_LINES = [
  '高點 2026-09-15 → 低點 2026-09-24',
  '目前距高點 -1.1%',
  '只看持股價格',
  '不含股息、現金與入出金',
  '權證 0 檔不計入',
  '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
  '本段價格變動以前一交易日（2026-09-29）持有的 1／1 檔證券計算。',
]
const DISCLOSURES = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]
// the four §1.1 lines, in order, as both surfaces print them for this fixture (0 warrants)
const DISCLOSURE_COPY = [
  '只看持股價格',
  '不含股息、現金與入出金',
  '權證 0 檔不計入',
  '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
]

async function readFixture(relativePath) {
  return JSON.parse(await readFile(new URL(relativePath, FIXTURE_ROOT), 'utf8'))
}

function readyHpi(vsBenchmarkOverrides = {}) {
  return {
    schemaVersion: 1,
    portfolioId: 'me',
    status: 'ready',
    reason: null,
    asOf: DAY,
    basis: 'price-return',
    index: {
      seriesId: 'e2e0000000000001',
      observationDate: DAY,
      previousDate: PREV,
      level: 1.02,
      dailyReturnPct: 1.8,
      observationCount: 21,
      linkedReturnCount: 20,
      previousSeriesCount: 0,
    },
    drawdown: {
      status: 'ready',
      reason: null,
      drawdownPct: -3.21,
      currentDrawdownPct: -1.05,
      peakLevel: 1.05,
      troughLevel: 1.0163,
      peakDate: '2026-09-15',
      troughDate: '2026-09-24',
    },
    vsBenchmark: {
      status: 'ready',
      reason: null,
      benchmark: {
        code: '0050',
        label: '元大台灣50',
        basis: 'price-return',
        source: 'finmind:TaiwanStockPrice',
      },
      zScore: 1.2,
      interpretation: 'normal',
      latestDate: DAY,
      previousDate: PREV,
      portfolioReturnPct: 1.8,
      benchmarkReturnPct: 0.4,
      diffPct: 1.4,
      volatilityPct: 1.1,
      sampleSize: 20,
      ...vsBenchmarkOverrides,
    },
    coverage: {
      observationDate: DAY,
      heldCount: 1,
      eligibleCount: 1,
      pricedCount: 1,
      excludedCount: 0,
      excludedWarrantCount: 0,
      excluded: [],
    },
    disclosures: [...DISCLOSURES],
  }
}

// the Overview KPI card lives in the cross-portfolio overview; the hero and Daily in one portfolio
async function installApp(page, hpi, viewMode) {
  const storage = await readFixture('storage.json')
  const seed = {
    raw: storage.raw,
    json: {
      ...storage.json,
      'pf-view-mode-v1': viewMode,
      'pf-me-daily-report-v1': REPORT,
      'pf-me-analysis-history-v1': [REPORT],
      // The HPI scenario needs fresh fundamentals for its actual one-stock portfolio.
      // Before #1526, boot repair silently replaced 2330 with seed holdings, masking
      // this missing prerequisite of the independent Dashboard accuracy gate.
      'pf-me-fundamentals-v1': {
        2330: { code: '2330', updatedAt: NOW.toISOString(), source: 'test-fixture' },
      },
    },
  }
  const seen = { hpiRequests: [], printPosts: [], legacyPerformanceRequests: [] }

  await page.clock.setFixedTime(NOW)
  await page.addInitScript((value) => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    for (const [key, raw] of Object.entries(value.raw))
      window.localStorage.setItem(key, String(raw))
    for (const [key, json] of Object.entries(value.json)) {
      window.localStorage.setItem(key, JSON.stringify(json))
    }
  }, seed)

  await page.context().route('**/api/**', async (route) => {
    const request = route.request()
    if (!['fetch', 'xhr'].includes(request.resourceType())) {
      await route.fallback()
      return
    }
    const url = new URL(request.url())
    if (url.pathname === '/api/daily-report-pdf') {
      seen.printPosts.push(JSON.parse(request.postData() || '{}'))
      // no VM renderer here: the export falls back to the print page, which is what we read
      await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
      return
    }
    // #1214: the two legacy performance endpoints are retired; none of the three surfaces may request
    // them. Recorded and answered with the API server's 404 — never the generic {} below, which would
    // swallow the regression.
    if (/^\/api\/portfolio-(mdd|benchmark-zscore)\/?$/.test(url.pathname)) {
      seen.legacyPerformanceRequests.push(url.href)
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Not found' }),
      })
      return
    }
    let payload = {}
    if (url.pathname === '/api/holdings-price-index') {
      seen.hpiRequests.push(url.searchParams.get('portfolioId'))
      payload = hpi
    }
    if (url.pathname === '/api/session/bootstrap') payload = { ok: true }
    if (url.pathname === '/api/brain') {
      payload = {
        holdings: storage.json['pf-me-holdings-v2'],
        events: [],
        history: [REPORT],
        brain: null,
      }
    }
    if (url.pathname === '/api/research') payload = { reports: [] }
    if (url.pathname === '/api/tracked-stocks') {
      payload = {
        trackedStocks: storage.json['pf-me-holdings-v2'].map(({ code, name, type }) => ({
          code,
          name,
          type,
        })),
      }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(payload),
    })
  })
  return seen
}

async function expectFixtureHoldings(page) {
  // Observe storage after the surface has rendered: this witness must never rely
  // on boot substituting the seed portfolio for the fixture's actual positions.
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(localStorage.getItem('pf-me-holdings-v2') || '[]').map((row) => row.code)
      )
    )
    .toEqual(['2330'])
}

const VARIANTS = [
  {
    name: 'admitted',
    hpi: () => readyHpi(),
    drawdown: 'shown',
    comparison: 'shown',
  },
  {
    name: 'unavailable',
    hpi: () => readFixture('api/holdings-price-index.json'),
    drawdown: 'withheld',
    comparison: 'withheld',
    printCopy: '持股 vs 0050：列印當下尚無可核對的價格比較。',
    printReason: 'head_missing',
  },
  {
    name: 'vsBenchmark latest date a day before the report (drawdown still ready)',
    hpi: () => readyHpi({ latestDate: PREV, previousDate: '2026-09-26' }),
    drawdown: 'shown',
    comparison: 'withheld',
    printCopy: '持股 vs 0050：這份日報的日期與可核對的價格比較日期不同，不列入。',
    printReason: 'report_date_mismatch',
  },
  {
    name: 'vsBenchmark previous date off the index, latest date on the report day (drawdown still ready)',
    hpi: () => readyHpi({ previousDate: '2026-09-26' }),
    drawdown: 'shown',
    comparison: 'withheld',
    printCopy: '持股 vs 0050：列印當下尚無可核對的價格比較。',
    printReason: 'period_misaligned',
  },
]

for (const variant of VARIANTS) {
  test.describe(`HPI ${variant.name}`, () => {
    test('Overview KPI: the drawdown card follows drawdown admission', async ({ page }) => {
      const seen = await installApp(page, await variant.hpi(), 'overview')
      await page.goto(new URL('/portfolio/me/overview', BASE_URL).href, {
        waitUntil: 'domcontentloaded',
      })
      const card = page.locator('[data-kpi-label="持股價格回撤"]')
      await expect(card).toBeVisible()
      if (variant.drawdown === 'shown') {
        await expect(card).toHaveAttribute('aria-disabled', 'false')
        await expect(card).toContainText('-3.2%')
        await expect(card.locator('.as-of-label')).toHaveText('截至 9/30')
        // every line, in order: a swapped peak／trough or a dropped disclosure cannot pass
        await expect(card.locator('[data-kpi-line]')).toHaveText(DRAWDOWN_LINES)
      } else {
        await expect(card).toHaveAttribute('aria-disabled', 'true')
        await expect(card).toContainText('暫不可用')
        await expect(card).not.toContainText('-3.2%')
        await expect(card.locator('[data-kpi-line]')).toHaveText(['目前沒有可顯示的持股價格指數。'])
      }
      expect(seen.hpiRequests).toContain('me')
      expect(seen.legacyPerformanceRequests).toEqual([])
      await expectFixtureHoldings(page)
    })

    test('Dashboard hero: the comparison follows vsBenchmark admission', async ({ page }) => {
      const seen = await installApp(page, await variant.hpi(), 'portfolio')
      await page.goto(new URL('/portfolio/me/dashboard', BASE_URL).href, {
        waitUntil: 'domcontentloaded',
      })
      const headline = page.getByTestId('dashboard-headline')
      await expect(headline).toBeVisible()
      if (variant.comparison === 'shown') {
        await expect(headline).not.toHaveText(CONSERVATIVE)
        // holdings 1.8% vs 0050 0.4%: the verdict must say the holdings ran ahead (a swapped pair flips it)
        await expect(headline).toHaveText(/跑得更快|直接超車/)
        await expect(page.getByTestId('dashboard-hero-comparison-basis')).toHaveText(
          '持股 vs 大盤（價格）｜大盤＝0050 價格報酬 截至 9/30'
        )
        const disclosures = page.getByTestId('dashboard-hero-disclosure')
        await expect(disclosures).toHaveText(DISCLOSURE_COPY)
        expect(
          await disclosures.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-token')))
        ).toEqual(DISCLOSURES)
      } else {
        await expect(headline).toHaveText(CONSERVATIVE)
        await expect(page.getByTestId('dashboard-hero-comparison-basis')).toHaveCount(0)
        await expect(page.getByTestId('dashboard-hero-disclosure')).toHaveCount(0)
        await expect(page.getByTestId('dashboard-headline-subcopy')).toHaveCount(0)
      }
      expect(seen.hpiRequests).toContain('me')
      expect(seen.legacyPerformanceRequests).toEqual([])
      await expectFixtureHoldings(page)
    })

    test('Daily print: the exported payload and the print page follow vsBenchmark admission', async ({
      page,
      context,
    }) => {
      const seen = await installApp(page, await variant.hpi(), 'portfolio')
      await page.goto(new URL('/portfolio/me/daily', BASE_URL).href, {
        waitUntil: 'domcontentloaded',
      })
      const exportButton = page.getByRole('button', { name: '輸出今日 PDF' })
      await expect(exportButton).toBeEnabled()
      const [printPage] = await Promise.all([context.waitForEvent('page'), exportButton.click()])
      await printPage.waitForLoadState('domcontentloaded')

      expect(seen.printPosts).toHaveLength(1)
      const posted = seen.printPosts[0].payload.holdingsPriceIndex
      const comparison = printPage.locator('[data-print-bind="hpi-comparison"]').first()
      if (variant.comparison === 'shown') {
        expect(posted).toMatchObject({
          status: 'admitted',
          latestDate: DAY,
          portfolioReturnPct: 1.8,
          benchmarkReturnPct: 0.4,
          diffPct: 1.4,
        })
        // the whole line, so a swapped pair (持股 +0.40%｜0050 +1.80%) cannot pass
        await expect(comparison).toHaveText('持股 +1.80%｜0050 +0.40%｜差 +1.40pp')
        await expect(printPage.locator('[data-print-bind="hpi-title"]').first()).toHaveText(
          '持股價格 vs 0050（未含股息／現金）'
        )
        await expect(printPage.locator('[data-print-bind="hpi-date"]').first()).toHaveText(
          '截至 9/30'
        )
        for (const [i, line] of DISCLOSURE_COPY.entries()) {
          await expect(
            printPage.locator(`[data-print-bind="hpi-disclosure-${i}"]`).first()
          ).toHaveText(line)
        }
      } else {
        expect(posted).toMatchObject({
          status: 'unavailable',
          reason: variant.printReason,
          portfolioReturnPct: null,
          benchmarkReturnPct: null,
          diffPct: null,
          disclosures: [],
        })
        await expect(comparison).toHaveText(variant.printCopy)
        await expect(printPage.locator('[data-print-bind="hpi-date"]').first()).toHaveText('')
        // a withheld comparison leaves no title and none of the four disclosure lines behind
        await expect(printPage.locator('[data-print-bind="hpi-title"]').first()).toHaveText('')
        for (let i = 0; i < 4; i += 1) {
          await expect(
            printPage.locator(`[data-print-bind="hpi-disclosure-${i}"]`).first()
          ).toHaveText('')
        }
      }
      expect(seen.hpiRequests).toContain('me')
      expect(seen.legacyPerformanceRequests).toEqual([])
      await expectFixtureHoldings(page)
    })
  })
}

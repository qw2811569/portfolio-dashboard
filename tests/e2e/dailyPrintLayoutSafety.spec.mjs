// @ts-check
import { expect, test } from '@playwright/test'
import { PORTFOLIO_BASE_URL } from './support/qaHelpers.mjs'

/**
 * §3.6.E2 layout safety stress · Codex R1 #1 must-fix.
 *
 * Plain selector lockdown (`tests/lib/dailyReportPrint.test.js`) proves
 * the CSS rules are present, but only a real browser engine can prove
 * the rules collectively keep the print page from overflowing under
 * worst-case seeded data (long industry name, HPI disclosure copy).
 *
 * Strategy:
 *   - load `daily-report-print.html?payloadKey=<uuid>` against a live
 *     deploy (jcv-dev VM by default; override with PORTFOLIO_BASE_URL).
 *   - emulate `print` media so layout matches the actual PDF compositor.
 *   - assert bounding boxes for `.ph` outer slots, `.ph .mid`, the
 *     section title, and the P2 KPI grid never overflow / overlap.
 *
 * The spec is NOT part of the `verify:local` chain (which uses vitest)
 * but is invokable with `npx playwright test tests/e2e/dailyPrintLayoutSafety.spec.mjs`
 * and is what Codex re-runs during VM verify.
 */

const PRINT_BASE_URL = process.env.DAILY_PRINT_BASE_URL || PORTFOLIO_BASE_URL.replace(/\/+$/, '')

const STRESS_BASE = {
  schemaVersion: 1,
  reportDate: '2026/05/07',
  portfolioName: '小奎主要投資組合 — Insider Compressed Long Edition',
  totalTodayPnl: 5170,
  totalVal: 1234567,
  holdingsCount: 5,
  portfolioReturnPct: 0.42,
  analysisStageLabel: '資料確認版',
  analysisStage: 't1-confirmed',
  topContributors: [{ code: '2330', name: '台灣積體電路製造股份有限公司', todayPnl: 4200 }],
  topHolding: {
    code: '2330',
    name: '台灣積體電路製造股份有限公司',
    value: 950000,
    weightPct: 76.95,
    industry: 'AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程',
  },
  industryAllocation: [
    {
      industry: 'AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程',
      value: 1190000,
      weightPct: 96.4,
      count: 2,
      todayPnl: 4110,
    },
    {
      industry: '航運（散裝 + 貨櫃 + 油輪）',
      value: 84500,
      weightPct: 6.8,
      count: 1,
      todayPnl: 450,
    },
    { industry: '金融（壽險 + 銀行 + 證券）', value: 50000, weightPct: 4, count: 1, todayPnl: 200 },
  ],
  changeSummary: { positiveCount: 3, negativeCount: 1, flatCount: 1, alertCount: 2 },
  changes: [
    {
      code: '2330',
      name: '台灣積體電路製造股份有限公司',
      changePct: 4.2,
      todayPnl: 4200,
      type: '股票',
      industry: 'AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程',
      value: 950000,
      weightPct: 76.95,
    },
  ],
  themeSections: [
    {
      id: 'ai_semi',
      title: 'AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程',
      groupContribution: 4110,
      groupReturnPct: 4.2,
      narrative:
        '今天 AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程 群 1 檔 · 群淨貢獻 +4,110。\n領頭: 台灣積體電路製造股份有限公司 +4.20%。',
      holdings: [
        {
          code: '2330',
          name: '台灣積體電路製造股份有限公司',
          industry: 'AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程',
          industryGroup: 'ai_semi',
          changePct: 4.2,
          todayPnl: 4200,
          cumulativePnl: 900000,
          daysHeld: null,
        },
      ],
    },
  ],
  viewMode: 'retail',
  holdingsPriceIndex: {
    status: 'admitted',
    reason: null,
    latestDate: '2026-05-07',
    previousDate: '2026-05-06',
    portfolioReturnPct: 0.61,
    benchmarkReturnPct: 0.4,
    diffPct: 0.21,
    excludedWarrantCount: 1,
    disclosures: [
      'price_return_only',
      'excludes_dividends_cash_and_flows',
      'excludes_warrants',
      'previous_close_rebalance',
    ],
  },
}

// Codex §3.6.E2 R2 #1 — `createdAtMs / expiresAtMs` MUST be evaluated
// at test runtime; a hardcoded epoch makes the payload stale once
// wall-clock time crosses the 15-minute TTL, which silently falls back
// to the static mockup and false-passes bbox assertions against
// `+0.61% · 跑贏大盤 0.21pp` instead of the seeded HPI disclosure copy.
function makeStressPayload() {
  const now = Date.now()
  return {
    ...STRESS_BASE,
    createdAtMs: now,
    expiresAtMs: now + 15 * 60_000,
  }
}

async function seedAndOpen(page, payload) {
  const key = `e2e-3-6-e2-${Date.now()}`
  await page.addInitScript(
    ({ storageKey, payloadValue }) => {
      window.localStorage.setItem(storageKey, JSON.stringify(payloadValue))
    },
    { storageKey: `pf-daily-print-payload-${key}`, payloadValue: payload }
  )
  await page.goto(`${PRINT_BASE_URL}/daily-report-print.html?payloadKey=${key}`, {
    waitUntil: 'domcontentloaded',
  })
  await page.waitForFunction(() => document.fonts?.status === 'loaded', null, { timeout: 8000 })
  await page.emulateMedia({ media: 'print' })
}

test.describe('§3.6.E2 daily print layout safety stress', () => {
  test('long industry name + HPI disclosure copy do not overflow the P2 + P3 layout', async ({
    page,
  }) => {
    await seedAndOpen(page, makeStressPayload())

    // Codex §3.6.E2 R2 #2 — guard that the seed actually flowed into
    // the renderer before bbox-asserting. A stale payload would fall
    // back to the static mockup and could pass the geometry checks
    // false-positive on shorter mockup copy.
    const seedConsumed = await page.evaluate(() => ({
      themeTitle: document.querySelector('[data-print-bind="theme-0-title"]')?.textContent ?? null,
      themeHeader:
        document.querySelector('[data-print-bind="theme-0-page-header"]')?.textContent ?? null,
    }))
    expect(seedConsumed.themeTitle).toContain('AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程')
    expect(seedConsumed.themeHeader).toContain('AI 伺服器 / 高速傳輸 / 散熱模組 / 先進製程')

    const result = await page.evaluate(() => {
      function bbox(sel, root = document) {
        const el = root.querySelector(sel)
        return el ? el.getBoundingClientRect() : null
      }
      // P3 (first content page after covers)
      const pages = Array.from(document.querySelectorAll('.page.is-content'))
      const p3 = pages[1] || pages[0]
      const p3Rect = p3?.getBoundingClientRect()
      const ph = p3?.querySelector('.ph')
      const phChildren = ph ? Array.from(ph.children).map((c) => c.getBoundingClientRect()) : []
      const sectionTitle = p3?.querySelector('h2.section-title')
      const sectionRect = sectionTitle?.getBoundingClientRect()
      // P2 KPI hero
      const heroRect = bbox('.p2-hero')
      const kpis = Array.from(document.querySelectorAll('.p2-hero .kpi')).map((k) =>
        k.getBoundingClientRect()
      )
      const kpiSubRect = bbox('[data-print-bind="kpi-today-pnl-sub"]')
      return {
        p3: p3Rect && { left: p3Rect.left, right: p3Rect.right, width: p3Rect.width },
        phChildren: phChildren.map((r) => ({ left: r.left, right: r.right, width: r.width })),
        sectionRect: sectionRect && {
          left: sectionRect.left,
          right: sectionRect.right,
          width: sectionRect.width,
        },
        hero: heroRect && { left: heroRect.left, right: heroRect.right, width: heroRect.width },
        kpis: kpis.map((r) => ({ left: r.left, right: r.right, width: r.width })),
        kpiSubText:
          document.querySelector('[data-print-bind="kpi-today-pnl-sub"]')?.textContent ?? null,
        hpiComparison:
          document.querySelector('[data-print-bind="hpi-comparison"]')?.textContent ?? null,
        hpiDisclosures: Array.from(
          { length: 4 },
          (_, i) =>
            document.querySelector(`[data-print-bind="hpi-disclosure-${i}"]`)?.textContent ?? ''
        ),
      }
    })

    // Hero never expands past page width (3-column grid stays inside).
    expect(result.hero?.width).toBeLessThanOrEqual(result.p3.width + 1)
    // KPI columns never overlap (left of column N+1 >= right of column N).
    for (let i = 1; i < result.kpis.length; i += 1) {
      expect(result.kpis[i].left).toBeGreaterThanOrEqual(result.kpis[i - 1].right - 0.5)
    }
    // KPI sub stays portfolio-only while HPI comparison + disclosures render in their own section.
    expect(result.kpiSubText).toBe('+0.42%')
    expect(result.hpiComparison).toBe('持股 +0.61%｜0050 +0.40%｜差 +0.21pp')
    expect(result.hpiDisclosures).toEqual([
      '只看持股價格',
      '不含股息、現金與入出金',
      '權證 1 檔不計入',
      '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
    ])
    // Section title never extends past page right edge (max-width + word-break).
    expect(result.sectionRect?.right).toBeLessThanOrEqual(result.p3.right + 1)
    // .ph header outer slots (date + page-num) maintain non-zero width
    // — ellipsis fallback on .mid must not crush them.
    expect(result.phChildren[0]?.width).toBeGreaterThan(0)
    expect(result.phChildren[result.phChildren.length - 1]?.width).toBeGreaterThan(0)
    // .mid never expands past the page either (overflow:hidden + ellipsis).
    expect(result.phChildren[1]?.right).toBeLessThanOrEqual(result.p3.right + 1)
  })
})

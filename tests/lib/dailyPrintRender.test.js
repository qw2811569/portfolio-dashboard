// @vitest-environment jsdom
// @ts-check

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'

/**
 * The renderer is loaded as a side-effecting `<script>` inside
 * `public/daily-print-render.js`. CommonJS export is wired at the
 * bottom of the file so this test can `require()` it directly.
 */
let renderDailyPrint

beforeEach(async () => {
  // Reset module + DOM each test so renderer's `window.renderDailyPrint`
  // attaches fresh and we don't carry mutations across cases.
  document.body.innerHTML = ''
  delete window.renderDailyPrint
  // Re-import via cache-bust query param so the IIFE re-runs.
  const mod = await import('../../public/daily-print-render.js?cache=' + Date.now())
  renderDailyPrint =
    (mod && mod.renderDailyPrint) || (mod && mod.default && mod.default.renderDailyPrint)
  if (!renderDailyPrint) renderDailyPrint = window.renderDailyPrint
})

afterEach(() => {
  document.body.innerHTML = ''
  delete window.renderDailyPrint
})

function seedDomWithThemes() {
  document.body.innerHTML = `
    <span data-print-bind="cover-toolbar-meta">--</span>
    <span data-print-bind="kpi-today-pnl">--</span>
    <span data-print-bind="kpi-today-pnl-sub">--</span>
    <span data-print-bind="hpi-title"></span><span data-print-bind="hpi-comparison"></span><span data-print-bind="hpi-date"></span><span data-print-bind="hpi-disclosure-0"></span><span data-print-bind="hpi-disclosure-1"></span><span data-print-bind="hpi-disclosure-2"></span><span data-print-bind="hpi-disclosure-3"></span>
    <span data-print-bind="kpi-top-contrib-code">--</span>
    <span data-print-bind="kpi-top-contrib-sub">--</span>
    <span data-print-bind="kpi-total-val">--</span>
    <span data-print-bind="kpi-total-val-sub">--</span>
    <span data-print-bind="stat-top-concentration">--</span>
    <span data-print-bind="stat-top-concentration-sub">--</span>
    <span data-print-bind="stat-holdings-count">--</span>
    <span data-print-bind="stat-portfolio-return">--</span>
    <span data-print-bind="stat-change-counts">--</span>
    <span data-print-bind="portfolio-name">--</span>
    <span data-print-bind="analysis-stage-label">--</span>
    <section class="page">
      <span data-print-bind="theme-0-page-header" class="mid">§ 2.1 · the AI current</span>
      <div data-print-list="theme-section"><div class="mockup-old">2330 mockup</div></div>
    </section>
    <section class="page">
      <span data-print-bind="theme-1-page-header" class="mid">§ 2.2 · the downstream current</span>
      <div data-print-list="theme-section"><div class="mockup-old">3017 mockup</div></div>
    </section>
    <section class="page">
      <span data-print-bind="theme-2-page-header" class="mid">§ 2.3 · the banks current</span>
      <div data-print-list="theme-section"><div class="mockup-old">2891 mockup</div></div>
    </section>
    <span class="roll-call-title" data-print-bind="roll-call-title">--</span>
    <div data-print-list="roll-call-rows"></div>
    <div class="p8-editor" data-print-bind="p8-editor-reflection">mockup editor reflection</div>
    <div class="p8-checks" data-print-list="p8-checks-list">
      <div class="p8-check"><span class="ticker">3017</span></div>
    </div>
    <div class="p8-accountability" data-print-bind="p8-accountability-summary">mockup accountability</div>
  `
}

function seedDom() {
  document.body.innerHTML = `
    <span data-print-bind="cover-toolbar-meta">收盤分析 · 2025.04.28（一）</span>
    <span data-print-bind="cover-spine">MON · 28 IV MMXXV</span>
    <span data-print-bind="cover-bigdate">2025.04.28</span>
    <span data-print-bind="cover-day">28</span>
    <span data-print-bind="cover-ym">2025 · IV · MON</span>
    <span data-print-bind="cover-colophon">Mon · 28 Apr · MMXXV</span>
    <span data-print-bind="page-header-date">28 · IV · MMXXV</span>
    <span data-print-bind="page-header-date">28 · IV · MMXXV</span>
    <span data-print-bind="page-header-date">28 · IV · MMXXV</span>
    <span data-print-bind="kpi-today-pnl">+0</span>
    <span data-print-bind="kpi-today-pnl-sub">--</span>
    <span data-print-bind="hpi-title"></span><span data-print-bind="hpi-comparison"></span><span data-print-bind="hpi-date"></span><span data-print-bind="hpi-disclosure-0"></span><span data-print-bind="hpi-disclosure-1"></span><span data-print-bind="hpi-disclosure-2"></span><span data-print-bind="hpi-disclosure-3"></span>
    <span data-print-bind="kpi-top-contrib-code">--</span>
    <span data-print-bind="kpi-top-contrib-sub">--</span>
    <span data-print-bind="kpi-total-val">0</span>
    <span data-print-bind="kpi-total-val-sub">0 檔</span>
    <span data-print-bind="stat-top-concentration">0%</span>
    <span data-print-bind="stat-top-concentration-sub">--</span>
    <span data-print-bind="stat-holdings-count">0</span>
    <span data-print-bind="stat-portfolio-return">--</span>
    <span data-print-bind="stat-change-counts">--</span>
    <span data-print-bind="portfolio-name">--</span>
    <span data-print-bind="analysis-stage-label">--</span>
    <span class="roll-call-title" data-print-bind="roll-call-title">--</span>
    <div data-print-list="roll-call-rows"><div class="industry-row mockup-fallback">2330 fallback</div></div>
    <div class="p6-cumulative">5 日累積 mockup</div>
    <div class="p7-industry-legend">產業 legend mockup</div>
  `
}

const SAMPLE_PAYLOAD = {
  schemaVersion: 1,
  expiresAtMs: Date.now() + 60 * 60_000,
  reportDate: '2026/05/07',
  reportTime: '15:00',
  portfolioName: '小奎主要投資',
  totalTodayPnl: 5170,
  totalVal: 1234567,
  holdingsCount: 5,
  portfolioReturnPct: 0.4187,
  analysisStageLabel: '資料確認版',
  topContributors: [{ code: '2330', name: '台積電', todayPnl: 4200 }],
  topHolding: {
    code: '2330',
    name: '台積電',
    value: 950000,
    weightPct: 76.95,
    industry: '半導體',
  },
  industryAllocation: [
    { industry: '半導體', value: 1190000, weightPct: 96.4, count: 2, todayPnl: 4110 },
  ],
  changeSummary: { positiveCount: 3, negativeCount: 1, flatCount: 1, alertCount: 2 },
  changes: [
    {
      code: '2330',
      name: '台積電',
      changePct: 4.2,
      todayPnl: 4200,
      type: '股票',
      industry: '半導體',
    },
    {
      code: '2454',
      name: '聯發科',
      changePct: -3.5,
      todayPnl: -90,
      type: '股票',
      industry: '半導體',
    },
  ],
  viewMode: 'retail',
}

function makeThemeSection(id, title, overrides = {}) {
  return {
    id,
    title,
    groupContribution: overrides.groupContribution ?? 0,
    groupReturnPct: overrides.groupReturnPct ?? 0,
    narrative:
      overrides.narrative ??
      `今天 ${title} 群 ${(overrides.holdings || []).length} 檔 · 群淨貢獻 +0。\n群平均報酬 +0.00%。`,
    holdings: overrides.holdings || [],
    ...overrides,
  }
}

const BLANK_FORBIDDEN_COPY = ['mockup', '2330 fallback', '台積電', '晟銘電', '華星光']

function seedDomWithBlankLeakFixtures() {
  seedDom()
  const sample = document.createElement('div')
  sample.textContent = '晟銘電 華星光 台積電 mockup 2330 fallback'
  document.body.appendChild(sample)
}

function expectBlankStateWithoutSampleLeakage() {
  const text = document.body.textContent || ''
  expect(document.querySelector('.daily-print-blank')).not.toBeNull()
  expect(text).toContain('今日分析未完成')
  BLANK_FORBIDDEN_COPY.forEach((copy) => {
    expect(text).not.toContain(copy)
  })
}

describe('public/daily-print-render.js · §3.6.B renderer', () => {
  it('renders blank state when payload is missing, wrong schemaVersion, or expired', () => {
    seedDomWithBlankLeakFixtures()
    renderDailyPrint(null)
    expectBlankStateWithoutSampleLeakage()
    expect(document.querySelector('.p6-cumulative')).toBeNull()

    seedDomWithBlankLeakFixtures()
    renderDailyPrint({ schemaVersion: 99 })
    expectBlankStateWithoutSampleLeakage()
    expect(document.querySelector('[data-print-list="roll-call-rows"]')).toBeNull()

    seedDomWithBlankLeakFixtures()
    renderDailyPrint({ ...SAMPLE_PAYLOAD, expiresAtMs: Date.now() - 1 })
    expect(document.querySelector('.daily-print-blank')).not.toBeNull()
    expect(document.body.textContent).toContain('這個列印頁過期了，回收盤分析再按一次輸出 PDF')
    BLANK_FORBIDDEN_COPY.forEach((copy) => {
      expect(document.body.textContent || '').not.toContain(copy)
    })
  })

  it('binds every cover/header date surface from `reportDate` (Codex R0 #5)', () => {
    seedDom()
    renderDailyPrint(SAMPLE_PAYLOAD)

    expect(document.querySelector('[data-print-bind="cover-toolbar-meta"]').textContent).toBe(
      '收盤分析 · 2026.05.07（四）'
    )
    expect(document.querySelector('[data-print-bind="cover-bigdate"]').textContent).toBe(
      '2026.\n05.07'
    )
    // R2 #3 — bigdate gets `white-space: pre-line` so the `\n` actually
    // renders as a visual line break (matches mockup `<br/>`).
    expect(document.querySelector('[data-print-bind="cover-bigdate"]').style.whiteSpace).toBe(
      'pre-line'
    )
    expect(document.querySelector('[data-print-bind="cover-day"]').textContent).toBe('7')
    expect(document.querySelector('[data-print-bind="cover-ym"]').textContent).toBe(
      '2026 · V · THU'
    )
    // R2 #2 — `MMXXVI` not `MMXXV` for 2026.
    expect(document.querySelector('[data-print-bind="cover-spine"]').textContent).toBe(
      'THU · 7 V MMXXVI'
    )
    expect(document.querySelector('[data-print-bind="cover-colophon"]').textContent).toBe(
      'Thu · 7 May · MMXXVI'
    )

    // querySelectorAll — every page-header-date span gets the same date
    const headers = document.querySelectorAll('[data-print-bind="page-header-date"]')
    expect(headers).toHaveLength(3)
    headers.forEach((el) => {
      expect(el.textContent).toBe('7 · V · MMXXVI')
    })
  })

  it('renders P2 KPIs from totalTodayPnl / topContributors / totalVal', () => {
    seedDom()
    renderDailyPrint(SAMPLE_PAYLOAD)

    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('+5,170')
    expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toBe(
      '+0.42%'
    )
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-code"]').textContent).toBe(
      '2330'
    )
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toContain(
      '台積電'
    )
    expect(document.querySelector('[data-print-bind="kpi-total-val"]').textContent).toBe(
      '1,234,567'
    )
    expect(document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent).toContain(
      '5 檔'
    )
    expect(document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent).toContain(
      '3 漲'
    )
  })

  it('marks quick PDF payloads with body class and stage label', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      isQuickPdf: true,
      analysisStageLabel: '收盤快版',
    })

    expect(document.body.classList.contains('print-quick')).toBe(true)
    expect(document.querySelector('[data-print-bind="analysis-stage-label"]').textContent).toBe(
      '收盤快版 · 快版'
    )
  })

  it.each(['admitted', 'unavailable', 'timeout', 'error', 'report_date_mismatch'])(
    'renders HPI %s in its own comparison section and keeps KPI portfolio-only',
    (kind) => {
      seedDom()
      const hpi =
        kind === 'admitted'
          ? {
              status: 'admitted',
              reason: null,
              latestDate: '2026-05-07',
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
            }
          : { status: kind === 'report_date_mismatch' ? 'unavailable' : kind, reason: kind }
      renderDailyPrint({ ...SAMPLE_PAYLOAD, holdingsPriceIndex: hpi })
      const sub = document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent
      const comparison = document.querySelector('[data-print-bind="hpi-comparison"]').textContent
      expect(sub).toBe('+0.42%')
      expect(sub).not.toContain('0050')
      if (kind === 'admitted') {
        expect(document.querySelector('[data-print-bind="hpi-title"]').textContent).toBe(
          '持股價格 vs 0050（未含股息／現金）'
        )
        expect(comparison).toBe('持股 +0.61%｜0050 +0.40%｜差 +0.21pp')
        expect(document.querySelector('[data-print-bind="hpi-date"]').textContent).toBe('截至 5/7')
        expect(
          Array.from(
            { length: 4 },
            (_, i) => document.querySelector(`[data-print-bind="hpi-disclosure-${i}"]`).textContent
          )
        ).toEqual([
          '只看持股價格',
          '不含股息、現金與入出金',
          '權證 1 檔不計入',
          '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
        ])
      } else {
        expect(comparison).toBe(
          kind === 'report_date_mismatch'
            ? '持股 vs 0050：這份日報的日期與可核對的價格比較日期不同，不列入。'
            : '持股 vs 0050：列印當下尚無可核對的價格比較。'
        )
        expect(document.querySelector('[data-print-bind="hpi-disclosure-0"]').textContent).toBe('')
        expect(comparison).not.toMatch(/跑贏|落後|同步於|pp/)
      }
    }
  )

  it('renders P6 stat blocks from topHolding / changeSummary / portfolioReturnPct', () => {
    seedDom()
    renderDailyPrint(SAMPLE_PAYLOAD)

    expect(document.querySelector('[data-print-bind="stat-top-concentration"]').textContent).toBe(
      '77%'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration-sub"]').textContent
    ).toContain('台積電')
    expect(document.querySelector('[data-print-bind="stat-holdings-count"]').textContent).toBe('5')
    expect(document.querySelector('[data-print-bind="stat-portfolio-return"]').textContent).toBe(
      '+0.42%'
    )
    expect(document.querySelector('[data-print-bind="stat-change-counts"]').textContent).toBe(
      '3 漲 1 跌 1 持平'
    )
  })

  it('renders P7 roll call rows from real changes — replaces mockup fallback', () => {
    seedDom()
    renderDailyPrint(SAMPLE_PAYLOAD)

    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    expect(rollCall).not.toBeNull()
    expect(rollCall.querySelector('.mockup-fallback')).toBeNull()
    const rows = rollCall.querySelectorAll('.industry-row')
    expect(rows).toHaveLength(2)
    expect(rows[0].querySelector('.code').textContent).toBe('2330')
    expect(rows[0].querySelector('.name').textContent).toBe('台積電')
    expect(rows[0].querySelector('.pct').textContent).toBe('+4.20%')
    expect(rows[0].querySelector('.contri').textContent).toBe('+4,200')
    expect(rows[0].querySelector('.cum').textContent).toBe('—')
    expect(rows[0].querySelector('.days').textContent).toBe('—')
    expect(rows[0].querySelector('.pct').classList.contains('pos')).toBe(true)
    expect(rows[1].querySelector('.pct').classList.contains('neg')).toBe(true)

    // Title rebinds to actual count
    expect(document.querySelector('[data-print-bind="roll-call-title"]').textContent).toBe(
      '2 檔的今日成績'
    )
  })

  it('groups P7 rollCallRows by canonical 4-bucket order with count and today total', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      rollCallRows: [
        {
          code: '2330',
          name: '台積電',
          industry: 'IC 設計',
          industryGroup: 'ai_semi',
          changePct: 1.1,
          todayPnl: 100,
          cumulativePnl: 1000,
          daysHeld: null,
        },
        {
          code: '3017',
          name: '奇鋐科技長名稱測試',
          industry: '散熱',
          industryGroup: 'semi_downstream',
          changePct: -2.2,
          todayPnl: -200,
          cumulativePnl: -3000,
          daysHeld: 95,
        },
        {
          code: '2881',
          name: '富邦金',
          industry: '金融',
          industryGroup: 'finance',
          changePct: null,
          todayPnl: null,
          cumulativePnl: 500,
          daysHeld: null,
        },
        {
          code: '2603',
          name: '長榮',
          industry: '航運',
          industryGroup: 'other',
          changePct: 0,
          todayPnl: 0,
          cumulativePnl: null,
          daysHeld: null,
        },
      ],
    })

    const groups = Array.from(
      document.querySelectorAll('[data-print-list="roll-call-rows"] .industry-group')
    )
    expect(
      groups.map((group) => group.querySelector('h3.industry-header .name').textContent)
    ).toEqual(['AI · 半導體', '半導體下游', '金融', '其他'])
    expect(groups[0].querySelector('.industry-header .sum').textContent).toBe(
      '1 檔 · 今日合計 +100'
    )
    expect(groups[1].querySelector('.industry-header .sum').textContent).toBe(
      '1 檔 · 今日合計 -200'
    )
    const firstRow = groups[0].querySelector('.industry-row')
    expect(firstRow.querySelector('.contri').classList.contains('pos')).toBe(true)
    expect(firstRow.querySelector('.cum').classList.contains('pos')).toBe(true)
    const downstreamRow = groups[1].querySelector('.industry-row')
    expect(downstreamRow.querySelector('.contri').classList.contains('neg')).toBe(true)
    expect(downstreamRow.querySelector('.cum').classList.contains('neg')).toBe(true)
    expect(downstreamRow.querySelector('.days').textContent).toBe('95d')
    const financeRow = groups[2].querySelector('.industry-row')
    expect(financeRow.querySelector('.pct').textContent).toBe('—')
    expect(financeRow.querySelector('.contri').textContent).toBe('—')
    expect(financeRow.querySelector('.days').textContent).toBe('—')
    expect(groups[3].querySelector('.industry-row .cum').textContent).toBe('—')
  })

  it('compressed mode keeps the cover + aggregate but blanks per-stock + roll call + hides .compressed-hide blocks (Codex C2 R1 #1)', () => {
    seedDom()
    // Add a P3-style mockup section that should be hidden in compressed mode
    const p3 = document.createElement('section')
    p3.className = 'page is-content compressed-hide'
    p3.dataset.testid = 'mockup-p3'
    p3.innerHTML = '<div class="stock-card">2330 台積電</div>'
    document.body.appendChild(p3)
    const p8q = document.createElement('div')
    p8q.className = 'p8-question compressed-hide'
    p8q.textContent = '台積電 mockup quote'
    document.body.appendChild(p8q)

    renderDailyPrint({ ...SAMPLE_PAYLOAD, viewMode: 'insider-compressed', changes: [] })

    expect(document.body.classList.contains('print-compressed')).toBe(true)
    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('+5,170')
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-code"]').textContent).toBe(
      '--'
    )
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toContain(
      '合規壓縮'
    )
    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    expect(rollCall.querySelector('.mockup-fallback')).toBeNull() // mockup fallback erased
    expect(rollCall.textContent).toContain('今日無持倉異動')
    expect(document.querySelector('.p6-cumulative').style.display).toBe('none')
    expect(document.querySelector('.p7-industry-legend').style.display).toBe('none')
    expect(document.querySelector('.roll-call-title').style.display).toBe('none')

    // Body class engages the `.compressed-hide` CSS rule. jsdom does not
    // run real CSS layout, so we assert the marker class instead of
    // computed display:none — the rule itself is locked by the static
    // `daily-report-print.html` test (`body.print-compressed
    // .compressed-hide { display: none !important; }`).
    expect(p3.classList.contains('compressed-hide')).toBe(true)
    expect(p8q.classList.contains('compressed-hide')).toBe(true)
  })

  it('renders for retail does NOT add the `print-compressed` body class', () => {
    seedDom()
    renderDailyPrint(SAMPLE_PAYLOAD)
    expect(document.body.classList.contains('print-compressed')).toBe(false)
  })

  it('keeps HPI comparison in compressed mode without adding benchmark to the KPI', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      viewMode: 'insider-compressed',
      changes: [],
      holdingsPriceIndex: { status: 'timeout', reason: 'timeout' },
    })
    expect(document.body.classList.contains('print-compressed')).toBe(true)
    expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toBe(
      '+0.42%'
    )
    expect(document.querySelector('[data-print-bind="hpi-comparison"]').textContent).toContain(
      '尚無可核對'
    )
  })

  it('roman year is computed dynamically across decades (Codex C2 R1 #2)', () => {
    seedDom()
    renderDailyPrint({ ...SAMPLE_PAYLOAD, reportDate: '2025/01/01' })
    expect(document.querySelector('[data-print-bind="cover-spine"]').textContent).toContain('MMXXV')
    expect(document.querySelector('[data-print-bind="cover-spine"]').textContent).not.toContain(
      'MMXXVI'
    )
    seedDom()
    renderDailyPrint({ ...SAMPLE_PAYLOAD, reportDate: '2030/12/31' })
    expect(document.querySelector('[data-print-bind="cover-spine"]').textContent).toContain('MMXXX')
  })

  it('§3.6.C P3-P5 themes render from payload.themeSections[0..2]', () => {
    seedDomWithThemes()
    const themedPayload = {
      ...SAMPLE_PAYLOAD,
      themeSections: [
        makeThemeSection('ai_semi', 'AI · 半導體', {
          groupContribution: 4110,
          groupReturnPct: 4.04,
          narrative:
            '今天 AI · 半導體 群 2 檔 · 群淨貢獻 +4,110。\n領頭: 台積電 +4.20%; 拖累: 聯發科 -3.50%。',
          holdings: [
            {
              code: '2454',
              name: '聯發科',
              changePct: -3.5,
              todayPnl: -90,
              cumulativePnl: -12000,
            },
            {
              code: '2330',
              name: '台積電',
              changePct: 4.2,
              todayPnl: 4200,
              cumulativePnl: 9000,
            },
          ],
        }),
        makeThemeSection('semi_downstream', '半導體下游', {
          groupContribution: -200,
          groupReturnPct: -2.2,
          narrative: '半導體下游今天由散熱股拖累。',
          holdings: [
            {
              code: '3017',
              name: '奇鋐',
              changePct: -2.2,
              todayPnl: -200,
              cumulativePnl: -5000,
            },
          ],
        }),
        makeThemeSection('finance', '金融', {
          groupContribution: 610,
          groupReturnPct: 1.2,
          narrative: '金融今天由富邦金撐住。',
          holdings: [
            {
              code: '2881',
              name: '富邦金',
              changePct: 1.2,
              todayPnl: 610,
              cumulativePnl: 2500,
            },
          ],
        }),
      ],
    }
    renderDailyPrint(themedPayload)

    expect(document.querySelector('[data-print-bind="theme-0-title"]').textContent).toBe(
      'AI · 半導體'
    )
    expect(document.querySelector('[data-print-bind="theme-1-title"]').textContent).toBe(
      '半導體下游'
    )
    expect(document.querySelector('[data-print-bind="theme-2-title"]').textContent).toBe('金融')

    // Theme cards rebuild from section.holdings — mockup wiped. Ordering
    // is by abs(cumulativePnl), so 2454 appears before larger todayPnl 2330.
    const theme0Container = document.querySelector('[data-print-list="theme-0-cards"]')
    expect(theme0Container.querySelector('.mockup-old')).toBeNull()
    const theme0Cards = theme0Container.querySelectorAll('.stock-card')
    expect(theme0Cards).toHaveLength(2)
    expect(theme0Cards[0].querySelector('.code').textContent).toBe('2454')
    expect(theme0Cards[0].querySelector('.contri').textContent).toBe('-90')
    expect(theme0Cards[0].querySelector('.contri').classList.contains('neg')).toBe(true)
    expect(theme0Cards[0].querySelector('.meta').textContent).toContain('累積 -12,000')
    expect(theme0Cards[1].querySelector('.code').textContent).toBe('2330')
    expect(theme0Cards[1].querySelector('.contri').textContent).toBe('+4,200')
    expect(theme0Cards[0].querySelector('.meta').textContent).not.toContain('HELD')

    // Narrative is payload text, and pull quote falls back to its first sentence.
    const theme0Page = document.querySelector('[data-print-bind="theme-0-title"]').closest('.page')
    const theme0Prose = theme0Page.textContent
    expect(theme0Prose).toContain('今天 AI · 半導體 群 2 檔 · 群淨貢獻 +4,110')
    expect(theme0Prose).toContain('領頭: 台積電 +4.20%; 拖累: 聯發科 -3.50%')
    expect(theme0Prose).toContain('「今天 AI · 半導體 群 2 檔 · 群淨貢獻 +4,110。」')
    expect(theme0Prose).toContain('群淨貢獻+4,110')
    expect(theme0Prose).toContain('群平均報酬+4.04%')

    expect(document.querySelector('[data-print-bind="theme-0-num"]').textContent).toBe('§ 2.1')
    expect(document.querySelector('[data-print-bind="theme-1-num"]').textContent).toBe('§ 2.2')
    expect(document.querySelector('[data-print-bind="theme-2-num"]').textContent).toBe('§ 2.3')
    expect(document.querySelector('[data-print-bind="theme-0-page-header"]').textContent).toBe(
      '§ 2.1 · AI · 半導體'
    )
    expect(document.querySelector('[data-print-bind="theme-1-page-header"]').textContent).toBe(
      '§ 2.2 · 半導體下游'
    )
    expect(document.querySelector('[data-print-bind="theme-2-page-header"]').textContent).toBe(
      '§ 2.3 · 金融'
    )
    // V6: internal group IDs must not appear in theme subtitles
    const theme0Kicker = document.querySelector('[data-print-bind="theme-0-zh-en"]').textContent
    const theme1Kicker = document.querySelector('[data-print-bind="theme-1-zh-en"]').textContent
    expect(theme0Kicker).toBe('2 holdings · today +4,110')
    expect(theme1Kicker).toBe('1 holdings · today -200')
    expect(theme0Kicker).not.toMatch(/ai_semi|_/)
    expect(theme1Kicker).not.toMatch(/semi_downstream|_/)
    expect(document.body.textContent).not.toMatch(/mockup AI|the AI current|法說會|摩根|央行/)
    expect(document.body.textContent).not.toMatch(/NaN|undefined/)
  })

  it('§3.6.C P3-P5 theme card sort deprioritizes holdings with missing today data (regression PDF #411)', () => {
    // 2026-06-09 dogfood report on jcv-dev: §2.2 半導體下游 highest-cumulative
    // warrant (702157 華星光 +26,840 cum) had `todayPnl=null` because FinMind
    // close-price had not arrived yet. The card sort used cumulative magnitude
    // only, so 702157 took the top-3 lead slot and rendered "—" as the page's
    // headline contribution number, hiding the real top contributors of the
    // day. Fix sorts holdings with available today data first; missing-today
    // rows still appear if the group has fewer than 3 with today data, but
    // they don't claim the headline slot.
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      themeSections: [
        makeThemeSection('semi_downstream', '半導體下游', {
          groupContribution: -370,
          groupReturnPct: -2.6,
          narrative: '半導體下游今天由台達電與華通拖累。',
          holdings: [
            {
              code: '702157',
              name: '華星光元大58購',
              changePct: null,
              todayPnl: null,
              cumulativePnl: 26840,
            },
            {
              code: '2308',
              name: '台達電',
              changePct: -1.96,
              todayPnl: -90,
              cumulativePnl: 2255,
            },
            {
              code: '2313',
              name: '華通',
              changePct: -2.7,
              todayPnl: -280,
              cumulativePnl: 3540,
            },
          ],
        }),
      ],
    })

    const cards = document.querySelectorAll('[data-print-list="theme-0-cards"] .stock-card')
    expect(cards).toHaveLength(3)
    // 2313 華通 has the largest abs(cumulativePnl) among holdings with today data
    expect(cards[0].querySelector('.code').textContent).toBe('2313')
    // 2308 台達電 next
    expect(cards[1].querySelector('.code').textContent).toBe('2308')
    // 702157 ranked last despite +26,840 cum because todayPnl is null
    expect(cards[2].querySelector('.code').textContent).toBe('702157')
    // The headline contri slot of the leading card is NOT a dash anymore
    expect(cards[0].querySelector('.contri').textContent).toBe('-280')
    expect(cards[0].querySelector('.contri').textContent).not.toBe('—')
  })

  it('§3.6.C P3-P5 themes — fewer than 3 themeSections keeps balanced empty pages', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      themeSections: [
        makeThemeSection('ai_semi', 'AI · 半導體', {
          groupContribution: 4110,
          groupReturnPct: 4.2,
          narrative: '今天 AI · 半導體 群 1 檔 · 群淨貢獻 +4,110。',
          holdings: [
            {
              code: '2330',
              name: '台積電',
              changePct: 4.2,
              todayPnl: 4200,
              cumulativePnl: 9000,
            },
          ],
        }),
      ],
    })

    expect(document.querySelector('[data-print-bind="theme-0-title"]').textContent).toBe(
      'AI · 半導體'
    )
    expect(document.querySelector('[data-print-bind="theme-1-title"]').textContent).toBe(
      '今日無顯著主題'
    )
    expect(document.querySelector('[data-print-bind="theme-2-title"]').textContent).toBe(
      '今日無顯著主題'
    )
    const theme1Container = document.querySelector('[data-print-list="theme-1-cards"]')
    expect(theme1Container).not.toBeNull()
    expect(theme1Container.textContent).toContain('今天沒有更多顯著主題')
    const theme1Page = document.querySelector('[data-print-bind="theme-1-title"]').closest('.page')
    expect(theme1Page.textContent).toContain('今天沒有足夠的產業資料可產生章節導語')
    expect(theme1Page.textContent).toContain('「無可引用的主題摘要」')
    expect(theme1Page.textContent).toContain('持股0 檔')

    expect(document.querySelector('[data-print-bind="theme-1-num"]').textContent).toBe('§ 2.2')
    expect(document.querySelector('[data-print-bind="theme-2-num"]').textContent).toBe('§ 2.3')
    expect(document.querySelector('[data-print-bind="theme-1-page-header"]').textContent).toBe(
      '§ 2.2 · 留白'
    )
    expect(document.querySelector('[data-print-bind="theme-2-page-header"]').textContent).toBe(
      '§ 2.3 · 留白'
    )
    expect(
      document.querySelector('[data-print-bind="theme-1-page-header"]').textContent
    ).not.toContain('the downstream current')
    expect(
      document.querySelector('[data-print-bind="theme-2-page-header"]').textContent
    ).not.toContain('the banks current')
    expect(document.body.textContent).not.toMatch(/NaN|undefined/)
  })

  it('§3.6.C P8 — fact-only checks + v3 PR-G three-section editor / tomorrow / accountability', () => {
    seedDomWithThemes()
    renderDailyPrint(SAMPLE_PAYLOAD)

    // PR-G renamed `p8-lead` → `p8-editor-reflection` and split the
    // single「明日之問」 surface into three sections (編輯反思 / 明日
    // 預告 / 課責記錄). The mockup's invented stress assumption ("1.5%
    // 回吐") must no longer appear in any P8 surface.
    const editor = document.querySelector('[data-print-bind="p8-editor-reflection"]')
    expect(editor).not.toBeNull()
    expect(editor.textContent).not.toContain('1.5%')
    expect(editor.textContent).not.toContain('回吐')
    // Falls back to a derived line about the top contributor when the
    // payload has no aiInsight body.
    expect(editor.textContent).toContain('台積電')
    expect(editor.textContent).toContain('+4,200')

    const checks = document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check')
    expect(checks.length).toBeGreaterThan(0)
    expect(checks[0].querySelector('.t').textContent).toContain('台積電')
    expect(checks[0].querySelector('.t').textContent).toMatch(
      /貢獻最大|拖累最大|波動超過|順風|逆風/
    )
    expect(checks[0].querySelector('.ticker').textContent).toBe('2330')

    // Sprint 3 commit 6 — accountability now reads `payload.accountability`
    // built from analysisHistory. Without history, surface「資料累積中」
    // copy honestly rather than a fabricated number.
    const accountability = document.querySelector('[data-print-bind="p8-accountability-summary"]')
    expect(accountability).not.toBeNull()
    expect(accountability.textContent).toContain('資料累積中')
    expect(accountability.textContent).not.toMatch(/\d+%/)
  })

  it('§3.6.C P8 — accountability still writes when changes is empty (Codex PR-G R1 #1)', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [],
    })

    // Even with no changes (tomorrow-list early-return path), the
    // accountability surface must still be written by the renderer —
    // not left as the seeded mockup text.
    const accountability = document.querySelector('[data-print-bind="p8-accountability-summary"]')
    expect(accountability).not.toBeNull()
    expect(accountability.textContent).toContain('資料累積中')
    expect(accountability.textContent).not.toContain('mockup accountability')
  })

  it('§3.6.C P8 — accountability surfaces 7d/30d hit rate when digest plumbed', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      accountability: {
        pastDays: [
          { date: '2026-05-09', predicted: 3, actual: 2, correct: true },
          { date: '2026-05-08', predicted: 1, actual: 1, correct: true },
          { date: '2026-05-07', predicted: 2, actual: 0, correct: false },
          { date: '2026-05-06', predicted: 0, actual: 0, correct: null },
          { date: '2026-05-05', predicted: 0, actual: 0, correct: null },
          { date: '2026-05-04', predicted: 0, actual: 0, correct: null },
          { date: '2026-05-03', predicted: 0, actual: 0, correct: null },
          { date: '2026-04-30', predicted: 1, actual: 1, correct: true },
        ],
        hitRate7d: 50,
        hitRate30d: 60,
        streakCorrect: 2,
      },
    })

    const accountability = document.querySelector('[data-print-bind="p8-accountability-summary"]')
    expect(accountability).not.toBeNull()
    expect(accountability.textContent).toContain('7 日命中率 50%')
    expect(accountability.textContent).toContain('30 日 60%')
    expect(accountability.textContent).toContain('連續命中 2 日')
    // The per-day count summarizes the recent 7-day window, not every
    // older day carried for the 30-day digest.
    expect(accountability.textContent).toContain('近 7 日 2/3 日達標')
  })

  it('§3.6.C P8 tag taxonomy is exactly the documented enum (Codex C R1 #6)', () => {
    seedDomWithThemes()
    // Two changes: rank 0 = top contributor (alert >3%), rank 1 = pos < 3%
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [
        {
          code: '2330',
          name: '台積電',
          changePct: 4.2,
          todayPnl: 4200,
          industry: '半導體',
          weightPct: 76,
          value: 950000,
        },
        {
          code: '2603',
          name: '長榮',
          changePct: 1.5,
          todayPnl: 450,
          industry: '航運',
          weightPct: 6.8,
          value: 84500,
        },
      ],
    })
    const tags = Array.from(
      document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check .t')
    ).map((el) => el.textContent)
    // rank 0 (台積電 +4.2%) → alert wins → 波動超過 3%
    expect(tags[0]).toContain('波動超過 3%')
    // rank 1 (長榮 +1.5% positive, < 3%) → 今日順風
    expect(tags[1]).toContain('今日順風')
  })

  it('SWEEP-45: a change with todayPnl null (no today move) is excluded from P8, not tagged 貢獻最大', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [
        {
          code: '2330',
          name: '台積電',
          changePct: 1.2,
          todayPnl: 4200,
          industry: '半導體',
          weightPct: 76,
          value: 950000,
        },
        // no 昨收 baseline → today move UNKNOWN. Must NOT surface as a P8 contributor.
        {
          code: '2881',
          name: '富邦金',
          changePct: null,
          todayPnl: null,
          industry: '金融',
          weightPct: 7,
          value: 84500,
        },
      ],
    })
    const rows = Array.from(
      document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check .t')
    ).map((el) => el.textContent)
    const joined = rows.join(' ')
    expect(joined).toContain('台積電') // the real mover stays
    expect(joined).not.toContain('富邦金') // the unknown-delta holding is excluded
    expect(joined).not.toMatch(/富邦金.*(貢獻最大|今日順風)/)
  })

  it('§3.6.C P8 tag taxonomy — non-rank-0 negative pnl renders 今日逆風', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [
        {
          code: '2330',
          name: '台積電',
          changePct: 4.2,
          todayPnl: 4200,
          industry: '半導體',
          weightPct: 76,
          value: 950000,
        },
        {
          code: '2454',
          name: '聯發科',
          changePct: -1.2,
          todayPnl: -90,
          industry: '半導體',
          weightPct: 19,
          value: 240000,
        },
      ],
    })
    const tags = Array.from(
      document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check .t')
    ).map((el) => el.textContent)
    expect(tags[0]).toContain('波動超過 3%')
    expect(tags[1]).toContain('今日逆風')
  })

  it('§3.6.C P8 tag taxonomy — rank 0 positive non-alert renders 貢獻最大 (Codex C R2 #4)', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [
        {
          code: '2330',
          name: '台積電',
          changePct: 2,
          todayPnl: 2000,
          industry: '半導體',
          weightPct: 76,
          value: 950000,
        },
      ],
    })
    const tags = Array.from(
      document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check .t')
    ).map((el) => el.textContent)
    expect(tags[0]).toContain('貢獻最大')
    expect(tags[0]).not.toContain('波動超過')
    expect(tags[0]).not.toContain('拖累最大')
  })

  it('§3.6.C P8 tag taxonomy — rank 0 negative non-alert renders 拖累最大', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changes: [
        {
          code: '2330',
          name: '台積電',
          changePct: -2,
          todayPnl: -2000,
          industry: '半導體',
          weightPct: 76,
          value: 950000,
        },
      ],
    })
    const tags = Array.from(
      document.querySelectorAll('[data-print-list="p8-checks-list"] .p8-check .t')
    ).map((el) => el.textContent)
    expect(tags[0]).toContain('拖累最大')
    expect(tags[0]).not.toContain('波動超過')
  })

  it('falls back to「今日淨額 0」copy when totalTodayPnl is exactly 0 (Codex C2 R1 #4)', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 0,
      portfolioReturnPct: 0,
      topContributors: [{ code: '2330', name: '台積電', todayPnl: 4200 }],
    })
    const sub = document.querySelector('[data-print-bind="kpi-top-contrib-sub"]')
    expect(sub.textContent).toContain('今日淨額 0')
    // No fake denominator-1 percentage
    expect(sub.textContent).not.toMatch(/占今日 \d+%/)
  })

  it('omits 占今日 N% when top contributor exceeds 100% or has opposite sign to net total', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 100,
      topContributors: [{ code: '2330', name: '台積電', todayPnl: 10000 }],
    })
    let sub = document.querySelector('[data-print-bind="kpi-top-contrib-sub"]')
    expect(sub.textContent).toBe('台積電 +10,000')
    expect(sub.textContent).not.toContain('占今日')

    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 100,
      topContributors: [{ code: '2317', name: '鴻海', todayPnl: -10100 }],
    })
    sub = document.querySelector('[data-print-bind="kpi-top-contrib-sub"]')
    expect(sub.textContent).toBe('鴻海 -10,100')
    expect(sub.textContent).not.toContain('占今日')
  })

  it('caps >20 rollCallRows within each bucket and renders a collapsed remainder row', () => {
    seedDom()
    const rollCallRows = Array.from({ length: 30 }, (_, index) => ({
      code: String(9100 + index),
      name: `測試持股 ${index}`,
      industry: 'IC 設計',
      industryGroup: 'ai_semi',
      changePct: index % 2 === 0 ? 1 : -1,
      todayPnl: index * 10,
      cumulativePnl: index === 29 ? -9999 : index,
      daysHeld: null,
    }))
    renderDailyPrint({ ...SAMPLE_PAYLOAD, rollCallRows, changes: [] })

    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    const rows = rollCall.querySelectorAll('.industry-row')
    expect(rows).toHaveLength(5)
    expect(rows[0].querySelector('.code').textContent).toBe('9129')
    expect(rollCall.querySelector('.industry-row.is-collapsed').textContent).toContain('+ 26 檔')
    expect(document.querySelector('[data-print-bind="roll-call-title"]').textContent).toBe(
      '30 檔的今日成績'
    )
  })

  it('clears mockup fallback when valid payload has no changes — small portfolios still render real rows', () => {
    seedDom()
    // Empty changes payload — no static mockup leakage
    const empty = { ...SAMPLE_PAYLOAD, changes: [] }
    renderDailyPrint(empty)
    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    expect(rollCall.querySelector('.mockup-fallback')).toBeNull()
    expect(rollCall.textContent).toContain('今日無持倉異動')

    // Now reset DOM and try with a 2-row portfolio — title should say「2 檔」
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      rollCallRows: [],
      changes: SAMPLE_PAYLOAD.changes.slice(0, 2),
    })
    expect(document.querySelector('[data-print-bind="roll-call-title"]').textContent).toBe(
      '2 檔的今日成績'
    )
  })

  it('PD-70 item #3: discloses missingPriceCount in kpi-total-val-sub and stat-top-concentration-sub', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      holdingsCount: 5,
      missingPriceCount: 1,
      topHolding: { code: '9902', name: '測試乙', weightPct: 44, industry: '電子', value: 500000 },
    })

    expect(document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent).toContain(
      '少算 1 檔無報價'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration-sub"]').textContent
    ).toBe('測試乙 一檔（未含 1 檔無報價）')
  })

  it('PD-70 item #8: renders — instead of +0 for unquoted theme and roll-call groups', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      themeSections: [
        {
          id: 'finance',
          title: '金融',
          holdings: [
            {
              code: '9901',
              name: '測試甲',
              industry: '金融',
              industryGroup: 'finance',
              changePct: null,
              todayPnl: null,
              cumulativePnl: null,
            },
          ],
          groupContribution: null,
          missingTodayPnlCount: 1,
          groupReturnPct: null,
          narrative: '今天 金融 群 1 檔 · 群淨貢獻 —。',
        },
      ],
      rollCallRows: [
        {
          code: '9901',
          name: '測試甲',
          industry: '金融',
          industryGroup: 'finance',
          changePct: null,
          todayPnl: null,
          cumulativePnl: null,
        },
        {
          code: '9902',
          name: '測試乙',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 2,
          todayPnl: 4000,
          cumulativePnl: 10000,
        },
        {
          code: '9903',
          name: '測試丙',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: null,
          todayPnl: null,
          cumulativePnl: 5000,
        },
      ],
      changes: [],
    })

    const themeText = document.querySelectorAll('[data-print-list="theme-section"]')[0].textContent
    expect(themeText).toContain('群淨貢獻—')
    expect(themeText).not.toContain('+0')

    const rollCallText = document.querySelector('[data-print-list="roll-call-rows"]').textContent
    expect(rollCallText).toContain('今日合計 —')
    expect(rollCallText).not.toContain('今日合計 +0')
    expect(rollCallText).toContain('少算 1 檔')
  })

  it('C-fix-5 #5: renders separated missing-price and invalid-qty reasons in themes and roll call', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      schemaVersion: 1,
      reportDate: '2026-12-23',
      themeSections: [
        {
          id: 'ai_semi',
          title: 'AI · 半導體',
          holdings: [
            { code: '9901', name: '測試甲', industry: '半導體', changePct: 2, todayPnl: 4000 },
            {
              code: '9902',
              name: '測試乙',
              industry: '半導體',
              changePct: 1,
              todayPnl: null,
              invalidQty: true,
            },
            { code: '9903', name: '測試丙', industry: '半導體', changePct: null, todayPnl: null },
            { code: '9904', name: '測試丁', industry: '半導體', changePct: null, todayPnl: null },
          ],
          groupContribution: 4000,
          missingTodayPnlCount: 3,
          missingPriceCount: 2,
          missingQtyCount: 1,
          groupReturnPct: 2,
          narrative:
            '今天 AI · 半導體 群 4 檔 · 群淨貢獻 +4,000（少算 2 檔無報價、少算 1 檔股數讀不到）。',
        },
      ],
      rollCallRows: [
        {
          code: '9901',
          name: '測試甲',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 2,
          todayPnl: 4000,
        },
        {
          code: '9902',
          name: '測試乙',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 1,
          todayPnl: null,
          invalidQty: true,
        },
        {
          code: '9903',
          name: '測試丙',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: null,
          todayPnl: null,
        },
        {
          code: '9904',
          name: '測試丁',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: null,
          todayPnl: null,
        },
      ],
      changes: [],
    })

    const themeText = document.querySelectorAll('[data-print-list="theme-section"]')[0].textContent
    expect(themeText).toContain('（少算 2 檔無報價、少算 1 檔股數讀不到）')

    const rollCallText = document.querySelector('[data-print-list="roll-call-rows"]').textContent
    expect(rollCallText).toContain('（少算 2 檔無報價、少算 1 檔股數讀不到）')
  })

  it('C-fix-7 #4d: theme totals strip renders separated omission reasons independently of narrative', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      schemaVersion: 1,
      reportDate: '2026-12-23',
      themeSections: [
        {
          id: 'ai_semi',
          title: 'AI · 半導體',
          holdings: [
            { code: '9901', name: '測試甲', industry: '半導體', changePct: 2, todayPnl: 4000 },
            {
              code: '9902',
              name: '測試乙',
              industry: '半導體',
              changePct: 1,
              todayPnl: null,
              invalidQty: true,
            },
            { code: '9903', name: '測試丙', industry: '半導體', changePct: null, todayPnl: null },
            { code: '9904', name: '測試丁', industry: '半導體', changePct: null, todayPnl: null },
          ],
          groupContribution: 4000,
          missingTodayPnlCount: 3,
          missingPriceCount: 2,
          missingQtyCount: 1,
          groupReturnPct: 2,
          narrative: '今天 AI · 半導體 群 4 檔。',
        },
      ],
      rollCallRows: [],
      changes: [],
    })

    const stripText = document
      .querySelectorAll('[data-print-list="theme-section"]')[0]
      .querySelector('.theme-totals-strip').textContent
    expect(stripText).toContain('（少算 2 檔無報價、少算 1 檔股數讀不到）')
  })
})

describe('PD-80 TDD · renderer (P-T4, P4, P8, stage title, expired vs missing, legacy missing stats)', () => {
  it('P-T4: renders quote coverage note and footnote and hides top-1 % on partial quotes', () => {
    document.body.innerHTML = `
      <span data-print-bind="kpi-today-pnl">--</span>
      <span data-print-bind="kpi-today-pnl-sub">--</span>
      <span data-print-bind="kpi-total-val">--</span>
      <span data-print-bind="kpi-total-val-sub">--</span>
      <span data-print-bind="kpi-total-val-note"></span>
      <p data-print-bind="p2-stats-footnote"></p>
      <span data-print-bind="stat-top-concentration">--</span>
      <span data-print-bind="stat-top-concentration-sub">--</span>
      <span data-print-bind="stat-holdings-count">--</span>
      <span data-print-bind="stat-portfolio-return">--</span>
      <span data-print-bind="stat-change-counts">--</span>
    `
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: 'fixed',
      totalVal: 100000,
      holdingsCount: 2,
      missingPriceCount: 1,
      partialQuotes: true,
      topHolding: null,
      fixedMarketValueNote: '1/2 檔有報價',
      fixedStatsFootnote: '三個數字不含 1 檔沒有 12/21 收盤價的持股。',
      changeSummary: { positiveCount: 1, negativeCount: 0, flatCount: 0, alertCount: 0 },
    })
    expect(document.querySelector('[data-print-bind="kpi-total-val-note"]').textContent).toBe(
      '1/2 檔有報價'
    )
    expect(document.querySelector('[data-print-bind="p2-stats-footnote"]').textContent).toBe(
      '三個數字不含 1 檔沒有 12/21 收盤價的持股。'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration"]').textContent
    ).not.toContain('%')
    expect(document.querySelector('[data-print-bind="stat-change-counts"]').textContent).toContain(
      '1 檔無報價'
    )
  })

  it('P4: renders fixed closing body (movers, chips, news) in p6-fixed-body and suppresses in insider-compressed', () => {
    document.body.innerHTML = `
      <div class="page"><div class="stat-grid-2"></div><div data-print-bind="p6-fixed-body"></div></div>
    `
    const payload = {
      ...SAMPLE_PAYLOAD,
      reportFormat: 'fixed',
      fixedBodyBlocks: [
        {
          id: 'top-movers',
          type: 'table',
          title: '影響最大的六檔',
          columns: ['股票', '漲跌'],
          rows: [['台積電', '+4.2%']],
          emptyText: '沒有。',
        },
        {
          id: 'news',
          type: 'links',
          title: '跟你持股有關的新聞',
          items: [
            {
              code: '2330',
              stockName: '台積電',
              title: '法說會重點',
              url: 'https://example.com/n',
              source: '測試報',
            },
          ],
          emptyText: '沒有。',
        },
      ],
    }
    renderDailyPrint(payload)
    const body = document.querySelector('[data-print-bind="p6-fixed-body"]')
    expect(body.textContent).toContain('影響最大的六檔')
    expect(body.textContent).toContain('台積電')
    expect(body.textContent).toContain('法說會重點')

    renderDailyPrint({ ...payload, viewMode: 'insider-compressed' })
    expect(body.textContent).toBe('')
  })

  it('P8: strips ## markdown heading from AI insight and discloses unquoted count in change summary', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      holdingsCount: 7,
      missingPriceCount: 1,
      aiInsight: '## 今日總結\n\n權值股領漲。',
      changeSummary: { positiveCount: 2, negativeCount: 4, flatCount: 0, alertCount: 1 },
    })
    expect(
      document.querySelector('[data-print-bind="p8-editor-reflection"]').textContent
    ).not.toContain('##')
    expect(
      document.querySelector('[data-print-bind="p8-editor-reflection"]').textContent
    ).toContain('今日總結')
    expect(document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent).toContain(
      '1 檔無報價'
    )
    expect(document.querySelector('[data-print-bind="stat-change-counts"]').textContent).toContain(
      '1 檔無報價'
    )
  })

  it('sets document.title with date and stage and binds stage wording', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportDate: '2026/12/23',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '固定格式確認版',
    })
    expect(document.title).toBe('收盤分析 2026-12-23 確認版')
    expect(document.querySelector('[data-print-bind="analysis-stage-label"]').textContent).toBe(
      '確認版'
    )

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportDate: '2026/12/23',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '固定格式收盤版',
    })
    expect(document.title).toBe('收盤分析 2026-12-23 收盤版')
    expect(document.querySelector('[data-print-bind="analysis-stage-label"]').textContent).toBe(
      '收盤版（籌碼還沒確認）'
    )
  })

  it('renders expired copy with back link for expired loadState or expired payload, and incomplete copy for missing', () => {
    seedDom()
    renderDailyPrint(null, { loadState: 'expired' })
    expect(document.body.textContent).toContain('這個列印頁過期了，回收盤分析再按一次輸出 PDF')
    expect(document.querySelector('a[href="/portfolio/me/daily"]')).not.toBeNull()

    seedDom()
    renderDailyPrint({ ...SAMPLE_PAYLOAD, expiresAtMs: Date.now() - 10 })
    expect(document.body.textContent).toContain('這個列印頁過期了，回收盤分析再按一次輸出 PDF')
    expect(document.body.textContent).not.toContain('今日分析未完成')

    seedDom()
    renderDailyPrint(null, { loadState: 'no-key' })
    expect(document.body.textContent).toContain('今日分析未完成')
  })

  it('M5: routes wrong-schema, invalid-date, missing-holdingsCount, and render errors with payloadKey to expired screen', () => {
    const expiredText = '這個列印頁過期了，回收盤分析再按一次輸出 PDF'
    const badCases = [
      {
        schemaVersion: 99,
        reportDate: '2026/12/23',
        holdingsCount: 1,
        expiresAtMs: Date.now() + 60_000,
      },
      { schemaVersion: 1, reportDate: '', holdingsCount: 1, expiresAtMs: Date.now() + 60_000 },
      {
        schemaVersion: 1,
        reportDate: '2026-99-99',
        holdingsCount: 1,
        expiresAtMs: Date.now() + 60_000,
      },
      { schemaVersion: 1, reportDate: '2026/12/23', expiresAtMs: Date.now() + 60_000 },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1, negativeCount: 1 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: -1, negativeCount: 1, flatCount: 0 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1.5, negativeCount: 0, flatCount: 0 },
        expiresAtMs: Date.now() + 60_000,
      },
      {
        schemaVersion: 1,
        reportDate: '2026/12/23',
        holdingsCount: 2,
        changeSummary: { positiveCount: 1, negativeCount: 1, flatCount: 0 },
        themeSections: [{ id: 'ai_semi', title: 'AI', holdings: null }],
        expiresAtMs: Date.now() + 60_000,
      },
    ]
    for (const bad of badCases) {
      seedDom()
      renderDailyPrint(bad, { loadState: 'loaded' })
      expect(document.querySelector('.daily-print-blank')).not.toBeNull()
      expect(document.body.textContent).toContain(expiredText)
      expect(document.body.textContent).not.toContain('今日分析未完成')
      expect(document.body.textContent).not.toContain('0 漲 0 跌 0 持平')
      expect(document.getElementById('btn-print')).toBeNull()
    }

    // Valid insider-compressed without changeSummary renders normally
    seedDom()
    renderDailyPrint(
      {
        schemaVersion: 1,
        viewMode: 'insider-compressed',
        reportDate: '2026/12/23',
        portfolioName: '測試組合',
        holdingsCount: 2,
        totalVal: 100000,
        totalTodayPnl: 1000,
        expiresAtMs: Date.now() + 60_000,
      },
      { loadState: 'loaded' }
    )
    expect(document.querySelector('.daily-print-blank')).toBeNull()
    expect(document.querySelector('[data-print-bind="stat-change-counts"]').textContent).toBe(
      '合規壓縮模式'
    )

    // Genuine 0/0/0 changeSummary still prints 0 漲 0 跌 0 持平
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      changeSummary: { positiveCount: 0, negativeCount: 0, flatCount: 0, alertCount: 0 },
    })
    expect(document.querySelector('[data-print-bind="stat-change-counts"]').textContent).toBe(
      '0 漲 0 跌 0 持平'
    )
  })

  it('legacy AI report without stored market value displays missing market value notice', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: undefined,
      totalVal: null,
    })
    expect(document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent).toContain(
      '這份報告沒有存當天市值'
    )
  })

  it('M2: prints missing-market-value or partial-quote copy on P6 and never prints 0%', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: undefined,
      totalVal: null,
      topHolding: { code: '2330', name: '台積電', weightPct: 0, value: 1000 },
    })
    expect(document.querySelector('[data-print-bind="stat-top-concentration"]').textContent).toBe(
      '--'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration-sub"]').textContent
    ).toBe('這份報告沒有存當天市值')

    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: undefined,
      totalVal: 0,
      topHolding: null,
    })
    expect(document.querySelector('[data-print-bind="stat-top-concentration"]').textContent).toBe(
      '--'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration-sub"]').textContent
    ).toBe('這份報告沒有存當天市值')

    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalVal: 100000,
      partialQuotes: true,
      missingPriceCount: 2,
      topHolding: null,
    })
    expect(document.querySelector('[data-print-bind="stat-top-concentration"]').textContent).toBe(
      '--'
    )
    expect(
      document.querySelector('[data-print-bind="stat-top-concentration-sub"]').textContent
    ).toBe('有 2 檔沒有報價，不算占比')
  })

  it('M3: reads missingPriceCount directly, reports missingPrevCloseCount, hides counts in compressed mode, and keeps P2 and P6 identical', () => {
    const cases = [
      {
        name: 'complete',
        payload: {
          ...SAMPLE_PAYLOAD,
          holdingsCount: 2,
          missingPriceCount: 0,
          missingPrevCloseCount: 0,
          changeSummary: { positiveCount: 1, negativeCount: 1, flatCount: 0, alertCount: 0 },
        },
        expectP6: '1 漲 1 跌 0 持平',
        forbid: ['無報價', '缺前一天收盤'],
      },
      {
        name: 'missing price',
        payload: {
          ...SAMPLE_PAYLOAD,
          holdingsCount: 3,
          missingPriceCount: 1,
          missingPrevCloseCount: 0,
          changeSummary: { positiveCount: 1, negativeCount: 1, flatCount: 0, alertCount: 0 },
        },
        expectP6: '1 漲 1 跌 0 持平（少算 1 檔無報價）',
        forbid: ['缺前一天收盤'],
      },
      {
        name: 'missing prev close',
        payload: {
          ...SAMPLE_PAYLOAD,
          holdingsCount: 2,
          missingPriceCount: 0,
          missingPrevCloseCount: 1,
          changeSummary: { positiveCount: 1, negativeCount: 0, flatCount: 0, alertCount: 0 },
        },
        expectP6: '1 漲 0 跌 0 持平（1 檔缺前一天收盤，不算漲跌）',
        forbid: ['無報價'],
      },
      {
        name: 'insider compressed',
        payload: {
          ...SAMPLE_PAYLOAD,
          viewMode: 'insider-compressed',
          holdingsCount: 2,
          missingPriceCount: 0,
          missingPrevCloseCount: 0,
          changeSummary: { positiveCount: 0, negativeCount: 0, flatCount: 0, alertCount: 0 },
        },
        expectP6: '合規壓縮模式',
        forbid: ['漲', '跌', '持平', '無報價'],
      },
    ]

    for (const tc of cases) {
      seedDom()
      renderDailyPrint(tc.payload)
      const p2 = document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent
      const p6 = document.querySelector('[data-print-bind="stat-change-counts"]').textContent
      expect(p6, tc.name).toBe(tc.expectP6)
      expect(p2, tc.name).toBe(tc.payload.holdingsCount + ' 檔 · ' + p6)
      for (const word of tc.forbid) {
        expect(p2, `${tc.name} p2 forbids ${word}`).not.toContain(word)
        expect(p6, `${tc.name} p6 forbids ${word}`).not.toContain(word)
      }
    }
  })

  it('M3 (R3): P2, P3, P6, and P7 report identical missingReason copy (missing-prev-close vs missing-price vs both)', () => {
    const scenarios = [
      {
        name: 'prev close only',
        rollCallRows: [
          {
            code: '3017',
            name: '奇鋐',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: 3.45,
            todayPnl: 8000,
            missingReason: null,
          },
          {
            code: '2308',
            name: '台達電',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: null,
            todayPnl: null,
            missingReason: 'missing-prev-close',
          },
        ],
        missingPriceCount: 0,
        missingPrevCloseCount: 1,
        missingQtyCount: 0,
        missingOtherCount: 0,
        changeSummary: { positiveCount: 1, negativeCount: 0, flatCount: 0, alertCount: 1 },
        expectContains: '1 檔缺前一天收盤，不算漲跌',
        forbid: ['無報價'],
      },
      {
        name: 'missing price only',
        rollCallRows: [
          {
            code: '3017',
            name: '奇鋐',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: 2,
            todayPnl: 4000,
            missingReason: null,
          },
          {
            code: '2308',
            name: '台達電',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: null,
            todayPnl: null,
            missingReason: 'missing-price',
          },
        ],
        missingPriceCount: 1,
        missingPrevCloseCount: 0,
        missingQtyCount: 0,
        missingOtherCount: 0,
        changeSummary: { positiveCount: 1, negativeCount: 0, flatCount: 0, alertCount: 0 },
        expectContains: '少算 1 檔無報價',
        forbid: ['缺前一天收盤'],
      },
      {
        name: 'both missing price and missing prev close',
        rollCallRows: [
          {
            code: '3017',
            name: '奇鋐',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: 2,
            todayPnl: 4000,
            missingReason: null,
          },
          {
            code: '2308',
            name: '台達電',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: null,
            todayPnl: null,
            missingReason: 'missing-prev-close',
          },
          {
            code: '2317',
            name: '鴻海',
            industry: '散熱',
            industryGroup: 'semi_downstream',
            changePct: null,
            todayPnl: null,
            missingReason: 'missing-price',
          },
        ],
        missingPriceCount: 1,
        missingPrevCloseCount: 1,
        missingQtyCount: 0,
        missingOtherCount: 0,
        changeSummary: { positiveCount: 1, negativeCount: 0, flatCount: 0, alertCount: 0 },
        expectContains: '少算 1 檔無報價、1 檔缺前一天收盤，不算漲跌',
        forbid: [],
      },
    ]

    for (const sc of scenarios) {
      seedDomWithThemes()
      renderDailyPrint({
        ...SAMPLE_PAYLOAD,
        reportFormat: 'fixed',
        holdingsCount: sc.rollCallRows.length,
        missingPriceCount: sc.missingPriceCount,
        missingPrevCloseCount: sc.missingPrevCloseCount,
        missingQtyCount: sc.missingQtyCount,
        missingOtherCount: sc.missingOtherCount,
        changeSummary: sc.changeSummary,
        rollCallRows: sc.rollCallRows,
        themeSections: [
          makeThemeSection('semi_downstream', '半導體下游', {
            holdings: sc.rollCallRows,
            groupContribution: 8000,
            missingTodayPnlCount: sc.missingPriceCount + sc.missingPrevCloseCount,
            missingPriceCount: sc.missingPriceCount,
            missingPrevCloseCount: sc.missingPrevCloseCount,
            missingQtyCount: sc.missingQtyCount,
            missingOtherCount: sc.missingOtherCount,
            narrative: '群測試敘事。',
          }),
        ],
      })
      const p2 = document.querySelector('[data-print-bind="kpi-total-val-sub"]').textContent
      const p3Strip = document
        .querySelectorAll('[data-print-list="theme-section"]')[0]
        .querySelector('.theme-totals-strip').textContent
      const p6 = document.querySelector('[data-print-bind="stat-change-counts"]').textContent
      const p7Header = document.querySelector(
        '[data-print-list="roll-call-rows"] .industry-header'
      ).textContent
      expect(p2, `${sc.name} P2`).toContain(sc.expectContains)
      expect(p3Strip, `${sc.name} P3`).toContain(sc.expectContains)
      expect(p6, `${sc.name} P6`).toContain(sc.expectContains)
      expect(p7Header, `${sc.name} P7`).toContain(sc.expectContains)
      for (const word of sc.forbid) {
        expect(p2, `${sc.name} P2 forbids ${word}`).not.toContain(word)
        expect(p3Strip, `${sc.name} P3 forbids ${word}`).not.toContain(word)
        expect(p6, `${sc.name} P6 forbids ${word}`).not.toContain(word)
        expect(p7Header, `${sc.name} P7 forbids ${word}`).not.toContain(word)
      }
    }
  })

  it('M4: sanitizes returnUrl and referrer fallback and keeps compressed DOM free of PRIVATE_SENTINEL', () => {
    const SENTINEL = 'PRIVATE_SENTINEL'
    const originalReferrer = Object.getOwnPropertyDescriptor(document, 'referrer')
    Object.defineProperty(document, 'referrer', {
      configurable: true,
      value: `${window.location.origin}/portfolio/demo/daily?expandedStock=${SENTINEL}&date=2026-12-18`,
    })
    try {
      seedDom()
      const back = document.createElement('a')
      back.id = 'btn-back'
      back.setAttribute('href', '/portfolio/me/daily')
      document.body.appendChild(back)
      const brief = document.createElement('div')
      brief.setAttribute('data-print-bind', 'p2-fixed-brief')
      document.body.appendChild(brief)
      renderDailyPrint({
        ...SAMPLE_PAYLOAD,
        viewMode: 'insider-compressed',
        reportFormat: 'fixed',
        fixedSummary: SENTINEL,
        fixedMissingItems: [SENTINEL],
        fixedMarketValueNote: SENTINEL,
        fixedStatsFootnote: SENTINEL,
        plainText: SENTINEL,
        returnUrl: '',
        portfolioId: '',
        changes: [],
        rollCallRows: [],
        themeSections: [],
      })
      expect(document.body.textContent).not.toContain(SENTINEL)
      expect(document.title).not.toContain(SENTINEL)
      const hrefs = Array.from(document.querySelectorAll('a[href]')).map((a) =>
        a.getAttribute('href')
      )
      expect(hrefs.join(' ')).not.toContain(SENTINEL)
      expect(hrefs).toContain('/portfolio/demo/daily?date=2026-12-18')
    } finally {
      if (originalReferrer) Object.defineProperty(document, 'referrer', originalReferrer)
    }
  })

  it('§11.5: renders 資料不足 when accountability has insufficientData flag', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: undefined,
      accountability: {
        pastDays: [],
        hitRate7d: null,
        hitRate30d: null,
        streakCorrect: 0,
        insufficientData: true,
      },
    })
    expect(
      document.querySelector('[data-print-bind="p8-accountability-summary"]').textContent
    ).toContain('資料不足')
  })

  it('V2: applies length-scaling classes to 7/8/9-digit and negative 7-digit KPI values so they stay on one line', () => {
    const cases = [
      {
        totalVal: 3_054_000,
        pnl: -1_234_567,
        expectedTotalClass: 'val-len-9',
        expectedPnlClass: 'val-len-10',
      },
      {
        totalVal: 12_345_678,
        pnl: 500_000,
        expectedTotalClass: 'val-len-10',
        expectedPnlClass: 'val-len-8',
      },
      {
        totalVal: 123_456_789,
        pnl: 1_234_567,
        expectedTotalClass: 'val-len-11',
        expectedPnlClass: 'val-len-10',
      },
    ]
    for (const tc of cases) {
      seedDom()
      renderDailyPrint({
        ...SAMPLE_PAYLOAD,
        totalVal: tc.totalVal,
        totalTodayPnl: tc.pnl,
      })
      const totalEl = document.querySelector('[data-print-bind="kpi-total-val"]')
      const pnlEl = document.querySelector('[data-print-bind="kpi-today-pnl"]')
      expect(totalEl.classList.contains(tc.expectedTotalClass), `${tc.totalVal}`).toBe(true)
      expect(pnlEl.classList.contains(tc.expectedPnlClass), `${tc.pnl}`).toBe(true)
    }
  })

  it('V3: toggles pos/neg classes dynamically on kpi-today-pnl and stat-portfolio-return without clobbering val-len classes', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 1234567,
      portfolioReturnPct: 1.5,
    })
    const pnlEl = document.querySelector('[data-print-bind="kpi-today-pnl"]')
    const retEl = document.querySelector('[data-print-bind="stat-portfolio-return"]')
    expect(pnlEl.classList.contains('pos')).toBe(true)
    expect(pnlEl.classList.contains('neg')).toBe(false)
    expect(pnlEl.classList.contains('cta')).toBe(false)
    expect(pnlEl.classList.contains('val-len-10')).toBe(true)
    expect(retEl.classList.contains('pos')).toBe(true)
    expect(retEl.classList.contains('neg')).toBe(false)
    expect(retEl.classList.contains('cta')).toBe(false)

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: -1234567,
      portfolioReturnPct: -1.5,
    })
    expect(pnlEl.classList.contains('neg')).toBe(true)
    expect(pnlEl.classList.contains('pos')).toBe(false)
    expect(retEl.classList.contains('neg')).toBe(true)
    expect(retEl.classList.contains('pos')).toBe(false)

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 0,
      portfolioReturnPct: 0,
    })
    expect(pnlEl.classList.contains('pos')).toBe(false)
    expect(pnlEl.classList.contains('neg')).toBe(false)
    expect(retEl.classList.contains('pos')).toBe(false)
    expect(retEl.classList.contains('neg')).toBe(false)

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: null,
      portfolioReturnPct: null,
    })
    expect(pnlEl.classList.contains('pos')).toBe(false)
    expect(pnlEl.classList.contains('neg')).toBe(false)
    expect(retEl.classList.contains('pos')).toBe(false)
    expect(retEl.classList.contains('neg')).toBe(false)
  })

  it('omits cumulativePnl column in P7 and 累積 label in P3-P5 cards for fixed-format reports', () => {
    seedDomWithThemes()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: 'fixed',
      rollCallRows: [
        {
          code: '2330',
          name: '台積電',
          industry: '半導體',
          industryGroup: 'ai_semi',
          changePct: 4.2,
          todayPnl: 4200,
          cumulativePnl: null,
        },
      ],
      themeSections: [
        makeThemeSection('ai_semi', 'AI · 半導體', {
          groupContribution: 4200,
          groupReturnPct: 4.2,
          holdings: [
            {
              code: '2330',
              name: '台積電',
              changePct: 4.2,
              todayPnl: 4200,
              cumulativePnl: null,
            },
          ],
        }),
      ],
    })
    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    expect(rollCall.classList.contains('is-no-cum')).toBe(true)
    expect(rollCall.querySelectorAll('.cum')).toHaveLength(0)
    const themeMeta = document.querySelector('[data-print-list="theme-0-cards"] .stock-card .meta')
    expect(themeMeta.textContent).toBe('今日 +4.20%')
    expect(themeMeta.textContent).not.toContain('累積')
  })

  it('V4: omits empty days column on fixed-format P7 rows and collapse row', () => {
    seedDomWithThemes()
    const rows = Array.from({ length: 22 }, (_, i) => ({
      code: String(2300 + i),
      name: `測試股${i}`,
      industry: '半導體',
      industryGroup: 'ai_semi',
      changePct: 1.5,
      todayPnl: 1500,
      cumulativePnl: null,
      daysHeld: null,
    }))
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      reportFormat: 'fixed',
      rollCallRows: rows,
    })
    const rollCall = document.querySelector('[data-print-list="roll-call-rows"]')
    expect(rollCall.classList.contains('is-no-cum')).toBe(true)
    expect(rollCall.classList.contains('is-no-days')).toBe(true)
    expect(rollCall.querySelectorAll('.cum')).toHaveLength(0)
    expect(rollCall.querySelectorAll('.days')).toHaveLength(0)
    const dataRows = rollCall.querySelectorAll('.industry-row:not(.is-collapsed)')
    expect(dataRows.length).toBeGreaterThan(0)
    dataRows.forEach((row) => {
      expect(row.textContent).not.toContain('—')
    })
    const collapseRow = rollCall.querySelector('.industry-row.is-collapsed')
    expect(collapseRow).not.toBeNull()
    expect(collapseRow.querySelectorAll('.days')).toHaveLength(0)
  })

  it('V5: does not coerce missing totalTodayPnl or empty/non-finite numeric fields to 0', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: null,
      totalVal: null,
      portfolioReturnPct: null,
      topContributors: [{ code: '2330', name: '台積電', todayPnl: 15000 }],
    })
    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('--')
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toBe(
      '台積電 +15,000'
    )
    expect(
      document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent
    ).not.toContain('今日淨額 0')

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: undefined,
      topContributors: [{ code: '2330', name: '台積電', todayPnl: 15000 }],
    })
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toBe(
      '台積電 +15,000'
    )

    // Truly 0 totalTodayPnl still prints 今日淨額 0
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 0,
      topContributors: [{ code: '2330', name: '台積電', todayPnl: 15000 }],
    })
    expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toBe(
      '台積電 +15,000 · 今日淨額 0'
    )

    // Empty strings / null diffPct must render '--', never 0 / +0 / +0.00% / +0.00pp
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalVal: '',
      totalTodayPnl: '',
      portfolioReturnPct: '',
      holdingsPriceIndex: {
        status: 'admitted',
        latestDate: '2026-05-07',
        portfolioReturnPct: 1.0,
        benchmarkReturnPct: 0.5,
        diffPct: null,
        excludedWarrantCount: 0,
      },
    })
    expect(document.querySelector('[data-print-bind="kpi-total-val"]').textContent).toBe('--')
    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('--')
    expect(document.querySelector('[data-print-bind="stat-portfolio-return"]').textContent).toBe(
      '--'
    )
    expect(document.querySelector('[data-print-bind="hpi-comparison"]').textContent).toContain(
      '差 --'
    )
    expect(document.querySelector('[data-print-bind="hpi-comparison"]').textContent).not.toContain(
      '0.00pp'
    )
  })

  it('PD-93 A1: renders todayPnlCoverageNote in kpi-today-pnl-sub for all-missing, partial, unknown, and complete', () => {
    seedDom()
    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: null,
      portfolioReturnPct: null,
      todayPnlCoverageNote: '20 檔今日無報價，未計入',
    })
    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('--')
    expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toBe(
      '20 檔今日無報價，未計入'
    )

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 1700,
      portfolioReturnPct: 0.42,
      todayPnlCoverageNote: '5 檔今日無報價，未計入',
    })
    expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('+1,700')
    expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toBe(
      '+0.42% · 5 檔今日無報價，未計入'
    )

    renderDailyPrint({
      ...SAMPLE_PAYLOAD,
      totalTodayPnl: 1700,
      portfolioReturnPct: 0.42,
      todayPnlCoverageNote: '',
    })
    expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toBe(
      '+0.42%'
    )
  })

  it('fix-5: uses 大盤 instead of 0050 across entire print page in insider-compressed mode while keeping normal mode verbatim', () => {
    const rawHtml = readFileSync(resolve('public/daily-report-print.html'), 'utf8')
    const parsedBody = new DOMParser().parseFromString(rawHtml, 'text/html').body.innerHTML
    const makeHpi = (kind) =>
      kind === 'admitted'
        ? {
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
          }
        : { status: 'unavailable', reason: kind }

    const readVisibleText = () => {
      const clone = /** @type {HTMLElement} */ (document.body.cloneNode(true))
      clone.querySelectorAll('script, style').forEach((el) => el.remove())
      return clone.textContent || ''
    }

    const compressedCases = [
      {
        kind: 'admitted',
        title: '持股價格 vs 大盤（未含股息／現金）',
        comparison: '持股 +0.61%｜大盤 +0.40%｜差 +0.21pp',
      },
      {
        kind: 'report_date_mismatch',
        title: '',
        comparison: '持股 vs 大盤：這份日報的日期與可核對的價格比較日期不同，不列入。',
      },
      {
        kind: 'unavailable',
        title: '',
        comparison: '持股 vs 大盤：列印當下尚無可核對的價格比較。',
      },
    ]
    for (const c of compressedCases) {
      document.body.innerHTML = parsedBody
      renderDailyPrint({
        ...SAMPLE_PAYLOAD,
        viewMode: 'insider-compressed',
        changes: [],
        topContributors: [],
        topHolding: null,
        industryAllocation: [],
        themeSections: [],
        rollCallRows: [],
        holdingsPriceIndex: makeHpi(c.kind),
      })
      expect(document.querySelector('[data-print-bind="hpi-title"]').textContent, c.kind).toBe(
        c.title
      )
      expect(document.querySelector('[data-print-bind="hpi-comparison"]').textContent, c.kind).toBe(
        c.comparison
      )
      expect(readVisibleText(), `compressed-${c.kind}`).not.toContain('0050')
    }

    const retailCases = [
      {
        kind: 'admitted',
        title: '持股價格 vs 0050（未含股息／現金）',
        comparison: '持股 +0.61%｜0050 +0.40%｜差 +0.21pp',
      },
      {
        kind: 'report_date_mismatch',
        title: '',
        comparison: '持股 vs 0050：這份日報的日期與可核對的價格比較日期不同，不列入。',
      },
      {
        kind: 'unavailable',
        title: '',
        comparison: '持股 vs 0050：列印當下尚無可核對的價格比較。',
      },
    ]
    for (const c of retailCases) {
      document.body.innerHTML = parsedBody
      renderDailyPrint({
        ...SAMPLE_PAYLOAD,
        viewMode: 'retail',
        holdingsPriceIndex: makeHpi(c.kind),
      })
      expect(document.querySelector('[data-print-bind="hpi-title"]').textContent, c.kind).toBe(
        c.title
      )
      expect(document.querySelector('[data-print-bind="hpi-comparison"]').textContent, c.kind).toBe(
        c.comparison
      )
    }
  })

  describe('PD-93 fix-2 · full render pipeline strips legacy fake-zero rows', () => {
    it('renders zero "+0" across KPI, contributors, P8 checks, theme cards, and roll-call for a 20-row legacy fake-zero report', () => {
      seedDomWithThemes()
      const holdings = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `測試股${i}`,
        industry: '半導體',
        qty: 100,
        price: 100,
        value: 10000,
      }))
      const changes = holdings.map((h) => ({
        code: h.code,
        name: h.name,
        price: 100,
        change: null,
        changePct: null,
        todayPnl: 0,
      }))
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'legacy-20-fake-zero-pdf',
          date: '2026/05/12',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 0,
          totalVal: 200000,
          aiInsight: '',
          changes,
        },
        holdings,
        isPastArchiveExport: true,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('--')
      expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toContain(
        '20 檔今日無報價，未計入'
      )
      expect(document.querySelector('[data-print-bind="kpi-top-contrib-code"]').textContent).toBe(
        '--'
      )
      expect(document.querySelector('[data-print-bind="kpi-top-contrib-sub"]').textContent).toBe(
        '今日無顯著貢獻者'
      )

      const p8Checks = document.querySelector('[data-print-list="p8-checks-list"]').textContent
      expect(p8Checks).toContain('今日無持倉異動可追蹤')
      expect(p8Checks).not.toContain('+0')
      expect(p8Checks).not.toContain('貢獻最大')
      expect(p8Checks).not.toContain('今日順風')
      expect(p8Checks).not.toContain('今日逆風')

      expect(
        document.querySelector('[data-print-bind="p8-editor-reflection"]').textContent
      ).not.toContain('+0')
      expect(
        document.querySelector('[data-print-list="roll-call-rows"]').textContent
      ).not.toContain('+0')
      document.querySelectorAll('[data-print-list="theme-section"]').forEach((el) => {
        expect(el.textContent).not.toContain('+0')
        expect(el.textContent).not.toContain('領頭')
        expect(el.textContent).not.toContain('拖累')
      })
      expect(document.body.textContent).not.toContain('+0')
      expect(document.body.textContent).not.toContain('領頭')
      expect(document.body.textContent).not.toContain('拖累')
    })

    it('keeps 15 genuine flat rows as 0 while excluding 5 all-null rows from contribution and tailwind/headwind', () => {
      seedDomWithThemes()
      const holdings = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `測試股${i}`,
        industry: '半導體',
        qty: 100,
        price: 100,
        value: 10000,
      }))
      const missingCodes = holdings.slice(15).map((h) => h.code)
      const changes = holdings.map((h, i) =>
        i < 15
          ? { code: h.code, name: h.name, price: 100, change: 0, changePct: 0, todayPnl: 0 }
          : {
              code: h.code,
              name: h.name,
              price: 100,
              change: null,
              changePct: null,
              todayPnl: null,
            }
      )
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'legacy-15-flat-5-null-pdf',
          date: '2026/05/12',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 0,
          totalVal: 200000,
          aiInsight: '',
          changes,
        },
        holdings,
        isPastArchiveExport: true,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('+0')
      expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toContain(
        '5 檔今日無報價，未計入'
      )
      const topCode = document.querySelector('[data-print-bind="kpi-top-contrib-code"]').textContent
      const p8Checks = document.querySelector('[data-print-list="p8-checks-list"]').textContent
      for (const code of missingCodes) {
        expect(topCode).not.toBe(code)
        expect(p8Checks).not.toContain(code)
      }
      const rollCallRows = Array.from(
        document.querySelectorAll('[data-print-list="roll-call-rows"] .industry-row')
      )
      for (const code of missingCodes) {
        const row = rollCallRows.find((el) => el.querySelector('.code')?.textContent === code)
        expect(row).toBeTruthy()
        expect(row.querySelector('.contri')?.textContent).toBe('—')
      }
    })

    it('excludes 5 legacy fake-zero rows (null/null/0) while keeping 15 genuine flat rows (0/0/0)', () => {
      seedDomWithThemes()
      const holdings = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `測試股${i}`,
        industry: '半導體',
        qty: 100,
        price: 100,
        value: 10000,
      }))
      const missingCodes = holdings.slice(15).map((h) => h.code)
      const changes = holdings.map((h, i) =>
        i < 15
          ? { code: h.code, name: h.name, price: 100, change: 0, changePct: 0, todayPnl: 0 }
          : { code: h.code, name: h.name, price: 100, change: null, changePct: null, todayPnl: 0 }
      )
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'legacy-15-flat-5-fake-zero-pdf',
          date: '2026/05/12',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 0,
          totalVal: 200000,
          aiInsight: '',
          changes,
        },
        holdings,
        isPastArchiveExport: true,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      expect(document.querySelector('[data-print-bind="kpi-today-pnl"]').textContent).toBe('+0')
      expect(document.querySelector('[data-print-bind="kpi-today-pnl-sub"]').textContent).toContain(
        '5 檔今日無報價，未計入'
      )
      const topCode = document.querySelector('[data-print-bind="kpi-top-contrib-code"]').textContent
      const p8Checks = document.querySelector('[data-print-list="p8-checks-list"]').textContent
      for (const code of missingCodes) {
        expect(topCode).not.toBe(code)
        expect(p8Checks).not.toContain(code)
      }
      const rollCallRows = Array.from(
        document.querySelectorAll('[data-print-list="roll-call-rows"] .industry-row')
      )
      for (const code of missingCodes) {
        const row = rollCallRows.find((el) => el.querySelector('.code')?.textContent === code)
        expect(row).toBeTruthy()
        expect(row.querySelector('.contri')?.textContent).toBe('—')
      }
    })
  })

  describe('PD-93 fix-3 · theme leader omitted when all rows lack todayPnl', () => {
    it('omits 領頭/拖累 for an all-missing theme while keeping them for a priced theme', () => {
      seedDomWithThemes()
      const holdings = [
        { code: '2330', name: '台積電', industry: '半導體', qty: 100, price: 950, value: 95000 },
        { code: '2454', name: '聯發科', industry: '半導體', qty: 100, price: 1200, value: 120000 },
        { code: '2891', name: '中信金', industry: '金融', qty: 1000, price: 40, value: 40000 },
        { code: '2882', name: '國泰金', industry: '金融', qty: 1000, price: 60, value: 60000 },
      ]
      const changes = [
        { code: '2330', name: '台積電', price: 950, change: null, changePct: null, todayPnl: 0 },
        { code: '2454', name: '聯發科', price: 1200, change: null, changePct: null, todayPnl: 0 },
        { code: '2891', name: '中信金', price: 40, change: 1, changePct: 2.5, todayPnl: 2500 },
        { code: '2882', name: '國泰金', price: 60, change: -0.9, changePct: -1.5, todayPnl: -1500 },
      ]
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'mixed-theme-missing',
          date: '2026/05/12',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 1000,
          totalVal: 315000,
          aiInsight: '',
          changes,
        },
        holdings,
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      const sections = Array.from(document.querySelectorAll('[data-print-list="theme-section"]'))
      const semiText = sections.find((el) => el.textContent.includes('AI · 半導體'))?.textContent
      const finText = sections.find((el) => el.textContent.includes('金融'))?.textContent

      expect(semiText).toContain('今天 AI · 半導體 群 2 檔 · 群淨貢獻 —。')
      expect(semiText).toContain('群平均報酬 --。')
      expect(semiText).not.toContain('領頭')
      expect(semiText).not.toContain('拖累')

      expect(finText).toContain('領頭: 中信金 +2.50%; 拖累: 國泰金 -1.50%。')
    })

    it('keeps 單一持股: 名字 --。 for a single-stock theme with no todayPnl data', () => {
      seedDomWithThemes()
      const holdings = [
        { code: '2891', name: '中信金', industry: '金融', qty: 1000, price: 40, value: 40000 },
      ]
      const changes = [
        { code: '2891', name: '中信金', price: 40, change: null, changePct: null, todayPnl: 0 },
      ]
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'single-theme-missing',
          date: '2026/05/12',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 0,
          totalVal: 40000,
          aiInsight: '',
          changes,
        },
        holdings,
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      const sections = Array.from(document.querySelectorAll('[data-print-list="theme-section"]'))
      const finText = sections.find((el) => el.textContent.includes('金融'))?.textContent

      expect(finText).toContain('今天 金融 群 1 檔 · 群淨貢獻 —。')
      expect(finText).toContain('單一持股: 中信金 --。')
      expect(finText).toContain('群平均報酬 --。')
      expect(finText).not.toContain('領頭')
      expect(finText).not.toContain('拖累')
    })
    it('PD-98 Major 2: renders precomputed rollCallGroupTotals (+1) and falls back cleanly for legacy payloads without it', () => {
      seedDomWithThemes()
      const holdings = [
        { code: '2330', name: '台積電', industry: '半導體', qty: 1, price: 10.4 },
        { code: '2317', name: '鴻海', industry: '半導體', qty: 1, price: 10.4 },
        { code: '2454', name: '聯發科', industry: '半導體', qty: 1, price: 10.4 },
      ]
      const changes = [
        {
          code: '2330',
          name: '台積電',
          qty: 1,
          price: 10.4,
          change: 0.4,
          changePct: 4,
          todayPnl: 0,
        },
        { code: '2317', name: '鴻海', qty: 1, price: 10.4, change: 0.4, changePct: 4, todayPnl: 0 },
        {
          code: '2454',
          name: '聯發科',
          qty: 1,
          price: 10.4,
          change: 0.4,
          changePct: 4,
          todayPnl: 0,
        },
      ]
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'pd98-m2-print',
          date: '2026/12/23',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 1,
          pricedTodayPnlCount: 3,
          missingTodayPnlCount: 0,
          aiInsight: '摘要',
          changes,
        },
        holdings,
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      renderDailyPrint(payload)

      expect(document.querySelector('[data-print-bind="kpi-today-pnl"]')?.textContent).toBe('+1')
      const headerSum = document.querySelector('.industry-header .sum strong')?.textContent
      expect(headerSum).toBe('+1')

      // Legacy saved payload without rollCallGroupTotals falls back cleanly to row-sum
      const legacyPayload = { ...payload }
      delete legacyPayload.rollCallGroupTotals
      legacyPayload.rollCallRows = [
        { code: '2330', name: '台積電', industry: '半導體', industryGroup: 'ai_semi', todayPnl: 5 },
        { code: '2317', name: '鴻海', industry: '半導體', industryGroup: 'ai_semi', todayPnl: 7 },
      ]
      renderDailyPrint(legacyPayload)
      expect(document.querySelector('.industry-header .sum strong')?.textContent).toBe('+12')
    })

    it('Fix-10 Major 1: computes rollCallGroupTotals from changes when holdings is empty, and keeps empty-both state unchanged', () => {
      seedDomWithThemes()
      const payload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'fix10-m1-empty-holdings',
          date: '2026/12/23',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: 30,
          pricedTodayPnlCount: 2,
          missingTodayPnlCount: 0,
          aiInsight: '摘要',
          changes: [
            { code: '2330', name: '台積電', todayPnl: 20, changePct: 2 },
            { code: '2317', name: '鴻海', todayPnl: 10, changePct: 1 },
          ],
        },
        holdings: [],
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      expect(payload.rollCallGroupTotals.other).toBe(30)

      renderDailyPrint(payload)
      expect(document.querySelector('[data-print-bind="kpi-today-pnl"]')?.textContent).toBe('+30')
      const detailPnls = Array.from(document.querySelectorAll('.industry-row .contri')).map((el) =>
        el.textContent?.trim()
      )
      expect(detailPnls).toContain('+20')
      expect(detailPnls).toContain('+10')
      expect(document.querySelector('.industry-header .sum strong')?.textContent).toBe('+30')

      // Empty holdings AND empty changes stays unchanged (all-null totals + empty roll-call state)
      seedDomWithThemes()
      const emptyBothPayload = normalizeDailyPrintPayload({
        dailyReport: {
          id: 'fix10-m1-empty-both',
          date: '2026/12/23',
          time: '18:30',
          analysisStage: 't1-confirmed',
          totalTodayPnl: null,
          aiInsight: '摘要',
          changes: [],
        },
        holdings: [],
        isPastArchiveExport: false,
        viewMode: 'retail',
      })
      expect(emptyBothPayload.rollCallGroupTotals).toEqual({
        ai_semi: null,
        semi_downstream: null,
        finance: null,
        other: null,
      })
      renderDailyPrint(emptyBothPayload)
      expect(document.querySelector('[data-print-list="roll-call-rows"]')?.textContent).toContain(
        '今日無持倉異動可列入成績單'
      )
    })
  })
})

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HEADLINE_CANDIDATES,
  buildDashboardHeroHeadline,
} from '../../src/lib/dashboardHeadlineEngine.js'
import {
  BAD_DAILY_REPORT_2026_05_13,
  GOOD_DAILY_REPORT_2026_05_12,
} from '../fixtures/dailyReports.js'

const DISCLOSURES = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]

// an admitted /api/holdings-price-index state (HPI-4 §4 + v32): the hero's only return source
function buildHpi({
  portfolio,
  benchmark,
  date = '2026-05-12',
  previous = '2026-05-11',
  ...overrides
}) {
  return {
    status: 'ready',
    error: null,
    data: {
      status: 'ready',
      reason: null,
      basis: 'price-return',
      asOf: date,
      index: { observationDate: date, previousDate: previous },
      drawdown: { status: 'ready', reason: null },
      vsBenchmark: {
        status: 'ready',
        reason: null,
        latestDate: date,
        previousDate: previous,
        portfolioReturnPct: portfolio,
        benchmarkReturnPct: benchmark,
      },
      coverage: { eligibleCount: 3, pricedCount: 3, heldCount: 4, excludedWarrantCount: 1 },
      disclosures: [...DISCLOSURES],
      ...overrides,
    },
  }
}

const baseHistory = [
  {
    date: '2026-05-10',
    aiInsight: '散熱鏈轉強，先看奇鋐與雙鴻是否延續。',
  },
]

describe('dashboardHeadlineEngine', () => {
  // Small, large, opposite: between them every headline that says 今天 comes up.
  it.each([
    [1.5, 0.5],
    [0.6, 0.6],
    [-0.5, 1],
    [-2, -1.5],
    [-0.4, -1.5],
    [0.1, 0.1],
  ])('never says 今天 about an earlier session (%s vs %s)', (portfolio, benchmark) => {
    const build = (date, today) => {
      const { headline, subcopy } = buildDashboardHeroHeadline({
        holdings: [{ code: '2330', name: '測試股', qty: 10, cost: 100, price: 110 }],
        analysisHistory: baseHistory,
        holdingsPriceIndex: buildHpi({ portfolio, benchmark, date }),
        today,
      })
      return `${headline}\n${subcopy}`
    }
    for (const date of ['2026-05-12', '2026-05-13', '2026-05-14', '2026-05-15']) {
      const sameDay = build(date, date)
      const holiday = build(date, '2026-05-18')
      expect(sameDay).toContain('今天')
      expect(holiday).not.toContain('今天')
      expect(holiday).toContain(`5/${date.slice(-2)} `)
    }
  })

  // DASHBOARD 契約 5: anything short of an admitted pair with valid disclosures leaves both sides null.
  it.each([
    ['hook unavailable', { ...buildHpi({ portfolio: -50, benchmark: 0 }), status: 'unavailable' }],
    ['payload unavailable', buildHpi({ portfolio: -50, benchmark: 0, status: 'unavailable' })],
    [
      'vsBenchmark insufficient_history',
      buildHpi({
        portfolio: -50,
        benchmark: 0,
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
    ],
    [
      'dates misaligned with the index',
      buildHpi({
        portfolio: -50,
        benchmark: 0,
        index: { observationDate: '2026-05-13', previousDate: '2026-05-12' },
      }),
    ],
    [
      'coverage incomplete',
      buildHpi({
        portfolio: -50,
        benchmark: 0,
        coverage: { eligibleCount: 3, pricedCount: 2, excludedWarrantCount: 0 },
      }),
    ],
    [
      'disclosure reordered',
      buildHpi({ portfolio: -50, benchmark: 0, disclosures: [...DISCLOSURES].reverse() }),
    ],
    [
      'disclosure repeated',
      buildHpi({
        portfolio: -50,
        benchmark: 0,
        disclosures: [...DISCLOSURES.slice(0, 3), 'excludes_warrants'],
      }),
    ],
    [
      'warrant count missing',
      buildHpi({ portfolio: -50, benchmark: 0, coverage: { eligibleCount: 3, pricedCount: 3 } }),
    ],
    [
      'comparison date not a real calendar date',
      buildHpi({ portfolio: -50, benchmark: 0, date: '2026-02-30', previous: '2026-02-27' }),
    ],
    ['hook loading', { status: 'loading', data: null }],
    ['no state', null],
  ])('no verdict unless the HPI pair is admitted (%s)', (_label, holdingsPriceIndex) => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      analysisHistory: baseHistory,
      holdingsPriceIndex,
    })

    expect(result.state).toBe('insufficient-data')
    expect(result.portfolioReturnPct).toBeNull()
    expect(result.marketReturnPct).toBeNull()
    expect(result.hpiComparison).toBeUndefined()
    expect(JSON.stringify(result)).not.toMatch(/-50/)
    expect(result.headline).toBe('今天先不跟大盤比')
  })

  it('legacy sources passed alongside a non-admitted HPI state never reach the verdict', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      analysisHistory: baseHistory,
      holdingsPriceIndex: { status: 'loading', data: null },
      // every pre-HPI input the old resolveReturns read; the engine no longer accepts them
      portfolioReturnPct: 1.5,
      benchmarkReturnPct: 0.2,
      x1Benchmark: {
        status: 'ready',
        data: { status: 'ready', latestPortfolioReturnPct: 1.5, latestBenchmarkReturnPct: 0.2 },
      },
      marketSnapshot: {
        taiexPct: 0.2,
        taiexChangePct: 0.2,
        indexPct: 0.2,
        portfolioFloatPct: 1.5,
        portfolioTodayPnlPct: 1.5,
      },
      dailyReport: {
        taiexPct: 0.2,
        totalTodayPnlPct: 1.5,
        todayTotalPnlPct: 1.5,
        todayRetPct: 1.5,
      },
      todayTotalPnl: 3000,
      totalVal: 200000,
    })
    expect(result.state).toBe('insufficient-data')
    expect(result.portfolioReturnPct).toBeNull()
    expect(result.marketReturnPct).toBeNull()
  })

  it('conservative copy is verbatim and promises nothing about data arriving', () => {
    const result = buildDashboardHeroHeadline({ holdingsPriceIndex: null })
    expect(result).toMatchObject({
      headline: '今天先不跟大盤比',
      highlight: '先不跟大盤比',
      subheadline: '目前沒有可核對的持股價格與大盤（0050）比較。',
      subcopy: '目前沒有可核對的持股價格與大盤（0050）比較。',
    })
    expect(JSON.stringify(result)).not.toMatch(/資料尚未齊全|等資料更新/)
  })

  it('the claim path carries the HPI comparison basis (latest date + four disclosures in order)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio: 1.5, benchmark: 0.5 }),
    })
    expect(result.hasUsableDailyEvidence).toBe(true)
    expect(result.hpiComparison.latestDate).toBe('2026-05-12')
    expect(result.hpiComparison.disclosures.map((line) => line.text)).toEqual([
      '只看持股價格',
      '不含股息、現金與入出金',
      '權證 1 檔不計入',
      '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
    ])
  })

  it('the no-claim path still produces the comparison basis without a dated claim', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      holdingsPriceIndex: buildHpi({ portfolio: 1.5, benchmark: 0.5 }),
    })
    expect(result.hasUsableDailyEvidence).toBe(false)
    expect(result.claimDay).toBeNull()
    expect(result.headline).toMatch(/大盤/)
    expect(result.hpiComparison.latestDate).toBe('2026-05-12')
  })

  it.each([
    [
      'alignedDayCount 0',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 0 },
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '已累積 0 天，要 21 天',
    ],
    [
      'alignedDayCount 20',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 20 },
        vsBenchmark: { status: 'unavailable', reason: 'benchmark_missing' },
      }),
      '已累積 20 天，要 21 天',
    ],
    [
      'alignedDayCount omitted',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
    [
      'alignedDayCount null',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: null },
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
    [
      'alignedDayCount 21 while unavailable',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 21 },
        vsBenchmark: { status: 'unavailable', reason: 'period_mismatch' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
    [
      'payload unavailable with alignedDayCount',
      buildHpi({
        portfolio: 1.5,
        benchmark: 0.5,
        status: 'unavailable',
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 6 },
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
  ])('conservative subheadline/subcopy for %s', (_label, holdingsPriceIndex, expected) => {
    const result = buildDashboardHeroHeadline({ holdingsPriceIndex })
    expect(result.headline).toBe('今天先不跟大盤比')
    expect(result.subheadline).toBe(expected)
    expect(result.subcopy).toBe(expected)
  })

  it('m4: ready vsBenchmark with alignedDayCount 20 stays conservative (已累積 20 天，要 21 天); 21 or omitted compares', () => {
    const at20 = buildDashboardHeroHeadline({
      today: '2027-01-22',
      dailyReport: null,
      analysisHistory: [],
      holdingsPriceIndex: buildHpi({
        portfolio: 1.84,
        benchmark: 1.8,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 20 },
      }),
    })
    expect(at20.headline).toBe('今天先不跟大盤比')
    expect(at20.subheadline).toBe('已累積 20 天，要 21 天')
    expect(at20.hpiComparison).toBeUndefined()

    const at21 = buildDashboardHeroHeadline({
      today: '2027-01-22',
      dailyReport: null,
      analysisHistory: [],
      holdingsPriceIndex: buildHpi({
        portfolio: 1.84,
        benchmark: 1.8,
        index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 21 },
      }),
    })
    expect(at21.hpiComparison).toBeTruthy()
    expect(at21.headline).not.toBe('今天先不跟大盤比')

    const omitted = buildDashboardHeroHeadline({
      today: '2027-01-22',
      dailyReport: null,
      analysisHistory: [],
      holdingsPriceIndex: buildHpi({
        portfolio: 1.84,
        benchmark: 1.8,
      }),
    })
    expect(omitted.hpiComparison).toBeTruthy()
  })

  it('aggregateOnly omits 0050 from conservative copy and keeps all states free of 0050', () => {
    const cases = [
      [
        'unavailable without count',
        buildHpi({
          portfolio: 1.5,
          benchmark: 0.5,
          vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
        }),
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        'alignedDayCount null',
        buildHpi({
          portfolio: 1.5,
          benchmark: 0.5,
          index: {
            observationDate: '2026-05-12',
            previousDate: '2026-05-11',
            alignedDayCount: null,
          },
          vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
        }),
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        'alignedDayCount 21 while unavailable',
        buildHpi({
          portfolio: 1.5,
          benchmark: 0.5,
          index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 21 },
          vsBenchmark: { status: 'unavailable', reason: 'period_mismatch' },
        }),
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        'alignedDayCount 6',
        buildHpi({
          portfolio: 1.5,
          benchmark: 0.5,
          index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 6 },
          vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
        }),
        '已累積 6 天，要 21 天',
      ],
      [
        'lead',
        buildHpi({
          portfolio: 1.8,
          benchmark: 0.4,
          index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 21 },
        }),
        null,
      ],
      [
        'lag',
        buildHpi({
          portfolio: -0.8,
          benchmark: 0.4,
          index: { observationDate: '2026-05-12', previousDate: '2026-05-11', alignedDayCount: 21 },
        }),
        null,
      ],
      [
        'old date',
        buildHpi({
          portfolio: 1.2,
          benchmark: 0.4,
          latestDate: '2026-05-08',
          previousDate: '2026-05-07',
          index: { observationDate: '2026-05-08', previousDate: '2026-05-07', alignedDayCount: 21 },
        }),
        null,
      ],
    ]
    for (const [label, holdingsPriceIndex, expectedSubheadline] of cases) {
      const result = buildDashboardHeroHeadline({
        today: '2026-05-12',
        holdingsPriceIndex,
        aggregateOnly: true,
      })
      const text = [result.headline, result.highlight, result.subheadline, result.subcopy]
        .filter(Boolean)
        .join('\n')
      expect(text, label).not.toContain('0050')
      if (expectedSubheadline !== null) {
        expect(result.subheadline, label).toBe(expectedSubheadline)
        expect(result.subcopy, label).toBe(expectedSubheadline)
      }
    }
    const retailFallback = buildDashboardHeroHeadline({ holdingsPriceIndex: null })
    expect(retailFallback.subheadline).toBe('目前沒有可核對的持股價格與大盤（0050）比較。')
  })

  // expected pairs are written out from DASHBOARD 契約 5's table, not read from the source
  it('locks all 22 {headline, highlight} pairs; no 指數／市場／盤面 subject survives', () => {
    const pairs = Object.values(HEADLINE_CANDIDATES).flat()
    expect(pairs).toEqual([
      { headline: '今天大盤給順風。\n持倉有接到，但先別急著慶祝。', highlight: '有接到' },
      { headline: '大盤往上走。\n這組持股沒有漏接。', highlight: '沒有漏接' },
      { headline: '大盤把球傳過來。\n持倉至少有打出去。', highlight: '有打出去' },
      { headline: '大盤只是加速。\n你的持倉跑得更快。', highlight: '跑得更快' },
      { headline: '大盤在前進。\n這組持股直接超車。', highlight: '直接超車' },
      { headline: '大盤漲得很漂亮。\n這組持股還沒跟上。', highlight: '還沒跟上' },
      { headline: '大盤有給機會。\n持倉今天沒有接住。', highlight: '沒有接住' },
      { headline: '大盤往前一段。\n這組持股還在原地。', highlight: '還在原地' },
      { headline: '大盤往前一點。\n持倉沒有表態。', highlight: '沒有表態' },
      { headline: '今天不是跌不跌。\n是誰跌得比大盤還重。', highlight: '比大盤還重' },
      { headline: '大盤往下壓。\n持倉也被一起帶下去。', highlight: '一起帶下去' },
      { headline: '大盤摔得重。\n這組持股只退半步。', highlight: '只退半步' },
      { headline: '今天大盤跌得重。\n持倉沒有完全失守。', highlight: '沒有完全失守' },
      { headline: '大盤在降溫。\n這組持股反而有火。', highlight: '反而有火' },
      { headline: '大盤往後退。\n持倉自己往前走。', highlight: '自己往前走' },
      { headline: '大盤往後一點。\n持倉沒有跟著退。', highlight: '沒有跟著退' },
      { headline: '大盤小退。\n持倉也只是小退。', highlight: '只是小退' },
      { headline: '大盤只是回一下。\n持倉跌得像有事。', highlight: '跌得像有事' },
      { headline: '大盤有給方向。\n這組持股走反了。', highlight: '走反了' },
      { headline: '大盤沒什麼動。\n持倉自己交了成績。', highlight: '自己交了成績' },
      { headline: '大盤在等方向。\n持倉也還沒表態。', highlight: '還沒表態' },
      { headline: '大盤沒有太大動作。\n持倉先往後退。', highlight: '先往後退' },
    ])
    for (const { headline, highlight } of pairs) {
      expect(headline).toContain(highlight)
      expect(headline).not.toMatch(/指數|市場|盤面|對比大盤/)
    }
  })

  it('registers every HEADLINE_CANDIDATES highlight in CANDIDATE_DIRECTION_BY_HIGHLIGHT', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'src/lib/dashboardHeadlineEngine.js'),
      'utf8'
    )
    const block = source.match(/const CANDIDATE_DIRECTION_BY_HIGHLIGHT = \{([\s\S]*?)\}/)?.[1]
    expect(block).toBeTruthy()
    const entries = [...block.matchAll(/^\s*([^:\s]+)\s*:\s*'([^']+)'/gm)].map((m) => [m[1], m[2]])
    const registry = new Map(entries)
    expect(registry.size).toBe(entries.length)
    for (const [key, direction] of registry) {
      expect(['lead', 'lag', 'neutral'], `${key} direction`).toContain(direction)
    }
    const highlights = Object.values(HEADLINE_CANDIDATES)
      .flat()
      .map((item) => item.highlight)
    expect(highlights).toHaveLength(22)
    expect(new Set(highlights).size).toBe(22)
    expect([...registry.keys()].sort()).toEqual([...highlights].sort())
  })

  it('missed and pending subcopy use the HPI wording', () => {
    const missed = buildDashboardHeroHeadline({
      holdings: [{ code: 'W', name: '弱股', todayPnl: -100 }],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio: -1.2, benchmark: 0.6 }),
    })
    expect(missed.validationStatus).toBe('missed')
    expect(missed.subcopy).toContain('的判斷今天沒有得到價格支持')
    expect(missed.subcopy).not.toContain('市場')
  })

  it.each([
    ['盤面大漲，持倉跟著漲', 1.2, 1.3, /有接到|沒有漏接|有打出去/],
    ['盤面大漲，持倉卻跌下來', -0.8, 1.4, /還沒跟上|沒有接住|走反了/],
    ['盤面大漲，持倉沒有動靜', 0.05, 1.2, /還在原地|沒有表態/],
    ['盤面大跌，持倉跟著跌', -1.4, -1.3, /比大盤還重|一起帶下去/],
    ['盤面大跌，持倉卻逆勢上漲', 0.8, -1.2, /反而有火|自己往前走/],
    ['盤面大跌，持倉緩跌', -0.5, -1.4, /只退半步|沒有完全失守/],
    ['盤面小漲，持倉跟著漲', 0.5, 0.4, /有接到|沒有漏接|有打出去/],
    ['盤面小漲，持倉大漲', 1.8, 0.4, /跑得更快|直接超車/],
    ['盤面小漲，持倉緩跌', -0.5, 0.4, /走反了/],
    ['盤面小漲，持倉持平', 0.1, 0.5, /還在原地|沒有表態/],
    ['盤面小跌，持倉卻逆勢大漲', 1.8, -0.4, /反而有火|自己往前走/],
    ['盤面小跌，持倉上漲', 0.6, -0.4, /反而有火|自己往前走/],
    ['盤面小跌，持倉持平', 0.1, -0.4, /沒有跟著退/],
    ['盤面小跌，持倉跟著小跌', -0.5, -0.4, /只是小退/],
    ['盤面小跌，持倉卻大跌', -1.3, -0.4, /跌得像有事/],
  ])('maps %s to a non-generic headline', (_label, portfolio, benchmark, headlinePattern) => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '3017', name: '奇鋐', todayPnl: 1200 },
        { code: '3013', name: '晟銘電', todayPnl: -500 },
      ],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio, benchmark }),
    })

    expect(result.headline).toMatch(headlinePattern)
    expect(result.highlight).toBeTruthy()
    expect(result.subcopy).not.toContain('{')
    expect(result.subcopy).toMatch(/奇鋐|晟銘電|散熱鏈|收盤分析/)
  })

  const LEAD_COPY_RE =
    /跑得更快|直接超車|只退半步|沒有完全失守|反而有火|自己往前走|沒有跟著退|自己交了成績/
  const LAG_COPY_RE = /還沒跟上|沒有接住|還在原地|沒有表態|比大盤還重|跌得像有事|走反了|先往後退/

  it('M1: enforces relative direction across the entire -4.0% to +4.0% grid (0.1% step, no claim)', () => {
    const violations = []
    for (let p = -40; p <= 40; p += 1) {
      for (let m = -40; m <= 40; m += 1) {
        const portfolio = p / 10
        const benchmark = m / 10
        const result = buildDashboardHeroHeadline({
          today: '2027-01-22',
          dailyReport: null,
          analysisHistory: [],
          holdingsPriceIndex: buildHpi({ portfolio, benchmark }),
        })
        const hasLead = LEAD_COPY_RE.test(result.headline)
        const hasLag = LAG_COPY_RE.test(result.headline)
        if (p > m && hasLag) {
          violations.push(`lead(${portfolio} vs ${benchmark}) got lag: ${result.headline}`)
        } else if (p < m && hasLead) {
          violations.push(`lag(${portfolio} vs ${benchmark}) got lead: ${result.headline}`)
        } else if (p === m && (hasLead || hasLag)) {
          violations.push(`tie(${portfolio} vs ${benchmark}) got directional: ${result.headline}`)
        }
        if (violations.length >= 10) break
      }
      if (violations.length >= 10) break
    }
    expect(violations).toEqual([])
  })

  it.each([
    ['+1.8 vs +3.0 (strong-up lag)', 1.8, 3, 'lag'],
    ['-0.5 vs -0.3 (small-down lag)', -0.5, -0.3, 'lag'],
    ['-2.0 vs -3.0 (strong-down lead)', -2, -3, 'lead'],
    ['+2.0 vs +2.0 (tie)', 2, 2, 'tie'],
    ['-2.0 vs -2.0 (tie)', -2, -2, 'tie'],
    ['+0.2 vs +0.2 (tie)', 0.2, 0.2, 'tie'],
    ['-0.2 vs -0.2 (tie)', -0.2, -0.2, 'tie'],
    ['0.0 vs 0.0 (tie)', 0, 0, 'tie'],
  ])(
    'M1: %s keeps headline direction consistent with and without claim',
    (_label, portfolio, benchmark, expectedDir) => {
      for (const analysisHistory of [[], baseHistory]) {
        const result = buildDashboardHeroHeadline({
          today: '2027-01-22',
          dailyReport: null,
          analysisHistory,
          holdingsPriceIndex: buildHpi({ portfolio, benchmark }),
        })
        expect(result.hpiComparison).toBeTruthy()
        if (expectedDir === 'lead') {
          expect(result.headline).not.toMatch(LAG_COPY_RE)
        } else if (expectedDir === 'lag') {
          expect(result.headline).not.toMatch(LEAD_COPY_RE)
        } else {
          expect(result.headline).not.toMatch(LEAD_COPY_RE)
          expect(result.headline).not.toMatch(LAG_COPY_RE)
        }
      }
    }
  )

  it('uses evidence copy when prior analysis is confirmed', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio: 1.5, benchmark: 0.5 }),
    })

    expect(result.validationStatus).toBe('confirmed')
    expect(result.subcopy).toContain('散熱鏈轉強')
    expect(result.subcopy).toContain('奇鋐')
  })

  it('does NOT feature a missing-price holding (undeterminable score) as a contributor on a down day (fake-0 #9)', () => {
    // A missing-price holding has no resolvable today-pnl → estimateHoldingTodayScore is null (not a fabricated 0).
    // Under the old `|| 0`, its score 0 OUTRANKED the real losers (0 > -30) and got featured as the day's top
    // contributor. It must be skipped from the ranking entirely, so a REAL loser is surfaced instead.
    const result = buildDashboardHeroHeadline({
      holdings: [
        {
          code: 'MISSING',
          name: '缺價股',
          qty: 100,
          cost: 100,
          price: 0,
          value: null,
          pnl: null,
          pct: null,
          integrityIssue: 'missing-price',
        },
        { code: 'L1', name: '真跌甲', todayPnl: -10 },
        { code: 'L2', name: '真跌乙', todayPnl: -20 },
        { code: 'L3', name: '真跌丙', todayPnl: -30 },
      ],
      analysisHistory: [],
      holdingsPriceIndex: buildHpi({ portfolio: -1.5, benchmark: -0.5 }),
    })
    expect(result.subcopy).not.toContain('缺價股')
  })

  it('still ranks a REAL flat holding (explicit 0) — 0 is honest, only null is skipped (fake-0 #9)', () => {
    // Guard against over-correction: a genuine explicit-0 today-pnl must still participate in ranking.
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: 'FLAT', name: '持平股', todayPnl: 0 },
        { code: 'L1', name: '真跌甲', todayPnl: -20 },
      ],
      analysisHistory: [],
      holdingsPriceIndex: buildHpi({ portfolio: -1.0, benchmark: -0.5 }),
    })
    // FLAT (0) > 真跌甲 (-20), so 持平股 is the honest top — it is NOT skipped.
    expect(result.subcopy).toContain('持平股')
  })

  it('does not rank cumulative P&L as today contribution when daily fields are absent', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: 'CUM', name: '累計冠軍', pnl: 999999, unrealizedPnl: 999999 },
        { code: 'TODAY', name: '今日真貢獻', todayPnl: 10, pnl: 1 },
      ],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio: 1, benchmark: 0 }),
    })

    expect(result.validationStatus).toBe('confirmed')
    expect(result.subcopy).toContain('今天主要貢獻來自 今日真貢獻')
    expect(result.subcopy).not.toContain('累計冠軍')
  })

  it('does not name a holding when every available P&L field is cumulative', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: 'CUM1', name: '累計冠軍', pnl: 999999 },
        { code: 'CUM2', name: '累計第二', unrealizedPnl: 500000, totalPnl: 600000 },
      ],
      analysisHistory: baseHistory,
      holdingsPriceIndex: buildHpi({ portfolio: 1, benchmark: 0 }),
    })

    expect(result.validationStatus).toBe('confirmed')
    expect(result.subcopy).not.toContain('累計冠軍')
    expect(result.subcopy).not.toContain('累計第二')
  })

  it('falls back to a no-evidence subcopy when there is no recent daily report (2 holdings → singular)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 800 },
        { code: '2454', name: '聯發科', todayPnl: -300 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.1, benchmark: 0 }),
    })

    expect(result.validationStatus).toBe('none')
    expect(result.hasUsableDailyEvidence).toBe(false)
    expect(result.headline).toMatch(/大盤/)
    expect(result.hpiComparison?.latestDate).toBe('2026-05-12')
    expect(result.subcopy).toContain('今天沒有可引用的前幾日判斷')
    expect(result.subcopy).toContain('台積電')
    // R3 (Codex-as-Qwen substitute R2 · 2026-05-24): with only 2 distinct
    // identities the dual `最強/最弱/各抓一組` template manufactures groups.
    // Singular template fires instead.
    expect(result.subcopy).not.toContain('最弱的')
    expect(result.subcopy).not.toContain('各抓一組')
  })

  it('R3: single-holding no-evidence subcopy uses direction-neutral singular template', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '2330', name: '台積電', todayPnl: 800 }],
      holdingsPriceIndex: buildHpi({ portfolio: 0.1, benchmark: 0 }),
    })
    expect(result.subcopy).toContain('今天沒有可引用的前幾日判斷')
    expect(result.subcopy).toContain('台積電')
    expect(result.subcopy).not.toContain('最弱的')
    expect(result.subcopy).not.toContain('落後持股')
  })

  it('R3: down single-holding singular template still reads naturally (direction-neutral)', () => {
    // Codex-as-Qwen R2 C.2 finding: `先看 X 撐住的位置` reads wrong for
    // a portfolio that is DOWN today. Direction-neutral phrasing fixes it.
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '2330', name: '台積電', todayPnl: -800 }],
      holdingsPriceIndex: buildHpi({ portfolio: -1.0, benchmark: 0 }),
    })
    expect(result.subcopy).toContain('台積電')
    // The "撐住" verb made claims it shouldn't for a down position.
    expect(result.subcopy).not.toContain('撐住的位置')
  })

  it('R3: tied / all-zero scores do not fabricate 最強/最弱 ranks (Codex R2 reject #2)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 0 },
        { code: '2454', name: '聯發科', todayPnl: 0 },
        { code: '2317', name: '鴻海', todayPnl: 0 },
        { code: '2382', name: '廣達', todayPnl: 0 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0, benchmark: 0 }),
    })
    expect(result.subcopy).toContain('今天沒有可引用的前幾日判斷')
    expect(result.subcopy).not.toContain('最強的')
    expect(result.subcopy).not.toContain('最弱的')
  })

  it('R3: duplicate holding rows (same code) collapse to single identity (Codex R2 reject #3)', () => {
    const result = buildDashboardHeroHeadline({
      // Two lots of 2330 — pre-fix surfaced as `最強的 台積電、台積電`.
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 500 },
        { code: '2330', name: '台積電', todayPnl: 300 },
        { code: '2454', name: '聯發科', todayPnl: -100 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.5, benchmark: 0 }),
    })
    expect(result.subcopy).not.toMatch(/台積電、台積電/)
    // 2 distinct identities → singular template, top scorer is 台積電.
    expect(result.subcopy).toContain('台積電')
    expect(result.subcopy).not.toContain('最弱的')
  })

  it('R3: 4+ distinct holdings with real spread emit the dual 最強/最弱 template', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 800 },
        { code: '2454', name: '聯發科', todayPnl: 400 },
        { code: '2317', name: '鴻海', todayPnl: -200 },
        { code: '2382', name: '廣達', todayPnl: -500 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    expect(result.subcopy).toContain('最強的')
    expect(result.subcopy).toContain('最弱的')
    expect(result.subcopy).toContain('各抓一組')
    // Top set and weak set must NOT overlap.
    expect(result.subcopy).not.toMatch(/台積電、聯發科.*聯發科、台積電/)
  })

  // R4 (Codex-as-Qwen substitute R3 · 2026-05-24): the R3 dedupe key was
  // raw text, so `2330` + `2330.TW` or `code:'2330'` + `name:'台積電'`
  // (no code) still leaked `最強的 台積電、台積電`. R4 canonicalizes the
  // identity and adds a label→code recovery pass.
  it('R4: TW ticker suffix variants (2330 vs 2330.TW) collapse to one identity', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 500 },
        { code: '2330.TW', name: '台積電', todayPnl: 300 },
        { code: '2454', name: '聯發科', todayPnl: -100 },
        { code: '2317', name: '鴻海', todayPnl: -200 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    expect(result.subcopy).not.toMatch(/台積電、台積電/)
    // 3 distinct canonical identities → singular template, not dual.
    expect(result.subcopy).not.toContain('各抓一組')
    expect(result.subcopy).toContain('今天先盯著')
  })

  it('R4: code-missing row merges with coded sibling of the same display name', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 500 },
        { name: '台積電', todayPnl: 300 }, // code missing, recovers from sibling
        { code: '2454', name: '聯發科', todayPnl: -100 },
        { code: '2317', name: '鴻海', todayPnl: -200 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    expect(result.subcopy).not.toMatch(/台積電、台積電/)
    expect(result.subcopy).not.toContain('各抓一組')
  })

  it('R4: TWO suffix and uppercase variants normalize', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330.tw', name: '台積電', todayPnl: 500 },
        { code: '2330.TWO', name: '台積電', todayPnl: 300 },
        { code: '2454', name: '聯發科', todayPnl: -100 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    // 2 distinct canonical identities (2330 + 2454).
    expect(result.subcopy).not.toMatch(/台積電、台積電/)
    expect(result.subcopy).toContain('今天先盯著')
  })

  // R5 (Codex-as-Qwen substitute R4 · 2026-05-24):
  // R4-1: `{ code:'2330', name:'' }` + `{ name:'台積電' }` leaked
  //       `最強的 2330、台積電`. Trust-tracking guard downgrades to singular
  //       when displayed identities lack verified code↔label evidence.
  // R4-2: whitespace primary `code` was truthy and masked valid alias
  //       fields. `firstNormalizedText` picks the first NORMALIZED truthy
  //       value so whitespace fields don't shadow real ones.
  it('R5: whitespace-only primary code does not mask a valid alias field (Codex R4-2)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '   ', stockCode: '2330', name: '台積電', todayPnl: 600 },
        { code: '2330', name: 'TSMC', todayPnl: 500 },
        { code: '2454', name: '聯發科', todayPnl: -100 },
        { code: '2317', name: '鴻海', todayPnl: -200 },
        { code: '2382', name: '廣達', todayPnl: -500 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    // Row 1's stockCode=2330 must canonicalize, NOT fall through to
    // identity `L:台積電`. So row 1 and row 2 merge to one C:2330 entry.
    expect(result.subcopy).not.toMatch(/台積電、TSMC/)
    expect(result.subcopy).not.toMatch(/TSMC、台積電/)
  })

  // R6 (Codex-as-Qwen substitute R5 · 2026-05-24):
  // R5-1: `{ stockCode: '2330', todayPnl: 1000 }` rendered as `這檔` because
  //       `formatHoldingLabel` only checked `name/displayName/code`, not the
  //       alias fields the canonical-identity helper accepts. Fix: alias-aware
  //       fallback + canonical-code display when row has no name at all.
  it('R6: stockCode-only row displays the ticker, not 這檔 placeholder (Codex R5-1)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ stockCode: '2330', todayPnl: 1000 }],
      holdingsPriceIndex: buildHpi({ portfolio: 1.0, benchmark: 0 }),
    })
    expect(result.subcopy).not.toContain('這檔')
    expect(result.subcopy).toContain('2330')
  })

  it('R6: symbol-only row displays the ticker, not 這檔', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ symbol: '2330', todayPnl: 1000 }],
      holdingsPriceIndex: buildHpi({ portfolio: 1.0, benchmark: 0 }),
    })
    expect(result.subcopy).not.toContain('這檔')
    expect(result.subcopy).toContain('2330')
  })

  it('R6: ticker-only row displays the ticker, not 這檔', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ ticker: '2330', todayPnl: 1000 }],
      holdingsPriceIndex: buildHpi({ portfolio: 1.0, benchmark: 0 }),
    })
    expect(result.subcopy).not.toContain('這檔')
    expect(result.subcopy).toContain('2330')
  })

  it('R6: no-identity row is skipped (does not surface 這檔)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ todayPnl: 1000 }, { code: '2454', name: '聯發科', todayPnl: 300 }],
      holdingsPriceIndex: buildHpi({ portfolio: 0.5, benchmark: 0 }),
    })
    expect(result.subcopy).not.toContain('這檔')
  })

  it('R5: empty-name coded row + code-missing same-name row downgrades dual to singular (Codex R4-1)', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '', todayPnl: 600 },
        { name: '台積電', todayPnl: 500 },
        { code: '2454', name: '聯發科', todayPnl: -100 },
        { code: '2317', name: '鴻海', todayPnl: -200 },
        { code: '2382', name: '廣達', todayPnl: -500 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.2, benchmark: 0 }),
    })
    // Cannot infer 2330 === 台積電 without a master list. Honest move:
    // downgrade to singular so we don't claim both are separate winners.
    expect(result.subcopy).not.toMatch(/2330、台積電/)
    expect(result.subcopy).not.toMatch(/台積電、2330/)
    expect(result.subcopy).not.toContain('各抓一組')
    expect(result.subcopy).toContain('今天先盯著')
  })

  it('R4: aliased ticker fields (stockCode / symbol / ticker) participate in dedupe', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [
        { code: '2330', name: '台積電', todayPnl: 500 },
        { stockCode: '2330', name: '台積電', todayPnl: 200 },
        { symbol: '2330', name: '台積電', todayPnl: 100 },
        { ticker: '2330', name: '台積電', todayPnl: 100 },
      ],
      holdingsPriceIndex: buildHpi({ portfolio: 0.5, benchmark: 0 }),
    })
    expect(result.subcopy).not.toMatch(/台積電、台積電/)
  })

  it('returns conservative headline when portfolio return is missing', () => {
    const result = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: null, benchmark: 0.5 }),
      analysisHistory: [],
    })

    expect(result.state).toBe('insufficient-data')
    expect(result.portfolioReturnPct).toBeNull()
    // one missing side nulls both (DASHBOARD 契約 5)
    expect(result.marketReturnPct).toBeNull()
    expect(result.headline).toBe('今天先不跟大盤比')
  })

  it('treats string zero returns as real flat data, not insufficient data', () => {
    const result = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: '0', benchmark: '0' }),
      analysisHistory: [],
    })

    expect(result.state).not.toBe('insufficient-data')
    expect(result.portfolioReturnPct).toBe(0)
    expect(result.marketReturnPct).toBe(0)
    expect(result.relativeReturnPct).toBe(0)
    expect(result.portfolioRegime).toBe('flat')
    expect(result.marketRegime).toBe('flat')
  })

  it('rejects boolean and whitespace fallback return aliases instead of coercing to 1/0', () => {
    const result = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: true, benchmark: '   ' }),
      analysisHistory: [],
    })

    expect(result.state).toBe('insufficient-data')
    expect(result.portfolioReturnPct).toBeNull()
    expect(result.marketReturnPct).toBeNull()
  })

  it('returns conservative headline when benchmark is missing', () => {
    const result = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: 0.3, benchmark: null }),
      analysisHistory: [],
    })

    expect(result.state).toMatch(/pending|insufficient/i)
  })

  it('uses canonical selector for recent claim, not history[0]', () => {
    const oldFailed = {
      id: 1,
      aiInsight: 'old',
      analysisStatus: 'failed',
    }
    const recentUsable = {
      id: 99,
      aiInsight: 'recent good',
      analysisStatus: 'succeeded',
      stockSignalMeta: { validCount: 5 },
    }

    const result = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: 1.5, benchmark: 1.0 }),
      analysisHistory: [oldFailed, recentUsable],
    })

    expect(JSON.stringify(result)).toContain('recent good')
    expect(JSON.stringify(result)).not.toContain('old')

    const staleUsable = {
      id: 1,
      aiInsight: 'old usable',
      analysisStatus: 'succeeded',
      stockSignalMeta: { validCount: 5 },
    }
    const sortedResult = buildDashboardHeroHeadline({
      holdingsPriceIndex: buildHpi({ portfolio: 1.5, benchmark: 1.0 }),
      analysisHistory: [staleUsable, recentUsable],
    })

    expect(JSON.stringify(sortedResult)).toContain('recent good')
    expect(JSON.stringify(sortedResult)).not.toContain('old usable')
  })

  it('skips a newer failed report and uses the latest usable daily evidence', () => {
    const result = buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      dailyReport: BAD_DAILY_REPORT_2026_05_13,
      analysisHistory: [BAD_DAILY_REPORT_2026_05_13, GOOD_DAILY_REPORT_2026_05_12],
      holdingsPriceIndex: buildHpi({ portfolio: 1.2, benchmark: 0.4 }),
    })

    expect(result.hasUsableDailyEvidence).toBe(true)
    expect(result.evidenceRefs[0]).toMatchObject({
      date: '5/12',
      type: 'daily-report',
    })
    expect(result.subcopy).toContain('今日收盤分析完成')
    expect(result.subcopy).not.toContain('5/13')
  })

  it('SCAN-R4 #2b (superseded by 契約 5): todayTotalPnl／totalVal can no longer produce a verdict', () => {
    for (const todayPnlHasPriceData of [false, true]) {
      const result = buildDashboardHeroHeadline({
        holdings: [{ code: '2330', name: '台積電', qty: 100 }],
        todayTotalPnl: 0,
        totalVal: 200000,
        todayPnlHasPriceData,
        holdingsPriceIndex: null,
      })
      expect(result.state).toBe('insufficient-data')
      expect(result.portfolioRegime).not.toBe('flat')
      expect(result.headline).not.toContain('持倉沒有表態')
    }
  })
})

// Issue #1203 完成條件：HPI 不可用時，每個舊來源各自一支 witness。HPI-6 之前的 resolveReturns
// （b8ab4e9d^:src/lib/dashboardHeadlineEngine.js:301-356）是 firstFiniteNumber 鏈：前面的來源在場時，
// 後面的來源就算漏進 verdict 也看不到，所以先逐一隔離每個來源，再跑持股側 × 大盤側的全部組合。
// 報告類來源一律疊在可用的 GOOD_DAILY_REPORT_2026_05_12 上：舊碼只把通過 selectLatestDailyReport 的
// 報告交給 resolveReturns（b8ab4e9d^ :553-567），只有數字的空殼報告會先被篩掉，那幾格就測不到東西。
describe('dashboardHeadlineEngine · legacy return sources never reach the verdict (#1203)', () => {
  const P = 7.77
  const M = 3.33
  const readyX1 = (data) => ({ status: 'ready', data: { status: 'ready', ...data } })
  const report = (fields) => ({ ...GOOD_DAILY_REPORT_2026_05_12, ...fields })
  // three ways a report reaches the engine: dailyReport, analysisHistory only, and dailyReport with an
  // explicit top-level marketSnapshot: null (the old `marketSnapshot || report.marketSnapshot` reads the
  // nested one only then — a missing key and an explicit null are different inputs)
  const viaDaily = (fields) => ({ dailyReport: report(fields) })
  const viaHistory = (fields) => ({ analysisHistory: [report(fields)] })
  const viaDailyNullSnapshot = (fields) => ({ marketSnapshot: null, dailyReport: report(fields) })

  const portfolioSources = (v) => ({
    portfolioReturnPct: { portfolioReturnPct: v },
    'x1Benchmark.latestPortfolioReturnPct': {
      x1Benchmark: readyX1({ latestPortfolioReturnPct: v }),
    },
    'marketSnapshot.portfolioFloatPct': { marketSnapshot: { portfolioFloatPct: v } },
    'marketSnapshot.portfolioTodayPnlPct': { marketSnapshot: { portfolioTodayPnlPct: v } },
    'todayTotalPnl／totalVal': {
      todayTotalPnl: typeof v === 'string' ? String(Number(v) * 1000) : v * 1000,
      totalVal: typeof v === 'string' ? '100000' : 100000,
    },
    ...Object.fromEntries(
      [
        ['totalTodayPnlPct', { totalTodayPnlPct: v }],
        ['todayTotalPnlPct', { todayTotalPnlPct: v }],
        ['todayRetPct', { todayRetPct: v }],
        ['marketSnapshot.portfolioFloatPct', { marketSnapshot: { portfolioFloatPct: v } }],
        ['marketContext.portfolioTodayPnlPct', { marketContext: { portfolioTodayPnlPct: v } }],
      ].flatMap(([name, fields]) => [
        [`dailyReport.${name}`, viaDaily(fields)],
        [`analysisHistory[0].${name}`, viaHistory(fields)],
      ])
    ),
    'marketSnapshot:null ＋ dailyReport.marketSnapshot.portfolioFloatPct': viaDailyNullSnapshot({
      marketSnapshot: { portfolioFloatPct: v },
    }),
    'marketSnapshot:null ＋ dailyReport.marketContext.portfolioTodayPnlPct': viaDailyNullSnapshot({
      marketContext: { portfolioTodayPnlPct: v },
    }),
  })
  const marketSources = (v) => ({
    benchmarkReturnPct: { benchmarkReturnPct: v },
    'x1Benchmark.latestBenchmarkReturnPct': {
      x1Benchmark: readyX1({ latestBenchmarkReturnPct: v }),
    },
    'marketSnapshot.taiexPct': { marketSnapshot: { taiexPct: v } },
    'marketSnapshot.taiexChangePct': { marketSnapshot: { taiexChangePct: v } },
    'marketSnapshot.indexPct': { marketSnapshot: { indexPct: v } },
    ...Object.fromEntries(
      [
        ['taiexPct', { taiexPct: v }],
        ['marketSnapshot.taiexPct', { marketSnapshot: { taiexPct: v } }],
        ['marketContext.indexPct', { marketContext: { indexPct: v } }],
      ].flatMap(([name, fields]) => [
        [`dailyReport.${name}`, viaDaily(fields)],
        [`analysisHistory[0].${name}`, viaHistory(fields)],
      ])
    ),
    'marketSnapshot:null ＋ dailyReport.marketSnapshot.taiexPct': viaDailyNullSnapshot({
      marketSnapshot: { taiexPct: v },
    }),
    'marketSnapshot:null ＋ dailyReport.marketContext.indexPct': viaDailyNullSnapshot({
      marketContext: { indexPct: v },
    }),
  })
  const FORMS = { number: [P, M], string: [String(P), String(M)] }

  // HPI states that are not an admitted pair; the last two still carry the comparison numbers
  const HPI_STATES = {
    null: null,
    idle: { status: 'idle', data: null, error: null },
    loading: { status: 'loading', data: null, error: null },
    error: { status: 'error', data: null, error: new Error('network') },
    'error with the previous ready payload still attached': {
      ...buildHpi({ portfolio: P, benchmark: M }),
      status: 'error',
    },
    'ready, vsBenchmark unavailable but still carrying both returns': buildHpi({
      portfolio: P,
      benchmark: M,
      vsBenchmark: {
        status: 'unavailable',
        reason: 'insufficient_history',
        latestDate: '2026-05-12',
        previousDate: '2026-05-11',
        portfolioReturnPct: P,
        benchmarkReturnPct: M,
      },
    }),
  }

  const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value)
  // deep merge; a later explicit null never erases an earlier record (that pair then has a real snapshot)
  function merge(a, b) {
    const out = { ...a }
    for (const [key, value] of Object.entries(b)) {
      if (value === null && isRecord(out[key])) continue
      out[key] = isRecord(value) && isRecord(out[key]) ? merge(out[key], value) : value
    }
    return out
  }

  const run = (legacy, holdingsPriceIndex) =>
    buildDashboardHeroHeadline({
      holdings: [{ code: '3017', name: '奇鋐', todayPnl: 1200 }],
      analysisHistory: baseHistory,
      ...legacy,
      holdingsPriceIndex,
    })
  // every way a verdict could show; an empty list means the hero stayed conservative
  function verdictLeaks(result) {
    const leaks = []
    if (result.state !== 'insufficient-data') leaks.push(`state=${result.state}`)
    if (result.portfolioReturnPct !== null) leaks.push(`portfolio=${result.portfolioReturnPct}`)
    if (result.marketReturnPct !== null) leaks.push(`market=${result.marketReturnPct}`)
    if (result.relativeReturnPct != null) leaks.push(`relative=${result.relativeReturnPct}`)
    if (result.hpiComparison !== undefined) leaks.push('hpiComparison present')
    if (result.headline !== '今天先不跟大盤比') leaks.push(`headline=${result.headline}`)
    if (result.highlight !== '先不跟大盤比') leaks.push(`highlight=${result.highlight}`)
    return leaks
  }

  const portfolioNames = Object.keys(portfolioSources(P))
  const marketNames = Object.keys(marketSources(M))

  it('source lists are complete (17 portfolio-side, 13 market-side, identical across forms)', () => {
    expect(portfolioNames).toHaveLength(17)
    expect(marketNames).toHaveLength(13)
    for (const [p, m] of Object.values(FORMS)) {
      expect(Object.keys(portfolioSources(p))).toEqual(portfolioNames)
      expect(Object.keys(marketSources(m))).toEqual(marketNames)
    }
  })

  describe.each(Object.entries(HPI_STATES))('HPI %s', (_hpiName, holdingsPriceIndex) => {
    it.each(
      Object.entries(FORMS).flatMap(([form, [p, m]]) => [
        ...Object.entries(portfolioSources(p)).map(([name, input]) => [`${name} (${form})`, input]),
        ...Object.entries(marketSources(m)).map(([name, input]) => [`${name} (${form})`, input]),
      ])
    )('one source alone: %s', (_name, legacy) => {
      expect(verdictLeaks(run(legacy, holdingsPriceIndex)).join('; ')).toBe('')
    })

    it('every portfolio-side × market-side pair, as numbers and as strings (17 × 13 × 2)', () => {
      const leaking = []
      for (const [form, [p, m]] of Object.entries(FORMS)) {
        const ps = portfolioSources(p)
        const ms = marketSources(m)
        for (const [pName, pInput] of Object.entries(ps)) {
          for (const [mName, mInput] of Object.entries(ms)) {
            const leaks = verdictLeaks(run(merge(pInput, mInput), holdingsPriceIndex))
            if (leaks.length) leaking.push(`${pName} ＋ ${mName} (${form}): ${leaks.join(', ')}`)
          }
        }
      }
      // the message lists the first leaking pairs, so a red run says which sources and how
      const withValue = leaking.filter((line) => /portfolio=|market=|relative=/.test(line)).length
      expect(
        `${leaking.length} leaking, ${withValue} with a leaked return\n${leaking.slice(0, 12).join('\n')}`
      ).toBe('0 leaking, 0 with a leaked return\n')
    })
  })
})

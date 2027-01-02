import { describe, expect, it } from 'vitest'
import {
  buildHoldingGlanceRows,
  classifyHoldingWinLoss,
  formatSignedMoney,
  formatSignedPct,
  countWinsLosses,
  resolveChampionHolding,
  resolveDangerHolding,
  resolveHoldingGlanceMetric,
  summarizeHoldingsGlance,
} from '../../src/lib/holdingsGlanceMetrics.js'

const holdings = [
  { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
  { code: '2454', name: '聯發科', qty: 4, cost: 1200, price: 1100, type: '股票' },
  { code: '700001', name: '短線權證', qty: 1000, cost: 2, price: 2.2, type: '當沖權證' },
]

describe('lib/holdingsGlanceMetrics', () => {
  it('leaves missing-cost P&L uncomputed for both calculated and explicit values', () => {
    const holding = { ...holdings[0], cost: null }
    expect(classifyHoldingWinLoss(holding)).toBe('uncomputed')
    expect(classifyHoldingWinLoss(holding, { hasExplicitPnl: true, pnl: null })).toBe('uncomputed')
  })

  it('classifies explicit gains and losses with thousands separators', () => {
    const classify = (pnl) => classifyHoldingWinLoss(holdings[0], { hasExplicitPnl: true, pnl })
    expect(classify('1,080')).toBe('win')
    expect(classify('-1,080')).toBe('loss')
  })

  it('resolves cumulative P&L from normalized holdings math', () => {
    const metric = resolveHoldingGlanceMetric(holdings[0], null, 'cumulative')

    expect(metric).toMatchObject({
      code: '2330',
      mode: 'cumulative',
      pnl: 500,
      marketValue: 9500,
      hasPnl: true,
      hasPct: true,
      source: 'holdings',
    })
    expect(metric.pct).toBeCloseTo(5.56, 2)
  })

  it('keeps a cumulative missing-cost holding out of P&L and return signals', () => {
    const metric = resolveHoldingGlanceMetric(
      { code: '2454', name: '聯發科', qty: 1, cost: null, price: 1200, type: '股票' },
      null,
      'cumulative'
    )

    expect(metric).toMatchObject({
      code: '2454',
      marketValue: 1200,
      pnl: null,
      pct: null,
      hasPnl: false,
      hasPct: false,
      hasData: false,
      source: 'holdings',
    })
  })

  it('C1: returns missing (null) for a missing-price holding, not a fabricated -100% wipeout', () => {
    // A holding the feed could not price is normalized to price=0 / value=0 / pnl=-cost /
    // pct=-100 with integrityIssue='missing-price'. Without the guard the cumulative path
    // returns the fabricated pnl (getHoldingUnrealizedPnl → holding.pnl = -60000, finite),
    // so the table P&L hero / SpectrumView / AgateView would all show −$60,000 / −100%.
    const missing = {
      code: '6488',
      name: '環球晶',
      qty: 100,
      cost: 600,
      price: 0,
      value: 0,
      pnl: -60000,
      pct: -100,
      integrityIssue: 'missing-price',
    }
    for (const mode of ['cumulative', 'today']) {
      const metric = resolveHoldingGlanceMetric(missing, null, mode)
      expect(metric).toMatchObject({
        code: '6488',
        pnl: null,
        pct: null,
        marketValue: null,
        hasPnl: false,
        hasPct: false,
        hasData: false,
        source: 'missing',
      })
    }
  })

  it('keeps structural missing-price rows out of win/loss counts and reports their coverage', () => {
    const book = [
      { code: '2330', qty: 10, cost: 10, price: 20 },
      { code: '6488', qty: 10, cost: 10, price: null },
    ]
    const summary = summarizeHoldingsGlance(book, null, 'cumulative')

    expect(countWinsLosses(book, 'cumulative')).toEqual({ wins: 1, losses: 0 })
    expect(summary).toMatchObject({
      wins: 1,
      losses: 0,
      totalCount: 2,
      missingPriceCount: 1,
      headline: '1 順風 · 0 逆風 · 0 當沖',
    })
  })

  it('resolves daily P&L only from matching daily report rows', () => {
    const metric = resolveHoldingGlanceMetric(
      holdings[0],
      {
        changes: [{ code: ' 2330 ', todayPnl: 1200, changePct: 1.25 }],
      },
      'today'
    )

    expect(metric).toMatchObject({
      code: '2330',
      mode: 'today',
      pnl: 1200,
      pct: 1.25,
      hasData: true,
      source: 'dailyReport.changes',
    })
  })

  it('does not coerce missing daily P&L to zero', () => {
    const metric = resolveHoldingGlanceMetric(
      holdings[1],
      {
        changes: [{ code: '2454', changePct: -0.8 }],
      },
      'today'
    )

    expect(metric.pnl).toBeNull()
    expect(metric.pct).toBe(-0.8)
    expect(metric.hasPnl).toBe(false)
    expect(metric.hasPct).toBe(true)
  })

  it('does not fall back to holding daily fields when the report row is missing today P&L', () => {
    const metric = resolveHoldingGlanceMetric(
      { ...holdings[0], todayPnl: 88, todayPct: 0.9 },
      {
        changes: [{ code: '2330', changePct: 1.25 }],
      },
      'today'
    )

    expect(metric.pnl).toBeNull()
    expect(metric.pct).toBe(1.25)
    expect(metric.source).toBe('dailyReport.changes')
  })

  it('keeps today mode empty when the daily report has no change rows', () => {
    const metric = resolveHoldingGlanceMetric(
      { ...holdings[0], todayPnl: 88, todayPct: 0.9 },
      { changes: [] },
      'today'
    )
    const summary = summarizeHoldingsGlance(holdings, { changes: [] }, 'today')

    expect(metric).toMatchObject({
      pnl: null,
      pct: null,
      hasData: false,
      source: 'missing',
    })
    expect(summary.netPnl).toBeNull()
    expect(summary.hasAnyPnl).toBe(false)
  })

  it('builds sorted rows with portfolio weight and dossier industry', () => {
    const rows = buildHoldingGlanceRows({
      holdings,
      metricMode: 'cumulative',
      portfolioTotalValue: 15900,
      dossierByCode: new Map([['2454', { code: '2454', industry: 'IC 設計' }]]),
    })

    expect(rows.map((row) => row.code)).toEqual(['700001', '2330', '2454'])
    expect(rows.find((row) => row.code === '2330')?.weightPct).toBeCloseTo(59.75, 2)
    expect(rows.find((row) => row.code === '2454')?.industry).toBe('IC 設計')
  })

  it('already sorts missing metrics null-last instead of mixing them with a true zero P&L', () => {
    const rows = buildHoldingGlanceRows({
      holdings: [
        { code: 'MISSING', qty: 10, cost: 10, price: null },
        { code: 'ZERO', qty: 10, cost: 10, price: 10 },
        { code: 'WIN', qty: 10, cost: 10, price: 20 },
      ],
      metricMode: 'cumulative',
    })

    expect(rows.map((row) => row.code)).toEqual(['WIN', 'ZERO', 'MISSING'])
    expect(rows[1].metric.pnl).toBe(0)
    expect(rows[2].metric.pnl).toBeNull()
  })

  it('summarizes header counts and keeps net P&L equal to visible row metric sum', () => {
    const dailyReport = {
      changes: [
        { code: '2330', todayPnl: 1200, changePct: 1.25 },
        { code: '2454', todayPnl: -300, changePct: -0.8 },
        { code: '700001', todayPnl: 200, changePct: 3.4 },
      ],
    }
    const summary = summarizeHoldingsGlance(holdings, dailyReport, 'today')
    const rows = buildHoldingGlanceRows({ holdings, dailyReport, metricMode: 'today' })
    const rowSum = rows.reduce((sum, row) => sum + (row.metric.pnl || 0), 0)

    expect(summary.headline).toBe('1 順風 · 1 逆風 · 1 當沖')
    expect(summary.wins).toBe(2)
    expect(summary.losses).toBe(1)
    expect(summary.netPnl).toBe(rowSum)
    expect(summary).toMatchObject({
      coveredCount: 3,
      expectedCount: 3,
      missingCount: 0,
      isFullyCovered: true,
    })
    expect(formatSignedMoney(summary.netPnl)).toBe('+$1,100')
    expect(formatSignedPct(-1.234)).toBe('-1.23%')
  })

  it('marks a partial today P&L sum as incomplete instead of treating any row as full coverage', () => {
    const summary = summarizeHoldingsGlance(
      holdings,
      {
        changes: [
          { code: '2330', todayPnl: 1200, changePct: 1.25 },
          { code: '2454', changePct: -0.8 },
          { code: '700001', todayPnl: 200, changePct: 3.4 },
        ],
      },
      'today'
    )

    expect(summary.netPnl).toBe(1400)
    expect(summary.hasAnyPnl).toBe(true)
    expect(summary).toMatchObject({
      coveredCount: 2,
      expectedCount: 3,
      missingCount: 1,
      isFullyCovered: false,
    })
  })

  it('keeps explicitly inapplicable positions outside the today P&L denominator', () => {
    const summary = summarizeHoldingsGlance(
      [
        holdings[0],
        { code: 'CASH', name: '現金', qty: 1, type: 'cash' },
        { code: '9999', name: '今日新部位', qty: 10, cost: 50, price: 50 },
      ],
      {
        changes: [
          { code: '2330', todayPnl: 1200, changePct: 1.25 },
          { code: '9999', todayPnl: null, todayPnlApplicable: false },
        ],
      },
      'today'
    )

    expect(summary).toMatchObject({
      coveredCount: 1,
      expectedCount: 1,
      missingCount: 0,
      isFullyCovered: true,
    })
  })

  it('does not round sub-dollar signed money to zero', () => {
    expect(formatSignedMoney(0.42)).toBe('+$0.42')
    expect(formatSignedMoney(-0.42)).toBe('-$0.42')
    expect(formatSignedMoney(null)).toBe('—')
  })

  // 2026-06-02 W1-D-sign (cross-LLM deep scan P1):
  // Pre-fix `formatSignedMoney(0)` returned `$0` and
  // `formatSignedPct(0)` returned `0.00%` — zero lost its sign
  // because the local impl used `number > 0 ? '+' : number < 0 ? '-' : ''`.
  // Canonical `formatSignedPct` in dailyReportHelpers.js uses `>= 0`,
  // so the two exports drifted. Lock the canonical semantic here.
  it('formats zero with a positive sign (W1-D-sign)', () => {
    expect(formatSignedMoney(0)).toBe('+$0')
    expect(formatSignedMoney(-0)).toBe('+$0')
    expect(formatSignedPct(0)).toBe('+0.00%')
    expect(formatSignedPct(-0)).toBe('+0.00%')
  })

  it('SCAN-R4 part 2: a fractionally-negative value that rounds to zero keeps the + sign, never -$0/-0.00%', () => {
    // Sign was chosen from the raw value before rounding, so -0.004 → "-$0.00" and -0.001 → "-0.00%".
    // Rounding first (roundForSignedDisplay) makes both the non-negative form.
    expect(formatSignedMoney(-0.004)).toBe('+$0.00')
    expect(formatSignedPct(-0.001)).toBe('+0.00%')
    // A genuinely-negative amount that does NOT round to zero keeps its sign.
    expect(formatSignedMoney(-0.4)).toBe('-$0.40')
    expect(formatSignedPct(-1.234)).toBe('-1.23%')
  })

  // 2026-06-02 W1-D-sign R2 (Codex hostile review §327 A2, C4):
  // The duplicate exports (`formatSignedMoney`/`formatSignedPct` in
  // holdingsGlanceMetrics.js) still delegate to `toNullableNumber`.
  // Pre-R2 that helper let `Number([85]) === 85` / `Number({valueOf:
  // () => 5}) === 5` / `Number(new Date()) === <timestamp>` through,
  // so holdings glance rendered fake `+$85` / `+85.00%` for malformed
  // metric values. R2 tightens `toNullableNumber` to type-guard;
  // these tests lock the behavior on the duplicate exports.
  it('rejects array inputs (formatSignedMoney/Pct, W1-D-sign R2)', () => {
    expect(formatSignedMoney([])).toBe('—')
    expect(formatSignedMoney([85])).toBe('—')
    expect(formatSignedMoney([1, 2])).toBe('—')
    expect(formatSignedPct([])).toBe('—')
    expect(formatSignedPct([85])).toBe('—')
    expect(formatSignedPct([1, 2])).toBe('—')
  })

  it('rejects object inputs even with valueOf (W1-D-sign R2)', () => {
    expect(formatSignedMoney({ valueOf: () => 5 })).toBe('—')
    expect(formatSignedMoney({})).toBe('—')
    expect(formatSignedPct({ valueOf: () => 5 })).toBe('—')
    expect(formatSignedPct({})).toBe('—')
  })

  it('rejects Date / Symbol / booleans / whitespace (W1-D-sign R2)', () => {
    expect(formatSignedMoney(new Date('2026-01-01'))).toBe('—')
    expect(formatSignedMoney(true)).toBe('—')
    expect(formatSignedMoney(false)).toBe('—')
    expect(formatSignedMoney('   ')).toBe('—')
    expect(formatSignedMoney(Symbol('x'))).toBe('—')
    expect(formatSignedPct(new Date('2026-01-01'))).toBe('—')
    expect(formatSignedPct(true)).toBe('—')
    expect(formatSignedPct(false)).toBe('—')
    expect(formatSignedPct('   ')).toBe('—')
    expect(formatSignedPct(Symbol('x'))).toBe('—')
  })

  it('does not throw on inputs that would crash Number() (W1-D-sign R2)', () => {
    const bomb = {
      valueOf() {
        throw new Error('coercion bomb')
      },
    }
    expect(() => formatSignedMoney(bomb)).not.toThrow()
    expect(formatSignedMoney(bomb)).toBe('—')
    expect(() => formatSignedPct(bomb)).not.toThrow()
    expect(formatSignedPct(bomb)).toBe('—')
  })

  it('resolves champion, danger, and win/loss counts for canonical header and callouts', () => {
    const dangerHoldings = [
      ...holdings,
      { code: '3013', name: '晟銘電', qty: 2, cost: 120, price: 90, signal: 'danger' },
    ]

    expect(resolveChampionHolding(dangerHoldings, 'cumulative')?.code).toBe('2330')
    expect(resolveDangerHolding(dangerHoldings)).toMatchObject({
      code: '3013',
      name: '晟銘電',
    })
    expect(countWinsLosses(dangerHoldings, 'cumulative')).toEqual({ wins: 2, losses: 2 })
  })

  it('accepts legacy daily metric as an alias for today', () => {
    const metric = resolveHoldingGlanceMetric(
      { code: '2330', qty: 10, cost: 900, price: 950, todayPnl: 88, todayPct: 0.9 },
      null,
      'daily'
    )

    expect(metric).toMatchObject({
      mode: 'today',
      pnl: 88,
      pct: 0.9,
      source: 'holdings',
    })
  })
})

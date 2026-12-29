// @vitest-environment jsdom

/**
 * Dashboard 首頁 視覺契約 lock tests.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/DASHBOARD-PAGE-DESIGN-LOCK.md
 *   🜕 .tmp/chips-design-v2/untitled/project/v2/panes.jsx:46-49 (RecapItem canonical) —— 此路徑未進版控且已不存在（`.tmp/` 是暫存區）。
 *   tracked bundle 的 docs/design-handoff/2026-06-09設計交接檔/project/v2/panes.jsx 是**另一版**
 *   （CHIPS LOCK 記 399 行，tracked 為 511 行），不可當同一份；
 *   本測試的契約以同目錄的 *-DESIGN-LOCK.md 為準。
 *
 * Trigger: BG drift-audit `wf_9535e63d` MED finding — RecapItem warn-tone
 * shipped C.down (deep gray) instead of C.ctaSoft (灰橘), breaking the
 * brand-orange editorial accent rule.
 */

import { render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const heroHookOverrides = vi.hoisted(() => ({ health: null }))
vi.mock('../../src/hooks/useUpstreamHealth.js', async (importOriginal) => {
  const original = await importOriginal()
  return {
    ...original,
    useUpstreamHealth: (...args) => heroHookOverrides.health ?? original.useUpstreamHealth(...args),
  }
})
import { DashboardPanel } from '../../src/components/overview/DashboardPanel.jsx'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { useHoldingsPriceIndex } from '../../src/hooks/useHoldingsPriceIndex.js'
import { API_ENDPOINTS } from '../../src/lib/apiEndpoints.js'
import { C } from '../../src/theme.js'

function rgbOfHex(hex) {
  const m = String(hex)
    .trim()
    .match(/^#?([0-9a-f]{6})$/i)
  if (!m) return String(hex).toLowerCase()
  const n = parseInt(m[1], 16)
  return `rgb(${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff})`
}
function canonColor(input) {
  const trimmed = String(input || '').trim()
  return trimmed.startsWith('#') ? rgbOfHex(trimmed) : trimmed.toLowerCase()
}

function buildProps(overrides = {}) {
  const props = {
    holdings: [
      { code: '2330', name: '台積電', qty: 1, cost: 900, price: 1000 },
      { code: '2454', name: '聯發科', qty: 1, cost: 1100, price: 1000 },
    ],
    morningNote: null,
    todayTotalPnl: 0,
    todayPnlHasPriceData: true,
    todayPnlIsStale: false,
    totalVal: 2000,
    totalCost: 2000,
    winners: [{ code: '2330', name: '台積電', pnl: 100, pct: 11.11 }],
    losers: [{ code: '2454', name: '聯發科', pnl: -100, pct: -9.09 }],
    latestInsight: null,
    newsEvents: [],
    urgentCount: 0,
    todayAlertSummary: '',
    reportRefreshMeta: {},
    marketPriceSync: null,
    resolvedTradingDay: '2026-06-13',
    ...overrides,
  }
  const owner = createPortfolioReadingsOwner()
  const portfolioId = props.portfolioId || 'me'
  const token = owner.begin(portfolioId, ['holdings'], { foreground: true })
  owner.acceptEvent(token, 'holdings', props.holdings)
  const portfolio = owner.getPortfolio(portfolioId)
  return {
    ...props,
    portfolioId,
    portfolioReadings: { activePortfolioId: portfolioId, fields: portfolio.fields },
  }
}

describe('Dashboard · DESIGN-LOCK · 契約 1 RecapItem top-border tone (MED)', () => {
  // Qwen R1 STRICT C2: assert recap items actually render FIRST so the
  // per-tone tests below aren't vacuous skips. If this fails, the
  // buildProps fixture stopped producing recap items and the whole §1
  // suite needs the fixture refreshed — not a silent pass.
  it('fixture renders at least one recap item (guards against vacuous skips)', () => {
    render(<DashboardPanel {...buildProps()} />)
    const items = screen.queryAllByTestId('dashboard-recap-item')
    expect(items.length).toBeGreaterThan(0)
  })

  it('positive recap item top-border uses C.cta orange', () => {
    render(<DashboardPanel {...buildProps()} />)
    const items = screen.queryAllByTestId('dashboard-recap-item')
    const positive = items.find((el) => el.getAttribute('data-tone') === 'positive')
    expect(positive).toBeDefined()
    const borderTop = positive.style.borderTop
    expect(borderTop).toContain('2px solid')
    expect(canonColor(borderTop)).toContain(canonColor(C.cta).split(',')[0])
  })

  it('warn recap item top-border uses C.ctaSoft (灰橘) NOT C.down (deep gray)', () => {
    render(<DashboardPanel {...buildProps()} />)
    const items = screen.queryAllByTestId('dashboard-recap-item')
    const warn = items.find((el) => el.getAttribute('data-tone') === 'warn')
    expect(warn).toBeDefined()
    const borderTop = warn.style.borderTop
    expect(borderTop).toContain('2px solid')
    // 紅線: must NOT be the negative-gray token.
    expect(canonColor(borderTop)).not.toContain(canonColor(C.down))
    expect(canonColor(borderTop)).not.toContain(canonColor(C.negative))
    // The cta-soft fallback (C.ctaSoft || C.cta) lands in the orange
    // family — assert it's NOT a pure gray hex.
    const pureGrayMatch = borderTop.match(/rgb\(\s*60,\s*60,\s*60\s*\)/i)
    expect(pureGrayMatch).toBeNull()
  })
})

describe('Dashboard · DESIGN-LOCK · 契約 2 紅線 NO red anywhere', () => {
  it('no inline style references a red color anywhere on the dashboard', () => {
    render(<DashboardPanel {...buildProps()} />)
    const all = document.querySelectorAll('[style]')
    const redRe =
      /rgb\(\s*(2[2-5]\d|255),\s*(0|[1-7]\d),\s*(0|[1-7]\d)\s*\)|#ff[0-3][0-9a-f]{3}|#e[0-3][0-9a-f]{3}/i
    for (const el of all) {
      const inline = el.getAttribute('style') || ''
      expect(inline).not.toMatch(redRe)
    }
  })
})

describe('Dashboard · DESIGN-LOCK · 契約 3 hero status caption (Qwen R1 STRICT C1)', () => {
  it('hero status caption carries data-testid + var(--cta) color (NOT red)', () => {
    render(<DashboardPanel {...buildProps()} />)
    const status = screen.getByTestId('dashboard-hero-status')
    expect(status).not.toBeNull()
    // Caption color must be cta orange per §「契約 3」, never red per §「契約 2」.
    expect(canonColor(status.style.color)).toBe(canonColor(C.cta))
    // Shows resolved as-of freshness, never a client-clock "just updated" stamp.
    expect(status.textContent).toMatch(/資料已更新|資料待補/)
    expect(status.textContent).toContain('截至 6/13')
    expect(status.textContent).not.toContain('資料剛剛更新')
  })

  it('hero status caption shows R6 fallback marker when asOfIsFallback is true', () => {
    render(<DashboardPanel {...buildProps({ asOfIsFallback: true })} />)
    const status = screen.getByTestId('dashboard-hero-status')
    expect(status.textContent).toContain('截至 6/13')
    expect(status.textContent).toContain('停在前一交易日')
  })

  it('partial same-day coverage keeps the day P&L on screen with its count, date and left-out holdings', () => {
    render(
      <DashboardPanel
        {...buildProps({
          holdingsDailyReport: {
            date: '2026/06/13',
            changes: [
              { code: '2330', todayPnl: 100, changePct: 1 },
              { code: '2454', todayPnl: null, changePct: null },
            ],
          },
          holdingsResolvedTradingDay: '2026/06/13',
        })}
      />
    )

    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('資料待補 1 檔')
    expect(screen.getByTestId('dashboard-poster-hero')).toHaveTextContent('6/13 P&L')
    expect(screen.getByTestId('dashboard-pnl-coverage')).toHaveTextContent(
      '1/2 檔有報價 · 截至 6/13 · 1 檔沒有當天報價，沒算在裡面'
    )
    expect(screen.queryByTestId('dashboard-portfolio-incomplete-note')).not.toBeInTheDocument()
  })
})

const CLAIM = '台積電 AI 鏈條繼續放量。'
const BASIS_COPY = '持股 vs 大盤（價格）｜大盤＝0050 價格報酬'
const BASIS_COPY_AGGREGATE_ONLY = '持股 vs 大盤（價格）'
const DISCLOSURE_TOKENS = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]
const DISCLOSURE_COPY = [
  '只看持股價格',
  '不含股息、現金與入出金',
  '權證 1 檔不計入',
  '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
]
const CONSERVATIVE_HEADLINE = '今天先不跟大盤比'

function hpi({
  portfolio = 1.3,
  benchmark = 0.4,
  status = 'ready',
  vsBenchmark = null,
  index = null,
  disclosures = DISCLOSURE_TOKENS,
  excludedWarrantCount = 1,
  drawdown = { status: 'ready', reason: null },
} = {}) {
  return {
    status,
    error: null,
    data: {
      status: 'ready',
      reason: null,
      basis: 'price-return',
      asOf: '2026-06-13',
      index: index ?? { observationDate: '2026-06-13', previousDate: '2026-06-12' },
      drawdown,
      vsBenchmark: vsBenchmark ?? {
        status: 'ready',
        reason: null,
        latestDate: '2026-06-13',
        previousDate: '2026-06-12',
        portfolioReturnPct: portfolio,
        benchmarkReturnPct: benchmark,
      },
      coverage: { eligibleCount: 1, pricedCount: 1, heldCount: 2, excludedWarrantCount },
      disclosures: [...disclosures],
    },
  }
}

function heroProps({ holdingsPriceIndexState = hpi(), viewMode, report = {}, ...rest } = {}) {
  return buildProps({
    holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
    totalVal: 950,
    todayTotalPnl: 12,
    resolvedTradingDay: '2026-06-13',
    viewMode,
    holdingsPriceIndexState,
    dailyReport: {
      id: 'hpi-report',
      date: '2026-06-13',
      analysisStage: 'summary',
      analysisStatus: 'succeeded',
      aiInsight: CLAIM,
      ...report,
    },
    ...rest,
  })
}

function setGate({ gate = null, collapse = false } = {}) {
  heroHookOverrides.health = { accuracyGate: gate, shouldCollapseBanners: collapse }
}

function assertComparisonShown({ headline, subcopy, basisCopy = BASIS_COPY }) {
  const hero = within(screen.getByTestId('dashboard-poster-hero'))
  const title = hero.getByTestId('dashboard-headline')
  expect(title.textContent.replace(/\s+/g, ' ')).toMatch(headline)
  const detail = hero.queryByTestId('dashboard-headline-subcopy')
  if (subcopy) expect(detail).toHaveTextContent(subcopy)
  else expect(detail).toBeNull()
  const basis = hero.getByTestId('dashboard-hero-comparison-basis')
  expect(basis).toHaveTextContent(basisCopy)
  if (basisCopy === BASIS_COPY_AGGREGATE_ONLY) {
    expect(basis.textContent).not.toContain('0050')
  }
  expect(basis).toHaveTextContent('截至 6/13')
  const lines = hero.getAllByTestId('dashboard-hero-disclosure')
  expect(lines.map((node) => node.getAttribute('data-token'))).toEqual(DISCLOSURE_TOKENS)
  expect(lines.map((node) => node.textContent)).toEqual(DISCLOSURE_COPY)
  const colorProbe = document.createElement('span')
  colorProbe.style.color = C.textMute
  for (const node of [basis, ...lines]) {
    expect(node.style.color).toBe(colorProbe.style.color)
    expect(node.closest('[aria-hidden="true"]')).toBeNull()
  }
  // order: headline → subcopy → basis → four disclosures
  let previous = detail || title
  for (const node of [basis, ...lines]) {
    expect(previous.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    previous = node
  }
  expect(hero.queryByTestId('dashboard-hero-composition-note')).toBeNull()
}

function assertNoComparison(headline = CONSERVATIVE_HEADLINE) {
  const hero = within(screen.getByTestId('dashboard-poster-hero'))
  if (headline) expect(hero.getByTestId('dashboard-headline').textContent.trim()).toBe(headline)
  expect(hero.queryByTestId('dashboard-hero-comparison-basis')).toBeNull()
  expect(hero.queryAllByTestId('dashboard-hero-disclosure')).toHaveLength(0)
  expect(hero.queryByTestId('dashboard-hero-composition-note')).toBeNull()
}

describe('Dashboard · DESIGN-LOCK · 契約 5 hero 相對判斷只吃 admitted HPI pair', () => {
  afterEach(() => {
    heroHookOverrides.health = null
  })

  it.each([
    ['confirmed', 1.3, 0.4, '這條先記一分'],
    ['mixed', 0.5, 0.4, '方向沒有錯'],
    ['missed', -0.8, 0.4, '沒有得到價格支持'],
    ['pending', -0.1, -0.6, '持股價格相對大盤'],
  ])(
    'admitted、claim %s：比較標題、subcopy、口徑行、四揭露依序',
    (_status, portfolio, benchmark, subcopy) => {
      setGate()
      render(
        <DashboardPanel
          {...heroProps({ holdingsPriceIndexState: hpi({ portfolio, benchmark }) })}
        />
      )
      assertComparisonShown({ headline: /大盤/, subcopy })
    }
  )

  it('admitted、insider-compressed、有 claim：候選比較標題可見 → 口徑行與揭露出現', () => {
    setGate()
    render(<DashboardPanel {...heroProps({ viewMode: 'insider-compressed' })} />)
    assertComparisonShown({
      headline: /大盤/,
      subcopy: null,
      basisCopy: BASIS_COPY_AGGREGATE_ONLY,
    })
    expect(screen.getByTestId('dashboard-poster-hero').textContent).not.toContain('0050')
  })

  it('admitted、無 claim：比較標題、口徑行、四揭露照印；不印 subcopy', () => {
    setGate()
    render(<DashboardPanel {...heroProps({ report: { aiInsight: '' }, dailyReport: null })} />)
    assertComparisonShown({ headline: /大盤/, subcopy: null })
    expect(screen.getByTestId('dashboard-poster-hero').textContent).not.toContain('補原因')
  })

  it('Q-T7: admitted 21 天、歷史只有固定格式報告：有比較大標、口徑行、四揭露；沒有「補原因」', () => {
    setGate()
    render(
      <DashboardPanel
        {...heroProps({
          holdingsPriceIndexState: hpi({
            index: {
              observationDate: '2026-06-13',
              previousDate: '2026-06-12',
              alignedDayCount: 21,
            },
          }),
          dailyReport: null,
          analysisHistory: [
            {
              id: 'fixed-1',
              date: '2026-06-13',
              reportFormat: 'fixed',
              analysisStatus: 'succeeded',
              aiInsight: '',
              fixedMarketNote: {
                schemaVersion: 1,
                kind: 'closing',
                dataDate: '2026-06-13',
                blocks: [],
              },
            },
          ],
        })}
      />
    )
    assertComparisonShown({ headline: /大盤/, subcopy: null })
    const heroText = screen.getByTestId('dashboard-poster-hero').textContent
    expect(heroText).not.toContain('補原因')
    expect(heroText).not.toContain('今日先看資料完整度')
  })

  it('m4: vsBenchmark ready 但 alignedDayCount 20 → 保守標題與「已累積 20 天，要 21 天」，無比較口徑或揭露', () => {
    setGate()
    render(
      <DashboardPanel
        {...heroProps({
          holdingsPriceIndexState: hpi({
            portfolio: 1.84,
            benchmark: 1.8,
            index: {
              observationDate: '2026-06-13',
              previousDate: '2026-06-12',
              alignedDayCount: 20,
            },
          }),
          dailyReport: null,
          analysisHistory: [],
        })}
      />
    )
    assertNoComparison()
    const hero = within(screen.getByTestId('dashboard-poster-hero'))
    expect(hero.getByTestId('dashboard-hero-comparison-note')).toHaveTextContent(
      '已累積 20 天，要 21 天'
    )
    expect(hero.queryByTestId('dashboard-headline-subcopy')).toBeNull()
  })

  it.each([
    [
      'Q-T6 alignedDayCount 20 (retail)',
      'retail',
      hpi({
        index: {
          observationDate: '2026-06-13',
          previousDate: '2026-06-12',
          alignedDayCount: 20,
        },
        vsBenchmark: { status: 'unavailable', reason: 'benchmark_missing' },
      }),
      '已累積 20 天，要 21 天',
    ],
    [
      'alignedDayCount 6 (insider-compressed)',
      'insider-compressed',
      hpi({
        index: {
          observationDate: '2026-06-13',
          previousDate: '2026-06-12',
          alignedDayCount: 6,
        },
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '已累積 6 天，要 21 天',
    ],
    [
      'alignedDayCount omitted',
      'retail',
      hpi({
        vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
    [
      'alignedDayCount 21 while unavailable',
      'retail',
      hpi({
        index: {
          observationDate: '2026-06-13',
          previousDate: '2026-06-12',
          alignedDayCount: 21,
        },
        vsBenchmark: { status: 'unavailable', reason: 'period_mismatch' },
      }),
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
    [
      'hook loading',
      'retail',
      { status: 'loading', data: null, error: null },
      '目前沒有可核對的持股價格與大盤（0050）比較。',
    ],
  ])(
    'Q-T6: %s (%s) → 保守標題下方顯示正確說明且無口徑行／subcopy',
    (_label, viewMode, state, expected) => {
      setGate()
      render(<DashboardPanel {...heroProps({ viewMode, holdingsPriceIndexState: state })} />)
      assertNoComparison()
      expect(screen.getByTestId('dashboard-hero-comparison-note')).toHaveTextContent(expected)
      expect(screen.queryByTestId('dashboard-headline-subcopy')).toBeNull()
    }
  )

  it.each(['retail', 'insider-compressed'])(
    'D-13: gate 橫幅顯示中、%s：保留 price headline，FinMind gate 另行顯示',
    (viewMode) => {
      setGate({ gate: { resource: 'dashboard', reason: 'quota-exceeded' } })
      render(<DashboardPanel {...heroProps({ viewMode })} />)
      const hero = within(screen.getByTestId('dashboard-poster-hero'))
      expect(hero.getByTestId('accuracy-gate-block')).toBeInTheDocument()
      expect(hero.getByTestId('dashboard-headline')).toBeInTheDocument()
      expect(hero.getByTestId('dashboard-headline').textContent).not.toContain('重點還沒有把握')
    }
  )

  it('gate 已收合、retail、有 claim：保留原 headline 與口徑行揭露', () => {
    setGate({ gate: { resource: 'dashboard', reason: 'quota-exceeded' }, collapse: true })
    render(<DashboardPanel {...heroProps()} />)
    assertComparisonShown({
      headline: /大盤/,
      subcopy: '這條先記一分',
    })
  })

  it('gate 已收合、insider、有 claim：D-13 財報閘門不擋跟大盤比，保留比較標題、口徑行與四揭露', () => {
    setGate({ gate: { resource: 'dashboard', reason: 'quota-exceeded' }, collapse: true })
    render(<DashboardPanel {...heroProps({ viewMode: 'insider-compressed' })} />)
    assertComparisonShown({
      headline: /大盤/,
      subcopy: null,
      basisCopy: BASIS_COPY_AGGREGATE_ONLY,
    })
    expect(screen.getByTestId('dashboard-poster-hero').textContent).not.toContain('0050')
  })

  it('insider-compressed 全狀態皆不出現 0050（大標、說明、累積天數、領先、落後、資料不全、舊資料）', () => {
    setGate()
    const states = [
      [
        '領先',
        hpi({
          portfolio: 1.8,
          benchmark: 0.4,
          index: { observationDate: '2026-06-13', previousDate: '2026-06-12', alignedDayCount: 21 },
        }),
        null,
      ],
      [
        '落後',
        hpi({
          portfolio: -0.8,
          benchmark: 0.4,
          index: { observationDate: '2026-06-13', previousDate: '2026-06-12', alignedDayCount: 21 },
        }),
        null,
      ],
      [
        '舊資料',
        hpi({
          portfolio: 1.2,
          benchmark: 0.4,
          index: { observationDate: '2026-06-12', previousDate: '2026-06-11', alignedDayCount: 21 },
          vsBenchmark: {
            status: 'ready',
            reason: null,
            latestDate: '2026-06-12',
            previousDate: '2026-06-11',
            portfolioReturnPct: 1.2,
            benchmarkReturnPct: 0.4,
          },
        }),
        null,
      ],
      [
        '累積天數',
        hpi({
          index: { observationDate: '2026-06-13', previousDate: '2026-06-12', alignedDayCount: 6 },
          vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
        }),
        '已累積 6 天，要 21 天',
      ],
      [
        '資料不全（無天數）',
        hpi({
          index: {
            observationDate: '2026-06-13',
            previousDate: '2026-06-12',
            alignedDayCount: null,
          },
          vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' },
        }),
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        '資料不全（滿 21 天仍不可用）',
        hpi({
          index: { observationDate: '2026-06-13', previousDate: '2026-06-12', alignedDayCount: 21 },
          vsBenchmark: { status: 'unavailable', reason: 'period_mismatch' },
        }),
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        'hook loading',
        { status: 'loading', data: null, error: null },
        '目前沒有可核對的持股價格與大盤比較。',
      ],
      [
        'hook error',
        { status: 'error', data: null, error: new Error('x') },
        '目前沒有可核對的持股價格與大盤比較。',
      ],
    ]
    for (const [label, holdingsPriceIndexState, expectedNote] of states) {
      const { unmount } = render(
        <DashboardPanel
          {...heroProps({
            viewMode: 'insider-compressed',
            holdingsPriceIndexState,
            ...(label === '舊資料' ? { report: { date: '2026-06-11' } } : {}),
          })}
        />
      )
      const hero = screen.getByTestId('dashboard-poster-hero')
      const attrs = [...hero.querySelectorAll('*')].flatMap((el) =>
        [...el.attributes].map((attr) => attr.value)
      )
      expect(`${hero.textContent || ''}\n${attrs.join('\n')}`, label).not.toContain('0050')
      if (expectedNote) {
        expect(screen.getByTestId('dashboard-hero-comparison-note'), label).toHaveTextContent(
          expectedNote
        )
      }
      unmount()
    }
  })

  it.each([
    [
      'insufficient_history',
      hpi({ vsBenchmark: { status: 'unavailable', reason: 'insufficient_history' } }),
    ],
    [
      'benchmark_missing',
      hpi({ vsBenchmark: { status: 'unavailable', reason: 'benchmark_missing' } }),
    ],
    ['period_mismatch', hpi({ vsBenchmark: { status: 'unavailable', reason: 'period_mismatch' } })],
    ['hook loading', { status: 'loading', data: null, error: null }],
    ['hook error', { status: 'error', data: null, error: new Error('x') }],
  ])('vsBenchmark %s：保守標題逐字，無口徑行、無揭露', (_label, holdingsPriceIndexState) => {
    setGate()
    render(<DashboardPanel {...heroProps({ holdingsPriceIndexState })} />)
    assertNoComparison()
  })

  it.each([
    ['report totalTodayPnlPct／taiexPct', { report: { totalTodayPnlPct: 1.3, taiexPct: 0.4 } }],
    [
      'report marketSnapshot',
      { report: { marketSnapshot: { taiexPct: 0.4, portfolioFloatPct: 1.3 } } },
    ],
    [
      'report marketContext',
      { report: { marketContext: { indexPct: 0.4, portfolioTodayPnlPct: 1.3 } } },
    ],
    [
      'report todayTotalPnlPct／todayRetPct',
      { report: { todayTotalPnlPct: 1.3, todayRetPct: 1.3, taiexPct: 0.4 } },
    ],
    ['todayTotalPnl／totalVal', { todayTotalPnl: 300, totalVal: 20000 }],
    [
      'marketSnapshot prop',
      { marketSnapshot: { taiexPct: 0.4, taiexChangePct: 0.4, portfolioFloatPct: 1.3 } },
    ],
    [
      'x1Benchmark prop',
      {
        x1Benchmark: {
          status: 'ready',
          data: { status: 'ready', latestPortfolioReturnPct: 1.3, latestBenchmarkReturnPct: 0.4 },
        },
      },
    ],
  ])('未 admitted，但 %s 給了數值：保守標題', (_label, extra) => {
    setGate()
    render(
      <DashboardPanel
        {...heroProps({
          holdingsPriceIndexState: { status: 'loading', data: null, error: null },
          ...extra,
        })}
      />
    )
    assertNoComparison()
  })

  it.each([
    ['權證數缺', hpi({ excludedWarrantCount: null })],
    ['權證數負', hpi({ excludedWarrantCount: -1 })],
    ['token 缺', hpi({ disclosures: DISCLOSURE_TOKENS.slice(0, 3) })],
    ['token 重複', hpi({ disclosures: [...DISCLOSURE_TOKENS.slice(0, 3), 'excludes_warrants'] })],
    ['token 未知', hpi({ disclosures: [...DISCLOSURE_TOKENS.slice(0, 3), 'x'] })],
    ['token 錯序', hpi({ disclosures: [...DISCLOSURE_TOKENS].reverse() })],
  ])('admitted 但 %s：保守標題', (_label, holdingsPriceIndexState) => {
    setGate()
    render(<DashboardPanel {...heroProps({ holdingsPriceIndexState })} />)
    assertNoComparison()
  })

  it('跨面：drawdown ready、vsBenchmark 不可用 → hero 保守，Overview 卡仍 ready', async () => {
    setGate()
    const state = hpi({ vsBenchmark: { status: 'unavailable', reason: 'benchmark_missing' } })
    state.data.drawdown = {
      status: 'ready',
      reason: null,
      drawdownPct: -4.2,
      currentDrawdownPct: -1,
      peakDate: '2026-06-01',
      troughDate: '2026-06-05',
    }
    render(<DashboardPanel {...heroProps({ holdingsPriceIndexState: state })} />)
    assertNoComparison()
    const { KpiCards } = await import('../../src/components/overview/KpiCards.jsx')
    render(<KpiCards portfolios={[]} holdingsPriceIndexState={state} />)
    const card = document.querySelector('[data-kpi-label="持股價格回撤"]')
    expect(card).toHaveTextContent('-4.2%')
  })

  // production path: useAppRuntimeWorkflows calls useHoldingsPriceIndex(activePortfolioId) and the
  // composer hands that state to the hero; this harness runs the real hook against a stubbed fetch
  it.each(['me', '9990'])(
    'portfolio %s：fetch URL 帶自己的 id，hero 用同一份 state 顯示比較',
    async (portfolioId) => {
      setGate()
      const body = hpi().data
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ...body, portfolioId }),
      }))
      vi.stubGlobal('fetch', fetchMock)
      function Harness() {
        const state = useHoldingsPriceIndex(portfolioId)
        return <DashboardPanel {...heroProps({ holdingsPriceIndexState: state })} />
      }
      render(<Harness />)
      await screen.findByTestId('dashboard-hero-comparison-basis')
      expect(fetchMock).toHaveBeenCalledWith(
        `${API_ENDPOINTS.HOLDINGS_PRICE_INDEX}?portfolioId=${portfolioId}`,
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
      assertComparisonShown({ headline: /大盤/, subcopy: '這條先記一分' })
      vi.unstubAllGlobals()
    }
  )

  it('舊的過渡期揭露（契約 4）不再出現在任何狀態', () => {
    setGate()
    for (const holdingsPriceIndexState of [hpi(), { status: 'loading', data: null }]) {
      const { unmount } = render(<DashboardPanel {...heroProps({ holdingsPriceIndexState })} />)
      expect(screen.queryByTestId('dashboard-hero-composition-note')).toBeNull()
      expect(document.body.textContent).not.toContain('這是持股與大盤的估算比較')
      unmount()
    }
  })
})

import { mergeFinmindHistory } from '../../src/lib/finmindHistory.js'

describe('#1478 · FinMind degraded 三態逐字契約', () => {
  const expected = [
    [
      'quota-exceeded',
      'FinMind 本輪查詢額度已用盡。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪查詢額度已用盡。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪查詢額度已用盡。本機沒有可用歷史資料，本輪未取得資料。',
    ],
    [
      'api-timeout',
      'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪查詢逾時。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪查詢逾時。本機沒有可用歷史資料，本輪未取得資料。',
    ],
    [
      'upstream-schema-error',
      'FinMind 本輪回傳資料格式異常。沿用已保存資料。截至 10/15。本輪未取得資料。',
      'FinMind 本輪回傳資料格式異常。沿用已保存資料。來源日期未知。本輪未取得資料。',
      'FinMind 本輪回傳資料格式異常。本機沒有可用歷史資料，本輪未取得資料。',
    ],
  ]
  for (const [reason, ...messages] of expected) {
    for (const [index, history] of ['known', 'unknown', 'zero'].entries()) {
      it(`${reason}/${history} keeps its own value and source date`, () => {
        const data =
          history === 'zero'
            ? []
            : [{ ...(history === 'known' ? { date: '2026-10-15' } : {}), per: 20 }]
        const state = {
          error: { reason },
          degraded: true,
          fetchedAt: '2026-10-17T12:00:00+08:00',
          fallbackSnapshot: { cacheTs: Date.parse('2026-10-17T12:00:00+08:00') },
        }
        const dossier = {
          code: '2330',
          freshness: { fundamentals: 'stale' },
          finmindDegraded: { reason },
          finmind: mergeFinmindHistory(
            { valuation: data },
            { valuation: [] },
            { valuation: state },
            '2330'
          ),
        }
        render(
          <DashboardPanel
            {...buildProps({
              holdingDossiers: [dossier],
              dataRefreshRows: [{ code: '2330', degradedReason: reason }],
            })}
          />
        )
        const row = screen.getByTestId('finmind-degraded-row')
        expect(row.getAttribute('data-code')).toBe('2330')
        expect(row.getAttribute('data-dataset')).toBe('valuation')
        expect(row.getAttribute('data-source-date')).toBe(history === 'known' ? '2026-10-15' : null)
        expect(row.querySelector('[data-testid="finmind-degraded-message"]').textContent).toBe(
          messages[index]
        )
        expect(row.textContent).not.toMatch(/前一版|資料更新中|10\/17/)
        if (history !== 'zero')
          expect(row.querySelector('[data-testid="finmind-history-values"]').textContent).toBe(
            '本益比: 20'
          )
        else expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
        expect(row.querySelectorAll('.as-of-label')).toHaveLength(history === 'known' ? 1 : 0)
      })
    }
  }
})

import { fireEvent } from '@testing-library/react'
import { resolveDashboardAccuracyGate } from '../../src/lib/accuracyGateUi.js'

it('#1478 dismiss/collapse retain failure, original value/date, and never grant confirmation', () => {
  const dossier = {
    code: '2330',
    freshness: { fundamentals: 'stale' },
    finmindDegraded: { reason: 'api-timeout' },
    finmind: mergeFinmindHistory(
      { valuation: [{ date: '2026-10-15', per: 20 }] },
      { valuation: [] },
      { valuation: { error: { reason: 'api-timeout' }, degraded: true } },
      '2330'
    ),
  }
  const gate = resolveDashboardAccuracyGate({
    holdingDossiers: [dossier],
    dataRefreshRows: [{ degradedReason: 'api-timeout' }],
  })
  heroHookOverrides.health = { accuracyGate: gate, shouldCollapseBanners: false }
  const props = buildProps({ holdingDossiers: [dossier] })
  const { rerender } = render(<DashboardPanel {...props} />)
  expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
  fireEvent.click(screen.getByTestId('accuracy-gate-dismiss'))
  expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
  expect(screen.getByTestId('finmind-degraded-message').textContent).toBe(
    'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。'
  )
  expect(screen.getByTestId('finmind-history-values').textContent).toBe('本益比: 20')
  expect(screen.queryByTestId('dashboard-headline-confidence-chip')).toBeNull()
  heroHookOverrides.health = { accuracyGate: gate, shouldCollapseBanners: true }
  rerender(<DashboardPanel {...props} />)
  expect(screen.getByTestId('finmind-degraded-message').textContent).toBe(
    'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。'
  )
  expect(screen.queryByTestId('dashboard-headline-confidence-chip')).toBeNull()
})

it('#1478 healthy fundamentals do not hide another failed dataset or expand the whole-page gate', () => {
  const dossier = {
    code: '2330',
    freshness: { fundamentals: 'fresh' },
    finmind: { valuation: [], datasets: { valuation: { error: { reason: 'api-timeout' } } } },
  }
  render(<DashboardPanel {...buildProps({ holdingDossiers: [dossier] })} />)
  expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
  expect(screen.getByTestId('finmind-degraded-message').textContent).toBe(
    'FinMind 本輪查詢逾時。本機沒有可用歷史資料，本輪未取得資料。'
  )
})

it('#1478 compressed view preserves failure disclosure without exposing a holding code or value', () => {
  const dossier = {
    code: '2330',
    name: '台積電',
    freshness: { fundamentals: 'stale' },
    finmindDegraded: { reason: 'api-timeout' },
    finmind: mergeFinmindHistory(
      { valuation: [{ date: '2026-10-15', per: 20 }] },
      { valuation: [] },
      { valuation: { error: { reason: 'api-timeout' } } },
      '2330'
    ),
  }
  render(
    <DashboardPanel
      {...buildProps({ viewMode: 'insider-compressed', holdingDossiers: [dossier] })}
    />
  )
  const row = screen.getByTestId('finmind-degraded-row')
  expect(row.getAttribute('data-code')).toBeNull()
  expect(row.textContent).not.toMatch(/2330|台積電|本益比: 20/)
  expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
  expect(row.querySelector('[data-testid="finmind-degraded-message"]').textContent).toBe(
    'FinMind 本輪查詢逾時。沿用已保存資料。截至 10/15。本輪未取得資料。'
  )
})

import {
  clientStateFromRoutePayload,
  dossierFrom,
  projection,
} from '../fixtures/pd8/maintenanceProjection.mjs'

describe('PD-8 · 首頁 FinMind 週日維護（DASHBOARD 契約 10 · HOLDINGS 12.3）', () => {
  it('maintenance from the #1849 projection: neutral row in the hero, no failure row, no FinMind timeout gate', async () => {
    const state = await clientStateFromRoutePayload(projection.finmindValuationInWindowEmpty, {
      dataset: 'valuation',
      code: '2330',
      startDate: '2026-11-01',
      endDate: '2026-12-04',
    })
    const dossier = dossierFrom({
      code: '2330',
      dataset: 'valuation',
      baseRows: [{ date: '2026-10-15', per: 20 }],
      state,
      mergeFinmindHistory,
    })
    render(
      <DashboardPanel
        {...buildProps({
          holdingDossiers: [dossier],
          dataRefreshRows: [{ code: '2330', degradedReason: 'finmind-maintenance' }],
        })}
      />
    )
    const row = screen.getByTestId('finmind-maintenance-row')
    expect(row.querySelector('[data-testid="finmind-maintenance-message"]').textContent).toBe(
      'FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。截至 10/15。'
    )
    expect(screen.queryByTestId('finmind-degraded-row')).toBeNull()
    expect(document.body.textContent).not.toMatch(/本輪查詢逾時|額度已用盡|格式異常|分析逾時/)
    expect(
      resolveDashboardAccuracyGate({
        holdingDossiers: [dossier],
        dataRefreshRows: [{ code: '2330', degradedReason: 'finmind-maintenance' }],
      })?.reason
    ).not.toBe('api-timeout')
  })

  it('a real timeout on the dashboard keeps its failure row and gate reason (positive control)', () => {
    const dossier = {
      code: '2330',
      freshness: { fundamentals: 'stale' },
      finmindDegraded: { reason: 'api-timeout' },
      finmind: mergeFinmindHistory(
        { valuation: [{ date: '2026-10-15', per: 20 }] },
        { valuation: [] },
        { valuation: { error: { reason: 'api-timeout' }, degraded: true } },
        '2330'
      ),
    }
    expect(
      resolveDashboardAccuracyGate({
        holdingDossiers: [dossier],
        dataRefreshRows: [{ code: '2330', degradedReason: 'api-timeout' }],
      })?.reason
    ).toBe('api-timeout')
    render(<DashboardPanel {...buildProps({ holdingDossiers: [dossier] })} />)
    expect(screen.getByTestId('finmind-degraded-row')).toBeTruthy()
    expect(screen.queryByTestId('finmind-maintenance-row')).toBeNull()
  })
})

it('PD-8 R2 · 首頁 insider-compressed：維護中性列不露股名／股號／data-code／逐檔數值', async () => {
  const state = await clientStateFromRoutePayload(projection.finmindValuationInWindowEmpty, {
    dataset: 'valuation',
    code: '2330',
    startDate: '2026-11-01',
    endDate: '2026-12-04',
  })
  const dossier = {
    ...dossierFrom({
      code: '2330',
      dataset: 'valuation',
      baseRows: [{ date: '2026-10-15', per: 20 }],
      state,
      mergeFinmindHistory,
    }),
    name: '台積電',
  }
  render(
    <DashboardPanel
      {...buildProps({ viewMode: 'insider-compressed', holdingDossiers: [dossier] })}
    />
  )
  const row = screen.getByTestId('finmind-maintenance-row')
  expect(row.getAttribute('data-code')).toBeNull()
  expect(row.textContent).not.toMatch(/2330|台積電|本益比: 20/)
  expect(row.querySelector('[data-testid="finmind-history-values"]')).toBeNull()
  expect(row.querySelector('[data-testid="finmind-maintenance-message"]').textContent).toBe(
    'FinMind 維護中（每週日 00:00–07:00）。沿用已保存資料。截至 10/15。'
  )
})

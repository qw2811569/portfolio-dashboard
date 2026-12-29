// @vitest-environment jsdom
// @ts-check
/** Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/DASHBOARD-PAGE-DESIGN-LOCK.md §6/7; HOLDINGS-PAGE-DESIGN-LOCK.md §8 */
import { createElement as h } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DashboardHeroMetrics,
  resolveHeroMetricValueStyle,
} from '../../src/components/overview/DashboardHeroMetrics.jsx'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { createPortfolioReadingsOwner } from '../../src/hooks/usePortfolioReadingsRuntime.js'
import { confirmedMetricField } from '../../src/lib/dashboardMetricMeaning.js'

const priced = { code: '2330', type: '股票', qty: 2, cost: 10, price: 20 }
const missing = { code: '0050', type: 'ETF', qty: 1, cost: 20, price: null }
const base = {
  holdings: [priced],
  holdingsReadConfirmed: true,
  tradeLog: [],
  weeklyHitRateDetails: null,
  attentionCount: 0,
  todayTotalPnl: 0,
  todayPnlHasUsableNumber: true,
}
const details = (overrides = {}) => ({
  hitRate: 50,
  consideredEntries: 3,
  scoredEntries: 3,
  assessmentTotal: 6,
  fallbackCount: 0,
  totalDays: 3,
  ...overrides,
})
afterEach(cleanup)
function pair(id, value, helper) {
  expect(screen.getByTestId(id).textContent).toBe(value)
  expect(screen.getByTestId(`${id}-helper`).textContent).toBe(helper)
}
for (const portfolioId of ['me', '9990'])
  describe(`D3 paired oracle ${portfolioId}`, () => {
    it.each([
      [
        { todayPnlHasUsableNumber: false, holdingsReadConfirmed: false },
        '—',
        '目前無法確認這格的數字，先別據此判斷。',
      ],
      [{ todayPnlHasUsableNumber: false }, '—', '沒有數字，不代表沒有變動'],
      [{ todayTotalPnl: 0 }, '$0', '沒賣掉的也算，數字是估的'],
      [{ todayTotalPnl: 12 }, '+$12', '沒賣掉的也算，數字是估的'],
    ])('daily %j', (props, value, helper) => {
      render(h(DashboardHeroMetrics, { ...base, ...props }))
      pair('dashboard-today-pnl-metric', value, helper)
    })
    it.each([
      [{ holdingsReadConfirmed: false }, '—', '目前無法確認持倉，先別據此判斷曝險。'],
      [{ holdings: [] }, '0', '這裡沒有部位，先上傳成交單'],
      [{ holdings: [], tradeLog: [{}] }, '0', '目前沒有持倉部位，這格沒有市場曝險。'],
      [{ holdings: [], tradeLog: null }, '—', '目前無法確認持倉，先別據此判斷曝險。'],
      [{ holdings: [missing] }, '—', '1 檔沒有當天報價，不能用這格判斷完整曝險'],
      [{ holdings: [priced, missing] }, '40', '1 檔沒有當天報價，沒算在裡面'],
      [
        { holdings: [priced, { ...missing, qty: 0 }, { ...missing, qty: NaN }] },
        '40',
        '少算 1 檔股數讀不到',
      ],
    ])('value %j', (props, value, helper) => {
      render(h(DashboardHeroMetrics, { ...base, ...props }))
      pair('dashboard-total-assets-value', value, helper)
    })
    it.each([
      [null, '—', '這格沒有明細可以核對'],
      [details({ scoredEntries: undefined }), '—', '評分與比率無法核對，先別用這格判斷表現。'],
      [details({ hitRate: NaN }), '—', '評分與比率無法核對，先別用這格判斷表現。'],
      [
        details({ hitRate: null, scoredEntries: 0 }),
        '—',
        '有紀錄但無法評分，不能據此判斷命中表現。',
      ],
      [
        details({ hitRate: null, scoredEntries: 0, consideredEntries: 0 }),
        '—',
        '沒有可評分的紀錄，不能據此判斷命中表現。',
      ],
      [details({ totalDays: 0 }), '50%', '這個比率的樣本天數不明，先別據此判斷表現。'],
      [details({ fallbackCount: 3 }), '50%', '評分明細與天數對不上，先別用這格判斷表現。'],
      [
        details({ fallbackCount: 1, totalDays: 2 }),
        '50%',
        '樣本很少，也有缺逐項核對的天，先別當成穩定表現。',
      ],
      [details({ fallbackCount: 1 }), '50%', '有些天缺逐項核對，先別把這個比率當成可靠結論。'],
      [details({ totalDays: 2 }), '50%', '只有一兩天的樣本，還看不出穩不穩'],
      [details(), '50%', '這是這幾天的結果，還不能當成穩定水準。'],
      [
        details({ assessmentTotal: 0, fallbackCount: 3 }),
        '50%',
        '這個比率缺逐項核對，先別當成可靠結論。',
      ],
      [details({ assessmentTotal: 0, fallbackCount: 1 }), '50%', '算得出數字，但沒有可核對的細項'],
      [details({ hitRate: 0 }), '0%', '這是這幾天的結果，還不能當成穩定水準。'],
    ])('recent %j', (d, value, helper) => {
      render(h(DashboardHeroMetrics, { ...base, weeklyHitRateDetails: d }))
      pair('dashboard-weekly-hit-rate-value', value, helper)
    })
    it.each([
      [Infinity, '—', '目前無法確認待處理的數量。'],
      [null, '—', '目前無法確認待處理的數量。'],
      [2, '2', '今天先看這裡。'],
      [0, '0', '零不代表沒有風險；價格或成本不全時，也判不了虧損。'],
    ])('attention %j', (n, value, helper) => {
      render(h(DashboardHeroMetrics, { ...base, attentionCount: n }))
      pair('dashboard-attention-count-value', value, helper)
    })
    it('D-8: renders clickable attention breakdown links for stop-loss, alerts, and unverified events', () => {
      const onNavigate = vi.fn()
      render(
        h(DashboardHeroMetrics, {
          ...base,
          attentionCount: 4,
          attentionBreakdown: { stopLossCount: 1, alertCount: 2, pendingEventCount: 1 },
          onNavigate,
        })
      )
      expect(screen.getByTestId('dashboard-attention-count-value')).toHaveTextContent('4')
      fireEvent.click(screen.getByTestId('dashboard-attention-link-stop-loss'))
      expect(onNavigate).toHaveBeenCalledWith('holdings')
      fireEvent.click(screen.getByTestId('dashboard-attention-link-alert'))
      expect(onNavigate).toHaveBeenLastCalledWith('holdings')
      fireEvent.click(screen.getByTestId('dashboard-attention-link-events'))
      expect(onNavigate).toHaveBeenLastCalledWith('events')
      expect(screen.getByTestId('dashboard-attention-link-stop-loss')).toHaveTextContent(
        '從買進跌 12% 以上 1 檔'
      )
      expect(screen.getByTestId('dashboard-attention-link-alert')).toHaveTextContent('有提醒 2 檔')
      expect(screen.getByTestId('dashboard-attention-link-events')).toHaveTextContent(
        '待驗事件 1 件'
      )
      for (const key of ['stop-loss', 'alert', 'events']) {
        expect(screen.getByTestId(`dashboard-attention-link-${key}`).style.minHeight).toBe('44px')
      }
      expect(screen.queryByTestId('dashboard-attention-overlap')).toBeNull()
    })
    it('F1-fix-3 minor 1: discloses overlap count when holdings have both stop-loss and alerts', () => {
      render(
        h(DashboardHeroMetrics, {
          ...base,
          attentionCount: 2,
          attentionBreakdown: {
            stopLossCount: 1,
            alertCount: 1,
            pendingEventCount: 1,
            overlapCount: 1,
          },
          onNavigate: vi.fn(),
        })
      )
      expect(screen.getByTestId('dashboard-attention-overlap')).toHaveTextContent(
        '其中 1 檔兩樣都有'
      )
    })
    it.each([
      [
        [
          priced,
          missing,
          { ...priced, code: 'x', type: '權證' },
          { ...priced, code: 'z', type: '' },
          { ...missing, qty: 0 },
        ],
        'ETF 1 · 未分類 1 · 權證 1 · 股票 1',
      ],
      [[missing, { ...missing, code: 'x' }], 'ETF 2'],
      [[], null],
    ])('actual holdings entry %j', (holdings, copy) => {
      const owner = createPortfolioReadingsOwner()
      const token = owner.begin(portfolioId, ['holdings'], { foreground: true })
      owner.acceptEvent(token, 'holdings', holdings)
      render(
        h(HoldingsPanel, {
          activePortfolioId: portfolioId,
          holdings,
          portfolioReadings: {
            activePortfolioId: portfolioId,
            fields: owner.getPortfolio(portfolioId).fields,
          },
          viewMode: portfolioId === 'me' ? 'retail' : 'insider-compressed',
        })
      )
      if (copy) {
        expect(screen.getByTestId('holdings-glance-type-breakdown')).toBeVisible()
        expect(screen.getByTestId('holdings-glance-type-breakdown').textContent).toBe(copy)
      } else expect(screen.queryByTestId('holdings-glance-type-breakdown')).toBeNull()
    })
  })

it('owner endorsement rejects loading, foreign pid, revoked local read and stale selected version', () => {
  const owner = createPortfolioReadingsOwner()
  const token = owner.begin('me', ['analysisHistory'], { foreground: true })
  let readings = { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields }
  expect(confirmedMetricField(readings, 'me', 'analysisHistory')).toBeNull()
  owner.acceptEvent(token, 'analysisHistory', [])
  readings = { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields }
  expect(confirmedMetricField(readings, 'me', 'analysisHistory')?.value).toEqual([])
  expect(confirmedMetricField(readings, '9990', 'analysisHistory')).toBeNull()
  const record = readings.fields.analysisHistory
  expect(
    confirmedMetricField(
      {
        ...readings,
        fields: {
          analysisHistory: {
            ...record,
            latestAttempt: { ...record.latestAttempt, selectedDataVersion: 999 },
          },
        },
      },
      'me',
      'analysisHistory'
    )
  ).toBeNull()
  const next = owner.begin('me', ['analysisHistory'])
  owner.fail(next, 'local-decrypt-failed')
  expect(
    confirmedMetricField(
      { activePortfolioId: 'me', fields: owner.getPortfolio('me').fields },
      'me',
      'analysisHistory'
    )
  ).toBeNull()
})

it('numeric string qty counts consistently across selection, type breakdown, and market value', async () => {
  const { metricHoldingsFromSelection, holdingTypeBreakdown } =
    await import('../../src/lib/dashboardMetricMeaning.js')
  const selected = { value: [{ ...priced, qty: '2' }, missing, { ...priced, qty: 0 }] }
  const rows = metricHoldingsFromSelection(selected, [priced, missing])
  expect(rows).toEqual([priced, missing])
  expect(holdingTypeBreakdown(selected.value)).toBe('ETF 1 · 股票 1')
  render(h(DashboardHeroMetrics, { ...base, holdings: rows }))
  pair('dashboard-total-assets-value', '40', '1 檔沒有當天報價，沒算在裡面')
})

it('unreadable string qty is excluded everywhere and discloses one missing holding', async () => {
  const { metricHoldingsFromSelection, holdingTypeBreakdown } =
    await import('../../src/lib/dashboardMetricMeaning.js')
  const selected = { value: [{ ...priced, qty: '—' }, missing, { ...priced, qty: 0 }] }
  const rows = metricHoldingsFromSelection(selected, [priced, missing])
  expect(rows).toEqual([missing])
  expect(holdingTypeBreakdown(selected.value)).toBe('ETF 1')
  render(h(DashboardHeroMetrics, { ...base, holdings: rows, invalidQtyCount: 1 }))
  pair(
    'dashboard-total-assets-value',
    '—',
    '1 檔沒有當天報價，不能用這格判斷完整曝險；少算 1 檔股數讀不到'
  )
  cleanup()
  render(h(DashboardHeroMetrics, { ...base, holdings: selected.value }))
  pair(
    'dashboard-total-assets-value',
    '—',
    '1 檔沒有當天報價，不能用這格判斷完整曝險；少算 1 檔股數讀不到'
  )
})

function dashboardReadingProps(rows, pid = 'me') {
  const owner = createPortfolioReadingsOwner()
  owner.acceptEvent(owner.begin(pid, ['holdings'], { foreground: true }), 'holdings', rows)
  const readings = { activePortfolioId: pid, fields: owner.getPortfolio(pid).fields }
  return {
    portfolioId: pid,
    portfolioReadings: readings,
    holdings: rows,
    todayTotalPnl: 0,
    todayPnlHasPriceData: true,
    newsEvents: [],
    reportRefreshMeta: {},
    selected: readings.fields.holdings.selected,
  }
}

for (const pid of ['me', '9990'])
  it.each(
    [
      [{ code: '2330', type: '股票', qty: 2, price: 20 }],
      [{ code: '2330', type: '股票', qty: 2, cost: '10', price: 20 }],
      [{ code: ' 2330', type: '股票', qty: 2, cost: 10, price: 20 }],
      [{ ...priced, qty: '2' }, missing],
    ].map((raw) => ({ raw }))
  )(`D3 visible classification survives book normalization ${pid}: %j`, async ({ raw }) => {
    const { normalizeHoldings } = await import('../../src/lib/holdings.js')
    const props = dashboardReadingProps(raw, pid)
    render(
      h(HoldingsPanel, {
        activePortfolioId: pid,
        holdings: normalizeHoldings(raw),
        portfolioReadings: props.portfolioReadings,
      })
    )
    expect(screen.getByTestId('holdings-glance-type-breakdown').textContent).toBe(
      raw.length === 2 ? 'ETF 1 · 股票 1' : '股票 1'
    )
  })

it.each([
  [true, '2/2 檔有報價 · 截至 6/18'],
  [false, '1/2 檔有報價 · 截至 6/18 · 1 檔沒有當天報價，沒算在裡面'],
])(
  'the newest session wins and says how many holdings it covers, complete=%s',
  async (complete, coverage) => {
    const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
    const rows = [
      { ...priced, code: '1503' },
      { ...priced, code: '2308' },
    ]
    const props = dashboardReadingProps(rows)
    const report = {
      date: '2026/06/17',
      analysisStatus: 'succeeded',
      changes: [
        { code: '1503', todayPnl: 108 },
        { code: '2308', todayPnl: 30 },
      ],
    }
    render(
      h(DashboardPanel, {
        ...props,
        holdingsDailyReport: report,
        holdingsResolvedTradingDay: '2026/06/17',
        holdingsDailyReportFreshness: { data: report, isFallback: true },
        holdingsDailyReportIsFallback: true,
        resolvedTradingDay: '2026/06/18',
        dashboardMetricRead: {
          portfolioId: 'me',
          requestId: props.selected.requestId,
          dataVersion: props.selected.dataVersion,
          status: 'confirmed',
          resolvedTradingDay: '2026-06-18',
          daily: {
            todayTotalPnl: 777,
            expectedCount: 2,
            coveredCount: complete ? 2 : 1,
            isFullyCovered: complete,
          },
        },
      })
    )
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent('+$777')
    expect(screen.getByTestId('dashboard-pnl-coverage')).toHaveTextContent(coverage)
    expect(screen.getByTestId('dashboard-hero-status')).toHaveTextContent('截至 6/18')
  }
)

it.each([
  [1, '+$2', '有部位未計入這個損益讀數，先別把它當成整個組合的變動。'],
  [0, '—', '先別把不完整的損益讀數當成整個組合的變動。'],
])(
  'D3 known quote exclusions versus no daily reading, covered=%s',
  async (covered, value, copy) => {
    const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
    const props = dashboardReadingProps([priced, { ...priced, code: '2308' }])
    const { selected } = props
    render(
      h(DashboardPanel, {
        ...props,
        resolvedTradingDay: '2026/06/18',
        dashboardMetricRead: {
          portfolioId: 'me',
          requestId: selected.requestId,
          dataVersion: selected.dataVersion,
          status: 'confirmed',
          resolvedTradingDay: '2026-06-18',
          daily: {
            todayTotalPnl: covered ? 2 : null,
            expectedCount: 2,
            coveredCount: covered,
            isFullyCovered: false,
          },
        },
      })
    )
    expect(screen.getByText(copy)).toBeVisible()
    expect(screen.getByTestId('dashboard-today-pnl-metric')).toHaveTextContent(value)
  }
)

it('category ties use Unicode code points, including non-BMP labels', async () => {
  const { holdingTypeBreakdown } = await import('../../src/lib/dashboardMetricMeaning.js')
  expect(
    holdingTypeBreakdown([
      { ...priced, type: '💼' },
      { ...priced, type: '\ue000' },
    ])
  ).toBe('\ue000 1 · 💼 1')
})

it('confirmed zero effective holdings uses the empty risk line rather than a partial-PnL warning', async () => {
  const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
  const props = dashboardReadingProps([{ ...priced, qty: 0 }])
  render(
    h(DashboardPanel, {
      ...props,
      resolvedTradingDay: '2026/06/18',
      dashboardMetricRead: {
        portfolioId: 'me',
        requestId: props.selected.requestId,
        dataVersion: props.selected.dataVersion,
        status: 'confirmed',
        resolvedTradingDay: '2026-06-18',
        daily: { expectedCount: 0, coveredCount: 0, isFullyCovered: false, todayTotalPnl: null },
      },
    })
  )
  expect(screen.getByText('目前沒有持倉部位可供查看。')).toBeVisible()
  expect(screen.queryByText('先別把不完整的損益讀數當成整個組合的變動。')).toBeNull()
})

for (const pid of ['me', '9990'])
  describe(`D3 final read/source boundaries ${pid}`, () => {
    it.each(['loading', 'failed'])(
      'history %s cannot claim the daily walk-back finished',
      async (mode) => {
        const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
        const { resolveRuntimeDailyReportOutcome } =
          await import('../../src/lib/dailyReportRuntimeSelection.js')
        const owner = createPortfolioReadingsOwner(),
          rows = [priced, missing]
        owner.acceptEvent(owner.begin(pid, ['holdings'], { foreground: true }), 'holdings', rows)
        const token = owner.begin(pid, ['analysisHistory'])
        if (mode === 'failed') owner.fail(token, 'local-decrypt-failed')
        const readings = { activePortfolioId: pid, fields: owner.getPortfolio(pid).fields }
        const selected = readings.fields.holdings.selected
        const outcome = resolveRuntimeDailyReportOutcome({
          latestAttempt: readings.fields.analysisHistory.latestAttempt,
        })
        render(
          h(DashboardPanel, {
            portfolioId: pid,
            holdings: rows,
            portfolioReadings: readings,
            holdingsDailyReportFreshness: outcome,
            resolvedTradingDay: '2026/06/18',
            dashboardMetricRead: {
              portfolioId: pid,
              requestId: selected.requestId,
              dataVersion: selected.dataVersion,
              status: 'confirmed',
              resolvedTradingDay: '2026-06-18',
              daily: {
                todayTotalPnl: null,
                expectedCount: 2,
                coveredCount: 0,
                isFullyCovered: false,
              },
            },
          })
        )
        pair('dashboard-today-pnl-metric', '—', '目前無法確認這格的數字，先別據此判斷。')
      }
    )
    it('the report path counts a numeric string qty in the same book as market value', async () => {
      const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
      const { normalizeHoldings } = await import('../../src/lib/holdings.js')
      const raw = [
        { ...priced, qty: '2' },
        { ...missing, price: 30 },
      ]
      const props = dashboardReadingProps(raw, pid)
      const report = {
        date: '2026/06/18',
        analysisStatus: 'succeeded',
        changes: [
          { code: '2330', todayPnl: 100 },
          { code: '0050', todayPnl: 5 },
        ],
      }
      render(
        h(DashboardPanel, {
          ...props,
          holdings: normalizeHoldings(raw),
          holdingsDailyReport: report,
          holdingsDailyReportFreshness: { data: report, status: 'confirmed', isFallback: false },
          holdingsResolvedTradingDay: '2026/06/18',
          resolvedTradingDay: '2026/06/18',
          dashboardMetricRead: {
            portfolioId: pid,
            requestId: props.selected.requestId,
            dataVersion: props.selected.dataVersion,
            status: 'confirmed',
            resolvedTradingDay: '2026-06-18',
            daily: {
              todayTotalPnl: null,
              expectedCount: 0,
              coveredCount: 0,
              isFullyCovered: false,
            },
          },
        })
      )
      pair('dashboard-today-pnl-metric', '+$105', '沒賣掉的也算，數字是估的')
      pair('dashboard-total-assets-value', '70', '這些錢還在市場裡，會跟著漲跌')
    })
    it('the report path excludes an unreadable string qty from the same book as market value and discloses it', async () => {
      const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
      const { normalizeHoldings } = await import('../../src/lib/holdings.js')
      const raw = [
        { ...priced, qty: '—' },
        { ...missing, price: 30 },
      ]
      const props = dashboardReadingProps(raw, pid)
      const report = {
        date: '2026/06/18',
        analysisStatus: 'succeeded',
        changes: [
          { code: '2330', todayPnl: 100 },
          { code: '0050', todayPnl: 5 },
        ],
      }
      render(
        h(DashboardPanel, {
          ...props,
          holdings: normalizeHoldings(raw),
          holdingsDailyReport: report,
          holdingsDailyReportFreshness: { data: report, status: 'confirmed', isFallback: false },
          holdingsResolvedTradingDay: '2026/06/18',
          resolvedTradingDay: '2026/06/18',
          dashboardMetricRead: {
            portfolioId: pid,
            requestId: props.selected.requestId,
            dataVersion: props.selected.dataVersion,
            status: 'confirmed',
            resolvedTradingDay: '2026-06-18',
            daily: {
              todayTotalPnl: null,
              expectedCount: 0,
              coveredCount: 0,
              isFullyCovered: false,
            },
          },
        })
      )
      pair('dashboard-today-pnl-metric', '+$5', '1 檔股數讀不到，沒算在裡面')
      pair('dashboard-total-assets-value', '30', '少算 1 檔股數讀不到')
    })
    it('keeps codeless positive-qty exposure in the same raw collection for value and category', async () => {
      const { DashboardPanel } = await import('../../src/components/overview/DashboardPanel.jsx')
      const { normalizeHoldings } = await import('../../src/lib/holdings.js')
      const raw = [{ code: '', type: '股票', qty: 1, cost: 10 }, priced]
      const props = dashboardReadingProps(raw, pid),
        displayed = normalizeHoldings(raw)
      const view = render(
        h(HoldingsPanel, {
          activePortfolioId: pid,
          holdings: displayed,
          portfolioReadings: props.portfolioReadings,
        })
      )
      expect(screen.getByTestId('holdings-glance-type-breakdown')).toHaveTextContent('股票 2')
      view.unmount()
      render(h(DashboardPanel, { ...props, holdings: displayed }))
      pair('dashboard-total-assets-value', '40', '1 檔沒有當天報價，沒算在裡面')
    })
  })

describe('M-6 hero metric value sizing avoids overlap for 8+ digit figures', () => {
  it('scales down 8-digit P&L and 9-digit total value and sets minWidth: 0 on grid cells', () => {
    const bigHolding = { code: '2330', type: '股票', qty: 100000, cost: 1000, price: 1250 }
    render(
      h(DashboardHeroMetrics, {
        ...base,
        holdings: [bigHolding],
        todayTotalPnl: 12646600,
      })
    )
    const pnlEl = screen.getByTestId('dashboard-today-pnl-metric')
    const assetsEl = screen.getByTestId('dashboard-total-assets-value')
    expect(pnlEl.textContent).toBe('+$12,646,600')
    expect(assetsEl.textContent).toBe('125,000,000')
    expect(resolveHeroMetricValueStyle(pnlEl.textContent, false)).toEqual({
      fontSize: 'clamp(20px, 2.0vw, 26px)',
      whiteSpace: 'nowrap',
      overflowWrap: 'normal',
    })
    expect(resolveHeroMetricValueStyle(assetsEl.textContent, false)).toEqual({
      fontSize: 'clamp(20px, 2.0vw, 26px)',
      whiteSpace: 'nowrap',
      overflowWrap: 'normal',
    })
    expect(pnlEl.parentElement?.style.minWidth).toBe('0px')
    expect(assetsEl.parentElement?.style.minWidth).toBe('0px')
  })

  it('normal control: preserves default clamp(34px, 3.8vw, 48px) for short values', () => {
    render(h(DashboardHeroMetrics, { ...base, todayTotalPnl: 2000 }))
    const pnlEl = screen.getByTestId('dashboard-today-pnl-metric')
    expect(pnlEl.textContent).toBe('+$2,000')
    expect(resolveHeroMetricValueStyle(pnlEl.textContent, false)).toEqual({
      fontSize: 'clamp(34px, 3.8vw, 48px)',
      whiteSpace: 'nowrap',
      overflowWrap: 'normal',
    })
    expect(resolveHeroMetricValueStyle(pnlEl.textContent, true).fontSize).toBe(28)
  })

  it('allows wrapping for extreme 14+ character values', () => {
    const hugeHolding = { code: '2330', type: '股票', qty: 1000000, cost: 1000, price: 1250 }
    render(
      h(DashboardHeroMetrics, {
        ...base,
        holdings: [hugeHolding],
        todayTotalPnl: 1234567890,
      })
    )
    const pnlEl = screen.getByTestId('dashboard-today-pnl-metric')
    expect(pnlEl.textContent).toBe('+$1,234,567,890')
    expect(pnlEl.style.whiteSpace).toBe('normal')
    expect(pnlEl.style.overflowWrap).toBe('anywhere')
    expect(resolveHeroMetricValueStyle(pnlEl.textContent, true)).toEqual({
      fontSize: 22,
      whiteSpace: 'normal',
      overflowWrap: 'anywhere',
    })
  })
})

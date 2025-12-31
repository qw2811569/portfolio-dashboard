// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HPI_DAILY_REJECTION_REASONS, KpiCards } from '../../src/components/overview/KpiCards.jsx'
import { REJECTION_REASONS } from '../../api/_lib/holdings-price-index-record.js'

function buildPortfolios() {
  return [
    {
      id: 'me',
      name: '主組合',
      isOwner: true,
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 110, value: 110 }],
    },
  ]
}

const DISCLOSURES = [
  'price_return_only',
  'excludes_dividends_cash_and_flows',
  'excludes_warrants',
  'previous_close_rebalance',
]

// a ready payload shaped like /api/holdings-price-index (HPI-4 §4 + v32)
function readyPayload(overrides = {}) {
  return {
    schemaVersion: 1,
    portfolioId: 'me',
    status: 'ready',
    reason: null,
    asOf: '2026-10-28',
    basis: 'price-return',
    index: {
      seriesId: 'a1b2c3d4e5f60718',
      observationDate: '2026-10-28',
      previousDate: '2026-10-27',
      level: 1.02,
      dailyReturnPct: 0.1,
      observationCount: 21,
      linkedReturnCount: 20,
      previousSeriesCount: 0,
    },
    drawdown: {
      status: 'ready',
      reason: null,
      drawdownPct: -12.345,
      currentDrawdownPct: -3.21,
      peakLevel: 1.1,
      troughLevel: 0.96,
      peakDate: '2026-10-02',
      troughDate: '2026-10-15',
    },
    vsBenchmark: { status: 'unavailable', reason: 'benchmark_missing' },
    coverage: {
      observationDate: '2026-10-28',
      heldCount: 5,
      eligibleCount: 4,
      pricedCount: 4,
      excludedCount: 1,
      excludedWarrantCount: 1,
      excluded: [{ code: '0000A', instrumentType: 'warrant', reason: 'not-eligible' }],
    },
    disclosures: [...DISCLOSURES],
    ...overrides,
  }
}

function state(status, data = null, extra = {}) {
  return { status, data, error: null, loading: status === 'loading', retry: () => {}, ...extra }
}

function renderCard(hpiState) {
  render(<KpiCards portfolios={buildPortfolios()} holdingsPriceIndexState={hpiState} />)
  return document.querySelector('[data-kpi-label="持股價格回撤"]')
}

function lines(card) {
  return [...card.querySelectorAll('[data-kpi-line]')].map((node) => node.textContent)
}

describe('components/overview/KpiCards.jsx — 持股價格回撤（OVERVIEW 契約 4）', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(global, 'fetch').mockImplementation(() => {
      throw new Error('KpiCards must not fetch')
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('ready: value, as-of caption, then peak/trough, current, four disclosures, coverage — in order', () => {
    const card = renderCard(state('ready', readyPayload()))
    expect(card.getAttribute('aria-disabled')).toBe('false')
    expect(within(card).getByText('-12.3%')).toBeInTheDocument()
    expect(card.querySelector('.as-of-label')?.textContent).toBe('截至 10/28')
    expect(lines(card)).toEqual([
      '高點 2026-10-02 → 低點 2026-10-15',
      '目前距高點 -3.2%',
      '只看持股價格',
      '不含股息、現金與入出金',
      '權證 1 檔不計入',
      '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
      '本段價格變動以前一交易日（2026-10-27）持有的 4／5 檔證券計算。',
    ])
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('ready at 0 prints 0.0% and a seed prints the seed coverage line', () => {
    const payload = readyPayload({
      index: { ...readyPayload().index, previousDate: null },
      drawdown: { ...readyPayload().drawdown, drawdownPct: -0.0001, currentDrawdownPct: 0 },
    })
    const card = renderCard(state('ready', payload))
    expect(within(card).getByText('0.0%')).toBeInTheDocument()
    expect(lines(card).at(-1)).toBe('指數起點納入 4／5 檔證券；尚無本段價格變動。')
  })

  it.each([0, 2])(
    'excludedWarrantCount %i is printed as given, never recounted from excluded[]',
    (n) => {
      const card = renderCard(
        state(
          'ready',
          readyPayload({ coverage: { ...readyPayload().coverage, excludedWarrantCount: n } })
        )
      )
      expect(lines(card)).toContain(`權證 ${n} 檔不計入`)
    }
  )

  it('coverage line is dropped (not zero-filled) when a count is missing', () => {
    const payload = readyPayload({ coverage: { ...readyPayload().coverage, heldCount: null } })
    const card = renderCard(state('ready', payload))
    expect(lines(card).some((line) => line.includes('檔證券'))).toBe(false)
    expect(within(card).getByText('-12.3%')).toBeInTheDocument()
  })

  it.each([
    ['missing token', DISCLOSURES.slice(0, 3)],
    ['repeated token', [...DISCLOSURES.slice(0, 3), 'excludes_warrants']],
    ['unknown token', [...DISCLOSURES.slice(0, 3), 'something_else']],
    ['reordered', [DISCLOSURES[1], DISCLOSURES[0], DISCLOSURES[2], DISCLOSURES[3]]],
  ])('disclosures %s → 暫不可用, no percentage', (_label, disclosures) => {
    const card = renderCard(state('ready', readyPayload({ disclosures })))
    expect(within(card).getByText('暫不可用')).toBeInTheDocument()
    expect(card.textContent).not.toMatch(/-?\d+\.\d%/)
  })

  it.each([null, -1, 1.5, '1'])('excludedWarrantCount %s → 暫不可用', (n) => {
    const card = renderCard(
      state(
        'ready',
        readyPayload({ coverage: { ...readyPayload().coverage, excludedWarrantCount: n } })
      )
    )
    expect(within(card).getByText('暫不可用')).toBeInTheDocument()
  })

  it('loading shows — with aria-busy and no copy', () => {
    const card = renderCard(state('loading'))
    expect(within(card).getByText('—')).toBeInTheDocument()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(lines(card)).toEqual([])
  })

  it('error keeps a retry action (transient, not disabled)', () => {
    const retry = vi.fn()
    const card = renderCard(state('error', null, { error: new Error('x'), retry }))
    expect(card.getAttribute('aria-disabled')).toBe('false')
    expect(lines(card)).toEqual(['暫時讀不到持股價格指數。'])
    fireEvent.click(within(card).getByRole('button', { name: '再試一次' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['head_missing', '暫不可用', '目前沒有可顯示的持股價格指數。'],
    ['stale_pending', '暫停顯示', '持股價格指數正在重新核對，完成前暫停顯示。'],
    ['storage_unavailable', '暫不可用', '暫時讀不到持股價格指數。'],
    ['portfolio_not_scoped', '不適用', '這個組合未納入持股價格指數。'],
    ['price_snapshot_missing', '暫停顯示', '最新一筆持股價格記錄未通過核對，暫停顯示。'],
    ['some_future_reason', '暫不可用', '目前無法確認這筆持股價格指數，暫停顯示。'],
  ])('top %s → %s', (reason, value, copy) => {
    const card = renderCard(state('unavailable', { status: 'unavailable', reason }))
    expect(within(card).getByText(value)).toBeInTheDocument()
    expect(lines(card)).toEqual([copy])
    expect(card.getAttribute('aria-disabled')).toBe('true')
  })

  it('every §3.4 daily rejection reason is recognised (list matches the record module)', () => {
    expect([...HPI_DAILY_REJECTION_REASONS].sort()).toEqual([...REJECTION_REASONS].sort())
  })

  it('drawdown insufficient_history (admission layer_unavailable) → 累積中, no countdown', () => {
    const payload = readyPayload({
      drawdown: {
        ...readyPayload().drawdown,
        status: 'unavailable',
        reason: 'insufficient_history',
      },
    })
    const card = renderCard(state('ready', payload))
    expect(within(card).getByText('累積中')).toBeInTheDocument()
    expect(lines(card)).toEqual(['這段持股價格記錄尚不足 7 筆、6 段連續變動，暫不計算。'])
    expect(card.textContent).not.toMatch(/\d+\s*\/\s*7/)
  })

  it('coverage_incomplete wins over insufficient_history → 暫不可用', () => {
    const payload = readyPayload({
      coverage: { ...readyPayload().coverage, pricedCount: 3 },
      drawdown: {
        ...readyPayload().drawdown,
        status: 'unavailable',
        reason: 'insufficient_history',
      },
    })
    const card = renderCard(state('ready', payload))
    expect(within(card).getByText('暫不可用')).toBeInTheDocument()
  })

  it('vsBenchmark unavailable does not affect the card', () => {
    const card = renderCard(state('ready', readyPayload()))
    expect(within(card).getByText('-12.3%')).toBeInTheDocument()
  })

  it('no user-visible 最大回撤／對比大盤／年化 wording on the HPI card', () => {
    for (const hpi of [state('ready', readyPayload()), state('loading'), state('error', null)]) {
      const card = renderCard(hpi)
      expect(card.textContent).not.toMatch(/最大回撤|對比大盤|年化報酬/)
      cleanup()
    }
    expect(document.querySelector('[data-kpi-label="最大回撤"]')).toBeNull()
  })

  it('B7b #56: a complete dated ledger renders money-weighted XIRR', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    render(
      <KpiCards
        portfolios={[
          {
            id: 'me',
            name: '主組合',
            isOwner: true,
            holdings: [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
          },
        ]}
        tradeLog={[
          {
            date: '2025-01-01',
            action: '買進',
            code: '2330',
            qty: 10,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ]}
      />
    )

    expect(screen.getByText('年化報酬')).toBeInTheDocument()
    expect(screen.getByText('+10.0%')).toBeInTheDocument()
    const card = screen.getByText('+10.0%').closest('[data-kpi-label="年化報酬"]')
    expect(card?.getAttribute('title')).toContain('XIRR（金額加權）')
    expect(card?.getAttribute('title')).toContain('股利／配息不包含')
  })

  it('B7b #56: a quantity mismatch is N/A, never oldest-lot CAGR', () => {
    render(
      <KpiCards
        portfolios={[
          {
            id: 'me',
            name: '主組合',
            isOwner: true,
            holdings: [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
          },
        ]}
        tradeLog={[
          {
            date: '2025-01-01',
            action: '買進',
            code: '2330',
            qty: 5,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ]}
      />
    )

    expect(screen.getByText('年化報酬')).toBeInTheDocument()
    expect(screen.getByText('N/A')).toBeInTheDocument()
    const card = screen.getByText('N/A').closest('[data-kpi-label="年化報酬"]')
    expect(card?.getAttribute('title')).toContain('交易簿無法重播成目前持倉')
    expect(card?.getAttribute('title')).toContain('不使用 oldest-lot CAGR')
  })

  it('B7b #56: a portfolio without a ledger shows N/A', () => {
    render(
      <KpiCards
        portfolios={[
          {
            id: 'me',
            name: '主組合',
            isOwner: true,
            holdings: [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
          },
        ]}
      />
    )

    expect(screen.getByText('年化報酬')).toBeInTheDocument()
    expect(screen.getByText('N/A')).toBeInTheDocument()
  })

  it('B7c G-55: multi-portfolio mode refuses to mix all-portfolio XIRR with one-portfolio MDD', () => {
    render(
      <KpiCards
        portfolios={[
          {
            id: 'me',
            name: '主組合',
            isOwner: true,
            holdings: [{ code: '2330', qty: 10, cost: 100, price: 110, value: 1100 }],
          },
          {
            id: 'family',
            name: '家人組合',
            holdings: [{ code: '2454', qty: 2, cost: 1000, price: 1200, value: 2400 }],
          },
        ]}
        tradeLog={[
          {
            date: '2025-01-01',
            action: '買進',
            code: '2330',
            qty: 10,
            price: 100,
            fee: 0,
            tax: 0,
          },
        ]}
      />
    )

    const card = screen.getByText('N/A').closest('[data-kpi-label="年化報酬"]')
    expect(card).not.toBeNull()
    expect(card?.getAttribute('title')).toContain('多投資組合模式')
  })
})

// @vitest-environment jsdom

import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HoldingsGlanceViews } from '../../../src/components/holdings/HoldingsGlanceViews.jsx'

const holdings = [
  { code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' },
  {
    code: '2454',
    name: '聯發科',
    qty: 4,
    cost: 1200,
    price: 1100,
    type: '股票',
    signal: 'cut',
  },
  { code: '700001', name: '短線權證', qty: 1000, cost: 2, price: 2.2, type: '權證' },
  { code: '00637L', name: '滬深正2', qty: 20, cost: 20, price: 20, type: 'ETF' },
]

const dailyReport = {
  changes: [
    { code: '2330', todayPnl: 1200, changePct: 1.25 },
    { code: '2454', todayPnl: -300, changePct: -0.8 },
    { code: '700001', todayPnl: 200, changePct: 3.4 },
    { code: '00637L', todayPnl: 0, changePct: 0 },
  ],
}

function codesFrom(nodes) {
  return nodes.map((node) => node.getAttribute('data-code'))
}

describe('components/holdings/HoldingsGlanceViews', () => {
  it('renders spectrum as a pct-ascending diverging comb with canonical tones', () => {
    const onOpenDetail = vi.fn()

    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={holdings}
        dailyReport={dailyReport}
        metricMode="today"
        portfolioTotalValue={16000}
        onOpenDetail={onOpenDetail}
      />
    )

    const bars = screen.getAllByTestId(/^holdings-glance-spectrum-bar-/)
    expect(screen.getByTestId('holdings-glance-spectrum')).toHaveTextContent('損益平衡')
    expect(codesFrom(bars)).toEqual(['2454', '00637L', '2330', '700001'])
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2330')).toHaveAttribute(
      'data-tone',
      'champ'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveAttribute(
      'data-tone',
      'danger'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-700001')).toHaveAttribute(
      'data-tone',
      'pos'
    )
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveTextContent('停損')
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2330')).toHaveTextContent('↑賺')
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2454')).toHaveTextContent('↓賠')

    fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
    expect(onOpenDetail).toHaveBeenCalledWith('2330')
  })

  it('renders agate as two pnl-desc columns with danger chip, footer totals, and click-through', () => {
    const onOpenDetail = vi.fn()

    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        metricMode="cumulative"
        portfolioTotalValue={16000}
        dossierByCode={new Map([['2454', { code: '2454', industry: 'IC 設計' }]])}
        onOpenDetail={onOpenDetail}
      />
    )

    expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
    expect(
      within(screen.getByTestId('holdings-glance-agate-left'))
        .getAllByTestId(/^holdings-glance-agate-row-/)
        .map((row) => row.getAttribute('data-code'))
    ).toEqual(['2330', '700001'])
    expect(
      within(screen.getByTestId('holdings-glance-agate-right'))
        .getAllByTestId(/^holdings-glance-agate-row-/)
        .map((row) => row.getAttribute('data-code'))
    ).toEqual(['00637L', '2454'])
    expect(screen.getByTestId('holdings-glance-agate-row-2454')).toHaveTextContent('停損')
    expect(screen.getByTestId('holdings-glance-agate-footer')).toHaveTextContent('合計市值')
    expect(screen.getByTestId('holdings-glance-agate-footer')).toHaveTextContent('合計損益')

    fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2454'))
    expect(onOpenDetail).toHaveBeenCalledWith('2454')
  })

  it('SCAN-R4: an agate row whose cumulative pct rounds to 0.0 shows "+0.0%", not "-0.0%"', () => {
    // cost 1000, price 999.8 → cumulative pct = -0.02 → rounds to 0.0. formatSignedPlainPct used to pick
    // the sign from the raw value and render a misleading "-0.0"; it now rounds first.
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '9999', name: '貼平成本', qty: 1, cost: 1000, price: 999.8, type: '股票' },
        ]}
        metricMode="cumulative"
        portfolioTotalValue={999.8}
      />
    )
    const pct = screen
      .getByTestId('holdings-glance-agate-row-9999')
      .querySelector('.holdings-glance-agate-pct')
    expect(pct?.textContent).toBe('+0.0%')
    expect(pct?.textContent).not.toMatch(/-0\.0|−0\.0/)
  })

  it('SWEEP-38: spectrum compact pct rounds before choosing the sign', () => {
    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={[{ code: '9999', name: '貼平股', qty: 1, cost: 1000, price: 1000 }]}
        dailyReport={{ changes: [{ code: '9999', todayPnl: -0.3, changePct: -0.04 }] }}
        metricMode="today"
        portfolioTotalValue={1000}
      />
    )

    const row = screen.getByTestId('holdings-glance-spectrum-bar-9999')
    expect(row).toHaveTextContent('+0.0% ↓賠')
    expect(row.textContent || '').not.toMatch(/-0\.0%|−0\.0%/)
  })

  it('SWEEP-38: agate signed money rounds before choosing the sign', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '9999', name: '貼平股', qty: 1, cost: 1000, price: 1000 },
          { code: '8888', name: '真虧股', qty: 1, cost: 1000, price: 990 },
        ]}
        dailyReport={{
          changes: [
            { code: '9999', todayPnl: -0.001, changePct: 0 },
            { code: '8888', todayPnl: -12.3, changePct: -1.2 },
          ],
        }}
        metricMode="today"
        portfolioTotalValue={1990}
      />
    )

    const zeroPnl = screen
      .getByTestId('holdings-glance-agate-row-9999')
      .querySelector('.holdings-glance-agate-pnl')
    const realPnl = screen
      .getByTestId('holdings-glance-agate-row-8888')
      .querySelector('.holdings-glance-agate-pnl')
    expect(zeroPnl?.textContent).toBe('+0.00')
    expect(zeroPnl?.textContent || '').not.toMatch(/-0\.00|−0\.00/)
    expect(realPnl?.textContent).toBe('-12')
  })

  it('keeps today rows mounted instead of short-circuiting to banned empty copy', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{ changes: [] }}
        metricMode="today"
        resolvedTradingDay="2026/06/17"
        isFallback
        portfolioTotalValue={16000}
      />
    )

    expect(screen.queryByTestId('holdings-glance-empty-today')).not.toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-as-of')).toHaveTextContent(
      '截至 6/17 · 停在前一交易日'
    )
    expect(screen.getByTestId('holdings-glance-agate-row-2330')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toMatch(/本日損益尚未生成/)
  })

  it('G3 (F3/F8): a genuinely stale snapshot reads 資料停在 N 個交易日前, not 前一交易日', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{ changes: [] }}
        metricMode="today"
        resolvedTradingDay="2026/06/15"
        isFallback
        fallbackLag={3}
        portfolioTotalValue={16000}
      />
    )

    // The wire from the daily-report freshness lag must survive to the as-of label, otherwise a
    // 3-trading-day-old snapshot would falsely read as just yesterday's close.
    expect(screen.getByTestId('holdings-glance-as-of')).toHaveTextContent(
      '截至 6/15 · 資料停在 3 個交易日前'
    )
    expect(screen.getByTestId('holdings-glance-as-of')).not.toHaveTextContent('停在前一交易日')
  })

  it('keeps rendering today rows when at least one row has daily data', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={holdings}
        dailyReport={{
          changes: [{ code: '2330', todayPnl: 1500, changePct: 0.5 }],
        }}
        metricMode="today"
        portfolioTotalValue={16000}
      />
    )

    expect(screen.queryByTestId('holdings-glance-empty-today')).not.toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-agate-row-2330')).toBeInTheDocument()
  })

  it('renders an empty state without clickable stock controls', () => {
    render(<HoldingsGlanceViews holdings={[]} />)

    expect(screen.getByTestId('holdings-glance-empty')).toHaveTextContent('目前沒有符合的持股')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('C1: a missing-price holding shows — for 市值 in agate, not 0', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            qty: 100,
            cost: 600,
            price: 0,
            value: 0,
            pnl: -60000,
            pct: -100,
            integrityIssue: 'missing-price',
            type: '股票',
          },
        ]}
        metricMode="cumulative"
        portfolioTotalValue={10000}
        dossierByCode={new Map()}
      />
    )

    const market = screen
      .getByTestId('holdings-glance-agate-row-6488')
      .querySelector('.holdings-glance-agate-market')
    // formatPlainNumber(null) === '0'; the guard must surface — instead.
    expect(market).toHaveTextContent('—')
    expect(market?.textContent || '').not.toContain('0')
  })

  it('uses priced-subset footer totals with explicit coverage for partial missing-price rows', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '2317', name: '鴻海', qty: 10, cost: 100, price: 120, type: '股票' },
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null, type: '股票' },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔')
    expect(footer).toHaveTextContent('已知市值$1,200')
    expect(footer).toHaveTextContent('已知損益+$200')
    expect(footer.textContent || '').not.toContain('$0')
  })

  it('renders dash footer values when every agate row is unpriced', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          { code: '6488', name: '環球晶', qty: 100, cost: 600, price: null, type: '股票' },
          { code: '3661', name: '世芯-KY', qty: 10, cost: 3000, price: 0, type: '股票' },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 0/2 檔')
    expect(footer).toHaveTextContent('已知市值—')
    expect(footer).toHaveTextContent('已知損益—')
    expect(footer.textContent || '').not.toMatch(/市值\$0|損益\+0/)
  })

  it('B-3 expanded: agate footer sums only day-quoted holdings, labels 只算有報價的, and keeps stale row price + date', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: 80,
            price: 150,
            asOf: '2026-12-18',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
          },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔 · 只算有報價的')
    expect(footer).toHaveTextContent('已知市值$10,000')
    expect(footer).toHaveTextContent('已知損益+$2,000')
    expect(footer.textContent || '').not.toContain('25,000')
    expect(footer.textContent || '').not.toContain('9,000')

    const staleRow = screen.getByTestId('holdings-glance-agate-row-2317')
    expect(staleRow).toHaveTextContent('15,000')
    expect(staleRow).toHaveTextContent('12/18')
  })

  it('B-3 expanded: agate today mode footer sums only day-quoted rows and notes 只算有報價的', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: 80,
            price: 150,
            asOf: '2026-12-18',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
          },
        ]}
        dailyReport={{
          changes: [
            { code: '2330', todayPnl: 500, changePct: 5.26 },
            { code: '2317', todayPnl: 900, changePct: 6.38 },
          ],
        }}
        metricMode="today"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('已定價 1/2 檔 · 只算有報價的')
    expect(footer).toHaveTextContent('已知市值$10,000')
    expect(footer).toHaveTextContent('已知損益+$500')
    expect(footer.textContent || '').not.toContain('1,400')
  })

  it('keeps 損益可計 x/y 檔 in cumulative mode when a quoted row is missing cost', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '2330',
            name: '測試甲',
            qty: 100,
            cost: 80,
            price: 100,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
          },
          {
            code: '2317',
            name: '測試乙',
            qty: 100,
            cost: null,
            price: 150,
            asOf: '2026-12-23',
            type: '股票',
            dayQuote: { day: '2026-12-23', current: true, price: 150, change: 2 },
          },
        ]}
        metricMode="cumulative"
      />
    )

    const footer = screen.getByTestId('holdings-glance-agate-footer')
    expect(footer).toHaveTextContent('損益可計 1/2 檔')
  })

  it('formats large agate market value and PnL in 萬 on mobile while keeping exact numbers on desktop (M-1)', () => {
    const bigHoldings = [
      {
        code: '2330',
        name: '台積電',
        qty: 1,
        cost: 19950000,
        price: 22403850,
        asOf: '2026-12-23',
        type: '股票',
        dayQuote: { day: '2026-12-23', current: true, price: 22403850, change: 10 },
      },
    ]

    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )

    try {
      const mobile = render(
        <HoldingsGlanceViews viewMode="agate" holdings={bigHoldings} metricMode="cumulative" />
      )
      const mobileRow = screen.getByTestId('holdings-glance-agate-row-2330')
      expect(mobileRow.querySelector('.holdings-glance-agate-market')?.textContent).toBe(
        '2,240.4萬'
      )
      expect(mobileRow.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe('+245.4萬')
      mobile.unmount()

      vi.stubGlobal(
        'matchMedia',
        vi.fn().mockImplementation((query) => ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
      )

      render(
        <HoldingsGlanceViews viewMode="agate" holdings={bigHoldings} metricMode="cumulative" />
      )
      const desktopRow = screen.getByTestId('holdings-glance-agate-row-2330')
      expect(desktopRow.querySelector('.holdings-glance-agate-market')?.textContent).toBe(
        '22,403,850'
      )
      expect(desktopRow.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe('+2,453,850')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows mobile spectrum hint, keeps aria-labels, and reveals only tapped bar callout before opening detail (M-3 / F1-fix-3)', () => {
    const onOpenDetail = vi.fn()
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )

    try {
      render(
        <HoldingsGlanceViews
          viewMode="spectrum"
          holdings={holdings}
          dailyReport={dailyReport}
          metricMode="today"
          portfolioTotalValue={16000}
          onOpenDetail={onOpenDetail}
        />
      )
      expect(screen.getByTestId('holdings-glance-spectrum-hint')).toHaveTextContent(
        '點一根看名稱，再點一次打開'
      )
      // Initially no callout is visible (prevents overlapping labels on narrow mobile),
      // while every bar keeps its name and PnL in aria-label.
      expect(
        document.querySelectorAll('.holdings-glance-spectrum-callout.is-visible')
      ).toHaveLength(0)
      const bar2330 = screen.getByTestId('holdings-glance-spectrum-bar-2330')
      const bar2454 = screen.getByTestId('holdings-glance-spectrum-bar-2454')
      expect(bar2330.getAttribute('aria-label')).toContain('台積電')
      expect(bar2454.getAttribute('aria-label')).toContain('聯發科')

      // First tap selects and shows only that bar's callout without opening detail.
      expect(bar2330).toHaveAttribute('aria-pressed', 'false')
      fireEvent.click(bar2330)
      expect(bar2330).toHaveAttribute('aria-pressed', 'true')
      expect(onOpenDetail).not.toHaveBeenCalled()
      expect(
        document.querySelectorAll('.holdings-glance-spectrum-callout.is-visible')
      ).toHaveLength(1)
      expect(
        bar2330.querySelector('.holdings-glance-spectrum-callout')?.classList.contains('is-visible')
      ).toBe(true)

      // Tapping another bar switches the visible callout.
      fireEvent.click(bar2454)
      expect(onOpenDetail).not.toHaveBeenCalled()
      expect(
        document.querySelectorAll('.holdings-glance-spectrum-callout.is-visible')
      ).toHaveLength(1)
      expect(
        bar2454.querySelector('.holdings-glance-spectrum-callout')?.classList.contains('is-visible')
      ).toBe(true)

      // Tapping the already-selected bar opens detail.
      fireEvent.click(bar2454)
      expect(onOpenDetail).toHaveBeenCalledWith('2454')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('F1-fix-3 minor 3: renders 0.0% 打平 without arrows when PnL is zero in spectrum view', () => {
    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={holdings}
        dailyReport={dailyReport}
        metricMode="today"
        portfolioTotalValue={16000}
      />
    )
    const flatBar = screen.getByTestId('holdings-glance-spectrum-bar-00637L')
    const pctText =
      flatBar.querySelector('.holdings-glance-spectrum-callout-pct')?.textContent || ''
    expect(pctText).toBe('0.0% 打平')
    expect(pctText).not.toMatch(/[↑↓]/)
  })

  it('F1-fix-3 minor 4: truncates long agate name in inner span so 停損 chip stays unclipped', () => {
    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[
          {
            code: '030001',
            name: '這是一個非常長的示範權證名稱測試截斷',
            qty: 1000,
            cost: 1.5,
            price: 1.0,
            type: '權證',
            asOf: '2026-12-24',
            dayQuote: { day: '2026-12-24', current: true, price: 1.0, change: -0.1 },
          },
        ]}
        metricMode="cumulative"
      />
    )
    const row = screen.getByTestId('holdings-glance-agate-row-030001')
    const nameText = row.querySelector('.holdings-glance-agate-name-text')
    const chip = row.querySelector('.holdings-glance-danger-chip')
    expect(nameText?.textContent).toBe('這是一個非常長的示範權證名稱測試截斷')
    expect(chip?.textContent).toBe('停損')
    expect(nameText?.contains(chip)).toBe(false)
  })

  it('F1-fix-3: formats 9,999 exactly and switches to 萬 at 10,000 in mobile agate view', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )

    try {
      render(
        <HoldingsGlanceViews
          viewMode="agate"
          metricMode="today"
          holdings={[
            { code: '1101', name: '甲股', qty: 9999, cost: 1, price: 1, type: '股票' },
            { code: '1102', name: '乙股', qty: 10000, cost: 1, price: 1, type: '股票' },
          ]}
          dailyReport={{
            changes: [
              { code: '1101', todayPnl: 9999, changePct: 1 },
              { code: '1102', todayPnl: 10000, changePct: 1 },
            ],
          }}
        />
      )
      const below = screen.getByTestId('holdings-glance-agate-row-1101')
      const atBoundary = screen.getByTestId('holdings-glance-agate-row-1102')
      expect(below.querySelector('.holdings-glance-agate-market')?.textContent).toBe('9,999')
      expect(below.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe('+9,999')
      expect(atBoundary.querySelector('.holdings-glance-agate-market')?.textContent).toBe('1.0萬')
      expect(atBoundary.querySelector('.holdings-glance-agate-pnl')?.textContent).toBe('+1.0萬')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('G3: spectrum shows changePct without 打平 when todayPnl is missing/null/empty/dash, parses "1,080" as 1080, and keeps genuine 0 as 0.0% 打平', () => {
    const testHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 175, type: '股票' },
      { code: '2454', name: '聯發科', qty: 1000, cost: 1200, price: 1220, type: '股票' },
      { code: '0050', name: '台灣50', qty: 1000, cost: 180, price: 180, type: 'ETF' },
      { code: '2308', name: '台達電', qty: 1000, cost: 350, price: 365, type: '股票' },
      { code: '00637L', name: '滬深正2', qty: 1000, cost: 20, price: 20, type: 'ETF' },
    ]
    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        metricMode="today"
        holdings={testHoldings}
        dailyReport={{
          changes: [
            { code: '2330', changePct: 2.5 },
            { code: '2317', todayPnl: null, changePct: -1.8 },
            { code: '2454', todayPnl: '', changePct: 1.2 },
            { code: '0050', todayPnl: '—', changePct: 0 },
            { code: '2308', todayPnl: '1,080', changePct: 3.1 },
            { code: '00637L', todayPnl: 0, changePct: 0 },
          ],
        }}
      />
    )

    const pctTextOf = (code) =>
      screen
        .getByTestId(`holdings-glance-spectrum-bar-${code}`)
        .querySelector('.holdings-glance-spectrum-callout-pct')?.textContent || ''

    expect(pctTextOf('2330')).toBe('+2.5%')
    expect(pctTextOf('2317')).toBe('-1.8%')
    expect(pctTextOf('2454')).toBe('+1.2%')
    expect(pctTextOf('0050')).toBe('+0.0%')
    expect(pctTextOf('0050')).not.toContain('打平')
    expect(pctTextOf('2308')).toBe('+3.1% ↑賺')
    expect(screen.getByTestId('holdings-glance-spectrum-bar-2308').getAttribute('aria-label')).toContain(
      '+$1,080'
    )
    expect(pctTextOf('00637L')).toBe('0.0% 打平')
  })
})

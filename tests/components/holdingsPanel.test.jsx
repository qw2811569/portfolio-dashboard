// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { todayStorageDate } from '../../src/lib/datetime.js'

function buildProps(overrides = {}) {
  return {
    holdings: [],
    totalVal: 0,
    totalCost: 0,
    todayTotalPnl: 0,
    todayPnlHasPriceData: true,
    todayPnlIsStale: false,
    winners: [],
    losers: [],
    top5: [],
    holdingsIntegrityIssues: [],
    latestInsight: null,
    operatingContext: null,
    reportRefreshMeta: {},
    marketPriceSync: null,
    ...overrides,
  }
}

function stubMatchMedia(matches) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )
}

describe('components/HoldingsPanel', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders without crashing when holdings is empty', () => {
    const { container } = render(<HoldingsPanel {...buildProps()} />)
    expect(container.firstChild).toBeTruthy()
  })

  it('renders children passed through the slot', () => {
    render(
      <HoldingsPanel {...buildProps()}>
        <div data-testid="holdings-table-slot">table goes here</div>
      </HoldingsPanel>
    )
    expect(screen.getByTestId('holdings-table-slot')).toBeInTheDocument()
  })

  it('surfaces holdings integrity warnings when issues are supplied by runtime', () => {
    const issues = [{ code: '2330', name: '台積電', issue: 'price missing', severity: 'high' }]
    const { container } = render(
      <HoldingsPanel {...buildProps({ holdingsIntegrityIssues: issues })} />
    )
    // SCAN-R4: the default summary carries netPnl=null (unknown), so the headline must NOT fabricate a
    // 順風/該收手 verdict — it reads the honest 待估/缺價格 form instead.
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積損益，待估暫不判斷。'
    )
    expect(screen.getByTestId('holdings-glance-headline')).not.toHaveTextContent('順風')
    expect(screen.getByTestId('holdings-panel')).not.toHaveTextContent('一行就是一檔')
    expect(container.textContent).toContain('有 1 檔現在抓不到價格')
    expect(container.textContent).toContain('台積電(2330)')
    expect(container.textContent).not.toContain('顯示 0 / 0 檔')
  })

  it('hides holdings integrity warning when no issues are present', () => {
    const { container } = render(<HoldingsPanel {...buildProps({ holdingsIntegrityIssues: [] })} />)
    expect(container.textContent).not.toContain('現在抓不到價格')
  })

  it('keeps totals out of the v3 holdings shell when holdings are empty', () => {
    const { container } = render(
      <HoldingsPanel {...buildProps({ totalVal: 9876, todayTotalPnl: 42 })} />
    )
    expect(container.textContent).toContain('持倉看板')
    expect(container.textContent).not.toContain('顯示 0 / 0 檔')
    expect(container.textContent).not.toContain('9,876')
  })

  it('renders the v3 editorial headline without the old command card label', () => {
    render(
      <HoldingsPanel
        {...buildProps({
          operatingContext: {
            portfolioLabel: '我的組合',
            holdingsCount: 4,
            refreshBacklogCount: 1,
            refreshBacklogItems: [{ code: '2330', name: '台積電' }],
            headline: '3 檔論述仍穩 · 1 檔接近估值上緣',
            headlineTone: 'watch',
            latestInsightSummary: '目前估值仍在追蹤區間，財報更新後會更完整。',
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積損益，待估暫不判斷。'
    )
    expect(screen.queryByText('現在先看這裡')).not.toBeInTheDocument()
    expect(screen.queryByText('一行就是一檔。')).not.toBeInTheDocument()
  })

  it('SCAN-R4: the headline tells the honest 待估 truth when net P&L is unknown, and only claims 順風/逆風 when it is known', () => {
    // Unknown net P&L (all-unpriced / report doesn't cover holdings): summary.netPnl is null. The old code
    // coerced it to 0 → a 順風 verdict beside a "—" figure. Now it must not fabricate a verdict.
    const { rerender } = render(
      <HoldingsPanel {...buildProps({ glanceSummary: { netPnl: null, totalCount: 3 } })} />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積損益，待估暫不判斷。'
    )
    expect(screen.getByTestId('holdings-glance-headline')).not.toHaveTextContent('順風')
    expect(screen.getByTestId('holdings-glance-headline')).not.toHaveTextContent('該收手')
    // The honest headline must line up with the sibling figure, which shows the missing sentinel "—"
    // (formatSignedMoney(null)) — the two surfaces agree that net P&L is unknown (Codex R1).
    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('—')

    // A KNOWN positive net P&L still reads 順風 (the honest branch only triggers on unknown data).
    rerender(
      <HoldingsPanel
        {...buildProps({ glanceSummary: { netPnl: 4200, totalCount: 3, wins: 2, losses: 1 } })}
      />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積順風，沒有一檔從買進跌 12% 以上。'
    )

    // A KNOWN negative net P&L reads 逆風.
    rerender(
      <HoldingsPanel
        {...buildProps({ glanceSummary: { netPnl: -4200, totalCount: 3, wins: 1, losses: 2 } })}
      />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積逆風，沒有一檔從買進跌 12% 以上。'
    )
  })

  it('compresses the computed holdings net on mobile without the old lead', () => {
    stubMatchMedia(true)

    render(
      <HoldingsPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電' }],
          glanceSummary: {
            headline: '1 順風 · 0 逆風 · 0 當沖',
            netPnl: 500,
            totalCount: 1,
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('+$500')
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積順風，沒有一檔從買進跌 12% 以上。'
    )
    const headerSummary = screen.getByTestId('holdings-glance-header-summary')
    expect(headerSummary).toHaveTextContent('0 賺 0 賠 · 還沒有從買進跌 12% 以上')
    expect(headerSummary.textContent).not.toMatch(/[紅綠]/)
    expect(screen.queryByText(/預設只展開最該看的一檔/)).not.toBeInTheDocument()
  })

  it('names the quote date instead of 本日 when the quotes are not from today', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'))
    const props = buildProps({
      metricMode: 'today',
      holdings: [{ code: '2330', name: '測試股' }],
      glanceSummary: { netPnl: 1200, totalCount: 1, wins: 1, losses: 0 },
    })
    const { rerender } = render(<HoldingsPanel {...props} resolvedTradingDay="2026-12-24" />)
    const headline = screen.getByTestId('holdings-glance-headline')
    expect(headline).toHaveTextContent('12/24 順風，沒有一檔從買進跌 12% 以上。')
    expect(screen.getByText('12/24 損益')).toBeInTheDocument()
    expect(screen.queryByText('本日損益')).toBeNull()

    rerender(<HoldingsPanel {...props} resolvedTradingDay="2026-12-25" />)
    expect(headline).toHaveTextContent('本日順風，沒有一檔從買進跌 12% 以上。')

    rerender(<HoldingsPanel {...props} resolvedTradingDay={null} />)
    expect(headline).toHaveTextContent('當天順風，沒有一檔從買進跌 12% 以上。')
  })

  it('renders canonical glance header copy for today and cumulative metrics', () => {
    const dangerHolding = { code: '3013', name: '晟銘電', signal: 'cut' }
    const { rerender } = render(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'today',
          resolvedTradingDay: todayStorageDate(),
          holdings: [dangerHolding],
          glanceSummary: {
            netPnl: 1200,
            totalCount: 3,
            wins: 2,
            losses: 1,
            dangerHolding,
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '本日順風，1 檔從買進跌 12% 以上。'
    )
    expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '2 賺 1 賠 · 只有 晟銘電 從買進跌 12% 以上'
    )
    expect(screen.getByText('本日損益')).toBeInTheDocument()

    rerender(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'cumulative',
          holdings: [dangerHolding],
          glanceSummary: {
            netPnl: 1200,
            totalCount: 3,
            wins: 2,
            losses: 1,
            dangerHolding,
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積順風，1 檔從買進跌 12% 以上。'
    )
    expect(screen.getByText('未實現累積')).toBeInTheDocument()
  })

  it('the headline states the real number of stop-loss holdings, not a fixed 「一檔」', () => {
    const triggered = Array.from({ length: 9 }, (_, index) => ({
      code: String(1101 + index),
      name: `測試股${index + 1}`,
      qty: 1,
      cost: 100,
      price: 80,
    }))
    render(
      <HoldingsPanel
        {...buildProps({
          holdings: triggered,
          glanceSummary: { netPnl: 500, totalCount: 9, wins: 0, losses: 9 },
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '累積順風，9 檔從買進跌 12% 以上。'
    )
    expect(screen.getByTestId('holdings-panel')).not.toHaveTextContent('收手')
  })

  it('shows how many holdings the total covers, its day, and which ones were left out', () => {
    const held = { qty: 1, cost: 100, price: 110 }
    render(
      <HoldingsPanel
        {...buildProps({
          holdings: [
            { ...held, code: '1101', name: '測試股1', dayQuote: { current: true } },
            { ...held, code: '030001', name: '測試權證1', dayQuote: { current: false } },
          ],
          glanceSummary: {
            netPnl: 10,
            totalCount: 2,
            quoteCoverage: { coveredCount: 1, expectedCount: 2, day: '2026-12-22' },
          },
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-coverage')).toHaveTextContent(
      '1/2 檔有報價 · 截至 12/22 · 1 檔沒有當天報價，沒算在裡面'
    )
    expect(screen.getByTestId('holdings-glance-left-out')).toHaveTextContent(
      '沒有當天報價：測試權證1'
    )
  })

  it('appends 盤中 to the default cumulative coverage line only when quotes are intraday', () => {
    const held = { qty: 1, cost: 100, price: 110 }
    const { rerender } = render(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'cumulative',
          holdings: [
            { ...held, code: '9901', name: '盤中股', dayQuote: { current: true, intraday: true } },
          ],
          glanceSummary: {
            netPnl: 10,
            totalCount: 1,
            quoteCoverage: { coveredCount: 1, expectedCount: 1, day: '2026-12-29' },
          },
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-coverage')).toHaveTextContent(
      '1/1 檔有報價 · 截至 12/29 盤中'
    )

    rerender(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'cumulative',
          holdings: [
            { ...held, code: '9901', name: '收盤股', dayQuote: { current: true, intraday: false } },
          ],
          glanceSummary: {
            netPnl: 10,
            totalCount: 1,
            quoteCoverage: { coveredCount: 1, expectedCount: 1, day: '2026-12-29' },
          },
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-coverage')).toHaveTextContent(
      '1/1 檔有報價 · 截至 12/29'
    )
    expect(screen.getByTestId('holdings-glance-coverage')).not.toHaveTextContent('盤中')
  })

  it('G2: header counts every triggered holding so 只有 X never lies when 2+ are cut', () => {
    const byPct = {
      code: '2002',
      name: '深跌股',
      qty: 1,
      cost: 100,
      price: 80,
      value: 80,
      pct: -20,
    }
    const bySignal = { code: '3013', name: '晟銘電', signal: 'cut' }
    const { rerender } = render(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'today',
          holdings: [byPct, bySignal],
          glanceSummary: { netPnl: -1200, totalCount: 3, wins: 1, losses: 2 },
        })}
      />
    )
    // One triggered by drawdown (pct<=-12), one by signal — both counted, names listed.
    expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '1 賺 2 賠 · 2 檔從買進跌 12% 以上（深跌股、晟銘電）'
    )

    // 3+ triggered → first two names then 等, never a false 只有 X.
    const third = {
      code: '2003',
      name: '再跌股',
      qty: 1,
      cost: 100,
      price: 70,
      value: 70,
      pct: -30,
    }
    rerender(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'today',
          holdings: [byPct, bySignal, third],
          glanceSummary: { netPnl: -1200, totalCount: 3, wins: 1, losses: 2 },
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '3 檔從買進跌 12% 以上（深跌股、晟銘電 等）'
    )
  })

  it('renders stale-report metadata without reusing the rejected row P&L as today', () => {
    render(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'today',
          holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }],
          dailyReport: null,
          dailyReportFreshness: {
            data: null,
            resolvedTradingDay: null,
            isFallback: false,
            tradingDayLag: 0,
            emptyReason: 'stale-report',
            source: 'daily-report-runtime',
            staleReportTradingDay: '2026/06/11',
            staleReportTradingDayLag: 22,
          },
          // Deliberately inject the rejected report's total. The stale branch must abstain even if
          // an upstream caller accidentally leaves this old aggregate in the summary.
          glanceSummary: { netPnl: 1680, totalCount: 1, wins: 1, losses: 0 },
        })}
      />
    )

    const bodyText = document.body.textContent || ''
    expect(screen.getByText(/持倉看板/)).toHaveTextContent('截至 6/11 · 資料停在 22 個交易日前')
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '本日損益，待估暫不判斷。'
    )
    expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
      '最新完整日報停在 6/11（22 個交易日前）；未採用為本日損益'
    )
    expect(bodyText).not.toContain('尚無完整交易日報')
    expect(bodyText).not.toContain('+$1,680')
    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('—')
  })

  it.each(['today', 'daily'])(
    'unknown reason abstains across headline, summary and money in %s mode',
    (metricMode) => {
      render(
        <HoldingsPanel
          {...buildProps({
            metricMode,
            dailyReportEmptyReason: 'producer-added-later',
            glanceSummary: { netPnl: 1680, wins: 1, losses: 0 },
          })}
        />
      )
      expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
        '本日損益，待估暫不判斷。'
      )
      expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
        '日報狀態未確認；本日損益暫不判斷'
      )
      expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('—')
      expect(screen.getByTestId('holdings-glance-net-value')).toHaveClass('flat-c')
      expect(document.body.textContent).not.toContain('+$1,680')
    }
  )

  it.each([true, ['no-report'], {}])(
    'hostile reason never asserts zero history (%j)',
    (dailyReportEmptyReason) => {
      render(<HoldingsPanel {...buildProps({ metricMode: 'today', dailyReportEmptyReason })} />)
      expect(screen.getByTestId('holdings-glance-header-summary')).toHaveTextContent(
        '日報狀態未確認'
      )
      expect(screen.getByTestId('holdings-glance-headline')).not.toHaveTextContent('尚無歷史資料')
    }
  )

  it.each([true, false])('known no-report preserves cost-basis distinction (%s)', (hasCost) => {
    render(
      <HoldingsPanel
        {...buildProps({
          metricMode: 'today',
          dailyReportFreshness: { emptyReason: 'no-report' },
          holdings: hasCost ? [{ code: '2330', qty: 10, cost: 900 }] : [],
        })}
      />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      hasCost ? '尚無收盤資料，等待完整日報。' : '尚無歷史資料，先建立持倉紀錄。'
    )
    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('尚無收盤')
  })

  it('a malformed summary never turns into a numeric sentiment after the presentation refactor', () => {
    render(
      <HoldingsPanel {...buildProps({ metricMode: 'today', glanceSummary: { netPnl: false } })} />
    )
    expect(screen.getByTestId('holdings-glance-headline')).toHaveTextContent(
      '本日損益，待估暫不判斷。'
    )
  })

  it('unknown does not override cumulative mode or a present report', () => {
    const props = {
      dailyReportEmptyReason: 'producer-added-later',
      glanceSummary: { netPnl: 1680, wins: 1, losses: 0 },
    }
    const view = render(<HoldingsPanel {...buildProps({ ...props, metricMode: 'cumulative' })} />)
    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('+$1,680')
    view.rerender(
      <HoldingsPanel
        {...buildProps({ ...props, metricMode: 'today', dailyReport: { date: '2026/06/11' } })}
      />
    )
    expect(screen.getByTestId('holdings-glance-net-value')).toHaveTextContent('+$1,680')
  })

  it('renders the view switcher and metric toggle as sticky-ready controls', () => {
    const onGlanceViewModeChange = vi.fn()
    const onMetricModeChange = vi.fn()

    render(
      <HoldingsPanel
        {...buildProps({
          glanceViewMode: 'spectrum',
          metricMode: 'cumulative',
          onGlanceViewModeChange,
          onMetricModeChange,
          glanceSummary: {
            headline: '2 順風 · 1 逆風 · 0 當沖',
            netPnl: 1200,
            totalCount: 3,
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-view-switcher-spectrum')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByTestId('holdings-glance-metric-toggle-cumulative')).toHaveAttribute(
      'aria-pressed',
      'true'
    )

    fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
    fireEvent.click(screen.getByTestId('holdings-glance-metric-toggle-today'))

    expect(onGlanceViewModeChange).toHaveBeenCalledWith('agate')
    expect(onMetricModeChange).toHaveBeenCalledWith('today')
  })

  it('keeps the today/cumulative metric toggle visible and interactive in list view (H-6)', () => {
    const onMetricModeChange = vi.fn()

    render(
      <HoldingsPanel
        {...buildProps({
          glanceViewMode: 'list',
          metricMode: 'today',
          onMetricModeChange,
          glanceSummary: {
            headline: '本日順風',
            netPnl: 1200,
            totalCount: 1,
          },
        })}
      />
    )

    expect(screen.getByTestId('holdings-glance-metric-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('holdings-glance-metric-toggle-today')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    fireEvent.click(screen.getByTestId('holdings-glance-metric-toggle-cumulative'))
    expect(onMetricModeChange).toHaveBeenCalledWith('cumulative')
  })

  it('keeps tracked-stocks sync status visible in the v3 holdings shell', () => {
    const syncedAt = new Date().toISOString()
    vi.stubGlobal('localStorage', {
      getItem(key) {
        if (key !== 'pf-me-tracked-sync-v1') return null
        return JSON.stringify({
          portfolioId: 'me',
          status: 'fresh',
          lastSyncedAt: syncedAt,
          totalTracked: 2,
          source: 'live-sync',
        })
      },
      setItem() {},
    })

    render(<HoldingsPanel {...buildProps({ activePortfolioId: 'me' })} />)
    expect(screen.getByTestId('tracked-stocks-sync-badge')).toHaveTextContent('已同步')
  })

  it('surfaces close-price sync as a visible holdings action', () => {
    const refreshPrices = vi.fn()

    render(
      <HoldingsPanel
        {...buildProps({
          refreshPrices,
          marketPriceSync: {
            status: 'success',
            syncedAt: '2026-05-01T06:00:00.000Z',
          },
        })}
      />
    )

    const button = screen.getByTestId('holdings-refresh-prices')
    expect(button).toHaveTextContent('同步收盤價')

    fireEvent.click(button)
    expect(refreshPrices).toHaveBeenCalledTimes(1)
  })

  it('disables the holdings close-price sync action while syncing', () => {
    render(<HoldingsPanel {...buildProps({ refreshPrices: vi.fn(), refreshing: true })} />)

    const button = screen.getByTestId('holdings-refresh-prices')
    expect(button).toHaveTextContent('同步中...')
    expect(button).toBeDisabled()
  })

  it('renders target-price data error when dossier carries a target fetch failure', () => {
    const { container } = render(
      <HoldingsPanel
        {...buildProps({
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              targetFetchError: { status: 404, message: 'no target snapshot' },
            },
          ],
        })}
      />
    )

    expect(container.querySelector('[data-error="target-prices"]')).toBeTruthy()
    expect(container.textContent).toContain('無券商目標價')
  })

  it('renders an accuracy gate block when FinMind fallback is carrying holdings data', () => {
    render(
      <HoldingsPanel
        {...buildProps({
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              finmindDegraded: {
                reason: 'api-timeout',
                fallbackAgeLabel: '昨天',
              },
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
    expect(screen.getByTestId('accuracy-gate-block')).toHaveAttribute('data-reason', 'api-timeout')
    expect(screen.getByText(/FinMind/i)).toBeInTheDocument()
  })

  it('does not render the legacy tracked-stocks auth card in the v3 holdings shell', () => {
    vi.stubGlobal('localStorage', {
      getItem(key) {
        if (key !== 'pf-me-tracked-sync-v1') return null
        return JSON.stringify({
          portfolioId: 'me',
          status: 'failed',
          lastAttemptAt: '2026-04-19T06:00:00.000Z',
          lastSyncedAt: '2026-04-18T06:00:00.000Z',
          totalTracked: 2,
          source: 'live-sync',
          lastError: 'Unauthorized',
          errorStatus: 401,
        })
      },
      setItem() {},
    })

    const { container } = render(<HoldingsPanel {...buildProps({ activePortfolioId: 'me' })} />)
    expect(container.querySelector('[data-error="tracked-stocks"]')).toBeFalsy()
    expect(container.textContent).not.toContain('登入 session 過期')
  })

  it('renders service failure and possible cached-data disclosure through the real producer', () => {
    const { container } = render(
      <HoldingsPanel
        {...buildProps({
          activePortfolioId: 'me',
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          holdingDossiers: [
            {
              code: '2330',
              finmindDegraded: { reason: 'api-timeout', hasFallbackSnapshot: false },
            },
          ],
          marketPriceSync: { status: 'failed' },
        })}
      />
    )
    const banner = screen.getByTestId('upstream-health-banner')
    expect(banner).toHaveTextContent('部分資料狀態異常或更新失敗')
    expect(banner).toHaveTextContent('部分區塊可能沿用前一次成功的資料，請留意資料日期與狀態提示。')
    expect(banner).not.toHaveTextContent('稍後自動補正')
    expect(container.querySelector('[data-testid="accuracy-gate-block"]')).toBeFalsy()
  })

  it('collapses multiple upstream failures into one global banner', () => {
    vi.stubGlobal('localStorage', {
      getItem(key) {
        if (key !== 'pf-me-tracked-sync-v1') return null
        return JSON.stringify({
          portfolioId: 'me',
          status: 'failed',
          lastAttemptAt: '2026-04-19T06:00:00.000Z',
          lastSyncedAt: '2026-04-18T06:00:00.000Z',
          totalTracked: 2,
          source: 'live-sync',
          lastError: 'Unauthorized',
          errorStatus: 401,
        })
      },
      setItem() {},
    })

    const { container } = render(
      <HoldingsPanel
        {...buildProps({
          activePortfolioId: 'me',
          holdingDossiers: [
            {
              code: '2330',
              name: '台積電',
              finmindDegraded: { reason: 'auth-required' },
              targetFetchError: { status: 401, message: 'Unauthorized' },
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('upstream-health-banner')).toBeInTheDocument()
    expect(screen.getByTestId('upstream-health-banner')).toHaveTextContent('資料授權沒跟上')
    expect(screen.queryByRole('link', { name: '前往登入' })).not.toBeInTheDocument()
    expect(container.querySelector('[data-testid="accuracy-gate-block"]')).toBeFalsy()
    expect(container.querySelector('[data-error="target-prices"]')).toBeFalsy()
    expect(container.querySelector('[data-error="tracked-stocks"]')).toBeFalsy()
  })

  it('keeps stale today pnl out of the v3 shell-level count summary', () => {
    render(
      <HoldingsPanel
        {...buildProps({
          holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
          totalVal: 950,
          totalCost: 900,
          todayTotalPnl: null,
          todayPnlHasPriceData: false,
          todayPnlIsStale: true,
        })}
      />
    )

    expect(screen.queryByTestId('holdings-summary-today-pnl')).not.toBeInTheDocument()
    expect(screen.getByTestId('holdings-panel')).not.toHaveTextContent('顯示 1 / 1 檔')
  })

  it('renders the canonical quick filter bar without legacy search and saved controls', async () => {
    render(
      <HoldingsPanel
        {...buildProps({
          holdingsFilterBar: {
            totalCount: 3,
            filteredCount: 2,
            activeFilterCount: 2,
            searchQuery: 'AI',
            debouncedSearchQuery: 'AI',
            primaryChips: [
              { key: 'attention', label: '🔥 需關注', count: 1, active: false, onClick: vi.fn() },
              { key: 'all', label: '📊 全部', count: 3, active: true, onClick: vi.fn() },
            ],
            filterGroups: [
              {
                key: 'type',
                label: '類型',
                chips: [
                  { key: 'growth', label: '成長股', count: 2, active: true, onClick: vi.fn() },
                ],
              },
            ],
            savedFilters: [{ id: 'focus', name: '法說前先看', filterState: {} }],
            activeSavedFilterId: '',
            canSaveCurrentFilter: true,
            onSearchChange: vi.fn(),
            onSaveCurrentFilter: vi.fn(() => ({ ok: true })),
            onApplySavedFilter: vi.fn(),
            onClearAll: vi.fn(),
          },
        })}
      />
    )

    await waitFor(() =>
      expect(screen.getByTestId('holdings-filter-collapsed-summary')).toBeInTheDocument()
    )
    expect(screen.getByTestId('holdings-filter-primary-attention')).toBeInTheDocument()
    expect(screen.getByTestId('holdings-v2-sort-select')).toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-expand')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-search')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-saved-select')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-save')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filter-type-growth')).not.toBeInTheDocument()
  })
})

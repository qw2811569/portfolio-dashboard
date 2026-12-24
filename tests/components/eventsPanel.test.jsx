// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventsPanel } from '../../src/components/events/EventsPanel.jsx'

function buildProps(overrides = {}) {
  return {
    filterType: '全部',
    setFilterType: vi.fn(),
    filteredEvents: [],
    catalystFilter: '全部',
    setCatalystFilter: vi.fn(),
    operatingContext: null,
    onNavigateDaily: vi.fn(),
    ...overrides,
  }
}

describe('components/EventsPanel', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1024 })
  })

  it('shows the empty-state welcome card when no events are filtered in', () => {
    render(<EventsPanel {...buildProps()} />)

    expect(screen.getByText('清單裡沒有事件')).toBeInTheDocument()
    expect(document.querySelector('[data-empty-state="events"]')).toBeTruthy()
  })

  it('does not render a manual CTA in the quiet-window empty state', () => {
    render(<EventsPanel {...buildProps()} />)
    expect(screen.queryByRole('button', { name: /前往收盤分析/i })).not.toBeInTheDocument()
  })

  it('hides empty-state welcome and shows event cards when filteredEvents has items', () => {
    const events = [
      {
        title: '台積電法說會',
        date: '2026-04-15',
        eventType: 'earnings',
        impact: 'high',
        stock: { code: '2330', name: '台積電' },
      },
    ]

    render(<EventsPanel {...buildProps({ filteredEvents: events })} />)

    expect(screen.queryByText('清單裡沒有事件')).not.toBeInTheDocument()
    expect(screen.getByText('台積電法說會')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '補充結果' })).not.toBeInTheDocument()
  })

  it('passes portfolio holding codes into the event timeline', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          holdingCodes: ['3017'],
          filteredEvents: [
            {
              id: 'evt-holding',
              title: '奇鋐法說會',
              date: '2026-04-28',
              eventType: 'earnings',
              recordType: 'event',
              stocks: ['奇鋐 3017'],
            },
          ],
        })}
      />
    )

    expect(screen.getByText('04/28 · 持股')).toBeInTheDocument()
  })

  it('uses eventDate fallback and relatedStocks when the primary date/stocks fields are unusable', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          holdingCodes: ['3017'],
          filteredEvents: [
            {
              id: 'evt-related-only',
              title: '奇鋐法說會',
              date: '2026-02-31',
              eventDate: '2026-04-28',
              eventType: 'earnings',
              recordType: 'event',
              pred: 'up',
              relatedStocks: [null, { code: '3017', name: '奇鋐' }],
            },
          ],
        })}
      />
    )

    expect(screen.getByText('04/28 · 持股')).toBeInTheDocument()
    expect(screen.getByText('1 天後')).toBeInTheDocument()
    expect(screen.getByText(/3017 · 04\/28 財報 \/ 法說窗口/)).toBeInTheDocument()
    expect(screen.getByTestId('events-group-this-week')).toHaveTextContent('奇鋐法說會')
    expect(screen.queryByText('2026-02-31')).not.toBeInTheDocument()
    expect(screen.queryByTestId('events-group-later')?.textContent || '').not.toContain(
      '奇鋐法說會'
    )
    const marker = document.querySelector('.events-timeline__marker[aria-label="奇鋐法說會"]')
    expect(marker).toHaveAttribute('title', expect.stringContaining('04/28'))
    expect(marker).not.toHaveAttribute('title', expect.stringContaining('2026-02-31'))
  })

  it('filters out leaked news records so events tab does not render news cards', () => {
    const mixedRecords = [
      {
        id: 'event-1',
        title: '台積電法說會',
        date: '2026-04-15',
        eventType: 'earnings',
        impact: 'high',
        pred: 'up',
        recordType: 'event',
      },
      {
        id: 'news-1',
        title: 'Google News headline',
        date: '2026-04-15',
        recordType: 'news',
      },
    ]

    render(<EventsPanel {...buildProps({ filteredEvents: mixedRecords })} />)

    expect(screen.getByText('台積電法說會')).toBeInTheDocument()
    expect(screen.queryByText('Google News headline')).not.toBeInTheDocument()
  })

  it('uses one lifecycle state for countdown and review status without contradictory chips', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-22T12:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [
            {
              id: 'verified-event',
              title: '已命中事件',
              date: '2026-07-17',
              eventType: 'earnings',
              impact: 'high',
              pred: 'up',
              recordType: 'event',
              status: 'closed',
              correct: true,
            },
            {
              id: 'unverified-event',
              title: '未判定事件',
              date: '2026-07-17',
              eventType: 'earnings',
              impact: 'high',
              pred: 'up',
              recordType: 'event',
              status: 'closed',
              correct: null,
            },
            {
              id: 'review-ready-event',
              title: '週五追蹤事件',
              date: '2026-07-17',
              trackingStart: '2026-07-17',
              eventType: 'earnings',
              impact: 'high',
              pred: 'up',
              recordType: 'event',
              status: 'tracking',
              priceHistory: [
                { date: '2026/07/20', prices: { 2330: 600 } },
                { date: '2026/07/21', prices: { 2330: 610 } },
                { date: '2026/07/22', prices: { 2330: 620 } },
              ],
            },
          ],
        })}
      />
    )

    expect(screen.getByText('驗證命中')).toBeInTheDocument()
    expect(screen.getByText('未驗證')).toBeInTheDocument()
    expect(screen.getAllByText('待驗證')).toHaveLength(1)
    expect(screen.getAllByText('已過 5 天')).toHaveLength(3)
    expect(screen.queryByText(/已過 5 天 · 待驗證/)).not.toBeInTheDocument()
  })

  it('derives event-feed freshness and as-of from event source timestamps, never holdings/default fresh', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-22T12:00:00+08:00'))

    const { rerender } = render(
      <EventsPanel
        {...buildProps({
          staleStatus: 'fresh',
          filteredEvents: [
            {
              id: 'stale-source-event',
              title: '事件來源偏舊',
              date: '2026-07-30',
              eventType: 'earnings',
              recordType: 'event',
              sourceUpdatedAt: '2026-07-17T08:00:00.000Z',
            },
          ],
        })}
      />
    )

    expect(screen.getByText('偏舊')).toBeInTheDocument()
    expect(screen.getByText('事件來源 截至 7/17')).toBeInTheDocument()

    rerender(
      <EventsPanel
        {...buildProps({
          staleStatus: 'fresh',
          filteredEvents: [
            {
              id: 'missing-source-event',
              title: '事件來源未知',
              date: '2026-07-30',
              eventType: 'earnings',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    expect(screen.getByText('待補')).toBeInTheDocument()
    expect(screen.getByText(/暫時無法更新/)).toBeInTheDocument()
    expect(screen.queryByText('最新')).not.toBeInTheDocument()
  })

  it('renders TW-specific filter chips', () => {
    render(<EventsPanel {...buildProps()} />)

    expect(screen.getByRole('button', { name: '財報日' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '除權息' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '股東會' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '策略變動' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '資訊' })).toBeInTheDocument()
  })

  // B-007 R2 (Codex R1 P3 migration coverage): the filter chips
  // migrated from inline-style `Button` to the shared `Chip`
  // primitive. The selected chip MUST surface `aria-pressed="true"`
  // and ship at the 44px touch target.
  it('B-007 R2: EventsFilter selected chip ships aria-pressed="true" + 44px tap target via Chip primitive', () => {
    render(<EventsPanel {...buildProps({ filterType: 'earnings' })} />)
    const selected = screen.getByTestId('events-filter-earnings')
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect(selected.tagName).toBe('BUTTON')
    expect(selected.style.minHeight).toBe('44px')
    expect(selected.getAttribute('data-chip-selected')).toBe('true')

    // Non-selected chips should have aria-pressed="false" + no
    // data-chip-selected attribute.
    const unselected = screen.getByTestId('events-filter-ex-dividend')
    expect(unselected.getAttribute('aria-pressed')).toBe('false')
    expect(unselected.hasAttribute('data-chip-selected')).toBe(false)
  })

  it('collapses informational events by default on the all-events view', () => {
    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-div',
              title: '台積電除息',
              date: '2026-05-15',
              eventType: 'ex-dividend',
              recordType: 'event',
              cashDividend: 4,
              stocks: ['台積電 2330'],
            },
            {
              id: 'evt-info',
              title: '台積電紀念品領取提醒',
              date: '2026-05-18',
              eventType: 'informational',
              recordType: 'event',
              stocks: ['台積電 2330'],
            },
          ],
        })}
      />
    )

    expect(screen.getByText('台積電除息')).toBeInTheDocument()
    expect(screen.queryByText('台積電紀念品領取提醒')).not.toBeInTheDocument()
    expect(screen.getByTestId('events-informational-collapse')).toBeInTheDocument()
  })

  it('groups primary event cards by this week, next week, and later windows', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-this-week',
              title: '台積電法說會',
              date: '2026-04-29',
              eventType: 'earnings',
              recordType: 'event',
            },
            {
              id: 'evt-next-week',
              title: '聯發科除息',
              date: '2026-05-06',
              eventType: 'ex-dividend',
              recordType: 'event',
            },
            {
              id: 'evt-later',
              title: '廣達股東會',
              date: '2026-05-14',
              eventType: 'shareholding-meeting',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('events-group-this-week')).toHaveTextContent('本週')
    expect(screen.getByTestId('events-group-next-week')).toHaveTextContent('下週')
    expect(screen.getByTestId('events-group-later')).toHaveTextContent('兩週後')
  })

  it('moves past event cards out of forward-looking week buckets', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-expired',
              title: '三星記憶體工人罷工威脅',
              date: '2026-03-13',
              eventType: 'earnings',
              recordType: 'event',
            },
            {
              id: 'evt-current',
              title: '台積電法說會',
              date: '2026-04-29',
              eventType: 'earnings',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    const upcoming = screen.getByTestId('events-group-this-week')
    const expired = screen.getByTestId('events-group-expired')
    expect(upcoming.compareDocumentPosition(expired)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByTestId('events-group-expired-details')).not.toHaveAttribute('open')
    expect(screen.getByTestId('events-group-expired')).toHaveTextContent('已過期')
    expect(screen.getByTestId('events-group-expired')).toHaveTextContent('三星記憶體工人罷工威脅')
    expect(screen.getByTestId('events-group-this-week')).toHaveTextContent('台積電法說會')
    expect(screen.getByTestId('events-group-this-week')).not.toHaveTextContent(
      '三星記憶體工人罷工威脅'
    )
  })

  it('keeps non-current mobile date buckets collapsed by default', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-expired',
              title: '金管會驗證',
              date: '2026-04-10',
              eventType: 'macro',
              recordType: 'event',
            },
            {
              id: 'evt-later',
              title: '115Q1 概估',
              date: '2026-05-20',
              eventType: 'earnings',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('events-group-expired-details')).not.toHaveAttribute('open')
    expect(screen.getByTestId('events-group-later-details')).not.toHaveAttribute('open')
  })

  it('shows the current-week priority cards on mobile but keeps the rest collapsed', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-today',
              title: '今天法說',
              date: '2026-04-27',
              eventType: 'earnings',
              recordType: 'event',
            },
            {
              id: 'evt-this-week-rest',
              title: '本週其餘',
              date: '2026-05-03',
              eventType: 'earnings',
              recordType: 'event',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('events-group-this-week')).toHaveTextContent('今天法說')
    expect(screen.getByTestId('events-group-this-week-rest')).not.toHaveAttribute('open')
  })

  it('shows a macro event that closed itself as ended, not as unverified', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))
    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'fomc-2026-03-18',
              title: 'FOMC 利率決議',
              date: '2026-03-18',
              eventType: 'macro',
              recordType: 'event',
              status: 'closed',
              correct: null,
              autoClosed: true,
              autoClosedReason: '日期已過，沒有對應個股，不計命中',
              verificationStatus: 'not-applicable',
            },
          ],
        })}
      />
    )

    const expired = screen.getByTestId('events-group-expired')
    expect(expired).toHaveTextContent('已結束')
    expect(expired).toHaveTextContent('日期已過，沒有對應個股，不計命中')
    expect(expired).not.toHaveTextContent('未驗證')
  })

  it('shows why a tracked event has no score', () => {
    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-unscored',
              title: '台積電法說會',
              date: '2026-03-16',
              eventType: 'earnings',
              recordType: 'event',
              status: 'tracking',
              stocks: ['台積電 2330'],
              unscoredReason: '未計分：還查不到 3/16 的收盤價',
            },
          ],
        })}
      />
    )
    expect(screen.getByTestId('event-status-note')).toHaveTextContent(
      '未計分：還查不到 3/16 的收盤價'
    )
  })

  it('asks for the stock code when an overdue prediction names none', () => {
    const event = {
      id: 'evt-no-code',
      title: '鴻海法說會',
      eventType: 'earnings',
      recordType: 'event',
      status: 'pending',
      pred: 'up',
      stocks: [],
    }
    const show = (date) =>
      render(
        <EventsPanel
          {...buildProps({ filterType: '全部', filteredEvents: [{ ...event, date }] })}
        />
      )
    const { unmount } = show('2026-03-16')
    expect(screen.getByTestId('event-status-note')).toHaveTextContent(
      '日期已過，還沒有股票代號，沒辦法計分。請補上代號'
    )
    unmount()
    show('2099-03-16')
    expect(screen.queryByTestId('event-status-note')).toBeNull()
  })

  it('expands the informational section on demand', () => {
    render(
      <EventsPanel
        {...buildProps({
          filterType: '全部',
          filteredEvents: [
            {
              id: 'evt-info',
              title: '台積電紀念品領取提醒',
              date: '2026-05-18',
              eventType: 'informational',
              recordType: 'event',
              stocks: ['台積電 2330'],
            },
          ],
        })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '展開資訊型' }))
    expect(screen.getByText('台積電紀念品領取提醒')).toBeInTheDocument()
    expect(screen.getByText('資訊備查')).toBeInTheDocument()
  })

  it('renders a single-line neutral notice only when one or more sources failed today', () => {
    const { rerender } = render(
      <EventsPanel
        {...buildProps({
          calendarSourceStatus: {
            'dgbas-calendar': { status: 'ok', label: '主計總處' },
            'mof-calendar': { status: 'failed', label: '財政部', reason: 'http_503' },
            'finmind-dividend': {
              status: 'failed',
              label: 'FinMind 除權息',
              failedCount: 1,
              totalCount: 3,
              reason: 'failed:1/3',
            },
            mops: {
              status: 'not_checked',
              label: 'MOPS 公告',
              link: 'https://mops.twse.com.tw/mops/#/web/t100sb02_1',
            },
            'market-holidays': { status: 'ok', count: 2, uncoveredYears: [2028] },
            'fsc-rss': { status: 'empty', label: '金管會' },
          },
          calendarAsOfDate: '2026-12-25',
        })}
      />
    )

    const notice = screen.getByTestId('events-source-status-notice')
    expect(notice).toHaveAttribute('role', 'status')
    expect(notice).toHaveTextContent(
      '12/25 有來源沒抓到：財政部、FinMind 除權息（3 檔有 1 檔沒抓到），其餘事件照常顯示。'
    )
    expect(notice).toHaveTextContent('法說會、股東會沒有自動查，請看公開資訊觀測站。')
    expect(notice).toHaveTextContent('2028 年的休市日還沒公布。')
    expect(screen.getByRole('link', { name: '公開資訊觀測站' })).toHaveAttribute(
      'href',
      'https://mops.twse.com.tw/mops/#/web/t100sb02_1'
    )
    expect(notice.textContent).not.toMatch(/http_503|failed:1\/3|金管會|主計總處|今日部分來源/)

    rerender(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'missing', snapshotDate: null },
        })}
      />
    )
    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '官方事件（除權息、CPI、央行、財政部）還沒收到，這裡只有固定行事曆。'
    )

    rerender(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'stale', snapshotDate: '2026-12-16' },
        })}
      />
    )
    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '官方事件只更新到 12/16。'
    )

    rerender(
      <EventsPanel
        {...buildProps({
          calendarSourceStatus: {
            'dgbas-calendar': { status: 'ok', label: '主計總處' },
            'fsc-rss': { status: 'empty', label: '金管會' },
          },
        })}
      />
    )

    expect(screen.queryByTestId('events-source-status-notice')).toBeNull()
  })

  it('shows 事件載入中 while loading and renders 月營收公布截止 on monthly revenue context block', () => {
    const { rerender } = render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarLoading: true,
        })}
      />
    )
    expect(screen.getByText('事件載入中')).toBeInTheDocument()
    expect(screen.queryByText('清單裡沒有接下來 30 天的事件')).toBeNull()

    rerender(
      <EventsPanel
        {...buildProps({
          calendarLoading: false,
          filteredEvents: [
            {
              id: 'rev-2027-01-11',
              date: '2027-01-11',
              eventDate: '2027-01-11',
              type: 'revenue',
              eventType: 'earnings',
              source: 'auto-calendar',
              title: '1/11 公布截止｜2026/12 月營收（遇假日順延）',
              stocks: ['2330'],
              status: 'pending',
              pred: 'neutral',
            },
          ],
        })}
      />
    )
    expect(screen.getByText(/月營收公布截止/)).toBeInTheDocument()
    expect(screen.queryByText(/財報 \/ 法說窗口/)).toBeNull()
  })

  it('aligns 資料狀態 badge/date with dailySnapshot and adapts missing notice when prior official events remain', () => {
    const { rerender } = render(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'fresh', snapshotDate: '2026-12-24' },
          filteredEvents: [],
        })}
      />
    )
    expect(screen.getByText('最新')).toBeInTheDocument()
    expect(screen.getByText('事件來源 截至 12/24')).toBeInTheDocument()

    rerender(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'stale', snapshotDate: '2026-12-22' },
          filteredEvents: [],
        })}
      />
    )
    expect(screen.getByText('偏舊')).toBeInTheDocument()
    expect(screen.getByText('事件來源 截至 12/22')).toBeInTheDocument()

    rerender(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'missing', snapshotDate: null },
          filteredEvents: [],
        })}
      />
    )
    expect(screen.getByText('待補')).toBeInTheDocument()
    expect(screen.queryByText(/事件來源 截至/)).toBeNull()
    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '官方事件（除權息、CPI、央行、財政部）還沒收到，這裡只有固定行事曆。'
    )

    rerender(
      <EventsPanel
        {...buildProps({
          calendarDailySnapshot: { status: 'missing', snapshotDate: null },
          filteredEvents: [
            {
              id: 'twse-ex-rights-2330-2026-12-28',
              date: '2026-12-28',
              eventDate: '2026-12-28',
              source: 'twse-ex-rights',
              eventType: 'ex-dividend',
              recordType: 'event',
              title: '台積電(2330) 除息',
              sourceUpdatedAt: '2026-12-24T08:10:00.000Z',
              stocks: ['2330'],
            },
          ],
        })}
      />
    )
    expect(screen.getByText('待補')).toBeInTheDocument()
    expect(screen.queryByText(/事件來源 截至/)).toBeNull()
    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '官方事件這次沒收到，清單上的是 12/24 收到的。'
    )
  })

  it('shows 事件載入中 before first fetch when holdings exist and never sticks on loading when holdings are empty', () => {
    const { rerender } = render(
      <EventsPanel {...buildProps({ holdingCodes: ['2330'], filteredEvents: [] })} />
    )
    expect(screen.getByText('事件載入中')).toBeInTheDocument()
    expect(screen.queryByText('清單裡沒有接下來 30 天的事件')).toBeNull()

    rerender(<EventsPanel {...buildProps({ holdingCodes: [], filteredEvents: [] })} />)
    expect(screen.queryByText('事件載入中')).toBeNull()
    expect(screen.getByText('清單裡沒有接下來 30 天的事件')).toBeInTheDocument()
  })

  it('uses factual empty-list copy when event-calendar fails and no events are cached', () => {
    const { container } = render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarSourceStatus: {
            'event-calendar': { status: 'failed', label: '事件行事曆' },
          },
        })}
      />
    )

    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '有來源沒抓到：事件行事曆，其餘事件照常顯示。'
    )
    expect(screen.getByText('清單裡沒有接下來 30 天的事件')).toBeInTheDocument()
    expect(screen.getByText('清單裡沒有事件')).toBeInTheDocument()
    expect(container.textContent).not.toContain('無重大事件')
  })

  it('uses factual empty-list copy when a filter matches zero events', () => {
    const { container } = render(
      <EventsPanel
        {...buildProps({
          filterType: 'macro',
          filteredEvents: [],
          operatingContext: { activeEventCount: 12 },
        })}
      />
    )

    expect(screen.getByText('清單裡沒有接下來 30 天的事件')).toBeInTheDocument()
    expect(screen.getByText('時間軸只顯示今天前後 30 天內的事件。')).toBeInTheDocument()
    expect(screen.queryByText('事件清單仍有 12 件待查看')).toBeNull()
    expect(screen.getByText('這個分類沒有事件。')).toBeInTheDocument()
    expect(screen.queryByText('清單裡沒有事件')).toBeNull()
    expect(screen.queryByText('產業')).toBeNull()
    expect(screen.queryByText('技術')).toBeNull()
    expect(container.textContent).not.toContain('無重大事件')
  })

  it('uses honest loading copy and omits empty-list card while calendarLoading is true', () => {
    render(<EventsPanel {...buildProps({ filteredEvents: [], calendarLoading: true })} />)

    expect(screen.getByText('事件載入中')).toBeInTheDocument()
    expect(screen.getByText('正在讀取行事曆與公告資料。')).toBeInTheDocument()
    expect(screen.queryByText('清單裡沒有事件')).toBeNull()
  })

  it('omits 其餘事件照常顯示 when dailySnapshot is missing and a live source also failed', () => {
    render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarDailySnapshot: { status: 'missing', snapshotDate: null },
          calendarSourceStatus: {
            'finmind-news': { status: 'failed', label: 'FinMind 新聞' },
          },
        })}
      />
    )

    const notice = screen.getByTestId('events-source-status-notice')
    expect(notice).toHaveTextContent('有來源沒抓到：FinMind 新聞。')
    expect(notice.textContent).not.toContain('其餘事件照常顯示')
  })

  it('C-fix-14 item 5: renders unchecked dividend holdings notice when N > 0 and omits it when N === 0', () => {
    const { rerender } = render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarUncheckedDividendCodes: ['0050', '9901'],
        })}
      />
    )
    expect(screen.getByTestId('events-source-status-notice')).toHaveTextContent(
      '有 2 檔還沒查除權息（含 ETF）。'
    )

    rerender(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarUncheckedDividendCodes: [],
        })}
      />
    )
    expect(screen.queryByTestId('events-source-status-notice')).toBeNull()
  })

  it('C-fix-15 item 5: treats filterType="all" as unfiltered empty state instead of filtered category empty copy', () => {
    render(
      <EventsPanel
        {...buildProps({
          filterType: 'all',
          filteredEvents: [],
        })}
      />
    )
    expect(screen.getByText('清單裡沒有事件')).toBeInTheDocument()
    expect(screen.queryByText('這個分類沒有事件。')).toBeNull()
  })

  it('PD-69: shows news-sourced meeting notice and 16:10 failed stock count without overwriting with live success', () => {
    render(
      <EventsPanel
        {...buildProps({
          filteredEvents: [],
          calendarDailySnapshot: {
            status: 'fresh',
            snapshotDate: '2026-12-28',
            hasMeetingMentions: true,
          },
          calendarSourceStatus: {
            mops: {
              status: 'not_checked',
              label: 'MOPS 公告',
              meetingsFromNews: true,
              link: 'https://mops.twse.com.tw/mops/#/web/t100sb02_1',
            },
            'finmind-news': {
              status: 'ok',
              count: 0,
              snapshotFailedCount: 3,
              label: 'FinMind 新聞',
            },
          },
        })}
      />
    )
    const notice = screen.getByTestId('events-source-status-notice')
    expect(notice).toHaveTextContent(
      '法說會、股東會是從新聞標題找的，可能有漏，請看公開資訊觀測站。'
    )
    expect(notice).toHaveTextContent('有 3 檔這次沒問到新聞，法說會可能漏。')
    expect(notice.textContent).not.toContain('沒有自動查')
  })

  it('PD-69: renders shared meeting change notice with safe link and inert text for unsafe link', () => {
    const notice = {
      newsDate: '2026-12-28',
      newsAt: '2026-12-28 09:00:00',
      title: '台積電法說會取消 改線上舉行',
      link: 'https://example.com/notice',
    }
    const baseEvent = {
      id: 'finmind-news-2330-earnings-2027-01-14-x',
      title: '台積電(2330) 法說會',
      date: '2027-01-14',
      eventDate: '2027-01-14',
      eventType: 'earnings',
      recordType: 'event',
      source: 'finmind-news',
      stocks: ['2330'],
      impact: 'high',
      meetingChangeNotice: notice,
    }
    const { rerender } = render(<EventsPanel {...buildProps({ filteredEvents: [baseEvent] })} />)
    const noticeEl = screen.getByTestId('event-change-notice')
    expect(noticeEl).toHaveTextContent(
      '12/28 有新聞提到這場可能改期或取消：「台積電法說會取消 改線上舉行」'
    )
    const link = noticeEl.querySelector('a')
    expect(link).toHaveAttribute('href', 'https://example.com/notice')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByTestId('event-rescheduled-badge')).toBeNull()

    rerender(
      <EventsPanel
        {...buildProps({
          filteredEvents: [
            { ...baseEvent, meetingChangeNotice: { ...notice, link: 'javascript:alert(1)' } },
          ],
        })}
      />
    )
    const unsafeNoticeEl = screen.getByTestId('event-change-notice')
    expect(unsafeNoticeEl).toHaveTextContent(
      '12/28 有新聞提到這場可能改期或取消：「台積電法說會取消 改線上舉行」'
    )
    expect(unsafeNoticeEl.querySelector('a')).toBeNull()
  })
})

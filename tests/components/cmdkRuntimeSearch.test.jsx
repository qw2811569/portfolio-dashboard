// @vitest-environment jsdom
import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppShellFrame from '../../src/components/AppShellFrame.jsx'
import { EventsPanel } from '../../src/components/events/EventsPanel.jsx'

vi.mock('../../src/components/Header.jsx', () => ({
  default: () => <div>header</div>,
}))

vi.mock('../../src/components/ErrorBoundary.jsx', () => ({
  ErrorBoundary: ({ children }) => <>{children}</>,
}))

vi.mock('../../src/components/common/index.js', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    ConfirmDialog: ({ open, title }) => (open ? <div>confirm:{title}</div> : null),
  }
})

vi.mock('../../src/contexts/PortfolioPanelsContext.jsx', () => ({
  PortfolioPanelsProvider: ({ children }) => <>{children}</>,
}))

vi.mock('../../src/components/AppPanels.jsx', () => ({
  default: ({ tab }) => <div>panel:{tab}</div>,
}))

function setViewportMobile(mobile) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (media) => ({
      matches: Boolean(mobile),
      media,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }),
  })
}

function renderShell({
  holdings = [],
  events = [],
  viewMode = 'retail',
  setTab = vi.fn(),
  onOpenDetail = vi.fn(),
  setExpandedStock = vi.fn(),
} = {}) {
  return render(
    <AppShellFrame
      ready
      loadingMessage="載入中..."
      loadingState={null}
      headerBoundaryCopy={{ title: 'header', description: 'desc' }}
      headerProps={{ setTab, openOverview: vi.fn() }}
      panelsData={{
        holdings: { holdings },
        holdingsTable: { holdings, viewMode },
        events: { eventSourceEvents: events },
      }}
      panelsActions={{ holdingsTable: { setExpandedStock, onOpenDetail } }}
      panelsProps={{
        viewMode: 'portfolio',
        overviewViewMode: 'overview',
        tab: 'dashboard',
        errorBoundaryCopy: {},
      }}
      confirmDialogProps={{ open: false }}
    />
  )
}

describe('S-1 · CmdK reads runtime panelsData and protects aggregate-only portfolios', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-24T04:00:00Z'))
    setViewportMobile(false)
    Object.defineProperty(window.HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: vi.fn(),
    })
    Object.defineProperty(window, 'requestAnimationFrame', {
      configurable: true,
      value: (callback) => window.setTimeout(callback, 0),
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  // A closed dialog retries focus up to 20 times on zero-delay timers here (no animation frames
  // in jsdom). Let the last one finish, or it fires after this file's document is gone.
  afterAll(async () => {
    for (let retry = 0; retry <= 20; retry += 1) await new Promise((done) => setTimeout(done, 5))
  })

  it('finds runtime holdings by code or name on desktop (1280) and opens detail drawer', () => {
    const onOpenDetail = vi.fn()
    renderShell({
      holdings: [
        { code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 },
        { code: '2317', name: '鴻海', qty: 2000, cost: 150, price: 180 },
      ],
      onOpenDetail,
    })

    fireEvent.click(screen.getByRole('button', { name: '開啟全局搜尋' }))
    fireEvent.change(screen.getByRole('combobox', { name: '搜尋內容' }), {
      target: { value: '台積電' },
    })
    const holdingGroup = screen.getByRole('group', { name: '持股結果' })
    fireEvent.click(within(holdingGroup).getByRole('option', { name: /2330 台積電/u }))

    expect(onOpenDetail).toHaveBeenCalledWith('2330')
  })

  it('opens holding detail from mobile (375) cmdk:open event', () => {
    setViewportMobile(true)
    const onOpenDetail = vi.fn()
    renderShell({
      holdings: [{ code: '2454', name: '聯發科', qty: 500, cost: 1000, price: 1200 }],
      onOpenDetail,
    })

    act(() => {
      window.dispatchEvent(new CustomEvent('cmdk:open'))
    })
    fireEvent.change(screen.getByRole('combobox', { name: '搜尋內容' }), {
      target: { value: '2454' },
    })
    fireEvent.click(screen.getByRole('option', { name: /2454 聯發科/u }))

    expect(onOpenDetail).toHaveBeenCalledWith('2454')
  })

  it('updates searchable holdings immediately after switching portfolios', () => {
    const setTab = vi.fn()
    const onOpenDetail = vi.fn()
    const { rerender } = renderShell({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }],
      setTab,
      onOpenDetail,
    })

    rerender(
      <AppShellFrame
        ready
        loadingMessage="載入中..."
        loadingState={null}
        headerBoundaryCopy={{ title: 'header', description: 'desc' }}
        headerProps={{ setTab, openOverview: vi.fn() }}
        panelsData={{
          holdings: {
            holdings: [{ code: '2317', name: '鴻海', qty: 1000, cost: 150, price: 180 }],
          },
          holdingsTable: {
            holdings: [{ code: '2317', name: '鴻海', qty: 1000, cost: 150, price: 180 }],
            viewMode: 'retail',
          },
          events: { eventSourceEvents: [] },
        }}
        panelsActions={{ holdingsTable: { setExpandedStock: vi.fn(), onOpenDetail } }}
        panelsProps={{
          viewMode: 'portfolio',
          overviewViewMode: 'overview',
          tab: 'dashboard',
          errorBoundaryCopy: {},
        }}
        confirmDialogProps={{ open: false }}
      />
    )

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '2330' } })
    expect(screen.queryByRole('group', { name: '持股結果' })).toBeNull()

    fireEvent.change(input, { target: { value: '2317' } })
    expect(
      within(screen.getByRole('group', { name: '持股結果' })).getByRole('option', {
        name: /2317 鴻海/u,
      })
    ).toBeInTheDocument()
  })

  it('never leaks holdings, stock-linked events, or holding counts in insider-compressed mode', () => {
    renderShell({
      viewMode: 'insider-compressed',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }],
      events: [
        {
          id: 'ev-1',
          date: '2026/12/28',
          title: '台積電法說會',
          stocks: ['台積電 2330'],
          recordType: 'event',
        },
        {
          id: 'ev-macro',
          date: '2026/12/29',
          title: '美國利率決議',
          stocks: [],
          recordType: 'event',
        },
      ],
    })

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const dialog = screen.getByRole('dialog', { name: '全局搜尋' })
    expect(dialog.textContent).not.toMatch(/2330|台積電|有\s*\d+\s*檔/)
    expect(screen.queryByRole('group', { name: '持股結果' })).toBeNull()
    expect(within(dialog).getByRole('option', { name: /美國利率決議/u })).toBeInTheDocument()

    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '2330' } })
    expect(dialog.textContent).not.toMatch(/2330|台積電|有\s*\d+\s*檔/)
    expect(screen.getByText('找不到符合結果，試試事件名稱或頁面名稱。')).toBeInTheDocument()
  })

  it('F1-fix-3: hides title-only stock-linked events in insider-compressed CmdK even when stocks is empty', () => {
    renderShell({
      viewMode: 'insider-compressed',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }],
      events: [
        {
          id: 'ev-title-only',
          date: '2026/12/28',
          title: '台積電法說會',
          stocks: [],
          recordType: 'event',
        },
        {
          id: 'ev-macro',
          date: '2026/12/29',
          title: '美國利率決議',
          stocks: [],
          recordType: 'event',
        },
      ],
    })

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const dialog = screen.getByRole('dialog', { name: '全局搜尋' })
    expect(dialog.textContent).not.toContain('台積電')
    expect(within(dialog).getByRole('option', { name: /美國利率決議/u })).toBeInTheDocument()

    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '台積電法說會' } })
    expect(dialog.textContent).not.toContain('台積電法說會')
    expect(screen.getByText('找不到符合結果，試試事件名稱或頁面名稱。')).toBeInTheDocument()
  })

  it.each([
    ['insider-compressed', false],
    ['retail', true],
  ])('event using the short name of a holding, %s: listed = %s', (viewMode, listed) => {
    renderShell({
      viewMode,
      holdings: [{ code: '9907', name: '示範材料-KY', qty: 1000, cost: 8, price: 10 }],
      events: [
        {
          id: 'ev-short',
          date: '2026/12/28',
          title: '示範材料下季展望',
          stocks: [],
          recordType: 'event',
        },
      ],
    })
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const dialog = screen.getByRole('dialog', { name: '全局搜尋' })
    expect(dialog.textContent.includes('示範材料下季展望')).toBe(listed)
  })

  it('F1-fix-3: hides code-only stock-linked events in insider-compressed CmdK even when title is generic', () => {
    renderShell({
      viewMode: 'insider-compressed',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }],
      events: [
        {
          id: 'ev-code-only',
          date: '2026/12/28',
          title: '供應鏈調整',
          stocks: ['2330'],
          recordType: 'event',
        },
        {
          id: 'ev-macro',
          date: '2026/12/29',
          title: '美國利率決議',
          stocks: [],
          recordType: 'event',
        },
      ],
    })

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const dialog = screen.getByRole('dialog', { name: '全局搜尋' })
    expect(dialog.textContent).not.toContain('供應鏈調整')
    expect(within(dialog).getByRole('option', { name: /美國利率決議/u })).toBeInTheDocument()

    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '供應鏈調整' } })
    expect(dialog.textContent).not.toContain('供應鏈調整')
    expect(screen.getByText('找不到符合結果，試試事件名稱或頁面名稱。')).toBeInTheDocument()
  })

  it('hands off event focus from dashboard into newly mounted EventsPanel, matches id strictly, and clears after one visit', () => {
    const events = [
      {
        id: 'ev-rev-a',
        date: '2027/01/12',
        title: '營收公布',
        type: '營收',
        status: 'pending',
        stocks: ['台積電 2330'],
        recordType: 'event',
      },
      {
        id: 'ev-rev-b',
        date: '2027/01/12',
        title: '營收公布',
        type: '營收',
        status: 'pending',
        stocks: ['鴻海 2317'],
        recordType: 'event',
      },
    ]
    let currentTab = 'dashboard'
    const setTab = vi.fn((next) => {
      currentTab = next
    })
    const { rerender } = renderShell({ events, setTab })

    // Start on dashboard where EventsPanel is NOT mounted yet.
    expect(screen.queryByTestId('events-panel')).toBeNull()
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: '搜尋內容' }), {
      target: { value: '營收公布' },
    })
    const eventOptions = screen.getAllByRole('option', { name: /營收公布/u })
    expect(eventOptions).toHaveLength(2)
    fireEvent.click(eventOptions[1])
    expect(setTab).toHaveBeenCalledWith('events')
    expect(currentTab).toBe('events')

    // Now mount EventsPanel after CmdK has already closed and fired cmdk:focus-event.
    const firstVisit = render(
      <EventsPanel
        filterType="全部"
        setFilterType={vi.fn()}
        filteredEvents={events}
        holdingCodes={['2330', '2317']}
      />
    )
    const focusedCards = document.querySelectorAll('[data-focused="true"]')
    expect(focusedCards).toHaveLength(1)
    expect(focusedCards[0].textContent).toContain('2317')
    expect(focusedCards[0].textContent).not.toContain('2330')
    const parentDetails = focusedCards[0].closest('details')
    if (parentDetails) expect(parentDetails.open).toBe(true)

    // Leave and manually revisit EventsPanel → focus must have been consumed already.
    firstVisit.unmount()
    render(
      <EventsPanel
        filterType="全部"
        setFilterType={vi.fn()}
        filteredEvents={events}
        holdingCodes={['2330', '2317']}
      />
    )
    expect(document.querySelectorAll('[data-focused="true"]')).toHaveLength(0)
    rerender(
      <AppShellFrame
        ready
        loadingMessage="載入中..."
        loadingState={null}
        headerBoundaryCopy={{ title: 'header', description: 'desc' }}
        headerProps={{ setTab, openOverview: vi.fn() }}
        panelsData={{
          holdings: { holdings: [] },
          holdingsTable: { holdings: [], viewMode: 'retail' },
          events: { eventSourceEvents: events },
        }}
        panelsActions={{ holdingsTable: { setExpandedStock: vi.fn(), onOpenDetail: vi.fn() } }}
        panelsProps={{
          viewMode: 'portfolio',
          overviewViewMode: 'overview',
          tab: 'dashboard',
          errorBoundaryCopy: {},
        }}
        confirmDialogProps={{ open: false }}
      />
    )
  })

  it('F1-fix-3 minor 2: resets active event filter to 全部 when CmdK target is hidden by filter', () => {
    const events = [
      {
        id: 'ev-rev-filtered',
        date: '2027/01/12',
        title: '營收公布',
        type: '營收',
        status: 'pending',
        stocks: ['鴻海 2317'],
        recordType: 'event',
      },
    ]
    const setFilterType = vi.fn()
    renderShell({ events })
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: '搜尋內容' }), {
      target: { value: '營收公布' },
    })
    fireEvent.click(screen.getByRole('option', { name: /營收公布/u }))

    render(
      <EventsPanel
        filterType="法說"
        setFilterType={setFilterType}
        filteredEvents={[]}
        eventSourceEvents={events}
        holdingCodes={['2317']}
      />
    )
    expect(setFilterType).toHaveBeenCalledWith('全部')
  })

  it('F1-fix-4: clears CmdK focus and allows switching back to 除權息 after auto-reset to 全部', () => {
    const events = [
      {
        id: 'ev-div',
        date: '2027/01/15',
        title: '台積電除息',
        type: 'ex-dividend',
        status: 'pending',
        stocks: ['台積電 2330'],
        recordType: 'event',
      },
      {
        id: 'ev-earn',
        date: '2027/01/12',
        title: '鴻海財報公布',
        type: 'earnings',
        status: 'pending',
        stocks: ['鴻海 2317'],
        recordType: 'event',
      },
    ]
    function StatefulEventsPanel() {
      const [filterType, setFilterType] = useState('ex-dividend')
      const filteredEvents =
        filterType === '全部' ? events : events.filter((event) => event.type === filterType)
      return (
        <EventsPanel
          filterType={filterType}
          setFilterType={setFilterType}
          filteredEvents={filteredEvents}
          eventSourceEvents={events}
          holdingCodes={['2330', '2317']}
        />
      )
    }

    renderShell({ events })
    const view = render(<StatefulEventsPanel />)
    const divBtn = within(view.container).getByTestId('events-filter-ex-dividend')
    const allBtn = within(view.container).getByTestId('events-filter-全部')
    expect(divBtn).toHaveAttribute('aria-pressed', 'true')
    expect(view.container.textContent).toContain('台積電除息')
    expect(view.container.textContent).not.toContain('鴻海財報公布')

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: '搜尋內容' }), {
      target: { value: '鴻海財報公布' },
    })
    fireEvent.click(screen.getByRole('option', { name: /鴻海財報公布/u }))

    expect(allBtn).toHaveAttribute('aria-pressed', 'true')
    expect(divBtn).toHaveAttribute('aria-pressed', 'false')
    expect(view.container.textContent).toContain('鴻海財報公布')
    expect(view.container.querySelectorAll('[data-focused="true"]')).toHaveLength(1)

    fireEvent.click(divBtn)
    expect(divBtn).toHaveAttribute('aria-pressed', 'true')
    expect(allBtn).toHaveAttribute('aria-pressed', 'false')
    expect(view.container.textContent).toContain('台積電除息')
    expect(view.container.textContent).not.toContain('鴻海財報公布')
    expect(view.container.querySelectorAll('[data-focused="true"]')).toHaveLength(0)
  })
})

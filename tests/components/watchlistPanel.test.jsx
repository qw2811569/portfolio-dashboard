// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetBodyLockForTests,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import { WatchlistEditor } from '../../src/components/watchlist/WatchlistEditor.jsx'
import { WatchlistPanel, WatchlistRow } from '../../src/components/watchlist/WatchlistPanel.jsx'
import { resolveTone } from '../../src/lib/toneResolver.js'

function toRgbTriplet(color) {
  const normalized = String(color || '')
    .trim()
    .toLowerCase()
  const match = normalized.match(/^#([0-9a-f]{6})$/)
  if (!match) return normalized
  return `${parseInt(match[1].slice(0, 2), 16)}, ${parseInt(match[1].slice(2, 4), 16)}, ${parseInt(match[1].slice(4, 6), 16)}`
}

function buildProps(overrides = {}) {
  return {
    watchlistFocus: null,
    watchlistRows: [],
    expandedStock: null,
    setExpandedStock: vi.fn(),
    onUpsertItem: vi.fn(),
    handleWatchlistDelete: vi.fn(),
    formatEventStockOutcomeLine: vi.fn(),
    operatingContext: null,
    ...overrides,
  }
}

// jsdom has no layout; keep this visibility premise local to focus-trap tests.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}])
})

describe('components/WatchlistPanel', () => {
  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    vi.restoreAllMocks()
  })

  it('shows the empty-state card when watchlistRows is empty', () => {
    render(<WatchlistPanel {...buildProps()} />)

    expect(screen.getByText('還沒有觀察股')).toBeInTheDocument()
    expect(screen.getByText('＋ 新增觀察股')).toBeInTheDocument()
  })

  it('closes the editor on Escape and keeps keyboard focus inside the dialog', () => {
    const onClose = vi.fn()
    const baseForm = {
      code: '',
      name: '',
      currentPrice: '',
      entryPrice: '',
      asOf: null,
      status: '',
      scKey: 'info',
      catalyst: '',
      note: '',
    }

    render(
      <OverlayProvider>
        <WatchlistEditor
          open
          editingItem={null}
          form={baseForm}
          setForm={vi.fn()}
          onClose={onClose}
          onSubmit={vi.fn()}
          onDelete={vi.fn()}
        />
      </OverlayProvider>
    )

    const closeButton = screen.getByText('關閉')
    const submitButton = screen.getByText('加入觀察')

    closeButton.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true, bubbles: true })
    expect(submitButton).toHaveFocus()

    fireEvent.keyDown(document, { key: 'Escape', bubbles: true })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('hides the empty-state card once watchlistRows has entries', () => {
    // watchlistRows is an envelope, not a flat stock — each row has { item, index,
    // relatedEvents, hits, misses, pendingCount, trackingCount, upside }
    const rows = [
      {
        item: { code: '2330', name: '台積電' },
        index: 0,
        relatedEvents: [],
        hits: 0,
        misses: 0,
        pendingCount: 0,
        trackingCount: 0,
        upside: 0,
      },
    ]
    render(<WatchlistPanel {...buildProps({ watchlistRows: rows })} />)

    expect(screen.queryByText('還沒有觀察股')).not.toBeInTheDocument()
  })

  it('searches and sorts watchlist rows without changing the row envelope', () => {
    const rows = [
      {
        item: {
          code: '2330',
          name: '台積電',
          currentPrice: 900,
          entryPrice: 990,
          catalyst: 'CoWoS 擴產',
          createdAt: '2026-04-20T00:00:00.000Z',
        },
        index: 0,
        relatedEvents: [],
        hits: 0,
        misses: 0,
        pendingCount: 0,
        trackingCount: 0,
        upside: 10,
      },
      {
        item: {
          code: '2454',
          name: '聯發科',
          currentPrice: 1000,
          entryPrice: 1400,
          catalyst: '手機復甦',
          createdAt: '2026-04-23T00:00:00.000Z',
        },
        index: 1,
        relatedEvents: [],
        hits: 0,
        misses: 0,
        pendingCount: 0,
        trackingCount: 0,
        upside: 40,
      },
    ]

    render(<WatchlistPanel {...buildProps({ watchlistRows: rows })} />)

    const panel = screen.getByTestId('watchlist-panel')
    expect(within(panel).getByText('台積電')).toBeInTheDocument()
    expect(within(panel).getByText('聯發科')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('watchlist-search'), { target: { value: 'CoWoS' } })
    expect(within(panel).getByText('台積電')).toBeInTheDocument()
    expect(within(panel).queryByText('聯發科')).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('watchlist-search'), { target: { value: '' } })
    fireEvent.change(screen.getByTestId('watchlist-sort'), { target: { value: 'added-time' } })
    const rowTitles = within(panel)
      .getAllByText(/台積電|聯發科/u)
      .map((node) => node.textContent)
    expect(rowTitles[0]).toContain('聯發科')
  })

  it('renders the watchlist focus card when watchlistFocus is provided', () => {
    // WatchlistFocus reads focus.item.{name,code,status} and focus.summary
    const focus = {
      item: { code: '2330', name: '台積電', status: '追蹤中' },
      summary: '追蹤先進封裝材料龍頭',
      trackingCount: 1,
      pendingCount: 0,
      relatedEvents: [],
      upside: null,
    }
    const { container } = render(<WatchlistPanel {...buildProps({ watchlistFocus: focus })} />)

    expect(container.textContent).toContain('追蹤先進封裝材料龍頭')
  })

  // B-NEW-002 (full-sweep 2026-05-25): the toggle area needs the full
  // role / tabindex / keyboard contract so screen readers + keyboard
  // users can interact with the row. Pre-B-NEW-002 it was a bare
  // <div onClick> with no role/tabindex/onKeyDown.
  it('B-NEW-002: WatchlistRow toggle has role/tabIndex/aria-expanded + keyboard contract', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(
      <WatchlistRow
        item={{
          code: '4588',
          name: '玖鼎電力',
          currentPrice: 69.1,
          entryPrice: 154,
          status: '持有中',
          catalyst: '台電電表訂單',
        }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={onToggle}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    const toggle = screen.getByTestId('watchlist-row-toggle')
    expect(toggle.getAttribute('role')).toBe('button')
    expect(toggle.getAttribute('tabindex')).toBe('0')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-label')).toContain('玖鼎電力')
    expect(toggle.getAttribute('aria-label')).toContain('4588')

    // Click activation still works.
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)

    // Keyboard activation: Enter
    toggle.focus()
    expect(document.activeElement).toBe(toggle)
    await user.keyboard('{Enter}')
    expect(onToggle).toHaveBeenCalledTimes(2)

    // Keyboard activation: Space
    toggle.focus()
    await user.keyboard(' ')
    expect(onToggle).toHaveBeenCalledTimes(3)
  })

  it('shows the watchlist as-of fallback marker only when the row item is flagged fallback', () => {
    const baseProps = {
      index: 0,
      relatedEvents: [],
      hits: 0,
      misses: 0,
      pendingCount: 0,
      trackingCount: 0,
      upside: 122.9,
      expanded: false,
      onToggle: vi.fn(),
      onEdit: vi.fn(),
      onDelete: vi.fn(),
    }
    const { rerender } = render(
      <WatchlistRow
        {...baseProps}
        item={{
          code: '2330',
          name: '台積電',
          currentPrice: 1010,
          entryPrice: 1100,
          asOf: '2026-06-12',
          asOfIsFallback: true,
          priceSource: 'market',
        }}
      />
    )
    expect(screen.getByText('收盤價 · 截至 6/12 · 停在前一交易日')).toBeInTheDocument()

    rerender(
      <WatchlistRow
        {...baseProps}
        item={{
          code: '2330',
          name: '台積電',
          currentPrice: 1010,
          entryPrice: 1100,
          asOf: '2026-06-12',
          asOfIsFallback: false,
          priceSource: 'market',
        }}
      />
    )
    expect(screen.getByText('收盤價 · 截至 6/12')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('停在前一交易日')
  })

  it('F-#92: a no-quote row shows manual/stale + asOf and never calls the value 現價', () => {
    render(
      <WatchlistRow
        item={{
          code: '2454',
          name: '聯發科',
          currentPrice: 1200,
          entryPrice: 1150,
          asOf: '2026-07-18',
          priceSource: 'manual',
        }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )

    expect(screen.getByText('手動參考價')).toBeInTheDocument()
    expect(screen.getByText('手動紀錄 · 截至 7/18')).toBeInTheDocument()
    expect(screen.getByText('偏舊')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('現價')
  })

  it('shows soft unavailable even when a watchlist row has no LKG date or price', () => {
    render(
      <WatchlistRow
        item={{
          code: '2330',
          name: '台積電',
          currentPrice: 0,
          entryPrice: 1100,
          asOf: null,
          priceSource: 'missing',
        }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        asOfUpdateAvailability="temporarily-unavailable"
      />
    )
    expect(document.querySelector('.as-of-label')).toHaveTextContent('報價未取得 · 暫時無法更新')
    expect(document.body.textContent || '').not.toContain('參考價')
  })

  // B-NEW-002 R2 (Codex R1 finding 2 · 2026-05-25): keyDown events
  // from nested edit/delete buttons must NOT bubble to the parent
  // role="button" wrapper. The fix uses
  // `event.currentTarget !== event.target` to bail when the keydown
  // originated from a descendant. Pre-R2 the same Enter on `編輯`
  // would (a) fire onEdit AND (b) toggle the row, and Space on
  // `編輯` would have its native activation preventDefault'd.
  it('B-NEW-002 R2: keyboard on nested edit/delete does not bubble to row toggle', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(
      <WatchlistRow
        item={{ code: '4588', name: '玖鼎電力', currentPrice: 69.1, entryPrice: 154 }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={onToggle}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    )
    const editBtn = screen.getByText('編輯')
    const deleteBtn = screen.getByText('刪除')

    // Focus the edit button and press Enter — onEdit fires, onToggle
    // does NOT fire (parent guard rejects bubbled keydown).
    editBtn.focus()
    expect(document.activeElement).toBe(editBtn)
    await user.keyboard('{Enter}')
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()

    // Same contract for delete + Space.
    deleteBtn.focus()
    await user.keyboard(' ')
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
  })

  // B-NEW-002 R2: mouse click on nested edit/delete also must NOT
  // bubble to the row toggle (this is the existing `stopPropagation`
  // contract — locking it with a regression test).
  it('B-NEW-002 R2: mouse click on nested edit/delete does not bubble to row toggle', () => {
    const onToggle = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    render(
      <WatchlistRow
        item={{ code: '4588', name: '玖鼎電力', currentPrice: 69.1, entryPrice: 154 }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={onToggle}
        onEdit={onEdit}
        onDelete={onDelete}
      />
    )
    fireEvent.click(screen.getByText('編輯'))
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('刪除'))
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('B-NEW-002: aria-expanded flips to true when expanded prop is true', () => {
    render(
      <WatchlistRow
        item={{ code: '4588', name: '玖鼎電力', currentPrice: 69.1, entryPrice: 154 }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={true}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(screen.getByTestId('watchlist-row-toggle').getAttribute('aria-expanded')).toBe('true')
  })

  it('uses the shared tone resolver for legacy scKey values', () => {
    const { container } = render(
      <WatchlistRow
        item={{
          code: '4588',
          name: '玖鼎電力',
          currentPrice: 69.1,
          entryPrice: 154,
          status: '持有中',
          catalyst: '台電電表訂單',
          scKey: 'olive',
          note: '測試',
        }}
        index={0}
        relatedEvents={[]}
        hits={0}
        misses={0}
        pendingCount={0}
        trackingCount={0}
        expanded={false}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )

    const progressBarFill = Array.from(container.querySelectorAll('div')).find((node) =>
      node.style.background.includes(toRgbTriplet(resolveTone('olive')))
    )

    expect(progressBarFill?.style.background).toContain(toRgbTriplet(resolveTone('olive')))
  })

  it('F3: renders meeting reschedule notice with safe link on expanded watchlist related events', () => {
    const { rerender } = render(
      <WatchlistRow
        item={{ code: '2330', name: '台積電', currentPrice: 950, entryPrice: 900 }}
        index={0}
        relatedEvents={[
          {
            id: 'evt-1',
            title: '台積電法說會',
            date: '2026/12/30',
            pred: 'neutral',
            meetingChangeNotice: {
              newsDate: '2026-12-23',
              newsAt: '2026-12-23 15:00:00',
              title: '法說會傳出延後一週舉辦',
              link: 'https://example.com/reschedule',
            },
          },
        ]}
        hits={0}
        misses={0}
        pendingCount={1}
        trackingCount={0}
        expanded={true}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )

    const notice = screen.getByTestId('watchlist-event-change-notice')
    expect(notice).toHaveTextContent(
      '12/23 有新聞提到這場可能改期或取消：「法說會傳出延後一週舉辦」'
    )
    expect(within(notice).getByRole('link', { name: '法說會傳出延後一週舉辦' })).toHaveAttribute(
      'href',
      'https://example.com/reschedule'
    )

    rerender(
      <WatchlistRow
        item={{ code: '2330', name: '台積電', currentPrice: 950, entryPrice: 900 }}
        index={0}
        relatedEvents={[
          {
            id: 'evt-2',
            title: '一般會議',
            date: '2026/12/30',
            pred: 'neutral',
          },
        ]}
        hits={0}
        misses={0}
        pendingCount={1}
        trackingCount={0}
        expanded={true}
        onToggle={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(screen.queryByTestId('watchlist-event-change-notice')).not.toBeInTheDocument()
  })
})

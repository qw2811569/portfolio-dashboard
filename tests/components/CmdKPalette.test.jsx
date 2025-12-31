import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AppShellFrame from '../../src/components/AppShellFrame.jsx'
import { useEventStore } from '../../src/stores/eventStore.js'
import { useHoldingsStore } from '../../src/stores/holdingsStore.js'

vi.mock('../../src/components/Header.jsx', () => ({
  default: () => <div>header</div>,
}))

vi.mock('../../src/components/ErrorBoundary.jsx', () => ({
  ErrorBoundary: ({ children }) => <>{children}</>,
}))

vi.mock('../../src/components/common/index.js', () => ({
  ConfirmDialog: ({ open, title }) => (open ? <div>confirm:{title}</div> : null),
}))

vi.mock('../../src/contexts/PortfolioPanelsContext.jsx', () => ({
  PortfolioPanelsProvider: ({ children }) => <>{children}</>,
}))

vi.mock('../../src/components/AppPanels.jsx', () => ({
  default: ({ tab }) => (
    <div>
      <div>panel:{tab}</div>
      <button type="button">2330 台積電</button>
      <button type="button">台燿 Q4財報法說會</button>
      <div data-testid="concentration-dashboard">concentration</div>
    </div>
  ),
}))

function renderShell({
  setTab = vi.fn(),
  openOverview = vi.fn(),
  setExpandedStock = vi.fn(),
} = {}) {
  const view = render(
    <AppShellFrame
      ready
      loadingMessage="載入中..."
      loadingState={null}
      headerBoundaryCopy={{ title: 'header', description: 'desc' }}
      headerProps={{ setTab, openOverview }}
      panelsData={{}}
      panelsActions={{ holdingsTable: { setExpandedStock } }}
      panelsProps={{
        viewMode: 'portfolio',
        overviewViewMode: 'overview',
        tab: 'holdings',
        errorBoundaryCopy: {},
      }}
      confirmDialogProps={{ open: false }}
    />
  )

  return { ...view, setTab, openOverview, setExpandedStock }
}

describe('components/CmdKPalette integration', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-16T08:00:00Z'))
    window.history.replaceState({}, '', '/holdings')

    useHoldingsStore.setState({
      holdings: [
        { code: '2330', name: '台積電' },
        { code: '2317', name: '鴻海' },
      ],
    })

    useEventStore.setState({
      newsEvents: [
        {
          id: 1,
          date: '2026/04/10',
          title: '台燿 Q4財報法說會',
          detail: '法說焦點',
          stocks: ['台燿 6274'],
        },
        {
          id: 2,
          date: '2026/02/01',
          title: '過期事件',
          detail: '不該出現在最近 30 天',
          stocks: ['台積電 2330'],
        },
      ],
    })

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

  it('toggles palette with Cmd+K and Ctrl+K', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    expect(screen.getByRole('dialog', { name: '全局搜尋' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(screen.queryByRole('dialog', { name: '全局搜尋' })).not.toBeInTheDocument()
  })

  it('shows all four result sources when query is empty', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })

    expect(screen.getByLabelText('持股結果')).toBeInTheDocument()
    expect(screen.getByLabelText('頁面結果')).toBeInTheDocument()
    expect(screen.getByLabelText('事件結果')).toBeInTheDocument()
    expect(screen.getByLabelText('指令結果')).toBeInTheDocument()
  })

  it('wires the focused search input to one selected listbox option', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    const listbox = screen.getByRole('listbox', { name: '搜尋結果' })
    const options = screen.getAllByRole('option')
    const selected = options.filter((option) => option.getAttribute('aria-selected') === 'true')

    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-controls', listbox.id)
    expect(input).toHaveAttribute('aria-activedescendant', selected[0].id)
    expect(selected).toHaveLength(1)
    expect(
      options.filter((option) => option.getAttribute('aria-selected') === 'false')
    ).toHaveLength(options.length - 1)
    expect(input).toHaveFocus()
  })

  it('shows empty state when no result matches', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: 'zzz-no-match' } })

    expect(
      screen.getByText('找不到符合結果，試試股票代碼、事件名稱或頁面名稱。')
    ).toBeInTheDocument()
  })

  it('moves active selection with arrow keys', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '打開' } })

    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(options[1]).toHaveAttribute('aria-selected', 'false')
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id)

    fireEvent.keyDown(input, { key: 'ArrowDown' })

    expect(options[0]).toHaveAttribute('aria-selected', 'false')
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id)
    expect(input).toHaveFocus()
  })

  it('keeps pointer selection inside the body portal and routes the chosen option', () => {
    const { container, setTab } = renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    fireEvent.change(input, { target: { value: '籌碼' } })
    const option = within(screen.getByRole('group', { name: '頁面結果' })).getByRole('option', {
      name: /籌碼.*切換到籌碼/u,
    })
    const overlay = option.closest('[data-overlay-kind="blocking"]')

    expect(overlay).not.toBeNull()
    expect(container.contains(overlay)).toBe(false)
    expect(overlay?.style.pointerEvents).not.toBe('none')

    fireEvent.click(option)

    expect(setTab).toHaveBeenCalledWith('research')
    expect(screen.queryByRole('dialog', { name: '全局搜尋' })).not.toBeInTheDocument()
  })

  it('executes tab navigation on Enter', () => {
    const { setTab } = renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: '籌碼' } })
    fireEvent.keyDown(screen.getByLabelText('搜尋內容'), { key: 'Enter' })

    expect(setTab).toHaveBeenCalledWith('research')
    expect(screen.queryByRole('dialog', { name: '全局搜尋' })).not.toBeInTheDocument()
  })

  it('sends an event result to 事件追蹤, not to 情報', () => {
    // 事件追蹤 owns its own tab since D5. Routing an event result to 情報 would
    // rebuild the very「導覽亮錯頁」the tab split removed, from a second entry
    // point — and the previous test set never checked the destination, so that
    // mutation passed 523 tests (Codex UI review).
    const { setTab } = renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: '台燿' } })
    const option = within(screen.getByRole('group', { name: '事件結果' })).getByRole('option', {
      name: /台燿 Q4財報法說會/u,
    })
    fireEvent.click(option)

    expect(setTab).toHaveBeenCalledWith('events')
    expect(setTab).not.toHaveBeenCalledWith('news')
  })

  it.each([
    ['打開事件追蹤', 'events'],
    ['打開觀察股', 'watchlist'],
  ])('routes the %s command to its own panel', (query, destination) => {
    const { setTab } = renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: query } })
    fireEvent.keyDown(screen.getByLabelText('搜尋內容'), { key: 'Enter' })

    expect(setTab).toHaveBeenCalledWith(destination)
  })

  it('labels the legacy research command as opening the 籌碼 page', () => {
    const { setTab } = renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: '打開籌碼頁' } })
    const option = within(screen.getByRole('group', { name: '指令結果' })).getByRole('option', {
      name: /打開籌碼頁.*切到籌碼/u,
    })

    expect(option).not.toHaveTextContent('深度研究')
    expect(option).not.toHaveTextContent('打開研究頁')
    fireEvent.click(option)

    expect(setTab).toHaveBeenCalledWith('research')
  })

  it('closes palette on Escape', () => {
    renderShell()

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    expect(input).toHaveFocus()
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: '全局搜尋' })).not.toBeInTheDocument()
    vi.runAllTimers()
    expect(screen.getByRole('button', { name: '開啟全局搜尋' })).toHaveFocus()
  })

  it('enters a holding result and scrolls to the row', () => {
    const { setTab, setExpandedStock } = renderShell()
    const scrollIntoView = window.HTMLElement.prototype.scrollIntoView

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: '2330' } })
    fireEvent.keyDown(screen.getByLabelText('搜尋內容'), { key: 'Enter' })

    expect(setTab).toHaveBeenCalledWith('holdings')
    expect(setExpandedStock).toHaveBeenCalledWith('2330')

    vi.runAllTimers()
    expect(scrollIntoView).toHaveBeenCalled()
  })

  it('runs command stubs and overview navigation on Enter', () => {
    const { openOverview } = renderShell()
    const commandSpy = vi.fn()
    window.addEventListener('cmdk:command', commandSpy)

    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    fireEvent.change(screen.getByLabelText('搜尋內容'), { target: { value: '顯示集中度' } })
    fireEvent.keyDown(screen.getByLabelText('搜尋內容'), { key: 'Enter' })

    expect(openOverview).toHaveBeenCalled()
    expect(commandSpy).toHaveBeenCalledTimes(1)
  })
})

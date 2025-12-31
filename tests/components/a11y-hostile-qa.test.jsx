import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import CmdKPalette from '../../src/components/common/CmdKPalette.jsx'
import { UpstreamHealthBanner } from '../../src/components/common/UpstreamHealthBanner.jsx'

// Hostile QA — PR #871 a11y batch, Round 3.
// Keep all eight adversarial cases as positive regression locks: each assertion
// must fail if the corresponding broken mechanism is restored.

const RESULTS = [
  { id: 'r1', title: '台積電', subtitle: '2330', source: '持股' },
  { id: 'r2', title: '聯發科', subtitle: '2454', source: '持股' },
  { id: 'r3', title: '深度研究', subtitle: '頁面', source: '指令' },
]

const SERVICE_BANNER = {
  kind: 'service',
  headline: '資料源暫時卡住',
  body: '系統先沿用前一版數字。',
  action: 'retry',
  actionLabel: '重新檢查',
}

function paletteProps(overrides = {}) {
  return {
    open: true,
    query: 'test',
    results: RESULTS,
    activeIndex: 0,
    onQueryChange: vi.fn(),
    onKeyDown: vi.fn(),
    onHoverItem: vi.fn(),
    onSelectItem: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
}

describe('Hostile QA · CmdKPalette fixed combobox contract', () => {
  it('clamps either edge of an out-of-range activeIndex to an existing selected option', () => {
    const { rerender } = render(<CmdKPalette {...paletteProps({ activeIndex: 99 })} />)

    let input = screen.getByRole('combobox', { name: '搜尋內容' })
    let activeDescendantId = input.getAttribute('aria-activedescendant')
    let activeOption = document.getElementById(activeDescendantId)
    let options = screen.getAllByRole('option')

    expect(activeDescendantId).toBe(options.at(-1).id)
    expect(activeOption).toBe(options.at(-1))
    expect(activeOption).toHaveAttribute('role', 'option')
    expect(activeOption).toHaveAttribute('aria-selected', 'true')
    expect(
      options.filter((option) => option.getAttribute('aria-selected') === 'true')
    ).toHaveLength(1)

    rerender(<CmdKPalette {...paletteProps({ activeIndex: -99 })} />)
    input = screen.getByRole('combobox', { name: '搜尋內容' })
    activeDescendantId = input.getAttribute('aria-activedescendant')
    activeOption = document.getElementById(activeDescendantId)
    options = screen.getAllByRole('option')

    expect(activeDescendantId).toBe(options[0].id)
    expect(activeOption).toBe(options[0])
    expect(activeOption).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps the empty message outside listbox and every populated child ARIA-valid', () => {
    const { rerender } = render(
      <CmdKPalette {...paletteProps({ query: 'zzzzz', results: [], activeIndex: 0 })} />
    )

    const emptyListbox = screen.getByRole('listbox', { name: '搜尋結果' })
    const emptyMessage = screen.getByText('找不到符合結果，試試股票代碼、事件名稱或頁面名稱。')

    expect(emptyListbox.children).toHaveLength(0)
    expect(emptyListbox).not.toContainElement(emptyMessage)

    rerender(<CmdKPalette {...paletteProps()} />)

    const populatedListbox = screen.getByRole('listbox', { name: '搜尋結果' })
    const children = Array.from(populatedListbox.children)
    const validChildRoles = new Set(['option', 'group'])

    expect(children.length).toBeGreaterThan(0)
    expect(children.every((child) => validChildRoles.has(child.getAttribute('role')))).toBe(true)
    expect(screen.getAllByRole('option')).toHaveLength(RESULTS.length)
    expect(
      screen.queryByText('找不到符合結果，試試股票代碼、事件名稱或頁面名稱。')
    ).not.toBeInTheDocument()
  })

  it('scopes listbox and option reference IDs to each mounted instance', () => {
    render(<CmdKPalette {...paletteProps({ query: 'a', activeIndex: 0 })} />)
    render(<CmdKPalette {...paletteProps({ query: 'b', activeIndex: 1 })} />)

    const dialogs = screen.getAllByRole('dialog', { name: '全局搜尋' })
    const inputs = screen.getAllByRole('combobox', { name: '搜尋內容' })
    const listboxes = screen.getAllByRole('listbox', { name: '搜尋結果' })

    expect(dialogs).toHaveLength(2)
    expect(new Set(listboxes.map((listbox) => listbox.id)).size).toBe(2)
    expect(new Set(inputs.map((input) => input.getAttribute('aria-controls'))).size).toBe(2)
    expect(new Set(inputs.map((input) => input.getAttribute('aria-activedescendant'))).size).toBe(2)

    for (const input of inputs) {
      const dialog = input.closest('[role="dialog"]')
      const controlledListbox = document.getElementById(input.getAttribute('aria-controls'))
      const activeOption = document.getElementById(input.getAttribute('aria-activedescendant'))

      expect(dialog).toContainElement(controlledListbox)
      expect(dialog).toContainElement(activeOption)
      expect(activeOption).toHaveAttribute('aria-selected', 'true')
      expect(document.querySelectorAll(`[id="${controlledListbox.id}"]`)).toHaveLength(1)
      expect(document.querySelectorAll(`[id="${activeOption.id}"]`)).toHaveLength(1)
    }
  })

  it('keeps an empty but visible listbox expanded and describes its external empty state', () => {
    render(<CmdKPalette {...paletteProps({ query: 'zzzzz', results: [], activeIndex: 0 })} />)

    const input = screen.getByRole('combobox', { name: '搜尋內容' })
    const listbox = screen.getByRole('listbox', { name: '搜尋結果' })
    const emptyMessage = document.getElementById(input.getAttribute('aria-describedby'))

    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(input).toHaveAttribute('aria-controls', listbox.id)
    expect(listbox).toBeInTheDocument()
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(emptyMessage).toHaveTextContent('找不到符合結果')
    expect(listbox).not.toContainElement(emptyMessage)
  })
})

describe('Hostile QA · UpstreamHealthBanner fixed live-region lifecycle', () => {
  it('mounts both fixed-role regions empty, then publishes only polite content later', async () => {
    render(<UpstreamHealthBanner banner={SERVICE_BANNER} onRetryAll={vi.fn()} />)

    const politeRegion = screen.getByRole('status')
    const assertiveRegion = screen.getByRole('alert')
    const mutationBatches = []
    const observer = new MutationObserver((records) => mutationBatches.push(records))
    observer.observe(politeRegion, { childList: true, characterData: true, subtree: true })

    expect(politeRegion).toBeEmptyDOMElement()
    expect(assertiveRegion).toBeEmptyDOMElement()
    expect(screen.getByTestId('upstream-health-banner')).toHaveTextContent('資料源暫時卡住')

    await waitFor(() => expect(politeRegion).toHaveTextContent('資料源暫時卡住'))
    await waitFor(() => expect(mutationBatches.length).toBeGreaterThan(0))

    expect(politeRegion).toHaveTextContent('系統先沿用前一版數字。')
    expect(politeRegion).not.toHaveTextContent('重新檢查')
    expect(assertiveRegion).toBeEmptyDOMElement()
    observer.disconnect()
  })

  it('preserves both emptyable fixed-role regions across null→banner→null→same-banner', async () => {
    const { rerender } = render(<UpstreamHealthBanner banner={null} onRetryAll={vi.fn()} />)
    const permanentPoliteRegion = screen.getByRole('status')
    const permanentAssertiveRegion = screen.getByRole('alert')

    expect(permanentPoliteRegion).toBeEmptyDOMElement()
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()
    expect(screen.queryByTestId('upstream-health-banner')).not.toBeInTheDocument()

    rerender(<UpstreamHealthBanner banner={SERVICE_BANNER} onRetryAll={vi.fn()} />)
    expect(screen.getByRole('status')).toBe(permanentPoliteRegion)
    expect(screen.getByRole('alert')).toBe(permanentAssertiveRegion)
    expect(permanentPoliteRegion).toBeEmptyDOMElement()
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()
    await waitFor(() => expect(permanentPoliteRegion).toHaveTextContent('資料源暫時卡住'))
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()

    rerender(<UpstreamHealthBanner banner={null} onRetryAll={vi.fn()} />)
    expect(screen.getByRole('status')).toBe(permanentPoliteRegion)
    expect(screen.getByRole('alert')).toBe(permanentAssertiveRegion)
    expect(permanentPoliteRegion).toBeEmptyDOMElement()
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()

    rerender(<UpstreamHealthBanner banner={SERVICE_BANNER} onRetryAll={vi.fn()} />)
    expect(screen.getByRole('status')).toBe(permanentPoliteRegion)
    expect(screen.getByRole('alert')).toBe(permanentAssertiveRegion)
    expect(permanentPoliteRegion).toBeEmptyDOMElement()
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()
    await waitFor(() => expect(permanentPoliteRegion).toHaveTextContent('資料源暫時卡住'))
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()
  })

  it('clears stale polite text before publishing on a separate permanent alert', async () => {
    const { rerender } = render(
      <UpstreamHealthBanner banner={SERVICE_BANNER} onRetryAll={vi.fn()} />
    )
    const permanentPoliteRegion = screen.getByRole('status')
    const permanentAssertiveRegion = screen.getByRole('alert')

    await waitFor(() => expect(permanentPoliteRegion).toHaveTextContent('資料源暫時卡住'))
    expect(permanentAssertiveRegion).toBeEmptyDOMElement()

    rerender(
      <UpstreamHealthBanner
        banner={{
          kind: 'auth',
          headline: '登入已失效',
          body: '需要重新登入。',
          action: 'login',
          actionLabel: '前往登入',
        }}
        enableLogin
        loginHref="/login"
      />
    )

    const alert = screen.getByRole('alert')
    expect(screen.getByRole('status')).toBe(permanentPoliteRegion)
    expect(alert).toBe(permanentAssertiveRegion)
    expect(alert).not.toBe(permanentPoliteRegion)
    expect(permanentPoliteRegion).toBeEmptyDOMElement()
    expect(alert).toBeEmptyDOMElement()

    await waitFor(() => expect(alert).toHaveTextContent('登入已失效'))
    expect(alert).toHaveTextContent('需要重新登入。')
    expect(alert).not.toHaveTextContent('資料源暫時卡住')
    expect(alert).not.toHaveTextContent('前往登入')
    expect(permanentPoliteRegion).toBeEmptyDOMElement()
  })
})

describe('Hostile QA · Header live regions', () => {
  it('renders the saved announcement as one direct text string without wrapper spans', async () => {
    const { default: Header } = await import('../../src/components/Header.jsx')

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })

    const baseProps = {
      cloudSync: true,
      saved: '已儲存',
      refreshPrices: vi.fn(),
      refreshing: false,
      copyWeeklyReport: vi.fn(),
      downloadWeeklyReportMarkdown: vi.fn(),
      downloadWeeklyReportPdf: vi.fn(),
      exportLocalBackup: vi.fn(),
      importLocalBackup: vi.fn(),
      priceSyncStatusTone: '#7fd4ff',
      priceSyncStatusLabel: '同步完成',
      activePriceSyncAt: null,
      lastUpdate: null,
      activePortfolioId: 'p1',
      switchPortfolio: vi.fn(),
      ready: true,
      portfolioSwitching: false,
      portfolioSummaries: [{ id: 'p1', name: '測試' }],
      createPortfolio: vi.fn(),
      viewMode: 'portfolio',
      exitOverview: vi.fn(),
      openOverview: vi.fn(),
      showPortfolioManager: false,
      setShowPortfolioManager: vi.fn(),
      renamePortfolio: vi.fn(),
      deletePortfolio: vi.fn(),
      OWNER_PORTFOLIO_ID: 'owner',
      overviewTotalValue: 0,
      portfolioNotes: {},
      setPortfolioNotes: vi.fn(),
      PORTFOLIO_VIEW_MODE: 'portfolio',
      OVERVIEW_VIEW_MODE: 'overview',
      urgentCount: 0,
      todayAlertSummary: null,
      TABS: [
        { k: 'dashboard', label: '首頁' },
        { k: 'holdings', label: '持倉' },
      ],
      tab: 'holdings',
      setTab: vi.fn(),
      workflowCue: null,
      portfolioEditor: null,
      portfolioDeleteDialog: null,
    }

    render(<Header {...baseProps} />)

    const savedStatus = screen.getByTestId('header-saved-status')
    expect(savedStatus).toHaveTextContent('已儲存')
    expect(savedStatus.children).toHaveLength(0)
    expect(savedStatus.childNodes).toHaveLength(1)
    expect(savedStatus.firstChild?.nodeType).toBe(Node.TEXT_NODE)
  })
})

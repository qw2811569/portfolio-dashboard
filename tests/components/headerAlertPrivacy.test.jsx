// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Header from '../../src/components/Header.jsx'
import { buildPortfolioTabs } from '../../src/lib/navigationTabs.js'

function buildProps(overrides = {}) {
  return {
    cloudSync: true,
    saved: '',
    refreshPrices: vi.fn(),
    refreshing: false,
    copyWeeklyReport: vi.fn(),
    downloadWeeklyReportMarkdown: vi.fn(),
    downloadWeeklyReportPdf: vi.fn(),
    exportLocalBackup: vi.fn(),
    backupFileInputRef: { current: null },
    importLocalBackup: vi.fn(),
    priceSyncStatusTone: '#7fd4ff',
    priceSyncStatusLabel: '同步完成',
    activePriceSyncAt: null,
    lastUpdate: null,
    pc: (value) => (value >= 0 ? '#0f0' : '#f00'),
    displayedTotalPnl: 12,
    displayedRetPct: 1.5,
    activePortfolioId: 'me',
    switchPortfolio: vi.fn(),
    ready: true,
    portfolioSwitching: false,
    portfolioSummaries: [],
    createPortfolio: vi.fn(),
    viewMode: 'portfolio',
    exitOverview: vi.fn(),
    openOverview: vi.fn(),
    showPortfolioManager: false,
    setShowPortfolioManager: vi.fn(),
    renamePortfolio: vi.fn(),
    deletePortfolio: vi.fn(),
    OWNER_PORTFOLIO_ID: 'me',
    overviewTotalValue: 100,
    portfolioNotes: {},
    setPortfolioNotes: vi.fn(),
    PORTFOLIO_VIEW_MODE: 'portfolio',
    OVERVIEW_VIEW_MODE: 'overview',
    urgentCount: 0,
    todayAlertSummary: '',
    TABS: buildPortfolioTabs(),
    tab: 'dashboard',
    setTab: vi.fn(),
    workflowCue: null,
    portfolioEditor: null,
    portfolioDeleteDialog: null,
    ...overrides,
  }
}

describe('Header alert summary privacy in insider-compressed mode', () => {
  afterEach(() => {
    cleanup()
  })

  it('hides todayAlertSummary when viewMode is insider-compressed and workflowCue is null', () => {
    render(
      <Header
        {...buildProps({
          viewMode: 'insider-compressed',
          workflowCue: null,
          urgentCount: 1,
          todayAlertSummary: '12/24 寫的：台積電 跌破月線',
        })}
      />
    )
    expect(screen.getByText('1 項提醒')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('台積電')
    expect(document.body.textContent).not.toContain('跌破月線')
  })

  it('hides todayAlertSummary for insider portfolio 9990 even when workflowCue is null', () => {
    render(
      <Header
        {...buildProps({
          viewMode: 'portfolio',
          activePortfolioId: '9990',
          portfolioSummaries: [{ id: '9990', name: '示範乙', type: 'insider' }],
          workflowCue: null,
          urgentCount: 2,
          todayAlertSummary: '12/24 寫的：台積電 跌破月線',
        })}
      />
    )
    expect(screen.getByText('2 項提醒')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('台積電')
    expect(document.body.textContent).not.toContain('跌破月線')
  })

  it('still shows todayAlertSummary for retail portfolio', () => {
    render(
      <Header
        {...buildProps({
          activePortfolioId: 'me',
          viewMode: 'portfolio',
          workflowCue: null,
          urgentCount: 1,
          todayAlertSummary: '12/24 寫的：台積電 跌破月線',
        })}
      />
    )
    expect(screen.getByText('12/24 寫的：台積電 跌破月線')).toBeInTheDocument()
  })
})

// @vitest-environment jsdom

import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AppPanels from '../../src/components/AppPanels.jsx'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { APP_ERROR_BOUNDARY_COPY } from '../../src/lib/appMessages.js'

vi.mock('../../src/components/holdings/HoldingsPanelChunk.jsx', () => ({
  default: function CrashingHoldingsPanel() {
    throw new Error('holdings panel crash fixture')
  },
}))

vi.mock('../../src/components/log/index.js', () => ({
  LogPanel: function HealthyLogPanel() {
    return <div data-testid="healthy-log-panel">交易紀錄正常</div>
  },
}))

function PanelSwitchHarness() {
  const [tab, setTab] = useState('holdings')

  return (
    <>
      <button type="button" onClick={() => setTab('log')}>
        切到交易紀錄
      </button>
      <PortfolioPanelsProvider
        data={{ holdings: {}, holdingsTable: {}, log: {} }}
        actions={{ holdings: {}, holdingsTable: {}, log: {} }}
      >
        <AppPanels
          viewMode="portfolio"
          overviewViewMode="overview"
          tab={tab}
          errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
        />
      </PortfolioPanelsProvider>
    </>
  )
}

function suppressExpectedCrash(event) {
  if (event?.error?.message === 'holdings panel crash fixture') event.preventDefault()
}

describe('components/AppPanels panel-scoped error recovery', () => {
  afterEach(() => {
    window.removeEventListener('error', suppressExpectedCrash)
    vi.restoreAllMocks()
  })

  it('remounts the panel boundary when the user switches away from a crashed tab', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    window.addEventListener('error', suppressExpectedCrash)
    render(<PanelSwitchHarness />)

    expect(await screen.findByText('持倉面板 發生錯誤')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '切到交易紀錄' }))

    expect(await screen.findByTestId('healthy-log-panel')).toHaveTextContent('交易紀錄正常')
    expect(screen.queryByText('交易紀錄面板 發生錯誤')).not.toBeInTheDocument()
  })
})

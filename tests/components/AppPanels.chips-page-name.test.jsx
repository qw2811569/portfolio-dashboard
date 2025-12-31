// @vitest-environment jsdom
// @ts-check
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import AppPanels from '../../src/components/AppPanels.jsx'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { APP_ERROR_BOUNDARY_COPY } from '../../src/lib/appMessages.js'

const state = vi.hoisted(() => ({ release: null, crash: false }))
vi.mock('../../src/components/chips/index.js', async () => {
  await new Promise((resolve) => {
    state.release = resolve
  })
  return {
    ChipsPanel: function ChipsFixture() {
      if (state.crash) throw new Error('chips page-name crash fixture')
      return <section data-testid="chips-panel">籌碼</section>
    },
  }
})
function Panels() {
  return (
    <PortfolioPanelsProvider data={{ chips: {} }} actions={{ chips: {} }}>
      <AppPanels
        viewMode="portfolio"
        overviewViewMode="overview"
        tab="research"
        errorBoundaryCopy={APP_ERROR_BOUNDARY_COPY}
      />
    </PortfolioPanelsProvider>
  )
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('uses the formal page name through real Suspense, settled panel and ErrorBoundary', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const suppress = (event) => {
    if (event.error?.message === 'chips page-name crash fixture') event.preventDefault()
  }
  window.addEventListener('error', suppress)
  try {
    const view = render(<Panels />)
    expect(screen.getByRole('region', { name: '籌碼 loading' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '籌碼面 loading' })).toBeNull()
    await waitFor(() => expect(state.release).toBeTypeOf('function'))
    await act(async () => {
      state.release()
    })
    expect(await screen.findByTestId('chips-panel')).toHaveTextContent('籌碼')
    expect(screen.getByTestId('chips-panel')).not.toHaveTextContent('籌碼面')
    state.crash = true
    view.rerender(<Panels />)
    expect(await screen.findByText('籌碼 發生錯誤')).toBeInTheDocument()
    expect(screen.queryByText('籌碼面 發生錯誤')).toBeNull()
  } finally {
    window.removeEventListener('error', suppress)
  }
})

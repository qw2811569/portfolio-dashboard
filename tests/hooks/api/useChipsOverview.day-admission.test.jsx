// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../../src/components/chips/ChipsPanel.jsx'
import { dayPayload, DAY } from '../../fixtures/chipsDayDisplay.mjs'
let client, fetcher
beforeEach(() => {
  const storage = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(() => {
  cleanup()
  client.clear()
  vi.unstubAllGlobals()
})
async function mount(payload, codes) {
  fetcher = vi.fn(async () => ({ ok: true, json: async () => structuredClone(payload) }))
  vi.stubGlobal('fetch', fetcher)
  render(
    <QueryClientProvider client={client}>
      <ChipsPanel
        portfolioId="me"
        resolvedTradingDay={DAY}
        holdings={codes.map((code) => ({ code, name: code, kind: 'stock' }))}
      />
    </QueryClientProvider>
  )
  await waitFor(() => {
    expect(fetcher).toHaveBeenCalled()
    expect(client.isFetching()).toBe(0)
  })
}
it('verified first HTTP rows remain usable without outer DC metadata', async () => {
  const payload = dayPayload({ older: false, awaiting: false })
  payload.holdings = [payload.holdings[0]]
  delete payload.meta.sections.holdings.dayCompleteness
  await mount(payload, ['2330'])
  expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent('1,200')
  expect(screen.queryByTestId('chips-storage-degraded-badge')).toBeNull()
  expect(screen.getByTestId('chips-core-as-of')).toHaveTextContent('9/18')
})
it('first HTTP response cannot bypass DC when metadata and observation proof are missing', async () => {
  const payload = dayPayload({ older: false, awaiting: false })
  payload.holdings = [payload.holdings[0]]
  delete payload.meta.sections.holdings.dayCompleteness
  delete payload.holdings[0].coreBuild.observations
  await mount(payload, ['2330'])
  const row = screen.getByTestId('chip-holding-row-2330')
  expect(row).toHaveTextContent('資料未齊')
  expect(row).not.toHaveTextContent('1,200')
  expect(screen.getByTestId('chips-storage-degraded-badge')).toBeInTheDocument()
  expect(screen.queryByTestId('chips-core-as-of')).toBeNull()
})
it('rejected rows never get a day marker or a day-lag footnote count', async () => {
  const payload = dayPayload()
  delete payload.holdings[1].coreBuild.observations
  await mount(payload, ['2330', '2454'])
  const row = screen.getByTestId('chip-holding-row-2454')
  expect(row).toHaveTextContent('資料未齊')
  expect(within(row).queryByTestId('chip-holding-day-lag')).toBeNull()
  expect(screen.getByTestId('chips-holdings-footnote')).not.toHaveTextContent('停在較早交易日')
})

// @vitest-environment jsdom
// @ts-check
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../../src/components/chips/ChipsPanel.jsx'
import { disclosurePayload } from '../../fixtures/chipsFlowDisclosure.mjs'
afterEach(() => vi.restoreAllMocks())
it('real hook request and portfolio switch discard old held overlay without hiding market', async () => {
  const calls = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const request = JSON.parse(init.body)
    calls.push(request)
    return {
      ok: true,
      json: async () =>
        disclosurePayload({
          tier: 'tier1',
          status: 'ok',
          portfolioId: request.portfolioId,
          overlay: request.portfolioId === 'me' ? 'ok' : 'unknown',
        }),
    }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (portfolioId) => (
    <QueryClientProvider client={client}>
      <ChipsPanel
        holdings={[{ code: '2330', name: '台積電', kind: 'stock' }]}
        portfolioId={portfolioId}
        resolvedTradingDay="2026-06-10"
      />
    </QueryClientProvider>
  )
  const { rerender } = render(ui('me'))
  await waitFor(() => expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/1'))
  rerender(ui('other'))
  await waitFor(() => expect(calls.some((c) => c.portfolioId === 'other')).toBe(true))
  await waitFor(() => expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull())
  expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
  expect(document.querySelector('[data-flow-held="true"]')).toBeNull()
  client.clear()
})

// Real consumer projection, with invalid current/cache dates; not live producer reachability.
it('real hook rejects a future current candidate and selects a certified cached candidate', async () => {
  const current = disclosurePayload({
    sectorDay: '2026-06-11',
    status: 'ok',
    responseStatus: 'live',
  })
  const cached = disclosurePayload({ sectorDay: '2026-06-09', status: 'ok' })
  window.localStorage.getItem.mockImplementation((key) =>
    key === 'pf-chips-overview-lkg-v1'
      ? JSON.stringify({
          schemaVersion: 4,
          entries: { 'me:2026-06-10:chips-overview-v2:2330': { payload: cached } },
        })
      : null
  )
  vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => current })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ChipsPanel holdings={[{ code: '2330' }]} portfolioId="me" resolvedTradingDay="2026-06-10" />
    </QueryClientProvider>
  )
  await waitFor(() => expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('截至 6/9'))
  expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('半導體業')
  expect(document.querySelector('[data-flow-held="true"]')).toBeNull()
  expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
  client.clear()
  window.localStorage.getItem.mockReset()
})

it.each(['2026-06-11', '2026-02-30'])(
  'real hook rejects cached owning day %s and leaves unknown history',
  async (sectorDay) => {
    const current = disclosurePayload({ tier: 'tier3', history: 'zero-history' })
    current.provenance.status = 'degraded'
    const cached = disclosurePayload({ sectorDay, status: 'ok' })
    window.localStorage.getItem.mockImplementation((key) =>
      key === 'pf-chips-overview-lkg-v1'
        ? JSON.stringify({
            schemaVersion: 4,
            entries: { 'me:2026-06-10:chips-overview-v2:2330': { payload: cached } },
          })
        : null
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => current })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ChipsPanel
          holdings={[{ code: '2330' }]}
          portfolioId="me"
          resolvedTradingDay="2026-06-10"
        />
      </QueryClientProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId('chips-storage-degraded-badge')).toBeInTheDocument()
    )
    expect(screen.getByTestId('chips-flow-unavailable').textContent).toBe('資金光譜暫時無法讀取。')
    expect(screen.queryByTestId('chips-flow-spine')).toBeNull()
    expect(screen.queryByTestId('chips-flow-source-lkg')).toBeNull()
    client.clear()
    window.localStorage.getItem.mockReset()
  }
)

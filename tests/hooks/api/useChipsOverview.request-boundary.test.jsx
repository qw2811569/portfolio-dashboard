// @vitest-environment jsdom
// @ts-check
import { createElement } from 'react'
import { JSDOM } from 'jsdom'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boundary, invoke, resetBoundary, snapshot } from '../../support/chipsRequestBoundary.js'
import handler, { _resetHeldCatalogCacheForTest } from '../../../api/chips-overview.js'
import { useChipsOverview } from '../../../src/hooks/api/useChipsOverview.js'

let browser
const clients = []
const pending = []
const CACHE = 'pf-chips-overview-lkg-v1'
const A = 'me:server-today:chips-overview-v2:2330'
const B = 'me:2026-06-12:chips-overview-v2:2330'
function entries() {
  return JSON.parse(localStorage.getItem(CACHE) || '{"entries":{}}').entries
}
function mount(date = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(client)
  const wrapper = ({ children }) => createElement(QueryClientProvider, { client }, children)
  return {
    client,
    ...renderHook(({ date }) => useChipsOverview({ portfolioId: 'me', codes: ['2330'], date }), {
      wrapper,
      initialProps: { date },
    }),
  }
}
function connectDeferred() {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url, options) =>
        new Promise((resolve) => {
          // Deliberately ignore options.signal. Each real-handler JSON is captured
          // before rerender, so A's completion may race with B's query/cache identity.
          const body = JSON.parse(options.body)
          const task = invoke(handler, body)
          pending.push({
            body,
            signal: options.signal,
            finish: async (ok = true) => {
              const result = await task
              resolve({
                ok: ok && result.status === 200,
                status: ok ? result.status : 503,
                json: async () => result.payload,
                text: async () => 'fixture failure',
              })
            },
          })
        })
    )
  )
}
beforeEach(() => {
  resetBoundary()
  _resetHeldCatalogCacheForTest()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-06-15T02:00:00.000Z'))
  browser = new JSDOM('', { url: 'https://fixture.local/' })
  vi.stubGlobal('localStorage', browser.window.localStorage)
  localStorage.clear()
  pending.length = 0
  boundary.snapshots.set('2026-06-15', snapshot('2026-06-15'))
  boundary.snapshots.set('2026-06-12', snapshot('2026-06-12'))
  connectDeferred()
})
afterEach(async () => {
  // Finish even aborted work before clearing mocks, avoiding late writes into the next test.
  await act(async () => {
    for (const request of pending) await request.finish()
  })
  cleanup()
  browser.window.close()
  for (const client of clients.splice(0)) client.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('W2 #1374 real hook → real handler JSON / ignored abort', () => {
  it('null request succeeds, explicit date changes key and both LKG entries retain their own date', async () => {
    const hook = mount()
    await waitFor(() => expect(pending).toHaveLength(1))
    expect(pending[0].body).toEqual({ portfolioId: 'me', codes: ['2330'] })
    await act(async () => {
      await pending[0].finish()
    })
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
    expect(hook.result.current.data.date).toBe('2026-06-15')
    hook.rerender({ date: '2026-06-12' })
    await waitFor(() => expect(pending).toHaveLength(2))
    expect(pending[1].body.date).toBe('2026-06-12')
    await act(async () => {
      await pending[1].finish()
    })
    await waitFor(() => expect(hook.result.current.data?.date).toBe('2026-06-12'))
    expect(entries()).toHaveProperty(A)
    expect(entries()).toHaveProperty(B)
    expect(entries()[A].payload.date).toBe('2026-06-15')
    expect(entries()[B].payload.date).toBe('2026-06-12')
  })
  for (const aFirst of [true, false]) {
    for (const aOk of [true, false]) {
      for (const bOk of [true, false]) {
        it(`race A ${aFirst ? 'first' : 'last'}, A=${aOk ? 'success' : 'error'}, B=${bOk ? 'success' : 'error'}: bounded terminal / isolated LKG`, async () => {
          const seedA = (await invoke(handler, { portfolioId: 'me', codes: ['2330'] })).payload
          const seedB = (
            await invoke(handler, { portfolioId: 'me', codes: ['2330'], date: '2026-06-12' })
          ).payload
          seedA.provenance.version = 'prior-A'
          seedB.provenance.version = 'prior-B'
          localStorage.setItem(
            CACHE,
            JSON.stringify({
              schemaVersion: 4,
              entries: {
                [A]: { cachedAt: '2026-06-12T09:00:00Z', payload: seedA },
                [B]: { cachedAt: '2026-06-12T09:00:00Z', payload: seedB },
              },
            })
          )
          const hook = mount()
          await waitFor(() => expect(pending).toHaveLength(1))
          hook.rerender({ date: '2026-06-12' })
          await waitFor(() => expect(pending).toHaveLength(2))
          expect(pending[0].signal.aborted).toBe(true)
          expect(hook.result.current.isLoading).toBe(true)
          const order = aFirst ? [0, 1] : [1, 0]
          for (const index of order) {
            await act(async () => {
              await pending[index].finish(index === 0 ? aOk : bOk)
            })
            if (index === 1) {
              await waitFor(() => expect(hook.result.current.isLoading).toBe(false))
              expect(hook.result.current.isError).toBe(!bOk)
              if (bOk) expect(hook.result.current.data.date).toBe('2026-06-12')
            }
          }
          await waitFor(() => expect(hook.result.current.isLoading).toBe(false))
          expect(hook.result.current.isError).toBe(!bOk)
          if (bOk) {
            expect(hook.result.current.data.date).toBe('2026-06-12')
            expect(hook.result.current.data.provenance.resolvedTradingDay).toBe('2026-06-12')
            expect(entries()[B].payload.date).toBe('2026-06-12')
          } else expect(entries()[B].payload.provenance.version).toBe('prior-B')
          // A may keep its seed or persist its completion; either must keep A's
          // identity. Cancellation need not persist, and B must never display A.
          if (aOk) expect(entries()[A].payload.date).toBe('2026-06-15')
          else expect(entries()[A].payload.provenance.version).toBe('prior-A')
        })
      }
    }
  }
  for (const [clock, expected] of [
    ['2026-06-13(Sat)', '2026-06-12'],
    ['2026-06-14(Sun)', '2026-06-12'],
    ['2026-09-28(Mon)', '2026-09-24'],
  ]) {
    it(`original symptom ${clock}: null POST certifies prior trading-day sector without writes`, async () => {
      vi.setSystemTime(new Date(`${clock.slice(0, 10)}T04:00:00.000Z`))
      boundary.snapshots.clear()
      boundary.snapshots.set(expected, snapshot(expected))
      const hook = mount()
      await waitFor(() => expect(pending).toHaveLength(1))
      expect(pending[0].body).not.toHaveProperty('date')
      await act(async () => {
        await pending[0].finish()
      })
      await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
      const payload = hook.result.current.data
      expect(payload.date).toBe(expected)
      expect(payload.provenance.resolvedTradingDay).toBe(expected)
      expect(payload.sectorFlow.resolvedTradingDay).toBe(expected)
      expect(payload.sectorFlow.provenance.tier).toBe('tier1')
      expect(boundary.write).not.toHaveBeenCalled()
    })
  }
  it('serialized request/core/sector three-axis response certifies sector against request, not core', async () => {
    boundary.snapshots.delete('2026-06-15')
    boundary.snapshots.set('2026-06-11', snapshot('2026-06-11'))
    boundary.snapshots.get('2026-06-12').holdings = null
    boundary.snapshots.get('2026-06-12').focusSeriesByPortfolio = {}
    boundary.build.mockRejectedValue(new Error('live unavailable'))
    const hook = mount('2026-06-15')
    await waitFor(() => expect(pending).toHaveLength(1))
    await act(async () => {
      await pending[0].finish()
    })
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true))
    expect(hook.result.current.data.date).toBe('2026-06-15')
    expect(hook.result.current.data.provenance.resolvedTradingDay).toBe('2026-06-11')
    expect(hook.result.current.data.sectorFlow.resolvedTradingDay).toBe('2026-06-12')
  })
})

// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChipsOverview } from '../../../src/hooks/api/useChipsOverview.js'
import { dayPayload, DAY } from '../../fixtures/chipsDayDisplay.mjs'

let payload, fetcher, client
const tick = async (ms = 10) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
function mount() {
  return renderHook(
    () => useChipsOverview({ codes: ['2330', '2454'], portfolioId: 'me', date: DAY }),
    {
      wrapper: ({ children }) => createElement(QueryClientProvider, { client }, children),
    }
  )
}
beforeEach(() => {
  vi.useFakeTimers()
  focusManager.setFocused(true)
  onlineManager.setOnline(true)
  payload = dayPayload()
  fetcher = vi.fn(async () => ({ ok: true, json: async () => structuredClone(payload) }))
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
})
afterEach(() => {
  cleanup()
  client.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  focusManager.setFocused(undefined)
  onlineManager.setOnline(true)
})
describe('#1385 Q2 uses the real React Query timers', () => {
  it('no awaiting does not poll; awaiting uses a ten-minute interval', async () => {
    payload = dayPayload({ awaiting: false, older: false })
    mount()
    await tick()
    await tick(3600000)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it.each([
    [1, 600000],
    [600, 600000],
    [1200, 1200000],
    [9999, 3600000],
  ])('retryAfterSec=%s is clamped to %s ms', async (seconds, ms) => {
    payload.meta.sections.holdings.dayCompleteness.retryAfterSec = seconds
    mount()
    await tick()
    await tick(ms - 20)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await tick(20)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('background and offline do not poll; focus and reconnect refetch even fresh data', async () => {
    mount()
    await tick()
    focusManager.setFocused(false)
    await tick(1200000)
    expect(fetcher).toHaveBeenCalledTimes(1)
    await act(async () => focusManager.setFocused(true))
    await tick()
    expect(fetcher).toHaveBeenCalledTimes(2)
    await act(async () => onlineManager.setOnline(false))
    await tick(1200000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    await act(async () => onlineManager.setOnline(true))
    await tick()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('stops at 36 unchanged polls, survives rerender/remount, still checks on focus/reconnect', async () => {
    const view = mount()
    await tick()
    for (let i = 0; i < 36; i++) await tick(600000)
    expect(fetcher).toHaveBeenCalledTimes(37)
    view.rerender()
    await tick(1200000)
    expect(fetcher).toHaveBeenCalledTimes(37)
    view.unmount()
    mount()
    await tick()
    expect(fetcher).toHaveBeenCalledTimes(38)
    await tick(1200000)
    expect(fetcher).toHaveBeenCalledTimes(38)
    await act(async () => focusManager.setFocused(false))
    await act(async () => focusManager.setFocused(true))
    await tick()
    expect(fetcher).toHaveBeenCalledTimes(39)
    await act(async () => onlineManager.setOnline(false))
    await act(async () => onlineManager.setOnline(true))
    await tick()
    expect(fetcher).toHaveBeenCalledTimes(40)
  })
  it('rowDays changes after poll 35 reset the count for another 36 polls', async () => {
    mount()
    await tick()
    for (let i = 0; i < 35; i++) await tick(600000)
    payload.meta.sections.holdings.dayCompleteness.rowDays['2454'] = DAY
    await tick(600000)
    for (let i = 0; i < 36; i++) await tick(600000)
    expect(fetcher).toHaveBeenCalledTimes(73)
    await tick(1200000)
    expect(fetcher).toHaveBeenCalledTimes(73)
  })
  it('awaiting disappears: the next interval is cancelled', async () => {
    mount()
    await tick()
    payload = dayPayload({ awaiting: false, older: false })
    await tick(600000)
    expect(fetcher).toHaveBeenCalledTimes(2)
    await tick(3600000)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})

it('focus/reconnect/mount checks do not consume the 36 periodic-poll budget', async () => {
  let view = mount()
  await tick()
  for (let i = 0; i < 5; i++) {
    await act(async () => focusManager.setFocused(false))
    await act(async () => focusManager.setFocused(true))
    await tick()
    await act(async () => onlineManager.setOnline(false))
    await act(async () => onlineManager.setOnline(true))
    await tick()
    view.unmount()
    view = mount()
    await tick()
  }
  expect(fetcher).toHaveBeenCalledTimes(16)
  for (let i = 0; i < 36; i++) await tick(600000)
  expect(fetcher).toHaveBeenCalledTimes(52)
  await tick(1200000)
  expect(fetcher).toHaveBeenCalledTimes(52)
})

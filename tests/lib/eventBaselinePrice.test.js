import { describe, expect, it, vi } from 'vitest'
import {
  createEventCloseReader,
  resolveEventBaselineDate,
} from '../../src/lib/eventBaselinePrice.js'

const reply = (data, ok = true) => ({ ok, json: async () => ({ data }) })

describe('lib/eventBaselinePrice · resolveEventBaselineDate', () => {
  it('uses the event date on a trading day and the next trading day otherwise', () => {
    expect(resolveEventBaselineDate('2026-03-13')).toBe('2026-03-13')
    expect(resolveEventBaselineDate('2026/03/14')).toBe('2026-03-16')
    // Lunar New Year closure.
    expect(resolveEventBaselineDate('2026-02-14')).toBe('2026-02-23')
    expect(resolveEventBaselineDate('not-a-date')).toBeNull()
    expect(resolveEventBaselineDate(null)).toBeNull()
  })
})

describe('lib/eventBaselinePrice · createEventCloseReader', () => {
  it('reads the close of exactly the requested day', async () => {
    const fetchImpl = vi.fn(async () =>
      reply([
        { date: '2026-03-13', close: 540 },
        { date: '2026-03-16', close: 550 },
      ])
    )
    const read = createEventCloseReader({ fetchImpl })
    await expect(read('2330', '2026-03-16')).resolves.toBe(550)
    const params = new URL(fetchImpl.mock.calls[0][0], 'http://localhost').searchParams
    expect(Object.fromEntries(params)).toEqual({
      dataset: 'price',
      code: '2330',
      start_date: '2026-03-16',
      end_date: '2026-03-16',
      cache_ok: '1',
    })
  })

  it('returns null, never a neighbouring day, when the requested day has no row', async () => {
    const read = createEventCloseReader({
      fetchImpl: async () => reply([{ date: '2026-03-17', close: 560 }]),
    })
    await expect(read('2330', '2026-03-16')).resolves.toBeNull()
  })

  it('asks once per code and day, and asks again after a failure only when the wait is over', async () => {
    let clock = 0
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(reply([{ date: '2026-03-16', close: 550 }]))
    const read = createEventCloseReader({ fetchImpl, now: () => clock })
    await expect(read('2330', '2026-03-16')).resolves.toBeNull()
    await expect(read('2330', '2026-03-16')).resolves.toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    clock = 11 * 60 * 1000
    await expect(
      Promise.all([read('2330', '2026-03-16'), read('2330', '2026-03-16')])
    ).resolves.toEqual([550, 550])
    await read('2330', '2026-03-16')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

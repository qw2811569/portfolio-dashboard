import { afterEach, describe, expect, it, vi } from 'vitest'

// Mock only getTaipeiClock (keep the rest of datetime.js real). This isolates the Taipei-anchoring
// assertion from the fake-timer tests in the sibling holdingsFilters.test.js file.
vi.mock('../../src/lib/datetime.js', async (importOriginal) => ({
  ...(await importOriginal()),
  getTaipeiClock: vi.fn(() => ({ marketDate: '2026-08-01', minutes: 900, isWeekend: false })),
}))

import { buildHoldingsFilterModel } from '../../src/lib/holdingsFilters.js'

describe('holdingsFilters — event-window "today" anchors to Asia/Taipei (family E)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('tags 本月除權息 by the Taipei market month, not the device-local month', () => {
    // Device clock pinned to November; Taipei (mocked) is 2026-08-01. An ex-dividend event on the
    // Taipei day (Aug 1) must be tagged 本月除權息. Old code anchored "today" to the device day
    // (November) → the August event fell in a different calendar month → monthDividend was dropped.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-15T12:00:00+08:00'))

    const model = buildHoldingsFilterModel({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      newsEvents: [
        {
          id: 'evt-2330-div',
          eventType: 'ex-dividend',
          eventDate: '2026-08-01',
          title: '台積電除息',
          stocks: ['台積電 2330'],
        },
      ],
    })

    const row = model.rows.find((r) => r.code === '2330')
    // fail-on-old: device-local November vs event August → old code dropped monthDividend
    expect(row?.eventWindowKeys).toContain('monthDividend')
  })

  it('negative control: an event in a different month from the Taipei day is NOT tagged (anchor drives it)', () => {
    // Taipei (mocked) is August; a September ex-dividend is a different Taipei month → not tagged.
    // Proves the tag is driven by the Taipei anchor, not accidentally always-on / by the device day.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-15T12:00:00+08:00'))

    const model = buildHoldingsFilterModel({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      newsEvents: [
        {
          id: 'evt-2330-div-sep',
          eventType: 'ex-dividend',
          eventDate: '2026-09-01',
          title: '台積電除息',
          stocks: ['台積電 2330'],
        },
      ],
    })

    const row = model.rows.find((r) => r.code === '2330')
    expect(row?.eventWindowKeys || []).not.toContain('monthDividend')
  })
})

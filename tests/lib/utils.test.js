import { describe, it, expect, vi } from 'vitest'
import { getTaipeiClock } from '../../src/lib/utils.js'

describe('utils.getTaipeiClock', () => {
  it('SWEEP-45e: folds an h24 ICU midnight "24" hour to 0 (not minutes=1447)', () => {
    // utils.js exports a second getTaipeiClock. Like the
    // datetime.js one, on the VM's hourCycle-h24 ICU it would read hour "24" at Taipei
    // 00:xx and compute minutes=1440+. Simulate that ICU by stubbing formatToParts and
    // assert this callsite routes through normalizeClockHour too (per-site regression:
    // a future edit dropping the normalizer here is caught independently of datetime.js).
    const h24Midnight = [
      { type: 'year', value: '2026' },
      { type: 'literal', value: '/' },
      { type: 'month', value: '07' },
      { type: 'day', value: '10' },
      { type: 'hour', value: '24' }, // <- h24 midnight representation
      { type: 'minute', value: '07' },
      { type: 'weekday', value: 'Fri' },
    ]
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
      .mockReturnValue(h24Midnight)
    try {
      const clock = getTaipeiClock(new Date('2026-07-09T16:07:00.000Z'))
      expect(clock.hour).toBe(0) // fail-on-old: raw Number("24") would be 24
      expect(clock.minute).toBe(7)
      expect(clock.minutes).toBe(7) // NOT 1447
      expect(clock.marketDate).toBe('2026-07-10')
      expect(clock.weekday).toBe('Fri')
      expect(clock.isWeekend).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })
})

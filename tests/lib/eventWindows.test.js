import { describe, expect, it } from 'vitest'
import { groupEventCardsByWindow } from '../../src/lib/eventWindows.js'

describe('lib/eventWindows · groupEventCardsByWindow dateless handling (SWEEP-23 #38)', () => {
  // 2026-06-15 12:00 Asia/Taipei — a fixed reference so distances are deterministic.
  const now = new Date('2026-06-15T04:00:00.000Z')

  it('routes a dateless event to 日期未定, NOT the fabricated 兩週後 window', () => {
    const groups = groupEventCardsByWindow(
      [{ recordType: 'event', title: '日期未定的法說會' }],
      now
    )
    const undated = groups.find((group) => group.key === 'undated')
    expect(undated?.label).toBe('日期未定')
    expect(undated?.items).toHaveLength(1)
    // The old code gave it distance 14 → '兩週後'. That bucket must NOT appear for a dateless event.
    expect(groups.find((group) => group.key === 'later')).toBeUndefined()
  })

  it('still buckets real dated events by window (no regression); undated only appears when present', () => {
    const groups = groupEventCardsByWindow(
      [
        { date: '2026-06-16', title: '本週事件' }, // +1 day → 本週
        { date: '2026-07-30', title: '遠期事件' }, // >13 days → 兩週後
      ],
      now
    )
    expect(groups.find((group) => group.key === 'this-week')?.items).toHaveLength(1)
    expect(groups.find((group) => group.key === 'later')?.items).toHaveLength(1)
    expect(groups.find((group) => group.key === 'undated')).toBeUndefined()
  })

  it('separates a dateless event from a genuinely-two-weeks-out dated event in the same batch', () => {
    const groups = groupEventCardsByWindow(
      [
        { recordType: 'event', title: '日期未定' },
        { date: '2026-07-30', title: '真的兩週後' },
      ],
      now
    )
    expect(groups.find((group) => group.key === 'undated')?.items).toHaveLength(1)
    expect(groups.find((group) => group.key === 'later')?.items).toHaveLength(1)
  })
})

describe('lib/eventWindows · upcoming first, expired last', () => {
  const now = new Date('2026-06-15T04:00:00.000Z')
  const event = (date) => ({ date, title: date })

  it('puts expired events after every upcoming window and after undated ones', () => {
    const groups = groupEventCardsByWindow(
      [event('2026-06-01'), { title: '日期未定' }, event('2026-07-30'), event('2026-06-16')],
      now
    )
    expect(groups.map((group) => group.key)).toEqual(['this-week', 'later', 'undated', 'expired'])
  })

  it('orders upcoming events by the nearest date and expired events by the most recent date', () => {
    const groups = groupEventCardsByWindow(
      [
        event('2026-06-18'),
        event('2026-05-01'),
        event('2026-06-15'),
        event('2026-06-14'),
        event('2026-06-16'),
      ],
      now
    )
    const dates = (key) => groups.find((group) => group.key === key).items.map((item) => item.date)
    expect(dates('this-week')).toEqual(['2026-06-15', '2026-06-16', '2026-06-18'])
    expect(dates('expired')).toEqual(['2026-06-14', '2026-05-01'])
  })
})

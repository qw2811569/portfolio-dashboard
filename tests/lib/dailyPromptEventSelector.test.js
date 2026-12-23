import { describe, expect, it } from 'vitest'
import {
  collectReportedNewsKeys,
  DAILY_PROMPT_AUTO_EVENT_LIMIT,
  getDailyPromptEventId,
  getDailyPromptNewsKey,
  selectDailyPromptNewsEvents,
  shouldIncludeDailyPromptNewsEvent,
} from '../../src/lib/dailyPromptEventSelector.js'

function buildEvent(index, overrides = {}) {
  return {
    id: `event-${index}`,
    date: `2026-05-${String(index).padStart(2, '0')}`,
    source: '經濟日報',
    title: `重要情報 ${index}`,
    link: `https://example.com/news/${index}`,
    ...overrides,
  }
}

describe('dailyPromptEventSelector', () => {
  it('exports the daily prompt auto-event limit', () => {
    expect(DAILY_PROMPT_AUTO_EVENT_LIMIT).toBe(10)
  })

  it('preserves selector order from newsEvents', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: [buildEvent(1), buildEvent(2), buildEvent(3)],
    })

    expect(selected.map((event) => event.id)).toEqual(['event-1', 'event-2', 'event-3'])
  })

  it('caps auto-included events at the top 10 by default', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: Array.from({ length: 12 }, (_, index) => buildEvent(index + 1)),
    })

    expect(selected).toHaveLength(10)
    expect(selected.at(-1).id).toBe('event-10')
  })

  it('supports a custom limit', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: Array.from({ length: 4 }, (_, index) => buildEvent(index + 1)),
      limit: 2,
    })

    expect(selected.map((event) => event.id)).toEqual(['event-1', 'event-2'])
  })

  it('preserves Array.isArray(newsEvents) source semantics even when newsEvents is empty', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: [],
      defaultNewsEvents: [buildEvent(1)],
    })

    expect(selected).toEqual([])
  })

  it('falls back to defaultNewsEvents only when newsEvents is not an array', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: null,
      defaultNewsEvents: [buildEvent(1), buildEvent(2)],
    })

    expect(selected.map((event) => event.id)).toEqual(['event-1', 'event-2'])
  })

  it('excludes hard-tier events when source quality is enforced', () => {
    expect(
      shouldIncludeDailyPromptNewsEvent(
        buildEvent(1, { qualityPolicyMode: 'enforce', qualityTier: 'hard' })
      )
    ).toBe(false)
    expect(
      selectDailyPromptNewsEvents({
        newsEvents: [
          buildEvent(1, { qualityPolicyMode: 'enforce', qualityTier: 'hard' }),
          buildEvent(2, { qualityPolicyMode: 'enforce', qualityTier: 'clean' }),
        ],
      }).map((event) => event.id)
    ).toEqual(['event-2'])
  })

  it('classifies hard forum rows when enforcement is on even without a qualityTier stamp', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: [
        buildEvent(1, {
          qualityPolicyMode: 'enforce',
          qualityTier: '',
          title: '台積電 今日股價與討論-股市爆料同學會',
          link: 'https://www.cmoney.tw/forum/article/1',
        }),
        buildEvent(2, { qualityPolicyMode: 'enforce', title: '台積電乾淨新聞' }),
      ],
    })

    expect(selected.map((event) => event.id)).toEqual(['event-2'])
  })

  it('keeps hard-looking rows in shadow mode because enforcement is off', () => {
    const selected = selectDailyPromptNewsEvents({
      newsEvents: [
        buildEvent(1, {
          qualityPolicyMode: 'shadow',
          qualityTier: 'hard',
          title: '台積電 今日股價與討論-股市爆料同學會',
        }),
      ],
    })

    expect(selected).toHaveLength(1)
  })

  it('builds stable IDs with id, link, then date/source/title fallback precedence', () => {
    expect(getDailyPromptEventId({ id: 'explicit', link: 'https://example.com/a' })).toBe(
      'explicit'
    )
    expect(getDailyPromptEventId({ link: 'https://example.com/a', title: 'A' })).toBe(
      'https://example.com/a'
    )
    expect(
      getDailyPromptEventId({ eventDate: '2026-05-19', source: '央行', title: '利率決議' })
    ).toBe('2026-05-19|央行|利率決議')
  })

  it('knows an item as used only from reports that list it', () => {
    const used = buildEvent(1)
    const other = buildEvent(2)
    const keys = collectReportedNewsKeys([
      null,
      { id: 1, aiInsight: '舊報告沒有清單' },
      { id: 2, promptNewsKeys: [getDailyPromptNewsKey(used)] },
    ])

    expect(keys.has(getDailyPromptNewsKey(used))).toBe(true)
    expect(keys.has(getDailyPromptNewsKey(other))).toBe(false)
    expect(collectReportedNewsKeys(undefined).size).toBe(0)
  })

  it('keeps the stored key short even for a very long link', () => {
    const key = getDailyPromptNewsKey({ id: `news-feed-https://example.com/${'a'.repeat(600)}` })
    expect(key).toMatch(/^[0-9a-z]{4,12}$/)
  })
})

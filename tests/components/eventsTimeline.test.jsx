// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EventsTimeline,
  buildTimelineEvents,
  buildTimelineGroups,
} from '../../src/components/events/EventsTimeline.jsx'

describe('components/events/EventsTimeline', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('aggregates events that share the same horizontal timeline position', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    const events = buildTimelineEvents(
      [
        { title: '台積電法說會', date: '2026-04-25', eventType: 'earnings', stocks: ['2330'] },
        { title: '台積電除息', date: '2026-04-25', eventType: 'ex-dividend', stocks: ['2330'] },
        { title: '聯發科法說會', date: '2026-04-28', eventType: 'earnings', stocks: ['2454'] },
      ],
      new Set(['2330'])
    )

    const groups = buildTimelineGroups(events)

    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({
      isGroup: true,
      formattedLabel: '2 events',
      dateLabel: '04/25',
      matchesHolding: true,
    })
    expect(groups[0].groupedEvents).toHaveLength(2)
  })

  it('adds truncation class, title tooltip, and expands grouped events on click', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    render(
      <EventsTimeline
        events={[
          {
            title: '台積電法說會與長標題測試',
            date: '2026-04-25',
            eventType: 'earnings',
            stocks: ['2330'],
          },
          {
            title: '台積電除息與股利更新',
            date: '2026-04-25',
            eventType: 'ex-dividend',
            stocks: ['2330'],
          },
        ]}
      />
    )

    expect(screen.getByTestId('events-timeline')).not.toHaveAttribute('open')

    const marker = screen.getByRole('button', { name: '2 events · 04/25' })
    expect(marker).toHaveAttribute('title', expect.stringContaining('台積電法說會'))
    expect(marker.querySelector('.events-timeline__label--truncate')).toBeTruthy()

    fireEvent.click(marker)

    expect(screen.getByTestId('events-timeline-expanded-list')).toBeInTheDocument()
    expect(screen.getByText('台積電除息與股利更新')).toBeInTheDocument()
  })

  it('marks matching holdings from explicit holdingCodes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    render(
      <EventsTimeline
        holdingCodes={['3017']}
        events={[
          {
            title: '奇鋐法說會',
            date: '2026-04-27',
            eventType: 'earnings',
            stocks: ['奇鋐 3017'],
          },
          {
            title: '中興電法說會',
            date: '2026-04-28',
            eventType: 'earnings',
            stocks: ['中興電 1513'],
          },
        ]}
      />
    )

    expect(screen.getByText('04/27 · 持股')).toBeInTheDocument()
    expect(screen.getByText('04/28')).toBeInTheDocument()
    expect(screen.queryByText('04/28 · 持股')).not.toBeInTheDocument()
  })

  it('does not claim there are no major events when events exist outside the timeline window', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-27T09:00:00+08:00'))

    render(
      <EventsTimeline
        summaryCount={7}
        events={[
          { title: '已過期驗證事件', date: '2026-03-01', eventType: 'earnings' },
          { title: '兩週後股東會', date: '2026-06-15', eventType: 'shareholding-meeting' },
        ]}
      />
    )

    expect(screen.queryByText('清單裡沒有接下來 30 天的事件')).not.toBeInTheDocument()
    expect(screen.getByText('事件清單仍有 7 件待查看')).toBeInTheDocument()
  })

  it('uses factual empty-window copy without claiming full list retained', () => {
    render(<EventsTimeline events={[]} summaryCount={0} loading={false} />)
    expect(screen.getByText('清單裡沒有接下來 30 天的事件')).toBeInTheDocument()
    expect(screen.getByText('時間軸只顯示今天前後 30 天內的事件。')).toBeInTheDocument()
  })

  // Phase 4C F12 (Codex + Qwen 3-way consensus) — pre-F12 timeline
  // anchored `today` to browser-local midnight. A US/Pacific user
  // (UTC-7) viewing Taiwan-market events around the calendar boundary
  // saw "today Taipei" rendered as "yesterday" or "tomorrow".
  // Post-F12: `today` anchors to Asia/Taipei calendar, event dates
  // parse as UTC midnight → diffInDays is timezone-invariant.
  it('F12 · daysFromToday is timezone-invariant (UTC-anchored)', () => {
    // Faked time: 2026-04-26 09:00 Taipei (= 2026-04-26 01:00 UTC).
    // formatTaipeiDate(now) → '2026-04-26' regardless of test
    // environment timezone. ymdToUtcDate → UTC 2026-04-26T00:00.
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    const events = buildTimelineEvents(
      [
        { title: '昨天事件', date: '2026-04-25', eventType: 'earnings' },
        { title: '今天事件', date: '2026-04-26', eventType: 'earnings' },
        { title: '明天事件', date: '2026-04-27', eventType: 'earnings' },
      ],
      []
    )

    expect(events).toHaveLength(3)
    expect(events.find((e) => e.title === '昨天事件').daysFromToday).toBe(-1)
    expect(events.find((e) => e.title === '今天事件').daysFromToday).toBe(0)
    expect(events.find((e) => e.title === '明天事件').daysFromToday).toBe(1)
    // Date labels should use the event's intended calendar day
    expect(events.find((e) => e.title === '昨天事件').dateLabel).toBe('04/25')
    expect(events.find((e) => e.title === '今天事件').dateLabel).toBe('04/26')
    expect(events.find((e) => e.title === '明天事件').dateLabel).toBe('04/27')
  })

  // Phase 4C F12 R2 (Qwen R1 9.0 follow-ups) — edge cases.
  it('F12 · drops events with malformed date strings (vs silent mis-parse)', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    const events = buildTimelineEvents(
      [
        { title: 'valid', date: '2026-04-25' },
        { title: 'malformed-bare-string', date: 'tomorrow' },
        { title: 'malformed-empty', date: '' },
        { title: 'malformed-no-date' },
      ],
      []
    )

    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('valid')
  })

  it('F12 · accepts the eventDate alternate field name', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-26T09:00:00+08:00'))

    const events = buildTimelineEvents(
      [{ title: 'event-via-eventDate-field', eventDate: '2026-04-27' }],
      []
    )

    expect(events).toHaveLength(1)
    expect(events[0].daysFromToday).toBe(1)
    expect(events[0].dateLabel).toBe('04/27')
  })
})

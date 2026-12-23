// @vitest-environment jsdom

import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CanonicalNewsSurface } from '../../../src/components/news/CanonicalNewsSurface.jsx'
import { InformationEventDrawer } from '../../../src/components/news/InformationEventDrawer.jsx'
import { summarizeItem } from '../../../src/lib/newsPanelHelpers.js'
import { normalizeTimelineEvent } from '../../../src/lib/newsTimelineHelpers.js'

const news = (id, date, extra = {}) => ({
  id,
  date,
  publishedAt: date,
  title: `測試新聞 ${id}`,
  source: '經濟日報',
  recordType: 'news',
  stocks: ['台積電 2330'],
  link: `https://example.com/${id}`,
  ...extra,
})
const renderStream = (newsEvents) =>
  render(
    <CanonicalNewsSurface
      informationView="stream"
      onInformationViewChange={() => {}}
      timelineLane="all"
      setTimelineLane={() => {}}
      timelineWindow="default"
      newsEvents={newsEvents}
      holdingCodes={['2330']}
    />
  )
const headlines = (root) =>
  within(root)
    .queryAllByRole('heading', { level: 2, hidden: true })
    .map((node) => node.textContent)

describe('news stream · newest first, dated, linked', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T15:00:00+08:00'))
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('lists the newest news first and upcoming events after the news', () => {
    renderStream([
      news('A', '2026-12-21T09:00:00+08:00'),
      news('B', '2026-12-23T08:30:00+08:00'),
      news('C', '2026-12-23T13:45:00+08:00'),
      news('D', '2026-12-26', { recordType: 'event', title: '測試法說會' }),
      news('E', '2026-12-22'),
    ])
    expect(headlines(screen.getByTestId('news-layout'))).toEqual([
      '測試新聞 C',
      '測試新聞 B',
      '測試新聞 E',
      '測試新聞 A',
      '測試法說會',
    ])
  })

  it('shows month and day with the time, and the date alone when the time is unknown', () => {
    renderStream([news('A', '2026-12-21T09:05:00+08:00'), news('B', '2026-12-22')])
    const times = [...document.querySelectorAll('.news-canonical-time')].map((n) => n.textContent)
    expect(times).toEqual(['12/22 · 經濟日報', '12/21 09:05 · 經濟日報'])
  })

  it('opens the original article in a new tab, and never an unsafe link', () => {
    renderStream([
      news('A', '2026-12-23T09:00:00+08:00'),
      news('B', '2026-12-22T09:00:00+08:00', { link: 'javascript:alert(1)' }),
    ])
    const link = screen.getByRole('link', { name: '測試新聞 A' })
    expect(link).toHaveAttribute('href', 'https://example.com/A')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.queryByRole('link', { name: '測試新聞 B' })).toBeNull()
    expect(screen.getByText('測試新聞 B')).toBeInTheDocument()
  })

  it('leaves the body out when there is no summary, also for sentences stored earlier', () => {
    const stored = '經濟日報 聚焦 台積電，適合交給 Daily 做下一步影響判讀。'
    renderStream([
      news('A', '2026-12-23T09:00:00+08:00'),
      news('B', '2026-12-22T09:00:00+08:00', {
        detail: stored,
        sub: stored,
        predReason: '經濟日報',
      }),
      news('C', '2026-12-21T09:00:00+08:00', { detail: '公司公布新產能規劃。' }),
    ])
    const bodies = [...document.querySelectorAll('.news-canonical-stream-body')]
    expect(bodies.map((node) => node.textContent)).toEqual(['公司公布新產能規劃。'])
    expect(document.body.textContent).not.toMatch(/放進今日儀式|做下一步影響判讀/)
    expect(summarizeItem({ source: '經濟日報', relatedStocks: [{ name: '台積電' }] })).toBe('')
  })

  it('folds items older than three days into 較早, newest first', () => {
    renderStream([
      news('old', '2026-12-10T09:00:00+08:00'),
      news('edge', '2026-12-20T09:00:00+08:00'),
      news('older', '2026-12-19T09:00:00+08:00'),
      news('new', '2026-12-23T09:00:00+08:00'),
    ])
    const older = screen.getByTestId('news-older-group')
    expect(older).not.toHaveAttribute('open')
    expect(older).toHaveTextContent('較早 2 則')
    expect(headlines(older)).toEqual(['測試新聞 older', '測試新聞 old'])
    expect(headlines(screen.getByTestId('news-layout')).slice(0, 2)).toEqual([
      '測試新聞 new',
      '測試新聞 edge',
    ])
  })

  it('says so when the last three days have nothing', () => {
    renderStream([news('old', '2026-12-10T09:00:00+08:00')])
    expect(screen.getByTestId('news-layout')).toHaveTextContent('最近三天沒有持倉相關新聞。')
  })

  it('event drawer states a missing summary and links to the original', () => {
    const event = normalizeTimelineEvent(news('A', '2026-12-23T09:00:00+08:00'))
    render(<InformationEventDrawer event={event} onClose={() => {}} />)
    const drawer = screen.getByTestId('information-event-drawer')
    expect(within(drawer).getByRole('link', { name: '測試新聞 A' })).toHaveAttribute(
      'href',
      'https://example.com/A'
    )
    expect(drawer).toHaveTextContent('這則沒有摘要。')
    expect(drawer).not.toHaveTextContent('會交給收盤分析判讀')
    expect(drawer).not.toHaveTextContent('先留在情報脈絡')
  })
})

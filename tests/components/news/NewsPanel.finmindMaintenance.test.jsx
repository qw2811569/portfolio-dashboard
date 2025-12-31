// @vitest-environment jsdom
// PD-8 · NEWS 契約 6: the FinMind content of the news page arrives through /api/event-calendar
// (useAutoEventCalendar → newsEvents). The real hook consumes payloads PROJECTED from backend #1849 at
// b6bf01a75 (tests/fixtures/pd8/backend-b6bf01a7-projection.json); the real NewsAnalysisPanel renders.
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetNewsFeedRequestCacheForTests,
  NewsAnalysisPanel,
} from '../../../src/components/news/NewsPanel.jsx'
import { useAutoEventCalendar } from '../../../src/hooks/useAutoEventCalendar.js'
import { useSharedNewsFeed } from '../../../src/hooks/useSharedNewsFeed.js'
import { __resetFinMindMaintenanceNoticeForTests } from '../../../src/lib/finmindMaintenanceNotice.js'
import { projection } from '../../fixtures/pd8/maintenanceProjection.mjs'

const NOTICE =
  'FinMind 維護中（每週日 00:00–07:00）。FinMind 個股新聞事件本輪未更新，以下保留先前已取得的內容。'
const RESUME_AT_MS = Date.parse('2026-12-05T23:00:00.000Z') // 2026-12-06(Sun) 07:00 Asia/Taipei
const EVENT_CALENDAR_URL = '/api/event-calendar?range=60&fast=1&codes=2330'
const NEWS_FEED_URL = '/api/news-feed?codes=2330&days=8'
const PORTFOLIO_ID = 'news-maintenance-fixture'
const GOOGLE_EMPTY_COPY = 'Google 新聞沒有找到 2330 的近期內容。'
const EMPTY_GOOGLE_FEED = {
  items: [],
  coverage: { byStock: { 2330: { status: 'no-news', emptyReason: 'no-google-results' } } },
}
const OLD_FINMIND_NEWS = {
  id: 'finmind-news-2330-2026-12-04',
  title: '台積電 法說會（12/4 已取得）',
  date: '2026-12-04',
  stocks: ['2330'],
  source: 'finmind-news',
  recordType: 'news',
}

function okJson(payload) {
  return { ok: true, json: async () => structuredClone(payload) }
}

function mockNewsRequests(calendarResponse, newsFeedResponse = () => okJson({ items: [] })) {
  const fetch = vi.fn(async (url) => {
    if (url === NEWS_FEED_URL) return newsFeedResponse()
    if (url === EVENT_CALENDAR_URL) return calendarResponse()
    throw new Error(`Unexpected request in news test: ${url}`)
  })
  globalThis.fetch = fetch
  return fetch
}

async function runCalendar(payload) {
  mockNewsRequests(() => okJson(payload))
  const setNewsEvents = vi.fn()
  const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents }))
  await act(async () => {
    await result.current.fetchAutoEvents(['2330'])
  })
}

function CalendarNewsPanel() {
  const [newsEvents, setNewsEvents] = useState([OLD_FINMIND_NEWS])
  const { fetchAutoEvents } = useAutoEventCalendar({ setNewsEvents })
  return (
    <>
      <button type="button" onClick={() => fetchAutoEvents(['2330'])}>
        Refresh calendar
      </button>
      <NewsAnalysisPanel holdingCodes={['2330']} newsEvents={newsEvents} />
    </>
  )
}

function SharedCoverageNewsPanel() {
  const feed = useSharedNewsFeed({ holdings: [{ code: '2330' }], portfolioId: PORTFOLIO_ID })
  return (
    <NewsAnalysisPanel
      holdingCodes={['2330']}
      newsEvents={feed.events}
      emptyCopyByCode={feed.emptyCopyByCode}
      onLoadCoverage={feed.load}
    />
  )
}

const panel = () => (
  <NewsAnalysisPanel
    holdingCodes={['2330']}
    newsEvents={[OLD_FINMIND_NEWS]}
    filteredEvents={[OLD_FINMIND_NEWS]}
  />
)

describe('NewsAnalysisPanel · FinMind maintenance notice from the real event-calendar response', () => {
  const originalFetch = globalThis.fetch
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(Date.parse('2026-12-05T19:00:00.000Z')) // 2026-12-06(Sun) 03:00 Asia/Taipei
    __resetFinMindMaintenanceNoticeForTests()
    __resetNewsFeedRequestCacheForTests()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    globalThis.fetch = originalFetch
  })

  it('window response → exact visible notice (status role, neutral card), saved FinMind news still listed', async () => {
    expect(projection.eventCalendarFastInWindow.finmindMaintenance?.resumeAt).toBe(
      '2026-12-05T23:00:00.000Z'
    )
    await runCalendar(projection.eventCalendarFastInWindow)
    render(panel())
    const notice = screen.getByTestId('finmind-maintenance-notice')
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain(NOTICE)
    expect(notice.textContent).not.toMatch(/失敗|錯誤|逾時/)
    expect(document.body.textContent).toContain('台積電 法說會（12/4 已取得）')
  })

  it('exactly at resumeAt (2026-12-06(Sun) 07:00:00.000) the notice is already gone — no +1 ms tail', async () => {
    await runCalendar(projection.eventCalendarFastInWindow)
    render(panel())
    expect(screen.queryByTestId('finmind-maintenance-notice')).not.toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(RESUME_AT_MS - Date.now()) // the clock lands exactly on 07:00:00.000
    })
    expect(Date.now()).toBe(RESUME_AT_MS)
    expect(screen.queryByTestId('finmind-maintenance-notice')).toBeNull()
  })

  it('one millisecond before resumeAt (06:59:59.999) the notice is still shown', async () => {
    await runCalendar(projection.eventCalendarFastInWindow)
    render(panel())
    await act(async () => {
      vi.advanceTimersByTime(RESUME_AT_MS - Date.now() - 1)
    })
    expect(screen.queryByTestId('finmind-maintenance-notice')).not.toBeNull()
  })

  it('the notice is removed at resumeAt (07:00) even without a new response', async () => {
    await runCalendar(projection.eventCalendarFastInWindow)
    render(panel())
    expect(screen.queryByTestId('finmind-maintenance-notice')).not.toBeNull()
    await act(async () => {
      vi.advanceTimersByTime(RESUME_AT_MS - Date.now() + 5) // fake clock reaches 07:00:00.005
    })
    expect(screen.queryByTestId('finmind-maintenance-notice')).toBeNull()
  })

  it('the 07:00 response (no finmindMaintenance) clears it; a weekday / healthy response never shows it', async () => {
    await runCalendar(projection.eventCalendarFastInWindow)
    vi.setSystemTime(RESUME_AT_MS)
    await runCalendar(projection.eventCalendarFastAt0700)
    render(panel())
    expect(screen.queryByTestId('finmind-maintenance-notice')).toBeNull()
    expect(document.body.textContent).not.toContain('FinMind 維護中')
  })

  it('a successful markerless calendar response clears the mounted notice before resumeAt and retains saved news', async () => {
    const now = Date.now()
    const newEvent = {
      ...OLD_FINMIND_NEWS,
      id: 'finmind-news-2330-2026-12-05',
      title: '台積電 法說會更新（12/5）',
      date: '2026-12-05',
    }
    const responseBody = Promise.withResolvers()
    const readMarkerlessJson = vi.fn(() => responseBody.promise)
    const calendarResponse = vi
      .fn()
      .mockReturnValueOnce(okJson({ ...projection.eventCalendarFastInWindow, events: [] }))
      .mockReturnValueOnce({ ok: true, json: readMarkerlessJson })
    const fetch = mockNewsRequests(calendarResponse)
    render(<CalendarNewsPanel />)

    const refresh = screen.getByRole('button', { name: 'Refresh calendar' })
    await act(async () => fireEvent.click(refresh))
    expect(screen.getByTestId('finmind-maintenance-notice')).toBeVisible()
    expect(screen.getByText(OLD_FINMIND_NEWS.title)).toBeVisible()
    expect(screen.queryByText(newEvent.title)).not.toBeInTheDocument()

    await act(async () => fireEvent.click(refresh))
    try {
      expect(readMarkerlessJson).toHaveBeenCalledOnce()
      expect(screen.getByTestId('finmind-maintenance-notice')).toBeVisible()
      expect(screen.getByText(OLD_FINMIND_NEWS.title)).toBeVisible()
      expect(screen.queryByText(newEvent.title)).not.toBeInTheDocument()
    } finally {
      await act(async () => {
        responseBody.resolve({
          success: true,
          mode: 'fast',
          events: [newEvent],
          generatedAt: new Date(now).toISOString(),
        })
      })
    }
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      NEWS_FEED_URL,
      EVENT_CALENDAR_URL,
      EVENT_CALENDAR_URL,
    ])
    expect(Date.now()).toBe(now)
    expect(Date.now()).toBeLessThan(RESUME_AT_MS)
    expect(screen.getByText(newEvent.title)).toBeVisible()
    expect(screen.queryByTestId('finmind-maintenance-notice')).not.toBeInTheDocument()
    expect(screen.getByText(OLD_FINMIND_NEWS.title)).toBeVisible()
  })

  it('a successful calendar replay with unchanged events clears the mounted notice before resumeAt', async () => {
    const now = Date.now()
    const replay = {
      success: true,
      mode: 'fast',
      generatedAt: new Date(now).toISOString(),
      events: [OLD_FINMIND_NEWS],
    }
    const readReplay = vi.fn(async () => structuredClone(replay))
    const calendarResponse = vi
      .fn()
      .mockReturnValueOnce(
        okJson({
          ...replay,
          finmindMaintenance: projection.eventCalendarFastInWindow.finmindMaintenance,
        })
      )
      .mockReturnValueOnce({ ok: true, json: readReplay })
    const fetch = mockNewsRequests(calendarResponse)
    render(<CalendarNewsPanel />)

    const refresh = screen.getByRole('button', { name: 'Refresh calendar' })
    await act(async () => fireEvent.click(refresh))
    const newsPanel = screen.getByTestId('news-panel')
    expect(within(newsPanel).getByTestId('finmind-maintenance-notice')).toBeVisible()
    expect(within(newsPanel).getByText(OLD_FINMIND_NEWS.title)).toBeVisible()

    // Replay the same row and generatedAt so the event merge returns the existing state.
    await act(async () => fireEvent.click(refresh))
    expect(readReplay).toHaveBeenCalledOnce()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      NEWS_FEED_URL,
      EVENT_CALENDAR_URL,
      EVENT_CALENDAR_URL,
    ])
    expect(Date.now()).toBe(now)
    expect(now).toBeLessThan(RESUME_AT_MS)
    expect(screen.getByTestId('news-panel')).toBe(newsPanel)
    expect(within(newsPanel).queryByTestId('finmind-maintenance-notice')).not.toBeInTheDocument()
    expect(within(newsPanel).getByText(OLD_FINMIND_NEWS.title)).toBeVisible()
  })

  it('FinMind maintenance leaves the Google coverage empty-state copy and source visible', async () => {
    const fetch = mockNewsRequests(
      () => okJson({ ...projection.eventCalendarFastInWindow, events: [] }),
      () => okJson(EMPTY_GOOGLE_FEED)
    )
    await act(async () => {
      render(<SharedCoverageNewsPanel />)
    })
    expect(within(screen.getByTestId('news-layout')).getByText(GOOGLE_EMPTY_COPY)).toBeVisible()
    expect(screen.queryByTestId('finmind-maintenance-notice')).not.toBeInTheDocument()

    const { result } = renderHook(() => useAutoEventCalendar({ activePortfolioId: PORTFOLIO_ID }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([NEWS_FEED_URL, EVENT_CALENDAR_URL])
    const notice = screen.getByTestId('finmind-maintenance-notice')
    expect(notice).toBeVisible()
    expect(notice).toHaveTextContent(NOTICE)
    const stream = within(screen.getByTestId('news-layout'))
    expect(stream.getByText(GOOGLE_EMPTY_COPY)).toBeVisible()
    expect(stream.queryByText(NOTICE)).not.toBeInTheDocument()
  })

  it('Google coverage that arrives during visible FinMind maintenance still renders its empty state and source', async () => {
    const googleBody = Promise.withResolvers()
    const readGoogleJson = vi.fn(() => googleBody.promise)
    const fetch = mockNewsRequests(
      () => okJson({ ...projection.eventCalendarFastInWindow, events: [] }),
      () => ({ ok: true, json: readGoogleJson })
    )
    const { result } = renderHook(() => useAutoEventCalendar({ activePortfolioId: PORTFOLIO_ID }))
    await act(async () => {
      render(<SharedCoverageNewsPanel />)
    })
    const newsPanel = screen.getByTestId('news-panel')
    let refresh
    try {
      expect(readGoogleJson).toHaveBeenCalledOnce()
      await act(async () => {
        // The refresh shares the pending news-feed request, so wait for it after releasing JSON.
        refresh = result.current.fetchAutoEvents(['2330'])
      })
      expect(within(newsPanel).getByTestId('finmind-maintenance-notice')).toBeVisible()
      expect(within(newsPanel).queryByText(GOOGLE_EMPTY_COPY)).not.toBeInTheDocument()
    } finally {
      await act(async () => {
        googleBody.resolve(structuredClone(EMPTY_GOOGLE_FEED))
        await refresh
      })
    }

    expect(fetch.mock.calls.map(([url]) => url)).toEqual([NEWS_FEED_URL, EVENT_CALENDAR_URL])
    expect(screen.getByTestId('news-panel')).toBe(newsPanel)
    const notice = within(newsPanel).getByTestId('finmind-maintenance-notice')
    expect(notice).toBeVisible()
    expect(notice).toHaveTextContent(NOTICE)
    const stream = within(within(newsPanel).getByTestId('news-layout'))
    expect(stream.getByText(GOOGLE_EMPTY_COPY)).toBeVisible()
    expect(stream.queryByText(NOTICE)).not.toBeInTheDocument()
  })

  it('saved FinMind news keeps its publish date and an independent Google News item is listed without any maintenance wording on it', async () => {
    await runCalendar(projection.eventCalendarFastInWindow)
    const google = {
      id: 'qa-google-2330-2026-12-04',
      title: '台積電供應鏈公告（Google News QA）',
      date: '2026-12-04',
      stocks: ['2330'],
      source: 'Google News',
      canonicalSource: 'news-feed',
      recordType: 'news',
    }
    render(
      <NewsAnalysisPanel
        holdingCodes={['2330']}
        newsEvents={[OLD_FINMIND_NEWS, google]}
        filteredEvents={[OLD_FINMIND_NEWS, google]}
      />
    )
    const notice = screen.getByTestId('finmind-maintenance-notice')
    expect(notice.textContent).not.toContain('Google')
    const body = document.body.textContent
    expect(body).toContain('台積電 法說會（12/4 已取得）')
    expect(body).toContain('台積電供應鏈公告（Google News QA）')
    // the saved items keep their own publish day (12/4), nothing is re-dated to the request day (12/6)
    expect(body).toMatch(/12\/0?4/)
    expect(body).not.toMatch(/12\/0?6/)
  })

  it('a failed / non-JSON event-calendar response does not invent maintenance', async () => {
    mockNewsRequests(() => ({ ok: false, status: 503 }))
    const { result } = renderHook(() => useAutoEventCalendar({ setNewsEvents: vi.fn() }))
    await act(async () => {
      await result.current.fetchAutoEvents(['2330'])
    })
    render(panel())
    expect(screen.queryByTestId('finmind-maintenance-notice')).toBeNull()
  })
})

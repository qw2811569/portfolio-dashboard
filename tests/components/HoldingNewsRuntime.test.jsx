// @ts-check
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  HoldingNewsRuntimeHarness,
  newsHarnessHoldings,
} from '../fixtures/holdingNewsRuntimeHarness.jsx'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'
import { useAutoEventCalendar } from '../../src/hooks/useAutoEventCalendar.js'
import {
  requestSharedNewsFeed,
  sharedNewsEmptyCopy,
  sharedHoldingNewsEmptyCopy,
} from '../../src/lib/sharedNewsFeed.js'
import {
  buildIndustryNewsItemsFromNewsEvents,
  selectNewsFeedEventSource,
} from '../../src/lib/holdingIndustryNews.js'

vi.setConfig({ testTimeout: 30000 })

const cap = '系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。'
const fallback = '這一版沒有 台積電 的產業新聞。'
const response = (data) => ({ ok: true, json: async () => data })
const payload = (rows = { 2330: { emptyReason: 'cap-truncated' } }, items = [], mode = 'off') => ({
  items,
  qualityPolicyMode: mode,
  coverage: { byStock: rows },
  collectedAt: '2026-10-12T08:00:00Z',
})
const article = (code = '2454', date = '2026-10-12') => ({
  title: `${code} 真新聞`,
  link: `https://example.test/${code}`,
  pubDate: `${date}T08:00:00+08:00`,
  relatedStocks: [{ code }],
  source: '公開資訊觀測站',
})
let feed
function stubFeed(fn) {
  feed = vi.fn(fn)
  vi.stubGlobal(
    'fetch',
    vi.fn((url) =>
      String(url).includes('/api/news-feed')
        ? feed(url)
        : Promise.resolve(response({ prices: {}, items: [], events: [] }))
    )
  )
}
async function open(code = '2330') {
  fireEvent.click(
    await screen.findByTestId(`holdings-glance-spectrum-bar-${code}`, {}, { timeout: 20000 })
  )
  await screen.findByTestId('holding-detail-pane-desktop')
}
function close() {
  fireEvent.click(screen.getByTestId('holding-detail-pane-close-top'))
}
async function settle() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  // Match the fixed article/coverage fixtures; keep async timers real.
  vi.setSystemTime(new Date('2026-10-12T12:00:00+08:00'))
  __resetNewsFeedRequestCacheForTests()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/portfolio/me/holdings')
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('1128 composer → context → 持倉真入口 → drawer', () => {
  it.each([
    [{ 2330: { emptyReason: 'cap-truncated' } }, cap],
    [
      { 2330: { emptyReason: 'future-reason' } },
      '新聞蒐集狀態未知，暫時無法確認 2330 是否有相關新聞。',
    ],
    [
      { 2330: { emptyReason: 'window-filtered-out' } },
      '系統找到 2330 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。',
    ],
    [null, fallback],
    [{}, fallback],
    [{ 2454: { emptyReason: 'cap-truncated' } }, fallback],
    [{ 2330: {} }, fallback],
    [
      {
        ' 2330': { emptyReason: 'cap-truncated' },
        '2330 ': { emptyReason: 'window-filtered-out' },
      },
      '2330 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。',
    ],
    [
      {
        '2330 ': { emptyReason: 'window-filtered-out' },
        ' 2330': { emptyReason: 'cap-truncated' },
      },
      '2330 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。',
    ],
    [
      { ' 2330': { emptyReason: 'window-filtered-out' }, 2330: { emptyReason: 'cap-truncated' } },
      cap,
    ],
    [
      { 2330: { emptyReason: 'cap-truncated' }, ' 2330': { emptyReason: 'window-filtered-out' } },
      cap,
    ],
  ])('projects literal copy from fetched rows %j', async (rows, expected) => {
    stubFeed(async () => response(payload(rows)))
    render(<HoldingNewsRuntimeHarness />)
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(expected)
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
    expect(feed).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('台積電 CoWoS 產能續擴，供應鏈接單能見度再往上修')).toBeNull()
  })
  it('handles excluded instruments without a dossier reason', async () => {
    stubFeed(async () => response(payload({ '0050': { emptyReason: 'instrument-excluded' } })))
    render(<HoldingNewsRuntimeHarness />)
    await open('0050')
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(
      '0050 是 ETF / 權證 / 指數，目前不在新聞蒐集名單。'
    )
  })
  it('loads this stock even when global news exists, and shows actual news when present', async () => {
    stubFeed(async () => response(payload(undefined, [article()])))
    render(<HoldingNewsRuntimeHarness />)
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
    close()
    await open('2454')
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent('2454 真新聞')
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
  })
  it('does not borrow B coverage for A items, even with identical key/timestamps', async () => {
    stubFeed(async () =>
      response(
        payload(
          {},
          [{ ...article('2330'), qualityTier: 'hard', qualityPolicyMode: 'enforce' }],
          'enforce'
        )
      )
    )
    const a = await requestSharedNewsFeed(['2330', '2454', '0050'], 'enforce', 'me')
    feed.mockImplementation(async () => response(payload(undefined, [], 'enforce')))
    render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" newsEvents={a.events} />)
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
  })
  it('cache hit adds zero fetch, rerender and TTL expiry add zero; reopen evaluates expired cache', async () => {
    let now = Date.parse('2026-10-12T08:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    stubFeed(async () => response(payload()))
    const view = render(<HoldingNewsRuntimeHarness />)
    await open()
    await settle()
    for (let n = 0; n < 4; n++) {
      view.rerender(<HoldingNewsRuntimeHarness />)
      await settle()
    }
    expect(feed).toHaveBeenCalledTimes(1)
    close()
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(1)
    now += 60001
    view.rerender(<HoldingNewsRuntimeHarness />)
    await settle()
    expect(feed).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
    close()
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(2)
  })
  it('TTL zero retains active sentence and allows at most one fetch per reopen', async () => {
    stubFeed(async () => response(payload(undefined, [], 'enforce')))
    const view = render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" />)
    await open()
    await settle()
    for (let n = 0; n < 3; n++) {
      view.rerender(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" />)
      await settle()
    }
    expect(feed).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
    close()
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(2)
  })
  it('pending consumers share one fetch, and pending state is state-only', async () => {
    let resolve
    stubFeed(
      () =>
        new Promise((done) => {
          resolve = done
        })
    )
    render(<HoldingNewsRuntimeHarness />)
    await open()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
    let other
    await act(async () => {
      other = requestSharedNewsFeed(['2454', '0050', '2330'], 'off', 'me')
    })
    expect(feed).toHaveBeenCalledTimes(1)
    await act(async () => {
      resolve(response(payload()))
      await other
    })
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  })
  it('rejects late response across portfolio/quality changes and unmount', async () => {
    const resolvers = []
    stubFeed(() => new Promise((done) => resolvers.push(done)))
    const view = render(<HoldingNewsRuntimeHarness />)
    await open()
    view.rerender(<HoldingNewsRuntimeHarness portfolioId="other" qualityPolicyMode="enforce" />)
    await settle()
    expect(feed).toHaveBeenCalledTimes(2)
    await act(async () => {
      resolvers[0](response(payload()))
      await Promise.resolve()
    })
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
    await act(async () => {
      resolvers[1](response(payload({ 2330: { emptyReason: 'future-reason' } }, [], 'enforce')))
      await Promise.resolve()
    })
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(
      '新聞蒐集狀態未知，暫時無法確認 2330 是否有相關新聞。'
    )
    close()
    await open()
    await settle()
    view.unmount()
    await act(async () => {
      resolvers[2](response(payload()))
      await Promise.resolve()
    })
    expect(screen.queryByTestId('industry-news-card')).toBeNull()
  })
  it('clears stale reason after failed refresh and respects 15s error cache', async () => {
    let now = Date.parse('2026-10-12T08:00:00Z')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    stubFeed(async () => response(payload()))
    render(<HoldingNewsRuntimeHarness />)
    await open()
    await settle()
    close()
    now += 60001
    feed.mockRejectedValue(new Error('offline'))
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
    close()
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(2)
    close()
    now += 15001
    await open()
    await settle()
    expect(feed).toHaveBeenCalledTimes(3)
  })
})

describe('1128 source and consumer boundaries', () => {
  it('keeps preview out of the composer event stream, independent of card date filtering', async () => {
    stubFeed(async () => response(payload()))
    let actual
    const onData = (data) => {
      actual = data
    }
    render(<HoldingNewsRuntimeHarness onData={onData} />)
    await open()
    await settle()
    expect(actual.holdingsTable.newsEvents.map((row) => row.title)).not.toContain(
      '台積電 CoWoS 產能續擴，供應鏈接單能見度再往上修'
    )
    expect(actual.holdingsTable.newsEvents).toEqual([])
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  })
  it('does not block this stock because another stock has old feed provenance', async () => {
    stubFeed(async () => response(payload({}, [article('2454', '2026-09-01')], 'enforce')))
    const a = await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
    feed.mockImplementation(async () => response(payload(undefined, [], 'enforce')))
    render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" newsEvents={a.events} />)
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  })
  it('shared success refreshes items and sentences atomically; failure clears reason', async () => {
    stubFeed(async () => response(payload(undefined, [], 'enforce')))
    render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" />)
    await open()
    await settle()
    feed.mockImplementation(async () => response(payload(undefined, [article('2330')], 'enforce')))
    await act(async () => {
      await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
    })
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent('2330 真新聞')
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
    feed.mockRejectedValue(new Error('offline'))
    await act(async () => {
      await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
    })
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
  })
  it('switches stock while pending, sharing one request without wrong-stock copy', async () => {
    let done
    stubFeed(
      () =>
        new Promise((resolve) => {
          done = resolve
        })
    )
    render(<HoldingNewsRuntimeHarness />)
    await open()
    close()
    await open('0050')
    expect(feed).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(
      '這一版沒有 元大台灣50 的產業新聞。'
    )
    await act(async () => {
      done(
        response(
          payload({
            2330: { emptyReason: 'cap-truncated' },
            '0050': { emptyReason: 'instrument-excluded' },
          })
        )
      )
      await Promise.resolve()
    })
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(
      '0050 是 ETF / 權證 / 指數，目前不在新聞蒐集名單。'
    )
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
  })
  it('canonicalizes code sets and isolates quality identities', async () => {
    stubFeed(async () => response(payload(undefined, [], 'shadow')))
    await requestSharedNewsFeed([' 2330', '0050', '2330', '2454'], 'shadow', 'me')
    await requestSharedNewsFeed(['0050', '2330', '2454'], 'off', 'me')
    expect(feed).toHaveBeenCalledTimes(2)
    expect(new URL(feed.mock.calls[0][0], 'http://localhost').searchParams.get('codes')).toBe(
      '0050,2330,2454'
    )
  })
})

it('learns server quality mode on the real composer path without a caller-supplied mode', async () => {
  stubFeed(async () => response(payload(undefined, [], 'enforce')))
  const view = render(<HoldingNewsRuntimeHarness qualityPolicyMode={null} />)
  await open()
  await settle()
  expect(feed).toHaveBeenCalledTimes(2)
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  view.rerender(<HoldingNewsRuntimeHarness qualityPolicyMode={null} />)
  await settle()
  expect(feed).toHaveBeenCalledTimes(2)
})

it('auto-events and the composer share the actual pending news-feed request', async () => {
  const resolvers = []
  stubFeed(() => new Promise((done) => resolvers.push(done)))
  const auto = renderHook(() =>
    useAutoEventCalendar({ activePortfolioId: 'me', setNewsEvents: () => {} })
  )
  render(<HoldingNewsRuntimeHarness />)
  await open()
  let pendingAuto
  await act(async () => {
    pendingAuto = auto.result.current.fetchAutoEvents(['2330', '0050', '2454'])
  })
  expect(feed).toHaveBeenCalledTimes(1)
  await act(async () => {
    for (const done of resolvers) done(response(payload()))
    await pendingAuto
  })
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
})

it('new expired demand retires its old sentence until the fresh payload resolves', async () => {
  let now = Date.parse('2026-10-12T08:00:00Z')
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  stubFeed(async () => response(payload()))
  render(<HoldingNewsRuntimeHarness />)
  await open()
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  close()
  now += 60001
  let done
  feed.mockImplementation(
    () =>
      new Promise((resolve) => {
        done = resolve
      })
  )
  await open()
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
  await act(async () => {
    done(response(payload()))
    await Promise.resolve()
  })
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
})

it('concurrent distinct quality modes do not reuse another mode pending payload', async () => {
  const resolvers = []
  stubFeed(() => new Promise((done) => resolvers.push(done)))
  const off = requestSharedNewsFeed(['2330'], 'off', 'me')
  const enforce = requestSharedNewsFeed(['2330'], 'enforce', 'me')
  expect(feed).toHaveBeenCalledTimes(2)
  for (const done of resolvers) done(response(payload()))
  await Promise.all([off, enforce])
})

it('rejects stale active snapshot on the first commit of a new identity', async () => {
  stubFeed(async () => response(payload()))
  const committed = []
  const onData = (data) =>
    committed.push({
      portfolio: data.holdingsTable.portfolioId,
      copy: data.holdingsTable.emptyCopy,
    })
  const view = render(<HoldingNewsRuntimeHarness onData={onData} />)
  await open()
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
  let done
  feed.mockImplementation(
    () =>
      new Promise((resolve) => {
        done = resolve
      })
  )
  view.rerender(<HoldingNewsRuntimeHarness portfolioId="other" onData={onData} />)
  await settle()
  const switched = committed.filter((row) => row.portfolio === 'other')
  expect(switched.length).toBeGreaterThan(0)
  expect(switched.map((row) => row.copy)).toEqual(switched.map(() => null))
  await act(async () => {
    done(response(payload()))
    await Promise.resolve()
  })
})

it('preserves user tracking/review state while adopting fresh feed source fields', async () => {
  stubFeed(async () => response(payload(undefined, [article('2454')], 'enforce')))
  const a = await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
  const persisted = a.events.map((event) => ({
    ...event,
    status: 'tracking',
    trackingStart: '2026/10/12',
    exitDate: '2026/10/12',
    reviewDate: '2026/10/12',
    actual: 'up',
    actualNote: '原登錄',
    lessons: '原回顧',
    correct: false,
    priceAtEvent: { 2454: 1100 },
    priceAtExit: { 2454: 1200 },
    eventDate: '2026/10/08',
    priceHistory: [{ date: '2026/10/08', prices: { 2454: 1090 } }],
    relatedThesisIds: ['thesis-2454-a'],
    pillarImpact: 'supports',
    customOwnerState: { note: '不覆寫' },
    stockOutcomes: [{ code: '2454', actual: 'up', predicted: 'neutral', changePct: 1 }],
  }))
  let actual
  const onData = (data) => {
    actual = data
  }
  render(
    <HoldingNewsRuntimeHarness qualityPolicyMode="enforce" newsEvents={persisted} onData={onData} />
  )
  feed.mockImplementation(async () =>
    response(payload(undefined, [{ ...article('2454'), title: '2454 修訂真新聞' }], 'enforce'))
  )
  await act(async () => {
    await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
  })
  const merged = actual.holdingsTable.newsEvents.find((row) => row.id === persisted[0].id)
  expect(merged).toMatchObject({
    status: 'tracking',
    trackingStart: '2026/10/12',
    exitDate: '2026/10/12',
    reviewDate: '2026/10/12',
    actual: 'up',
    actualNote: '原登錄',
    lessons: '原回顧',
    correct: false,
    priceAtEvent: { 2454: 1100 },
    priceAtExit: { 2454: 1200 },
    title: '2454 真新聞',
    eventDate: '2026/10/08',
    priceHistory: [{ date: '2026/10/08', prices: { 2454: 1090 } }],
    relatedThesisIds: ['thesis-2454-a'],
    pillarImpact: 'supports',
    customOwnerState: { note: '不覆寫' },
    stockOutcomes: [{ code: '2454', actual: 'up', predicted: 'neutral', changePct: 1 }],
  })
  expect(merged.newsFeedSource.title).toBe('2454 修訂真新聞')
  expect(merged.newsFeedSource.pubDate).toBe('2026-10-12T08:00:00+08:00')
  expect(merged.newsFeedProvenance).not.toBe(persisted[0].newsFeedProvenance)
  await open('2454')
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent('2454 修訂真新聞')
})

it('does not request extra feed for a nonempty stock drawer with TTL zero', async () => {
  stubFeed(async () => response(payload(undefined, [article('2454')], 'enforce')))
  render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" />)
  await open('2330')
  await settle()
  expect(feed).toHaveBeenCalledTimes(1)
  close()
  await open('2454')
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
  expect(feed).toHaveBeenCalledTimes(1)
})

it('information entry requests composer coverage and renders the literal sentence', async () => {
  window.history.replaceState({}, '', '/portfolio/me/news?holding=2330')
  stubFeed(async () => response(payload()))
  let actual
  render(<HoldingNewsRuntimeHarness tab="news" onData={(data) => (actual = data)} />)
  await screen.findByTestId('news-panel', {}, { timeout: 20000 })
  await settle()
  expect(feed).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('news-panel')).toHaveTextContent(cap)
  expect(actual.news.emptyCopyByCode['2330']).toBe(cap)
  await act(async () => {
    await requestSharedNewsFeed(['0050', '2330', '2454'], 'off', 'me')
  })
  expect(feed).toHaveBeenCalledTimes(1)
})

it('drawer demand uses the same dossier display name as the visible card', async () => {
  stubFeed(async () => response(payload()))
  render(
    <HoldingNewsRuntimeHarness
      holdings={[{ code: ' 2330 ', name: ' ', qty: 1, cost: 900, price: 950, value: 950 }]}
      holdingDossiers={[{ code: '2330', name: '別名' }]}
      newsEvents={[
        {
          id: 'manual',
          date: '2026-10-12',
          eventDate: '2026-10-12',
          title: '別名研究消息',
          relatedStocks: [{ name: '別名' }],
          recordType: 'news',
        },
      ]}
    />
  )
  await open('2330')
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
  expect(feed).toHaveBeenCalledTimes(0)
})

it('clears the pending identity when source projection rejects', async () => {
  stubFeed(async () =>
    response({
      items: [{ id: Symbol('bad'), pubDate: '2026-10-12', relatedStocks: [{ code: '2330' }] }],
      qualityPolicyMode: 'enforce',
    })
  )
  await expect(requestSharedNewsFeed(['2330'], 'enforce', 'me')).rejects.toThrow()
  feed.mockImplementation(async () => response(payload(undefined, [], 'enforce')))
  const retry = requestSharedNewsFeed(['2330'], 'enforce', 'me').catch(() => null)
  expect(feed).toHaveBeenCalledTimes(2)
  expect((await retry).events).toEqual([])
})

it('component demand callback returns no raw collection payload', async () => {
  stubFeed(async () => response(payload()))
  let actual
  const onData = (data) => {
    actual = data
  }
  render(<HoldingNewsRuntimeHarness onData={onData} />)
  await settle()
  let returned
  await act(async () => {
    returned = await actual.news.onLoadCoverage()
  })
  expect(returned).toBeUndefined()
  expect(feed).toHaveBeenCalledTimes(1)
})

it('source closure includes title/name relevance even when the feed has no stock bindings', async () => {
  stubFeed(async () =>
    response(
      payload(
        {},
        [
          {
            title: '台積電產業消息',
            pubDate: '2026-10-12T08:00:00+08:00',
            qualityTier: 'hard',
            qualityPolicyMode: 'enforce',
            marketContext: true,
            relatedStocks: [],
          },
        ],
        'enforce'
      )
    )
  )
  const a = await requestSharedNewsFeed(['0050', '2330', '2454'], 'enforce', 'me')
  feed.mockImplementation(async () => response(payload(undefined, [], 'enforce')))
  render(<HoldingNewsRuntimeHarness qualityPolicyMode="enforce" newsEvents={a.events} />)
  await open()
  await settle()
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
  expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
})

it('non-feed historical news does not suppress current feed coverage', async () => {
  stubFeed(async () => response(payload()))
  render(
    <HoldingNewsRuntimeHarness
      newsEvents={[
        {
          id: 'manual-2330-old',
          date: '2026-09-01',
          eventDate: '2026-09-01',
          pubDate: '2026-09-01T08:00:00+08:00',
          title: '台積電 舊研究消息',
          relatedStocks: [{ code: '2330', name: '台積電' }],
          recordType: 'news',
        },
      ]}
    />
  )
  await open()
  await settle()
  expect(feed).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
})

const invalidNestedSourceRecord = () => ({
  id: 'news-feed-owner',
  title: '2454 owner 紀錄',
  date: '2026-09-01',
  canonicalSource: 'news-feed',
  recordType: 'news',
  relatedStocks: [{ code: '2454' }],
  newsFeedProvenance: 'p-1',
  newsFeedSource: {
    id: 'news-feed-other',
    date: '2026-10-12T08:00:00+08:00',
    pubDate: '2026-10-12T08:00:00+08:00',
    title: '2454 不屬於這筆紀錄的來源',
    canonicalSource: 'news-feed',
    recordType: 'news',
    relatedStocks: [{ code: '2454' }],
    newsFeedProvenance: 'p-1',
  },
})

it('rejects nested source with mismatched owner id on the card', () => {
  const record = invalidNestedSourceRecord()
  expect(selectNewsFeedEventSource(record)).toBeNull()
  expect(
    buildIndustryNewsItemsFromNewsEvents({
      stockCode: '2454',
      stockName: '聯發科',
      newsEvents: [record],
    })
  ).toEqual([])
})

it('invalid nested source cannot grant an unrelated coverage sentence', () => {
  const snapshot = {
    payload: {
      error: null,
      metadata: { coverage: { byStock: { 2330: { emptyReason: 'cap-truncated' } } } },
    },
    events: [],
    provenance: 'p-1',
  }
  expect(
    sharedNewsEmptyCopy(snapshot, [invalidNestedSourceRecord()], ['2330', '2454'], {
      2330: '台積電',
      2454: '聯發科',
    })
  ).toEqual({})
})

it('undated source without collection date is not projected as today', async () => {
  stubFeed(async () =>
    response({
      ...payload(
        {},
        [
          {
            title: '2330 無日期新聞',
            link: 'https://example.test/undated',
            relatedStocks: [{ code: '2330' }],
          },
        ],
        'enforce'
      ),
      collectedAt: null,
    })
  )
  const snapshot = await requestSharedNewsFeed(['2330'], 'enforce', 'undated-source')
  expect(snapshot.events).toEqual([])
})

const historicalFeedEvent = (overrides = {}) => ({
  id: 'news-feed-history',
  canonicalSource: 'news-feed',
  recordType: 'news',
  title: '2330 歷史新聞',
  pubDate: '2026-09-01T08:00:00+08:00',
  relatedStocks: [{ code: '2330' }],
  source: '公開資訊觀測站',
  newsFeedProvenance: 'previous-session:1',
  status: 'tracking',
  actualNote: '保留 owner 登錄',
  ...overrides,
})

describe('1128 drawer-only historical coverage', () => {
  it('a member of the current snapshot still requires its original provenance', () => {
    const event = historicalFeedEvent()
    const snapshot = {
      payload: { metadata: { coverage: { byStock: { 2330: { emptyReason: 'cap-truncated' } } } } },
      events: [event],
      provenance: 'different',
    }
    expect(
      sharedHoldingNewsEmptyCopy(
        snapshot,
        [event],
        ['2330'],
        { 2330: '台積電' },
        new Date('2026-10-12T12:00:00+08:00')
      )
    ).toEqual({})
  })
  it.each([
    [{ 2330: { emptyReason: 'no-google-results' } }, 'Google 新聞沒有找到 2330 的近期內容。'],
    [
      { 2330: { emptyReason: 'future-reason' } },
      '新聞蒐集狀態未知，暫時無法確認 2330 是否有相關新聞。',
    ],
    [
      {
        ' 2330': { emptyReason: 'cap-truncated' },
        '2330 ': { emptyReason: 'window-filtered-out' },
      },
      '2330 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。',
    ],
    [{}, fallback],
  ])('historical exception preserves fetched authority for %j', async (rows, expected) => {
    stubFeed(async () => response(payload(rows)))
    render(<HoldingNewsRuntimeHarness newsEvents={[historicalFeedEvent()]} />)
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(expected)
    expect(feed).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['old session -41', {}, cap],
    ['legacy without provenance -41', { newsFeedProvenance: undefined }, cap],
    ['-9 boundary', { pubDate: '2026-10-03T08:00:00+08:00' }, cap],
    [
      '-8 stays in window',
      { pubDate: '2026-10-04', qualityTier: 'hard', qualityPolicyMode: 'enforce' },
      fallback,
    ],
    ['future +9', { pubDate: '2026-10-21' }, fallback],
    ['missing date', { pubDate: undefined }, fallback],
    ['invalid date', { pubDate: 'unknown' }, fallback],
    ['empty title', { title: '' }, fallback],
    [
      'filtered quality is not historical proof',
      { qualityTier: 'hard', qualityPolicyMode: 'enforce' },
      fallback,
    ],
    ['display name only', { title: '產業消息', relatedStocks: [{ name: '台積電' }] }, cap],
    ['title only', { title: '台積電 產業消息', relatedStocks: [] }, cap],
  ])(
    '%s uses fetched coverage without rewriting the persisted record',
    async (_, changes, expected) => {
      const persisted = [historicalFeedEvent(changes)]
      const before = structuredClone(persisted)
      let actual
      stubFeed(async () => response(payload()))
      render(
        <HoldingNewsRuntimeHarness newsEvents={persisted} onData={(data) => (actual = data)} />
      )
      await open()
      await settle()
      expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
      expect(screen.getByTestId('industry-news-card')).toHaveTextContent(expected)
      expect(actual.holdingsTable.newsEvents).toEqual(before)
      expect(persisted).toEqual(before)
      expect(feed).toHaveBeenCalledTimes(1)
      expect(actual.news.emptyCopyByCode['2330']).toBeUndefined()
    }
  )

  it('same-session A -41 plus B cap keeps history and current B items', async () => {
    stubFeed(async () => response(payload({}, [article('2330', '2026-09-01')], 'enforce')))
    const a = await requestSharedNewsFeed(['2330', '2454', '0050'], 'enforce', 'me')
    feed.mockImplementation(async () => response(payload(undefined, [article('2454')], 'enforce')))
    let actual
    render(
      <HoldingNewsRuntimeHarness
        qualityPolicyMode="enforce"
        newsEvents={a.events}
        onData={(data) => (actual = data)}
      />
    )
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
    expect(actual.holdingsTable.newsEvents).toContain(a.events[0])
    expect(actual.holdingsTable.newsEvents).toHaveLength(2)
    expect(feed).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['old owner with in-window source', '2026-09-01', '2026-10-12', fallback],
    ['in-window owner with old source', '2026-10-12', '2026-09-01', cap],
  ])('%s uses the selected source date', async (_, ownerDate, sourceDate, expected) => {
    const source = historicalFeedEvent({
      pubDate: sourceDate,
      qualityTier: 'hard',
      qualityPolicyMode: 'off',
    })
    // Keep the source invisible in the window without making its older counterpart invalid.
    if (expected === fallback) source.qualityPolicyMode = 'enforce'
    const owner = {
      ...source,
      pubDate: ownerDate,
      date: ownerDate,
      qualityTier: '',
      qualityPolicyMode: 'off',
      newsFeedSource: source,
    }
    stubFeed(async () => response(payload()))
    render(<HoldingNewsRuntimeHarness newsEvents={[owner]} />)
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(expected)
  })

  it('malformed nested source blocks every code on the real drawer path', async () => {
    stubFeed(async () => response(payload()))
    render(
      <HoldingNewsRuntimeHarness
        newsEvents={[historicalFeedEvent(), invalidNestedSourceRecord()]}
      />
    )
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent(fallback)
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
  })

  it.each([
    [
      'in-window filtered source',
      { pubDate: '2026-10-12', qualityTier: 'hard', qualityPolicyMode: 'enforce' },
      { pubDate: '2026-09-01' },
      fallback,
    ],
    ['old legal source', { pubDate: '2026-09-01' }, { pubDate: '2026-10-12' }, cap],
  ])(
    'uses the first selected source for %s even when it carries another source',
    async (_, sourceFields, innerFields, expected) => {
      const source = {
        ...historicalFeedEvent(sourceFields),
        newsFeedSource: historicalFeedEvent(innerFields),
      }
      const history = [{ ...historicalFeedEvent(), newsFeedSource: source }]
      const before = structuredClone(history)
      stubFeed(async () => response(payload()))
      let actual
      render(<HoldingNewsRuntimeHarness newsEvents={history} onData={(data) => (actual = data)} />)
      await open()
      await settle()
      expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
      expect(screen.getByTestId('industry-news-card')).toHaveTextContent(expected)
      expect(actual.holdingsTable.newsEvents).toEqual(before)
      expect(feed).toHaveBeenCalledTimes(1)
    }
  )

  it.each([false, true])(
    'same-title -9/in-window rows are order independent (reverse=%s)',
    async (reverse) => {
      const old = historicalFeedEvent({ title: '台積電 同標題', pubDate: '2026-10-03' })
      const current = historicalFeedEvent({
        id: 'news-feed-current',
        title: old.title,
        pubDate: '2026-10-12',
      })
      const persisted = reverse ? [current, old, old] : [old, old, current]
      stubFeed(async () => response(payload()))
      let actual
      render(
        <HoldingNewsRuntimeHarness newsEvents={persisted} onData={(data) => (actual = data)} />
      )
      await act(async () => {
        await actual.news.onLoadCoverage()
      })
      await open()
      await settle()
      const card = screen.getByTestId('industry-news-card')
      expect(card).toHaveAttribute('data-state', 'ready')
      expect(card).toHaveTextContent('台積電 同標題')
      expect(card).not.toHaveTextContent(cap)
      expect(actual.holdingsTable.emptyCopy).toBeNull()
      const items = buildIndustryNewsItemsFromNewsEvents({
        stockCode: '2330',
        stockName: '台積電',
        newsEvents: actual.holdingsTable.newsEvents,
      })
      expect(items.map(({ title, date }) => ({ title, date }))).toEqual([
        { title: '台積電 同標題', date: '2026-10-12' },
      ])
      expect(feed).toHaveBeenCalledTimes(1)
    }
  )

  it.each([false, true])(
    'information stream retains strict projection (filteredEvents=%s)',
    async (filtered) => {
      const history = [historicalFeedEvent()]
      const filteredEvents = filtered
        ? [{ id: 'manual-2454', title: '聯發科 研究', date: '2026-10-12', stocks: ['聯發科 2454'] }]
        : []
      stubFeed(async () => response(payload()))
      let actual
      const view = render(
        <HoldingNewsRuntimeHarness
          newsEvents={history}
          filteredEvents={filteredEvents}
          onData={(data) => (actual = data)}
        />
      )
      await open()
      await settle()
      expect(screen.getByTestId('industry-news-card')).toHaveTextContent(cap)
      close()
      window.history.replaceState({}, '', '/portfolio/me/news?holding=2330')
      view.rerender(
        <HoldingNewsRuntimeHarness
          tab="news"
          newsEvents={history}
          filteredEvents={filteredEvents}
          onData={(data) => (actual = data)}
        />
      )
      const panel = await screen.findByTestId('news-panel', {}, { timeout: 20000 })
      await settle()
      if (filtered) expect(panel).toHaveTextContent('目前沒有持倉相關新聞。')
      expect(panel).not.toHaveTextContent(cap)
      expect(actual.news.emptyCopyByCode['2330']).toBeUndefined()
      expect(feed).toHaveBeenCalledTimes(1)
    }
  )

  it('projection before Taipei midnight never overrides ready card after midnight', async () => {
    vi.setSystemTime(new Date('2026-10-12T23:59:59+08:00'))
    const history = [historicalFeedEvent({ pubDate: '2026-10-21', title: '2330 未來消息' })]
    stubFeed(async () => response(payload()))
    let actual
    render(<HoldingNewsRuntimeHarness newsEvents={history} onData={(data) => (actual = data)} />)
    await act(async () => {
      await actual.news.onLoadCoverage()
    })
    expect(actual.holdingsTable.emptyCopy).toBeNull()
    vi.setSystemTime(new Date('2026-10-13T00:00:01+08:00'))
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByTestId('industry-news-card')).toHaveTextContent('2330 未來消息')
    expect(screen.getByTestId('industry-news-card')).not.toHaveTextContent(cap)
    expect(feed).toHaveBeenCalledTimes(1)
  })

  it('-8 at projection time still blocks coverage when the card mounts after Taipei midnight', async () => {
    vi.setSystemTime(new Date('2026-10-12T23:59:59+08:00'))
    const history = [historicalFeedEvent({ pubDate: '2026-10-04T08:00:00+08:00' })]
    stubFeed(async () => response(payload()))
    let actual
    render(<HoldingNewsRuntimeHarness newsEvents={history} onData={(data) => (actual = data)} />)
    await act(async () => {
      await actual.news.onLoadCoverage()
    })
    vi.setSystemTime(new Date('2026-10-13T00:00:01+08:00'))
    await open()
    await settle()
    const card = screen.getByTestId('industry-news-card')
    expect(card).toHaveAttribute('data-state', 'empty')
    expect(card).toHaveTextContent(fallback)
    expect(card).not.toHaveTextContent(cap)
    expect(feed).toHaveBeenCalledTimes(1)
  })

  it('ready card memo hides a non-null copy computed after Taipei midnight', async () => {
    vi.setSystemTime(new Date('2026-10-12T23:59:59+08:00'))
    const history = [
      historicalFeedEvent({ pubDate: '2026-10-04T08:00:00+08:00', title: '台積電 邊界消息' }),
    ]
    stubFeed(async () => response(payload()))
    let actual
    const view = render(
      <HoldingNewsRuntimeHarness newsEvents={history} onData={(data) => (actual = data)} />
    )
    await act(async () => {
      await actual.news.onLoadCoverage()
    })
    await open()
    await settle()
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(actual.holdingsTable.emptyCopy).toBeNull()
    vi.setSystemTime(new Date('2026-10-13T00:00:01+08:00'))
    // A new holdings identity refreshes the projection; the card retains its earlier items memo.
    view.rerender(
      <HoldingNewsRuntimeHarness
        newsEvents={history}
        holdings={newsHarnessHoldings.map((row) => ({ ...row }))}
        onData={(data) => (actual = data)}
      />
    )
    await settle()
    expect(actual.holdingsTable.emptyCopy).toBe(cap)
    const card = screen.getByTestId('industry-news-card')
    expect(card).toHaveAttribute('data-state', 'ready')
    expect(card).toHaveTextContent('台積電 邊界消息')
    expect(card).not.toHaveTextContent(cap)
    expect(feed).toHaveBeenCalledTimes(1)
  })
})

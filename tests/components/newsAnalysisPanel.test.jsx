// @vitest-environment jsdom

import fs from 'node:fs'
import path from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, act, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

// #1084 whole-chain witness (Codex R6 on #1111): the legacy stored artifact goes
// through the real `api/news-feed` handler, and *its* payload is what the panel
// fetches — no hand-written "already normalized" API fixture in between.
const newsFeedStoreMock = vi.hoisted(() => ({ readNewsFeed: vi.fn(), headNewsFeed: vi.fn() }))
vi.mock('../../api/_lib/news-feed-store.js', () => newsFeedStoreMock)

async function runNewsFeedHandler(storedFeed, query) {
  newsFeedStoreMock.readNewsFeed.mockResolvedValue(storedFeed)
  // The handler degrades to `blob-token-missing` without a token; give it one
  // for the duration of the call only.
  vi.stubEnv('PUB_BLOB_READ_WRITE_TOKEN', 'whole-chain-test-token')
  const res = {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
  try {
    const { default: handler } = await import('../../api/news-feed.js')
    await handler({ method: 'GET', query }, res)
  } finally {
    vi.unstubAllEnvs()
  }
  if (res.statusCode !== 200) throw new Error(`news-feed handler returned ${res.statusCode}`)
  if (res.payload?.degradedReason)
    throw new Error(`news-feed handler degraded: ${res.payload.degradedReason}`)
  return res.payload
}
import {
  __resetNewsFeedRequestCacheForTests,
  NewsAnalysisPanel,
} from '../../src/components/news/NewsPanel.jsx'
import { NewsFeedSection } from '../../src/components/news/NewsFeedSection.jsx'
import { getDailyPromptNewsKey } from '../../src/lib/dailyPromptEventSelector.js'
import { InformationEventDrawer } from '../../src/components/news/InformationEventDrawer.jsx'
import {
  __resetBodyLockForTests,
  OverlayPortal,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import {
  INFORMATION_TIMELINE_LANES,
  buildTimelineEvents,
  CANONICAL_INFORMATION_TIMELINE_LANES,
} from '../../src/lib/newsTimelineHelpers.js'
import { extractEventPrimaryStockCode } from '../../src/lib/eventUtils.js'
import { newsEmptyCopyByCodeFromCoverage } from '../../src/lib/newsEmptyReasonCopy.js'
import { InformationTimelineMobile } from '../../src/components/news/NewsTimelineViews.jsx'

const originalMatchMedia = window.matchMedia
const cssSource = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8')

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function buildDrawerEvent(overrides = {}) {
  return {
    id: 'evt-stacked',
    lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
    laneCode: 'news',
    dayOffset: 0,
    time: 13.5,
    title: '台積電 Q1 法說會',
    source: '公開資訊觀測站',
    stockCodes: ['2330'],
    impact: 'high',
    ...overrides,
  }
}

function StackedOverlay() {
  return (
    <OverlayPortal id="information-stacked-overlay" kind="blocking">
      <div data-testid="information-stacked-overlay">stacked</div>
    </OverlayPortal>
  )
}

function InformationDrawerStackHarness({ drawerOpen = true, overlayOpen = false }) {
  return (
    <OverlayProvider>
      {drawerOpen ? <InformationEventDrawer event={buildDrawerEvent()} /> : null}
      {overlayOpen ? <StackedOverlay /> : null}
    </OverlayProvider>
  )
}

function buildProps(overrides = {}) {
  return {
    newsEvents: [],
    reviewingEvent: null,
    reviewForm: { note: '' },
    setReviewForm: vi.fn(),
    submitReview: vi.fn(),
    cancelReview: vi.fn(),
    setExpandedNews: vi.fn(),
    expandedNews: null,
    setReviewingEvent: vi.fn(),
    createDefaultReviewForm: () => ({ note: '' }),
    operatingContext: null,
    onNavigateDaily: vi.fn(),
    holdingCodes: [],
    ...overrides,
  }
}

const MOCK_NEWS_ITEMS = [
  {
    title: '台積電法說會釋出樂觀展望',
    description: '供應鏈認為第二季需求升溫，屬於偏正向 headline。',
    link: 'https://example.com/news/1',
    pubDate: '2026-04-12T10:30:00Z',
    source: '經濟日報',
    relatedStocks: [{ code: '2330', name: '台積電' }],
  },
  {
    title: '聯發科5G晶片出貨成長',
    description: '市場等待更多數字確認，因此先視為中性偏正向。',
    link: 'https://example.com/news/2',
    pubDate: '2026-04-11T08:00:00Z',
    source: '工商時報',
    relatedStocks: [{ code: '2454', name: '聯發科' }],
  },
]

function buildMockNewsItems(count) {
  return Array.from({ length: count }, (_, index) => ({
    title: `新聞測試 ${index + 1}`,
    description: index % 2 === 0 ? '需求升溫，偏正向。' : '市場觀望，偏中性。',
    link: `https://example.com/news/more-${index + 1}`,
    pubDate: `2026-04-${String(12 - (index % 3)).padStart(2, '0')}T10:30:00Z`,
    source: index % 2 === 0 ? '經濟日報' : '工商時報',
    relatedStocks: [{ code: '2330', name: '台積電' }],
  }))
}

describe('components/NewsAnalysisPanel', () => {
  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    vi.restoreAllMocks()
    __resetNewsFeedRequestCacheForTests()
    window.sessionStorage.clear()
    window.history.pushState(null, '', '/')
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
      return
    }

    delete window.matchMedia
  })

  it('renders the canonical news stream shell by default', () => {
    render(<NewsAnalysisPanel {...buildProps()} />)

    expect(screen.getByTestId('news-canonical-title')).toHaveTextContent('只挑跟你持倉有關的。')
    expect(screen.getByTestId('news-layout')).toHaveTextContent('目前沒有持倉相關新聞')
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('台積電')
    expect(screen.queryByText('法說 / 財報')).not.toBeInTheDocument()
    const articles = document.querySelectorAll('.news-canonical-stream-item.news-stream-fade-up')
    expect(articles).toHaveLength(0)
    expect(cssSource).toContain('max-width: 720px')
    expect(cssSource).toMatch(
      /\.news-canonical-ticker\.is-warn\s*\{[\s\S]*color:\s*var\(--negative/
    )
  })

  it('renders the canonical kicker date with a walkback marker when asOfIsFallback is true', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-20T02:00:00.000Z'))

    try {
      render(
        <NewsAnalysisPanel
          {...buildProps({
            resolvedTradingDay: '2026-06-19',
            asOfIsFallback: true,
          })}
        />
      )

      expect(screen.getByText('情報脈絡 · 截至 6/19 · 停在前一交易日')).toBeInTheDocument()
      expect(document.body.textContent || '').not.toContain('06 / 20')
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders the canonical kicker date without a walkback marker when asOfIsFallback is false', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          resolvedTradingDay: '2026-06-19',
          asOfIsFallback: false,
        })}
      />
    )

    expect(screen.getByText('情報脈絡 · 截至 6/19')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('停在前一交易日')
  })

  // B-015 R2 (Codex R1 P1): the production canonical stream
  // (`CanonicalNewsSurface` → `CanonicalNewsStream` article) MUST
  // also surface `data-priority-tier`. Pre-R2 the tier was only
  // wired to the legacy `NewsFeedCard`, leaving the production
  // `/news` users without the holding/general/noise visual weight.
  it('B-015 R2: canonical stream article ships data-priority-tier="holding" for in-portfolio events', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'evt-2330-holding',
              dayOffset: 0,
              time: 10,
              eventType: 'news',
              source: '經濟日報',
              ticker: '2330',
              stockCodes: ['2330'],
              title: '台積電法說',
              detail: '展望樂觀',
              relatedStocks: [{ code: '2330', name: '台積電' }],
            },
          ],
        })}
      />
    )
    const articles = Array.from(document.querySelectorAll('.news-canonical-stream-item'))
    expect(articles.length).toBeGreaterThan(0)
    expect(articles[0].getAttribute('data-priority-tier')).toBe('holding')
  })

  // B-015 R3 (Codex R2 P1): the canonical timeline accepts events
  // in-scope via `ticker` (no relatedStocks). Pre-R3 the classifier
  // only read `relatedStocks`, so a ticker-only canonical event
  // matching a holding STILL classified as `general`. R3 mirrors
  // the canonical `normalizeTimelineStockCodes` extraction
  // contract (code / ticker / stockCode / stockCodes / stocks /
  // relatedStocks).
  it('B-015 R3: canonical stream ticker-only event in holdingCodes → tier="holding"', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'evt-ticker-only',
              dayOffset: 0,
              time: 11,
              eventType: 'earnings',
              source: 'finmind-news',
              ticker: '2330', // ONLY ticker — no relatedStocks
              title: '台積電法說',
              detail: '營收創高',
            },
          ],
        })}
      />
    )
    const articles = Array.from(document.querySelectorAll('.news-canonical-stream-item'))
    expect(articles.length).toBeGreaterThan(0)
    expect(articles[0].getAttribute('data-priority-tier')).toBe('holding')
  })

  it('B-015 R3: canonical stream stockCodes-only event in holdingCodes → tier="holding"', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'evt-stockCodes-only',
              dayOffset: 0,
              time: 12,
              eventType: 'news',
              source: 'auto',
              stockCodes: ['2330'], // ONLY stockCodes — no ticker, no relatedStocks
              title: '台積電 ADR 動向',
              detail: '夜盤偏多',
            },
          ],
        })}
      />
    )
    const articles = Array.from(document.querySelectorAll('.news-canonical-stream-item'))
    expect(articles.length).toBeGreaterThan(0)
    expect(articles[0].getAttribute('data-priority-tier')).toBe('holding')
  })

  // B-015 R2 architectural note: the canonical stream's
  // `buildStreamItems` + `buildTimelineEvents` pre-filters events
  // through `timelineEventMatchesHolding`, so by the time articles
  // render the holding-code overlap is guaranteed → tier is always
  // 'holding' on the canonical stream. The 'general' and 'noise'
  // tiers fire on the legacy `NewsFeedCard` path (covered by unit
  // tests in `tests/lib/newsPanelHelpers.test.js`), not here.
  // The `data-priority-tier` wire on canonical is FORWARD-COMPAT:
  // if the upstream filter ever loosens to include non-holding
  // items, the tier signal will already be carried.
  it('B-015 R2: canonical stream pre-filters out-of-portfolio events (none render)', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'evt-2454-other',
              dayOffset: 0,
              time: 12,
              eventType: 'news',
              source: '工商時報',
              ticker: '2454',
              stockCodes: ['2454'],
              title: '聯發科上修',
              detail: '營收成長',
              relatedStocks: [{ code: '2454', name: '聯發科' }],
              impact: 'high',
            },
          ],
        })}
      />
    )
    const articles = Array.from(document.querySelectorAll('.news-canonical-stream-item'))
    // Out-of-portfolio event filtered out upstream — no article
    // renders, and the tier classifier never fires for it.
    expect(articles.length).toBe(0)
  })

  it('B12b R2 #70 renders one card across scheme/path variants and merges ticker codes', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330', '2382'],
          newsEvents: [
            {
              id: 'news-tsmc',
              recordType: 'news',
              dayOffset: 0,
              time: 10,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              link: 'https://udn.com/news/story/7240/1234',
              title: 'AI 伺服器供應鏈新聞',
              source: '經濟日報',
            },
            {
              id: 'news-quanta',
              recordType: 'news',
              dayOffset: 0,
              time: 10,
              relatedStocks: [{ code: '2382', name: '廣達' }],
              link: 'http://udn.com/NEWS/STORY/7240/1234/?stock=2382&utm_source=quanta',
              title: 'AI 伺服器供應鏈新聞（廣達）',
              source: '經濟日報',
            },
          ],
        })}
      />
    )

    const articles = document.querySelectorAll('.news-canonical-stream-item')
    expect(articles).toHaveLength(1)
    expect(articles[0]).toHaveTextContent('2330')
    expect(articles[0]).toHaveTextContent('2382')
  })

  it('renders market-context events in the stream without holding stock tags', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'macro-cbc',
              dayOffset: 0,
              time: 10,
              eventType: 'macro',
              source: '央行',
              title: '央行利率決議牽動台股資金面',
              detail: '市場關注利率與匯率政策。',
              stocks: [],
              marketContext: true,
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('news-layout')).toHaveTextContent('共 1 則情報')
    expect(screen.getByTestId('news-layout')).toHaveTextContent('市場')
    expect(screen.getByTestId('news-layout')).toHaveTextContent('央行利率決議牽動台股資金面')
  })

  // Phase 6 R2 (Qwen Q6-T1 + R3 polish): pre-R1, `isPublicMarketEvent`
  // accepted events with `marketContext: true` AND an empty `stockCodes` array
  // as public-market — even when `ticker`/`code`/`stockCode` carried a real
  // stock identity. Such events rendered with the '市場' label and
  // bypassed holding-scope filters. The R1 widening in
  // `newsTimelineHelpers.js` (`normalizeTimelineStockCodes` aggregates 6
  // candidate fields including `ticker`) closed the leak. This test
  // exercises the rendered canonical stream end-to-end and asserts the
  // event ships with its real ticker, NOT the '市場' label.
  // Pre-R1 expected output: '市場 · 中興電法人說明會' — would FAIL this test.
  // Post-R1 expected output: '1513 · 中興電法人說明會' — passes.
  it('renders ticker-only stock-specific events with their ticker, not 市場', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['1513'], // include 1513 so it passes holding filter
          newsEvents: [
            {
              id: 'stock-with-ticker-no-stockcodes',
              dayOffset: 0,
              time: 11,
              eventType: 'earnings',
              source: 'finmind-news',
              ticker: '1513',
              title: '中興電法人說明會',
              marketContext: true, // legacy flag — must NOT override stock identity
            },
          ],
        })}
      />
    )

    const layout = screen.getByTestId('news-layout')
    expect(layout).toHaveTextContent('中興電法人說明會')
    expect(layout).toHaveTextContent('1513')
    // Pre-R1: the rendered stream item would label this event as '市場'.
    // Post-R1: the ticker '1513' renders. Direct text-absence check on
    // the standalone '市場' label (no negative-lookahead workaround).
    expect(screen.queryByText('市場')).not.toBeInTheDocument()
  })

  it('keeps the global fade-up utility transform-only and uses a dedicated news stream fade', () => {
    const fadeUpRule = cssSource.match(/\.fade-up\s*\{(?<rule>[\s\S]*?)\}/)?.groups?.rule || ''
    const fadeUpKeyframes =
      cssSource.match(/@keyframes fade-up\s*\{(?<rule>[\s\S]*?)\n\}/)?.groups?.rule || ''

    expect(fadeUpRule).not.toContain('opacity')
    expect(fadeUpKeyframes).not.toContain('opacity')
    expect(cssSource).toContain('@keyframes news-stream-fade-up')
  })

  it('does not render the retired news entry dashboard', () => {
    render(<NewsAnalysisPanel {...buildProps()} />)

    expect(screen.queryByText('新聞、事件、觀察，先在這裡壓成一條線。')).not.toBeInTheDocument()
    expect(screen.queryByText('交給收盤分析')).not.toBeInTheDocument()
  })

  it('reads newsView=timeline and renders the canonical timeline', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')
    const events = [
      {
        id: 'e1',
        lane: 'earnings',
        dayOffset: 0,
        time: 15,
        ticker: '2330',
        title: '台積電 Q1 法說會',
        source: '公開資訊觀測站',
        impact: 'high',
      },
    ]
    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['2330'], newsEvents: events })} />)

    expect(screen.getByTestId('information-timeline')).toHaveTextContent('台積電 Q1 法說會')
    CANONICAL_INFORMATION_TIMELINE_LANES.forEach((lane) => {
      expect(screen.getAllByText(lane.label).length).toBeGreaterThan(0)
    })
    expect(screen.queryByText('其他')).not.toBeInTheDocument()
    expect(INFORMATION_TIMELINE_LANES).toHaveLength(8)
    expect(INFORMATION_TIMELINE_LANES.some((lane) => lane.code === 'other')).toBe(false)
    expect(document.querySelector('.now-sweep')).toBeInTheDocument()
    expect(document.querySelector('.now-pulse')).toBeInTheDocument()
    expect(
      document.querySelector('.information-timeline-day-header.is-today.fade-up')
    ).toBeInTheDocument()
    expect(document.querySelector('.information-timeline-day-cell.is-today')).toBeInTheDocument()
    expect(cssSource).toContain('animation: information-now-sweep 7s cubic-bezier(0.4, 0, 0.6, 1)')
    expect(cssSource).toContain('animation: information-now-pulse 1800ms ease-in-out infinite')
    expect(cssSource).toMatch(
      /\.information-now-sweep\s*\{[\s\S]*?height: 80px;[\s\S]*?linear-gradient\(\s*to bottom,[\s\S]*?rgba\(236, 102, 45, 0\.85\) 50%/
    )
    expect(cssSource).toContain('@keyframes information-today-highlight-pulse')
    expect(cssSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.information-now-pulse\s*\{[\s\S]*?animation-duration: 1s !important;[\s\S]*?animation-iteration-count: 1 !important;/
    )
    expect(cssSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.information-now-sweep\s*\{[\s\S]*?animation-duration: 1s !important;[\s\S]*?animation-iteration-count: 1 !important;/
    )
    expect(cssSource).toContain('.event-card:hover')
  })

  it('syncs the timeline window switcher through URL and session storage', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')
    const events = [
      {
        id: 'e1',
        lane: 'earnings',
        dayOffset: 14,
        time: 15,
        ticker: '2330',
        title: '台積電 Q1 法說會',
        source: '公開資訊觀測站',
        impact: 'high',
      },
    ]

    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['2330'], newsEvents: events })} />)

    expect(screen.getByTestId('timeline-window-switch')).toHaveTextContent('近一週')
    fireEvent.click(screen.getByRole('button', { name: '近一季' }))

    expect(new URLSearchParams(window.location.search).get('window')).toBe('quarter')
    expect(window.sessionStorage.getItem('information-timeline-window')).toBe('quarter')
    expect(screen.getByTestId('information-timeline')).toHaveTextContent('台積電 Q1 法說會')
  })

  it('B12b R2 #69 prevents Space scrolling while changing view/window pills', async () => {
    const user = userEvent.setup()
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news')
    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['2330'] })} />)

    const viewGroup = screen.getByRole('group', { name: '情報顯示方式' })
    const streamButton = within(viewGroup).getByRole('button', { name: '文字流' })
    const timelineButton = within(viewGroup).getByRole('button', { name: '時間軸' })
    expect(streamButton).toHaveAttribute('aria-pressed', 'true')
    expect(timelineButton).toHaveAttribute('aria-pressed', 'false')

    timelineButton.focus()
    const viewScrollY = window.scrollY
    expect(fireEvent.keyDown(timelineButton, { key: ' ' })).toBe(false)
    expect(window.scrollY).toBe(viewScrollY)
    expect(timelineButton).toHaveAttribute('aria-pressed', 'true')
    expect(streamButton).toHaveAttribute('aria-pressed', 'false')

    const windowGroup = screen.getByRole('group', { name: '時間軸範圍' })
    const defaultWindowButton = within(windowGroup).getByRole('button', { name: '九日視野' })
    const quarterButton = within(windowGroup).getByRole('button', { name: '近一季' })
    expect(defaultWindowButton).toHaveAttribute('aria-pressed', 'true')
    expect(quarterButton).toHaveAttribute('aria-pressed', 'false')

    quarterButton.focus()
    const windowScrollY = window.scrollY
    expect(fireEvent.keyDown(quarterButton, { key: ' ' })).toBe(false)
    expect(window.scrollY).toBe(windowScrollY)
    expect(quarterButton).toHaveAttribute('aria-pressed', 'true')
    expect(defaultWindowButton).toHaveAttribute('aria-pressed', 'false')

    defaultWindowButton.focus()
    await user.keyboard('{Enter}')
    expect(defaultWindowButton).toHaveAttribute('aria-pressed', 'true')
    expect(quarterButton).toHaveAttribute('aria-pressed', 'false')
  })

  it('collapses empty timeline days for quarter windows while keeping today visible', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline&window=quarter')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'q-event',
              lane: 'earnings',
              dayOffset: 80,
              time: 15,
              ticker: '2330',
              title: '台積電遠期法說會',
              source: '公開資訊觀測站',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('information-timeline')).toHaveTextContent('共 1 則在 近一季')
    expect(screen.getByText('今天')).toBeInTheDocument()
    expect(screen.getByText('+80d')).toBeInTheDocument()
    expect(screen.queryByText('+1d')).not.toBeInTheDocument()
  })

  it('locks NEWS-PAGE-SPEC §6 mobile timeline as day-grouped vertical rows', () => {
    const events = [
      {
        id: 'today-earnings',
        lane: { code: 'earnings', label: '法說 / 財報', color: '#A03A1F' },
        laneCode: 'earnings',
        dayOffset: 0,
        time: 10,
        title: '台積電法說會',
        source: '公開資訊觀測站',
        stockCodes: ['2330'],
      },
      {
        id: 'future-policy',
        lane: { code: 'policy', label: '央行 / 政策', color: '#3D5A6C' },
        laneCode: 'policy',
        dayOffset: 2,
        time: 14,
        title: '央行理監事會議',
        source: '央行',
        stockCodes: [],
      },
    ]

    const { rerender } = render(
      <InformationTimelineMobile
        events={events}
        activeLane="all"
        timelineRange={{ past: -1, future: 2 }}
        timelineWindow="week"
        onOpenEvent={vi.fn()}
      />
    )

    const daySections = screen.getAllByTestId('information-timeline-mobile-day')
    expect(daySections.map((section) => section.dataset.dayOffset)).toEqual(['0', '2'])
    const todayHeader = screen
      .getAllByTestId('information-timeline-mobile-day-header')
      .find((header) => header.dataset.dayOffset === '0')
    expect(todayHeader).toHaveStyle({ position: 'sticky', top: '0px' })
    expect(todayHeader?.style.borderBottom).toContain('2px solid')

    const eventRows = screen.getAllByTestId('information-timeline-mobile-event')
    expect(eventRows[0]).toHaveStyle({
      display: 'grid',
      gridTemplateColumns: '48px 4px minmax(0, 1fr)',
      gap: '12px',
      padding: '12px 0px',
    })

    rerender(
      <InformationTimelineMobile
        events={events}
        activeLane="policy"
        timelineRange={{ past: -1, future: 2 }}
        timelineWindow="week"
        onOpenEvent={vi.fn()}
      />
    )

    expect(screen.getAllByTestId('information-timeline-mobile-day')).toHaveLength(1)
    expect(screen.getByTestId('information-timeline-mobile-day')).toHaveAttribute(
      'data-day-offset',
      '2'
    )
    expect(screen.queryByText('台積電法說會')).not.toBeInTheDocument()
    expect(screen.getByText('央行理監事會議')).toBeInTheDocument()
  })

  it('renders timeline empty-state copy for the active window', () => {
    mockMatchMedia(false)
    const cases = [
      ['week', '近 3 天～未來 7 天沒有可定位事件。'],
      ['month', '近 3 天～未來 30 天沒有可定位事件。'],
      ['quarter', '近 3 天～未來 90 天沒有可定位事件。'],
      ['all', '沒有任何可定位事件。'],
    ]

    for (const [timelineWindow, copy] of cases) {
      window.history.pushState(
        null,
        '',
        `/portfolio/me/news?newsView=timeline&window=${timelineWindow}`
      )
      render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['2330'], newsEvents: [] })} />)
      expect(screen.getByTestId('information-timeline')).toHaveTextContent(copy)
      cleanup()
    }
  })

  it('maps legacy other lane events into the canonical 文字新聞 lane', () => {
    const events = buildTimelineEvents({
      newsEvents: [
        {
          id: 'legacy-other',
          lane: 'other',
          dayOffset: 0,
          time: 10,
          title: '未分類事件',
        },
      ],
    })

    expect(events[0].laneCode).toBe('news')
    expect(events[0].lane.label).toBe('文字新聞')
  })

  it('keeps stockless market-context events inside holding-scoped timelines', () => {
    const events = buildTimelineEvents({
      holdingCodes: ['2330'],
      activeHoldingCode: '2330',
      newsEvents: [
        {
          id: 'cbc-rate',
          date: '2026-04-20',
          eventType: 'macro',
          source: 'cbc-calendar',
          title: '央行理監事會議',
          stocks: [],
          marketContext: true,
        },
      ],
    })

    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      id: 'cbc-rate',
      title: '央行理監事會議',
      stockCodes: [],
    })
  })

  it('uses the side drawer layout for event details on mobile', () => {
    mockMatchMedia(true)
    render(
      <InformationEventDrawer
        event={{
          id: 'e1',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 13.5,
          title: '台積電 Q1 法說會',
          source: '公開資訊觀測站',
          stockCodes: ['2330'],
          impact: 'high',
        }}
      />
    )

    const overlay = screen.getByTestId('information-event-drawer-overlay')
    const drawer = screen.getByTestId('information-event-drawer')
    expect(overlay.style.alignItems).toBe('stretch')
    expect(drawer.style.width).toBe('100vw')
    expect(drawer.style.height).toBe('100dvh')
    expect(drawer.style.animation).toContain('editorial-side-drawer-in 280ms')
    expect(drawer.style.animation).not.toContain('bottom-sheet')
  })

  // B-023 (full-sweep 2026-05-25): the drawer's prior `高影響` marker
  // is replaced by an action-timing verdict chip (`先看 / 收盤後 /
  // 背景資訊`) so the user knows WHEN to act on the event, not just
  // its severity class.
  it('B-023: high-impact event renders 先看 verdict chip (urgent tone)', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-urgent',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 10,
          title: '台積電急跌',
          source: 'auto',
          stockCodes: ['2330'],
          impact: 'high',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip).not.toBeNull()
    expect(chip?.textContent).toBe('先看')
    expect(/** @type {HTMLElement} */ (chip)?.getAttribute('data-tone')).toBe('urgent')
    // Pre-B-023 marker must not leak.
    expect(document.body.textContent || '').not.toMatch(/^高影響$/m)
  })

  it('B-023: after-close scheduled event (time ≥ 13.5) renders 收盤後 chip', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-scheduled',
          lane: { code: 'macro', label: '央行 / 政策', color: '#3D5A6C' },
          laneCode: 'macro',
          dayOffset: 0,
          time: 15.5,
          title: '美股盤後法說',
          source: 'auto-calendar',
          stockCodes: [],
          impact: 'medium',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('收盤後')
    expect(/** @type {HTMLElement} */ (chip)?.getAttribute('data-tone')).toBe('scheduled')
  })

  // B-023 R2 (Codex R1 coverage ask): boundary + coercion + rule-
  // ordering + missing-time fallbacks.
  it('B-023 R2: exact time boundary 13.5 (TPE close) renders 收盤後', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-boundary',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 13.5,
          title: '收盤公告',
          source: 'auto',
          stockCodes: [],
          impact: 'low',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('收盤後')
    expect(/** @type {HTMLElement} */ (chip)?.getAttribute('data-tone')).toBe('scheduled')
  })

  it('B-023 R2: string-shaped time (e.g. "13.5") coerces correctly', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-string-time',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: /** @type {any} */ ('13.5'),
          title: '盤後',
          source: 'auto',
          stockCodes: [],
          impact: 'low',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('收盤後')
  })

  it('B-023 R2: high-impact after-close event still routes to 先看 (rule-order check)', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-urgent-after-close',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 15.5,
          title: '盤後重大公告',
          source: 'auto',
          stockCodes: ['2330'],
          impact: 'high',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    // High-impact branch fires BEFORE the time-based scheduled branch.
    expect(chip?.textContent).toBe('先看')
    expect(/** @type {HTMLElement} */ (chip)?.getAttribute('data-tone')).toBe('urgent')
  })

  it('B-023 R2: missing time field falls through to 背景資訊', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-no-time',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          title: '無時間欄位',
          source: 'auto',
          stockCodes: [],
          impact: 'low',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('背景資訊')
  })

  it('B-023 R2: garbage time (e.g. "foo") also falls through to 背景資訊', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-garbage-time',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: /** @type {any} */ ('foo'),
          title: '錯誤時間',
          source: 'auto',
          stockCodes: [],
          impact: 'low',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('背景資訊')
  })

  it('B-023: pre-close low-impact event renders 背景資訊 chip', () => {
    mockMatchMedia(false)
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-bg',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 10,
          title: '產業趨勢回顧',
          source: 'analyst',
          stockCodes: [],
          impact: 'low',
        }}
      />
    )
    const chip = document.body.querySelector(
      '[data-testid="information-event-drawer-verdict-chip"]'
    )
    expect(chip?.textContent).toBe('背景資訊')
    expect(/** @type {HTMLElement} */ (chip)?.getAttribute('data-tone')).toBe('background')
  })

  // B-NEW-003 (full-sweep 2026-05-25): close control needs explicit
  // aria-label + 44×44 tap target. Pre-B-NEW-003 the button only had
  // the visible 「關閉」 text and no minimum touch dimensions.
  it('event drawer close control carries aria-label and 44×44 tap target (B-NEW-003)', () => {
    mockMatchMedia(false)
    const onClose = vi.fn()
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-close',
          lane: { code: 'news', label: '文字新聞', color: '#9B9B9B' },
          laneCode: 'news',
          dayOffset: 0,
          time: 12,
          title: 'B-NEW-003 close-button case',
          source: 'test',
          stockCodes: [],
        }}
        onClose={onClose}
      />
    )
    const closeBtn = document.body.querySelector('[data-testid="information-event-drawer-close"]')
    expect(closeBtn).not.toBeNull()
    expect(/** @type {HTMLButtonElement} */ (closeBtn)?.getAttribute('aria-label')).toBe(
      '關閉事件詳情'
    )
    expect(/** @type {HTMLButtonElement} */ (closeBtn)?.style.minWidth).toBe('44px')
    expect(/** @type {HTMLButtonElement} */ (closeBtn)?.style.minHeight).toBe('44px')
  })

  // A7 VM dogfood pointer-events root cause (Codex 2026-05-11 rootcause).
  // body.drawer-open #root { pointer-events: none } would otherwise block the
  // drawer's own CTA — portaling to document.body is the fix.
  it('event drawer portals to document.body so body.drawer-open does not break its own pointer-events', () => {
    mockMatchMedia(false)
    const { container } = render(
      <InformationEventDrawer
        event={{
          id: 'evt-portal',
          lane: { code: 'policy', label: '央行 / 政策', color: '#3D5A6C' },
          laneCode: 'policy',
          dayOffset: 5,
          time: 14,
          title: 'FOMC 利率決議',
          source: 'auto-calendar',
          stockCodes: [],
        }}
      />
    )

    // Drawer overlay is portaled out of the test container (which would be a
    // sibling of #root in production) so the pointer-events:none rule on
    // body.drawer-open #root doesn't trap the drawer itself.
    expect(container.querySelector('[data-testid="information-event-drawer-overlay"]')).toBeNull()
    // It IS rendered in document.body as a top-level sibling, matching the
    // HoldingDetailPane pattern.
    expect(
      document.body.querySelector('[data-testid="information-event-drawer-overlay"]')
    ).not.toBeNull()
  })

  // A7 deep-link CTA path (Codex Round 6 hardening, 2026-05-10 audit)
  it('event drawer CTA fires onNavigateDaily with the event payload', () => {
    mockMatchMedia(false)
    const onNavigateDaily = vi.fn()
    const onClose = vi.fn()
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-fomc',
          lane: { code: 'policy', label: '央行 / 政策', color: '#3D5A6C' },
          laneCode: 'policy',
          dayOffset: 5,
          time: 14,
          title: 'FOMC 利率決議',
          source: 'auto-calendar',
          stockCodes: [],
          raw: { id: 'evt-fomc', stocks: [], source: 'auto-calendar' },
          impact: 'high',
        }}
        onClose={onClose}
        onNavigateDaily={onNavigateDaily}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '查看收盤分析' }))

    expect(onClose).toHaveBeenCalled()
    expect(onNavigateDaily).toHaveBeenCalledWith(expect.objectContaining({ id: 'evt-fomc' }))
  })

  it('event drawer CTA passes raw event payload when present (extractor input shape)', () => {
    mockMatchMedia(false)
    const onNavigateDaily = vi.fn()
    const rawEvent = {
      id: 'evt-2330',
      stocks: ['2330'],
      title: '台積電法說會',
      source: 'mops-shareholder',
    }
    render(
      <InformationEventDrawer
        event={{
          id: 'evt-2330',
          lane: { code: 'earnings', label: '法說 / 財報', color: '#A03A1F' },
          laneCode: 'earnings',
          dayOffset: 1,
          time: 13,
          title: '台積電法說會',
          source: '公開資訊觀測站',
          stockCodes: ['2330'],
          raw: rawEvent,
        }}
        onNavigateDaily={onNavigateDaily}
        reportedNewsKeys={new Set([getDailyPromptNewsKey(rawEvent)])}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '查看收盤分析中的影響' }))

    expect(onNavigateDaily).toHaveBeenCalledWith(rawEvent)
  })

  it('locks body scroll while the event drawer is open and restores it on unmount', () => {
    mockMatchMedia(false)
    const { unmount } = render(<InformationEventDrawer event={buildDrawerEvent({ id: 'e1' })} />)

    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body).not.toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('')
  })

  it('keeps the shared body lock while a stacked overlay outlives the event drawer', () => {
    mockMatchMedia(false)
    document.body.style.overflow = 'auto'

    const { rerender } = render(<InformationDrawerStackHarness drawerOpen />)

    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<InformationDrawerStackHarness drawerOpen overlayOpen />)

    expect(screen.getByTestId('information-stacked-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<InformationDrawerStackHarness drawerOpen={false} overlayOpen />)

    expect(screen.queryByTestId('information-event-drawer-overlay')).not.toBeInTheDocument()
    expect(screen.getByTestId('information-stacked-overlay')).toBeInTheDocument()
    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<InformationDrawerStackHarness drawerOpen={false} overlayOpen={false} />)

    expect(document.body).not.toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('auto')
  })

  it('keeps stream visible when newsEvents are missing', () => {
    render(<NewsAnalysisPanel {...buildProps({ newsEvents: undefined })} />)

    expect(screen.getByTestId('news-layout')).toHaveTextContent('目前沒有持倉相關新聞')
  })

  it('B12b #73 derives empty-state holding chip tone from price direction', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330', '2454'],
          priceChangePctByCode: { 2330: -1.25 },
          newsEvents: [],
        })}
      />
    )

    const scope = screen.getByTestId('news-holding-scope')
    const downChip = within(scope).getByText('2330')
    const unknownChip = within(scope).getByText('2454')
    expect(downChip).toHaveClass('is-warn')
    expect(downChip).not.toHaveClass('is-up')
    expect(unknownChip).toHaveClass('is-neutral')
    expect(unknownChip).not.toHaveClass('is-up')
  })

  it('filters the canonical stream to current portfolio holding codes', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3013'],
          newsEvents: [
            {
              id: 'stream-holding',
              dayOffset: 0,
              time: 10,
              ticker: '3013',
              title: '晟銘電法說會',
              source: '經濟日報',
            },
            {
              id: 'stream-other',
              dayOffset: 0,
              time: 11,
              ticker: '3017',
              title: '奇鋐 Q1 營收創高',
              source: 'MoneyDJ',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('news-layout')).toHaveTextContent('晟銘電法說會')
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('奇鋐 Q1 營收創高')
    expect(document.querySelectorAll('.news-canonical-stream-item')).toHaveLength(1)
  })

  it('renders a 「查看收盤分析」 CTA for each canonical stream item and passes the item', () => {
    const onNavigateDaily = vi.fn()
    render(
      <NewsAnalysisPanel
        {...buildProps({
          onNavigateDaily,
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'stream-cta-1',
              dayOffset: 0,
              time: 10,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              title: '台積電先進封裝接單升溫',
              source: '經濟日報',
            },
            {
              id: 'stream-cta-2',
              dayOffset: 1,
              time: 11,
              ticker: '2330',
              title: '台積電法人說明會',
              source: '公開資訊觀測站',
            },
          ],
        })}
      />
    )

    const articles = document.querySelectorAll('.news-canonical-stream-item')
    const buttons = screen.getAllByRole('button', { name: '查看收盤分析' })

    expect(articles).toHaveLength(2)
    expect(buttons).toHaveLength(2)

    fireEvent.click(buttons[0])

    expect(onNavigateDaily).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'stream-cta-1',
        headline: '台積電先進封裝接單升溫',
        raw: expect.objectContaining({ id: 'stream-cta-1' }),
      })
    )
  })

  it('labels an item as used only when a saved report lists it', () => {
    const newsEvents = Array.from({ length: 3 }, (_item, index) => ({
      id: `prompt-news-${index + 1}`,
      dayOffset: 0,
      time: 9 + index * 0.1,
      ticker: '2330',
      title: `台積電重要情報 ${index + 1}`,
      source: '經濟日報',
    }))
    const props = buildProps({ holdingCodes: ['2330'], newsEvents })
    const { rerender } = render(<NewsAnalysisPanel {...props} />)

    // No report yet: nothing on the page may claim otherwise.
    expect(screen.queryByText('✓ 已納入收盤分析')).toBeNull()
    expect(screen.queryByRole('button', { name: '查看收盤分析中的影響' })).toBeNull()
    expect(document.body.textContent).not.toMatch(/自動帶入前 10 則|AI 已自動追蹤所有情報/)

    rerender(
      <NewsAnalysisPanel
        {...props}
        reportedNewsKeys={new Set([getDailyPromptNewsKey(newsEvents[1])])}
      />
    )
    const label = screen.getByText('✓ 已納入收盤分析')
    expect(label.closest('article')).toHaveTextContent('台積電重要情報 2')
    expect(screen.getAllByRole('button', { name: '查看收盤分析中的影響' })).toHaveLength(1)
  })

  it('shows the one-time CTA info banner without false auto-focus copy and stores dismissal', () => {
    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['2330'], newsEvents: [] })} />)

    const banner = screen.getByTestId('info-cta-banner')
    expect(banner).toHaveTextContent('「查看收盤分析」會帶你到收盤分析頁面。')
    expect(banner.textContent).not.toContain('自動聚焦')

    fireEvent.click(screen.getByRole('button', { name: '× 知道了' }))

    expect(window.sessionStorage.getItem('info-cta-banner-dismissed')).toBe('1')
    expect(screen.queryByTestId('info-cta-banner')).not.toBeInTheDocument()
  })

  it('shows the compact mobile CTA tooltip without false auto-focus copy after the banner is dismissed', () => {
    mockMatchMedia(true)
    window.sessionStorage.setItem('info-cta-banner-dismissed', '1')
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'mobile-tooltip',
              dayOffset: 0,
              time: 10,
              ticker: '2330',
              title: '台積電法說會',
              source: '公開資訊觀測站',
            },
          ],
        })}
      />
    )

    expect(screen.queryByTestId('info-cta-banner')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看說明' }))
    const tooltip = screen.getByText(/會帶你到收盤分析頁面。/)
    expect(tooltip).toBeInTheDocument()
    expect(tooltip.textContent).not.toContain('自動聚焦')
  })

  it('renders the canonical empty-state sentence handed in per code (the boundary adapter, not the panel, maps the stamped reason)', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          emptyCopyByCode: newsEmptyCopyByCodeFromCoverage(
            { coverage: { byStock: { 2330: { emptyReason: 'window-filtered-out' } } } },
            ['2330']
          ),
          newsEvents: [],
        })}
      />
    )

    expect(screen.getByTestId('news-layout')).toHaveTextContent(
      '系統找到 2330 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。'
    )
  })

  it('#1081 renders the cap-truncated reason from live news-feed coverage instead of the absence fallback', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [],
        coverage: {
          byStock: {
            2330: {
              status: 'ok',
              itemCount: 5,
              retainedItemCount: 0,
              droppedByGlobalCapCount: 5,
              emptyReason: 'cap-truncated',
            },
          },
        },
      }),
    })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。'
      )
    })
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('系統已搜尋新聞與日曆')
  })

  it('#1112 R8 renders an unknown live emptyReason fail-closed, never as an absence claim', async () => {
    // The producer may stamp a reason this build has not learned yet; the surface must
    // say it cannot tell, not "近期沒有…" / "目前只有系統提醒" / the no-reason fallback.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [],
        coverage: {
          byStock: {
            2330: { status: 'ok', itemCount: 0, emptyReason: 'brand-new-producer-reason' },
          },
        },
      }),
    })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '新聞蒐集狀態未知，暫時無法確認 2330 是否有相關新聞。'
      )
    })
    const text = screen.getByTestId('news-layout').textContent || ''
    expect(text).not.toContain('近期沒有')
    expect(text).not.toContain('目前只有系統提醒')
    expect(text).not.toContain('目前沒有持倉相關新聞')
  })

  it('B12b #68 consumes live news-feed coverage as the canonical empty-state reason', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [],
        coverage: {
          byStock: {
            2330: {
              status: 'no-news',
              itemCount: 0,
              emptyReason: 'no-google-results',
            },
          },
        },
      }),
    })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        'Google 新聞沒有找到 2330 的近期內容。'
      )
    })
  })

  it('#1084 whole chain: a legacy stored row (no-news + rawItemCount > 0 + no reason, no item) reaches the panel as the inconsistency copy', async () => {
    const storedFeed = {
      items: [],
      coverage: {
        byStock: { 2330: { status: 'no-news', itemCount: 0, rawItemCount: 2, emptyReason: null } },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    const apiPayload = await runNewsFeedHandler(storedFeed, { codes: '2330', days: '8' })
    // Precondition on the real handler output, so the render assertion below
    // cannot pass on a hand-written payload.
    expect(apiPayload.coverage.byStock['2330'].emptyReason).toBe('coverage-inconsistent')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true, json: async () => apiPayload })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '2330 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。'
      )
    })
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('系統已搜尋新聞與日曆')
  })

  it('#1084 whole chain: a legacy row whose itemCount is missing but whose artifact holds an in-window article renders no inconsistency copy (API negative + fetch-wiring smoke)', async () => {
    const storedFeed = {
      items: [
        {
          id: 'legacy-2330-item',
          title: '台積電 先進封裝產能再擴',
          pubDate: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
      coverage: {
        byStock: { 2330: { status: 'no-news', rawItemCount: 2, emptyReason: null } },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    const apiPayload = await runNewsFeedHandler(storedFeed, { codes: '2330', days: '8' })
    // Preconditions on the real handler output: the artifact item survived the
    // window and the legacy row was NOT stamped (a normalizer that trusts the
    // legacy `itemCount` alone fails here, before any render).
    expect(apiPayload.items).toHaveLength(1)
    expect(apiPayload.coverage.byStock['2330'].emptyReason).toBeNull()
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ ok: true, json: async () => apiPayload })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    // The panel reads the news-feed request for coverage only (see the
    // "canonical coverage, not legacy card rendering" witness below). This
    // case is an API negative plus a fetch-wiring smoke: the absence of the
    // inconsistency copy is not by itself a distinguishing render oracle (it
    // holds before any coverage lands) — the `window-filtered-out` control
    // below is the render-level tooth (Codex R8).
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/news-feed?')
    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).not.toHaveTextContent('新聞蒐集結果不一致')
    })
  })

  it.each([
    ['lowercase holding + lowercase row', 'testa', 'testa'],
    ['lowercase holding + uppercase-only row', 'testa', 'TESTA'],
    ['uppercase holding + lowercase-only row', 'TESTA', 'testa'],
  ])(
    '#1084 consumer projection: %s — the specific reason renders, not the generic empty state (Codex R10)',
    async (_label, holdingCode, rowKey) => {
      // NewsPanel keys `emptyReasonByCode` by the canonical code and
      // CanonicalNewsSurface looks it up by the canonical code; a raw-key map
      // lost the reason for any holding whose spelling differed from the
      // canonical one.
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [],
          coverage: {
            byStock: {
              [rowKey]: {
                status: 'no-news',
                itemCount: 0,
                rawItemCount: 3,
                emptyReason: 'all-hard-filtered',
              },
            },
          },
        }),
      })

      render(
        <NewsAnalysisPanel
          {...buildProps({
            holdingCodes: [holdingCode],
            newsEvents: [],
          })}
        />
      )

      await waitFor(() => {
        expect(screen.getByTestId('news-layout')).toHaveTextContent(
          '找到的內容都是論壇貼文，已自動過濾。'
        )
      })
      expect(screen.getByTestId('news-layout')).not.toHaveTextContent('目前沒有持倉相關新聞')
    }
  )

  it('#1084 consumer projection: duplicate raw rows for one canonical code — the canonical-spelled row wins', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [],
        coverage: {
          byStock: {
            testa: {
              status: 'no-news',
              itemCount: 0,
              rawItemCount: 2,
              emptyReason: 'window-filtered-out',
            },
            TESTA: {
              status: 'no-news',
              itemCount: 0,
              rawItemCount: 3,
              emptyReason: 'all-hard-filtered',
            },
          },
        },
      }),
    })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['testa'],
          newsEvents: [],
        })}
      />
    )

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '找到的內容都是論壇貼文，已自動過濾。'
      )
    })
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('超出目前的時間範圍')
  })

  it.each([
    ['testa first', ['testa', 'TeStA']],
    ['TeStA first', ['TeStA', 'testa']],
  ])(
    '#1084 consumer projection: non-exact duplicate rows that disagree project coverage-inconsistent regardless of object order (%s)',
    async (_label, order) => {
      // Codex R12: an insertion-order first-match flipped between 「超出時間範圍」
      // and 「論壇貼文」 when the producer wrote the rows in the other order.
      const rows = {
        testa: {
          status: 'no-news',
          itemCount: 0,
          rawItemCount: 2,
          emptyReason: 'window-filtered-out',
        },
        TeStA: {
          status: 'no-news',
          itemCount: 0,
          rawItemCount: 3,
          emptyReason: 'all-hard-filtered',
        },
      }
      const byStock = Object.fromEntries(order.map((key) => [key, rows[key]]))
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [], coverage: { byStock } }),
      })

      render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['testa'], newsEvents: [] })} />)

      await waitFor(() => {
        expect(screen.getByTestId('news-layout')).toHaveTextContent(
          'TESTA 的新聞蒐集結果不一致，暫時無法判定是否沒有新聞。'
        )
      })
      expect(screen.getByTestId('news-layout')).not.toHaveTextContent('超出目前的時間範圍')
      expect(screen.getByTestId('news-layout')).not.toHaveTextContent('論壇貼文')
    }
  )

  it('#1084 consumer projection: non-exact duplicate rows that agree project that reason', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [],
        coverage: {
          byStock: {
            TeStA: {
              status: 'no-news',
              itemCount: 0,
              rawItemCount: 3,
              emptyReason: 'all-hard-filtered',
            },
            testa: {
              status: 'no-news',
              itemCount: 0,
              rawItemCount: 2,
              emptyReason: 'all-hard-filtered',
            },
          },
        },
      }),
    })

    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['testa'], newsEvents: [] })} />)

    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '找到的內容都是論壇貼文，已自動過濾。'
      )
    })
  })

  it('#1084 whole chain (distinguishing control): a legacy row whose only article is out of the window reaches the panel as the window-filtered-out copy', async () => {
    const storedFeed = {
      items: [
        {
          id: 'legacy-2330-old',
          title: '台積電 10 天前新聞',
          pubDate: '2026-04-05T08:00:00.000Z',
          relatedStocks: [{ code: '2330', name: '台積電' }],
        },
      ],
      coverage: {
        byStock: { 2330: { status: 'no-news', rawItemCount: 2, emptyReason: null } },
      },
      collectedAt: '2026-04-15T10:00:45.215Z',
    }
    const apiPayload = await runNewsFeedHandler(storedFeed, { codes: '2330', days: '3' })
    // Precondition on the real handler output: the window pass, not the
    // legacy row, produced the reason the panel must render.
    expect(apiPayload.items).toEqual([])
    expect(apiPayload.coverage.byStock['2330'].emptyReason).toBe('window-filtered-out')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: true, json: async () => apiPayload })

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [],
        })}
      />
    )

    // Only a consumer that applied the fetched coverage can render this
    // sentence; dropping `setCoverageEmptyReasonByCode` in NewsPanel fails here.
    await waitFor(() => {
      expect(screen.getByTestId('news-layout')).toHaveTextContent(
        '系統找到 2330 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。'
      )
    })
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('新聞蒐集結果不一致')
  })

  it('de-emphasizes generic system reminders and sorts them after actionable stream items', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'div-season-2026',
              dayOffset: 0,
              time: 9,
              stocks: ['2330'],
              source: 'auto-calendar',
              title: '2026 除權息旺季開始',
              detail: '關注持股 2330 的除權息日程與填息機率',
            },
            {
              id: 'real-event',
              dayOffset: 0,
              time: 10,
              ticker: '2330',
              source: '公開資訊觀測站',
              title: '台積電法說會',
              detail: '管理層更新先進製程展望。',
            },
          ],
        })}
      />
    )

    const articles = Array.from(document.querySelectorAll('.news-canonical-stream-item'))
    expect(articles).toHaveLength(2)
    expect(screen.getByTestId('news-layout')).toHaveTextContent('共 1 則情報')
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('共 2 則情報')
    expect(articles[0]).toHaveTextContent('台積電法說會')
    expect(articles[1]).toHaveTextContent('系統提醒')
    expect(articles[1].querySelector('.news-canonical-stream-body')).toHaveClass('is-generic')
    expect(within(articles[1]).getByRole('button', { name: '查看收盤分析' })).toBeInTheDocument()
  })

  it('counts two news and one event while excluding a mixed-stream system reminder', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'news-one',
              recordType: 'news',
              dayOffset: -1,
              time: 9,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              link: 'https://example.com/news/one',
              title: '第一則持倉新聞',
              source: '經濟日報',
            },
            {
              id: 'news-two',
              recordType: 'news',
              dayOffset: -1,
              time: 10,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              link: 'https://example.com/news/two',
              title: '第二則持倉新聞',
              source: '工商時報',
            },
            {
              id: 'real-event',
              recordType: 'event',
              dayOffset: 0,
              time: 11,
              ticker: '2330',
              source: '公開資訊觀測站',
              title: '台積電法說會',
            },
            {
              id: 'div-season-2026',
              dayOffset: 0,
              time: 12,
              stocks: ['2330'],
              source: 'auto-calendar',
              title: '2026 除權息旺季開始',
            },
          ],
        })}
      />
    )

    expect(document.querySelectorAll('.news-canonical-stream-item')).toHaveLength(4)
    expect(screen.getByTestId('news-layout')).toHaveTextContent('共 3 則情報')
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('共 4 則情報')
  })

  it('keeps relatedStocks news stream CTA payload extractable by stock code', () => {
    const onNavigateDaily = vi.fn()
    render(
      <NewsAnalysisPanel
        {...buildProps({
          onNavigateDaily,
          holdingCodes: ['2330'],
          newsEvents: [
            {
              id: 'stream-related-stock',
              recordType: 'news',
              eventType: 'informational',
              dayOffset: -1,
              time: 9.5,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              title: '台積電先進封裝訂單能見度拉長',
              source: '經濟日報',
            },
          ],
        })}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '查看收盤分析' }))

    const payload = onNavigateDaily.mock.calls[0][0]
    expect(payload.raw).toEqual(
      expect.objectContaining({ relatedStocks: [{ code: '2330', name: '台積電' }] })
    )
    expect(extractEventPrimaryStockCode(payload)).toBe('2330')
  })

  it('does not cap the canonical stream at three items after portfolio filtering', () => {
    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3013'],
          newsEvents: Array.from({ length: 5 }, (_item, index) => ({
            id: `stream-holding-${index}`,
            dayOffset: index,
            time: 9 + index,
            ticker: '3013',
            title: `晟銘電事件 ${index + 1}`,
            source: '事件資料',
          })),
        })}
      />
    )

    expect(document.querySelectorAll('.news-canonical-stream-item')).toHaveLength(5)
    expect(screen.getByTestId('news-layout')).toHaveTextContent('晟銘電事件 5')
  })

  it('honors the holding query passed from the holding drawer', () => {
    window.history.pushState(null, '', '/portfolio/me/news?newsView=stream&holding=3017')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3017', '3013'],
          newsEvents: [
            {
              id: 'stream-holding',
              dayOffset: 0,
              time: 10,
              ticker: '3017',
              title: '奇鋐 Q1 營收創高',
              source: 'MoneyDJ',
            },
            {
              id: 'stream-other',
              dayOffset: 0,
              time: 11,
              ticker: '3013',
              title: '晟銘電法說會',
              source: '經濟日報',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('news-layout')).toHaveTextContent('奇鋐 Q1 營收創高')
    expect(screen.getByTestId('news-layout')).not.toHaveTextContent('晟銘電法說會')
  })

  it('honors the holding plus industry query passed from the holding drawer on the timeline', () => {
    mockMatchMedia(false)
    window.history.pushState(
      null,
      '',
      '/portfolio/me/news?newsView=timeline&industry=光通訊&holding=702157'
    )

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['702157', '3017'],
          newsEvents: [
            {
              id: 'same-industry-selected-stock',
              lane: 'industry',
              dayOffset: 0,
              time: 10,
              stockCodes: [{ code: '702157', industry: '光通訊' }],
              title: '光通訊訂單回溫',
              source: 'MoneyDJ',
            },
            {
              id: 'other-industry-selected-stock',
              lane: 'industry',
              dayOffset: 0,
              time: 11,
              stockCodes: [{ code: '702157', industry: '散熱' }],
              title: '散熱族群報價上修',
              source: '經濟日報',
            },
            {
              id: 'same-industry-other-stock',
              lane: 'industry',
              dayOffset: 0,
              time: 12,
              stockCodes: [{ code: '3017', industry: '光通訊' }],
              title: '其他光通訊事件',
              source: '事件資料',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('news-industry-scope')).toHaveTextContent('篩選：光通訊')
    expect(screen.getByTestId('information-timeline')).toHaveTextContent('光通訊訂單回溫')
    expect(screen.getByTestId('information-timeline')).not.toHaveTextContent('散熱族群報價上修')
    expect(screen.getByTestId('information-timeline')).not.toHaveTextContent('其他光通訊事件')
  })

  it('keeps holding-scoped timeline events when current events have no industry metadata', () => {
    mockMatchMedia(false)
    window.history.pushState(
      null,
      '',
      '/portfolio/me/news?newsView=timeline&industry=光通訊&holding=702157'
    )

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['702157', '3017'],
          newsEvents: [
            {
              id: 'untagged-selected-stock',
              lane: 'news',
              dayOffset: 0,
              time: 10,
              ticker: '702157',
              title: '未標產業但屬於華星光事件',
              source: '事件資料',
            },
            {
              id: 'untagged-other-stock',
              lane: 'news',
              dayOffset: 0,
              time: 11,
              ticker: '3017',
              title: '未標產業但屬於其他持股',
              source: '事件資料',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('news-industry-scope')).toHaveTextContent('篩選：光通訊')
    expect(screen.getByTestId('information-timeline')).toHaveTextContent('未標產業但屬於華星光事件')
    expect(screen.getByTestId('information-timeline')).not.toHaveTextContent(
      '未標產業但屬於其他持股'
    )
  })

  it('filters the canonical timeline to portfolio holdings', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3017'],
          newsEvents: [
            {
              id: 'holding-event',
              lane: 'earnings',
              dayOffset: 0,
              time: 13,
              ticker: '3017',
              title: '奇鋐法人說明會',
              source: '公開資訊觀測站',
            },
            {
              id: 'outside-event',
              lane: 'earnings',
              dayOffset: 0,
              time: 14,
              ticker: '1513',
              title: '中興電法人說明會',
              source: '公開資訊觀測站',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('information-timeline')).toHaveTextContent('奇鋐法人說明會')
    expect(screen.getByTestId('information-timeline')).not.toHaveTextContent('中興電法人說明會')
  })

  it('does not let untagged news (empty stockCodes from finmind-news) bypass holding filter', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3017'],
          newsEvents: [
            {
              id: 'holding-event',
              lane: 'earnings',
              dayOffset: 1,
              time: 13,
              ticker: '3017',
              title: '奇鋐法人說明會',
              source: '公開資訊觀測站',
            },
            {
              // Untagged corporate news — empty stockCodes but NOT a public
              // market event. Per Codex Round 4 hardening: source allowlist
              // gates this from leaking into pinned-holding timelines.
              id: 'untagged-corporate-news',
              lane: 'earnings',
              dayOffset: 2,
              time: 10,
              title: '某公司新聞被爬蟲漏標股票',
              source: 'finmind-news',
              stocks: [],
            },
            {
              // marketContext alone is not enough when a concrete stock code
              // exists; otherwise one stock-specific row can leak into every
              // holding-scoped timeline. Cover both ticker and stockCode
              // shapes because API/news adapters have used both.
              id: 'stock-specific-market-context',
              lane: 'earnings',
              dayOffset: 2,
              time: 11,
              title: '中興電法人說明會',
              source: 'finmind-news',
              ticker: '1513',
              marketContext: true,
            },
            {
              id: 'stock-code-market-context',
              lane: 'earnings',
              dayOffset: 2,
              time: 11.5,
              title: '中興電股東會',
              source: 'finmind-news',
              stockCode: '1513',
              marketContext: true,
            },
          ],
        })}
      />
    )

    const timeline = screen.getByTestId('information-timeline')
    expect(timeline).toHaveTextContent('奇鋐法人說明會')
    expect(timeline).not.toHaveTextContent('某公司新聞被爬蟲漏標股票')
    expect(timeline).not.toHaveTextContent('中興電法人說明會')
    expect(timeline).not.toHaveTextContent('中興電股東會')
  })

  it('lets public market events (FOMC / 月營收 / 財報季) bypass holding scope filter', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['3017'],
          newsEvents: [
            {
              id: 'holding-event',
              lane: 'earnings',
              dayOffset: 1,
              time: 13,
              ticker: '3017',
              title: '奇鋐法人說明會',
              source: '公開資訊觀測站',
            },
            {
              id: 'public-fomc',
              lane: 'policy',
              dayOffset: 5,
              time: 14,
              title: 'FOMC 利率決議',
              source: 'auto-calendar',
              stocks: [],
            },
            {
              // V2 PR 7 (2026-06-01): default timeline window now 9-day
              // (-1 to +7) per NEWS-PAGE-SPEC §3.1. Public-market events
              // bypass holding scope but still need to be within the
              // visible range to render. Keep dayOffset within range.
              id: 'public-revenue',
              lane: 'earnings',
              dayOffset: 7,
              time: 16,
              title: '5 月營收公布截止',
              source: 'auto-calendar',
              stocks: [],
            },
            {
              id: 'outside-stock',
              lane: 'earnings',
              dayOffset: 1,
              time: 14,
              ticker: '1513',
              title: '中興電法人說明會',
              source: '公開資訊觀測站',
            },
          ],
        })}
      />
    )

    const timeline = screen.getByTestId('information-timeline')
    expect(timeline).toHaveTextContent('奇鋐法人說明會')
    expect(timeline).toHaveTextContent('FOMC 利率決議')
    expect(timeline).toHaveTextContent('5 月營收公布截止')
    expect(timeline).not.toHaveTextContent('中興電法人說明會')
  })

  it('keeps recent VM news-feed items visible on the canonical timeline', () => {
    mockMatchMedia(false)
    window.history.pushState(null, '', '/portfolio/me/news?newsView=timeline')

    render(
      <NewsAnalysisPanel
        {...buildProps({
          holdingCodes: ['2330'],
          newsEvents: [
            {
              // V2 PR 7 (2026-06-01): default 9-day window (-1 to +7) per
              // NEWS-PAGE-SPEC §3.1. Use dayOffset -1 (昨日) so item stays
              // visible under the new default.
              id: 'news-feed-tsmc',
              recordType: 'news',
              eventType: 'informational',
              dayOffset: -1,
              time: 9.5,
              relatedStocks: [{ code: '2330', name: '台積電' }],
              title: '台積電先進封裝接單升溫',
              source: '經濟日報',
            },
          ],
        })}
      />
    )

    expect(screen.getByTestId('information-timeline')).toHaveTextContent('台積電先進封裝接單升溫')
    expect(screen.getByText('昨日')).toBeInTheDocument()
  })

  it('uses the news-feed request only for canonical coverage, not legacy card rendering', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: MOCK_NEWS_ITEMS,
        coverage: { byStock: { 3017: { emptyReason: null }, 3013: { emptyReason: null } } },
      }),
    })

    render(<NewsAnalysisPanel {...buildProps({ holdingCodes: ['3017', '3013'] })} />)

    expect(screen.getByTestId('news-layout')).toHaveTextContent('目前沒有持倉相關新聞')
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/news-feed?')
    expect(screen.queryByText(MOCK_NEWS_ITEMS[0].title)).not.toBeInTheDocument()
  })
})

describe('components/NewsFeedSection', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    __resetNewsFeedRequestCacheForTests()
    window.history.pushState(null, '', '/')
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
      return
    }

    delete window.matchMedia
  })

  it('fetches news and renders cards with title, source, and stock chips', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    expect(screen.getByText('聯發科5G晶片出貨成長')).toBeInTheDocument()
    expect(screen.getAllByText('經濟日報').length).toBeGreaterThan(0)
    expect(screen.getAllByText('工商時報').length).toBeGreaterThan(0)
    expect(screen.getAllByText(/2330 台積電/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/2454 聯發科/).length).toBeGreaterThan(0)
    expect(screen.getByText(/2 則相關新聞/)).toBeInTheDocument()
  })

  it('strips impact judgment for insider self-news', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            title: '示範乙公告新產能進度',
            description: '市場解讀偏正向。',
            link: 'https://example.com/news/9990',
            pubDate: '2026-04-12T10:30:00Z',
            source: '經濟日報',
            relatedStocks: [{ code: '9990', name: '示範乙' }],
            impactJudgment: '利多',
            actionCta: '判讀影響',
            aiImpactPromptInput: '請判斷利多',
          },
        ],
      }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['9990']} viewMode="insider-compressed" />)
    })

    await waitFor(() => {
      expect(screen.getByText('示範乙公告新產能進度')).toBeInTheDocument()
    })

    expect(screen.getAllByText('利多')).toHaveLength(1)
    expect(screen.queryByText('→ 判讀影響')).not.toBeInTheDocument()
  })

  it('calls /api/news-feed with codes and days=8', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [] }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const url = fetchSpy.mock.calls[0][0]
    expect(url).toContain('/api/news-feed')
    expect(url).toContain('codes=')
    expect(url).toContain('days=8')
  })

  it('falls back to preview content when items array is empty', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: [] }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('這些新聞跟你組合有關')).toBeInTheDocument()
    })
    expect(screen.getByText(/2 則相關新聞|1 則相關新聞/)).toBeInTheDocument()
  })

  it('shows loading state during fetch', () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(new Promise(() => {}))

    render(<NewsFeedSection holdingCodes={['2330']} />)

    expect(screen.getByText(/新聞脈絡整理中/)).toBeInTheDocument()
    expect(document.querySelector('[data-skeleton]')).toBeTruthy()
  })

  it('shows fallback notice when fetch fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network error'))

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('網路不穩 · 自動重連中')).toBeInTheDocument()
    })
  })

  it('uses DataError degraded copy on mobile and never leaks the preview fallback label', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network error'))

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('網路不穩 · 自動重連中')).toBeInTheDocument()
    })

    expect(screen.queryByText('preview fallback')).not.toBeInTheDocument()
  })

  it('dedupes the same in-flight request across remounts', async () => {
    let resolveFetch
    const pendingFetch = new Promise((resolve) => {
      resolveFetch = resolve
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockReturnValue(pendingFetch)

    const firstRender = render(<NewsFeedSection holdingCodes={['2330', '2454']} />)

    expect(screen.getByText(/新聞脈絡整理中/)).toBeInTheDocument()
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    firstRender.unmount()
    render(<NewsFeedSection holdingCodes={['2454', '2330']} />)

    expect(fetchSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({ items: MOCK_NEWS_ITEMS }),
      })
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })
  })

  it('reuses the cached same-key result after remount instead of fetching again', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    const firstRender = render(<NewsFeedSection holdingCodes={['2330', '2454']} />)

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    firstRender.unmount()
    render(<NewsFeedSection holdingCodes={['2454', '2330']} />)

    await waitFor(() => {
      expect(screen.getByText('聯發科5G晶片出貨成長')).toBeInTheDocument()
    })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/新聞脈絡整理中/)).not.toBeInTheDocument()
  })

  it('shows the loading skeleton again when a new fetch starts after holdings change', async () => {
    const firstResponse = {
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    }
    let resolveSecondFetch
    const secondFetch = new Promise((resolve) => {
      resolveSecondFetch = resolve
    })

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(firstResponse)
      .mockReturnValueOnce(secondFetch)

    const { rerender } = render(<NewsFeedSection holdingCodes={['2330']} />)

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    rerender(<NewsFeedSection holdingCodes={['2454']} />)

    expect(screen.getByText(/新聞脈絡整理中/)).toBeInTheDocument()

    await act(async () => {
      resolveSecondFetch({
        ok: true,
        json: async () => ({ items: [MOCK_NEWS_ITEMS[1]] }),
      })
    })

    await waitFor(() => {
      expect(screen.getByText('聯發科5G晶片出貨成長')).toBeInTheDocument()
    })
  })

  it('keeps headline counters aligned with the filtered news cards', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '2330 台積電' }))

    expect(screen.getByText('1 則相關新聞')).toBeInTheDocument()
    expect(screen.getByText('未讀 1 則')).toBeInTheDocument()
    expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    expect(screen.queryByText('聯發科5G晶片出貨成長')).not.toBeInTheDocument()
  })

  it('renders nothing when holdingCodes is empty', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const { container } = render(<NewsFeedSection holdingCodes={[]} />)

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(container.innerHTML).toBe('')
  })

  it('news cards render impact badges and the daily handoff button', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    expect(screen.getAllByText(/→ 判讀影響/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/利多/).length).toBeGreaterThan(0)
  })

  it('uses the mobile single-column branch and keeps filters collapsed by default on <=768px', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    expect(screen.getByTestId('news-layout')).toHaveStyle({
      gridTemplateColumns: 'minmax(0, 1fr)',
    })
    expect(screen.getByTestId('news-hero-grid')).toHaveStyle({
      gridTemplateColumns: 'minmax(0, 1fr)',
    })
    expect(screen.getByTestId('news-hero-title')).toHaveStyle({
      fontSize: 'clamp(20px, 5vw, 28px)',
    })
    expect(screen.getAllByTestId('news-article-main')[0]).toHaveStyle({ minWidth: '0' })
    expect(screen.getAllByTestId('news-article-rail')[0]).toHaveStyle({ width: '100%' })
    expect(screen.getByTestId('news-side-notes')).toHaveStyle({ position: 'static' })
    expect(screen.getByTestId('news-filter-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByTestId('news-filter-summary')).toHaveTextContent(
      '預設：全部來源 / 全部影響 / 全部持股'
    )
    expect(screen.queryByTestId('news-side-notes-body')).not.toBeInTheDocument()

    const hero = screen.getByTestId('news-hero-grid')
    const sideNotes = screen.getByTestId('news-side-notes')
    const firstArticle = screen.getAllByTestId('news-article-card')[0]
    expect(hero.compareDocumentPosition(sideNotes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(
      sideNotes.compareDocumentPosition(firstArticle) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  // B-015 (full-sweep 2026-05-25): news cards surface their
  // priority tier via `data-priority-tier="holding|general|noise"`
  // so visual QA / e2e can distinguish high-relevance items from
  // background market context. Pre-fix every card shipped the
  // same `news-article-card` testid with no priority signal.
  it('B-015: NewsFeedCard ships data-priority-tier="holding" for items in holdingCodes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            title: '台積電法說',
            description: '營收創高',
            link: 'https://example.com/news/1',
            pubDate: '2026-04-12T10:30:00Z',
            source: '經濟日報',
            relatedStocks: [{ code: '2330', name: '台積電' }],
          },
          {
            title: '產業背景觀察',
            description: '一般市場觀察',
            link: 'https://example.com/news/2',
            pubDate: '2026-04-12T08:00:00Z',
            source: '工商時報',
            relatedStocks: [{ code: '2354', name: '鴻準' }],
          },
        ],
      }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說')).toBeInTheDocument()
    })

    const cards = screen.getAllByTestId('news-article-card')
    // First card: 2330 is in holdingCodes → 'holding' tier.
    expect(cards[0].getAttribute('data-priority-tier')).toBe('holding')
    // Second card: 2354 not in holdingCodes, neutral impact, no
    // suppression → falls through to 'general'.
    expect(cards[1].getAttribute('data-priority-tier')).toBe('general')
  })

  it('limits mobile news to the first 10 cards before the expand-more button', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: buildMockNewsItems(12) }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('新聞測試 1')).toBeInTheDocument()
    })

    expect(screen.getAllByTestId('news-article-card')).toHaveLength(10)
    expect(screen.queryByText('新聞測試 11')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '展開更多 2 則' }))

    expect(screen.getAllByTestId('news-article-card')).toHaveLength(12)
    expect(screen.getByText('新聞測試 12')).toBeInTheDocument()
  })

  it('expands mobile filters when the toggle is pressed', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    await waitFor(() => {
      expect(screen.getByTestId('news-filter-toggle')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('news-filter-toggle'))

    expect(screen.getByTestId('news-filter-toggle')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('news-side-notes-body')).toBeInTheDocument()
    expect(screen.getByText('來源篩選')).toBeInTheDocument()
    expect(screen.getByText('影響篩選')).toBeInTheDocument()
    expect(screen.getByTestId('news-filter-ticker-select')).toBeInTheDocument()
  })

  it('renders retry controls with DataError copy on mobile fetch failure', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('network error'))

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('網路不穩 · 自動重連中')).toBeInTheDocument()
    })

    expect(screen.queryByText('preview fallback')).not.toBeInTheDocument()
    expect(screen.getByText('再試一次')).toBeInTheDocument()
  })

  it('toggles a card to read-state when 標記已看 is clicked (Phase 0.3 R11)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330']} />)
    })

    await waitFor(() => {
      expect(screen.getByText('台積電法說會釋出樂觀展望')).toBeInTheDocument()
    })

    const markButtons = screen.getAllByRole('button', { name: '標記已看' })
    expect(markButtons.length).toBeGreaterThanOrEqual(1)

    fireEvent.click(markButtons[0])

    expect(screen.getAllByRole('button', { name: '已看' }).length).toBeGreaterThanOrEqual(1)
  })

  it('clears active filters when 全部清除 is clicked (Phase 0.3 R11)', async () => {
    mockMatchMedia(true)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({ items: MOCK_NEWS_ITEMS }),
    })

    await act(async () => {
      render(<NewsFeedSection holdingCodes={['2330', '2454']} />)
    })

    await waitFor(() => {
      expect(screen.getByTestId('news-filter-toggle')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByTestId('news-filter-toggle'))

    await waitFor(() => {
      expect(screen.getByTestId('news-filter-ticker-select')).toBeInTheDocument()
    })

    const tickerSelect = screen.getByTestId('news-filter-ticker-select')
    fireEvent.change(tickerSelect, { target: { value: '2330 台積電' } })

    expect(tickerSelect).toHaveValue('2330 台積電')

    const resetButton = screen.getByRole('button', { name: '全部清除' })
    expect(resetButton).not.toBeDisabled()
    fireEvent.click(resetButton)

    expect(tickerSelect).toHaveValue('全部持股')
  })
})

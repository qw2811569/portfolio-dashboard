// @vitest-environment jsdom
// @ts-check
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDailyPromptNewsKey } from '../../src/lib/dailyPromptEventSelector.js'
import {
  NEWS_EVENT_RETENTION_DAYS,
  collectProtectedNewsRefs,
  hasUserEventState,
  pruneExpiredNewsEvents,
  readProtectedNewsRefsFromStorage,
} from '../../src/lib/newsEventRetention.js'
import {
  _resetLocalStorageWriteFailureForTest,
  getLocalStorageWriteFailureSnapshot,
} from '../../src/lib/localStorageQuotaNotice.js'
import { savePortfolioDataSync } from '../../src/lib/portfolioUtils.js'

const TODAY = '2026-12-26'

function makeNews(id, date, overrides = {}) {
  return {
    id,
    recordType: 'news',
    type: 'news',
    source: 'rss-經濟日報',
    title: `假新聞 ${id}`,
    detail: '測試內容',
    date,
    eventDate: date,
    status: 'pending',
    stocks: ['台積電 2330'],
    ...overrides,
  }
}

function makeQuotaStorage(maxChars, seed = {}) {
  const map = new Map(Object.entries(seed))
  const totalChars = () =>
    [...map.entries()].reduce((sum, [k, v]) => sum + k.length + String(v).length, 0)
  return {
    data: map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      const next = String(v)
      const prev = map.has(k) ? k.length + String(map.get(k)).length : 0
      if (totalChars() - prev + k.length + next.length > maxChars) {
        const err = new Error('QuotaExceededError: storage full')
        err.name = 'QuotaExceededError'
        throw err
      }
      map.set(k, next)
    },
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
    clear: () => map.clear(),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  _resetLocalStorageWriteFailureForTest()
})

describe('N14 newsEventRetention', () => {
  it('prunes only expired, unreferenced, non-user news events and preserves every protected case', () => {
    const oldUnreferenced = makeNews('old-free', '2026-11-01') // 55 days old
    const oldReferencedByKey = makeNews('old-key', '2026-11-01')
    const oldReferencedById = makeNews('old-id', '2026-11-01')
    const oldBoundary = makeNews('boundary-30', '2026-11-26') // exactly 30 days old -> kept
    const recent = makeNews('recent-10', '2026-12-16') // 10 days old -> kept
    const missingDate = makeNews('no-date', '')
    const invalidDate = makeNews('bad-date', 'not-a-date')
    const scheduled = makeNews('auto-cal', '2026-10-01', {
      source: 'auto-calendar',
      recordType: 'event',
      type: 'earnings',
    })
    const manual = makeNews('manual-1', '2026-10-01', { source: 'manual' })
    const tracking = makeNews('tracking-1', '2026-10-01', { status: 'tracking' })
    const withPred = makeNews('pred-1', '2026-10-01', { pred: 'up' })
    const withLessons = makeNews('lessons-1', '2026-10-01', { lessons: '學到一課' })

    const reports = [
      { promptNewsKeys: [getDailyPromptNewsKey(oldReferencedByKey)] },
      { eventAssessments: [{ eventId: 'old-id' }] },
    ]
    const refs = collectProtectedNewsRefs(reports)

    const { events, prunedCount } = pruneExpiredNewsEvents(
      [
        oldUnreferenced,
        oldReferencedByKey,
        oldReferencedById,
        oldBoundary,
        recent,
        missingDate,
        invalidDate,
        scheduled,
        manual,
        tracking,
        withPred,
        withLessons,
      ],
      {
        todayKey: TODAY,
        retentionDays: NEWS_EVENT_RETENTION_DAYS,
        protectedKeys: refs.keys,
        protectedIds: refs.ids,
      }
    )

    expect(prunedCount).toBe(1)
    expect(events.map((e) => e.id)).toEqual([
      'old-key',
      'old-id',
      'boundary-30',
      'recent-10',
      'no-date',
      'bad-date',
      'auto-cal',
      'manual-1',
      'tracking-1',
      'pred-1',
      'lessons-1',
    ])
  })

  it('hasUserEventState detects predictions, tracking, closed status, and notes', () => {
    expect(hasUserEventState(makeNews('a', '2026-11-01'))).toBe(false)
    expect(hasUserEventState(makeNews('b', '2026-11-01', { status: 'closed' }))).toBe(true)
    expect(hasUserEventState(makeNews('c', '2026-11-01', { correct: false }))).toBe(true)
    expect(hasUserEventState(makeNews('d', '2026-11-01', { pred: 'neutral' }))).toBe(false)
  })

  it('readProtectedNewsRefsFromStorage fails closed on corrupt report JSON', () => {
    const corrupt = makeQuotaStorage(10000, { 'pf-me-analysis-history-v1': '{broken-json' })
    expect(readProtectedNewsRefsFromStorage('me', corrupt).ok).toBe(false)
  })

  it('savePortfolioDataSync prunes expired unreferenced news on save, skips pruning when report JSON is corrupt, and recovers quota once', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T10:00:00+08:00'))

    // 1. Normal news save prunes old unreferenced item while keeping recent & referenced
    const referenced = makeNews('old-ref', '2026-11-01')
    const storage1 = makeQuotaStorage(50000, {
      'pf-me-analysis-history-v1': JSON.stringify([
        { promptNewsKeys: [getDailyPromptNewsKey(referenced)] },
      ]),
    })
    vi.stubGlobal('localStorage', storage1)
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage1 })

    const res1 = savePortfolioDataSync('me', 'news-events-v1', [
      makeNews('old-drop', '2026-11-01'),
      referenced,
      makeNews('fresh', '2026-12-20'),
    ])
    expect(res1.saved).toBe(true)
    expect(JSON.parse(storage1.getItem('pf-me-news-events-v1') || '[]').map((e) => e.id)).toEqual([
      'old-ref',
      'fresh',
    ])

    // 2. Corrupt report JSON -> fail closed, keep everything
    const storage2 = makeQuotaStorage(50000, {
      'pf-me-analysis-history-v1': '{not-json',
    })
    vi.stubGlobal('localStorage', storage2)
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage2 })
    savePortfolioDataSync('me', 'news-events-v1', [
      makeNews('old-keep-when-corrupt', '2026-11-01'),
    ])
    expect(JSON.parse(storage2.getItem('pf-me-news-events-v1') || '[]').map((e) => e.id)).toEqual([
      'old-keep-when-corrupt',
    ])

    // 3. Tight quota: saving another key hits QuotaExceededError, prunes expired news, retries and succeeds
    const bigOldNews = makeNews('old-big', '2026-11-01', { detail: 'x'.repeat(800) })
    const initialNews = JSON.stringify([bigOldNews, makeNews('fresh-small', '2026-12-20')])
    const tightStorage = makeQuotaStorage(initialNews.length + 120, {
      'pf-me-news-events-v1': initialNews,
    })
    vi.stubGlobal('localStorage', tightStorage)
    Object.defineProperty(window, 'localStorage', { configurable: true, value: tightStorage })

    const recovered = savePortfolioDataSync('me', 'holdings-v2', [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 },
    ])
    expect(recovered.saved).toBe(true)
    expect(getLocalStorageWriteFailureSnapshot().failed).toBe(false)
    expect(
      JSON.parse(tightStorage.getItem('pf-me-news-events-v1') || '[]').map((e) => e.id)
    ).toEqual(['fresh-small'])

    // 4. Still full even after pruning -> reports visible quota-exceeded failure
    const fullStorage = makeQuotaStorage(10)
    vi.stubGlobal('localStorage', fullStorage)
    Object.defineProperty(window, 'localStorage', { configurable: true, value: fullStorage })
    const failed = savePortfolioDataSync('me', 'holdings-v2', [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 },
    ])
    expect(failed.saved).toBe(false)
    expect(getLocalStorageWriteFailureSnapshot().failed).toBe(true)
    expect(getLocalStorageWriteFailureSnapshot().quotaExceeded).toBe(true)
  })
})

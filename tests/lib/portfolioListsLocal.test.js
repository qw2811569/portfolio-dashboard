import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  ME_LISTS_HOST_KEY,
  ME_THESES_KEY,
  ME_TRADE_LOG_KEY,
  ME_WATCHLIST_DELETED_KEY,
  ME_WATCHLIST_KEY,
  computeMeListsPendingCount,
  deleteMeWatchlistCode,
  mergeAndSaveMeLists,
  readMeLists,
  renameMeWatchlistCode,
  saveMeListField,
  writeMeHostSyncRecord,
} from '../../src/lib/portfolioListsLocal.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  isValidPortfolioListsShape,
  legacySampleWatchlistFingerprint,
} from '../../src/lib/portfolioListsMerge.js'
import {
  __resetPortfolioListsSyncForTests,
  syncMePortfolioListsOnce,
} from '../../src/lib/portfolioListsSync.js'
import {
  _resetLocalStorageWriteFailureForTest,
  getLocalStorageWriteFailureSnapshot,
} from '../../src/lib/localStorageQuotaNotice.js'

const FAKE_SAMPLES = [
  {
    code: '9901',
    name: '假股一',
    currentPrice: 100,
    entryPrice: 95,
    asOf: null,
    status: '觀察中',
    catalyst: '假催化',
    scKey: 'warning',
    note: '假備註',
  },
]
const FAKE_SAMPLE_FINGERPRINTS = new Set(FAKE_SAMPLES.map(legacySampleWatchlistFingerprint))
import { savePortfolioData, loadPortfolioData } from '../../src/lib/portfolioUtils.js'
import { persistTradeApply } from '../../src/lib/tradeApply.js'

function createRealStorage() {
  const data = new Map()
  return {
    get length() {
      return data.size
    },
    key(index) {
      return Array.from(data.keys())[index] ?? null
    },
    getItem(key) {
      return data.has(String(key)) ? data.get(String(key)) : null
    },
    setItem(key, value) {
      data.set(String(key), String(value))
    },
    removeItem(key) {
      data.delete(String(key))
    },
    clear() {
      data.clear()
    },
  }
}

describe('portfolioListsLocal (real Map-backed Storage)', () => {
  let prevStorage
  let storage

  beforeEach(() => {
    prevStorage = globalThis.localStorage
    storage = createRealStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    })
  })

  it('Test #8: two tabs open concurrently each write one thesis; both survive in localStorage', () => {
    // Tab A read empty state, then writes thesis A.
    const tabAMerged = saveMeListField('theses', [
      { id: 'tA', stockId: '2330', reason: 'tab A', updatedAt: '2026-12-24T01:00:00.000Z' },
    ])
    expect(tabAMerged).toHaveLength(1)

    // Tab B still had empty in-memory state, then writes thesis B through the single entry.
    const tabBMerged = saveMeListField('theses', [
      { id: 'tB', stockId: '2317', reason: 'tab B', updatedAt: '2026-12-24T01:01:00.000Z' },
    ])
    expect(tabBMerged.map((t) => t.id).sort()).toEqual(['tA', 'tB'])

    const persisted = JSON.parse(storage.getItem(ME_THESES_KEY))
    expect(persisted.map((t) => t.id).sort()).toEqual(['tA', 'tB'])
  })

  it('Test #12: corrupt JSON is backed up to -unreadable and never silently overwritten', () => {
    const broken = '{"watchlist":[{broken'
    storage.setItem(ME_WATCHLIST_KEY, broken)
    storage.setItem(ME_TRADE_LOG_KEY, '{bad')
    storage.setItem(ME_THESES_KEY, 'not-json')
    storage.setItem(ME_WATCHLIST_DELETED_KEY, '[]')

    const lists = readMeLists()
    expect(lists.watchlist).toEqual([])
    expect(lists.tradeLog).toEqual([])
    expect(lists.theses).toEqual([])
    expect(lists.watchlistDeleted).toEqual({})

    expect(storage.getItem(`${ME_WATCHLIST_KEY}-unreadable`)).toBe(broken)
    expect(storage.getItem(`${ME_TRADE_LOG_KEY}-unreadable`)).toBe('{bad')
    expect(storage.getItem(`${ME_THESES_KEY}-unreadable`)).toBe('not-json')
    expect(storage.getItem(`${ME_WATCHLIST_DELETED_KEY}-unreadable`)).toBe('[]')
  })

  it('B-T1 & B-T2: non-me portfolios keep full-overwrite semantics so deletes and renames persist', async () => {
    storage.setItem(
      'pf-p2-watchlist-v1',
      JSON.stringify([
        { code: '9901', name: '甲' },
        { code: '9902', name: '乙' },
      ])
    )
    // Delete 9901 in p2.
    await savePortfolioData('p2', 'watchlist-v1', [{ code: '9902', name: '乙' }])
    const afterDelete = await loadPortfolioData('p2', 'watchlist-v1', [])
    expect(afterDelete.map((r) => r.code)).toEqual(['9902'])

    // Rename 9902 -> 9903 in p2.
    await savePortfolioData('p2', 'watchlist-v1', [{ code: '9903', name: '丙' }])
    const afterRename = await loadPortfolioData('p2', 'watchlist-v1', [])
    expect(afterRename.map((r) => r.code)).toEqual(['9903'])
  })

  it('B-T12: untouched sample rows alone yield 0 pending host changes', () => {
    storage.setItem(ME_WATCHLIST_KEY, JSON.stringify([...FAKE_SAMPLES]))
    writeMeHostSyncRecord(EMPTY_PORTFOLIO_LISTS)
    expect(readMeLists({ sampleFingerprints: FAKE_SAMPLE_FINGERPRINTS }).watchlist).toEqual([])
    expect(computeMeListsPendingCount({ sampleFingerprints: FAKE_SAMPLE_FINGERPRINTS })).toBe(0)
    expect(storage.getItem(ME_LISTS_HOST_KEY)).toBeTruthy()
  })

  it('atomically deletes and renames me watchlist items with tombstones', () => {
    saveMeListField('watchlist', [
      { code: '9901', name: 'Old', updatedAt: '2026-12-24T01:00:00.000Z' },
    ])
    const afterRename = renameMeWatchlistCode('9901', {
      code: '9902',
      name: 'New',
      updatedAt: '2026-12-24T01:05:00.000Z',
    })
    expect(afterRename.watchlist.map((r) => r.code)).toEqual(['9902'])
    expect(afterRename.watchlistDeleted['9901']).toBeTruthy()

    const afterDelete = deleteMeWatchlistCode('9902')
    expect(afterDelete.watchlist).toEqual([])
    expect(afterDelete.watchlistDeleted['9902']).toBeTruthy()
  })

  it.each([ME_WATCHLIST_KEY, ME_WATCHLIST_DELETED_KEY, ME_TRADE_LOG_KEY, ME_THESES_KEY])(
    'rolls back all 4 keys byte-for-byte when setItem throws on %s',
    (failKey) => {
      const initialWatch = JSON.stringify([
        { code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' },
      ])
      const initialTrades = JSON.stringify([
        {
          id: 'tr-1',
          date: '2026-12-24',
          time: '09:30',
          action: '買進',
          code: '2330',
          qty: 1000,
          price: 900,
        },
      ])
      // Leave watchlistDeleted and theses absent (null) to verify Pass-1 removal rollback too.
      storage.setItem(ME_WATCHLIST_KEY, initialWatch)
      storage.setItem(ME_TRADE_LOG_KEY, initialTrades)

      const origSetItem = storage.setItem.bind(storage)
      storage.setItem = (k, v) => {
        if (k === failKey) {
          const err = new Error('QuotaExceededError')
          err.name = 'QuotaExceededError'
          throw err
        }
        origSetItem(k, v)
      }

      const result = mergeAndSaveMeLists({
        watchlist: [{ code: '2317', name: '鴻海', updatedAt: '2026-12-24T02:00:00.000Z' }],
        watchlistDeleted: { 9901: '2026-12-24T02:00:00.000Z' },
        tradeLog: [
          {
            id: 'tr-2',
            date: '2026-12-24',
            time: '10:00',
            action: '買進',
            code: '2317',
            qty: 1000,
            price: 200,
          },
        ],
        theses: [
          { id: 'th-1', stockId: '2330', reason: 'test', updatedAt: '2026-12-24T02:00:00.000Z' },
        ],
      })

      expect(result.written).toBe(false)
      expect(result.error?.name).toBe('QuotaExceededError')
      expect(storage.getItem(ME_WATCHLIST_KEY)).toBe(initialWatch)
      expect(storage.getItem(ME_WATCHLIST_DELETED_KEY)).toBeNull()
      expect(storage.getItem(ME_TRADE_LOG_KEY)).toBe(initialTrades)
      expect(storage.getItem(ME_THESES_KEY)).toBeNull()
    }
  )

  it('savePortfolioData does not broadcast when me list write fails', async () => {
    const events = []
    const onWatch = () => events.push('watchlist')
    window.addEventListener('pf:watchlist-sync', onWatch)
    const origSetItem = storage.setItem.bind(storage)
    storage.setItem = (k, v) => {
      if (k === ME_WATCHLIST_KEY) throw new Error('QuotaExceededError')
      origSetItem(k, v)
    }

    await savePortfolioData('me', 'watchlist-v1', [{ code: '2330', name: '台積電' }])
    window.removeEventListener('pf:watchlist-sync', onWatch)
    expect(storage.getItem(ME_WATCHLIST_KEY)).toBeNull()
    expect(events).toEqual([])
  })

  it('N14: mergeAndSaveMeLists reports quota alert without touching news and clears after write succeeds', () => {
    _resetLocalStorageWriteFailureForTest()
    const newsKey = 'pf-me-news-events-v1'
    const originalNews = JSON.stringify([
      {
        id: 'news-old-1',
        date: '2026-01-01',
        recordType: 'news',
        title: '舊新聞保留不可刪',
        source: 'rss',
      },
    ])
    storage.setItem(newsKey, originalNews)

    const origSetItem = storage.setItem.bind(storage)
    storage.setItem = (k, v) => {
      if (k === ME_WATCHLIST_KEY) {
        const err = new Error('Storage full')
        err.name = 'QuotaExceededError'
        throw err
      }
      origSetItem(k, v)
    }

    const failed = mergeAndSaveMeLists({
      watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-26T01:00:00.000Z' }],
    })
    expect(failed.written).toBe(false)
    expect(failed.error?.name).toBe('QuotaExceededError')
    expect(getLocalStorageWriteFailureSnapshot()).toMatchObject({
      failed: true,
      quotaExceeded: true,
      failedKey: ME_WATCHLIST_KEY,
    })
    expect(storage.getItem(newsKey)).toBe(originalNews)

    storage.setItem = origSetItem
    const recovered = mergeAndSaveMeLists({
      watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-26T02:00:00.000Z' }],
    })
    expect(recovered.written).toBe(true)
    expect(getLocalStorageWriteFailureSnapshot().failed).toBe(false)
    expect(storage.getItem(newsKey)).toBe(originalNews)
    _resetLocalStorageWriteFailureForTest()
  })

  it('Fix 2: pf-me-lists-host-v1 stores only 14-char cyrb53 hashes, not full row payloads', () => {
    const marker = 'LONG-PRIVATE-THESIS-BODY'
    writeMeHostSyncRecord({
      ...EMPTY_PORTFOLIO_LISTS,
      theses: [
        { id: 't1', stockId: '2330', reason: marker, updatedAt: '2026-12-24T01:00:00.000Z' },
      ],
    })
    const raw = storage.getItem(ME_LISTS_HOST_KEY)
    expect(raw).not.toContain(marker)
    const parsed = JSON.parse(raw)
    expect(Object.values(parsed.theses)).toEqual([expect.stringMatching(/^[0-9a-f]{14}$/)])
  })

  it.each([
    ['non-string', 12345],
    ['invalid-date', 'not-a-date'],
  ])(
    'B-fix-3 #5: filters %s watchlistDeleted value, preserves raw backup, and syncs valid entries',
    async (_label, badValue) => {
      const raw = JSON.stringify({
        2330: '2026-12-24T01:00:00.000Z',
        9901: badValue,
        2317: '2026-12-24T02:00:00.000Z',
      })
      storage.setItem(ME_WATCHLIST_DELETED_KEY, raw)
      const lists = readMeLists()
      expect(lists.watchlistDeleted).toEqual({
        2330: '2026-12-24T01:00:00.000Z',
        2317: '2026-12-24T02:00:00.000Z',
      })
      expect(isValidPortfolioListsShape(lists)).toBe(true)
      expect(storage.getItem(`${ME_WATCHLIST_DELETED_KEY}-unreadable`)).toBe(raw)

      __resetPortfolioListsSyncForTests()
      let sentBody = null
      const fetchImpl = vi.fn(async (_url, init) => {
        sentBody = JSON.parse(init.body)
        return { ok: true, json: async () => ({ ok: true, lists }) }
      })
      const res = await syncMePortfolioListsOnce({ fetchImpl })
      expect(res.ok).toBe(true)
      expect(sentBody.lists.watchlistDeleted).toEqual({
        2330: '2026-12-24T01:00:00.000Z',
        2317: '2026-12-24T02:00:00.000Z',
      })
    }
  )

  it('B-fix-3 #6.2: persistTradeApply merges with existing me tradeLog before writing', async () => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
    try {
      const existingTrade = {
        id: 'tab-a-1',
        date: '2026/12/24',
        time: '09:30',
        action: '買進',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 900,
        loggedAt: '2026-12-24T01:30:00.000Z',
      }
      storage.setItem(ME_TRADE_LOG_KEY, JSON.stringify([existingTrade]))

      await persistTradeApply({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
        // Stale in-memory tradeLog (missing tab A's write).
        tradeLog: [],
        trades: [
          {
            action: '買進',
            code: '2317',
            name: '鴻海',
            qty: 1000,
            price: 200,
            date: '2026/12/24',
            time: '10:00',
          },
        ],
        disclaimerAckedAt: '2026-12-24T02:00:00.000Z',
        now: new Date('2026-12-24T02:00:00.000Z'),
      })

      const stored = JSON.parse(storage.getItem(ME_TRADE_LOG_KEY))
      expect(stored.map((t) => t.code).sort()).toEqual(['2317', '2330'])
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('B-fix-5: keeps the newer tombstone timestamp for duplicate trimmed keys regardless of order', () => {
    const older = '2026-12-20T01:00:00.000Z'
    const newer = '2026-12-24T05:00:00.000Z'
    const cases = [
      `{"2330":"${newer}","2330 ":"${older}"}`,
      `{"2330 ":"${older}","2330":"${newer}"}`,
      `{"2330 ":"${newer}","2330":"${older}"}`,
    ]
    for (const raw of cases) {
      storage.setItem(ME_WATCHLIST_DELETED_KEY, raw)
      expect(readMeLists().watchlistDeleted).toEqual({ 2330: newer })
    }
  })
})

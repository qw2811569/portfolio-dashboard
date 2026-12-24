import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { resolveListsSyncNoticeText } from '../../src/components/common/ListsSyncNotice.jsx'
import { usePortfolioListsSync } from '../../src/hooks/usePortfolioListsSync.js'
import { useThesisTracking } from '../../src/hooks/useThesisTracking.js'
import {
  ME_LISTS_HOST_KEY,
  ME_THESES_KEY,
  ME_WATCHLIST_KEY,
  broadcastThesesSync,
  readMeLists,
  saveMeListField,
  writeMeHostSyncRecord,
} from '../../src/lib/portfolioListsLocal.js'
import {
  __resetPortfolioListsSyncForTests,
  getPortfolioListsSyncSnapshot,
  setBackupImportReviewOpen,
  syncMePortfolioListsOnce,
} from '../../src/lib/portfolioListsSync.js'
import { EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'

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

describe('portfolioListsSync', () => {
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
    __resetPortfolioListsSyncForTests()
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: prevStorage,
      configurable: true,
      writable: true,
    })
    __resetPortfolioListsSyncForTests()
  })

  it('Test #9: local edit made while sync POST is in flight survives when reply arrives', async () => {
    saveMeListField('watchlist', [
      { code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' },
    ])

    let resolveFetch
    const fetchImpl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )
    const applyMergedLists = vi.fn()

    const syncPromise = syncMePortfolioListsOnce({
      fetchImpl,
      getActivePortfolioId: () => 'me',
      applyMergedLists,
    })

    // User adds 2317 while POST is in flight.
    saveMeListField('watchlist', [
      { code: '2317', name: '鴻海', updatedAt: '2026-12-24T01:01:00.000Z' },
    ])

    // Host replies with only 2330 (pre-edit snapshot).
    resolveFetch({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
      }),
    })

    await syncPromise
    const saved = readMeLists()
    expect(saved.watchlist.map((r) => r.code).sort()).toEqual(['2317', '2330'])
    expect(applyMergedLists).toHaveBeenCalled()
  })

  it('Test #10: reply arriving after switching away from me is discarded without writing', async () => {
    let activePid = 'me'
    let resolveFetch
    const fetchImpl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )
    const applyMergedLists = vi.fn()

    const syncPromise = syncMePortfolioListsOnce({
      fetchImpl,
      getActivePortfolioId: () => activePid,
      applyMergedLists,
    })

    activePid = 'p2'
    resolveFetch({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '9901', name: '假股', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
      }),
    })

    const result = await syncPromise
    expect(result.discarded).toBe('portfolio-changed')
    expect(readMeLists().watchlist).toEqual([])
    expect(applyMergedLists).not.toHaveBeenCalled()
  })

  it('Test #11: 401/500/503/timeout leave localStorage unchanged and report pendingCount N, clearing on recovery', async () => {
    saveMeListField('watchlist', [
      { code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' },
    ])
    const beforeRaw = storage.getItem(ME_WATCHLIST_KEY)

    for (const failMode of [401, 500, 503, 'timeout']) {
      const fetchImpl =
        failMode === 'timeout'
          ? vi.fn().mockRejectedValue(new Error('AbortError'))
          : vi.fn().mockResolvedValue({ ok: false, status: failMode })

      const res = await syncMePortfolioListsOnce({ fetchImpl })
      expect(res.ok).toBe(false)
      expect(storage.getItem(ME_WATCHLIST_KEY)).toBe(beforeRaw)
      const snap = getPortfolioListsSyncSnapshot()
      expect(snap.status).toBe('error')
      expect(snap.pendingCount).toBe(1)
    }

    // Recovery clears pendingCount.
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        lists: readMeLists(),
      }),
    })
    const recovered = await syncMePortfolioListsOnce({ fetchImpl: okFetch })
    expect(recovered.ok).toBe(true)
    const afterSnap = getPortfolioListsSyncSnapshot()
    expect(afterSnap.status).toBe('synced')
    expect(afterSnap.pendingCount).toBe(0)
  })

  it('B-T10: discards host reply while backup import review dialog is open', async () => {
    setBackupImportReviewOpen(true)
    const fetchImpl = vi.fn()
    const res = await syncMePortfolioListsOnce({ fetchImpl })
    expect(res.skipped).toBe('backup-import-paused')
    expect(fetchImpl).not.toHaveBeenCalled()
    setBackupImportReviewOpen(false)
  })

  it('B-T4: empty browser updates useThesisTracking live when host sync broadcasts new thesis', () => {
    const { result } = renderHook(() => useThesisTracking('me'))
    expect(result.current.theses).toEqual([])

    act(() => {
      storage.setItem(
        ME_THESES_KEY,
        JSON.stringify([
          {
            id: 't-host',
            stockId: '9901',
            reason: 'from host',
            updatedAt: '2026-12-24T01:00:00.000Z',
          },
        ])
      )
      broadcastThesesSync('me')
    })

    expect(result.current.theses).toHaveLength(1)
    expect(result.current.theses[0].stockId).toBe('9901')
    expect(result.current.theses[0].reason).toBe('from host')
  })

  it('B-T8: direct localStorage edit outside write entry is sent on next sync', async () => {
    writeMeHostSyncRecord(EMPTY_PORTFOLIO_LISTS)
    storage.setItem(
      ME_WATCHLIST_KEY,
      JSON.stringify([{ code: '2454', name: '聯發科', updatedAt: '2026-12-24T01:00:00.000Z' }])
    )
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, lists: readMeLists() }),
    })
    await syncMePortfolioListsOnce({ fetchImpl })
    const body = JSON.parse(fetchImpl.mock.calls[0][1].body)
    expect(body.lists.watchlist.map((r) => r.code)).toEqual(['2454'])
  })

  it('Fix 1: marks status error and skips host fingerprint when saving host reply throws', async () => {
    const origSetItem = storage.setItem.bind(storage)
    storage.setItem = (k, v) => {
      if (k === ME_WATCHLIST_KEY || k === ME_LISTS_HOST_KEY) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      origSetItem(k, v)
    }
    const applyMergedLists = vi.fn()
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
      }),
    })

    const res = await syncMePortfolioListsOnce({ fetchImpl, applyMergedLists })
    expect(res).toEqual({ ok: false, error: 'local-storage-write-failed' })
    expect(storage.getItem(ME_LISTS_HOST_KEY)).toBeNull()
    expect(applyMergedLists).not.toHaveBeenCalled()
    expect(getPortfolioListsSyncSnapshot().status).toBe('error')
    expect(getPortfolioListsSyncSnapshot().errorKind).toBe('storage-full')
  })

  it('Fix 3: sends a third round when user edits mid-flight during round 2, while capping passive retries', async () => {
    saveMeListField('watchlist', [
      { code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' },
    ])
    const resolvers = []
    const sentCodes = []
    const fetchImpl = vi.fn((_url, init) => {
      const parsed = JSON.parse(init.body)
      sentCodes.push(parsed.lists.watchlist.map((r) => r.code).sort())
      return new Promise((resolve) => {
        resolvers.push(resolve)
      })
    })
    const okReply = (watchlist) => ({
      ok: true,
      json: async () => ({ ok: true, lists: { ...EMPTY_PORTFOLIO_LISTS, watchlist } }),
    })

    // Round 1 starts with [2330].
    const p1 = syncMePortfolioListsOnce({ fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    // Edit 1 during Round 1 -> schedules Round 2.
    saveMeListField('watchlist', [
      { code: '2317', name: '鴻海', updatedAt: '2026-12-24T01:01:00.000Z' },
    ])
    resolvers[0](okReply([{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }]))
    await p1
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))

    // Edit 2 during Round 2 -> MUST schedule Round 3 automatically!
    saveMeListField('watchlist', [
      { code: '2454', name: '聯發科', updatedAt: '2026-12-24T01:02:00.000Z' },
    ])
    resolvers[1](
      okReply([
        { code: '2317', name: '鴻海', updatedAt: '2026-12-24T01:01:00.000Z' },
        { code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' },
      ])
    )
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3))
    resolvers[2](okReply(readMeLists().watchlist))
    await new Promise((r) => setTimeout(r, 0))
    expect(sentCodes[2]).toEqual(['2317', '2330', '2454'])

    // Passive anti-loop check: host drops a row with no new user edit -> stops at 2 rounds.
    __resetPortfolioListsSyncForTests()
    const dropFetch = vi.fn().mockResolvedValue(okReply([]))
    await syncMePortfolioListsOnce({ fetchImpl: dropFetch })
    await new Promise((r) => setTimeout(r, 0))
    expect(dropFetch).toHaveBeenCalledTimes(2)
  })

  it('B-fix-2: updates screen lists even when only pf-me-lists-host-v1 fails to write', async () => {
    const origSetItem = storage.setItem.bind(storage)
    storage.setItem = (k, v) => {
      if (k === ME_LISTS_HOST_KEY) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      origSetItem(k, v)
    }

    const hostLists = {
      ...EMPTY_PORTFOLIO_LISTS,
      watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
      tradeLog: [
        {
          id: 'tr-1',
          date: '2026-12-24',
          time: '09:30',
          action: '買進',
          code: '2330',
          qty: 1000,
          price: 900,
        },
      ],
      theses: [
        {
          id: 'th-1',
          stockId: '2330',
          reason: 'host thesis',
          updatedAt: '2026-12-24T01:00:00.000Z',
        },
      ],
    }
    const applyMergedLists = vi.fn()
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, lists: hostLists }),
    })

    const res = await syncMePortfolioListsOnce({ fetchImpl, applyMergedLists })
    expect(res.ok).toBe(false)
    expect(res.error).toBe('host-sync-record-write-failed')
    expect(storage.getItem(ME_LISTS_HOST_KEY)).toBeNull()
    expect(applyMergedLists).toHaveBeenCalledTimes(1)
    const applied = applyMergedLists.mock.calls[0][0]
    expect(applied.watchlist.map((r) => r.code)).toEqual(['2330'])
    expect(applied.tradeLog.map((r) => r.id)).toEqual(['tr-1'])
    expect(applied.theses.map((r) => r.id)).toEqual(['th-1'])

    const persisted = readMeLists()
    expect(persisted.watchlist.map((r) => r.code)).toEqual(['2330'])
    expect(persisted.tradeLog.map((r) => r.id)).toEqual(['tr-1'])
    expect(persisted.theses.map((r) => r.id)).toEqual(['th-1'])

    const snap = getPortfolioListsSyncSnapshot()
    expect(snap.status).toBe('error')
    expect(snap.status).not.toBe('synced')
    expect(snap.pendingCount).toBe(3)
  })

  it('B-fix-3 #4: clears stuck loading state and re-syncs after closing import dialog when reply was discarded', async () => {
    let resolveFirst
    let calls = 0
    const fetchImpl = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          lists: {
            ...EMPTY_PORTFOLIO_LISTS,
            watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
          },
        }),
      })
    })

    const p1 = syncMePortfolioListsOnce({ fetchImpl })
    expect(getPortfolioListsSyncSnapshot().status).toBe('loading')
    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: true,
        snapshot: getPortfolioListsSyncSnapshot(),
      })
    ).toBe('正在讀主機上的清單…')

    setBackupImportReviewOpen(true)
    resolveFirst({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '9901', name: '丟棄', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
      }),
    })
    const firstResult = await p1
    expect(firstResult).toEqual({ ok: true, discarded: 'backup-import-paused' })
    expect(getPortfolioListsSyncSnapshot().status).toBe('idle')
    expect(readMeLists().watchlist).toEqual([])

    setBackupImportReviewOpen(false)
    await vi.waitFor(() => expect(calls).toBe(2))
    await vi.waitFor(() => expect(getPortfolioListsSyncSnapshot().status).toBe('synced'))
    expect(getPortfolioListsSyncSnapshot().hasLoadedOnce).toBe(true)
    expect(readMeLists().watchlist.map((r) => r.code)).toEqual(['2330'])
    expect(
      resolveListsSyncNoticeText({
        portfolioId: 'me',
        isListEmpty: false,
        snapshot: getPortfolioListsSyncSnapshot(),
      })
    ).toBeNull()
  })

  it('B-fix-3 #6.1: non-owner portfolio is blocked at both syncMePortfolioListsOnce and usePortfolioListsSync', async () => {
    const fetchImpl = vi.fn()
    const directRes = await syncMePortfolioListsOnce({
      fetchImpl,
      getActivePortfolioId: () => 'p2',
    })
    expect(directRes).toEqual({ ok: false, skipped: 'non-owner' })
    expect(fetchImpl).not.toHaveBeenCalled()

    renderHook(() =>
      usePortfolioListsSync({
        ready: true,
        activePortfolioId: 'p2',
        fetchImpl,
      })
    )
    act(() => {
      window.dispatchEvent(new Event('online'))
      window.dispatchEvent(new Event('focus'))
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(getPortfolioListsSyncSnapshot()).toMatchObject({
      isLocalOnly: true,
      portfolioId: 'p2',
    })
  })

  it('B-fix-3 #6.4: mid-flight host reply is discarded without write when import review dialog opens', async () => {
    let resolveFetch
    const fetchImpl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve
        })
    )
    const applyMergedLists = vi.fn()

    const pending = syncMePortfolioListsOnce({ fetchImpl, applyMergedLists })
    setBackupImportReviewOpen(true)
    resolveFetch({
      ok: true,
      json: async () => ({
        ok: true,
        lists: {
          ...EMPTY_PORTFOLIO_LISTS,
          watchlist: [{ code: '9901', name: '不該寫', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
      }),
    })
    const res = await pending
    expect(res).toEqual({ ok: true, discarded: 'backup-import-paused' })
    expect(readMeLists().watchlist).toEqual([])
    expect(applyMergedLists).not.toHaveBeenCalled()
  })

  it('B-fix-3 #6.5: host thesis reply updates useThesisTracking live via usePortfolioListsSync', async () => {
    const hostLists = {
      ...EMPTY_PORTFOLIO_LISTS,
      theses: [
        {
          id: 'th-host',
          stockId: '2330',
          reason: '主機同步的理由',
          status: 'active',
          updatedAt: '2026-12-24T01:00:00.000Z',
        },
      ],
    }
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, lists: hostLists }),
    })

    const { result } = renderHook(() => {
      const thesisState = useThesisTracking('me')
      usePortfolioListsSync({
        ready: true,
        activePortfolioId: 'me',
        fetchImpl,
      })
      return thesisState
    })

    await vi.waitFor(() => {
      expect(result.current.theses.map((t) => t.id)).toContain('th-host')
    })
    expect(result.current.theses[0].reason).toBe('主機同步的理由')
  })
})

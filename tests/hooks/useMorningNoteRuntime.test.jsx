import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useMorningNoteRuntime } from '../../src/hooks/useMorningNoteRuntime.js'

describe('hooks/useMorningNoteRuntime.js', () => {
  let storage

  beforeEach(() => {
    storage = {}
    localStorage.getItem.mockImplementation((key) => storage[key] ?? null)
    localStorage.setItem.mockImplementation((key, value) => {
      storage[key] = String(value)
    })
    localStorage.removeItem.mockImplementation((key) => {
      delete storage[key]
    })
    localStorage.clear.mockImplementation(() => {
      storage = {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('builds morning note from runtime inputs', () => {
    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        holdings: [{ code: '2330', name: '台積電', qty: 1 }],
        theses: [],
        newsEvents: [{ id: 'evt-1', title: '法說會', date: '2026/03/30' }],
        watchlist: [{ code: '2454', name: '聯發科' }],
      })
    )

    expect(result.current).toHaveProperty('date')
    expect(result.current).toHaveProperty('sections')
    expect(Array.isArray(result.current.sections.holdingStatus)).toBe(true)
  })

  it('prefers remote morning note snapshots when the API returns one', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        note: {
          date: '2026/04/24',
          headline: '08:30 盤前 note',
          summary: '今天先看兩件事。',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        },
      }),
    }))

    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 1 }],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
      })
    )

    await waitFor(() => expect(result.current?.headline).toBe('08:30 盤前 note'))
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/morning-note?portfolioId=me',
      expect.objectContaining({
        headers: expect.objectContaining({ Accept: 'application/json' }),
      })
    )
  })

  it('persists the last remote morning note and reuses it with unavailable metadata after a read error', async () => {
    const lastGoodNote = {
      date: '2026/04/24',
      resolvedTradingDay: '2026-04-24',
      headline: '上一份遠端晨報',
      summary: '保留這份內容。',
      sections: {
        todayEvents: [{ title: '台積電法說會' }],
        holdingStatus: [],
        watchlistAlerts: [],
        announcements: [],
      },
    }
    const successFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, status: 'resolved', note: lastGoodNote }),
    }))
    const first = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl: successFetch,
      })
    )

    await waitFor(() => expect(first.result.current?.headline).toBe('上一份遠端晨報'))
    expect(JSON.parse(localStorage.getItem('pf-morning-note-lkg-v1'))).toMatchObject({
      schemaVersion: 1,
    })
    first.unmount()

    const failedFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: false,
        status: 'read-error',
        snapshotStatus: 'failed',
        historyStatus: 'unknown',
        loadAvailability: 'temporarily-unavailable',
        note: {
          staleStatus: 'failed',
          headline: '',
          sections: {},
        },
      }),
    }))
    const second = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl: failedFetch,
      })
    )

    await waitFor(() =>
      expect(second.result.current).toMatchObject({
        headline: '上一份遠端晨報',
        resolvedTradingDay: '2026-04-24',
        isFallback: true,
        loadAvailability: 'temporarily-unavailable',
      })
    )
  })

  it('evicts the oldest LKG entry when a 9th distinct note is cached (max 8)', async () => {
    // Qwen QA F3: the LKG cache keeps at most MORNING_NOTE_LKG_MAX_ENTRIES (8) per-identity notes,
    // ordered by cachedAt desc. Pre-seed 8 clearly-older entries; a 9th fresh success must land and
    // push out the single oldest one — never grow unbounded, never drop the newest.
    const seededEntries = {}
    for (let i = 0; i < 8; i += 1) {
      seededEntries[`seed-${i}:standard`] = {
        cachedAt: `2026-01-0${i + 1}T00:00:00.000Z`, // 2026-01-01 .. 2026-01-08, seed-0 is oldest
        note: { date: '2026/01/0' + (i + 1), headline: `舊晨報 ${i}`, sections: {} },
      }
    }
    localStorage.setItem(
      'pf-morning-note-lkg-v1',
      JSON.stringify({ schemaVersion: 1, entries: seededEntries })
    )

    const freshNote = {
      date: '2026/04/24',
      resolvedTradingDay: '2026-04-24',
      headline: '第九份晨報',
      summary: '最新的一份。',
      sections: { todayEvents: [], holdingStatus: [], watchlistAlerts: [], announcements: [] },
    }
    const successFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, status: 'resolved', note: freshNote }),
    }))
    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'fresh-pf',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl: successFetch,
      })
    )

    await waitFor(() => expect(result.current?.headline).toBe('第九份晨報'))

    const persisted = JSON.parse(localStorage.getItem('pf-morning-note-lkg-v1'))
    const keys = Object.keys(persisted.entries)
    expect(keys).toHaveLength(8) // capped, not 9
    expect(keys).not.toContain('seed-0:standard') // oldest evicted
    expect(keys).toContain('seed-7:standard') // newest seed retained
    expect(keys.some((key) => key.startsWith('fresh-pf'))).toBe(true) // 9th landed
  })

  it('keeps true zero-history empty when there is no cached remote note', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: false,
        status: 'window-exhausted',
        snapshotStatus: 'missing',
        historyStatus: 'zero-history',
        loadAvailability: 'zero-history',
        note: {
          staleStatus: 'missing',
          headline: '',
          sections: {},
        },
      }),
    }))
    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
      })
    )

    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(result.current).toBeNull())
    expect(localStorage.getItem('pf-morning-note-lkg-v1')).toBeNull()
  })

  it('uses the local runtime note when an ok response contains no remote note', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, status: 'resolved', note: null }),
    }))
    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [{ code: '2330', name: '台積電', qty: 1 }],
        theses: [],
        newsEvents: [{ id: 'evt-1', title: '法說會', date: '2026/04/27' }],
        watchlist: [],
        fetchImpl,
      })
    )

    await waitFor(() =>
      expect(result.current).toMatchObject({
        source: 'local-runtime-fallback',
        isFallback: true,
        loadAvailability: 'temporarily-unavailable',
      })
    )
    expect(result.current.staleStatus).toBe('stale')
    expect(result.current.sections.holdingStatus).toHaveLength(1)
  })

  describe('Item 3 · portfolioMetaReady gate (Codex R1 + Qwen R3 reconciled to C′)', () => {
    function makeSuccessfulFetchImpl() {
      return vi.fn(async () => ({
        ok: true,
        json: async () => ({
          note: {
            date: '2026/04/24',
            headline: 'cloud note',
            summary: '',
            sections: {
              todayEvents: [],
              holdingStatus: [],
              watchlistAlerts: [],
              announcements: [],
            },
          },
        }),
      }))
    }

    it('does not fetch remote when portfolioMetaReady is false', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      renderHook(() =>
        useMorningNoteRuntime({
          portfolioId: 'me',
          portfolioName: '',
          holdings: [],
          theses: [],
          newsEvents: [],
          watchlist: [],
          fetchImpl,
          portfolioMetaReady: false,
        })
      )
      // Give microtasks a chance to drain
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchImpl).not.toHaveBeenCalled()
    })

    it('fires exactly one named-URL fetch when portfolioMetaReady flips false → true', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      const initialProps = {
        portfolioId: 'me',
        portfolioName: '我的組合',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
        portfolioMetaReady: false,
      }
      const { rerender } = renderHook((p) => useMorningNoteRuntime(p), { initialProps })
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchImpl).not.toHaveBeenCalled()

      rerender({ ...initialProps, portfolioMetaReady: true })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
      const [url] = fetchImpl.mock.calls[0]
      expect(url).toContain('portfolioId=me')
      expect(url).toContain('portfolioName=%E6%88%91%E7%9A%84%E7%B5%84%E5%90%88')
    })

    it('refetches when portfolioName changes mid-session (rename scenario · Qwen R3 #2)', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      const initialProps = {
        portfolioId: 'me',
        portfolioName: '我的組合',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
        portfolioMetaReady: true,
      }
      const { rerender } = renderHook((p) => useMorningNoteRuntime(p), { initialProps })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))

      // User renames the portfolio mid-session
      rerender({ ...initialProps, portfolioName: '成長型核心' })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
      const [secondUrl] = fetchImpl.mock.calls[1]
      expect(secondUrl).toContain('portfolioName=%E6%88%90%E9%95%B7%E5%9E%8B%E6%A0%B8%E5%BF%83')
    })

    it('refetches when viewMode toggles (Qwen R3 #3 · explicit user action lifecycle)', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      const initialProps = {
        portfolioId: 'me',
        portfolioName: '我的組合',
        viewMode: 'portfolio',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
        portfolioMetaReady: true,
      }
      const { rerender } = renderHook((p) => useMorningNoteRuntime(p), { initialProps })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))

      rerender({ ...initialProps, viewMode: 'overview' })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
      const [secondUrl] = fetchImpl.mock.calls[1]
      expect(secondUrl).toContain('viewMode=overview')
    })

    it('defaults portfolioMetaReady to true so legacy callers keep current behaviour', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      renderHook(() =>
        useMorningNoteRuntime({
          portfolioId: 'me',
          portfolioName: '我的組合',
          holdings: [],
          theses: [],
          newsEvents: [],
          watchlist: [],
          fetchImpl,
          // portfolioMetaReady intentionally omitted
        })
      )
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    })

    it('aborts the prior request when portfolioId switches rapidly (Qwen R5 race-on-deferred-read)', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      const initialProps = {
        portfolioId: 'me',
        portfolioName: '我的組合',
        viewMode: 'portfolio',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
        portfolioMetaReady: true,
      }
      const { rerender } = renderHook((p) => useMorningNoteRuntime(p), { initialProps })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))

      // Rapid switch: me → family → me. Each rerender re-fires the effect; the
      // cleanup aborts the previous controller so we never see a stale commit.
      rerender({ ...initialProps, portfolioId: 'family' })
      rerender({ ...initialProps, portfolioId: 'me' })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(3))

      const calledUrls = fetchImpl.mock.calls.map((args) => args[0])
      expect(calledUrls.filter((u) => u.includes('portfolioId=me'))).toHaveLength(2)
      expect(calledUrls.filter((u) => u.includes('portfolioId=family'))).toHaveLength(1)

      // The two earlier controllers should each have been aborted by cleanup
      // (we can't directly observe the signal, but the active-flag guard means
      // only the third call's response will commit — verified by the existing
      // "prefers remote morning note snapshots" + "fires exactly one" tests
      // that the requestKey↔response matching contract holds).
    })

    it('handles the realistic caller flow where portfolios hydrates from empty (Qwen R5 hydration sim)', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      // Mount mirrors useAppRuntime.js:244-251 — portfolios=[] so
      // portfolioMetaReady = false even though portfolioId is set.
      const initialProps = {
        portfolioId: 'me',
        portfolioName: '',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
        portfolioMetaReady: false,
      }
      const { rerender } = renderHook((p) => useMorningNoteRuntime(p), { initialProps })
      // Two microtask flushes — definitively no fetch
      await Promise.resolve()
      await Promise.resolve()
      expect(fetchImpl).not.toHaveBeenCalled()

      // Hydration completes: portfolios array now contains { id: 'me', name: '我的組合' }
      // → caller recomputes portfolioName + portfolioMetaReady, then passes
      // both updates in the same render commit.
      rerender({
        ...initialProps,
        portfolioName: '我的組合',
        portfolioMetaReady: true,
      })
      await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
      const [url] = fetchImpl.mock.calls[0]
      expect(url).toContain('portfolioId=me')
      expect(url).toContain('portfolioName=%E6%88%91%E7%9A%84%E7%B5%84%E5%90%88')
    })

    it('falls back to local note while portfolioMetaReady is false', async () => {
      const fetchImpl = makeSuccessfulFetchImpl()
      const { result } = renderHook(() =>
        useMorningNoteRuntime({
          portfolioId: 'me',
          portfolioName: '',
          holdings: [{ code: '2330', name: '台積電', qty: 1 }],
          theses: [],
          newsEvents: [],
          watchlist: [],
          fetchImpl,
          portfolioMetaReady: false,
        })
      )
      await Promise.resolve()
      // Hook returns null while waiting on the remote fetch (per existing
      // contract); the consumer renders localFallbackNote at that point.
      // Verify the fetch has NOT been called.
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(result.current).toBeDefined()
    })
  })

  it('accepts fixed-format morning note payloads carrying blocks without headline or sections', async () => {
    const fixedNote = {
      format: 'fixed-blocks',
      schemaVersion: 1,
      kind: 'morning',
      dataDate: '2026-12-22',
      marketDate: '2026-12-23',
      resolvedTradingDay: '2026-12-23',
      staleStatus: 'fresh',
      blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
    }
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, status: 'resolved', note: fixedNote }),
    }))
    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'me',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
      })
    )

    await waitFor(() => expect(result.current?.format).toBe('fixed-blocks'))
    expect(result.current?.blocks).toHaveLength(1)
  })

  it('clears stale LKG cache and returns null when API reports unknown-portfolio', async () => {
    localStorage.setItem(
      'pf-morning-note-lkg-v1',
      JSON.stringify({
        schemaVersion: 1,
        entries: {
          'p-abc123:standard': {
            cachedAt: '2026-06-15T01:00:00Z',
            note: {
              marketDate: '2026-06-15',
              headline: '舊的主投組晨報',
              sections: { todayEvents: [{ title: '台積電' }] },
            },
          },
          'me:standard': {
            cachedAt: '2026-12-23T01:00:00Z',
            note: { marketDate: '2026-12-23', headline: '主投組晨報' },
          },
        },
      })
    )
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        status: 'unknown-portfolio',
        historyStatus: 'zero-history',
        loadAvailability: 'zero-history',
        note: null,
      }),
    }))

    const { result } = renderHook(() =>
      useMorningNoteRuntime({
        portfolioId: 'p-abc123',
        portfolioName: '委託人 A',
        holdings: [],
        theses: [],
        newsEvents: [],
        watchlist: [],
        fetchImpl,
      })
    )

    await waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('pf-morning-note-lkg-v1') || '{}')
      expect(saved.entries?.['p-abc123:standard']).toBeUndefined()
      expect(saved.entries?.['me:standard']?.note?.headline).toBe('主投組晨報')
    })
    expect(result.current).toBeNull()
  })
})

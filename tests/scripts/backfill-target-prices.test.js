import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backfillTargetForStock, resolveBaseUrl } from '../../scripts/backfill-target-prices.mjs'

const ORIGINAL_ENV = { ...process.env }

describe('scripts/backfill-target-prices.mjs', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    delete process.env.TARGET_PRICE_BASE_URL
    delete process.env.APP_ORIGIN
    delete process.env.APP_BASE_URL
    delete process.env.VERCEL_URL
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
  })

  it('uses APP_ORIGIN before legacy VERCEL_URL', () => {
    process.env.APP_ORIGIN = 'https://app.example.com/'
    process.env.VERCEL_URL = 'legacy.example.com'

    expect(resolveBaseUrl()).toBe('https://app.example.com')
  })

  it('falls back to legacy VERCEL_URL when APP_ORIGIN is missing', () => {
    process.env.VERCEL_URL = 'legacy.example.com/'

    expect(resolveBaseUrl()).toBe('https://legacy.example.com')
  })

  it('keeps explicit target-price base URL as the highest env override', () => {
    process.env.TARGET_PRICE_BASE_URL = 'http://127.0.0.1:3000'
    process.env.APP_ORIGIN = 'https://app.example.com'

    expect(resolveBaseUrl()).toBe('http://127.0.0.1:3000')
  })

  it('A5: materializes target from the RE-READ accepted snapshot, NOT the raw refresh response', async () => {
    // The refresh returns a NON-accepted (older) raw body; the accepted authority (re-read) is newer and DIFFERENT.
    // Backfill must build target from the accepted authority — the same A5 contract as the cron.
    const rawStale = {
      fetchedAt: '2026-04-12T09:00:00.000Z',
      items: [
        {
          id: 'stale',
          firm: 'STALE投顧',
          target: 900,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const acceptedFresh = {
      fetchedAt: '2026-04-12T10:00:00.000Z',
      items: [
        {
          id: 'fresh',
          firm: 'ACCEPTED投顧',
          target: 1500,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const triggerRefreshImpl = vi.fn().mockResolvedValue(rawStale) // raw response — must be IGNORED for target
    const readAcceptedImpl = vi.fn().mockResolvedValue(acceptedFresh)
    const writeImpl = vi.fn()

    const result = await backfillTargetForStock(
      'http://127.0.0.1:3002',
      { code: '2330', name: '台積電', type: '股票' },
      { triggerRefreshImpl, readAcceptedImpl, writeImpl }
    )

    expect(result.ok).toBe(true)
    expect(readAcceptedImpl).toHaveBeenCalledWith('2330')
    const [code, snapshot] = writeImpl.mock.calls[0]
    expect(code).toBe('2330')
    // Reflects the ACCEPTED authority (1500 / ACCEPTED投顧), NOT the raw stale response (900 / STALE投顧).
    expect(snapshot.targets.reports).toMatchObject([
      { firm: 'ACCEPTED投顧', target: 1500, date: null },
    ])
  })

  it('A5: a null accepted snapshot means NO target write (not ok)', async () => {
    const triggerRefreshImpl = vi.fn().mockResolvedValue({})
    const readAcceptedImpl = vi.fn().mockResolvedValue(null)
    const writeImpl = vi.fn()

    const result = await backfillTargetForStock(
      'http://127.0.0.1:3002',
      { code: '2330', name: '台積電', type: '股票' },
      { triggerRefreshImpl, readAcceptedImpl, writeImpl }
    )

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('no-accepted-snapshot')
    expect(writeImpl).not.toHaveBeenCalled()
  })

  it('persistence leg: the DEFAULT trigger POSTs analyst-reports with refresh=1 and forwards type', async () => {
    // Codex re-review: the mocked-trigger tests above never run the REAL triggerAnalystRefresh, so dropping
    // `?refresh=1` (the query that makes analyst-reports take the PERSISTENCE path — VM worker / local fallback —
    // instead of a compute-only bare POST) would leave them all green. Exercise the default trigger with a stubbed
    // global fetch and pin both the persistence query and the forwarded instrument type.
    const accepted = {
      fetchedAt: '2026-04-12T10:00:00.000Z',
      items: [
        {
          id: 'r',
          firm: 'ACCEPTED投顧',
          target: 1500,
          targetType: 'price-target',
          publishedAt: '2026/04/12',
        },
      ],
    }
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) })
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const readAcceptedImpl = vi.fn().mockResolvedValue(accepted)
      const writeImpl = vi.fn()

      // triggerRefreshImpl deliberately NOT injected → the real triggerAnalystRefresh runs against the stub.
      const result = await backfillTargetForStock(
        'http://127.0.0.1:3002',
        { code: '2330', name: '台積電', type: '股票' },
        { readAcceptedImpl, writeImpl }
      )

      expect(result.ok).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      const [url, init] = fetchSpy.mock.calls[0]
      // refresh=1 is the persistence leg. A bare POST (mutation) recomputes but persists nothing → the re-read
      // stays old/null and the current target is omitted (api/analyst-reports.js only takes the VM refresh path
      // that awaits worker completion when refresh is truthy).
      expect(String(url)).toContain('refresh=1')
      expect(init.method).toBe('POST')
      expect(JSON.parse(init.body)).toMatchObject({ code: '2330', name: '台積電', type: '股票' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

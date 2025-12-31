import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildSilentDropLogSummary,
  getSilentDropLogSummaryKey,
} from '../../api/_lib/silent-drop-log-summary.js'
import {
  addSilentDropMute,
  listActiveSilentDropMutes,
} from '../../api/_lib/silent-drop-mute-store.js'
import defaultHandler, { handler } from '../../api/silent-drop-log-summary.js'
import { handler as muteHandler } from '../../api/silent-drop-mute.js'

function createMockResponse() {
  return {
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
}

function storeWithPayload(payload) {
  return {
    readWithMeta: vi.fn(async () => ({
      payload,
      meta: {
        source: payload == null ? 'remote-miss' : 'remote',
        degraded: false,
        degradedReason: null,
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: true,
      },
    })),
  }
}

function muteStoreWithPayload(payload) {
  return {
    readWithVersion: vi.fn(async () =>
      payload == null ? null : { payload, versionToken: 'test-version' }
    ),
    write: vi.fn(async () => ({ ok: true })),
  }
}

function collectKeys(value, keys = new Set()) {
  if (!value || typeof value !== 'object') return keys
  if (Array.isArray(value)) {
    value.forEach((item) => collectKeys(item, keys))
    return keys
  }
  Object.keys(value).forEach((key) => {
    keys.add(key)
    collectKeys(value[key], keys)
  })
  return keys
}

describe('api/_lib/silent-drop-log-summary', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns an empty allowlisted summary when the daily log is missing', async () => {
    const store = storeWithPayload(null)
    const now = new Date('2026-05-30T16:30:00.000Z')

    const summary = await buildSilentDropLogSummary({
      date: 'today',
      now,
      store,
      muteStore: muteStoreWithPayload(null),
    })

    expect(store.readWithMeta).toHaveBeenCalledWith('silent-drop-log/2026-05/2026-05-31.json', {
      includeSidecarOnMiss: true,
    })
    expect(summary).toMatchObject({
      ok: true,
      degraded: false,
      degradedReason: null,
      date: '2026-05-31',
      key: 'silent-drop-log/2026-05/2026-05-31.json',
      totalEntries: 0,
      truncatedCount: 0,
      scannedEntries: 0,
      alarmEntries: 0,
      mutedEntries: 0,
      hasMore: false,
      sources: [],
      alarmSources: [],
      mutes: [],
      storage: {
        source: 'remote-miss',
        degraded: false,
        lastKnown: false,
        // Clean miss (no log object, not degraded) is a valid empty state, not a
        // stale/missing reject — so the handler serves 200, not 503.
        freshness: { status: 'missing', action: 'serve', asOf: null, reason: 'no-data-yet' },
      },
      topEvents: [],
    })
  })

  it('keeps a degraded read with no last-known value as a reject (fail-closed, not empty-serve)', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: null,
        meta: {
          source: 'remote-error',
          degraded: true,
          degradedReason: 'transient',
          cacheUpdatedAt: null,
          remoteGeneration: null,
          writable: false,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: 'today',
      now: new Date('2026-05-30T16:30:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
    })

    // payload==null WITH degraded=true → genuine fail-closed → reject → handler 503.
    // (Only a non-degraded clean miss is the benign empty state.)
    expect(summary.storage.degraded).toBe(true)
    expect(summary.storage.freshness.action).toBe('reject')
    expect(summary.storage.freshness.reason).toBe('payload-missing')
  })

  it('rejects a clean-miss when a sidecar shows the object previously existed (vanished, not empty)', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: null,
        meta: {
          source: 'remote-miss',
          degraded: false,
          degradedReason: null,
          // sidecar recorded a prior remote generation → the object we knew about is gone
          cacheUpdatedAt: '2026-05-29T00:00:00.000Z',
          remoteGeneration: '8',
          writable: true,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: 'today',
      now: new Date('2026-05-30T16:30:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
    })

    // The benign-empty exemption requires NO prior-generation evidence; a vanished
    // object must still reject so the endpoint 503s rather than hide data loss.
    expect(summary.storage.freshness.action).toBe('reject')
    expect(summary.storage.freshness.reason).toBe('payload-missing')
  })

  it('does not treat a non-remote-miss null payload as benign empty', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: null,
        meta: {
          source: 'remote', // not a GCS clean miss → must not be exempted
          degraded: false,
          degradedReason: null,
          cacheUpdatedAt: null,
          remoteGeneration: null,
          writable: true,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: 'today',
      now: new Date('2026-05-30T16:30:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
    })

    // Benign-empty is scoped to source:'remote-miss'; anything else falls through to reject.
    expect(summary.storage.freshness.action).toBe('reject')
    expect(summary.storage.freshness.reason).toBe('payload-missing')
  })

  it('treats an updatedAt-only sidecar (no remoteGeneration) as prior evidence (rejects)', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: null,
        meta: {
          source: 'remote-miss',
          degraded: false,
          degradedReason: null,
          cacheUpdatedAt: '2026-05-29T00:00:00.000Z', // prior observation, generation absent
          remoteGeneration: null,
          writable: true,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: 'today',
      now: new Date('2026-05-30T16:30:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
    })

    expect(summary.storage.freshness.action).toBe('reject')
    expect(summary.storage.freshness.reason).toBe('payload-missing')
  })

  it('forces includeSidecarOnMiss:true even when readOptions tries to disable it', async () => {
    const store = storeWithPayload(null)

    await buildSilentDropLogSummary({
      date: 'today',
      now: new Date('2026-05-30T16:30:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
      readOptions: { includeSidecarOnMiss: false }, // must NOT be able to disable the guard
    })

    expect(store.readWithMeta).toHaveBeenCalledWith(
      'silent-drop-log/2026-05/2026-05-31.json',
      expect.objectContaining({ includeSidecarOnMiss: true })
    )
  })

  it('still rejects a genuinely stale (too-old) non-degraded payload', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: {
          date: '2026-05-15',
          entries: [{ ts: '2026-05-15T03:00:00.000Z', source: 'twse', reason: 'timeout' }],
        },
        meta: {
          source: 'remote',
          degraded: false,
          degradedReason: null,
          cacheUpdatedAt: '2026-05-15T03:00:01.000Z',
          remoteGeneration: '3',
          writable: true,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: '2026-05-15',
      now: new Date('2026-06-01T08:00:00.000Z'), // far beyond the daily serve window
      store,
      muteStore: muteStoreWithPayload(null),
    })

    // The clean-miss exemption only covers payload==null; a present-but-stale payload
    // must still reject so the handler 503s rather than serving stale-as-fresh.
    expect(summary.storage.freshness.action).toBe('reject')
    expect(summary.storage.freshness.reason).toMatch(/too-old/)
  })

  it('handler returns 200 (not 503) on a clean-miss empty day', async () => {
    const res = createMockResponse()
    const store = storeWithPayload(null)

    await handler({ method: 'GET', query: { date: 'today' }, headers: {} }, res, {
      store,
      muteStore: muteStoreWithPayload(null),
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ ok: true, totalEntries: 0 })
    expect(res.payload.storage.freshness.action).toBe('serve')
  })

  it('serves a degraded last-known summary when remote read falls back to local cache', async () => {
    const store = {
      readWithMeta: vi.fn(async () => ({
        payload: {
          date: '2026-05-31',
          entries: [{ ts: '2026-05-31T03:00:00.000Z', source: 'twse', reason: 'timeout' }],
        },
        meta: {
          source: 'local-cache',
          degraded: true,
          degradedReason: 'transient',
          cacheUpdatedAt: '2026-05-31T03:00:01.000Z',
          remoteGeneration: '7',
          writable: false,
        },
      })),
    }

    const summary = await buildSilentDropLogSummary({
      date: '2026-05-31',
      now: new Date('2026-05-31T08:00:00.000Z'),
      store,
      muteStore: muteStoreWithPayload(null),
    })

    expect(summary.statusCode).toBeUndefined()
    expect(summary).toMatchObject({
      ok: true,
      degraded: true,
      degradedReason: 'transient',
      totalEntries: 1,
      sources: [{ source: 'twse', count: 1 }],
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: true,
        freshness: {
          action: 'serve',
        },
      },
    })
  })

  it('returns empty groups for an existing empty payload', async () => {
    const summary = await buildSilentDropLogSummary({
      date: '2026-05-31',
      now: new Date('2026-05-31T08:00:00.000Z'),
      store: storeWithPayload({
        date: '2026-05-31',
        truncatedCount: 0,
        entries: [],
      }),
      muteStore: muteStoreWithPayload(null),
    })

    expect(summary.totalEntries).toBe(0)
    expect(summary.alarmEntries).toBe(0)
    expect(summary.mutedEntries).toBe(0)
    expect(summary.sources).toEqual([])
    expect(summary.alarmSources).toEqual([])
    expect(summary.topEvents).toEqual([])
  })

  it('groups entries by source and exposes sanitized aggregate fields only', async () => {
    const entries = [
      {
        ts: '2026-05-31T01:00:00.000Z',
        source: 'twse',
        reason: '5xx',
        status: 503,
        dataset: 'twse-stock-day-all',
        code: '2330',
        attempts: 2,
        durationMs: 1000,
        endpoint: '/secret?token=raw',
        error: 'raw error',
        stack: 'raw stack',
      },
      {
        ts: '2026-05-31T02:00:00.000Z',
        source: 'mops',
        reason: 'mops-html-throttle',
        status: 429,
        dataset: 'mops-revenue',
        attempts: 1,
        durationMs: 400,
      },
      {
        ts: '2026-05-31T03:00:00.000Z',
        source: 'twse',
        reason: 'timeout',
        status: 504,
        dataset: 'twse-stock-day-all',
        attempts: 3,
        durationMs: 1500,
      },
    ]

    const summary = await buildSilentDropLogSummary({
      date: '2026-05-31',
      now: new Date('2026-05-31T08:00:00.000Z'),
      store: storeWithPayload({ date: '2026-05-31', entries }),
      muteStore: muteStoreWithPayload(null),
    })

    expect(summary.totalEntries).toBe(3)
    expect(summary.alarmEntries).toBe(3)
    expect(summary.mutedEntries).toBe(0)
    expect(summary.sources[0]).toMatchObject({
      source: 'twse',
      label: 'TWSE',
      count: 2,
      latestAt: '2026-05-31T03:00:00.000Z',
      attemptsMax: 3,
      durationMsP95: 1500,
    })
    expect(summary.sources[0].topReasons).toEqual([
      { reason: '5xx', count: 1, label: '5xx' },
      { reason: 'timeout', count: 1, label: 'Timeout' },
    ])
    expect(summary.sources[0].statuses).toEqual([
      { status: 503, count: 1 },
      { status: 504, count: 1 },
    ])
    expect(summary.sources[0].datasets).toEqual([{ dataset: 'twse-stock-day-all', count: 2 }])
    expect(summary.topEvents[0]).toEqual({
      ts: '2026-05-31T03:00:00.000Z',
      source: 'twse',
      reason: 'timeout',
      status: 504,
      dataset: 'twse-stock-day-all',
      code: null,
      attempts: 3,
      durationMs: 1500,
      timeoutMs: null,
      muted: false,
      muteExpiresAt: null,
      muteAddedBy: null,
    })

    const keys = collectKeys(summary)
    expect(keys.has('endpoint')).toBe(false)
    expect(keys.has('error')).toBe(false)
    expect(keys.has('stack')).toBe(false)
    expect(JSON.stringify(summary)).not.toContain('/secret?token=raw')
    expect(JSON.stringify(summary)).not.toContain('raw stack')
  })

  it('caps the scan to the newest 500 entries', async () => {
    const entries = [
      {
        ts: '2026-05-31T00:00:00.000Z',
        source: 'oldest',
        reason: '5xx',
      },
      ...Array.from({ length: 500 }, (_, index) => ({
        ts: new Date(Date.UTC(2026, 4, 31, 0, 0, index + 1)).toISOString(),
        source: 'twse',
        reason: 'timeout',
      })),
    ]

    const summary = await buildSilentDropLogSummary({
      date: '2026-05-31',
      now: new Date('2026-05-31T08:00:00.000Z'),
      store: storeWithPayload({ date: '2026-05-31', entries }),
      muteStore: muteStoreWithPayload(null),
    })

    expect(summary.totalEntries).toBe(501)
    expect(summary.scannedEntries).toBe(500)
    expect(summary.hasMore).toBe(true)
    expect(summary.sources).toHaveLength(1)
    expect(summary.sources[0]).toMatchObject({ source: 'twse', count: 500 })
  })

  it('keeps raw totals but excludes env and dynamic mutes from alarm counts', async () => {
    const entries = [
      {
        ts: '2026-05-31T01:00:00.000Z',
        source: 'twse',
        reason: '5xx',
        dataset: 'twse-stock-day-all',
      },
      {
        ts: '2026-05-31T02:00:00.000Z',
        source: 'mops',
        reason: 'mops-html-throttle',
        dataset: 'mops-revenue',
      },
      {
        ts: '2026-05-31T03:00:00.000Z',
        source: 'news',
        reason: 'news-empty',
        dataset: 'google-news',
      },
      {
        ts: '2026-05-31T04:00:00.000Z',
        source: 'tpex',
        reason: 'timeout',
        dataset: 'tpex-daily',
      },
    ]
    const muteStore = muteStoreWithPayload({
      entries: [
        {
          source: 'twse',
          reason: '5xx',
          dataset: 'twse-stock-day-all',
          expiresAt: '2026-06-01T00:00:00.000Z',
          addedAt: '2026-05-31T00:00:00.000Z',
          addedBy: 'agent-bridge:dashboard',
        },
      ],
    })

    const summary = await buildSilentDropLogSummary({
      date: '2026-05-31',
      now: new Date('2026-05-31T08:00:00.000Z'),
      store: storeWithPayload({ date: '2026-05-31', entries }),
      muteStore,
      envReasons: 'mops-html-throttle,news-empty',
    })

    expect(summary.totalEntries).toBe(4)
    expect(summary.scannedEntries).toBe(4)
    expect(summary.mutedEntries).toBe(3)
    expect(summary.alarmEntries).toBe(1)
    expect(summary.sources.map((source) => [source.source, source.count])).toEqual([
      ['tpex', 1],
      ['news', 1],
      ['mops', 1],
      ['twse', 1],
    ])
    expect(summary.alarmSources).toHaveLength(1)
    expect(summary.alarmSources[0]).toMatchObject({ source: 'tpex', count: 1 })
    expect(summary.mutes).toHaveLength(3)
    expect(summary.topEvents.find((event) => event.source === 'news')).toMatchObject({
      muted: true,
      muteAddedBy: 'env:SILENCED_REASONS',
    })
    expect(summary.topEvents.find((event) => event.source === 'tpex')).toMatchObject({
      muted: false,
    })
  })

  it('builds the expected kebab-case storage key', () => {
    expect(getSilentDropLogSummaryKey('2026-05-31')).toBe('silent-drop-log/2026-05/2026-05-31.json')
  })
})

describe('api/_lib/silent-drop-mute-store', () => {
  it('adds a scoped mute with the expected storage row shape', async () => {
    const store = muteStoreWithPayload(null)
    const now = new Date('2026-05-31T08:00:00.000Z')

    const result = await addSilentDropMute(
      {
        source: 'twse',
        reason: '5xx',
        dataset: 'twse-stock-day-all',
        durationMs: 60_000,
      },
      { store, now, addedBy: 'test' }
    )

    expect(result.mute).toEqual({
      source: 'twse',
      reason: '5xx',
      dataset: 'twse-stock-day-all',
      expiresAt: '2026-05-31T08:01:00.000Z',
      addedAt: '2026-05-31T08:00:00.000Z',
      addedBy: 'test',
    })
    expect(store.write).toHaveBeenCalledWith(
      'silent-drop-mutes.json',
      {
        schemaVersion: 1,
        key: 'silent-drop-mutes.json',
        updatedAt: '2026-05-31T08:00:00.000Z',
        entries: [result.mute],
      },
      {}
    )
  })

  it('filters expired mutes and writes the pruned table on read', async () => {
    const store = muteStoreWithPayload({
      entries: [
        {
          source: 'twse',
          reason: '5xx',
          dataset: 'twse-stock-day-all',
          expiresAt: '2026-06-01T00:00:00.000Z',
          addedAt: '2026-05-31T00:00:00.000Z',
          addedBy: 'test',
        },
        {
          source: 'mops',
          reason: 'mops-html-throttle',
          dataset: null,
          expiresAt: '2026-05-30T00:00:00.000Z',
          addedAt: '2026-05-29T00:00:00.000Z',
          addedBy: 'test',
        },
      ],
    })

    const result = await listActiveSilentDropMutes({
      store,
      now: new Date('2026-05-31T08:00:00.000Z'),
      envReasons: 'news-empty',
    })

    expect(result.expiredMutes).toHaveLength(1)
    expect(result.dynamicMutes).toHaveLength(1)
    expect(result.envMutes).toHaveLength(1)
    expect(result.activeMutes.map((mute) => mute.reason).sort()).toEqual(['5xx', 'news-empty'])
    expect(store.write).toHaveBeenCalledWith(
      'silent-drop-mutes.json',
      expect.objectContaining({
        entries: [result.dynamicMutes[0]],
      }),
      expect.any(Object)
    )
  })
})

describe('api/silent-drop-log-summary handler', () => {
  const originalEnv = {
    VITEST: process.env.VITEST,
    VERCEL_ENV: process.env.VERCEL_ENV,
    APP_ENV: process.env.APP_ENV,
    VERCEL: process.env.VERCEL,
  }

  afterEach(() => {
    vi.restoreAllMocks()
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('sets private short cache and returns 503 when summary generation fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const res = createMockResponse()

    await handler({ method: 'GET', query: { date: 'not-a-date' }, headers: {} }, res)

    expect(warn).toHaveBeenCalled()
    expect(res.statusCode).toBe(503)
    expect(res.headers['Cache-Control']).toBe('private, max-age=30')
    expect(res.payload).toEqual({ ok: false, error: 'summary-unavailable' })
  })

  it('rejects production requests without auth before reading diagnostics', async () => {
    delete process.env.VITEST
    process.env.VERCEL_ENV = 'production'
    process.env.APP_ENV = 'production'
    process.env.VERCEL = '1'
    const res = createMockResponse()

    await defaultHandler(
      {
        method: 'GET',
        query: { date: 'today' },
        headers: { host: 'portfolio.example.com' },
      },
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
  })
})

describe('api/silent-drop-mute handler', () => {
  it('rejects unsupported methods', async () => {
    const res = createMockResponse()

    await muteHandler({ method: 'GET', headers: {} }, res)

    expect(res.statusCode).toBe(405)
    expect(res.payload).toEqual({ ok: false, error: 'method-not-allowed' })
  })

  it('validates POST reason before writing a mute', async () => {
    const res = createMockResponse()

    await muteHandler({ method: 'POST', body: {}, headers: {} }, res)

    expect(res.statusCode).toBe(400)
    expect(res.payload).toEqual({ ok: false, error: 'reason is required' })
  })
})

import { buildCloseEvidence } from '../../api/_lib/close-price-evidence.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SnapshotValidationError } from '../../api/_lib/snapshot-walkback.js'

const { readClosePricesWithMeta } = vi.hoisted(() => ({ readClosePricesWithMeta: vi.fn() }))

// Keep the real READ validator: the endpoint certifies what it reads (#1103 PR-A), so the
// fixtures below are real stored shapes and the malformed ones must be rejected, not served.
vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePricesWithMeta,
}))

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

// A stored meta of the current (S3) shape, spelled out rather than read from the module.
const META = Object.freeze({
  source: 'shioaji',
  sourceUniverse: 'tracked-stocks',
  collector: 'shioaji_close.py',
  collectedAt: '2026-06-18T06:00:00.000Z',
  universeCount: 2,
  skippedNonEquity: 0,
  trackedTotal: 2,
  noDataSkips: 0,
  noDataSkipCodes: [],
  diagnostics: 0,
  priceCount: 2,
  errorCount: 0,
  readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
})

const row = (close, previousClose) => ({
  close,
  ts: '2026-06-18T13:30:00+08:00',
  exchange: 'TSE',
  ...(previousClose === undefined ? {} : { previousClose }),
})

const snapshot = (prices, extra = {}) => ({
  date: '2026-06-18',
  asOf: '2026-06-18T13:30:00+08:00',
  basis: 'shioaji-raw',
  prices,
  meta: { ...META },
  ...extra,
})

function readResult(payload, meta = {}) {
  return {
    payload,
    meta: {
      source: payload ? 'remote' : 'remote-miss',
      degraded: false,
      degradedReason: null,
      cacheUpdatedAt: null,
      writable: true,
      ...meta,
    },
  }
}

describe('api/close-price', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-18T14:00:00.000+08:00'))
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'
  })
  afterEach(() => {
    vi.useRealTimers()
    delete process.env.BLOB_READ_WRITE_TOKEN
  })

  it('transports exact same-snapshot proof but runtime disabled is unverified', async () => {
    const stored = snapshot({ 1503: row(241.5, 230) })
    const acquisition = {
      rawTimestampIdentity: { kind: 'string', value: '2026-06-18 13:30:00' },
      timestampPrecision: 'second',
      normalizedTimestamp: stored.prices['1503'].ts,
      requestedFrom: '2026-06-04',
      requestedTo: '2026-06-18',
      requestStartedAt: '2026-06-18T14:00:00+08:00',
      requestFinishedAt: '2026-06-18T14:00:01+08:00',
    }
    const proof = buildCloseEvidence('1503', stored.prices['1503'], stored.date, acquisition)
    stored.meta.closeEvidence = { schemaVersion: 1, rows: { 1503: proof } }
    readClosePricesWithMeta.mockResolvedValue(readResult(stored))
    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload.prices).toEqual({ 1503: { close: 241.5, previousClose: 230 } })
    expect(res.payload.evidence).toEqual({
      schemaVersion: 1,
      rows: { 1503: { proof, eligibility: { status: 'unverified', reason: 'RULE_DISABLED' } } },
    })
    expect(res.payload.evidence.rows['1503'].proof.observation.sessionDate).toBe(res.payload.asOf)
    expect(res.headers['Cache-Control']).toBe('public, max-age=60, s-maxage=60')
  })

  it('returns the latest snapshot prices + per-row previousClose (kbar prior session), asOf, not-fallback', async () => {
    readClosePricesWithMeta.mockResolvedValue(
      readResult(snapshot({ 1503: row(241.5, 230), 2330: row(1010, 1000) }))
    )

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.prices).toEqual({
      1503: { close: 241.5, previousClose: 230 },
      2330: { close: 1010, previousClose: 1000 },
    })
    expect(res.payload.status).toBe('resolved')
    expect(res.payload.collectorErrorCount).toBe(0)
    expect(res.payload.isFallback).toBe(false)
    expect(res.payload.asOf).toBe('2026-06-18')
    expect(res.payload).toMatchObject({
      degraded: false,
      degradedReason: null,
      storage: {
        source: 'remote',
        degraded: false,
        lastKnown: false,
      },
    })
    // serverToday lets clients render the 停在前一交易日 marker trading-day-aware (the raw
    // isFallback above is date-mismatch only, not trading-day-aware) — deep-scan R4.
    expect(res.payload.serverToday).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(res.payload.basis).toBe('shioaji-raw')
    expect(res.headers['x-close-price-fallback']).toBe('0')
    expect(res.headers['Cache-Control']).toBe('public, max-age=60, s-maxage=60')
  })

  it('omits previousClose for a row that has none (single-session kbar window → no fabricated delta)', async () => {
    readClosePricesWithMeta.mockResolvedValue(
      readResult(snapshot({ 1503: row(241.5, 230), 6274: row(1835) }))
    )

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.payload.prices['1503']).toEqual({ close: 241.5, previousClose: 230 })
    expect(res.payload.prices['6274']).toEqual({ close: 1835 }) // no previousClose → omitted
  })

  it('walks back to the last available trading day when today is missing (isFallback=true); previousClose rides on the row', async () => {
    readClosePricesWithMeta
      .mockResolvedValueOnce(readResult(null)) // today missing (back=0)
      .mockResolvedValue(readResult(snapshot({ 1503: row(240, 238) }, { date: '2026-06-17' }))) // found (back=1)

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.prices).toEqual({ 1503: { close: 240, previousClose: 238 } })
    expect(res.payload.status).toBe('walkback-resolved')
    expect(res.payload.asOf).toBe('2026-06-17')
    expect(res.payload.isFallback).toBe(true)
    expect(res.headers['x-close-price-fallback']).toBe('1')
  })

  it('returns typed window-exhausted without pretending the bounded miss proves no history', async () => {
    readClosePricesWithMeta.mockResolvedValue(readResult(null))

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.prices).toEqual({})
    expect(res.payload.status).toBe('window-exhausted')
    expect(res.payload.asOf).toBeNull()
    expect(res.payload.isFallback).toBe(false)
    expect(res.payload).not.toHaveProperty('emptyReason')
    expect(res.payload).toMatchObject({
      errorCode: 'CLOSE_PRICE_WINDOW_EXHAUSTED',
      retryable: true,
      message: 'Close price data is temporarily unavailable.',
    })
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
  })

  it('keeps a storage read error non-2xx and prevents CDN caching', async () => {
    const cause = new Error('close-price storage unavailable')
    readClosePricesWithMeta.mockRejectedValue(cause)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(503)
    expect(res.payload).toEqual({
      status: 'read-error',
      errorCode: 'SNAPSHOT_READ_ERROR',
      retryable: true,
      message: 'Close price data is temporarily unavailable.',
    })
    expect(JSON.stringify(res.payload)).not.toContain(cause.message)
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
    expect(readClosePricesWithMeta).toHaveBeenCalledTimes(1)
    expect(consoleError).toHaveBeenCalledWith(
      '[close-price] snapshot walkback read failed:',
      expect.objectContaining({
        errorCode: 'SNAPSHOT_READ_ERROR',
        cause,
      })
    )
    consoleError.mockRestore()
  })

  it('keeps an invalid snapshot non-2xx, logged, and uncached', async () => {
    const cause = new SnapshotValidationError('close-price payload corrupt', {
      code: 'INVALID_CLOSE_PRICE_SNAPSHOT',
    })
    readClosePricesWithMeta.mockRejectedValue(cause)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toEqual({
      status: 'invalid-snapshot',
      errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      retryable: false,
      message: 'Close price data is unavailable.',
    })
    expect(JSON.stringify(res.payload)).not.toContain(cause.message)
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
    expect(consoleError).toHaveBeenCalledWith(
      '[close-price] invalid snapshot walkback result:',
      expect.objectContaining({
        status: 'invalid-snapshot',
        errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
        cause,
      })
    )
    consoleError.mockRestore()
  })

  it('treats a snapshot with an empty prices map as missing and walks back', async () => {
    readClosePricesWithMeta
      .mockResolvedValueOnce(readResult(snapshot({}))) // today exists but no usable prices
      .mockResolvedValue(readResult(snapshot({ 2308: row(2150, 2100) }, { date: '2026-06-17' }))) // found on walk-back

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.payload.prices).toEqual({ 2308: { close: 2150, previousClose: 2100 } })
    expect(res.payload.isFallback).toBe(true)
  })

  it('serves a valid local last-good close explicitly degraded when remote storage is transient', async () => {
    readClosePricesWithMeta.mockResolvedValue(
      readResult(snapshot({ 1503: row(241.5, 238) }), {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        cacheUpdatedAt: '2026-06-18T05:35:00.000Z',
        writable: false,
      })
    )

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'resolved',
      prices: { 1503: { close: 241.5, previousClose: 238 } },
      asOf: '2026-06-18',
      isFallback: false,
      degraded: true,
      degradedReason: 'transient',
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: true,
        cacheUpdatedAt: '2026-06-18T05:35:00.000Z',
      },
    })
    expect(res.headers['x-close-price-degraded']).toBe('1')
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
  })

  it('stops with retryable 503 when remote is transient and no valid local close exists', async () => {
    readClosePricesWithMeta.mockResolvedValue(
      readResult(null, {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
      })
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(503)
    expect(res.payload).toEqual({
      status: 'read-error',
      errorCode: 'SNAPSHOT_READ_ERROR',
      retryable: true,
      message: 'Close price data is temporarily unavailable.',
    })
    expect(readClosePricesWithMeta).toHaveBeenCalledTimes(1)
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
    consoleError.mockRestore()
  })

  it('reports the collector error count so a client can call full coverage partial', async () => {
    readClosePricesWithMeta.mockResolvedValue(
      readResult(snapshot({ 1503: row(241.5) }, { meta: { ...META, errorCount: 3 } }))
    )

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(200)
    expect(res.payload.collectorErrorCount).toBe(3)
  })

  // #1103 PR-A: a stored object that /api/report would refuse is refused here too — served as
  // invalid-snapshot (500, uncached, no prices), never priced as the requested day.
  it.each([
    [
      'its own date is not the key it was read under',
      snapshot({ 1503: row(241.5) }, { date: '2026-06-17' }),
    ],
    ['a price row has no ts/exchange', snapshot({ 1503: { close: 241.5 } })],
    ['a close is not a positive number', snapshot({ 1503: row(241.5), 9999: row(0) })],
    [
      'its meta matches no stored shape',
      snapshot({ 1503: row(241.5) }, { meta: { source: 'shioaji' } }),
    ],
  ])('rejects a snapshot whose %s', async (_label, payload) => {
    readClosePricesWithMeta.mockResolvedValue(readResult(payload))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'GET', query: {} }, res)

    expect(res.statusCode).toBe(500)
    expect(res.payload).toEqual({
      status: 'invalid-snapshot',
      errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      retryable: false,
      message: 'Close price data is unavailable.',
    })
    expect(res.payload).not.toHaveProperty('prices')
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
    // The first object read was refused; the walk-back does not skip past it to an older day.
    expect(readClosePricesWithMeta).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })

  it('rejects non-GET methods', async () => {
    const { default: handler } = await import('../../api/close-price.js')
    const res = createMockResponse()
    await handler({ method: 'POST', query: {} }, res)
    expect(res.statusCode).toBe(405)
    expect(res.headers['Cache-Control']).toBe('no-store, max-age=0')
  })
})

// Data-source charter PR #2 (2026-05-24): focused test for the new
// silentDropLog instrumentation in `snapshot-portfolios.fetchAllStockDailyPrices`.
// Pre-PR-#2 a TWSE failure here propagated as an exception with no structured
// log entry, blocking diagnostics. Per Codex R1 §B.2 this is the only
// `api/cron/*` path that hits TWSE OpenAPI directly.
//
// PR #4 prereq (2026-05-24): also verifies the new `markCronSuccess` call
// — without a success marker, `/api/status-datasets` can't distinguish
// "cron ran fine" from "cron never ran" (Codex R1 §B.3+B.5).

import { describe, expect, it, vi } from 'vitest'

import { fetchSignedBlobJson } from '../../api/_lib/signed-url.js'

const { recordSilentDropMock, markCronOutcomeMock } = vi.hoisted(() => ({
  recordSilentDropMock: vi.fn().mockResolvedValue(undefined),
  markCronOutcomeMock: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop: recordSilentDropMock,
}))

vi.mock('../../src/lib/cronLastSuccess.js', () => ({
  markCronOutcome: markCronOutcomeMock,
}))

vi.mock('../../api/_lib/last-success-store.js', () => ({
  readLastSuccess: vi.fn().mockResolvedValue(null),
  writeLastSuccess: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobList: vi.fn().mockResolvedValue({ blobs: [] }),
  blobPut: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../api/_lib/blob-tokens.js', () => ({
  getPrivateBlobToken: () => 'test-token',
}))

vi.mock('../../api/_lib/signed-url.js', () => ({
  fetchSignedBlobJson: vi.fn().mockResolvedValue([]),
  resolveInternalApiOrigin: () => 'http://localhost:3002',
}))

vi.mock('../../api/_lib/auth-middleware.js', () => ({
  buildInternalAuthHeaders: () => ({}),
}))

vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

describe('snapshot-portfolios silentDropLog instrumentation (PR #2)', () => {
  function makeCloseSnapshot(prices = { 2330: { close: 1000 } }) {
    return {
      date: '2026-06-19',
      asOf: '2026-06-19T13:30:00+08:00',
      basis: 'shioaji-raw',
      prices: Object.fromEntries(
        Object.entries(prices).map(([code, row]) => [
          code,
          {
            ts: '2026-06-19T13:30:00+08:00',
            exchange: 'TSE',
            ...row,
          },
        ])
      ),
    }
  }

  // PR #4 prereq (2026-05-24): markCronSuccess fills the asymmetry Codex
  // flagged in R1 §B.3+B.5. Without it, `/api/status-datasets` can't
  // distinguish "snapshot cron ran fine" from "cron never ran". Driven via
  // the public `snapshotPortfolios()` API + a `fetchImpl` that satisfies
  // both `loadActivePortfolioIds` and `loadPortfolioHoldings`.
  function makeFetchImpl({ holdings = [{ code: '2330', shares: 100 }] } = {}) {
    return vi.fn().mockImplementation(async (url) => {
      const u = String(url || '')
      if (u.includes('/api/brain')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings }),
        }
      }
      // active-portfolios fallback
      return {
        ok: true,
        status: 200,
        json: async () => ({ portfolios: [{ id: 'me' }] }),
      }
    })
  }

  it('records a silent-drop entry when TWSE fallback throws but keeps Shioaji-priced snapshot', async () => {
    recordSilentDropMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    // Inject a loadPrices that throws — simulates TWSE fallback 5xx / network failure.
    const upstreamError = new Error('TWSE upstream unavailable')
    const failingLoadPrices = vi.fn().mockRejectedValue(upstreamError)
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)

    const summary = await snapshotPortfolios({
      loadPrices: failingLoadPrices,
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      fetchImpl: makeFetchImpl(),
      writeSnapshot,
    })

    // Phase B: TWSE is same-date rescue only. A fallback failure is logged, while
    // the Shioaji primary price still writes a degraded-capable snapshot.
    expect(summary.succeeded).toBe(1)
    expect(writeSnapshot).toHaveBeenCalledTimes(1)
    expect(writeSnapshot.mock.calls[0][1].pricing.fallbackError).toBe('TWSE upstream unavailable')
    expect(recordSilentDropMock).toHaveBeenCalledTimes(1)
    const call = recordSilentDropMock.mock.calls[0][0]
    expect(call.context).toBe('snapshot-portfolios.fetchAllStockDailyPrices')
    expect(call.reason).toBe('fetch-failed')
    expect(call.dataset).toBe('twse-stock-day-all')
    expect(call.error).toBe(upstreamError)
  })

  it('does not duplicate silent-drop entry when the raw TWSE boundary already logged', async () => {
    recordSilentDropMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    const upstreamError = new Error('TWSE upstream unavailable')
    upstreamError.silentDropLogged = true
    const failingLoadPrices = vi.fn().mockRejectedValue(upstreamError)

    const summary = await snapshotPortfolios({
      loadPrices: failingLoadPrices,
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      fetchImpl: makeFetchImpl(),
      writeSnapshot: vi.fn().mockResolvedValue(undefined),
    })

    expect(summary.succeeded).toBe(1)
    expect(recordSilentDropMock).not.toHaveBeenCalled()
  })

  it('does NOT record a silent-drop entry on successful fetch', async () => {
    recordSilentDropMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    const successLoadPrices = vi.fn().mockResolvedValue([])

    await snapshotPortfolios({
      loadPrices: successLoadPrices,
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      fetchImpl: makeFetchImpl(),
      writeSnapshot: vi.fn().mockResolvedValue(undefined),
    })

    expect(recordSilentDropMock).not.toHaveBeenCalled()
  })

  it('PR #4 prereq: markCronOutcome(produced:true) fires when at least 1 portfolio snapshot lands', async () => {
    markCronOutcomeMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    const writeSnapshot = vi.fn().mockResolvedValue(undefined)
    await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot,
      fetchImpl: makeFetchImpl(),
    })

    expect(writeSnapshot).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'snapshot-portfolios',
      expect.objectContaining({ produced: true, access: 'private' })
    )
  })

  it('PR #4 prereq: does NOT mark the cron at all on a pure empty-holdings no-op', async () => {
    markCronOutcomeMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    // Empty holdings → all portfolios skip (summary.succeeded === 0, summary.failed === 0)
    await snapshotPortfolios({
      loadPrices: async () => [],
      writeSnapshot: vi.fn().mockResolvedValue(undefined),
      fetchImpl: makeFetchImpl({ holdings: [] }),
    })

    // 3-state: a pure skip (nothing produced, nothing failed) marks NEITHER success nor failure —
    // it is not fresh output (would lie about freshness) and not an outage (would false-alarm).
    expect(markCronOutcomeMock).not.toHaveBeenCalled()
  })

  it('PR #4 prereq: marks FAILURE when portfolios are attempted but ALL fail', async () => {
    markCronOutcomeMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    // Holdings present (not skipped) but every snapshot write throws → summary.failed > 0, succeeded === 0.
    const writeSnapshot = vi.fn().mockRejectedValue(new Error('blob write failed'))
    await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot,
      fetchImpl: makeFetchImpl(),
    })

    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'snapshot-portfolios',
      expect.objectContaining({ produced: false, access: 'private' })
    )
  })

  it('PR-B: DEGRADED owner /api/brain holdings → failure marker, no snapshot written (Codex R3 durable-harm chain)', async () => {
    markCronOutcomeMock.mockClear()
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    // /api/brain serves last-known holdings with degraded:true when its primary store is down. Snapshotting those
    // (possibly pre-trade) quantities against fresh prices would persist a WRONG daily value AND advance a fresh
    // marker — the durable-harm chain. This asserts the WHOLE chain fails closed, not just the loader throw.
    const degradedBrainFetch = vi.fn(async (url) => {
      if (String(url || '').includes('/api/brain')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            holdings: [{ code: '2330', shares: 100 }],
            degraded: true,
            storage: { lastKnown: true },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ portfolios: [{ id: 'me' }] }) }
    })
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)

    const summary = await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot,
      fetchImpl: degradedBrainFetch,
    })

    expect(summary).toMatchObject({ processed: 1, succeeded: 0, failed: 1, skipped: 0 })
    expect(writeSnapshot).not.toHaveBeenCalled() // never fabricated a snapshot from unverifiable holdings
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'snapshot-portfolios',
      expect.objectContaining({ produced: false, access: 'private' })
    )
  })

  // A holdings-blob listImpl for a non-owner portfolio ('other'): registry is not read (portfolioIds passed
  // explicitly), so the only signed read is 'other's holdings blob, which fetchSignedBlobJson (mock) supplies.
  function nonOwnerHoldingsListImpl() {
    return vi.fn(async ({ prefix }) =>
      String(prefix).includes('holdings') || prefix === 'portfolios/active.json'
        ? { blobs: [{ pathname: String(prefix) }] }
        : { blobs: [] }
    )
  }

  it('PR-B R7: a CORRUPT non-owner holdings body fails the run marker even though the owner succeeded', async () => {
    markCronOutcomeMock.mockClear()
    fetchSignedBlobJson.mockResolvedValueOnce({ portfolioIds: ['me', 'other'] })
    fetchSignedBlobJson.mockResolvedValueOnce({ success: true, note: 'corrupt non-owner body' }) // no holdings array
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)

    const summary = await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot,
      fetchImpl: makeFetchImpl(), // owner /api/brain healthy
      listImpl: nonOwnerHoldingsListImpl(),
    })

    // Owner succeeded, but the configured non-owner hard-failed → the run marker must be a FAILURE, not masked green.
    expect(summary).toMatchObject({ processed: 2, succeeded: 1, failed: 1 })
    expect(writeSnapshot).toHaveBeenCalledTimes(1) // owner snapshot IS still written
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'snapshot-portfolios',
      expect.objectContaining({ produced: false, access: 'private' })
    )
  })

  it('PR-B R7: a DEGRADED non-owner holdings body is rejected (not snapshotted) and fails the run marker', async () => {
    markCronOutcomeMock.mockClear()
    fetchSignedBlobJson.mockResolvedValueOnce({ portfolioIds: ['me', 'other'] })
    fetchSignedBlobJson.mockResolvedValueOnce({
      holdings: [{ code: '2330', shares: 2 }],
      degraded: true,
      storage: { lastKnown: true },
    })
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')
    const writeSnapshot = vi.fn().mockResolvedValue(undefined)

    const summary = await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot,
      fetchImpl: makeFetchImpl(),
      listImpl: nonOwnerHoldingsListImpl(),
    })

    expect(summary).toMatchObject({ processed: 2, succeeded: 1, failed: 1 })
    expect(writeSnapshot).toHaveBeenCalledTimes(1) // only the owner — the degraded non-owner was NOT snapshotted
    expect(markCronOutcomeMock).toHaveBeenCalledWith(
      'snapshot-portfolios',
      expect.objectContaining({ produced: false, access: 'private' })
    )
  })

  it('PR #4 prereq: marker failure is non-fatal (does not throw)', async () => {
    markCronOutcomeMock.mockReset()
    markCronOutcomeMock.mockRejectedValueOnce(new Error('blob write failed'))
    vi.resetModules()
    const { snapshotPortfolios } = await import('../../api/cron/snapshot-portfolios.js')

    const summary = await snapshotPortfolios({
      loadClosePrices: vi.fn().mockResolvedValue(makeCloseSnapshot()),
      loadPrices: async () => [{ code: '2330', closingPrice: 1000 }],
      writeSnapshot: vi.fn().mockResolvedValue(undefined),
      fetchImpl: makeFetchImpl(),
    })

    expect(summary.succeeded).toBe(1)
    expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
    // Restore for following tests in this file
    markCronOutcomeMock.mockReset().mockResolvedValue(undefined)
  })

  // RC2 (2026-07-13): the HANDLER (default export) catch. The three-state marker
  // block inside snapshotPortfolios only fires AFTER the write loop — but every
  // step before it (holdings load, close-price walkback) can THROW, unwinding
  // snapshotPortfolios entirely. The old handler catch wrote NO marker, so a
  // thrown handler left a stale-green last-success. The new catch calls
  // markCronOutcome(produced:false). This test drives the real handler so
  // snapshotPortfolios rejects (resolveSnapshotQuotes throws — the one call in
  // snapshotPortfolios that is NOT wrapped in try/catch) and asserts the failure
  // marker fires + a 500 is returned.
  it('PR #4 prereq: HANDLER catch marks FAILURE (produced:false) + returns 500 when snapshotPortfolios throws', async () => {
    markCronOutcomeMock.mockReset().mockResolvedValue(undefined)
    vi.resetModules()

    // Force the close-price walkback to hit typed read-error on its FIRST read:
    // primary=gcs with no bucket makes readFromGcs throw "GCS bucket is required"
    // before any network. resolveSnapshotQuotes must rethrow that exact cause (not
    // misclassify it as NO_CLOSE_PRICE_SNAPSHOT), then the handler catch marks failure.
    const savedEnv = {
      STORAGE_PRIMARY_CLOSE_PRICE: process.env.STORAGE_PRIMARY_CLOSE_PRICE,
      GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
      CRON_SECRET: process.env.CRON_SECRET,
    }
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
    delete process.env.GCS_BUCKET_PRIVATE
    process.env.CRON_SECRET = 'test-cron-secret'

    // The handler does NOT inject fetchImpl → snapshotPortfolios uses the global
    // fetch. Make the owner ('me') holdings load SUCCEED so pendingSnapshots is
    // non-empty and control reaches resolveSnapshotQuotes (the throw site). If
    // holdings failed instead, the loop would swallow it (summary.failed) and the
    // handler would NOT throw — so a real, successful holdings fetch is required.
    const fetchStub = vi.fn().mockImplementation(async (url) => {
      if (String(url || '').includes('/api/brain')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: [{ code: '2330', shares: 100 }] }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })
    vi.stubGlobal('fetch', fetchStub)

    try {
      const handler = (await import('../../api/cron/snapshot-portfolios.js')).default

      const req = {
        method: 'POST',
        headers: { authorization: 'Bearer test-cron-secret' },
        body: {},
        query: {},
      }
      const res = {
        statusCode: 0,
        body: null,
        setHeader() {},
        status(code) {
          this.statusCode = code
          return this
        },
        json(payload) {
          this.body = payload
          return this
        },
        end() {
          return this
        },
      }

      await handler(req, res)

      // 500 alone is NOT fail-on-old (the old handler ALSO returned 500). The
      // load-bearing assertion is the marker call below.
      expect(res.statusCode).toBe(500)
      expect(res.body).toMatchObject({
        ok: false,
        outcome: 'failed',
        scope: {
          producer: 'api',
          mode: 'daily',
          requestedPortfolioIds: null,
          requestedDates: expect.any(Array),
        },
        markerStatus: 'written',
        code: 'SNAPSHOT_FAILED',
        error: 'snapshot portfolios failed',
      })

      // Proof we reached the throw site: the holdings fetch actually ran (so
      // pendingSnapshots was non-empty and resolveSnapshotQuotes was invoked).
      expect(fetchStub).toHaveBeenCalled()

      // FAIL-ON-OLD: the old handler catch wrote NO marker. snapshotPortfolios
      // threw at resolveSnapshotQuotes BEFORE its own marker block, so the ONLY
      // markCronOutcome call this run is the new handler catch — exactly once,
      // with produced:false. Deleting the produced:false assertion would leave a
      // test that still asserts the marker was called (not 0 times).
      expect(markCronOutcomeMock).toHaveBeenCalledTimes(1)
      expect(markCronOutcomeMock).toHaveBeenCalledWith(
        'snapshot-portfolios',
        expect.objectContaining({
          produced: false,
          error: expect.objectContaining({
            message: expect.stringContaining('GCS bucket is required'),
          }),
        })
      )
    } finally {
      vi.unstubAllGlobals()
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      markCronOutcomeMock.mockReset().mockResolvedValue(undefined)
    }
  })
})

describe('loadActivePortfolioIds · strict mode for the close collector (PR-HPI-1 v12)', () => {
  it('a registry it cannot READ: owner by default (the snapshot job); strict rejects so the close collector fails closed', async () => {
    const { loadActivePortfolioIds, OWNER_PORTFOLIO_ID } =
      await import('../../api/cron/snapshot-portfolios.js')
    const listImpl = async () => {
      throw new Error('network down')
    }
    await expect(loadActivePortfolioIds({ listImpl, token: 't' })).resolves.toEqual([
      OWNER_PORTFOLIO_ID,
    ])
    await expect(loadActivePortfolioIds({ listImpl, token: 't', strict: true })).rejects.toThrow(
      /active-portfolios registry unreadable: network down/u
    )
    // a registry that is genuinely absent is still the owner in both modes (fresh install)
    const absent = async () => ({ blobs: [] })
    await expect(
      loadActivePortfolioIds({ listImpl: absent, token: 't', strict: true })
    ).resolves.toEqual([OWNER_PORTFOLIO_ID])
  })

  it('Codex R6: strict treats "cannot read" as unreadable — no blob token, or a list response without a blobs array — never as absent', async () => {
    const { loadActivePortfolioIds, OWNER_PORTFOLIO_ID } =
      await import('../../api/cron/snapshot-portfolios.js')
    const wellFormedEmpty = async () => ({ blobs: [] })
    const malformed = async () => ({ wat: [] })
    await expect(loadActivePortfolioIds({ listImpl: wellFormedEmpty, token: '' })).resolves.toEqual(
      [OWNER_PORTFOLIO_ID]
    )
    await expect(
      loadActivePortfolioIds({ listImpl: wellFormedEmpty, token: '', strict: true })
    ).rejects.toThrow(/registry unreadable: no blob token/u)
    await expect(loadActivePortfolioIds({ listImpl: malformed, token: 't' })).resolves.toEqual([
      OWNER_PORTFOLIO_ID,
    ])
    await expect(
      loadActivePortfolioIds({ listImpl: malformed, token: 't', strict: true })
    ).rejects.toThrow(/registry unreadable: malformed list response/u)
    // only a well-formed empty list is the absent registry → owner in both modes
    await expect(
      loadActivePortfolioIds({ listImpl: wellFormedEmpty, token: 't', strict: true })
    ).resolves.toEqual([OWNER_PORTFOLIO_ID])
  })

  it('an EXISTING registry whose id array is empty: owner by default, a genuine [] in strict mode (Codex R4)', async () => {
    const { loadActivePortfolioIds, OWNER_PORTFOLIO_ID } =
      await import('../../api/cron/snapshot-portfolios.js')
    const present = async () => ({ blobs: [{ pathname: 'active-portfolios.json' }] })
    fetchSignedBlobJson.mockResolvedValueOnce({ portfolioIds: [] })
    await expect(loadActivePortfolioIds({ listImpl: present, token: 't' })).resolves.toEqual([
      OWNER_PORTFOLIO_ID,
    ])
    fetchSignedBlobJson.mockResolvedValueOnce({ portfolioIds: [] })
    await expect(
      loadActivePortfolioIds({ listImpl: present, token: 't', strict: true })
    ).resolves.toEqual([])
    // A present JSON null registry still fails closed in both modes.
    for (const strict of [false, true]) {
      fetchSignedBlobJson.mockResolvedValueOnce(null)
      await expect(
        loadActivePortfolioIds({ listImpl: present, token: 't', strict })
      ).rejects.toMatchObject({
        code: 'REMOTE_CORRUPT',
        cause: { code: 'STORED_NULL_PAYLOAD' },
      })
    }
  })
})

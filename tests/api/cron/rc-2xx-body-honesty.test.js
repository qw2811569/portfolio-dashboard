import { describe, it, expect, vi } from 'vitest'

import { isHealthyInternalJson } from '../../../api/_lib/upstream-timeout.js'
import { fetchDailyConfirmationDossier } from '../../../api/cron/confirm-daily-report.js'
import { runWarmer, shouldMarkWarmSuccess } from '../../../api/cron/warm-finmind-dataset.js'
import {
  loadPortfolioHoldings,
  loadActivePortfolioIds,
} from '../../../api/cron/snapshot-portfolios.js'
import {
  loadActivePortfolioIds as loadActivePortfolioIdsTracked,
  loadTrackedStocksWithFallback,
} from '../../../api/_lib/tracked-stocks.js'

// A 2xx whose body is not JSON (proxy HTML / captcha / truncated stream). response.json() rejects → null.
function garbage200() {
  return {
    ok: true,
    status: 200,
    text: async () => '<html>',
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON at position 0')
    },
  }
}
// A 2xx that PARSES to a valid object but is missing the expected array field (e.g. `{ error: 'captcha' }` or a
// truncated-but-valid object). This is the case a null-deref cannot mask — it proves the GUARD, not a crash.
function wrongShape200() {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: true, note: 'no data field here' }),
    json: async () => ({ success: true, note: 'no data field here' }),
  }
}
// `/api/finmind`'s degraded-outage 200: well-shaped (data:[]) but degraded:true → FinMind returned no fresh data.
function degraded200() {
  return { ok: true, status: 200, json: async () => ({ success: true, degraded: true, data: [] }) }
}
// `/api/brain`'s degraded 200: well-shaped last-known holdings but degraded:true / storage.lastKnown → the
// PRIMARY store was unavailable, so these quantities may not reflect a trade made during the outage.
function degradedHoldings200(rows) {
  return {
    ok: true,
    status: 200,
    text: async () =>
      JSON.stringify({ holdings: rows, degraded: true, storage: { lastKnown: true } }),
    json: async () => ({ holdings: rows, degraded: true, storage: { lastKnown: true } }),
  }
}
// A well-formed but genuinely EMPTY 2xx — must still be accepted, not mistaken for garbage.
function validEmpty(field) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: true, [field]: [] }),
    json: async () => ({ success: true, [field]: [] }),
  }
}
function valid(field, rows) {
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: true, [field]: rows }),
    json: async () => ({ success: true, [field]: rows }),
  }
}

describe('isHealthyInternalJson predicate', () => {
  it('accepts a well-formed object with the expected array field (incl. empty)', () => {
    expect(isHealthyInternalJson({ data: [] }, 'data')).toBe(true)
    expect(isHealthyInternalJson({ data: [{ x: 1 }] }, 'data')).toBe(true)
    expect(isHealthyInternalJson({ holdings: [] }, 'holdings')).toBe(true)
  })
  it('rejects a parse failure (null) and non-objects', () => {
    expect(isHealthyInternalJson(null, 'data')).toBe(false)
    expect(isHealthyInternalJson(undefined, 'data')).toBe(false)
    expect(isHealthyInternalJson('<html>', 'data')).toBe(false)
    expect(isHealthyInternalJson(42, 'data')).toBe(false)
  })
  it('rejects an object that lacks the array field or has it as a non-array', () => {
    expect(isHealthyInternalJson({}, 'data')).toBe(false)
    expect(isHealthyInternalJson({ error: 'captcha' }, 'data')).toBe(false)
    expect(isHealthyInternalJson({ data: null }, 'data')).toBe(false)
    expect(isHealthyInternalJson({ data: 'x' }, 'data')).toBe(false)
  })
})

describe('confirm fetchDailyConfirmationDossier — 2xx garbage body ≠ live-empty (N-2)', () => {
  it('records a fetch ERROR for a malformed 2xx dataset (not silent data:[] with error:null)', async () => {
    const dossier = await fetchDailyConfirmationDossier('2330', {
      origin: 'http://localhost',
      fetchImpl: vi.fn(async () => garbage200()),
      marketDate: '2026-05-11',
      report: { changes: [{ code: '2330', name: '台積電', type: '股票' }] },
    })
    const states = Object.values(dossier.finmind.datasets)
    expect(states.length).toBeGreaterThan(0)
    // EVERY dataset must be flagged as errored — a malformed 200 cannot masquerade as a confirmed empty dataset.
    for (const state of states) {
      expect(state.error?.reason).toBeTruthy()
    }
  })
  it('records a fetch ERROR for a wrong-shape 2xx dataset (parseable object, no data array)', async () => {
    // The tooth a null-deref cannot mask: wrongShape200 PARSES fine, so without the guard it coerces to a silent
    // empty (no error). Only the guard turns it into an honest dataset error.
    const dossier = await fetchDailyConfirmationDossier('2330', {
      origin: 'http://localhost',
      fetchImpl: vi.fn(async () => wrongShape200()),
      marketDate: '2026-05-11',
      report: { changes: [{ code: '2330', name: '台積電', type: '股票' }] },
    })
    for (const state of Object.values(dossier.finmind.datasets)) {
      expect(state.error?.reason).toBeTruthy()
    }
  })
  it('still accepts a well-formed EMPTY 2xx dataset (data:[] with no error)', async () => {
    const dossier = await fetchDailyConfirmationDossier('2330', {
      origin: 'http://localhost',
      fetchImpl: vi.fn(async () => validEmpty('data')),
      marketDate: '2026-05-11',
      report: { changes: [{ code: '2330', name: '台積電', type: '股票' }] },
    })
    for (const state of Object.values(dossier.finmind.datasets)) {
      expect(state.data).toEqual([])
      expect(state.error).toBeFalsy()
    }
  })
})

describe('warm runWarmer — 2xx garbage body is a FAILURE, not a warmed success (N-2)', () => {
  it('counts a malformed 2xx as a failure so the success marker is withheld', async () => {
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl: vi.fn(async () => garbage200()),
      now: new Date('2026-05-18T09:00:00.000Z'),
    })
    expect(result.warmed).toBe(0)
    expect(result.failures.length).toBe(1)
    expect(result.failures[0].error).toMatch(/malformed/i)
  })
  it('counts a wrong-shape 2xx (parseable, no data array) as a failure', async () => {
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl: vi.fn(async () => wrongShape200()),
      now: new Date('2026-05-18T09:00:00.000Z'),
    })
    expect(result.warmed).toBe(0)
    expect(result.failures.length).toBe(1)
    // Marker-level: an all-failure warm must NOT advance the success marker.
    expect(shouldMarkWarmSuccess(result)).toBe(false)
  })
  it('treats a DEGRADED-200 (FinMind outage shape) as a failure, NOT a warmed success (Codex P1)', async () => {
    // /api/finmind answers a classified upstream failure with { success:true, degraded:true, data:[] }. It is
    // well-shaped, so the array check alone would pass it — but it means NO fresh data was cached. Marking it
    // warmed would advance the freshness marker over a real FinMind outage (stale-green).
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl: vi.fn(async () => degraded200()),
      now: new Date('2026-05-18T09:00:00.000Z'),
    })
    expect(result.warmed).toBe(0)
    expect(result.failures.length).toBe(1)
    expect(result.failures[0].error).toMatch(/degraded/i)
    expect(shouldMarkWarmSuccess(result)).toBe(false)
  })
  it('when the code loader yields [] (the corrupt-registry outcome) warm marks no success', async () => {
    // Completes the warm chain: a corrupt registry throws → loadCodesFromTrackedStocks catches → [] codes.
    // loadCodesImpl:()=>[] simulates that outcome; the tail asserts an empty code set warms nothing, so
    // shouldMarkWarmSuccess is false → no stale-green (vs the OLD owner-only fallback that warmed + marked success).
    const result = await runWarmer({
      dataset: 'institutional',
      codes: [],
      loadCodesImpl: async () => [],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl: vi.fn(async () => validEmpty('data')), // never reached with 0 codes
      now: new Date('2026-05-18T09:00:00.000Z'),
    })
    expect(result.warmed).toBe(0)
    expect(shouldMarkWarmSuccess(result)).toBe(false)
  })
  it('keeps well-formed but unconfirmed EMPTY 2xx unknown', async () => {
    const result = await runWarmer({
      dataset: 'institutional',
      codes: ['2330'],
      origin: 'http://localhost',
      perStockPauseMs: 0,
      isTradingDay: true,
      fetchImpl: vi.fn(async () => validEmpty('data')),
      now: new Date('2026-05-18T09:00:00.000Z'),
    })
    expect(result.warmed).toBe(0)
    expect(result.unknownEmpty).toBe(1)
    expect(result.degraded).toBe(true)
    expect(result.failures.length).toBe(0)
    expect(shouldMarkWarmSuccess(result)).toBe(false)
  })
})

describe('snapshot loadPortfolioHoldings owner — 2xx garbage body THROWS, not empty-skip (N-3)', () => {
  it('throws on a malformed 2xx /api/brain body (so the run records a failure, not a stale-green skip)', async () => {
    await expect(
      loadPortfolioHoldings('me', {
        origin: 'http://localhost',
        token: 'tok',
        fetchImpl: vi.fn(async () => garbage200()),
      })
    ).rejects.toThrow(/malformed 2xx body/i)
  })
  it('throws on a DEGRADED-200 (last-known holdings) — never snapshots unverifiable quantities as fresh (Codex P2)', async () => {
    // /api/brain serves last-known holdings with degraded:true when its primary store is down. If the user traded
    // during the outage, those quantities are stale — snapshotting them against fresh prices would persist a WRONG
    // daily value and advance a fresh marker (durable distortion). Fail closed → the run records a failure and the
    // display walks back to the last good snapshot.
    await expect(
      loadPortfolioHoldings('me', {
        origin: 'http://localhost',
        token: 'tok',
        fetchImpl: vi.fn(async () => degradedHoldings200([{ code: '2330', shares: 1000 }])),
      })
    ).rejects.toThrow(/degraded/i)
  })
  it('throws on a wrong-shape 2xx (parseable object, no holdings array) — not a silent empty-skip', async () => {
    // wrongShape200 parses fine, so without the guard it returns `undefined` → the snapshot loop treats the owner
    // as an empty "skip" and leaves the marker stale-green. The guard makes it an honest throw instead.
    await expect(
      loadPortfolioHoldings('me', {
        origin: 'http://localhost',
        token: 'tok',
        fetchImpl: vi.fn(async () => wrongShape200()),
      })
    ).rejects.toThrow(/malformed 2xx body/i)
  })
  it('still returns holdings for a well-formed response (incl. genuinely empty)', async () => {
    const empty = await loadPortfolioHoldings('me', {
      origin: 'http://localhost',
      token: 'tok',
      fetchImpl: vi.fn(async () => validEmpty('holdings')),
    })
    expect(empty).toEqual([])
    const filled = await loadPortfolioHoldings('me', {
      origin: 'http://localhost',
      token: 'tok',
      fetchImpl: vi.fn(async () => valid('holdings', [{ code: '2330', shares: 1000 }])),
    })
    expect(filled).toEqual([{ code: '2330', shares: 1000 }])
  })

  // Non-owner portfolios load holdings from a signed blob, NOT /api/brain. fetchSignedBlobJson accepts any 200
  // and returns its body — so the same wrong-shape-to-empty hole exists there (Codex PR-B R3).
  it('throws on a non-owner holdings blob that EXISTS but is wrong-shape (not a silent empty-skip)', async () => {
    const listImpl = vi.fn(async () => ({
      blobs: [{ pathname: 'portfolios/other/holdings/latest.json' }],
    }))
    const fetchImpl = vi.fn(async () => wrongShape200()) // signed-blob read returns a parseable wrong shape
    await expect(
      loadPortfolioHoldings('other', {
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toThrow(/malformed body/i)
  })
  it('treats a genuinely ABSENT non-owner holdings blob (no blob) as a legit empty, not a failure', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [] })) // no holdings blob for this portfolio yet
    const holdings = await loadPortfolioHoldings('other', {
      origin: 'http://localhost',
      token: 'tok',
      listImpl,
      fetchImpl: vi.fn(),
    })
    expect(holdings).toEqual([])
  })
  it('throws on a non-owner holdings blob flagged degraded (last-known) — mirrors the owner degraded reject (Codex R7)', async () => {
    const listImpl = vi.fn(async () => ({
      blobs: [{ pathname: 'portfolios/other/holdings/latest.json' }],
    }))
    const fetchImpl = vi.fn(async () => degradedHoldings200([{ code: '2330', shares: 1000 }]))
    await expect(
      loadPortfolioHoldings('other', {
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toThrow(/degraded/i)
  })
  it('throws on a non-owner holdings blob whose 2xx body is INVALID JSON (present-but-corrupt, not absent)', async () => {
    const listImpl = vi.fn(async () => ({
      blobs: [{ pathname: 'portfolios/other/holdings/latest.json' }],
    }))
    const fetchImpl = vi.fn(async () => garbage200()) // signed-blob read with native parser-invalid text
    await expect(
      loadPortfolioHoldings('other', {
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  })
  it('throws on a non-owner holdings blob that EXISTS with a JSON-literal null body (present ≠ absent)', async () => {
    // fetchSignedBlobJson returns response.json() verbatim, so a 200 whose body is literally `null` reaches the
    // caller as null. A `payload !== null` sentinel would mistake this EXISTING-but-corrupt blob for an absent one
    // and skip it (stale-green). With found/payload it is a present-but-malformed body → throw (Codex R4).
    const listImpl = vi.fn(async () => ({
      blobs: [{ pathname: 'portfolios/other/holdings/latest.json' }],
    }))
    const fetchImpl = vi.fn(async () => new Response('null'))
    await expect(
      loadPortfolioHoldings('other', {
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  })
})

describe('loadActivePortfolioIds — a present-but-corrupt registry must not silently drop portfolios (Codex R4)', () => {
  it('throws on a registry blob that EXISTS but is wrong-shape (no id array) — no silent owner-only fallback', async () => {
    // A corrupt portfolios/active.json that should have listed e.g. demoinsider must NOT degrade to owner-only:
    // that drops the non-owner while owner-success stamps a fresh marker (stale-green coverage). Fail the run.
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => wrongShape200()) // { success:true } — no portfolioIds/activePortfolioIds
    await expect(
      loadActivePortfolioIds({ origin: 'http://localhost', token: 'tok', listImpl, fetchImpl })
    ).rejects.toThrow(/registry present but malformed/i)
  })
  it('throws on a present registry whose 2xx body is INVALID JSON (proxy HTML/captcha) — not owner-only', async () => {
    // The core 2xx-bad-body case: fetchSignedBlobJson does response.json(), which REJECTS on non-JSON. That reject
    // happens inside readJsonFromFirstBlob for a FOUND blob → it must surface as present-but-corrupt (throw), NOT
    // be swallowed by the list/network catch and fall back to owner-only (Codex R6).
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => garbage200()) // 200 whose json() throws
    await expect(
      loadActivePortfolioIds({ origin: 'http://localhost', token: 'tok', listImpl, fetchImpl })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  })
  it('falls back to the owner when the registry is genuinely ABSENT (fresh install, no blob)', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [] }))
    const ids = await loadActivePortfolioIds({
      origin: 'http://localhost',
      token: 'tok',
      listImpl,
      fetchImpl: vi.fn(),
    })
    expect(ids).toEqual(['me'])
  })
  it('falls back to the owner on a genuine registry READ failure (list throws) — distinct from corruption', async () => {
    const listImpl = vi.fn(async () => {
      throw new Error('blob list network failure')
    })
    const ids = await loadActivePortfolioIds({
      origin: 'http://localhost',
      token: 'tok',
      listImpl,
      fetchImpl: vi.fn(),
    })
    expect(ids).toEqual(['me'])
  })
  it('returns the configured ids for a well-formed registry', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ portfolioIds: ['me', 'demoinsider'] }),
      json: async () => ({ portfolioIds: ['me', 'demoinsider'] }),
    }))
    const ids = await loadActivePortfolioIds({
      origin: 'http://localhost',
      token: 'tok',
      listImpl,
      fetchImpl,
    })
    expect(ids).toEqual(['me', 'demoinsider'])
  })
})

// The SECOND registry reader (api/_lib/tracked-stocks.js) feeds the warmer's normal (no-`codes`) path via
// loadTrackedStocksWithFallback → loadCodesFromTrackedStocks. It had the same fail-open sentinel (Codex R5): a
// corrupt registry silently fell back to owner-only, dropping a configured non-owner while the warmer still
// stamped success. It now shares the same found/payload + fail-close semantics.
describe('tracked-stocks loadActivePortfolioIds — corrupt registry fails closed (feeds warm · Codex R5)', () => {
  it('throws on a present-but-malformed registry (no silent owner-only fallback)', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => wrongShape200())
    await expect(
      loadActivePortfolioIdsTracked({
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toThrow(/registry present but malformed/i)
  })
  it('falls back to owner when the registry is genuinely ABSENT', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [] }))
    const ids = await loadActivePortfolioIdsTracked({
      origin: 'http://localhost',
      token: 'tok',
      listImpl,
      fetchImpl: vi.fn(),
    })
    expect(ids).toEqual(['me'])
  })
  it('throws on a present registry whose 2xx body is INVALID JSON (proxy HTML/captcha) — not owner-only (Codex R6)', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => garbage200()) // 200 whose json() throws
    await expect(
      loadActivePortfolioIdsTracked({
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  })
  it('propagates the corrupt-registry failure up through loadTrackedStocksWithFallback (→ warm gets no codes, no false success)', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => wrongShape200())
    // The throw propagates to loadCodesFromTrackedStocks' catch → [] codes → warmed:0 → shouldMarkWarmSuccess false.
    await expect(
      loadTrackedStocksWithFallback({
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toThrow(/registry present but malformed/i)
  })
  it('propagates an INVALID-JSON registry through loadTrackedStocksWithFallback too (the warm no-codes chain)', async () => {
    const listImpl = vi.fn(async () => ({ blobs: [{ pathname: 'portfolios/active.json' }] }))
    const fetchImpl = vi.fn(async () => garbage200())
    await expect(
      loadTrackedStocksWithFallback({
        origin: 'http://localhost',
        token: 'tok',
        listImpl,
        fetchImpl,
      })
    ).rejects.toMatchObject({ code: 'REMOTE_CORRUPT' })
  })
})

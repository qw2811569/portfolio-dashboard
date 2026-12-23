import { describe, it, expect, vi } from 'vitest'
import { extractQuotesFromTwsePayload } from '../../src/lib/marketSyncRuntime.js'
import {
  extractBestPrice,
  extractYesterday,
  normalizeMarketPriceCache,
} from '../../src/lib/market.js'
import { fetchMarketQuotesWithDegradedFallback } from '../../src/lib/marketQuoteFallback.js'
import {
  buildOfficialCloseQuotes,
  buildOfficialPriceRows,
  fetchOfficialClosePrices,
} from '../../src/lib/officialCloseOverlay.js'
import {
  createPriceAttempt,
  createPriceRequestIdentity,
  reconcilePriceEnvelope,
  priceCoverage,
  normalizePriceRow,
  selectCompletePrices,
} from '../../src/lib/priceEnvelope.js'
import { canRunPostClosePriceSync, priceEvidenceRetryDecision } from '../../src/lib/datetime.js'
import { fetchAllStockDailyPrices } from '../../api/_lib/twse-market-data.js'
import { officialFixture, mis, response } from '../fixtures/price-envelope.js'

const options = { extractBestPrice, extractYesterday, includeEvidence: true }
const extract = (rows) => extractQuotesFromTwsePayload({ msgArray: rows }, options)
const officialRows = (prices, day) =>
  buildOfficialPriceRows(officialFixture(prices, day), Object.keys(prices))
const attempt = (rows, codes = Object.keys(rows), id = 'one') =>
  createPriceAttempt({
    requestId: id,
    generation: id,
    requestedCodes: codes,
    rows,
    settledAt: '2026-10-07T22:01:00+08:00',
  })
const record = (rows, codes) =>
  reconcilePriceEnvelope(null, attempt(rows, codes), { requestId: 'one', generation: 'one' })
const fallback = (codes, fetchImpl) =>
  fetchMarketQuotesWithDegradedFallback(codes, {
    ...options,
    logFailures: false,
    now: '2026-10-08T10:00:00+08:00',
    fetchImpl,
  })

describe('QP fixed counterexamples (synthetic 2026-10-07(Wed))', () => {
  it('request identities work without secure-context randomUUID', () => {
    vi.stubGlobal('crypto', undefined)
    try {
      const first = createPriceRequestIdentity()
      const second = createPriceRequestIdentity()
      expect(first.requestId).toEqual(expect.any(String))
      expect(first.requestId).not.toBe(second.requestId)
      expect(first.generation).not.toBe(first.requestId)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('P01 preserves each MIS date, never the global latest date', () => {
    const result = extract([mis(), mis('2317', '20261006'), mis('2454', '')])
    expect(result.priceRows['2330'].asOf).toBe('2026-10-07')
    expect(result.priceRows['2317'].asOf).toBe('2026-10-06')
    expect(result.priceRows['2454'].asOf).toBe(null)
  })
  it.each(['h', 'o'])('P02 %s alone is ignored under B-2; MIS z is intraday', (field) => {
    const result = extract([
      mis('2330', '20261007', { z: '-', h: '-', o: '-', y: '-', [field]: '120' }),
    ])
    expect(result.priceRows['2330']).toBeUndefined()
    expect(extract([mis()]).priceRows['2330'].priceKind).toBe('intraday')
  })
  it('P02 y alone at 13:31 remains reference; MIS z is intraday', () => {
    const result = extract([mis('2330', '20261007', { z: '-', h: '-', o: '-', y: '120' })])
    expect(result.priceRows['2330']).toMatchObject({ price: 120, priceKind: 'reference' })
    expect(extract([mis()]).priceRows['2330'].priceKind).toBe('intraday')
  })
  it('P03 shadow normalizer preserves evidence; legacy stays unchanged and cannot prove close', () => {
    const row = officialRows({ 2330: 111 })['2330']
    expect(normalizePriceRow(row)).toEqual(row)
    const legacy = normalizeMarketPriceCache({
      marketDate: '2026-10-07',
      prices: { 2330: { price: 111 } },
    })
    expect(normalizePriceRow({ ...legacy.prices['2330'], code: '2330' })).toMatchObject({
      asOf: null,
      priceKind: 'unverified',
      evidenceVersion: null,
    })
  })
  it('P04/P11 request missing difference is partial even when failedCodes is empty', async () => {
    const result = await fallback(['2330', '2317'], async () => response({ msgArray: [mis()] }))
    const latest = attempt(result.priceRows, ['2330', '2317'])
    expect(latest).toMatchObject({
      status: 'partial',
      missingCodes: ['2317'],
      requestComplete: false,
      valuationComplete: false,
    })
  })
  it('P05 request complete is separate from mixed-day valuation complete', () => {
    const rows = { ...officialRows({ 2330: 111 }), ...officialRows({ 2317: 102 }, '2026-10-06') }
    expect(attempt(rows)).toMatchObject({
      status: 'success',
      requestComplete: true,
      valuationComplete: false,
      asOf: null,
    })
  })
  it('P06/P08 official close-only has an independent date and needs no MIS anchor/prior close', () => {
    const rows = officialRows({ 2330: 111 })
    expect(rows['2330']).toMatchObject({
      price: 111,
      asOf: '2026-10-07',
      priceKind: 'close',
      source: 'shioaji-raw',
    })
    expect(attempt(rows).valuationComplete).toBe(true)
    const legacy = {}
    buildOfficialCloseQuotes({
      quotes: legacy,
      official: officialFixture(),
      requestedCodes: ['2330'],
      observedMarketDate: null,
    })
    expect(legacy).toEqual({})
  })
  it('P07 older full official package remains selectable; no legacy overwrite', () => {
    const rows = officialRows({ 2330: 101 }, '2026-10-06')
    const legacy = { 2330: { price: 110 } }
    buildOfficialCloseQuotes({
      quotes: legacy,
      official: officialFixture({ 2330: 101 }, '2026-10-06'),
      requestedCodes: ['2330'],
      observedMarketDate: '2026-10-07',
    })
    expect(legacy['2330'].price).toBe(110)
    expect(selectCompletePrices(record(rows), ['2330']).asOf).toBe('2026-10-06')
  })
  it('P09/P10 FinMind candidates keep actual date/source even with no MIS anchor, never mint close', async () => {
    const result = await fallback(['2330'], async (url) =>
      response(
        url.includes('/api/twse')
          ? { degraded: true, msgArray: [] }
          : {
              data: [
                { date: '2026-10-07', close: 110 },
                { date: '2026-10-06', close: 100 },
              ],
            }
      )
    )
    expect(result.quotes).toEqual({}) // fixed legacy anchor retained
    expect(result.priceRows['2330']).toEqual({
      code: '2330',
      price: 110,
      asOf: '2026-10-07',
      source: 'finmind-daily',
      priceKind: 'unverified',
      evidenceVersion: 'finmind:1',
    })
    expect(attempt(result.priceRows).valuationComplete).toBe(false)
    const partial = await fallback(['2330', '2317'], async (url) =>
      response(
        url.includes('/api/twse')
          ? { degraded: true, msgArray: [mis()] }
          : {
              data: [
                { date: '2026-10-07', close: 110 },
                { date: '2026-10-06', close: 100 },
              ],
            }
      )
    )
    expect(partial.priceRows['2317'].source).toBe('finmind-daily')
    expect(partial.priceRows['2317'].asOf).toBe('2026-10-07')
  })
  it('P12 transport failure is failed and does not add requests in shadow', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('synthetic transport')
    })
    const result = await fallback(['2330'], fetchImpl)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(attempt(result.priceRows, ['2330']).status).toBe('failed')
  })
  it('P13 a resolved official response with empty valid rows is not complete', async () => {
    vi.stubGlobal('fetch', async () =>
      response({ status: 'resolved', asOf: '2026-10-07', prices: { 2330: { close: -1 } } })
    )
    try {
      const result = await fetchOfficialClosePrices()
      expect(priceCoverage(buildOfficialPriceRows(result, ['2330']), ['2330'])).toMatchObject({
        requestComplete: false,
        valuationComplete: false,
        missingCodes: ['2330'],
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('P14 actual dated exchange rows are filtered, no frontend source added', async () => {
    const result = await fetchAllStockDailyPrices('2026-10-07', {
      fetchImpl: async () =>
        response([
          {
            Date: '1151007',
            Code: '2330',
            Name: 'synthetic',
            TradeVolume: '1000',
            TradeValue: '100000',
            OpeningPrice: '110',
            HighestPrice: '110',
            LowestPrice: '110',
            ClosingPrice: '110',
            Change: '0.0000',
            Transaction: '10',
          },
          {
            Date: '1151006',
            Code: '2317',
            Name: 'synthetic',
            TradeVolume: '1000',
            TradeValue: '100000',
            OpeningPrice: '100',
            HighestPrice: '100',
            LowestPrice: '100',
            ClosingPrice: '100',
            Change: '0.0000',
            Transaction: '10',
          },
        ]),
    })
    expect(result.map((row) => [row.code, row.date, row.closingPrice])).toEqual([
      ['2330', '2026-10-07', 110],
    ])
  })
  it('P15 partial/failed preserve whole LKG; current scope revalidates separately', () => {
    const previous = record(officialRows({ 2330: 101, 2317: 102 }, '2026-10-06'))
    const next = attempt(officialRows({ 2330: 111 }), ['2330', '2317'], 'two')
    const partial = reconcilePriceEnvelope(previous, next, { requestId: 'two', generation: 'two' })
    expect(partial.lastComplete).toEqual(previous.lastComplete)
    expect(partial.lastComplete.rows['2330'].price).toBe(101)
    const failed = reconcilePriceEnvelope(partial, attempt({}, ['2330'], 'three'), {
      requestId: 'three',
      generation: 'three',
    })
    expect(failed.lastComplete).toEqual(previous.lastComplete)
    expect(selectCompletePrices(failed, ['2330']).rows['2330'].price).toBe(111)
    expect(selectCompletePrices(failed, ['2330', '2317']).rows['2330'].price).toBe(101)
    expect(selectCompletePrices(failed, ['2330', '2454'])).toBe(null)
    expect(selectCompletePrices(failed, [])).toBe(null)
  })
  it('P16 official replacement carries its own day, not the replaced MIS day', () => {
    const rows = { ...extract([mis('2330', '20261006')]).priceRows, ...officialRows({ 2330: 111 }) }
    expect(rows['2330'].asOf).toBe('2026-10-07')
    expect(rows['2330'].price).toBe(111)
  })
  it('newer complete prices never regress to an older walk-back; same-day narrower request retains broader LKG', () => {
    const previous = record(officialRows({ 2330: 112, 2317: 151 }, '2026-10-08'))
    const older = attempt(officialRows({ 2330: 111 }, '2026-10-07'), ['2330'], 'two')
    const next = reconcilePriceEnvelope(previous, older, { requestId: 'two', generation: 'two' })
    expect(next.lastComplete.asOf).toBe('2026-10-08')
    expect(selectCompletePrices(next, ['2330']).asOf).toBe('2026-10-08')
    expect(selectCompletePrices(next, ['2330', '2317']).asOf).toBe('2026-10-08')
    const same = attempt(officialRows({ 2330: 113 }, '2026-10-08'), ['2330'], 'three')
    const narrowed = reconcilePriceEnvelope(next, same, { requestId: 'three', generation: 'three' })
    expect(narrowed.lastComplete.rows['2317'].price).toBe(151)
    expect(selectCompletePrices(narrowed, ['2330']).rows['2330'].price).toBe(113)
  })
  it('nonofficial source cannot reuse a verified official proof to mint close', () => {
    const row = officialRows({ 2330: 111 })['2330']
    expect(normalizePriceRow({ ...row, source: 'finmind-daily' }).priceKind).toBe('unverified')
  })
  it('rejects late identities and never joins generations', () => {
    const previous = record(officialRows({ 2330: 111 }))
    const late = attempt(officialRows({ 2317: 112 }), ['2330', '2317'], 'two')
    expect(reconcilePriceEnvelope(previous, late, { requestId: 'two', generation: 'three' })).toBe(
      previous
    )
    expect(reconcilePriceEnvelope(previous, late, { requestId: 'three', generation: 'two' })).toBe(
      previous
    )
    const accepted = reconcilePriceEnvelope(previous, late, { requestId: 'two', generation: 'two' })
    expect(accepted.latestAttempt.missingCodes).toEqual(['2330'])
    expect(accepted.latestAttempt.rows['2330']).toBeUndefined()
  })
  it('missing watchlist does not block current valuation scope or replace lastComplete', () => {
    const previous = record(officialRows({ 2330: 101, 2317: 102 }, '2026-10-06'))
    const latest = attempt(officialRows({ 2330: 111 }), ['2330', '2317', '2454'], 'two')
    const current = reconcilePriceEnvelope(previous, latest, {
      requestId: 'two',
      generation: 'two',
    })
    expect(current.latestAttempt.status).toBe('partial')
    expect(current.lastComplete).toEqual(previous.lastComplete)
    expect(selectCompletePrices(current, ['2330'])).toMatchObject({
      requestId: 'two',
      asOf: '2026-10-07',
      valuationComplete: true,
    })
    expect(selectCompletePrices(current, ['2330', '2317'])).toMatchObject({
      requestId: 'one',
      asOf: '2026-10-06',
      valuationComplete: true,
    })
    expect(selectCompletePrices(current, ['2330', '2454'])).toBe(null)
  })
  it('verified subset survives later failure without promoting a partial request or joining generations', () => {
    const partial = attempt(officialRows({ 2330: 111, 2317: 112 }), ['2330', '2317', '9999'], 'one')
    const initial = reconcilePriceEnvelope(null, partial, { requestId: 'one', generation: 'one' })
    expect(initial.latestAttempt.status).toBe('partial')
    expect(initial.lastComplete).toBe(null)
    expect(initial.lastVerifiedCandidate.requestedCodes).toEqual(['2317', '2330'])
    const failure = attempt({}, ['2330', '2317', '9999'], 'two')
    const failed = reconcilePriceEnvelope(initial, failure, { requestId: 'two', generation: 'two' })
    expect(failed.lastComplete).toBe(null)
    expect(failed.lastVerifiedCandidate).toEqual(initial.lastVerifiedCandidate)
    expect(selectCompletePrices(failed, ['2330', '2317'])).toMatchObject({
      requestId: 'one',
      generation: 'one',
      asOf: '2026-10-07',
      valuationComplete: true,
    })
    expect(selectCompletePrices(failed, ['2330', '9999'])).toBe(null)
    const other = attempt(officialRows({ 2454: 113 }), ['2330', '2454'], 'three')
    const disjoint = reconcilePriceEnvelope(failed, other, {
      requestId: 'three',
      generation: 'three',
    })
    expect(selectCompletePrices(disjoint, ['2330', '2454'])).toBe(null)
  })
  it('candidate keeps a same-day broader generation and never regresses to an older subset', () => {
    const wide = attempt(officialRows({ 2330: 111, 2317: 112 }), ['2330', '2317', '9999'], 'one')
    const first = reconcilePriceEnvelope(null, wide, { requestId: 'one', generation: 'one' })
    const narrow = attempt(officialRows({ 2330: 113 }), ['2330', '9999'], 'two')
    const second = reconcilePriceEnvelope(first, narrow, { requestId: 'two', generation: 'two' })
    expect(second.lastVerifiedCandidate).toEqual(first.lastVerifiedCandidate)
    expect(selectCompletePrices(second, ['2330']).rows['2330'].price).toBe(113)
    expect(selectCompletePrices(second, ['2330', '2317']).rows['2330'].price).toBe(111)
    const older = attempt(officialRows({ 2330: 109 }, '2026-10-06'), ['2330', '9999'], 'three')
    const third = reconcilePriceEnvelope(second, older, { requestId: 'three', generation: 'three' })
    expect(third.lastVerifiedCandidate.asOf).toBe('2026-10-07')
    expect(third.lastComplete).toBe(null)
  })
  it('mixed-day candidate captures only one latest certified day, never an aggregate date', () => {
    const rows = { ...officialRows({ 2330: 111 }), ...officialRows({ 2317: 112 }, '2026-10-06') }
    const mixed = attempt(rows, ['2330', '2317', '9999'])
    const result = reconcilePriceEnvelope(null, mixed, { requestId: 'one', generation: 'one' })
    expect(result.lastComplete).toBe(null)
    expect(result.lastVerifiedCandidate.asOf).toBe('2026-10-07')
    expect(result.lastVerifiedCandidate.requestedCodes).toEqual(['2330'])
    expect(selectCompletePrices(result, ['2330', '2317'])).toBe(null)
  })
  it.each(['eligibility', 'certification', 'schema', 'code', 'date', 'price'])(
    'QS unverified/mismatched %s cannot mint close',
    (field) => {
      const official = officialFixture()
      const evidence = official.evidence.rows['2330']
      if (field === 'eligibility') evidence.eligibility.status = 'unverified'
      if (field === 'certification') evidence.proof.certification.status = 'unverified'
      if (field === 'schema') official.evidence.schemaVersion = 99
      if (field === 'code') evidence.proof.observation.code = '2317'
      if (field === 'date') evidence.proof.observation.sessionDate = '2026-10-06'
      if (field === 'price') evidence.proof.observation.close = 999
      const rows = buildOfficialPriceRows(official, ['2330'])
      expect(rows['2330'].priceKind).toBe('unverified')
      expect(attempt(rows).valuationComplete).toBe(false)
    }
  )
  it.each(['partial', 'failed', 'success'])(
    'P19 opt-in retry is reachable after %s, legacy gate unchanged',
    (status) => {
      const now = new Date('2026-10-07T22:05:00+08:00')
      const meta = { marketDate: '2026-10-07', status }
      expect(canRunPostClosePriceSync(now, meta).allowed).toBe(false)
      expect(
        canRunPostClosePriceSync(now, meta, {
          enabled: true,
          attempts: 1,
          lastAttemptAt: '2026-10-07T22:01:00+08:00',
        })
      ).toMatchObject({ allowed: true, reason: 'evidence-retry' })
      expect(
        canRunPostClosePriceSync(now, meta, { enabled: true, completeAsOf: '2026-10-07' }).allowed
      ).toBe(false)
    }
  )
  it('bounded retry stops at budget/backoff/session gate and invalid policy', () => {
    const params = {
      enabled: true,
      targetDate: '2026-10-07',
      now: new Date('2026-10-07T22:01:30+08:00'),
      lastAttemptAt: '2026-10-07T22:01:00+08:00',
      attempts: 1,
    }
    expect(priceEvidenceRetryDecision(params)).toEqual({
      allowed: false,
      reason: 'backoff',
      delayMs: 30000,
    })
    expect(priceEvidenceRetryDecision({ ...params, attempts: 3 }).reason).toBe('budget-exhausted')
    expect(canRunPostClosePriceSync(params.now, null, { ...params, attempts: 3 })).toMatchObject({
      allowed: false,
      reason: 'evidence-budget-exhausted',
    })
    expect(priceEvidenceRetryDecision({ ...params, backoffMs: -1 }).reason).toBe('invalid-retry')
    expect(
      canRunPostClosePriceSync(new Date('2026-10-10T22:00:00+08:00'), null, { enabled: true })
        .reason
    ).toBe('market-closed')
    expect(
      canRunPostClosePriceSync(new Date('2026-10-07T12:00:00+08:00'), null, { enabled: true })
        .reason
    ).toBe('before-close')
  })
})

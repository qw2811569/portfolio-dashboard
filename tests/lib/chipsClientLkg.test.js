// @ts-check
// @vitest-environment node
// #1335 PR-C boundary matrix for the pure LKG projection (brief §4.3). Rows are literal fixtures;
// every expected value is a literal or the fixture row itself — never computed by the winner helper.
import { describe, expect, it } from 'vitest'
import { completeFixture } from '../fixtures/chips-complete-day.js'
import {
  encodeChipsLkgContainer,
  finalizeChipsProjection,
  parseChipsLkgContainer,
  projectChipsOverview,
  resolveChipsLkgEntry,
} from '../../src/lib/chipsClientLkg.js'

const DAY = '2026-09-18' // 2026-09-18(Fri)
const PRIOR = '2026-09-17' // 2026-09-17(Thu)
const ID = 'me:2026-09-18:chips-overview-v2:2330|2454'
const ok = { status: 'ok', isPartial: false, source: 'twse', freshness: 'live', errors: [] }
const gap = {
  ...ok,
  status: 'partial',
  isPartial: true,
  freshness: 'fallback',
  errors: [{ date: '2026-09-15', reason: 'http-5xx' }],
}
const finmindFallback = { ...ok, status: 'fallback', source: 'finmind', freshness: 'fallback' }

/** @param {string} code @param {string} [day] @param {Record<string, any>} [over] */
function domain(code, day = DAY, over = {}) {
  return {
    schemaVersion: 1,
    snapshotDay: day,
    code,
    requestedStartDate: '2026-09-09',
    requestedEndDate: day,
    aggregationVersion: 'chips-core-v2',
    includePriceSanity: true,
    priceStartDate: '2026-09-01',
    priceEndDate: day,
    priceAggregationVersion: 'chips-price-sanity-v1',
    ...over,
  }
}
/** Complete core row (C6 when big is finite). */
function row(code, over = {}) {
  const { day = DAY, dom = domain(code, day), ...rest } = /** @type {any} */ (over)
  const record = {
    code,
    ...(dom === null ? {} : { coreBuild: { domain: dom, attemptId: `a-${code}` } }),
    inst: 600,
    big: 1.5,
    margin: 2,
    verdict: '集中',
    tone: 'cta',
    reason: 'fixture',
    isFallback: false,
    status: 'ok',
    asOf: { inst: day, margin: day, big: '2026-09-18' },
    asOfWindow: { inst: [day], margin: [day, '2026-09-16'] },
    sources: { institutional: ok, margin: ok, tdcc: ok },
    ...rest,
  }
  const complete = completeFixture(record, day)
  return {
    ...complete,
    ...record,
    asOfWindow: rest.asOfWindow ?? complete.asOfWindow,
    coreBuild: dom === null ? undefined : { ...complete.coreBuild, ...record.coreBuild },
  }
}
const partial = (code, over = {}) =>
  row(code, {
    inst: 480,
    status: 'partial',
    verdict: '觀察',
    sources: { institutional: gap, margin: ok, tdcc: ok },
    ...over,
  })
const failed = (code) => ({
  code,
  inst: null,
  big: null,
  margin: null,
  verdict: '觀察',
  tone: 'iron',
  reason: '資料來源連線失敗，請稍後重試',
  isFallback: true,
  status: 'fetch_failed',
  asOf: { inst: null, margin: null, big: null },
})
/** Server-shaped response envelope (api/chips-overview.js 1293-1321). */
function response(holdings, over = {}) {
  const {
    status = 'live',
    day = DAY,
    date = DAY,
    version = 'v-incoming',
    meta = {},
    ...rest
  } = /** @type {any} */ (over)
  return {
    date,
    holdings,
    focusSeries: null,
    sectorFlow: null,
    provenance: {
      status,
      portfolioId: 'me',
      resolvedTradingDay: day,
      version,
      coverage: { requested: 2, resolved: 2, unavailable: 0 },
    },
    meta: {
      historyStatus: 'has-history',
      sections: {
        holdings: { status: 'resolved', historyStatus: 'has-history', resolvedDate: day },
        focus: { status: 'window-exhausted', historyStatus: 'zero-history' },
      },
      freshness: { status: 'fresh', action: 'serve', asOf: day },
      storage: { source: 'local', degraded: false, degradedReason: null },
      cacheHit: true,
      snapshotDate: day,
      cachedAt: `${day}T09:00:00.000Z`,
      generatedAt: '2026-09-19T02:00:00.000Z',
      bigAsOf: '2026-09-18',
      bigAsOfCoverage: { dated: 2, undated: 0, weeks: ['2026-09-18'] },
      ...meta,
    },
    ...rest,
  }
}
/** v4 container (current DC fixture response) → identity-checked entry. */
function lkgFrom(payload, { explicitDay = DAY, incomingDate = DAY, schemaVersion = 4 } = {}) {
  const container = parseChipsLkgContainer({
    raw: JSON.stringify({ schemaVersion, entries: { [ID]: { cachedAt: 'x', payload } } }),
  })
  return resolveChipsLkgEntry(container, { cacheIdentity: ID, explicitDay, incomingDate }).entry
}
const project = (incoming, lkg, explicitDay = DAY) =>
  projectChipsOverview(incoming, lkg, { requestedCodes: ['2330', '2454'], explicitDay })
const pick = (data, code) => data.holdings.find((r) => r.code === code)

describe('#1335 PR-C J3 per-code selection', () => {
  it('#1385 non-DC P6 is rejected before selection; both orders serve and store C6', () => {
    const c = row('2330')
    const p = partial('2330')
    const one = project(response([p, row('2454')]), lkgFrom(response([c, row('2454')])))
    expect(pick(one.data, '2330')).toEqual(c)
    expect(one.stored.payload.holdings).toEqual(one.data.holdings)
    expect(one.data.provenance.status).toBe('degraded')
    const two = project(response([c, row('2454')]), lkgFrom(response([p, row('2454')])))
    expect(pick(two.data, '2330')).toEqual(c)
    expect(two.stored.payload.holdings).toEqual(two.data.holdings)
  })

  it('#1 walkback slot: owning day comes from the incoming row domain, not payload.date', () => {
    const c = row('2330', { day: PRIOR })
    const p = partial('2330', { day: PRIOR })
    const incoming = response([p, row('2454')], { status: 'fallback', day: PRIOR })
    const lkg = lkgFrom(response([c, row('2454')], { status: 'fallback', day: PRIOR }))
    expect(pick(project(incoming, lkg).data, '2330')).toEqual(c)
  })

  it('usable means finite core (decision §1), not row.status', () => {
    // A legacy row whose status still says partial but has no core numbers is F: backfill it.
    const statusOnly = { code: '2330', status: 'partial', inst: null, margin: null, big: 1.5 }
    const legacy = row('2330')
    expect(pick(project(response([statusOnly]), lkgFrom(response([legacy]))).data, '2330')).toEqual(
      legacy
    )
    // An LKG row that only claims status ok without core numbers is not a last-good row.
    const claimsOk = { code: '2330', status: 'ok', verdict: '集中' }
    const f = failed('2330')
    expect(pick(project(response([f]), lkgFrom(response([claimsOk]))).data, '2330')).toEqual(f)
  })

  it('#3 finite 0 is usable data: never backfilled, and backfills as 0', () => {
    const zero = row('2330', { inst: 0, margin: 0 })
    const other = row('2330', { inst: 999, dom: null, sources: { institutional: 'ok' } })
    expect(pick(project(response([zero]), lkgFrom(response([other]))).data, '2330').inst).toBe(0)
    expect(
      pick(project(response([failed('2330')]), lkgFrom(response([zero]))).data, '2330')
    ).toEqual(zero)
  })

  it('#1385 non-DC FinMind fallback cannot fill from LKG', () => {
    const cFallback = row('2330', {
      sources: { institutional: finmindFallback, margin: ok, tdcc: ok },
    })
    const pOfficial = partial('2330')
    for (const [incoming, cached] of [
      [pOfficial, cFallback],
      [cFallback, pOfficial],
    ]) {
      const result = project(response([incoming]), lkgFrom(response([cached])))
      expect(pick(result.data, '2330')).toMatchObject({
        inst: null,
        margin: null,
        big: null,
        status: 'fetch_failed',
        verdict: '資料未齊',
      })
      expect(result.stored.payload.holdings).toEqual([])
      expect(result.data.provenance.status).toBe('degraded')
    }
  })

  it('#6 equal C/C on a legal domain without trustworthy observations keeps the LKG row', () => {
    const lkgRow = row('2330', { inst: 600, reason: 'lkg' })
    const incomingRow = row('2330', { inst: 650, reason: 'incoming' })
    const { data } = project(response([incomingRow]), lkgFrom(response([lkgRow])))
    expect(pick(data, '2330')).toEqual(lkgRow)
    expect(data.meta.clientLastGood).toBeUndefined() // attached by finalize, not projection
  })

  it('#1385 legacy HTTP and cache rows without coreBuild never certify measured data', () => {
    const legacy = (inst) =>
      row('2330', { inst, dom: null, sources: { institutional: 'ok', margin: 'ok' } })
    const { data } = project(response([legacy(999)]), lkgFrom(response([legacy(3100)])))
    expect(pick(data, '2330')).toMatchObject({ inst: null, margin: null, status: 'fetch_failed' })
  })

  it('#8 different legal domains (price-sanity only) and invalid domains never select LKG', () => {
    const cOtherDomain = row('2330', {
      dom: domain('2330', DAY, {
        includePriceSanity: false,
        priceStartDate: null,
        priceEndDate: null,
      }),
    })
    const p = partial('2330')
    expect(
      pick(project(response([p]), lkgFrom(response([cOtherDomain]))).data, '2330')
    ).toMatchObject({ inst: null, status: 'fetch_failed' })
    const invalid = row('2330', { dom: domain('2454') })
    const f = failed('2330')
    expect(pick(project(response([f]), lkgFrom(response([invalid]))).data, '2330')).toEqual(f)
    const future = row('2330', { day: '2026-09-21' })
    expect(pick(project(response([f]), lkgFrom(response([future]))).data, '2330')).toEqual(f)
    const oldVersion = row('2330', {
      dom: domain('2330', DAY, { aggregationVersion: 'chips-core-v0' }),
    })
    expect(pick(project(response([f]), lkgFrom(response([oldVersion]))).data, '2330')).toEqual(f)
  })

  it('#9 F, missing code and F+P are backfilled with the original row, never re-labelled', () => {
    const lkgRows = [row('2330'), row('2454', { big: null, status: 'partial', isFallback: true })]
    const lkg = lkgFrom(response(lkgRows))
    const { data, stored } = project(response([failed('2330')]), lkg)
    expect(data.holdings).toEqual([lkgRows[0], lkgRows[1]])
    expect(pick(data, '2330').isFallback).toBe(false)
    expect(stored.payload.holdings).toEqual(data.holdings)
    expect(stored.lineage.holdings).toEqual({ 2330: 'e0', 2454: 'e0' })
    // Incoming F rows of non-applicable lineage stay F; nothing invented for absent codes.
    const none = project(response([failed('2330')]), null)
    expect(none.data.holdings).toEqual([failed('2330')])
  })
})

describe('#1335 PR-C J4 response metadata', () => {
  it('c<: older backfill re-derives day/status/snapshot and takes descriptors from that envelope', () => {
    const older = response(
      [row('2454', { day: PRIOR, asOf: { inst: PRIOR, margin: PRIOR, big: '2026-09-11' } })],
      {
        status: 'fallback',
        day: PRIOR,
        version: 'v-prior',
        meta: {
          cachedAt: '2026-09-17T09:00:00.000Z',
          freshness: { status: 'fresh', action: 'serve', asOf: PRIOR },
          storage: { source: 'remote', degraded: false, degradedReason: null },
        },
      }
    )
    const incoming = response([row('2330'), failed('2454')], {
      meta: {
        cacheHit: false,
        snapshotDate: null,
        cachedAt: null,
        storage: { source: 'live', degraded: false },
      },
    })
    const { data } = project(incoming, lkgFrom(older))
    expect(data.provenance).toEqual({
      status: 'live',
      portfolioId: 'me',
      resolvedTradingDay: DAY,
      version: 'v-incoming|lkg:v-prior',
      coverage: { requested: 2, resolved: 2, unavailable: 0 },
    })
    expect(data.meta.snapshotDate).toBeNull()
    expect(data.meta.cachedAt).toBeNull()
    expect(data.meta.freshness).toEqual({ status: 'fresh', action: 'serve', asOf: DAY })
    expect(data.meta.storage).toEqual({ source: 'live', degraded: false })
    expect(data.meta.bigAsOf).toBeNull()
    expect(data.meta.bigAsOfCoverage).toEqual({
      dated: 2,
      undated: 0,
      weeks: ['2026-09-11', '2026-09-18'],
    })
    expect(data.meta.generatedAt).toBe('2026-09-19T02:00:00.000Z')
    expect(data.meta.cacheHit).toBe(false)
  })

  it('c=: same-day backfill keeps the live status and the incoming descriptors', () => {
    const lkg = lkgFrom(response([row('2330'), row('2454')], { version: 'v-earlier' }))
    const incoming = response([row('2330'), failed('2454')])
    const { data } = project(incoming, lkg)
    expect(data.provenance.status).toBe('live')
    expect(data.provenance.resolvedTradingDay).toBe(DAY)
    expect(data.meta.snapshotDate).toBe(DAY)
    expect(data.meta.freshness).toEqual(incoming.meta.freshness)
  })

  it('#1385 rejected same-day P6 backfills DC and re-derives row days without erasing descriptors', () => {
    const c = row('2330', { asOf: { inst: DAY, margin: DAY, big: '2026-09-11' } })
    const incoming = response([partial('2330'), row('2454')])
    const { data } = project(incoming, lkgFrom(response([c, row('2454')], { version: 'v-lkg' })))
    expect(data.provenance.status).toBe('degraded')
    expect(data.provenance.resolvedTradingDay).toBe(DAY)
    expect(data.provenance.version).toBe('v-incoming|lkg:v-lkg')
    const { bigAsOf, bigAsOfCoverage, ...rest } = data.meta
    const { bigAsOf: _b, bigAsOfCoverage: _c, ...incomingRest } = incoming.meta
    expect(rest).toEqual({
      ...incomingRest,
      sections: {
        ...incomingRest.sections,
        holdings: {
          ...incomingRest.sections.holdings,
          dayCompleteness: { rowDays: { 2330: DAY, 2454: DAY } },
        },
      },
    })
    expect(bigAsOf).toBeNull()
    expect(bigAsOfCoverage).toEqual({ dated: 2, undated: 0, weeks: ['2026-09-11', '2026-09-18'] })
  })

  it('degraded lineage: never a slot swap; a backfill carries its degraded evidence into either response', () => {
    const badStorage = { source: 'local', degraded: true, degradedReason: 'remote-unavailable' }
    const lkg = lkgFrom(
      response([row('2330'), row('2454')], { status: 'degraded', meta: { storage: badStorage } })
    )
    // Codex R1-F3: a healthy F must not erase the usable row; it is served as degraded instead.
    const healthy = project(response([row('2330'), failed('2454')]), lkg)
    expect(pick(healthy.data, '2454').inst).toBe(600)
    expect(pick(healthy.stored.payload, '2454').inst).toBe(600)
    expect(healthy.data.provenance.status).toBe('degraded')
    expect(healthy.data.meta.storage).toEqual(badStorage)
    expect(pick(project(response([partial('2330'), row('2454')]), lkg).data, '2330').inst).toBe(600)
    const stale = lkgFrom(
      response([row('2330'), row('2454')], { meta: { freshness: { status: 'stale', asOf: DAY } } })
    )
    expect(pick(project(response([partial('2330'), row('2454')]), stale).data, '2330').status).toBe(
      'ok'
    )

    const degradedIncoming = response([row('2330'), failed('2454')], {
      status: 'degraded',
      meta: { sections: { holdings: { status: 'read-error', historyStatus: 'unknown' } } },
    })
    const { data } = project(degradedIncoming, lkg)
    expect(pick(data, '2454').inst).toBe(600)
    expect(data.provenance.status).toBe('degraded')
    expect(data.meta.storage).toEqual(badStorage)
    expect(data.meta.sections.holdings).toEqual({
      status: 'read-error',
      historyStatus: 'unknown',
      dayCompleteness: { rowDays: { 2330: DAY, 2454: DAY } },
    })
  })

  it('#16 nothing borrowed or rejected: the return is the incoming object itself', () => {
    const incoming = response([row('2330'), row('2454')])
    const { data, usedSections } = project(
      incoming,
      lkgFrom(response([partial('2330'), row('2454')]))
    )
    expect(data).toBe(incoming)
    expect(usedSections).toEqual([])
    expect(
      finalizeChipsProjection(project(incoming, null), { read: 'no-history', persisted: 'saved' })
    ).toBe(incoming)
  })

  it('#14 a borrowed row with different sector fields drops the held overlay like the server', () => {
    const sectorFlow = {
      resolvedTradingDay: DAY,
      rows: [
        { sectorCode: '24', sector: '半導體業', amt: 12, held: true },
        { sectorCode: '17', sector: '金融保險業', amt: -3, held: false },
      ],
      heldHero: { inflow: 1, total: 1 },
      provenance: {
        tier: 'tier1',
        status: 'live',
        resolvedTradingDay: DAY,
        portfolioOverlay: { status: 'ok' },
      },
    }
    const lkg = lkgFrom(response([row('2330', { sectorCode: '17' }), row('2454')]))
    const incoming = response([{ ...failed('2330'), sectorCode: '24' }, row('2454')], {
      sectorFlow,
    })
    const { data } = project(incoming, lkg)
    expect(data.sectorFlow.heldHero).toBeUndefined()
    expect(data.sectorFlow.rows.every((r) => !('held' in r))).toBe(true)
    expect(data.sectorFlow.provenance.portfolioOverlay).toEqual({
      status: 'unavailable',
      unresolvedCodes: ['2330'],
      mappingSource: null,
      errors: [{ reason: 'client-holdings-changed' }],
    })
    expect(data.meta.sections.sectorFlow).toEqual(data.sectorFlow.provenance)
    // Same sector fields: the server's overlay stays untouched.
    const plain = lkgFrom(response([row('2330'), row('2454')]))
    const same = project(response([failed('2330'), row('2454')], { sectorFlow }), plain)
    expect(same.data.sectorFlow).toEqual(sectorFlow)
  })
})

describe('#1335 PR-C J2 / J5 identity and storage codec', () => {
  it('#11 container states are distinct and unusable states never yield an entry', () => {
    expect(parseChipsLkgContainer({ readError: true }).status).toBe('read-error')
    expect(parseChipsLkgContainer({ raw: null }).status).toBe('no-history')
    expect(parseChipsLkgContainer({ raw: undefined }).status).toBe('no-history')
    expect(parseChipsLkgContainer({ raw: '{bad' }).status).toBe('corrupt')
    for (const schemaVersion of [1, 2, 3, 5, '4', undefined])
      expect(
        parseChipsLkgContainer({ raw: JSON.stringify({ schemaVersion, entries: {} }) }).status
      ).toBe('schema-unsupported')
    const resolve = (entries, explicitDay = DAY, incomingDate = DAY) =>
      resolveChipsLkgEntry(
        parseChipsLkgContainer({ raw: JSON.stringify({ schemaVersion: 4, entries }) }),
        { cacheIdentity: ID, explicitDay, incomingDate }
      )
    expect(resolve({}).status).toBe('no-history')
    expect(resolve({ [ID]: { cachedAt: 'x' } }).status).toBe('entry-unsupported')
    expect(resolve({ [ID]: { format: 99, payload: response([]) } }).status).toBe(
      'entry-unsupported'
    )
    expect(resolve({ [ID]: { format: 3, payload: response([]) } }).status).toBe('entry-unsupported')
  })

  it('#10 server-today needs the same valid request day on both sides', () => {
    const container = parseChipsLkgContainer({
      raw: JSON.stringify({
        schemaVersion: 4,
        entries: { [ID]: { payload: response([row('2330')], { date: PRIOR }) } },
      }),
    })
    const look = (incomingDate) =>
      resolveChipsLkgEntry(container, { cacheIdentity: ID, explicitDay: null, incomingDate }).status
    expect(look(DAY)).toBe('request-day-mismatch')
    expect(look(undefined)).toBe('request-day-mismatch')
    expect(look(PRIOR)).toBe('ok')
    const undated = parseChipsLkgContainer({
      raw: JSON.stringify({
        schemaVersion: 4,
        entries: { [ID]: { payload: { holdings: [row('2330')] } } },
      }),
    })
    expect(
      resolveChipsLkgEntry(undated, { cacheIdentity: ID, explicitDay: null, incomingDate: DAY })
        .status
    ).toBe('request-day-mismatch')
    // Explicit request day is pinned by the key; the response date is not compared.
    expect(
      resolveChipsLkgEntry(container, {
        cacheIdentity: ID,
        explicitDay: DAY,
        incomingDate: '2026-09-21',
      }).status
    ).toBe('ok')
  })

  it('#11/#15 v4 round trip keeps lineage, rejects rows without it, and is byte-stable', () => {
    const older = response([row('2454', { day: PRIOR })], {
      status: 'fallback',
      day: PRIOR,
      version: 'v-prior',
    })
    const incoming = response([row('2330'), failed('2454')])
    const first = project(incoming, lkgFrom(older))
    const v2 = parseChipsLkgContainer({
      raw: JSON.stringify({ schemaVersion: 4, entries: { other: { payload: { date: DAY } } } }),
    })
    const bytes = encodeChipsLkgContainer(v2, ID, first.stored, '2026-09-19T02:00:00.000Z')
    const container = parseChipsLkgContainer({ raw: bytes })
    expect(container.schemaVersion).toBe(4)
    expect(JSON.stringify(container.entries.other)).toBe(JSON.stringify({ payload: { date: DAY } }))
    const entry = resolveChipsLkgEntry(container, {
      cacheIdentity: ID,
      explicitDay: DAY,
      incomingDate: DAY,
    }).entry
    const second = project(incoming, entry)
    expect(second.data).toEqual(first.data)
    expect(JSON.stringify(second.stored)).toBe(JSON.stringify(first.stored))
    expect(second.data.provenance.resolvedTradingDay).toBe(DAY)
    // Tampered lineage: the row cannot pair with another envelope.
    const tampered = JSON.parse(bytes)
    delete tampered.entries[ID].lineage.holdings['2454']
    const broken = resolveChipsLkgEntry(parseChipsLkgContainer({ raw: JSON.stringify(tampered) }), {
      cacheIdentity: ID,
      explicitDay: DAY,
      incomingDate: DAY,
    }).entry
    expect(pick(project(incoming, broken).data, '2454').inst).toBeNull()
  })

  it('#12/#11 outer diagnostic only when borrowed or storage misbehaved', () => {
    const quiet = project(response([row('2330'), row('2454')]), null)
    expect(finalizeChipsProjection(quiet, { read: 'ok', persisted: 'saved' })).toBe(quiet.data)
    expect(
      finalizeChipsProjection(quiet, { read: 'read-error', persisted: 'skipped-read-error' }).meta
        .clientLastGood
    ).toEqual({
      used: false,
      sections: [],
      codes: {},
      read: 'read-error',
      persisted: 'skipped-read-error',
    })
    const borrowed = project(
      response([row('2330'), failed('2454')]),
      lkgFrom(response([row('2330'), row('2454')]))
    )
    expect(
      finalizeChipsProjection(borrowed, { read: 'ok', persisted: 'failed' }).meta.clientLastGood
    ).toEqual({
      used: true,
      sections: ['holdings'],
      codes: { 2454: 'fill' },
      read: 'ok',
      persisted: 'failed',
    })
    expect(borrowed.stored.payload.meta).toEqual(response([]).meta)
    expect(borrowed.stored.payload.provenance.version).toBe('v-incoming')
  })
})

// Codex R1 (`.tmp/p1-1335/codex-review-prc-r1.md` §必修 findings) counterexamples, each with the
// controls that keep the fix from over-rejecting. Expected values are literals or fixture rows.
describe('#1335 PR-C FIX1 Codex R1 counterexamples', () => {
  const staleFreshness = { status: 'stale', action: 'serve', asOf: DAY, reason: 'business-stale' }
  const badStorage = { source: 'local', degraded: true, degradedReason: 'remote-unavailable' }
  const noEvidence = {
    sections: undefined,
    storage: undefined,
    freshness: undefined,
    historyStatus: undefined,
  }

  it('F1 an F row on the same day with a different legal domain never revives the LKG row', () => {
    const incoming = response([
      row('2330', { inst: null, dom: domain('2330', DAY, { priceStartDate: '2026-08-31' }) }),
      row('2454'),
    ])
    const result = project(incoming, lkgFrom(response([row('2330'), row('2454')])))
    expect(pick(result.data, '2330').inst).toBeNull()
    expect(pick(result.stored.payload, '2330')).toBeUndefined()
    expect(result.usedSections).toEqual([])
  })

  it('F1 an older walkback LKG day is compared on the day-independent build contract only', () => {
    const olderRow = row('2330', { day: PRIOR })
    const older = lkgFrom(response([olderRow, row('2454')], { day: PRIOR }))
    const walk = project(response([row('2330', { inst: null }), row('2454')]), older)
    expect(pick(walk.data, '2330')).toEqual(olderRow)
    expect(walk.data.provenance.resolvedTradingDay).toBe(DAY)

    const noPriceSanity = domain('2330', PRIOR, {
      includePriceSanity: false,
      priceStartDate: null,
      priceEndDate: null,
    })
    const otherContract = lkgFrom(
      response([row('2330', { day: PRIOR, dom: noPriceSanity }), row('2454')], { day: PRIOR })
    )
    const rejected = project(response([row('2330', { inst: null }), row('2454')]), otherContract)
    expect(pick(rejected.data, '2330').inst).toBeNull()
    expect(pick(rejected.stored.payload, '2330')).toBeUndefined()
  })

  it('F1 controls: same domain, no incoming domain and untrusted incoming domain keep request admission', () => {
    const lkg = lkgFrom(response([row('2330'), row('2454')]))
    expect(
      pick(project(response([row('2330', { inst: null }), row('2454')]), lkg).data, '2330').inst
    ).toBe(600)
    expect(pick(project(response([failed('2330'), row('2454')]), lkg).data, '2330').inst).toBe(600)
    const garbage = row('2330', { inst: null, dom: { ...domain('2330'), requestedEndDate: 'x' } })
    expect(pick(project(response([garbage, row('2454')]), lkg).data, '2330').inst).toBe(600)
  })

  it('#1385 non-DC incoming cannot displace DC even when cached read evidence is unknown', () => {
    for (const missing of [
      { sections: undefined },
      { storage: undefined },
      { freshness: undefined },
      { freshness: { status: 'missing', action: 'reject', asOf: null } },
      noEvidence,
    ]) {
      const lkg = lkgFrom(response([row('2330'), row('2454')], { meta: missing }))
      const result = project(response([partial('2330'), row('2454')]), lkg)
      expect(pick(result.data, '2330').inst).toBe(600)
      expect(pick(result.stored.payload, '2330').inst).toBe(600)
      expect(result.data.provenance.status).toBe('degraded')
      expect(result.usedSections).toEqual(['holdings'])
    }
  })

  it('F2 a backfilled row whose read lacks evidence is degraded and never inherits the new certificate', () => {
    const lkg = lkgFrom(response([row('2330'), row('2454')], { meta: noEvidence }))
    const result = project(response([row('2330'), failed('2454')]), lkg)
    expect(pick(result.data, '2454').inst).toBe(600)
    expect(pick(result.stored.payload, '2454').inst).toBe(600)
    expect(result.data.provenance.status).toBe('degraded')
    expect(result.data.meta.storage).toBeUndefined()
    expect(result.data.meta.freshness).toBeUndefined()
    expect(result.data.meta.historyStatus).toBeUndefined()
    expect(result.data.meta.sections.holdings).toEqual({
      dayCompleteness: { rowDays: { 2330: DAY, 2454: DAY } },
    })
    expect(result.data.meta.sections.focus).toEqual({
      status: 'window-exhausted',
      historyStatus: 'zero-history',
    })
  })

  it('F3 a healthy F never erases a usable C from a stale read; C is served and stored as stale', () => {
    const lkg = lkgFrom(
      response([row('2330'), row('2454')], { meta: { freshness: staleFreshness } })
    )
    const result = project(response([failed('2330'), row('2454')]), lkg)
    expect(pick(result.data, '2330').inst).toBe(600)
    expect(pick(result.stored.payload, '2330').inst).toBe(600)
    expect(result.persistable).toBe(true)
    expect(result.data.meta.freshness).toEqual(staleFreshness)
    expect(result.data.provenance.status).toBe('fallback')
    expect(result.data.provenance.resolvedTradingDay).toBe(DAY)
  })

  it('F3 a healthy F with a storage-degraded C: served and stored, response degraded with that storage', () => {
    const lkg = lkgFrom(
      response([row('2330'), row('2454')], { status: 'degraded', meta: { storage: badStorage } })
    )
    const result = project(response([row('2330'), failed('2454')]), lkg)
    expect(pick(result.data, '2454').inst).toBe(600)
    expect(pick(result.stored.payload, '2454').inst).toBe(600)
    expect(result.data.provenance.status).toBe('degraded')
    expect(result.data.meta.storage).toEqual(badStorage)
  })

  it('F4 the 大戶 date comes only from rows with a finite big (LOCK 契約 6; decision §5)', () => {
    // A null big is the builder's TDCC-only C5 shape (status partial, core complete).
    const big = (code, value, asOfBig) =>
      row(code, {
        big: value,
        status: Number.isFinite(value) ? 'ok' : 'partial',
        asOf: { inst: DAY, margin: DAY, big: asOfBig },
      })
    const meta = (lkgRows, incomingRows) =>
      project(response(incomingRows), lkgFrom(response(lkgRows))).data.meta
    const slot = [partial('2330'), row('2454')]
    // Codex case: the null-big row's stale asOf.big must not date 本期 nor split the week.
    const codex = meta([big('2330', null, '2026-09-11'), row('2454')], slot)
    expect(codex.bigAsOf).toBe('2026-09-18')
    expect(codex.bigAsOfCoverage).toEqual({ dated: 1, undated: 0, weeks: ['2026-09-18'] })
    // No finite big anywhere: no 本期 whatever asOf.big claims.
    const none = meta(
      [big('2330', null, '2026-09-11'), big('2454', null, '2026-09-11')],
      [partial('2330'), failed('2454')]
    )
    expect(none.bigAsOf).toBeNull()
    expect(none.bigAsOfCoverage).toEqual({ dated: 0, undated: 0, weeks: [] })
    // Finite 0 is 大戶 data: it dates its week (here: mixed weeks → no single 本期).
    const zero = meta([big('2330', 0, '2026-09-11'), row('2454')], slot)
    expect(zero.bigAsOf).toBeNull()
    expect(zero.bigAsOfCoverage).toEqual({
      dated: 2,
      undated: 0,
      weeks: ['2026-09-11', '2026-09-18'],
    })
    // Finite big without a date stays undated (unknown), never fabricated.
    const undated = meta([big('2330', 1.5, null), row('2454')], slot)
    expect(undated.bigAsOf).toBe('2026-09-18')
    expect(undated.bigAsOfCoverage).toEqual({ dated: 1, undated: 1, weeks: ['2026-09-18'] })
  })

  it('F5 only requested codes, one whole row each: out-of-scope and duplicate rows never project', () => {
    const first = row('2330')
    const result = project(response([first, row('2454'), row('9999'), partial('2330')]), null)
    expect(result.data.holdings.map((r) => r.code)).toEqual(['2330', '2454'])
    expect(result.stored.payload.holdings.map((r) => r.code)).toEqual(['2330', '2454'])
    expect(pick(result.data, '2330')).toEqual(first)
    expect(result.data.provenance.coverage).toEqual({ requested: 2, resolved: 2, unavailable: 0 })
    expect(result.data.meta.bigAsOfCoverage).toEqual({
      dated: 2,
      undated: 0,
      weeks: ['2026-09-18'],
    })
    expect(
      finalizeChipsProjection(result, { read: 'no-history', persisted: 'saved' }).meta
        .clientLastGood
    ).toEqual({
      used: false,
      sections: [],
      codes: {},
      dropped: [
        { code: '9999', reason: 'not-requested' },
        { code: '2330', reason: 'duplicate' },
      ],
      read: 'no-history',
      persisted: 'saved',
    })
  })

  it('F5 a dropped duplicate with other sector fields makes the held overlay unavailable', () => {
    const sectorFlow = {
      resolvedTradingDay: DAY,
      rows: [{ sectorCode: '24', sector: '半導體業', amt: 12, held: true }],
      heldHero: { inflow: 1, total: 1 },
      provenance: {
        tier: 'tier1',
        status: 'live',
        resolvedTradingDay: DAY,
        portfolioOverlay: { status: 'ok' },
      },
    }
    const incoming = response(
      [row('2330', { sectorCode: '24' }), row('2454'), row('2330', { sectorCode: '17' })],
      { sectorFlow }
    )
    const { data } = project(incoming, null)
    expect(data.sectorFlow.heldHero).toBeUndefined()
    expect(data.sectorFlow.provenance.portfolioOverlay).toEqual({
      status: 'unavailable',
      unresolvedCodes: ['2330'],
      mappingSource: null,
      errors: [{ reason: 'client-holdings-changed' }],
    })
    // Dropping only a non-requested row leaves the server overlay untouched (it maps requested codes).
    const stray = project(response([row('2330'), row('2454'), row('9999')], { sectorFlow }), null)
    expect(stray.data.sectorFlow).toEqual(sectorFlow)
  })
})

describe('#1109 PR-C admission at both row fill paths', () => {
  for (const absent of [false, true]) {
    for (const kind of ['legacy', 'v1', 'v9', 'future', 'code', 'price']) {
      it(`${kind} 600 rejected when response row absent=${absent}`, () => {
        const overrides = {
          v1: { aggregationVersion: 'chips-core-v1' },
          v9: { aggregationVersion: 'chips-core-v9' },
          future: {
            snapshotDay: '2026-09-21',
            requestedEndDate: '2026-09-21',
            priceEndDate: '2026-09-21',
          },
          code: { code: '2454' },
          price: { priceAggregationVersion: 'chips-price-sanity-v9' },
        }
        const old = row('2330', {
          dom: kind === 'legacy' ? null : domain('2330', DAY, overrides[kind]),
        })
        const result = project(response(absent ? [] : [failed('2330')]), lkgFrom(response([old])))
        expect(result.data.holdings.some((r) => r.inst === 600)).toBe(false)
        expect(result.stored.payload.holdings.some((r) => r.inst === 600)).toBe(false)
        expect(result.persistable).toBe(false)
      })
    }
    for (const date of [undefined, 'bad', '2026-09-16']) {
      it(`response.date=${date} is the upper bound even with explicit query day, absent=${absent}`, () => {
        const old = row('2330', { day: PRIOR })
        const incoming = response(absent ? [] : [failed('2330')])
        incoming.date = date
        const result = project(incoming, lkgFrom(response([old])))
        expect(result.data.holdings.some((r) => r.inst === 600)).toBe(false)
        expect(result.persistable).toBe(false)
      })
    }
  }
  for (const cards of [[], [{ code: '2330' }]]) {
    it(`focus admission preserves certified empty / real cards (${cards.length}) through codec reload`, () => {
      const focus = {
        cards,
        scope: { codeCount: 1 },
        provenance: {
          coverage: {
            reason: 'no_qualified_candidates',
            mode: 'full',
            scanned: 1,
            usable: 1,
            judged: 1,
            of: 1,
            seriesErrors: 0,
          },
        },
      }
      const first = project(
        response([], { status: 'degraded' }),
        lkgFrom(response([], { focusSeries: focus }))
      )
      expect(first.data.focusSeries.cards).toEqual(cards)
      expect(first.stored.payload.focusSeries).toEqual(focus)
      expect(first.persistable).toBe(true)
      const raw = encodeChipsLkgContainer(
        parseChipsLkgContainer({ raw: null }),
        ID,
        first.stored,
        'fixed'
      )
      const { entry } = resolveChipsLkgEntry(parseChipsLkgContainer({ raw }), {
        cacheIdentity: ID,
        explicitDay: DAY,
        incomingDate: DAY,
      })
      const second = project(response([], { status: 'degraded' }), entry)
      expect(second.data.focusSeries.cards).toEqual(cards)
    })
  }
  it('uncertified focus never returns or persists success-empty, including reload', () => {
    const focus = { cards: [], scope: { codeCount: 1 }, provenance: { coverage: { judged: 0 } } }
    for (const incomingFocus of [null, focus]) {
      const result = project(
        response([], { status: 'degraded', focusSeries: incomingFocus }),
        lkgFrom(response([], { focusSeries: focus }))
      )
      expect(result.data.focusSeries).toBeNull()
      expect(result.stored.payload.focusSeries).toBeNull()
      expect(result.persistable).toBe(false)
    }
    const current = response([row('2330')], { focusSeries: focus })
    const first = project(current, null)
    expect(first.persistable).toBe(true)
    const second = project(response([], { status: 'degraded' }), lkgFrom(first.stored.payload))
    expect(second.data.focusSeries).toBeNull()
    expect(second.stored.payload.focusSeries).toBeNull()
  })
})

it('#1385 invalid request bound rejects measured holdings and preserves certified empty focus', () => {
  const focus = {
    cards: [],
    scope: { codeCount: 1 },
    provenance: {
      coverage: {
        reason: 'no_qualified_candidates',
        mode: 'full',
        scanned: 1,
        usable: 1,
        judged: 1,
        of: 1,
        seriesErrors: 0,
      },
    },
  }
  const incoming = response([row('2330')], { focusSeries: focus })
  incoming.date = '2026-06-31'
  const result = project(incoming, lkgFrom(response([row('2330', { inst: 999 })])))
  expect(result.data.holdings[0]).toMatchObject({
    inst: null,
    margin: null,
    status: 'fetch_failed',
  })
  expect(result.stored.payload.holdings).toEqual([])
  expect(result.data.focusSeries).toBe(focus)
  expect(result.data.provenance.status).toBe('degraded')
  expect(result.usedSections).toEqual([])
})

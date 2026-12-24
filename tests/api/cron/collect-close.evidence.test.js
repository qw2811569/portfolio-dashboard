// @ts-check
/**
 * PR-HPI-1 — the collector seals holdings evidence before it prices, builds the close
 * universe from evidence(t) ∪ evidence(t−1) ∪ tracked-stocks, gates the payload against
 * the canonical WRITE schema before the production write (reason `collector_bug`, nothing
 * written) and writes the snapshot create-only
 * (docs/decisions/2026-09-09-holdings-price-index.md §2.1 / §2.2 / §6 / §8).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  EVIDENCE_MISSING_OUTCOMES,
  EVIDENCE_SEAL_ERROR,
  buildClosePricePayload,
  buildEvidenceUniverse,
  buildUniverseCoverage,
  collectClosePrices,
  handleCollectClose,
  loadPriorHoldingsEvidence,
  previousTradingDayKey,
  rowMarketDate,
  sealHoldingsEvidenceForRun,
  taipeiDateKey,
  reconcileEvidenceWithStore,
} from '../../../api/cron/collect-close.js'
import { COLLECTOR_BUG } from '../../../api/_lib/close-price-store.js'
import { hashRecord } from '../../../api/_lib/jcs.js'

const NOW = new Date('2026-09-09T14:05:00.000Z') // 22:05 Asia/Taipei, Wed → economic date 2026-09-09
const T = '2026-09-09'
const T_MINUS_1 = '2026-09-08'

function pricePayload(codes, date = T) {
  return {
    date,
    asOf: `${date}T13:30:00+08:00`,
    prices: Object.fromEntries(
      codes.map((code) => [code, { close: 100, ts: `${date}T13:30:00+08:00`, exchange: 'TSE' }])
    ),
    errors: [],
  }
}

const tracked = {
  source: 'unit-test',
  activePortfolioIds: ['me', 'p2'],
  // v13 (Codex R14): a records source proves every strict pid's acquisition
  acquisition: { me: { state: 'live' }, p2: { state: 'confirmed-empty' } },
  records: [
    {
      portfolioId: 'me',
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '702157', name: '權證', type: '權證' },
      ],
    },
  ],
}
// the fixture dressed for a strict registry of exactly `ids`: the receipt's key set must
// equal the registry (Codex R16 on #1125), so a receipt naming p2 cannot prove a run for ['me']
const trackedFor = (ids) => ({
  ...tracked,
  activePortfolioIds: ids,
  acquisition: Object.fromEntries(ids.map((id) => [id, tracked.acquisition[id]])),
})

/** An in-memory evidence store faithful to the seal outcomes (first-sealed canonical). */
function fakeEvidenceStore(seed = {}) {
  const objects = new Map(Object.entries(seed))
  const seals = []
  return {
    objects,
    seals,
    sealEvidenceImpl: vi.fn(async (payload) => {
      const key = `${payload.portfolioId}/${payload.economicDate}`
      seals.push({ key, payload })
      const attempted = hashRecord(payload)
      const existing = objects.get(key)
      if (!existing) {
        objects.set(key, payload)
        return {
          outcome: 'sealed',
          sourceKey: key,
          sourceRecordHash: attempted,
          existingSourceRecordHash: null,
          attemptedSourceRecordHash: attempted,
          rows: payload.rows,
        }
      }
      const existingHash = hashRecord(existing)
      const same = JSON.stringify(existing.rows) === JSON.stringify(payload.rows)
      return {
        outcome: same ? 'sealed_noop' : 'sealed_conflict',
        sourceKey: key,
        sourceRecordHash: existingHash,
        existingSourceRecordHash: existingHash,
        attemptedSourceRecordHash: attempted,
        rows: existing.rows,
      }
    }),
    readEvidenceImpl: vi.fn(async (portfolioId, date) => {
      const found = objects.get(`${portfolioId}/${date}`)
      return found
        ? {
            sourceKey: `${portfolioId}/${date}`,
            sourceRecordHash: hashRecord(found),
            payload: found,
            versionToken: '1',
          }
        : null
    }),
  }
}

function evidence(portfolioId, economicDate, rows) {
  return {
    schemaVersion: 1,
    portfolioId,
    economicDate,
    sealedAt: '2026-09-08T14:00:00.000Z',
    runId: 'seed',
    sourceKind: portfolioId === 'me' ? 'brain' : 'portfolio-blob',
    sourceSha256: 'a'.repeat(64),
    rows,
  }
}

function baseOptions(store, holdingsByPortfolio, extra = {}) {
  return {
    trackedResult: tracked,
    runCollector: vi.fn(async (codes) => pricePayload(codes)),
    writeSnapshotCreateOnly: vi.fn(async (date, payload) => ({
      outcome: 'sealed',
      sourceRecordHash: hashRecord(payload),
      existingSourceRecordHash: null,
      attemptedSourceRecordHash: hashRecord(payload),
    })),
    pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
    now: NOW,
    origin: 'http://127.0.0.1:3000',
    loadActivePortfolioIdsImpl: vi.fn(async () => ['me', 'p2']),
    loadPortfolioHoldingsImpl: vi.fn(async (pid) => {
      const lots = holdingsByPortfolio[pid]
      if (lots instanceof Error) throw lots
      return lots
    }),
    sealEvidenceImpl: store.sealEvidenceImpl,
    readEvidenceImpl: store.readEvidenceImpl,
    logger: { info() {}, warn() {}, error() {} },
    ...extra,
  }
}

/** the run's strict registry AND the injected tracked source's own view (v13: they must agree) */
function setRegistry(options, ids) {
  options.loadActivePortfolioIdsImpl = vi.fn(async () => ids)
  if (options.trackedResult && Array.isArray(options.trackedResult.records)) {
    const withRecord = new Set(options.trackedResult.records.map((r) => r.portfolioId))
    options.trackedResult = {
      ...options.trackedResult,
      activePortfolioIds: ids,
      acquisition: Object.fromEntries(
        ids.map((id) => [id, { state: withRecord.has(id) ? 'live' : 'confirmed-empty' }])
      ),
    }
  }
}

describe('calendar helpers', () => {
  it('taipeiDateKey and previousTradingDayKey follow the Taipei registration calendar', () => {
    expect(taipeiDateKey(new Date('2026-09-09T15:59:00.000Z'))).toBe('2026-09-09')
    expect(taipeiDateKey(new Date('2026-09-09T16:00:00.000Z'))).toBe('2026-09-10')
    expect(previousTradingDayKey('2026-09-09')).toBe('2026-09-08')
    expect(previousTradingDayKey('2026-09-07')).toBe('2026-09-04') // Monday → Friday
    expect(previousTradingDayKey('not-a-date')).toBe('')
  })
})

describe('sealHoldingsEvidenceForRun · four outcomes and the raw-lot grammar', () => {
  it('seals canonical rows per portfolio; loader throw → holdings_unavailable; bad lot → holdings_evidence_invalid; store-not-remote → its reason', async () => {
    const store = fakeEvidenceStore()
    const notRemote = Object.assign(new Error('nope'), { code: 'evidence_store_not_remote' })
    const results = await sealHoldingsEvidenceForRun({
      portfolioIds: ['me', 'p2', 'p3', 'p4'],
      economicDate: T,
      origin: 'http://127.0.0.1:3000',
      runId: 'run-1',
      sealedAt: '2026-09-09T14:05:00.000Z',
      loadPortfolioHoldingsImpl: async (pid) => {
        if (pid === 'me')
          return [
            { code: '2330', qty: 1000 },
            { code: '0050', qty: '2000.0' },
            { code: '2330', qty: '500' },
          ]
        if (pid === 'p2') throw new Error('brain degraded')
        if (pid === 'p3') return [{ code: '2330', qty: 1.5 }]
        return [{ code: '2330', qty: 1 }]
      },
      sealImpl: async (payload) => {
        if (payload.portfolioId === 'p4') throw notRemote
        return store.sealEvidenceImpl(payload)
      },
      logger: { warn() {}, error() {} },
    })
    expect(results.map((r) => [r.portfolioId, r.outcome])).toEqual([
      ['me', 'sealed'],
      ['p2', 'holdings_unavailable'],
      ['p3', 'holdings_evidence_invalid'],
      ['p4', 'evidence_store_not_remote'],
    ])
    expect(results[0].rows).toEqual([
      { code: '0050', qty: '2000' },
      { code: '2330', qty: '1500' },
    ])
    expect(store.seals[0].payload).toMatchObject({
      sourceKind: 'brain',
      runId: 'run-1',
      economicDate: T,
    })
    expect(results[2].detail).toMatch(/number lane/u)
  })

  it.each([
    [
      'MAX_SAFE_INTEGER as a number is accepted',
      [{ code: '2330', qty: Number.MAX_SAFE_INTEGER }],
      'sealed',
      String(Number.MAX_SAFE_INTEGER),
    ],
    [
      'MAX_SAFE_INTEGER + 1 as a number is refused',
      [{ code: '2330', qty: Number.MAX_SAFE_INTEGER + 1 }],
      'holdings_evidence_invalid',
      null,
    ],
    [
      'MAX_SAFE_INTEGER + 1 as a string is accepted',
      [{ code: '2330', qty: '9007199254740992' }],
      'sealed',
      '9007199254740992',
    ],
    ['"1000.0" canonicalises to 1000', [{ code: '2330', qty: '1000.0' }], 'sealed', '1000'],
    ['"1e3" is refused', [{ code: '2330', qty: '1e3' }], 'holdings_evidence_invalid', null],
    ['-1 is refused', [{ code: '2330', qty: -1 }], 'holdings_evidence_invalid', null],
    ['1.5 is refused', [{ code: '2330', qty: 1.5 }], 'holdings_evidence_invalid', null],
  ])('%s', async (_label, lots, outcome, qty) => {
    const store = fakeEvidenceStore()
    const [result] = await sealHoldingsEvidenceForRun({
      portfolioIds: ['p'],
      economicDate: T,
      runId: 'r',
      sealedAt: '2026-09-09T14:05:00.000Z',
      loadPortfolioHoldingsImpl: async () => lots,
      sealImpl: store.sealEvidenceImpl,
      logger: { warn() {}, error() {} },
    })
    expect(result.outcome).toBe(outcome)
    if (qty) expect(result.rows).toEqual([{ code: '2330', qty }])
  })

  it('sealed_conflict keeps the first-sealed rows canonical and reports both hashes', async () => {
    const first = evidence('me', T, [{ code: '2330', qty: '1000' }])
    const store = fakeEvidenceStore({ [`me/${T}`]: first })
    const [result] = await sealHoldingsEvidenceForRun({
      portfolioIds: ['me'],
      economicDate: T,
      runId: 'r',
      sealedAt: '2026-09-09T14:05:00.000Z',
      loadPortfolioHoldingsImpl: async () => [{ code: '2330', qty: 999 }],
      sealImpl: store.sealEvidenceImpl,
      logger: { warn() {}, error() {} },
    })
    expect(result.outcome).toBe('sealed_conflict')
    expect(result.rows).toEqual(first.rows)
    expect(result.existingSourceRecordHash).toBe(hashRecord(first))
    expect(result.attemptedSourceRecordHash).not.toBe(hashRecord(first))
  })
})

describe('universe and coverage', () => {
  it('unions evidence(t), evidence(t−1) and tracked codes; an evidence-only code is UNRESOLVED, never labelled an equity (Codex R2)', () => {
    const built = buildEvidenceUniverse({
      trackedUniverse: [{ code: '2330', name: '台積電', type: '股票' }],
      evidenceResults: [
        {
          outcome: 'sealed',
          rows: [
            { code: '2330', qty: '1' },
            { code: '2454', qty: '1' },
          ],
        },
        { outcome: 'holdings_unavailable' },
      ],
      priorEvidence: [{ portfolioId: 'p2', rows: [{ code: '2603', qty: '1' }] }, null],
    })
    expect(built.records.map((r) => r.code)).toEqual(['2330', '2454', '2603'])
    expect(built.records[1]).toEqual({
      code: '2454',
      name: '2454',
      type: null,
      source: 'holdings-evidence',
      identity: 'unresolved',
    })
    expect(built).toMatchObject({
      trackedCount: 1,
      evidenceCodeCount: 2,
      priorEvidenceCodeCount: 1,
      evidenceOnlyCount: 2,
      unresolvedIdentityCodes: ['2454', '2603'],
    })
    // the type filter cannot classify an unresolved code, so it is priced (a warrant's
    // missing kbar is the existing tolerated no-data skip), never silently dropped
    expect(built.records.filter((r) => r.type === '股票').map((r) => r.code)).toEqual(['2330'])
  })

  it('coverage: complete with empty lists, partial with sorted missing ids, conflicting listed but still complete', () => {
    expect(buildUniverseCoverage([{ portfolioId: 'me', outcome: 'sealed' }])).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: [],
    })
    expect(
      buildUniverseCoverage([{ portfolioId: 'me', outcome: 'sealed' }], {
        unresolvedIdentityCodes: ['2603', '2454', '2454'],
      })
    ).toMatchObject({ status: 'complete', unresolvedIdentityCodes: ['2454', '2603'] })
    expect(
      buildUniverseCoverage([
        { portfolioId: 'p9', outcome: 'holdings_unavailable' },
        { portfolioId: 'p1', outcome: 'holdings_evidence_invalid' },
        { portfolioId: 'me', outcome: 'sealed_conflict' },
        { portfolioId: 'p5', outcome: 'evidence_store_not_remote' },
      ])
    ).toEqual({
      status: 'partial',
      missingHoldingsPortfolios: ['p1', 'p5', 'p9'],
      conflictingHoldingsPortfolios: ['me'],
      unresolvedIdentityCodes: [],
    })
    expect(
      buildUniverseCoverage([
        { portfolioId: 'me', outcome: 'sealed_conflict' },
        { portfolioId: 'p2', outcome: 'sealed_noop' },
      ])
    ).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: ['me'],
      unresolvedIdentityCodes: [],
    })
    // the missing-evidence outcomes are the CLOSED set of the decision; an unknown
    // storage error is not one of them (it fails the run, see below)
    expect(EVIDENCE_MISSING_OUTCOMES).toEqual([
      'holdings_unavailable',
      'holdings_evidence_invalid',
      'evidence_store_not_remote',
    ])
    expect(EVIDENCE_MISSING_OUTCOMES).not.toContain(EVIDENCE_SEAL_ERROR)
  })

  it('loadPriorHoldingsEvidence reads the previous trading day per portfolio: an ABSENT object is null, a read ERROR is reported as unreadable', async () => {
    const store = fakeEvidenceStore({
      [`me/${T_MINUS_1}`]: evidence('me', T_MINUS_1, [{ code: '2603', qty: '1' }]),
    })
    const prior = await loadPriorHoldingsEvidence({
      portfolioIds: ['me', 'p2'],
      economicDate: T,
      readImpl: store.readEvidenceImpl,
      logger: { warn() {} },
    })
    expect(prior.previousDate).toBe(T_MINUS_1)
    expect(prior.rows).toEqual([{ portfolioId: 'me', rows: [{ code: '2603', qty: '1' }] }, null])
    expect(prior.unreadable).toEqual([])

    const broken = await loadPriorHoldingsEvidence({
      portfolioIds: ['me', 'p2'],
      economicDate: T,
      readImpl: async (pid) => {
        if (pid === 'p2') throw new Error('gcs 503')
        return null
      },
      logger: { error() {} },
    })
    expect(broken.rows).toEqual([null, null])
    expect(broken.unreadable).toEqual([{ portfolioId: 'p2', detail: 'gcs 503' }])
  })
})

describe('collectClosePrices · evidence first, then the union universe, then the gated create-only write', () => {
  it('seals before pricing, prices the union (warrants still excluded), writes meta.universeCoverage complete, forwards the handler origin', async () => {
    const store = fakeEvidenceStore({
      [`p2/${T_MINUS_1}`]: evidence('p2', T_MINUS_1, [{ code: '2603', qty: '1' }]),
    })
    const options = baseOptions(store, {
      me: [
        { code: '2330', qty: 1000 },
        { code: '2454', qty: 100 },
      ],
      p2: [{ code: '2317', qty: 5 }],
    })
    const summary = await collectClosePrices(options)
    expect(options.loadActivePortfolioIdsImpl).toHaveBeenCalledWith({
      origin: 'http://127.0.0.1:3000',
      strict: true,
    })
    expect(options.loadPortfolioHoldingsImpl).toHaveBeenCalledWith('me', {
      origin: 'http://127.0.0.1:3000',
    })
    expect(store.seals.map((s) => s.payload.portfolioId)).toEqual(['me', 'p2'])
    // sealing happened before the collector ran
    expect(store.sealEvidenceImpl.mock.invocationCallOrder[0]).toBeLessThan(
      options.runCollector.mock.invocationCallOrder[0]
    )
    expect(options.runCollector).toHaveBeenCalledWith(['2330', '2454', '2317', '2603'])
    const [date, payload] = options.writeSnapshotCreateOnly.mock.calls[0]
    expect(date).toBe(T)
    expect(payload.meta.universeCoverage).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: ['2317', '2454', '2603'],
    })
    expect(payload.errors).toEqual([])
    expect(summary.status).toBe('ok')
    expect(summary.economicDate).toBe(T)
    expect(summary.evidence.map((e) => [e.portfolioId, e.outcome, e.rowCount])).toEqual([
      ['me', 'sealed', 2],
      ['p2', 'sealed', 1],
    ])
    expect(summary.universe).toEqual({
      trackedCount: 2,
      evidenceCodeCount: 3,
      priorEvidenceCodeCount: 1,
      evidenceOnlyCount: 3,
      unresolvedIdentityCodes: ['2317', '2454', '2603'],
    })
    expect(summary.universeCoverage).toEqual(payload.meta.universeCoverage)
    expect(summary.close).toMatchObject({
      outcome: 'sealed',
      sourceRecordHash: hashRecord(payload),
    })
  })

  it('a loader throw does not block the close: coverage is partial naming that portfolio (sorted), and the day still prices', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, {
      me: [{ code: '2330', qty: 1 }],
      p2: new Error('brain degraded'),
    })
    setRegistry(options, ['p2', 'me'])
    const summary = await collectClosePrices(options)
    const payload = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(payload.meta.universeCoverage).toEqual({
      status: 'partial',
      missingHoldingsPortfolios: ['p2'],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: [],
    })
    expect(summary.status).toBe('ok')
    expect(summary.evidence.find((e) => e.portfolioId === 'p2')).toMatchObject({
      outcome: 'holdings_unavailable',
    })
  })

  it('an evidence conflict keeps coverage complete, lists the portfolio, and raises a P2 alert (the run stays ok)', async () => {
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [{ code: '2330', qty: '1000' }]),
    })
    const notifyAlertImpl = vi.fn(async () => {})
    const options = baseOptions(
      store,
      {
        me: [{ code: '2330', qty: 999 }],
        p2: [{ code: '2317', qty: 1 }],
      },
      { notifyAlertImpl }
    )
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(notifyAlertImpl).toHaveBeenCalledTimes(1)
    expect(notifyAlertImpl.mock.calls[0][0]).toMatchObject({
      severity: 'P2',
      source: 'collect-close',
      dedupeKey: `collect-close-evidence-conflict-${T}`,
    })
    expect(notifyAlertImpl.mock.calls[0][0].body).toContain('me: first-sealed')
    // the alert fires before pricing: an ops event, not a post-mortem
    expect(notifyAlertImpl.mock.invocationCallOrder[0]).toBeLessThan(
      options.runCollector.mock.invocationCallOrder[0]
    )
    const payload = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(payload.meta.universeCoverage).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: ['me'],
      unresolvedIdentityCodes: ['2317'],
    })
    // the canonical (first-sealed) rows price, not the attempt's
    expect(options.runCollector.mock.calls[0][0]).toContain('2330')
  })

  it('universe_source_missing: active portfolios exist but none has evidence(t) or evidence(t−1) → nothing written', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, { me: new Error('down'), p2: new Error('down') })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_missing',
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('an empty registry admits no pid-scoped record (they include retired / test portfolios): pid records only → empty_universe, nothing written; a legacy pid-less source still prices tracked-only, coverage complete', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, {})
    setRegistry(options, [])
    await expect(collectClosePrices(options)).rejects.toMatchObject({ reason: 'empty_universe' })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    const legacy = baseOptions(
      store,
      {},
      {
        trackedResult: {
          source: 'legacy-global-blob',
          trackedStocks: tracked.records[0].trackedStocks,
        },
      }
    )
    setRegistry(legacy, [])
    const summary = await collectClosePrices(legacy)
    expect(legacy.runCollector).toHaveBeenCalledWith(['2330'])
    expect(summary.universe.evidenceOnlyCount).toBe(0)
    expect(legacy.writeSnapshotCreateOnly.mock.calls[0][1].meta.universeCoverage.status).toBe(
      'complete'
    )
  })

  it('a tracked source acquired under ANOTHER registry view is refused (v13, Codex R12 hostile B): its own list ≠ the strict registry → universe_source_unreadable, nothing priced or written', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }], p2: [{ code: '2317', qty: 1 }] },
      {
        // the source read a stale / secondary registry that only knew `me`
        trackedResult: { ...tracked, activePortfolioIds: ['me'] },
      }
    )
    options.loadActivePortfolioIdsImpl = vi.fn(async () => ['me', 'p2'])
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { trackedSource: { sourceRegistryView: ['me'] } },
    })
    // evidence(t) was still sealed first
    expect(store.objects.size).toBe(2)
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    // a source that lists a retired pid as active is the same refusal
    const retired = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }] },
      {
        trackedResult: {
          ...tracked,
          activePortfolioIds: ['me', 'retired'],
          records: [
            ...tracked.records,
            {
              portfolioId: 'retired',
              trackedStocks: [{ code: '1101', name: '台泥', type: '股票' }],
            },
          ],
        },
      }
    )
    retired.loadActivePortfolioIdsImpl = vi.fn(async () => ['me'])
    await expect(collectClosePrices(retired)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
    })
    expect(retired.runCollector).not.toHaveBeenCalled()
  })

  it('Codex R14: a records source whose registry view matches but whose per-pid acquisition is missing, or shows a pid absent / malformed / read-error, is refused — a requested view is not proof of acquisition', async () => {
    const store = fakeEvidenceStore()
    const cases = [
      [
        'no receipt at all',
        { ...tracked, acquisition: undefined },
        'no per-portfolio acquisition receipt',
      ],
      [
        'p2 absent',
        { ...tracked, acquisition: { me: { state: 'live' }, p2: { state: 'absent' } } },
        'acquisition not proven for p2 (absent)',
      ],
      [
        'me malformed behind a retired survivor',
        { ...tracked, acquisition: { me: { state: 'malformed' }, p2: { state: 'live' } } },
        'acquisition not proven for me (malformed)',
      ],
      [
        'p2 read-error',
        { ...tracked, acquisition: { me: { state: 'live' }, p2: { state: 'read-error' } } },
        'acquisition not proven for p2 (read-error)',
      ],
      // Codex R16: the receipt's key set must EQUAL the strict registry — a receipt that also
      // names p3 was produced for a different acquisition, even if me / p2 look proven
      [
        'a pid outside the registry (p3) in the receipt',
        { ...tracked, acquisition: { ...tracked.acquisition, p3: { state: 'live' } } },
        "outside this run's strict registry: p3",
      ],
      // Codex R18: keys must be CANONICAL before set-equal — a trimmed duplicate of a strict
      // id, a padded-only key and an empty key are refused; case is a different id
      [
        'trim-collision: me and " me "',
        { ...tracked, acquisition: { ...tracked.acquisition, ' me ': { state: 'read-error' } } },
        'acquisition receipt key(s) not canonical: " me "',
      ],
      [
        'padded-only key',
        {
          ...tracked,
          acquisition: { ' me ': { state: 'live' }, p2: { state: 'confirmed-empty' } },
        },
        'not canonical: " me "',
      ],
      [
        'empty key',
        { ...tracked, acquisition: { ...tracked.acquisition, '': { state: 'live' } } },
        'not canonical: ""',
      ],
      [
        'uppercase is a foreign id',
        { ...tracked, acquisition: { ME: { state: 'live' }, p2: { state: 'confirmed-empty' } } },
        "outside this run's strict registry: ME",
      ],
    ]
    for (const [label, trackedResult, why] of cases) {
      const options = baseOptions(
        store,
        { me: [{ code: '2330', qty: 1 }], p2: [{ code: '2317', qty: 1 }] },
        { trackedResult }
      )
      options.loadActivePortfolioIdsImpl = vi.fn(async () => ['me', 'p2'])
      await expect(collectClosePrices(options), label).rejects.toMatchObject({
        reason: 'universe_source_unreadable',
        summary: { trackedSource: { why: expect.stringContaining(why) } },
      })
      expect(options.runCollector, label).not.toHaveBeenCalled()
      expect(options.writeSnapshotCreateOnly, label).not.toHaveBeenCalled()
    }
    // the loader's own legacy shape carries `records: []` — pid-less, sanctioned (Codex R14)
    const legacy = baseOptions(
      store,
      {},
      {
        trackedResult: {
          trackedStocks: tracked.records[0].trackedStocks,
          source: 'legacy-global-blob',
          lastSyncedAt: null,
          portfolioIds: [],
          records: [],
        },
      }
    )
    legacy.loadActivePortfolioIdsImpl = vi.fn(async () => [])
    const summary = await collectClosePrices(legacy)
    expect(legacy.runCollector).toHaveBeenCalledWith(['2330'])
    expect(summary.trackedAcquisition).toBeNull()
  })

  it('Codex R18: a receipt without a string state is refused AND the summary still names the pid as `unknown` — through collectClosePrices and through the handler JSON', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }] },
      {
        trackedResult: { ...trackedFor(['me']), acquisition: { me: {} } },
      }
    )
    options.loadActivePortfolioIdsImpl = vi.fn(async () => ['me'])
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        trackedAcquisition: { me: 'unknown' },
        trackedSource: {
          why: expect.stringContaining('acquisition not proven for me (no receipt)'),
        },
      },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    // on the wire: `undefined` would have dropped the pid from the JSON summary
    process.env.CRON_SECRET = 'secret'
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    await handleCollectClose(req, res, {
      trackedResult: { ...trackedFor(['me']), acquisition: { me: {} } },
      runCollector,
      writeSnapshotCreateOnly: async () => ({ outcome: 'sealed', sourceRecordHash: 'x' }),
      pruneSnapshots: async () => ({ deleted: [] }),
      now: NOW,
      loadActivePortfolioIds: async () => ['me'],
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 1 }],
      sealEvidence: store.sealEvidenceImpl,
      readEvidence: store.readEvidenceImpl,
      notifyAlertImpl: async () => {},
      markCronSuccessImpl: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    })
    delete process.env.CRON_SECRET
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(JSON.stringify(res.payload))).toMatchObject({
      degradedReason: 'universe_source_unreadable',
      trackedAcquisition: { me: 'unknown' },
    })
    expect(runCollector).not.toHaveBeenCalled()
  })

  it('Codex R12 hostile A: an empty strict registry with the seedData fallback as the only source is refused — a hard-coded list is not a live universe', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(
      store,
      {},
      {
        trackedResult: {
          trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
          source: 'seedData-fallback',
          lastSyncedAt: null,
          portfolioIds: [],
          records: [],
        },
      }
    )
    options.loadActivePortfolioIdsImpl = vi.fn(async () => [])
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { trackedSource: { source: 'seedData-fallback' } },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    // the seedData shape dressed with a registry view that matches the strict registry is
    // still seedData (the source name is the finding, not the missing view)
    const dressed = baseOptions(
      store,
      {},
      {
        trackedResult: {
          trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
          source: 'seedData-fallback',
          portfolioIds: [],
          records: [],
          activePortfolioIds: [],
        },
      }
    )
    dressed.loadActivePortfolioIdsImpl = vi.fn(async () => [])
    await expect(collectClosePrices(dressed)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        trackedSource: { source: 'seedData-fallback', why: expect.stringContaining('seedData') },
      },
    })
    // a pid-less source that is not the legacy global blob is refused too
    const unknown = baseOptions(
      store,
      {},
      {
        trackedResult: {
          source: 'unit-test',
          trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
        },
      }
    )
    unknown.loadActivePortfolioIdsImpl = vi.fn(async () => [])
    await expect(collectClosePrices(unknown)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
    })
    // and the real loader is asked with the strict ids and without the seedData fallback
    const asked = baseOptions(store, { me: [{ code: '2330', qty: 1 }] }, { trackedResult: null })
    asked.loadTrackedStocksImpl = vi.fn(async () => trackedFor(['me']))
    asked.loadActivePortfolioIdsImpl = vi.fn(async () => ['me'])
    await collectClosePrices(asked)
    expect(asked.loadTrackedStocksImpl.mock.calls[0][0]).toMatchObject({
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
    })
  })

  it('a close sealed_conflict degrades the run without touching the first-sealed snapshot', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }], p2: [{ code: '2317', qty: 1 }] },
      {
        writeSnapshotCreateOnly: vi.fn(async () => ({
          outcome: 'sealed_conflict',
          sourceRecordHash: 'first',
          existingSourceRecordHash: 'first',
          attemptedSourceRecordHash: 'mine',
        })),
      }
    )
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('degraded')
    expect(summary.degradedReason).toBe('close_sealed_conflict')
    expect(summary.close).toEqual({
      outcome: 'sealed_conflict',
      sourceRecordHash: 'first',
      existingSourceRecordHash: 'first',
      attemptedSourceRecordHash: 'mine',
    })
  })
})

describe('collectClosePrices · fail closed when the universe is unknowable (HPI §2.2 v12, Codex R2)', () => {
  it('registry unreadable: nothing sealed, nothing priced, nothing written — reason universe_source_unreadable', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, { me: [{ code: '2330', qty: 1 }] })
    options.loadActivePortfolioIdsImpl = vi.fn(async () => {
      throw new Error('active-portfolios registry unreadable: network down')
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        status: 'degraded',
        degradedReason: 'universe_source_unreadable',
        activePortfolioIds: null,
        activePortfolioIdsError: 'active-portfolios registry unreadable: network down',
      },
    })
    expect(store.sealEvidenceImpl).not.toHaveBeenCalled()
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('evidence(t−1) unreadable for one portfolio: evidence(t) is sealed, but nothing is priced or written', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, {
      me: [{ code: '2330', qty: 1 }],
      p2: [{ code: '2317', qty: 1 }],
    })
    const readBack = store.readEvidenceImpl
    options.readEvidenceImpl = vi.fn(async (pid, date, opts) => {
      // evidence(t) reads back fine (v13); only the t−1 read of p2 is the outage
      if (pid === 'p2' && date === T_MINUS_1) throw new Error('gcs 503')
      return readBack(pid, date, opts)
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        degradedReason: 'universe_source_unreadable',
        priorEvidenceUnreadable: [{ portfolioId: 'p2', detail: 'gcs 503' }],
      },
    })
    expect(store.objects.size).toBe(2)
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('an unknown seal storage error is not an outcome: the run fails with evidence_seal_error before pricing', async () => {
    const store = fakeEvidenceStore()
    const sealOnce = store.sealEvidenceImpl
    store.sealEvidenceImpl = vi.fn(async (payload) => {
      if (payload.portfolioId === 'p2') throw new Error('gcs 503 backend error')
      return sealOnce(payload)
    })
    const options = baseOptions(store, {
      me: [{ code: '2330', qty: 1 }],
      p2: [{ code: '2317', qty: 1 }],
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: EVIDENCE_SEAL_ERROR,
      summary: {
        degradedReason: EVIDENCE_SEAL_ERROR,
        evidenceSealError: { portfolioId: 'p2', detail: 'gcs 503 backend error' },
      },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('the collector returned another market date: refused after the schema gate, before the write — reason economic_date_mismatch', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, { me: [{ code: '2330', qty: 1 }] })
    options.runCollector = vi.fn(async (codes) => pricePayload(codes, T_MINUS_1))
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: { status: 'degraded', degradedReason: 'economic_date_mismatch', date: T_MINUS_1 },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('Codex R6: EVIDENCE FIRST — a tracked-stocks transport error comes after every active portfolio is sealed, and nothing is priced or written', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, {
      me: [{ code: '2330', qty: 1 }],
      p2: [{ code: '2317', qty: 1 }],
    })
    options.trackedResult = null
    options.loadTrackedStocksImpl = vi.fn(async () => {
      throw new Error('tracked-stocks blob list timed out')
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        degradedReason: 'universe_source_unreadable',
        trackedSourceError: 'tracked-stocks blob list timed out',
      },
    })
    // the day's first seal happened for BOTH portfolios before the tracked source was touched
    expect(store.seals.map((s) => s.payload.portfolioId)).toEqual(['me', 'p2'])
    expect(options.loadTrackedStocksImpl.mock.invocationCallOrder[0]).toBeGreaterThan(
      store.sealEvidenceImpl.mock.invocationCallOrder[1]
    )
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('HA 12/24: a single batch with 1 of 2 rows off-date (exactly half) strips the off-date row into noDataSkipCodes and writes 1 price', async () => {
    const store = fakeEvidenceStore()
    const infoLog = vi.fn()
    const options = baseOptions(
      store,
      {
        me: [
          { code: '2330', qty: 1 },
          { code: '2454', qty: 1 },
        ],
      },
      { logger: { info: infoLog, warn() {}, error() {} } }
    )
    // HA 12/24 02:00 rule change (supersedes Codex R4 single-batch whole-reject):
    // when at most half of codes.length are not on-date, drop stale rows from `prices`,
    // record them in `meta.noDataSkipCodes`, and write the valid on-date rows.
    options.runCollector = vi.fn(async (codes) => {
      const payload = pricePayload(codes)
      payload.prices['2454'].ts = `${T_MINUS_1}T13:30:00+08:00`
      return payload
    })
    const summary = await collectClosePrices(options)
    expect(summary).toMatchObject({
      status: 'ok',
      priceCount: 1,
      noDataSkips: 1,
      noDataSkipCodes: ['2454'],
    })
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
    const [writtenDate, writtenPayload] = options.writeSnapshotCreateOnly.mock.calls[0]
    expect(writtenDate).toBe(T)
    expect(Object.keys(writtenPayload.prices)).toEqual(['2330'])
    expect(writtenPayload.prices['2454']).toBeUndefined()
    expect(writtenPayload.meta.priceCount).toBe(1)
    expect(writtenPayload.meta.noDataSkips).toBe(1)
    expect(writtenPayload.meta.noDataSkipCodes).toEqual(['2454'])
    const logged = infoLog.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(logged).toContain('1 檔今天沒有收盤價')
    expect(logged).not.toContain('2454')
  })

  it('Codex R4: two batches from different market days are not washed to the largest asOf — nothing written', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(
      store,
      {
        me: [
          { code: '2330', qty: 1 },
          { code: '2454', qty: 1 },
        ],
      },
      { batchSize: 1 }
    )
    options.runCollector = vi.fn(async (codes) =>
      pricePayload(codes, codes.includes('2454') ? T_MINUS_1 : T)
    )
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: {
        date: T,
        offDateRows: [expect.objectContaining({ code: '2454', marketDate: T_MINUS_1 })],
      },
    })
    expect(options.runCollector).toHaveBeenCalledTimes(2)
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('an unparseable row timestamp is an off-date row too (fail closed, never assumed today)', async () => {
    const store = fakeEvidenceStore()
    const options = baseOptions(store, { me: [{ code: '2330', qty: 1 }] })
    options.runCollector = vi.fn(async (codes) => {
      const payload = pricePayload(codes)
      payload.prices['2330'].ts = 'not-a-date'
      return payload
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: { offDateRows: [{ code: '2330', ts: 'not-a-date', marketDate: null }] },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('positive control for the three seams: a genuine empty registry, readable prior evidence and the same market date write once', async () => {
    const store = fakeEvidenceStore({
      [`me/${T_MINUS_1}`]: evidence('me', T_MINUS_1, [{ code: '2603', qty: '1' }]),
    })
    const options = baseOptions(store, { me: [{ code: '2330', qty: 1 }] })
    setRegistry(options, ['me'])
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
  })
})

describe('collectClosePrices · evidence(t) is read back from the store (HPI §2.2 v13, Codex R10)', () => {
  it('same-day rerun with the loader down: the first-sealed evidence(t) carries the universe, coverage complete, the receipt says the rows came from the store', async () => {
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [
        { code: '2330', qty: '1000' },
        { code: '2603', qty: '1' },
      ]),
    })
    const options = baseOptions(store, { me: new Error('brain down') })
    setRegistry(options, ['me'])
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(options.runCollector.mock.calls[0][0]).toEqual(expect.arrayContaining(['2330', '2603']))
    const payload = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(payload.meta.universeCoverage).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: ['2603'],
    })
    expect(summary.evidence).toEqual([
      expect.objectContaining({
        portfolioId: 'me',
        outcome: 'holdings_unavailable',
        rowsFrom: 'store',
        storeSourceRecordHash: hashRecord(store.objects.get(`me/${T}`)),
        rowCount: 2,
      }),
    ])
    // nothing was re-sealed: the store still holds exactly the first seal
    expect(store.seals).toEqual([])
  })

  it('a code bought today (evidence(t) only) survives the loader outage even when evidence(t−1) exists', async () => {
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [
        { code: '2330', qty: '1000' },
        { code: '2603', qty: '1' },
      ]),
      [`me/${T_MINUS_1}`]: evidence('me', T_MINUS_1, [{ code: '2330', qty: '1000' }]),
    })
    const options = baseOptions(store, { me: new Error('brain down') })
    setRegistry(options, ['me'])
    const summary = await collectClosePrices(options)
    expect(options.runCollector.mock.calls[0][0]).toContain('2603')
    expect(summary.universe).toMatchObject({ evidenceCodeCount: 2, priorEvidenceCodeCount: 1 })
    expect(summary.universeCoverage.status).toBe('complete')
  })

  it('evidence(t) unreadable after sealing: sealed, but nothing priced or written — reason universe_source_unreadable', async () => {
    const store = fakeEvidenceStore()
    const readBack = store.readEvidenceImpl
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }] },
      {
        readEvidenceImpl: vi.fn(async (pid, date, opts) => {
          if (date === T) throw new Error('gcs 503')
          return readBack(pid, date, opts)
        }),
      }
    )
    setRegistry(options, ['me'])
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { currentEvidenceUnreadable: [expect.objectContaining({ portfolioId: 'me' })] },
    })
    expect(store.objects.size).toBe(1)
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('a readback that disagrees with the seal receipt, or is absent after a seal, is not priced (readback_mismatch / readback_absent)', async () => {
    for (const [variant, expectReason] of [
      ['mismatch', 'readback_mismatch'],
      ['absent', 'readback_absent'],
    ]) {
      const store = fakeEvidenceStore()
      const readBack = store.readEvidenceImpl
      const options = baseOptions(
        store,
        { me: [{ code: '2330', qty: 1 }] },
        {
          readEvidenceImpl: vi.fn(async (pid, date, opts) => {
            const found = await readBack(pid, date, opts)
            if (date !== T || !found) return found
            if (variant === 'absent') return null
            return { ...found, payload: { ...found.payload, rows: [{ code: '9999', qty: '1' }] } }
          }),
        }
      )
      setRegistry(options, ['me'])
      await expect(collectClosePrices(options)).rejects.toMatchObject({
        reason: 'universe_source_unreadable',
        summary: {
          evidenceReadbackMismatch: [
            expect.objectContaining({ portfolioId: 'me', reason: expectReason }),
          ],
        },
      })
      expect(options.runCollector).not.toHaveBeenCalled()
      expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    }
  })

  it('Codex R12: the conflict alert waits for the readback — a sealed_conflict whose readback then mismatches sends NO 「first-sealed stays canonical」 alert, only the fail-closed run', async () => {
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [{ code: '2330', qty: '1000' }]),
    })
    const readBack = store.readEvidenceImpl
    const notifyAlertImpl = vi.fn(async () => {})
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 999 }] },
      {
        notifyAlertImpl,
        readEvidenceImpl: vi.fn(async (pid, date, opts) => {
          const found = await readBack(pid, date, opts)
          return found && date === T
            ? { ...found, payload: { ...found.payload, rows: [{ code: '2603', qty: '1' }] } }
            : found
        }),
      }
    )
    setRegistry(options, ['me'])
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { evidenceReadbackMismatch: [expect.objectContaining({ portfolioId: 'me' })] },
    })
    expect(notifyAlertImpl).not.toHaveBeenCalled()
    expect(options.runCollector).not.toHaveBeenCalled()
    // positive control: with a faithful readback the same conflict alerts exactly once, before pricing
    const ok = baseOptions(
      store,
      { me: [{ code: '2330', qty: 999 }] },
      { notifyAlertImpl: vi.fn(async () => {}) }
    )
    setRegistry(ok, ['me'])
    await collectClosePrices(ok)
    expect(ok.notifyAlertImpl).toHaveBeenCalledTimes(1)
    expect(ok.notifyAlertImpl.mock.calls[0][0].dedupeKey).toBe(
      `collect-close-evidence-conflict-${T}`
    )
    expect(ok.notifyAlertImpl.mock.invocationCallOrder[0]).toBeLessThan(
      ok.runCollector.mock.invocationCallOrder[0]
    )
  })

  it('reconcileEvidenceWithStore: rows-bearing receipts must match the store; row-less receipts take the store seal', () => {
    const found = new Map([
      ['me', { rows: [{ code: '2330', qty: '1' }], sourceRecordHash: 'h-me' }],
      ['p2', { rows: [{ code: '2317', qty: '1' }], sourceRecordHash: 'h-p2' }],
    ])
    const { results, mismatched } = reconcileEvidenceWithStore(
      [
        {
          portfolioId: 'me',
          outcome: 'sealed',
          rows: [{ code: '2330', qty: '1' }],
          sourceRecordHash: 'h-me',
        },
        { portfolioId: 'p2', outcome: 'holdings_unavailable' },
        { portfolioId: 'p3', outcome: 'holdings_unavailable' },
      ],
      found
    )
    expect(mismatched).toEqual([])
    expect(results[1]).toEqual({
      portfolioId: 'p2',
      outcome: 'holdings_unavailable',
      rows: [{ code: '2317', qty: '1' }],
      rowsFrom: 'store',
      storeSourceRecordHash: 'h-p2',
    })
    expect(results[2]).toEqual({ portfolioId: 'p3', outcome: 'holdings_unavailable' })
    expect(buildUniverseCoverage(results)).toEqual({
      status: 'partial',
      missingHoldingsPortfolios: ['p3'],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: [],
    })
  })
})

describe('collectClosePrices · write-schema gate before the production write (table-driven, reason collector_bug)', () => {
  /**
   * Table-driven oracle (HPI §2.2 v11/v12): the payload the collector BUILT is
   * mutated at its construction seam and then flows through the production gate
   * and write path; every violation must surface as reason `collector_bug` with
   * zero store writes. The mutation is on the built payload, not on the validator.
   */
  async function runWithBuiltPayload(mutate) {
    const store = fakeEvidenceStore()
    const writes = []
    const options = baseOptions(
      store,
      { me: [{ code: '2330', qty: 1 }], p2: [{ code: '2317', qty: 1 }] },
      {
        writeSnapshotCreateOnly: vi.fn(async (date, payload) => {
          writes.push({ date, payload })
          return { outcome: 'sealed', sourceRecordHash: 'x' }
        }),
        buildPayloadImpl: (args) => mutate(buildClosePricePayload(args)),
      }
    )
    const outcome = await collectClosePrices(options).then(
      (summary) => ({ summary }),
      (error) => ({ error })
    )
    return { outcome, writes, store }
  }
  const drop = (obj, key) => {
    const { [key]: _omit, ...rest } = obj
    void _omit
    return rest
  }

  const cases = [
    ['top-level extra key', (p) => ({ ...p, extra: 1 })],
    ['top-level missing errors', (p) => drop(p, 'errors')],
    [
      'prices[code] extra key',
      (p) => ({ ...p, prices: { ...p.prices, 2330: { ...p.prices['2330'], extra: 1 } } }),
    ],
    [
      'prices[code] missing ts',
      (p) => ({ ...p, prices: { ...p.prices, 2330: drop(p.prices['2330'], 'ts') } }),
    ],
    ['meta extra key', (p) => ({ ...p, meta: { ...p.meta, extra: 1 } })],
    ['meta missing source', (p) => ({ ...p, meta: drop(p.meta, 'source') })],
    [
      'meta.readOnly extra key',
      (p) => ({ ...p, meta: { ...p.meta, readOnly: { ...p.meta.readOnly, extra: '1' } } }),
    ],
    [
      'meta.readOnly missing SHIOAJI_ALLOW_ORDER',
      (p) => ({
        ...p,
        meta: { ...p.meta, readOnly: drop(p.meta.readOnly, 'SHIOAJI_ALLOW_ORDER') },
      }),
    ],
    [
      'meta.universeCoverage extra key',
      (p) => ({
        ...p,
        meta: { ...p.meta, universeCoverage: { ...p.meta.universeCoverage, extra: 1 } },
      }),
    ],
    [
      'meta.universeCoverage missing conflictingHoldingsPortfolios',
      (p) => ({
        ...p,
        meta: {
          ...p.meta,
          universeCoverage: drop(p.meta.universeCoverage, 'conflictingHoldingsPortfolios'),
        },
      }),
    ],
    [
      'meta.universeCoverage missing entirely',
      (p) => ({ ...p, meta: drop(p.meta, 'universeCoverage') }),
    ],
    [
      'meta.universeCoverage missing unresolvedIdentityCodes',
      (p) => ({
        ...p,
        meta: {
          ...p.meta,
          universeCoverage: drop(p.meta.universeCoverage, 'unresolvedIdentityCodes'),
        },
      }),
    ],
    [
      'meta.universeCoverage.unresolvedIdentityCodes unsorted',
      (p) => ({
        ...p,
        meta: {
          ...p.meta,
          universeCoverage: {
            ...p.meta.universeCoverage,
            unresolvedIdentityCodes: ['2454', '2317'],
          },
        },
      }),
    ],
    [
      'meta is a legacy shape (no diagnostics)',
      (p) => ({ ...p, meta: drop(p.meta, 'diagnostics') }),
    ],
    [
      'meta.diagnostics is an object',
      (p) => ({ ...p, meta: { ...p.meta, diagnostics: { count: 0 } } }),
    ],
    ['errors item is not an object', (p) => ({ ...p, errors: ['bad'] })],
    // Codex R6: a value Number() would coerce is not a number
    [
      'prices[code].close is the boolean true',
      (p) => ({ ...p, prices: { ...p.prices, 2330: { ...p.prices['2330'], close: true } } }),
    ],
    [
      'prices[code].close is the string "100"',
      (p) => ({ ...p, prices: { ...p.prices, 2330: { ...p.prices['2330'], close: '100' } } }),
    ],
    [
      'prices[code].previousClose is a one-element array',
      (p) => ({
        ...p,
        prices: { ...p.prices, 2330: { ...p.prices['2330'], previousClose: [99] } },
      }),
    ],
    [
      'prices[code].previousClose present but null',
      (p) => ({
        ...p,
        prices: { ...p.prices, 2330: { ...p.prices['2330'], previousClose: null } },
      }),
    ],
  ]
  it.each(cases)(
    '%s → reason collector_bug, zero writes, evidence untouched',
    async (_label, mutate) => {
      const { outcome, writes, store } = await runWithBuiltPayload(mutate)
      expect(outcome.error, 'expected a collector_bug failure').toBeTruthy()
      expect(outcome.error).toMatchObject({ reason: COLLECTOR_BUG })
      expect(outcome.error.summary).toMatchObject({
        degradedReason: COLLECTOR_BUG,
        status: 'degraded',
      })
      expect(writes).toEqual([])
      // the evidence sealed in step (1) is not rolled back or rewritten by the gate
      expect(store.objects.size).toBe(2)
    }
  )

  it('Codex R8: a payload whose own date was rewritten to t−1 after the gate is refused (economic_date_mismatch) and the write key is the economic date', async () => {
    const { outcome, writes } = await runWithBuiltPayload((p) => ({ ...p, date: T_MINUS_1 }))
    expect(outcome.error).toMatchObject({ reason: 'economic_date_mismatch' })
    expect(writes).toEqual([])
    const ok = await runWithBuiltPayload((p) => p)
    expect(ok.writes.map((w) => w.date)).toEqual([T])
  })

  it('positive control: the canonical payload is written exactly once with a non-collector_bug outcome', async () => {
    const { outcome, writes } = await runWithBuiltPayload((p) => p)
    expect(outcome.summary?.status).toBe('ok')
    expect(outcome.summary?.degradedReason ?? null).not.toBe(COLLECTOR_BUG)
    expect(writes).toHaveLength(1)
    expect(writes[0].payload.meta).toMatchObject({
      diagnostics: 0,
      universeCoverage: { status: 'complete' },
    })
  })
})

describe('handleCollectClose · forwards the resolved origin and the evidence seams', () => {
  it('passes the handler origin (3000) to the holdings loader, not the loader default (3002)', async () => {
    process.env.CRON_SECRET = 'secret'
    // the VM sets INTERNAL_API_ORIGIN to the api server (3000); the loader's own default is 3002
    process.env.INTERNAL_API_ORIGIN = 'http://127.0.0.1:3000'
    const store = fakeEvidenceStore()
    const loadPortfolioHoldings = vi.fn(async () => [{ code: '2330', qty: 1 }])
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    await handleCollectClose(req, res, {
      // the source's own registry view must equal the handler's strict registry (v13)
      trackedResult: trackedFor(['me']),
      runCollector: async (codes) => pricePayload(codes),
      writeSnapshotCreateOnly: async (date, payload) => ({
        outcome: 'sealed',
        sourceRecordHash: hashRecord(payload),
      }),
      pruneSnapshots: async () => ({ deleted: [] }),
      now: NOW,
      loadActivePortfolioIds: async () => ['me'],
      loadPortfolioHoldings,
      sealEvidence: store.sealEvidenceImpl,
      readEvidence: store.readEvidenceImpl,
      markCronSuccessImpl: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    })
    delete process.env.CRON_SECRET
    delete process.env.INTERNAL_API_ORIGIN
    expect(res.statusCode).toBe(200)
    expect(loadPortfolioHoldings).toHaveBeenCalledTimes(1)
    const [, opts] = loadPortfolioHoldings.mock.calls[0]
    expect(opts.origin).toMatch(/127\.0\.0\.1:3000/u)
    expect(opts.origin).not.toMatch(/3002/u)
    expect(res.payload.economicDate).toBe(T)
  })

  it('an evidence conflict through the real handler forwarding raises the P2 alert, keeps the first seal canonical, and reports it in the HTTP summary (HPI §2.1)', async () => {
    process.env.CRON_SECRET = 'secret'
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [{ code: '2330', qty: '1000' }]),
    })
    const notifyAlertImpl = vi.fn(async () => {})
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    await handleCollectClose(req, res, {
      // the source's own registry view must equal the handler's strict registry (v13)
      trackedResult: trackedFor(['me']),
      runCollector,
      writeSnapshotCreateOnly: async (date, payload) => ({
        outcome: 'sealed',
        sourceRecordHash: hashRecord(payload),
      }),
      pruneSnapshots: async () => ({ deleted: [] }),
      now: NOW,
      loadActivePortfolioIds: async () => ['me'],
      // a different quantity than the first seal
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 999 }],
      sealEvidence: store.sealEvidenceImpl,
      readEvidence: store.readEvidenceImpl,
      notifyAlertImpl,
      markCronSuccessImpl: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    })
    delete process.env.CRON_SECRET
    expect(res.statusCode).toBe(200)
    expect(notifyAlertImpl).toHaveBeenCalledTimes(1)
    expect(notifyAlertImpl.mock.calls[0][0]).toMatchObject({
      severity: 'P2',
      source: 'collect-close',
      dedupeKey: `collect-close-evidence-conflict-${T}`,
    })
    expect(notifyAlertImpl.mock.calls[0][0].body).toContain('me: first-sealed')
    // the alert fired before pricing
    expect(notifyAlertImpl.mock.invocationCallOrder[0]).toBeLessThan(
      runCollector.mock.invocationCallOrder[0]
    )
    expect(res.payload.universeCoverage).toEqual({
      status: 'complete',
      missingHoldingsPortfolios: [],
      conflictingHoldingsPortfolios: ['me'],
      unresolvedIdentityCodes: [],
    })
    expect(res.payload.evidence).toEqual([
      expect.objectContaining({ portfolioId: 'me', outcome: 'sealed_conflict', rowCount: 1 }),
    ])
    // the first seal is untouched: same bytes, no second object
    expect(store.objects.size).toBe(1)
    expect(hashRecord(store.objects.get(`me/${T}`))).toBe(res.payload.evidence[0].sourceRecordHash)
  })

  it('Codex R12: through the handler, a conflict whose readback mismatches sends no conflict-success alert — only the failure alert of the fail-closed run', async () => {
    process.env.CRON_SECRET = 'secret'
    const store = fakeEvidenceStore({
      [`me/${T}`]: evidence('me', T, [{ code: '2330', qty: '1000' }]),
    })
    const readBack = store.readEvidenceImpl
    const notifyAlertImpl = vi.fn(async () => {})
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    await handleCollectClose(req, res, {
      trackedResult: trackedFor(['me']),
      runCollector,
      writeSnapshotCreateOnly: vi.fn(async () => ({ outcome: 'sealed', sourceRecordHash: 'x' })),
      pruneSnapshots: async () => ({ deleted: [] }),
      now: NOW,
      loadActivePortfolioIds: async () => ['me'],
      loadPortfolioHoldings: async () => [{ code: '2330', qty: 999 }],
      sealEvidence: store.sealEvidenceImpl,
      readEvidence: vi.fn(async (pid, date, opts) => {
        const found = await readBack(pid, date, opts)
        return found && date === T
          ? { ...found, payload: { ...found.payload, rows: [{ code: '2603', qty: '1' }] } }
          : found
      }),
      notifyAlertImpl,
      markCronSuccessImpl: async () => {},
      markCronFailureImpl: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    })
    delete process.env.CRON_SECRET
    // the cron endpoint answers 200 with a degraded receipt (no retry storm); the receipt is the witness
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'degraded',
      degradedReason: 'universe_source_unreadable',
    })
    expect(runCollector).not.toHaveBeenCalled()
    const keys = notifyAlertImpl.mock.calls.map(([alert]) => alert.dedupeKey)
    expect(keys.some((k) => String(k).startsWith('collect-close-evidence-conflict-'))).toBe(false)
  })
})

describe('collectClosePrices · suspended / off-date close rows (HA 12/24)', () => {
  const CODES_20 = [
    '2330',
    '2317',
    '2454',
    '2308',
    '2881',
    '2882',
    '2891',
    '2412',
    '3711',
    '2303',
    '2002',
    '1301',
    '1303',
    '1216',
    '2207',
    '2382',
    '2357',
    '3008',
    '2603',
    '0050',
  ]

  function universeOptions(store, codes, extra = {}) {
    const trackedStocks = codes.map((code) => ({ code, name: `Stock${code}`, type: '股票' }))
    const holdings = codes.map((code) => ({ code, qty: 1 }))
    return baseOptions(
      store,
      { me: holdings },
      {
        loadActivePortfolioIdsImpl: vi.fn(async () => ['me']),
        trackedResult: {
          source: 'unit-test',
          activePortfolioIds: ['me'],
          acquisition: { me: { state: 'live' } },
          records: [{ portfolioId: 'me', trackedStocks }],
        },
        ...extra,
      }
    )
  }

  it('20 codes with 1 suspended (off-date) writes 19 prices, puts the code in noDataSkipCodes, logs count only, and succeeds via handler', async () => {
    const store = fakeEvidenceStore()
    const infoLog = vi.fn()
    const options = universeOptions(store, CODES_20, {
      logger: { info: infoLog, warn() {}, error() {} },
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        payload.prices['2454'].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    const summary = await collectClosePrices(options)
    expect(summary).toMatchObject({
      status: 'ok',
      priceCount: 19,
      noDataSkips: 1,
      noDataSkipCodes: ['2454'],
    })
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
    const written = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(Object.keys(written.prices)).toHaveLength(19)
    expect(written.prices['2454']).toBeUndefined()
    expect(written.meta.priceCount).toBe(19)
    expect(written.meta.noDataSkips).toBe(1)
    expect(written.meta.noDataSkipCodes).toEqual(['2454'])
    const logged = infoLog.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(logged).toContain('1 檔今天沒有收盤價')
    expect(logged).not.toContain('2454')

    process.env.CRON_SECRET = 'secret'
    const handlerStore = fakeEvidenceStore()
    const markCronSuccessImpl = vi.fn(async () => {})
    const markCronFailureImpl = vi.fn(async () => {})
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    const trackedStocks = CODES_20.map((code) => ({ code, name: `Stock${code}`, type: '股票' }))
    await handleCollectClose(req, res, {
      trackedResult: {
        source: 'unit-test',
        activePortfolioIds: ['me'],
        acquisition: { me: { state: 'live' } },
        records: [{ portfolioId: 'me', trackedStocks }],
      },
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        payload.prices['2454'].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
      writeSnapshotCreateOnly: vi.fn(async (_date, payload) => ({
        outcome: 'sealed',
        sourceRecordHash: hashRecord(payload),
      })),
      pruneSnapshots: async () => ({ deleted: [] }),
      now: NOW,
      loadActivePortfolioIds: async () => ['me'],
      loadPortfolioHoldings: async () => CODES_20.map((code) => ({ code, qty: 1 })),
      sealEvidence: handlerStore.sealEvidenceImpl,
      readEvidence: handlerStore.readEvidenceImpl,
      markCronSuccessImpl,
      markCronFailureImpl,
      notifyAlertImpl: vi.fn(async () => ({ ok: true })),
      logger: { info() {}, warn() {}, error() {} },
    })
    delete process.env.CRON_SECRET
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ status: 'ok', priceCount: 19, noDataSkips: 1 })
    expect(markCronSuccessImpl).toHaveBeenCalledTimes(1)
    expect(markCronFailureImpl).not.toHaveBeenCalled()
  })

  it('20 codes with 10 off-date (exact half) still writes 10 prices', async () => {
    const store = fakeEvidenceStore()
    const offCodes = CODES_20.slice(10)
    const options = universeOptions(store, CODES_20, {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        for (const code of offCodes) payload.prices[code].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(summary.priceCount).toBe(10)
    expect(summary.noDataSkips).toBe(10)
    expect([...summary.noDataSkipCodes].sort()).toEqual([...offCodes].sort())
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
    const written = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(Object.keys(written.prices)).toHaveLength(10)
  })

  it('20 codes with 11 off-date (> half) rejects with economic_date_mismatch and writes nothing', async () => {
    const store = fakeEvidenceStore()
    const offCodes = CODES_20.slice(9)
    const options = universeOptions(store, CODES_20, {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        for (const code of offCodes) payload.prices[code].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: { degradedReason: 'economic_date_mismatch' },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('20 codes with 8 off-date + 3 pre-existing noDataSkips (11/20 not today) rejects with economic_date_mismatch', async () => {
    const store = fakeEvidenceStore()
    const preSkip = CODES_20.slice(0, 3)
    const offCodes = CODES_20.slice(3, 11)
    const okCodes = CODES_20.slice(11)
    const options = universeOptions(store, CODES_20, {
      runCollector: vi.fn(async () => {
        const payload = pricePayload([...offCodes, ...okCodes])
        payload.errors = preSkip.map((code) => ({
          code,
          stage: 'kbars',
          reason: 'no_data',
          message: 'no data',
        }))
        for (const code of offCodes) payload.prices[code].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: { degradedReason: 'economic_date_mismatch' },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('1 holding and it is suspended (off-date) rejects with economic_date_mismatch and writes nothing', async () => {
    const store = fakeEvidenceStore()
    const options = universeOptions(store, ['2330'], {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        payload.prices['2330'].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'economic_date_mismatch',
      summary: { degradedReason: 'economic_date_mismatch' },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('suspended stock already in noDataSkipCodes is deduplicated (count stays 1)', async () => {
    const store = fakeEvidenceStore()
    const options = universeOptions(store, CODES_20, {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        payload.errors = [{ code: '2454', stage: 'kbars', reason: 'no_data', message: 'no data' }]
        payload.prices['2454'].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    const summary = await collectClosePrices(options)
    expect(summary).toMatchObject({
      status: 'ok',
      priceCount: 19,
      noDataSkips: 1,
      noDataSkipCodes: ['2454'],
    })
    const written = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(written.meta.noDataSkips).toBe(1)
    expect(written.meta.noDataSkipCodes).toEqual(['2454'])
  })

  it('malformed row carrying an off-date ts still rejects as collector_bug with zero writes', async () => {
    const store = fakeEvidenceStore()
    const options = universeOptions(store, ['2330', '2454'], {
      runCollector: vi.fn(async () => ({
        date: T,
        asOf: `${T}T13:30:00+08:00`,
        prices: {
          2330: { close: 100, ts: `${T}T13:30:00+08:00`, exchange: 'TSE' },
          2454: { close: Number.NaN, ts: `${T_MINUS_1}T13:30:00+08:00`, exchange: 'TSE' },
        },
        errors: [],
      })),
    })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: COLLECTOR_BUG,
      summary: { degradedReason: COLLECTOR_BUG },
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('excludes skippedNonEquity instruments from the over-half denominator', async () => {
    const warrants = Array.from({ length: 10 }, (_, i) => ({
      code: `70520${i}`,
      name: `Warrant${i}`,
      type: '權證',
    }))

    // 2 equities + 10 warrants, 1 equity missing -> 1/2 (exact half) writes 1 price
    const storeHalf = fakeEvidenceStore()
    const halfOptions = baseOptions(
      storeHalf,
      {
        me: [
          { code: '2330', qty: 1 },
          { code: '2454', qty: 1 },
        ],
      },
      {
        loadActivePortfolioIdsImpl: vi.fn(async () => ['me']),
        trackedResult: {
          source: 'unit-test',
          activePortfolioIds: ['me'],
          acquisition: { me: { state: 'live' } },
          records: [
            {
              portfolioId: 'me',
              trackedStocks: [
                { code: '2330', name: 'Stock2330', type: '股票' },
                { code: '2454', name: 'Stock2454', type: '股票' },
                ...warrants,
              ],
            },
          ],
        },
        runCollector: vi.fn(async () => {
          const payload = pricePayload(['2330'])
          payload.errors = [{ code: '2454', stage: 'kbars', reason: 'no_data', message: 'none' }]
          return payload
        }),
      }
    )
    const halfSummary = await collectClosePrices(halfOptions)
    expect(halfSummary).toMatchObject({
      status: 'ok',
      skippedNonEquity: 10,
      total: 2,
      priceCount: 1,
    })
    expect(halfOptions.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)

    // 3 equities + 10 warrants, 2 equities missing -> 2/3 (> half, not 2/13) rejects
    const storeOver = fakeEvidenceStore()
    const overOptions = baseOptions(
      storeOver,
      {
        me: [
          { code: '2330', qty: 1 },
          { code: '2454', qty: 1 },
          { code: '2317', qty: 1 },
        ],
      },
      {
        loadActivePortfolioIdsImpl: vi.fn(async () => ['me']),
        trackedResult: {
          source: 'unit-test',
          activePortfolioIds: ['me'],
          acquisition: { me: { state: 'live' } },
          records: [
            {
              portfolioId: 'me',
              trackedStocks: [
                { code: '2330', name: 'Stock2330', type: '股票' },
                { code: '2454', name: 'Stock2454', type: '股票' },
                { code: '2317', name: 'Stock2317', type: '股票' },
                ...warrants,
              ],
            },
          ],
        },
        runCollector: vi.fn(async () => {
          const payload = pricePayload(['2330'])
          payload.errors = [
            { code: '2454', stage: 'kbars', reason: 'no_data', message: 'none' },
            { code: '2317', stage: 'kbars', reason: 'no_data', message: 'none' },
          ]
          return payload
        }),
      }
    )
    await expect(collectClosePrices(overOptions)).rejects.toMatchObject({
      reason: 'too_many_missing_prices',
      summary: { degradedReason: 'too_many_missing_prices' },
    })
    expect(overOptions.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('over-half rejections omit stock codes from both error.message and error.summary', async () => {
    const offCodes = CODES_20.slice(9)
    const storeOff = fakeEvidenceStore()
    const offOptions = universeOptions(storeOff, CODES_20, {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        for (const code of offCodes) payload.prices[code].ts = `${T_MINUS_1}T13:30:00+08:00`
        return payload
      }),
    })
    let offErr = null
    try {
      await collectClosePrices(offOptions)
    } catch (error) {
      offErr = error
    }
    expect(offErr?.reason).toBe('economic_date_mismatch')
    const offText = `${offErr?.message}\n${JSON.stringify(offErr?.summary)}`
    for (const code of CODES_20) expect(offText).not.toContain(code)

    const storeMissing = fakeEvidenceStore()
    const missingOptions = universeOptions(storeMissing, CODES_20, {
      runCollector: vi.fn(async () => {
        const payload = pricePayload(CODES_20.slice(0, 9))
        payload.errors = offCodes.map((code) => ({
          code,
          stage: 'kbars',
          reason: 'no_data',
          message: 'none',
        }))
        return payload
      }),
    })
    let missingErr = null
    try {
      await collectClosePrices(missingOptions)
    } catch (error) {
      missingErr = error
    }
    expect(missingErr?.reason).toBe('too_many_missing_prices')
    const missingText = `${missingErr?.message}\n${JSON.stringify(missingErr?.summary)}`
    for (const code of CODES_20) expect(missingText).not.toContain(code)
  })

  it('rowMarketDate classifies timestamps by Asia/Taipei calendar day across UTC midnight', async () => {
    expect(rowMarketDate('2026-09-08T15:59:59.000Z')).toBe('2026-09-08')
    expect(rowMarketDate('2026-09-08T16:00:00.000Z')).toBe('2026-09-09')
    expect(rowMarketDate('2026-09-08T16:30:00.000Z')).toBe('2026-09-09')
    expect(rowMarketDate('2026-09-09T15:59:59.000Z')).toBe('2026-09-09')
    expect(rowMarketDate('2026-09-09T16:30:00.000Z')).toBe('2026-09-10')

    const store = fakeEvidenceStore()
    const options = universeOptions(store, ['2330', '2317', '2454'], {
      runCollector: vi.fn(async (codes) => {
        const payload = pricePayload(codes)
        // UTC 2026-09-08 16:30 is already Taipei 2026-09-09 00:30 -> must stay on-date.
        payload.prices['2330'].ts = '2026-09-08T16:30:00.000Z'
        // UTC 2026-09-09 16:30 is already Taipei 2026-09-10 00:30 -> must be stripped as off-date.
        payload.prices['2454'].ts = '2026-09-09T16:30:00.000Z'
        return payload
      }),
    })
    const summary = await collectClosePrices(options)
    expect(summary).toMatchObject({
      status: 'ok',
      priceCount: 2,
      noDataSkips: 1,
      noDataSkipCodes: ['2454'],
    })
    const written = options.writeSnapshotCreateOnly.mock.calls[0][1]
    expect(Object.keys(written.prices).sort()).toEqual(['2317', '2330'])
    expect(written.prices['2454']).toBeUndefined()
  })

  it('handleCollectClose logs only reason and counts on failure (no raw error objects or stock codes)', async () => {
    const offCodes = CODES_20.slice(9)
    const errorLog = vi.fn()
    const store = fakeEvidenceStore()
    process.env.CRON_SECRET = 'secret'
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer secret', host: '127.0.0.1:3000' },
      url: '/api/cron/collect-close',
    }
    const res = {
      statusCode: 0,
      headers: {},
      setHeader(k, v) {
        this.headers[k] = v
      },
      status(code) {
        this.statusCode = code
        return this
      },
      json(payload) {
        this.payload = payload
        return this
      },
      end() {},
    }
    try {
      await handleCollectClose(req, res, {
        now: NOW,
        trackedResult: {
          source: 'unit-test',
          activePortfolioIds: ['me'],
          acquisition: { me: { state: 'live' } },
          records: [
            {
              portfolioId: 'me',
              trackedStocks: CODES_20.map((code) => ({ code, name: `Stock${code}`, type: '股票' })),
            },
          ],
        },
        loadActivePortfolioIds: async () => ['me'],
        loadPortfolioHoldings: async () => CODES_20.map((code) => ({ code, qty: 1 })),
        sealEvidence: store.sealEvidenceImpl,
        readEvidence: store.readEvidenceImpl,
        runCollector: vi.fn(async (codes) => {
          const payload = pricePayload(codes)
          for (const code of offCodes) payload.prices[code].ts = `${T_MINUS_1}T13:30:00+08:00`
          return payload
        }),
        writeSnapshotCreateOnly: vi.fn(),
        pruneSnapshots: async () => ({ deleted: [] }),
        markCronSuccessImpl: async () => {},
        markCronFailureImpl: async () => {},
        notifyAlertImpl: async () => ({ ok: true }),
        logger: { info() {}, warn() {}, error: errorLog },
      })
    } finally {
      delete process.env.CRON_SECRET
    }
    expect(errorLog).toHaveBeenCalled()
    for (const args of errorLog.mock.calls) {
      for (const arg of args) {
        expect(typeof arg).toBe('string')
        for (const code of CODES_20) expect(arg).not.toContain(code)
      }
    }
    const logged = errorLog.mock.calls.flat().join('\n')
    expect(logged).toContain('reason=economic_date_mismatch')
    expect(logged).toContain('offDateCount=11')
  })
})

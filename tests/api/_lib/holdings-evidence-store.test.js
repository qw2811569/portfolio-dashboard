// @ts-check
/**
 * holdings-evidence store (PR-HPI-1, docs/decisions/2026-09-09-holdings-price-index.md §2.1).
 * The remote GCS lane is exercised through the REAL hybrid store with the GCS
 * generation-guarded write and versioned read injected: a fake object store that
 * refuses `ifGenerationMatch: 0` with a 412 when the key exists, exactly like GCS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EVIDENCE_STORE_NOT_REMOTE,
  HOLDINGS_EVIDENCE_INVALID,
  __resetHoldingsEvidenceStoreForTest,
  assertHoldingsEvidencePayload,
  assertHoldingsEvidenceSupersession,
  buildHoldingsEvidencePayload,
  canonicalizeHoldingsRows,
  createHoldingsEvidenceStore,
  getHoldingsEvidenceKey,
  getHoldingsEvidenceSupersessionKey,
  hashRecord,
  jcsStringify,
  parseLotQuantity,
  readHoldingsEvidence,
  readHoldingsEvidenceSupersession,
  sealHoldingsEvidence,
  writeHoldingsEvidenceSupersession,
} from '../../../api/_lib/holdings-evidence-store.js'

const GCS_POLICY = Object.freeze({ primary: 'gcs', shadowRead: false, shadowWrite: false })
const SHA = 'a'.repeat(64)

/** A generation-guarded fake of the GCS object store. */
function createFakeGcs() {
  /** @type {Map<string, { body: string, generation: number }>} */
  const objects = new Map()
  let nextGeneration = 1000
  const writes = []
  return {
    objects,
    writes,
    gcsWriteIfGenerationImpl: vi.fn(async (bucket, key, body, expectedGeneration) => {
      writes.push({ bucket, key, expectedGeneration })
      const existing = objects.get(key)
      const current = existing ? existing.generation : 0
      if (Number(expectedGeneration) !== current) {
        const error = new Error(
          `precondition failed for ${key}: expected ${expectedGeneration}, have ${current}`
        )
        error.code = 412
        throw error
      }
      nextGeneration += 1
      objects.set(key, { body: String(body), generation: nextGeneration })
      return { generation: nextGeneration }
    }),
    gcsReadWithVersionImpl: vi.fn(async (bucket, key) => {
      const existing = objects.get(key)
      if (!existing) return null
      return { body: Buffer.from(existing.body), generation: existing.generation }
    }),
  }
}

function options(gcs, extra = {}) {
  return {
    storagePolicyOverride: GCS_POLICY,
    gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl,
    gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
    ...extra,
  }
}

function payload(overrides = {}) {
  return buildHoldingsEvidencePayload({
    portfolioId: 'p1',
    economicDate: '2026-09-09',
    sealedAt: '2026-09-09T14:00:05.000Z',
    runId: '2026-09-09-run',
    sourceKind: 'brain',
    sourceSha256: SHA,
    rows: [
      { code: '0050', qty: '2000' },
      { code: '2330', qty: '1000' },
    ],
    ...overrides,
  })
}

describe('holdings-evidence · lot grammar and canonicalization (§2.1 v7)', () => {
  it.each([
    [Number.MAX_SAFE_INTEGER, true, String(Number.MAX_SAFE_INTEGER)],
    [Number.MAX_SAFE_INTEGER + 1, false, null],
    [String(Number.MAX_SAFE_INTEGER + 1), true, '9007199254740992'],
    ['1000.0', true, '1000'],
    ['000500', true, '500'],
    ['1e3', false, null],
    [-1, false, null],
    [1.5, false, null],
    ['1000.5', false, null],
    [0, false, null],
    ['0', false, null],
    [null, false, null],
    [undefined, false, null],
    [true, false, null],
    // Codex R2 on #1125: the RAW string must match the grammar — no trim, no width folding
    [' 1000 ', false, null],
    ['1000\n', false, null],
    ['１０００', false, null],
    ['1000n', false, null],
    ['+1000', false, null],
  ])('qty %j → ok=%s', (qty, ok, canonical) => {
    const parsed = parseLotQuantity(qty)
    expect(parsed.ok).toBe(ok)
    if (ok && parsed.ok) expect(parsed.qty.toString(10)).toBe(canonical)
  })

  it('a BigInt qty is refused as an unsupported type (the number lane is Number, the string lane is text)', () => {
    expect(parseLotQuantity(1000n)).toEqual({ ok: false, why: 'unsupported qty type bigint' })
  })

  it('merges lots per code with BigInt, sorts bytewise and emits decimal strings', () => {
    const result = canonicalizeHoldingsRows([
      { code: '2330', qty: 1000 },
      { code: '0050', qty: '2000.0' },
      { code: '2330', qty: '000500' },
      { code: '00878', quantity: String(Number.MAX_SAFE_INTEGER + 1) },
      { code: '00878', qty: 1 },
    ])
    expect(result).toEqual({
      ok: true,
      rows: [
        { code: '0050', qty: '2000' },
        { code: '00878', qty: '9007199254740993' },
        { code: '2330', qty: '1500' },
      ],
    })
  })

  it.each([
    ['not an array', null],
    ['a lot that is not an object', ['2330']],
    ['an empty code', [{ code: ' ', qty: 1 }]],
    ['a fractional number qty', [{ code: '2330', qty: 1.5 }]],
    ['an exponent string qty', [{ code: '2330', qty: '1e3' }]],
    ['a negative qty', [{ code: '2330', qty: -1 }]],
    ['an unsafe number qty', [{ code: '2330', qty: Number.MAX_SAFE_INTEGER + 1 }]],
    [
      'one bad lot among good ones',
      [
        { code: '0050', qty: 1 },
        { code: '2330', qty: '0' },
      ],
    ],
  ])('the whole portfolio is invalid on %s', (_label, lots) => {
    const result = canonicalizeHoldingsRows(lots)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toBe(HOLDINGS_EVIDENCE_INVALID)
  })
})

describe('holdings-evidence · exact payloads, keys and hashing', () => {
  it('JCS: sorted keys, no whitespace, integers and strings verbatim', () => {
    expect(jcsStringify({ b: 1, a: ['x', { d: 2, c: '3' }], n: null })).toBe(
      '{"a":["x",{"c":"3","d":2}],"b":1,"n":null}'
    )
    expect(hashRecord({ a: 1 })).toBe(hashRecord({ a: 1 }))
    expect(hashRecord({ a: 1 })).not.toBe(hashRecord({ a: 2 }))
  })

  it.each([
    ['an extra key', { extra: 1 }],
    ['a wrong schemaVersion', { schemaVersion: 2 }],
    ['a bad date', { economicDate: '2026/09/09' }],
    ['an unknown sourceKind', { sourceKind: 'seed' }],
    ['a short sha', { sourceSha256: 'abc' }],
    [
      'unsorted rows',
      {
        rows: [
          { code: '2330', qty: '1' },
          { code: '0050', qty: '1' },
        ],
      },
    ],
    [
      'duplicate rows',
      {
        rows: [
          { code: '2330', qty: '1' },
          { code: '2330', qty: '1' },
        ],
      },
    ],
    ['a non-canonical qty', { rows: [{ code: '2330', qty: '01' }] }],
    ['a numeric qty', { rows: [{ code: '2330', qty: 1 }] }],
    ['a row with an extra key', { rows: [{ code: '2330', qty: '1', lot: 1 }] }],
  ])('rejects %s', (_label, overrides) => {
    expect(() => assertHoldingsEvidencePayload({ ...payload(), ...overrides })).toThrow(
      /holdings-evidence/u
    )
  })

  it('rejects a missing key', () => {
    const { runId, ...rest } = payload()
    void runId
    expect(() => assertHoldingsEvidencePayload(rest)).toThrow(/keys must be exactly/u)
  })

  it.each(['a/b', '..', 'a..b', ' p1', 'p1 ', '', 'a\\b'])(
    'refuses portfolio id %j in a key',
    (pid) => {
      expect(() => getHoldingsEvidenceKey(pid, '2026-09-09')).toThrow(/portfolioId/u)
      expect(() => getHoldingsEvidenceSupersessionKey(pid, '2026-09-09')).toThrow(/portfolioId/u)
    }
  )

  it('builds the two key shapes', () => {
    expect(getHoldingsEvidenceKey('p1', '2026-09-09')).toBe(
      'holdings-evidence/portfolios/p1/2026-09-09.json'
    )
    expect(getHoldingsEvidenceSupersessionKey('p1', '2026-09-09')).toBe(
      'holdings-evidence/portfolios/p1/supersessions/2026-09-09.json'
    )
  })
})

describe('holdings-evidence · the remote-only invariant holds per OPERATION, not only at construction (Codex R4 on #1125)', () => {
  const supersession = {
    schemaVersion: 1,
    portfolioId: 'p1',
    economicDate: '2026-09-09',
    sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
    supersededSha256: SHA,
    reason: 'wrong lot import',
    createdBy: 'operator',
    createdAt: '2026-09-10T01:00:00.000Z',
  }
  it.each([
    ['a local primary', { primary: 'local', shadowRead: false, shadowWrite: false }],
    ['a vercel primary', { primary: 'vercel', shadowRead: false, shadowWrite: false }],
    // (an override WITHOUT a primary normalises to the keyspace fallback `gcs` — not a bypass)
  ])(
    'seal / read / supersession read / supersession write refuse a per-call override to %s and touch no backend',
    async (_label, override) => {
      const gcs = createFakeGcs()
      const opts = options(gcs, { storagePolicyOverride: override })
      const notRemote = expect.objectContaining({ code: EVIDENCE_STORE_NOT_REMOTE })
      await expect(sealHoldingsEvidence(payload(), opts)).rejects.toEqual(notRemote)
      await expect(readHoldingsEvidence('p1', '2026-09-09', opts)).rejects.toEqual(notRemote)
      await expect(readHoldingsEvidenceSupersession('p1', '2026-09-09', opts)).rejects.toEqual(
        notRemote
      )
      await expect(writeHoldingsEvidenceSupersession(supersession, opts)).rejects.toEqual(notRemote)
      expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
      expect(gcs.gcsReadWithVersionImpl).not.toHaveBeenCalled()
    }
  )

  it('a store that cannot report its effective policy is refused too (unknown is not remote)', async () => {
    const mute = { writeIfVersion: vi.fn(), readWithVersion: vi.fn() }
    await expect(sealHoldingsEvidence(payload(), { store: mute })).rejects.toEqual(
      expect.objectContaining({ code: EVIDENCE_STORE_NOT_REMOTE })
    )
    expect(mute.writeIfVersion).not.toHaveBeenCalled()
  })

  // positive control: every seal / read / supersession case above this block runs with the
  // gcs override and is the proof the guard lets a gcs primary through
})

describe('holdings-evidence · store construction refuses anything but remote authority on gcs', () => {
  it.each([
    ['authoritySource local', { authoritySource: 'local' }],
    ['a vercel primary', { env: { STORAGE_PRIMARY_HOLDINGS_EVIDENCE: 'vercel' } }],
    ['a local primary', { env: { STORAGE_PRIMARY_HOLDINGS_EVIDENCE: 'local' } }],
  ])('throws evidence_store_not_remote on %s', (_label, opts) => {
    expect(() => createHoldingsEvidenceStore(opts)).toThrow(
      expect.objectContaining({
        code: EVIDENCE_STORE_NOT_REMOTE,
        reason: EVIDENCE_STORE_NOT_REMOTE,
      })
    )
  })

  it('builds with an unset or gcs primary', () => {
    expect(createHoldingsEvidenceStore({ env: {} })).toBeTruthy()
    expect(
      createHoldingsEvidenceStore({ env: { STORAGE_PRIMARY_HOLDINGS_EVIDENCE: 'gcs' } })
    ).toBeTruthy()
  })
})

describe('holdings-evidence · create-only seal through the real hybrid store (injected GCS)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    __resetHoldingsEvidenceStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    __resetHoldingsEvidenceStoreForTest()
  })

  it('sealed: first create asks for generation 0, returns the new generation and the record hash', async () => {
    const gcs = createFakeGcs()
    const p = payload()
    const result = await sealHoldingsEvidence(p, options(gcs))
    expect(result).toEqual({
      outcome: 'sealed',
      sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
      sourceRecordHash: hashRecord(p),
      existingSourceRecordHash: null,
      attemptedSourceRecordHash: hashRecord(p),
      versionToken: '1001',
      rows: p.rows,
    })
    expect(gcs.writes).toEqual([
      {
        bucket: 'jcv-test-private',
        key: 'holdings-evidence/portfolios/p1/2026-09-09.json',
        expectedGeneration: 0,
      },
    ])
    const read = await readHoldingsEvidence('p1', '2026-09-09', options(gcs))
    expect(read?.payload).toEqual(p)
    expect(read?.sourceRecordHash).toBe(hashRecord(p))
    expect(read?.versionToken).toBe('1001')
  })

  it('sealed_noop: a second seal with the same rows is refused by the 412 precondition and reported as a noop, first-sealed untouched', async () => {
    const gcs = createFakeGcs()
    const first = payload({ sealedAt: '2026-09-09T14:00:05.000Z', runId: 'run-a' })
    const second = payload({ sealedAt: '2026-09-09T14:07:00.000Z', runId: 'run-b' })
    await sealHoldingsEvidence(first, options(gcs))
    const result = await sealHoldingsEvidence(second, options(gcs))
    expect(result.outcome).toBe('sealed_noop')
    expect(result.existingSourceRecordHash).toBe(hashRecord(first))
    expect(result.attemptedSourceRecordHash).toBe(hashRecord(second))
    expect(result.sourceRecordHash).toBe(hashRecord(first))
    expect(gcs.writes.map((w) => w.expectedGeneration)).toEqual([0, 0])
    expect(gcs.objects.get(result.sourceKey)?.generation).toBe(1001)
    expect((await readHoldingsEvidence('p1', '2026-09-09', options(gcs)))?.payload).toEqual(first)
  })

  it('sealed_conflict: different rows on the same day — first-sealed stays canonical, both hashes reported, nothing written', async () => {
    const gcs = createFakeGcs()
    const first = payload()
    const second = payload({ rows: [{ code: '2330', qty: '999' }] })
    await sealHoldingsEvidence(first, options(gcs))
    const result = await sealHoldingsEvidence(second, options(gcs))
    expect(result).toEqual({
      outcome: 'sealed_conflict',
      sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
      sourceRecordHash: hashRecord(first),
      existingSourceRecordHash: hashRecord(first),
      attemptedSourceRecordHash: hashRecord(second),
      versionToken: '1001',
      rows: first.rows,
    })
    expect(gcs.objects.size).toBe(1)
    expect((await readHoldingsEvidence('p1', '2026-09-09', options(gcs)))?.payload).toEqual(first)
  })

  it('a GCS 412 raised by a concurrent writer between the check and the create is a conflict, not a retry-overwrite', async () => {
    const gcs = createFakeGcs()
    const mine = payload()
    const theirs = payload({ rows: [{ code: '0050', qty: '1' }], runId: 'other-writer' })
    // the other writer lands first, at the object store level
    gcs.objects.set('holdings-evidence/portfolios/p1/2026-09-09.json', {
      body: JSON.stringify(theirs),
      generation: 77,
    })
    const result = await sealHoldingsEvidence(mine, options(gcs))
    expect(gcs.gcsWriteIfGenerationImpl).toHaveBeenCalledTimes(1)
    expect(result.outcome).toBe('sealed_conflict')
    expect(result.existingSourceRecordHash).toBe(hashRecord(theirs))
    expect(result.versionToken).toBe('77')
    expect(gcs.objects.get(result.sourceKey)?.generation).toBe(77)
  })

  it('a non-precondition write error propagates unchanged', async () => {
    const gcs = createFakeGcs()
    gcs.gcsWriteIfGenerationImpl.mockRejectedValueOnce(
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' })
    )
    await expect(sealHoldingsEvidence(payload(), options(gcs))).rejects.toMatchObject({
      code: 'ECONNRESET',
    })
  })

  it('an invalid payload never reaches the store', async () => {
    const gcs = createFakeGcs()
    await expect(sealHoldingsEvidence({ ...payload(), extra: 1 }, options(gcs))).rejects.toThrow(
      /keys must be exactly/u
    )
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('reads null for a day that was never sealed', async () => {
    const gcs = createFakeGcs()
    expect(await readHoldingsEvidence('p1', '2026-09-08', options(gcs))).toBeNull()
  })
})

describe('holdings-evidence · supersession lane (§2.1 v9/v10)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    __resetHoldingsEvidenceStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    __resetHoldingsEvidenceStoreForTest()
  })

  function record(overrides = {}) {
    return {
      schemaVersion: 1,
      portfolioId: 'p1',
      economicDate: '2026-09-09',
      sourceKey: 'holdings-evidence/portfolios/p1/2026-09-09.json',
      supersededSha256: SHA,
      reason: 'wrong lot import',
      createdBy: 'operator',
      createdAt: '2026-09-10T01:00:00.000Z',
      ...overrides,
    }
  }

  it.each([
    ['an extra key', { extra: 1 }],
    [
      'a sourceKey naming another day',
      { sourceKey: 'holdings-evidence/portfolios/p1/2026-09-08.json' },
    ],
    ['an empty reason', { reason: ' ' }],
    ['a short hash', { supersededSha256: 'abc' }],
  ])('the exact record rejects %s', (_label, overrides) => {
    expect(() => assertHoldingsEvidenceSupersession(record(overrides))).toThrow(
      /holdings-evidence/u
    )
  })

  it('binds the hash: a record whose supersededSha256 is not the sealed evidence hash is refused, nothing written', async () => {
    const gcs = createFakeGcs()
    await sealHoldingsEvidence(payload(), options(gcs))
    await expect(
      writeHoldingsEvidenceSupersession(record({ supersededSha256: 'b'.repeat(64) }), options(gcs))
    ).rejects.toMatchObject({
      code: 'SUPERSESSION_HASH_MISMATCH',
    })
    expect(gcs.objects.size).toBe(1)
  })

  it('refuses to supersede a day with no sealed evidence', async () => {
    const gcs = createFakeGcs()
    await expect(writeHoldingsEvidenceSupersession(record(), options(gcs))).rejects.toThrow(
      /no evidence sealed/u
    )
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
  })

  it('writes the supersession create-only next to the evidence it supersedes, then reads it back; a second write is exists', async () => {
    const gcs = createFakeGcs()
    const sealed = await sealHoldingsEvidence(payload(), options(gcs))
    const rec = record({ supersededSha256: sealed.sourceRecordHash })
    const written = await writeHoldingsEvidenceSupersession(rec, options(gcs))
    expect(written.outcome).toBe('written')
    expect(written.sourceKey).toBe('holdings-evidence/portfolios/p1/supersessions/2026-09-09.json')
    const read = await readHoldingsEvidenceSupersession('p1', '2026-09-09', options(gcs))
    expect(read?.record).toEqual(rec)
    const again = await writeHoldingsEvidenceSupersession(
      { ...rec, reason: 'second attempt' },
      options(gcs)
    )
    expect(again.outcome).toBe('exists')
    expect(gcs.objects.size).toBe(2)
    expect(
      (await readHoldingsEvidenceSupersession('p1', '2026-09-09', options(gcs)))?.record
    ).toEqual(rec)
  })
})

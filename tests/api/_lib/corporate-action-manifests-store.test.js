// @ts-check
/**
 * corporate-action manifests store (PR-HPI-2, decision §2.4 v20): content-addressed raw
 * evidence, immutable versioned aggregate manifests, a CAS head that only locates the
 * current version. The GCS lane is exercised through the REAL hybrid store with a
 * generation-guarded fake object store (412 on `ifGenerationMatch` mismatch), like the
 * holdings-evidence tests.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'

// External hygiene tooth (Codex R17 M9): the temp-dir isolation above has no witness of its own — a green
// suite says nothing about the repo `data/` — so count the repo local copy before and after and demand
// it unchanged (no rm: an assertion, never a cleanup of a fixed repo path).
const repoLocalCopy = path.join(process.cwd(), 'data', 'corporate-actions')
const countRepoLocalCopy = () => {
  if (!existsSync(repoLocalCopy)) return -1
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((n, entry) => n + (entry.isDirectory() ? walk(path.join(dir, entry.name)) : 1), 0)
  return walk(repoLocalCopy)
}
let repoLocalCopyBefore = null
beforeAll(() => {
  repoLocalCopyBefore = countRepoLocalCopy()
})
afterAll(() => {
  expect(countRepoLocalCopy(), 'the suite must not write the hybrid store local copy into the repo data/').toBe(repoLocalCopyBefore)
})
import {
  MANIFEST_HEAD_CONFLICT,
  MANIFEST_INVALID,
  MANIFEST_RAW_MISSING,
  MANIFEST_REPLAY_MISMATCH,
  MANIFEST_STORE_NOT_REMOTE,
  RAW_OBJECT_HASH_MISMATCH,
  RAW_OBJECT_INVALID,
  QUANTITY_ACTION_FAMILIES,
  __resetCorporateActionManifestsStoreForTest,
  assertManifest,
  buildRawObject,
  createCorporateActionManifestsStore,
  getManifestHeadKey,
  getManifestVersionKey,
  getRawObjectKey,
  hashRecord,
  publishManifest,
  putRawObject,
  parseManifestVersionKey,
  readManifestHead,
  readManifestVersion,
  readRawObject,
  sha256Hex,
  sortCoverages,
} from '../../../api/_lib/corporate-action-manifests-store.js'

const GCS_POLICY = Object.freeze({ primary: 'gcs', shadowRead: false, shadowWrite: false })

function createFakeGcs() {
  /** @type {Map<string, { body: string, generation: number }>} */
  const objects = new Map()
  let nextGeneration = 1000
  const writes = []
  return {
    objects,
    writes,
    gcsWriteIfGenerationImpl: vi.fn(async (bucket, key, body, expectedGeneration) => {
      writes.push({ key, expectedGeneration })
      const existing = objects.get(key)
      const current = existing ? existing.generation : 0
      if (Number(expectedGeneration) !== current) {
        const error = new Error(`precondition failed for ${key}: expected ${expectedGeneration}, have ${current}`)
        // @ts-ignore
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
    // the store demands a replay; these tests exercise the store, the quantity module supplies the real one
    replayCoverage: () => ({ ok: true }),
    ...extra,
  }
}

const LOCATOR = Object.freeze({ market: 'twse', code: '2330', periodStart: '2026-09-09', periodEnd: '2026-09-10', source: 'official' })

function coverage(rawKey, overrides = {}) {
  return {
    family: 'stockDividend',
    endpointOrDataset: 'TWT49U',
    requestRange: { start: '2026-09-09', end: '2026-09-10' },
    echoedRange: { start: '2026-09-09', end: '2026-09-10' },
    schemaFingerprint: 'fields:資料日期,股票代號,股票名稱',
    filterRule: 'code=2330 family=stockDividend effectiveDate∈(2026-09-09,2026-09-10]',
    coverageObjectKey: rawKey,
    rawObjectKeys: [],
    orderedRowHashes: [],
    zeroEventAssertion: true,
    ...overrides,
  }
}

function manifest(rawKey, overrides = {}) {
  return {
    ...LOCATOR,
    manifestVersion: 1,
    coverages: sortCoverages([
      coverage(rawKey, { family: 'parValueChange', endpointOrDataset: 'TWTB8U' }),
      coverage(rawKey),
      coverage(rawKey, { family: 'capitalReduction', endpointOrDataset: 'TWTAUU' }),
    ]),
    ...overrides,
  }
}

describe('corporate-action manifests · raw objects (content-addressed, create-only)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'manifests-store-')) // the hybrid store's local copy, never the repo data/
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR) rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true }) // guard: the hygiene afterAll, not a TypeError here, is what catches a dropped isolation
    delete process.env.STORAGE_LOCAL_DATA_DIR
    vi.restoreAllMocks()
  })

  it('keys a raw object by the sha256 of its body and refuses a foreign hash / empty body / unknown content type', () => {
    const raw = buildRawObject('{"stat":"OK"}', { contentType: 'json' })
    expect(raw.sha256).toBe(sha256Hex('{"stat":"OK"}'))
    expect(getRawObjectKey(raw.sha256)).toBe(`corporate-action-raw/${raw.sha256}.json`)
    expect(() => getRawObjectKey('abc')).toThrow(expect.objectContaining({ code: RAW_OBJECT_INVALID }))
    expect(() => buildRawObject('', { contentType: 'json' })).toThrow(expect.objectContaining({ code: RAW_OBJECT_INVALID }))
    expect(() => buildRawObject('x', { contentType: 'csv' })).toThrow(expect.objectContaining({ code: RAW_OBJECT_INVALID }))
  })

  it('stores once, reads back hash-verified, and treats the same bytes as a noop (exists)', async () => {
    const gcs = createFakeGcs()
    const raw = buildRawObject('<table>1773</table>', { contentType: 'html' })
    const first = await putRawObject(raw, options(gcs))
    expect(first).toEqual({ outcome: 'created', key: getRawObjectKey(raw.sha256), sha256: raw.sha256 })
    const second = await putRawObject(raw, options(gcs))
    expect(second.outcome).toBe('exists')
    expect(gcs.writes.map((w) => w.expectedGeneration)).toEqual([0, 0]) // both create-only attempts
    const stored = await readRawObject(raw.sha256, options(gcs))
    expect(stored?.body).toBe('<table>1773</table>')
  })

  it('a stored object whose body no longer matches its key is a hash mismatch, not a value', async () => {
    const gcs = createFakeGcs()
    const raw = buildRawObject('abc', { contentType: 'json' })
    await putRawObject(raw, options(gcs))
    // tamper the stored bytes under the same key
    gcs.objects.set(getRawObjectKey(raw.sha256), { body: JSON.stringify({ sha256: raw.sha256, contentType: 'json', body: 'abd' }), generation: 5 })
    await expect(readRawObject(raw.sha256, options(gcs))).rejects.toMatchObject({ code: RAW_OBJECT_HASH_MISMATCH })
  })

  it('refuses a non-remote store at construction and a non-gcs effective primary per operation', () => {
    expect(() => createCorporateActionManifestsStore({ authoritySource: 'local' })).toThrow(expect.objectContaining({ code: MANIFEST_STORE_NOT_REMOTE }))
    expect(() => createCorporateActionManifestsStore({ env: { STORAGE_PRIMARY_CORPORATE_ACTION_MANIFESTS: 'local' } })).toThrow(expect.objectContaining({ code: MANIFEST_STORE_NOT_REMOTE }))
    const gcs = createFakeGcs()
    return expect(readRawObject('a'.repeat(64), options(gcs, { storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false } }))).rejects.toMatchObject({ code: MANIFEST_STORE_NOT_REMOTE })
  })
})

describe('corporate-action manifests · exact v20 schema', () => {
  const RAW = getRawObjectKey('b'.repeat(64))

  it('accepts a canonically sorted aggregate manifest', () => {
    expect(() => assertManifest(manifest(RAW))).not.toThrow()
    expect(QUANTITY_ACTION_FAMILIES).toEqual(['stockDividend', 'capitalReduction', 'parValueChange', 'split', 'reverseSplit'])
  })

  it.each([
    ['an extra top-level key', (m) => ({ ...m, note: 'x' })],
    ['a missing key', (m) => { const { coverages: _c, ...rest } = m; return rest }],
    ['uppercase market', (m) => ({ ...m, market: 'TWSE' })],
    ['an unknown source', (m) => ({ ...m, source: 'tpex-official' })],
    ['a non-date period', (m) => ({ ...m, periodStart: '2026/09/09' })],
    ['a reversed period', (m) => ({ ...m, periodStart: '2026-09-11' })],
    ['version 0', (m) => ({ ...m, manifestVersion: 0 })],
    ['no coverages', (m) => ({ ...m, coverages: [] })],
    ['unsorted coverages', (m) => ({ ...m, coverages: [...m.coverages].reverse() })],
    ['a duplicate (family, endpoint)', (m) => ({ ...m, coverages: [...m.coverages, m.coverages[0]] })],
    ['a combined split|reverseSplit family', (m) => ({ ...m, coverages: [coverage(RAW, { family: 'split|reverseSplit', endpointOrDataset: 'TWTCAU' })] })],
    ['an unknown family', (m) => ({ ...m, coverages: [coverage(RAW, { family: 'etfSplit' })] })],
    ['a coverage without its coverage object', (m) => ({ ...m, coverages: [coverage(RAW, { coverageObjectKey: null })] })],
    ['a non-raw coverage key', (m) => ({ ...m, coverages: [coverage(RAW, { coverageObjectKey: 'corporate-action-raw/not-a-hash.json' })] })],
    ['a zero-event assertion that contradicts rawObjectKeys', (m) => ({ ...m, coverages: [coverage(RAW, { rawObjectKeys: [RAW], orderedRowHashes: ['c'.repeat(64)], zeroEventAssertion: true })] })],
    ['row hashes that do not pair with raw keys', (m) => ({ ...m, coverages: [coverage(RAW, { rawObjectKeys: [RAW], orderedRowHashes: [], zeroEventAssertion: false })] })],
    // Codex R13 fix 9: same length is not pairing — the i-th key must BE the key of the i-th hash
    ['a raw key that is not the key of its paired row hash', (m) => ({ ...m, coverages: [coverage(RAW, { rawObjectKeys: [RAW], orderedRowHashes: ['c'.repeat(64)], zeroEventAssertion: false })] })],
    ['paired keys in the wrong order', (m) => ({ ...m, coverages: [coverage(RAW, { rawObjectKeys: [getRawObjectKey('b'.repeat(64)), getRawObjectKey('a'.repeat(64))], orderedRowHashes: ['a'.repeat(64), 'b'.repeat(64)], zeroEventAssertion: false })] })],
    ['a request range that is not a range', (m) => ({ ...m, coverages: [coverage(RAW, { requestRange: null })] })],
    ['a request range with an impossible date (2026-02-30)', (m) => ({ ...m, coverages: [coverage(RAW, { requestRange: { start: '2026-02-28', end: '2026-02-30' } })] })], // Codex R15 finding 3
    ['a manifest period with an impossible date', (m) => ({ ...m, periodStart: '2026-02-30', periodEnd: '2026-03-01' })],
    ['an extra coverage key', (m) => ({ ...m, coverages: [{ ...coverage(RAW), captured: true }] })],
  ])('rejects %s', (_label, mutate) => {
    expect(() => assertManifest(mutate(manifest(RAW)))).toThrow(expect.objectContaining({ code: MANIFEST_INVALID }))
  })

  it('a current-only table may echo no range (null) — the request range still must be one', () => {
    expect(() => assertManifest(manifest(RAW, { coverages: [coverage(RAW, { echoedRange: null })] }))).not.toThrow()
  })
})

describe('corporate-action manifests · publish (immutable versions, CAS head)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'manifests-store-')) // the hybrid store's local copy, never the repo data/
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR) rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true }) // guard: the hygiene afterAll, not a TypeError here, is what catches a dropped isolation
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  async function seedRaw(gcs, body = '{"data":[]}') {
    const raw = buildRawObject(body, { contentType: 'json' })
    await putRawObject(raw, options(gcs))
    return getRawObjectKey(raw.sha256)
  }

  it('refuses a manifest that references a raw object which is not stored', async () => {
    const gcs = createFakeGcs()
    await expect(publishManifest(manifest(getRawObjectKey('d'.repeat(64))), options(gcs))).rejects.toMatchObject({ code: MANIFEST_RAW_MISSING })
    expect(gcs.objects.size).toBe(0)
  })

  it('publishes v1, then v2, keeps v1 immutable and moves the head; a certificate locates v{N}, never the head', async () => {
    const gcs = createFakeGcs()
    const rawKey = await seedRaw(gcs)
    const v1 = await publishManifest(manifest(rawKey), options(gcs))
    expect(v1).toEqual({ sourceKey: getManifestVersionKey(LOCATOR, 1), sourceRecordHash: hashRecord(manifest(rawKey)), version: 1 })
    const head1 = await readManifestHead(LOCATOR, options(gcs))
    expect(head1?.head).toEqual({ version: 1, manifestKey: v1.sourceKey, manifestHash: v1.sourceRecordHash })
    // version 2 must be exactly head + 1
    await expect(publishManifest(manifest(rawKey, { manifestVersion: 3 }), options(gcs))).rejects.toMatchObject({ code: MANIFEST_HEAD_CONFLICT })
    const rawKey2 = await seedRaw(gcs, '{"data":[{"x":1}]}')
    const m2 = manifest(rawKey2, { manifestVersion: 2 })
    const v2 = await publishManifest(m2, options(gcs))
    expect(v2.version).toBe(2)
    const head2 = await readManifestHead(LOCATOR, options(gcs))
    expect(head2?.head.version).toBe(2)
    // v1 readback is byte-identical and hash-verified against the certificate's pin
    const replay = await readManifestVersion(v1.sourceKey, options(gcs, { expectedHash: v1.sourceRecordHash }))
    expect(replay?.manifest).toEqual(manifest(rawKey))
    await expect(readManifestVersion(v1.sourceKey, options(gcs, { expectedHash: v2.sourceRecordHash }))).rejects.toMatchObject({ code: RAW_OBJECT_HASH_MISMATCH })
    // the immutable version is never rewritten
    expect(gcs.writes.filter((w) => w.key === v1.sourceKey)).toEqual([{ key: v1.sourceKey, expectedGeneration: 0 }])
  })

  it('a head that moved between read and CAS is a conflict: the immutable version stays, the head is not advanced', async () => {
    const gcs = createFakeGcs()
    const rawKey = await seedRaw(gcs)
    await publishManifest(manifest(rawKey), options(gcs))
    // the second writer publishes v2 between this writer's head read and its CAS
    const original = gcs.gcsWriteIfGenerationImpl.getMockImplementation()
    let interposed = false
    gcs.gcsWriteIfGenerationImpl.mockImplementation(async (bucket, key, body, expectedGeneration) => {
      if (!interposed && key === getManifestHeadKey(LOCATOR)) {
        interposed = true
        // simulate the other writer: bump the head generation first
        const existing = gcs.objects.get(key)
        gcs.objects.set(key, { body: existing.body, generation: existing.generation + 1 })
      }
      return original(bucket, key, body, expectedGeneration)
    })
    await expect(publishManifest(manifest(rawKey, { manifestVersion: 2 }), options(gcs))).rejects.toMatchObject({ code: MANIFEST_HEAD_CONFLICT })
    expect(gcs.objects.has(getManifestVersionKey(LOCATOR, 2))).toBe(true) // immutable version stored
    const head = await readManifestHead(LOCATOR, options(gcs))
    expect(head?.head.version).toBe(1) // head not advanced by the loser
  })

  it('two writers racing for the same version: the second create loses (conflict), nothing is overwritten', async () => {
    const gcs = createFakeGcs()
    const rawKey = await seedRaw(gcs)
    await publishManifest(manifest(rawKey), options(gcs))
    // pre-create v2 as "the other writer" — this writer's create of v2 must conflict
    const other = manifest(await seedRaw(gcs, '{"other":true}'), { manifestVersion: 2 })
    gcs.objects.set(getManifestVersionKey(LOCATOR, 2), { body: JSON.stringify(other), generation: 77 })
    await expect(publishManifest(manifest(rawKey, { manifestVersion: 2 }), options(gcs))).rejects.toMatchObject({ code: MANIFEST_HEAD_CONFLICT })
    expect(JSON.parse(gcs.objects.get(getManifestVersionKey(LOCATOR, 2)).body)).toEqual(other)
  })
})

describe('corporate-action manifests · an immutable version key names its payload (Codex R13 fix 9)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'manifests-store-')) // the hybrid store's local copy, never the repo data/
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR) rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true }) // guard: the hygiene afterAll, not a TypeError here, is what catches a dropped isolation
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  it('parses exactly the v{N} grammar and nothing else', () => {
    expect(parseManifestVersionKey('corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/v3.json')).toEqual({ market: 'tpex', code: '5543', periodStart: '2024-12-25', periodEnd: '2024-12-26', source: 'finmind', version: 3 })
    for (const bad of [
      'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/head.json',
      'corporate-action-manifests/TPEX/5543/2024-12-25_2024-12-26/finmind/v1.json',
      'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/other/v1.json',
      'corporate-action-manifests/tpex/5543/2024-12-25_2024-12-26/finmind/v0.json',
      'corporate-action-manifests/tpex/5543/2024-12-25_2026-02-30/finmind/v1.json', // the shape of a date is not a date
      'corporate-action-raw/' + 'a'.repeat(64) + '.json',
    ]) expect(parseManifestVersionKey(bad)).toBeNull()
  })

  it('a valid manifest stored under a foreign locator is rejected on read; the honest key still reads', async () => {
    const gcs = createFakeGcs()
    const raw = buildRawObject('{"data":[]}', { contentType: 'json' })
    await putRawObject(raw, options(gcs))
    const published = await publishManifest(manifest(getRawObjectKey(raw.sha256)), options(gcs))
    expect(published.sourceKey).toBe(getManifestVersionKey(LOCATOR, 1))
    await expect(readManifestVersion(published.sourceKey, options(gcs))).resolves.toMatchObject({ sourceKey: published.sourceKey, manifest: { code: '2330', manifestVersion: 1 } })
    // copy the bytes under another code's v1 key and under v2 of the same locator
    const stored = gcs.objects.get(published.sourceKey)
    const foreignCode = getManifestVersionKey({ ...LOCATOR, code: '2317' }, 1)
    const foreignVersion = getManifestVersionKey(LOCATOR, 2)
    gcs.objects.set(foreignCode, { ...stored })
    gcs.objects.set(foreignVersion, { ...stored })
    await expect(readManifestVersion(foreignCode, options(gcs))).rejects.toMatchObject({ code: MANIFEST_INVALID, message: expect.stringMatching(/payload code "2330" ≠ key "2317"/u) })
    await expect(readManifestVersion(foreignVersion, options(gcs))).rejects.toMatchObject({ code: MANIFEST_INVALID, message: expect.stringMatching(/manifestVersion 1 ≠ key 2/u) })
    // a head key is not a version key at all
    await expect(readManifestVersion(getManifestHeadKey(LOCATOR), options(gcs))).rejects.toMatchObject({ code: MANIFEST_INVALID })
  })
})

describe('corporate-action manifests · publish runs the replay over its own readback (Codex R13 fix 2)', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    process.env.STORAGE_LOCAL_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'manifests-store-')) // the hybrid store's local copy, never the repo data/
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    if (process.env.STORAGE_LOCAL_DATA_DIR) rmSync(process.env.STORAGE_LOCAL_DATA_DIR, { recursive: true, force: true }) // guard: the hygiene afterAll, not a TypeError here, is what catches a dropped isolation
    delete process.env.STORAGE_LOCAL_DATA_DIR
  })

  async function seed(gcs) {
    const coverageRaw = buildRawObject('{"data":[["5543","x"]]}', { contentType: 'json' })
    const rowRaw = buildRawObject('{"row":["5543","x"]}', { contentType: 'json' })
    await putRawObject(coverageRaw, options(gcs))
    await putRawObject(rowRaw, options(gcs))
    const coverageKey = getRawObjectKey(coverageRaw.sha256)
    const rowKey = getRawObjectKey(rowRaw.sha256)
    return { coverageRaw, rowRaw, coverageKey, rowKey }
  }

  it('a manifest is not publishable without a replay function', async () => {
    const gcs = createFakeGcs()
    const { coverageKey } = await seed(gcs)
    await expect(publishManifest(manifest(coverageKey), { ...options(gcs), replayCoverage: undefined })).rejects.toMatchObject({ code: MANIFEST_INVALID, message: expect.stringMatching(/requires options.replayCoverage/u) })
    expect([...gcs.objects.keys()].some((key) => key.includes('/v1.json'))).toBe(false)
  })

  it('the replay receives the stored coverage bytes and the stored row bundles, per coverage, and a disagreement publishes nothing', async () => {
    const gcs = createFakeGcs()
    const { coverageRaw, rowRaw, coverageKey, rowKey } = await seed(gcs)
    const calls = []
    const replayCoverage = vi.fn((coverage, coverageBody, rawBodies) => {
      calls.push({ family: coverage.family, coverageBody, rawBodies })
      return coverage.family === 'stockDividend' ? { ok: false, why: 'bytes select 1 row, manifest lists 0' } : { ok: true }
    })
    const m = manifest(coverageKey, {
      coverages: sortCoverages([
        coverage(coverageKey, { family: 'parValueChange', endpointOrDataset: 'TWTB8U', rawObjectKeys: [rowKey], orderedRowHashes: [rowRaw.sha256], zeroEventAssertion: false }),
        coverage(coverageKey),
      ]),
    })
    await expect(publishManifest(m, options(gcs, { replayCoverage }))).rejects.toMatchObject({
      code: MANIFEST_REPLAY_MISMATCH,
      message: expect.stringMatching(/stockDividend\/TWT49U.*bytes select 1 row, manifest lists 0/u),
    })
    expect(calls).toContainEqual({ family: 'parValueChange', coverageBody: coverageRaw.body, rawBodies: [rowRaw.body] })
    expect(calls).toContainEqual({ family: 'stockDividend', coverageBody: coverageRaw.body, rawBodies: [] })
    expect([...gcs.objects.keys()].filter((key) => key.startsWith('corporate-action-manifests/'))).toEqual([])
    // the same manifest with an agreeing replay publishes v1
    await expect(publishManifest(m, options(gcs))).resolves.toMatchObject({ version: 1 })
  })
})

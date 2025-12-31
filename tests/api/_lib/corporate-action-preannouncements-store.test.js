// @ts-check
/**
 * Preannouncement snapshot archive (PR-HPI-2b, decision §6 v19–v20): content-addressed
 * immutable captures, a same-day CAS index that owns the ORDER, crash-safe write order
 * (object first, index second). The GCS lane runs through the REAL hybrid store with a
 * generation-guarded fake object store (412 on `ifGenerationMatch` mismatch).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CAPTURE_HASH_MISMATCH,
  CAPTURE_INDEX_CONFLICT,
  CAPTURE_INDEX_INVALID,
  CAPTURE_INVALID,
  CAPTURE_OBJECT_MISSING,
  PREANNOUNCEMENT_STORE_NOT_REMOTE,
  PREANNOUNCEMENT_TABLES,
  __resetCorporateActionPreannouncementsStoreForTest,
  appendCaptureIndexEntry,
  assertCaptureIndex,
  buildCapture,
  createCorporateActionPreannouncementsStore,
  getCaptureIndexKey,
  getCaptureKey,
  listCommittedCaptures,
  parseCaptureKey,
  putCapture,
  readCapture,
  readCaptureIndex,
  recordCapture,
  sha256Hex,
  sniffContentType,
} from '../../../api/_lib/corporate-action-preannouncements-store.js'

const GCS_POLICY = Object.freeze({ primary: 'gcs', shadowRead: false, shadowWrite: false })

function createFakeGcs() {
  /** @type {Map<string, { body: string, generation: number }>} */
  const objects = new Map()
  let nextGeneration = 1000
  const writes = []
  /** @type {null | ((key: string) => void)} */
  let beforeWrite = null
  return {
    objects,
    writes,
    setBeforeWrite(fn) {
      beforeWrite = fn
    },
    gcsWriteIfGenerationImpl: vi.fn(async (bucket, key, body, expectedGeneration) => {
      if (beforeWrite) beforeWrite(key)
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
    ...extra,
  }
}

const LOCATOR = Object.freeze({ market: 'twse', table: 'TWTC9U', capturedDate: '2026-09-11' })
const BODY_A = '{"stat":"OK","fields":["ETF代號","分割(反分割)比率"],"data":[["00662","5.00000000"]]}'
const BODY_B = '{"stat":"OK","fields":["ETF代號","分割(反分割)比率"],"data":[["00662","4.00000000"]]}'
const AT = (n) => `2026-09-11T0${n}:00:00.000Z`

describe('preannouncement archive · keys and grammar', () => {
  it('names the canonical layout and nothing else', () => {
    const sha = sha256Hex(BODY_A)
    expect(getCaptureKey(LOCATOR, sha)).toBe(`corporate-action-preannouncements/twse/TWTC9U/2026-09-11/${sha}.json`)
    expect(getCaptureIndexKey(LOCATOR)).toBe('corporate-action-preannouncements/twse/TWTC9U/2026-09-11/index.json')
    expect(parseCaptureKey(getCaptureKey({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, sha))).toEqual({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11', contentSha256: sha })
    expect(parseCaptureKey(getCaptureIndexKey(LOCATOR))).toBeNull()
    expect(parseCaptureKey(`corporate-action-preannouncements/twse/decap/2026-09-11/${sha}.json`)).toBeNull() // decap is a TPEx table
    expect(PREANNOUNCEMENT_TABLES).toEqual({ twse: ['TWTC9U', 'TWTB7U'], tpex: ['pvChgAnn', 'decap'] })
    for (const bad of [
      { ...LOCATOR, market: 'TWSE' },
      { ...LOCATOR, table: 'TWTCAU' }, // a result table is not a preannouncement
      { ...LOCATOR, table: 'pvChgAnn' }, // wrong market
      { ...LOCATOR, capturedDate: '20260911' },
    ]) expect(() => getCaptureIndexKey(bad)).toThrow(expect.objectContaining({ code: CAPTURE_INVALID }))
    expect(() => getCaptureKey(LOCATOR, 'abc')).toThrow(expect.objectContaining({ code: CAPTURE_INVALID }))
    expect(() => buildCapture('')).toThrow(expect.objectContaining({ code: CAPTURE_INVALID }))
  })

  const entry = (seq, sha, at = AT(1)) => ({ captureSeq: seq, capturedAt: at, runId: 'run-1', contentSha256: sha, objectKey: getCaptureKey(LOCATOR, sha) })
  const SHA_A = sha256Hex(BODY_A)
  const SHA_B = sha256Hex(BODY_B)
  it.each([
    ['an extra top-level key', (i) => ({ ...i, note: 'x' })],
    ['a non-consecutive captureSeq', (i) => ({ ...i, entries: [entry('0002', SHA_A)] })],
    ['a non-padded captureSeq', (i) => ({ ...i, entries: [entry('1', SHA_A)] })],
    ['an objectKey under another day', (i) => ({ ...i, entries: [{ ...entry('0001', SHA_A), objectKey: getCaptureKey({ ...LOCATOR, capturedDate: '2026-09-10' }, SHA_A) }] })],
    ['an objectKey of another hash', (i) => ({ ...i, entries: [{ ...entry('0001', SHA_A), objectKey: getCaptureKey(LOCATOR, SHA_B) }] })],
    ['a non-ISO capturedAt', (i) => ({ ...i, entries: [entry('0001', SHA_A, '2026-09-11 01:00')] })],
    ['an entry with an extra key', (i) => ({ ...i, entries: [{ ...entry('0001', SHA_A), via: 'x' }] })],
    ['an empty runId', (i) => ({ ...i, entries: [{ ...entry('0001', SHA_A), runId: '' }] })],
  ])('rejects an index with %s', (_label, mutate) => {
    const honest = { ...LOCATOR, entries: [entry('0001', SHA_A), entry('0002', SHA_B, AT(2))] }
    expect(() => assertCaptureIndex(honest)).not.toThrow()
    expect(() => assertCaptureIndex(mutate(honest))).toThrow(expect.objectContaining({ code: CAPTURE_INDEX_INVALID }))
  })

  it('an empty index (no capture yet) is a valid index; two entries may name the SAME object; capturedAt need not be monotonic (the CAS order is the order)', () => {
    expect(() => assertCaptureIndex({ ...LOCATOR, entries: [] })).not.toThrow()
    expect(() => assertCaptureIndex({ ...LOCATOR, entries: [entry('0001', SHA_A), entry('0002', SHA_A, AT(2))] })).not.toThrow()
    expect(() => assertCaptureIndex({ ...LOCATOR, entries: [entry('0001', SHA_A, AT(2)), entry('0002', SHA_B, AT(1))] })).not.toThrow() // Codex R2: a later clock may commit first
  })
  it('a capture carries what its bytes ARE: json / html / text, nothing else', () => {
    expect(buildCapture('{"stat":"OK"}').contentType).toBe('json')
    expect(buildCapture('<html>maintenance</html>', { contentType: 'html' }).contentType).toBe('html')
    expect(() => buildCapture('x', { contentType: 'csv' })).toThrow(expect.objectContaining({ code: CAPTURE_INVALID }))
    expect(sniffContentType('{"a":1}')).toBe('json')
    expect(sniffContentType('<!DOCTYPE html><html>x</html>')).toBe('html')
    expect(sniffContentType('Service Unavailable')).toBe('text')
  })
})

describe('preannouncement archive · store contract', () => {
  // the hybrid store keeps a local copy under STORAGE_LOCAL_DATA_DIR (default: repo `data/`) — isolate it
  // per test so nothing lands in the repo and no test reads another's leftovers
  let localDataDir = ''
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    localDataDir = mkdtempSync(path.join(tmpdir(), 'preannouncements-store-'))
    process.env.STORAGE_LOCAL_DATA_DIR = localDataDir
    __resetCorporateActionPreannouncementsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_LOCAL_DATA_DIR
    rmSync(localDataDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('refuses anything but remote authority on a gcs primary', async () => {
    expect(() => createCorporateActionPreannouncementsStore({ authoritySource: 'local' })).toThrow(expect.objectContaining({ code: PREANNOUNCEMENT_STORE_NOT_REMOTE }))
    expect(() => createCorporateActionPreannouncementsStore({ env: { STORAGE_PRIMARY_CORPORATE_ACTION_PREANNOUNCEMENTS: 'vercel' } })).toThrow(expect.objectContaining({ code: PREANNOUNCEMENT_STORE_NOT_REMOTE }))
    const gcs = createFakeGcs()
    await expect(readCapture(LOCATOR, 'a'.repeat(64), options(gcs, { storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false } }))).rejects.toMatchObject({ code: PREANNOUNCEMENT_STORE_NOT_REMOTE })
  })

  it('a capture is create-only and hash-verified on readback; the same bytes are a noop, different bytes under the same hash are a storage error', async () => {
    const gcs = createFakeGcs()
    const capture = buildCapture(BODY_A)
    await expect(putCapture(LOCATOR, capture, options(gcs))).resolves.toEqual({ outcome: 'created', objectKey: getCaptureKey(LOCATOR, capture.sha256), contentSha256: capture.sha256 })
    await expect(putCapture(LOCATOR, capture, options(gcs))).resolves.toMatchObject({ outcome: 'exists' })
    expect(gcs.writes.filter((write) => write.key.endsWith(`${capture.sha256}.json`)).map((write) => write.expectedGeneration)).toEqual([0, 0]) // both attempts were generation-0 creates
    await expect(readCapture(LOCATOR, capture.sha256, options(gcs))).resolves.toMatchObject({ body: BODY_A })
    // tamper the stored bytes: readback fails closed
    const key = getCaptureKey(LOCATOR, capture.sha256)
    const stored = gcs.objects.get(key)
    gcs.objects.set(key, { ...stored, body: JSON.stringify({ ...JSON.parse(stored.body), body: BODY_B }) })
    await expect(readCapture(LOCATOR, capture.sha256, options(gcs))).rejects.toMatchObject({ code: CAPTURE_HASH_MISMATCH })
    await expect(putCapture(LOCATOR, capture, options(gcs))).rejects.toMatchObject({ code: CAPTURE_HASH_MISMATCH })
  })

  it('witness: the same hash captured twice → two index entries with the SAME objectKey, both read back', async () => {
    const gcs = createFakeGcs()
    const first = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'run-1' }, options(gcs))
    const second = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(2), runId: 'run-2' }, options(gcs))
    expect(first).toMatchObject({ outcome: 'created', entry: { captureSeq: '0001', runId: 'run-1' } })
    expect(second).toMatchObject({ outcome: 'exists', entry: { captureSeq: '0002', runId: 'run-2', objectKey: first.objectKey } })
    const committed = await listCommittedCaptures(LOCATOR, options(gcs))
    expect(committed.map((row) => [row.entry.captureSeq, row.entry.objectKey, row.body])).toEqual([
      ['0001', first.objectKey, BODY_A],
      ['0002', first.objectKey, BODY_A],
    ])
    // one object, one index: nothing else was written
    expect([...gcs.objects.keys()].sort()).toEqual([first.objectKey, getCaptureIndexKey(LOCATOR)].sort())
  })

  it('witness: crash after the object write, before the index CAS → the retry commits exactly ONE entry', async () => {
    const gcs = createFakeGcs()
    // first attempt: the object lands, the index write is where the process dies
    gcs.setBeforeWrite((key) => {
      if (key.endsWith('/index.json')) throw new Error('process died')
    })
    await expect(recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'run-1' }, options(gcs))).rejects.toThrow(/process died/u)
    const objectKey = getCaptureKey(LOCATOR, sha256Hex(BODY_A))
    expect(gcs.objects.has(objectKey)).toBe(true) // an orphan: stored, referenced by nothing
    await expect(readCaptureIndex(LOCATOR, options(gcs))).resolves.toBeNull()
    await expect(listCommittedCaptures(LOCATOR, options(gcs))).resolves.toEqual([]) // the orphan is not a committed capture
    // retry
    gcs.setBeforeWrite(null)
    const retried = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(2), runId: 'run-1' }, options(gcs))
    expect(retried).toMatchObject({ outcome: 'exists', entry: { captureSeq: '0001', objectKey } })
    const committed = await listCommittedCaptures(LOCATOR, options(gcs))
    expect(committed).toHaveLength(1)
  })

  it('witness: an index entry pointing at an object that is not stored is refused (never committed)', async () => {
    const gcs = createFakeGcs()
    await expect(appendCaptureIndexEntry(LOCATOR, { capturedAt: AT(1), runId: 'run-1', contentSha256: 'b'.repeat(64) }, options(gcs))).rejects.toMatchObject({ code: CAPTURE_OBJECT_MISSING })
    expect(gcs.objects.size).toBe(0)
    // and a committed index whose object later vanished fails the whole read closed
    await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'run-1' }, options(gcs))
    gcs.objects.delete(getCaptureKey(LOCATOR, sha256Hex(BODY_A)))
    await expect(listCommittedCaptures(LOCATOR, options(gcs))).rejects.toMatchObject({ code: CAPTURE_OBJECT_MISSING })
  })

  it('witness: a concurrent append moves the index → conflict; recordCapture re-reads and lands as the next seq', async () => {
    const gcs = createFakeGcs()
    await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'run-1' }, options(gcs))
    // a racing writer commits between our read and our CAS
    let raced = false
    gcs.setBeforeWrite((key) => {
      if (key.endsWith('/index.json') && !raced) {
        raced = true
        const current = JSON.parse(gcs.objects.get(getCaptureIndexKey(LOCATOR)).body)
        const entries = [...current.entries, { captureSeq: '0002', capturedAt: AT(2), runId: 'racer', contentSha256: sha256Hex(BODY_A), objectKey: getCaptureKey(LOCATOR, sha256Hex(BODY_A)) }]
        gcs.objects.set(getCaptureIndexKey(LOCATOR), { body: JSON.stringify({ ...current, entries }), generation: 4242 })
      }
    })
    const putB = await putCapture(LOCATOR, buildCapture(BODY_B), options(gcs))
    await expect(appendCaptureIndexEntry(LOCATOR, { capturedAt: AT(3), runId: 'run-3', contentSha256: putB.contentSha256 }, options(gcs))).rejects.toMatchObject({ code: CAPTURE_INDEX_CONFLICT })
    // recordCapture's retry loop: the racer strikes ONCE more during its first index write, so the first CAS
    // conflicts and the fresh re-read lands it after the racer (ledger m08: a single attempt would throw here)
    let racedTwice = false
    gcs.setBeforeWrite((key) => {
      if (key.endsWith('/index.json') && !racedTwice) {
        racedTwice = true
        const current = JSON.parse(gcs.objects.get(getCaptureIndexKey(LOCATOR)).body)
        gcs.objects.set(getCaptureIndexKey(LOCATOR), { body: JSON.stringify(current), generation: 5151 })
      }
    })
    const landed = await recordCapture(LOCATOR, BODY_B, { capturedAt: AT(4), runId: 'run-4' }, options(gcs))
    expect(racedTwice).toBe(true)
    expect(landed.entry).toMatchObject({ captureSeq: '0003', runId: 'run-4' })
    gcs.setBeforeWrite(null)
    const committed = await listCommittedCaptures(LOCATOR, options(gcs))
    expect(committed.map((row) => [row.entry.captureSeq, row.entry.runId, row.body])).toEqual([
      ['0001', 'run-1', BODY_A],
      ['0002', 'racer', BODY_A],
      ['0003', 'run-4', BODY_B],
    ])
  })

  it('a stored index that violates the grammar is refused on read (the store validates its own payloads)', async () => {
    const gcs = createFakeGcs()
    await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'run-1' }, options(gcs))
    const key = getCaptureIndexKey(LOCATOR)
    const current = JSON.parse(gcs.objects.get(key).body)
    gcs.objects.set(key, { body: JSON.stringify({ ...current, entries: [{ ...current.entries[0], captureSeq: '0007' }] }), generation: 1 })
    await expect(readCaptureIndex(LOCATOR, options(gcs))).rejects.toMatchObject({ code: CAPTURE_INDEX_INVALID })
  })
})

describe('preannouncement archive · ambiguous commit and concurrency (Codex R2)', () => {
  let localDataDir = ''
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    localDataDir = mkdtempSync(path.join(tmpdir(), 'preannouncements-store-'))
    process.env.STORAGE_LOCAL_DATA_DIR = localDataDir
    __resetCorporateActionPreannouncementsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_LOCAL_DATA_DIR
    rmSync(localDataDir, { recursive: true, force: true })
  })

  it('witness: the index CAS lands but the response is lost → the SAME attempt\'s retry finds its entry (exactly one); a different attempt is a second entry', async () => {
    const gcs = createFakeGcs()
    // the write is durable, then the await throws
    const realWrite = gcs.gcsWriteIfGenerationImpl.getMockImplementation()
    let armed = true
    gcs.gcsWriteIfGenerationImpl.mockImplementation(async (bucket, key, body, expected) => {
      const result = await realWrite(bucket, key, body, expected)
      if (armed && key.endsWith('/index.json')) {
        armed = false
        throw new Error('response lost after the CAS landed')
      }
      return result
    })
    await expect(recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: '2026-09-11T01' }, options(gcs))).rejects.toThrow(/response lost/u)
    expect((await listCommittedCaptures(LOCATOR, options(gcs))).map((row) => row.entry.captureSeq)).toEqual(['0001']) // it DID land
    const retry = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(2), runId: '2026-09-11T01' }, options(gcs))
    expect(retry).toMatchObject({ outcome: 'exists', reused: true, entry: { captureSeq: '0001', runId: '2026-09-11T01', capturedAt: AT(1) } })
    expect((await listCommittedCaptures(LOCATOR, options(gcs))).map((row) => row.entry.captureSeq)).toEqual(['0001'])
    // a new attempt (next hour) with the same bytes is a new entry
    const next = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(3), runId: '2026-09-11T02' }, options(gcs))
    expect(next).toMatchObject({ outcome: 'exists', reused: false, entry: { captureSeq: '0002', runId: '2026-09-11T02' } })
  })

  it('witness (Codex R4 m02): the idempotency tuple is (runId, contentSha256) — the SAME attempt with CHANGED bytes is a second entry', async () => {
    const gcs = createFakeGcs()
    const first = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: '2026-09-11T07' }, options(gcs))
    const changed = await recordCapture(LOCATOR, BODY_B, { capturedAt: AT(2), runId: '2026-09-11T07' }, options(gcs))
    expect(first).toMatchObject({ reused: false, entry: { captureSeq: '0001' } })
    expect(changed).toMatchObject({ outcome: 'created', reused: false, entry: { captureSeq: '0002', runId: '2026-09-11T07', contentSha256: sha256Hex(BODY_B) } })
    expect((await listCommittedCaptures(LOCATOR, options(gcs))).map((row) => row.body)).toEqual([BODY_A, BODY_B])
  })

  it('witness (Codex R4 m03): after a lost response ANOTHER attempt appends first — the retry finds its own entry even though it is no longer the tail', async () => {
    const gcs = createFakeGcs()
    const realWrite = gcs.gcsWriteIfGenerationImpl.getMockImplementation()
    let armed = true
    gcs.gcsWriteIfGenerationImpl.mockImplementation(async (bucket, key, body, expected) => {
      const result = await realWrite(bucket, key, body, expected)
      if (armed && key.endsWith('/index.json')) {
        armed = false
        throw new Error('response lost after the CAS landed')
      }
      return result
    })
    await expect(recordCapture(LOCATOR, BODY_A, { capturedAt: AT(1), runId: 'slot-A' }, options(gcs))).rejects.toThrow(/response lost/u)
    const b = await recordCapture(LOCATOR, BODY_B, { capturedAt: AT(2), runId: 'slot-B' }, options(gcs))
    expect(b.entry.captureSeq).toBe('0002')
    const retryA = await recordCapture(LOCATOR, BODY_A, { capturedAt: AT(3), runId: 'slot-A' }, options(gcs))
    expect(retryA).toMatchObject({ reused: true, entry: { captureSeq: '0001', runId: 'slot-A' } }) // found, not at the tail
    expect((await listCommittedCaptures(LOCATOR, options(gcs))).map((row) => `${row.entry.captureSeq}:${row.entry.runId}`)).toEqual(['0001:slot-A', '0002:slot-B'])
  })

  it.each([
    ['the EARLIER capturedAt wins the CAS first', AT(1), AT(2)],
    ['the LATER capturedAt wins the CAS first', AT(2), AT(1)],
  ])('witness: two writers read generation 0; %s → one lands 0001, the other conflicts and lands 0002', async (_label, winnerAt, loserAt) => {
    const gcs = createFakeGcs()
    const winnerPut = await putCapture(LOCATOR, buildCapture(BODY_A), options(gcs))
    const loserPut = await putCapture(LOCATOR, buildCapture(BODY_B), options(gcs))
    // both read the (absent) index → both try the generation-0 create; the winner is written first
    const winner = await appendCaptureIndexEntry(LOCATOR, { capturedAt: winnerAt, runId: 'winner', contentSha256: winnerPut.contentSha256 }, options(gcs))
    expect(winner.entry.captureSeq).toBe('0001')
    // the loser had read generation 0 too: simulate by forcing its CAS with the stale token
    const staleRead = vi.fn(async (bucket, key) => (key.endsWith('/index.json') ? null : gcs.gcsReadWithVersionImpl(bucket, key)))
    await expect(appendCaptureIndexEntry(LOCATOR, { capturedAt: loserAt, runId: 'loser', contentSha256: loserPut.contentSha256 }, options(gcs, { gcsReadWithVersionImpl: staleRead }))).rejects.toMatchObject({ code: CAPTURE_INDEX_CONFLICT })
    // its retry from a fresh read lands as 0002 whatever its clock says
    const landed = await recordCapture(LOCATOR, BODY_B, { capturedAt: loserAt, runId: 'loser' }, options(gcs))
    expect(landed.entry).toMatchObject({ captureSeq: '0002', runId: 'loser', capturedAt: loserAt })
    const committed = await listCommittedCaptures(LOCATOR, options(gcs))
    expect(committed.map((row) => [row.entry.captureSeq, row.entry.runId, row.entry.capturedAt])).toEqual([['0001', 'winner', winnerAt], ['0002', 'loser', loserAt]])
  })
})

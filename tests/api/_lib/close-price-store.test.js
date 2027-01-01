// @ts-check

import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CLOSE_PRICE_STORE_NOT_REMOTE,
  COLLECTOR_BUG,
  assertClosePricePayload,
  assertClosePriceWritePayload,
  getClosePriceKey,
  pruneOldClosePrices,
  readClosePriceSupersession,
  readClosePrices,
  readClosePricesWithHash,
  readClosePricesWithMeta,
  writeClosePrices,
  writeClosePricesCreateOnly,
  writeClosePriceSupersession,
} from '../../../api/_lib/close-price-store.js'
import { buildCloseEvidence } from '../../../api/_lib/close-price-evidence.js'
import { hashRecord } from '../../../api/_lib/jcs.js'
import { createGcsMock } from './helpers/gcs-mock.js'

// Sealed writes need an effective gcs primary (#1119 F1); tests that seal route GCS here.
const gcsFake = vi.hoisted(() => ({ current: /** @type {any} */ (null) }))
vi.mock('../../../api/_lib/gcs-storage.js', async (importOriginal) => {
  const { switchableGcsStorageModule } = await import('./helpers/gcs-mock.js')
  return switchableGcsStorageModule(await importOriginal(), gcsFake)
})

function useGcsPrimary() {
  process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
  gcsFake.current = createGcsMock()
  return gcsFake.current
}

const originalEnv = { ...process.env }

function validPayload(overrides = {}) {
  return {
    date: '2026-06-18',
    asOf: '2026-06-18T13:30:00+08:00',
    basis: 'shioaji-raw',
    prices: {
      1503: {
        close: 241.5,
        ts: '2026-06-18T13:30:00+08:00',
        exchange: 'TSE',
      },
    },
    errors: [],
    meta: { ...META_S3 },
    ...overrides,
  }
}

/** the four `meta` shapes real snapshots carry (HPI §2.2 v12) — spelled out, not read from the module */
const META_S0 = Object.freeze({
  source: 'shioaji',
  sourceUniverse: 'tracked-stocks',
  collector: 'shioaji_close.py',
  collectedAt: '2026-06-17T14:00:00.000Z',
  universeCount: 1,
  priceCount: 1,
  errorCount: 0,
  readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
})
const META_S1 = Object.freeze({ ...META_S0, skippedNonEquity: 0 })
const META_S2 = Object.freeze({ ...META_S1, trackedTotal: 1, noDataSkips: 0, noDataSkipCodes: [] })
const META_S3 = Object.freeze({ ...META_S2, diagnostics: 0 })
const COVERAGE = Object.freeze({
  status: 'complete',
  missingHoldingsPortfolios: [],
  conflictingHoldingsPortfolios: [],
  unresolvedIdentityCodes: [],
})

describe('api/_lib/close-price-store', () => {
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'close-price-store-test-'))
    process.env.CLOSE_PRICE_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'
    process.env.BLOB_READ_WRITE_TOKEN = 'unit-test-token'
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
  })

  afterEach(async () => {
    process.env = { ...originalEnv }
    gcsFake.current = null
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('S4 actual store roundtrip, hash reload, no-op and immutable proof conflict', async () => {
    useGcsPrimary()
    const payload = validPayload()
    const row = payload.prices['1503']
    payload.meta.universeCoverage = COVERAGE
    payload.meta.closeEvidence = {
      schemaVersion: 1,
      rows: { 1503: buildCloseEvidence('1503', row, payload.date) },
    }
    const first = await writeClosePricesCreateOnly(payload.date, payload)
    expect(first.outcome).toBe('sealed')
    expect((await readClosePricesWithHash(payload.date)).sourceRecordHash).toBe(hashRecord(payload))
    expect((await readClosePrices(payload.date)).meta.closeEvidence).toEqual(
      payload.meta.closeEvidence
    )
    expect((await writeClosePricesCreateOnly(payload.date, payload)).outcome).toBe('sealed_noop')
    const changed = structuredClone(payload)
    changed.meta.closeEvidence.rows['1503'].certification.reason = 'CHANGED'
    expect((await writeClosePricesCreateOnly(payload.date, changed)).outcome).toBe(
      'sealed_conflict'
    )
    expect((await readClosePricesWithHash(payload.date)).sourceRecordHash).toBe(
      first.sourceRecordHash
    )
    expect(
      (await readClosePrices(payload.date)).meta.closeEvidence.rows['1503'].certification.reason
    ).not.toBe('CHANGED')
    changed.meta.extra = true
    expect(() => assertClosePricePayload(changed)).toThrow(/shapes/)
    const oldShape = validPayload()
    oldShape.meta.closeEvidence = payload.meta.closeEvidence
    delete oldShape.meta.diagnostics
    expect(() => assertClosePricePayload(oldShape)).toThrow(/shapes/)
  })
  it('sealed legacy snapshots are not backfilled with S4 proof', async () => {
    useGcsPrimary()
    const legacy = validPayload()
    legacy.meta.universeCoverage = COVERAGE
    await writeClosePricesCreateOnly(legacy.date, legacy)
    const attempted = structuredClone(legacy)
    attempted.meta.closeEvidence = {
      schemaVersion: 1,
      rows: { 1503: buildCloseEvidence('1503', legacy.prices['1503'], legacy.date) },
    }
    expect((await writeClosePricesCreateOnly(legacy.date, attempted)).outcome).toBe(
      'sealed_conflict'
    )
    expect((await readClosePrices(legacy.date)).meta.closeEvidence).toBeUndefined()
  })

  it('PD-101 S2: rerun with different meta.collectedAt returns sealed_noop while preserving first-sealed bytes and sourceRecordHash', async () => {
    useGcsPrimary()
    const firstPayload = validPayload()
    firstPayload.meta.universeCoverage = COVERAGE
    firstPayload.meta.collectedAt = '2026-06-18T14:00:00.000Z'

    const first = await writeClosePricesCreateOnly(firstPayload.date, firstPayload)
    expect(first.outcome).toBe('sealed')

    const rerunPayload = structuredClone(firstPayload)
    rerunPayload.meta.collectedAt = '2026-06-18T14:05:30.000Z'
    const rerun = await writeClosePricesCreateOnly(rerunPayload.date, rerunPayload)

    expect(rerun.outcome).toBe('sealed_noop')
    expect(rerun.sourceRecordHash).toBe(first.sourceRecordHash)
    expect(rerun.existingSourceRecordHash).toBe(first.sourceRecordHash)
    expect(rerun.attemptedSourceRecordHash).toBe(hashRecord(rerunPayload))
    expect(rerun.attemptedSourceRecordHash).not.toBe(first.sourceRecordHash)

    // Stored bytes and hash stay pinned to the first-sealed snapshot.
    const stored = await readClosePricesWithHash(firstPayload.date)
    expect(stored.sourceRecordHash).toBe(first.sourceRecordHash)
    expect(stored.payload.meta.collectedAt).toBe('2026-06-18T14:00:00.000Z')

    // A genuine price change still produces sealed_conflict and never overwrites.
    const differentPrice = structuredClone(firstPayload)
    differentPrice.meta.collectedAt = '2026-06-18T14:06:00.000Z'
    differentPrice.prices['1503'].close = 242.0
    const conflict = await writeClosePricesCreateOnly(differentPrice.date, differentPrice)
    expect(conflict.outcome).toBe('sealed_conflict')
    expect(conflict.sourceRecordHash).toBe(first.sourceRecordHash)
    expect((await readClosePrices(firstPayload.date)).prices['1503'].close).toBe(241.5)

    // Changing only meta.universeCoverage (same prices/date/asOf) still produces sealed_conflict.
    const differentCoverage = structuredClone(firstPayload)
    differentCoverage.meta.collectedAt = '2026-06-18T14:07:00.000Z'
    differentCoverage.meta.universeCoverage = {
      status: 'partial',
      missingHoldingsPortfolios: ['p2'],
      conflictingHoldingsPortfolios: [],
      unresolvedIdentityCodes: [],
    }
    const coverageConflict = await writeClosePricesCreateOnly(
      differentCoverage.date,
      differentCoverage
    )
    expect(coverageConflict.outcome).toBe('sealed_conflict')
    expect(coverageConflict.sourceRecordHash).toBe(first.sourceRecordHash)
    expect((await readClosePrices(firstPayload.date)).meta.universeCoverage).toEqual(COVERAGE)
  })

  it('uses the close-price remote key format', () => {
    expect(getClosePriceKey('2026-06-18')).toBe('close-price/2026-06-18.json')
  })

  it('round-trips a shioaji-raw close-price payload through the hybrid store', async () => {
    await writeClosePrices('2026-06-18', validPayload())

    const files = await readdir(tmpDir)
    expect(files).toContain('2026-06-18.json')

    const readBack = await readClosePrices('2026-06-18')
    expect(readBack).toMatchObject({
      date: '2026-06-18',
      basis: 'shioaji-raw',
      prices: {
        1503: {
          close: 241.5,
          exchange: 'TSE',
        },
      },
    })

    const readWithMeta = await readClosePricesWithMeta('2026-06-18')
    expect(readWithMeta).toMatchObject({
      payload: {
        date: '2026-06-18',
        basis: 'shioaji-raw',
      },
      meta: {
        source: 'local',
        degraded: false,
        degradedReason: null,
      },
    })
  })

  it('assertPayload accepts a positive optional previousClose, rejects non-positive / non-finite', () => {
    const withPrev = (previousClose) =>
      validPayload({
        prices: {
          1503: { close: 241.5, previousClose, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
        },
      })
    // Present + positive → accepted.
    expect(() => assertClosePricePayload(withPrev(230))).not.toThrow()
    // Absent → accepted (single-session kbar window).
    expect(() =>
      assertClosePricePayload(
        validPayload({
          prices: { 1503: { close: 241.5, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' } },
        })
      )
    ).not.toThrow()
    // Present but non-positive / non-finite → rejected.
    expect(() => assertClosePricePayload(withPrev(0))).toThrow(
      '[close-price-store] prices.1503.previousClose must be a positive number when present'
    )
    expect(() => assertClosePricePayload(withPrev(-5))).toThrow(
      'previousClose must be a positive number'
    )
    expect(() => assertClosePricePayload(withPrev('x'))).toThrow(
      'previousClose must be a positive number'
    )
  })

  it('assertPayload rejects a present-null previousClose: optional means ABSENT, not null (Codex R8)', () => {
    expect(() =>
      assertClosePricePayload(
        validPayload({
          prices: {
            1503: {
              close: 241.5,
              previousClose: null,
              ts: '2026-06-18T13:30:00+08:00',
              exchange: 'TSE',
            },
          },
        })
      )
    ).toThrow('previousClose must be a positive number')
  })

  it.each([
    ['the boolean true', true],
    ['the string "241.5"', '241.5'],
    ['a one-element array', [241.5]],
    ['null', null],
  ])(
    'assertPayload rejects a close that is %s — a value Number() would coerce is not a number (Codex R6)',
    (_label, close) => {
      expect(() =>
        assertClosePricePayload(
          validPayload({
            prices: { 1503: { close, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' } },
          })
        )
      ).toThrow('[close-price-store] prices.1503.close must be a positive number')
      expect(() =>
        assertClosePricePayload(
          validPayload({
            prices: {
              1503: {
                close: 241.5,
                previousClose: '230',
                ts: '2026-06-18T13:30:00+08:00',
                exchange: 'TSE',
              },
            },
          })
        )
      ).toThrow('previousClose must be a positive number')
    }
  )

  it('assertPayload rejects missing basis and invalid price rows', () => {
    expect(() => assertClosePricePayload(validPayload({ basis: 'finmind-adjusted' }))).toThrow(
      '[close-price-store] payload.basis must be shioaji-raw'
    )
    expect(() =>
      assertClosePricePayload(
        validPayload({
          prices: {
            1503: { close: 0, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
          },
        })
      )
    ).toThrow('[close-price-store] prices.1503.close must be a positive number')
  })

  it('never deletes a dated close snapshot (HPI §2.2 v13): keys older than retainDays are reported as retained, metadata and tombstones ignored', async () => {
    const result = await pruneOldClosePrices(3, {
      now: new Date('2026-06-18T00:00:00.000Z'),
      list: async () => [
        { key: 'close-price/2018-01-02.json' },
        { key: 'close-price/2026-06-10.json' },
        { key: 'close-price/2026-06-15.json' },
        { key: 'close-price/latest.json' },
        { key: 'close-price/2026-06-10.json.tombstone' },
      ],
    })

    // the enumeration ran (both old keys were seen) and nothing was deleted; the
    // on-disk witness is the default-enumerator case below (the file must still exist)
    expect(result.immutableRetained).toEqual([
      'close-price/2018-01-02.json',
      'close-price/2026-06-10.json',
    ])
    expect(result.deleted).toEqual([])
  })

  it('default prune keeps every local snapshot and only sweeps stale tombstones', async () => {
    await writeFile(
      path.join(tmpDir, '2020-01-01.json'),
      JSON.stringify(validPayload({ date: '2020-01-01', asOf: '2020-01-01T13:30:00+08:00' })),
      'utf8'
    )
    await writeFile(path.join(tmpDir, '2020-01-01.json.tombstone'), '{}', 'utf8')
    await writeClosePrices('2026-06-18', validPayload())

    const result = await pruneOldClosePrices(10, {
      now: new Date('2026-06-18T00:00:00.000Z'),
    })

    expect(result.deleted).toEqual([])
    expect(result.immutableRetained).toContain('2020-01-01.json')
    expect(result.tombstonesSwept).toBe(1)
    const files = await readdir(tmpDir)
    expect(files).toContain('2026-06-18.json')
    expect(files).toContain('2020-01-01.json')
    expect(files).not.toContain('2020-01-01.json.tombstone')
  })
})

describe('api/_lib/close-price-store · READ is a finite shape union, not an allowlist (HPI §2.2 v12, Codex R2 on #1125)', () => {
  let tmpDir = ''
  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'close-price-store-shapes-'))
    process.env.CLOSE_PRICE_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'
    process.env.BLOB_READ_WRITE_TOKEN = 'unit-test-token'
    process.env.GCS_BUCKET_PRIVATE = 'unit-test-private'
  })
  afterEach(async () => {
    process.env = { ...originalEnv }
    gcsFake.current = null
    await rm(tmpDir, { recursive: true, force: true })
  })

  it.each([
    ['S0 (pre-2026-06-18)', META_S0],
    ['S1 (+skippedNonEquity)', META_S1],
    ['S2 (+trackedTotal/noDataSkips/noDataSkipCodes)', META_S2],
    ['S3 (+diagnostics, current)', META_S3],
    ['S3 + universeCoverage', { ...META_S3, universeCoverage: COVERAGE }],
  ])('accepts the historical shape %s on READ', (_label, meta) => {
    expect(() => assertClosePricePayload(validPayload({ meta }))).not.toThrow()
  })

  it.each([
    ['{}', {}],
    ['a subset that no collector wrote', { source: 'shioaji', collector: 'x' }],
    [
      'S3 minus priceCount',
      (() => {
        const { priceCount: _p, ...rest } = META_S3
        void _p
        return rest
      })(),
    ],
    ['S3 plus an unknown key', { ...META_S3, extra: 1 }],
    ['S1 plus S3-only diagnostics (a mixed shape)', { ...META_S1, diagnostics: 0 }],
  ])('rejects %s on READ: the key set matches none of the shapes', (_label, meta) => {
    expect(() => assertClosePricePayload(validPayload({ meta }))).toThrow(
      /match none of the known snapshot shapes/u
    )
  })

  it('universeCoverage may only accompany the current shape', () => {
    expect(() =>
      assertClosePricePayload(validPayload({ meta: { ...META_S1, universeCoverage: COVERAGE } }))
    ).toThrow(/universeCoverage only exists on the current shape, got S1/u)
  })

  it('rejects an unknown top-level key on READ', () => {
    expect(() => assertClosePricePayload(validPayload({ extra: 1 }))).toThrow(
      "[close-price-store] payload has unexpected key 'extra'"
    )
    expect(() =>
      assertClosePricePayload(validPayload({ meta: META_S3, sourceRecordHash: 'x' }))
    ).toThrow(/unexpected key 'sourceRecordHash'/u)
  })

  it('WRITE requires errors, the current shape and universeCoverage — each miss is the collector_bug reason', () => {
    const bug = (payload) => {
      let caught = null
      try {
        assertClosePriceWritePayload(payload)
      } catch (error) {
        caught = error
      }
      expect(caught, 'expected a write-schema refusal').toBeTruthy()
      expect(caught.reason).toBe(COLLECTOR_BUG)
      return caught.message
    }
    const { errors: _e, ...withoutErrors } = validPayload({
      meta: { ...META_S3, universeCoverage: COVERAGE },
    })
    void _e
    expect(bug(withoutErrors)).toMatch(/is missing 'errors'/u)
    expect(bug(validPayload({ meta: META_S3 }))).toMatch(/universeCoverage is required on write/u)
    // a legacy shape carrying coverage is already refused by the READ rules the write path shares
    expect(bug(validPayload({ meta: { ...META_S2, universeCoverage: COVERAGE } }))).toMatch(
      /universeCoverage only exists on the current shape, got S2/u
    )
    expect(bug(validPayload({ meta: META_S0 }))).toMatch(
      /must carry the current key set on write, got S0/u
    )
    expect(() =>
      assertClosePriceWritePayload(
        validPayload({ meta: { ...META_S3, universeCoverage: COVERAGE } })
      )
    ).not.toThrow()
  })

  it('errors absent on a legacy snapshot reads back as [] from every reader; the hash stays that of the stored bytes', async () => {
    const legacy = validPayload({
      date: '2026-06-17',
      asOf: '2026-06-17T13:30:00+08:00',
      meta: META_S0,
    })
    delete legacy.errors
    await writeClosePrices('2026-06-17', legacy)

    const plain = await readClosePrices('2026-06-17')
    expect(plain.errors).toEqual([])
    expect(plain.meta).toEqual(META_S0)
    const withMeta = await readClosePricesWithMeta('2026-06-17')
    expect(withMeta.payload.errors).toEqual([])
    const hashed = await readClosePricesWithHash('2026-06-17')
    expect(hashed.payload.errors).toEqual([])
    // the receipt hash is of what is STORED (no errors key), not of the normalised view
    expect(hashed.sourceRecordHash).toBe(hashRecord(legacy))
    expect(hashed.sourceRecordHash).not.toBe(hashRecord({ ...legacy, errors: [] }))
  })

  it('close supersession binds to the sealed hash: a mismatch writes nothing, the exact hash writes once', async () => {
    useGcsPrimary()
    const sealed = await writeClosePricesCreateOnly(
      '2026-06-18',
      validPayload({ meta: { ...META_S3, universeCoverage: COVERAGE } })
    )
    expect(sealed.outcome).toBe('sealed')
    const record = (supersededSha256) => ({
      schemaVersion: 1,
      marketDate: '2026-06-18',
      sourceKey: 'close-price/2026-06-18.json',
      supersededSha256,
      reason: 'bad feed',
      createdBy: 'ops',
      createdAt: '2026-06-19T00:00:00.000Z',
    })
    await expect(writeClosePriceSupersession(record('0'.repeat(64)))).rejects.toMatchObject({
      code: 'SUPERSESSION_HASH_MISMATCH',
    })
    expect(await readClosePriceSupersession('2026-06-18')).toBeNull()
    await expect(
      writeClosePriceSupersession(record(sealed.sourceRecordHash))
    ).resolves.toMatchObject({
      outcome: 'written',
      sourceKey: 'close-price/supersessions/2026-06-18.json',
    })
    expect((await readClosePriceSupersession('2026-06-18')).record).toEqual(
      record(sealed.sourceRecordHash)
    )
    // no snapshot sealed for the day → refused too
    await expect(
      writeClosePriceSupersession({
        ...record(sealed.sourceRecordHash),
        marketDate: '2026-06-19',
        sourceKey: 'close-price/2026-06-19.json',
      })
    ).rejects.toThrow(/no snapshot sealed for that day/u)
  })
})

describe('api/_lib/close-price-store · sealed writes require an effective gcs primary (#1119 F1)', () => {
  const DATE = '2026-06-18'
  const BUCKET = 'unit-test-private'
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'close-price-seal-guard-'))
    process.env.CLOSE_PRICE_DATA_DIR = tmpDir
    process.env.BLOB_READ_WRITE_TOKEN = 'unit-test-token'
    process.env.GCS_BUCKET_PRIVATE = BUCKET
  })

  afterEach(async () => {
    process.env = { ...originalEnv }
    gcsFake.current = null
    await rm(tmpDir, { recursive: true, force: true })
  })

  const sealedA = () => validPayload({ meta: { ...META_S3, universeCoverage: COVERAGE } })
  function attemptedB() {
    const payload = sealedA()
    payload.prices['1503'] = { ...payload.prices['1503'], close: 999 }
    return payload
  }
  /** GCS already holds sealed snapshot A for the day. */
  function sealedRemote() {
    const gcs = createGcsMock()
    gcs.setObject(BUCKET, getClosePriceKey(DATE), sealedA(), { generation: '5' })
    gcsFake.current = gcs
    return gcs
  }
  /** @param {any} object */
  const bytes = (object) =>
    object && { body: object.body.toString(), generation: object.generation }
  const localJson = async () =>
    (await readdir(tmpDir, { recursive: true })).filter((name) => String(name).endsWith('.json'))

  it.each([
    [
      'a local primary with shadowWrite (the overwrite path)',
      { STORAGE_PRIMARY_CLOSE_PRICE: 'local', STORAGE_SHADOW_WRITE_CLOSE_PRICE: 'true' },
      {},
    ],
    ['a local primary without shadowWrite', { STORAGE_PRIMARY_CLOSE_PRICE: 'local' }, {}],
    [
      'a gcs env but a per-call local override',
      { STORAGE_PRIMARY_CLOSE_PRICE: 'gcs' },
      { storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: true } },
    ],
  ])(
    'refuses a create-only seal under %s before writing any backend',
    async (_label, env, options) => {
      Object.assign(process.env, env)
      const gcs = sealedRemote()
      const before = bytes(gcs.readObject(BUCKET, getClosePriceKey(DATE)))

      await expect(writeClosePricesCreateOnly(DATE, attemptedB(), options)).rejects.toMatchObject({
        code: CLOSE_PRICE_STORE_NOT_REMOTE,
      })

      expect(bytes(gcs.readObject(BUCKET, getClosePriceKey(DATE)))).toEqual(before)
      expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
      expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
      expect(await localJson()).toEqual([])
    }
  )

  it('refuses a supersession under a local primary without writing', async () => {
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'
    process.env.STORAGE_SHADOW_WRITE_CLOSE_PRICE = 'true'
    const gcs = sealedRemote()

    await expect(
      writeClosePriceSupersession({
        schemaVersion: 1,
        marketDate: DATE,
        sourceKey: getClosePriceKey(DATE),
        supersededSha256: hashRecord(sealedA()),
        reason: 'bad feed',
        createdBy: 'ops',
        createdAt: '2026-06-19T00:00:00.000Z',
      })
    ).rejects.toMatchObject({ code: CLOSE_PRICE_STORE_NOT_REMOTE })

    expect(gcs.gcsWriteImpl).not.toHaveBeenCalled()
    expect(gcs.gcsWriteIfGenerationImpl).not.toHaveBeenCalled()
    expect(await localJson()).toEqual([])
  })

  it('keeps local reads for a rollback', async () => {
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'
    // the legacy LWW writer plants the local copy a rollback would read
    await writeClosePrices(DATE, sealedA())
    expect((await readClosePricesWithHash(DATE))?.sourceRecordHash).toBe(hashRecord(sealedA()))
  })
})

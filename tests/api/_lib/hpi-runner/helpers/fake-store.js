// @ts-check
// PR-HPI-3e test helper · the real HPI store + the real hybrid store over an in-memory GCS (generation
// tokens, preconditions, prefix list) with fault hooks, plus golden sources that serve the 30-day chain
// fixture through the envelope composer's injected readers. Not a test file.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach } from 'vitest'
import { __resetGcsBreakerForTest } from '../../../../../api/_lib/hybrid-store.js'
import * as store from '../../../../../api/_lib/holdings-price-index-store.js'

export const GCS_POLICY = { primary: 'gcs', shadowRead: false, shadowWrite: false }
export const resolvePolicyIdImpl = (pid) =>
  ({ golden: 'policy-golden', other: 'policy-other', me: 'policy-me' })[pid] ?? null

/**
 * An in-memory GCS. `hooks.before(op, key)` runs before every op and may throw (fault injection);
 * `hooks.afterWrite(key, generation)` runs after a successful write and may throw (an "ambiguous" commit:
 * the write landed but the caller sees an error).
 */
export function createFakeGcs() {
  /** @type {Map<string, { body: string, generation: number }>} */
  const objects = new Map()
  let nextGeneration = 1000
  const hooks = {
    before: /** @type {null | ((op: string, key: string) => void | Promise<void>)} */ (null),
    afterWrite: /** @type {null | ((key: string, generation: number) => void)} */ (null),
  }
  const calls = /** @type {Array<{ op: string, key: string }>} */ ([])
  const gcs = {
    objects,
    hooks,
    calls,
    read(key) {
      const o = objects.get(key)
      return o ? JSON.parse(o.body) : null
    },
    generation(key) {
      return objects.get(key)?.generation ?? null
    },
    put(key, payload) {
      nextGeneration += 1
      objects.set(key, { body: JSON.stringify(payload), generation: nextGeneration })
      return nextGeneration
    },
    async gcsWriteIfGenerationImpl(_bucket, key, body, expectedGeneration) {
      calls.push({ op: 'write', key })
      if (hooks.before) await hooks.before('write', key)
      const existing = objects.get(key)
      const current = existing ? existing.generation : 0
      if (Number(expectedGeneration) !== current) {
        const error = new Error(
          `precondition failed for ${key}: expected ${expectedGeneration}, have ${current}`
        )
        // @ts-ignore
        error.code = 412
        throw error
      }
      nextGeneration += 1
      objects.set(key, { body: String(body), generation: nextGeneration })
      if (hooks.afterWrite) hooks.afterWrite(key, nextGeneration)
      return { generation: nextGeneration }
    },
    async gcsReadWithVersionImpl(_bucket, key) {
      calls.push({ op: 'read', key })
      if (hooks.before) await hooks.before('read', key)
      const existing = objects.get(key)
      if (!existing) return null
      return { body: Buffer.from(existing.body), generation: existing.generation }
    },
    async gcsListPrefixImpl(_bucket, prefix) {
      calls.push({ op: 'list', key: prefix })
      if (hooks.before) await hooks.before('list', prefix)
      return {
        items: [...objects.keys()]
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key, pathname: key })),
        cursor: null,
        nextCursor: null,
      }
    },
  }
  return gcs
}
export const storeOptionsFor = (gcs, extra = {}) => ({
  storagePolicyOverride: GCS_POLICY,
  resolvePolicyIdImpl,
  gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl,
  gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl,
  gcsListPrefixImpl: gcs.gcsListPrefixImpl,
  ...extra,
})

/** per-test isolated local mirror + breaker reset (the hybrid store keeps a local copy under STORAGE_LOCAL_DATA_DIR) */
export function useIsolatedStore() {
  let dataDir = ''
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-runner-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    store.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
  })
  afterEach(() => {
    delete process.env.STORAGE_LOCAL_DATA_DIR
    delete process.env.GCS_BUCKET_PRIVATE
    rmSync(dataDir, { recursive: true, force: true })
    store.__resetHoldingsPriceIndexStoresForTest()
    __resetGcsBreakerForTest()
  })
  return () => dataDir
}

export const fixture = (name) =>
  JSON.parse(readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi', `${name}.json`), 'utf8'))
export const chain = fixture('golden-chain-30d-v1')
export const ECONOMIC_DATES = chain.economicDates

/** the source-side views the golden envelopes were sealed from */
const evidenceOf = (snapshot) =>
  snapshot
    ? {
        sourceKey: snapshot.sourceKey,
        sourceRecordHash: snapshot.sourceRecordHash,
        payload: {
          economicDate: snapshot.economicDate,
          sealedAt: snapshot.sealedAt,
          rows: [...snapshot.rows],
        },
        versionToken: 'v1',
      }
    : null
const closeOf = (snapshot) =>
  snapshot
    ? {
        sourceKey: snapshot.sourceKey,
        sourceRecordHash: snapshot.sourceRecordHash,
        payload: {
          date: snapshot.marketDate,
          asOf: `${snapshot.marketDate}T13:30:00.000Z`,
          prices: Object.fromEntries(
            snapshot.rows.map((row) => [
              row.code,
              { close: Number(row.close), ts: 0, exchange: 'TWSE' },
            ])
          ),
          meta: {},
        },
      }
    : null

/**
 * Golden sources for portfolio `golden`: evidence / close per economic date from the chain fixture, identities
 * and certificates constant, the 0050 split served by `certificateFor`. Mutable maps let a test change the
 * evidence of a day (revision), remove a day (holdings_missing) or add a supersession.
 */
export function goldenSources() {
  const evidence = new Map()
  const close = new Map()
  for (const o of chain.observations) {
    const e = structuredClone(o.envelope) // tests mutate rows; never leak into the shared fixture
    evidence.set(e.observationDate, evidenceOf(e.holdings.current))
    close.set(e.observationDate, closeOf(e.prices.current))
  }
  const identities = structuredClone(chain.observations[0].envelope.instrumentIdentities)
  const certificates = structuredClone(chain.observations[0].envelope.coverageCertificates)
  const actions = structuredClone(chain.observations[10].envelope.corporateActions)
  const evidenceSupersession = new Map()
  const closeSupersession = new Map()
  const calls = /** @type {string[]} */ ([])
  const deps = {
    readEvidence: async (pid, date) => {
      calls.push(`evidence ${date}`)
      return pid === 'golden' ? (evidence.get(date) ?? null) : null
    },
    readEvidenceSupersession: async (pid, date) =>
      evidenceSupersession.get(`${pid}:${date}`) ?? null,
    readClose: async (date) => {
      calls.push(`close ${date}`)
      return close.get(date) ?? null
    },
    readCloseSupersession: async (date) => closeSupersession.get(date) ?? null,
    certifyIdentities: async () => ({ status: 'certified', instrumentIdentities: identities }),
    certificateFor: async ({ code }) => ({
      certificate: certificates.find((row) => row.code === code),
      corporateActions: actions.filter((row) => row.code === code),
    }),
  }
  return { deps, evidence, close, evidenceSupersession, closeSupersession, calls }
}

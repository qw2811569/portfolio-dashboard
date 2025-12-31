import { describe, expect, it, vi } from 'vitest'

import { runBenchmarkLaneVerification } from '../../scripts/verify-benchmark-price-return.mjs'
import {
  getBenchmarkVerdictKey,
  BENCHMARK_VERIFY_STATE_KEY,
} from '../../api/_lib/benchmark-verify-store.js'
import { getBenchmarkSnapshotStoreKey } from '../../api/_lib/benchmark-snapshot-store.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'
import { mergeBenchmarkSnapshotForWrite } from '../../api/_lib/benchmark-price-return-writer.js'

const S = '2026-02-24'
const P = '2026-02-11'
const T = '2026-02-23'
const NOW = new Date('2026-02-23T20:30:00.000Z')
const ROWS = [
  { date: P, close: 100 },
  { date: T, close: 102 },
]

function store() {
  const objects = new Map()
  let generation = 100
  return {
    objects,
    resolveStoragePolicy: () => ({ primary: 'gcs' }),
    seed(key, payload) {
      objects.set(key, { payload: structuredClone(payload), generation: ++generation })
    },
    async readWithVersion(key) {
      const object = objects.get(key)
      return object
        ? { payload: structuredClone(object.payload), versionToken: String(object.generation) }
        : null
    },
    async writeIfVersion(key, payload, token) {
      const actual = objects.get(key)?.generation ?? 0
      if (actual !== Number(token ?? 0))
        throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
      objects.set(key, { payload: structuredClone(payload), generation: ++generation })
      return { versionToken: String(generation) }
    },
  }
}

function payload() {
  const incoming = normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date: S,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: '2026-02-23T19:00:00.000Z',
  })
  const { lane } = buildPriceReturnLaneForTarget({ rows: ROWS, target: T, previous: P })
  return mergeBenchmarkSnapshotForWrite({
    incoming,
    lane,
    observation: { target: T, previous: P },
    isCurrentDate: true,
    identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
    attemptAt: '2026-02-23T19:00:00.000Z',
  }).payload
}

function input(benchmarkStore, verifyStore, extra = {}) {
  return {
    now: NOW,
    runId: 'hostile-r9',
    writerEpoch: '2026-01-01', // these fixtures predate the real writer epoch
    windowDays: 0,
    benchmarkStore,
    verifyStore,
    fetchRaw: vi.fn(async () => ROWS),
    notify: vi.fn(async () => ({ ok: true })),
    resolve: vi.fn(async () => ({ ok: true, resolved: [] })),
    logger: { warn() {}, info() {}, error() {} },
    ...extra,
  }
}

describe('Round 9 hostile verifier paths', () => {
  it('repeated verdict CAS conflicts exhaust attempts: no verdict, failed run and per-S failure receipt', async () => {
    const b = store()
    const v = store()
    b.seed(getBenchmarkSnapshotStoreKey(S), payload())
    const write = v.writeIfVersion.bind(v)
    v.writeIfVersion = async (key, value, token) => {
      if (key === getBenchmarkVerdictKey(S))
        throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
      return write(key, value, token)
    }
    const result = await runBenchmarkLaneVerification(input(b, v, { maxAttempts: 2 }))
    expect(result.ok).toBe(false)
    expect(v.objects.has(getBenchmarkVerdictKey(S))).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          date: S,
          stage: 'verdict',
          error: expect.stringContaining('did not settle'),
        }),
      ])
    )
    expect(
      v.objects.get('snapshot/benchmark-verify/receipts/hostile-r9.json').payload.failures
    ).toEqual(result.failures)
  })

  it('alert state CAS conflict is a run failure, even after verdict persisted', async () => {
    const b = store()
    const v = store()
    b.seed(getBenchmarkSnapshotStoreKey(S), payload())
    const write = v.writeIfVersion.bind(v)
    v.writeIfVersion = async (key, value, token) => {
      if (key === BENCHMARK_VERIFY_STATE_KEY)
        throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
      return write(key, value, token)
    }
    const result = await runBenchmarkLaneVerification(input(b, v))
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'alert_state' })])
    )
    expect(v.objects.has(BENCHMARK_VERIFY_STATE_KEY)).toBe(false)
  })

  it('rejects an invalid persisted alert state instead of replacing its history', async () => {
    const b = store()
    const v = store()
    b.seed(getBenchmarkSnapshotStoreKey(S), payload())
    v.seed(BENCHMARK_VERIFY_STATE_KEY, {
      schemaVersion: 999,
      entries: { [S]: { alertOpen: true } },
    })
    const result = await runBenchmarkLaneVerification(input(b, v))
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'alert_state' })])
    )
    expect(v.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload.schemaVersion).toBe(999)
  })

  it('LNY window fetch starts at earliest P before first S, retaining the pre-holiday endpoint', async () => {
    const b = store()
    const v = store()
    b.seed(getBenchmarkSnapshotStoreKey(S), payload())
    const fetchRaw = vi.fn(async () => ROWS)
    const result = await runBenchmarkLaneVerification(input(b, v, { fetchRaw }))
    expect(result.ok).toBe(true)
    expect(result.receipt.rawWindow.from).toBe(P)
    expect(fetchRaw).toHaveBeenCalledWith(P, S)
    expect(v.objects.get(getBenchmarkVerdictKey(S)).payload.verdict).toBe('verified')
  })

  it('verdict primary readback mismatch fails the run and keeps no success outcome for S', async () => {
    const b = store()
    const v = store()
    b.seed(getBenchmarkSnapshotStoreKey(S), payload())
    const read = v.readWithVersion.bind(v)
    v.readWithVersion = async (key) => {
      const result = await read(key)
      if (key === getBenchmarkVerdictKey(S) && result)
        return { ...result, payload: { ...result.payload, reason: 'tampered' } }
      return result
    }
    const result = await runBenchmarkLaneVerification(input(b, v))
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          date: S,
          stage: 'verdict',
          error: expect.stringContaining('readback mismatch'),
        }),
      ])
    )
    expect(result.receipt.outcomes).toEqual([])
  })
})

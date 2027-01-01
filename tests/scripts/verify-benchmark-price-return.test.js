import { describe, expect, it, vi } from 'vitest'

import {
  PRICE_RETURN_WRITER_EPOCH,
  expectedStorageDates,
  reconcileAlerts,
  runBenchmarkLaneVerification,
} from '../../scripts/verify-benchmark-price-return.mjs'
import { mergeBenchmarkSnapshotForWrite } from '../../api/_lib/benchmark-price-return-writer.js'
import {
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
} from '../../api/_lib/benchmark-snapshots.js'
import { getBenchmarkSnapshotStoreKey } from '../../api/_lib/benchmark-snapshot-store.js'
import {
  BENCHMARK_VERIFY_STATE_KEY,
  getBenchmarkVerdictKey,
} from '../../api/_lib/benchmark-verify-store.js'

// A store with real generation semantics: writes succeed only against the current generation.
function fakeStore({ primary = 'gcs', onRead } = {}) {
  const objects = new Map()
  let generation = 100
  return {
    objects,
    resolveStoragePolicy: () => ({ primary }),
    seed(key, payload) {
      generation += 1
      objects.set(key, { payload: structuredClone(payload), generation })
      return String(generation)
    },
    async readWithVersion(key) {
      const override = onRead?.(key)
      if (override !== undefined) return override
      const object = objects.get(key)
      return object
        ? { payload: structuredClone(object.payload), versionToken: String(object.generation) }
        : null
    },
    async writeIfVersion(key, payload, token) {
      const expected = token == null ? 0 : Number(token)
      const current = objects.get(key)?.generation ?? 0
      if (expected !== current)
        throw Object.assign(new Error('conflict'), { code: 'VERSION_CONFLICT' })
      generation += 1
      objects.set(key, { payload: structuredClone(payload), generation })
      return { versionToken: String(generation) }
    },
  }
}

// run at 2026-09-24 04:30 Asia/Taipei; S = 09-24 owns (P,T) = (09-22, 09-23)
const NOW = new Date('2026-09-23T20:30:00.000Z')
const S = '2026-09-24'
const P = '2026-09-22'
const T = '2026-09-23'

function benchmarkPayload({ rows, date = S, previous = P, target = T }) {
  const incoming = normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: '2026-09-23T19:00:00.000Z',
  })
  const { lane } = buildPriceReturnLaneForTarget({ rows, target, previous })
  return mergeBenchmarkSnapshotForWrite({
    incoming,
    lane,
    observation: { target, previous },
    isCurrentDate: true,
    identity: { releaseSha: 'a'.repeat(40), calendarFingerprint: null },
    attemptAt: '2026-09-23T19:00:00.000Z',
  }).payload
}

const R0 = [
  { date: P, close: 100 },
  { date: T, close: 102 },
]
const R1 = [
  { date: P, close: 100 },
  { date: T, close: 103 },
]

function okNotify() {
  return vi.fn(async () => ({ ok: true, action: 'created' }))
}
function okResolve() {
  return vi.fn(async () => ({ ok: true, resolved: [1] }))
}

async function run(overrides = {}) {
  return runBenchmarkLaneVerification({
    now: NOW,
    runId: 'run-a',
    writerEpoch: '2026-01-01', // these fixtures predate the real writer epoch
    fetchRaw: vi.fn(async () => R0),
    notify: okNotify(),
    resolve: okResolve(),
    logger: { info() {}, warn() {}, error() {} },
    ...overrides,
  })
}

describe('expectedStorageDates', () => {
  it('covers every calendar day of the window INCLUDING today, not the stored key list', () => {
    const dates = expectedStorageDates('2026-09-24', 60, { writerEpoch: '2026-01-01' })
    expect(dates).toHaveLength(61)
    expect(dates[0]).toBe('2026-07-26')
    expect(dates.at(-1)).toBe('2026-09-24')
  })
})

describe('writer epoch (v31 補): dates before the 3f writer went live are not verified', () => {
  it('the epoch is the first storage date that actually has a lane (09-29 read back null after its day ended)', () => {
    expect(PRICE_RETURN_WRITER_EPOCH).toBe('2026-09-30')
  })

  it('the window starts at the epoch when today−60 is earlier', () => {
    const dates = expectedStorageDates('2026-10-10', 60)
    expect(dates[0]).toBe('2026-09-30')
    expect(dates.at(-1)).toBe('2026-10-10')
    expect(dates).toHaveLength(11)
  })

  it('before the epoch the window is empty', () => {
    expect(expectedStorageDates('2026-09-29', 60)).toEqual([])
  })

  it('a scheduled run before the epoch verifies nothing, alerts nothing and drops old state', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    verifyStore.seed(BENCHMARK_VERIFY_STATE_KEY, {
      schemaVersion: 1,
      entries: {
        '2026-08-19': {
          lastVerdict: 'missing_key',
          badScheduledRuns: 1,
          lastCountedScheduledSlot: '2026-09-28',
          alertOpen: false,
          pendingResolve: false,
        },
      },
    })
    const fetchRaw = vi.fn(async () => R0)
    const notify = okNotify()
    const resolve = okResolve()
    const result = await runBenchmarkLaneVerification({
      now: new Date('2026-09-28T20:30:00.000Z'), // 2026-09-29 04:30 Taipei
      scheduled: true,
      runId: 'pre-epoch',
      benchmarkStore,
      verifyStore,
      fetchRaw,
      notify,
      resolve,
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(result.ok).toBe(true)
    expect(fetchRaw).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
    expect(
      [...verifyStore.objects.keys()].some((k) => k.startsWith('snapshot/benchmark-verdict/'))
    ).toBe(false)
    expect(verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload.entries).toEqual({})
    expect(result.receipt.rawWindow).toMatchObject({ skipped: true, ok: true })
  })
})

describe('runBenchmarkLaneVerification', () => {
  it('writes a verdict for every expected date (missing keys included) and a create-only receipt', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    const gen = benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
    const result = await run({ benchmarkStore, verifyStore })

    expect(result.ok).toBe(true)
    const verdict = verifyStore.objects.get(getBenchmarkVerdictKey(S)).payload
    expect(verdict).toMatchObject({ verdict: 'verified', benchmarkGeneration: gen, storageDate: S })
    const missing = verifyStore.objects.get(getBenchmarkVerdictKey('2026-09-01')).payload
    expect(missing.verdict).toBe('missing_key')
    expect(
      verifyStore.objects.get('snapshot/benchmark-verify/receipts/run-a.json').payload
    ).toMatchObject({
      runId: 'run-a',
      window: { to: S, days: 61 },
      failures: [],
    })
  })

  it('(G2) benchmark key moved between check and write: re-read AND re-fetch raw — no false mismatch', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    const key = getBenchmarkSnapshotStoreKey(S)
    benchmarkStore.seed(key, benchmarkPayload({ rows: R0 }))
    let reads = 0
    const realRead = benchmarkStore.readWithVersion.bind(benchmarkStore)
    benchmarkStore.readWithVersion = async (k) => {
      if (k === key && (reads += 1) === 2) {
        // 3f rewrites the key with the corrected upstream close right after our first read
        benchmarkStore.seed(key, benchmarkPayload({ rows: R1 }))
      }
      return realRead(k)
    }
    const fetchRaw = vi.fn(async (startDate) => (startDate === P ? R1 : R0))
    const result = await run({ benchmarkStore, verifyStore, fetchRaw })

    const verdict = verifyStore.objects.get(getBenchmarkVerdictKey(S)).payload
    expect(verdict.verdict).toBe('verified')
    expect(verdict.benchmarkGeneration).toBe(String(benchmarkStore.objects.get(key).generation))
    expect(fetchRaw).toHaveBeenCalledWith(P, S)
    expect(result.ok).toBe(true)
  })

  it('raw fetch failure writes source_unverifiable, marks run ok=false, and does not advance alert-state badScheduledRuns', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
    verifyStore.seed(getBenchmarkVerdictKey(S), { verdict: 'verified' })
    verifyStore.seed(BENCHMARK_VERIFY_STATE_KEY, {
      schemaVersion: 1,
      entries: {
        [S]: {
          lastVerdict: 'missing_lane',
          badScheduledRuns: 1,
          lastCountedScheduledSlot: '2026-09-23',
          alertOpen: false,
          pendingResolve: false,
        },
      },
    })
    const notify = okNotify()
    const result = await run({
      benchmarkStore,
      verifyStore,
      scheduled: true,
      windowDays: 0,
      notify,
      fetchRaw: vi.fn(async () => {
        throw new Error('FinMind down')
      }),
    })
    expect(result.ok).toBe(false)
    expect(result.receipt.rawWindow.ok).toBe(false)
    expect(verifyStore.objects.get(getBenchmarkVerdictKey(S)).payload).toMatchObject({
      verdict: 'source_unverifiable',
      reason: 'fetch_failed',
    })
    expect(verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload.entries[S]).toMatchObject({
      lastVerdict: 'missing_lane',
      badScheduledRuns: 1,
      lastCountedScheduledSlot: '2026-09-23',
      alertOpen: false,
    })
    expect(notify).not.toHaveBeenCalled()
  })

  it.each([
    ['empty rows', []],
    ['missing target day', [{ date: P, close: 100 }]],
  ])(
    'HTTP 200 with %s (raw_endpoint_missing) marks ok=false and does not advance alert-state badScheduledRuns',
    async (_label, rawRows) => {
      const benchmarkStore = fakeStore()
      const verifyStore = fakeStore()
      benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
      verifyStore.seed(BENCHMARK_VERIFY_STATE_KEY, {
        schemaVersion: 1,
        entries: {
          [S]: {
            lastVerdict: 'missing_lane',
            badScheduledRuns: 1,
            lastCountedScheduledSlot: '2026-09-23',
            alertOpen: false,
            pendingResolve: false,
          },
        },
      })
      const notify = okNotify()
      const result = await run({
        benchmarkStore,
        verifyStore,
        scheduled: true,
        windowDays: 0,
        notify,
        fetchRaw: vi.fn(async () => rawRows),
      })
      expect(result.ok).toBe(false)
      expect(verifyStore.objects.get(getBenchmarkVerdictKey(S)).payload).toMatchObject({
        verdict: 'source_unverifiable',
        reason: 'raw_endpoint_missing',
      })
      expect(verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload.entries[S]).toMatchObject({
        lastVerdict: 'missing_lane',
        badScheduledRuns: 1,
        lastCountedScheduledSlot: '2026-09-23',
        alertOpen: false,
      })
      expect(notify).not.toHaveBeenCalled()
    }
  )

  it('a non-authoritative benchmark read fails the run and writes no verdict for that date', async () => {
    const localKey = getBenchmarkSnapshotStoreKey(S)
    const benchmarkStore = fakeStore({
      onRead: (k) => (k === localKey ? { payload: {}, versionToken: 'local:abc' } : undefined),
    })
    const verifyStore = fakeStore()
    const result = await run({ benchmarkStore, verifyStore })
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([expect.objectContaining({ date: S, stage: 'benchmark_read' })])
    )
    expect(verifyStore.objects.has(getBenchmarkVerdictKey(S))).toBe(false)
  })

  it('a receipt with the same runId already present → the create-only write fails the run', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    verifyStore.seed('snapshot/benchmark-verify/receipts/run-a.json', { stale: true })
    const result = await run({ benchmarkStore, verifyStore })
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'receipt' })])
    )
  })

  it('a hash mismatch fails even when Telegram succeeds and failures is empty', async () => {
    const benchmarkStore = fakeStore()
    benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
    const result = await run({
      benchmarkStore,
      verifyStore: fakeStore(),
      windowDays: 0,
      fetchRaw: async () => R1,
    })
    expect(result.receipt.counts).toEqual({ mismatch: 1 })
    expect(result.failures).toEqual([])
    expect(result.alertFailed).toBe(false)
    expect(result.ok).toBe(false)
  })

  it('a skipped alert still leaves the hash mismatch fatal', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
    const result = await run({
      benchmarkStore,
      verifyStore,
      fetchRaw: vi.fn(async () => R1), // stored lane R0 vs source R1 → mismatch → immediate P1
      notify: vi.fn(async () => ({ skipped: true, reason: 'missing_github_token' })),
    })
    expect(result.ok).toBe(false)
    expect(result.alertFailed).toBe(true)
  })

  it('refuses to run against a non-GCS primary', async () => {
    await expect(
      run({ benchmarkStore: fakeStore({ primary: 'local' }), verifyStore: fakeStore() })
    ).rejects.toThrow(/GCS primary/)
  })

  it('a malformed persisted state stops the run before any alert is sent', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    benchmarkStore.seed(getBenchmarkSnapshotStoreKey(S), benchmarkPayload({ rows: R0 }))
    verifyStore.seed(BENCHMARK_VERIFY_STATE_KEY, {
      schemaVersion: 1,
      entries: {
        [S]: {
          lastVerdict: 'mismatch',
          badScheduledRuns: -1,
          lastCountedScheduledSlot: null,
          alertOpen: true,
          pendingResolve: false,
        },
      },
    })
    const notify = okNotify()
    const resolve = okResolve()
    const result = await run({
      benchmarkStore,
      verifyStore,
      fetchRaw: vi.fn(async () => R1),
      notify,
      resolve,
    })
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: 'alert_state' })])
    )
    expect(notify).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
  })

  it('an existing state object whose JSON is null is invalid, not a fresh start', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    const gen = verifyStore.seed(BENCHMARK_VERIFY_STATE_KEY, null)
    const notify = okNotify()
    const result = await run({ benchmarkStore, verifyStore, notify })
    expect(result.ok).toBe(false)
    expect(result.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'alert_state',
          error: expect.stringContaining('null payload'),
        }),
      ])
    )
    expect(String(verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).generation)).toBe(gen)
    expect(verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload).toBeNull()
    expect(notify).not.toHaveBeenCalled()
  })

  it('the alert state is persisted and read back', async () => {
    const benchmarkStore = fakeStore()
    const verifyStore = fakeStore()
    await run({ benchmarkStore, verifyStore, scheduled: true })
    const state = verifyStore.objects.get(BENCHMARK_VERIFY_STATE_KEY).payload
    expect(state.entries[S]).toMatchObject({ lastVerdict: 'missing_key', badScheduledRuns: 1 })
  })
})

describe('reconcileAlerts · v31 G6 counting', () => {
  const outcome = (verdict, date = S) => ({
    date,
    verdict: {
      storageDate: date,
      verdict,
      reason: null,
      observation: null,
      benchmarkGeneration: null,
      runId: 'r',
      checkedAt: '2026-09-23T20:30:00.000Z',
    },
  })
  const base = { windowDates: [S], logger: { warn() {} } }

  it('the same scheduled slot twice counts once and does not alert', async () => {
    const notify = okNotify()
    const a = await reconcileAlerts({
      ...base,
      state: null,
      outcomes: [outcome('missing_lane')],
      slot: S,
      notify,
      resolve: okResolve(),
    })
    const b = await reconcileAlerts({
      ...base,
      state: a.state,
      outcomes: [outcome('missing_lane')],
      slot: S,
      notify,
      resolve: okResolve(),
    })
    expect(b.state.entries[S].badScheduledRuns).toBe(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('manual runs never count', async () => {
    const notify = okNotify()
    const a = await reconcileAlerts({
      ...base,
      state: null,
      outcomes: [outcome('missing_lane')],
      slot: null,
      notify,
      resolve: okResolve(),
    })
    expect(a.state.entries[S].badScheduledRuns).toBe(0)
  })

  it('two different slots of the same bad date alert P2 once', async () => {
    const notify = okNotify()
    const a = await reconcileAlerts({
      ...base,
      state: null,
      outcomes: [outcome('missing_lane')],
      slot: '2026-09-24',
      notify,
      resolve: okResolve(),
    })
    const b = await reconcileAlerts({
      ...base,
      state: a.state,
      outcomes: [outcome('missing_lane')],
      slot: '2026-09-25',
      notify,
      resolve: okResolve(),
    })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0]).toMatchObject({
      severity: 'P2',
      dedupeKey: `hpi-benchmark-${S}`,
    })
    expect(b.state.entries[S]).toMatchObject({ badScheduledRuns: 2, alertOpen: true })
  })

  it('bad → verified → bad restarts the count', async () => {
    const notify = okNotify()
    let s = (
      await reconcileAlerts({
        ...base,
        state: null,
        outcomes: [outcome('missing_lane')],
        slot: '2026-09-24',
        notify,
        resolve: okResolve(),
      })
    ).state
    s = (
      await reconcileAlerts({
        ...base,
        state: s,
        outcomes: [outcome('verified')],
        slot: '2026-09-25',
        notify,
        resolve: okResolve(),
      })
    ).state
    s = (
      await reconcileAlerts({
        ...base,
        state: s,
        outcomes: [outcome('missing_lane')],
        slot: '2026-09-26',
        notify,
        resolve: okResolve(),
      })
    ).state
    expect(s.entries[S].badScheduledRuns).toBe(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('mismatch alerts immediately (P1), identity_unknown immediately (P2)', async () => {
    const notify = okNotify()
    await reconcileAlerts({
      ...base,
      state: null,
      outcomes: [outcome('mismatch')],
      slot: null,
      notify,
      resolve: okResolve(),
    })
    await reconcileAlerts({
      ...base,
      state: null,
      outcomes: [outcome('identity_unknown')],
      slot: null,
      notify,
      resolve: okResolve(),
    })
    expect(notify.mock.calls.map(([input]) => input.severity)).toEqual(['P1', 'P2'])
  })

  it('verified after an open alert resolves it; a failed resolve stays pending', async () => {
    const open = {
      schemaVersion: 1,
      entries: {
        [S]: {
          lastVerdict: 'mismatch',
          badScheduledRuns: 0,
          lastCountedScheduledSlot: null,
          alertOpen: true,
          pendingResolve: false,
        },
      },
    }
    const good = await reconcileAlerts({
      ...base,
      state: open,
      outcomes: [outcome('verified')],
      slot: null,
      notify: okNotify(),
      resolve: okResolve(),
    })
    expect(good.state.entries[S]).toMatchObject({ alertOpen: false, pendingResolve: false })
    const bad = await reconcileAlerts({
      ...base,
      state: open,
      outcomes: [outcome('verified')],
      slot: null,
      notify: okNotify(),
      resolve: vi.fn(async () => ({ ok: false, reason: 'issue_list_failed' })),
    })
    expect(bad.failed).toBe(true)
    expect(bad.state.entries[S].pendingResolve).toBe(true)
  })

  it('groups recovery and expiry, retries both after a throw and keeps daily receipts', async () => {
    const open = {
      lastVerdict: 'missing_lane',
      badScheduledRuns: 2,
      lastCountedScheduledSlot: T,
      alertOpen: true,
      pendingResolve: false,
    }
    const input = {
      ...base,
      outcomes: [outcome('verified')],
      slot: S,
      notify: okNotify(),
      logger: { warn: vi.fn() },
    }
    const failed = await reconcileAlerts({
      ...input,
      state: { entries: { [P]: open, [T]: open, [S]: open } },
      resolve: async () => {
        throw new Error('private')
      },
    })
    expect(input.logger.warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(input.logger.warn.mock.calls)).not.toContain('private')
    expect(failed.actions).toHaveLength(3)
    expect(Object.values(failed.state.entries).every((e) => e.pendingResolve)).toBe(true)
    const resolve = okResolve()
    const retried = await reconcileAlerts({ ...input, state: failed.state, resolve })
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(resolve.mock.calls[0][0].comment).toContain('verified: 1')
    expect(resolve.mock.calls[0][0].comment).toContain('out_of_window: 2')
    expect(Object.keys(retried.state.entries)).toEqual([S])
    expect(retried.state.entries[S]).toMatchObject({ alertOpen: false, pendingResolve: false })
  })

  it('retries an undelivered change to P1 without repeating successfully sent dates', async () => {
    const input = {
      ...base,
      windowDates: [P, S],
      slot: S,
      resolve: okResolve(),
      outcomes: [outcome('identity_unknown', P), outcome('identity_unknown', S)],
    }
    const first = await reconcileAlerts({ ...input, state: null, notify: okNotify() })
    const outcomes = [outcome('mismatch', P), outcome('identity_unknown', S)]
    const failed = await reconcileAlerts({
      ...input,
      state: first.state,
      outcomes,
      notify: async () => {
        throw new Error('private')
      },
    })
    expect(failed.failed).toBe(true)
    const notify = okNotify()
    const retry = await reconcileAlerts({ ...input, outcomes, state: failed.state, notify })
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify.mock.calls[0][0].severity).toBe('P1')
    expect(retry.actions.map((a) => a.date)).toEqual([P])
  })

  it('a date that rolled out of the window has its open alert resolved, then is dropped', async () => {
    const old = '2026-07-01'
    const state = {
      schemaVersion: 1,
      entries: {
        [old]: {
          lastVerdict: 'mismatch',
          badScheduledRuns: 0,
          lastCountedScheduledSlot: null,
          alertOpen: true,
          pendingResolve: false,
        },
      },
    }
    const resolve = okResolve()
    const r = await reconcileAlerts({
      ...base,
      state,
      outcomes: [],
      slot: null,
      notify: okNotify(),
      resolve,
    })
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: `hpi-benchmark-${old}` })
    )
    expect(r.state.entries[old]).toBeUndefined()
  })

  it('fetch_failed and raw_endpoint_missing do not increment badScheduledRuns or fire P2, while raw_duplicate still counts', async () => {
    const notify = okNotify()
    const makeOutcome = (reason) => ({
      date: S,
      verdict: {
        storageDate: S,
        verdict: 'source_unverifiable',
        reason,
        observation: null,
        benchmarkGeneration: null,
        runId: 'r',
        checkedAt: '2026-09-23T20:30:00.000Z',
      },
    })
    const prior = {
      schemaVersion: 1,
      entries: {
        [S]: {
          lastVerdict: 'missing_lane',
          badScheduledRuns: 1,
          lastCountedScheduledSlot: '2026-09-23',
          alertOpen: false,
          pendingResolve: false,
        },
      },
    }
    const afterFetchFail = await reconcileAlerts({
      ...base,
      state: prior,
      outcomes: [makeOutcome('fetch_failed')],
      slot: S,
      notify,
      resolve: okResolve(),
    })
    expect(afterFetchFail.state.entries[S]).toEqual(prior.entries[S])
    expect(notify).not.toHaveBeenCalled()

    const afterEndpointMissing = await reconcileAlerts({
      ...base,
      state: afterFetchFail.state,
      outcomes: [makeOutcome('raw_endpoint_missing')],
      slot: S,
      notify,
      resolve: okResolve(),
    })
    expect(afterEndpointMissing.state.entries[S]).toEqual(prior.entries[S])
    expect(notify).not.toHaveBeenCalled()

    // Same-day retry that gets a real persistent anomaly (raw_duplicate) still counts slot S
    const afterDuplicate = await reconcileAlerts({
      ...base,
      state: afterEndpointMissing.state,
      outcomes: [makeOutcome('raw_duplicate')],
      slot: S,
      notify,
      resolve: okResolve(),
    })
    expect(afterDuplicate.state.entries[S]).toMatchObject({
      lastVerdict: 'source_unverifiable',
      badScheduledRuns: 2,
      lastCountedScheduledSlot: S,
      alertOpen: true,
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

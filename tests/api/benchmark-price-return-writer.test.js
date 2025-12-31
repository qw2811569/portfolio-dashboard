import { describe, expect, it } from 'vitest'

import {
  computeCalendarFingerprint,
  mergeBenchmarkSnapshotForWrite,
  readReleaseSha,
  resolveBenchmarkWriterIdentity,
  resolvePriceReturnObservation,
  writeBenchmarkSnapshotCas,
} from '../../api/_lib/benchmark-price-return-writer.js'
import {
  buildBenchmarkPriceReturnSeries,
  buildPriceReturnLaneForTarget,
  normalizeBenchmarkSnapshot,
  normalizePriceReturnWrite,
} from '../../api/_lib/benchmark-snapshots.js'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const FP = (digest) => ({
  schemaVersion: 1,
  algorithm: 'sha256-path-prefixed',
  files: ['src/lib/datetime.js', 'src/lib/market.js', 'src/lib/twse-holidays.js'],
  digest,
  coveredThrough: '2026-12-31',
})
const IDENTITY_A = { releaseSha: SHA_A, calendarFingerprint: FP('1'.repeat(64)) }
const IDENTITY_B = { releaseSha: SHA_B, calendarFingerprint: FP('2'.repeat(64)) }

// 2026-09-24 (Thu): T = 09-23 (Wed), P = 09-22 (Tue) — an ordinary week.
const S = '2026-09-24'
const OBS = { target: '2026-09-23', previous: '2026-09-22', reason: null }

function laneFor(prevClose, close, obs = OBS) {
  const { lane } = buildPriceReturnLaneForTarget({
    rows: [
      { date: obs.previous, close: prevClose },
      { date: obs.target, close },
    ],
    target: obs.target,
    previous: obs.previous,
  })
  return lane
}

function adjustedFor(date = S) {
  return normalizeBenchmarkSnapshot({
    schemaVersion: 1,
    date,
    basis: 'total-return',
    inputBasis: 'adjusted',
    close: 101,
    prevClose: 100,
    returnPct: 1,
    fetchedAt: '2026-09-24T03:00:00.000Z',
  })
}

describe('resolvePriceReturnObservation · (P,T) fixed by the storage date', () => {
  it('ordinary weekday: T is the day before, P the trading day before T', () => {
    expect(resolvePriceReturnObservation('2026-09-24')).toEqual(OBS)
  })

  it('Sat, Sun and Mon storage dates all own the same Friday observation', () => {
    const friday = { target: '2026-09-18', previous: '2026-09-17', reason: null }
    expect(resolvePriceReturnObservation('2026-09-19')).toEqual(friday)
    expect(resolvePriceReturnObservation('2026-09-20')).toEqual(friday)
    expect(resolvePriceReturnObservation('2026-09-21')).toEqual(friday)
  })

  it('holiday cluster: 09-25 and 09-28 are holidays, so P(09-29) walks back to 09-24', () => {
    expect(resolvePriceReturnObservation('2026-09-30')).toEqual({
      target: '2026-09-29',
      previous: '2026-09-24',
      reason: null,
    })
  })

  it('a start day past coveredThrough is calendar_unresolved, never a guess', () => {
    expect(resolvePriceReturnObservation('2028-01-01').reason).toBeNull()
    expect(resolvePriceReturnObservation('2028-01-02')).toEqual({
      target: null,
      previous: null,
      reason: 'calendar_unresolved',
    })
    expect(
      resolvePriceReturnObservation('2026-09-24', { coveredThrough: '2026-09-22' }).reason
    ).toBe('calendar_unresolved')
  })

  it('not a date → calendar_unresolved', () => {
    expect(resolvePriceReturnObservation('2026-9-24').reason).toBe('calendar_unresolved')
  })
})

describe('buildPriceReturnLaneForTarget · exactly (P,T), nothing older', () => {
  const rows = [
    { date: '2026-09-21', close: 90 },
    { date: '2026-09-22', close: 100 },
    { date: '2026-09-23', close: 102 },
  ]

  it('builds the exact lane from the P and T rows', () => {
    const { lane, reason } = buildPriceReturnLaneForTarget({ rows, ...OBS })
    expect(reason).toBeNull()
    expect(lane).toMatchObject({
      previousDate: '2026-09-22',
      date: '2026-09-23',
      prevClose: 100,
      close: 102,
      returnPct: 2,
    })
  })

  it('no T row → raw_not_ready (never falls back to the (P-1,P) edge it could build)', () => {
    const { lane, reason } = buildPriceReturnLaneForTarget({ rows: rows.slice(0, 2), ...OBS })
    expect({ lane, reason }).toEqual({ lane: null, reason: 'raw_not_ready' })
  })

  it('no P row → raw_gap (never pairs T with an older row)', () => {
    const { lane, reason } = buildPriceReturnLaneForTarget({
      rows: [rows[0], rows[2]],
      ...OBS,
    })
    expect({ lane, reason }).toEqual({ lane: null, reason: 'raw_gap' })
  })

  it('a raw row between P and T → calendar_conflict', () => {
    const { reason } = buildPriceReturnLaneForTarget({
      rows: [
        { date: '2026-09-24', close: 100 },
        { date: '2026-09-25', close: 101 },
        { date: '2026-09-29', close: 102 },
      ],
      target: '2026-09-29',
      previous: '2026-09-24',
    })
    expect(reason).toBe('calendar_conflict')
  })

  it('duplicate rows at an endpoint → raw_duplicate', () => {
    const { reason } = buildPriceReturnLaneForTarget({
      rows: [...rows, { date: '2026-09-23', close: 103 }],
      ...OBS,
    })
    expect(reason).toBe('raw_duplicate')
  })

  it('non-positive close → raw_invalid_close', () => {
    const { reason } = buildPriceReturnLaneForTarget({
      rows: [
        { date: '2026-09-22', close: 0 },
        { date: '2026-09-23', close: 102 },
      ],
      ...OBS,
    })
    expect(reason).toBe('raw_invalid_close')
  })
})

describe('calendar fingerprint and release SHA come from the release root', () => {
  const files = {
    '/rel/src/lib/datetime.js': Buffer.from('datetime v1'),
    '/rel/src/lib/market.js': Buffer.from('market v1'),
    '/rel/src/lib/twse-holidays.js': Buffer.from('holidays v1'),
  }
  const readFrom = (map) => (p) => {
    if (!(p in map)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return map[p]
  }

  it('changes when only datetime.js changes (the resolver imports it)', () => {
    const a = computeCalendarFingerprint('/rel', { readFile: readFrom(files) })
    const b = computeCalendarFingerprint('/rel', {
      readFile: readFrom({ ...files, '/rel/src/lib/datetime.js': Buffer.from('datetime v2') }),
    })
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(b.digest).not.toBe(a.digest)
  })

  it('length-prefixed: moving bytes across a file boundary changes the digest', () => {
    const a = computeCalendarFingerprint('/rel', { readFile: readFrom(files) })
    const b = computeCalendarFingerprint('/rel', {
      readFile: readFrom({
        ...files,
        '/rel/src/lib/datetime.js': Buffer.from('datetime v1m'),
        '/rel/src/lib/market.js': Buffer.from('arket v1'),
      }),
    })
    expect(b.digest).not.toBe(a.digest)
  })

  it('any file unreadable → null (no fallback to another tree)', () => {
    const { ['/rel/src/lib/market.js']: _dropped, ...rest } = files
    expect(computeCalendarFingerprint('/rel', { readFile: readFrom(rest) })).toBeNull()
  })

  it('release SHA only from the release manifest; absent or malformed → null', () => {
    const manifest = (targetSha) =>
      readFrom({ '/rel/.jcv-release-manifest.json': JSON.stringify({ targetSha }) })
    expect(readReleaseSha('/rel', { readFile: manifest(SHA_A) })).toBe(SHA_A)
    expect(readReleaseSha('/rel', { readFile: manifest('HEAD') })).toBeNull()
    expect(readReleaseSha('/rel', { readFile: readFrom({}) })).toBeNull()
  })

  it('resolveBenchmarkWriterIdentity on a tree without a manifest: sha null, fingerprint set', () => {
    const identity = resolveBenchmarkWriterIdentity('/rel', { readFile: readFrom(files) })
    expect(identity.releaseSha).toBeNull()
    expect(identity.calendarFingerprint.files).toEqual([
      'src/lib/datetime.js',
      'src/lib/market.js',
      'src/lib/twse-holidays.js',
    ])
  })
})

describe('normalizePriceReturnWrite · exact or null', () => {
  const lane = laneFor(100, 102)
  const valid = {
    schemaVersion: 1,
    laneOrigin: {
      releaseSha: SHA_A,
      calendarFingerprint: IDENTITY_A.calendarFingerprint,
      laneHash: lane.sourceRecordHash,
      writtenAt: '2026-09-24T03:00:00.000Z',
    },
    lastAttempt: {
      at: '2026-09-24T03:00:00.000Z',
      releaseSha: SHA_A,
      calendarFingerprint: IDENTITY_A.calendarFingerprint,
      target: OBS.target,
      previous: OBS.previous,
      status: 'ready',
      reason: null,
    },
  }

  it('accepts the exact shape', () => {
    expect(normalizePriceReturnWrite(valid, { lane })).toEqual(valid)
  })

  it.each([
    ['extra top-level key', { ...valid, extra: 1 }],
    ['missing lastAttempt', { schemaVersion: 1, laneOrigin: valid.laneOrigin }],
    ['unknown schemaVersion', { ...valid, schemaVersion: 2 }],
    [
      'laneHash not the lane hash',
      { ...valid, laneOrigin: { ...valid.laneOrigin, laneHash: 'f'.repeat(64) } },
    ],
    [
      'release SHA not 40-hex',
      { ...valid, laneOrigin: { ...valid.laneOrigin, releaseSha: 'HEAD' } },
    ],
    ['unknown status', { ...valid, lastAttempt: { ...valid.lastAttempt, status: 'degraded' } }],
    [
      'bad fingerprint',
      { ...valid, lastAttempt: { ...valid.lastAttempt, calendarFingerprint: { digest: 'x' } } },
    ],
  ])('%s → null', (_label, value) => {
    expect(normalizePriceReturnWrite(value, { lane })).toBeNull()
  })

  it('an origin next to a null lane is invalid', () => {
    expect(normalizePriceReturnWrite(valid, { lane: null })).toBeNull()
  })

  it('normalizeBenchmarkSnapshot: invalid provenance reads as null; legacy has no key at all', () => {
    const bad = normalizeBenchmarkSnapshot({
      ...adjustedFor(),
      priceReturn: lane,
      priceReturnWrite: { ...valid, extra: true },
    })
    expect(bad.priceReturnWrite).toBeNull()
    expect(Object.hasOwn(normalizeBenchmarkSnapshot(adjustedFor()), 'priceReturnWrite')).toBe(false)
  })
})

describe('mergeBenchmarkSnapshotForWrite · lane rules', () => {
  const at = '2026-09-24T03:00:00.000Z'
  const base = { incoming: adjustedFor(), observation: OBS, attemptAt: at, isCurrentDate: true }

  function stored({ lane, identity = IDENTITY_A }) {
    return mergeBenchmarkSnapshotForWrite({ ...base, identity, lane }).payload
  }

  it('fresh key + exact lane → ready, origin is this writer', () => {
    const lane = laneFor(100, 102)
    const r = mergeBenchmarkSnapshotForWrite({ ...base, identity: IDENTITY_A, lane })
    expect(r).toMatchObject({ write: true, status: 'ready', wrote: true, preserved: false })
    expect(r.payload.priceReturn).toEqual(lane)
    expect(r.payload.priceReturnWrite.laneOrigin).toMatchObject({
      releaseSha: SHA_A,
      laneHash: lane.sourceRecordHash,
    })
  })

  it('(o) existing exact + this attempt null → keep the exact lane and its origin', () => {
    const existing = stored({ lane: laneFor(100, 102) })
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      existing,
      identity: IDENTITY_B,
      lane: null,
      laneReason: 'fetch_failed',
    })
    expect(r).toMatchObject({
      status: 'kept_existing',
      reason: 'fetch_failed',
      wrote: false,
      preserved: true,
    })
    expect(r.payload.priceReturn).toEqual(existing.priceReturn)
  })

  it('(t) kept lane keeps its ORIGIN; only lastAttempt moves to the new release/calendar', () => {
    const existing = stored({ lane: laneFor(100, 102), identity: IDENTITY_A })
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      existing,
      identity: IDENTITY_B,
      lane: null,
    })
    expect(r.payload.priceReturnWrite.laneOrigin).toEqual(existing.priceReturnWrite.laneOrigin)
    expect(r.payload.priceReturnWrite.lastAttempt).toMatchObject({
      releaseSha: SHA_B,
      calendarFingerprint: IDENTITY_B.calendarFingerprint,
    })
  })

  it('existing exact + a different exact → source_conflict, existing kept', () => {
    const existing = stored({ lane: laneFor(100, 102) })
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      existing,
      identity: IDENTITY_B,
      lane: laneFor(100, 103),
    })
    expect(r.status).toBe('source_conflict')
    expect(r.payload.priceReturn).toEqual(existing.priceReturn)
    expect(r.payload.priceReturnWrite.laneOrigin).toEqual(existing.priceReturnWrite.laneOrigin)
  })

  it('existing null lane + exact → the new lane with a new origin', () => {
    const existing = stored({ lane: null })
    const lane = laneFor(100, 102)
    const r = mergeBenchmarkSnapshotForWrite({ ...base, existing, identity: IDENTITY_B, lane })
    expect(r).toMatchObject({ status: 'ready', wrote: true })
    expect(r.payload.priceReturnWrite.laneOrigin.releaseSha).toBe(SHA_B)
  })

  it('legacy exact lane without provenance → kept, origin stays null (never back-filled with this writer)', () => {
    const lane = laneFor(100, 102)
    const legacy = { ...adjustedFor(), priceReturn: lane }
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      existing: legacy,
      identity: IDENTITY_B,
      lane,
    })
    expect(r.status).toBe('ready')
    expect(r.wrote).toBe(false)
    expect(r.payload.priceReturnWrite.laneOrigin).toBeNull()
  })

  it('(ad) existing non-null lane that fails the normaliser → do not write this key', () => {
    const broken = { ...adjustedFor(), priceReturn: { ...laneFor(100, 102), returnPct: 99 } }
    expect(
      mergeBenchmarkSnapshotForWrite({
        ...base,
        existing: broken,
        identity: IDENTITY_A,
        lane: laneFor(100, 102),
      })
    ).toEqual({ write: false, status: 'degraded', reason: 'existing_lane_invalid' })
  })

  it('(x) not the wall-clock day → existing lane and origin untouched, nothing new written', () => {
    const existing = stored({ lane: null })
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      existing,
      isCurrentDate: false,
      identity: IDENTITY_B,
      lane: laneFor(100, 102),
    })
    expect(r).toMatchObject({ status: 'not_current_date', wrote: false, preserved: true })
    expect(r.payload.priceReturn).toBeNull()
    expect(r.payload.priceReturnWrite.laneOrigin).toBeNull()
  })

  it('(x) not the wall-clock day and no key → preserved:false, still no lane', () => {
    const r = mergeBenchmarkSnapshotForWrite({
      ...base,
      isCurrentDate: false,
      identity: IDENTITY_B,
      lane: laneFor(100, 102),
    })
    expect(r).toMatchObject({ status: 'not_current_date', wrote: false, preserved: false })
    expect(r.payload.priceReturn).toBeNull()
  })
})

describe('(i) a later key never changes the observation the reader already picked', () => {
  it('earliest storage date wins even when the later key carries a different hash', () => {
    const friday = { target: '2026-09-18', previous: '2026-09-17', reason: null }
    const sat = { ...adjustedFor('2026-09-19'), priceReturn: laneFor(100, 102, friday) }
    const sun = { ...adjustedFor('2026-09-20'), priceReturn: laneFor(100, 103, friday) }
    const series = buildBenchmarkPriceReturnSeries([sun, sat])
    expect(series).toHaveLength(1)
    expect(series[0]).toMatchObject({ storageDate: '2026-09-19', currentValue: 102 })
  })
})

// A store with real generation semantics: a write succeeds only against the current generation.
function fakeStore({ primary = 'gcs', initial = null, onRead, onWrite } = {}) {
  const state = { payload: initial, generation: initial ? 7 : 0, reads: 0, writes: [] }
  return {
    state,
    resolveStoragePolicy: () => ({ primary }),
    async readWithVersion() {
      state.reads += 1
      const override = onRead?.(state)
      if (override !== undefined) return override
      return state.payload
        ? { payload: state.payload, versionToken: String(state.generation) }
        : null
    },
    async writeIfVersion(_key, payload, token) {
      onWrite?.(state)
      const expected = token == null ? 0 : Number(token)
      if (expected !== state.generation) {
        throw Object.assign(new Error('version conflict'), { code: 'VERSION_CONFLICT' })
      }
      state.generation += 1
      state.payload = payload
      state.writes.push(payload)
      return { versionToken: String(state.generation) }
    },
  }
}

const wallAt = (iso) => () => new Date(iso)
const TAIPEI_S_0300 = '2026-09-23T19:00:00.000Z' // 2026-09-24 03:00 Asia/Taipei

describe('writeBenchmarkSnapshotCas · CAS loop', () => {
  const common = { incoming: adjustedFor(), observation: OBS, identity: IDENTITY_A }

  it('writes a fresh key create-only and returns the receipt', async () => {
    const store = fakeStore()
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ storageDate: S, status: 'ready', wrote: true, keyWritten: true })
    expect(store.state.writes).toHaveLength(1)
  })

  it('(D) breaker read returned null while GCS holds an exact lane → 412, re-read, exact kept', async () => {
    const exact = mergeBenchmarkSnapshotForWrite({
      incoming: adjustedFor(),
      observation: OBS,
      attemptAt: '2026-09-23T19:00:00.000Z',
      isCurrentDate: true,
      identity: IDENTITY_A,
      lane: laneFor(100, 102),
    }).payload
    const store = fakeStore({
      initial: exact,
      onRead: (state) => (state.reads === 1 ? null : undefined),
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      identity: IDENTITY_B,
      lane: null,
      laneReason: 'fetch_failed',
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(store.state.reads).toBe(2)
    expect(r).toMatchObject({ status: 'kept_existing', keyWritten: true })
    expect(store.state.payload.priceReturn).toEqual(exact.priceReturn)
  })

  it('(D) a local: token (breaker with a cached copy) → not written', async () => {
    const store = fakeStore({
      onRead: () => ({ payload: adjustedFor(), versionToken: 'local:' + 'c'.repeat(64) }),
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ status: 'degraded', reason: 'non_gcs_token', keyWritten: false })
    expect(store.state.writes).toHaveLength(0)
  })

  it('primary not GCS → not written', async () => {
    const store = fakeStore({ primary: 'local' })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ reason: 'authority_not_gcs', keyWritten: false })
    expect(store.state.reads).toBe(0)
  })

  it('(u) a 412 re-merges from the fresh read: a concurrent exact written between attempts is kept', async () => {
    const concurrent = mergeBenchmarkSnapshotForWrite({
      incoming: adjustedFor(),
      observation: OBS,
      attemptAt: '2026-09-23T19:00:00.000Z',
      isCurrentDate: true,
      identity: IDENTITY_B,
      lane: laneFor(100, 105),
    }).payload
    let injected = false
    const store = fakeStore({
      onWrite: (state) => {
        if (injected) return
        injected = true
        state.payload = concurrent
        state.generation += 1
      },
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r.status).toBe('source_conflict')
    expect(store.state.payload.priceReturn).toEqual(concurrent.priceReturn)
    expect(store.state.payload.priceReturnWrite.laneOrigin).toEqual(
      concurrent.priceReturnWrite.laneOrigin
    )
  })

  it('(ab) the wall clock is re-read per attempt: a retry after midnight writes no new lane', async () => {
    const clocks = ['2026-09-24T15:59:59.000Z', '2026-09-24T16:00:01.000Z'] // 23:59:59 → 00:00:01 Taipei
    let tick = 0
    let conflictOnce = true
    const store = fakeStore({
      onWrite: (state) => {
        if (!conflictOnce) return
        conflictOnce = false
        // another writer puts a lane-less snapshot in first: our first CAS gets a 412
        state.payload = { ...adjustedFor(), priceReturn: null }
        state.generation += 1
      },
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: () => new Date(clocks[Math.min(tick++, clocks.length - 1)]),
      store,
    })
    expect(r).toMatchObject({ status: 'not_current_date', wrote: false })
    expect(store.state.payload.priceReturn).toBeNull()
  })

  it('(hostile) a slow GCS read that crosses midnight cannot admit a fresh lane', async () => {
    let wallTime = '2026-09-24T15:59:59.000Z'
    const store = fakeStore({
      onRead: () => {
        wallTime = '2026-09-24T16:00:01.000Z'
      },
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: () => new Date(wallTime),
      store,
    })
    expect(r).toMatchObject({ status: 'not_current_date', wrote: false })
    expect(store.state.payload.priceReturn).toBeNull()
  })

  it('(y) wallClock decides, not the snapshot date: a forged day writes no lane', async () => {
    const store = fakeStore()
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt('2026-09-29T02:00:00.000Z'),
      store,
    })
    expect(r).toMatchObject({ status: 'not_current_date', wrote: false, preserved: false })
    expect(store.state.payload.priceReturn).toBeNull()
  })

  it('(p) a write failure that is not a conflict leaves the key untouched', async () => {
    const existing = mergeBenchmarkSnapshotForWrite({
      incoming: adjustedFor(),
      observation: OBS,
      attemptAt: '2026-09-23T19:00:00.000Z',
      isCurrentDate: true,
      identity: IDENTITY_A,
      lane: laneFor(100, 102),
    }).payload
    const store = fakeStore({ initial: existing })
    store.writeIfVersion = async () => {
      throw new Error('socket hang up')
    }
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 103),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ status: 'degraded', reason: 'write_failed', keyWritten: false })
    expect(store.state.payload).toBe(existing)
  })

  it('conflicts on every attempt → cas_exhausted after exactly 3 tries', async () => {
    const store = fakeStore({
      onWrite: (state) => {
        state.generation += 1
      },
    })
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ reason: 'cas_exhausted', keyWritten: false })
    expect(store.state.reads).toBe(3)
  })

  it('a read failure → not written', async () => {
    const store = fakeStore()
    store.readWithVersion = async () => {
      throw new Error('gcs down')
    }
    const r = await writeBenchmarkSnapshotCas({
      ...common,
      lane: laneFor(100, 102),
      wallClock: wallAt(TAIPEI_S_0300),
      store,
    })
    expect(r).toMatchObject({ reason: 'read_failed', keyWritten: false })
  })
})

// @ts-check
/**
 * PR-HPI-2b collector: every current-only table is fetched, bytes that parse as the table are
 * archived (object first, same-day index second), anything else is a reported failure; the
 * run's marker follows the outcome. Runs through the REAL archive store over a
 * generation-guarded fake GCS.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  JOB,
  archivedTables,
  assertMarkerScopeRegistered,
  attemptIdFor,
  buildPreannouncementUrl,
  captureTable,
  defaultMarkOutcome,
  formatCaptureDate,
  parseCliRunKind,
  resolveRunId,
  runCollectCorporateActionPreannouncements,
} from '../../scripts/collect-corporate-action-preannouncements.mjs'
import {
  __resetCorporateActionPreannouncementsStoreForTest,
  getCaptureIndexKey,
  getCaptureKey,
  listCommittedCaptures,
  sha256Hex,
} from '../../api/_lib/corporate-action-preannouncements-store.js'
import { parsePreannouncementCapture } from '../../api/_lib/corporate-action-preannouncement-projection.js'
import { CRON_MARKER_JOBS } from '../../scripts/server-health-report.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const readText = (name) => readFileSync(path.join(here, '../fixtures/corporate-actions', name), 'utf8')
const FIXTURE = {
  TWTC9U: readText('twse/twtc9u-current.json'),
  TWTB7U: readText('twse/twtb7u-current.json'),
  pvChgAnn: readText('tpex/pvchgann-current-2026-09-11.json'),
  decap: readText('tpex/decap-current-2026-09-11.json'),
}

function createFakeGcs() {
  const objects = new Map()
  let generation = 1000
  return {
    objects,
    gcsWriteIfGenerationImpl: vi.fn(async (bucket, key, body, expected) => {
      const current = objects.get(key)?.generation ?? 0
      if (Number(expected) !== current) {
        const error = new Error(`412 ${key}`)
        // @ts-ignore
        error.code = 412
        throw error
      }
      generation += 1
      objects.set(key, { body: String(body), generation })
      return { generation }
    }),
    gcsReadWithVersionImpl: vi.fn(async (bucket, key) => {
      const existing = objects.get(key)
      return existing ? { body: Buffer.from(existing.body), generation: existing.generation } : null
    }),
  }
}
const storeOptions = (gcs) => ({ storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false }, gcsWriteIfGenerationImpl: gcs.gcsWriteIfGenerationImpl, gcsReadWithVersionImpl: gcs.gcsReadWithVersionImpl })
/** a fetch that serves each table's fixture by URL; `overrides` replaces a table's response */
const fetchFor = (overrides = {}) =>
  vi.fn(async (url, init) => {
    const table = Object.keys(FIXTURE).find((name) => String(url).includes(`/${name}`))
    if (!table) return new Response('not found', { status: 404 })
    const override = overrides[table]
    if (override) return override(url, init)
    return new Response(FIXTURE[table], { status: 200 })
  })
const NOW = new Date('2026-09-10T23:30:00.000Z') // 2026-09-11 07:30 Asia/Taipei

describe('collect-corporate-action-preannouncements', () => {
  let localDataDir = ''
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
    localDataDir = mkdtempSync(path.join(tmpdir(), 'preannouncements-collect-'))
    process.env.STORAGE_LOCAL_DATA_DIR = localDataDir // never the repo `data/`
    __resetCorporateActionPreannouncementsStoreForTest()
  })
  afterEach(() => {
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_LOCAL_DATA_DIR
    rmSync(localDataDir, { recursive: true, force: true })
  })

  it('archives the four tables in a fixed order under the Taipei capture date; the URLs are the current-only endpoints', () => {
    expect(archivedTables()).toEqual([
      { market: 'twse', table: 'TWTC9U' },
      { market: 'twse', table: 'TWTB7U' },
      { market: 'tpex', table: 'pvChgAnn' },
      { market: 'tpex', table: 'decap' },
    ])
    expect(buildPreannouncementUrl('twse', 'TWTC9U', '2026-09-11')).toBe('https://www.twse.com.tw/rwd/zh/split/TWTC9U?response=json')
    expect(buildPreannouncementUrl('twse', 'TWTB7U', '2026-09-11')).toBe('https://www.twse.com.tw/rwd/zh/change/TWTB7U?response=json')
    expect(buildPreannouncementUrl('tpex', 'pvChgAnn', '2026-09-11')).toBe('https://www.tpex.org.tw/www/zh-tw/bulletin/pvChgAnn?startDate=2026%2F09%2F11&endDate=2026%2F09%2F11')
    expect(buildPreannouncementUrl('tpex', 'decap', '2026-09-11')).toBe('https://www.tpex.org.tw/www/zh-tw/bulletin/decap?startDate=2026%2F09%2F11&endDate=2026%2F09%2F11')
    expect(() => buildPreannouncementUrl('twse', 'TWTCAU', '2026-09-11')).toThrow(/not an archived preannouncement table/u)
  })

  it('a clean run archives all four tables (object + index entry each), marks success; the same bytes on a second run are `exists` with a second index entry', async () => {
    const gcs = createFakeGcs()
    const marks = []
    const first = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), runId: 'run-1', markOutcomeImpl: async (report) => marks.push(report), logger: { log() {}, error() {} } })
    expect(first).toMatchObject({ job: JOB, capturedDate: '2026-09-11', capturedAt: NOW.toISOString(), runId: 'run-1', archived: 4, valid: 4, malformed: 0, failed: 0 })
    expect(first.results.map((result) => [`${result.market}/${result.table}`, result.status, result.outcome, result.captureSeq, result.rows, result.contentType])).toEqual([
      ['twse/TWTC9U', 'archived-valid', 'created', '0001', 1, 'json'],
      ['twse/TWTB7U', 'archived-valid', 'created', '0001', 1, 'json'],
      ['tpex/pvChgAnn', 'archived-valid', 'created', '0001', 0, 'json'],
      ['tpex/decap', 'archived-valid', 'created', '0001', 5, 'json'],
    ])
    for (const { market, table } of archivedTables()) {
      const locator = { market, table, capturedDate: '2026-09-11' }
      expect(gcs.objects.has(getCaptureKey(locator, sha256Hex(FIXTURE[table])))).toBe(true)
      expect(gcs.objects.has(getCaptureIndexKey(locator))).toBe(true)
      const committed = await listCommittedCaptures(locator, storeOptions(gcs))
      expect(committed.map((row) => [row.entry.captureSeq, row.entry.runId, row.body])).toEqual([['0001', 'run-1', FIXTURE[table]]])
    }
    expect(marks).toEqual([expect.objectContaining({ failed: 0, malformed: 0, valid: 4 })])
    // second run, same bytes
    const second = await runCollectCorporateActionPreannouncements({ now: new Date(NOW.getTime() + 3600_000), fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), runId: 'run-2', markOutcomeImpl: async () => {}, logger: { log() {}, error() {} } })
    expect(second.results.map((result) => [result.outcome, result.reused, result.captureSeq])).toEqual([['exists', false, '0002'], ['exists', false, '0002'], ['exists', false, '0002'], ['exists', false, '0002']])
    const decap = await listCommittedCaptures({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, storeOptions(gcs))
    expect(decap.map((row) => [row.entry.captureSeq, row.entry.runId, row.entry.objectKey])).toEqual([
      ['0001', 'run-1', getCaptureKey({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, sha256Hex(FIXTURE.decap))],
      ['0002', 'run-2', getCaptureKey({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, sha256Hex(FIXTURE.decap))],
    ])
    expect([...gcs.objects.keys()].filter((key) => !key.endsWith('/index.json'))).toHaveLength(4) // still one object per table
  })

  it('Codex R2: a 200 maintenance page is ARCHIVED as evidence (html) but is malformed → run fails, projection ignores it; a 503 commits nothing; the marker records the failure', async () => {
    const gcs = createFakeGcs()
    const marks = []
    const fetchImpl = fetchFor({
      decap: () => new Response('<html>503</html>', { status: 503 }),
      TWTB7U: () => new Response('<!DOCTYPE html><html><body>maintenance</body></html>', { status: 200 }), // 200 but not the table
    })
    const report = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl, storeOptions: storeOptions(gcs), runId: 'run-3', markOutcomeImpl: async (result) => marks.push(result), logger: { log() {}, error() {} } })
    expect(report).toMatchObject({ archived: 3, valid: 2, malformed: 1, failed: 1 })
    expect(report.results.find((result) => result.table === 'decap')).toEqual({ market: 'tpex', table: 'decap', status: 'failed', why: 'HTTP 503 (not archived)' })
    const maintenance = report.results.find((result) => result.table === 'TWTB7U')
    expect(maintenance).toMatchObject({ status: 'archived-malformed', contentType: 'html', outcome: 'created', captureSeq: '0001', why: expect.stringMatching(/do not parse as TWTB7U \(html\)/u) })
    const htmlKey = getCaptureKey({ market: 'twse', table: 'TWTB7U', capturedDate: '2026-09-11' }, sha256Hex('<!DOCTYPE html><html><body>maintenance</body></html>'))
    expect(maintenance.objectKey).toBe(htmlKey)
    const committed = await listCommittedCaptures({ market: 'twse', table: 'TWTB7U', capturedDate: '2026-09-11' }, storeOptions(gcs))
    expect(committed.map((row) => [row.entry.captureSeq, row.body.startsWith('<!DOCTYPE')])).toEqual([['0001', true]]) // evidence kept
    expect(JSON.parse(gcs.objects.get(htmlKey).body).contentType).toBe('html') // stored as what it is
    expect(parsePreannouncementCapture('TWTB7U', committed[0].body)).toBeNull() // and never admitted to the projection
    expect([...gcs.objects.keys()].some((key) => key.includes('/decap/'))).toBe(false)
    expect(marks).toEqual([expect.objectContaining({ malformed: 1, failed: 1, valid: 2 })])
  })

  /**
   * Codex R22/R24 (pre-archive acquisition-failure boundary matrix): whatever way acquiring `decap`
   * fails BEFORE the archive — 503, empty 200, fetch rejection, body-read rejection, timeout — the
   * table is `failed` with the exact reason, nothing of it is archived (no object, no index, no
   * committed capture), the other three tables are archived as usual, and the counts and marker say
   * failed: 1. EVERY row of the matrix below runs through this one helper (Codex R24: the R2 case
   * above stays as the 503 × malformed interaction witness; it is not a matrix row). The timeout row
   * is the fetch-rejection row: a real abort rejects the fetch with the signal's reason and lands in
   * the same catch — the abort itself is witnessed at the `captureTable` boundary below (Codex R28).
   */
  async function expectDecapAcquisitionFailure(fetchImpl, why) {
    const gcs = createFakeGcs()
    const marks = []
    const report = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl, storeOptions: storeOptions(gcs), runId: 'run-acquisition-failure', markOutcomeImpl: async (result) => marks.push(result), logger: { log() {}, error() {} } })
    expect(report).toMatchObject({ archived: 3, valid: 3, malformed: 0, failed: 1 })
    const decap = report.results.find((result) => result.table === 'decap')
    expect(Object.keys(decap).sort()).toEqual(['market', 'status', 'table', 'why'])
    expect(decap).toMatchObject({ market: 'tpex', table: 'decap', status: 'failed', why })
    expect([...gcs.objects.keys()].some((key) => key.includes('/decap/'))).toBe(false) // no content-addressed object, no index.json
    expect(gcs.objects.has(getCaptureIndexKey({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }))).toBe(false)
    expect(await listCommittedCaptures({ market: 'tpex', table: 'decap', capturedDate: '2026-09-11' }, storeOptions(gcs))).toEqual([])
    expect([...gcs.objects.keys()].filter((key) => !key.endsWith('/index.json'))).toHaveLength(3) // the other three tables archived as usual
    expect(marks).toEqual([expect.objectContaining({ failed: 1, malformed: 0, valid: 3 })])
    return report
  }

  it('matrix row: HTTP 503 is a failed table with the status, nothing archived', async () => {
    await expectDecapAcquisitionFailure(fetchFor({ decap: () => new Response('<html>503</html>', { status: 503 }) }), 'HTTP 503 (not archived)')
  })

  it('Codex R20 m73: an EMPTY HTTP 200 body is a failed table — nothing archived (no object, no index), counts and marker say failed', async () => {
    await expectDecapAcquisitionFailure(fetchFor({ decap: () => new Response('', { status: 200 }) }), 'empty 200 body (not archived)')
  })

  it('Codex R22 m74: a fetch that REJECTS (network down) is a failed table with the rejection reason, nothing archived', async () => {
    await expectDecapAcquisitionFailure(fetchFor({ decap: () => { throw new Error('network down') } }), 'fetch failed (network down)')
  })

  it('Codex R22 m74: a 200 whose body read rejects is the same failure class (nothing archived)', async () => {
    await expectDecapAcquisitionFailure(fetchFor({ decap: () => ({ ok: true, status: 200, text: async () => { throw new Error('body stream reset') } }) }), 'fetch failed (body stream reset)')
  })

  it('Codex R22 m75 / R28: the fetch is bounded — at the `captureTable` boundary a 5 ms bound really aborts: the double receives the signal, the reason is a TimeoutError, the table fails with the timeout reason, nothing archived', async () => {
    const gcs = createFakeGcs()
    let signal = null
    const fetchImpl = fetchFor({
      decap: (_url, init) => new Promise((_resolve, reject) => {
        signal = init.signal
        expect(signal).toBeInstanceOf(AbortSignal)
        expect(signal.aborted).toBe(false) // not yet: the timeout has to fire
        signal.addEventListener('abort', () => reject(signal.reason))
      }),
    })
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout') // calls through to the native implementation
    let result
    try {
      result = await captureTable({ market: 'tpex', table: 'decap' }, { capturedDate: '2026-09-11', capturedAt: NOW.toISOString(), runId: 'run-abort', fetchImpl, timeoutMs: 5, storeOptions: storeOptions(gcs) })
      expect(timeoutSpy.mock.calls).toEqual([[5]]) // the bound handed to the fetch is the one given
    } finally {
      timeoutSpy.mockRestore()
    }
    expect(Object.keys(result).sort()).toEqual(['market', 'status', 'table', 'why'])
    expect(result).toMatchObject({ market: 'tpex', table: 'decap', status: 'failed', why: expect.stringMatching(/^fetch failed \(.*timeout.*\)$/iu) })
    expect(signal.aborted).toBe(true)
    expect(signal.reason?.name).toBe('TimeoutError')
    expect([...gcs.objects.keys()]).toEqual([]) // nothing archived
  })

  it('Codex R24 m75c / R28 / R30 m75j: a RUN bounds every table by the one production bound of 20000 ms — it is not an option of the run — and the signal the bound RETURNS is the signal the fetch RECEIVES', async () => {
    // Codex R30 m75j: calling `AbortSignal.timeout(20000)` is not the same as handing its signal to the
    // fetch. The native factory is replaced by a sentinel for this run; every fetch must receive that
    // very instance (the 5 ms case above keeps the native factory and witnesses the real abort).
    const sentinel = new AbortController().signal
    const received = []
    const base = fetchFor()
    const fetchImpl = vi.fn((url, init) => {
      received.push(init?.signal)
      return base(url, init)
    })
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => sentinel)
    try {
      const report = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl, timeoutMs: 5, storeOptions: storeOptions(createFakeGcs()), runId: 'run-default-timeout', markOutcomeImpl: async () => {}, logger: { log() {}, error() {} } })
      expect(report).toMatchObject({ archived: 4, valid: 4, failed: 0 })
      expect(timeoutSpy.mock.calls).toEqual([[20000], [20000], [20000], [20000]]) // a stray `timeoutMs` option changes nothing
      expect(received).toHaveLength(4)
      for (const [index, signal] of received.entries()) expect(signal, `fetch #${index + 1}`).toBe(sentinel) // identity, not shape
    } finally {
      timeoutSpy.mockRestore()
    }
  })

  it('Codex R4 P1-A: the marker scope is registered and the REAL marker path writes the job marker (no markOutcome mock)', async () => {
    expect(assertMarkerScopeRegistered()).toBeDefined() // last-success scope registry knows the job
    expect(CRON_MARKER_JOBS.map((entry) => entry.job)).toContain(JOB) // server-health freshness check knows the job
    const gcs = createFakeGcs()
    const writes = []
    const markerDeps = {
      token: 'blob-token',
      now: NOW,
      readLastSuccessImpl: async () => null,
      writeLastSuccessImpl: async (scope, date, payload) => {
        writes.push({ scope, date, payload })
        return { scope, date }
      },
      logger: { log() {}, warn() {}, error() {} },
    }
    const report = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), runId: 'run-real-marker', markerDeps, logger: { log() {}, error() {} } })
    expect(report.valid).toBe(4)
    expect(writes).toHaveLength(1)
    expect(writes[0].scope).toBe(JOB)
    expect(writes[0].payload).toMatchObject({ job: JOB, lastAttemptStatus: 'success', expectedCadence: 'weekday-daily' })
    // and a failed run marks the failure through the same real path
    const failing = fetchFor({ decap: () => new Response('<html>503</html>', { status: 503 }) })
    const failedWrites = []
    await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl: failing, storeOptions: storeOptions(createFakeGcs()), runId: 'run-real-marker-2', markerDeps: { ...markerDeps, writeLastSuccessImpl: async (scope, date, payload) => { failedWrites.push({ scope, payload }); return {} } }, logger: { log() {}, error() {} } })
    expect(failedWrites).toHaveLength(1)
    expect(failedWrites[0].payload).toMatchObject({ job: JOB, lastAttemptStatus: 'failed', lastSuccessAt: null })
    // direct: the default marker function is the production one
    expect(typeof defaultMarkOutcome).toBe('function')
  })

  it('Codex R4 Q1 / R6: the run kind is an EXPLICIT flag — scheduled-slot id under `--run-kind scheduled-slot`, a unique manual id otherwise; PREANNOUNCEMENT_RUN_ID always wins; ambient INVOCATION_ID means nothing', () => {
    expect(resolveRunId({ env: {}, now: NOW, runKind: 'scheduled-slot' })).toEqual({ runId: '2026-09-11T07', kind: 'scheduled-slot' })
    const manual = resolveRunId({ env: { INVOCATION_ID: 'ambient-does-not-count' }, now: NOW, pid: 42, random: () => 'beef' })
    expect(manual).toEqual({ runId: '2026-09-11T07-manual-42-beef', kind: 'manual' })
    expect(resolveRunId({ env: { PREANNOUNCEMENT_RUN_ID: 'ops-rerun-1' }, now: NOW, runKind: 'scheduled-slot' })).toEqual({ runId: 'ops-rerun-1', kind: 'explicit' })
    expect(() => resolveRunId({ env: {}, now: NOW, runKind: 'cron' })).toThrow(/runKind must be one of/u)
    expect(parseCliRunKind(['--run-kind', 'scheduled-slot'])).toBe('scheduled-slot')
    expect(parseCliRunKind([])).toBe('manual')
    expect(() => parseCliRunKind(['--run-kind', 'nightly'])).toThrow(/--run-kind must be one of/u)
    expect(() => parseCliRunKind(['--run-kind'])).toThrow(/--run-kind must be one of/u)
    // two manual runs in the same hour are two attempts (never merged into the slot's entry)
    const a = resolveRunId({ env: {}, now: NOW, pid: 1, random: () => 'aa' }).runId
    const b = resolveRunId({ env: {}, now: NOW, pid: 2, random: () => 'bb' }).runId
    expect(a).not.toBe(b)
  })

  it('Codex R6: every printed capture date carries its weekday, computed from the calendar date (never the local zone)', () => {
    expect(formatCaptureDate('2026-09-11')).toBe('2026-09-11(Fri)')
    expect(formatCaptureDate('2026-09-14')).toBe('2026-09-14(Mon)')
    expect(formatCaptureDate('2026-09-13')).toBe('2026-09-13(Sun)')
    expect(formatCaptureDate('2024-02-29')).toBe('2024-02-29(Thu)')
    // the Taipei/UTC day boundary: 23:30 UTC Thursday is Friday in Taipei — the capture date is the Taipei day and its weekday follows the date, not the UTC clock
    expect(formatCaptureDate(attemptIdFor(new Date('2026-09-10T23:30:00.000Z')).slice(0, 10))).toBe('2026-09-11(Fri)')
    expect(() => formatCaptureDate('2026/09/11')).toThrow(/not a calendar date/u)
  })

  it('the attempt id is the Taipei date + hour, so a retry within the hour reuses its own index entry and a later hour is a new attempt', async () => {
    expect(attemptIdFor(new Date('2026-09-10T23:30:00.000Z'))).toBe('2026-09-11T07')
    expect(attemptIdFor(new Date('2026-09-10T15:59:59.000Z'))).toBe('2026-09-10T23')
    expect(attemptIdFor(new Date('2026-09-10T16:00:00.000Z'))).toBe('2026-09-11T00')
    const gcs = createFakeGcs()
    const quiet = { log() {}, error() {} }
    const first = await runCollectCorporateActionPreannouncements({ now: NOW, env: {}, runKind: 'scheduled-slot', fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), markOutcomeImpl: async () => {}, logger: quiet })
    expect(first).toMatchObject({ runId: '2026-09-11T07', runIdKind: 'scheduled-slot' })
    const retry = await runCollectCorporateActionPreannouncements({ now: new Date(NOW.getTime() + 10 * 60_000), env: {}, runKind: 'scheduled-slot', fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), markOutcomeImpl: async () => {}, logger: quiet })
    expect(retry.runId).toBe('2026-09-11T07')
    expect(retry.results.map((result) => [result.reused, result.captureSeq])).toEqual([[true, '0001'], [true, '0001'], [true, '0001'], [true, '0001']])
    const later = await runCollectCorporateActionPreannouncements({ now: new Date(NOW.getTime() + 60 * 60_000), env: {}, runKind: 'scheduled-slot', fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), markOutcomeImpl: async () => {}, logger: quiet })
    expect(later.runId).toBe('2026-09-11T08')
    expect(later.results.map((result) => [result.reused, result.captureSeq])).toEqual([[false, '0002'], [false, '0002'], [false, '0002'], [false, '0002']])
    // a MANUAL run in the slot's hour is its own attempt: a third entry, never merged into the slot's
    const manual = await runCollectCorporateActionPreannouncements({ now: new Date(NOW.getTime() + 20 * 60_000), env: {}, fetchImpl: fetchFor(), storeOptions: storeOptions(gcs), markOutcomeImpl: async () => {}, logger: quiet })
    expect(manual.runIdKind).toBe('manual')
    expect(manual.results.map((result) => [result.reused, result.captureSeq])).toEqual([[false, '0003'], [false, '0003'], [false, '0003'], [false, '0003']])
  })

  it('a store that refuses (not a gcs primary) is an archive failure per table, never a crash', async () => {
    const gcs = createFakeGcs()
    const report = await runCollectCorporateActionPreannouncements({ now: NOW, fetchImpl: fetchFor(), storeOptions: { ...storeOptions(gcs), storagePolicyOverride: { primary: 'local', shadowRead: false, shadowWrite: false } }, runId: 'run-4', markOutcomeImpl: async () => {}, logger: { log() {}, error() {} } })
    expect(report).toMatchObject({ failed: 4, valid: 0, malformed: 0 })
    expect(report.results.every((result) => result.status === 'failed' && /archive failed \(preannouncement_store_not_remote/u.test(result.why))).toBe(true)
  })
})

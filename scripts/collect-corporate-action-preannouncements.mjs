// @ts-check
// PR-HPI-2b — daily capture of the current-only corporate-action preannouncement tables.
//
// TWSE `TWTC9U` (ETF split / reverse split) and `TWTB7U` (par value change), TPEx
// `pvChgAnn` (par value change) and `decap` (capital reduction) carry the exact quantity
// ratio but only for "now": they ignore any date range and prove nothing about history.
// This collector archives each table's response bytes once per run under the archive
// store's canonical layout (content-addressed object first, same-day CAS index second) so
// PR-HPI-3's certificate can replay the ratio a preannouncement carried BEFORE its
// effective date (docs/decisions/2026-09-09-holdings-price-index.md §6 PR-HPI-2b v19–v20).
//
// Standalone node script (systemd ExecStart=node scripts/collect-corporate-action-preannouncements.mjs),
// like chips-correctness-cron.mjs: capture is post-market observability, not a user-facing API.
//
// Outcome contract (Codex R2 on PR-HPI-2b): every table is attempted; any non-empty HTTP 200
// body is archived FIRST (a maintenance page during an incident is exactly the evidence one
// wants later), then parsed — `archived-valid` feeds the projection, `archived-malformed`
// is kept as evidence but is a failure of the run; a non-2xx answer is `failed` and commits
// nothing. The run exits 0 only when all four tables are archived-valid, else 1 — systemd
// surfaces it and the last-success marker records it.
//
// Attempt identity (Codex R4 / R6): the run KIND is an explicit CLI flag, never an ambient variable
// (an `EnvironmentFile=` can overwrite `INVOCATION_ID`, so it is not a trustworthy business identity).
// `--run-kind scheduled-slot` (the systemd unit passes it): `runId` is the slot `${capturedDate}T${HH}`
// (Taipei hour), so an operator / external retry after a crash in the same hour (the unit has no `Restart=`;
// a retry is a `systemctl start` by hand or an external trigger) —
// finds its own index entry instead of adding a second one (the store is idempotent per
// (runId, contentSha256)); the next slot is a new attempt. `--run-kind manual` (the default for a
// direct `node …` invocation): a unique id `${slot}-manual-…`, never merged into the slot's entry.
// PREANNOUNCEMENT_RUN_ID names an id explicitly and wins over both.

import { randomBytes } from 'node:crypto'
import { isMainModule } from './lib/is-main-module.mjs'

import { todayTaipeiIso } from '../api/_lib/chips/build-record.js'
import { PREANNOUNCEMENT_TABLES, recordCapture, sniffContentType } from '../api/_lib/corporate-action-preannouncements-store.js'
import { parsePreannouncementCapture } from '../api/_lib/corporate-action-preannouncement-projection.js'
import { TPEX_BULLETIN_BASE } from '../api/_lib/adapters/tpex-corporate-actions.js'
import { TWSE_RWD_BASE, buildTwseEtfSplitUrl } from '../api/_lib/adapters/twse-etf-split.js'
import { readLastSuccess, writeLastSuccess } from '../api/_lib/last-success-store.js'
import { getBlobToken } from '../api/_lib/tracked-stocks.js'
import { markCronOutcome } from '../src/lib/cronLastSuccess.js'
import { getLastSuccessScopeDescriptor } from '../api/_lib/last-success-store.js'

export const JOB = 'collect-corporate-action-preannouncements'

/** the request URL per table; the TPEx bulletins take a date window they ignore for current tables */
export function buildPreannouncementUrl(market, table, capturedDate) {
  if (!PREANNOUNCEMENT_TABLES[market]?.includes(table)) throw new Error(`[${JOB}] ${market}/${table} is not an archived preannouncement table`)
  if (market === 'twse') {
    if (table === 'TWTC9U') return buildTwseEtfSplitUrl('TWTC9U')
    return `${TWSE_RWD_BASE}/change/TWTB7U?response=json`
  }
  const slash = String(capturedDate).replace(/-/gu, '/')
  const params = new URLSearchParams({ startDate: slash, endDate: slash })
  return `${TPEX_BULLETIN_BASE}/${table}?${params.toString()}`
}

// The one fetch bound of a run. Not an option of the run: an arbitrary caller-chosen timeout is not a
// contract of this collector (Codex R28 on PR-HPI-2b) — `captureTable` takes it as a parameter only so
// the abort path can be witnessed with a short bound.
const FETCH_TIMEOUT_MS = 20000

/** every (market, table) the archive captures, in a fixed order */
export function archivedTables() {
  return Object.entries(PREANNOUNCEMENT_TABLES).flatMap(([market, tables]) => tables.map((table) => ({ market, table })))
}

/**
 * Capture one table: fetch; archive any non-empty 200 body first (evidence); then parse.
 * @returns {Promise<
 *   | { market: string, table: string, status: 'archived-valid', outcome: string, reused: boolean, objectKey: string, captureSeq: string, contentType: string, rows: number }
 *   | { market: string, table: string, status: 'archived-malformed', outcome: string, reused: boolean, objectKey: string, captureSeq: string, contentType: string, why: string }
 *   | { market: string, table: string, status: 'failed', why: string }>}
 */
export async function captureTable({ market, table }, { capturedDate, capturedAt, runId, fetchImpl, timeoutMs, storeOptions }) {
  const url = buildPreannouncementUrl(market, table, capturedDate)
  let rawText
  try {
    const response = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'portfolio-dashboard/1.0' }, signal: AbortSignal.timeout(timeoutMs) })
    rawText = await response.text()
    if (!response.ok) return { market, table, status: 'failed', why: `HTTP ${response.status} (not archived)` }
  } catch (error) {
    return { market, table, status: 'failed', why: `fetch failed (${String(error?.message || error)})` }
  }
  if (typeof rawText !== 'string' || rawText.length === 0) return { market, table, status: 'failed', why: 'empty 200 body (not archived)' }
  const contentType = sniffContentType(rawText)
  let recorded
  try {
    recorded = await recordCapture({ market, table, capturedDate }, rawText, { capturedAt, runId, contentType }, storeOptions)
  } catch (error) {
    return { market, table, status: 'failed', why: `archive failed (${String(error?.code || '')} ${String(error?.message || error)})`.replace(/\(\s+/u, '(') }
  }
  const base = { market, table, outcome: recorded.outcome, reused: recorded.reused, objectKey: recorded.objectKey, captureSeq: recorded.entry.captureSeq, contentType }
  const rows = parsePreannouncementCapture(table, rawText)
  if (!rows) return { ...base, status: 'archived-malformed', why: `archived as evidence, but the bytes do not parse as ${table} (${contentType}); not admitted to the projection` }
  return { ...base, status: 'archived-valid', rows: rows.length }
}

/** the scheduled-slot id of a run: the Taipei capture date + hour, recoverable across a restart in the same hour */
export function attemptIdFor(now) {
  const tpe = new Date(now.getTime() + 8 * 60 * 60 * 1000)
  return `${tpe.toISOString().slice(0, 10)}T${tpe.toISOString().slice(11, 13)}`
}

export const RUN_KINDS = Object.freeze(['scheduled-slot', 'manual'])

/** `--run-kind <kind>` from argv; absent = manual; an unknown kind is an error, never a guess */
export function parseCliRunKind(argv) {
  const index = argv.indexOf('--run-kind')
  if (index < 0) return 'manual'
  const kind = String(argv[index + 1] ?? '')
  if (!RUN_KINDS.includes(kind)) throw new Error(`[${JOB}] --run-kind must be one of ${RUN_KINDS.join(' | ')}, got ${JSON.stringify(kind)}`)
  return kind
}

/**
 * The run id: an explicit PREANNOUNCEMENT_RUN_ID wins; `runKind: 'scheduled-slot'` is the slot id;
 * `'manual'` is unique so it never merges into the slot's entry.
 * @param {{ env?: NodeJS.ProcessEnv, now: Date, runKind?: 'scheduled-slot' | 'manual', pid?: number, random?: () => string }} input
 */
export function resolveRunId({ env = process.env, now, runKind = 'manual', pid = process.pid, random = () => randomBytes(4).toString('hex') }) {
  if (!RUN_KINDS.includes(runKind)) throw new Error(`[${JOB}] runKind must be one of ${RUN_KINDS.join(' | ')}, got ${JSON.stringify(runKind)}`)
  const explicit = String(env.PREANNOUNCEMENT_RUN_ID ?? '').trim()
  if (explicit) return { runId: explicit, kind: 'explicit' }
  const slot = attemptIdFor(now)
  if (runKind === 'scheduled-slot') return { runId: slot, kind: 'scheduled-slot' }
  return { runId: `${slot}-manual-${pid}-${random()}`, kind: 'manual' }
}

const WEEKDAYS = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
/** `2026-09-11` → `2026-09-11(Fri)`, computed from the calendar date itself (UTC arithmetic, no local zone) */
export function formatCaptureDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(isoDate))
  if (!match) throw new Error(`[${JOB}] not a calendar date: ${JSON.stringify(isoDate)}`)
  const day = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))).getUTCDay()
  return `${isoDate}(${WEEKDAYS[day]})`
}

/** production-boundary check: the marker scope this job writes must be registered (Codex R4 P1-A) */
export function assertMarkerScopeRegistered(job = JOB) {
  return getLastSuccessScopeDescriptor(job, null, 'private')
}

/**
 * The run: every table, one report, one marker.
 * @param {{ now?: Date, fetchImpl?: typeof fetch, storeOptions?: any, runId?: string, markOutcomeImpl?: (result: any) => Promise<void>, logger?: Pick<Console, 'log' | 'error'> }} [options]
 */
export async function runCollectCorporateActionPreannouncements(options = {}) {
  const now = options.now ?? new Date()
  const capturedDate = todayTaipeiIso(now)
  const capturedAt = now.toISOString()
  const resolved = options.runId ? { runId: options.runId, kind: 'explicit' } : resolveRunId({ env: options.env ?? process.env, now, runKind: options.runKind ?? 'manual' })
  const runId = resolved.runId
  const fetchImpl = options.fetchImpl ?? fetch
  const logger = options.logger ?? console
  const results = []
  for (const target of archivedTables()) {
    const result = await captureTable(target, { capturedDate, capturedAt, runId, fetchImpl, timeoutMs: FETCH_TIMEOUT_MS, storeOptions: options.storeOptions ?? {} })
    results.push(result)
    if (result.status === 'archived-valid') logger.log(`[${JOB}] ${result.market}/${result.table}: ${result.outcome}${result.reused ? ' (reused entry)' : ''} ${result.objectKey} seq=${result.captureSeq} rows=${result.rows}`)
    else if (result.status === 'archived-malformed') logger.error(`[${JOB}] ${result.market}/${result.table}: MALFORMED ${result.why} (${result.objectKey} seq=${result.captureSeq})`)
    else logger.error(`[${JOB}] ${result.market}/${result.table}: FAILED ${result.why}`)
  }
  const valid = results.filter((result) => result.status === 'archived-valid').length
  const malformed = results.filter((result) => result.status === 'archived-malformed').length
  const failed = results.filter((result) => result.status === 'failed').length
  const report = { job: JOB, capturedDate, capturedAt, runId, runIdKind: resolved.kind, archived: valid + malformed, valid, malformed, failed, results }
  const markOutcome = options.markOutcomeImpl ?? ((result) => defaultMarkOutcome(result, options.markerDeps))
  await markOutcome(report)
  return report
}

function defaultMarkerOptions(deps = {}) {
  return {
    token: deps.token ?? getBlobToken(),
    access: 'private',
    readLastSuccessImpl: deps.readLastSuccessImpl ?? readLastSuccess,
    writeLastSuccessImpl: deps.writeLastSuccessImpl ?? writeLastSuccess,
    logger: deps.logger ?? console,
    ...(deps.now ? { now: deps.now } : {}),
  }
}

/** the REAL marker path (scope registry, cadence, marker grammar); only the storage impls are injectable */
export async function defaultMarkOutcome(report, deps = {}) {
  const produced = report.valid === report.results.length
  await markCronOutcome(JOB, {
    ...defaultMarkerOptions(deps),
    produced,
    error: produced ? null : new Error(`${report.results.length - report.valid} of ${report.results.length} preannouncement tables not archived-valid (${report.malformed} malformed, ${report.failed} failed)`),
  })
}

if (isMainModule(import.meta.url)) {
  runCollectCorporateActionPreannouncements({ runKind: parseCliRunKind(process.argv.slice(2)) })
    .then((report) => {
      console.log(`[${JOB}] done: valid=${report.valid} malformed=${report.malformed} failed=${report.failed} date=${formatCaptureDate(report.capturedDate)} run=${report.runId} (${report.runIdKind})`)
      process.exit(report.valid === report.results.length ? 0 : 1)
    })
    .catch((error) => {
      console.error(`[${JOB}] fatal:`, error)
      process.exit(1)
    })
}

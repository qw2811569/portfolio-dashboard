// @ts-check
/**
 * Immutable decision-history snapshots for the podcast state machine.
 *
 * The writer is the sole I/O boundary. Selection and streak functions below
 * are pure so Phase B debounce can receive explicit state from cron rather
 * than making the trade-decision algorithm read files or dashboard health.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { TAIWAN_MARKET_HOLIDAYS } from '../../src/lib/twse-holidays.js'

const ADOPTED_LEVELS = new Set(['L0', 'L1'])
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const ATTEMPT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Return a canonical JSON representation without changing array order.
 * @param {unknown} value
 * @returns {string}
 */
export function stableJson(value) {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return 'null'
  if (typeof value === 'number' && !Number.isFinite(value)) return 'null'
  if (typeof value === 'bigint') return JSON.stringify(value.toString())
  if (value === null || typeof value !== 'object') return JSON.stringify(value) || 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const record = /** @type {Record<string, unknown>} */ (value)
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(',')}}`
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeHistoryDay(value) {
  if (typeof value !== 'string') return null
  const day = value.slice(0, 10)
  if (!DAY_RE.test(day)) return null
  const parsed = new Date(`${day}T00:00:00.000Z`)
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ? null : day
}

/**
 * @param {unknown} snapshot
 * @returns {boolean}
 */
export function isAdoptedDecisionSnapshot(snapshot) {
  if (snapshot == null || typeof snapshot !== 'object') return false
  const record = /** @type {Record<string, unknown>} */ (snapshot)
  return (
    ADOPTED_LEVELS.has(String(record.level)) &&
    record.adopted !== false &&
    hasValidDecisionHistoryContentHash(record)
  )
}

/**
 * Verify the self-excluding digest before a reader makes a stateful decision.
 * @param {Record<string, any>} snapshot
 */
export function hasValidDecisionHistoryContentHash(snapshot) {
  const { content_hash: contentHash, ...body } = snapshot || {}
  return (
    typeof contentHash === 'string' &&
    /^[a-f0-9]{64}$/.test(contentHash) &&
    contentHash === createHash('sha256').update(stableJson(body)).digest('hex')
  )
}

/**
 * Project a pure trade-decision row into the immutable fields Phase B needs.
 * @param {Record<string, any>} decision
 */
export function buildDecisionHistoryRow(decision) {
  const history = decision?.decision_history || {}
  const raw = history.raw_eligibility || {}
  const hardStop = history.hard_stop || {}
  const chipRegime = decision?.chip_regime || {}
  const chipMeta = decision?.chip_regime_meta || {}
  const dataQuality = decision?.data_quality || {}
  const confirmedDistribution =
    hardStop.confirmed_distribution === true ||
    (chipRegime.regime === '出貨' && chipMeta.confidence === 'confirmed')
  const dataQualityGate = hardStop.data_quality_gate === true || Boolean(decision?.decision_degraded)
  const extremeCap = hardStop.extreme_cap === true || decision?.momentum_rerating?.extreme_capped === true

  return {
    code: typeof decision?.code === 'string' ? decision.code : '',
    name: typeof decision?.name === 'string' ? decision.name : '',
    raw_eligibility: {
      base_action_primary:
        typeof raw.base_action_primary === 'string'
          ? raw.base_action_primary
          : typeof decision?.trade_action?.primary === 'string'
            ? decision.trade_action.primary
            : null,
      decision_gate_passed:
        typeof raw.decision_gate_passed === 'boolean' ? raw.decision_gate_passed : !decision?.decision_degraded,
      chip_accumulation:
        typeof raw.chip_accumulation === 'boolean' ? raw.chip_accumulation : chipRegime.regime === '吸籌',
      eligible_for_momentum_rerating:
        raw.eligible_for_momentum_rerating === true,
    },
    chip: {
      regime: typeof chipRegime.regime === 'string' ? chipRegime.regime : '投機',
      confidence: typeof chipMeta.confidence === 'string' ? chipMeta.confidence : 'none',
      rationale: typeof chipRegime.rationale === 'string' ? chipRegime.rationale : '',
    },
    hard_stop: {
      data_quality_gate: dataQualityGate,
      extreme_cap: extremeCap,
      confirmed_distribution: confirmedDistribution,
      triggered: dataQualityGate || extremeCap || confirmedDistribution,
    },
    action: {
      primary: typeof decision?.trade_action?.primary === 'string' ? decision.trade_action.primary : '觀望',
      secondary: typeof decision?.trade_action?.secondary === 'string' ? decision.trade_action.secondary : null,
      rationale: typeof decision?.trade_action?.rationale === 'string' ? decision.trade_action.rationale : '',
    },
    snapshot_as_of: normalizeHistoryDay(dataQuality.snapshot_as_of),
    snapshot_freshness_status:
      typeof dataQuality.snapshot_freshness_status === 'string'
        ? dataQuality.snapshot_freshness_status
        : 'missing',
  }
}

/**
 * @param {{podcastDate:string,runId:string,attemptId:string,asOf:string,level:string,verdict:string,snapshotAsOf:string|null,tradeDecisions:Array<Record<string, any>>}} input
 */
export function buildDecisionHistorySnapshot(input) {
  const core = {
    schema_version: 1,
    podcast_date: input.podcastDate,
    run_id: input.runId,
    attempt_id: input.attemptId,
    as_of: input.asOf,
    level: input.level,
    verdict: input.verdict,
    adopted: ADOPTED_LEVELS.has(input.level),
    snapshot_as_of: normalizeHistoryDay(input.snapshotAsOf),
    decision_rows: input.tradeDecisions.map(buildDecisionHistoryRow),
  }
  return {
    ...core,
    content_hash: createHash('sha256').update(stableJson(core)).digest('hex'),
  }
}

/**
 * @param {string} destPath
 * @param {string} content
 * @param {{mkdir?: typeof mkdir, writeFile?: typeof writeFile, rename?: typeof rename, unlink?: typeof unlink}} [fsOps]
 */
export async function atomicWriteDecisionHistory(destPath, content, fsOps = {}) {
  const io = { mkdir, writeFile, rename, unlink, ...fsOps }
  await io.mkdir(path.dirname(destPath), { recursive: true })
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    await io.writeFile(tmpPath, content, 'utf8')
    await io.rename(tmpPath, destPath)
  } catch (error) {
    await io.unlink(tmpPath).catch(() => {})
    throw error
  }
}

/**
 * Write one immutable snapshot. attempt_id is the filename, therefore a second
 * run cannot overwrite the previous attempt.
 *
 * @param {{outputRoot:string,podcastDate:string,snapshot:Record<string, any>,fsOps?:Parameters<typeof atomicWriteDecisionHistory>[2]}} input
 */
export async function writeDecisionHistorySnapshot(input) {
  const attemptId = input.snapshot?.attempt_id
  if (typeof attemptId !== 'string' || !ATTEMPT_RE.test(attemptId)) {
    throw new Error('[podcast-decision-history] snapshot attempt_id is invalid')
  }
  if (!hasValidDecisionHistoryContentHash(input.snapshot)) {
    throw new Error('[podcast-decision-history] snapshot content_hash is invalid')
  }
  const destPath = path.join(input.outputRoot, input.podcastDate, 'decision-history', `${attemptId}.json`)
  // Attempt ids are allocated from both the log and history directory. This
  // preflight protects a retry after a crash between snapshot rename and log
  // append; normal scheduled runs are serialized by the service unit.
  try {
    await readFile(destPath, 'utf8')
    throw new Error(`[podcast-decision-history] immutable attempt already exists: ${attemptId}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('immutable attempt already exists')) throw error
    if (/** @type {any} */ (error)?.code !== 'ENOENT') throw error
  }
  await atomicWriteDecisionHistory(destPath, JSON.stringify(input.snapshot, null, 2) + '\n', input.fsOps)
  return destPath
}

/**
 * @param {string} attemptId
 * @returns {number}
 */
function attemptOrdinal(attemptId) {
  const match = /-a(\d+)$/.exec(attemptId)
  return match ? Number(match[1]) : -1
}

/**
 * @param {{snapshot:Record<string, any>, sourcePath?:string}} a
 * @param {{snapshot:Record<string, any>, sourcePath?:string}} b
 */
function compareAttempts(a, b) {
  const aAsOf = typeof a.snapshot.as_of === 'string' ? a.snapshot.as_of : ''
  const bAsOf = typeof b.snapshot.as_of === 'string' ? b.snapshot.as_of : ''
  if (aAsOf !== bAsOf) return aAsOf.localeCompare(bAsOf)
  const attemptDiff = attemptOrdinal(String(a.snapshot.attempt_id || '')) - attemptOrdinal(String(b.snapshot.attempt_id || ''))
  if (attemptDiff !== 0) return attemptDiff
  return String(a.sourcePath || '').localeCompare(String(b.sourcePath || ''))
}

/**
 * Take no more than one adopted attempt per day. The final L0/L1 attempt is
 * accepted only when its run-level snapshot_as_of advances past the previous
 * accepted day; rejected days stay in the return value to break a later streak.
 *
 * @param {Array<{day:string,snapshot:Record<string, any>,sourcePath?:string}>} entries
 * @param {string[]} [knownDays]
 */
export function selectDecisionHistoryDays(entries, knownDays = []) {
  const byDay = new Map()
  for (const knownDay of knownDays) {
    const day = normalizeHistoryDay(knownDay)
    if (day) byDay.set(day, [])
  }
  for (const entry of entries) {
    const day = normalizeHistoryDay(entry.day)
    if (!day) continue
    const group = byDay.get(day) || []
    group.push(entry)
    byDay.set(day, group)
  }

  let previousSnapshotAsOf = null
  return [...byDay.keys()]
    .sort()
    .map((day) => {
      const adopted = byDay.get(day).filter((entry) => isAdoptedDecisionSnapshot(entry.snapshot)).sort(compareAttempts)
      const candidate = adopted.at(-1) || null
      if (!candidate) return { day, snapshot: null, reason: 'no_adopted_l0_l1' }

      const snapshotAsOf = normalizeHistoryDay(candidate.snapshot.snapshot_as_of)
      if (!snapshotAsOf) {
        return { day, snapshot: null, attempt_id: candidate.snapshot.attempt_id, reason: 'missing_snapshot_as_of' }
      }
      if (previousSnapshotAsOf != null && snapshotAsOf <= previousSnapshotAsOf) {
        return {
          day,
          snapshot: null,
          attempt_id: candidate.snapshot.attempt_id,
          reason: 'non_increasing_snapshot_as_of',
        }
      }
      previousSnapshotAsOf = snapshotAsOf
      return { day, snapshot: candidate.snapshot, attempt_id: candidate.snapshot.attempt_id, reason: null }
    })
}

/**
 * Read and select immutable snapshots. Malformed files are ignored; their day
 * still appears as a no-adopted interruption if it has no valid candidate.
 *
 * @param {string} podcastDir
 */
export async function readDecisionHistory(podcastDir) {
  let dayEntries = []
  try {
    dayEntries = await readdir(podcastDir, { withFileTypes: true })
  } catch {
    return []
  }
  /** @type {Array<{day:string,snapshot:Record<string, any>,sourcePath:string}>} */
  const entries = []
  const knownDays = dayEntries
    .filter((entry) => entry.isDirectory() && DAY_RE.test(entry.name))
    .map((entry) => entry.name)
  for (const dayEntry of dayEntries.filter((entry) => entry.isDirectory() && DAY_RE.test(entry.name))) {
    const historyDir = path.join(podcastDir, dayEntry.name, 'decision-history')
    let files = []
    try {
      files = await readdir(historyDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const file of files.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))) {
      const sourcePath = path.join(historyDir, file.name)
      try {
        const snapshot = JSON.parse(await readFile(sourcePath, 'utf8'))
        if (snapshot != null && typeof snapshot === 'object') {
          entries.push({ day: dayEntry.name, snapshot, sourcePath })
        }
      } catch {
        // Ignore partial/corrupt external files; atomic writer never creates them.
      }
    }
  }
  return selectDecisionHistoryDays(entries, knownDays)
}

/**
 * @param {Record<string, any>} row
 */
export function isFreshDecisionRow(row) {
  return (
    row?.snapshot_freshness_status === 'fresh' &&
    normalizeHistoryDay(row?.snapshot_as_of) != null
  )
}

/**
 * Count an end-anchored state streak. A missing adopted day, missing stock row,
 * or stale row is an explicit interruption rather than inherited health.
 *
 * @param {Array<{day:string,snapshot:Record<string, any>|null,reason?:string|null}>} days
 * @param {{code:string,isEligible?:(row:Record<string, any>)=>boolean}} input
 */
const HOLIDAY_SET = new Set(TAIWAN_MARKET_HOLIDAYS)

/** Most recent trading day strictly before `day` (weekend/holiday aware). */
function previousTradingDay(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''))
  if (!m) return null
  let cursor = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  for (let i = 0; i < 30; i += 1) {
    cursor -= 24 * 60 * 60 * 1000
    const d = new Date(cursor)
    const key = d.toISOString().slice(0, 10)
    const dow = d.getUTCDay()
    if (dow !== 0 && dow !== 6 && !HOLIDAY_SET.has(key)) return key
  }
  return null
}

export function computeDecisionStreak(days, input) {
  let count = 0
  const accepted = []
  let lastAcceptedDay = null
  const newestFirst = [...days].sort((a, b) => b.day.localeCompare(a.day))
  for (const dayState of newestFirst) {
    // Calendar-gap guard (structural, not caller-dependent): a whole missing
    // trading day between two provided days means the cron never ran there —
    // per spec that breaks the streak, even when the caller forgot to supply
    // knownDays and the gap simply has no entry to interrupt on. A debounce
    // counting across a cron outage would fabricate continuity.
    if (lastAcceptedDay != null && dayState.day !== previousTradingDay(lastAcceptedDay)) {
      return { count, accepted, interrupted_by: { day: dayState.day, reason: 'calendar_gap' } }
    }
    if (!dayState.snapshot) {
      return { count, accepted, interrupted_by: { day: dayState.day, reason: dayState.reason || 'missing_snapshot' } }
    }
    const row = Array.isArray(dayState.snapshot.decision_rows)
      ? dayState.snapshot.decision_rows.find((candidate) => candidate?.code === input.code)
      : null
    if (!row) {
      return { count, accepted, interrupted_by: { day: dayState.day, reason: 'missing_row' } }
    }
    if (!isFreshDecisionRow(row)) {
      return { count, accepted, interrupted_by: { day: dayState.day, reason: 'stale_row' } }
    }
    const eligible = input.isEligible || ((candidate) => candidate?.raw_eligibility?.eligible_for_momentum_rerating === true)
    if (!eligible(row)) {
      return { count, accepted, interrupted_by: { day: dayState.day, reason: 'ineligible_row' } }
    }
    count += 1
    accepted.push({ day: dayState.day, attempt_id: dayState.snapshot.attempt_id })
    lastAcceptedDay = dayState.day
  }
  return { count, accepted, interrupted_by: null }
}

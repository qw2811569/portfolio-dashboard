// @ts-check

import { buildCloseEvidence } from '../_lib/close-price-evidence.js'

import { execFile } from 'node:child_process'
import path from 'node:path'

import { readLastSuccess, writeLastSuccess } from '../_lib/last-success-store.js'
import { resolveInternalApiOrigin } from '../_lib/signed-url.js'
import {
  COLLECTOR_BUG,
  assertClosePriceWritePayload,
  writeClosePricesCreateOnly,
  pruneOldClosePrices,
} from '../_lib/close-price-store.js'
import {
  EVIDENCE_STORE_NOT_REMOTE,
  HOLDINGS_EVIDENCE_INVALID,
  buildHoldingsEvidencePayload,
  canonicalizeHoldingsRows,
  readHoldingsEvidence,
  sealHoldingsEvidence,
} from '../_lib/holdings-evidence-store.js'
import { jcsStringify, sha256Hex } from '../_lib/jcs.js'
// the STRICT-capable registry loader (Codex R4: tracked-stocks.js exports a same-named
// loader that always falls back to the owner — the collector must not import that one)
import {
  OWNER_PORTFOLIO_ID,
  loadActivePortfolioIds,
  loadPortfolioHoldings,
} from './snapshot-portfolios.js'
import { isTradingDay, resolveLastTradingDayKey } from '../../src/lib/market.js'
import { redactBrokerText } from '../_lib/broker-redaction.js'
import { isSkippedClosePriceInstrument } from '../../src/lib/instrumentTypes.js'
import {
  dedupeTrackedStocks,
  getBlobToken,
  loadTrackedStocksWithFallback,
  TRACKED_ACQUISITION_USABLE_STATES,
} from '../_lib/tracked-stocks.js'
import { blobList } from '../_lib/vercel-blob-store.js'
import { markCronFailure, markCronSuccess } from '../../src/lib/cronLastSuccess.js'
import { notifyAlert } from '../../scripts/notify-alert.mjs'

const CRON_JOB = 'collect-close'
const DEFAULT_BATCH_SIZE = 200
const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_JOB_TIME_BUDGET_MS = 240_000
const DEFAULT_RETAIN_DAYS = 2557

function getCronSecret() {
  return String(process.env.CRON_SECRET || '').trim()
}

function getCronMarkerOptions({
  token = getBlobToken(),
  readLastSuccessImpl = readLastSuccess,
  writeLastSuccessImpl = writeLastSuccess,
  logger = console,
} = {}) {
  return {
    token,
    access: 'private',
    readLastSuccessImpl,
    writeLastSuccessImpl,
    logger,
  }
}

function getCollectorPath() {
  return path.resolve(process.cwd(), 'scripts/shioaji/collect_close.py')
}

function redactText(value, env = process.env) {
  return redactBrokerText(value, env)
}

function normalizeBatchSize(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 1) return DEFAULT_BATCH_SIZE
  return Math.max(1, Math.min(DEFAULT_BATCH_SIZE, Math.floor(numeric)))
}

function normalizePositiveMs(value, fallback) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric < 1) return fallback
  return Math.floor(numeric)
}

function resolveJobTimeBudgetMs(value = process.env.COLLECT_CLOSE_JOB_TIME_BUDGET_MS) {
  return normalizePositiveMs(value, DEFAULT_JOB_TIME_BUDGET_MS)
}

export function chunkCodes(codes = [], batchSize = DEFAULT_BATCH_SIZE) {
  const safeSize = normalizeBatchSize(batchSize)
  const normalized = Array.isArray(codes) ? codes : []
  const chunks = []
  for (let index = 0; index < normalized.length; index += safeSize) {
    chunks.push(normalized.slice(index, index + safeSize))
  }
  return chunks
}

/**
 * Per-pid receipt states only (`{ me: 'live' }`) for the run summary; null when the source
 * carries no receipt (the pid-less legacy blob). Used on BOTH sides of the loader boundary
 * (Codex R16 on #1125: a run that refused to price used to drop the receipt that says which
 * portfolio was malformed / unreadable / absent).
 */
export function summarizeTrackedAcquisition(acquisition) {
  if (!acquisition || typeof acquisition !== 'object' || Array.isArray(acquisition)) return null
  // a receipt without a string state is still a pid the summary must name: `unknown`,
  // never `undefined` (which JSON drops, and with it the pid — Codex R18 on #1125)
  return Object.fromEntries(
    Object.entries(acquisition).map(([id, receipt]) => [
      id,
      typeof receipt?.state === 'string' && receipt.state ? receipt.state : 'unknown',
    ])
  )
}

/**
 * Why a tracked-stocks result may not price a close (HPI §2.2 v13, Codex R12 / R14 on
 * #1125); null when it may. Classified by SOURCE CLASS first (Codex R14: judging by
 * "has a records array" refused the loader's own legacy shape, which carries
 * `records: []`):
 *   `seedData-fallback`  — never (a hard-coded list is not a live universe);
 *   `legacy-global-blob` — the one sanctioned pid-less shape: a `trackedStocks` list and
 *                          no pid records (absent or empty);
 *   anything else        — a records source: its own registry view must be set-equal to
 *                          this run's strict registry AND its per-pid `acquisition`
 *                          receipt must show every strict pid as `live` / `snapshot` /
 *                          `confirmed-empty` — a requested view is not proof that each
 *                          portfolio was actually acquired (Codex R14: a retired
 *                          portfolio's valid blob hid the active one's malformed blob).
 * `{ source, why, sourceRegistryView?, acquisition? }`.
 */
export function trackedSourceProblem(result, strictPortfolioIds = []) {
  const source = String(result?.source || 'unknown')
  const problem = (why, extra = {}) => ({ source, why, ...extra })
  if (!result || typeof result !== 'object' || Array.isArray(result))
    return problem('tracked source is not a records / legacy-blob object')
  if (source === 'seedData-fallback')
    return problem('seedData-fallback is a hard-coded list, not a live universe')
  if (source === 'legacy-global-blob') {
    const pidLess = !Array.isArray(result.records) || result.records.length === 0
    if (!Array.isArray(result.trackedStocks) || !pidLess)
      return problem(
        'legacy-global-blob must be the pid-less shape: a trackedStocks list and no pid records'
      )
    return null
  }
  if (!Array.isArray(result.records))
    return problem(`pid-less source ${source} is not the legacy global blob`)
  const view = result.activePortfolioIds
  if (!Array.isArray(view))
    return problem('records-shaped source carries no registry view of its own')
  const strict = [...new Set(strictPortfolioIds.map((id) => String(id || '').trim()))].sort()
  const seen = [...new Set(view.map((id) => String(id || '').trim()))].sort()
  if (JSON.stringify(strict) !== JSON.stringify(seen))
    return problem(
      `source acquired its records under registry view [${seen.join(', ')}] but this run's strict registry is [${strict.join(', ')}]`,
      { sourceRegistryView: seen }
    )
  const acquisition =
    result.acquisition &&
    typeof result.acquisition === 'object' &&
    !Array.isArray(result.acquisition)
      ? result.acquisition
      : null
  if (!acquisition)
    return problem('records-shaped source carries no per-portfolio acquisition receipt')
  // the receipt is a proof about THIS registry: its keys must be canonical (non-empty, no
  // padding — a trimmed duplicate of a strict id used to slip past set-equal, Codex R18)
  // and their exact set must equal the strict ids (Codex R16: set-equal, not subset)
  const rawKeys = Object.keys(acquisition)
  const nonCanonical = rawKeys.filter((id) => !id || id !== id.trim())
  if (nonCanonical.length > 0)
    return problem(
      `acquisition receipt key(s) not canonical: ${nonCanonical.map((id) => JSON.stringify(id)).join(', ')}`,
      { acquisition }
    )
  const foreign = rawKeys.filter((id) => !strict.includes(id)).sort()
  if (foreign.length > 0)
    return problem(
      `acquisition receipt names portfolio(s) outside this run's strict registry: ${foreign.join(', ')}`,
      { acquisition }
    )
  const unproven = strict.filter(
    (id) => !TRACKED_ACQUISITION_USABLE_STATES.has(acquisition[id]?.state)
  )
  if (unproven.length > 0)
    return problem(
      `acquisition not proven for ${unproven
        .map((id) => `${id} (${acquisition[id]?.state || 'no receipt'})`)
        .join(', ')}`,
      { acquisition }
    )
  return null
}

export function buildCloseUniverse(trackedResult = {}) {
  const prioritized = []
  const activeIds = Array.isArray(trackedResult?.activePortfolioIds)
    ? new Set(trackedResult.activePortfolioIds.map((id) => String(id || '').trim()).filter(Boolean))
    : null
  const records = Array.isArray(trackedResult?.records) ? trackedResult.records : []

  if (records.length > 0) {
    for (const record of records) {
      const portfolioId = String(record?.portfolioId || '').trim()
      // the active set is the registry's word (HPI §2.2 v13, Codex R10): `records` holds
      // every pid-scoped blob ever written — dead / test portfolios too — so an EMPTY
      // active set filters everything; it does not switch the filter off
      if (activeIds && !activeIds.has(portfolioId)) continue
      prioritized.push(...(Array.isArray(record?.trackedStocks) ? record.trackedStocks : []))
    }
    return dedupeTrackedStocks(prioritized)
  }

  if (Array.isArray(trackedResult?.trackedStocks)) prioritized.push(...trackedResult.trackedStocks)
  if (Array.isArray(trackedResult)) prioritized.push(...trackedResult)

  return dedupeTrackedStocks(prioritized)
}

/** `YYYY-MM-DD` of `now` in Asia/Taipei — the registration cut-off calendar (HPI §2.1). */
export function taipeiDateKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now instanceof Date ? now : new Date(now))
}

/** A price row's Taipei market date from its `ts`, or null when the timestamp does not parse. */
export function rowMarketDate(ts) {
  const parsed = new Date(ts)
  if (Number.isNaN(parsed.getTime())) return null
  return taipeiDateKey(parsed)
}

/** The trading day strictly before `dateKey` (holiday table aware); '' when none within 16 days. */
export function previousTradingDayKey(dateKey) {
  const cursor = new Date(`${dateKey}T00:00:00Z`)
  if (Number.isNaN(cursor.getTime())) return ''
  cursor.setUTCDate(cursor.getUTCDate() - 1)
  // one calendar authority (R5): walk back from the day before with market.js
  const resolved = resolveLastTradingDayKey(cursor.toISOString().slice(0, 10))
  // the authority returns its input (and warns) when the holiday table is exhausted
  return resolved && isTradingDay(resolved) ? resolved : ''
}

/** Outcomes that leave a portfolio WITHOUT evidence for the day (close is still written, coverage is partial). */
export const EVIDENCE_MISSING_OUTCOMES = Object.freeze([
  'holdings_unavailable',
  HOLDINGS_EVIDENCE_INVALID,
  EVIDENCE_STORE_NOT_REMOTE,
])

/** A seal storage error outside the closed outcome set: the run fails, nothing is priced or written. */
export const EVIDENCE_SEAL_ERROR = 'evidence_seal_error'

function describeError(error) {
  return redactText(error?.message || error).slice(0, 300)
}

/**
 * Step (1) of the collector (HPI §2.1): seal evidence(t) for every active
 * portfolio, create-only. The CLOSED outcomes are receipt rows; a storage error
 * outside them throws `EVIDENCE_SEAL_ERROR` and the collector fails the run.
 */
export async function sealHoldingsEvidenceForRun({
  portfolioIds = [],
  economicDate,
  origin,
  runId,
  sealedAt,
  loadPortfolioHoldingsImpl = loadPortfolioHoldings,
  sealImpl = sealHoldingsEvidence,
  storeOptions = {},
  logger = console,
} = {}) {
  const results = []
  for (const portfolioId of portfolioIds) {
    let lots
    try {
      lots = await loadPortfolioHoldingsImpl(portfolioId, { origin })
    } catch (error) {
      logger.warn?.(
        `[collect-close] holdings unavailable for ${portfolioId}:`,
        error?.message || error
      )
      results.push({ portfolioId, outcome: 'holdings_unavailable', detail: describeError(error) })
      continue
    }
    const canonical = canonicalizeHoldingsRows(lots)
    if (!canonical.ok) {
      results.push({ portfolioId, outcome: canonical.reason, detail: canonical.detail })
      continue
    }
    let payload
    try {
      payload = buildHoldingsEvidencePayload({
        portfolioId,
        economicDate,
        sealedAt,
        runId,
        sourceKind: portfolioId === OWNER_PORTFOLIO_ID ? 'brain' : 'portfolio-blob',
        // the raw payload as received, before canonicalization
        sourceSha256: sha256Hex(JSON.stringify(lots)),
        rows: canonical.rows,
      })
    } catch (error) {
      results.push({
        portfolioId,
        outcome: HOLDINGS_EVIDENCE_INVALID,
        detail: describeError(error),
      })
      continue
    }
    try {
      const sealed = await sealImpl(payload, storeOptions)
      results.push({
        portfolioId,
        outcome: sealed.outcome,
        sourceKey: sealed.sourceKey,
        sourceRecordHash: sealed.sourceRecordHash,
        existingSourceRecordHash: sealed.existingSourceRecordHash,
        attemptedSourceRecordHash: sealed.attemptedSourceRecordHash,
        rows: sealed.rows,
      })
      if (sealed.outcome === 'sealed_conflict') {
        logger.warn?.(
          `[collect-close] evidence conflict for ${portfolioId} ${economicDate}: first-sealed ${sealed.existingSourceRecordHash} stays canonical, attempt ${sealed.attemptedSourceRecordHash} not written`
        )
      }
    } catch (error) {
      if (error?.code === EVIDENCE_STORE_NOT_REMOTE) {
        logger.error?.(
          `[collect-close] evidence store not remote for ${portfolioId}: ${describeError(error)}`
        )
        results.push({
          portfolioId,
          outcome: EVIDENCE_STORE_NOT_REMOTE,
          detail: describeError(error),
        })
        continue
      }
      // any other storage error is unknown territory (HPI §2.1 v12): the run must not
      // price a universe it cannot prove was sealed — fail closed, nothing written
      const sealError = new Error(
        `[collect-close] evidence seal error for ${portfolioId} ${economicDate}: ${describeError(error)}`
      )
      sealError.code = 'EVIDENCE_SEAL_ERROR'
      sealError.portfolioId = portfolioId
      sealError.cause = error
      throw sealError
    }
  }
  return results
}

/** `sealed_conflict` is an ops event (HPI §2.1 v12): the day stays canonical, but someone must look. */
async function notifyEvidenceConflict(
  { conflicts, economicDate, runId },
  { notifyAlertImpl = notifyAlert, logger = console } = {}
) {
  const lines = conflicts.map(
    (c) =>
      `${c.portfolioId}: first-sealed ${c.existingSourceRecordHash} stays canonical; attempt ${c.attemptedSourceRecordHash} not written`
  )
  try {
    await notifyAlertImpl({
      title: `collect-close evidence conflict ${economicDate}`,
      body: `run ${runId}\n${lines.join('\n')}`.slice(0, 1200),
      severity: 'P2',
      source: 'collect-close',
      topic: 'cron-collect-close-evidence',
      dedupeKey: `collect-close-evidence-conflict-${economicDate}`,
      labels: ['ops-alert', 'collect-close', 'hpi-evidence'],
    })
  } catch (notifyError) {
    logger.warn?.(
      `[collect-close] evidence-conflict notifyAlert failed: ${describeError(notifyError)}`
    )
  }
}

/**
 * evidence(t−1) per portfolio: `{ portfolioId, rows }`, or null when the object is
 * ABSENT. A storage read error is not absence: it is reported in `unreadable` and
 * the collector fails closed on it (HPI §2.2 v12).
 */
export async function loadPriorHoldingsEvidence({
  portfolioIds = [],
  economicDate,
  readImpl = readHoldingsEvidence,
  storeOptions = {},
  logger = console,
} = {}) {
  const previousDate = previousTradingDayKey(economicDate)
  if (!previousDate) return { previousDate: '', rows: [], unreadable: [] }
  const rows = []
  const unreadable = []
  for (const portfolioId of portfolioIds) {
    try {
      const found = await readImpl(portfolioId, previousDate, storeOptions)
      rows.push(found ? { portfolioId, rows: found.payload.rows } : null)
    } catch (error) {
      logger.error?.(
        `[collect-close] prior evidence unreadable for ${portfolioId} ${previousDate}:`,
        error?.message || error
      )
      rows.push(null)
      unreadable.push({ portfolioId, detail: describeError(error) })
    }
  }
  return { previousDate, rows, unreadable }
}

/**
 * evidence(t) per portfolio READ BACK from the store after the seal pass (HPI §2.2 v13,
 * Codex R10 on #1125): the universe trusts persisted canonical rows only. A same-day
 * rerun whose loader is down still has the day's first seal in the store; without the
 * readback that portfolio fell to `holdings_unavailable` and a code bought today (in
 * evidence(t) only) vanished from close(t). A read error is not absence.
 */
export async function loadCurrentHoldingsEvidence({
  portfolioIds = [],
  economicDate,
  readImpl = readHoldingsEvidence,
  storeOptions = {},
  logger = console,
} = {}) {
  const found = new Map()
  const unreadable = []
  for (const portfolioId of portfolioIds) {
    try {
      const record = await readImpl(portfolioId, economicDate, storeOptions)
      if (record) {
        found.set(portfolioId, {
          rows: record.payload.rows,
          sourceRecordHash: record.sourceRecordHash,
        })
      }
    } catch (error) {
      logger.error?.(
        `[collect-close] evidence(${economicDate}) unreadable for ${portfolioId}:`,
        error?.message || error
      )
      unreadable.push({ portfolioId, detail: describeError(error) })
    }
  }
  return { found, unreadable }
}

/**
 * The seal receipts against the store readback (v13): a receipt that carries rows must
 * match the persisted rows (else the run cannot say what it sealed — `readback_absent` /
 * `readback_mismatch`); a receipt without rows takes the persisted first seal when there
 * is one (`rowsFrom: 'store'`), otherwise it stays a missing outcome.
 */
export function reconcileEvidenceWithStore(evidenceResults = [], found = new Map()) {
  const mismatched = []
  const results = evidenceResults.map((result) => {
    const persisted = found.get(result.portfolioId)
    if (Array.isArray(result.rows)) {
      if (!persisted) {
        mismatched.push({ portfolioId: result.portfolioId, reason: 'readback_absent' })
      } else if (jcsStringify(persisted.rows) !== jcsStringify(result.rows)) {
        mismatched.push({
          portfolioId: result.portfolioId,
          reason: 'readback_mismatch',
          sealedSourceRecordHash: result.sourceRecordHash || null,
          storeSourceRecordHash: persisted.sourceRecordHash || null,
        })
      }
      return result
    }
    if (!persisted) return result
    return {
      ...result,
      rows: persisted.rows,
      rowsFrom: 'store',
      storeSourceRecordHash: persisted.sourceRecordHash || null,
    }
  })
  return { results, mismatched }
}

/**
 * universe(t) = ⋃ evidence(t).codes ∪ ⋃ evidence(t−1).codes ∪ tracked-stocks (HPI §2.2).
 * A code known only from evidence carries no instrument identity (v12): it is NOT
 * labelled an equity — `type: null, identity: 'unresolved'` — it is priced (the type
 * filter cannot classify it; a warrant's missing kbar is a tolerated no-data skip)
 * and listed in `meta.universeCoverage.unresolvedIdentityCodes` so the HPI reader
 * certifies or rejects it (`instrument_identity_uncertified`).
 */
export function buildEvidenceUniverse({
  trackedUniverse = [],
  evidenceResults = [],
  priorEvidence = [],
} = {}) {
  const byCode = new Map(trackedUniverse.map((stock) => [stock.code, stock]))
  const evidenceCodes = new Set()
  const priorCodes = new Set()
  for (const result of evidenceResults) {
    for (const row of Array.isArray(result?.rows) ? result.rows : []) evidenceCodes.add(row.code)
  }
  for (const prior of priorEvidence) {
    for (const row of Array.isArray(prior?.rows) ? prior.rows : []) priorCodes.add(row.code)
  }
  let evidenceOnlyCount = 0
  const unresolved = []
  for (const code of [...evidenceCodes, ...priorCodes]) {
    if (byCode.has(code)) continue
    byCode.set(code, {
      code,
      name: code,
      type: null,
      source: 'holdings-evidence',
      identity: 'unresolved',
    })
    evidenceOnlyCount += 1
    unresolved.push(code)
  }
  return {
    records: Array.from(byCode.values()),
    trackedCount: trackedUniverse.length,
    evidenceCodeCount: evidenceCodes.size,
    priorEvidenceCodeCount: priorCodes.size,
    evidenceOnlyCount,
    unresolvedIdentityCodes: unresolved.sort(),
  }
}

/** `meta.universeCoverage` (HPI §2.2 v7 / v12): exact shape, ids and codes sorted ascending. */
export function buildUniverseCoverage(evidenceResults = [], { unresolvedIdentityCodes = [] } = {}) {
  // a missing outcome whose rows came back from the store (evidence(t) first-sealed by
  // an earlier run today, v13) is not missing from the universe
  const missing = evidenceResults
    .filter((r) => EVIDENCE_MISSING_OUTCOMES.includes(r.outcome) && !Array.isArray(r.rows))
    .map((r) => r.portfolioId)
    .sort()
  const conflicting = evidenceResults
    .filter((r) => r.outcome === 'sealed_conflict')
    .map((r) => r.portfolioId)
    .sort()
  return {
    status: missing.length > 0 ? 'partial' : 'complete',
    missingHoldingsPortfolios: Array.from(new Set(missing)),
    conflictingHoldingsPortfolios: Array.from(new Set(conflicting)),
    unresolvedIdentityCodes: Array.from(new Set(unresolvedIdentityCodes)).sort(),
  }
}

export async function loadTrackedStocks(options = {}) {
  const result = await loadTrackedStocksWithFallback({ listImpl: blobList, ...options })
  const logger = options.logger || console
  logger.info?.(`[collect-close] using tracked stocks source=${result.source}`)
  return result
}

function extractCompleteJsonObjects(text) {
  const objects = []
  let start = -1
  let depth = 0
  let inString = false
  let escaped = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }

    if (char === '"') {
      inString = true
      continue
    }

    if (char === '{') {
      if (depth === 0) start = index
      depth += 1
      continue
    }

    if (char === '}' && depth > 0) {
      depth -= 1
      if (depth === 0 && start >= 0) {
        objects.push(text.slice(start, index + 1))
        start = -1
      }
    }
  }

  return objects
}

function parseCollectorJson(raw) {
  try {
    return JSON.parse(raw)
  } catch (primaryError) {
    const candidates = []
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const lastLine = lines[lines.length - 1]
    if (lastLine && lastLine !== raw) candidates.push(lastLine)
    candidates.push(...extractCompleteJsonObjects(raw).reverse())

    const seen = new Set()
    for (const candidate of candidates) {
      if (!candidate || seen.has(candidate)) continue
      seen.add(candidate)
      try {
        return JSON.parse(candidate)
      } catch {
        // Keep trying older complete JSON-looking fragments.
      }
    }

    const fallbackError = new Error(
      `collector stdout did not contain a parseable JSON payload after fallback: ${primaryError?.message || primaryError}`
    )
    fallbackError.cause = primaryError
    throw fallbackError
  }
}

function parseCollectorPayload(stdout) {
  const raw = String(stdout || '').trim()
  if (!raw) throw new Error('collector returned empty stdout')
  const payload = parseCollectorJson(raw)
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('collector returned invalid JSON payload')
  }
  if (!payload.prices || typeof payload.prices !== 'object' || Array.isArray(payload.prices)) {
    throw new Error('collector payload missing prices map')
  }
  if (!Array.isArray(payload.errors)) {
    throw new Error('collector payload missing errors array')
  }
  return payload
}

export function runPythonCollector(codes, options = {}) {
  const python = String(
    options.python || process.env.SHIOAJI_COLLECTOR_PYTHON || '/usr/bin/python3'
  ).trim()
  const script = String(options.script || getCollectorPath()).trim()
  const timeout = Number(options.timeoutMs || process.env.COLLECT_CLOSE_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS
  const env = {
    ...process.env,
    ...(options.env || {}),
    SHIOAJI_READONLY: 'true',
    SHIOAJI_ALLOW_ORDER: 'false',
  }
  const args = [script, '--codes', codes.join(',')]
  if (options.envFile) args.push('--env-file', String(options.envFile))

  return new Promise((resolve, reject) => {
    execFile(
      python,
      args,
      {
        cwd: options.cwd || process.cwd(),
        env,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: options.maxBuffer || 1024 * 1024 * 10,
      },
      (error, stdout = '', stderr = '') => {
        if (error) {
          const detail = redactText(stderr || stdout || error.message, env).slice(0, 1000)
          const collectorError = new Error(
            `[collect-close] collector failed (${error.code || 'unknown'}): ${detail}`
          )
          collectorError.cause = new Error(detail)
          collectorError.stderr = detail
          collectorError.stdout = redactText(stdout, env).slice(0, 1000)
          collectorError.exitCode = error.code || 1
          reject(collectorError)
          return
        }

        try {
          resolve(parseCollectorPayload(stdout))
        } catch (parseError) {
          const collectorError = new Error(
            `[collect-close] failed to parse collector JSON: ${parseError?.message || parseError}`
          )
          collectorError.stderr = redactText(stderr, env).slice(0, 1000)
          collectorError.stdout = redactText(stdout, env).slice(0, 1000)
          collectorError.cause = parseError
          reject(collectorError)
        }
      }
    )
  })
}

function latestIso(values = []) {
  return values
    .filter(Boolean)
    .map((value) => String(value))
    .sort()
    .slice(-1)[0]
}

export function mergeCollectorPayloads(payloads = [], batchErrors = []) {
  const prices = {}
  const errors = [...batchErrors]
  const dates = []
  const asOfValues = []

  for (const payload of payloads) {
    if (payload?.date) dates.push(payload.date)
    if (payload?.asOf) asOfValues.push(payload.asOf)
    Object.assign(prices, payload?.prices || {})
    errors.push(...(Array.isArray(payload?.errors) ? payload.errors : []))
  }

  const asOf = latestIso(asOfValues)
  return {
    date: (asOf && asOf.slice(0, 10)) || latestIso(dates) || null,
    asOf: asOf || null,
    prices,
    errors,
  }
}

// Substrings that mean "this instrument simply has no daily kbar" — kept in sync
// with KBARS_NO_DATA_MARKERS / the RuntimeError strings in
// scripts/shioaji/collect_close.py. Used only as a fallback when the collector
// payload predates the structural `reason` field.
const KBARS_NO_DATA_MARKERS = ['no Close values', 'no usable latest close', 'contract not found']

// A per-symbol "no daily kbar" outcome (warrant / index / delisted / halted).
// These must NOT degrade the cron: one symbol missing today's close never blacks
// out the whole snapshot (the reader walks back per-stock). Transient/unknown
// kbars errors (network, timeout) are NOT no-data skips and still degrade so a
// real equity quietly failing to fetch is surfaced.
export function isNoDataSkip(error) {
  if (!error || error.stage !== 'kbars' || !error.code) return false
  if (error.reason === 'no_data') return true
  const message = String(error.message || '')
  return KBARS_NO_DATA_MARKERS.some((marker) => message.includes(marker))
}

// Cleanup/diagnostic outcomes that happen AFTER prices are already collected and
// written (e.g. a Shioaji logout that fails). These must not degrade the cron or
// fire a P2 alert — the snapshot is valid. They are still preserved in the
// payload `errors` array for observability.
export function isDiagnosticOnly(error) {
  return error?.stage === 'logout'
}

function isCandidatePriceRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false
  if (typeof row.close !== 'number' || !Number.isFinite(row.close) || row.close <= 0) {
    return false
  }
  if (typeof row.ts !== 'string' || !row.ts) return false
  if (typeof row.exchange !== 'string' || !row.exchange) return false
  if (Object.prototype.hasOwnProperty.call(row, 'previousClose')) {
    if (
      typeof row.previousClose !== 'number' ||
      !Number.isFinite(row.previousClose) ||
      row.previousClose <= 0
    ) {
      return false
    }
  }
  return true
}

export function buildClosePricePayload({
  merged,
  universeCount,
  trackedTotal = universeCount,
  skippedNonEquity = 0,
  noDataSkips = 0,
  noDataSkipCodes = [],
  diagnostics = 0,
  infraErrors = merged.errors,
  source,
  collectedAt,
  universeCoverage,
  economicDate = merged.date,
}) {
  const rows = {}
  const proofs = {}
  // Reader support is unconditional; writing S4 needs explicit rollout authorization.
  const writeEvidence = process.env.CLOSE_PRICE_EVIDENCE_WRITE === '1'
  for (const [code, raw] of Object.entries(merged.prices)) {
    // Keep malformed legacy rows intact for the canonical schema gate.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      rows[code] = raw
      continue
    }
    const { observation, ...row } = raw
    rows[code] = row
    if (writeEvidence) proofs[code] = buildCloseEvidence(code, row, economicDate, observation)
  }
  return {
    date: merged.date,
    asOf: merged.asOf,
    basis: 'shioaji-raw',
    prices: rows,
    errors: merged.errors,
    meta: {
      source: 'shioaji',
      sourceUniverse: source || 'unknown',
      collector: 'scripts/shioaji/collect_close.py',
      collectedAt,
      // universeCount = post-filter collection count; trackedTotal = pre-filter
      // tracked instruments; skippedNonEquity = warrant/index/bond excluded;
      // noDataSkips = collectible symbols Shioaji had no daily kbar for (tolerated).
      universeCount,
      trackedTotal,
      skippedNonEquity,
      noDataSkips,
      noDataSkipCodes,
      diagnostics,
      priceCount: Object.keys(merged.prices).length,
      errorCount: infraErrors.length,
      readOnly: {
        SHIOAJI_READONLY: 'true',
        SHIOAJI_ALLOW_ORDER: 'false',
      },
      universeCoverage,
      ...(writeEvidence ? { closeEvidence: { schemaVersion: 1, rows: proofs } } : {}),
    },
  }
}

function buildCronFailureError(summary, reason, message) {
  const error = new Error(message)
  error.summary = summary
  error.reason = reason
  return error
}

async function notifyCollectCloseFailure(
  error,
  { notifyAlertImpl = notifyAlert, logger = console } = {}
) {
  try {
    await notifyAlertImpl({
      title: 'collect-close degraded',
      body: String(error?.message || error).slice(0, 1200),
      severity: 'P2',
      source: 'collect-close',
      topic: 'cron-collect-close',
      dedupeKey: `collect-close-${new Date().toISOString().slice(0, 10)}`,
      labels: ['ops-alert', 'collect-close', 'shioaji'],
    })
  } catch (notifyError) {
    logger.warn?.(`[collect-close] notifyAlert failed: ${describeError(notifyError)}`)
  }
}

export async function collectClosePrices({
  trackedResult = null,
  loadTrackedStocksImpl = loadTrackedStocks,
  runCollector = runPythonCollector,
  writeSnapshotCreateOnly = writeClosePricesCreateOnly,
  pruneSnapshots = pruneOldClosePrices,
  retainDays = DEFAULT_RETAIN_DAYS,
  batchSize = DEFAULT_BATCH_SIZE,
  maxJobMs = resolveJobTimeBudgetMs(),
  clock = () => Date.now(),
  acquisitionClock = () => new Date(),
  origin,
  logger = console,
  now = new Date(),
  runId = null,
  loadActivePortfolioIdsImpl = loadActivePortfolioIds,
  loadPortfolioHoldingsImpl = loadPortfolioHoldings,
  sealEvidenceImpl = sealHoldingsEvidence,
  readEvidenceImpl = readHoldingsEvidence,
  evidenceStoreOptions = {},
  // test seam for the write-schema oracle: the payload the collector built, before the gate
  buildPayloadImpl = buildClosePricePayload,
  notifyAlertImpl = notifyAlert,
} = {}) {
  // EVIDENCE FIRST (HPI §2.1; Codex R6 on #1125): the tracked-stocks source is read
  // only after evidence(t) is sealed and evidence(t−1) is read — a tracked-stocks
  // transport error must not cost the day's first seal (holdings keep moving after
  // 22:00, so a retry would seal different input).
  /** @type {any} */
  let resolvedTrackedResult = null
  let trackedOnlyUniverse = []
  let source = 'unknown'

  // (1) seal evidence(t) for every active portfolio (HPI §2.1); (2) the close
  // universe is evidence(t) ∪ evidence(t−1) ∪ tracked-stocks (§2.2). The CLOSED seal
  // outcomes never block the snapshot — they make its coverage `partial`. Anything
  // that leaves the universe unknowable (registry unreadable, evidence(t−1)
  // unreadable, an unknown seal storage error) fails closed: nothing priced, nothing
  // written (§2.2 v12).
  const economicDate = resolveLastTradingDayKey(taipeiDateKey(now))
  const sealedAt = new Date(now).toISOString()
  const resolvedRunId = runId || `${economicDate}-${sealedAt.replace(/[:.]/gu, '')}`
  const failClosed = (reason, message, extra = {}) =>
    buildCronFailureError(
      {
        economicDate,
        runId: resolvedRunId,
        total: 0,
        trackedTotal: trackedOnlyUniverse.length,
        skippedNonEquity: 0,
        priceCount: 0,
        errorCount: 1,
        status: 'degraded',
        degradedReason: reason,
        source,
        ...extra,
      },
      reason,
      message
    )
  let portfolioIds
  try {
    portfolioIds = Array.from(
      new Set(
        (await loadActivePortfolioIdsImpl({ origin, strict: true }))
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      )
    )
  } catch (error) {
    // strict: a registry that cannot be read throws (not an empty registry), and only
    // an EXISTING registry whose id array is empty is the genuine `[]` that may price
    // tracked-only; an absent registry is the owner in both modes
    logger.error?.(`[collect-close] active portfolio registry unreadable: ${describeError(error)}`)
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] active portfolio registry unreadable; refusing to seal or price: ${describeError(error)}`,
      { activePortfolioIds: null, activePortfolioIdsError: describeError(error) }
    )
  }
  let evidenceResults
  try {
    evidenceResults = await sealHoldingsEvidenceForRun({
      portfolioIds,
      economicDate,
      origin,
      runId: resolvedRunId,
      sealedAt,
      loadPortfolioHoldingsImpl,
      sealImpl: sealEvidenceImpl,
      storeOptions: evidenceStoreOptions,
      logger,
    })
  } catch (error) {
    if (error?.code !== 'EVIDENCE_SEAL_ERROR') throw error
    logger.error?.(`[collect-close] evidence seal error: ${describeError(error)}`)
    throw failClosed(EVIDENCE_SEAL_ERROR, error.message, {
      activePortfolioIds: portfolioIds,
      evidenceSealError: { portfolioId: error.portfolioId, detail: describeError(error.cause) },
    })
  }
  // evidence(t) read back from the store (v13): the universe trusts persisted rows
  // only — a receipt is what this run did, the store is what the day holds
  const current = await loadCurrentHoldingsEvidence({
    portfolioIds,
    economicDate,
    readImpl: readEvidenceImpl,
    storeOptions: evidenceStoreOptions,
    logger,
  })
  if (current.unreadable.length > 0) {
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] evidence(${economicDate}) unreadable after sealing for ${current.unreadable
        .map((u) => u.portfolioId)
        .join(', ')}; refusing to price a universe it cannot read back`,
      { activePortfolioIds: portfolioIds, currentEvidenceUnreadable: current.unreadable }
    )
  }
  const reconciled = reconcileEvidenceWithStore(evidenceResults, current.found)
  if (reconciled.mismatched.length > 0) {
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] evidence(${economicDate}) readback does not match the seal receipt for ${reconciled.mismatched
        .map((m) => `${m.portfolioId} (${m.reason})`)
        .join(', ')}; refusing to price`,
      { activePortfolioIds: portfolioIds, evidenceReadbackMismatch: reconciled.mismatched }
    )
  }
  evidenceResults = reconciled.results
  // the conflict alert only AFTER the readback proved the first seal is what the store
  // holds (Codex R12: it used to announce 「first-sealed stays canonical」 before a
  // readback that could still fail the run); still before pricing
  const conflicts = evidenceResults.filter((r) => r.outcome === 'sealed_conflict')
  if (conflicts.length > 0) {
    await notifyEvidenceConflict(
      { conflicts, economicDate, runId: resolvedRunId },
      { notifyAlertImpl, logger }
    )
  }
  const prior = await loadPriorHoldingsEvidence({
    portfolioIds,
    economicDate,
    readImpl: readEvidenceImpl,
    storeOptions: evidenceStoreOptions,
    logger,
  })
  if (prior.unreadable.length > 0) {
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] evidence(${prior.previousDate}) unreadable for ${prior.unreadable
        .map((u) => u.portfolioId)
        .join(
          ', '
        )}; a code sold on ${economicDate} could vanish from the universe — refusing to price`,
      { activePortfolioIds: portfolioIds, priorEvidenceUnreadable: prior.unreadable }
    )
  }
  // only now the tracked-stocks source (evidence is sealed whatever happens below); a
  // source that cannot be read leaves the universe unknowable → the same closed reason
  // as the registry / prior-evidence cases (Codex R8: it fell out of the namespace as
  // `collector_failed`)
  try {
    // the run's STRICT registry drives the ACQUISITION too (v13, Codex R12): the loader
    // must not read the registry a second time, and must not hand back seedData
    resolvedTrackedResult =
      trackedResult ||
      (await loadTrackedStocksImpl({ logger, origin, portfolioIds, allowSeedDataFallback: false }))
  } catch (error) {
    logger.error?.(`[collect-close] tracked-stocks source unreadable: ${describeError(error)}`)
    // the loader's per-pid receipt crosses the failure boundary (Codex R16): the summary of
    // a run that refused to price still says WHICH portfolio was malformed / unreadable /
    // absent, exactly as a priced run's `trackedAcquisition` does
    const failedAcquisition =
      error?.acquisition &&
      typeof error.acquisition === 'object' &&
      !Array.isArray(error.acquisition)
        ? error.acquisition
        : null
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] tracked-stocks source unreadable after evidence was sealed; refusing to price: ${describeError(error)}`,
      {
        activePortfolioIds: portfolioIds,
        trackedSourceError: describeError(error),
        trackedAcquisition: summarizeTrackedAcquisition(failedAcquisition),
        ...(failedAcquisition
          ? { trackedSource: { why: describeError(error), acquisition: failedAcquisition } }
          : {}),
      }
    )
  }
  // a tracked source the run cannot vouch for is not priced (v13, Codex R12): seedData is
  // not a live universe; a records-shaped source must have been acquired under THIS run's
  // registry (its own view set-equal to the strict ids — a stale second read cannot
  // decide which portfolios were fetched); a pid-less source must be the legacy global
  // blob, nothing else
  const sanction = trackedSourceProblem(resolvedTrackedResult, portfolioIds)
  if (sanction) {
    throw failClosed(
      'universe_source_unreadable',
      `[collect-close] tracked-stocks source not sanctioned: ${sanction.why}; refusing to price`,
      {
        activePortfolioIds: portfolioIds,
        trackedSource: sanction,
        trackedAcquisition: summarizeTrackedAcquisition(resolvedTrackedResult?.acquisition),
      }
    )
  }
  // the run's STRICT registry read is the only active-portfolio authority (v13, Codex
  // R10): the tracked source carries its own non-strict copy, which reads `[]` on a
  // silent failure and would then admit every retired / test pid record
  trackedOnlyUniverse = buildCloseUniverse({
    ...resolvedTrackedResult,
    activePortfolioIds: portfolioIds,
  })
  source = resolvedTrackedResult?.source || 'unknown'
  const trackedAcquisition = summarizeTrackedAcquisition(resolvedTrackedResult?.acquisition)
  const evidenceReceipt = evidenceResults.map(({ rows, ...rest }) => ({
    ...rest,
    rowCount: Array.isArray(rows) ? rows.length : null,
  }))
  const hasAnyEvidence =
    evidenceResults.some((r) => Array.isArray(r.rows)) || prior.rows.some(Boolean)
  let universeCoverage = buildUniverseCoverage(evidenceResults)
  const evidenceSummary = {
    economicDate,
    runId: resolvedRunId,
    activePortfolioIds: portfolioIds,
    evidence: evidenceReceipt,
    priorEvidenceDate: prior.previousDate,
    universeCoverage,
    // per-pid tracked-stocks acquisition receipt (v13, Codex R14): null for the pid-less legacy blob
    trackedAcquisition,
  }
  if (portfolioIds.length > 0 && !hasAnyEvidence) {
    throw buildCronFailureError(
      {
        ...evidenceSummary,
        total: 0,
        trackedTotal: trackedOnlyUniverse.length,
        skippedNonEquity: 0,
        priceCount: 0,
        errorCount: 1,
        status: 'degraded',
        source,
      },
      'universe_source_missing',
      `[collect-close] no holdings evidence for ${economicDate} nor ${prior.previousDate || '(none)'} across ${portfolioIds.length} active portfolio(s); refusing to write a snapshot from tracked-stocks alone`
    )
  }
  const universeBuild = buildEvidenceUniverse({
    trackedUniverse: trackedOnlyUniverse,
    evidenceResults,
    priorEvidence: prior.rows,
  })
  const trackedUniverse = universeBuild.records
  universeCoverage = buildUniverseCoverage(evidenceResults, {
    unresolvedIdentityCodes: universeBuild.unresolvedIdentityCodes,
  })
  evidenceSummary.universeCoverage = universeCoverage

  // A genuinely empty tracked source is an ops failure (the source is broken /
  // returned nothing). This is distinct from "had instruments but all non-equity".
  if (trackedUniverse.length === 0) {
    throw buildCronFailureError(
      {
        ...evidenceSummary,
        total: 0,
        trackedTotal: 0,
        skippedNonEquity: 0,
        priceCount: 0,
        errorCount: 1,
        status: 'degraded',
        source,
      },
      'empty_universe',
      '[collect-close] no live instrument for the active registry (pid-scoped records outside it are filtered; a pid-less legacy blob would still count)'
    )
  }

  // Warrants/index/bonds have no Shioaji retail daily kbar — exclude them so a
  // single warrant ("no Close values") cannot trip the whole cron to degraded
  // and block markCronSuccess. Their prices still flow via FinMind valuation.
  const universe = trackedUniverse.filter((stock) => !isSkippedClosePriceInstrument(stock))
  const skippedNonEquity = trackedUniverse.length - universe.length
  if (skippedNonEquity > 0) {
    logger.info?.(
      `[collect-close] excluded ${skippedNonEquity} non-equity instrument(s) ` +
        `(warrant/index/bond) from close-price universe`
    )
  }
  const codes = universe.map((stock) => stock.code)

  // Every tracked instrument is non-equity → nothing for Shioaji to collect.
  // That is a successful no-op (their prices come from FinMind), not a failure:
  // do not run the collector, do not write a snapshot, and let the handler mark
  // cron success so server-health does not flag a phantom stale marker.
  if (codes.length === 0) {
    logger.info?.(
      `[collect-close] no equity/ETF instruments to collect ` +
        `(all ${skippedNonEquity} tracked instruments are non-equity); skipping as no-op`
    )
    return {
      ...evidenceSummary,
      date: null,
      asOf: null,
      status: 'ok',
      noOp: 'all_non_equity',
      total: 0,
      trackedTotal: trackedUniverse.length,
      skippedNonEquity,
      noDataSkips: 0,
      priceCount: 0,
      errorCount: 0,
      source,
    }
  }

  const payloads = []
  const batchErrors = []
  const batches = chunkCodes(codes, batchSize)
  const jobStart = clock()
  const timeBudgetMs = normalizePositiveMs(maxJobMs, DEFAULT_JOB_TIME_BUDGET_MS)
  let skippedTimeBudget = 0

  for (let index = 0; index < batches.length; index += 1) {
    if (clock() - jobStart >= timeBudgetMs) {
      const skippedCodes = batches.slice(index).reduce((sum, batch) => sum + batch.length, 0)
      const skippedBatches = batches.length - index
      skippedTimeBudget = skippedCodes
      batchErrors.push({
        code: null,
        stage: 'time_budget',
        message: `time budget ${timeBudgetMs}ms reached; skipped ${skippedCodes} codes in ${skippedBatches} batches`,
      })
      logger.warn?.(
        `[collect-close] time budget ${timeBudgetMs}ms reached at batch ${index + 1}/${batches.length}; ` +
          `skipping ${skippedCodes} remaining codes`
      )
      break
    }

    const batch = batches[index]
    try {
      payloads.push(await runCollector(batch))
    } catch (error) {
      batchErrors.push({
        code: null,
        stage: 'collector_batch',
        message: redactText(error?.message || error).slice(0, 500),
      })
      logger.error?.(
        `[collect-close] collector batch failed (exitCode=${error?.exitCode ?? 'unknown'})`
      )
    }
  }

  const merged = mergeCollectorPayloads(payloads, batchErrors)
  const priceCount = Object.keys(merged.prices).length
  // Classify collector errors three ways:
  //  - noDataSkips: per-symbol "no daily kbar" (warrant/index/delisted) — tolerated
  //    (a single missing symbol never blacks out the snapshot).
  //  - diagnostics: post-collection cleanup failures (e.g. logout) — tolerated.
  //  - infraErrors: everything else (batch crash, timeout, transient kbars) — degrade.
  const noDataSkips = merged.errors.filter(isNoDataSkip)
  const diagnostics = merged.errors.filter(
    (error) => !isNoDataSkip(error) && isDiagnosticOnly(error)
  )
  const infraErrors = merged.errors.filter(
    (error) => !isNoDataSkip(error) && !isDiagnosticOnly(error)
  )
  const summary = {
    ...evidenceSummary,
    universe: {
      trackedCount: universeBuild.trackedCount,
      evidenceCodeCount: universeBuild.evidenceCodeCount,
      priorEvidenceCodeCount: universeBuild.priorEvidenceCodeCount,
      evidenceOnlyCount: universeBuild.evidenceOnlyCount,
      unresolvedIdentityCodes: universeBuild.unresolvedIdentityCodes,
    },
    date: merged.date,
    asOf: merged.asOf,
    total: codes.length,
    trackedTotal: trackedUniverse.length,
    skippedNonEquity,
    noDataSkips: noDataSkips.length,
    noDataSkipCodes: noDataSkips.map((error) => error.code),
    diagnostics: diagnostics.length,
    batches: batches.length,
    skippedTimeBudget,
    priceCount,
    errorCount: infraErrors.length,
    status: infraErrors.length > 0 ? 'degraded' : 'ok',
    degradedReason: infraErrors.length > 0 ? 'collector_errors' : null,
    source,
  }
  if (infraErrors.some((error) => error?.stage === 'time_budget')) {
    summary.degradedReason = 'time_budget'
  }

  if (!merged.date || !merged.asOf || priceCount === 0) {
    throw buildCronFailureError(
      summary,
      'no_prices',
      `[collect-close] collector produced no usable prices ` +
        `(${infraErrors.length} infra errors, ${noDataSkips.length} no-data skips)`
    )
  }

  // HA 12/24: a single suspended stock's stale row (latest inside the 14-day kbar
  // window) must not black out the entire close snapshot. Valid-shaped off-date
  // rows are stripped from `prices` and recorded in `meta.noDataSkipCodes` BEFORE
  // the write schema gate. Malformed rows stay in `prices` so schema validation
  // still rejects them as `collector_bug`. Reject the whole snapshot when the
  // collector/payload date differs from `economicDate`, when batches carry
  // different dates, or when more than half of `codes.length` are not on-date.
  const offDateRows = Object.entries(merged.prices)
    .filter(([, row]) => isCandidatePriceRow(row))
    .map(([code, row]) => ({ code, ts: row.ts, marketDate: rowMarketDate(row.ts) }))
    .filter((row) => row.marketDate !== economicDate)
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const batchDates = new Set(payloads.map((item) => item?.date).filter(Boolean))
  const hasCrossDateBatches = batchDates.size > 1
  const offDateCodeSet = new Set(offDateRows.map((row) => row.code))
  const filteredPrices = Object.fromEntries(
    Object.entries(merged.prices).filter(([code]) => !offDateCodeSet.has(code))
  )
  const filteredPriceCount = Object.keys(filteredPrices).length
  const mergedNoDataSkipCodes = Array.from(
    new Set([...noDataSkips.map((error) => error.code), ...offDateRows.map((row) => row.code)])
  )
  const onDateRequestedCount = codes.filter((code) =>
    Object.prototype.hasOwnProperty.call(filteredPrices, code)
  ).length
  const notTodayCount = Math.max(0, codes.length - onDateRequestedCount)
  // Reject the whole run when more than half of `codes.length` are not on-date
  // (stale off-date rows plus pre-existing no-data codes). `skippedNonEquity`
  // instruments are already excluded from `codes`. Pure no-data over-half runs
  // report `too_many_missing_prices` instead of `economic_date_mismatch`.
  const tooManyNotToday = notTodayCount * 2 > codes.length
  const hasDateMismatch =
    merged.date !== economicDate ||
    hasCrossDateBatches ||
    (tooManyNotToday && offDateRows.length > 0)
  const hasWholeRunRejection = hasDateMismatch || tooManyNotToday
  const useFilteredPayload = !hasWholeRunRejection && filteredPriceCount > 0
  const effectiveMerged = useFilteredPayload ? { ...merged, prices: filteredPrices } : merged
  const effectiveNoDataSkipCodes = useFilteredPayload
    ? mergedNoDataSkipCodes
    : summary.noDataSkipCodes
  if (useFilteredPayload) {
    summary.priceCount = filteredPriceCount
    summary.noDataSkips = mergedNoDataSkipCodes.length
    summary.noDataSkipCodes = mergedNoDataSkipCodes
  }

  // Construction belongs to the same collector-bug boundary as schema
  // validation: malformed rows must never become an infrastructure failure.
  let payload
  try {
    payload = buildPayloadImpl({
      merged: effectiveMerged,
      universeCount: codes.length,
      trackedTotal: trackedUniverse.length,
      skippedNonEquity,
      noDataSkips: effectiveNoDataSkipCodes.length,
      noDataSkipCodes: effectiveNoDataSkipCodes,
      diagnostics: diagnostics.length,
      infraErrors,
      source,
      collectedAt: new Date(acquisitionClock()).toISOString(),
      economicDate,
      universeCoverage,
    })
    assertClosePriceWritePayload(payload)
  } catch (error) {
    const bugError = buildCronFailureError(
      { ...summary, status: 'degraded', degradedReason: COLLECTOR_BUG },
      COLLECTOR_BUG,
      `[collect-close] close-price payload violates the write schema: ${redactText(error?.message || error)}`
    )
    bugError.cause = error
    throw bugError
  }
  // evidence(t) may only bind to close(t) (HPI §2.2 v12): defense-in-depth check
  // after buildPayloadImpl + schema gate in case a builder hook injected or rewrote
  // an off-date row or date. The write key below is always `economicDate`.
  const postBuildOffDateRows = Object.entries(payload.prices)
    .map(([code, row]) => ({ code, ts: row.ts, marketDate: rowMarketDate(row.ts) }))
    .filter((row) => row.marketDate !== economicDate)
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  const effectiveOffDateRows = offDateRows.length > 0 ? offDateRows : postBuildOffDateRows
  if (
    merged.date !== economicDate ||
    hasCrossDateBatches ||
    tooManyNotToday ||
    payload.date !== economicDate ||
    postBuildOffDateRows.length > 0
  ) {
    const rejectionReason =
      merged.date !== economicDate ||
      payload.date !== economicDate ||
      hasCrossDateBatches ||
      postBuildOffDateRows.length > 0 ||
      (tooManyNotToday && offDateRows.length > 0)
        ? 'economic_date_mismatch'
        : 'too_many_missing_prices'
    const keepOffDateRows =
      hasCrossDateBatches || effectiveOffDateRows.some((row) => row.marketDate === null)
    const isCodeFreeOverHalf =
      tooManyNotToday &&
      merged.date === economicDate &&
      payload.date === economicDate &&
      !keepOffDateRows
    const why =
      merged.date !== economicDate
        ? `collector market date ${merged.date} is not the evidence economic date ${economicDate}`
        : payload.date !== economicDate
          ? `payload date ${payload.date} is not the evidence economic date ${economicDate}`
          : hasCrossDateBatches
            ? `collector batches carry multiple market dates (${[...batchDates].sort().join(', ')})`
            : rejectionReason === 'too_many_missing_prices'
              ? `${notTodayCount}/${codes.length} code(s) have no close data for ${economicDate} (more than half)`
              : tooManyNotToday
                ? `${notTodayCount}/${codes.length} code(s) have no close for ${economicDate} (more than half)`
                : `${postBuildOffDateRows.length} price row(s) carry another market date (${postBuildOffDateRows
                    .map((r) => `${r.code}@${r.marketDate ?? 'invalid'}`)
                    .join(', ')})`
    let failureSummary
    if (isCodeFreeOverHalf) {
      const { noDataSkipCodes: _omittedSkipCodes, universe: rawUniverse, ...safeSummary } = summary
      const safeUniverse =
        rawUniverse && typeof rawUniverse === 'object'
          ? {
              trackedCount: rawUniverse.trackedCount,
              evidenceCodeCount: rawUniverse.evidenceCodeCount,
              priorEvidenceCodeCount: rawUniverse.priorEvidenceCodeCount,
              evidenceOnlyCount: rawUniverse.evidenceOnlyCount,
              unresolvedIdentityCount: Array.isArray(rawUniverse.unresolvedIdentityCodes)
                ? rawUniverse.unresolvedIdentityCodes.length
                : 0,
            }
          : rawUniverse
      const safeCoverage =
        safeSummary.universeCoverage && typeof safeSummary.universeCoverage === 'object'
          ? {
              ...safeSummary.universeCoverage,
              unresolvedIdentityCodes: [],
              unresolvedIdentityCount: Array.isArray(
                safeSummary.universeCoverage.unresolvedIdentityCodes
              )
                ? safeSummary.universeCoverage.unresolvedIdentityCodes.length
                : 0,
            }
          : safeSummary.universeCoverage
      failureSummary = {
        ...safeSummary,
        ...(safeUniverse ? { universe: safeUniverse } : {}),
        universeCoverage: safeCoverage,
        status: 'degraded',
        degradedReason: rejectionReason,
        offDateCount: effectiveOffDateRows.length,
        notTodayCount,
      }
    } else {
      failureSummary = {
        ...summary,
        status: 'degraded',
        degradedReason: rejectionReason,
        offDateRows: effectiveOffDateRows,
      }
    }
    throw buildCronFailureError(
      failureSummary,
      rejectionReason,
      `[collect-close] ${why}; refusing to bind evidence(${economicDate}) to close(${economicDate})`
    )
  }
  if (Object.keys(payload.prices).length === 0) {
    throw buildCronFailureError(
      summary,
      'no_prices',
      `[collect-close] collector produced no usable prices for ${economicDate} ` +
        `(${infraErrors.length} infra errors, ${effectiveNoDataSkipCodes.length} no-data skips)`
    )
  }
  if (offDateRows.length > 0) {
    logger.info?.(`[collect-close] ${offDateRows.length} 檔今天沒有收盤價`)
  }
  try {
    const closeResult = await writeSnapshotCreateOnly(economicDate, payload)
    summary.close = {
      outcome: closeResult?.outcome || 'sealed',
      sourceRecordHash: closeResult?.sourceRecordHash || null,
      existingSourceRecordHash: closeResult?.existingSourceRecordHash || null,
      attemptedSourceRecordHash: closeResult?.attemptedSourceRecordHash || null,
    }
    if (summary.close.outcome === 'sealed_conflict') {
      // first-sealed stays canonical; this run's prices were not written
      summary.status = 'degraded'
      summary.degradedReason = 'close_sealed_conflict'
      logger.warn?.(
        `[collect-close] close snapshot ${merged.date} already sealed with different bytes (${summary.close.existingSourceRecordHash}); this run's payload (${summary.close.attemptedSourceRecordHash}) was not written`
      )
    }
  } catch (error) {
    const writeError = buildCronFailureError(
      { ...summary, status: 'degraded', degradedReason: 'snapshot_write_failed' },
      'snapshot_write_failed',
      `[collect-close] close-price snapshot write failed: ${redactText(error?.message || error)}`
    )
    writeError.cause = error
    writeError.remoteErrors = error?.remoteErrors
    throw writeError
  }

  // v13: `pruneSnapshots` never deletes a close snapshot any more (immutable HPI input);
  // it reports what it retained and sweeps stale local tombstones
  try {
    const pruned = await pruneSnapshots(retainDays)
    summary.pruned = Array.isArray(pruned?.deleted) ? pruned.deleted.length : 0
    // the receipt shows what the (non-)prune saw (Codex R12: the function's return was dropped)
    summary.immutableRetained = Array.isArray(pruned?.immutableRetained)
      ? pruned.immutableRetained.length
      : 0
    summary.tombstonesSwept = Number.isFinite(pruned?.tombstonesSwept) ? pruned.tombstonesSwept : 0
  } catch (error) {
    summary.pruneError = String(error?.message || error).slice(0, 200)
  }

  return { ...summary, payload }
}

export function isAuthorized(req) {
  const cronSecret = getCronSecret()
  if (!cronSecret) return false
  return req.headers.authorization === `Bearer ${cronSecret}`
}

export function resolveRequestOrigin(req) {
  return resolveInternalApiOrigin(req)
}

async function markCollectCloseFailure(error, options = {}) {
  const markFailureImpl = options.markCronFailureImpl || markCronFailure
  const logger = options.logger || console
  try {
    await markFailureImpl(CRON_JOB, error, getCronMarkerOptions(options))
  } catch (markerError) {
    logger.error?.(`[collect-close] failed to write failure marker: ${describeError(markerError)}`)
  }
}

export async function handleCollectClose(req, res, options = {}) {
  const logger = options.logger || console
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')

  if (req.method === 'OPTIONS') return res.status(200).end()
  if (!['GET', 'POST'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' })
  }
  if (!isAuthorized(req)) return res.status(401).json({ error: 'Unauthorized' })

  try {
    const origin = resolveRequestOrigin(req)
    const summary = await collectClosePrices({
      loadTrackedStocksImpl: options.loadTrackedStocks,
      runCollector: options.runCollector,
      writeSnapshotCreateOnly: options.writeSnapshotCreateOnly,
      pruneSnapshots: options.pruneSnapshots,
      retainDays: options.retainDays,
      batchSize: options.batchSize,
      maxJobMs: options.maxJobMs,
      clock: options.clock,
      trackedResult: options.trackedResult,
      logger,
      origin,
      now: options.now,
      runId: options.runId,
      loadActivePortfolioIdsImpl: options.loadActivePortfolioIds,
      loadPortfolioHoldingsImpl: options.loadPortfolioHoldings,
      sealEvidenceImpl: options.sealEvidence,
      readEvidenceImpl: options.readEvidence,
      evidenceStoreOptions: options.evidenceStoreOptions,
      buildPayloadImpl: options.buildPayloadImpl,
      notifyAlertImpl: options.notifyAlertImpl,
    })

    if (summary.status === 'degraded') {
      const error = buildCronFailureError(
        summary,
        'collector_errors',
        `[collect-close] cron degraded: ${summary.errorCount}/${summary.total} collection errors`
      )
      await markCollectCloseFailure(error, options)
      await notifyCollectCloseFailure(error, options)
      return res.status(200).json(summary)
    }

    const markSuccessImpl = options.markCronSuccessImpl || markCronSuccess
    await markSuccessImpl(CRON_JOB, getCronMarkerOptions(options))
    return res.status(200).json(summary)
  } catch (error) {
    const reason = error?.reason || error?.summary?.degradedReason || 'collector_failed'
    const total = Number.isInteger(error?.summary?.total) ? error.summary.total : 0
    const priceCount = Number.isInteger(error?.summary?.priceCount) ? error.summary.priceCount : 0
    const offDateCount = Array.isArray(error?.summary?.offDateRows)
      ? error.summary.offDateRows.length
      : Number.isInteger(error?.summary?.offDateCount)
        ? error.summary.offDateCount
        : 0
    const noDataSkips = Number.isInteger(error?.summary?.noDataSkips)
      ? error.summary.noDataSkips
      : 0
    logger.error?.(
      `[collect-close] handler degraded: reason=${reason} priceCount=${priceCount}/${total} offDateCount=${offDateCount} noDataSkips=${noDataSkips}`
    )
    await markCollectCloseFailure(error, options)
    await notifyCollectCloseFailure(error, options)
    return res.status(200).json({
      ...(error?.summary || {}),
      status: 'degraded',
      degradedReason: error?.reason || 'collector_failed',
      error: error?.message || 'collect close failed',
    })
  }
}

export default async function handler(req, res, options = {}) {
  return handleCollectClose(req, res, options)
}

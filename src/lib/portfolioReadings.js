// @ts-check
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../constants.js'
import {
  getEncryptedPortfolioFieldKey,
  readEncryptedPortfolioField,
  isEncryptedLocalStorageEnvelope,
} from './localStorageCrypto.js'

const ARRAY_FIELDS = new Set([
  'holdings',
  'tradeLog',
  'analysisHistory',
  'newsEvents',
  'researchHistory',
])
const SNAPSHOT_FIELDS = [...ARRAY_FIELDS, 'portfolioNotes']
const COMPLETION_FIELDS = ['targets', 'fundamentals', 'holdingDossiers']

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const automaticTargetChannels = ['rss', 'cmoney', 'gemini', 'analyst-reports']

/** @param {any} row */
export function readAutomaticTargetChannel(row) {
  const channel = row?.provenance?.ingestionChannel
  if (automaticTargetChannels.includes(channel)) return channel
  const source = typeof row?.source === 'string' ? row.source.trim().toLowerCase() : ''
  const tags = Array.isArray(row?.tags) ? row.tags : []
  return (
    automaticTargetChannels.find((id) => source === id || tags.includes(`${id}-merged`)) ??
    (tags.includes('gemini-grounding') ? 'gemini' : null) ??
    (tags.includes('cmoney-notes') ? 'cmoney' : null)
  )
}

/** @param {any} row */
export function automaticTargetDateFields(row) {
  const rawReportDate = [row.rawReportDate, row.reportDate, row.date]
    .find((value) => typeof value === 'string' && value.trim())
    ?.trim()
  return { date: null, ...(rawReportDate ? { rawReportDate } : {}) }
}

/** A row that claims manual entry or evidence of its own is never proven automatic.
 * @param {any} row */
function isAutomaticTargetRow(row) {
  const { ingestionChannel, evidenceKind = 'unknown' } = row?.provenance || {}
  return (
    ingestionChannel !== 'owner-form' &&
    ingestionChannel !== 'ocr' &&
    evidenceKind === 'unknown' &&
    Boolean(readAutomaticTargetChannel(row))
  )
}

/**
 * A dedicated automatic snapshot can identify old bare rows by its storage origin.
 * @param {any} reports
 * @param {boolean} [automaticSnapshot]
 */
export function projectStoredTargetReportDates(reports, automaticSnapshot = false) {
  if (!Array.isArray(reports)) return reports
  return reports.map((row) => {
    if (!isRecord(row) || (row.date === null && !Object.hasOwn(row, 'reportDate'))) return row
    const channel = row.provenance?.ingestionChannel
    if (channel === 'owner-form' || channel === 'ocr') return row
    if (!automaticSnapshot && !isAutomaticTargetRow(row)) return row
    const projected = { ...row, ...automaticTargetDateFields(row) }
    delete projected.reportDate
    return projected
  })
}

/**
 * Lift an old same-day conflict only when its own observations prove that an automatic day was
 * used as a report day. An unmarked observation proves neither side and keeps the quarantine.
 * The record and its raw dates stay for tracing.
 * @param {any} item
 */
function projectStoredTargetConflict(item) {
  if (!isRecord(item) || item.resolved === true || !Array.isArray(item.observations)) return item
  const standing = item.observations.filter((row) => !isAutomaticTargetRow(row))
  if (
    standing.length === item.observations.length ||
    new Set(standing.map((row) => String(row?.target).trim())).size > 1
  )
    return item
  return { ...item, resolved: true, resolvedReason: 'automatic-report-date' }
}

/** The row mark only repeats an unresolved record of the same firm.
 * @param {any} record @param {'reports' | 'targets'} field @param {any[]} targetConflicts */
function withTargetConflicts(record, field, targetConflicts) {
  const isolated = new Set(
    targetConflicts.filter((item) => item?.resolved !== true).map((item) => item?.firm)
  )
  return {
    ...record,
    targetConflicts,
    ...(Array.isArray(record[field])
      ? {
          [field]: record[field].map((row) => {
            if (row?.conflict !== true || isolated.has(String(row.firm).replace(/\s+/g, '')))
              return row
            const unmarked = { ...row }
            delete unmarked.conflict
            return unmarked
          }),
        }
      : {}),
  }
}

/** @param {any} record @param {'reports' | 'targets'} field */
function projectStoredTargetRecord(record, field) {
  if (!isRecord(record)) return record
  const projected = Array.isArray(record[field])
    ? { ...record, [field]: projectStoredTargetReportDates(record[field]) }
    : record
  return Array.isArray(record.targetConflicts)
    ? withTargetConflicts(projected, field, record.targetConflicts.map(projectStoredTargetConflict))
    : projected
}

/** Keeps a saved record whose observations claim evidence of their own and disagree. It reads the
 * claim only: keeping too much is safe here, and the binding is checked where rows are compared.
 * @param {any} item */
function holdsDisputedEvidence(item) {
  const claimed = (Array.isArray(item?.observations) ? item.observations : []).filter(
    (row) => (row?.provenance?.evidenceKind ?? 'unknown') !== 'unknown'
  )
  return new Set(claimed.map((row) => String(row.target).trim())).size > 1
}

/**
 * A stored dossier is rebuilt from the targets rows and ledger, so a record the ledger does not
 * hold was derived from rows by the build that saved it. It stays only when its own observations
 * still carry disputed evidence; the projection derives it again when the rows still conflict.
 * @param {any} dossiers @param {any} targets the targets store of the same read
 */
export function projectHydratedDossierConflicts(dossiers, targets) {
  if (!Array.isArray(dossiers) || !isRecord(targets)) return dossiers
  return dossiers.map((dossier) => {
    if (!Array.isArray(dossier?.targetConflicts)) return dossier
    const ledger = targets[dossier.code]?.targetConflicts
    const keys = new Set((Array.isArray(ledger) ? ledger : []).map((item) => item?.key))
    return withTargetConflicts(
      dossier,
      'targets',
      dossier.targetConflicts.filter((item) => keys.has(item?.key) || holdsDisputedEvidence(item))
    )
  })
}

/** @param {string} suffix @param {any} value */
export function projectStoredPortfolioTargetDates(suffix, value) {
  if (suffix === 'targets-v1' && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([code, entry]) => [
        code,
        projectStoredTargetRecord(entry, 'reports'),
      ])
    )
  }
  if (suffix === 'holding-dossiers-v1' && Array.isArray(value)) {
    return value.map((dossier) => projectStoredTargetRecord(dossier, 'targets'))
  }
  return value
}

/** Validate stored structure, without normalizing holdings or inventing price evidence.
 * @param {string} field @param {any} value */
export function validationError(field, value) {
  if (ARRAY_FIELDS.has(field) || field === 'holdingDossiers') {
    if (!Array.isArray(value)) return 'invalid-root'
    if (value.some((row) => !isRecord(row))) return 'invalid-row'
    if (
      Reflect.get(value, '__seedFallback') === true ||
      value.some((row) => row.__seedFallback === true)
    ) {
      return 'seed-fallback'
    }
    return null
  }
  if (!isRecord(value)) return 'invalid-root'
  if (
    ['riskProfile', 'preferences', 'customNotes'].some(
      (key) => key in value && typeof value[key] !== 'string'
    )
  )
    return 'invalid-field'
  if (value.__seedFallback === true) return 'seed-fallback'
  return null
}

/** Stable non-security byte fingerprint; equality hint only, never freshness.
 * Hash collisions are possible; this is not an integrity or authenticity proof.
 * @param {string} raw */
function sourceVersion(raw) {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(raw)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`
}

/** @typedef {{getItem: (key: string) => string | null}} ReadStorage */
/** @typedef {{source: 'encrypted' | 'plaintext', key: string,
 * status: 'confirmed' | 'failed', errorCode: string | null,
 * sourceVersion: string | null}} ReadAttempt */
/** @typedef {{portfolioId: string, field: string, status: 'confirmed' | 'failed',
 * value: any, source: 'encrypted' | 'plaintext' | null, sourceVersion: string | null,
 * attempts: ReadAttempt[], errorCode: string | null, fallbackReason: string | null,
 * degraded: boolean, authority: 'local' | 'unknown', freshness: 'unknown',
 * cohort: 'unknown', migrationStatus: 'not-requested'}} FieldOutcome */

/** Completed local structure read, not trading validity or verified price evidence.
 * Arrays require record rows; qty/price remain diagnostic raw data. Notes allow
 * unknown keys, validating known text keys only. Missing keys cannot certify
 * initialization or cloud-empty. No untagged seed identity is inferred.
 * Failed seed-fallback alone may carry parsed legacy value; it remains failed,
 * with no selected source or authority. A valid plaintext attempt still wins.
 * The captured encrypted bytes are passed to the existing read-only primitive so
 * the fingerprint and decrypted value refer to the same read, without a second getItem.
 * @param {{portfolioId: string, field: string, storage?: ReadStorage | null}} options
 * @returns {Promise<FieldOutcome>} */
export async function readFieldOutcome({ portfolioId, field, storage }) {
  /** @type {FieldOutcome} */
  const result = {
    portfolioId,
    field,
    status: 'failed',
    value: undefined,
    source: null,
    sourceVersion: null,
    attempts: [],
    errorCode: null,
    fallbackReason: null,
    degraded: false,
    authority: 'unknown',
    freshness: 'unknown',
    cohort: 'unknown',
    migrationStatus: 'not-requested',
  }
  if (typeof portfolioId !== 'string' || !portfolioId.trim()) {
    return { ...result, errorCode: 'invalid-portfolio-id' }
  }
  if (![...SNAPSHOT_FIELDS, ...COMPLETION_FIELDS].includes(field))
    return { ...result, errorCode: 'unsupported-field' }
  try {
    if (storage === undefined) storage = typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return { ...result, errorCode: 'storage-read-failed' }
  }
  let legacySeedValue
  const plainKey = `pf-${portfolioId}-${PORTFOLIO_ALIAS_TO_SUFFIX[field]}`
  const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)

  /** @param {'encrypted' | 'plaintext'} source @param {string} key */
  async function attempt(source, key) {
    /** @type {ReadAttempt} */
    const record = { source, key, status: 'failed', errorCode: null, sourceVersion: null }
    result.attempts.push(record)
    /** @param {string} code */
    const fail = (code) => {
      record.errorCode = code
      return undefined
    }
    if (!storage) return fail('unsupported-storage')
    let raw
    try {
      raw = storage.getItem(key)
    } catch {
      return fail('storage-read-failed')
    }
    if (raw === null) return fail('missing')
    if (typeof raw !== 'string') return fail('invalid-storage-value')
    record.sourceVersion = sourceVersion(raw)
    let value
    try {
      value = JSON.parse(raw)
    } catch {
      return fail('invalid-json')
    }
    if (source === 'encrypted') {
      if (!isEncryptedLocalStorageEnvelope(value)) return fail('invalid-envelope')
      if (!globalThis.crypto?.subtle || !globalThis.crypto?.getRandomValues) {
        return fail('unsupported-crypto')
      }
      const encrypted = await readEncryptedPortfolioField({
        storage: { getItem: () => raw },
        plainKey,
        encryptedKey,
        userIdentity: portfolioId,
      })
      if (encrypted.status !== 'decrypted') return fail('decrypt-failed')
      value = encrypted.value
    }
    const error = validationError(field, value)
    if (error) {
      if (error === 'seed-fallback' && legacySeedValue === undefined) legacySeedValue = value
      return fail(error)
    }
    record.status = 'confirmed'
    return value
  }

  const encryptedValue = await attempt('encrypted', encryptedKey)
  let selected = result.attempts[0]
  let value = encryptedValue
  if (selected.status !== 'confirmed') {
    value = await attempt('plaintext', plainKey)
    selected = result.attempts[1]
  }
  if (selected.status !== 'confirmed') {
    result.errorCode =
      selected.errorCode === 'missing' ? result.attempts[0].errorCode : selected.errorCode
    return legacySeedValue === undefined
      ? result
      : { ...result, errorCode: 'seed-fallback', value: legacySeedValue }
  }
  const encryptedFailure = result.attempts[0].errorCode
  const degraded = selected.source === 'plaintext' && encryptedFailure !== 'missing'
  return {
    ...result,
    status: 'confirmed',
    value: projectStoredPortfolioTargetDates(PORTFOLIO_ALIAS_TO_SUFFIX[field], value),
    source: selected.source,
    sourceVersion: selected.sourceVersion,
    degraded,
    fallbackReason: degraded ? encryptedFailure : null,
    authority: degraded ? 'unknown' : 'local',
  }
}

/** Independent fields, with no common transaction/version proof.
 * @param {string} portfolioId @param {{storage?: ReadStorage | null}} [dependencies] */
export async function loadPortfolioSnapshotReadings(portfolioId, dependencies = {}) {
  /** @type {Record<string, FieldOutcome>} */
  const fields = {}
  for (const field of SNAPSHOT_FIELDS) {
    fields[field] = await readFieldOutcome({ ...dependencies, portfolioId, field })
  }
  const sources = new Set(
    Object.values(fields)
      .map((reading) => reading.source)
      .filter(Boolean)
  )
  return { portfolioId, fields, cohort: sources.size > 1 ? 'mixed' : 'unknown' }
}

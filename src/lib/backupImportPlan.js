// @ts-check
import {
  ACTIVE_PORTFOLIO_KEY,
  PORTFOLIO_STORAGE_FIELDS,
  PORTFOLIOS_KEY,
  SCHEMA_VERSION_KEY,
  VIEW_MODE_KEY,
} from '../constants.js'
import {
  ENCRYPTED_KEY_SUFFIX,
  isReadableDailyReportStorageValue,
  readEncryptedPortfolioField,
} from './localStorageCrypto.js'
import { validationError } from './portfolioReadings.js'

/** @typedef {{ getItem: (key: string) => string | null, setItem: (key: string, value: string) => void, removeItem: (key: string) => void }} BackupStorage */
/** @typedef {{ pid: string, alias: string, plainKey: string, cipherKey: string, isCipher: boolean }} EncryptedFieldKey */

const ENCRYPTED_FIELDS = PORTFOLIO_STORAGE_FIELDS.filter((field) => field.encrypted === true)
// Globals go last so a partial import cannot point the registry at unwritten data first.
const GLOBAL_WRITE_ORDER = [SCHEMA_VERSION_KEY, PORTFOLIOS_KEY, VIEW_MODE_KEY, ACTIVE_PORTFOLIO_KEY]
/** @type {Record<string, (value: any) => boolean>} */
const READABLE_BY_ALIAS = {
  dailyReport: isReadableDailyReportStorageValue,
  analysisHistory: (value) => validationError('analysisHistory', value) === null,
  portfolioNotes: (value) => validationError('portfolioNotes', value) === null,
}

/** @param {string} key @returns {EncryptedFieldKey | null} */
export function describeEncryptedFieldKey(key) {
  if (typeof key !== 'string' || !key.startsWith('pf-')) return null
  const isCipher = key.endsWith(ENCRYPTED_KEY_SUFFIX)
  const plainKey = isCipher ? key.slice(0, -ENCRYPTED_KEY_SUFFIX.length) : key
  const field = ENCRYPTED_FIELDS.find((item) => plainKey.endsWith(`-${item.suffix}`))
  if (!field) return null
  const pid = plainKey.slice(3, -(field.suffix.length + 1))
  if (!pid) return null
  return {
    pid,
    alias: field.alias,
    plainKey,
    cipherKey: `${plainKey}${ENCRYPTED_KEY_SUFFIX}`,
    isCipher,
  }
}

/** The other candidate a checked write may remove once the new value reads back. */
function pairKeyOf(key) {
  const info = describeEncryptedFieldKey(key)
  if (!info) return null
  return info.isCipher ? info.plainKey : info.cipherKey
}

/** Fixed write order with pre-serialized bytes; the bytes are what the review compared.
 * @param {Record<string, any>} plan @returns {Array<[string, string]>} */
export function orderBackupImportEntries(plan) {
  const keys = Object.keys(plan)
  const portfolioKeys = keys.filter((key) => !GLOBAL_WRITE_ORDER.includes(key)).sort()
  const globalKeys = GLOBAL_WRITE_ORDER.filter((key) => keys.includes(key))
  return [...portfolioKeys, ...globalKeys].map((key) => [key, JSON.stringify(plan[key])])
}

/** Every key the commit may touch: written keys, their paired candidate and the globals. */
export function captureBackupImportRaw(storage, entries) {
  const keys = new Set(GLOBAL_WRITE_ORDER)
  for (const [key] of entries) {
    keys.add(key)
    const pair = pairKeyOf(key)
    if (pair) keys.add(pair)
  }
  /** @type {Record<string, string | null>} */
  const captured = {}
  for (const key of keys) captured[key] = storage.getItem(key)
  return captured
}

export function findBackupImportDrift(storage, captured) {
  return Object.keys(captured).find((key) => storage.getItem(key) !== captured[key]) || null
}

/** Presence only: plain-only incoming over any device cipher bytes (empty string included).
 * Decryptability and emptiness never decide whether the review must disclose it. */
export function findSidecarOverwriteCandidates(entries, captured) {
  const planned = new Set(entries.map(([key]) => key))
  return entries
    .map(([key]) => describeEncryptedFieldKey(key))
    .filter(
      (info) =>
        info &&
        !info.isCipher &&
        !planned.has(info.cipherKey) &&
        typeof captured[info.cipherKey] === 'string'
    )
}

const JSON_COMPARE_DEPTH_LIMIT = 200

function isPlainJsonObject(value) {
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Complete JSON data equality: types, null, every own key and value, array order and
 * length. No normalization, defaults, trimming or dedupe. Anything outside JSON data
 * (undefined, functions, symbols, non-finite numbers, class instances) is unequal. */
export function strictJsonEqual(left, right, depth = 0) {
  if (depth > JSON_COMPARE_DEPTH_LIMIT) throw new Error('json-compare-depth')
  if (left === null || right === null) return left === null && right === null
  const type = typeof left
  if (type !== typeof right) return false
  if (type === 'string' || type === 'boolean') return left === right
  if (type === 'number') return Number.isFinite(left) && Object.is(left, right)
  if (type !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return false
    if (Reflect.ownKeys(left).length !== left.length + 1) return false
    if (Reflect.ownKeys(right).length !== right.length + 1) return false
    if (left.length !== right.length) return false
    return left.every((item, index) => strictJsonEqual(item, right[index], depth + 1))
  }
  if (!isPlainJsonObject(left) || !isPlainJsonObject(right)) return false
  const leftKeys = Reflect.ownKeys(left)
  const rightKeys = Reflect.ownKeys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => {
    if (typeof key !== 'string') return false
    const leftProp = Object.getOwnPropertyDescriptor(left, key)
    const rightProp = Object.getOwnPropertyDescriptor(right, key)
    if (!leftProp?.enumerable || !rightProp?.enumerable) return false
    if (!('value' in leftProp) || !('value' in rightProp)) return false
    return strictJsonEqual(leftProp.value, rightProp.value, depth + 1)
  })
}

/** Proven equal only when the captured sidecar bytes decrypt directly (never the
 * plaintext fallback) and the result is the exact value the import will write. */
async function isProvenEquivalent(candidate, bytesByKey, captured) {
  try {
    const raw = captured[candidate.cipherKey]
    const bytes = bytesByKey.get(candidate.plainKey)
    if (typeof raw !== 'string' || !raw || typeof bytes !== 'string') return false
    const read = await readEncryptedPortfolioField({
      storage: { getItem: (key) => (key === candidate.cipherKey ? raw : null) },
      plainKey: candidate.plainKey,
      encryptedKey: candidate.cipherKey,
      userIdentity: candidate.pid,
      isReadable: READABLE_BY_ALIAS[candidate.alias],
    })
    return read.status === 'decrypted' && strictJsonEqual(read.value, JSON.parse(bytes))
  } catch {
    return false
  }
}

/** Only subtracts candidates proven equal; unknown, failed or different stays a conflict. */
export async function excludeProvenEquivalentCandidates(candidates, { entries, captured }) {
  const bytesByKey = new Map(entries)
  const remaining = []
  for (const candidate of candidates) {
    if (!(await isProvenEquivalent(candidate, bytesByKey, captured))) remaining.push(candidate)
  }
  return remaining
}

/** Checked write-before-remove. Each pair is set, read back, its other candidate re-checked
 * against the captured bytes, then removed, with no await in between. Stops at the first
 * failure and keeps the other candidate. localStorage gives no multi-key atomicity.
 * @param {BackupStorage} storage */
export function commitBackupImportPlan(storage, { entries, captured }) {
  let written = 0
  for (const [key, bytes] of entries) {
    const pair = pairKeyOf(key)
    try {
      storage.setItem(key, bytes)
      if (storage.getItem(key) !== bytes)
        return { status: 'failed', key, step: 'readback', written }
      written += 1
      if (!pair) continue
      const current = storage.getItem(pair)
      if (current !== captured[pair])
        return { status: 'failed', key: pair, step: 'pair-drift', written }
      if (current === null) continue
      storage.removeItem(pair)
      if (storage.getItem(pair) !== null)
        return { status: 'failed', key: pair, step: 'remove', written }
    } catch {
      return { status: 'failed', key, step: 'throw', written }
    }
  }
  return { status: 'committed', written }
}

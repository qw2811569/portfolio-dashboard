// @ts-check
import { toNullableNumber } from './numericUtils.js'

/**
 * Pure, deterministic merge module for owner (`me`) portfolio lists.
 * Shared verbatim by both browser and host API. No DOM or Node dependencies.
 *
 * Canonical shape:
 *   { schemaVersion: 1, watchlist: [], watchlistDeleted: {}, tradeLog: [], theses: [] }
 */

export const PORTFOLIO_LISTS_SCHEMA_VERSION = 1

export const EMPTY_PORTFOLIO_LISTS = Object.freeze({
  schemaVersion: PORTFOLIO_LISTS_SCHEMA_VERSION,
  watchlist: Object.freeze([]),
  watchlistDeleted: Object.freeze({}),
  tradeLog: Object.freeze([]),
  theses: Object.freeze([]),
})

/**
 * Synchronous, pure 53-bit hash (cyrb53) returning a 14-char lowercase hex string.
 * Usable identically in browser and Node without WebCrypto / node:crypto.
 * @param {string} str
 * @param {number} [seed]
 * @returns {string}
 */
export function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed
  let h2 = 0x41c6ce57 ^ seed
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}

/**
 * Fingerprints of the 3 legacy sample watchlist rows from `git show 8fb37049:src/seedData.js:640`.
 * Only hashes are stored here so no legacy sample notes/costs/stop-losses sit in the public repo.
 * Rows with no `createdAt`, no `updatedAt`, no `type`, and matching one of these hashes verbatim
 * are ignored on read without writing a deletion tombstone.
 */
export const LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS = Object.freeze(
  new Set(['1ff6113756ddcf', '0e291cffa099ca', '02f5a3a83583b1'])
)

/** @param {unknown} value @returns {number} */
export const timeOf = (value) => {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : 0
}

/** @param {unknown} value @returns {string} */
const text = (value) => String(value ?? '')

/** @param {string} a @param {string} b @returns {number} */
const ascending = (a, b) => (a > b ? 1 : a < b ? -1 : 0)

/** @param {unknown} value @returns {value is Record<string, any>} */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Recursive key-sorted JSON serialization so property insertion order never changes identity.
 * @param {unknown} value
 * @returns {string}
 */
export const canonical = (value) =>
  JSON.stringify(value, (_key, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  )

/**
 * Compute the canonical cyrb53 fingerprint for a legacy sample watchlist row.
 * @param {any} row
 * @returns {string}
 */
export function legacySampleWatchlistFingerprint(row) {
  const cur = row?.currentPrice !== undefined ? row.currentPrice : row?.price
  const ent = row?.entryPrice !== undefined ? row.entryPrice : row?.target
  const parts = [
    text(row?.code).trim(),
    text(row?.name),
    cur == null ? '' : String(cur),
    ent == null ? '' : String(ent),
    row?.asOf == null ? '' : String(row.asOf),
    text(row?.status),
    text(row?.catalyst),
    text(row?.scKey),
    text(row?.note),
  ]
  return cyrb53(parts.join('\u001f'))
}

/**
 * Returns true ONLY if `row` has no `createdAt`, no `updatedAt`, no `type`,
 * and its canonical field fingerprint is in `fingerprints`.
 * @param {any} row
 * @param {ReadonlySet<string>} [fingerprints]
 * @returns {boolean}
 */
export function isLegacySampleWatchlistRow(
  row,
  fingerprints = LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS
) {
  if (!isPlainObject(row)) return false
  if (row.createdAt != null && String(row.createdAt).trim() !== '') return false
  if (row.updatedAt != null && String(row.updatedAt).trim() !== '') return false
  if (row.type != null && String(row.type).trim() !== '') return false

  return fingerprints.has(legacySampleWatchlistFingerprint(row))
}

/**
 * Filters out untouched legacy 3-sample watchlist rows without writing tombstones.
 * @param {unknown} rows
 * @param {ReadonlySet<string>} [fingerprints]
 * @returns {any[]}
 */
export function stripLegacySampleWatchlist(
  rows,
  fingerprints = LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS
) {
  if (!Array.isArray(rows)) return []
  return rows.filter((row) => !isLegacySampleWatchlistRow(row, fingerprints))
}

/** @param {any} row @returns {string} */
export const watchKey = (row) => text(row?.code).trim()

/**
 * Identity key for a thesis row.
 * - Prefers `id`
 * - Falls back to `stockId|createdAt` when `createdAt` is present
 * - Falls back to `stockId||reason/statement` when both `id` and `createdAt` are absent
 *   so two id-less, createdAt-less theses for the same stock both survive (B9).
 * @param {any} row
 * @returns {string}
 */
export const thesisKey = (row) => {
  if (row?.id) return `${text(row.id)}|${text(row?.stockId)}`
  if (row?.createdAt) return `${text(row?.stockId)}|${text(row.createdAt)}`
  return `${text(row?.stockId)}||${text(row?.reason || row?.statement)}`
}

/** @param {any} row @returns {string} */
export const tradeKey = (row) =>
  [row?.id, row?.date, row?.time, row?.action, row?.code, row?.qty, row?.price].map(text).join('|')

/** @param {any} row @returns {boolean} */
export const isUndoneTradeRow = (row) =>
  Boolean(
    row &&
    typeof row === 'object' &&
    typeof row.undoneAt === 'string' &&
    row.undoneAt.trim().length > 0
  )

/**
 * Version ordering for two rows sharing the same identity key:
 * newer updatedAt -> longer canonical JSON -> lexicographically larger canonical JSON.
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const [x, y] = [canonical(a), canonical(b)]
  return timeOf(a?.updatedAt) - timeOf(b?.updatedAt) || x.length - y.length || ascending(x, y)
}

/**
 * Version ordering for tradeLog rows sharing the same `tradeKey#nth` slot:
 * an undone row (`undoneAt`) ALWAYS wins over a non-undone row regardless of device clock skew,
 * then falls back to `compareVersions` so the merge remains commutative, associative, and idempotent.
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function compareTradeVersions(a, b) {
  const undoneDiff = (isUndoneTradeRow(a) ? 1 : 0) - (isUndoneTradeRow(b) ? 1 : 0)
  if (undoneDiff !== 0) return undoneDiff
  return compareVersions(a, b)
}

/**
 * Parse a trade date string into `[year, month, day]` for descending sort (B7).
 * Full dates (`YYYY/MM/DD`, `YYYY-MM-DD`) get `[year, month, day]`.
 * Yearless dates (`M/D`, `M-D`) get `[0, month, day]` so `3/15 > 3/14 > 3/13 > 3/12`.
 * Invalid/missing dates get `[-1, 0, 0]`.
 * @param {unknown} dateStr
 * @returns {[number, number, number]}
 */
export function parseTradeDateTuple(dateStr) {
  const raw = text(dateStr).trim()
  if (!raw) return [-1, 0, 0]
  const full = raw.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/)
  if (full) {
    return [
      toNullableNumber(full[1]) ?? -1,
      toNullableNumber(full[2]) ?? 0,
      toNullableNumber(full[3]) ?? 0,
    ]
  }
  const short = raw.match(/^(\d{1,2})[/-](\d{1,2})$/)
  if (short) {
    return [0, toNullableNumber(short[1]) ?? 0, toNullableNumber(short[2]) ?? 0]
  }
  return [-1, 0, 0]
}

/**
 * Parse a trade time string (`H:MM`, `HH:MM`, `HH:MM:SS`) into total seconds for descending sort.
 * Returns `-1` when absent or unreadable.
 * @param {unknown} timeStr
 * @returns {number}
 */
export function parseTradeTimeSeconds(timeStr) {
  const raw = text(timeStr).trim()
  if (!raw) return -1
  const match = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  if (!match) return -1
  const h = toNullableNumber(match[1])
  const m = toNullableNumber(match[2])
  const s = match[3] ? toNullableNumber(match[3]) : 0
  if (h == null || m == null || s == null) return -1
  if (h < 0 || h > 23 || m < 0 || m > 59 || s < 0 || s > 59) return -1
  return h * 3600 + m * 60 + s
}

/**
 * Deterministic descending tradeLog comparator (B7):
 * loggedAt desc -> date tuple desc -> time seconds desc -> canonical JSON asc.
 * Never uses trade `id` to sort (batch row 11+ adds a digit).
 * @param {any} x
 * @param {any} y
 * @returns {number}
 */
export function compareTradeLogDesc(x, y) {
  const loggedDiff =
    timeOf(y?.loggedAt) - timeOf(x?.loggedAt) || ascending(text(y?.loggedAt), text(x?.loggedAt))
  if (loggedDiff !== 0) return loggedDiff

  const [xy, xm, xd] = parseTradeDateTuple(x?.date)
  const [yy, ym, yd] = parseTradeDateTuple(y?.date)
  const dateDiff = yy - xy || ym - xm || yd - xd
  if (dateDiff !== 0) return dateDiff

  const timeDiff = parseTradeTimeSeconds(y?.time) - parseTradeTimeSeconds(x?.time)
  if (timeDiff !== 0) return timeDiff

  return ascending(canonical(x), canonical(y))
}

/**
 * Merge two row arrays deterministically.
 * When `repeat=true`, identical duplicate entries within ONE side are preserved via slot index.
 * @param {unknown} a
 * @param {unknown} b
 * @param {(row: any) => string} keyOf
 * @param {boolean} [repeat]
 * @param {(x: any, y: any) => number} [versionComparator]
 * @returns {any[]}
 */
function mergeRows(a, b, keyOf, repeat = false, versionComparator = compareVersions) {
  const kept = new Map()
  for (const side of [a, b]) {
    const seen = new Map()
    const rows = (Array.isArray(side) ? side : []).filter((row) => isPlainObject(row))
    for (const row of [...rows].sort((x, y) => versionComparator(y, x))) {
      const key = keyOf(row)
      const nth = repeat ? (seen.get(key) ?? 0) : 0
      seen.set(key, nth + 1)
      const slot = `${key}#${nth}`
      const current = kept.get(slot)
      if (!current || versionComparator(row, current) > 0) {
        kept.set(slot, row)
      }
    }
  }
  return [...kept.values()]
}

/**
 * Pure commutative, associative, idempotent merge for owner portfolio lists.
 * @param {any} a
 * @param {any} b
 * @param {{ sampleFingerprints?: ReadonlySet<string> }} [options]
 * @returns {{
 *   schemaVersion: 1,
 *   watchlist: any[],
 *   watchlistDeleted: Record<string, string>,
 *   tradeLog: any[],
 *   theses: any[],
 * }}
 */
export function mergeLists(
  a,
  b,
  { sampleFingerprints = LEGACY_SAMPLE_WATCHLIST_FINGERPRINTS } = {}
) {
  /** @type {Record<string, string>} */
  const deleted = {}
  for (const side of [a, b]) {
    const rawDeleted = isPlainObject(side?.watchlistDeleted) ? side.watchlistDeleted : {}
    for (const [code, at] of Object.entries(rawDeleted)) {
      if (typeof at !== 'string' || !code.trim()) continue
      const trimmedCode = code.trim()
      if (timeOf(at) > timeOf(deleted[trimmedCode])) {
        deleted[trimmedCode] = at
      }
    }
  }

  const aWatch = stripLegacySampleWatchlist(a?.watchlist, sampleFingerprints)
  const bWatch = stripLegacySampleWatchlist(b?.watchlist, sampleFingerprints)

  return {
    schemaVersion: PORTFOLIO_LISTS_SCHEMA_VERSION,
    watchlist: mergeRows(aWatch, bWatch, watchKey)
      .filter((row) => !(timeOf(deleted[watchKey(row)]) > timeOf(row?.updatedAt)))
      .sort(
        (x, y) =>
          ascending(text(x?.createdAt), text(y?.createdAt)) || ascending(watchKey(x), watchKey(y))
      ),
    watchlistDeleted: Object.fromEntries(
      Object.entries(deleted).sort(([x], [y]) => ascending(x, y))
    ),
    tradeLog: mergeRows(a?.tradeLog, b?.tradeLog, tradeKey, true, compareTradeVersions).sort(
      compareTradeLogDesc
    ),
    theses: mergeRows(a?.theses, b?.theses, thesisKey).sort((x, y) => compareVersions(y, x)),
  }
}

/**
 * Monotonic timestamp generator: picks max of `now` and every seen timestamp + 1 ms.
 * Prevents clock-skewed devices from losing edits against newer timestamps or tombstones.
 * @param {number} now
 * @param {...unknown} seen
 * @returns {string}
 */
export const nextStamp = (now, ...seen) =>
  new Date(Math.max(now, ...seen.map((value) => timeOf(value) + 1))).toISOString()

/**
 * Strict shape check for portfolio lists payloads on both host and client boundaries.
 * Rejects null, arrays, empty objects, wrong schemaVersion, non-array lists, or non-string tombstones.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidPortfolioListsShape(value) {
  if (!isPlainObject(value)) return false
  if (value.schemaVersion !== PORTFOLIO_LISTS_SCHEMA_VERSION) return false
  if (!Array.isArray(value.watchlist)) return false
  if (!Array.isArray(value.tradeLog)) return false
  if (!Array.isArray(value.theses)) return false
  if (!isPlainObject(value.watchlistDeleted)) return false
  for (const [key, at] of Object.entries(value.watchlistDeleted)) {
    if (typeof key !== 'string' || !key.trim()) return false
    if (typeof at !== 'string') return false
  }
  return true
}

/**
 * Returns true if the lists payload contains zero items and zero tombstones.
 * @param {any} lists
 * @returns {boolean}
 */
export function isEmptyPortfolioLists(lists) {
  if (!isPlainObject(lists)) return true
  const watchCount = stripLegacySampleWatchlist(lists.watchlist).length
  const tradeCount = Array.isArray(lists.tradeLog) ? lists.tradeLog.length : 0
  const thesesCount = Array.isArray(lists.theses) ? lists.theses.length : 0
  const deletedCount = isPlainObject(lists.watchlistDeleted)
    ? Object.keys(lists.watchlistDeleted).length
    : 0
  return watchCount === 0 && tradeCount === 0 && thesesCount === 0 && deletedCount === 0
}

/**
 * Canonical JSON string representing the merged normalized form of `lists`.
 * @param {any} lists
 * @returns {string}
 */
export function canonicalListsJson(lists) {
  return canonical(mergeLists(lists, EMPTY_PORTFOLIO_LISTS))
}

/**
 * Single authoritative picker when multiple theses exist for the same stock:
 * chooses the newest active thesis according to `compareVersions`.
 * @param {unknown} theses
 * @param {unknown} stockId
 * @returns {any | null}
 */
export function pickActiveThesisForStock(theses, stockId) {
  const normalizedCode = text(stockId).trim()
  if (!normalizedCode || !Array.isArray(theses)) return null
  let best = null
  for (const thesis of theses) {
    if (!isPlainObject(thesis)) continue
    if (text(thesis.stockId).trim() !== normalizedCode) continue
    const status = text(thesis.status).trim() || 'active'
    if (status !== 'active') continue
    if (!best || compareVersions(thesis, best) > 0) {
      best = thesis
    }
  }
  return best
}

/**
 * Build slot-keyed fingerprint map for a row array.
 * @param {unknown} rows
 * @param {(row: any) => string} keyOf
 * @param {boolean} [repeat]
 * @returns {Record<string, string>}
 */
function buildRowFingerprints(rows, keyOf, repeat = false) {
  /** @type {Record<string, string>} */
  const out = {}
  const seen = new Map()
  const list = (Array.isArray(rows) ? rows : []).filter((row) => isPlainObject(row))
  const versionComparator = keyOf === tradeKey ? compareTradeVersions : compareVersions
  for (const row of [...list].sort((x, y) => versionComparator(y, x))) {
    const key = keyOf(row)
    const nth = repeat ? (seen.get(key) ?? 0) : 0
    seen.set(key, nth + 1)
    out[`${key}#${nth}`] = cyrb53(canonical(row))
  }
  return out
}

/**
 * Build compact fingerprint snapshot representing what the host confirmed having.
 * Stored in `pf-me-lists-host-v1` (fingerprints only, not full duplicated payloads).
 * @param {any} lists
 * @returns {{
 *   schemaVersion: 1,
 *   watchlist: Record<string, string>,
 *   watchlistDeleted: Record<string, string>,
 *   tradeLog: Record<string, string>,
 *   theses: Record<string, string>,
 * }}
 */
export function buildListsHostFingerprints(lists) {
  const normalized = mergeLists(lists, EMPTY_PORTFOLIO_LISTS)
  return {
    schemaVersion: PORTFOLIO_LISTS_SCHEMA_VERSION,
    watchlist: buildRowFingerprints(normalized.watchlist, watchKey, false),
    watchlistDeleted: { ...normalized.watchlistDeleted },
    tradeLog: buildRowFingerprints(normalized.tradeLog, tradeKey, true),
    theses: buildRowFingerprints(normalized.theses, thesisKey, false),
  }
}

/**
 * Count how many local entries are absent from or differ from the last confirmed host fingerprints,
 * plus any local watchlist deletions newer than what the host has.
 * Strips legacy 3 sample watchlist rows BEFORE counting so untouched seed rows never report N=3 (B-T12).
 * @param {any} localLists
 * @param {any} hostFingerprints
 * @param {{ sampleFingerprints?: ReadonlySet<string> }} [options]
 * @returns {number}
 */
export function countPendingListChanges(localLists, hostFingerprints, options = {}) {
  const local = mergeLists(localLists, EMPTY_PORTFOLIO_LISTS, options)
  const host = isPlainObject(hostFingerprints) ? hostFingerprints : null

  const localWatch = buildRowFingerprints(local.watchlist, watchKey, false)
  const localTrades = buildRowFingerprints(local.tradeLog, tradeKey, true)
  const localTheses = buildRowFingerprints(local.theses, thesisKey, false)

  let count = 0

  for (const [slot, fp] of Object.entries(localWatch)) {
    if (!host?.watchlist || host.watchlist[slot] !== fp) count += 1
  }
  for (const [slot, fp] of Object.entries(localTrades)) {
    if (!host?.tradeLog || host.tradeLog[slot] !== fp) count += 1
  }
  for (const [slot, fp] of Object.entries(localTheses)) {
    if (!host?.theses || host.theses[slot] !== fp) count += 1
  }
  for (const [code, at] of Object.entries(local.watchlistDeleted)) {
    const hostAt = host?.watchlistDeleted?.[code]
    if (!hostAt || timeOf(at) > timeOf(hostAt)) count += 1
  }

  return count
}

/**
 * Prepare a restore payload from a host backup so restored rows win over newer tombstones
 * and newer bad edits under LWW merge rules (B4 / B-T5).
 * Never clears browser data or replaces host files directly.
 *
 * @param {any} backupLists — historical snapshot containing rows to restore
 * @param {any} currentLists — current merged host lists
 * @param {number} [now] — epoch ms
 * @returns {{
 *   schemaVersion: 1,
 *   watchlist: any[],
 *   watchlistDeleted: Record<string, string>,
 *   tradeLog: any[],
 *   theses: any[],
 * }}
 */
export function prepareRestoreListsPayload(backupLists, currentLists, now = Date.now()) {
  const backup = mergeLists(backupLists, EMPTY_PORTFOLIO_LISTS)
  const current = mergeLists(currentLists, EMPTY_PORTFOLIO_LISTS)

  const currentWatchByCode = new Map(current.watchlist.map((row) => [watchKey(row), row]))
  const currentThesesByKey = new Map(current.theses.map((row) => [thesisKey(row), row]))

  const watchlist = backup.watchlist.map((row) => {
    const code = watchKey(row)
    const cur = currentWatchByCode.get(code)
    return {
      ...row,
      updatedAt: nextStamp(now, cur?.updatedAt, current.watchlistDeleted[code], row?.updatedAt),
    }
  })

  const theses = backup.theses.map((row) => {
    const key = thesisKey(row)
    const cur = currentThesesByKey.get(key)
    return {
      ...row,
      updatedAt: nextStamp(now, cur?.updatedAt, row?.updatedAt),
    }
  })

  return {
    schemaVersion: PORTFOLIO_LISTS_SCHEMA_VERSION,
    watchlist,
    watchlistDeleted: {},
    tradeLog: backup.tradeLog,
    theses,
  }
}

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'

import { resolvePolicyPortfolioId } from './portfolio-policy.js'
import { parseFormattedNumber } from '../../src/lib/numericUtils.js'

// null-prototype for the same reason as PORTFOLIO_ID_ALIASES: an inherited key must not resolve.
const AUDIT_USER_ALIASES = Object.freeze(
  Object.assign(Object.create(null), {
    me: 'xiaokui',
    9990: 'demoinsider-chairwoman',
    demoinsider: 'demoinsider-chairwoman',
  })
)

/**
 * Thrown when a trade-audit read is not scoped to a single portfolio. Distinct from the generic
 * validation errors so the handler can answer 400 without collapsing it into the catch-all that also
 * covers authorisation failures.
 */
export class TradeAuditScopeError extends Error {
  constructor(message) {
    super(message)
    this.name = 'TradeAuditScopeError'
  }
}

function resolveWorkspaceRoot() {
  const explicit = String(process.env.WORKSPACE_ROOT || '').trim()
  if (explicit) return explicit

  const candidates = [explicit, process.cwd(), path.resolve(process.cwd(), '..')].filter(Boolean)

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
  }

  return explicit || process.cwd()
}

function normalizeIsoString(value, fallback = new Date()) {
  const parsed = value ? new Date(value) : fallback
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString()
  return parsed.toISOString()
}

function formatMonthStamp(value = new Date()) {
  return normalizeIsoString(value).slice(0, 7)
}

const TRADE_AUDIT_FILE_REGEX = /^trade-audit-\d{4}-\d{2}\.jsonl$/u

function resolveTradeAuditLogDir() {
  const explicit = String(process.env.TRADE_AUDIT_LOG_DIR || '').trim()
  if (explicit && !path.isAbsolute(explicit)) {
    throw new Error('TRADE_AUDIT_LOG_DIR must be an absolute path')
  }
  return explicit || path.join(resolveWorkspaceRoot(), 'logs')
}

export function getTradeAuditLogPath(now = new Date()) {
  return path.join(resolveTradeAuditLogDir(), `trade-audit-${formatMonthStamp(now)}.jsonl`)
}

function normalizeTradeAuditReadLimit(value, fallback = 60) {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, 240)
}

/**
 * Compare portfolio ids in policy space, not as raw strings.
 *
 * 示範乙 is addressed as both `demoinsider` and `9990` (the insider-compressed id — see
 * api/_lib/morning-note.js:28-33 and :118). Entries land under whichever id the client happened to send, so
 * a raw string compare split one portfolio's compliance trail into two buckets and each read returned half
 * of it. Resolving both sides re-joins them, and it reads historical entries written under either label.
 *
 * This is a completeness fix, not an isolation one: both ids resolve to the same policy and therefore the
 * same owner, so widening the filter cannot surface another principal's entries.
 */
function normalizeTradeAuditPortfolioFilter(value = '') {
  return resolvePolicyPortfolioId(value)
}

function parseTradeAuditJsonLine(line = '') {
  const raw = String(line || '').trim()
  if (!raw) return null

  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function normalizeStableJsonValue(value) {
  if (value === null) return null

  if (Array.isArray(value)) {
    return value.map((item) => {
      const normalized = normalizeStableJsonValue(item)
      return normalized === undefined ? null : normalized
    })
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }

  if (typeof value === 'string' || typeof value === 'boolean') {
    return value
  }

  if (value && typeof value === 'object') {
    if (typeof value.toJSON === 'function') {
      return normalizeStableJsonValue(value.toJSON())
    }

    // null-prototype accumulator: assigning a `__proto__` key on a plain object literal mutates the
    // prototype instead of adding a property, so two snapshots differing only in `__proto__` serialised
    // identically and collided on one dedup key.
    return Object.keys(value)
      .sort()
      .reduce((acc, key) => {
        const normalized = normalizeStableJsonValue(value[key])
        if (normalized !== undefined) acc[key] = normalized
        return acc
      }, Object.create(null))
  }

  return undefined
}

function stableStringify(value) {
  return JSON.stringify(normalizeStableJsonValue(value))
}

export function computeAuditDedupKey(entry) {
  const keyParts = [
    // Policy space, for the same reason the read filter uses it: the identical confirm submitted as `9990`
    // and as `demoinsider` is one event, and hashing the raw label recorded it twice.
    //
    // This only stops NEW duplicates. Dedup keys are recomputed on read (entryExistsInLog hashes each
    // stored line), never persisted, so a pair already written under both labels stays two lines on disk
    // and the reader still returns both. Collapsing them does NOT require rewriting the log — a
    // read-time projection would fold the pair without touching the append-only file — but that is a
    // separate change with its own contract, not a side effect of this one.
    normalizeTradeAuditPortfolioFilter(entry?.portfolioId),
    String(entry?.action || ''),
    String(entry?.disclaimerAckedAt || ''),
    stableStringify(entry?.before ?? null),
    stableStringify(entry?.after ?? null),
  ]

  return crypto.createHash('sha256').update(JSON.stringify(keyParts)).digest('hex')
}

async function entryExistsInLog(filePath, dedupKey) {
  let content = ''

  try {
    content = await fsPromises.readFile(filePath, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }

  for (const line of content.split(/\r?\n/u)) {
    const parsed = parseTradeAuditJsonLine(line)
    if (!parsed) continue
    if (computeAuditDedupKey(parsed) === dedupKey) return parsed
  }

  return null
}

export async function listTradeAuditLogPaths({ root } = {}) {
  const logsDir = root === undefined ? resolveTradeAuditLogDir() : path.join(root, 'logs')

  try {
    const fileNames = await fsPromises.readdir(logsDir)
    return fileNames
      .filter((fileName) => TRADE_AUDIT_FILE_REGEX.test(fileName))
      .sort((left, right) => right.localeCompare(left))
      .map((fileName) => path.join(logsDir, fileName))
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

export async function readTradeAuditEntries({
  portfolioId = '',
  limit = 60,
  filePaths = null,
} = {}) {
  const normalizedPortfolioId = normalizeTradeAuditPortfolioFilter(portfolioId)
  // SECURITY (B1 #123): an empty portfolioId used to skip the per-entry filter below, so a read with no
  // portfolioId returned every persona's audit detail — position snapshots included. Fail closed: the
  // caller must name the portfolio it is entitled to, and the handler authorises that id before we run.
  if (!normalizedPortfolioId) {
    throw new TradeAuditScopeError('portfolioId is required')
  }
  const normalizedLimit = normalizeTradeAuditReadLimit(limit)
  const targetFilePaths =
    Array.isArray(filePaths) && filePaths.length > 0 ? filePaths : await listTradeAuditLogPaths()
  const entries = []

  for (const filePath of targetFilePaths) {
    let content = ''

    try {
      content = await fsPromises.readFile(filePath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }

    const lines = content.split(/\r?\n/u)

    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const parsed = parseTradeAuditJsonLine(lines[index])
      if (!parsed) continue
      // Unconditional: normalizedPortfolioId is guaranteed non-empty above. Keeping a truthiness guard
      // here is what made the filter disappear for an empty id in the first place.
      if (normalizeTradeAuditPortfolioFilter(parsed?.portfolioId) !== normalizedPortfolioId) {
        continue
      }

      entries.push({
        ...parsed,
        sourceFile: path.basename(filePath),
      })

      if (entries.length >= normalizedLimit) {
        return entries
      }
    }
  }

  return entries
}

function normalizeAuditSellAction(value = '') {
  const raw = String(value || '')
    .trim()
    .toUpperCase()
  return raw === 'SELL' || raw === '賣出' || raw === '賣' ? 'SELL' : ''
}

function normalizeAuditShortDate(value = '') {
  const raw = String(value || '')
    .trim()
    .replace(/-/g, '/')
  const fullMatch = raw.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
  if (fullMatch) return `${fullMatch[2].padStart(2, '0')}/${fullMatch[3].padStart(2, '0')}`
  const shortMatch = raw.match(/^(\d{1,2})\/(\d{1,2})$/)
  if (shortMatch) return `${shortMatch[1].padStart(2, '0')}/${shortMatch[2].padStart(2, '0')}`
  return raw
}

function buildAuditSellMatchKey(entry = {}) {
  const action = normalizeAuditSellAction(entry?.action)
  if (!action) return ''
  const code = String(entry?.code || '')
    .trim()
    .toUpperCase()
  const qty = parseFormattedNumber(entry?.qty ?? entry?.shares)
  const price = parseFormattedNumber(entry?.price)
  const date = normalizeAuditShortDate(entry?.date || entry?.tradeDate || '')
  return [action, code, qty ?? '', price ?? '', date].join('|')
}

/**
 * Scan ALL audit log files for `portfolioId` (no 80-batch cap) and count active (non-undone)
 * SELL entries present in `trade.confirm` audit records that are absent from `tradeLog`.
 */
export async function computeAuditOnlySellCount({
  portfolioId = '',
  tradeLog = [],
  filePaths = null,
} = {}) {
  const normalizedPortfolioId = normalizeTradeAuditPortfolioFilter(portfolioId)
  if (!normalizedPortfolioId) {
    throw new TradeAuditScopeError('portfolioId is required')
  }
  const targetFilePaths =
    Array.isArray(filePaths) && filePaths.length > 0 ? filePaths : await listTradeAuditLogPaths()

  const records = []
  const undoneLoggedAts = new Set()

  for (const filePath of targetFilePaths) {
    let content = ''
    try {
      content = await fsPromises.readFile(filePath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    for (const line of content.split(/\r?\n/u)) {
      const parsed = parseTradeAuditJsonLine(line)
      if (!parsed) continue
      if (normalizeTradeAuditPortfolioFilter(parsed?.portfolioId) !== normalizedPortfolioId) {
        continue
      }
      if (String(parsed.action || '').trim() === 'trade.undo') {
        const target = String(
          parsed?.after?.undoneLoggedAt || parsed?.before?.targetLoggedAt || ''
        ).trim()
        if (target) undoneLoggedAts.add(target)
        continue
      }
      records.push(parsed)
    }
  }

  // Build available occurrence counts from active (non-undone) tradeLog SELL rows.
  const remainingByKey = new Map()
  for (const row of Array.isArray(tradeLog) ? tradeLog : []) {
    if (!row || typeof row !== 'object') continue
    if (typeof row.undoneAt === 'string' && row.undoneAt.trim()) continue
    const key = buildAuditSellMatchKey(row)
    if (!key) continue
    remainingByKey.set(key, (remainingByKey.get(key) || 0) + 1)
  }

  let auditOnlySellCount = 0
  for (const record of records) {
    const appended = Array.isArray(record?.after?.appendedTradeLogEntries)
      ? record.after.appendedTradeLogEntries
      : []
    if (appended.length === 0) continue
    const isBatchUndone =
      undoneLoggedAts.size > 0 &&
      appended.some((entry) => {
        const stamp = String(entry?.loggedAt || '').trim()
        return Boolean(stamp && undoneLoggedAts.has(stamp))
      })
    if (isBatchUndone) continue
    for (const entry of appended) {
      const key = buildAuditSellMatchKey(entry)
      if (!key) continue
      const remaining = remainingByKey.get(key) || 0
      if (remaining > 0) {
        remainingByKey.set(key, remaining - 1)
      } else {
        auditOnlySellCount += 1
      }
    }
  }

  return auditOnlySellCount
}

/**
 * SECURITY (B1 #14): the audit entry's `userId` is the attribution recorded in a compliance log, so it
 * must come from the authenticated principal — never from the request body. Honouring `payload.userId`
 * let any authenticated caller append an entry attributed to somebody else (audit forgery, not merely
 * cross-portfolio read). `authenticatedUserId` is supplied by the handler from the verified auth claim;
 * the alias table remains only as the derivation for trusted server-side callers that carry no claim.
 *
 * @param {string} portfolioId
 * @param {string} authenticatedUserId identity from the verified auth claim — NOT from the request body
 */
function resolveAuditUserId(portfolioId, authenticatedUserId = '') {
  const normalizedUserId = String(authenticatedUserId || '').trim()
  if (normalizedUserId) return normalizedUserId
  const normalizedPortfolioId = String(portfolioId || '').trim()
  return Object.hasOwn(AUDIT_USER_ALIASES, normalizedPortfolioId)
    ? AUDIT_USER_ALIASES[normalizedPortfolioId]
    : normalizedPortfolioId
}

function normalizeDisclaimerAckedAt(value) {
  const raw = String(value || '').trim()
  const parsed = new Date(raw)
  if (!raw || Number.isNaN(parsed.getTime())) {
    throw new Error('disclaimerAckedAt is required')
  }
  return parsed.toISOString()
}

function normalizeAuditPayload(payload = {}, { authenticatedUserId = '' } = {}) {
  const portfolioId = String(payload.portfolioId || payload.pid || '').trim()
  if (!portfolioId) throw new Error('portfolioId is required')

  const action = String(payload.action || '').trim() || 'trade.confirm'
  if (!payload.before || typeof payload.before !== 'object') {
    throw new Error('before snapshot is required')
  }
  if (!payload.after || typeof payload.after !== 'object') {
    throw new Error('after snapshot is required')
  }

  return {
    ts: normalizeIsoString(payload.ts),
    userId: resolveAuditUserId(portfolioId, authenticatedUserId),
    portfolioId,
    action,
    before: payload.before,
    after: payload.after,
    disclaimerAckedAt: normalizeDisclaimerAckedAt(payload.disclaimerAckedAt),
  }
}

async function appendJsonLine(filePath, record) {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
  const payload = `${JSON.stringify(record)}\n`

  try {
    const stats = await fsPromises.stat(filePath)
    if (stats.size > 0) {
      const handle = await fsPromises.open(filePath, 'r')
      try {
        const buffer = Buffer.alloc(1)
        await handle.read(buffer, 0, 1, stats.size - 1)
        const prefix = buffer[0] === 0x0a ? '' : '\n'
        await fsPromises.appendFile(filePath, `${prefix}${payload}`, 'utf-8')
        return
      } finally {
        await handle.close()
      }
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  await fsPromises.appendFile(filePath, payload, 'utf-8')
}

export async function appendTradeAuditEntry(
  payload,
  { filePath = null, authenticatedUserId = '' } = {}
) {
  const entry = normalizeAuditPayload(
    {
      ...payload,
      ts: payload?.ts || new Date().toISOString(),
    },
    { authenticatedUserId }
  )
  const targetPath = filePath || getTradeAuditLogPath(entry.ts)
  const dedupKey = computeAuditDedupKey(entry)
  const existingEntry = await entryExistsInLog(targetPath, dedupKey)

  // Best-effort retry idempotency; simultaneous writers can still race without a file lock.
  if (existingEntry) {
    return {
      entry: existingEntry,
      filePath: targetPath,
      deduped: true,
    }
  }

  await appendJsonLine(targetPath, entry)
  return {
    entry,
    filePath: targetPath,
    deduped: false,
  }
}

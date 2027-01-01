import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { OWNER_PORTFOLIO_ID } from '../../constants.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { readCanonicalCaptureStateFromWindow } from '../../hooks/useAppShellUiState.js'
import { API_ENDPOINTS } from '../../lib/apiEndpoints.js'
import { getTaipeiClock } from '../../lib/datetime.js'
import { toNullableNumber } from '../../lib/numericUtils.js'
import { publicErrorMessage } from '../../lib/safeErrorMessage.js'
import {
  collectUndoneBatchLoggedAts,
  filterActiveAuditEntries,
  recordAuditTradeEntries,
} from '../../lib/tradeAuditCache.js'
import { tradeDuplicateKey } from '../../lib/tradeRowCheck.js'
import { ListsSyncNotice, Skeleton, SoftStateMessage } from '../common'
import {
  getPortfolioListsSyncSnapshot,
  subscribePortfolioListsSync,
} from '../../lib/portfolioListsSync.js'
import { isHostSyncedPortfolio, readMeLists } from '../../lib/portfolioListsLocal.js'
import { isBuyTradeMissingFee } from '../../lib/tradeApply.js'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { isUndoneTradeRow } from '../../lib/portfolioListsMerge.js'
import {
  clearSessionUndoBatchIfMatches,
  evaluateTradeBatchUndo,
  fetchTradeAuditForUndo,
  fetchUndoConfirmSnapshot,
  persistTradeUndo,
  resolveSessionUndoBatch,
  UNDO_OFFLINE_LIMITATION_NOTE,
  UNDO_SESSION_ONLY_NOTICE,
} from '../../lib/tradeUndo.js'

const EMPTY_UNDO_UI = Object.freeze({
  scope: '',
  confirm: null,
  busy: false,
  committing: false,
  notice: '',
  rejectMessage: '',
})
const isUndoExcludedItem = (item) =>
  Boolean(
    item?.isUndone ||
    (item?.kind === 'audit-event' && String(item?.audit?.action || '').trim() === 'trade.undo')
  )

const LOG_AUDIT_VISIBLE_LIMIT = 80
const LOG_AUDIT_REQUEST_LIMIT = LOG_AUDIT_VISIBLE_LIMIT + 1
const EMPTY_AUDIT_ENTRIES = Object.freeze([])

const LOG_SOURCE_CHIP_META = Object.freeze({
  audit: Object.freeze({
    key: 'audit',
    label: 'AUDIT',
    detailLabel: '後台 AUDIT',
    tone: 'iron',
    cssColor: 'var(--iron)',
  }),
  parse: Object.freeze({
    key: 'parse',
    label: 'PARSE',
    detailLabel: 'AI 解析',
    tone: 'cta',
    cssColor: 'var(--cta)',
  }),
  manual: Object.freeze({
    key: 'manual',
    label: 'MANUAL',
    detailLabel: '手動輸入',
    tone: 'neutral',
    cssColor: 'var(--ink-soft)',
  }),
})

function normalizeLogSourceKey(value = '') {
  const raw = String(value || '')
    .trim()
    .toLowerCase()

  if (['audit', 'trade-audit', 'backend', 'server', '交易稽核', '後台'].includes(raw)) {
    return 'audit'
  }

  if (
    [
      'parse',
      'ai',
      'ocr',
      'parser',
      'trade-parse',
      'broker-screenshot',
      'screenshot',
      'image',
      'text',
      '文字解析',
      '截圖解析',
    ].includes(raw)
  ) {
    return 'parse'
  }

  if (['manual', 'trade-log', 'local', 'local-log', '本機日誌', '手動', '手動填單'].includes(raw)) {
    return 'manual'
  }

  return 'manual'
}

export function resolveLogSourceChip(value = 'manual') {
  return LOG_SOURCE_CHIP_META[normalizeLogSourceKey(value)] || LOG_SOURCE_CHIP_META.manual
}

function buildTradeAuditUrl(portfolioId = '', limit = LOG_AUDIT_REQUEST_LIMIT) {
  if (typeof window === 'undefined') return ''
  const url = new URL(API_ENDPOINTS.TRADE_AUDIT, window.location.origin)
  if (portfolioId) url.searchParams.set('portfolioId', portfolioId)
  url.searchParams.set('limit', String(limit))
  return url.toString()
}

function normalizeActionKey(value = '') {
  const raw = String(value || '')
    .trim()
    .toUpperCase()
  if (raw === 'SELL' || raw === '賣出' || raw === '賣') return 'SELL'
  return 'BUY'
}

function normalizeOptionalNumeric(value) {
  if (value == null) return null
  const raw = String(value).replace(/,/g, '').trim()
  if (!raw) return null
  return toNullableNumber(raw)
}

function formatQty(value) {
  const numeric = normalizeOptionalNumeric(value)
  return numeric == null ? '—' : numeric.toLocaleString('en-US')
}

function formatPrice(value) {
  const numeric = normalizeOptionalNumeric(value)
  return numeric == null ? '—' : numeric.toLocaleString('en-US')
}

function formatMoney(value, { signed = false } = {}) {
  const numeric = normalizeOptionalNumeric(value)
  if (numeric == null) return '—'
  const prefix = signed && numeric < 0 ? '−$' : signed && numeric > 0 ? '+$' : '$'
  return `${prefix}${Math.abs(numeric).toLocaleString('en-US')}`
}

function formatPriceWithCurrency(value) {
  const formatted = formatPrice(value)
  return formatted === '—' ? formatted : `$${formatted}`
}

function formatShortDate(value = '') {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const normalized = raw.replace(/-/g, '/')
  const fullMatch = normalized.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/)
  if (fullMatch) return `${fullMatch[2].padStart(2, '0')}/${fullMatch[3].padStart(2, '0')}`
  const shortMatch = normalized.match(/^(\d{1,2})\/(\d{1,2})$/)
  if (shortMatch) return `${shortMatch[1].padStart(2, '0')}/${shortMatch[2].padStart(2, '0')}`
  return raw
}

function formatTime(value = '') {
  const raw = String(value || '').trim()
  if (!raw) return ''
  const localizedMatch = raw.match(/^(上午|下午)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/u)
  if (!localizedMatch) return raw

  let hours = Number(localizedMatch[2])
  const minutes = localizedMatch[3]
  const seconds = localizedMatch[4]
  if (localizedMatch[1] === '下午' && hours < 12) hours += 12
  if (localizedMatch[1] === '上午' && hours === 12) hours = 0
  const hhmm = `${String(hours).padStart(2, '0')}:${minutes}`
  return seconds != null ? `${hhmm}:${seconds}` : hhmm
}

// Legacy rows without `loggedAt`, or whose stored `time` equals `loggedAt` in Taipei HH:MM
// (written by the old fallbackTime stamp), cannot prove a genuine fill clock. Hide them on
// display without mutating stored rows (time is part of tradeKey).
export function resolveDisplayedTradeTime(trade = {}) {
  const formatted = formatTime(trade?.time || '')
  if (!formatted) return ''
  if (trade?.timeSource === 'explicit') return formatted
  const loggedAtRaw = String(trade?.loggedAt || '').trim()
  if (!loggedAtRaw) return ''
  const loggedAtDate = new Date(loggedAtRaw)
  if (Number.isNaN(loggedAtDate.getTime())) return ''
  const { hour, minute } = getTaipeiClock(loggedAtDate)
  const loggedHHMM = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  const compareClock = formatted.slice(0, 5)
  if (compareClock === loggedHHMM && formatted.length === 5) return ''
  return formatted
}

// A year-less `MM/DD` has no year, and nothing on the record can supply one:
// the audit `ts` is when the batch was CONFIRMED, not when the trade happened
// (`src/lib/tradeParseUtils.js` stamps `loggedAt` separately from `date` for
// exactly that reason), so a legacy row confirmed years later would be anchored
// to the wrong year. Writers normalize their own dates to a full year; a row
// that still lacks one stays year-less: it sorts after every dated row and
// counts as 日期不明 (#877 — the old `2026/` literal made every such row sort
// and count as 2026 forever). A trade with no date at all still borrows the
// audit market date, as before.
function resolveTradeDateFull(rawTradeDate = '', auditMarketDate = '') {
  const raw = String(rawTradeDate || '').trim()
  return raw || auditMarketDate
}

// Strict `YYYY/MM/DD` (or `-`) calendar date with a Gregorian round-trip: an
// impossible date such as `2026/02/30` or `2026/02/29` is NOT a date. The old
// `Date.parse` rolled it over to March, so the row sorted in March while the
// raw string put it in February's bucket (Codex R4 on #1106). One parse, one
// result, shared by the sort, the has-date test and the year/month buckets.
function parseStrictCalendarDate(value = '') {
  const match = String(value || '')
    .trim()
    .match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/u)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const monthIndex = Number.parseInt(match[2], 10) - 1
  const day = Number.parseInt(match[3], 10)
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return null
  // Gregorian round-trip on the UTC axis: the host zone must not decide whether a
  // civil day exists (Codex R8 on #1106: `Pacific/Apia` skipped 2011-12-30 entirely,
  // so the host-local probe normalised a valid date to the 31st and dropped the row
  // as undated). `setUTCFullYear` also avoids the `Date.UTC` 0–99 → 1900 offset.
  const probe = new Date(0)
  probe.setUTCFullYear(year, monthIndex, day)
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== monthIndex ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return { year, monthIndex, day }
}

// A clock is `HH:mm` with hour 0–23 and minute 0–59 — nothing else. The old
// constructor rolled `25:00` to the next day 01:00 and `12:99` to 13:39, so a row
// printed as 25:00 sorted after midnight of the next day (Codex R6 on #1106).
// Fail closed: an invalid or missing clock sorts at 00:00 of its (valid) date.
function parseStrictClock(value = '') {
  const match = String(value || '')
    .trim()
    .match(/^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/u)
  if (!match) return null
  const hours = Number.parseInt(match[1], 10)
  const minutes = Number.parseInt(match[2], 10)
  const seconds = match[3] == null ? 0 : toNullableNumber(match[3])
  const ms = match[4] ? (toNullableNumber(match[4].slice(0, 3).padEnd(3, '0')) ?? 0) : 0
  if (
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds == null ||
    seconds < 0 ||
    seconds > 59
  ) {
    return null
  }
  if (match[3] == null) return { hours, minutes }
  if (ms > 0) return { hours, minutes, seconds, ms }
  return { hours, minutes, seconds }
}

// The ONE sortable key for every row: the Taipei wall-clock fields laid on the UTC
// axis (`Date.UTC(y, m, d, HH, mm, ss, ms)`). It is host-timezone independent (a browser in
// Los Angeles used to normalise the DST spring-gap `02:30` past `03:15`) and it is
// the same axis an audit event's `ts` is mapped onto below, so a trade and an audit
// event never compare a local epoch against an absolute one (Codex R6 on #1106).
export function taipeiWallClockOrdinal(calendar, clock) {
  const ordinal = new Date(0)
  ordinal.setUTCFullYear(calendar.year, calendar.monthIndex, calendar.day)
  ordinal.setUTCHours(
    clock ? clock.hours : 0,
    clock ? clock.minutes : 0,
    clock ? clock.seconds || 0 : 0,
    clock ? clock.ms || 0 : 0
  )
  return ordinal.getTime()
}

export function resolveCalendarDateTime(item = {}) {
  const calendar = parseStrictCalendarDate(item.dateFull || item.tradeDate || item.date)
  if (!calendar) return { calendar: null, comparableTime: 0, clock: null }
  const clock = parseStrictClock(formatTime(item.time || ''))
  return { calendar, clock, comparableTime: taipeiWallClockOrdinal(calendar, clock) }
}

function parseComparableDateTime(item = {}) {
  return resolveCalendarDateTime(item).comparableTime
}

function normalizeQuestionList(value) {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []
}

function resolveMemo(trade = {}) {
  const directMemo = String(trade.memo || trade.reason || '').trim()
  if (directMemo) return directMemo

  const answered = normalizeQuestionList(trade.qa).find((item) => String(item?.a || '').trim())
  if (answered) return String(answered.a).trim()

  return '這筆尚未補備註，先保留成交脈絡。'
}

function buildTradeSignature(trade = {}) {
  return [
    normalizeActionKey(trade.action),
    String(trade.code || '').trim(),
    String(trade.name || '').trim(),
    String(normalizeOptionalNumeric(trade.qty ?? trade.shares) ?? ''),
    String(normalizeOptionalNumeric(trade.price) ?? ''),
    formatShortDate(trade.date || trade.tradeDate),
    formatTime(trade.time || ''),
  ].join('|')
}

function buildTradeAuditVersionKey(tradeLog = []) {
  return (Array.isArray(tradeLog) ? tradeLog : [])
    .map((trade, index) => {
      const id = String(trade?.id || '').trim() || String(index)
      const undone = isUndoneTradeRow(trade) ? String(trade.undoneAt || '').trim() : ''
      return `${id}:${buildTradeSignature(trade)}:${undone}`
    })
    .join('~')
}

function normalizeTradeMatchId(trade = {}) {
  if (trade?.id == null) return ''
  return String(trade.id).trim()
}

// Each bucket entry keeps the entry's index in the ORIGINAL tradeLog. The sort
// tie-break uses it, so rows that share a comparableTime (every year-less row
// is 0) keep their source order instead of being regrouped by signature bucket.
function buildTradeLogBuckets(tradeLog = []) {
  return (Array.isArray(tradeLog) ? tradeLog : []).reduce((buckets, item, sourceIndex) => {
    const signature = buildTradeSignature(item)
    const current = buckets.get(signature) || []
    current.push({ entry: item, sourceIndex })
    buckets.set(signature, current)
    return buckets
  }, new Map())
}

// Within the same signature bucket, prefer the row with matching normalized id
// (number and string equivalent) via splice so same-day blank-time rows never
// swap id/memo/realized; never match across different signatures.
function takeMatchedTradeLogEntry(buckets, trade = {}) {
  const signature = buildTradeSignature(trade)
  const matches = buckets.get(signature)
  if (!matches?.length) return null
  const id = normalizeTradeMatchId(trade)
  const idIndex = id ? matches.findIndex((item) => normalizeTradeMatchId(item.entry) === id) : -1
  const match = idIndex >= 0 ? matches.splice(idIndex, 1)[0] : matches.shift()
  if (matches.length === 0) buckets.delete(signature)
  return match
}

function resolveAuditDateTime(audit = null) {
  if (!audit?.ts) return { dateFull: '', time: '', comparableTime: 0 }
  const parsed = new Date(audit.ts)
  if (Number.isNaN(parsed.getTime())) return { dateFull: '', time: '', comparableTime: 0 }
  const { marketDate, hour, minute } = getTaipeiClock(parsed)
  const dateFull = marketDate.replace(/-/g, '/')
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  // the same Taipei wall-clock axis a trade row sorts on (never the absolute epoch)
  const calendar = parseStrictCalendarDate(dateFull)
  return {
    dateFull,
    time,
    comparableTime: calendar ? taipeiWallClockOrdinal(calendar, parseStrictClock(time)) : 0,
  }
}

function normalizeLogItem({
  trade = {},
  audit = null,
  source = 'trade-log',
  index = 0,
  auditIndex = null,
  mergeIndex = 0,
  auditOnly = false,
  undoneLoggedAts = null,
}) {
  const safeTrade = trade && typeof trade === 'object' ? trade : {}
  const action = normalizeActionKey(safeTrade.action)
  const sourceChip = resolveLogSourceChip(audit ? 'audit' : safeTrade.source || source)
  const qty = normalizeOptionalNumeric(safeTrade.qty ?? safeTrade.shares)
  const price = normalizeOptionalNumeric(safeTrade.price)
  const explicitAmount = normalizeOptionalNumeric(safeTrade.amount)
  const amount = explicitAmount ?? (qty != null && price != null ? qty * price : null)
  const auditDateTime = resolveAuditDateTime(audit)
  const dateFull = resolveTradeDateFull(
    safeTrade.tradeDate || safeTrade.date,
    auditDateTime.dateFull
  )
  const date = formatShortDate(dateFull)
  const time = formatTime(safeTrade.time || '')
  const displayTime = resolveDisplayedTradeTime(safeTrade)
  const memo = resolveMemo(safeTrade)
  const loggedAt = String(safeTrade.loggedAt || '').trim()
  const undoneAt = isUndoneTradeRow(safeTrade) ? String(safeTrade.undoneAt || '').trim() : ''
  const isUndone =
    isUndoneTradeRow(safeTrade) || Boolean(loggedAt && undoneLoggedAts?.has?.(loggedAt))
  const hasPatchId = Boolean(String(safeTrade.patchId || '').trim())
  const missingBuyFee = !isUndone && !hasPatchId && isBuyTradeMissingFee(safeTrade)
  const financing =
    safeTrade.financing === '融資' || safeTrade.financing === '融券' ? safeTrade.financing : ''
  const id =
    String(safeTrade.id || '').trim() ||
    `${audit ? 'audit' : 'local'}-${date || 'date'}-${safeTrade.code || 'item'}-${index}`

  return {
    id,
    kind: 'trade',
    action,
    actionFilter: action === 'SELL' ? 'sell' : 'buy',
    code: String(safeTrade.code || '').trim(),
    name: String(safeTrade.name || '').trim() || '未命名標的',
    qty,
    price,
    amount,
    realized: normalizeOptionalNumeric(safeTrade.realized),
    realizedCost: normalizeOptionalNumeric(safeTrade.realizedCost),
    realizedNote: String(safeTrade.realizedNote || '').trim(),
    loggedAt,
    undoneAt,
    isUndone,
    missingBuyFee,
    financing,
    date,
    dateFull,
    time,
    displayTime,
    memo,
    sourceKey: sourceChip.key,
    sourceLabel: sourceChip.label,
    sourceDetailLabel: sourceChip.detailLabel,
    dataSource: audit ? 'trade-audit' : sourceChip.key,
    auditOnly,
    audit,
    sourceFile: audit?.sourceFile || 'trade-audit',
    disclaimerAckedAt: audit?.disclaimerAckedAt || '',
    comparableTime: parseComparableDateTime({ ...safeTrade, dateFull, date, time }),
    originalIndex: index,
    // Sort tie-break keys, one per index domain (Codex R4 on #1106): two trades
    // compare by their tradeLog source index, two rows of the audit stream by
    // the audit index, anything else by merge sequence. Never cross domains.
    tradeSourceIndex: index,
    auditIndex,
    mergeIndex,
    searchText: [safeTrade.code, safeTrade.name, financing, memo].join(' ').toLowerCase(),
  }
}

function normalizeAuditEvent(audit = {}, index = 0, mergeIndex = 0, unreadableTradeCount = 0) {
  const auditDateTime = resolveAuditDateTime(audit)
  const date = formatShortDate(auditDateTime.dateFull)
  const auditAction = String(audit?.action || '').trim()
  const sourceChip = resolveLogSourceChip('audit')
  const memo =
    unreadableTradeCount > 0
      ? `有 ${unreadableTradeCount} 筆成交內容讀不出來。`
      : auditAction === 'trade.undo'
        ? '已復原最近一批成交。'
        : auditAction
          ? `稽核動作：${auditAction}`
          : '後台稽核紀錄已接入。'

  return {
    id: `audit-event-${String(audit?.ts || audit?.sourceFile || 'undated')}-${index}`,
    kind: 'audit-event',
    action: 'AUDIT',
    actionFilter: 'audit',
    code: '',
    name: '稽核事件',
    qty: null,
    price: null,
    amount: null,
    realized: null,
    date,
    dateFull: auditDateTime.dateFull,
    time: auditDateTime.time,
    memo,
    sourceKey: sourceChip.key,
    sourceLabel: sourceChip.label,
    sourceDetailLabel: sourceChip.detailLabel,
    dataSource: 'trade-audit',
    audit,
    sourceFile: audit?.sourceFile || 'trade-audit',
    disclaimerAckedAt: audit?.disclaimerAckedAt || '',
    comparableTime: auditDateTime.comparableTime,
    originalIndex: index,
    tradeSourceIndex: null,
    auditIndex: index,
    mergeIndex,
    searchText: ['audit', '稽核事件', auditAction, memo].join(' ').toLowerCase(),
  }
}

// `normalizeActionKey` reads anything it does not know as a purchase. That is safe
// for the local log, which this app writes itself, but a row projected from a
// server record must hold its own side and stock.
function isReadableAuditTrade(entry) {
  if (!entry || typeof entry !== 'object') return false
  const action = String(entry.action || '')
    .trim()
    .toUpperCase()
  return (
    ['BUY', 'SELL', '買進', '賣出'].includes(action) &&
    Boolean(String(entry.code || entry.name || '').trim())
  )
}

// `unlistedAuditTradeCount`: trades in the server records that a non-empty local
// log does not hold. They stay out of the list (the local log is this device's
// source of truth) and the page says how many there are.
function collectLogItems({ tradeLog = [], auditEntries = [] }) {
  const normalizedTradeLog = Array.isArray(tradeLog) ? tradeLog : []
  const undoneLoggedAts = collectUndoneBatchLoggedAts(auditEntries)
  const activeAuditSet = new Set(filterActiveAuditEntries(auditEntries))
  // Entries with a `patchId` are corrections the app inserts itself on start, also
  // on a new device, so on their own they are not a log kept on this device.
  const hasLocalTradeLog = normalizedTradeLog.some((entry) => !entry?.patchId)
  const tradeLogBuckets = buildTradeLogBuckets(normalizedTradeLog)
  const items = []
  let unlistedAuditTradeCount = 0

  ;(Array.isArray(auditEntries) ? auditEntries : []).forEach((auditEntry, auditIndex) => {
    const appendedEntries = Array.isArray(auditEntry?.after?.appendedTradeLogEntries)
      ? auditEntry.after.appendedTradeLogEntries
      : []

    if (appendedEntries.length === 0) {
      items.push(normalizeAuditEvent(auditEntry, auditIndex, items.length))
      return
    }

    const isUndoneAuditBatch = !activeAuditSet.has(auditEntry)

    if (!hasLocalTradeLog) {
      const readableEntries = appendedEntries.filter(isReadableAuditTrade)
      readableEntries.forEach((entry, entryIndex) => {
        items.push(
          normalizeLogItem({
            trade: {
              ...entry,
              id: `audit-only-${auditIndex}-${entryIndex}`,
              source: 'audit',
            },
            audit: auditEntry,
            source: 'trade-audit',
            index: entryIndex,
            auditIndex,
            mergeIndex: items.length,
            auditOnly: true,
            undoneLoggedAts,
          })
        )
      })
      const unreadableCount = appendedEntries.length - readableEntries.length
      if (unreadableCount > 0) {
        items.push(normalizeAuditEvent(auditEntry, auditIndex, items.length, unreadableCount))
      }
      return
    }

    appendedEntries.forEach((entry) => {
      const matched = takeMatchedTradeLogEntry(tradeLogBuckets, entry || {})
      if (!matched) {
        if (!isUndoneAuditBatch) {
          unlistedAuditTradeCount += 1
        }
        return
      }
      const matchedTradeLogEntry = matched.entry

      items.push(
        normalizeLogItem({
          trade: {
            ...matchedTradeLogEntry,
            ...entry,
            qa: normalizeQuestionList(entry?.qa).length
              ? entry.qa
              : normalizeQuestionList(matchedTradeLogEntry?.qa),
            source: 'audit',
          },
          audit: auditEntry,
          source: 'trade-audit',
          index: matched.sourceIndex,
          auditIndex,
          mergeIndex: items.length,
          undoneLoggedAts,
        })
      )
    })
  })

  for (const bucket of tradeLogBuckets.values()) {
    bucket.forEach(({ entry, sourceIndex }) => {
      items.push(
        normalizeLogItem({
          trade: entry,
          source: 'trade-log',
          index: sourceIndex,
          mergeIndex: items.length,
          undoneLoggedAts,
        })
      )
    })
  }

  return {
    items: items.sort(compareLogItems),
    unlistedAuditTradeCount,
    hasLocalTradeLog,
    undoneLoggedAts,
  }
}

export function mergeLogItems(input) {
  return collectLogItems(input).items
}

// Newest first, then ONE transitive tuple (Codex R6 on #1106: picking the index
// domain by who the opponent was let a matched trade sit in two domains at once —
// M < E on the audit key, E < L on the merge key, L < M on the trade key — so adding
// an unrelated audit event flipped two unchanged trades). Every row belongs to exactly
// one domain: audit-backed (a matched trade or an audit event; ordered by its audit
// index, the API stream's own order) sorts before local-only (a trade with no audit
// record; ordered by its tradeLog source index); merge sequence is the last resort.
export function sortTuple(item) {
  const auditBacked = item.auditIndex != null
  return [
    -item.comparableTime,
    auditBacked ? 0 : 1,
    auditBacked ? item.auditIndex : (item.tradeSourceIndex ?? Number.MAX_SAFE_INTEGER),
    item.mergeIndex,
  ]
}

export function compareLogItems(left, right) {
  const a = sortTuple(left)
  const b = sortTuple(right)
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

function normalizeSummaryCount(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const numeric = normalizeOptionalNumeric(value)
  return Number.isInteger(numeric) && numeric >= 0 ? numeric : null
}

function normalizeSummaryDelta(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const numeric = normalizeOptionalNumeric(value)
  return Number.isInteger(numeric) ? numeric : null
}

function resolveSummaryCount(summary, key) {
  const direct = normalizeSummaryCount(summary?.[key])
  if (direct != null) return direct
  return normalizeSummaryCount(summary?.counts?.[key])
}

function resolveSummaryTotalCount(summary) {
  return (
    resolveSummaryCount(summary, 'totalCount') ?? resolveSummaryCount(summary, 'rowCount') ?? null
  )
}

// The legacy endpoint only returns `summary.count`, which is the current page
// length. Treat it as coverage metadata, never as a total. A degraded page keeps
// useful lower bounds, while exact server summary fields remain authoritative.
export function deriveLogCountStats(
  items = [],
  now = new Date(),
  summary = null,
  { degraded = false } = {}
) {
  const normalizedItems = Array.isArray(items) ? items : []
  // "This year" / "this month" are Taipei calendar buckets, not the browser's:
  // at Taipei 2027-01-01 00:30 a Los Angeles browser is still in 2026 and would
  // report 今年總筆數 0 for a 2027/01/01 trade (#877). Trade dates are Taipei
  // wall-clock strings, so their year/month are read straight from the string.
  const { marketDate: taipeiToday } = getTaipeiClock(now)
  const currentYear = Number.parseInt(taipeiToday.slice(0, 4), 10)
  const currentMonth = Number.parseInt(taipeiToday.slice(5, 7), 10) - 1
  const prevMonth = currentMonth === 0 ? 11 : currentMonth - 1
  const prevYearForPrevMonth = currentMonth === 0 ? currentYear - 1 : currentYear
  let yearTotal = 0
  let monthTotal = 0
  let prevMonthTotal = 0
  let undatedCount = 0
  normalizedItems.forEach((item) => {
    if (isUndoExcludedItem(item)) return
    // No explicit year → 日期不明 (the `check:log-audit-honesty` AST contract
    // pins this exact guard); then the same strict parse the sort uses, so an
    // impossible calendar date is 日期不明 too — never a rolled-over month.
    const sourceDate = String(item?.dateFull || item?.tradeDate || item?.date || '').trim()
    if (!/^\d{4}[/-]/u.test(sourceDate)) {
      undatedCount += 1
      return
    }
    const { calendar } = resolveCalendarDateTime(item)
    if (!calendar) {
      undatedCount += 1
      return
    }
    const year = calendar.year
    const month = calendar.monthIndex
    if (year === currentYear) {
      yearTotal += 1
      if (month === currentMonth) monthTotal += 1
    }
    if (year === prevYearForPrevMonth && month === prevMonth) prevMonthTotal += 1
  })
  const derivedMonthDelta = prevMonthTotal > 0 ? monthTotal - prevMonthTotal : null
  const summaryIsDegraded = summary?.degraded === true
  const summaryYearTotal = summaryIsDegraded ? null : resolveSummaryCount(summary, 'yearTotal')
  const summaryMonthTotal = summaryIsDegraded ? null : resolveSummaryCount(summary, 'monthTotal')
  const summaryPreviousMonthTotal = summaryIsDegraded
    ? null
    : (resolveSummaryCount(summary, 'previousMonthTotal') ??
      resolveSummaryCount(summary, 'prevMonthTotal'))
  const summaryMonthDelta = summaryIsDegraded
    ? null
    : normalizeSummaryDelta(summary?.monthDelta ?? summary?.counts?.monthDelta)
  const localCountsAreComplete = !degraded && undatedCount === 0
  const yearTotalStatus = summaryYearTotal != null || localCountsAreComplete ? 'ok' : 'degraded'
  const monthTotalStatus = summaryMonthTotal != null || localCountsAreComplete ? 'ok' : 'degraded'
  const monthDeltaIsComplete =
    summaryMonthDelta != null ||
    (summaryMonthTotal != null && summaryPreviousMonthTotal != null) ||
    localCountsAreComplete

  return {
    yearTotal: summaryYearTotal ?? yearTotal,
    yearTotalStatus,
    monthTotal: summaryMonthTotal ?? monthTotal,
    monthTotalStatus,
    undatedCount,
    monthDelta:
      summaryMonthDelta ??
      (summaryMonthTotal != null && summaryPreviousMonthTotal != null
        ? summaryMonthTotal - summaryPreviousMonthTotal
        : localCountsAreComplete
          ? derivedMonthDelta
          : null),
    monthDeltaStatus: monthDeltaIsComplete ? 'ok' : 'degraded',
    degraded:
      yearTotalStatus === 'degraded' || monthTotalStatus === 'degraded' || !monthDeltaIsComplete,
  }
}

function formatCountForCoverage(value, status = 'ok') {
  if (value == null) return '—'
  return status === 'degraded' ? `至少 ${value}` : String(value)
}

function resolveLogCountSuffix({
  visibleCount = 0,
  summary = null,
  degraded = false,
  hasMore = false,
}) {
  const summaryTotalCount = resolveSummaryTotalCount(summary)
  const totalCount =
    summaryTotalCount != null && summaryTotalCount >= visibleCount ? summaryTotalCount : null

  if (totalCount != null && totalCount > visibleCount) {
    return ` · 顯示前 ${visibleCount} 筆 · 總 ${totalCount} 筆`
  }
  if (hasMore && visibleCount > 0) {
    return ` · 顯示 ${visibleCount} 筆 · 尚有更早紀錄`
  }
  if (degraded && visibleCount > 0) {
    return ` · 顯示 ${visibleCount} 筆 · 資料不完整`
  }
  if (totalCount != null && totalCount > 0) return ` · ${totalCount} 筆`
  return visibleCount > 0 ? ` · ${visibleCount} 筆` : ''
}

// Show the actual wall-clock moment this client read `/api/trade-audit`,
// never the date/time of the latest trade row.
function resolveSyncSubLabel(syncedAt = '') {
  const raw = String(syncedAt || '').trim()
  if (!raw) return 'audit · 無紀錄'
  const syncDateTime = resolveAuditDateTime({ ts: raw })
  const dateText = formatShortDate(syncDateTime.dateFull)
  const timeText = String(syncDateTime.time || '').trim()
  const tail = [dateText, timeText].filter(Boolean).join(' ')
  return tail ? `audit ${tail}` : 'audit · 無紀錄'
}

function resolveSyncPresentation({
  status = 'idle',
  syncedAt = '',
  degraded = false,
  visibleAuditCount = 0,
  hasMore = false,
  isCanonicalCapture = false,
  hasPortfolio = false,
  isNonOwnerPortfolio = false,
}) {
  if (status === 'loading') {
    return { value: '同步中…', sub: '正在讀取 audit', quality: 'loading' }
  }
  if (status === 'ready') {
    if (degraded) {
      return {
        value: '部分同步',
        sub: hasMore ? `最近 ${visibleAuditCount} 筆` : '只讀到部分紀錄',
        quality: 'degraded',
      }
    }
    return { value: '✓ 已同步', sub: resolveSyncSubLabel(syncedAt), quality: 'ok' }
  }
  if (status === 'error') {
    if (isNonOwnerPortfolio) {
      return { value: '只留這台', sub: '這個組合的日誌只留在這台', quality: 'idle' }
    }
    return { value: '同步失敗', sub: 'audit 讀取失敗', quality: 'error' }
  }
  if (isCanonicalCapture) {
    return { value: '未請求', sub: '固定擷取模式', quality: 'idle' }
  }
  if (!hasPortfolio) {
    return { value: '未連線', sub: '尚未選擇組合', quality: 'idle' }
  }
  return { value: '未同步', sub: '等首次同步', quality: 'idle' }
}

function LogPanelSkeleton({ isMobile = false }) {
  return (
    <section
      className="trade-log-canonical"
      data-testid="trade-log-panel"
      data-layout={isMobile ? 'mobile-single-column' : 'desktop-split'}
    >
      <div className="trade-log-shell">
        <div className="trade-log-skeleton">
          <div className="caps">交易日誌整理中</div>
          <Skeleton variant="text" count={2} />
          <Skeleton variant="row" count={4} />
        </div>
      </div>
    </section>
  )
}

function StatCell({ label, value, sub = '', tone = '', quality = 'ok' }) {
  return (
    <div className="trade-log-stat" data-quality={quality}>
      <div className="caps">{label}</div>
      <div className={`trade-log-stat-value ${tone ? `is-${tone}` : ''}`}>{value}</div>
      {sub ? <div className="trade-log-stat-sub">{sub}</div> : null}
    </div>
  )
}

function DetailCell({ label, value, small = false, tone = '' }) {
  return (
    <div className={`trade-log-detail-cell ${small ? 'is-small' : ''}`}>
      <div className="caps">{label}</div>
      <div className={`trade-log-detail-value ${tone ? `is-${tone}` : ''}`}>{value}</div>
    </div>
  )
}

function LogRow({ item, active, onSelect, possibleDuplicate = false }) {
  const isAuditEvent = item.kind === 'audit-event'
  const tradeSummary =
    isAuditEvent || item.qty == null || item.price == null
      ? '—'
      : `${formatQty(item.qty)} × ${formatPriceWithCurrency(item.price)}`

  // B-NEW-005 (full-sweep 2026-05-25): the selected row's relationship
  // to the detail pane is "this is the row whose detail you are now
  // looking at", which is exactly what `aria-current="true"` is for.
  // Pre-B-NEW-005 only `aria-pressed` was set, which screen readers
  // announce as a toggle state (on/off) rather than as the current
  // navigation choice. We KEEP `aria-pressed` for backward compat
  // with existing tests and add `aria-current` as the more accurate
  // semantic.
  return (
    <button
      type="button"
      className={`trade-log-row ${active ? 'is-active' : ''} ${item.isUndone ? 'is-undone' : ''}`}
      data-testid="trade-log-entry-button"
      data-source={item.dataSource}
      aria-pressed={active}
      aria-current={active ? 'true' : undefined}
      onClick={() => onSelect(item.id)}
    >
      <span className="trade-log-row-rail" aria-hidden="true" />
      <span className="caps trade-log-row-date">{item.date || '—'}</span>
      <span className={`trade-log-row-action is-${item.actionFilter}`}>{item.action}</span>
      <span className="trade-log-row-main">
        <span className="trade-log-row-heading">
          {item.code ? <span className="trade-log-row-code">{item.code}</span> : null}
          <span className="trade-log-row-name">{item.name}</span>
          {item.financing ? (
            <span className="trade-log-financing-badge" data-testid="trade-log-financing-badge">
              {item.financing}
            </span>
          ) : null}
          {item.isUndone ? (
            <span className="trade-log-undone-badge" data-testid="trade-log-undone-badge">
              已復原
            </span>
          ) : null}
          {possibleDuplicate ? (
            <span className="trade-log-dup-badge" data-testid="trade-log-possible-duplicate">
              可能重複
            </span>
          ) : null}
        </span>
        <span className="trade-log-row-memo">{item.memo}</span>
      </span>
      <span className="trade-log-row-trade">{tradeSummary}</span>
      <span className="trade-log-row-chev" aria-hidden="true">
        ›
      </span>
    </button>
  )
}

const SALE_COST_NOTE = '沒扣賣出的手續費和交易稅'

// Entries written before the figure existed have no value. They stay out of the
// total and are counted, so a missing value never reads as a result of 0.
function summarizeRealized(items = []) {
  const activeItems = items.filter((item) => !item?.isUndone && item?.kind !== 'audit-event')
  const sales = activeItems.filter((item) => item.action === 'SELL')
  const known = sales.filter((item) => item.realized != null)
  const missingCount = sales.length - known.length
  if (sales.length === 0) {
    return {
      value: '$0',
      sub: '還沒有賣出紀錄',
      tone: '',
    }
  }
  if (known.length === 0) {
    return {
      value: '沒有紀錄',
      sub: `${missingCount} 筆賣出都沒有損益紀錄`,
      tone: '',
    }
  }
  const total = Math.round(known.reduce((sum, item) => sum + item.realized, 0) * 100) / 100
  return {
    value: formatMoney(total, { signed: true }),
    sub:
      missingCount > 0
        ? `${SALE_COST_NOTE}。另有 ${missingCount} 筆賣出沒有紀錄，沒算進去`
        : SALE_COST_NOTE,
    tone: total < 0 ? 'neg' : '',
  }
}

function formatRealizedDetail(item) {
  if (item.realized != null) return formatMoney(item.realized, { signed: true })
  return item.realizedNote === 'cost-unknown' ? '成本不明' : '沒有紀錄'
}

function LogDetail({ item }) {
  const isAuditEvent = item.kind === 'audit-event'
  const isSale = item.action === 'SELL'
  const realizedTone = item.realized != null && item.realized < 0 ? 'neg' : ''

  return (
    <aside className="trade-log-detail" data-testid="trade-log-detail">
      <div className="caps">單筆詳情</div>
      <div className="trade-log-detail-identity">
        <span className={`trade-log-detail-action is-${item.actionFilter}`}>{item.action}</span>
        {item.code ? <span className="trade-log-detail-code">{item.code}</span> : null}
        {item.financing ? (
          <span
            className="trade-log-financing-badge"
            data-testid="trade-log-detail-financing-badge"
          >
            {item.financing}
          </span>
        ) : null}
        {item.isUndone ? (
          <span className="trade-log-undone-badge" data-testid="trade-log-detail-undone-badge">
            已復原
          </span>
        ) : null}
      </div>
      <h3 className="trade-log-detail-name">{item.name}</h3>
      <div className="trade-log-detail-time">
        {item.date || '日期未提供'} ·{' '}
        {isAuditEvent ? item.time || '時間未提供' : item.displayTime || '沒寫成交時間'}
      </div>

      {!isAuditEvent ? (
        <div className="trade-log-detail-grid">
          <DetailCell label="股數" value={formatQty(item.qty)} />
          <DetailCell label="價格" value={formatPriceWithCurrency(item.price)} />
          <DetailCell label="金額" value={formatMoney(item.amount)} small />
          {isSale ? (
            <DetailCell
              label="實現損益"
              value={formatRealizedDetail(item)}
              tone={realizedTone}
              small
            />
          ) : null}
        </div>
      ) : null}
      {isSale && item.realized != null ? (
        <p className="trade-log-realized-note">
          {item.realizedCost != null
            ? `當時均價 ${formatPriceWithCurrency(item.realizedCost)}，${SALE_COST_NOTE}。`
            : `${SALE_COST_NOTE}。`}
        </p>
      ) : null}
      {!isAuditEvent && item.missingBuyFee ? (
        <p className="trade-log-realized-note" data-testid="trade-log-buy-missing-fee-note">
          沒填手續費，均價沒算進去
        </p>
      ) : null}

      <div className="trade-log-detail-block">
        <div className="caps">備註</div>
        <p>{item.memo}</p>
      </div>

      <div className="trade-log-source-row">
        <div className="caps">來源</div>
        <span className={`trade-log-source-chip is-${item.sourceKey}`}>
          {item.sourceDetailLabel}
        </span>
      </div>

      {item.audit ? (
        <div className="trade-log-audit-block" data-testid="trade-log-audit-detail">
          <div className="caps">Trade Audit</div>
          {item.auditOnly ? (
            <div className="trade-log-audit-line">交易日誌沒有這筆紀錄，內容來自後台稽核。</div>
          ) : null}
          <div className="trade-log-audit-line">免責聲明確認</div>
          <div className="trade-log-audit-line">{item.disclaimerAckedAt || '尚未記錄'}</div>
          <div className="trade-log-audit-line">{item.sourceFile}</div>
        </div>
      ) : null}
    </aside>
  )
}

export function LogPanel({
  tradeLog = null,
  holdings = [],
  displayHoldings = null,
  holdingsConfirmed = undefined,
  portfolioId = '',
  viewMode = 'retail',
  setHoldings = null,
  setTradeLog = null,
  disclaimerAckedAt = '',
  flashSaved = null,
}) {
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', viewMode)
  const isMobile = useIsMobile()
  const captureState = readCanonicalCaptureStateFromWindow()
  const selectedLogId = String(captureState?.selectedLogId || '').trim()
  const isCanonicalCapture = Boolean(captureState?.captureMode)
  const normalizedPortfolioId = String(portfolioId || '').trim()
  const liveRef = useRef({
    normalizedPortfolioId,
    showHoldingsRows,
    holdings,
    displayHoldings,
    holdingsConfirmed,
    tradeLog,
    realizedDegraded: false,
    mounted: true,
  })
  const undoInFlightRef = useRef(false)
  const undoCommittingRef = useRef(false)
  const undoRequestSeqRef = useRef(0)
  const listsSync = useSyncExternalStore(
    subscribePortfolioListsSync,
    getPortfolioListsSyncSnapshot,
    getPortfolioListsSyncSnapshot
  )
  const isNonOwnerPortfolio =
    Boolean(normalizedPortfolioId) && normalizedPortfolioId !== OWNER_PORTFOLIO_ID
  const shouldFetchAudit = showHoldingsRows && Boolean(normalizedPortfolioId && !isCanonicalCapture)
  const canShowUndoControl =
    showHoldingsRows &&
    typeof setHoldings === 'function' &&
    typeof setTradeLog === 'function' &&
    normalizedPortfolioId === OWNER_PORTFOLIO_ID &&
    !isCanonicalCapture
  const [auditReloadNonce, setAuditReloadNonce] = useState(0)
  const undoScope = `${normalizedPortfolioId}:${showHoldingsRows ? '1' : '0'}`
  const [undoUi, setUndoUi] = useState(EMPTY_UNDO_UI)
  if (undoUi.scope !== undoScope) {
    // eslint-disable-next-line codebase-rules/no-setstate-in-render -- PD-90 M03: reset undo UI synchronously on scope change so rapid switch-away-and-back cannot revive stale busy/confirm
    setUndoUi({ ...EMPTY_UNDO_UI, scope: undoScope })
  }
  useEffect(() => {
    undoRequestSeqRef.current += 1
    undoInFlightRef.current = false
    undoCommittingRef.current = false
    return () => {
      undoRequestSeqRef.current += 1
      undoInFlightRef.current = false
      undoCommittingRef.current = false
    }
  }, [undoScope])
  const {
    confirm: undoConfirm,
    busy: undoBusy,
    committing: undoCommitting,
    notice: undoNotice,
    rejectMessage: undoRejectMessage,
  } = undoUi.scope === undoScope ? undoUi : { ...EMPTY_UNDO_UI, scope: undoScope }

  const sessionUndoResult = canShowUndoControl
    ? resolveSessionUndoBatch(normalizedPortfolioId, tradeLog)
    : null
  const latestUndoableBatch = sessionUndoResult?.ok ? sessionUndoResult : null
  const hasTradeLogRows = Array.isArray(tradeLog) && tradeLog.length > 0
  const showUndoUnavailableHint =
    !latestUndoableBatch &&
    !undoConfirm &&
    !undoCommitting &&
    !undoNotice &&
    !undoRejectMessage &&
    hasTradeLogRows
  const [auditPayload, setAuditPayload] = useState({
    entries: [],
    summary: null,
    syncedAt: '',
    nextCursor: null,
    hasMore: false,
    degraded: false,
    status: shouldFetchAudit ? 'loading' : 'idle',
    error: null,
    key: '',
    portfolioId: '',
  })
  const [selectedItemId, setSelectedItemId] = useState(selectedLogId)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const auditVersionKey = useMemo(() => buildTradeAuditVersionKey(tradeLog), [tradeLog])
  // B1 #123: the audit read is now scoped server-side, so an unresolved portfolio can no longer be
  // answered with "everyone's entries". Hold the request until we know which portfolio to ask for
  // rather than firing one that comes back 400.
  const isOwnerPortfolio = normalizedPortfolioId === OWNER_PORTFOLIO_ID
  const auditRequestKey =
    shouldFetchAudit && normalizedPortfolioId
      ? `${normalizedPortfolioId}:${auditVersionKey || 'empty'}:${auditReloadNonce}`
      : ''

  useEffect(() => {
    if (!auditRequestKey) {
      return undefined
    }

    const url = buildTradeAuditUrl(normalizedPortfolioId)
    if (!url || typeof fetch !== 'function') {
      return undefined
    }

    let cancelled = false

    fetch(url)
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(payload?.error || `trade audit fetch failed (${response.status})`)
        }
        return payload
      })
      .then((payload) => {
        if (cancelled) return
        const rawAuditEntries = Array.isArray(payload?.entries) ? payload.entries : []
        const entries = rawAuditEntries.slice(0, LOG_AUDIT_VISIBLE_LIMIT)
        const summary =
          payload?.summary && typeof payload.summary === 'object' ? payload.summary : null
        const nextCursor = String(payload?.nextCursor || payload?.page?.nextCursor || '').trim()
        const summaryTotalCount = resolveSummaryTotalCount(summary)
        const hasMore = Boolean(
          payload?.hasMore ||
          payload?.page?.hasMore ||
          nextCursor ||
          rawAuditEntries.length > LOG_AUDIT_VISIBLE_LIMIT ||
          (summaryTotalCount != null && summaryTotalCount > entries.length)
        )
        const degraded = Boolean(
          payload?.degraded === true ||
          payload?.page?.degraded === true ||
          summary?.degraded === true ||
          hasMore
        )
        recordAuditTradeEntries(normalizedPortfolioId, entries)
        setAuditPayload({
          entries,
          summary,
          syncedAt: new Date().toISOString(),
          nextCursor: nextCursor || null,
          hasMore,
          degraded,
          status: 'ready',
          error: null,
          key: auditRequestKey,
          portfolioId: normalizedPortfolioId,
        })
      })
      .catch((error) => {
        if (cancelled) return
        setAuditPayload({
          entries: [],
          summary: null,
          syncedAt: '',
          nextCursor: null,
          hasMore: false,
          degraded: false,
          status: 'error',
          error,
          key: auditRequestKey,
          portfolioId: normalizedPortfolioId,
        })
      })

    return () => {
      cancelled = true
    }
  }, [auditRequestKey, auditVersionKey, normalizedPortfolioId])

  const auditPayloadMatchesPortfolio =
    Boolean(auditRequestKey) && auditPayload.portfolioId === normalizedPortfolioId
  const activeAuditEntries = auditPayloadMatchesPortfolio
    ? auditPayload.entries
    : EMPTY_AUDIT_ENTRIES
  const activeAuditSummary = auditPayloadMatchesPortfolio ? auditPayload.summary : null
  const activeAuditSyncedAt = auditPayloadMatchesPortfolio ? auditPayload.syncedAt : ''
  const activeAuditStatus = !auditRequestKey
    ? 'idle'
    : auditPayload.key === auditRequestKey
      ? auditPayload.status
      : 'loading'

  const { items, unlistedAuditTradeCount, hasLocalTradeLog, undoneLoggedAts } = useMemo(
    () =>
      collectLogItems({
        tradeLog: Array.isArray(tradeLog) ? tradeLog : [],
        auditEntries: activeAuditEntries,
      }),
    [activeAuditEntries, tradeLog]
  )
  const buyCount = items.filter((item) => item.action === 'BUY' && !item.isUndone).length
  const sellCount = items.filter((item) => item.action === 'SELL' && !item.isUndone).length
  const auditDataDegraded = auditPayloadMatchesPortfolio && auditPayload.degraded
  const auditHasMore = auditPayloadMatchesPortfolio && auditPayload.hasMore
  const {
    yearTotal,
    yearTotalStatus,
    monthTotal,
    monthTotalStatus,
    undatedCount,
    monthDelta,
    monthDeltaStatus,
  } = deriveLogCountStats(items, new Date(), activeAuditSummary, {
    degraded: auditDataDegraded,
  })
  const hasUndatedRecords = undatedCount > 0
  const countCoverageSub = auditDataDegraded
    ? hasUndatedRecords
      ? '只計已載入、日期明確的紀錄'
      : '只計目前載入紀錄'
    : hasUndatedRecords
      ? `另有 ${undatedCount} 筆日期不明`
      : ''
  const monthDeltaText =
    monthDeltaStatus === 'degraded'
      ? countCoverageSub
      : monthDelta == null
        ? ''
        : monthDelta === 0
          ? '比上月 持平'
          : `比上月 ${monthDelta > 0 ? '+' : ''}${monthDelta}`
  const yearCountSub = yearTotalStatus === 'degraded' ? countCoverageSub : ''
  const heroTitle = auditDataDegraded
    ? hasUndatedRecords
      ? '先看近期成交，部分日期也待確認。'
      : '先看近期成交，更早紀錄尚未列入。'
    : hasUndatedRecords
      ? '成交都在，部分日期待確認。'
      : '所有成交，一覽到底。'
  const aggregateQuality = auditDataDegraded ? 'degraded' : 'ok'
  const useOwnerLocalTradeLog = isOwnerPortfolio && hasLocalTradeLog
  const ownerListsSynced =
    isCanonicalCapture ||
    (listsSync.portfolioId === OWNER_PORTFOLIO_ID &&
      listsSync.status === 'synced' &&
      listsSync.lastSyncedAt != null &&
      !(listsSync.pendingCount > 0))
  const ownerListsUnsynced = useOwnerLocalTradeLog && !ownerListsSynced
  const realizedDegraded = useOwnerLocalTradeLog ? ownerListsUnsynced : auditDataDegraded
  const realizedQuality = realizedDegraded ? 'degraded' : 'ok'
  const ownerRealizedItems = useOwnerLocalTradeLog
    ? (Array.isArray(tradeLog) ? tradeLog : []).map((entry, idx) =>
        normalizeLogItem({
          trade: entry,
          source: 'trade-log',
          index: idx,
          mergeIndex: idx,
          undoneLoggedAts,
        })
      )
    : items
  useEffect(() => {
    liveRef.current = {
      normalizedPortfolioId,
      showHoldingsRows,
      holdings,
      displayHoldings,
      holdingsConfirmed,
      tradeLog,
      realizedDegraded,
      mounted: true,
    }
  })
  useEffect(
    () => () => {
      liveRef.current.mounted = false
    },
    []
  )
  const realizedPresentation = realizedDegraded
    ? {
        value: '—',
        sub: useOwnerLocalTradeLog ? '日誌還沒跟主機對完，先不加總' : '資料不完整，暫不加總',
        tone: '',
      }
    : summarizeRealized(useOwnerLocalTradeLog ? ownerRealizedItems : items)
  const buyCountLabel = auditDataDegraded ? `買 至少 ${buyCount}` : `買 ${buyCount}`
  const sellCountLabel = auditDataDegraded ? `賣 至少 ${sellCount}` : `賣 ${sellCount}`
  const normalizedQuery = query.trim().toLowerCase()
  const duplicateKeyCounts = useMemo(() => {
    const counts = new Map()
    for (const item of items) {
      if (item.kind === 'audit-event' || item.isUndone) continue
      const key = tradeDuplicateKey({
        date: item.dateFull,
        code: item.code,
        action: item.action === 'BUY' ? '買進' : item.action === 'SELL' ? '賣出' : item.action,
        qty: item.qty,
        price: item.price,
      })
      if (!key) continue
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    return counts
  }, [items])
  const filteredItems = items.filter((item) => {
    if (filter !== 'all' && item.actionFilter !== filter) return false
    if (normalizedQuery && !item.searchText.includes(normalizedQuery)) return false
    return true
  })
  const selectedCandidateId = selectedItemId || selectedLogId
  const selectedItem =
    filteredItems.find((item) => item.id === selectedCandidateId) || filteredItems[0] || null
  const shouldShowSkeleton = activeAuditStatus === 'loading' && !items.length && shouldFetchAudit
  const safeAuditErrorMessage = publicErrorMessage(auditPayload.error, '').trim()
  const activeVisibleCount = items.filter((item) => !isUndoExcludedItem(item)).length
  const logCountSuffix = resolveLogCountSuffix({
    visibleCount: activeVisibleCount,
    summary: activeVisibleCount === items.length ? activeAuditSummary : null,
    degraded: auditDataDegraded,
    hasMore: auditHasMore,
  })
  const syncPresentation = resolveSyncPresentation({
    status: activeAuditStatus,
    syncedAt: activeAuditSyncedAt,
    degraded: auditDataDegraded,
    visibleAuditCount: activeAuditEntries.length,
    hasMore: auditHasMore,
    isCanonicalCapture,
    hasPortfolio: Boolean(normalizedPortfolioId),
    isNonOwnerPortfolio,
  })

  const undoPreview = undoConfirm?.preview || null
  const undoPreviewRealized = useMemo(() => {
    if (!undoConfirm || undoCommitting) return null
    if (realizedDegraded) return { degraded: true, beforeRealized: null, afterRealized: null }
    const sourceItems = useOwnerLocalTradeLog
      ? (Array.isArray(tradeLog) ? tradeLog : []).map((entry, idx) =>
          normalizeLogItem({
            trade: entry,
            source: 'trade-log',
            index: idx,
            mergeIndex: idx,
            undoneLoggedAts: undoConfirm.undoneLoggedAts,
          })
        )
      : items
    return {
      degraded: false,
      beforeRealized: summarizeRealized(sourceItems),
      afterRealized: summarizeRealized(
        sourceItems.filter((item) => item.loggedAt !== undoConfirm.batchLoggedAt)
      ),
    }
  }, [undoConfirm, undoCommitting, realizedDegraded, useOwnerLocalTradeLog, tradeLog, items])

  const setUndo = (patch = {}, scope = undoScope) =>
    setUndoUi({ ...EMPTY_UNDO_UI, scope, ...patch })
  const liveFor = (pid) => {
    const live = liveRef.current
    return live.mounted && live.normalizedPortfolioId === pid && live.showHoldingsRows ? live : null
  }

  const handleCancelUndo = () => {
    if (undoCommittingRef.current) return
    undoRequestSeqRef.current += 1
    undoInFlightRef.current = false
    setUndo()
  }

  const handleOpenUndoConfirm = async () => {
    if (!canShowUndoControl || !latestUndoableBatch || undoBusy || undoInFlightRef.current) return
    const targetPid = normalizedPortfolioId
    const targetScope = undoScope
    const targetBatchLoggedAt = latestUndoableBatch.batchLoggedAt
    const requestSeq = ++undoRequestSeqRef.current
    setUndo({ busy: true }, targetScope)
    const auditResult = await fetchTradeAuditForUndo({ portfolioId: targetPid })
    if (undoRequestSeqRef.current !== requestSeq) return
    const live = liveFor(targetPid)
    if (!live) return
    if (!auditResult.ok) return setUndo({ rejectMessage: auditResult.message }, targetScope)
    const evaluation = evaluateTradeBatchUndo({
      portfolioId: targetPid,
      holdings: live.holdings,
      holdingsConfirmed: live.holdingsConfirmed,
      tradeLog: live.tradeLog,
      auditEntries: auditResult.entries,
    })
    if (!evaluation.ok) {
      if (evaluation.code === 'unseen_batch_in_audit') {
        clearSessionUndoBatchIfMatches(targetPid, targetBatchLoggedAt)
      }
      return setUndo({ rejectMessage: evaluation.reason }, targetScope)
    }
    const displayNames = new Map(
      (Array.isArray(live.displayHoldings) ? live.displayHoldings : []).map((row) => [
        String(row?.code || '')
          .trim()
          .toUpperCase(),
        row?.name,
      ])
    )
    const changes = evaluation.changes.map((change) => {
      const displayName = displayNames.get(
        String(change.code || '')
          .trim()
          .toUpperCase()
      )
      return displayName ? { ...change, name: String(displayName) } : change
    })
    setUndo(
      {
        confirm: {
          portfolioId: targetPid,
          batchLoggedAt: evaluation.batchLoggedAt,
          undoneLoggedAts: collectUndoneBatchLoggedAts(auditResult.entries),
          preview: {
            batchTradeCount: evaluation.entries.length,
            batchDate: evaluation.batchDate,
            changes,
          },
        },
      },
      targetScope
    )
  }

  const handleExecuteUndo = () => {
    if (!undoConfirm || undoBusy || undoInFlightRef.current) return
    const boundConfirm = undoConfirm
    const targetPid = boundConfirm.portfolioId
    const targetScope = undoScope
    const requestSeq = ++undoRequestSeqRef.current
    undoInFlightRef.current = true
    setUndo({ confirm: boundConfirm, busy: true }, targetScope)

    // M01: fetch audit and host holdings snapshot in parallel; zero `await` between arrival and
    // synchronous commit inside persistTradeUndo.
    fetchUndoConfirmSnapshot({ portfolioId: targetPid }).then((snapshot) => {
      if (undoRequestSeqRef.current !== requestSeq) return
      const live = liveFor(targetPid)
      if (!live) {
        undoInFlightRef.current = false
        return
      }
      if (!snapshot.ok) {
        undoInFlightRef.current = false
        setUndo({ rejectMessage: snapshot.message }, targetScope)
        return
      }
      const finishUndo = (patch, noticeMessage) => {
        if (undoRequestSeqRef.current !== requestSeq) return
        undoInFlightRef.current = false
        undoCommittingRef.current = false
        if (!liveRef.current.mounted || liveRef.current.normalizedPortfolioId !== targetPid) return
        setUndo(patch, targetScope)
        if (noticeMessage) {
          flashSaved?.(noticeMessage)
          setAuditReloadNonce((nonce) => nonce + 1)
        }
      }
      // Lock Cancel synchronously before persistTradeUndo commits local holdings and tradeLog.
      // Read the freshly synced localStorage tradeLog (not stale component props) with zero await.
      const syncedTradeLog = isHostSyncedPortfolio(targetPid)
        ? readMeLists().tradeLog
        : live.tradeLog
      undoCommittingRef.current = true
      setUndo({ confirm: boundConfirm, busy: true, committing: true }, targetScope)
      persistTradeUndo({
        portfolioId: targetPid,
        holdings: live.holdings,
        holdingsConfirmed: live.holdingsConfirmed,
        tradeLog: syncedTradeLog,
        auditEntries: snapshot.auditEntries,
        cloudHoldingsVersion: snapshot.cloudHoldingsVersion,
        expectedBatchLoggedAt: boundConfirm.batchLoggedAt,
        setHoldings,
        setTradeLog,
        disclaimerAckedAt,
      }).then(
        (result) => {
          const auditSuffix = result.auditSaved
            ? ''
            : result.auditTimedOut
              ? '（稽核紀錄尚未收到伺服器確認）'
              : '（稽核紀錄未寫入）'
          const noticeMessage = `已復原這 ${result.undoneCount} 筆成交${auditSuffix}。`
          finishUndo({ notice: noticeMessage }, noticeMessage)
        },
        (error) => {
          if (undoRequestSeqRef.current === requestSeq && error?.code === 'unseen_batch_in_audit') {
            clearSessionUndoBatchIfMatches(targetPid, boundConfirm.batchLoggedAt)
          }
          finishUndo({ rejectMessage: publicErrorMessage(error, '目前無法復原這一批。') })
        }
      )
    })
  }

  if (shouldShowSkeleton) {
    return <LogPanelSkeleton isMobile={isMobile} />
  }

  return (
    <section
      className="trade-log-canonical"
      data-testid="trade-log-panel"
      data-layout={isMobile ? 'mobile-single-column' : 'desktop-split'}
    >
      <div className="trade-log-shell">
        <header className="trade-log-hero">
          <div className="caps trade-log-kicker">交易日誌 · TradeLog{logCountSuffix}</div>
          <h2 className="trade-log-title">{heroTitle}</h2>
          <p className="trade-log-lead">
            交易日誌 + 後台 audit 合併。每筆可查 memo、解析來源、套用後部位。
          </p>
        </header>

        <ListsSyncNotice portfolioId={normalizedPortfolioId} isListEmpty={items.length === 0} />

        {canShowUndoControl &&
        (latestUndoableBatch ||
          showUndoUnavailableHint ||
          undoConfirm ||
          undoCommitting ||
          undoNotice ||
          undoRejectMessage) ? (
          <div className="trade-log-undo-bar" data-testid="trade-log-undo-bar">
            {latestUndoableBatch ? (
              <div className="trade-log-undo-bar-row">
                <span className="trade-log-undo-meta">
                  {`最新一批：${latestUndoableBatch.entries.length} 筆${
                    latestUndoableBatch.batchDate ? `（${latestUndoableBatch.batchDate}）` : ''
                  }`}
                </span>
                <button
                  type="button"
                  className="trade-log-undo-btn"
                  data-testid="trade-log-undo-button"
                  disabled={undoBusy}
                  onClick={() => void handleOpenUndoConfirm()}
                >
                  {undoBusy ? '讀取中…' : '復原這一批'}
                </button>
              </div>
            ) : showUndoUnavailableHint ? (
              <div className="trade-log-undo-meta" data-testid="trade-log-undo-unavailable">
                {UNDO_SESSION_ONLY_NOTICE}
              </div>
            ) : null}
            {undoNotice ? (
              <div
                className="trade-log-undo-notice"
                data-testid="trade-log-undo-notice"
                role="status"
              >
                {undoNotice}
              </div>
            ) : null}
            {undoRejectMessage && !undoConfirm ? (
              <div
                className="trade-log-undo-reason"
                data-testid="trade-log-undo-reason"
                role="alert"
              >
                {undoRejectMessage}
              </div>
            ) : null}
            {undoPreview ? (
              <div
                className="trade-log-undo-confirm"
                data-testid="trade-log-undo-confirm"
                role="dialog"
                aria-label="確認復原這一批成交"
              >
                <div className="trade-log-undo-confirm-title">
                  {`確認復原這 ${undoPreview.batchTradeCount} 筆成交${
                    undoPreview.batchDate ? `（${undoPreview.batchDate}）` : ''
                  }`}
                </div>
                {undoCommitting ? (
                  <div
                    className="trade-log-undo-committing"
                    data-testid="trade-log-undo-committing"
                  >
                    已寫入，正在等稽核紀錄確認
                  </div>
                ) : (
                  <>
                    {undoPreview.changes.length > 0 ? (
                      <div className="trade-log-undo-changes" data-testid="trade-log-undo-changes">
                        {undoPreview.changes.map((change) => (
                          <div key={change.code} className="trade-log-undo-change-row">
                            <span className="trade-log-undo-change-code">{`${change.code} ${change.name}`}</span>
                            <span className="trade-log-undo-change-val">{`股數 ${formatQty(change.beforeQty)} → ${formatQty(change.afterQty)}`}</span>
                            <span className="trade-log-undo-change-val">
                              {`成本 ${change.beforeCost == null ? '—' : formatPriceWithCurrency(change.beforeCost)} → ${change.afterCost == null ? '—' : formatPriceWithCurrency(change.afterCost)}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    <div className="trade-log-undo-pnl" data-testid="trade-log-undo-pnl">
                      {!undoPreviewRealized || undoPreviewRealized.degraded
                        ? '已實現損益：—'
                        : `已實現損益：${undoPreviewRealized.beforeRealized.value} → ${undoPreviewRealized.afterRealized.value}`}
                    </div>
                    {undoPreviewRealized &&
                    !undoPreviewRealized.degraded &&
                    undoPreviewRealized.beforeRealized.sub?.includes('沒有紀錄') ? (
                      <div
                        className="trade-log-undo-reason"
                        data-testid="trade-log-undo-missing-pnl"
                      >
                        {undoPreviewRealized.beforeRealized.sub}
                      </div>
                    ) : null}
                    <div className="trade-log-undo-meta" data-testid="trade-log-undo-offline-note">
                      {UNDO_OFFLINE_LIMITATION_NOTE}
                    </div>
                  </>
                )}
                <div className="trade-log-undo-confirm-actions">
                  <button
                    type="button"
                    className="trade-log-undo-confirm-btn"
                    data-testid="trade-log-undo-confirm-submit"
                    disabled={undoBusy}
                    onClick={handleExecuteUndo}
                  >
                    {undoBusy ? '復原中…' : '確認復原這一批'}
                  </button>
                  <button
                    type="button"
                    className="trade-log-undo-cancel-btn"
                    data-testid="trade-log-undo-confirm-cancel"
                    disabled={undoCommitting}
                    onClick={handleCancelUndo}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="trade-log-stat-grid" aria-label="交易日誌統計">
          <StatCell
            label="今年總筆數"
            value={formatCountForCoverage(yearTotal, yearTotalStatus)}
            sub={yearCountSub}
            quality={yearTotalStatus}
          />
          <StatCell
            label="本月"
            value={formatCountForCoverage(monthTotal, monthTotalStatus)}
            sub={monthDeltaText}
            quality={monthTotalStatus}
          />
          <StatCell
            label="累積實現損益"
            value={realizedPresentation.value}
            sub={realizedPresentation.sub}
            tone={realizedPresentation.tone}
            quality={realizedQuality}
          />
          {showHoldingsRows ? (
            <StatCell
              label="後台同步"
              value={syncPresentation.value}
              sub={syncPresentation.sub}
              quality={syncPresentation.quality}
            />
          ) : null}
        </div>

        {auditDataDegraded ? (
          <SoftStateMessage state="degraded" testId="trade-log-degraded">
            {auditHasMore
              ? useOwnerLocalTradeLog && !ownerListsUnsynced
                ? `目前只列最近 ${activeAuditEntries.length} 批後台紀錄。更早紀錄尚未列入，標示「至少」的筆數不是完整統計；累積實現損益依完整交易日誌計算。`
                : useOwnerLocalTradeLog
                  ? `目前只列最近 ${activeAuditEntries.length} 批後台紀錄。更早紀錄尚未列入，標示「至少」的筆數不是完整統計；日誌還沒跟主機對完，累積損益先不加總。`
                  : `目前只載入最近 ${activeAuditEntries.length} 筆後台紀錄。更早紀錄尚未計入，標示「至少」的筆數不是完整統計，累積損益暫不加總。`
              : useOwnerLocalTradeLog
                ? ownerListsUnsynced
                  ? '後台紀錄目前只讀到一部分。標示「至少」的筆數不是完整統計；日誌還沒跟主機對完，累積損益先不加總。'
                  : '後台紀錄目前只讀到一部分。標示「至少」的筆數不是完整統計；累積實現損益依完整交易日誌計算。'
                : '後台紀錄目前只讀到一部分。標示「至少」的筆數不是完整統計，累積損益暫不加總。'}
          </SoftStateMessage>
        ) : null}
        {hasUndatedRecords ? (
          <SoftStateMessage state="degraded" testId="trade-log-date-warning">
            {`有 ${undatedCount} 筆成交日期不明，暫未計入年度與月份統計。`}
          </SoftStateMessage>
        ) : null}

        {unlistedAuditTradeCount > 0 ? (
          <SoftStateMessage state="degraded" testId="trade-log-unlisted-audit">
            {`後台另有 ${auditDataDegraded ? '至少 ' : ''}${unlistedAuditTradeCount} 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。`}
          </SoftStateMessage>
        ) : null}

        {!showHoldingsRows ? (
          <div
            className="trade-log-empty"
            data-testid="trade-log-aggregate-only-notice"
            role="status"
          >
            這個組合只看合計，不列逐筆個股交易明細。
          </div>
        ) : (
          <>
            <div className="trade-log-controls" data-testid="trade-log-filters">
              <div className="tabs trade-log-tabs" role="tablist" aria-label="交易動作">
                {[
                  ['all', '全部'],
                  ['buy', buyCountLabel],
                  ['sell', sellCountLabel],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    className={`tab ${filter === key ? 'active' : ''}`}
                    aria-selected={filter === key}
                    data-count-quality={key === 'all' ? 'ok' : aggregateQuality}
                    data-testid={`trade-log-filter-${key}`}
                    onClick={() => setFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                className="trade-log-search"
                data-testid="trade-log-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜尋代號 / 名稱"
              />
            </div>

            {activeAuditStatus === 'error' ? (
              <div className="trade-log-warning">
                {isNonOwnerPortfolio ? (
                  '這個組合的日誌只留在這台。'
                ) : (
                  <>
                    交易稽核暫時讀不到，先用本機日誌撐住畫面。
                    {safeAuditErrorMessage ? ` ${safeAuditErrorMessage}` : ''}
                  </>
                )}
              </div>
            ) : null}

            {items.length === 0 ? (
              <div className="trade-log-empty" data-testid="trade-log-empty">
                還沒有交易紀錄
              </div>
            ) : (
              <div className="trade-log-layout" data-testid="trade-log-layout">
                <div className="trade-log-list" data-testid="trade-log-list">
                  {filteredItems.length > 0 ? (
                    filteredItems.map((item) => {
                      const dupKey =
                        item.kind === 'audit-event' || item.isUndone
                          ? ''
                          : tradeDuplicateKey({
                              date: item.dateFull,
                              code: item.code,
                              action:
                                item.action === 'BUY'
                                  ? '買進'
                                  : item.action === 'SELL'
                                    ? '賣出'
                                    : item.action,
                              qty: item.qty,
                              price: item.price,
                            })
                      return (
                        <LogRow
                          key={item.id}
                          item={item}
                          active={selectedItem?.id === item.id}
                          onSelect={setSelectedItemId}
                          possibleDuplicate={Boolean(
                            dupKey && (duplicateKeyCounts.get(dupKey) || 0) > 1
                          )}
                        />
                      )
                    })
                  ) : (
                    <div className="trade-log-filter-empty" data-testid="trade-log-filter-empty">
                      篩出來是空的，換個關鍵字試試。
                    </div>
                  )}
                </div>
                {selectedItem ? <LogDetail item={selectedItem} /> : null}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}

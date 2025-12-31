/**
 * Event tracking utilities
 *
 * Handles event normalization, status transitions, and review workflows.
 */

import { EVENT_HISTORY_LIMIT, CLOSED_EVENT_STATUSES } from '../constants.js'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'
import { todayStorageDate } from './datetime.js'
import {
  buildEventStockDescriptors as buildEventStockDescriptorsCore,
  inferEventActual as inferEventActualCore,
  normalizeEventDirectionLabel,
  normalizeEventRecord as normalizeEventRecordCore,
  normalizeEventStockOutcome,
  normalizeNewsEvents as normalizeNewsEventsCore,
} from './eventUtils.js'

export { normalizeEventStockOutcome }

// ── Event status helpers ──────────────────────────────────────────────

/**
 * Check if an event is closed
 */
export function isClosedEvent(event) {
  if (!event || typeof event !== 'object') return false
  return CLOSED_EVENT_STATUSES.has(event.status)
}

/**
 * Normalize event outcome label
 */
export function normalizeEventOutcomeLabel(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return ['supported', 'contradicted', 'mixed', 'inconclusive'].includes(normalized)
    ? normalized
    : 'inconclusive'
}

/**
 * Infer event actual outcome from price data
 */
export function inferEventActual(priceAtEvent, priceAtExit) {
  return inferEventActualCore(priceAtEvent, priceAtExit)
}

/**
 * Calculate average price from a price record
 */
export function averagePriceRecord(priceRecord) {
  if (!priceRecord || typeof priceRecord !== 'object') return null
  // Audit Phase 1.5 R4 (Codex R3 P2) — mirror of eventUtils.js fix.
  // `Number(true) === 1` was finite > 0 → accepted as fake price.
  const prices = Object.values(priceRecord)
    .map((v) => toNullableNumber(v))
    .filter((v) => v != null && v > 0)
  if (prices.length === 0) return null
  return prices.reduce((sum, v) => sum + v, 0) / prices.length
}

/**
 * Infer event stock outcomes for multi-stock events
 */
export function inferEventStockOutcomes(priceAtEvent, priceAtExit) {
  if (!priceAtEvent || !priceAtExit) return []
  const codes = new Set([...Object.keys(priceAtEvent), ...Object.keys(priceAtExit)])
  return Array.from(codes).map((code) => {
    // Audit Phase 1.5 R6 (Codex R5 P3) — bare `entry / exit` with
    // `if (!entry || !exit)` accepted boolean `true` as truthy 1,
    // produced fake `neutral` outcome. Route through canonical helper
    // so booleans + null + invalid strings collapse to null.
    const entry = toNullableNumber(priceAtEvent[code])
    const exit = toNullableNumber(priceAtExit[code])
    if (entry == null || entry <= 0 || exit == null || exit <= 0) {
      return { code, outcome: 'inconclusive', changePct: null }
    }
    const pct = (exit / entry - 1) * 100
    let outcome = 'inconclusive'
    if (Math.abs(pct) <= 1) outcome = 'neutral'
    else outcome = pct > 0 ? 'up' : 'down'
    return { code, outcome, changePct: Math.round(pct * 100) / 100 }
  })
}

/**
 * Append price history record
 */
export function appendPriceHistory(history, date, prices) {
  const next = Array.isArray(history) ? [...history] : []
  const idx = next.findIndex((item) => item?.date === date)
  const record = { date, prices }
  if (idx >= 0) next[idx] = record
  else next.push(record)
  return next.slice(-EVENT_HISTORY_LIMIT)
}

/**
 * Normalize price record
 */
export function normalizePriceRecord(value, _event) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const normalized = {}
  for (const [code, price] of Object.entries(value)) {
    // Audit Phase 1.5 R2 (Codex R1 P1) — bare `Number(price)` accepted
    // boolean `true → 1`. Helper rejects booleans + null/empty.
    const num = toNullableNumber(price)
    if (num != null && num > 0) {
      normalized[code] = num
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

/**
 * Normalize price history
 */
export function normalizePriceHistory(value, event) {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const date = String(item.date || '').trim() || null
      const prices = normalizePriceRecord(item.prices, event)
      if (!date || !prices) return null
      return { date, prices }
    })
    .filter(Boolean)
    .slice(-EVENT_HISTORY_LIMIT)
}

/**
 * Parse event stock descriptor
 */
export function parseEventStockDescriptor(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const code = String(value.code || '').trim()
    const name = String(value.name || '').trim()
    if (!code) return null
    return { code, name: name || code }
  }

  const raw = String(value || '').trim()
  if (!raw) return null
  const code = raw.match(/\d{4,6}[A-Z]?L?/i)?.[0] || ''
  if (!code) return null
  const name = raw
    .replace(code, ' ')
    .replace(/[()（）-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { code, name: name || code }
}

/**
 * Build event stock descriptors from every supported event stock field.
 */
export function buildEventStockDescriptors(event) {
  return buildEventStockDescriptorsCore(event)
}

/**
 * Build event stock outcomes array
 */
export function buildEventStockOutcomes(event) {
  if (!event || typeof event !== 'object') return []

  const descriptors = buildEventStockDescriptors(event)
  if (descriptors.length === 0) return []

  return descriptors
    .map(({ code, name }) => {
      // Audit Phase 1.5 R6 (Codex R5 P2) — mirror of eventUtils fix at
      // line 327. Bare `Number(true) === 1` was accepted, fabricated
      // `neutral` outcome from boolean prices. Canonical helper.
      const entryPrice = toNullableNumber(event?.priceAtEvent?.[code])
      const exitPrice = toNullableNumber(event?.priceAtExit?.[code])
      const actual =
        inferEventActual(
          entryPrice != null && entryPrice > 0 ? { [code]: entryPrice } : null,
          exitPrice != null && exitPrice > 0 ? { [code]: exitPrice } : null
        ) || (descriptors.length === 1 ? normalizeEventDirectionLabel(event?.actual) : null)

      const changePct =
        entryPrice != null && entryPrice > 0 && exitPrice != null && exitPrice > 0
          ? (exitPrice / entryPrice - 1) * 100
          : null

      const predicted = normalizeEventDirectionLabel(event?.pred)
      let outcomeLabel = 'inconclusive'

      if (predicted && actual) {
        if (predicted === actual) outcomeLabel = 'supported'
        else if (actual === 'neutral' || predicted === 'neutral') outcomeLabel = 'mixed'
        else outcomeLabel = 'contradicted'
      }

      const thesisHeld =
        outcomeLabel === 'supported' ? true : outcomeLabel === 'contradicted' ? false : null

      const roundedChangePct = roundForSignedDisplay(changePct, 1)
      const autoNote =
        roundedChangePct != null
          ? `${name} 事件價 ${entryPrice.toFixed(1)} → 結案 ${exitPrice.toFixed(1)}（${roundedChangePct >= 0 ? '+' : ''}${roundedChangePct.toFixed(1)}%）`
          : event?.actualNote || ''

      return normalizeEventStockOutcome(
        {
          code,
          name,
          predicted,
          actual,
          priceAtEvent: entryPrice,
          priceAtExit: exitPrice,
          changePct,
          thesisHeld,
          outcomeLabel,
          note: autoNote,
        },
        event
      )
    })
    .filter(Boolean)
}

/**
 * Format event stock outcome as a line of text
 */
export function formatEventStockOutcomeLine(outcome) {
  if (!outcome) return ''
  const actualLabel =
    outcome.actual === 'up'
      ? '上漲'
      : outcome.actual === 'down'
        ? '下跌'
        : outcome.actual === 'neutral'
          ? '中性'
          : '未明'
  const verdict =
    outcome.outcomeLabel === 'supported'
      ? '支持原判斷'
      : outcome.outcomeLabel === 'contradicted'
        ? '與原判斷相反'
        : outcome.outcomeLabel === 'mixed'
          ? '部分支持'
          : '暫無定論'
  // Audit Phase 1.5 (Qwen R7-F2) — Number.isFinite(Number(false)) is
  // true, so the original guard fabricated "+0.0%". Route through the
  // shared helper so boolean/null/empty/dash all collapse to "omit".
  const pctValue = toNullableNumber(outcome.changePct)
  const roundedPctValue = roundForSignedDisplay(pctValue, 1)
  const pct =
    roundedPctValue != null
      ? `（${roundedPctValue >= 0 ? '+' : ''}${roundedPctValue.toFixed(1)}%）`
      : ''
  return `${outcome.name}：${actualLabel}${pct} · ${verdict}`
}

/**
 * Normalize event record
 */
export function normalizeEventRecord(event) {
  return normalizeEventRecordCore(event)
}

/**
 * Normalize multiple news events
 */
export function normalizeNewsEvents(items) {
  return normalizeNewsEventsCore(items)
}

/**
 * Transition event to a new status
 */
export function transitionEventStatus(event, newStatus, updates = {}) {
  if (!event || typeof event !== 'object') return null

  const normalized = normalizeEventRecord(event)
  if (!normalized) return null

  const next = { ...normalized, ...updates }

  if (newStatus === 'tracking' && normalized.status === 'pending') {
    next.status = 'tracking'
    next.trackingStart = updates.trackingStart || normalized.eventDate || todayStorageDate()
  }

  if (newStatus === 'closed' && normalized.status !== 'closed') {
    next.status = 'closed'
    next.exitDate = updates.exitDate || todayStorageDate()
    next.reviewDate = updates.reviewDate || todayStorageDate()
  }

  return normalizeEventRecord(next)
}

// Phase 4B R2 (Qwen R1 P0) — local `todayStorageDate` was a broken
// stub that self-recursed after the sweep replaced its UTC-slice body
// with a call to itself. Deleted: now imports the canonical Taipei-aware
// version from `./datetime.js` (line 9 above).

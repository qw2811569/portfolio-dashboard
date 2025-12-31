// @ts-check
/**
 * Phase 4A · daily ritual 3-state shared helpers
 *
 * 3 個 state file 各自定義數字 coercer / `normalizeText` /
 * `formatDateShort` / `formatStatusStamp` — Codex audit 找出 silent
 * drift（READY 多了 `%` parse · WAITING/PARTIAL 沒有 · 都不拒
 * boolean）+ duplication（normalizeText / formatDateShort byte-identical）。
 * 此 module 集中 helpers + 統一導入 canonical numericUtils。
 */

import { toNullableNumber, parseNullablePercent } from './numericUtils.js'
import { RITUAL_STATE_LABELS } from './dailyRitualCopy.js'

export { toNullableNumber, parseNullablePercent }

/**
 * Trim string, treat null/undefined as empty. Phase 4A R4 (Codex R3
 * coverage #4) — explicitly reject object/array values so they never
 * leak `'[object Object]'` or stringified array contents into visible
 * UI copy. API contract for ritual text fields is `string | null`; any
 * object is an upstream contract violation and should render as empty
 * (which surfaces the bug at the source rather than masking it).
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeRitualText(value) {
  if (value && typeof value === 'object') return ''
  return String(value || '').trim()
}

/**
 * READY-specific confidence parser. Thin wrapper around canonical
 * `parseNullablePercent` (Phase 4A R2 — Codex R1 pushback: the percent
 * primitive belongs in `numericUtils.js` so EventsTimeline / Header /
 * stock cards can share). Kept here as a named export so confidence
 * call sites read self-documenting.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseConfidencePct(value) {
  return parseNullablePercent(value)
}

/**
 * Format `YYYY/MM/DD` → `M/D` (strip year + leading zero). PARTIAL +
 * READY 原本各自寫一份 byte-identical · 此處集中。
 *
 * @param {unknown} value
 * @returns {string}
 */
export function formatRitualDateShort(value) {
  const raw = normalizeRitualText(value)
  if (!raw) return ''
  // Phase 4A R2 (Qwen R1 F-3) — strip ISO time portion `T16:00:00Z`
  // before slicing year. Pre-R2 the suffix leaked into UI as
  // `4/28T16:00:00Z` whenever upstream sent ISO dates.
  return raw
    .replace(/T.*$/, '')
    .replace(/^(\d{4})[/-]/, '')
    .replace(/-/g, '/')
    .replace(/^0/, '')
    .replace(/\/0/g, '/')
}

/**
 * Build status pill text. 3 state file 原本各自 inline `WAITING ·`
 * / `PARTIAL ·` / `READY ·` prefix · 此處集中 + 用 shared
 * `RITUAL_STATE_LABELS` enum。
 *
 * @param {'waiting' | 'partial' | 'ready'} state
 * @param {string} stamp — 已 formatted date/time tail (e.g. `4/28 13:36`)
 * @returns {string}
 */
export function buildRitualStatusStamp(state, stamp) {
  const meta = RITUAL_STATE_LABELS[state]
  const prefix = meta?.english || String(state || '').toUpperCase()
  const tail = normalizeRitualText(stamp) || '—'
  return `${prefix} · ${tail}`
}

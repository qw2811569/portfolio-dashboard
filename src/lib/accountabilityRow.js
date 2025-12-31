// @ts-check
/**
 * Phase 4A · accountability row shared normalizer
 *
 * Pre-Phase-4A WAITING + PARTIAL 各自寫 `normalizeAssessmentRow` /
 * `normalizeAccountabilityRow` · Codex+Qwen audit 找出 3 個 drift:
 *  1. WAITING 用 `outcome` field · PARTIAL 用 `result` field
 *  2. WAITING 有 `pct` + 多 `code`/`name`，PARTIAL 沒有
 *  3. **WAITING 的 hit detection 沒看 `mark` 欄位 · PARTIAL 看**
 *     → 同樣 data 在 WAITING 漏 hit / PARTIAL 計 hit · 數字 drift
 *
 * Phase 4A R2 (Codex R1 P1) — Phase 4A R1 一開始把兩個 normalizer 直
 * 接合成單一 superset · Codex 指 PARTIAL 的 `title` fallback +
 * `result` precedence 都被覆蓋掉 (real regression)。改回 state-specific
 * normalizer · 共用 hit / pct / summarize 工具 + shared fallback copy。
 */

import {
  formatRitualDateShort,
  normalizeRitualText,
  parseNullablePercent,
} from './dailyRitualHelpers.js'
import { ACCOUNTABILITY_FALLBACKS } from './dailyRitualCopy.js'
import { formatSignedPct } from './dailyReportHelpers.js'

/**
 * Unified hit resolver — 把 WAITING + PARTIAL 各自支援的欄位全合一。
 * Pre-Phase-4A 的 `mark: '✓'` row 只在 PARTIAL 計 hit (WAITING 漏)，
 * 造成同樣 input 的 hit count drift。Phase 4A R2 — 同 helper 被
 * `dashboardWeeklyHitRate.scoreEntry` 取用 · 確保 dashboard 計分跟
 * UI row 顯示用同一 truth。
 *
 * @param {unknown} item
 * @returns {boolean | null}
 */
export function resolveAccountabilityHit(item) {
  if (!item || typeof item !== 'object') return null
  const record = /** @type {Record<string, any>} */ (item)
  // Phase 4A R4 (Codex R3 conflict-policy fix) — `correct` is the
  // canonical AI-emitted hit signal. Pre-R4 the resolver checked all
  // positive aliases first, so `{ correct: false, hit: true }` scored
  // as a hit (alias-true overrode canonical-false). R4 short-circuits
  // on `correct` when present, only falling through to UI/legacy
  // aliases when `correct` is null/undefined.
  if (record.correct === true) return true
  if (record.correct === false) return false
  if (record.hit === true || record.isHit === true) return true
  if (record.hit === false || record.isHit === false) return false
  if (record.check_or_x === '✓' || record.check === '✓' || record.mark === '✓') return true
  if (record.check_or_x === '✗' || record.check === '✗' || record.mark === '✗') return false
  return null
}

/**
 * Format pct value (`+1.23%` / `-0.45%` / `—`). Phase 4A R3 (Codex R2
 * P1) — `parseNullablePercent` is the sole numeric resolver. R2 fell
 * back to `toNullableNumber(value)` after a `null` rejection, which
 * silently reopened the array trap (`Number([])===0` /
 * `Number([85])===85`) for malformed API rows. R3 drops that fallback
 * — `parseNullablePercent` already routes raw numerics through
 * `toNullableNumber` internally, so the rejection path now correctly
 * yields `'—'` for arrays / booleans / NaN.
 *
 * @param {unknown} value
 * @returns {string}
 */
function formatPct(value) {
  return formatSignedPct(parseNullablePercent(value))
}

/**
 * WAITING-style accountability row. Mental model:「昨日對今日的判斷
 * 在今日收盤後驗證」. Fields lean intraday — `today_outcome` /
 * `today_pct` outrank `result` / `actual`. Includes `code` + `name`
 * because WAITING surfaces show per-stock breakdown.
 *
 * @typedef {object} WaitingAccountabilityRow
 * @property {string} date
 * @property {string} code
 * @property {string} name
 * @property {string} judgment
 * @property {string} outcome
 * @property {string} pct
 * @property {boolean | null} hit
 *
 * @param {unknown} item
 * @returns {WaitingAccountabilityRow}
 */
export function normalizeWaitingAccountabilityRow(item) {
  const record = item && typeof item === 'object' ? /** @type {Record<string, any>} */ (item) : {}
  const code = normalizeRitualText(
    record.code || record.stockCode || record.ticker || record.symbol
  )
  const name = normalizeRitualText(record.name || record.stockName || record.title)
  const judgment = normalizeRitualText(
    record.judgment || record.claim || record.call || record.assessment || record.summary
  )
  const outcome = normalizeRitualText(
    record.today_outcome || record.todayOutcome || record.outcome || record.cite || record.result
  )
  return {
    date: formatRitualDateShort(record.date || record.marketDate || record.day) || '—',
    code: code || '—',
    name: name || '—',
    judgment: judgment || ACCOUNTABILITY_FALLBACKS.judgment,
    outcome: outcome || ACCOUNTABILITY_FALLBACKS.outcomeWaiting,
    pct: formatPct(
      record.today_pct ?? record.todayPct ?? record.actual ?? record.changePct ?? record.pct
    ),
    hit: resolveAccountabilityHit(record),
  }
}

/**
 * PARTIAL-style accountability row. Mental model:「本週逐日課責」.
 * Fields lean retrospective — `result` outranks `today_outcome`
 * because the week's settlement matters more than intraday tape.
 * Judgment falls back to `summary || title` (Codex R1 P1: PARTIAL
 * title-only rows in production rely on this fallback or render as
 * `尚無判斷文字`).
 *
 * @typedef {object} PartialAccountabilityRow
 * @property {string} date
 * @property {string} judgment
 * @property {string} result
 * @property {boolean | null} hit
 *
 * @param {unknown} item
 * @returns {PartialAccountabilityRow}
 */
export function normalizePartialAccountabilityRow(item) {
  const record = item && typeof item === 'object' ? /** @type {Record<string, any>} */ (item) : {}
  const judgment =
    normalizeRitualText(record.judgment || record.claim || record.call || record.assessment) ||
    normalizeRitualText(record.summary || record.title) ||
    ACCOUNTABILITY_FALLBACKS.judgment
  const result =
    normalizeRitualText(
      record.result ||
        record.outcome ||
        record.today_outcome ||
        record.todayOutcome ||
        record.actual ||
        record.cite
    ) || ACCOUNTABILITY_FALLBACKS.resultPartial
  return {
    date: formatRitualDateShort(record.date || record.marketDate || record.day) || '—',
    judgment,
    result,
    hit: resolveAccountabilityHit(record),
  }
}

/**
 * Summarize hit/miss/total. Hit + miss = scored; unscored excluded
 * from total per `dashboardWeeklyHitRate.scoreEntry` convention.
 *
 * @param {Array<unknown>} rows
 * @returns {{ hits: number, misses: number, total: number }}
 */
export function summarizeAccountability(rows) {
  const list = Array.isArray(rows) ? rows : []
  let hits = 0
  let misses = 0
  for (const row of list) {
    const hit = resolveAccountabilityHit(row)
    if (hit === true) hits += 1
    else if (hit === false) misses += 1
  }
  return { hits, misses, total: hits + misses }
}

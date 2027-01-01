// @ts-check

/**
 * Audit Phase 1 R2 (Qwen R1 nit) — shared `toNullableNumber` previously
 * duplicated in `dossierUtils.js`, `finmindFundamentalsMapper.js`, and
 * `api/finmind.js`. Extracted here as the canonical environment-neutral
 * definition used by both browser-side adapters and Node API handlers.
 *
 * Preserves `null` for fields where missing data is semantically
 * distinct from a real zero. The `Number(null) === 0` trap shipped 5x
 * per memory `feedback_number_null_zero_trap`; this helper stops the
 * coercion at module-boundary normalizers so downstream consumers can
 * distinguish "no data" from "real zero".
 *
 * Audit Phase 1 R4 (Codex R3 P1) — reject boolean inputs explicitly.
 * `Number(false) === 0` and `Number(true) === 1` are finite, so the
 * naive `Number.isFinite(Number(x))` guard silently accepted booleans
 * as legitimate numerics and fabricated `0` / `1`. API data for
 * numeric fields (price close, revenue YoY, fundamentals) is never
 * supposed to arrive as boolean, so rejecting these is a tightening,
 * not a behavior change for the realistic input set.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function toNullableNumber(value) {
  // 2026-06-02 W1-D-sign R2 · per Codex hostile review (codex-review-pr326-pr327-report.md §327 A2):
  // Reject arrays / objects / Symbol / Date before Number() coerce.
  // Pre-R2 only null/boolean were rejected, leaving `Number([85]) === 85`,
  // `Number(new Date()) === <timestamp>`, `Number({valueOf: () => 5}) === 5`
  // routing garbage values to downstream formatters (`formatSignedMoney`,
  // `formatSignedPct` in holdingsGlanceMetrics still call through this).
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '' || trimmed === '-' || trimmed === 'N/A') return null
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }
  // typeof value === 'number'
  return Number.isFinite(value) ? value : null
}

const FORMATTED_NUMBER_PATTERN = /^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)$/

/** @param {string} raw */
function normalizeFullwidthNumberText(raw) {
  return raw
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\uFF0C/g, ',')
    .replace(/\uFF0E/g, '.')
    .replace(/\uFF0B/g, '+')
    .replace(/\uFF0D/g, '-')
}

/**
 * Parse numbers carrying ASCII/fullwidth digits and valid thousand-separator commas
 * (`1,000`, `１０００`, `１，０８０．５`). Rejects booleans, objects, arrays, null,
 * empty strings, dashes, percents (`12%`), malformed commas (`1,2`, `1,,000`),
 * NaN, and Infinity by returning `null`. Delegates to `toNullableNumber` (zero raw `Number()`).
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseFormattedNumber(value) {
  if (typeof value === 'number') return toNullableNumber(value)
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const normalized = normalizeFullwidthNumberText(trimmed)
  if (!FORMATTED_NUMBER_PATTERN.test(normalized)) return null
  return toNullableNumber(normalized.replace(/,/g, ''))
}

/**
 * Parse a non-negative count (supports formatted numbers like `1,234` and fullwidth digits,
 * preserves genuine `0`, returns `null` for null/undefined/empty/dash/percent/negative/unreadable).
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseNonNegativeCount(value) {
  const parsed = parseFormattedNumber(value)
  if (parsed == null || !Number.isSafeInteger(parsed) || parsed < 0) return null
  return parsed
}

/**
 * Audit Phase 1 R4 (Codex R3 P1) — exported boolean-checking predicate
 * for downstream code that needs to filter array rows or guard inline
 * coercions. Returns `true` ONLY when `value` represents a real,
 * usable numeric (not boolean, not null, not empty string, not
 * dash/N-A, not NaN/Infinity). Equivalent to `toNullableNumber(value)
 * !== null` but reads better at call sites.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUsableNumeric(value) {
  return toNullableNumber(value) !== null
}

/**
 * Convert a truthy/falsy value into an explicit comparator key.
 *
 * This is intentionally not a numeric parser: callers use it only when a boolean ordering
 * dimension must participate in subtraction-based sort comparators. Naming the conversion keeps
 * it out of the nullable-number extraction family (an inline boolean-to-number coercion is too
 * easy to mistake for boundary parsing during audits).
 *
 * @param {unknown} value
 * @returns {0 | 1}
 */
export function booleanSortKey(value) {
  return value ? 1 : 0
}

/**
 * Round a finite numeric value to `digits` decimal places using half-toward-+Infinity
 * (matching `Math.round` and persisted `roundReturnPct`).
 *
 * When `digits === 0` (whole-NTD P&L/value), prices have at most 2dp and average costs have at most
 * 4dp, so any true amount not landing on an exact half-yuan is at least `1e-4` away from `floor + 0.5`;
 * anything within `1e-6` of `floor + 0.5` is IEEE-754 noise (e.g. `7.4999999999999964 → 7.5 → 8`)
 * and snaps to `floor + 1`.
 *
 * When `digits > 0` (e.g. 1dp/2dp return % or realized P&L), the minimum spacing from a half-unit
 * for a ratio is `1 / (2 * costUnits)`: even at NT$10,000 cost with 3 decimal places (`1e7` units),
 * that spacing is `5e-8`, far above `1e-9`. Anything within `1e-9` of `floor + 0.5` is IEEE-754
 * division noise (e.g. `0.7499999999999929% → 0.75% → 0.8%`) and snaps to `floor + 1`.
 * Never uses `toPrecision` so large NTD amounts never lose precision.
 * Normalizes `-0` to `0`. Use ONLY at final output boundaries, never during intermediate summation.
 *
 * @param {unknown} value
 * @param {number} [digits=0]
 * @returns {number | null}
 */
export function roundDecimal(value, digits = 0) {
  const number = toNullableNumber(value)
  if (number == null) return null
  const factor = 10 ** digits
  const scaled = number * factor
  // 整數元最小間距為 1e-4（離半元 1e-6 以內只會是浮點誤差）；
  // 百分比一格的最小間距是 1 / (2 * 成本的最小單位數)，成本一萬元三位小數時約 5e-8，
  // 遠大於 1e-9，因此離半格 1e-9 以內只會是浮點誤差，直接視為剛好半格向上進位。
  const floor = Math.floor(scaled)
  const tolerance = digits === 0 ? 1e-6 : 1e-9
  const roundedInt = Math.abs(scaled - (floor + 0.5)) < tolerance ? floor + 1 : Math.round(scaled)
  const rounded = digits === 0 ? roundedInt : roundedInt / factor
  return rounded === 0 ? 0 : rounded
}

/**
 * SCAN-R4 signed-zero root cause: signed percent/money formatters that pick the +/− sign from the RAW
 * value BEFORE rounding to display precision render a misleading "-0.0%" / "−0.0% 低於成本" / "-$0" for a
 * fractionally-negative input that rounds to zero (e.g. -0.02 at 1dp). Delegates directly to
 * `roundDecimal` so every display surface (tables, glance rows, summaries, HTML, PDF) shares the
 * exact same half-toward-+Infinity rounding and `-0 → 0` normalization as persisted metrics.
 *
 * @param {unknown} value
 * @param {number} [digits=1]
 * @returns {number | null}
 */
export function roundForSignedDisplay(value, digits = 1) {
  return roundDecimal(value, digits)
}

/**
 * Audit Phase 4A R2 (Codex R1 P1 + Qwen R1 F-2) — parse a nullable
 * percent-like number from string inputs (`'85%'`, `'+1.2%'`,
 * `' 5.4% '`) or raw numerics (`85`, `0.85`). Returns the numeric
 * portion without the `%` suffix; the caller decides whether the
 * scale is 0-1 or 0-100. Rejects arrays, booleans, null, empty
 * string, dash, `N/A`, `NaN`, `Infinity`, and `'85%%'` style
 * doubled-percent garbage. Domain-neutral so callers in accountability
 * rows / confidence chips / EventsTimeline can all share one parser.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
export function parseNullablePercent(value) {
  if (Array.isArray(value)) return null
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (trimmed === '') return null
    if (trimmed.endsWith('%')) {
      const stripped = trimmed.slice(0, -1).trim()
      if (stripped === '' || stripped.endsWith('%')) return null
      const parsed = Number(stripped)
      return Number.isFinite(parsed) ? parsed : null
    }
  }
  return toNullableNumber(value)
}

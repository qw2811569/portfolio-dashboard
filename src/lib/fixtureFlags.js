// @ts-check
/**
 * Fixture flag parser (B-031, full-sweep 2026-05-25).
 *
 * Centralizes the URL ?accuracyGate=… / ?morningNote=… / ?viewMode=…
 * deep-link query flags so that:
 *
 *   1. QA / screenshot capture has a single source of truth for the
 *      legal values + their normalized form.
 *   2. Consumers (resolver helpers, e2e tests, deterministic fixtures)
 *      share the same parser instead of re-implementing
 *      `searchParams.get(...)` + ad-hoc normalization.
 *   3. The cross-route param-strip logic in `useAppShellUiState.js`
 *      can import a single list of "fixture-only" keys.
 *
 * Wire-up policy: a flag has effect only when at least one consumer
 * imports `getFixtureFlag` and threads the override into its
 * resolver. This module is intentionally side-effect-free — adding a
 * flag here does NOT change behavior until a consumer opts in.
 *
 * Priority order (per FIX-PLAN-COMPLETE §5 specific scrutiny):
 *   1. accuracyGate — unblocks B-019 + AccuracyGate variants QA
 *   2. morningNote  — unblocks B-014 design / dashboard variants
 *   3. viewMode     — unblocks B-019 + B-022 insider QA
 */

/**
 * Legal `accuracyGate` values.
 *
 * - `'hard'`  → force the strict accuracy gate (e.g. insider-compliance)
 * - `'soft'`  → force the warning-only gate
 * - `'off'`   → force the gate-disabled / passthrough state
 * - `null`    → no override; resolver runs natural classification
 */
export const ACCURACY_GATE_VALUES = Object.freeze(/** @type {const} */ (['hard', 'soft', 'off']))

/**
 * Legal `morningNote` values.
 *
 * - `'demo'`  → render a deterministic populated demo morning note
 * - `'empty'` → render the empty-state branch
 * - `'off'`   → hide MorningNoteSection entirely
 * - `null`    → no override; consume the real payload
 */
export const MORNING_NOTE_VALUES = Object.freeze(/** @type {const} */ (['demo', 'empty', 'off']))

/**
 * Legal `viewMode` values mirror the existing `viewModeContract` keys.
 *
 * - `'insider'` → alias for `insider-compressed`
 * - `'retail'`
 * - `'owner'`
 * - `null` → no override
 */
export const VIEW_MODE_VALUES = Object.freeze(/** @type {const} */ (['insider', 'retail', 'owner']))

/**
 * Legal `todayPriority` values (B-014 design / full-sweep 2026-05-25).
 *
 * - `'demo'`  → render a deterministic populated 3-item ranking
 * - `'empty'` → render the empty-state branch (no priority items today)
 * - `'off'`   → hide TodayPriorityList entirely
 * - `null`    → no override; consume the real ranking output
 */
export const TODAY_PRIORITY_VALUES = Object.freeze(/** @type {const} */ (['demo', 'empty', 'off']))

/**
 * The list of query-string keys this module owns. Consumers (e.g.
 * `useAppShellUiState.js` cross-route strip) can import this directly
 * instead of hard-coding the same strings.
 */
export const FIXTURE_FLAG_KEYS = Object.freeze(
  /** @type {const} */ (['accuracyGate', 'morningNote', 'viewMode', 'todayPriority'])
)

/**
 * @typedef {{
 *   accuracyGate: 'hard' | 'soft' | 'off' | null,
 *   morningNote: 'demo' | 'empty' | 'off' | null,
 *   viewMode: 'insider' | 'retail' | 'owner' | null,
 *   todayPriority: 'demo' | 'empty' | 'off' | null,
 * }} FixtureFlags
 */

/** @type {FixtureFlags} */
const EMPTY_FLAGS = Object.freeze({
  accuracyGate: null,
  morningNote: null,
  viewMode: null,
  todayPriority: null,
})

/**
 * @param {readonly string[]} legal
 * @param {string | null | undefined} raw
 * @returns {string | null}
 */
function normalize(legal, raw) {
  if (raw == null) return null
  const lowered = String(raw).trim().toLowerCase()
  if (!lowered) return null
  return legal.includes(/** @type {any} */ (lowered)) ? lowered : null
}

/**
 * Parse fixture flags from a `URLSearchParams`-like object (or `null`
 * when running outside a browser / in jsdom test without history).
 *
 * @param {URLSearchParams | null | undefined} searchParams
 * @returns {FixtureFlags}
 */
export function parseFixtureFlags(searchParams) {
  if (!searchParams || typeof searchParams.get !== 'function') {
    return /** @type {FixtureFlags} */ (EMPTY_FLAGS)
  }
  return {
    accuracyGate: /** @type {FixtureFlags['accuracyGate']} */ (
      normalize(ACCURACY_GATE_VALUES, searchParams.get('accuracyGate'))
    ),
    morningNote: /** @type {FixtureFlags['morningNote']} */ (
      normalize(MORNING_NOTE_VALUES, searchParams.get('morningNote'))
    ),
    viewMode: /** @type {FixtureFlags['viewMode']} */ (
      normalize(VIEW_MODE_VALUES, searchParams.get('viewMode'))
    ),
    todayPriority: /** @type {FixtureFlags['todayPriority']} */ (
      normalize(TODAY_PRIORITY_VALUES, searchParams.get('todayPriority'))
    ),
  }
}

/**
 * Convenience: read fixture flags from the live `window.location.search`
 * if running in a browser-like environment; otherwise return empty.
 *
 * @returns {FixtureFlags}
 */
export function readFixtureFlagsFromWindow() {
  if (typeof window === 'undefined' || !window.location) {
    return /** @type {FixtureFlags} */ (EMPTY_FLAGS)
  }
  return parseFixtureFlags(new URLSearchParams(window.location.search || ''))
}

/**
 * Read a single named flag. Convenience helper for consumers that only
 * need one fixture value.
 *
 * @template {keyof FixtureFlags} K
 * @param {K} name
 * @param {URLSearchParams | null | undefined} [searchParams]
 * @returns {FixtureFlags[K]}
 */
export function getFixtureFlag(name, searchParams) {
  const all = searchParams ? parseFixtureFlags(searchParams) : readFixtureFlagsFromWindow()
  return all[name]
}

/**
 * Map the fixture-flag `viewMode` token to the canonical
 * `viewModeContract` key. Used by optional canonical resolver overrides
 * when QA / demo mode is intentionally enabled.
 *
 * @param {FixtureFlags['viewMode']} flagValue
 * @returns {string | null}
 */
export function resolveViewModeFlagOverride(flagValue) {
  if (flagValue === 'insider') return 'insider-compressed'
  if (flagValue === 'retail' || flagValue === 'owner') return flagValue
  return null
}

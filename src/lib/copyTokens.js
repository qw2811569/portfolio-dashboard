// @ts-check
/**
 * Shared soft-state copy tokens (B-020 split A, full-sweep 2026-05-25).
 *
 * Replaces inline `'新聞脈絡整理中'` / `'資料載入中'` / `'今天先別急'`
 * one-off copy at consumer sites with a single registry so every
 * loading / empty / error UI lives in one place. Per
 * `memory/project_soft_language_style` the register is 投資網紅式
 * (warm, direct, optimistic) — not 機關公文式 (cold, generic).
 *
 * Per-surface overrides win when present; otherwise the base tier
 * copy fires. The `reason` argument is RESERVED for future
 * narrowing (split B may add reason-specific overrides such as
 * `error + quota-exceeded` vs `error + parse-failed`); split A
 * accepts the argument but ignores it.
 *
 * ## Usage
 *
 *   import { getSoftStateMessage } from '../lib/copyTokens.js'
 *   const { tone, label, body } = getSoftStateMessage({
 *     surface: 'news',
 *     state: 'loading',
 *   })
 *
 * ## Why a token registry instead of per-component inline copy
 *
 * Inline soft-state copy drifts (e.g. one surface says `等資料補齊`,
 * another says `資料還在補`, a third says `WAITING`). The token
 * registry forces every author to update copy in ONE place — the
 * lint rule planned for B-020 split B will detect inline literals
 * that should have gone through this token instead.
 */

/**
 * Canonical state types. Each maps to a tone + default copy that
 * surfaces inherit unless they override.
 *
 *   - `loading`  — data is fetching, no error.
 *   - `empty`    — fetch succeeded but the payload is empty.
 *   - `error`    — fetch / parse / validation failed; retry path.
 *   - `degraded` — partial data (cron fell back, mode is degraded).
 */
export const SOFT_STATE_TONES = Object.freeze({
  loading: 'muted',
  empty: 'muted',
  error: 'warning',
  degraded: 'warning',
})

/**
 * @typedef {'loading' | 'empty' | 'error' | 'degraded'} SoftState
 * @typedef {'news' | 'overview' | 'holdings' | 'daily' | 'research' | 'default'} SoftStateSurface
 * @typedef {{
 *   tone: 'muted' | 'positive' | 'warning' | 'negative',
 *   label: string,
 *   body: string,
 * }} SoftStateMessage
 */

const DEFAULTS = /** @type {Record<SoftState, SoftStateMessage>} */ (
  Object.freeze({
    loading: {
      tone: 'muted',
      label: '正在讀取資料',
      body: '目前正在讀取，先看其他可用的資料。',
    },
    empty: {
      tone: 'muted',
      label: '這輪沒料',
      body: '這輪沒有可用資料，先看其他角度。',
    },
    error: {
      tone: 'warning',
      label: '卡住了',
      body: '這輪讀取失敗，可以按「重新整理」重試。',
    },
    degraded: {
      tone: 'warning',
      label: '只看得到一部分',
      body: '上游回應不完整，僅顯示現有資料。',
    },
  })
)

/**
 * Per-surface overrides. Keep keys narrow — only add an entry when
 * a surface truly needs different copy from the default.
 */
const SURFACE_OVERRIDES =
  /** @type {Record<SoftStateSurface, Partial<Record<SoftState, Partial<SoftStateMessage>>>>} */ (
    Object.freeze({
      news: {
        loading: { label: '新聞脈絡整理中', body: '正在讀取外資 / 公開資訊的新聞脈絡。' },
        empty: { label: '今天沒新動靜', body: '這輪沒有持倉相關新聞。' },
        error: { label: '新聞卡住了', body: '上游資料源連不上，按一次「重新整理」試試。' },
      },
      overview: {
        loading: {
          label: '正在讀取組合資料',
          body: '正在讀取組合層級的數字，先看可用的持倉細節。',
        },
        empty: { label: '組合訊號不足', body: '目前沒有可展開的整體訊號。' },
      },
      holdings: {
        loading: { label: '正在讀取持倉資料', body: '正在讀取價格與目標價，先看其他可用的資料。' },
      },
      daily: {
        loading: { label: '收盤分析在跑', body: '今天的分析還沒到齊，先看其他角度。' },
      },
      research: {
        loading: {
          label: '正在讀取研究資料',
          body: '正在讀取深度研究資料，先看可用的持倉與新聞。',
        },
      },
      default: {},
    })
  )

/**
 * Resolve the soft-state message for a surface + state combination.
 *
 * @param {{ surface?: SoftStateSurface, state: SoftState, reason?: string }} args
 * @returns {SoftStateMessage}
 */
export function getSoftStateMessage({ surface = 'default', state, reason: _reason }) {
  const base = DEFAULTS[state]
  if (!base) {
    // Defensive: unknown state — fall back to `empty` rather than
    // throwing. Callers should always pass a known SoftState.
    return DEFAULTS.empty
  }
  const surfaceMap = SURFACE_OVERRIDES[surface] || SURFACE_OVERRIDES.default || {}
  const override = surfaceMap[state] || {}
  return {
    tone: override.tone || base.tone,
    label: override.label || base.label,
    body: override.body || base.body,
  }
}

/**
 * Get just the tone for a state without composing the full message.
 * Useful for callers that already own custom copy but want the
 * canonical tone (so the visual tier stays consistent).
 *
 * @param {SoftState} state
 * @returns {SoftStateMessage['tone']}
 */
export function getSoftStateTone(state) {
  const message = DEFAULTS[state]
  return message ? message.tone : DEFAULTS.empty.tone
}

/**
 * Compatibility re-export of the canonical state list for callers
 * that need to enumerate (e.g. snapshot tests).
 */
export const SOFT_STATE_LIST = Object.freeze(
  /** @type {ReadonlyArray<SoftState>} */ (['loading', 'empty', 'error', 'degraded'])
)

/**
 * Canonical list of `SoftStateSurface` keys derived from
 * `SURFACE_OVERRIDES`. Wave 4d R2 (Codex P2): the
 * `no-inline-soft-state` drift guard iterates this so a future
 * surface addition (e.g. `alerts`) automatically widens the
 * registry-vs-lint cross-check — pre-fix the test hardcoded a 6-item
 * list and silently missed new surfaces.
 */
export const SOFT_STATE_SURFACES = Object.freeze(
  /** @type {ReadonlyArray<SoftStateSurface>} */ (Object.keys(SURFACE_OVERRIDES))
)

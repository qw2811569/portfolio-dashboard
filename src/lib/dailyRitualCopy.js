// @ts-check
/**
 * Phase 4A · daily ritual 3-state shared copy
 *
 * 用戶反映「收盤分析的 WAITING / PARTIAL / READY 三個分頁很亂」。Codex
 * + Qwen 3-way audit 找到 kicker / pullquote / status pill / fallback
 * copy 散在 3 個 file 各自定義（含 byte-identical 重複 + ritual/儀式
 * 混用 + 半形空格 typo + 英文混中文 UI 等）。此 module 集中。
 */

// kicker — Phase 4A R2 (Codex R1 + Qwen R1 共識): 反向統一用「每日
// 儀式」(全 zh-TW)。R1 原走多數決 (WAITING/PARTIAL 已用 `ritual`) ·
// 兩個 reviewer 都指 `ritual` 英文混中文 UI 不合 brand voice · READY
// 原用「儀式」更 coherent · 改用此方向。
export const RITUAL_KICKER = '收盤分析 · 每日儀式 · 約 8 分鐘'

// shared brand pullquote (WAITING + PARTIAL byte-identical 重複)
export const RITUAL_BRAND_PULLQUOTE = '每天一次的儀式，比一天看十次的 feed 更接近真相。'

// status pill labels. B-016 + B-021 (full-sweep 2026-05-25): replaces
// the bare English internal state tokens (`WAITING/PARTIAL/READY`) that
// leaked into user-facing UI with action-oriented zh-TW labels. The
// `english` field is kept for telemetry/legacy `data-` attributes that
// still read it; `action` is the new user-visible label consumed by
// both `DailyRitualStateToggle` (toggle pill) and `DailyV3RitualSurface`
// (hero state strip).
export const RITUAL_STATE_LABELS = Object.freeze({
  waiting: { english: 'WAITING', action: '先別動' },
  partial: { english: 'PARTIAL', action: '半套' },
  ready: { english: 'READY', action: '齊了' },
})

// PARTIAL conclusion (修掉原本的半形空格 typo: `剩下的 是你的`)
export const PARTIAL_CONCLUSION = '先看已有的部分，再決定要不要花 8 分鐘。'

// teaser badge — 原 `'teaser only'` 英文混中文 UI · 改成 `'僅預覽'`
export const TEASER_PREVIEW_LABEL = '僅預覽'

// READY fallback copy（state-specific · 不強合進共用 registry per
// Codex 反駁：WAITING/PARTIAL/READY 語氣本就該不同）
export const READY_FALLBACKS = Object.freeze({
  narrative: 'AI 分析已完成，這裡沒有摘要。',
  conclusionHeadline: '沒有可顯示的總體結論。',
  conclusionPullquote: '沒有另外的摘句。',
})

// accountability row fallback strings (WAITING/PARTIAL 原本各自寫死 ·
// 此處集中以便保留 state-aware wording)
export const ACCOUNTABILITY_FALLBACKS = Object.freeze({
  judgment: '尚無判斷文字',
  outcomeWaiting: '沒有結果文字',
  resultPartial: '沒有結果文字',
  emptyWaiting: '沒有可計分的判斷',
  emptyPartial: '沒有可計分的判斷',
})

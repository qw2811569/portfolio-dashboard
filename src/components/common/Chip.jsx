// @ts-check
import { createElement as h } from 'react'
import { C, TOKENS, alpha } from '../../theme.js'

/**
 * Shared chip primitive (B-007, full-sweep 2026-05-25).
 *
 * Replaces ad-hoc inline-style chip blocks across the codebase with
 * a single component whose defaults satisfy the project's 44px
 * touch-target standard (per PR #224 R3 + WCAG 2.5.5). Visual-only
 * chips (read-only labels / non-interactive badges) opt into a
 * compact 22-28px height via `visualOnly` or `allowCompactTouch`.
 *
 * ## API contract
 *
 * - `as` — DOM element. Default `'button'` for interactive chips,
 *   `'span'` for `visualOnly`. Explicit override always wins.
 * - `tone` — `'neutral' | 'positive' | 'negative' | 'warning' |
 *   'muted'`. Drives default color/background/border.
 * - `selected` — interactive chips only. Adds the selected-tone
 *   ring + emphasized background.
 * - `size` — `'touch'` (default, ≥ 44px height) or
 *   `'compact-visual'` (24-28px). Only legal when `visualOnly` or
 *   `allowCompactTouch` is true.
 * - `visualOnly` — when true, defaults `as='span'` + `size='compact-visual'`.
 *   Interactive properties (onClick / type) are stripped to prevent
 *   accidental interactivity on a label.
 * - `allowCompactTouch` — escape hatch for interactive chips that
 *   absolutely need compact height (canonical screenshot capture).
 *   Required `compactReason` documents why this exception exists.
 * - `compactReason` — short string explaining the
 *   `allowCompactTouch` escape, for code-review audit.
 * - `density` — `'comfortable'` (default, 8px horizontal padding) or
 *   `'tight'` (4px horizontal padding for very dense chip rows).
 * - `testId` — `data-testid` shortcut.
 *
 * ## Why a primitive instead of CSS classes
 *
 * Per `docs/conventions.md` inline style is grandfathered for many
 * surfaces. Migrating to a single React primitive is lower-risk
 * than a stylesheet migration: each callsite swap is local + tested.
 *
 * @param {{
 *   as?: 'button' | 'span' | 'a' | 'div',
 *   tone?: 'neutral' | 'positive' | 'negative' | 'warning' | 'muted',
 *   selected?: boolean,
 *   interactive?: boolean,
 *   size?: 'touch' | 'compact-visual',
 *   density?: 'comfortable' | 'tight',
 *   visualOnly?: boolean,
 *   allowCompactTouch?: boolean,
 *   compactReason?: string,
 *   testId?: string,
 *   className?: string,
 *   style?: import('react').CSSProperties,
 *   children?: import('react').ReactNode,
 *   onClick?: (event: any) => void,
 *   type?: 'button' | 'submit' | 'reset',
 *   'aria-label'?: string,
 *   'aria-pressed'?: 'true' | 'false' | boolean,
 *   'aria-current'?: 'true' | 'false' | boolean,
 *   role?: string,
 *   title?: string,
 * } & Record<string, unknown>} props
 */
export function Chip(props) {
  const {
    as,
    tone = 'neutral',
    selected = false,
    interactive,
    size,
    density = 'comfortable',
    visualOnly = false,
    allowCompactTouch = false,
    compactReason = '',
    testId,
    className,
    style: styleOverride,
    children,
    ...rest
  } = props

  // Default element resolution. Visual-only → span, otherwise button.
  // Explicit `as` override always wins.
  // R3 (Codex R2 P2): `visualOnly` is an ABSOLUTE override over
  // `interactive`. Pre-R3 the condition was
  // `interactive ?? !visualOnly`, so `<Chip visualOnly interactive>`
  // computed `isInteractive=true`, leaving `cursor: 'pointer'` +
  // `data-chip-selected="true"` (if selected was passed) — only the
  // onClick handler was stripped downstream, not the visual
  // interactivity affordance.
  const isInteractive = visualOnly ? false : (interactive ?? true)
  const element = as || (visualOnly ? 'span' : isInteractive ? 'button' : 'span')

  // Size resolution. Visual-only chips default to compact-visual;
  // interactive chips MUST be `touch` unless `allowCompactTouch` is
  // explicitly set + reason documented.
  const requestedSize = size || (visualOnly ? 'compact-visual' : 'touch')
  const finalSize =
    requestedSize === 'compact-visual' && isInteractive && !visualOnly && !allowCompactTouch
      ? 'touch' // Auto-promote to touch when caller forgot the escape hatch.
      : requestedSize

  // Audit guard: a compact interactive chip without a reason is a
  // bug; this is a development-time warning, never a throw.
  if (allowCompactTouch && !compactReason && process.env.NODE_ENV !== 'production') {
    console.warn(
      '[Chip] `allowCompactTouch=true` requires `compactReason` to document why the 44px target is bypassed.'
    )
  }

  const toneStyles = resolveToneStyles(tone, selected)
  const sizeStyles = resolveSizeStyles(finalSize, density)

  /** @type {import('react').CSSProperties} */
  const style = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    boxSizing: 'border-box',
    cursor: isInteractive ? 'pointer' : 'default',
    whiteSpace: 'nowrap',
    border: `1px solid ${toneStyles.border}`,
    background: toneStyles.background,
    color: toneStyles.color,
    // B-027 (Wave 5, full-sweep 2026-05-25): pull from the theme
    // radii token instead of a hardcoded 999. Keeps the chip shape
    // in sync with the rest of the design system; future radius
    // policy changes only need to touch theme.js.
    borderRadius: TOKENS.radii.pill,
    fontSize: sizeStyles.fontSize,
    fontWeight: 600,
    lineHeight: 1.2,
    padding: sizeStyles.padding,
    minHeight: sizeStyles.minHeight,
    minWidth: sizeStyles.minWidth,
    ...styleOverride,
  }

  /** @type {Record<string, unknown>} */
  const elementProps = {
    'data-testid': testId,
    'data-chip-size': finalSize,
    'data-chip-tone': tone,
    'data-chip-selected': isInteractive && selected ? 'true' : undefined,
    className,
    style,
    ...rest,
  }

  // Default `type="button"` on native buttons so they don't submit
  // ancestor forms accidentally. Allow override via `type` prop.
  if (element === 'button' && elementProps.type == null) {
    elementProps.type = 'button'
  }

  // Visual-only chips strip interactive props entirely so a
  // misplaced onClick doesn't make a label feel interactive.
  // R2 (Codex R1 P2): also strip when `visualOnly` is explicitly
  // true, even if the caller passed `interactive: true` — the
  // `visualOnly` intent overrides the `interactive` request.
  if (visualOnly || !isInteractive) {
    delete elementProps.onClick
    delete elementProps.type
  }

  return h(element, elementProps, children)
}

/**
 * @param {string} tone
 * @param {boolean} selected
 */
function resolveToneStyles(tone, selected) {
  const base = {
    neutral: {
      color: C.textSec,
      background: alpha(C.ink, '08'),
      border: alpha(C.ink, '20'),
    },
    positive: {
      color: C.up,
      background: C.upBg,
      border: alpha(C.up, '28'),
    },
    negative: {
      color: C.down,
      background: C.downBg,
      border: alpha(C.down, '28'),
    },
    warning: {
      color: C.amber,
      background: alpha(C.amber, '14'),
      border: alpha(C.amber, '28'),
    },
    muted: {
      color: C.textMute,
      background: alpha(C.textMute, '10'),
      border: alpha(C.textMute, '20'),
    },
  }
  const palette = base[/** @type {keyof typeof base} */ (tone)] || base.neutral
  if (!selected) return palette
  // Selected emphasizes the same tone with darker border + slightly
  // stronger background.
  return {
    color: palette.color,
    background: palette.background,
    border: palette.color,
  }
}

/**
 * @param {string} size
 * @param {string} density
 */
function resolveSizeStyles(size, density) {
  const dense = density === 'tight'
  if (size === 'compact-visual') {
    return {
      fontSize: 11,
      padding: dense ? '2px 6px' : '3px 8px',
      minHeight: 24,
      minWidth: 0,
    }
  }
  // Default 'touch' — ≥ 44px tap target per PR #224 R3 standard.
  return {
    fontSize: 12,
    padding: dense ? '8px 10px' : '10px 14px',
    minHeight: 44,
    minWidth: 44,
  }
}

export default Chip

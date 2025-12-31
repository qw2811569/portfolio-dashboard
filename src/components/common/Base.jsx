// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { normalizeToneKey } from '../../lib/toneResolver.js'

// Card variant guidance:
// - hero: 主決策卡（strict 每頁 ≤1）；2px 深框、底緣陰影、4px cta top stripe 不要被 caller 稀釋
// - primary: 普通內容卡（default · 既有 caller 維持）
// - secondary: 輔助/設定卡
// - subtle: 內嵌列表/分組 wrapper（不要當主卡用）

function extractTextContent(content) {
  if (content == null || typeof content === 'boolean') return ''
  if (typeof content === 'string' || typeof content === 'number') return String(content)
  if (Array.isArray(content)) return content.map(extractTextContent).join('')
  if (content?.props?.children) return extractTextContent(content.props.children)
  return ''
}

function getLocalizedMetaStyle(content, { latinTracking = '0.18em', uppercase = false } = {}) {
  const text = extractTextContent(content)
  const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u.test(text)

  return {
    letterSpacing: hasCjk ? '0' : latinTracking,
    textTransform: hasCjk ? 'none' : uppercase ? 'uppercase' : 'none',
    lineHeight: hasCjk ? 1.4 : 1.25,
    fontVariantNumeric: 'tabular-nums',
  }
}

const CARD_VARIANTS = {
  hero: {
    background: alpha(C.raised, 'f8'),
    border: `2px solid ${alpha(C.charcoal, '55')}`,
    borderTop: `4px solid ${C.cta}`,
    borderRadius: 12,
    padding: 24,
    boxShadow: `${C.insetLine}, 0 1px 0 ${alpha(C.charcoal, '24')}, 0 18px 44px ${alpha(
      C.charcoal,
      '22'
    )}`,
  },
  primary: {
    background: alpha(C.raised, 'f8'),
    border: `1px solid ${C.border}`,
    borderRadius: 12,
    padding: '16px 16px',
    boxShadow: `${C.insetLine}, ${C.shadow}`,
  },
  secondary: {
    background: alpha(C.raised, 'f8'),
    border: `1px solid ${C.borderSub}`,
    borderRadius: 12,
    padding: '12px 12px',
    boxShadow: 'none',
  },
  subtle: {
    background: C.surfaceMuted,
    border: 'none',
    borderRadius: 12,
    padding: '12px 12px',
    boxShadow: 'none',
  },
}

const METRIC_CARD_VARIANTS = {
  hero: {
    background: C.raised,
    border: `2px solid ${alpha(C.charcoal, '55')}`,
    borderTop: `4px solid ${C.cta}`,
    borderRadius: 12,
    padding: 24,
    boxShadow: `${C.insetLine}, 0 1px 0 ${alpha(C.charcoal, '24')}, 0 18px 44px ${alpha(
      C.charcoal,
      '22'
    )}`,
  },
  primary: {
    background: C.raised,
    border: `1px solid ${C.border}`,
    borderRadius: 12,
    padding: '8px 12px',
    boxShadow: `${C.insetLine}, ${C.shadow}`,
  },
  secondary: {
    background: C.raised,
    border: `1px solid ${C.borderSub}`,
    borderRadius: 12,
    padding: '12px 12px',
    boxShadow: 'none',
  },
  subtle: {
    background: C.surfaceMuted,
    border: 'none',
    borderRadius: 12,
    padding: '12px 12px',
    boxShadow: 'none',
  },
}

function getCardVariantStyle(variants, variant) {
  return variants[variant] || variants.primary
}

/**
 * @param {{ children?: any, style?: any, highlighted?: any, color?: any, variant?: any, [key: string]: any }} props
 */
export function Card({
  children,
  style = {},
  highlighted = false,
  color = null,
  variant = 'primary',
  ...props
}) {
  const accent = color || C.ink
  const baseStyle = {
    ...getCardVariantStyle(CARD_VARIANTS, variant),
    ...(highlighted
      ? {
          borderLeft: `3px solid ${accent}`,
          boxShadow: `${C.insetLine}, ${C.shadow}, 0 0 0 1px ${alpha(accent, '14')}`,
        }
      : {}),
    ...style,
  }

  return h('div', { style: baseStyle, ...props }, children)
}

/**
 * @param {{ label?: any, value?: any, tone?: any, variant?: any, style?: any }} props
 */
export function MetricCard({ label, value, tone = 'default', variant = 'primary', style = {} }) {
  const toneColors = {
    default: C.text,
    neutral: C.text,
    info: C.text,
    warning: C.text,
    alert: C.text,
    mute: C.textSec,
    up: C.text,
    down: C.down,
    muted: C.textSec,
    teal: C.text,
    positive: C.text,
    amber: C.text,
    iron: C.textSec,
  }
  const resolvedTone = toneColors[tone] ? tone : normalizeToneKey(tone, 'neutral')

  return h(
    'div',
    {
      style: {
        ...getCardVariantStyle(METRIC_CARD_VARIANTS, variant),
        ...style,
      },
    },
    label &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 500,
            marginBottom: 4,
            ...getLocalizedMetaStyle(label, { latinTracking: '0.12em', uppercase: true }),
          },
        },
        label
      ),
    h(
      'div',
      {
        style: {
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontSize: 15,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          fontWeight: 600,
          color: toneColors[tone] || toneColors[resolvedTone] || toneColors.default,
          fontFamily: 'var(--font-num)',
        },
      },
      value
    )
  )
}

/**
 * @param {{ children?: any, color?: any, size?: any, style?: any }} props
 */
export function Badge({ children, color = 'default', size = 'sm', style = {} }) {
  const colors = {
    default: { bg: C.card, text: C.textSec, border: C.border, dot: null },
    neutral: { bg: C.card, text: C.textSec, border: C.border, dot: null },
    info: {
      bg: alpha(C.cta, '12'),
      text: C.textSec,
      border: alpha(C.cta, '25'),
      dot: C.cta,
    },
    warning: { bg: C.amberBg, text: C.textSec, border: alpha(C.amber, '25'), dot: C.amber },
    alert: {
      bg: alpha(C.cta, '12'),
      text: C.textSec,
      border: alpha(C.cta, '25'),
      dot: C.cta,
    },
    mute: { bg: alpha(C.iron, '12'), text: C.textSec, border: alpha(C.iron, '25'), dot: C.iron },
    up: { bg: C.upBg, text: C.textSec, border: alpha(C.up, '20'), dot: C.up },
    down: { bg: C.downBg, text: C.down, border: alpha(C.down, '20') },
    teal: {
      bg: alpha(C.positive, '15'),
      text: C.textSec,
      border: alpha(C.positive, '25'),
      dot: C.positive,
    },
    positive: {
      bg: alpha(C.positive, '15'),
      text: C.textSec,
      border: alpha(C.positive, '25'),
      dot: C.positive,
    },
    amber: { bg: C.amberBg, text: C.textSec, border: alpha(C.amber, '25'), dot: C.amber },
    olive: { bg: alpha(C.iron, '12'), text: C.textSec, border: alpha(C.iron, '25'), dot: C.iron },
    iron: { bg: alpha(C.iron, '12'), text: C.textSec, border: alpha(C.iron, '25'), dot: C.iron },
    lavender: {
      bg: alpha(C.neutralIron, '0c'),
      text: C.textSec,
      border: alpha(C.neutralIron, '25'),
      dot: C.neutralIron,
    },
  }

  const sizes = {
    xs: { padding: '4px 8px', fontSize: 11 },
    sm: { padding: '4px 8px', fontSize: 12 },
    md: { padding: '4px 8px', fontSize: 11 },
  }

  const resolvedColor = colors[color] ? color : normalizeToneKey(color, 'neutral')
  const selectedColor = colors[color] || colors[resolvedColor] || colors.default
  const selectedSize = sizes[size] || sizes.sm
  const localizedStyle = getLocalizedMetaStyle(children, { uppercase: true })
  const textContent = extractTextContent(children)
  const isLowConfidence = /低信心|low confidence|confidence\s*0\.[0-6]/i.test(textContent)

  return h(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        background: selectedColor.bg,
        color: selectedColor.text,
        border: `1px solid ${selectedColor.border}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 500,
        ...selectedSize,
        ...localizedStyle,
        ...style,
      },
    },
    selectedColor.dot &&
      h('span', {
        'aria-hidden': 'true',
        className: isLowConfidence ? 'low-confidence-dot' : undefined,
        style: {
          width: 8,
          height: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: '50%',
          background: selectedColor.dot,
          flexShrink: 0,
        },
      }),
    children
  )
}

/**
 * @param {{
 *   children?: any,
 *   variant?: any,
 *   color?: any,
 *   size?: any,
 *   disabled?: any,
 *   onClick?: any,
 *   className?: any,
 *   style?: any,
 *   [key: string]: any,
 * }} props
 */
export function Button({
  children,
  variant = 'ghost',
  color = 'default',
  size = 'sm',
  disabled = false,
  onClick,
  className = '',
  style = {},
  ...props
}) {
  const A = { strongLine: '2a' }

  const variants = {
    ghost: {
      default: { bg: C.card, text: C.textSec, border: C.border },
      blue: { bg: alpha(C.cta, '12'), text: C.textSec, border: alpha(C.cta, A.strongLine) },
      positive: {
        bg: alpha(C.positive, '12'),
        text: C.textSec,
        border: alpha(C.positive, A.strongLine),
      },
      rose: { bg: C.cardRose, text: C.down, border: alpha(C.down, A.strongLine) },
      amber: { bg: C.cardAmber, text: C.textSec, border: alpha(C.amber, A.strongLine) },
      olive: { bg: alpha(C.iron, '12'), text: C.textSec, border: alpha(C.iron, A.strongLine) },
      iron: { bg: alpha(C.iron, '12'), text: C.textSec, border: alpha(C.iron, A.strongLine) },
      up: { bg: C.upBg, text: C.textSec, border: alpha(C.up, A.strongLine) },
    },
    filled: {
      default: { bg: C.subtleElev, text: C.text, border: C.border },
      blue: { bg: C.cta, text: C.onFill, border: alpha(C.cta, A.strongLine) },
    },
  }

  const sizes = {
    xs: { padding: '8px 8px', fontSize: 11 },
    sm: { padding: '8px 12px', fontSize: 12 },
    md: { padding: '8px 16px', fontSize: 11 },
    lg: { padding: '12px 16px', fontSize: 12 },
  }

  const selectedVariant = variants[variant]?.[color] || variants.ghost.default
  const selectedSize = sizes[size] || sizes.sm
  const localizedStyle = getLocalizedMetaStyle(children, { uppercase: true })

  return h(
    'button',
    {
      className: ['ui-btn', className].filter(Boolean).join(' '),
      disabled,
      onClick,
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 44,
        minHeight: 44,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: 500,
        cursor: disabled ? 'not-allowed' : 'pointer',
        whiteSpace: 'nowrap',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
        transition: 'background 0.2s ease, transform 0.2s ease, box-shadow 0.2s ease',
        background: selectedVariant.bg,
        color: selectedVariant.text,
        border: `1px solid ${selectedVariant.border}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        boxShadow: disabled ? 'none' : C.shadow,
        ...selectedSize,
        ...localizedStyle,
        ...style,
      },
      ...props,
    },
    children
  )
}

/**
 * @param {{ title?: any, description?: any, action?: any, style?: any }} props
 */
export function SectionHeader({ title, description, action, style = {} }) {
  const lblStyle = {
    fontSize: 12,
    color: C.textMute,
    fontWeight: 500,
    marginBottom: 4,
    ...getLocalizedMetaStyle(title, { latinTracking: '0.12em', uppercase: true }),
  }

  return h(
    'div',
    {
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 8,
        marginBottom: 8,
        flexWrap: 'wrap',
        ...style,
      },
    },
    h(
      'div',
      null,
      title && h('div', { style: { ...lblStyle, color: C.textMute, marginBottom: 4 } }, title),
      description &&
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 22,
              color: C.text,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.15,
              fontFamily: 'var(--font-headline)',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
            },
          },
          description
        )
    ),
    action
  )
}

/**
 * @param {{ icon?: any, title?: any, description?: any, action?: any, style?: any }} props
 */
export function EmptyState({ icon = '∅', title, description, action, style = {} }) {
  return h(
    'div',
    {
      style: {
        textAlign: 'center',
        padding: '32px 16px',
        color: C.textMute,
        background: alpha(C.surface, 'fc'),
        border: `1px dashed ${C.border}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: C.radii.lg,
        ...style,
      },
    },
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    h('div', { style: { fontSize: 28, marginBottom: 8, opacity: 0.6 } }, icon),
    title &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 20,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            color: C.text,
            marginBottom: 4,
            fontFamily: 'var(--font-headline)',
          },
        },
        title
      ),
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    description && h('div', { style: { fontSize: 11, lineHeight: 1.7 } }, description),
    action && h('div', { style: { marginTop: 12 } }, action)
  )
}

// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { calculateEventCountdown } from '../../lib/eventCountdown.js'

const BADGE_STYLE = {
  today: {
    color: C.down,
    background: alpha(C.down, '12'),
    border: alpha(C.down, '30'),
    fontWeight: 700,
  },
  imminent: {
    color: C.textSec,
    background: alpha(C.amber, '12'),
    border: alpha(C.amber, '30'),
    fontWeight: 600,
    dot: C.amber,
  },
  soon: {
    color: C.textSec,
    background: alpha(C.iron, '10'),
    border: alpha(C.iron, '24'),
    fontWeight: 600,
    dot: C.iron,
  },
  far: {
    color: C.textSec,
    background: alpha(C.iron, '10'),
    border: alpha(C.iron, '24'),
    fontWeight: 500,
    dot: C.iron,
  },
  past: {
    color: C.neutralCharcoal,
    background: alpha(C.neutralCharcoal, '12'),
    border: alpha(C.neutralCharcoal, '2c'),
    fontWeight: 600,
  },
}

export function EventCountdownBadge({ event, now, countdown: providedCountdown = null }) {
  const countdown = providedCountdown || calculateEventCountdown(event, now)
  const tone = BADGE_STYLE[countdown.urgency] || BADGE_STYLE.far
  const label = countdown.label

  return h(
    'span',
    {
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: '4px 8px',
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        borderRadius: 8,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontSize: 11,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        lineHeight: 1.2,
        color: tone.color,
        background: tone.background,
        border: `1px solid ${tone.border}`,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        fontWeight: tone.fontWeight,
        whiteSpace: 'nowrap',
      },
      title: countdown.autoReviewReady ? '已滿 3 個交易日觀察窗' : label,
    },
    tone.dot &&
      h('span', {
        'aria-hidden': 'true',
        style: {
          width: 8,
          height: 8,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: '50%',
          background: tone.dot,
          flexShrink: 0,
        },
      }),
    label
  )
}

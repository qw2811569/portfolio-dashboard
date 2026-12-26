// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { RITUAL_STATE_LABELS } from '../../lib/dailyRitualCopy.js'
import { parseNonNegativeCount } from '../../lib/numericUtils.js'

/**
 * Two-step ritual surface (waiting / partial / ready) with status pills + step cards.
 * Per v2 handoff §3.2 + §5 line 239 the third step「壓力測試」was removed
 * as an anxiety source; this surface now renders strictly 2 steps in
 * every state.
 *
 * Phase 4A-ext F1 — `stockSignalMeta` accepts the real signal-count
 * shape so the PARTIAL step sublabel reports actual `validCount /
 * targetCount` instead of the legacy hardcoded `'20 / 20 檔'` mock.
 *
 * @param {{
 *   state?: 'ready' | 'waiting' | 'partial',
 *   analyzing?: boolean,
 *   analyzeStep?: string,
 *   generatedAtLabel?: string,
 *   stockSignalMeta?: { targetCount?: number, validCount?: number } | null,
 * }} props
 */
export function DailyV3RitualSurface({
  state = 'ready',
  analyzing = false,
  analyzeStep = '',
  generatedAtLabel = '已完成',
  stockSignalMeta = null,
}) {
  // Phase 4A-ext F1 — derive an honest `validCount / targetCount`
  // sublabel for the PARTIAL step. When the meta is missing entirely,
  // fall back to "檔數不明" instead of
  // the legacy mock "20 / 20 檔" which lied to the user about the
  // count of stocks AI had data for.
  const partialDataSubLabel = (() => {
    const meta = stockSignalMeta && typeof stockSignalMeta === 'object' ? stockSignalMeta : null
    const target = parseNonNegativeCount(meta?.targetCount)
    const valid = parseNonNegativeCount(meta?.validCount)
    // Qwen F1 R1 #2 — add `valid >= 0` guard. Without it, an upstream
    // bug producing a negative count would render `-3 / 20 檔` instead
    // of falling back to the safe placeholder.
    if (target != null && target > 0 && valid != null && valid >= 0) {
      return `${valid.toLocaleString()} / ${target.toLocaleString()} 檔`
    }
    return '檔數不明'
  })()
  // v2 handoff §3.2 + §5 line 239 — 收盤 ritual 是 2 step，刻意拿掉
  // 「壓力測試」第三步避免製造焦慮源（mockup decision，產品端對齊）。
  const stepMeta =
    state === 'waiting'
      ? [
          ['1', '收盤資料', '尚未收到可用資料', 'active'],
          ['2', 'AI 拆解', '尚未收到可用結果', 'todo'],
        ]
      : state === 'partial'
        ? [
            ['1', '有 AI 判定的檔數', partialDataSubLabel, 'done'],
            [
              '2',
              analyzing ? analyzeStep || '分析中…' : '開始分析',
              'AI 拆解 + 異常檢測',
              'active',
            ],
          ]
        : [
            ['1', '日報已產出', generatedAtLabel, 'done'],
            [
              '2',
              analyzing ? analyzeStep || '分析中…' : '分析完成',
              'AI 拆解 + 異常檢測',
              analyzing ? 'active' : 'done',
            ],
          ]

  return h(
    'div',
    {
      className: 'fade-up delay-2',
      style: {
        marginTop: 34,
        display: 'grid',
        gap: 56,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'inline-flex',
          justifySelf: 'start',
          gap: 4,
          padding: 4,
          border: `1px solid ${alpha(C.ink, '14')}`,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 999,
        },
      },
      // B-016 (full-sweep 2026-05-25): swap bare English state tokens
      // for action labels from `RITUAL_STATE_LABELS.action` (centralized
      // in `dailyRitualCopy.js`). Subtitles preserved.
      [
        ['waiting', `${RITUAL_STATE_LABELS.waiting.action} · 尚未收到`],
        ['partial', `${RITUAL_STATE_LABELS.partial.action} · 不是完整確認版`],
        ['ready', `${RITUAL_STATE_LABELS.ready.action} · 已分析`],
      ].map(([key, label]) =>
        h(
          'span',
          {
            key,
            className: 'num',
            style: {
              padding: '8px 16px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 999,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 600,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.05em',
              background: state === key ? C.ink : 'transparent',
              color: state === key ? C.boneSoft || '#fafafa' : C.textMute,
            },
          },
          label
        )
      )
    ),
    h(
      'div',
      {
        style: {
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 16,
        },
      },
      stepMeta.map(([n, title, sub, status]) => {
        const isActive = status === 'active'
        const isDone = status === 'done'
        const bg = isActive ? C.ink : isDone ? C.cta : 'transparent'
        const fg = isActive || isDone ? C.boneSoft || '#fafafa' : C.textMute
        const border = isActive ? C.ink : isDone ? C.cta : alpha(C.ink, '16')
        return h(
          'div',
          {
            key: n,
            'data-testid': 'daily-ritual-step-card',
            style: {
              minHeight: 144,
              padding: 24,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 16,
              background: bg,
              border: `1px solid ${border}`,
              color: fg,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h(
              'span',
              {
                style: {
                  width: 24,
                  height: 24,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  borderRadius: 999,
                  display: 'grid',
                  placeItems: 'center',
                  background: isDone ? C.boneSoft || '#fafafa' : isActive ? C.cta : C.boneDeep,
                  color: isDone ? C.cta : isActive ? C.boneSoft || '#fafafa' : C.textMute,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 11,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontWeight: 800,
                },
              },
              isDone ? '✓' : n
            ),
            h(
              'span',
              {
                className: 'caps',
                style: {
                  color: isDone || isActive ? alpha(C.boneSoft || '#fafafa', 'a8') : C.textMute,
                },
              },
              `步驟 ${n}`
            )
          ),
          h(
            'div',
            {
              className: 'serif',
              style: {
                marginTop: 14,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 26,
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                lineHeight: 1.2,
                color: fg,
              },
            },
            title
          ),
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('div', { style: { marginTop: 8, fontSize: 12, opacity: 0.78 } }, sub)
        )
      })
    )
  )
}

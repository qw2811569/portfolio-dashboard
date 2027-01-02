// @ts-check
import { createElement as h, useMemo, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Button, Badge } from '../common'
import { buildSameDayDailyReportDiff } from '../../lib/dailyReportDiff.js'
import { DiffValue } from './DiffValue.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * @param {{ report: any, analysisHistory?: any[], viewMode?: string }} props
 */
export function SameDayDiffCard({ report, analysisHistory = [], viewMode = 'retail' }) {
  const [diffOpen, setDiffOpen] = useState(false)
  const diff = useMemo(
    () =>
      buildSameDayDailyReportDiff({
        currentReport: report,
        analysisHistory,
      }),
    [analysisHistory, report]
  )
  const isInsiderCompressed = viewMode === 'insider-compressed'

  if (!diff) return null

  const uncomparableItems = Array.isArray(diff.uncomparableItems) ? diff.uncomparableItems : []
  const hasUncomparable = uncomparableItems.length > 0
  const hasNoticeableDelta = diff.changeCount > 0 || hasUncomparable

  const toggleLabel = diffOpen
    ? '收起差異'
    : diff.changeCount > 0
      ? '展開差異（t0 快版 vs t1 確認版）'
      : hasUncomparable
        ? '展開差異（部分無法比對）'
        : '本日無差異 · 查看確認說明'

  return h(
    Card,
    {
      'data-testid': 'daily-diff-card',
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(hasNoticeableDelta ? C.ink : C.positive, '40')}`,
      },
    },
    h(
      'div',
      {
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 4,
        },
      },
      h(
        'div',
        { style: { display: 'grid', gap: 4 } },
        h(
          'div',
          { style: { ...lbl, color: hasNoticeableDelta ? C.ink : C.positive } },
          '同日版本差異'
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' } },
          h(
            Badge,
            { color: hasNoticeableDelta ? 'iron' : 'positive' },
            diff.changeCount > 0
              ? `${diff.changeCount} 項更新`
              : hasUncomparable
                ? '部分無法比對'
                : '本日無差異'
          ),
          h(
            Badge,
            { color: 'default' },
            `${diff.previousReport.analysisStageLabel || '收盤快版'} -> ${diff.currentReport.analysisStageLabel || '資料確認版'}`
          )
        )
      ),
      h(
        Button,
        {
          'data-testid': 'daily-diff-toggle',
          'aria-controls': 'daily-diff-pane',
          'aria-expanded': diffOpen,
          color: diff.changeCount > 0 ? 'positive' : 'iron',
          onClick: () => setDiffOpen((value) => !value),
          style: {
            padding: '10px 12px',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.4,
            whiteSpace: 'normal',
            textAlign: 'center',
          },
        },
        toggleLabel
      )
    ),
    h(
      'div',
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      { style: { fontSize: 12, color: C.textSec, lineHeight: 1.7, marginBottom: 8 } },
      diff.summary
    ),
    diff.rerunReasonLabel &&
      h(
        'div',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            color: C.textMute,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.7,
            marginBottom: diffOpen ? 8 : 0,
          },
        },
        `確認說明：${diff.rerunReasonLabel}`
      ),
    diffOpen &&
      h(
        'section',
        {
          id: 'daily-diff-pane',
          className: 'diff-pane',
          'data-testid': 'daily-diff-pane',
          style: {
            display: 'grid',
            gap: 8,
          },
        },
        isInsiderCompressed
          ? h(
              'p',
              {
                style: {
                  margin: 0,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  fontSize: 12,
                  color: C.textSec,
                  // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                  lineHeight: 1.8,
                },
              },
              diff.changeCount > 0
                ? 't0/t1 只顯示組合層級差異，不展開個股細節'
                : hasUncomparable
                  ? uncomparableItems.map((item) => item.message).join('；')
                  : '本日 t0 與 t1 無實質差異，且只保留組合層級說明'
            )
          : diff.changes.length > 0 || hasUncomparable
            ? h(
                'ul',
                {
                  style: {
                    margin: 0,
                    padding: 0,
                    listStyle: 'none',
                    display: 'grid',
                    gap: 8,
                  },
                },
                ...uncomparableItems.map((item) =>
                  h(
                    'li',
                    {
                      key: `uncomparable-${item.key}`,
                      'data-testid': `daily-diff-uncomparable-${item.key}`,
                      style: {
                        border: `1px solid ${C.border}`,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        borderRadius: 8,
                        padding: 8,
                        background: alpha(C.bg, '0d'),
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        fontSize: 12,
                        color: C.textSec,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        lineHeight: 1.7,
                      },
                    },
                    item.message
                  )
                ),
                ...diff.changes.map((change) =>
                  h(
                    'li',
                    {
                      key: change.key,
                      style: {
                        border: `1px solid ${C.border}`,
                        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                        borderRadius: 8,
                        padding: 8,
                        background: alpha(C.bg, '0d'),
                      },
                    },
                    h(
                      'div',
                      {
                        style: {
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          flexWrap: 'wrap',
                          marginBottom: 6,
                        },
                      },
                      h(
                        'span',
                        { className: 'diff-label', style: { ...lbl, marginBottom: 0 } },
                        change.field
                      ),
                      change.rerunReason &&
                        h(
                          'span',
                          {
                            className: 'diff-reason',
                            style: {
                              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                              fontSize: 11,
                              color: C.textMute,
                            },
                          },
                          change.rerunReason
                        )
                    ),
                    h(
                      'div',
                      {
                        style: {
                          display: 'grid',
                          gridTemplateColumns: '1fr auto 1fr',
                          gap: 8,
                          alignItems: 'start',
                        },
                      },
                      h(
                        'div',
                        {
                          className: 'diff-old',
                          style: {
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            borderRadius: 8,
                            padding: 8,
                            background: alpha(C.textMute, '10'),
                          },
                        },
                        h(
                          'div',
                          { style: { ...lbl, marginBottom: 4, color: C.textMute } },
                          't0 快版'
                        ),
                        h(DiffValue, { value: change.t0Value, format: change.format })
                      ),
                      h(
                        'span',
                        {
                          className: 'diff-arrow',
                          style: {
                            alignSelf: 'center',
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            fontSize: 14,
                            color: C.textMute,
                          },
                        },
                        '→'
                      ),
                      h(
                        'div',
                        {
                          className: 'diff-new',
                          style: {
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            borderRadius: 8,
                            padding: 8,
                            background: alpha(C.ink, '10'),
                          },
                        },
                        h(
                          'div',
                          { style: { ...lbl, marginBottom: 4, color: C.textSec } },
                          't1 確認版'
                        ),
                        h(DiffValue, { value: change.t1Value, format: change.format })
                      )
                    )
                  )
                )
              )
            : h(
                'p',
                {
                  style: {
                    margin: 0,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    fontSize: 12,
                    color: C.textMute,
                    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                    lineHeight: 1.7,
                  },
                },
                '本日 t0 與 t1 無實質差異 · 收盤快版結論穩定'
              )
      )
  )
}

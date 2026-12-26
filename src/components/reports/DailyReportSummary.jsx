// @ts-check
import { sanitizeTargetFinancialEvidence } from '../../lib/targetConsensus.js'
import { createElement as h, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { Card, Badge, Button } from '../common'
import { pc, buildDailyStageMeta } from '../../lib/dailyReportHelpers.js'
import { parseNonNegativeCount, roundForSignedDisplay } from '../../lib/numericUtils.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

function formatSignedRoundedLocale(value) {
  const rounded = roundForSignedDisplay(value, 0) ?? 0
  return `${rounded >= 0 ? '+' : ''}${Math.round(rounded).toLocaleString()}`
}

function normalizeKnowledgeItems(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const id = String(item.id || '').trim()
      const title = String(item.title || '').trim()
      if (!id || !title) return null
      return {
        id,
        title,
        body: String(item.body || '').trim(),
        sourceTag: String(item.sourceTag || '知識庫').trim() || '知識庫',
      }
    })
    .filter(Boolean)
}

function getFirstSentences(value = '', count = 2) {
  const text = String(value || '').trim()
  if (!text) return ''
  const sentences = text.match(/[^。！？!?.]+[。！？!?.]?/g) || [text]
  return sentences.slice(0, count).join('').trim()
}

/**
 * Daily Report Summary Card
 * @param {{ report: any, expanded: boolean, onToggle?: () => void }} props
 */
export function DailyReportSummary({ report, expanded, onToggle }) {
  const [knowledgeExpanded, setKnowledgeExpanded] = useState(false)
  const [expandedKnowledgeIds, setExpandedKnowledgeIds] = useState(() => new Set())
  if (!report || typeof report !== 'object') return null

  const targetComposition = (Array.isArray(report.changes) ? report.changes : []).some(
    (change) =>
      (sanitizeTargetFinancialEvidence(change.financialEvidence, { code: change.code })
        ?.targetConsensus?.ownerAttestedFirmCount ?? 0) > 0
  )
    ? '目標資料含本人登錄來源，家數見個股拆解'
    : ''

  // Calculate analysis stats
  const eventCount = report.eventCorrelations?.length || 0
  const injectedKnowledgeItems = normalizeKnowledgeItems(report.injectedKnowledgeItems)
  const knowledgeCount = injectedKnowledgeItems.length || report.injectedKnowledgeIds?.length || 0
  const finmindCount = parseNonNegativeCount(report.finmindDataCount)
  const stageMeta = buildDailyStageMeta(report)
  const hasLegacyKnowledgeRefs = knowledgeCount > 0 && injectedKnowledgeItems.length === 0
  const missingTodayPnlCount = Number.isFinite(report.missingTodayPnlCount)
    ? report.missingTodayPnlCount
    : 0
  const pricedTodayPnlCount = Number.isFinite(report.pricedTodayPnlCount)
    ? report.pricedTodayPnlCount
    : null
  const isTodayPnlUnavailable = pricedTodayPnlCount === 0 && missingTodayPnlCount > 0
  const hasTodayPnl = Number.isFinite(report.totalTodayPnl) && !isTodayPnlUnavailable
  const todayPnlLabel = isTodayPnlUnavailable
    ? `無法計算（${missingTodayPnlCount} 檔今日無報價，未計入）`
    : hasTodayPnl
      ? `${formatSignedRoundedLocale(report.totalTodayPnl)}${
          missingTodayPnlCount > 0 ? `（${missingTodayPnlCount} 檔今日無報價，未計入）` : ''
        }`
      : '—'
  const toggleKnowledgeItem = (itemId) => {
    setExpandedKnowledgeIds((prev) => {
      const next = new Set(prev)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }

  return h(
    Card,
    {
      style: {
        marginBottom: 8,
        borderLeft: `3px solid ${alpha(
          hasTodayPnl ? (report.totalTodayPnl >= 0 ? C.up : C.down) : C.textMute,
          '40'
        )}`,
        cursor: 'pointer',
      },
      onClick: onToggle,
    },
    h(
      'div',
      {
        // mobile (family H): flexWrap + gap so the rigid right cluster (P&L + 展開 pill) drops to a
        // new line at 375px instead of being clipped off-screen (body overflow-x:hidden, no scroll)
        // when the 異常/待驗證 badges widen the left cluster.
        style: {
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        },
      },
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', minWidth: 0 } },
        h('div', { style: { ...lbl, marginBottom: 0 } }, `${report.date} 收盤分析`),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('span', { style: { fontSize: 11, color: C.textMute } }, report.time),
        targetComposition
          ? h('span', { 'data-testid': 'daily-target-composition' }, targetComposition)
          : null,
        report.analysisStageLabel &&
          h(Badge, { color: stageMeta.badgeColor }, report.analysisStageLabel),
        !expanded &&
          report.anomalies?.length > 0 &&
          h(Badge, { color: 'amber' }, `異常 ${report.anomalies.length}`),
        !expanded &&
          report.needsReview?.length > 0 &&
          h(Badge, { color: 'up' }, `待驗證 ${report.needsReview.length}`)
      ),
      h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h(
          'div',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 18,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontWeight: 700,
              color: hasTodayPnl ? pc(report.totalTodayPnl) : C.textMute,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.1,
            },
          },
          // Guard for legacy reports that may not carry `totalTodayPnl`
          // (the field was added after some pre-v3 records were written).
          // Without the guard, `.toLocaleString()` on undefined throws and
          // crashes the new READY surface for legacy sticky reports.
          todayPnlLabel
        ),
        // a11y (family H): the expand/collapse was a click-only <span> inside a click-only Card,
        // so keyboard + screen-reader users could neither focus nor activate it — all 逐筆驗證
        // evidence was unreachable without a mouse. Make the pill a real <button> (native
        // Enter/Space + focus ring) carrying aria-expanded; stopPropagation so it doesn't double-fire
        // with the Card's convenience onClick.
        h(
          'button',
          {
            type: 'button',
            'aria-expanded': expanded,
            'aria-label': expanded ? '收起逐筆驗證明細' : '展開逐筆驗證明細',
            onClick: (event) => {
              event.stopPropagation()
              onToggle?.()
            },
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              color: C.textSec,
              border: `1px solid ${C.borderSub}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 999,
              padding: '6px 10px',
              background: C.surface,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
              font: 'inherit',
            },
          },
          expanded ? '收起逐筆驗證 ↑' : '展開逐筆驗證 ↓'
        )
      )
    ),
    // Analysis stats (shown when expanded)
    expanded &&
      h(
        'div',
        {
          style: {
            marginTop: 8,
            paddingTop: 8,
            borderTop: `1px solid ${C.border}`,
            display: 'flex',
            gap: 12,
            flexWrap: 'wrap',
          },
        },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textSec } }, `引用 ${eventCount} 個事件`),
        h(
          'div',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              flexWrap: 'wrap',
            },
          },
          h(
            'span',
            { className: 'daily-report-summary-meta', style: { color: C.textSec } },
            `${knowledgeCount} 條知識庫規則`
          ),
          knowledgeCount > 0 &&
            h(
              Button,
              {
                size: 'xs',
                variant: 'ghost',
                color: 'default',
                'aria-expanded': knowledgeExpanded,
                'data-testid': 'daily-kb-expand-button',
                onClick: (ev) => {
                  ev.stopPropagation()
                  setKnowledgeExpanded((value) => !value)
                },
                style: { minHeight: 28, minWidth: 0, padding: '4px 8px' },
              },
              knowledgeExpanded ? '收起引用' : '展開引用'
            )
        ),
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, color: C.textSec } },
          finmindCount == null
            ? 'FinMind 數據筆數不明'
            : `${finmindCount.toLocaleString()} 筆 FinMind 數據`
        ),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textSec } }, stageMeta.summary),
        knowledgeExpanded &&
          h(
            'div',
            {
              'data-testid': 'daily-kb-items-list',
              onClick: (ev) => ev.stopPropagation(),
              style: {
                flexBasis: '100%',
                display: 'grid',
                gap: 8,
                paddingTop: 4,
              },
            },
            hasLegacyKnowledgeRefs
              ? h(
                  'div',
                  {
                    role: 'status',
                    style: {
                      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                      fontSize: 12,
                      color: C.textMute,
                    },
                  },
                  '歷史資料未保留條目'
                )
              : injectedKnowledgeItems.map((item) => {
                  const itemExpanded = expandedKnowledgeIds.has(item.id)
                  const preview = getFirstSentences(item.body)
                  const body = itemExpanded ? item.body : preview
                  const canExpand = item.body && preview && item.body !== preview
                  return h(
                    'div',
                    {
                      key: item.id,
                      style: {
                        padding: '8px 0',
                        borderTop: `1px solid ${alpha(C.ink, '0d')}`,
                      },
                    },
                    h(
                      'div',
                      {
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                          marginBottom: 4,
                        },
                      },
                      h(
                        'strong',
                        {
                          style: {
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            fontSize: 12,
                            color: C.text,
                          },
                        },
                        item.title
                      ),
                      h(Badge, { color: 'iron', size: 'xs' }, item.sourceTag)
                    ),
                    body &&
                      h(
                        'div',
                        {
                          style: {
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            fontSize: 12,
                            color: C.textSec,
                            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                            lineHeight: 1.7,
                          },
                        },
                        body,
                        canExpand &&
                          h(
                            'button',
                            {
                              type: 'button',
                              onClick: (ev) => {
                                ev.stopPropagation()
                                toggleKnowledgeItem(item.id)
                              },
                              style: {
                                marginLeft: 6,
                                border: 0,
                                background: 'transparent',
                                color: C.cta,
                                padding: 0,
                                cursor: 'pointer',
                                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                                fontSize: 12,
                              },
                            },
                            itemExpanded ? '收起' : 'more'
                          )
                      )
                  )
                })
          )
      )
  )
}

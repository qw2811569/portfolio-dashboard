// @ts-check
import { createElement as h, useMemo, useState } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import { isViewModeEnabled } from '../../lib/viewModeContract.js'
import { pc, formatSignedPct, summarizeDailyChanges } from '../../lib/dailyReportHelpers.js'
import {
  parseFormattedNumber,
  roundForSignedDisplay,
  toNullableNumber,
} from '../../lib/numericUtils.js'
import {
  countChangeDirections,
  parseTodayPnl,
  readReportTodayPnl,
} from '../../lib/dailyPnlAggregate.js'
import { deriveDailyHoldingTone, isAlertTone } from '../../lib/dailyHoldingTone.js'
import { AggregateDailySummary } from './AggregateDailySummary.jsx'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/** @type {Array<{ key: 'all' | 'alert' | 'pos' | 'neg', label: string }>} */
const HOLDINGS_CHANGES_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'alert', label: '今日異常' },
  { key: 'pos', label: '順風' },
  { key: 'neg', label: '逆風' },
]

/**
 * Describe collapsed rows using actual alert/move/missing counts instead of
 * claiming every hidden row matched expectations with no movement.
 *
 * @param {'all' | 'alert' | 'pos' | 'neg'} filter
 * @param {Array<{ isAlert?: boolean, changePct?: number | null }>} [others]
 * @returns {string}
 */
function othersHelper(filter, others = []) {
  const rows = Array.isArray(others) ? others : []
  let alertCount = 0
  let upCount = 0
  let downCount = 0
  let flatCount = 0
  let missingPctCount = 0

  for (const row of rows) {
    if (row?.isAlert === true) alertCount += 1
    const pct = toNullableNumber(row?.changePct)
    if (pct == null) missingPctCount += 1
    else if (pct > 0) upCount += 1
    else if (pct < 0) downCount += 1
    else flatCount += 1
  }

  const prefix =
    filter === 'pos'
      ? '不在「順風」分類'
      : filter === 'neg'
        ? '不在「逆風」分類'
        : '未列入「今日異常」'
  const alertPart = filter !== 'alert' && alertCount > 0 ? `含 ${alertCount} 檔今日異常` : ''
  const movementPart = [
    upCount > 0 ? `${upCount} 檔上漲` : '',
    downCount > 0 ? `${downCount} 檔下跌` : '',
    flatCount > 0 ? `${flatCount} 檔平盤` : '',
  ]
    .filter(Boolean)
    .join('、')
  const missingPart = missingPctCount > 0 ? `${missingPctCount} 檔缺少漲跌資料` : ''
  const parts = [alertPart, movementPart, missingPart].filter(Boolean)

  return parts.length > 0 ? `${prefix}：${parts.join('，')}。` : `${prefix}。`
}

/**
 * Render a single matched holding row inside the filter section.
 *
 * @param {any} c
 * @param {boolean} isLast
 * @returns {import('react').ReactElement}
 */
function renderMatchCard(c, isLast) {
  const parsedTodayPnl = parseTodayPnl(c?.todayPnl)
  const roundedTodayPnl = parsedTodayPnl == null ? null : roundForSignedDisplay(parsedTodayPnl, 3)
  const todayPnlLabel =
    roundedTodayPnl == null
      ? '—'
      : `${roundedTodayPnl >= 0 ? '+' : ''}${roundedTodayPnl.toLocaleString()}`
  return h(
    'div',
    {
      key: c.code,
      'data-testid': `holdings-changes-match-card-${c.code}`,
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '6px 0',
        borderBottom: isLast ? 'none' : `1px solid ${C.borderSub}`,
      },
    },
    h(
      'div',
      null,
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('span', { style: { fontSize: 12, fontWeight: 500, color: C.text } }, c.name),
      // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
      h('span', { style: { fontSize: 11, color: C.textMute, marginLeft: 4 } }, c.code),
      c.type &&
        c.type !== '股票' &&
        h(
          'span',
          {
            style: {
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 11,
              marginLeft: 4,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 3,
              background: C.amberBg,
              color: C.textSec,
            },
          },
          c.type
        )
    ),
    h(
      'div',
      { style: { textAlign: 'right', display: 'flex', gap: 12, alignItems: 'center' } },
      h(
        'span',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 11,
            color: C.textMute,
          },
        },
        c.price != null ? c.price.toLocaleString() : '—'
      ),
      h(
        'span',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontWeight: 600,
            color: c.changePct != null ? pc(c.changePct) : C.textSec,
            minWidth: 55,
            textAlign: 'right',
          },
        },
        formatSignedPct(c.changePct)
      ),
      h(
        'span',
        {
          style: {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            // ROOT-A PR-A2: a holding with no quote today has todayPnl == null. Show「—」(neutral
            // colour) instead of a fabricated「+0」, mirroring the changePct cell above — a missing
            // value must not read as a real flat day.
            color: roundedTodayPnl != null ? pc(roundedTodayPnl) : C.textSec,
            minWidth: 50,
            textAlign: 'right',
          },
        },
        todayPnlLabel
      )
    )
  )
}

/**
 * Holdings Changes section · v2 handoff §3.3 stock breakdown filter chips.
 *
 * Insider-compressed `viewMode` keeps the aggregate-only branch untouched
 * (per Codex §3.3 R0 consult #3). For retail / owner the section now
 * renders 4 filter chips (全部 / 今日異常 / 順風 / 逆風, default 今日異常)
 * that partition holdings into a "look at these first" matched list and a
 * collapsed "others" affordance — handoff §3.3 progressive-disclosure
 * pattern so 20-holding portfolios don't drown the alerts.
 *
 * @param {{ changes?: any[], viewMode?: string, report?: Record<string, any> | null }} props
 */
export function HoldingsChanges({ changes, viewMode = 'retail', report = null }) {
  const showPerStockDiff = isViewModeEnabled('showPerStockDiff', viewMode)
  const safeChanges = useMemo(() => (Array.isArray(changes) ? changes : []), [changes])

  const enriched = useMemo(
    () =>
      safeChanges.map((c) => {
        const tone = deriveDailyHoldingTone(c)
        return { ...c, tone, isAlert: isAlertTone(tone) }
      }),
    [safeChanges]
  )

  const counts = useMemo(
    () => ({
      all: enriched.length,
      alert: enriched.filter((c) => c.isAlert).length,
      pos: enriched.filter((c) => c.tone === 'pos').length,
      neg: enriched.filter((c) => c.tone === 'neg').length,
    }),
    [enriched]
  )

  const [filter, setFilterState] = useState(
    /** @type {'all' | 'alert' | 'pos' | 'neg'} */ ('alert')
  )
  const [expanded, setExpanded] = useState(false)
  // Reset expanded state when the filter changes so the user sees the
  // updated contextual copy (Codex §3.3 R0 consult #7) rather than a
  // stale "收起" affordance.
  const setFilter = (next) => {
    setFilterState(next)
    setExpanded(false)
  }

  if (!showPerStockDiff) {
    const summary = summarizeDailyChanges(safeChanges)
    const reportTodayPnl = report ? readReportTodayPnl(report) : null
    return h(AggregateDailySummary, {
      title: '持倉今日變化',
      subtitle: '合規壓縮模式下只保留組合層級漲跌摘要。',
      ...summary,
      ...(reportTodayPnl
        ? {
            totalTodayPnl: reportTodayPnl.totalTodayPnl,
            pricedTodayPnlCount: reportTodayPnl.pricedTodayPnlCount ?? 0,
            missingTodayPnlCount: reportTodayPnl.missingTodayPnlCount ?? 0,
            todayPnlCoverageNote: reportTodayPnl.coverageNote,
          }
        : {
            totalTodayPnl: summary.totalTodayPnl,
          }),
    })
  }

  const matches = enriched.filter((c) => {
    if (filter === 'all') return true
    if (filter === 'alert') return c.isAlert
    if (filter === 'pos') return c.tone === 'pos'
    if (filter === 'neg') return c.tone === 'neg'
    return false
  })
  const others = enriched.filter((c) => !matches.includes(c))

  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '持倉今日漲跌'),
    h(
      'div',
      {
        role: 'group',
        'aria-label': '持倉今日漲跌篩選',
        'data-testid': 'holdings-changes-filter-bar',
        style: {
          display: 'flex',
          flexWrap: 'wrap',
          gap: 6,
          marginBottom: 12,
          paddingBottom: 4,
        },
      },
      HOLDINGS_CHANGES_FILTERS.map((f) => {
        const active = filter === f.key
        return h(
          'button',
          {
            key: f.key,
            type: 'button',
            'aria-pressed': active,
            'data-testid': `holdings-changes-filter-chip-${f.key}`,
            onClick: () => setFilter(f.key),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 12px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 999,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              letterSpacing: '0.04em',
              border: `1px solid ${active ? C.text : alpha(C.ink, '14')}`,
              background: active ? C.text : 'transparent',
              color: active ? C.boneSoft || '#fafafa' : C.textSec,
              cursor: 'pointer',
              fontFamily: 'inherit',
              transition: 'all 180ms',
            },
          },
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          h('span', { style: { fontWeight: 500 } }, f.label),
          h(
            'span',
            {
              style: {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                fontSize: 10,
                padding: '1px 6px',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                borderRadius: 999,
                minWidth: 18,
                textAlign: 'center',
                background: active ? alpha(C.boneSoft || '#fafafa', '20') : alpha(C.ink, '08'),
                color: active ? C.boneSoft || '#fafafa' : C.textMute,
              },
            },
            counts[f.key]
          )
        )
      })
    ),
    matches.length === 0
      ? h(
          'div',
          {
            'data-testid': 'holdings-changes-empty-narrative',
            style: {
              padding: '20px 0',
              borderTop: `1px solid ${alpha(C.ink, '06')}`,
              borderBottom: `1px solid ${alpha(C.ink, '06')}`,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 13,
              color: C.textMute,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              lineHeight: 1.5,
            },
          },
          '這個分類今天沒有異動 — 切換上方標籤看其他。'
        )
      : matches.map((c, i) => renderMatchCard(c, i === matches.length - 1)),
    others.length > 0 &&
      h(
        'div',
        { style: { marginTop: 16 } },
        h(
          'button',
          {
            type: 'button',
            'data-testid': 'holdings-changes-others-toggle',
            'aria-expanded': expanded,
            'aria-controls': 'holdings-changes-others-content',
            onClick: () => setExpanded((prev) => !prev),
            style: {
              width: '100%',
              textAlign: 'left',
              padding: '12px 16px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 8,
              border: `1px dashed ${alpha(C.ink, '18')}`,
              background: 'transparent',
              cursor: 'pointer',
              fontFamily: 'inherit',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              color: C.textSec,
            },
          },
          expanded
            ? `收起另外 ${others.length} 檔`
            : `另外 ${others.length} 檔 · ${othersHelper(filter, others)}`
        ),
        expanded &&
          h(
            'div',
            {
              id: 'holdings-changes-others-content',
              'data-testid': 'holdings-changes-others-content',
              style: { marginTop: 8 },
            },
            others.map((c, i) => renderMatchCard(c, i === others.length - 1))
          )
      )
  )
}

/**
 * Anomalies Section
 * @param {{ anomalies?: any[], viewMode?: string }} props
 */
export function AnomaliesSection({ anomalies, viewMode = 'retail' }) {
  if (!anomalies || anomalies.length === 0) return null
  if (!isViewModeEnabled('showPerStockDiff', viewMode)) {
    const counts = countChangeDirections(anomalies, (item) => item?.changePct)
    return h(AggregateDailySummary, {
      title: '異常波動',
      subtitle: '個股異常已壓縮為組合層級統計。',
      totalStocks: anomalies.length,
      positiveCount: counts.upCount,
      negativeCount: counts.downCount,
      flatCount: counts.flatCount,
      missingChangeCount: counts.missingCount,
    })
  }

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.amber, '40')}` },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, `異常波動 (>3%)`),
    anomalies.map((a) =>
      h(
        'div',
        {
          key: a.code,
          style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' },
        },
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('span', { style: { fontSize: 12, color: C.text } }, a.name),
        h(
          'span',
          {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            style: { fontSize: 12, fontWeight: 600, color: pc(a.changePct) },
          },
          formatSignedPct(a.changePct)
        )
      )
    )
  )
}

/**
 * Event Correlations Section
 * @param {{ correlations?: any[], viewMode?: string }} props
 */
export function EventCorrelations({ correlations, viewMode = 'retail' }) {
  if (!correlations || correlations.length === 0) return null
  if (!isViewModeEnabled('showPerStockDiff', viewMode)) {
    const relatedStocks = new Set(
      correlations.flatMap((item) =>
        Array.isArray(item?.relatedStocks) ? item.relatedStocks.map((stock) => stock?.code) : []
      )
    )
    const relatedStockMap = new Map()
    let anonIndex = 0
    for (const item of correlations) {
      for (const stock of Array.isArray(item?.relatedStocks) ? item.relatedStocks : []) {
        const key = stock?.code ? String(stock.code) : `__anon_${anonIndex++}`
        const existing = relatedStockMap.get(key)
        if (!existing || parseFormattedNumber(existing?.changePct) == null) {
          relatedStockMap.set(key, stock)
        }
      }
    }
    const { missingCount: missingChangeCount } = countChangeDirections(
      Array.from(relatedStockMap.values()),
      (stock) => stock?.changePct
    )
    let positiveCount = 0
    let negativeCount = 0
    let flatCount = 0
    for (const item of correlations) {
      const counts = countChangeDirections(item?.relatedStocks, (stock) => stock?.changePct)
      if (counts.upCount > 0) positiveCount += 1
      if (counts.downCount > 0) negativeCount += 1
      if (counts.flatCount > 0) flatCount += 1
    }
    return h(AggregateDailySummary, {
      title: '事件連動分析',
      subtitle: '事件關聯已壓縮為組合層級摘要。',
      totalStocks: relatedStocks.size,
      positiveCount,
      negativeCount,
      flatCount,
      missingChangeCount,
    })
  }

  return h(
    Card,
    {
      style: { marginBottom: 8, borderLeft: `3px solid ${alpha(C.ink, '40')}` },
    },
    h('div', { style: { ...lbl, color: C.textSec } }, '事件連動分析'),
    correlations.map((ec) =>
      h(
        'div',
        {
          key: ec.id,
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          style: { marginBottom: 8, background: C.surface, borderRadius: 7, padding: '8px 8px' },
        },
        h(
          'div',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          { style: { fontSize: 11, fontWeight: 500, color: C.text, marginBottom: 4 } },
          ec.title
        ),
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 12, color: C.textMute, marginBottom: 4 } }, ec.date),
        ec.relatedStocks.map((s) =>
          h(
            'div',
            {
              key: s.code,
              style: { display: 'flex', justifyContent: 'space-between', padding: '4px 0' },
            },
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('span', { style: { fontSize: 12, color: C.textSec } }, s.name),
            h(
              'span',
              {
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                style: { fontSize: 12, fontWeight: 600, color: pc(s.changePct) },
              },
              formatSignedPct(s.changePct)
            )
          )
        )
      )
    )
  )
}

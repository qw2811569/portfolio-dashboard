// @ts-check
import { createElement as h } from 'react'
import { C, alpha } from '../../theme.js'
import { Card } from '../common'
import { IND_COLOR, STOCK_META } from '../../seedData.js'
import { getHoldingDisplayMetric } from '../../lib/holdingDisplayMetrics.js'

const lbl = {
  fontSize: 12,
  color: C.textMute,
  letterSpacing: '0.06em',
  fontWeight: 600,
  marginBottom: 4,
}

/**
 * Portfolio Health Check
 */
export function PortfolioHealthCheck({ holdings }) {
  if (!holdings || holdings.length === 0) return null
  const metricByCode = new Map(
    holdings.map((holding) => [String(holding?.code || '').trim(), getHoldingDisplayMetric(holding)])
  )
  const getPricedValue = (holding) => {
    const metric = metricByCode.get(String(holding?.code || '').trim())
    return Number.isFinite(metric?.value) ? Math.max(0, metric.value) : null
  }
  const missingPriceCount = holdings.filter((holding) => getPricedValue(holding) == null).length

  // Industry distribution
  const indMap = {}
  holdings.forEach((h) => {
    const m = STOCK_META[h.code]
    if (!m) return
    const value = getPricedValue(h)
    if (value == null) return
    indMap[m.industry] = (indMap[m.industry] || 0) + value
  })
  const indArr = Object.entries(indMap).sort((a, b) => b[1] - a[1])
  const indTotal = indArr.reduce((s, x) => s + x[1], 0) || 1

  // Strategy distribution
  const stratMap = {}
  holdings.forEach((h) => {
    const m = STOCK_META[h.code]
    if (!m) return
    stratMap[m.strategy] = (stratMap[m.strategy] || 0) + 1
  })

  // Period distribution
  const periodMap = {}
  holdings.forEach((h) => {
    const m = STOCK_META[h.code]
    if (!m) return
    periodMap[m.period] = (periodMap[m.period] || 0) + 1
  })

  // Position distribution
  const posMap = {}
  holdings.forEach((h) => {
    const m = STOCK_META[h.code]
    if (!m) return
    const value = getPricedValue(h)
    if (value == null) return
    posMap[m.position] = (posMap[m.position] || 0) + value
  })

  // Industry concentration warnings
  const warnings = indArr.filter(([ind, val]) => {
    const count = holdings.filter((h) => STOCK_META[h.code]?.industry === ind).length
    return count >= 3 || val / indTotal > 0.25
  })

  return h(
    Card,
    { style: { marginBottom: 8 } },
    h('div', { style: lbl }, '投組健檢'),
    missingPriceCount > 0 &&
      h(
        'div',
        {
          style: {
            marginBottom: 8,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textMute,
          },
        },
        `未計價 ${missingPriceCount} 檔未納入占比`
      ),

    // Industry bar
    h(
      'div',
      {
        style: {
          display: 'flex',
          // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
          borderRadius: 4,
          overflow: 'hidden',
          height: 6,
          marginBottom: 8,
        },
      },
      indArr.map(([ind, val]) =>
        h('div', {
          key: ind,
          style: {
            width: `${(val / indTotal) * 100}%`,
            height: '100%',
            background: IND_COLOR[ind] || C.textMute,
          },
        })
      )
    ),

    // Industry labels
    h(
      'div',
      { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 } },
      indArr.map(([ind, val]) => {
        const pct = ((val / indTotal) * 100).toFixed(0)
        const count = holdings.filter((h) => STOCK_META[h.code]?.industry === ind).length
        const color = IND_COLOR[ind] || C.textMute
        return h(
          'span',
          {
            key: ind,
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              fontSize: 12,
              padding: '4px 8px',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              borderRadius: 6,
              background: C.subtle,
              border: `1px solid ${C.border}`,
              color: C.textSec,
            },
          },
          h('span', {
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            style: { width: 6, height: 6, borderRadius: 3, background: color, flexShrink: 0 },
          }),
          `${ind} ${count}檔 ${pct}%`
        )
      })
    ),

    // Warnings
    warnings.length > 0 &&
      h(
        'div',
        {
          style: {
            background: C.amberBg,
            border: `1px solid ${alpha(C.amber, '20')}`,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            borderRadius: 6,
            padding: '4px 8px',
            marginBottom: 8,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            fontSize: 12,
            color: C.textSec,
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            lineHeight: 1.6,
          },
        },
        '產業集中：',
        warnings
          .map(([ind]) => {
            const count = holdings.filter((h) => STOCK_META[h.code]?.industry === ind).length
            return `${ind}(${count}檔)`
          })
          .join('、'),
        warnings.some(([, val]) => val / indTotal > 0.3) && ' — 建議分散風險'
      ),

    // Three column distributions
    h(
      'div',
      { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 } },
      h(
        'div',
        null,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '策略框架'),
        Object.entries(stratMap)
          .sort((a, b) => b[1] - a[1])
          .map(([s, n]) =>
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { key: s, style: { fontSize: 12, color: C.textSec, marginBottom: 4 } },
              s,
              ' ',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              h('span', { style: { color: C.text, fontWeight: 600 } }, n)
            )
          )
      ),
      h(
        'div',
        null,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '持有週期'),
        Object.entries(periodMap).map(([p, n]) =>
          h(
            'div',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            { key: p, style: { fontSize: 12, color: C.textSec, marginBottom: 4 } },
            p === '短' ? '短期' : p === '中' ? '中期' : p === '短中' ? '短中期' : '中長期',
            ' ',
            // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
            h('span', { style: { color: C.text, fontWeight: 600 } }, n)
          )
        )
      ),
      h(
        'div',
        null,
        // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
        h('div', { style: { fontSize: 11, color: C.textMute, marginBottom: 4 } }, '持倉定位'),
        Object.entries(posMap)
          .sort((a, b) => b[1] - a[1])
          .map(([p, val]) =>
            h(
              'div',
              // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
              { key: p, style: { fontSize: 12, color: C.textSec, marginBottom: 4 } },
              p,
              ' ',
              h(
                'span',
                // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
                { style: { color: C.text, fontWeight: 600 } },
                `${((val / indTotal) * 100).toFixed(0)}%`
              )
            )
          )
      )
    )
  )
}

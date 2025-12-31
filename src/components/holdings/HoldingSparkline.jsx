// @ts-check
import { createElement as h, useId } from 'react'
import { toNullableNumber } from '../../lib/numericUtils.js'

const SPARKLINE_WIDTH = 80
const SPARKLINE_HEIGHT = 28
const SPARKLINE_PADDING = 3

function toCloseNumber(point) {
  const raw = point?.close ?? point?.price ?? point?.value ?? point?.close_price ?? null
  return toNullableNumber(raw)
}

export function normalizeHoldingSparklineHistory(history = []) {
  return (Array.isArray(history) ? history : [])
    .map((point, index) => {
      const close = toCloseNumber(point)
      if (close == null) return null

      return {
        date: point?.date || point?.day || point?.trading_date || `point-${index}`,
        close,
      }
    })
    .filter(Boolean)
    .slice(-30)
}

export function getHoldingSparklineTrend(history = []) {
  const data = normalizeHoldingSparklineHistory(history)
  if (data.length < 5) return null

  return data[data.length - 1].close >= data[0].close ? 'var(--positive)' : 'var(--negative)'
}

function buildSparklineGeometry(data, width, height) {
  const closes = data.map((point) => point.close)
  const min = Math.min(...closes)
  const max = Math.max(...closes)
  const range = max - min || Math.max(max, 1)
  const usableWidth = Math.max(1, width - SPARKLINE_PADDING * 2)
  const usableHeight = Math.max(1, height - SPARKLINE_PADDING * 2)

  const points = data.map((point, index) => {
    const x =
      SPARKLINE_PADDING + (data.length === 1 ? 0 : (index / (data.length - 1)) * usableWidth)
    const y = SPARKLINE_PADDING + (1 - (point.close - min) / range) * usableHeight
    return { x, y }
  })
  const linePath = points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`)
    .join(' ')
  const areaPath = `${linePath} L${points[points.length - 1].x},${height - SPARKLINE_PADDING} L${points[0].x},${height - SPARKLINE_PADDING} Z`

  return { points, linePath, areaPath }
}

export default function HoldingSparkline({
  history = [],
  color = null,
  width = SPARKLINE_WIDTH,
  height = SPARKLINE_HEIGHT,
}) {
  const gradientId = `holding-sparkline-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const data = normalizeHoldingSparklineHistory(history)
  const trend = getHoldingSparklineTrend(data)

  if (!trend || data.length < 5) {
    // eslint-disable-next-line codebase-rules/no-style-typography -- legacy/2026-05-03
    return h('span', { style: { fontSize: 12, color: 'var(--iron, #838585)' } }, '—')
  }

  const stroke = color || trend
  const strokeTone = String(stroke || '')
    .trim()
    .toLowerCase()
  const isPositiveTone =
    strokeTone.includes('positive') ||
    strokeTone.includes('cta') ||
    strokeTone === '#ec662d' ||
    strokeTone === '#ef7d2f' ||
    (!color && trend === 'var(--positive)')
  const { points, linePath, areaPath } = buildSparklineGeometry(data, width, height)
  const lastPoint = points[points.length - 1]

  return h(
    'svg',
    {
      className: 'holding-sparkline',
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': '近期待收盤價走勢',
      'data-source': 'history',
      style: {
        display: 'block',
        overflow: 'visible',
      },
    },
    h(
      'defs',
      null,
      h(
        'linearGradient',
        {
          id: gradientId,
          x1: '0',
          x2: '0',
          y1: '0',
          y2: '1',
        },
        h('stop', { offset: '0%', stopColor: stroke, stopOpacity: 0.2 }),
        h('stop', { offset: '100%', stopColor: stroke, stopOpacity: 0 })
      )
    ),
    h('path', {
      d: areaPath,
      fill: `url(#${gradientId})`,
      opacity: 1,
    }),
    h('path', {
      d: linePath,
      fill: 'none',
      stroke,
      strokeWidth: 1.6,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      opacity: 1,
      style: {
        filter: isPositiveTone
          ? 'drop-shadow(0 2px 5px rgba(236, 102, 45, 0.16))'
          : 'drop-shadow(0 2px 5px rgba(60, 60, 60, 0.12))',
      },
    }),
    h('circle', {
      cx: lastPoint.x,
      cy: lastPoint.y,
      r: 2.8,
      fill: stroke,
      stroke: 'var(--bone-soft, #fafafa)',
      strokeWidth: 1.5,
    })
  )
}

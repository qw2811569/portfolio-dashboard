/* eslint-disable codebase-rules/no-style-typography -- ticket=ui-price-position-bar reason=positional-strip-typography-class-tbd-phase-a5 */
// @ts-check
/**
 * PricePositionBar · UI #1 (Wave 6 follow-up).
 *
 * Four-anchor price coordinate strip for the holding-detail drawer that
 * replaces the inline "成本 · 現價" text + sparkline with a positional
 * visualization showing where the current price sits between the 52-week
 * low, the entry cost, and the target.
 *
 *   [52W 低]──[成本]══════════●═══════[目標]
 *                  cost           current     dashed-to-target
 *
 *   Bottom summary line (color-matched to gain/loss):
 *     +X.X% 超過成本 · 距目標 Y.Y%   (up)
 *     -X.X% 低於成本 · 距目標 Y.Y%   (down)
 *
 * Data wiring contract — caller must supply real values from the holding
 * dossier (NOT hardcoded). The component does pure rendering; no fetching.
 *
 * Typography disable: this file uses positional inline styles
 * (fontSize/letterSpacing/fontWeight/borderRadius/boxShadow) tightly bound
 * to the marker geometry. Until the design system exposes a positional
 * "data-strip" class set, the disable is the pragmatic option.
 *
 * Mobile follow-up: per spec, narrow viewports should stack labels above
 * the bar to avoid overlap when cost/current/target are close together.
 * The current impl uses `position: absolute` with `left: X%` so labels can
 * collide on ≤ 320px width when anchors cluster. Tracked for the
 * integration PR (where the drawer's actual container width is known).
 */
import { C, alpha } from '../../theme.js'
import { calculateHoldingReturnPct, roundReturnPctForDisplay } from '../../lib/holdingMath.js'
import {
  parseFormattedNumber,
  toNullableNumber,
  roundForSignedDisplay,
} from '../../lib/numericUtils.js'

const FULL_52W_MIN_TRADING_DAYS = 200

function formatPrice(value) {
  const num = toNullableNumber(value)
  if (num == null) return ''
  const abs = Math.abs(num)
  const maxDigits = abs < 10 ? 2 : Number.isInteger(num) ? 0 : 2
  const minDigits = abs < 1 ? 2 : 0
  return `$${num.toLocaleString('zh-TW', {
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  })}`
}

function labelAnchorStyle(pct) {
  if (pct <= 12) return { left: `${Math.max(0, pct)}%`, transform: 'none' }
  if (pct >= 88) return { right: `${Math.max(0, 100 - pct)}%`, transform: 'none' }
  return { left: `${pct}%`, transform: 'translateX(-50%)' }
}

function formatPercent(value) {
  // Round before choosing the sign so a price fractionally below cost (rounds to 0.0%) renders "0.0%"
  // instead of a self-contradictory "−0.0% 低於成本" (SCAN-R4 signed-zero root cause).
  const number = roundForSignedDisplay(value, 1)
  if (number == null) return ''
  const sign = number >= 0 ? '+' : '−'
  return `${sign}${Math.abs(number).toFixed(1)}%`
}

/**
 * Compute summary-line copy from cost / current / target.
 *
 * @param {{ cost: number | string | null, currentPrice: number | string | null, targetPrice: number | string | null }} input
 * @returns {{ text: string, isUp: boolean | null, gainPct: number | null, gapPct: number | null }}
 */
export function computePricePositionSummary({ cost, currentPrice, targetPrice }) {
  const parsedCost = parseFormattedNumber(cost)
  const parsedCurrent = parseFormattedNumber(currentPrice)
  const parsedTarget = parseFormattedNumber(targetPrice)
  if (parsedCost == null || parsedCurrent == null || parsedCost <= 0 || parsedCurrent <= 0) {
    return { text: '', isUp: null, gainPct: null, gapPct: null }
  }
  const rawGainPct = calculateHoldingReturnPct(parsedCurrent, 1, parsedCost)
  const gainPct = roundReturnPctForDisplay(rawGainPct, 1)
  if (gainPct == null) {
    return { text: '', isUp: null, gainPct: rawGainPct, gapPct: null }
  }
  // Decide the up/down/flat label from the DISPLAY-rounded gain, so a price fractionally below cost that
  // rounds to 0.0% reads "0.0% 貼近成本" instead of a self-contradictory "−0.0% 低於成本" (SCAN-R4).
  const displayGain = roundForSignedDisplay(gainPct, 1) ?? 0
  const isUp = displayGain > 0 ? true : displayGain < 0 ? false : null
  const overUnder = displayGain === 0 ? '貼近成本' : isUp ? '超過成本' : '低於成本'
  if (parsedTarget == null || parsedTarget <= 0) {
    return {
      text: `${formatPercent(gainPct)} ${overUnder}`,
      isUp,
      gainPct: rawGainPct,
      gapPct: null,
    }
  }
  if (parsedCurrent >= parsedTarget) {
    return {
      text: `${formatPercent(gainPct)} ${overUnder} · 已達目標`,
      isUp,
      gainPct: rawGainPct,
      gapPct: 0,
    }
  }
  const gapPct = ((parsedTarget - parsedCurrent) / parsedCurrent) * 100
  return {
    text: `${formatPercent(gainPct)} ${overUnder} · 距目標 ${gapPct.toFixed(1)}%`,
    isUp,
    gainPct: rawGainPct,
    gapPct,
  }
}

/**
 * Map a price value to a 0-100 percentage along the bar based on domain.
 * Clamps to [0, 100]. Returns null when domain is degenerate.
 *
 * @param {number} value
 * @param {number} domainMin
 * @param {number} domainMax
 * @returns {number | null}
 */
export function priceToPercent(value, domainMin, domainMax) {
  if (!Number.isFinite(value) || !Number.isFinite(domainMin) || !Number.isFinite(domainMax)) {
    return null
  }
  const span = domainMax - domainMin
  if (span <= 0) return null
  const pct = ((value - domainMin) / span) * 100
  if (pct < 0) return 0
  if (pct > 100) return 100
  return pct
}

/**
 * @param {{
 *   low52w?: number | string | null,
 *   high52w?: number | string | null,
 *   cost?: number | string | null,
 *   currentPrice?: number | string | null,
 *   targetPrice?: number | string | null,
 *   rangeLabel?: string | null,
 *   rangeSampleCount?: number | string | null,
 * }} props
 */
export function PricePositionBar({
  low52w,
  high52w = null,
  cost,
  currentPrice,
  targetPrice,
  rangeLabel = null,
  rangeSampleCount = null,
}) {
  const lowRaw = toNullableNumber(low52w)
  const highRaw = toNullableNumber(high52w)
  const costN = parseFormattedNumber(cost)
  const current = parseFormattedNumber(currentPrice)
  const targetRaw = toNullableNumber(targetPrice)
  const normalizedRangeLabel = String(rangeLabel || '').trim()
  const sampleCount = toNullableNumber(rangeSampleCount)
  const isShortWindow =
    sampleCount != null && sampleCount > 0 && sampleCount < FULL_52W_MIN_TRADING_DAYS
  const isCloseOnly = normalizedRangeLabel === '52週收盤區間'
  const captionLabel =
    isShortWindow && isCloseOnly
      ? `近 ${sampleCount} 天收盤區間`
      : normalizedRangeLabel || '價格位置'
  const lowLabelText = isShortWindow
    ? isCloseOnly
      ? `近 ${sampleCount} 天收盤低`
      : `近 ${sampleCount} 天最低`
    : isCloseOnly
      ? '收盤低'
      : '52W 低'
  const highLabelText = isShortWindow
    ? isCloseOnly
      ? `近 ${sampleCount} 天收盤高`
      : `近 ${sampleCount} 天最高`
    : isCloseOnly
      ? '收盤高'
      : '52W 高'
  // Audit 2026-05-18: dossier often returns targetPrice=0 for stocks
  // without analyst targets (warrants, ETFs, niche cap). target=0 is
  // semantically "no target", NOT $0. Treating it as a valid price would
  // pin the target marker + label to the bar's left edge (x=0%), where
  // it collides with the 52W low marker. Same defensive zero-guard for
  // low52w (no usable history). toNullableNumber preserves 0, so
  // numeric 0 inputs; we need a stricter "must be positive price" gate
  // for the rendering math.
  const low = lowRaw != null && lowRaw > 0 ? lowRaw : null
  const high = highRaw != null && highRaw > 0 ? highRaw : null
  const target = targetRaw != null && targetRaw > 0 ? targetRaw : null

  // Graceful degrade · audit 2026-05-18: previous gate required low52w + cost +
  // currentPrice ALL non-null, so any 52w fetch lag/error rendered the whole
  // bar as "價格資料不完整" even when cost+current+target were fine. Spec said
  // graceful degrade. Now: require at least cost + currentPrice; missing anchors
  // are simply not painted (no 52w tick → no 52w label · no target → no dashed
  // segment · etc).
  if (costN == null || current == null || costN <= 0 || current <= 0) {
    return (
      <div
        data-testid="price-position-bar"
        data-state="incomplete"
        style={{ color: C.textMute, padding: '8px 0' }}
      >
        價格資料不完整
      </div>
    )
  }

  const summary = computePricePositionSummary({
    cost: costN,
    currentPrice: current,
    targetPrice: target,
  })
  // Tri-state accent: a holding that rounds to 0.0% (isUp === null, "貼近成本") gets a neutral iron accent,
  // not the up-green it would inherit from the old `=== false ? down : up` fallthrough (SCAN-R4).
  const accentColor = summary.isUp === true ? C.up : summary.isUp === false ? C.down : C.neutralIron

  // Bar domain anchor: prefer 52W low (true bottom of trading range); fall back
  // to the lower of [cost, current] minus 10% so the bar still has a sensible
  // left edge when 52w isn't available yet.
  const fallbackLow = Math.min(costN, current) * 0.9
  const domainLow = low != null ? low : fallbackLow
  // Bar domain top: include 52W high when known so the current dot never looks pinned at the peak.
  const candidates = [high, target, current, costN].filter((v) => v != null)
  const rawMax = candidates.length > 0 ? Math.max(...candidates) : current
  const domainMax = high != null && high >= rawMax ? high : rawMax * 1.05

  const lowPct = low != null ? priceToPercent(low, domainLow, domainMax) : null
  const highPct = high != null ? priceToPercent(high, domainLow, domainMax) : null
  const costPct = priceToPercent(costN, domainLow, domainMax)
  const currentPct = priceToPercent(current, domainLow, domainMax)
  const targetPct = target != null ? priceToPercent(target, domainLow, domainMax) : null

  // Label collision stagger (audit 2026-05-18): when two anchors are within
  // 8% of each other on the bar, their absolutely-positioned labels overlap
  // visually. Assign each label a vertical "row" so clustered labels stack
  // away from the bar instead of crashing into each other. Above-bar labels
  // (52W低/成本/目標) row 0 = closest to bar; below-bar prices same idea.
  function assignRows(positions) {
    const entries = positions
      .filter((p) => p.pct != null)
      .map((p) => ({ ...p, row: 0 }))
      .sort((a, b) => a.pct - b.pct)
    for (let i = 0; i < entries.length; i += 1) {
      let row = 0
      for (let j = 0; j < i; j += 1) {
        if (Math.abs(entries[i].pct - entries[j].pct) < 8 && entries[j].row === row) {
          row = entries[j].row + 1
        }
      }
      entries[i].row = row
    }
    return Object.fromEntries(entries.map((e) => [e.id, e.row]))
  }
  const topRowAssignment = assignRows([
    { id: 'low', pct: lowPct },
    { id: 'cost', pct: costPct },
    { id: 'target', pct: targetPct },
    { id: 'high', pct: highPct },
  ])
  const bottomRowAssignment = assignRows([
    { id: 'low', pct: lowPct },
    { id: 'current', pct: currentPct },
    { id: 'target', pct: targetPct },
    { id: 'high', pct: highPct },
  ])
  const TOP_ROW_GAP = 16
  const BOTTOM_ROW_GAP = 18
  const topOffsetFor = (id) => -18 - (topRowAssignment[id] || 0) * TOP_ROW_GAP
  const bottomOffsetFor = (id) => 24 + (bottomRowAssignment[id] || 0) * BOTTOM_ROW_GAP
  // Codex R1 P1: reserve vertical space for the stacked label rows so the
  // outer container expands instead of overflowing into adjacent UI. Compute
  // max row depth per side; add ~16-18 px per extra row.
  const maxTopRow = Math.max(
    0,
    ...Object.values(topRowAssignment).filter((r) => Number.isFinite(r))
  )
  const maxBottomRow = Math.max(
    0,
    ...Object.values(bottomRowAssignment).filter((r) => Number.isFinite(r))
  )
  const extraTopReserve = maxTopRow * TOP_ROW_GAP
  const extraBottomReserve = maxBottomRow * BOTTOM_ROW_GAP

  // Codex R2 P1 fix: margin-collapse means `marginTop` on the bar div folded
  // into `max(captionMB, barMT)` instead of summing. Move the top reserve
  // into the caption's marginBottom (so the visible gap = 14 + reserve
  // computes correctly · vertical margins from adjacent block siblings still
  // collapse to the larger, so we put the WHOLE intended gap on one side).
  // Bottom reserve stays on bar div's marginBottom — that one has no adjacent
  // collapsing margin from the next sibling (summary div uses marginTop).
  const captionMarginBottom = 14 + extraTopReserve
  return (
    <div
      data-testid="price-position-bar"
      data-state={summary.isUp === true ? 'up' : summary.isUp === false ? 'down' : 'flat'}
    >
      <div
        style={{
          color: C.textMute,
          fontSize: 11,
          letterSpacing: 2,
          marginBottom: captionMarginBottom,
        }}
      >
        {captionLabel}
      </div>

      {/* Bar track */}
      <div
        style={{
          position: 'relative',
          height: 28,
          marginBottom: 24 + extraBottomReserve,
        }}
      >
        {/* Background track */}
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: '50%',
            transform: 'translateY(-50%)',
            height: 4,
            background: alpha(C.ink, '14'),
          }}
        />

        {/* Filled portion from cost to current */}
        {costPct != null && currentPct != null && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: `${Math.min(costPct, currentPct)}%`,
              right: `${100 - Math.max(costPct, currentPct)}%`,
              top: '50%',
              transform: 'translateY(-50%)',
              height: 4,
              background: accentColor,
            }}
          />
        )}

        {/* Dashed portion from current to target */}
        {targetPct != null && currentPct != null && targetPct > currentPct && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: `${currentPct}%`,
              right: `${100 - targetPct}%`,
              top: '50%',
              transform: 'translateY(-50%)',
              height: 0,
              borderTop: `2px dashed ${alpha(accentColor, '80')}`,
            }}
          />
        )}

        {/* 52W low tick */}
        {lowPct != null && (
          <div
            data-marker="low52w"
            aria-label={`${lowLabelText} ${formatPrice(low)}`}
            style={{
              position: 'absolute',
              left: `${lowPct}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 2,
              height: 12,
              background: alpha(C.ink, '60'),
            }}
          />
        )}

        {/* 52W high tick */}
        {highPct != null && (
          <div
            data-marker="high52w"
            aria-label={`${highLabelText} ${formatPrice(high)}`}
            style={{
              position: 'absolute',
              left: `${highPct}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 2,
              height: 12,
              background: alpha(C.ink, '60'),
            }}
          />
        )}

        {/* Cost tick */}
        {costPct != null && (
          <div
            data-marker="cost"
            style={{
              position: 'absolute',
              left: `${costPct}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 2,
              height: 18,
              background: C.ink,
            }}
          />
        )}

        {/* Current price dot with glow */}
        {currentPct != null && (
          <div
            data-marker="current"
            style={{
              position: 'absolute',
              left: `${currentPct}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: accentColor,
              boxShadow: `0 0 0 4px ${alpha(accentColor, '40')}`,
            }}
          />
        )}

        {/* Target tick */}
        {targetPct != null && (
          <div
            data-marker="target"
            style={{
              position: 'absolute',
              left: `${targetPct}%`,
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 2,
              height: 14,
              background: accentColor,
            }}
          />
        )}

        {/* Anchor labels above · each label gets its own row when clustered */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            top: 0,
            color: C.textMute,
            fontSize: 12,
            letterSpacing: 1,
            pointerEvents: 'none',
          }}
        >
          {lowPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(lowPct),
                top: topOffsetFor('low'),
                whiteSpace: 'nowrap',
              }}
            >
              {lowLabelText}
            </span>
          )}
          {costPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(costPct),
                top: topOffsetFor('cost'),
                whiteSpace: 'nowrap',
                color: C.ink,
              }}
            >
              成本
            </span>
          )}
          {targetPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(targetPct),
                top: topOffsetFor('target'),
                whiteSpace: 'nowrap',
                color: accentColor,
              }}
            >
              目標
            </span>
          )}
          {highPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(highPct),
                top: topOffsetFor('high'),
                whiteSpace: 'nowrap',
              }}
            >
              {highLabelText}
            </span>
          )}
        </div>

        {/* Price labels below · same row-stagger pattern for cluster avoidance */}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            top: 0,
            color: C.textMute,
            fontSize: 13,
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
          }}
        >
          {lowPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(lowPct),
                top: bottomOffsetFor('low'),
                whiteSpace: 'nowrap',
              }}
            >
              {formatPrice(low)}
            </span>
          )}
          {currentPct != null && (
            <span
              data-testid="price-position-current-label"
              style={{
                position: 'absolute',
                ...labelAnchorStyle(currentPct),
                top: bottomOffsetFor('current'),
                whiteSpace: 'nowrap',
                color: accentColor,
                fontWeight: 600,
              }}
            >
              {formatPrice(current)}
            </span>
          )}
          {targetPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(targetPct),
                top: bottomOffsetFor('target'),
                whiteSpace: 'nowrap',
              }}
            >
              {formatPrice(target)}
            </span>
          )}
          {highPct != null && (
            <span
              style={{
                position: 'absolute',
                ...labelAnchorStyle(highPct),
                top: bottomOffsetFor('high'),
                whiteSpace: 'nowrap',
              }}
            >
              {formatPrice(high)}
            </span>
          )}
        </div>
      </div>

      {/* Summary line */}
      <div
        data-testid="price-position-summary"
        style={{ marginTop: 24, fontSize: 14, fontWeight: 600, color: accentColor }}
      >
        {summary.text}
      </div>
    </div>
  )
}

export default PricePositionBar

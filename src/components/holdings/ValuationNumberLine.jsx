/* eslint-disable codebase-rules/no-style-typography -- ticket=charter-p4 reason=new-numberline-component/2026-05-24 */
// @ts-check
/**
 * Phase 6.7 R3 batch 2 commit 2 (Charter P4 R2 consensus): 3-method
 * valuation number-line component. Renders PER + PBR + Yield bands as
 * 3 layered horizontal strips on a shared price axis, with the current
 * price as a vertical hairline crossing all 3.
 *
 * Design per Qwen R2 Mockup A (audit at
 * `.tmp/2026-05-24-charter-p4-numberline-design/audit.md`):
 *   - 3 bands stacked vertically (~3px strip each + label row)
 *   - Total height ~93-110px
 *   - Shared horizontal price axis with 5% padding on each side
 *   - Current-price hairline (orange) crosses all 3 bands
 *   - Right-side per-band label: `$low – $high`
 *   - Bottom summary: median fair value + distance from current
 *
 * Fallback per Qwen R2 C.5:
 *   - 1 band only → render as single bar (Mockup C-style degradation)
 *   - 0 bands → render "資料補齊中" empty state
 *
 * Color palette per UI-UX-SPEC §1.1 (no red/green):
 *   - PER band fill: `alpha(C.ink, '10')` — neutral charcoal
 *   - PBR band fill: `alpha(C.cta, '14')` — brand orange
 *   - Yield band fill: `alpha(C.iron, '20')` — muted iron
 *   - Current-price hairline: `C.cta` orange
 *   - Distance text: `C.cta` when inside any band, `C.negative` deep-gray otherwise
 */
import { C, alpha } from '../../theme.js'
import { roundForSignedDisplay } from '../../lib/numericUtils.js'

const BAND_DEFS = [
  {
    id: 'per',
    label: 'PER',
    fullLabel: '本益比',
    fill: alpha(C.ink, '10'),
    dot: C.ink,
  },
  {
    id: 'pbr',
    label: 'PBR',
    fullLabel: '股價淨值比',
    fill: alpha(C.cta, '14'),
    dot: C.cta,
  },
  {
    id: 'yield',
    label: 'Yield',
    fullLabel: '殖利率反推',
    fill: alpha(C.iron, '20'),
    dot: C.iron,
  },
]

/**
 * Pick the bands that have full price bounds + a midPoint to render.
 * @param {{ per: any, pbr: any, yield: any }} input
 */
function selectRenderableBands(input) {
  const result = []
  for (const def of BAND_DEFS) {
    const data = input[def.id]
    if (!data) continue
    const { lowerBound, midPoint, upperBound } = data
    if (
      typeof lowerBound === 'number' &&
      typeof midPoint === 'number' &&
      typeof upperBound === 'number' &&
      lowerBound > 0 &&
      midPoint >= lowerBound &&
      upperBound >= midPoint
    ) {
      result.push({ ...def, lowerBound, midPoint, upperBound })
    }
  }
  return result
}

/**
 * Compute the shared price axis domain from band bounds + current price, with
 * 5% padding.
 *
 * R3 fix (Codex R2 §1 + Qwen R1 §B.1): cap = 2.5 × MIN half-width across all
 * bands. The R2 attempt used median half-width, which for 2-band [tight, huge]
 * resolved to the HUGE half-width and provided no clipping at all — leaving
 * the most common drawer render path (usableBandCount === 2) broken. Using
 * MIN forces the widest outlier to be clipped most aggressively while keeping
 * tighter bands unclipped (their actual bounds are already inside the cap).
 *
 * `targetPrice` is deliberately NOT included in the domain (per Codex R2 §2):
 * a stale/manual outlier target (e.g., $10,000 on a $620 stock) would
 * re-introduce the same hijack from the other side. Instead the target marker
 * clamps via `priceToPercent` to the viewport edge; the aria-label still
 * announces the actual price.
 *
 * `currentPrice` IS included unbounded — it's the "you are here" anchor and
 * must always be positioned accurately for the user to make decisions.
 *
 * @param {Array<{lowerBound: number, midPoint: number, upperBound: number}>} bands
 * @param {number | null | undefined} currentPrice
 */
function computeDomain(bands, currentPrice) {
  if (bands.length === 0) return null
  // R4 fix (Codex R3 §1): filter zero-width bands BEFORE picking the MIN
  // reference. `selectRenderableBands` accepts `lowerBound === midPoint ===
  // upperBound` (degenerate band from flat percentile rounding). If such a
  // band exists, halfWidths[0] = 0, cap = 0, and clipping is disabled for
  // EVERY band — reopening the R2 sliver hijack. Filter zeros so a mix of
  // [degenerate, tight, huge] still uses `tight` as the reference.
  const halfWidths = bands
    .map((b) => Math.max(b.midPoint - b.lowerBound, b.upperBound - b.midPoint))
    .filter((w) => w > 0)
    .sort((a, b) => a - b)
  const refHalfWidth = halfWidths[0] || 0
  // Allow 2.5× breathing room: tighter bands stay unclipped (their bounds are
  // already inside [midPoint - cap, midPoint + cap]); wider outliers get
  // clipped to that range.
  const cap = refHalfWidth * 2.5
  let min = Infinity
  let max = -Infinity
  for (const band of bands) {
    const clipLower = cap > 0 ? Math.max(band.lowerBound, band.midPoint - cap) : band.lowerBound
    const clipUpper = cap > 0 ? Math.min(band.upperBound, band.midPoint + cap) : band.upperBound
    if (clipLower < min) min = clipLower
    if (clipUpper > max) max = clipUpper
  }
  if (typeof currentPrice === 'number' && currentPrice > 0) {
    if (currentPrice < min) min = currentPrice
    if (currentPrice > max) max = currentPrice
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null
  // R5 fix (Codex R4 §P1): all-same-point degenerate bands (e.g., flat
  // historical percentile collapses all bounds to the same price) used to
  // return null here. Synthesize a ±5% domain around the single price so the
  // bands still render as 0.5%-wide marks on a meaningful axis.
  if (min === max) {
    const anchor = min
    const synthSpan = Math.max(Math.abs(anchor) * 0.05, 1)
    return { min: anchor - synthSpan, max: anchor + synthSpan }
  }
  const span = max - min
  const padding = span * 0.05
  return { min: min - padding, max: max + padding }
}

/**
 * Map a price to its X% position on the shared axis.
 * @param {number} price
 * @param {{min: number, max: number}} domain
 */
function priceToPercent(price, domain) {
  const span = domain.max - domain.min
  if (span <= 0) return 0
  const pct = ((price - domain.min) / span) * 100
  // Clamp 0-100 in case current price falls outside the band domain.
  if (pct < 0) return 0
  if (pct > 100) return 100
  return pct
}

function formatPrice(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${Math.round(value).toLocaleString('zh-TW')}`
}

function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 0) return (sorted[mid - 1] + sorted[mid]) / 2
  return sorted[mid]
}

/**
 * @param {{
 *   perBand?: any,
 *   pbrBand?: any,
 *   yieldBand?: any,
 *   currentPrice?: number | null,
 *   targetPrice?: number | null,
 *   targetLabel?: string,
 * }} props
 */
export default function ValuationNumberLine({
  perBand = null,
  pbrBand = null,
  yieldBand = null,
  currentPrice = null,
  targetPrice = null,
  targetLabel = '法人目標',
}) {
  const bands = selectRenderableBands({ per: perBand, pbr: pbrBand, yield: yieldBand })

  if (bands.length === 0) {
    return (
      <div
        data-testid="valuation-numberline-empty"
        style={{ padding: '12px 0', color: C.iron, fontSize: 13 }}
      >
        估值資料補齊中 — 歷史本益比 / 股價淨值比 / 殖利率樣本累積中
      </div>
    )
  }

  const domain = computeDomain(bands, currentPrice)
  if (!domain) {
    return (
      <div
        data-testid="valuation-numberline-empty"
        style={{ padding: '12px 0', color: C.iron, fontSize: 13 }}
      >
        估值區間重疊，無法繪製數線
      </div>
    )
  }

  const currentPct =
    typeof currentPrice === 'number' && currentPrice > 0
      ? priceToPercent(currentPrice, domain)
      : null

  const targetPct =
    typeof targetPrice === 'number' && targetPrice > 0 ? priceToPercent(targetPrice, domain) : null

  const fairValues = bands.map((b) => b.midPoint)
  const medianFair = median(fairValues)
  const distancePct =
    typeof currentPrice === 'number' &&
    currentPrice > 0 &&
    typeof medianFair === 'number' &&
    medianFair > 0
      ? ((currentPrice - medianFair) / medianFair) * 100
      : null
  const distanceDisplayPct =
    distancePct != null && Number.isFinite(distancePct)
      ? roundForSignedDisplay(distancePct, 1)
      : null

  // R2 fix (Codex R1 §3 + Qwen R1 §A.10): containment-based color semantics
  // per spec contract. C.cta when currentPrice is inside any band, C.negative
  // when outside ALL bands. Previous impl was sign-based (`distancePct < 0 ?
  // C.cta : C.negative`) which mislabeled in-band-above-median as "negative".
  const isInsideAnyBand =
    typeof currentPrice === 'number' &&
    currentPrice > 0 &&
    bands.some((b) => currentPrice >= b.lowerBound && currentPrice <= b.upperBound)
  const distanceColor = isInsideAnyBand ? C.cta : C.negative

  // NEW-RETRO-218-A11Y (full-sweep 2026-05-25): the chart needs a
  // full accessible summary that screen readers can announce — the
  // pre-fix `aria-label="估值數線"` was too generic, hiding band
  // count + current + median + target from AT users. Compose a
  // single sentence with the meaningful chart values; mark the
  // section as `role="img"` so AT treats descendant text as
  // presentational decoration rather than landing on each tick.
  const chartSummaryParts = []
  chartSummaryParts.push(`估值數線 · ${bands.length} 法疊圖`)
  if (currentPrice != null && Number.isFinite(currentPrice)) {
    chartSummaryParts.push(`現價 ${formatPrice(currentPrice)}`)
  }
  if (medianFair != null && Number.isFinite(medianFair)) {
    chartSummaryParts.push(`中位合理價 ${formatPrice(medianFair)}`)
  }
  if (targetPrice != null && Number.isFinite(targetPrice)) {
    // G5 B4: the root chart aria-label must use the same quality-aware targetLabel as the target
    // marker (line ~384), so screen readers don't call a single-source / sparse target 券商目標.
    chartSummaryParts.push(`${targetLabel} ${formatPrice(targetPrice)}`)
  }
  if (distanceDisplayPct != null) {
    const sign = distanceDisplayPct >= 0 ? '+' : ''
    chartSummaryParts.push(`距中位 ${sign}${distanceDisplayPct.toFixed(1)}%`)
  }
  const chartSummary = chartSummaryParts.join('，')

  return (
    <section
      data-testid="valuation-numberline"
      data-band-count={bands.length}
      role="img"
      aria-label={chartSummary}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '14px 0',
      }}
    >
      <div className="caps" style={{ color: C.iron, fontSize: 11, letterSpacing: '0.18em' }}>
        {bands.length === 3 ? '估值 · 三法疊圖' : `估值 · ${bands.length} 法`}
      </div>
      <div
        style={{
          position: 'relative',
          width: '100%',
        }}
      >
        {bands.map((band, index) => {
          const lowerPct = priceToPercent(band.lowerBound, domain)
          const upperPct = priceToPercent(band.upperBound, domain)
          const midPct = priceToPercent(band.midPoint, domain)
          return (
            <div
              key={band.id}
              data-testid={`valuation-band-${band.id}`}
              style={{
                position: 'relative',
                height: 18,
                marginBottom: index < bands.length - 1 ? 8 : 0,
              }}
            >
              {/* Method label (left, fixed-width column-ish) */}
              <div
                className="caps"
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  fontSize: 10,
                  letterSpacing: '0.16em',
                  color: C.iron,
                  width: 44,
                }}
              >
                {band.label}
              </div>
              {/* Track + band fill — leave 48px for left label, 90px for right range */}
              <div
                style={{
                  position: 'absolute',
                  left: 48,
                  right: 90,
                  top: 7,
                  height: 4,
                  background: alpha(C.ink, '08'),
                  borderRadius: 2,
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    left: `${lowerPct}%`,
                    width: `${Math.max(upperPct - lowerPct, 0.5)}%`,
                    top: 0,
                    height: 4,
                    background: band.fill,
                    borderRadius: 2,
                  }}
                />
                {/* Fair-value (midPoint) dot */}
                <div
                  data-testid={`valuation-band-${band.id}-midpoint`}
                  style={{
                    position: 'absolute',
                    left: `${midPct}%`,
                    top: -3,
                    width: 10,
                    height: 10,
                    borderRadius: '50%',
                    background: band.dot,
                    transform: 'translateX(-50%)',
                  }}
                />
              </div>
              {/* Right-side range label */}
              <div
                className="num"
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 1,
                  fontSize: 11,
                  color: C.textMute,
                  whiteSpace: 'nowrap',
                }}
              >
                {formatPrice(band.lowerBound)} – {formatPrice(band.upperBound)}
              </div>
            </div>
          )
        })}
        {/* R2 fix (Codex R1 §1 + Qwen R1 §A.7): broker-target 4th overlay
            marker per R2 commit-3 consensus. Dashed vertical to distinguish
            from solid current-price hairline.
            R3 fix (Codex R2 §2): target rendered BEFORE current so the solid
            orange current-price hairline stays on top when target ≈ current
            (collision case). */}
        {targetPct != null && (
          <div
            data-testid="valuation-numberline-target-price"
            aria-label={`${targetLabel} ${formatPrice(targetPrice)}`}
            style={{
              position: 'absolute',
              left: `calc(48px + (100% - 48px - 90px) * ${targetPct / 100})`,
              top: 0,
              bottom: 0,
              width: 0,
              borderLeft: `1.5px dashed ${C.ink}`,
              transform: 'translateX(-50%)',
              pointerEvents: 'none',
            }}
          />
        )}
        {/* Current-price vertical hairline crossing all bands */}
        {currentPct != null && (
          <div
            data-testid="valuation-numberline-current-price"
            aria-label={`現價 ${formatPrice(currentPrice)}`}
            style={{
              position: 'absolute',
              left: `calc(48px + (100% - 48px - 90px) * ${currentPct / 100})`,
              top: 0,
              bottom: 0,
              width: 1.5,
              background: C.cta,
              transform: 'translateX(-50%)',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
      {/* Summary line: median fair value + distance from current */}
      {medianFair != null && (
        <div
          data-testid="valuation-numberline-summary"
          style={{
            fontSize: 13,
            color: C.textMute,
            marginTop: 4,
          }}
        >
          <span style={{ color: C.text, fontWeight: 600 }}>
            {bands.length === 3
              ? '三法中位'
              : bands.length === 2
                ? '兩法中位'
                : `${bands.length} 法中位`}{' '}
            {formatPrice(medianFair)}
          </span>
          {distanceDisplayPct != null && (
            <>
              <span style={{ margin: '0 8px', color: C.iron }}>·</span>
              <span
                data-testid="valuation-numberline-distance"
                style={{
                  color: distanceColor,
                  fontWeight: 600,
                }}
              >
                現價距中位 {distanceDisplayPct >= 0 ? '+' : ''}
                {distanceDisplayPct.toFixed(1)}%
              </span>
            </>
          )}
        </div>
      )}
    </section>
  )
}

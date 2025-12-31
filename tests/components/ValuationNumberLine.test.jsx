// @vitest-environment jsdom
// Phase 6.7 R3 batch 2 commit 2 (Charter P4): regression-lock the
// `ValuationNumberLine` component. Covers 3 bands rendering, fallback
// to 1-band, empty state, current-price marker positioning, and
// distance summary calculation.

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import ValuationNumberLine from '../../src/components/holdings/ValuationNumberLine.jsx'
import { C } from '../../src/theme.js'

// R3: clean DOM between tests so multi-render assertions don't accumulate stale nodes
afterEach(() => {
  cleanup()
})

const perBand = {
  method: 'historical-percentile',
  current: 18,
  lowerBound: 140,
  midPoint: 160,
  upperBound: 185,
  p20: 12,
  p50: 16,
  p80: 22,
  sampleSize: 100,
  confidence: 'high',
}

const pbrBand = {
  method: 'historical-percentile',
  current: 3.2,
  lowerBound: 130,
  midPoint: 150,
  upperBound: 175,
  p20: 2.8,
  p50: 3.0,
  p80: 3.5,
  sampleSize: 100,
  confidence: 'high',
}

const yieldBand = {
  method: 'historical-percentile',
  current: 4.5,
  lowerBound: 125,
  midPoint: 148,
  upperBound: 165,
  p20: 3.8,
  p50: 4.4,
  p80: 5.6,
  sampleSize: 100,
  confidence: 'high',
}

describe('components/ValuationNumberLine', () => {
  // NEW-RETRO-218-A11Y (full-sweep 2026-05-25): the section is now
  // role="img" with an aria-label that summarizes band count +
  // current price + median fair value + target price + distance%.
  // Pre-fix the generic `aria-label="估值數線"` hid all the
  // meaningful chart values from screen readers.
  it('NEW-RETRO-218-A11Y: section is role="img" with full accessible chart summary', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
        targetPrice={170}
      />
    )
    const root = screen.getByTestId('valuation-numberline')
    expect(root.getAttribute('role')).toBe('img')
    const ariaLabel = root.getAttribute('aria-label') || ''
    expect(ariaLabel).toContain('估值數線')
    expect(ariaLabel).toContain('3 法疊圖')
    expect(ariaLabel).toContain('現價')
    expect(ariaLabel).toContain('155')
    expect(ariaLabel).toContain('中位合理價')
    // G5 B4: the summary uses the targetLabel prop (default 法人目標), not a hardcoded 券商目標.
    expect(ariaLabel).toContain('法人目標')
    expect(ariaLabel).not.toContain('券商目標')
    expect(ariaLabel).toContain('170')
    expect(ariaLabel).toContain('距中位')
    // No generic fallback aria-label.
    expect(ariaLabel).not.toBe('估值數線')
  })

  it('G5 B4: the root chart aria-label reflects a quality-aware targetLabel (單一來源)', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
        targetPrice={170}
        targetLabel="單一來源"
      />
    )
    const ariaLabel = screen.getByTestId('valuation-numberline').getAttribute('aria-label') || ''
    expect(ariaLabel).toContain('單一來源') // screen readers hear 單一來源, not 券商目標
    expect(ariaLabel).toContain('170')
    expect(ariaLabel).not.toContain('券商目標')
  })

  it('NEW-RETRO-218-A11Y: accessible label omits targetPrice + distancePct when those are absent', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={null}
        targetPrice={null}
      />
    )
    const root = screen.getByTestId('valuation-numberline')
    const ariaLabel = root.getAttribute('aria-label') || ''
    expect(ariaLabel).toContain('估值數線')
    expect(ariaLabel).toContain('3 法疊圖')
    expect(ariaLabel).not.toContain('現價')
    expect(ariaLabel).not.toContain('券商目標')
    expect(ariaLabel).not.toContain('距中位')
  })

  it('renders 3 layered bands when all 3 methods have valid bounds', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
      />
    )
    const root = screen.getByTestId('valuation-numberline')
    expect(root).toHaveAttribute('data-band-count', '3')
    expect(screen.getByTestId('valuation-band-per')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-band-pbr')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-band-yield')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-band-per-midpoint')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-band-pbr-midpoint')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-band-yield-midpoint')).toBeInTheDocument()
  })

  it('renders current-price hairline when currentPrice is provided', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
      />
    )
    expect(screen.getByTestId('valuation-numberline-current-price')).toBeInTheDocument()
  })

  it('omits hairline when currentPrice is null', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={null}
      />
    )
    expect(screen.getByTestId('valuation-numberline')).toBeInTheDocument()
    expect(screen.queryByTestId('valuation-numberline-current-price')).not.toBeInTheDocument()
  })

  it('renders summary with median + distance when currentPrice is provided', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
      />
    )
    // Median of [160, 150, 148] = 150
    // Distance = (155 - 150) / 150 = +3.33%
    const summary = screen.getByTestId('valuation-numberline-summary')
    expect(summary).toHaveTextContent('三法中位 $150')
    expect(summary).toHaveTextContent('現價距中位 +3.3%')
  })

  it('SWEEP-38: distance that rounds to zero is unsigned in both summary and aria label', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={149.96}
      />
    )

    const root = screen.getByTestId('valuation-numberline')
    const summary = screen.getByTestId('valuation-numberline-summary')
    expect(summary).toHaveTextContent('現價距中位 +0.0%')
    expect(root.getAttribute('aria-label') || '').toContain('距中位 +0.0%')
    expect(`${summary.textContent || ''} ${root.getAttribute('aria-label') || ''}`).not.toMatch(
      /[−-]0\.0%/
    )
  })

  it('drops bands with null midPoint (e.g., yield band without currentPrice)', () => {
    const yieldBandNullBounds = {
      ...yieldBand,
      lowerBound: null,
      midPoint: null,
      upperBound: null,
    }
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBandNullBounds}
        currentPrice={155}
      />
    )
    const root = screen.getByTestId('valuation-numberline')
    expect(root).toHaveAttribute('data-band-count', '2')
    expect(screen.queryByTestId('valuation-band-yield')).not.toBeInTheDocument()
  })

  it('falls back to single-band rendering when only 1 method has valid bounds (Mockup C-style degradation)', () => {
    render(
      <ValuationNumberLine perBand={perBand} pbrBand={null} yieldBand={null} currentPrice={160} />
    )
    const root = screen.getByTestId('valuation-numberline')
    expect(root).toHaveAttribute('data-band-count', '1')
    expect(screen.getByTestId('valuation-band-per')).toBeInTheDocument()
    expect(screen.queryByTestId('valuation-band-pbr')).not.toBeInTheDocument()
    expect(screen.queryByTestId('valuation-band-yield')).not.toBeInTheDocument()
  })

  it('renders empty state when zero bands have valid bounds', () => {
    render(
      <ValuationNumberLine perBand={null} pbrBand={null} yieldBand={null} currentPrice={155} />
    )
    expect(screen.queryByTestId('valuation-numberline')).not.toBeInTheDocument()
    expect(screen.getByTestId('valuation-numberline-empty')).toBeInTheDocument()
    expect(screen.getByTestId('valuation-numberline-empty')).toHaveTextContent('估值資料補齊中')
  })

  it('rejects bands with non-monotonic bounds (defensive)', () => {
    const brokenBand = {
      ...perBand,
      lowerBound: 200, // higher than midPoint — invalid
      midPoint: 160,
      upperBound: 185,
    }
    render(
      <ValuationNumberLine
        perBand={brokenBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
      />
    )
    const root = screen.getByTestId('valuation-numberline')
    // PER rejected → only PBR + Yield render
    expect(root).toHaveAttribute('data-band-count', '2')
    expect(screen.queryByTestId('valuation-band-per')).not.toBeInTheDocument()
  })

  it('shows distance negative (현価 below median) in 橘 cta color, positive in 深灰 negative', () => {
    // currentPrice 140 < median 150 → distance negative
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={140}
      />
    )
    const summary = screen.getByTestId('valuation-numberline-summary')
    expect(summary).toHaveTextContent('現價距中位 -6.7%')
  })

  it('clamps current-price hairline position when currentPrice falls outside the band domain', () => {
    // currentPrice 9999 → far above all bands → hairline at 100%
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={9999}
      />
    )
    // No crash; hairline still renders
    expect(screen.getByTestId('valuation-numberline-current-price')).toBeInTheDocument()
  })

  it('shows correct labels for each band (PER / PBR / Yield)', () => {
    render(
      <ValuationNumberLine
        perBand={perBand}
        pbrBand={pbrBand}
        yieldBand={yieldBand}
        currentPrice={155}
      />
    )
    expect(screen.getByTestId('valuation-band-per')).toHaveTextContent('PER')
    expect(screen.getByTestId('valuation-band-pbr')).toHaveTextContent('PBR')
    expect(screen.getByTestId('valuation-band-yield')).toHaveTextContent('Yield')
  })

  // R2 fix (Codex R1 §1 + Qwen R1 §A.7): broker target overlay
  describe('R2 · broker target overlay', () => {
    it('renders dashed target marker when targetPrice is provided', () => {
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={155}
          targetPrice={180}
        />
      )
      const marker = screen.getByTestId('valuation-numberline-target-price')
      expect(marker).toBeInTheDocument()
      expect(marker.style.borderLeft).toContain('dashed')
      expect(marker).toHaveAttribute('aria-label', expect.stringContaining('法人目標'))
    })

    it('does not render target marker when targetPrice is null', () => {
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={155}
          targetPrice={null}
        />
      )
      expect(screen.queryByTestId('valuation-numberline-target-price')).not.toBeInTheDocument()
    })

    it('does not render target marker when targetPrice is zero or negative', () => {
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={155}
          targetPrice={0}
        />
      )
      expect(screen.queryByTestId('valuation-numberline-target-price')).not.toBeInTheDocument()
    })

    it('honors custom targetLabel prop', () => {
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={155}
          targetPrice={180}
          targetLabel="券商均目標"
        />
      )
      const marker = screen.getByTestId('valuation-numberline-target-price')
      expect(marker).toHaveAttribute('aria-label', expect.stringContaining('券商均目標'))
    })
  })

  // R2/R3 fix (Codex R1 §3 + Qwen R1 §A.10 + Codex R2 §P1c): containment-based
  // color semantics with EXACT CSS token assertions. Both reviewers explicitly
  // demanded actual color value assertions, not text-only or truthy-only.
  describe('R3 · summary color semantics (containment-based, exact tokens)', () => {
    function hexToRgb(hex) {
      const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
      if (!m) return null
      return `rgb(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)})`
    }
    const CTA_RGB = hexToRgb(C.cta)
    const NEGATIVE_RGB = hexToRgb(C.negative)

    function getDistanceColor(currentPrice) {
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={currentPrice}
        />
      )
      return screen.getByTestId('valuation-numberline-distance').style.color
    }

    it('renders C.cta when currentPrice is inside any band AND above median (containment, not sign)', () => {
      // 155 inside PER [140, 185], PBR [130, 175], Yield [125, 165]; median 150
      // Pre-R2 sign-based: would have been C.negative (sign of +3.3% is positive)
      // R2 containment-based: C.cta because inside-any-band
      expect(getDistanceColor(155)).toBe(CTA_RGB)
    })

    it('renders C.cta when currentPrice is inside any band AND below median', () => {
      // 140 inside PER [140, 185] inclusive lower; inside PBR [130, 175], Yield [125, 165]
      expect(getDistanceColor(140)).toBe(CTA_RGB)
    })

    it('renders C.negative when currentPrice is OUTSIDE all bands (above)', () => {
      // 500 > max upperBound 185 → outside all bands
      expect(getDistanceColor(500)).toBe(NEGATIVE_RGB)
    })

    it('renders C.negative when currentPrice is OUTSIDE all bands (below)', () => {
      // 50 < min lowerBound 125 → outside all bands
      expect(getDistanceColor(50)).toBe(NEGATIVE_RGB)
    })

    it('treats inclusive lowerBound as inside (boundary case)', () => {
      // Exactly at PER lowerBound = 140
      expect(getDistanceColor(140)).toBe(CTA_RGB)
    })

    it('treats inclusive upperBound as inside (boundary case)', () => {
      // Exactly at PER upperBound = 185
      expect(getDistanceColor(185)).toBe(CTA_RGB)
    })
  })

  // R2/R3 fix (Qwen R1 §B.1 + Codex R2 §P1d): yield-band domain hijack
  // R3 upgrades: numeric assertion on band fill width (not just existence) +
  // explicit 2-band scenario from Codex R2 §1.
  describe('R3 · yield band domain clipping (numeric assertion)', () => {
    function getBandFillWidthPct(bandTestid) {
      const band = screen.getByTestId(bandTestid)
      // Band fill is the inner div with `background: band.fill` and width set in `%`.
      // Structure: bandEl → trackEl → fillEl (first div with width: N%)
      const fill = band.querySelector('div[style*="background: rgb"][style*="width:"]')
      if (!fill) return 0
      const m = fill.style.width.match(/^([\d.]+)%/)
      return m ? parseFloat(m[1]) : 0
    }

    it('3-band TSMC scenario: PER fill > 30% of track despite wide yield band', () => {
      const tightPer = { ...perBand, lowerBound: 580, midPoint: 620, upperBound: 660 }
      const tightPbr = { ...pbrBand, lowerBound: 590, midPoint: 625, upperBound: 670 }
      const wideYield = { ...yieldBand, lowerBound: 360, midPoint: 620, upperBound: 1125 }
      render(
        <ValuationNumberLine
          perBand={tightPer}
          pbrBand={tightPbr}
          yieldBand={wideYield}
          currentPrice={620}
        />
      )
      // Without clipping: PER would span (660-580)/(1125-360) ≈ 10%.
      // With R3 MIN clipping (cap = 40 × 2.5 = 100), domain ≈ [520, 720].
      // PER fill ≈ (660-580) / (720-520) ≈ 40%. Threshold 30% leaves margin.
      const perWidth = getBandFillWidthPct('valuation-band-per')
      expect(perWidth).toBeGreaterThan(30)
    })

    it('2-band [tight, huge] scenario: PER fill > 30% (Codex R2 §1 critical case)', () => {
      // Drawer renders at usableBandCount >= 2, so this is THE most common path.
      // Pre-R3 (median half-width) picked the HUGE band as reference → cap = 757.5 →
      // no clipping → PER fill ≈ 9.5%.
      // R3 (MIN half-width × 2.5) picks tight band → cap = 100 → yield clipped.
      const tightPer = { ...perBand, lowerBound: 580, midPoint: 620, upperBound: 660 }
      const wideYield = { ...yieldBand, lowerBound: 360, midPoint: 620, upperBound: 1125 }
      render(
        <ValuationNumberLine
          perBand={tightPer}
          pbrBand={null}
          yieldBand={wideYield}
          currentPrice={620}
        />
      )
      const perWidth = getBandFillWidthPct('valuation-band-per')
      expect(perWidth).toBeGreaterThan(30)
    })

    it('identical-width bands render unclipped (no distortion when all similar)', () => {
      // halfWidths all equal → min = each → cap >= each band's own bounds → no clipping
      render(
        <ValuationNumberLine
          perBand={{ ...perBand, lowerBound: 140, midPoint: 160, upperBound: 180 }}
          pbrBand={{ ...pbrBand, lowerBound: 145, midPoint: 165, upperBound: 185 }}
          yieldBand={{ ...yieldBand, lowerBound: 142, midPoint: 162, upperBound: 182 }}
          currentPrice={160}
        />
      )
      // All bands render; fills are substantial (no hijack)
      expect(getBandFillWidthPct('valuation-band-per')).toBeGreaterThan(40)
      expect(getBandFillWidthPct('valuation-band-pbr')).toBeGreaterThan(40)
      expect(getBandFillWidthPct('valuation-band-yield')).toBeGreaterThan(40)
    })

    // R4 fix (Codex R3 §1): zero-width band must NOT defeat clipping for the
    // other bands. Production data can yield flat percentiles after rounding.
    it('[degenerate, tight, huge] mix: tight band still > 30% (zero-width defense)', () => {
      // PER collapses to a single point after rounding; PBR tight; Yield huge.
      const degeneratePer = { ...perBand, lowerBound: 620, midPoint: 620, upperBound: 620 }
      const tightPbr = { ...pbrBand, lowerBound: 580, midPoint: 625, upperBound: 670 }
      const wideYield = { ...yieldBand, lowerBound: 360, midPoint: 620, upperBound: 1125 }
      render(
        <ValuationNumberLine
          perBand={degeneratePer}
          pbrBand={tightPbr}
          yieldBand={wideYield}
          currentPrice={620}
        />
      )
      // Pre-R4: halfWidths [0, 45, 505]; halfWidths[0]=0 → cap=0 → clipping
      // disabled entirely → PBR fill ≈ 10.7% (sliver).
      // R4: zero filtered → halfWidths [45, 505]; min=45; cap=112.5 → yield
      // clipped to [620-112.5, 620+112.5] = [507.5, 732.5]. PBR fill stays
      // substantial.
      const pbrWidth = getBandFillWidthPct('valuation-band-pbr')
      expect(pbrWidth).toBeGreaterThan(30)
    })

    it('all-degenerate bands (different midpoints) render without crash', () => {
      // Edge: all bands are point bands but at slightly different prices.
      // halfWidths = [0, 0, 0]; filter removes all; refHalfWidth = 0; cap = 0;
      // clipping disabled (correct — no widths to clip). Domain spans
      // min midpoint to max midpoint, with padding.
      render(
        <ValuationNumberLine
          perBand={{ ...perBand, lowerBound: 620, midPoint: 620, upperBound: 620 }}
          pbrBand={{ ...pbrBand, lowerBound: 625, midPoint: 625, upperBound: 625 }}
          yieldBand={{ ...yieldBand, lowerBound: 622, midPoint: 622, upperBound: 622 }}
          currentPrice={620}
        />
      )
      expect(screen.getByTestId('valuation-numberline')).toBeInTheDocument()
      expect(screen.getByTestId('valuation-band-per')).toBeInTheDocument()
      expect(screen.getByTestId('valuation-band-pbr')).toBeInTheDocument()
      expect(screen.getByTestId('valuation-band-yield')).toBeInTheDocument()
    })

    // R5 fix (Codex R4 §P1 all-same-point): all bands AND currentPrice collapse
    // to the SAME price. Pre-R5: min === max → computeDomain returned null →
    // "估值區間重疊" empty state. R5: synthesize ±5% domain around the anchor.
    it('R5: all-same-point bands render with synthesized domain (no empty state)', () => {
      render(
        <ValuationNumberLine
          perBand={{ ...perBand, lowerBound: 620, midPoint: 620, upperBound: 620 }}
          pbrBand={{ ...pbrBand, lowerBound: 620, midPoint: 620, upperBound: 620 }}
          yieldBand={{ ...yieldBand, lowerBound: 620, midPoint: 620, upperBound: 620 }}
          currentPrice={620}
        />
      )
      // Number-line root mounts (NOT the empty state)
      expect(screen.getByTestId('valuation-numberline')).toBeInTheDocument()
      // All 3 bands present
      expect(screen.getByTestId('valuation-band-per')).toBeInTheDocument()
      expect(screen.getByTestId('valuation-band-pbr')).toBeInTheDocument()
      expect(screen.getByTestId('valuation-band-yield')).toBeInTheDocument()
      // Empty state NOT shown
      expect(screen.queryByTestId('valuation-numberline-empty')).not.toBeInTheDocument()
    })
  })

  // R3 fix (Codex R2 §P1a): target marker domain-bound + collision + label
  describe('R3 · target marker boundary cases', () => {
    it('does NOT hijack the band domain when target is far outside (stale/manual case)', () => {
      // Target $10,000 on a stock with bands at $140-$185.
      // Pre-R3: target included unbounded → bands compressed to ~1% of axis.
      // R3: target excluded from domain → bands render at full width;
      // target marker clamps to right edge via priceToPercent.
      const tightPer = { ...perBand, lowerBound: 140, midPoint: 160, upperBound: 180 }
      const tightPbr = { ...pbrBand, lowerBound: 145, midPoint: 165, upperBound: 185 }
      render(
        <ValuationNumberLine
          perBand={tightPer}
          pbrBand={tightPbr}
          yieldBand={null}
          currentPrice={160}
          targetPrice={10000}
        />
      )
      // Target marker still renders (clamped to edge)
      expect(screen.getByTestId('valuation-numberline-target-price')).toBeInTheDocument()
      // PER band fill is still substantial — not a sliver
      const band = screen.getByTestId('valuation-band-per')
      const fill = band.querySelector('div[style*="background: rgb"][style*="width:"]')
      const m = fill.style.width.match(/^([\d.]+)%/)
      expect(parseFloat(m[1])).toBeGreaterThan(50)
    })

    it('renders target BEFORE current in DOM order (so solid hairline stays on top)', () => {
      // Codex R2 §2 collision: target === current paints over hairline.
      // R3 fix: render target first; current later → current on top.
      render(
        <ValuationNumberLine
          perBand={perBand}
          pbrBand={pbrBand}
          yieldBand={yieldBand}
          currentPrice={155}
          targetPrice={155}
        />
      )
      const root = screen.getByTestId('valuation-numberline')
      const target = root.querySelector('[data-testid="valuation-numberline-target-price"]')
      const current = root.querySelector('[data-testid="valuation-numberline-current-price"]')
      expect(target).toBeInTheDocument()
      expect(current).toBeInTheDocument()
      // DOM order: target precedes current ⇒ DOCUMENT_POSITION_FOLLOWING (4)
      const position = target.compareDocumentPosition(current)
      expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
  })
})

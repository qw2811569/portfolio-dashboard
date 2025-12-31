// @ts-check
/**
 * `isFullyPricedSnapshot` (api/_lib/snapshotPricingQuality.js) — the shared predicate that decides
 * which snapshot rows are trustworthy for a value-series metric. calculateMDD uses it to count
 * `pricedSnapshots`.
 *
 * 假平線 consumer half (2026-07-16) — Codex review blocker #1. Fixing the producer (snapshot-worker
 * now resolves real quotes) is not enough: a partially-priced day persists a COLLAPSED totalValue
 * next to honest metadata, because buildPortfolioSnapshot zeroes holdings whose quote is missing. One
 * missing leg out of two turned 2,017,500 → 1,234,000 and a value-series consumer reported a
 * fabricated **-38.8352%**. A 32-day flat line looks broken; a -38.8% crash looks real.
 *
 * Moved verbatim from tests/api/portfolioBenchmarkZscoreHonesty.test.js when the z-score endpoint
 * that re-exported the predicate was retired (#1214,
 * docs/decisions/2026-10-15-legacy-performance-endpoints-retired.md); the import now names the
 * canonical module instead of the re-export.
 */
import { describe, expect, it } from 'vitest'

import { isFullyPricedSnapshot } from '../../../api/_lib/snapshotPricingQuality.js'

/** A day where every held code resolved a quote. */
const COMPLETE = {
  date: '2026-07-15',
  totalValue: 2_017_500,
  pricedCount: 2,
  missingPriceCount: 0,
  pricing: { asOf: '2026-07-15', degraded: false, primarySource: 'shioaji' },
}

/** Same book, one leg unpriced → total collapses to the priced subset. */
const PARTIAL = {
  date: '2026-07-16',
  totalValue: 1_234_000,
  pricedCount: 1,
  missingPriceCount: 1,
  pricing: {
    asOf: '2026-07-16',
    degraded: true,
    degradedReason: 'missing-close-prices',
    missingCodes: ['2454'],
  },
}

/** What the 32 production files (2026-06-15..07-16) actually look like: no pricing block at all. */
const LEGACY_FLAT_LINE = {
  date: '2026-07-10',
  totalValue: 93_926,
  pricedCount: 20,
  missingPriceCount: 0,
  // pricing absent entirely — the pre-fix worker never passed options.pricing
}

describe('snapshotPricingQuality · only fully-priced snapshots are comparable', () => {
  it('accepts a day where every holding resolved a quote', () => {
    expect(isFullyPricedSnapshot(COMPLETE)).toBe(true)
  })

  it('rejects a partially-priced day — its collapsed total would read as a -38.8% crash', () => {
    expect(isFullyPricedSnapshot(PARTIAL)).toBe(false)

    // Spell out the arithmetic this guard exists to prevent, so a future reader can see the stakes:
    // admitting PARTIAL next to COMPLETE fabricates a double-digit loss out of a pricing gap.
    const fabricatedReturnPct =
      ((PARTIAL.totalValue - COMPLETE.totalValue) / COMPLETE.totalValue) * 100
    expect(fabricatedReturnPct).toBeLessThan(-38)
  })

  it('rejects the legacy flat-line snapshots — no pricing provenance at all', () => {
    // These claim pricedCount=20 / missingPriceCount=0, so a count-only check would ADMIT them and
    // keep charting the frozen 93,926 line. Absence of `pricing.asOf` is what disqualifies them.
    expect(LEGACY_FLAT_LINE.missingPriceCount).toBe(0)
    expect(isFullyPricedSnapshot(LEGACY_FLAT_LINE)).toBe(false)
  })

  it('rejects unproven completeness rather than assuming zero', () => {
    // A missing / non-numeric count is unknown, not "nothing missing" — 0 is never a safe default
    // for an absent field (this is the same fake-0 family the snapshot bug came from).
    expect(isFullyPricedSnapshot({ ...COMPLETE, missingPriceCount: undefined })).toBe(false)
    expect(isFullyPricedSnapshot({ ...COMPLETE, missingPriceCount: null })).toBe(false)
    expect(isFullyPricedSnapshot({ ...COMPLETE, pricing: { degraded: false } })).toBe(false)
    expect(isFullyPricedSnapshot({ ...COMPLETE, pricing: null })).toBe(false)
    expect(isFullyPricedSnapshot(null)).toBe(false)
  })

  it('rejects an explicitly degraded day even when the count looks clean', () => {
    // degraded=true is the producer shouting; never let a tidy-looking count override it.
    expect(
      isFullyPricedSnapshot({ ...COMPLETE, pricing: { ...COMPLETE.pricing, degraded: true } })
    ).toBe(false)
  })
})

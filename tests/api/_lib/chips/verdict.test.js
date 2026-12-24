// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { computeChipVerdict, CHIP_VERDICT_THRESHOLDS } from '../../../../api/_lib/chips/verdict.js'

describe('computeChipVerdict · 5-state with TDCC big-holder data', () => {
  it('returns 集中 when 法人 strong buy + 大戶加碼', () => {
    const v = computeChipVerdict({ inst: 5200, big: 1.2, margin: -3.2 })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.isFallback).toBe(false)
    expect(v.reason).toContain('大戶加碼')
  })

  it('returns 背離 when 法人 buy but 大戶 loosen', () => {
    const v = computeChipVerdict({ inst: 1820, big: -0.9, margin: 8.4 })
    expect(v.verdict).toBe('背離')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(false)
  })

  it('大戶減碼 overrides 融資退場: 法人買 + big loosen + margin drop → 背離, NOT 集中 (華通 2026-06-14)', () => {
    // Real 華通(2313) 6/13 metrics that the user caught being painted 集中/cta
    // while foreign was net-selling and price fell -6.7%. margin=drop must NOT
    // win the 集中 branch when 大戶 is loosening (-3.11pp) — that is divergence.
    const v = computeChipVerdict({ inst: 5006, big: -3.11, margin: -1.42 })
    expect(v.verdict).toBe('背離')
    expect(v.tone).toBe('negative')
    expect(v.reason).toContain('大戶減碼')
    // regression guard: a genuinely healthy concentrate (big up) + margin drop
    // must STILL be 集中 — the fix only excludes big=loosen.
    const healthy = computeChipVerdict({ inst: 5006, big: 1.2, margin: -1.42 })
    expect(healthy.verdict).toBe('集中')
    expect(healthy.tone).toBe('cta')
  })

  it('returns 鬆動 when 法人 sell + 大戶 loosen', () => {
    const v = computeChipVerdict({ inst: -2400, big: -1.6, margin: 12.1 })
    expect(v.verdict).toBe('鬆動')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(false)
  })

  it('returns 鬆動 on strong_sell even when 大戶 flat + 融資 flat (live 2330 dump)', () => {
    // Regression guard for the live 2330 case: inst=-73,870 張 strong_sell,
    // big flat (0.0), margin flat (0.0). Before the gap fix this fell to 觀察,
    // under-reading a heavy institutional dump as neutral.
    const v = computeChipVerdict({ inst: -73870, big: 0.0, margin: 0.0 })
    expect(v.verdict).toBe('鬆動')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(false)
    expect(v.reason).toContain('大賣')
  })

  it('returns 集中 on strong_buy even when 大戶 flat + 融資 flat, symmetric to strong_sell catch-all', () => {
    const v = computeChipVerdict({ inst: 5000, big: 0.0, margin: 0.0 })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.tone).not.toBe('iron')
    expect(v.isFallback).toBe(false)
    expect(v.reason).toContain('法人強買')
    expect(v.reason).not.toContain('資料未齊')

    const sell = computeChipVerdict({ inst: -5000, big: 0.0, margin: 0.0 })
    expect(sell.verdict).toBe('鬆動')
    expect(sell.tone).toBe('negative')
    expect(sell.reason).toContain('大賣')
  })

  it('keeps mild 法人小賣 (sell) + flat big + flat margin out of 鬆動', () => {
    // -800 張 → sell (not strong_sell), big flat, margin flat. No loosening
    // trigger → must NOT escalate to 鬆動 (would over-fire the gap fix).
    const v = computeChipVerdict({ inst: -800, big: 0.0, margin: 0.0 })
    expect(v.verdict).not.toBe('鬆動')
    expect(v.reason).not.toContain('資料未齊')
  })

  it('strong_sell + 大戶 concentrate + 融資 drop → 觀察 分歧 (籌碼換手, not 鬆動 nor 集中)', () => {
    // Qwen WP4 review Finding #3: when institutions dump but 大戶 accumulate, the
    // signal genuinely diverges. It must NOT read 鬆動 (overstates bearishness,
    // contradicts 大戶 concentrating) and must NOT read 集中 (paints a confirmed
    // 法人大賣 as bullish/orange — dangerous). 觀察 is the honest middle. Claude
    // architect tie-break over Codex(鬆動)/Qwen(集中).
    const v = computeChipVerdict({ inst: -2000, big: 1.2, margin: -3.0 })
    expect(v.verdict).toBe('觀察')
    expect(v.tone).toBe('iron')
    expect(v.reason).toContain('分歧')
    expect(v.isFallback).toBe(false)
  })

  it('strong_sell + 大戶 concentrate + 融資 flat → 觀察 (Qwen R2: concentrate alone diverges)', () => {
    // Qwen WP4 confirm round caught a boundary gap: concentrate + flat margin was
    // falling to 鬆動, but 大戶 concentrating already contradicts「鬆動」(chips
    // loosening). carve-out widened from `margin === drop` to `margin !== rise`.
    const v = computeChipVerdict({ inst: -2000, big: 1.2, margin: 0.0 })
    expect(v.verdict).toBe('觀察')
    expect(v.reason).toContain('分歧')
  })

  it('strong_sell + 大戶 concentrate + 融資 RISE stays 鬆動 (retail chasing dominates)', () => {
    // The one concentrate case that is still 鬆動: retail aggressively leveraging
    // up (margin rise) as institutions dump is the fresh active loosening flow,
    // overriding the laggy weekly 大戶 concentration.
    const v = computeChipVerdict({ inst: -2000, big: 1.2, margin: 5.0 })
    expect(v.verdict).toBe('鬆動')
  })

  it('returns 沉澱 for flat-ish movement', () => {
    const v = computeChipVerdict({ inst: 100, big: 0.1, margin: -0.5 })
    expect(v.verdict).toBe('沉澱')
    expect(v.tone).toBe('cta-soft')
    expect(v.isFallback).toBe(false)
  })

  it('returns 沉澱 when 法人 flat + 大戶 flat + 融資 flat (matrix definition)', () => {
    const v = computeChipVerdict({ inst: 0, big: 0.0, margin: 0.0 })
    expect(v.verdict).toBe('沉澱')
    expect(v.tone).toBe('cta-soft')
    expect(v.isFallback).toBe(false)
  })
})

describe('computeChipVerdict · no-big fallback when 大戶 data is null', () => {
  it('flags isFallback=true when 大戶 is null', () => {
    const v = computeChipVerdict({ inst: 5200, big: null, margin: -3.2 })
    expect(v.isFallback).toBe(true)
  })

  it('returns 集中 from inst buy + margin drop without 大戶', () => {
    const v = computeChipVerdict({ inst: 2000, big: null, margin: -2.0 })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.isFallback).toBe(true)
  })

  it('returns 背離 from inst buy + margin rise without 大戶', () => {
    const v = computeChipVerdict({ inst: 1800, big: null, margin: 5.0 })
    expect(v.verdict).toBe('背離')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(true)
  })

  it('returns 鬆動 in no-big fallback when 法人大賣 + 融資追進 (no 大戶 needed)', () => {
    // inst -2000 張 ≤ -1500 → strong_sell; margin +3% ≥ 2% → rise.
    // Heavy institutional dump + leveraged retail chasing is a loosening
    // signal even without TDCC big-holder data. Previously this fell to 觀察.
    const v = computeChipVerdict({ inst: -2000, big: null, margin: 3.0 })
    expect(v.verdict).toBe('鬆動')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(true)
  })

  it('returns 鬆動 in no-big fallback on strong_sell alone (flat margin)', () => {
    // The live 2330 case: inst=-73,870 張 strong_sell, no 大戶 data, margin flat.
    // Heavy dump alone is a loosening signal — must not read 觀察.
    const v = computeChipVerdict({ inst: -73870, big: null, margin: 0.0 })
    expect(v.verdict).toBe('鬆動')
    expect(v.tone).toBe('negative')
    expect(v.isFallback).toBe(true)
  })

  it('returns 集中 in no-big fallback on strong_buy alone (flat margin) — symmetric to strong_sell', () => {
    // Deep-scan R3 / Qwen no-big asymmetry: strong_buy + flat margin + no 大戶 previously fell to
    // 觀察 while the mirror strong_sell → 鬆動. Heavy 法人 accumulation alone is a 集中 signal.
    const v = computeChipVerdict({ inst: 73870, big: null, margin: 0.0 })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.isFallback).toBe(true)
  })

  it('keeps ordinary 法人小賣 (sell, not strong) + flat margin as 觀察 in no-big fallback', () => {
    // inst -800 張 → sell (not strong_sell); margin flat → no rise.
    // A mild sell with no leverage chasing is genuinely 觀察, not 鬆動.
    const v = computeChipVerdict({ inst: -800, big: null, margin: 0.0 })
    expect(v.verdict).toBe('觀察')
    expect(v.isFallback).toBe(true)
  })

  it('returns 觀察 when both inst and margin are null', () => {
    const v = computeChipVerdict({ inst: null, big: null, margin: null })
    expect(v.verdict).toBe('觀察')
    expect(v.isFallback).toBe(true)
  })

  it('handles partial null gracefully', () => {
    const v = computeChipVerdict({ inst: 1000, big: null, margin: null })
    expect(['觀察', '沉澱', '集中', '背離']).toContain(v.verdict)
    expect(v.isFallback).toBe(true)
  })
})

describe('computeChipVerdict · latestForeignLots Tier-2a sanity (persistence-gated)', () => {
  // The degrade requires BOTH latest-day strong sell (<=-1500) AND 5-day foreign
  // net < 0 (genuine exit) — a single big-sell day in a net-buying window is noise.
  it('degrades 集中 to 觀察 on a GENUINE foreign exit (latest sell + 5d foreign net negative)', () => {
    const v = computeChipVerdict({
      inst: 5000,
      big: 1.2,
      margin: -2.0,
      latestForeignLots: -1600,
      foreign5dNet: -3000,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.tone).toBe('iron')
    expect(v.reason).toContain('外資單日大賣')
    expect(v.reason).toContain('大戶承接')
    expect(v.isFallback).toBe(false)
  })

  it('degrades 集中 on the inclusive -1500 latest-foreign boundary (5d also negative)', () => {
    const v = computeChipVerdict({
      inst: 900,
      big: 0.0,
      margin: -1.5,
      latestForeignLots: -1500,
      foreign5dNet: -2000,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.reason).toContain('外資單日大賣')
  })

  it('degrades 沉澱 to 觀察 on a genuine foreign exit', () => {
    const v = computeChipVerdict({
      inst: 100,
      big: 0.0,
      margin: 0.0,
      latestForeignLots: -2000,
      foreign5dNet: -2500,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.tone).toBe('iron')
    expect(v.reason).toContain('外資單日大賣')
  })

  it('degrades no-big fallback 集中 to 觀察 without changing fallback flag', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: null,
      margin: -2.0,
      latestForeignLots: -1800,
      foreign5dNet: -2200,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.isFallback).toBe(true)
    expect(v.reason).toContain('外資單日大賣')
  })

  // ── persistence gate: the large-cap-noise misfire Qwen flagged (review A) ──
  it('does NOT degrade a large-cap whose latest day sells but 5d foreign is net BUYING', () => {
    // 2330-class: routine -2,000 single day inside a strongly-buying week. The old
    // single-day rule would over-fire 觀察 several days/month — must stay 集中.
    const v = computeChipVerdict({
      inst: 5000,
      big: 1.2,
      margin: -2.0,
      latestForeignLots: -2000,
      foreign5dNet: 3000,
    })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.reason).not.toContain('外資單日大賣')
  })

  it('does NOT act when foreign5dNet is null (cannot confirm persistence)', () => {
    const v = computeChipVerdict({
      inst: 5000,
      big: 1.2,
      margin: -2.0,
      latestForeignLots: -3000,
      foreign5dNet: null,
    })
    expect(v.verdict).toBe('集中')
    expect(v.reason).not.toContain('外資單日大賣')
  })

  it('華通 truth: stays 背離 WITHOUT 外資單日大賣 — 5d foreign is +6,824 (6/9·6/11 spikes)', () => {
    // Real 華通: latest day -15,375 but the 5-day foreign net is POSITIVE, so the
    // single day is not a sustained exit. The 背離 comes from 大戶減碼 (Tier-1); we
    // must NOT mislabel foreign as selling when it net-bought over the window.
    const v = computeChipVerdict({
      inst: 5006,
      big: -3.11,
      margin: -1.42,
      latestForeignLots: -15375,
      foreign5dNet: 6824,
    })
    expect(v.verdict).toBe('背離')
    expect(v.tone).toBe('negative')
    expect(v.reason).toContain('大戶減碼')
    expect(v.reason).not.toContain('外資單日大賣')
  })

  it('enriches an already-背離 reason when foreign IS persistently exiting', () => {
    const v = computeChipVerdict({
      inst: 1820,
      big: -0.9,
      margin: 8.4,
      latestForeignLots: -2000,
      foreign5dNet: -5000,
    })
    expect(v.verdict).toBe('背離')
    expect(v.reason).toContain('外資單日大賣')
  })

  it('does not degrade healthy concentration when latest foreign is not a strong sell', () => {
    const v = computeChipVerdict({
      inst: 900,
      big: 0.8,
      margin: -1.2,
      latestForeignLots: 800,
      foreign5dNet: 2000,
    })
    expect(v.verdict).toBe('集中')
    expect(v.reason).not.toContain('外資單日大賣')
  })

  it('latestForeignLots=null preserves the exact legacy verdict object', () => {
    const base = computeChipVerdict({ inst: 900, big: 0.8, margin: -1.2 })
    const withNull = computeChipVerdict({
      inst: 900,
      big: 0.8,
      margin: -1.2,
      latestForeignLots: null,
    })
    expect(withNull).toEqual(base)
  })
})

describe('computeChipVerdict · priceWindowDeltaPct Tier-2b sanity (confirmation-gated weak signal)', () => {
  // Price may only soften 集中/沉澱 → 觀察 when it CONFIRMS a foreign exit
  // (foreign5dNet < 0) AND drops >= 5%. A healthy pullback (foreign still buying)
  // stays bullish — no misfire on small-cap/volatile noise.
  it('集中 + price -8% + foreign exiting (5d < 0) → 觀察 (confirmed divergence)', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: 0.0,
      margin: -2.0,
      priceWindowDeltaPct: -8,
      foreign5dNet: -3000,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.tone).toBe('iron')
    expect(v.reason).toContain('外資退場')
    expect(v.reason).toContain('股價同步走弱')
    expect(v.reason).not.toContain('籌碼轉空')
  })

  it('MISFIRE GUARD: 集中 + price -8% but foreign still BUYING (5d > 0) → stays 集中', () => {
    // Healthy pullback: everyone still accumulating, price just dipped. The old
    // price-only gate (Qwen Tier-2b review A) would wrongly paint this 觀察.
    const v = computeChipVerdict({
      inst: 2000,
      big: 0.0,
      margin: -2.0,
      priceWindowDeltaPct: -8,
      foreign5dNet: 2000,
    })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.reason).not.toContain('股價同步走弱')
  })

  it('does NOT degrade when foreign5dNet is null (cannot confirm)', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: 0.0,
      margin: -2.0,
      priceWindowDeltaPct: -8,
      foreign5dNet: null,
    })
    expect(v.verdict).toBe('集中')
    expect(v.reason).not.toContain('股價同步走弱')
  })

  it('does NOT fire below the -5% threshold even with foreign exiting (-4% is noise)', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: 0.0,
      margin: -2.0,
      priceWindowDeltaPct: -4,
      foreign5dNet: -3000,
    })
    expect(v.verdict).toBe('集中')
    expect(v.reason).not.toContain('股價同步走弱')
  })

  it('healthy counterexample: 集中 with 大戶加碼 + price -8% stays 集中 (concentrate protected)', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: 0.8,
      margin: -2.0,
      priceWindowDeltaPct: -8,
      foreign5dNet: -3000,
    })
    expect(v.verdict).toBe('集中')
    expect(v.tone).toBe('cta')
    expect(v.reason).toContain('大戶加碼')
  })

  it('priceWindowDeltaPct=null preserves the exact legacy verdict object', () => {
    const base = computeChipVerdict({ inst: 2000, big: 0.0, margin: -2.0 })
    const withNull = computeChipVerdict({
      inst: 2000,
      big: 0.0,
      margin: -2.0,
      priceWindowDeltaPct: null,
    })
    expect(withNull).toEqual(base)
  })

  it('does not repeat-degrade an already Tier-1 背離 verdict', () => {
    const v = computeChipVerdict({
      inst: 2000,
      big: -1.0,
      margin: -2.0,
      priceWindowDeltaPct: -8,
      foreign5dNet: -3000,
    })
    expect(v.verdict).toBe('背離')
    expect(v.tone).toBe('negative')
    expect(v.reason).toContain('大戶減碼')
    expect(v.reason).not.toContain('股價同步走弱')
  })

  it('inclusive -5% boundary soft-degrades 沉澱 to 觀察 (foreign confirming)', () => {
    const v = computeChipVerdict({
      inst: 0,
      big: 0.0,
      margin: 0.0,
      priceWindowDeltaPct: -5,
      foreign5dNet: -2000,
    })
    expect(v.verdict).toBe('觀察')
    expect(v.reason).toContain('股價同步走弱')
  })
})

describe('computeChipVerdict · strong_sell 鬆動 threshold boundary', () => {
  const T = CHIP_VERDICT_THRESHOLDS

  it('inst exactly at INST_STRONG_SELL_LOTS counts as strong_sell → 鬆動', () => {
    // -1500 ≤ -1500 → strong_sell. Flat big + flat margin must still read 鬆動.
    const v = computeChipVerdict({ inst: T.INST_STRONG_SELL_LOTS, big: 0.0, margin: 0.0 })
    expect(v.verdict).toBe('鬆動')
  })

  it('inst just above the strong_sell threshold (−1499) is sell, NOT strong_sell → 觀察 when flat', () => {
    // -1499 > -1500 → falls to `sell`. With flat big + flat margin there is no
    // loosening trigger, so it must NOT escalate to 鬆動.
    const v = computeChipVerdict({ inst: T.INST_STRONG_SELL_LOTS + 1, big: 0.0, margin: 0.0 })
    expect(v.verdict).not.toBe('鬆動')
    expect(v.verdict).toBe('觀察')
  })

  it('the −1499 sell DOES become 鬆動 once 大戶 loosens (existing rule still fires)', () => {
    const v = computeChipVerdict({ inst: T.INST_STRONG_SELL_LOTS + 1, big: -1.0, margin: 0.0 })
    expect(v.verdict).toBe('鬆動')
  })
})

describe('computeChipVerdict · threshold boundary smoke', () => {
  const T = CHIP_VERDICT_THRESHOLDS

  it('inst exactly at buy threshold counts as buy', () => {
    const v = computeChipVerdict({ inst: T.INST_BUY_LOTS, big: 1.0, margin: -2.0 })
    expect(['集中', '背離']).toContain(v.verdict)
  })

  it('inst just below buy threshold falls to flat band → 沉澱/觀察', () => {
    const v = computeChipVerdict({
      inst: T.INST_BUY_LOTS - 1,
      big: 0,
      margin: -2.0,
    })
    expect(['沉澱', '觀察']).toContain(v.verdict)
  })

  it('margin exactly at healthy drop threshold = drop', () => {
    const v = computeChipVerdict({
      inst: T.INST_BUY_LOTS + 100,
      big: 0,
      margin: T.MARGIN_HEALTHY_DROP_PCT,
    })
    expect(v.verdict).toBe('集中')
  })

  it('non-finite inputs treated as null / unknown', () => {
    const v = computeChipVerdict({ inst: NaN, big: Infinity, margin: -Infinity })
    expect(v.verdict).toBe('觀察')
  })

  it('thresholds are frozen so accidental mutation throws in strict mode', () => {
    expect(Object.isFrozen(CHIP_VERDICT_THRESHOLDS)).toBe(true)
  })
})

describe('computeChipVerdict · factual copy without volume or streak claims', () => {
  it('describes actual inst/margin direction for 沉澱 in 5-state and no-big paths', () => {
    const flatDrop = computeChipVerdict({ inst: 0, big: 0, margin: -2.0 })
    expect(flatDrop.verdict).toBe('沉澱')
    expect(flatDrop.reason).toBe('法人沒有明顯動作，融資減少')

    const flatFlat = computeChipVerdict({ inst: 0, big: 0, margin: 1.9 })
    expect(flatFlat.verdict).toBe('沉澱')
    expect(flatFlat.reason).toBe('法人和融資都沒有明顯動作')

    const buyFlat = computeChipVerdict({ inst: 600, big: 0, margin: 0 })
    expect(buyFlat.verdict).toBe('沉澱')
    expect(buyFlat.reason).toBe('法人小買，融資沒有明顯動作')

    const noBigFlatDrop = computeChipVerdict({ inst: 0, big: null, margin: -2.0 })
    expect(noBigFlatDrop.verdict).toBe('沉澱')
    expect(noBigFlatDrop.reason).toBe('法人沒有明顯動作，融資減少')

    const noBigFlatFlat = computeChipVerdict({ inst: 0, big: null, margin: 1.9 })
    expect(noBigFlatFlat.verdict).toBe('沉澱')
    expect(noBigFlatFlat.reason).toBe('法人和融資都沒有明顯動作')

    const noBigBuyFlat = computeChipVerdict({ inst: 600, big: null, margin: 0 })
    expect(noBigBuyFlat.verdict).toBe('沉澱')
    expect(noBigBuyFlat.reason).toBe('法人小買，融資沒有明顯動作')
  })

  it('uses 法人 5 日買超 instead of 法人連買 for 集中', () => {
    const withBig = computeChipVerdict({ inst: 5200, big: 1.2, margin: -3.2 })
    expect(withBig.verdict).toBe('集中')
    expect(withBig.reason).toBe('法人 5 日買超 + 大戶加碼')

    const noBig = computeChipVerdict({ inst: 2000, big: null, margin: -2.0 })
    expect(noBig.verdict).toBe('集中')
    expect(noBig.reason).toBe('法人 5 日買超，融資退場')
  })
})

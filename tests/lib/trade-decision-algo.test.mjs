// @ts-check
import { describe, it, expect } from 'vitest'
import {
  evaluateDecisionGate,
  computeSignalScore,
  computeDecisionConfidence,
  classifyChipRegime,
  decideTradeAction,
  buildTradeDecisionRow,
  isMomentumLabel,
  DEFAULT_SIGNAL_WEIGHTS,
  MOMENTUM_SIGNAL_WEIGHTS,
} from '../../scripts/lib/trade-decision-algo.mjs'

const FRESH_DQ = {
  snapshot_age_minutes: 30,
  val_confidence: 88,
  fields_filled_rate: 1.0,
}
const STALE_DQ = {
  // R2 fix: threshold relaxed 180 → 360min to handle V1 Mon 16:40 fire (3h+ after close).
  snapshot_age_minutes: 400,
  val_confidence: 88,
  fields_filled_rate: 1.0,
}
const HOLIDAY_FRESH_DQ = {
  snapshot_age_minutes: 1590,
  snapshot_as_of: '2026-06-18',
  snapshot_freshness_status: 'fresh',
  snapshot_freshness_reason: 'fresh',
  snapshot_lag_trading_days: 1,
  val_confidence: 88,
  fields_filled_rate: 1.0,
}
const TRADING_DAY_STALE_DQ = {
  snapshot_age_minutes: 5910,
  snapshot_as_of: '2026-06-18',
  snapshot_freshness_status: 'stale',
  snapshot_freshness_reason: 'business-stale',
  snapshot_lag_trading_days: 2,
  val_confidence: 88,
  fields_filled_rate: 1.0,
}
const MISSING_FRESHNESS_DQ = {
  snapshot_age_minutes: null,
  snapshot_as_of: null,
  snapshot_freshness_status: 'missing',
  snapshot_freshness_reason: 'payload-missing',
  snapshot_lag_trading_days: null,
  val_confidence: 88,
  fields_filled_rate: 1.0,
}
const LOW_CONF_DQ = {
  snapshot_age_minutes: 30,
  val_confidence: 70,
  fields_filled_rate: 1.0,
}
const SPARSE_DQ = {
  snapshot_age_minutes: 30,
  val_confidence: 88,
  fields_filled_rate: 0.8,
}

const ALL_PASS_3 = [
  { condition: 'a', status: /** @type {'PASS'} */ ('PASS') },
  { condition: 'b', status: /** @type {'PASS'} */ ('PASS') },
  { condition: 'c', status: /** @type {'PASS'} */ ('PASS') },
]
const MIXED_3 = [
  { condition: 'a', status: /** @type {'PASS'} */ ('PASS') },
  { condition: 'b', status: /** @type {'FAIL'} */ ('FAIL') },
  { condition: 'c', status: /** @type {'PASS'} */ ('PASS') },
]
const ALL_FAIL_3 = [
  { condition: 'a', status: /** @type {'FAIL'} */ ('FAIL') },
  { condition: 'b', status: /** @type {'FAIL'} */ ('FAIL') },
  { condition: 'c', status: /** @type {'FAIL'} */ ('FAIL') },
]

describe('evaluateDecisionGate', () => {
  it('passes with fresh + high confidence + full fill', () => {
    expect(evaluateDecisionGate(FRESH_DQ)).toEqual({ passed: true, reason: null })
  })
  it('passes when trading-day freshness is fresh even if raw age is 1590min', () => {
    expect(evaluateDecisionGate(HOLIDAY_FRESH_DQ)).toEqual({ passed: true, reason: null })
  })
  it('blocks when trading-day freshness is stale and reports as_of + trading-day lag', () => {
    const result = evaluateDecisionGate(TRADING_DAY_STALE_DQ)
    expect(result.passed).toBe(false)
    expect(result.reason).toContain('snapshot_freshness stale')
    expect(result.reason).toContain('as_of 2026-06-18')
    expect(result.reason).toContain('lag 2 trading_days')
  })
  it('blocks when trading-day freshness is missing', () => {
    const result = evaluateDecisionGate(MISSING_FRESHNESS_DQ)
    expect(result.passed).toBe(false)
    expect(result.reason).toContain('snapshot_freshness missing')
  })
  it('blocks when snapshot stale > 360min (R2 threshold relaxed for V1 Mon 16:40 fire)', () => {
    expect(evaluateDecisionGate(STALE_DQ).passed).toBe(false)
  })
  it('blocks when val_confidence < 80', () => {
    expect(evaluateDecisionGate(LOW_CONF_DQ).passed).toBe(false)
  })
  it('blocks when fields_filled_rate < 0.95', () => {
    expect(evaluateDecisionGate(SPARSE_DQ).passed).toBe(false)
  })
  it('blocks when qualityGateTrip is true even on fresh data', () => {
    expect(evaluateDecisionGate(FRESH_DQ, { qualityGateTrip: true }).passed).toBe(false)
  })
  it('blocks gracefully on null data_quality', () => {
    expect(evaluateDecisionGate(null).passed).toBe(false)
  })
  it('blocks gracefully on NaN inputs (per memory Number(null)===0 trap)', () => {
    expect(
      evaluateDecisionGate({ snapshot_age_minutes: NaN, val_confidence: 88, fields_filled_rate: 1 })
        .passed
    ).toBe(false)
  })
  it('blocks when snapshot_age_minutes is null/undefined (Number(null)===0 must NOT pass as fresh)', () => {
    expect(
      evaluateDecisionGate({ snapshot_age_minutes: null, val_confidence: 88, fields_filled_rate: 1 })
        .passed
    ).toBe(false)
    expect(
      evaluateDecisionGate({
        snapshot_age_minutes: undefined,
        val_confidence: 88,
        fields_filled_rate: 1,
      }).passed
    ).toBe(false)
  })
  it('still passes on a genuine 0-minute age (just-now ≠ missing)', () => {
    expect(
      evaluateDecisionGate({ snapshot_age_minutes: 0, val_confidence: 88, fields_filled_rate: 1 })
    ).toEqual({ passed: true, reason: null })
  })
  it('age boundary is inclusive at 360 (Qwen E4 off-by-one): 360 passes, 361 fails', () => {
    expect(
      evaluateDecisionGate({ snapshot_age_minutes: 360, val_confidence: 88, fields_filled_rate: 1 })
        .passed
    ).toBe(true) // age > 360 is the block condition, so exactly 360 is still fresh
    expect(
      evaluateDecisionGate({ snapshot_age_minutes: 361, val_confidence: 88, fields_filled_rate: 1 })
        .passed
    ).toBe(false)
  })
})

describe('computeSignalScore', () => {
  it('weighted composite at expected values', () => {
    // value=100 g=100 f=100 r=100 → 100
    expect(computeSignalScore({ value: 100, growth: 100, flow: 100, risk: 100 })).toBe(100)
  })
  it('clamps negatives to 0 and 100+ to 100', () => {
    expect(computeSignalScore({ value: -10, growth: 200, flow: 50, risk: 50 })).toBe(
      Math.round(0 * 0.3 + 100 * 0.3 + 50 * 0.3 + 50 * 0.1)
    )
  })
  it('handles all-zero inputs', () => {
    expect(computeSignalScore({ value: 0, growth: 0, flow: 0, risk: 0 })).toBe(0)
  })
  it('handles null inputs without throwing', () => {
    expect(computeSignalScore({ value: null, growth: 50, flow: 50, risk: 50 })).toBe(
      Math.round(0 * 0.3 + 50 * 0.3 + 50 * 0.3 + 50 * 0.1)
    )
  })
})

describe('computeDecisionConfidence', () => {
  it('returns 0 on null dq', () => {
    expect(computeDecisionConfidence(null)).toBe(0)
  })
  it('peaks near 1 on fresh + high confidence + full fill', () => {
    const c = computeDecisionConfidence({
      snapshot_age_minutes: 0,
      val_confidence: 100,
      fields_filled_rate: 1,
    })
    expect(c).toBeGreaterThan(0.95)
    expect(c).toBeLessThanOrEqual(1)
  })
  it('drops with stale snapshot', () => {
    const fresh = computeDecisionConfidence(FRESH_DQ)
    const stale = computeDecisionConfidence(STALE_DQ)
    expect(stale).toBeLessThan(fresh)
  })
  it('uses trading-day freshness for ageFactor when present', () => {
    const holidayFresh = computeDecisionConfidence(HOLIDAY_FRESH_DQ)
    const stale = computeDecisionConfidence(TRADING_DAY_STALE_DQ)
    expect(holidayFresh).toBeGreaterThan(stale)
    expect(holidayFresh).toBeGreaterThan(0.85)
  })
  it('treats null/unknown age as stale, not freshest (Number(null)===0 trap)', () => {
    const nullAge = computeDecisionConfidence({
      snapshot_age_minutes: null,
      val_confidence: 100,
      fields_filled_rate: 1,
    })
    const zeroAge = computeDecisionConfidence({
      snapshot_age_minutes: 0,
      val_confidence: 100,
      fields_filled_rate: 1,
    })
    expect(nullAge).toBeLessThan(zeroAge)
  })
})

describe('classifyChipRegime', () => {
  it('keeps large-holder available paths strict and confirmed', () => {
    const buy = classifyChipRegime({
      foreign5dLots: 66176,
      foreign20dLots: 80121,
      investment5dLots: 38446,
      largeHolderPctPointChange: 3.5,
    })
    expect(buy.regime).toBe('吸籌')
    expect(buy.meta).toMatchObject({
      confidence: 'confirmed',
      large_holder_available: true,
      thresholds_version: 'chip-relax-v1',
    })

    const sell = classifyChipRegime({
      foreign5dLots: -20000,
      foreign20dLots: -50000,
      investment5dLots: 1000,
      largeHolderPctPointChange: -2.1,
    })
    expect(sell.regime).toBe('出貨')
    expect(sell.meta.confidence).toBe('confirmed')

    const mixed = classifyChipRegime({
      foreign5dLots: 12000,
      foreign20dLots: -30000,
      investment5dLots: -2000,
      largeHolderPctPointChange: -0.4,
    })
    expect(mixed.regime).toBe('投機')
    expect(mixed.meta.confidence).toBe('confirmed')
  })

  it('foreign sells both windows + tiny investment buy + holder up → 投機 not 吸籌 (Codex/Qwen B2)', () => {
    const result = classifyChipRegime({
      foreign5dLots: -20000,
      foreign20dLots: -50000,
      investment5dLots: 1000, // tiny 投信 buy must not flip OR over double-window foreign selling
      largeHolderPctPointChange: 3.5,
    })
    expect(result.regime).toBe('投機')
  })

  it('flow-only 出貨 triggers only on material persistent foreign sell pressure', () => {
    const material = classifyChipRegime({
      foreign5dLots: -301,
      foreign20dLots: -1001,
      investment5dLots: 0,
      largeHolderPctPointChange: null, // weekly / Backer-gated
    })
    expect(material.regime).toBe('出貨')
    expect(material.rationale).toContain('未經千張大戶確認,信心較低')
    expect(material.meta).toMatchObject({
      confidence: 'flow_only_unconfirmed',
      flow_alignment: 'sell_aligned',
      flow_strength: 'material',
      large_holder_available: false,
    })

    const weak5d = classifyChipRegime({
      foreign5dLots: -100,
      foreign20dLots: -1001,
      investment5dLots: -1,
      largeHolderPctPointChange: null,
    })
    expect(weak5d.regime).toBe('投機')

    const weak20d = classifyChipRegime({
      foreign5dLots: -301,
      foreign20dLots: -100,
      investment5dLots: -1,
      largeHolderPctPointChange: null,
    })
    expect(weak20d.regime).toBe('投機')

    const oneWeekDump = classifyChipRegime({
      foreign5dLots: -2000,
      foreign20dLots: -500,
      investment5dLots: -1,
      largeHolderPctPointChange: null,
    })
    expect(oneWeekDump.regime).toBe('投機')
  })

  it('foreign selling offset by trust buying becomes 投機 mixed, not flow-only 出貨', () => {
    const offset = classifyChipRegime({
      foreign5dLots: -301,
      foreign20dLots: -1001,
      investment5dLots: 500,
      largeHolderPctPointChange: null,
    })
    expect(offset.regime).toBe('投機')
    expect(offset.meta.flow_alignment).toBe('mixed')
  })

  it('flow-only 吸籌 needs clean foreign windows plus trust/net materiality, with foreign-only fallback only when trust is missing', () => {
    const cleanBuy = classifyChipRegime({
      foreign5dLots: 0,
      foreign20dLots: 0,
      investment5dLots: 300,
      largeHolderPctPointChange: null,
    })
    expect(cleanBuy.regime).toBe('吸籌')
    expect(cleanBuy.rationale).toContain('未經千張大戶確認,信心較低')
    expect(cleanBuy.meta.confidence).toBe('flow_only_unconfirmed')

    const foreignOnlyFallback = classifyChipRegime({
      foreign5dLots: 300,
      foreign20dLots: 1000,
      investment5dLots: null,
      largeHolderPctPointChange: null,
    })
    expect(foreignOnlyFallback.regime).toBe('吸籌')

    const trustKnownFlat = classifyChipRegime({
      foreign5dLots: 300,
      foreign20dLots: 1000,
      investment5dLots: 0,
      largeHolderPctPointChange: null,
    })
    expect(trustKnownFlat.regime).toBe('投機')

    const netMasked = classifyChipRegime({
      foreign5dLots: -400,
      foreign20dLots: 1000,
      investment5dLots: 900,
      largeHolderPctPointChange: null,
    })
    expect(netMasked.regime).toBe('投機')
    expect(netMasked.meta.flow_alignment).toBe('mixed')
  })

  it('null flow fields are missing, never flat zero', () => {
    const missingForeign5d = classifyChipRegime({
      foreign5dLots: null,
      foreign20dLots: -5000,
      investment5dLots: -1000,
      largeHolderPctPointChange: null,
    })
    expect(missingForeign5d.regime).toBe('投機')
    expect(missingForeign5d.meta.flow_alignment).toBe('missing')
    expect(missingForeign5d.meta.flow_strength).toBe('unknown')

    const genuineFlat = classifyChipRegime({
      foreign5dLots: 0,
      foreign20dLots: 0,
      investment5dLots: 0,
      largeHolderPctPointChange: null,
    })
    expect(genuineFlat.regime).toBe('投機')
    expect(genuineFlat.meta.flow_alignment).toBe('flat')
  })

  it('20D missing never 出貨 and prevents flow-only 吸籌', () => {
    const missing20dSell = classifyChipRegime({
      foreign5dLots: -5000,
      foreign20dLots: null,
      investment5dLots: -1000,
      largeHolderPctPointChange: null,
    })
    expect(missing20dSell.regime).toBe('投機')
    expect(missing20dSell.rationale).toContain('20D flow missing')

    const missing20dBuy = classifyChipRegime({
      foreign5dLots: 5000,
      foreign20dLots: null,
      investment5dLots: 1000,
      largeHolderPctPointChange: null,
    })
    expect(missing20dBuy.regime).toBe('投機')
    expect(missing20dBuy.rationale).toContain('20D flow missing')
  })
})

describe('decideTradeAction status routing', () => {
  const GATE_PASS = { passed: true, reason: null }
  const GATE_FAIL = { passed: false, reason: 'stale snapshot' }

  it('forces 觀望 + degraded when gate fails', () => {
    const r = decideTradeAction({
      status: '主攻',
      signal_score: 90,
      triggers_matched: ALL_PASS_3,
      gate: GATE_FAIL,
    })
    expect(r.primary).toBe('觀望')
    expect(r.degraded).toBe(true)
  })

  it('主攻 + signal 70+ + 2/3 PASS → 加碼', () => {
    const r = decideTradeAction({
      status: '主攻',
      signal_score: 80,
      triggers_matched: ALL_PASS_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('加碼')
  })
  it('主攻 + signal 60-69 → 維持', () => {
    const r = decideTradeAction({
      status: '主攻',
      signal_score: 65,
      triggers_matched: MIXED_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('維持')
  })
  it('主攻 + signal < 60 → 觀望', () => {
    const r = decideTradeAction({
      status: '主攻',
      signal_score: 50,
      triggers_matched: ALL_FAIL_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('觀望')
  })
  it('Watch with strong signals → 維持 + 觀望 secondary', () => {
    const r = decideTradeAction({
      status: 'Watch',
      signal_score: 80,
      triggers_matched: ALL_PASS_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('維持')
    expect(r.secondary).toBe('觀望')
  })
  it('Watch with weak signals → 觀望', () => {
    const r = decideTradeAction({
      status: 'Watch',
      signal_score: 60,
      triggers_matched: ALL_FAIL_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('觀望')
  })
  it('Radar always 觀望 regardless of signal', () => {
    const r = decideTradeAction({
      status: 'Radar',
      signal_score: 95,
      triggers_matched: ALL_PASS_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('觀望')
  })
  it('C 級 → 退出', () => {
    const r = decideTradeAction({
      status: 'C 級',
      signal_score: 50,
      triggers_matched: ALL_FAIL_3,
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('退出')
  })
  it('NEED_FILL → 觀望 + degraded', () => {
    const r = decideTradeAction({
      status: 'NEED_FILL',
      signal_score: 0,
      triggers_matched: [],
      gate: GATE_PASS,
    })
    expect(r.primary).toBe('觀望')
    expect(r.degraded).toBe(true)
  })
})

describe('buildTradeDecisionRow integration', () => {
  it('produces schema-shaped row for 3231 緯創 happy path', () => {
    const row = buildTradeDecisionRow({
      code: '3231',
      name: '緯創',
      primary_label: '便宜還沒被搶光',
      status: '主攻',
      dimensions: { value: 90, growth: 85, flow: 80, risk: 70 },
      triggers_matched: ALL_PASS_3,
      exit_signals_remaining: [{ signal: 'ODM 毛利率不跟上', triggered: false }],
      data_quality: FRESH_DQ,
      source_citations: [{ source: 'docs/podcast/2026-05-27/...', level: 'A' }],
    })
    expect(row.code).toBe('3231')
    expect(row.signal_score).toBeGreaterThanOrEqual(70)
    expect(row.trade_action.primary).toBe('加碼')
    expect(row.decision_degraded).toBe(false)
  })
  it('produces degraded row when data stale', () => {
    const row = buildTradeDecisionRow({
      code: '3231',
      name: '緯創',
      primary_label: '便宜還沒被搶光',
      status: '主攻',
      dimensions: { value: 90, growth: 85, flow: 80, risk: 70 },
      triggers_matched: ALL_PASS_3,
      exit_signals_remaining: [],
      data_quality: STALE_DQ,
      source_citations: [],
    })
    expect(row.trade_action.primary).toBe('觀望')
    expect(row.decision_degraded).toMatch(/decision gate degraded/)
  })

  it('attaches structured chip_regime and merges classifier meta with caller chip_meta', () => {
    const base = {
      code: '3231',
      name: '緯創',
      primary_label: '便宜還沒被搶光',
      status: '主攻',
      dimensions: { value: 90, growth: 85, flow: 80, risk: 70 },
      triggers_matched: ALL_PASS_3,
      exit_signals_remaining: [],
      data_quality: FRESH_DQ,
      source_citations: [],
    }
    // accumulation: foreign buying + 千張大戶 increasing
    const buy = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: 66000, foreign20dLots: 80000, investment5dLots: 38000, largeHolderPctPointChange: 3.5 },
    })
    expect(buy.chip_regime.regime).toBe('吸籌')
    expect(buy.chip_regime_meta.confidence).toBe('confirmed')
    // distribution: foreign selling both windows + 千張大戶 decreasing
    const sell = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: -2.1 },
    })
    expect(sell.chip_regime.regime).toBe('出貨')
    expect(sell.chip_regime_meta.confidence).toBe('confirmed')
    // holding unavailable + material aligned flow → flow-only 出貨, while caller provenance survives.
    const flowOnlySell = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: null },
      chip_meta: {
        status: 'unavailable',
        delta: null,
        confidence: 'caller_should_not_win',
        flow_alignment: 'caller_should_not_win',
      },
    })
    expect(flowOnlySell.chip_regime.regime).toBe('出貨')
    expect(flowOnlySell.chip_regime_meta).toMatchObject({
      status: 'unavailable',
      delta: null,
      confidence: 'flow_only_unconfirmed',
      flow_alignment: 'sell_aligned',
      thresholds_version: 'chip-relax-v1',
    })
    // no chip input at all → defensive 投機, chip_regime always present
    const noChip = buildTradeDecisionRow(base)
    expect(noChip.chip_regime.regime).toBe('投機')
    expect(noChip.chip_regime_meta).toMatchObject({
      confidence: 'none',
      flow_alignment: 'missing',
    })
  })

  it('caps actions by chip confidence: confirmed 出貨 hard-caps, flow-only 出貨 soft-caps only 加碼', () => {
    const base = {
      code: '3231',
      name: '緯創',
      primary_label: '便宜還沒被搶光',
      status: '主攻',
      dimensions: { value: 90, growth: 85, flow: 80, risk: 70 }, // high signal → would be 加碼
      triggers_matched: ALL_PASS_3,
      exit_signals_remaining: [],
      data_quality: FRESH_DQ,
      source_citations: [],
    }
    // confirmed 出貨 (foreign sell both + 大戶 decrease) caps 加碼 → 觀望. The cap lives in
    // action_capped_by_chip, NOT decision_degraded (gate-only, Codex P1) — the gate passed.
    const sell = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: -2.1 },
    })
    expect(sell.chip_regime.regime).toBe('出貨')
    expect(sell.chip_regime_meta.confidence).toBe('confirmed')
    expect(sell.trade_action.primary).toBe('觀望')
    expect(sell.action_capped_by_chip).toContain('出貨')
    expect(sell.decision_degraded).toBe(false) // gate passed → NOT a gate degradation
    expect(sell.trade_action.rationale).toContain('出貨') // surfaced for the draft

    const confirmedHold = buildTradeDecisionRow({
      ...base,
      dimensions: { value: 65, growth: 65, flow: 65, risk: 65 }, // signal ~65 → 維持
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: -2.1 },
    })
    expect(confirmedHold.trade_action.primary).toBe('觀望')
    expect(confirmedHold.action_capped_by_chip).toContain('降為觀望')

    // material flow-only 出貨 soft-caps 加碼 → 維持, not 觀望.
    const flowOnlySell = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: null },
    })
    expect(flowOnlySell.chip_regime.regime).toBe('出貨')
    expect(flowOnlySell.chip_regime_meta.confidence).toBe('flow_only_unconfirmed')
    expect(flowOnlySell.trade_action.primary).toBe('維持')
    expect(flowOnlySell.action_capped_by_chip).toContain('加碼降為維持')
    expect(flowOnlySell.action_capped_by_chip).toContain('未經千張大戶確認,信心較低')
    expect(flowOnlySell.decision_degraded).toBe(false)

    // base action already 維持 + flow-only 出貨: action unchanged, warning still surfaced.
    const holdWarned = buildTradeDecisionRow({
      ...base,
      dimensions: { value: 65, growth: 65, flow: 65, risk: 65 }, // signal ~65 → 維持
      chip: { foreign5dLots: -20000, foreign20dLots: -50000, investment5dLots: -3000, largeHolderPctPointChange: null },
    })
    expect(holdWarned.trade_action.primary).toBe('維持')
    expect(holdWarned.action_capped_by_chip).toBe(false) // not capped, just warned
    expect(holdWarned.trade_action.rationale).toContain('未經千張大戶確認,信心較低')

    // weak double-window selling is 投機 and does not inherit the old foreign-fleeing cap.
    const weakSell = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: -100, foreign20dLots: -100, investment5dLots: -1, largeHolderPctPointChange: null },
    })
    expect(weakSell.chip_regime.regime).toBe('投機')
    expect(weakSell.trade_action.primary).toBe('加碼')
    expect(weakSell.action_capped_by_chip).toBe(false)
  })

  it('吸籌 never inflates the base action', () => {
    const base = {
      code: '3231',
      name: '緯創',
      primary_label: '便宜還沒被搶光',
      status: 'Radar',
      dimensions: { value: 90, growth: 85, flow: 80, risk: 70 },
      triggers_matched: ALL_PASS_3,
      exit_signals_remaining: [],
      data_quality: FRESH_DQ,
      source_citations: [],
    }
    const buyRadar = buildTradeDecisionRow({
      ...base,
      chip: { foreign5dLots: 66000, foreign20dLots: 80000, investment5dLots: 38000, largeHolderPctPointChange: null },
    })
    expect(buyRadar.chip_regime.regime).toBe('吸籌')
    expect(buyRadar.trade_action.primary).toBe('觀望')
    expect(buyRadar.action_capped_by_chip).toBe(false) // 吸籌 does not cap or inflate
  })
})

describe('isMomentumLabel (L2 D2)', () => {
  it('matches the canonical 聰明錢 label and the explicit set', () => {
    expect(isMomentumLabel('聰明錢先進場排隊')).toBe(true)
    expect(isMomentumLabel('聰明錢')).toBe(true)
    expect(isMomentumLabel('動能')).toBe(true)
    expect(isMomentumLabel('高彈性')).toBe(true)
  })
  it('does NOT mis-fire on substrings like 低動能 (explicit set, not regex — Qwen Q4)', () => {
    expect(isMomentumLabel('低動能')).toBe(false)
    expect(isMomentumLabel('便宜還沒被搶光')).toBe(false)
    expect(isMomentumLabel('吹的牛開始變營收')).toBe(false)
    expect(isMomentumLabel(null)).toBe(false)
    expect(isMomentumLabel(undefined)).toBe(false)
    expect(isMomentumLabel(123)).toBe(false)
  })
})

describe('computeSignalScore weights (L2 D2)', () => {
  it('defaults to 30/30/30/10 when no weights given (口徑 unchanged)', () => {
    expect(DEFAULT_SIGNAL_WEIGHTS).toEqual({ value: 0.3, growth: 0.3, flow: 0.3, risk: 0.1 })
    // 40*.3 + 49*.3 + 90*.3 + 25*.1 = 56.2 → 56
    expect(computeSignalScore({ value: 40, growth: 49, flow: 90, risk: 25 })).toBe(56)
  })
  it('flow-led momentum weights raise a flow-dominant stock', () => {
    expect(MOMENTUM_SIGNAL_WEIGHTS).toEqual({ value: 0.15, growth: 0.3, flow: 0.45, risk: 0.1 })
    // 40*.15 + 49*.3 + 90*.45 + 50*.1 = 65.7 → 66 (with D1-refunded risk 50)
    expect(computeSignalScore({ value: 40, growth: 49, flow: 90, risk: 50, weights: MOMENTUM_SIGNAL_WEIGHTS })).toBe(66)
  })
})

describe('buildTradeDecisionRow — L2 momentum re-rating (南電 8046 case)', () => {
  // 南電 6/26 近似: value≈40 growth≈49 flow≈90, risk=25 (runUp -25, pbr -20),
  // 1M∈[30,50) 非極端, PBR>8, status=Watch, chip=吸籌 flow_only_unconfirmed.
  const nanya = {
    code: '8046',
    name: '南電',
    primary_label: '聰明錢先進場排隊',
    status: 'Watch',
    dimensions: { value: 40, growth: 49, flow: 90, risk: 25 },
    risk_meta: { runUpPenalty: -25, pbrPenalty: -20, pct1m: 35, pbr: 9.2 },
    triggers_matched: [
      { condition: '估值', status: 'FAIL' },
      { condition: '成長', status: 'FAIL' },
      { condition: '籌碼', status: 'PASS' },
    ],
    exit_signals_remaining: [],
    data_quality: FRESH_DQ,
    source_citations: [{ source: 'test', level: 'A' }],
    // flow_only 吸籌: foreign not selling + trust buying, no 千張大戶 (Sponsor-gated).
    chip: { foreign5dLots: 19500, foreign20dLots: 50000, investment5dLots: 1800, largeHolderPctPointChange: null },
  }

  it('flag OFF → unchanged口徑: 觀望, signal 56, no up-route, momentum_rerating=false', () => {
    const off = buildTradeDecisionRow({ ...nanya, momentumRerating: false })
    expect(off.chip_regime.regime).toBe('吸籌')
    expect(off.chip_regime_meta.confidence).toBe('flow_only_unconfirmed')
    expect(off.signal_score).toBe(56)
    expect(off.trade_action.primary).toBe('觀望')
    expect(off.momentum_rerating).toBe(false)
  })

  it('flag ON → catches momentum: 觀望→維持; signal_score stays standard 56 (never inflated); momentum view in rerated_signal=66', () => {
    const on = buildTradeDecisionRow({ ...nanya, momentumRerating: true })
    expect(on.signal_score).toBe(56) // STANDARD composite — re-rating never mutates the routed signal
    expect(on.trade_action.primary).toBe('維持')
    expect(on.trade_action.secondary).toBe('觀望')
    expect(on.trade_action.rationale).toMatch(/觀望升維持/)
    expect(on.trade_action.rationale).toMatch(/追高嚴設停損/)
    expect(on.trade_action.rationale).toMatch(/動能調整 signal~66/) // context only
    expect(on.momentum_rerating).toMatchObject({
      rerated_signal: 66, // risk 25→50 refund + flow-led weights, AUDIT only
      momentum_weights: true,
      risk_refunded: true,
      up_routed: true,
    })
  })

  it('GUARD extreme (1M>50% AND PBR>8) → hard-capped at 觀望 with loud flag, never 維持', () => {
    const extreme = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: true,
      risk_meta: { runUpPenalty: -40, pbrPenalty: -20, pct1m: 62, pbr: 9.2 },
    })
    expect(extreme.trade_action.primary).toBe('觀望')
    expect(extreme.trade_action.rationale).toMatch(/估值極端/)
    expect(extreme.trade_action.rationale).toMatch(/追高嚴設停損/)
    expect(extreme.momentum_rerating.extreme_capped).toBe(true)
  })

  it('GUARD extreme cap CANNOT be bypassed by a high standard signal (native routing uses standard signal, never inflated) — Codex/Qwen F-1', () => {
    // Even with dimensions that would yield a high re-rated signal, the routed signal_score
    // is the STANDARD composite, so a Watch stock here stays 觀望 natively then hits the
    // extreme cap in the up-route branch — it can never reach native 維持 via re-rating.
    const extremeStrong = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: true,
      dimensions: { value: 80, growth: 80, flow: 90, risk: 10 },
      risk_meta: { runUpPenalty: -40, pbrPenalty: -20, pct1m: 62, pbr: 9.2 },
      triggers_matched: ALL_PASS_3,
    })
    // standard signal = 80*.3+80*.3+90*.3+10*.1 = 76 → Watch native 維持 already (pre-existing,
    // not re-rating-driven). The extreme guard only governs re-rating's own up-route, so a
    // pre-existing native 維持 is out of scope here; assert re-rating did NOT additionally
    // up-route or inflate.
    expect(extremeStrong.signal_score).toBe(76)
    expect(extremeStrong.momentum_rerating.up_routed).toBe(false)
  })

  it('GUARD falling-knife 吸籌 (pct1m<-15%) → run-up refund does NOT fire (Codex/Qwen F-3)', () => {
    const falling = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: true,
      risk_meta: { runUpPenalty: -5, pbrPenalty: -20, pct1m: -20, pbr: 9 },
    })
    expect(falling.momentum_rerating.risk_refunded).toBe(false)
  })

  it('GUARD non-吸籌 (投機) momentum-label stock → NO re-rating, signal stays standard, action unchanged (Codex/Qwen F-4)', () => {
    // 投機: foreign positive but tiny + no trust buy → not 吸籌. Even with a momentum label
    // and high flow, the standard signal routes the action; re-rating is skipped entirely.
    const spec = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: true,
      dimensions: { value: 40, growth: 85, flow: 90, risk: 50 },
      chip: { foreign5dLots: 10, foreign20dLots: 10, investment5dLots: 0, largeHolderPctPointChange: null },
    })
    expect(spec.chip_regime.regime).not.toBe('吸籌')
    const off = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: false,
      dimensions: { value: 40, growth: 85, flow: 90, risk: 50 },
      chip: { foreign5dLots: 10, foreign20dLots: 10, investment5dLots: 0, largeHolderPctPointChange: null },
    })
    expect(spec.signal_score).toBe(off.signal_score) // no inflation
    expect(spec.trade_action.primary).toBe(off.trade_action.primary) // action identical
    expect(spec.momentum_rerating.risk_refunded).toBe(false)
    expect(spec.momentum_rerating.momentum_weights).toBe(false)
  })

  it('GUARD 主攻 投機 cannot jump 觀望→加碼 via re-rating (signal never inflated — Codex/Qwen F-5)', () => {
    const main = buildTradeDecisionRow({
      ...nanya,
      status: '主攻',
      momentumRerating: true,
      dimensions: { value: 0, growth: 80, flow: 100, risk: 50 },
      chip: { foreign5dLots: 10, foreign20dLots: 10, investment5dLots: 0, largeHolderPctPointChange: null },
      triggers_matched: ALL_PASS_3,
    })
    // standard signal = 0*.3+80*.3+100*.3+50*.1 = 59 → 主攻 觀望. Re-rating cannot lift it
    // (投機, not 吸籌). No two-level jump.
    expect(main.signal_score).toBe(59)
    expect(main.trade_action.primary).toBe('觀望')
  })

  it('GUARD no 吸籌 (出貨) → never up-routes even with flag ON', () => {
    const sell = buildTradeDecisionRow({
      ...nanya,
      momentumRerating: true,
      chip: { foreign5dLots: -2000, foreign20dLots: -8000, investment5dLots: -500, largeHolderPctPointChange: null },
    })
    expect(sell.chip_regime.regime).not.toBe('吸籌')
    expect(sell.trade_action.primary).toBe('觀望')
  })

  it('value-thesis 吸籌 → D1 refund applies (chip-gated) but D2 weights do NOT (label-gated)', () => {
    const valueThesis = buildTradeDecisionRow({ ...nanya, primary_label: '便宜還沒被搶光', momentumRerating: true })
    expect(valueThesis.momentum_rerating.momentum_weights).toBe(false)
    expect(valueThesis.momentum_rerating.risk_refunded).toBe(true) // chip 吸籌 + run-up
    expect(valueThesis.trade_action.primary).toBe('維持') // up-route is label-agnostic
  })

  it('GUARD gate-degraded (stale data) → never up-routes (degraded path excluded)', () => {
    const stale = buildTradeDecisionRow({ ...nanya, momentumRerating: true, data_quality: STALE_DQ })
    expect(stale.trade_action.primary).toBe('觀望')
    expect(stale.decision_degraded).toMatch(/decision gate degraded/)
  })

  it('GUARD up-route never inflates an existing 主攻/加碼 (only lifts 觀望)', () => {
    const strong = buildTradeDecisionRow({
      ...nanya,
      status: '主攻',
      dimensions: { value: 90, growth: 85, flow: 90, risk: 70 },
      risk_meta: { runUpPenalty: 0, pbrPenalty: 0, pct1m: 5, pbr: 2 },
      triggers_matched: ALL_PASS_3,
      momentumRerating: true,
    })
    expect(strong.trade_action.primary).toBe('加碼')
  })
})

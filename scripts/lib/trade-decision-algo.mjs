// @ts-check
/**
 * trade-decision-algo.mjs
 *
 * Pure function: maps per-stock raw signals → trade-decision.md schema row.
 * Consumed by:
 *   - scripts/podcast-cron.mjs (Day 4 Codex work)
 *   - tests/lib/trade-decision-algo.test.mjs
 *
 * Spec references:
 *   - docs/podcast/stock-tracking-and-strategy-validation-spec.md v1.260529 §10
 *   - docs/podcast/2026-05-29-mvp-cron-plan.md v0.2 §4.4 (trade_action gate)
 *   - schemas/trade-decision.schema.json
 *
 * Pure: no I/O, no global state. All inputs explicit.
 */

import { toNullableNumber } from '../../src/lib/numericUtils.js'
import { normalizeTradingDayKey } from '../../src/lib/datetime.js'
import { tradingDaysSince } from '../../src/lib/freshness.js'

/**
 * @typedef {'主攻'|'Watch'|'Radar'|'C 級'|'NEED_FILL'} Status
 * @typedef {'加碼'|'維持'|'減碼'|'退出'|'觀望'} TradeAction
 * @typedef {'PASS'|'FAIL'|'UNKNOWN'} TriggerStatus
 * @typedef {'吸籌'|'投機'|'出貨'} ChipRegime
 * @typedef {'confirmed'|'flow_only_unconfirmed'|'none'} ChipConfidence
 * @typedef {'sell_aligned'|'buy_aligned'|'mixed'|'flat'|'missing'} ChipFlowAlignment
 * @typedef {'material'|'weak'|'unknown'} ChipFlowStrength
 */

/**
 * Independent decision gate (per plan §4.4).
 * Returns { passed, reason } — if !passed, action auto-degrades to 觀望.
 *
 * @param {object} dq data_quality block
 * @param {number} dq.snapshot_age_minutes
 * @param {string|null} [dq.snapshot_as_of]
 * @param {'fresh'|'stale'|'missing'|string|null} [dq.snapshot_freshness_status]
 * @param {string|null} [dq.snapshot_freshness_reason]
 * @param {number|null} [dq.snapshot_lag_trading_days]
 * @param {number} dq.val_confidence
 * @param {number} dq.fields_filled_rate
 * @param {object} options
 * @param {boolean} [options.qualityGateTrip] — if any group-aware-aware Quality Gate failed for THIS stock
 * @returns {{ passed: boolean, reason: string | null }}
 */
export function evaluateDecisionGate(dq, { qualityGateTrip = false } = {}) {
  if (dq == null || typeof dq !== 'object') {
    return { passed: false, reason: 'data_quality missing' }
  }
  // Guard null/undefined BEFORE Number(): Number(null) === 0 would mask unknown
  // age as 0-minutes-fresh and silently PASS the gate (the classic Number(null)
  // trap, memory feedback_number_null_zero_trap). Only a genuine numeric 0 = "just now".
  const age = dq.snapshot_age_minutes == null ? NaN : Number(dq.snapshot_age_minutes)
  const conf = Number(dq.val_confidence)
  const fill = Number(dq.fields_filled_rate)

  if (hasOwn(dq, 'snapshot_freshness_status')) {
    const status = normalizeFreshnessStatus(dq.snapshot_freshness_status)
    const asOf = normalizeTradingDayKey(dq.snapshot_as_of)
    if (!status) {
      return {
        passed: false,
        reason: describeSnapshotFreshnessFailure(dq, 'missing'),
      }
    }
    if (status !== 'fresh') {
      return {
        passed: false,
        reason: describeSnapshotFreshnessFailure(dq, status),
      }
    }
    if (!asOf) {
      return {
        passed: false,
        reason: 'snapshot_as_of missing for fresh snapshot',
      }
    }
  } else {
    // Legacy artifacts/tests without trading-day freshness still use the audited 360min gate.
    // R2 fix: V1 Mon 16:40 fires 3h+ after market close (13:30) → 180min ceiling was
    // too tight, every Monday run would degrade. 360min gives buffer for V1 timing
    // while still catching truly stale data (next-day data older than 6h).
    if (!Number.isFinite(age)) {
      return { passed: false, reason: 'snapshot_age unknown → treated as stale' }
    }
    if (age > 360) {
      return { passed: false, reason: `snapshot_age ${age}min > 360min threshold` }
    }
  }
  if (!Number.isFinite(conf) || conf < 80) {
    return { passed: false, reason: `val_confidence ${conf} < 80 threshold` }
  }
  if (!Number.isFinite(fill) || fill < 0.95) {
    return { passed: false, reason: `fields_filled_rate ${fill} < 0.95 threshold` }
  }
  if (qualityGateTrip) {
    return { passed: false, reason: 'Quality Gate tripped for this stock' }
  }
  return { passed: true, reason: null }
}

/**
 * Composite signal_score (0-100) from three strategy dimensions.
 * Per spec §5 + selection-framework §3 + plan §5.
 *
 * Weights (spec §11.1 R2 adjusted for MVP):
 *   - 估值面 (思路 1 「便宜還沒被搶光」): 30
 *   - 成長面 (思路 2 「吹的牛開始變營收」): 30
 *   - 籌碼面 (思路 3 「聰明錢先進場排隊」): 30
 *   - 風控面 (價格位置 + 估值警戒): 10
 *
 * Each dimension scored 0-100 from caller; this function just composites.
 *
 * @param {object} dims
 * @param {number} dims.value (0-100)
 * @param {number} dims.growth (0-100)
 * @param {number} dims.flow (0-100)
 * @param {number} dims.risk (0-100, higher = safer)
 * @returns {number} 0-100
 */
export function computeSignalScore({ value, growth, flow, risk, weights } = {}) {
  const v = clamp01(value)
  const g = clamp01(growth)
  const f = clamp01(flow)
  const r = clamp01(risk)
  const w = weights || DEFAULT_SIGNAL_WEIGHTS
  return Math.round(v * w.value + g * w.growth + f * w.flow + r * w.risk)
}

/** Default composite weights (estable since MVP): value/growth/flow/risk. */
export const DEFAULT_SIGNAL_WEIGHTS = { value: 0.3, growth: 0.3, flow: 0.3, risk: 0.1 }

/**
 * Momentum / smart-money weights (L2 D2): for flow-thesis stocks the strongest
 * dimension is 籌碼, so flow leads (.45) and value is de-emphasised (.15). Only
 * applied behind the momentum-rerating flag for labels in MOMENTUM_LABELS.
 */
export const MOMENTUM_SIGNAL_WEIGHTS = { value: 0.15, growth: 0.3, flow: 0.45, risk: 0.1 }

/**
 * Explicit label set (NOT a regex — per Qwen Q4, a substring match would mis-fire on a
 * future「低動能」label). A stock's primary_label must equal one of these for the
 * momentum weights to apply.
 */
export const MOMENTUM_LABELS = new Set(['聰明錢先進場排隊', '聰明錢', '動能', '高彈性'])

/** True if this label is a flow/momentum thesis that should use MOMENTUM_SIGNAL_WEIGHTS. */
export function isMomentumLabel(label) {
  if (typeof label !== 'string') return false
  const trimmed = label.trim()
  if (MOMENTUM_LABELS.has(trimmed)) return true
  // Allow exact prefix「聰明錢…」(the canonical universe label is「聰明錢先進場排隊」)
  // while still rejecting a hypothetical「低動能」(which is not in the set and does not
  // start with a momentum token).
  return trimmed.startsWith('聰明錢')
}

function clamp01(n) {
  if (n == null) return 0
  const x = Number(n)
  if (!Number.isFinite(x)) return 0
  if (x < 0) return 0
  if (x > 100) return 100
  return x
}

const CHIP_THRESHOLDS_VERSION = 'chip-relax-v1'

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function finiteOrNull(value) {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function normalizeFreshnessStatus(value) {
  const status = String(value || '').trim()
  return status === 'fresh' || status === 'stale' || status === 'missing' ? status : null
}

function resolveSnapshotLagTradingDays(dq) {
  const explicit = finiteOrNull(dq?.snapshot_lag_trading_days)
  if (explicit != null) return explicit

  const asOf = normalizeTradingDayKey(dq?.snapshot_as_of)
  const checkedDate = normalizeTradingDayKey(dq?.snapshot_checked_market_date)
  if (!asOf || !checkedDate) return null
  return tradingDaysSince(asOf, checkedDate)
}

function describeSnapshotFreshnessFailure(dq, status) {
  const asOf = normalizeTradingDayKey(dq?.snapshot_as_of)
  const lag = resolveSnapshotLagTradingDays(dq)
  const age = finiteOrNull(dq?.snapshot_age_minutes)
  const reason = String(dq?.snapshot_freshness_reason || '').trim()
  const parts = [`snapshot_freshness ${status || 'missing'}`]
  if (asOf) parts.push(`as_of ${asOf}`)
  parts.push(lag == null ? 'lag unknown' : `lag ${lag} trading_days`)
  if (age != null) parts.push(`raw_age ${age}min`)
  if (reason) parts.push(`reason ${reason}`)
  return parts.join('; ')
}

// Strict: reuse the audited parser so present-but-junk (null/''/bool/array) can NOT coerce
// into fake 0/1 chip flow (Codex+Qwen chip-relax review blocker). null = unknown, not flat.
const chipNum = toNullableNumber

/**
 * @param {number|null} foreign5d
 * @param {number|null} foreign20d
 * @param {number|null} investment5d
 * @param {number|null} net5d
 * @returns {ChipFlowAlignment}
 */
function classifyFlowAlignment(foreign5d, foreign20d, investment5d, net5d) {
  if (foreign5d == null || foreign20d == null) return 'missing'
  if (foreign5d === 0 && foreign20d === 0 && (investment5d == null || investment5d === 0)) {
    return 'flat'
  }
  if (foreign5d < 0 && foreign20d < 0) {
    return investment5d != null && investment5d > 0 && net5d != null && net5d >= 0
      ? 'mixed'
      : 'sell_aligned'
  }
  if (foreign5d >= 0 && foreign20d >= 0) {
    return investment5d != null && investment5d < 0 && net5d != null && net5d <= 0
      ? 'mixed'
      : 'buy_aligned'
  }
  return 'mixed'
}

/**
 * @param {number|null} foreign5d
 * @param {number|null} foreign20d
 * @param {number|null} investment5d
 * @param {number|null} net5d
 * @returns {ChipFlowStrength}
 */
function classifyFlowStrength(foreign5d, foreign20d, investment5d, net5d) {
  if (foreign5d == null || foreign20d == null) return 'unknown'
  const materialSell = foreign5d <= -300 && foreign20d <= -1000
  const materialBuy =
    (foreign5d >= 0 &&
      foreign20d >= 0 &&
      investment5d != null &&
      investment5d > 0 &&
      net5d != null &&
      net5d >= 300) ||
    (investment5d == null && foreign5d >= 300 && foreign20d >= 1000)
  return materialSell || materialBuy ? 'material' : 'weak'
}

/**
 * @param {ChipConfidence} confidence
 * @param {ChipFlowAlignment} flow_alignment
 * @param {ChipFlowStrength} flow_strength
 * @param {boolean} large_holder_available
 * @returns {{ confidence: ChipConfidence, flow_alignment: ChipFlowAlignment, flow_strength: ChipFlowStrength, large_holder_available: boolean, thresholds_version: string }}
 */
function chipMeta(confidence, flow_alignment, flow_strength, large_holder_available) {
  return {
    confidence,
    flow_alignment,
    flow_strength,
    large_holder_available,
    thresholds_version: CHIP_THRESHOLDS_VERSION,
  }
}

/**
 * Flow × holding cross-classification for decision narratives.
 *
 * 出貨 is intentionally strict: institutional flow must be selling and large
 * holders must be reducing. When flow and holding both increase, the correct
 * label is accumulation, not distribution.
 *
 * @param {object} input
 * @param {number|null} [input.foreign5dLots]
 * @param {number|null} [input.foreign20dLots]
 * @param {number|null} [input.investment5dLots]
 * @param {number|null} [input.largeHolderPctPointChange]
 * @returns {{ regime: ChipRegime, rationale: string, meta: ReturnType<typeof chipMeta> }}
 */
export function classifyChipRegime(input = {}) {
  const foreign5d = chipNum(input.foreign5dLots)
  const foreign20d = chipNum(input.foreign20dLots)
  const investment5d = chipNum(input.investment5dLots)
  const largeHolderDelta = chipNum(input.largeHolderPctPointChange)
  const net5dInstitutional = foreign5d == null ? null : foreign5d + (investment5d ?? 0)
  const flowAlignment = classifyFlowAlignment(
    foreign5d,
    foreign20d,
    investment5d,
    net5dInstitutional
  )
  const flowStrength = classifyFlowStrength(foreign5d, foreign20d, investment5d, net5dInstitutional)
  const largeHolderAvailable = largeHolderDelta != null

  const foreignSelling = foreign5d != null && foreign20d != null && foreign5d < 0 && foreign20d < 0
  // Net institutional buying (NOT a loose OR): a tiny investment-trust buy must not flip
  // accumulation while foreign is selling on both windows (Codex/Qwen B2). Requires net
  // 5D institutional buying AND the 20D window not negative (when known).
  const institutionalBuying =
    net5dInstitutional != null && net5dInstitutional > 0 && (foreign20d == null || foreign20d >= 0)
  const largeHolderIncreasing = largeHolderDelta != null && largeHolderDelta > 0
  const largeHolderDecreasing = largeHolderDelta != null && largeHolderDelta < 0

  if (largeHolderAvailable) {
    const meta = chipMeta('confirmed', flowAlignment, flowStrength, true)

    if (foreignSelling && largeHolderDecreasing) {
      return {
        regime: '出貨',
        rationale: '法人賣超且千張大戶持股下降',
        meta,
      }
    }

    if (institutionalBuying && largeHolderIncreasing) {
      return {
        regime: '吸籌',
        rationale: '法人或投信買超且千張大戶持股上升',
        meta,
      }
    }

    return {
      regime: '投機',
      rationale: 'flow 與 holding 方向不一致 → 投機(證據不足,觀望)',
      meta,
    }
  }

  if (foreign5d == null) {
    return {
      regime: '投機',
      rationale: 'foreign5d flow missing → 投機(證據不足,觀望)',
      meta: chipMeta('none', 'missing', 'unknown', false),
    }
  }

  if (foreign20d == null) {
    return {
      regime: '投機',
      rationale: '20D flow missing → 投機(證據不足,觀望)',
      meta: chipMeta('none', 'missing', 'unknown', false),
    }
  }

  const flowOnlyWarning = '未經千張大戶確認,信心較低'
  const materialPersistentForeignSell =
    foreign5d <= -300 && foreign20d <= -1000 && foreign20d <= foreign5d
  const materialFlowOnlyBuy =
    foreign5d >= 0 &&
    foreign20d >= 0 &&
    investment5d != null &&
    investment5d > 0 &&
    net5dInstitutional != null &&
    net5dInstitutional >= 300
  const foreignOnlyBuyFallback = investment5d == null && foreign5d >= 300 && foreign20d >= 1000

  if (
    materialPersistentForeignSell &&
    net5dInstitutional != null &&
    (net5dInstitutional < 0 || (investment5d != null && investment5d <= 0))
  ) {
    return {
      regime: '出貨',
      rationale: `外資 5D/20D 持續賣超達門檻,${flowOnlyWarning}`,
      meta: chipMeta('flow_only_unconfirmed', 'sell_aligned', flowStrength, false),
    }
  }

  if (
    foreign5d < 0 &&
    (investment5d ?? 0) > 0 &&
    net5dInstitutional != null &&
    net5dInstitutional >= 0
  ) {
    return {
      regime: '投機',
      rationale: '外資賣超但投信買超抵銷 → 投機(方向分歧)',
      meta: chipMeta('none', 'mixed', flowStrength, false),
    }
  }

  if (materialFlowOnlyBuy) {
    return {
      regime: '吸籌',
      rationale: `外資未賣且投信買超達門檻,${flowOnlyWarning}`,
      meta: chipMeta('flow_only_unconfirmed', 'buy_aligned', flowStrength, false),
    }
  }

  if (foreignOnlyBuyFallback) {
    return {
      regime: '吸籌',
      rationale: `外資 5D/20D 買超達門檻且投信欄位缺失,${flowOnlyWarning}`,
      meta: chipMeta('flow_only_unconfirmed', 'buy_aligned', flowStrength, false),
    }
  }

  // 投機 = NOT a buy cue — it means evidence is insufficient/conflicting (觀望). Make the
  // reason explicit, especially when weekly 千張大戶 data is missing (Qwen A / E display).
  const reason =
    flowAlignment === 'mixed'
      ? 'flow 方向分歧'
      : flowAlignment === 'flat'
        ? 'flow 持平'
        : flowStrength === 'weak'
          ? 'flow 未達 material 門檻'
          : '千張大戶資料缺失'
  return {
    regime: '投機',
    rationale: `${reason} → 投機(證據不足,觀望)`,
    meta: chipMeta('none', flowAlignment, flowStrength, false),
  }
}

/**
 * Decision confidence (0-1) — how much we trust the action.
 * Reduces with stale data / low fill rate / val_confidence < 90.
 *
 * @param {{ snapshot_age_minutes:number, snapshot_freshness_status?:string|null, val_confidence:number, fields_filled_rate:number }} dq
 * @returns {number} 0-1
 */
export function computeDecisionConfidence(dq) {
  if (dq == null) return 0
  // Number(null) === 0 would treat unknown age as freshest (factor 1.0) — guard it.
  const age = dq.snapshot_age_minutes == null ? NaN : Number(dq.snapshot_age_minutes)
  const conf = Number(dq.val_confidence)
  const fill = Number(dq.fields_filled_rate)
  const ageFactor = hasOwn(dq, 'snapshot_freshness_status')
    ? normalizeFreshnessStatus(dq.snapshot_freshness_status) === 'fresh'
      ? 1
      : 0
    : Number.isFinite(age)
      ? Math.max(0, 1 - age / 360)
      : 0
  const confFactor = Number.isFinite(conf) ? clamp01(conf) / 100 : 0
  const fillFactor = Number.isFinite(fill) ? Math.max(0, Math.min(1, fill)) : 0
  return Math.round((ageFactor * 0.3 + confFactor * 0.5 + fillFactor * 0.2) * 100) / 100
}

/**
 * Momentum-rerating 的資格判定，抽成**純述詞**。
 *
 * 抽出來的理由：它是四個布林的合取，而「四個 conjunct 各自被拿掉都要紅」需要四支
 * 只有一個為 false 的情境；「`&&` 換成別的布林關係」則需要更多組合。
 * 內嵌在 `buildTradeDecisionRow` 裡的話，每組合都要造一次完整 fixture 才測得到；
 * 抽出來就能直接跑完整 16 組真值表（Codex R35 裁決 2）。
 *
 * @param {{ chipIsAccumulation: boolean, isWaiting: boolean, degraded: boolean, extremeCapped: boolean }} input
 * @returns {boolean}
 */
export function isEligibleForMomentumRerating({
  chipIsAccumulation,
  isWaiting,
  degraded,
  extremeCapped,
}) {
  return Boolean(chipIsAccumulation) && Boolean(isWaiting) && !degraded && !extremeCapped
}

/**
 * Map signal_score + status + triggers + gate → trade_action.
 * Per spec §10 + plan §4.4.
 *
 * Status filters:
 *   - 主攻 + signal>=70 + triggers >= 2/3 PASS → 加碼/維持
 *   - 主攻 + signal 60-69 → 維持
 *   - Watch → 觀望 (cap at 維持 even if signals strong, until manually upgraded)
 *   - Radar → 觀望 always
 *   - C 級 → 退出 candidate
 *   - NEED_FILL → 觀望 + degrade
 *
 * @param {object} ctx
 * @param {Status} ctx.status
 * @param {number} ctx.signal_score
 * @param {Array<{condition:string,status:TriggerStatus}>} ctx.triggers_matched
 * @param {{passed:boolean, reason:string|null}} ctx.gate
 * @returns {{ primary: TradeAction, secondary: TradeAction | undefined, rationale: string, degraded: boolean }}
 */
export function decideTradeAction({ status, signal_score, triggers_matched, gate }) {
  // Gate-block always wins: if gate fails, force 觀望.
  if (!gate.passed) {
    return {
      primary: '觀望',
      rationale: `decision gate degraded: ${gate.reason}`,
      degraded: true,
      secondary: undefined,
    }
  }

  const passCount = triggers_matched.filter((t) => t.status === 'PASS').length
  const totalTriggers = triggers_matched.length
  const passRatio = totalTriggers > 0 ? passCount / totalTriggers : 0

  // Status-based routing.
  if (status === 'C 級') {
    return {
      primary: '退出',
      rationale: `status C 級 — should exit`,
      degraded: false,
      secondary: undefined,
    }
  }
  if (status === 'NEED_FILL') {
    return {
      primary: '觀望',
      rationale: 'NEED_FILL — insufficient data for action',
      degraded: true,
      secondary: undefined,
    }
  }
  if (status === 'Radar') {
    return {
      primary: '觀望',
      rationale: `Radar — waiting for catalyst (signal_score=${signal_score})`,
      degraded: false,
      secondary: undefined,
    }
  }
  if (status === 'Watch') {
    if (signal_score >= 75 && passRatio >= 0.6) {
      return {
        primary: '維持',
        secondary: '觀望',
        rationale: `Watch with strong signals (${passCount}/${totalTriggers}) — maintain, await upgrade trigger`,
        degraded: false,
      }
    }
    return {
      primary: '觀望',
      rationale: `Watch — signal_score=${signal_score} not at upgrade threshold`,
      degraded: false,
      secondary: undefined,
    }
  }
  // status === '主攻'
  if (signal_score >= 70 && passRatio >= 0.66) {
    return {
      primary: '加碼',
      secondary: '維持',
      rationale: `主攻 + signal ${signal_score} + ${passCount}/${totalTriggers} triggers PASS`,
      degraded: false,
    }
  }
  if (signal_score >= 60) {
    return {
      primary: '維持',
      rationale: `主攻 + signal ${signal_score} (60-69) — hold position`,
      degraded: false,
      secondary: undefined,
    }
  }
  return {
    primary: '觀望',
    rationale: `主攻 but signal ${signal_score} < 60 — re-evaluate`,
    degraded: false,
    secondary: undefined,
  }
}

/**
 * High-level: build a complete trade-decision schema row from inputs.
 * This is what cron main script calls per stock.
 *
 * @param {object} input
 * @param {string} input.code
 * @param {string} input.name
 * @param {string} input.primary_label
 * @param {Status} input.status
 * @param {{value:number,growth:number,flow:number,risk:number}} input.dimensions
 * @param {Array<{condition:string,status:TriggerStatus,value?:any}>} input.triggers_matched
 * @param {Array<{signal:string,triggered:boolean,evidence?:string}>} input.exit_signals_remaining
 * @param {{snapshot_age_minutes:number,snapshot_as_of?:string|null,snapshot_freshness_status?:string|null,snapshot_freshness_reason?:string|null,snapshot_lag_trading_days?:number|null,val_confidence:number,fields_filled_rate:number}} input.data_quality
 * @param {Array<{source:string,quote?:string,level:'A'|'B'|'C'|'D'}>} input.source_citations
 * @param {boolean} [input.qualityGateTrip]
 * @returns {object} trade-decision.schema.json-conformant row
 */
export function buildTradeDecisionRow(input) {
  // L2 momentum re-rating口徑 change is gated behind a flag (default OFF → behaviour
  // identical to before). The flag is passed in (not read from env here) so the lib stays
  // pure/testable; cron reads PODCAST_MOMENTUM_RERATING and forwards it.
  const momentumRerating = !!input.momentumRerating
  const riskMeta = input.risk_meta || {}

  // Chip regime first (D1/D3 both need it). Missing holding (weekly / Sponsor-gated) →
  // largeHolderPctPointChange null → classifier returns 投機, NOT 出貨 (1-c-ii).
  const chip = classifyChipRegime(input.chip || {})
  const chipIsAccumulation = chip.regime === '吸籌'

  // signal_score is ALWAYS the standard composite (default weights, no refund) — identical
  // to before this change for EVERY row. The momentum re-rating must NEVER mutate the
  // routing/persisted signal: an inflated signal feeding native routing would let an
  // extreme / non-吸籌 / 主攻 stock reach 維持/加碼 while bypassing the chip+extreme guards
  // (Codex/Qwen QA F-1/F-4/F-5). So re-rating is expressed ONLY through the guarded 吸籌
  // up-route below, and the momentum-adjusted view is surfaced as context, never routed on.
  const signal_score = computeSignalScore(input.dimensions)
  const decision_confidence = computeDecisionConfidence(input.data_quality)
  const gate = evaluateDecisionGate(input.data_quality, {
    qualityGateTrip: !!input.qualityGateTrip,
  })
  const action = decideTradeAction({
    status: input.status,
    signal_score,
    triggers_matched: input.triggers_matched,
    gate,
  })
  const pct1m = Number(riskMeta.pct1m)
  const pbr = Number(riskMeta.pbr)
  // Keep the hard-stop evidence independent from the feature flag. Phase A must
  // preserve what would have stopped an eventual state transition even while the
  // momentum route is OFF in production.
  const extremeCap =
    chipIsAccumulation &&
    action.primary === '觀望' &&
    !action.degraded &&
    Number.isFinite(pct1m) &&
    pct1m > 50 &&
    Number.isFinite(pbr) &&
    pbr > 8
  const confirmedDistribution = chip.regime === '出貨' && chip.meta.confidence === 'confirmed'
  const rawEligibility = {
    base_action_primary: action.primary,
    decision_gate_passed: !action.degraded,
    chip_accumulation: chipIsAccumulation,
    eligible_for_momentum_rerating: isEligibleForMomentumRerating({
      chipIsAccumulation,
      isWaiting: action.primary === '觀望',
      degraded: Boolean(action.degraded),
      extremeCapped: extremeCap,
    }),
  }
  const hardStop = {
    data_quality_gate: action.degraded,
    extreme_cap: extremeCap,
    confirmed_distribution: confirmedDistribution,
  }

  // Momentum-adjusted signal — CONTEXT/AUDIT ONLY, never routed on. D1 run-up refund
  // (only a genuine run-up: pct1m>0, so the pct1m<-15 falling penalty is NOT refunded —
  // Codex/Qwen F-3) + D2 flow-led weights (momentum-label 吸籌 only). Computed solely for
  // 吸籌 stocks under the flag, shown in the up-route rationale ("動能調整 signal~N").
  let reratedSignal = null
  let riskRefunded = false
  let useMomentumWeights = false
  if (momentumRerating && chipIsAccumulation) {
    const rp = Number(riskMeta.runUpPenalty)
    const p1 = Number(riskMeta.pct1m)
    let effRisk = input.dimensions
    if (Number.isFinite(p1) && p1 > 0 && rp < 0) {
      const pbrPenalty = Number(riskMeta.pbrPenalty) || 0
      effRisk = { ...input.dimensions, risk: Math.max(0, Math.min(100, 70 + pbrPenalty)) }
      riskRefunded = true
    }
    useMomentumWeights = isMomentumLabel(input.primary_label)
    reratedSignal = computeSignalScore({
      ...effRisk,
      weights: useMomentumWeights ? MOMENTUM_SIGNAL_WEIGHTS : DEFAULT_SIGNAL_WEIGHTS,
    })
  }

  // Chip action policy. Applied AFTER decideTradeAction so it NEVER touches the hard
  // freshness/quality gate — decision_degraded stays gate-only (Codex P1).
  let finalPrimary = action.primary
  let finalSecondary = action.secondary
  let actionCappedByChip = false
  let chipWarning = '' // surfaced in the rationale (→ draft) even when the action is unchanged
  if (
    chip.regime === '出貨' &&
    chip.meta.confidence === 'confirmed' &&
    (action.primary === '加碼' || action.primary === '維持')
  ) {
    // Confirmed distribution (foreign selling both windows + 千張大戶 decreasing) → 觀望.
    finalPrimary = '觀望'
    finalSecondary = undefined
    actionCappedByChip = `籌碼面=出貨(${chip.rationale})→ 加碼/維持 降為觀望`
    chipWarning = actionCappedByChip
  } else if (chip.regime === '出貨' && chip.meta.confidence === 'flow_only_unconfirmed') {
    // Flow-only distribution is intentionally softer: 加碼 → 維持 only. Existing 維持
    // remains 維持, but the unconfirmed warning is still surfaced in the rationale.
    chipWarning = `籌碼面=出貨(${chip.rationale})`
    if (action.primary === '加碼') {
      finalPrimary = '維持'
      finalSecondary = undefined
      actionCappedByChip = `${chipWarning} → 加碼降為維持`
      chipWarning = actionCappedByChip
    }
  } else if (
    momentumRerating &&
    chipIsAccumulation &&
    action.primary === '觀望' &&
    !action.degraded
  ) {
    // ---- UP-route: 吸籌 (L2 D3, momentum re-rating). The mirror of 出貨 down-cap. ----
    // This is the ONLY way momentum re-rating changes an action. Because routing uses the
    // standard signal (above), an inflated signal can NEVER produce a native 維持/加碼 — so
    // every guard lives here and CANNOT be bypassed via native routing (Codex/Qwen F-1/F-5):
    //   • baseline-anchored: only lifts a 觀望 (an existing 維持/加碼 is never reached here);
    //   • one level only: 觀望 → 維持, never 加碼;
    //   • chip-gated: 投機/出貨 never enter this branch (F-4);
    //   • gate-degraded excluded via !action.degraded;
    //   • extreme (1M>50% AND PBR>8) hard-caps at 觀望 (F-1).
    const confTag = chip.meta.confidence === 'confirmed' ? '法人+大戶確認' : '籌碼流向·未經大戶確認'
    const adj = reratedSignal != null ? `·動能調整 signal~${reratedSignal}` : ''
    if (extremeCap) {
      // Hardest zone: smart money present but valuation已脫離河道極遠, re-rating 恐已
      // price-in → keep 觀望, loud flag (Claude R5 arbitration: hard cap > ignorable text).
      finalPrimary = '觀望'
      finalSecondary = undefined
      chipWarning = `籌碼面=吸籌(${confTag})但估值極端(1M ${pct1m.toFixed(0)}%·PBR ${pbr.toFixed(1)})${adj} → 維持觀望·待 status 覆核·追高嚴設停損`
      actionCappedByChip = chipWarning
    } else {
      // Non-extreme 吸籌 (confirmed OR flow_only — user R6 拓動能版): 觀望 → 維持.
      finalPrimary = '維持'
      finalSecondary = '觀望'
      chipWarning = `籌碼面=吸籌(${confTag})${adj} → 觀望升維持·status 待覆核·追高嚴設停損`
      actionCappedByChip = chipWarning
    }
  }
  // Surface the warning/cap in the action rationale so the draft / table shows it —
  // renderDraft only renders trade_action.rationale (Codex P2).
  const finalRationale = chipWarning ? `${action.rationale}｜⚠️ ${chipWarning}` : action.rationale

  return {
    code: input.code,
    name: input.name,
    primary_label: input.primary_label,
    status: input.status,
    signal_score,
    decision_confidence,
    trade_action: {
      primary: finalPrimary,
      ...(finalSecondary ? { secondary: finalSecondary } : {}),
      rationale: finalRationale,
    },
    triggers_matched: input.triggers_matched,
    exit_signals_remaining: input.exit_signals_remaining,
    data_quality: input.data_quality,
    // decision_degraded = HARD GATE degradation ONLY (schema/render contract). A chip cap
    // on a gate-passing row does NOT set this (Codex P1) — that lives in action_capped_by_chip.
    decision_degraded: action.degraded ? action.rationale : false,
    action_capped_by_chip: actionCappedByChip,
    chip_regime: { regime: chip.regime, rationale: chip.rationale },
    chip_regime_meta: { ...(input.chip_meta || {}), ...chip.meta },
    // Phase A decision-history fields. They deliberately record the pre-routing
    // eligibility and hard stops, while trade_action remains the published output.
    // The cron writes these immutable facts; later debounce reads history rather
    // than re-deriving them from a mutable dashboard health blob.
    decision_history: {
      raw_eligibility: rawEligibility,
      hard_stop: hardStop,
    },
    // Momentum re-rating audit trail (L2): the momentum-adjusted signal (context only) +
    // which knobs fired. up_routed/extreme_capped read by the action-level backtest. false
    // when the flag is off. signal_score is NEVER changed by re-rating, so OFF→ON action
    // diffs equal exactly the 吸籌 up-routes — the backtest counts by actual action diff.
    momentum_rerating: momentumRerating
      ? {
          rerated_signal: reratedSignal,
          momentum_weights: useMomentumWeights,
          risk_refunded: riskRefunded,
          up_routed: finalPrimary === '維持' && action.primary === '觀望' && chipIsAccumulation,
          extreme_capped:
            chipIsAccumulation &&
            action.primary === '觀望' &&
            !action.degraded &&
            finalPrimary === '觀望' &&
            /估值極端/.test(chipWarning),
          confidence: chip.meta.confidence,
        }
      : false,
    source_citations: input.source_citations,
  }
}

// @ts-check

/**
 * Chip diagnostics verdict module.
 *
 * Pure: takes per-holding chip metrics, returns a verdict + tone + reason.
 * Driven by patterns articulated in `src/lib/knowledge-base/chip-analysis.json`
 * (ca-001 外資連續買超追蹤 · ca-006 籌碼集中度 · ca-003 主力進場特徵).
 *
 * CHIPS-PAGE-SPEC §4.4 / §4.5 — full 5-state matrix when 大戶 data is present;
 * a no-big fallback when 大戶 is unavailable (Sponsor-gated register tier).
 * The fallback now also emits 鬆動 on strong_sell (since 2026-06-11), so it is
 * 5-verdict output from 2 input dimensions — NOT a "4-state" matrix anymore.
 *
 *   集中 · cta · 法人強買，或法人買 + (大戶加 OR 融資減)
 *   沉澱 · cta-soft · 法人平/小買 + 融資減/平
 *   背離 · negative · 法人買 vs 融資增（或反向）
 *   鬆動 · negative · 法人賣 + (大戶減 OR 融資增)，或法人「大賣」(strong_sell)
 *           — strong_sell 自身即鬆動訊號，no-big fallback 也會發
 *   觀察 · iron · 其他 / 資料不足
 */

/**
 * @typedef {{
 *   inst: number | null,         // 法人 5 日累計買賣超 (張)
 *   big: number | null,          // 大戶比例 3 週變動 (pp) · null = TDCC 尚未涵蓋
 *   margin: number | null,       // 融資 5 日變動 (%) · 正=增=警示
 *   latestForeignLots?: number | null, // 外資最新一日買賣超 (張)
 *   foreign5dNet?: number | null,      // 外資 5 日淨額 (張) — persistence gate
 *   priceWindowDeltaPct?: number | null, // 同 focus price window 的股價變動 (%)
 * }} ChipMetrics
 *
 * @typedef {{
 *   verdict: '集中' | '沉澱' | '背離' | '鬆動' | '觀察',
 *   tone: 'cta' | 'cta-soft' | 'negative' | 'iron',
 *   reason: string,              // 一行白話: 「法人 5 日買超 + 融資退場」
 *   isFallback: boolean,         // true 時前端標「推估結果」
 * }} ChipVerdict
 */

const INST_STRONG_BUY_LOTS = 1500
const INST_BUY_LOTS = 400
const INST_SELL_LOTS = -400
const INST_STRONG_SELL_LOTS = -1500
const LATEST_FOREIGN_STRONG_SELL_LOTS = -1500
// -5% (not -3%): a 2-week -3% move is <1σ noise for many volatile/small-caps
// (Qwen Tier-2b review A2). Paired with the foreign-exit confirmation gate above.
const PRICE_WINDOW_WEAK_DROP_PCT = -5
const MARGIN_HEALTHY_DROP_PCT = -1.0
const MARGIN_WARNING_RISE_PCT = 2.0
const BIG_CONCENTRATION_PP = 0.5
const BIG_LOOSEN_PP = -0.5

function clsInst(inst) {
  if (inst == null || !Number.isFinite(inst)) return 'unknown'
  if (inst >= INST_STRONG_BUY_LOTS) return 'strong_buy'
  if (inst >= INST_BUY_LOTS) return 'buy'
  if (inst <= INST_STRONG_SELL_LOTS) return 'strong_sell'
  if (inst <= INST_SELL_LOTS) return 'sell'
  return 'flat'
}

function clsMargin(margin) {
  if (margin == null || !Number.isFinite(margin)) return 'unknown'
  if (margin <= MARGIN_HEALTHY_DROP_PCT) return 'drop'
  if (margin >= MARGIN_WARNING_RISE_PCT) return 'rise'
  return 'flat'
}

function clsBig(big) {
  if (big == null || !Number.isFinite(big)) return 'unknown'
  if (big >= BIG_CONCENTRATION_PP) return 'concentrate'
  if (big <= BIG_LOOSEN_PP) return 'loosen'
  return 'flat'
}

function formatQuietChipReason(inst, margin) {
  if (inst === 'buy') {
    return margin === 'drop' ? '法人小買，融資減少' : '法人小買，融資沒有明顯動作'
  }
  return margin === 'drop' ? '法人沒有明顯動作，融資減少' : '法人和融資都沒有明顯動作'
}

const TONE_BY_VERDICT = {
  集中: 'cta',
  沉澱: 'cta-soft',
  背離: 'negative',
  鬆動: 'negative',
  觀察: 'iron',
}

function isLatestForeignStrongSell(v) {
  return v != null && Number.isFinite(v) && v <= LATEST_FOREIGN_STRONG_SELL_LOTS
}

function reasonWithLatestForeign(reason) {
  return String(reason || '').includes('外資單日大賣')
    ? reason
    : `${reason || '訊號分歧'}，且外資單日大賣`
}

function isPriceWindowWeak(v) {
  return v != null && Number.isFinite(v) && v <= PRICE_WINDOW_WEAK_DROP_PCT
}

/**
 * Persistence gate (Qwen Tier-2a review A): a single-day foreign sell of -1500張
 * is NOISE for large-caps (2330 routinely ±2-3k/day) — degrading on it alone
 * over-fires and paints healthy 集中 as 觀察 several days/month (spec-documented
 * trade-off, CHIPS-PAGE-SPEC §202). Only act when the 5-day foreign net is ALSO
 * negative — i.e. foreign is genuinely exiting over the window, not a one-off dip
 * in a buying week. (This also correctly spares 華通, whose 5-day foreign is
 * actually +6,824張 from the 6/9·6/11 spikes despite the latest -15,375 day.)
 * @param {number | null | undefined} foreign5dNet — 外資 5 日淨額 (張)
 */
function isPersistentForeignExit(latestForeignLots, foreign5dNet) {
  return (
    isLatestForeignStrongSell(latestForeignLots) &&
    foreign5dNet != null &&
    Number.isFinite(foreign5dNet) &&
    foreign5dNet < 0
  )
}

/**
 * @param {ChipVerdict} base
 * @param {{ latestForeignLots?: number | null, foreign5dNet?: number | null, big: string, hasBig: boolean }} context
 * @returns {ChipVerdict}
 */
function applyLatestForeignSanity(base, context) {
  if (!isPersistentForeignExit(context.latestForeignLots, context.foreign5dNet)) return base
  if (base.verdict === '集中' || base.verdict === '沉澱') {
    return {
      verdict: '觀察',
      tone: TONE_BY_VERDICT['觀察'],
      reason:
        context.hasBig && context.big === 'concentrate'
          ? '法人合計偏多，但外資單日大賣、大戶承接，先列觀察'
          : base.verdict === '沉澱'
            ? '原本偏沉澱，但外資單日大賣，先列觀察'
            : '法人合計偏多，但外資單日大賣，訊號分歧',
      isFallback: base.isFallback,
    }
  }
  if (base.verdict === '背離' || base.verdict === '鬆動') {
    return {
      ...base,
      reason: reasonWithLatestForeign(base.reason),
    }
  }
  return base
}

/**
 * Price is a WEAK signal: a healthy pullback also falls (Qwen Tier-2b review A —
 * a flat -3% gate over-fires on small-cap/volatile noise). So price may only
 * soften 集中/沉澱 → 觀察 when it CONFIRMS a chip-side weakness — here, foreign
 * genuinely exiting over the window (foreign5dNet < 0). A pullback where foreign
 * is still net-buying stays bullish (no misfire). Never creates 背離/鬆動, and
 * never punishes healthy 大戶承接 (`big=concentrate`).
 *
 * @param {ChipVerdict} base
 * @param {{ priceWindowDeltaPct?: number | null, foreign5dNet?: number | null, big: string }} context
 * @returns {ChipVerdict}
 */
function applyPriceWindowSanity(base, context) {
  if (!isPriceWindowWeak(context.priceWindowDeltaPct)) return base
  if (base.verdict !== '集中' && base.verdict !== '沉澱') return base
  if (context.big === 'concentrate') return base
  // Confirmation gate: only degrade when foreign is ALSO exiting over the window.
  const foreignExiting =
    context.foreign5dNet != null &&
    Number.isFinite(context.foreign5dNet) &&
    context.foreign5dNet < 0
  if (!foreignExiting) return base
  return {
    verdict: '觀察',
    tone: TONE_BY_VERDICT['觀察'],
    reason: `${base.reason || '原本偏多'}，但外資退場、股價同步走弱，先列觀察`,
    isFallback: base.isFallback,
  }
}

/**
 * @param {ChipMetrics} metrics
 * @returns {ChipVerdict}
 */
export function computeChipVerdict(metrics) {
  const inst = clsInst(metrics?.inst)
  const margin = clsMargin(metrics?.margin)
  const big = clsBig(metrics?.big)
  const hasBig = big !== 'unknown'
  const hasCompleteSignals = inst !== 'unknown' && big !== 'unknown' && margin !== 'unknown'
  const latestForeignLots = metrics?.latestForeignLots
  const foreign5dNet = metrics?.foreign5dNet
  const priceWindowDeltaPct = metrics?.priceWindowDeltaPct
  const finalize = (base) => {
    const afterForeign = applyLatestForeignSanity(base, {
      latestForeignLots,
      foreign5dNet,
      big,
      hasBig,
    })
    return applyPriceWindowSanity(afterForeign, { priceWindowDeltaPct, foreign5dNet, big })
  }

  // 5-state matrix (TDCC big-holder available).
  if (hasBig) {
    // 集中 · 法人買 (or 強買) + (大戶加 OR 融資減) — 但大戶減碼時不算。
    // 大戶減碼 (big=loosen) 是 hard contradiction：5 日法人合計淨買 + 融資退場
    // 不該被漆成「集中/cta」(多方橘) 而無視強手在分散籌碼。少了 `big !== 'loosen'`
    // guard，margin=drop 會在下面「背離」分支攔到 big=loosen 之前先吃進集中——
    // 華通 (inst buy, big -3.11pp, margin -1.42%) 就是這樣被誤標集中，當時外資
    // 淨賣、股價 -6.7%。(Codex/Claude debug 2026-06-14；price/foreign sanity 是
    // 另一個 Tier-2 follow-up。)
    if (
      (inst === 'buy' || inst === 'strong_buy') &&
      (big === 'concentrate' || margin === 'drop') &&
      big !== 'loosen'
    ) {
      return finalize({
        verdict: '集中',
        tone: TONE_BY_VERDICT['集中'],
        reason: '法人 5 日買超 + ' + (big === 'concentrate' ? '大戶加碼' : '融資退場'),
        isFallback: false,
      })
    }
    // 背離 · 法人買 + 大戶減 (or 融資增)
    if ((inst === 'buy' || inst === 'strong_buy') && (big === 'loosen' || margin === 'rise')) {
      return finalize({
        verdict: '背離',
        tone: TONE_BY_VERDICT['背離'],
        reason: '法人買 + ' + (big === 'loosen' ? '大戶減碼' : '融資追進'),
        isFallback: false,
      })
    }
    // 集中 · 法人「強買」自身即正向訊號。若大戶與融資都持平，沒有背離
    // contradiction，也不該落到 fallback 的「資料未齊」。
    if (inst === 'strong_buy' && big === 'flat' && margin === 'flat') {
      return finalize({
        verdict: '集中',
        tone: TONE_BY_VERDICT['集中'],
        reason: '法人強買，其餘持平',
        isFallback: false,
      })
    }
    // 觀察(分歧) · 法人大賣 但 大戶承接 (concentrate) — 籌碼換手，非單純鬆動。
    // 「鬆動」字面就是籌碼鬆動 = 強手離場；但 big=concentrate 是強手「加碼」，
    // 兩者語意矛盾。所以只要大戶在承接 (concentrate)，就不該讀成鬆動，也不該讀
    // 成「集中」(會把確定的法人大賣漆成多方/橘色，對散戶危險)。例外：融資同步
    // 「追進」(margin rise) 時，散戶搶槓桿 + 法人出貨的當下流向才是真鬆動，蓋過
    // 較落後的週更大戶資料 → 維持鬆動。其餘 (drop / flat / 無融資資料) 皆判觀察。
    // 仲裁紀錄: Qwen Finding #3 主張集中、Codex R1 主張鬆動 → Claude 取中性「觀察」;
    // Qwen 二輪再抓 margin flat 邊界漏判 → carve-out 由 `=== drop` 放寬成 `!== rise`。
    if (inst === 'strong_sell' && big === 'concentrate' && margin !== 'rise') {
      return finalize({
        verdict: '觀察',
        tone: TONE_BY_VERDICT['觀察'],
        reason: '法人賣但大戶承接，訊號分歧',
        isFallback: false,
      })
    }
    // 鬆動 · 法人賣 + 大戶減 (or 融資增)，OR 法人「大賣」(strong_sell)
    // 自己就是鬆動訊號 — 重倉法人出貨 (≤ -1500 張) 即使大戶/融資都平，
    // 也不該被讀成「觀察」。Live 2330 案例: inst=-73,870 張 strong_sell +
    // big flat + margin flat 原本落到 觀察，低估了重倉出貨。
    if (
      ((inst === 'sell' || inst === 'strong_sell') && (big === 'loosen' || margin === 'rise')) ||
      inst === 'strong_sell'
    ) {
      return finalize({
        verdict: '鬆動',
        tone: TONE_BY_VERDICT['鬆動'],
        reason:
          big === 'loosen'
            ? '法人賣 + 大戶分散'
            : margin === 'rise'
              ? '法人賣 + 融資墊高'
              : '法人大賣，籌碼鬆動',
        isFallback: false,
      })
    }
    // 沉澱 · 法人平/小買 + 大戶平 + 融資減/平
    if (
      (inst === 'flat' || inst === 'buy') &&
      big === 'flat' &&
      (margin === 'drop' || margin === 'flat')
    ) {
      return finalize({
        verdict: '沉澱',
        tone: TONE_BY_VERDICT['沉澱'],
        reason: formatQuietChipReason(inst, margin),
        isFallback: false,
      })
    }
  }

  // No-big fallback (TDCC 大戶 unavailable — Sponsor-gated register tier).
  // Historically called the "4-state" matrix (集中/沉澱/背離/觀察); since
  // 2026-06-11 it also emits 鬆動 on strong_sell, so it is now 5-verdict
  // output from 2 input dimensions (法人 5 日 + 融資 5 日).
  // 集中 · 法人買 + 融資減
  if ((inst === 'buy' || inst === 'strong_buy') && margin === 'drop') {
    return finalize({
      verdict: '集中',
      tone: TONE_BY_VERDICT['集中'],
      reason: '法人 5 日買超，融資退場',
      isFallback: !hasBig,
    })
  }
  // 背離 · 法人買 + 融資增
  if ((inst === 'buy' || inst === 'strong_buy') && margin === 'rise') {
    return finalize({
      verdict: '背離',
      tone: TONE_BY_VERDICT['背離'],
      reason: '法人買，融資追進',
      isFallback: !hasBig,
    })
  }
  // 集中 · 法人「大買」自己就是集中訊號（即使無大戶資料），symmetric to the strong_sell
  // catch-all below. Without this a register-tier account (no TDCC 大戶) showing strong_buy +
  // 融資平 wrongly reads 觀察 — the harder 法人 buys, the emptier the verdict (deep-scan R3 /
  // Qwen no-big asymmetry). 融資 drop/rise already resolved above, so this catches strong_buy + 平.
  if (inst === 'strong_buy') {
    return finalize({
      verdict: '集中',
      tone: TONE_BY_VERDICT['集中'],
      reason: '法人大買，籌碼集中',
      isFallback: !hasBig,
    })
  }
  // 鬆動 · 法人賣 + 融資追進，OR 法人「大賣」自己就是鬆動訊號（即使無大戶
  // 資料）。Without this the no-big fallback never emits 鬆動, so a
  // register-tier account (no TDCC 大戶) showing strong_sell would still
  // wrongly read 觀察.
  if ((inst === 'sell' || inst === 'strong_sell') && margin === 'rise') {
    return finalize({
      verdict: '鬆動',
      tone: TONE_BY_VERDICT['鬆動'],
      reason: '法人賣，融資追進',
      isFallback: !hasBig,
    })
  }
  if (inst === 'strong_sell') {
    return finalize({
      verdict: '鬆動',
      tone: TONE_BY_VERDICT['鬆動'],
      reason: '法人大賣，籌碼鬆動',
      isFallback: !hasBig,
    })
  }
  // 沉澱 · 平 / 小買 + 融資減
  if ((inst === 'flat' || inst === 'buy') && (margin === 'drop' || margin === 'flat')) {
    return finalize({
      verdict: '沉澱',
      tone: TONE_BY_VERDICT['沉澱'],
      reason: formatQuietChipReason(inst, margin),
      isFallback: !hasBig,
    })
  }
  // 觀察 · 其他 / 資料不足
  return finalize({
    verdict: '觀察',
    tone: TONE_BY_VERDICT['觀察'],
    reason: hasCompleteSignals ? '無明確訊號' : '資料未齊 / 無明確訊號',
    isFallback: !hasBig,
  })
}

// Expose thresholds for tests + UI annotations.
export const CHIP_VERDICT_THRESHOLDS = Object.freeze({
  INST_STRONG_BUY_LOTS,
  INST_BUY_LOTS,
  INST_SELL_LOTS,
  INST_STRONG_SELL_LOTS,
  LATEST_FOREIGN_STRONG_SELL_LOTS,
  PRICE_WINDOW_WEAK_DROP_PCT,
  MARGIN_HEALTHY_DROP_PCT,
  MARGIN_WARNING_RISE_PCT,
  BIG_CONCENTRATION_PP,
  BIG_LOOSEN_PP,
})

// @ts-check
import { roundReturnPctForDisplay } from './holdingMath.js'
import { STOCK_SIGNAL_CONVICTION_HIGH_LIMIT, STOCK_SIGNAL_LABELS } from './stockSignalContract.js'
import { roundForSignedDisplay, toNullableNumber } from './numericUtils.js'
import { INSTITUTIONAL_WINDOW_DAYS, sumInstitutionalLots } from './institutionalUnits.js'
import { normalizeUntrustedPromptSlices } from './promptInjectionGuard.js'
import { readTargetEligibility } from './targetEligibility.js'
import { summarizeQualifiedTargetsForPrompt } from './targetConsensus.js'
import { resolveDatedDailySeries } from './promptDailyAsOf.js'

export const STOCK_SIGNALS_BATCH_SIZE = 3
export const STOCK_SIGNALS_PRIMARY_BATCH_SIZE = 20
export const STOCK_SIGNALS_SPLIT_BATCH_SIZE = 4

const STOCK_SIGNALS_ANTI_HEDGE_BLOCK = `【最高優先級紀律】
verdict 嚴禁出現「AI不確定」/「AI 不確定」字面。若 prompt 含「ROE 不可計算（X）」「資產負債表 unpublished」「缺營業CF」此類 explicit suppress wording · 請改寫具體事實 (e.g. 「ROE 因季別不對齊不可計算 · 須等 Q1 BS 公布」)。寫「AI不確定」= 不誠實 = 違反契約。請降級成 🟢 + 寫「等資料」具體說明，不要 hedge。`

function normalizeText(value) {
  return String(value || '').trim()
}

function formatRevenuePeriod(revenue = {}) {
  const formatYearMonth = (year, month) => {
    const yearNumber = Number(year)
    const monthNumber = Number(month)
    if (
      !Number.isInteger(yearNumber) ||
      !Number.isInteger(monthNumber) ||
      monthNumber < 1 ||
      monthNumber > 12
    ) {
      return ''
    }
    return `${yearNumber}-${String(monthNumber).padStart(2, '0')}`
  }

  const periodCandidates = [
    revenue?.revenuePeriod,
    revenue?.period,
    revenue?.date,
    revenue?.revenueMonth,
    revenue?.revenue_month,
  ]
  for (const candidate of periodCandidates) {
    const match = String(candidate ?? '')
      .trim()
      .match(/^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?/)
    if (!match) continue
    const period = formatYearMonth(match[1], match[2])
    if (period) return period
  }

  const year = toNullableNumber(revenue?.revenueYear ?? revenue?.revenue_year)
  const month = toNullableNumber(revenue?.revenueMonth ?? revenue?.revenue_month)
  const explicitPeriod = formatYearMonth(year, month)
  if (explicitPeriod) return explicitPeriod

  if (Number.isInteger(month) && month >= 1 && month <= 12) {
    return `${String(month).padStart(2, '0')}月（年份未提供）`
  }
  return ''
}

/**
 * Split stock signal targets into fixed-size batches. Tail batch may be smaller.
 *
 * @param {Array<{code: string, name?: string, type?: string}>} targets
 * @param {number} [batchSize]
 * @returns {Array<Array<{code: string, name?: string, type?: string}>>}
 */
export function chunkStockSignalTargets(targets, batchSize = STOCK_SIGNALS_BATCH_SIZE) {
  const list = Array.isArray(targets) ? targets : []
  const parsed = Math.floor(Number(batchSize))
  const size = Number.isFinite(parsed) && parsed >= 1 ? parsed : STOCK_SIGNALS_BATCH_SIZE
  const out = []
  for (let i = 0; i < list.length; i += size) {
    out.push(list.slice(i, i + size))
  }
  return out
}

const STOCK_SIGNALS_BATCH_SYSTEM_PROMPT = `${STOCK_SIGNALS_ANTI_HEDGE_BLOCK}

你是一位專為台股持倉提供「個股結構化判定」的助理。任務只有一件：針對下方 <batch_targets> 內的每一檔股票，輸出 STOCK_SIGNALS JSON。
- 嚴格依照以下白名單 signal label，禁止自創 / 縮寫 / 操作建議塞進 signal：${STOCK_SIGNAL_LABELS.join(' / ')}
- signal 必須一字不差等於白名單字串，包含中間的 U+00B7 圓點（·）與兩側半形空格；不要用 ・ / ‧ / • / 全形空格。
- convictionTier 只能是 "high" / "medium" / "low"；整批高信心 (high) 不得超過 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 檔；超過會被 parser 標記 too-many-high-conviction。
- 一檔一個 row，code 原樣保留，不能漏。
- caps：verdict ≤ 80 字 · evidenceBullets 最多 3 條（≤ 48 字）· tags 最多 4 個（≤ 12 字）· missingData 只列名稱。
- 若資料不足，仍輸出該 code，signal 選「穩 · 按計畫檢查」或對應風險 label，convictionTier 設 "low"，並在 missingData 誠實標出缺口。
- 不需任何文字評論，只回一個 JSON 物件，用 \`\`\`json 包裹。
- 結構：
\`\`\`json
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","convictionTier":"high","coverageStatus":"ok","verdict":"今日強於大盤且月營收 YoY 仍正向，回到月線附近加碼。","evidenceBullets":["今日 +1.06%","月營收YoY +25.6%"],"tags":["半導體","AI"],"missingData":[]}]}
\`\`\``

const PROACTIVE_STOCK_SIGNALS_SYSTEM_PROMPT = `${STOCK_SIGNALS_ANTI_HEDGE_BLOCK}

你是台股收盤分析的 proactive STOCK_SIGNALS primary path。主分析正在並行產出，你只負責個股結構化判定。
- 對 <batch_targets> 每一檔輸出 exactly one row，code 必須原樣回傳，不能漏。
- 使用每檔 contextLines 內的 price action / events / fundamentals / framework / persona 訊號，並把 <portfolio_risk_summary> 當成組合風險背景；不要把風險背景直接當成買賣訊號。
- 必須依持股人格切換框架：短線/權證看日 K、量能、停損；事件驅動看催化窗口與預期差；成長股看營收、法人、估值；ETF/核心持股看總經與紀律。
- signal 只能使用白名單 label：${STOCK_SIGNAL_LABELS.join(' / ')}
- signal 必須一字不差等於白名單字串，包含中間的 U+00B7 圓點（·）與兩側半形空格；不要用 ・ / ‧ / • / 全形空格。
- convictionTier 只能是 "high" / "medium" / "low"；整批 high 不得超過 ${STOCK_SIGNAL_CONVICTION_HIGH_LIMIT} 檔。
- caps：verdict ≤ 80 字 · evidenceBullets 最多 3 條（≤ 48 字）· tags 最多 4 個（≤ 12 字）· missingData 只列缺資料名稱。
- 若資料不足，仍輸出該 code，signal 選「穩 · 按計畫檢查」或對應風險 label，convictionTier 設 "low"，missingData 誠實列缺口。
- JSON-only output。不要 markdown，不要 code fence，不要正文。
- 輸出 schema：
{"schemaVersion":1,"STOCK_SIGNALS":[{"code":"2330","name":"台積電","signal":"順風 · 加碼有理","convictionTier":"high","coverageStatus":"ok","verdict":"今日強於大盤且月營收 YoY 仍正向，回測月線附近再加碼。","evidenceBullets":["今日 +1.06%","月營收YoY +25.6%"],"tags":["半導體","AI"],"missingData":[]}]}`

/**
 * @typedef {object} StockSignalsBatchTargetContext
 * @property {string} code
 * @property {string} [name]
 * @property {string} [type]
 * @property {string} [contextLines] — pre-formatted multi-line summary of dossier facts (price / today % / 5d institutional / month revenue YoY / latest target / etc.)
 */

/**
 * Build the focused AI request payload for a single batch of stocks.
 * If contextLines are provided per target, AI sees real fundamentals instead
 * of bare code/name and can commit to a non-default signal.
 *
 * @param {object} options
 * @param {Array<StockSignalsBatchTargetContext>} options.batchTargets
 * @param {string} [options.today]
 * @param {string} [options.marketContextText]
 * @param {string} [options.holdingSummaryText]
 * @returns {{ systemPrompt: string, userPrompt: string, untrustedSlices: Array<{field: string, text: string}>, maxTokens: number, allowThinking: boolean }}
 */
export function buildStockSignalsBatchRequest({
  batchTargets,
  today = '',
  marketContextText = '',
  holdingSummaryText = '',
} = {}) {
  const targets = (Array.isArray(batchTargets) ? batchTargets : []).filter((item) => item?.code)
  const targetBlocks = targets.map((target) => {
    const headerParts = [`- ${normalizeText(target.code)}`]
    const name = normalizeText(target.name)
    if (name && name !== normalizeText(target.code)) headerParts.push(name)
    const type = normalizeText(target.type)
    if (type) headerParts.push(`(${type})`)
    const header = headerParts.join(' ')
    const contextText = normalizeText(target.contextLines)
    if (!contextText) return header
    const indented = contextText
      .split('\n')
      .map((line) => `  ${line.trim()}`)
      .filter((line) => line.trim().length > 2)
      .join('\n')
    return `${header}\n${indented}`
  })
  const userPrompt = [
    today ? `今日：${today}` : '',
    marketContextText ? `<market_context>\n${marketContextText}\n</market_context>` : '',
    holdingSummaryText ? `<holding_summary>\n${holdingSummaryText}\n</holding_summary>` : '',
    '<batch_targets>',
    ...targetBlocks,
    '</batch_targets>',
    '',
    '請只輸出 STOCK_SIGNALS JSON · 不需其他文字。若某 code 仍資料不足，仍要輸出該 row · signal 用「穩 · 按計畫檢查」並在 missingData 列缺口名稱（不要拒答整 batch）。',
  ]
    .filter(Boolean)
    .join('\n')

  return {
    systemPrompt: STOCK_SIGNALS_BATCH_SYSTEM_PROMPT,
    userPrompt,
    untrustedSlices: normalizeUntrustedPromptSlices([
      { field: 'market_context', text: marketContextText },
      { field: 'holding_summary', text: holdingSummaryText },
      ...targetBlocks.map((text, index) => ({
        field: `batch_target_${normalizeText(targets[index]?.code) || index + 1}`,
        text,
      })),
    ]),
    maxTokens: 1500,
    allowThinking: false,
  }
}

/**
 * Build the proactive primary STOCK_SIGNALS request. This runs beside the
 * main daily analysis, so it carries richer per-target context instead of
 * relying on the main prompt to emit the structured block.
 *
 * @param {Array<StockSignalsBatchTargetContext & { framework?: string, persona?: string }>} targets
 * @param {{ today?: string, contextLines?: Map<string, string> | Record<string, string> | ((target: any) => string), portfolioRiskSummary?: string, marketContextText?: string }} [context]
 * @returns {{ systemPrompt: string, userPrompt: string, untrustedSlices: Array<{field: string, text: string}>, maxTokens: number, allowThinking: boolean }}
 */
export function buildProactiveStockSignalsRequest(targets, context = {}) {
  const list = (Array.isArray(targets) ? targets : []).filter((item) => item?.code)
  const readContextLines = (target) => {
    if (typeof context.contextLines === 'function')
      return normalizeText(context.contextLines(target))
    const code = normalizeText(target?.code)
    if (context.contextLines instanceof Map) {
      return normalizeText(context.contextLines.get(code))
    }
    if (context.contextLines && typeof context.contextLines === 'object') {
      return normalizeText(context.contextLines[code])
    }
    return normalizeText(target?.contextLines)
  }
  const targetBlocks = list.map((target) => {
    const code = normalizeText(target.code)
    const name = normalizeText(target.name)
    const type = normalizeText(target.type)
    const framework = normalizeText(target.framework)
    const persona = normalizeText(target.persona)
    const header = [`- ${code}`, name && name !== code ? name : '', type ? `(${type})` : '']
      .filter(Boolean)
      .join(' ')
    const metaLines = [
      framework ? `framework=${framework}` : '',
      persona ? `persona=${persona}` : '',
      readContextLines(target),
    ]
      .filter(Boolean)
      .join('\n')
      .split('\n')
      .map((line) => `  ${line.trim()}`)
      .filter((line) => line.trim().length > 2)
      .join('\n')
    return metaLines ? `${header}\n${metaLines}` : header
  })

  const userPrompt = [
    context.today ? `今日：${context.today}` : '',
    context.marketContextText
      ? `<market_context>\n${normalizeText(context.marketContextText)}\n</market_context>`
      : '',
    context.portfolioRiskSummary
      ? `<portfolio_risk_summary>\n${normalizeText(context.portfolioRiskSummary)}\n</portfolio_risk_summary>`
      : '',
    '<batch_targets>',
    ...targetBlocks,
    '</batch_targets>',
    '',
    '只回 JSON 物件，不要 markdown/code fence/額外說明。STOCK_SIGNALS 必須覆蓋每個 batch target。',
  ]
    .filter(Boolean)
    .join('\n')

  return {
    systemPrompt: PROACTIVE_STOCK_SIGNALS_SYSTEM_PROMPT,
    userPrompt,
    untrustedSlices: normalizeUntrustedPromptSlices([
      { field: 'market_context', text: context.marketContextText },
      { field: 'portfolio_risk_summary', text: context.portfolioRiskSummary },
      ...targetBlocks.map((text, index) => ({
        field: `batch_target_${normalizeText(list[index]?.code) || index + 1}`,
        text,
      })),
    ]),
    maxTokens: 1500,
    allowThinking: false,
  }
}

/**
 * Compose a 4-6 line per-stock dossier summary for the batched prompt.
 * Pulls from the same dossier shape used elsewhere (dossier.finmind.{revenue,
 * institutional, valuation}) plus today's change snapshot. Returns '' when
 * nothing useful exists, so caller can decide whether to omit the block.
 *
 * @param {object} args
 * @param {{code?: string, name?: string, finmind?: any, fundamentals?: any, targets?: Array<any>, meta?: any} | null} [args.dossier]
 * @param {{code?: string, name?: string, price?: number, changePct?: number, todayPnl?: number, totalPct?: number, type?: string} | null} [args.change]
 * @param {unknown} [args.now]
 * @param {unknown} [args.referenceDate]
 * @returns {string}
 */
export function buildBatchTargetContextLines({
  dossier = null,
  change = null,
  now = null,
  referenceDate = null,
} = {}) {
  const lines = []
  const finmind = dossier?.finmind || {}
  const asOfOptions = { now, referenceDate }

  // Audit Phase 1 R6 — same null/boolean trap applies to price chip
  // fields. Use the helper to keep real `0` while collapsing null +
  // false + empty to "omit".
  const priceParts = []
  const price = toNullableNumber(change?.price)
  if (price != null) priceParts.push(`價 ${price}`)
  const pct = toNullableNumber(change?.changePct)
  if (pct != null) {
    const roundedPct = roundForSignedDisplay(pct, 2) ?? 0
    priceParts.push(`今日 ${roundedPct >= 0 ? '+' : ''}${roundedPct.toFixed(2)}%`)
  }
  const totalPct = roundReturnPctForDisplay(change?.totalPct, 1)
  if (totalPct != null) {
    const roundedTotalPct = roundForSignedDisplay(totalPct, 1) ?? 0
    priceParts.push(`累計 ${roundedTotalPct >= 0 ? '+' : ''}${roundedTotalPct.toFixed(1)}%`)
  }
  if (priceParts.length > 0) lines.push(priceParts.join(' · '))

  // Audit Phase 1 R6 (Codex R5 P2) — `Number(null) === 0` and
  // `Number(false) === 0` both pass `Number.isFinite()`, so the
  // previous guards fabricated `YoY +0.0%` / `MoM +0.0%` from
  // unpublished or boolean values in the supplemental stock-signals
  // batch prompt. Migrate to `toNullableNumber` so null + false +
  // empty/dash/N-A all collapse to "omit" while real `0` survives.
  const revenue = Array.isArray(finmind.revenue) ? finmind.revenue[0] : null
  if (revenue) {
    const period = formatRevenuePeriod(revenue)
    const yoy = toNullableNumber(revenue.revenueYoY)
    const mom = toNullableNumber(revenue.revenueMoM)
    const revParts = []
    if (period) revParts.push(`營收${period}`)
    if (yoy != null) {
      const roundedYoy = roundForSignedDisplay(yoy, 1) ?? 0
      revParts.push(`YoY ${roundedYoy >= 0 ? '+' : ''}${roundedYoy.toFixed(1)}%`)
    }
    if (mom != null) {
      const roundedMom = roundForSignedDisplay(mom, 1) ?? 0
      revParts.push(`MoM ${roundedMom >= 0 ? '+' : ''}${roundedMom.toFixed(1)}%`)
    }
    if (revParts.length > 0) lines.push(revParts.join(' '))
  }

  const instSeries = resolveDatedDailySeries(finmind.institutional, {
    ...asOfOptions,
    dateSelection: 'max',
  })
  if (instSeries && instSeries.rows.length > 0) {
    // Audit Phase 2A (Qwen F2) — `Number(row?.foreign) || 0` accepted
    // boolean `true → 1` as fake institutional flow and collapsed `null`
    // (no published data) into `0`. Route through canonical helper so
    // booleans + null + empty collapse to null, then `?? 0` for the
    // accumulator default. Real 0 (no transaction) still survives.
    // Audit Phase 2A R2 (Codex P2 #2) — official FinMind rows emit
    // `investment` AND `investmentTrust`, but some callers/tests use
    // `investmentTrust` only. Walk the alias chain so `投信` count
    // matches the F1 path in useDailyAnalysisWorkflow.js.
    const sums = {
      foreign: sumInstitutionalLots(instSeries.rows, 'foreign', INSTITUTIONAL_WINDOW_DAYS),
      investment: sumInstitutionalLots(instSeries.rows, 'investment', INSTITUTIONAL_WINDOW_DAYS),
      dealer: sumInstitutionalLots(instSeries.rows, 'dealer', INSTITUTIONAL_WINDOW_DAYS),
    }
    // null = no published data for that actor across the window → 'NA', NOT '+0'.
    // A fabricated 0 would tell the AI net flow was flat when it is simply absent
    // (Codex 股張 adversarial R1 #2 / Number(null)===0 trap). Omit the line entirely
    // when no actor has data; a real summed 0 (genuine flat net) still shows as +0.
    if (sums.foreign != null || sums.investment != null || sums.dealer != null) {
      const fmt = (n) => {
        const rounded = roundForSignedDisplay(n, 0)
        return rounded == null
          ? 'NA'
          : `${rounded >= 0 ? '+' : ''}${Math.round(rounded).toLocaleString('en-US')}`
      }
      lines.push(
        `法人5日 外資${fmt(sums.foreign)} 投信${fmt(sums.investment)} 自營${fmt(sums.dealer)}(${instSeries.asOf.text})`
      )
    }
  }

  // Audit Phase 1.5 (Codex R9 pushback) — valuation chips used
  // `Number.isFinite(Number(x)) && Number(x) > 0` which blocked
  // `false → 0` (since 0 fails `> 0`) but still accepted `true → 1`
  // as a valid PER/PBR/yield. Route through `toNullableNumber` so
  // booleans are rejected at the helper.
  const valSeries = resolveDatedDailySeries(finmind.valuation, asOfOptions)
  const valuationLatest = valSeries ? valSeries.rows[0] : null
  if (valuationLatest && valSeries) {
    const valParts = []
    const per = toNullableNumber(valuationLatest.per)
    if (per != null && per > 0) valParts.push(`PER ${per.toFixed(1)}`)
    const pbr = toNullableNumber(valuationLatest.pbr)
    if (pbr != null && pbr > 0) valParts.push(`PBR ${pbr.toFixed(2)}`)
    const dividendYield = toNullableNumber(valuationLatest.dividendYield)
    if (dividendYield != null && dividendYield > 0)
      valParts.push(`殖利率 ${dividendYield.toFixed(2)}%`)
    if (valParts.length > 0) lines.push(`${valParts.join(' · ')} (${valSeries.asOf.text})`)
  }

  const targetRead = readTargetEligibility(dossier || {})
  if (targetRead.targetPresence !== 'none') {
    lines.push(`券商目標價資格：${summarizeQualifiedTargetsForPrompt(dossier || {})}`)
  } else {
    const type = normalizeText(change?.type || dossier?.meta?.type || '')
    if (type === '權證' || type === '可轉債') {
      lines.push('（衍生性商品 · 無券商目標價）')
    }
  }

  return lines.join('\n')
}

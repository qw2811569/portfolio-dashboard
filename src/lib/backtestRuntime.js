import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { INIT_HOLDINGS, STOCK_META } from '../seedData.js'
import { buildDailyAnalysisRequest } from './dailyAnalysisRuntime.js'
import { findHistoricalAnalogs } from './brainRuntime.js'
import { toNullableNumber } from './numericUtils.js'
import {
  createFinMindMethodRegistry,
  fetchCustomFinMindRawDataset,
  fetchFinMindRawDataset,
} from './dataAdapters/finmindAdapter.js'
import { INSTITUTIONAL_WINDOW_DAYS, sumInstitutionalLots } from './institutionalUnits.js'

/**
 * @typedef {{
 *   days?: number,
 *   months?: number,
 *   startDate?: string,
 *   endDate?: string,
 * }} FinMindRawRequest
 *
 * @typedef {{
 *   code: string,
 *   date?: string,
 *   buy_sell_balance?: number | string,
 *   Foreign_Investor_buy_sell?: number | string,
 *   Investment_Trust_buy_sell?: number | string,
 *   Investment_Trust?: number | string,
 *   Dealer_self_buy_sell?: number | string,
 *   Dealer_Hedging_buy_sell?: number | string,
 *   Dealer?: number | string,
 * }} BacktestRawInstitutionalRow
 *
 * @typedef {{
 *   code: string,
 *   date?: string,
 *   MarginPurchaseBuy?: number | string,
 *   MarginPurchaseTodayBalance?: number | string,
 *   ShortSaleBuy?: number | string,
 *   ShortSaleTodayBalance?: number | string,
 * }} BacktestRawMarginRow
 *
 * @typedef {{
 *   date?: string,
 *   PER?: number | string,
 *   per?: number | string,
 *   PBR?: number | string,
 *   pbr?: number | string,
 *   dividend_yield?: number | string,
 *   dividendYield?: number | string,
 * }} BacktestRawValuationRow
 *
 * @typedef {{
 *   date?: string,
 *   revenue_year?: number | string,
 *   revenue_month?: number | string,
 *   revenue?: number | string,
 *   revenue_year_growth_rate?: number | string,
 *   revenueYoY?: number | string,
 *   revenue_month_growth_rate?: number | string,
 *   revenueMoM?: number | string,
 * }} BacktestRawRevenueRow
 *
 * @typedef {{ date: string, foreign: number | null, investmentTrust: number | null, dealer: number | null }} BacktestInstitutionalRow
 * @typedef {{ date: string, marginPurchase: number, shortSale: number, marginBalance: number | null, shortBalance: number | null }} BacktestMarginRow
 * @typedef {{ date: string, per: number, pbr: number, dividendYield: number }} BacktestValuationRow
 * @typedef {{ date?: string | null, revenueMonth: string, revenue: number, revenueYoY: number, revenueMoM: number }} BacktestRevenueRow
 * @typedef {{
 *   per?: number | null,
 *   pbr?: number | null,
 *   institutional5d: {
 *     foreign: number | null,
 *     investmentTrust: number | null,
 *     dealer: number | null,
 *   },
 *   revenueYoY?: number | null,
 *   revenueMoM?: number | null,
 *   marginDelta?: number | null,
 * }} BacktestSignals
 *
 * @typedef {{
 *   code: string,
 *   name: string,
 *   meta: Record<string, unknown>,
 *   valuation: Array<BacktestValuationRow>,
 *   institutional: Array<BacktestInstitutionalRow>,
 *   margin: Array<BacktestMarginRow>,
 *   revenue: Array<BacktestRevenueRow>,
 *   signals: BacktestSignals,
 *   horizon: { label: string, horizonDays: number },
 *   analysisDate: string,
 * }} BacktestDossier
 *
 * @typedef {{
 *   maxTokens: number,
 *   allowThinking: boolean,
 *   systemPrompt: string,
 *   userPrompt: string,
 * }} BacktestPromptPacket
 *
 * @typedef {{
 *   name: string,
 *   thesis: string,
 *   verdict: string,
 *   differenceType?: string,
 *   note?: string,
 * }} BacktestHistoricalAnalog
 *
 * @typedef {{
 *   verdict: string,
 *   confidence: number,
 *   action: string,
 *   score: number,
 *   reasons: Array<string>,
 *   analogs: Array<BacktestHistoricalAnalog>,
 *   promptPacket: BacktestPromptPacket,
 *   matchedRules: Array<string | number | null>,
 * }} BacktestAnalysis
 *
 * @typedef {{
 *   startPrice: number | null,
 *   endPrice: number | null,
 *   pctChange: number | null,
 *   actualDirection: 'up' | 'down' | 'flat' | 'unknown',
 *   correct: boolean,
 * }} BacktestEvaluation
 *
 * @typedef {{
 *   code: string,
 *   date: string,
 *   horizon: { label: string, horizonDays: number },
 *   dossier: BacktestDossier,
 *   analysis: BacktestAnalysis,
 *   evaluation: BacktestEvaluation & { actualDate: string },
 *   predicted: 'up' | 'down' | 'flat',
 *   correct: boolean,
 * }} BacktestRoundResult
 *
 * @typedef {{
 *   code: string,
 *   date: string,
 *   error: string,
 *   correct: boolean,
 *   matchedRules: Array<string>,
 * }} BacktestErrorResult
 *
 * @typedef {BacktestRoundResult | BacktestErrorResult} BacktestBatchItem
 *
 * @typedef {{
 *   valuation: (code: string, request?: FinMindRawRequest) => Promise<Array<BacktestRawValuationRow>>,
 *   institutional: (code: string, request?: FinMindRawRequest) => Promise<Array<BacktestRawInstitutionalRow>>,
 *   margin: (code: string, request?: FinMindRawRequest) => Promise<Array<BacktestRawMarginRow>>,
 *   revenue: (code: string, request?: FinMindRawRequest) => Promise<Array<BacktestRawRevenueRow>>,
 * }} FinMindRawMethodRegistry
 */

/** @type {FinMindRawMethodRegistry} */
const finmindRawMethods = /** @type {FinMindRawMethodRegistry} */ (
  createFinMindMethodRegistry(fetchFinMindRawDataset)
)

export const BACKTEST_DATES = [
  '2024-02-15',
  '2024-03-15',
  '2024-04-15',
  '2024-05-15',
  '2024-06-15',
  '2024-07-15',
  '2024-08-05',
  '2024-09-15',
  '2024-10-15',
  '2024-11-15',
  '2024-12-15',
  '2025-01-15',
  '2025-03-01',
  '2025-04-15',
  '2025-06-01',
  '2025-07-15',
  '2025-09-15',
  '2025-11-01',
  '2025-12-15',
  '2026-02-15',
]

const DEFAULT_EMPTY_BRAIN = {
  version: 4,
  rules: [],
  candidateRules: [],
  checklists: { preEntry: [], preAdd: [], preExit: [] },
  lessons: [],
  commonMistakes: [],
  stats: {},
  lastUpdate: null,
  coachLessons: [],
  evolution: '',
}

function addDays(dateText, days) {
  const d = new Date(dateText)
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * @param {ReadonlyArray<number | string>} values
 */
function sum(values) {
  let total = 0
  values.forEach((value) => {
    total += toNullableNumber(value) ?? 0
  })
  return total
}

// Phase 4C F11 R3 — Codex R2 adversarial probe confirmed that a backup-restore
// boolean in a raw FinMind-style row (`buy_sell_balance: true`) was eagerly
// coerced through `Number(true || ... || 0) === 1`, then reached the scoring
// layer as a legitimate numeric "1" share/point of signal — minting fake
// reasons like 外資偏多 / 融資增 / PER<12. `pickRowNumber` uses
// `toNullableNumber` chain-first so booleans collapse to null before fallback.
// Exported for adversarial regression tests; not consumed externally.
export function pickRowNumber(...candidates) {
  for (const candidate of candidates) {
    const value = toNullableNumber(candidate)
    if (value != null) return value
  }
  return 0
}

function pickNullableRowNumber(...candidates) {
  for (const candidate of candidates) {
    const value = toNullableNumber(candidate)
    if (value != null) return value
  }
  return null
}

/**
 * @param {ReadonlyArray<BacktestRawInstitutionalRow>} rows
 * @returns {Array<BacktestInstitutionalRow>}
 */
function normalizeInstitutionalRows(rows = []) {
  return rows
    .map((row) => ({
      date: row.date,
      foreign: pickNullableRowNumber(row.buy_sell_balance, row.Foreign_Investor_buy_sell),
      investmentTrust: pickNullableRowNumber(row.Investment_Trust_buy_sell, row.Investment_Trust),
      dealer: pickNullableRowNumber(
        row.Dealer_self_buy_sell,
        row.Dealer_Hedging_buy_sell,
        row.Dealer
      ),
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

/**
 * @param {ReadonlyArray<BacktestRawMarginRow>} rows
 * @returns {Array<BacktestMarginRow>}
 */
// Exported for ROOT-A regression tests (like pickRowNumber): proves a missing
// balance normalizes to null, not 0, at the point the marginDelta guard reads it.
export function normalizeMarginRows(rows = []) {
  return rows
    .map((row) => ({
      date: row.date,
      marginPurchase: pickRowNumber(row.MarginPurchaseBuy, row.MarginPurchaseTodayBalance),
      shortSale: pickRowNumber(row.ShortSaleBuy, row.ShortSaleTodayBalance),
      // ROOT-A (Codex #592 R3): balances must be NULLABLE here. pickRowNumber floors
      // a missing balance to 0, which defeats the downstream both-non-null marginDelta
      // guard (toNullableNumber(0)===0 passes) → fabricated 融資 collapse. Keep null.
      marginBalance: toNullableNumber(row.MarginPurchaseTodayBalance),
      shortBalance: toNullableNumber(row.ShortSaleTodayBalance),
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

/**
 * @param {ReadonlyArray<BacktestRawValuationRow>} rows
 * @returns {Array<BacktestValuationRow>}
 */
function normalizeValuationRows(rows = []) {
  return rows
    .map((row) => ({
      date: row.date,
      per: pickRowNumber(row.PER, row.per),
      pbr: pickRowNumber(row.PBR, row.pbr),
      dividendYield: pickRowNumber(row.dividend_yield, row.dividendYield),
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

/**
 * @param {ReadonlyArray<BacktestRawRevenueRow>} rows
 * @returns {Array<BacktestRevenueRow>}
 */
function normalizeRevenueRows(rows = []) {
  return rows
    .map((row) => ({
      date: row.date,
      revenueMonth: `${row.revenue_year || ''}/${String(row.revenue_month || '').padStart(2, '0')}`,
      revenue: pickRowNumber(row.revenue),
      revenueYoY: pickRowNumber(row.revenue_year_growth_rate, row.revenueYoY),
      revenueMoM: pickRowNumber(row.revenue_month_growth_rate, row.revenueMoM),
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

/**
 * @param {{ period?: string, strategy?: string, position?: string }} meta
 * @returns {{ label: string, horizonDays: number }}
 */
function chooseHoldingPeriod(meta = {}) {
  const period = String(meta?.period || '')
  const strategy = String(meta?.strategy || '')
  if (period.includes('短') || strategy.includes('權證') || strategy.includes('事件驅動')) {
    return { label: 'short', horizonDays: 7 }
  }
  if (period.includes('中長') || period.includes('長') || meta?.position === '核心') {
    return { label: 'long', horizonDays: 90 }
  }
  return { label: 'mid', horizonDays: 30 }
}

function loadStrategyBrainSnapshot() {
  const path = join(process.cwd(), 'data', 'strategy-brain.json')
  if (!existsSync(path)) return DEFAULT_EMPTY_BRAIN
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return DEFAULT_EMPTY_BRAIN
  }
}

/**
 * @param {string} code
 * @param {string} date
 * @param {{ finmindRawMethods?: FinMindRawMethodRegistry }} [deps]
 * @returns {Promise<BacktestDossier>}
 */
export async function buildBacktestDossier(code, date, deps = {}) {
  const rawMethods = deps.finmindRawMethods || finmindRawMethods
  const stockMeta = STOCK_META?.[code] || STOCK_META?.[String(code)] || {}
  const endDate = date
  const [valuationRaw, institutionalRaw, marginRaw, revenueRaw] = await Promise.all([
    rawMethods.valuation(code, { days: 90, endDate }),
    rawMethods.institutional(code, { days: 20, endDate }),
    rawMethods.margin(code, { days: 20, endDate }),
    rawMethods.revenue(code, { months: 12, endDate }),
  ])

  const valuation = normalizeValuationRows(valuationRaw)
  const institutional = normalizeInstitutionalRows(institutionalRaw)
  const margin = normalizeMarginRows(marginRaw)
  const revenue = normalizeRevenueRows(revenueRaw)
  const latestRevenue = revenue[0] || null
  const latestValuation = valuation[0] || null
  const latestMargin = margin[0] || null

  return {
    code: String(code),
    name: stockMeta?.underlying || stockMeta?.name || String(code),
    meta: stockMeta,
    valuation,
    institutional,
    margin,
    revenue,
    signals: {
      revenueYoY: latestRevenue?.revenueYoY ?? null,
      revenueMoM: latestRevenue?.revenueMoM ?? null,
      per: latestValuation?.per ?? null,
      pbr: latestValuation?.pbr ?? null,
      // 股 → 張 via the canonical helper (deep-scan R1 / Qwen #554 F1): the raw FinMind
      // institutional net is in 股; the thesis text below shows these as 5日 flow, so they
      // must be 張 to match the rest of the app. null = incomplete 5d window or missing data.
      institutional5d: {
        foreign: sumInstitutionalLots(institutional, 'foreign', INSTITUTIONAL_WINDOW_DAYS),
        investmentTrust: sumInstitutionalLots(
          institutional,
          'investment',
          INSTITUTIONAL_WINDOW_DAYS
        ),
        dealer: sumInstitutionalLots(institutional, 'dealer', INSTITUTIONAL_WINDOW_DAYS),
      },
      // ROOT-A: `(toNullableNumber(x) ?? 0)` re-collapsed a missing balance to 0 and
      // fabricated a −margin delta. Only compute when BOTH balances are real, else null.
      marginDelta: (() => {
        if (margin.length < 2) return null
        const latestBal = toNullableNumber(latestMargin?.marginBalance)
        const prevBal = toNullableNumber(margin[1]?.marginBalance)
        return latestBal != null && prevBal != null ? latestBal - prevBal : null
      })(),
    },
    horizon: chooseHoldingPeriod(stockMeta),
    analysisDate: date,
  }
}

/**
 * @param {BacktestDossier} dossier
 * @param {string} date
 * @param {{ mode?: string } | null} framework
 * @returns {BacktestAnalysis}
 */
export function runBacktestAnalysis(dossier, date, framework = null) {
  const brain = loadStrategyBrainSnapshot()
  /** @type {Array<BacktestHistoricalAnalog>} */
  const analogs = /** @type {Array<BacktestHistoricalAnalog>} */ (
    findHistoricalAnalogs(
      { code: dossier.code, name: dossier.name, sector: dossier.meta?.industry },
      {
        title: `${dossier.meta?.strategy || ''} ${dossier.meta?.industry || ''}`,
        thesis: `營收YoY ${dossier.signals.revenueYoY ?? 'NA'} / 外資5日 ${dossier.signals.institutional5d.foreign ?? 'NA'}`,
        outcomePattern:
          (toNullableNumber(dossier.signals.revenueYoY) ?? 0) > 15 ||
          (toNullableNumber(dossier.signals.institutional5d.foreign) ?? 0) > 0
            ? 'positive'
            : 'negative',
      }
    )
  )

  // ── 五維度打分（每項 -2 ~ +2）──
  let score = 0
  const reasons = []
  const dims = { revenue: 0, institutional: 0, margin: 0, valuation: 0, momentum: 0 }

  // 1. 營收動能（權重最高）
  const revYoY = toNullableNumber(dossier.signals.revenueYoY) ?? 0
  if (revYoY >= 20) {
    dims.revenue = 2
    reasons.push('月營收 YoY 強勁 (' + revYoY + '%)')
  } else if (revYoY >= 5) {
    dims.revenue = 1
    reasons.push('月營收溫和成長')
  } else if (revYoY <= -10) {
    dims.revenue = -2
    reasons.push('月營收大幅衰退')
  } else if (revYoY < 0) {
    dims.revenue = -1
    reasons.push('月營收小幅衰退')
  }

  // 2. 法人籌碼（外資+投信同向更強）
  const foreignFlow = toNullableNumber(dossier.signals.institutional5d.foreign) ?? 0
  const trustFlow = toNullableNumber(dossier.signals.institutional5d.investmentTrust) ?? 0
  if (foreignFlow > 0 && trustFlow > 0) {
    dims.institutional = 2
    reasons.push('外資+投信同步買超')
  } else if (foreignFlow > 0) {
    dims.institutional = 1
    reasons.push('外資偏多')
  } else if (foreignFlow < 0 && trustFlow < 0) {
    dims.institutional = -2
    reasons.push('外資+投信同步賣超')
  } else if (foreignFlow < 0) {
    dims.institutional = -1
    reasons.push('外資偏空')
  }

  // 3. 融資券（逆向指標）
  const marginDelta = toNullableNumber(dossier.signals.marginDelta) ?? 0
  if (marginDelta > 0 && revYoY < 0) {
    dims.margin = -1
    reasons.push('融資增但基本面弱')
  } else if (marginDelta < 0 && revYoY > 0) {
    dims.margin = 1
    reasons.push('融資減+基本面強（籌碼沉澱）')
  }

  // 4. 估值
  const per = toNullableNumber(dossier.signals.per) ?? 0
  if (per > 30) {
    dims.valuation = -1
    reasons.push('PER > 30 偏高')
  } else if (per > 0 && per < 12) {
    dims.valuation = 1
    reasons.push('PER < 12 偏低')
  }

  // 5. 歷史類比+策略腦動量
  if ((analogs || []).some((item) => item.verdict === 'supported')) {
    dims.momentum = 1
    reasons.push('歷史類比偏正向')
  }
  const strategyTokens = [
    String(dossier.meta?.strategy || ''),
    String(dossier.meta?.industry || ''),
    '月營收',
    '法人',
    '停損',
  ].filter(Boolean)

  if ((brain.rules || []).length > 0) {
    const matchedRules = (brain.rules || []).filter((rule) => {
      const text = String(rule?.text || '')
      return strategyTokens.some((token) => token && text.includes(String(token)))
    }).length
    if (matchedRules > 0) {
      dims.momentum += 1
      reasons.push('策略腦規則對應 ' + matchedRules + ' 條')
    }
  }

  // ── 框架加權（不同策略看不同指標）──
  const mode = framework?.mode || 'balanced'
  const weights = {
    'event-driven': { revenue: 1, institutional: 2, margin: 1, valuation: 1, momentum: 2 },
    cyclical: { revenue: 2, institutional: 2, margin: 1, valuation: 1, momentum: 1 },
    compounder: { revenue: 2, institutional: 1, margin: 1, valuation: 2, momentum: 1 },
    income: { revenue: 1, institutional: 1, margin: 1, valuation: 2, momentum: 1 },
    balanced: { revenue: 1, institutional: 1, margin: 1, valuation: 1, momentum: 1 },
  }
  const w = weights[mode] || weights.balanced
  score =
    dims.revenue * w.revenue +
    dims.institutional * w.institutional +
    dims.margin * w.margin +
    dims.valuation * w.valuation +
    dims.momentum * w.momentum

  // ── 嚴格門檻：至少 3/5 維度同向 ──
  const positives = Object.values(dims).filter((v) => v > 0).length
  const negatives = Object.values(dims).filter((v) => v < 0).length
  const verdict =
    score >= 3 && positives >= 3 ? '看多' : score <= -3 && negatives >= 3 ? '看空' : '觀望'
  const action = verdict === '看多' ? '買進/續抱' : verdict === '看空' ? '減碼/避開' : '等待確認'
  const confidence = Math.max(0.35, Math.min(0.9, 0.55 + score * 0.08))

  const promptPacket = buildDailyAnalysisRequest({
    today: date,
    marketContext: `回測模式，不呼叫 AI；僅根據歷史資料與規則比對打分。`,
    notesContext: 'backtest',
    brainContext: `active rules: ${(brain.rules || []).length}`,
    holdingSummary: `${dossier.name}(${dossier.code}) strategy=${dossier.meta?.strategy || '未分類'} industry=${dossier.meta?.industry || '未分類'}`,
    coverageContext: reasons.join('；'),
    eventSummary: `歷史類比 ${analogs.length} 筆`,
    taiwanMarketSignals: `營收YoY=${dossier.signals.revenueYoY ?? 'NA'}；外資5日=${dossier.signals.institutional5d.foreign ?? 'NA'}；投信5日=${dossier.signals.institutional5d.investmentTrust ?? 'NA'}；融資變化=${dossier.signals.marginDelta ?? 'NA'}；PER=${dossier.signals.per > 0 ? dossier.signals.per : 'NA'}`,
    historicalAnalogs:
      analogs
        .map(
          (item, index) =>
            `${index + 1}. ${String(item?.name || '')}｜${String(item?.thesis || '')}`
        )
        .join('\n') || '無',
  })

  return {
    verdict,
    confidence: Math.round(confidence * 100) / 100,
    action,
    score,
    reasons,
    analogs,
    promptPacket,
    matchedRules: (brain.rules || []).map((rule) => rule.id || rule.text).slice(0, 5),
  }
}

/**
 * @typedef {{ code: string, startDate: string, endDate: string }} BacktestPriceRequest
 *
 * @param {string} code
 * @param {string} analysisDate
 * @param {string} actualDate
 * @param {{ fetchCustomFinMindRawDataset?: typeof fetchCustomFinMindRawDataset }} [deps]
 * @returns {Promise<BacktestEvaluation>}
 */
export async function evaluateResult(code, analysisDate, actualDate, deps = {}) {
  /** @type {BacktestPriceRequest} */
  const request = { code, startDate: analysisDate, endDate: actualDate }
  const rows = await (deps.fetchCustomFinMindRawDataset || fetchCustomFinMindRawDataset)(
    'TaiwanStockPrice',
    request
  )
  const sorted = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date)))
  if (sorted.length < 2) {
    return {
      startPrice: null,
      endPrice: null,
      pctChange: null,
      actualDirection: 'unknown',
      correct: false,
    }
  }
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const startPrice = Number(sorted[0]?.close || sorted[0]?.close_price || 0)
  // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (ROOT-A pending migration)
  const endPrice = Number(
    sorted[sorted.length - 1]?.close || sorted[sorted.length - 1]?.close_price || 0
  )
  const pctChange =
    startPrice > 0 ? Math.round((endPrice / startPrice - 1) * 100 * 100) / 100 : null
  const actualDirection =
    pctChange == null ? 'unknown' : pctChange > 3 ? 'up' : pctChange < -3 ? 'down' : 'flat'
  return { startPrice, endPrice, pctChange, actualDirection, correct: false }
}

/**
 * @param {BacktestAnalysis} analysis
 * @param {BacktestEvaluation} evaluation
 * @returns {{ predicted: 'up' | 'down' | 'flat', correct: boolean }}
 */
export function comparePrediction(analysis, evaluation) {
  const predicted =
    analysis.verdict === '看多' ? 'up' : analysis.verdict === '看空' ? 'down' : 'flat'
  const correct = predicted === evaluation.actualDirection
  return { predicted, correct }
}

/**
 * @param {Array<{ correct: boolean, matchedRules?: Array<string | number | null> }>} results
 * @returns {{ updatedAt: string, adjustments: Array<{ ruleKey: string, delta: number }> }}
 */
export function feedbackToKnowledge(results = []) {
  const ruleAdjustments = new Map()
  ;(Array.isArray(results) ? results : []).forEach((result) => {
    const delta = result.correct ? 0.02 : -0.03
    ;(result.matchedRules || []).forEach((ruleKey) => {
      ruleAdjustments.set(
        ruleKey,
        Math.round(((ruleAdjustments.get(ruleKey) || 0) + delta) * 100) / 100
      )
    })
  })
  return {
    updatedAt: new Date().toISOString(),
    adjustments: Array.from(ruleAdjustments.entries()).map(([ruleKey, delta]) => ({
      ruleKey,
      delta,
    })),
  }
}

/**
 * @param {{ code: string, date: string }} args
 * @param {{ finmindRawMethods?: FinMindRawMethodRegistry, fetchCustomFinMindRawDataset?: typeof fetchCustomFinMindRawDataset }} [deps]
 * @returns {Promise<BacktestRoundResult>}
 */
export async function runBacktestRound({ code, date }, deps = {}) {
  const dossier = await buildBacktestDossier(code, date, deps)
  const analysis = runBacktestAnalysis(dossier, date)
  const actualDate = addDays(date, dossier.horizon.horizonDays)
  const evaluation = await evaluateResult(code, date, actualDate, deps)
  const { predicted, correct } = comparePrediction(analysis, evaluation)
  return {
    code,
    date,
    horizon: dossier.horizon,
    dossier,
    analysis,
    evaluation: { ...evaluation, actualDate },
    predicted,
    correct,
  }
}

/**
 * @param {{ date?: string, code?: string, rounds?: number }} options
 * @param {{ finmindRawMethods?: FinMindRawMethodRegistry, fetchCustomFinMindRawDataset?: typeof fetchCustomFinMindRawDataset }} [deps]
 * @returns {Promise<{
 *   config: { date: string | null, code: string, rounds: number },
 *   total: number,
 *   completed: number,
 *   correctCount: number,
 *   accuracy: number,
 *   feedback: ReturnType<typeof feedbackToKnowledge>,
 *   results: Array<BacktestBatchItem>,
 * }>}
 */
export async function runBacktestBatch({ date, code = 'all', rounds = 10 } = {}, deps = {}) {
  const dates = date ? [date] : BACKTEST_DATES.slice(0, rounds)
  const codes =
    code === 'all'
      ? INIT_HOLDINGS.map((item) => String(item.code)).slice(0, Math.max(1, Math.min(rounds, 10)))
      : [String(code)]

  /** @type {Array<BacktestBatchItem>} */
  const results = []
  for (const roundDate of dates.slice(0, rounds)) {
    for (const currentCode of codes) {
      try {
        results.push(await runBacktestRound({ code: currentCode, date: roundDate }, deps))
      } catch (error) {
        if (error?.code === 'RESEARCH_FINMIND_BLOCKED') throw error
        // safe-error-render: lib internal · fallbackError.message stored on BacktestBatchItem.error, not UI direct
        const fallbackError = error instanceof Error ? error : new Error(String(error))
        results.push({
          code: currentCode,
          date: roundDate,
          error: fallbackError.message,
          correct: false,
          matchedRules: [],
        })
      }
    }
  }

  return summarizeBacktestBatch(results, { date, code, rounds })
}

/**
 * Pure summary of a backtest batch's results. Exported for unit coverage of the accuracy denominator.
 * @param {BacktestBatchItem[]} results
 * @param {{ date?: string | null, code?: string, rounds?: number }} [config]
 */
export function summarizeBacktestBatch(
  results = [],
  { date = null, code = 'all', rounds = 10 } = {}
) {
  const isCompleted = (item) => !('error' in (item || {}))
  const completed = results.filter(isCompleted)
  // SWEEP-9 (#2): rounds whose actual direction is 'unknown' (no FinMind ground truth for that
  // code/date) carry correct:false but were never a real miss — counting them in the denominator
  // silently deflates the headline accuracy. Base accuracy on truly-evaluable rounds and surface
  // evaluable/unknown counts so an operator sees why total != evaluable.
  const evaluable = completed.filter((item) => item.evaluation?.actualDirection !== 'unknown')
  const correctCount = evaluable.filter((item) => item.correct).length
  return {
    config: { date: date || null, code, rounds },
    total: results.length,
    completed: completed.length,
    evaluable: evaluable.length,
    unknownCount: completed.length - evaluable.length,
    correctCount,
    accuracy:
      evaluable.length > 0 ? Math.round((correctCount / evaluable.length) * 10000) / 100 : 0,
    // SWEEP-9 (#2): feed only EVALUABLE rounds into the knowledge deltas. An 'unknown'-direction
    // round has no ground truth, so pushing its correct:false through feedbackToKnowledge would
    // apply a negative rule delta for a miss the market never confirmed — the same honesty gap as
    // the accuracy denominator.
    feedback: feedbackToKnowledge(
      evaluable.map((item) => ({ ...item, matchedRules: item.analysis?.matchedRules || [] }))
    ),
    results,
  }
}

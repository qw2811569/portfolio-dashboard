/**
 * Rules-first stock auto-classifier.
 *
 * Classifies holdings into { industry, strategy, period, position, leader }
 * using static knowledge data + FinMind financial signals. No LLM calls.
 *
 * Data sources (priority order):
 *   1. companyProfiles.json → industry, sector
 *   2. themeClassification.json → theme-based industry inference
 *   3. themes.json → supply chain position lookup
 *   4. FinMind financials → strategy/leader inference from PER, revenue, market cap
 *   5. STOCK_META (seedData) → existing manual classifications (highest confidence)
 *
 * Each field returns { value, confidence, source }.
 * confidence: 'high' (KB match), 'medium' (rule inference), 'low' (fallback/guess)
 */

import companyProfiles from '../data/companyProfiles.json'
import themeClassification from '../data/themeClassification.json'
import themes from '../data/themes.json'
import {
  hasMismatchedStatementRevenuePeriod,
  sanitizeFinancialStatementRow,
} from './finmindPeriodUtils.js'
import { toNullableNumber } from './numericUtils.js'

// ── Industry classification ─────────────────────────────────────

/** @param {string} code @param {Record<string, any>} [opts] */
function classifyIndustry(code, { stockMeta, holding } = {}) {
  // Priority 1: existing STOCK_META
  if (stockMeta?.industry) {
    return { value: stockMeta.industry, confidence: 'high', source: 'stock-meta' }
  }

  // Priority 2: companyProfiles
  const profile = companyProfiles[code]
  if (profile?.industry) {
    return { value: profile.industry, confidence: 'high', source: 'company-profile' }
  }
  if (profile?.sector) {
    return { value: profile.sector, confidence: 'medium', source: 'company-profile-sector' }
  }

  // Priority 3: themeClassification — pick the primary theme
  const tc = themeClassification[code]
  if (tc?.themes?.length > 0) {
    const primary = tc.themes[0]
    return {
      value: primary.theme.replace(/_/g, '/'),
      confidence: 'medium',
      source: 'theme-classification',
    }
  }

  // Priority 4: themes.json reverse lookup
  for (const [themeName, themeData] of Object.entries(themes)) {
    const stocks = themeData.stocks || {}
    for (const tier of ['upstream', 'midstream', 'downstream']) {
      if (Array.isArray(stocks[tier]) && stocks[tier].includes(code)) {
        return {
          value: themeName.replace(/_/g, '/'),
          confidence: 'medium',
          source: 'theme-reverse',
        }
      }
    }
  }

  // Priority 5: Name-keyword heuristic for unknown stocks
  const name = String(holding?.name || '').trim()
  if (name) {
    if (/半導體|晶圓|IC|封測/.test(name))
      return { value: '半導體', confidence: 'low', source: 'name-keyword' }
    if (/光[通電]|光纖/.test(name))
      return { value: '光通訊', confidence: 'low', source: 'name-keyword' }
    if (/伺服器|雲端|資料中心/.test(name))
      return { value: 'AI/伺服器', confidence: 'low', source: 'name-keyword' }
    if (/鋼鐵|鋼/.test(name)) return { value: '鋼鐵', confidence: 'low', source: 'name-keyword' }
    if (/營建|建設/.test(name)) return { value: '營建', confidence: 'low', source: 'name-keyword' }
    if (/航運|船/.test(name)) return { value: '航運', confidence: 'low', source: 'name-keyword' }
    if (/金融|銀行|證券|壽險/.test(name))
      return { value: '金融', confidence: 'low', source: 'name-keyword' }
    if (/食品|飲料/.test(name)) return { value: '食品', confidence: 'low', source: 'name-keyword' }
    if (/紡織|製鞋/.test(name)) return { value: '紡織', confidence: 'low', source: 'name-keyword' }
    if (/電子|科技/.test(name)) return { value: '電子', confidence: 'low', source: 'name-keyword' }
  }

  return { value: null, confidence: 'low', source: 'unresolved' }
}

// ── Strategy classification ─────────────────────────────────────

const CYCLICAL_INDUSTRIES = new Set([
  '營建',
  '重電',
  '重電設備',
  '被動元件',
  'IC/記憶體',
  '鋼鐵',
  '航運',
  '塑化',
  '紡織',
  '造紙',
  '水泥',
  '面板',
])

const GROWTH_KEYWORDS = new Set([
  'AI',
  '伺服器',
  '半導體',
  '光通訊',
  'HBM',
  'CoWoS',
  'CPO',
  '雲端',
  '資料中心',
  '碳化矽',
  '矽光子',
  '電動車',
])

/** @param {string} code @param {Record<string, any>} [opts] */
function classifyStrategy(code, { stockMeta, finmind, holding, industryValue } = {}) {
  if (stockMeta?.strategy) {
    return { value: stockMeta.strategy, confidence: 'high', source: 'stock-meta' }
  }

  const holdingType = String(holding?.type || '').trim()
  if (holdingType === '權證') return { value: '權證', confidence: 'high', source: 'holding-type' }
  if (holdingType === 'ETF')
    return { value: 'ETF/指數', confidence: 'high', source: 'holding-type' }
  if (holdingType === '指數')
    return { value: 'ETF/指數', confidence: 'high', source: 'holding-type' }
  if (holdingType === '債券') return { value: '債券', confidence: 'high', source: 'holding-type' }

  // Check if industry is cyclical
  if (industryValue && CYCLICAL_INDUSTRIES.has(industryValue)) {
    return { value: '景氣循環', confidence: 'medium', source: 'industry-rule' }
  }

  // Check if related to growth themes
  const tc = themeClassification[code]
  if (tc?.themes?.length > 0) {
    const hasGrowthTheme = tc.themes.some(
      (t) => GROWTH_KEYWORDS.has(t.theme) || [...GROWTH_KEYWORDS].some((kw) => t.theme.includes(kw))
    )
    if (hasGrowthTheme) {
      return { value: '成長股', confidence: 'medium', source: 'theme-growth-rule' }
    }
  }

  // Check industry name for growth keywords
  if (industryValue) {
    const isGrowthIndustry = [...GROWTH_KEYWORDS].some((kw) => industryValue.includes(kw))
    if (isGrowthIndustry) {
      return { value: '成長股', confidence: 'medium', source: 'industry-growth-rule' }
    }
  }

  // FinMind signal: high revenue YoY → growth
  if (finmind?.revenue?.length > 0) {
    const latest = finmind.revenue[0]
    if (latest.revenueYoY > 15) {
      return { value: '成長股', confidence: 'medium', source: 'finmind-revenue-yoy' }
    }
  }

  // Name-keyword and code-prefix heuristic for unknown stocks
  const name = String(holding?.name || '').trim()
  const codeStr = String(code || '')
    .trim()
    .toUpperCase()
  if (/^00/.test(codeStr)) {
    return { value: 'ETF/指數', confidence: 'low', source: 'name-keyword' }
  }
  if (/^\d{6}$/.test(codeStr) || (name && /權證|[購售認][0-9]/.test(name))) {
    return { value: '權證', confidence: 'low', source: 'name-keyword' }
  }
  if (/^\d{5}L$/.test(codeStr) || (name && /ETF|指數|反[1一]|正[2二]|槓桿/.test(name))) {
    return { value: 'ETF/指數', confidence: 'low', source: 'name-keyword' }
  }

  return { value: '待分類', confidence: 'low', source: 'unresolved' }
}

// ── Period classification ────────────────────────────────────────

const STRATEGY_PERIOD_MAP = {
  權證: '短',
  事件驅動: '短中',
  景氣循環: '中',
  成長股: '中長',
  'ETF/指數': '中長',
  債券: '中長',
  價值股: '長',
}

/** @param {string} code @param {Record<string, any>} [opts] */
function classifyPeriod(code, { stockMeta, strategyValue } = {}) {
  if (stockMeta?.period) {
    return { value: stockMeta.period, confidence: 'high', source: 'stock-meta' }
  }

  const derived = STRATEGY_PERIOD_MAP[strategyValue]
  if (derived) {
    return { value: derived, confidence: 'medium', source: 'strategy-derived' }
  }

  return { value: '中', confidence: 'low', source: 'default' }
}

// ── Position classification (portfolio-relative, dynamic) ────────

/** @param {string} code @param {Record<string, any>} [opts] */
function classifyPosition(code, { stockMeta, holdingRank, totalHoldings } = {}) {
  if (stockMeta?.position) {
    return { value: stockMeta.position, confidence: 'high', source: 'stock-meta' }
  }

  if (holdingRank == null || totalHoldings == null || totalHoldings === 0) {
    return { value: '戰術', confidence: 'low', source: 'default' }
  }

  // Top 20% by value → 核心, next 30% → 衛星, rest → 戰術
  const pct = holdingRank / totalHoldings
  if (pct <= 0.2) return { value: '核心', confidence: 'medium', source: 'portfolio-weight' }
  if (pct <= 0.5) return { value: '衛星', confidence: 'medium', source: 'portfolio-weight' }
  return { value: '戰術', confidence: 'medium', source: 'portfolio-weight' }
}

// ── Leader classification ────────────────────────────────────────
// Four dimensions per user decision:
//   1. marketShare — market share >30% or >1.5x #2
//   2. profit — ROE >15% or operating margin > industry median x2
//   3. revenue — 3+ periods above industry growth, with scale fallback
//   4. moat — at least two moat types: scale, brand, network, switching cost, tech

const LEADER_DIMENSION_KEYS = ['marketShare', 'profit', 'revenue', 'moat']
const LEADER_KEYWORDS =
  /龍頭|領導|最大|第一|領先|獨占|寡占|壟斷|市佔.*(第一|領先|前列)|全球.*(最大|領導|領先)/
const MARKET_SHARE_KEYWORDS = /市佔|市占|龍頭|領導|最大|第一|領先|寡占|壟斷/

// SWEEP-45 (surgical): stop crediting a SUPPLIER with a moat it does not own. Removed ONLY the clear
// false-positive signals the audit flagged — from `scale`: 供應鏈|核心供應 (being IN a supply chain
// is not a scale advantage); from `brand`: 客戶|大廠 + the CUSTOMERS' brand names
// 微軟/Microsoft/Google/Amazon/NVIDIA/Apple (naming who you SELL TO is not your own brand moat — e.g.
// 1503 士電 scored a 規模+品牌 moat purely off "台電為最大客戶…核心供應商" boilerplate). Everything
// else is unchanged so genuine 規模/品牌/技術 descriptions still classify.
const MOAT_TYPE_PATTERNS = {
  scale: /規模|量產|產能|市佔|市占|最大|全球|龍頭/,
  brand: /品牌|認證|信任/,
  network: /網絡|網路效應|平台|生態|標準|渠道/,
  switchingCost: /轉換成本|綁定|黏著|長約|認證週期|design-?in|導入/,
  tech: /技術|專利|製程|IP|先進|門檻|壁壘|不可替代|液冷|碳化矽|ASIC|關鍵供應/,
}

const MOAT_TYPE_LABELS = {
  scale: '規模',
  brand: '品牌',
  network: '網絡',
  switchingCost: '轉換成本',
  tech: '技術',
}

function firstFiniteNumber(values = []) {
  for (const value of values) {
    const parsed = toNullableNumber(value)
    if (parsed != null) return parsed
  }
  return null
}

function normalizePercentValue(value) {
  const parsed = toNullableNumber(value)
  if (parsed == null) return null
  return Math.abs(parsed) <= 1 ? parsed * 100 : parsed
}

function formatPercent(value, digits = 1) {
  const parsed = toNullableNumber(value)
  if (parsed == null) return 'NA'
  return `${Number(parsed.toFixed(digits))}%`
}

function makeLeaderDimension({
  strong = false,
  evidence = '資料不足',
  source = 'missing',
  ...rest
}) {
  return { strong: Boolean(strong), evidence, source, ...rest }
}

function collectTextEvidence(code, { stockMeta, holding } = {}) {
  const profile = companyProfiles[code]
  const tc = themeClassification[code]
  return [
    stockMeta?.description,
    stockMeta?.note,
    stockMeta?.leaderEvidence,
    profile?.description,
    holding?.name,
    ...(Array.isArray(stockMeta?.themes) ? stockMeta.themes : []),
    ...(Array.isArray(tc?.themes) ? tc.themes.map((theme) => theme?.theme) : []),
  ]
    .filter(Boolean)
    .join(' ')
}

function scoreMarketShareDimension(code, { stockMeta, finmind, holding, dossier } = {}) {
  const profile = companyProfiles[code]
  const marketShare = normalizePercentValue(
    firstFiniteNumber([
      dossier?.marketShare,
      dossier?.leaderMetrics?.marketShare,
      dossier?.fundamentals?.marketShare,
      stockMeta?.marketShare,
      stockMeta?.marketSharePct,
      stockMeta?.leaderMetrics?.marketShare,
      profile?.marketShare,
      finmind?.marketShare?.[0]?.marketShare,
    ])
  )
  const secondShare = normalizePercentValue(
    firstFiniteNumber([
      dossier?.secondMarketShare,
      dossier?.leaderMetrics?.secondMarketShare,
      dossier?.fundamentals?.secondMarketShare,
      stockMeta?.secondMarketShare,
      stockMeta?.leaderMetrics?.secondMarketShare,
      profile?.secondMarketShare,
      finmind?.marketShare?.[0]?.secondMarketShare,
    ])
  )
  const ratio = marketShare != null && secondShare > 0 ? marketShare / secondShare : null

  if (marketShare != null && (marketShare > 30 || ratio > 1.5)) {
    return makeLeaderDimension({
      strong: true,
      evidence:
        ratio != null
          ? `市佔 ${formatPercent(marketShare)} / 第二名 ${formatPercent(secondShare)}`
          : `市佔 ${formatPercent(marketShare)}`,
      source: ratio > 1.5 ? 'market-share-ratio' : 'market-share-pct',
      value: marketShare,
      secondValue: secondShare,
      ratio,
    })
  }

  const textEvidence = collectTextEvidence(code, { stockMeta, holding })
  // SWEEP-45: a keyword-only 龍頭/領先 verdict is fragile and was being fed to the AI as ground
  // truth. The regex is negation-BLIND ("並非市場龍頭" hits 龍頭) and `最大` matches "最大客戶"
  // (biggest CUSTOMER, not market leadership — e.g. 1503 士電's "台電為最大客戶"). Only trust the
  // prose hint when it is NOT negated and NOT actually customer prose; otherwise fall through to the
  // honest "未達龍頭標準/缺資料" branch instead of stamping a made-up leadership claim.
  const hasLeaderKeyword =
    MARKET_SHARE_KEYWORDS.test(textEvidence) || LEADER_KEYWORDS.test(textEvidence)
  const looksLikeCustomerContext = /最大.{0,3}客戶|主要客戶|大客戶|最大.{0,3}買家/.test(
    textEvidence
  )
  // Negations are keyword-ANCHORED (無/未達 + a leadership term) so a POSITIVE phrase like "無可取代
  // 的領先地位" (irreplaceable leadership) is NOT mis-negated by a bare `無`. Covers the Qwen-R1 gaps:
  // 無龍頭地位 / 未達龍頭水準 / 算不上龍頭.
  const looksNegated =
    /並非|不是|稱不上|談不上|尚未|落後|不到|無.{0,2}(龍頭|領先|第一|市佔)|未達.{0,2}(龍頭|領先|第一|市佔)|算不上.{0,3}(龍頭|領先|第一|市佔)|沒有.{0,6}(龍頭|領先|最大|第一)|非.{0,3}(龍頭|領先|第一)|未.{0,3}(龍頭|領先|居首)/.test(
      textEvidence
    )
  if (hasLeaderKeyword && !looksLikeCustomerContext && !looksNegated) {
    return makeLeaderDimension({
      strong: true,
      evidence: '公司描述含市佔/領先地位線索',
      source: 'profile-market-share-hint',
      value: marketShare,
      secondValue: secondShare,
      ratio,
    })
  }

  return makeLeaderDimension({
    evidence:
      marketShare != null
        ? `市佔 ${formatPercent(marketShare)}，未達 30%`
        : '缺市佔率或第二名比較資料',
    value: marketShare,
    secondValue: secondShare,
    ratio,
  })
}

function computeRoe({ fundamentals, latestFinancials, latestBalance }) {
  const explicit = normalizePercentValue(
    firstFiniteNumber([fundamentals?.roe, latestBalance?.roe, latestFinancials?.roe])
  )
  if (explicit != null) return explicit

  const netIncome = firstFiniteNumber([
    latestFinancials?.NetIncome,
    latestFinancials?.IncomeAfterTaxes,
    latestFinancials?.EquityAttributableToOwnersOfParent,
  ])
  const equity = firstFiniteNumber([
    latestBalance?.Equity,
    latestBalance?.EquityAttributableToOwnersOfParent,
    latestBalance?.TotalEquity,
    latestBalance?.shareholderEquity,
  ])
  if (netIncome == null || equity == null || equity <= 0) return null
  return (netIncome / equity) * 100
}

function computeOperatingMargin({ fundamentals, latestFinancials }) {
  const explicit = normalizePercentValue(
    firstFiniteNumber([
      fundamentals?.operatingMargin,
      fundamentals?.opm,
      latestFinancials?.operatingMargin,
      latestFinancials?.opm,
    ])
  )
  if (explicit != null) return explicit

  const safeFinancials = latestFinancials ? sanitizeFinancialStatementRow(latestFinancials) : null
  if (hasMismatchedStatementRevenuePeriod(safeFinancials)) return null
  const operatingIncome = firstFiniteNumber([
    safeFinancials?.OperatingIncome,
    safeFinancials?.OperatingProfit,
  ])
  const revenue = toNullableNumber(safeFinancials?.Revenue)
  if (operatingIncome == null || revenue == null || revenue <= 0) return null
  return (operatingIncome / revenue) * 100
}

function scoreProfitDimension({ finmind, dossier } = {}) {
  const fundamentals = dossier?.fundamentals || {}
  const latestFinancials = Array.isArray(finmind?.financials) ? finmind.financials[0] : null
  const latestBalance = Array.isArray(finmind?.balanceSheet) ? finmind.balanceSheet[0] : null
  const roe = computeRoe({ fundamentals, latestFinancials, latestBalance })
  const operatingMargin = computeOperatingMargin({ fundamentals, latestFinancials })
  const industryMedianOpm = normalizePercentValue(
    firstFiniteNumber([
      dossier?.industryMedianOpm,
      dossier?.fundamentals?.industryMedianOpm,
      dossier?.leaderMetrics?.industryMedianOpm,
      latestFinancials?.industryMedianOpm,
    ])
  )

  if (roe != null && roe > 15) {
    return makeLeaderDimension({
      strong: true,
      evidence: `ROE ${formatPercent(roe)} > 15%`,
      source: 'roe',
      roe,
      operatingMargin,
      industryMedianOpm,
    })
  }

  if (
    operatingMargin != null &&
    industryMedianOpm != null &&
    operatingMargin > industryMedianOpm * 2
  ) {
    return makeLeaderDimension({
      strong: true,
      evidence: `OPM ${formatPercent(operatingMargin)} > 業界中位數 2x`,
      source: 'opm-vs-industry',
      roe,
      operatingMargin,
      industryMedianOpm,
    })
  }

  if (operatingMargin != null && industryMedianOpm == null && operatingMargin >= 20) {
    return makeLeaderDimension({
      strong: true,
      evidence: `OPM ${formatPercent(operatingMargin)}，缺業界中位數但本業獲利率偏高`,
      source: 'opm-absolute-fallback',
      roe,
      operatingMargin,
      industryMedianOpm,
    })
  }

  return makeLeaderDimension({
    evidence:
      roe != null || operatingMargin != null
        ? `ROE ${roe == null ? 'NA' : formatPercent(roe)} / OPM ${
            operatingMargin == null ? 'NA' : formatPercent(operatingMargin)
          }，未達龍頭門檻`
        : '缺 ROE / OPM 可比資料',
    roe,
    operatingMargin,
    industryMedianOpm,
  })
}

function getRevenueYoY(row = {}) {
  return toNullableNumber(row?.revenueYoY ?? row?.yoyChange ?? row?.yearGrowthRate)
}

function getIndustryRevenueYoY(row = {}) {
  return toNullableNumber(
    row?.industryRevenueYoY ?? row?.industryAvgRevenueYoY ?? row?.industryYoY ?? row?.peerRevenueYoY
  )
}

// FinMind TaiwanStockMonthRevenue `revenue` is in NT$ (元) — verified against the raw fixture for
// 8227 巨有科技 (revenue=272523000 ≈ 2.7 億/月, a small cap; as 千元 that would be 2725 億/月, impossible).
// The scale-leader thresholds must therefore be in 元: 100 億 = 1e10, 10 億 = 1e9. The old
// 10_000_000 / 1_000_000 constants were 1000x too low (1000 萬 / 100 萬), so almost every listed
// company cleared them and was mislabelled a revenue-scale 龍頭.
const REVENUE_SCALE_LEADER_NTD = 10_000_000_000 // 100 億元
const REVENUE_GROWTH_SCALE_NTD = 1_000_000_000 // 10 億元

function scoreRevenueDimension({ finmind, dossier } = {}) {
  const revenueRows = Array.isArray(finmind?.revenue) ? finmind.revenue : []
  const explicitYears = firstFiniteNumber([
    dossier?.revenueYearsAboveIndustryAvg,
    dossier?.leaderMetrics?.revenueYearsAboveIndustryAvg,
    dossier?.fundamentals?.revenueYearsAboveIndustryAvg,
  ])
  if (explicitYears >= 3) {
    return makeLeaderDimension({
      strong: true,
      evidence: `連續 ${explicitYears} 年 YoY > 業界均`,
      source: 'revenue-years-vs-industry',
      periodsAboveIndustry: explicitYears,
    })
  }

  const comparableRows = revenueRows
    .map((row) => ({
      yoy: getRevenueYoY(row),
      industryYoY: getIndustryRevenueYoY(row),
    }))
    .filter((row) => row.yoy != null && row.industryYoY != null)
  const periodsAboveIndustry = comparableRows.filter((row) => row.yoy > row.industryYoY).length
  if (comparableRows.length >= 3 && periodsAboveIndustry >= 3) {
    return makeLeaderDimension({
      strong: true,
      evidence: `連續 ${periodsAboveIndustry} 期 YoY > 業界均`,
      source: 'revenue-yoy-vs-industry',
      periodsAboveIndustry,
    })
  }

  const latestRevenue = toNullableNumber(revenueRows[0]?.revenue)
  if (latestRevenue != null && latestRevenue > REVENUE_SCALE_LEADER_NTD) {
    return makeLeaderDimension({
      strong: true,
      evidence: '最新營收規模 > 100 億元',
      source: 'revenue-scale',
      latestRevenue,
      periodsAboveIndustry,
    })
  }

  const positiveYoYRows = revenueRows.slice(0, 3).filter((row) => {
    const yoy = getRevenueYoY(row)
    return yoy != null && yoy > 0
  })
  if (
    positiveYoYRows.length >= 3 &&
    latestRevenue != null &&
    latestRevenue > REVENUE_GROWTH_SCALE_NTD
  ) {
    return makeLeaderDimension({
      strong: true,
      evidence: '近 3 期營收 YoY 為正且營收規模 > 10 億元',
      source: 'revenue-growth-scale-fallback',
      latestRevenue,
      periodsAboveIndustry,
    })
  }

  return makeLeaderDimension({
    evidence:
      revenueRows.length > 0
        ? '缺 3 年產業均值比較，營收動能未達龍頭門檻'
        : '缺營收 YoY / 產業均值資料',
    latestRevenue,
    periodsAboveIndustry,
  })
}

function collectExplicitMoatTypes({ stockMeta, dossier } = {}) {
  const values = [
    stockMeta?.moatTypes,
    stockMeta?.leaderMetrics?.moatTypes,
    dossier?.moatTypes,
    dossier?.leaderMetrics?.moatTypes,
  ].filter(Boolean)
  return values.flatMap((value) =>
    Array.isArray(value) ? value : String(value).split(/[、,，\s]+/)
  )
}

function normalizeMoatType(type = '') {
  const text = String(type || '').trim()
  if (!text) return null
  if (/規模|scale/i.test(text)) return 'scale'
  if (/品牌|brand/i.test(text)) return 'brand'
  if (/網絡|網路|network/i.test(text)) return 'network'
  if (/轉換|switch/i.test(text)) return 'switchingCost'
  if (/技術|專利|製程|tech|technology/i.test(text)) return 'tech'
  return null
}

function scoreMoatDimension(code, { stockMeta, holding, dossier } = {}) {
  const textEvidence = collectTextEvidence(code, { stockMeta, holding })
  const types = new Set()
  for (const rawType of collectExplicitMoatTypes({ stockMeta, dossier })) {
    const normalized = normalizeMoatType(rawType)
    if (normalized) types.add(normalized)
  }
  for (const [type, pattern] of Object.entries(MOAT_TYPE_PATTERNS)) {
    if (pattern.test(textEvidence)) types.add(type)
  }

  const labels = [...types].map((type) => MOAT_TYPE_LABELS[type] || type)
  if (labels.length >= 2) {
    return makeLeaderDimension({
      strong: true,
      evidence: `${labels.join('、')} ${labels.length} 項護城河`,
      source: 'moat-types',
      types: labels,
    })
  }

  return makeLeaderDimension({
    evidence: labels.length > 0 ? `${labels.join('、')}，護城河類型不足 2 項` : '缺護城河類型資料',
    types: labels,
  })
}

/** @param {string} code @param {Record<string, any>} [opts] */
function scoreLeaderDimensions(code, { stockMeta, finmind, holding, dossier } = {}) {
  const safeFinmind = finmind || dossier?.finmind || {}
  const dimensions = {
    marketShare: scoreMarketShareDimension(code, {
      stockMeta,
      finmind: safeFinmind,
      holding,
      dossier,
    }),
    profit: scoreProfitDimension({ finmind: safeFinmind, dossier }),
    revenue: scoreRevenueDimension({ finmind: safeFinmind, dossier }),
    moat: scoreMoatDimension(code, { stockMeta, holding, dossier }),
  }
  const strongCount = LEADER_DIMENSION_KEYS.filter((key) => dimensions[key]?.strong).length
  const reasons = LEADER_DIMENSION_KEYS.filter((key) => dimensions[key]?.strong).map(
    (key) => `${key}:${dimensions[key].source}`
  )

  return {
    ...dimensions,
    strongCount,
    strength: strongCount === 4 ? 'full' : strongCount >= 2 ? 'partial' : 'weak',
    score: strongCount,
    reasons,
  }
}

function derivedLeaderLabel(dimensions) {
  if (dimensions?.strongCount >= 4) return '龍頭'
  if (dimensions?.strongCount >= 2) return '二線'
  return '小型'
}

/** @param {string} code @param {Record<string, any>} [opts] */
function classifyLeader(code, { stockMeta, finmind, holding, leaderDimensions } = {}) {
  const holdingType = String(holding?.type || '').trim()
  if (stockMeta?.leader) {
    return { value: stockMeta.leader, confidence: 'high', source: 'stock-meta' }
  }

  if (['權證', 'ETF', '指數', '債券'].includes(holdingType)) {
    return { value: 'N/A', confidence: 'high', source: 'non-company-type' }
  }

  const dimensions =
    leaderDimensions || scoreLeaderDimensions(code, { stockMeta, finmind, holding })
  const reasons = Array.isArray(dimensions?.reasons) ? dimensions.reasons : []
  const source = reasons.length > 0 ? `leader-score(${reasons.join(',')})` : 'default'
  const value = derivedLeaderLabel(dimensions)

  if (value === '龍頭') return { value, confidence: 'medium', source }
  if (value === '二線') return { value, confidence: 'medium', source }
  return { value, confidence: 'low', source }
}

// ── Main classifier ──────────────────────────────────────────────

/** @param {string} code @param {Record<string, any>} [opts] */
export function classifyStock(
  code,
  { stockMeta, finmind, holding, holdingRank, totalHoldings } = {}
) {
  const industry = classifyIndustry(code, { stockMeta, holding })
  const strategy = classifyStrategy(code, {
    stockMeta,
    finmind,
    holding,
    industryValue: industry.value,
  })
  const period = classifyPeriod(code, { stockMeta, strategyValue: strategy.value })
  const position = classifyPosition(code, { stockMeta, holdingRank, totalHoldings })
  const leaderDimensions = scoreLeaderDimensions(code, {
    stockMeta,
    finmind,
    holding,
    dossier: { stockMeta, finmind, holding },
  })
  const leader = classifyLeader(code, { stockMeta, finmind, holding, leaderDimensions })
  const leaderSource = stockMeta?.leader ? 'seed' : 'derived'

  return { industry, strategy, period, position, leader, leaderDimensions, leaderSource }
}

/**
 * Merge auto-classified fields into a flat STOCK_META-compatible object.
 * Only overrides fields that are missing in the existing stockMeta.
 */
export function mergeClassification(existingMeta, classification) {
  const merged = { ...(existingMeta || {}) }
  for (const [field, result] of Object.entries(classification)) {
    if (!merged[field] && result.value && result.value !== '待分類') {
      merged[field] = result.value
      merged[`${field}Source`] = result.source
      merged[`${field}Confidence`] = result.confidence
    }
  }
  if (!merged.leaderDimensions && classification?.leaderDimensions) {
    merged.leaderDimensions = classification.leaderDimensions
  }
  if (!merged.leaderSource && classification?.leaderSource) {
    merged.leaderSource = classification.leaderSource
  }
  return merged
}

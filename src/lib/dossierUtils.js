// @ts-check
import { roundReturnPctForDisplay } from './holdingMath.js'
import { readTargetEligibility } from './targetEligibility.js'
import { pickActiveThesisForStock } from './portfolioListsMerge.js'
import { summarizeQualifiedTargetsForPrompt } from './targetConsensus.js'

import { DEFAULT_FUNDAMENTAL_DRAFT } from '../constants.js'
import {
  parseFormattedNumber,
  roundDecimal,
  roundForSignedDisplay,
  toNullableNumber,
} from './numericUtils.js'
import { formatFinancialMagnitude } from './financialMagnitude.js'
import { computeFreshnessGrade } from './dateUtils.js'
import { isSkippedTargetPriceInstrumentType } from './instrumentTypes.js'
import { getEventStockCodes } from './eventUtils.js'
import { HoldingDossierSchema } from './contracts/index.mjs'
import {
  shouldDebugFinMindPromptCoverage,
  summarizeFinMindPromptDatasets,
} from './finmindPromptRuntime.js'
import { getSupplyChain, getThemesForStock } from './dataAdapters/index.js'
import {
  buildCompactKnowledgeContext,
  buildKnowledgeContext,
  getTopKnowledgeRules,
} from './knowledgeBase.js'
import { buildKnowledgeDataAvailability } from './knowledgeAvailability.js'
import { buildValuationSlice } from './holdingDetailDossier.js'
import {
  formatUnitCostForText,
  hasMissingHoldingCost,
  INVALID_QTY_PROMPT_NOTE,
  isInvalidQtyLike,
  isMissingPriceLike,
  isZeroCostHolding,
  MISSING_COST_PROMPT_NOTE,
  MISSING_PRICE_PROMPT_NOTE,
} from './holdingDisplayMetrics.js'
import { todayStorageDate } from './datetime.js'
import { INSTITUTIONAL_WINDOW_DAYS, sumInstitutionalLots } from './institutionalUnits.js'
import { filterDatedDailyRows, resolveDatedDailySeries } from './promptDailyAsOf.js'

function compactPromptText(value, limit = 48) {
  const text = String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`
}

function formatSignedNumber(value, digits = 0, fallback = '無資料') {
  if (value == null || value === '') return fallback
  const rounded = roundForSignedDisplay(value, digits)
  if (rounded == null) return fallback
  return `${rounded >= 0 ? '+' : ''}${rounded.toFixed(digits)}`
}

function formatHoldingCostForPrompt(position) {
  return hasMissingHoldingCost(position) ? '資料缺失' : formatUnitCostForText(position?.cost)
}

function formatHoldingPnlForPrompt(position, separator = ' ') {
  if (hasMissingHoldingCost(position)) {
    return '資料缺失 (缺少成本資料·損益與報酬率無法計算)'
  }
  return `${roundDecimal(position?.pnl, 0) ?? '無資料'}${separator}(${formatPct(
    roundReturnPctForDisplay(position?.pct, 2),
    2,
    isZeroCostHolding(position) ? '成本基準為零·報酬率無法計算' : '無損益比例資料'
  )})`
}

function formatPct(value, digits = 2, fallback = '無比例資料') {
  const formatted = formatSignedNumber(value, digits, null)
  return formatted == null ? fallback : `${formatted}%`
}

// SWEEP-2 (#10): the input is ALWAYS already on the 0-100 percent scale (dividend yield from
// twseValuationAdapter「殖利率(%)」is the only caller — e.g. 2.15 means 2.15%). The old
// `<=1 ? *100` auto-detect fabricated a real sub-1% yield (e.g. 0.85%) into a ~100x value (85%)
// in the AI prompt / dossier. Format the value as-is, no rescaling. Exported for unit coverage.
export function formatUnsignedPct(value, digits = 1, fallback = '') {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return `${number.toFixed(digits)}%`
}

function formatPercentile(value) {
  const number = toNullableNumber(value)
  return number == null ? '' : `${Math.round(number)} 分位`
}

function resolvePromptValuationSlice(finmind, options = {}) {
  if (options?.valuationSlice && typeof options.valuationSlice === 'object') {
    return options.valuationSlice
  }
  const dossier =
    options?.dossier && typeof options.dossier === 'object'
      ? options.dossier
      : { finmind: finmind || {} }
  return buildValuationSlice(
    options?.position || dossier?.position || {},
    dossier,
    options?.code || dossier?.code || '',
    // #146: pass the caller's clock when it has one so this surface gets the same TTM recency
    // bound; without it the slice keeps the pre-#146 behaviour rather than inventing a clock here.
    { now: options?.now instanceof Date ? options.now : null }
  )
}

function buildCompactValuationParts(finmind, options = {}) {
  const datedValuation = filterDatedDailyRows(finmind?.valuation)
  if (!datedValuation.length) return []
  const latest = datedValuation[0]
  const valuation = resolvePromptValuationSlice({ ...finmind, valuation: datedValuation }, options)
  const parts = []
  const per = Number(valuation?.pe ?? latest?.per)
  // per > 0 (not just !== 0): FinMind emits PER=0 for loss-making stocks and a corrupt/computed
  // negative PER is equally meaningless — neither should reach the AI prompt as a real multiple.
  if (Number.isFinite(per) && per > 0) {
    const percentile = formatPercentile(valuation?.perPercentile?.percentile)
    parts.push(
      percentile ? `PER ${per.toFixed(1)}(5y ${percentile})` : `PER ${per.toFixed(1)}(缺5y)`
    )
  }
  const pbr = Number(valuation?.pbr ?? latest?.pbr)
  if (Number.isFinite(pbr) && pbr !== 0) {
    const percentile = formatPercentile(valuation?.pbrBand?.percentile)
    parts.push(percentile ? `PBR ${pbr.toFixed(2)}(5y ${percentile})` : `PBR ${pbr.toFixed(2)}`)
  }
  const dividendYield = Number(valuation?.dividendYield ?? latest?.dividendYield)
  if (Number.isFinite(dividendYield) && dividendYield !== 0) {
    const percentile = formatPercentile(valuation?.dividendYieldPercentile?.percentile)
    const yieldText = formatUnsignedPct(dividendYield, 2)
    parts.push(percentile ? `殖利率 ${yieldText}(5y ${percentile})` : `殖利率 ${yieldText}`)
  }
  return parts
}

const loggedKnowledgeRuleSkips = new Set()

function summarizeEventsForPrompt(events = [], limit = 2) {
  const rows = (Array.isArray(events) ? events : [])
    .map((event) => {
      const date = compactPromptText(event?.date, 12)
      const title = compactPromptText(event?.title, 20)
      if (!title) return null
      return [date, title].filter(Boolean).join(' ')
    })
    .filter(Boolean)
    .slice(0, Math.max(1, limit))

  return rows.length > 0 ? rows.join(' | ') : '無'
}

function summarizeMatchedRulesForPrompt(brainContext = {}, limit = 2) {
  const rows = (Array.isArray(brainContext?.matchedRules) ? brainContext.matchedRules : [])
    .map((rule) => compactPromptText(rule?.text, 28))
    .filter(Boolean)
    .slice(0, Math.max(1, limit))

  return rows.length > 0 ? rows.join(' | ') : '無'
}

/**
 * @param {{
 *   fundamentals?: any,
 *   targets?: any,
 *   events?: any,
 *   research?: any,
 * }} [freshness]
 */
function summarizeFreshnessForPrompt(freshness = {}) {
  if (!freshness || typeof freshness !== 'object') return ''
  const entries = [
    ['營收', freshness.fundamentals],
    ['目標價', freshness.targets],
    ['事件', freshness.events],
    ['研究', freshness.research],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}:${value}`)
  return entries.join(' | ')
}

function summarizeThesisForPrompt(thesis) {
  if (!thesis) return '無'
  const statement = compactPromptText(thesis.statement || thesis.reason, 54)
  const direction = thesis.direction ? `方向:${thesis.direction}` : ''
  const conviction = thesis.conviction ? `信心:${thesis.conviction}` : ''
  const target = thesis.targetPrice ? `目標:${thesis.targetPrice}` : ''
  const stopLoss = thesis.stopLoss ? `停損:${thesis.stopLoss}` : ''
  return [statement, direction, conviction, target, stopLoss].filter(Boolean).join(' | ') || '無'
}

export function buildThesisByCode(theses = []) {
  const byCode = new Map()
  for (const thesis of Array.isArray(theses) ? theses : []) {
    const code = String(thesis?.stockId || '').trim()
    if (!code) continue
    if (!byCode.has(code)) byCode.set(code, [])
    byCode.get(code).push(thesis)
  }
  const picked = new Map()
  for (const [code, rows] of byCode.entries()) {
    const winner = pickActiveThesisForStock(rows, code)
    if (winner) picked.set(code, winner)
  }
  return picked
}

export function mergeThesesIntoHoldingDossiers(holdingDossiers = [], theses = [], options = {}) {
  const rows = Array.isArray(holdingDossiers) ? holdingDossiers : []
  const thesisByCode = theses instanceof Map ? theses : buildThesisByCode(theses)
  const preferTheses = options?.preferTheses === true

  return rows.map((dossier) => {
    const code = String(dossier?.code || '').trim()
    const thesisFromRuntime = code ? thesisByCode.get(code) || null : null
    const thesisFromDossier =
      dossier?.thesis && typeof dossier.thesis === 'object' ? dossier.thesis : null

    return {
      ...dossier,
      thesis: preferTheses
        ? thesisFromRuntime || thesisFromDossier
        : thesisFromDossier || thesisFromRuntime,
    }
  })
}

function buildCompactFinMindSummary(
  finmind,
  {
    debugLabel = '',
    suppressRevenue = false,
    now = null,
    referenceDate = null,
    ...valuationOptions
  } = {}
) {
  if (debugLabel && shouldDebugFinMindPromptCoverage()) {
    console.warn('[finmind-summary]', {
      code: debugLabel,
      datasets: summarizeFinMindPromptDatasets(finmind),
    })
  }

  if (
    !finmind ||
    (!finmind.institutional?.length &&
      !finmind.valuation?.length &&
      !finmind.margin?.length &&
      !finmind.revenue?.length &&
      !finmind.shareholding?.length &&
      !finmind.balanceSheet?.length &&
      !finmind.cashFlow?.length)
  ) {
    return '無'
  }

  const parts = []
  const asOfOptions = { now, referenceDate }

  if (finmind.institutional?.length > 0) {
    const instSeries = resolveDatedDailySeries(finmind.institutional, {
      ...asOfOptions,
      dateSelection: 'max',
    })
    if (instSeries) {
      const foreignLots = sumInstitutionalLots(
        instSeries.rows,
        'foreign',
        INSTITUTIONAL_WINDOW_DAYS
      )
      const investmentLots = sumInstitutionalLots(
        instSeries.rows,
        'investment',
        INSTITUTIONAL_WINDOW_DAYS
      )
      // null = no published data → 'NA', not '+0' (Codex 股張 adversarial R1 #2).
      if (foreignLots != null || investmentLots != null) {
        const fmtL = (n) => (n == null ? 'NA' : formatSignedNumber(n))
        parts.push(
          `法人5日 外資${fmtL(foreignLots)} 投信${fmtL(investmentLots)}(${instSeries.asOf.text})`
        )
      }
    }
  }

  if (finmind.valuation?.length > 0) {
    const valSeries = resolveDatedDailySeries(finmind.valuation, asOfOptions)
    if (valSeries) {
      const datedFinMind = { ...finmind, valuation: valSeries.rows }
      const datedDossier =
        valuationOptions?.dossier && typeof valuationOptions.dossier === 'object'
          ? {
              ...valuationOptions.dossier,
              finmind: {
                ...(valuationOptions.dossier.finmind || {}),
                valuation: valSeries.rows,
              },
            }
          : valuationOptions.dossier
      const valuation = buildCompactValuationParts(datedFinMind, {
        debugLabel,
        code: debugLabel,
        now,
        ...valuationOptions,
        dossier: datedDossier,
      }).join(' ')
      if (valuation) parts.push(`${valuation} (${valSeries.asOf.text})`)
    }
  }

  if (finmind.margin?.length > 1) {
    const marginSeries = resolveDatedDailySeries(finmind.margin, asOfOptions)
    if (marginSeries && marginSeries.rows.length > 1) {
      // ROOT-A: only compute the delta when BOTH balances are real. A missing
      // balance is now null (not 0) — `|| 0` here would fabricate a 融資 collapse.
      const latestBal = toNullableNumber(marginSeries.rows[0]?.marginBalance)
      const prevBal = toNullableNumber(marginSeries.rows[1]?.marginBalance)
      if (latestBal != null && prevBal != null) {
        parts.push(`融資${formatSignedNumber(latestBal - prevBal)}張(${marginSeries.asOf.text})`)
      }
    }
  }

  // Audit Phase 1 R6 (Codex R5 P1) — `buildCompactFinMindSummary` was
  // the last compact prompt path still using bare `Number(x)` and
  // `x != null ? Number(x) : null` guards. Both let boolean `false`
  // and the original `null` cascade through to fabricated `+0.0%`,
  // `0M`, `負債比 0.0%` etc. Migrate every nullable numeric to the
  // canonical `toNullableNumber` helper. Real `0` is still preserved
  // (the helper only rejects null/boolean/empty/dash/N-A/NaN).
  // ROOT-B: when the canonical `fundamentals` block already carries a revenue month
  // (MOPS-primary in the cron path), DON'T also print the lagging FinMind revenue —
  // the two are often different months, feeding the AI two contradictory revenues.
  if (!suppressRevenue && finmind.revenue?.length > 0) {
    const latest = finmind.revenue[0]
    const revenueMonth = compactPromptText(latest?.revenueMonth || latest?.date, 12)
    const yoy = toNullableNumber(latest?.revenueYoY)
    const mom = toNullableNumber(latest?.revenueMoM)
    const revenueParts = [
      revenueMonth ? `營收${revenueMonth}` : '',
      yoy != null ? `YoY ${formatSignedNumber(yoy, 1)}%` : '',
      mom != null ? `MoM ${formatSignedNumber(mom, 1)}%` : '',
    ].filter(Boolean)
    if (revenueParts.length > 0) parts.push(revenueParts.join(' '))
  }

  // 資產負債表摘要
  if (finmind.balanceSheet?.length > 0) {
    const latest = finmind.balanceSheet[0]
    const totalAssets = toNullableNumber(latest?.totalAssets)
    const totalLiabilities = toNullableNumber(latest?.totalLiabilities)
    const shareholderEquity = toNullableNumber(latest?.shareholderEquity)
    const debtRatio = toNullableNumber(latest?.debtRatio)

    if (totalAssets != null || debtRatio != null) {
      const assetsStr = totalAssets != null ? `總資產${formatFinancialMagnitude(totalAssets)}` : ''
      const liabilitiesStr =
        totalLiabilities != null ? `總負債${formatFinancialMagnitude(totalLiabilities)}` : ''
      const debtStr = debtRatio != null ? `負債比${debtRatio.toFixed(1)}%` : ''
      const equityStr =
        shareholderEquity != null ? `股東權益${formatFinancialMagnitude(shareholderEquity)}` : ''
      parts.push(
        `資產負債 ${[assetsStr, liabilitiesStr, debtStr, equityStr].filter(Boolean).join(', ')}`
      )
    }
  }

  // 現金流量表摘要
  if (finmind.cashFlow?.length > 0) {
    const latest = finmind.cashFlow[0]
    const operatingCF = toNullableNumber(latest?.operatingCF)
    const investingCF = toNullableNumber(latest?.investingCF)
    const financingCF = toNullableNumber(latest?.financingCF)

    // Audit Phase 1 R6 — include `financingCF` in the gate so a row with
    // only financing data still renders. Was: gate checked only the
    // first two fields, so a financingCF-only row was silently dropped.
    if (operatingCF != null || investingCF != null || financingCF != null) {
      const operatingStr = operatingCF != null ? `營業${formatFinancialMagnitude(operatingCF)}` : ''
      const investingStr = investingCF != null ? `投資${formatFinancialMagnitude(investingCF)}` : ''
      const financingStr = financingCF != null ? `籌資${formatFinancialMagnitude(financingCF)}` : ''
      parts.push(`現金流 ${[operatingStr, investingStr, financingStr].filter(Boolean).join(', ')}`)
    }
  }

  if (finmind.shareholding?.length > 0) {
    const shareSeries = resolveDatedDailySeries(finmind.shareholding, asOfOptions)
    if (shareSeries) {
      const latest = shareSeries.rows[0]
      const prev = shareSeries.rows[1]
      const ratio = toNullableNumber(latest?.foreignShareRatio)
      const prevRatio = toNullableNumber(prev?.foreignShareRatio)
      if (ratio != null) {
        const delta = prevRatio != null ? `${formatSignedNumber(ratio - prevRatio, 2)}pp` : null
        const detail = delta ? `${delta}，${shareSeries.asOf.text}` : shareSeries.asOf.text
        parts.push(`外資持股 ${ratio.toFixed(2)}%(${detail})`)
      }
    }
  }

  return parts.length > 0 ? parts.join(' | ') : '無'
}

function buildRuleSkipLogger(code, lane = 'knowledge-base') {
  return ({ ruleId, missingRequirements }) => {
    if (!ruleId || !Array.isArray(missingRequirements) || missingRequirements.length === 0) return
    if (typeof console === 'undefined' || typeof console.warn !== 'function') return
    const signature = `${lane}:${code}:${ruleId}:${missingRequirements
      .map((requirement) => requirement.dataset)
      .sort()
      .join(',')}`
    if (loggedKnowledgeRuleSkips.has(signature)) return
    loggedKnowledgeRuleSkips.add(signature)
    console.warn(`[${lane}] skipped rule`, {
      code,
      ruleId,
      missingDatasets: missingRequirements.map((requirement) => requirement.dataset),
    })
  }
}

export function buildDailyHoldingDossierContext(
  dossier,
  change,
  { blind = false, compact = false, now = null, referenceDate = null } = {}
) {
  if (!dossier) return ''
  const position = dossier.position || {}
  const fundamentals = dossier.fundamentals || {}
  const events = dossier.events || []
  const brainContext = dossier.brainContext || {}
  const finmind = dossier.finmind || {}

  const priceInfo = blind
    ? `收盤價: N/A (盲測模式)`
    : `收盤價: ${position.price} (${formatPct(change?.changePct, 2, '無漲跌資料')})`

  const targetInfo = `目標價: ${summarizeQualifiedTargetsForPrompt(dossier)}`

  // Audit Phase 1 R1 — `revenueYoY` can now be null (no published YoY
  // data) per the nullable contract. Render "資料未公布" instead of
  // "null%" so the prompt context doesn't lie to the AI.
  const fundamentalInfo = fundamentals.revenueMonth
    ? fundamentals.revenueYoY == null
      ? `營收: ${fundamentals.revenueMonth} YoY 資料未公布`
      : `營收: ${fundamentals.revenueMonth} ${fundamentals.revenueYoY >= 0 ? '+' : ''}${fundamentals.revenueYoY}% YoY`
    : '營收: 無最新資料'

  const eventInfo =
    events.length > 0 ? `事件: ${events.map((e) => `${e.date} ${e.title}`).join(', ')}` : '事件: 無'

  const brainRuleInfo =
    brainContext.matchedRules?.length > 0
      ? `匹配規則: ${brainContext.matchedRules.map((r) => r.text).join('；')}`
      : '匹配規則: 無'
  const supplyChainInfo = buildSupplyChainContext(dossier.code)
  const themeInfo = dossier.stockMeta ? buildThemeContext(dossier.code, dossier.stockMeta) : ''
  const themeChipsText = buildThemeChipsText(dossier.code)
  const dataAvailability = buildKnowledgeDataAvailability({ finmind, dossier })
  const onRuleSkipped = buildRuleSkipLogger(dossier.code)
  const knowledgeInfo = compact
    ? buildCompactKnowledgeContext(dossier.stockMeta ?? {}, { dataAvailability, onRuleSkipped })
    : buildKnowledgeContext(dossier.stockMeta ?? {}, { dataAvailability, onRuleSkipped })
  // ROOT-B: the `fundamentals` block (MOPS-primary) is the authoritative revenue.
  // Suppress the FinMind builders' own revenue ONLY when it's a DIFFERENT month —
  // that's the bug (AI gets two contradictory monthly revenues). A same-month
  // FinMind row is harmless corroboration (and carries MoM), so keep it.
  // Must be a REAL YYYY-MM (Codex #602): a dirty fundamentals.revenueMonth like
  // '2000 億' must NOT be treated as a comparable month, else it would "differ" from
  // a valid FinMind month and wrongly suppress the only usable revenue.
  const normalizeRevMonth = (value) => {
    const match = String(value || '')
      .replace(/\//g, '-')
      .match(/^(\d{4})-(\d{2})/)
    return match ? `${match[1]}-${match[2]}` : ''
  }
  const fundamentalRevMonth = normalizeRevMonth(fundamentals?.revenueMonth)
  const finmindRevMonth = normalizeRevMonth(
    finmind?.revenue?.[0]?.revenueMonth || finmind?.revenue?.[0]?.date
  )
  const suppressFinmindRevenue = Boolean(
    fundamentalRevMonth && finmindRevMonth && fundamentalRevMonth !== finmindRevMonth
  )
  const finmindInfo = buildFinMindChipContext(finmind, {
    code: dossier.code,
    dossier,
    position,
    suppressRevenue: suppressFinmindRevenue,
    now,
    referenceDate,
  })

  const invalidQty = isInvalidQtyLike(position)
  const parsedPositionQty = invalidQty ? null : parseFormattedNumber(position?.qty)
  const hasUsablePrice = parseFormattedNumber(position?.price) > 0
  const qtyText = invalidQty
    ? '股數讀不到'
    : parsedPositionQty != null
      ? String(parsedPositionQty)
      : '0'

  if (compact) {
    const closeInfo = blind
      ? '收盤:N/A(盲測)'
      : hasUsablePrice
        ? `收盤:${position.price}(${formatPct(change?.changePct, 2, '無漲跌資料')})`
        : '收盤:無收盤價'
    // ROOT (missing-price boundary): a held position with no resolvable price has null
    // value/pnl/pct (PART A); the old `|| 0` interpolation fabricated 市值:0 / 損益:0 into the
    // AI prompt. Emit one structural honest note instead of any number-shaped value/pnl.
    const snapshotLine = invalidQty
      ? [
          `數量:${qtyText}`,
          closeInfo,
          `成本:${formatHoldingCostForPrompt(position)}`,
          INVALID_QTY_PROMPT_NOTE,
        ]
          .filter(Boolean)
          .join(' | ')
      : isMissingPriceLike(position)
        ? [
            `數量:${qtyText}`,
            '收盤:無收盤價',
            `成本:${formatHoldingCostForPrompt(position)}`,
            MISSING_PRICE_PROMPT_NOTE,
            hasMissingHoldingCost(position) ? MISSING_COST_PROMPT_NOTE : '',
          ]
            .filter(Boolean)
            .join(' | ')
        : [
            `數量:${qtyText}`,
            closeInfo,
            `成本:${formatHoldingCostForPrompt(position)}`,
            `市值:${toNullableNumber(position.value) ?? '—'}`,
            `損益:${formatHoldingPnlForPrompt(position, '')}`,
          ].join(' | ')
    const lines = [
      `<holding code="${dossier.code}" name="${dossier.name}" strategy="${compactPromptText(dossier?.stockMeta?.strategy || position?.type || '未知', 12)}">`,
      `snapshot=${snapshotLine}`,
      `thesis=${summarizeThesisForPrompt(dossier.thesis)}`,
      `targets=${summarizeQualifiedTargetsForPrompt(dossier)}`,
      `fundamentals=${formatFundamentalsSummary(fundamentals)}`,
      `events=${summarizeEventsForPrompt(events)}`,
      `brain=${summarizeMatchedRulesForPrompt(brainContext)}`,
      `finmind=${buildCompactFinMindSummary(finmind, {
        debugLabel: dossier.code,
        suppressRevenue: suppressFinmindRevenue,
        code: dossier.code,
        dossier,
        position,
        now,
        referenceDate,
      })}`,
      knowledgeInfo ? `knowledge=${knowledgeInfo}` : '',
      summarizeFreshnessForPrompt(dossier.freshness)
        ? `freshness=${summarizeFreshnessForPrompt(dossier.freshness)}`
        : '',
      `</holding>`,
    ].filter(Boolean)

    return lines.join('\n')
  }

  // ROOT (missing-price boundary): structural guard — no resolvable price → emit one honest
  // note rather than interpolating fabricated 市值/未實現損益 (null rendered as "null" or 0).
  const invalidQtyPriceInfo = blind
    ? priceInfo
    : hasUsablePrice
      ? priceInfo
      : '收盤價: 無收盤價（資料缺失）'
  const snapshotBlock = invalidQty
    ? `持股數量: ${qtyText}
${invalidQtyPriceInfo}
成本: ${formatHoldingCostForPrompt(position)}
${INVALID_QTY_PROMPT_NOTE}`
    : isMissingPriceLike(position)
      ? `持股數量: ${qtyText}
收盤價: 無收盤價（資料缺失）
成本: ${formatHoldingCostForPrompt(position)}
${MISSING_PRICE_PROMPT_NOTE}${hasMissingHoldingCost(position) ? `\n${MISSING_COST_PROMPT_NOTE}` : ''}`
      : `持股數量: ${qtyText}
${priceInfo}
成本: ${formatHoldingCostForPrompt(position)}
市值: ${toNullableNumber(position.value) ?? '—'}
未實現損益: ${formatHoldingPnlForPrompt(position)}${hasMissingHoldingCost(position) ? `\n${MISSING_COST_PROMPT_NOTE}` : ''}`

  const result = `
股票代碼: ${dossier.code}
股票名稱: ${dossier.name}
${snapshotBlock}

${dossier.thesis ? buildThesisScorecardContext(dossier.thesis) : '投資論文 (Thesis): 無'}
${targetInfo}
${fundamentalInfo}
${eventInfo}
${
  supplyChainInfo
    ? `
供應鏈:
${supplyChainInfo}`
    : ''
}
${themeInfo ? `${themeInfo}` : ''}
${themeChipsText ? `主題標籤：${themeChipsText}` : ''}
${brainRuleInfo}
${
  finmindInfo
    ? `
${finmindInfo}`
    : ''
}
${
  knowledgeInfo
    ? `
${knowledgeInfo}`
    : ''
}
`

  // Prompt 瘦身輔助：記錄字數統計供 Codex 分析
  try {
    const thesisLen = dossier.thesis ? buildThesisScorecardContext(dossier.thesis).length : 0
    const supplyChainLen = supplyChainInfo ? supplyChainInfo.length : 0
    const knowledgeLen = knowledgeInfo ? knowledgeInfo.length : 0
    const finmindLen = finmindInfo ? finmindInfo.length : 0
    if (typeof globalThis !== 'undefined' && globalThis.__DEBUG_PROMPT_BUDGET__) {
      console.warn(
        '[prompt-budget]',
        dossier.code,
        'total:',
        result.length,
        '字 | thesis:',
        thesisLen,
        '| supplyChain:',
        supplyChainLen,
        '| knowledge:',
        knowledgeLen,
        '| finmind:',
        finmindLen
      )
    }
  } catch {
    // silent fail - 不影響主流程
  }

  return result
}

export function buildEventReviewDossiers(reviewedEvent, dossierByCode) {
  if (!reviewedEvent || !dossierByCode) return []
  const codes = getEventStockCodes(reviewedEvent)
  return codes.map((code) => dossierByCode.get(code)).filter(Boolean)
}

export function buildColdStartDossierSummary(
  code,
  finmindData = {},
  events = [],
  knowledgeRules = [],
  { maxChars = 2000, now = null, referenceDate = null } = {}
) {
  const supplyChain = getSupplyChain(code)
  const topRules = (
    Array.isArray(knowledgeRules) && knowledgeRules.length > 0
      ? knowledgeRules
      : getTopKnowledgeRules({ maxItems: 10 })
  )
    .slice(0, 10)
    .map(
      (rule) => `${compactPromptText(rule.title, 18)}(${Math.round((rule.confidence || 0) * 100)}%)`
    )
    .join('、')

  const recentEvents = (Array.isArray(events) ? events : [])
    .slice(0, 7)
    .map((event) => `${compactPromptText(event.date, 10)} ${compactPromptText(event.title, 18)}`)
    .join('；')

  const finmindSummary = buildCompactFinMindSummary(finmindData, {
    debugLabel: code,
    now,
    referenceDate,
  })
  const supplySummary = buildSupplyChainContext(code)
  const themeSummary = buildThemeChipsText(code)

  const text = [
    `標的: ${code}`,
    `FinMind七組摘要: ${finmindSummary || '無'}`,
    `知識庫高信心規則: ${topRules || '無'}`,
    `近7天事件: ${recentEvents || '無'}`,
    `供應鏈上下游: ${compactPromptText(supplySummary || supplyChain?.summary || '無', 300)}`,
    themeSummary ? `主題: ${compactPromptText(themeSummary, 180)}` : '',
  ]
    .filter(Boolean)
    .join('\n')

  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trimEnd()}…` : text
}

function sanitizeTargetReportsForDossier(reports) {
  if (!Array.isArray(reports)) return []
  return reports.map((report) => {
    if (!report || typeof report !== 'object' || Array.isArray(report)) return report
    return {
      ...report,
      target: parseFormattedNumber(report.target),
    }
  })
}

function sanitizeThesisForDossier(thesis) {
  if (!thesis || typeof thesis !== 'object' || Array.isArray(thesis)) return thesis ?? null
  return {
    ...thesis,
    ...('targetPrice' in thesis ? { targetPrice: parseFormattedNumber(thesis.targetPrice) } : {}),
    ...('stopLoss' in thesis ? { stopLoss: parseFormattedNumber(thesis.stopLoss) } : {}),
    ...('stopLossPercent' in thesis
      ? { stopLossPercent: parseFormattedNumber(thesis.stopLossPercent) }
      : {}),
  }
}

function sanitizeFundamentalsForDossier(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry ?? null
  return {
    ...entry,
    ...('revenueYoY' in entry ? { revenueYoY: parseFormattedNumber(entry.revenueYoY) } : {}),
    ...('revenueMoM' in entry ? { revenueMoM: parseFormattedNumber(entry.revenueMoM) } : {}),
    ...('eps' in entry ? { eps: parseFormattedNumber(entry.eps) } : {}),
    ...('grossMargin' in entry ? { grossMargin: parseFormattedNumber(entry.grossMargin) } : {}),
    ...('roe' in entry ? { roe: parseFormattedNumber(entry.roe) } : {}),
  }
}

function sanitizePositionForDossier(holding) {
  if (!holding || typeof holding !== 'object' || Array.isArray(holding)) return holding ?? null
  return {
    ...holding,
    ...('price' in holding ? { price: parseFormattedNumber(holding.price) } : {}),
    ...('pnl' in holding ? { pnl: parseFormattedNumber(holding.pnl) } : {}),
    ...('pct' in holding ? { pct: parseFormattedNumber(holding.pct) } : {}),
    ...('value' in holding ? { value: parseFormattedNumber(holding.value) } : {}),
  }
}

export function buildHoldingDossiers(input, options = {}) {
  const config = Array.isArray(input)
    ? { holdings: input, ...options }
    : input && typeof input === 'object'
      ? input
      : {}

  const {
    holdings = [],
    targets = {},
    fundamentals = {},
    analystReports = {},
    newsEvents = [],
    researchHistory = [],
    theses = [],
    stockMeta = {},
  } = config

  const rows = Array.isArray(holdings) ? holdings : []
  const thesisByCode = buildThesisByCode(theses)
  const now = new Date()
  return rows
    .map((holding) => {
      const targetReports = sanitizeTargetReportsForDossier(targets[holding.code]?.reports || [])
      const fundamentalsEntry = sanitizeFundamentalsForDossier(fundamentals[holding.code] || null)
      const thesisEntry = sanitizeThesisForDossier(thesisByCode.get(String(holding.code)) || null)
      const positionEntry = sanitizePositionForDossier(holding)
      // Non-company instrument types do not have company-level analyst targets
      // or financial statements, so "fresh" here means "refresh not applicable".
      const isNonCompany = isSkippedTargetPriceInstrumentType(holding)
      const targetsFreshness = isNonCompany
        ? 'fresh'
        : readTargetEligibility(
            {
              code: holding.code,
              position: holding,
              targets: targetReports,
              targetAggregate: targets[holding.code]?.aggregate,
            },
            { today: now }
          ).freshness
      const fundamentalsFreshness = isNonCompany
        ? 'fresh'
        : computeFreshnessGrade(fundamentalsEntry ? [fundamentalsEntry.updatedAt] : [], { now })
      return HoldingDossierSchema.parse({
        code: holding.code,
        name: holding.name,
        position: positionEntry,
        thesis: thesisEntry,
        targets: targetReports,
        targetAggregate: targets[holding.code]?.aggregate || null,
        targetPresence: readTargetEligibility(
          {
            code: holding.code,
            position: holding,
            targets: targetReports,
            targetAggregate: targets[holding.code]?.aggregate,
          },
          { today: now }
        ).targetPresence,
        fundamentals: fundamentalsEntry,
        analystReports: analystReports[holding.code]?.items || [],
        events: newsEvents.filter((event) => getEventStockCodes(event).includes(holding.code)),
        research: researchHistory.filter((r) => r.code === holding.code),
        stockMeta: stockMeta[holding.code] || null,
        finmind: null, // 由 usePortfolioDerivedData 異步充實
        freshness: {
          targets: targetsFreshness,
          fundamentals: fundamentalsFreshness,
        },
      })
    })
    .filter(Boolean)
}

export function buildResearchHoldingDossierContext(dossier, { compact = false } = {}) {
  if (!dossier) return ''
  const position = dossier.position || {}
  const thesis = dossier.thesis || {}
  const fundamentals = dossier.fundamentals || {}

  if (compact) {
    const dataAvailability = buildKnowledgeDataAvailability({
      finmind: dossier.finmind || {},
      dossier,
    })
    const compactKnowledge = buildCompactKnowledgeContext(dossier.stockMeta ?? {}, {
      maxItems: 2,
      maxCaseItems: 1,
      dataAvailability,
    })
    const researchLine = isMissingPriceLike(position)
      ? `${dossier.name}(${dossier.code}) - 持股: ${position.qty}股, 成本: ${formatHoldingCostForPrompt(position)}, 現價: 無收盤價, ${MISSING_PRICE_PROMPT_NOTE}${hasMissingHoldingCost(position) ? `, ${MISSING_COST_PROMPT_NOTE}` : ''}`
      : `${dossier.name}(${dossier.code}) - 持股: ${position.qty}股, 成本: ${formatHoldingCostForPrompt(position)}, 現價: ${position.price}, 損益: ${formatHoldingPnlForPrompt(position)}${hasMissingHoldingCost(position) ? `, ${MISSING_COST_PROMPT_NOTE}` : ''}`
    return [researchLine, compactKnowledge].filter(Boolean).join('\n')
  }

  const researchSnapshot = isMissingPriceLike(position)
    ? `持股數量: ${position.qty}
成本: ${formatHoldingCostForPrompt(position)}
現價: 無收盤價（資料缺失）
${MISSING_PRICE_PROMPT_NOTE}${
        hasMissingHoldingCost(position)
          ? `
${MISSING_COST_PROMPT_NOTE}`
          : ''
      }`
    : `持股數量: ${position.qty}
成本: ${formatHoldingCostForPrompt(position)}
現價: ${position.price}
未實現損益: ${formatHoldingPnlForPrompt(position)}${hasMissingHoldingCost(position) ? `\n${MISSING_COST_PROMPT_NOTE}` : ''}`

  return `
股票代碼: ${dossier.code}
股票名稱: ${dossier.name}
${researchSnapshot}

投資論文 (Thesis): ${thesis.reason || '無'}
目標價: ${summarizeQualifiedTargetsForPrompt(dossier)}
最新營收: ${fundamentals.revenueMonth ? (fundamentals.revenueYoY == null ? `${fundamentals.revenueMonth} YoY 資料未公布` : `${fundamentals.revenueMonth} ${fundamentals.revenueYoY}% YoY`) : '無'}
`
}

/**
 * 建立 FinMind 籌碼數據上下文（用於 daily analysis prompt）
 */
export function buildFinMindChipContext(finmind, options = {}) {
  const suppressRevenue = Boolean(options?.suppressRevenue)
  if (
    !finmind ||
    (!finmind.institutional?.length &&
      !finmind.valuation?.length &&
      !finmind.margin?.length &&
      !finmind.revenue?.length &&
      !finmind.balanceSheet?.length &&
      !finmind.cashFlow?.length &&
      !finmind.shareholding?.length)
  ) {
    return ''
  }

  const lines = ['籌碼數據 (FinMind):']
  const asOfOptions = {
    now: options?.now ?? null,
    referenceDate: options?.referenceDate ?? null,
  }

  // 三大法人近 5 日合計
  if (finmind.institutional?.length > 0) {
    const instSeries = resolveDatedDailySeries(finmind.institutional, {
      ...asOfOptions,
      dateSelection: 'max',
    })
    if (instSeries) {
      const foreignLots = sumInstitutionalLots(
        instSeries.rows,
        'foreign',
        INSTITUTIONAL_WINDOW_DAYS
      )
      const investmentLots = sumInstitutionalLots(
        instSeries.rows,
        'investment',
        INSTITUTIONAL_WINDOW_DAYS
      )
      const dealerLots = sumInstitutionalLots(instSeries.rows, 'dealer', INSTITUTIONAL_WINDOW_DAYS)
      // null = no published data → 'NA', not '+0' (Codex 股張 adversarial R1 #2).
      if (foreignLots != null || investmentLots != null || dealerLots != null) {
        const fmtL = (n) => (n == null ? 'NA' : `${formatSignedNumber(n)}張`)
        lines.push(
          `  三大法人近 5 日：外資${fmtL(foreignLots)}、投信${fmtL(investmentLots)}、自營商${fmtL(dealerLots)}（${instSeries.asOf.text}）`
        )
      }
    }
  }

  // 最新 PER/PBR
  if (finmind.valuation?.length > 0) {
    const valSeries = resolveDatedDailySeries(finmind.valuation, asOfOptions)
    if (valSeries) {
      const latest = valSeries.rows[0]
      const datedFinMind = { ...finmind, valuation: valSeries.rows }
      const datedOptions =
        options?.dossier && typeof options.dossier === 'object'
          ? {
              ...options,
              dossier: {
                ...options.dossier,
                finmind: {
                  ...(options.dossier.finmind || {}),
                  valuation: valSeries.rows,
                },
              },
            }
          : options
      const valuation = resolvePromptValuationSlice(datedFinMind, datedOptions)
      const per = Number(valuation?.pe ?? latest?.per)
      const pbr = Number(valuation?.pbr ?? latest?.pbr)
      const dividendYield = Number(valuation?.dividendYield ?? latest?.dividendYield)
      const perPercentile = formatPercentile(valuation?.perPercentile?.percentile)
      const pbrPercentile = formatPercentile(valuation?.pbrBand?.percentile)
      const yieldPercentile = formatPercentile(valuation?.dividendYieldPercentile?.percentile)
      const perStr =
        Number.isFinite(per) && per > 0
          ? perPercentile
            ? `PER=${per.toFixed(1)}（5y ${perPercentile}）`
            : `PER=${per.toFixed(1)}（缺 5y 資料）`
          : ''
      const pbrStr =
        Number.isFinite(pbr) && pbr !== 0
          ? pbrPercentile
            ? `PBR=${pbr.toFixed(2)}（5y ${pbrPercentile}）`
            : `PBR=${pbr.toFixed(2)}`
          : ''
      const yieldStr =
        Number.isFinite(dividendYield) && dividendYield !== 0
          ? yieldPercentile
            ? `殖利率=${formatUnsignedPct(dividendYield, 2)}（5y ${yieldPercentile}）`
            : `殖利率=${formatUnsignedPct(dividendYield, 2)}`
          : ''
      const metrics = [perStr, pbrStr, yieldStr].filter(Boolean).join('、')
      if (metrics) lines.push(`  估值：${metrics}（${valSeries.asOf.text}）`)
    }
  }

  // 融資餘額變化
  if (finmind.margin?.length > 0) {
    const marginSeries = resolveDatedDailySeries(finmind.margin, asOfOptions)
    if (marginSeries && marginSeries.rows.length >= 2) {
      // ROOT-A: skip when either balance is unknown (null) — `|| 0` fabricated a collapse.
      const latestBal = toNullableNumber(marginSeries.rows[0].marginBalance)
      const prevBal = toNullableNumber(marginSeries.rows[1].marginBalance)
      if (latestBal != null && prevBal != null) {
        const change = latestBal - prevBal
        lines.push(`  融資變化：${formatSignedNumber(change)}張（${marginSeries.asOf.text}）`)
      }
    }
  }

  // ROOT-B: suppress the lagging FinMind revenue when the canonical fundamentals
  // block already carries one (else the AI prompt gets two contradictory months).
  if (!suppressRevenue && finmind.revenue?.length > 0) {
    const latest = finmind.revenue[0]
    // Audit Phase 1 R4 (Codex R3 P1) — use canonical `toNullableNumber`
    // helper so boolean `false` is rejected (Number(false) === 0 is
    // finite; the R2 inline guard accepted it and fabricated +0.0%).
    const yoy = toNullableNumber(latest.revenueYoY)
    const mom = toNullableNumber(latest.revenueMoM)
    const revenueParts = [
      latest.revenueMonth ? `月營收 ${latest.revenueMonth}` : '',
      yoy != null ? `YoY ${formatSignedNumber(yoy, 1)}%` : '',
      mom != null ? `MoM ${formatSignedNumber(mom, 1)}%` : '',
    ].filter(Boolean)
    if (revenueParts.length > 0) {
      lines.push(`  月營收：${revenueParts.join('、')}`)
    }
  }

  // Audit Phase 1 R4 (Qwen R3 Scenario B) — `Number.isFinite(Number(x))`
  // on nullable balance-sheet / cash-flow fields silently fabricated
  // `總資產 0M`, `負債比 0.0%`, etc. when upstream data was unpublished
  // (since Number(null) === 0 is finite). Same root cause as the R2
  // YoY/MoM and price-close cascades. Use the canonical helper.
  if (finmind.balanceSheet?.length > 0) {
    const latest = finmind.balanceSheet[0]
    const totalAssets = toNullableNumber(latest.totalAssets)
    const totalLiabilities = toNullableNumber(latest.totalLiabilities)
    const debtRatio = toNullableNumber(latest.debtRatio)
    const shareholderEquity = toNullableNumber(latest.shareholderEquity)
    const balanceSheetParts = [
      totalAssets != null ? `總資產 ${formatFinancialMagnitude(totalAssets)}` : '',
      totalLiabilities != null ? `總負債 ${formatFinancialMagnitude(totalLiabilities)}` : '',
      debtRatio != null ? `負債比 ${debtRatio.toFixed(1)}%` : '',
      shareholderEquity != null ? `股東權益 ${formatFinancialMagnitude(shareholderEquity)}` : '',
    ].filter(Boolean)
    if (balanceSheetParts.length > 0) {
      lines.push(`  資產負債表：${balanceSheetParts.join('、')}`)
    }
  }

  if (finmind.cashFlow?.length > 0) {
    const latest = finmind.cashFlow[0]
    const operatingCF = toNullableNumber(latest.operatingCF)
    const investingCF = toNullableNumber(latest.investingCF)
    const financingCF = toNullableNumber(latest.financingCF)
    const cashFlowParts = [
      operatingCF != null ? `營業 ${formatFinancialMagnitude(operatingCF)}` : '',
      investingCF != null ? `投資 ${formatFinancialMagnitude(investingCF)}` : '',
      financingCF != null ? `籌資 ${formatFinancialMagnitude(financingCF)}` : '',
    ].filter(Boolean)
    if (cashFlowParts.length > 0) {
      lines.push(`  現金流量表：${cashFlowParts.join('、')}`)
    }
  }

  if (finmind.shareholding?.length > 0) {
    const shareSeries = resolveDatedDailySeries(finmind.shareholding, asOfOptions)
    if (shareSeries) {
      const latest = shareSeries.rows[0]
      const prev = shareSeries.rows[1]
      // toNullableNumber (not Number()) so a row that has a date but a null foreignShareRatio
      // stays null — Number(null)===0 would pass Number.isFinite and feed the AI prompt a fake
      // 「外資持股比：0.00%」, and a null prev would print a fabricated one-night surge (delta =
      // latestRatio - 0). Null stays excluded by the isFinite guard (deep-scan R5, Number(null) trap).
      const latestRatio = toNullableNumber(latest?.foreignShareRatio)
      const prevRatio = toNullableNumber(prev?.foreignShareRatio)
      if (Number.isFinite(latestRatio)) {
        const delta = Number.isFinite(prevRatio) ? latestRatio - prevRatio : null
        const detail =
          delta != null
            ? `${formatSignedNumber(delta, 2)}pp，${shareSeries.asOf.text}`
            : shareSeries.asOf.text
        lines.push(`  外資持股比：${latestRatio.toFixed(2)}%（${detail}）`)
      }
    }
  }

  return lines.length > 1 ? lines.join('\n') : ''
}

export function buildTaiwanHardGateEvidenceRefs(dossier, issues) {
  return issues.map((issue) => ({
    type: 'dossier',
    refId: dossier.code,
    code: dossier.code,
    label: `台股硬閘門：${issue.type} - ${issue.message}`,
    date: todayStorageDate(),
  }))
}

export function formatTaiwanHardGateIssueList(issues) {
  return issues.map((issue) => `${issue.type}: ${issue.message}`).join('；')
}

export function listTaiwanHardGateIssues(_dossier) {
  const issues = []
  // Placeholder for actual hard gate logic
  // Example:
  // if (!dossier.fundamentals?.revenueMonth) {
  //   issues.push({ type: "fundamentals", message: "月營收資料缺失", status: "missing" });
  // }
  return issues
}

/**
 * Audit Phase 1 R2 (Qwen R1 nit) — JSDoc typedef updated to reflect the
 * nullable contract introduced in R1. `revenueYoY`, `revenueMoM`, `eps`,
 * `grossMargin`, `roe` may be `null` when upstream did not publish data.
 * Consumers MUST distinguish `null` (no data) from `0` (real zero) per
 * the persona/backtest/render contracts at `personaEngine.js:262+`
 * and the dossier prompt builders. Treating `null` as `0` is the
 * proven 5x-shipped trap.
 *
 * @typedef {{
 *   code: string,
 *   revenueMonth: string,
 *   revenueYoY: number | null,
 *   revenueMoM: number | null,
 *   quarter: string,
 *   eps: number | null,
 *   grossMargin: number | null,
 *   roe: number | null,
 *   source: string,
 *   updatedAt: string,
 *   note: string,
 * }} FundamentalsEntry
 *
 * @param {any} value
 * @returns {FundamentalsEntry | null}
 */
// Audit Phase 1 R2 (Qwen R1 nit) — local `toNullableNumber` removed;
// canonical shared definition now at `src/lib/numericUtils.js`. The
// import preserves the same null-distinct-from-zero contract documented
// in R1.

export function normalizeFundamentalsEntry(value) {
  if (!value || typeof value !== 'object') return null
  return {
    code: String(value.code || '').trim(),
    revenueMonth: String(value.revenueMonth || '').trim(),
    revenueYoY: toNullableNumber(value.revenueYoY),
    revenueMoM: toNullableNumber(value.revenueMoM),
    quarter: String(value.quarter || '').trim(),
    eps: toNullableNumber(value.eps),
    grossMargin: toNullableNumber(value.grossMargin),
    roe: toNullableNumber(value.roe),
    source: String(value.source || '').trim(),
    updatedAt: String(value.updatedAt || '').trim(),
    note: String(value.note || '').trim(),
  }
}

export function normalizeFundamentalsStore(value) {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value)
      .map(([code, entry]) => [code, normalizeFundamentalsEntry(entry)])
      .filter(([, entry]) => Boolean(entry))
  )
}

export function formatFundamentalsSummary(entry) {
  const normalized = normalizeFundamentalsEntry(entry)
  if (!normalized) return '無基本面資料'

  const parts = []
  if (normalized.revenueMonth) {
    parts.push(`月營收 ${normalized.revenueMonth}`)
  }
  if (Number.isFinite(normalized.revenueYoY) && normalized.revenueYoY !== 0) {
    parts.push(`YoY ${normalized.revenueYoY >= 0 ? '+' : ''}${normalized.revenueYoY}%`)
  }
  if (Number.isFinite(normalized.revenueMoM) && normalized.revenueMoM !== 0) {
    parts.push(`MoM ${normalized.revenueMoM >= 0 ? '+' : ''}${normalized.revenueMoM}%`)
  }
  if (normalized.quarter) {
    parts.push(`季度 ${normalized.quarter}`)
  }
  if (Number.isFinite(normalized.eps) && normalized.eps !== 0) {
    parts.push(`EPS ${normalized.eps}`)
  }
  if (Number.isFinite(normalized.grossMargin) && normalized.grossMargin !== 0) {
    parts.push(`毛利率 ${normalized.grossMargin}%`)
  }
  if (Number.isFinite(normalized.roe) && normalized.roe !== 0) {
    parts.push(`ROE ${normalized.roe}%`)
  }

  return parts.length > 0 ? parts.join(' · ') : '無可用基本面摘要'
}

export function normalizeHoldingDossiers(value) {
  if (!Array.isArray(value)) return []
  return value.map(normalizeHoldingDossier).filter(Boolean)
}

export function normalizeHoldingDossier(value) {
  const result = HoldingDossierSchema.safeParse({
    ...value,
    code: String(value?.code || '').trim(),
    name: String(value?.name || value?.code || '').trim(),
    position: sanitizePositionForDossier(value?.position),
    thesis: sanitizeThesisForDossier(value?.thesis),
    targets: sanitizeTargetReportsForDossier(value?.targets),
    fundamentals: sanitizeFundamentalsForDossier(normalizeFundamentalsEntry(value?.fundamentals)),
  })
  return result.success ? result.data : null
}

export function normalizeTaiwanValidationSignalStatus(value) {
  if (!value || typeof value !== 'object') return 'missing'
  return String(value.status || 'missing').trim()
}

export function formatTaiwanValidationSignalLabel(value) {
  const status =
    typeof value === 'string' ? value.trim() : normalizeTaiwanValidationSignalStatus(value)

  switch (status) {
    case 'fresh':
      return '新鮮'
    case 'stale':
      return '過期'
    case 'ok':
      return '正常'
    case 'warning':
      return '需留意'
    case 'missing':
    default:
      return '缺失'
  }
}

/**
 * 建立供應鏈 context 文字（for AI prompt）
 */
export function buildSupplyChainContext(
  code,
  {
    upstreamLimit = 3,
    downstreamLimit = 3,
    customerLimit = 5,
    supplierLimit = 5,
    competitorLimit = 3,
  } = {}
) {
  const chain = getSupplyChain(code)
  if (!chain) return ''

  const parts = []

  if (chain.upstream.length > 0) {
    const upstreamText = chain.upstream
      .slice(0, Math.max(1, upstreamLimit))
      .map((s) => `${s.name}(${s.product}${s.dependency === 'high' ? ',高度依賴' : ''})`)
      .join(', ')
    parts.push(`上游: ${upstreamText}`)
  }

  if (chain.downstream.length > 0) {
    const downstreamText = chain.downstream
      .slice(0, Math.max(1, downstreamLimit))
      .map((s) => `${s.name}(${s.product}${s.revenueShare ? ',' + s.revenueShare + '營收' : ''})`)
      .join(', ')
    parts.push(`下游: ${downstreamText}`)
  }

  if (chain.customers.length > 0) {
    parts.push(`主要客戶: ${chain.customers.slice(0, Math.max(1, customerLimit)).join(', ')}`)
  }

  if (chain.suppliers.length > 0) {
    parts.push(`主要供應商: ${chain.suppliers.slice(0, Math.max(1, supplierLimit)).join(', ')}`)
  }

  if (chain.competitors?.length > 0) {
    parts.push(
      `主要競爭對手：${chain.competitors.slice(0, Math.max(1, competitorLimit)).join(', ')}`
    )
  }

  return parts.join('\n')
}

/**
 * 建立主題 context 文字（for AI prompt）
 */
export function buildThemeContext(code, stockMeta, { maxThemes = 4 } = {}) {
  if (!stockMeta?.themes?.length) return ''

  const themes = stockMeta.themes.slice(0, Math.max(1, maxThemes)).map((name) => {
    const found = getThemesForStock(code).find((t) => t.name === name)
    if (found) return `${name}(${found.count}家)`
    return name
  })

  return `相關主題: ${themes.join(', ')}`
}

export function buildHoldingCoverageContext(
  dossier,
  {
    maxThemes = 4,
    upstreamLimit = 3,
    downstreamLimit = 3,
    customerLimit = 5,
    supplierLimit = 5,
    competitorLimit = 3,
  } = {}
) {
  if (!dossier) return ''
  const supplyChainText = buildSupplyChainContext(dossier.code, {
    upstreamLimit,
    downstreamLimit,
    customerLimit,
    supplierLimit,
    competitorLimit,
  })
    .replace(/\n+/g, ' | ')
    .trim()
  const themeText = buildThemeContext(dossier.code, dossier.stockMeta, { maxThemes }).trim()
  const parts = [supplyChainText, themeText].filter(Boolean)
  if (parts.length === 0) return ''
  return `${dossier.name}(${dossier.code}) | ${parts.join(' | ')}`
}

/**
 * Build thesis scorecard context for AI prompt
 */

/**
 * 建立主題標籤展示（含上中下游位置）- 用於前端 UI
 * 從 themeClassification.json 讀取每檔持股的主題 + 位置
 */
export function buildThemeChips(code) {
  try {
    const fs = require('fs')
    const path = require('path')
    const themeFile = path.join(process.cwd(), 'src/data/themeClassification.json')
    if (!fs.existsSync(themeFile)) return []

    const themeData = JSON.parse(fs.readFileSync(themeFile, 'utf-8'))
    const entry = themeData[code]
    if (!entry?.themes) return []

    return entry.themes.map((t) => ({
      theme: t.theme,
      position: t.position || null,
      label: t.position ? t.theme + '(' + t.position + ')' : t.theme,
    }))
  } catch {
    return []
  }
}

/**
 * 建立主題標籤文字（用於 prompt）
 */
export function buildThemeChipsText(code) {
  const chips = buildThemeChips(code)
  if (chips.length === 0) return ''
  return chips.map((c) => c.label).join(' | ')
}

export function buildThesisScorecardContext(thesis) {
  if (!thesis) return ''

  const statement = thesis.statement || thesis.reason || ''
  const direction = thesis.direction || 'long'
  const conviction = thesis.conviction || 'medium'

  const pillarLines = (thesis.pillars || [])
    .map((p) => `  - ${p.text} [${p.status}] trend:${p.trend || 'stable'}`)
    .join('\n')

  const riskLines = (thesis.risks || [])
    .map((r) => `  - ${r.text}${r.triggered ? ' [TRIGGERED]' : ''}`)
    .join('\n')

  const priceInfo = []
  if (thesis.targetPrice) priceInfo.push(`目標價: ${thesis.targetPrice}`)
  if (thesis.stopLoss) priceInfo.push(`停損價: ${thesis.stopLoss}`)

  return `Thesis (${direction}): ${statement}
Conviction: ${conviction}${
    pillarLines
      ? `
Pillars:
${pillarLines}`
      : ''
  }${
    riskLines
      ? `
Risks:
${riskLines}`
      : ''
  }${
    priceInfo.length > 0
      ? `
${priceInfo.join(' / ')}`
      : ''
  }`
}

export function createDefaultFundamentalDraft(overrides = {}) {
  return { ...DEFAULT_FUNDAMENTAL_DRAFT, ...overrides }
}

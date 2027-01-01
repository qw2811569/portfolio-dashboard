// @ts-check
import { buildAnalysisDossiers, buildDailyChanges } from './dailyAnalysisRuntime.js'
import { calculateHoldingMarketValue } from './holdingMath.js'
import { parseFormattedNumber, roundDecimal } from './numericUtils.js'
import { normalizeUntrustedPromptSlices } from './promptInjectionGuard.js'

/**
 * @param {{
 *   holdings?: any[],
 *   priceMap?: Record<string, any>,
 *   dossierByCode?: Map<string, any>,
 *   resolveHoldingPrice?: (holding: any, priceMap?: any) => number,
 *   getHoldingUnrealizedPnl?: (holding: any, priceMap?: any) => number,
 *   getHoldingReturnPct?: (holding: any, priceMap?: any) => number,
 *   buildDailyHoldingDossierContext?: (...args: any[]) => string,
 * }} options
 */
export function buildStressTestSnapshot({
  holdings = [],
  priceMap = {},
  dossierByCode = new Map(),
  resolveHoldingPrice = () => 0,
  getHoldingUnrealizedPnl = () => 0,
  getHoldingReturnPct = () => 0,
  buildDailyHoldingDossierContext = () => '',
}) {
  const changes = buildDailyChanges({
    holdings,
    priceMap,
    resolveHoldingPrice,
    getHoldingUnrealizedPnl,
    getHoldingReturnPct,
  })

  const dailyDossiers = buildAnalysisDossiers({ changes, dossierByCode })
  const changeByCode = new Map(changes.map((change) => [change.code, change]))
  const holdingSummary =
    dailyDossiers.length > 0
      ? dailyDossiers
          .map((dossier) =>
            buildDailyHoldingDossierContext(dossier, changeByCode.get(dossier.code))
          )
          .join('\n\n')
      : '目前沒有持股 dossier。'
  // 缺價→假損失 (family B): a missing-price change has price 0, so `Number(price)||0 * qty` = 0 and
  // an ALL-missing book summed to 0 — buildStressTestUserPrompt's `totalValueNum == null ? '未知'`
  // guard (ROOT-A) never fired because the reduce emitted 0 (finite), not null, so the AI was told
  // 「總市值約 0 元」as if the book were empty. Sum only priced legs (price>0 & qty>0) and emit null
  // when none priced, so the unknown-total guard downstream actually fires.
  let totalValueSum = 0
  let pricedLegCount = 0
  let missingPriceCount = 0
  for (const change of changes) {
    const price = parseFormattedNumber(change.price)
    const qty = parseFormattedNumber(change.qty)
    if (!(qty != null && qty > 0)) continue // not a held position (sold/empty) — not a 缺價 case
    if (!(price != null && price > 0)) {
      missingPriceCount += 1 // held but no resolvable price → 缺價, excluded from the total
      continue
    }
    totalValueSum += calculateHoldingMarketValue(price, qty)
    pricedLegCount += 1
  }
  // null when NOTHING is priced (all-missing) so the prompt's unknown-total guard fires;
  // missingPriceCount lets the prompt disclose a partial total ("另有 N 檔缺價未納入") rather than
  // labelling the priced subset as the full 總市值.
  const totalValue = pricedLegCount > 0 ? roundDecimal(totalValueSum, 0) : null

  return {
    changes,
    dailyDossiers,
    holdingSummary,
    totalValue,
    missingPriceCount,
  }
}

/**
 * @param {{
 *   holdingSummary?: string,
 *   totalValue?: number | null,
 *   missingPriceCount?: number,
 *   buildSystemPrompt?: (...args: any[]) => string,
 *   buildUserPrompt?: (...args: any[]) => string,
 * }} options
 */
export function buildStressTestRequestBody({
  holdingSummary = '',
  totalValue = 0,
  missingPriceCount = 0,
  buildSystemPrompt = () => '',
  buildUserPrompt = () => '',
}) {
  const userPrompt = buildUserPrompt({ holdingSummary, totalValue, missingPriceCount })
  return {
    systemPrompt: buildSystemPrompt(),
    userPrompt,
    untrustedSlices: normalizeUntrustedPromptSlices([
      { field: 'portfolio_holdings', text: holdingSummary },
    ]),
  }
}

export function getStressTestText(data, fallbackText = '') {
  return data?.content?.[0]?.text || fallbackText
}

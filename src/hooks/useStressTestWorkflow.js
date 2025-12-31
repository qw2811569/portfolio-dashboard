import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { useCallback } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { APP_STATUS_MESSAGES } from '../lib/appMessages.js'
import { publicErrorMessage } from '../lib/safeErrorMessage.js'
import {
  buildStressTestSystemPrompt,
  buildStressTestUserPrompt,
} from '../lib/promptTemplateCatalog.js'
import {
  buildStressTestRequestBody,
  buildStressTestSnapshot,
  getStressTestText,
} from '../lib/stressTestRuntime.js'

async function defaultRunStressTestRequest(body) {
  const response = await fetch(API_ENDPOINTS.ANALYZE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(data?.detail || data?.error || `壓力測試失敗 (${response.status})`)
  }
  return data
}

// @ts-check
/**
 * @typedef {{
 *   stressTesting?: boolean,
 *   analyzing?: boolean,
 *   setStressTesting?: (v: boolean) => void,
 *   setAnalyzeStep?: (step: string) => void,
 *   holdings?: any[],
 *   dossierByCode?: Map<string, any>,
 *   getMarketQuotesForCodes?: (codes: string[]) => Promise<Record<string, { price?: number }>>,
 *   resolveHoldingPrice?: (holding: any, priceMap?: any) => number,
 *   getHoldingUnrealizedPnl?: (holding: any, priceMap?: any) => number,
 *   getHoldingReturnPct?: (holding: any, priceMap?: any) => number,
 *   buildDailyHoldingDossierContext?: (holding: any, dossier: any) => string,
 *   toSlashDate?: (date?: Date) => string,
 *   setStressResult?: (result: any) => void,
 *   runStressTestRequest?: (body: any, context?: { holdings?: any[], priceMap?: any }) => Promise<any>,
 * }} UseStressTestWorkflowOptions
 *
 * @param {UseStressTestWorkflowOptions} options
 */
export function useStressTestWorkflow({
  stressTesting = false,
  analyzing = false,
  setStressTesting = () => {},
  setAnalyzeStep = () => {},
  holdings = [],
  dossierByCode = new Map(),
  getMarketQuotesForCodes = async () => ({}),
  resolveHoldingPrice = () => 0,
  getHoldingUnrealizedPnl = () => 0,
  getHoldingReturnPct = () => 0,
  buildDailyHoldingDossierContext = () => '',
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
  setStressResult = () => {},
  runStressTestRequest = defaultRunStressTestRequest,
}) {
  const runStressTest = useCallback(async () => {
    if (stressTesting || analyzing) return

    setStressTesting(true)
    setAnalyzeStep(APP_STATUS_MESSAGES.stressTesting)

    // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
    try {
      const codes = holdings.map((holding) => holding.code)
      const priceMap = await getMarketQuotesForCodes(codes)
      const { holdingSummary, totalValue, missingPriceCount } = buildStressTestSnapshot({
        holdings,
        priceMap,
        dossierByCode,
        resolveHoldingPrice,
        getHoldingUnrealizedPnl,
        getHoldingReturnPct,
        buildDailyHoldingDossierContext,
      })

      const data = await runStressTestRequest(
        buildStressTestRequestBody({
          holdingSummary,
          totalValue,
          missingPriceCount,
          buildSystemPrompt: buildStressTestSystemPrompt,
          buildUserPrompt: buildStressTestUserPrompt,
        }),
        { holdings, priceMap }
      )

      setStressResult({
        date: toSlashDate(),
        text: getStressTestText(data, APP_STATUS_MESSAGES.stressTestNoResult),
        totalValue,
      })
      return data
    } catch (error) {
      captureClientDiagnostic('stress-test-failed', new Error('stress-test-failed'), {
        errorName: error?.name ?? 'unknown',
      })
      setStressResult({
        date: toSlashDate(),
        text: APP_STATUS_MESSAGES.stressTestFailed(publicErrorMessage(error, '')),
        totalValue: 0,
      })
      return null
    } finally {
      setStressTesting(false)
      setAnalyzeStep('')
    }
  }, [
    analyzing,
    buildDailyHoldingDossierContext,
    dossierByCode,
    getHoldingReturnPct,
    getHoldingUnrealizedPnl,
    getMarketQuotesForCodes,
    holdings,
    resolveHoldingPrice,
    runStressTestRequest,
    setAnalyzeStep,
    setStressResult,
    setStressTesting,
    stressTesting,
    toSlashDate,
  ])

  return { runStressTest }
}

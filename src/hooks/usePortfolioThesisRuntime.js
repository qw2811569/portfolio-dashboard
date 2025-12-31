// @ts-check
import { useCallback } from 'react'
import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { useThesisTracking } from './useThesisTracking.js'

/**
 * Shared portfolio thesis runtime used by AppShell and route-shell.
 *
 * @param {string} portfolioId
 * @returns {{
 *   theses: any[],
 *   upsertThesis: (stockId: string, values?: Record<string, any>) => Promise<any>,
 *   applyEventReviewToTheses: (payload: any) => Promise<any>,
 * }}
 */
export function usePortfolioThesisRuntime(portfolioId = OWNER_PORTFOLIO_ID) {
  const { theses, addThesis, updateThesis, getThesisByStock, applyEventReviewToTheses } =
    useThesisTracking(portfolioId)

  const upsertThesis = useCallback(
    async (stockId, values = {}) => {
      const normalizedStockId = String(stockId || '').trim()
      if (!normalizedStockId) return { success: false }

      const payload = {
        stockId: normalizedStockId,
        reason: String(values.reason || values.note || '').trim(),
        expectation: String(values.expectation || '').trim(),
        invalidation: String(values.invalidation || values.exitPlan || '').trim(),
        updatedAt: new Date().toISOString(),
      }
      const existing = getThesisByStock(normalizedStockId)

      if (existing?.id) {
        return updateThesis(existing.id, payload)
      }

      return addThesis(payload)
    },
    [addThesis, getThesisByStock, updateThesis]
  )

  return { theses, upsertThesis, applyEventReviewToTheses }
}

export default usePortfolioThesisRuntime

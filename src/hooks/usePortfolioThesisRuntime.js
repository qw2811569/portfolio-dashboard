// @ts-check
import { useCallback } from 'react'
import { OWNER_PORTFOLIO_ID } from '../constants.js'
import { nextStamp } from '../lib/portfolioListsMerge.js'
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

      const existing = getThesisByStock(normalizedStockId)
      const reason = String(values.reason || values.note || '').trim()
      const expectation = String(values.expectation || '').trim()
      const invalidation = String(values.invalidation || values.exitPlan || '').trim()
      const stamp = nextStamp(Date.now(), existing?.updatedAt)

      // B2: keep `statement` aligned with `reason`, and only rewrite the single
      // migrated `r-migrated-0` risk item (never overwrite user-authored multi-risks).
      /** @type {Record<string, any>} */
      const payload = {
        stockId: normalizedStockId,
        reason,
        statement: reason,
        expectation,
        invalidation,
        updatedAt: stamp,
      }

      const existingRisks = Array.isArray(existing?.risks) ? existing.risks : []
      if (
        !existing ||
        existingRisks.length === 0 ||
        (existingRisks.length === 1 && existingRisks[0]?.id === 'r-migrated-0')
      ) {
        payload.risks = invalidation
          ? [
              {
                id: 'r-migrated-0',
                text: invalidation,
                triggered: Boolean(existingRisks[0]?.triggered),
              },
            ]
          : []
      }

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

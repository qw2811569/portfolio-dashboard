// @ts-check
import {
  describeSubmittedTargetReports,
  manualTargetTransactionMessage,
} from '../lib/ownerTargetReport.js'
import { createPersonalTargetOrigin, hasPersonalTargetOrigin } from '../lib/targetProvenance.js'
import { useCallback } from 'react'
import { STATUS_MESSAGE_TIMEOUT_MS } from '../constants.js'
import { todayStorageDate } from '../lib/datetime.js'
import { toNullableNumber } from '../lib/numericUtils.js'
import { APP_LABELS, APP_TOAST_MESSAGES } from '../lib/appMessages.js'
import { normalizeHoldings } from '../lib/holdings.js'
import { normalizeFundamentalsEntry } from '../lib/dossierUtils.js'

/**
 * @typedef {{
 *   targetStore?: any,
 *   activePortfolioId?: string,
 *   persistTargetTransaction?: any,
 *   marketQuotes?: any,
 *   setHoldings?: (h: any[] | ((prev: any[]) => any[])) => void,
 *   setTargets?: (t: Record<string, any> | ((prev: Record<string, any>) => Record<string, any>)) => void,
 *   setFundamentals?: (f: Record<string, any> | ((prev: Record<string, any>) => Record<string, any>)) => void,
 *   flashSaved?: (msg: string, timeout?: number) => void,
 *   toSlashDate?: (date?: Date) => string,
 * }} UsePortfolioDossierActionsOptions
 *
 * @param {UsePortfolioDossierActionsOptions} options
 */
export function usePortfolioDossierActions({
  targetStore = null,
  activePortfolioId = null,
  persistTargetTransaction = null,
  marketQuotes = null,
  setHoldings = () => {},
  setTargets = () => {},
  setFundamentals = () => {},
  flashSaved = () => {},
  toSlashDate = () => new Date().toLocaleDateString('zh-TW', { timeZone: 'Asia/Taipei' }),
}) {
  const updateTargetPrice = useCallback(
    (code, targetPrice, options = {}) => {
      if (!code) return

      const normalizedTarget = toNullableNumber(targetPrice)
      const confirmOrigin = Boolean(options?.confirmOrigin)
      const needsOriginConfirmation = (record) =>
        confirmOrigin &&
        normalizedTarget != null &&
        normalizedTarget > 0 &&
        !hasPersonalTargetOrigin(record, code)
      setHoldings((prev) =>
        normalizeHoldings(
          (prev || []).map((holding) =>
            holding.code === code &&
            (toNullableNumber(holding.targetPrice) !== normalizedTarget ||
              needsOriginConfirmation(holding))
              ? {
                  ...holding,
                  targetPrice: normalizedTarget,
                  targetOrigin: createPersonalTargetOrigin(code, normalizedTarget),
                }
              : holding
          ),
          marketQuotes
        )
      )
      setTargets((prev) => {
        const existing = (prev || {})[code] || {}
        if (
          toNullableNumber(existing.targetPrice) === normalizedTarget &&
          !needsOriginConfirmation(existing)
        ) {
          return prev || {}
        }
        return {
          ...(prev || {}),
          [code]: {
            ...existing,
            targetPrice: normalizedTarget,
            targetOrigin: createPersonalTargetOrigin(code, normalizedTarget),
            updatedAt: toSlashDate(),
          },
        }
      })
    },
    [marketQuotes, setHoldings, setTargets, toSlashDate]
  )

  const updateAlert = useCallback(
    (code, alert) => {
      if (!code) return
      const nextAlert = String(alert || '')
      const hasContent = Boolean(nextAlert.trim())
      setHoldings((prev) =>
        normalizeHoldings(
          (prev || []).map((holding) =>
            holding.code === code
              ? {
                  ...holding,
                  alert: nextAlert,
                  alertUpdatedAt: hasContent ? todayStorageDate() : null,
                }
              : holding
          ),
          marketQuotes
        )
      )
    },
    [marketQuotes, setHoldings]
  )

  const upsertTargetReport = useCallback(
    (
      input,
      {
        silent = false,
        markNew = true,
        portfolioId = activePortfolioId,
        observedDossiersByCode = {},
      } = {}
    ) => {
      // An array is one target transaction, including reports from different stocks.
      const batch = (Array.isArray(input) ? input : [input]).map((row) => ({
        ...row,
        firm: String(row?.firm || '').trim() || APP_LABELS.manualEntryFirm,
      }))
      const committed = targetStore?.commitBatch(batch, {
        markNew,
        portfolioId,
        observedDossiersByCode,
      }) || {
        status: 'invalid',
        committedCount: 0,
        requestedCount: batch.length,
        transactionId: null,
        conflicts: [],
        persistedCount: 0,
        persistenceStatus: 'failed',
        cloudStatus: 'not-requested',
      }
      const result = {
        ...committed,
        reportQualifications: describeSubmittedTargetReports(committed.nextState, batch),
      }
      const persistence =
        persistTargetTransaction &&
        result.transactionId &&
        !['invalid', 'stale-portfolio'].includes(result.status)
          ? persistTargetTransaction(result)
          : Promise.resolve({ ...result, persistenceStatus: 'failed', persistedCount: 0 })
      if (!silent) {
        flashSaved(manualTargetTransactionMessage(result), STATUS_MESSAGE_TIMEOUT_MS.QUICK)
        persistence.then((receipt) => {
          if (targetStore?.getIdentity && targetStore.getIdentity().pid !== result.portfolioId)
            return
          flashSaved(manualTargetTransactionMessage(receipt), STATUS_MESSAGE_TIMEOUT_MS.QUICK)
        })
      }
      return { ...result, persistence }
    },
    [activePortfolioId, flashSaved, persistTargetTransaction, targetStore]
  )

  const upsertFundamentalsEntry = useCallback(
    (code, patch, { silent = false } = {}) => {
      const normalizedCode = String(code || '').trim()
      if (!normalizedCode || !patch || typeof patch !== 'object') return false

      let didPersist = false
      setFundamentals((prev) => {
        const existing = normalizeFundamentalsEntry(prev?.[normalizedCode])
        const merged = normalizeFundamentalsEntry({
          ...(existing || {}),
          ...patch,
          updatedAt: patch.updatedAt || existing?.updatedAt || toSlashDate(),
        })
        if (!merged) return prev || {}
        didPersist = true
        return {
          ...(prev || {}),
          [normalizedCode]: merged,
        }
      })

      if (didPersist && !silent) {
        flashSaved(APP_TOAST_MESSAGES.fundamentalsUpdated, STATUS_MESSAGE_TIMEOUT_MS.QUICK)
      }
      return didPersist
    },
    [flashSaved, setFundamentals, toSlashDate]
  )

  return {
    updateTargetPrice,
    updateAlert,
    upsertTargetReport,
    upsertFundamentalsEntry,
  }
}

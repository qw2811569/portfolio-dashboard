import { captureClientDiagnostic } from '../lib/runtimeLogger.js'
import { createPersonalTargetOrigin } from '../lib/targetProvenance.js'
import {
  LOCAL_STORAGE_FULL_MESSAGE,
  isHostSyncedPortfolio,
  mergeAndSaveMeLists,
  readStorageJsonWithBackup,
  subscribeThesesSync,
} from '../lib/portfolioListsLocal.js'
import { nextStamp, pickActiveThesisForStock } from '../lib/portfolioListsMerge.js'
// Thesis 追蹤系統 Hook
// 用於記錄和追蹤投資 thesis

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { todayStorageDate } from '../lib/datetime.js'
import { computeThesisEventReviewPatch } from '../lib/eventReviewThesisUpdate.js'
import {
  OWNER_PORTFOLIO_ID,
  DEFAULT_THESIS,
  STORAGE_KEYS,
  DEFAULT_THESIS_PILLAR,
  DEFAULT_THESIS_RISK,
  PILLAR_STATUSES,
  PILLAR_TRENDS,
  CONVICTION_LEVELS,
} from '../constants.js'

/**
 * Normalize a thesis record — migrates old format on read
 */
export function normalizeThesis(thesis) {
  if (!thesis || typeof thesis !== 'object') return null

  const statement = thesis.statement || thesis.reason || ''
  const direction = thesis.direction === 'short' ? 'short' : 'long'
  const conviction = CONVICTION_LEVELS.includes(thesis.conviction) ? thesis.conviction : 'medium'

  const pillars = Array.isArray(thesis.pillars)
    ? thesis.pillars.map((p) => ({
        ...DEFAULT_THESIS_PILLAR,
        ...p,
        status: PILLAR_STATUSES.includes(p?.status) ? p.status : 'on_track',
        trend: PILLAR_TRENDS.includes(p?.trend) ? p.trend : 'stable',
      }))
    : []

  // Migrate old invalidation string → single risk item
  let risks = []
  if (Array.isArray(thesis.risks)) {
    risks = thesis.risks.map((r) => ({ ...DEFAULT_THESIS_RISK, ...r }))
  } else if (typeof thesis.invalidation === 'string' && thesis.invalidation.trim()) {
    risks = [{ id: 'r-migrated-0', text: thesis.invalidation.trim(), triggered: false }]
  }

  return {
    id: thesis.id || null,
    stockId: thesis.stockId || null,
    status: thesis.status || 'active',
    createdAt: thesis.createdAt || null,
    updatedAt: thesis.updatedAt || null,
    direction,
    statement,
    reason: thesis.reason || '',
    expectation: thesis.expectation || '',
    invalidation: thesis.invalidation || '',
    pillars,
    risks,
    conviction,
    targetPrice: thesis.targetPrice ?? null,
    targetOrigin: thesis.targetOrigin ?? null,
    stopLoss: thesis.stopLoss ?? null,
    stopLossPercent: thesis.stopLossPercent ?? null,
    updateLog: Array.isArray(thesis.updateLog) ? thesis.updateLog : [],
    reviewHistory: Array.isArray(thesis.reviewHistory) ? thesis.reviewHistory : [],
  }
}

/**
 * Read thesis from localStorage
 */
export function readPortfolioThesesFromStorage(portfolioId = OWNER_PORTFOLIO_ID) {
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
  try {
    const key = `${STORAGE_KEYS.THESIS}-${portfolioId}`
    const parsed = isHostSyncedPortfolio(portfolioId)
      ? readStorageJsonWithBackup(key, [])
      : (() => {
          const raw = localStorage.getItem(key)
          return raw ? JSON.parse(raw) : []
        })()
    return Array.isArray(parsed) ? parsed.map(normalizeThesis).filter(Boolean) : []
  } catch {
    return []
  }
}

/**
 * Save thesis to localStorage.
 * For `me`, routes through the single merge entry so concurrent tabs never overwrite each other.
 * Returns `{ saved, theses }` where `theses` is the normalized merged array (B3).
 */
function saveThesisToStorage(theses, portfolioId = OWNER_PORTFOLIO_ID, fallbackTheses = theses) {
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- legacy/2026-05-03
  try {
    if (isHostSyncedPortfolio(portfolioId)) {
      const res = mergeAndSaveMeLists({ theses }, { immediateSync: true })
      if (!res.written) {
        captureClientDiagnostic('thesis-save-failed', new Error('thesis-save-failed'), {
          errorName: res.error?.name ?? 'unknown',
        })
        return { saved: false, theses: fallbackTheses, error: LOCAL_STORAGE_FULL_MESSAGE }
      }
      return {
        saved: true,
        theses: res.lists.theses.map(normalizeThesis).filter(Boolean),
        error: null,
      }
    }
    const key = `${STORAGE_KEYS.THESIS}-${portfolioId}`
    localStorage.setItem(key, JSON.stringify(theses))
    return { saved: true, theses, error: null }
  } catch (error) {
    captureClientDiagnostic('thesis-save-failed', new Error('thesis-save-failed'), {
      errorName: error?.name ?? 'unknown',
    })
    return { saved: false, theses: fallbackTheses, error: LOCAL_STORAGE_FULL_MESSAGE }
  }
}

/**
 * Apply B2 synchronization on thesis updates:
 * keep `statement` aligned with `reason`, and only rewrite the migrated
 * single `r-migrated-0` risk item when `invalidation` changes.
 */
function applyThesisFieldAlignment(existing, updates) {
  const next = { ...updates }
  if (Object.hasOwn(updates, 'reason') && !Object.hasOwn(updates, 'statement')) {
    next.statement = updates.reason
  }
  if (Object.hasOwn(updates, 'invalidation') && !Object.hasOwn(updates, 'risks')) {
    const existingRisks = Array.isArray(existing?.risks) ? existing.risks : []
    if (
      existingRisks.length === 0 ||
      (existingRisks.length === 1 && existingRisks[0]?.id === 'r-migrated-0')
    ) {
      const inv = String(updates.invalidation || '').trim()
      next.risks = inv
        ? [
            {
              id: 'r-migrated-0',
              text: inv,
              triggered: Boolean(existingRisks[0]?.triggered),
            },
          ]
        : []
    }
  }
  return next
}

/**
 * Thesis Tracking Hook
 *
 * @param {string} portfolioId - Portfolio ID
 * @returns {Object} Thesis tracking methods and state
 */
export function useThesisTracking(portfolioId = OWNER_PORTFOLIO_ID) {
  const [theses, setTheses] = useState([])
  // Event handlers need the latest queued state without putting IO in a replayable updater.
  const thesesRef = useRef([])
  const [loading, setLoading] = useState(true)

  // Load thesis on mount and reload whenever storage or host-sync broadcasts a change (B3 / B-T4).
  useEffect(() => {
    const reload = () => {
      const loaded = readPortfolioThesesFromStorage(portfolioId)
      thesesRef.current = loaded
      setTheses(loaded)
      setLoading(false)
    }

    reload()

    const storageKey = `${STORAGE_KEYS.THESIS}-${portfolioId}`
    const handleStorage = (event) => {
      if (event?.key === storageKey) reload()
    }
    const unsubscribeSync = subscribeThesesSync((payload) => {
      if (payload?.portfolioId === portfolioId) reload()
    })

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', handleStorage)
    }
    return () => {
      unsubscribeSync()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('storage', handleStorage)
      }
    }
  }, [portfolioId])

  const commitTheses = useCallback(
    (nextDraft) => {
      const result = saveThesisToStorage(nextDraft, portfolioId, thesesRef.current)
      if (!result.saved) {
        return { saved: false, error: result.error }
      }
      thesesRef.current = result.theses
      setTheses(result.theses)
      return { saved: true, error: null }
    },
    [portfolioId]
  )

  /**
   * Add a new thesis
   */
  const addThesis = useCallback(
    async (thesis) => {
      const nowIso = nextStamp(Date.now())
      const aligned = applyThesisFieldAlignment(null, thesis || {})
      const newThesis = {
        ...DEFAULT_THESIS,
        id: `thesis-${Date.now()}`,
        createdAt: nowIso,
        updatedAt: nowIso,
        ...aligned,
        targetOrigin: createPersonalTargetOrigin(thesis.stockId, thesis.targetPrice, 'thesis-form'),
      }

      const { saved, error } = commitTheses([newThesis, ...thesesRef.current])
      return { success: saved, thesis: newThesis, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  /**
   * Update an existing thesis
   */
  const updateThesis = useCallback(
    async (thesisId, updates) => {
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          const aligned = applyThesisFieldAlignment(t, updates || {})
          return {
            ...t,
            ...aligned,
            updatedAt: nextStamp(Date.now(), t?.updatedAt, aligned?.updatedAt),
            targetOrigin:
              Object.hasOwn(updates, 'targetPrice') && updates.targetPrice !== t.targetPrice
                ? createPersonalTargetOrigin(t.stockId, updates.targetPrice, 'thesis-form')
                : t.targetOrigin,
          }
        }
        return t
      })

      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  /**
   * Remove a thesis
   */
  const removeThesis = useCallback(
    async (thesisId) => {
      const updated = thesesRef.current.filter((t) => t.id !== thesisId)
      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  /**
   * Add review to thesis
   */
  const addReview = useCallback(
    async (thesisId, review) => {
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
            reviewHistory: [
              ...(t.reviewHistory || []),
              {
                ...review,
                timestamp: new Date().toISOString(),
              },
            ],
          }
        }
        return t
      })

      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  const addPillar = useCallback(
    async (thesisId, pillar) => {
      const newPillar = {
        ...DEFAULT_THESIS_PILLAR,
        id: `p-${Date.now()}`,
        lastChecked: todayStorageDate(),
        ...pillar,
      }
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            pillars: [...(t.pillars || []), newPillar],
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
          }
        }
        return t
      })
      const { saved, error } = commitTheses(updated)
      return { success: saved, pillar: newPillar, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  const updatePillar = useCallback(
    async (thesisId, pillarId, updates) => {
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
            pillars: (t.pillars || []).map((p) =>
              p.id === pillarId ? { ...p, ...updates, lastChecked: todayStorageDate() } : p
            ),
          }
        }
        return t
      })
      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  const addRisk = useCallback(
    async (thesisId, risk) => {
      const newRisk = {
        ...DEFAULT_THESIS_RISK,
        id: `r-${Date.now()}`,
        ...risk,
      }
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            risks: [...(t.risks || []), newRisk],
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
          }
        }
        return t
      })
      const { saved, error } = commitTheses(updated)
      return { success: saved, risk: newRisk, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  const toggleRisk = useCallback(
    async (thesisId, riskId) => {
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
            risks: (t.risks || []).map((r) =>
              r.id === riskId ? { ...r, triggered: !r.triggered } : r
            ),
          }
        }
        return t
      })
      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  const addUpdateLogEntry = useCallback(
    async (thesisId, entry) => {
      const logEntry = {
        date: todayStorageDate(),
        event: '',
        impact: 'neutral',
        pillarId: null,
        action: 'hold',
        note: '',
        ...entry,
      }
      const updated = thesesRef.current.map((t) => {
        if (t.id === thesisId) {
          return {
            ...t,
            updatedAt: nextStamp(Date.now(), t?.updatedAt),
            updateLog: [...(t.updateLog || []), logEntry],
          }
        }
        return t
      })
      const { saved, error } = commitTheses(updated)
      return { success: saved, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  /**
   * Apply one event review to all matching theses, including updates queued in
   * this same event turn. Storage IO stays outside React's replayable updater.
   * @param {{ event: any, snapshot?: any, reviewDate?: string }} payload
   * @returns {Promise<{ success: boolean, changes: { thesesUpdated: number, pillarsUpdated: number, logsAppended: number }, error?: string }>}
   */
  const applyEventReviewToTheses = useCallback(
    async (payload) => {
      const previous = thesesRef.current
      const result = computeThesisEventReviewPatch({
        theses: previous,
        event: payload?.event,
        snapshot: payload?.snapshot,
        reviewDate: payload?.reviewDate,
      })
      if (result.nextTheses === previous) return { success: true, changes: result.changes }
      const { saved, error } = commitTheses(result.nextTheses)
      return { success: saved, changes: result.changes, ...(error ? { error } : {}) }
    },
    [commitTheses]
  )

  /**
   * Get thesis for a specific stock using the single canonical picker (newest active).
   */
  const getThesisByStock = useCallback((stockId) => {
    return pickActiveThesisForStock(thesesRef.current, stockId) || undefined
  }, [])

  /**
   * Get all active theses
   */
  const activeTheses = useMemo(() => {
    return theses.filter((t) => t.status === 'active')
  }, [theses])

  /**
   * Get theses that need review (no review in 30 days)
   * @param {number} reviewThreshold - Days threshold for review (default: 30)
   */
  const getThesesNeedingReview = useCallback(
    (reviewThreshold = 30) => {
      const now = Date.now()
      const thresholdMs = reviewThreshold * 24 * 60 * 60 * 1000

      return activeTheses.filter((t) => {
        if (!t.reviewHistory || t.reviewHistory.length === 0) {
          return true
        }

        const lastReview = t.reviewHistory[t.reviewHistory.length - 1]
        const lastReviewTime = new Date(lastReview.timestamp).getTime()
        return lastReviewTime < now - thresholdMs
      })
    },
    [activeTheses]
  )

  /**
   * Check thesis invalidation signals
   */
  const checkInvalidationSignals = useCallback((thesis, marketData) => {
    const signals = []

    // Check price-based invalidation
    if (thesis.stopLossPercent && marketData.price) {
      const priceDrop = ((marketData.entryPrice - marketData.price) / marketData.entryPrice) * 100
      if (priceDrop >= thesis.stopLossPercent) {
        signals.push({
          type: 'price',
          message: `股價下跌 ${priceDrop.toFixed(1)}%，達到停損 ${thesis.stopLossPercent}%`,
          severity: 'high',
        })
      }
    }

    // Check target price
    if (thesis.targetPrice && marketData.price) {
      const upside = ((thesis.targetPrice - marketData.price) / marketData.price) * 100
      if (upside <= 5 && upside >= 0) {
        signals.push({
          type: 'target',
          message: `股價 ${marketData.price} 接近目標價 ${thesis.targetPrice}（上漲空間 ${upside.toFixed(1)}%）`,
          severity: 'medium',
        })
      }
    }

    return signals
  }, [])

  return {
    // State
    theses,
    loading,
    activeTheses,

    // Methods
    addThesis,
    updateThesis,
    removeThesis,
    addReview,
    getThesisByStock,
    getThesesNeedingReview,
    checkInvalidationSignals,

    // Scorecard methods
    addPillar,
    updatePillar,
    addRisk,
    toggleRisk,
    addUpdateLogEntry,

    // Charter P5 #2 / SA §6.12 — atomic event-review thesis writer.
    applyEventReviewToTheses,
  }
}

/**
 * Thesis Form Component Helper
 */
export const THESIS_FORM_FIELDS = {
  reason: {
    label: '我買進這檔是因為...',
    type: 'textarea',
    required: true,
    placeholder: '核心投資邏輯，例如：月營收連續成長、新產品放量...',
  },
  expectation: {
    label: '我預期...會發生',
    type: 'textarea',
    required: false,
    placeholder: '預期催化劑，例如：Q3 財報 EPS 成長 20%、新廠投產...',
  },
  invalidation: {
    label: '如果...發生，代表我錯了',
    type: 'textarea',
    required: true,
    placeholder: '破壞條件，例如：月營收轉負、毛利率下滑超過 5%...',
  },
  targetPrice: {
    label: '目標價',
    type: 'number',
    required: false,
    placeholder: '預設出場價位',
  },
  stopLossPercent: {
    label: '停損 (%)',
    type: 'number',
    required: false,
    placeholder: '願意承擔的最大虧損百分比',
  },
}

/**
 * Validate thesis form
 */
export function validateThesisForm(values) {
  const errors = {}

  if (!values.reason || values.reason.trim() === '') {
    errors.reason = '請填寫進場理由'
  }

  if (!values.invalidation || values.invalidation.trim() === '') {
    errors.invalidation = '請填寫破壞條件'
  }

  if (values.targetPrice && values.targetPrice <= 0) {
    errors.targetPrice = '目標價必須大於 0'
  }

  if (values.stopLossPercent && (values.stopLossPercent <= 0 || values.stopLossPercent > 50)) {
    errors.stopLossPercent = '停損必須在 0-50% 之間'
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  }
}

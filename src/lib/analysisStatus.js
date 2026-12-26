// @ts-check

import { parseNonNegativeCount } from './numericUtils.js'

export const ANALYSIS_STATUS = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  PARTIAL: 'partial',
  FAILED: 'failed',
})

const ALLOWED_STATUSES = new Set(Object.values(ANALYSIS_STATUS))

export function normalizeAnalysisStatus(value, fallback = ANALYSIS_STATUS.PENDING) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  return ALLOWED_STATUSES.has(trimmed) ? trimmed : fallback
}

function asString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function inferAnalysisStatus({
  aiInsight = null,
  aiError = null,
  stockSignalMeta = null,
} = {}) {
  const insightText = asString(aiInsight)
  const hasInsight = insightText.length > 0
  // safe-error-render: presence check only, never rendered to UI
  const hasError = Boolean(aiError && asString(aiError.message))

  if (!hasInsight && hasError) return ANALYSIS_STATUS.FAILED
  if (!hasInsight) return ANALYSIS_STATUS.PENDING

  const meta = stockSignalMeta && typeof stockSignalMeta === 'object' ? stockSignalMeta : null
  const contractEnabled = Boolean(meta?.contractEnabled)
  if (!contractEnabled) return ANALYSIS_STATUS.SUCCEEDED

  const targetCount = parseNonNegativeCount(meta?.targetCount) ?? 0
  const validCount = parseNonNegativeCount(meta?.validCount) ?? 0
  if (targetCount === 0) return ANALYSIS_STATUS.SUCCEEDED
  if (validCount === 0 && targetCount > 0) return ANALYSIS_STATUS.FAILED
  if (validCount < targetCount) return ANALYSIS_STATUS.PARTIAL
  return ANALYSIS_STATUS.SUCCEEDED
}

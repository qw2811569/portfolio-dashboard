// @ts-check
import {
  STOCK_SIGNAL_CONVICTION_GATE_STATUS,
  STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
  STOCK_SIGNAL_CONVICTION_TIERS,
  normalizeStockSignalConvictionTier,
} from './stockSignalContract.js'

export function buildStockSignalConvictionGateFields(rows = []) {
  const normalizedRows = (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    convictionTier: normalizeStockSignalConvictionTier(row?.convictionTier),
  }))
  const tieredRows = normalizedRows.filter((row) =>
    STOCK_SIGNAL_CONVICTION_TIERS.includes(row.convictionTier)
  )
  if (tieredRows.length === 0) return {}

  const convictionHighCount = tieredRows.filter((row) => row.convictionTier === 'high').length
  return {
    convictionHighCount,
    convictionGateLimit: STOCK_SIGNAL_CONVICTION_HIGH_LIMIT,
    convictionGateStatus:
      convictionHighCount > STOCK_SIGNAL_CONVICTION_HIGH_LIMIT
        ? STOCK_SIGNAL_CONVICTION_GATE_STATUS.TOO_MANY_HIGH
        : STOCK_SIGNAL_CONVICTION_GATE_STATUS.OK,
  }
}

export function stripStockSignalConvictionGateMeta(meta = {}) {
  const next = meta && typeof meta === 'object' && !Array.isArray(meta) ? { ...meta } : {}
  delete next.convictionHighCount
  delete next.convictionGateLimit
  delete next.convictionGateStatus
  return next
}

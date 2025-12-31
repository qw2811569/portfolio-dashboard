// Synthetic DC rows and response metadata for #1385; no prices or target prices.
import { completeFixture } from './chips-complete-day.js'
export const DAY = '2026-09-18' // 2026-09-18(Fri)
export const PRIOR = '2026-09-17' // 2026-09-17(Thu)
export function dayRow(code = '2330', day = DAY, isFallback = false) {
  return completeFixture(
    {
      code,
      inst: 1200,
      margin: -2,
      big: isFallback ? null : 1,
      verdict: '集中',
      tone: 'cta',
      status: 'ok',
      isFallback,
    },
    day
  )
}
export function dayPayload({
  awaiting = true,
  retryAfterSec = 600,
  older = true,
  unresolved = false,
  history = 'unknown',
} = {}) {
  const rows = [dayRow(), dayRow('2454', older ? PRIOR : DAY, true)]
  const rowDays = { 2330: DAY, 2454: older ? PRIOR : DAY }
  return {
    date: DAY,
    holdings: rows,
    focusSeries: null,
    sectorFlow: null,
    provenance: {
      status: unresolved ? 'degraded' : older ? 'fallback' : 'live',
      portfolioId: 'me',
      resolvedTradingDay: DAY,
      version: 'fixture-1385',
      coverage: { requested: unresolved ? 3 : 2, resolved: 2, unavailable: unresolved ? 1 : 0 },
    },
    meta: {
      snapshotDate: DAY,
      cacheHit: true,
      storage: { degraded: false },
      freshness: { status: 'fresh', asOf: DAY },
      sections: {
        holdings: {
          status: unresolved ? 'degraded' : 'resolved',
          historyStatus: history,
          dayCompleteness: {
            policyVersion: 1,
            rowDays,
            codes: unresolved
              ? { 2308: { terminal: 'unresolved', history, reason: 'no-dc-in-bounds' } }
              : {},
            ...(awaiting
              ? { awaiting: unresolved ? ['2454', '2308'] : ['2454'], retryAfterSec }
              : {}),
          },
        },
        sectorFlow: { tier: 'tier3', historyStatus: history },
        focus: { status: 'window-exhausted', historyStatus: history },
      },
    },
  }
}

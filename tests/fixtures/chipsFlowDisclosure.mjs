import { completeFixture } from './chips-complete-day.js'
// @ts-check
// Browser counterpart: tests/e2e/chipsVerdictTrack.spec.mjs (#1296 local fixture).
// Fixed UI boundary inputs, not market data or proof of producer calendar behavior.
export const REQUEST_DAY = '2026-06-10'
export function attempt(status = 'failed', day = REQUEST_DAY) {
  return {
    schemaVersion: 1,
    attemptId: `ui-${status}-${day}`,
    requestedTradingDay: day,
    attemptedAt: `${day}T10:00:00.000Z`,
    completedAt: `${day}T10:05:00.000Z`,
    status,
    isPartial: status === 'partial' ? true : ['unknown', 'failed'].includes(status) ? null : false,
    failedStage: status === 'failed' ? 'catalog' : null,
    errors: [],
    sources: {
      catalog: 'twse:t187ap03_L',
      close: 'finmind:TaiwanStockPrice',
      institutional: 'twse:T86',
    },
  }
}
export function disclosurePayload({
  status = 'failed',
  sectorDay = REQUEST_DAY,
  history = 'has-history',
  tier = 'tier2',
  overlay = 'ok',
  portfolioId = 'me',
  coverage = null,
  requestDay = REQUEST_DAY,
  coreDay = REQUEST_DAY,
  sourceStatus = tier === 'tier1' ? 'live' : tier === 'tier2' ? 'degraded' : 'window-exhausted',
  responseStatus = tier === 'tier2' ? 'degraded' : 'live',
} = {}) {
  const section = {
    tier,
    status: sourceStatus,
    resolvedTradingDay: tier === 'tier3' ? null : sectorDay,
    historyStatus: history,
    latestAttempt: status === 'unconfirmed' ? null : attempt(status, requestDay),
    latestAttemptStatus: status === 'unconfirmed' ? 'unknown' : status,
    buildResult: attempt('ok', sectorDay),
    portfolioOverlay: {
      status: overlay,
      unresolvedCodes: overlay === 'ok' ? [] : ['2330'],
      mappingSource: null,
      errors: [],
    },
    coverage,
  }
  return {
    date: requestDay,
    holdings:
      typeof coreDay === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(coreDay) &&
      Number.isFinite(Date.parse(`${coreDay}T00:00:00Z`))
        ? [
            completeFixture(
              {
                code: '2330',
                inst: 123,
                margin: -1,
                big: 2,
                status: 'ok',
                verdict: '集中',
                sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
              },
              coreDay
            ),
          ]
        : [],
    sectorFlow:
      tier === 'tier3'
        ? null
        : {
            resolvedTradingDay: sectorDay,
            rows: [
              { sectorCode: '24', sector: '半導體業', amt: 12, held: true },
              { sectorCode: '17', sector: '金融保險業', amt: -3, held: false },
            ],
            heldHero: { inflow: 1, total: 1 },
            provenance: section,
          },
    focusSeries: null,
    provenance: {
      status: responseStatus,
      portfolioId,
      resolvedTradingDay: coreDay,
      version: 'ui-disclosure-v1',
      coverage: { requested: 1, resolved: 1, unavailable: 0 },
    },
    meta: { snapshotDate: coreDay, bigAsOf: '2026-06-05', sections: { sectorFlow: section } },
  }
}

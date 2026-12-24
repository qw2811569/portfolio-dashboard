import { createSingletonStore } from './singleton-store.js'
import { writeSnapshotIfNotStale } from './snapshot-generation.js'
import { withStatisticEvidence } from './target-price-snapshot.js'
import { projectStoredTargetReportDates } from '../../src/lib/portfolioReadings.js'

const TARGET_PRICES_PREFIX = 'target-prices'

function normalizeCode(code) {
  const normalized = String(code || '').trim()
  if (!normalized) throw new Error('[target-prices-store] code is required')
  return normalized
}

export function getTargetPriceSnapshotKey(code) {
  return `${TARGET_PRICES_PREFIX}/${normalizeCode(code)}.json`
}

export const targetPricesStore = createSingletonStore({
  keyspaceId: 'target_prices.singleton',
  loggerPrefix: 'target-prices-store',
  envPrefix: 'TARGET_PRICES',
  access: 'private',
  bucketClass: 'private',
  contentType: 'application/json',
  cacheControl: 'no-store',
  format: 'json',
  readMethod: 'get',
  useCache: false,
  vercelKey: ({ code }) => getTargetPriceSnapshotKey(code),
})

export async function readTargetPriceSnapshot(code, options = {}) {
  const snapshot = await targetPricesStore.read({ code }, options)
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return snapshot
  return withStatisticEvidence({
    ...snapshot,
    ...(Array.isArray(snapshot.targets?.reports)
      ? {
          targets: {
            ...snapshot.targets,
            reports: projectStoredTargetReportDates(snapshot.targets.reports, true),
          },
        }
      : {}),
    ...(Array.isArray(snapshot.analystReports?.items)
      ? {
          analystReports: {
            ...snapshot.analystReports,
            items: projectStoredTargetReportDates(snapshot.analystReports.items, true),
          },
        }
      : {}),
  })
}

export async function writeTargetPriceSnapshot(code, payload, options = {}) {
  // Generation-guarded (CAS-at-boundary): an older refresh can never clobber a newer target-prices snapshot,
  // no matter which writer (VM worker materialization, cron, backfill) calls this.
  return writeSnapshotIfNotStale(targetPricesStore, { code }, payload, options)
}

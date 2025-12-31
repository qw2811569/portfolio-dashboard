// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageDataDir } from './local-data-root.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE = 'remote'
const PORTFOLIO_SNAPSHOTS_PRIMARY_FALLBACK = 'gcs'
const configuredPortfolioSnapshotsPrimary = String(
  process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS || ''
).trim()

if (
  PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  configuredPortfolioSnapshotsPrimary &&
  configuredPortfolioSnapshotsPrimary !== 'gcs'
) {
  console.warn(
    '[portfolio-snapshots-store] authoritySource=remote but STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS is explicitly set to a non-gcs backend - reads/writes use it (rollback/emergency mode); unset defaults to gcs'
  )
}

function normalizePortfolioId(portfolioId) {
  const normalized = String(portfolioId || '').trim()
  if (!normalized) throw new Error('portfolioId is required')
  if (normalized.includes('__') || normalized.endsWith('_')) {
    throw new Error(
      `[portfolio-snapshots-store] portfolioId cannot contain "__" or end with "_": ${normalized}`
    )
  }
  return normalized
}

function normalizeSnapshotDate(date) {
  const normalized = String(date || '').trim()
  if (!ISO_DATE_PATTERN.test(normalized)) {
    throw new Error('snapshot.date must be YYYY-MM-DD')
  }
  return normalized
}

function normalizeKey(key) {
  return String(key || '').trim()
}

function portfolioSnapshotsDataDir() {
  return resolveStorageDataDir('PORTFOLIO_SNAPSHOTS_DATA_DIR', 'portfolio-snapshots')
}

function resolvePortfolioSnapshotsDataPath(key = '') {
  return createFlatDataPathResolver(portfolioSnapshotsDataDir())(normalizeKey(key))
}

function assertPortfolioSnapshotPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('[portfolio-snapshots-store] payload must be an object')
  }
  normalizeSnapshotDate(payload.date)
}

export function getPortfolioSnapshotKey(portfolioId, date) {
  return `portfolios/${normalizePortfolioId(portfolioId)}/snapshots/${normalizeSnapshotDate(date)}.json`
}

export const portfolioSnapshotsStore = createHybridStore({
  keyspaceId: 'portfolio.snapshots',
  loggerPrefix: 'portfolio-snapshots-store',
  envPrefix: 'PORTFOLIO_SNAPSHOTS',
  storagePolicyFallback: PORTFOLIO_SNAPSHOTS_PRIMARY_FALLBACK,
  localPath: (key) => resolvePortfolioSnapshotsDataPath(key),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: PORTFOLIO_SNAPSHOTS_AUTHORITY_SOURCE,
  promoteOnFallback: true,
  assertPayload: assertPortfolioSnapshotPayload,
})

export async function writePortfolioSnapshotStore(portfolioId, date, payload, options = {}) {
  return portfolioSnapshotsStore.write(getPortfolioSnapshotKey(portfolioId, date), payload, options)
}

export async function readPortfolioSnapshotByKey(key, options = {}) {
  return portfolioSnapshotsStore.read(normalizeKey(key), options)
}

export async function readPortfolioSnapshotByKeyWithMeta(key, options = {}) {
  return portfolioSnapshotsStore.readWithMeta(normalizeKey(key), options)
}

export async function listPortfolioSnapshotKeys(portfolioId, options = {}) {
  const prefix = `portfolios/${normalizePortfolioId(portfolioId)}/snapshots/`
  const items = await portfolioSnapshotsStore.list(prefix, options)
  return items.map((item) => item.key)
}

export async function deletePortfolioSnapshot(portfolioId, date, options = {}) {
  return portfolioSnapshotsStore.delete(getPortfolioSnapshotKey(portfolioId, date), options)
}

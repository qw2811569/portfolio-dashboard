// @ts-check
/**
 * Host journal store for atomic/recoverable trade-undo operations (`trade_undo_ops`).
 *
 * Keys:
 *   - `active-<portfolioId>.json`: CAS-written active/latest undo op marker (`started` | `completed` | `blocked`)
 *   - `op-<portfolioId>-<operationId>.json`: per-operation checkpoint record
 *
 * Zero-side-effect invariant: importing or reading this module NEVER creates directories or files
 * when no undo operation has ever been initiated.
 */
import path from 'node:path'

import { createHybridStore } from './hybrid-store.js'
import { localOnly } from './local-authority.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

export const TRADE_UNDO_OPS_AUTHORITY_SOURCE = 'remote'
export const TRADE_UNDO_OPS_PRIMARY_FALLBACK = 'gcs'

const PORTFOLIO_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const OPERATION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/
const VALID_OP_STATUSES = new Set(['started', 'completed', 'blocked'])

/** @returns {string} */
export function resolveTradeUndoOpsDataDir() {
  return path.join(resolveStorageLocalDataDir(), 'trade-undo-ops')
}

/** @param {string} key @returns {string} */
function resolveUndoOpLocalPath(key = '') {
  const normalized = String(key || '').trim()
  return path.join(resolveTradeUndoOpsDataDir(), normalized.replace(/\//g, '__'))
}

/** @param {unknown} portfolioId @returns {string} */
export function assertValidUndoPortfolioId(portfolioId) {
  const pid = String(portfolioId || '').trim()
  if (!PORTFOLIO_ID_RE.test(pid)) {
    const error = new Error('Invalid portfolioId')
    // @ts-expect-error attach status/code
    error.status = 400
    // @ts-expect-error attach status/code
    error.code = 'invalid_portfolio_id'
    throw error
  }
  return pid
}

/** @param {unknown} operationId @returns {string} */
export function assertValidUndoOperationId(operationId) {
  const opId = String(operationId || '').trim()
  if (!OPERATION_ID_RE.test(opId)) {
    const error = new Error('Invalid operationId')
    // @ts-expect-error attach status/code
    error.status = 400
    // @ts-expect-error attach status/code
    error.code = 'invalid_operation_id'
    throw error
  }
  return opId
}

/** @param {string} portfolioId @returns {string} */
export function getActiveUndoOpKey(portfolioId) {
  return `active-${assertValidUndoPortfolioId(portfolioId)}.json`
}

/** @param {string} portfolioId @param {string} operationId @returns {string} */
export function getUndoOpRecordKey(portfolioId, operationId) {
  return `op-${assertValidUndoPortfolioId(portfolioId)}-${assertValidUndoOperationId(operationId)}.json`
}

/** @param {unknown} payload */
export function isValidUndoOpPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false
  const record = /** @type {Record<string, any>} */ (payload)
  if (record.schemaVersion !== 1) return false
  if (!PORTFOLIO_ID_RE.test(String(record.portfolioId || '').trim())) return false
  if (!OPERATION_ID_RE.test(String(record.operationId || '').trim())) return false
  if (!VALID_OP_STATUSES.has(String(record.status || '').trim())) return false
  if (!record.steps || typeof record.steps !== 'object' || Array.isArray(record.steps)) return false
  return true
}

/** @param {unknown} payload */
function assertValidUndoOpPayload(payload) {
  if (!isValidUndoOpPayload(payload)) {
    throw new Error('[trade-undo-ops-store] payload does not match schemaVersion=1 undo op shape')
  }
}

/**
 * Returns true when a real storage backend is configured for `trade_undo_ops`.
 * Pure mocked handler tests that configure neither SSD mode nor GCS/Blob credentials skip the
 * recovery journal lookup cleanly instead of crashing on a missing bucket name.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {boolean}
 */
export function isTradeUndoOpsStorageAvailable(env = process.env) {
  if (localOnly(env)) return true
  if (String(env.STORAGE_PRIMARY_TRADE_UNDO_OPS || '').trim() === 'local') return true
  if (String(env.GCS_BUCKET_PRIVATE || '').trim()) return true
  if (String(env.BLOB_READ_WRITE_TOKEN || '').trim()) return true
  return false
}

export const tradeUndoOpsStore = createHybridStore({
  keyspaceId: 'trade_undo_ops',
  loggerPrefix: 'trade-undo-ops-store',
  envPrefix: 'TRADE_UNDO_OPS',
  localPath: (key) => resolveUndoOpLocalPath(String(key || '').trim()),
  vercelKey: (key) => `trade-undo-ops/${String(key || '').trim()}`,
  gcsKey: (key) => `trade-undo-ops/${String(key || '').trim()}`,
  bucketClass: 'private',
  authoritySource: TRADE_UNDO_OPS_AUTHORITY_SOURCE,
  storagePolicyFallback: TRADE_UNDO_OPS_PRIMARY_FALLBACK,
  promoteOnFallback: false,
  assertPayload: assertValidUndoOpPayload,
})

/**
 * @param {string} portfolioId
 * @param {Record<string, any>} [options]
 */
export async function readActiveUndoOp(portfolioId, options = {}) {
  return tradeUndoOpsStore.read(getActiveUndoOpKey(portfolioId), options)
}

/**
 * @param {string} portfolioId
 * @param {Record<string, any>} [options]
 */
export async function readActiveUndoOpWithVersion(portfolioId, options = {}) {
  return tradeUndoOpsStore.readWithVersion(getActiveUndoOpKey(portfolioId), options)
}

/**
 * @param {string} portfolioId
 * @param {any} payload
 * @param {string | null} expectedVersionToken
 * @param {Record<string, any>} [options]
 */
export async function writeActiveUndoOpIfVersion(
  portfolioId,
  payload,
  expectedVersionToken,
  options = {}
) {
  assertValidUndoOpPayload(payload)
  return tradeUndoOpsStore.writeIfVersion(
    getActiveUndoOpKey(portfolioId),
    payload,
    expectedVersionToken,
    options
  )
}

/**
 * @param {string} portfolioId
 * @param {string} operationId
 * @param {Record<string, any>} [options]
 */
export async function readUndoOpRecord(portfolioId, operationId, options = {}) {
  return tradeUndoOpsStore.read(getUndoOpRecordKey(portfolioId, operationId), options)
}

/**
 * @param {string} portfolioId
 * @param {string} operationId
 * @param {any} payload
 * @param {Record<string, any>} [options]
 */
export async function writeUndoOpRecord(portfolioId, operationId, payload, options = {}) {
  assertValidUndoOpPayload(payload)
  return tradeUndoOpsStore.write(getUndoOpRecordKey(portfolioId, operationId), payload, options)
}

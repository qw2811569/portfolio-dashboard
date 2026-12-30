// @ts-check
/**
 * Shared per-portfolio serialization lock for holdings, portfolio lists, trade audit reads,
 * and host-coordinated trade undo / crash recovery.
 *
 * - Re-entrancy safe within the same async execution chain via `AsyncLocalStorage`.
 * - Zero-side-effect invariant: when `crossProcess` is false and no undo op/lock exists on disk,
 *   never creates `cron-locks/`.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { CRON_LOCK_INTERNAL, withLock } from './cron-lock.js'
import { localOnly } from './local-authority.js'
import { getActiveUndoOpKey, resolveTradeUndoOpsDataDir } from './trade-undo-ops-store.js'

const LOCK_TTL_MS = 120_000
const MAX_LOCK_RETRIES = 200
const LOCK_RETRY_DELAY_MS = 25

/** @type {Map<string, Promise<unknown>>} */
const queueByPortfolio = new Map()
/** @type {AsyncLocalStorage<Set<string>>} */
const heldLocks = new AsyncLocalStorage()

/** @param {string} portfolioId @returns {string} */
function normalizePid(portfolioId) {
  return String(portfolioId || '').trim() || 'me'
}

/** @param {string} portfolioId @returns {string} */
function lockNameForPortfolio(portfolioId) {
  const safe = normalizePid(portfolioId).replace(/[^A-Za-z0-9_-]/g, '_')
  return `portfolio-undo-${safe}`
}

/** @param {string} portfolioId @returns {boolean} */
function shouldUseCrossProcessLock(portfolioId, crossProcess) {
  if (!localOnly()) return false
  if (crossProcess) return true
  const activeFile = path.join(resolveTradeUndoOpsDataDir(), getActiveUndoOpKey(portfolioId))
  if (existsSync(activeFile)) return true
  const lockFile = CRON_LOCK_INTERNAL.lockPath(lockNameForPortfolio(portfolioId))
  return existsSync(lockFile)
}

/**
 * @template T
 * @param {string} name
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function runWithCrossProcessLock(name, work) {
  for (let retry = 0; ; retry += 1) {
    try {
      return await withLock(name, { ttlMs: LOCK_TTL_MS }, work)
    } catch (error) {
      if (error?.code !== 'ELOCKED') throw error
      if (retry >= MAX_LOCK_RETRIES) {
        throw Object.assign(new Error('Portfolio undo lock busy', { cause: error }), {
          code: 'EPORTFOLIOLOCK',
          status: 503,
        })
      }
      await delay(LOCK_RETRY_DELAY_MS)
    }
  }
}

/**
 * Serialize async operations targeting the same portfolio across holdings, lists, and undo.
 * @template T
 * @param {string} portfolioId
 * @param {() => Promise<T>} work
 * @param {{ crossProcess?: boolean }} [options]
 * @returns {Promise<T>}
 */
export async function withPortfolioUndoLock(portfolioId, work, { crossProcess = false } = {}) {
  const pid = normalizePid(portfolioId)
  const currentHeld = heldLocks.getStore()
  if (currentHeld?.has(pid)) {
    return work()
  }

  const useCrossProcess = shouldUseCrossProcessLock(pid, crossProcess)
  const previous = queueByPortfolio.get(pid) || Promise.resolve()
  const run = async () => {
    const nextHeld = new Set(currentHeld || [])
    nextHeld.add(pid)
    const execute = () => heldLocks.run(nextHeld, work)
    if (useCrossProcess) {
      return runWithCrossProcessLock(lockNameForPortfolio(pid), execute)
    }
    return execute()
  }

  const next = previous.catch(() => {}).then(run)
  const settled = next
    .catch(() => {})
    .finally(() => {
      if (queueByPortfolio.get(pid) === settled) {
        queueByPortfolio.delete(pid)
      }
    })
  queueByPortfolio.set(pid, settled)
  return next
}

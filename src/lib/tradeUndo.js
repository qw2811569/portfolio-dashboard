// @ts-check
/**
 * Browser client coordinator for host-driven last-batch trade undo.
 *
 * Guarantees:
 * - Cancels pending holdings & lists saves and waits for in-flight saves before calling host.
 * - Sends ONLY identifiers and expected versions — never computed holdings.
 * - Adopts authoritative host holdings & lists ONLY into the originating portfolio; never writes
 *   into a newly switched portfolio's React state or storage.
 * - Reports `uncertain` (never "not undone" or "undone") on timeout / network loss / ambiguous 5xx,
 *   keeping `operationId` so the user can query the authoritative outcome.
 */
import { API_ENDPOINTS, buildApiUrl } from './apiEndpoints.js'
import { adoptAuthoritativeHoldings, cancelPendingHoldingsSaveAndWait } from './holdingsSync.js'
import {
  adoptAuthoritativeMeLists,
  cancelPendingPortfolioListsSyncAndWait,
} from './portfolioListsSync.js'
import { removeCachedAuditBatch } from './tradeAuditCache.js'

export * from './tradeUndoLogic.js'

export const TRADE_UNDO_REQUEST_TIMEOUT_MS = 15_000

const UNDO_CURATED_MESSAGES = Object.freeze({
  version_conflict: '主機上的持股或日誌版本已變更（可能另一台或舊分頁剛寫過），請重新開啟預覽。',
  version_required: '缺少預覽版本資訊，請重新開啟預覽。',
  batch_mismatch: '最新批次已經不是你預覽的那一批，請重新開啟預覽。',
  already_undone: '這一批已經復原過了。',
  newer_batch_in_audit: '後台已經有更新的一批成交，請先重新同步日誌再確認。',
  missing_audit: '這一批沒有存到套用前的持股。',
  holdings_mismatch:
    '現在的持股和這批套用後不一樣（可能中間改過成本、記過別批，或另一台寫過），不能直接復原。',
  duplicate_holding_code: '這一檔有兩列，沒辦法自動復原。',
  invalid_holdings_snapshot: '持股快照格式不完整，暫時沒辦法自動復原。',
  host_undo_me_only: '這個組合的持股和日誌只留在本機，無法由主機復原。',
  undo_recovery_blocked: '上一筆復原中斷且無法自動接續，主機已先擋住新的寫入。',
  holdings_diverged_during_recovery: '復原中斷期間持股已變動，無法自動接續，主機已先擋住新的寫入。',
  lists_diverged_during_recovery:
    '復原中斷期間出現更新的批次，無法自動接續，主機已先擋住新的寫入。',
  lists_batch_missing_during_recovery:
    '復原中斷期間找不到原本的批次，無法自動接續，已先擋住新的寫入。',
  undo_backup_failed: '復原前備份持股失敗，尚未修改資料。',
  no_batch: '目前沒有可復原的批次紀錄。',
  invalid_operation_id: '操作識別無效，請重新開啟預覽。',
  missing_batch_logged_at: '缺少批次識別，請重新開啟預覽。',
})

const DETERMINISTIC_REJECT_CODES = new Set([
  'version_conflict',
  'version_required',
  'batch_mismatch',
  'already_undone',
  'newer_batch_in_audit',
  'missing_audit',
  'holdings_mismatch',
  'duplicate_holding_code',
  'invalid_holdings_snapshot',
  'host_undo_me_only',
  'undo_recovery_blocked',
  'holdings_diverged_during_recovery',
  'lists_diverged_during_recovery',
  'lists_batch_missing_during_recovery',
  'undo_backup_failed',
  'no_batch',
  'invalid_operation_id',
  'missing_batch_logged_at',
])

export const UNCERTAIN_UNDO_MESSAGE =
  '連線中斷或逾時，還不確定有沒有復原。請按「查詢復原結果」確認，不要重複記成交。'

/**
 * Curated zh-TW message resolver (never renders raw server/network error strings).
 * @param {string} code
 * @param {string} [fallback]
 * @returns {string}
 */
export function resolveUndoStatusMessage(
  code,
  fallback = '目前無法復原這一批，請重新整理後再試。'
) {
  const key = String(code || '').trim()
  if (key && Object.hasOwn(UNDO_CURATED_MESSAGES, key)) {
    return UNDO_CURATED_MESSAGES[key]
  }
  return fallback
}

/** @returns {string} */
export function generateUndoOperationId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `undo-${globalThis.crypto.randomUUID()}`
  }
  const stamp = Date.now().toString(36)
  const rand = Math.random().toString(36).slice(2, 12)
  return `undo-${stamp}-${rand}`
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 */
async function fetchJsonWithTimeout(fetchImpl, url, init, timeoutMs) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  try {
    const reqPromise = fetchImpl(url, {
      ...init,
      ...(controller ? { signal: controller.signal } : {}),
    })
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort()
        reject(new Error('undo-request-timeout'))
      }, timeoutMs)
    })
    const response = /** @type {Response} */ (await Promise.race([reqPromise, timeoutPromise]))
    const payload = await response.json().catch(() => null)
    return { response, payload }
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

/**
 * Fetch host-computed undo preview for the latest batch.
 * @param {{
 *   portfolioId: string,
 *   viewMode?: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 * }} args
 */
export async function fetchHostTradeUndoPreview({
  portfolioId,
  viewMode = 'retail',
  fetchImpl = globalThis.fetch,
  timeoutMs = TRADE_UNDO_REQUEST_TIMEOUT_MS,
}) {
  const pid = String(portfolioId || '').trim()
  if (!pid || typeof fetchImpl !== 'function') {
    return { ok: false, code: 'unavailable', message: '目前無法連線到主機。' }
  }
  const url = buildApiUrl(API_ENDPOINTS.TRADE_UNDO, {
    action: 'preview',
    portfolioId: pid,
    ...(viewMode === 'insider-compressed' ? { viewMode } : {}),
  })
  try {
    const { response, payload } = await fetchJsonWithTimeout(fetchImpl, url, {}, timeoutMs)
    if (!response?.ok || !payload?.ok) {
      const code = String(payload?.code || '').trim()
      return {
        ok: false,
        code: code || 'preview_failed',
        message: resolveUndoStatusMessage(code, '目前讀不到復原預覽，請稍後再試。'),
      }
    }
    return {
      ok: true,
      ...payload,
    }
  } catch {
    return {
      ok: false,
      code: 'network_error',
      message: '連線中斷，目前讀不到復原預覽，請稍後再試。',
    }
  }
}

/**
 * Adopt authoritative completed undo result strictly into `targetPortfolioId`.
 * Updates React state ONLY if `getActivePortfolioId() === targetPortfolioId` (B02).
 * @param {{
 *   targetPortfolioId: string,
 *   payload: any,
 *   batchLoggedAt?: string,
 *   getActivePortfolioId?: () => string,
 *   setHoldings?: ((next: any[]) => void) | null,
 *   setTradeLog?: ((next: any[]) => void) | null,
 *   storage?: Storage | null,
 * }} args
 */
function applyCompletedUndoResult({
  targetPortfolioId,
  payload,
  batchLoggedAt = '',
  getActivePortfolioId = () => targetPortfolioId,
  setHoldings = null,
  setTradeLog = null,
  storage = null,
}) {
  const undoneStamp = String(payload?.undoneLoggedAt || batchLoggedAt || '').trim()
  if (undoneStamp) {
    removeCachedAuditBatch(targetPortfolioId, undoneStamp)
  }
  const isTargetActive = () => getActivePortfolioId() === targetPortfolioId
  let updatedUi = false

  if (payload?.aggregateOnly !== true) {
    if (Array.isArray(payload?.holdings)) {
      const hRes = adoptAuthoritativeHoldings(targetPortfolioId, {
        holdings: payload.holdings,
        version: payload.holdingsVersion ?? null,
        storage,
      })
      if (hRes?.updatedUi) {
        updatedUi = true
      } else if (
        !hRes?.updatedUi &&
        !storage &&
        isTargetActive() &&
        typeof setHoldings === 'function'
      ) {
        setHoldings(payload.holdings)
        updatedUi = true
      }
    }
    if (payload?.lists && typeof payload.lists === 'object') {
      const lRes = adoptAuthoritativeMeLists(payload.lists, {
        version: payload.listsVersion ?? null,
        storage,
        isPortfolioActive: isTargetActive,
        setTradeLog,
      })
      if (lRes?.updatedUi) updatedUi = true
    }
  }

  return { updatedUi, undoneLoggedAt: undoneStamp }
}

/**
 * Execute host-coordinated last-batch trade undo.
 * Cancels pending saves first, waits for in-flight saves, sends ONLY identifiers & versions,
 * and handles completed / rejected / uncertain outcomes honestly.
 *
 * @param {{
 *   portfolioId: string,
 *   batchLoggedAt: string,
 *   operationId: string,
 *   expectedHoldingsVersion: string | null,
 *   expectedListsVersion: string | null,
 *   disclaimerAckedAt?: string,
 *   viewMode?: string,
 *   getActivePortfolioId?: () => string,
 *   setHoldings?: ((next: any[]) => void) | null,
 *   setTradeLog?: ((next: any[]) => void) | null,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage | null,
 *   timeoutMs?: number,
 * }} args
 */
export async function executeHostTradeBatchUndo({
  portfolioId,
  batchLoggedAt,
  operationId,
  expectedHoldingsVersion,
  expectedListsVersion,
  disclaimerAckedAt = '',
  viewMode = 'retail',
  getActivePortfolioId = () => portfolioId,
  setHoldings = null,
  setTradeLog = null,
  fetchImpl = globalThis.fetch,
  storage = null,
  timeoutMs = TRADE_UNDO_REQUEST_TIMEOUT_MS,
}) {
  const targetPid = String(portfolioId || '').trim()
  const opId = String(operationId || '').trim() || generateUndoOperationId()
  if (!targetPid) {
    return {
      outcome: 'rejected',
      code: 'missing_portfolio',
      operationId: opId,
      message: '不知道要復原哪個組合。',
    }
  }
  if (typeof fetchImpl !== 'function') {
    return {
      outcome: 'uncertain',
      code: 'no_fetch',
      operationId: opId,
      message: UNCERTAIN_UNDO_MESSAGE,
    }
  }

  // B01: stop pending debounced writes and wait for any in-flight save before submitting undo.
  await cancelPendingHoldingsSaveAndWait(targetPid)
  await cancelPendingPortfolioListsSyncAndWait(targetPid)

  try {
    const { response, payload } = await fetchJsonWithTimeout(
      fetchImpl,
      API_ENDPOINTS.TRADE_UNDO,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'execute',
          portfolioId: targetPid,
          batchLoggedAt,
          operationId: opId,
          expectedHoldingsVersion,
          expectedListsVersion,
          ...(disclaimerAckedAt ? { disclaimerAckedAt } : {}),
          ...(viewMode === 'insider-compressed' ? { viewMode } : {}),
        }),
      },
      timeoutMs
    )

    if (response?.ok && payload?.ok === true && payload?.status === 'completed') {
      const applied = applyCompletedUndoResult({
        targetPortfolioId: targetPid,
        payload,
        batchLoggedAt,
        getActivePortfolioId,
        setHoldings,
        setTradeLog,
        storage,
      })
      return {
        outcome: 'completed',
        operationId: opId,
        replayed: payload.replayed === true,
        aggregateOnly: payload.aggregateOnly === true,
        summary: payload.summary || null,
        undoneLoggedAt: applied.undoneLoggedAt,
        updatedUi: applied.updatedUi,
      }
    }

    const code = String(payload?.code || '').trim()
    if (response && response.status >= 400 && response.status < 500 && code) {
      return {
        outcome: 'rejected',
        code,
        operationId: opId,
        message: resolveUndoStatusMessage(code),
      }
    }
    if (code && DETERMINISTIC_REJECT_CODES.has(code)) {
      return {
        outcome: 'rejected',
        code,
        operationId: opId,
        message: resolveUndoStatusMessage(code),
      }
    }

    // Ambiguous 5xx or malformed response: never claim undone or not-undone.
    return {
      outcome: 'uncertain',
      code: code || 'ambiguous_response',
      operationId: opId,
      message: UNCERTAIN_UNDO_MESSAGE,
    }
  } catch {
    return {
      outcome: 'uncertain',
      code: 'network_or_timeout',
      operationId: opId,
      message: UNCERTAIN_UNDO_MESSAGE,
    }
  }
}

/**
 * Query the authoritative status of a previously submitted undo `operationId`.
 * If completed, adopts the authoritative host state into `targetPortfolioId`.
 * @param {{
 *   portfolioId: string,
 *   operationId: string,
 *   batchLoggedAt?: string,
 *   viewMode?: string,
 *   getActivePortfolioId?: () => string,
 *   setHoldings?: ((next: any[]) => void) | null,
 *   setTradeLog?: ((next: any[]) => void) | null,
 *   fetchImpl?: typeof fetch,
 *   storage?: Storage | null,
 *   timeoutMs?: number,
 * }} args
 */
export async function queryHostTradeUndoStatus({
  portfolioId,
  operationId,
  batchLoggedAt = '',
  viewMode = 'retail',
  getActivePortfolioId = () => portfolioId,
  setHoldings = null,
  setTradeLog = null,
  fetchImpl = globalThis.fetch,
  storage = null,
  timeoutMs = TRADE_UNDO_REQUEST_TIMEOUT_MS,
}) {
  const targetPid = String(portfolioId || '').trim()
  const opId = String(operationId || '').trim()
  if (!targetPid || !opId || typeof fetchImpl !== 'function') {
    return { outcome: 'uncertain', operationId: opId, message: UNCERTAIN_UNDO_MESSAGE }
  }
  const url = buildApiUrl(API_ENDPOINTS.TRADE_UNDO, {
    action: 'status',
    portfolioId: targetPid,
    operationId: opId,
    ...(viewMode === 'insider-compressed' ? { viewMode } : {}),
  })
  try {
    const { response, payload } = await fetchJsonWithTimeout(fetchImpl, url, {}, timeoutMs)
    if (response?.ok && payload?.status === 'completed') {
      const applied = applyCompletedUndoResult({
        targetPortfolioId: targetPid,
        payload,
        batchLoggedAt,
        getActivePortfolioId,
        setHoldings,
        setTradeLog,
        storage,
      })
      return {
        outcome: 'completed',
        operationId: opId,
        aggregateOnly: payload.aggregateOnly === true,
        summary: payload.summary || null,
        undoneLoggedAt: applied.undoneLoggedAt,
        updatedUi: applied.updatedUi,
      }
    }
    if (response?.ok && payload?.status === 'not_found') {
      return {
        outcome: 'not_found',
        operationId: opId,
        message: '主機沒有收到這次復原操作，這一批沒有復原。',
      }
    }
    if (payload?.status === 'blocked') {
      const code = String(payload.code || 'undo_recovery_blocked').trim()
      return {
        outcome: 'blocked',
        operationId: opId,
        code,
        message: resolveUndoStatusMessage(code),
      }
    }
    return {
      outcome: 'uncertain',
      operationId: opId,
      message: UNCERTAIN_UNDO_MESSAGE,
    }
  } catch {
    return {
      outcome: 'uncertain',
      operationId: opId,
      message: UNCERTAIN_UNDO_MESSAGE,
    }
  }
}

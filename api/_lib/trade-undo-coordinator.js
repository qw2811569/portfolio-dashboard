// @ts-check
/**
 * Host-coordinated, crash-recoverable atomic-style undo for the latest trade batch.
 *
 * All reads/writes for a portfolio's holdings, lists/tradeLog, and undo journal serialize
 * under `withPortfolioUndoLock(portfolioId)`.
 *
 * Steps:
 *   0. Reconcile any incomplete active op; replay completed op for same `operationId`.
 *   1. Validate versions, latest batch, audit match, duplicate-free snapshots, exact holdings match.
 *   2. Persist `status: 'started'` journal (`op-<pid>-<opId>.json` + CAS `active-<pid>.json`).
 *   3. Create pre-write holdings backup (+ daily lists backup if absent) -> `backupDone`.
 *   4. CAS-write `holdings.json` (skip if signature already equals target) -> `holdingsDone`.
 *   5. CAS-write `portfolio-lists/<pid>.json` marking `undoneAt` (skip if already marked) -> `listsDone`.
 *   6. Append deterministic `trade.undo` audit line (dedup-safe via `operationId`) -> `auditDone`.
 *   7. Persist `status: 'completed'` to both `op-<pid>-<opId>.json` and `active-<pid>.json`.
 */
import {
  LEGACY_HOLDINGS_KEY,
  backupHoldingsBeforeWrite,
  hasHoldingsBackupForPortfolio,
  isHoldingsRemoteAuthorityMisconfigured,
  readBrainObjectWithMeta,
  writePortfolioHoldingsIfVersion,
} from './brain-store.js'
import {
  getPortfolioListsKey,
  portfolioListsStore,
  writePortfolioListsBackup,
  writePortfolioListsIfVersion,
} from './portfolio-lists-store.js'
import { withPortfolioUndoLock } from './portfolio-undo-lock.js'
import { appendTradeAuditEntry, readTradeAuditEntries } from './trade-audit.js'
import {
  assertValidUndoOperationId,
  assertValidUndoPortfolioId,
  isTradeUndoOpsStorageAvailable,
  readActiveUndoOp,
  readActiveUndoOpWithVersion,
  readUndoOpRecord,
  writeActiveUndoOpIfVersion,
  writeUndoOpRecord,
} from './trade-undo-ops-store.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'
import {
  EMPTY_PORTFOLIO_LISTS,
  isValidPortfolioListsShape,
} from '../../src/lib/portfolioListsMerge.js'
import {
  computeHoldingsUndoSignature,
  evaluateLatestBatchUndo,
  isUndoneTradeEntry,
  isValidIsoTimestamp,
  markTradeBatchUndone,
  redactUndoPayloadForAggregateOnly,
} from '../../src/lib/tradeUndoLogic.js'

const OWNER_PORTFOLIO_ID = 'me'
const UNDO_AUDIT_READ_LIMIT = 240

export class TradeUndoValidationError extends Error {
  /** @param {string} message @param {string} [code] @param {number} [status] */
  constructor(message, code = 'invalid_undo_request', status = 400) {
    super(message)
    this.name = 'TradeUndoValidationError'
    this.code = code
    this.status = status
  }
}

export class TradeUndoRejectedError extends Error {
  /** @param {string} message @param {string} [code] @param {number} [status] */
  constructor(message, code = 'undo_rejected', status = 409) {
    super(message)
    this.name = 'TradeUndoRejectedError'
    this.code = code
    this.status = status
  }
}

export class TradeUndoBlockedError extends Error {
  /** @param {string} message @param {string} [code] @param {number} [status] */
  constructor(message, code = 'undo_recovery_blocked', status = 503) {
    super(message)
    this.name = 'TradeUndoBlockedError'
    this.code = code
    this.status = status
  }
}

/** @param {unknown} value @returns {string | null} */
function toOpaqueVersion(value) {
  return value == null ? null : String(value)
}

/** @param {string} step @param {string | null} failAtStep */
function maybeInjectCrash(step, failAtStep) {
  if (failAtStep && failAtStep === step) {
    const error = new Error(`[trade-undo-test] injected crash at ${step}`)
    // @ts-expect-error tag test crash error
    error.code = 'TEST_CRASH_INJECTED'
    // @ts-expect-error tag test crash error
    error.injectedStep = step
    throw error
  }
}

/** @param {any} record */
function getHoldingsArrayFromPayload(record) {
  if (Array.isArray(record)) return record
  if (Array.isArray(record?.holdings)) return record.holdings
  return record == null ? [] : null
}

/** @param {any} previousResult @param {string} portfolioId */
async function readCurrentHoldingsSnapshot(portfolioId) {
  if (isHoldingsRemoteAuthorityMisconfigured()) {
    throw new TradeUndoBlockedError(
      '持股主存設定不一致，暫停復原以免覆蓋資料。',
      'holdings_authority_misconfigured',
      503
    )
  }
  const previousResult = await readBrainObjectWithMeta(LEGACY_HOLDINGS_KEY, {
    includeSidecarOnMiss: true,
  })
  const meta = previousResult?.meta || {}
  if (meta.degraded === true || meta.writable === false) {
    throw new TradeUndoBlockedError(
      '主機持股暫時無法安全讀取，暫不執行復原。',
      'holdings_storage_unavailable',
      503
    )
  }
  if (previousResult?.payload == null && meta.source === 'local') {
    const hasBackup = await hasHoldingsBackupForPortfolio(portfolioId)
    if (hasBackup) {
      throw new TradeUndoBlockedError(
        '主機持股檔不見但有備份，先擋住復原以免覆蓋資料。',
        'holdings_file_missing_with_backup',
        503
      )
    }
  }
  const holdings = getHoldingsArrayFromPayload(previousResult?.payload)
  if (!Array.isArray(holdings)) {
    throw new TradeUndoBlockedError(
      '主機持股格式異常，無法安全復原。',
      'holdings_payload_invalid',
      503
    )
  }
  return {
    holdings,
    version: toOpaqueVersion(meta.remoteGeneration),
    rawResult: previousResult,
  }
}

/** @param {string} portfolioId */
async function readCurrentListsSnapshot(portfolioId) {
  const key = getPortfolioListsKey(portfolioId)
  const current = await portfolioListsStore.readWithVersion(key)
  if (current == null) {
    return {
      lists: EMPTY_PORTFOLIO_LISTS,
      version: null,
      exists: false,
    }
  }
  if (!isValidPortfolioListsShape(current.payload)) {
    throw new TradeUndoBlockedError(
      '主機交易日誌格式異常，無法安全復原。',
      'portfolio_lists_corrupt_shape',
      503
    )
  }
  return {
    lists: current.payload,
    version: toOpaqueVersion(current.versionToken),
    exists: true,
  }
}

/**
 * Persist updated op record and update `active-<pid>.json` marker safely.
 * @param {any} op
 * @param {string | null} activeVersionToken
 */
async function persistOpAndActive(op, activeVersionToken) {
  const pid = op.portfolioId
  await writeUndoOpRecord(pid, op.operationId, op)
  const writeRes = await writeActiveUndoOpIfVersion(pid, op, activeVersionToken)
  return toOpaqueVersion(writeRes?.versionToken)
}

/**
 * Mark an operation blocked on both per-op and active records before failing closed.
 * @param {any} op
 * @param {string | null} activeVersionToken
 * @param {string} reasonCode
 * @param {string} message
 */
async function markOperationBlocked(op, activeVersionToken, reasonCode, message) {
  const blockedAt = new Date().toISOString()
  const blockedOp = {
    ...op,
    status: 'blocked',
    blockedCode: reasonCode,
    blockedReason: message,
    updatedAt: blockedAt,
  }
  try {
    await persistOpAndActive(blockedOp, activeVersionToken)
  } catch {
    // Still throw blocked error even if persisting the marker fails.
  }
  throw new TradeUndoBlockedError(message, reasonCode, 503)
}

/**
 * Advance a `started` undo op through backup -> holdings -> lists -> audit -> completed.
 * Every step is strictly idempotent and crash-safe.
 *
 * @param {any} initialOp
 * @param {{ activeVersionToken?: string | null, failAtStep?: string | null, now?: Date }} [options]
 */
export async function advanceUndoOperation(
  initialOp,
  { activeVersionToken = null, failAtStep = null, now = new Date() } = {}
) {
  let op = {
    ...initialOp,
    steps: { ...initialOp.steps },
  }
  let currentActiveVersion = activeVersionToken
  const pid = op.portfolioId
  const nowDate = now instanceof Date ? now : new Date(now)
  const nowIso = Number.isNaN(nowDate.getTime()) ? new Date().toISOString() : nowDate.toISOString()

  if (op.status === 'blocked') {
    throw new TradeUndoBlockedError(
      op.blockedReason || '上一筆復原中斷且無法自動接續，已先擋住新的寫入。',
      op.blockedCode || 'undo_recovery_blocked',
      503
    )
  }
  if (op.status === 'completed') {
    return { op, activeVersionToken: currentActiveVersion }
  }

  // Step 3: Pre-write backups (holdings exclusive backup + once-per-day lists backup)
  if (!op.steps.backupDone) {
    const backupResult = await backupHoldingsBeforeWrite({
      portfolioId: pid,
      previousHoldings: op.previousHoldings,
      nextHoldings: op.targetHoldings,
      now: nowDate,
    })
    if (
      backupResult?.ok === false ||
      (Array.isArray(backupResult?.remoteErrors) && backupResult.remoteErrors.length > 0)
    ) {
      throw new TradeUndoBlockedError(
        '復原前備份持股失敗，尚未修改資料。',
        'undo_backup_failed',
        503
      )
    }

    const currentLists = await readCurrentListsSnapshot(pid)
    if (currentLists.exists) {
      const dayKey = `backup-${pid}-daily-${formatTaipeiDate(nowDate)}.json`
      const existingDaily = await portfolioListsStore.read(dayKey)
      if (existingDaily == null) {
        await writePortfolioListsBackup(dayKey, currentLists.lists)
      }
    }

    op = {
      ...op,
      backupKey: backupResult?.key || null,
      steps: { ...op.steps, backupDone: true },
      updatedAt: nowIso,
    }
    currentActiveVersion = await persistOpAndActive(op, currentActiveVersion)
    maybeInjectCrash('after-backup', failAtStep)
  }

  // Step 4: Holdings CAS write (idempotent via exact signature comparison)
  if (!op.steps.holdingsDone) {
    const currentHoldingsSnap = await readCurrentHoldingsSnapshot(pid)
    const currentSig = computeHoldingsUndoSignature(currentHoldingsSnap.holdings)
    let nextHoldingsVersion = currentHoldingsSnap.version

    if (currentSig === op.targetHoldingsSignature) {
      // Holdings already transitioned to target before a prior crash.
      nextHoldingsVersion = currentHoldingsSnap.version
    } else if (currentHoldingsSnap.version === op.expectedHoldingsVersion) {
      const writeRes = await writePortfolioHoldingsIfVersion(
        op.targetHoldings,
        op.expectedHoldingsVersion
      )
      nextHoldingsVersion = toOpaqueVersion(writeRes?.versionToken)
      if (nextHoldingsVersion == null) {
        throw new TradeUndoBlockedError(
          '持股寫入沒有回傳新版本。',
          'undo_holdings_write_failed',
          503
        )
      }
      maybeInjectCrash('after-holdings-write', failAtStep)
    } else {
      await markOperationBlocked(
        op,
        currentActiveVersion,
        'holdings_diverged_during_recovery',
        '復原中斷期間持股已變動，無法自動接續，已先擋住新的寫入以免覆蓋資料。'
      )
    }

    op = {
      ...op,
      holdingsVersionAfter: nextHoldingsVersion,
      steps: { ...op.steps, holdingsDone: true },
      updatedAt: nowIso,
    }
    currentActiveVersion = await persistOpAndActive(op, currentActiveVersion)
    maybeInjectCrash('after-holdings-checkpoint', failAtStep)
  }

  // Step 5: Lists CAS write marking batch undone (never deletes rows or mutates tradeKey)
  if (!op.steps.listsDone) {
    const currentListsSnap = await readCurrentListsSnapshot(pid)
    const targetEntries = currentListsSnap.lists.tradeLog.filter(
      (entry) => String(entry?.loggedAt || '').trim() === op.batchLoggedAt
    )

    let nextListsVersion = currentListsSnap.version
    let nextLists = currentListsSnap.lists

    if (targetEntries.length === 0) {
      await markOperationBlocked(
        op,
        currentActiveVersion,
        'lists_batch_missing_during_recovery',
        '復原中斷期間找不到要標記的批次，無法自動接續，已先擋住新的寫入。'
      )
    }

    const allMarkedUndone = targetEntries.every(isUndoneTradeEntry)
    if (allMarkedUndone) {
      nextListsVersion = currentListsSnap.version
      nextLists = currentListsSnap.lists
    } else {
      const batchEpoch = Date.parse(op.batchLoggedAt)
      const hasNewerBatch = currentListsSnap.lists.tradeLog.some((entry) => {
        const stamp = String(entry?.loggedAt || '').trim()
        const epoch = Date.parse(stamp)
        return Number.isFinite(epoch) && Number.isFinite(batchEpoch) && epoch > batchEpoch
      })
      if (hasNewerBatch) {
        await markOperationBlocked(
          op,
          currentActiveVersion,
          'lists_diverged_during_recovery',
          '復原中斷期間出現更新的交易批次，無法自動接續，已先擋住新的寫入。'
        )
      }

      const nextTradeLog = markTradeBatchUndone(
        currentListsSnap.lists.tradeLog,
        op.batchLoggedAt,
        op.undoneAt,
        op.operationId
      )
      nextLists = {
        ...currentListsSnap.lists,
        tradeLog: nextTradeLog,
      }
      const writeRes = await writePortfolioListsIfVersion(pid, nextLists, currentListsSnap.version)
      nextListsVersion = toOpaqueVersion(writeRes?.versionToken)
      maybeInjectCrash('after-lists-write', failAtStep)
    }

    op = {
      ...op,
      listsVersionAfter: nextListsVersion,
      steps: { ...op.steps, listsDone: true },
      updatedAt: nowIso,
    }
    currentActiveVersion = await persistOpAndActive(op, currentActiveVersion)
    maybeInjectCrash('after-lists-checkpoint', failAtStep)
  }

  // Step 6: Append deterministic `trade.undo` audit line (dedup-safe via operationId)
  if (!op.steps.auditDone) {
    const auditRes = await appendTradeAuditEntry(op.auditPayload, {
      authenticatedUserId: op.authenticatedUserId || '',
    })
    maybeInjectCrash('after-audit-write', failAtStep)

    op = {
      ...op,
      auditTs: auditRes?.entry?.ts || op.auditPayload.ts,
      auditDeduped: auditRes?.deduped === true,
      steps: { ...op.steps, auditDone: true },
      updatedAt: nowIso,
    }
    currentActiveVersion = await persistOpAndActive(op, currentActiveVersion)
    maybeInjectCrash('before-complete', failAtStep)
  }

  // Step 7: Mark completed
  op = {
    ...op,
    status: 'completed',
    completedAt: nowIso,
    updatedAt: nowIso,
  }
  currentActiveVersion = await persistOpAndActive(op, currentActiveVersion)
  return { op, activeVersionToken: currentActiveVersion }
}

/**
 * Reconcile any incomplete active undo op for `portfolioId`.
 * Fast path performs zero directory creation when no op exists or when storage is unconfigured.
 *
 * @param {string} portfolioId
 * @param {{ mode?: 'read' | 'write', failAtStep?: string | null, now?: Date }} [options]
 */
export async function reconcilePendingUndoForPortfolio(
  portfolioId,
  { failAtStep = null, now = new Date() } = {}
) {
  const pid = String(portfolioId || '').trim()
  if (pid !== OWNER_PORTFOLIO_ID) return { status: 'none', op: null }
  if (!isTradeUndoOpsStorageAvailable()) return { status: 'none', op: null }

  const active = await readActiveUndoOp(pid)
  if (!active || active.status === 'completed') {
    return { status: 'none', op: active || null }
  }

  return withPortfolioUndoLock(
    pid,
    async () => {
      const current = await readActiveUndoOpWithVersion(pid)
      if (!current?.payload || current.payload.status === 'completed') {
        return { status: 'none', op: current?.payload || null }
      }
      if (current.payload.status === 'blocked') {
        throw new TradeUndoBlockedError(
          current.payload.blockedReason || '上一筆復原中斷且無法自動接續，已先擋住新的寫入。',
          current.payload.blockedCode || 'undo_recovery_blocked',
          503
        )
      }
      const advanced = await advanceUndoOperation(current.payload, {
        activeVersionToken: toOpaqueVersion(current.versionToken),
        failAtStep,
        now,
      })
      return { status: 'recovered', op: advanced.op }
    },
    { crossProcess: true }
  )
}

/**
 * Build API response for a completed undo operation, honoring aggregate-only redaction.
 * @param {any} op
 * @param {{ aggregateOnly?: boolean, replayed?: boolean }} [options]
 */
async function buildCompletedUndoResponse(op, { aggregateOnly = false, replayed = false } = {}) {
  const base = {
    ok: true,
    status: 'completed',
    portfolioId: op.portfolioId,
    operationId: op.operationId,
    replayed,
    undoneLoggedAt: op.batchLoggedAt,
    undoneAt: op.undoneAt,
    holdingsVersion: op.holdingsVersionAfter ?? null,
    listsVersion: op.listsVersionAfter ?? null,
    summary: op.summary || null,
  }
  if (aggregateOnly) {
    return redactUndoPayloadForAggregateOnly(base)
  }
  const holdingsSnap = await readCurrentHoldingsSnapshot(op.portfolioId)
  const listsSnap = await readCurrentListsSnapshot(op.portfolioId)
  return {
    ...base,
    holdings: holdingsSnap.holdings,
    holdingsVersion: holdingsSnap.version ?? base.holdingsVersion,
    lists: listsSnap.lists,
    listsVersion: listsSnap.version ?? base.listsVersion,
  }
}

/**
 * Host-side preview of the latest undoable trade batch.
 * @param {{ portfolioId?: string, aggregateOnly?: boolean, now?: Date }} [params]
 */
export async function previewHostTradeUndo({
  portfolioId = OWNER_PORTFOLIO_ID,
  aggregateOnly = false,
  now = new Date(),
} = {}) {
  const pid = assertValidUndoPortfolioId(portfolioId)
  if (pid !== OWNER_PORTFOLIO_ID) {
    throw new TradeUndoValidationError(
      '這個組合的持股和日誌只留在本機，無法由主機復原。',
      'host_undo_me_only',
      403
    )
  }

  return withPortfolioUndoLock(
    pid,
    async () => {
      await reconcilePendingUndoForPortfolio(pid, { mode: 'read', now })
      const holdingsSnap = await readCurrentHoldingsSnapshot(pid)
      const listsSnap = await readCurrentListsSnapshot(pid)
      const auditEntries = await readTradeAuditEntries({
        portfolioId: pid,
        limit: UNDO_AUDIT_READ_LIMIT,
      })

      const evaluation = evaluateLatestBatchUndo({
        tradeLog: listsSnap.lists.tradeLog,
        holdings: holdingsSnap.holdings,
        auditEntries,
        aggregateOnly,
      })

      const payload = {
        ok: true,
        portfolioId: pid,
        aggregateOnly,
        hasBatch: evaluation.hasBatch,
        canUndo: evaluation.canUndo,
        alreadyUndone: evaluation.alreadyUndone,
        code: evaluation.code,
        reason: evaluation.reason,
        batchLoggedAt: evaluation.batch?.loggedAt || '',
        holdingsVersion: holdingsSnap.version,
        listsVersion: listsSnap.version,
        preview: evaluation.preview,
      }
      return aggregateOnly ? redactUndoPayloadForAggregateOnly(payload) : payload
    },
    { crossProcess: isTradeUndoOpsStorageAvailable() }
  )
}

/**
 * Execute host-coordinated last-batch trade undo.
 * Client sends ONLY identifiers and expected versions — never computed holdings.
 *
 * @param {{
 *   portfolioId?: string,
 *   batchLoggedAt?: string,
 *   operationId?: string,
 *   expectedHoldingsVersion?: string | null,
 *   expectedListsVersion?: string | null,
 *   hasExpectedHoldingsVersion?: boolean,
 *   hasExpectedListsVersion?: boolean,
 *   disclaimerAckedAt?: string,
 *   authenticatedUserId?: string,
 *   aggregateOnly?: boolean,
 *   now?: Date,
 *   failAtStep?: string | null,
 * }} [params]
 */
export async function executeHostTradeUndo({
  portfolioId = OWNER_PORTFOLIO_ID,
  batchLoggedAt = '',
  operationId = '',
  expectedHoldingsVersion = null,
  expectedListsVersion = null,
  hasExpectedHoldingsVersion = false,
  hasExpectedListsVersion = false,
  disclaimerAckedAt = '',
  authenticatedUserId = '',
  aggregateOnly = false,
  now = new Date(),
  failAtStep = null,
} = {}) {
  const pid = assertValidUndoPortfolioId(portfolioId)
  if (pid !== OWNER_PORTFOLIO_ID) {
    throw new TradeUndoValidationError(
      '這個組合的持股和日誌只留在本機，無法由主機復原。',
      'host_undo_me_only',
      403
    )
  }
  const opId = assertValidUndoOperationId(operationId)
  const targetLoggedAt = String(batchLoggedAt || '').trim()
  if (!targetLoggedAt || !isValidIsoTimestamp(targetLoggedAt)) {
    throw new TradeUndoValidationError('缺少有效的批次識別', 'missing_batch_logged_at', 400)
  }
  if (!hasExpectedHoldingsVersion || !hasExpectedListsVersion) {
    throw new TradeUndoValidationError(
      '缺少預覽時的持股版本或日誌版本，請重新開啟預覽。',
      'version_required',
      428
    )
  }

  const normalizedExpectedHoldingsVersion = toOpaqueVersion(expectedHoldingsVersion)
  const normalizedExpectedListsVersion = toOpaqueVersion(expectedListsVersion)

  return withPortfolioUndoLock(
    pid,
    async () => {
      // Step 0: reconcile any prior unfinished op FIRST (must run before idempotency replay
      // so a retried op finishes cleanly instead of stalling at `started`).
      await reconcilePendingUndoForPortfolio(pid, { mode: 'write', now })

      const existingOp = await readUndoOpRecord(pid, opId)
      if (existingOp) {
        if (existingOp.status === 'completed') {
          return buildCompletedUndoResponse(existingOp, { aggregateOnly, replayed: true })
        }
        if (existingOp.status === 'blocked') {
          throw new TradeUndoBlockedError(
            existingOp.blockedReason || '這筆復原中斷且無法自動接續，已擋住新的寫入。',
            existingOp.blockedCode || 'undo_recovery_blocked',
            503
          )
        }
      }

      // Step 1: validate current state BEFORE writing any journal file.
      const holdingsSnap = await readCurrentHoldingsSnapshot(pid)
      const listsSnap = await readCurrentListsSnapshot(pid)

      if (holdingsSnap.version !== normalizedExpectedHoldingsVersion) {
        throw new TradeUndoRejectedError(
          '主機上的持股版本已經變更（可能另一台或舊分頁剛寫過），這一批沒有復原，請重新開啟預覽。',
          'version_conflict',
          409
        )
      }
      if (listsSnap.version !== normalizedExpectedListsVersion) {
        throw new TradeUndoRejectedError(
          '主機上的交易日誌版本已經變更，這一批沒有復原，請重新開啟預覽。',
          'version_conflict',
          409
        )
      }

      const auditEntries = await readTradeAuditEntries({
        portfolioId: pid,
        limit: UNDO_AUDIT_READ_LIMIT,
      })
      const evaluation = evaluateLatestBatchUndo({
        tradeLog: listsSnap.lists.tradeLog,
        holdings: holdingsSnap.holdings,
        auditEntries,
        aggregateOnly,
      })

      if (
        !evaluation.canUndo ||
        !evaluation.batch ||
        !evaluation.matchedAudit ||
        !evaluation.restoredHoldings
      ) {
        throw new TradeUndoRejectedError(
          evaluation.reason || '目前不能復原這一批',
          evaluation.code || 'undo_rejected',
          409
        )
      }

      if (evaluation.batch.loggedAt !== targetLoggedAt) {
        throw new TradeUndoRejectedError(
          '最新批次已經不是你預覽的那一批，請重新開啟預覽。',
          'batch_mismatch',
          409
        )
      }

      const nowDate = now instanceof Date ? now : new Date(now)
      const nowIso = Number.isNaN(nowDate.getTime())
        ? new Date().toISOString()
        : nowDate.toISOString()
      const resolvedDisclaimerAckedAt = isValidIsoTimestamp(disclaimerAckedAt)
        ? new Date(disclaimerAckedAt).toISOString()
        : isValidIsoTimestamp(evaluation.matchedAudit.disclaimerAckedAt)
          ? new Date(evaluation.matchedAudit.disclaimerAckedAt).toISOString()
          : nowIso

      const targetHoldings = evaluation.restoredHoldings
      const targetHoldingsSignature = computeHoldingsUndoSignature(targetHoldings)
      if (!targetHoldingsSignature) {
        throw new TradeUndoRejectedError('無法計算復原後的持股簽章', 'invalid_target_holdings', 409)
      }

      const undoneEntryIds = evaluation.batch.entries
        .map((entry) => entry?.id)
        .filter((id) => id != null)
      const auditPayload = {
        portfolioId: pid,
        ts: nowIso,
        action: 'trade.undo',
        disclaimerAckedAt: resolvedDisclaimerAckedAt,
        before: {
          holdings: holdingsSnap.holdings,
          tradeLogCount: listsSnap.lists.tradeLog.length,
          targetLoggedAt,
        },
        after: {
          holdings: targetHoldings,
          tradeLogCount: listsSnap.lists.tradeLog.length,
          undoneLoggedAt: targetLoggedAt,
          undoneEntryIds,
          operationId: opId,
        },
      }

      const activeCurrent = await readActiveUndoOpWithVersion(pid)
      const activeVersionToken = toOpaqueVersion(activeCurrent?.versionToken)
      const startedOp = {
        schemaVersion: 1,
        portfolioId: pid,
        operationId: opId,
        status: 'started',
        startedAt: nowIso,
        updatedAt: nowIso,
        undoneAt: nowIso,
        batchLoggedAt: targetLoggedAt,
        expectedHoldingsVersion: normalizedExpectedHoldingsVersion,
        expectedListsVersion: normalizedExpectedListsVersion,
        previousHoldings: holdingsSnap.holdings,
        targetHoldings,
        targetHoldingsSignature,
        authenticatedUserId: String(authenticatedUserId || '').trim(),
        auditPayload,
        summary: evaluation.preview,
        steps: {
          backupDone: false,
          holdingsDone: false,
          listsDone: false,
          auditDone: false,
        },
      }

      // Step 2: write `started` record to both journal files before mutating any data store.
      const nextActiveVersion = await persistOpAndActive(startedOp, activeVersionToken)
      maybeInjectCrash('after-started', failAtStep)

      const { op: completedOp } = await advanceUndoOperation(startedOp, {
        activeVersionToken: nextActiveVersion,
        failAtStep,
        now: nowDate,
      })

      return buildCompletedUndoResponse(completedOp, { aggregateOnly, replayed: false })
    },
    { crossProcess: true }
  )
}

/**
 * Query the status of a previously submitted undo `operationId`.
 * Automatically finishes any in-progress recovery before reporting status.
 *
 * @param {{ portfolioId?: string, operationId?: string, aggregateOnly?: boolean, now?: Date }} [params]
 */
export async function queryHostTradeUndoStatus({
  portfolioId = OWNER_PORTFOLIO_ID,
  operationId = '',
  aggregateOnly = false,
  now = new Date(),
} = {}) {
  const pid = assertValidUndoPortfolioId(portfolioId)
  if (pid !== OWNER_PORTFOLIO_ID) {
    throw new TradeUndoValidationError(
      '這個組合的持股和日誌只留在本機，無法由主機復原。',
      'host_undo_me_only',
      403
    )
  }
  const opId = assertValidUndoOperationId(operationId)

  return withPortfolioUndoLock(
    pid,
    async () => {
      await reconcilePendingUndoForPortfolio(pid, { mode: 'read', now })
      const op = await readUndoOpRecord(pid, opId)
      if (!op) {
        const notFound = {
          ok: true,
          status: 'not_found',
          portfolioId: pid,
          operationId: opId,
          message: '主機沒有收到這個復原操作，這一批沒有復原。',
        }
        return aggregateOnly ? redactUndoPayloadForAggregateOnly(notFound) : notFound
      }
      if (op.status === 'completed') {
        return buildCompletedUndoResponse(op, { aggregateOnly, replayed: true })
      }
      if (op.status === 'blocked') {
        const blocked = {
          ok: false,
          status: 'blocked',
          portfolioId: pid,
          operationId: opId,
          code: op.blockedCode || 'undo_recovery_blocked',
          message: op.blockedReason || '復原中斷且無法自動接續，已先擋住新的寫入。',
        }
        return aggregateOnly ? redactUndoPayloadForAggregateOnly(blocked) : blocked
      }
      const inProgress = {
        ok: true,
        status: 'in_progress',
        portfolioId: pid,
        operationId: opId,
        message: '復原仍在處理中，請稍後再查一次。',
      }
      return aggregateOnly ? redactUndoPayloadForAggregateOnly(inProgress) : inProgress
    },
    { crossProcess: isTradeUndoOpsStorageAvailable() }
  )
}

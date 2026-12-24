import { useSyncExternalStore } from 'react'
import { useInRouterContext, useNavigate } from 'react-router-dom'
import { OWNER_PORTFOLIO_ID } from '../../constants.js'
import { getTaipeiClock } from '../../lib/datetime.js'
import {
  getHoldingsCloudSyncStatus,
  retryHoldingsCloudSave,
  subscribeHoldingsCloudSyncStatus,
} from '../../lib/holdingsSync.js'
import {
  getPortfolioListsSyncSnapshot,
  subscribePortfolioListsSync,
} from '../../lib/portfolioListsSync.js'

// Audit Phase 2C R3 + Batch E — pre-fix the kicker either hardcoded
// a demo time or recomputed `new Date()` during render. The display
// now derives from `result.appliedAt`, which is captured by the apply
// path, and omits the timestamp when no apply-time signal exists.
function formatApplyTimestamp(value) {
  const date = value instanceof Date ? value : new Date(String(value || ''))
  if (Number.isNaN(date.getTime())) return ''
  // The apply-complete kicker shows a Taipei-market time; browser-local getters drift for a
  // non-Taipei user. Derive month/day/hour/minute from the Asia/Taipei clock.
  const { marketDate, hour, minute } = getTaipeiClock(date)
  const [, month, day] = marketDate.split('-')
  return `${month}/${day} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function buildPortfolioLogRoute(portfolioId) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  return normalizedPortfolioId
    ? `/portfolio/${encodeURIComponent(normalizedPortfolioId)}/log`
    : '/log'
}

function RoutedLogButton({ portfolioId }) {
  const navigate = useNavigate()
  const logRoute = buildPortfolioLogRoute(portfolioId)

  return (
    <button
      data-testid="trade-go-log-btn"
      type="button"
      className="btn cta"
      onClick={() => navigate(logRoute)}
    >
      前往日誌
    </button>
  )
}

function FallbackLogButton({ portfolioId }) {
  const logRoute = buildPortfolioLogRoute(portfolioId)

  return (
    <button
      data-testid="trade-go-log-btn"
      type="button"
      className="btn cta"
      onClick={() => {
        window.location.assign(logRoute)
      }}
    >
      前往日誌
    </button>
  )
}

export default function TradeWizardStep4Apply({ portfolioId, result, onReset }) {
  const inRouter = useInRouterContext()
  const normalizedPortfolioId = String(portfolioId || '').trim()
  const isNonOwnerPortfolio =
    Boolean(normalizedPortfolioId) && normalizedPortfolioId !== OWNER_PORTFOLIO_ID
  const cloudSyncStatus = useSyncExternalStore(
    subscribeHoldingsCloudSyncStatus,
    () => getHoldingsCloudSyncStatus(normalizedPortfolioId),
    () => 'idle'
  )
  const listsSync = useSyncExternalStore(
    subscribePortfolioListsSync,
    getPortfolioListsSyncSnapshot,
    getPortfolioListsSyncSnapshot
  )
  const count = result?.entries?.length || 0
  const safeCount = count > 0 ? count : 0
  const timestamp = formatApplyTimestamp(result?.appliedAt)
  const kicker = timestamp ? `套用完成 · ${timestamp}` : '套用完成'
  // Z-#109: `persistTradeApply` reports a SPLIT outcome — holdings and the trade log are already
  // durably applied, but the compliance audit POST may have failed. The flag existed from the start
  // and nothing read it, so this screen claimed everything was in sync either way. Only treat the
  // audit as unsaved on an explicit `false`; `undefined` means a caller that predates the flag and
  // must keep the plain copy rather than grow a warning nobody can act on.
  const auditUnsaved = result?.auditSaved === false
  const auditTimedOut = auditUnsaved && result?.auditTimedOut === true
  const listsUnsynced = listsSync.status === 'error' || listsSync.pendingCount > 0
  const listsAreLoading = listsSync.status === 'loading'
  const syncLine = isNonOwnerPortfolio
    ? '已記在這台。這個組合不會存到主機，換裝置看不到。'
    : cloudSyncStatus === 'pending'
      ? '已記在這台，還沒送到主機。連上或下次打開會再送；跳出提示就照提示選。'
      : cloudSyncStatus === 'saving' || (cloudSyncStatus === 'saved' && listsAreLoading)
        ? '已記在這台，正在送到主機…'
        : cloudSyncStatus === 'failed'
          ? '只記在這台，還沒送到主機。'
          : cloudSyncStatus === 'blocked'
            ? '主機先擋下來了，請看上面的提示。'
            : cloudSyncStatus === 'adopted'
              ? '已改回主機的持股。'
              : cloudSyncStatus === 'local-only'
                ? '日誌與部位已記在這台。'
                : auditUnsaved
                  ? '部位與日誌已寫入本機。'
                  : listsUnsynced
                    ? '部位已存到主機，日誌還沒，連上後會自動存。'
                    : '日誌與部位都同步好了。'

  return (
    <div className="trade-done-step">
      <div className="trade-done-panel">
        <div className="caps trade-done-kicker">{kicker}</div>
        <div data-testid="trade-wizard-applied" className="trade-done-title">
          {safeCount > 0 ? `${safeCount} 筆已記入。` : '已記入。'}
          <br />
          {syncLine}
        </div>
        {!isNonOwnerPortfolio && cloudSyncStatus === 'failed' && (
          <div className="trade-done-actions" style={{ marginBottom: 8 }}>
            <button
              type="button"
              data-testid="trade-sync-retry-btn"
              className="btn ghost"
              onClick={() => retryHoldingsCloudSave(portfolioId)}
            >
              再送一次
            </button>
          </div>
        )}
        {auditUnsaved && (
          <p data-testid="trade-audit-unsaved" role="alert" className="trade-done-copy">
            {isNonOwnerPortfolio
              ? '這個組合的日誌只留在這台'
              : auditTimedOut
                ? '這批交易的稽核紀錄沒有收到伺服器確認'
                : `這批交易的稽核紀錄沒有寫進伺服器${result?.retryable === false ? '，且這次不會自動重試' : ''}`}
            。部位和日誌已經存好，不用再上傳；再上傳會重複計算。
          </p>
        )}
        <p className="trade-done-copy">
          下次想看交易紀錄到「日誌」分頁。盤後 ritual 會自動把
          {safeCount > 0 ? `這 ${safeCount} 筆` : '這幾筆'}納入今日復盤。
        </p>
        <div className="trade-done-actions">
          {inRouter ? (
            <RoutedLogButton portfolioId={portfolioId} />
          ) : (
            <FallbackLogButton portfolioId={portfolioId} />
          )}
          <button type="button" className="btn ghost trade-done-reset" onClick={onReset}>
            再上傳一筆
          </button>
        </div>
      </div>
    </div>
  )
}

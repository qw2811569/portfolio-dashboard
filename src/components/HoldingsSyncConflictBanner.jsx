// @ts-check

import { useState } from 'react'
import { C, alpha } from '../theme.js'

/** @param {Record<string, any>} props */
export function HoldingsSyncConflictBanner({
  conflict,
  adoptCloudHoldings,
  overwriteCloudWithLocal,
  saveManuallyMergedHoldings,
}) {
  const [busyAction, setBusyAction] = useState('')
  const [actionError, setActionError] = useState('')
  if (!conflict) return null

  const runAction = async (actionName, action) => {
    if (busyAction || typeof action !== 'function') return
    setBusyAction(actionName)
    setActionError('')
    return Promise.resolve()
      .then(() => action())
      .then((result) => {
        if (result?.status === 'deferred' || result?.status === 'conflict') {
          setActionError('同步狀態又有變動，本機持倉仍保留；請確認網路後再選一次。')
        }
      })
      .catch(() => {
        setActionError('這次沒有完成，本機持倉仍保留；請稍後再試。')
      })
      .finally(() => setBusyAction(''))
  }

  const isMigration = conflict.kind === 'migration'
  const isShrink = conflict.kind === 'shrink'
  const shrinkTitle =
    conflict.localCount === 0
      ? '這次會把持股清空，先擋下來等你確認'
      : `這次會把主機的持股從 ${conflict.cloudCount ?? '?'} 檔改成 ${conflict.localCount ?? '?'} 檔，先擋下來等你確認`
  const actions = isShrink
    ? [
        {
          key: 'local',
          label: '確定存到主機',
          action: overwriteCloudWithLocal,
        },
        {
          key: 'cloud',
          label: '改回主機的',
          action: adoptCloudHoldings,
        },
      ]
    : [
        {
          key: 'cloud',
          label: '採用雲端',
          action: adoptCloudHoldings,
        },
        {
          key: 'local',
          label: '以本機覆寫',
          action: overwriteCloudWithLocal,
        },
        {
          key: 'merge',
          label: '手動合併後儲存',
          action: saveManuallyMergedHoldings,
        },
      ]

  return (
    <section
      className="app-shell"
      data-testid="holdings-sync-conflict"
      role="alert"
      aria-live="assertive"
      style={{ padding: '0 12px 12px' }}
    >
      <div
        className="holdings-sync-conflict-card"
        style={{
          display: 'grid',
          gap: 10,
          padding: '12px 14px',
          background: alpha(C.amber, '12'),
          border: `1px solid ${alpha(C.amber, '48')}`,
          borderLeft: `4px solid ${C.amber}`,
          color: C.text,
        }}
      >
        <div>
          <div className="holdings-sync-conflict-title">
            {isShrink
              ? shrinkTitle
              : isMigration
                ? '本機與雲端持倉第一次同步時不同'
                : '本機與雲端持倉同時有變更'}
          </div>
          <div className="holdings-sync-conflict-copy" style={{ color: C.textSec }}>
            系統沒有覆寫或自動合併任何一邊。你可以採用雲端、明確用本機覆寫，或先在持倉頁整理好內容再儲存。
          </div>
          {actionError ? (
            <div
              className="holdings-sync-conflict-error"
              data-testid="holdings-sync-conflict-error"
            >
              {/* safe-error-render: controlled friendly copy set only via setActionError() above (never a raw exception/message) */}
            {actionError}
            </div>
          ) : null}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {actions.map(({ key, label, action }) => (
            <button
              key={key}
              type="button"
              className="ui-btn holdings-sync-conflict-action"
              data-testid={`holdings-sync-${key}`}
              disabled={Boolean(busyAction) || typeof action !== 'function'}
              onClick={() => runAction(key, action)}
              style={{
                minHeight: 40,
                padding: '8px 12px',
                background: key === 'cloud' ? C.subtle : alpha(C.ink, '10'),
                color: C.text,
                border: `1px solid ${C.borderStrong}`,
                cursor: busyAction ? 'progress' : 'pointer',
              }}
            >
              {busyAction === key ? '處理中…' : label}
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

// @ts-check

import { useState } from 'react'
import { C, alpha } from '../theme.js'

const qtyFormatter = new Intl.NumberFormat('en-US')

/** @param {number | null | undefined} qty */
function formatQty(qty) {
  return qty == null ? '?' : qtyFormatter.format(qty)
}

/** @param {Array<{ code?: string, name?: string, qty?: number | null }>} items @param {number} more */
function formatHoldingBucket(items, more) {
  const names = items.map((item) => `${item.name || item.code} ${formatQty(item.qty)} 股`)
  return more > 0 ? `${names.join('、')}，還有 ${more} 檔` : names.join('、')
}

/** @param {Record<string, any>} props */
export function HoldingsSyncConflictBanner({
  conflict,
  adoptCloudHoldings,
  overwriteCloudWithLocal,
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
  const cloudLabel = isShrink ? '改回主機的' : '採用雲端'
  const localLabel = isShrink ? '確定存到主機' : '以本機覆寫'
  const actions = isShrink
    ? [
        {
          key: 'local',
          label: localLabel,
          action: overwriteCloudWithLocal,
        },
        {
          key: 'cloud',
          label: cloudLabel,
          action: adoptCloudHoldings,
        },
      ]
    : [
        {
          key: 'cloud',
          label: cloudLabel,
          action: adoptCloudHoldings,
        },
        {
          key: 'local',
          label: localLabel,
          action: overwriteCloudWithLocal,
        },
      ]

  const diffIncomplete = conflict.diffIncomplete === true
  const diff =
    !diffIncomplete && conflict.diff && typeof conflict.diff === 'object' ? conflict.diff : null
  const diffLines = []
  if (diff) {
    if (Array.isArray(diff.localOnly) && diff.localOnly.length > 0) {
      diffLines.push(
        `按「${cloudLabel}」，這台的 ${formatHoldingBucket(diff.localOnly, diff.localOnlyMore || 0)} 會不見。`
      )
    }
    if (Array.isArray(diff.cloudOnly) && diff.cloudOnly.length > 0) {
      diffLines.push(
        `按「${localLabel}」，主機的 ${formatHoldingBucket(diff.cloudOnly, diff.cloudOnlyMore || 0)} 會不見。`
      )
    }
    if (Array.isArray(diff.qtyChanged) && diff.qtyChanged.length > 0) {
      const items = diff.qtyChanged.map(
        (item) =>
          `${item.name || item.code}（這台 ${formatQty(item.localQty)} 股／主機 ${formatQty(item.cloudQty)} 股）`
      )
      const tail = diff.qtyChangedMore > 0 ? `，還有 ${diff.qtyChangedMore} 檔` : ''
      diffLines.push(`兩邊股數不同：${items.join('、')}${tail}。`)
    }
  }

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
            {isShrink
              ? '這是主動刪減部位觸發的安全確認，不是另一台同時修改。'
              : '系統沒有覆寫或自動合併任何一邊。請確認差異後選擇採用雲端或以本機覆寫。'}
          </div>
          {diffIncomplete ? (
            <div
              className="holdings-sync-conflict-diff-incomplete"
              data-testid="holdings-sync-conflict-incomplete"
              style={{ marginTop: 6, color: C.textSec }}
            >
              清單可能不完整
            </div>
          ) : diffLines.length > 0 ? (
            <ul
              className="holdings-sync-conflict-diff"
              data-testid="holdings-sync-conflict-diff"
              style={{ margin: '6px 0 0', paddingLeft: 18, color: C.textSec }}
            >
              {diffLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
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

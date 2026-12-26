// @ts-check
import { createElement as h, useSyncExternalStore } from 'react'
import {
  dismissLocalStorageWriteFailure,
  getLocalStorageWriteFailureSnapshot,
  subscribeLocalStorageWriteFailure,
} from '../../lib/localStorageQuotaNotice.js'
import { C } from '../../theme.js'

const QUOTA_EXCEEDED_COPY =
  '這台的瀏覽器儲存空間已滿，剛剛的資料存不進去。先按「備份」存一份，不要直接清除網站資料（未同步的組合只存在這台）。'
const WRITE_FAILED_COPY =
  '無法寫入這台的瀏覽器儲存空間，剛剛的變更沒有保存。請先按「備份」保留目前資料。'

/**
 * Global alert banner rendered when localStorage refuses a write (especially on
 * QuotaExceededError after pruning expired unreferenced news events).
 */
export function LocalStorageWriteNotice() {
  const snapshot = useSyncExternalStore(
    subscribeLocalStorageWriteFailure,
    getLocalStorageWriteFailureSnapshot,
    getLocalStorageWriteFailureSnapshot
  )
  if (!snapshot.failed || snapshot.dismissed) return null

  return h(
    'div',
    {
      'data-testid': 'local-storage-write-notice',
      role: 'alert',
      className: 'text-xs',
      style: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        flexWrap: 'wrap',
        margin: '8px 16px',
        padding: '10px 14px',
        borderLeft: `3px solid ${C.ctaSoft}`,
        background: C.amberBg,
        color: C.text,
      },
    },
    h('span', null, snapshot.quotaExceeded ? QUOTA_EXCEEDED_COPY : WRITE_FAILED_COPY),
    h(
      'button',
      {
        type: 'button',
        className: 'btn ghost',
        'data-testid': 'local-storage-write-notice-dismiss',
        onClick: dismissLocalStorageWriteFailure,
        style: { minHeight: 44, minWidth: 44, padding: '8px 12px' },
      },
      '× 知道了'
    )
  )
}

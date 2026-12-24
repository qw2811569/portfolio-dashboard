import { useCallback, useRef, useState } from 'react'
import { APP_CONFIRM_DEFAULTS } from '../lib/appMessages.js'

function createDefaultAppConfirmState() {
  return {
    open: false,
    title: APP_CONFIRM_DEFAULTS.title,
    message: '',
    confirmLabel: APP_CONFIRM_DEFAULTS.confirmLabel,
    cancelLabel: APP_CONFIRM_DEFAULTS.cancelLabel,
    confirmDisabled: false,
    tone: 'warning',
  }
}

export function useAppConfirmationDialog() {
  const [appConfirmDialog, setAppConfirmDialog] = useState(() => createDefaultAppConfirmState())
  const activeEntryRef = useRef(null)

  const closeAppConfirmDialog = useCallback((result = false) => {
    const entry = activeEntryRef.current
    if (!entry || entry.inFlight) return

    if (result === true && entry.onBeforeConfirm) {
      entry.inFlight = true
      setAppConfirmDialog((prev) => ({
        ...prev,
        confirmDisabled: true,
        confirmLabel: entry.busyLabel || '處理中...',
      }))
      Promise.resolve()
        .then(() => entry.onBeforeConfirm())
        .then(
          () => {
            if (activeEntryRef.current !== entry) {
              entry.resolve?.(false)
              return
            }
            activeEntryRef.current = null
            setAppConfirmDialog(createDefaultAppConfirmState())
            entry.resolve?.(true)
          },
          (error) => {
            if (activeEntryRef.current !== entry) {
              entry.resolve?.(false)
              return
            }
            activeEntryRef.current = null
            setAppConfirmDialog(createDefaultAppConfirmState())
            entry.reject?.(error)
          }
        )
      return
    }

    activeEntryRef.current = null
    setAppConfirmDialog(createDefaultAppConfirmState())
    entry.resolve?.(result)
  }, [])

  const requestAppConfirmation = useCallback((options) => {
    if (activeEntryRef.current?.inFlight) {
      return Promise.resolve(false)
    }

    return new Promise((resolve, reject) => {
      const displaced = activeEntryRef.current
      const entry = {
        resolve,
        reject,
        onBeforeConfirm:
          typeof options?.onBeforeConfirm === 'function' ? options.onBeforeConfirm : null,
        busyLabel: String(options?.busyLabel || ''),
        inFlight: false,
      }
      activeEntryRef.current = entry
      setAppConfirmDialog({
        open: true,
        title: options?.title || APP_CONFIRM_DEFAULTS.title,
        message: options?.message || '',
        confirmLabel: options?.confirmLabel || APP_CONFIRM_DEFAULTS.confirmLabel,
        cancelLabel: options?.cancelLabel || APP_CONFIRM_DEFAULTS.cancelLabel,
        confirmDisabled: false,
        tone: options?.tone || 'warning',
      })
      // Resolve displaced idle dialog with false so its awaiting caller never hangs.
      displaced?.resolve?.(false)
    })
  }, [])

  return {
    appConfirmDialog,
    requestAppConfirmation,
    closeAppConfirmDialog,
  }
}

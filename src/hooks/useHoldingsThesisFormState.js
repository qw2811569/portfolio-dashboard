// @ts-check
import { useCallback, useMemo, useRef, useState } from 'react'
import { validateThesisForm } from './useThesisTracking.js'

const EMPTY_FORM = Object.freeze({
  reason: '',
  expectation: '',
  invalidation: '',
})

/**
 * @param {any} dossier
 * @returns {{ reason: string, expectation: string, invalidation: string }}
 */
export function getThesisQuickDraft(dossier = null) {
  const thesis = dossier?.thesis || {}
  return {
    reason: String(thesis.reason || thesis.statement || thesis.summary || thesis.text || '').trim(),
    expectation: String(thesis.expectation || '').trim(),
    invalidation: String(thesis.invalidation || '').trim(),
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeThesisCode(value) {
  return String(value || '').trim()
}

/**
 * @param {{ reason?: string, expectation?: string, invalidation?: string } | null} values
 * @returns {{ reason: string, expectation: string, invalidation: string }}
 */
function normalizeFormValues(values) {
  return {
    reason: String(values?.reason || ''),
    expectation: String(values?.expectation || ''),
    invalidation: String(values?.invalidation || ''),
  }
}

/**
 * @param {{ reason: string, expectation: string, invalidation: string }} left
 * @param {{ reason: string, expectation: string, invalidation: string }} right
 * @returns {boolean}
 */
function areFormValuesEqual(left, right) {
  return (
    left.reason === right.reason &&
    left.expectation === right.expectation &&
    left.invalidation === right.invalidation
  )
}

function confirmDirtyClose() {
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
  return window.confirm('投資理由尚未儲存，確定要關閉嗎？')
}

export function useHoldingsThesisFormState() {
  const [thesisQuickFormCode, setThesisQuickFormCode] = useState('')
  const [thesisQuickForm, setThesisQuickForm] = useState(null)
  const [thesisQuickFormErrors, setThesisQuickFormErrors] = useState({})
  const [thesisSaving, setThesisSaving] = useState(false)
  const initialFormRef = useRef(EMPTY_FORM)
  // 2026-06-03 W1-A R3 (Codex re-review §C1): track invalidation that
  // arrived while a save was in flight. The capability/portfolio/mode
  // guard effect in HoldingsPanelChunk calls `close()` synchronously,
  // but `close()` refuses while `thesisSaving` is true. Without this
  // ref the modal stays open after the save resolves, even if the
  // user has navigated to a context where editing is no longer legal.
  const pendingInvalidateRef = useRef(false)

  const isDirty = useMemo(() => {
    if (!thesisQuickFormCode || !thesisQuickForm) return false
    return !areFormValuesEqual(normalizeFormValues(thesisQuickForm), initialFormRef.current)
  }, [thesisQuickForm, thesisQuickFormCode])

  const reset = useCallback(() => {
    setThesisQuickFormCode('')
    setThesisQuickForm(null)
    setThesisQuickFormErrors({})
    setThesisSaving(false)
    pendingInvalidateRef.current = false
    initialFormRef.current = EMPTY_FORM
  }, [])

  const open = useCallback(({ code = '', holdingMaybe = null, dossierMaybe = null } = {}) => {
    const normalizedCode = normalizeThesisCode(code || holdingMaybe?.code || dossierMaybe?.code)
    if (!normalizedCode) return false

    const draft = getThesisQuickDraft(dossierMaybe)
    initialFormRef.current = draft
    pendingInvalidateRef.current = false
    setThesisQuickFormCode(normalizedCode)
    setThesisQuickForm(draft)
    setThesisQuickFormErrors({})
    setThesisSaving(false)
    return true
  }, [])

  const close = useCallback(
    ({ confirmDirtyIfNeeded = true } = {}) => {
      if (thesisSaving) {
        // 2026-06-03 W1-A R3: cannot interrupt a save mid-flight, but we
        // must not silently swallow the invalidation signal either.
        // Mark the modal for force-close once the save resolves. This
        // closes the gap where a capability flip during in-flight save
        // would leave the editor live in a read-only context (Codex C1).
        if (!confirmDirtyIfNeeded) pendingInvalidateRef.current = true
        return false
      }
      if (confirmDirtyIfNeeded && isDirty && !confirmDirtyClose()) return false
      reset()
      return true
    },
    [isDirty, reset, thesisSaving]
  )

  const change = useCallback((fieldKey, value) => {
    setThesisQuickForm((current) =>
      current
        ? {
            ...current,
            [fieldKey]: String(value || ''),
          }
        : current
    )
    setThesisQuickFormErrors((current) => {
      if (!current?.[fieldKey]) return current
      return {
        ...current,
        [fieldKey]: '',
      }
    })
  }, [])

  const save = useCallback(
    async ({ onUpsertThesis } = {}) => {
      if (!thesisQuickFormCode || thesisSaving) return false

      const payload = {
        reason: String(thesisQuickForm?.reason || '').trim(),
        expectation: String(thesisQuickForm?.expectation || '').trim(),
        invalidation: String(thesisQuickForm?.invalidation || '').trim(),
      }
      const validation = validateThesisForm(payload)
      if (!validation.valid) {
        setThesisQuickFormErrors(validation.errors)
        return false
      }

      if (typeof onUpsertThesis !== 'function') {
        setThesisQuickFormErrors({
          reason: '這次沒有存進去，稍後再試一次。',
        })
        return false
      }

      setThesisSaving(true)
      let savedSuccessfully = false
      try {
        const result = await onUpsertThesis(thesisQuickFormCode, payload)
        const isFailure =
          result === false ||
          (typeof result === 'object' && result !== null && result.success === false)
        if (isFailure) {
          const errorMessage =
            typeof result === 'object' &&
            result !== null &&
            typeof result.error === 'string' &&
            result.error.trim()
              ? result.error.trim()
              : '這次沒有存進去，稍後再試一次。'
          setThesisQuickFormErrors({
            reason: errorMessage,
          })
          return false
        }
        savedSuccessfully = true
        reset()
        return true
      } catch {
        setThesisQuickFormErrors({
          reason: '這次沒有存進去，稍後再試一次。',
        })
        return false
      } finally {
        setThesisSaving(false)
        // 2026-06-03 W1-A R3 (Codex C1): if the panel's invalidation
        // guard fired while we were saving, the modal must close now
        // (regardless of save outcome). `reset()` was already called on
        // success; only force-close on failure/refusal.
        if (!savedSuccessfully && pendingInvalidateRef.current) {
          pendingInvalidateRef.current = false
          reset()
        }
      }
    },
    [reset, thesisQuickForm, thesisQuickFormCode, thesisSaving]
  )

  return {
    thesisQuickFormCode,
    thesisQuickForm,
    thesisQuickFormErrors,
    thesisSaving,
    isDirty,
    open,
    close,
    change,
    save,
  }
}

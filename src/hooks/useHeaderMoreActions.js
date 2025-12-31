// @ts-check
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  getOverlayDialogs,
  isOverlayRestoringFocus,
  overlayTargetAvailable,
} from '../lib/overlayIsolation.js'

// A nonmodal disclosure never registers as a modal owner. Existing owners retain
// Escape and restoration, including the frame after their DOM has been removed.
export function useHeaderMoreActions({
  isMobile,
  mobileActionsTriggerRef,
  setIsMobileActionsOpen,
  setIsMobileTabsOpen,
}) {
  const [open, setOpen] = useState(false)
  const [renderedMode, setRenderedMode] = useState(isMobile)
  // Retire the previous mode before committing a new surface. These setters
  // belong to Header itself; the layout effect below only restores DOM focus.
  if (renderedMode !== isMobile) {
    setRenderedMode(isMobile)
    setOpen(false)
    setIsMobileActionsOpen(false)
    setIsMobileTabsOpen(false)
  }
  const scopeRef = useRef(null)
  const toggleRef = useRef(null)
  const inputRef = useRef(null)
  const picking = useRef(false)
  const lastFocused = useRef(null)
  const previousMobile = useRef(isMobile)
  const lifecycle = useRef(0)

  useEffect(() => {
    lifecycle.current += 1
    const remember = () => {
      lastFocused.current = document.activeElement
    }
    document.addEventListener('focusin', remember)
    return () => {
      lifecycle.current += 1
      document.removeEventListener('focusin', remember)
    }
  }, [])

  useLayoutEffect(() => {
    if (previousMobile.current === isMobile) return
    previousMobile.current = isMobile
    // Mobile owners restore themselves. Only a departed desktop control uses
    // the new mobile toggle; never steal focus from a picker or upper owner.
    if (
      isMobile &&
      !picking.current &&
      !getOverlayDialogs().length &&
      lastFocused.current?.closest(
        '[data-testid="header-desktop-actions-panel"], [data-testid="header-desktop-more-toggle"]'
      ) &&
      !lastFocused.current.isConnected
    ) {
      mobileActionsTriggerRef.current?.focus({ preventScroll: true })
    }
  }, [isMobile, mobileActionsTriggerRef, setIsMobileActionsOpen, setIsMobileTabsOpen])

  useEffect(() => {
    if (!open || isMobile) return undefined
    let frame
    let settling = 0
    const suspended = () => picking.current || getOverlayDialogs().length > 0
    const inside = (target) => target instanceof Node && scopeRef.current?.contains(target)
    const check = () => {
      if (suspended()) settling = 2
      else if (settling) settling -= 1
      else if (
        document.hasFocus() &&
        document.activeElement !== document.body &&
        !inside(document.activeElement)
      )
        setOpen(false)
      frame = requestAnimationFrame(check)
    }
    const pointer = (event) => {
      if (!suspended() && !settling && !inside(event.target)) setOpen(false)
    }
    const key = (event) => {
      if (event.key === 'Escape' && !suspended() && !settling && inside(event.target)) {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        toggleRef.current?.focus({ preventScroll: true })
      }
    }
    frame = requestAnimationFrame(check)
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', key)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', pointer)
      document.removeEventListener('keydown', key)
    }
  }, [open, isMobile])

  const restorePicker = () => {
    picking.current = false
    if (getOverlayDialogs().length) return
    const target =
      document.querySelector('[data-testid="backup-import"]') ||
      (previousMobile.current ? mobileActionsTriggerRef.current : toggleRef.current)
    if (overlayTargetAvailable(target)) target.focus({ preventScroll: true })
  }
  useEffect(() => {
    const input = inputRef.current
    input.addEventListener('cancel', restorePicker)
    return () => input.removeEventListener('cancel', restorePicker)
  })

  const openPicker = () => {
    picking.current = true
    inputRef.current.value = ''
    inputRef.current.click()
  }
  const importFile = (event, handler) => {
    picking.current = false
    if (!event?.target?.files?.length) {
      restorePicker()
      return undefined
    }
    // A selected file hands restoration to the confirmation owner when present.
    // Only an ownerless terminal outcome may use the picker toggle fallback;
    // a vanished confirmation launcher follows its parent scope / route content.
    const control = document.querySelector('[data-testid="backup-import"]')
    if (overlayTargetAvailable(control)) control.focus({ preventScroll: true })
    const generation = lifecycle.current
    return Promise.resolve(handler?.(event)).finally(() => {
      requestAnimationFrame(() => {
        if (generation !== lifecycle.current) return
        // Rejected before any confirmation (e.g. oversized file) has no owner.
        // A completed confirmation retains its manager's pending restoration.
        if (
          !getOverlayDialogs().length &&
          !isOverlayRestoringFocus() &&
          document.activeElement === document.body
        )
          restorePicker()
      })
    })
  }

  return { open, setOpen, scopeRef, toggleRef, inputRef, openPicker, importFile }
}

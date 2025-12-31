// @ts-check
import { useLayoutEffect, useRef } from 'react'
import { registerOverlay } from '../../lib/overlayIsolation.js'

/** @param {any} settings */
export function useOverlayIsolation({ active, ...options }) {
  const latest = useRef(options)
  const captured = useRef(null)
  useLayoutEffect(() => {
    latest.current = options
  })
  useLayoutEffect(() => {
    if (!active) {
      captured.current = null
      return undefined
    }
    return registerOverlay(() => ({
      ...latest.current,
      trigger: () => latest.current.trigger?.() || captured.current,
      onCaptureTrigger: (node) => {
        if (!captured.current) captured.current = node
      },
    }))
  }, [active])
}

// Compatibility entry: all lifetimes now use the same isolation manager.
export function useModalFocusTrap({
  active,
  containerRef,
  onEscape = null,
  restoreFocusRef = null,
}) {
  useOverlayIsolation({
    active,
    container: () => containerRef.current,
    restoreFocus: () => restoreFocusRef?.current,
    onEscape,
    strictRestore: true,
  })
}

export function getFocusableNodes(root) {
  if (!root) return []
  return /** @type {HTMLElement[]} */ (
    Array.from(
      root.querySelectorAll(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter((element) => {
      const htmlElement = /** @type {HTMLElement} */ (element)
      return (
        Boolean(htmlElement) &&
        !htmlElement.hasAttribute('disabled') &&
        htmlElement.getAttribute('aria-hidden') !== 'true'
      )
    })
  )
}

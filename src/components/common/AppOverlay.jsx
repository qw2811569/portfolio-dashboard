// @ts-check
import {
  createContext,
  createElement as h,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
} from 'react'
import { createPortal } from 'react-dom'

const OverlayContext = createContext({
  register: () => {},
  unregister: () => {},
  hasBlocking: () => false,
  isBlocking: false,
  modalDepth: 0,
})

let bodyLockDepth = 0
let previousBodyOverflow = ''
let previousDocumentElementOverflow = ''
let hadDrawerOpenClass = false

export function lockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) return

  if (bodyLockDepth === 0) {
    previousBodyOverflow = document.body.style.overflow
    previousDocumentElementOverflow = document.documentElement?.style.overflow || ''
    hadDrawerOpenClass = document.body.classList.contains('drawer-open')
  }

  bodyLockDepth += 1
  document.body.style.overflow = 'hidden'
  if (document.documentElement) {
    document.documentElement.style.overflow = 'hidden'
  }
  document.body.classList.add('drawer-open')
}

export function unlockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) return
  if (bodyLockDepth <= 0) return

  bodyLockDepth -= 1
  if (bodyLockDepth > 0) return

  document.body.style.overflow = previousBodyOverflow
  if (document.documentElement) {
    document.documentElement.style.overflow = previousDocumentElementOverflow
  }
  if (!hadDrawerOpenClass) {
    document.body.classList.remove('drawer-open')
  }
}

export function __resetBodyLockForTests() {
  bodyLockDepth = 0
  previousBodyOverflow = ''
  previousDocumentElementOverflow = ''
  hadDrawerOpenClass = false

  if (typeof document === 'undefined' || !document.body) return
  document.body.style.overflow = ''
  if (document.documentElement) {
    document.documentElement.style.overflow = ''
  }
  document.body.classList.remove('drawer-open')
}

/**
 * @param {{ children?: any }} props
 */
export function OverlayProvider({ children }) {
  const [blockingIds, setBlockingIds] = useState(() => new Set())

  const register = useCallback((id) => {
    if (!id) return
    setBlockingIds((current) => {
      if (current.has(id)) return current
      const next = new Set(current)
      next.add(id)
      return next
    })
  }, [])

  const unregister = useCallback((id) => {
    if (!id) return
    setBlockingIds((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }, [])

  const value = useMemo(() => {
    const modalDepth = blockingIds.size
    const isBlocking = modalDepth > 0
    return {
      register,
      unregister,
      hasBlocking: () => isBlocking,
      isBlocking,
      modalDepth,
    }
  }, [blockingIds, register, unregister])

  return h(OverlayContext.Provider, { value }, children)
}

export function useOverlay() {
  return useContext(OverlayContext)
}

export function useOverlayBlockingStyle() {
  const { isBlocking } = useOverlay()
  return isBlocking ? { visibility: 'hidden', pointerEvents: 'none' } : {}
}

/**
 * @param {{ children?: any, kind?: any, id?: any, style?: any, className?: any, [key: string]: any }} props
 */
export function OverlayPortal({
  children,
  kind = 'blocking',
  id,
  style = {},
  className,
  ...props
}) {
  const generatedId = useId()
  const overlayId = id || `overlay-${generatedId}`
  const { register, unregister } = useOverlay()
  const isBlocking = kind === 'blocking'

  useEffect(() => {
    if (!isBlocking) return undefined
    register(overlayId)
    lockBodyScroll()
    return () => {
      unlockBodyScroll()
      unregister(overlayId)
    }
  }, [isBlocking, overlayId, register, unregister])

  if (typeof document === 'undefined' || !document.body) return null

  return createPortal(
    h(
      'div',
      {
        className,
        'data-overlay-kind': kind,
        style: {
          position: 'fixed',
          inset: 0,
          zIndex: isBlocking ? 1200 : 1100,
          ...style,
        },
        ...props,
      },
      children
    ),
    document.body
  )
}

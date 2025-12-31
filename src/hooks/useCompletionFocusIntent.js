// @ts-check
import { useCallback, useEffect, useRef, useState } from 'react'

/** No TTL: valid until consumed or explicitly superseded by user/scope/navigation. */
export function createCompletionFocusIntent(scope, ownerDocument = document) {
  const intent = { scope, valid: true, consume: () => false, cancel: () => {} }
  const cancel = () => {
    intent.valid = false
    for (const event of ['pointerdown', 'keydown', 'focusin'])
      ownerDocument.removeEventListener(event, cancel, true)
  }
  intent.cancel = cancel
  intent.consume = () => {
    const valid = intent.valid
    cancel()
    return valid
  }
  for (const event of ['pointerdown', 'keydown', 'focusin'])
    ownerDocument.addEventListener(event, cancel, true)
  return intent
}

export function useCompletionFocusIntent({ scope, portfolioId = null, tab, setTab }) {
  const current = useRef(null)
  const confirmedBook = useRef({ scope, portfolioId })
  useEffect(() => {
    if (scope != null || confirmedBook.current.portfolioId !== portfolioId)
      confirmedBook.current = { scope, portfolioId }
  }, [scope, portfolioId])
  const [intent, setIntent] = useState(null)
  useEffect(() => {
    if (
      current.current &&
      ((scope != null && current.current.scope !== scope) || tab !== 'holdings')
    )
      current.current.cancel()
  }, [scope, tab])
  useEffect(() => () => current.current?.cancel(), [portfolioId])
  const open = useCallback(() => {
    current.current?.cancel()
    const requestedScope =
      scope ??
      (confirmedBook.current.portfolioId === portfolioId ? confirmedBook.current.scope : null)
    const next = createCompletionFocusIntent(requestedScope)
    current.current = next
    setIntent(next)
    setTab('holdings')
    if (portfolioId && typeof window !== 'undefined') {
      const path = `/portfolio/${encodeURIComponent(portfolioId)}/holdings`
      // A real portfolio switch may leave the previous portfolio's path. This
      // explicit CTA owns navigation to the currently selected portfolio.
      if (window.location.pathname !== path)
        window.history.pushState(
          window.history.state,
          '',
          `${path}${window.location.search}${window.location.hash}`
        )
    }
  }, [scope, portfolioId, setTab])
  return { intent: intent?.scope === scope && tab === 'holdings' ? intent : null, open }
}

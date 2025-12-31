// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { completionBook } from '../../src/lib/holdingCompletion.js'
import { completionReadings, holding } from '../fixtures/holding-completion.js'
import {
  createCompletionFocusIntent,
  useCompletionFocusIntent,
} from '../../src/hooks/useCompletionFocusIntent.js'
afterEach(cleanup)
it('lazy focus has no TTL, consumes once, user focus/pointer/keyboard each cancel', () => {
  vi.useFakeTimers()
  const intent = createCompletionFocusIntent('scope')
  vi.advanceTimersByTime(3600000)
  expect(intent.consume()).toBe(true)
  expect(intent.consume()).toBe(false)
  for (const name of ['focusin', 'pointerdown', 'keydown']) {
    const next = createCompletionFocusIntent('scope')
    document.dispatchEvent(new Event(name))
    expect(next.consume()).toBe(false)
  }
  vi.useRealTimers()
})
it('scope/navigation invalidates; same-page CTA replaces the previous intent', () => {
  const setTab = vi.fn()
  const { result, rerender } = renderHook(
    (props) => useCompletionFocusIntent({ ...props, setTab }),
    { initialProps: { scope: 'a', tab: 'holdings' } }
  )
  act(() => result.current.open())
  const first = result.current.intent
  act(() => result.current.open())
  expect(first.valid).toBe(false)
  const second = result.current.intent
  rerender({ scope: 'b', tab: 'holdings' })
  expect(second.valid).toBe(false)
  act(() => result.current.open())
  const third = result.current.intent
  rerender({ scope: 'b', tab: 'dashboard' })
  expect(third.valid).toBe(false)
  expect(setTab).toHaveBeenCalledWith('holdings')
})

it('an explicit CTA writes the selected portfolio path after a real portfolio switch left an older URL', () => {
  window.history.replaceState({}, '', '/portfolio/me/dashboard')
  const setTab = vi.fn()
  const { result } = renderHook(() =>
    useCompletionFocusIntent({ scope: 'other-book', portfolioId: 'other', tab: 'holdings', setTab })
  )
  act(() => result.current.open())
  expect(window.location.pathname).toBe('/portfolio/other/holdings')
  expect(setTab).toHaveBeenCalledWith('holdings')
})

it('a pending lazy focus intent survives price-only read generations', () => {
  const setTab = vi.fn()
  const { result, rerender } = renderHook(
    ({ version, price }) => {
      const { viewScope } = completionBook(
        completionReadings([holding('2330', { price })], 'me', version),
        'me'
      )
      return useCompletionFocusIntent({ scope: viewScope, tab: 'holdings', setTab })
    },
    { initialProps: { version: 1, price: 100 } }
  )
  act(() => result.current.open())
  const pending = result.current.intent
  rerender({ version: 2, price: 101 })
  expect(result.current.intent).toBe(pending)
  expect(pending.consume()).toBe(true)
})

it('pauses pending focus while the book is unconfirmed, but a portfolio change cancels it', () => {
  const setTab = vi.fn()
  const { result, rerender } = renderHook(
    (props) => useCompletionFocusIntent({ ...props, tab: 'holdings', setTab }),
    { initialProps: { scope: 'book-a', portfolioId: 'me' } }
  )
  act(() => result.current.open())
  const pending = result.current.intent
  rerender({ scope: null, portfolioId: 'me' })
  expect(result.current.intent).toBeNull()
  expect(pending.valid).toBe(true)
  rerender({ scope: 'book-a', portfolioId: 'me' })
  expect(result.current.intent).toBe(pending)
  rerender({ scope: null, portfolioId: 'other' })
  expect(pending.valid).toBe(false)
})

it('CTA during a pending reread binds the last confirmed book and waits for confirmation', () => {
  const setTab = vi.fn()
  const { result, rerender } = renderHook(
    (props) => useCompletionFocusIntent({ ...props, tab: 'holdings', setTab }),
    { initialProps: { scope: 'book-a', portfolioId: 'me' } }
  )
  rerender({ scope: null, portfolioId: 'me' })
  act(() => result.current.open())
  expect(result.current.intent).toBeNull()
  rerender({ scope: 'book-a', portfolioId: 'me' })
  expect(result.current.intent.scope).toBe('book-a')
  expect(result.current.intent.consume()).toBe(true)
})

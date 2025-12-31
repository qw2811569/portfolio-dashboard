// @vitest-environment jsdom

/**
 * Regression test for the crash documented in PR #432.1 diagnostic
 * `1781097225289-e59c33`:
 *
 *   `Error: No QueryClient set, use QueryClientProvider to set one`
 *
 * before the fix in App.jsx. ChipsPanel was the first panel under the
 * main AppShellFrame tree to call `useQuery`, exposing the missing
 * provider around the canonical App.jsx tree.
 *
 * This test does NOT render App (heavy) — it asserts the structure: App
 * exports a top-level QueryClientProvider before AppShellFrame mounts.
 */

import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { useQuery } from '@tanstack/react-query'

vi.mock('../src/components/AppShellFrame.jsx', () => ({
  default: function MockAppShellFrame() {
    // If a QueryClient is in scope, useQuery does NOT throw the
    // "No QueryClient set" error during render — it just returns a
    // pending state. So we can call useQuery here to assert the
    // provider is wired correctly.
    const q = useQuery({
      queryKey: ['__queryclient-presence-probe__'],
      queryFn: () => Promise.resolve(null),
      enabled: false,
    })
    return <div data-testid="frame-probe">{q.status}</div>
  },
}))

vi.mock('../src/components/common/AppOverlay.jsx', () => ({
  OverlayProvider: ({ children }) => <>{children}</>,
}))

vi.mock('../src/hooks/useAppRuntime.js', () => ({
  useAppRuntime: () => ({}),
}))

const { default: App } = await import('../src/App.jsx')

describe('App · top-level QueryClientProvider', () => {
  it('renders without throwing "No QueryClient set" (proves provider scopes AppShellFrame)', () => {
    const markup = renderToStaticMarkup(<App />)
    expect(markup).toContain('data-testid="frame-probe"')
    // useQuery returned a status string, NOT a thrown error
    expect(markup).toMatch(/(pending|idle|error|success|loading)/)
  })
})

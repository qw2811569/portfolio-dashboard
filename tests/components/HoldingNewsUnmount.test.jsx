// @ts-check
// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const observed = vi.hoisted(() => ({ adopted: [] }))
// Observe real React state setters; preserve the hook implementation and render path.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    useState(initial) {
      const [value, setValue] = actual.useState(initial)
      return [
        value,
        (next) => {
          if (next?.payload && next?.provenance) observed.adopted.push(next)
          setValue(next)
        },
      ]
    },
  }
})
import { HoldingNewsRuntimeHarness } from '../fixtures/holdingNewsRuntimeHarness.jsx'
import { __resetNewsFeedRequestCacheForTests } from '../../src/lib/newsPanelHelpers.js'

const data = {
  items: [],
  qualityPolicyMode: 'off',
  coverage: { byStock: { 2330: { emptyReason: 'cap-truncated' } } },
}
const response = () => ({ ok: true, json: async () => data })
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('unmount detaches the actual snapshot adopter, with a mounted positive control', async () => {
  __resetNewsFeedRequestCacheForTests()
  window.localStorage.clear()
  window.history.replaceState({}, '', '/portfolio/me/holdings')
  let resolveFeed
  let pending = false
  vi.stubGlobal(
    'fetch',
    vi.fn((url) =>
      String(url).includes('/api/news-feed')
        ? pending
          ? new Promise((done) => {
              resolveFeed = done
            })
          : Promise.resolve(response())
        : Promise.resolve({ ok: true, json: async () => ({ prices: {}, items: [], events: [] }) })
    )
  )
  const mounted = render(<HoldingNewsRuntimeHarness />)
  fireEvent.click(
    await screen.findByTestId('holdings-glance-spectrum-bar-2330', {}, { timeout: 20000 })
  )
  await screen.findByText(
    '系統有抓到 2330 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。',
    {},
    { timeout: 20000 }
  )
  expect(observed.adopted.length).toBeGreaterThan(0)
  mounted.unmount()
  __resetNewsFeedRequestCacheForTests()
  pending = true
  observed.adopted = []
  const unmounted = render(<HoldingNewsRuntimeHarness />)
  fireEvent.click(
    await screen.findByTestId('holdings-glance-spectrum-bar-2330', {}, { timeout: 20000 })
  )
  expect(screen.getByTestId('industry-news-card')).toHaveTextContent(
    '這一版沒有 台積電 的產業新聞。'
  )
  unmounted.unmount()
  await act(async () => {
    resolveFeed(response())
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(observed.adopted).toEqual([])
}, 30000)

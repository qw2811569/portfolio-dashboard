// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useHoldingCompletion } from '../../src/hooks/useHoldingCompletion.js'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'
const { pending } = vi.hoisted(() => ({ pending: [] }))
vi.mock('../../src/lib/holdingCompletion.js', async (original) => ({
  ...(await original()),
  readCompletionHistory: (pid) => new Promise((resolve) => pending.push({ pid, resolve })),
}))
afterEach(() => {
  cleanup()
  pending.length = 0
})
it('a late history read cannot cross portfolio or holding-version boundaries', async () => {
  const initialProps = {
    portfolioId: 'me',
    readings: completionReadings([holding()]),
    datasetPortfolioId: 'me',
    targets: {},
    fundamentals: {},
    dossiers: [],
  }
  const { result, rerender } = renderHook((props) => useHoldingCompletion(props), { initialProps })
  expect(result.current.status).toBe('補齊狀態尚未確認。')
  const old = pending.shift()
  rerender({
    ...initialProps,
    portfolioId: 'other',
    readings: completionReadings([holding()], 'other'),
    datasetPortfolioId: 'me',
  })
  await act(async () => old.resolve(history()))
  expect(result.current.count).toBe(0)
  await act(async () => pending.shift().resolve(history()))
  await waitFor(() => expect(result.current.count).toBe(1))
  rerender({ ...initialProps, readings: completionReadings([holding('2317')], 'me', 2) })
  expect(result.current.count).toBe(0)
  await act(async () => pending.shift().resolve(history()))
  await waitFor(() => expect(result.current.rows[0].code).toBe('2317'))
})

it('equal dataset records from a recomputing caller settle once, while changed records invalidate history', async () => {
  const readings = completionReadings([holding()])
  const { result, rerender } = renderHook(
    ({ edited }) =>
      useHoldingCompletion({
        portfolioId: 'me',
        readings,
        datasetPortfolioId: 'me',
        dossiers: [],
        targets: edited ? { 2330: { reports: [] } } : {},
        fundamentals: {},
      }),
    { initialProps: { edited: false } }
  )
  expect(pending).toHaveLength(1)
  await act(async () => pending.shift().resolve(history()))
  expect(result.current.count).toBe(1)
  expect(pending).toHaveLength(0)
  rerender({ edited: false })
  expect(result.current.count).toBe(1)
  expect(pending).toHaveLength(0)
  rerender({ edited: true })
  expect(result.current.count).toBe(0)
  expect(pending).toHaveLength(1)
  await act(async () => pending.shift().resolve(history()))
  expect(result.current.count).toBe(1)
  expect(pending).toHaveLength(0)
})

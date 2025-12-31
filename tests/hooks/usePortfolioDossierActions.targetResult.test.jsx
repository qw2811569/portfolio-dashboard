// @vitest-environment jsdom
import React, { StrictMode } from 'react'
import { act, renderHook } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { useAppRuntimeState } from '../../src/hooks/useAppRuntimeState.js'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
const row = (target = 120) => ({
  code: 'SYNTH',
  firm: 'Firm A',
  target,
  date: '2026-10-09',
  sourceUrl: 'https://example.test/report',
  // Only a row that proves its own day can conflict.
  provenance: {
    evidenceKind: 'original-source-matched',
    binding: {
      code: 'SYNTH',
      firm: 'Firm A',
      target,
      reportDate: '2026-10-09',
      source: 'https://example.test/report',
    },
  },
})
describe('target action synchronous status and rendered state', () => {
  it('uses current store for two actions in one render batch under StrictMode', async () => {
    const flashSaved = vi.fn()
    const { result } = renderHook(
      () => {
        const runtime = useAppRuntimeState()
        const actions = usePortfolioDossierActions({
          targetStore: runtime.refs.targetStore,
          setTargets: runtime.runtimeSetters.setTargets,
          flashSaved,
        })
        return { ...runtime, ...actions }
      },
      { wrapper: ({ children }) => <StrictMode>{children}</StrictMode> }
    )
    let first, second
    act(() => {
      first = result.current.upsertTargetReport(row())
      second = result.current.upsertTargetReport(row(140))
    })
    expect(first).toMatchObject({
      status: 'saved',
      committedCount: 1,
      persistedCount: 0,
      persistenceStatus: 'pending',
    })
    expect(second).toMatchObject({ status: 'conflict', committedCount: 0, deferredCount: 0 })
    expect(second.transactionId).not.toBe(first.transactionId)
    expect(result.current.targets.SYNTH.reports.map((r) => r.target)).toEqual([120])
    expect(result.current.targets.SYNTH.targetConflicts).toHaveLength(1)
    expect(
      flashSaved.mock.calls.some(
        ([message]) => message === 'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標'
      )
    ).toBe(true)
    expect((await first.persistence).persistenceStatus).toBe('failed')
  })
  it('invalid batch never partially commits valid first row', () => {
    const { result } = renderHook(() => {
      const state = useAppRuntimeState()
      return { ...state, ...usePortfolioDossierActions({ targetStore: state.refs.targetStore }) }
    })
    let receipt
    act(() => {
      receipt = result.current.upsertTargetReport([row(), row(false)])
    })
    expect(receipt.status).toBe('invalid')
    expect(result.current.targets).toEqual({})
  })
})

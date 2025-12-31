// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useHoldingsThesisFormState } from '../../src/hooks/useHoldingsThesisFormState.js'

describe('hooks/useHoldingsThesisFormState', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('opens a draft without touching row expansion state', () => {
    const setExpandedStock = vi.fn()
    const { result } = renderHook(() => useHoldingsThesisFormState())

    act(() => {
      result.current.open({
        code: '2330',
        holdingMaybe: { code: '2330', name: '台積電', setExpandedStock },
        dossierMaybe: {
          thesis: {
            summary: 'AI 需求延續',
            expectation: '先進封裝滿載',
            invalidation: 'CoWoS 訂單轉弱',
          },
        },
      })
    })

    expect(setExpandedStock).not.toHaveBeenCalled()
    expect(result.current.thesisQuickFormCode).toBe('2330')
    expect(result.current.thesisQuickForm).toEqual({
      reason: 'AI 需求延續',
      expectation: '先進封裝滿載',
      invalidation: 'CoWoS 訂單轉弱',
    })
  })

  it('changes field state and clears that field error', async () => {
    const { result } = renderHook(() => useHoldingsThesisFormState())

    act(() => {
      result.current.open({ code: '2330' })
    })
    await act(async () => {
      await result.current.save({ onUpsertThesis: vi.fn() })
    })
    expect(result.current.thesisQuickFormErrors.reason).toBe('請填寫進場理由')

    act(() => {
      result.current.change('reason', 'AI 需求延續')
    })

    expect(result.current.thesisQuickForm.reason).toBe('AI 需求延續')
    expect(result.current.thesisQuickFormErrors.reason).toBe('')
  })

  it('validates and saves through onUpsertThesis, then closes on success', async () => {
    const onUpsertThesis = vi.fn(async () => ({ success: true }))
    const { result } = renderHook(() => useHoldingsThesisFormState())

    act(() => {
      result.current.open({ code: '2330' })
      result.current.change('reason', 'AI 需求延續')
      result.current.change('expectation', '先進封裝滿載')
      result.current.change('invalidation', 'CoWoS 訂單轉弱')
    })
    await act(async () => {
      await result.current.save({ onUpsertThesis })
    })

    expect(onUpsertThesis).toHaveBeenCalledWith('2330', {
      reason: 'AI 需求延續',
      expectation: '先進封裝滿載',
      invalidation: 'CoWoS 訂單轉弱',
    })
    expect(result.current.thesisQuickFormCode).toBe('')
    expect(result.current.thesisQuickForm).toBeNull()
  })

  it('keeps the form open and marks a field error on save failure', async () => {
    const onUpsertThesis = vi.fn(async () => ({ success: false }))
    const { result } = renderHook(() => useHoldingsThesisFormState())

    act(() => {
      result.current.open({ code: '2330' })
      result.current.change('reason', 'AI 需求延續')
      result.current.change('invalidation', 'CoWoS 訂單轉弱')
    })
    await act(async () => {
      await result.current.save({ onUpsertThesis })
    })

    expect(result.current.thesisQuickFormCode).toBe('2330')
    expect(result.current.thesisQuickFormErrors.reason).toBe('這次沒有存進去，稍後再試一次。')
  })

  it('closes clean forms directly and confirms dirty closes', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const { result } = renderHook(() => useHoldingsThesisFormState())

    act(() => {
      result.current.open({ code: '2330' })
    })
    act(() => {
      result.current.close()
    })
    expect(confirm).not.toHaveBeenCalled()
    expect(result.current.thesisQuickFormCode).toBe('')

    act(() => {
      result.current.open({ code: '2330' })
      result.current.change('reason', 'AI 需求延續')
    })
    act(() => {
      result.current.close()
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(result.current.thesisQuickFormCode).toBe('2330')

    confirm.mockReturnValue(true)
    act(() => {
      result.current.close()
    })
    expect(result.current.thesisQuickFormCode).toBe('')
  })
})

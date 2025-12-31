// @vitest-environment jsdom
import React, { useState, StrictMode } from 'react'
import { renderHook, act } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { resolveOperationalTarget } from '../../src/lib/targetConsensus.js'
function setup() {
  return renderHook(
    () => {
      const [holdings, setHoldings] = useState([
        { code: 'SYNTH', price: 100, qty: 1000, cost: 80, targetPrice: 150, asOf: '2026-10-10' },
      ])
      const [targets, setTargets] = useState({
        SYNTH: { targetPrice: 150, reports: [{ firm: 'OCR', target: 150 }] },
      })
      return { holdings, targets, ...usePortfolioDossierActions({ setHoldings, setTargets }) }
    },
    { wrapper: ({ children }) => <StrictMode>{children}</StrictMode> }
  )
}
describe('personal target actual onChange boundary', () => {
  it('does not grant origin on focus, same value, formatting-only or rerender', () => {
    const { result, rerender } = setup()
    act(() => result.current.updateTargetPrice('SYNTH', '150.00'))
    rerender()
    expect(result.current.holdings[0].targetOrigin).toBeUndefined()
    expect(result.current.targets.SYNTH.targetOrigin).toBeUndefined()
    expect(resolveOperationalTarget(result.current.holdings[0], {})).toBeNull()
  })
  it('binds an actual effective value change; survives subsequent same-value callback', () => {
    const { result } = setup()
    act(() => result.current.updateTargetPrice('SYNTH', '160'))
    expect(result.current.holdings[0].targetOrigin).toEqual({
      kind: 'owner-personal',
      code: 'SYNTH',
      value: 160,
      entryPoint: 'personal-target-field',
    })
    expect(result.current.targets.SYNTH.targetOrigin).toEqual(
      result.current.holdings[0].targetOrigin
    )
    const origin = result.current.holdings[0].targetOrigin
    act(() => result.current.updateTargetPrice('SYNTH', 160))
    expect(result.current.holdings[0].targetOrigin).toEqual(origin)
    expect(resolveOperationalTarget(result.current.holdings[0], {})).toMatchObject({
      source: 'personal',
      value: 160,
    })
  })
  it('clearing a field cannot create an actionable zero or null personal target', () => {
    const { result } = setup()
    act(() => result.current.updateTargetPrice('SYNTH', ''))
    expect(resolveOperationalTarget(result.current.holdings[0], {})).toBeNull()
    expect(result.current.targets.SYNTH.reports).toHaveLength(1)
  })
})

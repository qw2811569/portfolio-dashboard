import { describe, expect, it } from 'vitest'
import {
  VIEW_MODE_RULES,
  resolveViewMode,
  isViewModeEnabled,
} from '../../src/lib/viewModeContract.js'

describe('viewModeContract', () => {
  it('resolves 9990 portfolio to insider-compressed', () => {
    expect(resolveViewMode({ portfolio: { id: '9990' }, currentUser: 'me' })).toBe(
      'insider-compressed'
    )
  })

  it('resolves live 示範乙 aliases to insider-compressed even with random ids', () => {
    expect(
      resolveViewMode({ portfolio: { id: 'p-random', name: '示範乙' }, currentUser: 'me' })
    ).toBe('insider-compressed')
    expect(
      resolveViewMode({
        portfolio: { id: 'p-random', displayName: '示範乙組合' },
        currentUser: 'me',
      })
    ).toBe('insider-compressed')
  })

  it('resolves me portfolio to owner when current user matches owner', () => {
    expect(resolveViewMode({ portfolio: { id: 'me', isOwner: true }, currentUser: 'me' })).toBe(
      'owner'
    )
  })

  it('resolves me portfolio to retail when current user is different', () => {
    expect(resolveViewMode({ portfolio: { id: 'me', isOwner: true }, currentUser: 'other' })).toBe(
      'retail'
    )
  })

  it('exposes insider-compressed rule toggles for aggregate-only surfaces', () => {
    expect(isViewModeEnabled('showPerStockDiff', 'insider-compressed')).toBe(false)
    expect(VIEW_MODE_RULES.showComplianceNote['insider-compressed']).toBe(true)
  })

  // B-019 (full-sweep 2026-05-25): `showHoldingsRows` drives the
  // HoldingsTable aggregate-only branch. Owner + retail keep the
  // per-stock row list; insider-compressed flips to the aggregate-
  // only panel. Lock the contract here so a future contributor
  // can't silently widen insider exposure by flipping the bit.
  it('B-019: showHoldingsRows is true for owner / retail, false for insider-compressed', () => {
    expect(isViewModeEnabled('showHoldingsRows', 'owner')).toBe(true)
    expect(isViewModeEnabled('showHoldingsRows', 'retail')).toBe(true)
    expect(isViewModeEnabled('showHoldingsRows', 'insider-compressed')).toBe(false)
  })
})

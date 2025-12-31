import { describe, expect, it } from 'vitest'
import { displayPortfolioName } from '../../src/lib/portfolioDisplay.js'

describe('displayPortfolioName', () => {
  it('maps known portfolio aliases to human labels', () => {
    expect(displayPortfolioName({ id: 'me' })).toBe('小奎主要投資')
    expect(displayPortfolioName({ name: '我' })).toBe('小奎主要投資')
    expect(displayPortfolioName({ id: 'ajoe734' })).toBe('小奎主要投資')
    expect(displayPortfolioName({ name: '示範乙' })).toBe('示範乙組合')
    expect(displayPortfolioName({ id: 'demoinsider' })).toBe('示範乙組合')
  })

  it('prefers a human label over the raw id when both exist', () => {
    expect(displayPortfolioName({ id: 'P-MO4WQZ7G', name: '示範乙' })).toBe('示範乙組合')
    expect(displayPortfolioName({ id: 'user-ajoe734', name: '小奎主要投資' })).toBe('小奎主要投資')
  })

  it('never returns internal portfolio ids or debug templates', () => {
    expect(displayPortfolioName({ id: 'P-MO4WQZ7G' })).toBe('投組')
    expect(displayPortfolioName({ id: 'pf_internal_123' })).toBe('投組')
    expect(displayPortfolioName({ id: 'portfolio_hidden_456' })).toBe('投組')
    expect(displayPortfolioName({ id: 'user-secret-789' })).toBe('投組')
    expect(displayPortfolioName({ displayName: '組合 P-MO4WQZ7G' })).toBe('投組')
  })

  it('SWEEP-15 (#19): keeps a user-typed name that merely CONTAINS an id-shaped substring', () => {
    // The bug: isInternalPortfolioToken's /\bP-[A-Z0-9]+\b/i matched "P-2330 觀察" and collapsed it to
    // "投組". A free-text name must survive unless it exactly equals a raw internal id.
    expect(displayPortfolioName({ id: 'p-l9k2x4f1', name: 'P-2330 觀察' })).toBe('P-2330 觀察')
    expect(displayPortfolioName({ id: 'p-x9', name: 'PF-tech 科技股' })).toBe('PF-tech 科技股')
    expect(displayPortfolioName({ id: 'p-x9', name: 'user-研究組' })).toBe('user-研究組')
  })

  it('SWEEP-15 (#19): still hides a name that IS the leaked raw internal id', () => {
    // Name equal to the id → not a user label → fall through to alias/投組.
    expect(displayPortfolioName({ id: 'p-l9k2x4f1', name: 'p-l9k2x4f1' })).toBe('投組')
    expect(displayPortfolioName({ id: 'P-MO4WQZ7G', portfolioId: 'P-MO4WQZ7G', name: 'P-MO4WQZ7G' })).toBe(
      '投組'
    )
  })

  it('SWEEP-15 (#19): hides a name that is a CASE-VARIANT of the raw id (matches old /i regex)', () => {
    // The old isInternalPortfolioToken used /i; the id-set comparison must stay case-insensitive so a
    // case-drifted raw id (name 'p-mo4wqz7g' vs id 'P-MO4WQZ7G') is still recognized as a leaked id.
    expect(displayPortfolioName({ id: 'P-MO4WQZ7G', name: 'p-mo4wqz7g' })).toBe('投組')
    expect(displayPortfolioName({ id: 'pf_internal_123', name: 'PF_INTERNAL_123' })).toBe('投組')
  })
})

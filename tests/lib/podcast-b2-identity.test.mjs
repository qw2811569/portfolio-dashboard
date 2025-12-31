import { describe, it, expect } from 'vitest'
import { buildB2Identity } from '../../scripts/lib/podcast-b2-identity.mjs'

// Real TaiwanStockInfo shape (live-probed 2026-07-23): {industry_category, stock_id,
// stock_name, type, date}. `type`='twse', ETFs carry industry_category='ETF'.
const info = (over = {}) => ({ industry_category: '水泥工業', stock_id: '1101', stock_name: '台泥', type: 'twse', date: '2026-07-23', ...over })
const WINDOW = { startDate: '2024-06-25', asOfDate: '2024-07-05' }
const args = (over = {}) => ({ code: '1101', stockInfoRows: [info()], firstTradingDate: '2010-01-04', window: WINDOW, ...over })

describe('buildB2Identity — attestation from FinMind TaiwanStockInfo + first-trading-date', () => {
  it('a listed TWSE equity → status ok with a bound, window-covering attestation', () => {
    const id = buildB2Identity(args())
    expect(id.status).toBe('ok')
    expect(id.code).toBe('1101')
    expect(id.market).toBe('twse')
    expect(id.security_type).toBe('equity')
    expect(id.valid_from).toBe('2010-01-04')
    expect(id.valid_from <= WINDOW.startDate).toBe(true)
    expect(id.valid_through).toBe('2026-07-23')
    expect(id.valid_through >= WINDOW.asOfDate).toBe(true)
    expect(id.no_transition).toBe(true)
    expect(Object.isFrozen(id)).toBe(true)
  })
  it('an ETF (industry_category ETF, 00-code) → security_type etf, ok', () => {
    const id = buildB2Identity({ code: '0050', stockInfoRows: [info({ industry_category: 'ETF', stock_id: '0050', stock_name: '元大台灣50' })], firstTradingDate: '2003-06-30', window: WINDOW })
    expect(id.status).toBe('ok')
    expect(id.security_type).toBe('etf')
  })
  it('a special-share code with a trailing digit (2887Z1) → ok equity', () => {
    const id = buildB2Identity({ code: '2887Z1', stockInfoRows: [info({ industry_category: '金融保險', stock_id: '2887Z1', stock_name: '台新新光己特' })], firstTradingDate: '2020-01-01', window: WINDOW })
    expect(id.status).toBe('ok')
    expect(id.security_type).toBe('equity')
  })

  it('absent from registry → unverified (delisted/unknown)', () => {
    const id = buildB2Identity(args({ stockInfoRows: [] }))
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:not-in-registry')
  })
  it('multi-row same identity, only industry_category differs (umbrella + sub-sector) → collapses to ok', () => {
    // Live 2026-07-23: 9/12 twse tracked codes return 2 rows (e.g. 8046 = 電子工業|電子零組件業).
    const id = buildB2Identity(
      args({
        code: '8046',
        stockInfoRows: [
          info({ stock_id: '8046', stock_name: '南電', industry_category: '電子工業' }),
          info({ stock_id: '8046', stock_name: '南電', industry_category: '電子零組件業' }),
        ],
      })
    )
    expect(id.status).toBe('ok')
    expect(id.security_type).toBe('equity')
    expect(id.valid_through).toBe('2026-07-23')
  })
  it('rows with an EMPTY-STRING stock_name → unverified name-divergence (name must be present, Qwen F1)', () => {
    const id = buildB2Identity(args({ stockInfoRows: [info({ stock_name: '' }), info({ stock_name: '', industry_category: '其他' })] }))
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:name-divergence')
  })
  it('multi-row with a NAME divergence (rename observed in-snapshot) → unverified, fail closed', () => {
    const id = buildB2Identity(
      args({ stockInfoRows: [info({ stock_name: '台泥' }), info({ stock_name: '台灣水泥', industry_category: '其他' })] })
    )
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:name-divergence')
  })
  it('multi-row with an ETF-flag divergence (one ETF, one equity sector) → unverified type-divergence', () => {
    const id = buildB2Identity(
      args({ stockInfoRows: [info({ industry_category: 'ETF' }), info({ industry_category: '水泥工業' })] })
    )
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:type-divergence')
  })
  it('multi-row with TWO distinct snapshot dates (registry in motion) → unverified multi-snapshot', () => {
    const id = buildB2Identity(
      args({ stockInfoRows: [info({ date: '2026-07-23', industry_category: '水泥工業' }), info({ date: '2026-07-22', industry_category: '其他' })] })
    )
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:multi-snapshot')
  })
  it('multi-row with TWO distinct types (twse + tpex) → unverified ambiguous-market', () => {
    const id = buildB2Identity(
      args({ stockInfoRows: [info({ type: 'twse', industry_category: '水泥工業' }), info({ type: 'tpex', industry_category: '其他' })] })
    )
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:ambiguous-market')
  })
  it('an OTC (tpex) code → unverified (market unsupported, stays incomplete)', () => {
    const id = buildB2Identity(args({ stockInfoRows: [info({ type: 'tpex' })] }))
    expect(id.status).toBe('unverified')
    expect(id.reason).toContain('unsupported-market')
  })
  it('an in-window IPO (first trade after window start) → unverified', () => {
    const id = buildB2Identity(args({ firstTradingDate: '2024-06-28' })) // > startDate 2024-06-25
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:listed-after-window-start')
  })
  it('no first-trading-date lower bound → unverified', () => {
    const id = buildB2Identity(args({ firstTradingDate: null }))
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:no-listing-lower-bound')
  })
  it('a registry snapshot that predates the window end → unverified', () => {
    const id = buildB2Identity(args({ stockInfoRows: [info({ date: '2024-07-01' })], window: { startDate: '2024-06-25', asOfDate: '2024-07-05' } }))
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:snapshot-before-window-end')
  })
  it('a type/code divergence (00-code but not ETF industry) → unverified', () => {
    const id = buildB2Identity({ code: '0050', stockInfoRows: [info({ industry_category: '水泥工業', stock_id: '0050' })], firstTradingDate: '2003-06-30', window: WINDOW })
    expect(id.status).toBe('unverified')
    expect(id.reason).toBe('identity:type-code-divergence')
  })
  it('a composite code / invalid window → unverified, fail closed', () => {
    expect(buildB2Identity(args({ code: ['1101'] })).status).toBe('unverified')
    expect(buildB2Identity(args({ window: { startDate: '2024-07-05', asOfDate: '2024-06-25' } })).reason).toBe('identity:invalid-window')
  })
})

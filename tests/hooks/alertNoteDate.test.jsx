// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { usePortfolioDerivedData } from '../../src/hooks/usePortfolioDerivedData.js'
import { APP_RUNTIME_CORE_LIFECYCLE_HELPERS } from '../../src/hooks/useAppRuntimeHelperCatalog.js'
import {
  getHoldingCostBasis,
  getHoldingMarketValue,
  getHoldingReturnPct,
  getHoldingUnrealizedPnl,
  normalizeHoldings,
} from '../../src/lib/holdings.js'
import { isClosedEvent, parseFlexibleDate } from '../../src/lib/eventUtils.js'
import {
  formatDateToStorageDate,
  getTaipeiClock,
  todayStorageDate,
} from '../../src/lib/datetime.js'

const makeHelpers = () => ({
  ...APP_RUNTIME_CORE_LIFECYCLE_HELPERS,
  getHoldingMarketValue,
  getHoldingCostBasis,
  getHoldingUnrealizedPnl,
  getHoldingReturnPct,
  isClosedEvent,
  parseFlexibleDate,
  todayStorageDate,
  formatDateToStorageDate,
  getTaipeiClock,
  parseStoredDate: (v) => (v ? new Date(v) : null),
  readStorageValue: () => null,
  pfKey: (pid, suffix) => `pf-${pid}-${suffix}`,
})

const makeConstants = () => ({
  OWNER_PORTFOLIO_ID: 'me',
  PORTFOLIO_VIEW_MODE: 'portfolio',
  OVERVIEW_VIEW_MODE: 'overview',
  POST_CLOSE_SYNC_MINUTES: 815,
  STOCK_META: {},
  C: { amber: '#f59e0b', olive: '#84cc16', textMute: '#888' },
  IND_COLOR: {},
  PORTFOLIO_ALIAS_TO_SUFFIX: {},
  NEWS_EVENTS: [],
  DEFAULT_PORTFOLIO_NOTES: {},
  APP_LABELS: { allFilter: '全部' },
})

const derivedProps = (holdings) => ({
  holdings,
  watchlist: [],
  sortBy: 'value',
  holdingDossiers: [],
  targets: {},
  fundamentals: {},
  analystReports: {},
  theses: [],
  newsEvents: [],
  researchHistory: [],
  strategyBrain: null,
  marketPriceCache: null,
  marketPriceSync: null,
  activePortfolioId: 'me',
  portfolioSummaries: [{ id: 'me', name: '測試組合' }],
  viewMode: 'portfolio',
  portfolioNotes: {},
  reportRefreshMeta: {},
  helpers: makeHelpers(),
  constants: makeConstants(),
})

describe('D-19 · reminder notes persist alertUpdatedAt and label undated legacy notes honestly', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const store = new Map()
    const ls = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() {
        return store.size
      },
      clear: () => store.clear(),
    }
    vi.stubGlobal('localStorage', ls)
    Object.defineProperty(window, 'localStorage', { configurable: true, value: ls })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('writes alertUpdatedAt on save and reads it back as 12/24 寫的 on the next day', () => {
    vi.setSystemTime(new Date('2026-12-24T10:00:00+08:00'))
    let holdings = normalizeHoldings([
      { code: '1101', name: '甲股', qty: 1000, cost: 100, price: 110 },
    ])
    const setHoldings = (updater) => {
      holdings = typeof updater === 'function' ? updater(holdings) : updater
      window.localStorage.setItem('pf-me-holdings-v2', JSON.stringify(holdings))
    }

    const { result: actions } = renderHook(() =>
      usePortfolioDossierActions({ setHoldings, marketQuotes: {} })
    )
    act(() => {
      actions.current.updateAlert('1101', '跌破月線')
    })

    const saved = JSON.parse(window.localStorage.getItem('pf-me-holdings-v2'))
    expect(saved[0].alert).toBe('跌破月線')
    expect(saved[0].alertUpdatedAt).toBe('2026-12-24')

    vi.setSystemTime(new Date('2026-12-25T10:00:00+08:00'))
    const { result: derived } = renderHook(() =>
      usePortfolioDerivedData(derivedProps(normalizeHoldings(saved)))
    )
    expect(derived.current.todayAlertSummary).toBe('12/24 寫的：甲股 跌破月線')
    expect(derived.current.todayAlertSummary).not.toContain('今日')
  })

  it('labels undated legacy alerts as 之前寫的 without guessing a date or altering text', () => {
    const legacy = normalizeHoldings([
      { code: '1101', name: '甲股', qty: 1000, cost: 100, price: 110, alert: '法說後再看' },
    ])
    const { result: derived } = renderHook(() => usePortfolioDerivedData(derivedProps(legacy)))
    expect(derived.current.todayAlertSummary).toBe('之前寫的：甲股 法說後再看')
  })

  it('clears alertUpdatedAt when alert text is cleared', () => {
    vi.setSystemTime(new Date('2026-12-24T10:00:00+08:00'))
    let holdings = normalizeHoldings([
      {
        code: '1101',
        name: '甲股',
        qty: 1000,
        cost: 100,
        price: 110,
        alert: '跌破月線',
        alertUpdatedAt: '2026-12-24',
      },
    ])
    const setHoldings = (updater) => {
      holdings = typeof updater === 'function' ? updater(holdings) : updater
    }
    const { result: actions } = renderHook(() =>
      usePortfolioDossierActions({ setHoldings, marketQuotes: {} })
    )
    act(() => {
      actions.current.updateAlert('1101', '')
    })
    expect(holdings[0].alert).toBe('')
    expect(holdings[0].alertUpdatedAt).toBeNull()
  })

  it('F1-fix-3: deduplicates a holding triggering both stop-loss and alert in attentionCount and records overlapCount', () => {
    vi.setSystemTime(new Date('2026-12-24T15:00:00+08:00'))
    const both = normalizeHoldings([
      {
        code: '1101',
        name: '甲股',
        qty: 1000,
        cost: 100,
        price: 80,
        alert: '跌破月線',
        alertUpdatedAt: '2026-12-24',
        dayQuote: { day: '2026-12-24', current: true, price: 80, change: -2 },
      },
    ])
    const { result: derived } = renderHook(() => usePortfolioDerivedData(derivedProps(both)))
    expect(derived.current.attentionCount).toBe(1)
    expect(derived.current.attentionBreakdown).toEqual({
      stopLossCount: 1,
      alertCount: 1,
      pendingEventCount: 0,
      overlapCount: 1,
    })
  })
})

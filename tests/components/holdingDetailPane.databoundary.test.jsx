// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane, {
  normalizeStockCode,
} from '../../src/components/holdings/HoldingDetailPane.jsx'

const originalMatchMedia = window.matchMedia
const originalFetch = globalThis.fetch

function mockMatchMedia(matches = false) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

const baseDetail = {
  code: '8227',
  displayName: '巨有科技',
  industry: '半導體',
  position: {
    qty: 3,
    cost: 358,
    price: 312,
    value: 936,
    pnl: -138,
    pct: -12.67,
    type: '股票',
  },
}

function buildTraceByMetric(overrides = {}) {
  return {
    revenue: {
      source: 'mops',
      period: '2026-04',
      value: 272_523_000,
      revenueYoY: 25.3,
    },
    financials: {
      source: 'finmind',
      period: '2026Q1',
      value: {
        eps: 2.5,
        roe: 8.7,
      },
    },
    balanceSheet: {
      source: 'finmind',
      period: '2026Q1',
      value: {
        totalAssets: 8_660_949_685_000,
        shareholderEquity: 5_932_388_921_000,
      },
    },
    cashFlow: {
      source: 'finmind',
      period: '2026Q1',
      value: {
        operatingCF: 698_976_265_000,
      },
    },
    ...overrides,
  }
}

function buildDailyReport({ row = {}, byMetric = buildTraceByMetric() } = {}) {
  return {
    stockBreakdownRows: [
      {
        code: '8227',
        name: '巨有科技',
        signal: '穩 · 按計畫檢查',
        rowKind: 'ai',
        verdict: '累計-12.7%已虧損，2026Q1 ROE僅2.2%，先看5月營收是否補公告。',
        missingData: ['5月營收'],
        ...row,
      },
    ],
    analysisTrace: {
      steps: {
        fundamentalHydration: {
          byCode: {
            8227: {
              byMetric,
            },
          },
        },
      },
    },
  }
}

function renderPane({ detail = baseDetail, dailyReport = buildDailyReport() } = {}) {
  return render(
    <HoldingDetailPane
      open
      detail={detail}
      dailyReport={dailyReport}
      portfolioTotalValue={10_000}
      onClose={() => {}}
    />
  )
}

describe('HoldingDetailPane data-boundary stock breakdown', () => {
  beforeEach(() => {
    mockMatchMedia(false)
    globalThis.fetch = vi.fn(() => new Promise(() => {}))
  })

  afterEach(() => {
    cleanup()
    __resetBodyLockForTests()
    vi.restoreAllMocks()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    globalThis.fetch = originalFetch
  })

  it('renders stockBreakdownRows verdict, missingData chips, and financial evidence when dailyReport matches code', () => {
    renderPane()

    expect(screen.getByText('收盤判定 / 資料邊界')).toBeInTheDocument()
    expect(screen.getByText(/累計-12\.7%已虧損/)).toBeInTheDocument()
    expect(screen.getByText('5月營收待公告')).toBeInTheDocument()
    expect(screen.getByText(/月營收 2026-04 NT\$272\.5M \(YoY \+25\.3%\)/)).toBeInTheDocument()
    expect(screen.getByText(/2026Q1 EPS=2\.5 單季ROE=8\.7%/)).toBeInTheDocument()
    expect(screen.getByText(/總資產=8\.66T 股東權益=5\.93T/)).toBeInTheDocument()
    expect(screen.getByText(/營業CF=699B/)).toBeInTheDocument()
  })

  it.each([
    ['8227-TW', '8227'],
    ['tpe.8227', '8227'],
    ['TPE.8227', '8227'],
    ['8227 TW', '8227'],
    ['8227 tw', '8227'],
    ['8227.tw', '8227'],
    ['  8227  ', '8227'],
  ])('normalizes additional suffix/prefix variant: %s -> %s', (input, expected) => {
    expect(normalizeStockCode(input)).toBe(expected)
  })

  it('rejects fuzzy numeric crosscontamination', () => {
    expect(normalizeStockCode('9999.TW')).toBe('9999')
    expect(normalizeStockCode('9999.TW')).not.toBe('8227')
  })

  it.each([
    ['8227', '8227'],
    ['8227.TW', '8227'],
    ['8227.TWO', '8227'],
    ['TPE-8227', '8227'],
  ])('matches holding code %s against breakdown row %s', (rowCode, holdingCode) => {
    renderPane({
      detail: { ...baseDetail, code: holdingCode },
      dailyReport: buildDailyReport({
        row: {
          code: rowCode,
          verdict: 'X',
          missingData: ['Y'],
        },
      }),
    })

    expect(screen.getByText('X')).toBeInTheDocument()
  })

  it('renders period_mismatch ROE boundary chip when provenance is set', () => {
    renderPane({
      dailyReport: buildDailyReport({
        byMetric: buildTraceByMetric({
          financials: {
            source: 'finmind',
            period: '2025Q4',
            value: {
              eps: 2.5,
              roe: null,
              provenance: {
                roe: {
                  suppressedReason: 'period_mismatch',
                  finQuarter: '2025Q4',
                  bsQuarter: '2026Q1',
                },
              },
            },
          },
        }),
      }),
    })

    expect(screen.getByText(/ROE 季別不對齊/)).toBeInTheDocument()
    expect(screen.getByText(/2025Q4.*2026Q1/)).toBeInTheDocument()
  })

  it('falls back gracefully when no stockBreakdownRows match code', () => {
    renderPane({
      detail: { ...baseDetail, code: '9999', displayName: '未命中測試' },
      dailyReport: { stockBreakdownRows: [] },
    })

    expect(screen.getByText('此股本期無收盤拆解')).toBeInTheDocument()
    expect(screen.queryByText('(無近期收盤分析)')).not.toBeInTheDocument()
  })

  it('renders closeBoundarySlice from the prior per-stock report with fallback as-of', () => {
    renderPane({
      detail: {
        ...baseDetail,
        closeBoundarySlice: {
          row: {
            code: '8227',
            verdict: '前一交易日個股收盤判定仍可沿用，先看 5 月營收是否公告。',
            missingData: ['5月營收'],
          },
          date: '2026-06-17',
          byMetric: buildTraceByMetric(),
          isFallback: true,
        },
      },
      dailyReport: {
        date: '2026-06-18',
        stockBreakdownRows: [{ code: '2330', verdict: '台積電今日維持原計畫。' }],
      },
    })

    expect(screen.getByText(/前一交易日個股收盤判定仍可沿用/)).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-data-boundary-asof')).toHaveTextContent(
      '截至 6/17 · 停在前一交易日'
    )
    expect(screen.getByText('5月營收待公告')).toBeInTheDocument()
    expect(screen.queryByText('(無近期收盤分析)')).not.toBeInTheDocument()
  })

  it('preserves null code resilience when matching stockBreakdownRows', () => {
    renderPane({
      detail: { ...baseDetail, code: null },
      dailyReport: buildDailyReport({
        row: {
          code: '8227',
          verdict: 'X',
        },
      }),
    })

    expect(screen.getByText('此股本期無收盤拆解')).toBeInTheDocument()
  })

  it('does not surface rawVerdict or qualityWarning user-facing', () => {
    renderPane({
      dailyReport: buildDailyReport({
        row: {
          verdict: 'cleaned text',
          rawVerdict: 'dirty AI不確定 text',
          qualityWarning: 'verdict sanitized forbidden phrases: AI不確定',
        },
      }),
    })

    expect(screen.getByText('cleaned text')).toBeInTheDocument()
    expect(screen.queryByText(/dirty.*AI/)).not.toBeInTheDocument()
    expect(screen.queryByText(/sanitized forbidden phrases/)).not.toBeInTheDocument()
  })

  it.each([
    ['period_mismatch', '季別不對齊'],
    ['missing_balance_sheet', '等資產負債表'],
    ['missing_net_income', '等淨利'],
    ['missing_equity', '等股東權益'],
    ['nonpositive_equity', '股東權益為負'],
  ])('renders ROE suppress reason chip: %s', (reason, chipText) => {
    renderPane({
      dailyReport: buildDailyReport({
        byMetric: buildTraceByMetric({
          financials: {
            source: 'finmind',
            period: '2026Q1',
            value: {
              eps: 1.2,
              roe: null,
              provenance: {
                roe: {
                  suppressedReason: reason,
                  finQuarter: '2026Q1',
                  bsQuarter: reason === 'period_mismatch' ? '2026Q2' : undefined,
                },
              },
            },
          },
        }),
      }),
    })

    expect(screen.getByText(new RegExp(chipText))).toBeInTheDocument()
  })

  it('renders soft nonpositive_equity copy without 公司虧損', () => {
    renderPane({
      dailyReport: buildDailyReport({
        byMetric: buildTraceByMetric({
          financials: {
            source: 'finmind',
            period: '2026Q1',
            value: {
              eps: 1.2,
              roe: null,
              provenance: {
                roe: {
                  suppressedReason: 'nonpositive_equity',
                  finQuarter: '2026Q1',
                  equity: -500,
                },
              },
            },
          },
        }),
      }),
    })

    expect(screen.getByText(/股東權益為負/)).toBeInTheDocument()
    expect(screen.getByText(/ROE 暫不可計算/)).toBeInTheDocument()
    expect(screen.queryByText(/公司虧損/)).not.toBeInTheDocument()
  })

  it('loss-making holding (FinMind PER=0) does not fabricate 「0.0x」 in the PER 5 年分位 card', () => {
    // FinMind's daily TaiwanStockPER emits PER=0 for a loss-making / zero-EPS stock. The card is
    // guarded by `perBand.perMid != null` (an EPS_TTM-based historical band that can still exist),
    // so it renders — but the CURRENT-PER prefix must suppress the fabricated 0.0x (reads as an
    // ultra-cheap valuation for a company that is actually losing money) and show only the band.
    renderPane({
      detail: {
        ...baseDetail,
        valuation: {
          pe: 0,
          historicalPerBand: { midPoint: 15, perMid: 15, lowerBound: 10, upperBound: 20 },
        },
      },
    })
    const text = document.body.textContent || ''
    expect(text).toContain('中位 15.0x') // historical band still renders
    expect(text).not.toContain('0.0x') // fail-on-old: old `!= null` guard rendered '0.0x · '
  })

  it('valid current PER still renders the multiple prefix (guard does not over-suppress)', () => {
    renderPane({
      detail: {
        ...baseDetail,
        valuation: {
          pe: 12.3,
          historicalPerBand: { midPoint: 15, perMid: 15, lowerBound: 10, upperBound: 20 },
        },
      },
    })
    expect(document.body.textContent || '').toContain('12.3x · 中位 15.0x')
  })
})

import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import {
  AsOfLabel,
  AS_OF_FALLBACK_SUFFIX,
  formatFallbackSuffix,
} from '../../src/components/common/AsOfLabel.jsx'

describe('formatFallbackSuffix — honest staleness degree (G3 F3/F8)', () => {
  it('lag 0 / 1 / undefined / null → the canonical 停在前一交易日, byte-for-byte', () => {
    expect(formatFallbackSuffix(undefined)).toBe(AS_OF_FALLBACK_SUFFIX)
    expect(formatFallbackSuffix(null)).toBe(AS_OF_FALLBACK_SUFFIX)
    expect(formatFallbackSuffix(0)).toBe(AS_OF_FALLBACK_SUFFIX)
    expect(formatFallbackSuffix(1)).toBe(AS_OF_FALLBACK_SUFFIX)
    expect(formatFallbackSuffix('not-a-number')).toBe(AS_OF_FALLBACK_SUFFIX)
  })

  it('lag >= 2 → the honest 資料停在 N 個交易日前', () => {
    expect(formatFallbackSuffix(2)).toBe(' · 資料停在 2 個交易日前')
    expect(formatFallbackSuffix(5)).toBe(' · 資料停在 5 個交易日前')
  })
})

describe('AsOfLabel — lag-aware suffix (G3 F3/F8)', () => {
  it('not a fallback → no staleness suffix even when a lag is passed', () => {
    render(<AsOfLabel resolvedTradingDay="2026-06-18" isFallback={false} fallbackLag={3} />)
    const el = screen.getByText(/截至 6\/18/)
    expect(el).not.toHaveTextContent('停在')
  })

  it('fallback lag 1 → 停在前一交易日 (unchanged)', () => {
    render(<AsOfLabel resolvedTradingDay="2026-06-17" isFallback fallbackLag={1} />)
    expect(screen.getByText(/截至 6\/17 · 停在前一交易日/)).toBeInTheDocument()
  })

  it('fallback lag 3 → 資料停在 3 個交易日前 (no longer lies as just yesterday)', () => {
    render(<AsOfLabel resolvedTradingDay="2026-06-15" isFallback fallbackLag={3} />)
    expect(screen.getByText(/截至 6\/15 · 資料停在 3 個交易日前/)).toBeInTheDocument()
  })

  it('fallback with no fallbackLag prop → 停在前一交易日 (backward compatible)', () => {
    render(<AsOfLabel resolvedTradingDay="2026-06-17" isFallback />)
    expect(screen.getByText(/停在前一交易日/)).toBeInTheDocument()
  })

  it('date + unavailable renders the LKG date with a muted temporary note', () => {
    render(
      <AsOfLabel
        resolvedTradingDay="2026-06-18"
        updateAvailability="temporarily-unavailable"
      />
    )
    const label = screen.getByText(/截至 6\/18/)
    expect(label).toHaveTextContent('截至 6/18 · 暫時無法更新')
    expect(screen.getByText('· 暫時無法更新')).toHaveClass('as-of-label__unavailable')
  })

  it('no date + unavailable still renders an honest status-only label', () => {
    render(
      <AsOfLabel
        resolvedTradingDay={null}
        updateAvailability="temporarily-unavailable"
      />
    )
    expect(screen.getByText('暫時無法更新')).toBeInTheDocument()
    expect(screen.queryByText(/截至/)).not.toBeInTheDocument()
  })

  it('available never renders the unavailable note', () => {
    render(<AsOfLabel resolvedTradingDay="2026-06-18" updateAvailability="available" />)
    expect(screen.queryByText(/暫時無法更新/)).not.toBeInTheDocument()
  })
})

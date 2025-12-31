// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NewsAnalysisPanel } from '../../../src/components/news/NewsPanel.jsx'
import { CanonicalNewsSurface } from '../../../src/components/news/CanonicalNewsSurface.jsx'

vi.mock('../../../src/components/news/CanonicalNewsSurface.jsx', () => ({
  CanonicalNewsSurface: vi.fn(() => null),
}))

vi.mock('../../../src/components/news/InformationEventDrawer.jsx', () => ({
  InformationEventDrawer: vi.fn(() => null),
}))

describe('components/news/NewsPanel priceChangePctByCode wiring', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('passes priceChangePctByCode through to CanonicalNewsSurface', () => {
    const priceChangePctByCode = {
      2330: 3.2,
      2454: -2.71,
    }

    render(
      <NewsAnalysisPanel
        holdingCodes={['2330', '2454']}
        newsEvents={[]}
        filteredEvents={[]}
        priceChangePctByCode={priceChangePctByCode}
        resolvedTradingDay="2026-06-19"
        asOfIsFallback
      />
    )

    expect(CanonicalNewsSurface).toHaveBeenCalled()
    expect(CanonicalNewsSurface.mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        priceChangePctByCode,
        resolvedTradingDay: '2026-06-19',
        asOfIsFallback: true,
      })
    )
  })
})

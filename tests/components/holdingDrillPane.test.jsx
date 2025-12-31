// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import HoldingDrillPane from '../../src/components/holdings/HoldingDrillPane.jsx'
import { __resetHoldingValuationCacheForTests } from '../../src/hooks/useHoldingValuation.js'

// Synthetic owner evidence, independent of the production qualification reader.
function attestedReport(code, firm, target, date) {
  const sourceUrl = 'https://reports.example/drill-original'
  return {
    firm,
    target,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'drill-owner-attestation',
      binding: { code, firm, target, reportDate: date, source: sourceUrl },
    },
  }
}

describe('components/HoldingDrillPane', () => {
  afterEach(() => {
    cleanup()
    __resetHoldingValuationCacheForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('shows a stale targets badge when the latest target is older than 7 days', () => {
    // Freeze to a mid-day-UTC instant so the UTC date == the Asia/Taipei date. The badge counts
    // calendar days on the Taipei calendar (staleBadge → calendarDaysBetween), while this fixture's
    // staleDate is derived in UTC; without freezing, a CI run during UTC 16:00–24:00 (Taipei next day)
    // makes the two "todays" differ and the exact "9 天前" assertion flips to "10 天前". (toFake: Date
    // only, so async React rendering is unaffected.)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-15T04:00:00.000Z')) // = 2026-06-15 12:00 Asia/Taipei

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    const staleDate = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2330', name: '台積電', price: 950 }}
        dossier={{
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: { statement: 'AI 需求延續', pillars: [{ title: '需求', status: 'stable' }] },
          targets: [attestedReport('2330', '元大', 1200, staleDate)],
          targetSource: 'analyst',
          fundamentals: { updatedAt: new Date().toISOString() },
        }}
      />
    )

    expect(screen.getByTestId('holding-targets-stale-badge-2330')).toHaveTextContent('9 天前')
  })

  it('SWEEP-38: target upside percent rounds before choosing the sign', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-15T04:00:00.000Z'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    const renderWithTarget = (target) =>
      render(
        <HoldingDrillPane
          viewMode="retail"
          holding={{ code: '2330', name: '台積電', price: 1000 }}
          dossier={{
            code: '2330',
            name: '台積電',
            position: { price: 1000, asOf: '2026-07-15' },
            thesis: null,
            targets: [attestedReport('2330', '元大', target, '2026-06-15')],
            targetSource: 'analyst',
            fundamentals: { updatedAt: new Date().toISOString() },
          }}
        />
      )

    renderWithTarget(999.6)
    // Operator-preserving: original operator was `>= 0`, so a sub-precision
    // negative that rounds to zero renders '+0.0%' (matches canonical
    // formatSignedPct), never the misleading '-0.0%'.
    expect(screen.getByText('+0.0%')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toMatch(/[−-]0\.0%/)

    cleanup()
    renderWithTarget(1100)
    expect(screen.getByText('+10.0%')).toBeInTheDocument()
  })

  it('rejects a boolean target instead of fabricating a 1 元 target', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2330', name: '台積電', price: 950 }}
        dossier={{
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: null,
          targets: [{ firm: '元大', target: true, date: '2026-06-15' }],
          targetSource: 'analyst',
          fundamentals: { updatedAt: new Date().toISOString() },
        }}
      />
    )

    expect(screen.queryByText('1 元')).not.toBeInTheDocument()
    expect(screen.getByText('券商目標價還沒收齊，先把買進理由與估值一起看。')).toBeInTheDocument()
  })

  it('shows degraded FinMind stale copy when fallback timestamps use timezone offsets', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2308', name: '台達電', price: 1440, type: '股票' }}
        dossier={{
          code: '2308',
          name: '台達電',
          position: { price: 1440, type: '股票' },
          targets: [],
          fundamentals: { updatedAt: '2026-03-20T16:00:00.000+08:00' },
          finmindDegraded: {
            reason: 'api-timeout',
            fallbackAt: '2026-04-23T16:00:00.000+08:00',
            staleCopy: '這裡的數字是 昨天 · 現在的盤還沒拉到。',
          },
        }}
      />
    )

    expect(screen.getByText('這裡的數字是 昨天 · 現在的盤還沒拉到。')).toBeInTheDocument()
  })

  it('shows thesis content when the dossier has a thesis statement', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2330', name: '台積電', price: 950 }}
        dossier={{
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: { summary: 'AI 需求延續', pillars: [{ text: '先進製程需求', status: 'stable' }] },
          targets: [],
          fundamentals: { updatedAt: new Date().toISOString() },
        }}
      />
    )

    expect(screen.getByText('當初買進理由')).toBeInTheDocument()
    expect(screen.getByText('AI 需求延續')).toBeInTheDocument()
  })

  it('hides the thesis section completely when the dossier has no thesis content', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 304,
        ok: false,
        json: async () => ({}),
      }))
    )

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2454', name: '聯發科', price: 1400 }}
        dossier={{
          code: '2454',
          name: '聯發科',
          position: { price: 1400 },
          thesis: null,
          targets: [],
          fundamentals: { updatedAt: new Date().toISOString() },
        }}
      />
    )

    expect(screen.queryByText('當初買進理由')).not.toBeInTheDocument()
    expect(screen.queryByText(/還沒整理成卡片/)).not.toBeInTheDocument()
  })

  it('shows an honest unknown valuation state when positionInBand is missing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        status: 200,
        ok: true,
        json: async () => ({
          code: '2330',
          method: 'historical-per-band',
          lowerBound: 800,
          midPoint: 950,
          upperBound: 1100,
          currentPrice: null,
          positionInBand: null,
          pricing: {
            degraded: true,
            degradedReason: 'missing-current-price',
          },
        }),
      }))
    )

    render(
      <HoldingDrillPane
        viewMode="retail"
        holding={{ code: '2330', name: '台積電', price: 950 }}
        dossier={{
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: null,
          targets: [],
          fundamentals: { updatedAt: new Date().toISOString() },
        }}
      />
    )

    await waitFor(() => {
      expect(screen.getByText('價格待確認')).toBeInTheDocument()
    })
    expect(screen.queryByText('落在區間內')).not.toBeInTheDocument()
  })
})

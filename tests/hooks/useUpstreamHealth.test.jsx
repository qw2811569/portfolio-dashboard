// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useUpstreamHealth } from '../../src/hooks/useUpstreamHealth.js'

afterEach(() => window.localStorage.clear())

describe('#1116 service banner disclosure', () => {
  it('keeps a single missing-data gate separate, then collapses a failed price sync', () => {
    const holdingDossiers = [
      {
        code: '2330',
        freshness: { fundamentals: 'missing' },
        finmindDegraded: { reason: 'api-timeout' },
      },
    ]
    const dataRefreshRows = [{ code: '2330', degradedReason: 'api-timeout' }]
    const { result, rerender } = renderHook(
      ({ marketPriceSync }) =>
        useUpstreamHealth({
          panel: 'dashboard',
          holdingDossiers,
          dataRefreshRows,
          marketPriceSync,
        }),
      { initialProps: { marketPriceSync: null } }
    )
    expect(result.current.failureCount).toBe(1)
    expect(result.current.banner).toBeNull()
    rerender({ marketPriceSync: { status: 'failed' } })
    expect(result.current.failureCount).toBe(2)
    expect(result.current.banner.headline).toBe('部分資料狀態異常或更新失敗')
    expect(result.current.banner.body).toBe(
      '部分區塊可能沿用前一次成功的資料，請留意資料日期與狀態提示。'
    )
  })

  it.each([false, true])(
    'does not promise every block has cached data (hasFallbackSnapshot=%s)',
    (hasFallbackSnapshot) => {
      const { result } = renderHook(() =>
        useUpstreamHealth({
          panel: 'holdings',
          holdingDossiers: [
            { code: '2330', finmindDegraded: { reason: 'api-timeout', hasFallbackSnapshot } },
          ],
          marketPriceSync: { status: 'failed' },
        })
      )
      expect(result.current.shouldCollapseBanners).toBe(true)
      expect(result.current.banner.body).toContain('可能沿用前一次成功的資料')
      expect(result.current.banner.body).not.toContain('會自動')
    }
  )

  it('can count two failures for one dossier, rather than two independent upstream services', () => {
    const { result } = renderHook(() =>
      useUpstreamHealth({
        panel: 'dashboard',
        holdingDossiers: [
          {
            code: '2330',
            freshness: { fundamentals: 'missing' },
            finmindDegraded: { reason: 'api-timeout' },
            targetFetchError: { status: 503 },
          },
        ],
        dataRefreshRows: [{ code: '2330', degradedReason: 'api-timeout' }],
      })
    )
    expect(result.current.failures.map(({ source }) => source)).toEqual([
      'accuracy-gate',
      'target-prices',
    ])
    expect(result.current.banner.headline).toBe('部分資料狀態異常或更新失敗')
  })

  it('D-13: reports failureCount 0 when fundamentals are missing without a fetch failure', () => {
    const { result } = renderHook(() =>
      useUpstreamHealth({
        panel: 'dashboard',
        holdingDossiers: [{ code: '2330', freshness: { fundamentals: 'missing' } }],
      })
    )
    expect(result.current.failureCount).toBe(0)
    expect(result.current.failures).toEqual([])
    expect(result.current.banner).toBeNull()
  })
})

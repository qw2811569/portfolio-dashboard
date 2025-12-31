import { completeFixture, completeResponse } from '../../fixtures/chips-complete-day.js'
// @vitest-environment jsdom

import { createElement } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChipsOverview } from '../../../src/hooks/api/useChipsOverview.js'
import {
  parseChipsLkgContainer,
  projectChipsOverview,
  resolveChipsLkgEntry,
} from '../../../src/lib/chipsClientLkg.js'
import {
  CHIPS_OVERVIEW_CONTRACT_VERSION,
  CHIPS_OVERVIEW_DEGRADED_STALE_MS,
} from '../../../src/lib/chipsProvenance.js'

const TRADING_DAY = '2026-07-24'
const CODES = ['2454', '2330', '2330']

function makePayload(portfolioId, version, status = 'live') {
  return {
    date: TRADING_DAY,
    holdings: [
      {
        code: '2330',
        inst: 100,
        big: 1.2,
        margin: -2,
        status: 'ok',
      },
    ],
    focusSeries: null,
    sectorFlow: null,
    provenance: {
      status,
      portfolioId,
      resolvedTradingDay: TRADING_DAY,
      version,
      coverage: { requested: 2, resolved: 1, unavailable: 1 },
    },
    meta: { snapshotDate: TRADING_DAY },
  }
}

function makeJsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => completeResponse(payload),
    text: async () => '',
  }
}

function createHarness() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  })
  const wrapper = ({ children }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return { queryClient, wrapper }
}

describe('useChipsOverview · canonical identity and degraded recovery', () => {
  beforeEach(() => {
    window.localStorage.clear()
    focusManager.setFocused(true)
    onlineManager.setOnline(true)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    focusManager.setFocused(undefined)
    onlineManager.setOnline(undefined)
  })

  it('projects last-good 大戶 coverage onto the holdings it actually describes', () => {
    // #995 kept: `bigAsOf` and `bigAsOfCoverage` describe the same TDCC weekly batch as the
    // rows on screen. #1335 PR-C: both are re-derived from the finally selected rows (decision
    // §5「bigAsOf／bigAsOfCoverage 從真 finite big 和 asOf.big 導出」), so neither the
    // current response's nor the last-good response's stored meta is copied.
    const payload = {
      date: '2026-08-21',
      holdings: [{ code: '2330', status: 'fetch_failed', inst: null, margin: null }],
      meta: { bigAsOf: '2026-08-21', bigAsOfCoverage: { weeks: ['2026-08-21'], dated: 1 } },
    }
    const lastGood = {
      date: '2026-08-14',
      provenance: { status: 'live', resolvedTradingDay: '2026-08-14' },
      holdings: [
        {
          code: '2330',
          status: 'ok',
          inst: 10,
          margin: 1,
          big: 0.5,
          asOf: { big: '2026-08-14' },
          ...completeFixture(
            {
              code: '2330',
              status: 'ok',
              inst: 10,
              margin: 1,
              big: 0.5,
              asOf: { big: '2026-08-14' },
            },
            '2026-08-14'
          ),
        },
      ],
      meta: {
        snapshotDate: '2026-08-14',
        bigAsOf: '2026-08-14',
        bigAsOfCoverage: { weeks: ['2026-08-07', '2026-08-14'], dated: 2 },
      },
    }
    const { entry } = resolveChipsLkgEntry(
      parseChipsLkgContainer({
        raw: JSON.stringify({ schemaVersion: 4, entries: { me: { payload: lastGood } } }),
      }),
      { cacheIdentity: 'me', explicitDay: '2026-08-21', incomingDate: undefined }
    )

    const { data } = projectChipsOverview(payload, entry, {
      requestedCodes: ['2330'],
      explicitDay: '2026-08-21',
    })

    expect(data.holdings).toEqual(lastGood.holdings)
    expect(data.meta.bigAsOf).toBe('2026-08-14')
    expect(data.meta.bigAsOfCoverage).toEqual({ dated: 1, undated: 0, weeks: ['2026-08-14'] })
  })

  it('keeps the current 大戶 coverage when holdings are not projected', () => {
    const payload = {
      date: '2026-08-21',
      holdings: [
        completeFixture({ code: '2330', status: 'ok', inst: 20, margin: 2 }, '2026-08-21'),
      ],
      focusSeries: {},
      sectorFlow: { rows: [{ sector: 'x' }] },
      meta: { bigAsOf: '2026-08-21', bigAsOfCoverage: { weeks: ['2026-08-21'], dated: 1 } },
    }
    const lastGood = {
      holdings: [{ code: '2330', status: 'ok', inst: 10, margin: 1 }],
      meta: { bigAsOf: '2026-08-14', bigAsOfCoverage: { weeks: ['2026-08-14'], dated: 1 } },
    }
    const { entry } = resolveChipsLkgEntry(
      parseChipsLkgContainer({
        raw: JSON.stringify({ schemaVersion: 4, entries: { me: { payload: lastGood } } }),
      }),
      { cacheIdentity: 'me', explicitDay: '2026-08-21', incomingDate: undefined }
    )

    const { data } = projectChipsOverview(payload, entry, {
      requestedCodes: ['2330'],
      explicitDay: '2026-08-21',
    })

    expect(data.holdings).toEqual(payload.holdings)
    expect(data.meta.bigAsOfCoverage).toEqual(payload.meta.bigAsOfCoverage)
  })

  it('keeps portfolio A/B in different canonical query keys and preserves response ids', async () => {
    const requestedPortfolioIds = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      requestedPortfolioIds.push(body.portfolioId)
      return makeJsonResponse(makePayload(body.portfolioId, `version-${body.portfolioId}`))
    })
    const { queryClient, wrapper } = createHarness()
    const { result, rerender } = renderHook(
      ({ portfolioId }) =>
        useChipsOverview({
          portfolioId,
          codes: CODES,
          date: TRADING_DAY,
        }),
      {
        initialProps: { portfolioId: 'portfolio-a' },
        wrapper,
      }
    )

    await waitFor(() => {
      expect(result.current.data?.provenance.portfolioId).toBe('portfolio-a')
    })
    rerender({ portfolioId: 'portfolio-b' })
    await waitFor(() => {
      expect(result.current.data?.provenance.portfolioId).toBe('portfolio-b')
    })

    const queryKeys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey)
    expect(queryKeys).toEqual([
      [
        'chips',
        'overview',
        'portfolio-a',
        TRADING_DAY,
        CHIPS_OVERVIEW_CONTRACT_VERSION,
        '2330|2454',
      ],
      [
        'chips',
        'overview',
        'portfolio-b',
        TRADING_DAY,
        CHIPS_OVERVIEW_CONTRACT_VERSION,
        '2330|2454',
      ],
    ])
    expect(requestedPortfolioIds).toEqual(['portfolio-a', 'portfolio-b'])
  })

  it('uses an exact one-minute staleTime for degraded data', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      makeJsonResponse(makePayload('portfolio-a', 'version-1', 'degraded'))
    )
    const { queryClient, wrapper } = createHarness()
    const { result } = renderHook(
      () =>
        useChipsOverview({
          portfolioId: 'portfolio-a',
          codes: CODES,
          date: TRADING_DAY,
        }),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.data?.provenance.status).toBe('degraded')
    })
    const query = queryClient.getQueryCache().getAll()[0]
    const staleTime =
      typeof query.options.staleTime === 'function'
        ? query.options.staleTime(query)
        : query.options.staleTime
    expect(staleTime).toBe(CHIPS_OVERVIEW_DEGRADED_STALE_MS)
    expect(staleTime).toBeLessThanOrEqual(60_000)
  })

  it('refetches degraded data on focus recovery and replaces the response version', async () => {
    const versions = ['version-1', 'version-2']
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const version = versions.shift() || 'unexpected-version'
      const status = version === 'version-1' ? 'degraded' : 'live'
      return makeJsonResponse(makePayload('portfolio-a', version, status))
    })
    const { wrapper } = createHarness()
    const { result } = renderHook(
      () =>
        useChipsOverview({
          portfolioId: 'portfolio-a',
          codes: CODES,
          date: TRADING_DAY,
        }),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.data?.provenance.version).toBe('version-1')
    })
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => {
      expect(result.current.data?.provenance.version).toBe('version-2')
      expect(result.current.data?.provenance.status).toBe('live')
    })
  })

  it('refetches degraded data on reconnect and replaces the response version', async () => {
    const versions = ['version-1', 'version-2']
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const version = versions.shift() || 'unexpected-version'
      const status = version === 'version-1' ? 'degraded' : 'live'
      return makeJsonResponse(makePayload('portfolio-a', version, status))
    })
    const { wrapper } = createHarness()
    const { result } = renderHook(
      () =>
        useChipsOverview({
          portfolioId: 'portfolio-a',
          codes: CODES,
          date: TRADING_DAY,
        }),
      { wrapper }
    )

    await waitFor(() => {
      expect(result.current.data?.provenance.version).toBe('version-1')
    })
    act(() => {
      onlineManager.setOnline(false)
      onlineManager.setOnline(true)
    })
    await waitFor(() => {
      expect(result.current.data?.provenance.version).toBe('version-2')
      expect(result.current.data?.provenance.status).toBe('live')
    })
  })
})

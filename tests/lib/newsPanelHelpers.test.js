// @ts-check
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetNewsFeedRequestCacheForTests,
  buildNewsFeedResultPayload,
  classifyNewsPriority,
  createNewsFeedRequest,
  formatDateTime,
  getNewsFeedCacheTtlMs,
  readNewsFeedRequestCache,
} from '../../src/lib/newsPanelHelpers.js'

describe('newsPanelHelpers news-feed cache policy', () => {
  afterEach(() => {
    __resetNewsFeedRequestCacheForTests()
    vi.unstubAllGlobals()
  })

  it('returns a 60s cache TTL for off mode and bypasses non-off modes', () => {
    expect(getNewsFeedCacheTtlMs('off')).toBe(60_000)
    expect(getNewsFeedCacheTtlMs()).toBe(60_000)
    expect(getNewsFeedCacheTtlMs('shadow')).toBe(0)
    expect(getNewsFeedCacheTtlMs('enforce')).toBe(0)
  })

  it('preserves qualityPolicyMode in result payload metadata and items', () => {
    const payload = buildNewsFeedResultPayload(
      {
        qualityPolicyMode: 'enforce',
        items: [{ title: '台積電新聞', relatedStocks: [{ code: '2330', name: '台積電' }] }],
      },
      ['2330']
    )

    expect(payload.metadata.qualityPolicyMode).toBe('enforce')
    expect(payload.items[0].qualityPolicyMode).toBe('enforce')
  })

  it('bypasses the resolved request cache after learning a non-off mode from a response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          qualityPolicyMode: 'enforce',
          items: [{ title: '台積電新聞', relatedStocks: [{ code: '2330', name: '台積電' }] }],
        }),
      }))
    )

    const request = createNewsFeedRequest('2330:0', '2330', ['2330'])
    expect(readNewsFeedRequestCache('2330:0')?.status).toBe('pending')
    const payload = await request.promise

    expect(payload.metadata.qualityPolicyMode).toBe('enforce')
    expect(readNewsFeedRequestCache('2330:0')).toBeNull()
  })

  it('keeps resolved request cache entries for off mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          qualityPolicyMode: 'off',
          items: [{ title: '台積電新聞', relatedStocks: [{ code: '2330', name: '台積電' }] }],
        }),
      }))
    )

    const request = createNewsFeedRequest('2330:0', '2330', ['2330'])
    await request.promise

    expect(readNewsFeedRequestCache('2330:0')).toMatchObject({
      status: 'resolved',
      payload: expect.objectContaining({
        metadata: expect.objectContaining({ qualityPolicyMode: 'off' }),
      }),
    })
  })
})

/**
 * B-015 (full-sweep 2026-05-25): the priority tier classifier
 * drives visual weight in `<NewsFeedCard>`. Tests lock the 3-class
 * output (holding / general / noise) across the relevant input
 * dimensions: holdingCodes intersection, self-stock flag,
 * suppressImpactJudgment, and impact polarity.
 */
describe('newsPanelHelpers · classifyNewsPriority (B-015)', () => {
  it('returns "general" for null / undefined / empty item', () => {
    expect(classifyNewsPriority(null, 'neutral')).toBe('general')
    expect(classifyNewsPriority(undefined, 'neutral')).toBe('general')
    expect(classifyNewsPriority({}, 'neutral')).toBe('general')
  })

  it('returns "holding" when item.isRelatedSelfStock is true (self-stock wins)', () => {
    expect(
      classifyNewsPriority({ isRelatedSelfStock: true, suppressImpactJudgment: true }, 'neutral')
    ).toBe('holding')
  })

  it('returns "holding" when item.relatedStocks intersects holdingCodes', () => {
    const item = { relatedStocks: [{ code: '2330', name: '台積電' }] }
    expect(classifyNewsPriority(item, 'positive', ['2330'])).toBe('holding')
    expect(classifyNewsPriority(item, 'neutral', ['2330'])).toBe('holding')
  })

  it('does NOT return "holding" when holdingCodes is empty (legacy callers)', () => {
    const item = { relatedStocks: [{ code: '2330' }] }
    expect(classifyNewsPriority(item, 'positive', [])).toBe('general')
  })

  it('returns "noise" for suppressImpactJudgment + no holding overlap', () => {
    expect(
      classifyNewsPriority({ suppressImpactJudgment: true, relatedStocks: [] }, 'neutral', ['2330'])
    ).toBe('noise')
  })

  it('returns "general" for high-impact (positive / negative) news without holding overlap', () => {
    expect(classifyNewsPriority({ relatedStocks: [] }, 'positive', ['2330'])).toBe('general')
    expect(classifyNewsPriority({ relatedStocks: [] }, 'negative', ['2330'])).toBe('general')
  })

  it('returns "general" as the default fallthrough', () => {
    expect(classifyNewsPriority({ relatedStocks: [] }, 'neutral', [])).toBe('general')
    expect(classifyNewsPriority({ relatedStocks: [] }, 'neutral', ['2330'])).toBe('general')
  })

  it('holding tier wins over noise (self-stock + suppressImpactJudgment)', () => {
    expect(
      classifyNewsPriority(
        { isRelatedSelfStock: true, suppressImpactJudgment: true, relatedStocks: [] },
        'neutral'
      )
    ).toBe('holding')
  })

  // B-015 R3 (Codex R2 P1): classifier extracts stock codes from
  // the full canonical contract: code / ticker / stockCode /
  // stockCodes / stocks / relatedStocks. Pre-R3 only relatedStocks
  // was read, so canonical-stream ticker-only events silently
  // classified as `general`.
  it('R3: returns "holding" when item.ticker matches holdingCodes (canonical stream shape)', () => {
    expect(classifyNewsPriority({ ticker: '2330' }, 'neutral', ['2330'])).toBe('holding')
  })

  it('R3: returns "holding" when item.stockCodes matches holdingCodes', () => {
    expect(classifyNewsPriority({ stockCodes: ['2330'] }, 'neutral', ['2330'])).toBe('holding')
  })

  it('R3: returns "holding" when item.stockCode matches holdingCodes', () => {
    expect(classifyNewsPriority({ stockCode: '2330' }, 'neutral', ['2330'])).toBe('holding')
  })

  it('R3: returns "holding" when item.code matches holdingCodes', () => {
    expect(classifyNewsPriority({ code: '2330' }, 'neutral', ['2330'])).toBe('holding')
  })

  it('R3: returns "holding" when item.stocks (object array) matches holdingCodes', () => {
    expect(
      classifyNewsPriority({ stocks: [{ code: '2330', name: '台積電' }] }, 'neutral', ['2330'])
    ).toBe('holding')
  })
})

describe('newsPanelHelpers formatDateTime · Asia/Taipei (display-time sweep R7)', () => {
  it('renders the news timestamp on the Taipei clock, not browser-local', () => {
    // 2026-04-26T20:00:00Z = Asia/Taipei 04:00 on 4/27. A non-Taipei (e.g. UTC) browser would
    // otherwise show "4/26 20:00". Teeth-checked under TZ=UTC.
    expect(formatDateTime('2026-04-26T20:00:00.000Z')).toBe('4/27 04:00')
  })

  it('returns empty for invalid input', () => {
    expect(formatDateTime('')).toBe('')
    expect(formatDateTime('not-a-date')).toBe('')
  })
})

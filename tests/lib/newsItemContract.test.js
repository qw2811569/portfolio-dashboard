import { describe, expect, it } from 'vitest'
import {
  NEWS_ITEM_TYPE,
  dedupeNewsFeedItems,
  getNewsItemType,
  normalizeNewsDedupeLink,
} from '../../src/lib/newsItemContract.js'

describe('newsItemContract', () => {
  it('removes tracking parameters but preserves content-identifying query values', () => {
    expect(
      normalizeNewsDedupeLink(
        'https://www.example.com/story?id=42&utm_source=portfolio#recommendation'
      )
    ).toBe('https://example.com/story?id=42')
    expect(normalizeNewsDedupeLink('https://example.com/story?id=43')).not.toBe(
      normalizeNewsDedupeLink('https://example.com/story?id=42')
    )
  })

  it('canonicalizes scheme, pathname case, trailing slashes, and stock tracking params', () => {
    const canonical = 'https://udn.com/news/story/7240/1234'
    expect(normalizeNewsDedupeLink(canonical)).toBe(canonical)
    expect(normalizeNewsDedupeLink(`${canonical}/`)).toBe(canonical)
    expect(
      normalizeNewsDedupeLink('http://www.udn.com/NEWS/STORY/7240/1234/?stock=2330&utm_source=rss')
    ).toBe(canonical)
  })

  it('dedupes by normalized link, merges related stocks, and stamps news type', () => {
    const items = dedupeNewsFeedItems([
      {
        link: 'https://udn.com/news/story/7240/1234',
        relatedStocks: [{ code: '2330', name: '台積電' }],
      },
      {
        link: 'https://udn.com/news/story/7240/1234/',
        relatedStocks: [{ code: '2382', name: '廣達' }],
      },
      {
        link: 'http://udn.com/NEWS/STORY/7240/1234?stock=2454',
        relatedStocks: [{ code: '2454', name: '聯發科' }],
      },
    ])

    expect(items).toHaveLength(1)
    expect(items[0].relatedStocks.map((stock) => stock.code)).toEqual(['2330', '2382', '2454'])
    expect(items[0]).toMatchObject({
      normalizedLink: 'https://udn.com/news/story/7240/1234',
      itemType: NEWS_ITEM_TYPE.NEWS,
      recordType: NEWS_ITEM_TYPE.NEWS,
    })
  })

  it('#1083: keeps the NEWER payload when two rows share a normalized link, whichever order they arrive in — and drops older-only fields', () => {
    const older = {
      title: '舊公司舊文',
      link: 'https://udn.com/news/story/7240/1234',
      publishedAt: '2026-08-25T02:00:00.000Z',
      source: 'rss-old',
      // older-only quality metadata: classification belongs to the OLD title/source
      qualityTier: 'hard',
      qualityFlags: ['forum-domain'],
      qualityPolicyMode: 'enforce',
      relatedStocks: [{ code: '1111', name: '舊公司' }],
    }
    const newer = {
      title: '新公司新文',
      link: 'https://udn.com/news/story/7240/1234/?utm_source=rss',
      publishedAt: '2026-09-01T02:00:00.000Z',
      source: 'rss-new',
      description: 'newer-only field',
      relatedStocks: [{ code: '2222', name: '新公司' }],
    }

    for (const order of [
      [older, newer],
      [newer, older],
    ]) {
      const items = dedupeNewsFeedItems(order.map((item) => ({ ...item })))
      expect(items).toHaveLength(1)
      expect(items[0]).toMatchObject({
        title: '新公司新文',
        publishedAt: '2026-09-01T02:00:00.000Z',
        source: 'rss-new',
        description: 'newer-only field',
        normalizedLink: 'https://udn.com/news/story/7240/1234',
      })
      // full replacement: the old row's classification must not ride on the new payload
      expect(items[0]).not.toHaveProperty('qualityTier')
      expect(items[0]).not.toHaveProperty('qualityFlags')
      expect(items[0]).not.toHaveProperty('qualityPolicyMode')
      expect(items[0].relatedStocks.map((stock) => stock.code).sort()).toEqual(['1111', '2222'])
    }
  })

  it('#1083: an equal publication instant keeps the first row (stable tie-break)', () => {
    const dated = {
      title: '第一筆',
      link: 'https://udn.com/news/story/7240/9999',
      publishedAt: '2026-09-01T02:00:00.000Z',
      relatedStocks: [{ code: '2330', name: '台積電' }],
    }
    const second = { ...dated, title: '第二筆', relatedStocks: [{ code: '2454', name: '聯發科' }] }
    expect(dedupeNewsFeedItems([dated, second])[0].title).toBe('第一筆')
  })

  it('#1083: an unknown publication date never displaces a dated row, in either order', () => {
    const dated = {
      title: '有日期',
      link: 'https://udn.com/news/story/7240/9999',
      publishedAt: '2026-09-01T02:00:00.000Z',
      relatedStocks: [{ code: '2330', name: '台積電' }],
    }
    const undated = {
      title: '沒日期',
      link: 'https://udn.com/news/story/7240/9999',
      relatedStocks: [{ code: '2454', name: '聯發科' }],
    }
    expect(dedupeNewsFeedItems([dated, undated])[0].title).toBe('有日期')
    expect(dedupeNewsFeedItems([undated, dated])[0].title).toBe('有日期')
  })

  it("#1083: the winning payload keeps the FIRST row's slot — a stored feed is not reordered by the read path", () => {
    const oldDuplicate = {
      title: '舊重複',
      link: 'https://udn.com/news/story/7240/5555',
      publishedAt: '2026-08-25T02:00:00.000Z',
      relatedStocks: [{ code: '1111', name: 'A' }],
    }
    const unrelated = {
      title: '無關',
      link: 'https://udn.com/news/story/7240/6666',
      publishedAt: '2026-08-28T02:00:00.000Z',
      relatedStocks: [{ code: '3333', name: 'C' }],
    }
    const newDuplicate = {
      title: '新重複',
      link: 'https://udn.com/news/story/7240/5555',
      publishedAt: '2026-09-01T02:00:00.000Z',
      relatedStocks: [{ code: '2222', name: 'B' }],
    }

    const items = dedupeNewsFeedItems([oldDuplicate, unrelated, newDuplicate])
    expect(items.map((item) => item.title)).toEqual(['新重複', '無關'])
  })

  it('uses one discriminator for news, events, and system reminders', () => {
    expect(getNewsItemType({ recordType: 'news' })).toBe(NEWS_ITEM_TYPE.NEWS)
    expect(getNewsItemType({ recordType: 'event' })).toBe(NEWS_ITEM_TYPE.EVENT)
    expect(
      getNewsItemType({
        id: 'div-season-2026',
        source: 'auto-calendar',
      })
    ).toBe(NEWS_ITEM_TYPE.SYSTEM_REMINDER)
  })
})

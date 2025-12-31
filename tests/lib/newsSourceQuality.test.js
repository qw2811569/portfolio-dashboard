import { describe, expect, it } from 'vitest'
import {
  classifyNewsSource,
  decodeHtmlEntities,
  normalizeNewsSourceQualityMode,
  readNewsSourceQualityMode,
  shouldClassifyNewsSourceQuality,
  shouldEnforceNewsSourceQuality,
} from '../../src/lib/newsSourceQuality.js'

describe('newsSourceQuality', () => {
  it('C1 classifies 股市爆料同學會 title cues as hard', () => {
    expect(classifyNewsSource({ title: '禾榮科 今日股價與討論-股市爆料同學會' })).toEqual({
      tier: 'hard',
      qualityFlags: ['forum-title-cue'],
    })
  })

  it('C2 classifies known forum host + /forum path as hard', () => {
    expect(
      classifyNewsSource({
        publisherUrl: 'https://www.cmoney.tw/forum/article/123',
        title: '一般討論',
      })
    ).toMatchObject({ tier: 'hard', qualityFlags: ['forum-host-path'] })
  })

  it('C3 classifies 鉅亨號 as editorial-opinion', () => {
    expect(
      classifyNewsSource({ source: '鉅亨號', publisherUrl: 'https://hao.cnyes.com' }).tier
    ).toBe('editorial-opinion')
  })

  it('C4 keeps news.cnyes.com as clean', () => {
    expect(
      classifyNewsSource({
        source: 'news.cnyes.com',
        publisherUrl: 'https://news.cnyes.com/news/id/123',
        title: '台股早盤震盪',
      }).tier
    ).toBe('clean')
  })

  it('C5 classifies CMoney投資網誌 as editorial-summary', () => {
    expect(
      classifyNewsSource({
        source: 'CMoney投資網誌',
        publisherUrl: 'https://cmnews.com.tw/articles/1',
      }).tier
    ).toBe('editorial-summary')
  })

  it('C6 classifies market-hype language as soft', () => {
    expect(classifyNewsSource({ title: '主力大舉買進，個股鎖漲停' })).toEqual({
      tier: 'soft',
      qualityFlags: ['market-hype'],
    })
  })

  it('C7 defaults normal publisher rows to clean', () => {
    expect(classifyNewsSource({ source: '經濟日報', title: '台股創新高' })).toEqual({
      tier: 'clean',
      qualityFlags: [],
    })
  })

  it('C8 normalizes rss- and api- source prefixes', () => {
    expect(classifyNewsSource({ source: 'rss-鉅亨號' }).tier).toBe('editorial-opinion')
    expect(classifyNewsSource({ source: 'api-鉅亨號' }).tier).toBe('editorial-opinion')
  })

  it('C9 normalizes feature flag modes conservatively', () => {
    expect(readNewsSourceQualityMode({ NEWS_SOURCE_QUALITY_MODE: 'enforce' })).toBe('enforce')
    expect(normalizeNewsSourceQualityMode('shadow')).toBe('shadow')
    expect(normalizeNewsSourceQualityMode('invalid')).toBe('off')
    expect(shouldClassifyNewsSourceQuality('shadow')).toBe(true)
    expect(shouldEnforceNewsSourceQuality('shadow')).toBe(false)
  })

  it('C10 decodes HTML entities before title matching', () => {
    expect(
      decodeHtmlEntities('A&amp;B &#32929;&#24066;&#29190;&#26009;&#21516;&#23416;&#26371;')
    ).toBe('A&B 股市爆料同學會')
    expect(
      classifyNewsSource({
        title: '&#32929;&#24066;&#29190;&#26009;&#21516;&#23416;&#26371;',
      }).tier
    ).toBe('hard')
  })
})

// @ts-check
/**
 * research corpus 原本以股票代碼為唯一 key 維度：`research/<code>/<ts>.json`。
 * 兩個 portfolio 研究同一檔股票會寫到同一個 key，後寫的靜默蓋掉先寫的 ——
 * 週五自動研究要同時跑 me / demoinsider / podcast-h2-tracking，所以先加維度。
 *
 * 兩件事必須同時成立：
 *   1. 有 portfolioId 時各自有命名空間
 *   2. 沒有 portfolioId 時**逐字**維持舊形狀 —— live 上那唯一一份既有 artifact
 *      (`research/PORTFOLIO/1774062104208.json`) 不能因為加維度而讀不到
 *
 * 另外 scope 會原封不動進 GCS 物件名，所以 segment 要擋掉穿越。
 */
import { describe, expect, it } from 'vitest'
import {
  getResearchArtifactKey,
  getResearchPrefix,
  getResearchScope,
} from '../../api/_lib/research-store.js'

describe('research corpus 的 portfolio 維度', () => {
  it('沒有 portfolioId 時逐字維持既有 key 形狀', () => {
    expect(getResearchArtifactKey(getResearchScope('PORTFOLIO'), 1774062104208)).toBe(
      'research/PORTFOLIO/1774062104208.json'
    )
    expect(getResearchArtifactKey(getResearchScope('2330'), 123)).toBe('research/2330/123.json')
    expect(getResearchPrefix(getResearchScope('2330'))).toBe('research/2330/')
  })

  it('有 portfolioId 時各自有命名空間，同一檔不再互相覆蓋', () => {
    const mine = getResearchArtifactKey(getResearchScope('2330', 'me'), 123)
    const theirs = getResearchArtifactKey(getResearchScope('2330', 'demoinsider'), 123)
    expect(mine).toBe('research/me/2330/123.json')
    expect(theirs).toBe('research/demoinsider/2330/123.json')
    expect(mine).not.toBe(theirs)
  })

  it('tracking universe 只是第三個 portfolio id，不需要特例', () => {
    expect(getResearchArtifactKey(getResearchScope('PORTFOLIO', 'podcast-h2-tracking'), 9)).toBe(
      'research/podcast-h2-tracking/PORTFOLIO/9.json'
    )
  })

  it('擋掉會跳出 research 命名空間的 segment', () => {
    // 本機 resolver 把 / 換成 __ 所以檔案系統跑不掉，但 GCS 物件名是原字串。
    for (const bad of ['..', '../etc', 'a/../../b', 'has space', 'semi;colon']) {
      expect(() => getResearchScope(bad)).toThrow()
      expect(() => getResearchScope('2330', bad)).toThrow()
    }
    // 空字串只在 code 位置是錯誤；在 portfolioId 位置代表「沒提供」，
    // 由下面那支測試斷言它退回舊形狀而不是拋錯。
    for (const blank of ['', '   ']) {
      expect(() => getResearchScope(blank)).toThrow()
    }
  })

  it('空白 portfolioId 視同未提供，退回舊形狀而不是產生 research//2330/', () => {
    for (const blank of ['', '   ', null, undefined]) {
      expect(getResearchArtifactKey(getResearchScope('2330', blank), 1)).toBe('research/2330/1.json')
    }
  })
})

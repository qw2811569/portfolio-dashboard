// @ts-check
import { describe, expect, it } from 'vitest'
import {
  NEWS_EMPTY_REASONS,
  NEWS_EMPTY_REASON_COPY,
  getNewsEmptyReasonCopy,
  newsEmptyCopyByCodeFromCoverage,
} from '../../src/lib/newsEmptyReasonCopy.js'

describe('newsEmptyReasonCopy (single authority for emptyReason → sentence)', () => {
  it('renders every known reason with the stock name, and the cap-truncated sentence names the cap', () => {
    expect(NEWS_EMPTY_REASONS).toEqual([
      'no-google-results',
      'all-hard-filtered',
      'window-filtered-out',
      'no-finmind-news',
      'instrument-excluded',
      'coverage-inconsistent',
      'cap-truncated',
    ])
    expect(getNewsEmptyReasonCopy('cap-truncated', '台達電')).toBe(
      '系統有抓到 台達電 的新聞，但這次整體筆數超過蒐集上限，被截掉後一則都沒留下。'
    )
    expect(getNewsEmptyReasonCopy('window-filtered-out', '2330')).toContain('超出目前的時間範圍')
    for (const reason of NEWS_EMPTY_REASONS) {
      expect(typeof NEWS_EMPTY_REASON_COPY[reason]).toBe('function')
      expect(getNewsEmptyReasonCopy(reason, 'X')).toBeTruthy()
    }
  })

  it('answers an unknown reason fail-closed: no claim of absence, no claim of reminders-only', () => {
    // Codex R8 on #1112: an unknown reason means the producer stamped an enum this
    // build has not learned; "近期沒有…" / "目前只有系統提醒" would be counterfactual.
    for (const reason of ['all-empty', 'brand-new-reason', ' cap-truncated-v2 ']) {
      const copy = getNewsEmptyReasonCopy(reason, '台達電')
      expect(copy).toBe('新聞蒐集狀態未知，暫時無法確認 台達電 是否有相關新聞。')
      expect(copy).not.toMatch(/沒有|只有系統提醒/u)
    }
  })

  it('returns null only for no reason at all, so a surface applies its own no-reason fallback', () => {
    expect(getNewsEmptyReasonCopy('', '台達電')).toBeNull()
    expect(getNewsEmptyReasonCopy(null, '台達電')).toBeNull()
    expect(getNewsEmptyReasonCopy(undefined, '台達電')).toBeNull()
  })

  it('falls back to 本檔 when no stock name is given', () => {
    expect(getNewsEmptyReasonCopy('no-google-results', '')).toBe(
      'Google 新聞沒有找到 本檔 的近期內容。'
    )
  })
})

describe('coverage adapter — maps a NAMED reason in the coverage payload to sentences (Codex R16 / R22 on #1112)', () => {
  it('coverage payload → sentence per held code (the code is the name), unknown fail-closed, absent null, malformed payload {}', () => {
    const copyByCode = newsEmptyCopyByCodeFromCoverage(
      {
        coverage: {
          byStock: {
            2330: { emptyReason: 'window-filtered-out' },
            2317: { emptyReason: 'brand-new-producer-reason' },
            2603: { emptyReason: null },
            9999: { emptyReason: 'cap-truncated' },
          },
        },
      },
      ['2330', '2317', '2603', '0050']
    )
    expect(copyByCode).toEqual({
      2330: '系統找到 2330 的內容，但都超出目前的時間範圍。試試拉長時間範圍看看。',
      2317: '新聞蒐集狀態未知，暫時無法確認 2317 是否有相關新聞。',
      2603: null,
    })
    // the request cache hands the panel `metadata.coverage`; the raw response has `coverage`
    expect(
      newsEmptyCopyByCodeFromCoverage(
        { metadata: { coverage: { byStock: { 2330: { emptyReason: 'no-finmind-news' } } } } },
        ['2330']
      )
    ).toEqual({ 2330: 'FinMind 沒有 2330 的近期新聞。' })
    expect(newsEmptyCopyByCodeFromCoverage(null, ['2330'])).toEqual({})
    expect(newsEmptyCopyByCodeFromCoverage({ coverage: { byStock: [] } }, ['2330'])).toEqual({})
    expect(newsEmptyCopyByCodeFromCoverage({ coverage: {} }, ['2330'])).toEqual({})
  })
})

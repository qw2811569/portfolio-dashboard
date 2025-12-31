import { describe, expect, it } from 'vitest'
import { getReviewMeta } from '../../src/lib/eventsPanelHelpers.js'
import { C } from '../../src/theme.js'

// B12a #80 honesty: a closed/past event whose prediction was never adjudicated
// (correct is not strictly true/false) must NOT masquerade as '已驗證'. It reads
// '未驗證' — a stated fact with no promise of imminent verification (deliberately
// not '待驗證', which would over-promise and collide with the autoReviewReady badge).
describe('getReviewMeta honesty (B12a #80)', () => {
  it('closed/past + correct:true → 驗證命中', () => {
    expect(getReviewMeta({ status: 'closed', correct: true }).label).toBe('驗證命中')
    expect(getReviewMeta({ status: 'past', correct: true }).label).toBe('驗證命中')
  })

  it('closed/past + correct:false → 驗證失準', () => {
    expect(getReviewMeta({ status: 'closed', correct: false }).label).toBe('驗證失準')
    expect(getReviewMeta({ status: 'past', correct: false }).label).toBe('驗證失準')
  })

  it('closed/past + undetermined outcome → 未驗證, never 已驗證/待驗證', () => {
    for (const status of ['closed', 'past']) {
      // null / undefined / non-boolean garbage all = "not adjudicated"
      for (const correct of [null, undefined, 0, 'true', 'false', NaN, '']) {
        const label = getReviewMeta({ status, correct }).label
        expect(label).toBe('未驗證')
        expect(label).not.toBe('已驗證')
        expect(label).not.toBe('待驗證')
      }
      // field entirely absent is the same unverified state
      expect(getReviewMeta({ status }).label).toBe('未驗證')
    }
  })

  it('未驗證 carries the unresolved-amber styling, not the settled-mute gray', () => {
    const meta = getReviewMeta({ status: 'past', correct: null })
    expect(meta.color).toBe(C.textSec)
    // must not reuse the old settled '已驗證' gray (C.textMute) which read as "done"
    expect(meta.color).not.toBe(C.textMute)
  })

  it('never emits the literal 已驗證 for ANY status × correct combination', () => {
    const statuses = ['past', 'closed', 'tracking', 'pending', undefined, 'unknown']
    const corrects = [true, false, null, undefined, 0, 'true']
    for (const status of statuses) {
      for (const correct of corrects) {
        expect(getReviewMeta({ status, correct }).label).not.toBe('已驗證')
      }
    }
  })

  it('tracking → 追蹤中; other/pending → 待觀察', () => {
    expect(getReviewMeta({ status: 'tracking' }).label).toBe('追蹤中')
    expect(getReviewMeta({ status: 'pending', correct: null }).label).toBe('待觀察')
    expect(getReviewMeta({}).label).toBe('待觀察')
  })
})

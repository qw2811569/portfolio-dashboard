// @ts-check
import { describe, expect, it } from 'vitest'

import { rosterReviewDue } from '../../scripts/lib/revenue-checkpoint.mjs'

// 到期偵測只比日期，不判指標。判定吃 tracking-universe 既有的「下車訊號」欄，
// 那是另一步、需要新資料源（事件日曆／EPS 查詢／閾值），三方定案要 ≥3 案例才做。
describe('rosterReviewDue', () => {
  it('上次檢查點已過就列為到期，未過的不列', () => {
    const rows = [
      { code: '2376', lastCheckpoint: '2026-06-10' },
      { code: '8086', lastCheckpoint: '2026-07-10' },
    ]
    expect(rosterReviewDue(rows, '2026-07-29')).toEqual(['2376'])
  })
})

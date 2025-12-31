// @ts-check
import { describe, expect, it } from 'vitest'

import { nextRevenueCheckpoint } from '../../scripts/lib/revenue-checkpoint.mjs'

// 台股月營收：依證交法規，公司須於次月 10 日前公布上月營收。
// 追蹤池的 event_horizon 原本填一次性事件（`2026-06-01 NVIDIA keynote`），
// 事件過了就永久過期——2026-07-28 實測 check-tracking-universe FAIL
//「檔內 13 個日期全部已過期，event horizon 走完了」。
// 改成滾動檢查點就不會走完：用戶 2026-07-29 定的節奏是每月營收。
describe('nextRevenueCheckpoint', () => {
  it('月中查詢時，下一個檢查點是本月 10 號', () => {
    expect(nextRevenueCheckpoint('2026-07-03')).toBe('2026-07-10')
  })

  it('過了 10 號就滾到下個月，跨年要進位', () => {
    expect(nextRevenueCheckpoint('2026-07-29')).toBe('2026-08-10')
    expect(nextRevenueCheckpoint('2026-12-31')).toBe('2027-01-10')
  })

  it('剛好 10 號當天仍算本期檢查點，不提前滾走', () => {
    expect(nextRevenueCheckpoint('2026-07-10')).toBe('2026-07-10')
  })

  it('格式不對要 throw，不得猜', () => {
    expect(() => nextRevenueCheckpoint('2026/07/10')).toThrow(/YYYY-MM-DD/)
  })
})

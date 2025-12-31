// @ts-check
// 追蹤池的滾動檢查點。
//
// 為什麼存在：`docs/podcast/tracking-universe.md` 的 `event_horizon` 欄原本填一次性事件
//（`2026-06-01 NVIDIA keynote`、`Q2 法說`），事件過了就永久過期——
// 2026-07-28 實測 `check-tracking-universe` FAIL「檔內 13 個日期全部已過期，
// event horizon 走完了」。一次性錨點必然走完，週期性的不會。
//
// 節奏由用戶 2026-07-29 定：每月營收。台股規定公司須於次月 10 日前公布上月營收，
// 所以檢查點是每月 10 號，到期自動滾下一期。
//
// 這支只算日期。**判定用哪個指標、達到什麼條件要出場，吃的是 tracking-universe
// 既有的「下車訊號」欄**（十檔都已寫好），不是這裡再發明一份。

export const REVENUE_DISCLOSURE_DAY = 10

/**
 * 給定日期之後（含當日）的下一個營收檢查點。
 * @param {string} isoDate YYYY-MM-DD
 * @returns {string} YYYY-MM-DD
 */
export function nextRevenueCheckpoint(isoDate) {
  const match = String(isoDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) throw new Error(`nextRevenueCheckpoint 需要 YYYY-MM-DD，收到「${isoDate}」`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const pad = (n) => String(n).padStart(2, '0')
  if (day <= REVENUE_DISCLOSURE_DAY) {
    return `${year}-${pad(month)}-${pad(REVENUE_DISCLOSURE_DAY)}`
  }
  const rolled = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 }
  return `${rolled.y}-${pad(rolled.m)}-${pad(REVENUE_DISCLOSURE_DAY)}`
}

/**
 * 哪幾檔的檢查點已經過了、該重看。
 *
 * **只比日期，不判指標。** 到期不等於該下車——判定吃 tracking-universe 既有的
 * 「下車訊號」欄（十檔都已寫好），那需要事件日曆／EPS 查詢／閾值定義，
 * 屬另一組資料源；三方 2026-07-28 定案要 schema 有 ≥3 個案例才做自動結算，
 * 目前只有營邦 3693 一個。
 *
 * 這支存在的意義是取代「等人用眼睛發現」——營邦的退出就是人看到的，不是系統叫的。
 *
 * @param {{ code: string, lastCheckpoint: string }[]} rows
 * @param {string} today YYYY-MM-DD
 * @returns {string[]} 到期的股票代號
 */
export function rosterReviewDue(rows, today) {
  if (!Array.isArray(rows)) throw new Error('rosterReviewDue 需要 rows 陣列')
  return rows
    .filter((row) => checkpointAfter(row.lastCheckpoint) < today)
    .map((row) => row.code)
}

/**
 * 嚴格在 isoDate 之後的下一個檢查點。
 *
 * nextRevenueCheckpoint 對「剛好 10 號」回傳當天（那是給「現在該看哪一期」用的）；
 * 但 lastCheckpoint 是**已經做過**的那期，下一期必須嚴格更晚，否則永遠停在原地。
 * 兩個語意不同，不共用同一支——共用就會像第一版那樣把剛檢查完的股票算成到期。
 *
 * @param {string} isoDate YYYY-MM-DD
 * @returns {string} YYYY-MM-DD
 */
export function checkpointAfter(isoDate) {
  const match = String(isoDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) throw new Error(`checkpointAfter 需要 YYYY-MM-DD，收到「${isoDate}」`)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const pad = (n) => String(n).padStart(2, '0')
  if (day < REVENUE_DISCLOSURE_DAY) return `${year}-${pad(month)}-${pad(REVENUE_DISCLOSURE_DAY)}`
  const rolled = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 }
  return `${rolled.y}-${pad(rolled.m)}-${pad(REVENUE_DISCLOSURE_DAY)}`
}

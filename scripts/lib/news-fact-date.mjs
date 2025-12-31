// @ts-check
// Gemini 新聞的 `date` 是**事實日**——新聞發生那天（followups #25，`.tmp/scripts-utc-today/discussion.md` R1–R3）。
//
// 舊碼在缺 date 時補「匯入當下的 UTC 日期」：台北凌晨匯入會存成前一天，而且任何時間匯入一則沒有日期的
// 舊新聞，都會憑空得到匯入日。換成台北今天一樣是捏造事實日（盤後鐵約 R5 不授權補日期），所以改成：
// 缺或不合法就**不匯入**，逐則印出原因與跳過數。合法日期照原字串保留；只用 normalizeTradingDayKey
// 驗它是真的曆日——不判交易日，週末新聞照收、不搬到週五。
import { normalizeTradingDayKey } from '../../src/lib/datetime.js'

/** @param {unknown} value */
const kindOf = (value) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value)

/**
 * @param {unknown} value 一則新聞的 `date`
 * @returns {{ ok: true, date: string } | { ok: false, reason: string }}
 */
export function checkNewsFactDate(value) {
  if (value === undefined) return { ok: false, reason: '沒有 date' }
  if (typeof value !== 'string') return { ok: false, reason: `date 不是字串（${kindOf(value)}）` }
  if (!value.trim()) return { ok: false, reason: 'date 是空白' }
  if (!normalizeTradingDayKey(value)) return { ok: false, reason: `date「${value}」不是合法日期` }
  return { ok: true, date: value }
}

/**
 * 依事實日把新聞分成「可匯入」與「跳過」。可匯入的保留原本在 `facts` 裡的位置（有的 importer 拿位置組 id，
 * 先濾掉再編號會讓後面合法新聞的 id 位移）。跳過的逐則印原因，最後印總數（零也印）。
 * @template {{ title?: unknown, date?: unknown }} T
 * @param {T[]} facts
 * @param {(line: string) => void} [print]
 * @returns {Array<{ fact: T, index: number }>}
 */
export function keepNewsWithFactDate(facts, print = console.log) {
  /** @type {Array<{ fact: T, index: number }>} */
  const kept = []
  let skipped = 0
  facts.forEach((fact, index) => {
    const result = checkNewsFactDate(fact?.date)
    if (result.ok) {
      kept.push({ fact, index })
      return
    }
    skipped += 1
    const title =
      typeof fact?.title === 'string' && fact.title.trim()
        ? fact.title.trim().slice(0, 40)
        : '（無標題）'
    print(`  跳過第 ${index + 1} 則「${title}」：${result.reason}`)
  })
  print(`缺事實日或日期不合法、不匯入：${skipped} 則`)
  return kept
}

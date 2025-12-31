// @ts-check
import {
  STOCK_SIGNAL_BATCH_FAILED_VERDICT,
  STOCK_SIGNAL_FALLBACK_NOT_RUN,
  STOCK_SIGNAL_FALLBACK_TIMEOUT,
  STOCK_SIGNAL_PENDING_VERDICT,
} from './stockSignalContract.js'
import { BRAIN_AUDIT_UNCOVERED_RULE_REASON } from './brainRuntime.js'

// DAILY LOCK 契約 10.6：這五句已經存進封存日報，不回寫；收盤分析頁印出時改印 10.4 的新句。
// 只比對整句，不做部分比對，所以不會碰到 AI 寫的文字。
const STORED_DAILY_COPY = new Map([
  ['個股判定待補（待 AI 升級補上）', STOCK_SIGNAL_PENDING_VERDICT],
  ['AI 分析逾時，個股判定尚未產出 · 可在面板重試', STOCK_SIGNAL_FALLBACK_TIMEOUT],
  ['尚未跑收盤 AI · 點重新分析後補上個股判定', STOCK_SIGNAL_FALLBACK_NOT_RUN],
  ['AI 個股分析失敗，請點重試重新產出這批判定。', STOCK_SIGNAL_BATCH_FAILED_VERDICT],
  [
    '今日分析未明確覆蓋此舊規則，先標記為待更新，避免在缺乏驗證時被當成仍然有效。',
    BRAIN_AUDIT_UNCOVERED_RULE_REASON,
  ],
])

/**
 * @template T
 * @param {T} value
 * @returns {T | string}
 */
export function resolveStoredDailyCopy(value) {
  if (typeof value !== 'string') return value
  return STORED_DAILY_COPY.get(value.trim()) ?? value
}

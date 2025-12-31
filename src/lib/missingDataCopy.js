// @ts-check
/** #1124 opt-in API. No existing visible consumer is changed by PR-1. */
import { resolveDailyAccuracyGate } from './accuracyGateUi.js'

const definitions = Object.freeze({
  unavailable: Object.freeze({ label: '目前沒有可用資料', body: '現有資料不足以支持完整結論。' }),
  incomplete: Object.freeze({
    label: '目前資料不完整',
    body: '目前僅有部分資料，請留意資料日期。',
  }),
})
export const MISSING_DATA_TOKEN_IDS = Object.freeze(Object.keys(definitions))
const minted = new WeakSet()
const schedules = new WeakSet()
export const MANAGED_MISSING_DATA_JOBS = Object.freeze({
  'daily-confirmation': 'jcv-confirm-daily-report.timer',
})
export const MISSING_DATA_ACTIONS = Object.freeze(['AccuracyGateBlock.onRetry'])

/** @param {'unavailable' | 'incomplete'} id */
export function missingDataToken(id) {
  if (typeof id !== 'string' || !Object.hasOwn(definitions, id))
    throw new TypeError('unknown missing-data token')
  const token = Object.freeze({ id, ...definitions[id] })
  minted.add(token)
  return token
}
/** @param {unknown} value */
export function isMissingDataToken(value) {
  return typeof value === 'object' && value !== null && minted.has(value)
}
/**
 * Source inventory proves job identity only, not live enablement or data delivery.
 * @param {{ kind: 'scheduled', job: 'daily-confirmation', unit: string } |
 * { kind: 'action-triggered', action: 'AccuracyGateBlock.onRetry' }} identity
 */
export function missingDataSchedule(identity) {
  if (!identity || typeof identity !== 'object') throw new TypeError('schedule identity required')
  const schedule = { ...identity }
  const keys = Object.keys(schedule).sort().join(',')
  if (schedule.kind === 'scheduled') {
    if (
      keys !== 'job,kind,unit' ||
      typeof schedule.job !== 'string' ||
      typeof schedule.unit !== 'string' ||
      !Object.hasOwn(MANAGED_MISSING_DATA_JOBS, schedule.job) ||
      MANAGED_MISSING_DATA_JOBS[schedule.job] !== schedule.unit
    )
      throw new TypeError('scheduled requires managed job and matching unit')
  } else if (schedule.kind === 'action-triggered') {
    if (keys !== 'action,kind' || !MISSING_DATA_ACTIONS.includes(schedule.action))
      throw new TypeError('action-triggered requires action schedule')
  } else throw new TypeError('unknown schedule kind')
  Object.freeze(schedule)
  schedules.add(schedule)
  return schedule
}
/**
 * @param {unknown} token
 * @param {unknown} [schedule]
 */
export function renderMissingDataToken(token, schedule) {
  if (!isMissingDataToken(token))
    throw new TypeError('raw strings and token-shaped objects are forbidden')
  if (
    schedule !== undefined &&
    (!schedule || typeof schedule !== 'object' || !schedules.has(schedule))
  )
    throw new TypeError('unvalidated schedule')
  return Object.freeze({
    .../** @type {{id: string, label: string, body: string}} */ (token),
    nextCheck: !schedule
      ? null
      : /** @type {{kind: string}} */ (schedule).kind === 'scheduled'
        ? '依排程再次檢查；以當次回應為準。'
        : '操作後重新檢查；以當次回應為準。',
  })
}
/**
 * Fixture and future callers use the actual daily gate resolver context.
 * @param {Parameters<typeof resolveDailyAccuracyGate>[0]} context
 */
export function resolveDailyMissingDataToken(context) {
  const gate = resolveDailyAccuracyGate(context)
  // Auth, compliance and quality gates are not evidence of missing data.
  if (gate?.reason !== 'stale-data') return null
  return missingDataToken('incomplete')
}

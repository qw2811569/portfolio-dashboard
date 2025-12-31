// @ts-check
import {
  chipsRowDayCompleteness,
  CHIPS_DAY_COMPLETE_POLICY_VERSION,
} from '../../../src/lib/chipsDayCompleteness.js'
import { chipsCoreApplicable } from '../../../src/lib/chipsCoreWinner.js'
import { resolveLastTradingDayKey } from '../../../src/lib/market.js'
import { readRetargetDay, resetRetargetDaysForTest } from './retarget-day.js'
import {
  beforePublicationHour,
  readPublicationReadiness,
  resetPublicationChecksForTest,
} from './publication-check.js'
import { buildHoldingChipDomain, computeStartDateForTrailingWindow } from './build-record.js'

// §3.4: D/E share one request budget, with separate process-wide phase slots.
export const CORE_DEADLINE_MS = 25_000
export const BUILD_DISPATCH_CUTOFF_MS = 10_000
export const BUILD_ATTEMPT_BACKOFF_MS = 5 * 60_000
// Keep the builder's market across multiple retry windows, but not forever.
const MARKET_HINT_RETENTION_MS = 24 * 60 * 60_000
const dayBuildAttempts = new Map()
const buildMarkets = new Map()
const marketRejudgments = new Map()
const phases = { D: { active: 0, queue: [] }, E: { active: 0, queue: [] } }

function pruneDayBuildState(now) {
  for (const [key, attempt] of dayBuildAttempts) {
    if (!attempt.pending && now - attempt.failedAt >= BUILD_ATTEMPT_BACKOFF_MS)
      dayBuildAttempts.delete(key)
  }
  for (const [key, entry] of buildMarkets) {
    if (!dayBuildAttempts.get(key)?.pending && now - entry.at >= MARKET_HINT_RETENTION_MS)
      buildMarkets.delete(key)
  }
  for (const [key, at] of marketRejudgments) {
    if (!dayBuildAttempts.get(key)?.pending && now - at >= BUILD_ATTEMPT_BACKOFF_MS)
      marketRejudgments.delete(key)
  }
}

export function dayBuildStateSizesForTest() {
  return {
    attempts: dayBuildAttempts.size,
    markets: buildMarkets.size,
    rejudgments: marketRejudgments.size,
  }
}

function runBuildPhase(phase, budget, build) {
  const state = phases[phase]
  return new Promise((resolve, reject) => {
    const dispatch = () => {
      if (!budget.canDispatch()) {
        reject(Object.assign(new Error('build dispatch cutoff'), { code: 'BUILD_NOT_DISPATCHED' }))
        return
      }
      state.active += 1
      Promise.resolve()
        .then(build)
        .then(resolve, reject)
        .finally(() => {
          state.active -= 1
          while (state.active < 6 && state.queue.length) state.queue.shift()()
        })
    }
    if (state.active < 6) dispatch()
    else state.queue.push(dispatch)
  })
}

/** Clear process attempt state between isolated handler tests. */
export function resetDayBuildAttemptsForTest() {
  dayBuildAttempts.clear()
  buildMarkets.clear()
  marketRejudgments.clear()
  resetRetargetDaysForTest()
  resetPublicationChecksForTest()
}

// Only failures are retained; a DC success is never a result memo or a backoff.
function startDayBuild(code, date, build, budget, rejudge) {
  const now = Date.now()
  pruneDayBuildState(now)
  const key = JSON.stringify([code, date])
  const previous = dayBuildAttempts.get(key)
  if (previous) return previous.pending
  if (rejudge && now - (marketRejudgments.get(key) ?? -Infinity) < BUILD_ATTEMPT_BACKOFF_MS)
    return null
  const attempt = { pending: null, failedAt: null, market: null, reason: null }
  const settle = (row, error) => {
    // A test reset must not let an old detached build repopulate the new state.
    if (dayBuildAttempts.get(key) !== attempt) return
    if (row?.coreBuild?.market)
      buildMarkets.set(key, { market: row.coreBuild.market, at: Date.now() })
    if (error?.code === 'BUILD_NOT_DISPATCHED') dayBuildAttempts.delete(key)
    else if (!error && isDayCompleteForRequest(row, code, date)) dayBuildAttempts.delete(key)
    else {
      attempt.failedAt = Date.now()
      attempt.market = row?.coreBuild?.market ?? null
      attempt.reason = error ? 'build-failed' : chipsRowDayCompleteness(row, date).reason
      attempt.pending = null
    }
  }
  attempt.pending = Promise.resolve()
    .then(() =>
      runBuildPhase('D', budget, () => {
        if (rejudge) marketRejudgments.set(key, Date.now())
        return build(code, date)
      })
    )
    .then(
      (row) => {
        settle(row, false)
        return row
      },
      (error) => {
        settle(null, error)
        throw error
      }
    )
  dayBuildAttempts.set(key, attempt)
  return attempt.pending
}
export const HOLDINGS_TERMINAL_STATES = Object.freeze([
  'exact',
  'live-D',
  'key',
  'retarget-live',
  'retarget-memo',
  'unresolved',
])
export const HOLDINGS_UNRESOLVED_REASONS = Object.freeze([
  'deadline-not-dispatched',
  'deadline-unfinished',
  'build-not-day-complete',
  'no-dc-in-bounds',
  'inventory-error',
  'gated-unpublished',
  'backoff',
])

/** The predicate owns completeness; applicability additionally owns query identity. */
export function isDayCompleteForRequest(row, code, date) {
  return (
    chipsRowDayCompleteness(row, date).state === 'complete' &&
    chipsCoreApplicable(
      row,
      buildHoldingChipDomain(code, {
        date,
        startDate: computeStartDateForTrailingWindow(date, 9),
        endDate: date,
        includePriceSanity: true,
      })
    )
  )
}

/** A single absolute budget, including list/read waits and subsequent sections. */
export function createCoreBudget(startedAt) {
  return {
    canDispatch: () => Date.now() - startedAt < BUILD_DISPATCH_CUTOFF_MS,
    isExpired: () => Date.now() - startedAt >= CORE_DEADLINE_MS,
    async wait(promise) {
      const remaining = CORE_DEADLINE_MS - (Date.now() - startedAt)
      const error = () => Object.assign(new Error('chips core deadline'), { code: 'CORE_DEADLINE' })
      // Attach a rejection handler even when the budget is already exhausted.
      if (remaining <= 0) {
        if (typeof promise !== 'function') void Promise.resolve(promise).catch(() => {})
        throw error()
      }
      let timer
      try {
        return await Promise.race([
          typeof promise === 'function' ? Promise.resolve().then(promise) : promise,
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(error()), remaining)
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

function previousDate(date, back) {
  const day = new Date(`${date}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() - back)
  return day.toISOString().slice(0, 10)
}

/**
 * Per-code newest DC selection. readCandidate is request-memoized by the handler
 * and shared with focus/sector. CAS writer re-reads remain a separate transaction.
 * @param {{ codes: string[], date: string, readCandidate: Function, inventory: Function,
 * build: Function, persist: Function, budget: ReturnType<typeof createCoreBudget>,
 * isUsable: Function, maxBack: number, inventoryLimit: number }} input
 */
export async function readHoldingsDays(input) {
  const { codes, date, readCandidate, inventory, build, persist, budget } = input
  pruneDayBuildState(Date.now())
  const previousTradingDay = resolveLastTradingDayKey(previousDate(date, 1))
  const selected = new Map()
  const seenCode = new Set()
  const unverified = new Set()
  const readErrors = []
  const scannedDates = []
  const reasons = new Map()
  const inspect = async (key, terminal) => {
    const candidate = await readCandidate(key)
    scannedDates.push(key)
    if (candidate.readError) {
      readErrors.push({ date: key, errorCode: candidate.readError.code || 'SNAPSHOT_READ_ERROR' })
      return candidate
    }
    const payload = candidate.payload
    for (const code of codes) {
      const row = payload?.holdings?.[code]
      if (row != null) seenCode.add(code)
      if (payload?.date === key && row && isDayCompleteForRequest(row, code, key)) {
        if (!selected.has(code)) selected.set(code, { row, day: key, terminal, candidate })
      } else if (input.isUsable(row)) unverified.add(code)
    }
    return candidate
  }
  const exact = await inspect(date, 'exact')
  const missing = codes.filter((code) => !selected.has(code))
  // Publication gates only D dispatch, never independent history reads or E.
  const readinessPromise =
    missing.length && budget.canDispatch()
      ? budget.wait(() => readPublicationReadiness(date)).catch(() => null)
      : Promise.resolve(null)
  // Same six worker fan-out as the existing live builder, with an absolute
  // dispatch cutoff. Late D completions may persist but cannot change this response.
  let next = 0
  const attempts = []
  const dPhase = Promise.all(
    Array.from({ length: Math.min(6, missing.length) }, async () => {
      const readiness = await readinessPromise
      while (next < missing.length) {
        const code = missing[next++]
        if (!budget.canDispatch()) {
          reasons.set(code, 'deadline-not-dispatched')
          continue
        }
        const key = JSON.stringify([code, date])
        const hint =
          buildMarkets.get(key)?.market || exact.payload?.holdings?.[code]?.coreBuild?.market
        const hintKnown = hint === 'listed' || hint === 'otc'
        const ready = readiness?.[hint]
        const otherReady = hintKnown && readiness?.[hint === 'listed' ? 'otc' : 'listed']
        const rejudge = hintKnown && !ready && otherReady
        if (
          !readiness ||
          !(ready || otherReady || (!hintKnown && (readiness.listed || readiness.otc)))
        ) {
          reasons.set(code, 'gated-unpublished')
          continue
        }
        if (
          !dayBuildAttempts.get(key)?.pending &&
          Date.now() - (marketRejudgments.get(key) ?? -Infinity) < BUILD_ATTEMPT_BACKOFF_MS
        ) {
          reasons.set(code, 'backoff')
          continue
        }
        const shared = startDayBuild(code, date, build, budget, rejudge)
        if (!shared) {
          reasons.set(code, 'backoff')
          continue
        }
        let timedOut = false
        const pending = shared.then((row) => {
          if (timedOut && !exact.readError) persist([row])
          return row
        })
        try {
          const row = await budget.wait(pending)
          attempts.push(row)
          if (isDayCompleteForRequest(row, code, date)) {
            selected.set(code, { row, day: date, terminal: 'live-D', candidate: null })
          } else reasons.set(code, 'build-not-day-complete')
        } catch (error) {
          timedOut = error?.code === 'CORE_DEADLINE'
          reasons.set(
            code,
            timedOut
              ? 'deadline-unfinished'
              : error?.code === 'BUILD_NOT_DISPATCHED'
                ? 'deadline-not-dispatched'
                : 'build-not-day-complete'
          )
        }
      }
    })
  )
  // The writer's DC gate independently checks every completed attempt. Reader
  // admission is not a substitute for validating persisted data.
  const retarget = async () => {
    const targets = codes.filter(
      (code) => !selected.has(code) || selected.get(code).day < previousTradingDay
    )
    let nextTarget = 0
    await Promise.all(
      Array.from({ length: Math.min(6, targets.length) }, async () => {
        while (nextTarget < targets.length) {
          const code = targets[nextTarget++]
          const result = await readRetargetDay({
            code,
            date: previousTradingDay,
            budget,
            build,
            isComplete: isDayCompleteForRequest,
            dispatch: (run) => runBuildPhase('E', budget, run),
          })
          if (result && (!selected.has(code) || selected.get(code).day < previousTradingDay)) {
            selected.set(code, { ...result, day: previousTradingDay, candidate: null })
          }
        }
      })
    )
  }
  let ePhase = Promise.resolve()
  const unresolved = () => codes.some((code) => !selected.has(code))
  for (let back = 1; back <= input.maxBack && unresolved(); back += 1) {
    const key = previousDate(date, back)
    await inspect(key, 'key')
    if (key === previousTradingDay) ePhase = retarget()
    if (readErrors.at(-1)?.errorCode === 'CORE_DEADLINE') break
  }
  let inventoryResult = null
  if (unresolved()) {
    inventoryResult = await inventory()
    const cutoff = previousDate(date, input.maxBack)
    const older = [...new Set(inventoryResult.dates)]
      .filter((key) => key < cutoff)
      .sort()
      .reverse()
      .slice(0, input.inventoryLimit)
    for (const key of older) {
      if (!unresolved()) break
      await inspect(key, 'key')
      if (readErrors.at(-1)?.errorCode === 'CORE_DEADLINE') break
    }
  }
  await Promise.all([dPhase, ePhase])
  if (!exact.readError) persist(attempts)
  const fullyRead =
    inventoryResult &&
    !inventoryResult.probeFailed &&
    readErrors.length === 0 &&
    inventoryResult.dates.every((key) => scannedDates.includes(key))
  const rowDays = {}
  const outcomes = {}
  for (const code of codes) {
    const value = selected.get(code)
    if (value) rowDays[code] = value.day
    const history =
      !value && unverified.has(code)
        ? 'has-unverified-history'
        : !seenCode.has(code) && fullyRead
          ? 'zero-history'
          : 'unknown'
    outcomes[code] = {
      terminal: value?.terminal === 'key' ? `key:${value.day}` : value?.terminal || 'unresolved',
      reason: value
        ? null
        : String(reasons.get(code) || '').startsWith('deadline-') ||
            ['backoff', 'gated-unpublished'].includes(reasons.get(code))
          ? reasons.get(code)
          : inventoryResult?.probeFailed
            ? 'inventory-error'
            : reasons.get(code) || 'no-dc-in-bounds',
      history,
    }
  }
  const sectionDay =
    [...selected.values()]
      .map((v) => v.day)
      .sort()
      .at(-1) || null
  // §3.5 stops polling only when every code reaches D. A failed first build
  // must not silently stop recovery before the subsequent backoff response.
  const awaiting = codes.filter((code) => rowDays[code] !== date)
  const retryAfterSec = beforePublicationHour(date)
    ? Math.min(
        3600,
        Math.max(600, Math.ceil((Date.parse(`${date}T14:00:00+08:00`) - Date.now()) / 1000))
      )
    : 600
  return {
    selected,
    exact,
    dayCompleteness: {
      policyVersion: CHIPS_DAY_COMPLETE_POLICY_VERSION,
      rowDays,
      codes: outcomes,
      readErrors,
      ...(awaiting.length ? { awaiting, retryAfterSec } : {}),
    },
    sectionDay,
    scannedDates,
    degraded:
      readErrors.length > 0 ||
      inventoryResult?.probeFailed === true ||
      unresolved() ||
      [...selected.values()].some((value) => value.candidate?.storage?.degraded === true),
  }
}

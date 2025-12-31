// @ts-check
// PD-8 R2: the single FinMind outbound boundary.
//
// Every repo code path that sends an HTTP request to FinMind on the live API calls the injected fetch
// THROUGH this function:
//   - api/_lib/finmind-governor.js `queryFinMindDataset` (every /api/finmind dataset, event-calendar,
//     mops-revenue / mops-announcements fallbacks, chips price series, collect-daily-events news,
//     compute-valuations' governed fetchers, HPI / snapshot / verifier / chips-sector runners);
//   - api/cron/finmind-health.js `fetchFinMindUserInfo` (the `user_info` request).
// Callers finish all their preparation (queueing, token bucket, request params, signal / timeout) first.
// Then, with NO await or re-queue between, the Asia/Taipei wall clock is read and the request is either
// refused (Sun [00:00, 07:00) → FinMindMaintenanceError, nothing sent) or handed to the fetch.
// It is not a process-wide fetch interceptor: only the URL the caller passes to this function is guarded.

import { assertFinMindAvailable, finmindMaintenanceNow } from './finmind-maintenance.js'

/**
 * @template T
 * @param {(url: string, init?: any) => Promise<T>} fetchImpl
 * @param {string} url
 * @param {any} init
 * @param {{ context?: string, clock?: () => number }} [options]
 * @returns {Promise<T>}
 */
export function sendFinMindRequest(
  fetchImpl,
  url,
  init,
  { context = '', clock = finmindMaintenanceNow } = {}
) {
  try {
    assertFinMindAvailable(clock(), { context })
  } catch (error) {
    return Promise.reject(error)
  }
  return fetchImpl(url, init)
}

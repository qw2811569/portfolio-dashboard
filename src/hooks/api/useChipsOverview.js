// @ts-check
import { useQuery } from '@tanstack/react-query'
import {
  CHIPS_OVERVIEW_CONTRACT_VERSION,
  buildChipsOverviewQueryKey,
  chipsOverviewStaleTime,
  normalizeChipsPortfolioId,
  normalizeChipsTradingDay,
  hasChipsAwaiting,
  shouldRefetchChipsOnRecovery,
} from '../../lib/chipsProvenance.js'
import {
  CHIPS_LKG_CACHE_KEY,
  encodeChipsLkgContainer,
  finalizeChipsProjection,
  parseChipsLkgContainer,
  projectChipsOverview,
  resolveChipsLkgEntry,
} from '../../lib/chipsClientLkg.js'

// Query lifetime, not component lifetime. Interval option evaluation can happen many
// times per request; count completed fetches once, including exhausted errors.
const polling = new WeakMap()
/** @returns {'always'} */
function recoveryRefetch(query) {
  // These explicit recovery checks are additional to the periodic-poll budget.
  // Do not tag a fetch already in flight (focus/reconnect merely joins it).
  const state = polling.get(query)
  if (state && query.state.fetchStatus === 'idle') state.skipNext = true
  return 'always'
}

function chipsRefetchInterval(query) {
  const data = query.state.data
  if (!hasChipsAwaiting(data)) {
    polling.delete(query)
    return false
  }
  const dc = data.meta.sections.holdings.dayCompleteness
  const signature = JSON.stringify([
    data.date,
    Object.entries(dc.rowDays || {}).sort(([a], [b]) => a.localeCompare(b)),
  ])
  const completed = query.state.dataUpdateCount + query.state.errorUpdateCount
  const previous = polling.get(query)
  const advanced = previous && completed > previous.completed
  const skipped = advanced && previous.skipNext ? 1 : 0
  const unchanged =
    previous?.signature === signature
      ? previous.unchanged + Math.max(0, completed - previous.completed - skipped)
      : 0
  polling.set(query, {
    signature,
    completed,
    unchanged,
    skipNext: Boolean(previous?.skipNext && !advanced),
  })
  if (unchanged >= 36) return false
  const seconds = Number.isFinite(dc.retryAfterSec) ? dc.retryAfterSec : 600
  return Math.min(3600, Math.max(600, seconds)) * 1000
}

function buildChipsCacheIdentity(queryKey) {
  return queryKey.slice(2).join(':')
}

/**
 * #1335 PR-C: read → one per-code selection → persist → return. The selection is pure
 * (`src/lib/chipsClientLkg.js`); this function only owns the localStorage I/O and its outcome.
 * @param {Record<string, any>} payload
 * @param {{ cacheIdentity: string, requestedCodes: string[], explicitDay: string | null }} request
 */
function resolveWithLastGood(payload, { cacheIdentity, requestedCodes, explicitDay }) {
  const storage = typeof localStorage === 'undefined' ? null : localStorage
  let raw = null
  let readError = !storage
  if (storage) {
    try {
      raw = storage.getItem(CHIPS_LKG_CACHE_KEY)
    } catch {
      readError = true
    }
  }
  const container = parseChipsLkgContainer({ raw, readError })
  const lookup = resolveChipsLkgEntry(container, {
    cacheIdentity,
    explicitDay,
    incomingDate: payload.date,
  })
  const projection = projectChipsOverview(payload, lookup.entry, { requestedCodes, explicitDay })
  let persisted = 'skipped-empty'
  if (!storage) persisted = 'unavailable'
  else if (container.status === 'read-error') persisted = 'skipped-read-error'
  else if (projection.persistable) {
    try {
      storage.setItem(
        CHIPS_LKG_CACHE_KEY,
        encodeChipsLkgContainer(
          container,
          cacheIdentity,
          projection.stored,
          new Date().toISOString()
        )
      )
      persisted = 'saved'
    } catch (error) {
      persisted = 'failed'
      console.warn('[chips-overview-lkg] persist failed', error)
    }
  }
  return finalizeChipsProjection(projection, {
    read: storage ? lookup.status : 'unavailable',
    persisted,
  })
}

/**
 * Fetches `/api/chips-overview` for the supplied holdings universe.
 *
 * Per Qwen R0 consensus on the chips PR2:
 *   - Single endpoint call per portfolio, not per stock — server fans out.
 *   - 1-hour `staleTime`: the underlying institutional / margin data is
 *     daily-cadence, so refetching on every panel mount is wasteful.
 *   - `enabled: codes.length > 0` so the hook is inert until the holdings
 *     context resolves.
 *   - `AbortController` is supplied by react-query's `signal`; passes
 *     straight through to `fetch` so portfolio switches cancel the in-flight
 *     request.
 *
 * @param {Object} args
 * @param {ReadonlyArray<string>} args.codes — holdings stock codes
 * @param {string} args.portfolioId
 * @param {string} [args.date] — optional override (YYYY-MM-DD); defaults to
 *   server's canonical Taipei trading-day upper bound (not snapshot completeness).
 * @param {boolean} [args.enabled]
 * @returns {{
 *   data: import('./useChipsOverview.types.js').ChipsOverviewResponse | undefined,
 *   isLoading: boolean,
 *   isError: boolean,
 *   error: unknown,
 *   refetch: () => void,
 * }}
 */
export function useChipsOverview({ codes = [], portfolioId, date, enabled = true } = {}) {
  const normalizedPortfolioId = normalizeChipsPortfolioId(portfolioId)
  const normalizedCodes = [...new Set(codes.map((c) => String(c || '').trim()))]
    .filter(Boolean)
    .sort()
  const normalizedDate = normalizeChipsTradingDay(date)
  const queryKey = buildChipsOverviewQueryKey({
    portfolioId: normalizedPortfolioId,
    codes: normalizedCodes,
    date: normalizedDate,
    version: CHIPS_OVERVIEW_CONTRACT_VERSION,
  })
  const cacheIdentity = buildChipsCacheIdentity(queryKey)
  return useQuery({
    queryKey,
    enabled: enabled && normalizedCodes.length > 0 && Boolean(normalizedPortfolioId),
    staleTime: (query) => chipsOverviewStaleTime(query.state.data),
    gcTime: 2 * 60 * 60 * 1000,
    refetchInterval: chipsRefetchInterval,
    refetchIntervalInBackground: false,
    refetchOnMount: (query) => (hasChipsAwaiting(query.state.data) ? recoveryRefetch(query) : true),
    refetchOnWindowFocus: (query) =>
      shouldRefetchChipsOnRecovery(query.state.data) ? recoveryRefetch(query) : false,
    refetchOnReconnect: (query) =>
      shouldRefetchChipsOnRecovery(query.state.data) ? recoveryRefetch(query) : false,
    queryFn: async ({ signal }) => {
      const response = await fetch('/api/chips-overview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          portfolioId: normalizedPortfolioId,
          codes: normalizedCodes,
          ...(normalizedDate ? { date: normalizedDate } : {}),
        }),
        signal,
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`chips-overview ${response.status}: ${text.slice(0, 200)}`)
      }
      const payload = await response.json()
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('chips-overview returned an invalid response')
      }
      return resolveWithLastGood(payload, {
        cacheIdentity,
        requestedCodes: normalizedCodes,
        explicitDay: normalizedDate,
      })
    },
  })
}

export default useChipsOverview

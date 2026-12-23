import { useEffect, useMemo, useState } from 'react'
import { API_ENDPOINTS } from '../lib/apiEndpoints.js'
import { buildMorningNote } from '../lib/morningNoteBuilder.js'
import { readStorageValue, save } from '../lib/portfolioUtils.js'

const MORNING_NOTE_LKG_CACHE_KEY = 'pf-morning-note-lkg-v1'
const MORNING_NOTE_LKG_SCHEMA_VERSION = 1
const MORNING_NOTE_LKG_MAX_ENTRIES = 8

function buildMorningNoteCacheIdentity(portfolioId, viewMode) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  const mode = String(viewMode || '').trim() === 'insider-compressed' ? 'insider' : 'standard'
  return `${normalizedPortfolioId}:${mode}`
}

function hasUsableMorningNote(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return false
  if ([note.headline, note.summary, note.lead].some((value) => String(value || '').trim())) {
    return true
  }
  if (Array.isArray(note.blocks) && note.blocks.length > 0) {
    return true
  }
  const sections = note.sections
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)) return false
  return Object.values(sections).some((value) =>
    Array.isArray(value)
      ? value.length > 0
      : Boolean(value && typeof value === 'object' && Object.keys(value).length > 0)
  )
}

function withoutLoadAvailability(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return null
  const lastGoodNote = { ...note }
  delete lastGoodNote.loadAvailability
  return lastGoodNote
}

function readMorningNoteLkg(cacheIdentity) {
  if (!cacheIdentity || typeof localStorage === 'undefined') return null
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- localStorage can throw in private/embedded contexts; an unavailable cache must not break morning-note rendering.
  try {
    const cache = readStorageValue(MORNING_NOTE_LKG_CACHE_KEY)
    if (
      !cache ||
      typeof cache !== 'object' ||
      Array.isArray(cache) ||
      cache.schemaVersion !== MORNING_NOTE_LKG_SCHEMA_VERSION
    ) {
      return null
    }
    const note = cache.entries?.[cacheIdentity]?.note
    return hasUsableMorningNote(note) ? withoutLoadAvailability(note) : null
  } catch {
    return null
  }
}

function persistMorningNoteLkg(cacheIdentity, note) {
  const lastGoodNote = withoutLoadAvailability(note)
  if (!cacheIdentity || !hasUsableMorningNote(lastGoodNote)) return

  let previous = null
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- corrupt/unavailable localStorage falls back to a new bounded LKG envelope.
  try {
    previous = readStorageValue(MORNING_NOTE_LKG_CACHE_KEY)
  } catch {
    previous = null
  }
  const previousEntries =
    previous &&
    typeof previous === 'object' &&
    !Array.isArray(previous) &&
    previous.schemaVersion === MORNING_NOTE_LKG_SCHEMA_VERSION &&
    previous.entries &&
    typeof previous.entries === 'object' &&
    !Array.isArray(previous.entries)
      ? previous.entries
      : {}
  const cachedAt = new Date().toISOString()
  const entries = Object.fromEntries(
    Object.entries({
      ...previousEntries,
      [cacheIdentity]: { cachedAt, note: lastGoodNote },
    })
      .sort(([, left], [, right]) =>
        String(right?.cachedAt || '').localeCompare(String(left?.cachedAt || ''))
      )
      .slice(0, MORNING_NOTE_LKG_MAX_ENTRIES)
  )
  // Qwen QA F1: surface (don't swallow) a persist failure. `save` is async and quota-exceeded /
  // privacy-mode storage throws reject here — dropping it silently would let a user believe the LKG
  // was cached when it wasn't, so the next degraded session shows empty instead of the last note.
  save(MORNING_NOTE_LKG_CACHE_KEY, {
    schemaVersion: MORNING_NOTE_LKG_SCHEMA_VERSION,
    entries,
  }).catch((error) => {
    console.warn('[morning-note-lkg] persist failed', error)
  })
}

function clearMorningNoteLkg(cacheIdentity) {
  if (!cacheIdentity || typeof localStorage === 'undefined') return
  let previous = null
  // eslint-disable-next-line codebase-rules/no-component-trycatch -- corrupt/unavailable localStorage must not break empty rendering for unknown portfolios.
  try {
    previous = readStorageValue(MORNING_NOTE_LKG_CACHE_KEY)
  } catch {
    return
  }
  if (
    !previous ||
    typeof previous !== 'object' ||
    Array.isArray(previous) ||
    previous.schemaVersion !== MORNING_NOTE_LKG_SCHEMA_VERSION ||
    !previous.entries ||
    typeof previous.entries !== 'object' ||
    Array.isArray(previous.entries) ||
    !(cacheIdentity in previous.entries)
  ) {
    return
  }
  const nextEntries = { ...previous.entries }
  delete nextEntries[cacheIdentity]
  save(MORNING_NOTE_LKG_CACHE_KEY, {
    schemaVersion: MORNING_NOTE_LKG_SCHEMA_VERSION,
    entries: nextEntries,
  }).catch((error) => {
    console.warn('[morning-note-lkg] clear failed', error)
  })
}

function projectTemporarilyUnavailable(note) {
  const lastGoodNote = withoutLoadAvailability(note)
  if (hasUsableMorningNote(lastGoodNote)) {
    return {
      ...lastGoodNote,
      isFallback: true,
      loadAvailability: 'temporarily-unavailable',
    }
  }
  return {
    staleStatus: 'failed',
    resolvedTradingDay: null,
    isFallback: false,
    loadAvailability: 'temporarily-unavailable',
    sections: {},
  }
}

function buildLocalFallbackNote({ holdings, theses, newsEvents, watchlist }) {
  return {
    ...buildMorningNote({
      holdings: holdings || [],
      theses,
      events: newsEvents || [],
      watchlist: watchlist || [],
      institutional: null,
      announcements: [],
    }),
    staleStatus: 'stale',
    source: 'local-runtime-fallback',
  }
}

export function useMorningNoteRuntime({
  portfolioId = '',
  portfolioName = '',
  viewMode = '',
  holdings,
  theses,
  newsEvents,
  watchlist,
  fetchImpl = globalThis.fetch,
  // Holdings perf Item 3 (Codex R1 + Qwen R3 reconciled to C'): caller signals
  // when its `portfolios` array has hydrated. Pre-fix the morning-note effect
  // re-fired with an empty portfolioName before the caller's
  // `portfolios.find(p => p.id === portfolioId)?.name` resolved, then
  // re-fired again with the resolved name and aborted the first request —
  // Codex R1 Playwright observed `GET .../morning-note?portfolioId=me ERR_ABORTED`
  // for every cold visit. Gating the remote fetch on portfolioMetaReady
  // collapses that double-fire into a single named request without losing
  // the legitimate "portfolio rename mid-session" or "viewMode toggle"
  // refetches (Qwen R3 #2, #3, #7). Defaults to `true` so callers that have
  // not yet adopted the prop see identical behaviour.
  portfolioMetaReady = true,
}) {
  const localFallbackNote = useMemo(
    () => buildLocalFallbackNote({ holdings, theses, newsEvents, watchlist }),
    [holdings, theses, newsEvents, watchlist]
  )
  const [remoteState, setRemoteState] = useState({
    requestKey: '',
    status: 'idle',
    note: null,
    lastGoodNote: null,
  })

  useEffect(() => {
    const normalizedPortfolioId = String(portfolioId || '').trim()
    const requestKey = buildMorningNoteCacheIdentity(normalizedPortfolioId, viewMode)

    if (!normalizedPortfolioId || typeof fetchImpl !== 'function') return undefined
    if (!portfolioMetaReady) {
      // Caller's portfolios array has not hydrated yet — defer the remote
      // fetch so we don't burn a generic-URL request that the named request
      // will immediately supersede once hydration completes. The local
      // fallback note still renders in the meantime via the return logic
      // below; once portfolioMetaReady flips to true the effect re-fires
      // and the single, correctly-named request goes out.
      return undefined
    }
    const persistedLastGoodNote = readMorningNoteLkg(requestKey)

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let active = true
    const url = new URL(API_ENDPOINTS.MORNING_NOTE, window.location.origin)
    url.searchParams.set('portfolioId', normalizedPortfolioId)
    if (String(portfolioName || '').trim()) {
      url.searchParams.set('portfolioName', String(portfolioName || '').trim())
    }
    if (String(viewMode || '').trim()) {
      url.searchParams.set('viewMode', String(viewMode || '').trim())
    }

    fetchImpl(url.pathname + url.search, {
      headers: {
        Accept: 'application/json',
      },
      signal: controller?.signal,
    })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}))
        if (!active) return

        if (!response.ok) {
          throw new Error(payload?.error || `morning note fetch failed (${response.status})`)
        }

        if (payload?.status === 'unknown-portfolio') {
          clearMorningNoteLkg(requestKey)
          setRemoteState({
            requestKey,
            status: 'empty',
            note: null,
            lastGoodNote: null,
          })
          return
        }

        const remoteNote = payload?.note || null
        const isSuccessfulRemoteNote = payload?.ok !== false && hasUsableMorningNote(remoteNote)
        if (isSuccessfulRemoteNote) {
          const lastGoodNote = withoutLoadAvailability(remoteNote)
          persistMorningNoteLkg(requestKey, lastGoodNote)
          setRemoteState({
            requestKey,
            status: 'success',
            note: lastGoodNote,
            lastGoodNote,
          })
          return
        }

        setRemoteState((previous) => {
          const inMemoryLastGood = previous.requestKey === requestKey ? previous.lastGoodNote : null
          const lastGoodNote = inMemoryLastGood || persistedLastGoodNote
          if (payload?.historyStatus === 'zero-history' && !lastGoodNote) {
            return {
              requestKey,
              status: 'empty',
              note: null,
              lastGoodNote: null,
            }
          }
          return {
            requestKey,
            status: 'degraded',
            note: projectTemporarilyUnavailable(lastGoodNote || remoteNote),
            lastGoodNote,
          }
        })
      })
      .catch(() => {
        if (!active) return
        setRemoteState((previous) => {
          const inMemoryLastGood = previous.requestKey === requestKey ? previous.lastGoodNote : null
          const lastGoodNote = inMemoryLastGood || persistedLastGoodNote
          return {
            requestKey,
            status: 'error',
            note: projectTemporarilyUnavailable(lastGoodNote),
            lastGoodNote,
          }
        })
      })

    return () => {
      active = false
      controller?.abort()
    }
  }, [portfolioId, portfolioName, viewMode, fetchImpl, portfolioMetaReady])

  if (!String(portfolioId || '').trim()) return localFallbackNote
  if (remoteState.requestKey !== buildMorningNoteCacheIdentity(portfolioId, viewMode)) return null
  if (remoteState.status === 'empty') return null
  if (remoteState.status === 'success') return remoteState.note
  if (['degraded', 'error'].includes(remoteState.status)) {
    return hasUsableMorningNote(remoteState.note)
      ? remoteState.note
      : projectTemporarilyUnavailable(localFallbackNote)
  }
  return null
}

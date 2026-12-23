import { hasValidOperatorToken, isLocalRequest, withApiAuth } from './_lib/auth-middleware.js'
import {
  buildMorningNoteFallbackNote,
  coerceMorningNotePortfolio,
  formatMorningNoteMarketDate,
  MORNING_NOTE_FALLBACK_COPY,
  readMorningNoteSnapshot,
  resolveMorningNotePortfolioKey,
  resolveMorningNotePortfolioMeta,
} from './_lib/morning-note.js'
import { getPortfolioPolicy } from './_lib/portfolio-policy.js'
import { PortfolioAccessError, requirePortfolio } from './_lib/require-portfolio.js'
import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
} from './_lib/snapshot-walkback.js'
import { listMorningNoteSnapshotStoreDates } from './_lib/morning-note-snapshot-store.js'
import {
  isMarketDateFallback,
  normalizeTradingDayKey,
  resolveLastTradingDayKey,
} from '../src/lib/market.js'

const SAFE_TEMPORARY_ERROR = 'Morning note is temporarily unavailable.'
// Qwen QA F2: bound the cold-start older-note read fan-out to ~2 trading months back.
const MORNING_NOTE_LKG_LOOKBACK_LIMIT = 60

function resolveRequestedPortfolioId(req) {
  return String(req?.query?.portfolioId || req?.query?.pid || '').trim() || 'me'
}

function resolveRequestedPortfolioName(req) {
  return String(req?.query?.portfolioName || req?.query?.portfolioLabel || '').trim()
}

function resolveRequestedViewMode(req) {
  return String(req?.query?.viewMode || '').trim()
}

function resolveRequestedMarketDate(req) {
  const raw = String(req?.query?.date || '').trim()
  // The regex shape alone accepts impossible calendar dates (e.g. 2026-02-31). Such a
  // value would flow through as a bogus requestedTradingDay: resolveLastTradingDayKey then
  // returns '' and isFallback silently collapses to false. normalizeTradingDayKey validates
  // the actual calendar date (null for junk), so anything malformed falls back to today.
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) && normalizeTradingDayKey(raw)
    ? raw
    : formatMorningNoteMarketDate(new Date())
}

function buildLocalDevPortfolio(snapshotKey) {
  const meta = resolveMorningNotePortfolioMeta(snapshotKey)
  return (
    getPortfolioPolicy(meta.policyId) || {
      id: meta.policyId,
      name: meta.displayName,
      owner: meta.policyId,
      compliance_mode: meta.complianceMode,
    }
  )
}

function hasText(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function hasSectionContent(sections) {
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)) return false
  return Object.values(sections).some((value) => {
    if (Array.isArray(value)) return value.length > 0
    return Boolean(value && typeof value === 'object' && Object.keys(value).length > 0)
  })
}

function hasUsableMorningNotePayload(note) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) return false
  // headline counts as usable: a「headline + empty sections」note is a legitimate
  // QUIET-DAY note (AI found nothing notable), which the contract says to show —
  // dropping it (Qwen PR2 B1) would regress to the prior day's note instead of
  // today's valid quiet-day note. A truly malformed stub with no headline and no
  // section content is still skipped by the hasSectionContent fall-through below.
  if ([note.headline, note.summary, note.lead, note.fallbackMessage].some(hasText)) return true
  if (Array.isArray(note.blocks) && note.blocks.length > 0) return true
  if (Array.isArray(note.focusPoints) && note.focusPoints.length > 0) return true
  return hasSectionContent(note.sections)
}

function isLastKnownGoodMorningNote(note) {
  if (!hasUsableMorningNotePayload(note)) return false
  const staleStatus = String(note?.staleStatus || '')
    .trim()
    .toLowerCase()
  const accuracyStatus = String(note?.accuracyStatus || '')
    .trim()
    .toLowerCase()
  const blockedReason = String(note?.blockedReason || '').trim()
  return (
    !['failed', 'missing'].includes(staleStatus) && accuracyStatus !== 'blocked' && !blockedReason
  )
}

function isLastKnownGoodMorningNoteSnapshot(snapshot, snapshotKey) {
  const snapshotStatus = String(snapshot?.status || '')
    .trim()
    .toLowerCase()
  if (['blocked', 'failed'].includes(snapshotStatus)) return false
  return isLastKnownGoodMorningNote(snapshot?.portfolios?.[snapshotKey])
}

function resolveSnapshotStatus(snapshot) {
  if (!snapshot) return 'missing'
  return String(snapshot.status || '').trim() || 'available'
}

function withResolvedMorningNoteDate(
  note,
  { requestedTradingDay, resolvedTradingDay, isFallback, scannedDates }
) {
  if (!note || typeof note !== 'object') return note
  return {
    ...note,
    requestedTradingDay,
    resolvedTradingDay,
    isFallback,
    asOf: resolvedTradingDay,
    scannedDates,
  }
}

function withMorningNoteLoadAvailability(note, loadAvailability) {
  if (!note || typeof note !== 'object') return note
  return {
    ...note,
    loadAvailability,
  }
}

async function readOlderLastKnownGoodMorningNote({
  dates,
  requestedTradingDay,
  scannedDates,
  snapshotKey,
}) {
  const alreadyScanned = new Set(scannedDates)
  const candidates = [...new Set(dates)]
    .filter((date) => date <= requestedTradingDay && !alreadyScanned.has(date))
    .sort((left, right) => right.localeCompare(left))
    // Qwen QA F2: cap the sequential read fan-out. A multi-year account's full inventory could be
    // hundreds of dates; a cold-start window-exhausted request should look back a bounded stretch
    // (~2 trading months) for a usable note rather than reading the entire history on one request.
    .slice(0, MORNING_NOTE_LKG_LOOKBACK_LIMIT)

  for (const date of candidates) {
    const snapshot = await readMorningNoteSnapshot(date)
    if (isLastKnownGoodMorningNoteSnapshot(snapshot, snapshotKey)) {
      return { date, snapshot }
    }
  }

  return null
}

async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const requestedPortfolioId = resolveRequestedPortfolioId(req)
  const requestedPortfolioName = resolveRequestedPortfolioName(req)
  const requestedViewMode = resolveRequestedViewMode(req)
  const snapshotKey = resolveMorningNotePortfolioKey(requestedPortfolioId, {
    portfolioName: requestedPortfolioName,
    viewMode: requestedViewMode,
  })
  const meta = resolveMorningNotePortfolioMeta(snapshotKey, {
    portfolioName: requestedPortfolioName,
    viewMode: requestedViewMode,
  })
  const requestedTradingDay = resolveRequestedMarketDate(req)
  const requestedDisplayDate = requestedTradingDay.replace(/-/g, '/')

  try {
    try {
      requirePortfolio(req, meta.policyId)
    } catch (error) {
      if (
        error instanceof PortfolioAccessError &&
        ['missing_auth_claim', 'portfolio_not_found'].includes(error.code) &&
        // The handler-private predicate this replaces read only VERCEL/VERCEL_ENV, so
        // the VM (NODE_ENV=production, Vercel disconnected) looked like local dev and a
        // cron-only bearer — authenticated but not entitled — read the notes without any
        // signed claim. `hasValidOperatorToken` excludes CRON_SECRET on purpose, and
        // `isLocalRequest` is the canonical predicate, fail-closed in production.
        (hasValidOperatorToken(req) || isLocalRequest(req))
      ) {
        buildLocalDevPortfolio(snapshotKey)
      } else if (error instanceof PortfolioAccessError) {
        return res.status(error.status).json({ error: error.message, code: error.code })
      } else {
        throw error
      }
    }

    if (!snapshotKey) {
      res.setHeader('Cache-Control', 'no-store, max-age=0')
      return res.status(200).json({
        ok: true,
        status: 'unknown-portfolio',
        marketDate: requestedTradingDay,
        requestedTradingDay,
        resolvedTradingDay: null,
        isFallback: false,
        scannedDates: [],
        portfolioId: requestedPortfolioId,
        snapshotStatus: 'missing',
        historyStatus: 'zero-history',
        loadAvailability: 'zero-history',
        note: null,
      })
    }

    const walkback = await readLatestAvailableSnapshot(
      async (date) => {
        const candidate = await readMorningNoteSnapshot(date)
        return isLastKnownGoodMorningNoteSnapshot(candidate, snapshotKey) ? candidate : null
      },
      requestedTradingDay,
      // Inclusive: 17 candidates / 16 calendar days back covers the worst TW
      // holiday gap (Lunar New Year plus the weekends on both sides).
      { maxBack: 16 }
    )

    let snapshot = null
    let resolvedTradingDay = null
    let historyStatus = 'unknown'
    let scannedDates = Array.isArray(walkback.scannedDates) ? walkback.scannedDates : []
    let resolvedFromLastKnownGood = false
    switch (walkback.status) {
      case 'resolved':
      case 'walkback-resolved':
        snapshot = walkback.snapshot
        resolvedTradingDay = walkback.resolvedDate
        historyStatus = 'has-history'
        if (!snapshot || !resolvedTradingDay) {
          throw new Error('[morning-note] resolved walkback result violated its invariant')
        }
        break
      case 'window-exhausted': {
        // The bounded walk-back only proves that the recent window is empty.
        // Only a full authoritative-key inventory may authorize the UI's
        // zero-history empty state.
        let historyDates = []
        try {
          historyDates = await listMorningNoteSnapshotStoreDates()
          historyStatus = historyDates.length > 0 ? 'has-history' : 'zero-history'
        } catch (cause) {
          historyStatus = 'unknown'
          console.error('[morning-note] full history probe failed:', { cause })
        }

        if (historyStatus === 'zero-history') break

        if (historyStatus === 'has-history') {
          try {
            const lastKnownGood = await readOlderLastKnownGoodMorningNote({
              dates: historyDates,
              requestedTradingDay,
              scannedDates,
              snapshotKey,
            })
            if (lastKnownGood) {
              snapshot = lastKnownGood.snapshot
              resolvedTradingDay = lastKnownGood.date
              scannedDates = [...scannedDates, lastKnownGood.date]
              resolvedFromLastKnownGood = true
              break
            }
          } catch (cause) {
            console.error('[morning-note] last-known-good read failed:', { cause })
          }
        }

        res.setHeader('Cache-Control', 'no-store, max-age=0')
        const note = withMorningNoteLoadAvailability(
          withResolvedMorningNoteDate(
            buildMorningNoteFallbackNote({
              portfolioKey: snapshotKey,
              marketDate: requestedTradingDay,
              date: requestedDisplayDate,
              staleStatus: 'failed',
              reason: 'snapshot_window_exhausted',
              message: '晨報暫時無法載入',
              generatedAt: null,
              source: 'api-morning-note',
            }),
            {
              requestedTradingDay,
              resolvedTradingDay: null,
              isFallback: false,
              scannedDates,
            }
          ),
          'temporarily-unavailable'
        )

        return res.status(200).json({
          ok: false,
          status: 'window-exhausted',
          error: SAFE_TEMPORARY_ERROR,
          errorCode: 'MORNING_NOTE_WINDOW_EXHAUSTED',
          retryable: true,
          marketDate: requestedTradingDay,
          requestedTradingDay,
          resolvedTradingDay: null,
          isFallback: false,
          scannedDates,
          portfolioId: snapshotKey,
          snapshotStatus: 'failed',
          historyStatus,
          loadAvailability: 'temporarily-unavailable',
          note,
        })
      }
      case 'read-error':
      case 'invalid-snapshot': {
        const cause = walkback.cause
        console.error('[morning-note] snapshot walkback failed:', {
          status: walkback.status,
          failedDate: walkback.failedDate,
          scannedDates,
          errorCode: walkback.errorCode,
          cause,
        })
        res.setHeader('Cache-Control', 'no-store, max-age=0')
        const note = withMorningNoteLoadAvailability(
          withResolvedMorningNoteDate(
            buildMorningNoteFallbackNote({
              portfolioKey: snapshotKey,
              marketDate: requestedTradingDay,
              date: requestedDisplayDate,
              staleStatus: 'failed',
              reason: 'snapshot_read_failed',
              message: '晨報暫時無法載入',
              generatedAt: null,
              source: 'api-morning-note',
            }),
            {
              requestedTradingDay,
              resolvedTradingDay: null,
              isFallback: false,
              scannedDates,
            }
          ),
          'temporarily-unavailable'
        )

        return res.status(200).json({
          ok: false,
          status: walkback.status,
          error: SAFE_TEMPORARY_ERROR,
          errorCode: walkback.errorCode,
          retryable: walkback.status === 'read-error',
          marketDate: requestedTradingDay,
          requestedTradingDay,
          resolvedTradingDay: null,
          isFallback: false,
          scannedDates,
          portfolioId: snapshotKey,
          snapshotStatus: 'failed',
          historyStatus: 'unknown',
          loadAvailability: 'temporarily-unavailable',
          note,
        })
      }
      case 'invalid-request':
        console.error('[morning-note] invalid snapshot walkback request:', {
          requestedDate: walkback.requestedDate,
          scannedDates,
        })
        throw new Error('[morning-note] invalid snapshot walkback request')
      default:
        console.error('[morning-note] unexpected snapshot walkback status:', walkback.status)
        assertNeverSnapshotWalkbackStatus(walkback.status, 'morning-note')
    }

    // isFallback must answer "is the snapshot we resolved OLDER than the freshest
    // COMPLETE close the reader should see right now?" — not merely "did we walk back
    // at all". The freshest expected close is the last trading day on/before the
    // requested date (resolveLastTradingDayKey): on a weekend that is the prior Friday,
    // so a normal Sat/Sun view of Friday's close is NOT a stale rollback. But if
    // Friday's snapshot is missing and the walk-back falls through to Thursday, that IS
    // a genuine stale-over-weekend outage and must still flag. The raw walkback flag
    // (resolved !== requested) cries stale on every weekend; keying isFallback off the
    // expected trading day via the canonical isMarketDateFallback captures both cases.
    // Coupling note: resolveLastTradingDayKey's internal 16-day walk-back guard is sized to
    // match the maxBack:16 below (both clear the worst Lunar-New-Year gap). If that window is
    // ever widened, widen the helper's guard too — otherwise it could return a non-trading
    // requestedTradingDay and mask a real stale rollback.
    const expectedTradingDay = resolveLastTradingDayKey(requestedTradingDay)
    const isFallback = isMarketDateFallback(resolvedTradingDay, expectedTradingDay)
    const rawNote = snapshot?.portfolios?.[snapshotKey] || null
    const note = rawNote
      ? withMorningNoteLoadAvailability(
          withResolvedMorningNoteDate(
            coerceMorningNotePortfolio(rawNote, {
              portfolioKey: snapshotKey,
              marketDate: resolvedTradingDay || requestedTradingDay,
            }),
            {
              requestedTradingDay,
              resolvedTradingDay,
              isFallback,
              scannedDates,
            }
          ),
          resolvedFromLastKnownGood ? 'temporarily-unavailable' : 'available'
        )
      : withMorningNoteLoadAvailability(
          withResolvedMorningNoteDate(
            buildMorningNoteFallbackNote({
              portfolioKey: snapshotKey,
              marketDate: requestedTradingDay,
              date: requestedDisplayDate,
              staleStatus: 'missing',
              reason: 'snapshot_missing',
              message: MORNING_NOTE_FALLBACK_COPY,
              generatedAt: null,
              source: 'api-morning-note',
            }),
            {
              requestedTradingDay,
              resolvedTradingDay: null,
              isFallback: false,
              scannedDates,
            }
          ),
          'zero-history'
        )

    if (!rawNote) res.setHeader('Cache-Control', 'no-store, max-age=0')
    return res.status(200).json({
      ok: Boolean(rawNote) && !resolvedFromLastKnownGood,
      status: walkback.status,
      marketDate: requestedTradingDay,
      requestedTradingDay,
      resolvedTradingDay,
      isFallback,
      scannedDates,
      portfolioId: snapshotKey,
      snapshotStatus: resolvedFromLastKnownGood ? 'failed' : resolveSnapshotStatus(snapshot),
      historyStatus: rawNote ? 'has-history' : historyStatus,
      loadAvailability: rawNote
        ? resolvedFromLastKnownGood
          ? 'temporarily-unavailable'
          : 'available'
        : 'zero-history',
      note,
    })
  } catch (error) {
    return res.status(500).json({
      error: error?.message || 'morning note request failed',
      marketDate: requestedTradingDay,
      requestedTradingDay,
      resolvedTradingDay: null,
      isFallback: false,
      note: withResolvedMorningNoteDate(
        buildMorningNoteFallbackNote({
          portfolioKey: snapshotKey,
          marketDate: requestedTradingDay,
          date: requestedDisplayDate,
          staleStatus: 'failed',
          reason: 'api_handler_failed',
          message: MORNING_NOTE_FALLBACK_COPY,
          generatedAt: new Date().toISOString(),
          source: 'api-morning-note',
        }),
        {
          requestedTradingDay,
          resolvedTradingDay: null,
          isFallback: false,
          scannedDates: [],
        }
      ),
    })
  }
}

export default withApiAuth(handler)

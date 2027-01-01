// @ts-check

import { withApiAuth } from '../_lib/auth-middleware.js'
import { writeFinMindHealthMarker } from '../_lib/finmind-health-store.js'
import { withUpstreamTimeout } from '../_lib/upstream-timeout.js'
import {
  FINMIND_MAINTENANCE_LABEL,
  FINMIND_MAINTENANCE_REASON,
  finmindMaintenanceNow,
  isFinMindMaintenanceError,
} from '../_lib/finmind-maintenance.js'
import { sendFinMindRequest } from '../_lib/finmind-transport.js'
import { isHealthyFinMindTier } from '../_lib/finmind-tier.js'

export const FINMIND_USER_INFO_URL = 'https://api.web.finmindtrade.com/v2/user_info'
const DEFAULT_EXPIRY_WARNING_DAYS = 7

function resolveToken(token) {
  return String(token || process.env.FINMIND_TOKEN || '').trim()
}

function parseTaipeiDateStart(value) {
  const text = String(value || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
  const date = new Date(`${text}T00:00:00+08:00`)
  return Number.isNaN(date.getTime()) ? null : date
}

function roundDays(value) {
  return Number(value.toFixed(2))
}

function extractScalarTier(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/**
 * Single parser for FinMind account tier (`level_title || level`). Accepts only
 * non-empty strings or finite numbers; objects, booleans, blanks and missing
 * fields return `null`.
 */
export function resolveAccountTier(userInfo) {
  if (!userInfo || typeof userInfo !== 'object' || Array.isArray(userInfo)) return null
  const tier = extractScalarTier(userInfo.level_title) || extractScalarTier(userInfo.level)
  return tier || null
}

export async function fetchFinMindUserInfo({
  token,
  fetchImpl = fetch,
  clock = finmindMaintenanceNow,
} = {}) {
  const resolvedToken = resolveToken(token)
  if (!resolvedToken) throw new Error('FINMIND_TOKEN is required for FinMind user_info')
  // PD-8: user_info does not go through the governor; it uses the same FinMind transport, which checks the
  // Sunday 00:00–07:00 (Asia/Taipei) window after the timeout signal is built, right before the fetch
  const init = withUpstreamTimeout({
    headers: {
      Authorization: `Bearer ${resolvedToken}`,
    },
  })
  const response = await sendFinMindRequest(fetchImpl, FINMIND_USER_INFO_URL, init, {
    context: 'finmind-health user_info',
    clock,
  })
  if (!response?.ok) {
    const text = typeof response?.text === 'function' ? await response.text() : ''
    throw new Error(
      `FinMind user_info failed (${response?.status || 'unknown'}): ${text.slice(0, 120)}`
    )
  }
  return response.json()
}

export function evaluateFinMindTierHealth(
  userInfo,
  { now = new Date(), warningDays = DEFAULT_EXPIRY_WARNING_DAYS, levelTitle = undefined } = {}
) {
  const checkedAt = new Date(now).toISOString()
  const fetchedAt = checkedAt
  const resolvedLevelTitle = levelTitle ?? resolveAccountTier(userInfo) ?? 'unknown'
  const expiryRaw = String(userInfo?.BackerInfo?.subscription_expired_date || '').trim()
  const expiryDate = parseTaipeiDateStart(expiryRaw)
  const markers = []
  let daysRemaining = null

  if (expiryDate) {
    daysRemaining = (expiryDate.getTime() - new Date(now).getTime()) / 86400000
    if (daysRemaining < warningDays) {
      // D-#137: an already-expired subscription is an active outage, not a forecast.
      // Keep the marker key stable so the store overwrites the prior warning instead of
      // retaining a stale warning beside a new marker. Promote to `critical` once
      // daysRemaining < 0 so the health surface distinguishes
      // "about to lapse" (warning) from "data pipeline is running on a dead tier" (critical).
      const expired = daysRemaining < 0
      markers.push({
        key: 'finmind-tier-expiry-warning',
        severity: expired ? 'critical' : 'warning',
        checkedAt,
        fetchedAt,
        levelTitle: resolvedLevelTitle,
        expiresAt: expiryRaw,
        daysRemaining: roundDays(daysRemaining),
      })
    }
  }

  if (!isHealthyFinMindTier(resolvedLevelTitle)) {
    markers.push({
      key: 'finmind-tier-degraded',
      severity: 'critical',
      checkedAt,
      fetchedAt,
      tier: resolvedLevelTitle,
      levelTitle: resolvedLevelTitle,
      expiresAt: expiryRaw || null,
    })
  } else if (daysRemaining == null || daysRemaining >= warningDays) {
    markers.push({
      key: 'finmind-tier-status',
      status: 'healthy',
      severity: 'info',
      checkedAt,
      fetchedAt,
      tier: resolvedLevelTitle,
      levelTitle: resolvedLevelTitle,
      expiresAt: expiryRaw || null,
      ...(daysRemaining != null ? { daysRemaining: roundDays(daysRemaining) } : {}),
    })
  }

  return markers
}

export async function runFinMindHealthCheck({
  token,
  now = new Date(),
  fetchImpl = fetch,
  writeHealthMarker = writeFinMindHealthMarker,
  logger = console,
  clock = finmindMaintenanceNow,
} = {}) {
  const userInfo = await fetchFinMindUserInfo({ token, fetchImpl, clock })
  const levelTitle = resolveAccountTier(userInfo)
  if (!levelTitle) {
    throw new Error('FinMind user_info failed: missing account tier')
  }
  const markers = evaluateFinMindTierHealth(userInfo, { now, levelTitle })
  for (const marker of markers) {
    await writeHealthMarker(marker, { logger, now })
  }
  return {
    ok: true,
    checkedAt: new Date(now).toISOString(),
    levelTitle,
    markerCount: markers.length,
    markers,
  }
}

/**
 * Shared failure / maintenance-window handler for both HTTP and cron callers.
 * Maintenance window defers without writing a failure marker; real failures write
 * `finmind-health-check-failed` (clearing stale healthy status).
 */
export async function recordFinMindHealthFailure(
  error,
  {
    now = new Date(),
    writeHealthMarker = writeFinMindHealthMarker,
    formatError = (err) =>
      String(err?.message || err || 'FinMind health check failed').slice(0, 160),
    markerOptions = undefined,
    onMarkerError = () => {},
  } = {}
) {
  if (isFinMindMaintenanceError(error)) {
    return { deferred: true, resumeAt: error.resumeAt || null }
  }
  const marker = {
    key: 'finmind-health-check-failed',
    severity: 'critical',
    checkedAt: new Date(now).toISOString(),
    error: formatError(error),
  }
  try {
    await (markerOptions ? writeHealthMarker(marker, markerOptions) : writeHealthMarker(marker))
  } catch (markerError) {
    onMarkerError(markerError)
  }
  return { deferred: false, resumeAt: null }
}

/**
 * PD-8: the response for a check deferred by the Sunday window. HTTP 200 so the curl oneshot does not fail
 * (no OnFailure, no restart); no marker is written — maintenance must not overwrite or raise a health marker,
 * and the next request after 07:00 Asia/Taipei performs the real check.
 * @param {string | null} resumeAt
 */
export function buildFinMindHealthDeferredResult(resumeAt, now = new Date()) {
  return {
    ok: true,
    deferred: true,
    status: 'maintenance',
    reason: FINMIND_MAINTENANCE_REASON,
    label: FINMIND_MAINTENANCE_LABEL,
    checkedAt: new Date(now).toISOString(),
    resumeAt,
  }
}

export function createFinMindHealthHandler({
  runCheck = runFinMindHealthCheck,
  writeHealthMarker = writeFinMindHealthMarker,
  clock = finmindMaintenanceNow,
  logger = console,
} = {}) {
  return async function finmindHealthHandler(req, res) {
    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' })
    }

    try {
      const result = await runCheck({ clock })
      return res.status(200).json(result)
    } catch (error) {
      const outcome = await recordFinMindHealthFailure(error, {
        now: clock(),
        writeHealthMarker,
      })
      if (outcome.deferred) {
        // the transport refused user_info inside the window: deferred, not a critical outage, no marker
        logger.info?.(
          `[finmind-health] ${FINMIND_MAINTENANCE_LABEL}; deferred until ${outcome.resumeAt}`
        )
        return res.status(200).json(buildFinMindHealthDeferredResult(outcome.resumeAt, clock()))
      }
      // outside the window a failure keeps its original meaning: critical marker + HTTP 500
      return res.status(500).json({ ok: false, error: 'FinMind health check failed' })
    }
  }
}

const handler = createFinMindHealthHandler()

export default withApiAuth(handler)

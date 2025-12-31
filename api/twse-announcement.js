// Vercel Serverless Function — TWSE / TPEx announcement proxy
// B-032 (full-sweep 2026-05-25): wraps the public announcement
// endpoints used by `twseRiskAdapter.js` so the browser can reach
// them without hitting upstream CORS. Server-side callers can still
// hit the upstream directly via the adapter's `transport: 'direct'`
// path; this proxy is for the browser transport only.
//
// Query params
//   source — 'twse' | 'tpex'
//   type   — 'warning' | 'disposition' | 'measures'
//
// Returns the raw upstream JSON payload so the adapter's existing
// parsers (`normalizeWarningRow` / `normalizeDispositionRow` /
// `normalizeMeasuresRow`) keep working unchanged — this is a pure
// transport wrap, not a behavior change.
import { withApiAuth } from './_lib/auth-middleware.js'

// Keep STRICTLY BELOW the client-side deadline for these endpoints (twseOfficialUtils
// DEFAULT_OFFICIAL_TIMEOUT_MS = 6000ms, used by twseRiskAdapter): the client starts its timer earlier and adds
// round-trip latency, so an equal/longer server budget means the client aborts first (→ its own fallback) and
// never receives this degraded-200 + reason. The headroom lets the server's degraded response reach the caller.
export const TWSE_ANNOUNCEMENT_TIMEOUT_MS = 4500

const TWSE_ANNOUNCEMENT_ENDPOINTS = Object.freeze({
  warning: 'https://openapi.twse.com.tw/v1/announcement/notice',
  disposition: 'https://openapi.twse.com.tw/v1/announcement/punish',
  measures: 'https://openapi.twse.com.tw/v1/announcement/measures',
})

const TPEX_ANNOUNCEMENT_ENDPOINTS = Object.freeze({
  warning: 'https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information',
  disposition: 'https://www.tpex.org.tw/openapi/v1/tpex_disposal_information',
  measures: 'https://www.tpex.org.tw/openapi/v1/tpex_cmode',
})

const SUPPORTED_SOURCES = Object.freeze(['twse', 'tpex'])
const SUPPORTED_TYPES = Object.freeze(['warning', 'disposition', 'measures'])

function resolveEndpoint(source, type) {
  if (source === 'twse') return TWSE_ANNOUNCEMENT_ENDPOINTS[type] || null
  if (source === 'tpex') return TPEX_ANNOUNCEMENT_ENDPOINTS[type] || null
  return null
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-cache, no-store')

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const source = String(req.query?.source || '')
    .trim()
    .toLowerCase()
  const type = String(req.query?.type || '')
    .trim()
    .toLowerCase()

  if (!SUPPORTED_SOURCES.includes(source)) {
    return res.status(400).json({ error: 'invalid source', supported: SUPPORTED_SOURCES })
  }
  if (!SUPPORTED_TYPES.includes(type)) {
    return res.status(400).json({ error: 'invalid type', supported: SUPPORTED_TYPES })
  }

  const url = resolveEndpoint(source, type)
  if (!url) {
    return res.status(400).json({ error: 'unsupported source/type combination' })
  }

  try {
    // Bound the upstream call — AbortSignal.timeout aborts both the connection and the body read so a stalled
    // upstream can never hang the serverless function; a timeout throws and the adapter falls back.
    const response = await fetch(url, {
      signal: AbortSignal.timeout(TWSE_ANNOUNCEMENT_TIMEOUT_MS),
      headers: {
        'User-Agent': 'Mozilla/5.0 (portfolio-dashboard/1.0)',
        Accept: 'application/json',
      },
    })

    if (!response.ok) {
      // Mirror twseRiskAdapter's expectation: when upstream is down the
      // adapter returns the fallback path. Surface an HTTP error code
      // so `fetchJsonWithTimeout` throws and the adapter can fall back.
      return res
        .status(response.status)
        .json({ error: `upstream ${source}/${type} ${response.status}` })
    }

    const contentType = String(response.headers.get('content-type') || '').toLowerCase()
    const looksLikeJson = contentType.includes('application/json')
    let payload = null
    if (looksLikeJson) {
      try {
        payload = await response.json()
      } catch (err) {
        // A body that stalls after JSON headers is aborted by the request signal. Classify that transport
        // timeout as a fetch failure — NOT 'non-json' content — so outage telemetry doesn't mislabel a
        // timeout as a format error.
        if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
          return res.status(200).json({ data: [], degraded: true, reason: 'upstream-fetch-failed' })
        }
        payload = null
      }
    }
    if (payload == null) {
      // 2026-06-02 VM dogfood audit caught repeated 502s on
      // /api/twse-announcement?source=twse&type=measures because the upstream
      // openapi endpoint silently returned an HTML maintenance page (200 +
      // text/html) and the prior version 502'd the browser. Adapters already
      // tolerate empty payloads, so degrade gracefully with a 200 + flagged
      // empty body — the browser no longer logs a console resource error
      // and the dashboard health check passes.
      return res.status(200).json({
        data: [],
        degraded: true,
        reason: 'upstream-non-json',
      })
    }

    return res.status(200).json(payload)
  } catch (error) {
    // Same rationale: surface a degraded 200 so the browser doesn't log
    // a network error. Adapters fall back to their cached/empty path on
    // `degraded: true`.
    return res.status(200).json({
      data: [],
      degraded: true,
      reason: 'upstream-fetch-failed',
      detail: String(error?.message || error),
    })
  }
}

export default withApiAuth(handler)

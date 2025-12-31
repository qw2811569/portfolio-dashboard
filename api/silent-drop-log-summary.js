import { withApiAuth } from './_lib/auth-middleware.js'
import { buildSilentDropLogSummary } from './_lib/silent-drop-log-summary.js'

function getQueryValue(value) {
  return Array.isArray(value) ? value[0] : value
}

export async function handler(req, res, deps = {}) {
  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'method-not-allowed' })
  }

  res.setHeader('Cache-Control', 'private, max-age=30')

  try {
    const summary = await buildSilentDropLogSummary({
      date: getQueryValue(req.query?.date) || 'today',
      ...(deps.store ? { store: deps.store } : {}),
      ...(deps.muteStore ? { muteStore: deps.muteStore } : {}),
    })
    if (summary.storage?.freshness?.action === 'reject') {
      return res.status(503).json({
        ok: false,
        error: 'summary-stale',
        freshness: summary.storage.freshness,
        storage: summary.storage,
      })
    }
    return res.status(200).json(summary)
  } catch (error) {
    console.warn?.('[silent-drop-log-summary] summary unavailable:', error)
    return res.status(503).json({ ok: false, error: 'summary-unavailable' })
  }
}

export default withApiAuth(handler)

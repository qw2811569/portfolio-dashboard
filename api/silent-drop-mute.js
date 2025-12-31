import { withOperatorApiAuth } from './_lib/auth-middleware.js'
import { addSilentDropMute } from './_lib/silent-drop-mute-store.js'

// SECURITY (B1 #12): this port-3000 endpoint and the bridge route on :9527 both write the same global
// mute store. Whether the dashboard currently links to this endpoint does not change its authority:
// every independently reachable writer must enforce the operator boundary itself.

async function readRequestBody(req) {
  if (req?.body && typeof req.body === 'object') return req.body
  if (typeof req?.body === 'string' && req.body.trim()) return JSON.parse(req.body)
  if (typeof req?.on !== 'function') return {}

  const chunks = []
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  return JSON.parse(raw)
}

export async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'method-not-allowed' })
  }

  try {
    const body = await readRequestBody(req)
    const result = await addSilentDropMute(body, {
      addedBy: 'api:operator',
    })
    return res.status(200).json(result)
  } catch (error) {
    const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : 400
    const payload = {
      ok: false,
      error: error?.reason || error?.message || 'silent-drop-mute-failed',
    }
    if (error?.reason) payload.reason = error.reason
    if (error?.skipped) payload.skipped = true
    return res.status(status).json(payload)
  }
}

export default withOperatorApiAuth(handler)

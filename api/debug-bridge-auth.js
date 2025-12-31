import { withOperatorApiAuth } from './_lib/auth-middleware.js'

function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  // This endpoint is only an authenticated liveness probe. Configuration
  // presence is deliberately omitted: it gives an attacker deployment-state
  // information and is not needed to prove that the supplied operator token
  // reached the bridge boundary.
  return res.status(200).json({ ok: true })
}

export default withOperatorApiAuth(handler)

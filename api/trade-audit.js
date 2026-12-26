import { withApiAuth } from './_lib/auth-middleware.js'
import {
  getAuthClaimFromRequest,
  normalizeAuthClaim,
  resolvePolicyPortfolioId,
} from './_lib/portfolio-policy.js'
import { getPortfolioListsKey, portfolioListsStore } from './_lib/portfolio-lists-store.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'
import {
  appendTradeAuditEntry,
  computeAuditOnlySellSummary,
  readTradeAuditEntries,
  TradeAuditScopeError,
} from './_lib/trade-audit.js'

function getQueryValue(req, key) {
  const value = req?.query?.[key]
  if (Array.isArray(value)) return value[0]
  return value
}

async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    if (req.method === 'GET') {
      const portfolioId = String(getQueryValue(req, 'portfolioId') || '').trim()
      const limit = getQueryValue(req, 'limit')
      // B1 #123: authorise before reading. Previously an authenticated caller could omit portfolioId and
      // receive every persona's audit detail (position snapshots included), or name someone else's
      // portfolio and receive theirs. `OrLocalDev` matches the house pattern (see api/daily-report-pdf.js
      // :182) — it only relaxes the missing-claim case, and only when isLocalRequest, which is hard-false
      // under production runtime detection.
      requirePortfolioOrLocalDev(req, portfolioId, { allowMissing: false })
      const entries = await readTradeAuditEntries({ portfolioId, limit })
      const summary = {
        portfolioId,
        count: entries.length,
        lastUpdatedAt: entries[0]?.ts || '',
      }
      if (resolvePolicyPortfolioId(portfolioId) === 'me') {
        try {
          const hostLists = await portfolioListsStore.read(getPortfolioListsKey('me'))
          if (!hostLists || typeof hostLists !== 'object' || !Array.isArray(hostLists.tradeLog)) {
            summary.auditOnlySellStatus = 'unavailable'
          } else {
            const sellSummary = await computeAuditOnlySellSummary({
              portfolioId,
              tradeLog: hostLists.tradeLog,
            })
            summary.auditOnlySellStatus = 'ready'
            summary.auditOnlySellCount = sellSummary.auditOnlySellCount
            summary.auditOnlySellUnverifiableCount = sellSummary.auditOnlySellUnverifiableCount
          }
        } catch {
          // Report unavailable explicitly instead of fabricating 0.
          summary.auditOnlySellStatus = 'unavailable'
        }
      }

      return res.status(200).json({
        entries,
        summary,
      })
    }

    const body = req.body || {}
    const portfolioId = String(body.portfolioId || body.pid || '').trim()
    // B1 #14: a write here is a compliance record. Authorise the portfolio, then attribute the entry to
    // the verified principal — `body.userId` is ignored, because honouring it let any authenticated
    // caller file an entry under somebody else's name. When no claim is present (local dev only), the
    // attribution falls back to the alias for the *authorised* portfolioId, never to caller-supplied input.
    requirePortfolioOrLocalDev(req, portfolioId, { allowMissing: false })
    const claim = normalizeAuthClaim(getAuthClaimFromRequest(req))

    const { entry, filePath, deduped } = await appendTradeAuditEntry(body, {
      authenticatedUserId: claim?.userId || '',
    })
    return res.status(200).json({
      saved: true,
      deduped,
      portfolioId: entry.portfolioId,
      filePath,
      ts: entry.ts,
    })
  } catch (error) {
    // Distinct statuses: 401 missing claim / 403 not the owner / 404 unknown portfolio all come back as
    // themselves rather than collapsing into the generic 400 below.
    if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    if (error instanceof TradeAuditScopeError) {
      return res.status(400).json({ error: error.message, code: 'missing_portfolio_id' })
    }
    return res.status(400).json({ error: error?.message || 'trade audit request failed' })
  }
}

export default withApiAuth(handler)

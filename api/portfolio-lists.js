// @ts-check
import { withApiAuth } from './_lib/auth-middleware.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'
import {
  PortfolioListsValidationError,
  mergeAndPersistPortfolioLists,
} from './_lib/portfolio-lists-store.js'
import { TradeUndoBlockedError } from './_lib/trade-undo-coordinator.js'
import { isValidPortfolioListsShape } from '../src/lib/portfolioListsMerge.js'

const OWNER_PORTFOLIO_ID = 'me'

async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const portfolioId = String(body.portfolioId || '').trim()

    requirePortfolioOrLocalDev(req, portfolioId, { allowMissing: false })

    if (portfolioId !== OWNER_PORTFOLIO_ID) {
      return res.status(403).json({
        error: 'Only owner portfolio lists are synced on host',
        code: 'portfolio_lists_me_only',
      })
    }

    const lists = body.lists
    if (!isValidPortfolioListsShape(lists)) {
      return res.status(400).json({
        error: 'Invalid lists payload',
        code: 'invalid_lists_payload',
      })
    }

    const first = body.first === true
    const result = await mergeAndPersistPortfolioLists({ portfolioId, lists, first })

    return res.status(200).json({
      ok: true,
      portfolioId,
      lists: result.lists,
      changed: result.changed,
      version: result.version ?? null,
    })
  } catch (error) {
    if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    }
    if (error instanceof PortfolioListsValidationError) {
      return res.status(400).json({ error: error.message, code: error.code })
    }
    if (error instanceof TradeUndoBlockedError) {
      return res.status(503).json({ error: error.message, code: 'undo_recovery_blocked' })
    }
    return res.status(503).json({
      error: 'Portfolio lists storage unavailable',
      code: 'portfolio_lists_unavailable',
    })
  }
}

export default withApiAuth(handler)

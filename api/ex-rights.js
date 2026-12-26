// @ts-check
import { OWNER_PORTFOLIO_ID } from '../src/constants.js'
import { withApiAuth } from './_lib/auth-middleware.js'
import { readExRightsSnapshot } from './_lib/ex-rights-store.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u

function parseCodes(raw) {
  return new Set(
    String(raw || '')
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean)
  )
}

function buildMissingPayload(portfolioId) {
  return {
    status: 'missing',
    portfolioId,
    startDate: null,
    results: [],
    sources: { twse: null, tpex: null },
  }
}

/**
 * @param {{ readSnapshot?: () => Promise<any>, logger?: Pick<Console, 'error'> }} [deps]
 */
export function createExRightsHandler(deps = {}) {
  const readSnapshot = deps.readSnapshot ?? (() => readExRightsSnapshot())
  const logger = deps.logger ?? console

  return async function handler(req, res) {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'Method not allowed' })
    }
    const portfolioId = String(req.query?.portfolioId || '').trim()
    if (!portfolioId) {
      return res.status(400).json({ error: 'portfolioId is required' })
    }
    if (portfolioId !== OWNER_PORTFOLIO_ID) {
      return res.status(200).json({
        status: 'ready',
        portfolioId,
        startDate: null,
        results: [],
        sources: { twse: null, tpex: null },
      })
    }
    try {
      requirePortfolioOrLocalDev(req, OWNER_PORTFOLIO_ID, { allowMissing: false })
    } catch (error) {
      if (error instanceof PortfolioAccessError) {
        return res.status(error.status).json({ error: error.message, code: error.code })
      }
      throw error
    }

    try {
      const snapshot = await readSnapshot()
      if (!snapshot || typeof snapshot !== 'object') {
        return res.status(200).json(buildMissingPayload(portfolioId))
      }
      const rawStart = snapshot.startDateByPortfolio?.[portfolioId]
      const startDate = ISO_DATE_RE.test(String(rawStart || '')) ? String(rawStart) : null
      const codeSet = parseCodes(req.query?.codes)
      const allResults = Array.isArray(snapshot.results) ? snapshot.results : []
      const results =
        startDate && codeSet.size > 0
          ? allResults.filter(
              (row) =>
                row &&
                codeSet.has(String(row.code || '').trim()) &&
                String(row.date || '') > startDate
            )
          : []
      return res.status(200).json({
        status: 'ready',
        portfolioId,
        startDate,
        results,
        sources: {
          twse: snapshot.sources?.twse ?? null,
          tpex: snapshot.sources?.tpex ?? null,
        },
      })
    } catch (error) {
      logger.error?.('[ex-rights] read failed:', error)
      return res.status(503).json({
        error: 'Ex-rights storage unavailable',
        code: 'ex_rights_unavailable',
      })
    }
  }
}

export default withApiAuth(createExRightsHandler())

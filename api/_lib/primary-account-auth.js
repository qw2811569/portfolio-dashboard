// @ts-check

import { hasValidInternalToken, hasValidOperatorToken, withApiAuth } from './auth-middleware.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './require-portfolio.js'

/**
 * The legacy brain, holdings, events, and analysis-history stores are global
 * singletons. They contain the primary account's data; they are not portfolio
 * stores and must not accept a request-selected portfolio id.
 */
export const PRIMARY_ACCOUNT_POLICY_ID = 'me'

/**
 * Authorize access to primary-account singleton data.
 *
 * - the primary account owner and signed admins are checked against the
 *   code-reviewed `me` policy;
 * - the bridge operator credential remains available to trusted on-box
 *   callers such as snapshot-portfolios;
 * - a cron-only credential is authenticated but is not a data-owner or
 *   operator credential, so it is denied with 403;
 * - local development keeps the existing requirePortfolioOrLocalDev fallback.
 *
 * If these stores become genuinely per-portfolio, callers must replace this
 * fixed gate with request-specific policy authorization and storage keys in the
 * same migration. Adding a portfolioId to this wrapper would only invent scope
 * while the underlying stores remain global.
 *
 * @param {Record<string, any>} req
 */
export function requirePrimaryAccountAccess(req) {
  if (hasValidOperatorToken(req)) {
    return { kind: 'operator', policyId: PRIMARY_ACCOUNT_POLICY_ID }
  }

  if (hasValidInternalToken(req)) {
    throw new PortfolioAccessError('Forbidden', {
      status: 403,
      code: 'portfolio_forbidden',
    })
  }

  return requirePortfolioOrLocalDev(req, PRIMARY_ACCOUNT_POLICY_ID)
}

/**
 * @param {(req: any, res: any) => any} handler
 * @param {Record<string, any>} [options]
 */
export function withPrimaryAccountOwnerAuth(handler, options = {}) {
  return withApiAuth(async function primaryAccountGuardedHandler(req, res) {
    try {
      requirePrimaryAccountAccess(req)
    } catch (error) {
      if (error instanceof PortfolioAccessError) {
        return res.status(error.status).json({
          error: error.message,
          code: error.code,
        })
      }
      throw error
    }

    return handler(req, res)
  }, options)
}

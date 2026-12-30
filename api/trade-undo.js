// @ts-check
import { withApiAuth } from './_lib/auth-middleware.js'
import {
  getAuthClaimFromRequest,
  getPortfolioPolicy,
  normalizeAuthClaim,
  resolvePolicyPortfolioId,
} from './_lib/portfolio-policy.js'
import { requirePrimaryAccountAccess } from './_lib/primary-account-auth.js'
import { PortfolioAccessError, requirePortfolioOrLocalDev } from './_lib/require-portfolio.js'
import {
  TradeUndoBlockedError,
  TradeUndoRejectedError,
  TradeUndoValidationError,
  executeHostTradeUndo,
  previewHostTradeUndo,
  queryHostTradeUndoStatus,
} from './_lib/trade-undo-coordinator.js'
import { redactUndoPayloadForAggregateOnly } from '../src/lib/tradeUndoLogic.js'

function getQueryValue(req, key) {
  const value = req?.query?.[key]
  return Array.isArray(value) ? value[0] : value
}

function resolveAggregateOnlyFlag({ portfolioId, viewMode, aggregateOnly }) {
  const policy = getPortfolioPolicy(portfolioId)
  if (policy?.compliance_mode === 'insider') return true
  if (aggregateOnly === true || aggregateOnly === '1' || aggregateOnly === 'true') return true
  if (String(viewMode || '').trim() === 'insider-compressed') return true
  return false
}

async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const body = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {}
  const action = String(
    req.method === 'GET' ? getQueryValue(req, 'action') : body.action || ''
  ).trim()
  const portfolioId = String(
    req.method === 'GET' ? getQueryValue(req, 'portfolioId') : body.portfolioId || ''
  ).trim()
  const aggregateOnly = resolveAggregateOnlyFlag({
    portfolioId,
    viewMode: req.method === 'GET' ? getQueryValue(req, 'viewMode') : body.viewMode,
    aggregateOnly: req.method === 'GET' ? getQueryValue(req, 'aggregateOnly') : body.aggregateOnly,
  })

  try {
    requirePortfolioOrLocalDev(req, portfolioId, { allowMissing: false })

    const policyId = resolvePolicyPortfolioId(portfolioId)
    if (policyId !== 'me') {
      return res.status(403).json({
        ok: false,
        code: 'host_undo_me_only',
        message: '這個組合的持股和日誌只留在本機，無法由主機復原。',
      })
    }

    requirePrimaryAccountAccess(req)

    if (req.method === 'GET') {
      if (action === 'preview') {
        const result = await previewHostTradeUndo({ portfolioId: policyId, aggregateOnly })
        return res.status(200).json(result)
      }
      if (action === 'status') {
        const operationId = String(getQueryValue(req, 'operationId') || '').trim()
        const result = await queryHostTradeUndoStatus({
          portfolioId: policyId,
          operationId,
          aggregateOnly,
        })
        return res.status(200).json(result)
      }
      return res.status(400).json({ ok: false, code: 'unknown_action', message: '未知操作' })
    }

    if (action === 'preview') {
      const result = await previewHostTradeUndo({ portfolioId: policyId, aggregateOnly })
      return res.status(200).json(result)
    }

    if (action === 'status') {
      const result = await queryHostTradeUndoStatus({
        portfolioId: policyId,
        operationId: String(body.operationId || '').trim(),
        aggregateOnly,
      })
      return res.status(200).json(result)
    }

    if (action === 'execute') {
      const claim = normalizeAuthClaim(getAuthClaimFromRequest(req))
      // Deliberately ignore any client-supplied `holdings` or `restoredHoldings` fields.
      const hasExpectedHoldingsVersion = Object.prototype.hasOwnProperty.call(
        body,
        'expectedHoldingsVersion'
      )
      const hasExpectedListsVersion = Object.prototype.hasOwnProperty.call(
        body,
        'expectedListsVersion'
      )
      const result = await executeHostTradeUndo({
        portfolioId: policyId,
        batchLoggedAt: body.batchLoggedAt,
        operationId: body.operationId,
        expectedHoldingsVersion: body.expectedHoldingsVersion,
        expectedListsVersion: body.expectedListsVersion,
        hasExpectedHoldingsVersion,
        hasExpectedListsVersion,
        disclaimerAckedAt: body.disclaimerAckedAt,
        authenticatedUserId: claim?.userId || '',
        aggregateOnly,
      })
      return res.status(200).json(result)
    }

    return res.status(400).json({ ok: false, code: 'unknown_action', message: '未知操作' })
  } catch (error) {
    if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({
        ok: false,
        error: error.message,
        code: error.code,
      })
    }
    if (
      error instanceof TradeUndoValidationError ||
      error instanceof TradeUndoRejectedError ||
      error instanceof TradeUndoBlockedError
    ) {
      const payload = {
        ok: false,
        code: error.code,
        message: error.message,
      }
      return res
        .status(error.status)
        .json(aggregateOnly ? redactUndoPayloadForAggregateOnly(payload) : payload)
    }
    console.error('[api/trade-undo] request failed:', error)
    const payload = {
      ok: false,
      code: 'undo_internal_error',
      message: '主機處理復原時發生錯誤，還不確定有沒有復原，請用查詢結果確認。',
    }
    return res
      .status(500)
      .json(aggregateOnly ? redactUndoPayloadForAggregateOnly(payload) : payload)
  }
}

export default withApiAuth(handler)

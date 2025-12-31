import { isLocalRequest, withApiAuth } from './_lib/auth-middleware.js'
import {
  getAuthClaimFromRequest,
  getPortfolioPolicy,
  isProductionServerRuntime,
  normalizeAuthClaim,
} from './_lib/portfolio-policy.js'
import { PortfolioAccessError, requirePortfolio } from './_lib/require-portfolio.js'
import { resolveSignedBlobOrigin } from './_lib/signed-url.js'
import {
  buildTrackedStocksSnapshot,
  dedupeTrackedStocks,
  extractTrackedStocksFromPayload,
} from './_lib/tracked-stocks.js'
import { readTrackedStocks, writeTrackedStocksIfVersion } from './_lib/tracked-stocks-store.js'

const TRACKED_STOCKS_WRITE_RETRY_LIMIT = 3
const TRACKED_STOCKS_WRITE_RETRY_BASE_MS = 25

/*
 * DF-C observability (decision 2026-07-18-tracked-stocks-idor-multipersona):
 * the production `portfolio_not_found` fallback fabricates an owner for unknown
 * dynamic pids (a load-bearing IDOR — 示範乙 tracked-stocks currently depends on
 * it because there is no chairwoman auth path). We do NOT change behaviour here;
 * we only COUNT how often production traffic relies on the hole, so the multi-
 * persona identity rework (backlog) has real frequency data for its trigger.
 * Payload is deliberately PII-free: count + reason + runtime only — never the raw
 * pid, stocks, cookie, or session.
 *
 * Scope: per-process, since-restart, best-effort. The counter is module-level in
 * memory, so it resets on reload and — if this ever runs as a PM2 cluster — each
 * worker counts and warns independently (today it is a single fork process, see
 * deploy/pm2-ecosystem.config.cjs). It is NOT a durable/global aggregate; treat
 * the warn as a rate-limited signal, not an exact total.
 */
let unknownPortfolioFallbackCount = 0
let lastUnknownPortfolioFallbackWarnAt = 0
const UNKNOWN_PORTFOLIO_FALLBACK_WARN_INTERVAL_MS = 5 * 60 * 1000

function recordUnknownPortfolioFallback(reason, logger = console) {
  unknownPortfolioFallbackCount += 1
  const nowMs = Date.now()
  if (nowMs - lastUnknownPortfolioFallbackWarnAt < UNKNOWN_PORTFOLIO_FALLBACK_WARN_INTERVAL_MS) {
    return unknownPortfolioFallbackCount
  }
  lastUnknownPortfolioFallbackWarnAt = nowMs
  // Fail-open: this is observe-only, so a broken/monkey-patched logger must never
  // turn the load-bearing fallback into a 500. Isolate the warn.
  try {
    logger.warn?.(
      '[tracked-stocks] production unknown-portfolio fallback used (load-bearing IDOR; see decision 2026-07-18-tracked-stocks-idor-multipersona)',
      { count: unknownPortfolioFallbackCount, reason, runtime: 'production' }
    )
  } catch {
    // swallow — observability must not affect request outcome
  }
  return unknownPortfolioFallbackCount
}

// Test-only, read-only seam. There is deliberately NO exported reset: a reset
// that zeroes live observability could be misused from a production import.
// Tests get fresh module state via vi.resetModules() in beforeEach instead.
export function __getUnknownPortfolioFallbackCountForTest() {
  return unknownPortfolioFallbackCount
}

function resolvePortfolioId(req) {
  return String(req?.body?.portfolioId || req?.body?.pid || req?.query?.portfolioId || '').trim()
}

/*
 * DF-A compatibility, the one non-local fallback left (#1477, decision
 * 2026-07-18-tracked-stocks-idor-multipersona §2026-11-24): the 示範乙 browser still syncs under its
 * own unregistered id, which the server cannot tell from a self-made portfolio. It always arrives
 * with a signed claim — withApiAuth admits a claim-less production caller only on a machine bearer —
 * so requiring one keeps that sync and closes every claim-less write. STILL OPEN: with a claim, ANY
 * unregistered pid is accepted, not only `p-*`. Goes away when the one approved legacy id is bound
 * to a login (#900, #1477).
 */
function allowsLegacyUnknownPortfolio(req, error) {
  if (process.env.VERCEL || process.env.VERCEL_ENV === 'production') return false
  if (error.code !== 'portfolio_not_found') return false
  return Boolean(normalizeAuthClaim(getAuthClaimFromRequest(req)))
}

function buildLocalDevPortfolio(portfolioId) {
  const normalizedPortfolioId = String(portfolioId || '').trim()
  if (!normalizedPortfolioId) return null

  const knownPortfolio = getPortfolioPolicy(normalizedPortfolioId)
  if (knownPortfolio) return knownPortfolio

  return {
    id: normalizedPortfolioId,
    name: normalizedPortfolioId,
    owner: normalizedPortfolioId,
    compliance_mode: 'retail',
  }
}

function isTrackedStocksWriteConflict(error) {
  return error?.code === 'VERSION_CONFLICT'
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const portfolioId = resolvePortfolioId(req)
  let portfolio = null

  try {
    portfolio = requirePortfolio(req, portfolioId)
  } catch (error) {
    if (
      error instanceof PortfolioAccessError &&
      ['missing_auth_claim', 'portfolio_not_found'].includes(error.code) &&
      (isLocalRequest(req) || allowsLegacyUnknownPortfolio(req, error))
    ) {
      portfolio = buildLocalDevPortfolio(portfolioId)
      if (!portfolio) {
        return res
          .status(404)
          .json({ error: `Unknown portfolio: ${portfolioId}`, code: 'portfolio_not_found' })
      }
      // Observe-only (DF-C): the pid is not a known policy, so this portfolio was
      // fabricated. On the production VM that is the load-bearing IDOR path.
      // Count it (PII-free) without changing any behaviour.
      if (isProductionServerRuntime() && !getPortfolioPolicy(portfolioId)) {
        recordUnknownPortfolioFallback(error.code, console)
      }
    } else if (error instanceof PortfolioAccessError) {
      return res.status(error.status).json({ error: error.message, code: error.code })
    } else {
      throw error
    }
  }

  const incomingStocks = dedupeTrackedStocks(req.body?.stocks)
  if (incomingStocks.length === 0) {
    return res.status(400).json({ error: 'stocks is required' })
  }

  try {
    const origin = resolveSignedBlobOrigin(req)

    for (let attempt = 1; attempt <= TRACKED_STOCKS_WRITE_RETRY_LIMIT; attempt += 1) {
      const current = await readTrackedStocks(portfolio.id, {
        origin,
        logger: console,
      })
      const mergedStocks = dedupeTrackedStocks([
        ...extractTrackedStocksFromPayload(current?.payload),
        ...incomingStocks,
      ])
      const snapshot = buildTrackedStocksSnapshot({
        portfolioId: portfolio.id,
        stocks: mergedStocks,
        now: new Date(),
        source: 'live-sync',
      })

      try {
        await writeTrackedStocksIfVersion(portfolio.id, snapshot, current?.versionToken || null, {
          origin,
          logger: console,
        })

        return res.status(200).json({
          updated: true,
          totalTracked: snapshot.count,
          lastSyncedAt: snapshot.lastSyncedAt,
          portfolioId: portfolio.id,
        })
      } catch (error) {
        if (!isTrackedStocksWriteConflict(error) || attempt >= TRACKED_STOCKS_WRITE_RETRY_LIMIT) {
          throw error
        }

        console.warn(
          `[api/tracked-stocks] blob write conflict for ${portfolio.id}; retry ${attempt}/${TRACKED_STOCKS_WRITE_RETRY_LIMIT}`
        )
        await sleep(TRACKED_STOCKS_WRITE_RETRY_BASE_MS * attempt)
      }
    }

    throw new Error('tracked stocks sync exhausted write retries')
  } catch (error) {
    console.error('[api/tracked-stocks] sync failed:', error)
    return res.status(500).json({ error: error?.message || 'tracked stocks sync failed' })
  }
}

export default withApiAuth(handler)

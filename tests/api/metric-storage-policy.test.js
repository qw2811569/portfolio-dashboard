// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { readHead, readObservation } = vi.hoisted(() => ({
  readHead: vi.fn(),
  readObservation: vi.fn(),
}))

vi.mock('../../api/_lib/holdings-price-index-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readHead,
  readObservation,
}))

const CLAIM_SECRET = 'metric-storage-policy-secret'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {
      return this
    },
  }
}

function createRequest(portfolioId, headers = {}) {
  return { method: 'GET', query: { portfolioId }, headers }
}

async function signedCookie(userId) {
  const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
  return `pf_auth_claim=${encodeURIComponent(
    signAuthClaim({ userId, role: 'user' }, { secret: CLAIM_SECRET })
  )}`
}

describe('metric endpoints: storage key vs policy id', () => {
  let savedSecret

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    savedSecret = process.env.PORTFOLIO_AUTH_SECRET
    process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
    readHead.mockResolvedValue(null)
    readObservation.mockResolvedValue(null)
  })

  afterEach(() => {
    if (savedSecret === undefined) delete process.env.PORTFOLIO_AUTH_SECRET
    else process.env.PORTFOLIO_AUTH_SECRET = savedSecret
  })

  describe('the mapping itself', () => {
    it('only ever points at policies that exist', async () => {
      const { listMetricStorageMappings, getPortfolioPolicy } =
        await import('../../api/_lib/portfolio-policy.js')
      const mappings = listMetricStorageMappings()

      // Guard against the table silently emptying — an empty map would make every assertion below vacuous.
      expect(mappings.length).toBeGreaterThan(0)

      for (const { storageKey, policyId } of mappings) {
        expect(
          getPortfolioPolicy(policyId),
          `storage key ${storageKey} maps to policy ${policyId}, which does not exist`
        ).not.toBeNull()
      }
    })

    it('fails closed when a mapping names a policy that does not exist', async () => {
      const { getPortfolioPolicy } = await import('../../api/_lib/portfolio-policy.js')
      const { requirePortfolio, PortfolioAccessError } =
        await import('../../api/_lib/require-portfolio.js')

      // This is the failure mode the mapping could introduce: a typo'd or stale policy id. It must deny,
      // never grant. requirePortfolio resolves the id through the policy table, so an unknown value is a
      // 404 rather than a pass.
      expect(getPortfolioPolicy('policy-that-does-not-exist')).toBeNull()
      expect(() => requirePortfolio({ headers: {} }, 'policy-that-does-not-exist')).toThrowError(
        PortfolioAccessError
      )
    })

    it('does not map the dynamic client-minted ids', async () => {
      const { resolveMetricStoragePolicyId } = await import('../../api/_lib/portfolio-policy.js')
      expect(resolveMetricStoragePolicyId('p-abc123')).toBeNull()
      expect(resolveMetricStoragePolicyId('')).toBeNull()
      expect(resolveMetricStoragePolicyId(null)).toBeNull()
    })

    // A plain object literal answers `toString` / `constructor` from Object.prototype, so an id sharing
    // one of those names would map to a Function — truthy, and therefore treated as mapped.
    it('rejects prototype-named ids at the policy lookup too, not only the storage map', async () => {
      const { getPortfolioPolicy } = await import('../../api/_lib/portfolio-policy.js')
      for (const name of ['toString', 'valueOf', 'constructor', '__proto__']) {
        expect(getPortfolioPolicy(name), `${name} resolved to a policy`).toBeNull()
      }
    })

    it('does not map ids that share a name with a prototype member', async () => {
      const { resolveMetricStoragePolicyId } = await import('../../api/_lib/portfolio-policy.js')
      for (const name of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
        expect(resolveMetricStoragePolicyId(name), `${name} was treated as mapped`).toBeNull()
      }
    })
  })

  describe('api/holdings-price-index', () => {
    it('answers an unmapped id without reading storage', async () => {
      const { default: handler } = await import('../../api/holdings-price-index.js')
      const res = createMockResponse()

      await handler(createRequest('p-mf3k9x2'), res)

      expect(res.statusCode).toBe(200)
      expect(res.payload).toMatchObject({
        status: 'unavailable',
        reason: 'portfolio_not_scoped',
      })
      expect(readHead).not.toHaveBeenCalled()
      expect(readObservation).not.toHaveBeenCalled()
    })

    it('refuses a cross-owner read before storage and emits only code and error', async () => {
      const { default: handler } = await import('../../api/holdings-price-index.js')
      const res = createMockResponse()

      await handler(createRequest('me', { cookie: await signedCookie('somebody-else') }), res)

      expect(res.statusCode).toBe(403)
      expect(Object.keys(res.payload).sort()).toEqual(['code', 'error'])
      expect(readHead).not.toHaveBeenCalled()
      expect(readObservation).not.toHaveBeenCalled()
    })

    it('reads canonical storage key 9990, never the policy id demoinsider', async () => {
      const { default: handler } = await import('../../api/holdings-price-index.js')
      const res = createMockResponse()

      await handler(
        createRequest('9990', { cookie: await signedCookie('demoinsider-chairwoman') }),
        res
      )

      expect(res.statusCode).toBe(200)
      expect(readHead).toHaveBeenCalledWith('canonical', '9990')
      expect(readHead).not.toHaveBeenCalledWith('canonical', 'demoinsider')
    })

    it('authorizes 9990 against its policy owner', async () => {
      const { default: handler } = await import('../../api/holdings-price-index.js')
      const wrongOwner = createMockResponse()
      await handler(createRequest('9990', { cookie: await signedCookie('xiaokui') }), wrongOwner)
      expect(wrongOwner.statusCode).toBe(403)
      expect(Object.keys(wrongOwner.payload).sort()).toEqual(['code', 'error'])
      expect(readHead).not.toHaveBeenCalled()

      const rightOwner = createMockResponse()
      await handler(
        createRequest('9990', { cookie: await signedCookie('demoinsider-chairwoman') }),
        rightOwner
      )
      expect(rightOwner.statusCode).toBe(200)
      expect(readHead).toHaveBeenCalledWith('canonical', '9990')
    })
  })
})

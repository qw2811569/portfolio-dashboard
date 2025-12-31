import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { del, get, head, list, put } = vi.hoisted(() => ({
  del: vi.fn(),
  get: vi.fn(),
  head: vi.fn(),
  list: vi.fn(),
  put: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobDel: del,
  blobGet: get,
  blobHead: head,
  blobList: list,
  blobPut: put,
}))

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
    end() {},
  }
}

function encodeClaimCookie(claim, cookieName = 'pf_auth_claim') {
  return `${cookieName}=${encodeURIComponent(JSON.stringify(claim))}`
}

function enableInternalAuth() {
  const token = 'tracked-stocks-test-token'
  process.env.BRIDGE_INTERNAL_TOKEN = token
  return { authorization: `Bearer ${token}` }
}

const CLAIM_SECRET = 'tracked-stocks-claim-secret'

async function signedClaimCookie(
  userId,
  { role = 'user', cookieName = 'pf_auth_claim', ...signOptions } = {}
) {
  process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
  const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
  const token = signAuthClaim({ userId, role }, { secret: CLAIM_SECRET, ...signOptions })
  return `${cookieName}=${encodeURIComponent(token)}`
}

describe('api/tracked-stocks', () => {
  const originalFetch = global.fetch
  const originalEnv = { ...process.env }
  const blobStore = new Map()
  const blobEtags = new Map()
  let etagCounter = 0
  let tmpDir = ''

  function setBlob(key, payload) {
    etagCounter += 1
    blobStore.set(key, payload)
    blobEtags.set(key, `etag-${etagCounter}`)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    process.env = { ...originalEnv }
    process.env.BLOB_READ_WRITE_TOKEN = 'blob-token'

    head.mockImplementation(async (pathname) => {
      if (!blobStore.has(pathname)) {
        const error = new Error(`blob not found: ${pathname}`)
        error.name = 'BlobNotFoundError'
        throw error
      }

      return {
        pathname,
        etag: blobEtags.get(pathname) || null,
      }
    })

    list.mockImplementation(async ({ prefix }) => {
      return {
        blobs: Array.from(blobStore.keys())
          .filter((key) => key.startsWith(prefix))
          .sort()
          .map((key) => ({
            pathname: key,
            uploadedAt: '2026-04-19T06:00:00.000Z',
          })),
      }
    })

    put.mockImplementation(async (key, body, options = {}) => {
      const currentEtag = blobEtags.get(key) || null

      if (options.ifMatch != null) {
        if (currentEtag !== options.ifMatch) {
          const error = new Error(`etag mismatch for ${key}`)
          error.name = 'BlobPreconditionFailedError'
          throw error
        }
      } else if (currentEtag && options.allowOverwrite !== true) {
        const error = new Error(`blob already exists: ${key}`)
        error.name = 'BlobAlreadyExistsError'
        throw error
      }

      setBlob(key, JSON.parse(body))
    })

    global.fetch = vi.fn(async (input) => {
      const url = new URL(String(input))
      const pathname = url.searchParams.get('path')
      const payload = blobStore.get(pathname)

      if (!payload) {
        return {
          ok: false,
          status: 404,
          json: async () => ({}),
          text: async () => 'not found',
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      }
    })
  })

  afterEach(() => {
    // Never let a failing case leak fake timers / spies into the next one.
    vi.useRealTimers()
    vi.restoreAllMocks()
    // the GCS transport mock of the primary=gcs witnesses must not survive a RED assertion
    // there (Codex R18 on #1125: a trailing doUnmock inside the test never ran on failure)
    vi.doUnmock('../../api/_lib/gcs-storage.js')
    blobStore.clear()
    blobEtags.clear()
    etagCounter = 0
    global.fetch = originalFetch
    process.env = { ...originalEnv }
    if (tmpDir) {
      const dir = tmpDir
      tmpDir = ''
      return rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps pid-scoped tracked stocks isolated between portfolios', async () => {
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })
    setBlob('tracked-stocks/demoinsider/latest.json', {
      portfolioId: 'demoinsider',
      stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })

    const { default: handler } = await import('../../api/tracked-stocks.js')

    const meRes = createMockResponse()
    await handler(
      {
        method: 'POST',
        headers: {
          cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
          host: 'localhost:3002',
        },
        body: {
          portfolioId: 'me',
          stocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2317', name: '鴻海', type: '股票' },
          ],
        },
      },
      meRes
    )

    const jinRes = createMockResponse()
    await handler(
      {
        method: 'POST',
        headers: {
          cookie: encodeClaimCookie({ userId: 'demoinsider-chairwoman', role: 'user' }),
          host: 'localhost:3002',
        },
        body: {
          portfolioId: 'demoinsider',
          stocks: [{ code: '2603', name: '長榮', type: '股票' }],
        },
      },
      jinRes
    )

    expect(meRes.statusCode).toBe(200)
    expect(jinRes.statusCode).toBe(200)
    expect(blobStore.get('tracked-stocks/me/latest.json')).toMatchObject({
      portfolioId: 'me',
      stocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2317', name: '鴻海', type: '股票' },
      ],
    })
    expect(blobStore.get('tracked-stocks/demoinsider/latest.json')).toMatchObject({
      portfolioId: 'demoinsider',
      stocks: [
        { code: '2454', name: '聯發科', type: '股票' },
        { code: '2603', name: '長榮', type: '股票' },
      ],
    })
  })

  it('merges incoming stocks without duplicating existing codes', async () => {
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })

    const { default: handler } = await import('../../api/tracked-stocks.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'POST',
        headers: {
          cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
          host: 'localhost:3002',
        },
        body: {
          portfolioId: 'me',
          stocks: [
            { code: '2330', name: '台積電', type: '股票' },
            { code: '2454', name: '聯發科', type: '股票' },
          ],
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      updated: true,
      totalTracked: 2,
      portfolioId: 'me',
    })
    expect(blobStore.get('tracked-stocks/me/latest.json').stocks).toEqual([
      { code: '2330', name: '台積電', type: '股票' },
      { code: '2454', name: '聯發科', type: '股票' },
    ])
  })

  it('retries optimistic writes so concurrent sync requests do not drop stocks', async () => {
    const trackedKey = 'tracked-stocks/me/latest.json'
    setBlob(trackedKey, {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })

    const initialEtag = blobEtags.get(trackedKey)
    let initialPutCount = 0
    let releaseInitialWrites = null
    const initialWritesReady = new Promise((resolve) => {
      releaseInitialWrites = resolve
    })

    put.mockImplementation(async (key, body, options = {}) => {
      if (key === trackedKey && options.ifMatch === initialEtag) {
        initialPutCount += 1
        if (initialPutCount === 1) {
          await initialWritesReady
        } else {
          releaseInitialWrites()
        }
      }

      const currentEtag = blobEtags.get(key) || null
      if (options.ifMatch != null) {
        if (currentEtag !== options.ifMatch) {
          const error = new Error(`etag mismatch for ${key}`)
          error.name = 'BlobPreconditionFailedError'
          throw error
        }
      } else if (currentEtag && options.allowOverwrite !== true) {
        const error = new Error(`blob already exists: ${key}`)
        error.name = 'BlobAlreadyExistsError'
        throw error
      }

      setBlob(key, JSON.parse(body))
    })

    const { default: handler } = await import('../../api/tracked-stocks.js')
    const firstRes = createMockResponse()
    const secondRes = createMockResponse()

    await Promise.all([
      handler(
        {
          method: 'POST',
          headers: {
            cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
            host: 'localhost:3002',
          },
          body: {
            portfolioId: 'me',
            stocks: [{ code: '2317', name: '鴻海', type: '股票' }],
          },
        },
        firstRes
      ),
      handler(
        {
          method: 'POST',
          headers: {
            cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'user' }),
            host: 'localhost:3002',
          },
          body: {
            portfolioId: 'me',
            stocks: [{ code: '2454', name: '聯發科', type: '股票' }],
          },
        },
        secondRes
      ),
    ])

    expect(firstRes.statusCode).toBe(200)
    expect(secondRes.statusCode).toBe(200)
    expect(blobStore.get(trackedKey).stocks).toHaveLength(3)
    expect(blobStore.get(trackedKey).stocks).toEqual(
      expect.arrayContaining([
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2317', name: '鴻海', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ])
    )
    expect(put).toHaveBeenCalledTimes(3)
  })

  it('allows unknown pid in local dev by synthesizing a retail portfolio', async () => {
    const { default: handler } = await import('../../api/tracked-stocks.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'POST',
        headers: {
          host: 'localhost:3002',
        },
        body: {
          pid: 'ajoe734',
          stocks: [{ code: '2330', name: '台積電', type: 'listed' }],
        },
      },
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      updated: true,
      totalTracked: 1,
      portfolioId: 'ajoe734',
    })
    expect(blobStore.get('tracked-stocks/ajoe734/latest.json')).toMatchObject({
      portfolioId: 'ajoe734',
      stocks: [{ code: '2330', name: '台積電', type: 'listed' }],
    })
  })

  async function postTracked(mod, pid, extraHeaders = {}, { ids = { pid }, query } = {}) {
    const res = createMockResponse()
    await mod.default(
      {
        method: 'POST',
        headers: { host: 'localhost:3002', ...extraHeaders },
        query,
        body: { ...ids, stocks: [{ code: '2330', name: '台積電', type: 'listed' }] },
      },
      res
    )
    return res
  }

  it('production unknown-portfolio fallback: observe-only, exact PII-free payload, raw key still written', async () => {
    process.env.NODE_ENV = 'production' // VM shape: NODE_ENV=production, VERCEL unset
    const claimCookie = await signedClaimCookie('USER_SENTINEL')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mod = await import('../../api/tracked-stocks.js')

    const res = await postTracked(mod, 'p-evilSENTINEL', {
      cookie: `${claimCookie}; sid=SESSION_SENTINEL`,
    })

    // Behaviour unchanged: 200 AND the raw key is still written (observe-only).
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({ updated: true, portfolioId: 'p-evilSENTINEL' })
    expect(blobStore.get('tracked-stocks/p-evilSENTINEL/latest.json')).toMatchObject({
      portfolioId: 'p-evilSENTINEL',
    })
    // Counted once.
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(1)
    // Exact payload — ONLY {count, reason, runtime}; reason is the internal error code.
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('unknown-portfolio fallback'), {
      count: 1,
      reason: 'portfolio_not_found',
      runtime: 'production',
    })
    // No PII anywhere in the warn: pid, stock code + name, cookie, session.
    const warnDump = JSON.stringify(warnSpy.mock.calls)
    for (const sentinel of [
      'p-evilSENTINEL',
      '2330',
      '台積電',
      'USER_SENTINEL',
      claimCookie,
      'SESSION_SENTINEL',
    ]) {
      expect(warnDump).not.toContain(sentinel)
    }
    warnSpy.mockRestore()
  })

  it('is fail-open: a throwing logger never turns the fallback into a 500', async () => {
    process.env.NODE_ENV = 'production'
    const authHeaders = { cookie: await signedClaimCookie('xiaokui') }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {
      throw new Error('logger transport boom')
    })
    const mod = await import('../../api/tracked-stocks.js')

    const res = await postTracked(mod, 'p-boom', authHeaders)

    // Observation failed, but the request outcome is unaffected: still 200 + write.
    expect(res.statusCode).toBe(200)
    expect(blobStore.get('tracked-stocks/p-boom/latest.json')).toMatchObject({
      portfolioId: 'p-boom',
    })
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(1)
    warnSpy.mockRestore()
  })

  it('rate-limits the warn to once per window while always incrementing the count', async () => {
    process.env.NODE_ENV = 'production'
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-17T00:00:00.000Z'))
    const authHeaders = { cookie: await signedClaimCookie('xiaokui', { ttlSeconds: 60 * 60 }) }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mod = await import('../../api/tracked-stocks.js')

    await postTracked(mod, 'p-a', authHeaders)
    await postTracked(mod, 'p-b', authHeaders) // same 5-min window
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(2)
    expect(warnSpy).toHaveBeenCalledTimes(1) // warn suppressed within the window

    // Just before the boundary: still suppressed (locks the strict `<` window).
    vi.advanceTimersByTime(5 * 60 * 1000 - 1)
    await postTracked(mod, 'p-b2', authHeaders)
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(3)
    expect(warnSpy).toHaveBeenCalledTimes(1)

    // Exactly at the boundary (300000ms since last warn): fires again. A `<`→`<=`
    // regression would suppress here and fail this assertion.
    vi.advanceTimersByTime(1)
    await postTracked(mod, 'p-c', authHeaders)
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(4)
    expect(warnSpy).toHaveBeenCalledTimes(2)
    expect(warnSpy).toHaveBeenLastCalledWith(expect.any(String), {
      count: 4,
      reason: 'portfolio_not_found',
      runtime: 'production',
    })
    vi.useRealTimers()
    warnSpy.mockRestore()
  })

  it('counts only via the real production auth path (signed principal, VITEST bypass removed)', async () => {
    process.env.NODE_ENV = 'production'
    process.env.PORTFOLIO_AUTH_SECRET = 'test-secret-for-df-c'
    const previousVitest = process.env.VITEST
    delete process.env.VITEST // force withApiAuth to use the real signed claim, not the test bypass
    try {
      const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
      const token = signAuthClaim(
        { userId: 'xiaokui', role: 'user' },
        { secret: 'test-secret-for-df-c' }
      )
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const mod = await import('../../api/tracked-stocks.js')

      const res = await postTracked(mod, 'p-authed', {
        cookie: `pf_auth_claim=${encodeURIComponent(token)}`,
      })

      // withApiAuth admitted the real principal; unknown pid still hit the fallback + count.
      expect(res.statusCode).toBe(200)
      expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(1)
      warnSpy.mockRestore()
    } finally {
      if (previousVitest == null) delete process.env.VITEST
      else process.env.VITEST = previousVitest
    }
  })

  it('does NOT count known policies (me, demoinsider) or non-production fallbacks', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mod = await import('../../api/tracked-stocks.js')

    // (a) non-production unknown pid: fallback runs but is NOT the production hole.
    await postTracked(mod, 'p-dev')
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(0)

    // (b) production KNOWN policies resolve to real policies, not the hole.
    process.env.NODE_ENV = 'production'
    const meRes = await postTracked(mod, 'me', { cookie: await signedClaimCookie('xiaokui') })
    const jinRes = await postTracked(mod, 'demoinsider', {
      cookie: await signedClaimCookie('demoinsider-chairwoman'),
    })
    expect([meRes.statusCode, jinRes.statusCode]).toEqual([200, 200])
    expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(0)
    warnSpy.mockRestore()
  })

  it('does NOT count or write on a rejected (403) production request (forged owner claim)', async () => {
    process.env.NODE_ENV = 'production'
    process.env.PORTFOLIO_AUTH_SECRET = 'test-secret-for-df-c'
    const previousVitest = process.env.VITEST
    delete process.env.VITEST // exercise the real production auth path
    try {
      const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
      // A valid signed principal, but for a DIFFERENT owner than the target policy.
      const token = signAuthClaim(
        { userId: 'attacker', role: 'user' },
        { secret: 'test-secret-for-df-c' }
      )
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const mod = await import('../../api/tracked-stocks.js')

      const res = await postTracked(mod, 'me', {
        cookie: `pf_auth_claim=${encodeURIComponent(token)}`,
      })

      // requirePortfolio → portfolio_forbidden (403); NOT in the fallback allowlist,
      // so it is a hard reject — no fallback, no count, no write.
      expect(res.statusCode).toBe(403)
      expect(mod.__getUnknownPortfolioFallbackCountForTest()).toBe(0)
      expect(blobStore.get('tracked-stocks/me/latest.json')).toBeUndefined()
      warnSpy.mockRestore()
    } finally {
      if (previousVitest == null) delete process.env.VITEST
      else process.env.VITEST = previousVitest
    }
  })

  describe('#1477 missing-claim boundary (store spied)', () => {
    const readTrackedStocks = vi.fn()
    const writeTrackedStocksIfVersion = vi.fn()

    beforeEach(() => {
      for (const key of [
        'NODE_ENV',
        'APP_ENV',
        'VERCEL',
        'VERCEL_ENV',
        'CRON_SECRET',
        'BRIDGE_INTERNAL_TOKEN',
        'BRIDGE_AUTH_TOKEN',
      ]) {
        delete process.env[key]
      }
      readTrackedStocks.mockReset().mockResolvedValue({ payload: null, versionToken: null })
      writeTrackedStocksIfVersion.mockReset().mockResolvedValue({ versionToken: 'v1' })
      vi.doMock('../../api/_lib/tracked-stocks-store.js', async (importOriginal) => ({
        ...(await importOriginal()),
        readTrackedStocks,
        writeTrackedStocksIfVersion,
      }))
      vi.spyOn(console, 'warn').mockImplementation(() => {})
    })

    afterEach(() => {
      vi.doUnmock('../../api/_lib/tracked-stocks-store.js')
    })

    function expectNoStoreIo() {
      expect(readTrackedStocks).not.toHaveBeenCalled()
      expect(writeTrackedStocksIfVersion).not.toHaveBeenCalled()
      for (const io of [head, get, list, put, del, global.fetch]) expect(io).not.toHaveBeenCalled()
    }

    async function post(pid, headers, shape) {
      return postTracked(await import('../../api/tracked-stocks.js'), pid, headers, shape)
    }

    const PRODUCTION_SHAPES = [
      ['NODE_ENV', { NODE_ENV: 'production' }],
      ['APP_ENV', { APP_ENV: 'production' }],
      ['NODE_ENV+APP_ENV', { NODE_ENV: 'production', APP_ENV: 'production' }],
      [
        'NODE_ENV with a stray APP_ENV=development',
        { NODE_ENV: 'production', APP_ENV: 'development' },
      ],
    ]
    const PIDS = [
      ['me', 401, 'missing_auth_claim'],
      ['demoinsider', 401, 'missing_auth_claim'],
      ['9990', 401, 'missing_auth_claim'],
      ['p-mh3k2x9a', 404, 'portfolio_not_found'],
    ]
    const NO_CLAIM = [
      ['no cookie', async () => ({})],
      [
        'forged unsigned cookie',
        async (cookieName) => ({
          cookie: encodeClaimCookie({ userId: 'xiaokui', role: 'admin' }, cookieName),
        }),
      ],
      [
        'cookie signed with another secret',
        async (cookieName) => ({
          cookie: await signedClaimCookie('xiaokui', { secret: 'other', cookieName }),
        }),
      ],
      [
        'expired signed cookie',
        async (cookieName) => ({
          cookie: await signedClaimCookie('xiaokui', { now: 1_000, cookieName }),
        }),
      ],
      [
        'signed cookie with an unknown role',
        async (cookieName) => ({
          cookie: await signedClaimCookie('xiaokui', { role: 'cron', cookieName }),
        }),
      ],
    ]

    for (const [shape, env] of PRODUCTION_SHAPES) {
      for (const [claimLabel, claimHeaders] of NO_CLAIM) {
        it.each(PIDS)(
          `production (${shape}), machine bearer, ${claimLabel}: pid %s is %i %s with zero store I/O`,
          async (pid, status, code) => {
            Object.assign(process.env, env)
            for (const [name, token] of [
              ['BRIDGE_INTERNAL_TOKEN', 'bridge-token'],
              ['CRON_SECRET', 'cron-token'],
            ]) {
              process.env[name] = token
              const res = await post(pid, {
                ...(await claimHeaders()),
                authorization: `Bearer ${token}`,
              })
              expect([res.statusCode, res.payload?.code]).toEqual([status, code])
            }
            expectNoStoreIo()
          }
        )
      }
    }

    // What the matrix above never sends (PD-60 Y2–Y5 and their siblings): the pid in any field but
    // body.pid, the third machine token, the other claim cookie names, an unregistered non-p-* pid.
    const UNCLAIMED_PIDS = [...PIDS, ['podcast-h2-tracking', 404, 'portfolio_not_found']]
    // Every field resolvePortfolioId() reads; the browser sends portfolioId and pid together.
    const PID_FIELDS = [
      ['query.portfolioId', (pid) => ({ ids: {}, query: { portfolioId: pid } })],
      ['query.portfolioId + body.pid', (pid) => ({ query: { portfolioId: pid } })],
      ['body.portfolioId', (pid) => ({ ids: { portfolioId: pid } })],
      ['body.portfolioId + body.pid', (pid) => ({ ids: { portfolioId: pid, pid } })],
    ]
    // The other two names portfolio-policy.js accepts. Written out, not imported: the expected list must
    // not follow the code it checks.
    const OTHER_CLAIM_COOKIES = ['portfolio_auth_claim', 'portfolio_claim']

    for (const [shape, env] of PRODUCTION_SHAPES) {
      it.each(UNCLAIMED_PIDS)(
        `production (${shape}), machine bearer, no claim, pid in another field: pid %s is %i %s with zero store I/O`,
        async (pid, status, code) => {
          Object.assign(process.env, env)
          const headers = enableInternalAuth()
          for (const [field, request] of PID_FIELDS) {
            const res = await post(pid, headers, request(pid))
            expect([field, res.statusCode, res.payload?.code]).toEqual([field, status, code])
          }
          expectNoStoreIo()
        }
      )

      it.each(UNCLAIMED_PIDS)(
        `production (${shape}), BRIDGE_AUTH_TOKEN as the only machine token: pid %s is %i %s with zero store I/O`,
        async (pid, status, code) => {
          Object.assign(process.env, env, { BRIDGE_AUTH_TOKEN: 'bridge-auth-token' })
          const res = await post(pid, { authorization: 'Bearer bridge-auth-token' })
          // The code proves the token passed the API gate (a gate refusal has none) and was no login.
          expect([res.statusCode, res.payload?.code]).toEqual([status, code])
          expectNoStoreIo()
        }
      )

      for (const cookieName of OTHER_CLAIM_COOKIES) {
        it.each(UNCLAIMED_PIDS)(
          `production (${shape}), machine bearer, no valid claim in ${cookieName}: pid %s is %i %s with zero store I/O`,
          async (pid, status, code) => {
            Object.assign(process.env, env)
            const headers = enableInternalAuth()
            for (const [label, claimHeaders] of NO_CLAIM) {
              const res = await post(pid, { ...headers, ...(await claimHeaders(cookieName)) })
              expect([label, res.statusCode, res.payload?.code]).toEqual([label, status, code])
            }
            expectNoStoreIo()
          }
        )
      }
    }

    for (const cookieName of OTHER_CLAIM_COOKIES) {
      it.each(['me', 'p-mh3k2x9a'])(
        `production, signed browser: a claim in ${cookieName} still syncs pid %s`,
        async (pid) => {
          process.env.NODE_ENV = 'production'
          const cookie = await signedClaimCookie('xiaokui', { cookieName })
          const res = await post(pid, { cookie }, { ids: { portfolioId: pid, pid } })
          expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, pid])
          expect(readTrackedStocks.mock.calls.map(([id]) => id)).toEqual([pid])
          expect(writeTrackedStocksIfVersion.mock.calls.map(([id]) => id)).toEqual([pid])
        }
      )
    }

    it('production, signed browser: an expired pf_auth_claim does not hide a valid portfolio_claim', async () => {
      process.env.NODE_ENV = 'production'
      const expired = await signedClaimCookie('xiaokui', { now: 1_000 })
      const valid = await signedClaimCookie('xiaokui', { cookieName: 'portfolio_claim' })
      const res = await post('me', { cookie: `${expired}; ${valid}` })
      expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, 'me'])
      expect(writeTrackedStocksIfVersion.mock.calls.map(([id]) => id)).toEqual(['me'])
    })

    it.each(PIDS)(
      'production, anonymous browser: pid %s stays 401 at the API gate with zero store I/O',
      async (pid) => {
        process.env.NODE_ENV = 'production'
        const res = await post(pid, { host: 'localhost:3002' })
        expect(res.statusCode).toBe(401)
        expectNoStoreIo()
      }
    )

    it.each([
      ['me', 'xiaokui', 'me'],
      ['demoinsider', 'demoinsider-chairwoman', 'demoinsider'],
      ['9990', 'demoinsider-chairwoman', 'demoinsider'],
    ])('production, owner: %s signed for %s reads and writes %s once', async (pid, userId, key) => {
      process.env.NODE_ENV = 'production'
      const res = await post(pid, { cookie: await signedClaimCookie(userId) })
      expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, key])
      expect(readTrackedStocks.mock.calls.map(([id]) => id)).toEqual([key])
      expect(writeTrackedStocksIfVersion.mock.calls.map(([id]) => id)).toEqual([key])
    })

    it.each([
      ['me', 'demoinsider-chairwoman'],
      ['demoinsider', 'xiaokui'],
      ['9990', 'xiaokui'],
    ])(
      'production, wrong owner: %s signed for %s is 403 with zero store I/O',
      async (pid, userId) => {
        process.env.NODE_ENV = 'production'
        const res = await post(pid, { cookie: await signedClaimCookie(userId) })
        expect([res.statusCode, res.payload?.code]).toEqual([403, 'portfolio_forbidden'])
        expectNoStoreIo()
      }
    )

    // DF-A: 示範乙 still syncs from the browser under its own unregistered id, and the server cannot
    // tell it from a self-made portfolio. Until that one id is bound to a login (#900, #1477), a
    // signed browser principal keeps the legacy write.
    it.each(PRODUCTION_SHAPES)(
      'production (%s), signed browser: the legacy 示範乙 p-* sync still reads and writes its own key',
      async (_shape, env) => {
        Object.assign(process.env, env)
        const res = await post('p-mh3k2x9a', { cookie: await signedClaimCookie('xiaokui') })
        expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, 'p-mh3k2x9a'])
        expect(readTrackedStocks.mock.calls.map(([id]) => id)).toEqual(['p-mh3k2x9a'])
        expect(writeTrackedStocksIfVersion.mock.calls.map(([id]) => id)).toEqual(['p-mh3k2x9a'])
      }
    )

    it('a missing_auth_claim refusal is final even when the cookie still verifies', async () => {
      process.env.NODE_ENV = 'production'
      const cookie = await signedClaimCookie('xiaokui')
      // Defence in depth: only portfolio_not_found may take the legacy path, whatever the cookie says.
      vi.doMock('../../api/_lib/require-portfolio.js', async (importOriginal) => {
        const actual = await importOriginal()
        return {
          ...actual,
          requirePortfolio() {
            throw new actual.PortfolioAccessError('Missing or invalid auth claim', {
              status: 401,
              code: 'missing_auth_claim',
            })
          },
        }
      })
      try {
        const res = await post('me', { cookie })
        expect([res.statusCode, res.payload?.code]).toEqual([401, 'missing_auth_claim'])
        expectNoStoreIo()
      } finally {
        vi.doUnmock('../../api/_lib/require-portfolio.js')
      }
    })

    // Pins what is still open so nobody reads this gate as "only p-* is left".
    it.each(['ajoe734', 'toString', 'podcast-h2-tracking'])(
      'production, signed browser: STILL OPEN — unregistered non-p-* pid %s is accepted too',
      async (pid) => {
        process.env.NODE_ENV = 'production'
        const res = await post(pid, { cookie: await signedClaimCookie('xiaokui') })
        expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, pid])
        expect(writeTrackedStocksIfVersion.mock.calls.map(([id]) => id)).toEqual([pid])
      }
    )

    it.each([[{ VERCEL: '1' }], [{ VERCEL_ENV: 'production' }]])(
      'Vercel stays closed (%j): a signed principal cannot reach the legacy p-* write',
      async (env) => {
        Object.assign(process.env, env)
        const res = await post('p-mh3k2x9a', { cookie: await signedClaimCookie('xiaokui') })
        expect([res.statusCode, res.payload?.code]).toEqual([404, 'portfolio_not_found'])
        expectNoStoreIo()
      }
    )

    it.each(['me', 'p-mh3k2x9a'])(
      'real local dev: pid %s without a claim still syncs',
      async (pid) => {
        const res = await post(pid, { host: 'localhost:5173' })
        expect([res.statusCode, res.payload?.portfolioId]).toEqual([200, pid])
        expect(writeTrackedStocksIfVersion).toHaveBeenCalledTimes(1)
      }
    )

    it.each(PIDS)(
      'non-production runtime, machine bearer, non-local host: pid %s is %i %s with zero store I/O',
      async (pid, status, code) => {
        // Through the real API gate: no test bypass, and no .env file may be read in its place.
        delete process.env.VITEST
        vi.doMock('../../api/_lib/local-env.js', () => ({ loadLocalEnvIfPresent() {} }))
        try {
          const host = 'dashboard.example.com'
          const res = await post(pid, { host, ...enableInternalAuth() })
          expect([res.statusCode, res.payload?.code]).toEqual([status, code])
          expectNoStoreIo()
        } finally {
          vi.doUnmock('../../api/_lib/local-env.js')
        }
      }
    )
  })

  it('prefers pid-scoped tracked stocks over snapshot-derived fallback', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-snapshots-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('portfolios/active.json', { portfolioIds: ['me'] })
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })

    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('me', '2026-04-19', {
      date: '2026-04-19',
      trackedStocks: [{ code: '2454', name: '聯發科', type: '股票' }],
    })

    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    const result = await loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
    })

    expect(result).toMatchObject({
      source: 'live-sync',
      trackedStocks: [{ code: '2330', name: '台積電', type: '股票' }],
      activePortfolioIds: ['me'],
    })
    expect(list.mock.calls.map(([arg]) => arg.prefix)).not.toContain('portfolios/me/snapshots/')
  })

  it('derives tracked stocks from the latest portfolio snapshot through the snapshot store', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-snapshots-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('portfolios/active.json', { portfolioIds: ['me'] })

    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('me', '2026-04-17', {
      date: '2026-04-17',
      trackedStocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    await writePortfolioSnapshotStore('me', '2026-04-19', {
      date: '2026-04-19',
      holdings: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
    })

    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    const result = await loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
    })

    expect(result).toMatchObject({
      source: 'snapshot-derived',
      trackedStocks: [
        { code: '2330', name: '台積電', type: '股票' },
        { code: '2454', name: '聯發科', type: '股票' },
      ],
      records: [
        expect.objectContaining({
          portfolioId: 'me',
          source: 'snapshot-derived',
          lastSyncedAt: expect.any(String),
        }),
      ],
    })
    expect(list.mock.calls.map(([arg]) => arg.prefix)).not.toContain('portfolios/me/snapshots/')
  })

  it('HPI §2.2 v13 (Codex R12 on #1125): an authoritative portfolioIds list drives every pid-scoped acquisition and the registry is NOT read again — a stale registry that only knows `me` cannot drop `p2`', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    // the registry blob is stale: it only lists `me`
    setBlob('portfolios/active.json', { portfolioIds: ['me'] })
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      lastSyncedAt: '2026-04-18T06:00:00.000Z',
    })
    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('p2', '2026-04-19', {
      date: '2026-04-19',
      trackedStocks: [{ code: '2603', name: '長榮', type: '股票' }],
    })

    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    const result = await loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me', 'p2'],
      allowSeedDataFallback: false,
    })
    expect(result.activePortfolioIds).toEqual(['me', 'p2'])
    expect(result.records.map((r) => [r.portfolioId, r.source]).sort()).toEqual([
      ['me', 'live-sync'],
      ['p2', 'snapshot-derived'],
    ])
    // the registry blob was never consulted
    expect(head.mock.calls.map(([pathname]) => pathname)).not.toContain('portfolios/active.json')
  })

  it('HPI §2.2 v13: with no live source at all, allowSeedDataFallback:false throws TRACKED_SOURCE_UNAVAILABLE instead of handing back seedData (the default still does, for the other callers)', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-empty-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      loadTrackedStocksWithFallback({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({ code: 'TRACKED_SOURCE_UNAVAILABLE' })
    const fallback = await loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me'],
    })
    expect(fallback.source).toBe('seedData-fallback')
  })

  // ---- HPI §2.2 v13 (Codex R14 on #1125): the REAL loader through the REAL collector ----
  function collectorOptions(strictIds, holdingsByPid) {
    const NOW = new Date('2026-09-09T14:05:00.000Z')
    const objects = new Map()
    const runCollector = vi.fn(async (codes) => ({
      date: '2026-09-09',
      asOf: '2026-09-09T13:30:00+08:00',
      prices: Object.fromEntries(
        codes.map((code) => [
          code,
          { close: 100, ts: '2026-09-09T13:30:00+08:00', exchange: 'TSE' },
        ])
      ),
      errors: [],
    }))
    const writeSnapshotCreateOnly = vi.fn(async () => ({
      outcome: 'sealed',
      sourceRecordHash: 'x',
    }))
    return {
      runCollector,
      writeSnapshotCreateOnly,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      now: NOW,
      origin: 'http://127.0.0.1:3000',
      logger: { info() {}, warn() {}, error() {} },
      loadActivePortfolioIdsImpl: vi.fn(async () => strictIds),
      loadPortfolioHoldingsImpl: vi.fn(async (pid) => holdingsByPid[pid] || []),
      sealEvidenceImpl: vi.fn(async (payload) => {
        const key = `${payload.portfolioId}/${payload.economicDate}`
        objects.set(key, payload)
        return { outcome: 'sealed', sourceKey: key, sourceRecordHash: 'h', rows: payload.rows }
      }),
      readEvidenceImpl: vi.fn(async (pid, date) => {
        const found = objects.get(`${pid}/${date}`)
        return found ? { sourceKey: `${pid}/${date}`, sourceRecordHash: 'h', payload: found } : null
      }),
    }
  }

  it("v13 real loader → collector: an active pid whose blob is MALFORMED is not hidden by a retired pid's valid blob — universe_source_unreadable, zero price / zero write", async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('tracked-stocks/me/latest.json', { garbage: true })
    setBlob('tracked-stocks/retired/latest.json', {
      portfolioId: 'retired',
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      loadTrackedStocksWithFallback({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: { me: { state: 'malformed' } },
    })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('v13 real loader → collector: an active pid with NO blob and NO snapshot is absent — refused even though a retired blob exists; local primary with only some pids is refused too', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('tracked-stocks/retired/latest.json', {
      portfolioId: 'retired',
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      loadTrackedStocksWithFallback({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me', 'p2'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: { me: { state: 'live' }, p2: { state: 'absent' } },
    })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me', 'p2'], { me: [{ code: '2330', qty: 1 }], p2: [] })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
    })
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    // a snapshot store that cannot be LISTED for an active pid is a read error, not absence
    // (strict mode surfaces it; the non-strict path used to warn and drop the pid)
    const snapshotsStore = await import('../../api/_lib/portfolio-snapshots-store.js')
    const listSpy = vi
      .spyOn(snapshotsStore.portfolioSnapshotsStore, 'list')
      .mockImplementation(async (prefix) => {
        if (String(prefix).startsWith('portfolios/p2/')) throw new Error('snapshot store offline')
        return []
      })
    await expect(
      loadTrackedStocksWithFallback({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me', 'p2'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: { me: { state: 'live' }, p2: { state: 'read-error' } },
    })
    listSpy.mockRestore()
    // local primary: only `me` has a local record → the same refusal (no "any success returns").
    // `STORAGE_LOCAL_DATA_DIR` is the key the store actually reads (Codex R16: the old
    // `PORTFOLIO_TRACKED_STOCKS_DATA_DIR` was never read, so the write landed in repo `data/`)
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'local'
    process.env.STORAGE_LOCAL_DATA_DIR = tmpDir
    const { readTrackedStocks, writeTrackedStocksIfVersion } =
      await import('../../api/_lib/tracked-stocks-store.js')
    await writeTrackedStocksIfVersion(
      'me',
      { portfolioId: 'me', stocks: [{ code: '2330', name: '台積電', type: '股票' }] },
      null
    )
    // precondition: the record is readable through the store, from the isolated dir
    expect((await readTrackedStocks('me'))?.payload?.stocks?.[0]?.code).toBe('2330')
    expect(existsSync(path.join(tmpDir, 'tracked-stocks__me__latest.json'))).toBe(true)
    const local = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      local.loadTrackedStocksWithFallback({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me', 'p2'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      // the receipt proves the PARTIAL shape: `me` was acquired locally, `p2` was not
      acquisition: { me: { state: 'live' }, p2: { state: 'absent' } },
    })
  })

  it('v13 real loader → collector positives: a pid served by its snapshot prices with a `snapshot` receipt; all-absent falls to the legacy global blob and prices pid-less', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('p2', '2026-04-19', {
      date: '2026-04-19',
      trackedStocks: [{ code: '2603', name: '長榮', type: '股票' }],
    })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me', 'p2'], {
      me: [{ code: '2330', qty: 1 }],
      p2: [{ code: '2603', qty: 1 }],
    })
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(summary.trackedAcquisition).toEqual({ me: 'live', p2: 'snapshot' })
    expect(options.runCollector.mock.calls[0][0].sort()).toEqual(['2330', '2603'])
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
    // all-absent + legacy global blob (production exact shape: records: [])
    blobStore.clear()
    setBlob('tracked-stocks.json', { stocks: [{ code: '1101', name: '台泥', type: '股票' }] })
    const legacyOptions = collectorOptions([], {})
    const legacySummary = await collectClosePrices(legacyOptions)
    expect(legacySummary.source).toBe('legacy-global-blob')
    expect(legacySummary.trackedAcquisition).toBeNull()
    expect(legacyOptions.runCollector).toHaveBeenCalledWith(['1101'])
  })

  it('Codex R16 (#1125): a strict pid is read at its EXACT key — `…/latest.json.bak` under the same prefix is not the live blob; the failed run still carries the per-pid receipt', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    // only a backup object under the pid prefix; the exact key is absent
    setBlob('tracked-stocks/me/latest.json.bak', {
      portfolioId: 'me',
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback: load } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      load({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: { me: { state: 'absent', key: 'tracked-stocks/me/latest.json' } },
    })
    // the pid was asked for by exact key, never by prefix
    expect(head).toHaveBeenCalledWith('tracked-stocks/me/latest.json', expect.anything())
    expect(
      list.mock.calls.map(([args]) => args.prefix).filter((p) => p.startsWith('tracked-stocks/me'))
    ).toEqual([])

    // through the collector: refused, zero price / zero write, and the receipt crosses the
    // failure boundary (a priced run reports the same `trackedAcquisition` shape)
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        degradedReason: 'universe_source_unreadable',
        trackedAcquisition: { me: 'absent' },
        trackedSource: { acquisition: { me: { state: 'absent' } } },
      },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()

    // positive control: the exact key beside the backup is the live blob, and only it
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
    const live = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    const summary = await collectClosePrices(live)
    expect(summary.status).toBe('ok')
    expect(summary.trackedAcquisition).toEqual({ me: 'live' })
    expect(live.runCollector).toHaveBeenCalledWith(['2330'])
  })

  it('Codex R16 (#1125): the legacy global blob is exact-key too — `tracked-stocks.json.bak` alone is not a source', async () => {
    setBlob('tracked-stocks.json.bak', { stocks: [{ code: '1101', name: '台泥', type: '股票' }] })
    setBlob('tracked-stocks/latest.json.bak', {
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions([], {})
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    // the exact legacy key prices (existing positive shape)
    setBlob('tracked-stocks.json', { stocks: [{ code: '1101', name: '台泥', type: '股票' }] })
    const positive = collectorOptions([], {})
    const summary = await collectClosePrices(positive)
    expect(summary.source).toBe('legacy-global-blob')
    expect(positive.runCollector).toHaveBeenCalledWith(['1101'])
  })

  it('Codex R16 (#1125): with `STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS=gcs` the strict read goes to GCS — a Vercel blob under the same key is never consulted', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.GCS_BUCKET_PRIVATE = 'private-bucket'
    const gcsRead = vi.fn(async (bucket, key) =>
      bucket === 'private-bucket' && key === 'tracked-stocks/me/latest.json'
        ? {
            body: Buffer.from(
              JSON.stringify({
                portfolioId: 'me',
                stocks: [{ code: '2330', name: '台積電', type: '股票' }],
              })
            ),
            generation: '7',
          }
        : null
    )
    vi.doMock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
      ...(await importOriginal()),
      gcsReadWithVersion: gcsRead,
    }))
    // a stale / disconnected Vercel object at the same key must not be the answer
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback: load } = await import('../../api/_lib/tracked-stocks.js')
    const result = await load({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
    })
    expect(result.source).toBe('live-sync')
    expect(result.trackedStocks.map((s) => s.code)).toEqual(['2330'])
    expect(result.acquisition).toEqual({
      me: { state: 'live', key: 'tracked-stocks/me/latest.json' },
    })
    expect(gcsRead).toHaveBeenCalledWith('private-bucket', 'tracked-stocks/me/latest.json')
    expect(head).not.toHaveBeenCalled()

    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(summary.trackedAcquisition).toEqual({ me: 'live' })
    expect(options.runCollector).toHaveBeenCalledWith(['2330'])
    expect(head).not.toHaveBeenCalled()
  })

  it('Codex R18 (#1125): the GCS transport mock is gone for the next test whatever the previous one did (cleanup lives in afterEach)', async () => {
    const mod = await import('../../api/_lib/gcs-storage.js')
    expect(vi.isMockFunction(mod.gcsReadWithVersion)).toBe(false)
  })

  it('Codex R18 (#1125): a PARTIAL storagePolicyOverride keeps the env primary — `{ shadowRead: false }` under primary=gcs still reads GCS, and the source label follows the effective primary', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    process.env.GCS_BUCKET_PRIVATE = 'private-bucket'
    const gcsRead = vi.fn(async (bucket, key) =>
      key === 'tracked-stocks/me/latest.json'
        ? {
            body: Buffer.from(
              JSON.stringify({
                portfolioId: 'me',
                stocks: [{ code: '2330', name: '台積電', type: '股票' }],
              })
            ),
            generation: '7',
          }
        : null
    )
    vi.doMock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
      ...(await importOriginal()),
      gcsReadWithVersion: gcsRead,
    }))
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback: load } = await import('../../api/_lib/tracked-stocks.js')
    const result = await load({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
      trackedStoreOptions: { storagePolicyOverride: { shadowRead: false } },
    })
    expect(result.trackedStocks.map((s) => s.code)).toEqual(['2330'])
    expect(result.source).toBe('live-sync')
    expect(gcsRead).toHaveBeenCalledTimes(1)
    expect(head).not.toHaveBeenCalled()
    // and the store's own policy helper agrees with the read path on the merge
    const { getTrackedStocksStorageMode } = await import('../../api/_lib/tracked-stocks-store.js')
    expect(getTrackedStocksStorageMode({ shadowRead: false })).toMatchObject({
      primary: 'gcs',
      shadowRead: false,
    })
    // local env + the same partial override: local read, local label
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'local'
    process.env.STORAGE_LOCAL_DATA_DIR = path.join(tmpDir, 'tracked')
    vi.resetModules()
    const store = await import('../../api/_lib/tracked-stocks-store.js')
    await store.writeTrackedStocksIfVersion(
      'me',
      { portfolioId: 'me', stocks: [{ code: '2603', name: '長榮', type: '股票' }] },
      null
    )
    const local = await import('../../api/_lib/tracked-stocks.js')
    const localResult = await local.loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
      trackedStoreOptions: { storagePolicyOverride: { shadowRead: false } },
    })
    expect(localResult.source).toBe('local-live-sync')
    expect(localResult.trackedStocks.map((s) => s.code)).toEqual(['2603'])
    expect(gcsRead).toHaveBeenCalledTimes(1)
    expect(head).not.toHaveBeenCalled()
    // env gcs + an override that DOES name a primary: the label follows the override, not the env
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'gcs'
    vi.resetModules()
    const again = await import('../../api/_lib/tracked-stocks.js')
    const overridden = await again.loadTrackedStocksWithFallback({
      token: 'blob-token',
      logger: { warn() {} },
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
      trackedStoreOptions: { storagePolicyOverride: { primary: 'local' } },
    })
    expect(overridden.source).toBe('local-live-sync')
    expect(overridden.trackedStocks.map((s) => s.code)).toEqual(['2603'])
    expect(gcsRead).toHaveBeenCalledTimes(1)
  })

  it('Codex R18 (#1125): writers share the reader grammar — a payload the strict reader would refuse is never persisted (generic writer, low-level store write, then the roundtrip positive)', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'local'
    process.env.STORAGE_LOCAL_DATA_DIR = path.join(tmpDir, 'tracked')
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = path.join(tmpDir, 'snapshots')
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    const lib = await import('../../api/_lib/tracked-stocks.js')
    const store = await import('../../api/_lib/tracked-stocks-store.js')
    const bad = {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }, { code: '1101' }],
    }
    await expect(lib.writeTrackedStocksSnapshot('me', bad)).rejects.toMatchObject({
      code: 'TRACKED_STOCKS_PAYLOAD_MALFORMED',
      detail: '1 of 2 row(s) unusable',
    })
    await expect(
      store.writeTrackedStocksIfVersion('me', { stocks: [{ code: '1101', name: '' }] }, null)
    ).rejects.toMatchObject({
      code: 'TRACKED_STOCKS_PAYLOAD_MALFORMED',
    })
    await expect(
      store.writeTrackedStocksIfVersion('me', { garbage: true }, null)
    ).rejects.toMatchObject({
      code: 'TRACKED_STOCKS_PAYLOAD_MALFORMED',
      detail: 'no list-shaped field',
    })
    // nothing reached the store
    expect(await store.readTrackedStocks('me')).toBeNull()
    expect(existsSync(path.join(tmpDir, 'tracked', 'tracked-stocks__me__latest.json'))).toBe(false)
    // an EMPTY list is a fact and is writable; a valid list roundtrips into a `live` strict read
    await store.writeTrackedStocksIfVersion('me', { portfolioId: 'me', stocks: [] }, null)
    const empty = await lib.loadTrackedStocksWithFallback({
      logger: { warn() {} },
      portfolioIds: ['me'],
      allowSeedDataFallback: false,
    })
    expect(empty.acquisition).toEqual({
      me: { state: 'confirmed-empty', key: 'tracked-stocks/me/latest.json' },
    })
    const current = await store.readTrackedStocks('me')
    const good = lib.buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      now: new Date('2026-09-10T08:00:00.000Z'),
    })
    await lib.writeTrackedStocksSnapshot('me', good, { expectedVersionToken: current.versionToken })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(summary.trackedAcquisition).toEqual({ me: 'live' })
    expect(options.runCollector).toHaveBeenCalledWith(['2330'])
  })

  it('Codex R18 (#1125): no Blob token at all under primary=vercel is a `read-error` receipt whose detail names the misconfiguration, then a strict refusal', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    delete process.env.BLOB_READ_WRITE_TOKEN
    delete process.env.PRIVATE_BLOB_READ_WRITE_TOKEN
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback: load } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      load({ token: '', logger: { warn() {} }, portfolioIds: ['me'], allowSeedDataFallback: false })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: {
        me: { state: 'read-error', detail: expect.stringContaining('BLOB_READ_WRITE_TOKEN') },
      },
    })
    expect(head).not.toHaveBeenCalled()
  })

  it('Codex R16 (#1125): a non-empty list with an unusable row is MALFORMED, not `confirmed-empty` — the run refuses with the receipt naming the pid and the row count', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    setBlob('tracked-stocks/me/latest.json', { portfolioId: 'me', stocks: [{ code: '1101' }] })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: {
        trackedAcquisition: { me: 'malformed' },
        trackedSource: {
          acquisition: { me: { state: 'malformed', detail: '1 of 1 row(s) unusable' } },
        },
      },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
    // a list that is only PARTLY unusable is thinned silently by the lenient extractor —
    // the strict path refuses it just the same (a universe with a code quietly removed)
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }, { code: '1101' }],
    })
    const { loadTrackedStocksWithFallback: load, readTrackedStocksListShape } =
      await import('../../api/_lib/tracked-stocks.js')
    expect(
      readTrackedStocksListShape({ stocks: [{ code: '2330', name: '台積電' }, { code: '1101' }] })
    ).toEqual({
      kind: 'malformed',
      detail: '1 of 2 row(s) unusable',
    })
    expect(readTrackedStocksListShape({ stocks: [] })).toEqual({ kind: 'list', stocks: [] })
    expect(readTrackedStocksListShape([])).toEqual({ kind: 'list', stocks: [] })
    expect(readTrackedStocksListShape({ stocks: null })).toEqual({
      kind: 'malformed',
      detail: 'no list-shaped field',
    })
    // Codex R20: two list-shaped aliases are an ambiguity, not "the first one wins" — and the
    // writer refuses them too, so a blob can never carry a hidden second list
    expect(
      readTrackedStocksListShape({ stocks: [], items: [{ code: '2330', name: '台積電' }] })
    ).toEqual({
      kind: 'malformed',
      detail: 'multiple list-shaped fields: stocks, items',
    })
    expect(
      readTrackedStocksListShape({ stocks: [{ code: '2330', name: '台積電' }], items: [null] })
    ).toEqual({
      kind: 'malformed',
      detail: 'multiple list-shaped fields: stocks, items',
    })
    expect(readTrackedStocksListShape([null])).toEqual({
      kind: 'malformed',
      detail: '1 of 1 row(s) unusable',
    })
    const storeMod = await import('../../api/_lib/tracked-stocks-store.js')
    for (const bad of [
      { stocks: [], items: [{ code: '2330', name: '台積電', type: '股票' }] },
      { stocks: [{ code: '2330', name: '台積電', type: '股票' }], items: [null] },
      [null],
    ]) {
      await expect(storeMod.writeTrackedStocksIfVersion('me', bad, null)).rejects.toMatchObject({
        code: 'TRACKED_STOCKS_PAYLOAD_MALFORMED',
      })
    }
    await expect(
      load({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: { me: { state: 'malformed', detail: '1 of 2 row(s) unusable' } },
    })
  })

  it('Codex R16 (#1125): local primary falls back to the strict snapshot like the remote primaries — real loader → collector, `snapshot` receipt, isolated data dirs', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    const trackedDir = path.join(tmpDir, 'tracked')
    const snapshotsDir = path.join(tmpDir, 'snapshots')
    process.env.STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS = 'local'
    process.env.STORAGE_LOCAL_DATA_DIR = trackedDir
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = snapshotsDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    const { writePortfolioSnapshotStore } =
      await import('../../api/_lib/portfolio-snapshots-store.js')
    await writePortfolioSnapshotStore('me', '2026-09-08', {
      date: '2026-09-08',
      trackedStocks: [{ code: '2603', name: '長榮', type: '股票' }],
    })
    // precondition: no local tracked record for `me`
    expect(existsSync(path.join(trackedDir, 'tracked-stocks__me__latest.json'))).toBe(false)
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2603', qty: 1 }] })
    const summary = await collectClosePrices(options)
    expect(summary.status).toBe('ok')
    expect(summary.source).toBe('snapshot-derived')
    expect(summary.trackedAcquisition).toEqual({ me: 'snapshot' })
    expect(options.runCollector).toHaveBeenCalledWith(['2603'])
    expect(options.writeSnapshotCreateOnly).toHaveBeenCalledTimes(1)
    // nothing touched Vercel
    expect(head).not.toHaveBeenCalled()
    expect(
      list.mock.calls.map(([args]) => args.prefix).filter((p) => p.startsWith('tracked-stocks'))
    ).toEqual([])
  })

  it('Codex R22 (#1125): a persisted exact-key blob that carries stocks AND items is MALFORMED for the strict loader — receipt malformed, collector refuses, zero price / zero write', async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'tracked-stocks-strict-'))
    process.env.PORTFOLIO_SNAPSHOTS_DATA_DIR = tmpDir
    process.env.STORAGE_PRIMARY_PORTFOLIO_SNAPSHOTS = 'local'
    // written outside the store (a raw copy / an older writer): the grammar never saw it
    setBlob('tracked-stocks/me/latest.json', {
      portfolioId: 'me',
      stocks: [{ code: '2330', name: '台積電', type: '股票' }],
      items: [{ code: '1101', name: '台泥', type: '股票' }],
    })
    const { loadTrackedStocksWithFallback: load } = await import('../../api/_lib/tracked-stocks.js')
    await expect(
      load({
        token: 'blob-token',
        logger: { warn() {} },
        portfolioIds: ['me'],
        allowSeedDataFallback: false,
      })
    ).rejects.toMatchObject({
      code: 'TRACKED_SOURCE_UNAVAILABLE',
      acquisition: {
        me: { state: 'malformed', detail: 'multiple list-shaped fields: stocks, items' },
      },
    })
    const { collectClosePrices } = await import('../../api/cron/collect-close.js')
    const options = collectorOptions(['me'], { me: [{ code: '2330', qty: 1 }] })
    await expect(collectClosePrices(options)).rejects.toMatchObject({
      reason: 'universe_source_unreadable',
      summary: { trackedAcquisition: { me: 'malformed' } },
    })
    expect(options.runCollector).not.toHaveBeenCalled()
    expect(options.writeSnapshotCreateOnly).not.toHaveBeenCalled()
  })

  it('returns 401 when auth claim is missing', async () => {
    process.env.VERCEL = '1'
    process.env.VERCEL_ENV = 'production'
    const authHeaders = enableInternalAuth()
    const { default: handler } = await import('../../api/tracked-stocks.js')
    const res = createMockResponse()

    await handler(
      {
        method: 'POST',
        headers: { host: 'localhost:3002', ...authHeaders },
        body: {
          portfolioId: 'me',
          stocks: [{ code: '2330', name: '台積電', type: '股票' }],
        },
      },
      res
    )

    expect(res.statusCode).toBe(401)
    expect(res.payload).toMatchObject({
      error: 'Missing or invalid auth claim',
      code: 'missing_auth_claim',
    })

    delete process.env.VERCEL
    delete process.env.VERCEL_ENV
  })
})

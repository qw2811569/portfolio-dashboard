// @ts-check
// @vitest-environment node

// B1 A-#194. /api/report renders the primary account's holdings + strategy brain + recent analysis
// as one HTML document, so `withApiAuth` alone (authenticated, but nobody asked whose data it is)
// handed the whole dossier to any principal admitted to JCV_ALLOWED_USERS.
//
// The route is kept rather than deleted: it is the weekly podcast source material (owner intent,
// 2026-07-30). Keeping it is what makes the operator-token case below load-bearing — that is the
// only path that still reaches this page, since nginx answers 401 on /api/ from outside the box.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'

const SECRET_HOLDING_CODE = '9999'
const SECRET_BRAIN_RULE = 'primary-only-rule-do-not-leak'
const SECRET_INSIGHT = 'primary-only-insight-do-not-leak'

const store = vi.hoisted(() => ({
  readBrainWithMeta: vi.fn(),
  readBrainObjectWithMeta: vi.fn(),
  readAnalysisHistoryIndexWithMeta: vi.fn(),
  readAnalysisHistoryRecordWithMeta: vi.fn(),
}))

vi.mock('../../api/_lib/brain-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readBrainObjectWithMeta: store.readBrainObjectWithMeta,
  readBrainWithMeta: store.readBrainWithMeta,
}))

vi.mock('../../api/_lib/analysis-history-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readAnalysisHistoryIndexWithMeta: store.readAnalysisHistoryIndexWithMeta,
  readAnalysisHistoryRecordWithMeta: store.readAnalysisHistoryRecordWithMeta,
}))

const { default: handler } = await import('../../api/report.js')

const CLAIM_SECRET = 'report-primary-account-auth-secret'
const ENV_KEYS = [
  'PORTFOLIO_AUTH_SECRET',
  'BRIDGE_INTERNAL_TOKEN',
  'BRIDGE_AUTH_TOKEN',
  'CRON_SECRET',
]
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))

function storageMeta() {
  return { source: 'gcs', degraded: false, degradedReason: null, writable: true }
}

function createResponse() {
  return {
    statusCode: 200,
    payload: null,
    body: null,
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
    send(body) {
      this.body = String(body)
      return body
    },
    end() {
      return this
    },
  }
}

function signedHeaders(userId, role = 'user') {
  const token = signAuthClaim({ userId, role }, { secret: CLAIM_SECRET })
  return { cookie: `pf_auth_claim=${encodeURIComponent(token)}` }
}

function createRequest(headers = {}) {
  // No host header: isLocalRequest must not fire, otherwise every case below would pass on the
  // local-dev bypass rather than on the boundary under test.
  return { method: 'GET', query: {}, headers }
}

/**
 * The refusal must carry the boundary AND nothing else. Asserting only the status code cannot see a
 * 403 that still ships the dossier — the mutation that #919 caught on the metric endpoints.
 */
function assertLeaksNothing(res) {
  expect(res.statusCode).toBe(403)
  expect(Object.keys(res.payload ?? {}).sort()).toEqual(['code', 'error'])
  expect(res.body).toBeNull()
  const serialized = JSON.stringify(res.payload)
  for (const secret of [SECRET_HOLDING_CODE, SECRET_BRAIN_RULE, SECRET_INSIGHT]) {
    expect(serialized).not.toContain(secret)
  }
}

describe('api/report primary-account boundary (B1 A-#194)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
    process.env.BRIDGE_AUTH_TOKEN = 'bridge-operator-token'
    process.env.CRON_SECRET = 'cron-only-secret'
    delete process.env.BRIDGE_INTERNAL_TOKEN

    store.readBrainWithMeta.mockResolvedValue({
      payload: { rules: [SECRET_BRAIN_RULE], stats: { totalAnalyses: 3, hitRate: '60%' } },
      meta: storageMeta(),
    })
    store.readBrainObjectWithMeta.mockResolvedValue({
      payload: [{ code: SECRET_HOLDING_CODE, qty: 10, cost: 100 }],
      meta: storageMeta(),
    })
    store.readAnalysisHistoryIndexWithMeta.mockResolvedValue({
      payload: [{ id: 'r1', date: '2026/07/29' }],
      index: [{ id: 'r1', date: '2026/07/29' }],
      meta: storageMeta(),
      storage: storageMeta(),
    })
    store.readAnalysisHistoryRecordWithMeta.mockResolvedValue({
      payload: { id: 'r1', date: '2026/07/29', time: '14:32', aiInsight: SECRET_INSIGHT },
      record: { id: 'r1', date: '2026/07/29', time: '14:32', aiInsight: SECRET_INSIGHT },
      meta: storageMeta(),
      storage: storageMeta(),
    })
  })

  afterEach(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it('refuses a second principal and renders no page at all', async () => {
    const res = createResponse()

    await handler(createRequest(signedHeaders('demoinsider-chairwoman')), res)

    assertLeaksNothing(res)
    // Before the store is even read: a refusal that still hit storage would leave the leak one
    // rendering bug away from being live again.
    expect(store.readBrainWithMeta).not.toHaveBeenCalled()
    expect(store.readBrainObjectWithMeta).not.toHaveBeenCalled()
  })

  it('refuses a cron-only credential — authenticated is not the same as entitled', async () => {
    const res = createResponse()

    await handler(createRequest({ authorization: 'Bearer cron-only-secret' }), res)

    assertLeaksNothing(res)
    expect(store.readBrainWithMeta).not.toHaveBeenCalled()
  })

  it('serves the primary account owner', async () => {
    const res = createResponse()

    await handler(createRequest(signedHeaders('xiaokui')), res)

    expect(res.statusCode).toBe(200)
    expect(res.body).toContain(SECRET_HOLDING_CODE)
    expect(res.body).toContain(SECRET_BRAIN_RULE)
  })

  it('serves the bridge operator token — the on-box path the weekly material is fetched through', async () => {
    const res = createResponse()

    await handler(createRequest({ authorization: 'Bearer bridge-operator-token' }), res)

    expect(res.statusCode).toBe(200)
    expect(res.body).toContain(SECRET_HOLDING_CODE)
  })
})

// @ts-check
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

function createRequest({ method = 'GET', query = {}, headers = {}, body = {} } = {}) {
  return {
    method,
    query,
    headers,
    body,
  }
}

function readJsonlLines(filePath) {
  return fs.readFileSync(filePath, 'utf8').trim().split('\n').filter(Boolean)
}

function createAuditPayload(overrides = {}) {
  return {
    portfolioId: 'me',
    ts: '2026-04-24T09:00:00.000Z',
    action: 'trade.confirm',
    disclaimerAckedAt: '2026-04-24T08:30:00.000Z',
    before: {
      holdings: [{ code: '2330', qty: 1 }],
      tradeLogCount: 4,
    },
    after: {
      holdings: [{ code: '2330', qty: 3 }],
      tradeLogCount: 5,
      appendedTradeLogEntries: [{ code: '2330', action: '買進', qty: 2, price: 950 }],
    },
    ...overrides,
  }
}

describe('api/trade-audit', () => {
  let workspaceRoot = ''

  beforeEach(() => {
    vi.resetModules()
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-'))
    process.env.WORKSPACE_ROOT = workspaceRoot
  })

  afterEach(() => {
    delete process.env.WORKSPACE_ROOT
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  })

  it('appends a compliance audit entry into the monthly jsonl file', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { host: 'localhost:3002' },
        body: {
          portfolioId: '9990',
          action: 'trade.confirm',
          disclaimerAckedAt: '2026-04-24T08:30:00.000Z',
          before: {
            holdings: [{ code: '2330', qty: 1 }],
            tradeLogCount: 4,
          },
          after: {
            holdings: [{ code: '2330', qty: 3 }],
            tradeLogCount: 5,
            appendedTradeLogEntries: [{ code: '2330', action: '買進', qty: 2, price: 950 }],
          },
        },
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      saved: true,
      deduped: false,
      portfolioId: '9990',
    })

    const auditFilePath = path.join(
      workspaceRoot,
      'logs',
      `trade-audit-${new Date().toISOString().slice(0, 7)}.jsonl`
    )
    const lines = readJsonlLines(auditFilePath)
    expect(lines).toHaveLength(1)

    const entry = JSON.parse(lines[0])
    expect(entry).toMatchObject({
      portfolioId: '9990',
      userId: 'demoinsider-chairwoman',
      action: 'trade.confirm',
      disclaimerAckedAt: '2026-04-24T08:30:00.000Z',
      before: {
        tradeLogCount: 4,
      },
      after: {
        tradeLogCount: 5,
      },
    })
    expect(entry.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('dedupes repeated POST payloads at write time and returns the existing entry', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const payload = createAuditPayload({ ts: undefined })
    const firstRes = createMockResponse()
    const secondRes = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { host: 'localhost:3002' },
        body: payload,
      }),
      firstRes
    )
    await handler(
      createRequest({
        method: 'POST',
        headers: { host: 'localhost:3002' },
        body: payload,
      }),
      secondRes
    )

    expect(firstRes.statusCode).toBe(200)
    expect(firstRes.payload).toMatchObject({ saved: true, deduped: false, portfolioId: 'me' })
    expect(secondRes.statusCode).toBe(200)
    expect(secondRes.payload).toMatchObject({ saved: true, deduped: true, portfolioId: 'me' })
    expect(secondRes.payload.ts).toBe(firstRes.payload.ts)

    const auditFilePath = path.join(
      workspaceRoot,
      'logs',
      `trade-audit-${new Date().toISOString().slice(0, 7)}.jsonl`
    )
    expect(readJsonlLines(auditFilePath)).toHaveLength(1)
  })

  it('appends separate entries when before or after snapshots differ', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    const first = await appendTradeAuditEntry(createAuditPayload(), { filePath: auditFilePath })
    const second = await appendTradeAuditEntry(
      createAuditPayload({
        after: {
          holdings: [{ code: '2330', qty: 4 }],
          tradeLogCount: 5,
          appendedTradeLogEntries: [{ code: '2330', action: '買進', qty: 3, price: 950 }],
        },
      }),
      { filePath: auditFilePath }
    )

    expect(first.deduped).toBe(false)
    expect(second.deduped).toBe(false)
    expect(readJsonlLines(auditFilePath)).toHaveLength(2)
  })

  it('appends separate entries when disclaimerAckedAt differs', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    const first = await appendTradeAuditEntry(createAuditPayload(), { filePath: auditFilePath })
    const second = await appendTradeAuditEntry(
      createAuditPayload({
        disclaimerAckedAt: '2026-04-24T08:31:00.000Z',
      }),
      { filePath: auditFilePath }
    )

    expect(first.deduped).toBe(false)
    expect(second.deduped).toBe(false)
    expect(readJsonlLines(auditFilePath)).toHaveLength(2)
  })

  it('dedupes entries when snapshot object key order differs', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    const first = await appendTradeAuditEntry(
      createAuditPayload({
        before: {
          tradeLogCount: 4,
          metadata: { broker: 'demo', channel: 'web' },
          holdings: [{ qty: 1, code: '2330' }],
        },
        after: {
          tradeLogCount: 5,
          metadata: { broker: 'demo', channel: 'web' },
          appendedTradeLogEntries: [{ price: 950, qty: 2, action: '買進', code: '2330' }],
          holdings: [{ qty: 3, code: '2330' }],
        },
      }),
      { filePath: auditFilePath }
    )
    const second = await appendTradeAuditEntry(
      createAuditPayload({
        before: {
          holdings: [{ code: '2330', qty: 1 }],
          metadata: { channel: 'web', broker: 'demo' },
          tradeLogCount: 4,
        },
        after: {
          holdings: [{ code: '2330', qty: 3 }],
          appendedTradeLogEntries: [{ code: '2330', action: '買進', qty: 2, price: 950 }],
          metadata: { channel: 'web', broker: 'demo' },
          tradeLogCount: 5,
        },
      }),
      { filePath: auditFilePath }
    )

    expect(first.deduped).toBe(false)
    expect(second.deduped).toBe(true)
    expect(second.entry.ts).toBe(first.entry.ts)
    expect(readJsonlLines(auditFilePath)).toHaveLength(1)
  })

  it('rejects audit append when disclaimerAckedAt is missing', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { host: 'localhost:3002' },
        body: {
          portfolioId: 'me',
          action: 'trade.confirm',
          before: { holdings: [], tradeLogCount: 0 },
          after: { holdings: [], tradeLogCount: 0, appendedTradeLogEntries: [] },
        },
      }),
      res
    )

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatchObject({ error: 'disclaimerAckedAt is required' })
    expect(fs.existsSync(path.join(workspaceRoot, 'logs'))).toBe(false)
  })

  it('returns reverse-chronological trade audit entries filtered by portfolioId', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const { default: handler } = await import('../../api/trade-audit.js')

    await appendTradeAuditEntry(
      {
        portfolioId: 'me',
        ts: '2026-04-23T23:55:00.000Z',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-04-23T23:00:00.000Z',
        before: { holdings: [], tradeLogCount: 2 },
        after: {
          holdings: [{ code: '2330', qty: 1 }],
          tradeLogCount: 3,
          appendedTradeLogEntries: [
            {
              id: 1,
              action: '買進',
              code: '2330',
              name: '台積電',
              qty: 1,
              price: 950,
              date: '2026/04/24',
              time: '09:10',
            },
          ],
        },
      },
      {
        filePath: path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl'),
      }
    )

    await appendTradeAuditEntry(
      {
        portfolioId: 'me',
        ts: '2026-03-31T15:30:00.000Z',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-03-31T15:00:00.000Z',
        before: { holdings: [], tradeLogCount: 0 },
        after: {
          holdings: [{ code: '2454', qty: 2 }],
          tradeLogCount: 1,
          appendedTradeLogEntries: [
            {
              id: 2,
              action: '買進',
              code: '2454',
              name: '聯發科',
              qty: 2,
              price: 1200,
              date: '2026/04/01',
              time: '09:25',
            },
          ],
        },
      },
      {
        filePath: path.join(workspaceRoot, 'logs', 'trade-audit-2026-03.jsonl'),
      }
    )

    await appendTradeAuditEntry(
      {
        portfolioId: 'other',
        ts: '2026-04-24T01:00:00.000Z',
        action: 'trade.confirm',
        disclaimerAckedAt: '2026-04-24T00:00:00.000Z',
        before: { holdings: [], tradeLogCount: 0 },
        after: { holdings: [], tradeLogCount: 0, appendedTradeLogEntries: [] },
      },
      {
        filePath: path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl'),
      }
    )

    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'GET',
        headers: { host: 'localhost:3002' },
        query: { portfolioId: 'me', limit: '5' },
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.summary).toMatchObject({
      portfolioId: 'me',
      count: 2,
      lastUpdatedAt: '2026-04-23T23:55:00.000Z',
    })
    expect(res.payload.entries).toHaveLength(2)
    expect(res.payload.entries[0]).toMatchObject({
      portfolioId: 'me',
      sourceFile: 'trade-audit-2026-04.jsonl',
    })
    expect(res.payload.entries[1]).toMatchObject({
      portfolioId: 'me',
      sourceFile: 'trade-audit-2026-03.jsonl',
    })
  })
})

describe('api/trade-audit · B1 identity and scope', () => {
  let workspaceRoot = ''
  let previousSecret

  beforeEach(() => {
    vi.resetModules()
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-b1-'))
    process.env.WORKSPACE_ROOT = workspaceRoot
    previousSecret = process.env.PORTFOLIO_AUTH_SECRET
    process.env.PORTFOLIO_AUTH_SECRET = 'trade-audit-b1-secret'
  })

  afterEach(() => {
    delete process.env.WORKSPACE_ROOT
    if (previousSecret === undefined) delete process.env.PORTFOLIO_AUTH_SECRET
    else process.env.PORTFOLIO_AUTH_SECRET = previousSecret
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  })

  async function signedCookie(userId) {
    const { signAuthClaim } = await import('../../api/_lib/portfolio-policy.js')
    return `pf_auth_claim=${encodeURIComponent(signAuthClaim({ userId, role: 'user' }))}`
  }

  it('attributes the entry to the authenticated principal, not to body.userId', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { cookie: await signedCookie('demoinsider-chairwoman') },
        body: createAuditPayload({
          portfolioId: 'demoinsider',
          // The forgery attempt: claim to be somebody else.
          userId: 'xiaokui',
        }),
      }),
      res
    )

    expect(res.statusCode).toBe(200)

    const written = readJsonlLines(
      path.join(workspaceRoot, 'logs', res.payload.filePath.split('/').pop())
    )
      .map((line) => JSON.parse(line))
      .filter((entry) => entry.portfolioId === 'demoinsider')

    expect(written).toHaveLength(1)
    // The value that actually landed on disk — not merely that requirePortfolio was called.
    expect(written[0].userId).toBe('demoinsider-chairwoman')
    expect(written[0].userId).not.toBe('xiaokui')
  })

  it('refuses a read that names no portfolio instead of returning every persona', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'me' }), {
      filePath: auditFilePath,
    })
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })

    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'GET',
        headers: { host: 'localhost:3002' },
        query: { limit: '50' },
      }),
      res
    )

    expect(res.statusCode).toBe(400)
    // The leak was the payload, so assert the payload — a non-200 status alone would still pass if the
    // handler answered 400 while also serialising the entries.
    expect(res.payload.entries).toBeUndefined()
    expect(JSON.stringify(res.payload)).not.toContain('demoinsider')
  })

  it('refuses a read of a portfolio the caller does not own', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl'),
    })

    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'GET',
        headers: { cookie: await signedCookie('xiaokui') },
        query: { portfolioId: 'demoinsider', limit: '50' },
      }),
      res
    )

    expect(res.statusCode).toBe(403)
    expect(res.payload.entries).toBeUndefined()
  })

  it('refuses a write into a portfolio the caller does not own', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { cookie: await signedCookie('xiaokui') },
        body: createAuditPayload({ portfolioId: 'demoinsider' }),
      }),
      res
    )

    expect(res.statusCode).toBe(403)
    expect(fs.existsSync(path.join(workspaceRoot, 'logs'))).toBe(false)
  })

  it('authorises 9990 as the insider-compressed id for demoinsider', async () => {
    const { default: handler } = await import('../../api/trade-audit.js')
    const res = createMockResponse()

    await handler(
      createRequest({
        method: 'POST',
        headers: { cookie: await signedCookie('demoinsider-chairwoman') },
        body: createAuditPayload({ portfolioId: '9990' }),
      }),
      res
    )

    expect(res.statusCode).toBe(200)
    expect(res.payload.portfolioId).toBe('9990')
  })
})

describe('api/_lib/trade-audit · reader-level scope guard', () => {
  let workspaceRoot = ''

  beforeEach(() => {
    vi.resetModules()
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-reader-'))
    process.env.WORKSPACE_ROOT = workspaceRoot
  })

  afterEach(() => {
    delete process.env.WORKSPACE_ROOT
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  })

  // The handler authorises before calling the reader, so a handler-level test passes even when the
  // reader itself is wide open. Any other caller of readTradeAuditEntries would then leak. Pin the
  // reader directly.
  it('refuses an unscoped read even when called directly, not through the handler', async () => {
    const { appendTradeAuditEntry, readTradeAuditEntries, TradeAuditScopeError } =
      await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'me' }), {
      filePath: auditFilePath,
    })
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })

    await expect(readTradeAuditEntries({ limit: 50 })).rejects.toBeInstanceOf(TradeAuditScopeError)
    await expect(readTradeAuditEntries({ portfolioId: '   ', limit: 50 })).rejects.toBeInstanceOf(
      TradeAuditScopeError
    )
  })

  it('still returns only the named portfolio when scoped', async () => {
    const { appendTradeAuditEntry, readTradeAuditEntries } =
      await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'me' }), {
      filePath: auditFilePath,
    })
    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })

    const entries = await readTradeAuditEntries({ portfolioId: 'me', limit: 50 })
    expect(entries.map((entry) => entry.portfolioId)).toEqual(['me'])
  })
})

describe('api/_lib/trade-audit · one portfolio, two id labels', () => {
  let workspaceRoot = ''

  beforeEach(() => {
    vi.resetModules()
    workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-alias-'))
    process.env.WORKSPACE_ROOT = workspaceRoot
  })

  afterEach(() => {
    delete process.env.WORKSPACE_ROOT
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  })

  // 示範乙 is addressed as both `demoinsider` and `9990`. A raw string compare split its compliance trail
  // in half and each read returned one of the two — a truncated record presented as the whole one.
  it('returns the whole trail under either id, not half of it under each', async () => {
    const { appendTradeAuditEntry, readTradeAuditEntries } =
      await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })
    // A genuinely different trade, not the same one re-submitted — dedup keys ignore ts, so distinguishing
    // these by timestamp alone would (correctly) collapse them into one event.
    await appendTradeAuditEntry(
      createAuditPayload({
        portfolioId: '9990',
        ts: '2026-04-24T10:00:00.000Z',
        after: {
          holdings: [{ code: '2454', qty: 5 }],
          tradeLogCount: 6,
          appendedTradeLogEntries: [{ code: '2454', action: '買進', qty: 5, price: 1200 }],
        },
      }),
      { filePath: auditFilePath }
    )

    for (const id of ['demoinsider', '9990']) {
      const entries = await readTradeAuditEntries({ portfolioId: id, limit: 50 })
      expect(entries, `reading as ${id} returned a partial trail`).toHaveLength(2)
      expect(new Set(entries.map((entry) => entry.portfolioId))).toEqual(
        new Set(['demoinsider', '9990'])
      )
    }
  })

  it('does not bleed the other portfolio in while widening the filter', async () => {
    const { appendTradeAuditEntry, readTradeAuditEntries } =
      await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })
    await appendTradeAuditEntry(
      createAuditPayload({ portfolioId: 'me', ts: '2026-04-24T11:00:00.000Z' }),
      { filePath: auditFilePath }
    )

    const entries = await readTradeAuditEntries({ portfolioId: '9990', limit: 50 })
    expect(entries.map((entry) => entry.portfolioId)).toEqual(['demoinsider'])
  })

  it('treats the identical confirm under either label as one event', async () => {
    const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-04.jsonl')

    const first = await appendTradeAuditEntry(createAuditPayload({ portfolioId: 'demoinsider' }), {
      filePath: auditFilePath,
    })
    const second = await appendTradeAuditEntry(createAuditPayload({ portfolioId: '9990' }), {
      filePath: auditFilePath,
    })

    expect(first.deduped).toBe(false)
    expect(second.deduped).toBe(true)
    expect(readJsonlLines(auditFilePath)).toHaveLength(1)
  })

  it('PD-83: returns summary.auditOnlySellCount across >80 audit batches for owner me and omits it for non-owner', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-lists-'))
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    try {
      const { mergeAndPersistPortfolioLists } =
        await import('../../api/_lib/portfolio-lists-store.js')
      const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
      const { default: handler } = await import('../../api/trade-audit.js')

      const inLogSell = {
        id: 1,
        loggedAt: '2026-12-01T01:00:00.000Z',
        date: '2026/12/01',
        time: '',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 1000,
        realized: 50000,
        qa: [],
      }
      await mergeAndPersistPortfolioLists({
        portfolioId: 'me',
        lists: {
          schemaVersion: 1,
          watchlist: [],
          watchlistDeleted: {},
          tradeLog: [inLogSell],
          theses: [],
        },
      })

      const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-12.jsonl')
      // 83 non-sell batches so total exceeds 80.
      for (let i = 0; i < 83; i += 1) {
        await appendTradeAuditEntry(
          createAuditPayload({
            portfolioId: 'me',
            ts: `2026-12-02T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
            action: 'trade.confirm',
            disclaimerAckedAt: `2026-12-02T00:00:00.000Z`,
            after: {
              holdings: [],
              tradeLogCount: i + 1,
              appendedTradeLogEntries: [
                {
                  loggedAt: `2026-12-02T00:00:${String(i % 60).padStart(2, '0')}.${String(i).padStart(3, '0')}Z`,
                  code: '2317',
                  action: '買進',
                  qty: 100,
                  price: 180 + i,
                  date: '2026/12/02',
                },
              ],
            },
          }),
          { filePath: auditFilePath }
        )
      }
      // 1 sell present in host tradeLog -> should NOT count as audit-only.
      await appendTradeAuditEntry(
        createAuditPayload({
          portfolioId: 'me',
          ts: '2026-12-01T01:00:01.000Z',
          after: { holdings: [], tradeLogCount: 1, appendedTradeLogEntries: [inLogSell] },
        }),
        { filePath: auditFilePath }
      )
      // 2 active sells ONLY in audit (with full date + time) -> MUST count as 2.
      for (const [idx, price, time] of [
        [1, 1010, '09:15'],
        [2, 1020, '09:20'],
      ]) {
        await appendTradeAuditEntry(
          createAuditPayload({
            portfolioId: 'me',
            ts: `2026-12-01T02:0${idx}:00.000Z`,
            after: {
              holdings: [],
              tradeLogCount: idx,
              appendedTradeLogEntries: [
                {
                  loggedAt: `2026-12-01T02:0${idx}:00.000Z`,
                  date: '2026/12/01',
                  time,
                  action: '賣出',
                  code: '2454',
                  qty: 500,
                  price,
                },
              ],
            },
          }),
          { filePath: auditFilePath }
        )
      }
      const meRes = createMockResponse()
      await handler(
        createRequest({
          method: 'GET',
          headers: { host: 'localhost:3002' },
          query: { portfolioId: 'me', limit: '81' },
        }),
        meRes
      )
      expect(meRes.statusCode).toBe(200)
      expect(meRes.payload.entries).toHaveLength(81)
      expect(meRes.payload.summary.auditOnlySellStatus).toBe('ready')
      expect(meRes.payload.summary.auditOnlySellCount).toBe(2)
      expect(meRes.payload.summary.auditOnlySellUnverifiableCount).toBe(0)

      const otherRes = createMockResponse()
      await handler(
        createRequest({
          method: 'GET',
          headers: { host: 'localhost:3002' },
          query: { portfolioId: '9990', limit: '81' },
        }),
        otherRes
      )
      expect(otherRes.statusCode).toBe(200)
      expect(otherRes.payload.summary).not.toHaveProperty('auditOnlySellCount')
    } finally {
      delete process.env.PD_STORAGE_LOCAL_ONLY
      delete process.env.STORAGE_LOCAL_DATA_DIR
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('M05: matches audit-only sells by id or full YYYY/MM/DD + HH:MM[:SS], and marks missing/ambiguous sells unverifiable', async () => {
    const { appendTradeAuditEntry, computeAuditOnlySellSummary } =
      await import('../../api/_lib/trade-audit.js')
    const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-12.jsonl')

    await appendTradeAuditEntry(
      createAuditPayload({
        portfolioId: 'me',
        ts: '2026-12-01T02:00:00.000Z',
        after: {
          holdings: [],
          tradeLogCount: 6,
          appendedTradeLogEntries: [
            // Matched by id even though time is omitted
            {
              id: 'sell-id-1',
              date: '2026/12/01',
              time: '',
              action: '賣出',
              code: '2330',
              qty: 1000,
              price: 1000,
            },
            // Different year same MM/DD (2025/12/01 vs tradeLog 2026/12/01) -> audit-only!
            {
              date: '2025/12/01',
              time: '09:30',
              action: '賣出',
              code: '2317',
              qty: 1000,
              price: 200,
            },
            // Same day different time (10:30 vs tradeLog 09:30) -> audit-only!
            {
              date: '2026/12/01',
              time: '10:30',
              action: '賣出',
              code: '2317',
              qty: 1000,
              price: 200,
            },
            // Missing year (12/01) -> unverifiable!
            {
              date: '12/01',
              time: '11:00',
              action: '賣出',
              code: '2454',
              qty: 500,
              price: 1200,
            },
            // Missing time ('') and no id -> unverifiable!
            {
              date: '2026/12/02',
              time: '',
              action: '賣出',
              code: '2454',
              qty: 500,
              price: 1200,
            },
            // Ambiguous duplicate in audit with no id matching one tradeLog row -> unverifiable
            {
              date: '2026/12/03',
              time: '13:00',
              action: '賣出',
              code: '2330',
              qty: 100,
              price: 980,
            },
            {
              date: '2026/12/03',
              time: '13:00',
              action: '賣出',
              code: '2330',
              qty: 100,
              price: 980,
            },
          ],
        },
      }),
      { filePath: auditFilePath }
    )

    const summary = await computeAuditOnlySellSummary({
      portfolioId: 'me',
      filePaths: [auditFilePath],
      tradeLog: [
        {
          id: 'sell-id-1',
          date: '2026/12/01',
          time: '',
          action: '賣出',
          code: '2330',
          qty: 1000,
          price: 1000,
        },
        {
          date: '2026/12/01',
          time: '09:30',
          action: '賣出',
          code: '2317',
          qty: 1000,
          price: 200,
        },
        {
          date: '2026/12/03',
          time: '13:00',
          action: '賣出',
          code: '2330',
          qty: 100,
          price: 980,
        },
      ],
    })

    expect(summary).toEqual({
      auditOnlySellCount: 2,
      auditOnlySellUnverifiableCount: 4,
    })
  })

  it('M05: reports summary.auditOnlySellStatus = unavailable and omits count when host lists read fails', async () => {
    vi.resetModules()
    vi.doMock('../../api/_lib/portfolio-lists-store.js', async (importOriginal) => {
      const actual = await importOriginal()
      return {
        ...actual,
        portfolioListsStore: {
          ...actual.portfolioListsStore,
          read: vi.fn().mockRejectedValue(new Error('disk offline')),
        },
      }
    })
    try {
      const { default: handler } = await import('../../api/trade-audit.js')
      const res = createMockResponse()
      await handler(
        createRequest({
          method: 'GET',
          headers: { host: 'localhost:3002' },
          query: { portfolioId: 'me', limit: '81' },
        }),
        res
      )
      expect(res.statusCode).toBe(200)
      expect(res.payload.summary.auditOnlySellStatus).toBe('unavailable')
      expect(res.payload.summary).not.toHaveProperty('auditOnlySellCount')
      expect(res.payload.summary).not.toHaveProperty('auditOnlySellUnverifiableCount')
    } finally {
      vi.doUnmock('../../api/_lib/portfolio-lists-store.js')
      vi.resetModules()
    }
  })

  it('O5: returns auditOnlySellStatus=unavailable when host portfolio-lists file does not exist (null), and ready when file exists with empty tradeLog', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-audit-o5-'))
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    try {
      const { appendTradeAuditEntry } = await import('../../api/_lib/trade-audit.js')
      const { mergeAndPersistPortfolioLists } =
        await import('../../api/_lib/portfolio-lists-store.js')
      const { default: handler } = await import('../../api/trade-audit.js')

      const auditFilePath = path.join(workspaceRoot, 'logs', 'trade-audit-2026-12.jsonl')
      await appendTradeAuditEntry(
        createAuditPayload({
          portfolioId: 'me',
          ts: '2026-12-26T04:00:00.000Z',
          after: {
            holdings: [],
            tradeLogCount: 1,
            appendedTradeLogEntries: [
              {
                date: '2026/12/26',
                time: '09:30',
                action: '賣出',
                code: '2330',
                qty: 1000,
                price: 950,
              },
            ],
          },
        }),
        { filePath: auditFilePath }
      )

      const missingRes = createMockResponse()
      await handler(
        createRequest({
          method: 'GET',
          headers: { host: 'localhost:3002' },
          query: { portfolioId: 'me', limit: '81' },
        }),
        missingRes
      )
      expect(missingRes.statusCode).toBe(200)
      expect(missingRes.payload.summary.auditOnlySellStatus).toBe('unavailable')
      expect(missingRes.payload.summary).not.toHaveProperty('auditOnlySellCount')
      expect(missingRes.payload.summary).not.toHaveProperty('auditOnlySellUnverifiableCount')

      // Now persist an actual empty lists file on disk -> count is legitimately 1.
      await mergeAndPersistPortfolioLists({
        portfolioId: 'me',
        lists: {
          schemaVersion: 1,
          watchlist: [],
          watchlistDeleted: {},
          tradeLog: [],
          theses: [],
        },
      })

      const emptyRes = createMockResponse()
      await handler(
        createRequest({
          method: 'GET',
          headers: { host: 'localhost:3002' },
          query: { portfolioId: 'me', limit: '81' },
        }),
        emptyRes
      )
      expect(emptyRes.statusCode).toBe(200)
      expect(emptyRes.payload.summary.auditOnlySellStatus).toBe('ready')
      expect(emptyRes.payload.summary.auditOnlySellCount).toBe(1)
    } finally {
      delete process.env.PD_STORAGE_LOCAL_ONLY
      delete process.env.STORAGE_LOCAL_DATA_DIR
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })
})

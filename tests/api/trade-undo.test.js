// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import brainHandler from '../../api/brain.js'
import portfolioListsHandler from '../../api/portfolio-lists.js'
import tradeAuditHandler from '../../api/trade-audit.js'
import tradeUndoHandler from '../../api/trade-undo.js'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'
import { resolvePortfolioListsDataDir } from '../../api/_lib/portfolio-lists-store.js'
import { executeHostTradeUndo } from '../../api/_lib/trade-undo-coordinator.js'
import { resolveTradeUndoOpsDataDir } from '../../api/_lib/trade-undo-ops-store.js'
import { EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'
import { readTradeAuditEntries } from '../../api/_lib/trade-audit.js'

const TEST_SECRET = 'test-trade-undo-secret-only'

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) {
      this.headers[name] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
    end(payload) {
      if (payload !== undefined) this.body = payload
      return this
    },
  }
}

function makeSignedCookie(claim) {
  const token = signAuthClaim(claim, { secret: TEST_SECRET })
  return `pf_auth_claim=${encodeURIComponent(token)}`
}

const ownerHeaders = () => ({ cookie: makeSignedCookie({ userId: 'xiaokui', role: 'user' }) })
const demoHeaders = () => ({
  cookie: makeSignedCookie({ userId: 'demoinsider-chairwoman', role: 'user' }),
})

async function callBrain(body, headers = ownerHeaders()) {
  const res = createMockRes()
  await brainHandler({ method: 'POST', headers, body }, res)
  return res
}

async function callLists(body, headers = ownerHeaders()) {
  const res = createMockRes()
  await portfolioListsHandler({ method: 'POST', headers, body }, res)
  return res
}

async function callAuditPost(body, headers = ownerHeaders()) {
  const res = createMockRes()
  await tradeAuditHandler({ method: 'POST', headers, body }, res)
  return res
}

async function callAuditGet(query, headers = ownerHeaders()) {
  const res = createMockRes()
  await tradeAuditHandler({ method: 'GET', headers, query }, res)
  return res
}

async function callUndoGet(query, headers = ownerHeaders()) {
  const res = createMockRes()
  await tradeUndoHandler({ method: 'GET', headers, query }, res)
  return res
}

async function callUndoPost(body, headers = ownerHeaders()) {
  const res = createMockRes()
  await tradeUndoHandler({ method: 'POST', headers, body }, res)
  return res
}

async function seedAppliedBatch({
  beforeHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
  afterHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 }],
  entries = [
    {
      id: 'tr-batch-1',
      date: '2026/12/20',
      time: '09:30',
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 1000,
      loggedAt: '2026-12-20T01:30:00.000Z',
      updatedAt: '2026-12-20T01:30:00.000Z',
    },
  ],
  skipAudit = false,
  previousTradeLog = [],
  disclaimerAckedAt = '2026-12-20T01:25:00.000Z',
  ts = '2026-12-20T01:30:05.000Z',
} = {}) {
  const loadedBefore = await callBrain({ action: 'load-holdings' })
  const saveRes = await callBrain({
    action: 'save-holdings',
    data: afterHoldings,
    expectedVersion: loadedBefore.body.version,
    confirmOverwrite: afterHoldings.length === 0,
    confirmEmpty: loadedBefore.body.holdings.length === 0,
  })
  expect(saveRes.statusCode).toBe(200)

  const listsRes = await callLists({
    portfolioId: 'me',
    lists: {
      ...EMPTY_PORTFOLIO_LISTS,
      tradeLog: [...entries, ...previousTradeLog],
    },
    first: previousTradeLog.length === 0,
  })
  expect(listsRes.statusCode).toBe(200)

  if (!skipAudit) {
    const auditRes = await callAuditPost({
      portfolioId: 'me',
      action: 'trade.confirm',
      ts,
      disclaimerAckedAt,
      before: { holdings: beforeHoldings, tradeLogCount: previousTradeLog.length },
      after: {
        holdings: afterHoldings,
        tradeLogCount: previousTradeLog.length + entries.length,
        appendedTradeLogEntries: entries,
      },
    })
    expect(auditRes.statusCode).toBe(200)
  }

  return {
    holdingsVersion: saveRes.body.version,
    listsVersion: listsRes.body.version,
    batchLoggedAt: entries[0]?.loggedAt,
  }
}

async function countUndoAuditEntries(portfolioId = 'me') {
  const entries = await readTradeAuditEntries({ portfolioId, limit: 240 })
  return entries.filter((entry) => entry.action === 'trade.undo')
}

describe('api/trade-undo host-coordinated atomic recovery', () => {
  let tempDir
  let prevEnv

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pd-trade-undo-test-'))
    prevEnv = {
      STORAGE_LOCAL_DATA_DIR: process.env.STORAGE_LOCAL_DATA_DIR,
      TRADE_AUDIT_LOG_DIR: process.env.TRADE_AUDIT_LOG_DIR,
      PD_STORAGE_LOCAL_ONLY: process.env.PD_STORAGE_LOCAL_ONLY,
      PORTFOLIO_AUTH_SECRET: process.env.PORTFOLIO_AUTH_SECRET,
      NODE_ENV: process.env.NODE_ENV,
      WORKSPACE_ROOT: process.env.WORKSPACE_ROOT,
    }
    process.env.STORAGE_LOCAL_DATA_DIR = tempDir
    process.env.TRADE_AUDIT_LOG_DIR = path.join(tempDir, 'logs')
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.PORTFOLIO_AUTH_SECRET = TEST_SECRET
    process.env.NODE_ENV = 'production'
    process.env.WORKSPACE_ROOT = tempDir
  })

  afterEach(async () => {
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates zero trade-undo-ops or cron-locks files when nobody presses undo', async () => {
    await seedAppliedBatch()
    await callBrain({ action: 'load-holdings' })
    await callAuditGet({ portfolioId: 'me', limit: '60' })
    expect(existsSync(resolveTradeUndoOpsDataDir())).toBe(false)
    const lockDir = path.join(tempDir, 'cron-locks')
    const lockFiles = existsSync(lockDir) ? await readdir(lockDir) : []
    expect(lockFiles.some((name) => name.includes('portfolio-undo'))).toBe(false)
  })

  it('enforces auth: 401 unauth, 403 wrong user / demoinsider, 404 unknown portfolio', async () => {
    const unauth = await callUndoGet({ action: 'preview', portfolioId: 'me' }, {})
    expect(unauth.statusCode).toBe(401)

    const wrongUser = await callUndoGet({ action: 'preview', portfolioId: 'me' }, demoHeaders())
    expect(wrongUser.statusCode).toBe(403)

    const demoPortfolio = await callUndoGet(
      { action: 'preview', portfolioId: 'demoinsider' },
      demoHeaders()
    )
    expect(demoPortfolio.statusCode).toBe(403)
    expect(demoPortfolio.body.code).toBe('host_undo_me_only')

    const unknown = await callUndoGet({ action: 'preview', portfolioId: 'nonexistent' })
    expect(unknown.statusCode).toBe(404)
  })

  it('recovers cleanly from crash at every step without duplicate audit lines or lost updates', async () => {
    const crashPoints = [
      'after-started',
      'after-backup',
      'after-holdings-write',
      'after-holdings-checkpoint',
      'after-lists-write',
      'after-lists-checkpoint',
      'after-audit-write',
      'before-complete',
    ]

    for (let i = 0; i < crashPoints.length; i += 1) {
      const point = crashPoints[i]
      const subDir = await mkdtemp(path.join(tempDir, `crash-${point}-`))
      process.env.STORAGE_LOCAL_DATA_DIR = subDir
      process.env.TRADE_AUDIT_LOG_DIR = path.join(subDir, 'logs')

      const seeded = await seedAppliedBatch({
        entries: [
          {
            id: `tr-crash-${i}`,
            date: '2026/12/20',
            time: '09:30',
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 1000,
            loggedAt: '2026-12-20T01:30:00.000Z',
            updatedAt: '2026-12-20T01:30:00.000Z',
          },
        ],
      })
      const opId = `op-crash-${String(i).padStart(2, '0')}-${point}`

      await expect(
        executeHostTradeUndo({
          portfolioId: 'me',
          batchLoggedAt: seeded.batchLoggedAt,
          operationId: opId,
          expectedHoldingsVersion: seeded.holdingsVersion,
          expectedListsVersion: seeded.listsVersion,
          hasExpectedHoldingsVersion: true,
          hasExpectedListsVersion: true,
          authenticatedUserId: 'xiaokui',
          now: new Date('2026-12-20T02:00:00.000Z'),
          failAtStep: point,
        })
      ).rejects.toThrow(`injected crash at ${point}`)

      // Trigger recovery on next read (alternate read surfaces across crash points).
      if (i % 3 === 0) {
        const readRes = await callBrain({ action: 'load-holdings' })
        expect(readRes.statusCode).toBe(200)
        expect(readRes.body.holdings[0].qty).toBe(1000)
        expect(readRes.body.holdings[0].cost).toBe(900)
      } else if (i % 3 === 1) {
        const listsRes = await callLists({ portfolioId: 'me', lists: EMPTY_PORTFOLIO_LISTS })
        expect(listsRes.statusCode).toBe(200)
        expect(listsRes.body.lists.tradeLog[0].undoneAt).toBe('2026-12-20T02:00:00.000Z')
      } else {
        const auditRes = await callAuditGet({ portfolioId: 'me', limit: '60' })
        expect(auditRes.statusCode).toBe(200)
      }

      // Verify all 3 stores converge consistently.
      const holdingsRes = await callBrain({ action: 'load-holdings' })
      expect(holdingsRes.body.holdings).toHaveLength(1)
      expect(holdingsRes.body.holdings[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })

      const listsData = JSON.parse(
        await readFile(path.join(resolvePortfolioListsDataDir(), 'me.json'), 'utf8')
      )
      expect(listsData.tradeLog).toHaveLength(1)
      expect(listsData.tradeLog[0].undoneAt).toBe('2026-12-20T02:00:00.000Z')

      const undoAudits = await countUndoAuditEntries('me')
      expect(undoAudits).toHaveLength(1)
      expect(undoAudits[0].after.operationId).toBe(opId)

      // Status query reports completed.
      const statusRes = await callUndoGet({
        action: 'status',
        portfolioId: 'me',
        operationId: opId,
      })
      expect(statusRes.statusCode).toBe(200)
      expect(statusRes.body.status).toBe('completed')
      expect(statusRes.body.replayed).toBe(true)
    }
  })

  it('blocks new writes when crashed undo encounters external holdings divergence', async () => {
    const seeded = await seedAppliedBatch()
    await expect(
      executeHostTradeUndo({
        portfolioId: 'me',
        batchLoggedAt: seeded.batchLoggedAt,
        operationId: 'op-blocked-diverge-01',
        expectedHoldingsVersion: seeded.holdingsVersion,
        expectedListsVersion: seeded.listsVersion,
        hasExpectedHoldingsVersion: true,
        hasExpectedListsVersion: true,
        authenticatedUserId: 'xiaokui',
        now: new Date('2026-12-20T02:00:00.000Z'),
        failAtStep: 'after-backup',
      })
    ).rejects.toThrow()

    // Simulate external corruption/overwrite of holdings.json while op is paused.
    const holdingsFile = path.join(tempDir, 'holdings.json')
    await writeFile(
      holdingsFile,
      JSON.stringify(
        [{ code: '2330', name: '台積電', qty: 9999, cost: 800, price: 1000 }],
        null,
        2
      ),
      'utf8'
    )

    const saveRes = await callBrain({
      action: 'save-holdings',
      data: [{ code: '2330', name: '台積電', qty: 500, cost: 900, price: 1000 }],
      expectedVersion: seeded.holdingsVersion,
    })
    expect(saveRes.statusCode).toBe(503)
    expect(saveRes.body.code).toBe('UNDO_RECOVERY_BLOCKED')

    const listsRes = await callLists({ portfolioId: 'me', lists: EMPTY_PORTFOLIO_LISTS })
    expect(listsRes.statusCode).toBe(503)
    expect(listsRes.body.code).toBe('undo_recovery_blocked')
  })

  it('allows only one winner when two clients execute simultaneously, and replays same operationId idempotently', async () => {
    const seeded = await seedAppliedBatch()

    const [a, b] = await Promise.all([
      callUndoPost({
        action: 'execute',
        portfolioId: 'me',
        batchLoggedAt: seeded.batchLoggedAt,
        operationId: 'op-concurrent-aaa-01',
        expectedHoldingsVersion: seeded.holdingsVersion,
        expectedListsVersion: seeded.listsVersion,
      }),
      callUndoPost({
        action: 'execute',
        portfolioId: 'me',
        batchLoggedAt: seeded.batchLoggedAt,
        operationId: 'op-concurrent-bbb-02',
        expectedHoldingsVersion: seeded.holdingsVersion,
        expectedListsVersion: seeded.listsVersion,
      }),
    ])

    const statuses = [a.statusCode, b.statusCode].sort()
    expect(statuses).toEqual([200, 409])

    const winner = a.statusCode === 200 ? a : b
    const winnerOpId = a.statusCode === 200 ? 'op-concurrent-aaa-01' : 'op-concurrent-bbb-02'

    // Replay same operationId -> returns same completed result, zero duplicate audit lines.
    const replay = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: seeded.batchLoggedAt,
      operationId: winnerOpId,
      expectedHoldingsVersion: seeded.holdingsVersion,
      expectedListsVersion: seeded.listsVersion,
    })
    expect(replay.statusCode).toBe(200)
    expect(replay.body.replayed).toBe(true)
    expect(replay.body.undoneAt).toBe(winner.body.undoneAt)
    expect(await countUndoAuditEntries('me')).toHaveLength(1)

    // Unknown operationId status query returns not_found honestly.
    const missingStatus = await callUndoGet({
      action: 'status',
      portfolioId: 'me',
      operationId: 'op-never-reached-host',
    })
    expect(missingStatus.statusCode).toBe(200)
    expect(missingStatus.body.status).toBe('not_found')

    // Stale tab attempting to save-holdings with old version is rejected with 409.
    const staleSave = await callBrain({
      action: 'save-holdings',
      data: [{ code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 }],
      expectedVersion: seeded.holdingsVersion,
    })
    expect(staleSave.statusCode).toBe(409)

    // Stale device syncing un-undone tradeLog with clock-skewed future updatedAt cannot overwrite undoneAt.
    const staleLists = await callLists({
      portfolioId: 'me',
      lists: {
        ...EMPTY_PORTFOLIO_LISTS,
        tradeLog: [
          {
            id: 'tr-batch-1',
            date: '2026/12/20',
            time: '09:30',
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 1000,
            price: 1000,
            loggedAt: '2026-12-20T01:30:00.000Z',
            updatedAt: '2099-01-01T00:00:00.000Z',
          },
        ],
      },
    })
    expect(staleLists.statusCode).toBe(200)
    expect(staleLists.body.lists.tradeLog[0].undoneAt).toBeTruthy()
  })

  it('rejects holdings_mismatch, missing audit, and duplicate holding codes without mutating anything', async () => {
    // 1. Holdings mismatch (cost edited after batch)
    const seeded = await seedAppliedBatch()
    await callBrain({
      action: 'save-holdings',
      data: [{ code: '2330', name: '台積電', qty: 2000, cost: 960, price: 1000 }],
      expectedVersion: seeded.holdingsVersion,
    })
    const afterEdit = await callBrain({ action: 'load-holdings' })
    const previewMismatch = await callUndoGet({ action: 'preview', portfolioId: 'me' })
    expect(previewMismatch.body.canUndo).toBe(false)
    expect(previewMismatch.body.code).toBe('holdings_mismatch')

    const execMismatch = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: seeded.batchLoggedAt,
      operationId: 'op-mismatch-reject-01',
      expectedHoldingsVersion: afterEdit.body.version,
      expectedListsVersion: seeded.listsVersion,
    })
    expect(execMismatch.statusCode).toBe(409)
    expect(execMismatch.body.code).toBe('holdings_mismatch')
    expect(await countUndoAuditEntries('me')).toHaveLength(0)

    // 2. Missing audit record
    const noAuditDir = await mkdtemp(path.join(tempDir, 'no-audit-'))
    process.env.STORAGE_LOCAL_DATA_DIR = noAuditDir
    process.env.TRADE_AUDIT_LOG_DIR = path.join(noAuditDir, 'logs')
    await mkdir(path.join(noAuditDir, 'logs'), { recursive: true })
    const noAuditSeed = await seedAppliedBatch({ skipAudit: true })
    const noAuditPreview = await callUndoGet({ action: 'preview', portfolioId: 'me' })
    expect(noAuditPreview.body.canUndo).toBe(false)
    expect(noAuditPreview.body.code).toBe('missing_audit')
    const noAuditExec = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: noAuditSeed.batchLoggedAt,
      operationId: 'op-no-audit-reject-01',
      expectedHoldingsVersion: noAuditSeed.holdingsVersion,
      expectedListsVersion: noAuditSeed.listsVersion,
    })
    expect(noAuditExec.statusCode).toBe(409)

    // 3. Duplicate stock-code holding rows
    const dupDir = await mkdtemp(path.join(tempDir, 'dup-code-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dupDir
    process.env.TRADE_AUDIT_LOG_DIR = path.join(dupDir, 'logs')
    const dupHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 },
      { code: '2330', name: '台積電', qty: 500, cost: 950, price: 1000 },
    ]
    await seedAppliedBatch({
      beforeHoldings: dupHoldings,
      afterHoldings: dupHoldings,
    })
    const dupPreview = await callUndoGet({ action: 'preview', portfolioId: 'me' })
    expect(dupPreview.body.canUndo).toBe(false)
    expect(dupPreview.body.code).toBe('duplicate_holding_code')
  })

  it('restores a sell-all batch completely and allows applying and undoing a subsequent batch', async () => {
    const before = [{ code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 200 }]
    const seeded = await seedAppliedBatch({
      beforeHoldings: before,
      afterHoldings: [],
      entries: [
        {
          id: 'sell-all-1',
          date: '2026/12/20',
          time: '10:00',
          action: '賣出',
          code: '2317',
          name: '鴻海',
          qty: 2000,
          price: 200,
          realized: 40000,
          loggedAt: '2026-12-20T02:00:00.000Z',
          updatedAt: '2026-12-20T02:00:00.000Z',
        },
      ],
    })

    const undoRes = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: seeded.batchLoggedAt,
      operationId: 'op-sell-all-undo-01',
      expectedHoldingsVersion: seeded.holdingsVersion,
      expectedListsVersion: seeded.listsVersion,
    })
    expect(undoRes.statusCode).toBe(200)
    expect(undoRes.body.holdings).toHaveLength(1)
    expect(undoRes.body.holdings[0]).toMatchObject({ code: '2317', qty: 2000, cost: 180 })
    expect(undoRes.body.holdings[0].pct).toBeCloseTo(((200 - 180) / 180) * 100, 5)

    // Apply a new batch after undo; it becomes the latest undoable batch.
    const nextHoldings = [{ code: '2317', name: '鴻海', qty: 3000, cost: 190, price: 210 }]
    const secondSeed = await seedAppliedBatch({
      beforeHoldings: undoRes.body.holdings,
      afterHoldings: nextHoldings,
      previousTradeLog: undoRes.body.lists.tradeLog,
      ts: '2026-12-21T02:00:05.000Z',
      disclaimerAckedAt: '2026-12-21T01:55:00.000Z',
      entries: [
        {
          id: 'buy-after-undo-1',
          date: '2026/12/21',
          time: '10:00',
          action: '買進',
          code: '2317',
          name: '鴻海',
          qty: 1000,
          price: 210,
          loggedAt: '2026-12-21T02:00:00.000Z',
          updatedAt: '2026-12-21T02:00:00.000Z',
        },
      ],
    })
    const preview2 = await callUndoGet({ action: 'preview', portfolioId: 'me' })
    expect(preview2.body.canUndo).toBe(true)
    expect(preview2.body.batchLoggedAt).toBe(secondSeed.batchLoggedAt)

    const undo2 = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: secondSeed.batchLoggedAt,
      operationId: 'op-second-batch-undo-02',
      expectedHoldingsVersion: secondSeed.holdingsVersion,
      expectedListsVersion: secondSeed.listsVersion,
    })
    expect(undo2.statusCode).toBe(200)
    expect(undo2.body.holdings[0]).toMatchObject({ code: '2317', qty: 2000, cost: 180 })
  })

  it('redacts all stock codes, names, qtys, and costs when aggregateOnly/insider-compressed is requested', async () => {
    const seeded = await seedAppliedBatch()
    const previewRes = await callUndoGet({
      action: 'preview',
      portfolioId: 'me',
      viewMode: 'insider-compressed',
    })
    expect(previewRes.statusCode).toBe(200)
    const previewJson = JSON.stringify(previewRes.body)
    expect(previewJson).not.toContain('2330')
    expect(previewJson).not.toContain('台積電')
    expect(previewJson).not.toContain('changes')
    expect(previewJson).not.toContain('"holdings"')
    expect(previewJson).not.toContain('"lists"')

    const execRes = await callUndoPost({
      action: 'execute',
      portfolioId: 'me',
      batchLoggedAt: seeded.batchLoggedAt,
      operationId: 'op-aggregate-only-01',
      expectedHoldingsVersion: seeded.holdingsVersion,
      expectedListsVersion: seeded.listsVersion,
      viewMode: 'insider-compressed',
      // Client attempts to sneak holdings — host ignores it completely.
      holdings: [{ code: '2454', qty: 999, cost: 1 }],
    })
    expect(execRes.statusCode).toBe(200)
    const execJson = JSON.stringify(execRes.body)
    expect(execJson).not.toContain('2330')
    expect(execJson).not.toContain('台積電')
    expect(execJson).not.toContain('2454')
    expect(execJson).not.toContain('changes')
    expect(execJson).not.toContain('"holdings"')

    const statusRes = await callUndoGet({
      action: 'status',
      portfolioId: 'me',
      operationId: 'op-aggregate-only-01',
      viewMode: 'insider-compressed',
    })
    expect(statusRes.statusCode).toBe(200)
    const statusJson = JSON.stringify(statusRes.body)
    expect(statusJson).not.toContain('2330')
    expect(statusJson).not.toContain('台積電')
    expect(statusJson).not.toContain('"holdings"')

    // Verify the host really restored 2330 (ignoring spoofed 2454)
    const actualHoldings = await callBrain({ action: 'load-holdings' })
    expect(actualHoldings.body.holdings[0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })
  })
})

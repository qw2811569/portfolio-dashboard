// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import handler from '../../api/portfolio-lists.js'
import {
  mergeAndPersistPortfolioLists,
  resolvePortfolioListsDataDir,
} from '../../api/_lib/portfolio-lists-store.js'
import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'
import { prepareRestoreListsPayload } from '../../src/lib/portfolioListsMerge.js'

const TEST_SECRET = 'test-portfolio-lists-secret-only'

function createMockRes() {
  const res = {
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
      this.body = payload
      return this
    },
  }
  return res
}

function makeSignedCookie(claim) {
  const token = signAuthClaim(claim, { secret: TEST_SECRET })
  return `pf_auth_claim=${encodeURIComponent(token)}`
}

function emptyLists() {
  return {
    schemaVersion: 1,
    watchlist: [],
    watchlistDeleted: {},
    tradeLog: [],
    theses: [],
  }
}

describe('api/portfolio-lists', () => {
  let tempDir
  let prevStorageDir
  let prevLocalOnly
  let prevSecret
  let prevNodeEnv

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pd-lists-test-'))
    prevStorageDir = process.env.STORAGE_LOCAL_DATA_DIR
    prevLocalOnly = process.env.PD_STORAGE_LOCAL_ONLY
    prevSecret = process.env.PORTFOLIO_AUTH_SECRET
    prevNodeEnv = process.env.NODE_ENV

    process.env.STORAGE_LOCAL_DATA_DIR = tempDir
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.PORTFOLIO_AUTH_SECRET = TEST_SECRET
    process.env.NODE_ENV = 'production'
  })

  afterEach(async () => {
    if (prevStorageDir === undefined) delete process.env.STORAGE_LOCAL_DATA_DIR
    else process.env.STORAGE_LOCAL_DATA_DIR = prevStorageDir
    if (prevLocalOnly === undefined) delete process.env.PD_STORAGE_LOCAL_ONLY
    else process.env.PD_STORAGE_LOCAL_ONLY = prevLocalOnly
    if (prevSecret === undefined) delete process.env.PORTFOLIO_AUTH_SECRET
    else process.env.PORTFOLIO_AUTH_SECRET = prevSecret
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = prevNodeEnv

    await rm(tempDir, { recursive: true, force: true })
  })

  it('B-T7: writes strictly inside resolveStorageLocalDataDir()/portfolio-lists', async () => {
    const req = {
      method: 'POST',
      headers: {
        cookie: makeSignedCookie({ userId: 'xiaokui', role: 'user' }),
      },
      body: {
        portfolioId: 'me',
        lists: {
          ...emptyLists(),
          watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
        },
        first: true,
      },
    }
    const res = createMockRes()
    await handler(req, res)

    expect(res.statusCode).toBe(200)
    const dir = resolvePortfolioListsDataDir()
    expect(dir).toBe(path.join(tempDir, 'portfolio-lists'))
    const files = await readdir(dir)
    expect(files).toContain('me.json')
    expect(files.some((f) => f.startsWith('backup-me-first-'))).toBe(true)
  })

  it('Test #5: empty POST leaves existing host file byte-for-byte identical', async () => {
    const initial = {
      ...emptyLists(),
      watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-24T01:00:00.000Z' }],
    }
    await mergeAndPersistPortfolioLists({ portfolioId: 'me', lists: initial, first: true })
    const filePath = path.join(resolvePortfolioListsDataDir(), 'me.json')
    const beforeBytes = await readFile(filePath, 'utf8')

    const result = await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: emptyLists(),
      first: false,
    })
    const afterBytes = await readFile(filePath, 'utf8')

    expect(result.changed).toBe(false)
    expect(afterBytes).toBe(beforeBytes)
  })

  it('Test #6: truncated JSON, empty file, null, [], {} all return 503 and leave file byte-identical', async () => {
    const dir = resolvePortfolioListsDataDir()
    await mkdir(dir, { recursive: true })
    const filePath = path.join(dir, 'me.json')
    const corruptPayloads = ['{"schemaVersion":1,"watch', '', 'null', '[]', '{}']

    for (const raw of corruptPayloads) {
      await writeFile(filePath, raw, 'utf8')
      const req = {
        method: 'POST',
        headers: { cookie: makeSignedCookie({ userId: 'xiaokui', role: 'user' }) },
        body: {
          portfolioId: 'me',
          lists: {
            ...emptyLists(),
            watchlist: [{ code: '9901', name: '假股', updatedAt: '2026-12-24T02:00:00.000Z' }],
          },
          first: false,
        },
      }
      const res = createMockRes()
      await handler(req, res)
      expect(res.statusCode).toBe(503)
      expect(await readFile(filePath, 'utf8')).toBe(raw)
    }
  })

  it('Test #7: 20 concurrent POSTs each carrying 1 distinct trade all return 200 and keep all 20 trades', async () => {
    const cookie = makeSignedCookie({ userId: 'xiaokui', role: 'user' })
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const res = createMockRes()
        return handler(
          {
            method: 'POST',
            headers: { cookie },
            body: {
              portfolioId: 'me',
              lists: {
                ...emptyLists(),
                tradeLog: [
                  {
                    id: `tr-${i + 1}`,
                    date: '2026-12-24',
                    time: `09:${String(i).padStart(2, '0')}`,
                    action: '買進',
                    code: '2330',
                    qty: 1000,
                    price: 900 + i,
                    loggedAt: `2026-12-24T01:${String(i).padStart(2, '0')}:00.000Z`,
                  },
                ],
              },
              first: false,
            },
          },
          res
        ).then(() => res)
      })
    )

    expect(responses.every((res) => res.statusCode === 200)).toBe(true)
    const persisted = JSON.parse(
      await readFile(path.join(resolvePortfolioListsDataDir(), 'me.json'), 'utf8')
    )
    expect(persisted.tradeLog).toHaveLength(20)
  })

  it('Test #13: enforces 401 unauth, 403 demoinsider, 404 unknown portfolio, and logs counts only', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const unauthRes = createMockRes()
      await handler(
        { method: 'POST', headers: {}, body: { portfolioId: 'me', lists: emptyLists() } },
        unauthRes
      )
      expect(unauthRes.statusCode).toBe(401)

      const otherUserRes = createMockRes()
      await handler(
        {
          method: 'POST',
          headers: { cookie: makeSignedCookie({ userId: 'demoinsider-chairwoman', role: 'user' }) },
          body: { portfolioId: 'me', lists: emptyLists() },
        },
        otherUserRes
      )
      expect(otherUserRes.statusCode).toBe(403)

      const demoPortfolioRes = createMockRes()
      await handler(
        {
          method: 'POST',
          headers: { cookie: makeSignedCookie({ userId: 'demoinsider-chairwoman', role: 'user' }) },
          body: { portfolioId: 'demoinsider', lists: emptyLists() },
        },
        demoPortfolioRes
      )
      expect(demoPortfolioRes.statusCode).toBe(403)

      const unknownRes = createMockRes()
      await handler(
        {
          method: 'POST',
          headers: { cookie: makeSignedCookie({ userId: 'xiaokui', role: 'user' }) },
          body: { portfolioId: 'nonexistent', lists: emptyLists() },
        },
        unknownRes
      )
      expect(unknownRes.statusCode).toBe(404)

      const ownerRes = createMockRes()
      await handler(
        {
          method: 'POST',
          headers: { cookie: makeSignedCookie({ userId: 'xiaokui', role: 'user' }) },
          body: {
            portfolioId: 'me',
            lists: {
              ...emptyLists(),
              watchlist: [
                {
                  code: '9901',
                  name: 'SECRET_NAME',
                  note: 'SECRET_NOTE_TEXT',
                  updatedAt: '2026-12-24T01:00:00.000Z',
                },
              ],
            },
          },
        },
        ownerRes
      )
      expect(ownerRes.statusCode).toBe(200)

      const loggedText = JSON.stringify(infoSpy.mock.calls)
      expect(loggedText).not.toContain('9901')
      expect(loggedText).not.toContain('SECRET_NAME')
      expect(loggedText).not.toContain('SECRET_NOTE_TEXT')
    } finally {
      infoSpy.mockRestore()
    }
  })

  it('B-T5: restore rehearsal recovers deleted watchlist and overwritten thesis across two clients syncing twice', async () => {
    const day1 = {
      ...emptyLists(),
      watchlist: [{ code: '9901', name: '假股一', updatedAt: '2026-12-20T01:00:00.000Z' }],
      theses: [
        {
          id: 't1',
          stockId: '9901',
          reason: '原本理由',
          updatedAt: '2026-12-20T01:00:00.000Z',
        },
      ],
    }
    await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: day1,
      first: true,
      now: new Date('2026-12-20T02:00:00.000Z'),
    })

    const badState = {
      ...emptyLists(),
      watchlist: [],
      watchlistDeleted: { 9901: '2026-12-24T01:00:00.000Z' },
      theses: [
        {
          id: 't1',
          stockId: '9901',
          reason: '改壞了',
          updatedAt: '2026-12-24T02:00:00.000Z',
        },
      ],
    }
    const afterBad = await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: badState,
      first: false,
      now: new Date('2026-12-24T02:00:00.000Z'),
    })
    expect(afterBad.lists.watchlist).toHaveLength(0)

    const dir = resolvePortfolioListsDataDir()
    const files = await readdir(dir)
    const dailyBackupName = files.find((f) => f.startsWith('backup-me-daily-2026-12-24'))
    expect(dailyBackupName).toBeDefined()
    const backup = JSON.parse(await readFile(path.join(dir, dailyBackupName), 'utf8'))

    const restorePatch = prepareRestoreListsPayload(
      backup,
      afterBad.lists,
      Date.parse('2026-12-24T03:00:00.000Z')
    )
    const restored = await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: restorePatch,
      first: false,
      now: new Date('2026-12-24T03:00:00.000Z'),
    })
    expect(restored.lists.watchlist.map((r) => r.code)).toEqual(['9901'])
    expect(restored.lists.theses[0].reason).toBe('原本理由')

    // Two clients carrying stale pre-restore state sync twice each; restore sticks.
    let clientA = badState
    let clientB = badState
    for (let round = 0; round < 2; round += 1) {
      clientA = (
        await mergeAndPersistPortfolioLists({ portfolioId: 'me', lists: clientA, first: false })
      ).lists
      clientB = (
        await mergeAndPersistPortfolioLists({ portfolioId: 'me', lists: clientB, first: false })
      ).lists
    }
    expect(clientA.watchlist.map((r) => r.code)).toEqual(['9901'])
    expect(clientB.watchlist.map((r) => r.code)).toEqual(['9901'])
    expect(clientA.theses[0].reason).toBe('原本理由')
    expect(clientB.theses[0].reason).toBe('原本理由')
  })

  it('B-fix-3 #6.3: writes daily pre-write backup only once per Taipei calendar day', async () => {
    await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: {
        ...emptyLists(),
        watchlist: [{ code: '2330', name: '台積電', updatedAt: '2026-12-23T01:00:00.000Z' }],
      },
      first: true,
      now: new Date('2026-12-23T02:00:00.000Z'),
    })

    // First write on 2026-12-24 creates daily backup containing only 2330.
    await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: {
        ...emptyLists(),
        watchlist: [{ code: '2317', name: '鴻海', updatedAt: '2026-12-24T01:00:00.000Z' }],
      },
      first: false,
      now: new Date('2026-12-24T02:00:00.000Z'),
    })

    // Second write on 2026-12-24 must NOT overwrite the existing daily backup.
    await mergeAndPersistPortfolioLists({
      portfolioId: 'me',
      lists: {
        ...emptyLists(),
        watchlist: [{ code: '2454', name: '聯發科', updatedAt: '2026-12-24T03:00:00.000Z' }],
      },
      first: false,
      now: new Date('2026-12-24T04:00:00.000Z'),
    })

    const backupPath = path.join(resolvePortfolioListsDataDir(), 'backup-me-daily-2026-12-24.json')
    const dailyBackup = JSON.parse(await readFile(backupPath, 'utf8'))
    expect(dailyBackup.watchlist.map((r) => r.code)).toEqual(['2330'])
  })
})

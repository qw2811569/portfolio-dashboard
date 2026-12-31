// @vitest-environment node
// End-to-end two-device conflict tests using real api/brain.js and api/portfolio-lists.js
// backed by an isolated temp dir, plus real holdingsSync, portfolioListsSync, and tradeApply.
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const START = [{ code: '2330', name: '台積電', qty: 2000, cost: 900, price: 980 }]
const TWO_STOCK_START = [
  { code: '2330', name: '台積電', qty: 2000, cost: 900, price: 980 },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 195 },
]

let brain, lists, sign, tempDir

const memoryStorage = () => {
  const m = new Map()
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  }
}

function setStorage(value) {
  globalThis.window ??= { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} }
  for (const target of [globalThis, globalThis.window].filter(Boolean))
    Object.defineProperty(target, 'localStorage', { configurable: true, writable: true, value })
}

async function callHost(url, init) {
  const handler = String(url).includes('portfolio-lists')
    ? lists
    : String(url).includes('brain')
      ? brain
      : null
  if (!handler) return { ok: true, status: 200, json: async () => ({ ok: true }) }
  const res = {
    statusCode: 200,
    setHeader() {},
    status(c) {
      this.statusCode = c
      return this
    },
    json(b) {
      this.body = b
      return this
    },
    end(b) {
      this.body = b
      return this
    },
  }
  const token = sign(
    { userId: 'xiaokui', role: 'user' },
    { secret: process.env.PORTFOLIO_AUTH_SECRET }
  )
  await handler(
    {
      method: init.method,
      query: {},
      headers: {
        cookie: `pf_auth_claim=${encodeURIComponent(token)}`,
        host: 'localhost',
        'content-type': 'application/json',
      },
      body: JSON.parse(init.body),
    },
    res
  )
  return {
    ok: res.statusCode < 400,
    status: res.statusCode,
    json: async () => JSON.parse(JSON.stringify(res.body)),
  }
}

async function makeDevice(name, existingStorage = null) {
  vi.resetModules()
  const d = { name, online: true, calls: [], storage: existingStorage ?? memoryStorage() }
  d.fetch = async (url, init) => {
    if (!d.online) throw new TypeError('Failed to fetch')
    const r = await callHost(url, init)
    d.calls.push(`${String(url).split('/').pop()}:${r.status}`)
    return r
  }
  d.sync = await import('../../src/lib/holdingsSync.js')
  d.listsSync = await import('../../src/lib/portfolioListsSync.js')
  d.local = await import('../../src/lib/portfolioListsLocal.js')
  d.trade = await import('../../src/lib/tradeApply.js')
  d.use = async (fn) => {
    setStorage(d.storage)
    globalThis.fetch = d.fetch
    return fn()
  }
  d.key = d.sync.getHoldingsStorageKey('me')
  d.holdings = () => JSON.parse(d.storage.getItem(d.key) || '[]')
  d.log = () => d.local.readMeLists().tradeLog
  d.open = ({
    syncListsFirst = false,
    skipListsSyncAfter = false,
    runAutoSave = false,
    fetchImpl = d.fetch,
  } = {}) =>
    d.use(async () => {
      if (syncListsFirst) {
        await d.listsSync.syncMePortfolioListsOnce({ fetchImpl })
      }
      const cloud = await d.sync.fetchCloudHoldingsSnapshot({ fetchImpl })
      const has = d.sync.hasStoredHoldingsKey('me')
      const tradeLog = d.log()
      const a = d.sync.arbitrateHoldingsBootstrap({
        localHoldings: has ? d.holdings() : [],
        cloudHoldings: cloud.holdings,
        cloudVersion: cloud.version,
        cloudAvailable: true,
        localKeyExists: has,
        localIsSeedFallback: false,
        syncMeta: d.sync.readHoldingsSyncMeta('me'),
        tradeReceipts: cloud.tradeReceipts,
        tradeLog,
        now: '2026-12-30T02:10:00.000Z',
      })
      if (a.shouldAdoptCloud) {
        d.storage.setItem(d.key, JSON.stringify(cloud.holdings))
      }
      if (a.releasedTradeBatches?.length) {
        d.sync.releaseUnsavedTradeBatches('me', a.releasedTradeBatches)
      }
      if (a.shouldWriteMeta) d.sync.writeHoldingsSyncMeta('me', a.nextMeta)
      if (runAutoSave && a.canAutoSave) {
        await d.sync.saveVersionedHoldings({
          portfolioId: 'me',
          holdings: d.holdings(),
          tradeLog,
          fetchImpl,
        })
      }
      if (!skipListsSyncAfter) {
        await d.listsSync.syncMePortfolioListsOnce({ fetchImpl })
      }
      return a.decision
    })
  d.syncLists = (fetchImpl = d.fetch) =>
    d.use(() => d.listsSync.syncMePortfolioListsOnce({ fetchImpl }))
  d.tradeCode = (code, name, action, qty, price, at) =>
    d.use(async () => {
      await d.trade.persistTradeApply({
        portfolioId: 'me',
        holdings: d.holdings(),
        tradeLog: d.log(),
        trades: [{ date: '2026/12/30', code, name, action, qty, price }],
        tradeDate: '2026/12/30',
        now: new Date(at),
        disclaimerAckedAt: at,
      })
    })
  d.sellCode = (code, name, qty, price, at) => d.tradeCode(code, name, '賣出', qty, price, at)
  d.sell = (qty, price, at) => d.tradeCode('2330', '台積電', '賣出', qty, price, at)
  d.buy = (qty, price, at) => d.tradeCode('2330', '台積電', '買進', qty, price, at)
  d.saveWithFetch = (fetchImpl = d.fetch, extra = {}) =>
    d.use(async () => {
      const r = await d.sync.saveVersionedHoldings({
        portfolioId: 'me',
        holdings: d.holdings(),
        fetchImpl,
        tradeLog: d.log(),
        ...extra,
      })
      if (r?.status === 'saved' || r?.status === 'clean') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'saved')
      } else if (r?.status === 'conflict') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'blocked')
      } else if (r?.status !== 'superseded') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'failed')
      }
      return r
    })
  d.save = () =>
    d.use(async () => {
      const r = await d.sync.saveVersionedHoldings({
        portfolioId: 'me',
        holdings: d.holdings(),
        fetchImpl: d.fetch,
        tradeLog: d.log(),
      })
      if (r?.status === 'saved' || r?.status === 'clean') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'saved')
      } else if (r?.status === 'conflict') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'blocked')
      } else if (r?.status !== 'superseded') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'failed')
      }
      await d.listsSync.syncMePortfolioListsOnce({ fetchImpl: d.fetch })
      return r.status
    })
  d.setHoldings = (rows) => d.storage.setItem(d.key, JSON.stringify(rows))
  return d
}

async function resetTempDir(prefix = 'gap-') {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = await mkdtemp(path.join(os.tmpdir(), prefix))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
}

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'gap-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('PORTFOLIO_AUTH_SECRET', 'test-only')
  vi.stubEnv('NODE_ENV', 'production')
  brain = (await import('../../api/brain.js')).default
  lists = (await import('../../api/portfolio-lists.js')).default
  sign = (await import('../../api/_lib/portfolio-policy.js')).signAuthClaim
})

afterEach(async () => {
  vi.unstubAllEnvs()
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

async function seedHost(holdings = START) {
  const seed = await callHost('/api/brain', {
    method: 'POST',
    body: JSON.stringify({ action: 'save-holdings', data: holdings, expectedVersion: null }),
  })
  expect(seed.status).toBe(200)
}

async function runSameOrDiff(phoneQty) {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(phoneQty, 980, '2026-12-30T02:00:00.000Z')
  expect(phone.holdings()[0].qty).toBe(2000 - phoneQty)
  expect(await phone.use(() => phone.log().length)).toBe(1)
  expect(await phone.save()).toBe('deferred')

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(pc.holdings()[0].qty).toBe(1500)
  expect(await pc.save()).toBe('saved')

  phone.online = true
  phone.calls.length = 0
  const phoneSave = await phone.save()
  const phoneConflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  const phoneReopen = await phone.open({ syncListsFirst: true })
  const pcReopen = await pc.open()
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  setStorage(pc.storage)
  const pcLog = pc.log()
  return {
    phone,
    pc,
    phoneSave,
    phoneConflict,
    phoneReopen,
    pcReopen,
    pcConflict: pc.sync.readHoldingsSyncMeta('me', pc.storage)?.conflict ?? null,
    tradeCount: pcLog.length,
    totalSold: pcLog.reduce((n, t) => n + t.qty, 0),
    hostQty: host.holdings[0].qty,
  }
}

it('兩台各賣 500：409 之後停下來跳 same-holdings-trades 衝突，不自動改股數，重開仍保留', async () => {
  const o = await runSameOrDiff(500)
  expect(o.phoneSave).toBe('conflict')
  expect(o.phoneConflict).toMatchObject({
    kind: 'same-holdings-trades',
    localTrades: [{ date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 }],
  })
  expect(o.phoneReopen).toBe('conflict')
  expect(o.phone.sync.readHoldingsSyncMeta('me', o.phone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
  expect(o.pcReopen).toBe('metadata-only')
  expect(o.pcConflict).toBeNull()
  expect(o.tradeCount).toBe(2)
  expect(o.totalSold).toBe(1000)
  expect(o.hostQty).toBe(1500)
})

it('對照：手機賣 300、電腦賣 500，仍跳 concurrent 衝突', async () => {
  const o = await runSameOrDiff(300)
  expect(o.phoneSave).toBe('conflict')
  expect(o.phoneConflict?.kind).toBe('concurrent')
})

it('bootstrap 路徑：兩台都重開（先同步日誌或先比對持股），都會跳 same-holdings-trades 衝突', async () => {
  for (const syncListsFirst of [false, true]) {
    await resetTempDir('gap-boot-')
    await seedHost()
    const pc = await makeDevice('電腦')
    const phone = await makeDevice('手機')
    expect(await pc.open()).toBe('adopt-cloud')
    expect(await phone.open()).toBe('adopt-cloud')

    phone.online = false
    await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
    await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
    expect(await pc.save()).toBe('saved')

    const reloadedPhone = await makeDevice('手機重開', phone.storage)
    const decision = await reloadedPhone.open({ syncListsFirst })
    expect(decision).toBe('conflict')
    expect(
      reloadedPhone.sync.readHoldingsSyncMeta('me', reloadedPhone.storage)?.conflict
    ).toMatchObject({
      kind: 'same-holdings-trades',
      localTrades: [{ code: '2330', action: '賣出', qty: 500 }],
      remoteTrades: [],
    })
  }
})

it('斷線中重新整理：未存成交批次留在 localStorage，連回來照樣偵測', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  const metaBeforeReload = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(metaBeforeReload?.unsavedTradeBatches).toEqual(['2026-12-30T02:00:00.000Z'])

  const reloadedPhone = await makeDevice('手機斷線重開', phone.storage)
  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  reloadedPhone.online = true
  expect(await reloadedPhone.save()).toBe('conflict')
  expect(reloadedPhone.sync.readHoldingsSyncMeta('me', reloadedPhone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('斷線中連記兩批成交（賣 200 再賣 300）：兩批都留在 localTrades', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  await phone.sell(300, 985, '2026-12-30T02:01:00.000Z')
  const meta = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(meta?.unsavedTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
    '2026-12-30T02:01:00.000Z',
  ])

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  await phone.syncLists()
  expect(await phone.save()).toBe('conflict')
  const conflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(conflict?.kind).toBe('same-holdings-trades')
  expect(conflict?.localTrades).toHaveLength(2)
  expect(conflict?.localTrades.map((t) => t.qty).sort((a, b) => a - b)).toEqual([200, 300])
  // Seeded host version has no receipt entry, so remoteTrades stays [] per spec (no guessing).
  expect(conflict?.remoteTrades).toEqual([])
})

it('按「我對過了」：先確認再改持股會順利存成 v3；先改持股再確認會回 needsSave 並用 CAS 保護', async () => {
  const f2 = await runSameOrDiff(500)
  const ack2 = await f2.phone.use(() =>
    f2.phone.sync.acknowledgeSameHoldingsConflict({
      portfolioId: 'me',
      holdings: f2.phone.holdings(),
    })
  )
  expect(ack2.status).toBe('acknowledged')
  expect(ack2.needsSave).toBe(false)
  expect(ack2.meta?.conflict).toBeNull()
  expect(ack2.meta?.unsavedTradeBatches).toBeUndefined()

  f2.phone.setHoldings([{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 980 }])
  expect(await f2.phone.save()).toBe('saved')

  await resetTempDir('gap-ack-')
  const f1 = await runSameOrDiff(500)
  f1.phone.setHoldings([{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 980 }])
  const ack1 = await f1.phone.use(() =>
    f1.phone.sync.acknowledgeSameHoldingsConflict({
      portfolioId: 'me',
      holdings: f1.phone.holdings(),
    })
  )
  expect(ack1.status).toBe('acknowledged')
  expect(ack1.needsSave).toBe(true)
  expect(ack1.meta?.conflict).toBeNull()
  expect(await f1.phone.save()).toBe('saved')
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings[0].qty).toBe(1000)
})

it('不誤報 1：自己存上去了只是回應斷在半路，重送與重開都照舊安靜', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')

  let dropped = false
  const flakyFetch = async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped after write')
    }
    return res
  }
  const firstAttempt = await phone.saveWithFetch(flakyFetch)
  expect(firstAttempt.status).toBe('deferred')

  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 2：兩台都沒有記新成交，只是價格或其他欄位更新，照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  const pcRows = pc.holdings().map((row) => ({ ...row, price: 1005 }))
  pc.setHoldings(pcRows)
  expect(await pc.save()).toBe('saved')

  const phoneRows = phone.holdings().map((row) => ({ ...row, price: 1010 }))
  phone.setHoldings(phoneRows)
  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 3：只有這台記了成交、別台沒有，照舊安靜', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')

  phone.online = true
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toBeUndefined()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 4：別台記的成交這台早就收到也算進持股了，再記自己的成交（含 409 回應斷線重送）照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  expect(await phone.open()).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  expect(await phone.use(() => phone.log().length)).toBe(1)

  await phone.sell(200, 980, '2026-12-30T02:05:00.000Z')
  let dropped = false
  const flakyFetch = async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped after write')
    }
    return res
  }
  const firstAttempt = await phone.saveWithFetch(flakyFetch)
  expect(firstAttempt.status).toBe('deferred')

  phone.calls.length = 0
  expect(await phone.save()).toBe('clean')
  expect(phone.calls).toContain('brain:409')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 5：舊版紀錄沒有新欄位照舊安靜，且新紀錄與舊版 schemaVersion 1 相容', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  const legacyMeta = {
    schemaVersion: 1,
    baseVersion: phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseVersion,
    baseFingerprint: phone.sync.stableHashHoldingsForCloudSync(START),
    pendingFingerprint: null,
    dirty: true,
    conflict: null,
  }
  phone.storage.setItem('pf-me-holdings-sync-v1', JSON.stringify(legacyMeta))
  phone.online = true

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()

  const legacySourceRaw = execFileSync('git', ['show', '949ea064:src/lib/holdingsSync.js'], {
    encoding: 'utf8',
  })
  const repoRoot = process.cwd()
  const rewrittenSource = legacySourceRaw
    .replace(
      "'../constants.js'",
      `'${pathToFileURL(path.join(repoRoot, 'src/constants.js')).href}'`
    )
    .replace(
      "'./apiEndpoints.js'",
      `'${pathToFileURL(path.join(repoRoot, 'src/lib/apiEndpoints.js')).href}'`
    )
    .replace(
      "'./numericUtils.js'",
      `'${pathToFileURL(path.join(repoRoot, 'src/lib/numericUtils.js')).href}'`
    )
    .replace(
      "'./targetProvenance.js'",
      `'${pathToFileURL(path.join(repoRoot, 'src/lib/targetProvenance.js')).href}'`
    )
  const legacyModulePath = path.join(tempDir, 'legacy-holdingsSync.mjs')
  await writeFile(legacyModulePath, rewrittenSource, 'utf8')
  const legacyModule = await import(pathToFileURL(legacyModulePath).href)

  const newDirtyMeta = {
    schemaVersion: 1,
    baseVersion: 'v1',
    baseFingerprint: '[]',
    pendingFingerprint: null,
    dirty: true,
    conflict: {
      kind: 'same-holdings-trades',
      cloudVersion: 'v2',
      cloudFingerprint: '[]',
      localTradeBatches: ['2026-12-30T02:00:00.000Z'],
      remoteTradeBatches: ['2026-12-30T02:05:00.000Z'],
    },
    unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
  }
  expect(legacyModule.normalizeHoldingsSyncMeta(newDirtyMeta)).toEqual({
    schemaVersion: 1,
    baseVersion: 'v1',
    baseFingerprint: '[]',
    pendingFingerprint: null,
    dirty: true,
    conflict: null,
  })
})

it('Fix-1 #1a：分頁一直開著，focus 只拉了別台日誌（持股仍停在舊的 2,000），再賣 500 必須跳衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)
  expect(phone.holdings()[0].qty).toBe(2000)

  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await phone.save()).toBe('conflict')
  const conflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(conflict).toMatchObject({
    kind: 'same-holdings-trades',
    localTrades: [{ date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 }],
    remoteTrades: [],
  })
})

it('Fix-1 #1b：打開時採用主機持股（已含電腦那筆），日誌晚一點才到；再賣 500 回應斷線重送照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)

  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  let dropped = false
  const flakyFetch = async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped after write')
    }
    return res
  }
  const firstAttempt = await phone.saveWithFetch(flakyFetch)
  expect(firstAttempt.status).toBe('deferred')

  phone.calls.length = 0
  expect(await phone.save()).toBe('clean')
  expect(phone.calls).toContain('brain:409')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
})

it('Fix-1 #1c：同一個分頁連續記三批且中間都存成功，未存清單逐批清乾淨，全程安靜', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toBeUndefined()

  await phone.sell(200, 982, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toBeUndefined()

  await phone.sell(200, 985, '2026-12-30T02:02:00.000Z')
  let dropped = false
  const flakyFetch = async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped after write')
    }
    return res
  }
  const attempt = await phone.saveWithFetch(flakyFetch)
  expect(attempt.status).toBe('deferred')
  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toBeUndefined()
})

it('Fix-1 #1d：打開時先斷線（尚未對齊持股），後來只同步到日誌（含電腦賣 500），手機再賣 500 必須跳衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  const offlinePhone = await makeDevice('手機離線重開', phone.storage)
  offlinePhone.online = false
  await offlinePhone.use(async () => {
    await expect(
      offlinePhone.sync.fetchCloudHoldingsSnapshot({ fetchImpl: offlinePhone.fetch })
    ).rejects.toThrow()
  })

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  offlinePhone.online = true
  await offlinePhone.syncLists()
  expect(await offlinePhone.use(() => offlinePhone.log().length)).toBe(1)
  expect(offlinePhone.holdings()[0].qty).toBe(2000)

  await offlinePhone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await offlinePhone.save()).toBe('conflict')
  expect(offlinePhone.sync.readHoldingsSyncMeta('me', offlinePhone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('Fix-1 #2a：斷線連記兩批（賣甲 500、賣乙 100），電腦也賣甲 500 存好；手機連回來不可當成回應斷線蓋過去', async () => {
  await seedHost(TWO_STOCK_START)
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sellCode('2330', '台積電', 500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')
  await phone.sellCode('2317', '鴻海', 100, 195, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('deferred')

  await pc.sellCode('2330', '台積電', 500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  phone.calls.length = 0
  expect(await phone.save()).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe('concurrent')
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings.find((r) => r.code === '2330')?.qty).toBe(1500)
  expect(host.holdings.find((r) => r.code === '2317')?.qty).toBe(2000)
})

it('Fix-3 #2b：409 判斷不再依賴日誌同步，即使 portfolio-lists 503 也立即跳 concurrent 衝突', async () => {
  await seedHost(TWO_STOCK_START)
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sellCode('2330', '台積電', 500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')
  await phone.sellCode('2317', '鴻海', 100, 195, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('deferred')

  await pc.sellCode('2330', '台積電', 500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  const listsDownFetch = async (url, init) => {
    if (String(url).includes('portfolio-lists')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    return callHost(url, init)
  }
  const result = await phone.saveWithFetch(listsDownFetch)
  expect(result.status).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe('concurrent')
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings.find((r) => r.code === '2330')?.qty).toBe(1500)
  expect(host.holdings.find((r) => r.code === '2317')?.qty).toBe(2000)
})

it('Fix-1 #2c：真的回應斷掉（主機收據有記），仍會自動重送成功', async () => {
  await seedHost(TWO_STOCK_START)
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  await phone.sellCode('2330', '台積電', 500, 980, '2026-12-30T02:00:00.000Z')
  let dropped = false
  const flakyFetch = async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped after write')
    }
    return res
  }
  const first = await phone.saveWithFetch(flakyFetch)
  expect(first.status).toBe('deferred')

  await phone.sellCode('2317', '鴻海', 100, 195, '2026-12-30T02:01:00.000Z')
  phone.calls.length = 0
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings.find((r) => r.code === '2330')?.qty).toBe(1500)
  expect(host.holdings.find((r) => r.code === '2317')?.qty).toBe(1900)
})

it('Fix-2 M1a：持股成功但日誌失敗、中間別台成交、日誌才成功，手機再賣 500 必須跳 same-holdings-trades 衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)
  expect(phone.holdings()[0].qty).toBe(2000)

  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await phone.save()).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('Fix-2 M1b：同 M1a 情況下手機連賣 500 再賣 100（1400），重送不可蓋掉主機', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  await phone.syncLists()
  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  const first = await phone.saveWithFetch(async (url, init) => {
    if (String(url).includes('brain')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    return callHost(url, init)
  })
  expect(first.status).toBe('deferred')

  await phone.sell(100, 985, '2026-12-30T02:06:00.000Z')
  expect(await phone.save()).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe('concurrent')
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings[0].qty).toBe(1500)
})

it('Fix-2 M2a：斷線恢復後只同步日誌（不手動呼叫 save），會自動重送一次並跳出 same-holdings-trades 衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  let recoverySaveCalls = 0
  let trackingRecovery = false
  let listsSyncLoadHoldingsCalls = 0
  phone.use(() =>
    phone.sync.registerHoldingsCloudSaveRuntime('me', {
      isCloudEnabled: () => true,
      retry: () =>
        phone.use(() =>
          phone.sync.saveVersionedHoldings({
            portfolioId: 'me',
            holdings: phone.holdings(),
            tradeLog: phone.log(),
            fetchImpl: async (url, init) => {
              const body = init?.body ? JSON.parse(init.body) : {}
              if (
                trackingRecovery &&
                String(url).includes('brain') &&
                body.action === 'save-holdings'
              ) {
                recoverySaveCalls += 1
              }
              return callHost(url, init)
            },
          })
        ),
    })
  )

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  trackingRecovery = true
  await phone.syncLists(async (url, init) => {
    if (String(url).includes('brain')) {
      listsSyncLoadHoldingsCalls += 1
    }
    return callHost(url, init)
  })
  await vi.waitFor(() => {
    expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
      'same-holdings-trades'
    )
  })
  expect(listsSyncLoadHoldingsCalls).toBe(0)
  expect(recoverySaveCalls).toBe(1)
})

it('Fix-3 M1：電腦日誌先到、持股晚到（三條路徑：409、重開、再多賣 100）', async () => {
  for (const mode of ['409', 'bootstrap', 'extra-sell']) {
    await resetTempDir(`gap-m1-${mode}-`)
    await seedHost()
    const pc = await makeDevice('電腦')
    const phone = await makeDevice('手機')
    expect(await pc.open()).toBe('adopt-cloud')
    expect(await phone.open()).toBe('adopt-cloud')

    // 1. PC sells 500: tradeLog lands on host, holdings save fails (503).
    await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
    const pcFirst = await pc.saveWithFetch(async (url, init) => {
      if (String(url).includes('brain')) {
        return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
      }
      return callHost(url, init)
    })
    expect(pcFirst.status).toBe('deferred')
    await pc.syncLists()

    // 2. Phone syncs tradeLog while host holdings are STILL 2000.
    await phone.syncLists()
    expect(await phone.use(() => phone.log().length)).toBe(1)
    expect(phone.holdings()[0].qty).toBe(2000)

    // 3. PC reconnects and saves holdings (1500 + receipt).
    expect(await pc.save()).toBe('saved')

    // 4. Phone sells 500 while staying open.
    await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')

    if (mode === '409') {
      expect(await phone.save()).toBe('conflict')
      expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
        'same-holdings-trades'
      )
    } else if (mode === 'bootstrap') {
      const reloaded = await makeDevice('手機重開', phone.storage)
      expect(await reloaded.open({ syncListsFirst: true })).toBe('conflict')
      expect(reloaded.sync.readHoldingsSyncMeta('me', reloaded.storage)?.conflict?.kind).toBe(
        'same-holdings-trades'
      )
    } else {
      const failed = await phone.saveWithFetch(async (url, init) => {
        if (String(url).includes('brain')) {
          return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
        }
        return callHost(url, init)
      })
      expect(failed.status).toBe('deferred')
      await phone.sell(100, 985, '2026-12-30T02:06:00.000Z')
      expect(await phone.save()).toBe('conflict')
      expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
        'concurrent'
      )
      const host = await (
        await callHost('/api/brain', {
          method: 'POST',
          body: JSON.stringify({ action: 'load-holdings' }),
        })
      ).json()
      expect(host.holdings[0].qty).toBe(1500)
    }
  }
})

it('Fix-3 prev-m2：另一台持股先存（有收據）、日誌晚到，一樣抓得到衝突並把 remoteTrades 留空', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  // PC saves holdings + receipt ONLY (tradeLog never uploaded yet).
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  const pcHoldingsOnly = await pc.saveWithFetch(async (url, init) => {
    if (String(url).includes('portfolio-lists')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    return callHost(url, init)
  })
  expect(pcHoldingsOnly.status).toBe('saved')

  // Phone sells 500 -> catches conflict even though PC's tradeLog hasn't arrived.
  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await phone.save()).toBe('conflict')
  const conflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(conflict).toMatchObject({
    kind: 'same-holdings-trades',
    localTrades: [{ code: '2330', action: '賣出', qty: 500 }],
    remoteTrades: [],
  })
})

it('Fix-3 R2-m2：舊版紀錄先收到別台日誌（持股仍在 v1），升級後賣同樣股數照樣抓得到', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  const v1 = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseVersion
  // Simulate old version meta (no unsavedTradeBatches).
  phone.sync.writeHoldingsSyncMeta(
    'me',
    {
      schemaVersion: 1,
      baseVersion: v1,
      baseFingerprint: phone.sync.stableHashHoldingsForCloudSync(START),
      pendingFingerprint: null,
      dirty: false,
      conflict: null,
    },
    phone.storage
  )

  // PC sells 500 (日誌先同步到手機).
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')
  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)

  // Phone sells 500 -> new trade gets added to unsavedTradeBatches, receipt lacks it -> conflict!
  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await phone.save()).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('Fix-3 R2-m3：尚無持股基準（無 syncMeta）時離線成交，連回來重開保留 unsavedTradeBatches 並跳衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')

  // Phone already has local holdings matching START, but NO syncMeta key yet.
  phone.setHoldings(START)
  phone.storage.removeItem('pf-me-holdings-sync-v1')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)).toBeNull()

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
  ])

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  const reloaded = await makeDevice('手機重開', phone.storage)
  expect(await reloaded.open({ syncListsFirst: true })).toBe('conflict')
  expect(reloaded.sync.readHoldingsSyncMeta('me', reloaded.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('Fix-3 R2-m4：以本機覆寫送出等待中又記新成交，成功只移走送出時拍下的批次', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  const firstHoldings = phone.holdings()
  let resolveOverwrite
  let startedResolve
  const started = new Promise((resolve) => {
    startedResolve = resolve
  })
  const overwritePromise = phone.use(() =>
    phone.sync.overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: firstHoldings,
      fetchImpl: async (url, init) => {
        const body = init?.body ? JSON.parse(init.body) : {}
        const res = await callHost(url, init)
        if (String(url).includes('brain') && body.action === 'save-holdings') {
          startedResolve()
          await new Promise((resolve) => {
            resolveOverwrite = resolve
          })
        }
        return res
      },
      canCommit: () => true,
    })
  )
  await started

  // Record a newer batch while overwrite save-holdings is still in flight.
  await phone.sell(300, 985, '2026-12-30T02:01:00.000Z')
  resolveOverwrite()
  const res = await overwritePromise
  expect(res.status).toBe('saved')

  const after = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(after?.unsavedTradeBatches).toEqual(['2026-12-30T02:01:00.000Z'])
  expect(after?.dirty).toBe(true)
})

it('Fix-2 m1 & Fix-3 R2-m6：採用主機持股後，日誌失敗又存檔回應斷掉，重送照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone adopts v2 (1500) while initial lists sync fails 503.
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  expect(await phone.use(() => phone.log().length)).toBe(0)

  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  let dropped = false
  const flakyFetch = async (url, init) => {
    if (String(url).includes('portfolio-lists')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    const body = init?.body ? JSON.parse(init.body) : {}
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain') && body.action === 'save-holdings') {
      dropped = true
      throw new TypeError('network dropped after save')
    }
    return res
  }
  const first = await phone.saveWithFetch(flakyFetch)
  expect(first.status).toBe('deferred')

  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
})

it('Fix-2 m3：「我對過了」只清掉橫幅列出的批次（完整存超過 20 筆），橫幅出現後才記的留在未存', async () => {
  await seedHost()
  const manyLocal = Array.from({ length: 22 }, (_, i) => ({
    date: '2026/12/30',
    code: '2330',
    name: '台積電',
    action: '賣出',
    qty: 10,
    loggedAt: `2026-12-30T01:${String(i).padStart(2, '0')}:00.000Z`,
  }))
  const manyRemote = Array.from({ length: 21 }, (_, i) => ({
    date: '2026/12/30',
    code: '2330',
    name: '台積電',
    action: '賣出',
    qty: 10,
    loggedAt: `2026-12-30T02:${String(i).padStart(2, '0')}:00.000Z`,
  }))
  const phoneA = await makeDevice('手機A')
  phoneA.sync.writeHoldingsSyncMeta(
    'me',
    {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: '[]',
      dirty: true,
      conflict: {
        kind: 'same-holdings-trades',
        cloudVersion: 'v2',
        cloudFingerprint: '[]',
        localTrades: manyLocal.slice(0, 20),
        localTradesMore: 2,
        localTradeBatches: manyLocal.map((r) => r.loggedAt),
        remoteTrades: manyRemote.slice(0, 20),
        remoteTradesMore: 1,
        remoteTradeBatches: manyRemote.map((r) => r.loggedAt),
      },
      unsavedTradeBatches: manyLocal.map((r) => r.loggedAt),
    },
    phoneA.storage
  )
  const storedA = phoneA.sync.readHoldingsSyncMeta('me', phoneA.storage)
  expect(storedA?.conflict?.localTrades).toHaveLength(20)
  expect(storedA?.conflict?.localTradeBatches).toHaveLength(22)
  expect(storedA?.conflict?.remoteTrades).toHaveLength(20)
  expect(storedA?.conflict?.remoteTradeBatches).toHaveLength(21)

  await resetTempDir('gap-m3-')
  const { phone, pc } = await runSameOrDiff(500)

  await phone.sell(100, 985, '2026-12-30T02:10:00.000Z')
  const ack = await phone.use(() =>
    phone.sync.acknowledgeSameHoldingsConflict({
      portfolioId: 'me',
      holdings: phone.holdings(),
    })
  )
  expect(ack.status).toBe('acknowledged')
  expect(ack.needsSave).toBe(true)
  expect(ack.meta?.unsavedTradeBatches).toEqual(['2026-12-30T02:10:00.000Z'])

  await pc.sell(100, 995, '2026-12-30T02:11:00.000Z')
  expect(await pc.save()).toBe('saved')
  await phone.syncLists()

  expect(await phone.save()).toBe('conflict')
  const secondConflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(secondConflict?.kind).toBe('same-holdings-trades')
  expect(secondConflict?.localTrades.map((t) => t.qty)).toEqual([100])
  expect(secondConflict?.remoteTrades.map((t) => t.qty)).toEqual([100])
})

it('Fix-2 m4：快速連記兩批，第一批較晚收到成功回應時只移走第一批', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  const firstHoldings = phone.holdings()
  let resolveFirstSave
  let firstStartedResolve
  let isFirstCurrent = true
  const firstStarted = new Promise((resolve) => {
    firstStartedResolve = resolve
  })
  const firstSavePromise = phone.use(() =>
    phone.sync.saveVersionedHoldings({
      portfolioId: 'me',
      holdings: firstHoldings,
      fetchImpl: async (url, init) => {
        const res = await callHost(url, init)
        if (String(url).includes('brain')) {
          firstStartedResolve()
          await new Promise((resolve) => {
            resolveFirstSave = resolve
          })
        }
        return res
      },
      canCommit: () => isFirstCurrent,
      canAdvanceBase: () => true,
    })
  )
  await firstStarted

  isFirstCurrent = false
  await phone.sell(300, 985, '2026-12-30T02:01:00.000Z')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
    '2026-12-30T02:01:00.000Z',
  ])

  resolveFirstSave()
  const res1 = await firstSavePromise
  expect(res1.status).toBe('superseded')

  const afterFirst = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  const hostAfter = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(afterFirst?.baseVersion).toBe(hostAfter.version)
  expect(afterFirst?.unsavedTradeBatches).toEqual(['2026-12-30T02:01:00.000Z'])
})

it('Fix-3 receipt-edges：tradeReceipts 為 null、重複版本號取最後一筆、主機收據寫失敗皆保守跳衝突', async () => {
  // (a) tradeReceipts null / omitted (old host) -> conservative conflict.
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  let dropped = false
  await phone.saveWithFetch(async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped')
    }
    return res
  })

  const nullReceiptResult = await phone.saveWithFetch(async (url, init) => {
    const res = await callHost(url, init)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (String(url).includes('brain') && body.action === 'load-holdings') {
      const json = await res.json()
      return {
        ...res,
        json: async () => ({ ...json, tradeReceipts: null }),
      }
    }
    return res
  })
  expect(nullReceiptResult.status).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )

  // (b) Repeated content-hash baseVersion (buy + sell back to 1500 twice):
  // remoteTrades slices strictly after the LAST occurrence of baseVersion.
  await resetTempDir('gap-repeat-ver-')
  await seedHost([{ code: '2330', name: '台積電', qty: 1500, cost: 900, price: 980 }])
  const pcB = await makeDevice('電腦B')
  const phoneB = await makeDevice('手機B')
  expect(await pcB.open()).toBe('adopt-cloud')

  await pcB.buy(500, 980, '2026-12-30T01:00:00.000Z')
  expect(await pcB.save()).toBe('saved')
  await pcB.sell(500, 980, '2026-12-30T01:01:00.000Z')
  expect(await pcB.save()).toBe('saved')
  await pcB.buy(500, 980, '2026-12-30T01:02:00.000Z')
  expect(await pcB.save()).toBe('saved')
  await pcB.sell(500, 980, '2026-12-30T01:03:00.000Z')
  expect(await pcB.save()).toBe('saved')

  expect(await phoneB.open()).toBe('adopt-cloud')
  expect(phoneB.holdings()[0].qty).toBe(1500)

  await phoneB.sell(500, 980, '2026-12-30T02:00:00.000Z')
  await pcB.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pcB.save()).toBe('saved')
  await phoneB.syncLists()

  expect(await phoneB.save()).toBe('conflict')
  const repeatConflict = phoneB.sync.readHoldingsSyncMeta('me', phoneB.storage)?.conflict
  expect(repeatConflict?.kind).toBe('same-holdings-trades')
  expect(repeatConflict?.remoteTrades).toHaveLength(1)
  expect(repeatConflict?.remoteTrades[0]).toMatchObject({
    code: '2330',
    action: '賣出',
    qty: 500,
    loggedAt: '2026-12-30T02:05:00.000Z',
  })

  // (c) Receipt write fails on host (EISDIR): save-holdings returns 200, dropped response retries as conflict.
  await resetTempDir('gap-receipt-fail-')
  await seedHost()
  const phoneC = await makeDevice('手機C')
  expect(await phoneC.open()).toBe('adopt-cloud')
  await mkdir(path.join(tempDir, 'holdings-trade-receipts.json'))
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await phoneC.sell(500, 980, '2026-12-30T02:00:00.000Z')
    let droppedC = false
    await phoneC.saveWithFetch(async (url, init) => {
      const res = await callHost(url, init)
      if (!droppedC && String(url).includes('brain')) {
        droppedC = true
        throw new TypeError('network dropped')
      }
      return res
    })
    expect(warnSpy).toHaveBeenCalled()
    expect(await phoneC.save()).toBe('conflict')
    expect(phoneC.sync.readHoldingsSyncMeta('me', phoneC.storage)?.conflict?.kind).toBe(
      'same-holdings-trades'
    )
  } finally {
    warnSpy.mockRestore()
  }
})

it('Fix-4 M1：重開遇到 concurrent 保留未存批次，且既有 same-holdings-trades 重開不被改寫成 concurrent', async () => {
  // Replay A: phone offline sells 500 -> PC sells 300 (1700) -> phone reopens (concurrent) ->
  // PC sells 200 (1500) -> phone reopens again -> must raise same-holdings-trades.
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  await pc.sell(300, 990, '2026-12-30T02:01:00.000Z')
  expect(await pc.save()).toBe('saved')

  const phoneReload1 = await makeDevice('手機重開1', phone.storage)
  expect(await phoneReload1.open()).toBe('conflict')
  expect(phoneReload1.sync.readHoldingsSyncMeta('me', phoneReload1.storage)?.conflict?.kind).toBe(
    'concurrent'
  )
  expect(
    phoneReload1.sync.readHoldingsSyncMeta('me', phoneReload1.storage)?.unsavedTradeBatches
  ).toEqual(['2026-12-30T02:00:00.000Z'])

  await pc.sell(200, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  const phoneReload2 = await makeDevice('手機重開2', phone.storage)
  expect(await phoneReload2.open()).toBe('conflict')
  expect(phoneReload2.sync.readHoldingsSyncMeta('me', phoneReload2.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )

  // Replay B: active same-holdings-trades banner survives reload even after local holdings edited.
  await resetTempDir('gap-fix4-m1b-')
  const s = await runSameOrDiff(500)
  s.phone.setHoldings([{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 980 }])
  const phoneReload3 = await makeDevice('手機改完重開', s.phone.storage)
  expect(await phoneReload3.open()).toBe('conflict')
  expect(phoneReload3.sync.readHoldingsSyncMeta('me', phoneReload3.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
  expect(
    phoneReload3.sync.readHoldingsSyncMeta('me', phoneReload3.storage)?.unsavedTradeBatches
  ).toEqual(['2026-12-30T02:00:00.000Z'])
})

it('Fix-4 M2：按「以本機覆寫」時兩邊剛好一樣但主機缺收據，要改跳 same-holdings-trades 不清掉未存', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  await phone.sell(300, 980, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe('concurrent')

  await phone.sell(200, 982, '2026-12-30T02:02:00.000Z')
  const overwriteRes = await phone.use(() =>
    phone.sync.overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: phone.holdings(),
      fetchImpl: phone.fetch,
      tradeLog: phone.log(),
    })
  )
  expect(overwriteRes.status).toBe('conflict')
  const meta = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(meta?.conflict?.kind).toBe('same-holdings-trades')
  expect(meta?.unsavedTradeBatches).toEqual([
    '2026-12-30T02:01:00.000Z',
    '2026-12-30T02:02:00.000Z',
  ])
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings[0].qty).toBe(1500)
})

it('Fix-4 m1：另一台明細排除核對前自己的批次、baseVersion null 不列全部、遲到明細會補齊', async () => {
  // Part A: phone batch #1 lands with dropped response, phone batch #2 collides with PC batch #2.
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  await pc.buy(500, 980, '2026-12-30T01:00:00.000Z')
  expect(await pc.save()).toBe('saved')
  expect(await phone.open()).toBe('adopt-cloud')

  // Phone sell #1 lands on host (receipt created) then response drops.
  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  let dropped = false
  await phone.saveWithFetch(async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped')
    }
    return res
  })

  // Phone sells #2 (300 -> 2000); PC adopts host (2300) and sells 300 (-> 2000, receipt #3).
  await phone.sell(300, 985, '2026-12-30T02:02:00.000Z')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(pc.holdings()[0].qty).toBe(2300)
  await pc.sell(300, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')
  await phone.syncLists()

  expect(await phone.save()).toBe('conflict')
  const c = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(c?.kind).toBe('same-holdings-trades')
  // Phone's own batch #1 (02:00) MUST NOT appear in remoteTrades / remoteTradeBatches.
  expect(c?.remoteTradeBatches || []).not.toContain('2026-12-30T02:00:00.000Z')
  expect((c?.remoteTrades || []).map((t) => t.loggedAt)).not.toContain('2026-12-30T02:00:00.000Z')

  // Part B: baseVersion: null must not dump full receipt history.
  await resetTempDir('gap-fix4-m1-nullbase-')
  await seedHost()
  const pcB = await makeDevice('電腦B')
  const phoneB = await makeDevice('手機B')
  expect(await pcB.open()).toBe('adopt-cloud')
  await pcB.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pcB.save()).toBe('saved')
  phoneB.setHoldings(START)
  phoneB.online = false
  await phoneB.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(phoneB.sync.readHoldingsSyncMeta('me', phoneB.storage)?.baseVersion).toBeNull()
  const reloadedB = await makeDevice('手機B重開', phoneB.storage)
  expect(await reloadedB.open({ syncListsFirst: true })).toBe('conflict')
  expect(
    reloadedB.sync.readHoldingsSyncMeta('me', reloadedB.storage)?.conflict?.remoteTradeBatches || []
  ).toEqual([])

  // Part C: partial remoteTrades (1 of 2 arrived) gets refreshed when 2nd arrives on reload.
  await resetTempDir('gap-fix4-m1-refresh-')
  const phoneC = await makeDevice('手機C')
  phoneC.setHoldings(START)
  phoneC.storage.setItem(
    'pf-me-holdings-sync-v1',
    JSON.stringify({
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: phoneC.sync.stableHashHoldingsForCloudSync(START),
      dirty: true,
      conflict: {
        kind: 'same-holdings-trades',
        cloudVersion: 'v2',
        cloudFingerprint: phoneC.sync.stableHashHoldingsForCloudSync(START),
        detectedAt: '2026-12-30T02:10:00.000Z',
        localTrades: [],
        localTradesMore: 0,
        localTradeBatches: ['2026-12-30T02:00:00.000Z'],
        remoteTrades: [
          {
            date: '2026/12/30',
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 200,
            loggedAt: '2026-12-30T02:05:00.000Z',
          },
        ],
        remoteTradesMore: 0,
        remoteTradeBatches: ['2026-12-30T02:05:00.000Z', '2026-12-30T02:06:00.000Z'],
      },
      unsavedTradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
  )
  const fullLog = [
    {
      id: 1,
      date: '2026/12/30',
      code: '2330',
      name: '台積電',
      action: '賣出',
      qty: 200,
      loggedAt: '2026-12-30T02:05:00.000Z',
    },
    {
      id: 2,
      date: '2026/12/30',
      code: '2330',
      name: '台積電',
      action: '賣出',
      qty: 300,
      loggedAt: '2026-12-30T02:06:00.000Z',
    },
  ]
  const bootRefresh = phoneC.sync.arbitrateHoldingsBootstrap({
    localHoldings: START,
    cloudHoldings: START,
    cloudVersion: 'v2',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: phoneC.sync.readHoldingsSyncMeta('me', phoneC.storage),
    tradeReceipts: [],
    tradeLog: fullLog,
    now: '2026-12-30T02:15:00.000Z',
  })
  expect(bootRefresh.decision).toBe('conflict')
  expect(bootRefresh.shouldWriteMeta).toBe(true)
  expect(bootRefresh.nextMeta.conflict.remoteTrades).toHaveLength(2)
})

it('Fix-4 m2（手機端）：只認欄位齊全的收據，缺 version 或 savedAt 視為無效並跳衝突', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  let dropped = false
  await phone.saveWithFetch(async (url, init) => {
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain')) {
      dropped = true
      throw new TypeError('network dropped')
    }
    return res
  })

  const invalidReceiptRes = await phone.saveWithFetch(async (url, init) => {
    const res = await callHost(url, init)
    const body = init?.body ? JSON.parse(init.body) : {}
    if (String(url).includes('brain') && body.action === 'load-holdings') {
      const json = await res.json()
      return {
        ...res,
        json: async () => ({
          ...json,
          tradeReceipts: [{ batches: ['2026-12-30T02:00:00.000Z'] }],
        }),
      }
    }
    return res
  })
  expect(invalidReceiptRes.status).toBe('conflict')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('Fix-4 single-exit matrix：除五個出口外，任何寫入入口都不能弄丟未收到的批次', async () => {
  await seedHost()
  const unreceived = '2026-12-30T09:00:00.000Z'
  const dev = await makeDevice('矩陣')
  const baseFp = dev.sync.stableHashHoldingsForCloudSync(START)
  const seedMeta = () => {
    dev.storage.setItem(
      'pf-me-holdings-sync-v1',
      JSON.stringify({
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: baseFp,
        pendingFingerprint: null,
        dirty: true,
        conflict: null,
        unsavedTradeBatches: [unreceived],
      })
    )
    dev.setHoldings(START)
  }

  // Non-release write 1: writeHoldingsSyncMeta omitting unsavedTradeBatches keeps it & forces dirty.
  seedMeta()
  dev.sync.writeHoldingsSyncMeta(
    'me',
    {
      schemaVersion: 1,
      baseVersion: 'v2',
      baseFingerprint: baseFp,
      pendingFingerprint: null,
      dirty: false,
      conflict: null,
    },
    dev.storage
  )
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)).toMatchObject({
    dirty: true,
    unsavedTradeBatches: [unreceived],
  })

  // Non-release write 2: markHoldingsSyncDirty (edit holdings / price update).
  seedMeta()
  dev.sync.markHoldingsSyncDirty(
    'me',
    START.map((r) => ({ ...r, price: 1010 })),
    dev.storage
  )
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])

  // Non-release write 3: arbitrateHoldingsBootstrap defer / keep-local / migration / concurrent / same-holdings-trades.
  const otherRows = [{ ...START[0], qty: 1700 }]
  const bootCases = [
    { cloudAvailable: false, cloudHoldings: null, cloudVersion: null },
    { cloudAvailable: true, cloudHoldings: otherRows, cloudVersion: 'v1' },
    { cloudAvailable: true, cloudHoldings: otherRows, cloudVersion: 'v2' },
    { cloudAvailable: true, cloudHoldings: START, cloudVersion: 'v2', tradeReceipts: [] },
  ]
  for (const bc of bootCases) {
    seedMeta()
    const a = dev.sync.arbitrateHoldingsBootstrap({
      localHoldings: START,
      localKeyExists: true,
      localIsSeedFallback: false,
      syncMeta: dev.sync.readHoldingsSyncMeta('me', dev.storage),
      tradeReceipts: bc.tradeReceipts ?? [],
      tradeLog: [],
      now: '2026-12-30T09:05:00.000Z',
      ...bc,
    })
    if (a.shouldWriteMeta && a.nextMeta) {
      dev.sync.writeHoldingsSyncMeta('me', a.nextMeta, dev.storage)
    }
    expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
      unreceived,
    ])
  }

  // Non-release write 4: saveVersionedHoldings 409 (concurrent, shrink, same-holdings-trades).
  for (const c of [
    { version: 'v2', holdings: otherRows },
    { version: 'v1', holdings: otherRows },
    { version: 'v2', holdings: START },
  ]) {
    seedMeta()
    await dev.saveWithFetch(async (_url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'save-holdings') {
        return { ok: false, status: 409, json: async () => ({ error: 'conflict' }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ holdings: c.holdings, version: c.version, tradeReceipts: [] }),
      }
    })
    expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
      unreceived,
    ])
  }

  // Non-release write 5: overwriteCloudHoldingsWithLocal matching + unreceived -> conflict, kept.
  seedMeta()
  const owRes = await dev.use(() =>
    dev.sync.overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: START,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ holdings: START, version: 'v2', tradeReceipts: [] }),
      }),
    })
  )
  expect(owRes.status).toBe('conflict')
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])

  // Non-release write 6: existing same-holdings-trades reload (unchanged & edited holdings) keeps batch.
  for (const rows of [START, otherRows]) {
    seedMeta()
    dev.sync.writeHoldingsSyncMeta(
      'me',
      {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: baseFp,
        pendingFingerprint: null,
        dirty: true,
        conflict: {
          kind: 'same-holdings-trades',
          cloudVersion: 'v2',
          cloudFingerprint: baseFp,
          detectedAt: '2026-12-30T09:05:00.000Z',
          localTrades: [],
          localTradesMore: 0,
          localTradeBatches: [unreceived],
          remoteTrades: [],
          remoteTradesMore: 0,
          remoteTradeBatches: [],
        },
        unsavedTradeBatches: [unreceived],
      },
      dev.storage
    )
    const a = dev.sync.arbitrateHoldingsBootstrap({
      localHoldings: rows,
      cloudHoldings: START,
      cloudVersion: 'v2',
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: false,
      syncMeta: dev.sync.readHoldingsSyncMeta('me', dev.storage),
      tradeReceipts: [],
      tradeLog: [],
      now: '2026-12-30T09:06:00.000Z',
    })
    if (a.shouldWriteMeta && a.nextMeta) {
      dev.sync.writeHoldingsSyncMeta('me', a.nextMeta, dev.storage)
    }
    expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
      unreceived,
    ])
  }

  // Non-release write 7: M3 same-version day-trade bootstrap keeps batch until auto-save succeeds.
  seedMeta()
  const dayTradeBoot = dev.sync.arbitrateHoldingsBootstrap({
    localHoldings: START,
    cloudHoldings: START,
    cloudVersion: 'v1',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: dev.sync.readHoldingsSyncMeta('me', dev.storage),
    tradeReceipts: [],
    tradeLog: [],
    now: '2026-12-30T09:06:00.000Z',
  })
  expect(dayTradeBoot.decision).toBe('keep-local')
  expect(dayTradeBoot.canAutoSave).toBe(true)
  dev.sync.writeHoldingsSyncMeta('me', dayTradeBoot.nextMeta, dev.storage)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])

  // Non-release write 8: backup import WITHOUT holdings keeps batch.
  seedMeta()
  dev.sync.writeHoldingsSyncMeta(
    'me',
    {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: baseFp,
      pendingFingerprint: null,
      dirty: false,
      conflict: null,
    },
    dev.storage
  )
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])

  // Allowed exit 1: save succeeded removes sent batch only, keeping a mid-flight batch.
  const newerBatch = '2026-12-30T09:10:00.000Z'
  seedMeta()
  await dev.saveWithFetch(async (_url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    if (body.action === 'save-holdings') {
      dev.sync.recordUnsavedHoldingsTradeBatch('me', newerBatch, dev.storage)
      return { ok: true, status: 200, json: async () => ({ ok: true, version: 'v2' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ holdings: START, version: 'v1', tradeReceipts: [] }),
    }
  })
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    newerBatch,
  ])

  // Allowed exit 2a: partial & full receipt confirmation on arbitrateHoldingsBootstrap.
  const receivedBatch = '2026-12-30T08:50:00.000Z'
  const partialReceipt = [
    { batches: [receivedBatch], version: 'v2', savedAt: '2026-12-30T08:50:01.000Z' },
  ]
  seedMeta()
  dev.sync.recordUnsavedHoldingsTradeBatch('me', receivedBatch, dev.storage)
  const partialBoot = dev.sync.arbitrateHoldingsBootstrap({
    localHoldings: START,
    cloudHoldings: START,
    cloudVersion: 'v2',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: dev.sync.readHoldingsSyncMeta('me', dev.storage),
    tradeReceipts: partialReceipt,
    tradeLog: [],
    now: '2026-12-30T09:07:00.000Z',
  })
  dev.sync.releaseUnsavedTradeBatches('me', partialBoot.releasedTradeBatches, dev.storage)
  dev.sync.writeHoldingsSyncMeta('me', partialBoot.nextMeta, dev.storage)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])
  // Full receipt confirmation on a clean boot (no active same-holdings-trades banner).
  seedMeta()
  dev.sync.recordUnsavedHoldingsTradeBatch('me', receivedBatch, dev.storage)
  const fullBoot = dev.sync.arbitrateHoldingsBootstrap({
    localHoldings: START,
    cloudHoldings: START,
    cloudVersion: 'v3',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: dev.sync.readHoldingsSyncMeta('me', dev.storage),
    tradeReceipts: [
      ...partialReceipt,
      { batches: [unreceived], version: 'v3', savedAt: '2026-12-30T09:01:00.000Z' },
    ],
    tradeLog: [],
    now: '2026-12-30T09:08:00.000Z',
  })
  dev.sync.releaseUnsavedTradeBatches('me', fullBoot.releasedTradeBatches, dev.storage)
  dev.sync.writeHoldingsSyncMeta('me', fullBoot.nextMeta, dev.storage)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toBeUndefined()

  // Allowed exit 2b: partial & full receipt confirmation on 409 reconcileHoldingsVersionConflict.
  seedMeta()
  dev.sync.recordUnsavedHoldingsTradeBatch('me', receivedBatch, dev.storage)
  await dev.saveWithFetch(async (_url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    if (body.action === 'save-holdings') {
      return { ok: false, status: 409, json: async () => ({ error: 'conflict' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ holdings: START, version: 'v2', tradeReceipts: partialReceipt }),
    }
  })
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])
  await dev.saveWithFetch(async (_url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    if (body.action === 'save-holdings') {
      return { ok: false, status: 409, json: async () => ({ error: 'conflict' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        holdings: START,
        version: 'v3',
        tradeReceipts: [
          ...partialReceipt,
          { batches: [unreceived], version: 'v3', savedAt: '2026-12-30T09:01:00.000Z' },
        ],
      }),
    }
  })
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toBeUndefined()

  // Allowed exit 2c: 409 lost-response retry releases confirmed older batch, keeps newer unreceived.
  seedMeta()
  dev.sync.releaseUnsavedTradeBatches('me', 'all', dev.storage)
  dev.sync.recordUnsavedHoldingsTradeBatch('me', receivedBatch, dev.storage)
  dev.setHoldings(otherRows)
  await dev.saveWithFetch(async () => {
    throw new TypeError('Failed to fetch')
  })
  dev.sync.recordUnsavedHoldingsTradeBatch('me', unreceived, dev.storage)
  dev.setHoldings(START)
  await dev.saveWithFetch(async (_url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    if (body.action === 'save-holdings') {
      return { ok: false, status: 409, json: async () => ({ error: 'conflict' }) }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ holdings: otherRows, version: 'v2', tradeReceipts: partialReceipt }),
    }
  })
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    unreceived,
  ])

  // Allowed exit 3: removeUnsavedHoldingsTradeBatch.
  seedMeta()
  dev.sync.removeUnsavedHoldingsTradeBatch('me', unreceived, dev.storage)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toBeUndefined()

  // Allowed exit 4: acknowledgeSameHoldingsConflict removes banner-listed batches only.
  seedMeta()
  dev.sync.writeHoldingsSyncMeta(
    'me',
    {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: baseFp,
      pendingFingerprint: null,
      dirty: true,
      conflict: {
        kind: 'same-holdings-trades',
        cloudVersion: 'v2',
        cloudFingerprint: baseFp,
        detectedAt: '2026-12-30T09:05:00.000Z',
        localTrades: [],
        localTradesMore: 0,
        localTradeBatches: [unreceived],
        remoteTrades: [],
        remoteTradesMore: 0,
        remoteTradeBatches: [],
      },
      unsavedTradeBatches: [unreceived, newerBatch],
    },
    dev.storage
  )
  const ack = dev.sync.acknowledgeSameHoldingsConflict({
    portfolioId: 'me',
    holdings: START,
    storage: dev.storage,
  })
  expect(ack.needsSave).toBe(true)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toEqual([
    newerBatch,
  ])

  // Allowed exit 5a: adoptCloudHoldingsLocally.
  seedMeta()
  await dev.use(() =>
    dev.sync.adoptCloudHoldingsLocally({
      portfolioId: 'me',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ holdings: otherRows, version: 'v2', tradeReceipts: [] }),
      }),
      persistHoldings: async () => {},
    })
  )
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toBeUndefined()

  // Allowed exit 5b: backup import WITH holdings releases all.
  seedMeta()
  dev.sync.releaseUnsavedTradeBatches('me', 'all', dev.storage)
  expect(dev.sync.readHoldingsSyncMeta('me', dev.storage)?.unsavedTradeBatches).toBeUndefined()
})

it('Fix-5 M3：只有手機離線當沖買又賣光（主機版本未變），重開或網路恢復皆不誤報且寫收據', async () => {
  const DAY_TRADE_START = [
    { code: '2330', name: '台積電', type: '股票', qty: 2000, cost: 900, price: 980, alert: '' },
  ]
  const freshHost = async () => {
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'gap-m3-'))
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    await seedHost(DAY_TRADE_START)
  }
  const readReceipts = async () => {
    const raw = await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
    return (await raw.json()).tradeReceipts || []
  }

  // Case A: single batch offline (buy 100 2317 + sell 100 2317) -> reopen.
  await freshHost()
  const p1 = await makeDevice('當沖同批')
  expect(await p1.open()).toBe('adopt-cloud')
  p1.online = false
  await p1.use(async () => {
    await p1.trade.persistTradeApply({
      portfolioId: 'me',
      holdings: p1.holdings(),
      tradeLog: p1.log(),
      trades: [
        { date: '2026/12/30', code: '2317', name: '鴻海', action: '買進', qty: 100, price: 180 },
        { date: '2026/12/30', code: '2317', name: '鴻海', action: '賣出', qty: 100, price: 185 },
      ],
      tradeDate: '2026/12/30',
      now: new Date('2026-12-30T03:00:00.000Z'),
      disclaimerAckedAt: '2026-12-30T03:00:00.000Z',
    })
  })
  const b1 = p1.sync.readHoldingsSyncMeta('me', p1.storage)?.unsavedTradeBatches
  expect(b1).toHaveLength(1)
  expect(await p1.save()).toBe('deferred')
  p1.online = true
  expect(await p1.open({ runAutoSave: true })).toBe('keep-local')
  const m1 = p1.sync.readHoldingsSyncMeta('me', p1.storage)
  expect(m1?.conflict).toBeNull()
  expect(m1?.dirty).toBe(false)
  expect(m1?.unsavedTradeBatches).toBeUndefined()
  const r1 = (await readReceipts()).flatMap((e) => e.batches)
  expect(r1).toContain(b1[0])

  // Case B: two separate batches offline (buy 100 2317, then sell 100 2317) -> reopen.
  await freshHost()
  const p2 = await makeDevice('當沖兩批')
  expect(await p2.open()).toBe('adopt-cloud')
  p2.online = false
  await p2.tradeCode('2317', '鴻海', '買進', 100, 180, '2026-12-30T03:10:00.000Z')
  await p2.tradeCode('2317', '鴻海', '賣出', 100, 185, '2026-12-30T03:11:00.000Z')
  const b2 = p2.sync.readHoldingsSyncMeta('me', p2.storage)?.unsavedTradeBatches
  expect(b2).toHaveLength(2)
  p2.online = true
  expect(await p2.open({ runAutoSave: true })).toBe('keep-local')
  const m2 = p2.sync.readHoldingsSyncMeta('me', p2.storage)
  expect(m2?.conflict).toBeNull()
  expect(m2?.dirty).toBe(false)
  expect(m2?.unsavedTradeBatches).toBeUndefined()
  const r2 = (await readReceipts()).flatMap((e) => e.batches)
  expect(r2).toEqual(expect.arrayContaining(b2))

  // Case C: online recovery WITHOUT reopen (lists sync auto-resend) for both single & two batches.
  for (const mode of ['single-batch', 'two-batches']) {
    await freshHost()
    const p3 = await makeDevice(`當沖不重開-${mode}`)
    expect(await p3.open()).toBe('adopt-cloud')
    let retryPromise = null
    const unregister = p3.sync.registerHoldingsCloudSaveRuntime('me', {
      isCloudEnabled: () => true,
      retry: () => {
        retryPromise = p3.saveWithFetch()
        return retryPromise
      },
    })
    p3.online = false
    if (mode === 'single-batch') {
      await p3.use(async () => {
        await p3.trade.persistTradeApply({
          portfolioId: 'me',
          holdings: p3.holdings(),
          tradeLog: p3.log(),
          trades: [
            {
              date: '2026/12/30',
              code: '2317',
              name: '鴻海',
              action: '買進',
              qty: 100,
              price: 180,
            },
            {
              date: '2026/12/30',
              code: '2317',
              name: '鴻海',
              action: '賣出',
              qty: 100,
              price: 185,
            },
          ],
          tradeDate: '2026/12/30',
          now: new Date('2026-12-30T03:20:00.000Z'),
          disclaimerAckedAt: '2026-12-30T03:20:00.000Z',
        })
      })
    } else {
      await p3.tradeCode('2317', '鴻海', '買進', 100, 180, '2026-12-30T03:20:00.000Z')
      await p3.tradeCode('2317', '鴻海', '賣出', 100, 185, '2026-12-30T03:21:00.000Z')
    }
    const b3 = p3.sync.readHoldingsSyncMeta('me', p3.storage)?.unsavedTradeBatches
    expect(b3).toHaveLength(mode === 'single-batch' ? 1 : 2)
    expect(await p3.save()).toBe('deferred')
    p3.online = true
    await p3.syncLists()
    await retryPromise
    const m3 = p3.sync.readHoldingsSyncMeta('me', p3.storage)
    expect(m3?.conflict).toBeNull()
    expect(m3?.dirty).toBe(false)
    expect(m3?.unsavedTradeBatches).toBeUndefined()
    const r3 = (await readReceipts()).flatMap((e) => e.batches)
    expect(r3).toEqual(expect.arrayContaining(b3))
    unregister()
  }

  // Guard: when baseVersion is null or host version moved, same holdings still raises conflict.
  const guardDev = await makeDevice('當沖守門')
  const baseFp = guardDev.sync.stableHashHoldingsForCloudSync(START)
  for (const [baseVersion, cloudVersion] of [
    [null, 'v1'],
    ['v1', 'v2'],
  ]) {
    const a = guardDev.sync.arbitrateHoldingsBootstrap({
      localHoldings: START,
      cloudHoldings: START,
      cloudVersion,
      cloudAvailable: true,
      localKeyExists: true,
      localIsSeedFallback: false,
      syncMeta: {
        schemaVersion: 1,
        baseVersion,
        baseFingerprint: baseFp,
        dirty: true,
        conflict: null,
        unsavedTradeBatches: ['2026-12-30T03:30:00.000Z'],
      },
      tradeReceipts: [],
      tradeLog: [],
      now: '2026-12-30T03:31:00.000Z',
    })
    expect(a.decision).toBe('conflict')
    expect(a.nextMeta?.conflict?.kind).toBe('same-holdings-trades')
  }
})

it('Fix-5 M1 後半：覆寫等待期間又記新成交，橫幅只列按下去當下的批次，確認後仍保留並帶上新批次', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(300, 980, '2026-12-30T04:00:00.000Z')
  await phone.sell(200, 980, '2026-12-30T04:01:00.000Z')
  const b300 = '2026-12-30T04:00:00.000Z'
  const b200 = '2026-12-30T04:01:00.000Z'
  const b100 = '2026-12-30T04:02:00.000Z'

  await pc.sell(500, 990, '2026-12-30T04:00:30.000Z')
  expect(await pc.save()).toBe('saved')

  let releaseLoad
  const loadDeferred = new Promise((resolve) => {
    releaseLoad = resolve
  })
  const owPromise = phone.use(() =>
    phone.sync.overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: phone.holdings(),
      tradeLog: [...phone.log()],
      fetchImpl: async (url, init) => {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'load-holdings') return loadDeferred
        return callHost(url, init)
      },
      now: '2026-12-30T04:03:00.000Z',
    })
  )

  // Wait until click snapshot is captured, then record a 3rd sell (100 shares -> 1,400) while in flight.
  await new Promise((r) => setTimeout(r, 10))
  await phone.sell(100, 980, b100)
  expect(phone.holdings()[0].qty).toBe(1400)

  const hostRes = await callHost('/api/brain', {
    method: 'POST',
    body: JSON.stringify({ action: 'load-holdings' }),
  })
  const hostBody = await hostRes.json()
  releaseLoad({
    ok: true,
    status: 200,
    json: async () => ({
      holdings: hostBody.holdings,
      version: hostBody.version,
      tradeReceipts: [],
    }),
  })

  const owResult = await owPromise
  expect(owResult.status).toBe('conflict')
  expect(owResult.meta?.conflict?.kind).toBe('same-holdings-trades')
  expect(owResult.meta?.conflict?.localTradeBatches).toEqual([b300, b200])
  expect(owResult.meta?.unsavedTradeBatches).toEqual([b300, b200, b100])
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toEqual([
    b300,
    b200,
    b100,
  ])

  const ack = phone.sync.acknowledgeSameHoldingsConflict({
    portfolioId: 'me',
    holdings: phone.holdings(),
    storage: phone.storage,
  })
  expect(ack.needsSave).toBe(true)
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.unsavedTradeBatches).toEqual([b100])

  phone.online = true
  const savedAfter = await phone.save()
  expect(savedAfter).toBe('saved')
  const finalHost = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(finalHost.holdings[0].qty).toBe(1400)
  expect(finalHost.tradeReceipts.flatMap((e) => e.batches)).toContain(b100)
})

it('Fix-5 m1：純本機組合記多筆成交不會累積 unsavedTradeBatches', async () => {
  const dev = await makeDevice('純本機')
  await dev.use(async () => {
    dev.storage.setItem(dev.sync.getHoldingsStorageKey('demo'), JSON.stringify(START))
    for (let i = 0; i < 3; i += 1) {
      await dev.trade.persistTradeApply({
        portfolioId: 'demo',
        holdings: JSON.parse(dev.storage.getItem(dev.sync.getHoldingsStorageKey('demo')) || '[]'),
        tradeLog: [],
        trades: [
          {
            date: '2026/12/30',
            code: '2330',
            name: '台積電',
            action: '賣出',
            qty: 100,
            price: 980,
          },
        ],
        tradeDate: '2026/12/30',
        now: new Date(`2026-12-30T05:0${i}:00.000Z`),
        disclaimerAckedAt: `2026-12-30T05:0${i}:00.000Z`,
      })
    }
  })
  expect(dev.sync.readHoldingsSyncMeta('demo', dev.storage)?.unsavedTradeBatches).toBeUndefined()
})

it('Fix-8 m1：版本回到原本且同時有已收與未收批次，不可當成單機抵銷，要跳 same-holdings-trades', async () => {
  const dev = await makeDevice('版本繞回混合')
  const baseFp = dev.sync.stableHashHoldingsForCloudSync(START)
  const bReceived = '2026-12-30T06:00:00.000Z'
  const bUnreceived = '2026-12-30T06:05:00.000Z'
  const a = dev.sync.arbitrateHoldingsBootstrap({
    localHoldings: START,
    cloudHoldings: START,
    cloudVersion: 'v1',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: {
      schemaVersion: 1,
      baseVersion: 'v1',
      baseFingerprint: baseFp,
      dirty: true,
      conflict: null,
      unsavedTradeBatches: [bReceived, bUnreceived],
    },
    tradeReceipts: [{ batches: [bReceived], version: 'v1', savedAt: '2026-12-30T06:00:01.000Z' }],
    tradeLog: [],
    now: '2026-12-30T06:06:00.000Z',
  })
  expect(a.decision).toBe('conflict')
  expect(a.releasedTradeBatches).toEqual([bReceived])
  expect(a.nextMeta?.conflict?.kind).toBe('same-holdings-trades')
  expect(a.nextMeta?.unsavedTradeBatches).toEqual([bUnreceived])
})

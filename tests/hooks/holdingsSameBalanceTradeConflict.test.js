// @vitest-environment node
// End-to-end two-device conflict tests using real api/brain.js and api/portfolio-lists.js
// backed by an isolated temp dir, plus real holdingsSync, portfolioListsSync, and tradeApply.
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const START = [{ code: '2330', name: '台積電', qty: 2000, cost: 900, price: 980 }]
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
  d.open = ({ syncListsFirst = false, skipListsSyncAfter = false } = {}) =>
    d.use(async () => {
      if (syncListsFirst) {
        await d.listsSync.syncMePortfolioListsOnce({
          fetchImpl: d.fetch,
          reconcileHoldings: false,
        })
      }
      const cloud = await d.sync.fetchCloudHoldingsSnapshot({ fetchImpl: d.fetch })
      const has = d.sync.hasStoredHoldingsKey('me')
      let a = d.sync.arbitrateHoldingsBootstrap({
        localHoldings: has ? d.holdings() : [],
        cloudHoldings: cloud.holdings,
        cloudVersion: cloud.version,
        cloudAvailable: true,
        localKeyExists: has,
        localIsSeedFallback: false,
        syncMeta: d.sync.readHoldingsSyncMeta('me'),
        tradeLog: d.log(),
        tradeLogSynced: syncListsFirst,
        now: '2026-12-30T02:10:00.000Z',
      })
      if (a.needsListsSync) {
        const listRes = await d.listsSync.syncMePortfolioListsOnce({
          fetchImpl: d.fetch,
          reconcileHoldings: false,
        })
        if (listRes?.ok && !listRes.discarded && !listRes.skipped) {
          a = d.sync.arbitrateHoldingsBootstrap({
            localHoldings: has ? d.holdings() : [],
            cloudHoldings: cloud.holdings,
            cloudVersion: cloud.version,
            cloudAvailable: true,
            localKeyExists: has,
            localIsSeedFallback: false,
            syncMeta: d.sync.readHoldingsSyncMeta('me'),
            tradeLog: listRes.lists.tradeLog,
            tradeLogSynced: true,
            now: '2026-12-30T02:10:00.000Z',
          })
        }
      }
      if (a.shouldAdoptCloud) {
        d.storage.setItem(d.key, JSON.stringify(cloud.holdings))
      }
      if (a.shouldWriteMeta) d.sync.writeHoldingsSyncMeta('me', a.nextMeta)
      if (!skipListsSyncAfter) {
        await d.listsSync.syncMePortfolioListsOnce({
          fetchImpl: d.fetch,
          reconcileHoldings: false,
        })
      }
      return a.decision
    })
  d.syncLists = (fetchImpl = d.fetch) =>
    d.use(() => d.listsSync.syncMePortfolioListsOnce({ fetchImpl }))
  d.registerAutoResend = () =>
    d.use(() =>
      d.sync.registerHoldingsCloudSaveRuntime('me', {
        isCloudEnabled: () => true,
        retry: () => d.save(),
      })
    )
  d.syncListsCallback = ({ fetchImpl }) =>
    d.listsSync.syncMePortfolioListsOnce({ fetchImpl, reconcileHoldings: false })
  d.sellCode = (code, name, qty, price, at) =>
    d.use(async () => {
      await d.trade.persistTradeApply({
        portfolioId: 'me',
        holdings: d.holdings(),
        tradeLog: d.log(),
        trades: [{ date: '2026/12/30', code, name, action: '賣出', qty, price }],
        tradeDate: '2026/12/30',
        now: new Date(at),
        disclaimerAckedAt: at,
      })
    })
  d.sell = (qty, price, at) => d.sellCode('2330', '台積電', qty, price, at)
  d.saveWithFetch = (fetchImpl = d.fetch, extra = {}) =>
    d.use(async () => {
      const r = await d.sync.saveVersionedHoldings({
        portfolioId: 'me',
        holdings: d.holdings(),
        fetchImpl,
        syncLists: d.syncListsCallback,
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
        syncLists: d.syncListsCallback,
      })
      if (r?.status === 'saved' || r?.status === 'clean') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'saved')
      } else if (r?.status === 'conflict') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'blocked')
      } else if (r?.status !== 'superseded') {
        d.sync.publishHoldingsCloudSyncStatus('me', 'failed')
      }
      await d.listsSync.syncMePortfolioListsOnce({
        fetchImpl: d.fetch,
        reconcileHoldings: false,
      })
      return r.status
    })
  d.saveOnly = () =>
    d.use(async () =>
      d.sync.saveVersionedHoldings({
        portfolioId: 'me',
        holdings: d.holdings(),
        fetchImpl: d.fetch,
        syncLists: d.syncListsCallback,
      })
    )
  d.setHoldings = (rows) => d.storage.setItem(d.key, JSON.stringify(rows))
  return d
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
  const phoneReopen = await phone.open()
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
    remoteTrades: [{ date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 }],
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
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'gap-boot-'))
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    await seedHost()
    const pc = await makeDevice('電腦')
    const phone = await makeDevice('手機')
    expect(await pc.open()).toBe('adopt-cloud')
    expect(await phone.open()).toBe('adopt-cloud')

    phone.online = false
    await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
    await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
    expect(await pc.save()).toBe('saved')

    // Simulate reload on phone without calling save() first.
    const reloadedPhone = await makeDevice('手機重開', phone.storage)
    const decision = await reloadedPhone.open({ syncListsFirst })
    expect(decision).toBe('conflict')
    expect(
      reloadedPhone.sync.readHoldingsSyncMeta('me', reloadedPhone.storage)?.conflict
    ).toMatchObject({
      kind: 'same-holdings-trades',
      localTrades: [{ code: '2330', action: '賣出', qty: 500 }],
      remoteTrades: [{ code: '2330', action: '賣出', qty: 500 }],
    })
  }
})

it('斷線中重新整理：未存成交批次與當時已知清單留在 localStorage，連回來照樣偵測', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  const metaBeforeReload = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(metaBeforeReload?.unsavedTradeBatches).toEqual(['2026-12-30T02:00:00.000Z'])
  expect(metaBeforeReload?.baseTradeBatches).toEqual([])

  const reloadedPhone = await makeDevice('手機斷線重開', phone.storage)
  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  reloadedPhone.online = true
  expect(await reloadedPhone.save()).toBe('conflict')
  expect(reloadedPhone.sync.readHoldingsSyncMeta('me', reloadedPhone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

it('斷線中連記兩批成交（賣 200 再賣 300）：兩批都留在 localTrades，且不覆蓋第一批前的 knownTradeBatches', async () => {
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
  expect(meta?.baseTradeBatches).toEqual([])

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  expect(await phone.save()).toBe('conflict')
  const conflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(conflict?.kind).toBe('same-holdings-trades')
  expect(conflict?.localTrades).toHaveLength(2)
  expect(conflict?.localTrades.map((t) => t.qty).sort((a, b) => a - b)).toEqual([200, 300])
  expect(conflict?.remoteTrades).toHaveLength(1)
  expect(conflict?.remoteTrades[0].qty).toBe(500)
})

it('按「我對過了」：先確認再改持股會順利存成 v3；先改持股再確認會回 needsSave 並用 CAS 保護', async () => {
  // Flow 2: acknowledge first, then edit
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

  // Flow 1: edit holdings to 1000 before clicking acknowledge
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'gap-ack-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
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

  // First save hits host and lands, then response drops before client reads it.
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

  // Retry (409 -> host matches local, no remote trades) stays clean.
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

  // Non-trade update bumps host version with same editable holdings.
  const pcRows = pc.holdings().map((row) => ({ ...row, price: 1005 }))
  pc.setHoldings(pcRows)
  expect(await pc.save()).toBe('saved')

  const phoneRows = phone.holdings().map((row) => ({ ...row, price: 1010 }))
  phone.setHoldings(phoneRows)
  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 3：只有這台記了成交、別台沒有（即使主機因非成交更新換版本），照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')

  // Normal save when host version did not move.
  phone.online = true
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')

  // Also verify 409 path: phone records another sell offline while PC bumps host version
  // to the exact same holdings WITHOUT recording any trade.
  phone.online = false
  await phone.sell(200, 985, '2026-12-30T02:02:00.000Z')
  expect(await phone.save()).toBe('deferred')

  expect(await pc.open()).toBe('adopt-cloud')
  const pcMetaBefore = pc.sync.readHoldingsSyncMeta('me', pc.storage)
  const phoneRows = phone.holdings()
  const bumpRes = await callHost('/api/brain', {
    method: 'POST',
    body: JSON.stringify({
      action: 'save-holdings',
      data: phoneRows,
      expectedVersion: pcMetaBefore?.baseVersion,
    }),
  })
  expect(bumpRes.status).toBe(200)

  phone.online = true
  phone.calls.length = 0
  expect(await phone.save()).toBe('clean')
  expect(phone.calls).toContain('brain:409')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  expect(await phone.open()).toBe('metadata-only')
})

it('不誤報 4：別台記的成交這台早就收到也算進持股了，再記自己的成交（含 409 回應斷線重送）照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  // PC sells 500 and syncs both holdings and tradeLog.
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone opens and adopts PC's holdings + tradeLog.
  expect(await phone.open()).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  expect(await phone.use(() => phone.log().length)).toBe(1)

  // Phone sells 200; PC's trade is already captured in baseTradeBatches.
  await phone.sell(200, 980, '2026-12-30T02:05:00.000Z')
  const phoneMeta = phone.sync.readHoldingsSyncMeta('me', phone.storage)
  expect(phoneMeta?.baseTradeBatches).toHaveLength(1)

  // Drop phone's HTTP response after host persists v3 so retry hits 409 with matchingLocalHoldings.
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

  // Record a real sell first so holdings normalization matches PC's rows, then replace sync meta
  // with a legacy v1 record lacking unsavedTradeBatches/knownTradeBatches.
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
  phone.sync.writeHoldingsSyncMeta('me', legacyMeta, phone.storage)
  phone.online = true

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Without new fields, legacy meta treats it as unknown and stays quiet.
  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()

  // Load the real normalizer from base commit 949ea064 (m5 #2) to prove backward compatibility.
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
    baseTradeBatches: [],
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

  // PC sells 500 and saves both holdings (v2, 1500) and tradeLog.
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone tab stays open (no reload), focus event pulls ONLY tradeLog — holdings remain 2000 (v1).
  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)
  expect(phone.holdings()[0].qty).toBe(2000)

  // Phone sells 500 (now 1500, matching host v2) -> must NOT treat PC's trade as already reflected.
  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(await phone.save()).toBe('conflict')
  const conflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(conflict).toMatchObject({
    kind: 'same-holdings-trades',
    localTrades: [{ date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 }],
    remoteTrades: [{ date: '2026/12/30', code: '2330', name: '台積電', action: '賣出', qty: 500 }],
  })
})

it('Fix-1 #1b：打開時採用主機持股（已含電腦那筆），日誌晚一點才到；再賣 500 回應斷線重送照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone opens and adopts v2 (1500), but tradeLog arrives AFTER adopt-cloud.
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)

  // Phone sells 500 (1000); first save lands on host (v3) with dropped HTTP response.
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

  // Retry hits 409 matching local -> PC's trade was already reflected when phone adopted v2.
  phone.calls.length = 0
  expect(await phone.save()).toBe('clean')
  expect(phone.calls).toContain('brain:409')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
})

it('Fix-1 #1c：同一個分頁連續記三批且中間都存成功，已算進持股的清單跟著變多，全程安靜', async () => {
  await seedHost()
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseTradeBatches).toEqual([])

  await phone.sell(200, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
  ])

  await phone.sell(200, 982, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('saved')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
    '2026-12-30T02:01:00.000Z',
  ])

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
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseTradeBatches).toEqual([
    '2026-12-30T02:00:00.000Z',
    '2026-12-30T02:01:00.000Z',
    '2026-12-30T02:02:00.000Z',
  ])
})

it('Fix-1 #1d：打開時先斷線（尚未對齊持股），後來只同步到日誌（含電腦賣 500），手機再賣 500 必須用打開當下的清單並跳衝突', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  // Phone reloads while offline (has baseVersion v1 and empty local tradeLog).
  const offlinePhone = await makeDevice('手機離線重開', phone.storage)
  offlinePhone.online = false
  await offlinePhone.use(async () => {
    await expect(
      offlinePhone.sync.fetchCloudHoldingsSnapshot({ fetchImpl: offlinePhone.fetch })
    ).rejects.toThrow()
  })

  // PC sells 500 and saves (v2, 1500).
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone regains lists sync ONLY (holdings still unaligned at v1, 2000).
  offlinePhone.online = true
  await offlinePhone.syncLists()
  expect(await offlinePhone.use(() => offlinePhone.log().length)).toBe(1)
  expect(offlinePhone.holdings()[0].qty).toBe(2000)

  // Phone sells 500 -> baseTradeBatches must still be [] (NOT [PC's trade]).
  await offlinePhone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  expect(
    offlinePhone.sync.readHoldingsSyncMeta('me', offlinePhone.storage)?.baseTradeBatches
  ).toEqual([])
  expect(await offlinePhone.save()).toBe('conflict')
  expect(offlinePhone.sync.readHoldingsSyncMeta('me', offlinePhone.storage)?.conflict?.kind).toBe(
    'same-holdings-trades'
  )
})

const TWO_STOCK_START = [
  { code: '2330', name: '台積電', qty: 2000, cost: 900, price: 980 },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, price: 195 },
]

it('Fix-1 #2a：斷線連記兩批（賣甲 500、賣乙 100），電腦也賣甲 500 存好；手機連回來不可當成回應斷線蓋過去', async () => {
  await seedHost(TWO_STOCK_START)
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  // Phone offline sells 2330 500 (deferred save records pendingFingerprint), then sells 2317 100.
  phone.online = false
  await phone.sellCode('2330', '台積電', 500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')
  await phone.sellCode('2317', '鴻海', 100, 195, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('deferred')

  // PC sells 2330 500 and saves (v2 matches phone's first deferred pendingFingerprint).
  await pc.sellCode('2330', '台積電', 500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone reconnects -> must raise concurrent conflict, NOT auto-retry and overwrite host.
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

it('Fix-1 #2b：走回應斷線檢查時日誌同步失敗（503），必須留著未存不自動重送', async () => {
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
  expect(result.status).toBe('deferred')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.dirty).toBe(true)
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
  const host = await (
    await callHost('/api/brain', {
      method: 'POST',
      body: JSON.stringify({ action: 'load-holdings' }),
    })
  ).json()
  expect(host.holdings.find((r) => r.code === '2330')?.qty).toBe(1500)
  expect(host.holdings.find((r) => r.code === '2317')?.qty).toBe(2000)
})

it('Fix-1 #2c：真的回應斷掉（沒有別台成交），仍會自動重送成功', async () => {
  await seedHost(TWO_STOCK_START)
  const phone = await makeDevice('手機')
  expect(await phone.open()).toBe('adopt-cloud')

  // First sell lands on host (v2) then HTTP response drops before client reads it.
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

  // Second sell hits 409 matching 1st save; lists sync confirms no remote trade -> auto-retries.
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
  // Phone aligns holdings v1 (2000), but initial lists sync fails.
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')

  // PC sells 500 and saves holdings v2 (1500) + tradeLog.
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone's first lists sync finally succeeds while holdings remain at v1 (2000).
  await phone.syncLists()
  expect(await phone.use(() => phone.log().length)).toBe(1)
  expect(phone.holdings()[0].qty).toBe(2000)
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.baseTradeBatches).toEqual([])

  // Phone sells 500 -> must NOT treat PC's trade as already included in v1.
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
  phone.use(() =>
    phone.sync.registerHoldingsCloudSaveRuntime('me', {
      isCloudEnabled: () => true,
      retry: () =>
        phone.use(() =>
          phone.sync.saveVersionedHoldings({
            portfolioId: 'me',
            holdings: phone.holdings(),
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
            syncLists: phone.syncListsCallback,
          })
        ),
    })
  )

  phone.online = false
  await phone.sell(500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')

  await pc.sell(500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Reconnect and ONLY run lists sync (simulating online/focus event — no manual phone.save()).
  phone.online = true
  trackingRecovery = true
  await phone.syncLists()
  await vi.waitFor(() => {
    expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe(
      'same-holdings-trades'
    )
  })
  expect(recoverySaveCalls).toBe(1)
})

it('Fix-2 M2b：409 檢查日誌遇 503 回 deferred，日誌恢復同步後（不手動呼叫 save）自動重送一次並跳衝突', async () => {
  await seedHost(TWO_STOCK_START)
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  expect(await phone.open()).toBe('adopt-cloud')

  let recoverySaveCalls = 0
  let trackingRecovery = false
  phone.use(() =>
    phone.sync.registerHoldingsCloudSaveRuntime('me', {
      isCloudEnabled: () => true,
      retry: () =>
        phone.use(() =>
          phone.sync.saveVersionedHoldings({
            portfolioId: 'me',
            holdings: phone.holdings(),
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
            syncLists: phone.syncListsCallback,
          })
        ),
    })
  )

  phone.online = false
  await phone.sellCode('2330', '台積電', 500, 980, '2026-12-30T02:00:00.000Z')
  expect(await phone.save()).toBe('deferred')
  await phone.sellCode('2317', '鴻海', 100, 195, '2026-12-30T02:01:00.000Z')
  expect(await phone.save()).toBe('deferred')

  await pc.sellCode('2330', '台積電', 500, 990, '2026-12-30T02:05:00.000Z')
  expect(await pc.save()).toBe('saved')

  phone.online = true
  const first = await phone.saveWithFetch(async (url, init) => {
    if (String(url).includes('portfolio-lists')) {
      return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
    }
    return callHost(url, init)
  })
  expect(first.status).toBe('deferred')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()

  trackingRecovery = true
  await phone.syncLists()
  await vi.waitFor(() => {
    expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict?.kind).toBe('concurrent')
  })
  expect(recoverySaveCalls).toBe(1)
})

it('Fix-2 m1：採用主機持股（已含電腦成交），日誌尚未到就記下一批且回應斷掉，重送照舊安靜', async () => {
  await seedHost()
  const pc = await makeDevice('電腦')
  const phone = await makeDevice('手機')
  expect(await pc.open()).toBe('adopt-cloud')
  await pc.sell(500, 990, '2026-12-30T02:00:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone adopts v2 (1500) before tradeLog arrives.
  expect(await phone.open({ skipListsSyncAfter: true })).toBe('adopt-cloud')
  expect(phone.holdings()[0].qty).toBe(1500)
  expect(await phone.use(() => phone.log().length)).toBe(0)

  // Phone immediately sells 500 (1000); save-holdings lands on host (v3) then HTTP response drops.
  await phone.sell(500, 980, '2026-12-30T02:05:00.000Z')
  let dropped = false
  const dropOnlySave = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}
    const res = await callHost(url, init)
    if (!dropped && String(url).includes('brain') && body.action === 'save-holdings') {
      dropped = true
      throw new TypeError('network dropped after save')
    }
    return res
  }
  const first = await phone.saveWithFetch(dropOnlySave)
  expect(first.status).toBe('deferred')

  // Retry hits 409 matching local -> must recognize PC's trade was already in v2 and stay clean.
  expect(await phone.save()).toBe('clean')
  expect(phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict).toBeNull()
})

it('Fix-2 m3：「我對過了」只清掉橫幅列出的批次（完整存超過 20 筆），橫幅出現後才記的留在未存', async () => {
  // Part A: full uncapped batch stamps persist even when display snapshot is capped at 20.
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
      baseTradeBatches: [],
    },
    phoneA.storage
  )
  const storedA = phoneA.sync.readHoldingsSyncMeta('me', phoneA.storage)
  expect(storedA?.conflict?.localTrades).toHaveLength(20)
  expect(storedA?.conflict?.localTradeBatches).toHaveLength(22)
  expect(storedA?.conflict?.remoteTrades).toHaveLength(20)
  expect(storedA?.conflict?.remoteTradeBatches).toHaveLength(21)

  // Part B: trade recorded while banner is open stays unsaved after ack and catches next conflict.
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'gap-m3-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
  const { phone, pc } = await runSameOrDiff(500)

  // Phone records a second sell (100) while the first conflict banner (500 vs 500) is still open.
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
  expect(ack.meta?.baseTradeBatches).toEqual(
    expect.arrayContaining(['2026-12-30T02:00:00.000Z', '2026-12-30T02:05:00.000Z'])
  )

  // PC also sells 100 and saves v3 (1400).
  await pc.sell(100, 995, '2026-12-30T02:11:00.000Z')
  expect(await pc.save()).toBe('saved')

  // Phone saves its second sell -> must catch the new 100 vs 100 same-holdings-trades conflict.
  expect(await phone.save()).toBe('conflict')
  const secondConflict = phone.sync.readHoldingsSyncMeta('me', phone.storage)?.conflict
  expect(secondConflict?.kind).toBe('same-holdings-trades')
  expect(secondConflict?.localTrades.map((t) => t.qty)).toEqual([100])
  expect(secondConflict?.remoteTrades.map((t) => t.qty)).toEqual([100])
})

it('Fix-2 m4：快速連記兩批，第一批較晚收到成功回應時要移出 unsavedTradeBatches 並加入 baseTradeBatches', async () => {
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
      syncLists: phone.syncListsCallback,
    })
  )
  await firstStarted

  // While save 1 is in flight, user records batch 2 (making save 1 superseded).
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
  expect(afterFirst?.baseTradeBatches).toContain('2026-12-30T02:00:00.000Z')
  expect(afterFirst?.unsavedTradeBatches).toEqual(['2026-12-30T02:01:00.000Z'])
})

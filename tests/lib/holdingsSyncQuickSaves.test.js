// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  adoptCloudHoldingsLocally,
  arbitrateHoldingsBootstrap,
  clearConflictCloudHoldings,
  createCleanHoldingsSyncMeta,
  markHoldingsSyncDirty,
  readHoldingsSyncMeta,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
  }
}

function createRng(seed) {
  let state = seed | 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const makeHoldings = (n) => [{ code: '2330', name: '台積電', qty: 1000 * n, cost: 100 }]

async function runQuickSaveScenario(seed, saveCount) {
  const pid = `qs-${seed}-${saveCount}`
  const random = createRng(seed)
  const storage = createMemoryStorage()
  const wait = (maxMs) =>
    new Promise((resolve) => setTimeout(resolve, Math.floor(random() * maxMs)))

  let version = 1
  let hostRows = makeHoldings(1)
  let seq = 0

  const fetchImpl = async (_url, init = {}) => {
    await wait(3)
    const body = init?.body ? JSON.parse(init.body) : {}
    let reply
    if (body.action === 'save-holdings') {
      if (body.expectedVersion !== `v${version}`) {
        reply = { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
      } else {
        hostRows = body.data
        version += 1
        const nextVersion = `v${version}`
        reply = { ok: true, status: 200, json: async () => ({ ok: true, version: nextVersion }) }
      }
    } else {
      const snapshot = { holdings: hostRows, version: `v${version}` }
      reply = { ok: true, status: 200, json: async () => snapshot }
    }
    await wait(3)
    return reply
  }

  writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', makeHoldings(1)), storage)
  clearConflictCloudHoldings(pid)

  const jobs = []
  for (let i = 1; i <= saveCount; i += 1) {
    const data = makeHoldings(1 + i)
    storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(data))
    const mySeq = ++seq
    if (!readHoldingsSyncMeta(pid, storage)?.conflict) {
      jobs.push(
        saveVersionedHoldings({
          portfolioId: pid,
          holdings: data,
          storage,
          fetchImpl,
          canCommit: () => mySeq === seq,
        })
      )
    }
    await wait(5)
  }

  await Promise.all(jobs)
  const meta = readHoldingsSyncMeta(pid, storage)
  return {
    conflict: Boolean(meta?.conflict),
    hostMatchesLatest:
      stableHashHoldingsForCloudSync(hostRows) ===
      stableHashHoldingsForCloudSync(makeHoldings(1 + saveCount)),
  }
}

describe('lib/holdingsSync quick-save race closure', () => {
  afterEach(() => {
    __resetHoldingsCloudSyncRuntimeForTests()
  })

  it('converges 2, 3, and 4 concurrent quick saves with zero false conflicts across 60 seeds', async () => {
    for (const saveCount of [2, 3, 4]) {
      const results = await Promise.all(
        Array.from({ length: 60 }, (_, idx) =>
          runQuickSaveScenario(1000 * saveCount + idx, saveCount)
        )
      )
      expect(results.filter((r) => r.conflict)).toHaveLength(0)
      expect(results.filter((r) => !r.hostMatchesLatest)).toHaveLength(0)
    }
  })

  it('raises a concurrent conflict and refuses to overwrite when another device wrote an unknown snapshot', async () => {
    const pid = 'qs-other-device'
    const storage = createMemoryStorage()
    const base = makeHoldings(1)
    const localEdit = makeHoldings(2)
    const otherDevice = [{ code: '2317', name: '鴻海', qty: 5000, cost: 150 }]

    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', base), storage)
    storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(localEdit))

    let saveCalls = 0
    const fetchImpl = async (_url, init = {}) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'save-holdings') {
        saveCalls += 1
        return { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
      }
      return { ok: true, status: 200, json: async () => ({ holdings: otherDevice, version: 'v2' }) }
    }

    const result = await saveVersionedHoldings({
      portfolioId: pid,
      holdings: localEdit,
      storage,
      fetchImpl,
    })

    expect(saveCalls).toBe(1)
    expect(result.status).toBe('conflict')
    expect(result.meta?.conflict?.kind).toBe('concurrent')
  })

  it('clears remembered sent fingerprints after adoptCloudHoldingsLocally', async () => {
    const pid = 'qs-adopt-clear'
    const storage = createMemoryStorage()
    const base = makeHoldings(1)
    const oldLocalSent = makeHoldings(2)
    const adoptedCloud = makeHoldings(3)
    const nextLocalEdit = makeHoldings(4)

    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', base), storage)
    storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(oldLocalSent))

    // Step 1: this device sends `oldLocalSent` (remembered under v1).
    await saveVersionedHoldings({
      portfolioId: pid,
      holdings: oldLocalSent,
      storage,
      fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
    })

    // Step 2: user adopts cloud holdings (`v2`), which must clear remembered sent fingerprints.
    await adoptCloudHoldingsLocally({
      portfolioId: pid,
      storage,
      persistHoldings: async (rows) =>
        storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(rows)),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ holdings: adoptedCloud, version: 'v2' }),
      }),
    })

    // Step 3: another device later writes `oldLocalSent` at `v3`; saving locally must conflict.
    storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(nextLocalEdit))
    let saveCalls = 0
    const result = await saveVersionedHoldings({
      portfolioId: pid,
      holdings: nextLocalEdit,
      storage,
      fetchImpl: async (_url, init = {}) => {
        const body = init?.body ? JSON.parse(init.body) : {}
        if (body.action === 'save-holdings') {
          saveCalls += 1
          return { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: oldLocalSent, version: 'v3' }),
        }
      },
    })

    expect(saveCalls).toBe(1)
    expect(result.status).toBe('conflict')
    expect(result.meta?.conflict?.kind).toBe('concurrent')
  })

  it('isolates sent fingerprints per device storage so device A never overwrites device B', async () => {
    const pid = 'me'
    const storageA = createMemoryStorage()
    const storageB = createMemoryStorage()
    let version = 1
    let hostRows = makeHoldings(1)

    const hostFetch = async (_url, init = {}) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action === 'save-holdings') {
        if (body.expectedVersion !== `v${version}`) {
          return { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
        }
        hostRows = body.data
        version += 1
        return { ok: true, status: 200, json: async () => ({ ok: true, version: `v${version}` }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ holdings: hostRows, version: `v${version}` }),
      }
    }

    // Both devices start synced at v1.
    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', makeHoldings(1)), storageA)
    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', makeHoldings(1)), storageB)

    // Device A saves 1 (initial) -> 2.
    storageA.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(makeHoldings(1)))
    await saveVersionedHoldings({
      portfolioId: pid,
      holdings: makeHoldings(1),
      storage: storageA,
      fetchImpl: hostFetch,
    })
    storageA.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(makeHoldings(2)))
    await saveVersionedHoldings({
      portfolioId: pid,
      holdings: makeHoldings(2),
      storage: storageA,
      fetchImpl: hostFetch,
    })

    // Device B loads current host snapshot and saves 30.
    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta(`v${version}`, hostRows), storageB)
    storageB.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(makeHoldings(30)))
    const resB = await saveVersionedHoldings({
      portfolioId: pid,
      holdings: makeHoldings(30),
      storage: storageB,
      fetchImpl: hostFetch,
    })
    expect(resB.status).toBe('saved')

    // Device A saves 4 from its stale base; B's 30 must NOT be treated as A's own send.
    storageA.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(makeHoldings(4)))
    const resA = await saveVersionedHoldings({
      portfolioId: pid,
      holdings: makeHoldings(4),
      storage: storageA,
      fetchImpl: hostFetch,
    })
    expect(resA.status).toBe('conflict')
    expect(resA.meta?.conflict?.kind).toBe('concurrent')
    expect(stableHashHoldingsForCloudSync(hostRows)).toBe(
      stableHashHoldingsForCloudSync(makeHoldings(30))
    )
  })

  describe('an older save is confirmed after a newer one was made', () => {
    const sent = makeHoldings(2)
    const newer = makeHoldings(3)

    async function confirmOlderSaveLate(pid, storage, extra = {}) {
      writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', makeHoldings(1)), storage)
      let superseded = false
      let confirm
      const job = saveVersionedHoldings({
        portfolioId: pid,
        holdings: sent,
        storage,
        fetchImpl: () => new Promise((resolve) => (confirm = resolve)),
        canCommit: () => !superseded,
        ...extra,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
      superseded = true
      storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(newer))
      markHoldingsSyncDirty(pid, newer, storage)
      confirm({ ok: true, status: 200, json: async () => ({ ok: true, version: 'v2' }) })
      await job
      return readHoldingsSyncMeta(pid, storage)
    }

    const reopen = (meta) =>
      arbitrateHoldingsBootstrap({
        localHoldings: newer,
        cloudHoldings: sent,
        cloudVersion: 'v2',
        cloudAvailable: true,
        localKeyExists: true,
        localIsSeedFallback: false,
        syncMeta: meta,
        now: '2026-12-30T01:00:00.000Z',
      })

    it('moves only the base forward, so a reload resends the newer rows without a banner', async () => {
      const meta = await confirmOlderSaveLate('qs-advance', createMemoryStorage(), {
        canAdvanceBase: () => true,
      })
      expect(meta).toMatchObject({ baseVersion: 'v2', dirty: true })
      expect(meta.conflict ?? null).toBeNull()
      expect(meta.baseFingerprint).toBe(stableHashHoldingsForCloudSync(sent))
      const opened = reopen(meta)
      expect(opened.nextMeta?.conflict ?? null).toBeNull()
      expect(opened.shouldAdoptCloud).toBe(false)
      expect(opened.canAutoSave).toBe(true)
    })

    it('leaves the base alone when a backup import has replaced the rows', async () => {
      const meta = await confirmOlderSaveLate('qs-import', createMemoryStorage(), {
        canAdvanceBase: () => false,
      })
      expect(meta.baseVersion).toBe('v1')
    })
  })

  it('stops after three resends when the host keeps moving, and asks instead', async () => {
    const pid = 'qs-retry-limit'
    const storage = createMemoryStorage()
    writeHoldingsSyncMeta(pid, createCleanHoldingsSyncMeta('v1', makeHoldings(1)), storage)
    const older = makeHoldings(2)
    let hostVersion = 1
    let saveCalls = 0
    const fetchImpl = async (_url, init = {}) => {
      const body = init?.body ? JSON.parse(init.body) : {}
      if (body.action !== 'save-holdings') {
        hostVersion += 1
        const snapshot = { holdings: older, version: `v${hostVersion}` }
        return { ok: true, status: 200, json: async () => snapshot }
      }
      saveCalls += 1
      if (saveCalls === 1) throw new Error('reply lost')
      return { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
    }
    await saveVersionedHoldings({ portfolioId: pid, holdings: older, storage, fetchImpl })
    storage.setItem(`pf-${pid}-holdings-v2`, JSON.stringify(makeHoldings(3)))
    const result = await saveVersionedHoldings({
      portfolioId: pid,
      holdings: makeHoldings(3),
      storage,
      fetchImpl,
    })
    expect(saveCalls).toBe(1 + 1 + 3)
    expect(result.status).toBe('conflict')
  })
})

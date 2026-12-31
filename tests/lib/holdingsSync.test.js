// @ts-check

import { describe, expect, it, vi } from 'vitest'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  arbitrateHoldingsBootstrap,
  clearConflictCloudHoldings,
  consumeImmediateHoldingsCloudSave,
  createCleanHoldingsSyncMeta,
  getHoldingsCloudSyncStatus,
  getHoldingsSyncKey,
  markHoldingsSyncDirty,
  overwriteCloudHoldingsWithLocal,
  readHoldingsSyncMeta,
  registerHoldingsCloudSaveRuntime,
  requestImmediateHoldingsCloudSave,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
  summarizeHoldingsConflictDiff,
  writeHoldingsPreMigrationBackup,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'

function createMemoryStorage(overrides = {}) {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
    ...overrides,
  }
}

const LOCAL = [{ code: '2330', name: '台積電', qty: 2, cost: 900 }]
const CLOUD = [{ code: '2330', name: '台積電', qty: 1, cost: 900 }]

function syncedMeta(overrides = {}) {
  return {
    ...createCleanHoldingsSyncMeta('cloud-v1', LOCAL),
    ...overrides,
  }
}

function arbitrate(overrides = {}) {
  return arbitrateHoldingsBootstrap({
    localHoldings: LOCAL,
    cloudHoldings: CLOUD,
    cloudVersion: 'cloud-v1',
    cloudAvailable: true,
    localKeyExists: true,
    localIsSeedFallback: false,
    syncMeta: syncedMeta(),
    now: '2026-07-19T05:00:00.000Z',
    ...overrides,
  })
}

describe('lib/holdingsSync.js versioned boot arbiter', () => {
  it('cloud token unchanged + local clean keeps local without saving', () => {
    const result = arbitrate()

    expect(result).toMatchObject({
      decision: 'keep-local',
      quadrant: 'unchanged-clean',
      shouldAdoptCloud: false,
      canAutoSave: false,
    })
  })

  it('cloud token unchanged + local dirty keeps local and permits one CAS save', () => {
    const result = arbitrate({ syncMeta: syncedMeta({ dirty: true }) })

    expect(result).toMatchObject({
      decision: 'keep-local',
      quadrant: 'unchanged-dirty',
      shouldAdoptCloud: false,
      canAutoSave: true,
    })
    expect(result.nextMeta).toMatchObject({ baseVersion: 'cloud-v1', dirty: true })
  })

  it('cloud token changed + local clean adopts cloud', () => {
    const result = arbitrate({ cloudVersion: 'cloud-v2' })

    expect(result).toMatchObject({
      decision: 'adopt-cloud',
      quadrant: 'changed-clean',
      shouldAdoptCloud: true,
      canAutoSave: false,
    })
  })

  it('cloud token changed + local dirty preserves local and records concurrent conflict', () => {
    const result = arbitrate({
      cloudVersion: 'cloud-v2',
      syncMeta: syncedMeta({ dirty: true }),
    })

    expect(result).toMatchObject({
      decision: 'conflict',
      quadrant: 'changed-dirty',
      shouldAdoptCloud: false,
      canAutoSave: false,
    })
    expect(result.nextMeta).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'cloud-v2',
        cloudFingerprint: stableHashHoldingsForCloudSync(CLOUD),
      },
    })
  })

  it('same content with a new token only advances metadata and clears dirty/conflict', () => {
    const result = arbitrate({
      cloudHoldings: LOCAL,
      cloudVersion: 'cloud-v2',
      syncMeta: syncedMeta({
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'cloud-v2',
          cloudFingerprint: stableHashHoldingsForCloudSync(LOCAL),
          detectedAt: '2026-07-19T04:59:00.000Z',
        },
      }),
    })

    expect(result).toMatchObject({
      decision: 'metadata-only',
      shouldAdoptCloud: false,
      canAutoSave: false,
      nextMeta: { baseVersion: 'cloud-v2', dirty: false, conflict: null },
    })
  })

  it('adopts a legitimate empty cloud snapshot when cloud changed and local is clean', () => {
    const result = arbitrate({ cloudHoldings: [], cloudVersion: 'cloud-v2' })

    expect(result).toMatchObject({
      decision: 'adopt-cloud',
      quadrant: 'changed-clean',
      shouldAdoptCloud: true,
    })
  })
})

describe('lib/holdingsSync.js conservative migration arbiter', () => {
  it('1/5 defers when cloud is degraded or unavailable', () => {
    const result = arbitrate({ syncMeta: null, cloudAvailable: false })

    expect(result).toMatchObject({ decision: 'defer', shouldWriteMeta: false })
  })

  it.each([
    ['the local key is absent', { localKeyExists: false, localIsSeedFallback: false }],
    [
      'local rows are only tagged seed fallback',
      { localKeyExists: true, localIsSeedFallback: true },
    ],
  ])('2/5 adopts clean cloud when %s', (_label, localState) => {
    const result = arbitrate({ syncMeta: null, ...localState })

    expect(result).toMatchObject({
      decision: 'adopt-cloud',
      migration: true,
      shouldAdoptCloud: true,
    })
  })

  it('3/5 keeps true local data dirty when cloud is a clean miss', () => {
    const result = arbitrate({ syncMeta: null, cloudHoldings: [], cloudVersion: null })

    expect(result).toMatchObject({
      decision: 'keep-local',
      migration: true,
      canAutoSave: true,
      nextMeta: { baseVersion: null, dirty: true, conflict: null },
    })
  })

  it('4/5 establishes a clean base without rewriting equal local content', () => {
    const result = arbitrate({
      syncMeta: null,
      cloudHoldings: LOCAL,
      cloudVersion: 'cloud-v8',
    })

    expect(result).toMatchObject({
      decision: 'metadata-only',
      migration: true,
      nextMeta: { baseVersion: 'cloud-v8', dirty: false, conflict: null },
    })
  })

  it('5/5 preserves a real empty local key against different non-empty cloud data', () => {
    const result = arbitrate({
      syncMeta: null,
      localHoldings: [],
      cloudHoldings: CLOUD,
      cloudVersion: 'cloud-v8',
      localKeyExists: true,
    })

    expect(result).toMatchObject({
      decision: 'conflict',
      migration: true,
      shouldAdoptCloud: false,
      canAutoSave: false,
      nextMeta: {
        baseVersion: 'cloud-v8',
        dirty: true,
        conflict: { kind: 'migration', cloudVersion: 'cloud-v8' },
      },
    })
  })
})

describe('lib/holdingsSync.js save response contract', () => {
  it('preserves cost-recovery evidence in the full holdings row sent for app-managed cloud persistence', async () => {
    const holdings = [
      {
        ...LOCAL[0],
        cost: null,
        replayedCostCandidate: 900,
        costRecoveryEvidence: 'strict-trade-log-replay-v1',
      },
    ]
    const values = new Map([
      [
        getHoldingsSyncKey('default'),
        JSON.stringify(createCleanHoldingsSyncMeta('cloud-v1', holdings)),
      ],
    ])
    const storage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    }
    let requestBody = null
    const fetchImpl = async (_url, init) => {
      requestBody = JSON.parse(String(init?.body || 'null'))
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, version: 'cloud-v2' }),
      }
    }

    const result = await saveVersionedHoldings({
      portfolioId: 'default',
      holdings,
      fetchImpl,
      storage,
    })

    expect(result).toMatchObject({ status: 'saved' })
    expect(requestBody).toMatchObject({
      action: 'save-holdings',
      data: [
        expect.objectContaining({
          cost: null,
          replayedCostCandidate: 900,
          costRecoveryEvidence: 'strict-trade-log-replay-v1',
        }),
      ],
    })
  })

  it('does not clear dirty state for a 200 response missing ok:true', async () => {
    const values = new Map([
      [getHoldingsSyncKey('default'), JSON.stringify(syncedMeta({ dirty: true }))],
    ])
    const storage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    }
    const fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ holdings: CLOUD, version: 'cloud-v2' }),
    })

    const result = await saveVersionedHoldings({
      portfolioId: 'default',
      holdings: LOCAL,
      fetchImpl,
      storage,
    })

    expect(result).toMatchObject({ status: 'deferred', meta: { dirty: true } })
    expect(JSON.parse(values.get(getHoldingsSyncKey('default')))).toMatchObject({
      baseVersion: 'cloud-v1',
      dirty: true,
    })
  })
})

describe('lib/holdingsSync.js pre-migration backup (F6 / design §6)', () => {
  it('snapshots local rows under a one-off backup key before any migration decision', () => {
    const storage = createMemoryStorage()
    const ok = writeHoldingsPreMigrationBackup('me', LOCAL, '2026-07-19T05:00:00.000Z', storage)
    expect(ok).toBe(true)
    const key = [...storage._map.keys()].find((k) => k.startsWith('holdings-pre-migration-me-'))
    expect(key).toBeTruthy()
    expect(JSON.parse(storage._map.get(key))).toEqual(LOCAL)
  })

  it('is a no-op when there are no real local rows to preserve', () => {
    const storage = createMemoryStorage()
    expect(writeHoldingsPreMigrationBackup('me', [], 'ts', storage)).toBe(false)
    expect(writeHoldingsPreMigrationBackup('me', null, 'ts', storage)).toBe(false)
    expect(storage._map.size).toBe(0)
  })

  it('returns false (never throws) when storage rejects the write (quota)', () => {
    const storage = createMemoryStorage({
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    })
    expect(() => writeHoldingsPreMigrationBackup('me', LOCAL, 'ts', storage)).not.toThrow()
    expect(writeHoldingsPreMigrationBackup('me', LOCAL, 'ts', storage)).toBe(false)
  })
})

describe('lib/holdingsSync.js vanished cloud file guard (C-fix-9 Item 3)', () => {
  it('raises a conflict instead of wiping a synced non-empty local book when cloud returns empty with null version', () => {
    const result = arbitrate({
      syncMeta: createCleanHoldingsSyncMeta('v5', LOCAL),
      localHoldings: LOCAL,
      cloudHoldings: [],
      cloudVersion: null,
      localKeyExists: true,
    })

    expect(result).toMatchObject({
      decision: 'conflict',
      shouldAdoptCloud: false,
      canAutoSave: false,
      nextMeta: {
        dirty: true,
        conflict: { kind: 'concurrent', cloudVersion: null },
      },
    })

    // Once the host file returns, the conflict clears automatically.
    const recovered = arbitrate({
      syncMeta: result.nextMeta,
      localHoldings: LOCAL,
      cloudHoldings: LOCAL,
      cloudVersion: 'v5',
      localKeyExists: true,
    })
    expect(recovered).toMatchObject({
      decision: 'metadata-only',
      nextMeta: { dirty: false, conflict: null, baseVersion: 'v5' },
    })
  })

  it('still adopts an intentional empty cloud list when cloud carries a version token', () => {
    const result = arbitrate({
      syncMeta: createCleanHoldingsSyncMeta('v5', LOCAL),
      localHoldings: LOCAL,
      cloudHoldings: [],
      cloudVersion: 'v6',
      localKeyExists: true,
    })

    expect(result).toMatchObject({
      decision: 'adopt-cloud',
      shouldAdoptCloud: true,
      nextMeta: { baseVersion: 'v6', dirty: false, conflict: null },
    })
  })

  it('preserves fresh-browser behavior when syncMeta is null and cloud is empty', () => {
    const result = arbitrate({
      syncMeta: null,
      localHoldings: LOCAL,
      cloudHoldings: [],
      cloudVersion: null,
      localKeyExists: false,
    })
    expect(result).toMatchObject({
      decision: 'adopt-cloud',
      shouldAdoptCloud: true,
    })
  })
})

describe('lib/holdingsSync.js same-version 409 shrink & post-empty buy (C-fix-11 Item 3)', () => {
  it('classifies 2->0 same-version 409 as shrink, confirms empty via overwrite, and auto-confirms next buy', async () => {
    const two = [
      { code: '9901', name: '測試甲', qty: 1000, cost: 100 },
      { code: '9902', name: '測試乙', qty: 2000, cost: 50 },
    ]
    const storage = createMemoryStorage()
    storage.setItem(
      getHoldingsSyncKey('me'),
      JSON.stringify(createCleanHoldingsSyncMeta('v1', two))
    )
    let cloud = { holdings: two, version: 'v1' }
    const bodies = []
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      bodies.push(body)
      if (body.action === 'load-holdings') {
        return { ok: true, status: 200, json: async () => cloud }
      }
      if (body.action === 'save-holdings') {
        if (body.data.length === 0 && !body.confirmEmpty) {
          return { ok: false, status: 409, json: async () => ({ error: 'empty-blocked' }) }
        }
        if (cloud.holdings.length === 0 && body.data.length > 0 && !body.confirmEmpty) {
          return { ok: false, status: 409, json: async () => ({ error: 'prior-evidence' }) }
        }
        cloud = { holdings: body.data, version: `v${Number(cloud.version.slice(1)) + 1}` }
        return { ok: true, status: 200, json: async () => ({ ok: true, version: cloud.version }) }
      }
      throw new Error(`unexpected action ${body.action}`)
    }

    // 1. Sell all 2 -> 0: hits same-version 409 -> shrink conflict (not concurrent)
    const soldOut = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: [],
      fetchImpl,
      storage,
    })
    expect(soldOut).toMatchObject({
      status: 'conflict',
      meta: { conflict: { kind: 'shrink', cloudCount: 2, localCount: 0 } },
    })

    // 2. Confirm overwrite: sends confirmEmpty=true and saves empty baseFingerprint='[]'
    const confirmed = await overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: [],
      fetchImpl,
      storage,
    })
    expect(confirmed).toMatchObject({
      status: 'saved',
      meta: { baseVersion: 'v2', baseFingerprint: '[]', dirty: false, conflict: null },
    })

    // 3. Re-buy 1 stock on empty cloud: auto-retries once with confirmEmpty=true, NO conflict!
    const bought = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: [{ code: '9903', name: '測試丙', qty: 1000, cost: 80 }],
      fetchImpl,
      storage,
    })
    expect(bought).toMatchObject({
      status: 'saved',
      meta: { baseVersion: 'v3', dirty: false, conflict: null },
    })
    expect(bodies.at(-1)).toMatchObject({
      action: 'save-holdings',
      expectedVersion: 'v2',
      confirmEmpty: true,
    })
  })

  it('classifies 5->2 same-version 409 as shrink and keeps version-mismatch 409 as concurrent', async () => {
    const five = ['9901', '9902', '9903', '9904', '9905'].map((code) => ({
      code,
      name: `測${code}`,
      qty: 1000,
      cost: 10,
    }))
    const two = five.slice(0, 2)
    const storage = createMemoryStorage()
    storage.setItem(
      getHoldingsSyncKey('me'),
      JSON.stringify(createCleanHoldingsSyncMeta('v5', five))
    )
    let cloudVersion = 'v5'
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: five, version: cloudVersion }),
        }
      }
      return { ok: false, status: 409, json: async () => ({ error: 'guard' }) }
    }

    const shrink = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: two,
      fetchImpl,
      storage,
    })
    expect(shrink).toMatchObject({
      status: 'conflict',
      meta: { conflict: { kind: 'shrink', cloudCount: 5, localCount: 2 } },
    })

    cloudVersion = 'v6'
    const concurrent = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: two,
      fetchImpl,
      storage,
    })
    expect(concurrent).toMatchObject({
      status: 'conflict',
      meta: { conflict: { kind: 'concurrent' } },
    })
  })

  it('summarizes local-only, cloud-only, and qty-changed rows capped at 5 per bucket', () => {
    const local = [
      ...['9901', '9902', '9903', '9904', '9905', '9906', '9907'].map((code) => ({
        code,
        name: `本${code}`,
        qty: 1000,
      })),
      { code: '2330', name: '台積電', qty: 2000 },
    ]
    const cloud = [
      { code: '9910', name: '雲9910', qty: 500 },
      { code: '2330', name: '台積電', qty: 1000 },
    ]
    const diff = summarizeHoldingsConflictDiff(local, cloud)
    expect(diff.localOnly).toHaveLength(5)
    expect(diff.localOnlyMore).toBe(2)
    expect(diff.cloudOnly).toEqual([{ code: '9910', name: '雲9910', qty: 500 }])
    expect(diff.qtyChanged).toEqual([
      { code: '2330', name: '台積電', localQty: 2000, cloudQty: 1000 },
    ])

    const arb = arbitrate({
      cloudVersion: 'cloud-v2',
      localHoldings: local,
      cloudHoldings: cloud,
      syncMeta: syncedMeta({ dirty: true }),
    })
    expect(arb.nextMeta.conflict.diff).toEqual(diff)
  })
})

describe('lib/holdingsSync.js lost-response recovery (C-fix-11 Item 2)', () => {
  it('auto-recovers without conflict when the previous save landed on host before its response dropped', async () => {
    const start = [{ code: '9901', name: '測試甲', qty: 1000, cost: 100 }]
    const firstTrade = [...start, { code: '9902', name: '測試乙', qty: 1000, cost: 50 }]
    const secondTrade = [...firstTrade, { code: '9903', name: '測試丙', qty: 1000, cost: 80 }]
    const storage = createMemoryStorage()
    storage.setItem(
      getHoldingsSyncKey('me'),
      JSON.stringify(createCleanHoldingsSyncMeta('v1', start))
    )
    let cloud = { holdings: start, version: 'v1' }
    let dropFirstResponse = true
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      if (body.action === 'load-holdings') {
        return { ok: true, status: 200, json: async () => cloud }
      }
      if (body.action === 'save-holdings') {
        if (body.expectedVersion !== cloud.version) {
          return { ok: false, status: 409, json: async () => ({ error: 'version-conflict' }) }
        }
        cloud = { holdings: body.data, version: `v${Number(cloud.version.slice(1)) + 1}` }
        if (dropFirstResponse) {
          dropFirstResponse = false
          throw new Error('network dropped after write')
        }
        return { ok: true, status: 200, json: async () => ({ ok: true, version: cloud.version }) }
      }
      throw new Error(`unexpected ${body.action}`)
    }

    const firstResult = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: firstTrade,
      fetchImpl,
      storage,
    })
    expect(firstResult.status).toBe('deferred')
    expect(cloud.version).toBe('v2')

    const secondResult = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: secondTrade,
      fetchImpl,
      storage,
    })
    expect(secondResult).toMatchObject({
      status: 'saved',
      meta: { baseVersion: 'v3', dirty: false, conflict: null },
    })
    expect(cloud.holdings).toHaveLength(3)
  })
})

describe('lib/holdingsSync.js dynamic conflict banner diff (C-fix-16 major)', () => {
  it('recomputes localOnly and localCount when buying or selling during an active conflict, and marks diffIncomplete after memory cache is lost', async () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    const storage = createMemoryStorage()
    const cloudHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 900 }]
    const firstLocal = [
      { code: '2330', name: '台積電', qty: 2000, cost: 900 },
      { code: '9901', name: '測試甲', qty: 1000, cost: 50 },
    ]
    storage.setItem(
      getHoldingsSyncKey('me'),
      JSON.stringify(createCleanHoldingsSyncMeta('v1', cloudHoldings))
    )
    const fetchImpl = async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'))
      if (body.action === 'save-holdings') {
        return { ok: false, status: 409, json: async () => ({ error: 'version-conflict' }) }
      }
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: cloudHoldings, version: 'v2' }),
        }
      }
      throw new Error(`unexpected ${body.action}`)
    }

    const conflicted = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: firstLocal,
      fetchImpl,
      storage,
    })
    expect(conflicted.status).toBe('conflict')
    expect(conflicted.meta.conflict.diff.localOnly.map((row) => row.code)).toEqual(['9901'])

    // Buy 1101 while banner is still open -> diff adds 1101
    const bought = [...firstLocal, { code: '1101', name: '測試乙', qty: 3000, cost: 30 }]
    const afterBuy = markHoldingsSyncDirty('me', bought, storage)
    expect(afterBuy.conflict.localCount).toBe(3)
    expect(afterBuy.conflict.diffIncomplete).toBeUndefined()
    expect(afterBuy.conflict.diff.localOnly.map((row) => row.code)).toEqual(['9901', '1101'])

    // Sell 9901 while banner is still open -> diff drops 9901
    const sold = [cloudHoldings[0], { code: '1101', name: '測試乙', qty: 3000, cost: 30 }]
    const afterSell = markHoldingsSyncDirty('me', sold, storage)
    expect(afterSell.conflict.localCount).toBe(2)
    expect(afterSell.conflict.diff.localOnly.map((row) => row.code)).toEqual(['1101'])

    // Simulate reload where in-memory cloud holdings cache is gone
    clearConflictCloudHoldings('me')
    const afterReloadEdit = markHoldingsSyncDirty('me', bought, storage)
    expect(afterReloadEdit.conflict.diffIncomplete).toBe(true)
    expect(afterReloadEdit.conflict.diff).toBeUndefined()
    expect(afterReloadEdit.conflict.localCount).toBe(3)
    expect(storage.getItem(getHoldingsSyncKey('me'))).not.toContain('cloudHoldings')
  })

  it('C-fix-16 round 2 A: reads live isCloudEnabled and never short-circuits owner immediate saves', () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    try {
      let ownerEnabled = false
      const unregisterOwner = registerHoldingsCloudSaveRuntime('me', {
        isCloudEnabled: () => ownerEnabled,
        retry: () => {},
      })
      requestImmediateHoldingsCloudSave('me')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      expect(consumeImmediateHoldingsCloudSave('me')).toBe(true)

      ownerEnabled = true
      requestImmediateHoldingsCloudSave('me')
      expect(getHoldingsCloudSyncStatus('me')).toBe('saving')
      expect(consumeImmediateHoldingsCloudSave('me')).toBe(true)
      unregisterOwner()

      let nonOwnerEnabled = false
      const unregisterNonOwner = registerHoldingsCloudSaveRuntime('demoinsider', {
        isCloudEnabled: () => nonOwnerEnabled,
        retry: () => {},
      })
      requestImmediateHoldingsCloudSave('demoinsider')
      expect(getHoldingsCloudSyncStatus('demoinsider')).toBe('local-only')
      expect(consumeImmediateHoldingsCloudSave('demoinsider')).toBe(false)

      nonOwnerEnabled = true
      requestImmediateHoldingsCloudSave('demoinsider')
      expect(getHoldingsCloudSyncStatus('demoinsider')).toBe('saving')
      expect(consumeImmediateHoldingsCloudSave('demoinsider')).toBe(true)
      unregisterNonOwner()
    } finally {
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('F3 final minor 2: returns clean without conflict when 409 reconcile sees host already matches latest stored local holdings', async () => {
    const storage = createMemoryStorage()
    const staleHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
    const latestHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900 },
      { code: '9902', name: '測試乙', qty: 3000, cost: 50 },
    ]
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', staleHoldings), storage)
    storage.setItem('pf-me-holdings-v2', JSON.stringify(latestHoldings))

    const fetchImpl = vi.fn(async (_url, init = {}) => {
      const body = JSON.parse(init.body)
      if (body.action === 'save-holdings') {
        return { ok: false, status: 409, json: async () => ({ error: 'version mismatch' }) }
      }
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: latestHoldings, version: 'v2' }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })

    const onMetaChange = vi.fn()
    const result = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: staleHoldings,
      fetchImpl,
      storage,
      onMetaChange,
    })

    expect(result.status).toBe('clean')
    expect(result.meta?.conflict).toBeNull()
    expect(result.meta?.baseVersion).toBe('v2')
    expect(readHoldingsSyncMeta('me', storage)?.conflict).toBeNull()
    expect(readHoldingsSyncMeta('me', storage)?.baseVersion).toBe('v2')
    expect(onMetaChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseVersion: 'v2', dirty: false, conflict: null })
    )
  })

  it('Fix-10 bug 1: returns migration conflict when syncMeta has null base and no unsaved trade batches', async () => {
    const storage = createMemoryStorage()
    const localHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 900 }]
    const cloudHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900 }]
    writeHoldingsSyncMeta(
      'me',
      {
        schemaVersion: 1,
        baseVersion: null,
        baseFingerprint: null,
        pendingFingerprint: null,
        dirty: false,
        conflict: null,
      },
      storage
    )

    const fetchImpl = vi.fn(async (_url, init = {}) => {
      const body = JSON.parse(init.body)
      if (body.action === 'load-holdings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ holdings: cloudHoldings, version: 'v1', tradeReceipts: [] }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    })

    const result = await saveVersionedHoldings({
      portfolioId: 'me',
      holdings: localHoldings,
      fetchImpl,
      storage,
    })

    expect(result.status).toBe('conflict')
    expect(result.meta?.conflict?.kind).toBe('migration')
    expect(readHoldingsSyncMeta('me', storage)?.conflict?.kind).toBe('migration')
  })
})

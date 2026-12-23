// @ts-check

import { describe, expect, it } from 'vitest'
import {
  arbitrateHoldingsBootstrap,
  createCleanHoldingsSyncMeta,
  getHoldingsSyncKey,
  saveVersionedHoldings,
  stableHashHoldingsForCloudSync,
  writeHoldingsPreMigrationBackup,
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

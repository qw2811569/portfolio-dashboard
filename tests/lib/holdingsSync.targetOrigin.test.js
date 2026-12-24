// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  adoptCloudHoldingsLocally,
  getHoldingsStorageKey,
  mergeHoldingsTargetOrigin,
  overwriteCloudHoldingsWithLocal,
  stableHashHoldingsForCloudSync,
} from '../../src/lib/holdingsSync.js'
import {
  createPersonalTargetOrigin,
  hasPersonalTargetOrigin,
} from '../../src/lib/targetProvenance.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(String(k), String(v)),
    removeItem: (k) => map.delete(String(k)),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size
    },
    clear: () => map.clear(),
  }
}

describe('holdingsSync targetOrigin preservation (F2-fix-1)', () => {
  const origin = createPersonalTargetOrigin('9901', 120)

  it('keeps stableHashHoldingsForCloudSync identical with or without targetOrigin', () => {
    const withoutOrigin = [{ code: '9901', name: '甲股', qty: 1000, cost: 100, targetPrice: 120 }]
    const withOrigin = [{ ...withoutOrigin[0], targetOrigin: origin }]
    expect(stableHashHoldingsForCloudSync(withOrigin)).toBe(
      stableHashHoldingsForCloudSync(withoutOrigin)
    )
  })

  it('preserves origin when code and targetPrice match, and drops it when targetPrice changes', () => {
    const local = [
      { code: '9901', name: '甲股', qty: 1000, cost: 100, targetPrice: 120, targetOrigin: origin },
    ]
    const cloudSameTarget = [{ code: '9901', name: '甲股', qty: 2000, cost: 100, targetPrice: 120 }]
    const mergedSame = mergeHoldingsTargetOrigin(cloudSameTarget, local)
    expect(mergedSame[0].qty).toBe(2000)
    expect(hasPersonalTargetOrigin(mergedSame[0], '9901')).toBe(true)

    const cloudNewTarget = [{ code: '9901', name: '甲股', qty: 2000, cost: 100, targetPrice: 135 }]
    const mergedNew = mergeHoldingsTargetOrigin(cloudNewTarget, local)
    expect(hasPersonalTargetOrigin(mergedNew[0], '9901')).toBe(false)

    // Reverse direction: cloud has origin, local does not
    const mergedReverse = mergeHoldingsTargetOrigin(
      cloudSameTarget.map((r) => ({ ...r, qty: 1500 })),
      local
    )
    expect(hasPersonalTargetOrigin(mergedReverse[0], '9901')).toBe(true)

    // Does not overwrite an already-valid incoming origin
    const altOrigin = createPersonalTargetOrigin('9901', 120, 'thesis-form')
    const incomingWithOrigin = [
      {
        code: '9901',
        name: '甲股',
        qty: 2000,
        cost: 100,
        targetPrice: 120,
        targetOrigin: altOrigin,
      },
    ]
    expect(mergeHoldingsTargetOrigin(incomingWithOrigin, local)).toBe(incomingWithOrigin)
  })

  it('adoptCloudHoldingsLocally persists and returns identical rows with preserved local targetOrigin', async () => {
    const storage = createMemoryStorage({
      [getHoldingsStorageKey('me')]: JSON.stringify([
        {
          code: '9901',
          name: '甲股',
          qty: 1000,
          cost: 100,
          targetPrice: 120,
          targetOrigin: origin,
        },
      ]),
    })
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        version: 'v2',
        holdings: [{ code: '9901', name: '甲股', qty: 2000, cost: 100, targetPrice: 120 }],
      }),
    }))
    let persisted = null
    const result = await adoptCloudHoldingsLocally({
      portfolioId: 'me',
      fetchImpl,
      storage,
      persistHoldings: async (rows) => {
        persisted = rows
      },
    })
    expect(result.status).toBe('adopted')
    expect(persisted).toEqual(result.holdings)
    expect(result.holdings[0].qty).toBe(2000)
    expect(hasPersonalTargetOrigin(result.holdings[0], '9901')).toBe(true)

    // Changed targetPrice on cloud must NOT inherit old origin
    const fetchChangedTarget = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        version: 'v3',
        holdings: [{ code: '9901', name: '甲股', qty: 2000, cost: 100, targetPrice: 150 }],
      }),
    }))
    const changedResult = await adoptCloudHoldingsLocally({
      portfolioId: 'me',
      fetchImpl: fetchChangedTarget,
      storage,
      persistHoldings: async (rows) => {
        persisted = rows
      },
    })
    expect(hasPersonalTargetOrigin(changedResult.holdings[0], '9901')).toBe(false)
    expect(persisted).toEqual(changedResult.holdings)
  })

  it('overwriteCloudHoldingsWithLocal preserves cloud targetOrigin onto local rows', async () => {
    const storage = createMemoryStorage()
    const localRows = [{ code: '9901', name: '甲股', qty: 1000, cost: 100, targetPrice: 120 }]
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        version: 'v2',
        holdings: [
          {
            code: '9901',
            name: '甲股',
            qty: 1000,
            cost: 100,
            targetPrice: 120,
            targetOrigin: origin,
          },
        ],
      }),
    }))
    const result = await overwriteCloudHoldingsWithLocal({
      portfolioId: 'me',
      holdings: localRows,
      fetchImpl,
      storage,
    })
    expect(result.status).toBe('clean')
    expect(hasPersonalTargetOrigin(result.holdings[0], '9901')).toBe(true)
  })
})

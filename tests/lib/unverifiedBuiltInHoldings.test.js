import { describe, expect, it } from 'vitest'
import { OWNER_PORTFOLIO_ID } from '../../src/constants.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import {
  createCleanHoldingsSyncMeta,
  stableHashHoldingsForCloudSync,
} from '../../src/lib/holdingsSync.js'
import { getPortfolioFallback, isUnverifiedBuiltInHoldings } from '../../src/lib/portfolioUtils.js'

function getNormalizedBuiltIn() {
  return normalizeHoldings(getPortfolioFallback(OWNER_PORTFOLIO_ID, 'holdings-v2'), {})
}

describe('isUnverifiedBuiltInHoldings', () => {
  const builtIn = getNormalizedBuiltIn()
  const cloudSample = [
    { code: '2330', name: '台積電', qty: 1000, cost: 900 },
    { code: '2454', name: '聯發科', qty: 500, cost: 1200 },
  ]
  const cloudSampleFingerprint = stableHashHoldingsForCloudSync(cloudSample)
  const emptyFingerprint = '[]'

  it('returns true when owner holds built-in list with no syncMeta or dirty unreconciled meta', () => {
    expect(isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, null)).toBe(true)
    // Backfill failure / offline / 500: dirty=true, baseVersion=null, baseFingerprint=null
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: null,
        baseFingerprint: null,
        dirty: true,
        conflict: null,
      })
    ).toBe(true)
  })

  it('returns true when migration conflict was recorded against a non-empty cloud list', () => {
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: cloudSampleFingerprint,
        dirty: true,
        conflict: {
          kind: 'migration',
          cloudVersion: 'v1',
          cloudFingerprint: cloudSampleFingerprint,
          detectedAt: '2026-12-23T12:00:00.000Z',
        },
      })
    ).toBe(true)
  })

  it('returns false when syncMeta carries a shrink conflict even if holdings match built-in', () => {
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: 'v5',
        baseFingerprint: cloudSampleFingerprint,
        dirty: true,
        conflict: {
          kind: 'shrink',
          cloudVersion: 'v5',
          cloudFingerprint: cloudSampleFingerprint,
          cloudCount: 5,
          localCount: 2,
          detectedAt: '2026-12-24T01:30:00.000Z',
        },
      })
    ).toBe(false)
  })

  it('returns false when syncMeta carries a concurrent conflict even if holdings match built-in', () => {
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: 'v5',
        baseFingerprint: cloudSampleFingerprint,
        dirty: true,
        conflict: {
          kind: 'concurrent',
          cloudVersion: 'v6',
          cloudFingerprint: cloudSampleFingerprint,
          detectedAt: '2026-12-24T00:30:00.000Z',
        },
      })
    ).toBe(false)
  })

  it('returns false when syncMeta is clean (already reconciled with cloud, including matching built-in)', () => {
    expect(
      isUnverifiedBuiltInHoldings(
        OWNER_PORTFOLIO_ID,
        builtIn,
        createCleanHoldingsSyncMeta('v1', builtIn)
      )
    ).toBe(false)
    expect(
      isUnverifiedBuiltInHoldings(
        OWNER_PORTFOLIO_ID,
        builtIn,
        createCleanHoldingsSyncMeta(null, builtIn)
      )
    ).toBe(false)
  })

  it('returns false when cloud was already reconciled at baseVersion v5 even if dirty and reverted to built-in', () => {
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: 'v5',
        baseFingerprint: cloudSampleFingerprint,
        dirty: true,
        conflict: null,
      })
    ).toBe(false)
  })

  it('returns false when cloud was confirmed empty (version null or v1)', () => {
    // Cloud empty, version null (baseFingerprint === '[]')
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: null,
        baseFingerprint: emptyFingerprint,
        dirty: false,
        conflict: null,
      })
    ).toBe(false)
    // Cloud empty, version v1 (migration conflict with cloudFingerprint === '[]')
    expect(
      isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, builtIn, {
        schemaVersion: 1,
        baseVersion: 'v1',
        baseFingerprint: emptyFingerprint,
        dirty: true,
        conflict: {
          kind: 'migration',
          cloudVersion: 'v1',
          cloudFingerprint: emptyFingerprint,
          detectedAt: '2026-12-23T12:00:00.000Z',
        },
      })
    ).toBe(false)
  })

  it('returns false for empty holdings, non-owner portfolios, or when a single holding qty changed', () => {
    expect(isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, [], null)).toBe(false)
    expect(isUnverifiedBuiltInHoldings('p-other', builtIn, null)).toBe(false)
    const edited = builtIn.map((row, idx) =>
      idx === 0 ? { ...row, qty: typeof row.qty === 'number' ? row.qty + 1 : 1 } : row
    )
    expect(isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, edited, null)).toBe(false)
    expect(isUnverifiedBuiltInHoldings(OWNER_PORTFOLIO_ID, [{ code: '9901', qty: 1 }], null)).toBe(
      false
    )
  })
})

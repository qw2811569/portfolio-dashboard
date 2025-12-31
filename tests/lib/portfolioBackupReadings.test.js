import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTFOLIO_ALIAS_TO_SUFFIX } from '../../src/constants.js'
import {
  collectPortfolioBackupStorageForExport,
  normalizeBackupStorage,
} from '../../src/lib/portfolioUtils.js'
import {
  encryptLocalStorageValue,
  readPortfolioFieldWithMigration,
} from '../../src/lib/localStorageCrypto.js'
import { readFieldOutcome } from '../../src/lib/portfolioReadings.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

const cases = [
  {
    field: 'analysisHistory',
    plain: [{ id: 'plain-a', aiInsight: 'A fallback' }],
    newer: [{ id: 'cipher-a', aiInsight: 'A newer' }],
    empty: [],
    invalid: [null, {}, [1], [{ __seedFallback: true }]],
  },
  {
    field: 'portfolioNotes',
    plain: { customNotes: 'A fallback' },
    newer: { customNotes: 'A newer', extension: 7 },
    empty: {},
    invalid: [
      null,
      [],
      { riskProfile: 3 },
      { preferences: false },
      { customNotes: {} },
      { __seedFallback: true },
    ],
  },
]
const snapshot = () =>
  Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => {
      const key = localStorage.key(i)
      return [key, localStorage.getItem(key)]
    })
  )
const mapStorage = (map) => ({ getItem: (key) => (key in map ? JSON.stringify(map[key]) : null) })
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('localStorage', createReportStorage())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('cipher-only export preserves all three fields without decrypting', async () => {
  const expectedStorage = {}
  for (const portfolioId of ['a-1', 'b-2', 'c-3']) {
    for (const [field, value] of [
      ['analysisHistory', [{ id: portfolioId, aiInsight: 'cipher history' }]],
      ['portfolioNotes', { customNotes: 'cipher notes' }],
      ['dailyReport', { id: portfolioId, aiInsight: 'cipher daily' }],
    ]) {
      const plainKey = `pf-${portfolioId}-${PORTFOLIO_ALIAS_TO_SUFFIX[field]}`
      const envelope = await encryptLocalStorageValue(value, {
        userIdentity: portfolioId,
        aad: plainKey,
      })
      expectedStorage[plainKey + '.encrypted'] = envelope
      localStorage.setItem(plainKey + '.encrypted', ` \n${JSON.stringify(envelope)}\n`)
    }
  }
  const before = snapshot()
  const decrypt = vi.spyOn(webcrypto.subtle, 'decrypt')
  const deriveKey = vi.spyOn(webcrypto.subtle, 'deriveKey')
  const write = vi.spyOn(localStorage, 'setItem')
  const remove = vi.spyOn(localStorage, 'removeItem')
  const result = await collectPortfolioBackupStorageForExport()
  expect(result).toEqual({
    storage: expectedStorage,
    unverifiedEncryptedSidecars: {},
    warnings: [],
  })
  expect(snapshot()).toEqual(before)
  expect(write).not.toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  expect(decrypt).not.toHaveBeenCalled()
  expect(deriveKey).not.toHaveBeenCalled()
})

it('live removal of B plaintext during A decrypt still archives B broken sidecar', async () => {
  const s = PORTFOLIO_ALIAS_TO_SUFFIX.analysisHistory
  const aKey = `pf-a-1-${s}`
  const bKey = `pf-b-2-${s}`
  const aEnvelope = await encryptLocalStorageValue([{ id: 'A newer' }], {
    userIdentity: 'a-1',
    aad: aKey,
  })
  localStorage.setItem(aKey, JSON.stringify([{ id: 'A plain' }]))
  localStorage.setItem(aKey + '.encrypted', JSON.stringify(aEnvelope))
  localStorage.setItem(bKey, JSON.stringify([{ id: 'B plain' }]))
  localStorage.setItem(bKey + '.encrypted', '{}')
  const decrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
  const seen = []
  vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
    seen.push('decrypt')
    localStorage.removeItem(bKey)
    return decrypt(...args)
  })
  const result = await collectPortfolioBackupStorageForExport()
  expect(seen.length).toBeGreaterThan(0)
  expect(localStorage.getItem(bKey)).toBeNull()
  expect(result.storage[bKey]).toEqual([{ id: 'B plain' }])
  expect(result.storage[bKey + '.encrypted']).toBeUndefined()
  expect(result.unverifiedEncryptedSidecars).toEqual({
    [bKey + '.encrypted']: { raw: '{}', reason: 'invalid-envelope' },
  })
})

it('daily plaintext JSON null with broken sidecar archives the sidecar', async () => {
  const key = `pf-a-1-${PORTFOLIO_ALIAS_TO_SUFFIX.dailyReport}`
  localStorage.setItem(key, 'null')
  localStorage.setItem(key + '.encrypted', '{}')
  const result = await collectPortfolioBackupStorageForExport()
  expect(result.storage[key + '.encrypted']).toBeUndefined()
  expect(result.storage[key]).toBeNull()
  expect(result.unverifiedEncryptedSidecars).toEqual({
    [key + '.encrypted']: { raw: '{}', reason: 'invalid-envelope' },
  })
})

for (const c of cases)
  describe(`#1370 inactive ${c.field}`, () => {
    const key = `pf-a-1-${PORTFOLIO_ALIAS_TO_SUFFIX[c.field]}`
    const cipherKey = key + '.encrypted'
    for (const damage of [
      'gcm',
      'malformed',
      '{}',
      'null',
      'no-crypto',
      'transient',
      ...c.invalid,
    ]) {
      it(`fallback for ${JSON.stringify(damage)} preserves exact archive and source`, async () => {
        const invalidValue = typeof damage !== 'string' ? damage : c.newer
        const envelope = await encryptLocalStorageValue(invalidValue, {
          userIdentity: damage === 'gcm' ? 'wrong' : 'a-1',
          aad: key,
        })
        const raw =
          damage === 'malformed'
            ? ' \n{broken'
            : damage === '{}' || damage === 'null'
              ? ` \n${damage}\n`
              : ` \n${JSON.stringify(envelope)}\n`
        localStorage.setItem(key, JSON.stringify(c.plain))
        localStorage.setItem(cipherKey, raw)
        localStorage.setItem(`pf-b-${PORTFOLIO_ALIAS_TO_SUFFIX[c.field]}`, JSON.stringify(c.empty))
        if (damage === 'no-crypto') vi.stubGlobal('crypto', {})
        if (damage === 'transient')
          vi.spyOn(webcrypto.subtle, 'decrypt').mockRejectedValueOnce(new Error('temporary'))
        const before = snapshot()
        const write = vi.spyOn(localStorage, 'setItem')
        const remove = vi.spyOn(localStorage, 'removeItem')
        const result = await collectPortfolioBackupStorageForExport()
        expect(result.storage[key]).toEqual(c.plain)
        expect(result.storage[cipherKey]).toBeUndefined()
        const reason =
          damage === 'no-crypto'
            ? 'unsupported'
            : ['gcm', 'malformed', 'transient'].includes(damage)
              ? 'decrypt-failed'
              : ['{}', 'null'].includes(damage)
                ? 'invalid-envelope'
                : 'invalid-root'
        expect(result.unverifiedEncryptedSidecars[cipherKey]).toEqual({ raw, reason })
        expect(result.warnings).toEqual([
          { portfolioId: 'a-1', field: c.field, reason, fallbackMayBeOlder: true },
        ])
        expect(snapshot()).toEqual(before)
        expect(write).not.toHaveBeenCalled()
        expect(remove).not.toHaveBeenCalled()
        const imported = normalizeBackupStorage(JSON.parse(JSON.stringify(result)))
        expect(imported[key]).toEqual(c.plain)
        const outcome = await readFieldOutcome({
          portfolioId: 'a-1',
          field: c.field,
          storage: mapStorage(imported),
        })
        expect(outcome.value).toEqual(c.plain)
        if (damage === 'no-crypto' || damage === 'transient') {
          vi.stubGlobal('crypto', webcrypto)
          const recovered = await readPortfolioFieldWithMigration({
            storage: {
              getItem: (k) => (k === cipherKey ? result.unverifiedEncryptedSidecars[k].raw : null),
            },
            plainKey: key,
            userIdentity: 'a-1',
          })
          expect(recovered.value).toEqual(c.newer)
        }
      })
    }
    for (const value of [c.newer, c.empty])
      it(`cipher authority for ${JSON.stringify(value)}`, async () => {
        const envelope = await encryptLocalStorageValue(value, { userIdentity: 'a-1', aad: key })
        localStorage.setItem(key, JSON.stringify(c.plain))
        localStorage.setItem(cipherKey, JSON.stringify(envelope))
        const before = snapshot()
        const result = await collectPortfolioBackupStorageForExport()
        expect(result.storage[key]).toBeUndefined()
        expect(result.storage[cipherKey]).toEqual(envelope)
        expect(
          (
            await readFieldOutcome({
              portfolioId: 'a-1',
              field: c.field,
              storage: mapStorage(result.storage),
            })
          ).value
        ).toEqual(value)
        expect(result.warnings).toEqual([])
        expect(result.unverifiedEncryptedSidecars).toEqual({})
        expect(snapshot()).toEqual(before)
      })
    for (const value of [undefined, ...c.invalid])
      it(`invalid/missing plain ${JSON.stringify(value)} does not authorize fallback`, async () => {
        if (value !== undefined) localStorage.setItem(key, JSON.stringify(value))
        localStorage.setItem(cipherKey, '{}')
        const before = snapshot()
        const result = await collectPortfolioBackupStorageForExport()
        expect(result.storage[cipherKey]).toEqual({})
        expect(result.storage[key]).toBeUndefined()
        expect(result.unverifiedEncryptedSidecars).toEqual({})
        expect(result.warnings).toEqual([])
        expect(snapshot()).toEqual(before)
      })
    it('plain-only pending migration stays plain with no archive/write', async () => {
      localStorage.setItem(key, JSON.stringify(c.plain))
      const before = snapshot()
      const result = await collectPortfolioBackupStorageForExport()
      expect(result.storage[key]).toEqual(c.plain)
      expect(result.unverifiedEncryptedSidecars).toEqual({})
      expect(result.warnings).toEqual([])
      expect(snapshot()).toEqual(before)
    })
    it('decrypt await uses one captured map for both PIDs', async () => {
      const bKey = `pf-b-2-${PORTFOLIO_ALIAS_TO_SUFFIX[c.field]}`
      const bValue =
        c.field === 'analysisHistory' ? [{ id: 'B distinct' }] : { customNotes: 'B distinct' }
      const aEnvelope = await encryptLocalStorageValue(c.newer, { userIdentity: 'a-1', aad: key })
      const bEnvelope = await encryptLocalStorageValue(bValue, { userIdentity: 'b-2', aad: bKey })
      localStorage.setItem(key, JSON.stringify(c.plain))
      localStorage.setItem(cipherKey, JSON.stringify(aEnvelope))
      localStorage.setItem(bKey, JSON.stringify(c.plain))
      localStorage.setItem(bKey + '.encrypted', JSON.stringify(bEnvelope))
      const decrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
      vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
        localStorage.setItem(cipherKey, '{}')
        localStorage.setItem(bKey + '.encrypted', '{}')
        localStorage.setItem(key, 'null')
        localStorage.setItem(bKey, JSON.stringify(bValue))
        return decrypt(...args)
      })
      const result = await collectPortfolioBackupStorageForExport()
      expect(result.storage[cipherKey]).toEqual(aEnvelope)
      expect(result.storage[bKey + '.encrypted']).toEqual(bEnvelope)
      expect(result.storage[key]).toBeUndefined()
      expect(result.storage[bKey]).toBeUndefined()
      expect(
        (
          await readFieldOutcome({
            portfolioId: 'b-2',
            field: c.field,
            storage: mapStorage(result.storage),
          })
        ).value
      ).toEqual(bValue)
    })
  })

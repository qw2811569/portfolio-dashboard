import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  collectPortfolioBackupStorageForExport,
  normalizeBackupStorage,
} from '../../src/lib/portfolioUtils.js'
import {
  encryptLocalStorageValue,
  readPortfolioFieldWithMigration,
} from '../../src/lib/localStorageCrypto.js'
const key = 'pf-me-daily-report-v1'
const plain = { id: 'original-a', aiInsight: 'readable A', date: '2026-10-09' }
const b = { id: 'separate-b', aiInsight: 'readable B', date: '2026-10-09' }
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  vi.stubGlobal('crypto', webcrypto)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const capturedStorage = (map) => ({
  getItem: (key) => (key in map ? JSON.stringify(map[key]) : null),
})

describe('#1356 inactive dailyReport export', () => {
  for (const damage of ['gcm', '{}', 'null', 'no-crypto', 'decrypted-array']) {
    it(`exports readable plaintext for ${damage} without source mutation`, async () => {
      const envelope = await encryptLocalStorageValue(damage === 'decrypted-array' ? [] : plain, {
        userIdentity: damage === 'gcm' ? 'wrong' : 'me',
        aad: key,
      })
      const cipher = damage === '{}' || damage === 'null' ? damage : JSON.stringify(envelope)
      localStorage.setItem(key, JSON.stringify(plain))
      localStorage.setItem(key + '.encrypted', cipher)
      localStorage.setItem('pf-b-daily-report-v1', JSON.stringify(b))
      if (damage === 'no-crypto') vi.stubGlobal('crypto', {})
      const result = await collectPortfolioBackupStorageForExport()
      expect(result.storage[key]).toEqual(plain)
      expect(result.storage[key + '.encrypted']).toBeUndefined()
      expect(result.unverifiedEncryptedSidecars[key + '.encrypted']?.raw).toBe(cipher)
      expect(
        (
          await readPortfolioFieldWithMigration({
            storage: capturedStorage(result.storage),
            plainKey: key,
            userIdentity: 'me',
          })
        ).value
      ).toEqual(plain)
      expect(result.storage['pf-b-daily-report-v1']).toEqual(b)
      expect(localStorage.getItem(key)).toBe(JSON.stringify(plain))
      expect(localStorage.getItem(key + '.encrypted')).toBe(cipher)
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ portfolioId: 'me', field: 'dailyReport' })
      )
    })
  }
  for (const value of [null, { id: 'newer-cipher', aiInsight: 'newer cipher' }]) {
    it(`preserves readable ciphertext authority including ${value === null ? 'empty report' : 'newer report'}`, async () => {
      const envelope = await encryptLocalStorageValue(value, { userIdentity: 'me', aad: key })
      localStorage.setItem(key, JSON.stringify(plain))
      localStorage.setItem(key + '.encrypted', JSON.stringify(envelope))
      const result = await collectPortfolioBackupStorageForExport()
      expect(result.storage[key]).toBeUndefined()
      expect(result.storage[key + '.encrypted']).toEqual(envelope)
      expect(
        (
          await readPortfolioFieldWithMigration({
            storage: capturedStorage(result.storage),
            plainKey: key,
            userIdentity: 'me',
          })
        ).value
      ).toEqual(value)
      expect(result.warnings).toEqual([])
    })
  }
  it('no crypto backup keeps a newer cipher recoverable separately, restore authority is plaintext', async () => {
    const newer = { id: 'newer-cipher', aiInsight: 'recover this candidate' }
    const envelope = await encryptLocalStorageValue(newer, { userIdentity: 'me', aad: key })
    const raw = '  ' + JSON.stringify(envelope) + '\n'
    localStorage.setItem(key, JSON.stringify(plain))
    localStorage.setItem(key + '.encrypted', raw)
    vi.stubGlobal('crypto', {})
    const backup = await collectPortfolioBackupStorageForExport()
    expect(backup.unverifiedEncryptedSidecars[key + '.encrypted']).toEqual({
      raw,
      reason: 'unsupported',
    })
    expect(normalizeBackupStorage(backup)).toEqual({ [key]: plain })
    vi.stubGlobal('crypto', webcrypto)
    const recovered = await readPortfolioFieldWithMigration({
      storage: {
        getItem: (k) =>
          k === key + '.encrypted' ? backup.unverifiedEncryptedSidecars[k].raw : null,
      },
      plainKey: key,
      userIdentity: 'me',
    })
    expect(recovered).toEqual({ status: 'decrypted', value: newer })
    expect(localStorage.getItem(key + '.encrypted')).toBe(raw)
  })
  it('retains cipher-only candidates and does not mistake invalid plaintext for safe recovery', async () => {
    localStorage.setItem(key + '.encrypted', '{}')
    localStorage.setItem(key, '[]')
    const result = await collectPortfolioBackupStorageForExport()
    expect(result.storage[key + '.encrypted']).toEqual({})
    expect(result.storage[key]).toBeUndefined()
  })
  it('all decrypt reads use captured bytes when another tab writes during await', async () => {
    const envelope = await encryptLocalStorageValue(plain, { userIdentity: 'me', aad: key })
    const bKey = 'pf-b-daily-report-v1'
    const bEnvelope = await encryptLocalStorageValue(b, { userIdentity: 'b', aad: bKey })
    localStorage.setItem(key, JSON.stringify(plain))
    localStorage.setItem(key + '.encrypted', JSON.stringify(envelope))
    localStorage.setItem(bKey, JSON.stringify(b))
    localStorage.setItem(bKey + '.encrypted', JSON.stringify(bEnvelope))
    const original = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
    vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
      localStorage.setItem(key, JSON.stringify({ id: 'foreign' }))
      localStorage.setItem(key + '.encrypted', '{}')
      localStorage.setItem(bKey, JSON.stringify({ id: 'foreign-b' }))
      localStorage.setItem(bKey + '.encrypted', '{}')
      return original(...args)
    })
    const result = await collectPortfolioBackupStorageForExport()
    expect(result.storage[key + '.encrypted']).toEqual(envelope)
    expect(result.storage[key]).toBeUndefined()
    expect(result.storage[bKey + '.encrypted']).toEqual(bEnvelope)
    expect(result.storage[bKey]).toBeUndefined()
    expect(
      (
        await readPortfolioFieldWithMigration({
          storage: capturedStorage(result.storage),
          plainKey: bKey,
          userIdentity: 'b',
        })
      ).value
    ).toEqual(b)
    expect(localStorage.getItem(key + '.encrypted')).toBe('{}')
  })
})

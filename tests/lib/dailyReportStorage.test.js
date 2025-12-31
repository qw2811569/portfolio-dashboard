import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  encryptLocalStorageValue,
  readPortfolioFieldWithMigration,
  migratePortfolioField,
} from '../../src/lib/localStorageCrypto.js'
import { seedDemoinsiderIfNeeded, loadPortfolioData } from '../../src/lib/portfolioUtils.js'

const key = 'pf-me-daily-report-v1'
const plain = { id: 'only-readable-copy', date: '2026-10-09', aiInsight: 'saved report' }
function storageMap(entries = {}) {
  const map = new Map(Object.entries(entries))
  const trace = []
  return {
    map,
    trace,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      trace.push(['set', k, v])
      map.set(k, String(v))
    },
    removeItem: (k) => {
      trace.push(['remove', k])
      map.delete(k)
    },
    key: (i) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
  }
}
function deferred() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
beforeEach(() => vi.stubGlobal('crypto', webcrypto))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#1356 daily report reader', () => {
  for (const damage of ['gcm', '{}', 'null', 'no-crypto', 'decrypted-array']) {
    it(`reads retained plaintext for ${damage}, preserves content through repair`, async () => {
      let cipher = damage === 'null' ? 'null' : '{}'
      if (damage === 'gcm' || damage === 'decrypted-array') {
        const envelope = await encryptLocalStorageValue(damage === 'decrypted-array' ? [] : plain, {
          userIdentity: damage === 'decrypted-array' ? 'me' : 'wrong-pid',
          aad: key,
        })
        cipher = JSON.stringify(envelope)
      }
      const storage = storageMap({ [key]: JSON.stringify(plain), [key + '.encrypted']: cipher })
      if (damage === 'no-crypto') vi.stubGlobal('crypto', {})
      const result = await readPortfolioFieldWithMigration({
        storage,
        plainKey: key,
        userIdentity: 'me',
        migratePlaintext: true,
      })
      expect(result.status).toBe('plaintext')
      expect(result.value).toEqual(plain)
      const reload = await readPortfolioFieldWithMigration({
        storage,
        plainKey: key,
        userIdentity: 'me',
      })
      expect(reload.value).toEqual(plain)
      if (damage === 'no-crypto') {
        expect(storage.getItem(key)).toBe(JSON.stringify(plain))
        expect(storage.getItem(key + '.encrypted')).toBe(cipher)
        expect(storage.trace).toEqual([])
      } else {
        expect(storage.getItem(key)).toBeNull()
        expect(storage.getItem(key + '.encrypted')).not.toBe(cipher)
      }
    })
  }
  it('P5 invalid plaintext root never repairs or replaces an unreadable sidecar', async () => {
    const cipher = JSON.stringify(
      await encryptLocalStorageValue(plain, { userIdentity: 'wrong', aad: key })
    )
    const garbage = JSON.stringify(['garbage'])
    const storage = storageMap({ [key]: garbage, [key + '.encrypted']: cipher })
    const result = await readPortfolioFieldWithMigration({
      storage,
      plainKey: key,
      userIdentity: 'me',
      migratePlaintext: true,
    })
    expect(result.status).toBe('invalid-root')
    expect(result.value).toBeUndefined()
    expect(storage.getItem(key)).toBe(garbage)
    expect(storage.getItem(key + '.encrypted')).toBe(cipher)
    expect(storage.trace).toEqual([])
  })
  it('distinguishes actual encrypted null from unreadable envelope, never resurrects stale plaintext', async () => {
    const cipher = JSON.stringify(
      await encryptLocalStorageValue(null, { userIdentity: 'me', aad: key })
    )
    const storage = storageMap({ [key]: JSON.stringify(plain), [key + '.encrypted']: cipher })
    const result = await readPortfolioFieldWithMigration({
      storage,
      plainKey: key,
      userIdentity: 'me',
      migratePlaintext: true,
    })
    expect(result).toMatchObject({ status: 'decrypted', value: null })
    expect(storage.getItem(key + '.encrypted')).toBe(cipher)
    expect(storage.trace).toEqual([])
  })
  it('seed keeps retained legacy history and dailyReport instead of overwriting with INIT', async () => {
    const history = [{ id: 'real-user-history', date: '2026-10-09' }]
    const dailyKey = 'pf-a-daily-report-v1',
      historyKey = 'pf-a-analysis-history-v1'
    const storage = storageMap({
      'pf-portfolios-v1': JSON.stringify([
        { id: 'me', name: '我' },
        { id: 'a', name: '示範乙' },
      ]),
      'pf-a-holdings-v2': JSON.stringify([{ code: '9990', qty: 1 }]),
      'pf-a-targets-v1': JSON.stringify({ 9990: 100 }),
      [dailyKey]: JSON.stringify(plain),
      [dailyKey + '.encrypted']: '{}',
      [historyKey]: JSON.stringify(history),
      [historyKey + '.encrypted']: 'null',
    })
    vi.stubGlobal('localStorage', storage)
    await seedDemoinsiderIfNeeded()
    expect(storage.getItem(dailyKey)).toBe(JSON.stringify(plain))
    expect(storage.getItem(historyKey)).toBe(JSON.stringify(history))
    expect(storage.trace.filter((row) => row[1] === dailyKey || row[1] === historyKey)).toEqual([])
  })
  it('loadPortfolioData applies the same reader contract', async () => {
    vi.stubGlobal(
      'localStorage',
      storageMap({ [key]: JSON.stringify(plain), [key + '.encrypted']: '{}' })
    )
    expect(await loadPortfolioData('me', 'daily-report-v1', null)).toEqual(plain)
  })
})

describe('#1356 CAS data witnesses', () => {
  for (const phase of ['decrypt', 'encrypt']) {
    for (const changedKey of [key, key + '.encrypted']) {
      it(`${phase} await preserves concurrent ${changedKey} exact bytes`, async () => {
        const cipher =
          phase === 'decrypt'
            ? JSON.stringify(
                await encryptLocalStorageValue(plain, { userIdentity: 'me', aad: key })
              )
            : null
        const storage = storageMap({
          [key]: JSON.stringify(plain),
          ...(cipher ? { [key + '.encrypted']: cipher } : {}),
        })
        const started = deferred(),
          release = deferred()
        const original = webcrypto.subtle[phase].bind(webcrypto.subtle)
        vi.spyOn(webcrypto.subtle, phase).mockImplementation(async (...args) => {
          started.resolve()
          await release.promise
          return original(...args)
        })
        const migration = migratePortfolioField({ storage, plainKey: key, userIdentity: 'me' })
        await started.promise
        const foreign =
          changedKey === key
            ? JSON.stringify({ id: 'foreign-newer' })
            : '{"iv":"foreign","data":"exact-newer-bytes"}'
        storage.map.set(changedKey, foreign)
        const expected = [...storage.map]
        release.resolve()
        expect((await migration).status).toBe('superseded')
        expect([...storage.map]).toEqual(expected)
        expect(storage.getItem(changedKey)).toBe(foreign)
        expect(storage.trace).toEqual([])
      })
    }
  }
})

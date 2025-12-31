import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { readFieldOutcome, validationError } from '../../src/lib/portfolioReadings.js'
import {
  getEncryptedPortfolioFieldKey,
  migratePortfolioField,
  readPortfolioFieldWithMigration,
  readEncryptedPortfolioField,
  writeEncryptedPortfolioField,
} from '../../src/lib/localStorageCrypto.js'

class MemoryStorage {
  constructor() {
    this.rows = new Map()
  }

  getItem(key) {
    return this.rows.has(key) ? this.rows.get(key) : null
  }

  setItem(key, value) {
    this.rows.set(key, String(value))
  }

  removeItem(key) {
    this.rows.delete(key)
  }
}

describe('lib/localStorageCrypto.js', () => {
  let storage

  beforeEach(() => {
    storage = new MemoryStorage()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('migrates plaintext to encrypted storage and decrypts it back', async () => {
    const plainKey = 'pf-me-notes-v1'
    storage.setItem(plainKey, JSON.stringify({ riskProfile: 'balanced', customNotes: 'hedge' }))

    const migration = await migratePortfolioField({
      storage,
      plainKey,
      userIdentity: 'me',
    })

    expect(migration.status).toBe('migrated')
    expect(storage.getItem(plainKey)).toBeNull()
    expect(storage.getItem(getEncryptedPortfolioFieldKey(plainKey))).toContain('"AES-GCM"')

    const loaded = await readPortfolioFieldWithMigration({
      storage,
      plainKey,
      userIdentity: 'me',
      migratePlaintext: true,
    })

    expect(loaded.status).toBe('decrypted')
    expect(loaded.value).toEqual({ riskProfile: 'balanced', customNotes: 'hedge' })
  })

  it('removes stale plaintext when an encrypted value already exists', async () => {
    const plainKey = 'pf-me-holdings-v2'

    await writeEncryptedPortfolioField({
      storage,
      plainKey,
      userIdentity: 'me',
      value: [{ code: '2330', qty: 1 }],
    })
    storage.setItem(plainKey, JSON.stringify([{ code: '9999', qty: 99 }]))

    const migration = await migratePortfolioField({
      storage,
      plainKey,
      userIdentity: 'me',
    })
    const loaded = await readPortfolioFieldWithMigration({
      storage,
      plainKey,
      userIdentity: 'me',
    })

    expect(migration.status).toBe('removed-stale-plaintext')
    expect(storage.getItem(plainKey)).toBeNull()
    expect(loaded.value).toEqual([{ code: '2330', qty: 1 }])
  })

  it.each([
    ['malformed JSON', '{bad'],
    ['null envelope', 'null'],
    ['primitive envelope', 'false'],
    ['array envelope', '[]'],
    ['missing iv/data', '{}'],
    ['wrong iv type', '{"iv":1,"data":"AAAA"}'],
    ['wrong data type', '{"iv":"AAAA","data":1}'],
    [
      'authentication failure',
      '{"iv":"AAAAAAAAAAAAAAAA","data":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}',
    ],
  ])('repairs an unreadable sidecar from the readable plaintext: %s', async (_label, cipher) => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const plainBytes = ' {"customNotes":"only readable copy"}\n'
    storage.setItem(plainKey, plainBytes)
    storage.setItem(encryptedKey, cipher)
    const writes = vi.spyOn(storage, 'setItem')
    const removes = vi.spyOn(storage, 'removeItem')
    const migration = await migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
    expect(migration.status).toBe('migrated')
    expect(storage.getItem(plainKey)).toBeNull()
    expect(storage.getItem(encryptedKey)).not.toBe(cipher)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(removes.mock.calls).toEqual([[encryptedKey], [plainKey]])
    expect(
      await readFieldOutcome({ storage, portfolioId: 'me', field: 'portfolioNotes' })
    ).toMatchObject({
      status: 'confirmed',
      source: 'encrypted',
      degraded: false,
      value: { customNotes: 'only readable copy' },
    })
  })

  it('retains plaintext when crypto is unavailable despite a valid sidecar', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    await writeEncryptedPortfolioField({
      storage,
      plainKey,
      userIdentity: 'me',
      value: { customNotes: 'stored' },
    })
    const plainBytes = '{"customNotes":"readable without crypto"}'
    storage.setItem(plainKey, plainBytes)
    const cipher = storage.getItem(encryptedKey)
    vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) })
    expect((await migratePortfolioField({ storage, plainKey, userIdentity: 'me' })).status).toBe(
      'plaintext-retained'
    )
    expect(storage.getItem(plainKey)).toBe(plainBytes)
    expect(storage.getItem(encryptedKey)).toBe(cipher)
  })

  it.each([
    ['plaintext', false],
    ['ciphertext', false],
    ['plaintext', true],
    ['ciphertext', true],
  ])(
    'preserves another tab changing %s during sidecar verification (unreadable=%s)',
    async (changed, unreadable) => {
      vi.stubGlobal('crypto', webcrypto)
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      await writeEncryptedPortfolioField({
        storage,
        plainKey,
        userIdentity: 'me',
        value: { customNotes: 'older cipher' },
      })
      const oldPlain = '{"customNotes":"stale plain"}'
      storage.setItem(plainKey, oldPlain)
      const oldCipher = storage.getItem(encryptedKey)
      const other = new MemoryStorage()
      await writeEncryptedPortfolioField({
        storage: other,
        plainKey,
        userIdentity: 'me',
        value: { customNotes: 'foreign cipher' },
      })
      let resume
      let entered
      const gate = new Promise((resolve) => {
        resume = resolve
      })
      const started = new Promise((resolve) => {
        entered = resolve
      })
      const decrypt = webcrypto.subtle.decrypt.bind(webcrypto.subtle)
      vi.spyOn(webcrypto.subtle, 'decrypt').mockImplementation(async (...args) => {
        entered()
        await gate
        if (unreadable) throw new Error('damaged sidecar')
        return decrypt(...args)
      })
      const pending = migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
      await started
      const foreignPlain = '{"customNotes":"foreign plain"}'
      storage.setItem(
        changed === 'plaintext' ? plainKey : encryptedKey,
        changed === 'plaintext' ? foreignPlain : other.getItem(encryptedKey)
      )
      const writes = vi.spyOn(storage, 'setItem')
      const removes = vi.spyOn(storage, 'removeItem')
      resume()
      expect((await pending).status).toBe('superseded')
      expect(storage.getItem(plainKey)).toBe(changed === 'plaintext' ? foreignPlain : oldPlain)
      expect(storage.getItem(encryptedKey)).toBe(
        changed === 'ciphertext' ? other.getItem(encryptedKey) : oldCipher
      )
      expect(writes).not.toHaveBeenCalled()
      expect(removes).not.toHaveBeenCalled()
    }
  )

  it.each([null, [], {}])(
    'keeps default caller policy for genuinely decrypted %j without an App validator',
    async (value) => {
      const plainKey = 'pf-me-daily-report-v1'
      await writeEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me', value })
      storage.setItem(plainKey, '{"stale":true}')
      expect((await migratePortfolioField({ storage, plainKey, userIdentity: 'me' })).status).toBe(
        'removed-stale-plaintext'
      )
      expect(storage.getItem(plainKey)).toBeNull()
      expect(
        (await readEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me' })).value
      ).toEqual(value)
    }
  )

  it.each([
    null,
    [],
    'legacy notes',
    { customNotes: 5 },
    { riskProfile: false },
    { preferences: [] },
  ])('repairs a decryptable value rejected by the notes reader: %j', async (value) => {
    const plainKey = 'pf-me-notes-v1'
    const only = { customNotes: 'only readable copy' }
    await writeEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me', value })
    storage.setItem(plainKey, JSON.stringify(only))
    expect(
      (
        await migratePortfolioField({
          storage,
          plainKey,
          userIdentity: 'me',
          isReadable: (v) => validationError('portfolioNotes', v) == null,
        })
      ).status
    ).toBe('migrated')
    expect(storage.getItem(plainKey)).toBeNull()
    expect(
      await readFieldOutcome({ storage, portfolioId: 'me', field: 'portfolioNotes' })
    ).toMatchObject({ status: 'confirmed', source: 'encrypted', degraded: false, value: only })
  })

  it.each([{}, { customNotes: '' }, { preferences: 'only this field' }, { unknown: 5 }])(
    'retains a valid notes sidecar without replacing it: %j',
    async (value) => {
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      await writeEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me', value })
      const cipher = storage.getItem(encryptedKey)
      storage.setItem(plainKey, '{"customNotes":"stale"}')
      const writes = vi.spyOn(storage, 'setItem')
      expect(
        (
          await migratePortfolioField({
            storage,
            plainKey,
            userIdentity: 'me',
            isReadable: (v) => validationError('portfolioNotes', v) == null,
          })
        ).status
      ).toBe('removed-stale-plaintext')
      expect(storage.getItem(plainKey)).toBeNull()
      expect(storage.getItem(encryptedKey)).toBe(cipher)
      expect(writes).not.toHaveBeenCalled()
      expect(
        await readFieldOutcome({ storage, portfolioId: 'me', field: 'portfolioNotes' })
      ).toMatchObject({ status: 'confirmed', source: 'encrypted', value })
    }
  )

  it('retains plaintext and makes it exportable if repair encryption fails', async () => {
    vi.stubGlobal('crypto', webcrypto)
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const plainBytes = ' {"customNotes":"only readable copy"}\n'
    storage.setItem(plainKey, plainBytes)
    storage.setItem(encryptedKey, '{}')
    vi.spyOn(webcrypto.subtle, 'encrypt').mockRejectedValue(new Error('encryption unavailable'))
    await expect(migratePortfolioField({ storage, plainKey, userIdentity: 'me' })).rejects.toThrow(
      'encryption unavailable'
    )
    expect(storage.getItem(plainKey)).toBe(plainBytes)
    expect(storage.getItem(encryptedKey)).toBeNull()
    // Backup's presence rule can no longer drop this plaintext after a failed repair.
    const { canonicalizeEncryptedPortfolioStorage } =
      await import('../../src/lib/portfolioUtils.js')
    expect(canonicalizeEncryptedPortfolioStorage(Object.fromEntries(storage.rows))).toEqual({
      [plainKey]: plainBytes,
    })
  })

  it('never treats a thrown App validator as a readable sidecar', async () => {
    const plainKey = 'pf-me-notes-v1'
    await writeEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me', value: null })
    storage.setItem(plainKey, '{"customNotes":"only readable copy"}')
    expect(
      (
        await migratePortfolioField({
          storage,
          plainKey,
          userIdentity: 'me',
          isReadable: () => {
            throw new Error('validation failed')
          },
        })
      ).status
    ).toBe('migrated')
    expect(
      await readFieldOutcome({ storage, portfolioId: 'me', field: 'portfolioNotes' })
    ).toMatchObject({ status: 'confirmed', value: { customNotes: 'only readable copy' } })
  })

  it.each(['plaintext', 'ciphertext'])(
    'preserves a foreign %s arriving while encrypting the repair',
    async (changed) => {
      vi.stubGlobal('crypto', webcrypto)
      const plainKey = 'pf-me-notes-v1'
      const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
      const plainBytes = '{"customNotes":"older"}'
      const other = new MemoryStorage()
      await writeEncryptedPortfolioField({
        storage: other,
        plainKey,
        userIdentity: 'me',
        value: { customNotes: 'foreign cipher' },
      })
      const foreignCipher = other.getItem(encryptedKey)
      storage.setItem(plainKey, plainBytes)
      storage.setItem(encryptedKey, '{}')
      let entered, resume
      const started = new Promise((resolve) => {
        entered = resolve
      })
      const gate = new Promise((resolve) => {
        resume = resolve
      })
      const encrypt = webcrypto.subtle.encrypt.bind(webcrypto.subtle)
      vi.spyOn(webcrypto.subtle, 'encrypt').mockImplementation(async (...args) => {
        entered()
        await gate
        return encrypt(...args)
      })
      const pending = migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
      await started
      expect(storage.getItem(encryptedKey)).toBeNull()
      const foreignPlain = '{"customNotes":"foreign plain"}'
      storage.setItem(
        changed === 'plaintext' ? plainKey : encryptedKey,
        changed === 'plaintext' ? foreignPlain : foreignCipher
      )
      const writes = vi.spyOn(storage, 'setItem')
      const removes = vi.spyOn(storage, 'removeItem')
      resume()
      expect((await pending).status).toBe('superseded')
      expect(storage.getItem(plainKey)).toBe(changed === 'plaintext' ? foreignPlain : plainBytes)
      expect(storage.getItem(encryptedKey)).toBe(changed === 'ciphertext' ? foreignCipher : null)
      expect(writes).not.toHaveBeenCalled()
      expect(removes).not.toHaveBeenCalled()
    }
  )

  // The migration reads synchronously and then awaits encryption; another tab's write can land
  // inside that await. These tests write "the other tab" right after the call, before it resolves.
  it('does not overwrite a ciphertext another tab wrote while the migration was encrypting', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const otherTab = new MemoryStorage()
    await writeEncryptedPortfolioField({
      storage: otherTab,
      plainKey,
      userIdentity: 'me',
      value: { customNotes: 'newer' },
    })
    storage.setItem(plainKey, JSON.stringify({ customNotes: 'older' }))

    const pending = migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
    storage.setItem(encryptedKey, otherTab.getItem(encryptedKey))
    storage.removeItem(plainKey)
    const migration = await pending
    const loaded = await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })

    expect({ status: migration.status, value: loaded.value }).toEqual({
      status: 'superseded',
      value: { customNotes: 'newer' },
    })
  })

  it('does not overwrite a ciphertext written mid-migration even if the plaintext was left in place', async () => {
    const plainKey = 'pf-me-notes-v1'
    const encryptedKey = getEncryptedPortfolioFieldKey(plainKey)
    const otherTab = new MemoryStorage()
    await writeEncryptedPortfolioField({
      storage: otherTab,
      plainKey,
      userIdentity: 'me',
      value: { customNotes: 'newer' },
      removePlaintext: false,
    })
    storage.setItem(plainKey, JSON.stringify({ customNotes: 'older' }))

    const pending = migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
    storage.setItem(encryptedKey, otherTab.getItem(encryptedKey))
    const migration = await pending
    const loaded = await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })

    expect({ status: migration.status, value: loaded.value }).toEqual({
      status: 'superseded',
      value: { customNotes: 'newer' },
    })
  })

  it('treats an empty ciphertext sidecar as absent, like the pre-check and the reader', async () => {
    const plainKey = 'pf-me-notes-v1'
    storage.setItem(plainKey, JSON.stringify({ customNotes: 'kept' }))
    storage.setItem(getEncryptedPortfolioFieldKey(plainKey), '')

    const migration = await migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
    const loaded = await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })

    expect({ status: migration.status, value: loaded.value }).toEqual({
      status: 'migrated',
      value: { customNotes: 'kept' },
    })
  })

  it('does not encrypt a plaintext that was replaced while the migration was encrypting', async () => {
    const plainKey = 'pf-me-notes-v1'
    storage.setItem(plainKey, JSON.stringify({ customNotes: 'older' }))

    const pending = migratePortfolioField({ storage, plainKey, userIdentity: 'me' })
    storage.setItem(plainKey, JSON.stringify({ customNotes: 'newer' }))
    const migration = await pending

    expect(migration.status).toBe('superseded')
    expect(storage.getItem(getEncryptedPortfolioFieldKey(plainKey))).toBeNull()
    expect(JSON.parse(storage.getItem(plainKey))).toEqual({ customNotes: 'newer' })
    // The next run migrates the newer plaintext.
    expect((await migratePortfolioField({ storage, plainKey, userIdentity: 'me' })).status).toBe(
      'migrated'
    )
    const loaded = await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })
    expect(loaded.value).toEqual({ customNotes: 'newer' })
  })

  it('round-trips an intentionally empty array without treating it as missing', async () => {
    const plainKey = 'pf-me-analysis-history-v1'

    await writeEncryptedPortfolioField({
      storage,
      plainKey,
      userIdentity: 'me',
      value: [],
    })

    const loaded = await readPortfolioFieldWithMigration({
      storage,
      plainKey,
      userIdentity: 'me',
    })

    expect(loaded.status).toBe('decrypted')
    expect(loaded.value).toEqual([])
  })
})

describe('R1 read-only crypto primitive compatibility', () => {
  it('legacy final plaintext status stays compatible while direct encrypted attempt retains failure', async () => {
    const storage = new MemoryStorage()
    const plainKey = 'pf-me-notes-v1'
    storage.setItem(`${plainKey}.encrypted`, '{bad')
    storage.setItem(plainKey, '{"customNotes":"fallback"}')
    const before = Array.from(storage.rows.entries())
    const encrypted = await readEncryptedPortfolioField({ storage, plainKey, userIdentity: 'me' })
    expect(encrypted).toEqual({ status: 'decrypt-failed', value: undefined })
    const legacy = await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })
    expect(legacy).toEqual({
      status: 'plaintext',
      value: { customNotes: 'fallback' },
      migrationStatus: 'not-migrated',
    })
    expect(Array.from(storage.rows.entries())).toEqual(before)
  })

  it('legacy plaintext parse failure remains a raw string without automatic migration', async () => {
    const storage = new MemoryStorage()
    const plainKey = 'pf-me-analysis-history-v1'
    storage.setItem(plainKey, 'raw text')
    expect(
      await readPortfolioFieldWithMigration({ storage, plainKey, userIdentity: 'me' })
    ).toEqual({ status: 'plaintext', value: 'raw text', migrationStatus: 'not-migrated' })
    expect(Array.from(storage.rows.entries())).toEqual([[plainKey, 'raw text']])
  })
})

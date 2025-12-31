const TEXT_ENCODER = new TextEncoder()
const TEXT_DECODER = new TextDecoder()
const DEFAULT_VERSION = 1
export const ENCRYPTED_KEY_SUFFIX = '.encrypted'

function bytesToBase64(bytes) {
  if (typeof btoa !== 'function' && typeof globalThis.Buffer !== 'undefined') {
    return globalThis.Buffer.from(bytes).toString('base64')
  }
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function base64ToBytes(value = '') {
  if (typeof atob !== 'function' && typeof globalThis.Buffer !== 'undefined') {
    return Uint8Array.from(globalThis.Buffer.from(String(value || ''), 'base64'))
  }
  const binary = atob(String(value || ''))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

function resolveCrypto() {
  return globalThis.crypto?.subtle && globalThis.crypto?.getRandomValues ? globalThis.crypto : null
}

export async function deriveLocalStorageCryptoKey(
  userIdentity,
  { salt = 'portfolio-dashboard' } = {}
) {
  const cryptoImpl = resolveCrypto()
  const identity = String(userIdentity || '').trim()
  if (!cryptoImpl || !identity) return null

  const keyMaterial = await cryptoImpl.subtle.importKey(
    'raw',
    TEXT_ENCODER.encode(identity),
    'PBKDF2',
    false,
    ['deriveKey']
  )

  return cryptoImpl.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: TEXT_ENCODER.encode(salt),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

/** @param {any} value @param {Record<string, any>} [opts] */
export async function encryptLocalStorageValue(value, { userIdentity, aad = '' } = {}) {
  const cryptoImpl = resolveCrypto()
  const key = await deriveLocalStorageCryptoKey(userIdentity)
  if (!cryptoImpl || !key) return null

  const iv = cryptoImpl.getRandomValues(new Uint8Array(12))
  const encoded = TEXT_ENCODER.encode(JSON.stringify(value))
  const ciphertext = await cryptoImpl.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: aad ? TEXT_ENCODER.encode(aad) : undefined,
    },
    key,
    encoded
  )

  return {
    v: DEFAULT_VERSION,
    alg: 'AES-GCM',
    kdf: 'PBKDF2-SHA256',
    iv: bytesToBase64(iv),
    data: bytesToBase64(new Uint8Array(ciphertext)),
  }
}

/** @param {any} envelope @param {Record<string, any>} [opts] */
export async function decryptLocalStorageValue(envelope, { userIdentity, aad = '' } = {}) {
  const cryptoImpl = resolveCrypto()
  const key = await deriveLocalStorageCryptoKey(userIdentity)
  if (!cryptoImpl || !key || !envelope?.iv || !envelope?.data) return null

  const plaintext = await cryptoImpl.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: base64ToBytes(envelope.iv),
      additionalData: aad ? TEXT_ENCODER.encode(aad) : undefined,
    },
    key,
    base64ToBytes(envelope.data)
  )

  return JSON.parse(TEXT_DECODER.decode(plaintext))
}

/** @param {Record<string, any>} [opts] */
export async function migratePlainLocalStorageFieldToEncryptedSentinel({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  plainKey,
  encryptedKey = `${plainKey}.encrypted-poc`,
  userIdentity,
} = {}) {
  if (!storage || !plainKey || !userIdentity) return { status: 'skipped' }
  if (storage.getItem(encryptedKey)) return { status: 'exists', encryptedKey }

  const raw = storage.getItem(plainKey)
  if (raw == null) return { status: 'missing' }

  let value
  try {
    value = JSON.parse(raw)
  } catch {
    value = raw
  }

  const envelope = await encryptLocalStorageValue(value, { userIdentity, aad: plainKey })
  if (!envelope) return { status: 'unsupported' }

  storage.setItem(encryptedKey, JSON.stringify(envelope))
  return { status: 'migrated', encryptedKey }
}

export function getEncryptedPortfolioFieldKey(plainKey) {
  return plainKey ? `${plainKey}${ENCRYPTED_KEY_SUFFIX}` : ''
}

// Shared with the readings owner and migration: presence alone is not an envelope.
export function isEncryptedLocalStorageEnvelope(value) {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.iv === 'string' &&
    !!value.iv &&
    typeof value.data === 'string' &&
    !!value.data
  )
}

// Storage keeps legacy and diagnostic reports too; UI applicability is a
// separate contract. A genuinely encrypted null is a valid empty report.
export function isReadableDailyReportStorageValue(value) {
  return value === null || (!!value && typeof value === 'object' && !Array.isArray(value))
}

function parseStoredValue(raw) {
  if (raw == null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

/** @param {Record<string, any>} [opts] */
export async function readEncryptedPortfolioField({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  plainKey,
  encryptedKey = getEncryptedPortfolioFieldKey(plainKey),
  userIdentity,
  isReadable = () => true,
} = {}) {
  if (!storage || !plainKey || !userIdentity) return { status: 'unsupported', value: undefined }

  const encryptedRaw = storage.getItem(encryptedKey)
  if (!encryptedRaw) return { status: 'missing', value: undefined }

  try {
    const envelope = JSON.parse(encryptedRaw)
    if (!isEncryptedLocalStorageEnvelope(envelope))
      return { status: 'invalid-envelope', value: undefined }
    if (!resolveCrypto()) return { status: 'unsupported', value: undefined }
    const value = await decryptLocalStorageValue(envelope, {
      userIdentity,
      aad: plainKey,
    })
    if (!isReadable(value)) return { status: 'invalid-root', value: undefined }
    return { status: 'decrypted', value }
  } catch {
    return { status: 'decrypt-failed', value: undefined }
  }
}

/** @param {Record<string, any>} [opts] */
export async function writeEncryptedPortfolioField({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  plainKey,
  encryptedKey = getEncryptedPortfolioFieldKey(plainKey),
  userIdentity,
  value,
  removePlaintext = true,
} = {}) {
  if (!storage || !plainKey || !userIdentity) return { status: 'skipped' }

  const envelope = await encryptLocalStorageValue(value, { userIdentity, aad: plainKey })
  if (!envelope) return { status: 'unsupported' }

  storage.setItem(encryptedKey, JSON.stringify(envelope))
  if (removePlaintext) storage.removeItem(plainKey)
  return { status: 'encrypted', encryptedKey }
}

/** @param {Record<string, any>} [opts] */
export async function migratePortfolioField({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  plainKey,
  encryptedKey = getEncryptedPortfolioFieldKey(plainKey),
  userIdentity,
  isReadable = () => true,
  replaceUnreadable = true,
} = {}) {
  if (!storage || !plainKey || !userIdentity) return { status: 'skipped' }

  const raw = storage.getItem(plainKey)
  if (raw == null) return { status: storage.getItem(encryptedKey) ? 'encrypted-only' : 'missing' }

  const encryptedRaw = storage.getItem(encryptedKey)
  if (encryptedRaw) {
    if (!resolveCrypto()) return { status: 'plaintext-retained', encryptedKey }
    let usable = false
    try {
      const envelope = JSON.parse(encryptedRaw)
      usable =
        isEncryptedLocalStorageEnvelope(envelope) &&
        isReadable(await decryptLocalStorageValue(envelope, { userIdentity, aad: plainKey }))
    } catch {
      usable = false
    }
    // Decryption yields to other tabs too. Compare both captured byte strings before
    // removing either copy; localStorage cannot make this re-check atomic.
    if (storage.getItem(plainKey) !== raw || storage.getItem(encryptedKey) !== encryptedRaw)
      return { status: 'superseded' }
    if (usable) {
      storage.removeItem(plainKey)
      return { status: 'removed-stale-plaintext', encryptedKey }
    }
    // A failed migration decrypt must not replace ciphertext the App already read.
    if (!replaceUnreadable) return { status: 'plaintext-retained', encryptedKey }
    // The App fell back to plaintext. Remove this unusable sidecar so backups cannot mask it,
    // then repair through the existing encryption + CAS below. If encryption
    // fails, the plaintext stays available; no-crypto above leaves both copies intact.
    storage.removeItem(encryptedKey)
  }

  const value = parseStoredValue(raw)
  const envelope = await encryptLocalStorageValue(value, { userIdentity, aad: plainKey })
  if (!envelope) return { status: 'unsupported' }
  // Another tab can write this field while we await encryption. Commit only if the plaintext
  // we encrypted is still current and no ciphertext appeared (same presence test as above);
  // otherwise leave the newer value for a later migration. This narrows the window to the
  // re-check itself; localStorage gives no cross-tab atomicity.
  if (storage.getItem(plainKey) !== raw || storage.getItem(encryptedKey))
    return { status: 'superseded' }
  storage.setItem(encryptedKey, JSON.stringify(envelope))
  storage.removeItem(plainKey)
  return { status: 'migrated', encryptedKey }
}

/** @param {Record<string, any>} [opts] */
export async function readPortfolioFieldWithMigration({
  storage = typeof localStorage === 'undefined' ? null : localStorage,
  plainKey,
  encryptedKey = getEncryptedPortfolioFieldKey(plainKey),
  userIdentity,
  migratePlaintext = false,
  includeReadMetadata = false,
  isReadable = plainKey?.endsWith('-daily-report-v1')
    ? isReadableDailyReportStorageValue
    : () => true,
} = {}) {
  const encrypted = await readEncryptedPortfolioField({
    storage,
    plainKey,
    encryptedKey,
    userIdentity,
    isReadable,
  })
  if (encrypted.status === 'decrypted') return encrypted

  if (!storage || !plainKey) return encrypted
  const raw = storage.getItem(plainKey)
  if (raw == null) return encrypted

  const value = parseStoredValue(raw)
  if (!isReadable(value)) return { status: 'invalid-root', value: undefined }
  const migration = migratePlaintext
    ? await migratePortfolioField({
        storage,
        plainKey,
        encryptedKey,
        userIdentity,
        isReadable,
        replaceUnreadable: true,
      })
    : { status: 'not-migrated' }
  return {
    status: 'plaintext',
    value,
    ...(includeReadMetadata ? { encryptedStatus: encrypted.status } : {}),
    migrationStatus: migration.status,
  }
}

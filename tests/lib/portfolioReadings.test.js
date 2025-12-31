import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { BroadcastChannel } from 'node:worker_threads'
import {
  broadcastPortfolioFieldSync,
  PORTFOLIO_REALTIME_SYNC_CHANNEL,
  __resetPortfolioRealtimeSyncForTests,
} from '../../src/lib/portfolioRealtimeSync.js'
import { readFieldOutcome, loadPortfolioSnapshotReadings } from '../../src/lib/portfolioReadings.js'
import { writeEncryptedPortfolioField } from '../../src/lib/localStorageCrypto.js'

const ARRAY_FIELDS = [
  ['holdings', 'holdings-v2'],
  ['tradeLog', 'log-v2'],
  ['analysisHistory', 'analysis-history-v1'],
  ['newsEvents', 'news-events-v1'],
  ['researchHistory', 'research-history-v1'],
]
const notesKey = 'pf-me-notes-v1'

function installStorage() {
  // tests/setup.js replaces global localStorage with a no-op mock. Use a real isolated DOM store.
  return new JSDOM('', { url: 'https://portfolio.test/' })
}

function snapshotBytes(storage) {
  return Object.fromEntries(
    Array.from({ length: storage.length }, (_, i) => {
      const key = storage.key(i)
      return [key, storage.getItem(key)]
    })
  )
}

async function encrypt(storage, plainKey, value) {
  const written = await writeEncryptedPortfolioField({
    storage,
    plainKey,
    userIdentity: 'me',
    value,
  })
  expect(written.status).toBe('encrypted')
}

describe('typed portfolio local read outcomes', () => {
  let storage
  let dom
  beforeEach(() => {
    dom = installStorage()
    storage = dom.window.localStorage
    vi.stubGlobal('crypto', webcrypto)
  })
  afterEach(() => {
    __resetPortfolioRealtimeSyncForTests()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    dom.window.close()
  })

  it.each(ARRAY_FIELDS)(
    '%s accepts real persisted empty and nonempty arrays',
    async (field, suffix) => {
      const key = `pf-me-${suffix}`
      for (const value of [[], [{ id: 'fixture', code: '2330', qty: 1 }]]) {
        storage.setItem(key, JSON.stringify(value))
        const read = await readFieldOutcome({ portfolioId: 'me', field, storage })
        expect(read).toMatchObject({
          status: 'confirmed',
          value,
          source: 'plaintext',
          authority: 'local',
          freshness: 'unknown',
          cohort: 'unknown',
          degraded: false,
          fallbackReason: null,
          errorCode: null,
          migrationStatus: 'not-requested',
        })
        expect(read.attempts).toMatchObject([
          { source: 'encrypted', key: `${key}.encrypted`, status: 'failed', errorCode: 'missing' },
          { source: 'plaintext', key, status: 'confirmed', errorCode: null },
        ])
        expect(read.sourceVersion).toMatch(/^fnv1a64:[0-9a-f]{16}$/)
      }
    }
  )

  it('validates notes as an object and preserves extra stored note keys', async () => {
    storage.setItem(notesKey, '{"riskProfile":"balanced","customNotes":"review","extra":1}')
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    expect(read).toMatchObject({
      status: 'confirmed',
      value: { riskProfile: 'balanced', customNotes: 'review', extra: 1 },
    })
    storage.setItem(notesKey, '{"preferences":false}')
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'invalid-field' })
  })

  it.each(ARRAY_FIELDS)(
    '%s rejects malformed JSON and wrong roots before any normalization',
    async (field, suffix) => {
      for (const [raw, errorCode] of [
        ['{bad', 'invalid-json'],
        ['plain raw text', 'invalid-json'],
        ['null', 'invalid-root'],
        ['"[]"', 'invalid-root'],
        ['{}', 'invalid-root'],
        ['true', 'invalid-root'],
        ['3', 'invalid-root'],
        ['[null]', 'invalid-row'],
        ['[[]]', 'invalid-row'],
        ['["row"]', 'invalid-row'],
      ]) {
        storage.setItem(`pf-me-${suffix}`, raw)
        const read = await readFieldOutcome({ portfolioId: 'me', field, storage })
        expect(read).toMatchObject({
          status: 'failed',
          errorCode,
          source: null,
          sourceVersion: null,
          authority: 'unknown',
        })
        expect(read.value).toBeUndefined()
        expect(read.attempts[1]).toMatchObject({ status: 'failed', errorCode })
      }
    }
  )

  it.each(['null', '[]', '"note"'])('rejects notes root %s', async (raw) => {
    storage.setItem(notesKey, raw)
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'invalid-root' })
  })

  it.each(['me', 'other'])(
    'registry does not certify missing fields for %s',
    async (portfolioId) => {
      storage.setItem('portfolios-v1', JSON.stringify([{ id: portfolioId, name: 'fixture' }]))
      const read = await readFieldOutcome({ portfolioId, field: 'holdings', storage })
      expect(read).toMatchObject({ status: 'failed', errorCode: 'missing' })
      expect(read.value).toBeUndefined()
    }
  )

  it('rejects tagged seed, including a seed row mixed with real holdings', async () => {
    for (const value of [
      [{ code: '2330', __seedFallback: true }],
      [{ code: '2330' }, { code: '2454', __seedFallback: true }],
    ]) {
      storage.setItem('pf-me-holdings-v2', JSON.stringify(value))
      expect(
        await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
      ).toMatchObject({ status: 'failed', errorCode: 'seed-fallback' })
    }
    storage.setItem(notesKey, '{"__seedFallback":true}')
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'seed-fallback' })
  })

  it.each([...ARRAY_FIELDS, ['portfolioNotes', 'notes-v1']])(
    '%s failed-only seed carrier preserves parsed legacy value without source authority or writes',
    async (field, suffix) => {
      const key = `pf-me-${suffix}`
      const seed =
        field === 'portfolioNotes'
          ? { __seedFallback: true, customNotes: 'legacy note' }
          : [
              { code: '2330', __seedFallback: true },
              { code: '9999', qty: 3 },
            ]
      for (const source of ['plaintext', 'encrypted']) {
        storage.clear()
        if (source === 'encrypted') await encrypt(storage, key, seed)
        else storage.setItem(key, JSON.stringify(seed))
        const before = snapshotBytes(storage)
        const getItem = vi.fn((name) => storage.getItem(name))
        const read = await readFieldOutcome({ portfolioId: 'me', field, storage: { getItem } })
        expect(read).toMatchObject({
          status: 'failed',
          errorCode: 'seed-fallback',
          value: seed,
          source: null,
          sourceVersion: null,
          authority: 'unknown',
          degraded: false,
        })
        expect(read.attempts.every((attempt) => attempt.status === 'failed')).toBe(true)
        expect(getItem.mock.calls).toEqual([[`${key}.encrypted`], [key]])
        expect(snapshotBytes(storage)).toEqual(before)
      }
    }
  )

  it('non-seed failures never carry parsed legacy value', async () => {
    for (const [raw, errorCode] of [
      ['{bad', 'invalid-json'],
      ['{}', 'invalid-root'],
      ['[null]', 'invalid-row'],
      ['[{"__seedFallback":true},null]', 'invalid-row'],
    ]) {
      storage.setItem('pf-me-holdings-v2', raw)
      const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
      expect(read).toMatchObject({
        status: 'failed',
        errorCode,
        source: null,
        authority: 'unknown',
      })
      expect(read.value).toBeUndefined()
    }
    for (const value of [{ customNotes: false }, { __seedFallback: true, riskProfile: 5 }]) {
      storage.setItem(notesKey, JSON.stringify(value))
      const read = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
      expect(read).toMatchObject({ status: 'failed', errorCode: 'invalid-field' })
      expect(read.value).toBeUndefined()
    }
  })

  it.each([{ plain: [] }, { plain: [{ code: '9999', qty: 3 }] }])(
    'F4 valid plaintext $plain wins over rejected encrypted seed carrier',
    async ({ plain }) => {
      const key = 'pf-me-holdings-v2'
      await encrypt(storage, key, [{ code: '2330', __seedFallback: true }])
      storage.setItem(key, JSON.stringify(plain))
      const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
      expect(read).toMatchObject({
        status: 'confirmed',
        value: plain,
        source: 'plaintext',
        degraded: true,
        authority: 'unknown',
        fallbackReason: 'seed-fallback',
        errorCode: null,
      })
      expect(read.attempts).toMatchObject([
        { status: 'failed', errorCode: 'seed-fallback', source: 'encrypted' },
        { status: 'confirmed', errorCode: null, source: 'plaintext' },
      ])
    }
  )

  it('first encrypted seed carrier wins when both sources are seed-tagged', async () => {
    const key = 'pf-me-holdings-v2'
    const encrypted = [{ code: 'encrypted-seed', __seedFallback: true }, { code: 'E-user' }]
    await encrypt(storage, key, encrypted)
    storage.setItem(key, JSON.stringify([{ code: 'plaintext-seed', __seedFallback: true }]))
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
    expect(read).toMatchObject({ status: 'failed', errorCode: 'seed-fallback', value: encrypted })
  })

  it('encrypted seed carrier fixes terminal seed-fallback while retaining later plaintext invalid-json', async () => {
    const key = 'pf-me-holdings-v2'
    const encrypted = [{ code: 'encrypted-seed', __seedFallback: true }, { code: 'E-user' }]
    await encrypt(storage, key, encrypted)
    storage.setItem(key, '{bad')
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
    expect(read).toMatchObject({ status: 'failed', errorCode: 'seed-fallback', value: encrypted })
    expect(read.attempts.map((attempt) => `${attempt.source}:${attempt.errorCode}`)).toEqual([
      'encrypted:seed-fallback',
      'plaintext:invalid-json',
    ])
  })

  it('storage exceptions remain failed attempts and never certify empty', async () => {
    const throwing = {
      getItem: vi.fn(() => {
        throw new Error('private storage failure')
      }),
    }
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage: throwing })
    expect(read).toMatchObject({ status: 'failed', errorCode: 'storage-read-failed' })
    expect(read.attempts).toHaveLength(2)
    expect(read.attempts.every((attempt) => attempt.errorCode === 'storage-read-failed')).toBe(true)
    expect(JSON.stringify(read)).not.toContain('private storage failure')
  })

  it('encrypted success selects captured bytes and never reads stale plaintext', async () => {
    await encrypt(storage, notesKey, { customNotes: 'current' })
    storage.setItem(notesKey, '{"customNotes":"old"}')
    const getItem = vi.fn((key) => storage.getItem(key))
    const read = await readFieldOutcome({
      portfolioId: 'me',
      field: 'portfolioNotes',
      storage: { getItem },
    })
    expect(read).toMatchObject({
      status: 'confirmed',
      source: 'encrypted',
      value: { customNotes: 'current' },
      authority: 'local',
      freshness: 'unknown',
    })
    expect(getItem.mock.calls).toEqual([[`${notesKey}.encrypted`]])
    expect(read.attempts).toHaveLength(1)
  })

  it.each([{ value: [] }, { value: [{ id: 'plain-row' }] }])(
    'retains decryption failure when selecting valid plaintext $value',
    async ({ value }) => {
      await encrypt(storage, 'pf-me-analysis-history-v1', [{ id: 'encrypted-row' }])
      const envelope = JSON.parse(storage.getItem('pf-me-analysis-history-v1.encrypted'))
      envelope.data = 'AAAA'
      storage.setItem('pf-me-analysis-history-v1.encrypted', JSON.stringify(envelope))
      storage.setItem('pf-me-analysis-history-v1', JSON.stringify(value))
      const read = await readFieldOutcome({ portfolioId: 'me', field: 'analysisHistory', storage })
      expect(read).toMatchObject({
        status: 'confirmed',
        source: 'plaintext',
        value,
        degraded: true,
        authority: 'unknown',
        freshness: 'unknown',
        fallbackReason: 'decrypt-failed',
      })
      expect(read.attempts[0]).toMatchObject({ status: 'failed', errorCode: 'decrypt-failed' })
    }
  )

  it.each([null, '{bad', '"raw"'])(
    'encrypted failure plus unusable plaintext %j has no selected value',
    async (raw) => {
      storage.setItem(`${notesKey}.encrypted`, '{"iv":"AAAA","data":"AAAA"}')
      if (raw !== null) storage.setItem(notesKey, raw)
      const read = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
      expect(read.status).toBe('failed')
      expect(read.value).toBeUndefined()
      expect(read.attempts[0].errorCode).toBe('decrypt-failed')
      expect(read.attempts[1].status).toBe('failed')
    }
  )

  it('encrypted parse and decrypted root failures also retain their own outcomes', async () => {
    storage.setItem(`${notesKey}.encrypted`, '{bad')
    storage.setItem(notesKey, '{}')
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'confirmed', degraded: true, fallbackReason: 'invalid-json' })
    await encrypt(storage, 'pf-me-holdings-v2', { code: '2330' })
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
    expect(read).toMatchObject({ status: 'failed', errorCode: 'invalid-root' })
    expect(read.attempts[0].errorCode).toBe('invalid-root')
  })

  it('distinguishes invalid encrypted envelopes from decrypted null/string roots and seed', async () => {
    storage.setItem(`${notesKey}.encrypted`, '{}')
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'invalid-envelope' })
    for (const value of [null, 'raw note']) {
      await encrypt(storage, notesKey, value)
      expect(
        await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
      ).toMatchObject({ status: 'failed', errorCode: 'invalid-root' })
    }
    await encrypt(storage, 'pf-me-holdings-v2', [{ code: '2330', __seedFallback: true }])
    expect(await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })).toMatchObject(
      { status: 'failed', errorCode: 'seed-fallback' }
    )
  })

  it('invalid decrypted shape can select valid plain only with failed encrypted attempt and unknown authority', async () => {
    const key = 'pf-me-log-v2'
    await encrypt(storage, key, { not: 'an array' })
    storage.setItem(key, '[{"id":"stale-plain"}]')
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'tradeLog', storage })
    expect(read).toMatchObject({
      status: 'confirmed',
      value: [{ id: 'stale-plain' }],
      source: 'plaintext',
      degraded: true,
      authority: 'unknown',
      freshness: 'unknown',
      fallbackReason: 'invalid-root',
    })
    expect(read.attempts).toMatchObject([
      { source: 'encrypted', status: 'failed', errorCode: 'invalid-root' },
      { source: 'plaintext', status: 'confirmed', errorCode: null },
    ])
  })

  it('unsupported crypto differs from missing and can only confirm plaintext validity', async () => {
    await encrypt(storage, notesKey, { customNotes: 'encrypted' })
    vi.stubGlobal('crypto', {})
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({ status: 'failed', errorCode: 'unsupported-crypto' })
    storage.setItem(notesKey, '{}')
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    ).toMatchObject({
      status: 'confirmed',
      authority: 'unknown',
      degraded: true,
      fallbackReason: 'unsupported-crypto',
    })
  })

  it('does not filter quantities or add legacy price hints to stored holdings', async () => {
    const value = [
      { code: '2330', qty: 0 },
      { code: '2454', qty: 'invalid' },
      { code: '3661', qty: 1 },
    ]
    storage.setItem('pf-me-holdings-v2', JSON.stringify(value))
    storage.setItem('pf-me-analysis-history-v1', '[{"holdings":[{"code":"3661","price":123}]}]')
    const read = await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage })
    expect(read.value).toEqual(value)
    expect(read.value.every((row) => !('price' in row))).toBe(true)
  })

  it('byte identities are stable equality hints, never revisions or freshness', async () => {
    storage.setItem(notesKey, '{}')
    const first = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    const second = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    expect(first.sourceVersion).toBe('fnv1a64:08f44b07b5901a25')
    expect(second.sourceVersion).toBe(first.sourceVersion)
    storage.setItem(notesKey, '{ }')
    const changed = await readFieldOutcome({ portfolioId: 'me', field: 'portfolioNotes', storage })
    expect(changed.sourceVersion).not.toBe(first.sourceVersion)
    expect(changed.value).toEqual(first.value)
    expect(changed.freshness).toBe('unknown')
    for (const key of ['requestId', 'baseRevision', 'dataVersion'])
      expect(changed).not.toHaveProperty(key)
  })

  it('mixed fields cannot mint a transaction; same-source batches also remain unknown', async () => {
    storage.setItem('pf-me-holdings-v2', '[]')
    await encrypt(storage, 'pf-me-log-v2', [])
    const bundle = await loadPortfolioSnapshotReadings('me', { storage })
    expect(Object.keys(bundle.fields)).toEqual([
      'holdings',
      'tradeLog',
      'analysisHistory',
      'newsEvents',
      'researchHistory',
      'portfolioNotes',
    ])
    expect(bundle.cohort).toBe('mixed')
    expect(bundle.fields.holdings.source).toBe('plaintext')
    expect(bundle.fields.tradeLog.source).toBe('encrypted')
    expect(Object.values(bundle.fields).every((read) => read.cohort === 'unknown')).toBe(true)
    storage.removeItem('pf-me-log-v2.encrypted')
    storage.setItem('pf-me-log-v2', '[]')
    expect((await loadPortfolioSnapshotReadings('me', { storage })).cohort).toBe('unknown')
  })

  it('reads do not migrate, write, remove, broadcast, log, or change any storage bytes', async () => {
    await encrypt(storage, notesKey, { customNotes: 'encrypted' })
    storage.setItem(notesKey, '{"customNotes":"stale"}')
    storage.setItem('pf-me-holdings-v2', '[]')
    const before = snapshotBytes(storage)
    const write = vi.spyOn(dom.window.Storage.prototype, 'setItem')
    const remove = vi.spyOn(dom.window.Storage.prototype, 'removeItem')
    const clear = vi.spyOn(dom.window.Storage.prototype, 'clear')
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const log = vi.spyOn(console, 'log')
    const warn = vi.spyOn(console, 'warn')
    await loadPortfolioSnapshotReadings('me', { storage })
    expect(snapshotBytes(storage)).toEqual(before)
    for (const spy of [write, remove, clear, dispatch, log, warn])
      expect(spy).not.toHaveBeenCalled()
  })

  it('default global storage and its blocked getter retain real outcomes', async () => {
    storage.setItem('pf-me-holdings-v2', '[]')
    vi.stubGlobal('localStorage', storage)
    expect(await readFieldOutcome({ portfolioId: 'me', field: 'holdings' })).toMatchObject({
      status: 'confirmed',
      value: [],
      source: 'plaintext',
    })
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked')
      },
    })
    try {
      expect(await readFieldOutcome({ portfolioId: 'me', field: 'holdings' })).toMatchObject({
        status: 'failed',
        errorCode: 'storage-read-failed',
        value: undefined,
      })
    } finally {
      Object.defineProperty(globalThis, 'localStorage', original)
    }
  })

  it('real realtime broadcast witness observes its positive control, then zero posts from typed reads', async () => {
    vi.stubGlobal('BroadcastChannel', BroadcastChannel)
    __resetPortfolioRealtimeSyncForTests()
    const listener = new BroadcastChannel(PORTFOLIO_REALTIME_SYNC_CHANNEL)
    const received = []
    listener.onmessage = (event) => received.push(event.data)
    const post = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100))
    try {
      broadcastPortfolioFieldSync({ portfolioId: 'me', suffix: 'analysis-history-v1', value: [] })
      await settle()
      expect(post).toHaveBeenCalledTimes(1)
      expect(received).toHaveLength(1)
      expect(received[0]).toMatchObject({
        portfolioId: 'me',
        suffix: 'analysis-history-v1',
        value: [],
      })
      post.mockClear()
      received.length = 0
      for (const [, suffix] of ARRAY_FIELDS) storage.setItem(`pf-me-${suffix}`, '[]')
      storage.setItem(notesKey, '{}')
      const bundle = await loadPortfolioSnapshotReadings('me', { storage })
      expect(Object.values(bundle.fields).every((reading) => reading.status === 'confirmed')).toBe(
        true
      )
      await settle()
      expect(post).not.toHaveBeenCalled()
      expect(received).toEqual([])
    } finally {
      listener.close()
    }
  })

  it('non-string storage values never confirm', async () => {
    const coercible = { toString: () => '[]' }
    for (const raw of [coercible, 123]) {
      const read = await readFieldOutcome({
        portfolioId: 'me',
        field: 'holdings',
        storage: { getItem: () => raw },
      })
      expect(read).toMatchObject({ status: 'failed', errorCode: 'invalid-storage-value' })
      expect(read.value).toBeUndefined()
    }
  })

  it('non-string or empty portfolioId resolves to a failed outcome instead of throwing', async () => {
    for (const portfolioId of [undefined, null, 123, '']) {
      await expect(
        readFieldOutcome({ portfolioId, field: 'holdings', storage })
      ).resolves.toMatchObject({ status: 'failed', errorCode: 'invalid-portfolio-id' })
    }
  })

  it('unsupported storage/field and invalid pid cannot certify a reading', async () => {
    expect(
      await readFieldOutcome({ portfolioId: 'me', field: 'holdings', storage: null })
    ).toMatchObject({ status: 'failed', errorCode: 'unsupported-storage' })
    expect(
      await readFieldOutcome({ portfolioId: '   ', field: 'holdings', storage })
    ).toMatchObject({
      status: 'failed',
      errorCode: 'invalid-portfolio-id',
    })
    expect(await readFieldOutcome({ portfolioId: 'me', field: 'bogus', storage })).toMatchObject({
      status: 'failed',
      errorCode: 'unsupported-field',
    })
  })
})

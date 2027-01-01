// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  useLocalBackupWorkflow,
  validateBackupImportPayload,
} from '../../src/hooks/useLocalBackupWorkflow.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    get length() {
      return store.size
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    dump() {
      return Object.fromEntries(Array.from(store.entries()).sort(([a], [b]) => a.localeCompare(b)))
    },
  }
}

function makeBackupFile(payload) {
  const text = JSON.stringify(payload)
  return {
    name: 'backup.json',
    size: text.length,
    text: async () => text,
  }
}

describe('PD-70 item #6 · backup import qty validation', () => {
  const originalLocalStorage = globalThis.localStorage
  /** @type {ReturnType<typeof createMemoryStorage>} */
  let memoryStorage

  beforeEach(() => {
    memoryStorage = createMemoryStorage({
      'pf-schema-version': '3',
      'pf-me-holdings-v2': JSON.stringify([{ code: '9901', name: '測試甲', qty: 200, cost: 100 }]),
      'pf-p-other-holdings-v2': JSON.stringify([
        { code: '9902', name: '測試乙', qty: 500, cost: 200 },
      ]),
      'pf-p-other-notes-v1': JSON.stringify({ customNotes: 'keep-unchanged' }),
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: memoryStorage,
      configurable: true,
      writable: true,
    })
  })

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    })
  })

  it('accepts formatted, zero, and absent qty in validateBackupImportPayload', () => {
    const validated = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [
          { code: '9901', name: '測試甲', qty: '1,000', cost: 100 },
          { code: '9902', name: '測試乙', qty: '１０００', cost: 200 },
          { code: '9903', name: '測試丙', qty: 0, cost: 100 },
          { code: '9904', name: '測試丁', cost: 100 },
        ],
      },
    })
    const rows = normalizeHoldings(validated.normalizedStorage['pf-me-holdings-v2'])
    expect(rows.map((r) => r.qty)).toEqual([1000, 1000, 0, 0])
  })

  it.each(['—', '', null, '12%', true])(
    'rejects whole backup import when one holding has unreadable qty=%j and leaves all portfolios untouched',
    async (badQty) => {
      const before = memoryStorage.dump()
      const flashSaved = vi.fn()
      const { result } = renderHook(() =>
        useLocalBackupWorkflow({
          requestConfirmation: async () => true,
          flashSaved,
        })
      )

      const file = makeBackupFile({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: badQty, cost: 100 }],
          'pf-p-other-holdings-v2': [{ code: '9902', name: '測試乙', qty: 999, cost: 200 }],
        },
      })

      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })

      expect(flashSaved).toHaveBeenCalled()
      expect(String(flashSaved.mock.calls.at(-1)?.[0] || '')).toContain('測試甲(9901)')
      expect(memoryStorage.dump()).toEqual(before)
    }
  )

  it('rejects backup import when the same portfolio has two active rows for the same code and leaves existing data untouched', async () => {
    const before = memoryStorage.dump()
    const flashSaved = vi.fn()
    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        requestConfirmation: async () => true,
        flashSaved,
      })
    )

    const file = makeBackupFile({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [
          { code: '2330', name: '台積電', qty: 100, cost: 900 },
          { code: '2330', name: '台積電', qty: 50, cost: 920 },
        ],
      },
    })

    await act(async () => {
      await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
    })

    expect(flashSaved).toHaveBeenCalled()
    const msg = String(flashSaved.mock.calls.at(-1)?.[0] || '')
    expect(msg).toContain('備份裡同一檔股票出現兩列以上')
    expect(msg).toContain('沒有動到現在的資料')
    expect(msg).toContain('台積電(2330)')
    expect(memoryStorage.dump()).toEqual(before)
  })

  it('rejects duplicate codes across whitespace or letter-case differences in the same portfolio', () => {
    expect(() =>
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-me-holdings-v2': [
            { code: '2330', name: '台積電', qty: 100, cost: 900 },
            { code: ' 2330 ', name: '台積電', qty: 50, cost: 920 },
          ],
        },
      })
    ).toThrow(/備份裡同一檔股票出現兩列以上.*沒有動到現在的資料/)

    expect(() =>
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-me-holdings-v2': [
            { code: '0050l', name: '正二測試', qty: 100, cost: 50 },
            { code: '0050L', name: '正二測試', qty: 50, cost: 52 },
          ],
        },
      })
    ).toThrow(/備份裡同一檔股票出現兩列以上.*沒有動到現在的資料/)
  })

  it('hides stock codes in duplicate-code error when aggregateOnly or insider portfolio', () => {
    let errA = null
    try {
      validateBackupImportPayload(
        {
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-schema-version': 3,
            'pf-me-holdings-v2': [
              { code: '2330', name: '台積電', qty: 100, cost: 900 },
              { code: '2330', name: '台積電', qty: 50, cost: 920 },
            ],
          },
        },
        { aggregateOnly: true }
      )
    } catch (error) {
      errA = error
    }
    expect(errA?.message).toContain('備份裡同一檔股票出現兩列以上')
    expect(errA?.message).toContain('沒有動到現在的資料')
    expect(errA?.message).not.toContain('2330')
    expect(errA?.message).not.toContain('台積電')

    let errB = null
    try {
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-9990-holdings-v2': [
            { code: '2330', name: '台積電', qty: 100, cost: 900 },
            { code: '2330', name: '台積電', qty: 50, cost: 920 },
          ],
        },
      })
    } catch (error) {
      errB = error
    }
    expect(errB?.message).toContain('備份裡同一檔股票出現兩列以上')
    expect(errB?.message).not.toContain('2330')
    expect(errB?.message).not.toContain('台積電')
  })

  it('hides stock codes in invalid-qty error when aggregateOnly or insider portfolio while keeping normal wording unchanged', () => {
    let errAgg = null
    try {
      validateBackupImportPayload(
        {
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-schema-version': 3,
            'pf-me-holdings-v2': [
              { code: '2330', name: '台積電', qty: 100, cost: 900 },
              { code: '2330', name: '台積電', qty: 50, cost: 920 },
              { code: '2317', name: '鴻海', qty: '?', cost: 150 },
            ],
          },
        },
        { aggregateOnly: true }
      )
    } catch (error) {
      errAgg = error
    }
    expect(errAgg?.message).toBe('備份檔有持股股數無法判讀，已拒絕匯入')
    expect(errAgg?.message).not.toContain('2317')
    expect(errAgg?.message).not.toContain('鴻海')

    let errInsider = null
    try {
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-9990-holdings-v2': [{ code: '2317', name: '鴻海', qty: '?', cost: 150 }],
        },
      })
    } catch (error) {
      errInsider = error
    }
    expect(errInsider?.message).toBe('備份檔有持股股數無法判讀，已拒絕匯入')

    let errNormal = null
    try {
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-me-holdings-v2': [{ code: '2317', name: '鴻海', qty: '?', cost: 150 }],
        },
      })
    } catch (error) {
      errNormal = error
    }
    expect(errNormal?.message).toBe('備份檔有持股股數無法判讀（鴻海(2317)），已拒絕匯入')
  })

  it('rejects duplicate codes even when one row is a 0-share or missing-qty cleared row (both orders)', () => {
    const cases = [
      [
        { code: '2330', name: '台積電', qty: 0, cost: 6, price: 10 },
        { code: '2330', name: '台積電', qty: 100, cost: 8, price: 10 },
        { code: '2317', name: '鴻海', qty: 100, cost: 8, price: 10 },
      ],
      [
        { code: '2330', name: '台積電', qty: 100, cost: 8, price: 10 },
        { code: '2330', name: '台積電', qty: 0, cost: 6, price: 10 },
        { code: '2317', name: '鴻海', qty: 100, cost: 8, price: 10 },
      ],
      [
        { code: '2317', name: '鴻海', cost: 140 },
        { code: '2317', name: '鴻海', qty: 100, cost: 150 },
      ],
      [
        { code: '2317', name: '鴻海', qty: 100, cost: 150 },
        { code: '2317', name: '鴻海', cost: 140 },
      ],
    ]
    for (const rows of cases) {
      expect(() =>
        validateBackupImportPayload({
          version: 1,
          app: 'portfolio-dashboard',
          storage: {
            'pf-schema-version': 3,
            'pf-me-holdings-v2': rows,
          },
        })
      ).toThrow(/備份裡同一檔股票出現兩列以上.*沒有動到現在的資料/)
    }
  })

  it('allows standalone 0-share/cleared rows, same code in different portfolios, and normal backups', () => {
    const validated = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [
          { code: '2330', name: '台積電', qty: 100, cost: 900 },
          { code: '2317', name: '鴻海', qty: 0, cost: 140 },
          { code: '2454', name: '聯發科', cost: 950 },
        ],
        'pf-p-other-holdings-v2': [
          { code: '2330', name: '台積電', qty: 200, cost: 910 },
          { code: '2454', name: '聯發科', qty: 50, cost: 1000 },
        ],
      },
    })
    expect(validated.normalizedStorage['pf-me-holdings-v2']).toHaveLength(3)
    expect(validated.normalizedStorage['pf-p-other-holdings-v2']).toHaveLength(2)
  })

  it.each([
    ['string', 'not-an-array'],
    ['object', { code: '2330', qty: 100 }],
    ['null', null],
    ['array containing non-object row', [{ code: '2330', qty: 100 }, 'bad-row']],
  ])(
    'rejects backup import when holdings field is %s and leaves existing storage untouched',
    async (_label, badHoldings) => {
      const before = memoryStorage.dump()
      const flashSaved = vi.fn()
      const { result } = renderHook(() =>
        useLocalBackupWorkflow({
          requestConfirmation: async () => true,
          flashSaved,
        })
      )

      const file = makeBackupFile({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-me-holdings-v2': badHoldings,
        },
      })

      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })

      expect(flashSaved).toHaveBeenCalled()
      expect(String(flashSaved.mock.calls.at(-1)?.[0] || '')).toContain(
        '備份檔 schema 不符合匯入格式'
      )
      expect(memoryStorage.dump()).toEqual(before)
    }
  )

  it('rejects non-array holdings in legacy backup keys (pf-holdings-v2 and data.holdings) and allows empty array or absent holdings key', () => {
    expect(() =>
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 3,
          'pf-holdings-v2': 'not-an-array',
        },
      })
    ).toThrow('備份檔 schema 不符合匯入格式')

    expect(() =>
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        data: {
          'pf-schema-version': 3,
          holdings: null,
        },
      })
    ).toThrow('備份檔 schema 不符合匯入格式')

    const emptyHoldings = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [],
      },
    })
    expect(emptyHoldings.normalizedStorage['pf-me-holdings-v2']).toEqual([])

    const withoutHoldings = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-notes-v1': { customNotes: 'only-notes' },
      },
    })
    expect(withoutHoldings.normalizedStorage['pf-me-holdings-v2']).toBeUndefined()
  })

  it('prefers canonical holdings key over legacy alias regardless of key order, and keeps legacy-only imports working', async () => {
    const validRow = [{ code: '2330', name: '台積電', qty: 100, cost: 900 }]

    const canonicalFirst = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': validRow,
        'pf-holdings-v2': [],
      },
    })
    expect(canonicalFirst.normalizedStorage['pf-me-holdings-v2']).toEqual(validRow)

    const legacyFirst = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-holdings-v2': [],
        'pf-me-holdings-v2': validRow,
      },
    })
    expect(legacyFirst.normalizedStorage['pf-me-holdings-v2']).toEqual(validRow)

    const legacyOnly = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-holdings-v2': validRow,
      },
    })
    expect(legacyOnly.normalizedStorage['pf-me-holdings-v2']).toEqual(validRow)

    const before = memoryStorage.dump()
    const flashSaved = vi.fn()
    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        requestConfirmation: async () => true,
        flashSaved,
      })
    )

    const badCases = [
      { 'pf-schema-version': 3, 'pf-me-holdings-v2': null, 'pf-holdings-v2': [] },
      { 'pf-schema-version': 3, 'pf-holdings-v2': [], 'pf-me-holdings-v2': null },
      { 'pf-schema-version': 3, 'pf-me-holdings-v2': 'corrupt', 'pf-holdings-v2': [] },
      { 'pf-schema-version': 3, 'pf-holdings-v2': [], 'pf-me-holdings-v2': 'corrupt' },
    ]
    for (const storage of badCases) {
      const file = makeBackupFile({ version: 1, app: 'portfolio-dashboard', storage })
      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })
      expect(String(flashSaved.mock.calls.at(-1)?.[0] || '')).toContain(
        '備份檔 schema 不符合匯入格式'
      )
      expect(memoryStorage.dump()).toEqual(before)
    }
  })

  it('rejects non-empty holdings arrays that normalize to empty (including report-J-7 both orders, [{}], and blank codes) while allowing [], partial codeless rows, and standalone 0-share rows', async () => {
    const before = memoryStorage.dump()
    const flashSaved = vi.fn()
    const { result } = renderHook(() =>
      useLocalBackupWorkflow({
        requestConfirmation: async () => true,
        flashSaved,
      })
    )

    const rejectStorages = [
      {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ qty: 10 }],
        'pf-holdings-v2': [{ code: '2330', qty: 20, cost: 1 }],
      },
      {
        'pf-schema-version': 3,
        'pf-holdings-v2': [{ code: '2330', qty: 20, cost: 1 }],
        'pf-me-holdings-v2': [{ qty: 10 }],
      },
      {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{}],
      },
      {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '   ', qty: 10, cost: 100 }],
      },
    ]

    for (const storage of rejectStorages) {
      const file = makeBackupFile({ version: 1, app: 'portfolio-dashboard', storage })
      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })
      expect(String(flashSaved.mock.calls.at(-1)?.[0] || '')).toContain(
        '備份檔 schema 不符合匯入格式'
      )
      expect(memoryStorage.dump()).toEqual(before)
    }

    const emptyAllowed = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: { 'pf-schema-version': 3, 'pf-me-holdings-v2': [] },
    })
    expect(emptyAllowed.normalizedStorage['pf-me-holdings-v2']).toEqual([])

    const partialCodelessAllowed = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [
          { qty: 10 },
          { code: '2330', name: '台積電', qty: 100, cost: 900 },
        ],
      },
    })
    expect(partialCodelessAllowed.normalizedStorage['pf-me-holdings-v2']).toHaveLength(2)

    const singleClearedAllowed = validateBackupImportPayload({
      version: 1,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '2317', name: '鴻海', qty: 0, cost: 140 }],
      },
    })
    expect(singleClearedAllowed.normalizedStorage['pf-me-holdings-v2']).toHaveLength(1)
  })
})

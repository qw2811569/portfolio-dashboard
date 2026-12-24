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
})

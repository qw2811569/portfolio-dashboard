// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  useLocalBackupWorkflow,
  validateBackupImportPayload,
} from '../../src/hooks/useLocalBackupWorkflow.js'
import { APP_ERROR_MESSAGES } from '../../src/lib/appMessages.js'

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

describe('PD-85 item #20 · backup import schemaVersion validation', () => {
  const originalLocalStorage = globalThis.localStorage
  /** @type {ReturnType<typeof createMemoryStorage>} */
  let memoryStorage

  beforeEach(() => {
    memoryStorage = createMemoryStorage({
      'pf-schema-version': '3',
      'pf-me-holdings-v2': JSON.stringify([{ code: '9901', name: '測試甲', qty: 200, cost: 100 }]),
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

  it.each([
    ['null', null],
    ['empty string', ''],
    ['whitespace string', '   '],
    ['em-dash', '—'],
    ['boolean false', false],
    ['boolean true', true],
    ['array', []],
    ['omitted key', undefined],
    ['fullwidth negative －１', '－１'],
    ['fullwidth decimal １．５', '１．５'],
    ['negative -1', -1],
    ['decimal 1.5', 1.5],
  ])(
    'rejects backup import when pf-schema-version is %s without showing schemaVersion：0',
    async (_label, badVersion) => {
      const before = memoryStorage.dump()
      const dialogs = []
      const flashSaved = vi.fn()
      const requestConfirmation = vi.fn(async (dialog) => {
        dialogs.push(dialog)
        if (typeof dialog?.onBeforeConfirm === 'function') {
          await dialog.onBeforeConfirm()
        }
        return true
      })
      const { result } = renderHook(() =>
        useLocalBackupWorkflow({
          requestConfirmation,
          flashSaved,
        })
      )

      const storage = {
        'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
      }
      if (badVersion !== undefined) {
        storage['pf-schema-version'] = badVersion
      }
      const file = makeBackupFile({
        version: 1,
        app: 'portfolio-dashboard',
        storage,
      })

      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })

      expect(dialogs.map((d) => d?.message || '').join('\n')).not.toContain('schemaVersion：0')
      expect(flashSaved).toHaveBeenCalled()
      expect(String(flashSaved.mock.calls.at(-1)?.[0] || '')).toContain(
        APP_ERROR_MESSAGES.backupSchemaMissing
      )
      expect(memoryStorage.dump()).toEqual(before)
    }
  )

  it.each([
    ['genuine numeric 0', 0, 0],
    ['string 1', '1', 1],
    ['numeric 1', 1, 1],
    ['numeric 2', 2, 2],
    ['numeric 3', 3, 3],
    ['fullwidth ３', '３', 3],
  ])(
    'accepts valid pf-schema-version %s and displays it in the review dialog',
    async (_label, input, expected) => {
      const validated = validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': input,
          'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
        },
      })
      expect(validated.schemaVersion).toBe(expected)

      const dialogs = []
      const requestConfirmation = vi.fn(async (dialog) => {
        dialogs.push(dialog)
        if (typeof dialog?.onBeforeConfirm === 'function') {
          await dialog.onBeforeConfirm()
          return true
        }
        return false
      })
      const { result } = renderHook(() =>
        useLocalBackupWorkflow({
          requestConfirmation,
          flashSaved: vi.fn(),
        })
      )
      const file = makeBackupFile({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': input,
          'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
        },
      })

      await act(async () => {
        await result.current.importLocalBackup({ target: { files: [file], value: 'backup.json' } })
      })

      expect(dialogs).toHaveLength(2)
      expect(dialogs[1].message).toContain(`schemaVersion：${expected}`)
    }
  )

  it.each([
    ['boolean true', true],
    ['empty string', ''],
  ])(
    'rejects backup payload.version=%s with backupUnsupportedVersion',
    (_label, badPayloadVersion) => {
      expect(() =>
        validateBackupImportPayload({
          version: badPayloadVersion,
          app: 'portfolio-dashboard',
          storage: {
            'pf-schema-version': 3,
            'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
          },
        })
      ).toThrow(APP_ERROR_MESSAGES.backupUnsupportedVersion(badPayloadVersion))
    }
  )

  it('rejects pf-schema-version=4 with backupSchemaTooNew', () => {
    expect(() =>
      validateBackupImportPayload({
        version: 1,
        app: 'portfolio-dashboard',
        storage: {
          'pf-schema-version': 4,
          'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
        },
      })
    ).toThrow(APP_ERROR_MESSAGES.backupSchemaTooNew(4))
  })

  it.each([1, '1'])('accepts backup payload.version=%j', (validVersion) => {
    const validated = validateBackupImportPayload({
      version: validVersion,
      app: 'portfolio-dashboard',
      storage: {
        'pf-schema-version': 3,
        'pf-me-holdings-v2': [{ code: '9901', name: '測試甲', qty: 300, cost: 100 }],
      },
    })
    expect(validated.schemaVersion).toBe(3)
  })
})

// #1387 race tools. Each one observes or holds work from outside the code under test:
// gated crypto (hold a crypto op by its AAD key), the real registered storage listener's
// returned promise, the real cloud-save timer callbacks, and a recording fetch.
import { webcrypto } from 'node:crypto'
import { vi } from 'vitest'

export const setCrypto = (value) =>
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true })

export function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {}
  /** @type {(reason?: any) => void} */
  let reject = () => {}
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

/** WebCrypto whose encrypt/decrypt for a given AAD key can be held for the first N calls. */
export function createGatedCrypto() {
  const subtle = webcrypto.subtle
  const holds = new Map()
  const decoder = new TextDecoder()
  const run = (op, alg, work) => {
    const aad = alg?.additionalData ? decoder.decode(alg.additionalData) : ''
    const hold = holds.get(`${op}:${aad}`)
    if (!hold || hold.calls.length >= hold.first) return work()
    const call = hold.gate.promise.then(work)
    hold.calls.push(call)
    return call
  }
  const crypto = {
    getRandomValues: (array) => webcrypto.getRandomValues(array),
    randomUUID: () => webcrypto.randomUUID(),
    subtle: {
      importKey: (...args) => subtle.importKey(...args),
      deriveKey: (...args) => subtle.deriveKey(...args),
      encrypt: (alg, key, data) => run('encrypt', alg, () => subtle.encrypt(alg, key, data)),
      decrypt: (alg, key, data) => run('decrypt', alg, () => subtle.decrypt(alg, key, data)),
    },
  }
  return {
    crypto,
    /** @param {'encrypt' | 'decrypt'} op @param {string} aad */
    hold(op, aad, { first = Infinity } = {}) {
      const hold = { gate: deferred(), calls: [], first }
      holds.set(`${op}:${aad}`, hold)
      return {
        calls: hold.calls,
        release: () => hold.gate.resolve(),
        settled: () => Promise.allSettled(hold.calls),
      }
    },
  }
}

/** Wraps every registered `storage` listener so a test can await the promise it returned. */
export function captureStorageListeners() {
  /** @type {Promise<any>[]} */
  const calls = []
  const realAdd = window.addEventListener
  const realRemove = window.removeEventListener
  const wrapped = new Map()
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    if (type !== 'storage' || typeof listener !== 'function')
      return realAdd.call(window, type, listener, options)
    const wrapper = (event) => {
      const result = listener(event)
      calls.push(Promise.resolve(result))
      return result
    }
    wrapped.set(listener, wrapper)
    return realAdd.call(window, type, wrapper, options)
  })
  vi.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) =>
    realRemove.call(
      window,
      type,
      (type === 'storage' && wrapped.get(listener)) || listener,
      options
    )
  )
  return {
    calls,
    /** Dispatches like another tab did and returns the listener promises of this event. */
    dispatch(key) {
      const before = calls.length
      window.dispatchEvent(new StorageEvent('storage', { key }))
      return calls.slice(before)
    },
  }
}

/** Collects the real callbacks of timers with this delay; firing returns their promises. */
export function captureTimers(delay) {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const pending = new Map()
  let nextId = 900000000
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) => {
    if (ms !== delay) return realSet(callback, ms, ...args)
    nextId += 1
    pending.set(nextId, () => callback(...args))
    return nextId
  })
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation((id) => {
    if (pending.has(id)) pending.delete(id)
    else realClear(id)
  })
  return {
    pending,
    fireAll() {
      const fired = [...pending.values()].map((callback) => callback())
      pending.clear()
      return fired
    },
  }
}

export const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
})

/** Recording fetch; `respond(request)` returns a response or a promise of one. */
export function createFetchRecorder(respond) {
  /** @type {{ url: string, action: string | null, body: any }[]} */
  const requests = []
  const fetchImpl = vi.fn(async (url, init = {}) => {
    let body = null
    try {
      body = init?.body ? JSON.parse(init.body) : null
    } catch {
      body = init?.body ?? null
    }
    const request = { url: String(url), action: body?.action ?? null, body }
    requests.push(request)
    return respond(request)
  })
  return { requests, fetchImpl }
}

export function storageDump() {
  const out = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    out[key] = localStorage.getItem(key)
  }
  return out
}

/** Storage that throws on chosen writes; reads and other writes go to the current storage. */
export function faultyStorage(fault) {
  const storage = localStorage
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => {
      if (fault.set?.(key)) throw new Error('QuotaExceededError (fixture)')
      storage.setItem(key, value)
    },
    removeItem: (key) => storage.removeItem(key),
    key: (i) => storage.key(i),
    get length() {
      return storage.length
    },
    clear: () => storage.clear(),
  }
}

export function backupFile(storage) {
  return new File(
    [JSON.stringify({ version: 1, app: 'portfolio-dashboard', storage })],
    'backup-1387.json',
    { type: 'application/json' }
  )
}

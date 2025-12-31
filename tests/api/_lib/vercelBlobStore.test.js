import { beforeEach, describe, expect, it, vi } from 'vitest'

const blobModule = vi.hoisted(() => ({
  factoryCalls: vi.fn(),
  put: vi.fn(async (...args) => ({ url: 'mocked-put', args })),
  get: vi.fn(async (...args) => ({ body: 'mocked-get', args })),
  list: vi.fn(async () => ({ blobs: [] })),
  head: vi.fn(async () => ({ size: 0 })),
  del: vi.fn(async () => undefined),
}))

vi.mock('@vercel/blob', () => {
  blobModule.factoryCalls()
  return {
    put: blobModule.put,
    get: blobModule.get,
    list: blobModule.list,
    head: blobModule.head,
    del: blobModule.del,
  }
})

describe('api/_lib/vercel-blob-store wrapper', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('lazy-imports @vercel/blob on first call', async () => {
    const { blobPut } = await import('../../../api/_lib/vercel-blob-store.js')
    expect(blobModule.factoryCalls).not.toHaveBeenCalled()

    const result = await blobPut('key', 'value')

    expect(result.url).toBe('mocked-put')
    expect(blobModule.factoryCalls).toHaveBeenCalledTimes(1)
  })

  it('caches the module after first import', async () => {
    const { blobGet } = await import('../../../api/_lib/vercel-blob-store.js')

    await blobGet('k1')
    await blobGet('k2')

    expect(blobModule.get).toHaveBeenCalledTimes(2)
  })

  it('exposes put/get/list/head/del', async () => {
    const store = await import('../../../api/_lib/vercel-blob-store.js')

    expect(typeof store.blobPut).toBe('function')
    expect(typeof store.blobGet).toBe('function')
    expect(typeof store.blobList).toBe('function')
    expect(typeof store.blobHead).toBe('function')
    expect(typeof store.blobDel).toBe('function')
  })
})

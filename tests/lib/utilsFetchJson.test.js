import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchJsonWithTimeout } from '../../src/lib/utils.js'

function mockFetchOnce({ ok = true, status = 200, statusText = 'OK', json }) {
  global.fetch = vi.fn().mockResolvedValue({ ok, status, statusText, json })
}

describe('lib/utils · fetchJsonWithTimeout JSON-parse honesty (SWEEP-24 #58)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('THROWS when a 2xx body is not valid JSON (was silently swallowed to {})', async () => {
    // A corrupt/truncated 200 body must surface as an error, not a fake empty-success.
    mockFetchOnce({ json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')) })
    await expect(fetchJsonWithTimeout('/x')).rejects.toThrow(/Invalid JSON from \/x/)
  })

  it('returns { response, data } for a valid JSON body', async () => {
    const body = { ok: true, items: [1, 2] }
    mockFetchOnce({ json: () => Promise.resolve(body) })
    const { data } = await fetchJsonWithTimeout('/x')
    expect(data).toEqual(body)
  })

  it('preserves a genuine empty-but-valid JSON object (not a parse failure)', async () => {
    mockFetchOnce({ json: () => Promise.resolve({}) })
    const { data } = await fetchJsonWithTimeout('/x')
    expect(data).toEqual({})
  })

  it('throws on a non-2xx response (unchanged behavior)', async () => {
    mockFetchOnce({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      json: () => Promise.resolve({}),
    })
    await expect(fetchJsonWithTimeout('/x')).rejects.toThrow(/HTTP 500/)
  })
})

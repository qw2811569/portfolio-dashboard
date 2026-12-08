// @ts-check

// B2b #5 (hostile QA): server-side gemini-research path containment. The old gate used
// `resolvedPath.startsWith(GEMINI_DIR)` WITHOUT a trailing path.sep, which admitted a
// same-prefix sibling traversal (e.g. `docs/gemini-research-evil/`). These tests pin the
// regression: traversal, sibling, absolute-escape, and null-byte all 403 before any read.

import { join, resolve, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fsState = vi.hoisted(() => ({
  exists: new Set(),
  reads: [],
  // Map of absolute path → JSON content; only reads inside GEMINI_DIR should hit this.
  contents: new Map(),
}))

const GEMINI_DIR = resolve(process.cwd(), 'docs/gemini-research')
const EVIL_SIBLING_DIR = resolve(process.cwd(), 'docs/gemini-research-evil')

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal()
  const existsSync = vi.fn((p) => fsState.exists.has(String(p)))
  const statSync = vi.fn(() => ({ mtime: new Date('2026-06-01T00:00:00.000Z') }))
  const readFileSync = vi.fn((p) => {
    const key = String(p)
    fsState.reads.push(key)
    const content = fsState.contents.get(key)
    if (content == null) throw new Error(`unexpected read: ${key}`)
    return content
  })
  const readdirSync = vi.fn(() => [])
  return {
    ...actual,
    default: { ...actual.default, existsSync, statSync, readFileSync, readdirSync },
    existsSync,
    statSync,
    readFileSync,
    readdirSync,
  }
})

vi.mock('../../api/_lib/auth-middleware.js', () => ({
  withApiAuth: (handler) => handler,
}))

import handler from '../../api/gemini-research.js'

function createMockResponse() {
  const response = {
    statusCode: null,
    body: null,
    status: vi.fn((statusCode) => {
      response.statusCode = statusCode
      return response
    }),
    json: vi.fn((body) => {
      response.body = body
      return response
    }),
    setHeader: vi.fn(),
  }
  return response
}

async function getFile(file) {
  const response = createMockResponse()
  await handler({ method: 'GET', query: { file }, headers: {} }, response)
  return response
}

describe('gemini-research API path containment', () => {
  beforeEach(() => {
    fsState.exists.clear()
    fsState.reads.length = 0
    fsState.contents.clear()
    // Legitimate file inside GEMINI_DIR
    const legitPath = join(GEMINI_DIR, 'news-2026-06-01.json')
    fsState.exists.add(legitPath)
    fsState.contents.set(
      legitPath,
      JSON.stringify({ freshness: '2026-06-01', facts: [{ id: 'a' }] })
    )
    // Planted sibling outside GEMINI_DIR (attacker-controlled)
    const siblingPath = join(EVIL_SIBLING_DIR, 'pwned.json')
    fsState.exists.add(siblingPath)
    fsState.contents.set(siblingPath, JSON.stringify({ pwned: true }))
    vi.clearAllMocks()
  })

  it('returns 410 retired for an in-bounds file request with zero filesystem reads', async () => {
    const response = await getFile('news-2026-06-01.json')
    expect(response.statusCode).toBe(410)
    expect(response.body).toMatchObject({ retired: true })
    expect(fsState.reads).toHaveLength(0)
  })

  it.each([
    ['../gemini-research-evil/pwned.json'],
    ['../../docs/gemini-research-evil/pwned.json'],
    ['../../../docs/gemini-research-evil/pwned.json'],
  ])('rejects traversal to same-prefix sibling %j with 403 before any read', async (file) => {
    const response = await getFile(file)
    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: 'Access denied' })
    expect(fsState.reads.filter((p) => !p.startsWith(`${GEMINI_DIR}${sep}`))).toEqual([])
    expect(fsState.reads).toHaveLength(0)
  })

  it('rejects an actual null byte with 403 before any filesystem access', async () => {
    const response = await getFile('news-2026-06-01.json\0ignored')
    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: 'Access denied' })
    expect(fsState.reads).toHaveLength(0)
  })

  it('rejects an absolute path with 403 before any filesystem access', async () => {
    const response = await getFile('/etc/passwd')
    expect(response.statusCode).toBe(403)
    expect(response.body).toEqual({ error: 'Access denied' })
    expect(fsState.reads).toHaveLength(0)
  })

  it('rejects deeply nested traversal that collapses back to the sibling', async () => {
    // path.resolve collapses the traversal to the sibling. The path.relative
    // containment gate must reject it before any filesystem access.
    const response = await getFile(`sub/${'../'.repeat(5)}docs/gemini-research-evil/pwned.json`)
    expect(response.statusCode).toBe(403)
    expect(fsState.reads).toHaveLength(0)
  })

  it('returns 410 retired (not 403) for a non-existent file still inside GEMINI_DIR', async () => {
    const response = await getFile('missing-2026-06-01.json')
    expect(response.statusCode).toBe(410)
    expect(response.body).toMatchObject({ retired: true })
    expect(fsState.reads).toHaveLength(0)
  })

  it('returns 410 retired with empty files array when listing without ?file', async () => {
    const response = createMockResponse()
    await handler({ method: 'GET', query: {}, headers: {} }, response)
    expect(response.statusCode).toBe(410)
    expect(response.body).toMatchObject({ retired: true, files: [] })
    expect(fsState.reads).toHaveLength(0)
  })
})

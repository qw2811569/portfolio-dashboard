// @ts-check

import { join, resolve, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const fsState = vi.hoisted(() => ({
  directoryEntries: [],
  reads: [],
  writes: [],
  // symlinkMap: real path a lexical path resolves to (identity unless a test plants a symlink)
  symlinkMap: {},
}))

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal()
  const existsSync = vi.fn(() => true)
  const mkdirSync = vi.fn()
  const readFileSync = vi.fn((path) => {
    fsState.reads.push(String(path))
    return JSON.stringify({
      category: 'trading-strategy',
      name: 'Trading Strategy',
      items: [],
      metadata: { itemCount: 0, lastUpdated: null },
    })
  })
  const readdirSync = vi.fn(() => [...fsState.directoryEntries])
  const writeFileSync = vi.fn((path) => {
    fsState.writes.push(String(path))
  })
  // realpathSync resolves symlinks; default is identity, a test can map a lexical path to an outside
  // real path to simulate a pre-planted symlink inside the knowledge base.
  const realpathSync = vi.fn((path) => fsState.symlinkMap[String(path)] ?? String(path))
  return {
    ...actual,
    default: {
      ...actual.default,
      existsSync,
      mkdirSync,
      readFileSync,
      readdirSync,
      writeFileSync,
      realpathSync,
    },
    existsSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    writeFileSync,
    realpathSync,
  }
})

vi.mock('../../api/_lib/auth-middleware.js', () => ({
  withApiAuth: (handler) => handler,
}))

import handler from '../../api/knowledge.js'

const DATA_DIR = resolve(process.cwd(), 'src/lib/knowledge-base')
const DATA_DIR_PREFIX = `${DATA_DIR}${sep}`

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
  }
  return response
}

async function postAdd(category) {
  const response = createMockResponse()
  await handler(
    {
      method: 'POST',
      query: {},
      body: {
        action: 'add',
        category,
        item: { title: 'Path containment regression' },
      },
    },
    response
  )
  return response
}

async function getKnowledge(query = {}) {
  const response = createMockResponse()
  await handler({ method: 'GET', query, body: {} }, response)
  return response
}

describe('knowledge API category path containment', () => {
  beforeEach(() => {
    fsState.directoryEntries.length = 0
    fsState.reads.length = 0
    fsState.writes.length = 0
    fsState.symlinkMap = {}
    vi.clearAllMocks()
  })

  it.each(['../../pwned', '../secret'])(
    'rejects traversal category %j before any filesystem access escapes DATA_DIR',
    async (category) => {
      const response = await postAdd(category)

      const outsideAccess = {
        reads: fsState.reads.filter((path) => !resolve(path).startsWith(DATA_DIR_PREFIX)),
        writes: fsState.writes.filter((path) => !resolve(path).startsWith(DATA_DIR_PREFIX)),
      }
      expect(outsideAccess).toEqual({ reads: [], writes: [] })
      expect(fsState.writes).toHaveLength(0)
      expect(response.statusCode).toBe(400)
    }
  )

  it.each(['/etc/foo', 'bad\0name', '', 'a.b', 'a\\b', null, 42])(
    'rejects non-slug category %j with 400 and no write',
    async (category) => {
      const response = await postAdd(category)

      expect(response.statusCode).toBe(400)
      expect(fsState.writes).toHaveLength(0)
    }
  )

  it('keeps a valid slug category write inside DATA_DIR', async () => {
    const response = await postAdd('trading-strategy')

    expect(response.statusCode).toBe(200)
    expect(fsState.writes).toEqual([join(DATA_DIR, 'trading-strategy.json')])
    expect(fsState.writes[0].startsWith(DATA_DIR_PREFIX)).toBe(true)
  })

  it('contains traversal filenames returned by the knowledge directory listing', async () => {
    fsState.directoryEntries.push('../secret.json')

    const response = await getKnowledge({ action: 'search', q: '' })

    expect(response.statusCode).toBe(200)
    expect(response.body).toEqual({ success: true, results: [] })
    expect(fsState.reads).toHaveLength(0)
  })

  it('keeps index, search, and stats GET behavior available', async () => {
    const indexResponse = await getKnowledge()
    const searchResponse = await getKnowledge({ action: 'search', q: 'strategy' })
    const statsResponse = await getKnowledge({ action: 'stats' })

    expect(indexResponse.statusCode).toBe(200)
    expect(indexResponse.body).toMatchObject({ success: true, index: { items: [] } })
    expect(searchResponse.body).toEqual({ success: true, results: [] })
    expect(statsResponse.body).toEqual({ success: true, stats: [] })
  })

  // B2b QA (Codex-as-Qwen §1): a valid-slug category whose on-disk file is a pre-planted symlink pointing
  // OUTSIDE the knowledge base must not read/write through it. Lexical containment alone would follow the
  // symlink; the realpathSync guard rejects it.
  it('blocks a valid-slug category whose file symlinks outside DATA_DIR', async () => {
    fsState.symlinkMap[join(DATA_DIR, 'evil.json')] = '/tmp/outside-knowledge.json'

    const response = await postAdd('evil')

    const outsideAccess = {
      reads: fsState.reads.filter((path) => !resolve(path).startsWith(DATA_DIR_PREFIX)),
      writes: fsState.writes.filter((path) => !resolve(path).startsWith(DATA_DIR_PREFIX)),
    }
    expect(outsideAccess).toEqual({ reads: [], writes: [] })
    expect(fsState.writes).toHaveLength(0)
    expect(response.statusCode).toBe(500) // add fails closed rather than escaping
  })

  it('does NOT false-reject when DATA_DIR itself is a symlink (two-sided realpath)', async () => {
    // Plant a base symlink: RESOLVED_DATA_DIR realpaths to /real/base, and the target realpaths to a file
    // UNDER /real/base. A one-sided guard comparing realTarget against the LEXICAL base would wrongly throw
    // here; the two-sided realpath (realBase vs realTarget) must let the legitimate write through.
    const realBase = `${sep}real${sep}base`
    fsState.symlinkMap[DATA_DIR] = realBase
    fsState.symlinkMap[join(DATA_DIR, 'trading-strategy.json')] = `${realBase}${sep}trading-strategy.json`

    const response = await postAdd('trading-strategy')
    expect(response.statusCode).toBe(200)
    expect(fsState.writes).toEqual([join(DATA_DIR, 'trading-strategy.json')])
  })

  it('keeps GET similar (fixed strategy-cases.json read) working and reads the real fixed file', async () => {
    const response = await getKnowledge({ action: 'similar', stockId: '2330' })

    expect(response.statusCode).toBe(200)
    expect(response.body).toMatchObject({ success: true })
    // Pin that the FIXED file was actually read (a mutated `../strategy-cases.json` would either escape
    // DATA_DIR or read a different path — asserting membership catches both, unlike a vacuous every()).
    expect(fsState.reads).toContain(join(DATA_DIR, 'strategy-cases.json'))
    expect(fsState.reads.every((path) => resolve(path).startsWith(DATA_DIR_PREFIX))).toBe(true)
  })
})

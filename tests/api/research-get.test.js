// @ts-check
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  getResearchArtifactKey: vi.fn(),
  getResearchPrefix: vi.fn(),
  listResearchObjects: vi.fn(),
  readResearchIndexWithMeta: vi.fn(),
  readResearchIndexForRebuild: vi.fn(),
  readResearchObject: vi.fn(),
  rebuildResearchIndex: vi.fn(),
  upsertResearchIndexReport: vi.fn(),
  writeBrainProposal: vi.fn(),
  writeResearchIndex: vi.fn(),
  writeResearchObject: vi.fn(),
}))

vi.mock('../../api/_lib/research-store.js', () => ({
  BRAIN_PROPOSAL_PREFIX: 'brain-proposals/',
  RESEARCH_INDEX_KEY: 'research-index.json',
  RESEARCH_PREFIX: 'research/',
  getResearchArtifactKey: store.getResearchArtifactKey,
  getResearchPrefix: store.getResearchPrefix,
  listResearchObjects: store.listResearchObjects,
  readResearchIndexWithMeta: store.readResearchIndexWithMeta,
  readResearchIndexForRebuild: store.readResearchIndexForRebuild,
  readResearchObject: store.readResearchObject,
  rebuildResearchIndex: store.rebuildResearchIndex,
  upsertResearchIndexReport: store.upsertResearchIndexReport,
  writeBrainProposal: store.writeBrainProposal,
  writeResearchIndex: store.writeResearchIndex,
  writeResearchObject: store.writeResearchObject,
}))

vi.mock('../../api/_lib/ai-provider.js', () => ({
  callAiText: vi.fn(),
  ensureAiConfigured: vi.fn(),
}))

vi.mock('../../src/lib/knowledgeEvolutionRuntime.js', () => ({
  buildKnowledgeEvolutionProposal: vi.fn(),
}))

const { default: handler } = await import('../../api/research.js')

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {},
  }
}

async function callGet(query = {}) {
  const req = { method: 'GET', query }
  const res = createMockResponse()
  await handler(req, res)
  return res
}

describe('api/research GET storage state handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.getResearchArtifactKey.mockImplementation(
      (scope, artifactId) => `research/${scope}/${artifactId}.json`
    )
    store.getResearchPrefix.mockImplementation((scope = '') =>
      scope ? `research/${scope}/` : 'research/'
    )
    store.writeResearchIndex.mockResolvedValue(undefined)
    // The rebuild re-reads the index (payload, source and CAS token from one read), then writes
    // through the CAS rebuild.
    store.readResearchIndexForRebuild.mockResolvedValue({
      payload: [],
      meta: { source: 'remote', degraded: false },
      versionToken: 'g-empty',
    })
    store.rebuildResearchIndex.mockImplementation(async (reports) => reports)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns 503 research-degraded when readWithMeta is degraded without payload', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: null,
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        cacheUpdatedAt: null,
        remoteGeneration: null,
        writable: false,
      },
    })

    const res = await callGet()

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      reports: null,
      error: 'research-degraded',
      degraded: true,
      degradedReason: 'transient',
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        writable: false,
        lastKnown: false,
      },
    })
    expect(store.listResearchObjects).not.toHaveBeenCalled()
  })

  it('serves degraded last-known index data with an explicit marker', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: [
        { timestamp: 2, code: '2330', title: 'new' },
        { timestamp: 1, code: '2308', title: 'old' },
      ],
      meta: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
        remoteGeneration: '7',
        writable: false,
      },
    })

    const res = await callGet({ code: '2330' })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      reports: [{ timestamp: 2, code: '2330', title: 'new' }],
      degraded: true,
      degradedReason: 'transient',
      storage: {
        source: 'local-cache',
        degraded: true,
        degradedReason: 'transient',
        cacheUpdatedAt: '2026-06-16T01:02:03.000Z',
        remoteGeneration: '7',
        writable: false,
        lastKnown: true,
      },
    })
  })

  it('fails closed with 503 research-unavailable when the fallback list throws', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: [],
      meta: { source: 'remote', degraded: false },
    })
    store.listResearchObjects.mockRejectedValue(new Error('list failed'))

    const res = await callGet()

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      reports: null,
      error: 'research-unavailable',
      detail: 'list failed',
    })
  })

  it('fails closed with 503 research-unavailable when a listed object cannot be read', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: [],
      meta: { source: 'remote', degraded: false },
    })
    store.listResearchObjects.mockResolvedValue([
      { key: 'research/2330/a.json', uploadedAt: '2026-06-15T00:00:00.000Z' },
    ])
    store.readResearchObject.mockRejectedValue(new Error('object read failed'))

    const res = await callGet({ code: '2330' })

    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      reports: null,
      error: 'research-unavailable',
      detail: 'object read failed',
    })
  })

  it('fails closed with 503 research-unavailable when the index read itself throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.readResearchIndexWithMeta.mockRejectedValue(new Error('index read failed'))

    const res = await callGet()

    // A hard throw on the index read (not a graceful degraded meta) must fail closed,
    // never collapse into a silent 200 empty.
    expect(res.statusCode).toBe(503)
    expect(res.payload).toMatchObject({
      reports: null,
      error: 'research-unavailable',
      detail: 'index read failed',
    })
    expect(store.listResearchObjects).not.toHaveBeenCalled()
    // the failure is surfaced in logs, not swallowed silently
    expect(warnSpy).toHaveBeenCalledWith(
      '[research] GET research history unavailable:',
      expect.any(Error)
    )
  })

  it('keeps a clean empty index as a legitimate 200 empty list when fallback has no objects', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: [],
      meta: { source: 'remote', degraded: false },
    })
    store.listResearchObjects.mockResolvedValue([])

    const res = await callGet()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({ reports: [] })
    expect(store.rebuildResearchIndex).not.toHaveBeenCalled()
  })

  it('returns fallback-listed reports and refreshes the index when clean index is empty', async () => {
    store.readResearchIndexWithMeta.mockResolvedValue({
      payload: [],
      meta: { source: 'remote', degraded: false },
    })
    store.listResearchObjects.mockResolvedValue([
      { key: 'research/2330/old.json', uploadedAt: '2026-06-14T00:00:00.000Z' },
      { key: 'research/2330/new.json', uploadedAt: '2026-06-15T00:00:00.000Z' },
    ])
    store.readResearchObject.mockImplementation(async (key) => ({
      key,
      timestamp: key.includes('new') ? 2 : 1,
      code: '2330',
    }))

    const res = await callGet({ code: '2330' })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toEqual({
      reports: [
        { key: 'research/2330/new.json', timestamp: 2, code: '2330' },
        { key: 'research/2330/old.json', timestamp: 1, code: '2330' },
      ],
    })
    expect(store.rebuildResearchIndex).toHaveBeenCalledWith(res.payload.reports, 'g-empty')
    expect(store.writeResearchIndex).not.toHaveBeenCalled()
  })
})

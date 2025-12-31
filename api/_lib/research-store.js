// @ts-check

import { createFlatDataPathResolver, createHybridStore } from './hybrid-store.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

export const RESEARCH_INDEX_KEY = 'research-index.json'
export const RESEARCH_PREFIX = 'research/'
export const BRAIN_PROPOSAL_PREFIX = 'brain-proposals/'
const RESEARCH_AUTHORITY_SOURCE = 'remote'

if (
  RESEARCH_AUTHORITY_SOURCE === 'remote' &&
  process.env.NODE_ENV !== 'test' &&
  String(process.env.STORAGE_PRIMARY_RESEARCH || '').trim() !== 'gcs'
) {
  console.warn(
    '[research-store] authoritySource=remote but STORAGE_PRIMARY_RESEARCH!=gcs — remote-authority degraded GCS path will NOT activate; reads stay local-first'
  )
}

function normalizeKey(key) {
  return String(key || '').trim()
}

function resolveDataPath(key = '') {
  return createFlatDataPathResolver(resolveStorageLocalDataDir())(key)
}

// One path segment: what a portfolio id or a stock code is allowed to look like.
// Segments end up verbatim in the GCS object name, so `..` or an empty segment
// would let a caller address objects outside the research keyspace. The local
// resolver flattens `/` to `__` and is safe either way; the remote one is not.
const SCOPE_SEGMENT = /^[A-Za-z0-9._-]+$/

function normalizeScope(scope) {
  const normalized = String(scope || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
  if (!normalized) throw new Error('[research-store] scope is required')
  const segments = normalized.split('/')
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || !SCOPE_SEGMENT.test(segment)) {
      throw new Error(`[research-store] invalid scope segment: ${JSON.stringify(segment)}`)
    }
  }
  return segments.join('/')
}

/**
 * Scope for one portfolio's research on one code.
 *
 * The corpus was keyed by code alone, so two portfolios researching the same
 * stock wrote to the same key and the later one silently won. Prefixing with the
 * portfolio id gives each its own namespace.
 *
 * `portfolioId` omitted returns the legacy code-only scope on purpose: callers
 * without a resolved portfolio keep writing exactly where they used to, so this
 * change adds a dimension instead of moving anyone's data.
 *
 * @param {string} code
 * @param {string} [portfolioId]
 * @returns {string}
 */
export function getResearchScope(code, portfolioId = '') {
  const normalizedCode = normalizeScope(code)
  const normalizedPortfolio = String(portfolioId || '').trim()
  if (!normalizedPortfolio) return normalizedCode
  return `${normalizeScope(normalizedPortfolio)}/${normalizedCode}`
}

function normalizeArtifactId(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/\.json$/i, '')
  if (!normalized) throw new Error('[research-store] artifact id is required')
  return normalized
}

function normalizeProposalId(value) {
  const normalized = String(value || '')
    .trim()
    .replace(/\.json$/i, '')
  if (!normalized) throw new Error('[research-store] proposal id is required')
  return normalized
}

export function getResearchPrefix(scope = '') {
  const normalizedScope = String(scope || '').trim()
  return normalizedScope ? `${RESEARCH_PREFIX}${normalizeScope(normalizedScope)}/` : RESEARCH_PREFIX
}

export function getResearchArtifactKey(scope, artifactId) {
  return `${getResearchPrefix(scope)}${normalizeArtifactId(artifactId)}.json`
}

export function getBrainProposalKey(proposalId) {
  return `${BRAIN_PROPOSAL_PREFIX}${normalizeProposalId(proposalId)}.json`
}

export const researchStore = createHybridStore({
  keyspaceId: 'research',
  loggerPrefix: 'research-store',
  envPrefix: 'RESEARCH',
  localPath: (key) => resolveDataPath(normalizeKey(key)),
  vercelKey: (key) => normalizeKey(key),
  gcsKey: (key) => normalizeKey(key),
  bucketClass: 'private',
  authoritySource: RESEARCH_AUTHORITY_SOURCE,
  promoteOnFallback: true,
})

export async function readResearchIndex(options = {}) {
  return researchStore.read(RESEARCH_INDEX_KEY, options)
}

export async function readResearchIndexWithMeta(options = {}) {
  return researchStore.readWithMeta(RESEARCH_INDEX_KEY, options)
}

export async function writeResearchIndex(payload, options = {}) {
  return researchStore.write(RESEARCH_INDEX_KEY, payload, options)
}

export async function readResearchIndexWithVersion(options = {}) {
  return researchStore.readWithVersion(RESEARCH_INDEX_KEY, options)
}

export async function writeResearchIndexIfVersion(payload, versionToken, options = {}) {
  return researchStore.writeIfVersion(RESEARCH_INDEX_KEY, payload, versionToken, options)
}

function mergeResearchIndex(currentPayload, report) {
  const current = Array.isArray(currentPayload) ? currentPayload : []
  return [report, ...current.filter((item) => item.timestamp !== report.timestamp)]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 30)
}

/**
 * Rebuilt reports merged into what another writer may have landed: one entry per timestamp, the
 * already-indexed entry winning (upserts instead let the incoming report win), then the same
 * newest-first order and cap as upserts.
 */
function mergeRebuiltResearchIndex(currentPayload, reports) {
  const current = Array.isArray(currentPayload) ? currentPayload : []
  const seen = new Set()
  return [...current, ...reports]
    .filter((item) => !seen.has(item?.timestamp) && seen.add(item?.timestamp))
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 30)
}

/**
 * The rebuild decision's observation: payload, source and CAS token all come from one read. A
 * clean remote read carries the generation it saw; anything else (clean miss, local primary) starts
 * create-only and relies on the conflict path to re-read and merge.
 */
export async function readResearchIndexForRebuild(options = {}) {
  const read = await researchStore.readWithMeta(RESEARCH_INDEX_KEY, options)
  const meta = read?.meta || {}
  const remote = meta.source === 'remote' && meta.degraded !== true
  return { ...read, versionToken: remote ? (meta.remoteGeneration ?? null) : null }
}

/**
 * Rebuild path (GET found no index): write onto the version read before the corpus was listed,
 * so an upsert that lands meanwhile is never overwritten by this older candidate; on a version
 * conflict, merge with what landed and retry.
 */
export async function rebuildResearchIndex(reports, versionToken, options = {}) {
  let base = { payload: [], versionToken }
  for (let attempts = 1; ; attempts += 1) {
    const next = mergeRebuiltResearchIndex(base.payload, reports)
    try {
      await writeResearchIndexIfVersion(next, base.versionToken ?? null, options)
      return next
    } catch (error) {
      if (error?.code !== 'VERSION_CONFLICT' || attempts >= 3) throw error
      const latest = await readResearchIndexWithVersion(options)
      base = {
        payload: Array.isArray(latest?.payload) ? latest.payload : [],
        versionToken: latest?.versionToken ?? null,
      }
    }
  }
}

export async function upsertResearchIndexReport(report, options = {}) {
  let attempts = 0
  while (attempts++ < 3) {
    const current = await readResearchIndexWithVersion(options)
    const next = mergeResearchIndex(current?.payload, report)
    try {
      await writeResearchIndexIfVersion(next, current?.versionToken || null, options)
      return next
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < 3) continue
      throw error
    }
  }

  throw new Error('[research-store] failed to update research index after CAS retries')
}

export async function readResearchObject(key, options = {}) {
  return researchStore.read(normalizeKey(key), options)
}

export async function writeResearchObject(key, payload, options = {}) {
  return researchStore.write(normalizeKey(key), payload, options)
}

export async function deleteResearchObject(key, options = {}) {
  return researchStore.delete(normalizeKey(key), options)
}

export async function listResearchObjects(prefix = '', options = {}) {
  return researchStore.list(normalizeKey(prefix), options)
}

export async function readResearchArtifact(scope, artifactId, options = {}) {
  return readResearchObject(getResearchArtifactKey(scope, artifactId), options)
}

export async function writeResearchArtifact(scope, artifactId, payload, options = {}) {
  return writeResearchObject(getResearchArtifactKey(scope, artifactId), payload, options)
}

export async function readBrainProposal(proposalId, options = {}) {
  return readResearchObject(getBrainProposalKey(proposalId), options)
}

export async function writeBrainProposal(proposalId, payload, options = {}) {
  return writeResearchObject(getBrainProposalKey(proposalId), payload, options)
}

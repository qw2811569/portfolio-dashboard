// @ts-check

import fs from 'node:fs/promises'
import path from 'node:path'

import { writeAnalysisHistoryObject } from '../../../api/_lib/analysis-history-store.js'
import { writeBrainObject } from '../../../api/_lib/brain-store.js'
import { writeResearchObject } from '../../../api/_lib/research-store.js'
import { silentDropMuteStore } from '../../../api/_lib/silent-drop-mute-store.js'
import { silentDropStore } from '../../../api/_lib/silentDropLog.js'
import { acquireLock, releaseLock } from '../../../api/_lib/cron-lock.js'
import { writeBenchmarkSnapshotStore } from '../../../api/_lib/benchmark-snapshot-store.js'
import { writeChipsSnapshot } from '../../../api/_lib/chips-snapshot-store.js'
import { writeClosePrices } from '../../../api/_lib/close-price-store.js'
import { writeFinMindHealth } from '../../../api/_lib/finmind-health-store.js'
import { writePortfolioSnapshotStore } from '../../../api/_lib/portfolio-snapshots-store.js'
import { writeTdccLargeHolderCache } from '../../../api/_lib/tdcc-cache-store.js'
import { writeTelemetry } from '../../../api/_lib/telemetry-store.js'
import { createPrefixStore } from '../../../api/_lib/prefix-store.js'
import { createSingletonStore } from '../../../api/_lib/singleton-store.js'
import {
  readTrackedStocks,
  writeTrackedStocksIfVersion,
} from '../../../api/_lib/tracked-stocks-store.js'
import { resolveFinmindPriceCacheDir } from '../../../api/finmind.js'
import { _internal as warmFinmindInternal } from '../../../api/cron/warm-finmind-dataset.js'
import { appendMorningNoteAlert } from '../../../api/_lib/morning-note.js'
import { appendPendingDecision } from '../../../api/_lib/pending-decisions-store.js'
import { appendTradeAuditEntry } from '../../../api/_lib/trade-audit.js'
import knowledgeHandler from '../../../api/knowledge.js'

const mode = String(process.argv[2] || 'write')
const dataRoot = path.resolve(String(process.env.STORAGE_LOCAL_DATA_DIR || ''))
if (!dataRoot) throw new Error('STORAGE_LOCAL_DATA_DIR is required')

const localOnly = {
  storagePolicyOverride: {
    primary: 'local',
    shadowRead: false,
    shadowWrite: false,
  },
}

if (mode === 'read') {
  const brainPath = path.join(dataRoot, 'compat-brain.json')
  const tracked = await readTrackedStocks('compat', localOnly)
  console.log(
    JSON.stringify({
      brain: JSON.parse(await fs.readFile(brainPath, 'utf8')),
      tracked: tracked?.payload || null,
    })
  )
  process.exit(0)
}

const date = '2026-07-20'
const now = `${date}T12:00:00.000Z`

await writeAnalysisHistoryObject('compat-analysis.json', { source: 'release-a' }, localOnly)
await writeBrainObject('compat-brain.json', { source: 'release-a' }, localOnly)
await writeResearchObject('compat-research.json', { source: 'release-a' }, localOnly)
await silentDropMuteStore.write('compat-mute.json', { entries: [] }, localOnly)
await silentDropStore.write('compat-silent-drop.json', { entries: [] }, localOnly)
await writeBenchmarkSnapshotStore(date, { date, generatedAt: now }, localOnly)
await writeChipsSnapshot(
  date,
  { date, generatedAt: now, holdings: {}, meta: { source: 'release-a' } },
  localOnly
)
await writeClosePrices(
  date,
  {
    date,
    asOf: now,
    basis: 'shioaji-raw',
    prices: {
      2330: { close: 1000, ts: now, exchange: 'TSE' },
    },
    // canonical write shape (HPI §2.2): errors[] and the exact meta set
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'release-a',
      collector: 'tests/deploy/fixtures/release-storage-probe.mjs',
      collectedAt: now,
      universeCount: 1,
      trackedTotal: 1,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: 1,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      universeCoverage: {
        status: 'complete',
        missingHoldingsPortfolios: [],
        conflictingHoldingsPortfolios: [],
        unresolvedIdentityCodes: [],
      },
    },
  },
  localOnly
)
await writeFinMindHealth({ markers: {}, updatedAt: now }, localOnly)
await writePortfolioSnapshotStore('compat', date, { date, generatedAt: now }, localOnly)
await writeTdccLargeHolderCache({ snapshots: [], generatedAt: now }, localOnly)
await writeTelemetry({ events: [], updatedAt: now }, localOnly)
await appendMorningNoteAlert({ type: 'release-cwd-probe', createdAt: now })
await appendPendingDecision({
  id: 'release-cwd-probe',
  question: 'Does WORKSPACE_ROOT stay on the source workspace?',
  options: [
    { key: 'A', label: 'Yes' },
    { key: 'B', label: 'No' },
  ],
  createdAt: now,
})
await appendTradeAuditEntry({
  ts: now,
  portfolioId: 'compat',
  action: 'release-cwd-probe',
  before: { value: 1 },
  after: { value: 2 },
  disclaimerAckedAt: now,
})

const knowledgeResponse = {
  statusCode: 200,
  body: null,
  status(statusCode) {
    this.statusCode = statusCode
    return this
  },
  json(body) {
    this.body = body
    return this
  },
}
await knowledgeHandler(
  {
    method: 'POST',
    headers: { host: 'localhost' },
    query: {},
    body: {
      action: 'add',
      category: 'strategy-cases',
      item: { title: 'Release cwd workspace probe' },
    },
  },
  knowledgeResponse
)
if (knowledgeResponse.statusCode !== 200) {
  throw new Error(`knowledge workspace write failed: ${JSON.stringify(knowledgeResponse.body)}`)
}

const prefixStore = createPrefixStore({
  keyspaceId: 'compat.prefix',
  loggerPrefix: 'compat-prefix',
  resolveStoragePolicy: () => localOnly.storagePolicyOverride,
  vercelPrefix: 'compat-prefix',
})
await prefixStore.write('runtime.json', { source: 'release-a' })

const singletonStore = createSingletonStore({
  keyspaceId: 'compat.singleton',
  loggerPrefix: 'compat-singleton',
  resolveStoragePolicy: () => localOnly.storagePolicyOverride,
  vercelKey: ({ id }) => `compat-singleton/${String(id || '').trim()}.json`,
})
await singletonStore.write({ id: 'runtime' }, { source: 'release-a' })

await writeTrackedStocksIfVersion(
  'compat',
  { portfolioId: 'compat', stocks: [{ code: '2330', name: '台積電', type: '股票' }] },
  null,
  localOnly
)

const lock = await acquireLock('release-cwd-probe', { ttlMs: 30_000 })
if (!lock) throw new Error('failed to acquire release-cwd probe lock')
const lockPath = path.join(dataRoot, 'cron-locks', 'release-cwd-probe.lock')
const lockWasExternal = await fs.stat(lockPath).then(
  () => true,
  () => false
)
await releaseLock(lock)

const finmindPriceCacheDir = resolveFinmindPriceCacheDir()
const finmindWarmCacheDir = warmFinmindInternal.resolveFinmindCacheDir()
await fs.mkdir(finmindPriceCacheDir, { recursive: true })
await fs.writeFile(path.join(finmindPriceCacheDir, 'release-cwd-probe.json'), '{}\n', 'utf8')

console.log(
  JSON.stringify({
    dataRoot,
    lockPath,
    lockWasExternal,
    finmindPriceCacheDir,
    finmindWarmCacheDir,
  })
)

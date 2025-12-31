// @vitest-environment node

import { afterEach, describe, expect, it } from 'vitest'

import {
  brainStore,
  portfolioEventsStore,
  portfolioHoldingsStore,
} from '../../api/_lib/brain-store.js'
import { chipsSnapshotStore } from '../../api/_lib/chips-snapshot-store.js'
import { analysisHistoryStore } from '../../api/_lib/analysis-history-store.js'

const CASES = [
  ['brain', 'STORAGE_PRIMARY_BRAIN', brainStore],
  ['portfolio events', 'STORAGE_PRIMARY_PORTFOLIO_EVENTS', portfolioEventsStore],
  ['portfolio holdings', 'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS', portfolioHoldingsStore],
  ['chips snapshots', 'STORAGE_PRIMARY_CHIPS_SNAPSHOT', chipsSnapshotStore],
  ['analysis history', 'STORAGE_PRIMARY_ANALYSIS_HISTORY', analysisHistoryStore],
]

const originalValues = Object.fromEntries(
  CASES.map(([, envName]) => [envName, process.env[envName]])
)

afterEach(() => {
  for (const [envName, value] of Object.entries(originalValues)) {
    if (value === undefined) delete process.env[envName]
    else process.env[envName] = value
  }
})

describe('remote-authority storage defaults', () => {
  it.each(CASES)('%s resolves an unset primary to GCS', (_name, envName, store) => {
    delete process.env[envName]

    expect(store.resolveStoragePolicy().primary).toBe('gcs')
  })

  it.each(CASES)('%s preserves an explicit GCS primary', (_name, envName, store) => {
    process.env[envName] = 'gcs'

    expect(store.resolveStoragePolicy().primary).toBe('gcs')
  })
})

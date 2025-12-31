// @ts-check

import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  resolveStorageDataDir,
  resolveStorageLocalDataDir,
} from '../../api/_lib/local-data-root.js'
import { resolveKnowledgeDataDir } from '../../api/knowledge.js'

describe('API local data root', () => {
  it('preserves the legacy cwd/data identity when the shared root is unset', () => {
    expect(resolveStorageLocalDataDir({ env: {}, cwd: '/source/repo' })).toBe(
      path.join('/source/repo', 'data')
    )
  })

  it('makes an explicit source data root identical to the legacy source cwd fallback', () => {
    const cwd = '/source/repo'
    const legacyRoot = resolveStorageLocalDataDir({ env: {}, cwd })
    const explicitRoot = resolveStorageLocalDataDir({
      env: { STORAGE_LOCAL_DATA_DIR: path.join(cwd, 'data') },
      cwd,
    })

    expect(explicitRoot).toBe(legacyRoot)
    expect(resolveStorageDataDir('', 'cron-locks', { env: {}, cwd })).toBe(
      resolveStorageDataDir('', 'cron-locks', {
        env: { STORAGE_LOCAL_DATA_DIR: explicitRoot },
        cwd,
      })
    )
  })

  it('routes flat and store-specific fallbacks through STORAGE_LOCAL_DATA_DIR', () => {
    const env = { STORAGE_LOCAL_DATA_DIR: '/external/api-data' }
    expect(resolveStorageLocalDataDir({ env, cwd: '/release/a' })).toBe('/external/api-data')
    expect(resolveStorageDataDir('', 'cron-locks', { env, cwd: '/release/a' })).toBe(
      path.join('/external/api-data', 'cron-locks')
    )
    expect(resolveStorageDataDir('FINMIND_CACHE_DIR', 'finmind-cache', {
      env,
      cwd: '/release/a',
    })).toBe(path.join('/external/api-data', 'finmind-cache'))
  })

  it('keeps dedicated store overrides ahead of the shared root', () => {
    const env = {
      STORAGE_LOCAL_DATA_DIR: '/external/api-data',
      CLOSE_PRICE_DATA_DIR: '/dedicated/close-price',
    }
    expect(resolveStorageDataDir('CLOSE_PRICE_DATA_DIR', 'close-price', {
      env,
      cwd: '/release/a',
    })).toBe('/dedicated/close-price')
  })

  it('keeps mutable knowledge content on WORKSPACE_ROOT with a legacy cwd fallback', () => {
    expect(resolveKnowledgeDataDir({ env: {}, cwd: '/source/repo' })).toBe(
      path.join('/source/repo', 'src', 'lib', 'knowledge-base')
    )
    expect(resolveKnowledgeDataDir({
      env: { WORKSPACE_ROOT: '/source/workspace' },
      cwd: '/release/a',
    })).toBe(path.join('/source/workspace', 'src', 'lib', 'knowledge-base'))
  })
})

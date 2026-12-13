// @ts-check

import { localOnly } from './local-authority.js'
import path from 'node:path'

/**
 * Resolve the shared VM-local data root.
 *
 * With no override this deliberately preserves the legacy `cwd/data` identity.
 * Release-cwd PM2 launches set STORAGE_LOCAL_DATA_DIR to the source repo's data
 * directory so mutable state does not become release-specific.
 *
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [options]
 */
export function resolveStorageLocalDataDir({ env = process.env, cwd = process.cwd() } = {}) {
  return String(env.STORAGE_LOCAL_DATA_DIR || '').trim() || path.join(cwd, 'data')
}

/**
 * Resolve a store-specific data directory while preserving its existing
 * override precedence: dedicated override, shared root/subdirectory, legacy
 * cwd fallback through resolveStorageLocalDataDir().
 *
 * @param {string} overrideEnvName
 * @param {string} [subdirectory]
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string }} [options]
 */
export function resolveStorageDataDir(
  overrideEnvName,
  subdirectory = '',
  { env = process.env, cwd = process.cwd() } = {}
) {
  const override = String((overrideEnvName && env[overrideEnvName]) || '').trim()
  if (override && !localOnly(env)) return override
  const root = resolveStorageLocalDataDir({ env, cwd })
  return subdirectory ? path.join(root, subdirectory) : root
}

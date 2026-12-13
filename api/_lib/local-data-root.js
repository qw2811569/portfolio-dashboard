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
 * SSD mode refuses divergent overrides. Legacy mode retains its existing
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
  const root = resolveStorageLocalDataDir({ env, cwd })
  const target = subdirectory ? path.join(root, subdirectory) : root
  if (!override) return target
  if (!localOnly(env)) return override
  if (!path.isAbsolute(override) || path.resolve(override) !== path.resolve(target)) {
    throw new Error(
      `${overrideEnvName} conflicts with the SSD directory. Migrate data before switching.`
    )
  }
  return target
}

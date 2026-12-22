// @ts-check

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { localOnly } from '../../api/_lib/local-authority.js'
import { resolveStorageLocalDataDir } from '../../api/_lib/local-data-root.js'

/**
 * Where the runtime repo lives — state, not code.
 *
 * Since deploy v2 those are different directories. Code is exec'd from
 * `/var/www/app/current`, a symlink into a release that `cleanup_releases`
 * eventually deletes, while `data/`, `.tmp/` and the coordination logs stay in
 * the runtime repo. Deriving the root from `import.meta.url` silently follows the
 * code, so a migrated unit writes its state into a directory scheduled for
 * deletion. That is data loss, not the quiet no-op the entry-guard bug caused.
 *
 * Every jcv systemd unit already declares
 * `Environment=WORKSPACE_ROOT=/home/chenkuichen/app/portfolio-dashboard` — the
 * scripts simply never read it. Prefer that, and keep the module-relative
 * derivation as the fallback so local runs, tests and any non-systemd caller
 * resolve exactly as they did before.
 *
 * On the mac-mini the launchd jobs declare the SSD data directory instead. In
 * SSD-only mode `STORAGE_LOCAL_DATA_DIR` is mandatory and absolute, so the state
 * root is already known: the directory that holds `data/`. Requiring a second
 * setting for the same fact stopped daily-snapshot and morning-note on every run
 * from their first day there (2026-12-18 to 2026-12-22).
 *
 * @param {string} importMetaUrl caller's `import.meta.url`
 * @param {number} [levelsUp] directories to climb from the module to reach the repo root
 * @param {string | undefined} [entryPath] defaults to `process.argv[1]`
 * @returns {string}
 */
export function resolveWorkspaceRoot(importMetaUrl, levelsUp = 1, entryPath = process.argv[1]) {
  const declared = String(process.env.WORKSPACE_ROOT || '').trim()
  if (declared) return path.resolve(declared)
  // Throws when SSD-only mode is on without an absolute data directory.
  if (localOnly()) return path.dirname(path.resolve(resolveStorageLocalDataDir()))

  // Nothing declared. The module-relative fallback is right for a local checkout,
  // but it is exactly wrong for a deployed one: from
  // /var/www/app/current/agent-bridge-standalone/workers/x.mjs it resolves to
  // /var/www/app/current, so `data/` would be written into a release that
  // cleanup_releases deletes. Today the six migrated units are safe only because
  // each declares WORKSPACE_ROOT — drop that line and the loss is silent.
  //
  // A symlinked entry path is the signal that a deployment is in play (the units
  // exec through `current`). Refuse rather than guess.
  if (entryPath && launchedThroughSymlink(entryPath)) {
    throw new Error(
      'WORKSPACE_ROOT is required when launching through a symlinked path ' +
        `(${entryPath}): the module-relative fallback would resolve state into the ` +
        'deployed release directory. Declare Environment=WORKSPACE_ROOT=<runtime repo> ' +
        'in the systemd unit, or pass it explicitly.'
    )
  }

  const moduleDir = path.dirname(fileURLToPath(importMetaUrl))
  return path.resolve(moduleDir, ...Array.from({ length: levelsUp }, () => '..'))
}

/** Whether `entryPath` reaches its target through at least one symlink. */
function launchedThroughSymlink(entryPath) {
  try {
    return realpathSync(entryPath) !== path.resolve(entryPath)
  } catch {
    // Unresolvable entry path is not a deployment signal; let the caller fall back.
    return false
  }
}

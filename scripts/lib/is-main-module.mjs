// @ts-check

import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/**
 * Whether this module is the process entry point, tolerating a symlinked path.
 *
 * `import.meta.url` is always the resolved real path, but `process.argv[1]` is
 * whatever the caller typed. When a systemd unit runs
 * `node /var/www/app/current/scripts/deep-scan.mjs`, `current` is a symlink into
 * `/var/www/app/releases/<uuid>-<sha>/`, so the two forms never match and the
 * plain comparison silently skips `main()` — the process exits 0 having done
 * nothing, which reads as a clean run to systemd and to anything watching exit
 * codes. That is exactly how it failed on jcv-dev: 1 second, no output,
 * `ExecMainStatus=0`.
 *
 * Compare the raw form first so a non-symlinked invocation costs no syscall.
 *
 * @param {string} importMetaUrl caller's `import.meta.url`
 * @param {string | undefined} [entryPath] defaults to `process.argv[1]`
 * @returns {boolean}
 */
export function isMainModule(importMetaUrl, entryPath = process.argv[1]) {
  if (!entryPath) return false
  if (importMetaUrl === pathToFileURL(entryPath).href) return true
  try {
    return importMetaUrl === pathToFileURL(realpathSync(entryPath)).href
  } catch {
    // Entry path no longer resolvable — not something to guess about.
    return false
  }
}

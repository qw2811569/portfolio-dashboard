// @ts-check
/**
 * Control-plane pin validation, kept out of `vm-deploy-webhook.mjs` on purpose.
 *
 * That module calls `app.listen()` at load time, so importing it from a test
 * binds port 3010. CI runs on the self-hosted runner that lives on the same VM
 * as the live webhook, so the import raced the running service and failed with
 * EADDRINUSE — a green local run, a red CI run, and nothing to do with the code
 * under test. Pure predicates belong somewhere importable.
 */
import { existsSync } from 'node:fs'
import path from 'node:path'

/**
 * Files that exist in BOTH legacy and v2 releases.
 *
 * `.git` is excluded by the rsync that builds a release and
 * `release-manifest.json` only exists on v2, so neither can be a marker without
 * rejecting perfectly good releases.
 */
export const CONTROL_PLANE_MARKERS = Object.freeze([
  'scripts/vm-atomic-deploy.sh',
  'deploy/pm2-ecosystem.config.cjs',
])

/**
 * @param {string} dir release directory the webhook is pinned to
 * @param {(p: string) => boolean} [existsImpl]
 * @returns {{ok: boolean, reason?: string, dir: string, checkedMarkers: string[]}}
 */
export function validateControlPlanePin(dir, existsImpl = existsSync) {
  if (!existsImpl(dir)) {
    return {
      ok: false,
      reason: 'release_dir_missing',
      dir,
      checkedMarkers: [...CONTROL_PLANE_MARKERS],
    }
  }
  const missing = CONTROL_PLANE_MARKERS.filter((marker) => !existsImpl(path.join(dir, marker)))
  if (missing.length > 0) {
    return { ok: false, reason: 'control_plane_markers_missing', dir, checkedMarkers: missing }
  }
  return { ok: true, dir, checkedMarkers: [] }
}

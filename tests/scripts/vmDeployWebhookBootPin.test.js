// @ts-check
import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { validateControlPlanePin } from '../../scripts/vm-deploy-webhook-pin.mjs'

/**
 * 2026-07-20: the webhook stayed pinned to a release that cleanup had deleted.
 * Every deploy step then exited 127, while `/healthz` answered `ok:true` and
 * POST kept enqueueing deploys that could not succeed. 32 days.
 *
 * These pin the detector itself. The 503 wiring on `/healthz` and the POST
 * handler is asserted separately by whoever exercises the express app; what must
 * never regress silently is the predicate that decides "this release is unusable".
 */

const MARKERS = ['scripts/vm-atomic-deploy.sh', 'deploy/pm2-ecosystem.config.cjs']

/** @param {string[]} markers */
function makeRelease(markers) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ctrl-pin-'))
  for (const marker of markers) {
    const full = path.join(dir, marker)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, '#!/usr/bin/env bash\n')
  }
  return dir
}

describe('validateControlPlanePin', () => {
  it('accepts a release carrying both control-plane markers', () => {
    const dir = makeRelease(MARKERS)
    try {
      expect(validateControlPlanePin(dir)).toMatchObject({ ok: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects a release directory that no longer exists — the outage shape', () => {
    const dir = makeRelease(MARKERS)
    rmSync(dir, { recursive: true, force: true })
    const result = validateControlPlanePin(dir)
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('release_dir_missing')
  })

  it('rejects a directory that exists but is not a release', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ctrl-pin-empty-'))
    try {
      const result = validateControlPlanePin(dir)
      expect(result.ok).toBe(false)
      expect(result.reason).toBe('control_plane_markers_missing')
      expect(result.checkedMarkers).toEqual(MARKERS)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('names exactly which marker is missing', () => {
    const dir = makeRelease(['scripts/vm-atomic-deploy.sh'])
    try {
      const result = validateControlPlanePin(dir)
      expect(result.ok).toBe(false)
      expect(result.checkedMarkers).toEqual(['deploy/pm2-ecosystem.config.cjs'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not use .git or release-manifest.json as markers', () => {
    // A release is built by rsync with `--exclude='/.git/'`, and
    // release-manifest.json only exists on v2 releases. Either would reject
    // perfectly good releases.
    const dir = makeRelease(MARKERS)
    try {
      expect(validateControlPlanePin(dir).ok).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

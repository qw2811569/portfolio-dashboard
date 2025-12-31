// @ts-check
/**
 * hybrid-store forwards `options.signal` to every GCS impl call (PR-HPI-3d), and keeps the pre-3d call shapes
 * when no signal is given (two arguments for reads, no `signal` key in the write opts) — Codex R2 finding 2.
 * The transport itself is witnessed in tests/api/gcs-storage.transport.test.js.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('hybrid-store · forwards options.signal to every GCS impl, and keeps the old call shapes without one', () => {
  let dataDir = ''
  beforeEach(() => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-signal-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = 'jcv-test-private'
  })
  afterEach(() => {
    delete process.env.STORAGE_LOCAL_DATA_DIR
    delete process.env.GCS_BUCKET_PRIVATE
    rmSync(dataDir, { recursive: true, force: true })
  })

  async function createProbeStore() {
    const { createHybridStore } = await import('../../api/_lib/hybrid-store.js')
    return createHybridStore({ keyspaceId: 'signal_probe', loggerPrefix: 'signal-probe', envPrefix: 'SIGNAL_PROBE', storagePolicyFallback: 'gcs', localPath: (key) => path.join(dataDir, key), vercelKey: (key) => key, gcsKey: (key) => key, bucketClass: 'private', authoritySource: 'remote', promoteOnFallback: false })
  }
  function createImpls(seen) {
    return {
      gcsReadWithVersionImpl: vi.fn(async (...args) => { seen.push(['readWithVersion', args]); return null }),
      gcsWriteIfGenerationImpl: vi.fn(async (...args) => { seen.push(['writeIfVersion', args]); return { generation: 1 } }),
      gcsReadImpl: vi.fn(async (...args) => { seen.push(['read', args]); return null }),
      gcsWriteImpl: vi.fn(async (...args) => { seen.push(['write', args]); return { generation: 1 } }),
    }
  }

  it('readWithVersion / writeIfVersion / read / write hand the caller\'s signal to the injected GCS impls', async () => {
    const store = await createProbeStore()
    const controller = new AbortController()
    const seen = []
    const options = { storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false }, signal: controller.signal, ...createImpls(seen) }
    await store.readWithVersion('probe.json', options)
    await store.writeIfVersion('probe.json', { a: 1 }, null, options)
    await store.read('probe.json', options)
    await store.write('probe.json', { a: 2 }, options)
    expect(seen.map(([name]) => name)).toEqual(['readWithVersion', 'writeIfVersion', 'read', 'write'])
    for (const [name, args] of seen) expect(args[args.length - 1]?.signal, name).toBe(controller.signal)
  })

  it('without a signal the impls receive the pre-3d call shapes: two arguments for reads, no `signal` key in the write opts', async () => {
    const store = await createProbeStore()
    const seen = []
    const options = { storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false }, ...createImpls(seen) }
    await store.readWithVersion('probe.json', options)
    await store.writeIfVersion('probe.json', { a: 1 }, null, options)
    await store.read('probe.json', options)
    await store.write('probe.json', { a: 2 }, options)
    const byName = Object.fromEntries(seen)
    expect(byName.readWithVersion).toHaveLength(2)
    expect(byName.read).toHaveLength(2)
    expect(byName.writeIfVersion).toHaveLength(5)
    expect(byName.write).toHaveLength(4)
    expect('signal' in byName.writeIfVersion[4]).toBe(false)
    expect('signal' in byName.write[3]).toBe(false)
  })
})

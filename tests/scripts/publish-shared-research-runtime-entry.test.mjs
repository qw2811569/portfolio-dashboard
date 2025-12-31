import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ order: [], runtime: vi.fn(), publish: vi.fn() }))
vi.mock('../../scripts/lib/publish-shared-research-vm.mjs', async importOriginal => ({
  ...await importOriginal(), loadVmRuntimeEnvironment: calls.runtime,
}))
vi.mock('../../api/_lib/shared-research.js', () => ({
  publishSharedResearchPacket: calls.publish,
  validateSharedResearchPacket: packet => packet,
}))
import { main } from '../../scripts/publish-shared-research.mjs'

describe('runtime environment is wired into the publishing CLI', () => {
  beforeEach(() => {
    calls.order.length = 0
    calls.runtime.mockReset().mockImplementation(() => calls.order.push('environment'))
    calls.publish.mockReset().mockImplementation(async () => {
      calls.order.push('publish'); return { publishStatus: 'LOCAL_ONLY', readback: {} }
    })
  })
  const options = () => ({ argv: ['--packet', '-', '--runtime-env', '/var/www/app/releases/approved'],
    readStdinImpl: async () => JSON.stringify({source_sha:'a'.repeat(64),records:[],sources:[]}),
    store: {}, env: {}, logger: {log:vi.fn()} })
  it('loads the declared runtime before the publish operation', async () => {
    const opts = options(); await main(opts)
    expect(calls.runtime).toHaveBeenCalledWith({releaseDir:'/var/www/app/releases/approved',env:opts.env})
    expect(calls.order).toEqual(['environment','publish'])
  })
  it('never writes when runtime environment validation fails', async () => {
    calls.runtime.mockImplementation(() => {throw new Error('RUNTIME_REJECTED')})
    await expect(main(options())).rejects.toThrow('RUNTIME_REJECTED')
    expect(calls.publish).not.toHaveBeenCalled()
  })
  it('dry-run does not inspect PM2 or publish, even with the runtime flag', async () => {
    const opts = options(); opts.argv.push('--dry-run'); await main(opts)
    expect(calls.runtime).not.toHaveBeenCalled()
    expect(calls.publish).not.toHaveBeenCalled()
  })
})

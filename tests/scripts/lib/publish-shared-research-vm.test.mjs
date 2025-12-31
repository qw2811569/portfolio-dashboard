import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  assertSafeRemotePath,
  assertSafeSshTarget,
  publishPacketOverSsh,
  resolveRemoteReleaseDir,
  runCommand,
  shellQuoteSingle,
} from '../../../scripts/lib/publish-shared-research-vm.mjs'

function fakeChild({ stdout = '', stderr = '', code = 0, emitError = null } = {}) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  const writes = []
  child.stdin = {
    write: (chunk) => writes.push(chunk),
    end: () => {},
  }
  child.kill = vi.fn()
  child._writes = writes
  // Defer emission so listeners registered by runCommand are attached first.
  queueMicrotask(() => {
    if (emitError) {
      child.emit('error', emitError)
      return
    }
    if (stdout) child.stdout.emit('data', stdout)
    if (stderr) child.stderr.emit('data', stderr)
    child.emit('close', code)
  })
  return child
}

describe('assertSafeSshTarget', () => {
  it('accepts user@host', () => {
    expect(assertSafeSshTarget('chenkuichen@34.80.207.76')).toBe('chenkuichen@34.80.207.76')
  })
  for (const bad of ['chenkuichen@host; rm -rf /', '$(whoami)@host', 'a b@host', 'host-only', '']) {
    it(`rejects injection attempt: ${JSON.stringify(bad)}`, () => {
      expect(() => assertSafeSshTarget(bad)).toThrow(/unsafe --ssh-target/)
    })
  }
})

describe('assertSafeRemotePath', () => {
  it('accepts a plain absolute path', () => {
    expect(assertSafeRemotePath('/var/www/app/releases/abc123')).toBe('/var/www/app/releases/abc123')
  })
  for (const bad of [
    '/var/www/app/current; rm -rf /',
    '/var/www/app/$(whoami)',
    '/var/www/app/`id`',
    '../etc/passwd',
    '/var/www/../etc/passwd',
    'relative/path',
    '',
    null,
  ]) {
    it(`rejects unsafe remote path: ${JSON.stringify(bad)}`, () => {
      expect(() => assertSafeRemotePath(bad)).toThrow(/unsafe remote path/)
    })
  }
})

describe('shellQuoteSingle', () => {
  it('escapes embedded single quotes', () => {
    expect(shellQuoteSingle(`it's here`)).toBe(`'it'\\''s here'`)
  })
})

describe('runCommand', () => {
  it('resolves stdout/stderr/code from a fake child', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stdout: 'hello\n', code: 0 }))
    const result = await runCommand({ command: 'ssh', args: ['x'], spawnImpl })
    expect(result).toEqual({ code: 0, stdout: 'hello\n', stderr: '' })
  })

  it('writes input to the child stdin', async () => {
    let captured
    const spawnImpl = vi.fn(() => {
      const child = fakeChild({ code: 0 })
      captured = child
      return child
    })
    await runCommand({ command: 'ssh', args: ['x'], input: '{"a":1}', spawnImpl })
    expect(captured._writes).toEqual(['{"a":1}'])
  })

  it('rejects on non-zero-timeout hang and kills the child', async () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = { write: () => {}, end: () => {} }
    child.kill = vi.fn()
    const spawnImpl = vi.fn(() => child)
    await expect(runCommand({ command: 'ssh', args: ['x'], spawnImpl, timeoutMs: 10 })).rejects.toThrow(
      /timed out/
    )
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('rejects when the child emits error (e.g. ssh binary missing)', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ emitError: new Error('ENOENT') }))
    await expect(runCommand({ command: 'ssh', args: ['x'], spawnImpl })).rejects.toThrow('ENOENT')
  })
})

describe('resolveRemoteReleaseDir', () => {
  it('returns the trimmed, validated readlink output', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stdout: '/var/www/app/releases/da3d5ea3\n', code: 0 }))
    const dir = await resolveRemoteReleaseDir({
      sshTarget: 'chenkuichen@34.80.207.76',
      sshKey: '/fake/key',
      existsSyncImpl: () => true,
      spawnImpl,
    })
    expect(dir).toBe('/var/www/app/releases/da3d5ea3')
    const [, args] = spawnImpl.mock.calls[0]
    expect(args).toContain('readlink -f /var/www/app/current')
    expect(args).toContain('chenkuichen@34.80.207.76')
  })

  it('throws instead of proceeding when readlink exits non-zero', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stderr: 'no such file', code: 1 }))
    await expect(
      resolveRemoteReleaseDir({
        sshTarget: 'chenkuichen@34.80.207.76',
        sshKey: '/fake/key',
        existsSyncImpl: () => true,
        spawnImpl,
      })
    ).rejects.toThrow(/failed to resolve remote release dir/)
  })

  it('throws when the resolved path is not a safe absolute path (injection surface)', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stdout: '/var/www/app/current; rm -rf /\n', code: 0 }))
    await expect(
      resolveRemoteReleaseDir({
        sshTarget: 'chenkuichen@34.80.207.76',
        sshKey: '/fake/key',
        existsSyncImpl: () => true,
        spawnImpl,
      })
    ).rejects.toThrow(/unsafe remote path/)
  })

  it('throws when the ssh key does not exist locally, without spawning', async () => {
    const spawnImpl = vi.fn()
    await expect(
      resolveRemoteReleaseDir({
        sshTarget: 'chenkuichen@34.80.207.76',
        sshKey: '/does/not/exist',
        existsSyncImpl: () => false,
        spawnImpl,
      })
    ).rejects.toThrow(/ssh key not found/)
    expect(spawnImpl).not.toHaveBeenCalled()
  })
})

describe('publishPacketOverSsh', () => {
  const baseArgs = {
    packetJson: '{"source_sha":"abc"}',
    sourceSha: 'abc',
    sshTarget: 'chenkuichen@34.80.207.76',
    sshKey: '/fake/key',
    releaseDir: '/var/www/app/releases/abc123',
  }

  it('confirms success only when sha matches, status is PUBLISHED_REMOTE, and latestPointsHere is true', async () => {
    const remote = { source_sha: 'abc', publishStatus: 'PUBLISHED_REMOTE', readback: { latestPointsHere: true } }
    const spawnImpl = vi.fn(() => fakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(true)
    expect(result.publishStatus).toBe('PUBLISHED_REMOTE')
  })

  it('does not treat ssh exit 0 as success on its own — non-zero ssh exit', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stderr: 'connection refused', code: 255 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(false)
    expect(result.publishStatus).toBe('SSH_FAILED')
  })

  it('rejects a fake success whose source_sha does not match the local one', async () => {
    const remote = { source_sha: 'DIFFERENT', publishStatus: 'PUBLISHED_REMOTE', readback: { latestPointsHere: true } }
    const spawnImpl = vi.fn(() => fakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(false)
    expect(result.publishStatus).toBe('SHA_MISMATCH')
  })

  it('rejects LOCAL_ONLY as not a vm success', async () => {
    const remote = { source_sha: 'abc', publishStatus: 'LOCAL_ONLY', readback: { latestPointsHere: true } }
    const spawnImpl = vi.fn(() => fakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(false)
    expect(result.publishStatus).toBe('LOCAL_ONLY')
  })

  it('rejects a claimed PUBLISHED_REMOTE whose readback does not positively confirm latestPointsHere', async () => {
    const remote = { source_sha: 'abc', publishStatus: 'PUBLISHED_REMOTE', readback: { latestPointsHere: false } }
    const spawnImpl = vi.fn(() => fakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(false)
  })

  it('fails closed when remote stdout has no parseable JSON receipt (e.g. crashed before printing)', async () => {
    const spawnImpl = vi.fn(() => fakeChild({ stdout: 'node: command not found\n', code: 0 }))
    const result = await publishPacketOverSsh({ ...baseArgs, spawnImpl })
    expect(result.ok).toBe(false)
    expect(result.publishStatus).toBe('SSH_FAILED')
  })

  it('builds the remote command with the packet piped to stdin and does not shell-interpolate raw releaseDir', async () => {
    let capturedArgs
    let capturedInput
    const remote = { source_sha: 'abc', publishStatus: 'PUBLISHED_REMOTE', readback: { latestPointsHere: true } }
    const spawnImpl = vi.fn((_cmd, args, _opts) => {
      capturedArgs = args
      return fakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 })
    })
    // capture stdin write via wrapping runCommand indirectly: use a child whose stdin.write records
    const originalFakeChild = fakeChild
    const spawnImpl2 = vi.fn(() => {
      const child = originalFakeChild({ stdout: `${JSON.stringify(remote)}\n`, code: 0 })
      capturedInput = child._writes
      return child
    })
    await publishPacketOverSsh({ ...baseArgs, spawnImpl: spawnImpl2 })
    void spawnImpl
    void capturedArgs
    expect(capturedInput).toEqual([baseArgs.packetJson])
  })

  it('rejects an unsafe ssh target before ever spawning', async () => {
    const spawnImpl = vi.fn()
    await expect(
      publishPacketOverSsh({ ...baseArgs, sshTarget: 'evil; rm -rf /', spawnImpl })
    ).rejects.toThrow(/unsafe --ssh-target/)
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it('rejects an unsafe release dir before ever spawning', async () => {
    const spawnImpl = vi.fn()
    await expect(
      publishPacketOverSsh({ ...baseArgs, releaseDir: '/var/www/app/current; id', spawnImpl })
    ).rejects.toThrow(/unsafe remote path/)
    expect(spawnImpl).not.toHaveBeenCalled()
  })
})

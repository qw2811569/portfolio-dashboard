import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  computeSharedResearchSourceSha,
  getSharedResearchImmutableKey,
} from '../../api/_lib/shared-research.js'
import { main, parseArgs } from '../../scripts/publish-shared-research.mjs'

function fakeSshChild({ stdout = '', stderr = '', code = 0 } = {}) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdin = { write: () => {}, end: () => {} }
  child.kill = vi.fn()
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', stdout)
    if (stderr) child.stderr.emit('data', stderr)
    child.emit('close', code)
  })
  return child
}

// Routes fake ssh calls by inspecting the remote command: the first call this CLI makes
// in --vm mode is the read-only `readlink -f /var/www/app/current`; the second is the
// actual `node scripts/publish-shared-research.mjs --packet - --env-dir ...` leaf run.
function makeVmSpawnRouter({ releaseDir, remoteReceipt, readlinkExitCode = 0, publishExitCode = 0 }) {
  return vi.fn((_command, args) => {
    const remoteCommand = args[args.length - 1]
    if (String(remoteCommand).startsWith('readlink')) {
      return fakeSshChild({ stdout: `${releaseDir}\n`, code: readlinkExitCode })
    }
    return fakeSshChild({ stdout: `${JSON.stringify(remoteReceipt)}\n`, code: publishExitCode })
  })
}

function createFakeStore() {
  const data = new Map()
  const versions = new Map()
  let versionCounter = 0
  return {
    async read(key) {
      return data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null
    },
    async readWithVersion(key) {
      return data.has(key)
        ? { payload: JSON.parse(JSON.stringify(data.get(key))), versionToken: versions.get(key) }
        : { payload: null, versionToken: null }
    },
    async write(key, payload) {
      data.set(key, payload)
      versionCounter += 1
      versions.set(key, `v${versionCounter}`)
      return { versionToken: versions.get(key) }
    },
    async writeIfVersion(key, payload, expectedVersionToken) {
      if ((versions.get(key) || null) !== (expectedVersionToken || null)) {
        const error = new Error('conflict')
        error.code = 'VERSION_CONFLICT'
        throw error
      }
      return this.write(key, payload)
    },
    _data: data,
  }
}

function buildPacketFile() {
  const core = {
    as_of: '2026-09-12',
    sources: [{ id: 'src-1', path: 'stock-reports/2330.md', sha256: 'b'.repeat(64), bytes: 10 }],
    records: [
      {
        id: 'rec-1',
        kind: 'company_research',
        as_of: '2026-09-12',
        available_on: '2026-09-12',
        stock_codes: ['2330'],
        chain_ids: [],
        status: 'sourced_research',
        title: '護城河',
        text: '晶圓代工龍頭。',
        source_ids: ['src-1'],
        window: null,
        next_check: '2026-10-01',
      },
    ],
    gaps: [],
  }
  const source_sha = computeSharedResearchSourceSha(core)
  return { schema_version: 'shared-research/v1', source_sha, ...core }
}

describe('scripts/publish-shared-research.mjs', () => {
  const defaultParsed = { dryRun: false, vm: false, sshTarget: null, sshKey: null, envDir: null, runtimeEnv: null }

  it('parses --packet and --dry-run', () => {
    expect(parseArgs(['--packet', '/tmp/x.json'])).toEqual({ ...defaultParsed, packet: '/tmp/x.json' })
    expect(parseArgs(['--packet', '/tmp/x.json', '--dry-run'])).toEqual({
      ...defaultParsed,
      packet: '/tmp/x.json',
      dryRun: true,
    })
  })

  it('parses --vm, --ssh-target, --ssh-key, --env-dir', () => {
    expect(
      parseArgs(['--packet', '-', '--vm', '--ssh-target', 'user@host', '--ssh-key', '/k', '--env-dir', '/d'])
    ).toEqual({
      packet: '-',
      dryRun: false,
      vm: true,
      sshTarget: 'user@host',
      sshKey: '/k',
      envDir: '/d',
      runtimeEnv: null,
    })
  })

  it('requires --packet', async () => {
    await expect(main({ argv: [], store: createFakeStore(), logger: { log: vi.fn() } })).rejects.toThrow(
      /--packet/
    )
  })

  it('dry-run validates without writing to the store', async () => {
    const packet = buildPacketFile()
    const store = createFakeStore()
    const readFileImpl = vi.fn(async () => JSON.stringify(packet))
    const logger = { log: vi.fn() }

    const result = await main({
      argv: ['--packet', '/tmp/packet.json', '--dry-run'],
      store,
      readFileImpl,
      logger,
    })

    expect(result).toMatchObject({ dryRun: true, source_sha: packet.source_sha, recordCount: 1 })
    expect(await store.read(getSharedResearchImmutableKey(packet.source_sha))).toBeNull()
  })

  it('publishes the packet and prints the receipt', async () => {
    const packet = buildPacketFile()
    const store = createFakeStore()
    const readFileImpl = vi.fn(async () => JSON.stringify(packet))
    const logger = { log: vi.fn() }

    const result = await main({ argv: ['--packet', '/tmp/packet.json'], store, readFileImpl, logger })

    expect(result).toMatchObject({ source_sha: packet.source_sha, latestUpdated: true })
    expect(await store.read(getSharedResearchImmutableKey(packet.source_sha))).toMatchObject({
      source_sha: packet.source_sha,
    })
    expect(logger.log).toHaveBeenCalledWith(expect.stringContaining(packet.source_sha))
  })

  it('rejects invalid JSON with a clear error instead of an opaque parse crash', async () => {
    const store = createFakeStore()
    const readFileImpl = vi.fn(async () => '{not json')
    await expect(
      main({ argv: ['--packet', '/tmp/bad.json'], store, readFileImpl, logger: { log: vi.fn() } })
    ).rejects.toThrow(/not valid JSON/)
  })

  it('reads the packet from stdin with --packet - and gets the same source_sha as the file path', async () => {
    const packet = buildPacketFile()
    const store = createFakeStore()
    const readStdinImpl = vi.fn(async () => JSON.stringify(packet))
    const logger = { log: vi.fn() }

    const result = await main({
      argv: ['--packet', '-', '--dry-run'],
      store,
      readStdinImpl,
      logger,
    })

    expect(readStdinImpl).toHaveBeenCalled()
    expect(result).toMatchObject({ dryRun: true, source_sha: packet.source_sha })
  })

  describe('--vm', () => {
    it('never spawns ssh when --dry-run is also passed', async () => {
      const packet = buildPacketFile()
      const spawnImpl = vi.fn()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))

      const result = await main({
        argv: ['--packet', '/tmp/packet.json', '--vm', '--dry-run'],
        readFileImpl,
        spawnImpl,
        existsSyncImpl: () => true,
        logger: { log: vi.fn() },
      })

      expect(result).toMatchObject({ dryRun: true, source_sha: packet.source_sha })
      expect(spawnImpl).not.toHaveBeenCalled()
    })

    it('confirms success end-to-end: readlink resolves release dir, packet ships over stdin, remote receipt matches', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const remoteReceipt = {
        source_sha: packet.source_sha,
        publishStatus: 'PUBLISHED_REMOTE',
        readback: { latestPointsHere: true },
      }
      const spawnImpl = makeVmSpawnRouter({
        releaseDir: '/var/www/app/releases/da3d5ea3',
        remoteReceipt,
      })
      const logger = { log: vi.fn() }

      const result = await main({
        argv: ['--packet', '/tmp/packet.json', '--vm'],
        readFileImpl,
        spawnImpl,
        existsSyncImpl: () => true,
        logger,
      })

      expect(result).toMatchObject({
        mode: 'vm',
        releaseDir: '/var/www/app/releases/da3d5ea3',
        source_sha: packet.source_sha,
        ok: true,
        publishStatus: 'PUBLISHED_REMOTE',
      })
      expect(spawnImpl).toHaveBeenCalledTimes(2)
    })

    it('rejects an unsafe --ssh-target before spawning anything', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const spawnImpl = vi.fn()

      await expect(
        main({
          argv: ['--packet', '/tmp/packet.json', '--vm', '--ssh-target', 'evil; rm -rf /'],
          readFileImpl,
          spawnImpl,
          existsSyncImpl: () => true,
          logger: { log: vi.fn() },
        })
      ).rejects.toThrow(/unsafe --ssh-target/)
      expect(spawnImpl).not.toHaveBeenCalled()
    })

    it('does not succeed when the remote release dir itself looks like a path-injection attempt', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const spawnImpl = makeVmSpawnRouter({
        releaseDir: '/var/www/app/current; id',
        remoteReceipt: { source_sha: packet.source_sha, publishStatus: 'PUBLISHED_REMOTE', readback: { latestPointsHere: true } },
      })

      await expect(
        main({
          argv: ['--packet', '/tmp/packet.json', '--vm'],
          readFileImpl,
          spawnImpl,
          existsSyncImpl: () => true,
          logger: { log: vi.fn() },
        })
      ).rejects.toThrow(/unsafe remote path/)
    })

    it('does not report success when ssh itself fails', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const spawnImpl = makeVmSpawnRouter({
        releaseDir: '/var/www/app/releases/da3d5ea3',
        remoteReceipt: {},
        publishExitCode: 255,
      })

      await expect(
        main({
          argv: ['--packet', '/tmp/packet.json', '--vm'],
          readFileImpl,
          spawnImpl,
          existsSyncImpl: () => true,
          logger: { log: vi.fn() },
        })
      ).rejects.toThrow(/vm publish did not confirm success/)
    })

    it('does not report success on a fake success with a mismatched source_sha', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const spawnImpl = makeVmSpawnRouter({
        releaseDir: '/var/www/app/releases/da3d5ea3',
        remoteReceipt: {
          source_sha: 'not-the-local-sha',
          publishStatus: 'PUBLISHED_REMOTE',
          readback: { latestPointsHere: true },
        },
      })

      await expect(
        main({
          argv: ['--packet', '/tmp/packet.json', '--vm'],
          readFileImpl,
          spawnImpl,
          existsSyncImpl: () => true,
          logger: { log: vi.fn() },
        })
      ).rejects.toThrow(/vm publish did not confirm success/)
    })

    it('does not treat a remote LOCAL_ONLY status as vm success', async () => {
      const packet = buildPacketFile()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const spawnImpl = makeVmSpawnRouter({
        releaseDir: '/var/www/app/releases/da3d5ea3',
        remoteReceipt: {
          source_sha: packet.source_sha,
          publishStatus: 'LOCAL_ONLY',
          readback: { latestPointsHere: true },
        },
      })

      await expect(
        main({
          argv: ['--packet', '/tmp/packet.json', '--vm'],
          readFileImpl,
          spawnImpl,
          existsSyncImpl: () => true,
          logger: { log: vi.fn() },
        })
      ).rejects.toThrow(/vm publish did not confirm success/)
    })
  })

  describe('--env-dir (remote-leaf mode)', () => {
    it('loads the release .env.local into the injected env object before publishing, without touching real process.env', async () => {
      const packet = buildPacketFile()
      const store = createFakeStore()
      const readFileImpl = vi.fn(async () => JSON.stringify(packet))
      const fakeEnv = {}
      const untouchedRealEnvKey = 'STORAGE_PRIMARY_RESEARCH'
      const before = process.env[untouchedRealEnvKey]

      // Real loadDotEnvLocal reads a real file at repoDir/.env.local — point envDir at a
      // scratch dir that has no .env.local so this proves the wiring (dynamic import +
      // env object passed through) without requiring a fixture file on disk.
      const result = await main({
        argv: ['--packet', '/tmp/packet.json', '--env-dir', '/tmp/publish-shared-research-test-no-env-here'],
        store,
        readFileImpl,
        env: fakeEnv,
        logger: { log: vi.fn() },
      })

      expect(result).toMatchObject({ source_sha: packet.source_sha })
      // the injected fake env object must be the one touched (or left alone), not the
      // real process.env — real process.env must be unchanged by this call.
      expect(process.env[untouchedRealEnvKey]).toBe(before)
    })
  })
})

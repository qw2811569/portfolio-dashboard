// @ts-check

import fs from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertReleaseTreeParity,
  materializeBaselineRelease,
  parseArgs,
  prepareBaselineRelease,
  resolveStagingCheckout,
  runIsolatedBuild,
  seedVerifiedSha,
} from '../../scripts/vm-seed-baseline-release.mjs'
import {
  buildReleaseManifest,
  DurableDeployStore,
  writeReleaseManifest,
} from '../../scripts/vm-deploy-state.mjs'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const tempDirs = []

async function tempDir() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'b3b-baseline-seed-'))
  tempDirs.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('parseArgs', () => {
  it('parses both staged subcommands and their flags', () => {
    expect(
      parseArgs([
        'prepare',
        '--sha',
        SHA_A,
        '--source=/srv/live',
        '--target-root',
        '/var/www/app',
        '--state-root',
        '/state',
        '--keep-checkout',
      ])
    ).toEqual({
      command: 'prepare',
      sha: SHA_A,
      source: '/srv/live',
      targetRoot: '/var/www/app',
      stateRoot: '/state',
      keepCheckout: true,
    })
    expect(parseArgs(['seed-verified', '--sha', SHA_A, '--release', '/release/a'])).toEqual({
      command: 'seed-verified',
      sha: SHA_A,
      release: '/release/a',
      stateRoot: '/var/lib/jcv-deploy',
    })
  })

  it('rejects missing required arguments', () => {
    expect(() => parseArgs(['prepare', '--sha', SHA_A, '--source', '/srv/live'])).toThrow(
      /--target-root is required/u
    )
    expect(() => parseArgs(['seed-verified', '--sha', SHA_A])).toThrow(/--release is required/u)
  })

  it('accepts equals-form values beginning with -- and rejects a missing space-form value', () => {
    expect(
      parseArgs(['prepare', `--sha=${SHA_A}`, '--source=--x', '--target-root=/var/www/app'])
    ).toMatchObject({ source: '--x' })
    expect(() => parseArgs(['seed-verified', '--sha', SHA_A, '--release'])).toThrow(
      /--release requires a value/u
    )
  })
})

describe('assertReleaseTreeParity', () => {
  it('passes identical full app trees and ignores only generated or bulk paths', async () => {
    const root = await tempDir()
    const staging = path.join(root, 'staging')
    const release = path.join(root, 'release')
    await mkdir(path.join(staging, 'dist', 'assets'), { recursive: true })
    await mkdir(path.join(release, 'dist', 'assets'), { recursive: true })
    await mkdir(path.join(staging, 'api'), { recursive: true })
    await mkdir(path.join(release, 'api'), { recursive: true })
    await mkdir(path.join(staging, 'scripts'), { recursive: true })
    await mkdir(path.join(release, 'scripts'), { recursive: true })
    await writeFile(path.join(staging, 'dist', 'index.html'), '<html>same</html>')
    await writeFile(path.join(release, 'dist', 'index.html'), '<html>same</html>')
    await writeFile(path.join(staging, 'dist', 'assets', 'app.js'), 'application-bytes')
    await writeFile(path.join(release, 'dist', 'assets', 'app.js'), 'application-bytes')
    await writeFile(path.join(staging, 'api', 'health.js'), 'api-bytes')
    await writeFile(path.join(release, 'api', 'health.js'), 'api-bytes')
    await writeFile(path.join(staging, 'scripts', 'start.mjs'), 'script-bytes')
    await writeFile(path.join(release, 'scripts', 'start.mjs'), 'script-bytes')
    await writeFile(path.join(staging, 'package.json'), '{"same":true}')
    await writeFile(path.join(release, 'package.json'), '{"same":true}')
    await mkdir(path.join(staging, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(path.join(staging, '.git'), { recursive: true })
    await mkdir(path.join(staging, '.tmp'), { recursive: true })
    await writeFile(path.join(staging, 'node_modules', 'pkg', 'index.js'), 'bulk-dependency')
    await writeFile(path.join(staging, '.git', 'config'), 'git-only')
    await writeFile(path.join(staging, '.tmp', 'scratch'), 'tmp-only')
    await writeFile(path.join(release, '.jcv-release-manifest.json'), '{"releaseOnly":true}')
    await writeFile(path.join(release, 'dist', 'release-manifest.json'), '{"releaseOnly":true}')

    expect(assertReleaseTreeParity(staging, release)).toEqual({ fileCount: 5 })
  })

  it('rejects a one-byte API difference outside dist', async () => {
    const root = await tempDir()
    const staging = path.join(root, 'staging')
    const release = path.join(root, 'release')
    await mkdir(path.join(staging, 'dist'), { recursive: true })
    await mkdir(path.join(release, 'dist'), { recursive: true })
    await mkdir(path.join(staging, 'api'), { recursive: true })
    await mkdir(path.join(release, 'api'), { recursive: true })
    await writeFile(path.join(staging, 'dist', 'index.html'), 'same')
    await writeFile(path.join(release, 'dist', 'index.html'), 'same')
    await writeFile(path.join(staging, 'api', 'health.js'), 'abc')
    await writeFile(path.join(release, 'api', 'health.js'), 'abd')

    expect(() => assertReleaseTreeParity(staging, release)).toThrow(
      /release tree parity byte mismatch: api\/health\.js/u
    )
  })

  it('rejects symlinks and an app tree containing only excluded paths', async () => {
    const root = await tempDir()
    const staging = path.join(root, 'staging')
    const release = path.join(root, 'release')
    await mkdir(path.join(staging, 'api'), { recursive: true })
    await mkdir(path.join(release, 'api'), { recursive: true })
    await writeFile(path.join(staging, 'target.js'), 'same')
    await writeFile(path.join(release, 'target.js'), 'same')
    await symlink('../target.js', path.join(staging, 'api', 'linked.js'))
    expect(() => assertReleaseTreeParity(staging, release)).toThrow(/rejects symlink/u)

    const emptyStaging = path.join(root, 'empty-staging')
    const emptyRelease = path.join(root, 'empty-release')
    await mkdir(path.join(emptyStaging, 'node_modules'), { recursive: true })
    await mkdir(path.join(emptyRelease, 'node_modules'), { recursive: true })
    await writeFile(path.join(emptyStaging, 'node_modules', 'only.js'), 'ignored')
    await writeFile(path.join(emptyRelease, 'node_modules', 'only.js'), 'ignored')
    expect(() => assertReleaseTreeParity(emptyStaging, emptyRelease)).toThrow(
      /has no application files/u
    )
  })
})

describe('materializeBaselineRelease', () => {
  it('builds and validates the manifest with targetSha, runId, and artifact verification', async () => {
    const records = []
    const manifest = { runId: 'run-1', targetSha: SHA_A, artifacts: [{ path: 'dist/app.js' }] }
    const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false }
    const result = await materializeBaselineRelease(
      {
        stagingDir: '/state/checkouts/baseline-run-1',
        targetRoot: '/var/www/app',
        runId: 'run-1',
        targetSha: SHA_A,
        atomicDeployScript: '/state/checkouts/baseline-run-1/scripts/vm-atomic-deploy.sh',
      },
      {
        fsImpl: {
          existsSync: () => false,
          lstatSync: () => directoryStat,
        },
        runCommandImpl: async (command, options) =>
          records.push({ type: 'prepare', command, options }),
        buildReleaseManifestImpl: (releasePath, options) => {
          records.push({ type: 'build-manifest', releasePath, options })
          return manifest
        },
        writeReleaseManifestImpl: (releasePath, value, options) => {
          records.push({ type: 'write-manifest', releasePath, value, options })
        },
        validateReleaseManifestImpl: (releasePath, options) => {
          records.push({ type: 'validate-manifest', releasePath, options })
          return manifest
        },
      }
    )

    expect(result).toEqual({
      releasePath: `/var/www/app/releases/baseline-run-1-${SHA_A.slice(0, 12)}`,
      releaseName: `baseline-run-1-${SHA_A.slice(0, 12)}`,
      manifest,
      artifactCount: 1,
    })
    expect(records.map(({ type }) => type)).toEqual([
      'prepare',
      'build-manifest',
      'write-manifest',
      'validate-manifest',
    ])
    expect(records[1].options).toMatchObject({ targetSha: SHA_A, runId: 'run-1' })
    expect(Object.hasOwn(records[1].options, 'expectedSha')).toBe(false)
    expect(records[3].options).toMatchObject({
      targetSha: SHA_A,
      runId: 'run-1',
      verifyArtifacts: true,
    })
  })

  it('rejects a release path that resolves to a symlink instead of a physical copy', async () => {
    const symlinkStat = { isDirectory: () => false, isSymbolicLink: () => true }
    await expect(
      materializeBaselineRelease(
        {
          stagingDir: '/state/checkouts/baseline-run-1',
          targetRoot: '/var/www/app',
          runId: 'run-1',
          targetSha: SHA_A,
        },
        {
          fsImpl: {
            existsSync: () => false,
            lstatSync: () => symlinkStat,
          },
          runCommandImpl: async () => {},
        }
      )
    ).rejects.toThrow(/must be a physical directory/u)
  })
})

function seedHarness({ state = 'idle', manifestSha = SHA_A } = {}) {
  const transitions = []
  const journal = []
  const manifest = {
    runId: 'baseline-run-1',
    targetSha: manifestSha,
    artifacts: [{ path: 'dist/app.js' }],
  }
  return {
    transitions,
    journal,
    dependencies: {
      fsImpl: {
        lstatSync: () => ({ isDirectory: () => true, isSymbolicLink: () => false }),
        statSync: () => ({ isFile: () => true }),
      },
      validateReleaseManifestImpl: () => manifest,
      store: {
        read: () => ({ state, sequence: 7 }),
        transition: (toState, patch, options) => transitions.push({ toState, patch, options }),
        append: (event) => journal.push(event),
      },
    },
  }
}

describe('seedVerifiedSha', () => {
  it('aborts a non-idle state without transitioning', () => {
    const harness = seedHarness({ state: 'building' })
    expect(() =>
      seedVerifiedSha(
        { targetSha: SHA_A, releasePath: '/var/www/app/releases/baseline-a' },
        harness.dependencies
      )
    ).toThrow(/must be idle/u)
    expect(harness.transitions).toEqual([])
    expect(harness.journal).toEqual([])
  })

  it('seeds the exact SHA with a sequence guard and appends the baseline event', () => {
    const harness = seedHarness()
    const result = seedVerifiedSha(
      { targetSha: SHA_A, releasePath: '/var/www/app/releases/baseline-a' },
      harness.dependencies
    )

    expect(harness.transitions).toEqual([
      {
        toState: 'idle',
        patch: { lastVerifiedSha: SHA_A },
        options: { expectedSequence: 7 },
      },
    ])
    expect(harness.journal).toEqual([
      {
        type: 'b2-baseline-verified',
        targetSha: SHA_A,
        release: '/var/www/app/releases/baseline-a',
        runId: 'baseline-run-1',
      },
    ])
    expect(result).toMatchObject({
      targetSha: SHA_A,
      runId: 'baseline-run-1',
      artifactCount: 1,
      verifiedSeed: true,
    })
  })

  it('rejects a manifest SHA mismatch before touching durable state', () => {
    const harness = seedHarness({ manifestSha: SHA_B })
    expect(() =>
      seedVerifiedSha(
        { targetSha: SHA_A, releasePath: '/var/www/app/releases/baseline-a' },
        harness.dependencies
      )
    ).toThrow(/manifest SHA mismatch/u)
    expect(harness.transitions).toEqual([])
    expect(harness.journal).toEqual([])
  })

  it('persists an idle self-transition through the real DurableDeployStore guards', async () => {
    const root = await tempDir()
    const releasePath = path.join(root, 'release')
    const stateRoot = path.join(root, 'state')
    await mkdir(path.join(releasePath, 'dist'), { recursive: true })
    await writeFile(path.join(releasePath, 'dist', 'app.js'), 'baseline')
    const manifest = buildReleaseManifest(releasePath, {
      runId: 'baseline-real-store',
      targetSha: SHA_A,
    })
    writeReleaseManifest(releasePath, manifest)
    const store = new DurableDeployStore({ root: stateRoot, now: () => 1_000 })

    seedVerifiedSha({ targetSha: SHA_A, releasePath }, { store })

    expect(store.read()).toMatchObject({
      state: 'idle',
      sequence: 1,
      targetSha: null,
      lastVerifiedSha: SHA_A,
    })
    const journal = fs
      .readFileSync(path.join(stateRoot, 'runs.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(journal.at(-1)?.release).toBe(releasePath)
  })

  it('keeps the authoritative lastVerifiedSha when the audit append fails', async () => {
    const root = await tempDir()
    const releasePath = path.join(root, 'release')
    const stateRoot = path.join(root, 'state')
    await mkdir(path.join(releasePath, 'dist'), { recursive: true })
    await writeFile(path.join(releasePath, 'dist', 'app.js'), 'baseline')
    const manifest = buildReleaseManifest(releasePath, {
      runId: 'baseline-append-failure',
      targetSha: SHA_A,
    })
    writeReleaseManifest(releasePath, manifest)
    const durableStore = new DurableDeployStore({ root: stateRoot, now: () => 1_000 })
    const store = {
      read: () => durableStore.read(),
      transition: (...args) => durableStore.transition(...args),
      append: () => {
        throw new Error('audit append failed')
      },
    }

    expect(() => seedVerifiedSha({ targetSha: SHA_A, releasePath }, { store })).toThrow(
      /audit append failed/u
    )
    expect(durableStore.read().lastVerifiedSha).toBe(SHA_A)
  })
})

describe('prepareBaselineRelease', () => {
  it('runs the complete isolated prepare flow and cleans staging in finally', async () => {
    const root = await tempDir()
    const sourceRepoDir = path.join(root, 'source')
    const stateRoot = path.join(root, 'state')
    const targetRoot = path.join(root, 'target')
    const runId = 'integration-run'
    const stagingDir = path.join(stateRoot, 'checkouts', `baseline-${runId}`)
    const releaseName = `baseline-${runId}-${SHA_A.slice(0, 12)}`
    const releasePath = path.join(targetRoot, 'releases', releaseName)
    const commands = []
    const manifestCalls = []
    await mkdir(sourceRepoDir, { recursive: true })

    const createStagingFixture = async () => {
      await mkdir(path.join(stagingDir, 'dist'), { recursive: true })
      await mkdir(path.join(stagingDir, 'api'), { recursive: true })
      await mkdir(path.join(stagingDir, 'scripts'), { recursive: true })
      await writeFile(path.join(stagingDir, 'dist', 'index.html'), '<html>built</html>')
      await writeFile(path.join(stagingDir, 'api', 'server.js'), 'export default true')
      await writeFile(path.join(stagingDir, 'scripts', 'runtime.mjs'), 'export const ok = true')
      await writeFile(path.join(stagingDir, 'package.json'), '{"name":"fixture"}')
    }
    const runCommandImpl = async (command) => {
      commands.push(command)
      if (command.startsWith('git clone ')) await createStagingFixture()
      if (command.includes(' prepare ')) {
        fs.cpSync(stagingDir, releasePath, { recursive: true })
      }
    }
    const runCommandCapturedImpl = async (command) => {
      commands.push(command)
      return { stdout: command === 'git rev-parse HEAD' ? `${SHA_A}\n` : '', stderr: '', code: 0 }
    }
    const manifest = {
      runId,
      targetSha: SHA_A,
      artifacts: [
        { path: 'dist/index.html' },
        { path: 'api/server.js' },
        { path: 'scripts/runtime.mjs' },
        { path: 'package.json' },
      ],
    }

    const summary = await prepareBaselineRelease(
      { sourceRepoDir, stateRoot, targetRoot, runId, targetSha: SHA_A, keepCheckout: false },
      {
        runCommandImpl,
        runCommandCapturedImpl,
        buildReleaseManifestImpl: (directory, options) => {
          manifestCalls.push({ type: 'build', directory, options })
          return manifest
        },
        writeReleaseManifestImpl: (directory, value, options) => {
          manifestCalls.push({ type: 'write', directory, value, options })
        },
        validateReleaseManifestImpl: (directory, options) => {
          manifestCalls.push({ type: 'validate', directory, options })
          return manifest
        },
      }
    )

    expect(commands).toEqual([
      `git clone --no-local --no-checkout '${sourceRepoDir}' '${stagingDir}'`,
      `git checkout --detach '${SHA_A}'`,
      'git rev-parse HEAD',
      'git status --porcelain',
      'npm ci --include=dev',
      'npm run build',
      'git status --porcelain',
      `'${stagingDir}/scripts/vm-atomic-deploy.sh' prepare '${stagingDir}' '${targetRoot}' '${releaseName}'`,
    ])
    expect(manifestCalls.map(({ type }) => type)).toEqual(['build', 'write', 'validate'])
    expect(manifestCalls[0].options).toMatchObject({ targetSha: SHA_A, runId })
    expect(summary).toEqual({
      releasePath,
      runId,
      targetSha: SHA_A,
      artifactCount: 4,
      distParity: true,
      verifiedSeed: false,
    })
    expect(fs.existsSync(releasePath)).toBe(true)
    expect(fs.existsSync(stagingDir)).toBe(false)
  })
})

describe('isolated checkout and build ordering', () => {
  it('aborts when the exact-SHA staging checkout is dirty', async () => {
    const commands = []
    const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false }
    await expect(
      resolveStagingCheckout(
        { sourceRepoDir: '/srv/live', stateRoot: '/state', runId: 'run-1', targetSha: SHA_A },
        {
          fsImpl: {
            lstatSync: () => directoryStat,
            statSync: () => directoryStat,
            existsSync: () => false,
          },
          fsPromisesImpl: {
            mkdir: async () => {},
            rm: async () => {},
          },
          runCommandImpl: async (command) => commands.push(command),
          runCommandCapturedImpl: async (command) => ({
            stdout: command === 'git rev-parse HEAD' ? SHA_A : ' M package-lock.json\n',
            stderr: '',
            code: 0,
          }),
        }
      )
    ).rejects.toThrow(/isolated checkout is unexpectedly dirty/u)
    expect(commands).toEqual([
      "git clone --no-local --no-checkout '/srv/live' '/state/checkouts/baseline-run-1'",
      `git checkout --detach '${SHA_A}'`,
    ])
  })

  it('runs clone and checkout before npm ci, build, and physical prepare', async () => {
    const commands = []
    const directoryStat = { isDirectory: () => true, isSymbolicLink: () => false }
    const fsImpl = {
      lstatSync: () => directoryStat,
      statSync: () => directoryStat,
      existsSync: () => false,
    }
    const runCommandImpl = async (command) => commands.push(command)
    const runCommandCapturedImpl = async (command) => ({
      stdout: command === 'git rev-parse HEAD' ? SHA_A : '',
      stderr: '',
      code: 0,
    })
    const checkout = await resolveStagingCheckout(
      { sourceRepoDir: '/srv/live', stateRoot: '/state', runId: 'run-1', targetSha: SHA_A },
      {
        fsImpl,
        fsPromisesImpl: { mkdir: async () => {}, rm: async () => {} },
        runCommandImpl,
        runCommandCapturedImpl,
      }
    )
    await runIsolatedBuild(checkout, { fsImpl, runCommandImpl, runCommandCapturedImpl })
    await materializeBaselineRelease(
      {
        ...checkout,
        targetRoot: '/var/www/app',
        runId: 'run-1',
        targetSha: SHA_A,
        atomicDeployScript: '/state/checkouts/baseline-run-1/scripts/vm-atomic-deploy.sh',
      },
      {
        fsImpl,
        runCommandImpl,
        buildReleaseManifestImpl: () => ({
          runId: 'run-1',
          targetSha: SHA_A,
          artifacts: [{ path: 'dist/app.js' }],
        }),
        writeReleaseManifestImpl: () => {},
        validateReleaseManifestImpl: () => {},
      }
    )

    expect(commands).toEqual([
      "git clone --no-local --no-checkout '/srv/live' '/state/checkouts/baseline-run-1'",
      `git checkout --detach '${SHA_A}'`,
      'npm ci --include=dev',
      'npm run build',
      `'/state/checkouts/baseline-run-1/scripts/vm-atomic-deploy.sh' prepare '/state/checkouts/baseline-run-1' '/var/www/app' 'baseline-run-1-${SHA_A.slice(0, 12)}'`,
    ])
  })
})

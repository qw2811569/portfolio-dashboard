// @ts-check

import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { quoteShellArg } from './vm-deploy-release.mjs'
import {
  buildReleaseManifest,
  DurableDeployStore,
  validateReleaseManifest,
  writeReleaseManifest,
} from './vm-deploy-state.mjs'

const DEFAULT_STATE_ROOT = '/var/lib/jcv-deploy'
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/u
const SAFE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/u

function usage() {
  return [
    'usage:',
    '  node scripts/vm-seed-baseline-release.mjs prepare --sha <SHA> --source <SRC> --target-root <TR> [--state-root <SR>] [--keep-checkout]',
    '  node scripts/vm-seed-baseline-release.mjs seed-verified --sha <SHA> --release <REL> [--state-root <SR>]',
  ].join('\n')
}

function requireFullSha(value) {
  if (!FULL_SHA_PATTERN.test(String(value || ''))) {
    throw new Error('--sha must be a full lowercase 40-character Git SHA')
  }
  return String(value)
}

function requireSafeName(label, value) {
  if (!SAFE_NAME_PATTERN.test(String(value || ''))) {
    throw new Error(`${label} must contain only letters, digits, dot, underscore, or dash`)
  }
  return String(value)
}

function requirePathOption(label, value) {
  if (!value || typeof value !== 'string') throw new Error(`${label} is required\n${usage()}`)
  return value
}

function assertOwnedPath(root, candidate) {
  const resolvedRoot = path.resolve(root)
  const resolvedCandidate = path.resolve(candidate)
  if (!resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`baseline path escapes owned root: ${resolvedCandidate}`)
  }
  return resolvedCandidate
}

function assertPhysicalDirectory(directory, fsImpl = fs) {
  const stat = fsImpl.lstatSync(directory)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`baseline path must be a physical directory: ${directory}`)
  }
  return directory
}

function assertDirectory(directory, fsImpl = fs) {
  if (!fsImpl.statSync(directory).isDirectory()) {
    throw new Error(`directory not found: ${directory}`)
  }
  return directory
}

function runSpawnedCommand(command, { cwd, env = process.env, capture = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('exit', (code) => {
      if (code === 0) return resolve({ stdout, stderr, code })
      const error = new Error(`Command failed (${code}): ${command}`)
      error.stdout = stdout
      error.stderr = stderr
      error.code = code
      reject(error)
    })
    child.on('error', reject)
  })
}

function runCommand(command, options) {
  return runSpawnedCommand(command, options).then(() => undefined)
}

function runCommandCaptured(command, options) {
  return runSpawnedCommand(command, { ...options, capture: true })
}

export function parseArgs(argv = []) {
  const [command, ...tokens] = argv
  if (!['prepare', 'seed-verified'].includes(command)) {
    throw new Error(`baseline subcommand must be prepare or seed-verified\n${usage()}`)
  }

  const values = new Map()
  let keepCheckout = false
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--keep-checkout') {
      if (keepCheckout) throw new Error('duplicate flag: --keep-checkout')
      keepCheckout = true
      continue
    }
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}\n${usage()}`)
    const equalsAt = token.indexOf('=')
    const flag = equalsAt === -1 ? token : token.slice(0, equalsAt)
    const value = equalsAt === -1 ? tokens[++index] : token.slice(equalsAt + 1)
    if (equalsAt === -1 && value === undefined) {
      throw new Error(`${flag} requires a value\n${usage()}`)
    }
    if (values.has(flag)) throw new Error(`duplicate flag: ${flag}`)
    values.set(flag, value)
  }

  const allowedFlags =
    command === 'prepare'
      ? new Set(['--sha', '--source', '--target-root', '--state-root'])
      : new Set(['--sha', '--release', '--state-root'])
  for (const flag of values.keys()) {
    if (!allowedFlags.has(flag)) throw new Error(`unknown ${command} flag: ${flag}\n${usage()}`)
  }
  if (command === 'seed-verified' && keepCheckout) {
    throw new Error('--keep-checkout is only valid for prepare')
  }

  const sha = requireFullSha(values.get('--sha'))
  const stateRoot = values.get('--state-root') || DEFAULT_STATE_ROOT
  if (command === 'prepare') {
    return {
      command,
      sha,
      source: requirePathOption('--source', values.get('--source')),
      targetRoot: requirePathOption('--target-root', values.get('--target-root')),
      stateRoot,
      keepCheckout,
    }
  }
  return {
    command,
    sha,
    release: requirePathOption('--release', values.get('--release')),
    stateRoot,
  }
}

export async function resolveStagingCheckout(options, dependencies = {}) {
  const sourceValue = options.sourceRepoDir || options.source
  const sourceRepoDir = path.resolve(requirePathOption('sourceRepoDir', sourceValue))
  const stateRoot = path.resolve(options.stateRoot || DEFAULT_STATE_ROOT)
  const runId = requireSafeName('runId', options.runId)
  const targetSha = requireFullSha(options.targetSha || options.sha)
  const keepCheckout = options.keepCheckout === true
  const fsImpl = dependencies.fsImpl || fs
  const fsPromisesImpl = dependencies.fsPromisesImpl || fsPromises
  const runCommandImpl = dependencies.runCommandImpl || runCommand
  const runCommandCapturedImpl = dependencies.runCommandCapturedImpl || runCommandCaptured
  // The live source may itself be reached through an operator-owned symlink. The clone remains
  // isolated because it resolves Git objects into a new, physical checkout below stateRoot.
  assertDirectory(sourceRepoDir, fsImpl)

  const checkoutsRoot = path.join(stateRoot, 'checkouts')
  const stagingDir = assertOwnedPath(checkoutsRoot, path.join(checkoutsRoot, `baseline-${runId}`))
  await fsPromisesImpl.mkdir(checkoutsRoot, { recursive: true, mode: 0o750 })
  if (fsImpl.existsSync(stagingDir)) {
    throw new Error(`baseline staging checkout already exists: ${stagingDir}`)
  }

  try {
    await runCommandImpl(
      `git clone --no-local --no-checkout ${quoteShellArg(sourceRepoDir)} ${quoteShellArg(stagingDir)}`,
      { cwd: checkoutsRoot }
    )
    await runCommandImpl(`git checkout --detach ${quoteShellArg(targetSha)}`, {
      cwd: stagingDir,
    })
    const revision = await runCommandCapturedImpl('git rev-parse HEAD', { cwd: stagingDir })
    if (revision.stdout.trim() !== targetSha) {
      throw new Error(
        `isolated checkout SHA mismatch: expected ${targetSha}, got ${revision.stdout.trim()}`
      )
    }
    const dirty = await runCommandCapturedImpl('git status --porcelain', { cwd: stagingDir })
    if (dirty.stdout.trim()) {
      throw new Error(`isolated checkout is unexpectedly dirty: ${dirty.stdout.trim()}`)
    }
    return { stagingDir }
  } catch (error) {
    if (!keepCheckout) {
      await fsPromisesImpl.rm(stagingDir, { recursive: true, force: true })
    }
    throw error
  }
}

export async function runIsolatedBuild(input, dependencies = {}) {
  const stagingDir = path.resolve(typeof input === 'string' ? input : input.stagingDir)
  const fsImpl = dependencies.fsImpl || fs
  const runCommandImpl = dependencies.runCommandImpl || runCommand
  const runCommandCapturedImpl = dependencies.runCommandCapturedImpl || runCommandCaptured
  assertPhysicalDirectory(stagingDir, fsImpl)

  await runCommandImpl('npm ci --include=dev', { cwd: stagingDir })
  await runCommandImpl('npm run build', { cwd: stagingDir })
  const dirty = await runCommandCapturedImpl('git status --porcelain', { cwd: stagingDir })
  if (dirty.stdout.trim()) {
    throw new Error(`build mutated exact-SHA tracked input: ${dirty.stdout.trim()}`)
  }
  const distDir = path.join(stagingDir, 'dist')
  assertPhysicalDirectory(distDir, fsImpl)
  return { stagingDir, distDir }
}

export async function materializeBaselineRelease(options, dependencies = {}) {
  const stagingDir = path.resolve(requirePathOption('stagingDir', options.stagingDir))
  const targetRoot = path.resolve(requirePathOption('targetRoot', options.targetRoot))
  const targetSha = requireFullSha(options.targetSha || options.sha)
  const runId = requireSafeName('runId', options.runId)
  const releaseName = requireSafeName(
    'releaseName',
    options.releaseName || `baseline-${runId}-${targetSha.slice(0, 12)}`
  )
  const releasesRoot = path.join(targetRoot, 'releases')
  const releasePath = assertOwnedPath(releasesRoot, path.join(releasesRoot, releaseName))
  const atomicDeployScript = path.resolve(
    options.atomicDeployScript || path.join(stagingDir, 'scripts', 'vm-atomic-deploy.sh')
  )
  const fsImpl = dependencies.fsImpl || fs
  const fsPromisesImpl = dependencies.fsPromisesImpl || fsPromises
  const runCommandImpl = dependencies.runCommandImpl || runCommand
  const buildReleaseManifestImpl = dependencies.buildReleaseManifestImpl || buildReleaseManifest
  const writeReleaseManifestImpl = dependencies.writeReleaseManifestImpl || writeReleaseManifest
  const validateReleaseManifestImpl =
    dependencies.validateReleaseManifestImpl || validateReleaseManifest

  if (fsImpl.existsSync(releasePath)) {
    throw new Error(`baseline release already exists: ${releasePath}`)
  }
  try {
    await runCommandImpl(
      `${quoteShellArg(atomicDeployScript)} prepare ${quoteShellArg(stagingDir)} ${quoteShellArg(targetRoot)} ${quoteShellArg(releaseName)}`,
      { cwd: stagingDir }
    )
    assertPhysicalDirectory(releasePath, fsImpl)

    const manifest = buildReleaseManifestImpl(releasePath, {
      runId,
      targetSha,
      fsImpl,
    })
    writeReleaseManifestImpl(releasePath, manifest, { fsImpl })
    validateReleaseManifestImpl(releasePath, {
      targetSha,
      runId,
      verifyArtifacts: true,
      fsImpl,
    })
    return {
      releasePath,
      releaseName,
      manifest,
      artifactCount: manifest.artifacts.length,
    }
  } catch (error) {
    if (fsImpl.existsSync(releasePath)) {
      await fsPromisesImpl.rm(releasePath, { recursive: true, force: true })
    }
    throw error
  }
}

const RELEASE_TREE_SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.tmp'])
const RELEASE_TREE_GENERATED_FILES = new Set([
  '.jcv-release-manifest.json',
  'dist/release-manifest.json',
])

function collectReleaseTreeFiles(treeRoot, fsImpl) {
  assertPhysicalDirectory(treeRoot, fsImpl)
  const files = new Map()
  const visit = (directory) => {
    for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      const relative = path.relative(treeRoot, absolute).split(path.sep).join('/')
      if (entry.isSymbolicLink()) {
        throw new Error(`release tree parity rejects symlink: ${absolute}`)
      }
      if (entry.isDirectory() && RELEASE_TREE_SKIPPED_DIRECTORIES.has(entry.name)) continue
      if (entry.isDirectory()) visit(absolute)
      else if (entry.isFile()) {
        if (RELEASE_TREE_GENERATED_FILES.has(relative)) continue
        const bytes = fsImpl.readFileSync(absolute)
        files.set(relative, {
          bytes: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        })
      } else {
        throw new Error(`release tree parity rejects non-file artifact: ${absolute}`)
      }
    }
  }
  visit(treeRoot)
  return files
}

export function assertReleaseTreeParity(stagingDir, releaseDir, { fsImpl = fs } = {}) {
  const stagingFiles = collectReleaseTreeFiles(path.resolve(stagingDir), fsImpl)
  const releaseFiles = collectReleaseTreeFiles(path.resolve(releaseDir), fsImpl)
  const stagingPaths = [...stagingFiles.keys()].sort()
  const releasePaths = [...releaseFiles.keys()].sort()
  if (stagingPaths.length === 0) {
    throw new Error('release tree parity has no application files')
  }
  if (JSON.stringify(stagingPaths) !== JSON.stringify(releasePaths)) {
    throw new Error(
      `release tree parity file list mismatch: staging=${stagingPaths.join(',')} release=${releasePaths.join(',')}`
    )
  }
  for (const relative of stagingPaths) {
    const expected = stagingFiles.get(relative)
    const actual = releaseFiles.get(relative)
    if (expected.bytes !== actual.bytes || expected.sha256 !== actual.sha256) {
      throw new Error(`release tree parity byte mismatch: ${relative}`)
    }
  }
  return { fileCount: stagingPaths.length }
}

export function seedVerifiedSha(options, dependencies = {}) {
  const targetSha = requireFullSha(options.targetSha || options.sha)
  const releasePath = path.resolve(
    requirePathOption('release', options.releasePath || options.release)
  )
  const stateRoot = path.resolve(options.stateRoot || DEFAULT_STATE_ROOT)
  const fsImpl = dependencies.fsImpl || fs
  const validateReleaseManifestImpl =
    dependencies.validateReleaseManifestImpl || validateReleaseManifest
  assertPhysicalDirectory(releasePath, fsImpl)
  const canonicalManifestPath = path.join(releasePath, '.jcv-release-manifest.json')
  const manifestStat = fsImpl.statSync(canonicalManifestPath)
  if (!manifestStat.isFile()) {
    throw new Error(`baseline release manifest missing: ${canonicalManifestPath}`)
  }
  const manifest = validateReleaseManifestImpl(releasePath, {
    targetSha,
    verifyArtifacts: true,
    fsImpl,
  })
  if (manifest.targetSha !== targetSha) throw new Error('release manifest SHA mismatch')
  const runId = requireSafeName('manifest runId', manifest.runId)
  if (!Array.isArray(manifest.artifacts)) throw new Error('release manifest artifacts missing')

  const store = dependencies.store || new DurableDeployStore({ root: stateRoot, fsImpl })
  const current = store.read()
  if (current.state !== 'idle') {
    throw new Error(`durable deploy state must be idle before baseline seed; got ${current.state}`)
  }
  // The CAS-guarded transition is the authoritative seed. The journal entry is a
  // best-effort audit record and intentionally follows it: reversing the order could
  // claim verification when the state transition failed. If append fails, the committed
  // lastVerifiedSha remains valid and rerunning this idle self-transition is harmless.
  store.transition('idle', { lastVerifiedSha: targetSha }, { expectedSequence: current.sequence })
  store.append({
    type: 'b2-baseline-verified',
    targetSha,
    release: releasePath,
    runId,
  })
  return {
    releasePath,
    runId,
    targetSha,
    artifactCount: manifest.artifacts.length,
    distParity: true,
    verifiedSeed: true,
  }
}

export async function prepareBaselineRelease(options, dependencies = {}) {
  const runId = requireSafeName(
    'runId',
    options.runId || `b2-${Date.now()}-${(dependencies.randomUUID || crypto.randomUUID)()}`
  )
  const targetSha = requireFullSha(options.targetSha || options.sha)
  const fsPromisesImpl = dependencies.fsPromisesImpl || fsPromises
  let stagingDir = null
  let releasePath = null
  try {
    const checkout = await resolveStagingCheckout({ ...options, runId, targetSha }, dependencies)
    stagingDir = checkout.stagingDir
    await runIsolatedBuild({ stagingDir }, dependencies)
    const materialized = await materializeBaselineRelease(
      { ...options, stagingDir, runId, targetSha },
      dependencies
    )
    releasePath = materialized.releasePath
    try {
      assertReleaseTreeParity(stagingDir, releasePath, dependencies)
    } catch (error) {
      await fsPromisesImpl.rm(releasePath, { recursive: true, force: true })
      releasePath = null
      throw error
    }
    return {
      releasePath: materialized.releasePath,
      runId,
      targetSha,
      artifactCount: materialized.artifactCount,
      distParity: true,
      verifiedSeed: false,
    }
  } finally {
    if (stagingDir && options.keepCheckout !== true) {
      const checkoutsRoot = path.join(
        path.resolve(options.stateRoot || DEFAULT_STATE_ROOT),
        'checkouts'
      )
      const ownedStagingDir = assertOwnedPath(checkoutsRoot, stagingDir)
      await fsPromisesImpl.rm(ownedStagingDir, { recursive: true, force: true })
    }
  }
}

export async function runCli(argv = process.argv.slice(2), dependencies = {}) {
  const options = parseArgs(argv)
  const outputImpl = dependencies.outputImpl || ((value) => process.stdout.write(value))
  let summary
  if (options.command === 'prepare') {
    summary = await (dependencies.prepareBaselineReleaseImpl || prepareBaselineRelease)(
      {
        targetSha: options.sha,
        sourceRepoDir: path.resolve(options.source),
        targetRoot: path.resolve(options.targetRoot),
        stateRoot: path.resolve(options.stateRoot),
        keepCheckout: options.keepCheckout,
      },
      dependencies
    )
  } else {
    summary = await (dependencies.seedVerifiedShaImpl || seedVerifiedSha)(
      {
        targetSha: options.sha,
        releasePath: path.resolve(options.release),
        stateRoot: path.resolve(options.stateRoot),
      },
      dependencies
    )
  }
  outputImpl(`${JSON.stringify(summary)}\n`)
  return summary
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  runCli().catch((error) => {
    process.stderr.write(`${error?.message || error}\n`)
    process.exitCode = 1
  })
}

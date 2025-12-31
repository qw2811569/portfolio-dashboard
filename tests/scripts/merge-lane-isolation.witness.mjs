// @ts-check
// Run explicitly: node tests/scripts/merge-lane-isolation.witness.mjs <evidence-directory>
// The observer lives outside Vitest and never copies local runtime state.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const evidence = resolve(process.argv[2] || '.tmp/merge-lane-isolation-witness')
const root = mkdtempSync(join(tmpdir(), 'merge-lane-witness-'))
const clone = join(root, 'clone')
const files = [
  'merge-reverification-queue',
  'optimistic-merge-entrypoints',
  'merge-queue',
  'check-main-health',
  'optimistic-merge-cli-contract',
  'merge-reverify',
  'merge-reverify-cli',
].map((name) => `tests/scripts/${name}.test.mjs`)
mkdirSync(evidence, { recursive: true })
function command(bin, args, cwd = source) {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', timeout: 120000 })
  assert.equal(r.status, 0, r.stderr || r.error?.message)
  return r.stdout.trim()
}
function manifest(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = join(dir, entry.name),
        name = prefix + entry.name
      return entry.isDirectory()
        ? [{ path: name + '/', type: 'directory' }, ...manifest(path, name + '/')]
        : [{ path: name, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') }]
    })
}
try {
  const branch = command('git', ['branch', '--show-current'])
  command('git', [
    'clone',
    '--quiet',
    '--no-local',
    '--depth',
    '1',
    '--single-branch',
    '--branch',
    branch,
    pathToFileURL(source).href,
    clone,
  ])
  assert.equal(command('git', ['rev-parse', '--git-common-dir'], clone), '.git')
  // Also exercise uncommitted test fixes while developing; product bytes stay at HEAD.
  for (const file of files) cpSync(join(source, file), join(clone, file))
  mkdirSync(join(clone, 'node_modules'))
  for (const entry of readdirSync(join(source, 'node_modules'))) {
    if (entry.startsWith('.') && !['.bin', '.package-lock.json'].includes(entry)) continue
    cpSync(join(source, 'node_modules', entry), join(clone, 'node_modules', entry), {
      recursive: true,
      verbatimSymlinks: true,
    })
  }
  const home = join(root, 'home'),
    bin = join(root, 'bin')
  mkdirSync(home)
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho unexpected-live-gh >&2\nexit 91\n', {
    mode: 0o755,
  })
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    TMPDIR: root,
    PATH: `${bin}:${process.env.PATH}`,
    GH_BIN: join(bin, 'gh'),
    npm_config_offline: 'true',
    npm_config_update_notifier: 'false',
    npm_config_audit: 'false',
  }
  // No inherited state override may redirect the mutant back to an operator's journal.
  for (const key of [
    'MERGE_SAFETY_STATE',
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_BIN',
    'MERGE_PR_SCRIPT',
    'MAIN_HEALTH_NOTICE_DIR',
  ])
    delete env[key]
  const freeze = spawnSync('npm', ['ls', '--all', '--json'], {
    cwd: clone,
    env,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
  })
  writeFileSync(join(evidence, 'dependencies.json'), freeze.stdout || '')
  writeFileSync(join(evidence, 'dependencies.stderr.txt'), freeze.stderr || '')
  writeFileSync(
    join(evidence, 'environment.json'),
    JSON.stringify(
      {
        sourceCommit: command('git', ['rev-parse', 'HEAD']),
        cloneCommit: command('git', ['rev-parse', 'HEAD'], clone),
        nodeVersion: process.version,
        freezeCommand: ['npm', 'ls', '--all', '--json'],
        freezeStatus: freeze.status,
        freezeSignal: freeze.signal,
        freezeError: freeze.error?.message,
        testFiles: files.map((file) => ({
          path: file,
          sha256: createHash('sha256')
            .update(readFileSync(join(clone, file)))
            .digest('hex'),
        })),
      },
      null,
      2
    ) + '\n'
  )
  assert.equal(freeze.status, 0, 'dependency freeze must succeed; see environment.json')
  JSON.parse(freeze.stdout)
  const init = `import {LaneStore} from './scripts/lib/global-path-lane.mjs';
    new LaneStore({path:'.git/global-path-lane/state.json',safety:()=>({release(){}})}).init();`
  const initialized = spawnSync(process.execPath, ['--input-type=module', '-e', init], {
    cwd: clone,
    env,
    encoding: 'utf8',
  })
  assert.equal(initialized.status, 0, initialized.stderr)
  const lane = join(clone, '.git/global-path-lane')
  async function probe(label, selected) {
    const before = manifest(lane),
      events = []
    const watcher = watch(lane, { recursive: true }, (event, name) => events.push({ event, name }))
    let output = ''
    const child = spawn(
      process.execPath,
      [
        join(clone, 'node_modules/vitest/vitest.mjs'),
        'run',
        ...selected,
        '--maxWorkers=1',
        '--no-cache',
      ],
      {
        cwd: clone,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    child.stdout.on('data', (data) => {
      output += data
    })
    child.stderr.on('data', (data) => {
      output += data
    })
    const timer = setTimeout(() => child.kill('SIGKILL'), 240000)
    const status = await new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (code) => resolve(code))
    })
    clearTimeout(timer)
    watcher.close()
    const after = manifest(lane)
    const report = {
      label,
      status,
      files: selected,
      unchanged: JSON.stringify(before) === JSON.stringify(after),
      events,
      before,
      after,
    }
    writeFileSync(join(evidence, `${label}.json`), JSON.stringify(report, null, 2) + '\n')
    writeFileSync(join(evidence, `${label}.log`), output)
    console.log(JSON.stringify(report))
    return report
  }
  const green = await probe('green', files)
  assert.equal(green.status, 0, 'isolated tests must pass; see green.log')
  assert.equal(green.unchanged, true, 'lane file list and SHA256 must be identical')
  assert.deepEqual(green.events, [], 'even transient lane locks are forbidden')
  const target = join(clone, files[0]),
    original = readFileSync(target, 'utf8')
  const mutant = original.replace('\n    laneStore,\n', '\n')
  assert.notEqual(mutant, original, 'mutation must remove the queue dependency injection')
  writeFileSync(target, mutant)
  const red = await probe('mutation', [files[0]])
  assert.notEqual(red.status, null, 'mutation must finish, not time out')
  assert.ok(
    red.status !== 0 || !red.unchanged || red.events.length > 0,
    'missing injection must be observable'
  )
  console.log('PASS: isolated clone stayed unchanged; removing laneStore was detected')
} finally {
  rmSync(root, { recursive: true, force: true })
}

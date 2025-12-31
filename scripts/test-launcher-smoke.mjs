#!/usr/bin/env node
// @ts-check
import { spawn, spawnSync } from 'node:child_process'
import {
  closeSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

// stdout may be a non-blocking CI pipe after console.log; complete partial writes.
function writeAllSync(/** @type {string | Buffer} */ value) {
  const data = Buffer.isBuffer(value) ? value : Buffer.from(value)
  const deadline = Date.now() + 5000
  const pause = new Int32Array(new SharedArrayBuffer(4))
  let offset = 0
  while (offset < data.length) {
    try {
      offset += writeSync(1, data, offset, data.length - offset)
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EAGAIN' || Date.now() >= deadline)
        throw error
      Atomics.wait(pause, 0, 0, 10)
    }
  }
}

// Reviewed inventory: keep the independent oracle in tests/fixtures/ci-static-inventory.json.
export const LAUNCHER_TESTS = [
  'redact-secrets-stream',
  'dispatch-supervise',
  'dispatch-supervise-delivery-quoting',
  'launch-claude-vm-redaction',
  'launch-claude-vm-cwd',
  'bridge-dispatch-exit-code',
  'launch-preflight-env-local',
  'launch-gemini-args',
  'launch-codex-args',
  'launch-codex-cloud',
  'compose-agent-brief',
  'launch-claude-interactive',
  'launch-preflight-disk',
].map((name) => `scripts/${name}.test.sh`)

/** Copy only the deny witness's declared inputs; never import/execute the launcher.
 * @param {string} root
 * @param {string} work
 */
function copyDenyReadInputs(root, work) {
  const parsed = spawnSync(
    '/usr/bin/python3',
    [
      '-I',
      '-c',
      `
import ast, json, pathlib, sys
tree = ast.parse(pathlib.Path(sys.argv[1]).read_text())
sources = next(ast.literal_eval(n.value) for n in tree.body
    if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'SOURCES' for t in n.targets))
print(json.dumps(sources))
`,
      join(work, 'scripts/launcher-deny-read.py'),
    ],
    { encoding: 'utf8' }
  )
  if (parsed.error || parsed.status !== 0)
    throw new Error(`deny-read SOURCES: ${parsed.error || parsed.stderr}`)
  const sources = JSON.parse(parsed.stdout)
  if (!Array.isArray(sources) || sources.some((name) => typeof name !== 'string'))
    throw new Error('deny-read SOURCES must be a list of paths')
  for (const name of sources) {
    if (name.startsWith('scripts/')) continue
    const parts = name.split('/')
    if (
      name.includes('\\') ||
      parts.some(
        (segment) => !segment || segment === '.' || segment === '..' || segment.startsWith('.env')
      )
    )
      throw new Error(`unsafe deny-read source: ${name}`)
    // Reject symlinks, including parent directories, before reading any input.
    for (let i = 1; i <= parts.length; i++)
      if (lstatSync(join(root, ...parts.slice(0, i))).isSymbolicLink())
        throw new Error(`symlink deny-read source: ${name}`)
    if (!lstatSync(join(root, name)).isFile())
      throw new Error(`deny-read source is not a file: ${name}`)
    const destination = join(work, name)
    mkdirSync(dirname(destination), { recursive: true })
    cpSync(join(root, name), destination)
  }
}

/**
 * Every child owns a source copy, HOME and TMPDIR. In particular, the preamble
 * rename and the two Gemini fake-key writers must never share a checkout.
 * Logs and results stay outside those disposable sandboxes, including on failure.
 * @param {{root?: string, concurrency?: number}} [options]
 */
export async function runLauncherSmoke({ root = process.cwd(), concurrency = 4 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4)
    throw new Error('launcher concurrency must be an integer from 1 to 4')
  const started = performance.now()
  const logsRoot = resolve(root, '.tmp/launcher-smoke')
  mkdirSync(logsRoot, { recursive: true })
  const logs = mkdtempSync(join(logsRoot, 'run-'))
  const sandbox = mkdtempSync(join(tmpdir(), 'launcher-smoke-'))
  /** @type {Array<{test: string, exitCode: number, signal: string | null, wallSeconds: number, log: string}>} */
  const results = []
  /** @type {Map<number, {test: string, log: string, begin: number, child: import('node:child_process').ChildProcess, closed: Promise<void>}>} */
  const active = new Map()
  let interrupted = false
  const dump = (/** @type {{test: string, log: string}} */ row) => {
    writeAllSync(`::group::launcher-smoke ${row.test}\n`)
    try {
      writeAllSync(readFileSync(row.log))
    } catch (error) {
      writeAllSync(`log unavailable: ${error}\n`)
    }
    writeAllSync('\n::endgroup::\n')
  }
  const onSignal = async (/** @type {NodeJS.Signals} */ signal) => {
    interrupted = true
    const running = [...active.values()]
    const stopGroups = (/** @type {NodeJS.Signals} */ stopSignal) => {
      for (const { child } of running) {
        if (!child.pid) continue
        try {
          process.kill(-child.pid, stopSignal)
        } catch (error) {
          if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH')
            console.error(`[launcher-smoke] stop group: ${error}`)
        }
      }
    }
    try {
      for (const row of running) {
        writeAllSync(
          `[launcher-smoke] interrupted ${row.test} wall=${((performance.now() - row.begin) / 1000).toFixed(3)}s\n`
        )
        dump(row)
      }
    } finally {
      stopGroups(signal)
      // A shell or descendant may ignore TERM/INT. Bound the grace period and
      // kill its whole group, even if the leader exited during that period.
      await new Promise((done) => setTimeout(done, 500))
      stopGroups('SIGKILL')
      await Promise.all(running.map((row) => row.closed))
      try {
        rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch (error) {
        console.error(`[launcher-smoke] interrupted cleanup: ${error}`)
      }
      process.off('SIGINT', onInt)
      process.off('SIGTERM', onTerm)
      process.kill(process.pid, signal)
    }
  }
  const onInt = () => onSignal('SIGINT')
  const onTerm = () => onSignal('SIGTERM')
  process.once('SIGINT', onInt)
  process.once('SIGTERM', onTerm)
  const heartbeat = setInterval(() => {
    for (const row of active.values())
      console.log(
        `[launcher-smoke] running ${row.test} wall=${((performance.now() - row.begin) / 1000).toFixed(1)}s`
      )
  }, 60000)
  heartbeat.unref()
  let next = 0
  /** @type {string[]} */
  const infrastructureErrors = []
  console.log(
    `[launcher-smoke] ${LAUNCHER_TESTS.length} tests, workers=${concurrency}; logs: ${logs}`
  )
  try {
    const snapshot = join(sandbox, 'source/scripts')
    cpSync(join(root, 'scripts'), snapshot, {
      recursive: true,
      filter: (source) =>
        !relative(join(root, 'scripts'), source)
          .split('/')
          .some((part) => part.startsWith('.env')) && !lstatSync(source).isSymbolicLink(),
    })
    const worker = async () => {
      while (!interrupted && next < LAUNCHER_TESTS.length) {
        const index = next++
        const test = LAUNCHER_TESTS[index]
        const name = test.slice('scripts/'.length, -'.test.sh'.length)
        const work = join(sandbox, name)
        const log = join(logs, `${name}.log`)
        const begin = performance.now()
        let exitCode = 1
        /** @type {string | null} */
        let signal = null
        try {
          cpSync(snapshot, join(work, 'scripts'), { recursive: true })
          if (test === 'scripts/launch-preflight-disk.test.sh') copyDenyReadInputs(root, work)
          mkdirSync(join(work, 'bin'))
          symlinkSync(process.execPath, join(work, 'bin/node'))
          mkdirSync(join(work, 'home'))
          mkdirSync(join(work, 'tmp'))
          const fd = openSync(log, 'w')
          try {
            const child = spawn('bash', [test], {
              cwd: work,
              detached: true,
              stdio: ['ignore', fd, fd],
              env: {
                PATH: `${join(work, 'bin')}:/usr/bin:/bin`,
                HOME: join(work, 'home'),
                TMPDIR: join(work, 'tmp'),
                TZ: 'Asia/Taipei',
                LANG: 'C.UTF-8',
                ...(process.env.RUNNER_TRACKING_ID
                  ? { RUNNER_TRACKING_ID: process.env.RUNNER_TRACKING_ID }
                  : {}),
              },
            })
            const closed = new Promise(
              /** @param {(value?: void) => void} done */ (done) => {
                child.once('error', (error) => {
                  infrastructureErrors.push(`${test}: spawn: ${error}`)
                  done(undefined)
                })
                child.once('close', (code, childSignal) => {
                  exitCode = code !== null && code >= 0 ? code : 1
                  signal = childSignal
                  done(undefined)
                })
              }
            )
            active.set(index, { test, log, begin, child, closed })
            await closed
          } finally {
            active.delete(index)
            closeSync(fd)
          }
        } catch (error) {
          writeFileSync(log, `${/** @type {Error} */ (error).stack}\n`, { flag: 'a' })
        }
        const row = { test, exitCode, signal, wallSeconds: (performance.now() - begin) / 1000, log }
        results[index] = row
        if (exitCode !== 0) dump(row)
        console.log(
          `[launcher-smoke] ${name}: exit=${exitCode}${signal ? ` signal=${signal}` : ''} wall=${row.wallSeconds.toFixed(3)}s log=${log}`
        )
        try {
          rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        } catch (error) {
          infrastructureErrors.push(`${test}: cleanup: ${error}`)
        }
      }
    }
    const settled = await Promise.allSettled(Array.from({ length: concurrency }, worker))
    for (const result of settled)
      if (result.status === 'rejected') infrastructureErrors.push(String(result.reason))
    try {
      rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch (error) {
      infrastructureErrors.push(`sandbox cleanup: ${error}`)
    }
    const exitCode =
      infrastructureErrors.length || results.filter(Boolean).length !== LAUNCHER_TESTS.length
        ? 1
        : results.find((row) => row.exitCode !== 0)?.exitCode || 0
    writeFileSync(
      join(logs, 'results.json'),
      `${JSON.stringify({ wallSeconds: (performance.now() - started) / 1000, exitCode, infrastructureErrors, results }, null, 2)}\n`
    )
    console.log(
      `[launcher-smoke] wall=${((performance.now() - started) / 1000).toFixed(3)}s exit=${exitCode}; results: ${join(logs, 'results.json')}`
    )
    return exitCode
  } finally {
    clearInterval(heartbeat)
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
    // A final cleanup error must not replace a recorded test exit code.
    try {
      rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch (error) {
      console.error(`[launcher-smoke] cleanup: ${error}`)
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runLauncherSmoke().then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(error)
      process.exitCode = 1
    }
  )
}

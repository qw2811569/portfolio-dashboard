// @ts-check
/**
 * #907 — opt-in, PM2-faithful replay of the bridge's topology guard (Codex R1 on #1114:
 * `node server.mjs` with a hand-set env proves the application branch, not what PM2
 * actually supplies). Same opt-in contract as pm2-release-switch.test.mjs:
 * `RUN_PM2_INTEGRATION=1`, `PM2_BIN` (default `pm2`), version pinned to the VM's
 * `PM2_PINNED_VERSION`, disposable `PM2_HOME`, `pm2 kill` at the end.
 *
 * Three cases, all derived from the TRACKED `agent-bridge` entry of
 * deploy/pm2-ecosystem.config.cjs (script / cwd / port / data root overridden to a throwaway):
 *   A. tracked shape (fork, instances 1, instance_var NODE_APP_INSTANCE) → online and listening;
 *   B. exec_mode 'cluster' → the worker refuses (`BRIDGE_MULTI_WORKER_UNSUPPORTED` in logs) and
 *      the app is not online;
 *   C. documented NEGATIVE boundary: fork, instances 2, `instance_var` renamed → the guard is
 *      blind (no refusal in logs); one instance loses the bind race (EADDRINUSE) instead —
 *      which pm_id wins is not an invariant. This is why
 *      tests/deploy/pm2-agent-bridge-topology.test.mjs pins the tracked shape.
 *
 * Cleanup is reachable from OUTSIDE a cancelled run (鐵律 16, Codex R6): every disposable
 * PM2_HOME carries an owner marker and the next run reaps the homes whose owner is gone
 * (tests/integration/pm2-home-reaper.mjs) before it touches PM2; `afterEach` is the fast path.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createOwnedPm2Home, killAndRemoveHome, reapOrphanPm2Homes } from './pm2-home-reaper.mjs'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const reaperModulePath = path.join(testDir, 'pm2-home-reaper.mjs')
const repoRoot = path.resolve(testDir, '../..')
const pinnedVersion = readFileSync(path.join(testDir, 'PM2_PINNED_VERSION'), 'utf8').trim()
const integrationRequested = process.env.RUN_PM2_INTEGRATION === '1'
// D0 spawns a FRESH vitest process on this file; that inner run must not recurse
const innerRun = process.env.JCV_PM2_INNER_RUN === '1'
const thisFile = fileURLToPath(import.meta.url)
const vitestBin = path.join(repoRoot, 'node_modules', 'vitest', 'vitest.mjs')
const pm2Bin = process.env.PM2_BIN || 'pm2'
const ecosystemPath = path.join(repoRoot, 'deploy', 'pm2-ecosystem.config.cjs')
const APP_NAME = 'jcv-topology-bridge'

// PM2 talks to its daemon over a Unix socket under PM2_HOME; macOS's os.tmpdir()
// (/var/folders/…) pushes that path past the socket length limit and every pm2
// call fails (Codex R3). Keep PM2_HOME short and absolute.
const SHORT_TMP = process.env.JCV_PM2_TMP || '/tmp'

function inspectPm2Version() {
  if (!integrationRequested)
    return { ok: false, requested: false, reason: 'opt-in disabled (RUN_PM2_INTEGRATION=1)' }
  // A previous run that was hard-cancelled left its daemon and root behind; reap
  // them with the pinned binary before this run creates its own.
  reapOrphanPm2Homes(SHORT_TMP, { pm2Bin })
  const probeHome = createOwnedPm2Home(SHORT_TMP, 'jcv-pm2-v-')
  try {
    const output = execFileSync(pm2Bin, ['--version'], {
      env: { ...process.env, PM2_HOME: probeHome },
      encoding: 'utf8',
    })
    const version = (output.match(/\b\d+\.\d+\.\d+\b/gu) || []).at(-1) || null
    if (version !== pinnedVersion)
      return {
        ok: false,
        requested: true,
        reason: `PM2 version mismatch: pin=${pinnedVersion}, local=${version || 'unknown'}`,
      }
    return { ok: true, requested: true, reason: '' }
  } catch (error) {
    return { ok: false, requested: true, reason: `pm2 unavailable: ${error?.message || error}` }
  } finally {
    // fast path; a failed kill keeps the home so the next run's reaper can retry
    killAndRemoveHome(probeHome, { pm2Bin })
  }
}

const pm2State = inspectPm2Version()

function trackedAgentBridgeApp() {
  const output = execFileSync(
    process.execPath,
    ['-e', `console.log(JSON.stringify(require(${JSON.stringify(ecosystemPath)}).apps))`],
    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env } }
  )
  const app = JSON.parse(output).find((entry) => entry.name === 'agent-bridge')
  if (!app) throw new Error('agent-bridge app missing from tracked ecosystem')
  return app
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = address && typeof address === 'object' ? address.port : null
      probe.close(() => (port ? resolve(port) : reject(new Error('no port'))))
    })
  })
}

function isListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!pm2State.ok)(`PM2 ${pinnedVersion} agent-bridge topology replay (#907)`, () => {
  /** @type {string[]} */
  const homes = []
  /** D helpers: a child that started a real daemon, and the home it reported */
  /** @type {{ child: import('node:child_process').ChildProcess, home: string | null }[]} */
  const helpers = []
  afterEach(() => {
    // ordinary-failure fast path for the D helpers (Codex R10): kill the helper if it
    // is still alive and clean its EXACT home; a hard-cancelled worker leaves both to
    // the next run's preflight (D0), and the helper's own lease ends it anyway
    for (const helper of helpers.splice(0)) {
      if (helper.child.exitCode === null && helper.child.signalCode === null) {
        helper.child.kill('SIGKILL')
      }
      if (helper.home && existsSync(helper.home)) {
        const result = killAndRemoveHome(helper.home, { pm2Bin })
        if (!result.removed)
          console.warn(`[pm2 replay] kept helper ${helper.home}: ${result.error}`)
      }
    }
    for (const home of homes.splice(0)) {
      // fast path (30 s kill timeout inside); a failed kill keeps the home for the reaper
      const result = killAndRemoveHome(home, { pm2Bin })
      if (!result.removed) console.warn(`[pm2 replay] kept ${home}: ${result.error}`)
    }
  })

  async function startDerived(overrides) {
    const home = createOwnedPm2Home(SHORT_TMP, 'jcv-pm2-t-')
    homes.push(home)
    const workspace = path.join(home, 'workspace')
    mkdirSync(path.join(workspace, 'data'), { recursive: true })
    const port = await getFreePort()
    const tracked = trackedAgentBridgeApp()
    const app = {
      ...tracked,
      name: APP_NAME,
      script: path.join(repoRoot, 'agent-bridge-standalone', 'server.mjs'),
      cwd: repoRoot,
      autorestart: false,
      env: {
        ...tracked.env,
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_PORT: String(port),
        BRIDGE_AUTH_TOKEN: '',
        BRIDGE_AUTH_TOKEN_PREVIEW: '',
        BRIDGE_INTERNAL_TOKEN: '',
        BRIDGE_DASHBOARD_PIN: '',
        WORKSPACE_ROOT: workspace,
        AGENT_BRIDGE_DATA_ROOT: path.join(workspace, 'data'),
      },
      ...overrides,
    }
    const ecosystemFile = path.join(home, 'ecosystem.json')
    writeFileSync(ecosystemFile, JSON.stringify({ apps: [app] }))
    const env = { ...process.env, PM2_HOME: home }
    execFileSync(pm2Bin, ['start', ecosystemFile], { env, stdio: 'ignore' })
    const jlist = () => JSON.parse(execFileSync(pm2Bin, ['jlist'], { env, encoding: 'utf8' }))
    const logs = () => {
      try {
        return execFileSync(pm2Bin, ['logs', APP_NAME, '--nostream', '--lines', '200'], {
          env,
          encoding: 'utf8',
        })
      } catch (error) {
        return String(error?.stdout || '')
      }
    }
    return { port, env, jlist, logs, tracked }
  }

  it('A · the tracked shape (fork / 1 / NODE_APP_INSTANCE) comes online and listens', async () => {
    const { port, jlist, tracked } = await startDerived({})
    expect(tracked).toMatchObject({
      exec_mode: 'fork',
      instances: 1,
      instance_var: 'NODE_APP_INSTANCE',
    })
    const deadline = Date.now() + 20_000
    let procs = []
    while (Date.now() < deadline) {
      procs = jlist().filter((p) => p.name === APP_NAME)
      if (procs.length === 1 && procs[0].pm2_env?.status === 'online' && (await isListening(port)))
        break
      await sleep(500)
    }
    expect(procs.map((p) => p.pm2_env?.status)).toEqual(['online'])
    expect(await isListening(port)).toBe(true)
  }, 40_000)

  it('B · exec_mode cluster is refused: the worker exits with the typed code and never listens', async () => {
    const { port, jlist, logs } = await startDerived({ exec_mode: 'cluster', instances: 1 })
    const deadline = Date.now() + 20_000
    let seen = ''
    while (Date.now() < deadline) {
      seen = logs()
      if (seen.includes('BRIDGE_MULTI_WORKER_UNSUPPORTED')) break
      await sleep(500)
    }
    expect(seen).toContain('BRIDGE_MULTI_WORKER_UNSUPPORTED')
    expect(seen).toContain('cluster worker')
    const statuses = jlist()
      .filter((p) => p.name === APP_NAME)
      .map((p) => p.pm2_env?.status)
    expect(statuses.every((s) => s !== 'online')).toBe(true)
    expect(await isListening(port)).toBe(false)
  }, 40_000)

  it('C · documented negative boundary: a renamed instance_var with two fork instances is NOT detected — one instance loses the bind race, no refusal in the logs', async () => {
    const { port, jlist, logs } = await startDerived({
      exec_mode: 'fork',
      instances: 2,
      instance_var: 'APP_IDX',
    })
    // Poll for the DESIRED SETTLED postcondition, not for "both statuses are in a
    // set that contains online" (Codex R6: both instances report `online` for
    // ~650 ms before the loser hits EADDRINUSE, and breaking there read
    // ["online","online"] 4/4). Settled = exactly one online, the other
    // errored/stopped, and the SAME log snapshot already carries EADDRINUSE; that
    // snapshot is what the negative assertion is then made against. Which pm_id
    // wins is not an invariant (pm_id 0 stopped / pm_id 1 online was observed).
    const settledLoser = new Set(['errored', 'stopped'])
    const deadline = Date.now() + 20_000
    let procs = []
    let seen = ''
    let settled = false
    while (Date.now() < deadline) {
      procs = jlist().filter((p) => p.name === APP_NAME)
      seen = logs()
      const statuses = procs.map((p) => p.pm2_env?.status)
      settled =
        procs.length === 2 &&
        statuses.filter((s) => s === 'online').length === 1 &&
        statuses.some((s) => settledLoser.has(s)) &&
        seen.includes('EADDRINUSE')
      if (settled) break
      await sleep(250)
    }
    const statuses = procs.map((p) => p.pm2_env?.status).sort()
    expect(settled, `never settled: ${JSON.stringify(statuses)}`).toBe(true)
    expect(statuses.filter((s) => s === 'online').length, JSON.stringify(statuses)).toBe(1)
    expect(await isListening(port)).toBe(true)
    // Positive witness that the losing instance reached bind and its log pipeline
    // flushed (Codex R3): only then is the negative assertion below meaningful.
    expect(seen).toContain('EADDRINUSE')
    // The guard reads NODE_APP_INSTANCE only; with the variable renamed neither
    // instance refuses. This is the boundary tests/deploy/pm2-agent-bridge-topology.test.mjs
    // exists for.
    expect(seen).not.toContain('BRIDGE_MULTI_WORKER_UNSUPPORTED')
  }, 40_000)

  // Codex R8: the always-on reaper suite mocks the kill; these run the REAL pinned
  // daemon. D0 (Codex R10): the NEXT RUN's import-time preflight reaps a previous
  // run's orphan — observed from OUTSIDE that run, by spawning a fresh vitest
  // process on this file; D1: the reaper itself, called directly, kills a real
  // orphan daemon; D4: a failed kill keeps the home (retry authority) and the
  // daemon is still reachable through it afterwards.
  function daemonsUnder(home) {
    const out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    return out
      .split('\n')
      .filter((line) => line.includes('PM2 v') && line.includes(home))
      .map((line) => Number(line.trim().split(/\s+/u)[0]))
  }
  function spawnRunThatStartsADaemon() {
    const script = `
      import { createOwnedPm2Home } from ${JSON.stringify(reaperModulePath)}
      import { execFileSync } from 'node:child_process'
      const home = createOwnedPm2Home(process.argv[1], 'jcv-pm2-t-')
      execFileSync(process.argv[2], ['ping'], { env: { ...process.env, PM2_HOME: home }, stdio: 'ignore' })
      process.stdout.write(home + '\\n')
      // lease (Codex R10): the helper dies with its parent (re-parented after a hard
      // cancel) or after 120 s — never an immortal owner keeping a home "alive"
      const parent = process.ppid
      setInterval(() => { if (process.ppid !== parent) process.exit(0) }, 500)
      setTimeout(() => process.exit(0), 120_000)
    `
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', script, SHORT_TMP, pm2Bin],
      {
        stdio: ['ignore', 'pipe', 'inherit'],
      }
    )
    const helper = { child, home: null }
    helpers.push(helper)
    return helper
  }
  /** the home the helper reports, bounded: a helper that exits or stalls rejects instead of hanging the worker */
  function homeOf(helper, timeoutMs = 20_000) {
    return new Promise((resolve, reject) => {
      let out = ''
      const timer = setTimeout(
        () => reject(new Error('helper did not report its PM2_HOME in time')),
        timeoutMs
      )
      helper.child.stdout.on('data', (chunk) => {
        out += String(chunk)
        if (out.includes('\n')) {
          clearTimeout(timer)
          helper.home = out.trim()
          resolve(helper.home)
        }
      })
      helper.child.once('exit', (code, signal) => {
        clearTimeout(timer)
        reject(new Error(`helper exited (${code ?? signal}) before reporting its PM2_HOME`))
      })
    })
  }
  const killed = (helper) =>
    new Promise((resolve) => {
      helper.child.once('exit', resolve)
      helper.child.kill('SIGKILL')
    })

  it.skipIf(innerRun)(
    'D0 · the NEXT run reaps a previous run’s orphan through its import-time preflight — witnessed from outside that run',
    async () => {
      const helper = spawnRunThatStartsADaemon()
      const home = await homeOf(helper)
      expect(daemonsUnder(home).length).toBe(1)
      await killed(helper)
      expect(daemonsUnder(home).length).toBe(1)
      // a FRESH vitest process on this file, case A only: nothing in it calls the
      // reaper by hand — only the preflight at import can remove `home`
      const inner = spawnSync(process.execPath, [vitestBin, 'run', thisFile, '-t', 'A · '], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 150_000,
        env: {
          ...process.env,
          RUN_PM2_INTEGRATION: '1',
          PM2_BIN: pm2Bin,
          JCV_PM2_TMP: SHORT_TMP,
          JCV_PM2_INNER_RUN: '1',
        },
      })
      expect(inner.status, `${inner.stdout}\n${inner.stderr}`).toBe(0)
      expect(inner.stdout).toMatch(/1 passed/u)
      expect(existsSync(home)).toBe(false)
      for (let i = 0; i < 40 && daemonsUnder(home).length > 0; i += 1) await sleep(250)
      expect(daemonsUnder(home)).toEqual([])
    },
    200_000
  )

  it('D1 · the reaper, called directly with the pinned binary, kills a real orphan daemon and removes the root', async () => {
    const helper = spawnRunThatStartsADaemon()
    const home = await homeOf(helper)
    expect(daemonsUnder(home).length).toBe(1)
    await killed(helper)
    expect(daemonsUnder(home).length).toBe(1)
    const result = reapOrphanPm2Homes(SHORT_TMP, { pm2Bin })
    expect(result.reaped.map((r) => r.home)).toContain(home)
    expect(result.killFailed).toEqual([])
    expect(existsSync(home)).toBe(false)
    for (let i = 0; i < 40 && daemonsUnder(home).length > 0; i += 1) await sleep(250)
    expect(daemonsUnder(home)).toEqual([])
  }, 40_000)

  it('D4 · a failed kill keeps the home and the daemon stays addressable; the real binary then cleans it', async () => {
    const helper = spawnRunThatStartsADaemon()
    const home = await homeOf(helper)
    await killed(helper)
    const bad = reapOrphanPm2Homes(SHORT_TMP, { pm2Bin: '/nonexistent/pm2' })
    expect(bad.killFailed.map((r) => r.home)).toContain(home)
    expect(bad.reaped.map((r) => r.home)).not.toContain(home)
    expect(existsSync(home)).toBe(true)
    expect(daemonsUnder(home).length).toBe(1)
    const good = reapOrphanPm2Homes(SHORT_TMP, { pm2Bin })
    expect(good.reaped.map((r) => r.home)).toContain(home)
    expect(existsSync(home)).toBe(false)
    for (let i = 0; i < 40 && daemonsUnder(home).length > 0; i += 1) await sleep(250)
    expect(daemonsUnder(home)).toEqual([])
  }, 40_000)
})

describe.skipIf(pm2State.ok || pm2State.requested)(
  'PM2 agent-bridge topology replay (not run)',
  () => {
    it(`is opt-in and was not requested: ${pm2State.reason}`, () => {
      expect(pm2State.requested).toBe(false)
    })
  }
)

// Opt-in requested but the probe failed (wrong pm2 version, pm2 missing, socket
// path too long): that is a RED test, never a skip — a skipped replay that exits 0
// was the false green Codex R3 hit.
describe.skipIf(pm2State.ok || !pm2State.requested)(
  'PM2 agent-bridge topology replay (requested but unavailable)',
  () => {
    it('fails loudly when RUN_PM2_INTEGRATION=1 but the pm2 probe did not pass', () => {
      expect.fail(`RUN_PM2_INTEGRATION=1 but the replay could not run: ${pm2State.reason}`)
    })
  }
)

// @ts-check
/**
 * #907 — the bridge's auth limiters live in process memory (server/state.mjs), which is only
 * a limiter while exactly one bridge process serves the port. This file is the tooth for the
 * fail-closed startup guard: a pure verdict matrix, plus two witnesses observed from OUTSIDE
 * the process (鐵律 16) — a PM2-style second fork instance and a real Node cluster worker —
 * with a positive control proving the same spawn path starts when the topology is single.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MULTI_WORKER_ERROR_CODE,
  assertSupportedProcessTopology,
  assessSingleProcessTopology,
  readProcessTopology,
} from '../../agent-bridge-standalone/server/process-topology.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const serverEntry = path.join(repoRoot, 'agent-bridge-standalone', 'server.mjs')

describe('readProcessTopology', () => {
  it.each([
    [undefined, null, ''],
    ['', null, ''],
    ['0', 0, '0'],
    [' 3 ', 3, '3'],
    ['abc', null, 'abc'],
    ['-1', null, '-1'],
  ])('NODE_APP_INSTANCE=%j → nodeAppInstance %j', (raw, expected, rawExpected) => {
    const env = raw === undefined ? {} : { NODE_APP_INSTANCE: raw }
    expect(readProcessTopology(env, { isWorker: false })).toEqual({
      isClusterWorker: false,
      nodeAppInstance: expected,
      rawNodeAppInstance: rawExpected,
    })
  })

  it('reads cluster.isWorker strictly (a missing module or a truthy non-boolean is not a worker)', () => {
    expect(readProcessTopology({}, null).isClusterWorker).toBe(false)
    expect(readProcessTopology({}, { isWorker: /** @type {any} */ ('yes') }).isClusterWorker).toBe(false)
    expect(readProcessTopology({}, { isWorker: true }).isClusterWorker).toBe(true)
  })
})

describe('assessSingleProcessTopology', () => {
  it('accepts the single-process shapes PM2 fork mode produces', () => {
    expect(assessSingleProcessTopology({ isClusterWorker: false, nodeAppInstance: null, rawNodeAppInstance: '' })).toEqual({ ok: true })
    expect(assessSingleProcessTopology({ isClusterWorker: false, nodeAppInstance: 0, rawNodeAppInstance: '0' })).toEqual({ ok: true })
  })

  it.each([
    ['a cluster worker', { isClusterWorker: true, nodeAppInstance: null, rawNodeAppInstance: '' }, /cluster worker/u],
    ['a cluster worker that is also instance 0', { isClusterWorker: true, nodeAppInstance: 0, rawNodeAppInstance: '0' }, /cluster worker/u],
    ['a second fork instance', { isClusterWorker: false, nodeAppInstance: 1, rawNodeAppInstance: '1' }, /NODE_APP_INSTANCE=1/u],
    ['a far instance', { isClusterWorker: false, nodeAppInstance: 7, rawNodeAppInstance: '7' }, /NODE_APP_INSTANCE=7/u],
    ['an unparseable instance (fail closed)', { isClusterWorker: false, nodeAppInstance: null, rawNodeAppInstance: 'abc' }, /not a non-negative integer/u],
  ])('refuses %s', (_label, topology, reason) => {
    const verdict = assessSingleProcessTopology(topology)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.code).toBe(MULTI_WORKER_ERROR_CODE)
    expect(verdict.reason).toMatch(reason)
  })
})

describe('assertSupportedProcessTopology', () => {
  it('throws a typed error so startServer() rejects', () => {
    let thrown = null
    try {
      assertSupportedProcessTopology({ NODE_APP_INSTANCE: '1' }, { isWorker: false })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown?.code).toBe(MULTI_WORKER_ERROR_CODE)
    expect(thrown?.message).toContain('#907')
  })

  it('returns ok for the current single-process default (env without NODE_APP_INSTANCE)', () => {
    expect(assertSupportedProcessTopology({}, { isWorker: false })).toEqual({ ok: true })
  })
})

/** Reserve a free loopback port. */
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

describe('startup guard observed from outside the process', () => {
  /** @type {string[]} */
  const tmpRoots = []
  /** @type {import('node:child_process').ChildProcess[]} */
  const children = []

  afterEach(async () => {
    for (const child of children.splice(0)) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    for (const root of tmpRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
  })

  function makeEnv(port, extra) {
    // Disposable roots: the server must never touch the repo's own data dir.
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-topology-test-'))
    tmpRoots.push(tmpRoot)
    const env = {
      ...process.env,
      WORKSPACE_ROOT: tmpRoot,
      AGENT_BRIDGE_DATA_ROOT: path.join(tmpRoot, 'data'),
      BRIDGE_HOST: '127.0.0.1',
      BRIDGE_PORT: String(port),
      BRIDGE_AUTH_TOKEN: '',
      BRIDGE_AUTH_TOKEN_PREVIEW: '',
      BRIDGE_INTERNAL_TOKEN: '',
      BRIDGE_DASHBOARD_PIN: '',
      ...extra,
    }
    delete env.NODE_APP_INSTANCE
    if (extra && 'NODE_APP_INSTANCE' in extra) env.NODE_APP_INSTANCE = extra.NODE_APP_INSTANCE
    return env
  }

  /** Spawn `node <args>` and collect exit code + output, or the moment the server reports listening. */
  function runNode(args, env) {
    const child = spawn(process.execPath, args, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    const logs = { stdout: '', stderr: '' }
    child.stdout.on('data', (chunk) => {
      logs.stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      logs.stderr += chunk.toString('utf8')
    })
    const exited = new Promise((resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal }))
    })
    return { child, logs, exited }
  }

  // The primary forks one worker whose entry is the real server.mjs, so the
  // worker takes the same IS_MAIN_MODULE start path PM2 cluster mode would.
  // (A file, not `-e`: an eval script leaks into execArgv and the worker would
  // re-run the primary script instead of the server entry.)
  const CLUSTER_PRIMARY_SCRIPT = `import cluster from 'node:cluster'
cluster.setupPrimary({ exec: process.env.BRIDGE_SERVER_ENTRY, execArgv: [] })
const worker = cluster.fork()
worker.on('exit', (code) => process.exit(code ?? 1))
`

  it('refuses to start as a second PM2 fork instance (NODE_APP_INSTANCE=1): exit 1, typed code, nothing listening', async () => {
    const port = await getFreePort()
    const { logs, exited } = runNode([serverEntry], makeEnv(port, { NODE_APP_INSTANCE: '1' }))
    const { code } = await exited
    const output = logs.stdout + logs.stderr
    expect(code, output).toBe(1)
    expect(output).toContain('refusing to start (#907)')
    expect(output).toContain(MULTI_WORKER_ERROR_CODE)
    expect(output).not.toContain('Agent Bridge standalone server running')
    expect(await isListening(port)).toBe(false)
  }, 20_000)

  it('refuses to start inside a real Node cluster worker: the worker exits 1 before listening', async () => {
    const port = await getFreePort()
    const env = makeEnv(port, { BRIDGE_SERVER_ENTRY: serverEntry })
    const primaryScript = path.join(env.WORKSPACE_ROOT, 'cluster-primary.mjs')
    fs.writeFileSync(primaryScript, CLUSTER_PRIMARY_SCRIPT)
    const { logs, exited } = runNode([primaryScript], env)
    const { code } = await exited
    const output = logs.stdout + logs.stderr
    expect(code, output).toBe(1)
    expect(output).toContain('cluster worker')
    expect(output).toContain(MULTI_WORKER_ERROR_CODE)
    expect(output).not.toContain('Agent Bridge standalone server running')
    expect(await isListening(port)).toBe(false)
  }, 20_000)

  it('positive control: the same spawn path starts as PM2 fork instance 0 and listens', async () => {
    const port = await getFreePort()
    const { child, logs, exited } = runNode([serverEntry], makeEnv(port, { NODE_APP_INSTANCE: '0' }))
    const deadline = Date.now() + 15_000
    while (
      Date.now() < deadline &&
      !logs.stdout.includes(`Agent Bridge standalone server running on 127.0.0.1:${port}`) &&
      child.exitCode === null
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(logs.stdout, logs.stderr).toContain(`Agent Bridge standalone server running on 127.0.0.1:${port}`)
    expect(child.exitCode).toBeNull()
    expect(await isListening(port)).toBe(true)
    child.kill('SIGTERM')
    await exited
  }, 20_000)
})

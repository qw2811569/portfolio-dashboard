// @ts-check
/**
 * #1125 — the jcv-api startup topology gate. A pure verdict matrix in jcv-api's own
 * vocabulary, plus witnesses observed from OUTSIDE the process (鐵律 16): a PM2-style
 * second fork instance and a real Node cluster worker both exit with the config code
 * before binding the port, and a positive control proves the same spawn path serves when
 * the topology is single.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  API_MULTI_PROCESS_ERROR_CODE,
  assertSingleApiProcess,
  evaluateApiProcessTopology,
} from '../../scripts/vercel-api-server-topology.mjs'
import { CONFIG_EXIT_CODE } from '../../scripts/vercel-api-server-runtime.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const serverEntry = path.join(repoRoot, 'scripts', 'vercel-api-server.mjs')

describe('evaluateApiProcessTopology', () => {
  it('accepts the single-process shapes PM2 fork mode produces', () => {
    expect(evaluateApiProcessTopology({}, { isWorker: false })).toEqual({ ok: true })
    expect(evaluateApiProcessTopology({ NODE_APP_INSTANCE: '0' }, { isWorker: false })).toEqual({ ok: true })
  })

  it.each([
    ['a cluster worker', {}, { isWorker: true }, /cluster worker/u],
    ['a second fork instance', { NODE_APP_INSTANCE: '1' }, { isWorker: false }, /NODE_APP_INSTANCE=1/u],
    ['a far instance', { NODE_APP_INSTANCE: '7' }, { isWorker: false }, /NODE_APP_INSTANCE=7/u],
    ['an unparseable instance (fail closed)', { NODE_APP_INSTANCE: 'abc' }, { isWorker: false }, /not a non-negative integer/u],
  ])('refuses %s with the jcv-api code, the config exit code and jcv-api wording', (_label, env, clusterModule, reason) => {
    const verdict = evaluateApiProcessTopology(env, clusterModule)
    expect(verdict.ok).toBe(false)
    if (verdict.ok) return
    expect(verdict.code).toBe(API_MULTI_PROCESS_ERROR_CODE)
    expect(verdict.exitCode).toBe(CONFIG_EXIT_CODE)
    expect(verdict.reason).toMatch(reason)
    // jcv-api's own vocabulary, not the bridge's auth-limiter story
    expect(verdict.reason).not.toMatch(/auth limiter|bridge/u)
  })
})

describe('assertSingleApiProcess', () => {
  it('logs one decisive line and exits with the config code (no throw) when the topology is not single', () => {
    const exit = vi.fn((code) => /** @type {never} */ (`exited:${code}`))
    const logError = vi.fn()
    const result = assertSingleApiProcess({ env: { NODE_APP_INSTANCE: '1' }, clusterModule: { isWorker: false }, exit, logError })
    expect(exit).toHaveBeenCalledWith(CONFIG_EXIT_CODE)
    expect(result).toBe(`exited:${CONFIG_EXIT_CODE}`)
    expect(logError).toHaveBeenCalledTimes(1)
    expect(logError.mock.calls[0][0]).toContain('refusing to boot (#1125')
    expect(logError.mock.calls[0][0]).toContain(API_MULTI_PROCESS_ERROR_CODE)
  })

  it('returns ok and never exits for the single-process default', () => {
    const exit = vi.fn()
    expect(assertSingleApiProcess({ env: {}, clusterModule: { isWorker: false }, exit })).toEqual({ ok: true })
    expect(exit).not.toHaveBeenCalled()
  })
})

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
    // Disposable API root: the server must never serve the repo's own handlers here.
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jcv-api-topology-test-'))
    tmpRoots.push(tmpRoot)
    fs.mkdirSync(path.join(tmpRoot, 'api'))
    const env = {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      VERCEL_API_ROOT: path.join(tmpRoot, 'api'),
      EXPECTED_REPO_DIR: '',
      APP_BUILD_SHA: '',
      ...extra,
    }
    delete env.NODE_APP_INSTANCE
    if (extra && 'NODE_APP_INSTANCE' in extra) env.NODE_APP_INSTANCE = extra.NODE_APP_INSTANCE
    return env
  }

  function runNode(args, env) {
    const child = spawn(process.execPath, args, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.push(child)
    const logs = { stdout: '', stderr: '' }
    let listening
    const listeningPromise = new Promise((resolve) => {
      listening = resolve
    })
    child.stdout.on('data', (chunk) => {
      logs.stdout += chunk.toString('utf8')
      if (logs.stdout.includes('[vercel-api] listening on')) listening(true)
    })
    child.stderr.on('data', (chunk) => {
      logs.stderr += chunk.toString('utf8')
    })
    const exited = new Promise((resolve) => {
      child.on('exit', (code, signal) => {
        listening(false)
        resolve({ code, signal })
      })
    })
    return { child, logs, exited, listeningPromise }
  }

  const CLUSTER_PRIMARY_SCRIPT = `import cluster from 'node:cluster'
cluster.setupPrimary({ exec: process.env.JCV_API_SERVER_ENTRY, execArgv: [] })
const worker = cluster.fork()
worker.on('exit', (code) => process.exit(code ?? 1))
`

  it('refuses to start as a second PM2 fork instance (NODE_APP_INSTANCE=1): config exit code, typed code, nothing listening', async () => {
    const port = await getFreePort()
    const { logs, exited } = runNode([serverEntry], makeEnv(port, { NODE_APP_INSTANCE: '1' }))
    const { code } = await exited
    const output = logs.stdout + logs.stderr
    expect(code, output).toBe(CONFIG_EXIT_CODE)
    expect(output).toContain('refusing to boot (#1125')
    expect(output).toContain(API_MULTI_PROCESS_ERROR_CODE)
    expect(output).not.toContain('[vercel-api] listening on')
    expect(await isListening(port)).toBe(false)
  }, 20_000)

  it('refuses to start inside a real Node cluster worker: the worker exits with the config code before listening', async () => {
    const port = await getFreePort()
    const env = makeEnv(port, { JCV_API_SERVER_ENTRY: serverEntry })
    const primaryScript = path.join(path.dirname(env.VERCEL_API_ROOT), 'cluster-primary.mjs')
    fs.writeFileSync(primaryScript, CLUSTER_PRIMARY_SCRIPT)
    const { logs, exited } = runNode([primaryScript], env)
    const { code } = await exited
    const output = logs.stdout + logs.stderr
    expect(code, output).toBe(CONFIG_EXIT_CODE)
    expect(output).toContain('cluster worker')
    expect(output).toContain(API_MULTI_PROCESS_ERROR_CODE)
    expect(output).not.toContain('[vercel-api] listening on')
    expect(await isListening(port)).toBe(false)
  }, 20_000)

  it('positive control: the same spawn path serves when the topology is single (fork instance 0)', async () => {
    const port = await getFreePort()
    const { child, logs, listeningPromise } = runNode([serverEntry], makeEnv(port, { NODE_APP_INSTANCE: '0' }))
    const listening = await Promise.race([
      listeningPromise,
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 15_000)),
    ])
    expect(listening, logs.stdout + logs.stderr).toBe(true)
    expect(await isListening(port)).toBe(true)
    expect(logs.stdout + logs.stderr).not.toContain('refusing to boot')
    child.kill('SIGKILL')
  }, 20_000)
})

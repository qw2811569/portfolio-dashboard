// @ts-check

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const TASKS_PATH = path.join(repoRoot, 'agent-bridge-standalone/data/tasks.json')
const DASHBOARD_PIN = '0306'
const BRIDGE_TOKEN = 'bridge-token-for-x-header-test'

/**
 * @param {() => boolean} predicate
 * @param {object} [opts]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.intervalMs]
 */
async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

/**
 * @param {import('node:child_process').ChildProcess} child
 */
async function stopBridge(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolve) => child.once('close', resolve)),
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

describe('agent bridge X-Bridge-Token auth', () => {
  /** @type {string} */
  let tmpRoot
  /** @type {import('node:child_process').ChildProcess[]} */
  let children
  /** @type {Buffer|null} */
  let tasksBackup

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-x-token-test-'))
    children = []
    tasksBackup = fs.existsSync(TASKS_PATH) ? fs.readFileSync(TASKS_PATH) : null
  })

  afterEach(async () => {
    await Promise.all(children.map(stopBridge))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    if (tasksBackup) {
      fs.mkdirSync(path.dirname(TASKS_PATH), { recursive: true })
      fs.writeFileSync(TASKS_PATH, tasksBackup)
    } else {
      fs.rmSync(TASKS_PATH, { force: true })
    }
  })

  async function startBridge() {
    const port = await getFreePort()
    const child = spawn(process.execPath, ['agent-bridge-standalone/server.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        WORKSPACE_ROOT: tmpRoot,
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_PORT: String(port),
        BRIDGE_AUTH_PROFILE: 'production',
        BRIDGE_AUTH_TOKEN: BRIDGE_TOKEN,
        BRIDGE_AUTH_TOKEN_PREVIEW: '',
        BRIDGE_INTERNAL_TOKEN: '',
        BRIDGE_DASHBOARD_PIN: DASHBOARD_PIN,
        BLOB_READ_WRITE_TOKEN: '',
        PUB_BLOB_READ_WRITE_TOKEN: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const logs = { stdout: '', stderr: '' }
    child.stdout.on('data', (chunk) => { logs.stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { logs.stderr += chunk.toString('utf8') })
    children.push(child)

    const ready = await waitFor(() => (
      logs.stdout.includes(`Agent Bridge standalone server running on 127.0.0.1:${port}`)
      || child.exitCode !== null
    ))
    if (!ready || child.exitCode !== null) {
      throw new Error(`server failed to start: ${logs.stderr || logs.stdout}`)
    }
    return { port }
  }

  async function postJson(port, pathname, body, headers = {}) {
    return fetch(`http://127.0.0.1:${port}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'x-bridge-token-vitest',
        ...headers,
      },
      body: JSON.stringify(body),
    })
  }

  async function login(port) {
    const response = await postJson(port, '/dashboard/login', { pin: DASHBOARD_PIN })
    expect(response.status).toBe(200)
    const cookie = response.headers.get('set-cookie')?.split(';')[0] || ''
    const data = await response.json()
    expect(cookie).toMatch(/^dashboard_token=/)
    expect(data.token).toBeTruthy()
    return { cookie, dashboardToken: data.token }
  }

  it('accepts X-Bridge-Token beside dashboard cookie and rejects the same mutation without it', async () => {
    const { port } = await startBridge()
    const { cookie, dashboardToken } = await login(port)

    const withBridgeToken = await postJson(port, '/api/tasks', {
      id: 'x-bridge-token-test',
      title: 'X-Bridge-Token mutation',
      status: 'pending',
    }, {
      Authorization: `Bearer ${dashboardToken}`,
      Cookie: cookie,
      'X-Bridge-Token': BRIDGE_TOKEN,
    })

    expect(withBridgeToken.status).toBe(200)
    await expect(withBridgeToken.json()).resolves.toMatchObject({
      ok: true,
      task: {
        id: 'x-bridge-token-test',
        title: 'X-Bridge-Token mutation',
      },
    })

    const withoutBridgeToken = await postJson(port, '/api/tasks', {
      id: 'x-bridge-token-blocked-test',
      title: 'PIN-only mutation',
      status: 'pending',
    }, {
      Authorization: `Bearer ${dashboardToken}`,
      Cookie: cookie,
    })

    expect(withoutBridgeToken.status).toBe(403)
    await expect(withoutBridgeToken.json()).resolves.toMatchObject({
      ok: false,
      code: 'bearer_auth_required',
      tier: 'mutate',
    })
  })
})

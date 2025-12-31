// @ts-check

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import {
  createLoginRateLimiter,
  getLoginAttemptIdentity,
} from '../../agent-bridge-standalone/lib/auth-tiers.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const VM_HEALTH_OFFLINE = path.join(repoRoot, 'tests/fixtures/bridge-vm-health-offline.cjs')
const DASHBOARD_PIN = '0306'
const BRIDGE_TOKEN = 'bridge-token-for-auth-tier-test'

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

describe('agent bridge auth tiers', () => {
  /** @type {string} */
  let tmpRoot
  /** @type {import('node:child_process').ChildProcess[]} */
  let children
  /** @type {WebSocket[]} */
  let sockets

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-auth-tier-test-'))
    children = []
    sockets = []
  })

  afterEach(async () => {
    for (const socket of sockets) socket.terminate()
    await Promise.all(children.map(stopBridge))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function startBridge({ coverageRoot = '' } = {}) {
    const port = await getFreePort()
    const storageRoot = path.join(tmpRoot, 'storage')
    const wakeLogRoot = path.join(tmpRoot, 'wake-logs')
    const bridgeDataRoot = path.join(tmpRoot, 'bridge-data')
    fs.mkdirSync(storageRoot, { recursive: true })
    fs.mkdirSync(wakeLogRoot, { recursive: true })
    fs.mkdirSync(bridgeDataRoot, { recursive: true })
    const child = spawn(process.execPath, ['agent-bridge-standalone/server.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        WORKSPACE_ROOT: tmpRoot,
        AGENT_BRIDGE_DATA_ROOT: bridgeDataRoot,
        STORAGE_LOCAL_DATA_DIR: storageRoot,
        STORAGE_PRIMARY_SILENT_DROP_MUTE: 'local',
        STORAGE_SHADOW_READ_SILENT_DROP_MUTE: 'false',
        STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE: 'false',
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_PORT: String(port),
        BRIDGE_AUTH_PROFILE: 'production',
        BRIDGE_AUTH_TOKEN: BRIDGE_TOKEN,
        BRIDGE_AUTH_TOKEN_PREVIEW: '',
        BRIDGE_INTERNAL_TOKEN: '',
        BRIDGE_DASHBOARD_PIN: DASHBOARD_PIN,
        BLOB_READ_WRITE_TOKEN: '',
        PUB_BLOB_READ_WRITE_TOKEN: '',
        VM_LLM_CLI: '/usr/bin/true',
        VM_WAKE_LOG_DIR: wakeLogRoot,
        NODE_V8_COVERAGE: coverageRoot,
        // mute 路由會建 ops snapshot：VM health 改回 503、不帶 GitHub token，snapshot 不出門（#1420）。
        NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(VM_HEALTH_OFFLINE)}`,
        GITHUB_TOKEN: '',
        GH_TOKEN: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const logs = { stdout: '', stderr: '' }
    child.stdout.on('data', (chunk) => {
      logs.stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      logs.stderr += chunk.toString('utf8')
    })
    children.push(child)

    const ready = await waitFor(
      () =>
        logs.stdout.includes(`Agent Bridge standalone server running on 127.0.0.1:${port}`) ||
        child.exitCode !== null
    )
    if (!ready || child.exitCode !== null) {
      throw new Error(`server failed to start: ${logs.stderr || logs.stdout}`)
    }
    return { port, logs, storageRoot, wakeLogRoot, child }
  }

  function postJson(port, pathname, body, headers = {}) {
    return fetch(`http://127.0.0.1:${port}${pathname}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'auth-tier-vitest',
        ...headers,
      },
      body: JSON.stringify(body),
    })
  }

  async function login(port) {
    const response = await postJson(port, '/dashboard/login', { pin: DASHBOARD_PIN })
    expect(response.status).toBe(200)
    const cookie = response.headers.get('set-cookie')?.split(';')[0] || ''
    expect(cookie).toMatch(/^dashboard_token=/)
    return cookie
  }

  function readMuteStore(storageRoot) {
    const filePath = path.join(storageRoot, 'silent-drop-mutes.json')
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null
  }

  function readFunctionCallCount(coverageRoot, scriptSuffix, functionName) {
    let found = false
    let count = 0
    for (const fileName of fs.readdirSync(coverageRoot)) {
      if (!fileName.endsWith('.json')) continue
      const payload = JSON.parse(fs.readFileSync(path.join(coverageRoot, fileName), 'utf8'))
      for (const script of payload.result || []) {
        if (!decodeURI(String(script.url || '')).endsWith(scriptSuffix)) continue
        for (const fn of script.functions || []) {
          if (fn.functionName !== functionName) continue
          found = true
          count += Number(fn.ranges?.[0]?.count || 0)
        }
      }
    }
    if (!found) throw new Error(`coverage did not contain ${functionName} in ${scriptSuffix}`)
    return count
  }

  function openWebSocket(port, { headers = {}, dashboardToken = '' } = {}) {
    return new Promise((resolve, reject) => {
      const query = dashboardToken ? `?dashboard_token=${encodeURIComponent(dashboardToken)}` : ''
      const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { headers })
      sockets.push(socket)
      socket.once('open', () => resolve(socket))
      socket.once('error', reject)
    })
  }

  function sendWsAndWait(socket, payload, predicate) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.off('message', onMessage)
        reject(new Error(`timed out waiting for WebSocket response to ${payload.type}`))
      }, 2000)
      const onMessage = (raw) => {
        const message = JSON.parse(raw.toString())
        if (!predicate(message)) return
        clearTimeout(timeout)
        socket.off('message', onMessage)
        resolve(message)
      }
      socket.on('message', onMessage)
      socket.send(JSON.stringify(payload))
    })
  }

  it('rate-limits the 6th failed dashboard login attempt within the window', async () => {
    const { port } = await startBridge()

    for (let i = 0; i < 5; i += 1) {
      const response = await postJson(port, '/dashboard/login', { pin: '9999' })
      expect(response.status).toBe(401)
    }

    const limited = await postJson(port, '/dashboard/login', { pin: '9999' })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('300')
    await expect(limited.json()).resolves.toMatchObject({
      ok: false,
      error: 'too_many_login_attempts',
      retryAfterSeconds: 300,
    })
  })

  it('resets failed login attempts after a successful dashboard login', async () => {
    const { port } = await startBridge()

    for (let i = 0; i < 4; i += 1) {
      const response = await postJson(port, '/dashboard/login', { pin: '1111' })
      expect(response.status).toBe(401)
    }

    await login(port)

    for (let i = 0; i < 5; i += 1) {
      const response = await postJson(port, '/dashboard/login', { pin: '2222' })
      expect(response.status).toBe(401)
    }

    const limited = await postJson(port, '/dashboard/login', { pin: '2222' })
    expect(limited.status).toBe(429)
  })

  it('clears the lockout after lockoutMs expires', async () => {
    const limiter = createLoginRateLimiter({ maxAttempts: 1, lockoutMs: 50, windowMs: 60000 })

    limiter.recordFailure('key', 1000)
    limiter.recordFailure('key', 1001)

    expect(limiter.isLocked('key', 1002).ok).toBe(false)
    expect(limiter.isLocked('key', 1052).ok).toBe(true)
  })

  it('rolls off attempts outside the window', async () => {
    const limiter = createLoginRateLimiter({ maxAttempts: 5, windowMs: 1000, lockoutMs: 60000 })

    for (let i = 0; i < 5; i += 1) limiter.recordFailure('key', 0)

    const next = limiter.recordFailure('key', 1001)
    expect(next.ok).toBe(true)
  })

  it('keys trusted-proxy requests by nginx-overwritten X-Real-IP and never by caller XFF', () => {
    const first = getLoginAttemptIdentity({
      remoteAddress: '127.0.0.1',
      realIp: '203.0.113.10',
      forwardedFor: '198.51.100.1, 203.0.113.10',
    })
    const rotatedXff = getLoginAttemptIdentity({
      remoteAddress: '127.0.0.1',
      realIp: '203.0.113.10',
      forwardedFor: '198.51.100.99, 203.0.113.10',
    })
    const otherClient = getLoginAttemptIdentity({
      remoteAddress: '127.0.0.1',
      realIp: '203.0.113.11',
      forwardedFor: '198.51.100.1, 203.0.113.11',
    })
    const directCaller = getLoginAttemptIdentity({
      remoteAddress: '203.0.113.20',
      realIp: '198.51.100.200',
      forwardedFor: '198.51.100.201',
    })

    expect(first.key).toBe('203.0.113.10')
    expect(rotatedXff.key).toBe(first.key)
    expect(otherClient.key).not.toBe(first.key)
    expect(directCaller.key).toBe('203.0.113.20')
  })

  it('rejects mutation tier requests with only a dashboard PIN cookie', async () => {
    const { port } = await startBridge()
    const cookie = await login(port)

    const response = await fetch(`http://127.0.0.1:${port}/api/tasks/auth-tier-test`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
      },
      body: JSON.stringify({ title: 'PIN-only task update' }),
    })

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: 'bearer_auth_required',
      tier: 'mutate',
    })
  })

  // B1 #12: this is the route the dashboard button actually reaches (dashboard-live-v5.js:975 ->
  // bridgeUrl() -> nginx rewrite -> :9527). Every neighbouring write route already cleared the mutate
  // tier; this one did not, so a PIN-only session could suppress alerting globally with no bridge
  // credential at all.
  it('rejects a global silent-drop mute from a PIN-only session', async () => {
    const coverageRoot = path.join(tmpRoot, 'coverage')
    fs.mkdirSync(coverageRoot, { recursive: true })
    const { port, storageRoot, child } = await startBridge({ coverageRoot })
    const cookie = await login(port)
    const seeded = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 't1-baseline', reason: 'authorised baseline' },
      { Cookie: cookie, 'X-Bridge-Token': BRIDGE_TOKEN }
    )
    expect(seeded.status).toBe(200)
    const before = readMuteStore(storageRoot)
    expect(before?.entries).toHaveLength(1)

    const response = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 't1-rejected', reason: 'pin-only attempt' },
      { Cookie: cookie }
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: 'bearer_auth_required',
      tier: 'mutate',
    })
    await stopBridge(child)
    expect(
      readFunctionCallCount(
        coverageRoot,
        '/api/_lib/silent-drop-mute-store.js',
        'addSilentDropMute'
      )
    ).toBe(1)
    const after = readMuteStore(storageRoot)
    expect(after).toEqual(before)
    expect(after?.entries).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'pin-only attempt' })])
    )
  })

  it('accepts a silent-drop mute when the dashboard session carries a bridge credential', async () => {
    const { port, storageRoot } = await startBridge()
    const cookie = await login(port)

    const response = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 't1-authorised', reason: 'authorised' },
      { Cookie: cookie, 'X-Bridge-Token': BRIDGE_TOKEN }
    )

    expect(response.status).toBe(200)
    expect(readMuteStore(storageRoot)?.entries).toEqual([
      expect.objectContaining({
        source: 't1-authorised',
        reason: 'authorised',
        addedBy: 'agent-bridge:dashboard',
      }),
    ])
  })

  // The PIN route has been throttled for a while; a caller presenting a bearer token was not, so
  // guessing against the publicly proxied /agent-bridge/ was unmetered.
  it('rate-limits repeated failed bearer authentication, not just failed PIN logins', async () => {
    const { port } = await startBridge()

    for (let i = 0; i < 5; i += 1) {
      const response = await postJson(
        port,
        '/api/silent-drop-mute',
        { code: '2330' },
        { Authorization: 'Bearer 0000' }
      )
      expect(response.status, `attempt ${i + 1} should still be a plain rejection`).toBe(401)
    }

    // Sixth guess is the one that trips the lock, and it is answered as such — a guesser must not get
    // one more comparison after crossing the threshold.
    const limited = await postJson(
      port,
      '/api/silent-drop-mute',
      { code: '2330' },
      { Authorization: 'Bearer 0001' }
    )
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('300')
  })

  it('does not let caller-supplied XFF rotate the bearer limiter identity', async () => {
    const { port } = await startBridge()

    for (let i = 0; i < 5; i += 1) {
      const response = await postJson(
        port,
        '/api/silent-drop-mute',
        { source: 'xff', reason: `wrong bearer ${i + 1}` },
        {
          Authorization: `Bearer wrong-${i + 1}`,
          'X-Forwarded-For': `198.51.100.${i + 1}`,
        }
      )
      expect(response.status).toBe(401)
    }

    const limited = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 'xff', reason: 'sixth wrong bearer' },
      {
        Authorization: 'Bearer wrong-6',
        'X-Forwarded-For': '198.51.100.6',
      }
    )
    expect(limited.status).toBe(429)
  })

  it('rate-limits a wrong secondary bridge credential even with a valid dashboard session', async () => {
    const { port, storageRoot } = await startBridge()
    const cookie = await login(port)
    const seeded = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 'secondary-baseline', reason: 'operator baseline' },
      { Cookie: cookie, 'X-Bridge-Token': BRIDGE_TOKEN }
    )
    expect(seeded.status).toBe(200)
    const before = readMuteStore(storageRoot)

    for (let i = 0; i < 5; i += 1) {
      const response = await postJson(
        port,
        '/api/silent-drop-mute',
        { source: 'secondary', reason: `wrong secondary ${i + 1}` },
        { Cookie: cookie, 'X-Bridge-Token': `wrong-${i + 1}` }
      )
      expect(response.status).toBe(403)
    }

    const limited = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 'secondary', reason: 'sixth wrong secondary' },
      { Cookie: cookie, 'X-Bridge-Token': 'wrong-6' }
    )
    expect(limited.status).toBe(429)
    expect(readMuteStore(storageRoot)).toEqual(before)
  })

  it('does not let failed guesses lock out a caller that presents the valid operator credential', async () => {
    const { port, storageRoot } = await startBridge()
    const cookie = await login(port)

    for (let i = 0; i < 6; i += 1) {
      await postJson(
        port,
        '/api/silent-drop-mute',
        { source: 'lockout', reason: `wrong bearer ${i + 1}` },
        { Authorization: `Bearer wrong-${i + 1}` }
      )
    }

    const authorised = await postJson(
      port,
      '/api/silent-drop-mute',
      { source: 'lockout', reason: 'valid operator after attack' },
      { Cookie: cookie, 'X-Bridge-Token': BRIDGE_TOKEN }
    )
    expect(authorised.status).toBe(200)
    expect(readMuteStore(storageRoot)?.entries).toEqual([
      expect.objectContaining({ reason: 'valid operator after attack' }),
    ])
  })

  it('rate-limits wrong secondary credentials on WebSocket mutate messages', async () => {
    const { port } = await startBridge()
    const cookie = await login(port)
    const dashboardToken = decodeURIComponent(cookie.split('=').slice(1).join('='))
    const socket = await openWebSocket(port, {
      headers: { Cookie: cookie },
      dashboardToken,
    })

    for (let i = 0; i < 5; i += 1) {
      const response = await sendWsAndWait(
        socket,
        {
          type: 'task:create',
          task: { id: `ws-wrong-${i + 1}` },
          authToken: `wrong-${i + 1}`,
        },
        (message) => message.requestType === 'task:create'
      )
      expect(response).toMatchObject({
        type: 'error',
        code: 'bearer_auth_required',
        tier: 'mutate',
      })
    }

    const limited = await sendWsAndWait(
      socket,
      {
        type: 'task:create',
        task: { id: 'ws-wrong-6' },
        authToken: 'wrong-6',
      },
      (message) => message.requestType === 'task:create'
    )
    expect(limited).toMatchObject({
      type: 'error',
      code: 'rate_limited',
      tier: 'mutate',
    })
  })

  it('rejects a wake job from a PIN-only session without launching the CLI', async () => {
    const { port, wakeLogRoot } = await startBridge()
    const cookie = await login(port)
    const before = fs.readdirSync(wakeLogRoot)

    const response = await postJson(
      port,
      '/wake',
      { mode: 'command', message: 'PIN-only wake attempt' },
      { Cookie: cookie }
    )

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: 'bearer_auth_required',
      tier: 'mutate',
    })
    expect(fs.readdirSync(wakeLogRoot)).toEqual(before)
  })

  it('launches a wake job for an operator-authenticated session', async () => {
    const { port, wakeLogRoot } = await startBridge()
    const cookie = await login(port)

    const response = await postJson(
      port,
      '/wake',
      { mode: 'command', message: 'authorised wake' },
      { Cookie: cookie, 'X-Bridge-Token': BRIDGE_TOKEN }
    )

    expect(response.status).toBe(202)
    expect(fs.readdirSync(wakeLogRoot)).toHaveLength(1)
  })

  it('rejects ship tier requests without the explicit confirmation flag', async () => {
    const { port } = await startBridge()
    const cookie = await login(port)

    const response = await postJson(
      port,
      '/api/terminal/create',
      {
        name: 'should-not-start',
        command: '/bin/echo',
        args: ['blocked'],
      },
      {
        Authorization: `Bearer ${BRIDGE_TOKEN}`,
        Cookie: cookie,
      }
    )

    expect(response.status).toBe(428)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      code: 'ship_confirmation_required',
      tier: 'ship',
      requiredConfirm: 'I-ACK-TERMINAL',
    })
  })
})

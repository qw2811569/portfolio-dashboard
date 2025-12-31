// @ts-check

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, intervalMs))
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

function postRaw({ port, pathname, token, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)),
      },
    }, (res) => {
      let responseBody = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { responseBody += chunk })
      res.on('end', () => resolve({ statusCode: res.statusCode, body: responseBody }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

async function stopBridge(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise((resolve) => child.once('close', resolve)),
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ])
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
}

describe('agent bridge server security hardening', () => {
  let tmpRoot
  let children

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-server-test-'))
    children = []
  })

  afterEach(async () => {
    await Promise.all(children.map(stopBridge))
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function startBridge(env = {}) {
    const port = await getFreePort()
    const child = spawn(process.execPath, ['agent-bridge-standalone/server.mjs'], {
      cwd: repoRoot,
      env: {
        ...process.env,
        WORKSPACE_ROOT: tmpRoot,
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_PORT: String(port),
        BRIDGE_AUTH_TOKEN: '',
        BRIDGE_AUTH_TOKEN_PREVIEW: '',
        BRIDGE_INTERNAL_TOKEN: '',
        BRIDGE_DASHBOARD_PIN: '',
        BLOB_READ_WRITE_TOKEN: '',
        PUB_BLOB_READ_WRITE_TOKEN: '',
        ...env,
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
    return { port, child, logs }
  }

  it('B7: rejects oversized JSON bodies with 413 before route handling', async () => {
    const token = 'test-token'
    const bridge = await startBridge({
      BRIDGE_AUTH_PROFILE: 'production',
      BRIDGE_AUTH_TOKEN: token,
      BRIDGE_MAX_BODY_BYTES: '32',
    })
    const body = JSON.stringify({ title: 'x'.repeat(64) })

    const response = await postRaw({
      port: bridge.port,
      pathname: '/api/tasks',
      token,
      body,
    })

    expect(response.statusCode).toBe(413)
    expect(JSON.parse(response.body).error).toMatch(/too large/)
  })

  it('B10: production auth profile fails closed when bridge tokens are unset', async () => {
    const bridge = await startBridge({ BRIDGE_AUTH_PROFILE: 'production' })

    const response = await fetch(`http://127.0.0.1:${bridge.port}/api/sessions`)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'Unauthorized' })
    expect(await waitFor(() => bridge.logs.stdout.includes('Auth profile: production · fail-closed'))).toBe(true)
    expect(bridge.logs.stdout).toContain('Auth profile: production · fail-closed')
  })
})

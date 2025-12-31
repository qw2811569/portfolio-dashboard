// @ts-check

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const hookPath = path.join(repoRoot, 'scripts', 'claude-code-hook.sh')
const coordinatePath = path.join(repoRoot, 'scripts', 'claude-coordinate.mjs')

async function waitFor(predicate, { timeoutMs = 4000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}

function startMockBridge({ token }) {
  const requests = []
  const server = http.createServer((req, res) => {
    let rawBody = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { rawBody += chunk })
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization,
        body: JSON.parse(rawBody || '{}'),
      })
      const ok = req.headers.authorization === `Bearer ${token}`
      res.writeHead(ok ? 200 : 401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(ok ? { ok: true } : { error: 'Unauthorized' }))
    })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        requests,
        url: `http://127.0.0.1:${port}/agent-bridge`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

function runHook({ args, event, envFile, spawnImpl = spawn }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl('bash', [hookPath, ...args], {
      cwd: repoRoot,
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        AGENT_BRIDGE_ENV_FILE: envFile,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(JSON.stringify(event))
  })
}

describe('Claude Code hook heartbeat', () => {
  let tmpRoot
  let publisherRepo
  let fixtureRepo
  let bridge

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hook-test-'))
    publisherRepo = path.join(tmpRoot, 'publisher')
    fixtureRepo = path.join(tmpRoot, 'repo')
    fs.mkdirSync(publisherRepo)
    execFileSync('git', ['init', '--initial-branch=main'], { cwd: publisherRepo, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'tests@example.test'], { cwd: publisherRepo })
    execFileSync('git', ['config', 'user.name', 'Hook Tests'], { cwd: publisherRepo })
    fs.writeFileSync(path.join(publisherRepo, 'README.md'), 'fixture\n')
    execFileSync('git', ['add', 'README.md'], { cwd: publisherRepo })
    execFileSync('git', ['commit', '-m', 'fixture'], { cwd: publisherRepo, stdio: 'ignore' })
    execFileSync('git', ['worktree', 'add', '-b', 'feature/hook-peer', fixtureRepo], { cwd: publisherRepo, stdio: 'ignore' })
    bridge = null
  })

  afterEach(async () => {
    if (bridge) await bridge.close()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function writeEnvFile(token) {
    bridge = await startMockBridge({ token })
    const envFile = path.join(tmpRoot, '.env.local')
    fs.writeFileSync(envFile, [
      `AGENT_BRIDGE_REMOTE_URL='${bridge.url}'`,
      `AGENT_BRIDGE_REMOTE_TOKEN='${token}'`,
      '',
    ].join('\n'))
    return envFile
  }

  it('posts a prompt heartbeat using single-quoted .env.local bridge settings', async () => {
    const token = 'test-token-0123456789abcdef0123456789'
    const envFile = await writeEnvFile(token)

    const result = await runHook({
      args: ['prompt'],
      envFile,
      event: {
        hook_event_name: 'UserPromptSubmit',
        session_id: 'heartbeat-session',
        cwd: fixtureRepo,
        prompt: 'Implement C-lite heartbeat',
      },
    })

    expect(result.code).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
    expect(await waitFor(() => bridge.requests.length === 1)).toBe(true)

    const request = bridge.requests[0]
    expect(request.method).toBe('POST')
    expect(request.url).toBe('/agent-bridge/api/local-status')
    expect(request.authorization).toBe(`Bearer ${token}`)
    expect(request.body).toMatchObject({
      agent: 'Claude-Code',
      status: 'starting',
      message: 'Prompt: Implement C-lite heartbeat',
    })
    expect(typeof request.body.timestamp).toBe('number')
    expect(typeof request.body.host).toBe('string')
  })

  it('redacts secrets from tool summaries before posting local status', async () => {
    const token = 'test-token-fedcba9876543210fedcba9876543210'
    const rawSecret = 'abcdef0123456789abcdef0123456789abcdef'
    const envFile = await writeEnvFile(token)

    const result = await runHook({
      args: ['pre', 'Bash'],
      envFile,
      event: {
        hook_event_name: 'PreToolUse',
        session_id: 'secret-session',
        cwd: fixtureRepo,
        tool_name: 'Bash',
        tool_input: {
          command: `curl -H "Authorization: Bearer ${rawSecret}" https://example.test`,
        },
      },
    })

    expect(result.code).toBe(0)
    expect(await waitFor(() => bridge.requests.length === 1)).toBe(true)

    const payload = bridge.requests[0].body
    expect(payload.status).toBe('received')
    expect(payload.message).toContain('Bearer <REDACTED>')
    expect(payload.message).not.toContain(rawSecret)
    expect(payload.message.length).toBeLessThanOrEqual(200)
  })

  it('injects a new targeted message once even when heartbeat credentials are unavailable', async () => {
    const rawSecret = 'abcdef0123456789abcdef0123456789abcdef'
    const publish = spawnSync(process.execPath, [
      coordinatePath,
      'publish',
      '--target', 'session:hook-session-A',
      '--kind', 'decision',
      '--ttl', '8h',
      '--summary', `Proceed with Bearer ${rawSecret}`,
      '--evidence', 'user authorization',
    ], { cwd: publisherRepo, encoding: 'utf8' })
    expect(publish.status).toBe(0)

    const event = {
      hook_event_name: 'UserPromptSubmit',
      session_id: 'hook-session-A',
      cwd: fixtureRepo,
      prompt: 'continue',
    }
    const envFile = path.join(tmpRoot, 'missing.env')
    const first = await runHook({ args: ['prompt'], envFile, event })
    expect(first.code).toBe(0)
    expect(first.stderr).toBe('')
    expect(first.stdout).toContain('peer coordination')
    expect(first.stdout).toContain('Bearer <REDACTED>')
    expect(first.stdout).not.toContain(rawSecret)

    const second = await runHook({ args: ['prompt'], envFile, event })
    expect(second.code).toBe(0)
    expect(second.stderr).toBe('')
    expect(second.stdout).toBe('')
  })
})

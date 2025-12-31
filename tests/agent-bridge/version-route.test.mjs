// @ts-check
/**
 * HTTP route integration test for /api/version (audit #3 PR #295 R2).
 *
 * Codex R1 review (D3): unit tests of helpers are not enough for 10/10
 * mutual QA — need a CI-enforced test that the route actually serves
 * a real HTTP response with the documented JSON shape.
 *
 * Pattern matches `tests/agent-bridge/crash-boundary.test.mjs` (PR #294):
 * import the exported `server`, listen on port 0, hit it, then close.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  handleUncaughtException,
  handleUnhandledRejection,
  server as bridgeServer,
} from '../../agent-bridge-standalone/server.mjs'

function waitForServerListen() {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      bridgeServer.off('listening', onListening)
      reject(error)
    }
    const onListening = () => {
      bridgeServer.off('error', onError)
      const address = bridgeServer.address()
      if (!address || typeof address !== 'object') {
        reject(new Error('bridge server did not expose a TCP address'))
        return
      }
      resolve(address.port)
    }
    bridgeServer.once('error', onError)
    bridgeServer.once('listening', onListening)
    bridgeServer.listen(0, '127.0.0.1')
  })
}

function closeBridgeServer() {
  return new Promise((resolve, reject) => {
    if (!bridgeServer.listening) {
      resolve()
      return
    }
    bridgeServer.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

describe('/api/version route (audit #3)', () => {
  let consoleLogSpy
  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(async () => {
    if (bridgeServer.listening) bridgeServer.closeAllConnections()
    await closeBridgeServer()
    consoleLogSpy.mockRestore()
  })
  afterAll(() => {
    process.off('uncaughtException', handleUncaughtException)
    process.off('unhandledRejection', handleUnhandledRejection)
  })

  it('GET /api/version returns 200 with the documented JSON shape', async () => {
    const port = await waitForServerListen()

    const response = await fetch(`http://127.0.0.1:${port}/api/version`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('application/json')

    const payload = await response.json()
    // Required keys per buildVersionSnapshot contract
    expect(payload).toHaveProperty('gitSha')
    expect(payload).toHaveProperty('serverMtime')
    expect(payload).toHaveProperty('dashboardSha')
    expect(payload).toHaveProperty('dashboardMtime')
    expect(payload).toHaveProperty('workspaceRoot')
    expect(payload).toHaveProperty('nodeVersion')
    expect(payload).toHaveProperty('processStartedAt')
    expect(payload).toHaveProperty('snapshotAt')
    // Types
    expect(typeof payload.gitSha).toBe('string')
    expect(typeof payload.workspaceRoot).toBe('string')
    expect(payload.nodeVersion).toMatch(/^v\d+\./)
    // Timestamps look like ISO 8601 (or null for missing files)
    if (payload.serverMtime) expect(payload.serverMtime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    if (payload.dashboardMtime) expect(payload.dashboardMtime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(payload.processStartedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(payload.snapshotAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('GET /api/version is unauthenticated (no Bearer / cookie required)', async () => {
    const port = await waitForServerListen()
    // No Authorization header, no cookie
    const response = await fetch(`http://127.0.0.1:${port}/api/version`)
    expect(response.status).toBe(200)
  })

  it('POST /api/version is not a valid method (route gated by isReadMethod)', async () => {
    const port = await waitForServerListen()
    const response = await fetch(`http://127.0.0.1:${port}/api/version`, { method: 'POST' })
    // Other handlers won't match POST /api/version → fall through to 404
    expect(response.status).toBe(404)
  })
})

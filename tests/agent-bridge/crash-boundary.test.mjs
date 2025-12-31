// @ts-check
/**
 * Crash-boundary regression for Codex audit item #2.
 *
 * The throwing route is forced with a self-referential dashboard symlink:
 * serveDashboardStaticFile() awaits fs.stat(), receives ELOOP, and rethrows.
 * That exercises the real createServer() top-level catch without adding a
 * production-only test route or starting the full boot path that rewrites tasks.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const STATIC_MODULE = '../../agent-bridge-standalone/server/static-files.mjs'
let bridgeServer
let handleUncaughtException
let handleUnhandledRejection

describe('agent bridge dashboard root', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('DEPLOY_ENV_DIR', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('uses the original standalone dashboard when the override is unset', async () => {
    vi.stubEnv('AGENT_BRIDGE_DASHBOARD_DIR', '')
    delete process.env.AGENT_BRIDGE_DASHBOARD_DIR
    const { dashboardDir, dashboardPath, dashboardLoginPath } = await import(STATIC_MODULE)
    const originalRoot = path.join(repoRoot, 'agent-bridge-standalone', 'dashboard')
    expect(dashboardDir).toBe(originalRoot)
    expect(dashboardPath).toBe(path.join(originalRoot, 'index.html'))
    expect(dashboardLoginPath).toBe(path.join(originalRoot, 'login.html'))
  })

  it('rejects a relative dashboard root instead of silently serving another directory', async () => {
    vi.stubEnv('AGENT_BRIDGE_DASHBOARD_DIR', 'relative-dashboard')
    await expect(import(STATIC_MODULE)).rejects.toThrow('AGENT_BRIDGE_DASHBOARD_DIR must be an absolute path')
  })
})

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

function sendRawTcp(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(payload)
    })
    let data = ''
    const timeout = setTimeout(() => {
      socket.destroy()
      reject(new Error('timed out waiting for raw TCP response'))
    }, 2000)
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => { data += chunk })
    socket.on('error', (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    socket.on('close', () => {
      clearTimeout(timeout)
      resolve(data)
    })
  })
}

describe('agent bridge crash boundary', () => {
  let consoleLogSpy
  let crashFilePath
  let dashboardDir
  let staticFiles

  beforeAll(async () => {
    dashboardDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-bridge-crash-boundary-'))
    fs.writeFileSync(path.join(dashboardDir, 'index.html'), '<html>isolated dashboard</html>')
    fs.writeFileSync(path.join(dashboardDir, 'login.html'), '<html>isolated login</html>')
    vi.stubEnv('DEPLOY_ENV_DIR', '')
    vi.stubEnv('AGENT_BRIDGE_DASHBOARD_DIR', dashboardDir)
    vi.resetModules()
    // Import the real server only after its static root has been isolated.
    ;({ handleUncaughtException, handleUnhandledRejection, server: bridgeServer } = await import('../../agent-bridge-standalone/server.mjs'))
    staticFiles = await import(STATIC_MODULE)
  })

  beforeEach(() => {
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    crashFilePath = ''
  })

  afterEach(async () => {
    if (bridgeServer.listening) bridgeServer.closeAllConnections()
    await closeBridgeServer()
    if (crashFilePath) fs.rmSync(crashFilePath, { force: true })
    consoleLogSpy.mockRestore()
  })

  afterAll(() => {
    process.off('uncaughtException', handleUncaughtException)
    process.off('unhandledRejection', handleUnhandledRejection)
    fs.rmSync(dashboardDir, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('points the real server static module and both HTML paths at the temp root', async () => {
    expect(staticFiles.dashboardDir).toBe(dashboardDir)
    expect(staticFiles.dashboardPath).toBe(path.join(dashboardDir, 'index.html'))
    expect(staticFiles.dashboardLoginPath).toBe(path.join(dashboardDir, 'login.html'))
    const port = await waitForServerListen()
    for (const route of ['/', '/dashboard/index.html']) {
      expect(await (await fetch(`http://127.0.0.1:${port}${route}`)).text()).toBe('<html>isolated dashboard</html>')
    }
    for (const route of ['/login.html', '/dashboard/login.html']) {
      expect(await (await fetch(`http://127.0.0.1:${port}${route}`)).text()).toBe('<html>isolated login</html>')
    }
  })

  it('keeps the static path boundary under the injected root', () => {
    expect(staticFiles.resolveDashboardStaticFile('/dashboard/example.js')).toBe(path.join(dashboardDir, 'example.js'))
    // The existing resolver remaps parent segments inside the root rather than
    // rejecting every traversal spelling; none may resolve to the sibling file.
    for (const route of ['/dashboard/../../escape.js', '/dashboard//../../escape.js', '/assets//../../escape.js']) {
      expect(staticFiles.resolveDashboardStaticFile(route)).toBe(path.join(dashboardDir, 'escape.js'))
      expect(staticFiles.resolveDashboardStaticFile(route)).not.toBe(path.resolve(dashboardDir, '..', 'escape.js'))
    }
    expect(staticFiles.resolveDashboardStaticFile('/../escape.js')).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('returns a generic 500 for an uncaught route error and keeps serving requests', async () => {
    // ELOOP symlink trick requires POSIX. On Windows, symlink creation
    // requires elevated permissions and behavior differs.
    const crashFileName = `crash-boundary-${process.pid}-${Date.now()}.js`
    crashFilePath = path.join(dashboardDir, crashFileName)
    fs.symlinkSync(crashFileName, crashFilePath)
    const port = await waitForServerListen()

    const response = await fetch(`http://127.0.0.1:${port}/${crashFileName}`)
    const payload = await response.json()

    expect(response.status).toBe(500)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(payload).toEqual({ ok: false, error: 'internal_error' })

    const health = await fetch(`http://127.0.0.1:${port}/api/health`)
    expect(health.status).toBe(200)
    expect(await health.json()).toMatchObject({ ok: true })

    const logOutput = consoleLogSpy.mock.calls.flat().join('\n')
    expect(logOutput).toContain('[http handler] uncaught:')
    expect(logOutput).toContain('ELOOP')
    expect(logOutput).toContain(crashFileName)
    expect(JSON.stringify(payload)).not.toContain('ELOOP')
  })

  it('uncaughtException and unhandledRejection handlers log without exiting', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit should not be called')
    })

    expect(process.listeners('uncaughtException')).toContain(handleUncaughtException)
    expect(process.listeners('unhandledRejection')).toContain(handleUnhandledRejection)

    handleUncaughtException(new Error('uncaught-crash-boundary-test'))
    handleUnhandledRejection(new Error('rejection-crash-boundary-test'))

    expect(exitSpy).not.toHaveBeenCalled()
    const logOutput = consoleLogSpy.mock.calls.flat().join('\n')
    expect(logOutput).toContain('[FATAL uncaughtException]')
    expect(logOutput).toContain('uncaught-crash-boundary-test')
    expect(logOutput).toContain('[unhandledRejection]')
    expect(logOutput).toContain('rejection-crash-boundary-test')

    exitSpy.mockRestore()
  })

  it('clientError responds with 400 and closes the socket', async () => {
    const port = await waitForServerListen()

    const rawResponse = await sendRawTcp(port, 'GET / HTTP/1.1\r\nBroken-Header\r\n\r\n')

    expect(rawResponse).toBe('HTTP/1.1 400 Bad Request\r\n\r\n')
    expect(consoleLogSpy.mock.calls.flat().join('\n')).toContain('[clientError]')
  })
})

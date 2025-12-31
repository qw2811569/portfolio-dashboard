#!/usr/bin/env node
// @ts-check
/**
 * Agent Bridge — Standalone Server
 *
 * Slim lifecycle entrypoint. HTTP routes, WebSocket routes, auth, task store,
 * wake jobs, static dashboard serving, and shared state live under ./server/.
 */

import http from 'node:http'
import {
  AUTH_PROFILE,
  AUTH_TOKEN,
  AUTH_TOKEN_PREVIEW,
  DASHBOARD_PIN,
  HARD_GATES_ENABLED,
  HOST,
  IS_MAIN_MODULE,
  PORT,
  VALID_TOKENS,
  WORKSPACE_ROOT,
} from './server/config.mjs'
import {
  formatErrorForLog,
  handleUncaughtException,
  handleUnhandledRejection,
  log,
  registerProcessErrorHandlers,
} from './server/logging.mjs'
import { handleHttp } from './server/http-routes.mjs'
import { attachWsRoutes } from './server/ws-routes.mjs'
import { loadLocalActivity, registerShutdownFlush } from './server/local-activity.mjs'
import { getTaskArchiveScheduler, loadTasks, normalizeTask } from './server/task-store.mjs'
import { tasks } from './server/state.mjs'
import { assertSupportedProcessTopology } from './server/process-topology.mjs'

export {
  handleHttp,
  handleUncaughtException,
  handleUnhandledRejection,
  normalizeTask,
}

registerProcessErrorHandlers()

export function handleHttpBoundaryError(error, res) {
  log(`[http handler] uncaught: ${formatErrorForLog(error)}`)
  if (!res.headersSent) {
    try {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: 'internal_error' }))
    } catch {}
    return
  }
  try { res.end() } catch {}
}

export function handleServerError(error) {
  log(`[server error] ${formatErrorForLog(error)}`)
}

export function handleClientError(error, socket) {
  log(`[clientError] ${error?.message || error}`)
  try {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
  } catch {}
}

/**
 * Exported for tests only. Do not mutate from production code —
 * tests need access to call `server.listen(0, '127.0.0.1')` for
 * port-random binding.
 */
export const server = http.createServer((req, res) => {
  handleHttp(req, res).catch((error) => {
    handleHttpBoundaryError(error, res)
  })
})

server.on('error', handleServerError)
server.on('clientError', handleClientError)

const wss = attachWsRoutes(server)

export async function startServer() {
  // #907: the auth limiters are process-memory; refuse a multi-worker topology before any
  // listener or persisted state is touched (throws → main-module top-level await exits 1).
  assertSupportedProcessTopology()
  loadTasks()
  getTaskArchiveScheduler().start()
  registerShutdownFlush('SIGINT')
  registerShutdownFlush('SIGTERM')
  await loadLocalActivity()
  server.listen(PORT, HOST, () => {
    log(`Agent Bridge standalone server running on ${HOST}:${PORT}`)
    log(`Dashboard: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`)
    log(`Workspace: ${WORKSPACE_ROOT}`)
    log(`Auth profile: ${AUTH_PROFILE} · ${AUTH_PROFILE === 'production' ? 'fail-closed' : 'disabled-token fallback'}`)
    if (!VALID_TOKENS.size) {
      if (AUTH_PROFILE === 'development') log('Auth: DISABLED (set BRIDGE_AUTH_TOKEN and optionally BRIDGE_AUTH_TOKEN_PREVIEW)')
      else log('Auth: no bridge tokens configured; protected routes require a valid token')
    } else {
      log(`Auth: enabled (${Array.from([
        AUTH_TOKEN ? 'prod' : null,
        AUTH_TOKEN_PREVIEW ? 'preview' : null,
      ]).filter(Boolean).join(' + ')})`)
    }
    log(`Dashboard PIN auth: ${DASHBOARD_PIN ? 'ON' : 'off'}`)
    log(`Hard gates: ${HARD_GATES_ENABLED ? 'ON' : 'off'}`)
    log(`Tasks loaded: ${tasks.size}`)
  })
}

export function stop() {
  return new Promise((resolve, reject) => {
    wss.close(() => {
      if (!server.listening) {
        resolve()
        return
      }
      server.close((error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  })
}

if (IS_MAIN_MODULE) {
  try {
    await startServer()
  } catch (error) {
    // #907: a refused start must reach PM2 as a failed process, not as a logged
    // uncaughtException on a process that then idles out at exit code 0.
    log(`[FATAL startServer] ${error?.code ? `${error.code}: ` : ''}${error?.message || error}`)
    process.exit(1)
  }
}

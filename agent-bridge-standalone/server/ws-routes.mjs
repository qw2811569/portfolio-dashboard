// @ts-check

import path from 'node:path'
import { WebSocketServer } from 'ws'
import { DASHBOARD_PIN, WORKSPACE_ROOT } from './config.mjs'
import {
  PROTECTED_WS_MESSAGE_TYPES,
  getWsAuthKinds,
  hasWsAuth,
  logAuthUsage,
  recordBridgeAuthFailure,
  requireWsTier,
  resetBridgeAuthFailures,
  wsMessageTier,
} from './auth.mjs'
import { dispatcher } from './dispatcher.mjs'
import {
  createSession,
  sendToSession,
  serializeSession,
} from './sessions.mjs'
import { sessions, tasks, wsClients } from './state.mjs'
import {
  applyConsensusReview,
  broadcastTasksSnapshot,
  completeTask,
  dispatchTask,
  loadTasks,
  reconcileTaskAssignments,
  sanitize,
  serializeTask,
  serializeTaskPublic,
  upsertTask,
} from './task-store.mjs'
import { log } from './logging.mjs'

export function attachWsRoutes(server) {
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws, req) => {
    const { bridgeTokenKind } = getWsAuthKinds(req)
    ws.authTokenKind = hasWsAuth(req)
    if (bridgeTokenKind && bridgeTokenKind !== 'disabled') resetBridgeAuthFailures(req)
    if (DASHBOARD_PIN && !ws.authTokenKind) {
      const failure = recordBridgeAuthFailure(req)
      const limited = !failure.ok
      ws.send(JSON.stringify({
        type: 'error',
        error: limited
          ? 'too many failed authentication attempts'
          : 'unauthorized · re-login with PIN',
        code: limited ? 'rate_limited' : 'dashboard_auth_required',
        ...(limited ? { retryAfterSeconds: failure.retryAfterSeconds } : {}),
      }))
      ws.close(limited ? 4429 : 4401, limited ? 'rate limited' : 'unauthorized')
      return
    }
    wsClients.add(ws)
    log(`Client connected (total: ${wsClients.size})`)

    ws.send(JSON.stringify({
      type: 'snapshot',
      sessions: ws.authTokenKind ? Array.from(sessions.values()).map(serializeSession) : [],
      workspace: path.basename(WORKSPACE_ROOT),
    }))
    ws.send(JSON.stringify({
      type: 'tasks:snapshot',
      tasks: ws.authTokenKind
        ? Array.from(tasks.values()).map(serializeTask)
        : Array.from(tasks.values()).map(serializeTaskPublic),
    }))
    if (ws.authTokenKind) {
      logAuthUsage('ws', 'connect', ws.authTokenKind)
      ws.send(JSON.stringify({
        type: 'worker:dispatches',
        dispatches: dispatcher.listDispatches(),
      }))
    }

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString())
        const wsTokenKind = hasWsAuth(req, msg)
        if (PROTECTED_WS_MESSAGE_TYPES.has(msg.type) && !wsTokenKind) {
          ws.send(JSON.stringify({ type: 'error', error: 'Unauthorized', requestType: msg.type }))
          return
        }
        const actionTier = wsMessageTier(msg.type)
        if (actionTier !== 'observe' && !requireWsTier(ws, req, msg, actionTier)) return
        if (PROTECTED_WS_MESSAGE_TYPES.has(msg.type)) logAuthUsage('ws', msg.type, wsTokenKind)
        switch (msg.type) {
          case 'send': {
            const ok = sendToSession(msg.sessionId, msg.text)
            ws.send(JSON.stringify({ type: 'send:ack', ok, sessionId: msg.sessionId })); break
          }
          case 'terminal:create': {
            const s = createSession(msg.name || 'agent', msg.command || '/bin/bash', msg.args || [])
            ws.send(JSON.stringify({ type: 'terminal:created', name: s.terminalName, sessionId: s.id })); break
          }
          case 'session:history': {
            const s = sessions.get(msg.sessionId)
            if (s) ws.send(JSON.stringify({ type: 'session:history', sessionId: msg.sessionId, lines: s.buffer }))
            break
          }
          case 'task:list': broadcastTasksSnapshot(); break
          case 'task:create': { const t = upsertTask(sanitize(msg.task ?? msg)); ws.send(JSON.stringify({ type: 'task:created:ack', task: serializeTask(t) })); break }
          case 'task:update': { const t = upsertTask(sanitize(msg.task ?? msg)); ws.send(JSON.stringify({ type: 'task:updated:ack', task: serializeTask(t) })); break }
          case 'task:dispatch': { const r = dispatchTask(msg.taskId, msg.sessionId); ws.send(JSON.stringify({ type: 'task:dispatch:ack', ...r })); break }
          case 'task:complete': { const r = completeTask(msg.taskId, msg.task ?? msg); ws.send(JSON.stringify({ type: 'task:complete:ack', ...r })); break }
          case 'task:consensus': { const r = applyConsensusReview(msg.taskId, msg.review ?? msg); ws.send(JSON.stringify({ type: 'task:consensus:ack', ...r })); break }
          case 'task:sync': loadTasks(); reconcileTaskAssignments(); broadcastTasksSnapshot(); break
          case 'worker:dispatch': {
            const r = await dispatcher.dispatch(msg.dispatch ?? msg)
            ws.send(JSON.stringify({ type: 'worker:dispatch:ack', ...r }))
            break
          }
          case 'ping': ws.send(JSON.stringify({ type: 'pong' })); break
        }
      } catch { log('Invalid WS message') }
    })

    ws.on('close', () => {
      wsClients.delete(ws)
      log(`Client disconnected (total: ${wsClients.size})`)
    })
  })
  return wss
}

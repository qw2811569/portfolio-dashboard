// @ts-check

import fs from 'node:fs'
import path from 'node:path'
import {
  appendPendingDecisionAnswer,
  listPendingDecisions,
} from '../../api/_lib/pending-decisions-store.js'
import { addSilentDropMute } from '../../api/_lib/silent-drop-mute-store.js'
import { buildRetentionStatus } from '../lib/retention.mjs'
import { buildVersionSnapshot } from '../lib/version-snapshot.mjs'
import {
  buildDashboardCookie,
  dashboardLoginLimiter,
  getLoginAttemptIdentity,
  hasDashboardAuth,
  hasValidAuth,
  isDashboardProtectedHttpRoute,
  isProtectedHttpRoute,
  issueDashboardToken,
  logAuthUsage,
  logDashboardLoginFailure,
  recordBridgeAuthFailure,
  requireTier,
  resetBridgeAuthFailures,
  writeBridgeAuthRateLimit,
  writeDashboardLoginRateLimit,
} from './auth.mjs'
import {
  DASHBOARD_PIN,
  DASHBOARD_TOKEN_TTL_MS,
  DISPATCH_DATA_ROOT,
  HARD_GATES_ENABLED,
  LOCAL_ACTIVITY_TTL_MS,
  MAX_BODY_BYTES,
  PROCESS_STARTED_AT,
  SERVER_ENTRY_FILE,
  STANDALONE_ROOT,
  WORKSPACE_ROOT,
} from './config.mjs'
import { buildPm2StatsSnapshot } from './pm2-stats.mjs'
import {
  buildDashboardSnapshot,
  buildOpsSnapshot,
  computeAgentBreakdown,
  readPendingPush,
  readRecentCommits,
  readTaskSummary,
  readTodayCommits,
} from './dashboard-snapshot.mjs'
import { analystReportsWorker, dispatcher } from './dispatcher.mjs'
import {
  recordLocalActivity,
  serializeLocalActivity,
} from './local-activity.mjs'
import {
  createSession,
  sendToSession,
  serializeSession,
} from './sessions.mjs'
import { sessions, tasks, wsClients } from './state.mjs'
import {
  dashboardFallbackHtml,
  dashboardLoginFallbackHtml,
  dashboardLoginPath,
  dashboardPath,
  readDashboardHtml,
  serveDashboardStaticFile,
} from './static-files.mjs'
import {
  applyConsensusReview,
  broadcastTasksSnapshot,
  completeTask,
  dispatchTask,
  loadTasks,
  normalizeTask,
  parseStatus,
  reconcileTaskAssignments,
  requireCompletionEvidence,
  requireConsensusApproved,
  sanitize,
  serializeTask,
  upsertTask,
} from './task-store.mjs'
import {
  buildWakePrompt,
  readWakeLog,
  startWakeJob,
} from './wake.mjs'
import { log } from './logging.mjs'

export function readBody(req, res) {
  return new Promise((resolve) => {
    let done = false
    let received = 0
    const chunks = []

    const cleanup = () => {
      req.off('data', onData)
      req.off('end', onEnd)
      req.off('error', onError)
      req.off('aborted', onAborted)
    }
    const finish = (value) => {
      if (done) return
      done = true
      cleanup()
      resolve(value)
    }
    const rejectBody = (status, message, destroyReq = false) => {
      if (done) return
      const shouldDestroy = destroyReq && !req.destroyed
      if (!res.headersSent && !res.writableEnded) {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: message }), () => {
          if (shouldDestroy && !req.destroyed) req.destroy()
        })
      } else if (shouldDestroy) {
        req.destroy()
      }
      finish(null)
    }
    function onData(chunk) {
      received += chunk.length
      if (received > MAX_BODY_BYTES) {
        rejectBody(413, 'request body too large', true)
        return
      }
      chunks.push(Buffer.from(chunk))
    }
    function onEnd() {
      const body = Buffer.concat(chunks).toString('utf8')
      try { finish(JSON.parse(body)) } catch { finish({}) }
    }
    function onError() {
      rejectBody(400, 'invalid request body')
    }
    function onAborted() {
      finish(null)
    }

    const contentLength = Number(req.headers['content-length'])
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      rejectBody(413, 'request body too large', true)
      return
    }

    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
    req.on('aborted', onAborted)
  })
}

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function validateDispatchBody(body) {
  if (!isPlainObject(body)) {
    return { ok: false, status: 400, error: 'dispatch body must be a JSON object' }
  }
  if (body.taskId == null || body.taskId === '') {
    return { ok: true, body }
  }
  if (typeof body.taskId !== 'string') {
    return { ok: false, status: 400, error: 'taskId must be a string' }
  }
  const taskId = body.taskId.trim()
  if (taskId.length > 128 || !/^[A-Za-z0-9._-]+$/.test(taskId)) {
    return { ok: false, status: 400, error: 'taskId must be 1-128 chars using A-Z a-z 0-9 . _ -' }
  }
  return { ok: true, body: { ...body, taskId } }
}

export async function handleHttp(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  const url = new URL(req.url ?? '/', `http://127.0.0.1`)
  const p = url.pathname
  const isReadMethod = req.method === 'GET' || req.method === 'HEAD'

  if (
    (p === '/' || p === '/index.html' || p === '/dashboard' || p === '/dashboard/' || p === '/dashboard/index.html' || p === '/login.html' || p === '/dashboard/login.html')
    && isReadMethod
  ) {
    const html = (p === '/login.html' || p === '/dashboard/login.html')
      ? readDashboardHtml(dashboardLoginPath, dashboardLoginFallbackHtml)
      : readDashboardHtml(dashboardPath, dashboardFallbackHtml)
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    })
    res.end(html); return
  }
  if (isReadMethod && await serveDashboardStaticFile(p, res)) return

  if (p === '/dashboard/login' && req.method === 'POST') {
    const loginIdentity = getLoginAttemptIdentity({
      remoteAddress: req.socket?.remoteAddress,
      realIp: req.headers['x-real-ip'],
      forwardedFor: req.headers['x-forwarded-for'],
    })
    const lockout = dashboardLoginLimiter.isLocked(loginIdentity.key)
    if (!lockout.ok) {
      logDashboardLoginFailure(req, loginIdentity, 'rate_limited', lockout)
      writeDashboardLoginRateLimit(res, lockout)
      return
    }
    const loginBody = await readBody(req, res)
    if (loginBody == null) return
    const { pin } = loginBody
    if (!DASHBOARD_PIN) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'PIN not configured' })); return
    }
    if (String(pin ?? '').trim() !== DASHBOARD_PIN) {
      const failure = dashboardLoginLimiter.recordFailure(loginIdentity.key)
      logDashboardLoginFailure(req, loginIdentity, failure.ok ? 'bad_pin' : 'bad_pin_locked', failure)
      if (!failure.ok) {
        writeDashboardLoginRateLimit(res, failure)
        return
      }
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false })); return
    }
    dashboardLoginLimiter.reset(loginIdentity.key)
    const session = issueDashboardToken()
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': buildDashboardCookie(session.token, req),
    })
    res.end(JSON.stringify({
      ok: true,
      token: session.token,
      expiresInMs: DASHBOARD_TOKEN_TTL_MS,
      expiresAt: session.expiresAt,
    })); return
  }

  const requiresDashboardAuth = isDashboardProtectedHttpRoute(p, req.method)
  const requiresHttpAuth = isProtectedHttpRoute(p, req.method)
  const dashboardTokenKind = hasDashboardAuth(req)
  const bridgeTokenKind = hasValidAuth(req)
  const httpTokenKind = dashboardTokenKind
    || (requiresDashboardAuth
      ? (bridgeTokenKind && bridgeTokenKind !== 'disabled' ? bridgeTokenKind : null)
      : bridgeTokenKind)
  if (requiresDashboardAuth || requiresHttpAuth) {
    if (bridgeTokenKind && bridgeTokenKind !== 'disabled') {
      // A valid operator credential is the reset condition. Dashboard/PIN auth alone must not erase
      // failed bearer guesses, and a forged client IP must not lock a valid operator out.
      resetBridgeAuthFailures(req)
    } else if (!httpTokenKind) {
      // Answer the locking attempt itself with 429, matching the PIN route (:219-227) rather than
      // letting one extra guess through before the lock is observed.
      const failure = recordBridgeAuthFailure(req)
      if (!failure.ok) {
        writeBridgeAuthRateLimit(res, failure)
        return
      }
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        error: requiresDashboardAuth ? 'unauthorized · re-login with PIN' : 'Unauthorized',
      })); return
    }
  }
  if (requiresDashboardAuth || requiresHttpAuth) logAuthUsage('http', `${req.method} ${p}`, httpTokenKind)

  if (p === '/api/health' && isReadMethod) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, uptime: process.uptime() })); return
  }
  if (p === '/api/pm2-stats' && isReadMethod) {
    const payload = await buildPm2StatsSnapshot()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload)); return
  }
  if (p === '/api/version' && isReadMethod) {
    const payload = buildVersionSnapshot({
      repoRoot: WORKSPACE_ROOT,
      serverFile: SERVER_ENTRY_FILE,
      dashboardFile: dashboardPath,
      processStartedAt: PROCESS_STARTED_AT,
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload)); return
  }
  if (p === '/api/sessions' && isReadMethod) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(Array.from(sessions.values()).map(serializeSession))); return
  }
  if (p === '/api/dashboard-snapshot' && isReadMethod) {
    const snapshot = await buildDashboardSnapshot()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(snapshot)); return
  }
  if (p === '/api/ops-snapshot' && isReadMethod) {
    const snapshot = await buildOpsSnapshot({ force: url.searchParams.get('force') === '1' })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(snapshot)); return
  }
  if (p === '/api/pending-decisions' && isReadMethod) {
    const payload = await listPendingDecisions({
      includeHistory: url.searchParams.get('history') === '1',
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload)); return
  }
  if (p === '/api/status' && isReadMethod) {
    const localEntries = serializeLocalActivity()
    const [taskSummary, todayCommits, pendingPush, recentCommits] = await Promise.all([
      readTaskSummary(),
      readTodayCommits(),
      readPendingPush(),
      readRecentCommits(15),
    ])
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      uptime: process.uptime(),
      sessions: sessions.size,
      tasks: taskSummary,
      clients: wsClients.size, workspace: path.basename(WORKSPACE_ROOT),
      agentBreakdown: computeAgentBreakdown(localEntries),
      todayCommits,
      pendingPush,
      recentCommits,
      localActivity: localEntries,
      localActivityTtlMs: LOCAL_ACTIVITY_TTL_MS,
    })); return
  }
  if (p === '/api/retention-status' && isReadMethod) {
    const payload = buildRetentionStatus({
      dataRoot: DISPATCH_DATA_ROOT,
      dispatchCount: dispatcher.listDispatches().length,
      taskCount: tasks.size,
    })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(payload)); return
  }
  if (p === '/api/project' && isReadMethod) {
    const statusPath = path.join(STANDALONE_ROOT, 'project-status.json')
    try {
      const project = JSON.parse(fs.readFileSync(statusPath, 'utf-8'))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        ...project,
        hardGates: { enabled: HARD_GATES_ENABLED, envVar: 'AGENT_BRIDGE_HARD_GATES' },
      }))
    } catch { res.writeHead(404); res.end('{}') }
    return
  }
  if (p === '/api/tasks' && isReadMethod) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(Array.from(tasks.values()).map(serializeTask))); return
  }
  if (p === '/api/workers/dispatch' && isReadMethod) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(dispatcher.listDispatches())); return
  }
  const wakeLog = p.match(/^\/wake\/log\/([^/]+)$/)
  if (wakeLog && isReadMethod) {
    try {
      const result = await readWakeLog(decodeURIComponent(wakeLog[1]))
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...result }))
    } catch (error) {
      const status = error?.code === 'ENOENT' ? 404 : 400
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: status === 404 ? 'log not found' : error?.message || 'invalid wake log request' }))
    }
    return
  }
  const dispatchDetail = p.match(/^\/api\/workers\/dispatch\/([^/]+)$/)
  if (dispatchDetail && isReadMethod) {
    const run = dispatcher.getDispatch(decodeURIComponent(dispatchDetail[1]))
    res.writeHead(run ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(run || { error: 'Dispatch not found' })); return
  }
  const analystJob = p.match(/^\/internal\/analyst-reports\/([^/]+)$/)
  if (analystJob && isReadMethod) {
    const job = analystReportsWorker.get(decodeURIComponent(analystJob[1]))
    res.writeHead(job ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(job || { error: 'Job not found' })); return
  }

  if (p === '/internal/analyst-reports' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    const wait = url.searchParams.get('wait') === '1'
    try {
      const job = await analystReportsWorker.submit(body, { wait })
      res.writeHead(job.status === 'failed' ? 500 : wait ? 200 : 202, {
        'Content-Type': 'application/json',
      })
      res.end(JSON.stringify(job))
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: error?.message || 'invalid analyst-reports request' }))
    }
    return
  }
  if (p === '/api/send' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'ship', body)) return
    const { sessionId, text } = body
    const ok = sendToSession(sessionId, text)
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok, sessionId })); return
  }
  if (p === '/api/silent-drop-mute' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    // SECURITY (B1 #12): a mute suppresses alerting globally, so it is a mutation and must clear the
    // mutate tier — dashboard session AND a distinct bridge credential (lib/auth-tiers.mjs:186-214).
    // Every neighbouring write route already calls this; only this one was missed, so a PIN-only session
    // could write a global mute with no bridge credential at all.
    if (!requireTier(req, res, 'mutate', body)) return
    try {
      const result = await addSilentDropMute(body, {
        addedBy: `agent-bridge:${httpTokenKind || 'unknown'}`,
      })
      const snapshot = await buildOpsSnapshot({ force: true }).catch(() => null)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        ...result,
        sourceHealth: snapshot?.sourceHealth || null,
      })); return
    } catch (error) {
      const status = Number.isFinite(Number(error?.status)) ? Number(error.status) : 400
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        ok: false,
        error: error?.message || 'silent-drop-mute-failed',
      })); return
    }
  }
  if (p === '/api/terminal/create' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'ship', body)) return
    const { name, command, args } = body
    const session = createSession(name || 'agent', command || '/bin/bash', args || [])
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, sessionId: session.id, name: session.terminalName })); return
  }
  if (p === '/api/tasks' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'mutate', body)) return
    const t = upsertTask(sanitize(body))
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, task: serializeTask(t) })); return
  }
  if (p === '/api/local-status' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    const { agent, status, message, timestamp, host } = body
    if (!agent) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Missing agent field' })); return
    }
    recordLocalActivity({
      agent,
      status: status || 'unknown',
      message: message || '',
      timestamp: timestamp || Date.now(),
      host: host || 'unknown',
    })
    log(`Local status update: ${agent} → ${status}`)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, agent })); return
  }
  if (p === '/api/tasks/sync' && req.method === 'POST') {
    if (!requireTier(req, res, 'mutate')) return
    loadTasks(); reconcileTaskAssignments(); broadcastTasksSnapshot()
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, tasks: Array.from(tasks.values()).map(serializeTask) })); return
  }
  if (p === '/api/workers/dispatch' && req.method === 'POST') {
    try {
      const body = await readBody(req, res)
      if (body == null) return
      if (!requireTier(req, res, 'mutate', body)) return
      const validation = validateDispatchBody(body)
      if (!validation.ok) {
        res.writeHead(validation.status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: validation.error })); return
      }
      const result = await dispatcher.dispatch(validation.body)
      res.writeHead(result.ok ? 202 : 400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(result)); return
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: error?.message || 'dispatch failed' })); return
    }
  }
  if (p === '/wake' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    // Wake launches an unattended CLI with bypass/auto-approve permissions and the bridge process
    // environment. A dashboard PIN proves only observe access; starting this capability requires the
    // same distinct operator credential as every other mutate-tier action.
    if (!requireTier(req, res, 'mutate', body)) return
    const { mode, prompt } = buildWakePrompt(body)
    if (!prompt) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'empty prompt' })); return
    }
    try {
      const result = await startWakeJob({ mode, prompt })
      res.writeHead(202, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        ok: true,
        mode,
        cli: result.cliKind,
        logPath: result.logPath,
        hint: '訊息已送 VM LLM CLI；可在 dashboard 的 Layer 2 panel 追蹤 log。',
      }))
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: error?.message || 'wake launch failed' }))
    }
    return
  }
  const pendingDecisionAnswer = p.match(/^\/api\/pending-decisions\/([^/]+)\/answer$/)
  if (pendingDecisionAnswer && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    try {
      const answerBody = {
        ...body,
        answeredBy: String(body?.answeredBy || '').trim() || 'dashboard',
      }
      const decision = await appendPendingDecisionAnswer(
        decodeURIComponent(pendingDecisionAnswer[1]),
        answerBody,
      )
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, decision })); return
    } catch (error) {
      const message = error?.message || 'Failed to answer pending decision'
      const statusCode = message === 'Decision not found' ? 404 : 400
      res.writeHead(statusCode, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: message })); return
    }
  }

  const dispatch = p.match(/^\/api\/tasks\/([^/]+)\/dispatch$/)
  if (dispatch && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'mutate', body)) return
    const result = dispatchTask(decodeURIComponent(dispatch[1]), body.sessionId)
    res.writeHead(result.ok ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result)); return
  }
  const complete = p.match(/^\/api\/tasks\/([^/]+)\/complete$/)
  if (complete && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'mutate', body)) return
    const result = completeTask(decodeURIComponent(complete[1]), body)
    const sc = result.ok ? 200 : result.error?.includes('consensus') ? 409 : 400
    res.writeHead(sc, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result)); return
  }
  const consensus = p.match(/^\/api\/tasks\/([^/]+)\/consensus$/)
  if (consensus && req.method === 'POST') {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'mutate', body)) return
    const result = applyConsensusReview(decodeURIComponent(consensus[1]), body)
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(result)); return
  }
  const taskPatch = p.match(/^\/api\/tasks\/([^/]+)$/)
  if (taskPatch && (req.method === 'PATCH' || req.method === 'POST')) {
    const body = await readBody(req, res)
    if (body == null) return
    if (!requireTier(req, res, 'mutate', body)) return
    const taskId = decodeURIComponent(taskPatch[1])
    const s = sanitize(body)
    if (HARD_GATES_ENABLED && parseStatus(body.status) === 'completed') {
      const next = normalizeTask({ ...s, id: taskId }, tasks.get(taskId))
      const er = requireCompletionEvidence(next); if (!er.ok) { res.writeHead(400, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(er)); return }
      const cr = requireConsensusApproved(next); if (!cr.ok) { res.writeHead(409, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(cr)); return }
    }
    const t = upsertTask({ ...s, id: taskId })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, task: serializeTask(t) })); return
  }

  res.writeHead(404); res.end('Not found')
}

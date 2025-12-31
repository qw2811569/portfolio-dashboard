// @ts-check

import { spawn } from 'node:child_process'
import {
  PM2_PROCESS_NAMES,
  PM2_SERVICE_HEALTH_TIMEOUT_MS,
  PM2_STATS_TIMEOUT_MS,
} from './config.mjs'

export function runCaptured(command, args, { timeoutMs = PM2_STATS_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      reject(new Error(`${command} ${args.join(' ')} timed out`))
    }, timeoutMs)

    child.stdout?.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) return resolve({ stdout, stderr, code })
      reject(new Error(stderr.trim() || `${command} ${args.join(' ')} failed (${code})`))
    })
  })
}

export function pm2CommandCandidates() {
  return [
    process.env.PM2_BIN,
    '/home/chenkuichen/.npm-global/bin/pm2',
    '/usr/local/bin/pm2',
    'pm2',
  ].filter(Boolean)
}

export async function readPm2Jlist() {
  let lastError = null
  for (const command of pm2CommandCandidates()) {
    try {
      const result = await runCaptured(command, ['jlist'])
      return JSON.parse(result.stdout || '[]')
    } catch (error) {
      lastError = error
      if (error?.code && error.code !== 'ENOENT') break
    }
  }
  throw lastError || new Error('pm2 jlist failed')
}

export function normalizePm2Process(app, now = Date.now()) {
  const pmUptime = Number(app?.pm2_env?.pm_uptime)
  const memory = Number(app?.monit?.memory)
  return {
    name: app?.name || null,
    status: app?.pm2_env?.status || null,
    uptimeSeconds:
      Number.isFinite(pmUptime) && pmUptime > 0 ? Math.max(0, Math.round((now - pmUptime) / 1000)) : null,
    memoryMB: Number.isFinite(memory) ? Math.round((memory / 1024 / 1024) * 10) / 10 : null,
    restarts: Number(app?.pm2_env?.restart_time || 0),
    lastRestartAt:
      Number.isFinite(pmUptime) && pmUptime > 0 ? new Date(pmUptime).toISOString() : null,
  }
}

export async function readLocalHealth(url, { id, label }) {
  const controller = new AbortController()
  const startedAt = Date.now()
  const timer = setTimeout(() => controller.abort(), PM2_SERVICE_HEALTH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { accept: 'application/json' },
    })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    const uptimeSeconds = Number(body?.uptime)
    const ok = Boolean(response.ok) && body?.ok !== false
    const status = ok ? 'healthy' : 'down'
    return {
      id,
      label,
      url,
      status,
      ok,
      httpStatus: response.status,
      responseTimeMs: Math.max(0, Date.now() - startedAt),
      uptimeSeconds: Number.isFinite(uptimeSeconds) ? uptimeSeconds : null,
      checkedAt: new Date().toISOString(),
    }
  } catch (error) {
    return {
      id,
      label,
      url,
      status: 'down',
      ok: false,
      httpStatus: null,
      responseTimeMs: null,
      uptimeSeconds: null,
      checkedAt: new Date().toISOString(),
      error: error?.message || String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function buildPm2StatsSnapshot() {
  const now = Date.now()
  let processes = []
  let pm2Error = null
  try {
    const list = await readPm2Jlist()
    processes = (Array.isArray(list) ? list : [])
      .filter((app) => PM2_PROCESS_NAMES.includes(String(app?.name || '')))
      .map((app) => normalizePm2Process(app, now))
  } catch (error) {
    pm2Error = error?.message || String(error)
  }

  const apiHealthUrl = process.env.JCV_API_HEALTH_URL || 'http://127.0.0.1:3000/healthz'
  const webhookHealthUrl =
    process.env.JCV_DEPLOY_WEBHOOK_HEALTH_URL ||
    `http://127.0.0.1:${Number(process.env.WEBHOOK_PORT || 3010)}/healthz`
  const serviceSettled = await Promise.allSettled([
    Promise.resolve({
      id: 'bridge',
      label: 'bridge',
      url: '/api/health',
      status: 'healthy',
      ok: true,
      httpStatus: 200,
      responseTimeMs: 0,
      uptimeSeconds: process.uptime(),
      checkedAt: new Date(now).toISOString(),
    }),
    readLocalHealth(apiHealthUrl, { id: 'jcv-api', label: 'jcv-api' }),
    readLocalHealth(webhookHealthUrl, { id: 'jcv-deploy-webhook', label: 'jcv-deploy-webhook' }),
  ])
  const serviceHealth = serviceSettled
    .filter((result) => result.status === 'fulfilled')
    .map((result) => result.value)

  return {
    ok: !pm2Error,
    updatedAt: new Date(now).toISOString(),
    pm2Error,
    processNames: PM2_PROCESS_NAMES,
    processes,
    serviceHealth,
  }
}

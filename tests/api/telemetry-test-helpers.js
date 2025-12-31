// @ts-check

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function createMockResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    ended: false,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value
    },
    getHeader(name) {
      return this.headers[String(name).toLowerCase()]
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      this.ended = true
      return this
    },
    end(payload = '') {
      this.body = payload
      this.ended = true
      return this
    },
  }
}

export function createDiagnostic(id, timestamp = '2026-06-01T00:00:00.000Z') {
  return {
    id,
    kind: 'error-boundary',
    timestamp,
    level: 'error',
    error: {
      name: 'Error',
      message: `diagnostic ${id}`,
      stack: `stack for ${id}`,
    },
    context: { route: 'dashboard' },
  }
}

export function createTelemetryBody(entries) {
  return {
    action: 'capture-diagnostics',
    data: {
      source: 'vitest',
      entries,
    },
  }
}

export function createTelemetryRequest({
  method = 'POST',
  query = {},
  body = createTelemetryBody([createDiagnostic('diag-1')]),
  host = 'dashboard.example.test',
  origin = 'https://dashboard.example.test',
  referer = '',
  authorization = '',
  ip = '203.0.113.10',
  headers = {},
} = {}) {
  const requestHeaders = {
    host,
    'user-agent': 'telemetry-vitest',
    ...headers,
  }
  if (origin) requestHeaders.origin = origin
  if (referer) requestHeaders.referer = referer
  if (authorization) requestHeaders.authorization = authorization

  return {
    method,
    query,
    headers: requestHeaders,
    body,
    socket: {
      remoteAddress: ip,
    },
  }
}

export async function useTelemetryTempDataDir(seed = [], options = {}) {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'telemetry-api-'))
  const dataDir = path.join(tempDir, 'data')
  await mkdir(dataDir, { recursive: true })
  await writeFile(
    path.join(dataDir, 'telemetry-events.json'),
    JSON.stringify(seed, null, 2),
    'utf8'
  )

  const originalEnv = {
    TELEMETRY_DATA_DIR: process.env.TELEMETRY_DATA_DIR,
    STORAGE_PRIMARY_TELEMETRY: process.env.STORAGE_PRIMARY_TELEMETRY,
    STORAGE_SHADOW_READ_TELEMETRY: process.env.STORAGE_SHADOW_READ_TELEMETRY,
    STORAGE_SHADOW_WRITE_TELEMETRY: process.env.STORAGE_SHADOW_WRITE_TELEMETRY,
  }
  process.env.TELEMETRY_DATA_DIR = dataDir
  if (options.storagePrimary !== null) {
    process.env.STORAGE_PRIMARY_TELEMETRY = options.storagePrimary || 'local'
    process.env.STORAGE_SHADOW_READ_TELEMETRY = 'false'
    process.env.STORAGE_SHADOW_WRITE_TELEMETRY = 'false'
  }

  return async () => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value == null) delete process.env[key]
      else process.env[key] = value
    }
    await rm(tempDir, { recursive: true, force: true })
  }
}

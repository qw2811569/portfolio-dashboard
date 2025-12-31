// @ts-check
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createFlatDataPathResolver, createHybridStore } from '../../api/_lib/hybrid-store.js'
import { createPrefixStore } from '../../api/_lib/prefix-store.js'

const execFileAsync = promisify(execFile)
const BUCKET = 'credential-preflight'
const operations = ['read', 'write', 'head', 'deleteMany', 'list']
const childSource = `
  import * as gcs from './api/_lib/gcs-storage.js'
  const op = process.argv[1]
  if (op.startsWith('headers-')) {
    const storage = gcs.__storageClientForTest()
    storage.authClient.getRequestHeaders = async () => op === 'headers-object'
      ? { aUtHoRiZaTiOn: 'Bearer probe-token', 'x-goog-user-project': 'quota-project' }
      : op === 'headers-blank'
        ? { Authorization: '  ' }
        : new Headers([['X-Goog-Api-Key', 'api-key-only']])
  }
  const run = async () => {
    if (op.startsWith('headers-')) return gcs.gcsHead('${BUCKET}', 'item.txt')
    if (op === 'read') return gcs.gcsRead('${BUCKET}', 'item.txt')
    if (op === 'write') return gcs.gcsWrite('${BUCKET}', 'item.txt', 'hello', { contentType: 'text/plain' })
    if (op === 'head') return gcs.gcsHead('${BUCKET}', 'item.txt')
    if (op === 'deleteMany') return gcs.gcsDeleteMany('${BUCKET}', ['item.txt', ' ', 'item.txt', 'other.txt'])
    if (op === 'emptyDelete') return gcs.gcsDeleteMany('${BUCKET}', ['', '  '])
    if (op === 'list') return gcs.gcsListPrefix('${BUCKET}', 'item')
    if (op === 'retry') return gcs.gcsWriteIfGeneration('${BUCKET}', 'item.txt', 'hello', 0)
    if (op === 'lifecycle') {
      const first = await gcs.gcsHead('${BUCKET}', 'item.txt')
      try { await gcs.gcsHead('${BUCKET}', 'item.txt'); return { first, second: 'success' } }
      catch (error) { return { first, second: { message: error.message, code: error.code } } }
    }
    if (op === 'default') {
      const storage = gcs.__storageClientForTest()
      return { customEndpoint: storage.customEndpoint, needsAuth: gcs.needsStorageAuth(storage) }
    }
  }
  try {
    const result = await run()
    if (op === 'deleteMany') {
      console.log(JSON.stringify({ ok: true, result: {
        ...result,
        sameError: result.failedKeys.every(({ error }) => error === result.failedKeys[0]?.error),
        failedKeys: result.failedKeys.map(({ key, error }) => ({ key, message: error.message, code: error.code })),
      } }))
    } else console.log(JSON.stringify({ ok: true, result }))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, message: error.message, code: error.code }))
  }
`

let gcsServer
let metadataServer
let gcsUrl
let metadataHost
let tempRoot
const gcsRequests = []
const metadataRequests = []
let gcsConnections = 0
let metadataMode = 'ok'
let resetUploads = 0
let failAfterFirstGcs = false
let lifecycleBaseline = null

function listen(server) {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  )
}
function close(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(resolve)
  })
}
const CRC32C_TABLE = new Int32Array(256).map((_, n) => {
  let value = n
  for (let k = 0; k < 8; k += 1) value = value & 1 ? 0x82f63b78 ^ (value >>> 1) : value >>> 1
  return value
})
function crc32cBase64(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC32C_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  const out = Buffer.alloc(4)
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return out.toString('base64')
}
const body = Buffer.from('hello')
const object = () => ({
  name: 'item.txt',
  bucket: BUCKET,
  generation: '1',
  contentType: 'text/plain',
  size: '5',
  updated: '2026-09-30T00:00:00.000Z',
  md5Hash: createHash('md5').update(body).digest('base64'),
  crc32c: crc32cBase64(body),
})

beforeAll(async () => {
  tempRoot = mkdtempSync(path.join(os.tmpdir(), 'gcs-preflight-'))
  metadataServer = http.createServer((req, res) => {
    metadataRequests.push({ path: req.url })
    res.setHeader('metadata-flavor', 'Google')
    if (metadataMode === 'fail') {
      res.writeHead(500)
      res.end('metadata unavailable')
      return
    }
    if (new URL(req.url || '/', 'http://127.0.0.1').pathname.endsWith('/token')) {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          access_token: 'probe-token',
          expires_in: failAfterFirstGcs ? 1 : 3600,
          token_type: 'Bearer',
        })
      )
      return
    }
    if (req.url?.endsWith('/project-id')) {
      res.end('fake-project')
      return
    }
    if (req.url?.endsWith('/numeric-project-id')) {
      res.end('1')
      return
    }
    if (req.url?.endsWith('/email')) {
      res.end('fake@fake.iam')
      return
    }
    if (req.url?.includes('recursive=true')) {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          email: 'fake@fake.iam',
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        })
      )
      return
    }
    res.end('')
  })
  metadataHost = `127.0.0.1:${await listen(metadataServer)}`
  gcsServer = http.createServer((req, res) => {
    gcsRequests.push({ method: req.method, url: req.url, headers: req.headers })
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const sendJson = (payload) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(payload))
    }
    if (req.method === 'POST' && url.pathname.includes('/upload/')) {
      if (resetUploads > 0) {
        resetUploads -= 1
        req.socket.destroy()
        return
      }
      req.resume()
      req.on('end', () => sendJson(object()))
    } else if (req.method === 'DELETE') {
      res.writeHead(204)
      res.end()
    } else if (url.searchParams.get('alt') === 'media') {
      res.end('hello')
    } else if (url.pathname.endsWith('/o')) {
      sendJson({ items: [] })
    } else {
      sendJson(object())
    }
    if (failAfterFirstGcs && !lifecycleBaseline) {
      lifecycleBaseline = { connections: gcsConnections, requests: gcsRequests.length }
      metadataMode = 'fail'
    }
  })
  gcsServer.on('connection', () => {
    gcsConnections += 1
  })
  gcsUrl = `http://127.0.0.1:${await listen(gcsServer)}`
})
afterAll(async () => {
  await Promise.all([close(gcsServer), close(metadataServer)])
  rmSync(tempRoot, { recursive: true, force: true })
})

async function runChild(
  op,
  { auth = true, metadata = metadataHost, adc = 'none', defaultEndpoint = false } = {}
) {
  const home = mkdtempSync(path.join(tempRoot, 'home-'))
  const cloudConfig = path.join(home, 'cloud-config')
  mkdirSync(cloudConfig)
  if (adc === 'well-known-invalid') {
    const adcDir = path.join(home, '.config', 'gcloud')
    mkdirSync(adcDir, { recursive: true })
    writeFileSync(path.join(adcDir, 'application_default_credentials.json'), '{invalid json')
  }
  const env = {
    ...process.env,
    HOME: home,
    CLOUDSDK_CONFIG: cloudConfig,
    GCE_METADATA_HOST: metadata,
    DETECT_GCP_RETRIES: '0',
    GOOGLE_CLOUD_QUOTA_PROJECT: 'quota-project',
    GCS_PROJECT: 'fake-project',
    GCS_SDK_MAX_RETRIES: '2',
    GCS_SDK_TOTAL_TIMEOUT_SECONDS: '5',
  }
  if (!defaultEndpoint) env.STORAGE_EMULATOR_HOST = gcsUrl
  else delete env.STORAGE_EMULATOR_HOST
  if (auth) env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT = '1'
  else delete env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT
  if (adc === 'missing-env') env.GOOGLE_APPLICATION_CREDENTIALS = path.join(home, 'missing.json')
  else delete env.GOOGLE_APPLICATION_CREDENTIALS
  delete env.GCE_METADATA_IP
  try {
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '--eval', childSource, op],
      {
        cwd: path.resolve('.'),
        env,
        timeout: 20000,
        maxBuffer: 1024 * 1024,
      }
    )
    return JSON.parse(stdout.trim().split('\n').at(-1))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function snapshot() {
  return {
    connections: gcsConnections,
    requests: gcsRequests.length,
    metadata: metadataRequests.length,
  }
}
function delta(before) {
  return {
    connections: gcsConnections - before.connections,
    requests: gcsRequests.length - before.requests,
    metadata: metadataRequests.length - before.metadata,
  }
}
function assertAuthenticatedRequests(before) {
  const requests = gcsRequests.slice(before.requests)
  expect(requests.length).toBeGreaterThan(0)
  for (const request of requests) {
    expect(request.headers.authorization).toBe('Bearer probe-token')
    expect(request.headers['x-goog-user-project']).toBe('quota-project')
  }
}
function assertCredentialFailure(op, result) {
  if (op === 'deleteMany') {
    expect(result).toMatchObject({ ok: true, result: { deletedKeys: [], missingKeys: [] } })
    expect(result.result.failedKeys.map(({ key }) => key)).toEqual(['item.txt', 'other.txt'])
    expect(result.result.sameError).toBe(true)
    for (const failure of result.result.failedKeys)
      expect(failure.message).toMatch(/credential|refresh access token/iu)
    return
  }
  expect(result.ok).toBe(false)
  expect(result.message).toMatch(/credential|refresh access token|JSON|ENOENT|not found/iu)
}

describe('SDK credential preflight · fresh child per operation', () => {
  for (const op of operations) {
    it(`${op}: live positive control, then initial ADC failure opens no GCS connection or request`, async () => {
      const controlBefore = snapshot()
      const control = await runChild(op)
      expect(control.ok, JSON.stringify(control)).toBe(true)
      assertAuthenticatedRequests(controlBefore)
      const before = snapshot()
      const failure = await runChild(op, { metadata: '127.0.0.1:1' })
      assertCredentialFailure(op, failure)
      expect(delta(before)).toMatchObject({ connections: 0, requests: 0 })
    }, 30000)

    it(`${op}: auth-off custom endpoint asks for no token and sends no Authorization`, async () => {
      const before = snapshot()
      const result = await runChild(op, { auth: false })
      expect(result.ok, JSON.stringify(result)).toBe(true)
      expect(delta(before).metadata).toBe(0)
      const requests = gcsRequests.slice(before.requests)
      expect(requests.length).toBeGreaterThan(0)
      for (const request of requests) expect(request.headers.authorization).toBeUndefined()
    }, 30000)
  }

  for (const adc of ['missing-env', 'well-known-invalid']) {
    it(`${adc}: live positive control, then invalid ADC stops before GCS`, async () => {
      const controlBefore = snapshot()
      expect((await runChild('head')).ok).toBe(true)
      assertAuthenticatedRequests(controlBefore)
      const before = snapshot()
      const failure = await runChild('head', { adc })
      expect(failure.ok).toBe(false)
      expect(failure.message).toMatch(
        adc === 'missing-env' ? /missing\.json|not found|ENOENT/iu : /JSON|parse|Unexpected/iu
      )
      expect(delta(before)).toMatchObject({ connections: 0, requests: 0 })
    }, 30000)
  }

  it('empty delete batch returns empty arrays without acquiring credentials', async () => {
    // against the LIVE fake metadata server: a token request would show in its count. With the unreachable
    // 127.0.0.1:1 a needless preflight on an empty batch was invisible (mutation M7 survived that way).
    // the control must show a credential was really acquired and used: deleteMany reports a credential failure
    // as failedKeys with ok:true, so `ok` alone (or a metadata probe count) would pass with the token failing (R7)
    const control = snapshot()
    const controlResult = await runChild('deleteMany')
    expect(controlResult).toMatchObject({
      ok: true,
      result: { deletedKeys: ['item.txt', 'other.txt'], missingKeys: [], failedKeys: [] },
    })
    assertAuthenticatedRequests(control)
    expect(
      metadataRequests
        .slice(control.metadata)
        .some(({ path: url }) =>
          new URL(url || '/', 'http://127.0.0.1').pathname.endsWith('/token')
        )
    ).toBe(true)
    const before = snapshot()
    const result = await runChild('emptyDelete')
    expect(result).toEqual({
      ok: true,
      result: { deletedKeys: [], missingKeys: [], failedKeys: [] },
    })
    expect(delta(before)).toEqual({ connections: 0, requests: 0, metadata: 0 })
  }, 30000)

  it('default endpoint selects auth branch; network I/O is intentionally untested', async () => {
    expect(await runChild('default', { defaultEndpoint: true })).toEqual({
      ok: true,
      result: { customEndpoint: false, needsAuth: true },
    })
  })

  it('case-insensitive object Authorization passes; API key only and blank Headers fail closed', async () => {
    const controlBefore = snapshot()
    expect((await runChild('headers-object')).ok).toBe(true)
    assertAuthenticatedRequests(controlBefore)
    for (const op of ['headers-api-key', 'headers-blank']) {
      const before = snapshot()
      const failure = await runChild(op)
      expect(failure).toMatchObject({ ok: false })
      expect(failure.message).toMatch(/no Authorization header/iu)
      expect(delta(before)).toMatchObject({ connections: 0, requests: 0, metadata: 0 })
    }
  })

  it('a second operation after token refresh failure opens no further GCS connection', async () => {
    metadataMode = 'ok'
    failAfterFirstGcs = true
    lifecycleBaseline = null
    try {
      const result = await runChild('lifecycle')
      expect(result).toMatchObject({ ok: true, result: { first: { generation: '1' } } })
      expect(result.result.second.message).toMatch(/refresh access token|metadata unavailable/iu)
      expect(lifecycleBaseline).not.toBeNull()
      expect(gcsConnections - lifecycleBaseline.connections).toBe(0)
      expect(gcsRequests.length - lifecycleBaseline.requests).toBe(0)
    } finally {
      failAfterFirstGcs = false
      metadataMode = 'ok'
    }
  }, 30000)

  it('SDK save retry sends Authorization and quota project on both attempts', async () => {
    resetUploads = 1
    const before = snapshot()
    const result = await runChild('retry')
    expect(result.ok, JSON.stringify(result)).toBe(true)
    const uploads = gcsRequests.slice(before.requests).filter(({ method }) => method === 'POST')
    expect(uploads).toHaveLength(2)
    for (const upload of uploads) {
      expect(upload.headers.authorization).toBe('Bearer probe-token')
      expect(upload.headers['x-goog-user-project']).toBe('quota-project')
    }
  }, 30000)
})

describe('deleteMany callers preserve credential failures', () => {
  it('hybrid-store reports the original error in remoteErrors and no successful remote delete', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'hybrid-preflight-'))
    const resolveDataPath = createFlatDataPathResolver(dataDir)
    const credentialError = new Error('Could not load the default credentials')
    const gcsDeleteManyImpl = vi.fn().mockResolvedValue({
      deletedKeys: [],
      missingKeys: [],
      failedKeys: [{ key: 'item.txt', error: credentialError }],
    })
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    try {
      const store = createHybridStore({
        keyspaceId: 'credential.hybrid',
        resolveStoragePolicy: () => ({ primary: 'gcs', shadowRead: false, shadowWrite: false }),
        localPath: (key) => resolveDataPath(key),
        localRootPath: dataDir,
        vercelKey: (key) => key,
        gcsKey: (key) => key,
        getVercelToken: () => 'fake-token',
      })
      const result = await store.delete('item.txt', {
        gcsDeleteManyImpl,
        delImpl: vi.fn().mockResolvedValue(undefined),
        logger: { warn: vi.fn() },
        appendMetricImpl: vi.fn(),
      })
      expect(gcsDeleteManyImpl).toHaveBeenCalledWith(BUCKET, ['item.txt'])
      expect(result.remoteResults).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ backend: 'gcs' })])
      )
      expect(result.remoteErrors).toEqual([{ backend: 'gcs', error: credentialError }])
    } finally {
      delete process.env.GCS_BUCKET_PRIVATE
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('prefix-store primary throws with original error; shadow reports it without a success', async () => {
    const credentialError = new Error('Could not load the default credentials')
    const key = 'snapshot/research/item.txt'
    const gcsDeleteManyImpl = vi.fn().mockResolvedValue({
      deletedKeys: [],
      missingKeys: [],
      failedKeys: [{ key, error: credentialError }],
    })
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    try {
      const store = createPrefixStore({
        keyspaceId: 'credential.prefix',
        resolveStoragePolicy: () => ({ primary: 'gcs', shadowRead: false, shadowWrite: false }),
        vercelPrefix: 'snapshot/research/',
        gcsPrefix: 'snapshot/research/',
      })
      await expect(store.deleteMany(['item.txt'], { gcsDeleteManyImpl })).rejects.toMatchObject({
        name: 'DeleteManyError',
        code: 'DELETE_MANY_FAILED',
        failures: [{ key, error: credentialError }],
      })
      expect(gcsDeleteManyImpl).toHaveBeenCalledWith(BUCKET, [key])

      const shadowResult = await store.deleteMany(['item.txt'], {
        storagePolicyOverride: { primary: 'vercel', shadowRead: false, shadowWrite: true },
        token: 'fake-token',
        delImpl: vi.fn().mockResolvedValue(undefined),
        gcsHeadImpl: vi.fn().mockResolvedValue({ etag: 'exists' }),
        gcsDeleteManyImpl,
        appendMetricImpl: vi.fn().mockResolvedValue(undefined),
        logger: { warn: vi.fn() },
      })
      expect(shadowResult.shadowFailedKeys).toEqual([{ key, error: credentialError }])
      expect(shadowResult.deletedKeys).toEqual([key]) // only the Vercel primary succeeded
    } finally {
      delete process.env.GCS_BUCKET_PRIVATE
    }
  })
})

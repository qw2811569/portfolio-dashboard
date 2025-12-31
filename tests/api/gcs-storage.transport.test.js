// @ts-check
/**
 * Real-transport witness (HPI decision §8 / v27, PR-HPI-3d). Nothing below gcs-storage is mocked: the SDK
 * path and the signal path both talk to a local HTTP server that plays the GCS JSON API
 * (`STORAGE_EMULATOR_HOST`). The server records what it actually received, so the abort cases are separated
 * by what the SERVER saw, not by what a fake stream reports:
 *   A. abort BEFORE the request body is complete → the server sees the request close without its body end,
 *      commits nothing; no follow-up request is made
 *   B. abort AFTER the body was fully received but before the response → the client rejects with AbortError
 *      while the server commits anyway: completion is ambiguous, only an authoritative read-back resolves it
 *   C. abort during a read tears the media download down; an already-aborted signal makes no request at all
 *   D. a preconditioned write whose first request is reset is retried (SDK retry policy), an unconditioned one
 *      is not, and an abort during the backoff opens no new request
 *   E. the signal path speaks the same API as the SDK path: precondition (412 → ConditionFailed), 404 → null,
 *      generation-pinned media read, md5 on the upload, no auth header for a custom endpoint
 *   F. the IdempotencyStrategy enum values gcs-storage mirrors are the SDK's
 *   G. the SDK request timeout on the signal path: absolute deadlines for headers and for the body (a slow drip
 *      does not extend it), ETIMEDOUT, not an abort
 *   H. auth is the SDK's request authorization, driven by the REAL google-auth-library against a fake GCE
 *      metadata server (`GCE_METADATA_HOST`): both transports send the same Authorization AND the credential's
 *      shared headers (quota project); no credentials → no request on either path
 *   J. a missing contentType is inferred from the key exactly as the SDK does
 *   K. consumer integration: the HPI store over this transport — abort after the server had the body, the server
 *      commits, the next create-only of the same bytes is `exists` (different bytes `conflict`) by authoritative
 *      read-back, never a second commit; the same for a plan CAS (the pre-read sees the committed generation)
 *   L. redirects: the documented `303 mediaDownloadRedirect` is followed on both transports; bounded hops; an
 *      abort during the redirected hop still tears the socket down; Authorization follows node-fetch's domain rule
 *   M. credential acquisition sits inside the caller's abort budget: an abort while the token request is in flight
 *      releases the caller at once, no GCS request is made, and a token arriving later is dropped
 *   R. a write's version token is the generation THAT upload created, even when another writer commits before the
 *      caller has the result; the next CAS on that token is refused and the other writer's bytes stay
 *   S. an upload response without a generation fails a preconditioned write (once, not as a transient) and leaves
 *      an unconditioned write a success
 *   T. end to end (#1119): two devices through the real holdings sync client, brain handler and hybrid store — the
 *      device whose save was in flight is told "conflict" on its next save instead of overwriting the other device
 *   U. the local cache of a hybrid CAS write pairs our payload with our generation, so the other writer's bytes at
 *      their own generation still replace it on the next read
 *   V. the same token rule, on create and on update, for the other store families that hand out a write token:
 *      singleton, append-log, tracked-stocks
 *   W. the SDK's own retry of a preconditioned write: the token is the generation of the attempt that was stored
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { IdempotencyStrategy } from '@google-cloud/storage'

const BUCKET = 'transport-witness'

/** CRC32C (Castagnoli) as GCS reports it: base64 of the big-endian 32-bit checksum — the SDK validates uploads against it */
const CRC32C_TABLE = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32cBase64(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC32C_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  const out = Buffer.alloc(4)
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return out.toString('base64')
}

function metadataFor(name, object) {
  return {
    kind: 'storage#object',
    name,
    bucket: BUCKET,
    generation: String(object.generation),
    metageneration: '1',
    contentType: object.contentType,
    cacheControl: object.cacheControl,
    etag: `etag-${object.generation}`,
    updated: '2026-09-11T00:00:00.000Z',
    size: String(object.body.length),
    md5Hash: createHash('md5').update(object.body).digest('base64'),
    crc32c: crc32cBase64(object.body),
  }
}

/** parse a multipart/related upload into its JSON metadata part and its media part */
function parseMultipart(raw, contentType) {
  const boundary = /boundary=([^;]+)/u.exec(contentType || '')?.[1]
  if (!boundary) throw new Error('no boundary')
  const delimiter = Buffer.from(`--${boundary}`)
  const parts = []
  let cursor = raw.indexOf(delimiter)
  while (cursor !== -1) {
    const next = raw.indexOf(delimiter, cursor + delimiter.length)
    if (next === -1) break
    const slice = raw.subarray(cursor + delimiter.length, next)
    const headerEnd = slice.indexOf('\r\n\r\n')
    parts.push({
      headers: slice.subarray(0, headerEnd).toString('utf8'),
      body: slice.subarray(headerEnd + 4, slice.length - 2),
    })
    cursor = next
  }
  return {
    metadata: JSON.parse(parts[0].body.toString('utf8')),
    media: parts[1].body,
    mediaHeaders: parts[1].headers,
  }
}

/** a minimal GCS JSON API over one bucket; `state` scripts how the next upload / download behaves */
function startFakeGcs(host = '127.0.0.1', tls = null) {
  const objects = new Map()
  const log = []
  const state = {
    upload: 'ok',
    release: null,
    resetUploads: 0,
    holdMedia: false,
    mediaResponse: null,
    resumeBody: null,
    dripMetadataMs: 0,
    mediaRedirect: false,
    redirectLoop: false,
    redirectTo: null,
    holdToken: false,
    releaseToken: null,
    uploadRedirect: false,
    holdRedirectBody: false,
    redirectResponse: null,
    resetDelayMs: 0,
    emptyLocation: false,
    heldResponses: [],
    mediaStatus: null,
    afterCommit: null,
    uploadResponsePatch: null,
    generationStep: 1,
  }
  /** every accepted connection, with whether its socket has closed — the teardown witness lives here, not on the request */
  const connections = new Map()
  const handler = (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const entry = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      bodyBytes: 0,
      bodyEnded: false,
      aborted: false,
      responded: false,
      request: req,
      connection: connections.get(req.socket) || { closed: false, unmatched: true },
    }
    log.push(entry)
    const sendJson = (status, payload) => {
      entry.responded = true
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }
    if (url.pathname.startsWith('/computeMetadata/v1/')) {
      // a GCE metadata server: the real google-auth-library's Compute credential gets its token here
      entry.metadata = true
      res.setHeader('metadata-flavor', 'Google')
      if (url.pathname.endsWith('/token')) {
        if (state.holdToken) {
          // headers now, body only when the test releases it: the credential request is in flight
          entry.responded = true
          res.writeHead(200, { 'content-type': 'application/json' })
          state.releaseToken = () => {
            if (!res.destroyed)
              res.end(
                JSON.stringify({
                  access_token: 'late-token',
                  expires_in: 3600,
                  token_type: 'Bearer',
                })
              )
          }
          return
        }
        return sendJson(200, {
          access_token: 'probe-token',
          expires_in: 3600,
          token_type: 'Bearer',
        })
      }
      if (url.pathname.endsWith('/project-id')) {
        entry.responded = true
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('fake-project')
        return
      }
      if (url.pathname.endsWith('/numeric-project-id')) {
        entry.responded = true
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('1')
        return
      }
      if (url.pathname.endsWith('/email')) {
        entry.responded = true
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('fake@fake.iam')
        return
      }
      if (url.searchParams.get('recursive') === 'true')
        return sendJson(200, {
          email: 'fake@fake.iam',
          scopes: ['https://www.googleapis.com/auth/cloud-platform'],
        })
      entry.responded = true
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('')
      return
    }
    if (req.method === 'POST' && url.pathname.includes('/upload/')) {
      if (url.searchParams.get('uploadType') !== 'multipart')
        return sendJson(400, {
          error: { code: 400, message: 'uploadType must be multipart', errors: [] },
        })
      if (state.resetUploads > 0) {
        state.resetUploads -= 1
        if (state.resetDelayMs > 0) {
          setTimeout(() => req.socket.destroy(), state.resetDelayMs)
          return
        }
        req.socket.destroy() // ECONNRESET on the client
        return
      }
      const chunks = []
      req.on('data', (chunk) => {
        entry.bodyBytes += chunk.length
        chunks.push(chunk)
        if (state.upload === 'hold-body' && !state.resumeBody) {
          req.pause() // stop reading after the first chunk: the client stays backpressured until the test resumes
          state.resumeBody = () => req.resume()
        }
      })
      req.on('aborted', () => {
        entry.aborted = true
      })
      req.on('end', () => {
        entry.bodyEnded = true
        const commit = () => {
          const name = url.searchParams.get('name') || 'unnamed'
          const { metadata, media, mediaHeaders } = parseMultipart(
            Buffer.concat(chunks),
            req.headers['content-type']
          )
          const current = objects.get(name)
          const expected = url.searchParams.get('ifGenerationMatch')
          if (expected !== null && Number(expected) !== (current ? current.generation : 0)) {
            return sendJson(412, {
              error: {
                code: 412,
                message: 'conditionNotMet',
                errors: [{ reason: 'conditionNotMet' }],
              },
            })
          }
          if (
            metadata.md5Hash !== undefined &&
            metadata.md5Hash !== createHash('md5').update(media).digest('base64')
          ) {
            return sendJson(400, {
              error: {
                code: 400,
                message: 'Provided MD5 hash does not match',
                errors: [{ reason: 'invalid' }],
              },
            })
          }
          const object = {
            body: media,
            generation: (current ? current.generation : 0) + state.generationStep,
            contentType:
              /content-type:\s*([^\r\n]+)/iu.exec(mediaHeaders)?.[1] ||
              metadata.contentType ||
              'application/octet-stream',
            cacheControl: metadata.cacheControl ?? null,
            md5Hash: metadata.md5Hash,
          }
          objects.set(name, object)
          if (state.uploadRedirect) {
            // post-redirect-get: the upload is committed, the client is sent to the object's metadata URL
            entry.responded = true
            res.writeHead(303, {
              location: `/b/${BUCKET}/o/${encodeURIComponent(name)}?redirected=1`,
            })
            res.end()
            return
          }
          const written = { ...metadataFor(name, object), ...state.uploadResponsePatch }
          if (state.afterCommit?.name === name) {
            // the upload is committed and its response already fixed; another writer runs before the client has it
            const { run } = state.afterCommit
            state.afterCommit = null
            Promise.resolve(run(name)).finally(() => sendJson(200, written))
            return
          }
          sendJson(200, written)
        }
        if (state.upload === 'hold-response') state.release = commit
        else commit()
      })
      return
    }
    const match = /\/b\/[^/]+\/o\/(.+)$/u.exec(url.pathname)
    if (req.method === 'GET' && match) {
      const name = decodeURIComponent(match[1])
      const object = objects.get(name)
      if (!object)
        return sendJson(404, {
          error: { code: 404, message: 'No such object', errors: [{ reason: 'notFound' }] },
        })
      if (url.searchParams.get('alt') === 'media') {
        entry.redirectHop = url.pathname.startsWith('/download/')
        if (state.mediaStatus)
          return sendJson(state.mediaStatus, {
            error: { code: state.mediaStatus, message: 'backend error', errors: [] },
          })
        if (state.redirectLoop) {
          entry.responded = true
          res.writeHead(303, { location: `${url.pathname}?${url.searchParams}` })
          res.end()
          return
        }
        if (state.emptyLocation) {
          entry.responded = true
          if (state.holdRedirectBody) {
            res.writeHead(303, { location: '', 'content-length': '64' })
            res.write('x')
            state.heldResponses.push(res)
            return
          } // empty Location AND a body that never completes
          res.writeHead(303, { location: '' })
          res.end()
          return // present but empty: a redirect to the current URL
        }
        if (state.redirectTo) {
          entry.responded = true
          res.writeHead(303, {
            location: `${state.redirectTo}/download/storage/v1${url.pathname}?${url.searchParams}`,
          })
          res.end()
          return
        }
        if (state.mediaRedirect && !url.pathname.startsWith('/download/')) {
          // the documented mediaDownloadRedirect: the media URL without the /download prefix is redirected to it
          entry.responded = true
          if (state.holdRedirectBody) {
            // headers (with Location) flushed now, a declared body that never completes: a client that waits
            // for this body before following would time out; node-fetch follows on the headers
            res.writeHead(303, {
              location: `/download/storage/v1${url.pathname}?${url.searchParams}`,
              'content-length': '64',
            })
            res.write('x')
            state.redirectResponse = res
            return
          }
          res.writeHead(303, {
            location: `/download/storage/v1${url.pathname}?${url.searchParams}`,
          })
          res.end()
          return
        }
        const generation = url.searchParams.get('generation')
        if (generation !== null && Number(generation) !== object.generation)
          return sendJson(404, { error: { code: 404, message: 'No such object generation' } })
        entry.responded = true
        res.writeHead(200, {
          'content-type': object.contentType,
          'content-length': String(object.body.length),
        })
        if (state.holdMedia) {
          res.write(object.body.subarray(0, 1)) // one byte, then the rest waits for the test
          state.mediaResponse = res
          return
        }
        res.end(object.body)
        return
      }
      if (state.dripMetadataMs > 0) {
        // one byte every `dripMetadataMs`: the socket is never idle, but the body takes ~text.length × interval to finish
        entry.responded = true
        const text = JSON.stringify(metadataFor(name, object))
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(text)),
        })
        let index = 0
        const timer = setInterval(() => {
          if (res.destroyed || index >= text.length) {
            clearInterval(timer)
            if (!res.destroyed) res.end()
            return
          }
          res.write(text[index])
          index += 1
        }, state.dripMetadataMs)
        return
      }
      return sendJson(200, metadataFor(name, object))
    }
    res.writeHead(404)
    res.end()
  }
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler)
  server.on('connection', (socket) => {
    const record = { closed: false }
    connections.set(socket, record)
    socket.on('close', () => {
      record.closed = true
    })
  })
  return new Promise((resolve) => {
    server.listen(0, host, () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
      resolve({
        server,
        objects,
        log,
        state,
        connections,
        url: `${tls ? 'https' : 'http'}://${host}:${port}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.()
            server.close(() => done(undefined))
          }),
      })
    })
  })
}

const waitFor = async (predicate, ms = 3000) => {
  const deadline = Date.now() + ms
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor: condition not met')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
// Waiting for the token request to reach the fake metadata server is the precondition, not the
// property under test: it includes a fresh module import and the credential library's first
// request, which took ~3.1 s on the loaded CI runner (#1143 run 36466804246) against the 3 s default.
// The assertions that matter (AbortError within 300 ms of the abort, no GCS request) are unchanged.
const TOKEN_IN_FLIGHT_WAIT_MS = 10_000
const uploads = (fake) => fake.log.filter((entry) => entry.method === 'POST' && !entry.metadata)
const gcsRequests = (fake) => fake.log.filter((entry) => !entry.metadata)

let fake
let gcs
beforeEach(async () => {
  fake = await startFakeGcs()
  process.env.STORAGE_EMULATOR_HOST = fake.url
  process.env.GCS_SDK_MAX_RETRIES = '3'
  vi.resetModules()
  gcs = await import('../../api/_lib/gcs-storage.js')
})
afterEach(async () => {
  delete process.env.STORAGE_EMULATOR_HOST
  delete process.env.GCS_SDK_MAX_RETRIES
  await fake.close()
})

describe('gcs-storage · real transport', () => {
  // G5 gets an explicit budget like H, L2 and the other token-in-flight case (20 s each): on top of
  // TOKEN_IN_FLIGHT_WAIT_MS (up to 10 s) it waits out one "no credentials" rejection, which the
  // credential library retries (4.5 s locally on 2026-09-30; no CI measurement — both CI runs were cut
  // off by the 15 s default before G5 finished). Because G5 runs first and restores process.env only in
  // its own `finally`, a timeout left GCE_METADATA_HOST and GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT set while
  // A, B and C ran: in both runs A and B failed `waitFor: condition not met`; C failed once with
  // `Could not refresh access token` and once by timing out, with refresh-token unhandled rejections in
  // both. A larger budget removes the observed trigger, not the cascade: a future G5 timeout would
  // still leave the environment changed for the cases after it.
  it('G5. credential export resolves, rejects, and exposes a stalled real metadata socket to the server', async () => {
    const authEnv = {
      GCE_METADATA_HOST: fake.url.replace(/^http:\/\//u, ''),
      CLOUDSDK_CONFIG: mkdtempSync(path.join(os.tmpdir(), 'no-gcloud-')),
      DETECT_GCP_RETRIES: '0',
      GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT: '1',
    }
    const saved = Object.fromEntries(
      [...Object.keys(authEnv), 'GOOGLE_APPLICATION_CREDENTIALS', 'GCE_METADATA_IP'].map((name) => [
        name,
        process.env[name],
      ])
    )
    try {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS
      delete process.env.GCE_METADATA_IP
      Object.assign(process.env, authEnv)
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      expect(
        await gcs.acquireRequestAuthorization({
          bucketName: BUCKET,
          signal: new AbortController().signal,
        })
      ).toBe(true)
      expect(fake.log.some((entry) => entry.metadata && entry.path.endsWith('/token'))).toBe(true)
      expect(gcsRequests(fake)).toHaveLength(0)

      // A fresh client with an unreachable metadata server must reject before any GCS request.
      process.env.GCE_METADATA_HOST = '127.0.0.1:1'
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      await expect(
        gcs.acquireRequestAuthorization({
          bucketName: BUCKET,
          signal: new AbortController().signal,
        })
      ).rejects.toThrow()
      expect(gcsRequests(fake)).toHaveLength(0)

      // The real auth library cannot cancel its own metadata transport. Observe the pending socket at
      // the server, then abort the caller: the worker's process boundary owns the eventual reap.
      process.env.GCE_METADATA_HOST = fake.url.replace(/^http:\/\//u, '')
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      fake.state.holdToken = true
      const controller = new AbortController()
      const pending = gcs.acquireRequestAuthorization({
        bucketName: BUCKET,
        signal: controller.signal,
      })
      await waitFor(() => fake.state.releaseToken !== null, TOKEN_IN_FLIGHT_WAIT_MS)
      const tokenRequest = fake.log
        .filter((entry) => entry.metadata && entry.path.endsWith('/token'))
        .at(-1)
      expect(tokenRequest.connection.closed).toBe(false)
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
      expect(gcsRequests(fake)).toHaveLength(0)
      expect(tokenRequest.connection.closed).toBe(false)
      fake.state.releaseToken()
      fake.state.holdToken = false
      delete process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      await expect(
        gcs.acquireRequestAuthorization({
          bucketName: BUCKET,
          signal: new AbortController().signal,
        })
      ).rejects.toThrow(/custom endpoint/u)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(authEnv.CLOUDSDK_CONFIG, { recursive: true, force: true })
    }
  }, 30000)

  it('A. abort before the body is complete: the server sees the request close without its body end and commits nothing; the client gets AbortError and makes no further request', async () => {
    fake.state.upload = 'hold-body'
    const controller = new AbortController()
    const body = Buffer.alloc(64 * 1024 * 1024, 0x61) // larger than the loopback socket buffers: the client cannot finish sending
    const pending = gcs.gcsWriteIfGeneration(BUCKET, 'a.json', body, 0, {
      contentType: 'application/json',
      signal: controller.signal,
    })
    await waitFor(() => fake.state.resumeBody !== null) // the server has part of the body and stopped reading
    const [upload] = uploads(fake)
    expect(upload.bodyBytes).toBeGreaterThan(0)
    expect(upload.bodyBytes).toBeLessThan(body.length)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    fake.state.resumeBody() // the server reads on: it finds the connection gone before the body's end
    await waitFor(() => upload.aborted && upload.connection.closed)
    expect(upload.bodyBytes).toBeLessThan(body.length)
    expect(upload.bodyEnded).toBe(false)
    expect(upload.request.complete).toBe(false) // Node never saw the end of the request body
    expect(upload.responded).toBe(false)
    expect(fake.objects.size).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fake.log).toHaveLength(1) // no retry, no metadata read after an abort
  })

  it('B. abort after the body was fully received: the client rejects with AbortError, the server commits anyway — ambiguous completion, resolved only by an authoritative read-back', async () => {
    fake.state.upload = 'hold-response'
    const controller = new AbortController()
    const pending = gcs.gcsWriteIfGeneration(BUCKET, 'b.json', '{"b":1}', 0, {
      contentType: 'application/json',
      signal: controller.signal,
    })
    await waitFor(() => uploads(fake).some((entry) => entry.bodyEnded))
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    expect(fake.objects.has('b.json')).toBe(false) // not yet: the server is still holding its response
    fake.state.release() // the server finishes the request it already had in full
    expect(fake.objects.get('b.json')?.body.toString('utf8')).toBe('{"b":1}') // committed after the client gave up
    expect(uploads(fake)).toHaveLength(1) // the abort did not retry
    // the caller's only way to know: an authoritative read-back (signal path and SDK path agree)
    const withSignal = await gcs.gcsReadWithVersion(BUCKET, 'b.json', {
      signal: new AbortController().signal,
    })
    expect(withSignal?.body.toString('utf8')).toBe('{"b":1}')
    expect(withSignal?.generation).toBe('1')
    const viaSdk = await gcs.gcsReadWithVersion(BUCKET, 'b.json')
    expect(viaSdk?.body.toString('utf8')).toBe('{"b":1}')
    expect(viaSdk?.generation).toBe('1')
  })

  it('C. abort during a read tears the media download down; an already-aborted signal makes no request at all', async () => {
    await gcs.gcsWrite(BUCKET, 'c.json', Buffer.alloc(64 * 1024, 0x63), {
      contentType: 'application/json',
      signal: new AbortController().signal,
    })
    fake.state.holdMedia = true
    const controller = new AbortController()
    const pending = gcs.gcsRead(BUCKET, 'c.json', { signal: controller.signal })
    await waitFor(() => fake.state.mediaResponse !== null)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    await waitFor(
      () =>
        fake.state.mediaResponse.destroyed ||
        fake.state.mediaResponse.socket?.destroyed ||
        !fake.state.mediaResponse.writable
    )
    const requestsBefore = fake.log.length
    const aborted = new AbortController()
    aborted.abort()
    await expect(gcs.gcsRead(BUCKET, 'c.json', { signal: aborted.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    await expect(
      gcs.gcsWrite(BUCKET, 'c.json', 'x', { signal: aborted.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    await expect(
      gcs.gcsWriteIfGeneration(BUCKET, 'c.json', 'x', 1, { signal: aborted.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fake.log).toHaveLength(requestsBefore)
  })

  it('D. a preconditioned write whose first request is reset is retried (SDK retry policy); an unconditioned write is not; an abort during the backoff opens no new request', async () => {
    fake.state.resetUploads = 1
    const result = await gcs.gcsWriteIfGeneration(BUCKET, 'd.json', '{"d":1}', 0, {
      contentType: 'application/json',
      signal: new AbortController().signal,
    })
    expect(result.generation).toBe('1')
    expect(uploads(fake)).toHaveLength(2)
    fake.state.resetUploads = 1
    await expect(
      gcs.gcsWrite(BUCKET, 'd2.json', '{"d":2}', {
        contentType: 'application/json',
        signal: new AbortController().signal,
      })
    ).rejects.toThrow(/transient failure .* retry suggested/u)
    expect(uploads(fake)).toHaveLength(3) // exactly one attempt for an unconditioned write
    fake.state.resetUploads = 1
    const controller = new AbortController()
    const pending = gcs.gcsWriteIfGeneration(BUCKET, 'd3.json', '{"d":3}', 0, {
      contentType: 'application/json',
      signal: controller.signal,
    })
    await waitFor(() => uploads(fake).length === 4)
    await new Promise((resolve) => setTimeout(resolve, 30)) // inside the ~1 s backoff
    const abortedAt = Date.now()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - abortedAt).toBeLessThan(500) // the backoff itself was cut short, not waited out
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(uploads(fake)).toHaveLength(4) // the retry never happened
    expect(fake.objects.has('d3.json')).toBe(false)
  }, 15000)

  it('D2. retry policy teeth: the retryable-error predicate decides (no retry when it says no, even with a precondition); an abort while a retryable attempt is in flight is never retried; a spent total timeout stops retries', async () => {
    const client = gcs.__storageClientForTest()
    const saved = {
      fn: client.retryOptions.retryableErrorFn,
      totalTimeout: client.retryOptions.totalTimeout,
    }
    try {
      client.retryOptions.retryableErrorFn = () => false
      fake.state.resetUploads = 1
      await expect(
        gcs.gcsWriteIfGeneration(BUCKET, 'd4.json', '{"d":4}', 0, {
          contentType: 'application/json',
          signal: new AbortController().signal,
        })
      ).rejects.toThrow(/transient failure .* retry suggested/u)
      expect(uploads(fake)).toHaveLength(1) // preconditioned, but the predicate said no
      client.retryOptions.retryableErrorFn = () => true
      fake.state.upload = 'hold-response'
      const controller = new AbortController()
      const pending = gcs.gcsWriteIfGeneration(BUCKET, 'd5.json', '{"d":5}', 0, {
        contentType: 'application/json',
        signal: controller.signal,
      })
      await waitFor(() => uploads(fake).length === 2 && fake.state.release !== null) // the server holds the response with the body received
      const abortedAt = Date.now()
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(Date.now() - abortedAt).toBeLessThan(300) // not after a backoff: the retry loop never sleeps on an aborted signal
      fake.state.release()
      fake.state.release = null
      fake.state.upload = 'ok'
      await new Promise((resolve) => setTimeout(resolve, 1200)) // past the ~1 s backoff a retry would have taken
      expect(uploads(fake)).toHaveLength(2) // an abort is never retried, whatever the predicate says
      client.retryOptions.totalTimeout = 0.001 // 1 ms budget …
      fake.state.resetUploads = 1
      fake.state.resetDelayMs = 25 // … and the first failure arrives after 25 ms: the budget is provably spent (Date.now() is millisecond-grained)
      await expect(
        gcs.gcsWriteIfGeneration(BUCKET, 'd6.json', '{"d":6}', 0, {
          contentType: 'application/json',
          signal: new AbortController().signal,
        })
      ).rejects.toThrow(/transient failure .* retry suggested/u)
      expect(uploads(fake)).toHaveLength(3) // retryable, precondition present, predicate yes — but no budget
    } finally {
      client.retryOptions.retryableErrorFn = saved.fn
      client.retryOptions.totalTimeout = saved.totalTimeout
      fake.state.resetDelayMs = 0
    }
  }, 15000)

  it('E. the signal path speaks the same API as the SDK path: 412 → ConditionFailed, 404 → null, generation-pinned media, md5 on the upload, no auth header on a custom endpoint', async () => {
    const signal = new AbortController().signal
    const first = await gcs.gcsWriteIfGeneration(BUCKET, 'e.json', '{"e":1}', 0, {
      contentType: 'application/json',
      cacheControl: 'no-store',
      signal,
    })
    expect(first).toMatchObject({
      key: 'e.json',
      bucketName: BUCKET,
      generation: '1',
      contentType: 'application/json',
      cacheControl: 'no-store',
    })
    await expect(
      gcs.gcsWriteIfGeneration(BUCKET, 'e.json', '{"e":2}', 0, { signal })
    ).rejects.toMatchObject({ name: 'ConditionFailed', code: 'PRECONDITION_FAILED', status: 412 })
    await expect(gcs.gcsWriteIfGeneration(BUCKET, 'e.json', '{"e":2}', 0)).rejects.toMatchObject({
      name: 'ConditionFailed',
      code: 'PRECONDITION_FAILED',
      status: 412,
    }) // the SDK path agrees
    expect(fake.objects.get('e.json')?.generation).toBe(1)
    expect(await gcs.gcsRead(BUCKET, 'missing.json', { signal })).toBeNull()
    expect(await gcs.gcsReadWithVersion(BUCKET, 'missing.json', { signal })).toBeNull()
    const read = await gcs.gcsReadWithVersion(BUCKET, 'e.json', { signal })
    expect(read).toMatchObject({ generation: '1', contentType: 'application/json' })
    expect(read?.body.toString('utf8')).toBe('{"e":1}')
    const media = fake.log.find((entry) => entry.query.alt === 'media')
    expect(media?.query.generation).toBe('1') // the body is pinned to the metadata generation
    const upload = uploads(fake)[0]
    expect(upload.headers.authorization).toBeUndefined() // custom endpoint: the SDK's default is no auth
    expect(upload.headers['content-type']).toMatch(/^multipart\/related; boundary=/u)
    expect(fake.objects.get('e.json')?.md5Hash).toBe(
      createHash('md5').update('{"e":1}').digest('base64')
    )
    // the SDK path and the signal path produce the same stored bytes and metadata for the same write
    await gcs
      .gcsWriteIfGeneration(BUCKET, 'e-sdk.json', '{"e":1}', 0, {
        contentType: 'application/json',
        cacheControl: 'no-store',
      })
      .catch((error) => {
        console.log(
          'DEBUG E sdk write',
          error.name,
          error.code,
          JSON.stringify(error.errors),
          String(error.cause?.message).slice(0, 200),
          JSON.stringify(fake.log.slice(-3).map((x) => [x.method, x.path, x.responded]))
        )
        throw error
      })
    expect(fake.objects.get('e-sdk.json')?.body.toString('utf8')).toBe(
      fake.objects.get('e.json')?.body.toString('utf8')
    )
    expect(fake.objects.get('e-sdk.json')?.cacheControl).toBe(
      fake.objects.get('e.json')?.cacheControl
    )
  })

  it('G. the SDK request timeout on the signal path is two absolute deadlines: no headers → ETIMEDOUT; a body that drips a byte at a time (never idle) → ETIMEDOUT at the same bound; both transient, neither an abort', async () => {
    process.env.GCS_SDK_REQUEST_TIMEOUT_MS = '200'
    vi.resetModules()
    gcs = await import('../../api/_lib/gcs-storage.js')
    try {
      fake.state.upload = 'hold-response'
      let startedAt = Date.now()
      let caught = null
      try {
        await gcs.gcsWrite(BUCKET, 'g.json', '{"g":1}', {
          contentType: 'application/json',
          signal: new AbortController().signal,
        })
      } catch (error) {
        caught = error
      }
      expect(String(caught?.message)).toMatch(/transient failure .* retry suggested/u)
      expect(caught?.cause?.code).toBe('ETIMEDOUT')
      expect(String(caught?.cause?.message)).toMatch(/response headers timed out/u)
      expect(caught?.name).not.toBe('AbortError')
      expect(Date.now() - startedAt).toBeLessThan(1500)
      expect(uploads(fake)).toHaveLength(1)
      fake.state.release?.()
      fake.state.upload = 'ok'
      // slow drip: ~150 bytes of metadata at 20 ms/byte ≈ 3 s of never-idle body; the 200 ms deadline still fires
      fake.state.dripMetadataMs = 20
      startedAt = Date.now()
      caught = null
      try {
        await gcs.gcsReadWithVersion(BUCKET, 'g.json', { signal: new AbortController().signal })
      } catch (error) {
        caught = error
      }
      expect(caught?.cause?.code).toBe('ETIMEDOUT')
      expect(String(caught?.cause?.message)).toMatch(/response body timed out/u)
      expect(Date.now() - startedAt).toBeLessThan(1000) // not the ~3 s the drip would take
      const drip = fake.log.filter((entry) => entry.method === 'GET')
      expect(drip.length).toBe(1) // no retry on a read
      fake.state.dripMetadataMs = 0
    } finally {
      delete process.env.GCS_SDK_REQUEST_TIMEOUT_MS
    }
  })

  it("H. auth is the SDK's request authorization on both transports, with the REAL google-auth-library against a fake GCE metadata server: the same Authorization AND the quota-project header; no credentials → no request on either path; a custom endpoint without the SDK option asks no credential at all", async () => {
    const authEnv = {
      GCE_METADATA_HOST: fake.url.replace(/^http:\/\//u, ''),
      GOOGLE_CLOUD_QUOTA_PROJECT: 'quota-project',
      CLOUDSDK_CONFIG: mkdtempSync(path.join(os.tmpdir(), 'no-gcloud-')),
      DETECT_GCP_RETRIES: '0',
      GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT: '1',
    }
    const saved = Object.fromEntries(
      [
        'GCE_METADATA_HOST',
        'GCE_METADATA_IP',
        'GOOGLE_CLOUD_QUOTA_PROJECT',
        'CLOUDSDK_CONFIG',
        'DETECT_GCP_RETRIES',
        'GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT',
        'GOOGLE_APPLICATION_CREDENTIALS',
      ].map((name) => [name, process.env[name]])
    )
    const restore = () => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
    try {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS
      delete process.env.GCE_METADATA_IP
      Object.assign(process.env, authEnv)
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      await gcs.gcsWriteIfGeneration(BUCKET, 'h-signal.json', '{"h":1}', 0, {
        contentType: 'application/json',
        signal: new AbortController().signal,
      })
      await gcs.gcsWriteIfGeneration(BUCKET, 'h-sdk.json', '{"h":1}', 0, {
        contentType: 'application/json',
      })
      const [viaSignal, viaSdk] = uploads(fake)
      expect(viaSignal.headers.authorization).toBe('Bearer probe-token')
      expect(viaSignal.headers['x-goog-user-project']).toBe('quota-project')
      expect(viaSdk.headers.authorization).toBe('Bearer probe-token')
      expect(viaSdk.headers['x-goog-user-project']).toBe('quota-project')
      expect(fake.log.some((entry) => entry.metadata && entry.path.endsWith('/token'))).toBe(true) // the token really came from the metadata server
      await gcs.gcsReadWithVersion(BUCKET, 'h-signal.json', {
        signal: new AbortController().signal,
      })
      for (const entry of gcsRequests(fake).filter((item) => item.method === 'GET')) {
        expect(entry.headers.authorization).toBe('Bearer probe-token')
        expect(entry.headers['x-goog-user-project']).toBe('quota-project')
      }
      // no credentials at all (metadata server unreachable, no ADC; gcp-metadata may still remember 'on GCE' from the first
      // client, so the failure is either 'no default credentials' or a failed token refresh): fail closed before any GCS request, both transports
      process.env.GCE_METADATA_HOST = '127.0.0.1:1'
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      const before = gcsRequests(fake).length
      await expect(
        gcs.gcsWriteIfGeneration(BUCKET, 'h-none.json', '{"h":2}', 0, {
          contentType: 'application/json',
          signal: new AbortController().signal,
        })
      ).rejects.toThrow(/Could not (?:load the default credentials|refresh access token)/u)
      await expect(
        gcs.gcsRead(BUCKET, 'h-signal.json', { signal: new AbortController().signal })
      ).rejects.toThrow(/Could not (?:load the default credentials|refresh access token)/u)
      await expect(
        gcs.gcsWriteIfGeneration(BUCKET, 'h-none.json', '{"h":2}', 0, {
          contentType: 'application/json',
        })
      ).rejects.toThrow(/Could not (?:load the default credentials|refresh access token)/u)
      expect(gcsRequests(fake).length).toBe(before)
      expect(fake.objects.has('h-none.json')).toBe(false)
    } finally {
      restore()
      rmSync(authEnv.CLOUDSDK_CONFIG, { recursive: true, force: true })
    }
    // without the SDK option a custom endpoint gets no auth on either transport, and the metadata server is never asked for a token
    vi.resetModules()
    gcs = await import('../../api/_lib/gcs-storage.js')
    const tokenCallsBefore = fake.log.filter(
      (entry) => entry.metadata && entry.path.endsWith('/token')
    ).length
    await gcs.gcsWriteIfGeneration(BUCKET, 'h-noauth-signal.json', '{"h":3}', 0, {
      signal: new AbortController().signal,
    })
    await gcs.gcsWriteIfGeneration(BUCKET, 'h-noauth-sdk.json', '{"h":3}', 0)
    for (const entry of uploads(fake).slice(-2)) expect(entry.headers.authorization).toBeUndefined()
    expect(fake.log.filter((entry) => entry.metadata && entry.path.endsWith('/token')).length).toBe(
      tokenCallsBefore
    )
  }, 20000)

  it('J. a missing contentType is inferred from the object key exactly as the SDK does (its own mime): .json → application/json, no extension → octet-stream, on both transports', async () => {
    for (const [key, expected] of [
      ['dir/a b#c.json', 'application/json'],
      ['plain-noext', 'application/octet-stream'],
      ['x.unknownext', 'application/octet-stream'],
    ]) {
      await gcs.gcsWrite(BUCKET, `signal-${key}`, '{"j":1}', {
        signal: new AbortController().signal,
      })
      await gcs.gcsWrite(BUCKET, `sdk-${key}`, '{"j":1}')
      expect(fake.objects.get(`signal-${key}`)?.contentType, key).toBe(expected)
      expect(fake.objects.get(`sdk-${key}`)?.contentType, key).toBe(expected)
      expect(fake.objects.get(`signal-${key}`)?.body.toString('utf8')).toBe(
        fake.objects.get(`sdk-${key}`)?.body.toString('utf8')
      )
    }
  })

  it('K. consumer integration — the HPI store over this transport: abort after the server had the body → AbortError classified storage_unavailable; the server commits anyway; the next create-only of the same bytes is `exists` and different bytes are `conflict`, by authoritative read-back, with no second commit', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-transport-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    vi.resetModules()
    gcs = await import('../../api/_lib/gcs-storage.js')
    const store = await import('../../api/_lib/holdings-price-index-store.js')
    const { __resetGcsBreakerForTest } = await import('../../api/_lib/hybrid-store.js')
    try {
      __resetGcsBreakerForTest()
      store.__resetHoldingsPriceIndexStoresForTest()
      const NOW = '2026-09-11T00:00:00.000Z'
      const RUN_ID = store.runIdFrom('2026-06-02', NOW)
      const plan = {
        planHash: '',
        portfolioId: 'golden',
        pipelineStartDate: '2026-06-01',
        calcVersion: 'hpi-v1',
        policyHash: 'ab'.repeat(32),
        revisionOf: null,
        supersedes: null,
        status: 'active',
        abandonReason: null,
        leaseOwner: RUN_ID,
        leaseExpiresAt: '2026-09-11T00:04:00.000Z',
        createdAt: NOW,
        updatedAt: NOW,
      }
      plan.planHash = store.planHashOf(plan)
      const options = (extra = {}) => ({
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        resolvePolicyIdImpl: () => 'policy-golden',
        ...extra,
      })
      fake.state.upload = 'hold-response'
      const controller = new AbortController()
      const pending = store.createPlan(
        'shadow',
        'golden',
        plan,
        options({ signal: controller.signal })
      )
      await waitFor(() => uploads(fake).some((entry) => entry.bodyEnded))
      controller.abort()
      let caught = null
      try {
        await pending
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ name: 'AbortError' })
      expect(store.classifyStorageError(caught)).toBe('storage_unavailable')
      fake.state.release() // the server finishes the request it already had
      fake.state.upload = 'ok'
      const key = store.planKey('shadow', 'golden', plan.planHash)
      expect(fake.objects.get(key)?.generation).toBe(1)
      // next run: the same bytes are `exists` by an authoritative read-back (generation 1), no second write commits
      const again = await store.createPlan('shadow', 'golden', plan, options())
      expect(again.outcome).toBe('exists')
      expect(again.versionToken).toBe('1')
      expect(fake.objects.get(key)?.generation).toBe(1)
      // different bytes under the same key are `conflict`, and the stored bytes stay
      const other = {
        ...plan,
        leaseOwner: store.runIdFrom('2026-06-02', '2026-09-11T00:00:01.000Z'),
      }
      const conflict = await store.createPlan('shadow', 'golden', other, options())
      expect(conflict.outcome).toBe('conflict')
      expect(conflict.payload).toEqual(plan)
      expect(fake.objects.get(key)?.generation).toBe(1)
      expect(uploads(fake)).toHaveLength(3) // the aborted create + two refused generation-0 creates
    } finally {
      delete process.env.STORAGE_LOCAL_DATA_DIR
      delete process.env.GCS_BUCKET_PRIVATE
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('L. the documented 303 mediaDownloadRedirect is followed on both transports; hops are bounded; an abort during the redirected hop tears the socket down; Authorization never crosses an origin', async () => {
    await gcs.gcsWrite(BUCKET, 'l.json', '{"l":1}', { contentType: 'application/json' })
    fake.state.mediaRedirect = true
    const viaSignal = await gcs.gcsReadWithVersion(BUCKET, 'l.json', {
      signal: new AbortController().signal,
    })
    const viaSdk = await gcs.gcsReadWithVersion(BUCKET, 'l.json')
    expect(viaSignal?.body.toString('utf8')).toBe('{"l":1}')
    expect(viaSdk?.body.toString('utf8')).toBe(viaSignal?.body.toString('utf8'))
    const media = fake.log.filter((entry) => entry.method === 'GET' && entry.query.alt === 'media')
    expect(media.map((entry) => entry.redirectHop)).toEqual([false, true, false, true]) // each transport: the 303, then the /download hop
    // abort while the redirected hop is being served
    fake.state.holdMedia = true
    const controller = new AbortController()
    const pending = gcs.gcsRead(BUCKET, 'l.json', { signal: controller.signal })
    await waitFor(() => fake.state.mediaResponse !== null)
    expect(fake.log.filter((entry) => entry.query.alt === 'media').slice(-1)[0].redirectHop).toBe(
      true
    )
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
    await waitFor(
      () =>
        fake.state.mediaResponse.destroyed ||
        fake.state.mediaResponse.socket?.destroyed ||
        !fake.state.mediaResponse.writable
    )
    fake.state.holdMedia = false
    fake.state.mediaResponse = null
    // a 303 answering the upload POST turns the hop into a GET without the body (post-redirect-get), on both transports
    fake.state.uploadRedirect = true
    const viaSignalWrite = await gcs.gcsWriteIfGeneration(BUCKET, 'l-post.json', '{"l":3}', 0, {
      contentType: 'application/json',
      signal: new AbortController().signal,
    })
    const viaSdkWrite = await gcs.gcsWriteIfGeneration(BUCKET, 'l-post-sdk.json', '{"l":3}', 0, {
      contentType: 'application/json',
    })
    expect(viaSignalWrite.generation).toBe('1')
    expect(viaSdkWrite.generation).toBe('1')
    const hops = fake.log.filter((entry) => entry.query.redirected === '1')
    expect(
      hops.map((entry) => [
        entry.method,
        entry.bodyBytes,
        entry.headers['content-length'],
        (entry.headers['content-type'] || '').split(';')[0],
      ])
    ).toEqual([
      ['GET', 0, undefined, 'multipart/related'],
      ['GET', 0, undefined, 'multipart/related'],
    ]) // node-fetch: body and content-length gone, content-type kept
    fake.state.uploadRedirect = false
    // a redirect is followed on its HEADERS: the 303's own body never completes, both transports still read the object
    fake.state.mediaRedirect = true
    fake.state.holdRedirectBody = true
    const followedSignal = await gcs.gcsReadWithVersion(BUCKET, 'l.json', {
      signal: new AbortController().signal,
    })
    expect(followedSignal?.body.toString('utf8')).toBe('{"l":1}')
    await waitFor(
      () =>
        fake.state.redirectResponse.destroyed ||
        fake.state.redirectResponse.socket?.destroyed ||
        !fake.state.redirectResponse.writable
    ) // the 303 hop's connection was let go
    fake.state.redirectResponse = null
    const followedSdk = await gcs.gcsReadWithVersion(BUCKET, 'l.json')
    expect(followedSdk?.body.toString('utf8')).toBe('{"l":1}')
    fake.state.holdRedirectBody = false
    fake.state.mediaRedirect = false
    // a redirect loop stops at the bound
    fake.state.mediaRedirect = false
    fake.state.redirectLoop = true
    const before = fake.log.length
    await expect(
      gcs.gcsRead(BUCKET, 'l.json', { signal: new AbortController().signal })
    ).rejects.toMatchObject({ code: 'MAX_REDIRECTS' })
    expect(fake.log.length - before).toBe(1 + 21) // metadata + 21 media hops (the first + 20 redirects)
    fake.state.redirectLoop = false
    // an EMPTY Location header is present, not missing: node-fetch redirects to the current URL until the bound — so does the signal path
    fake.state.emptyLocation = true
    const beforeEmpty = fake.log.length
    await expect(
      gcs.gcsRead(BUCKET, 'l.json', { signal: new AbortController().signal })
    ).rejects.toMatchObject({ code: 'MAX_REDIRECTS' })
    expect(fake.log.length - beforeEmpty).toBe(1 + 21)
    await expect(gcs.gcsRead(BUCKET, 'l.json')).rejects.toThrow(/redirect/iu) // the SDK path: node-fetch's maximum-redirect error
    // … and it is decided on the HEADERS even then: an empty Location whose body never completes still hits the bound, not the body deadline
    fake.state.holdRedirectBody = true
    const beforeHeld = fake.log.length
    await expect(
      gcs.gcsRead(BUCKET, 'l.json', { signal: new AbortController().signal })
    ).rejects.toMatchObject({ code: 'MAX_REDIRECTS' })
    expect(fake.log.length - beforeHeld).toBe(1 + 21)
    for (const res of fake.state.heldResponses.splice(0)) if (!res.destroyed) res.destroy()
    fake.state.holdRedirectBody = false
    fake.state.emptyLocation = false
  }, 60000)

  it("L2. the redirect credential rule is node-fetch's (real credential): the bearer is kept on the same host (another port), dropped on another host and on a protocol change (https → http, where the signal path follows safely and the SDK path refuses), while the shared quota header travels on every hop", async () => {
    const samehost = await startFakeGcs('127.0.0.1')
    const otherhost = await startFakeGcs('localhost')
    const tlsDir = mkdtempSync(path.join(os.tmpdir(), 'tls-'))
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(tlsDir, 'key.pem'),
        '-out',
        path.join(tlsDir, 'cert.pem'),
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
      ],
      { stdio: 'ignore' }
    )
    const secure = await startFakeGcs('127.0.0.1', {
      key: readFileSync(path.join(tlsDir, 'key.pem')),
      cert: readFileSync(path.join(tlsDir, 'cert.pem')),
    })
    const savedTls = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0' // the self-signed witness server, both transports
    const authEnv = {
      GCE_METADATA_HOST: fake.url.replace(/^http:\/\//u, ''),
      GOOGLE_CLOUD_QUOTA_PROJECT: 'quota-project',
      CLOUDSDK_CONFIG: mkdtempSync(path.join(os.tmpdir(), 'no-gcloud-')),
      DETECT_GCP_RETRIES: '0',
      GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT: '1',
    }
    const saved = Object.fromEntries(
      [...Object.keys(authEnv), 'GOOGLE_APPLICATION_CREDENTIALS', 'GCE_METADATA_IP'].map((name) => [
        name,
        process.env[name],
      ])
    )
    try {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS
      delete process.env.GCE_METADATA_IP
      Object.assign(process.env, authEnv)
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      await gcs.gcsWrite(BUCKET, 'l2.json', '{"l":2}', { contentType: 'application/json' })
      for (const [target, expectedAuth] of [
        [samehost, 'Bearer probe-token'],
        [otherhost, undefined],
      ]) {
        target.objects.set('l2.json', fake.objects.get('l2.json'))
        fake.state.redirectTo = target.url
        const viaSignal = await gcs.gcsReadWithVersion(BUCKET, 'l2.json', {
          signal: new AbortController().signal,
        })
        const viaSdk = await gcs.gcsReadWithVersion(BUCKET, 'l2.json')
        expect(viaSignal?.body.toString('utf8'), target.url).toBe('{"l":2}')
        expect(viaSdk?.body.toString('utf8'), target.url).toBe('{"l":2}')
        const hops = target.log.filter((entry) => entry.query.alt === 'media')
        expect(hops.length, target.url).toBe(2) // one redirected hop per transport
        for (const entry of hops) expect(entry.headers.authorization, target.url).toBe(expectedAuth)
        for (const entry of hops)
          expect(entry.headers['x-goog-user-project'], target.url).toBe('quota-project') // only the sensitive names are stripped
      }
      for (const entry of fake.log.filter((item) => item.query.alt === 'media'))
        expect(entry.headers.authorization).toBe('Bearer probe-token') // the first hop always had it
      // protocol change: an https origin redirecting to the same host over http must not carry the bearer (downgrade leak)
      process.env.STORAGE_EMULATOR_HOST = secure.url
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      secure.objects.set('l3.json', fake.objects.get('l2.json'))
      samehost.objects.set('l3.json', fake.objects.get('l2.json'))
      secure.state.redirectTo = samehost.url
      const downgradeSignal = await gcs.gcsReadWithVersion(BUCKET, 'l3.json', {
        signal: new AbortController().signal,
      })
      expect(downgradeSignal?.body.toString('utf8')).toBe('{"l":2}')
      // the SDK path cannot follow a protocol-changing redirect at all: teeny-request pins an https agent and node-fetch
      // throws `Protocol "http:" not supported` before any http request — so it sends nothing to the http host either
      await expect(gcs.gcsReadWithVersion(BUCKET, 'l3.json')).rejects.toThrow(
        /Protocol "http:" not supported/u
      )
      const secureHops = secure.log.filter((entry) => entry.query.alt === 'media')
      const downgradeHops = samehost.log.filter(
        (entry) => entry.query.alt === 'media' && entry.path.includes('l3.json')
      )
      expect(secureHops.length).toBeGreaterThanOrEqual(2) // the signal hop, plus the SDK's attempt and its retries of the throwing redirect
      expect(downgradeHops.length).toBe(1) // only the signal path arrived on http …
      for (const entry of secureHops) expect(entry.headers.authorization).toBe('Bearer probe-token') // https origin: sent
      for (const entry of downgradeHops) expect(entry.headers.authorization).toBeUndefined() // … and without the bearer
      for (const entry of downgradeHops)
        expect(entry.headers['x-goog-user-project']).toBe('quota-project') // … but with the quota project
    } finally {
      if (savedTls === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = savedTls
      await secure.close()
      rmSync(tlsDir, { recursive: true, force: true })
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(authEnv.CLOUDSDK_CONFIG, { recursive: true, force: true })
      await samehost.close()
      await otherhost.close()
    }
  }, 20000)

  it("M. credential acquisition sits inside the caller's abort budget: abort while the real credential's token request is in flight → AbortError at once, no GCS request, a token arriving later is dropped", async () => {
    const authEnv = {
      GCE_METADATA_HOST: fake.url.replace(/^http:\/\//u, ''),
      CLOUDSDK_CONFIG: mkdtempSync(path.join(os.tmpdir(), 'no-gcloud-')),
      DETECT_GCP_RETRIES: '0',
      GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT: '1',
    }
    const saved = Object.fromEntries(
      [
        ...Object.keys(authEnv),
        'GOOGLE_APPLICATION_CREDENTIALS',
        'GCE_METADATA_IP',
        'GOOGLE_CLOUD_QUOTA_PROJECT',
      ].map((name) => [name, process.env[name]])
    )
    try {
      delete process.env.GOOGLE_APPLICATION_CREDENTIALS
      delete process.env.GCE_METADATA_IP
      delete process.env.GOOGLE_CLOUD_QUOTA_PROJECT
      Object.assign(process.env, authEnv)
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      fake.state.holdToken = true
      const controller = new AbortController()
      const pending = gcs.gcsRead(BUCKET, 'm.json', { signal: controller.signal })
      await waitFor(() => fake.state.releaseToken !== null, TOKEN_IN_FLIGHT_WAIT_MS) // the token request is in flight (headers sent, body held)
      expect(gcsRequests(fake)).toHaveLength(0)
      const abortedAt = Date.now()
      controller.abort()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' })
      expect(Date.now() - abortedAt).toBeLessThan(300)
      expect(gcsRequests(fake)).toHaveLength(0)
      fake.state.releaseToken() // the credential library now has its token …
      fake.state.holdToken = false
      // causal barrier: a second, un-aborted call goes through the SAME credential (its token request has completed by the
      // time this one gets headers); the only GCS requests that exist are this call's — the aborted call produced none
      await gcs.gcsWrite(BUCKET, 'm-second.json', '{"m":2}', {
        contentType: 'application/json',
        signal: new AbortController().signal,
      })
      const afterBarrier = gcsRequests(fake)
      // an already-aborted signal is refused before any credential work: a fresh client whose token request would
      // hang gets AbortError at once (the pre-check, not the transport, is what answers here)
      vi.resetModules()
      const fresh = await import('../../api/_lib/gcs-storage.js')
      fake.state.holdToken = true
      const pre = new AbortController()
      pre.abort()
      const preAt = Date.now()
      await expect(
        fresh.gcsRead(BUCKET, 'm-pre.json', { signal: pre.signal })
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(Date.now() - preAt).toBeLessThan(300)
      fake.state.holdToken = false
      if (fake.state.releaseToken) fake.state.releaseToken()
      expect(afterBarrier.length).toBeGreaterThan(0)
      for (const entry of afterBarrier)
        expect(entry.path.includes('m-second.json') || entry.query.name === 'm-second.json').toBe(
          true
        )
      // whether the library reused the first (late) token or fetched a second one is its own caching business — on Node 20 (the
      // runner) it fetched again, on Node 24 it reused; the invariant is above: the aborted call and the late token produced no GCS request
      expect(
        fake.log.filter((entry) => entry.metadata && entry.path.endsWith('/token')).length
      ).toBeGreaterThanOrEqual(1)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      rmSync(authEnv.CLOUDSDK_CONFIG, { recursive: true, force: true })
    }
  }, 20000)

  it('N. consumer integration — a plan CAS whose body the server had before the abort: the server commits generation 2; the retry with the old token and previous is refused by the authoritative pre-read before any upload; readPlan sees the committed bytes', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'hpi-transport-'))
    process.env.STORAGE_LOCAL_DATA_DIR = dataDir
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    vi.resetModules()
    gcs = await import('../../api/_lib/gcs-storage.js')
    const store = await import('../../api/_lib/holdings-price-index-store.js')
    const { __resetGcsBreakerForTest } = await import('../../api/_lib/hybrid-store.js')
    try {
      __resetGcsBreakerForTest()
      store.__resetHoldingsPriceIndexStoresForTest()
      const NOW = '2026-09-11T00:00:00.000Z'
      const RUN_ID = store.runIdFrom('2026-06-02', NOW)
      const plan = {
        planHash: '',
        portfolioId: 'golden',
        pipelineStartDate: '2026-06-01',
        calcVersion: 'hpi-v1',
        policyHash: 'ab'.repeat(32),
        revisionOf: null,
        supersedes: null,
        status: 'active',
        abandonReason: null,
        leaseOwner: RUN_ID,
        leaseExpiresAt: '2026-09-11T00:04:00.000Z',
        createdAt: NOW,
        updatedAt: NOW,
      }
      plan.planHash = store.planHashOf(plan)
      const options = (extra = {}) => ({
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        resolvePolicyIdImpl: () => 'policy-golden',
        ...extra,
      })
      expect((await store.createPlan('shadow', 'golden', plan, options())).outcome).toBe('created')
      const { versionToken } = await store.readPlan('shadow', 'golden', plan.planHash, options())
      expect(versionToken).toBe('1')
      const renewed = {
        ...plan,
        leaseExpiresAt: '2026-09-11T00:05:00.000Z',
        updatedAt: '2026-09-11T00:01:00.000Z',
      }
      fake.state.upload = 'hold-response'
      const controller = new AbortController()
      const pending = store.casPlan(
        'shadow',
        'golden',
        plan,
        renewed,
        versionToken,
        options({ signal: controller.signal })
      )
      await waitFor(() =>
        uploads(fake)
          .filter((entry) => entry.query.ifGenerationMatch === '1')
          .some((entry) => entry.bodyEnded)
      )
      controller.abort()
      let caught = null
      try {
        await pending
      } catch (error) {
        caught = error
      }
      expect(caught).toMatchObject({ name: 'AbortError' })
      expect(store.classifyStorageError(caught)).toBe('storage_unavailable')
      fake.state.release() // the server finishes the CAS it already had in full
      fake.state.upload = 'ok'
      const key = store.planKey('shadow', 'golden', plan.planHash)
      expect(fake.objects.get(key)?.generation).toBe(2)
      // the runner's retry with the old token and old previous: refused by the authoritative pre-read, no upload
      const uploadsBefore = uploads(fake).length
      await expect(
        store.casPlan('shadow', 'golden', plan, renewed, versionToken, options())
      ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
      expect(uploads(fake)).toHaveLength(uploadsBefore)
      const after = await store.readPlan('shadow', 'golden', plan.planHash, options())
      expect(after.versionToken).toBe('2')
      expect(after.payload).toEqual(renewed)
      expect(fake.objects.get(key)?.generation).toBe(2)
    } finally {
      delete process.env.STORAGE_LOCAL_DATA_DIR
      delete process.env.GCS_BUCKET_PRIVATE
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('O. branch selection: with a signal the read and the write never go through the SDK bucket / file transport (bucket() is replaced by a probe that throws), without one they do', async () => {
    const client = gcs.__storageClientForTest()
    client.bucket = () => {
      throw new Error('SDK path touched')
    } // instance property shadows the prototype
    try {
      const written = await gcs.gcsWriteIfGeneration(BUCKET, 'o.json', '{"o":1}', 0, {
        contentType: 'application/json',
        signal: new AbortController().signal,
      })
      expect(written.generation).toBe('1')
      const read = await gcs.gcsReadWithVersion(BUCKET, 'o.json', {
        signal: new AbortController().signal,
      })
      expect(read?.body.toString('utf8')).toBe('{"o":1}')
      await expect(gcs.gcsRead(BUCKET, 'o.json')).rejects.toThrow(/SDK path touched/u) // the probe is live: the no-signal path does go through the SDK
    } finally {
      delete client.bucket
    }
  })

  it('P. shared header names are normalised BEFORE the cross-origin filter: a credential client answering with a mixed-case `Authorization` still has it stripped when the redirect leaves the host, while the quota header travels on', async () => {
    const otherhost = await startFakeGcs('localhost')
    const saved = process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT
    try {
      process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT = '1'
      vi.resetModules()
      gcs = await import('../../api/_lib/gcs-storage.js')
      gcs.__storageClientForTest().authClient.getRequestHeaders = async () => ({
        Authorization: 'Bearer must-not-cross',
        'x-goog-user-project': 'quota-project',
      }) // a plain object, mixed case
      await gcs.gcsWrite(BUCKET, 'p.json', '{"p":1}', {
        contentType: 'application/json',
        signal: new AbortController().signal,
      })
      otherhost.objects.set('p.json', fake.objects.get('p.json'))
      fake.state.redirectTo = otherhost.url
      const read = await gcs.gcsReadWithVersion(BUCKET, 'p.json', {
        signal: new AbortController().signal,
      })
      expect(read?.body.toString('utf8')).toBe('{"p":1}')
      const firstHop = fake.log.filter((entry) => entry.query.alt === 'media')
      const crossHop = otherhost.log.filter((entry) => entry.query.alt === 'media')
      expect(firstHop.length).toBe(1)
      expect(crossHop.length).toBe(1)
      expect(firstHop[0].headers.authorization).toBe('Bearer must-not-cross') // sent on the origin …
      expect(crossHop[0].headers.authorization).toBeUndefined() // … never across the host boundary
      expect(crossHop[0].headers['x-goog-user-project']).toBe('quota-project')
    } finally {
      if (saved === undefined) delete process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT
      else process.env.GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT = saved
      fake.state.redirectTo = null
      await otherhost.close()
    }
  })

  it('Q. a transient failure keeps its identity at the top level: an HTTP 503 and a headers deadline both surface `code` / `status` on the error the caller catches, and the HPI consumer classifies them storage_unavailable (class 2)', async () => {
    const { classifyStorageError } = await import('../../api/_lib/holdings-price-index-store.js')
    await gcs.gcsWrite(BUCKET, 'q.json', '{"q":1}', { contentType: 'application/json' })
    fake.state.mediaStatus = 503
    let caught = null
    try {
      await gcs.gcsRead(BUCKET, 'q.json', { signal: new AbortController().signal })
    } catch (error) {
      caught = error
    }
    fake.state.mediaStatus = null
    expect(String(caught?.message)).toMatch(/transient failure .* retry suggested/u)
    expect(caught?.code).toBe(503)
    expect(caught?.status).toBe(503)
    expect(classifyStorageError(caught)).toBe('storage_unavailable')
    // the headers deadline, same shape
    process.env.GCS_SDK_REQUEST_TIMEOUT_MS = '200'
    vi.resetModules()
    const fresh = await import('../../api/_lib/gcs-storage.js')
    try {
      fake.state.holdMedia = true
      caught = null
      try {
        await fresh.gcsRead(BUCKET, 'q.json', { signal: new AbortController().signal })
      } catch (error) {
        caught = error
      }
      expect(caught?.code).toBe('ETIMEDOUT')
      expect(classifyStorageError(caught)).toBe('storage_unavailable')
    } finally {
      fake.state.holdMedia = false
      if (fake.state.mediaResponse) {
        fake.state.mediaResponse.destroy()
        fake.state.mediaResponse = null
      }
      delete process.env.GCS_SDK_REQUEST_TIMEOUT_MS
    }
  })

  it("F. the IdempotencyStrategy values gcs-storage mirrors are the SDK's", () => {
    expect(IdempotencyStrategy.RetryAlways).toBe(0)
    expect(IdempotencyStrategy.RetryConditional).toBe(1)
    expect(IdempotencyStrategy.RetryNever).toBe(2)
  })
})

// `check:gcs-write-generation` selects this block by its title (tests/scripts/verify-chain-wiring.test.js pins both)
describe('gcs-storage · write-generation (#1119)', () => {
  // GCS generations are not consecutive. With a step of 1 "our own" would always equal "expected + 1", and a token
  // guessed from the precondition instead of read from the upload response would pass every assertion below.
  beforeEach(() => {
    fake.state.generationStep = 100
  })

  it('R. the version token is the generation THIS upload created: another writer commits before the caller has the result → the token is still our own, the next CAS on it is 412, and the other writer’s bytes stay (both transports)', async () => {
    for (const [transport, extra] of [
      ['sdk', () => ({})],
      ['signal', () => ({ signal: new AbortController().signal })],
    ]) {
      const key = `r-${transport}.json`
      const opts = () => ({ contentType: 'application/json', ...extra() })
      const otherWriter = (name) => {
        const current = fake.objects.get(name)
        fake.objects.set(name, {
          ...current,
          body: Buffer.from('{"writer":"other"}'),
          generation: current.generation + 1,
        })
      }
      // create-only (generation 0): our object is generation 100, the other writer's is 101
      fake.state.afterCommit = { name: key, run: otherWriter }
      const created = await gcs.gcsWriteIfGeneration(
        BUCKET,
        key,
        '{"writer":"us","rev":1}',
        0,
        opts()
      )
      expect(fake.objects.get(key)?.generation, transport).toBe(101) // the other writer really was in between
      expect(created, transport).toMatchObject({ generation: '100', etag: 'etag-100' })
      await expect(
        gcs.gcsWriteIfGeneration(
          BUCKET,
          key,
          '{"writer":"us","rev":2}',
          created.generation,
          opts()
        ),
        transport
      ).rejects.toMatchObject({ name: 'ConditionFailed', code: 'PRECONDITION_FAILED', status: 412 })
      expect(fake.objects.get(key)?.body.toString('utf8'), transport).toBe('{"writer":"other"}')
      // a CAS update: we read generation 101, our write is 201, the other writer's is 202
      const read = await gcs.gcsReadWithVersion(BUCKET, key, extra())
      expect(read?.generation, transport).toBe('101')
      fake.state.afterCommit = { name: key, run: otherWriter }
      const updated = await gcs.gcsWriteIfGeneration(
        BUCKET,
        key,
        '{"writer":"us","rev":3}',
        read?.generation,
        opts()
      )
      expect(fake.objects.get(key)?.generation, transport).toBe(202)
      expect(updated, transport).toMatchObject({ generation: '201', etag: 'etag-201' })
      await expect(
        gcs.gcsWriteIfGeneration(
          BUCKET,
          key,
          '{"writer":"us","rev":4}',
          updated.generation,
          opts()
        ),
        transport
      ).rejects.toMatchObject({ name: 'ConditionFailed', status: 412 })
      expect(fake.objects.get(key)?.generation, transport).toBe(202)
      expect(fake.objects.get(key)?.body.toString('utf8'), transport).toBe('{"writer":"other"}')
      // an unconditioned write reports its own generation too
      fake.state.afterCommit = { name: key, run: otherWriter }
      const plain = await gcs.gcsWrite(BUCKET, key, '{"writer":"us","rev":5}', opts())
      expect(fake.objects.get(key)?.generation, transport).toBe(303)
      expect(plain, transport).toMatchObject({ generation: '302', etag: 'etag-302' })
    }
  })

  it('S. an upload response without a generation: a preconditioned SDK write rejects — after exactly one upload, neither a conflict nor a transient — and an unconditioned write, already stored, stays a success with generation null and no further request', async () => {
    for (const [label, patch] of [
      ['absent', { generation: undefined }],
      ['null', { generation: null }],
      ['empty', { generation: '' }],
    ]) {
      fake.state.uploadResponsePatch = patch
      for (const [kind, expectedGeneration] of [
        ['create', 0],
        ['update', 100],
      ]) {
        const before = gcsRequests(fake).length
        let caught = null
        try {
          await gcs.gcsWriteIfGeneration(
            BUCKET,
            `s-${label}.json`,
            `{"${kind}":1}`,
            expectedGeneration,
            {
              contentType: 'application/json',
            }
          )
        } catch (error) {
          caught = error
        }
        expect(caught, `${label} ${kind}`).toBeInstanceOf(Error)
        expect(caught.message, `${label} ${kind}`).toMatch(/did not return a generation/u)
        expect(caught.message, `${label} ${kind}`).not.toMatch(/retry suggested/u)
        expect(caught.code, `${label} ${kind}`).not.toBe('PRECONDITION_FAILED')
        // the server did store it, once: the error says the token is unknown, it does not re-send the write
        expect(gcsRequests(fake).length - before, `${label} ${kind}`).toBe(1)
        expect(fake.objects.get(`s-${label}.json`)?.body.toString('utf8')).toBe(`{"${kind}":1}`)
      }
      // gcsWrite carrying ifGenerationMatch is preconditioned as well
      await expect(
        gcs.gcsWrite(BUCKET, `s-${label}.json`, '{"viaWrite":1}', {
          contentType: 'application/json',
          ifGenerationMatch: 200,
        }),
        label
      ).rejects.toThrow(/did not return a generation/u)
      const before = gcsRequests(fake).length
      const plain = await gcs.gcsWrite(BUCKET, `s-${label}-plain.json`, '{"plain":1}', {
        contentType: 'application/json',
        cacheControl: 'no-store',
      })
      expect(plain, label).toEqual({
        key: `s-${label}-plain.json`,
        bucketName: BUCKET,
        contentType: 'application/json',
        cacheControl: 'no-store',
        public: false,
        etag: 'etag-100',
        generation: null,
      })
      expect(fake.objects.get(`s-${label}-plain.json`)?.body.toString('utf8')).toBe('{"plain":1}')
      expect(gcsRequests(fake).length - before, label).toBe(1)
    }
  })

  it('T. end to end — device B saves holdings while device A’s save is still in flight: A’s version is A’s own, A’s next save is a conflict (409) and B’s holdings are still the online version', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'holdings-transport-'))
    for (const [name, value] of Object.entries({
      STORAGE_LOCAL_DATA_DIR: dataDir,
      GCS_BUCKET_PRIVATE: BUCKET,
      STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: 'gcs',
      STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS: 'false',
      STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS: 'false',
    }))
      vi.stubEnv(name, value)
    vi.resetModules()
    try {
      const { default: handler } = await import('../../api/brain.js')
      const sync = await import('../../src/lib/holdingsSync.js')
      const KEY = 'holdings.json'
      const saves = []
      const fetchImpl = async (_url, init) => {
        const body = JSON.parse(init.body)
        const res = {
          statusCode: 200,
          payload: null,
          setHeader() {},
          end() {},
          status(code) {
            this.statusCode = code
            return this
          },
          json(payload) {
            this.payload = payload
            return payload
          },
        }
        await handler({ method: 'POST', body, headers: {} }, res)
        if (body.action === 'save-holdings')
          saves.push({
            qty: body.data[0].qty,
            status: res.statusCode,
            version: res.payload?.version,
          })
        return {
          ok: res.statusCode < 400,
          status: res.statusCode,
          json: async () => res.payload,
        }
      }
      const device = () => {
        const items = new Map()
        const storage = {
          getItem: (key) => items.get(key) ?? null,
          setItem: (key, value) => items.set(key, String(value)),
          removeItem: (key) => items.delete(key),
        }
        return {
          async load() {
            const cloud = await sync.fetchCloudHoldingsSnapshot({ fetchImpl })
            sync.writeHoldingsSyncMeta(
              'me',
              sync.createCleanHoldingsSyncMeta(cloud.version, cloud.holdings),
              storage
            )
            return cloud
          },
          save: (qty) =>
            sync.saveVersionedHoldings({
              portfolioId: 'me',
              holdings: [{ code: '2330', name: '台積電', qty, cost: 100, type: '股票' }],
              fetchImpl,
              storage,
            }),
        }
      }
      const online = () => ({
        generation: fake.objects.get(KEY)?.generation,
        qty: JSON.parse(fake.objects.get(KEY)?.body.toString('utf8') || '[]')[0]?.qty,
      })
      const deviceA = device()
      const deviceB = device()

      await deviceA.load()
      expect((await deviceA.save(1)).status).toBe('saved')
      expect(online()).toEqual({ generation: 100, qty: 1 })

      // A saves 2; the server has committed it but A has no answer yet when B loads (and sees 2) and saves 30
      let saveOfB = null
      fake.state.afterCommit = {
        name: KEY,
        run: async () => {
          const seen = await deviceB.load()
          const saved = await deviceB.save(30)
          saveOfB = { seenQty: seen.holdings[0].qty, seenVersion: seen.version, ...saved }
        },
      }
      const secondOfA = await deviceA.save(2)
      expect(saveOfB).toMatchObject({ seenQty: 2, seenVersion: '200', status: 'saved' })
      expect(online()).toEqual({ generation: 300, qty: 30 })
      expect(secondOfA.status).toBe('saved')
      expect(secondOfA.meta.baseVersion).toBe('200') // A's own write, not B's generation 300

      // A edits again without reloading: it must be told, not overwrite B
      const thirdOfA = await deviceA.save(4)
      expect(thirdOfA.status).toBe('conflict')
      expect(thirdOfA.cloudHoldings[0].qty).toBe(30)
      expect(thirdOfA.meta.conflict).toMatchObject({ kind: 'concurrent', cloudVersion: '300' })
      expect(online()).toEqual({ generation: 300, qty: 30 })
      expect(saves).toEqual([
        { qty: 1, status: 200, version: '100' },
        { qty: 30, status: 200, version: '300' },
        { qty: 2, status: 200, version: '200' },
        { qty: 4, status: 409, version: undefined },
      ])
    } finally {
      vi.unstubAllEnvs()
      rmSync(dataDir, { recursive: true, force: true })
    }
  }, 20000)

  it('U. local cache — a hybrid CAS write caches our payload under our own generation, not under the generation another server wrote in between; the next read adopts the other writer’s payload instead of skipping it as already cached', async () => {
    const dataDir = mkdtempSync(path.join(os.tmpdir(), 'holdings-cache-'))
    for (const [name, value] of Object.entries({
      STORAGE_LOCAL_DATA_DIR: dataDir,
      GCS_BUCKET_PRIVATE: BUCKET,
      STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: 'gcs',
      STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS: 'false',
      STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS: 'false',
    }))
      vi.stubEnv(name, value)
    vi.resetModules()
    try {
      const { writePortfolioHoldingsIfVersion, readBrainObjectWithMeta } =
        await import('../../api/_lib/brain-store.js')
      const { createFlatDataPathResolver } = await import('../../api/_lib/hybrid-store.js')
      const { readLocalSidecar } = await import('../../api/_lib/local-json-store.js')
      const KEY = 'holdings.json'
      const filePath = createFlatDataPathResolver(dataDir)(KEY)
      const cached = async () => ({
        payload: JSON.parse(readFileSync(filePath, 'utf8')),
        generation: (await readLocalSidecar(filePath))?.remoteGeneration,
      })
      const ours = [{ code: '2330', qty: 2 }]
      const theirs = [{ code: '2454', qty: 30 }]
      fake.state.afterCommit = {
        name: KEY,
        run: (name) => {
          // another server: it shares the bucket, not this process's local cache
          const current = fake.objects.get(name)
          fake.objects.set(name, {
            ...current,
            body: Buffer.from(JSON.stringify(theirs)),
            generation: current.generation + 1,
          })
        },
      }
      const written = await writePortfolioHoldingsIfVersion(ours, null)
      expect(fake.objects.get(KEY)?.generation).toBe(101)
      expect(written.versionToken).toBe('100')
      expect(await cached()).toEqual({ payload: ours, generation: '100' })
      const read = await readBrainObjectWithMeta(KEY)
      expect(read.payload).toEqual(theirs)
      expect(await cached()).toEqual({ payload: theirs, generation: '101' })
    } finally {
      vi.unstubAllEnvs()
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('V. every other store family that hands out a write token (singleton, append-log, tracked-stocks) hands out its own write’s generation — on create and on update — and the next CAS on it is refused', async () => {
    vi.stubEnv('GCS_BUCKET_PRIVATE', BUCKET)
    vi.resetModules()
    try {
      const { createSingletonStore } = await import('../../api/_lib/singleton-store.js')
      const { createAppendLogStore } = await import('../../api/_lib/append-log-store.js')
      const { writeTrackedStocksIfVersion } = await import('../../api/_lib/tracked-stocks-store.js')
      const policy = { primary: 'gcs', shadowRead: false, shadowWrite: false }
      const singleton = createSingletonStore({
        keyspaceId: 'write-generation.singleton',
        resolveStoragePolicy: () => policy,
        access: 'private',
        bucketClass: 'private',
        contentType: 'application/json',
        cacheControl: 'no-store',
        vercelKey: () => 'v/singleton.json',
        gcsKey: () => 'v/singleton.json',
      })
      const log = createAppendLogStore('daily_snapshot_log')
      const tracked = (revision) => ({ stocks: [{ code: '2330', name: `rev-${revision}` }] })
      const otherWriter = (name) => {
        const current = fake.objects.get(name)
        fake.objects.set(name, {
          ...current,
          body: Buffer.from('{"writer":"other"}'),
          generation: current.generation + 1,
        })
      }
      for (const [family, key, conflictCode, write] of [
        [
          'singleton',
          'v/singleton.json',
          'PRECONDITION_FAILED',
          async (revision, token) =>
            (await singleton.writeIfVersion({}, { revision }, token)).generation,
        ],
        [
          'append-log',
          'logs/daily-snapshot-2026-11.jsonl',
          'VERSION_CONFLICT',
          async (revision, token) =>
            (
              await log.writeIfVersion(
                'logs/daily-snapshot-2026-11.jsonl',
                `{"revision":${revision}}\n`,
                token,
                { storagePolicyOverride: policy }
              )
            ).versionToken,
        ],
        [
          'tracked-stocks',
          'tracked-stocks/me/latest.json',
          'VERSION_CONFLICT',
          async (revision, token) =>
            (
              await writeTrackedStocksIfVersion('me', tracked(revision), token, {
                storagePolicyOverride: policy,
              })
            ).versionToken,
        ],
      ]) {
        // create: our object is generation 100, the other writer's is 101; update: ours is 201, theirs is 202
        for (const [operation, base, ours, theirs] of [
          ['create', null, '100', 101],
          ['update', '101', '201', 202],
        ]) {
          const label = `${family} ${operation}`
          fake.state.afterCommit = { name: key, run: otherWriter }
          const token = await write(theirs, base)
          expect(fake.objects.get(key)?.generation, label).toBe(theirs) // the other writer really was in between
          expect(token, label).toBe(ours)
          await expect(write(theirs + 1, token), label).rejects.toMatchObject({
            code: conflictCode,
          })
          expect(fake.objects.get(key)?.generation, label).toBe(theirs)
          expect(fake.objects.get(key)?.body.toString('utf8'), label).toBe('{"writer":"other"}')
        }
        expect(await write(9, '202'), family).toBe('302') // the refusals were the token, not a store that cannot write
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('W. the SDK retries a preconditioned write whose connection was reset: the token is the generation of the stored attempt, not of the writer that came right after it', async () => {
    await gcs.gcsWriteIfGeneration(BUCKET, 'w.json', '{"rev":1}', 0, {
      contentType: 'application/json',
    })
    fake.state.resetUploads = 1
    fake.state.afterCommit = {
      name: 'w.json',
      run: (name) => {
        const current = fake.objects.get(name)
        fake.objects.set(name, {
          ...current,
          body: Buffer.from('{"writer":"other"}'),
          generation: current.generation + 1,
        })
      },
    }
    const before = uploads(fake).length
    const updated = await gcs.gcsWriteIfGeneration(BUCKET, 'w.json', '{"rev":2}', 100, {
      contentType: 'application/json',
    })
    expect(uploads(fake).length - before).toBe(2) // reset once, then stored
    expect(fake.objects.get('w.json')?.generation).toBe(201)
    expect(updated.generation).toBe('200')
    await expect(
      gcs.gcsWriteIfGeneration(BUCKET, 'w.json', '{"rev":3}', updated.generation, {
        contentType: 'application/json',
      })
    ).rejects.toMatchObject({ name: 'ConditionFailed', status: 412 })
    expect(fake.objects.get('w.json')?.body.toString('utf8')).toBe('{"writer":"other"}')
  }, 15000)
})

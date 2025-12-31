// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { signAuthClaim } from '../../api/_lib/portfolio-policy.js'

const OPERATOR_TOKEN = 'silent-drop-mute-operator-token'
const CRON_TOKEN = 'silent-drop-mute-cron-token'
const CLAIM_SECRET = 'silent-drop-mute-claim-secret'

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end() {
      return this
    },
  }
}

function createRequest({ headers = {}, body = {} } = {}) {
  return { method: 'POST', headers: { host: '127.0.0.1:3000', ...headers }, body }
}

/**
 * These tests exercise the DEFAULT export; the pre-existing suite imports the named `handler` and so
 * bypasses the wrapper entirely.
 *
 * This is a separately deployed port-3000 endpoint that writes the same global mute store as the bridge
 * route. Reachability does not depend on whether the dashboard currently links to it, so the endpoint
 * itself must enforce the operator boundary. Assertions read the real local store rather than observing
 * a mock call: a rejected request is only safe when the persisted value is unchanged.
 */
describe('api/silent-drop-mute · operator boundary and attribution', () => {
  const saved = {}
  let storageRoot
  let addSilentDropMuteSpy

  beforeEach(async () => {
    vi.resetModules()
    storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'silent-drop-mute-auth-'))
    for (const key of [
      'BRIDGE_AUTH_TOKEN',
      'BRIDGE_INTERNAL_TOKEN',
      'CRON_SECRET',
      'PORTFOLIO_AUTH_SECRET',
      'NODE_ENV',
      'STORAGE_LOCAL_DATA_DIR',
      'STORAGE_PRIMARY_SILENT_DROP_MUTE',
      'STORAGE_SHADOW_READ_SILENT_DROP_MUTE',
      'STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE',
    ]) {
      saved[key] = process.env[key]
    }
    process.env.BRIDGE_AUTH_TOKEN = OPERATOR_TOKEN
    process.env.CRON_SECRET = CRON_TOKEN
    process.env.PORTFOLIO_AUTH_SECRET = CLAIM_SECRET
    process.env.NODE_ENV = 'production'
    process.env.STORAGE_LOCAL_DATA_DIR = storageRoot
    process.env.STORAGE_PRIMARY_SILENT_DROP_MUTE = 'local'
    process.env.STORAGE_SHADOW_READ_SILENT_DROP_MUTE = 'false'
    process.env.STORAGE_SHADOW_WRITE_SILENT_DROP_MUTE = 'false'
    delete process.env.BRIDGE_INTERNAL_TOKEN
    const muteStore = await import('../../api/_lib/silent-drop-mute-store.js')
    addSilentDropMuteSpy = vi.spyOn(muteStore, 'addSilentDropMute')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(storageRoot, { recursive: true, force: true })
  })

  function readMuteStore() {
    const filePath = path.join(storageRoot, 'silent-drop-mutes.json')
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null
  }

  async function postMute({ headers = {}, body }) {
    const { default: handler } = await import('../../api/silent-drop-mute.js')
    const res = createMockResponse()
    await handler(
      createRequest({
        headers,
        body,
      }),
      res
    )
    return res
  }

  async function seedOperatorMute(reason = 'operator baseline') {
    const res = await postMute({
      headers: { authorization: `Bearer ${OPERATOR_TOKEN}` },
      body: { source: 'test-baseline', reason },
    })
    expect(res.statusCode).toBe(200)
    return readMuteStore()
  }

  it('accepts an operator and records the value actually persisted', async () => {
    const res = await postMute({
      headers: { authorization: `Bearer ${OPERATOR_TOKEN}` },
      body: { source: 'operator', reason: 'authorised operator' },
    })

    expect(res.statusCode).toBe(200)
    expect(addSilentDropMuteSpy).toHaveBeenCalledTimes(1)
    expect(readMuteStore()?.entries).toEqual([
      expect.objectContaining({
        source: 'operator',
        reason: 'authorised operator',
        addedBy: 'api:operator',
      }),
    ])
  })

  it('does not let a request header choose the attribution', async () => {
    const res = await postMute({
      headers: {
        authorization: `Bearer ${OPERATOR_TOKEN}`,
        'x-agent-bridge-actor': 'demoinsider-chairwoman',
        'x-forwarded-user': 'somebody-else',
      },
      body: { source: 'operator', reason: 'spoof attribution' },
    })

    expect(res.statusCode).toBe(200)
    expect(addSilentDropMuteSpy).toHaveBeenCalledTimes(1)
    const [persisted] = readMuteStore()?.entries || []
    expect(persisted?.addedBy).toBe('api:operator')
    expect(persisted?.addedBy).not.toContain('demoinsider')
    expect(persisted?.addedBy).not.toContain('somebody-else')
  })

  it('rejects a signed dashboard principal without changing the store', async () => {
    const before = await seedOperatorMute()
    const callsBefore = addSilentDropMuteSpy.mock.calls.length
    const claim = signAuthClaim({ userId: 'xiaokui', role: 'admin' }, { secret: CLAIM_SECRET })

    const res = await postMute({
      headers: { cookie: `pf_auth_claim=${encodeURIComponent(claim)}` },
      body: { source: 'dashboard', reason: 'signed principal attempt' },
    })

    expect(res.statusCode).toBe(403)
    expect(res.payload).toEqual({ error: 'Forbidden' })
    expect(addSilentDropMuteSpy).toHaveBeenCalledTimes(callsBefore)
    expect(readMuteStore()).toEqual(before)
  })

  it('rejects a cron-only credential without changing the store', async () => {
    const before = await seedOperatorMute()
    const callsBefore = addSilentDropMuteSpy.mock.calls.length

    const res = await postMute({
      headers: { authorization: `Bearer ${CRON_TOKEN}` },
      body: { source: 'cron', reason: 'cron attempt' },
    })

    expect(res.statusCode).toBe(403)
    expect(res.payload).toEqual({ error: 'Forbidden' })
    expect(addSilentDropMuteSpy).toHaveBeenCalledTimes(callsBefore)
    expect(readMuteStore()).toEqual(before)
  })

  it('rejects an anonymous caller without creating a store', async () => {
    const res = await postMute({
      body: { source: 'anonymous', reason: 'anonymous attempt' },
    })

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(addSilentDropMuteSpy).not.toHaveBeenCalled()
    expect(readMuteStore()).toBeNull()
  })
})

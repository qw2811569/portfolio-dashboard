// @vitest-environment node
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ConfigError,
  createPreviewServer,
  resolveAuthConfig,
} from '../../scripts/local-preview-server.mjs'

const SCRIPT = fileURLToPath(new URL('../../scripts/set-login-password.py', import.meta.url))
const PREVIEW = fileURLToPath(new URL('../../scripts/local-preview-server.mjs', import.meta.url))
const SECOND = 1000
const MINUTE = 60 * SECOND
const EXPECTED_MODE = 0o600
const randomPassword = () => crypto.randomBytes(24).toString('base64')
const basic = (password, user = 'podcast') =>
  `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`

let home
let loginFile
let dist

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pd32-login-'))
  loginFile = path.join(home, '.config', 'jcv', 'portfolio-dashboard', 'login-podcast.json')
  dist = path.join(home, 'dist')
  fs.mkdirSync(dist)
  fs.writeFileSync(path.join(dist, 'index.html'), '<title>Preview</title>')
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

function runPython(input, args = [], program) {
  return spawnSync(
    '/usr/bin/python3',
    ['-I', '-B', ...(program ? ['-c', program] : [SCRIPT]), ...args],
    {
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: home },
      input,
    }
  )
}

function assertPrivate(result, password) {
  // Compare booleans so that even a failed assertion cannot print the supplied password.
  expect((result.stdout ?? '').includes(password) || (result.stderr ?? '').includes(password)).toBe(
    false
  )
}

function setPassword(password, ending = '\n', args = []) {
  const result = runPython(`${password}${ending}`, args)
  assertPrivate(result, password)
  expect(result.status).toBe(0)
  expect(result.stdout === 'OK\n').toBe(true)
  expect(result.stderr === '').toBe(true)
  expect(fs.existsSync(loginFile)).toBe(true)
}

function mode(file) {
  return fs.statSync(file).mode & 0o777
}

function makeAuthEnv(file, legacyPassword) {
  const htpasswd = path.join(home, 'htpasswd')
  const secret = path.join(home, 'proxy-secret')
  const hash = crypto.createHash('sha1').update(legacyPassword).digest('base64')
  fs.writeFileSync(htpasswd, `backup:{SHA}${hash}\npodcast:{SHA}${hash}\n`, { mode: 0o600 })
  fs.writeFileSync(secret, crypto.randomBytes(16).toString('hex'), { mode: 0o600 })
  return {
    PD_PREVIEW_LOGIN_FILE: file,
    PD_PREVIEW_HTPASSWD_FILE: htpasswd,
    PD_PREVIEW_PROXY_SECRET_FILE: secret,
  }
}

function createPreview({
  file = loginFile,
  now,
  legacyPassword = randomPassword(),
  withAuth = true,
} = {}) {
  const env = withAuth ? makeAuthEnv(file, legacyPassword) : { PD_PREVIEW_LOGIN_FILE: file }
  const auth = resolveAuthConfig({}, env)
  return createPreviewServer({ root: dist, port: 3002, auth, now })
}

function request(
  preview,
  { authorization, remoteAddress = '127.0.0.1', url = '/', host = 'preview.invalid' } = {}
) {
  // Invoke the server's actual request listener with streams, without binding any socket.
  const headers = { host }
  if (authorization !== undefined) headers.authorization = authorization
  const req = Object.assign(Readable.from([]), {
    method: 'GET',
    headers,
    socket: { remoteAddress },
    url,
  })
  return new Promise((resolve) => {
    const res = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
    })
    const reply = { headers: {} }
    res.setHeader = (name, value) => {
      reply.headers[name.toLowerCase()] = value
    }
    res.writeHead = (status, values) => {
      reply.status = status
      for (const [name, value] of Object.entries(values)) res.setHeader(name, value)
      res.headersSent = true
    }
    res.once('finish', () => resolve(reply))
    preview.emit('request', req, res)
  })
}

function stubUpstream() {
  return vi.spyOn(http, 'request').mockImplementation((_options, callback) => {
    const req = new PassThrough()
    const res = Object.assign(Readable.from(['{}']), { statusCode: 200, headers: {} })
    req.once('finish', () => callback(res))
    return req
  })
}

describe('PD-32 password setter', () => {
  it('writes one private PBKDF2 record, preserves existing directories and uses a new salt', () => {
    const password = `${randomPassword()} 密碼🧪 `
    fs.mkdirSync(path.join(home, '.config'), { mode: 0o750 })
    setPassword(password, '\r\nignored second line\n', ['--user', 'podcast'])

    const first = fs.readFileSync(loginFile, 'utf8')
    expect(first.includes(password)).toBe(false)
    expect(first.split('\n').length).toBe(2)
    const { user, alg, iterations, salt, hash } = JSON.parse(first)
    expect({ user, alg, iterations }).toEqual({
      user: 'podcast',
      alg: 'pbkdf2-sha256',
      iterations: 210000,
    })
    expect(Buffer.from(salt, 'base64').length).toBe(16)
    expect(Buffer.from(hash, 'base64').length).toBe(32)
    expect(
      crypto
        .pbkdf2Sync(password, Buffer.from(salt, 'base64'), 210000, 32, 'sha256')
        .toString('base64') === hash
    ).toBe(true)
    expect(mode(loginFile)).toBe(EXPECTED_MODE)
    expect(mode(path.dirname(loginFile))).toBe(0o700)
    expect(mode(path.join(home, '.config', 'jcv'))).toBe(0o700)
    expect(mode(path.join(home, '.config'))).toBe(0o750)

    setPassword(password)
    const second = fs.readFileSync(loginFile, 'utf8')
    expect(second.includes(password)).toBe(false)
    expect(JSON.parse(second).salt !== salt).toBe(true)
    expect(mode(loginFile)).toBe(EXPECTED_MODE)
    expect(fs.readdirSync(path.dirname(loginFile))).toEqual(['login-podcast.json'])
  })

  it('accepts both length boundaries and refuses invalid arguments and passwords', () => {
    const password = randomPassword()
    const cases = [
      { input: '', message: /at least 4/ },
      { input: '\n', message: /at least 4/ },
      { input: `${'🧪'.repeat(3)}\n`, message: /at least 4/ },
      { input: `${'a'.repeat(257)}\n`, message: /at most 256/ },
      { input: `${'🧪'.repeat(257)}\n`, message: /at most 256/ },
      { input: `${password}\t\n`, message: /control character/ },
      { input: `${password}\u0085\n`, message: /control character/ },
      { input: `${password}\u0000\n`, message: /control character/ },
      { input: `${password}\r`, message: /control character/ },
      { input: Buffer.from([0xff, 0x0a]), message: /valid UTF-8/ },
      { input: `${password}\n`, args: ['--user', 'backup'], message: /Usage/ },
      { input: `${password}\n`, args: ['--user', 'podcast', '--extra'], message: /Usage/ },
      { input: `${password}\n`, args: ['--help'], message: /Usage/ },
    ]
    for (const { input, args, message } of cases) {
      const result = runPython(input, args)
      assertPrivate(result, password)
      if (typeof input === 'string' && input.trim().length) assertPrivate(result, input.trim())
      expect(result.status).toBe(1)
      expect(result.stdout === '').toBe(true)
      expect(message.test(result.stderr)).toBe(true)
      expect(fs.existsSync(loginFile)).toBe(false)
    }
    setPassword(password.slice(0, 4), '')
    setPassword('🧪'.repeat(256), '\r\n')
  })

  it('bounds the stdin read before decoding', () => {
    const result = runPython(
      '🧪'.repeat(257),
      [],
      `
import os, runpy, sys
from types import SimpleNamespace
stdin = sys.stdin.buffer
def readline(limit=-1):
    if limit != 1027:
        os._exit(7)
    return stdin.readline(limit)
sys.stdin = SimpleNamespace(buffer=SimpleNamespace(readline=readline))
sys.argv = [${JSON.stringify(SCRIPT)}]
runpy.run_path(sys.argv[0], run_name='__main__')
`
    )
    expect(result.status).toBe(1)
    expect(result.stdout === '').toBe(true)
    expect(result.stderr === 'Password must have at most 256 characters.\n').toBe(true)
  })

  it.each(['fsync', 'replace'])(
    'cleans partial writes and keeps the old file if %s fails',
    (operation) => {
      const oldPassword = randomPassword()
      const newPassword = randomPassword()
      setPassword(oldPassword)
      const oldRecord = fs.readFileSync(loginFile)
      const failed = runPython(
        `${newPassword}\n`,
        [],
        `
import os, runpy, stat, sys
from pathlib import Path
from unittest.mock import patch
os.umask(0o200)
marker = sys.stdin.buffer.peek().splitlines()[0].decode('utf-8')
target = Path(${JSON.stringify(loginFile)})
def fail(*args):
    if ${JSON.stringify(operation)} == 'fsync':
        metadata = os.fstat(args[0])
    else:
        source, destination = map(Path, args)
        if source.parent != target.parent or destination != target or target.read_bytes() == source.read_bytes():
            os._exit(7)
        metadata = source.stat()
    if metadata.st_size <= 0 or stat.S_IMODE(metadata.st_mode) != 0o600:
        os._exit(7)
    raise OSError(marker)
sys.argv = [${JSON.stringify(SCRIPT)}]
with patch.object(os, ${JSON.stringify(operation)}, fail):
    runpy.run_path(sys.argv[0], run_name='__main__')
`
      )
      assertPrivate(failed, newPassword)
      expect(failed.status).toBe(1)
      expect(failed.stdout === '').toBe(true)
      expect(failed.stderr === 'Could not save the podcast login file.\n').toBe(true)
      expect(fs.readFileSync(loginFile).equals(oldRecord)).toBe(true)
      expect(fs.readdirSync(path.dirname(loginFile))).toEqual(['login-podcast.json'])
    }
  )
})

describe('PD-32 preview login', () => {
  it('accepts the Python password and forwards the podcast identity, with no Basic header upstream', async () => {
    const podcastPassword = `${randomPassword()}:臺🧪`
    setPassword(podcastPassword)
    const preview = createPreview()
    const compare = vi.spyOn(crypto, 'timingSafeEqual')
    const upstream = stubUpstream()

    const denied = await request(preview, {
      authorization: basic(randomPassword()),
      url: '/api/test',
    })
    expect(denied.status).toBe(401)
    expect(upstream.mock.calls.length).toBe(0)
    const accepted = await request(preview, {
      authorization: basic(podcastPassword),
      url: '/api/test',
    })
    expect(accepted.status).toBe(200)
    expect(compare.mock.calls.length).toBe(2)
    expect(upstream.mock.calls.length).toBe(1)
    const [{ headers, path: target }] = upstream.mock.calls[0]
    expect(target).toBe('/api/test')
    expect(headers['x-jcv-authenticated-user']).toBe('podcast')
    expect(Object.hasOwn(headers, 'authorization')).toBe(false)
    expect(accepted.headers['cache-control']).toBe('no-store')
  })

  it('leaves htpasswd in charge when the option is empty and cannot enable API by itself', async () => {
    const legacyPassword = randomPassword()
    const preview = createPreview({ file: '', legacyPassword })
    expect((await request(preview, { authorization: basic(legacyPassword) })).status).toBe(200)
    const noAuth = createPreview({ withAuth: false })
    expect((await request(noAuth, { host: 'localhost' })).status).toBe(200)
    expect((await request(noAuth, { authorization: basic(legacyPassword) })).status).toBe(403)
  })

  it('fails closed for bad files, logs only a reason and still serves the fallback account', async () => {
    const legacyPassword = randomPassword()
    const password = randomPassword()
    const preview = createPreview({ legacyPassword })
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const check = async (reason, auth = basic(legacyPassword)) => {
      expect((await request(preview, { authorization: auth })).status).toBe(401)
      const report = JSON.parse(stderr.mock.calls.at(-1)?.[0] ?? '{}')
      expect(report.event === 'podcast-login-unavailable').toBe(true)
      expect(report.reason === reason).toBe(true)
      expect(
        (await request(preview, { authorization: basic(legacyPassword, 'backup') })).status
      ).toBe(200)
    }

    await check('檔案不存在')
    const missingLogs = stderr.mock.calls.length
    await check('檔案不存在')
    expect(stderr.mock.calls.length).toBe(missingLogs)
    fs.mkdirSync(loginFile, { recursive: true, mode: 0o700 })
    await check('不是一般檔')
    fs.rmdirSync(loginFile)
    fs.writeFileSync(loginFile, password, { mode: EXPECTED_MODE })
    await check('JSON 格式不符')
    expect(
      stderr.mock.calls.some(([line]) => line.includes(password) || line.includes(loginFile))
    ).toBe(false)

    setPassword(password)
    const authorization = basic(password)
    const open = vi.spyOn(fs, 'openSync')
    expect((await request(preview, { authorization })).status).toBe(200)
    expect(
      open.mock.calls.some(
        ([file, flags]) => file === loginFile && (flags & fs.constants.O_NONBLOCK) !== 0
      )
    ).toBe(true)
    fs.chmodSync(loginFile, 0o640)
    await check('權限超出 0600', authorization)
    fs.chmodSync(loginFile, EXPECTED_MODE)
    expect((await request(preview, { authorization })).status).toBe(200)
    fs.unlinkSync(loginFile)
    await check('檔案不存在', authorization)
  })

  it.each([
    ['wrong user', { user: 'other' }],
    ['wrong algorithm', { alg: 'sha256' }],
    ['wrong iteration count', { iterations: 1 }],
    ['short salt', { salt: 'AA==' }],
    ['malformed base64 salt', ({ salt }) => ({ salt: `!${salt}` })],
    ['short hash', { hash: 'AA==' }],
    ['malformed base64 hash', ({ hash }) => ({ hash: `!${hash}` })],
    [
      'oversize file',
      (record) => ({
        padding: ' '.repeat(1025 - Buffer.byteLength(JSON.stringify({ ...record, padding: '' }))),
      }),
    ],
  ])('refuses %s before doing PBKDF2', async (_name, change) => {
    const password = randomPassword()
    setPassword(password)
    const record = JSON.parse(fs.readFileSync(loginFile, 'utf8'))
    Object.assign(record, typeof change === 'function' ? change(record) : change)
    fs.writeFileSync(loginFile, JSON.stringify(record))
    const derive = vi.spyOn(crypto, 'pbkdf2Sync')
    vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const preview = createPreview()
    expect((await request(preview, { authorization: basic(password) })).status).toBe(401)
    expect(derive.mock.calls.length).toBe(0)
  })

  it('rejects a relative login path during configuration without requiring the file to exist', () => {
    const env = makeAuthEnv(path.relative(process.cwd(), loginFile), randomPassword())
    expect(() => resolveAuthConfig({}, env)).toThrow(ConfigError)
    expect(() => resolveAuthConfig({}, env)).toThrow('PD_PREVIEW_LOGIN_FILE 必須是絕對路徑')
    env.PD_PREVIEW_LOGIN_FILE = loginFile
    expect(fs.existsSync(loginFile)).toBe(false)
    expect(resolveAuthConfig({}, env).loginFile).toBe(loginFile)
  })

  it('check-auth probes podcast with the login file and other accounts with htpasswd', () => {
    const password = randomPassword()
    const backupPassword = randomPassword()
    const env = makeAuthEnv(loginFile, backupPassword)
    const probeFile = path.join(home, 'probe')
    const probe = (user, input, extraEnv = {}) => {
      fs.writeFileSync(probeFile, `${user}:${input}\n`, { mode: EXPECTED_MODE })
      const result = spawnSync(
        process.execPath,
        [PREVIEW, 'check-auth', '--probe-auth-file', probeFile],
        {
          encoding: 'utf8',
          env: { ...env, ...extraEnv },
        }
      )
      assertPrivate(result, password)
      assertPrivate(result, backupPassword)
      expect(`${result.stdout}${result.stderr}`.includes(home)).toBe(false)
      return result
    }

    expect(probe('podcast', backupPassword).status).toBe(78)
    setPassword(password)
    const ok = probe('podcast', password)
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout).probe).toBe('match')
    expect(probe('podcast', backupPassword).status).toBe(78)
    expect(probe('backup', backupPassword).status).toBe(0)
    expect(probe('podcast', backupPassword, { PD_PREVIEW_LOGIN_FILE: '' }).status).toBe(0)
  })

  it('caches successful headers for at most five minutes and rechecks after same-mtime rotation', async () => {
    let time = 0
    const oldPassword = randomPassword()
    const newPassword = randomPassword()
    const mtime = new Date('2020-01-01T00:00:00Z')
    setPassword(oldPassword)
    fs.utimesSync(loginFile, mtime, mtime)
    const preview = createPreview({ now: () => time })
    const derive = vi.spyOn(crypto, 'pbkdf2Sync')
    const hashHeader = vi.spyOn(crypto, 'createHash')
    const authenticate = async (password) =>
      (await request(preview, { authorization: basic(password) })).status

    expect(await authenticate(oldPassword)).toBe(200)
    expect(hashHeader.mock.calls.some(([algorithm]) => algorithm === 'sha256')).toBe(true)
    time = 5 * MINUTE - 1
    expect(await authenticate(oldPassword)).toBe(200)
    expect(derive.mock.calls.length).toBe(1)
    time += 1
    expect(await authenticate(oldPassword)).toBe(200)
    expect(derive.mock.calls.length).toBe(2)

    setPassword(newPassword)
    fs.utimesSync(loginFile, mtime, mtime)
    expect(await authenticate(oldPassword)).toBe(401)
    expect(await authenticate(oldPassword)).toBe(401)
    expect(derive.mock.calls.length).toBe(3)
    expect(await authenticate(newPassword)).toBe(200)
  })

  it('bounds the number of successful headers it remembers', async () => {
    const password = randomPassword()
    setPassword(password)
    const { hash } = JSON.parse(fs.readFileSync(loginFile, 'utf8'))
    const derive = vi.spyOn(crypto, 'pbkdf2Sync').mockReturnValue(Buffer.from(hash, 'base64'))
    const preview = createPreview({ now: () => 0 })
    const authorization = basic(password)
    for (let index = 0; index <= 64; index += 1) {
      expect(
        (await request(preview, { authorization: `${authorization}${' '.repeat(index)}` })).status
      ).toBe(200)
    }
    expect((await request(preview, { authorization })).status).toBe(200)
    expect(derive.mock.calls.length).toBe(66)
  })
})

describe('PD-32 source login limits', () => {
  it.each([
    ['Serve Host', 'preview.invalid', 'other.invalid', 'localhost'],
    ['local Host', 'localhost', '127.0.0.1', 'preview.invalid'],
  ])(
    'isolates failed %s requests from the other Host bucket on the same TCP peer',
    async (_name, blockedHost, sameBucketHost, openHost) => {
      const legacyPassword = randomPassword()
      const preview = createPreview({ file: '', legacyPassword })
      const upstream = stubUpstream()
      const url = '/healthz'
      for (let index = 0; index < 5; index += 1) {
        const authorization = basic(randomPassword(), 'backup')
        expect((await request(preview, { authorization, url, host: blockedHost })).status).toBe(401)
      }

      const authorization = basic(legacyPassword, 'backup')
      expect((await request(preview, { authorization, url, host: sameBucketHost })).status).toBe(
        429
      )
      expect((await request(preview, { authorization, url, host: openHost })).status).toBe(200)
      expect((await request(preview, { authorization, url, host: blockedHost })).status).toBe(429)
      expect(upstream.mock.calls.length).toBe(1)
    }
  )

  it('counts parallel replays of a rotated password once and locks after five distinct failures', async () => {
    const oldPassword = randomPassword()
    const newPassword = randomPassword()
    setPassword(oldPassword)
    const preview = createPreview()
    const upstream = stubUpstream()
    const url = '/api/test'
    const authorization = basic(oldPassword)
    const newAuthorization = basic(newPassword)
    expect((await request(preview, { authorization, url })).status).toBe(200)
    setPassword(newPassword)
    expect((await request(preview, { authorization: newAuthorization, url })).status).toBe(200)

    const repeated = await Promise.all(
      Array.from({ length: 10 }, () => request(preview, { authorization, url }))
    )
    expect(repeated.map((reply) => reply.status)).toEqual(Array(10).fill(401))
    for (let index = 0; index < 4; index += 1) {
      const otherAuthorization = basic(randomPassword())
      expect((await request(preview, { authorization: otherAuthorization, url })).status).toBe(401)
    }
    expect((await request(preview, { authorization: newAuthorization, url })).status).toBe(429)
    expect(upstream.mock.calls.length).toBe(2)
  })

  it('skips PBKDF2 only for a recorded failed digest in the same bucket and file version', async () => {
    let time = 0
    const password = randomPassword()
    const preservedMtime = new Date('2020-01-01T00:00:00Z')
    setPassword(randomPassword())
    fs.utimesSync(loginFile, preservedMtime, preservedMtime)
    const preview = createPreview({ now: () => time })
    const derive = vi.spyOn(crypto, 'pbkdf2Sync')
    const authorization = basic(password)

    expect((await request(preview, { authorization })).status).toBe(401)
    expect((await request(preview, { authorization })).status).toBe(401)
    expect(derive.mock.calls.length).toBe(1)
    expect((await request(preview, { authorization, remoteAddress: '127.0.0.2' })).status).toBe(401)
    expect(derive.mock.calls.length).toBe(2)

    time = 15 * MINUTE
    expect((await request(preview, { authorization })).status).toBe(401)
    expect(derive.mock.calls.length).toBe(3)

    setPassword(password)
    fs.utimesSync(loginFile, preservedMtime, preservedMtime)
    expect((await request(preview, { authorization })).status).toBe(200)
    expect(derive.mock.calls.length).toBe(4)
  })

  it('locks on the sixth request, never verifies while blocked, and shares the counter across IP forms and accounts', async () => {
    let time = 0
    const password = randomPassword()
    const legacyPassword = randomPassword()
    setPassword(password)
    const preview = createPreview({ legacyPassword, now: () => time })
    const derive = vi.spyOn(crypto, 'pbkdf2Sync')
    const oldVerify = vi.spyOn(crypto, 'createHash')
    for (let index = 0; index < 6; index += 1) {
      expect((await request(preview)).status).toBe(401)
    }
    const wrongPodcast = basic(randomPassword())
    const wrongBackup = basic(randomPassword(), 'backup')
    for (const authorization of [
      wrongPodcast,
      wrongBackup,
      '',
      basic(randomPassword()),
      basic(randomPassword(), 'backup'),
    ]) {
      expect((await request(preview, { authorization })).status).toBe(401)
    }
    derive.mockClear()
    oldVerify.mockClear()

    const limited = await request(preview, {
      authorization: basic(password),
      remoteAddress: '::ffff:127.0.0.1',
    })
    expect(limited.status).toBe(429)
    expect(limited.headers['retry-after']).toBe('900')
    expect(
      (
        await request(preview, {
          authorization: basic(legacyPassword, 'backup'),
          remoteAddress: '0:0:0:0:0:FFFF:7f00:1',
        })
      ).status
    ).toBe(429)
    expect((await request(preview)).status).toBe(429)
    expect(derive.mock.calls.length).toBe(0)
    expect(oldVerify.mock.calls.length).toBe(0)
    expect(
      (await request(preview, { authorization: basic(password), remoteAddress: '127.0.0.2' }))
        .status
    ).toBe(200)

    time = 15 * MINUTE - 1
    const almost = await request(preview, { authorization: wrongPodcast })
    expect(almost.status).toBe(429)
    expect(almost.headers['retry-after']).toBe('1')
    time += 1
    expect((await request(preview, { authorization: wrongPodcast })).status).toBe(401)
    expect((await request(preview, { authorization: basic(password) })).status).toBe(200)
  })

  it('retains four failures across a successful login and blocks after the next distinct failure', async () => {
    const legacyPassword = randomPassword()
    const preview = createPreview({ legacyPassword, file: '' })
    for (let index = 0; index < 4; index += 1) {
      const authorization = basic(randomPassword(), 'backup')
      expect((await request(preview, { authorization })).status).toBe(401)
    }
    expect(
      (await request(preview, { authorization: basic(legacyPassword, 'backup') })).status
    ).toBe(200)
    expect(
      (await request(preview, { authorization: basic(randomPassword(), 'backup') })).status
    ).toBe(401)
    const limited = await request(preview, { authorization: basic(legacyPassword, 'backup') })
    expect(limited.status).toBe(429)
    expect(limited.headers['retry-after']).toBe('900')
    expect((await request(preview, { host: 'localhost' })).status).toBe(200)
  })

  it('does not count successful authenticated browsing as failures', async () => {
    const password = randomPassword()
    setPassword(password)
    const preview = createPreview()
    const upstream = stubUpstream()
    for (let index = 0; index < 10; index += 1) {
      const authorization = basic(password).replace(' ', ' '.repeat(index + 1))
      expect((await request(preview, { authorization, url: '/api/test' })).status).toBe(200)
    }
    expect(upstream.mock.calls.length).toBe(10)
  })

  it('counts only failures in a rolling 15-minute interval', async () => {
    let time = 0
    const preview = createPreview({ file: '', now: () => time })
    const earlier = Array.from({ length: 3 }, () => basic(randomPassword(), 'backup'))
    for (const authorization of earlier) {
      expect((await request(preview, { authorization })).status).toBe(401)
    }
    time = 15 * MINUTE - 1
    expect(
      (await request(preview, { authorization: basic(randomPassword(), 'backup') })).status
    ).toBe(401)
    time += 1
    const later = [
      earlier[0],
      ...Array.from({ length: 3 }, () => basic(randomPassword(), 'backup')),
    ]
    for (const authorization of later) {
      expect((await request(preview, { authorization })).status).toBe(401)
    }
    expect((await request(preview, { authorization: earlier[0] })).status).toBe(429)
  })

  it('bounds the IP table and evicts the oldest entry when it fills', async () => {
    const preview = createPreview({ file: '', now: () => 0 })
    for (let index = 0; index < 5; index += 1) {
      expect((await request(preview, { authorization: `invalid-${index}` })).status).toBe(401)
    }
    expect((await request(preview)).status).toBe(429)
    for (let index = 0; index < 4096; index += 1) {
      const remoteAddress = `127.1.${index >> 8}.${index & 255}`
      await request(preview, { authorization: 'invalid', remoteAddress })
    }
    expect((await request(preview)).status).toBe(401)
  })
})

// @vitest-environment node
// PD-31：3002 同埠轉接 /api 到 API（HA 2026-12-12 裁 A2）。
//
// 只開 loopback、隨機埠，且絕不用 3000／3002（正式 API 與 3002 不能被碰到）。假 API stub 記錄收到的
// 每個請求；帳密與密鑰都是測試現場產生的假值，寫進暫時目錄。tailnet／區網來源靠注入 classifySource
// 模擬（loopback 測試站做不出 100.x 來源），分類函式本身另有單元測試。

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { spawn } from 'node:child_process'

import { afterEach, describe, expect, it } from 'vitest'

import {
  ConfigError,
  ENV_API_UPSTREAM,
  ENV_HTPASSWD,
  ENV_PROXY_SECRET,
  apr1Crypt,
  authenticateBasic,
  buildDownstreamHeaders,
  buildUpstreamHeaders,
  classifySource,
  isApprovedLoopbackHost,
  isProxyPath,
  parseArgs,
  parseHtpasswd,
  parseProxySecret,
  parseUpstream,
  resolveAuthConfig,
  resolveServeConfig,
  startServe,
  stripSecureAttribute,
  verifyHtpasswdHash,
  verifyUrls,
} from '../../scripts/local-preview-server.mjs'

const PROD_PORTS = new Set([3000, 3002])
const ASSET = 'assets/index-PD31fixture.js'
const USER = 'demo'
const PASSWORD = 'pd31-fake-pass'
const SECRET = `pd31-fake-secret-${crypto.randomBytes(8).toString('hex')}`
// 由 `openssl passwd -apr1 -salt <salt> <pw>` 與 `htpasswd -nbm demo pd31-fake-pass` 產生的固定向量。
const APR1_VECTORS = [
  ['Zx9./ab', 'pd31-fake-pass', '$apr1$Zx9./ab$nkoS8s.0nkix12HVJb5Xe/'],
  ['Zx9./ab', '', null],
  ['Zx9./ab', 'a', '$apr1$Zx9./ab$uC7A4EO0fjSJIds1DLqtI.'],
  [
    'Zx9./ab',
    'this is a much longer fake password over 16 bytes!',
    '$apr1$Zx9./ab$sjWqAR9JkfO1B4vjeiiVu1',
  ],
  ['Zx9./ab', '密碼', '$apr1$Zx9./ab$IpozYb1JWFALYBqgL9WuP/'],
  ['X4YnxDhd', 'pd31-fake-pass', '$apr1$X4YnxDhd$aXebbKsvp7d/ACBpi93KW1'],
]
const SHA_HASH = '{SHA}gK/dqeqJbqYjghGCV9SIeHlNZsQ=' // htpasswd -nbs demo pd31-fake-pass

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function tmpDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeDist() {
  const root = tmpDir('pd31-dist-')
  fs.mkdirSync(path.join(root, 'assets'))
  fs.writeFileSync(
    path.join(root, 'index.html'),
    `<!doctype html><title>pd31 fixture</title><script type="module" src="/${ASSET}"></script>\n`
  )
  fs.writeFileSync(path.join(root, ASSET), 'export const pd31 = "fixture"\n')
  return root
}

function makeAuthFiles({ htpasswd, secret } = {}) {
  const dir = tmpDir('pd31-auth-')
  const htFile = path.join(dir, 'htpasswd')
  const secretFile = path.join(dir, 'proxy-secret.conf')
  fs.writeFileSync(htFile, htpasswd ?? `${USER}:${apr1Crypt(PASSWORD, 'pd31salt')}\n`, {
    mode: 0o600,
  })
  fs.writeFileSync(secretFile, secret ?? `RequestHeader set X-JCV-Proxy-Secret "${SECRET}"\n`, {
    mode: 0o600,
  })
  return { dir, htFile, secretFile }
}

async function freePort() {
  for (;;) {
    const srv = net.createServer()
    await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const { port } = srv.address()
    await new Promise((resolve) => srv.close(resolve))
    if (!PROD_PORTS.has(port)) return port
  }
}

function closeLater(server) {
  cleanups.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(() => resolve())
      })
  )
}

/** 假 API：記下每個請求的 method、url、header、body；回固定 JSON 與帶 Secure 的 Set-Cookie。 */
async function fakeApi() {
  const seen = []
  const srv = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        rawHeaders: req.rawHeaders,
        body: Buffer.concat(chunks).toString('utf8'),
      })
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': [
          'pf_auth_claim=abc; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800; Secure',
          'other=1; Secure; Path=/',
        ],
        'X-Stub': 'pd31',
        'Cache-Control': 'public, max-age=600',
      })
      res.end(JSON.stringify({ ok: true, url: req.url }))
    })
  })
  const port = await freePort()
  await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port }, resolve))
  closeLater(srv)
  return { port, seen }
}

async function startPreview({ withAuth = true, classify, apiPort, authFiles } = {}) {
  const root = makeDist()
  const port = await freePort()
  const files = authFiles ?? (withAuth ? makeAuthFiles() : null)
  const opts = { root, port: String(port), host: '127.0.0.1' }
  if (files) {
    opts.htpasswd = files.htFile
    opts.proxySecretFile = files.secretFile
    opts.apiUpstream = `http://127.0.0.1:${apiPort}`
  }
  const config = resolveServeConfig(opts)
  if (classify) config.classifySource = classify
  const server = await startServe(config)
  closeLater(server)
  return { base: `http://127.0.0.1:${port}`, root, port, config }
}

const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`

/** 原始 http 請求：可送底線 header、同名多行 header（fetch 會擋或合併）。 */
function rawRequest(base, { method = 'GET', path: p = '/', headers = [], body } = {}) {
  const url = new URL(base)
  return new Promise((resolve, reject) => {
    const req = http.request({ host: url.hostname, port: url.port, method, path: p })
    for (const [k, v] of headers) {
      const prev = req.getHeader(k)
      req.setHeader(k, prev === undefined ? v : [].concat(prev, v))
    }
    req.once('response', (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })
      )
    })
    req.once('error', reject)
    req.end(body)
  })
}

describe('classifySource：只收 loopback 與 tailnet', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.8.9.10', 'loopback'],
    ['::1', 'loopback'],
    ['::ffff:127.0.0.1', 'loopback'],
    ['100.64.0.1', 'tailnet'],
    ['100.101.102.103', 'tailnet'],
    ['100.127.255.254', 'tailnet'],
    ['::ffff:100.100.1.2', 'tailnet'],
    ['fd7a:115c:a1e0:ab12::1', 'tailnet'],
    ['fd7a:115c:a1e0::53', 'tailnet'],
    ['100.63.255.255', 'denied'],
    ['100.128.0.1', 'denied'],
    ['192.0.2.20', 'denied'],
    ['::ffff:192.0.2.20', 'denied'],
    ['10.0.0.5', 'denied'],
    ['8.8.8.8', 'denied'],
    ['fe80::1%en0', 'denied'],
    ['fd7a:115c:a1e1::1', 'denied'],
    ['2001:db8::1', 'denied'],
    ['', 'denied'],
    [undefined, 'denied'],
    ['not-an-ip', 'denied'],
  ])('%s → %s', (addr, want) => {
    expect(classifySource(addr)).toBe(want)
  })
})

describe('apr1Crypt／verifyHtpasswdHash：與 openssl、Apache htpasswd 同結果', () => {
  it('固定向量全部相符', () => {
    for (const [salt, pw, want] of APR1_VECTORS) {
      const got = apr1Crypt(pw, salt)
      if (want) expect(got).toBe(want)
      expect(verifyHtpasswdHash(got, Buffer.from(pw))).toBe(true)
      expect(verifyHtpasswdHash(got, Buffer.from(`${pw}x`))).toBe(false)
    }
  })

  it('{SHA} 對、錯；不支援格式一律 false', () => {
    expect(verifyHtpasswdHash(SHA_HASH, Buffer.from(PASSWORD))).toBe(true)
    expect(verifyHtpasswdHash(SHA_HASH, Buffer.from('wrong'))).toBe(false)
    expect(verifyHtpasswdHash(PASSWORD, Buffer.from(PASSWORD))).toBe(false) // 明文不收
    expect(verifyHtpasswdHash(undefined, Buffer.from(PASSWORD))).toBe(false)
  })
})

describe('parseHtpasswd：只收 apr1／SHA，錯誤訊息不帶帳號與雜湊', () => {
  it('讀出帳號；略過空行與註解', () => {
    const users = parseHtpasswd(`# c\n\n${USER}:${APR1_VECTORS[0][2]}\nother:${SHA_HASH}\n`)
    expect([...users.keys()]).toEqual([USER, 'other'])
  })

  it.each([
    ['bcrypt', `${USER}:$2y$05$abcdefghijklmnopqrstuuJ0yQ4Q0n2m8Xv6Zl8q5W9wQe7Gx2y3a\n`],
    ['明文', `${USER}:plaintextpassword\n`],
    ['缺冒號', `${USER}\n`],
    ['重複', `${USER}:${SHA_HASH}\n${USER}:${SHA_HASH}\n`],
    ['空檔', '\n# only comment\n'],
  ])('%s → ConfigError', (_label, text) => {
    let err
    try {
      parseHtpasswd(text)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ConfigError)
    expect(err.message).not.toContain('$2y$05$abc')
    expect(err.message).not.toContain('plaintextpassword')
    expect(err.message).not.toContain(SHA_HASH)
  })
})

describe('parseProxySecret：沿用 Apache 檔或單行密鑰，錯誤不帶內容', () => {
  it.each([
    [`RequestHeader set X-JCV-Proxy-Secret "${SECRET}"\n`, SECRET],
    [`RequestHeader set x-jcv-proxy-secret ${SECRET} early\n`, SECRET],
    [
      `# managed\nRequestHeader unset X-JCV-Proxy-Secret early\nRequestHeader set X-JCV-Proxy-Secret "${SECRET}"\n`,
      SECRET,
    ],
    [`${SECRET}\n`, SECRET],
  ])('可解析 %#', (text, want) => {
    expect(parseProxySecret(text)).toBe(want)
  })

  it.each([
    ['', '空'],
    [`${SECRET} trailing words\n`, '含空白'],
    [`${SECRET}\n${SECRET}\n`, '兩行'],
    [
      `RequestHeader set X-JCV-Proxy-Secret "${SECRET}"\nRequestHeader set X-JCV-Proxy-Secret "${SECRET}"\n`,
      '兩行 set',
    ],
    ['RequestHeader set X-JCV-Proxy-Secret ""\n', '空值'],
  ])('拒絕 %#（%s），訊息不含密鑰', (text) => {
    let err
    try {
      parseProxySecret(text)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ConfigError)
    expect(err.message).not.toContain(SECRET)
  })
})

describe('parseUpstream：只接受 loopback http', () => {
  it('合法', () => {
    expect(parseUpstream('http://127.0.0.1:3000')).toMatchObject({ host: '127.0.0.1', port: 3000 })
    expect(parseUpstream('http://[::1]:3000/')).toMatchObject({ host: '::1', port: 3000 })
    // 明寫的 80 要接受（URL 解析會把它正規化掉）；上下界
    expect(parseUpstream('http://127.0.0.1:80')).toMatchObject({ port: 80 })
    expect(parseUpstream('http://127.0.0.1:1').port).toBe(1)
    expect(parseUpstream('http://127.0.0.1:65535').port).toBe(65535)
  })
  it.each([
    'https://127.0.0.1:3000',
    'http://192.0.2.10:3000',
    'http://localhost:3000',
    'http://127.0.0.1',
    'http://127.0.0.1:3000/api',
    'http://u:p@127.0.0.1:3000',
    'nope',
    'http://127.0.0.1:0', // Node 會把 0 當成連 80
    'http://127.0.0.1:00',
    'http://127.0.0.1:080',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:99999',
    'http://127.0.0.1:',
    'http://127.0.0.1:3000?x=1',
    'http://127.0.0.1:3000#x',
    'HTTP://127.0.0.1:3000',
    ' http://127.0.0.1:3000',
  ])('拒絕 %s', (raw) => {
    expect(() => parseUpstream(raw)).toThrow(ConfigError)
  })
})

describe('resolveAuthConfig：設定錯就拒啟', () => {
  it('沒給任何轉接參數 → null（行為同 PD-20）', () => {
    expect(resolveAuthConfig({})).toBeNull()
  })
  it('只給一個檔 → ConfigError', () => {
    const { htFile, secretFile } = makeAuthFiles()
    expect(() => resolveAuthConfig({ htpasswd: htFile })).toThrow(/同時給/)
    expect(() => resolveAuthConfig({ proxySecretFile: secretFile })).toThrow(/同時給/)
    expect(() => resolveAuthConfig({ apiUpstream: 'http://127.0.0.1:1' })).toThrow(/同時給/)
  })
  it('群組或其他人可寫的檔 → ConfigError', () => {
    const { htFile, secretFile } = makeAuthFiles()
    fs.chmodSync(htFile, 0o620)
    expect(() => resolveAuthConfig({ htpasswd: htFile, proxySecretFile: secretFile })).toThrow(
      /可寫/
    )
    fs.chmodSync(htFile, 0o600)
    fs.chmodSync(secretFile, 0o602)
    expect(() => resolveAuthConfig({ htpasswd: htFile, proxySecretFile: secretFile })).toThrow(
      /可寫/
    )
  })
  it('檔案不存在 → ConfigError', () => {
    const { secretFile } = makeAuthFiles()
    expect(() =>
      resolveAuthConfig({ htpasswd: '/nonexistent/pd31', proxySecretFile: secretFile })
    ).toThrow(ConfigError)
  })
  it('upstream 指回自己 → ConfigError', () => {
    const { htFile, secretFile } = makeAuthFiles()
    expect(() =>
      resolveServeConfig({
        root: makeDist(),
        port: '18931',
        host: '127.0.0.1',
        htpasswd: htFile,
        proxySecretFile: secretFile,
        apiUpstream: 'http://127.0.0.1:18931',
      })
    ).toThrow(/指回自己/)
  })
  it('parseArgs 認得新參數', () => {
    expect(
      parseArgs([
        'serve',
        '--root',
        'd',
        '--htpasswd',
        'h',
        '--proxy-secret-file',
        's',
        '--api-upstream',
        'http://127.0.0.1:3000',
      ])
    ).toMatchObject({ htpasswd: 'h', proxySecretFile: 's', apiUpstream: 'http://127.0.0.1:3000' })
  })
})

describe('authenticateBasic', () => {
  const users = parseHtpasswd(`${USER}:${apr1Crypt(PASSWORD, 'pd31salt')}\n`)
  it('對 → 帳號；錯密碼、未知帳號、壞格式 → null', () => {
    expect(authenticateBasic(basic(USER, PASSWORD), users)).toBe(USER)
    expect(authenticateBasic(basic(USER, 'wrong'), users)).toBeNull()
    expect(authenticateBasic(basic('nobody', PASSWORD), users)).toBeNull()
    expect(authenticateBasic(basic('', PASSWORD), users)).toBeNull()
    expect(authenticateBasic('Bearer abc', users)).toBeNull()
    expect(authenticateBasic('Basic !!!', users)).toBeNull()
    expect(authenticateBasic(undefined, users)).toBeNull()
    expect(authenticateBasic(`Basic ${Buffer.from(USER).toString('base64')}`, users)).toBeNull()
  })
})

describe('header 處理（純函式）', () => {
  const upstream = parseUpstream('http://127.0.0.1:3999')
  it('刪掉用戶端偽造的身分／密鑰（大小寫、底線變體）、帳密、hop-by-hop、x-forwarded-*', () => {
    const out = buildUpstreamHeaders(
      {
        host: 'mac-mini.example.ts.net:3002',
        'x-jcv-authenticated-user': 'admin',
        'x-jcv-proxy-secret': 'forged',
        x_jcv_authenticated_user: 'admin2',
        'x_jcv-proxy_secret': 'forged2',
        authorization: basic(USER, PASSWORD),
        'proxy-authorization': 'x',
        connection: 'keep-alive, x-drop-me',
        'x-drop-me': '1',
        'keep-alive': 'timeout=5',
        'transfer-encoding': 'chunked',
        upgrade: 'websocket',
        'x-forwarded-for': '1.2.3.4',
        'x-forwarded-host': 'evil',
        x_forwarded_proto: 'https',
        forwarded: 'for=1.2.3.4',
        'x-real-ip': '1.2.3.4',
        'content-type': 'application/json',
        cookie: 'pf_auth_claim=abc',
      },
      { user: USER, proxySecret: SECRET, upstream, remoteAddress: '::ffff:100.70.1.2' }
    )
    expect(out).toEqual({
      host: '127.0.0.1:3999',
      'content-type': 'application/json',
      cookie: 'pf_auth_claim=abc',
      'transfer-encoding': 'chunked',
      'x-forwarded-for': '100.70.1.2',
      'x-forwarded-proto': 'http',
      'x-jcv-authenticated-user': USER,
      'x-jcv-proxy-secret': SECRET,
    })
  })

  it('Set-Cookie 去掉 Secure，其餘屬性與值不動；hop-by-hop 回應 header 刪掉', () => {
    expect(stripSecureAttribute('a=b; HttpOnly; Secure; Path=/')).toBe('a=b; HttpOnly; Path=/')
    expect(stripSecureAttribute('a=Secure; secure')).toBe('a=Secure')
    const out = buildDownstreamHeaders({
      'set-cookie': ['pf_auth_claim=1; Secure', 'b=2; Secure'],
      connection: 'close',
      'transfer-encoding': 'chunked',
      'content-type': 'application/json',
      'cache-control': 'public, max-age=600',
      expires: 'Thu, 01 Jan 2099 00:00:00 GMT',
      pragma: 'cache',
    })
    // 只有登入 claim 去掉 Secure；其他 cookie 原樣（不擴大 http 上的暴露）；
    // 轉接回應一律 no-store，上游快取標頭不往下傳
    expect(out).toEqual({
      'set-cookie': ['pf_auth_claim=1', 'b=2; Secure'],
      'content-type': 'application/json',
      'cache-control': 'no-store',
    })
  })

  it('isProxyPath 對齊 Apache Location', () => {
    expect(isProxyPath('/api/session/bootstrap')).toBe(true)
    expect(isProxyPath('/healthz')).toBe(true)
    expect(isProxyPath('/api')).toBe(false)
    expect(isProxyPath('/apix/y')).toBe(false)
    expect(isProxyPath('/healthz/x')).toBe(false)
    expect(isProxyPath('//api/x')).toBe(false)
  })
})

describe('整合：loopback 測試站＋假 API stub（不碰 3000／3002）', () => {
  it('沒帶帳密、帳密錯、未知帳號 → 401，後端一次都沒收到', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ apiPort: api.port })
    for (const headers of [
      {},
      { Authorization: basic(USER, 'wrong') },
      { Authorization: basic('nobody', PASSWORD) },
      { Authorization: 'Bearer something' },
    ]) {
      for (const p of ['/api/session/bootstrap', '/healthz']) {
        const r = await fetch(`${base}${p}`, { method: 'POST', headers })
        expect(r.status).toBe(401)
        expect(r.headers.get('www-authenticate')).toBe(
          'Basic realm="jcv dashboard", charset="UTF-8"'
        )
      }
    }
    expect(api.seen).toHaveLength(0)
  })

  it('帳密對才轉接；後端收到正確代理使用者與密鑰，偽造的被覆蓋，Authorization 不外流', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ apiPort: api.port })
    const r = await rawRequest(base, {
      method: 'POST',
      path: '/api/session/bootstrap?x=1',
      headers: [
        ['Authorization', basic(USER, PASSWORD)],
        ['X-JCV-Authenticated-User', 'admin'],
        ['x-jcv-authenticated-user', 'admin-dup'],
        ['X-JCV-Proxy-Secret', 'forged-secret'],
        ['X_JCV_Proxy_Secret', 'forged-underscore'],
        ['X_JCV_Authenticated_User', 'admin-underscore'],
        ['X-Forwarded-For', '6.6.6.6'],
        ['Content-Type', 'application/json'],
      ],
      body: '{"hello":"pd31"}',
    })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body.toString())).toEqual({ ok: true, url: '/api/session/bootstrap?x=1' })
    expect(r.headers['x-stub']).toBe('pd31')
    // 3002 是 http：Secure 會讓瀏覽器丟掉 cookie，所以轉回時拿掉
    expect(r.headers['set-cookie']).toEqual([
      'pf_auth_claim=abc; HttpOnly; SameSite=Lax; Path=/; Max-Age=28800',
      'other=1; Secure; Path=/',
    ])
    expect(api.seen).toHaveLength(1)
    const got = api.seen[0]
    expect(got.method).toBe('POST')
    expect(got.body).toBe('{"hello":"pd31"}')
    expect(got.headers['x-jcv-authenticated-user']).toBe(USER)
    expect(got.headers['x-jcv-proxy-secret']).toBe(SECRET)
    expect(got.headers['x-forwarded-for']).toBe('127.0.0.1')
    expect(got.headers.authorization).toBeUndefined()
    // 原始 header 行：身分與密鑰各只有一行、且只有我們寫的值；沒有任何底線變體
    const names = got.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase())
    expect(names.filter((n) => n === 'x-jcv-authenticated-user')).toHaveLength(1)
    expect(names.filter((n) => n === 'x-jcv-proxy-secret')).toHaveLength(1)
    expect(names.filter((n) => n.includes('_'))).toEqual([])
    expect(got.rawHeaders).not.toContain('forged-secret')
    expect(got.rawHeaders).not.toContain('admin')
  })

  it('/healthz 與 GET /api/* 也轉接（帳密對時）', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ apiPort: api.port })
    const auth = { Authorization: basic(USER, PASSWORD) }
    expect((await fetch(`${base}/healthz`, { headers: auth })).status).toBe(200)
    expect((await fetch(`${base}/api/portfolio`, { headers: auth })).status).toBe(200)
    expect(api.seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'GET /healthz',
      'GET /api/portfolio',
    ])
  })

  it('非 tailnet 來源 → 403，帶正確帳密也不轉接、不供靜態檔', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ apiPort: api.port, classify: () => 'denied' })
    const auth = { Authorization: basic(USER, PASSWORD) }
    expect(
      (await fetch(`${base}/api/session/bootstrap`, { method: 'POST', headers: auth })).status
    ).toBe(403)
    expect((await fetch(`${base}/`, { headers: auth })).status).toBe(403)
    expect((await fetch(`${base}/${ASSET}`)).status).toBe(403)
    expect(api.seen).toHaveLength(0)
  })

  it('沒開轉接時也擋非 tailnet 來源', async () => {
    const { base } = await startPreview({ withAuth: false, classify: () => 'denied' })
    expect((await fetch(`${base}/`)).status).toBe(403)
  })

  it('沒設帳密（如回退到缺轉接設定的 plist）：tailnet 匿名連靜態資產、首頁、API 一律 403，只供 loopback', async () => {
    const { base, root } = await startPreview({ withAuth: false, classify: () => 'tailnet' })
    for (const p of [`/${ASSET}`, '/', '/index.html', '/api/session/bootstrap', '/healthz']) {
      const r = await fetch(`${base}${p}`)
      expect(r.status, p).toBe(403)
      expect(await r.text(), p).toBe('Forbidden\n')
    }
    // 帶任何 Basic 也一樣（沒有 htpasswd 可驗）
    expect(
      (await fetch(`${base}/${ASSET}`, { headers: { Authorization: basic(USER, PASSWORD) } }))
        .status
    ).toBe(403)
    expect((await fetch(`${base}/api/session/bootstrap`, { method: 'POST' })).status).toBe(403)
    expect(fs.existsSync(path.join(root, ASSET))).toBe(true)
  })

  it('沒設帳密：loopback 靜態與 verify 照舊', async () => {
    const { base, root } = await startPreview({ withAuth: false })
    const report = await verifyUrls({ root, urls: [base], assets: [ASSET] })
    expect(report.ok).toBe(true)
  })

  it('tailnet 來源：靜態頁要帳密（觸發瀏覽器登入框），帳密對時內容與 dist 相同', async () => {
    const api = await fakeApi()
    const { base, root } = await startPreview({ apiPort: api.port, classify: () => 'tailnet' })
    const noAuth = await fetch(`${base}/`)
    expect(noAuth.status).toBe(401)
    expect(noAuth.headers.get('www-authenticate')).toMatch(/^Basic realm=/)
    expect((await fetch(`${base}/`, { headers: { Authorization: basic(USER, 'x') } })).status).toBe(
      401
    )
    const ok = await fetch(`${base}/`, { headers: { Authorization: basic(USER, PASSWORD) } })
    expect(ok.status).toBe(200)
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(
      fs.readFileSync(path.join(root, 'index.html'))
    )
    expect(api.seen).toHaveLength(0)
  })

  it('loopback 靜態頁與 verify 不受影響（免帳密）；非 GET/HEAD 仍 405、缺檔仍 404', async () => {
    const api = await fakeApi()
    const { base, root } = await startPreview({ apiPort: api.port })
    const report = await verifyUrls({ root, urls: [base], assets: [ASSET] })
    expect(report.ok).toBe(true)
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${base}/no-such-page`)).status).toBe(404)
    expect((await fetch(`${base}/api`)).status).toBe(404)
    expect(api.seen).toHaveLength(0)
  })

  it('沒開轉接：/api/* 行為與 PD-20 相同（GET 404、POST 405）', async () => {
    const { base, config } = await startPreview({ withAuth: false })
    expect(config.auth).toBeNull()
    expect((await fetch(`${base}/api/session/bootstrap`)).status).toBe(404)
    expect((await fetch(`${base}/api/session/bootstrap`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${base}/`)).status).toBe(200)
  })

  it('後端沒開 → 502，不掛住', async () => {
    const deadPort = await freePort()
    const { base } = await startPreview({ apiPort: deadPort })
    const r = await fetch(`${base}/api/x`, { headers: { Authorization: basic(USER, PASSWORD) } })
    expect(r.status).toBe(502)
  })

  it('{SHA} 帳號與單行密鑰檔也能用', async () => {
    const api = await fakeApi()
    const authFiles = makeAuthFiles({ htpasswd: `${USER}:${SHA_HASH}\n`, secret: `${SECRET}\n` })
    const { base } = await startPreview({ apiPort: api.port, authFiles })
    const r = await fetch(`${base}/api/x`, { headers: { Authorization: basic(USER, PASSWORD) } })
    expect(r.status).toBe(200)
    expect(api.seen[0].headers['x-jcv-proxy-secret']).toBe(SECRET)
  })
})

/** 原始 socket 送一段位元組，收完回應（連線由對方關閉或逾時）。用來精準控制本文邊界。 */
function rawSocket(port, payload, waitMs = 800) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port })
    let buf = ''
    sock.setEncoding('latin1')
    sock.on('data', (d) => (buf += d))
    sock.once('error', reject)
    sock.once('connect', () => sock.write(payload))
    const done = () => {
      sock.destroy()
      resolve(buf)
    }
    sock.once('end', done)
    setTimeout(done, waitMs)
  })
}

describe('本文邊界：轉接層自己重建，夾帶的第二筆請求到不了後端', () => {
  const auth = `Authorization: ${basic(USER, PASSWORD)}\r\n`
  const smuggled = 'GET /api/smuggled HTTP/1.1\r\nHost: x\r\n\r\n'

  it.each([
    [
      'DELETE＋chunked',
      `DELETE /api/item HTTP/1.1\r\nHost: t\r\n${auth}Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n${smuggled.length.toString(16)}\r\n${smuggled}\r\n0\r\n\r\n`,
      'DELETE',
    ],
    [
      'GET＋Content-Length',
      `GET /api/item HTTP/1.1\r\nHost: t\r\n${auth}Content-Length: ${smuggled.length}\r\nConnection: close\r\n\r\n${smuggled}`,
      'GET',
    ],
    [
      'POST＋Connection 列出 content-length',
      `POST /api/item HTTP/1.1\r\nHost: t\r\n${auth}Content-Length: ${smuggled.length}\r\nConnection: close, content-length\r\n\r\n${smuggled}`,
      'POST',
    ],
    [
      'DELETE＋chunked＋Connection 列出 transfer-encoding',
      `DELETE /api/item HTTP/1.1\r\nHost: t\r\n${auth}Transfer-Encoding: chunked\r\nConnection: close, transfer-encoding\r\n\r\n${smuggled.length.toString(16)}\r\n${smuggled}\r\n0\r\n\r\n`,
      'DELETE',
    ],
  ])('%s：後端只收到一筆、本文完整', async (_label, payload, method) => {
    const api = await fakeApi()
    const { port } = await startPreview({ apiPort: api.port })
    const out = await rawSocket(port, payload)
    expect(out).toMatch(/^HTTP\/1\.1 200/)
    await new Promise((r) => setTimeout(r, 200))
    expect(api.seen.map((x) => `${x.method} ${x.url}`)).toEqual([`${method} /api/item`])
    expect(api.seen[0].body).toBe(smuggled)
  })

  it('proxy 路徑的 target 含 # → 400，不轉接', async () => {
    const api = await fakeApi()
    const { port } = await startPreview({ apiPort: api.port })
    const out = await rawSocket(
      port,
      `GET /api/x#frag HTTP/1.1\r\nHost: t\r\n${auth}Connection: close\r\n\r\n`
    )
    expect(out).toMatch(/^HTTP\/1\.1 400/)
    expect(api.seen).toHaveLength(0)
  })
})

describe('環境 HTTP proxy 不會改變上游連線（密鑰不外流）', () => {
  it('NODE_USE_ENV_PROXY＋HTTP_PROXY 下，請求仍直接到 loopback API；對照：全域 agent 確實會走 proxy', async () => {
    const api = await fakeApi()
    const proxyHits = []
    const proxy = http.createServer((req, res) => {
      proxyHits.push(`${req.method} ${req.url} ${req.headers['x-jcv-proxy-secret'] ?? ''}`)
      res.writeHead(502)
      res.end()
    })
    const proxyPort = await freePort()
    await new Promise((r) => proxy.listen({ host: '127.0.0.1', port: proxyPort }, r))
    closeLater(proxy)
    const envProxy = {
      ...process.env,
      NODE_USE_ENV_PROXY: '1',
      HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
      http_proxy: `http://127.0.0.1:${proxyPort}`,
      NO_PROXY: '',
      no_proxy: '',
    }
    const runChild = (args, waitFor) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, args, {
          env: envProxy,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let out = ''
        const onData = (d) => {
          out += d
          if (waitFor && out.includes(waitFor)) resolve({ child, out })
        }
        child.stdout.on('data', onData)
        child.stderr.on('data', onData)
        child.once('exit', () => resolve({ child, out }))
        cleanups.push(() => {
          if (child.exitCode === null) child.kill('SIGTERM')
        })
      })
    // 對照：同一組環境下，全域 agent 的 http.get 會被送去 proxy（證明環境確實生效）
    await runChild([
      '-e',
      `require('http').get('http://127.0.0.1:${api.port}/api/control', (r) => { r.resume(); r.on('end', () => process.exit(0)) }).on('error', () => process.exit(0))`,
    ])
    expect(proxyHits.some((h) => h.includes('/api/control'))).toBe(true)
    expect(api.seen.map((x) => x.url)).not.toContain('/api/control')

    const files = makeAuthFiles()
    const root = makeDist()
    const webPort = await freePort()
    const server = path.join(process.cwd(), 'scripts/local-preview-server.mjs')
    const { out } = await runChild(
      [
        server,
        'serve',
        '--root',
        root,
        '--port',
        String(webPort),
        '--host',
        '127.0.0.1',
        '--htpasswd',
        files.htFile,
        '--proxy-secret-file',
        files.secretFile,
        '--api-upstream',
        `http://127.0.0.1:${api.port}`,
      ],
      '"event":"listening"'
    )
    expect(out).toContain('"event":"listening"')
    const r = await fetch(`http://127.0.0.1:${webPort}/api/real`, {
      headers: { Authorization: basic(USER, PASSWORD) },
    })
    expect(r.status).toBe(200)
    expect(api.seen.map((x) => x.url)).toContain('/api/real')
    expect(proxyHits.filter((h) => h.includes('/api/real'))).toEqual([])
    expect(proxyHits.join('\n')).not.toContain(SECRET)
  }, 20_000)
})

describe('設定來源與錯誤訊息', () => {
  it('環境變數可開轉接；命令列參數優先；空字串視為沒給', () => {
    const a = makeAuthFiles()
    const b = makeAuthFiles({ secret: 'other-secret-value\n' })
    const env = {
      [ENV_HTPASSWD]: a.htFile,
      [ENV_PROXY_SECRET]: a.secretFile,
      [ENV_API_UPSTREAM]: 'http://127.0.0.1:3999',
    }
    const fromEnv = resolveAuthConfig({}, env)
    expect(fromEnv.proxySecret).toBe(SECRET)
    expect(fromEnv.upstream.port).toBe(3999)
    expect(resolveAuthConfig({ proxySecretFile: b.secretFile }, env).proxySecret).toBe(
      'other-secret-value'
    )
    expect(resolveAuthConfig({}, { [ENV_HTPASSWD]: '', [ENV_PROXY_SECRET]: '' })).toBeNull()
    // 原值照用、不去空白（與 pd-migrate 排練守門核對的字串一致）：只有空白也算有給 → 半套拒啟
    expect(() => resolveAuthConfig({}, { [ENV_HTPASSWD]: '', [ENV_PROXY_SECRET]: ' ' })).toThrow(
      ConfigError
    )
    // 尾端多一個空白就是另一個路徑：照原值開檔，讀不到就拒啟，不會悄悄改讀去掉空白後的檔
    expect(() =>
      resolveAuthConfig({}, { [ENV_HTPASSWD]: `${a.htFile} `, [ENV_PROXY_SECRET]: a.secretFile })
    ).toThrow(/htpasswd 不存在或讀不到/)
    expect(() => resolveAuthConfig({}, { [ENV_HTPASSWD]: a.htFile })).toThrow(ConfigError)
  })

  it('相對路徑 → ConfigError（launchd 換版會改 WorkingDirectory）', () => {
    const { dir, secretFile } = makeAuthFiles()
    const rel = path.relative(process.cwd(), path.join(dir, 'htpasswd'))
    expect(() => resolveAuthConfig({ htpasswd: rel, proxySecretFile: secretFile }, {})).toThrow(
      /絕對路徑/
    )
  })

  it('上游網址錯誤訊息不印原值（可能含帳密）', () => {
    for (const raw of ['http://user:pd31-url-pass@127.0.0.1:3000', 'http://pd31-url-pass@[bad']) {
      let err
      try {
        parseUpstream(raw)
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(ConfigError)
      expect(err.message).not.toContain('pd31-url-pass')
    }
  })
})

describe('PD-31 第 3 輪：複合 Transfer-Encoding、日誌不印路徑', () => {
  const auth = `Authorization: ${basic(USER, PASSWORD)}\r\n`
  it.each(['gzip, chunked', 'chunked, chunked', 'identity'])(
    'Transfer-Encoding: %s → 400，不轉接',
    async (te) => {
      const api = await fakeApi()
      const { port } = await startPreview({ apiPort: api.port })
      const out = await rawSocket(
        port,
        `POST /api/item HTTP/1.1\r\nHost: t\r\n${auth}Transfer-Encoding: ${te}\r\nConnection: close\r\n\r\n5\r\nhello\r\n0\r\n\r\n`
      )
      expect(out).toMatch(/^HTTP\/1\.1 400/)
      await new Promise((r) => setTimeout(r, 150))
      expect(api.seen).toHaveLength(0)
    }
  )

  it('單純 chunked 仍轉接（大小寫不拘）', async () => {
    const api = await fakeApi()
    const { port } = await startPreview({ apiPort: api.port })
    const out = await rawSocket(
      port,
      `POST /api/item HTTP/1.1\r\nHost: t\r\n${auth}Transfer-Encoding: Chunked\r\nConnection: close\r\n\r\n5\r\nhello\r\n0\r\n\r\n`
    )
    expect(out).toMatch(/^HTTP\/1\.1 200/)
    await new Promise((r) => setTimeout(r, 150))
    expect(api.seen.map((x) => x.body)).toEqual(['hello'])
  })

  it('check-auth 輸出、listening 日誌、拒啟訊息都不含憑證檔路徑', async () => {
    const files = makeAuthFiles()
    const server = path.join(process.cwd(), 'scripts/local-preview-server.mjs')
    const run = (args, env = {}) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [server, ...args], {
          env: { ...process.env, ...env },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        let out = ''
        child.stdout.on('data', (d) => (out += d))
        child.stderr.on('data', (d) => (out += d))
        const timer = setTimeout(() => child.kill('SIGTERM'), 4000)
        child.stderr.on('data', () => {
          if (out.includes('"event":"listening"')) child.kill('SIGTERM')
        })
        child.once('exit', (code) => {
          clearTimeout(timer)
          resolve({ code, out })
        })
      })
    const check = await run([
      'check-auth',
      '--htpasswd',
      files.htFile,
      '--proxy-secret-file',
      files.secretFile,
      '--api-upstream',
      'http://127.0.0.1:3999',
    ])
    expect(check.code).toBe(0)
    expect(JSON.parse(check.out)).toEqual({
      ok: true,
      upstream: 'http://127.0.0.1:3999',
      users: 1,
      schemes: ['apr1'],
    })
    const port = await freePort()
    const serve = await run(
      ['serve', '--root', makeDist(), '--port', String(port), '--host', '127.0.0.1'],
      {
        [ENV_HTPASSWD]: files.htFile,
        [ENV_PROXY_SECRET]: files.secretFile,
        [ENV_API_UPSTREAM]: 'http://127.0.0.1:3999',
      }
    )
    expect(serve.out).toContain('"event":"listening"')
    fs.chmodSync(files.htFile, 0o666)
    const refused = await run([
      'check-auth',
      '--htpasswd',
      files.htFile,
      '--proxy-secret-file',
      files.secretFile,
    ])
    expect(refused.code).toBe(78)
    expect(refused.out).toContain('htpasswd 群組或其他人可寫')
    for (const out of [check.out, serve.out, refused.out]) {
      expect(out).not.toContain(files.dir)
      expect(out).not.toContain(SECRET)
    }
  }, 20_000)

  it('PD-31 第 5 輪：check-auth --probe-auth-file 核對驗收帳密能過 htpasswd；不符或格式錯 exit 78，不印帳密與路徑', async () => {
    const files = makeAuthFiles()
    const server = path.join(process.cwd(), 'scripts/local-preview-server.mjs')
    const probe = path.join(files.dir, 'probe')
    const run = (content) => {
      fs.writeFileSync(probe, content, { mode: 0o600 })
      return new Promise((resolve) => {
        const child = spawn(
          process.execPath,
          [
            server,
            'check-auth',
            '--htpasswd',
            files.htFile,
            '--proxy-secret-file',
            files.secretFile,
            '--api-upstream',
            'http://127.0.0.1:3999',
            '--probe-auth-file',
            probe,
          ],
          { env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] }
        )
        let out = ''
        child.stdout.on('data', (d) => (out += d))
        child.stderr.on('data', (d) => (out += d))
        child.once('exit', (code) => resolve({ code, out }))
      })
    }
    const ok = await run(`${USER}:${PASSWORD}\n`)
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.out)).toMatchObject({ ok: true, users: 1, probe: 'match' })
    const cases = [
      [`${USER}:wrong-${PASSWORD}\n`, '不符 htpasswd'],
      [`nobody:${PASSWORD}\n`, '不符 htpasswd'],
      [`${USER}:${PASSWORD}\n${USER}:${PASSWORD}\n`, '單行'],
      [`:${PASSWORD}\n`, '單行'],
    ]
    for (const [content, needle] of cases) {
      const r = await run(content)
      expect(r.code, content).toBe(78)
      expect(r.out).toContain(needle)
      expect(r.out).not.toContain(PASSWORD)
      expect(r.out).not.toContain(files.dir)
    }
    expect(ok.out).not.toContain(PASSWORD)
  }, 20_000)
})

describe('PD-31 第 5 輪：loopback 免帳密要 loopback Host（DNS rebinding）', () => {
  it('isApprovedLoopbackHost：只收 127.0.0.1／[::1]／localhost＋本埠或省略埠', () => {
    for (const h of [
      '127.0.0.1:18000',
      '[::1]:18000',
      'localhost:18000',
      'LOCALHOST:18000',
      '127.0.0.1',
      'localhost',
    ])
      expect(isApprovedLoopbackHost(h, 18000), h).toBe(true)
    for (const h of [
      undefined,
      '',
      'evil.example:18000',
      'evil.example',
      '127.0.0.1:18001',
      '127.0.0.1.evil.example:18000',
      'localhost.evil.example:18000',
      '127.0.0.2:18000',
      '::1:18000',
      '[::1]:18000:1',
      ' 127.0.0.1:18000',
      '100.101.0.1:18000',
    ])
      expect(isApprovedLoopbackHost(h, 18000), String(h)).toBe(false)
  })

  const get = (port, host, p = '/', extra = '') =>
    rawSocket(port, `GET ${p} HTTP/1.1\r\nHost: ${host}\r\n${extra}Connection: close\r\n\r\n`)

  it('沒設帳密：loopback 來源但 Host 是外部網域 → 403（首頁與具名資產都是）；loopback Host 照舊 200', async () => {
    const { port } = await startPreview({ withAuth: false })
    for (const p of ['/', `/${ASSET}`]) {
      expect(await get(port, `evil.example:${port}`, p), p).toMatch(/^HTTP\/1\.1 403 /)
      expect(await get(port, `127.0.0.1:${port + 1}`, p), p).toMatch(/^HTTP\/1\.1 403 /)
      expect(await get(port, `127.0.0.1:${port}`, p), p).toMatch(/^HTTP\/1\.1 200 /)
      expect(await get(port, `localhost:${port}`, p), p).toMatch(/^HTTP\/1\.1 200 /)
    }
    // 沒有 Host（HTTP/1.0）也不算本機
    expect(await rawSocket(port, 'GET / HTTP/1.0\r\n\r\n')).toMatch(/^HTTP\/1\.1 403 /)
  })

  it('有設帳密：loopback 來源但 Host 是外部網域 → 要帳密（401），帳密對才 200 且 no-store', async () => {
    const api = await fakeApi()
    const { port } = await startPreview({ apiPort: api.port })
    const anon = await get(port, `evil.example:${port}`, `/${ASSET}`)
    expect(anon).toMatch(/^HTTP\/1\.1 401 /)
    expect(anon).toMatch(/\r\ncache-control: no-store\r\n/i)
    const ok = await get(
      port,
      `evil.example:${port}`,
      `/${ASSET}`,
      `Authorization: ${basic(USER, PASSWORD)}\r\n`
    )
    expect(ok).toMatch(/^HTTP\/1\.1 200 /)
    expect(ok).toMatch(/\r\ncache-control: no-store\r\n/i)
    expect(api.seen).toHaveLength(0)
  })
})

describe('PD-31 第 5 輪：需登入的回應一律 Cache-Control: no-store', () => {
  it('tailnet 帳密通過的首頁與具名資產 → no-store；401 也是 no-store', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ classify: () => 'tailnet', apiPort: api.port })
    const auth = { Authorization: basic(USER, PASSWORD) }
    for (const p of ['/', '/index.html', `/${ASSET}`]) {
      const r = await fetch(`${base}${p}`, { headers: auth })
      expect(r.status, p).toBe(200)
      expect(r.headers.get('cache-control'), p).toBe('no-store')
      const denied = await fetch(`${base}${p}`)
      expect(denied.status, p).toBe(401)
      expect(denied.headers.get('cache-control'), p).toBe('no-store')
    }
  })

  it('轉接回應覆寫上游快取標頭為 no-store', async () => {
    const api = await fakeApi()
    const { base } = await startPreview({ apiPort: api.port })
    const r = await fetch(`${base}/api/session/bootstrap`, {
      method: 'POST',
      headers: { Authorization: basic(USER, PASSWORD) },
    })
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
  })

  it('本機免帳密（loopback＋loopback Host）維持 PD-20 的快取標頭', async () => {
    const { base } = await startPreview({ withAuth: false })
    expect((await fetch(`${base}/`)).headers.get('cache-control')).toBe('no-cache')
    expect((await fetch(`${base}/${ASSET}`)).headers.get('cache-control')).toBe(
      'public, max-age=0, must-revalidate'
    )
  })
})

#!/usr/bin/env node
// PD-20：本機／遠端 MacBook 共用的 3002 靜態預覽，前景單一程序。
//
// 取代舊 `ensure-server.sh` 每 60 秒醒來、`nohup npx serve … &`、共用 /tmp pidfile 讀寫與 kill
// 的作法。這支只做一件事：在前景供應一個已 build 的 dist，直到被停止。保活交給唯一主管
// （launchd 範本 `config/launchd/com.portfolio.local-server.plist.template`），這裡沒有重啟迴圈、
// 沒有 pidfile、不對任何其他程序送訊號。
//
// 為什麼不是 `serve`：`npx serve` 現場下載、版本不固定；serve@14 遇埠占用會靜默換埠
// （--no-port-switching 不可靠）。這支只用 Node 內建模組，不下載任何東西。
//
// socket 契約（2026-12-07 HA 裁決）：
//   * 正式：TCP 3002、`::` 加 `ipv6Only: false`，同一 socket 收 IPv4（mapped）與 IPv6。
//     不得改成只綁 loopback、某張網卡或只 IPv4 的 `0.0.0.0`。
//   * listen 前後都對「全部本機位址」（127.0.0.1、::1 與每張介面的 IPv4／IPv6；略過 link-local）探測：
//     listen 前任一位址已有人接 → 拒啟；loopback 無法確認 → 拒啟；額外介面位址暫時連不上只記診斷。
//     listen 後 loopback 必須由「這個 server 實例」接到，任何位址被別的實例接走都拒啟
//     （比對連線來源埠，不只看有沒有 200），否則拒啟——擋住較特定位址（例如只綁 tailnet IPv4）的既有
//     listener（macOS／BSD 上它可與 wildcard 並存並搶走該位址的連線）、系統層 v6only 讓 IPv4 進不來等情況。
//   * 埠被占、dist 缺失、設定不合法 → 印明確診斷、exit 78，不換埠、不終止占用者。
//
// 靜態檔：GET/HEAD；無目錄清單；拒絕點檔／父路徑；檔案 realpath 必須在 dist 內（根外
// symlink 一律 404）。
//
// 來源限制（PD-31，HA 2026-12-12 裁 A2）：每個請求先看 TCP 來源位址，只收 loopback（127/8、::1）與
// tailnet（100.64.0.0/10、fd7a:115c:a1e0::/48）；其餘（區網、其他）一律 403、不驗帳密、不轉接。
// 在請求層判斷，不靠 bind；server 預設 `::` 雙棧與自我探測不變（launchd 範本另外固定只聽 127.0.0.1）。
//
// API 轉接（PD-31，選用）：同時給 htpasswd 與代理密鑰檔才開（環境變數 PD_PREVIEW_HTPASSWD_FILE、
// PD_PREVIEW_PROXY_SECRET_FILE、PD_PREVIEW_API_UPSTREAM，或同名命令列參數；launchd 範本用環境變數，
// 回退到舊 release 時舊 server 會忽略它們、退回純靜態而不是拒啟）。行為對齊 LAN 上的 Apache：
//   * `/api/*` 與 `/healthz` 一律先驗 Basic 帳密（htpasswd，支援 `$apr1$`、`{SHA}`），錯或沒帶 → 401、不轉接。
//   * tailnet 來源連靜態頁也要帳密（瀏覽器一開頁就跳登入框，之後同源請求自動帶上）；loopback 的靜態頁
//     維持免帳密，讓本機 `verify`／CD healthcheck 照舊；但 Host 必須是 127.0.0.1／[::1]／localhost（＋本埠），
//     其他 Host 視同非本機（擋 DNS rebinding）。驗過帳密才拿到的回應（含轉接）一律 `Cache-Control: no-store`。
//   * 沒設帳密時只供 loopback：tailnet 來源連靜態資產也 403（無從驗明來源）。
//   * 轉接前刪掉用戶端送來的 `x-jcv-authenticated-user`、`x-jcv-proxy-secret`（含底線變體）、
//     `authorization`、`x-forwarded-*` 與 hop-by-hop header，再由這裡寫入代理使用者與密鑰；本文邊界由這裡重建。
//   * 登入 claim（`pf_auth_claim`）的 Set-Cookie 拿掉 `Secure`：3002 是 http，瀏覽器會丟掉 http 來源設的
//     Secure cookie，登入就會失效；tailnet 傳輸已由 WireGuard 加密。其他 cookie 原樣轉回。
//   * 上游只接受 loopback http（預設 http://127.0.0.1:3000），走專屬直連 agent（不吃環境 proxy）。
//     htpasswd 與代理密鑰檔只在啟動時讀一次。選填 PD_PREVIEW_LOGIN_FILE（絕對路徑）替 podcast 驗證，
//     每次登入都核對檔案狀態，換密碼免重啟。受保護的請求依來源 IP 與本機 Host 判斷分開限流。
//
// 用法：
//   node scripts/local-preview-server.mjs serve --root <dist> [--port 3002] [--host ::] \
//        [--htpasswd <file> --proxy-secret-file <file> [--api-upstream http://127.0.0.1:3000]]
//   node scripts/local-preview-server.mjs verify --root <dist> --url http://127.0.0.1:3002 \
//        [--url http://[::1]:3002 ...] [--asset assets/index-xxxx.js]
//   node scripts/local-preview-server.mjs check-auth --htpasswd <file> --proxy-secret-file <file> \
//        [--api-upstream http://127.0.0.1:3000] [--probe-auth-file <file>]   # 只印帳號數與雜湊種類，不印內容
//   （--probe-auth-file：單行 帳號:密碼，沿用服務登入驗證；只回 probe: "match"，不符則 exit 78）
// `--host`：預設 `::`（PD-20 雙棧）；launchd 範本自 PD-31 第 5 輪固定 `127.0.0.1`（只聽本機，回退到舊版也安全）。

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const EXIT_CONFIG = 78 // EX_CONFIG：拒啟（埠被占、dist 缺、設定錯）
export const EXIT_VERIFY_FAIL = 1
export const DEFAULT_PORT = 3002
export const WILDCARD_HOST = '::'
export const ALLOWED_HOSTS = new Set([WILDCARD_HOST, '127.0.0.1', '::1'])

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
}

export class ConfigError extends Error {}

function log(event, fields = {}) {
  process.stderr.write(
    `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, event, ...fields })}\n`
  )
}

export function parseArgs(argv) {
  const [command, ...rest] = argv
  const opts = { command, urls: [], assets: [] }
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i]
    const value = rest[i + 1]
    if (value === undefined || value.startsWith('--')) throw new ConfigError(`${key} 缺值`)
    i += 1
    if (key === '--root') opts.root = value
    else if (key === '--port') opts.port = value
    else if (key === '--host') opts.host = value
    else if (key === '--url') opts.urls.push(value)
    else if (key === '--asset') opts.assets.push(value)
    else if (key === '--htpasswd') opts.htpasswd = value
    else if (key === '--proxy-secret-file') opts.proxySecretFile = value
    else if (key === '--api-upstream') opts.apiUpstream = value
    else if (key === '--probe-auth-file') opts.probeAuthFile = value
    else throw new ConfigError(`未知參數 ${key}`)
  }
  return opts
}

/** 驗證設定並回傳正規化結果；任何不合法都丟 ConfigError（呼叫端 exit 78）。 */
export function resolveServeConfig(opts) {
  if (!opts.root) throw new ConfigError('--root <dist> 必填（不預設、不現場 build）')
  if (opts.port !== undefined && !/^[0-9]{1,5}$/.test(opts.port))
    throw new ConfigError(`port 不合法：${opts.port}`)
  const port = opts.port === undefined ? DEFAULT_PORT : Number(opts.port)
  if (port < 1 || port > 65535) throw new ConfigError(`port 不合法：${opts.port}`)
  const host = opts.host ?? WILDCARD_HOST
  if (!ALLOWED_HOSTS.has(host))
    throw new ConfigError(`host 只接受 :: （正式雙棧）或測試用 127.0.0.1／::1，收到 ${host}`)
  let root
  try {
    root = fs.realpathSync(path.resolve(opts.root))
  } catch {
    throw new ConfigError(`dist 不存在：${opts.root}`)
  }
  if (!fs.statSync(root).isDirectory()) throw new ConfigError(`dist 不是目錄：${root}`)
  // 與 HTTP `/`、verify 共用同一條規則：拿不到 `/` 就拒啟，不另寫一套 index 檢查。
  const index = readServedFile(root, '/')
  if (!index) throw new ConfigError(`dist 缺可供應的 index.html（須為根內一般檔、非點檔）：${root}`)
  const auth = resolveAuthConfig(opts)
  if (
    auth &&
    auth.upstream.port === port &&
    (host === WILDCARD_HOST || host === auth.upstream.host)
  )
    throw new ConfigError(`--api-upstream 指回自己（埠 ${port}）會無限轉接`)
  return { root, port, host, indexSha256: sha256Bytes(index.body), auth }
}

// ---------------------------------------------------------------------------------------------
// PD-31：來源限制、Basic 帳密、API 轉接
// ---------------------------------------------------------------------------------------------

export const DEFAULT_API_UPSTREAM = 'http://127.0.0.1:3000'
export const AUTH_REALM = 'jcv dashboard'
const PROXY_USER_HEADER = 'x-jcv-authenticated-user'
const PROXY_SECRET_HEADER = 'x-jcv-proxy-secret'
const UPSTREAM_TIMEOUT_MS = 5 * 60 * 1000

const LOOPBACK_NETS = new net.BlockList()
LOOPBACK_NETS.addSubnet('127.0.0.0', 8, 'ipv4')
LOOPBACK_NETS.addAddress('::1', 'ipv6')
// Tailscale：IPv4 用 CGNAT 段 100.64.0.0/10，IPv6 用 fd7a:115c:a1e0::/48。
const TAILNET_NETS = new net.BlockList()
TAILNET_NETS.addSubnet('100.64.0.0', 10, 'ipv4')
TAILNET_NETS.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')

/** TCP 來源位址 → 'loopback' | 'tailnet' | 'denied'。IPv4-mapped IPv6 先還原成 IPv4。 */
export function classifySource(remoteAddress) {
  const addr = normalizeAddr(remoteAddress)
  const family = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null
  if (!family) return 'denied'
  if (LOOPBACK_NETS.check(addr, family)) return 'loopback'
  if (TAILNET_NETS.check(addr, family)) return 'tailnet'
  return 'denied'
}

/** `/api/` 開頭或剛好 `/healthz`（對齊 Apache 的 `<Location "/api/">`、`<Location "/healthz">`）。 */
export function isProxyPath(rawPath) {
  return rawPath.startsWith('/api/') || rawPath === '/healthz'
}

const ITOA64 = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

function md5(...parts) {
  const h = crypto.createHash('md5')
  for (const p of parts) h.update(p)
  return h.digest()
}

/** Apache `$apr1$`（md5crypt，magic 換成 `$apr1$`）。password 為位元組；salt 至多 8 字元。 */
export function apr1Crypt(password, salt) {
  const pw = Buffer.isBuffer(password) ? password : Buffer.from(String(password), 'utf8')
  const s = Buffer.from(String(salt).slice(0, 8), 'latin1')
  const magic = Buffer.from('$apr1$', 'latin1')
  const ctx = crypto.createHash('md5')
  ctx.update(pw)
  ctx.update(magic)
  ctx.update(s)
  let fin = md5(pw, s, pw)
  for (let pl = pw.length; pl > 0; pl -= 16) ctx.update(fin.subarray(0, Math.min(pl, 16)))
  for (let i = pw.length; i; i >>= 1) ctx.update(i & 1 ? Buffer.from([0]) : pw.subarray(0, 1))
  fin = ctx.digest()
  for (let i = 0; i < 1000; i += 1) {
    const parts = []
    parts.push(i & 1 ? pw : fin)
    if (i % 3) parts.push(s)
    if (i % 7) parts.push(pw)
    parts.push(i & 1 ? fin : pw)
    fin = md5(...parts)
  }
  let out = ''
  const to64 = (v, n) => {
    for (let k = 0; k < n; k += 1) {
      out += ITOA64[v & 0x3f]
      v >>= 6
    }
  }
  to64((fin[0] << 16) | (fin[6] << 8) | fin[12], 4)
  to64((fin[1] << 16) | (fin[7] << 8) | fin[13], 4)
  to64((fin[2] << 16) | (fin[8] << 8) | fin[14], 4)
  to64((fin[3] << 16) | (fin[9] << 8) | fin[15], 4)
  to64((fin[4] << 16) | (fin[10] << 8) | fin[5], 4)
  to64(fin[11], 2)
  return `$apr1$${s.toString('latin1')}$${out}`
}

const APR1_RE = /^\$apr1\$([^$]{1,8})\$[./0-9A-Za-z]{22}$/
const SHA_RE = /^\{SHA\}[A-Za-z0-9+/]{27}=$/
const PRINTABLE_RE = /^[\x21-\x7e]+$/

function hashScheme(hash) {
  if (APR1_RE.test(hash)) return 'apr1'
  if (SHA_RE.test(hash)) return 'sha1'
  return null
}

function safeEqual(a, b) {
  const x = Buffer.from(a, 'latin1')
  const y = Buffer.from(b, 'latin1')
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

/** 驗一組密碼（位元組）是否符合 htpasswd 雜湊；不支援的格式一律 false。 */
export function verifyHtpasswdHash(hash, password) {
  const scheme = hashScheme(hash)
  if (scheme === 'apr1') return safeEqual(apr1Crypt(password, APR1_RE.exec(hash)[1]), hash)
  if (scheme === 'sha1')
    return safeEqual(`{SHA}${crypto.createHash('sha1').update(password).digest('base64')}`, hash)
  return false
}

/**
 * htpasswd 文字 → Map(user → hash)。錯誤訊息只帶行號與原因，不帶帳號或雜湊內容。
 * 只收 `$apr1$`（Apache 預設）與 `{SHA}`；bcrypt、crypt、明文都拒啟，不默默當成驗不過。
 */
export function parseHtpasswd(text) {
  const users = new Map()
  String(text)
    .split(/\r?\n/)
    .forEach((line, idx) => {
      const t = line.trim()
      if (!t || t.startsWith('#')) return
      const colon = t.indexOf(':')
      if (colon <= 0) throw new ConfigError(`htpasswd 第 ${idx + 1} 行格式錯（須為 user:hash）`)
      const user = t.slice(0, colon)
      const hash = t.slice(colon + 1).split(':')[0]
      if (!PRINTABLE_RE.test(user))
        throw new ConfigError(`htpasswd 第 ${idx + 1} 行帳號含空白或不可見字元`)
      if (users.has(user)) throw new ConfigError(`htpasswd 第 ${idx + 1} 行帳號重複`)
      if (!hashScheme(hash))
        throw new ConfigError(
          `htpasswd 第 ${idx + 1} 行雜湊格式不支援（只支援 $apr1$ 與 {SHA}；bcrypt 等請改用 htpasswd -m 重建）`
        )
      users.set(user, hash)
    })
  if (users.size === 0) throw new ConfigError('htpasswd 沒有任何帳號')
  return users
}

/**
 * 代理密鑰檔 → 密鑰字串。接受兩種格式：
 *   1. 沿用 Apache 的 `RequestHeader set X-JCV-Proxy-Secret "…"`（恰好一行；同檔其他 Apache 指令略過）
 *   2. 單行、無空白的純密鑰
 * 錯誤訊息不帶檔案內容。
 */
export function parseProxySecret(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
  const re = /^RequestHeader\s+set\s+X-JCV-Proxy-Secret\s+(?:"([^"]*)"|(\S+))(?:\s+early)?$/i
  const apache = lines.map((l) => re.exec(l)).filter(Boolean)
  let value
  if (apache.length === 1) value = apache[0][1] ?? apache[0][2]
  else if (apache.length === 0 && lines.length === 1 && !/\s/.test(lines[0])) value = lines[0]
  else
    throw new ConfigError(
      '代理密鑰檔格式無法辨識（須為單行密鑰，或恰好一行 Apache `RequestHeader set X-JCV-Proxy-Secret "…"`）'
    )
  value = value.trim()
  if (!value || !PRINTABLE_RE.test(value)) throw new ConfigError('代理密鑰為空或含空白／不可見字元')
  return value
}

/** 讀私密設定檔：必須是一般檔、群組與其他人不可寫；內容只回給呼叫端，不記錄。 */
function readPrivateFile(file, label) {
  // 錯誤訊息只帶 label，不帶路徑：路徑含本機帳號，而 refused 訊息會進啟動日誌。
  // 必須是絕對路徑：launchd 的 WorkingDirectory 換版時會變，相對路徑會悄悄指到別處。
  if (!path.isAbsolute(file)) throw new ConfigError(`${label} 必須是絕對路徑`)
  let real
  let stat
  try {
    real = fs.realpathSync(file)
    stat = fs.statSync(real)
  } catch {
    throw new ConfigError(`${label} 不存在或讀不到`)
  }
  if (!stat.isFile()) throw new ConfigError(`${label} 不是一般檔`)
  if (stat.mode & 0o022) throw new ConfigError(`${label} 群組或其他人可寫，拒用`)
  try {
    return fs.readFileSync(real, 'utf8')
  } catch {
    throw new ConfigError(`${label} 讀不到`)
  }
}

/**
 * 上游只收 loopback http，帶明確埠、無路徑／帳密／查詢字串。直接驗原始字串而不是交給 URL 解析：
 * `new URL()` 會把 `:80` 正規化掉（明寫的 80 反而被拒），而 `:0` 會被 Node 當成連 80。
 */
const UPSTREAM_RE = /^http:\/\/(127\.0\.0\.1|\[::1\]):([0-9]{1,5})\/?$/

export function parseUpstream(raw) {
  const m = UPSTREAM_RE.exec(String(raw ?? ''))
  const port = m ? Number(m[2]) : NaN
  if (!m || !/^[1-9]/.test(m[2]) || port < 1 || port > 65535)
    throw new ConfigError(
      'API 上游只接受 http://127.0.0.1:<1-65535> 或 http://[::1]:<1-65535>（原值不印出，可能含帳密）'
    )
  const host = m[1] === '[::1]' ? '::1' : m[1]
  return { host, port, origin: `http://${m[1]}:${port}` }
}

// launchd 範本用環境變數傳設定，不用命令列參數：CD 回退到 PD-31 以前的 release 時，舊 server 會把
// 不認得的參數當錯誤拒啟（3002 整個掛掉），但會忽略不認得的環境變數（退回純靜態，服務仍在）。
export const ENV_HTPASSWD = 'PD_PREVIEW_HTPASSWD_FILE'
export const ENV_PROXY_SECRET = 'PD_PREVIEW_PROXY_SECRET_FILE'
export const ENV_API_UPSTREAM = 'PD_PREVIEW_API_UPSTREAM'
export const ENV_LOGIN_FILE = 'PD_PREVIEW_LOGIN_FILE'

/**
 * 兩個檔案都給才開轉接；只給一個是設定錯。沒給回 null（行為與 PD-20 相同：沒有 API）。
 * 來源：命令列參數優先，其次環境變數（空字串視為沒給）。
 */
export function resolveAuthConfig(opts, env = process.env) {
  // 原值照用、不去空白：pd-migrate 的排練守門核對的就是這個字串，兩邊必須一致
  const pick = (flag, name) => flag || (env?.[name] ? String(env[name]) : undefined)
  const htpasswdPath = pick(opts.htpasswd, ENV_HTPASSWD)
  const secretPath = pick(opts.proxySecretFile, ENV_PROXY_SECRET)
  const upstreamRaw = pick(opts.apiUpstream, ENV_API_UPSTREAM)
  const loginFile = pick(undefined, ENV_LOGIN_FILE)
  if (loginFile && !path.isAbsolute(loginFile))
    throw new ConfigError(`${ENV_LOGIN_FILE} 必須是絕對路徑`)
  if (!htpasswdPath && !secretPath && !upstreamRaw) return null
  if (!htpasswdPath || !secretPath)
    throw new ConfigError(
      `API 轉接需要同時給 htpasswd 與代理密鑰檔（--htpasswd／${ENV_HTPASSWD}、--proxy-secret-file／${ENV_PROXY_SECRET}）`
    )
  const htpasswd = readPrivateFile(htpasswdPath, 'htpasswd')
  const secretFile = readPrivateFile(secretPath, '代理密鑰檔')
  const users = parseHtpasswd(htpasswd)
  const proxySecret = parseProxySecret(secretFile)
  const upstream = parseUpstream(upstreamRaw ?? DEFAULT_API_UPSTREAM)
  return { users, proxySecret, upstream, loginFile }
}

/**
 * check-auth --probe-auth-file：單行 `帳號:密碼` 是否能通過服務的登入設定。不符或格式錯 → ConfigError（不帶帳號、密碼、路徑）。
 * 供換版工具在停舊服務前確認驗收帳密是對的。
 */
export function checkProbeCredentials(file, users, loginFile) {
  const text = readPrivateFile(file, 'probe 帳密檔')
  const lines = text.split(/\r?\n/).filter((l) => l !== '')
  if (lines.length !== 1 || lines[0].indexOf(':') <= 0)
    throw new ConfigError('probe 帳密檔格式須為單行 帳號:密碼（內容不印出）')
  const header = `Basic ${Buffer.from(lines[0], 'utf8').toString('base64')}`
  if (!authenticateBasic(header, users, createPodcastVerifier(loginFile))) {
    const target = loginFile && lines[0].startsWith('podcast:') ? 'podcast 登入檔' : 'htpasswd'
    throw new ConfigError(`probe 帳密檔的帳密不符 ${target}（內容不印出）`)
  }
  return 'match'
}

/** 給日誌與 check-auth：只有帳號數、雜湊種類、上游；不含帳號名、雜湊、密鑰，也不含檔案路徑（路徑帶本機帳號）。 */
export function describeAuth(auth) {
  if (!auth) return null
  const schemes = [...new Set([...auth.users.values()].map(hashScheme))].sort()
  return {
    upstream: auth.upstream.origin,
    users: auth.users.size,
    schemes,
  }
}

// 帳號不存在時也跑一次同成本的雜湊，避免從回應時間猜帳號是否存在。
const DUMMY_APR1 = '$apr1$pd31dumy$7Wm7QZ0oYQdIYk3u9X3Vx/'

/** Authorization header → 通過的帳號名；任何不符回 null。 */
export function authenticateBasic(header, users, verifyPodcast, attempt) {
  const m = /^Basic\s+([A-Za-z0-9+/]+={0,2})\s*$/i.exec(String(header || ''))
  if (!m || m[1].length > 4096) return null
  const decoded = Buffer.from(m[1], 'base64')
  const sep = decoded.indexOf(0x3a)
  if (sep <= 0) return null
  const user = decoded.subarray(0, sep).toString('latin1')
  const password = decoded.subarray(sep + 1)
  if (user === 'podcast' && verifyPodcast)
    return verifyPodcast(header, password, attempt) ? user : null
  const hash = users.get(user)
  const ok = verifyHtpasswdHash(hash ?? DUMMY_APR1, password)
  return hash && ok ? user : null
}

const PODCAST_ITERATIONS = 210_000
const PODCAST_RECORD_MAX_BYTES = 1024
const LOGIN_CACHE_TTL_MS = 5 * 60 * 1000
const LOGIN_CACHE_LIMIT = 64
const FAILURE_WINDOW_MS = 15 * 60 * 1000
const FAILURE_LIMIT = 5
const FAILURE_BUCKET_LIMIT = 4096

function decodeLoginField(value, bytes) {
  if (typeof value !== 'string') return null
  const decoded = Buffer.from(value, 'base64')
  return decoded.length === bytes && decoded.toString('base64') === value ? decoded : null
}

function readPodcastRecord(fd) {
  const buffer = Buffer.alloc(PODCAST_RECORD_MAX_BYTES + 1)
  const length = fs.readSync(fd, buffer, 0, buffer.length, 0)
  if (length > PODCAST_RECORD_MAX_BYTES) throw new ConfigError('檔案太大')
  let record
  try {
    record = JSON.parse(buffer.toString('utf8', 0, length))
  } catch {
    throw new ConfigError('JSON 格式不符')
  }
  const salt = decodeLoginField(record?.salt, 16)
  const hash = decodeLoginField(record?.hash, 32)
  if (
    record?.user !== 'podcast' ||
    record.alg !== 'pbkdf2-sha256' ||
    record.iterations !== PODCAST_ITERATIONS ||
    !salt ||
    !hash
  )
    throw new ConfigError('帳號或雜湊格式不符')
  return { salt, hash }
}

function createPodcastVerifier(file, now = () => performance.now()) {
  if (!file) return undefined
  const accepted = new Map()
  let version
  let lastReason
  return (header, password, attempt) => {
    try {
      // 先開再驗同一個 fd。O_NONBLOCK 避免誤設成 FIFO 時卡住整個 server。
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK)
      let key
      let record
      try {
        const stat = fs.fstatSync(fd, { bigint: true })
        if (!stat.isFile()) throw new ConfigError('不是一般檔')
        if ((stat.mode & 0o7777n & ~0o600n) !== 0n) throw new ConfigError('權限超出 0600')
        // inode／ctime 可辨識保留 mtime 的原子換檔或覆寫。
        const current = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`
        if (current !== version) {
          accepted.clear()
          version = current
        }
        if (attempt?.rejectedVersion === current) return false
        key = sha256Bytes(header)
        if (accepted.get(key) > now()) return true
        record = readPodcastRecord(fd)
      } finally {
        fs.closeSync(fd)
      }
      const computed = crypto.pbkdf2Sync(password, record.salt, PODCAST_ITERATIONS, 32, 'sha256')
      lastReason = undefined
      if (!crypto.timingSafeEqual(computed, record.hash)) {
        if (attempt) attempt.rejectedVersion = version
        return false
      }
      if (accepted.size >= LOGIN_CACHE_LIMIT) accepted.delete(accepted.keys().next().value)
      accepted.set(key, now() + LOGIN_CACHE_TTL_MS)
      return true
    } catch (error) {
      accepted.clear()
      const reason =
        error instanceof ConfigError
          ? error.message
          : error.code === 'ENOENT'
            ? '檔案不存在'
            : '讀取或驗證失敗'
      if (reason !== lastReason) log('podcast-login-unavailable', { reason })
      lastReason = reason
      return false
    }
  }
}

function createBasicLogin(auth, now) {
  const verifyPodcast = createPodcastVerifier(auth.loginFile, now)
  const failures = new Map()
  return (header, remoteAddress, trustedLocal) => {
    const sourceKey = `${normalizeAddr(remoteAddress)}:${trustedLocal}`
    const time = now()
    const previous = failures.get(sourceKey)
    const blockedUntil = previous?.blockedUntil ?? 0
    if (blockedUntil > time) return { retryAfter: Math.ceil((blockedUntil - time) / 1000) }

    if (header === undefined) return {}
    const attempts = previous?.attempts ?? new Map()
    for (const [digest, attempt] of attempts) {
      if (attempt.firstFailedAt <= time - FAILURE_WINDOW_MS) attempts.delete(digest)
    }
    const digest = sha256Bytes(header)
    const recorded = attempts.get(digest)
    const attempt = recorded ?? { firstFailedAt: time }
    // 留下原本的計次時間。換檔後只重驗摘要，成功也不清除整桶的失敗。
    const user = authenticateBasic(header, auth.users, verifyPodcast, attempt)
    if (user) return { user }
    if (recorded) return {}
    attempts.set(digest, attempt)
    failures.delete(sourceKey)
    if (failures.size >= FAILURE_BUCKET_LIMIT) failures.delete(failures.keys().next().value)
    failures.set(sourceKey, {
      attempts,
      blockedUntil: attempts.size >= FAILURE_LIMIT ? time + FAILURE_WINDOW_MS : 0,
    })
    return {}
  }
}

/** Set-Cookie 去掉 `Secure` 屬性（只動屬性段，不動名稱與值）。 */
export function stripSecureAttribute(cookie) {
  const parts = String(cookie).split(';')
  return [parts[0], ...parts.slice(1).filter((p) => p.trim().toLowerCase() !== 'secure')].join(';')
}

// 只有登入 claim cookie 需要在 http 上活下來；其他 cookie 原樣轉回（帶 Secure 的會被瀏覽器丟掉，不擴大暴露）。
const HTTP_ALLOWED_COOKIES = new Set(['pf_auth_claim'])

export function rewriteSetCookie(cookie) {
  const name = String(cookie).split(';')[0].split('=')[0].trim()
  return HTTP_ALLOWED_COOKIES.has(name) ? stripSecureAttribute(cookie) : cookie
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])
// 用戶端不得自帶：身分／密鑰（含底線變體，比對前把 `_` 換成 `-`）、帳密、轉接來源資訊。
const STRIPPED_REQUEST = new Set([
  PROXY_USER_HEADER,
  PROXY_SECRET_HEADER,
  'authorization',
  'forwarded',
  'x-real-ip',
  'host',
])

function connectionTokens(headers) {
  return String(headers.connection || '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * 轉給上游的 request header：先刪用戶端自帶的敏感／hop-by-hop header，再由這裡寫入。
 * 本文邊界由這裡重建，不讓用戶端左右：Node 已把收到的本文解碼成位元組流，原本是 chunked 就明確以
 * chunked 轉出，否則沿用 Content-Length（`Connection` 列出 content-length 也不刪）；兩者皆無＝沒有本文。
 * 不然像 DELETE 這類 Node 預設不用 chunked 的 method，本文會無邊界地接在 header 後，被上游當成下一筆請求。
 */
export function buildUpstreamHeaders(reqHeaders, { user, proxySecret, upstream, remoteAddress }) {
  const listed = connectionTokens(reqHeaders)
  const out = {}
  for (const [name, value] of Object.entries(reqHeaders)) {
    const key = name.toLowerCase()
    const canonical = key.replace(/_/g, '-')
    if (canonical === 'content-length') continue
    if (HOP_BY_HOP.has(canonical) || listed.includes(key) || listed.includes(canonical)) continue
    if (STRIPPED_REQUEST.has(canonical) || canonical.startsWith('x-forwarded-')) continue
    out[key] = value
  }
  if (reqHeaders['transfer-encoding'] !== undefined) out['transfer-encoding'] = 'chunked'
  else if (reqHeaders['content-length'] !== undefined)
    out['content-length'] = reqHeaders['content-length']
  out.host = upstream.host.includes(':')
    ? `[${upstream.host}]:${upstream.port}`
    : `${upstream.host}:${upstream.port}`
  out['x-forwarded-for'] = normalizeAddr(remoteAddress)
  out['x-forwarded-proto'] = 'http'
  out[PROXY_USER_HEADER] = user
  out[PROXY_SECRET_HEADER] = proxySecret
  return out
}

/** 上游回應 header：刪 hop-by-hop，登入 claim 的 Set-Cookie 去掉 Secure。 */
export function buildDownstreamHeaders(upHeaders) {
  const listed = connectionTokens(upHeaders)
  const out = {}
  for (const [name, value] of Object.entries(upHeaders)) {
    const key = name.toLowerCase()
    if (HOP_BY_HOP.has(key) || listed.includes(key)) continue
    // 轉接回應都是登入後的私有資料：一律 no-store，上游的快取標頭不往下傳
    if (key === 'cache-control' || key === 'expires' || key === 'pragma') continue
    out[key] = key === 'set-cookie' ? [].concat(value).map(rewriteSetCookie) : value
  }
  out['cache-control'] = 'no-store'
  return out
}

/**
 * loopback 免帳密只給「Host 是 loopback 名稱」的請求：127.0.0.1、[::1]、localhost，埠須是本 server 的埠（或省略）。
 * 擋 DNS rebinding：外部網站把自己的網域解析到 127.0.0.1 時，瀏覽器送出的 Host 是那個網域，不會被當成本機請求。
 */
const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|\[::1\]|localhost)(?::([0-9]{1,5}))?$/i

export function isApprovedLoopbackHost(hostHeader, port) {
  if (typeof hostHeader !== 'string') return false
  const m = LOOPBACK_HOST_RE.exec(hostHeader)
  if (!m) return false
  return m[2] === undefined || Number(m[2]) === Number(port)
}

function sendPlain(res, status, text, extra = {}, method = 'GET') {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  })
  res.end(method === 'HEAD' ? undefined : `${text}\n`)
}

// 專屬直連 agent：不吃 NODE_USE_ENV_PROXY／HTTP_PROXY（全域 agent 會），不重用連線，
// 確保帶著代理密鑰的請求只會直接送到 loopback 上游。
const UPSTREAM_AGENT = new http.Agent({ keepAlive: false })

function proxyToApi(auth, req, res, user) {
  const { upstream } = auth
  const headers = buildUpstreamHeaders(req.headers, {
    user,
    proxySecret: auth.proxySecret,
    upstream,
    remoteAddress: req.socket.remoteAddress,
  })
  const upReq = http.request(
    {
      host: upstream.host,
      port: upstream.port,
      family: upstream.host.includes(':') ? 6 : 4,
      agent: UPSTREAM_AGENT,
      method: req.method,
      path: req.url,
      headers,
      timeout: UPSTREAM_TIMEOUT_MS,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode, buildDownstreamHeaders(upRes.headers))
      upRes.pipe(res)
      upRes.once('error', () => res.destroy())
    }
  )
  upReq.once('timeout', () =>
    upReq.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
  )
  upReq.once('error', (err) => {
    if (res.headersSent) {
      res.destroy()
      return
    }
    log('proxy-error', { code: err.code || err.message })
    sendPlain(res, err.code === 'ETIMEDOUT' ? 504 : 502, 'Bad Gateway', {}, req.method)
  })
  res.once('close', () => {
    if (!res.writableFinished) upReq.destroy()
  })
  req.pipe(upReq)
}

export function sha256Bytes(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * URL 路徑 → dist 內實體檔；不合法或不存在回 null（一律 404，不洩漏原因）。
 * 規則：拒絕任何以 `.` 開頭的段（點檔、`.`、`..`）、反斜線、NUL；目錄只回其 index.html，
 * 不列清單；無副檔名找不到時試 `<path>.html`（對齊舊 serve 的 cleanUrls）；realpath 必須在根內。
 */
export function resolveRequestFile(root, rawPath) {
  let decoded
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return null
  }
  if (!decoded.startsWith('/') || decoded.includes('\0') || decoded.includes('\\')) return null
  const segments = decoded.split('/').filter((s) => s !== '')
  if (segments.some((s) => s.startsWith('.'))) return null
  const candidates = []
  const joined = path.join(root, ...segments)
  if (decoded.endsWith('/') || segments.length === 0)
    candidates.push(path.join(joined, 'index.html'))
  else {
    candidates.push(joined, path.join(joined, 'index.html'))
    if (!path.extname(joined)) candidates.push(`${joined}.html`)
  }
  for (const candidate of candidates) {
    let real
    try {
      real = fs.realpathSync(candidate)
    } catch {
      continue
    }
    if (!isInside(root, real)) continue
    // realpath 後的每一段也不能是點檔（根內 symlink 指向根內點檔同樣拒絕）
    if (
      path
        .relative(root, real)
        .split(path.sep)
        .some((s) => s.startsWith('.'))
    )
      continue
    let stat
    try {
      stat = fs.statSync(real)
    } catch {
      continue
    }
    if (stat.isFile()) return real
  }
  return null
}

/**
 * 解析後以 fd 讀取並驗證「讀到的就是檢查過的那個檔」：最後一段 O_NOFOLLOW；O_NONBLOCK 讓被換成 FIFO
 * 的路徑不會卡住 open（之後 fstat 非一般檔即拒）；開檔後重新 realpath，必須仍是同一路徑、仍在根內，且
 * lstat 的 dev/ino 等於已開 fd。路徑在檢查與開檔之間被換成根外目標 → null（404）。
 * 殘餘：父目錄在「開檔」與「重新 realpath」之間被換走再換回（連續兩次競態）仍可能讀到被換入的內容。
 * 所以 runbook 把「服務期間 dist 不可原地替換」列為 HA 換版前提；這裡只負責在前提被破壞時盡量拒絕。
 */
export function readServedFile(root, rawPath, resolve = resolveRequestFile) {
  // `resolve` 只供測試模擬「檢查後才被換掉」的路徑（例如換成 FIFO）；正式呼叫一律用預設。
  const file = resolve(root, rawPath)
  if (!file) return null
  let fd
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
    )
  } catch {
    return null
  }
  try {
    const opened = fs.fstatSync(fd)
    if (!opened.isFile()) return null
    let again
    try {
      again = fs.realpathSync(file)
    } catch {
      return null
    }
    if (again !== file || !isInside(root, again)) return null
    const now = fs.lstatSync(again)
    if (!now.isFile() || now.dev !== opened.dev || now.ino !== opened.ino) return null
    const body = Buffer.alloc(opened.size)
    let off = 0
    while (off < body.length) {
      const n = fs.readSync(fd, body, off, body.length - off, off)
      if (n === 0) break
      off += n
    }
    return { file, body: off === body.length ? body : body.subarray(0, off) }
  } catch {
    return null
  } finally {
    fs.closeSync(fd)
  }
}

export function createPreviewServer(config) {
  // config.classifySource 只供測試模擬 tailnet／區網來源（loopback 測試站做不出 100.x 來源）；正式一律用預設。
  const classify = config.classifySource ?? classifySource
  const { auth } = config
  const login = auth && createBasicLogin(auth, config.now ?? (() => performance.now()))
  const server = http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    const source = classify(req.socket.remoteAddress)
    if (source !== 'loopback' && source !== 'tailnet') {
      log('source-denied', { remote: normalizeAddr(req.socket.remoteAddress) })
      sendPlain(res, 403, 'Forbidden', { Connection: 'close' }, req.method)
      return
    }
    // 免帳密只給「loopback 來源＋loopback Host」：其他 Host（DNS rebinding）比照非本機處理。
    const trustedLocal =
      source === 'loopback' && isApprovedLoopbackHost(req.headers.host, config.port)
    // 沒設帳密（例如 CD 回退帶到沒有轉接設定的 plist）就沒有任何方式驗明來源，
    // 只供本機：tailnet 或非 loopback Host 連靜態資產也拒，避免前端資產（含真實識別資料）匿名外流。
    if (!auth && !trustedLocal) {
      log('source-denied', {
        remote: normalizeAddr(req.socket.remoteAddress),
        reason: source === 'loopback' ? 'host-not-loopback' : 'no-auth-config',
      })
      sendPlain(res, 403, 'Forbidden', { Connection: 'close' }, req.method)
      return
    }
    const rawPath = (req.url || '/').split('?')[0].split('#')[0]
    let authenticated = false
    if (auth) {
      const toApi = isProxyPath(rawPath)
      if (toApi || !trustedLocal) {
        const { user, retryAfter } = login(
          req.headers.authorization,
          req.socket.remoteAddress,
          trustedLocal
        )
        if (retryAfter) {
          sendPlain(
            res,
            429,
            'Too Many Requests',
            { 'Retry-After': String(retryAfter) },
            req.method
          )
          return
        }
        if (!user) {
          sendPlain(
            res,
            401,
            'Unauthorized',
            { 'WWW-Authenticate': `Basic realm="${AUTH_REALM}", charset="UTF-8"` },
            req.method
          )
          return
        }
        authenticated = true
        if (toApi) {
          // 轉給上游的是原始 target，必須與判斷路由用的同一份：只收 origin-form、不含 fragment
          // 本文編碼只接受單純 chunked：複合編碼（如 `gzip, chunked`）轉出時只能標成 chunked，上游會誤讀本文
          const te = req.headers['transfer-encoding']
          if (te !== undefined && String(te).trim().toLowerCase() !== 'chunked') {
            sendPlain(res, 400, 'Bad Request', { Connection: 'close' }, req.method)
            return
          }
          if (!req.url.startsWith('/') || req.url.includes('#')) {
            sendPlain(res, 400, 'Bad Request', {}, req.method)
            return
          }
          proxyToApi(auth, req, res, user)
          return
        }
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed\n')
      return
    }
    const served = readServedFile(config.root, rawPath)
    if (!served) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found\n')
      return
    }
    const { file, body } = served
    const ext = path.extname(file).toLowerCase()
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': body.length,
      // 驗過帳密才拿到的靜態回應是私有的：no-store（不進瀏覽器或中間快取）；本機免帳密照 PD-20
      'Cache-Control': authenticated
        ? 'no-store'
        : ext === '.html'
          ? 'no-cache'
          : 'public, max-age=0, must-revalidate',
    })
    res.end(req.method === 'HEAD' ? undefined : body)
  })
  return server
}

function connectOnce(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`connect ${host}:${port} timeout`))
    }, timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

/**
 * listen 前：對每個本機位址連一次。只有 ECONNREFUSED 算「沒人聽」；接通＝已有 listener，
 * 逾時或其他錯誤＝無法確認。兩者都回報給呼叫端拒啟（不碰對方）。
 * 為什麼要查全部位址：macOS（BSD）上，同 UID 的程序若只綁某個非 loopback 位址（例如 tailnet IPv4）的
 * 同一埠，之後的 `::` wildcard bind 仍可能成功，但打那個位址的連線會被較特定的 listener 接走。
 */
export async function findExistingListener(port, hosts, timeoutMs = 1000) {
  const results = await Promise.all(
    hosts.map(async (host) => {
      try {
        const socket = await connectOnce(host, port, timeoutMs)
        socket.destroy()
        return { host, state: 'occupied' }
      } catch (err) {
        return { host, state: err.code === 'ECONNREFUSED' ? 'free' : 'unknown', code: err.code }
      }
    })
  )
  const occupied = results.filter((r) => r.state === 'occupied').map((r) => r.host)
  const unknown = results
    .filter((r) => r.state === 'unknown')
    .map((r) => `${r.host}(${r.code || 'timeout'})`)
  return { occupied, unknown }
}

/**
 * listen 後：從每個位址連進來，判斷是誰接的（比對 server 端看到的來源埠）。
 *   ours        ＝這個 server 實例接到
 *   other       ＝連得上，但不是這個實例（較特定位址的既有 listener、v6only 等）
 *   unreachable ＝連不上（例如位址仍在 DAD）
 */
export async function probeOwnership(server, port, hosts, timeoutMs = 3000) {
  const seen = new Map()
  const waiters = new Map()
  const onConnection = (socket) => {
    const key = `${normalizeAddr(socket.remoteAddress)}:${socket.remotePort}`
    seen.set(key, true)
    waiters.get(key)?.()
  }
  server.on('connection', onConnection)
  const results = []
  try {
    for (const host of hosts) {
      let client
      try {
        client = await connectOnce(host, port, timeoutMs)
      } catch (err) {
        results.push({ host, state: 'unreachable', code: err.code || 'timeout' })
        continue
      }
      const key = `${normalizeAddr(client.localAddress)}:${client.localPort}`
      const ok =
        seen.has(key) ||
        (await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), timeoutMs)
          waiters.set(key, () => {
            clearTimeout(timer)
            resolve(true)
          })
        }))
      waiters.delete(key)
      client.destroy()
      results.push({ host, state: ok ? 'ours' : 'other' })
    }
  } finally {
    server.off('connection', onConnection)
  }
  return results
}

/** 嚴格版：每個位址都必須由這個實例接到，否則丟錯。 */
export async function selfProbe(server, port, hosts, timeoutMs = 3000) {
  for (const r of await probeOwnership(server, port, hosts, timeoutMs)) {
    if (r.state !== 'ours')
      throw new Error(
        r.state === 'other'
          ? `${r.host}:${port} 連到的不是這個 server 實例`
          : `${r.host}:${port} 連不上（${r.code}）`
      )
  }
}

function normalizeAddr(addr) {
  const address = String(addr || '').replace(/%.*$/, '')
  const mapped = /^(?:::|(?:0{1,4}:){5})ffff:(.+)$/i.exec(address)
  if (!mapped) return address
  const ipv4 = mapped[1]
  if (net.isIPv4(ipv4)) return ipv4
  const hex = /^([a-f\d]{1,4}):([a-f\d]{1,4})$/i.exec(ipv4)
  if (!hex) return address
  const high = Number.parseInt(hex[1], 16)
  const low = Number.parseInt(hex[2], 16)
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
}

/**
 * 本機介面位址（含 loopback），去重。略過 link-local（IPv6 fe80::/10、IPv4 169.254/16）：使用者入口只有
 * 127.0.0.1 與原 tailnet 名／IPv4，不會用 link-local；而 link-local 在介面剛起（DAD）或 awdl 類介面上可能
 * 暫時連不上，納入會讓「無法確認」把正式服務擋在門外。
 */
export function localAddresses(ifaces = os.networkInterfaces()) {
  const out = ['127.0.0.1', '::1']
  for (const list of Object.values(ifaces)) {
    for (const i of list || []) {
      const v6 = i.family === 'IPv6' || i.family === 6
      if (v6 ? /^fe[89ab]/i.test(i.address) : i.address.startsWith('169.254.')) continue
      if (!out.includes(i.address)) out.push(i.address)
    }
  }
  return out
}

/** wildcard 時探測全部本機位址；測試用的單一 loopback host 只探它自己。 */
export function probeHostsFor(host, ifaces) {
  return host === WILDCARD_HOST ? localAddresses(ifaces) : [host]
}

/** 必須連得上且歸屬本實例的位址：loopback（使用者的本機入口）。其餘介面位址是「額外」位址。 */
export function mandatoryHostsFor(host) {
  return host === WILDCARD_HOST ? ['127.0.0.1', '::1'] : [host]
}

export async function startServe(config) {
  // config.ifaces 只供測試注入介面清單；CLI 不提供，正式一律讀 os.networkInterfaces()。
  const probeHosts = probeHostsFor(config.host, config.ifaces)
  const mandatory = new Set(mandatoryHostsFor(config.host))
  // 規則：任何位址已有人接 → 拒啟；loopback 無法確認 → 拒啟；額外位址暫時連不上（例如 IPv6 仍在
  // DAD）只記診斷、不擋啟動，由 HA 安裝步驟的 lsof 與遠端驗收把關（runbook）。
  // config.findListener 只供測試模擬「bind 前一度連不上」；正式一律用 findExistingListener。
  const { occupied, unknown } = await (config.findListener ?? findExistingListener)(
    config.port,
    probeHosts
  )
  if (occupied.length > 0)
    throw new ConfigError(
      `埠 ${config.port} 已有 listener（${occupied.join(', ')} 可連）；不換埠、不終止占用者`
    )
  const unknownMandatory = unknown.filter((u) => mandatory.has(u.replace(/\(.*$/, '')))
  if (unknownMandatory.length > 0)
    throw new ConfigError(
      `埠 ${config.port} 無法確認是否空閒（${unknownMandatory.join(', ')}）；不換埠、不終止任何程序`
    )
  const server = createPreviewServer(config)
  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EADDRNOTAVAIL' || err.code === 'EACCES')
        reject(new ConfigError(`listen ${config.host} ${config.port} 失敗：${err.code}；不換埠`))
      else reject(err)
    })
    server.listen({
      host: config.host,
      port: config.port,
      ipv6Only: false,
      exclusive: true,
    })
    server.once('listening', resolve)
  })
  const results = await probeOwnership(server, config.port, probeHosts)
  // 任一位址被別的實例接走 → 拒啟（擋住較特定位址的既有 listener，含 bind 後才出現的競態）；
  // loopback 必須是本實例；額外位址連不上只記診斷。
  const bad = results.filter(
    (r) => r.state === 'other' || (mandatory.has(r.host) && r.state !== 'ours')
  )
  if (bad.length > 0) {
    await closeServer(server)
    throw new ConfigError(
      `自我探測失敗：${bad
        .map((r) =>
          r.state === 'other'
            ? `${r.host} 連到的不是這個 server 實例`
            : `${r.host} 連不上（${r.code}）`
        )
        .join('；')}`
    )
  }
  config.probedHosts = results.filter((r) => r.state === 'ours').map((r) => r.host)
  // probeUnreachable 只反映 bind 後的結果（之後仍連不上、未驗歸屬的位址）；bind 前一度連不上、
  // bind 後已確認歸屬本實例的位址只記在 preBindUnknown 作診斷，不算未驗。
  config.probeUnreachable = results
    .filter((r) => r.state === 'unreachable')
    .map((r) => `${r.host}(${r.code})`)
  config.preBindUnknown = unknown.filter((u) => !unknownMandatory.includes(u))
  return server
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections?.()
  })
}

async function fetchBytes(url) {
  const res = await fetch(url, { redirect: 'manual', cache: 'no-store' })
  const body = Buffer.from(await res.arrayBuffer())
  return { status: res.status, body }
}

/**
 * HA／隔離驗收用：每個 URL 的 `/` 與每個 `--asset` 都必須 200，且位元組雜湊等於 dist 內同名檔。
 * 只取位元組比雜湊，不執行應用 JS、不讀瀏覽器狀態。任何一項不符即失敗。
 */
export async function verifyUrls({ root, urls, assets }) {
  if (!root) throw new ConfigError('verify 需要 --root <dist>')
  if (urls.length === 0) throw new ConfigError('verify 至少一個 --url')
  const realRoot = fs.realpathSync(path.resolve(root))
  // 期望值與 server 走同一條讀檔規則（readServedFile），不直接讀 index.html 繞過根／點檔檢查。
  const targets = []
  for (const urlPath of ['/', ...assets.map((a) => `/${a.replace(/^\/+/, '')}`)]) {
    const served = readServedFile(realRoot, urlPath)
    if (!served) throw new ConfigError(`${urlPath} 在 dist 內不可供應（缺檔、點檔或根外）`)
    targets.push({ urlPath, expected: sha256Bytes(served.body) })
  }
  const results = []
  for (const base of urls) {
    for (const { urlPath, expected } of targets) {
      const url = new URL(urlPath, base).toString()
      let status = 0
      let actual = null
      let error = null
      try {
        const got = await fetchBytes(url)
        status = got.status
        actual = sha256Bytes(got.body)
      } catch (err) {
        error = err.cause?.code || err.message
      }
      results.push({
        url,
        status,
        expected,
        actual,
        ok: status === 200 && actual === expected,
        error,
      })
    }
  }
  return { ok: results.every((r) => r.ok), results }
}

async function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    log('refused', { reason: err.message })
    return EXIT_CONFIG
  }
  if (opts.command === 'verify') {
    try {
      const report = await verifyUrls(opts)
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      return report.ok ? 0 : EXIT_VERIFY_FAIL
    } catch (err) {
      log('refused', { reason: err.message })
      return EXIT_CONFIG
    }
  }
  if (opts.command === 'check-auth') {
    try {
      const auth = resolveAuthConfig(opts)
      if (!auth) throw new ConfigError('check-auth 需要 --htpasswd 與 --proxy-secret-file')
      const report = { ok: true, ...describeAuth(auth) }
      if (opts.probeAuthFile)
        report.probe = checkProbeCredentials(opts.probeAuthFile, auth.users, auth.loginFile)
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      return 0
    } catch (err) {
      log('refused', { reason: err.message })
      return EXIT_CONFIG
    }
  }
  if (opts.command !== 'serve') {
    log('refused', { reason: `第一個參數須為 serve、verify 或 check-auth，收到 ${opts.command}` })
    return EXIT_CONFIG
  }
  let config
  let server
  try {
    config = resolveServeConfig(opts)
    server = await startServe(config)
  } catch (err) {
    log('refused', { reason: err.message })
    return err instanceof ConfigError ? EXIT_CONFIG : 1
  }
  const address = server.address()
  log('listening', {
    node: process.version,
    root: config.root,
    indexSha256: config.indexSha256,
    host: config.host,
    port: config.port,
    family: address.family,
    ipv6Only: false,
    selfProbe: config.probedHosts,
    probeUnreachable: config.probeUnreachable,
    preBindUnknown: config.preBindUnknown,
    sourcePolicy: config.auth ? 'loopback+tailnet' : 'loopback-only',
    podcastLoginEnabled: Boolean(config.auth?.loginFile),
    apiProxy: describeAuth(config.auth),
  })
  return await new Promise((resolve) => {
    let stopping = false
    const stop = (signal) => {
      if (stopping) return
      stopping = true
      log('stopping', { signal })
      closeServer(server).then(() => resolve(0))
    }
    process.once('SIGTERM', () => stop('SIGTERM'))
    process.once('SIGINT', () => stop('SIGINT'))
    server.on('error', (err) => {
      log('server-error', { reason: err.message })
      resolve(1)
    })
  })
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}

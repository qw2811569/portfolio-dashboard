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
// 只供靜態檔：GET/HEAD；無目錄清單；拒絕點檔／父路徑；檔案 realpath 必須在 dist 內（根外
// symlink 一律 404）；沒有 API。
//
// 用法：
//   node scripts/local-preview-server.mjs serve --root <dist> [--port 3002] [--host ::]
//   node scripts/local-preview-server.mjs verify --root <dist> --url http://127.0.0.1:3002 \
//        [--url http://[::1]:3002 ...] [--asset assets/index-xxxx.js]
// `--host 127.0.0.1|::1` 只供共享宿主上的測試（不得用 wildcard 開測試站）；正式範本固定 `::`。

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
  return { root, port, host, indexSha256: sha256Bytes(index.body) }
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
  const server = http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed\n')
      return
    }
    const rawPath = (req.url || '/').split('?')[0].split('#')[0]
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
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=0, must-revalidate',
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
  return String(addr || '')
    .replace(/^::ffff:/, '')
    .replace(/%.*$/, '')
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
  if (opts.command !== 'serve') {
    log('refused', { reason: `第一個參數須為 serve 或 verify，收到 ${opts.command}` })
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

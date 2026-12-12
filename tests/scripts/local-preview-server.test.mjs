// @vitest-environment node
// PD-20：3002 本機預覽前景 server、檢查入口與 launchd 範本。
//
// 共享宿主（含 CI）上只開 loopback 測試站、隨機非 3002 埠，絕不以 wildcard（`::`／0.0.0.0）
// 開站。雙棧 wildcard 與非 loopback 介面只在 `PD20_ISOLATED_NET=1` 時跑——那必須由已證明
// 隔離（無預設路由、只有私有測試介面）的 network namespace／VM 設定，見
// docs/runbooks/local-preview-3002.md。loopback 綠燈不證明 wildcard 或 MacBook 可用。

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  ConfigError,
  DEFAULT_PORT,
  EXIT_CONFIG,
  WILDCARD_HOST,
  findExistingListener,
  probeHostsFor,
  startServe,
  readServedFile,
  resolveRequestFile,
  resolveServeConfig,
  selfProbe,
  verifyUrls,
} from '../../scripts/local-preview-server.mjs'

const REPO = process.cwd()
const SERVER = path.join(REPO, 'scripts/local-preview-server.mjs')
const ENSURE = path.join(REPO, 'scripts/ensure-server.sh')
const PLIST = path.join(REPO, 'config/launchd/com.portfolio.local-server.plist.template')
const ASSET = 'assets/index-PD20fixture.js'

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function makeDist() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-dist-'))
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root, 'assets'))
  fs.writeFileSync(
    path.join(root, 'index.html'),
    `<!doctype html><title>pd20 fixture</title><script type="module" src="/${ASSET}"></script>\n`
  )
  fs.writeFileSync(path.join(root, ASSET), 'export const pd20 = "fixture"\n')
  fs.writeFileSync(path.join(root, '.hidden-config'), 'NOT_SERVED=1\n')
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, '.git', 'config'), 'x\n')
  fs.mkdirSync(path.join(root, 'empty-dir'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-outside-'))
  cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }))
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside\n')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'assets', 'escape.txt'))
  fs.symlinkSync(outside, path.join(root, 'escape-dir'))
  fs.symlinkSync(path.join(root, '.hidden-config'), path.join(root, 'assets', 'dot-alias.txt'))
  fs.symlinkSync(path.join(root, ASSET), path.join(root, 'assets', 'inside-alias.js'))
  return fs.realpathSync(root)
}

async function freePort(host = '127.0.0.1') {
  const srv = net.createServer()
  await new Promise((resolve) => srv.listen({ host, port: 0 }, resolve))
  const { port } = srv.address()
  await new Promise((resolve) => srv.close(resolve))
  if (port === DEFAULT_PORT) return freePort(host)
  return port
}

/** 非阻塞跑子程序：spawnSync 會卡住本程序裡的 fixture server。 */
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => (stdout += d))
    child.stderr.on('data', (d) => (stderr += d))
    child.once('exit', (status) => resolve({ status, stdout, stderr }))
  })
}

function hasIPv6Loopback() {
  return Object.values(os.networkInterfaces())
    .flat()
    .some((i) => i && i.family === 'IPv6' && i.address === '::1')
}

/** 以子程序前景跑 server，等到 listening 或結束。 */
function startServer(args, env = {}) {
  const child = spawn(process.execPath, [SERVER, ...args], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  const ready = new Promise((resolve) => {
    child.stderr.on('data', (d) => {
      stderr += d
      const line = stderr.split('\n').find((l) => l.includes('"event":"listening"'))
      if (line) resolve({ listening: JSON.parse(line) })
    })
    child.once('exit', (code, signal) => resolve({ code, signal, stderr }))
  })
  const exited = new Promise((resolve) => child.once('exit', (code) => resolve(code)))
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      await exited
    }
  })
  return { child, ready, exited, stderr: () => stderr }
}

/** 第三方占埠／冒充用 fixture：固定回某內容。 */
async function fakeServer({ host, port, body = 'fake', ipv6Only = false }) {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(body)
  })
  await new Promise((resolve, reject) => {
    srv.once('error', reject)
    srv.listen({ host, port, ipv6Only }, resolve)
  })
  cleanups.push(
    () =>
      new Promise((resolve) => {
        srv.closeAllConnections()
        srv.close(resolve)
      })
  )
  return srv
}

describe('resolveServeConfig：拒啟條件與預設 socket 契約', () => {
  it('預設是 3002＋雙棧 wildcard `::`，不 listen 也能讀出', () => {
    const root = makeDist()
    const config = resolveServeConfig({ root })
    expect(config).toMatchObject({ root, port: 3002, host: WILDCARD_HOST })
    expect(config.indexSha256).toBe(sha256(fs.readFileSync(path.join(root, 'index.html'))))
  })

  it.each([
    [{}, /--root/],
    [{ root: '/nonexistent/pd20' }, /dist 不存在/],
    [{ root: 'MISSING_INDEX' }, /缺可供應的 index\.html/],
    [{ root: 'DIST', host: '0.0.0.0' }, /host/],
    [{ root: 'DIST', host: '192.168.1.10' }, /host/],
    [{ root: 'DIST', host: 'localhost' }, /host/],
    [{ root: 'DIST', port: '0' }, /port/],
    [{ root: 'DIST', port: '3002x' }, /port/],
    [{ root: 'DIST', port: '70000' }, /port/],
  ])('%j → ConfigError', (opts, pattern) => {
    const dist = makeDist()
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-empty-'))
    cleanups.push(() => fs.rmSync(empty, { recursive: true, force: true }))
    const resolved = { ...opts }
    if (resolved.root === 'DIST') resolved.root = dist
    if (resolved.root === 'MISSING_INDEX') resolved.root = empty
    expect(() => resolveServeConfig(resolved)).toThrow(ConfigError)
    expect(() => resolveServeConfig(resolved)).toThrow(pattern)
  })
})

describe('index.html：啟動、HTTP `/`、verify 共用同一條規則', () => {
  function distWithIndexLink(target) {
    const root = makeDist()
    fs.rmSync(path.join(root, 'index.html'))
    fs.symlinkSync(target(root), path.join(root, 'index.html'))
    return root
  }

  it('index.html 指向根內點檔 → 啟動拒絕、verify 拒絕', async () => {
    const root = distWithIndexLink((r) => {
      fs.writeFileSync(path.join(r, '.hidden.html'), '<!doctype html>hidden')
      return path.join(r, '.hidden.html')
    })
    expect(() => resolveServeConfig({ root })).toThrow(/index\.html/)
    await expect(verifyUrls({ root, urls: ['http://127.0.0.1:1'], assets: [] })).rejects.toThrow(
      ConfigError
    )
  })

  it('index.html 指向根外 → 啟動拒絕、verify 拒絕（不把根外內容當期望值）', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-out-index-'))
    cleanups.push(() => fs.rmSync(outside, { recursive: true, force: true }))
    fs.writeFileSync(path.join(outside, 'index.html'), '<!doctype html>outside')
    const root = distWithIndexLink(() => path.join(outside, 'index.html'))
    expect(() => resolveServeConfig({ root })).toThrow(ConfigError)
    await expect(verifyUrls({ root, urls: ['http://127.0.0.1:1'], assets: [] })).rejects.toThrow(
      ConfigError
    )
  })

  it('readServedFile 讀到的位元組＝啟動記錄的 indexSha256', () => {
    const root = makeDist()
    const served = readServedFile(root, '/')
    expect(served.file).toBe(path.join(root, 'index.html'))
    expect(sha256(served.body)).toBe(resolveServeConfig({ root }).indexSha256)
  })
})

describe('readServedFile：檢查後才被換成 FIFO 的路徑不會卡住 open', () => {
  // resolveRequestFile 會先擋掉 FIFO，所以這裡用 resolve 參數模擬「檢查通過後路徑被換成 FIFO」，
  // 直接走到 open。少了 O_NONBLOCK，open 會同步卡死，所以放在子程序裡跑並設時限：卡住＝測試失敗。
  it.runIf(process.platform !== 'win32')('回 null，且在時限內結束', async () => {
    const root = makeDist()
    const fifo = path.join(root, 'assets', 'swapped.js')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    const code = `
      const m = await import(${JSON.stringify(pathToFileURL(SERVER).href)});
      const r = m.readServedFile(${JSON.stringify(root)}, '/assets/swapped.js', () => ${JSON.stringify(fifo)});
      process.stdout.write(String(r));`
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve('timeout')
      }, 5000)
      child.once('exit', (status) => {
        clearTimeout(timer)
        resolve(status)
      })
    })
    expect(result).toBe(0)
    expect(out).toBe('null')
  })
})

describe('resolveRequestFile：只供 dist 內一般檔', () => {
  it.each([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/index', 'index.html'],
    [`/${ASSET}`, ASSET],
    ['/assets/inside-alias.js', ASSET],
  ])('%s → %s', (url, rel) => {
    const root = makeDist()
    expect(resolveRequestFile(root, url)).toBe(path.join(root, rel))
  })

  it.each([
    '/.hidden-config',
    '/.git/config',
    '/%2ehidden-config',
    '/../etc/passwd',
    '/%2e%2e/etc/passwd',
    '/assets/..%2f..%2fetc%2fpasswd',
    '/assets\\..\\index.html',
    '/assets/escape.txt',
    '/escape-dir/secret.txt',
    '/assets/dot-alias.txt',
    '/assets/',
    '/empty-dir/',
    '/empty-dir',
    '/no-such-file.js',
    '/%E0%A4%A',
    '/a%00b',
  ])('%s → null（404）', (url) => {
    expect(resolveRequestFile(makeDist(), url)).toBeNull()
  })
})

describe('前景 server（共享宿主只開 loopback、非 3002）', () => {
  it('回固定 HTML 與具名 asset；非 GET/HEAD 405；HEAD 無 body', async () => {
    const root = makeDist()
    const port = await freePort()
    const srv = startServer([
      'serve',
      '--root',
      root,
      '--port',
      String(port),
      '--host',
      '127.0.0.1',
    ])
    const { listening } = await srv.ready
    expect(listening).toMatchObject({ port, host: '127.0.0.1', root, selfProbe: ['127.0.0.1'] })
    expect(listening.pid).toBe(srv.child.pid)

    const report = await verifyUrls({ root, urls: [`http://127.0.0.1:${port}`], assets: [ASSET] })
    expect(report.ok).toBe(true)
    expect(report.results).toHaveLength(2)

    const post = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })
    expect(post.status).toBe(405)
    const head = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect((await head.arrayBuffer()).byteLength).toBe(0)
    for (const bad of ['/.hidden-config', '/assets/escape.txt', '/assets/', '/%2e%2e/etc/passwd']) {
      expect((await fetch(`http://127.0.0.1:${port}${bad}`)).status).toBe(404)
    }

    srv.child.kill('SIGTERM')
    expect(await srv.exited).toBe(0)
    expect(srv.stderr()).toContain('"event":"stopping"')
  })

  it('原始 request target 的父路徑／編碼父路徑都 404，即使穿越後的合成檔存在', async () => {
    const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-parent-')))
    cleanups.push(() => fs.rmSync(parent, { recursive: true, force: true }))
    fs.mkdirSync(path.join(parent, 'dist', 'assets'), { recursive: true })
    fs.writeFileSync(path.join(parent, 'dist', 'index.html'), '<!doctype html>ok')
    fs.writeFileSync(path.join(parent, 'secret.txt'), 'SHOULD-NOT-LEAK')
    const port = await freePort()
    const srv = startServer([
      'serve',
      '--root',
      path.join(parent, 'dist'),
      '--port',
      String(port),
      '--host',
      '127.0.0.1',
    ])
    expect((await srv.ready).listening).toBeTruthy()
    const raw = (target) =>
      new Promise((resolve, reject) => {
        const sock = net.connect({ host: '127.0.0.1', port }, () =>
          sock.write(
            `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
          )
        )
        let data = ''
        sock.on('data', (d) => (data += d))
        sock.on('end', () => resolve(data))
        sock.on('error', reject)
      })
    for (const target of [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/%2E%2E/secret.txt',
      '/assets/../../secret.txt',
      '/assets/%2e%2e/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
      // 正規化後會命中根內既有檔：若 HTTP 層先吃掉 `..`，這些會變成 200，所以能抓到假綠
      '/assets/../index.html',
      '/assets/%2e%2e/index.html',
      '/../dist/index.html',
      '/%2e%2e/dist/index.html',
    ]) {
      const res = await raw(target)
      expect(res, target).toMatch(/^HTTP\/1\.1 404 /)
      expect(res, target).not.toContain('SHOULD-NOT-LEAK')
    }
    expect(await raw('/')).toMatch(/^HTTP\/1\.1 200 /)
    expect(await raw('/index.html')).toMatch(/^HTTP\/1\.1 200 /)
  })

  it.runIf(process.platform !== 'win32')(
    'dist 內的 FIFO → 404，server 不卡住、之後照常回應',
    async () => {
      const root = makeDist()
      expect(spawnSync('mkfifo', [path.join(root, 'assets', 'pipe.js')]).status).toBe(0)
      const port = await freePort()
      const srv = startServer([
        'serve',
        '--root',
        root,
        '--port',
        String(port),
        '--host',
        '127.0.0.1',
      ])
      expect((await srv.ready).listening).toBeTruthy()
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 3000)
      const res = await fetch(`http://127.0.0.1:${port}/assets/pipe.js`, { signal: ctl.signal })
      clearTimeout(timer)
      expect(res.status).toBe(404)
      expect((await fetch(`http://127.0.0.1:${port}/${ASSET}`)).status).toBe(200)
    }
  )

  it('埠已被第三方占用 → exit 78、不換埠、占用者原樣存活', async () => {
    const root = makeDist()
    const port = await freePort()
    await fakeServer({ host: '127.0.0.1', port, body: 'bystander' })
    const srv = startServer([
      'serve',
      '--root',
      root,
      '--port',
      String(port),
      '--host',
      '127.0.0.1',
    ])
    const result = await srv.ready
    expect(result.listening).toBeUndefined()
    expect(result.code).toBe(EXIT_CONFIG)
    expect(result.stderr).toMatch(/不換埠、不終止占用者/)
    expect(result.stderr).not.toContain('"event":"listening"')
    const still = await fetch(`http://127.0.0.1:${port}/`)
    expect(await still.text()).toBe('bystander')
  })

  it.each([
    [['serve', '--root', '/nonexistent/pd20', '--port', '1']],
    [['serve', '--port', '1']],
    [['serve', '--root', '.', '--host', '0.0.0.0']],
    [['start']],
  ])('%j → exit 78、不 listen', async (args) => {
    const srv = startServer(args)
    const result = await srv.ready
    expect(result.listening).toBeUndefined()
    expect(result.code).toBe(EXIT_CONFIG)
  })
})

describe('localAddresses／probeHostsFor：wildcard 探測全部本機位址', () => {
  it('含 loopback、各介面 IPv4／IPv6，去重；略過 link-local', () => {
    const ifaces = {
      lo0: [
        { address: '127.0.0.1', family: 'IPv4', scopeid: 0 },
        { address: '::1', family: 'IPv6', scopeid: 0 },
        { address: 'fe80::1', family: 'IPv6', scopeid: 1 },
      ],
      en0: [
        { address: '192.168.1.20', family: 'IPv4' },
        { address: 'fe80::abcd', family: 'IPv6', scopeid: 4 },
        { address: '169.254.10.2', family: 'IPv4' },
      ],
      utun4: [
        { address: '100.80.250.41', family: 'IPv4' },
        { address: 'fd7a:115c:a1e0::1', family: 'IPv6', scopeid: 0 },
      ],
    }
    expect(probeHostsFor('::', ifaces)).toEqual([
      '127.0.0.1',
      '::1',
      '192.168.1.20',
      '100.80.250.41',
      'fd7a:115c:a1e0::1',
    ])
    expect(probeHostsFor('127.0.0.1', ifaces)).toEqual(['127.0.0.1'])
  })
})

describe('findExistingListener：只有 ECONNREFUSED 算空閒', () => {
  it('有人聽 → occupied；沒人聽 → 都不列', async () => {
    const port = await freePort()
    expect(await findExistingListener(port, ['127.0.0.1'])).toEqual({ occupied: [], unknown: [] })
    await fakeServer({ host: '127.0.0.1', port, body: 'x' })
    expect(await findExistingListener(port, ['127.0.0.1'])).toEqual({
      occupied: ['127.0.0.1'],
      unknown: [],
    })
  })
})

describe('selfProbe：別人的 listener 不能冒充這個實例', () => {
  it.runIf(hasIPv6Loopback())('127.0.0.1 由第三方接走時，即使 ::1 是我們的也判失敗', async () => {
    const port = await freePort('::1')
    await fakeServer({ host: '127.0.0.1', port, body: 'imposter' })
    const ours = http.createServer()
    await new Promise((resolve) => ours.listen({ host: '::1', port }, resolve))
    cleanups.push(() => new Promise((resolve) => ours.close(resolve)))
    await expect(selfProbe(ours, port, ['::1'])).resolves.toBeUndefined()
    await expect(selfProbe(ours, port, ['127.0.0.1', '::1'], 500)).rejects.toThrow(
      /不是這個 server 實例/
    )
  })
})

describe('verifyUrls：假 200／錯檔／缺 asset／沒人聽都不能過', () => {
  it('第三方回 200 但內容不同 → ok=false', async () => {
    const root = makeDist()
    const port = await freePort()
    await fakeServer({ host: '127.0.0.1', port, body: '<!doctype html>other' })
    const report = await verifyUrls({ root, urls: [`http://127.0.0.1:${port}`], assets: [] })
    expect(report.ok).toBe(false)
    expect(report.results[0]).toMatchObject({ status: 200, ok: false })
  })

  it('index 對但 asset 錯（回同一份 HTML）→ ok=false', async () => {
    const root = makeDist()
    const port = await freePort()
    await fakeServer({
      host: '127.0.0.1',
      port,
      body: fs.readFileSync(path.join(root, 'index.html')),
    })
    const report = await verifyUrls({ root, urls: [`http://127.0.0.1:${port}`], assets: [ASSET] })
    expect(report.results[0].ok).toBe(true)
    expect(report.results[1].ok).toBe(false)
    expect(report.ok).toBe(false)
  })

  it('沒人聽 → ok=false', async () => {
    const root = makeDist()
    const port = await freePort()
    const report = await verifyUrls({ root, urls: [`http://127.0.0.1:${port}`], assets: [] })
    expect(report.ok).toBe(false)
    expect(report.results[0].status).toBe(0)
  })

  it('asset 不在 dist 內 → ConfigError', async () => {
    const root = makeDist()
    await expect(
      verifyUrls({ root, urls: ['http://127.0.0.1:1'], assets: ['assets/escape.txt'] })
    ).rejects.toThrow(ConfigError)
  })
})

describe('ensure-server.sh：不讀 pidfile、不 kill、不背景啟動', () => {
  const src = () => fs.readFileSync(ENSURE, 'utf8')
  const code = () =>
    src()
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n')

  it('程式碼沒有 pidfile／kill／nohup／npx／背景 &／build', () => {
    expect(code()).not.toMatch(
      /\bkill\b|pkill|killall|nohup|\bnpx\b|PID_FILE|\.pid\b|local-server\.pid|\/tmp\/|npm run build/
    )
    expect(code()).not.toMatch(/(^|[^&>])&\s*($|\))/m)
    expect(code()).toMatch(
      /exec "\$node_bin" "\$server_js" serve --root "\$dist_dir" --port "\$port"/
    )
  })

  it('local-preview-server.mjs 也不送訊號給其他程序、不寫 pidfile', () => {
    const server = fs.readFileSync(SERVER, 'utf8')
    expect(server).not.toMatch(
      /process\.kill|child_process|\.pid['"`]|local-server\.pid|\/tmp\/|writeFileSync/
    )
  })

  /**
   * 旁觀程序＋指向它的舊式 pidfile，跑一支入口腳本的檢查與 --foreground 兩條路徑。
   * 共享宿主不碰真 /tmp：pidfile 放 fixture 目錄。新腳本本身不含任何 pidfile 路徑（上方靜態檢查），
   * 真 /tmp/local-server.pid 的對照在隔離 VM 收據；這裡另以「加回舊式讀檔＋kill」的突變腳本證明
   * 這支測試有牙齒。--foreground 用替身 node 只記 argv，共享宿主上不會真的 bind（更不會 wildcard）。
   */
  async function bystanderScenario(script) {
    const root = makeDist()
    const port = await freePort()
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    })
    cleanups.push(() => bystander.kill('SIGKILL'))
    const fixtureTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-legacy-'))
    cleanups.push(() => fs.rmSync(fixtureTmp, { recursive: true, force: true }))
    const pidfile = path.join(fixtureTmp, 'local-server.pid')
    fs.writeFileSync(pidfile, `${bystander.pid}\n`)
    const argvLog = path.join(fixtureTmp, 'stub-argv.json')
    const stubNode = path.join(fixtureTmp, 'node-stub')
    fs.writeFileSync(
      stubNode,
      `#!/bin/sh\nif [ "$2" = serve ]; then printf '%s\\n' "$@" > '${argvLog}'; exit 0; fi\nexec '${process.execPath}' "$@"\n`
    )
    fs.chmodSync(stubNode, 0o755)
    const env = {
      ...process.env,
      PD20_FIXTURE_PIDFILE: pidfile,
      PD_PREVIEW_PORT: String(port),
      PD_PREVIEW_DIST: root,
      PD_PREVIEW_NODE: stubNode,
    }
    const check = await run('bash', [script], { env })
    const fg = await run('bash', [script, '--foreground'], { env })
    await new Promise((resolve) => setTimeout(resolve, 200))
    let alive = bystander.exitCode === null && bystander.signalCode === null
    try {
      process.kill(bystander.pid, 0)
    } catch {
      alive = false
    }
    const argv = fs.existsSync(argvLog) ? fs.readFileSync(argvLog, 'utf8').trim().split('\n') : null
    return {
      check,
      fg,
      alive,
      argv,
      root,
      port,
      pidfileBefore: `${bystander.pid}\n`,
      pidfileAfter: fs.readFileSync(pidfile, 'utf8'),
    }
  }

  it('舊式 pidfile 指向旁觀程序：檢查與 --foreground 後旁觀者仍在、pidfile 原樣', async () => {
    const r = await bystanderScenario(ENSURE)
    expect(r.check.status).toBe(1)
    expect(r.check.stderr).toMatch(/不會自動拉起或終止任何程序/)
    expect(r.fg.status).toBe(0)
    expect(r.argv).toEqual([SERVER, 'serve', '--root', r.root, '--port', String(r.port)])
    expect(r.alive).toBe(true)
    expect(r.pidfileAfter).toBe(r.pidfileBefore)
  })

  it('牙齒：加回舊式「讀 pidfile → kill」的突變腳本會被這支測試抓到', async () => {
    const mutant = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pd20-mutant-')), 'ensure.sh')
    cleanups.push(() => fs.rmSync(path.dirname(mutant), { recursive: true, force: true }))
    const legacy =
      'if [[ -f "$PD20_FIXTURE_PIDFILE" ]]; then old_pid=$(cat "$PD20_FIXTURE_PIDFILE"); kill -0 "$old_pid" 2>/dev/null && kill "$old_pid"; fi\n'
    const original = fs.readFileSync(ENSURE, 'utf8')
    const anchor = 'root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"'
    expect(original).toContain(anchor) // 錨點失效時明確失敗，而不是突變沒注入卻假綠
    fs.writeFileSync(mutant, original.replace(anchor, `root_dir='${REPO}'\n${legacy}`))
    const r = await bystanderScenario(mutant)
    expect(r.alive).toBe(false)
  })

  it('檢查模式：內容不符 → 1；等於 dist → 0', async () => {
    const root = makeDist()
    const port = await freePort()
    const env = {
      ...process.env,
      PD_PREVIEW_PORT: String(port),
      PD_PREVIEW_DIST: root,
      PD_PREVIEW_NODE: process.execPath,
    }
    const srv = await fakeServer({ host: '127.0.0.1', port, body: 'wrong' })
    expect((await run('bash', [ENSURE], { env })).status).toBe(1)
    await new Promise((resolve) => {
      srv.closeAllConnections()
      srv.close(resolve)
    })
    await fakeServer({
      host: '127.0.0.1',
      port,
      body: fs.readFileSync(path.join(root, 'index.html')),
    })
    const ok = await run('bash', [ENSURE], { env })
    expect(ok.stdout).toMatch(/預覽正常/)
    expect(ok.status).toBe(0)
  })

  it('source 時以 return 交回狀態，呼叫端繼續執行；source --foreground 被拒（不 exec 取代呼叫端）', async () => {
    const root = makeDist()
    const port = await freePort()
    const env = {
      ...process.env,
      PD_PREVIEW_PORT: String(port),
      PD_PREVIEW_DIST: root,
      PD_PREVIEW_NODE: process.execPath,
    }
    const script = (args) =>
      `source ${JSON.stringify(ENSURE)} ${args}; rc=$?; echo "CALLER_CONTINUED rc=$rc"; case $- in *e*) echo ERREXIT_SET;; esac`
    const down = await run('bash', ['-c', script('')], { env })
    expect(down.stdout).toContain('CALLER_CONTINUED rc=1')
    expect(down.stdout).not.toContain('ERREXIT_SET')
    await fakeServer({
      host: '127.0.0.1',
      port,
      body: fs.readFileSync(path.join(root, 'index.html')),
    })
    const up = await run('bash', ['-c', script('')], { env })
    expect(up.stdout).toMatch(/預覽正常[\s\S]*CALLER_CONTINUED rc=0/)
    const fg = await run('bash', ['-c', script('--foreground')], { env })
    expect(fg.stdout).toContain('CALLER_CONTINUED rc=64')
  })

  it('未知參數 → 64；--foreground 缺 dist → 78（不呼叫 node）', () => {
    expect(spawnSync('bash', [ENSURE, '--start'], { encoding: 'utf8' }).status).toBe(64)
    const env = { ...process.env, PD_PREVIEW_DIST: '/nonexistent/pd20', PD_PREVIEW_PORT: '1' }
    expect(spawnSync('bash', [ENSURE, '--foreground'], { env, encoding: 'utf8' }).status).toBe(78)
  })
})

describe('launchd 範本：唯一前景主管', () => {
  const plist = () => fs.readFileSync(PLIST, 'utf8')
  const body = () => plist().replace(/<!--[\s\S]*?-->/g, '')

  it('同 label、直接 exec 固定 node＋server、3002、只聽本機 127.0.0.1（PD-31 第 5 輪：維持 HA 止血、CD 回退也安全）', () => {
    const b = body()
    expect(b).toMatch(/<key>Label<\/key>\s*<string>com\.portfolio\.local-server<\/string>/)
    expect(b).toMatch(
      /<string>__NODE_BIN__<\/string>\s*<string>__RUNTIME_ROOT__\/scripts\/local-preview-server\.mjs<\/string>\s*<string>serve<\/string>\s*<string>--root<\/string>\s*<string>__DIST_ROOT__<\/string>\s*<string>--port<\/string>\s*<string>3002<\/string>\s*<string>--host<\/string>\s*<string>127\.0\.0\.1<\/string>\s*<\/array>/
    )
    // 除了 --host 127.0.0.1 與上游網址，不得出現其他 bind 位址（wildcard、IPv4-any、其他網卡）
    const rest = b
      .replace('http://127.0.0.1:__API_PORT__', '')
      .replace(/<string>--host<\/string>\s*<string>127\.0\.0\.1<\/string>/, '')
    expect(rest).not.toMatch(/--host|0\.0\.0\.0|127\.0\.0\.1|::1|<string>::<\/string>/)
  })

  it('PD-31 轉接設定走環境變數（回退到舊 release 時不會因未知參數拒啟）', () => {
    const b = body()
    expect(b).not.toMatch(/--htpasswd|--proxy-secret-file|--api-upstream/)
    expect(b).toMatch(/<key>PD_PREVIEW_HTPASSWD_FILE<\/key>\s*<string>__HTPASSWD_FILE__<\/string>/)
    expect(b).toMatch(
      /<key>PD_PREVIEW_PROXY_SECRET_FILE<\/key>\s*<string>__PROXY_SECRET_FILE__<\/string>/
    )
    expect(b).toMatch(
      /<key>PD_PREVIEW_API_UPSTREAM<\/key>\s*<string>http:\/\/127\.0\.0\.1:__API_PORT__<\/string>/
    )
  })

  it('KeepAlive＋明確節流；沒有 StartInterval／AbandonProcessGroup／shell／npx', () => {
    const b = body()
    expect(b).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/)
    expect(b).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/)
    expect(b).toMatch(/<key>ThrottleInterval<\/key>\s*<integer>30<\/integer>/)
    expect(b).not.toMatch(
      /StartInterval|AbandonProcessGroup|ensure-server|\/bin\/(ba)?sh|npx|nohup|\.pid/
    )
    expect(b).not.toMatch(/\/tmp\//)
  })

  it('XML 註解內沒有 `--`（嚴格 XML 解析器會拒絕）', () => {
    for (const m of plist().matchAll(/<!--([\s\S]*?)-->/g)) expect(m[1]).not.toContain('--')
  })

  it.runIf(process.platform === 'darwin' && fs.existsSync('/usr/bin/plutil'))(
    'plutil -lint 通過',
    () => {
      const r = spawnSync('/usr/bin/plutil', ['-lint', PLIST], { encoding: 'utf8' })
      expect(r.status, r.stdout + r.stderr).toBe(0)
    }
  )
})

// ── 隔離網路專用：雙棧 wildcard、非 loopback 介面 ─────────────────────────────────────
// 只由建立隔離拓撲的 harness 啟用：它建立兩個本次專用的 netns（名稱 pd20-…），以一條 veth 相連，
// 在 server 端 netns 內帶入
//   PD20_ISOLATED_NET=1 PD20_ISO_NETNS=<本端 netns> PD20_ISO_PEER_NETNS=<對端 netns>
//   PD20_ISO_V4=10.x.x.x PD20_ISO_V6=fd..::x
// 這裡在任何 wildcard bind 之前同步核對：目前 netns 就是 /run/netns/<本端>、唯一非 lo 介面是 veth
// 且對端在 <對端> netns、無預設路由、位址在該介面上。共享宿主絕不設這些變數。
const ISOLATED = process.env.PD20_ISOLATED_NET === '1'
const ISO_V4 = process.env.PD20_ISO_V4
const ISO_V6 = process.env.PD20_ISO_V6

function nsId(file) {
  try {
    const st = fs.statSync(file)
    return `${st.dev}:${st.ino}`
  } catch {
    return null
  }
}

/** 收集隔離判斷所需的事實；判斷本身在純函式 isolationProblems，負件可直接餵合成快照。 */
function readIsolationSnapshot(env = process.env) {
  const netns = env.PD20_ISO_NETNS || ''
  const peer = env.PD20_ISO_PEER_NETNS || ''
  const read = (f) => {
    try {
      return fs.readFileSync(f, 'utf8')
    } catch {
      return null
    }
  }
  const ip = spawnSync('ip', ['-o', '-d', 'link', 'show'], { encoding: 'utf8' })
  return {
    v4: env.PD20_ISO_V4 || '',
    v6: env.PD20_ISO_V6 || '',
    netns,
    peer,
    selfNs: nsId('/proc/self/ns/net'),
    namedNs: netns ? nsId(`/run/netns/${netns}`) : null,
    peerNs: peer ? nsId(`/run/netns/${peer}`) : null,
    routeV4: read('/proc/net/route'),
    routeV6: read('/proc/net/ipv6_route'),
    links: ip.status === 0 ? ip.stdout : null,
    ifaces: os.networkInterfaces(),
  }
}

function isolationProblems(snap) {
  const problems = []
  if (!/^10\./.test(snap.v4)) problems.push('PD20_ISO_V4 須為 10.x 私有位址')
  if (!/^fd/i.test(snap.v6)) problems.push('PD20_ISO_V6 須為 fd00::/8 位址')
  if (!/^pd20-[0-9a-z-]+$/.test(snap.netns) || !/^pd20-[0-9a-z-]+$/.test(snap.peer))
    problems.push('PD20_ISO_NETNS／PD20_ISO_PEER_NETNS 須為 harness 建立的 pd20-… netns')
  if (snap.netns === snap.peer) problems.push('本端與對端 netns 不得相同')
  if (!snap.selfNs || snap.selfNs !== snap.namedNs)
    problems.push('目前程序不在 PD20_ISO_NETNS 指名的 netns 內')
  if (!snap.peerNs || snap.peerNs === snap.selfNs) problems.push('對端 netns 不存在或與本端相同')
  if (snap.routeV4 === null || snap.routeV6 === null) problems.push('讀不到 /proc 路由表')
  if (
    (snap.routeV4 || '')
      .split('\n')
      .slice(1)
      .some((l) => l.split(/\s+/)[1] === '00000000')
  )
    problems.push('有 IPv4 預設路由')
  if (
    (snap.routeV6 || '')
      .split('\n')
      .some((l) => l.startsWith('00000000000000000000000000000000 00 ') && !/ lo$/.test(l))
  )
    problems.push('有 IPv6 預設路由')
  const names = Object.keys(snap.ifaces).filter((n) => n !== 'lo')
  if (names.length !== 1) problems.push(`非 lo 介面應只有一張，實有 ${names.join(',') || '0'}`)
  else {
    const line = (snap.links || '')
      .split('\n')
      .find((l) => new RegExp(`^\\d+: ${names[0]}(@\\S+)?:`).test(l))
    if (!line || !/\sveth\s/.test(line)) problems.push(`${names[0]} 不是 veth`)
    else if (!line.includes(` link-netns ${snap.peer} `))
      problems.push(`${names[0]} 的對端不在 ${snap.peer}`)
    const addrs = (snap.ifaces[names[0]] || []).map((i) => i.address)
    if (!addrs.includes(snap.v4) || !addrs.includes(snap.v6))
      problems.push('隔離位址不在該 veth 上')
  }
  return problems
}

describe('isolationProblems：合成快照負件（共享宿主也跑，不 bind）', () => {
  const good = () => ({
    v4: '10.220.0.1',
    v6: 'fd20:3002::1',
    netns: 'pd20-run1-s',
    peer: 'pd20-run1-c',
    selfNs: '5:100',
    namedNs: '5:100',
    peerNs: '5:200',
    routeV4: 'Iface\tDestination\tGateway\npd20s\t0000DC0A\t00000000\n',
    routeV6: 'fd200302000000000000000000000000 40 00000000000000000000000000000000 00 0 pd20s\n',
    links:
      '1: lo: <LOOPBACK> mtu 65536\n4: pd20s@if3: <BROADCAST> mtu 1500 link-netns pd20-run1-c promiscuity 0 \\    veth addrgenmode eui64\n',
    ifaces: {
      lo: [{ address: '127.0.0.1' }],
      pd20s: [{ address: '10.220.0.1' }, { address: 'fd20:3002::1' }],
    },
  })

  it('完整隔離快照 → 沒有問題', () => {
    expect(isolationProblems(good())).toEqual([])
  })

  it.each([
    [
      '單張 LAN eth0、無預設路由、位址也對（R2 的反例）',
      (s) => {
        s.links = '1: lo: <LOOPBACK>\n2: eth0: <BROADCAST> mtu 1500 link/ether aa \n'
        s.ifaces = { lo: s.ifaces.lo, eth0: s.ifaces.pd20s }
        s.selfNs = '5:1'
        s.namedNs = null
      },
    ],
    [
      '同樣的 LAN 介面但宣稱在指定 netns',
      (s) => {
        s.links = '1: lo: <LOOPBACK>\n2: eth0: <BROADCAST> mtu 1500 link/ether aa \n'
        s.ifaces = { lo: s.ifaces.lo, eth0: s.ifaces.pd20s }
      },
    ],
    ['不在指名 netns', (s) => (s.namedNs = '5:999')],
    ['對端 netns 不存在', (s) => (s.peerNs = null)],
    [
      'veth 對端在別的 netns',
      (s) => (s.links = s.links.replace('link-netns pd20-run1-c', 'link-netns other')),
    ],
    ['有 IPv4 預設路由', (s) => (s.routeV4 += 'pd20s\t00000000\t0100DC0A\n')],
    [
      '有 IPv6 預設路由',
      (s) =>
        (s.routeV6 +=
          '00000000000000000000000000000000 00 00000000000000000000000000000000 00 0 pd20s\n'),
    ],
    ['netns 名稱不是 harness 建的', (s) => (s.netns = 'default')],
  ])('%s → 拒絕', (_name, mutate) => {
    const snap = good()
    mutate(snap)
    expect(isolationProblems(snap)).not.toEqual([])
  })
})

const ISOLATION_PROBLEMS = ISOLATED ? isolationProblems(readIsolationSnapshot()) : []

describe.runIf(ISOLATED && ISOLATION_PROBLEMS.length > 0)('隔離網路前置失敗', () => {
  it('隔離未證明 → 不跑任何 wildcard 測試', () => {
    expect(ISOLATION_PROBLEMS).toEqual([])
  })
})

describe.runIf(ISOLATED && ISOLATION_PROBLEMS.length === 0)(
  '隔離網路：雙棧 wildcard 正件與負件',
  () => {
    const urls = (port) => [
      `http://127.0.0.1:${port}`,
      `http://[::1]:${port}`,
      `http://${ISO_V4}:${port}`,
      `http://[${ISO_V6}]:${port}`,
    ]
    // PD-31 起 socket 歸屬與 HTTP 來源限制分開驗：隔離介面由本實例接到（selfProbe 以來源埠比對證明），
    // 但從隔離介面位址（10.x／fd20:，非 loopback、非 tailnet）發出的 HTTP 請求會被本實例回 403。
    async function expectLoopbackServedIfaceForbidden(root, port) {
      const report = await verifyUrls({ root, urls: urls(port).slice(0, 2), assets: [ASSET] })
      expect(report.results.filter((r) => !r.ok)).toEqual([])
      expect(report.results).toHaveLength(4)
      for (const base of urls(port).slice(2)) {
        const res = await fetch(`${base}/`)
        expect(res.status).toBe(403)
        expect(await res.text()).toBe('Forbidden\n')
      }
    }

    it('預設 `::`：kernel 單一 wildcard socket；IPv4／IPv6 × loopback／隔離介面都由同一實例接（loopback 回固定內容、隔離介面來源 403）', async () => {
      const root = makeDist()
      const port = await freePort()
      const srv = startServer(['serve', '--root', root, '--port', String(port)])
      const { listening } = await srv.ready
      expect(listening).toMatchObject({
        host: '::',
        family: 'IPv6',
        ipv6Only: false,
      })
      // wildcard 時自我探測涵蓋全部本機位址，含隔離介面的 IPv4／IPv6
      expect(listening.selfProbe).toEqual(
        expect.arrayContaining(['127.0.0.1', '::1', ISO_V4, ISO_V6])
      )
      const ss = spawnSync('ss', ['-Hltnp', `sport = :${port}`], { encoding: 'utf8' })
      const lines = ss.stdout.trim().split('\n').filter(Boolean)
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(new RegExp(`\\[::\\]:${port}\\b|\\*:${port}\\b`))
      expect(lines[0]).toContain(`pid=${srv.child.pid},`)
      expect(fs.readFileSync('/proc/sys/net/ipv6/bindv6only', 'utf8').trim()).toBe('0')
      await expectLoopbackServedIfaceForbidden(root, port)
    })

    // 每路預期（127.0.0.1, ::1, 隔離 v4, 隔離 v6）：fixture 回正確 HTML，所以該通的路要通、其他路要擋。
    it.each([
      ['loopback-only 127.0.0.1', { host: '127.0.0.1' }, [true, false, false, false]],
      ['loopback-only ::1', { host: '::1' }, [false, true, false, false]],
      ['IPv4-only 0.0.0.0', { host: '0.0.0.0' }, [true, false, true, false]],
      ['IPv6-only :: ipv6Only', { host: '::', ipv6Only: true }, [false, true, false, true]],
    ])('負件 %s：逐路結果符合預期、整體不過', async (_name, opts, expected) => {
      const root = makeDist()
      const port = await freePort()
      await fakeServer({ ...opts, port, body: fs.readFileSync(path.join(root, 'index.html')) })
      const report = await verifyUrls({ root, urls: urls(port), assets: [] })
      expect(report.results.map((r) => r.ok)).toEqual(expected)
      expect(report.ok).toBe(false)
    })

    it('負件：既有 0.0.0.0 listener → 正式 `::` 拒啟 78，不換埠', async () => {
      const root = makeDist()
      const port = await freePort()
      await fakeServer({ host: '0.0.0.0', port, body: 'occupier' })
      const result = await startServer(['serve', '--root', root, '--port', String(port)]).ready
      expect(result.code).toBe(EXIT_CONFIG)
    })

    it('負件：只綁隔離介面 IPv4 的既有 listener → bind 前探測就抓到（非 loopback 位址），78 且占用者原樣', async () => {
      const root = makeDist()
      const port = await freePort()
      await fakeServer({ host: ISO_V4, port, body: 'iface-occupier' })
      const result = await startServer(['serve', '--root', root, '--port', String(port)]).ready
      expect(result.code).toBe(EXIT_CONFIG)
      expect(result.stderr).toContain(`${ISO_V4} 可連`)
      expect(await (await fetch(`http://${ISO_V4}:${port}/`)).text()).toBe('iface-occupier')
    })

    it('selfProbe：隔離介面 IPv4 由第三方接走時判失敗（macOS 並存情境的同一機制）', async () => {
      const port = await freePort()
      await fakeServer({ host: ISO_V4, port, body: 'imposter' })
      const ours = http.createServer()
      await new Promise((resolve) => ours.listen({ host: ISO_V6, port }, resolve))
      cleanups.push(() => new Promise((resolve) => ours.close(resolve)))
      await expect(selfProbe(ours, port, [ISO_V6])).resolves.toBeUndefined()
      await expect(selfProbe(ours, port, [ISO_V6, ISO_V4], 500)).rejects.toThrow(
        /不是這個 server 實例/
      )
    })

    it('額外介面位址暫時連不上（模擬 DAD 中）→ 不擋啟動、記入 probeUnreachable；loopback 與隔離位址仍歸屬本實例', async () => {
      const root = makeDist()
      const port = await freePort()
      const ifaces = {
        ...os.networkInterfaces(),
        pd20ghost: [{ address: '10.220.0.9', family: 'IPv4', internal: false }],
      }
      const config = { ...resolveServeConfig({ root, port: String(port) }), ifaces }
      const server = await startServe(config)
      cleanups.push(
        () =>
          new Promise((resolve) => {
            server.closeAllConnections()
            server.close(resolve)
          })
      )
      expect(config.probedHosts).toEqual(
        expect.arrayContaining(['127.0.0.1', '::1', ISO_V4, ISO_V6])
      )
      expect(config.probeUnreachable.join(' ')).toContain('10.220.0.9')
      await expectLoopbackServedIfaceForbidden(root, port)
    })

    it('bind 前一度連不上、bind 後確認歸屬本實例的位址：不列入 probeUnreachable，只記 preBindUnknown', async () => {
      const root = makeDist()
      const port = await freePort()
      const config = {
        ...resolveServeConfig({ root, port: String(port) }),
        findListener: async () => ({ occupied: [], unknown: [`${ISO_V4}(EHOSTUNREACH)`] }),
      }
      const server = await startServe(config)
      cleanups.push(
        () =>
          new Promise((resolve) => {
            server.closeAllConnections()
            server.close(resolve)
          })
      )
      expect(config.probedHosts).toContain(ISO_V4)
      expect(config.probeUnreachable).toEqual([])
      expect(config.preBindUnknown).toEqual([`${ISO_V4}(EHOSTUNREACH)`])
    })

    it('findExistingListener：同網段但未配置的位址連不上（非 ECONNREFUSED）→ 列為無法確認', async () => {
      const port = await freePort()
      const r = await findExistingListener(port, ['10.220.0.9'], 1500)
      expect(r.occupied).toEqual([])
      expect(r.unknown).toHaveLength(1)
    })
  }
)

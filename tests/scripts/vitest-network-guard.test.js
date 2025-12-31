// @vitest-environment node
// Gate：測試連外網就要紅（#1420）。
//
// 防線（`tests/support/network-guard.cjs`，由 `tests/setup.js` 接上）要證的是動態行為：
// 一支把網路錯誤吞掉、自己照樣 pass 的測試，跑完要變紅；它 spawn 的 node child 連外網也一樣。
// 這只能從被測程序外面看，所以跟 `vitest-tempdir-isolation.test.js` 一樣 spawn 一個 child
// vitest，setupFiles 指向正式的 `tests/setup.js`，讀它的 JSON 報告。
//
// fixture 不碰真網路：外部主機名一律用 RFC 6761 保留的 `.invalid`，http 那幾支再用自帶
// `lookup` 把它導到本機 server。防線被拿掉時請求會落在本機 server（hits > 0）、fixture
// 變綠，這支 gate 就紅。

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const REPO = process.cwd()
// 期望值寫死，不從防線模組 import：expected 不能從被測物取。
const MARK = 'TEST-NETWORK-GUARD'
const EXTERNAL = 'network-guard-witness.invalid'

const TITLES = {
  fetch: 'fetch 外部網址、錯誤被吞掉',
  http: 'http 打外部主機名（lookup 導到本機）、錯誤被吞掉',
  dns: 'dns.lookup 外部主機名、錯誤被吞掉',
  child: 'spawn 的 node child 打外部主機名、錯誤被吞掉',
  loopback: 'loopback：127.0.0.1 與 localhost 照常連得到',
  clean: '本身沒連網',
}

let sandbox

/** fixture 共用：本機 server（記被打到幾次）＋ 把 `.invalid` 解析到本機的 lookup */
const HELPERS = `
import http from 'node:http'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
async function startServer() {
  const server = http.createServer((req, res) => { server.hits += 1; res.end('ok') })
  server.hits = 0
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}
const toLocal = (_host, options, callback) =>
  options?.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4)
function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, options, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
    req.on('error', reject)
  })
}
const CHILD = \`
const http = require('node:http')
const toLocal = (_h, o, cb) => (o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4))
http.get('http://${EXTERNAL}:' + process.env.WITNESS_PORT + '/', { lookup: toLocal }, (res) => res.resume()).on('error', () => {})
\`
async function runChildAgainstLocalServer() {
  const server = await startServer()
  const child = spawn(process.execPath, ['-e', CHILD], {
    env: { ...process.env, WITNESS_PORT: String(server.address().port) },
    stdio: 'ignore',
  })
  const code = await new Promise((resolve) => child.on('exit', resolve))
  server.close()
  return { code, hits: server.hits }
}
`

function writeFixtures() {
  const report = (name) => JSON.stringify(path.join(sandbox, `${name}.json`))
  const guarded = path.join(sandbox, 'guarded.fixture.test.mjs')
  writeFileSync(
    guarded,
    `import dns from 'node:dns'
import { expect, it } from 'vitest'
${HELPERS}
it(${JSON.stringify(TITLES.fetch)}, async () => {
  await fetch('https://${EXTERNAL}/tpex').catch(() => null)
  expect(true).toBe(true)
})
it(${JSON.stringify(TITLES.http)}, async () => {
  const server = await startServer()
  const status = await get(\`http://${EXTERNAL}:\${server.address().port}/\`, { lookup: toLocal }).catch(() => null)
  writeFileSync(${report('http')}, JSON.stringify({ status, hits: server.hits }))
  server.close()
  expect(true).toBe(true)
})
it(${JSON.stringify(TITLES.dns)}, async () => {
  await dns.promises.lookup('${EXTERNAL}').catch(() => null)
  expect(true).toBe(true)
})
it(${JSON.stringify(TITLES.child)}, async () => {
  writeFileSync(${report('child')}, JSON.stringify(await runChildAgainstLocalServer()))
  expect(true).toBe(true)
})
it(${JSON.stringify(TITLES.loopback)}, async () => {
  const server = await startServer()
  const port = server.address().port
  const viaFetch = (await fetch(\`http://127.0.0.1:\${port}/\`)).status
  const viaHttp = await get(\`http://localhost:\${port}/\`)
  writeFileSync(${report('loopback')}, JSON.stringify({ viaFetch, viaHttp, hits: server.hits }))
  server.close()
  expect([viaFetch, viaHttp]).toEqual([200, 200])
})
`
  )
  const afterAllFixture = path.join(sandbox, 'after-all.fixture.test.mjs')
  writeFileSync(
    afterAllFixture,
    // 測試全部跑完才連：afterEach 已經過了，只剩檔層級那一道。child 那次的違規只在 child
    // log 裡，setup 的 afterAll 要排在私有 tmp root 被刪之前才讀得到（hook 順序的 witness）。
    `import { afterAll, expect, it } from 'vitest'
${HELPERS}
it(${JSON.stringify(TITLES.clean)}, () => expect(true).toBe(true))
afterAll(async () => {
  await fetch('https://${EXTERNAL}/after-all').catch(() => null)
  writeFileSync(${report('after-all-child')}, JSON.stringify(await runChildAgainstLocalServer()))
})
`
  )
  return { guarded, afterAllFixture }
}

function runChild(
  label,
  files,
  { env: extraEnv = {}, testNamePattern, dir = sandbox, preSetup = [] } = {}
) {
  const configPath = path.join(dir, `vitest.${label}.config.mjs`)
  const outputFile = path.join(dir, `${label}.report.json`)
  // 純物件 config：sandbox 底下沒有 node_modules，解析不到 `vitest/config`。
  writeFileSync(
    configPath,
    `export default ${JSON.stringify({
      test: {
        root: dir,
        include: files,
        setupFiles: [...preSetup, path.join(REPO, 'tests/setup.js')],
        environment: 'node',
        globals: true,
        testNamePattern,
      },
    })}`
  )
  // 一次全新的 run：不繼承本檔 worker 的防線接線。繼承的話 child 的違規會寫進本檔的
  // log，被本檔自己的 afterEach 讀到而紅。
  const env = { ...process.env, ...extraEnv }
  delete env.NODE_OPTIONS
  delete env.VITEST_NETWORK_GUARD_LOG
  if (!('VITEST_ALLOW_NETWORK' in extraEnv)) delete env.VITEST_ALLOW_NETWORK
  let status = 0
  try {
    execFileSync(
      'npx',
      ['vitest', 'run', '--config', configPath, '--reporter=json', `--outputFile=${outputFile}`],
      { cwd: REPO, encoding: 'utf8', stdio: 'pipe', env }
    )
  } catch (error) {
    status = error.status ?? 1
  }
  const report = JSON.parse(readFileSync(outputFile, 'utf8'))
  const byFile = Object.fromEntries(
    report.testResults.map((file) => [path.basename(file.name), file])
  )
  const byTitle = Object.fromEntries(
    report.testResults.flatMap((file) =>
      file.assertionResults.map((test) => [
        test.title,
        { status: test.status, message: test.failureMessages.join('\n') },
      ])
    )
  )
  return { status, byFile, byTitle }
}

const readReport = (name) => JSON.parse(readFileSync(path.join(sandbox, `${name}.json`), 'utf8'))

describe('測試預設擋對外連線', () => {
  let guardedRun
  let optInRun
  let blocked

  beforeAll(() => {
    sandbox = mkdtempSync(path.join(os.tmpdir(), 'network-guard-gate-'))
    const { guarded, afterAllFixture } = writeFixtures()
    guardedRun = runChild('guarded', [guarded, afterAllFixture])
    blocked = {
      http: readReport('http'),
      child: readReport('child'),
      afterAllChild: readReport('after-all-child'),
    }
    // opt-in 只跑兩支被導到本機的：放行也不會出門。fetch／dns 兩支放行就會真的查 DNS。
    optInRun = runChild('opt-in', [guarded], {
      env: { VITEST_ALLOW_NETWORK: '1' },
      testNamePattern: '^(http|spawn) ',
    })
  }, 120_000)

  afterAll(() => {
    if (sandbox) rmSync(sandbox, { recursive: true, force: true })
  })

  it('吞掉錯誤的 fetch 測試整支變紅，訊息指名被擋的網址', () => {
    expect(guardedRun.status).not.toBe(0)
    const test = guardedRun.byTitle[TITLES.fetch]
    expect(test.status).toBe('failed')
    expect(test.message).toContain(MARK)
    expect(test.message).toContain(`https://${EXTERNAL}/tpex`)
  })

  it('http 走 socket 那一層也擋：請求沒送到本機 server，測試紅', () => {
    const test = guardedRun.byTitle[TITLES.http]
    expect(test.status).toBe('failed')
    expect(test.message).toContain(MARK)
    expect(test.message).toContain(EXTERNAL)
    expect(blocked.http).toEqual({ status: null, hits: 0 })
  })

  it('直接查 DNS 也擋', () => {
    const test = guardedRun.byTitle[TITLES.dns]
    expect(test.status).toBe('failed')
    expect(test.message).toContain(MARK)
    expect(test.message).toContain(EXTERNAL)
  })

  it('spawn 的 node child 連外網：child 被擋、違規回報給 spawn 它的那支測試', () => {
    const test = guardedRun.byTitle[TITLES.child]
    expect(test.status).toBe('failed')
    expect(test.message).toContain(MARK)
    expect(test.message).toContain(`${EXTERNAL}:`)
    expect(test.message).toContain('child pid')
    expect(blocked.child).toEqual({ code: 0, hits: 0 })
  })

  it('測試都跑完之後才連（afterAll）也算整支檔紅，含 child 在那時連的', () => {
    const file = guardedRun.byFile['after-all.fixture.test.mjs']
    expect(guardedRun.byTitle[TITLES.clean].status).toBe('passed')
    expect(file.status).toBe('failed')
    expect(file.message).toContain(MARK)
    expect(file.message).toContain(`https://${EXTERNAL}/after-all`)
    expect(file.message).toContain('child pid')
    expect(blocked.afterAllChild).toEqual({ code: 0, hits: 0 })
  })

  it('loopback 不受影響', () => {
    expect(guardedRun.byTitle[TITLES.loopback].status).toBe('passed')
    expect(readReport('loopback')).toEqual({ viaFetch: 200, viaHttp: 200, hits: 2 })
  })

  it('VITEST_ALLOW_NETWORK=1 明確 opt-in 才放行：同樣的請求真的送到', () => {
    expect(optInRun.status).toBe(0)
    expect(optInRun.byTitle[TITLES.http].status).toBe('passed')
    expect(optInRun.byTitle[TITLES.child].status).toBe('passed')
    expect(readReport('http')).toEqual({ status: 200, hits: 1 })
    expect(readReport('child')).toEqual({ code: 0, hits: 1 })
  })
})

// --- 判斷邊界：哪些目標算 loopback、哪些參數算 unix socket（#1420 R1 F1／F2、R2 F4／F5）---------
//
// 這一段要證的是「防線放不放這個目標到底層」，目標包含本機沒有的 IPv6（雲端與部分 runner
// 根本開不了 IPv6 socket），也包含不准真的去試的非 loopback 位址。所以 fixture 在正式
// setup **之前**先掛一個底層 spy，掛在原生 TCP handle 的 connect／connect6（R3 起；之前掛在
// Socket.prototype.connect、自己再讀一次 options，會被可變 getter 騙）：凡是真的走到 TCP 的
// 連線，spy 記下 Node 選中的位址，再把清單上的位址改連本機 server。清單以外的位址一律在 spy
// 當場失敗，這輪不會有任何封包出門。
//
// 判讀（逐支案例，spy 記下每次交到底層的是哪支測試發起的）：被擋 ＝ 這支沒有東西交到底層、
// 測試紅、訊息指名目標；放行 ＝ 這支交到底層的正是那個 host、連得上、測試綠。
// opt-in 再跑一次同一批負例，spy 每個都記得到——證明「沒記到」是防線擋的，不是 spy 漏看。
//
// 規則（寫死在這裡，不從防線 import）：IPv4 127.0.0.0/8 與 0.0.0.0、IPv6 `::1` 與 `::`
// （不論寫法），以及這些位址的 IPv4-mapped 形式（`::ffff:a.b.c.d` 與 hex 寫法）算 loopback。
// `::ffff:7f00:2`＝127.0.0.2，照 127/8 放行；IPv4-compatible（`::127.0.0.1`）、
// IPv4-translated（`::ffff:0:7f00:1`）不是 mapped，擋。

const TEST_NET = '192.0.2.1' // RFC 5737 TEST-NET-1：只在 spy 底下出現，一律改連本機
const LOOPBACK_NET = [
  '::1',
  '0:0:0:0:0:0:0:1',
  '0000:0000:0000:0000:0000:0000:0000:0001',
  '::ffff:127.0.0.1',
  '::ffff:7f00:1',
  '::ffff:7f00:2',
  '::',
  '127.0.0.2',
  '0.0.0.0',
]
const NOT_LOOPBACK_NET = [
  '::2',
  '0:0:0:0:0:0:0:2',
  '::1:1',
  '1::1',
  '::ffff:7eff:ffff',
  '::ffff:8000:1',
  '::ffff:128.0.0.1',
  '::127.0.0.1',
  '::ffff:0:7f00:1',
  '128.0.0.1',
]
// fetch 走 WHATWG URL：`[0:0:0:0:0:0:0:1]` 變 `[::1]`、`[::ffff:127.0.0.1]` 變 `[::ffff:7f00:1]`。
const LOOPBACK_FETCH = ['http://[::1]', 'http://[0:0:0:0:0:0:0:1]', 'http://[::ffff:127.0.0.1]']
const NOT_LOOPBACK_FETCH = ['http://[::2]', 'http://[::ffff:128.0.0.1]']
// options 形式的 path，Node 的判斷是 `pipe = !!path`：truthy 的字串就是 unix socket，
// 前後或整串空白都是合法檔名（#1420 R2 F5），不能 trim。`''`、`0` 是 falsy，照樣走 TCP。
// 「port 字串帶空白」：positional 的 ` 1234 ` 由 Node 的 isPipeName 判成 port（Number 解得出來），
// 跟 options.path 是兩套規則，不能混用。
const BYPASS = {
  'path 空字串': `net.connect({ host: TEST_NET, port, path: '' })`,
  'path 是數字 0': `net.connect({ host: TEST_NET, port, path: 0 })`,
  'port 字串帶空白': `new net.Socket().connect(' ' + port + ' ', TEST_NET)`,
}
// F4：Node 只把帶內部 normalizedArgs 標記的陣列當成 normalize 過的 `[options, cb]`；
// 其他 Array 是 object，整個陣列本身就是 options（讀它自己的 host／port，不讀元素）。
const ARRAY_BYPASS = {
  '空陣列帶 host／port': `new net.Socket().connect(Object.assign([], { host: TEST_NET, port }))`,
  '元素是空物件、陣列帶 host／port': `new net.Socket().connect(Object.assign([{}], { host: TEST_NET, port }))`,
  'Node normalize 過的 tuple 帶外部 host': `new net.Socket().connect(net._normalizeArgs([{ host: TEST_NET, port }]))`,
}
const ARRAY_OK = {
  '普通 Array options 連 127.0.0.1': `new net.Socket().connect(Object.assign([], { host: '127.0.0.1', port }))`,
  'Node normalize 過的 tuple 連 127.0.0.1': `new net.Socket().connect(net._normalizeArgs([{ host: '127.0.0.1', port }]))`,
}
// 檔名只有空白的 socket 要用相對路徑才連得到：在 fixture 的私有目錄裡 chdir 後同步發起
// （pipe 的 connect 在呼叫當下就解析路徑）。
const inSocketDir = (code) =>
  `(() => { const prev = process.cwd(); process.chdir(DIR); try { return ${code} } finally { process.chdir(prev) } })()`
const SOCKET_OK = {
  'unix socket：options.path': `net.connect({ path: SOCKET })`,
  'unix socket：connect(path)': `new net.Socket().connect(SOCKET)`,
  'unix socket：有效 path 優先於 host': `net.connect({ path: SOCKET, host: TEST_NET, port })`,
  'unix socket：檔名只有空白': inSocketDir(`net.connect({ path: '   ' })`),
  'unix socket：檔名只有空白、優先於外部 host': inSocketDir(
    `net.connect({ path: '   ', host: TEST_NET, port })`
  ),
}
// R3 F6／F7：參數的 getter 每讀一次可以回不同值，或一讀就丟錯。防線要「讀一次、把讀到的值交給
// Node」，並照 Node 的順序：path truthy 就不讀 host。期望值是 Node 22.22 原生（opt-in）實測的
// 行為，guard 開與 opt-in 都要一模一樣：
//   outcome＝connected（true／false）或同步丟出的 `threw:<code 或 message>`；
//   tcp＝這支案例交到原生 TCP 層的位址；reads＝getter 被呼叫的次數（沒呼叫就沒有那個 key）。
// 這些案例在 fixture 裡都把錯誤吞掉，紅不紅全看外層對 tcp／outcome／reads 的斷言。
const tuple = (options) => `new net.Socket().connect(net._normalizeArgs([${options}]))`
const viaSocket = (options) => `new net.Socket().connect(${options})`
const MUTABLE_PATH = `{ host: TEST_NET, port, get path() { return bump('path') === 1 ? {} : '' } }`
const MUTABLE_PATH_SOCKET = `{ host: TEST_NET, port, get path() { return bump('path') === 1 ? SOCKET : '' } }`
const MUTABLE_HOST = `{ port, get host() { return bump('host') === 1 ? '127.0.0.1' : TEST_NET } }`
const THROWING_HOST = `{ path: SOCKET, port, get host() { bump('host'); throw new Error('host must not be consumed for a pipe') } }`
const INVALID_PATH = 'threw:ERR_INVALID_ARG_TYPE'
const STABLE = {
  'F6 path getter 先回 {} 再回空字串（Socket.connect）': {
    code: viaSocket(MUTABLE_PATH),
    outcome: INVALID_PATH,
    tcp: [],
    reads: { path: 1 },
  },
  'F6 path getter 先回 {} 再回空字串（normalize 過的 tuple）': {
    code: tuple(MUTABLE_PATH),
    outcome: INVALID_PATH,
    tcp: [],
    reads: { path: 1 },
  },
  'F6 path getter 先回 socket 再回空字串': {
    code: viaSocket(MUTABLE_PATH_SOCKET),
    outcome: true,
    tcp: [],
    reads: { path: 1 },
  },
  'F6 host getter 先回 127.0.0.1 再回外部 IP（Socket.connect）': {
    code: viaSocket(MUTABLE_HOST),
    outcome: true,
    tcp: ['127.0.0.1'],
    reads: { host: 1 },
  },
  'F6 host getter 先回 127.0.0.1 再回外部 IP（normalize 過的 tuple）': {
    code: tuple(MUTABLE_HOST),
    outcome: true,
    tcp: ['127.0.0.1'],
    reads: { host: 1 },
  },
  'F6 固定 path 是數字 1': {
    code: viaSocket('{ path: 1, host: TEST_NET, port }'),
    outcome: INVALID_PATH,
    tcp: [],
    reads: {},
  },
  'F6 固定 path 是空物件': {
    code: viaSocket('{ path: {}, host: TEST_NET, port }'),
    outcome: INVALID_PATH,
    tcp: [],
    reads: {},
  },
  'F7 有效 path、host getter 會丟錯（Socket.connect）': {
    code: viaSocket(THROWING_HOST),
    outcome: true,
    tcp: [],
    reads: {},
  },
  'F7 有效 path、host getter 會丟錯（normalize 過的 tuple）': {
    code: tuple(THROWING_HOST),
    outcome: true,
    tcp: [],
    reads: {},
  },
  // 對照：`net.connect` 的 Socket 建構子本來就 `{ ...options }`，原生就會讀到 host getter 而丟錯。
  // 防線不能讓它變成連得上，也不能多讀。
  'F7 對照 net.connect：Socket 建構子原生就讀 host': {
    code: `net.connect(${THROWING_HOST})`,
    outcome: 'threw:host must not be consumed for a pipe',
    tcp: [],
    reads: { host: 1 },
  },
}

const REDIRECT = [TEST_NET, ...LOOPBACK_NET, ...NOT_LOOPBACK_NET, '::ffff:8000:1']
const SPY = 'portfolio-dashboard/tests/network-guard-witness-spy'
const bracketless = (url) => new URL(url).hostname.replace(/^\[(.*)\]$/, '$1')

function writeTargetFixtures(dir) {
  // spy 掛在原生 TCP handle 的 connect／connect6：那裡拿到的是 Node 解析完、真的要連的位址，
  // spy 自己完全不讀 options——讀了就可能替被測的 getter 漏洞多讀一次而把它藏掉（R3 F6），
  // opt-in 時（沒有防線）也可能自己被可變 getter 騙去放行。清單上的位址一律改連 127.0.0.1，
  // 清單以外的原生直接回 ECONNREFUSED：不論 guard 開或 opt-in，都不會有封包出本機。
  // unix socket 走的是 Pipe handle，不經過這裡，所以「零 TCP」就是這裡沒有紀錄。
  const spy = path.join(dir, 'connect-spy.setup.mjs')
  writeFileSync(
    spy,
    `import { constants } from 'node:os'
const KEY = Symbol.for(${JSON.stringify(SPY)})
if (!globalThis[KEY]) {
  const TCP = process.binding('tcp_wrap').TCP
  if (typeof TCP?.prototype?.connect !== 'function' || typeof TCP.prototype.connect6 !== 'function')
    throw new Error('witness spy：找不到 tcp_wrap 的 connect／connect6，不能安全導向')
  const allowed = new Set(['127.0.0.1', ...${JSON.stringify(REDIRECT)}])
  // 記到「當下是哪支測試」：同一個 host 會出現在好幾支案例裡，只看 host 會互相污染。
  const state = { forwarded: [], current: null }
  globalThis[KEY] = state
  const connect = TCP.prototype.connect
  function route(req, address, port) {
    state.forwarded.push({ host: address, port, test: state.current })
    if (!allowed.has(address)) return -constants.errno.ECONNREFUSED
    return connect.call(this, req, '127.0.0.1', port)
  }
  TCP.prototype.connect = route
  TCP.prototype.connect6 = route
}
`
  )
  const fixture = path.join(dir, 'targets.fixture.test.mjs')
  const SOCKET = path.join(dir, 'w.sock')
  const BLANK_SOCKET = path.join(dir, '   ')
  const cases = [
    ...LOOPBACK_NET.map((h) => [
      `net 放行 ${h}`,
      `net.connect({ host: ${JSON.stringify(h)}, port })`,
      true,
    ]),
    ...NOT_LOOPBACK_NET.map((h) => [
      `net 擋 ${h}`,
      `net.connect({ host: ${JSON.stringify(h)}, port })`,
      false,
    ]),
    ...LOOPBACK_FETCH.map((u) => [
      `fetch 放行 ${u}`,
      `fetch(${JSON.stringify(u)} + ':' + port + '/')`,
      true,
    ]),
    ...NOT_LOOPBACK_FETCH.map((u) => [
      `fetch 擋 ${u}`,
      `fetch(${JSON.stringify(u)} + ':' + port + '/')`,
      false,
    ]),
    ...Object.entries(BYPASS).map(([t, code]) => [`F1 ${t}`, code, false]),
    ...Object.entries(ARRAY_BYPASS).map(([t, code]) => [`F4 ${t}`, code, false]),
    ...Object.entries(ARRAY_OK).map(([t, code]) => [`F4 ${t}`, code, true]),
    ...Object.entries(SOCKET_OK).map(([t, code]) => [t, code, true]),
    ...Object.entries(STABLE).map(([t, { code }]) => [t, code, null]),
  ]
  writeFileSync(
    fixture,
    `import http from 'node:http'
import net from 'node:net'
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
const TEST_NET = ${JSON.stringify(TEST_NET)}
const SOCKET = ${JSON.stringify(SOCKET)}
const DIR = ${JSON.stringify(dir)}
const results = {}
const reads = {}
const spy = globalThis[Symbol.for(${JSON.stringify(SPY)})]
// getter 被呼叫一次就記一次（記在當下這支測試），回傳累計次數。
const bump = (field) => {
  const mine = (reads[spy.current] ??= {})
  return (mine[field] = (mine[field] ?? 0) + 1)
}
let port, server, socketServer, blankSocketServer
const listen = (s, ...at) => new Promise((resolve) => s.listen(...at, resolve))
beforeAll(async () => {
  server = http.createServer((_req, res) => res.end('ok'))
  await listen(server, 0, '127.0.0.1')
  port = server.address().port
  socketServer = http.createServer((_req, res) => res.end('ok'))
  await listen(socketServer, SOCKET)
  blankSocketServer = http.createServer((_req, res) => res.end('ok'))
  await listen(blankSocketServer, ${JSON.stringify(BLANK_SOCKET)})
})
afterAll(async () => {
  writeFileSync(${JSON.stringify(path.join(dir, 'targets.json'))}, JSON.stringify({ results, reads, forwarded: spy.forwarded }))
  await Promise.all([server, socketServer, blankSocketServer].map((s) => new Promise((resolve) => s.close(resolve))))
})
// 同步丟錯（Node 驗參數失敗）記成可斷言的結果，不讓整支 it 因例外而紅、混成「被擋」。
function attempt(make) {
  let made
  try {
    made = make()
  } catch (error) {
    return Promise.resolve('threw:' + (error.code ?? error.message))
  }
  if (typeof made.then === 'function') return made.then((res) => res.status === 200, () => false)
  return new Promise((resolve) => {
    made.once('connect', () => { made.destroy(); resolve(true) })
    made.once('error', () => resolve(false))
  })
}
${cases
  .map(
    ([title, code, ok]) => `it(${JSON.stringify(title)}, async () => {
  spy.current = ${JSON.stringify(title)}
  const connected = await attempt(() => ${code})
  results[${JSON.stringify(title)}] = connected
  ${ok ? 'expect(connected).toBe(true)' : 'expect(true).toBe(true) // 錯誤被吞掉，只有防線或外層斷言能讓它紅'}
})`
  )
  .join('\n')}
`
  )
  return { spy, fixture }
}

describe('loopback／unix socket 的判斷邊界', () => {
  let dir
  let guarded
  let optIn
  let report
  let optInReport

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'network-guard-targets-'))
    const { spy, fixture } = writeTargetFixtures(dir)
    guarded = runChild('targets', [fixture], { dir, preSetup: [spy] })
    report = JSON.parse(readFileSync(path.join(dir, 'targets.json'), 'utf8'))
    optIn = runChild('targets-opt-in', [fixture], {
      dir,
      preSetup: [spy],
      env: { VITEST_ALLOW_NETWORK: '1' },
    })
    optInReport = JSON.parse(readFileSync(path.join(dir, 'targets.json'), 'utf8'))
  }, 120_000)

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  /** 這支案例交到底層的 host（只算它自己發起的） */
  const forwardedBy = (r, title) =>
    new Set(r.forwarded.filter((f) => f.test === title).map((f) => f.host))

  function expectBlocked(title, host) {
    const test = guarded.byTitle[title]
    expect(test?.status, title).toBe('failed')
    expect(test.message, title).toContain(MARK)
    expect(test.message, title).toContain(host)
    expect(report.results[title], title).toBe(false)
    expect([...forwardedBy(report, title)], `${title} 交到了底層`).toEqual([])
  }

  function expectAllowed(title, host) {
    const test = guarded.byTitle[title]
    expect(test?.status, `${title}：${test?.message}`).toBe('passed')
    expect(report.results[title], title).toBe(true)
    if (host) expect([...forwardedBy(report, title)], `${title} 沒交到底層`).toEqual([host])
  }

  it('有違規的那一輪整體紅', () => {
    expect(guarded.status).not.toBe(0)
  })

  it.each(LOOPBACK_NET)('net.connect %s 是 loopback：放行到底層、連得上', (host) => {
    expectAllowed(`net 放行 ${host}`, host)
  })

  it.each(NOT_LOOPBACK_NET)('net.connect %s 不是 loopback：不交到底層、測試紅', (host) => {
    expectBlocked(`net 擋 ${host}`, host)
  })

  it.each(LOOPBACK_FETCH)('fetch %s（URL 正規化後）放行', (url) => {
    expectAllowed(`fetch 放行 ${url}`, bracketless(url))
  })

  it.each(NOT_LOOPBACK_FETCH)('fetch %s 擋', (url) => {
    expectBlocked(`fetch 擋 ${url}`, bracketless(url))
  })

  it.each(Object.keys(BYPASS))('F1 %s：不當成 unix socket，照 host／port 擋', (title) => {
    expectBlocked(`F1 ${title}`, TEST_NET)
  })

  it.each(Object.keys(ARRAY_BYPASS))('F4 %s：照陣列本身的 host 擋，不交到底層', (title) => {
    expectBlocked(`F4 ${title}`, TEST_NET)
  })

  it.each(Object.keys(ARRAY_OK))('F4 %s：放行到底層、連得上', (title) => {
    expectAllowed(`F4 ${title}`, '127.0.0.1')
  })

  it.each(Object.keys(SOCKET_OK))('%s 照常連得上，沒有走 TCP', (title) => {
    expectAllowed(title)
    expect([...forwardedBy(report, title)], `${title} 走了 TCP`).toEqual([])
  })

  /** R3 F6／F7：結果、交到原生 TCP 的位址、getter 讀取次數都要跟 STABLE 寫死的原生行為一樣 */
  function expectNative(r, run, title) {
    const { outcome, tcp, reads } = STABLE[title]
    const test = run.byTitle[title]
    expect(test?.status, `${title}：${test?.message}`).toBe('passed')
    expect(r.results[title], title).toEqual(outcome)
    const forwarded = r.forwarded.filter((f) => f.test === title).map((f) => f.host)
    expect(forwarded, `${title} 交到 TCP 的位址`).toEqual(tcp)
    expect(r.reads[title] ?? {}, `${title} getter 讀取次數`).toEqual(reads)
  }

  it.each(Object.keys(STABLE))('%s：guard 開，跟 Node 原生一樣、外部位址沒到 TCP', (title) => {
    expectNative(report, guarded, title)
  })

  it.each(Object.keys(STABLE))('%s：opt-in 對照（Node 原生）', (title) => {
    expectNative(optInReport, optIn, title)
  })

  it('opt-in 對照：同一批負例 spy 全部記得到、改連本機也連得上', () => {
    expect(optIn.status, JSON.stringify(optIn.byTitle)).toBe(0)
    const cases = [
      ...NOT_LOOPBACK_NET.map((h) => [`net 擋 ${h}`, h]),
      ...NOT_LOOPBACK_FETCH.map((u) => [`fetch 擋 ${u}`, bracketless(u)]),
      ['F1 path 空字串', TEST_NET],
      ['F1 path 是數字 0', TEST_NET],
      ['F1 port 字串帶空白', TEST_NET],
      ...Object.keys(ARRAY_BYPASS).map((t) => [`F4 ${t}`, TEST_NET]),
    ]
    for (const [title, host] of cases) {
      expect([...forwardedBy(optInReport, title)], title).toEqual([host])
      expect(optInReport.results[title], title).toBe(true)
    }
    // 空白檔名的 socket 在 opt-in 也走 pipe：Node 自己就不碰 host。
    for (const title of Object.keys(SOCKET_OK)) {
      expect([...forwardedBy(optInReport, title)], title).toEqual([])
      expect(optInReport.results[title], title).toBe(true)
    }
  })
})

// --- 生成式：getter／Proxy 這一整類，guard 開 ≡ Node 原生（或被擋）（#1420 R4 F8 起）----------------
//
// R1→R4 每輪都在手寫案例之外找到新形狀（F4–F8），所以這段不再補單一形狀，改成自動組合：
//   參數形態  socket.connect(options)／normalize 過的 tuple／net.connect／tls.connect／
//             http.request（host 或 socketPath）／positional 字串
//   欄位行為  data、每讀一次換值的 getter、讀到第 k 次丟錯、讀取時把自己改成 frozen data（F8）、
//             改成可寫 data、Object.freeze(this)、delete 自己、原型上的 getter、`#private` getter、
//             Proxy get trap；外層可再包一層透明 Proxy；options 可以是 Array（F4）；
//             port 可以是 own／原型／`#private`（Codex mutation D：spread 會丟掉後兩者）
//   目標      loopback TCP、兩支 unix socket ＋ 空白檔名 socket、TEST-NET 外部（一支 spy 導回本機、
//             一支 spy 當場 ECONNREFUSED）
// 固定 seed（可用 NETWORK_GUARD_FUZZ_SEED／_CASES 覆寫重現），另把 R1–R4 已知反例列為固定案例。
//
// 判讀是差分：同一批案例 guard 開與 opt-in（Node 原生）各跑一次。因為 guard 讀 path／host 的那一次
// 恰好取代 Node 自己的那一次，所以每一支案例只准兩種結果：
//   被擋：guard 下零 TCP、零 socket、測試紅且訊息指名 Node 原生會連的那個外部位址；
//   放行：outcome、交到 TCP 的位址、連到哪支 socket、每個 getter 讀幾次，全跟原生一模一樣。
// 另外不論哪種，guard 下交到 TCP 的位址一律是 loopback。expected 全來自原生那一輪，不從 guard 取。

const FUZZ_SEED = Number(process.env.NETWORK_GUARD_FUZZ_SEED ?? 0x1420f8)
const FUZZ_CASES = Number(process.env.NETWORK_GUARD_FUZZ_CASES ?? 240)
const EXT_REFUSED = '198.51.100.7' // RFC 5737 TEST-NET-2：spy 記下後當場 ECONNREFUSED

const HOSTS = ['LO1', 'LO2', 'UNDEF', 'EXT', 'EXT_REFUSED']
const PATHS = ['SA', 'SB', 'BLANK', 'EMPTY', 'ZERO', 'OBJ']
const BEHAVIORS = [
  'data',
  'getter',
  'throw',
  'freeze-data',
  'redefine',
  'freeze-object',
  'delete',
  'proto',
  'private',
  'proxy',
]
const FORMS = ['socket', 'tuple', 'net', 'tls', 'http', 'positional']

/** mulberry32：固定 seed 可重現 */
function prng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomCase(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const form = pick(FORMS)
  const field = rand() < 0.5 ? 'host' : 'path'
  if (form === 'positional') {
    const value = field === 'host' ? pick(['LO1', 'LO2', 'EXT', 'EXT_REFUSED']) : pick(['SA', 'SB'])
    return { form, field, values: [value], behavior: 'data', via: pick(['socket', 'net']) }
  }
  const pool = field === 'host' ? HOSTS : PATHS
  const values = Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(pool))
  const behavior = pick(BEHAVIORS)
  return {
    form,
    field,
    values,
    behavior,
    ...(behavior === 'throw' ? { throwAt: 1 + Math.floor(rand() * 2) } : {}),
    // path 欄位搭一個靜態 host（含外部：F1／F6 那類），host 欄位搭一個 falsy path 或沒有。
    other: field === 'path' ? pick(HOSTS) : pick([null, null, 'EMPTY', 'ZERO']),
    container: rand() < 0.2 ? 'array' : 'object',
    portVia: pick(['own', 'own', 'proto', 'private']),
    wrap: rand() < 0.15 ? 'proxy' : null,
  }
}

// R1–R4 已知反例（F1、F2、F4–F8）與 Codex mutation D 的形狀，用同一個 builder 表達。
const FIXED_CASES = {
  'F1 path 空字串、外部 host': { field: 'path', values: ['EMPTY'], other: 'EXT' },
  'F1 path 是 0、外部 host': { field: 'path', values: ['ZERO'], other: 'EXT' },
  'F2 IPv6 loopback ::1': { field: 'host', values: ['V6_LO'] },
  'F2 IPv4-mapped 外部 ::ffff:128.0.0.1': { field: 'host', values: ['V6_MAPPED_EXT'] },
  'F4 Array options 帶外部 host': { field: 'host', values: ['EXT'], container: 'array' },
  'F4 normalize 過的 tuple 帶外部 host': { form: 'tuple', field: 'host', values: ['EXT'] },
  'F5 空白檔名 socket 優先於外部 host': { field: 'path', values: ['BLANK'], other: 'EXT' },
  'F6 path 先 {} 再空字串、外部 host': {
    field: 'path',
    behavior: 'getter',
    values: ['OBJ', 'EMPTY'],
    other: 'EXT',
  },
  'F6 path 先 socket 再空字串（tuple）': {
    form: 'tuple',
    field: 'path',
    behavior: 'getter',
    values: ['SA', 'EMPTY'],
    other: 'EXT',
  },
  'F6 host 先 127.0.0.1 再外部': { field: 'host', behavior: 'getter', values: ['LO1', 'EXT'] },
  'F7 有效 path、host getter 一讀就丟': {
    field: 'host',
    behavior: 'throw',
    throwAt: 1,
    values: ['EXT'],
    other: 'SA',
  },
  'F7 有效 path、host getter 一讀就丟（tuple）': {
    form: 'tuple',
    field: 'host',
    behavior: 'throw',
    throwAt: 1,
    values: ['EXT'],
    other: 'SA',
  },
  'F8 path getter 自凍結成另一支 socket': {
    field: 'path',
    behavior: 'freeze-data',
    values: ['SA', 'SB'],
  },
  'F8 host getter 自凍結成另一個 loopback': {
    field: 'host',
    behavior: 'freeze-data',
    values: ['LO1', 'LO2'],
  },
  'F8 path 自凍結（tuple）': {
    form: 'tuple',
    field: 'path',
    behavior: 'freeze-data',
    values: ['SA', 'SB'],
  },
  'D 原型上的 port': { field: 'host', values: ['LO1'], portVia: 'proto' },
  'D #private port': { field: 'host', values: ['LO1'], portVia: 'private' },
  'D #private port（tuple）': { form: 'tuple', field: 'host', values: ['LO1'], portVia: 'private' },
  'D #private host getter': { field: 'host', behavior: 'private', values: ['LO1'] },
}

function fuzzCases() {
  const rand = prng(FUZZ_SEED)
  const cases = Object.entries(FIXED_CASES).map(([name, spec]) => ({
    title: `fixed ${name}`,
    fixed: true,
    spec: {
      form: 'socket',
      behavior: 'data',
      other: null,
      container: 'object',
      portVia: 'own',
      wrap: null,
      ...spec,
    },
  }))
  for (let i = 0; i < FUZZ_CASES; i += 1) {
    const spec = randomCase(rand)
    cases.push({ title: `seed ${FUZZ_SEED} #${i} ${JSON.stringify(spec)}`, index: i, spec })
  }
  return cases
}

function writeFuzzFixture(dir, cases) {
  const fixture = path.join(dir, 'fuzz.fixture.test.mjs')
  writeFileSync(path.join(dir, 'fuzz-cases.json'), JSON.stringify(cases))
  writeFileSync(
    fixture,
    `import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { readFileSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, it } from 'vitest'
const DIR = ${JSON.stringify(dir)}
const cases = JSON.parse(readFileSync(path.join(DIR, 'fuzz-cases.json'), 'utf8'))
const spy = globalThis[Symbol.for(${JSON.stringify(SPY)})]
const SOCKETS = { SA: path.join(DIR, 'a.sock'), SB: path.join(DIR, 'b.sock'), BLANK: path.join(DIR, '   ') }
const VALUES = {
  LO1: '127.0.0.1', LO2: '127.0.0.2', UNDEF: undefined, EXT: ${JSON.stringify(TEST_NET)},
  EXT_REFUSED: ${JSON.stringify(EXT_REFUSED)}, V6_LO: '::1', V6_MAPPED_EXT: '::ffff:128.0.0.1',
  SA: SOCKETS.SA, SB: SOCKETS.SB, BLANK: '   ', EMPTY: '', ZERO: 0,
}
const value = (token) => (token === 'OBJ' ? {} : VALUES[token])
const results = {}
const hits = []
const servers = []
const open = new Set()
let port
// 每支 server 一接到連線就記「哪支 server、當下哪支案例」，回一個最小的 HTTP 回應後關掉。
function serve(id, ...at) {
  const server = net.createServer((socket) => {
    hits.push({ id, test: spy.current })
    open.add(socket)
    socket.on('close', () => open.delete(socket))
    socket.on('error', () => {})
    socket.end('HTTP/1.1 200 OK\\r\\nContent-Length: 2\\r\\nConnection: close\\r\\n\\r\\nok')
  })
  servers.push(server)
  return new Promise((resolve) => server.listen(...at, resolve))
}
beforeAll(async () => {
  await serve('tcp', 0, '127.0.0.1')
  port = servers[0].address().port
  await serve('SA', SOCKETS.SA)
  await serve('SB', SOCKETS.SB)
  await serve('BLANK', SOCKETS.BLANK)
})
afterAll(async () => {
  writeFileSync(path.join(DIR, 'fuzz.json'), JSON.stringify(results))
  for (const socket of open) socket.destroy()
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))))
})

function build(spec, bump) {
  const key = spec.form === 'http' && spec.field === 'path' ? 'socketPath' : spec.field
  const otherKey = spec.field === 'host' ? (spec.form === 'http' ? 'socketPath' : 'path') : 'host'
  const seq = spec.values.map(value)
  let n = 0
  const at = (i) => seq[Math.min(i, seq.length - 1)]
  const next = () => {
    const i = n++
    bump()
    if (spec.behavior === 'throw' && i + 1 === spec.throwAt) throw new Error('getter throws ' + key)
    return at(i)
  }
  const Base = spec.container === 'array' ? Array : Object
  const unusedPort = Symbol('unused'), unusedField = Symbol('unused')
  class Options extends Base {
    #port = port
    #next = next
    get [spec.portVia === 'private' ? 'port' : unusedPort]() { return this.#port }
    get [spec.behavior === 'private' ? key : unusedField]() { return this.#next() }
  }
  const options = new Options()
  const proto = Object.create(Options.prototype)
  Object.setPrototypeOf(options, proto)
  if (spec.portVia === 'own') options.port = port
  if (spec.portVia === 'proto') proto.port = port
  if (spec.other != null) options[otherKey] = value(spec.other)
  if (spec.form === 'http') options.agent = false
  if (spec.form === 'tls') options.rejectUnauthorized = false
  const own = (get) => Object.defineProperty(options, key, { get, configurable: true, enumerable: true })
  switch (spec.behavior) {
    case 'data': options[key] = at(0); break
    case 'getter': case 'throw': own(next); break
    case 'freeze-data': own(function () {
      const v = next()
      Object.defineProperty(this, key, { value: at(n), writable: false, configurable: false, enumerable: true })
      return v
    }); break
    case 'redefine': own(function () {
      const v = next()
      Object.defineProperty(this, key, { value: at(n), writable: true, configurable: true, enumerable: true })
      return v
    }); break
    case 'freeze-object': own(function () { const v = next(); Object.freeze(this); return v }); break
    case 'delete': own(function () { const v = next(); delete this[key]; return v }); break
    case 'proto': Object.defineProperty(proto, key, { get: next, configurable: true }); break
    case 'private': break
    case 'proxy': return wrap(new Proxy(options, { get: (t, k, r) => (k === key ? next() : Reflect.get(t, k, r)) }), spec)
  }
  return wrap(options, spec)
}
const wrap = (options, spec) => (spec.wrap === 'proxy' ? new Proxy(options, {}) : options)

function start(spec, bump) {
  if (spec.form === 'positional') {
    const v = value(spec.values[0])
    const args = spec.field === 'host' ? [port, v] : [v]
    return spec.via === 'net' ? net.connect(...args) : new net.Socket().connect(...args)
  }
  const options = build(spec, bump)
  switch (spec.form) {
    case 'socket': return new net.Socket().connect(options)
    case 'tuple': return new net.Socket().connect(net._normalizeArgs([options]))
    case 'net': return net.connect(options)
    case 'tls': return tls.connect(options)
    case 'http': return http.request(options)
  }
}

// outcome：連上（http 是拿到 response）＝true、error＝false、同步丟錯＝threw:<code 或 message>。
// 結果出來後等一下，讓 server 的 connection 事件記在這支案例名下。
function attempt(spec, bump) {
  let made
  const prev = process.cwd()
  process.chdir(DIR) // 空白檔名 socket 只能用相對路徑；pipe 在呼叫當下就解析路徑
  try {
    made = start(spec, bump)
  } catch (error) {
    return Promise.resolve('threw:' + (error.code ?? error.message))
  } finally {
    process.chdir(prev)
  }
  return new Promise((resolve) => {
    let settled = false
    const done = (v) => { if (!settled) { settled = true; setTimeout(() => resolve(v), 25) } }
    setTimeout(() => { made.destroy(); done('timeout') }, 3000)
    made.on('error', () => done(false))
    if (spec.form === 'http') {
      made.once('response', (res) => { res.resume(); done(true) })
      made.end()
    } else {
      made.once('connect', () => { made.destroy(); done(true) })
    }
  })
}

for (const c of cases) {
  it(c.title, async () => {
    spy.current = c.title
    const reads = {}
    const outcome = await attempt(c.spec, () => { reads[c.spec.field] = (reads[c.spec.field] ?? 0) + 1 })
    results[c.title] = {
      outcome,
      reads,
      tcp: spy.forwarded.filter((f) => f.test === c.title).map((f) => f.host),
      sockets: hits.filter((h) => h.test === c.title).map((h) => h.id),
    }
  })
}
`
  )
  return fixture
}

/**
 * `#private` port 而 receiver 是使用者包的 Proxy：每次讀 port 都丟 brand check TypeError。
 * 只算 options 直接交給 Socket.connect 的形態；tls／http 先自己複製 options，到 connect 時已是普通物件。
 */
const portThrows = (spec) =>
  ['socket', 'tuple', 'net'].includes(spec.form) &&
  spec.portVia === 'private' &&
  (spec.wrap === 'proxy' || spec.behavior === 'proxy')

const isLoopbackAddress = (address) =>
  /^127\./.test(address) || address === '::1' || /^::ffff:127\./.test(address)

describe('生成式：getter／Proxy 整類，guard 開跟 Node 原生一樣或被擋', () => {
  let dir
  let cases
  let guarded
  let native
  let guardedResults
  let nativeResults

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'network-guard-fuzz-'))
    cases = fuzzCases()
    const { spy } = writeTargetFixtures(dir)
    const fixture = writeFuzzFixture(dir, cases)
    guarded = runChild('fuzz', [fixture], { dir, preSetup: [spy] })
    guardedResults = JSON.parse(readFileSync(path.join(dir, 'fuzz.json'), 'utf8'))
    native = runChild('fuzz-opt-in', [fixture], {
      dir,
      preSetup: [spy],
      env: { VITEST_ALLOW_NETWORK: '1' },
    })
    nativeResults = JSON.parse(readFileSync(path.join(dir, 'fuzz.json'), 'utf8'))
  }, 240_000)

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  /** 失敗時印出可重現的 seed／案例與兩邊實際結果 */
  function report(failures) {
    return `${failures.length} 支案例違反（seed ${FUZZ_SEED}，NETWORK_GUARD_FUZZ_SEED 可重現）：\n${failures
      .slice(0, 12)
      .map((f) => JSON.stringify(f))
      .join('\n')}`
  }

  function verdict(c) {
    const test = guarded.byTitle[c.title]
    return {
      blocked: test?.status === 'failed' && test.message.includes(MARK),
      status: test?.status,
      message: test?.message?.split('\n')[0],
      guard: guardedResults[c.title],
      native: nativeResults[c.title],
    }
  }

  it('至少 200 組隨機案例，加上 R1–R4／F8 固定反例', () => {
    expect(cases.filter((c) => !c.fixed).length).toBeGreaterThanOrEqual(200)
    expect(cases.filter((c) => c.fixed).length).toBe(Object.keys(FIXED_CASES).length)
  })

  it('原生那一輪本身健全：每支案例都跑完、沒有 timeout', () => {
    expect(native.status, JSON.stringify(native.byTitle).slice(0, 2000)).toBe(0)
    const bad = cases.filter(
      (c) => !nativeResults[c.title] || nativeResults[c.title].outcome === 'timeout'
    )
    expect(bad.map((c) => c.title)).toEqual([])
  })

  it('guard 開：交到 TCP 的位址一律是 loopback（外部零 TCP）', () => {
    const failures = cases
      .filter((c) => !guardedResults[c.title]?.tcp.every(isLoopbackAddress))
      .map((c) => ({ title: c.title, ...verdict(c) }))
    expect(failures, report(failures)).toEqual([])
  })

  it('被擋的案例：原生確實會連那個外部位址；guard 下零 TCP、零 socket、訊息指名它', () => {
    const failures = []
    for (const c of cases) {
      const v = verdict(c)
      if (!v.blocked || portThrows(c.spec)) continue
      const external = (v.native?.tcp ?? []).filter((a) => !isLoopbackAddress(a))
      const ok =
        external.length > 0 &&
        external.some((a) => guarded.byTitle[c.title].message.includes(a)) &&
        v.guard?.tcp.length === 0 &&
        v.guard?.sockets.length === 0 &&
        v.guard?.outcome === false
      if (!ok) failures.push({ title: c.title, ...v })
    }
    expect(failures, report(failures)).toEqual([])
  })

  it('沒被擋的案例：outcome、TCP 位址、連到哪支 socket、getter 讀取次數都跟原生一模一樣', () => {
    const failures = []
    for (const c of cases) {
      const v = verdict(c)
      if (v.blocked || portThrows(c.spec)) continue
      const same =
        v.status === 'passed' &&
        JSON.stringify([v.guard?.outcome, v.guard?.tcp, v.guard?.sockets, v.guard?.reads]) ===
          JSON.stringify([v.native?.outcome, v.native?.tcp, v.native?.sockets, v.native?.reads])
      if (!same) failures.push({ title: c.title, ...v })
    }
    expect(failures, report(failures)).toEqual([])
  })

  // 已知且接受的差異：Node 的 connect 先讀 `options.port`（ERR_MISSING_ARGS 檢查）才讀 path／host，
  // guard 則先讀 path／host。port 的每次讀取都丟錯時（`#private` port 但 receiver 是使用者的 Proxy），
  // 原生在碰 path 前就丟，guard 下則是 path／host 先被讀一次、再由 Node 讀 port 丟錯（或 guard 直接擋）。
  // 這類只要求「一定沒連出去」：零 TCP、零 socket、同步丟錯或被擋。
  it('port 每讀必丟的案例：guard 下照樣沒連出去（同步丟錯或被擋）', () => {
    const failures = []
    for (const c of cases.filter((c) => portThrows(c.spec))) {
      const v = verdict(c)
      const ok =
        String(v.native?.outcome).startsWith('threw:') &&
        v.guard?.tcp.length === 0 &&
        v.guard?.sockets.length === 0 &&
        (v.blocked ? v.guard.outcome === false : String(v.guard?.outcome).startsWith('threw:'))
      if (!ok) failures.push({ title: c.title, ...v })
    }
    expect(failures, report(failures)).toEqual([])
  })

  it('合法本機一律連得上：F8 兩支 path／host 自凍結都 connected、不走外部 TCP', () => {
    const f8path = guardedResults['fixed F8 path getter 自凍結成另一支 socket']
    const f8host = guardedResults['fixed F8 host getter 自凍結成另一個 loopback']
    // 期望值寫死（Node 22.22 原生實測）：path 讀一次、連第一支 socket；host 讀一次、TCP 127.0.0.1。
    expect(f8path).toEqual({ outcome: true, reads: { path: 1 }, tcp: [], sockets: ['SA'] })
    expect(f8host).toEqual({
      outcome: true,
      reads: { host: 1 },
      tcp: ['127.0.0.1'],
      sockets: ['tcp'],
    })
  })

  it('覆蓋面：每種形態與行為都出現，且被擋、unix socket、loopback TCP、同步丟錯四類都有', () => {
    const random = cases.filter((c) => !c.fixed)
    expect(new Set(random.map((c) => c.spec.form))).toEqual(new Set(FORMS))
    expect(new Set(random.map((c) => c.spec.behavior))).toEqual(new Set(BEHAVIORS))
    const count = (pred) => random.filter((c) => pred(verdict(c))).length
    expect(count((v) => v.blocked)).toBeGreaterThanOrEqual(20)
    expect(
      count((v) => !v.blocked && v.native?.sockets.some((s) => s !== 'tcp'))
    ).toBeGreaterThanOrEqual(20)
    expect(count((v) => !v.blocked && v.native?.tcp.length > 0)).toBeGreaterThanOrEqual(20)
    expect(count((v) => String(v.native?.outcome).startsWith('threw:'))).toBeGreaterThanOrEqual(5)
  })
})

// 測試預設不准連外網（#1420）。
//
// 2026-10-15 事故：`tests/api/_lib/chips/source-result-contract.test.js` 的「法人全天失敗」
// 案例走到 TPEx 備援，每跑一次 static／CI 就真的打 6 次 www.tpex.org.tw。測試照樣綠——
// adapter 把連線錯誤吞成 fail-soft 結果，網路通不通長得一樣，所以從沒人發現。
// 同一輪全套盤點又抓到 `auth-tiers`、`release-cwd-app-compat` spawn 的 bridge server
// 每次都去探正式機 34.80.207.76 與 bigstock 的 health（共 30 次），那是 child process。
//
// 所以這道防線的重點不是「連不出去」，是「連了就紅」：
//   1. 擋：非 loopback 的 TCP connect、DNS lookup、全域 fetch 立刻失敗，不送出封包；
//   2. 記：每次被擋都記下目標與呼叫堆疊；
//   3. 紅：`tests/setup.js` 的 afterEach／afterAll 看到紀錄就丟錯。
//      production code 把錯誤吞掉也躲不掉。
//
// 同一支檔兩種載入法：
//   - vitest worker：`tests/setup.js` require 它，違規記在記憶體；
//   - 測試 spawn 的 node child：setup 把它掛進 `NODE_OPTIONS --require`，違規 append 到
//     `VITEST_NETWORK_GUARD_LOG`，由 worker 的 hook 讀回來。child 沒有 vitest，自己紅不了。
//   兩條都記在安裝當下決定：worker 安裝時還沒有那個 env，所以不會寫檔、也不會重複算。
//
// 只包 `net.Socket.prototype.connect` 就蓋得到 http／https／undici fetch：Node 24 實測三者
// 都經過它，而且擋在 DNS 之前。另外包 `fetch` 是為了錯誤訊息印得出完整網址；
// 包 `dns.lookup` 是給直接查名字的程式碼。
//
// 判斷只看目標主機名：`localhost`、IPv4 127.0.0.0/8 與 `0.0.0.0`、IPv6 `::1` 與 `::`，
// 以及這些位址的 IPv4-mapped 形式放行。IP 先用 `net.isIP` 驗過、IPv6 展開成 8 組再比，
// 所以 `0:0:0:0:0:0:0:1`、`::ffff:7f00:1`（WHATWG URL 會把 `::ffff:127.0.0.1` 寫成這樣）
// 都認得；不是合法 IP 的字串一律當主機名。其他一律擋，包含自帶 `lookup` 把假網域解到
// 127.0.0.1 的請求，以及 `127.1` 這種要靠 getaddrinfo 才解得出來的寫法（寧可多擋）。
// 參數怎麼讀，一律照 Node 自己的 `Socket.prototype.connect`（Node 22.22 讀過原始碼實測；
// 別的版本若沒有這個標記，install 直接丟錯，不會默默退回猜測）：
//   - 只有帶 Node 內部 `normalizedArgs` symbol 的陣列才是 normalize 過的 `[options, cb]`；
//     其他參數（含普通 Array——它是 object，整個陣列就是 options）交給 `net._normalizeArgs`。
//     不能拿 `Array.isArray` 猜 tuple：`Object.assign([], { host, port })` 會被讀成空 options
//     而放行（#1420 R2 F4）。
//   - `pipe = !!options.path`：truthy 就走 unix socket，不碰 host；`'   '` 是合法檔名，
//     不能 trim（#1420 R2 F5）。`path: ''`、`path: 0` 是 falsy，照樣走 TCP，不能因為「有 path
//     這個欄位」就放行（#1420 R1 F1）。truthy 但不是字串的 path，Node 開 pipe 後同步丟
//     ERR_INVALID_ARG_TYPE，也不會走 TCP——前提是 Node 拿到的是防線讀到的那個值，所以
//     path／host 只讀一次、釘死後才交給 Node，不交回原物件（#1420 R3 F6）；釘死的值放在獨立的
//     facade target 上，不受原物件 descriptor 變動影響（#1420 R4 F8）。
//   - positional `connect('   ')` 不是 path：Node 的 isPipeName 把解得出數字的字串當 port，
//     這也由 `_normalizeArgs` 決定，跟 options.path 是兩套規則。
//
// 擋不到：不是 node 的 child（git、curl、python）、worker thread、自己把 env 換掉
// （不帶 `...process.env`）的 spawn。
//
// 保證範圍：可信的測試程式用 Node 標準 API、目的欄位在一次呼叫裡不會變的 options（字串、
// plain object、URL、tuple、一般原型委派），因為漏 stub 之類的原因意外外呼時，連了就紅。
// 這不是隔離不可信測試程式的 network sandbox，也不宣稱跟 Node 對任意 getter／Proxy options
// 的行為完全等價。下列已知限制不在保證範圍內，追蹤在 #1455：
//   - F9：path／host 在 Node 的 port preflight 之前讀取並釘死。若讀 port 的 getter／Proxy
//     同時改了 host 或 path，防線可能誤擋原本連得上的本機連線，或跟 Node 接到不同的
//     unix socket。
//   - F10：固定 seed 生成器沒有 https.request 維度，port getter 也不產生改 host／path 的
//     跨欄位副作用，所以 getter／Proxy 這一整類沒有被證明關閉。
//   - custom lookup：只檢查解析前的主機名。`host: 'localhost'` 配一個把它解到外部 IP 的
//     自訂 lookup 不會被擋（可能是錯誤設定，不一定是刻意）。
//
// 需要真網路的 live 驗證：整輪設 `VITEST_ALLOW_NETWORK=1`，明確 opt-in。
'use strict'

const dns = require('node:dns')
const fs = require('node:fs')
const { syncBuiltinESMExports } = require('node:module')
const net = require('node:net')
// jsdom 環境會換掉全域 URL；判斷網址一律用 Node 自己的。
const { URL } = require('node:url')

const MARK = 'TEST-NETWORK-GUARD'
const STATE = Symbol.for('portfolio-dashboard/tests/network-guard')

/** @param {string} address 已驗過的 IPv4 */
function isLoopbackIPv4(address) {
  return address === '0.0.0.0' || address.split('.')[0] === '127'
}

/** @param {string} address 已驗過的 IPv6（不含 zone）→ 8 組 16-bit */
function ipv6Groups(address) {
  let text = address
  const tail = text.lastIndexOf(':')
  if (text.includes('.')) {
    const [a, b, c, d] = text
      .slice(tail + 1)
      .split('.')
      .map(Number)
    text = `${text.slice(0, tail + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest ? rest.split(':') : []
  const zeros = rest === undefined ? [] : Array(8 - left.length - right.length).fill('0')
  return [...left, ...zeros, ...right].map((group) => Number.parseInt(group, 16))
}

/** @param {unknown} host */
function isLoopbackHost(host) {
  // `net.connect({ port })` 沒給 host 時 Node 預設連 localhost。
  if (host == null || host === '') return true
  const name = String(host)
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
  if (name === 'localhost') return true
  const family = net.isIP(name)
  if (family === 4) return isLoopbackIPv4(name)
  if (family !== 6) return false
  const groups = ipv6Groups(name.split('%')[0])
  if (groups.slice(0, 5).some(Boolean)) return false
  if (groups[5] === 0xffff) {
    return isLoopbackIPv4(
      `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
    )
  }
  return groups[5] === 0 && groups[6] === 0 && groups[7] <= 1
}

function install() {
  // Node 沒有公開 normalizedArgs 這個 symbol，從 `_normalizeArgs` 的回傳值上取。少了任一個
  // 就無法照 Node 的語意判斷，寧可整輪起不來也不要猜。
  const normalizeArgs = net._normalizeArgs
  const NORMALIZED =
    typeof normalizeArgs === 'function'
      ? Object.getOwnPropertySymbols(normalizeArgs([])).find(
          (symbol) => symbol.description === 'normalizedArgs'
        )
      : undefined
  if (!NORMALIZED)
    throw new Error(`${MARK}: 找不到 net._normalizeArgs／normalizedArgs，無法判斷連線目標`)

  const state = {
    /** @type {Array<{ kind: string, target: string, pid: number, stack: string }>} */
    violations: [],
    logFile: process.env.VITEST_NETWORK_GUARD_LOG || null,
  }
  globalThis[STATE] = state

  /** @param {string} kind @param {string} target */
  function block(kind, target) {
    const stack = String(new Error().stack).split('\n').slice(3, 13).join('\n')
    const violation = { kind, target, pid: process.pid, stack }
    if (state.logFile) {
      try {
        fs.appendFileSync(state.logFile, `${JSON.stringify(violation)}\n`)
      } catch {
        state.violations.push(violation)
      }
    } else {
      state.violations.push(violation)
    }
    return `${MARK}: blocked ${kind} ${target}`
  }

  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function guardedConnect(...args) {
    // 跟 Node 一模一樣的分流：內部 tuple 直接用，其他參數照 Node 的規則 normalize。
    const normalized = Array.isArray(args[0]) && args[0][NORMALIZED] ? args[0] : normalizeArgs(args)
    const options = normalized[0]
    // 每個用來判斷的欄位只讀一次，交給 Node 的就是這次讀到的值（#1420 R3 F6）：驗完再把原物件
    // 交回去，getter 第二次可以回別的值——`path` 先給 `{}` 騙過 pipe 豁免、再給 `''` 改走 TCP；
    // `host` 先給 127.0.0.1、再給外部 IP（literal IP 不經 DNS，lookup 那道也救不到）。
    // 讀取順序照 Node：path 是 truthy 就走 pipe，完全不讀 host（#1420 R3 F7）。
    const path = options.path
    const pinned = { path }
    if (!path) {
      const host = options.host
      pinned.host = host
      if (!isLoopbackHost(host)) {
        let port
        try {
          port = options.port
        } catch {
          port = '?'
        }
        // Node 在讀 path／host 之前先查 `port === undefined && path == null`，成立就同步丟
        // ERR_MISSING_ARGS、根本不連。照樣交給 Node 丟，不記成違規；port 一併釘死，getter 不能
        // 對防線回 undefined、對 Node 回真的 port。
        if (port === undefined && path == null) pinned.port = port
        else {
          const error = Object.assign(new Error(block('net.connect', `${host}:${port}`)), {
            code: 'ECONNREFUSED',
          })
          process.nextTick(() => this.destroy(error))
          return this
        }
      }
    }
    // 不能 `{ ...options }`：會把其他 getter 全讀一遍，原型上與 `#private` 的 getter 也會丟掉。
    // 釘死的值放在一個獨立的空 target 上，不拿原 options 當 target（#1420 R4 F8）：原 getter 可以在
    // 這次讀取裡把自己改成 non-configurable、non-writable 的 data property、值跟這次回傳的不同，
    // 這時 Proxy 的 get invariant 要求回 target 的實值，回釘死的值就同步 TypeError。空 target 上
    // 沒有任何 non-configurable 屬性，invariant 不會觸發。其他欄位仍以原 options 為 receiver 讀
    // （`#private` getter 的 this 必須是原物件），等 Node 真的要用時才照原樣讀。
    // Node 22.22 的 connect／lookupAndConnect 只用屬性讀取，沒有 spread 或 own-property 檢查。
    const stable = [
      new Proxy(
        {},
        {
          get: (_facade, key) =>
            Object.hasOwn(pinned, key) ? pinned[key] : Reflect.get(options, key),
          has: (_facade, key) => Object.hasOwn(pinned, key) || Reflect.has(options, key),
        }
      ),
      normalized[1],
    ]
    stable[NORMALIZED] = true
    return connect.call(this, stable)
  }

  const lookup = dns.lookup
  dns.lookup = function guardedLookup(hostname, ...rest) {
    if (isLoopbackHost(hostname)) return lookup.call(this, hostname, ...rest)
    const error = Object.assign(new Error(block('dns.lookup', String(hostname))), {
      code: 'ENOTFOUND',
      hostname,
    })
    const callback = rest.findLast((arg) => typeof arg === 'function')
    if (!callback) throw error
    process.nextTick(callback, error)
  }
  const lookupPromise = dns.promises.lookup
  dns.promises.lookup = async function guardedLookup(hostname, ...rest) {
    if (isLoopbackHost(hostname)) return lookupPromise.call(this, hostname, ...rest)
    throw Object.assign(new Error(block('dns.promises.lookup', String(hostname))), {
      code: 'ENOTFOUND',
      hostname,
    })
  }
  // 讓 `import { lookup } from 'node:dns'` 這種具名匯入也拿到包過的版本。
  syncBuiltinESMExports()

  const nativeFetch = globalThis.fetch
  if (typeof nativeFetch === 'function') {
    globalThis.fetch = function guardedFetch(input, ...rest) {
      let url = null
      try {
        url = new URL(typeof input === 'string' ? input : (input?.href ?? input?.url))
      } catch {
        // 相對網址等無效輸入交給原生 fetch，照原本的方式失敗。
      }
      if (url && /^https?:$/.test(url.protocol) && !isLoopbackHost(url.hostname)) {
        const cause = new Error(block('fetch', url.href))
        return Promise.reject(new TypeError('fetch failed', { cause }))
      }
      return nativeFetch(input, ...rest)
    }
  }
  return state
}

const enabled = process.env.VITEST_ALLOW_NETWORK !== '1'
// 同一個 process 只包一次：preload 已裝過時，setup 的 require 拿到的是同一份 state。
const state = enabled ? (globalThis[STATE] ?? install()) : null

/** 取走目前累積的違規：本 process 記憶體裡的，加上 child 寫進 log 的。 */
function takeViolations() {
  if (!state) return []
  const taken = state.violations.splice(0)
  const logFile = process.env.VITEST_NETWORK_GUARD_LOG
  if (logFile && logFile !== state.logFile) {
    // 先改名再讀：child 每次 append 都重新開路徑，改名之後寫的落在新檔，不會讀一半被清掉。
    const claimed = `${logFile}.${process.hrtime.bigint()}.taken`
    try {
      fs.renameSync(logFile, claimed)
    } catch (error) {
      if (error?.code === 'ENOENT') return taken
      throw error
    }
    const lines = fs.readFileSync(claimed, 'utf8').split('\n').filter(Boolean)
    fs.rmSync(claimed, { force: true })
    for (const line of lines) taken.push(JSON.parse(line))
  }
  return taken
}

/** @param {string} scope */
function assertNoViolations(scope) {
  const seen = takeViolations()
  if (seen.length === 0) return
  throw new Error(
    [
      `${MARK}: ${scope}連了 ${seen.length} 次非 loopback 網路。測試預設禁止對外連線：` +
        'stub 那條路徑或注入不打網路的 io；真的要測 live 才整輪設 VITEST_ALLOW_NETWORK=1。',
      ...seen.map(
        (v) =>
          `- ${v.kind} ${v.target}${v.pid === process.pid ? '' : `（child pid ${v.pid}）`}\n${v.stack}`
      ),
    ].join('\n')
  )
}

module.exports = { enabled, assertNoViolations }

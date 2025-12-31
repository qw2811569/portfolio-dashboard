# PD-13 離線單例診斷

2026-12-07 (Mon)，Asia/Taipei。持倉看板從 loopback 載入頁面後，HTML parser 請求 Google Fonts 的 CSS。Chromium 在離線命名空間拒絕該請求，原測試的 console 精確比對因此收到一筆額外錯誤。單獨載入同一個樣式表連結也能重現。圖片對照得到同一錯誤碼，表示錯誤碼本身無法辨認資源類型。

## 固定版本

- 實跑 commit `caa7535ec15103ea30ce30a51d47d35e39286c9b`，tree `10365fec7b238f5e73a1f8d1b40da18bb6ad275c`。從該 commit 匯出乾淨 checkout。
- 選原 spec 第 183 行的 Chromium 案例 `native lifecycle: rapid replacement, non-top unmount, removed trigger, invalid initial targets, delayed parent and cancelled stale retry`。每次只跑這一例，一個 worker，零 retry。
- 舊收據 `portfolio-dashboard-PD-8-lock-linux-base-head-030x-result.md` 記錄 `3a0b22b5a` 和 `6fd612692` 各 17 敗 1 過，未留下可定位請求的 trace。與舊 head 相比，本次的 `index.html`、原 spec、`package-lock.json`、`scripts/ci-dev-server.mjs` blob 相同，drawer npm script 相同。兩版的 `playwright.config.mjs` blob 不同。這次只在 PD-13 固定版執行。
- 既有 SSD `linux-test` guest，Linux aarch64、Node `v24.22.3`、npm `11.19.1`、Playwright `1.59.1`、Chromium revision `1217`，瀏覽器報 `147.0.7727.0`。測試程序用一般 UID 501，server、Playwright 與其啟動的 Chromium 都由同一隔離命名空間內的程序啟動。啟站前讀到僅 `lo`（`127.0.0.1/8`、`::1/128`），IPv4 與 IPv6 main routing table 皆空。套件從 PD-8 已備好的 npm 快取離線安裝。
- `npm ls --all --json` exit 0。完整環境清單留在該次 guest 任務目錄的 `dependencies.json`，SHA-256 `315069904f5bf6a49981911428c530901e27dda0fee5b0924f94e5de81ee0e14`。結束時原 dev-server stop 確認群組清空及 listener 消失。VM 保持開啟。

## 原斷言結果

先原樣執行，再於建立瀏覽器頁面時掛上旁聽。兩次均跑 1 例、失敗 1 例、exit 1。失敗都落在原 spec 的 `finish()` 第 640 行。

```text
expect(run.receipt.consoleErrors.map(diagnosticIdentity)).toEqual(expected)
expectedDiagnostics: []
consoleErrors: [{"text":"Failed to load resource: net::ERR_INTERNET_DISCONNECTED","args":[]}]
```

兩次從 assertion 到 `at finish` 的摘錄去 ANSI、將 checkout 絕對路徑縮為相對位置後，SHA-256 均為 `a7dba70b795b758dfd8bcc698ca27f84fba3ed6b28c3ff3c45364d2474cd908a`。原路由、fixture、斷言與 console 監聽照常執行。

## 請求與 console 時序

時間為觀察器收到事件的本機單調時鐘相對值。CDP 的失敗事件和 network log 以相同 requestId 對合。Playwright console 事件以網址及錯誤訊息對合，交付時間會早於 CDP `loadingFailed`，所以表內順序只表示收到事件的順序。網址收據省略 query 和 port。

| +ms  | 事件                        | 實測值                                                                                                                 |
| ---- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 13.4 | `Network.responseReceived`  | loopback `/portfolio/me/holdings` 文件 HTTP 200                                                                        |
| 16.6 | `Network.requestWillBeSent` | `2238.3`、`Stylesheet`、`https://fonts.googleapis.com/css2`，initiator `parser`，同一文件、`lineNumber=17`（從零起算） |
| 19.7 | Playwright console error    | 同一 CSS 網址與 `Failed to load resource: net::ERR_INTERNET_DISCONNECTED`                                              |
| 19.8 | `Network.loadingFailed`     | `2238.3`、`Stylesheet`、`net::ERR_INTERNET_DISCONNECTED`、`canceled=false`                                             |
| 19.9 | `Log.entryAdded`            | `network/error`、`networkRequestId=2238.3`、同一 CSS 網址與錯誤                                                        |

原始碼位置為 [`index.html`](../../index.html) 第 8–11 行的 `<link rel="stylesheet">`。瀏覽器 initiator 的行號指向 Vite 送出的文件。這筆失敗資源是字型服務的 CSS，證據指向樣式表這一層。

## 最小對照

同一次隔離執行中，用同一套 Chromium 在三個乾淨 context 各載入一頁。無 React、drawer 或 API。每頁的 loopback 文件均為 HTTP 200。

| 文件                                    | 實測                                                                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 只有固定版 `index.html` 原樣式表標籤    | request `2319.2`、`Stylesheet`、parser、`fonts.googleapis.com/css2`。`loadingFailed`、network log 和 Playwright console 均重現相同錯誤。 |
| 同一 HTML 外殼，沒有子資源              | 觀察器記錄文件 HTTP 200，觀察期間未記錄相同 console 錯誤。觀察器省略部分 loopback 子資源事件。                                           |
| 同一外殼，只有 `pd13.invalid/pixel.png` | request `2338.2`、`Image`、parser。三種旁聽同樣看到 `ERR_INTERNET_DISCONNECTED`。它直接反駁用錯誤碼推定字型。                            |

## 未證明

- 舊版 17 個失敗各自是哪個請求，其他案例是否也只有這一筆失敗。
- WOFF／WOFF2 請求、實際字型顯示、線上可用性與正式環境影響。
- 完整 drawer suite、完整 build 或任何修法。PD-12 的 ordinary dispatch 須另驗。

## 重跑

下列重跑步驟補上審查要求的網路檢查和對照判定。上方數字與事件取自原始實跑收據。

1. 在 PD-13 工作樹把下方三個程式區塊依檔名存到 `.tmp/pd-13/`。SSD guest 對工作樹是唯讀掛載。使用既有 PD-8 npm 快取和已安裝的 Chromium 1217，缺少時先補齊離線相依。
2. 從既有 `linux-test` guest 執行下方入口。它建立本票專用暫存，先在新 network namespace 開啟 loopback，再用原一般帳號驗查介面與路由，通過才啟站。腳本使用新 HOME，沒有從正式環境注入設定。
3. 看 `baseline.log` 與 `observed.log` 的原 assertion、各自的 `replay.json`，再比 `observed.log` 裡 `PD13` 開頭的 request、initiator、console、failure 和 network log。觀察器只啟用 CDP 的 Network 與 Log 事件及 Playwright console 旁聽。它僅輸出指定網址／路徑和必要錯誤欄位。
4. 看 `controls.log`。三個文件均須是 HTTP 200。樣式表及圖片各自須有 parser initiator、預期網址和類型，且同一 requestId 同時出現在 CDP 的請求、`loadingFailed` 及 network log。Playwright console 另以網址及訊息對合。空白頁須在觀察期間沒有這個錯誤的紀錄。腳本會驗這些條件。

```bash
source_root=/path/to/read-only-mounted-pd13-worktree
lab=$(mktemp -d "$HOME/work/pd13.XXXXXXXX")
sudo -n unshare --net --fork bash -euc '
  ip link set lo up
  exec runuser -u "$1" -- env -i PATH=/usr/local/bin:/usr/sbin:/usr/bin:/bin \
    bash "$2/.tmp/pd-13/guest.sh" "$2" "$3" "$4" "$5"
' _ "$(id -un)" "$source_root" "$lab" "$HOME/.npm-pd8" "$HOME/.cache/ms-playwright"
```

### `guest.sh`

```bash
#!/usr/bin/env bash
set -euo pipefail

source_root=$1
lab=$2
dependency_cache=$3
browser_cache=$4
sha=caa7535ec15103ea30ce30a51d47d35e39286c9b
case_title='native lifecycle: rapid replacement, non-top unmount, removed trigger, invalid initial targets, delayed parent and cancelled stale retry'
uid=$(id -u) || exit 1
[[ "$uid" -ne 0 ]] || exit 1
links=$(ip -o link show) || exit 1
[[ "$links" != *$'\n'* && "$links" =~ ^[0-9]+:\ lo:\  ]] || exit 1
ipv4_routes=$(ip -4 route show table main) || exit 1
ipv6_routes=$(ip -6 route show table main) || exit 1
[[ -z "$ipv4_routes" && -z "$ipv6_routes" ]] || exit 1
printf 'uid=%s namespace=%s\n' "$(id -u)" "$(readlink /proc/self/ns/net)"
ip -br address
printf 'IPv4/IPv6 main routes: both empty\n'

repo="$lab/checkout"
mkdir "$repo" "$lab/home" "$lab/temp"
cd "$repo"
git -c safe.directory='*' -C "$source_root" archive "$sha" | tar xf -
printf 'source=%s tree=%s\n' "$sha" "$(git -c safe.directory='*' -C "$source_root" rev-parse "$sha^{tree}")"
git hash-object -- index.html package-lock.json tests/e2e/drawerBackgroundInert.spec.mjs
cp "$source_root/.tmp/pd-13/observe.cjs" "$source_root/.tmp/pd-13/minimal.cjs" "$lab/"
cp -a "$dependency_cache/_cacache" "$lab/home/"
export HOME="$lab/home" TMPDIR="$lab/temp"
export npm_config_cache="$lab/home" npm_config_offline=true npm_config_audit=false npm_config_fund=false
export PLAYWRIGHT_BROWSERS_PATH="$browser_cache" PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
export GITHUB_RUN_ID="local-pd13-$$" GITHUB_RUN_ATTEMPT=1 GITHUB_JOB=pd13-offline
export CI=1 TZ=Asia/Taipei
printf 'Linux %s %s; Node %s; npm %s\n' "$(uname -s)" "$(uname -m)" "$(node -v)" "$(npm -v)"
npm ci --offline --ignore-scripts >"$lab/npm-ci.log" 2>&1 || {
  tail -20 "$lab/npm-ci.log" >&2
  exit 1
}
node -p '"Playwright " + require("playwright/package.json").version'
headless_shell="$PLAYWRIGHT_BROWSERS_PATH/chromium_headless_shell-1217/chrome-linux/headless_shell"
[[ -x "$headless_shell" ]]
printf 'Pinned browser chromium_headless_shell-1217\n'
npm ls --all --json >"$lab/dependencies.json"
printf 'Dependency manifest SHA-256 '
sha256sum "$lab/dependencies.json" | cut -d ' ' -f 1
node scripts/ci-dev-server.mjs start
trap 'START_OUTCOME=success node scripts/ci-dev-server.mjs stop' EXIT
export PORTFOLIO_BASE_URL="http://127.0.0.1:$(node -p 'require("./.tmp/vite-ci.state.json").port')"

for mode in baseline observed; do
  output="$lab/$mode"
  rc=0
  if [[ "$mode" == observed ]]; then
    PD13_OBSERVE=1 NODE_OPTIONS="--require=$lab/observe.cjs" npm run test:e2e:drawer-background-inert -- \
      --grep "$case_title" --output "$output" --workers=1 --retries=0 >"$lab/$mode.log" 2>&1 || rc=$?
  else
    npm run test:e2e:drawer-background-inert -- \
      --grep "$case_title" --output "$output" --workers=1 --retries=0 >"$lab/$mode.log" 2>&1 || rc=$?
  fi
  printf '%s Playwright exit=%s\n' "$mode" "$rc"
  awk '/^PD13 / || /Running 1 test|1 failed|Error: expect|toEqual\(expected\)|net::ERR_INTERNET_DISCONNECTED|finish \(/' "$lab/$mode.log" | sed -E 's@/[^ ]*/checkout/@checkout/@g'
  result=$(find "$output" -name replay.json -print -quit)
  if [[ $rc -ne 1 || ! -f "$result" ]]; then
    printf 'Original assertion did not yield the expected replay; inspect the task-local log.\n' >&2
    exit 1
  fi
  node - "$result" "$mode" <<'JS'
const fs = require('node:fs')
const replay = JSON.parse(fs.readFileSync(process.argv[2]))
const errors = replay.consoleErrors.map((entry) => {
  if (entry.text !== 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED' || entry.args.length !== 0)
    throw Error('Unexpected replay error')
  return entry
})
if (errors.length !== 1 || replay.expectedDiagnostics.length !== 0)
  throw Error('Unexpected replay error count')
console.log(JSON.stringify({
  run: process.argv[3], engine: replay.engine, expectedDiagnostics: replay.expectedDiagnostics,
  consoleErrors: errors,
}))
JS
done
node "$lab/minimal.cjs" | tee "$lab/controls.log"
node - "$lab/controls.log" <<'JS'
const fs = require('node:fs')
const rows = fs.readFileSync(process.argv[2], 'utf8').split('\n')
  .filter((line) => line.startsWith('PD13 ')).map((line) => JSON.parse(line.slice(5)))
const error = 'net::ERR_INTERNET_DISCONNECTED'
const message = 'Failed to load resource: ' + error
for (const label of ['/stylesheet', '/clean', '/image']) {
  const events = rows.filter((row) => row.label === label)
  const document = 'loopback' + label
  if (!events.some((row) => row.event === 'responseReceived' &&
    row.type === 'Document' && row.url === document && row.status === 200))
    throw Error('Missing HTTP 200 document: ' + label)
  if (label === '/clean') {
    if (events.some((row) => row.error === error || row.text === message))
      throw Error('Unexpected offline error in the empty document')
    continue
  }
  const [type, url] = label === '/stylesheet'
    ? ['Stylesheet', 'https://fonts.googleapis.com/css2']
    : ['Image', 'https://pd13.invalid/pixel.png']
  const request = events.find((row) => row.event === 'requestWillBeSent' &&
    row.type === type && row.url === url && row.initiator === 'parser' &&
    row.document === document && row.initiatorURL === document)
  if (!request?.requestId) throw Error('Missing parser request: ' + label)
  const matching = events.filter((row) => row.requestId === request.requestId && row.url === url)
  if (!matching.some((row) => row.event === 'loadingFailed' &&
    row.type === type && row.canceled === false && row.error === error))
    throw Error('Missing matching CDP failure: ' + label)
  if (!matching.some((row) => row.event === 'Log.entryAdded' &&
    row.source === 'network' && row.level === 'error' && row.text === message))
    throw Error('Missing matching CDP network log: ' + label)
  if (!events.some((row) => row.event === 'Playwright console' && row.url === url && row.text === message))
    throw Error('Missing matching Playwright console error: ' + label)
}
console.log('Offline stylesheet, empty document and image evidence checked')
JS
```

### `observe.cjs`

```js
const { chromium } = require(process.cwd() + '/node_modules/playwright')

function safeURL(value) {
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      url.hostname === 'fonts.googleapis.com' &&
      url.pathname === '/css2'
    )
      return 'https://fonts.googleapis.com/css2'
    if (url.protocol === 'https:' && url.hostname === 'fonts.gstatic.com')
      return 'https://fonts.gstatic.com/[path omitted]'
    if (url.href === 'https://pd13.invalid/pixel.png') return url.href
    if (url.protocol === 'http:' && url.hostname === '127.0.0.1') {
      const safe = /^\/(?:portfolio\/me\/holdings|stylesheet|clean|image)?$/
      return safe.test(url.pathname) ? 'loopback' + url.pathname : 'loopback/[path omitted]'
    }
    return '[other URL omitted]'
  } catch {
    return undefined
  }
}

async function observe(context, page, label) {
  const cdp = await context.newCDPSession(page)
  const requests = new Map()
  const started = process.hrtime.bigint()
  let seq = 0
  const emit = (event, fields) => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6
    console.log(
      'PD13 ' + JSON.stringify({ label, seq: ++seq, ms: +ms.toFixed(1), event, ...fields })
    )
  }
  cdp.on('Network.requestWillBeSent', ({ requestId, request, documentURL, type, initiator }) => {
    const url = safeURL(request.url)
    const row = { requestId, type, url, document: safeURL(documentURL), initiator: initiator.type }
    if (initiator.url) row.initiatorURL = safeURL(initiator.url)
    if (initiator.lineNumber !== undefined) row.line0 = initiator.lineNumber
    requests.set(requestId, row)
    if (!url?.startsWith('loopback/') || type === 'Document') emit('requestWillBeSent', row)
  })
  cdp.on('Network.responseReceived', ({ requestId, type, response }) => {
    const row = requests.get(requestId)
    if (type === 'Document' || (row && !row.url?.startsWith('loopback/')))
      emit('responseReceived', {
        requestId,
        type,
        url: safeURL(response.url),
        status: response.status,
      })
  })
  cdp.on('Network.loadingFailed', ({ requestId, type, errorText, canceled }) => {
    if (canceled && requests.get(requestId)?.url?.startsWith('loopback/')) return
    emit('loadingFailed', {
      requestId,
      type,
      url: requests.get(requestId)?.url,
      canceled,
      error: /^net::ERR_[A-Z_]+$/.test(errorText) ? errorText : '[omitted]',
    })
  })
  cdp.on('Log.entryAdded', ({ entry }) => {
    if (!entry.text.includes('net::ERR_INTERNET_DISCONNECTED')) return
    emit('Log.entryAdded', {
      requestId: entry.networkRequestId,
      source: entry.source,
      level: entry.level,
      url: safeURL(entry.url),
      text: 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED',
    })
  })
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      message.text() === 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED'
    )
      emit('Playwright console', { text: message.text(), url: safeURL(message.location().url) })
  })
  await cdp.send('Network.enable')
  await cdp.send('Log.enable')
  emit('observer attached', {})
}

if (process.env.PD13_OBSERVE === '1') {
  const launch = chromium.launch
  chromium.launch = async function (...launchArgs) {
    const browser = await launch.apply(this, launchArgs)
    console.log('PD13 Chromium ' + browser.version())
    const newContext = browser.newContext
    browser.newContext = async function (...contextArgs) {
      const context = await newContext.apply(this, contextArgs)
      const newPage = context.newPage
      context.newPage = async function (...pageArgs) {
        const page = await newPage.apply(this, pageArgs)
        await observe(context, page, 'original')
        return page
      }
      return context
    }
    return browser
  }
}

module.exports = { chromium, observe }
```

### `minimal.cjs`

```js
const { readFileSync } = require('node:fs')
const { createServer } = require('node:http')
const { chromium, observe } = require('./observe.cjs')

async function main() {
  const links = readFileSync('index.html', 'utf8').match(/<link\b[^>]*>/g)
  const stylesheet = links.find(
    (tag) => tag.includes('rel="stylesheet"') && tag.includes('fonts.googleapis.com/css2')
  )
  if (!stylesheet) throw Error('Expected stylesheet link in the pinned index.html')
  const pages = {
    '/stylesheet': stylesheet,
    '/clean': '',
    '/image': '<img src="https://pd13.invalid/pixel.png" alt="">',
  }
  const server = createServer(({ url }, res) => {
    res.writeHead(Object.hasOwn(pages, url) ? 200 : 204, { 'Content-Type': 'text/html' })
    res.end('<!doctype html><meta charset="utf-8">' + (pages[url] ?? ''))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const browser = await chromium.launch()
    try {
      for (const [route, type] of [
        ['/stylesheet', 'stylesheet'],
        ['/clean', null],
        ['/image', 'image'],
      ]) {
        const context = await browser.newContext()
        try {
          const page = await context.newPage()
          await observe(context, page, route)
          const port = server.address().port
          const base = 'http://127.0.0.1:' + port
          const failure = type
            ? page.waitForEvent('requestfailed', {
                predicate: (request) => request.resourceType() === type,
                timeout: 10000,
              })
            : null
          const [document, failed] = await Promise.all([page.goto(base + route), failure])
          if (document.status() !== 200) throw Error('Minimal document failed to load')
          if (type && failed.failure().errorText !== 'net::ERR_INTERNET_DISCONNECTED')
            throw Error('Unexpected failure code: ' + failed.failure().errorText)
        } finally {
          await context.close()
        }
      }
    } finally {
      await browser.close()
    }
  } finally {
    server.close()
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
```

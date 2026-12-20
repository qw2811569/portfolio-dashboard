# 本機預覽 3002：前景 server 與唯一 launchd 主管（PD-20）

**Status**: candidate（未安裝；正式啟用另由 HA 排窗口）
最後更新：2026-12-12（PD-31：同埠轉接 `/api`、只收 loopback 與 tailnet 來源；第 5 輪：範本只聽 127.0.0.1、loopback 免帳密要核對 Host、需登入回應 no-store）
**Scope**: Mac mini 上 `com.portfolio.local-server` 供應的靜態 `dist` 預覽（TCP 3002）與同埠 API 轉接

## 這份在解決什麼

舊作法：launchd 每 60 秒跑一次 `scripts/ensure-server.sh`，它 `nohup npx serve dist -l 3002 &` 背景啟動、
把 `$!` 寫進共用 `/tmp/local-server.pid`，`/` 不是 200 就憑那個 PID 送 TERM。腳本結束後，背景
`serve` 隨 job 的程序群組被收掉，所以 3002 每分鐘只短暫可用；pidfile 每輪換號，PID 重用時可能
誤殺無關程序（風險，未觀察到誤殺）。

新作法：

| 項目               | 舊                                                | 新                                                     |
| ------------------ | ------------------------------------------------- | ------------------------------------------------------ |
| 主管               | launchd 每 60 秒叫 watchdog                       | 同一 label，launchd 直接拉起**前景** server            |
| server             | `npx serve`（現場下載、版本不固定、遇占用會換埠） | `scripts/local-preview-server.mjs`，只用 Node 內建模組 |
| pidfile／kill      | 讀寫 `/tmp/local-server.pid`，必要時 `kill`       | 沒有 pidfile，不對任何程序送訊號                       |
| 重啟               | 腳本自己判斷、殺、重起                            | 只由 launchd：`KeepAlive`＋`ThrottleInterval 30`       |
| `ensure-server.sh` | 背景拉起＋殺舊 PID                                | 只檢查（預設）或 `--foreground` 檢查後 `exec` server   |

範本：`config/launchd/com.portfolio.local-server.plist.template`。

## socket 契約與使用者入口（不得改）

- **bind（PD-31 第 5 輪改）**：launchd 範本固定 `--host 127.0.0.1`，TCP 3002 只聽本機（維持 HA 2026-12-12 16:18
  的止血）。macOS `netstat -an -p tcp` 應只看到 `tcp4 … 127.0.0.1.3002 … LISTEN`，不得出現 `*.3002`／`tcp46`。
  原因：CD 回退到 PD-31 以前、沒有帳密能力的 release 時，同一份 plist 讓舊 server 也只聽本機（舊 server 接受
  `--host 127.0.0.1`），前端資產不會匿名外流。server 本身預設仍是 `::` 雙棧（PD-20 契約、測試照舊）；要讓 tailnet
  連得到須另經 HA 與本人同意（例如 Tailscale Serve 轉到 `127.0.0.1:3002`），不是改 `--host`。埠被占不換埠。
- **瀏覽器 origin**（見 `docs/SERVER_ACCESS_GUIDE.md`）：Mac mini 用 `http://127.0.0.1:3002`；
  遠端 MacBook 經 Tailscale 用原 MagicDNS 名或原 tailnet IPv4 的 `:3002`（PD-31 第 5 輪起須等 HA 與本人另開入口，
  目前連不上）。不換成 `localhost`、新名或
  5173。兩端瀏覽器狀態各自獨立，不讀、不搬、不合併 localStorage。`::`／`0.0.0.0` 是 bind，不是 URL。
- **wildcard 不是公開授權**：不新增 LAN／WAN 使用者，不加轉發、Funnel、DNS、路由、ACL 或防火牆例外。
  PD-31 起程式在請求層只收 loopback 與 tailnet 來源（見下節），區網來源一律 403。
- **靜態檔**：GET/HEAD；無目錄清單；`.` 開頭的路徑段（點檔、`..`）、反斜線、NUL 一律 404；
  檔案 realpath 必須在 dist 內，根外 symlink 404。`/api/*`、`/healthz` 只在開了轉接時存在（見下節）。

## PD-31：同埠 API 轉接與來源限制（HA 2026-12-12 裁 A2）

為什麼：頁面一開就打 `POST /api/session/bootstrap`，舊 3002 只供靜態檔，回 405，畫面停在「登入驗證暫時失敗」。
API（`127.0.0.1:3000`）預期前面有一層代理先驗帳密，再用 `X-JCV-Authenticated-User`、`X-JCV-Proxy-Secret` 告訴它是誰。
LAN 上的 Apache（`~/.config/jcv/portfolio-dashboard/apache/httpd.conf`）就是這層；PD-31 讓 3002 自己做同一件事。

| 項目               | 行為                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 來源限制（永遠開） | 依 TCP 來源位址的網段判斷（不是驗證 tailnet 成員身分）：只收 loopback（127/8、::1）與 Tailscale 網段（100.64.0.0/10、fd7a:115c:a1e0::/48）；其餘來源仍能建立 TCP 連線，但一律收到 403，不驗帳密、不轉接。判斷在請求層。server 預設 `::`，launchd 範本固定 `127.0.0.1`                                                                                                                                                                                                                                                      |
| 開轉接的條件       | 同時設 htpasswd 與代理密鑰檔：launchd 範本用環境變數 `PD_PREVIEW_HTPASSWD_FILE`、`PD_PREVIEW_PROXY_SECRET_FILE`（選用 `PD_PREVIEW_API_UPSTREAM`），手動執行也可用同義參數 `--htpasswd`、`--proxy-secret-file`、`--api-upstream`。只設一個 → 拒啟 78；都不設 → 沒有 API，而且**只供 loopback**（tailnet 連靜態資產也 403，因為沒有帳密就無從驗明來源；`sourcePolicy: "loopback-only"`）。範本不用參數的原因：CD 回退到 PD-31 以前的 release 時，舊 server 會拒絕不認得的參數（3002 起不來），但會忽略環境變數（退回純靜態） |
| 要帳密的請求       | `/api/*` 與 `/healthz`：一律。靜態頁：tailnet 來源要（瀏覽器一開頁就跳登入框，之後同源請求自動帶上）；loopback 來源且 `Host` 是 `127.0.0.1`／`[::1]`／`localhost`（可帶本埠）才不要（本機 `verify`、CD healthcheck 照舊），其他 `Host`（例如外部網站把網域解析到 127.0.0.1 的 DNS rebinding、經 Tailscale Serve 進來的請求）一律要帳密，沒開轉接時 403                                                                                                                                                                     |
| 帳密錯或沒帶       | 401 + `WWW-Authenticate: Basic realm="jcv dashboard"`，**不轉接**。觸發 PD-32 限流時回 429                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 轉接前             | 刪掉用戶端自帶的 `x-jcv-authenticated-user`、`x-jcv-proxy-secret`（大小寫與底線變體都算）、`authorization`、`x-forwarded-*`、`forwarded`、`x-real-ip` 與 hop-by-hop header，再寫入通過的帳號與密鑰；本文邊界（`Content-Length`／chunked）由轉接層重建；proxy 路徑只收 origin-form、不含 `#` 的 target，否則 400                                                                                                                                                                                                            |
| 快取               | 驗過帳密才拿到的回應（tailnet 的首頁與資產、所有轉接回應）一律 `Cache-Control: no-store`，上游的快取標頭不往下傳；401／403 也是 no-store。本機免帳密的靜態檔維持 PD-20 標頭                                                                                                                                                                                                                                                                                                                                                |
| 回應               | 只有登入 claim cookie `pf_auth_claim` 的 Set-Cookie 拿掉 `Secure`（正式環境 `JCV_COOKIE_SECURE=1`，http 來源設的 Secure cookie 瀏覽器會丟掉，登入就失效；tailnet 傳輸由 WireGuard 加密）；其他 cookie 原樣轉回                                                                                                                                                                                                                                                                                                             |
| 上游               | 只收 `http://127.0.0.1:<port>` 或 `http://[::1]:<port>`，預設 `http://127.0.0.1:3000`；指回自己拒啟；走專屬直連 agent，不受 `NODE_USE_ENV_PROXY`／`HTTP_PROXY` 影響；錯誤訊息不印原值                                                                                                                                                                                                                                                                                                                                      |
| 帳密檔             | htpasswd，支援 `$apr1$`（Apache 預設）與 `{SHA}`；bcrypt、明文等拒啟——遇到就停下回報 HA，不自行重建帳密（帳密先不改）                                                                                                                                                                                                                                                                                                                                                                                                      |
| 密鑰檔             | 沿用 Apache 的 `RequestHeader set X-JCV-Proxy-Secret "…"`（恰好一行），或單行純密鑰                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 檔案要求           | 絕對路徑、一般檔、群組與其他人不可寫；啟動時讀一次，內容不進日誌；改密碼或換密鑰要重啟 job                                                                                                                                                                                                                                                                                                                                                                                                                                 |

安裝前檢查（只印帳號數、雜湊種類與上游，不印帳號名、雜湊、密鑰或檔案路徑；失敗時 exit 78，錯誤訊息只講是哪個檔、哪一行，不帶路徑）：

```
node <root>/scripts/local-preview-server.mjs check-auth --htpasswd <htpasswd> --proxy-secret-file <proxy-secret.conf> --api-upstream http://127.0.0.1:3000
```

`listening` 日誌多兩欄：`sourcePolicy`（開轉接 `"loopback+tailnet"`、沒開 `"loopback-only"`）、`apiProxy`（同上內容；沒開轉接時為 `null`）。

## PD-32：`podcast` 帳號與登入限流

- HA 安裝卡在 Web launchd job 的 `EnvironmentVariables` 加選填的 `PD_PREVIEW_LOGIN_FILE`。它必須指向設密碼程式寫入的同一個檔案，亦即服務帳號家目錄下 `~/.config/jcv/portfolio-dashboard/login-podcast.json`。填展開 `~` 後的**完整絕對路徑**。相對路徑會讓服務拒絕啟動，尚未建立的絕對路徑仍可啟動。`plists` 換版會保留這個值。排練時使用隔離的測試 HOME 與對應路徑。
- 設了變數後，`podcast` 從這個檔驗證。檔案不存在、格式不符、無法讀取或權限超出 `0600`，該帳號回 `401`，日誌只記原因。其他帳號繼續用 htpasswd。省略變數就沿用 htpasswd 驗所有帳號。
- API 的 `JCV_ALLOWED_USERS` 由 HA 安裝卡加入 `podcast:<owner>`，`<owner>` 填正式 API 的既有擁有人識別。驗證成功時，3002 會把 `podcast` 作為代理使用者交給 API。
- 設定兩站的共用密碼時，走安裝卡提供的單次輸入入口。release 已包含這支工具，可用 `/usr/bin/python3 -I -B` 直接執行 `current/scripts/set-login-password.py`。若只維護持倉看板，使用服務帳號，在 `current` 目錄執行下列 `bash` 指令。按 Enter 送出一行，密碼只走 stdin，請勿放在命令列參數、環境變數或命令歷史。

```bash
(
  terminal_mode=$(stty -g </dev/tty) || exit 1
  trap 'stty "$terminal_mode" </dev/tty' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  stty -echo </dev/tty || exit 1
  printf '%s\n' '請輸入密碼後按 Enter' >&2
  /usr/bin/python3 -I -B scripts/set-login-password.py --user podcast </dev/tty
)
```

寫入成功時 stdout 只有 `OK`。密碼需 4–256 個字元且不含控制字元。程式原子換檔，檔案權限 `0600`，內容為單行 JSON。`salt` 是 16 bytes 的 Base64，`hash` 是 PBKDF2-SHA256 跑 210000 次後輸出的 32 bytes Base64。

```text
{"user":"podcast","alg":"pbkdf2-sha256","iterations":210000,"salt":"<base64>","hash":"<base64>"}
```

只換密碼時服務可繼續運作。每次驗證 `podcast` 都重新開檔核對權限及檔案身分。成功的 Authorization 摘要最多快取 5 分鐘、64 筆，已計次的失敗摘要在同一桶且檔案版本相同時直接回 `401`。原子換檔即使保留舊的 mtime，也會讓兩種驗證結果失效。失敗計次仍按原 15 分鐘視窗到期。

`listening` 的 `podcastLoginEnabled` 只回報是否配置此登入方式，開啟時為 `true`，包含密碼檔待建立的情況。手動用 `check-auth --probe-auth-file` 驗 `podcast` 時，帶入與 Web job 相同的 `PD_PREVIEW_LOGIN_FILE`。既有換版流程的 probe 沿用 htpasswd 備援帳號。

所有需要 Basic 帳密的路徑共用限流。依實際 TCP 來源 IP 及是否符合本機 Host 條件分開計數。本機條件沿用 loopback 來源搭配 `127.0.0.1`、`[::1]` 或 `localhost` 的 Host，IPv4 和對應的 IPv4-mapped IPv6 視為同一來源。現行 3002 只聽 `127.0.0.1`，所有經 Tailscale Serve 進來的請求共用一個計數，等同共用全域額度。本機 Host 的請求有獨立額度。`X-Forwarded-For`、`Tailscale-User-*` 等標頭不參與分桶。

同一桶在過去 15 分鐘內只計一次相同 Authorization 的 SHA-256 摘要。第 5 組不同的 Authorization 驗證失敗後封鎖 15 分鐘，後續請求回 `429` 和 `Retry-After`，封鎖期間跳過驗證。未帶 Authorization 的 `401` 不計次。成功登入後，先前的失敗仍保留到原視窗屆滿。計數只存記憶體，最多 4096 桶，滿時移除最久沒有新增失敗的桶，重啟會清空。

## server 行為

```
node scripts/local-preview-server.mjs serve --root <dist> [--port 3002]
node scripts/local-preview-server.mjs verify --root <dist> --url <base> [--url <base>…] [--asset <path>…]
```

啟動順序：設定檢查（埠合法；HTTP `/` 依與供檔、`verify` 同一條規則可取得根內一般檔 `index.html`）→ 對本機位址
（127.0.0.1、::1 與每張介面的非 link-local IPv4／IPv6）各連一次：**任一位址已有人接 → 拒啟**；loopback 連不上且不是
ECONNREFUSED → 拒啟；額外介面位址暫時連不上（例如 IPv6 仍在 DAD）→ 只記診斷、不擋啟動 → listen `::`（`exclusive`）→
**自我探測**：同一批位址逐一連進來比對來源埠，loopback 必須由本實例接到，**任一位址連到別的實例 → 拒啟**，額外位址連不上
只記診斷 → 印一行 JSON `listening`（pid、node 版本、dist realpath、`index.html` SHA-256、host、family、`selfProbe`＝確認歸屬
本實例的位址、`probeUnreachable`＝bind 後仍連不上而未驗的位址、`preBindUnknown`＝bind 前一度連不上的位址，僅供診斷）。之後只在前景供應，直到 SIGTERM／SIGINT（優雅關閉，exit 0）。

這擋住多數較特定位址的既有 listener（macOS／BSD 上同 UID 程序若只綁例如 tailnet IPv4 的 3002，`::` 仍可能 bind 成功），
但不是 listener 表核對：略過的 link-local 與當下連不上的位址不在程式保證內，由安裝步驟的 `lsof` 與遠端驗收把關（見殘餘風險）。

| exit | 意義                                               | launchd 下的效果                                                                                      |
| ---- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 0    | 收到 SIGTERM／SIGINT 正常關閉                      | `bootout` 時不再起；若只是被 TERM 而 job 仍載入，`KeepAlive` 會再起（受 30 秒啟動節流）               |
| 78   | 拒啟：埠被占、dist／index 缺、參數錯、自我探測失敗 | 由 `KeepAlive` 再起，啟動頻率受 30 秒節流限制；不換埠、不碰占用者，每次都在 err log 留 `refused` 原因 |
| 1    | 其他執行期錯誤                                     | 同上                                                                                                  |

`ThrottleInterval` 在 launchd.plist(5) 定義為「限制啟動頻率」，不是退出後固定等待；實際恢復時間待隔離 launchd 驗證。

供檔以 fd 讀取：最後一段 `O_NOFOLLOW`、`O_NONBLOCK`（被換成 FIFO 也不會卡住 open，fstat 非一般檔即 404），
開檔後重新 realpath，必須仍是同一路徑、仍在根內且 lstat 的 dev/ino 等於已開檔案，否則 404。殘餘風險：父目錄在
開檔與重新 realpath 之間被換走再換回（連續兩次競態），仍可能讀到被換入的內容；程式只能在前提被破壞時盡量拒絕，
所以下方把「服務期間 dist 不可原地替換」列為 HA 前提。

`--host` 只接受 `::`、`127.0.0.1`、`::1`；正式範本自 PD-31 第 5 輪固定 `127.0.0.1`。`verify` 只取位元組比 SHA-256，
不執行應用 JS、不讀瀏覽器狀態。

`ensure-server.sh`（無參數）只檢查 `http://127.0.0.1:3002/` 的位元組是否等於 `dist/index.html`；不符就 exit 1
並提示本頁，**不拉起、不終止任何程序**。`--foreground` 檢查 dist 後 `exec` server，給手動前景使用；
同時有 launchd 主管在跑時它會因埠被占 exit 78。

## ha-pending 每小時唯讀檢查

**ha-pending 排程必須與 pd-api 使用同一個 macOS 使用者帳號。** pd-api 的 LaunchAgent label 為 `local.jcv.pd-api`。遷移時，`deploy/cd/pd-migrate.py plists` 會改寫該使用者的 `~/Library/LaunchAgents/local.jcv.pd-api.plist`，產生指向 `current` 的設定。預設排程會從執行帳號的家目錄尋找這份 plist。若因帳號不同或檔案缺失而找不到，持倉、事件與觀察股三項都會回報 `read_error`。

從 `/` 執行 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node /Volumes/JCV-Projects/runtime/portfolio-dashboard/current/scripts/prod-check.mjs`。預設讀同一個 `portfolio-dashboard/` 下的 `data/`、`logs/` 與 `data/server-health/latest.md`。stdout 只有一份 JSON。exit 0 表示檢查完成，請看各項 `status`（優先順序為 `read_error`、`empty`、`stale`、`log_error`、`ok`），非 0 表示檢查失敗。

- 本機服務探測用匿名 GET，各限 2 秒，不跟隨轉址。頁面沿用 3000 `/healthz` 的結果，再查各頁錯誤。3002 `/` 回 200 或 401 代表網頁服務有回應。空白或缺少錯誤紀錄本身不告警。
- 正式排程使用預設資料目錄，不另設 `DEPLOY_ENV_DIR`。`prod-check` 以非同步 `plutil` 一次擷取上述 plist 的全部 `EnvironmentVariables`，只傳給讀取子程序。這些值不會出現在報告、錯誤訊息或 log。plist 必須提供絕對路徑的 `DEPLOY_ENV_DIR` 和 `STORAGE_LOCAL_DATA_DIR`。只有缺少 `HOME` 時才補用執行帳號的家目錄。
- 持倉、事件與觀察股另用禁止檔案寫入的 Node 子程序讀取 API store，整批限 10 秒。若 plist 的 `NODE_OPTIONS` 要求開放檔案寫入，檢查會拒絕啟動子程序。子程序先用 `loadDotEnvLocal` 載入 `${DEPLOY_ENV_DIR}/.env.local`，保留 plist 的非空設定，再匯入 store，可能依設定讀遠端。任何一個組合讀不到、缺設定、格式錯誤或逾時，該項為 `read_error`，`detail` 只給錯誤類別。其他項目各自判定。
- 保留 `jcv.prod-check/v1`、原有欄位與 exit 語意。新增的 `read_error` 對寫死狀態清單的讀取端可能是破壞性變更。ha-pending 排程只有在 `status === 'ok'` 時才能判定該項正常。遇到 `read_error`、未知值或缺少 `status` 都要告警。
- 三項讀取成功時只在 item 加選填的 `reads` 陣列，舊讀者可忽略這個欄位。列內 `latest` 是台北日期，`count` 是筆數，`sha256` 是讀回物件以 `JSON.stringify` 序列化後的 SHA-256 前 12 碼。item 的 `latest` 取列中最新日。持倉與觀察股依啟用組合順序各一列，省略組合識別。持倉計有效快照日期數，只讀最新一份。觀察股計去重後檔數。事件讀每日事件快照一列，計事件數。這些讀取無法驗證登入後的路由或畫面，事件日曆另用 `/api/event-calendar`。
- `page-holdings` 和 `page-events` 的 `ok` 只涵蓋每日持倉快照、每日自動事件快照的讀取及原有服務與紀錄檢查。即時持倉和手動事件分別使用 `portfolioHoldingsStore` 和 `portfolioEventsStore`，兩者均未探測。快照新鮮度另看 `portfolio-snapshots` 和 `daily-events`。
- 新組合尚無快照、追蹤清單缺少更新日期，也會讓該項回報 `read_error`。這代表無法產生完整摘要，不能直接判定憑證失效。日期有效且清單為空時可回報 0 檔。看板與多組合總覽仍只檢查 API 健康和相關錯誤紀錄，不沿用持倉快照的讀取結果。
- 測試以暫存 HOME、`sandbox-exec` 禁網並封鎖正式目錄，指定合成的 `DEPLOY_ENV_DIR`、`STORAGE_LOCAL_DATA_DIR` 與 `--data-dir <資料目錄> --log-dir <紀錄目錄> --now <ISO時間>`，健康報告在資料目錄內的 `server-health/latest.md`。
- 排程路徑的隔離測試要移除 `DEPLOY_ENV_DIR`，以 `PD_PROD_CHECK_API_PLIST` 指向合成 plist，`PD_PROD_CHECK_DEFAULT_DATA_DIR` 指向測試預設資料目錄，兩者皆用絕對路徑。正式排程禁止設定這兩個測試變數。比對資料目錄時忽略路徑尾端斜線。兩個必要目錄鍵任一缺漏或非絕對路徑就回報 `read_error`。自訂資料目錄若與預設路徑不同，必須提供 `DEPLOY_ENV_DIR`。明確指定 `DEPLOY_ENV_DIR` 時不讀 plist。
- 日期以台北時間計，排除未來日期。日快取取五類各自最新日中最早的一天。期限依 `scripts/cron/schedule.mjs` 的時刻與上限加 15 分鐘，大盤驗證加 10 分鐘。TDCC 按需更新，沒有固定週六期限。資料日或更新日距今超過 14 天判為 `stale`，缺任一日期則為 `empty`。`podcast-snapshot` 固定標示「歸 Podcast」。
- 只讀最近七天修改過的 log。有時間戳的事件按七天篩選。無時間戳的 API 紀錄若整檔早於 `/healthz.startedAt` 就略過，否則從首次出現或換 PID 的 `(node:PID)` 標記起算。這是估計值，首次警告若出現在執行中途，可能少算先前錯誤。重啟後若沒有新標記且檔案繼續寫入，可能計入上次錯誤。

## HA 安裝／切換（施工者不執行）

前提（任一未滿足就不切換）：

- HA 讀回的實際啟用根（例如目前的 D）、該根已含本版 `scripts/local-preview-server.mjs`、已 build 的 `dist`、
  固定 node 絕對路徑；網路受眾已確認。
- **服務期間 dist 不可原地替換**：`__DIST_ROOT__` 指向的目錄在 job 執行中不覆寫、不 rebuild、不換父目錄或 symlink；
  只有該帳號能寫。換版＝另建新 dist 目錄並核雜湊 → 改 plist 指向它 → 依本節停舊起新；舊目錄保留到回退窗口結束。
- **安全回退入口已就緒**：HA 已核准一個沒有共用 PID 訊號路徑的回退入口，並已有隔離演練收據證明
  「停舊、起新、停新、退舊」每次換側只有一個主管、原載入／disabled 狀態恢復、旁觀程序存活，且重登（重建 GUI domain）後
  只載入預期的一側。沒有這份收據就不進第 4 步；
  第 5 步「停在卸載」只是演練以外的保底，不取代此前提。

**兩個共用判準**（第 3、4、6 步都用同一套；任一查詢失敗或結果不完整 → 停止，不起新版、不恢復舊側）：

- **lsof**：`lsof -nP -iTCP:3002 -sTCP:LISTEN; echo "lsof_exit=$?"`。lsof 沒有符合項目時 exit 1、無輸出：**輸出空白且
  `lsof_exit=1` 才算空**；exit 0 時逐筆讀 PID；其他 exit、有錯誤訊息或懷疑看不到他人程序時改以 `sudo lsof …` 重查。
- **netstat**：先把完整輸出存檔並確認成功，再篩選，不用一條管線吞掉錯誤：
  `ns=$(mktemp); netstat -an -p tcp > "$ns"; echo "netstat_exit=$?"`，**`netstat_exit=0` 且檔案非空才繼續**，然後
  `awk '$6=="LISTEN" && $4 ~ /[.]3002$/' "$ns"`（只算本地埠 3002 的 LISTEN，不算 ESTABLISHED 等連線）。

**生效 plist 的位置**：launchd 在登入時會重新載入 `~/Library/LaunchAgents/` 裡的 plist。切換、中止與回退都要同時處理
「目前 GUI domain 的載入狀態」與「磁碟上的生效 plist」，否則下次登入可能載回另一側（例如仍會讀共用 pidfile 的舊 job）。
以下以 `~/Library/LaunchAgents/com.portfolio.local-server.plist`（下稱生效路徑）為準；若第 1 步讀回的實際路徑不同，以實際路徑代入。

1. **封存舊側**（全部只讀）：生效路徑的實際檔案、bytes 與 SHA-256（`launchctl print gui/<uid>/com.portfolio.local-server`
   顯示的 `path` 須與它相同）；載入狀態；**另以 `launchctl print-disabled gui/<uid>` 讀回該 label 的持久 disabled 值**
   （`print` 不等於持久狀態）；現行 dist 的 `index.html` 與具名 asset 雜湊；`/tmp/local-server.pid` 的內容；
   預定使用的 node：`<__NODE_BIN__> --version`。把舊 plist 複製到 LaunchAgents 以外的封存位置。
2. **產生新 plist**：替換 `__NODE_BIN__`、`__RUNTIME_ROOT__`、`__DIST_ROOT__`、`__LOG_DIR__`（私有目錄，不用共用
   `/tmp`），以及 PD-31 的 `__HTPASSWD_FILE__`、`__PROXY_SECRET_FILE__`（絕對路徑）、`__API_PORT__`（見上節；先跑 `check-auth` exit 0）；
   `plutil -lint` 通過。必須是 `--host 127.0.0.1`，不得加 `StartInterval`、`AbandonProcessGroup`。`__NODE_BIN__` 的
   `--version` 須是 HA 核定的版本（本 PR 測試用 v24.13.1）。先放在 LaunchAgents 以外的暫存位置。
3. **停舊**（前提中的安全回退入口與隔離演練收據已就緒，第 1 步封存已完成，才可進行）：`bootout` 舊 job（舊 serve 先停），
   **把生效路徑的舊 plist 移出 LaunchAgents**（已封存），確認生效路徑不存在，然後：
   - lsof 判準為空，netstat 判準篩選後無輸出。
   - 任一不為空或查詢失敗 → 不起新版；身分不明的 listener → 停止回報，不手殺。這一步也補 server 不保證的情況：只綁某個
     link-local 或當下連不上的位址的同埠 listener（見殘餘風險）。
4. **起新**：把新 plist 放到生效路徑，`bootstrap gui/<uid> <生效路徑>`；`launchctl print` 的 `path` 須等於生效路徑。
   **以下任一不符 → 中止切換，照第 5 步處理**：
   - err log 出現 `listening` 行（持續 `refused` 即不符）：pid＝`launchctl print` 的 pid、root＝預期 dist、`indexSha256` 相符、
     `host: 127.0.0.1`、`family: IPv4`、`node` 欄位＝第 1 步讀回的 `--version`；`selfProbe` 為 `["127.0.0.1"]`。
     `preBindUnknown`（bind 前一度連不上、之後已確認歸屬）只作診斷，不構成中止。
   - lsof 判準剛好一筆且 PID＝新 PID；netstat 判準篩選後剛好一列，且為 `tcp4 … 127.0.0.1.3002 … LISTEN`。
   - `node <root>/scripts/local-preview-server.mjs verify --root <dist> --url http://127.0.0.1:3002 --asset <具名 asset>` exit 0。
   - 遠端無法取檔：從遠端 MacBook 對原 Tailscale 名、原 tailnet IPv4 與區網位址的 `:3002` 都必須連不上
     （`curl -sS -m 5 -o /dev/null -w '%{http_code}\n' <url>/` 印 `000`、`Connection refused`）；回任何 HTTP 狀態碼都中止。本機 `curl -sS -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3002/api/session/bootstrap` 應回 401（回 405＝轉接沒開）。不在瀏覽器開啟、不執行應用 JS、不讀或改 localStorage、不觸發業務。
   - 至少三個完整 60 秒槽每秒取樣：同一 pid＋啟動時間、無 `stopping`／重啟、HTML 與 asset 均 200 且雜湊吻合。
5. **中止／回退（預設：停在卸載）**：`bootout` 新 job，**把新 plist 移出生效路徑**（確認生效路徑不存在，下次登入不會自動載入任一側）
   → 確認新 job 已卸載、它的 PID 已不在、lsof 判準不再列出該 PID → **停在服務卸載狀態**，預覽暫停。若此時 3002 仍有其他
   listener（第三方）：保留現況、回報，不手殺，也**不恢復舊服務**，直到埠清空且符合前提中已演練的安全回退條件。
   不直接把封存的舊 plist 放回生效路徑或 bootstrap：舊 job 每 60 秒都會讀共用 `/tmp/local-server.pid`，`kill -0` 成功就送 TERM；
   新 server 不寫這個檔，所以檔內仍是切換前的舊 PID。回退當下核對一次身分擋不住之後的 PID 重用，舊路徑本身沒有安全的回退形態。
6. **恢復舊服務**：只走前提中已演練的回退入口，且 lsof、netstat 判準都確認 3002 已無任何 listener。直接把原 plist 放回生效路徑或
   bootstrap 等於接受上述誤殺風險，不是本 runbook 的步驟；不手殺、不刪檔過關。退回的是已知間歇服務，不宣稱恢復常駐。
7. **重登驗證**：切換完成（或停在卸載）後，在 HA 窗口內登出再登入一次（或依已演練方式重建 GUI domain），確認只載入預期的一側
   （或兩側都未載入），並重跑第 4 步的 lsof、netstat 判準。這一步屬已演練回退入口的隔離演練範圍；未演練前不宣稱跨登入狀態正確。

## 殘餘風險（HA 裁決列入）

| 位置                                                                                     | 風險                                                                                                                                                                                                                                                                                                                                   | 現況與條件                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 已提交的測試 `tests/scripts/local-preview-server.test.mjs`（隔離門 `isolationProblems`） | 只核對本端：唯一非 lo 介面是 veth、對端在指名 netns、無預設路由。對端 netns 若另接可轉送的 LAN，或本端多一張沒有位址的介面，仍可能被判為隔離並開 wildcard 測試站                                                                                                                                                                       | 隔離段只在 harness 帶入本次 netns 變數時啟用；只在丟棄式隔離 VM 內跑。共享宿主不設這些變數，該段不執行                                                |
| 未提交的 evidence harness（`evidence/` 下，不進 repo）                                   | 清理邊角：netns 撞名時的清理對象、預設環境變數可略過私有 `/tmp`、可能對已回收 PID 重送訊號                                                                                                                                                                                                                                             | 只在丟棄式 Lima VM `lima-pd20` 內執行；收據未顯示誤殺                                                                                                 |
| server `scripts/local-preview-server.mjs`（啟動探測）                                    | 程式逐位址連線探測 127.0.0.1、::1 與各介面非 link-local 位址：已有人接或被別的實例接走即拒啟（Linux 隔離收據含「只綁隔離介面 IPv4 的 occupier → 78」負件）。**不涵蓋**：略過的 link-local、當下連不上而只記 `probeUnreachable` 的額外位址；沒有獨立的 listener 表核對；macOS 上同 UID 單一位址 listener 與 `::` 並存的情境未實機驗證   | HA 決定不在 server 加 listener 表或子程序；由安裝第 3 步（起新前 lsof／netstat LISTEN 為空）與第 4 步（剛好一筆且為新 PID、遠端驗收）把關，不符即中止 |
| server `scripts/local-preview-server.mjs`（PD-31 來源限制）                              | 只看 TCP 來源位址。100.64.0.0/10 是電信級 NAT 段；區網裝置偽造 100.x 來源時，回程封包依路由走 Tailscale 介面，TCP 握手完成不了，但這是依賴 macOS 路由表與 Tailscale 行為的推論，未實機驗證                                                                                                                                             | 帳密仍是第二道門；HA 安裝後從區網位址實測應回 403                                                                                                     |
| server `scripts/local-preview-server.mjs`（PD-31 帳密與 session）                        | Basic 帳密在 http 上傳，靠 tailnet 的 WireGuard 加密；`pf_auth_claim` 去掉 Secure 後，同一主機名其他埠的 http 服務也收得到它。持倉授權看的是 cookie 內的簽名 claim，不是當下的 Basic 帳號：同一瀏覽器換 Basic 帳號時，舊 claim 在下一次 bootstrap（每次載入頁面都會跑）之前仍有效——與 LAN Apache 相同，要綁定得改 `api/`，不在本票範圍 | 只有 tailnet 成員連得到；HttpOnly、SameSite=Lax 保留                                                                                                  |
| PD-32 Tailscale Serve 登入限流                                                           | 經 Serve 進來的 TCP 來源都是 `127.0.0.1`，共用一個計數。任一 tailnet 裝置在 15 分鐘內送出 5 組不同的錯誤帳密，會讓本人和 `podcast` 的遠端登入一起被鎖 15 分鐘。                                                                                                                                                                        | 助理 t12 裁定接受，已回報 HA。遠端入口限 tailnet 成員，目前單一使用者。                                                                               |
| PD-32 本機 Host 登入限流                                                                 | loopback 來源搭配本機 Host（`127.0.0.1`／`localhost`，雙棧時也包含 `[::1]`）有獨立的計數。                                                                                                                                                                                                                                             | 本機登入與 CD 健康檢查不受 Serve 額度用盡影響。                                                                                                       |
| server `scripts/local-preview-server.mjs`（`readServedFile`）                            | 父目錄在開檔與重新 realpath 之間被換走再換回（連續兩次競態），可能讀到被換入的內容                                                                                                                                                                                                                                                     | 前提「服務期間 dist 不可原地替換」，HA 換版時照做                                                                                                     |

## 已驗與未驗

| 層                                                                                                                                                                                                                                | 狀態                                                                                                                            | 證據                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| 靜態路徑規則、拒啟、埠占用不換埠、假 200／錯檔、selfProbe 防冒充、ensure-server 不讀 pidfile／不 kill（含加回舊邏輯的突變對照）、範本內容                                                                                         | 已驗（共享宿主只開 loopback 非 3002，本機與隔離 VM 實跑）；同 head 的 GitHub 完整 CI 另見 PR                                    | `tests/scripts/local-preview-server.test.mjs`                         |
| `::` 雙棧單一 socket（`v6only:0`）、IPv4／IPv6 × loopback／非 loopback 隔離介面、同一實例跨三個完整 60 秒槽、SIGTERM 無孤兒、loopback-only／IPv4-only／IPv6-only／既有 listener 負件                                              | 已驗（Linux VM 內兩個無預設路由的 netns）                                                                                       | 同檔 `PD20_ISOLATED_NET=1` 段（隔離前置不過就整段不 bind）與 PR Proof |
| macOS launchd 實際行為（KeepAlive 節流、bootout 不再起、程序群組收尾）、macOS `tcp46` 實況、前提中的安全回退入口與其隔離演練                                                                                                      | **未驗**，等 HA 窗口                                                                                                            | —                                                                     |
| 遠端 MacBook 經 Tailscale 端到端、現行 LAN／Internet 可達性                                                                                                                                                                       | **未驗**，等 HA                                                                                                                 | —                                                                     |
| PD-31 轉接：沒帶／錯帳密 401 且不轉接、偽造代理 header 被覆蓋、帳密對才轉接、非 tailnet 來源 403、loopback 靜態頁與 verify 不變、Secure 拿掉、上游掛掉 502；apr1 與 openssl／htpasswd 同結果                                      | 已驗（loopback 隨機埠＋假 API stub，sandbox-exec 擋 3000／3002 與正式設定目錄；四個突變對照都會變紅）                           | `tests/scripts/local-preview-server-proxy.test.mjs`、PR Proof         |
| PD-31 真 socket 來源分類（100.x 來源 401→帳密後 200、10.x 來源 403）、headless Chromium 跳登入框→bootstrap→存 cookie（無 Secure）→持倉同步 200、他人組合 403、清 cookie 後 401；後端是 `NODE_ENV=production` 的真 API             | 已驗（丟棄式 Linux VM 內無預設路由的 netns；假帳密、暫時 HOME／資料夾／埠）                                                     | PR #13 Verification                                                   |
| PD-31 第 5 輪：loopback 來源＋非本機 Host 要帳密／沒開轉接時 403、需登入回應 no-store、`check-auth --probe-auth-file`、範本只聽 127.0.0.1；`pd-migrate` reload／restore 的只聽本機與經 3002 驗收、CD healthcheck 的 bootstrap 401 | 已驗（loopback 隨機埠＋假 stub，sandbox-exec 擋 3000／3002；丟棄式 Linux VM 內重跑隔離網路與真 API＋瀏覽器；PR #13 內文附輸出） |
| PD-31 正式 htpasswd 雜湊種類與 proxy-secret.conf 格式能被解析、mac-mini 上 Tailscale 介面的真實來源、MacBook 瀏覽器持倉頁                                                                                                         | **未驗**（施工者不讀正式憑證、不碰正式機）；HA 安裝前跑 `check-auth`，安裝後用 MacBook 瀏覽器實測                               | —                                                                     |

`curl 127.0.0.1:3002` 成功只證明 IPv4 loopback 有人回 200；`lsof` 印 `IPv6` 只證明 socket 家族是 IPv6，
兩者都不證明 IPv4 也被同一 socket 收、不證明非 loopback 介面可達，更不證明 MacBook 可用。

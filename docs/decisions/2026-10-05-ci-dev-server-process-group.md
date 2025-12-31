# verify-local 的 dev server 用自己的程序群組起停，停完要確認清空（#35）

- **日期**：2026-10-05(Mon)
- **狀態**：Proposed（設計 R1–R8 Claude／Codex；Codex R8 原文：「設計鎖定，可以開實作。」「剩餘設計保留：無。」）。實作複審 Codex R10 8／8／8 退回期限沒約束每一步、錯誤覆蓋、探測沒收乾淨、fixture 負控被 continue-on-error 洗綠與 janitor 範圍；R11 修了 signal／late-clear 的期限、錯誤保留、探測收乾淨、fixture 與 janitor（helper `80ba3969`，Linux fixture r4 六格＋verdict 符合預期，run 37257287596）。Codex R12 9／9／9 仍退回兩項：**期限後仍開始新的 I/O、單筆同步讀取沒有上界**（R10-F1 未閉合）與 **readiness 逾時才回的 2xx 被當 ready**（R12-F2），並要求對帳 R5 的「ENOENT 並重掃」。R13 改法見 §2、§3；Codex R14 9.5／9.5／9 退回「入口檢查後隔一個 microtask 才開讀取、沒再查」（R14-F1）與測試用全程序 socket 數做前後比較、選測時不一致（R14-F2），R15 已修；Codex R16 接受 R14-F1／F2 閉合（correctness 9.5／regression 10／coverage 10），只剩這份 decision 的文字（R16-D1），R16b 已改，待 R17。
- **PD-42 修訂（2026-11-24）**：port 從固定 3002 改成每個 job 一個，readiness 加 listener 歸屬判定，網址改由步驟輸出 `url` 傳遞。起因與界線見 §5；§1、§4 的 3002 是當時的歷史見證，不改。
- **討論全文**：`.tmp/ci-dev-server-cleanup/discussion.md` R1–R8（本機，不進 git）。追蹤：`.tmp/followups-2026-09-30.md` #35。
- **相關**：[2026-10-04-ci-step-budgets](2026-10-04-ci-step-budgets.md) §2.8（`SHELL_EXCEPTIONS`）。runner 在取消時的另一個殘留源（job 結束清理只列一次名單）是 B3 的題目，不在這裡。

## 1. 問題

舊的 start 用 `npm run dev > log &` 加 `echo $! > .tmp/vite-ci.pid`，`$!` 是 **npm** 的 pid；佔 3002 的 vite（與 esbuild）是它的子孫。舊的 stop `kill "$(cat .tmp/vite-ci.pid)" || true` 只殺 npm：隔離 fixture run 37198367155 在 stop 之後 `witness: port 3002 STILL SERVING`，job 結束時才由 runner 收掉。stop 印 success、server 還在聽——步驟名稱說的事沒做到。runner 的 job-tail sweep 是一次性名單，不是可以依賴的清理。

## 2. 契約（`scripts/ci-dev-server.mjs`）

1. **start**：先刪舊 state（刪不掉就不啟動）；向核心要一個 loopback port（bind 0 後放掉）；產生本次 nonce；`spawn('npm', ['run', 'dev', '--', '--port', port], { detached: true, stdio: ['ignore', log, log], env: { ...env, CI_DEV_SERVER_OWNER: nonce, INTERNAL_API_ORIGIN, PORT } })`，`unref()`。detached 讓子程序自己 `setsid()`：child pid＝新 session＝新群組號，不繼承 controlling terminal。當場讀 `/proc/<pid>/stat` 與 `environ`：pgrp＝sid＝pid、不是 helper 自己的群組、environ 精確含本次 nonce；記下 starttime。state（pgid、port、starttime、nonce、run_id、run_attempt、job）以暫存檔＋fsync＋rename 原子發布，**在 readiness 之前**。readiness：30 秒內，同 port 的每個 LISTEN socket 都屬於本群組（探測前後各核對一次）**而且** `GET http://127.0.0.1:<port>/` 回 2xx → 寫步驟輸出 `url`、exit 0；有 listener 但不屬於本群組 → 當場紅、不探測；ready 前 child 退出、或逾時 → exit 1（state 已發布，交 `always()` 的 stop）。30 秒從 spawn 成功算起，涵蓋核對的讀取、發布與 readiness；核對的每一筆 `/proc` 讀取照 §2「每一筆 I/O 的期限」。每次探測：開始前沒有剩餘時間就不再探測；探測有自己的**絕對時限**＝min(1 秒, 剩餘時間)（HTTP 的 `timeout` 選項只是 socket 閒置 timeout，server 持續送一點點 header 就不會觸發——Codex R12-F2 用 31 秒的 header drip 反證），結束一律收掉 timer、response、request；探測返回後先看 child 是否退出（退出優先），再看是否已到期限——**到期限後才回的 2xx 不算 ready**。
2. **start 失敗時的回滾**（state 發布前就失敗）：只有辨識得出「這次 spawn」（pgrp＝sid＝pid、environ 精確含本次 nonce、已讀到的 starttime 相同）才對 `-pid` 送 SIGTERM；5 秒 monotonic 期限（從回滾開始）約束每一筆 I/O（§2「每一筆 I/O 的期限」）：stat 完成時已到期限就不再讀 environ、辨識做完已到期限就不送 signal、觀察的每一筆照 §2「每一筆 I/O 的期限」、睡眠只睡到剩餘時間。收據誠實寫「已觀察清空」「cleanup 未證實」，TERM 的非 ESRCH 錯誤在每一種結局都保留（含觀察失敗時）。start 一律 exit 1。
3. **stop**（`START_OUTCOME` 由 step env 帶入 `steps.dev-server-start.outcome`）：
   - `skipped` → 本輪未啟動，exit 0，不讀舊 state、不送 signal。
   - 沒有可用 state、state 壞掉、或 run／attempt／job 不是本 job → 紅，不猜目標。
   - 群組空且 listener 空 → 不送 signal、成功；群組空但有 listener → 不依 port 殺，只輪詢到期限。
   - 群組非空：leader（pid＝pgid）在 → starttime 相同且 pgrp＝sid＝pgid；leader 不在 → 每個成員 pgrp＝sid＝pgid、environ 精確含本次 nonce 與本 job 的 `GITHUB_RUN_ID`／`GITHUB_RUN_ATTEMPT`／`GITHUB_JOB`。**全部必要條件同時成立**才放行，任一不符或讀不到 → 紅、不送 signal。
   - 放行就對 `-pgid` 送 SIGTERM；ESRCH 交給觀察；其他 error 固定紅，之後觀察清空也不洗綠。
   - 10 秒判定期限（從 stop 入口算）約束每一筆 I/O（§2「每一筆 I/O 的期限」）：讀 state、群組掃描的 readdir 與每個 pid 的 stat、ownership 的 leader stat 與每個成員的 environ、listener 的 tcp 與 tcp6 各自是一筆；核對做完已到期限就不送 signal；睡眠只睡到剩餘時間。signal 錯誤與觀察錯誤都進收據。每一筆都在期限內完成的觀察看到：群組沒有任何程序（**含 zombie**）、本 network namespace 的 `/proc/net/tcp`＋`tcp6` 沒有任何 socket LISTEN 本 job 的 port → 成功；否則紅。`/proc` 讀取或解析失敗 → 紅。`stat` 從最後一個 `)` 之後切欄位。
   - 掃描中單一 pid 消失（ENOENT）是退出 race：掃完這一輪（同一輪其他 pid 的讀取／解析錯誤照樣紅，不被重掃蓋掉），從 readdir 重掃；最多掃 3 次，最後一次仍有 race 就用它（消失的 pid 已不在，不算成員）。這是 R5「視為退出 race 並重掃」的有限版本，不是原子快照。
4. **每一筆 I/O 的期限**（`within`；R8「讀取或等待不得無界」、Codex R12 §1）：`/proc` 與 state 的讀取走非同步 fs（libuv threadpool）。每一筆：開始前沒有剩餘時間（`剩餘 ≤ 0`，恰好到期限也算）就不做——入口檢查到真的呼叫讀取之間隔一個 microtask，所以**呼叫前再查一次**，timer 已響也不開（Codex R14-F1）；進行中跟剩餘時間賽跑，期限到了就**不再等它**；完成時（成功或失敗）已到期限 → 這筆結果作廢、原因寫進收據。所以：入口與呼叫前檢查已到期、或 timer 已響，就不呼叫讀取；進行中到期限不再等，完成時已到期限結果作廢。判定與回報受 event loop 排程影響，不構成硬即時保證（§3）；檢查到 syscall 之間仍可能被 OS 搶占，這是既定界線。
5. **#34 接線**：兩步各是單一 node 指令；YAML `if` 不動；`SHELL_EXCEPTIONS` 兩筆歸零、表是空的；兩步的宣告 sha256 重算；gate 測試保留「塞回 `&`／`kill … || true`，宣告同改仍紅」的反控。

## 3. 界線

- 只在 Linux（`/proc`）跑。核對到送 signal 之間有 TOCTOU；nonce 防的是「原群組完全消失後號碼被重用」與同 job 其他啟動的誤認，不是惡意程序的安全邊界。後代若自己另開 session，不在這個群組裡，清理的 claim 只到「目標群組＋LISTEN 本 job 的 port」。
- 期限是判定期限，不是硬即時保證：event loop 排程會晚幾毫秒。被放棄的讀取還留在 threadpool 裡，而 Node 結束時會 join threadpool 等它回來——實測 state 是沒人寫的 FIFO 時，判定 10 秒就印出來，`process.exit` 卻停在 `uv_thread_join`。所以收據寫完時若還有「期限到時已不再等、到現在仍沒回來」的 I/O，helper 就用 SIGTERM 結束自己（exit 143）；這種情況判定一定是紅（timer 響＝期限已到）。期限那一刻剛好在路上、之後馬上回來的讀取不算（fixture r5 的 term-ignore 格原本因此以 143 結束，r6 起回到 1），其他情況照常以 exit code 結束。kernel 裡不可中斷（D state）的等待會讓程序的最後拆除晚於這個時間，那一段只有 step 原生 2 分鐘 timeout 這個 backstop。
- start 的本機檔案操作（刪舊 state、開 log、發布 state 的 write／fsync／rename）是 runner 自己磁碟上的同步操作，不受 30 秒約束；backstop 同上。helper 被 SIGKILL、state 尚未發布的窗口，always-stop 沒有接手依據。
- runner 在取消或中斷時的清理是 B3 的題目；這裡只保證正常與 `always()` 路徑上的 stop 不再假綠。

## 4. 見證

- **單元**（`tests/scripts/ci-dev-server.test.js`，注入 `/proc`／kill／時鐘／spawn）：判定表每一列，含 leader starttime 衝突、nonce／attempt／sid 不符、environ 讀不到、ESRCH 綠、EPERM 後清空仍紅、zombie、tcp6、`/proc/net/tcp` 讀不到、回滾辨識失敗不送 signal、spawn 失敗、ready 前退出、readiness 逾時。
- **R13 期限掃描**：stop 正常路徑的 10 筆 I/O、回滾的 5 筆、start 核對的 3 筆，逐筆讓它恰好在期限（10000／5000／30000 ms）與期限後 1 ms 完成 → 之後不再開始任何 I/O、期限後不送 signal、紅；同一筆在期限前 1 ms 完成 → 綠（證明掃描不是一律紅）。讀取永遠不回來（state、掃描中的 stat、leader stat、成員 environ、觀察時的 tcp6、回滾的 environ）→ timer 排的是當時剩餘時間、期限到就不再等。readiness：探測在 29999／30000／30001 ms 回 2xx → 0／1／1；睡過頭到期限不再探測，每次探測的時限不超過剩餘時間。真 HTTP：server 持續送 header 不送完 → probe 照 300 ms 絕對時限回 false；成功與逾時兩條路都收掉自己的 timer 與 socket。真 timer＋真 FIFO：期限一到就不再等。**CLI 從程序外**：state 是 FIFO → 約 10 秒印出原因、程序以 SIGTERM 自行結束；對照（skipped、沒有 state）以 exit 0／1 正常結束。ENOENT 重掃：一次 race 重掃一次、持續 race 最多 3 次、同輪 EACCES 照樣丟錯、重掃的 readdir 也受期限約束。mutation 收據 `.tmp/ci-dev-server-cleanup/i35-r13-mut.json`（本機）。
- **R15（Codex R14 退回後）**：`within` 呼叫讀取前再查一次期限、timer 已響不開、fn 沒開不算卡住；四支窄反控（入口剩 1 ms 呼叫時到期限、對照、timer 先響、入口恰好到期限不排 timer）。HTTP 測試改看本測試自己的 server 連線與 timer handle（不用全程序 socket 數），選那四支原碼與 M20 各連跑三次都 4/4。mutation（`.tmp/ci-dev-server-cleanup/i35-r15-mut.{py,json,log}`，在 `4069699e` 上）29 顆、28 KILLED、M20（不拆 response）存活——Node 20 `ClientRequest.destroy` 會 `res._dump()` 再 `socket.destroy()`，判等價，只限這一顆。上面 R13 那段是歷史全批收據，最新 helper 的整批 mutation 以這一段為準；Linux fixture 沿用 r6（helper `df01d5c5`），R15 只改 microtask 內的檢查順序與測試隔離。
- **Linux 隔離 fixture**（GitHub-hosted、`ci-fixture/dev-server-r{1,2,3,4}` 分支、不進 main；外部觀察只用 ps／ss／/proc／curl，在 job-tail sweep 與 janitor 之前取證；群組目標來自 helper 的 state，所以是外部觀察、不是目標也獨立於 helper）：
  - r1（run 37244409707）抓到真 bug：`/proc/net/tcp6` 的表頭是 `remote_address`（tcp 是 `rem_address`），stop 以「表頭不對」紅；單元測試的假 tcp6 原本用 tcp 的表頭，所以沒抓到——已修，單元測試改用核心的真字串並補反例。
  - r2（run 37244601721）、r3（run 37244749305，每格印 helper sha256 收據，與 `5f80f35b` 相同）：六格程序行為都對，**但負控那三格用了 `continue-on-error`，step conclusion 與 job 仍是 success——負控被洗綠**（Codex R10-F4），舊版 janitor 用 `pkill -P` 收了沒記下身分的子程序、skipped 的 janitor 只看 cmdline（F5）。
  - **r4（run 37257287596，helper `80ba3969`，收據 blob／sha256 對得上）**：負控不再 `continue-on-error`，所有觀察 `always()`，verdict job 核對每格 job 結論。舊 start＋舊 stop：stop success、之後 3002 仍 200（重現殘留），janitor 只收觀察時記下 pid＋出生時間的 vite 與 esbuild；新 helper＋真 npm→Vite→esbuild：stop 前群組 4 個含 esbuild（assert ≥1）、stop 後群組 0、LISTEN 0；TERM-ignore：stop 步驟與 job 都 failure、外部仍活／仍聽，janitor 在觀察之後；readiness 逾時：start 步驟與 job 都 failure、state 已發布、always 的 stop 清空；ready 前退出（dev 1 秒後 exit 3，只驗 state 已發布之後的退出分支，立即退出的回滾路徑由單元測試管）：start 步驟與 job 都 failure、stop 不送 signal、群組 0；start 被跳過：合法舊 state 不被讀、對方仍活，janitor 反控「同 pid、同 cmdline、出生時間不同」不殺。verdict：六格結論全對。
  - **r5（run 37264130980，helper `443cf12b`）**：r4 六格＋第 7 格 stuck-state-read（state 換成沒人寫的 FIFO；stop 外包一層量 wall time 與 rc，觀察結論寫進 job outputs，verdict 核 rc＝143 與觀察 ok）。七格結論全對，但 term-ignore 的 stop 以 143 結束——期限那一刻剛好在路上的讀取被算成卡住，`df01d5c5` 改成只算到它回來為止。
  - **r6（run 37264966845，helper `df01d5c5`，七格 RECEIPT 的 blob／sha256 都對得上）**：new-clean 真 npm→Vite→esbuild 群組 4 個含 esbuild、stop 後群組 0／LISTEN 0（非同步 fs 讀真 `/proc` 可用）；term-ignore stop 回到 exit 1；stuck-state-read 印出「讀 state 等到判定期限還沒完成」、exit 143、外部量 10040 ms、結束後沒有 helper 程序；其他五格與 r4 相同。verdict 九項全對。

## 5. PD-42 修訂：每個 job 一個 port（2026-11-24）

**起因**：2026-11-20 同一台主機的兩個 runner 同時跑 verify-local。第二個 job 的 Vite 因 3002 被佔而結束，readiness 卻收到第一個 job 的 2xx 而回報 ready；第一個 job stop 之後，第二個 job 的 e2e 就 `ERR_CONNECTION_REFUSED`（run 44582367486），main 因此被自動回退（#1790）。

1. **port 由 start 決定**：核心挑的 loopback port 只有一個來源，記在 state；`npm run dev` 自己不帶 `--port`（本機直接跑仍是 `vite.config.js` 的 3002），stop 只看 state 的 port。
2. **歸屬先於 HTTP**：`/proc/net/tcp`＋`tcp6` 裡同 port 的每個 LISTEN inode 都要出現在本群組成員的 `/proc/<pid>/fd`。少一個就紅——「有人回 2xx」不是證據。
3. **網址走步驟輸出**：ready 才寫 `GITHUB_OUTPUT` 的 `url`，用到 server 的四個步驟（a11y、HPI、chips verdict、build）在 ci.yml 各自宣告 env。不用 `GITHUB_ENV`（[2026-10-04-ci-step-budgets](2026-10-04-ci-step-budgets.md) §2.8）。輸出是空的就落到 `http://dev-server-url.invalid`（RFC 2606 保證解析不到）：spec 的預設值是 3002 或正式機，空字串會退回那裡。
4. **界線**：bind 0 放掉到 Vite 綁上之間有空窗；別人搶走就紅（Vite strictPort 退出，或歸屬不符），不重試。port 來自核心的臨時 port 區間，所以 stop 端也有對稱的空窗：Vite 退出後、stop 觀察完之前，別人的 bind 0 可能拿到同一個 port，stop 會紅（方向安全、機率很低；固定 3002 不在那個區間，以前沒有這件事）。evidence-witness 不用 dev server，不給網址。
5. **見證**：`tests/scripts/ci-dev-server.test.js` 的 PD-42 組——真 socket 的雙 job 與「port 上是別人的 200」、混聽（同 port 另有別組 IPv4／IPv6 listener）、探測中換手、四步 env 接線、鏈上 npm 指令與 e2e 檔沒有寫死 3002。

# 派工容量門檻（#1078）

所有 `scripts/launch-*.sh` provider 入口在啟動前呼叫 `launch-preflight.sh` 的共用容量檢查；Cloud helper 與 Bridge HTTP 入口直接執行時也要檢查。這是本機派工前檢查，沒有預留容量，不能保證執行中不滿碟，也不驗遠端／Cloud worker 的磁碟。

- `GC_MIN_GB` 預設 **10 GiB**（名稱沿用 issue；1 GiB = 1024³ bytes），低於才拒送，等於放行。只接受最多六位整數與六位小數的十進位正數。
- `GC_FAKE_AVAIL_GB` 供拒送測試，只能壓低真實 `df` 可用量，不能放大；仍執行 `df`，失敗就拒送。
- 檢查 repo 與 `.tmp`、physical cwd、`${TMPDIR:-/tmp}`、HOME、CODEX_HOME、CLAUDE_CONFIG_DIR、XDG_CACHE_HOME，以及有設定的 CODEX_LAST_MESSAGE、CODEX_CLOUD_LEDGER、identity execution/workspace roots、activity 輸出。Cloud 額外檢查預設 ledger 路徑。不存在的輸出量最近現存祖先；既存 symlink 由 `df -Pk` 跟隨，懸空 symlink 拒送。
- 每個路徑各量所在 filesystem，不把不同 filesystem 的剩餘量相加。`df` 失敗、空輸出或欄位無法驗證，一律非零退出，provider 不啟動。Gemini 與 remote loader 後重驗載入後的設定。
- 10 GiB 是保守保留值：開發機量測根碟約 61.8 GiB 可用，共用 node_modules 約 0.49 GiB、此工作樹約 0.093 GiB；現存三份最大 Codex session 合計約 127 MiB。這些是本機檔案量測，不能當成每次派工的固定上限。完整 static 的 filesystem 高低水位與本輪輸出測量留在任務交接，後續依工作量調整門檻。

拒送訊息會列出可用 GiB、門檻與 `npm run sandbox:gc` 建議。先跑 dry-run 檢查候選，再依既有 GC 規則回收；GC exit 0 不代表容量足夠，應重跑原派工入口。此 gate 不自動刪除任何沙箱。Qwen 保留程式受相同 gate 保護，仍維持停用。

程序外驗收：`bash scripts/launch-preflight-disk.test.sh`（已接 `npm run test:launcher-smoke`）。隔離 repo／HOME／PATH，stub provider、curl、ssh 記錄 argv；低空間與 df 失敗須無紀錄，足夠空間須到達預期 argv。測試亦移除容量比較，在同一低空間 oracle 觀察失敗與 provider 被呼叫。只會修改 fixture，沒有派出真模型或連線遠端。

deny-read 的 shell routing 與直接 `launcher-deny-read.py run` 共用 Python `run` 內的容量閘：完成 argv／manifest／deny 路徑及環境驗證後，透過 Bash subprocess source `launch-preflight.sh` 並呼叫唯一的 `launch_preflight_dispatch_disk`，通過才允許 provider version probe 與 executor。除了共用已知路徑，也量測 manifest 的 execution root 與 deny state root；驗證階段可能已建立 state 目錄，容量閘不保證這些前置寫入。其他 provider 仍在 deny-intent 拒絕，不會先量磁碟。`dispatch-supervise.sh` 呼叫的 Python `preflight` 只驗證、不啟動 provider，因此不加容量閘；實際派工仍由 `run` 把關。

`scripts/test-launcher-deny-disk.py` 已接上述 shell suite，以 source-copy seams 替換 profile／qualification 與 privileged executor，保留實際 argv／manifest／路徑驗證及 `run`，由外部程序檢查 fake provider marker、probe marker、exit code 與 stderr。這證明容量接線，不代表 native deny sandbox 或真 provider 已重新驗收。`SOURCES` 仍對來源內容動態綁 SHA256；修改來源會使舊 qualification 不符，須循原流程重新驗證，不能手改既有證據。

驗收收據至少記錄：commit SHA、入口與模式、命令／退出碼、外部 argv witness、mutation 結果、實測 filesystem／峰值／取樣間隔。caller 在啟動 launcher **之前**建立的 shell redirect、任務自行選擇的任意輸出位置，以及 provider 自行設定的新儲存路徑不受此已知路徑清單保證。

launcher smoke 只在 `launch-preflight-disk` 的獨立沙箱補齊 deny witness 的非 `scripts/` 輸入：以 Python AST 讀取複製後 `launcher-deny-read.py` 的 literal `SOURCES`（不 import／執行），逐檔複製宣告的來源，目前為三個 `config/launcher-deny-read*.json`。不複製整個 `config/`，其他 launcher 測試仍只有各自的 `scripts/` 副本。缺檔、非法路徑、`.env*` 或 symlink（含父目錄）一律使該項測試失敗，沒有 skip；runner 的隔離回歸測試涵蓋上述正負件。

## 結構治理（#1517，B1／B2／B3）

執行 `npm run check:launcher-disk-wiring`（已接 `verify:local:static`）。checker 預設掃 **cwd** 的 Git tracked source，可用 `node scripts/check-launcher-disk-wiring.mjs --root ROOT` 指定另一個 repo；不以 checker 自己的路徑當掃描 root。JSON 收據列出入口、定義／量測份數、具名例外及不在保證範圍的項目。未 tracked 的新檔須先納入 Git，才會進入保證範圍。

- **B1**：掃 tracked `scripts/**/*.sh`，包含測試 shell 的可執行部分；忽略整行註解與 heredoc 資料。採保守政策：只允許 `launch-preflight.sh` 的 `launch_preflight_require_disk` 內一處直接 `df` 命令及一份該函式定義。其他直接 `df` 即使只是診斷也拒絕，避免猜測任意變數名稱／門檻資料流；canonical 檔本身不排除，貼入改名第二份也拒絕。這是有限語法的結構檢查，不是完整 shell parser 或任意程式語意證明。
- **B2**：入口由 tracked source 推導：所有 `scripts/launch-*.sh`，加上直接含 provider 呼叫（Codex exec／cloud、Claude --print、Gemini -m）或 source deny-intent／compose-agent-brief 的 shell。現行 8 個入口各有固定 gate 行與逐檔 **完整 prelude** 宣告，連 source 順序、設定值都要一致；新增入口無宣告即紅。子殼、背景、`|| true`、`; true`、註解或只留字樣不算接線。內容規則採保守候選搜尋，字串內出現命令也可能要求人工核對，不能以命名為 helper 就略過。`LAUNCHER_TESTS` 只供辨識已登記的 launch smoke tests，沒有拿測試清單當 provider 清單；新 `launch-*.test.sh` 未登記也拒絕。
- **B3**：在共用 `require_disk` 完成數值格式／正數驗證後、第一次 `df` 之前警告。`GC_MIN_GB < 10` 使用 awk 數值比較；`10`、`10.0`、`010`、`10.000000` 不警告，`9.999999` 警告。固定前綴為 `launch-preflight WARNING lowered-disk-threshold:`，與參數錯誤區分。每次 dispatch chain 的最外層 launcher **stderr 恰一行**；重複路徑量測、載入設定後重檢、Cloud exec／remote helper 不重印。內部 `_launch_preflight_warning_pid` 僅承認本程序／直接 parent 的警告收據，沿 chain 傳遞，新獨立啟動重置。它只控制警告次數，完全不略過容量檢查。原預設 10 後經 loader 降低時，下一次重檢才印第一次警告；拒送前也會印。不要手動設定這個內部變數。

具名例外（固定檔案 SHA256，任何 bytes 變動都須重新核對宣告，不能自行擴大）：

| 檔案                                  | 理由與剩餘界線                                                                                                                                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/launch-preflight.sh`         | source-only 共用 helper，不是派工入口；B1 仍逐份計算內部實作。                                                                                                                                                                     |
| `scripts/lib/launcher-deny-intent.sh` | deny routing 會 exec 下列 Python 路徑，由 Python `run` 接共用容量閘；連路由本身一起 pin，避免例外擴大。                                                                                                                            |
| `scripts/launcher-deny-read.py`       | **已接共用容量閘**：shell deny routing 與直接 Python `run` 在 provider probe／executor 之前檢查；非 shell 入口維持具名 SHA256 宣告，不冒充 B2 的 shell prelude。native sandbox／receipt 邊界未改；qualification 仍須符合當前來源。 |

以下量測明確**不在保證範圍**，不能把 B1 PASS 當成全 repo 只有一份磁碟邏輯：

- 非 shell：`scripts/server-health-report.mjs`、`scripts/mac-disk-watch.py`、`scripts/ci-hosted-fallback.mjs`、`scripts/worktree-new.mjs:151-157`、`sandbox-gc.mjs:464`。
- `scripts/` 以外：`deploy/actions-runner/job-completed-cleanup.sh:42`。
- 間接／混淆命令、`eval`、其他量測 API、動態生成與未 tracked 檔案、transitive source 的任意副作用、執行時可達性，不由此文字／宣告檢查證明。註解、heredoc 解析也只涵蓋本 checker 明列的常見寫法，不保證所有 Bash 語法。
- 無預留容量、遠端容量與原有 caller redirect 等限制維持本頁前述界線。

私有 fixture 測試：`npx vitest run tests/scripts/check-launcher-disk-wiring.test.mjs tests/scripts/check-hooks-wired.test.js`。B3 行數、數值邊界與各路由的程序外 witness 放在 `scripts/launch-preflight-disk.test.sh`，只經既有 launcher smoke runner 跑，不在 Vitest 重跑整支 shell suite。

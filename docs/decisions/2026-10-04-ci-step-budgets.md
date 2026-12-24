# verify-local 每一步有自己的時間預算（#34）

- **日期**：2026-10-04(Sun)
- **狀態**：Proposed（實作複審 R6 8／7／6 退回 F1–F5；R8–R16 各 8／8／8 退回 F6–F15、觀察器 O1–O6 與 charter 補件；已補，fallback 判準換模型；R20 9／9／9 退回 F17 固定測試位置與 §2.8 有限契約文字，已補，待 R22 複審）——設計 R1–R4 Claude／Codex 雙方同意走 P0（Codex R4 原文：「明文：同意修正版 P0；不同意未修正的 R3 P0 草案直接 GO。」），實作待複審，隔離 fixture 與真 CI 收據未齊前沒有 GO。
- **上游**：[2026-07-31-incident-fix-needs-end-to-end-witness](2026-07-31-incident-fix-needs-end-to-end-witness.md)（鐵律 16：同一 class 第二次穿過修法＝換模型）、[2026-07-21-go-environment-faithful-evidence](2026-07-21-go-environment-faithful-evidence.md)（鐵律 8：static → replay → mutate）。
- **討論全文**：`.tmp/ci-time-budget/discussion.md` R1–R4（本機，不進 git）。

## 1. 問題

verify-local 原本只有一個 job 上限。2026-07-28 run 30369617237 撞 30 分，#902（`8b6e39249`）調成 50，註解寫「A timeout is a backstop, not a budget …… Revisit once live CI shows the post-fix VM curve」。2026-10-04 同一個上限被撞兩次：

| run         | head           | 結果                                                                               | 越線點                     |
| ----------- | -------------- | ---------------------------------------------------------------------------------- | -------------------------- |
| 37175991563 | #18 `c41cb7c1` | `cancelled`，annotation `The job has exceeded the maximum execution time of 50m0s` | 每一步都 success，加總越線 |
| 37178653738 | #18 `e276d8e1` | 同上                                                                               | build 跑到 529 秒被取消    |

最近 10 個綠 run 的 verify-local 是 2641–2731 秒（50 分的 88–92%）。單一上限把所有步驟的成長加在一起，越線時只知道「整個 job 太久」，而且任何一支 PR 多幾分鐘測試都會撞線。

## 2. 契約（P0：單一 job、原生 step timeout）

1. **每一步有 id 與原生 timeout**：`timeout-minutes: ${{ fromJSON(env.BUDGET_<ID>_MIN) }}`，`<ID>` 是步驟 id 換成大寫底線。官方 Context availability：`jobs.<job_id>.steps.timeout-minutes` 可用 `env`，`jobs.<job_id>.timeout-minutes` 不行，所以 job 上限寫整數。
2. **預算單一來源**：verify-local 的 job `env`，值是 1–360 的整數字串。步驟或 workflow 層重新定義 `BUDGET_*`、沒有步驟用到的預算，都擋。
3. **job 上限＝步驟預算總和＋3 分鐘 reserve，必須相等**：只調高 job 上限不算修好——找出哪一步變胖、調那一步。加步驟或調某步卻沒調 job 上限，static 就紅。
4. **不准 `continue-on-error`**（job 與步驟）：它會把原生 timeout 變成綠，抵銷預算。
5. **步驟清單有宣告**：`config/ci-verify-local-steps.json` 記每一步的 id、name、if 與整步內容（不含 timeout）的 sha256。內容一改就不符，必須在 PR 裡明著改宣告；不提供自動更新指令（自動維護的 pin 等於沒 pin）。
6. **第一步沒有 if**：detect-paths 不是 success 時紅（沿用原訊息），成功時也驗五個 filter（dashboard／app-changed／tests-changed／a11y-e2e／backlog-tracker）都是完整的 `'true'`／`'false'`。filter 缺值時每個 path-gated 步驟都被跳過、job 綠著結束——跟上游失敗是同一種假綠。
7. **最後一步 `if: always()`**（`scripts/ci-verify-local-final.mjs`）：
   - 成功守門（決定 exit code）：依宣告的 if 與 filter 算出哪些步驟該跑；該跑的 `steps.<id>.outcome` 必須 success、不該跑的必須 skipped；缺 id、未知 outcome 一律紅。`outcome` 是 continue-on-error 生效前的值。
   - 使用率（只印）：讀本 run／attempt 的 jobs API（job 權限加 `actions: read`），逐步印實際秒數／預算／使用率，≥80% 發 warning；讀不到印「無法量測」並 warning，**不當作 0%**，也不改 exit code。它只看得到此前已完成的步驟；本步、post 與 job 總秒數要等 run 結束後從 API 讀回。
8. **shell 政策寫在 gate、不寫在步驟宣告**（R6 F2／F3：`|| true`、`>> "$GITHUB_ENV"` 跟宣告的 sha 一起改就全綠）。**每一個 `||` 都算一處 fallback**（引號內不算），背景化（`&`）也算；只有 `SHELL_EXCEPTIONS` 列的步驟與次數放行（原本是 dev-server-start 背景 1、dev-server-stop 的 `kill … || true` 1；#35 改由 `scripts/ci-dev-server.mjs` 起停後兩筆都歸零，表是空的——[2026-10-05-ci-dev-server-process-group](2026-10-05-ci-dev-server-process-group.md)）。`set +e`、shell 函式定義、`trap`／`source`／`.`／`eval`、命令位置的 `!`（把失敗反轉成 0，R18 F17）一律不准；任何步驟不准碰 `GITHUB_ENV`。trap 等與 `!` 在**命令位置**判斷（`commandPositions`，用 tokenizeShell 的結構：重導向黏在後面、續行拆字、引號包名稱都認得，`printf trap` 的參數不算——R18 F16）。shell 函式定義的判斷在 `shellSkeleton` 上做：一個狀態機處理單／雙引號、跳脫、註解與**詞邊界**（R16 F13：`report\ #1` 的 `#` 在詞中間、`true;#` 的 `#` 是註解），引號沒收尾或 heredoc 就判斷不了、擋下。
   **為什麼不放行「證得出會以非零結束」的 fallback**：R8 起曾想放行 `|| exit 1`、`|| { …; exit 1; }`，那張白名單在 R8 F6（`|| echo … >&2`）、R10 F9（條件式 exit）、R12 F10（重試成功提早 `exit 0`）、R14 F11（`command exec`／`VAR=… exec`）、R16 F13（跳脫空白藏函式）、F14（`exit 256` 是 0）一路被不同 shell 寫法穿過，而必跑步驟根本沒用到它。同一 class 反覆穿過（鐵律 16）＝換模型：拿掉「證得出」，全部算。真的需要時把那一步列進 `SHELL_EXCEPTIONS`，在 PR 裡審。
   **這是有限契約，不是 shell 求值器**（R19b；Codex R20 明文同意）：gate 擋一般寫法造成的無心退化，以及討論檔裡已知的 F2–F17 反例；不保證認得所有 shell 語法形狀。已接受、不往裡看的邊界：`if` 的條件、`&&` 串的非末位、`$( )` 內部（例如 `echo $(guard || true)` 不計）。刻意的特殊寫法由人工控制承擔：步驟內容一改，`config/ci-verify-local-steps.json` 的 sha256 就得同 PR 改，那個 diff 要經 PR 審查與雙方互評。sha256 一致只證明「宣告與實際相同」，不證明失敗會傳出去。`!` 的禁令另有執行期見證：真 a11y run 的 evidence guard 前加 `!`，零測試的報告會從紅變綠（`tests/scripts/check-ci-step-budgets.test.js` 雙輸入見證）。
9. **最後一步的界線**（R6 F1／F4／F5）：讀 API 整個一個 75 秒總時限（每個 request 用剩下的時間 abort，含讀 body、換頁、重試、等待），時限到照現況印，留時間給收尾；`total_count` 核對讀完，`verify-local` 唯一且 run_id／run_attempt／head_sha 都對；checkout 的 `HEAD` 必須等於 `EXPECTED_HEAD_SHA`（PR head 或 `github.sha`），不等就紅——workflow_dispatch 的 checkout 用會動的 `github.ref`，分支觸發後前進時紅是對的。
10. **步驟名稱唯一**（R8 F8）：使用率按名稱對到 API，同名會綁錯、被蓋掉的那一步連缺步驟都查不到。gate 拒絕 verify-local 步驟同名，`readManifest` 拒絕宣告的 id／name 重複，讀回 CLI 要求每個宣告名稱在 API 剛好 1 筆。
11. **外部讀回**：`scripts/ci-step-budget-readback.mjs`（`npm run ci:step-budget-readback -- --run <id>`／`--recent N`）。run 結束後讀指定 attempt 的 jobs，預算與步驟宣告讀 **head commit 那一版**（contents API），列每一步（含最後一步、post、Set up／Complete job）與 job 總秒數對上限。exit 0＝都在 80% 內、1＝有 ≥80%、2＝量不到（未完成、清單不完整、身分不符、該版沒有預算表、宣告名稱在 API 不是剛好 1 筆、有執行的步驟或 job 時間缺／無法解析／倒退／未完成——R8 F7）。skipped 是 N/A、不算 0%；0 秒合法。它只量預算，不判 job 成敗。
12. **gate**：`scripts/check-ci-step-budgets.mjs`（`npm run check:ci-step-budgets`，在 `verify:local:static`）。改 `.github/**`、`config/**`、`scripts/**` 都會觸發 dashboard filter，所以這支一定會跑到。

## 3. 預算與重校

政策：`max(2, ceil(1.3 × 近期成功最大秒數 ÷ 60))`；`1.3`、2 分下限、3 分 reserve 都是待真 CI 校準的政策值，不是 p95 或統計上界。

現行候選為 #941 PR-1 FIX4（2026-10-16(Fri)）；static 32 分暫估，必須依提交後 exact-head CI readback 重校。以下預算仍讀 workflow job env；本表交代量測來源與歷史，不是另一份執行設定。

| 步驟                    |                         成功最大秒數或保守估計（run／來源） | 現行候選預算（分鐘） |
| ----------------------- | ----------------------------------------------------------: | -------------------: |
| static（扣掉 launcher） |     1333–1444（R4 對 FIX3 的 A/B 推估；尚待 exact-head CI） |                   32 |
| launcher-smoke          |                                   560.316393（38325165604） |                   13 |
| tests                   |                             1349（37119440385；保留原預算） |                   30 |
| build                   | 1012.8（#1358：539 歷史 baseline＋473.8 本機 fixture 估計） |                   22 |
| HPI e2e                 |                                           85（37116822584） |                    2 |
| evidence witness        |                            253（37178653738；#18 合併時加） |                    6 |
| npm-ci                  |                         18（2026-10-04(Sun)；冷快取沒量過） |                    5 |
| playwright-install      |                         13（2026-10-04(Sun)；冷快取沒量過） |                    5 |
| chips-verdict-e2e       |                             365.233（#1375 本機初校；下文） |                    8 |
| 其他 14 步              |                                              保留 main 預算 |                 各 2 |

23 步總和 **151**，reserve **3**，job 上限 **154**。`chips-verdict-e2e` 保留已合併 #1375 的 8 分；static 32、launcher 13 與其餘 main 預算不變。此為合併後樹的預算加總，不是新的 CI 耗時量測。R4 同 slot A/B 的推估上界 1444 秒，`ceil(1.3 × 1444 ÷ 60) = 32`；FIX4 採此暫估以納入政策的 30% 餘裕。合併後讀回 exact-head CI 耗時重校；推估不能冒稱真 CI 成功樣本。

歷史初版 static 772 秒（run 37160834502）給 17 分，build 539 秒（run 37116822584）給 12 分，其餘初版預算見下列歷次重校。

#34 合併時 19 步總和 97，加 reserve 3，job 上限 100。#18（PR #1247）rebase 時加上 witness 步驟（`evidence-witness`，預算 6）：**20 步總和 103，job 上限 106**——gate 在它沒宣告前就擋下了（「宣告是…，順序或 id 變了」）。

#1318（`31c1fa3a`）加 `chips-verdict-e2e`（預算 2）：21 步總和 105，job 上限 108。

**2026-10-12(Mon) static 重校 17→21，job 上限 108→112。** 兩個 PR 的 static 跑滿 1033 秒被原生 timeout 取消，都沒有完成：#1358 run 38212426277（2026-10-12(Mon) 06:36:21 UTC → 2026-10-12(Mon) 06:53:34 UTC）、#1357 run 38212495118（2026-10-12(Mon) 07:13:24 UTC → 2026-10-12(Mon) 07:30:37 UTC）。static 是真的變胖，不只是負載：對比定預算時的 772 秒 run 37160834502（head `bbec81bc`）與 962 秒 run 38149332211（head `db7bd3ca`），static chain 的 npm 入口 67→95（新增 28 個 gate，在 962 秒那次合計約 257 秒），既有 `test:launcher-smoke` 389.78→498.57 秒，兩次被取消的 run 裡它約 526.65／517.02 秒（量法：top-level npm header 到下一個 header 的時間差，含 npm overhead，不是完整 profiler；其他既有區段變快，所以 257 秒不是淨增量）。

重算照本節同一條政策、只取成功樣本：2026-10-10(Sat) 18:26:43 UTC（2026-10-11(Sun) 02:26:43 +0800）到 2026-10-11(Sun) 14:58:13 UTC 建立的最近 15 次綠燈 run，static 最大 **962 秒**（run 38149332211／job 114499296284），`ceil(1.3 × 962 ÷ 60) = 21`。成功樣本有存活偏差（17 分先把較慢的 run 砍掉了），1033 是取消時的耗時、不是完成耗時，不套進公式。tests 最大 466 秒（run 38149323172，政策值 11，現 30）、build 最大 325 秒（run 38094970057，政策值 8，現 12），都不動。降本（先拆 `test:launcher-smoke`，再看 runner-offline 與來源契約重複的 Vitest 啟動）另案處理，驗收比相同 gate 集合在同一 runner 的完成耗時，不刪 gate 換速度。

**2026-10-13(Tue) PR #1375 chips-verdict-e2e 本機初校 2→8，job 上限 122→128。** head `75069079ffa59559c31fcd875f93bb3f0f4d9e07` 將同一 spec 從 2 個評語幾何案例擴成 32 個（另加 30 個 disclosure 案例），每案都經過真 App 導航、獨立 API fixture、字體就緒、幾何斷言與截圖。run 38310993939／job 115016459631 在 2026-10-12(Mon) 22:05:42 UTC → 2026-10-12(Mon) 22:07:55 UTC 被 2 分鐘預算取消；133 秒是取消耗時，不是成功完成樣本。前版 run 38262205404 的本步為 skipped，也不拿來當成功樣本。

| 成功樣本                               | 開始時間                                                       | 環境                                                                            | 整步秒數 | 結果                          |
| -------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------: | ----------------------------- |
| 本機 aligned-baseline，head `75069079` | 2026-10-12(Mon) 22:35:37 UTC（2026-10-13(Tue) 06:35:37 +0800） | jcv-code-dev、Node v20.20.2、Playwright 1.59.1、原 lockfile `npm ci`，`CI=true` |  312.768 | 32 passed、0 skipped、0 flaky |
| staged run-1，tree `c3e5aed2`          | 2026-10-12(Mon) 22:43:11 UTC（2026-10-13(Tue) 06:43:11 +0800） | 同上                                                                            |  365.233 | 32 passed、0 skipped、0 flaky |
| staged run-2，tree `c3e5aed2`          | 2026-10-12(Mon) 22:49:17 UTC（2026-10-13(Tue) 06:49:17 +0800） | 同上                                                                            |  277.893 | 32 passed、0 skipped、0 flaky |
| staged run-3，tree `c3e5aed2`          | 2026-10-12(Mon) 22:53:57 UTC（2026-10-13(Tue) 06:53:57 +0800） | 同上                                                                            |  304.506 | 32 passed、0 skipped、0 flaky |

指令逐字取自 CI 的 `chips-verdict-e2e.run`，前置 server 走原 `scripts/ci-dev-server.mjs start`，JSON 零測試／skip 守門也完整執行。四個 Node 20 成功樣本取最大值 365.233 秒，按本節政策 `max(2, ceil(1.3 × 365.233 / 60)) = 8`；21 步預算總和 125，加 reserve 3＝128。預算 gate 的固定期望值同步更新；`config/ci-runner-migration.json` 僅同步 `ci.yml` digest，保留原 runner 路由與 bootstrap 未啟用邊界。步驟內容未改，故 `config/ci-verify-local-steps.json` 的內容 pin 不變。

另有 Node 24／原安裝環境的初步樣本 403.157 秒、32 passed；其 esbuild dependency tree 不符，已以 Node 20／`npm ci` 重建並確認 `npm ls --all` 無問題，初步樣本只作診斷、不代入校準公式。兩輪都無失敗／retry；初步 trace 的等待成本分散於頁面載入、點擊與截圖，並非等不到 selector／API 的掛死。案例與斷言不縮減、不新增 skip。保留獨立步驟：併進別的 e2e 不會減少這些頁面生命週期，只會失去 timeout 定位。

CI runner 為 `jcv-dev`（正式機）；依 Claude 複審的 GitHub API 唯讀收據，同一步 2 案時期在 CI 為 13–20 秒（runs 38294404914、38302241095、38311507009、38315026013、38320243956、38325165604、38335747509），本機同 2 案單看測試時間 14.2–17.1 秒。本機樣本預期偏保守是由 2 案對照得出的推論，不能直接視為 CI 32 案完成耗時；以 exact-head readback 為準。CI 的 `retries: process.env.CI ? 1 : 0` 允許一次重試，若一案先撞 120 秒 test timeout 再重試，約多出 130 秒，可能超出 1.3 倍餘裕；8 分鐘不是重試最壞情況保證。

這是本機初校，不是原 self-hosted runner 的成功完成證據；負載／快取與 runner 不同，8 分鐘仍須下一次 exact-head CI 全綠及 step-budget readback 校準。三輪 e2e 先在初校 7 分鐘的 staged tree `c3e5aed23115f7e06e79bc630800523ee99fe50a` 完成，再按全部成功樣本重校為 8；定稿重跑相關 Vitest、預算／routing gates 與 prepush。rebase 前，7 分版與 8 分版的 e2e spec、CI run 指令、if、browser config、App source 與步驟內容 pin 逐字相同，CLI 不讀預算 env；三輪原始收據保留原 tree，不冒稱跑在最終 tree。

rebase 到 `b60230e8` 後，chips spec、`qaHelpers.mjs`、browser／Vite config、`ci-dev-server.mjs`、chips 這一步的 run／if／內容 pin 仍逐字相同；App source 因 main 的 #1358（overlay manager）／#1371（日報開機與持倉持久化流程）有 31 檔不同（+798／−870 行）。三輪樣本沒有在 rebase 後的 tree 重跑，8 分鐘仍以 exact-head CI 全綠及 step-budget readback 為準。staged 候選的三次 e2e、相關 Vitest、prepush gate 與凍結 tree SHA 留在 `.tmp/codex-handoffs/2026-10-p1-1375-ci-e2e.md`，本機 native 原始報告留在工作樹 `.tmp/p1-1375-ci-e2e/`。

**#1358 build 估計（保留 main）**：539 秒成功 baseline（run 37116822584）加本機高負載 Chromium NAV／overlay fixture wall 473.8 秒，估計 1012.8 秒，按政策由 12→22 分。這是本機量測加歷史 runner baseline 的保守估計，不是新的 runner 耗時；合併後 21 步總和 119＋3＝122（同時包含 static 21 分重校）。

**PR-1 FIX1：2026-10-13(Tue) launcher 拆步重算。** 宣告樣本窗為抓取時最近 **15 次**完成成功的 main-base `pull_request` CI run，依 `created_at` 倒序；每筆另要求 `verify-local` job 與 static step 都是 `completed/success`，跳過／失敗不納入。範圍為 2026-10-12(Mon) 23:57:08 +0800（run 38273930748）至 2026-10-13(Tue) 14:00:26 +0800（run 38354342561）。完整 run 清單：38354342561、38354111458、38335747509、38332545777、38325165604、38320243956、38315026013、38311507009、38302241095、38299623742、38294404914、38290708996、38285304427、38277838798、38273930748。native jobs API 與原始 logs、日期與星期、PR 身分、邊界時間與 hash 存在 worktree `.tmp/p1-launcher-split/fix1/`；可重跑 `python3 .tmp/p1-launcher-split/fix1/recompute.py`，重跑時是新的窗口。

每筆 static 全耗時取 jobs API 起訖秒數，launcher 以 static step 內 top-level npm header 到下一個 header 的時間差估算（含 npm overhead）；兩者相減得到未含 launcher 的 static 近似值。最大 static 為 **671.022064 秒**（run 38294404914），`max(2, ceil(1.3 × 671.022064 ÷ 60)) = 15`；最大 launcher 為 **560.316393 秒**（run 38325165604），同式得 **13**。未加入窗口外舊樣本，沒有把取消耗時當成功樣本。原候選基底保留 main 其餘預算（含 build 22），從 static 21 分替換為 15＋13，21→22 步、總和 119→126、job 122→129。2026-10-14(Wed) rebase 保留已合併 #1375 的 chips 8 分，依 `checkStepBudgets` 重算：22 步、總和 132、reserve 3、job 上限 135；未重新抓取成功樣本窗。

本機完整 static 入口不變；CI 要求 launcher 恰一次、完全相等過濾、逐條入口可解析，保留 `LAUNCHER_SHA256`。移除整條 static digest pin，避免每支新增 gate 的 PR 機械式重算而使 pin 成為橡皮圖章。誘餌鏈測試守 runner 的輸出邏輯；固定 fixture 是歷史受審 replay 資料，不限制未來合法 static 變動。CI 讀回的 expected inventory 從該 run 的 head commit `package.json` 推出，不使用固定 fixture，也不從實際 log 產生 expected。歷史 FIX2 rebase 到 `f8cef8ed` 時，本機 static 97 條、CI static 96 條；#1395 僅加 static gate，當時 22 步總和為 126＋reserve 3＝129。本次 rebase 已保留 #1375 的 chips 8 分、同步表格與總和 132／job 135，並從合併後 workflow bytes 重算 migration digest。新增獨立 step 的真 runner 耗時仍未驗：推送後必跑 Claude 的 `ci-readback.py` 讀回兩步 success、ordered static inventory、launcher 恰一次及 final OK，PASS 才合併。

**2026-10-16(Fri) #941 Ratchet C PR-1 本機初校：static 15→23，job 137→145。** 在 jcv-code-dev、Node v24.13.1／npm 11.8.0，以 immutable base `87e010737373944ab835aab077a83c7e364c5c41` 執行真正的 `node scripts/ci-static-without-launcher.mjs`（透過 static-slot；計時放在取得 slot 之後），完整成功 **1016.80 秒**，峰值 RSS **1110464 KiB**。依本節公式 `max(2, ceil(1.3 × 1016.80 / 60)) = 23`；只調 static，23 步總和 134→142，reserve 3 不變，job 上限 137→145。既有 launcher-smoke、tests、build 等預算不變；migration manifest 只同步 workflow digest，沒有啟用或改動 runner 路由。

此樣本的 staged tree 是 `13e40e4ae1c8f1cf419f113dc97b073c8a04666c`，CI wrapper 當時跑 51 個 witness rows／20 個指定 mutants；另有完整本機 static（含 launcher）成功 **2380.81 秒**，兩者不是同一口徑。後續修正限於 consumer witness 的 typed observation transport、共享有副作用 operand 拒絕與凍結 dependency bundle 邊界及其反證，最終 witness／mutation、raw gate 與受影響 CI Vitest 另跑；不把前一份完整樣本冒稱最終 bytes。原始 logs／exit／tree 與最終結果留在 `.tmp/p1-941/`；交接為 `.tmp/codex-handoffs/2026-10-16-issue-941-pr1.md`。

這是開發機的本機初校，沒有 exact-head GitHub CI 成功證據，也不是冷磁碟樣本。共用 dependency freeze 的 `npm ls --all` 因既有 invalid esbuild 0.21.5／extraneous exit 1；parser 三套實際版本已固定驗證，但本樣本不能充作乾淨 `npm ci` 環境證明。保留此限制，以後續 exact-head CI 的 completed job／step readback 校準 23 分鐘，不拿本機 fixture 或歷史 runner 綠燈代替。

**#941 FIX2 重校（2026-10-16(Fri)）：static 23→25，job 145→147。** R2 私有 clone 的實際受審 tree `838fb5238620dbb71bc9be5c32aa3d8e9b38d2ff` 經 static-slot 跑 `ci-static-without-launcher.mjs` 完整成功 **1152.13 秒**；原始收據 `.tmp/p1-941/claude-r2/f9/`。`max(2, ceil(1.3 × 1152.13 / 60)) = 25`，23 步總和 144、reserve 3、job 上限 147。上文 `13e40e4`／1016.80 秒是舊樣本，不能當 FIX1 或 FIX2 bytes 證據。25 分為依 R2 bytes 的本機初值，FIX2 完整 static 另留本輪收據；未執行 exact-head GitHub CI，合併前仍必讀回並按同式重校，不能以 timeout 當成功。

**#941 FIX3（2026-10-16(Fri)）：static 25→26，job 147→148。** Claude R3 以 R2 的成功樣本 1152.13 秒加同 slot 背靠背 raw fixtures／mutations 差約 36.7 秒，估計 FIX2 CI static 約 1189 秒，政策值為 `max(2, ceil(1.3 × 1189 / 60)) = 26`。23 步總和 145、reserve 3、job 148；步驟內容未改，step manifest pin 不變，migration 只同步 workflow digest。§3 表同步為此候選。

26 分是 FIX2 推估後的 FIX3 暫定值；FIX3 新增 R3 fixtures／mutations，以及最新 main 的 valuation B1 offline gate，成本尚未由 exact-head CI 量測，不能宣稱已有 30% 餘裕。本機完整 static 包含 launcher，不與 CI static 直接比較；提交後必須取得同一 exact head 的 completed/success job／step 原始 readback，再依政策重校 static 與 job 上限，未完成前不得以本機通過或 timeout 替代 CI 驗收。原始 R3 與本輪證據見 `.tmp/p1-941/claude-r3/`、`.tmp/p1-941/fix3/`。

## 4. 不在範圍

- 不改 job 拓撲、required check 名稱、ruleset、merge 工具。`merge-pr` 預設 `--wait` 90 分鐘，**從命令啟動就開始計時**（`scripts/merge-pr.mjs` 在第一個 GitHub read 前建立整條命令的 deadline），runner 排隊與前置 I/O 也吃這 90 分。job 上限（#941 FIX4 候選 154 分；歷史 #1375 main 基底 128 分）大於 90 分，所以慢但沒壞的 run 可能讓 merge-pr 先 STOP——這是等待不足的 fail-closed，不會變成假綠；需要時用 `npm run pr:merge -- --pr <n> --wait=155`。2026-10-10(Sat)～2026-10-11(Sun) 成功樣本裡最長的 verify-local job 是 2033 秒（run 38149323172）。
- 降本（witness 減重複、純 Node 測試改 node 環境、拆拖尾檔）是另外的題目。
- 步驟 timeout／取消後，dev server 等子程序是否清乾淨：原清理步驟只 kill pid 檔，不證明整棵程序樹已清。隔離 fixture 實測（run 37192951939、37193629506）：**timeout 的步驟留下的背景子程序，在同一個 job 的後續步驟仍活著**，job 結束時 runner 印 `Cleaning up orphan processes`。runner 會在 job 結束時**開始**清（`Terminate orphan process`），但那不等於程序真的消失（R8 駁回「殘留不跨 job」）——job 後的實況要從外部讀回，見 GO 收據；同 job 內不清；verify-local 在 timeout 後只剩 `always()` 的 dev-server-stop 與最後一步會跑。self-hosted 上的實況是 GO 收據的一部分，不由 source 推定。

## 5. GO 證據（鐵律 8）

- **static**：gate 與最後一步的單元測試（拿真 ci.yml 逐項改壞：上限不等、預算格式、漏 timeout、引用別步預算、孤兒預算、步驟／workflow env 遮蔽、continue-on-error、內容改動、if 恆假、順序、缺 id、多步；filter 缺值、該跑被跳過、不該跑卻跑、缺步驟、API 失敗不當 0%、分頁、重試、同名 job 不挑一筆）＋self-mutation（10 顆）。
- **replay（隔離）**：`ci-fixture/**` 分支上的 fixture workflow，跑在 GitHub hosted runner（不碰 jcv-dev runner、不觸發正式 CI），用候選版本的腳本：正常、無 actions 權限、1 分預算跑 150 秒、該跑的步驟被 if 跳過、filter 缺值。觀察 GitHub 實際的步驟／job 結論與 jobs API。
- **mutate（正式 PR）**：同一份候選內容走正常 PR，在 jcv-dev runner 跑完整鏈，讀回 completed API 的每步秒數、使用率輸出與 job 結論。

## 2026-11-14(Sat) PD-22：hosted 的獨立保守預算

P1 主責 t63 當次追加要求：CI VM 的預付餘額可能於 2026-11-15(Sun) 18:58 +0800 用完且不再補款；PD-22 須先完成，保留完整 CI，不能加入後續 PD-23 的縮減。hosted 的時間上限因此先以保守值準備，不代表已驗收 hosted。

`CI_HOSTED_AVAILABLE == 'true'` 時，verify-local 步驟預算總和 357 分鐘＋reserve 3＝job 上限 360 分鐘（GitHub 的 6 小時上限）。未設／false 仍是 151＋3＝154。主要 hosted 步驟 static 32→96、launcher 13→26、tests 30→90、build 22→66 分鐘；checkout、setup、npm／Playwright 安裝及瀏覽器步驟的調整只在 hosted 分支，完整值以 ci.yml 為準。

預估 private hosted 的完整 job 約 **3–5 小時**，不是實測。估計依據是 2026-11-13(Fri) 五筆完整 self-hosted 成功 job 的 **56.50–62.45 分鐘**，加上 private hosted CPU 較小與冷安裝的不確定性；代表收據：[run 43438190960](https://github.com/qw2811569/portfolio-dashboard/actions/runs/43438190960/job/131930325088)。[官方規格](https://docs.github.com/en/actions/reference/runners/github-hosted-runners#standard-github-hosted-runners-for--private-repositories) 的 private Linux 為 2 CPU／8 GB RAM，與現行 CI VM 不同；不能拿 CPU 比例當確定的時間倍率。容量、安裝與各步 timeout 仍須啟用後另外實跑校準，本票依 brief 不觸發 hosted run。

`resolveBudgetLane` 只接受指定變數與數字常數的確切條件形狀；既有 budget、shell、步驟內容及 if guards 在未啟用／啟用兩個分支各跑一次。預設 budget 另與 PD-22 的固定 main 基準比較，不能用整條重算掩蓋 default 漂移。completed-run readback 以當次已驗證 job 的 runner labels 選預算，不讀日後可能變動的 repo variable；缺 runner 身分時回「量不到」。

## 2026-11-17(Tue) PD-35 自架 runner 標籤修訂

hosted 額度用盡且本人不付款，所以 P1 的一般 self-hosted jobs 改選
`[self-hosted, jcv-code-dev-ci]`，由開發機 jcv-code-dev 的 P1 runner 承接。
舊標籤指向正式機名稱，舊 runner 已 offline，不把該名稱掛到開發機；visual job 原本的
jcv-ci-1 pool 也改到同一開發機標籤。取消 canary 的兩個自架 jobs 同步換標籤，但仍須原有
preflight／charter，不能把標籤相符當成 root watcher 或清理驗收成功。bootstrap 的 staging 專用路由不變。

第二輪依主責追加指示，僅將 `verify-local` 非 hosted 分支的預算比照 hosted。
新 runner jcv-code-dev-ci 限制為 4 核、8 GB 記憶體，舊正式機量出的 static 32、tests 30、build 22 分鐘
與 job 154 分鐘不再沿用。依主責提供的 [run 44031104814 attempt 2](https://github.com/qw2811569/portfolio-dashboard/actions/runs/44031104814/attempts/2)，
已跑的測試都過，但 static 到 eslint 時撞到 32 分鐘上限，被原生 timeout 終止，後續步驟 skipped，最後預算報告也失敗。
對照主責提供的 `2026-11-16(Mon)` [hosted run 43792986340](https://github.com/qw2811569/portfolio-dashboard/actions/runs/43792986340)：
static 約 35 分、Vitest 約 51 分、整個 verify-local 約 125 分。這些是主責提供的實跑收據，並非本輪本機量測，
也不保證新 runner 的後續耗時相同。

因此非 hosted 的 checkout／setup-node 2→4、npm-ci／playwright-install 5→10、static 32→96、
launcher-smoke 13→26、tests 30→90、a11y-e2e／hpi-e2e 2→4、chips-verdict-e2e 8→12、
evidence-witness 6→9、build 22→66 分鐘；其餘步驟維持 2 分鐘。23 步總和由 151 改為 357 分鐘，
reserve 3 分鐘不變，所以 job 上限由 154 改為 360 分鐘。保留 `CI_HOSTED_AVAILABLE == 'true' && X || Y`，
只改 Y，hosted 的 X、條件、步驟內容與其他 jobs 的預算都不變。固定歷史 baseline 另加本次明確的預算 overlay，
繼續檢查未授權漂移，不從待驗工作樹產生期望值。這次放寬是依實跑逾時後的保守預算，仍須同 head CI 驗證，不能把 timeout 改大當成通過。

第三輪將 Vitest worker 上限改為優先採正整數 `VITEST_MAX_WORKERS`，未設時採 `Math.max(2, os.availableParallelism())`；第四輪由 workflow 的自架分支設 `VITEST_MAX_WORKERS=2`（兩台 P1 runner 共用 4 核配額），hosted 留空字串並視同未設，runner 端的 CPU affinity／cpuset 綁定是額外保護，不是前提。

免費額度恢復且主責確認可用後，由主責把 `CI_HOSTED_AVAILABLE` 設回 `true`，一般 jobs 就回到 hosted；
bootstrap 與取消 canary 維持原本的專用路由。本票只交來源變更與本機證據，不改 repo variable、不操作 runner、不觸發或重跑 CI。
前文的正式機測量與 run 收據保留為歷史，不能當新 runner 的執行證據；合併後仍須本人 repin main safety watch。

## 2026-12-24(Thu) PD-72：拆成三段並行與總開關

在不刪減任何測試與步驟的前提下，將原本串行的 23 步拆為三段並行：

- `verify-static`（13 步，預算總和 132＋reserve 3＝job 上限 135 分）：7 個共用步驟、四個無條件小檢查（`no-gitlink`、`skill-adapters`、`content-boundary`、`pre-delete`）、`static`、`backlog-tracker`。
- `verify-tests`（9 步，預算總和 126＋reserve 3＝job 上限 129 分）：7 個共用步驟、`playwright-install`、`tests`。
- `verify-browser`（16 步，預算總和 161＋reserve 3＝job 上限 164 分）：7 個共用步驟、`launcher-smoke`、`playwright-install`、`dev-server-start`、`a11y-e2e`、`hpi-e2e`、`chips-verdict-e2e`、`evidence-witness`、`build`、`dev-server-stop`。
- `verify-local` 總開關（上限 5 分）：不跑測試，維持 `!cancelled()` 與 `verify-local-deferred` 改名邏輯，只有 1 個無 `if:` 的步驟，用 `toJSON(needs)` 確認 `detect-paths` 與三段都在且全部為 `success`；跳過、取消、逾時、缺段均紅。

`config/ci-verify-local-steps.json` 維持單一清單、原 23 步 `sha256` 一字不改，頂層加 `jobs`、每一步加 `jobs` 陣列；8 步共用白名單（含 `playwright-install` 與必須三段都有的 `tscheck-new`）可跨段出現，其餘 15 步各屬唯一分段。三段不宣告 `name:`，`scripts/ci-verify-local-final.mjs` 改以 `GITHUB_JOB` 識別自身；`scripts/ci-step-budget-readback.mjs` 與 `scripts/check-ci-queue-slo.mjs` 預設改量三段。

還原方式：revert 該張 PR 即回到單一 `verify-local` 工作。

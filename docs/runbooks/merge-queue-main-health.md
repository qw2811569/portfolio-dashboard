# Merge queue 的 main 健康前置檢查

`merge-queue.mjs` 每個 PR／stale retry 都 fetch、解析一次完整 main SHA，輸出 `MAIN_HEALTH_PIN=<sha>`。先在乾淨 detached worktree 跑 main 檢查，再以該 SHA rebase／range-diff；range-diff 通過後以同 SHA 跑 #1506 的 ratchet hash 重產（含逾時上限、收據 identity 與 name-only diff 驗證），再於 push 前重新檢查同 SHA，並以 live `ls-remote` 確認 main 未前進。main 紅或無法驗完就整 queue STOP，不繼續下一 PR。main 前進時整條 queue STOP，由操作者確認本機 rebased HEAD 與遠端差異後重啟，不拿舊 PASS 當新 main 的證據；本輪刻意不新增自動 retry 狀態機。最後的 required exact-head CI／ancestor guard 仍由 `merge-pr.mjs` 負責；讀 remote 與 push 不能原子鎖住 main。

順序先驗 main 再 rebase，避免已紅 main 污染 PR；先驗原 patch 的 range-diff 才允許 hash-only fold；hash 重產完成後才複驗 main 與 live ref，避免重產期間 main 已前進仍 push。健康檢查、rebase、range-diff 與 hash 收據都綁同一個完整 SHA。

## 範圍與依據

`check-main-health.mjs` 的 `MAIN_GATES` 是唯一執行清單；從 `package.json` 的 `verify:local:static` 與 PR scope preflight 的現行測試選出便宜且依 repo 狀態變動的 gate：

| 命令                                                                                                           | 原因                                                                                           |
| -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `node scripts/check-doc-freshness-stamp.mjs`                                                                   | #1503 同 tree 日期事故；檢查當下台北日期及 main 文件的 committer 日期（#1508；非 author 日期） |
| `node scripts/check-decisions-indexed.mjs`                                                                     | 多 PR 各新增 decision 會改主索引計數                                                           |
| `node scripts/check-raw-number-ratchet.mjs --base <sha>`                                                       | main 自身 inventory／baseline 完整性，base 固定為同一 main SHA；不是 PR 增量驗收               |
| `node scripts/check-hooks-wired.mjs`                                                                           | package／hook／測試的接線會隨 main 改變                                                        |
| `node scripts/check-global-tap-target-inventory.mjs`                                                           | 多 PR 增檔後 generated inventory 可能失配                                                      |
| `node scripts/check-workflow-readme-matches-ci.mjs`                                                            | workflow／說明文件須同版                                                                       |
| `node_modules/.bin/vitest run tests/scripts/check-pr-scope.test.mjs tests/scripts/preflight-pr-scope.test.mjs` | scope checker／preflight 自檢；main 沒有待審 PR body，不能假造 live scope PASS                 |

這份清單不宣稱完整 main CI；lint、typecheck、full vitest 與 live PR body scope 仍須原驗收。每次 fresh worktree、無 PASS cache；第二次完整檢查是重新確認環境可用性，不主張固定 SHA 的七個 gate 隨時間會由綠轉紅；日期漂移由 commit 與 stamp 決定，「今天」只用於 future-stamp。每個 gate 最多 120 秒，失敗／逾時／缺 slot／缺 dependencies 都停。清理失敗也不算 PASS。

worktree 放在 common repo 的相鄰 `<repo>.worktrees/`，P1 即 `/home/chenkuichen/app/test.worktrees/`；node_modules 連 `../_shared-deps-main/node_modules`。整套 cheap suite 內部走 common root `.tmp/tools/static-slot.sh`，呼叫 helper 本身不要再包 slot，以免巢狀保留兩槽。`scripts/check-main-health.mjs` 也列入 queue tool identity gate，避免用舊 helper 判斷新 main。

## tracked 與本機 driver 的接點

tracked `scripts/merge-queue.mjs` 在 `prepareAttempt` 接同 checkout 的 helper；只在 main base 生效，其他 base fail closed。本 PR 仍須 review／merge，不能從未合入分支執行正式 queue。

本機 `.tmp/tools/queue-with-chain-resolve.sh` 不進 git：從 tracked queue 的 stdout 讀同一 `MAIN_HEALTH_PIN`。conflict fallback 的 rebase、range-diff fallback 的既有 rebased HEAD、raw ratchet refresh 以及兩條 repair push 全用該 SHA；fallback 前及 push 前都呼叫 queue-head 的 tracked helper。缺 pin／缺已合入 helper 就 STOP。`MAIN_RED`／`MAIN_HEALTH_UNVERIFIED` 優先於所有 retry／CI rerun case；main moved 另有明確 STOP case。這是本機 companion 接線，分支遠端 SHA 在 queue 呼叫前固定，repair push 用 explicit lease 並檢查 exit code，pkg delta 也用同一遠端 SHA；須把本機 diff／replay 結果放交接；其他 host 未自動安裝。PR 合入前不要啟動 queue。

## 收據及回退

### Vitest 逾時與有界重試（#1688 B）

`MAIN_GATES` 內容、順序與 timeout 不變。Vitest 執行時另附 default reporter 與 helper 同檔的結構化 reporter，輸出 `vitest.json`；同檔 reporter 受現有 tool identity 驗證。沒有使用內建 JSON reporter，因為 Vitest 4.1.2 的該 reporter 會漏掉 nested suite errors 與 unhandled errors。自訂輸出保存完整 task errors（含多個 beforeAll／afterAll 錯誤）、run reason 與 unhandled errors。

只有 exit 1、無 signal／spawn error、完整失敗報告、至少一個原生 timeout，而且所有錯誤與 failed tasks 都能由同 task／祖先 hook 的 timeout 解釋，才歸 `MAIN_HEALTH_UNVERIFIED`，附 `failureClass=vitest-timeout-only`。比對的是結構化 error 的 `name=Error` 與完整 `Hook timed out in Nms`／`Test timed out in Nms` message（可帶句點或 Vitest 固定設定提示），不搜尋 console／stack／測試名稱。混入 assertion、任意其他錯誤、unhandled error 或未解釋失敗，維持 `MAIN_RED`；無效／缺漏報告不因 console 有 timeout 字樣而升級。既有非 Vitest infrastructure 分類維持。已解析且 schema／tasks 格式吻合的報告，未通過純 timeout 證明就保守維持 `MAIN_RED`，包含 `interrupted` 或 `complete=false`；已記錄的 assertion 不會被後續 signal／watchdog 或 `ENOENT` 等字樣掩蓋。這是訊息格式辨識；測試自行拋出同名、同訊息的 `Error` 仍無法與原生 timeout 區分。

Queue 每個 health 檢查最多重試 **1 次**（`MAIN_HEALTH_MAX_RETRIES`），間隔 **5 秒**（`MAIN_HEALTH_RETRY_DELAY_MS`）。第一次失敗已回收 worktree／釋放 health slot，讓競爭工作先推進，再以同 SHA 跑全套新 worktree；這個選值只給一次短暫恢復機會，沒有量測證明 5 秒能消除負載。僅 explicit `MAIN_HEALTH_UNVERIFIED` 可重試，`MAIN_RED` 不重試。適用 optimistic 的 health 及 legacy 的 rebase 前／push 前 health；各階段仍不得沿用前階段 PASS。每次 helper 收據各自保存；用盡後 STOP receipt 帶 `healthKind`、`healthAttempts`、`needsHuman=true`，return code 維持 **1**，外部 runner 不因此自動重排。真 assertion 的 STOP receipt 為 `MAIN_RED`。

Optimistic 全部重試均在 source snapshot／lane ack **之前**，不改 digest、不重做 ack。**A 部分 PR #1690 必須先合併**；尚未合併時，no-op poll 仍可能讓 operator digest 在 health／重試期間過期。即使 A 已合併，真正 lane 狀態改變仍必須拒絕過期 ack。

真回歸造成的 hang 也可能產生相同 timeout；分類無法證明是環境問題。持續逾時會在第二次失敗後 exit 1、標示需要人工檢查，保留兩次收據；不會因重試取得放行。若超過原本 120 秒 subprocess watchdog 而沒有完整 reporter 輸出，沿既有 infrastructure 規則停止，不聲稱取得 native timeout-only 證據。

每次呼叫獨立 `.tmp/main-health/main-health-<uuid>/receipt.json`，附完整 main SHA、逐 gate 命令、status、log、首失敗的前三行非空斷言及拋棄 worktree 路徑。檔案系統本身無法寫入時，stderr／回傳 reason 保留 recordingErrors，不能宣稱收據已落地。gate 斷言失敗記 `MAIN_RED`；setup／slot／dependencies／worktree 變動／cleanup 未完成記 `MAIN_HEALTH_UNVERIFIED`，兩種都整條 STOP。兩類失敗各 append 一行到 common root 的 `.tmp/session-coordination.md`／`.tmp/test-3d-inbox.md`，含 SHA、命令、首斷言與收據位置。這是本機 inbox 存證，未宣稱外部通知已送達。測試／失敗 witness 必須透過 `checkMainHealth({ noticeDir })` 或 CLI 環境變數 `MAIN_HEALTH_NOTICE_DIR` 導向 fixture 目錄；未設定時維持 common root 的正式本機 inbox。參數優先於環境變數。process boundary 測試攔截非 fixture append，並核對真 inbox 沒有本次 fixture 的通知（容許其他 session 同時追加）。

回退 tracked PR 與本機 companion diff 可恢復舊流程，但會失去 main red 防護；先停止 queue，再受審回退。本 PR 不啟動／merge queue、不操作 VM／正式。

## MAIN_RED 的救援

修 main 的那支 PR 不走已被 main-health 擋住的 queue。確認修法／exact-head 完整 CI 後，另行授權使用既有 `npm run pr:merge -- --pr <n> --wait`；不要直接 `gh pr merge`、不要跳過 required checks。修正 main 並重驗上述七項，再檢查待續 PR 的 local／remote head 及 scope，才重啟 driver。`MAIN_HEALTH_UNVERIFIED` 先看 receipt 的 log：可能是環境、slot、shared deps 或清理問題，也可能是 main 自己引用了不存在的模組；確認根因後再處理，不能用分類替 main 排除程式缺陷。此段不是本輪 merge 授權。

本輪 driver 的 replay 使用 process 替身，證明 guard／push 指令順序與短路，不宣稱真 remote ref 已被完整 replay。啟用真 queue 前仍需本機 bare origin 的原生 driver conflict replay，從程序外比對 remote ref；本輪不啟用 queue。tracked queue 的 main-red 原生 git fixture 只涵蓋進 rebase 前拒絕的界線。

# CI Workflows

**最後更新**：2026-12-24

正式 workflow：`.github/workflows/ci.yml`（`CI`）與 `.github/workflows/pr-scope.yml`（`pr-scope`）。

## CI（`ci.yml`）

- Trigger：`pull_request`（`opened` / `synchronize` / `reopened` / `labeled`）到 `main`、
  push 到 `main`，以及 `workflow_dispatch`。stacked PR 的中間層仍沒有這條 CI。
- Runner：`CI_HOSTED_AVAILABLE == 'true'` 時，一般檢查全部改用 `ubuntu-latest`，
  包括 heavy 與 dispatch；未設／false 保留既有 self-hosted 路由及 dispatch 的 light override。
  全部 job、native 例外、PR 來源事件與未啟用相容檢查見下方 runner 總表。
- Jobs：每次 PR 更新跑 `detect-paths` 與獨立 `pr-scope`（含 quick syntax checks）；
  只有 `ci:merge-ready` 的 **labeled 事件**、main push 或不帶 recovery 身分的明確 dispatch 跑
  `verify-static`、`verify-tests`、`verify-browser` 三段並行、`verify-local` 總開關與 `verify-agent-bridge`。
  三段各自帶齊共用步驟（`detect-guard`、`checkout`、`setup-node`、`runner-profile`、`npm-ci`、`tscheck-new`、`final-guard`）
  且不宣告 `name:`（由 `GITHUB_JOB` 對齊 jobs API）；`verify-local` 只看 `detect-paths` 與三段是不是全部 `success`（5 分鐘上限，1 步無 `if:`）。
  原有 label 留在 PR 上不會讓下一次 push 跑 heavy。

### `verify-local` **不是**跑 aggregate `npm run verify:local`

> 🜕 2026-08-25 更正：本檔原本寫「starts local Vite server on `127.0.0.1:3002`, then runs
> `npm run verify:local`」。那是 2026-06-03 CI 拆階段**之前**的樣子。
> 照舊敘述把新 gate append 到 `verify:local` aggregate，local 會跑、CI 一個字都不會跑，
> 產生 stale-green merge。

實際是分開驗收的 step，由 `detect-paths` 的 path filter 決定各自跑不跑：

<!-- ci-contract:begin -->

| command                                       | run | if                                                                                                         |
| --------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------------- |
| `npm run verify:local`                        | NO  | （aggregate 不在 CI 跑）                                                                                   |
| `npm run verify:local:static`                 | NO  | （本機仍跑全鏈；CI 拆成下面兩步）                                                                          |
| `node scripts/ci-static-without-launcher.mjs` | YES | `steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.dashboard == 'true')`                                                           |
| `npm run test:launcher-smoke`                 | YES | `steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.dashboard == 'true')`                                                           |
| `npm run verify:local:tests`                  | YES | `steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' \|\| needs.detect-paths.outputs.tests-changed == 'true')` |
| `npm run verify:local:build`                  | YES | `steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' \|\| needs.detect-paths.outputs.a11y-e2e == 'true')`    |

<!-- ci-contract:end -->

上表由 `npm run check:workflow-readme` 對 `ci.yml` 的 YAML 逐欄比對（command / run / `if` 原文），
**不是**給人讀的摘要。marker 之間的內容改了而 ci.yml 沒改（或反過來）就會紅。
`if` 條件必須與 ci.yml 完全一字不差——把 `||` 改成 `&&` 也會被抓到。

PR-1 的 CI static runner 讀取 `package.json`，要求 launcher 恰一次，保留受審 launcher inventory pin，完全相等過濾後依本機鏈的原順序跑其餘 gate。未知／無法解析的入口與缺少／重複 launcher 一律 FAIL；合法一般 gate 可新增或重排。獨立 launcher step 跑原命令；final guard 在 dashboard=true 時要求兩步皆 success，launcher skipped 會紅。本機 `verify:local:static` 與 `test:launcher-smoke` 維持全量。未增加 launcher 路徑跳過政策。

受審 launcher pin 在 `scripts/ci-static-without-launcher.mjs`，變動須人工審查；整條 static 不設 pin，避免新增 gate 時機械式重算。`tests/fixtures/ci-static-inventory.json` 是 PR-1 受審快照，供獨立 replay 與真 CI 讀回使用，不要求未來本機鏈永遠等於此快照。

另外 `backlog-tracker targeted contract` 這一步跑的是
`npx vitest run tests/scripts/backlog-tracker.test.mjs`（條件 `backlog-tracker == true`），
不是 `npm run verify:local:*`，所以不在上表的比對範圍。

#1487：`test:launcher-smoke` 先用 `scripts/test-launcher-smoke.mjs` 的 4 workers
並行執行原 13 支 shell tests，成功後仍跑 main 新增的 `npm run test:launcher-deny-read`。
每支 shell 擁有獨立 scripts copy／HOME／TMPDIR／PATH，避免 preamble rename 與假 key 互相污染；
不複製 `.env*` 或 symlink，也不繼承 provider credentials。
逐支 log／wall time／exit code 保存在 `.tmp/launcher-smoke/run-*/`；全部 shell 結束後，任一失敗整步即紅，
signal 會印出 active logs 並維持 signal 終止。獨立 inventory oracle 保留 13 支 shell＋deny-read 的完整順序。
當時 main 的 static32／launcher13 與 job154 預算保留；PD-35 第二輪因新 runner 實跑逾時，現行預算改為 static96／launcher26 與 job360。

Playwright Chromium 安裝排在 static／launcher 之後、Vitest **之前**；條件是
`app-changed || tests-changed || a11y-e2e`。#1126 的 Vitest 會啟動真 Chromium，
所以 tests-only PR 也要安裝；沒有瀏覽器直接失敗，不 skip。沿用單一
`npx playwright install --with-deps chromium`；PD-35 第二輪將安裝預算由 5 改為 10 分鐘，static 由 32 改為 96 分鐘，23 步總預算由 151＋3＝154 改為 357＋3＝360 分鐘。
Vite dev server（每個 job 自己的 loopback port）仍排在 tests 之後，只在 build/smoke 或瀏覽器 gate
需要時才起——docs-only 與一般 tests-only PR 不啟動 dev server 或 build。
例外是 `a11y-e2e` filter 列出的瀏覽器 spec、它們讀的 fixture 與 `playwright.config.mjs`：
只改這些檔案的 PR 也會起 server 並跑這些瀏覽器 gate
（清單由 `tests/scripts/ci-path-filter-covers-gates.test.js` 的 `BROWSER_GATE_INPUTS` 守住）。
dev server 由 `scripts/ci-dev-server.mjs start`／`stop` 起停（#35、PD-42）。
每個 job 向核心選取一個 loopback port。start 核對該 port 的 socket 屬於自己的程序群組，且 HTTP 回 2xx，才將網址寫進步驟輸出 `url`；用到 server 的步驟自己宣告 `PORTFOLIO_BASE_URL`（build 另加 `APP_URL`），輸出是空的就落到解析不到的 `.invalid`。
stop 對自己的程序群組送 SIGTERM，並在 10 秒內從 `/proc` 確認群組沒有程序，且該 port 無人監聽。兩項都確認才算成功。start 被跳過時，stop 跳過舊 state。
dev server 起來後、`verify:local:build` 之前有四個瀏覽器 step（不是 `npm run verify:local:*`，所以不在上表）：
`a11y e2e`（`a11yLiveBrowser.spec.mjs`）、`HPI consumers e2e`（`hpiConsumersEndToEnd.spec.mjs`，#1203）與
`chips verdict geometry e2e`（`chipsVerdictTrack.spec.mjs`，#1318：籌碼體檢表評語欄在 375／1280 的實際幾何）直接跑
`npx playwright test`；`e2e evidence output witness`（#18）跑 `node scripts/e2e-evidence-witness.mjs`，它在程序外
用五種輸出設定跑 `tests/e2e-evidence-witness/`，比對受保護根目錄（基準圖樹、`docs/`）前後的每個檔。四者都要求
至少跑了一支、且零非預期 skip，否則該 step 紅。

### 加新 gate 的時候

1. 掛進**對應的 sub-stage**（多半是 `verify:local:static`），不是只掛 aggregate。
2. 確認該 gate 讀的每個路徑都在 `detect-paths` 的 filter 裡。**掃什麼就要被什麼觸發**，
   否則那支 gate 在它唯一該守的路徑上等於不存在。這個形狀已經出現過五次：
   `claude.md`、`.gitignore` / `.prettierignore`、`.claude/skills/**`、`.agents/**`、`.vscode/**`。

### `verify-local` 每一步有自己的時間預算

PD-72 起原 23 步拆成三段並行（`verify-static` 13 步／132+3＝135 分、`verify-tests` 9 步／126+3＝129 分、`verify-browser` 16 步／161+3＝164 分），`verify-local` 為總開關（5 分、1 步無 `if:`、`needs` 固定 `[detect-paths, verify-static, verify-tests, verify-browser]`，只有四項全部 `success` 才綠）。
每一步的 `timeout-minutes` 都寫成 `${{ fromJSON(env.BUDGET_<ID>_MIN) }}`，預算表在各分段 job `env`；各段 job 上限必須**等於**該段步驟預算總和＋3 分鐘（`npm run check:ci-step-budgets` 核對）。哪一步變慢就調那一步的預算，只調高 job 上限會紅。步驟的 id／name／if／jobs／內容另宣告在 `config/ci-verify-local-steps.json`（單一清單，`jobs` 陣列標示屬於哪些分段），改步驟時一起改。各段最後一步（`always()`）用 `GITHUB_JOB` 辨識自己，依各步 outcome 判定該跑的都跑了，並印出每步用了預算的幾成。全文：`docs/decisions/2026-10-04-ci-step-budgets.md`。

PR-1 的重算公式、最近成功樣本窗、各步預算及 job 上限見 [時間預算決策 §3](../docs/decisions/2026-10-04-ci-step-budgets.md#3-預算與重校)。拆分後須按 PR body 的 Test plan 讀回真 CI，才有新入口的 live 證據。

### 準備合併才要求完整檢查（PD-23）

```sh
npm run pr:ci -- --pr <PR number>
# 完整 CI 綠後由主責執行既有入口；本命令不會合併。
npm run pr:merge -- --pr <PR number> --wait
```

`pr:ci` 要求 open、同庫、base=main，前後讀回同一個 exact head；必要時建立 `ci:merge-ready`
label，已存在就先移除再加回。它只回 `requested-not-verified`，不是測試成功或 review／合併批准。
GitHub label API 並非 compare-and-swap；最後讀回 head 若變動會拒絕，合併時仍獨立重驗 exact head。
舊 recovery dispatch（帶 `source_run`）只保留相容紀錄：所有 jobs 都 skip，不派 runner，
而且用獨立 run 群組，不會取消同 head 較新的 pending 或 running 完整準備。
來源 run metadata 不能證明是哪個 head 的準備事件，所以不能靠自動回退自行升級成 heavy；
代價是原本準備中的工作若遭平台拒絕，主責要在路由可用後重新執行 `pr:ci`，不能靠回退直接取得綠燈。
`--check-only`、`--observe-ci-once` 與一般 merge/queue 的觀察保持唯讀，缺 CI 時不偷偷派工。

| 方案                            | 取捨                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| **採用：label 的 labeled 事件** | 保留 PR head/base/path-filter；明確命令可重試。需要 label 寫入權限；標籤仍在不代表新 head 已測。 |
| dispatch 指定 PR/head           | 現有 recovery 可用；若作一般入口還須還原 PR 路徑及權限身分。本輪不另建這套協定。                 |
| merge 工具自動觸發              | 少一步指令，但會讓唯讀觀察有副作用。本輪維持明確準備入口。                                       |

普通 PR 事件中，重量級 job **先換名為 `verify-local-deferred` 再 skip**；required 的
`verify-local` 在這個 head 是 ABSENT。不能直接把同名 required job skip，因為 GitHub 可能將 skipped
視為成功。merge 工具將 `verify-local` 與 `pr-scope` 都釘在本地下限，必須來自 GitHub Actions App、
最新 attempt 全部 completed/success；未跑、skip、cancel、舊 head 都拒絕。label 不是綠燈。
要求完整檢查的事件仍用 `!cancelled()`，因此 detect-paths 失敗會進原有 fail-closed guard。
完整 23 個 heavy steps、step manifest、路徑條件與時間預算都保留。

PD-32：main 的每顆 push 仍按 SHA 分組、不互相取消。repository variable `CI_MAIN_TREE_REUSE`
原始值必須恰為 `true`，且與最新完整成功 PR CI 實際 checkout 相同的 tree，才跳過重步驟；
unset、false、大小寫不同或其他情況完整跑。PD-72 拆成三段後，三段各自做一次唯讀查詢與報告（三段都保留 `tscheck-new` 作為證明步驟），
PR 來源證據要求 `verify-local` 與三段都剛好一筆、都成功、同 head／attempt，且三段紀錄都要讀得到 checkout HEAD。
任一段看到舊單工作紀錄或不明狀態一律整段重跑。便宜 guard、依賴安裝與最後守門保留，tscheck 步驟
另印引用證明與未重跑清單。watch 從本次 log 取得引用後，自己向 GitHub 重驗 PR/run/job/checkout/tree；
缺證明或任何錯誤均 unverified。整合後 tree 不同仍須完整 CI 與紅燈回退。
契約見 [main tree reuse decision](../docs/decisions/2026-11-16-main-push-reuses-pr-tree-verification.md)。
修改 CI profile 後，主責須依 [既有 repin 流程](../docs/decisions/2026-10-25-optimistic-merge.md)
遷移固定 watch；新舊 pin 都能判定同一個 exact main 綠燈才可繼續，不能刪 journal 解鎖。本任務不操作 live watch。

啟用順序固定：合併時保持變數 unset，讓 main 自然完整跑；舊 watch 驗綠並達到 ARMED、
無 pending、baseline 等於 main 後，本人先 repin 到新版 watch，再設定變數為精確 `true`。
不能先開沿用，否則舊 watch 拒收 skipped，而 repin 前提也無法滿足。關閉變數只影響新的 probe；
新版 watch 仍獨立驗證既有沿用收據，唯讀 replay／history 也不套啟用開關。本票不設定 variables。

沿用 dashboard/app/tests/a11y/backlog 的路徑分類；visual 在準備事件內判斷原有路徑。
沒有繼續切單檔 Vitest/static，因為共用登錄、setup、generated contracts 與間接呼叫沒有可證明的依賴 closure。
早期 quick checks 只檢查 diff whitespace 與改動的 scripts `.mjs/.cjs` 語法；完整 lint/typecheck/tests 仍在準備時跑。
因此功能錯誤可能較晚發現；分鐘敏感度與實際 head 數須看本 PR 的成本分析，不能承諾一定只跑一次。

### 逐 workflow 取消政策

| Workflow                   | PR／push／dispatch 的群組與保留理由                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CI                         | 同 source repo＋branch 的 PR/明確人工 dispatch 共組，`synchronize` 取消舊工作；無關 label 用獨立 run 群組。main push 每 SHA 獨立且不取消。                         |
| Visual Canonical Gate      | 每 PR 共組、取消舊 run；外層不加 paths，移除 visual 改動的新 push 也能取消。無關 label 不取消完整比較。                                                            |
| PR scope                   | 每 PR ref 共組、取消舊 run；沒有 push/dispatch。                                                                                                                   |
| Charter Owner Ledger Lint  | 每 ref 共組、cancel=true；原有窄 paths、輕量 lint 保留。PR ref 與手動 branch dispatch 是不同觀察，並非重量級重驗入口。                                             |
| CI hosted fallback         | 每來源 run/attempt 獨立，不互相取消；排到後先核對 PR 是否仍是該 exact head，過期來源不 dispatch。legacy replacement 使用獨立群組且全部 skip；full 需再次明確準備。 |
| main（backlog-sentinel）   | 每 main SHA 獨立、不取消；不是 PR 的舊 run。                                                                                                                       |
| nightly／weekly health     | 僅 schedule/dispatch，無 PR/push；報告工作保留，沒有「同 PR 新 push」身分。                                                                                        |
| CI queue SLO               | 僅 schedule/dispatch，無 PR/push；可信觀測或 native bootstrap。                                                                                                    |
| CI runner bootstrap        | reusable native 驗收，不是 PR 重工作；沿用 caller 與隔離身分。                                                                                                     |
| Runner cancellation canary | 明確 native dispatch，每 victim/successor 有獨立 run 身分，不能用 branch group 破壞取消測試本身。                                                                  |

GitHub concurrency 不保證事件 FIFO；舊事件重送或手動 rerun 仍可能取代較新的 run，所以合併門永遠重新讀
exact head 與 attempt，不能以「已收到 dispatch」當成功。以上是本機 YAML/event replay；自然 cancellation 的 native 實跑尚未驗。

## pr-scope（`pr-scope.yml`）

PR body 必須有 `## Authorized scope` 段落，逐條列出每個被動到的檔案。2026-08-01 從 `ci.yml`
拆出來：原本 `edited` 事件會讓改一次 body 就重跑 26 分鐘完整 CI，拆開後 body 編輯只跑這支（秒級）。

## 隔離開發 runner bootstrap（施工候選）

`ci-queue-slo.yml` 的手動輸入 `limit=bootstrap-1a` 僅呼叫同 commit 的
`ci-runner-bootstrap.yml`；callee 使用專用 JIT label
`jcv-code-dev-ci-bootstrap-20261006`，僅 `contents: read`，不傳遞額外 secrets。
它固定 checkout commit 與 head，核對 UID 999，再跑 `npm ci`、controller／
runner offline／routing tests 和 build。Worker 在下載 actions 前核對批准的
caller、callee 與 check run ID；缺欄拒絕。候選成功不代表八條既有路由、自然
排程或正式 runner 退役已驗收；細節見 `deploy/actions-runner/admission-foundation.md`。

## Deploy

CI 不 deploy。deploy 走 merge 觸發的 jcv-dev webhook（見 `docs/runbooks/vm-full-stack-sync.md`）。

NAV LOCK 契約 9 的 `mobileSearchCloseFocus.spec.mjs` 由 `verify:local:build` 呼叫 `test:e2e:mobile-search-close-focus`，在共用 build step 的預算內執行；spec-only 修改亦列入 `a11y-e2e` filter。它驗自然頁首入口、375／coarse 844×390、fine 769／1280、跨模式及 hit-test／還焦，不將本機執行視作 GitHub runner 收據。

OVERLAY LOCK #1057 的 `drawerBackgroundInert.spec.mjs` 由 `verify:local:build` 呼叫 `test:e2e:drawer-background-inert`，在同一 build step 預算執行；spec-only 修改列入 `a11y-e2e` filter，script authority 禁止移除／重複接線。Chromium fixture replay 不代表 GitHub runner 或實體 Safari 驗收。

Overlay boundary helper `tests/e2e/support/overlayBoundaryHarness.mjs` 以靜態 re-export 共用產品 manager，讓 Vite HMR identity 與 screenshot transitive discovery 都可驗；helper-only 變更亦進 `a11y-e2e` filter。

#1057 build 預算的歷史估計與 PR-1 後的現行上限見 [時間預算決策 §3](../docs/decisions/2026-10-04-ci-step-budgets.md#3-預算與重校)；仍須以真 CI 完成後的 `ci:step-budget-readback` 校準。

`check:test-output-isolation` 是 `test:run` 與 `verify:local:tests` 共用的 wrapper；
CI 的 tests 步驟沿用兩段 Vitest 執行（append-only 單 worker 重跑）。policy-only
變更也命中 `tests-changed`。不加入 static，以免重複跑全套；5000ms 取消 budget
只管 SIGKILL 嘗試，無 exit 證據不得宣稱隔離成功。

#1093 在 Linux 注入每輪唯一 env 標記，direct child 結束後等待標記殘留，再拍後快照。
開跑前排除既存 PID/starttime；新生行程的身分讀取失敗會重試，兩次完整空掃只證明
本輪未觀察到標記殘留。thread group leader 已是 zombie、但同組仍有活 thread 時，
改讀活 thread 的初始 environ；只有 `Threads` 為 0／1 的 zombie 才算終態。5000ms
是保守重試上限：完整 suite 在 0 殘留下量到的掃描成本約 35–344ms，沒有殘留收斂的
尾端可量，單次樣本不是 CI 保證；同步 `/proc` I/O／OS 排程時間無法由 clock 中斷。
取消時沿用 first signal 後 5000ms grace＋1000ms exit 觀察的同一期限。超時／仍不可讀
是 UNVERIFIED、非零；測試期間新出現的不相關 nondumpable 程序（例如新的 SSH 登入
session、重啟的 gpg-agent）也可能造成保守誤報。診斷分開列出已確認的殘留與未知
身分，每個 PID 印 exe basename 與 `/proc/<pid>/stat` 的 comm／ppid，讓 exe 不可讀時
仍分辨得出來源；cmdline 參數與 env 不印。非 Linux 明確 DEGRADED 為 direct-child
快照；清空 env 標記、改 real UID、初始 env 不可見、既有 worker IPC 代辦、列舉中
fork/exit 競態不涵蓋。`.tmp/`、`node_modules/` 與 policy 家族 #1094 維持既有邊界。

#1092 在前後快照列出範圍內每個既存實體子目錄（含 tracked、空目錄與 ignored
子目錄），比對 bigint `mtimeNs`／`ctimeNs`；不以「曾有 ignored 子項」當選取條件。
只列目錄，不讀 tracked 檔案內容；略過列舉當下的 symlink 與 `.git/`。repo root
本身不取目錄時間，避免範圍外的 `.tmp/`、`node_modules/` 增刪被誤算；root 直屬
ignored 檔案的淨零建立／刪除因此仍有盲區。這不是原子掃描或 syscall 追蹤：粗粒度
時間別名、還原時間、既有檔案原地改回、遍歷中的目錄替換競態仍可能漏偵測；同目錄
若另有檔案變動，既有 `explainedDirs` 去重也可能遮蔽混合的淨零寫入。目錄時間變化
是保守訊號，無法單憑它歸因給哪支測試或證明檔案必為 ignored。

## P1 hosted 開關與 native 例外（PD-22）

這是切換準備，沒有設定 repo variable、改公開、註冊 runner 或執行 hosted canary。
只有 `CI_HOSTED_AVAILABLE == 'true'` 才啟用新的 hosted heavy 路由；未設／false 時每個 job
的 runner 與觸發條件都與施工前 `origin/main` 相同。GitHub expression 的字串比較不分大小寫。
原有 `workflow_dispatch runner=hosted` 在未啟用時仍只覆寫 detect-paths；
啟用後所有一般 job 都選 hosted，即使 dispatch 選了 `runner=self-hosted`。
`P1_CI_HOSTED_READY` 仍無作用。選池步驟仍輸出固定共用 pool，各 consumer 外層套用 hosted 條件。

| workflow                      | job                     | 觸發事件                                         | true 時 runner／結果                        | 分類與原因                                                                    |
| ----------------------------- | ----------------------- | ------------------------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------- |
| ci.yml                        | detect-paths            | PR / main push / dispatch                        | ubuntu-latest                               | 能搬：path filter                                                             |
| ci.yml                        | verify-static           | PR / main push / dispatch                        | ubuntu-latest                               | 能搬：共用步驟、四個無條件小檢查、static 與 backlog-tracker（135 分）         |
| ci.yml                        | verify-tests            | PR / main push / dispatch                        | ubuntu-latest                               | 能搬：共用步驟、Chromium 安裝與單元測試（129 分）                             |
| ci.yml                        | verify-browser          | PR / main push / dispatch                        | ubuntu-latest                               | 能搬：共用步驟、launcher-smoke、Chromium、dev server、e2e 與 build（164 分）  |
| ci.yml                        | verify-local            | PR / main push / dispatch                        | ubuntu-latest                               | 能搬：總開關，確認 detect-paths 與三段全部 success（5 分）                    |
| ci.yml                        | verify-agent-bridge     | PR / main push / dispatch；path gate             | ubuntu-latest                               | 能搬：離線 lint / typecheck / tests                                           |
| pr-scope.yml                  | pr-scope                | PR，含 edited                                    | ubuntu-latest                               | 能搬：scope 檢查                                                              |
| visual-canonical-gate.yml     | detect-paths            | PR 的準備事件                                    | ubuntu-latest                               | 能搬：原 visual 路徑判斷                                                      |
| visual-canonical-gate.yml     | canonical-visual        | PR；path gate                                    | ubuntu-latest                               | 能搬：跳過 VM 專屬套件 preflight；仍安裝 Chromium / WebKit 及 OS dependencies |
| backlog-sentinel.yml          | backlog-tracker         | main push                                        | ubuntu-latest                               | 能搬：backlog 測試                                                            |
| nightly-health.yml            | health                  | schedule / dispatch                              | ubuntu-latest                               | 能搬：codebase lint / typecheck，不是正式健康探針                             |
| weekly-health.yml             | health                  | schedule / dispatch                              | ubuntu-latest                               | 能搬：codebase baseline；沿用 lts/\* Node                                     |
| ci-queue-slo.yml              | queue-slo               | schedule / dispatch，排除 bootstrap-1a           | ubuntu-latest                               | 能搬：REST 觀測；仍只量歷史 self-hosted samples，無樣本會紅                   |
| charter-owner-ledger-lint.yml | lint                    | PR；path gate / dispatch                         | ubuntu-latest                               | 原本就在 hosted                                                               |
| ci-hosted-fallback.yml        | recover                 | PR 來源的 workflow_run failure / startup_failure | SKIP；runs-on 仍有 hosted 分支              | 停用自動 VM 重送，避免 hosted 模式間接回退到 self-hosted                      |
| ci-queue-slo.yml              | runner-bootstrap        | dispatch，limit=bootstrap-1a                     | 呼叫下列 native callee                      | 不能搬：同 commit 的 runner 驗收入口                                          |
| ci-runner-bootstrap.yml       | runner-bootstrap        | workflow_call；hosted 模式僅收 dispatch caller   | [self-hosted, jcv-staging-ci-1307-20261009] | 不能搬：指定 UID、JIT runner 與 native 驗收；PR caller 在分派前 skip          |
| runner-cancel-canary.yml      | runner-canary-preflight | dispatch；victim / successor                     | ubuntu-latest                               | 原本就在 hosted，先驗 charter                                                 |
| runner-cancel-canary.yml      | runner-cancel-victim    | dispatch；validated victim                       | [self-hosted, jcv-code-dev-ci]                      | 不能搬：指定 VM 的 root watcher 與取消驗收                                    |
| runner-cancel-canary.yml      | runner-cancel-successor | dispatch；validated successor                    | [self-hosted, jcv-code-dev-ci]                      | 不能搬：讀回同 VM 的清理證據                                                  |

2026-11-17(Tue) PD-35 修訂：一般 self-hosted jobs 與取消 canary 都選
`[self-hosted, jcv-code-dev-ci]`，由開發機的 P1 runner 承接；visual job 也離開已停用的
專用 CI pool。`runner21Retained: true` 只保留舊註冊的紀錄，不表示舊 runner 在線，
也不再決定現在的 pool。bootstrap 專用 staging label、staging migration 與 canary 的既有授權門不變。
標籤相符不證明新主機已具備 root watcher、WebKit OS dependencies 或清理證據；這些仍須另行驗收。

本次因 hosted 額度用盡而改用開發機標籤。PD-35 第二輪僅將 verify-local 非 hosted 的 timeout／step budget 比照 hosted；hosted 的判斷與數字維持原值。
額度恢復且主責確認可用後，由主責將 `CI_HOSTED_AVAILABLE` 設為 `true`，一般 jobs 即回 hosted；
bootstrap／取消 canary 仍沿原本的專用路由與授權門。本票不改變數、不觸發或重跑 CI。

### 可重跑檢查與證據界線

`npm run check:workflow-runner-routing` 解析全部 workflow，列出每個 job 在未設／false
與 true 時的 runner／SKIP；同時跑針對 evaluator、PR、PR target、PR 來源 workflow_run、
reusable caller、改壞 default route、移除變數條件的測試。這個入口掛在
`verify:local:static`，CI 的 split static runner 會消費同一入口；所有 workflow 改動都進 dashboard filter。

基準固定為已合併 PD-22 `7f4b102be7fa8df16d938bfb1d18e70179c9ea6d`，由
`git show` 讀原 workflow，再套用 checker 中明列的 PD-23 事件／eligibility 變更，不從候選 HEAD 自造 expected。需要完整 Git history，既有 checkout 都保留 fetch-depth: 0。
檢查逐一比對 workflow 事件設定、job／needs 清單，以及未設／false 時的 runner 與 job 條件；
input description 是說明文字，容許更新。可重用流程繼承 caller event，並補測 PR caller 的 callee 邊界。
條件表涵蓋目前 predicate 的輸入值、成功／失敗／取消／skipped 的上游、空 output、同庫／fork PR；
自由文字／repo variable 有空值、各比較常數及 OTHER（其餘非空值）類別；workflow_run conclusion 列全部已知結論，並保留 OTHER。
只建立 job 已宣告的直接 needs；callee 不繼承 caller 的 needs。output 宣告及其 step producer 必須與基準相同。
不支援的 expression、context、比較分支、matrix 或外部 reusable workflow 會直接失敗，不能把 unknown 當安全。
例如目前沒有 ref 條件，所以新增 github.ref 分支會拒絕，不能只用 PR 編號抽樣。
未知 caller／source event 按可能不可信處理；四個具名 native 入口外的 job 在 true 時都必須 hosted 或 skip。status function 必須由 parser 確認真的呼叫，字串不算。
這是有界的離線路由驗證，不是 GitHub scheduler、hosted 安裝／容量／執行時間或 VM 隔離證明。

`config/ci-runner-migration.json` 的既有 guard 仍保留：staging activation、runner21 retention、
固定 pool producer、controller checkout／權限／concurrency、bootstrap 的專用 label／UID／action pin。
workflow digest 是人工核對後更新的常數，檢查不會重算自己的 expected hash。

### 公開 repo 前的建議

只靠可刪除的 repo variable 不夠安全：它被設為 false 或刪除後，為相容而保留的 PR self-hosted
路由就會恢復。本次不改這個相容需求，因此不能把 PD-22 當成公開許可。
公開前建議另外改成 **PR、PR target、PR 來源 workflow_run 一律 hosted，不看這個 variable**，
停用自動 VM fallback，並在 runner 派工／存取層拒絕不可信 workflow；native 入口留在私有受保護流程。
代價是公開 PR 無法在 hosted 拒絕或不可用時自動借用 VM，且要另外維護 native 可信入口。
PR 可以修改自己的 workflow，所以 YAML 檢查與 fork run 核准都不能單獨當 VM 的隔離邊界。
依據：[GitHub runner 安全指引](https://docs.github.com/en/actions/reference/security/secure-use#hardening-for-self-hosted-runners)、
[reusable workflow caller context](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#github-context)。

### Secrets 與 fork

這 11 個 workflow 沒有引用自訂 repo secrets；`secrets.GITHUB_TOKEN`／`github.token` 是 GitHub
每個 job 自動提供的 token。PR jobs 宣告唯讀權限，沒有因缺少自訂 secret 而跳過的 step；
fork PR 仍會嘗試一般檢查，程式／API 權限錯誤照常紅，不能宣稱已實跑 fork。
寫入 Actions 的 recover 在 true 時 skip；canary 的 actions:write 只在可信 dispatch 使用。
非 PR workflow 本來就不會因 fork PR 觸發，native reusable 額外在 hosted 模式拒收 PR caller。

checkout、runner-profile 與 ratchet base 的既有身分檢查保持：PR base SHA 或 recovery 的
`inputs.source_base`；缺少或偽造 recovery 身分仍拒絕，不改用 HEAD^。

### CI 專用機開不了機時

開發機按需開機服務有兩個外部依賴：Joyce 的 gcloud 登入每 16 小時過期，
本人選擇維持現狀；以及本人 GitHub 帳號的 API 額度，wake 服務要先讀排隊需求。
任一失效都可能讓 CI VM 開不了機。前者由本人在原開機服務所在端重登 Joyce；
後者由本人等 API 額度 reset，Codex 維運協助檢查呼叫量／輪詢負荷，不移轉憑證或換帳號繞過。
修復開機與指定 head 的完整 CI 成功是不同的驗收。

VM 無法開機時，已停用的 runner21 不能當備援；self-hosted jobs 會排隊。
兩台都沒有可用 runner 時，排隊超過 24 小時會失敗
（[GitHub routing reference](https://docs.github.com/en/actions/reference/runners/self-hosted-runners#routing-precedence-for-self-hosted-runners)）。
VM 開不了機本身不需要取消仍符合目前 head 的 PR run；先恢復既有按需入口。
取消過期 head／重複 run 由主責確認來源後處理；controller 不自動取消 self-hosted 排隊，
也不把該 failure 當成 hosted 拒絕。hosted 被平台拒絕時，將 `CI_HOSTED_AVAILABLE` 設為 false
或刪除，再重跑已包含此 switch 的 PR workflows；一般 jobs 都回復原路由。此回退只適用仍受信任的私有庫，公開後不得照做。
舊 revision 的 run 仍綁原本的 workflow；先讓 PR branch 包含新 main，再推 commit 觸發新 run。

未啟用 hosted 時，控制器使用 `[self-hosted, jcv-code-dev-ci]`，concurrency 依來源 run id 與 attempt 分組，
`cancel-in-progress: false`。不同來源不會因同一 concurrency 群組只有一個等待席而互相取代；
即使 CI VM 忙碌或離線，等待事件仍各有群組。這是本機 YAML／事件 witness，非 GitHub 自然觸發驗收
（[GitHub concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)）。
同來源的重複通知仍共用群組；API dispatch 可見性有競爭窗，不能承諾 exactly-once。

### Limits

hosted 預算閘、P2–P4 保留量與「免費額度先用完」另案處理；本候選不帶月用量 scanner、
預算 config，也不宣稱已有跨 repo 額度保留。hosted heavy 已有條件路由，但安裝、完整 runtime 與帳期餘額仍未實跑驗證；未通過另案驗收前不啟用。
Claude R2 的用量是 jobs API 估計，不是 native billing；本輪沒有重新掃 GitHub。

控制器只執行自己的 default-branch checkout，用 job-scoped actions:write dispatch。
只有未啟用 hosted 時的 PR CI failure/startup_failure workflow_run 事件可能排 controller；沒有 schedule。
真測試失敗不能回退。未分配的 ubuntu-latest／ubuntu-24.04／ubuntu-22.04 拒絕可回退；
self-hosted 或未知 pool 不回退；zero jobs 必須有平台 billing annotation。
每次 CI failure 仍可能排一次共用池 controller，再由分類器拒絕重送，仍有 runner 成本。
舊重送綁來源 run／attempt／PR head/base；PD-23 的接收端令 recovery payload 全部 skip，完整重跑須走 `pr:ci`，不把舊 marker 當重檢批准。
queued 15 分鐘／事件遺漏不會自行喚醒控制器；watch CLI 的開發機 poller 補掃另案。

現行步驟預算與 job 上限以 ci.yml 與 check:ci-step-budgets 為準；PD-22 當時未調整 self-hosted，PD-35 第二輪改為兩個分支都採相同預算。
hosted 的步驟總和 357＋reserve 3＝job 上限 360 分鐘；主要 static 96、launcher 26、tests 90、build 66 分鐘。
PD-22 當時依五筆完整 self-hosted job 的 56.50–62.45 分鐘，保守預估 hosted 約 **3–5 小時**；PD-35 第二輪已有主責提供的 hosted 實跑對照，依據見下列 decision。
預算檢查逐一驗未啟用與 hosted 分支；completed-run readback 依該次 job 的 runner labels 選預算，缺身分拒絕。
詳見 [PD-22 時間預算](../docs/decisions/2026-10-04-ci-step-budgets.md#2026-11-14sat-pd-22hosted-的獨立保守預算)。
PD-35 第二輪調整後的新 runner 完整 runtime 與各步預算充足性仍須同 head CI 重驗。候選 required CI／
自然 workflow_run 回退都須另驗；既有 fixed-main canary 不代簽。
已 rebase 到 PR-1 launcher split（#1405）：CI static 保留專用 runner，launcher-smoke 獨立執行；
後續 main 前進時仍須重算 workflow digest／step manifest 與 job timeout，再重驗。

#1361：既有 launcher-smoke 消費 deny-read 的 NNP fake witness；static/fake 不產 native qualification。開發機 Tier S/P 與 explicit closure 分開驗收，CI 路由與 step budget 不變。

## Visual Canonical Gate

PD-23：普通 PR push 只讓 workflow 取消舊 run，準備 label 事件才做路徑判斷與原比較；不符合路徑時使用 deferred 名稱。

保留 workflow/check 名稱，現在驗的是 production PR base 對 exact head 的 daily-waiting 視覺回歸，
不是舊設計稿 parity。未啟用時路由 `[self-hosted, jcv-code-dev-ci]`，先保存原生唯讀套件計畫；缺依賴即停止，OS 套件交由受審 root bootstrap。啟用時走 `ubuntu-latest`，跳過 VM 專屬 preflight，沿用 Playwright 的 `--with-deps chromium webkit` 安裝；
兩個必要 viewport 的定位或像素差異會讓 check 失敗，結果與 freeze 每輪上傳；
是否阻止合併取決於 ruleset，本變更不調整合併政策。
範圍、歷史假綠根因與反證方式見 [visual-regression-gate](../docs/runbooks/visual-regression-gate.md)。

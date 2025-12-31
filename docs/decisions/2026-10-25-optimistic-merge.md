# P1 不重疊合併與 main 完整 CI 自動回退

**日期**：2026-10-25(Sun)。**狀態**：本人已核可、跳過審查期；安全網先交付，政策後交付，最後依本任務規格由派工方切換 runner。只有工具 checkout 尚無啟用檔、且共用 journal 不存在時，才維持舊 ancestor 規則；第二支 PR 合入後有明確的 fail-closed 凍結期。

## 本人裁示與生效順序

本人於 2026-10-25(Sun) 約 03:20 經 AskUserQuestion 裁示：

> 改成可以一起合，加安全網（推薦）

選項原文：

> PR 自己 CI 綠、而且改的檔案跟它綠燈之後 main 新合進來的不重疊，就直接合；每次合完 main 自動跑完整 CI，變紅就立刻退回那支。快很多；風險是偶爾「兩支各自沒問題、合在一起才壞」，main 會短暫紅一下再退回。要改規則文件與合併工具，交 Codex 做、Claude 審。

> 做好審過就生效（推薦）

選項原文：

> Codex 寫決策文件、改合併工具與自動退回，Claude 審到 10/10/10、實測過就開始用；決策文件註明你今天核可、跳過審查期。

本情境不是治理 §4 原列的 typo／hotfix／rollback；依上述 owner 明確例外授權，跳過 [治理 §4](2026-05-03-code-rules-governance.md) 的 14 天審查窗。仍須 Codex 實作、Claude 對決策與工具分別達 correctness / regression-safety / coverage 三個 10，保留每輪原文及反駁。先將安全網 PR 依舊 queue 合入、驗其 main push CI；再將政策 PR 依舊 queue 合入。不能先放寬再補安全網。本任務規格要求派工方最後切換 runner，本次不修改 runner 或 VM。現行 queue 寫死 force-with-lease；過渡期使用經審、逐次留紀錄的 GIT_BIN adapter，只將精確已知的 lease push 轉成普通 fast-forward push，其他 push 一律拒絕，仍由原 queue 判 ancestor 與 exact-head CI。

## 合併契約

1. PR exact head H 的 required checks 必須全部 completed/success。沿用即時 ruleset、App binding、本地 required 下限、完整清單、pending 與最新 attempt 的嚴格 oracle；不以 PR 綠色圖示取代。
2. M 為最後一次 fetch 的 main。若 M 是 H 的 ancestor，沿用原規則。若落後，僅 P1/main 可在有效 safety watch 的 ARMED 狀態走不重疊例外。最新連續驗綠 baseline 之後的 first-parent commits 必須少於 3 顆，計數不分入口；達 3 顆時所有入口（含 strict）暫停，待 main CI 消化後再合。
3. B 是 H 已包含、且位於 main 歷史的唯一共同祖先：`git merge-base --all H M` 必須只有一個。現行 CI 明確 checkout H，因此 B 的內容確實在 exact-head 綠燈涵蓋內；不用會隨 main 前進的 PR current baseRefOid 充當歷史證據。若事件 base 比 H 新，這個 B 更保守，會多算改檔，不會少算。
4. PR 改檔為 B..H 的 diff，rename/copy 兩端均計。main 改檔為 B..M **每個 commit 曾碰過的路徑聯集**，保留先改後還原、刪除及 rename 的兩端，不只比較淨差異。任何讀取／歷史不全／多重 base／非 ancestor 關係不明均拒絕例外。
5. 兩集合不交集，且任一集合不含下節全域路徑，才可不 rebase 合併。重疊就要求疊最新 main 重新驗 exact head；不把行號不同當不重疊，也不以作者聲明豁免。pr:queue 只接受固定工具原子寫出的 exact head/main 重疊收據，不以 stderr 字串觸發：從原 head 新建 worktree／branch，rebase 該 main，核原 scope、patch/range proof 與來源未漂移，普通 push，再走可信 pr:create 開替代 PR。原分支與原 PR 保留；新 PR 需要新的 exact-head review／CI，不繼承舊核可或綠燈。準備完成回 exit 3 暫停原有序列，交付新 PR 與 state 收據；衝突、漂移或 mutation 結果不明就停，不重送，不自動關舊 PR或合替代 PR。單支 pr:merge 仍正常拒絕重疊，由 queue 接重驗流程。
6. 採 **squash merge**：每支 PR 一顆 main first-parent commit，方便依 PR 歸因與逆序回退；journal 同時保存原 PR head 和 merge SHA。保留 `--match-head-commit` 與合後 readback，不改為 force push。client 檢查與 GitHub merge 間仍有競態，安全網處理事後整合失敗，不能冒稱 server CAS。平台 strict up-to-date 要求可能仍拒絕 stale head；第二支工具只對通過 exact checks 與不重疊 proof 的 head 加 --admin，覆蓋的是平台同步限制，本機 required-check oracle 仍不可 bypass。限縮靠工具送出前只容許既有可合狀態，或 `BEHIND` 且本次為合法樂觀判定；`BLOCKED`、`DIRTY`、`CONFLICTING`、`UNKNOWN` 一律拒絕，不加 `--admin` 重試；`--admin` 本身不分規則種類。權限拒絕仍 STOP，不重送。

## 一律重驗的全域路徑

以下任一路徑出現在 PR 或 main 新增改檔集合，且 M != B，即視為重疊。此清單與工具 predicate 一致，前綴涵蓋未來新增檔案，不以現有 filename 枚舉留下洞。

| 完整路徑集合（含子目錄及大小寫別名）                                                                                                                                                                                              | 理由                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `package.json`、`package-lock.json`、`npm-shrinkwrap.json`、`yarn.lock`、`pnpm-lock.yaml`、`bun.lock`、`bun.lockb`、`.npmrc`、`.yarnrc*`、`.nvmrc`、`.node-version`                                                               | 指令、依賴、runtime、resolver 會改變所有 PR 的執行環境                    |
| `config/**`，以及任意路徑 basename 含 `baseline` 或 `ratchet`                                                                                                                                                                     | 共用登錄、預算、allowlist 與基線影響跨檔 gate；包含不住 config 的未來基線 |
| `.github/**`                                                                                                                                                                                                                      | workflow、Actions 設定、授權 scope、合併與 CI 語意                        |
| `CLAUDE.md`、`claude.md`、`AGENTS.md`（任何目錄）及 `docs/decisions/**`、`.claude/**`、`.agents/**`                                                                                                                               | 規則及操作流程是所有工作共同契約                                          |
| `scripts/check-*`、`scripts/merge-*`、`scripts/main-ci-safety.mjs`、`scripts/lib/**`、`scripts/ci-*`                                                                                                                              | 驗收及合併機制的共用執行路徑                                              |
| `tsconfig*.json`、`jsconfig*.json`、`eslint.config.*`、`.eslintrc*`、`vite.config.*`、`vitest.config.*`、`playwright.config.*`、`postcss.config.*`、`tailwind.config.*`、`.prettier*`、`.gitignore`、`.gitattributes`（任意目錄） | 編譯、測試、格式、掃描、解析及瀏覽器設定影響全域結果                      |
| 僅根目錄 `tests/setup.js`（vitest `setupFiles`）                                                                                                                                                                                  | 每支測試都載入的共用測試設定                                              |
| `agent-bridge-standalone/**`、`tests/agent-bridge/**`                                                                                                                                                                             | 已退役的 P2 subtree 不在 P1 main 完整 CI 範圍，不能走樂觀例外             |

沒有命中清單仍可能有 caller/schema/語意衝突；不宣稱檔案獨立即語意獨立。

## 安全網與權限

`CI` workflow 的每個 main push 都跑完整 P1 filters（static、tests、build 與既有瀏覽器／證據步驟），不因 docs-only 跳過，main run 依 SHA 分組且不互相取消。push 的 content-boundary、pre-delete、ratchet 明確以 github.event.before 為基準；這個值僅限 event=push，PR synchronize 的 before 是上一個 head，禁止拿來縮小整支 PR 的比較範圍。P2 bridge job 由獨立 repo 負責，兩個 legacy 根已列全域路徑。獨立 `npm run pr:watch-main` 監看每個 exact main SHA，不依賴 queue 程序存活。固定在獨立、已審 worktree 執行，不從待回退 main 載入工具。

repo 現況沒有 Actions secret，ruleset 有 PR requirement，owner bypass mode 是 PULL_REQUEST；不能假設 GITHUB_TOKEN 可以 bypass。回退由本機既有 gh owner 登入建立 PR 並合併，不讀取、輸出或複製 token。[GitHub 官方文件](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) 說明 GITHUB_TOKEN push 不會觸發一般 push workflow，因此不拿它執行回退 merge。

watch 初始化要求目前 main 的完整 push CI 已綠，保存 workflow ID、repo、owner、run/attempt/head、固定工具 digest。狀態與 mutation intent 原子寫入並 fsync，獨立 watch lock／共同 merge lock；啟用設定隨第二支 PR 受版控；已啟用工具找不到 journal 時一律拒絕。journal 預設位於同 repo git-common-dir，所有 worktree 共用。pr:merge、pr:queue、pr:batch 都讀同一份 journal、同一把 mutation lock。watch 的 kernel flock lease 必須仍在、完整成功 tick 的 heartbeat 不超過 90 秒、PID 活著、並有 systemd INVOCATION_ID；任一失效即拒絕所有合併（strict 也算）。常駐 unit source 與 Restart=always 一併交付，安裝、linger、重啟 readback 由切換方在後續窗口完成；未完成不宣稱生效。

| 工具設定／journal／watch                           | 三個合併入口行為                        |
| -------------------------------------------------- | --------------------------------------- |
| 無啟用檔且無共用 journal                           | 舊 ancestor 規則                        |
| 有啟用檔但無 journal                               | 所有合併拒絕，strict 也算               |
| journal 存在但 watch 不健康／非 ARMED／未驗達 3 顆 | 所有合併拒絕，不因缺啟用檔放行          |
| journal、常駐 watch、ARMED 及未驗上限全有效        | strict 可合，第二支工具另可走不重疊例外 |

第二支 PR 合入且工具 checkout 更新後，到派工方完成安裝、init、常駐 readback 前，P1 工具合併會凍結；切換窗口應緊接其後。PR2 合入前的原生唯讀驗證必用**非預設** --state，結束確認共用 git-common-dir 的預設 journal 仍不存在，避免自己擋住 PR2。凍結時既有 owner 平台入口仍是約定外的緊急路徑，不冒稱可消除它。

`ARMED → PAUSED → VERIFYING → ARMED`；異常進 `BLOCKED`。只有實際分配 runner 的 verify-local 出現 pinned manifest 的判決 step failure、其他必要 job 成功、且失敗耗時小於 pinned budget 減一分鐘，才先 durable PAUSED 並鎖內重讀 tip、立刻補償。checkout／setup／detect 等基礎步驟失敗、只有 final guard 失敗、cancel、timeout、skip、startup_failure 與不完整結果屬未證實，進 BLOCKED、拒絕所有合併並通知，不自動重跑或誤判為程式回歸。step 內的 npm 網路／OOM／flake 仍可能造成誤退，這是立即回退的代價。從最近連續驗綠的 baseline 到 tip，對所有尚未驗綠的 single-parent squash PR commits 逆序回退；整批回退是本任務安全網規格中「那支（或該批）」的保守補償：退回已驗樹，不猜哪支語意有錯；至多含 3 支經本工具合入的未驗 PR，外部 bypass 可能超過此界。被連帶回退的 PR 已是 MERGED，要從原 head 另開 PR 走一般重驗，不冒改舊狀態。每顆須對應唯一同 repo/main merged PR；範圍內有 hotfix／no-auto-revert label、未知 commit 拓樸、回退衝突、main/owner 漂移即 BLOCKED，不解衝突或猜測覆寫。

回退分支 tree 必須等於綠 baseline。只對 journal 中的 exact revert head 可用 `--admin --squash --match-head-commit` 跳過當下紅 checks；建立後重讀 PR、main、head，合後重讀 merge SHA、parent、tree。這是補償專用例外，不能由 label/title 或任意 PR 請求。每次 main 紅先在 canonical .tmp/session-coordination.md 留 MAIN_RED 事件，完整 CI 恢復或 acknowledged resume 後另留 MAIN_GREEN，讓歷史告警有結案訊號。紅燈時再建立 issue 並記錄建立成功／未證實；issue 已建立不代表 owner 已收到推播，實際送達另列原生驗收。通知失敗仍先救 main，stderr、journal 與固定工具 worktree 的 .tmp/main-ci-safety-alerts.jsonl 與 canonical .tmp/session-coordination.md 保留待補通知；任何階段轉 BLOCKED 都更新原 issue 或建立新通知；gh 本身無法登入時仍有本機收據。

revert 合併後 main 是新的 SHA。只有此 SHA 的指定 workflow/event=push/branch=main/run/attempt 與完整必要 jobs 均成功才恢復 ARMED；舊 SHA 晚到成功不能解除 pause。回退 CI 再紅不遞迴回退，進 BLOCKED。首次觀察後 10 分鐘未建立 run，或已有 run 卻超過 6 小時未結束，進 BLOCKED 並通知，不回退、不把缺資料當綠。未知 mutation 結果先唯讀 readback，不自動重送；共同 mutation lock 使用 kernel flock 與 parent stdin lifetime，parent 被 kill 後自動釋鎖，保留 lock inode 與 abandoned 收據；正常競爭最多等待 30 秒，不刪別人的鎖。未知 mutation intent 仍保留，使用 reconcile --ack-journal <當下收據SHA256> 只讀對帳：已 merged 且 exact tree/parent 正確則驗新 SHA，證明回退未落到 main 才標 abandoned：尚未送 create、PR 已 CLOSED 且無 merge commit，或 create 結果不明但 exact 回退分支已刪且查無任何 PR；不要求 main 仍等於事故 tip，main 健康由 resume 的 exact current main 完整綠把關。OPEN 的回退 PR 由值班方關閉；create 結果不明時由值班方刪除 exact 回退分支，兩者只是取消、不重送，之後再 reconcile。merge-intent 結果不明仍須讀回終態，不以刪分支當作未合併證明。infra／暫時讀取失敗也會保守停住；值班方可手動 rerun 同一 SHA 的全部 jobs（不能只 rerun failed jobs，避免 attempt 缺必要 job），待 exact current main 完整 push CI 成功，再以 resume --ack-journal <當下收據SHA256> 明確解除。resume 拒絕未對帳的 mutation intent、錯 owner／工具／SHA／CI；不允許改 JSON 強制綠。

由固定工具 worktree 的程式在 rollback-root 下新建回退 worktree，於其中逆序 git revert --no-commit，再以 write-tree／commit-tree／update-ref 建立單一回退 commit、普通 push；只在此補償 subprocess 指定 core.hooksPath=/dev/null，避免待回退版本的 hooks 參與救援，不套用到一般 PR。回退 PR 與舊 main push CI 仍可能排在單 lane 前面，這會延長恢復時間；先交付安全網時新增的 main CI 也會增加過渡期負載，不假稱立即恢復或零成本。

常駐 unit 的 node 使用明確絕對位置，工具 checkout 以 git worktree lock --reason main-ci-safety-pin 保留，不能由 sandbox GC 刪掉。受審工具升級須先停止 watch，僅在 ARMED、pending 空、無未確認 mutation、current main 等於完整驗綠 baseline 時，用 repin --ack-journal <當下收據SHA256> --expect-tool-digest <新受審digest> 更新 pin；再啟 watch 並讀回 ExecMainStatus／NRestarts／heartbeat。不得刪 journal 來升級。toolDigest 包含 CI workflow 與 step manifest；修改它們後更新工具 checkout，digest 也會改變，新入口將先拒絕，必須沿上述 exact-main 綠燈與 repin 流程遷移。queue、pr:merge、pr:batch 都核對 current main 的這兩個 profile 等於 pin，不同即拒絕（strict 也算）；queue 另核判決／重驗依賴的 main bytes；舊 checkout 不當成已完成遷移。改 CI workflow 或 step manifest 時，必須讓舊 pin 與新受審 digest 都能判定同一個 exact current main 的完整 push CI 成功，才可 repin（例如先新增 job／step、repin 之後才移除舊的）；任一方判不了就停在拒絕或 BLOCKED，只能走約定外的 owner 入口處理，不宣稱契約內可以遷移。

工具是約定，不是平台強制。web UI、裸 `gh pr merge`、其他機器／未切換的舊 runner 仍可繞過；本次不改 ruleset 或 owner bypass，不宣稱競態消失。有效 watch 未啟動時新例外不開放，兩 PR 合入與派工方切換 runner 是不同驗收狀態。

## #902 反例與 07-29 保留範圍

2026-07-29 的 #902 落後 main 一顆 commit，綠燈沒包含該 commit。新規則仍要求 exact-head check；若那顆 main commit 與 #902 同檔，或任一邊含全域路徑，即擋下要求重驗。若完全不同檔，新規則允許合併，這是本人授權的取捨。若各自無誤、組合語意才壞，合後 main 完整 CI 負責發現，watch 暫停 queue 並回退尚未驗綠批次；CI 自己沒覆蓋的語意錯誤仍不能保證發現。

取代 [07-29 決策](2026-07-29-stale-green-and-declared-but-unwired-controls.md) **D3 的「所有 PR 一律 current base ancestor」及「零檔案交集仍一律 JIT」兩段**，限符合本契約者。另為固定 watch 的 exact revert PR 明列 D3 required-check 成功及鐵律 4 pr:create／禁裸 gh pr merge 的補償專用例外；一般 PR 仍不得繞過本機 exact-head required checks；合法樂觀 head 可依前述狹義 --admin 規則覆蓋 server 同步限制。其餘保留：exact SHA required checks、即時政策、本機工具與約定保護等級、owner bypass 限制、宣稱依賴即 scope、CODEOWNERS 教訓、成本歸因、否定命題範圍與端到端 witness 原則。兩 PR 過渡期間仍由 D3 舊 gate 合併。自動回退依賴 owner bypass；將來移除 bypass 前須先換可用補償權限，否則不得宣稱安全網有效。

## 驗收與證據範圍

測試必須包含不交集可合、交集拒絕、全域路徑重驗、rename／先改後還原、缺／錯 CI、watch 中斷、main 漂移、未知 merge readback、queue 暫停、重疊收據觸發替代 PR（原分支與原 PR 保留、不繼承核可與綠燈、exit 3、衝突／漂移／結果不明即停不重送）、CI workflow／step manifest 漂移時三入口拒絕、MAIN_RED／MAIN_GREEN 成對。獨立子程序以實體 Git remote 建立「各自綠、組合紅」，真正 git revert／建立回退 PR／squash readback，外部 CI oracle 執行契約並看到新 revert SHA 綠；不能以 source assertion 當動態見證。拿掉不重疊與拿掉 revert 時，同一 acceptance assertion 必須變紅。真 Git／假 GitHub transport 與 GitHub 原生證據分列，不故意把 P1 main 弄紅。安全網 PR merge SHA 的第一次 main push 完整 CI、真 gh 初始化／watch 唯讀觀察、首次真回退與新 SHA 回綠、常駐 restart、kill -9 三入口拒絕、跨 worktree pause 及 intent-crash 不重送、第一次真實 stale／不重疊合併的 server 接受與正確 readback（D8）、第一次真替代 PR 建立與讀回、reconcile／repin 的真 GitHub 讀回、紅燈與轉 BLOCKED 的真 issue 建立、owner 實際收到推播各自列驗收；缺哪項就標未證，不拿一種證據替另一種。私有合成 sandbox 的 hosted job 若被帳戶限制拒絕，保存負收據，不改付款／runner，也不冒稱 GitHub 回退成功。

當輪真實待合 PR 唯讀快照、分類、exact head/checks、Claude 各輪原文、mutation 與 PR IDs 收在指定交接；回放不執行那些 PR 的程式或擅自合併。預期 16 支與實際 open 數不同時記錄差異，不挑選成想要的數目。

## 效益、回退與交付界線

每 SHA 完整 CI 不取消。設計上可省逐支 rebase 的重驗，但本輪對 main 3645a679 的 16 支唯讀回放中，15 支落後 main 全須重驗，例外可合為 0；#1522 已含最新 main 但 CI 未完。#1531、#1540、#1541、#1542 只因 main 側全域檔被擋，其中當時 exact checks 全綠僅 #1540。最近 50 支已合 PR 有 7 支 PR 側未命中全域路徑，這不是可合率；package.json 命中 23/50，gates 類（scripts/check-\*、scripts/lib/\*\* 等）命中 24/50。本清單短期可加速案例有限，不自行豁免本任務規格列為一律重驗的登錄檔。單 lane 的長期吞吐仍受完整 CI 時間限制，3 顆上限只容許有限先合後驗。平行 lane 的效益另案實測，不宣稱加速必定等於 lane 數。政策 PR 附當輪 16 支及最近 50 支已合 PR 的全域清單命中統計，不為提高數字偷偷豁免 ratchet。

影響僅 P1 合併工具與 CI，其他 repo、runner／VM、正式部署不在本次操作範圍。退出方案：先在有未驗主線的情況下完成回退或取得 exact-main 綠燈，再由切換方停用新入口並回到已 pin 的 ancestor 工具；main push CI 保留。不得只刪 journal 或停 watch，留下尚未驗綠的 main。

三個 code review 維度與 Live-Readiness 分開報告。程式／決策已審、合成動態見證及 main 自然 CI 各證其範圍；第一次真 GitHub 回退和常駐窗口未過時，Live-Readiness 仍未證，不宣稱新政策已啟用。

## 2026-10-30 修訂：機械等價審查與有界 global lane

本人本輪指示：

> 「replacement 如果只是純 rebase、沒有衝突、generated 檔照既有 resolver 可以 deterministic 重生，它的等價審查其實是機械工作，該用 runner 跑，不必每次派 LLM（鐵律 15）」

> 「機械等價判準（range-diff patch 相同、沒有 conflict、resolver 重生 byte 相同，而且逐 key 不比任何一邊寬鬆），符合就自動視為 review PASS，不符合就照舊人工」

> 「禁止：放寬任何檢查」

以上狹義修訂合併契約第 5 條的新 replacement 等價審查與 queue 接續方式；原文保留。global 路徑判定、來源內容批准、scope、安全 watch、每個新 exact head 完整 required CI、latest attempt/App binding、main 漂移與未知 mutation 不重送等規則全部保留。機械 PASS 是新 head 的等價審查收據，不是 GitHub approval，也不是 CI 綠燈。

獨占排程適用可信 refusal 中 **global 非空**；只有 **shared paths 為空** 才能自動等價 PASS，shared 非空強制人工語意審查。原 scope/body/head/main 身份皆須穩定；真 rebase 無衝突、完整 range-diff 每列均為 `=`，既有隔離 merge-tree projection 相同，不接受 drop。只支援既有 raw-number hash-only resolver：在兩個獨立 snapshot 重生並跑原 checker，兩次結果與 final baseline blob 必須逐 byte 相同，第二次不能再 fold。原 rebase head 與 final head 的其他 bytes/modes 必須相同。四樹的 scripts、非 raw baseline 的 config（含 census/dispositions）、CI、package/lock、hook 與 parser 設定固定；其他 generated/baseline/ratchet 變更轉人工。再獨立核每個 debtKey 的 candidate count 不高於 source 與 main 的較小值，缺 key 為零，摘要必一致。key-min 的對抗 resolver fixture mutation 是額外防線證據，不冒稱原生 checker 接受增債的端到端案例。政策或機械資格不符而舊路徑仍安全者，仍走原人工 replacement/exit 3，保留有界 CI 窗口，原 source 不自動 follow。metadata 的 MANUAL tag 不是人工批准。

任何 worktree add/rebase 前，以 object DB 查 main..source 的每顆 commit（含 root、merge 各 parent、rename 兩端）；曾碰 `.husky` 即停，並核 main 無 tracked `.husky/_`、hook root 非 symlink、core.hooksPath 是原 `.husky/_`。不關閉 hook 或跳過既有檢查，避免中間 commit 加 hook 再刪的執行旁路。

本地準備在 reservation 外完成，不 push、不 create。舊 scope/native range/clean gates 全過、來源/main 仍穩定，即在既有 safety lease 下，以最多一秒的專用 guard 原子 reserve；guard 只做本機 metadata/fsync，不做網路、等待 CI 或 spawn child。lane metadata 位於 git-common-dir 的獨立目錄，跨 worktree 共用，不改 safety journal。reserve/bind/release 和三個一般合併入口（queue、merge-pr、batch）使用同一套 admission；原 safety lease 持至 merge readback，watch 補償不受 lane 阻擋。helper 本身亦屬 global/pinned tooling。

PASS lane 採兩階段時鐘。reserve 先建立 `awaitingCi`，從 reserve 起給 publication 與 CI 共用固定 **6 小時** `ciDeadline`；這是 owner 核定的政策值，不是實測 CI p95。pending poll 不寫 canonical state、不續期，`active` 仍為空，因此不獨占一般獨立 PR，但同一 global FIFO 的後順位不得 reserve 或提前開始 priority TTL。只有 exact-head required checks、App/attempt、雙方 identity、current main 與 ARMED safety 全部在最新讀回合格後，才原子 activation 並第一次建立完整 **60 分鐘** `mergeStartedAt/mergeExpires` exclusive window；重啟或重複 activation 不延長。merge 前至少預留 45 秒，mutation timeout 留 readback 餘裕。MANUAL 保留舊窗口規則。

每個 exact source head 的兩次額度仍在 reserve 時計入，CI timeout、main drift、換 PR/nonce/session 均不退款；同 request/generation recovery 必須先於 exhausted 判斷，且只讀回、不可重送 publication。`headReadyAt/priorityUntil` 只管 reserve 前資格；awaitingCi 用固定 ciDeadline，active 用 mergeExpires。期限、main 或身份失效即讓位，不替 replacement 再開 replacement；未知 push/create/merge 保留 intent，只讀回、不重送。v2 schema 只可由核對 exact state digest 的顯式 migration 建立；v1 active/history/attempt/TTL/intent/claim 原值全保留，舊 60 分鐘 active 不追溯改成 6 小時。rollback 保留 state/intent 並停止 admission，禁止刪 state 解鎖或用 v1 reader 把 v2 當空 state。

MANUAL candidate 仍採 reserve 起算的舊 60 分鐘窗。人工審完後，owner 必須另開直接 `npm run pr:queue -- --pr <candidate>` 或 `npm run pr:merge -- --pr <candidate> --wait`；只 append LIST/append-when-green 可能被等待中的普通 PR 擋住，不算窗口內可用的交付方法。owner merge 在 transport 前另記 durable intent，未證實時不得用 ack 清掉，來源保持人工對帳停點。

owner 直接入口確認 MERGED/readback 後，在仍持有的同一 safety lease 內只拿短 guard complete，清 active 並進冷卻，不重拿同檔案 safety 鎖。complete 冪等，parent 重複確認不能延長冷卻；release 失敗保留負收據與原 expiry，不重送。MANUAL 到期不進 FIFO、不自動重排；latest confirmed MANUAL candidate 由人工審後明確直接入隊時回 ordinary current-base/CI/safety/source 身份檢查，不能使用舊 lease，其他 active owner 仍會擋它。

每輪結束後 **15 分鐘全 repo 冷卻**。queue 內序列遇讓位仍整串 exit 5，不跳號；外層原 backlog runner 可接下一支無依賴 PR。held source 的真 ancestor 防線涵蓋 yielded/claimed/NEEDS_HUMAN；抓不到 rebase/cherry-pick 等價 patch，不能宣稱排除所有語意依賴。拒絕訊息提供 source、receipt 和 restack 退路。

yield 用單調 sequence 排 FIFO。第一順位首次被 CLI 觀測為「無 active lane 且冷卻結束」才一次寫入 60 分鐘 priority TTL，後順位不提前耗時；之後失敗或 claim 都不續期。helper 的一次性 claim token 防 runner 原地重選；只有新的 durable yield sequence 才能重排，至少延後 15 分鐘。STOP、失效或 TTL 到期轉 NEEDS_HUMAN，清優先權。每個 exact source head 最多兩次成功 reserve；準備失敗不增次數，但受固定 priority TTL 約束。sequential runner 若正在等普通 PR CI，仍可能錯過 TTL 而轉人工，不保證任意排程下無飢餓。

lane attempt 使用 canonical receipt 與 nonce。從未寫 push-intent 的純本地失敗可另開 nonce；寫過 intent 的同 tuple 永遠只讀 recovery。若 main 未變，讀回證明原 source/body、OPEN replacement/head/body、機械 receipt digest 與同 M/H 都相同，可在冷卻後以新 generation 重綁既有 candidate，計一次 reserve，零 push/create；同一 H 仍讀最新 exact-head CI。失效 candidate 僅按已登記的 PR/head 比對，不用 branch prefix，舊人工 replacement 不受誤擋。NEEDS_HUMAN 可用 `--ack-lane-receipt <當下完整state SHA256>` 把 source 或最新 candidate 退回人工舊路徑。v2 先依該 PR 編號篩出可確認的 needs-human entry；多筆時優先選 source head 或最新 replacement head 等於遠端 head 的紀錄，仍多筆就拒絕猜測。真正確認始終用 entry 保存的 source pr／head；唯一可確認紀錄即使遠端 head 已變也可確認，後續合併仍須重新通過原 admission。v1 只認 source PR 編號，不接受 candidate PR 別名，並沿用下述有證據的 legacyPending 出口；ack 不重設次數、TTL、冷卻，不承認機械 PASS。no-op poll 不寫 state 或新增 receipt，因此 `--ack-lane-receipt` 不必為空轉輪詢暫停 runner；真正的狀態轉換仍會讓舊 digest 失效。

worker 最長 60 分鐘（兩次 22 分鐘 refresh 加 Git 餘裕），不含 parent 的 CI 等待；reserve 前至少剩 10 分鐘。已啟用 lane 的暫時性準備/排程結果回 exit 5，舊路徑也無法安全交付者回 exit 6，未知 mutation 回 exit 1。未 init 保留原 exit 語意。

啟用是操作者明確執行 `node scripts/global-path-lane.mjs --init`；reserve 永不自動 init。切換須先核受審工具與 runner patch、由 owner 套 patch，再另案 init/native 驗收。本案只交付 patch，不操作 runner、queue-head、營運 state、watch 或 VM。state/marker 存在卻缺失或損壞時 fail closed；禁止刪目錄重設。恢復先封存壞 bytes/SHA，核最新 immutable receipt，另一方複審後以 `--recover --ack-broken-sha <SHA256> --candidate <file>` 安裝；候選必逐 byte 等於最新 archive pointer，無法證明完整即停，不清計數/intent。

設計收斂與反駁在 `.tmp/global-path-lane/design.md`、`review.md`（Claude R4 與 R6 設計均 10/10/10）。實作、真 Git/真 flock/假 GitHub transport 與 mutation 收據各列範圍；本地通過不等於 live lane、runner patch 已套或已上線。回退方式是保留既有 state/intent，待窗口結束與對帳後由 owner 停用新入口，回到原人工 §5；不得以刪 state 解鎖。

實作複審 R1 修補：MANUAL／NEEDS_HUMAN／done 是 automatic yield 的終態，MANUAL source 在不同 main 重入亦不能重開窗口；reserve 只有 code 5 可暫時讓位，code 3／6 不回 FIFO。reserve 後、任何 publication intent 前的失敗會清 active 並進冷卻，普通 admission 即可恢復；attempt 缺失視為未知而拒絕新 publication。ancestor 遇 object 不可讀仍拒絕；唯有 Git 明確回報該 source commit missing、repo 非 shallow，且候選與 main 的完整 object graph 可讀時，才能證明它不可能是候選祖先而略過該筆，避免已關 PR 的 GC 遺留紀錄永久阻擋無依賴 PR。真 Git A→B／獨立 C／source GC，以及直接 MANUAL queue 接實際 merge CLI 的 fixture 分別驗證。

## 2026-11-12 修訂：CI 等待不占 exclusive window（#1662 A）

> 2026-11-17 PD-34 修訂：本節「global FIFO 不跳號」對 CI 等待者的限制，由 [CI 等待與合併窗口分開](./2026-11-17-global-path-lane-ci-wait-separate-from-merge-window.md) 取代；準備 FIFO 與其餘安全門維持。

本次採既有 A1–A6 設計。2026-11-09 設計收斂門檻為滾動 14 天至少三個去重 episode；2026-11-07 至 2026-11-11 已有 #1658→#1659、#1682→#1685、#1707→#1712、#1713→#1717，owner 因此核定施工。上面的兩階段時鐘取代原「reserve 起 CI 也吃 60 分鐘」契約，並不放寬 required checks、來源批准或 safety。

| 階段              | 固定期限與持久狀態                                              | 可以進入下一步的條件                                                                                                                                            |
| ----------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| reserve 前        | 原 FIFO／priority TTL；本機準備不消耗 attempt                   | 原 scope、range、機械等價、main 與 safety 合格                                                                                                                  |
| `awaitingCi`      | reserve 即扣一次，publication／CI 共用固定六小時；`active=null` | 同一 request/generation、最新 exact-head required checks 全 completed/success、App/attempt、source/candidate identity、current main、ARMED 與至少 45 秒讀回餘裕 |
| `active`          | activation 原子建立一次完整 60 分鐘；其後不續期                 | 同一套 final admission 再確認，寫 merge intent，最多一次提交與讀回                                                                                              |
| timeout／已知失效 | 依原讓位／人工規則，保留 attempts/history/intent                | 不退款、不透過重啟換 request 續期                                                                                                                               |

`--observe-ci-once` 是純讀取模式，只回報 CI，不能 activate、建立 merge intent 或合併；`--check-only` 也零 activation。queue 預設跟隨 canonical 階段期限；明確較短的 `--wait` 或總 `--deadline` 用完回 exit 7 和 `lane-observation-ended/v1` 收據，只結束本次觀察，保留原預約。讀取暫時無法證實也不能冒充 CI 失敗或重新預約。暫停後可接續的 `lane-poll` 收據必須帶同一 generation、外層 deadline、phase 與 phaseDeadline；所有非終態收據都只作恢復提示，包含 `lane-observation-ended/v1`：舊 phaseDeadline 可能已被同世代的 activation 取代，不先據此拒絕讀回。下一輪在固定外層 deadline 與原 generation 約束下讀 canonical phase／merge intent，不能以舊 checkpoint 蓋過較新的未知結果。最後一次核對才發現的已知 CI 失敗／錯 identity，也必須在原 generation 與 safety lease 下轉人工並釋放預約、保留額度與固定冷卻；重複讀回不續冷卻。未知 merge intent 只讀對帳，不能轉成可重試收據。main 漂移讓位；整串仍序列、global FIFO 不跳號，未新增 pipeline。batch 的一般 integration PR 仍走同一 admission；組裝前與持有 safety lease 的最後 admission 都逐一核對所有 members；已登記的 replacement 不能藏在新的 integration PR/head。已登記的 replacement（含 active owner）須交 merge-pr 的 source identity／activation／intent 流程，不能從 batch 繞過。

離線 runner patch 使用每次 queue entry **10 小時**的總 deadline；這是政策預算：worker 60 分鐘、main health 兩輪共 44 分鐘、CI 360 分鐘、merge 60 分鐘，另留 76 分鐘準備、網路與 readback。尚未 reserve 就已讓位的排隊時間不消耗下次 entry 的預算，普通 PR 同一 head 日後重排亦重新起算；已持有 reservation 的非終態重啟則從收據讀回原 deadline/generation，不續期。只有已知 `global-lane-follow/v2`、`lane-yielded`、code 5 才回到新的 canonical admission，允許原 exact head 使用尚未耗盡的第二次額度；未知結果或人工終態不得重 reserve。exit 7 只按結構化收據續讀同 generation，以 `--lane-generation` 固定續作身份，並傳入真正合併子程序及原子 activation；世代改變即停。

每個 source head 使用 `$TOOLS/receipts/$pr-$expected_remote.ndjson` 的獨立收據；自己的壞行仍拒絕，不讀其他 source 的 journal，所以不會因別支 PR 的壞行全域停止。既有共用收據的交接由 owner 在套用窗口先對帳，不能忽略尚未確認的舊 reservation。普通 PR 保留 `--wait 300`；global 的非終態收據在同一總 deadline 內續讀。parent timeout 比 child 的固定 deadline 多留 30 秒，讓截止後的 readback 完成；這段餘裕不是延長 CI 或合併授權。已登記的 lane 失敗不走舊 stderr 字串觸發的 rerun/rebase。patch 以既有 ignored runner 的 SHA256 pin 產生，先由 owner 審查再另案套用，本次不改 live runner。

v1→v2 必須先由 owner 核對受審工具、runner patch、現況收據與 digest，在同一 safety lease／短 guard 下用 `--migrate --ack-state-sha <exact SHA256>` 顯式遷移。migration 先掃描全部 legacy PASS／未 bind history；未知 publication、缺檔、壞 journal 或身份不符即在寫入前拒絕，保留原 bytes，須先對帳或走既有 explicit manual acknowledgement。只有 terminal、無 claim／merge intent／stopAutomatic，且 journal 的 schema／source／main 全符、intents 全為 fetch/worktree/rebase/abort 的紀錄，才可證明未 publication，避免缺 candidateHead 的舊紀錄全域阻擋獨立普通 PR。既有人工 acknowledgement 仍有效，不抹除 history 或退款。migration 只換 schema 並記來源 digest，不改任何 history、active expiry、intent、claim、attempts、冷卻或 priority TTL；既有 v1 active 沿原截止，不能追溯變六小時。v2 reader 的 `--status` 不 advance／persist；v1 reader/writer 遇 v2 必須拒絕，不當空 state。

工具隨 queue-head 快轉時，live state 可能仍是 v1。新版 `--claim-next` 對 v1 只讀、回空 stdout 與 rc 0，並在 stderr 明記停止領取全域工作、普通佇列繼續、仍須顯式遷移；不 advance、不 persist canonical state。凍結 runner 會清掉成功的 stderr，因此同一提示另存於 lane 目錄 `compatibility/<state digest>.json` 的獨立診斷收據，已存在即沿用；診斷寫入採 best-effort，失敗只在 stderr 告知，仍回空 stdout 與 rc 0；它不改 state、tip 或 canonical receipts，也不是 admission／merge 授權。stdout 仍保持空字串，避免 runner 把提示當成 PR 編號。若舊工具已領取工作、driver 執行期間才切換，新版 `--finish-claim` 只對仍存在的同 token 回報現狀與 digest，明記 readback only，不改 claim／結果；陌生 token 仍拒絕。這讓切換中的 runner 也能繼續普通佇列，舊 claim 留待明確對帳後確認或遷移。普通 PR 的直接與 batch admission 不套用 v2 才有的「缺 candidateHead 的未知 publication 全域隔離」，其餘舊有 active 獨占窗與 source ancestry 保護照舊。全域 source／已登記候選仍拒絕自動重入，reserve／其他 writer 仍明確要求遷移。因此合併不以 owner 事先排空或停 runner 為前提，也不會因 v1 writer 拒絕而讓整支 runner 退出。

owner 用 `--migrate-preflight` 唯讀檢查；不需 digest、不取 safety lease、不推進期限、不寫 state，回報當前 digest 與每個未解 history 的 source／generation。這是當次快照，真正 migration 仍在原鎖內重驗所有 history 與 exact digest。非終態 v1 的 waiting／claimed／active 未 bind entry 有明確出口：owner 先只讀對帳，確認沒有仍在工作的舊 worker，再用 `node scripts/global-path-lane.mjs --ack-legacy --pr N --head <recorded source SHA> --ack-state-sha <exact SHA256>` 確認該 source；身份只取 entry 自己保存的 pr／head，來源 PR 已關或 head 已變都能確認，不查遠端、不取 merge 權限。`merge-queue --ack-lane-receipt` 在 v1 也以 entry 的 head 執行同一 metadata-only 操作，成功即結束，不再進入 preflight、main health 或合併；v1 先篩出 needs-human 或有證據的 legacyPending entry；同一 source PR 仍有多筆可確認 entry 時拒絕猜測，改用新 CLI 明列 head，一次也只接受一個 source PR。程式另要求最新 history 未 bind；更早已 bind 的紀錄保留，每筆未 bind 的 journal 都須 schema／source／main 全符、intents 僅 fetch/worktree/rebase/abort，並拒絕 merge intent／stopAutomatic。自己的 active 尚未到期時一律拒絕（O2），到期後才可確認未 bind 的窗口；別人的 active 尚未到期也拒絕，已到期則不阻擋，但保留那支 entry／active 原樣，遷移後由 v2 的 advance 處理；缺檔、身份不符、未知或 publication intent 一律拒絕。成功只把該 entry 記為 manual acknowledgement、釋放該 claim／未 bind active；history、attempts、sequence 與原期限均保留；清掉自己的過期 active 前，冷卻至少補至原 active.expires 加 15 分鐘，已有更晚的 cooldownUntil 則取較晚者，不從確認時點重新起算。再以新 digest 重新預檢及遷移。沒有 reserve history 的 entry 同樣不增加額度。這個顯式 v1 出口不放寬 v2 的終態要求，也不把人工確認當成新 publication 授權。

push／create intent 未綁定、或 journal 缺檔的 v1 紀錄屬於發布狀態不明，會一直擋住遷移，需要另案受審的對帳工具，不能靠 ack 清除。owner 合併前須先用 PR checkout 跑一次 `--migrate-preflight`，合併後盡快完成有證據的 ack 與遷移。

回退先停止新的 admission 並保存 canonical state、tip、immutable receipts 與 attempt intent，由 owner 對帳尚未確認的 publication/merge；不能把 v2 直接交給 v1 writer，不能刪 state／減 attempts／清 intent 來解鎖。尚未 migration 時，新版工具維持上述 v1 相容模式，普通佇列可繼續、全域工作等待顯式對帳與遷移；已 migration 則保留 v2 讀取／對帳能力並回人工流程，降 schema 需要另行受審轉換。本任務沒有執行 migration、runner 套用或正式合併，fixture 證據不等於上線。

publication 尚未 confirmed bind 時，canonical history 仍先保存本機準備完成的 `candidateHead`。PR 號碼尚未讀回也不能讓這個 exact head 當成 ordinary PR 或 batch member 合入；bind 必須與已保存 head 相同，request replay 也不能換 head。其他已證明獨立的普通 PR 仍可經原門檻；舊的未確認 reservation 若缺該身份，先拒絕 admission，直到原 request 只讀對帳完成。這是未知 publication 的 fail-closed 停點，不是重開或延長 CI／合併時鐘。

confirmed bind 後以 PR 身份先辨識 registration，再核對 exact head；同一 replacement PR 的 head 改變必須拒絕並只讀對帳，不能因 head 不符而降為 ordinary PR 或 batch member。這項拒絕不更新 state、不重新 reserve，也不把舊 source SHA 的 ancestry 判斷當成替代身份核對。

admission 的 held-commit ancestry 同時涵蓋原 source、各 generation 已知的 prepared/replacement head；換 PR 號碼、或其可證明的 Git 後代，不能把尚未進 main 的候選當成獨立普通 PR。batch 在組裝前與最後 safety lease 內逐一執行同一門檻，仍保留已審最新 MANUAL/ack candidate 的原普通直接入口。這不宣稱識別未知的 cherry-pick／語意等價變更。

CI 輪詢的結構化觀測收據保存原 generation、固定總 deadline 與當時 phase deadline，供 driver 在 pending 期間 kill/restart 後接續。收據只是恢復提示，不是 activation 或合併授權；cached CI phase 可能已轉 active，queue 必須先讀 canonical phase/intent，再沿原世代續作或停止。只接受已知觀測 schema/status，未知、拒絕、身份錯或總期限餘裕不足仍停止，不重開預約或重送 publication。

Claude L3 R1 修補：CI 到期、priority 到期及最後 admission 的已知拒絕，保留既有 claim token，直到 backlog runner 的 `finish-claim` 消費該終態；不能先清 claim 讓 runner 在收尾時退出，阻擋後續無依賴 PR。worker 的暫時讓位只傳本 attempt 已持有的 generation，未擁有者不能借用讀到的 canonical generation 釋放別人的預約。第一次 required-check 判決為 pending 且沒有 wait 參數時，直接 merge 入口回 pending、保持預約，不當成 CI 失敗。

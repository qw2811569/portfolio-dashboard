# merge-pr 讀 GitHub 的邊界：有限重試、嚴格形狀、合併只送一次（#1139）

- **日期**：2026-10-04(Sun)
- **狀態**：Adopted（設計 R0–R25 Claude／Codex 雙簽；Codex R25 原文：「第②項簽核：GO。整份設計可進實作。」「剩餘設計保留：無。」）。實作複審 R27（8.5／9／8）退回五項，已補：30／15 不可由環境覆寫、時間變數先驗、清單完整性（`total_count`）、合併原文逐位元組與不完整時不印片段、獨立的葉子型別規則。複審 R29（10／9.5／9.5）：欄位規則改依 schema 名＋欄位路徑，不看受測葉子——已補。複審 R31（10／9.5／9.5）：合法值候選不全、沒核對投影值有沒有被改寫——已補（只加測試，production 不變）。
- **上游**：[2026-07-29-stale-green-and-declared-but-unwired-controls](2026-07-29-stale-green-and-declared-but-unwired-controls.md)（merge-pr 為什麼存在、exact-head 判定）。本檔只改「怎麼讀 GitHub、讀不到怎麼辦」，判定規則本身不變。
- **討論全文**：`.tmp/merge-pr-transient/discussion.md` R0–R25（本機，不進 git）。issue：#1139。

## 1. 問題

`scripts/merge-pr.mjs` 把任何 `gh` 非零都丟成同一種 `Error`，沒人接：一次 TLS handshake timeout（#1136，2026-09-11）或 connection reset（#1233，2026-10-01）就讓整支以未處理例外結束，`--wait` 的 90 分鐘預算白費，`merge-queue` 停在那支 PR。設計審查一路往下挖，又找到同一類「程式讀到的值跟 GitHub 送的不一樣」的缺口：

- ruleset 讀取失敗會被 `main()` 的 catch-all 變成「空政策」，帶 `--require` 時就以使用者給的名字放行，可能漏掉 server 端要求的 check（R3）。
- ruleset 只讀 `first:10`／`first:30`，沒有 `pageInfo`，超過的部分靜默截掉（R10）。
- `JSON.parse` 對重複鍵只留最後一個；`{"nodes":[<required>],"nodes":[]}` 讀成空政策（R11）。數字先被捨入：`15368.0000000000001` 變成 App 15368（R13）。
- `String(...)`／`Number(...)`／樣板字串把單元素陣列 `["completed"]` 變成 `completed`、把 `["2099-…"]` 變成可排序的時間（R15–R16）。
- `gh pr merge` 的 stdout 在讀回前就印出，讀回失敗時終端仍先顯示「Merged pull request」（R5）。

## 2. 契約

**A · 讀取重試（只限讀）**：`scripts/lib/gh-projected.mjs` 的 `readProjected(args, SCHEMA, clock, what)` 是 merge-pr 讀 GitHub 的唯一入口。同一個讀取最多 4 次（首次＋5／15／30 秒後各一次），只看**失敗那次的 stderr**：

- 暫時性（重試）：`net/http: TLS handshake timeout`、`: connection reset by peer`（兩者是已觀察的事故字樣）；`net/http: timeout awaiting response headers`、`: i/o timeout`、`(HTTP 502|503|504)` 與 `gh: HTTP 502|503|504`（候選）。裸 `503`、單字 `EOF` 不算。
- 限流（不重試、直接拒絕）：`rate limit exceeded`、`secondary rate limit`、HTTP 429。**一般 403 不是限流**（ruleset 讀取可能因方案回 403，要保留原因）。
- 其他（404、一般 403、422、auth exit 4、沒見過的字樣）：不重試、拒絕並保留 stderr 末行。本機啟動 gh 失敗另列「不是網路問題」。

**B · 單一預算**：`main()` 在第一個讀取前建立一個 clock：有 `--wait N` 就是 N 分鐘，沒有就是 `MERGE_PR_READ_BUDGET_SECONDS`（預設 90）。所有讀取、重試、poll 間隔、mergeState 重讀都扣它；每次 spawn 的 timeout 是剩餘預算。`waitForSettled` 不再自建 deadline。送出合併前剩餘不足 30 秒就拒絕（`--check-only` 不受此限），合併呼叫的 timeout＝剩餘 − 15 秒，留給讀回。**30 與 15 是固定值，沒有環境變數可以改**（R27：原本可以，設成 `NaN` 就撤掉下限照樣合併）。測試只能縮短等待（`MERGE_PR_READ_BUDGET_SECONDS`、重試／poll／重讀／讀回的間隔），這些在任何 GitHub 讀取之前驗證：預算必須是正數、間隔必須是非負數，否則 exit 1。

**B″ · 清單要讀完**：check-runs（`per_page=100`）與 commit status（`per_page=100`，端點預設 30）都只讀一頁；回應的 `total_count` 必須等於這一頁的筆數，否則形狀錯、拒絕——wait、`--poll-once` 與判定三處都檢查（R27：3 筆只讀 2 筆、31 個 context 只讀 30 個時照樣合併；必要 context 的失敗狀態可能就在沒讀的那一頁）。翻頁不在本次。

**C · ruleset：讀完且形狀全對才算政策**：查詢兩層 connection 都 `first:100`＋`pageInfo`，任一層 `hasNextPage` 就拒絕。每一層鍵集合必須**剛好**等於查詢（GraphQL `exactObj`）；`enforcement` 只能是 `ACTIVE`／`DISABLED`／`EVALUATE`（只有明確的非 ACTIVE 才略過）；`parameters` 依 `__typename` 選分支後整個物件再驗，非 `RequiredStatusChecksParameters` 只能有 `__typename`；`context` 是沒有首尾空白的非空字串；`integrationId` 是 null 或 signed 32-bit 整數。頂層必有 `data`、有 `errors` 就拒絕、`extensions` 可有但必須是物件。
**行為改變（Codex R5 明確簽）**：ruleset 讀取失敗或形狀不對時，帶 `--require` 也**拒絕**（以前放行）。`--require` 只補「讀完、形狀對、但一條都沒有」的有效空政策（jcv-self-media 目前就是這個形狀，不受影響）。範圍：只讀 ruleset 投影，不讀 legacy branch protection 的 required checks，所以「讀完」只指 ruleset 投影。

**C⁗ · 嚴格 JSON**（`scripts/lib/strict-json-projection.mjs`）：逐字元照 RFC 8259 解析；物件的鍵**解開跳脫後**重複就拒絕（`"n\u006fdes"` 與 `"nodes"` 算同一個）；結尾有多餘內容拒絕。數字只有「整數寫法且在 ±(2^53−1) 內」才變成 JS number，其他（`1.0`、`1e0`、`15368.0000000000001`、超大整數）變成凍結的 `JsonInexactNumber`，沒有任何數字葉子接受它；沒被用到的欄位裡有小數不影響。

**D · 宣告式投影與模組邊界**：七個 schema（`PR_VIEW`、`PR_IDENTITY`、`CHECK_RUNS`、`COMBINED_STATUS`、`MERGE_STATE`、`AFTER_MERGE`、`RULESETS`）是資料不是程式。葉子只有字串、可為 null 的字串、40 位小寫 SHA、安全整數、32 位元整數、布林、列舉、時間字串或 null、context 字串、GraphQL 名稱；**沒有「任意值」**。REST 用 `obj`：沒宣告的鍵不讀不帶出，宣告的鍵缺了就拒絕。輸出遞迴凍結、只含宣告的鍵。merge-pr.mjs 只從 `gh-projected.mjs` 拿投影值；測試釘住它的匯出清單，並要求 merge-pr.mjs 不出現 `JSON`、`parseStrictJson`、`ghRead`、`spawnSync(GH`、`GH_BIN`、`strict-json-projection`。**威脅模型（Codex R21 簽）**：這擋的是「改 merge-pr 時順手解析一份 stdout」這種不小心，不擋 `globalThis['JS'+'ON']` 這種刻意混淆——那是 code review 的責任。

**D · 出口**：任何讀取失敗都是 `MergePrReadError` 的子類，頂層印一行 `[merge-pr] REFUSED #N — 〈類別〉：〈原因〉`、exit 1。wait 迴圈與 `--poll-once` 都不接錯誤，所以壞回應永遠不會被當成「還在跑」；exit 3 只代表 `--poll-once` 真的 pending。其他例外印 `INTERNAL ERROR（merge-pr 程式故障，不是 GitHub 的回應）`。

**E · 合併只送一次**：`ghMutate` 送 `gh pr merge` 恰好一次、永不重試，輸出完整暫存（16 MB 上限）。之後最多讀回 3 次（OPEN 可能還在收斂，間隔 5 秒）：讀到 `MERGED` 才 exit 0，並且**這時才**印 gh 的原文——**逐位元組**，不 trim、空白也照印（R27）；超過上限、逾時被中止或程序沒有正常結束，就只說「沒有完整保留」，**stdout／stderr 一個片段都不印**（R27：exit 狀態那一行原本會帶 stderr 末行）；`CLOSED` → exit 1「PR 已關閉，沒有合併」；讀回失敗、形狀不對或 3 次仍 OPEN → exit 1「合併結果未證實；不要重送，先只讀確認」，gh 的原文只以標了「（未驗證）」的末行出現。

## 3. 驗證

- 端到端（`tests/scripts/merge-pr.test.mjs`，假 gh 依路由逐次回應、原始 bytes 原樣吐出）：暫時→成功的五個讀取點、每條暫時字樣、永久錯誤只呼叫一次、限流、4 次暫時用完、`--poll-once` 用完是 1 不是 3、等待中的壞形狀、兩種預算用完且不超時、合併 12 支（含逾時、17 MB 輸出、預算不足 30 秒；每支都斷言 `pr merge` 恰好一次或沒有送）、ruleset 23 種壞形狀（帶 `--require` 都在讀 check-runs 前拒絕）＋2 支對照、REST 錯型值 16 種＋1 支對照。
- 引擎（`tests/scripts/gh-projected.test.mjs`）：匯出清單、merge-pr 的字面掃描、嚴格解析的拒絕與數字分類、七個 schema 的每個葉子 × 一組候選值（由 schema 本身走出葉子位置，新增欄位自動進矩陣）——**該收還是該拒，由測試端獨立的欄位契約表決定（schema 名＋欄位路徑 → 型別），不讀受測的葉子、也不看它外面有沒有包 nullable**（R27：原本用受測的判斷篩候選，五種放寬都沒被抓到；R29：改用獨立規則後仍依受測的葉子選規則，把欄位改宣告成可 null 時照樣通過），兩個方向都驗；候選值涵蓋契約裡每個列舉的全部成員（PR 狀態三個、enforcement 三個）與含數字的 SHA，判成該收的值投影出來必須跟輸入完全相同（R31：`DISABLED` 從沒進候選、SHA 正規式漏掉數字、合法的負 int32 被改寫成 0，都沒有任何測試變紅）；表裡沒有的欄位、或表裡有但 schema 沒有的欄位都算失敗；投影輸出的每個葉子也過同一套獨立規則；REST 額外鍵不帶出、GraphQL 任一層多鍵都拒絕。
- 自我 mutation 30 顆（拆掉重試分類、限流分類、空政策 fallback、分頁檢查、重複鍵、跳脫解碼、數字分類、wait／poll 吞錯、預算、重送、提早印 stdout、30 秒下限、讀回 catch、讀回次數、輸出完整旗標、exactObj、errors、typename 分支、時間戳、SHA 大小寫、裸 503、EOF、app.id、status／conclusion 型別）全部變紅。M23（拿掉 `errors` 專屬檢查）是**拒絕語義**等價的 mutant：`errors` 鍵同樣會被「頂層多了沒宣告的鍵」擋下（同一個形狀錯、exit 1、不合併），所以只用訊息釘住由哪條規則說話——這不算多殺一顆會漏合併的 mutant。R27 之後另加 12 顆：Codex 的 N01–N05（放寬五個葉子）與這輪每條新防線各拆一次，全部變紅。R29 之後再 4 顆：欄位改宣告成可 null（Q04）、int32 只收非負（Q03）、`integrationId` 拿掉 nullable、schema 少一個欄位，全部變紅。

## 4. 已知缺口（不在本次範圍）

- 翻頁：清單超過一頁時現在是拒絕（B″），不是讀完再判；要支援大於 100 筆另開。
- **既有的排序問題（parent `c9d8d68d` 也一樣，不是本次引入）**：同名、同 App 的 run，舊的 success 有時間、新的 queued 的 `started_at`／`completed_at` 都是 null 時，null 排在最舊，會選到舊的 success（Codex R27 以本 commit 與 parent 各跑一次確認）。**已修（followups #31）**：判定時同名、同 App 的 run 只要有任何一筆 `status` 不是 `completed`（queued、in_progress、waiting…），這個 required check 就判失敗、不合併，不再交給「挑最新一筆」；未綁 App 的 context 看所有同名 run。status 判準跟 `--wait` 的「還沒好」一致，但 App 範圍不同：等待看所有同名 run（不分 App），判定只看 expected App 的（未綁 App 時看所有同名）——這是 parent 就有的差異，不在本次修改範圍。**孤兒 run 怎麼解除**：卡在未完成的那一筆會一直擋，再補一次成功的重跑**解不開**（任一未完成就擋）；要在 GitHub 把那筆取消或讓它跑完。**仍在範圍外的競態**：判定最後一次讀 check-run 清單之後、GitHub 真正合併之前有人按重跑，本工具看不到（跟 base 在最後一次檢查後前進同一類；但工具的收尾那行**只提醒 base**，check-run 讀後的窗口只寫在本段，不會印出來）。commit status 也一樣：判定只保證各自最後一次讀取時看到的值，讀完之後才變的狀態看不到（這點是從程式碼的讀取順序推得，沒有做讀後變更的動態注入）；等待最後一次讀完到判定重讀之間的重跑則會被判定擋下（有測試）。
- legacy branch protection 的 required checks 沒讀（見 C 範圍）。
- `checkBaseAncestor` 的 `git fetch` 不在讀取預算與重試範圍；它失敗本來就是乾淨拒絕。

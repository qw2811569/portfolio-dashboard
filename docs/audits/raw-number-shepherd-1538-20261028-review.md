# Stage 1 · exact-subject 窄審（round2-1538-on-1578-20261028）

- Reviewer：Claude Code，actual Anthropic model **Claude Opus 5.5**，model ID `claude-opus-5-5[1m]`（ledger `reviewerModel` 可寫 `claude-opus-5-5`；`modelFamily` 判為 anthropic）
- Implementer：Codex（openai family）；兩者 `independentModels` 成立
- 審查時間：2026-10-28(Wed)
- 範圍：Stage 1 只審 preview tree `09a42ba2bcfb3b53178d32624d8094b108fd7b96`（#1578 head，尚在 required CI）上的 staged 產品檔＋worktree ledger。**不是 actual-main 驗收，也不是 final-head 驗收**；舊 #1538／#1570 的 review 與 CI 都不轉移。
- 工作樹：`/home/chenkuichen/app/test.worktrees/shepherd-preview-1538-on-1578-20261028`（唯讀，未改任何檔）

## 結論

**三筆 subject 全 ACCEPT。correctness 10 / regression-safety 10 / coverage 10**（只對本 Stage 1 範圍：原 patch 等價性、main 整合保全、3 筆新 exact-subject 綁定）。

## 1. 產品 patch 等價性與 main 整合（以程式核）

- 3 個產品檔 staged blob＝worktree blob＝#1570 `f06bb173` blob：CHIPS `a12b9b87…`、NAV `98001492…`、checker `c55de9a3…`。≠ 原 #1538 blob（預期；原 #1538 基於舊 base `89584ede`）。
- main `09a42ba2` 與 #1570 net base `cfda8837` 的這 3 檔 blob 完全相同（CHIPS `a932c68e…`、NAV `2afc82c4…`、checker `dd1db93b…`），所以 #1570 的增量原樣套到本 preview 不會丟 main 內容。`89584ede` 與 `cfda8837` 都是 `09a42ba2` 的祖先。
- 逐行比對（含 `- ` 開頭的 markdown list 行）三份 diff：原 #1538（`89584ede→f59b4969`）、#1570（`cfda8837→f06bb173`）、preview（`09a42ba2`→staged）各 26 行改動。#1570＝preview 完全相同；原 #1538 與 #1570 只差 5 處，全部可解釋：
  1. 契約 6 §1 那一行：884 只換 kicker（`籌碼面 · MM / DD 盤後更新` → 依契約 0 的「籌碼」三態）；lead 保留 main #1516 已改的「三大法人近 5 個交易日的買賣超（上市）」，原 #1538 那時 base 還是「本週」。這是正確整合，不是改寫 884 原意。
  2. checker 新封印 `df0d529e…`（原 #1538 是 `9c0d5023…`，因 base 文件不同）。
  3. checker 「前一個 digest」與被替換的 EXPECTED 值從 `b7bdecbd…` 變 `aa5b6021…`——main #1516 已把封印推到 `aa5b`，鏈正確。
- 884 原意保全：契約 0（頁名「籌碼」、分析術語「籌碼面」保留、`CHIPS_NAV_LABEL` 單一來源、kicker (a)(b)(c) 三態、後續 code PR 驗收邊界與 mutation 要求、LOCK 不關 #884）、`#884 reconciliation` 頭註、NAV LOCK 的 reconciliation 行與契約 1 `research` 頁名指引，文字與原 #1538 逐字相同。
- main 保全：preview 相對 `09a42ba2` 只有上述增量行，沒有任何刪除 main 既有內容的行；#1516 頭註與 lead、#1543／#1544 NAV `Last reconciled` 與契約 10 都留在 context，未動。
- checker：diff 只有 4 行註解＋`EXPECTED_LOCK_DOCUMENT_SHA256` 常數值；gate 邏輯、anchors 清單、normalize 不變。用該檔匯出的 `protectedLockDocumentDigest()` 重算：main `09a42ba2` CHIPS＝`aa5b6021…`（＝main 舊 EXPECTED），preview CHIPS＝`df0d529e7f3914252580b8d287d6a2347ceb018358b90cccf276b33fe65d171c`（＝新 EXPECTED），`analyzeChipsLock` missing=[]、digestMatches=true，與 `anchor-check.log` 一致。這只證封印／錨點 gate 範圍，**不是 UI 或頁名概念驗收**（gate 自己也印 KNOWN GAP L1：digest 更新是刻意核可語意變更，gate 無法判斷核可對不對——這次的判斷由本審查負責，結論見上）。

## 2. Ledger（以程式核，未 cat 巨檔）

- `config/raw-number-ratchet-dispositions.json`：main 51 events 原樣為前綴（parse 後逐筆相等）；`version`／`policyVersion`／`live`／`helperEntries`／`proposals` 全部未變；只追加 3 筆 `revalidate`，`cross_model_review: null`（未簽）。
- 每筆 `priorEvent` 都是該 censusId 在 main 鏈的最後一筆（各鏈 9 筆：1 retire＋8 revalidate）。
- 新事件 vs prior：`censusId`／`action`／`kind`／`fromEvidenceHash`／`targetRefs`／`contractRefs`／`witnessRefs`／`machineFindings`／`override` 完全相同；`subjectManifest` 只有 NAV LOCK 檔 hash `0b9de3cb…`→`0df09061…`（＝main 舊檔與新檔的 sha256，已實算）；`resolutionHash`、`oracleHash` 未變；`reviewRefs` 換成本輪 `docs/audits/raw-number-shepherd-1538-20261028-review.md`。
- `raw-before-projection.json`（`baseCommit 09a42ba2`，exitCode 1）：BLOCKED 只有這 3 個 censusId（各一筆 `STALE_EVIDENCE` 依賴只列 NAV LOCK，沒有 `resolution-map`、`M1-M4-oracle`、`policy`；加各一筆 `UNOBSERVABLE_ON_NULL`）。另 6 筆是 warning。

## 3. 三筆 subject 逐筆裁決

共同核對（用 repo 自己的 `hash()`、`reader()`、`sourceClosure()`、`TOOL_FILES`，照 `check-raw-number-ratchet.mjs` 的 requiredFiles 規則重算）：
- closed dependency：requiredFiles（unit `src/components/common/AsOfLabel.jsx`＋target＋contractRefs＋witnessRefs＋TOOL_FILES＋`package-lock.json`＋witness receipt 的 consumer module closure）＝16 檔，manifest＝16 檔，missing 0、extra 0。
- 16 檔目前 worktree hash 全部等於 manifest（stale 0）。
- `hash(subjectManifest)` 重算＝宣告的 subjectManifestHash；ledger 內 manifest 與 `revalidation-subjects.json` 逐字相同。
- override 的 `findingHash` 重算＝`hash({code, positions})`（positions 取自 raw-before 的 UON finding），positions 逐字相等，且檔案在 manifest 內。所以簽字填上後，`STALE_EVIDENCE` 會消失、UON 由既有 override 接手；**UON 本身仍存在，不是 KILLED，不宣稱 closure**。
- UON 理由實看原碼成立：`src/lib/asOfPresentation.js` `parseAsOfMonthDay` 的 3 個 span 是 `toNullableNumber(match[1|2|3])`；`match` 來自 `/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/` 或 `/^(\d{4})(\d{2})(\d{2})$/`，capture 永遠是非空數字字串，null／空字串進不到這行，所以 revert 成 raw 數字轉換的 mutant 在可達輸入上與 healthy 等價；witness receipt `status UNOBSERVABLE_ON_NULL`、`healthyExit 0`＝`mutantExit 0`。
- 語意面：NAV LOCK 這次只加一行 `#884 reconciliation` 與契約 1 一段 `research` 頁名指引，契約 10（頁首同步狀態、AsOf 相關）一字未動；AsOfLabel、asOfPresentation、fixtures、witness consumer 相對 main 都沒變。這三筆是單純的依賴 hash 刷新，證據內容與 prior 已 ACCEPT 的同一套。

| censusId | eventId | subjectManifestHash | 裁決 |
|---|---|---|---|
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `68a5a9702fbba026c7e077bf4c8221d92517b71660ada5af4dca7bc1d828daef` | `08f4e0af46b5a2ae43638285f4ab7869827b21c920c9374760bfecc40ac617d5` | **ACCEPT** |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `8d8f000c6dd8063324b836961952e7804e93435b05b261bfa2aefa634a805fd5` | `9f312a71c4cea2e5713765e966934c66e698f91bd583b0792ebd7209c78a10d8` | **ACCEPT** |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `bb27d0bdfa123ce82c92d3b63fc32f3afe025ea12351a506a536ab1c6fa2d9ca` | `b1bf99ba20fdc3fde6073f073080f4baa88d9d560922ef645c7f1dda17fbf7b3` | **ACCEPT** |

各筆原因相同：closure 16/16 精確、manifest hash 重算相符、唯一改變檔是 NAV LOCK 且其改動不碰 AsOf 契約、resolution／oracle／override／target／witness 與 prior 相同、UON 理由經原碼核實；prior `oracleHash` 分別為 `60884523…`、`18b948f9…`、`46523528…`，新舊相同。

## 4. 6 筆 historical warning

censusId 前綴 `438efe5da82e`、`5804c4be222a`、`711455cf3af8`、`cf480c27fc46`、`d447b928d86c`、`fae265ee79f7`：在 main 都是 `code-deleted` 的最後一筆 revalidate（ledger idx 45–50），prior 已有 ACCEPT 簽字；STALE 依賴是 `src/lib/portfolioUtils.js`，本 PR 沒碰這檔（preview 相對 main 無 diff），所以是 main 既有狀態。依既有普通 check 政策以 `severity: warning` 保留，本 PR 不加事件——正確，不是本 PR 的責任範圍。

## 5. 給主責的綁定條件（不是新 gate，是讓這份簽字有效的前提）

1. 這份 ACCEPT 只綁上面 3 個精確 subjectManifestHash。#1578 自然 merge 後，actual main 的這 16 檔內容或 import resolution 只要有任何一檔不同，hash 就會變，本簽字作廢、要重審。
2. `cross_model_review` 每筆填：`reviewerModel: "claude-opus-5-5"`、`implementerModel`（Codex family）、`subjectManifestHash` 用上表該列、`verdict: "ACCEPT"`、`evidenceRef: "docs/audits/raw-number-shepherd-1538-20261028-review.md"`。
3. 該 review 檔目前只有佔位句「Pending exact-subject independent Claude review.」，要換成本報告原文再提交；`.md` 會被 commit hook 的 prettier 改寫，提交後要核 committed blob 仍是原文（含表格與 `*`、`_` 未被改）。
4. `body-draft.md` 目前沒有 `## Authorized scope`（`check-pr-scope.mjs` 必讀）也沒有 #1570 那段 `## Revalidation`（Revalidates／Source head／Pinned main）。最終 body 要列出 5 個檔（3 產品＋ledger＋review 檔），否則 required `pr-scope` 會紅。Stage 2 會再看 head-ready 的 body。

## 實際界線

- 我做了：讀證據檔；用 git 比 blob 與三份 diff；用 repo 匯出函式重算 CHIPS digest、subjectManifestHash、findingHash、16 檔 hash 與 closed-dependency；讀 `parseAsOfMonthDay` 原碼與 witness receipt 欄位。
- 我沒做：沒跑 ordinary raw CLI、vitest、完整 static、browser／375px、closure mode、VM；沒改產品檔、ledger 或簽字欄；沒 commit／push。
- #884 狀態：這是 LOCK→code 第一包，Related #884、不關單；UI、375px、頁名概念 gate 都未完成。UNOBSERVABLE_ON_NULL 仍存在，不宣稱 kill 或 closure。

## Stage 2 等待結果（追記）

- 每 30 秒查 `head-ready.json`，等滿 20 分鐘，2026-10-28(Wed) 01:24:19 +08:00 逾時，檔案不存在。
- 同時唯讀查：#1578 仍 OPEN、未 merge（head `09a42ba2bcfb3b53178d32624d8094b108fd7b96`）；origin/main 仍是 `5a7529cd7b7d46b44a72ce4645741cae6c5afe3a`。
- 所以 **Stage 2 final-head 審查沒有做**，`claude-final-head.md` 沒寫；不能把本 Stage 1 ACCEPT 當成 final head 或 actual-main 驗收。head-ready 準備好後要重新派 Stage 2。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main e04adee9a9b89ab8116856a9f16d78293f73ea8c. Original 51 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

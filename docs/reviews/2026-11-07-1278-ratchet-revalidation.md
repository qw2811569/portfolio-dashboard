# #1278 raw-number ratchet revalidation · 獨立 Claude 審查

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）。實作方：Codex GPT（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-11-07(Sat) 00:40–00:50 CST；主機 jcv-code-dev（開發機）。
- 審查對象：exact head `ce0a3bebd88a8a64c06345d58ae5e86ec9dedce8`；base `9912a2bbe18066f0da369a051331a2b6f7c646d7`（PR #1656）。
- 草稿 sha256 `29e8b3064d1018221343871ee0fb6e1bff5d2b02b0212d997b752ef020d8d6ee`，`DRAFT_NOT_APPROVED_NOT_APPLIED`。
- 批准 artifact sha256 `76239c268790a4d8e2fc4d1179de7b9c5a3ecf430f6dd3cd26adb057b060fc51`。和草稿相比，每筆 event 只改 `cross_model_review` 與 `reviewRefs`（追加本文件）；另加頂層 `status`、`reviewRef`、`approval`。
- 前例：[#1635 revalidation](./2026-11-01-1635-ratchet-revalidation.md)。

## 結論

三筆 subject 全部 **ACCEPT**。

13 個 hook 各新增一行 `../lib/runtimeLogger.js` import。resolution map 新增這 13 筆，沒有移除，因此全域 hash 從 `30a942b3…` 變成 `5e14378b…`。`subjectFresh` 綁整份 map，所以三筆舊簽字失效，但它們的 16 個受審檔案與 oracle 都沒有變。

`UNOBSERVABLE_ON_NULL` 的判定仍然成立：`parseAsOfMonthDay` 只把正規表示式捕捉到的純數字字串交給 `toNullableNumber`，null、空字串、空白、false 都在這之前就回傳 null，所以 `toNullableNumber` 和 `Number` 沒有可觀察的差異。

## 涵蓋範圍

| censusId | target `src/lib/asOfPresentation.js` | 新 eventId | 新 subjectManifestHash |
| --- | --- | --- | --- |
| `9d2aaf63…` | `toNullableNumber(match[1])`，span [1763, 1789] | `792256e6…` | `7ab6aee0…` |
| `a2586c95…` | `toNullableNumber(match[2])`，span [1806, 1832] | `2eba8d05…` | `792c7c40…` |
| `b11eb37e…` | `toNullableNumber(match[3])`，span [1847, 1873] | `4c31d6da…` | `ffd0046b…` |

不在範圍內：Dashboard 六筆與 `useAppRuntime` 一筆 `STALE_EVIDENCE`（warning，不擋），以及 `c43f0930…`（`useTrackedStocksSync.js`，既有 stale，本 PR 未改）。本文件不對它們背書。

## Methodology

方法標記：`independent-hash-recompute` + `native-resolution-diff` + `exhaustive-capture-domain` + `mutant-replay` + `native-apply-simulation`。

全部在新建的 detached checkout 進行，`node_modules` 指向工單 worktree 的實體目錄。審查腳本由審查者自寫，沒有使用實作方的 `independent-recompute.mjs`、`diagnose.mjs` 或中間 JSON。

### A. 草稿對 git 原始內容重算（Python）

- ledger bytes 的 sha256 等於草稿宣稱的 `originalLedgerHash`；帳本原有 95 筆 event。
- 每筆草稿 event 的 `priorEvent` 都是該 censusId 帳本中最後一筆。
- 相對前一筆，只有 `eventId`、`priorEvent`、`subjectManifest`、`cross_model_review` 不同。`machineFindings`、`override`、`targetRefs`、`contractRefs`、`witnessRefs`、`kind`、`fromEvidenceHash` 都相同。
- `subjectManifest.files` 與前一筆完全相同，`oracleHash`、`policyVersion` 相同。
- 每個受審檔案對 `git show <head>:<file>` 重算 sha256，全部相符。
- 16 個受審檔案與 `git diff --name-only <base> <head>` 的 23 個檔案沒有交集，也沒有任何 `src/hooks/` 檔案。
- `eventId` 依 `SHA256(JSON.stringify({action, priorEvent, subjectManifest}, null, 2) + "\n")` 重算，全部相符。

結果：0 個問題。

### B. resolution map 差異（原生 `universe(reader(root, ref))`）

| | base | head |
| --- | --- | --- |
| hash | `30a942b32456a616…` | `5e14378bafc47d67…` |
| 條目數 | 1947 | 1960 |

新增 13 筆，移除 0 筆。新增的每一筆都是 `{ file: "src/hooks/<hook>.js", specifier: "../lib/runtimeLogger.js", target: "src/lib/runtimeLogger.js" }`，13 個 hook 就是本 PR 遷移的那 13 個。兩個 hash 與草稿相符。

### C. 捕捉值窮舉

三個 target 的輸入只可能來自 `\d{4}`、`\d{1,2}`、`\d{2}` 的捕捉。對這個定義域的全部 10,200 個字串（0000–9999、00–99、0–99）比對 `toNullableNumber(s)` 與 `Number(s)`，以 `Object.is` 判定：0 個差異。

這一項比手寫案例強，因為它窮舉 target 實際能收到的全部值。

### D. Mutant 重放

把三個 target 各自換成 `Number(match[i])`，以 27 個輸入比較 `parseAsOfMonthDay` 輸出。輸入包含 null、undefined、空字串、空白、false、0、NaN、合法日期、邊界日期、全形數字、非日期字串。三個 mutant 都是 0 個差異。null、undefined、空字串、空白、false、0 全部回傳 null。

這是有限輸入，不是任意 JS 語意證明；定義域的完整性由 C 負責。

### E. 套用模擬（只在隔離 checkout，跑完還原）

把批准 artifact 的三筆 event 依序接到帳本尾端，在 evidenceRef 路徑放 stub 檔（`validReview` 只檢查路徑存在），接著以 `bash scripts/with-static-slot.sh env CI=1` 跑原生 checker，`--base 9912a2bbe18066f0da369a051331a2b6f7c646d7`。

| | 套用前 | 套用後 |
| --- | --- | --- |
| `--update` | 未跑（被三筆 BLOCKED 擋住） | exit 0 |
| `check` | exit 1，FAIL | exit 0，REVIEW_ACCEPTED |
| 三筆 `UNOBSERVABLE_ON_NULL` | BLOCKED | REVIEW_ACCEPTED |
| `STALE_BASELINE` | 1 | 0 |
| `STALE_EVIDENCE` | 含 AsOf 三筆 BLOCKED | 7 筆，都是範圍外的 warning |
| 債務 | 627（C=351） | 627（C=351） |

baseline 差異：只有 `fileCoverage` 中 13 個 hook 的 `sourceHash`。`entries`、`total`、`perFile`、`families`、coverage 的檔案集合都相同。

## 沒做的事

- 沒有在工單 worktree 套用帳本或 baseline；那是實作方的工作。
- 沒有跑完整 `verify:local:static`、tests、build、e2e。
- 這份文件不是 GitHub exact-head CI、瀏覽器重跑或正式部署的證據。
- 重算方法只驗證這三筆 subject，不代表 AST ledger 對任意 JS 語意完整。

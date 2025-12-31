# #1278 raw-number ratchet revalidation r2 · 獨立 Claude 審查（#1631 合併後）

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）。實作方：Codex GPT（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-11-08(Sun) 05:44–06:06 CST；主機 jcv-code-dev（開發機）。
- 審查對象：exact head `6a72f17784bccfcdc7c41561b7e3bf0eb3a83fda`（把 main `68e1af0e…` merge 進 PR #1656 分支的本地 commit，第一個 parent `b0d3c176…` 已套用 2026-11-07 簽字）；base `68e1af0e31bbad95d292ec35f29df8ca8744fb41`。
- 草稿 sha256 `2089280b7b8d4e2c2eda69d180908d4967941c4e6374bb61abe8fff927cba365`，`DRAFT_NOT_APPROVED_NOT_APPLIED`。
- 批准 artifact sha256 `31a4458ef9c413dcead994b2ff8a0790ec92e64a8b33b3e05d2cd67420721b4e`。和草稿相比，每筆 event 只改 `cross_model_review` 與 `reviewRefs`（尾端追加本文件）；頂層只改 `status`、`reviewRef`，另加 `approval`。
- 前例：[2026-11-07 #1278 revalidation](./2026-11-07-1278-ratchet-revalidation.md)、[#1635 revalidation](./2026-11-01-1635-ratchet-revalidation.md)。

## 結論

三筆 subject 全部 **ACCEPT**。

這次失效的原因只有一個：main 的 #1631 在 `src/components/reports/` 加了新檔與新 import，整份 resolution map（全 repo 的 import 對照表）從 `5e14378b…` 變成 `057cd818…`。工具把整份 map 當證據，所以 2026-11-07 簽的三筆一起過期；但它們的 16 個受審檔案一個 byte 都沒變，oracle 也沒變。

`UNOBSERVABLE_ON_NULL` 的判定仍然成立。`parseAsOfMonthDay` 先做 `String(value || '').trim()`，空的就回傳 null；剩下的字串要整串吻合兩個 regex 之一才會往下走，而 regex 的三個群組都是必填的 `\d{4}`、`\d{1,2}`、`\d{2}`。所以 `toNullableNumber` 在這三個位置只會收到純 ASCII 數字字串，這時它和 `Number` 的結果完全一樣，換掉也看不出差別。#1631 與 merge 都沒有改這段程式。

## 涵蓋範圍

| censusId | target `src/lib/asOfPresentation.js` | priorEvent（r5） | 新 eventId | 新 subjectManifestHash |
| --- | --- | --- | --- | --- |
| `9d2aaf6339edc837…` | `toNullableNumber(match[1])`，span [1763, 1789] | `792256e62f2e2480…` | `63c227ff33c7bda4c9328c48ac83dfb905450caa1ce40945395c5e26769b8924` | `d705e3e14144b3dfd2634da133bc2d728643112dc3bf42f6970cd9de5891a88b` |
| `a2586c95e2c19d54…` | `toNullableNumber(match[2])`，span [1806, 1832] | `2eba8d057d33dbbf…` | `fe74d38e1f10170bed90e5f7c52674cb3aed3cda35ee459fea3a09627a90cac9` | `4083c55eec2c580ac38e3bc1d1d24e0b4afb69b9104248574869431577b28c85` |
| `b11eb37e8410fa6b…` | `toNullableNumber(match[3])`，span [1847, 1873] | `4c31d6dace602eba…` | `00c55aeb9de1a458e81397bf570b39a16e5ed0cb815cc85937358d5ffc61f5b7` | `240ebcd2c03eebc92114657ff5d40eae8b00536408c7941778668d970349c946` |

三筆共用的新 `resolutionHash`：`057cd8189bba259cb2f18813959ff89691285abc3f8eb0492f069727850d3adb`。oracleHash 沿用 r5：`60884523…`、`18b948f9…`、`46523528…`（依上表順序）。

不在範圍內：Dashboard 六筆與 `useAppRuntime` 一筆 `STALE_EVIDENCE`（`438efe5d`、`5804c4be`、`711455cf`、`cf480c27`、`d447b928`、`fae265ee`、`7d88b45e`）。原生報告裡這七筆都是 `severity: warning`，不擋 check。本文件不對它們背書。

## Methodology

方法標記：`independent-hash-recompute` + `native-closure-minimum` + `native-oracle-recompute` + `exhaustive-capture-domain` + `mutant-replay`（記憶體內與原生 checker 兩種）+ `native-apply-simulation`。

環境：`git worktree add --detach` 新建 checkout，路徑 `/home/chenkuichen/app/test/.tmp/1656-sign-20261108-054456`。依賴用 `npm ci --ignore-scripts` 自己裝（exit 0），`npm ls --all --json` 存檔 sha256 `5927e60d093536fc5436a13c6c968bc0e4a6b6bdfb805263f46370fbac6dda44`。審查腳本都由審查者自寫（`recompute.mjs`、`capture-domain.mjs`、`compare-draft.py`、`make-approved.py`、`sim/apply-sim.py`）。只呼叫該 commit 的原生函式（`reader`、`universe`、`sourceClosure`、`resolver`、`mappings`、`kLedger`、`targetsInHolder`、`retirementOracle`、`activeEvents`），所有內容都從 git blob 讀。重算時沒有讀作者的草稿、helper 或中間 JSON；重算做完之後才打開草稿比較。

### A. 帳本與 active event

- head 帳本 sha256 `ed3ecfaa032134ae176840606e8de3d4d7711d60b314f2b14e15c9a9e5a1b74a`，108 筆 event；base 105 筆。base 的 105 筆逐筆和 head 前 105 筆相同（append-only 成立）。
- 三個 censusId 依 `activeEvents` 規則取到的 active event 是 `792256e6…`、`2eba8d05…`、`4c31d6da…`，就是 r5 三筆。head 帳本最後三筆和 2026-11-07 批准 artifact 的三筆 event 逐欄相同。
- r5 三筆的 `cross_model_review` 都是 `claude-opus-5-5` 的 ACCEPT，`subjectManifestHash` 對得上自己的 manifest。

### B. 受審檔案、最低 files、resolution map

- 16 個受審檔案逐一對 `git show 6a72f177:<file>` 重算 sha256，和 r5 manifest 完全相同：0 個檔案變動。
- 最低 files 用原生 `sourceClosure` 推：種子是 unit 檔、target 檔、helper 檔（`src/lib/numericUtils.js`，`migrated-nullable`）、contractRefs、witnessRefs、`TOOL_FILES`、`package-lock.json`，再加 witness receipt 的 consumer module closure，和 checker 第 508–537 行同一套。結果 16 個檔，manifest 的 16 個檔一一對上：缺 0、多 0。
- resolution map 用 checker `evaluate()` 的同一套建法（base／head 互補 extra）重算，也用不帶 extra 的 `universe(reader(root, head))` 算一次，兩者都是 `057cd818…`、1,994 條。

| | r5 所在 commit `b0d3c176` | head `6a72f177` | base `68e1af0e` |
| --- | --- | --- | --- |
| hash | `5e14378bafc47d67…` | `057cd8189bba259c…` | `6195f6da81893397…` |
| 條目數 | 1,981 | 1,994 | 1,981 |

從 r5 到 head：新增 16 條、移除 3 條，全部在 `src/components/reports/` 與 `src/lib/dailyReportComposer.js`，就是 #1631 的檔案。只有一條碰到受審檔案：`DailyHitRateHistory.jsx` 新 import `../common/AsOfLabel.jsx`。我讀了這個新呼叫端，它傳 `resolvedTradingDay: hasRows ? projection.resolvedTradingDay : null`。null 進到 `parseAsOfMonthDay` 會在 `if (!raw) return null` 那一步就回傳，碰不到 regex 和 `toNullableNumber`。捕捉值的範圍由 regex 決定，跟誰來呼叫無關，所以多一個呼叫端不影響判定。

### C. oracle 與 conservation

- 用原生 `mappings` + `kLedger` + `retirementOracle` 在 head 重算三個 oracleHash，和 r5 相同。
- 另跑原生 `--report --base 68e1af0e…`：`KLedger.events` 裡三筆的 oracleHash 和我算的相同，`conservation.findings` 都是空的，`inputs.resolutionHash` 也是 `057cd818…`。
- mapping 狀態都是 `unmapped`；target 用 checker 同一套規則在 head 定位，各只有 1 個，原文就是 `toNullableNumber(match[1|2|3])`，span 和 override 寫的一樣。

### D. 捕捉值窮舉與 mutant（記憶體內）

- 捕捉值窮舉：`\d{4}`、`\d{1,2}`、`\d{2}` 的全部 10,110 個字串，`toNullableNumber(s)` 對 `Number(s)`，用 `Object.is` 比：0 個差異。
- regex 群組必填的佐證：300,000 個由 `0-9`、`-`、`/` 隨機組成的字串，吻合 463 次，每次三個捕捉都是純數字字串，0 例外。
- 三個 target 各換成 `Number(match[i])`，用 34 個輸入比 `parseAsOfMonthDay` 輸出。輸入包含 null、undefined、空字串、空白、tab、false、true、0、NaN、`{}`、`[]`、`new Date(0)`、數字 20261108、合法日期、閏年 2/29、非閏年 2/29、1899／1900 邊界、13 月、0 月、2/30、全形數字、帶時間字串。三個 mutant 都是 0 個差異；null、undefined、空字串、空白、false、0 全部回傳 null。
- 靈敏度：定義域外的值兩個函式確實不同（null／''／' '／false：`toNullableNumber` 回 null，`Number` 回 0；undefined：null 對 NaN）。把 dashed regex 的年份群組改成選填 `(\d{4})?` 後，輸入 `-11-08` 會讓 `match[1]` 變成 undefined 流進 `toNullableNumber`，窮舉檢查立刻抓到差異。也就是說，捕捉值範圍一放寬，這個判定就不再成立，需要重審。

### E. 與草稿逐欄比較

| 欄位 | 草稿 | 獨立重算 | 結果 |
| --- | --- | --- | --- |
| `originalLedgerHash` | `ed3ecfaa…` | `ed3ecfaa…` | 相同 |
| `priorEvent`／`previousEventId` | r5 三筆 | 各 censusId 帳本最後一筆 = r5 | 相同 |
| `subjectManifest.files`（16 檔，含 hash） | — | head blob sha256 | 完全相同 |
| `resolutionHash` | `057cd818…` | `057cd818…` | 相同 |
| `oracleHash` | 沿用 r5 | 原生重算 = r5 | 相同 |
| `policyVersion` | `raw-number-ast-v2` | 同 | 相同 |
| subjectManifestHash | — | `d705e3e1…`／`4083c55e…`／`240ebcd2…` | 相同 |
| `eventId` | `63c227ff…`／`fe74d38e…`／`00c55aeb…` | `SHA256(json({action:'revalidate', priorEvent, subjectManifest}))` | 相同，且不和帳本既有 108 筆撞號 |
| override `findingHash` | `b0a5be72…`／`d3495cca…`／`2478f2f0…` | `hash({code, positions})` | 相同 |
| override `positions` | file／owner `parseAsOfMonthDay`／span／`H`／roles | 同 | 相同 |
| 其他欄位（`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override`、`reviewRefs`） | — | 對 r5 event | 都沒變 |

草稿相對 r5 只改 `eventId`、`priorEvent`、`subjectManifest`、`cross_model_review`（r5 的 ACCEPT 換成 null 等審）。比較腳本 `compare-draft.py` 結果：0 個問題。

override `rationale` 沿用 r5 原文：「Regex rejects NULL_ZERO inputs before numeric captures; actual witness UNOBSERVABLE…」。嚴格說，null／''／' '／false 是被前面的 `if (!raw)` 擋掉，不是 regex；但兩者都在捕捉之前，結論一樣，所以不列為退件理由。

### F. Mutant 重放（原生 checker，在已套用批准 event 的 checkout）

| mutant | 改法 | check exit | 三筆狀態 |
| --- | --- | --- | --- |
| M-A | dashed regex 年份群組改選填 `(\d{4})?`（多 1 字元，target span 位移） | 1，FAIL | `M2_TARGET_REQUIRED`、`MUTANT_UNMATERIALIZABLE`、`STALE_EVIDENCE` 全 BLOCKED |
| M-B | 同上，再把 `if (!raw)` 改成 `if(!raw)` 抵銷長度，target span 不變 | 1，FAIL | `STALE_EVIDENCE`（依賴 `src/lib/asOfPresentation.js`）+ `UNOBSERVABLE_ON_NULL` 全 BLOCKED |

M-B 比較關鍵：target 還找得到，工具照樣擋。原因是受審檔案的 hash 變了，證據判定為過期，override 也跟著失效。所以本次簽字只綁目前這份程式，捕捉值範圍一改就會被擋下來。每次跑完都用 `git checkout` 還原，再用 `cmp` 確認和原檔相同。

### G. 套用模擬（只在隔離 checkout，跑完還原）

把批准 artifact 的三筆 event 依序接到帳本尾端；套用前先確認帳本 sha256 等於 `originalLedgerHash`，而且 JSON round-trip 後 byte 相同。在 evidenceRef 路徑放 stub 檔（`validReview` 只檢查路徑存在）。用 `bash scripts/with-static-slot.sh env CI=1 node scripts/check-raw-number-ratchet.mjs … --base 68e1af0e31bbad95d292ec35f29df8ca8744fb41` 跑原生 checker。

| | 套用前 | 套用後 |
| --- | --- | --- |
| `check` | exit 1，FAIL | exit 0，REVIEW_ACCEPTED |
| `--update` | 未跑 | exit 0 |
| 三筆 `UNOBSERVABLE_ON_NULL` | BLOCKED | REVIEW_ACCEPTED |
| 三筆 `STALE_EVIDENCE` | BLOCKED | 消失 |
| `STALE_BASELINE` | 0 | 0 |
| 範圍外 `STALE_EVIDENCE` | 7 筆 warning | 7 筆 warning |
| 債務 | 627（C=351） | 627（C=351） |

baseline 在 update 前後 sha256 相同，只有帳本多 387 行（三筆 event）。模擬結束後還原帳本、刪除 stub，帳本與 baseline 的 sha256 回到套用前的值，`git status` 乾淨，接著用 `git worktree remove` 移除 checkout。

## 沒做的事

- 沒有在工單 worktree 或 P1 主工作樹套用帳本；套用、commit、push 是實作方的工作。
- 沒有跑完整 `verify:local:static`、tests、build、e2e。
- 這份文件不是 GitHub exact-head CI、瀏覽器重跑或正式部署的證據。
- 本簽字只對上表三個 subjectManifestHash 有效。head 的受審檔案、整份 resolution map 或 oracle 再變，就要重新審。
- 重算方法只驗證這三筆 subject，不代表 AST ledger 對任意 JS 語意完整。

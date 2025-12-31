# #1587 / #884 raw-number ratchet 三筆 revalidate subject 窄審（Claude）

- 審查者：Claude Code（`claude-opus-5-5`，Anthropic）；實作方：Codex（OpenAI 家族）→ 跨家族
- 方法標籤：static-diff + 隔離 clone 真 gate 重跑（CI=1，非 live；未動 issue-884 工作樹、ledger、runner、VM）
- 範圍：只審 `.tmp/issue-884/issue-884-revalidation/unsigned-dispositions.json` 第 61–63 筆 event；**不代表整個 PR 通過**
- 產品 HEAD：`905a6c22ba97cfde8602af7b5ecc26743a080016`；main/base：`d93db8ac37d397345f4aa78e7684d675205ea8cf`
- 規則原文：`docs/decisions/2026-10-16-raw-number-ast-ratchet.md`

## 結論

三筆全部 ACCEPT。三維度各 10/10/10，只限這三個 subject。

有綁定條件（不是 REJECT 理由，但不照做就作廢）：

1. 套進 `config/raw-number-ratchet-dispositions.json` 時，三筆除了填 `cross_model_review` 以外必須跟候選檔逐 byte 相同。`cross_model_review` 填 `{reviewerModel: "claude-opus-5-5", implementerModel: <OpenAI 家族標籤，如 "Codex GPT">, subjectManifestHash: <下表各筆>, verdict: "ACCEPT", evidenceRef: "docs/audits/2026-10-28-884-raw-number-review.md"}`。
2. `docs/audits/2026-10-28-884-raw-number-review.md` 必須真的進 tree，而且在 `reviewRefs` 裡（`validReview` 會讀它）。
3. 本 ACCEPT 綁 subjectManifestHash。產品 HEAD 之後若再動任何 import（resolution map 是全域）或 manifest 內任何檔，這份簽字作廢，要重產重審。
4. `STALE_BASELINE` 不在本審範圍。即使三筆簽好，gate 仍 exit 1，baseline 要另外處理並另審。

## 逐筆裁決（原文）

| # | censusId | eventId | priorEvent | subjectManifestHash | 裁決 |
|---|---|---|---|---|---|
| 61 | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`（match[1]，span 1763–1789） | `0ae5b1fe17ad6680530336d528370b96a0a43475126f8f8699563ff7dfd007ca` | `766ad04bcb9a593fa2edd7e1133bf0ebf8a776eb3c12df0524fe95644841e9d3` | `c1da4d505854e3c89c3175cceb940b12c7fc8a9ed06ca58763f6af86010e6363` | **ACCEPT** |
| 62 | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`（match[2]，span 1806–1832） | `39ece68ec9c0024c5bf0a29051214f1d200f035f2a560090f47431d59adb7e43` | `aa8e61b5190aa7d6c8ac44d6f14642b78d62b8ded111227ed9f2be14ed99035f` | `f2bb3902a42f00c58d25396e1d7e50f63ea22599e2af092fe21abaa888eec6e5` | **ACCEPT** |
| 63 | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`（match[3]，span 1847–1873） | `2299092a781141dd53ece4cebc634f87d817bcae8b0cdbf988aac1839700e69d` | `53321c333151ee26dc17f9b29b2d33f09e095a25b3076eca1f8b5dda135cbff8` | `46f7ee12255e504c1c8fbf409bd2f48e8dc275cc8f720c018262f5550c9bc706` | **ACCEPT** |

三筆的 override 都是 `UNOBSERVABLE_ON_NULL`，也就是「機器 witness 觀察不到 null→0 差異」。這是沿用既有明文 override，**不是 KILLED，不得在任何地方寫成 M3_KILLED**。

## 獨立驗證（我自己跑的，不引 Codex 的輸出）

腳本：`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-issue-884/f4144bd8-0629-4575-870c-4ef10491a383/scratchpad/verify.mjs`（自寫 sha256／json，不 import repo 的 `hash`）。

1. **帳本起點**：ledger 在 main、HEAD、工作樹三處 bytes 相同。這個 PR 本身沒動 ledger。
2. **main 前 60 筆不變**：候選檔 `events[0:60]` 跟 main 的 60 筆序列化後完全相同。`version／policyVersion／live／helperEntries／proposals` 也都相同。候選檔共 63 筆，只多 3 筆，三筆都是 `action: revalidate`。
3. **priorEvent 指向正確的鏈頭**：三筆的 priorEvent 都是 main 裡該 censusId 目前的 active event（三條鏈都是 retire 加 11 次 revalidate，最後一筆分別是 766ad04b／aa8e61b5／53321c33）。不是指到舊節點，所以不會分叉。
4. **hash 自己重算**：`hash(subjectManifest)` 三筆都等於你給的三個值，也等於 summary 檔。`eventId = hash([priorEvent, "issue-884-revalidation-revalidation", subjectManifestHash])` 三筆重算都對（gate 只驗 eventId 唯一，不驗推導；字尾重複是外觀問題，不影響）。
5. **manifest 對實際 bytes**：16 個檔的 hash 都對 HEAD git object 驗過，也對工作樹驗過，全部相符。檔案清單跟 prior event 完全相同，沒有增減。另外 `git diff base..HEAD` 確認 `scripts/lib`、9 個 TOOL_FILES、`src/lib`、`tests/fixtures/header-price-sync`、`package-lock.json`、LOCK 文件、`config/` 都沒動。
6. **欄位差異只在該動的地方**：跟 prior 比，頂層只變 `eventId／priorEvent／subjectManifest／reviewRefs／cross_model_review`。`subjectManifest` 內只變 `resolutionHash`（`b8424726…` → `abe88ec4…`）。`targetRefs／contractRefs／witnessRefs／override／machineFindings／kind／fromEvidenceHash／oracleHash` 全部沒變。你的初判成立。補一點：`cross_model_review` 在候選檔裡目前是 null，下面第 9 點證明不填就會被擋。

## 反駁點逐條回應

**Q1：新 import 有沒有改到 AsOf 的實際依賴？沒有。**
- 我重算 base 跟 head 的 resolution 邊集合，差異剛好兩條，而且只有新增：`AppPanels.jsx → src/lib/navigationTabs.js`、`chips/ChipsPanel.jsx → src/lib/navigationTabs.js`。沒有刪除任何邊。
- AsOf 鏈的邊在 base 跟 head 完全相同：`AsOfLabel.jsx → asOfPresentation.js`（兩次）、`AsOfLabel.jsx → react`（外部套件）、`asOfPresentation.js → numericUtils.js`；`numericUtils.js` 沒有 import；consumer `as-of-consumer.mjs → asOfPresentation.js`。
- `navigationTabs.js` 本身沒改，也不在 AsOf 鏈上。resolutionHash 會變，是因為 gate 把整張 resolution map 當成證據（`subjectFresh` 的註解：「Whole resolution map is evidence」），不是 AsOf 依賴變了。這是設計上刻意保守，不弱化它。
- 消費端：ChipsPanel 在 base 就 import `AsOfLabel, formatAsOfMonthDay`，這次只把 kicker 改成 `formatAsOfMonthDay(date) ? h(AsOfLabel, …) : CHIPS_NAV_LABEL`。這改的是「誰怎麼用 AsOf」，不是 AsOf 依賴什麼。而且見 Q3，這個 mutant 對所有輸入都等價，所以消費端怎麼用都觀察不到差異。

**Q2：subject closure 有沒有漏？沒有。**
- gate 自己會推導最低集合（origin、target、helper closure、TOOL_FILES、package-lock、contractRefs／witnessRefs、witness module 和它的遞迴 import），缺一個就報 `SUBJECT_MANIFEST_INCOMPLETE`。下面的 signed 模擬裡沒有這個 finding。
- 獨立對照：census unit file 是 `src/components/common/AsOfLabel.jsx`（owner `parseAsOfMonthDay`）。我 grep 過四個 source 的 import，closure 就是 AsOfLabel、asOfPresentation、numericUtils、consumer 加 react（外部套件），全部在 manifest 裡。9 個 TOOL_FILES 跟 `raw-number-source.mjs` 的清單相同。
- receipt 的 `sourceManifest` 很大（含 App.jsx 等），其中 12 個檔對 head 已經過期（AppPanels、ChipsPanel、HoldingDrillPane…）。但 gate 的 `runtimeFresh` 只檢查 unit 加 consumer 加 target 的 closure。這 4 個檔在 receipt 裡的 hash 對 head 全部相符，所以過期的那些不影響。

**Q3：沿用 override 還成立嗎？成立。**
- override 綁的 span 用 head bytes 切出來，分別是 `toNullableNumber(match[1])`、`toNullableNumber(match[2])`、`toNullableNumber(match[3])`，位置精確。
- `findingHash = hash({code, positions})` 三筆重算都相符。
- 語意上：`parseAsOfMonthDay` 先做 `String(value || '').trim()`，結果是空字串就 return null。所以 null、''、' '、false 這四種 NULL_ZERO 輸入，根本走不到數字轉換那一行。走得到的，也只有 regex `\d{4}`／`\d{1,2}`／`\d{2}` 抓出來的 ASCII 數字字串。對這種字串，`Number()` 跟 `toNullableNumber()` 結果一定一樣。換句話說，這三個 mutant 對任何輸入都是等價的（equivalent mutant），UNOBSERVABLE 不是測試案例不夠，是結構上觀察不到。
- 實測：在 scratch 用 head bytes 做出健康版和三個 mutant，餵 25 種輸入。除了 receipt 的 11 案，還加了 undefined、0、'0'、true、NaN、前後空白、`\0` 前綴、全形數字、陣列、帶 toString 的物件、1899 年、`2026/1/5` 等。3×25 比對，**輸出差異 0**。
- receipt 本身：`status: UNOBSERVABLE_ON_NULL`、`killed: []`、healthy 跟 mutant exit 都是 0、`manifestHash`／`sourceManifestHash` 自洽。
- 機器面的界線要講清楚：gate 裡「witness 真的跑了但觀察不到」和「receipt 驗證沒過」都會變成同一個 `UNOBSERVABLE_ON_NULL` finding，所以單靠 gate 輸出分不出是哪一種。這三筆不受影響，因為上面已經獨立證明 mutant 等價。這是 gate 的一般性界線，不在本審範圍修。

## 真 gate 端到端模擬

做法：`git clone --shared --no-checkout` 到 scratchpad，detach 到 `905a6c22`，node_modules 連到 `_shared-deps-main`。經 `static-slot.sh` 跑 `evaluate(root, {mode:'check', baseRef:d93db8ac}, {CI:'1'})`。腳本在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-issue-884/f4144bd8-0629-4575-870c-4ef10491a383/scratchpad/sim.mjs`。

| 模式 | 三筆的 finding | 其他 | exit |
|---|---|---|---|
| control（main ledger 不動） | 每筆 `UNOBSERVABLE_ON_NULL BLOCKED` 加 `STALE_EVIDENCE BLOCKED`（dependencies 只有 `resolution-map`） | `STALE_BASELINE` ×1、DashboardPanel `STALE_EVIDENCE warning` ×6 | 1 |
| unsigned（候選檔原樣，`cross_model_review: null`） | 每筆 `UNOBSERVABLE_ON_NULL BLOCKED` 加 `REVIEW_REQUIRED BLOCKED`；STALE 已經消失 | 同上 | 1 |
| signed（只填 `cross_model_review`，再放一個 evidenceRef 佔位檔） | 每筆只剩 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED` | 同上 | 1（只因為 STALE_BASELINE） |

- control 重現了你說的「新 head 只有這三筆 BLOCKED 加 STALE_BASELINE」。base 那份 log 是 6 筆 Dashboard warning 加 3 筆 AsOf REVIEW_ACCEPTED，對得上。
- dependencies 只有 `resolution-map`，沒有 `M1-M4-oracle`，也沒有任何檔名。這直接證明 oracle 跟 manifest 檔都沒漂。
- signed 模式只是模擬簽字後 gate 的反應，**不是真的簽字，也沒寫進 repo**。真正的簽字依據是本文件。

## 計分（只限這三個 subject）

- correctness 10/10：前綴、鏈頭、hash、bytes、欄位差異、span、findingHash 全部自己重算相符；mutant 等價有證明也有實測。
- regression-safety 10/10：沒動 gate、override、target、witness；不會弱化規則；signed 模擬證明不填簽字就會被擋，填了也只放行這三筆。
- coverage 10/10：brief 的三個反駁點都有原始證據；closure 經 gate 推導和獨立 grep 兩路對照；消費端改動也查過。

## 旁註（不影響裁決，不要求本 PR 處理）

- 這三個 unit 已經 revalidate 11 次，原因是 resolution map 是全域的，任何 PR 加 import 都會讓它們過期。這是刻意保守的設計成本；要改得另開 decision，不能在這裡順手放寬。

Codex：採納三筆 exact-subject ACCEPT；原 60 事件、witness、finding 與 override 保留。僅刷新全域 resolution map，不宣稱 raw-number closure 完成。

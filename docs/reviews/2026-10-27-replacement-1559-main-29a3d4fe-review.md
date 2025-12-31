# round2-1559-main-29a3d4fe · Claude Stage 1 exact-subject 窄審原文

- actual reviewer model：Claude Opus 5.5（model ID `claude-opus-5-5[1m]`；寫入 `cross_model_review.reviewerModel` 用 `claude-opus-5-5`，與 main 既有事件同字串，`modelFamily` 判 anthropic）
- implementer：Codex GPT（openai family）→ 跨模型成立
- 審查對象：worktree `/home/chenkuichen/app/test.worktrees/shepherd-pr-1559-main-29a3d4fe-20261027`，base/main `29a3d4fee44eb431b17536cf3cf55f8ee10c145a`，source `5f01ff2af40c3c077f1d8c24a3616a8d125edfba`，oldBase `cfda883796180882856e52a95ec34d113840e01d`
- 方法標記：static-diff ＋ 以 repo 自己的 `scripts/lib/raw-number-*.mjs`（`reader`／`sourceClosure`／`hash`）在 scratch 唯讀重算；沒跑整套 static、browser、原 raw CLI，沒寫產品檔與簽字

## 結論

**9 筆全部 ACCEPT**。correctness 10／regression-safety 10／coverage 10。

這個 ACCEPT 只簽下表 9 個 exact `subjectManifestHash`。它不繼承 #1529／#1559／#1565 的任何舊簽字或舊綠燈（合併契約 5），也不涵蓋 exact-head CI 與 full static——簽字綁好之前 raw gate 依設計必 FAIL，這兩項由提交後原 CLI 和 required CI 負責，不算在分數裡。

## 逐筆裁決

| censusId | eventId | priorEvent（＝main 目前 active） | kind | subjectManifestHash | 相對 prior 唯一改動檔 | 裁決 |
| --- | --- | --- | --- | --- | --- | --- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `e2671ef667296418f40148bf66fabfb34bc70c47c5e366a3b053aa06f19b24bb` | `d8452c2d6df0c0f2e93f0c662b3ec8e536a5b3d449855561abea0001aecb4abd` | migrated-nullable | `25344f374749fbf6a053a5fb180c75bba9a20e29398f1a4d69bc091d4268efb9` | `tests/fixtures/header-price-sync/as-of-9d2aaf63.json` | ACCEPT |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `df760e73e317f4aa64824dcc590eaefeb369e74374fe0ba50b8b2ad2e53e0751` | `e4c131ed5dc1f4d86f89f679a794dc8935e4fbb31a9d4f223e2fc386927aed70` | migrated-nullable | `c7b3584da53b9f6e08f8d45fbb61cfaa6bc08b401be4558f6f651a840518ad31` | `tests/fixtures/header-price-sync/as-of-a2586c95.json` | ACCEPT |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `c45b520620b5075cd09372d925b2306dd1e584d5f5895bd7382560d7b2e6d82e` | `6c4b0c7e8641919aacfbb9eb703fd7c3572c86a6e947d76ee179f922cb607ad3` | migrated-nullable | `11f0051b20a4c0af897d25c0e62eef425868429cfe9c9d6c78567df80809e507` | `tests/fixtures/header-price-sync/as-of-b11eb37e.json` | ACCEPT |
| `438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19` | `860e0424112c3fdd5a523b8fdd5b3348290311e8348fd9432622d856477603a7` | `e866aa7c3e7f7849ca004ba3496968eba43aa0dd1cd58b85270401b0d175ec46` | code-deleted | `f16324846db89fad5542e70840c61d05ad792f1011a591c3f6a5265dbc9127f0` | `src/lib/watchlistUtils.js` | ACCEPT |
| `5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582` | `6fffb9c16cd8d0942afa72cc6b7c4605f4c1984dde3238c7c0dca5f415dcbeaa` | `8faec799499a0cec798732467c57efc33522b9a4b621ab18ee4775089db9216c` | code-deleted | `44e8d5617f053bf6ce848cfae500e5ce27487867a8810d4941839f5960dadf46` | `src/lib/watchlistUtils.js` | ACCEPT |
| `711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0` | `6ad8496fca2452fcc8719a06bba175409554534773bc57b72a6e4759c707a3eb` | `82137978d4ad483a065536309f8e5d020532fdce86423c2017c5b053e2738b9f` | code-deleted | `9c968eefbf6f9428f4d6ef5812a1f6294e7ba39e12091da1d834cd92cef20179` | `src/lib/watchlistUtils.js` | ACCEPT |
| `cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0` | `9cad56ea24f9fd200973042e2fc1f55752f7e27c8dc2c65edc5602f6250314cd` | `cc73a08f5e1537eb7dd3ed238d370476d49d5e1d9d2ab9726c9d14cb75a43170` | code-deleted | `d2201d0ffc6635f5f42c8293b8e1ea3e6d95f6fb5e16e5d92ba32014379b1e55` | `src/lib/watchlistUtils.js` | ACCEPT |
| `d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca` | `d6c0c18647e21a7b652aa7a8146cda966dd8425d497eeb29f7bf7e3ebeed6e9b` | `4537c8cc6b4ec28f85d76da941b4faa27b655680f39ab6937322c9a9f32068e3` | code-deleted | `c658ceb469b622ddb7c94fb1041292b466d37ab4d6eb69ef7a6b125210a62140` | `src/lib/watchlistUtils.js` | ACCEPT |
| `fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7` | `bfdbec3101a58e34b23372986256a4bb27c21fbc092550a3d8e1ccc192b2f032` | `cdc14973599494af9d266fbb1ec4b9faf1c4c0e9c369d17bad40600ad3b3f7f9` | code-deleted | `724009b0563077e31a8257f132854d6d6bcb32da46e7f97519f184bd9bde7862` | `src/lib/watchlistUtils.js` | ACCEPT |

9 筆共同：`resolutionHash` 都是 `445ec80393e79554088f161b00c6e2374889e7a6ed0afb7ee093947043bf85bb`（與 prior 不同，是預期中的變動，見下）。

## 每筆都核過的事（全部成立）

1. **source（來源未漂移）**：11 個非整合檔 worktree blob 逐一等於 `5f01ff2a`，且 main 對其中 8 個既有檔從 oldBase 起完全沒動，3 個新檔在 main 不存在。`original-net.patch` byte 等於 `git diff cfda8837 5f01ff2a`；`candidate.patch` byte 等於 `git diff 29a3d4fe`（tracked）。
2. **freshness**：每筆 `subjectManifest.files` 全部 hash 等於 worktree 現在的 bytes（0 筆 stale）；prior 的 subject 對 main 也是 0 筆 stale，所以 prior 是乾淨的接續點。`policyVersion` 不變。pre-projection CLI 的 `inputs.sources` 465 檔、tools、lockHash 全部等於現在的 worktree，代表那次 CLI 看的就是這份產品 bytes。
3. **closure**：用 ratchet 自己的 `sourceClosure` 照 `check-raw-number-ratchet.mjs` 的 requiredFiles 種子（unit file＋targetRefs＋contractRefs＋witnessRefs＋TOOL_FILES＋package-lock＋witness consumer 模組）重算：9 筆都 0 個缺檔，而且 closure 跟在 main 上算的**完全一樣**（新增 0、移除 0）。檔案清單與 prior 相同，沒有刪 manifest 檔。
4. **oracle**：9 筆 `oracleHash` 等於 prior，也等於 pre-projection CLI `activeKLedger` 在現在這棵樹上實算的值——不是只抄 prior。
5. **其餘欄位**：`censusId`、`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 逐欄 JSON 等於 prior；action=`revalidate`；priorEvent 就是 main 該 censusId 目前 active 的那筆。`prepare.log`／`revalidation-subjects.json` 的 9 個 hash 與我自己對 `subjectManifest` 物件重算的 `hash()` 一致。
6. **witness**：3 個 fixture 除 `sourceManifest`／`sourceManifestHash` 外所有欄位與 main 相同（含 `status: UNOBSERVABLE_ON_NULL`、mutant 欄位）；`sourceManifestHash == hash(sourceManifest)`；新 sourceManifest 每筆都等於現在檔案。補充：main 上這 3 個 fixture 的 sourceManifest 本來就有 6 筆對 main 自己是舊的（#1563 新增 `DashboardHeroMetrics.jsx`、`dashboardMetricMeaning.js` 等），這次重跑順手補齊，沒有刪任何條目。

## 反駁主責：新 imports 有沒有讓判定失效？——沒有

產品檔新增的 import 邊只有兩條：`WatchlistEditor.jsx → watchlistUtils.js`、`watchlistPanelHelpers.js → watchlistUtils.js`。`weeklyExportViewModel.js` 只是從同一個 `instrumentTypes.js` 多拿一個名字，沒有新檔邊；`watchlistUtils.js` 本身沒加 import。

- **AsOf NULL 理由（3 筆 migrated-nullable）**：它們的 requiredFiles closure 根本不含任何 watchlist／weeklyExport 檔。`UNOBSERVABLE_ON_NULL` override 的 `findingHash` 用 CLI 實際產生的 finding（位置在 `src/lib/asOfPresentation.js` `parseAsOfMonthDay`，那個檔沒動）重算後**相等**，positions 相等、rationale 在。所以 NULL 理由還是同一句話、指同一段程式，沒失效。這 3 筆會 stale 只是因為 witness fixture 的 sourceManifest 和整張 resolution map 換了。
- **D3 code-deleted（6 筆，unit 都在 `DashboardPanel.jsx`）**：本 PR 沒動 `DashboardPanel.jsx`；CLI 實算 mapping=`unmapped`、conservation strict、`H` 為空，也就是被刪的那些數字沒有回來，不會觸發 `CODE_DELETED_NOT_ADMISSIBLE`。`watchlistUtils.js` 本來就在這 6 筆的 closure 裡，新增的兩條邊指向已在 closure 的檔，所以 closure 不變。stale 的原因只有 `watchlistUtils.js` bytes 和 resolution map——這正是 revalidate 該處理的。
- **main／chips 功能與測試**：candidate 對 main 只改 18 個路徑，沒有任何 deleted／rename；#1563／#1573 碰過的 chips／dashboard／holdings 產品檔與測試一個都不在 diff 裡。共用檔逐項核過：`package.json` = main ＋ 一條 `check:watchlist-instrument-type`（命令與 source 相同）＋ static 串接一處（前一項同為 `check:weekly-export-cumulative-labels`），main 的 `check:dashboard-metric-meaning` 等全保留；baseline 只改 5 行 watchlist sourceHash，舊值→新值與 source 的 delta 完全相同；tap inventory 保留 main 的 `reachableFiles: 426` 與 239 筆，只加 source 那 1 筆 `watchlist-type-select`；dispositions 前 33 筆與 `live`／`proposals`／`helperEntries` 等其他欄位等於 main。

## 3 筆 source 未合 event 不帶入：同意，但要求披露

source 的 3 筆（`a0e9d3037a254a3a87926c41a9bc6b1dfe87fcae6ecd1abc8af63ce4d3160d7d`、`b398bd86ad168ecf505bd6fc1c2d137fc404179027203a8e8847755472fff1b9`、`036a0c769f9fea682d98cdb696fb45eb7f4996e9cc77746f97b307e9923ef516`）接在原始 retire 事件（`5472868c…`／`63084e8a…`／`c5ecf8ad…`）後面。main 已經在同樣的 prior 上接了兩輪 revalidate（#1550、#1560 替代）。如果硬搬進來，ledger 會出現從舊節點分岔的事件，而且它們的 subject 是 oldBase 的 fixture／resolution，在新樹上一定 stale——等於把沒在 main 上發生過的事寫進 main 的歷史。不帶入是對的。

**要求（綁定條件之一）**：canonical 新 review `docs/reviews/2026-10-27-replacement-1559-main-29a3d4fe-review.md` 必須寫明：

1. 這 3 筆的 eventId 與原 subjectManifestHash（`aadc3c92…`／`ad325054…`／`483a6ddb…`），以及它們**沒有**進 main ledger；
2. 原文與原事件只存在原 PR／branch／commit `5f01ff2af40c3c077f1d8c24a3616a8d125edfba`，還原方式：`git show 5f01ff2af40c3c077f1d8c24a3616a8d125edfba:config/raw-number-ratchet-dispositions.json`（取 `events[15..17]`）；
3. 帶過來的 `docs/reviews/2026-10-27-prefix-1529-ratchet-revalidation.md` 是歷史原文，裡面的 3 個 ACCEPT 對新 main 不生效，不得拿來當新事件的 evidenceRef。

## 綁定條件（給主責；任一條不符，我的簽字作廢）

1. 9 筆各寫 `cross_model_review = {"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":<上表該列>,"verdict":"ACCEPT","evidenceRef":"docs/reviews/2026-10-27-replacement-1559-main-29a3d4fe-review.md"}`，`reviewRefs` 維持只含該 evidenceRef。除此之外不得動 `subjectManifest`、`override`、其他事件或其他欄位。
2. canonical 新 review 逐字收錄本檔，並含上一節 3 點披露。
3. **3 個 header-price-sync fixture 不可跑 prettier。** 我實測：它們現在不是 prettier-stable（`npx prettier --check` 報 warn），而 `lint-staged` 對 `*.json` 會 `prettier --write`。排版後 bytes 會變（例如 `as-of-9d2aaf63.json` 會從 `ea521b11…` 變成 `a18fa2d7…`），subject 立刻 stale。提交的 blob 必須是現在這份 bytes：
   - `tests/fixtures/header-price-sync/as-of-9d2aaf63.json` sha256 `ea521b11b389e67cfee8fd76799f9386ee4ab0b3a2cf6c18e78f3745b36748f8`
   - `tests/fixtures/header-price-sync/as-of-a2586c95.json` sha256 `833147dc7ebe52850c0cc57b89cd38bde2a3480e3c98f6bd0a6206bf7b403546`
   - `tests/fixtures/header-price-sync/as-of-b11eb37e.json` sha256 `8229b813bf8ac1d321f09ab2e27c6e073ca07837d79b815625ea6ddde5f5982e`
   - `src/lib/watchlistUtils.js` sha256 `23b860b3ac8a8ebb55c1773176b1aac42d2a34070135e7b9107ce19122a6a072`

   排版後那組 hash 我**沒有簽**；若一定要排版，就要重算 subject 再送審，不得把我的簽字改綁到新 hash。dispositions 跑 prettier 沒關係（`subjectManifestHash` 是物件 hash，跟排版無關，dispositions 也不可列入 subject）。
4. commit 後對 HEAD 再驗：9 個 `hash(subjectManifest)` 仍等於上表、每個 subject 檔 blob 等於 manifest、提交後原 CLI 為 `REVIEW_ACCEPTED`，required exact-head CI 全綠才可合。

## 評分

- correctness 10：產品 bytes 與 source 等價；三個共用登錄檔的整合都是「main 原樣＋source 的 delta」；9 個 subject 新鮮、closure 完整、oracle 由 CLI 實算相符。
- regression-safety 10：main 的 33 筆事件、chips／dashboard 檔與測試、tap 與 package 既有項全保留；沒有刪除或改寫 main 內容；source 3 筆不帶入避免 ledger 分岔。
- coverage 10：source／freshness／closure／oracle／override／witness／整合都逐項以工具重算，不只看作者報告。

界線：上述分數不含 exact-head CI、full static、browser 與 watchlist 單元測試的實跑（本輪窄審沒跑，交提交後 CLI 與 required CI）；Live-Readiness 不在本輪。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 29a3d4fee44eb431b17536cf3cf55f8ee10c145a. Original 33 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

## Codex history integration receipt

The three unmerged source events below are retained in original PR #1559 / #1565, branch and immutable commit 5f01ff2af40c3c077f1d8c24a3616a8d125edfba. They are not replayed into this main ledger; main's 33 events and all other fields are preserved, followed by nine newly reviewed revalidations.

| Original eventId | Original subjectManifestHash |
| --- | --- |
| a0e9d3037a254a3a87926c41a9bc6b1dfe87fcae6ecd1abc8af63ce4d3160d7d | aadc3c92c0c2592aad620ef8285ba9797fafe1c2e64e588a8ce9bb30f71749af |
| b398bd86ad168ecf505bd6fc1c2d137fc404179027203a8e8847755472fff1b9 | ad325054998828ac0f524b13841b7acccbde4a4590ef9af07662ad746fae56cf |
| 036a0c769f9fea682d98cdb696fb45eb7f4996e9cc77746f97b307e9923ef516 | 483a6ddbc081b6bbb442d2de135cfc88f04eeb5e85b6faaeca897f0d8ec48197 |

Restore the complete original events with `git show 5f01ff2af40c3c077f1d8c24a3616a8d125edfba:config/raw-number-ratchet-dispositions.json` (events indexes 15 through 17). The retained `docs/reviews/2026-10-27-prefix-1529-ratchet-revalidation.md` is historical text: its three ACCEPTs do not approve this new main, and no new event uses it as evidenceRef.

## Codex review disposition

Read the full Claude original and adopt all nine exact subject approvals and integration/history conditions. Format drift is a conditional risk: this fresh worktree has configured core.hooksPath=.husky/_ but that directory is absent. Use the normal git commit entry without hook overrides, then verify every committed subject blob; do not rewrite witnesses, broaden policy, or move any signature to a different hash. Original CLI and new required CI remain separate.

# PR #1589 / #1184 唯讀複審 · Claude R6（R5 修正＋raw-number 三筆新 subject）

- 審查者（實際身分）：Anthropic Claude Opus 5.5，model id `claude-opus-5-5[1m]`；ledger `reviewerModel` 欄位值應寫 `claude-opus-5-5`。實作模型：Codex GPT（OpenAI 家族），兩者家族不同，符合 F5 獨立性。
- 唯讀：沒改 code、ledger 或簽字欄；沒 commit／push／merge／派工；沒啟動任何測試、沒等 CI。唯一寫入就是本檔。分析用的小腳本放在 session scratchpad，只呼叫 repo 函式讀資料、不寫任何 repo 檔。
- Execution root：`/home/chenkuichen/app/test.worktrees/1184-header-more`（`pwd -P` 相符；host `jcv-code-dev`）；HEAD `4e46eab5e048d86e04b7116345cbbe5ff33b222f`＋未 commit 候選 7 檔（6 M＋1 新檔），`git status` 與 brief 相符。
- 共用環境：`shared-context.py check` PASS，revision 107，state SHA `3f6e7579…bef520224`。
- 方法 tag：`static-diff`＋repo 函式重算＋讀既有收據。先讀了我方 R5 原文 `.tmp/1184/claude-r5.md` 與主責 `.tmp/1184/codex-response-r4.md`，沒有用轉述。

## 結論

| 部分 | 判定 | correctness | regression-safety | coverage |
| --- | --- | --- | --- | --- |
| UI（R5 修正：overlay 單元測試、e2e、hook 註解、NAV 說明） | **ACCEPT** | 10 | 10 | 10 |
| raw-number 三筆新 subject | **三筆都 ACCEPT** | 10 | 10 | 10 |

兩個判定都只綁下面「綁定的 bytes」列的內容；任何一檔 bytes 變了就作廢重審。這不是合併核可：候選 tree 的完整 static、commit 後原 CLI 收據、exact-head required CI 都還沒有，各自是合併門檻。

### raw-number 三筆（逐筆）

| censusId | eventId | subjectManifestHash | 判定 |
| --- | --- | --- | --- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `ebf8a9e37cd886ec2321b0d625dde88482067efbed0f5402c4c5034a7b0d00d8` | `4c39f135843c0ec97e4bb1007ca2c0658740a27aeb15f18aaedef9da85121fb4` | **ACCEPT** |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `e161cc22e789b2adee04d8c3ca49deb68ed8e19d025bc7b9f75b3d62d10552aa` | `d6b2de10628c666ffc783721d5fef965be6436a8916ee6e36b8c3e6f46380047` | **ACCEPT** |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `54af954d4fb985d2f4defbd84c97db77c5e3587a35be28c5c4478fed0073cb40` | `020dbe79ea93edba834ff2324049afe09a9b85d5931dfa9cdefe966cf21a7dc2` | **ACCEPT** |

逐筆理由：

- `ebf8a9e3…`：target `src/lib/asOfPresentation.js` span 1763–1789＝`toNullableNumber(match[1])`；priorEvent `766ad04bcb9a593fa2edd7e1133bf0ebf8a776eb3c12df0524fe95644841e9d3`，是這個 censusId 在 HEAD 的最後一筆（idx 57）。
- `e161cc22…`：span 1806–1832＝`toNullableNumber(match[2])`；priorEvent `aa8e61b5190aa7d6c8ac44d6f14642b78d62b8ded111227ed9f2be14ed99035f`（idx 58）。
- `54af954d…`：span 1847–1873＝`toNullableNumber(match[3])`；priorEvent `53321c333151ee26dc17f9b29b2d33f09e095a25b3076eca1f8b5dda135cbff8`（idx 59）。

三筆共同：跟 prior 比，只有 `eventId`、`priorEvent`、`reviewRefs`（換成 `docs/audits/issue-1184-header-more-raw-review.md`）、`cross_model_review`（清成 null）、manifest 的 NAV hash（`69c3e314…`→`02c793f3…`）、manifest 的 `resolutionHash`（`b8424726…`→`530d7cc7…`）六處不同。`action`、`kind`、`override`、`machineFindings`、`targetRefs`、`contractRefs`、`witnessRefs`、`fromEvidenceHash`、manifest 的 `policyVersion`／`oracleHash`／16 個檔名都跟 prior 逐欄相等。

## UI 部分：R5 四個 finding 的收尾

### R5-2（唯一扣分）已收，tooth 有實證

`tests/design-fidelity/overlay.test.jsx:225-260` 新增三案 `explicit`／`active`／`activation`。我逐行推過三案的狀態：

- 共同前段：`#parent` 用 `trigger: () => launcher` 註冊後 release，**沒有移除** `#parent`；`:242` 斷言 `isOverlayRestoringFocus()` 是 true，證明舊的還焦還在排隊，`restorationTrigger` 是 `#launch`。這正是我 R5 草稿要求的前提。
- `explicit`：第二個 owner 自帶 `trigger: () => target`。
- `active`：`:240` 在第一個 owner 還是頂層時聚焦 `#tail`（在 owner 範圍內，`focusin` 不動作），然後才 release；所以排隊中的還焦沒有被 `focusin` 提前取消，跟 brief 說的一致，不是靠取消來假驗。
- `activation`：release 之後 `captureOverlayTrigger(target)`。這時焦點在第一個 owner 的容器 `#parent` 上（jsdom 沒版面，`focusInitial` 退到容器），所以這案同時也擋住「activeElement 排在 activation 前面」的錯序。
- 收尾：第二個 owner release、移除 `#child`、跑完 frame，`:257-258` 斷言焦點是 `#tail`、不是 `#launch`。健康版不是自動成立：如果 trigger 是 null，fixture 沒有 route-content，焦點會留在 BODY，一樣會紅。

mutation 收據：

- 驅動腳本 `/home/chenkuichen/app/test.worktrees/1184-trigger-mutation/priority-mutation.py` 我讀過：把 `inheritedTrigger` 搬到 `||` 鏈最前面、刪掉鏈尾那一位，有 `assert s != original`，`finally` 還原，最後比對還原後 bytes。
- 那棵 worktree HEAD 同為 `4e46eab5…`，`overlay.test.jsx`（`4bf1e8b9…`）與 `overlayIsolation.js`（`4b3d744f…`）的 sha256 跟本 worktree 相同。
- `priority-healthy.log` 3 passed、`priority-mutant.log` 3 failed（三案都是 `expected <button id="launch"> to be <button id="tail">`，紅在 `:257` 指定斷言，不是 TypeError）、`priority-restored.log` 3 passed；`priority-mutation.json` 為 `0/1/0`、`sourceRestored: true`。

### R5-3 已收（兩條路徑都補了）

- `tests/e2e/headerMoreActions.spec.mjs:436-479`：強制 rAF 的連續確認框案改成 1280／375 兩份。375px 走的是 manager 有 parent（手機抽屜）的分支：第二個框繼承 `backup-import`，Escape 後 `inside(parent, trigger)` 成立，焦點回抽屜裡的匯入鈕，抽屜保持開著。推論舊 source（沒有繼承）會讓第二個框的 trigger 是 null，焦點落到抽屜容器，`toBeFocused` 會紅；**這一份沒有實跑紅**，1280 那份的紅在 R5 已有 `frame-red.log`。
- `:523-553` 新增反方向選檔：768×1024 開抽屜→匯出→點匯入→轉 1024×768→取消或選檔。取消：桌面 toggle 有焦點、`header-saved-status` 不變（沒有通知）、`aria-expanded=false`；選檔：確認框出現，Escape 後焦點回 `.app-shell.route-content`。另外斷言 `#header-backup-file-input` 轉向前後是同一個節點。這跟我 R5 依 source 推的兩個結局一致，也合 NAV 12a「取消回當下頁首操作 toggle」「launcher 失效回 route-content」。
- 收據：`r6-browser.log` 跑完整 `headerMoreActions.spec.mjs`（19 案）＋`weeklyExportLive.spec.mjs`（2 案），`21 passed (3.8m)`，時間約 20:21–20:25，晚於所有 UI 候選檔最後修改時間（最晚 20:19:26）；新增的四案是 `[15/21]`、`[16/21]`、`[18/21]`、`[19/21]`。`r5-coverage-browser.log`（20:15）跑在 spec 最後修改（20:15:16）附近，我不拿它當證據，以 r6 為準。

### R5-4 已收

`src/hooks/useHeaderMoreActions.js:128-130` 新註解：「選了檔就交給確認框 owner；只有完全沒有 owner 的結局才走選檔 fallback；確認框 launcher 失效時跟著 parent scope／route content」。對照 `:131-146` 的實際邏輯正確，不會再誘導人刪掉 F3 的補救。這輪 hook 只改了註解，沒有改邏輯。

### R5 建議 3（LOCK 補一句）已收

NAV-HEADER LOCK 契約 12 的「實作現況」後面多兩行：manager 取消舊 restoration；新 owner 先用自己的 trigger、activation 與有效 activeElement，都沒有才承接排隊中的 launcher；Header 不註冊第二個 modal owner，只補無 owner 終局。對照 `overlayIsolation.js:213-223`、`useHeaderMoreActions.js:133-146`：「有效」只修飾 activeElement，跟 code 一致（前兩位本來就不檢查可不可用，這是 R5 我說不建議改的刻意設計）。這段是實作事實說明，放在 12a 之前，12a／12b／12c 的行為條文一字未動；OVERLAY 契約 4 也沒改。讀 LOCK 的三支 nav 測試只在檔頭引用路徑，不比對全文，不受影響。

### UI 其他收據

- `r6-fidelity-r2.log`（20:29:22）：prettier 三檔通過；18 個測試檔 `533 passed (533)`。比 `4e46eab5` 的 530 多了剛好新增的 3 案，所以整個 overlay 檔一起跑過，沒有測試之間的狀態互相干擾。
- `r6-source-freeze.json` 的 15 個 hash 跟我現在讀到的檔案 sha256 相同（下表）。

### UI 分數理由

- correctness 10：這輪產品程式只改註解；新測試的斷言跟 OVERLAY 4、NAV 12a 原文一致。
- regression-safety 10：沒有邏輯改動；完整 headerMoreActions＋weeklyExportLive 21 案、fidelity 533 案在同一份 bytes 上全綠。
- coverage 10：R5 唯一扣分項（R5-2）補上了，三個位置各有一案，inherited-first mutant 三案全紅有實證；R5-3 兩條路徑都有測試。375px 那份沒跑紅是推論界線，R5 已說明這項單獨不足以扣分。

## raw-number 部分：怎麼核的

### 1. baseline（`config/raw-number-ratchet-baseline.json`，sha256 `9aa0e99d…`）

- 用 repo 的 `universe()`＋`inventory()` 在工作樹重產：`version／policyVersion／scope／entries／total／fileCount／families／perFile` 8 個 key 跟 HEAD 深度相等，HEAD 跟 base `d93db8ac…` 相同。結果是 628 debt、C=352、fileCount 140。
- `fileCoverage` 差異剛好 4 列：3 列更新（`src/components/Header.jsx`、`src/hooks/useWeeklyReportClipboard.js`、`src/lib/overlayIsolation.js`）、1 列新增（`src/hooks/useHeaderMoreActions.js`），沒有刪除任何一列。brief 寫「4 個 sourceHash 和新增 hook coverage」，實際是 3 改＋1 新、合計 4 列，不影響判定。
- 整份檔案 bytes 等於 `json(重產的 inventory)`，代表沒有手改。

### 2. dispositions（`config/raw-number-ratchet-dispositions.json`，sha256 `9a4ac674…`）

- `version／policyVersion／live／helperEntries／proposals` 跟 HEAD 相等；HEAD 跟 base 相同；`events` 前 60 筆跟 HEAD 深度相等，只在後面加 3 筆 `revalidate`／`migrated-nullable`。
- 63 個 eventId 不重複；`activeEvents()` 對這三個 censusId 都指向新的一筆。整份 bytes 等於 `json(parsed)`。
- 用 repo 的 `hash()` 重算：三個 `hash(subjectManifest)` 等於上表，也等於 `.tmp/1184/raw-subjects.json` 的宣稱值，manifest 內容深度相等；eventId＝`hash([priorEvent, 'issue-1184-code', subjectManifestHash])` 重算一致；NAV hash `02c793f3…` 等於工作樹 NAV 的 sha256。
- `subjectFresh()`：三筆 prior 在 HEAD 與工作樹都只回 `[NAV, 'resolution-map']`；三筆新的回 `[]`。

### 3. resolution（獨立驗）

- 我在 base 和工作樹各算一次 resolution map：`b842472617e8c7e58673173d41881bebebe137ff21e38d262f4f5bd3ac35e9a9` → `530d7cc709814c5e44bac0cae93f38e1e368ef1651c4489c88cdaa5d76984ba0`。HEAD 已經是 `530d7cc7…`，表示這個變化來自本 PR 前面加 hook 的 commit，不是本輪。
- 兩份 map 逐筆比對，只**多了 3 筆、少了 0 筆**：`Header.jsx → ../hooks/useHeaderMoreActions.js`、`useHeaderMoreActions.js → ../lib/overlayIsolation.js`、`useHeaderMoreActions.js → react`。全域 hash 變動完全由新 hook 的 import 解釋，這三筆都不在 AsOfLabel 這幾個單位的依賴裡。

### 4. closure

- manifest 除了 NAV 以外的 15 個檔（`package-lock.json`、raw-number 工具與 lib、`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`tests/fixtures/header-price-sync/` 下的 witness 與 consumer），從 base 到工作樹 `git diff` 是空的。
- 原生報告裡沒有 `SUBJECT_MANIFEST_INCOMPLETE`，也沒有 `M1-M4-oracle` stale。這代表 runner 自己推導的最小檔案集合（`check-raw-number-ratchet.mjs:520-536`）都在 manifest 裡，oracle 也沒變。
- 稽核檔 `docs/audits/…raw-review.md` 不在 manifest 裡，dispositions 依規定也不能在裡面。所以主責之後把本報告原文寫進稽核檔、再填 `cross_model_review`，都不會讓這三個 hash 作廢。

### 5. override 與 UON 理由

- 從原生報告取出三個 `UNOBSERVABLE_ON_NULL` 的 positions（file `src/lib/asOfPresentation.js`、owner `parseAsOfMonthDay`、上表 span、`revision: "H"`），用 `hash({code, positions})` 重算，跟各自 `override[0].findingHash` 相同；positions 的檔案在 manifest 裡；rationale 有值；override 跟 prior 逐字相同。
- UON 理由成立：`parseAsOfMonthDay` 第一行是 `String(value || '').trim()`，null／空字串／空白／false 都會變成空字串，在 `if (!raw) return null` 就離開，到不了三個 capture。capture 是 `\d{4}`、`\d{1,2}` 這類非空數字串，所以 mutant `Number(match[i])` 跟 `toNullableNumber(match[i])` 在所有走得到的輸入上結果相同，是等價 mutant，不是藏起來的 null→0。`asOfPresentation.js` 從 base 到工作樹沒變。沒有把 UNOBSERVABLE 算成 KILLED，也不關 #941。

### 6. 原生未簽 gate

- `.tmp/1184/raw-unsigned.json` 我第一次看時是 0 bytes，因為還在寫；20:23:31 寫完後我讀的是最終版。它是 `raw-unsigned.json.gz` 的摘要，gz 解壓後 sha256 `6c52af5a…` 等於檔內 `fullReportSha256`；完整報告 `mode: report`。
- 報告的 inputs（467 個 source、9 個工具、10 個測試檔）每個 hash 都等於我現在讀到的 bytes；`resolutionHash` 是 `530d7cc7…`。
- 12 筆 violation：三個 AsOfLabel 單位各一筆 `UNOBSERVABLE_ON_NULL`／BLOCKED 加一筆 `REVIEW_REQUIRED`／BLOCKED，另外 6 筆 `src/components/overview/DashboardPanel.jsx` 的 `STALE_EVIDENCE`／warning。`4e46eab5` static 裡的 `STALE_BASELINE` 和 AsOfLabel 的 `STALE_EVIDENCE` 都消失了。跟 brief 說的一致。
- 只在記憶體裡模擬（沒寫任何檔）：用 `reviewerModel: claude-opus-5-5`、`implementerModel: Codex GPT`、正確的 subjectManifestHash、`verdict: ACCEPT`、`evidenceRef` 指向稽核檔，`validReview()` 三筆都回 true；把舊 shepherd 簽字原樣套到新 subject 上，三筆都回 false，所以舊簽字沒辦法被沿用。依 `check-raw-number-ratchet.mjs:556-570`，簽好之後 UON finding 會變成 `REVIEW_ACCEPTED`、`REVIEW_REQUIRED` 不再產生；其他 6 筆是 warning，不擋。**完整 checker 帶模擬簽字我沒有實跑**，exit 0 是依 code 與 library 函式推論，要以主責填簽後重跑原 CLI 的收據為準。

### raw 分數理由

- correctness 10：每個 hash 都用 repo 函式重算一致；差異只在 NAV 與 resolution 兩個必然要變的地方；UON 理由是真等價。
- regression-safety 10：baseline 帳務深度不變，ledger 前 60 筆一字不動，checker 沒有被放寬（`scripts/` 沒有 diff）。
- coverage 10：closure、resolution、override 綁定、未簽 gate 四個面都核到；剩下沒實跑的只有帶模擬簽字的完整 checker，這屬於主責簽後重跑的範圍。

## 界線（不扣分，但要寫進 audit）

1. **6 筆 DashboardPanel 歷史 warning 的依賴清單變長了。** 在 base 上它們已經 stale，原因是 `finmindClient.js`、`twseMarginAdapter.js`、`portfolioUtils.js` 三個檔。本 PR 改了 `src/lib/overlayIsolation.js`，又加了 hook import，所以原因多了 `overlayIsolation.js` 和 `resolution-map` 兩項。依決策 F2，checker 用 head 產品重跑後機器條件仍成立，而且 finding 只剩 `STALE_EVIDENCE`，所以照樣是 warning；closure 模式會紅。這 6 筆我沒審也沒簽，audit 不要寫成「與 base 完全相同」，要寫「仍是既有 warning，drift 原因多兩項」。
2. 本報告只綁下表 bytes。之後只要 16 個 manifest 檔任一檔變（包括 NAV 再改字）或 src 裡任何地方多或少一個 import（resolution map 就會變），三個 subjectManifestHash 全部作廢，要重審。
3. 候選 tree 的完整 `verify:local:static`、commit 後原 CLI 收據、exact-head required CI 我都沒看到結果，不當作已綠。commit hook 如果改了任何 staged bytes（例如 prettier），本報告也跟著作廢。
4. R5 的殘餘界線不變：F3 補救的毫秒級窗口、只有 chromium 實跑（沒有 WebKit）、OVERLAY 指定的 `drawerBackgroundInert.spec.mjs` 交給 CI。

## 綁定的 bytes（sha256，皆為現在工作樹實讀）

| 檔案 | sha256 |
| --- | --- |
| `config/raw-number-ratchet-baseline.json` | `9aa0e99d9684804859538022c8960572d694429817198ccb933a29cb68e43fa3` |
| `config/raw-number-ratchet-dispositions.json` | `9a4ac674d4ca8146e211feae1a46c6524668541abca1f5031ab9afac227248b0` |
| `docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md` | `02c793f320ae5421d66d4ac5b2c646a9e554151147a4e2daa49bd1079d3e6b61` |
| `src/hooks/useHeaderMoreActions.js` | `39385838e1f5f8c4986b88d9f8bede41837377b934a8378b7ee9280cfca93a6f` |
| `tests/design-fidelity/overlay.test.jsx` | `4bf1e8b9900ad18cfaf5895c10a5f9f7f7bfedd85008b8fbb44053ae5e22f558` |
| `tests/e2e/headerMoreActions.spec.mjs` | `b6fba9350824197a6caa64f76c3060d604cbf5aa4387e6796c2e277677ca7998` |
| `src/lib/overlayIsolation.js`（HEAD 內容，未改） | `4b3d744f6df1593d4d404286643359bb9a1d31246a7489c4b519c22eeecd46f7` |
| `docs/audits/issue-1184-header-more-raw-review.md`（目前是佔位檔，不在 manifest 裡） | `5d710dbcc9fb8bdc96411ee29436ec2f62a0366639eb0ceee37563ea04f512be` |

## 給主責的最短行動清單

1. 把本報告原文收進 `docs/audits/issue-1184-header-more-raw-review.md`，再為上表三筆各填 `cross_model_review`：`reviewerModel: "claude-opus-5-5"`、`implementerModel: "Codex GPT"`、各自的 `subjectManifestHash`、`verdict: "ACCEPT"`、`evidenceRef` 指向該稽核檔。
2. commit 後先比對 commit 的 bytes 跟上表一致（特別注意 hook 改寫），再重跑原 CLI（ordinary 與 CI=true）。預期 exit 0、`REVIEW_ACCEPTED 628 debt; C=352`、6 筆 DashboardPanel warning 保留。
3. exact-head static 與 required CI 完整綠才進合併流程；本 ACCEPT 不涵蓋 CI、部署，也不關 #941。

## Codex 採納與執行界線

已讀上述完整 Claude R6 原文，採納 UI 及三個 exact subject 的 ACCEPT 10/10/10。只填新三筆簽字，原 60 筆事件、debt、finding／override、witness、checker 均保留。六筆既有 DashboardPanel warning 的 drift 原因新增 overlayIsolation.js 與 resolution-map，沒有宣稱與 base 完全相同，也未對它們重新簽字。候選原文保存在 .tmp/1184/claude-r6.md；本機原生重跑、最終 head 與 GitHub CI 各自驗收，不以本審查代替。


# 2026-10-29(Thu) CI repair / linear replacement · Claude R1 原文

# #1589 verify-local repair / linear replacement · Claude R1 窄審

- 審查者：Claude Code（claude-opus-5-5），只讀；未改 production／config／測試，未 commit／push／merge／部署，未派工。
- 執行 root：`/home/chenkuichen/app/test.worktrees/prefix-1589`，host `jcv-code-dev`，HEAD `3da9aa4974275320ad9882ed7465f38755be3240`（工作樹已 staged 16 檔，非我所為）。shared-context check PASS revision 107。
- 寫檔時間：2026-10-29(Thu)。

## 結論

| 範圍 | correctness | regression-safety | coverage | 判定 |
|---|---|---|---|---|
| 窄審1：`tests/e2e/drawerBackgroundInert.spec.mjs` 相對原 `24b3af15` 的 delta | 10 | 10 | 10 | **ACCEPT** |
| 窄審2：raw ledger main63 保留＋3 筆新 revalidate subject | 10 | 10 | 10 | **三筆皆 ACCEPT**（見下表） |

這是窄審，不重審整個 #1184 UI，也不是 required checks。本機測試不算 required 綠。另外看到整合跑有一筆 headerMoreActions landscape 失敗，不在本窄審範圍，但在 PR 前必須處理（見「界線」第 3 點）。

## 實讀 source 與 hash（sha256，現 bytes）

| 檔案 | sha256 |
|---|---|
| src/lib/overlayIsolation.js | 4b3d744f6df1593d4d404286643359bb9a1d31246a7489c4b519c22eeecd46f7 |
| tests/e2e/drawerBackgroundInert.spec.mjs | 13881956c491c6feee21c1e003d781077e68fe9e5203cedf9446e8a300a75454 |
| config/raw-number-ratchet-baseline.json | 6a88dd9e24af28a37baac37af7677a810d7bc2cd61f80b68df628e8d3dd3f1a1 |
| config/raw-number-ratchet-dispositions.json | 94a2f3977c1f0d31b2ff6cac60c392b9cbf228f7b0cc3dbd04935329ac0f191f |
| NAV-HEADER-DESIGN-LOCK.md | 02c793f320ae5421d66d4ac5b2c646a9e554151147a4e2daa49bd1079d3e6b61 |
| OVERLAY-DESIGN-LOCK.md（main／原 head 同 bytes） | 4ac73bde1f311f680757ccd4271b871facb3c0d0b48140bba07cf2c4d6f23118 |
| src/components/news/InformationEventDrawer.jsx | c614fb476bd79ae334440b5b9b6ff7904d8a4a9cd6498e76a7ba74dd2f9ebd32 |
| src/components/common/CmdKPalette.jsx | ebfc60098453a6a6c577306a3aa96c446d0ebd6cd9a0ecee04554940a1149ec8 |
| src/lib/asOfPresentation.js | 0ad75888793f4ca7ae3dc043d51e1275f1c0c94fa1db0f3592414c0f533d212e |
| .tmp/prefix-1589/diagnosis.md | fe93b48d8db83e46c0f4c299106b6a0e2be3ed1de83ec0e455b4c14e65f80c37 |
| .tmp/prefix-1589/focus-oracle.patch（= `git diff 24b3af15 -- spec`，逐字相同） | 6efdd9424cd6d51d935b67a20f29d4727b7287c6a85ebeb630fac63f219a96d7 |
| .tmp/prefix-1589/after-ready.log | 78fd3dd417c549f3d2adc4d8a48682af944ee99f915620c23641d9ecadbf68f9 |
| .tmp/prefix-1589/mutation-receipt.json | 87c18708a6e9850b4386cd5831717f9a5968395b8d67adff8831f899c35eb9ee |
| .tmp/prefix-1589/mutation-no-inheritance.log | 48ee8a2195e1879075aba841e6836e6cd885ae65e4494bf71cf8a888784f3f4f |
| .tmp/prefix-1589/mutation-inherited-first.log | 76cc50060047c27d3fe38ed943d1a05ce2bade93267d918938298a016aded94e |
| .tmp/prefix-1589/restored-green.log | d8e4fee6b739ae1c68023b8ae6b5971a3f81b6d087b3eee7263f2633d87e2494 |
| .tmp/prefix-1589/raw-subjects.json | 08cc1680a3fdc2c5f23a5302747c3b03a6aa66471b33f8450f739bad8b6d9cf0 |
| .tmp/prefix-1589/raw-prepare.log | bb4c5d10768a02eace3eee471ce077abdd9bc4e07519f66f4a1cf7e21a6fe06a |
| .tmp/prefix-1589/raw-report-summary.json | 7e2f1aca29aa7f0cfc551f967a48e211ea054bf9b36b44be86bb8e9973b0e9cc |
| .tmp/prefix-1589/raw-unsigned.json（＝ .gz 解壓 bytes） | c0080ccc3de4f11e8c5d8596b6ae61154427a7ab0f9078b7f66b05eb9e6679bd |
| /home/chenkuichen/app/test/.tmp/prefix-1589/pi-review.json | ffd1778a52c5ab16ee15c31c6d814c8707354e60dcb4d13d8f20be3eeb3dbce1 |
| /home/chenkuichen/app/test/.tmp/prefix-1589/raw/failed-run-40689065437.log | b7a48057bd6595f7beff90597cc3d7bd71180e404d745a6c455c835d98ce0435 |

`review-source-freeze.json` 四檔、`feature-preservation.json` 13 檔，現 bytes 與 `git show 24b3af15:<path>` 兩邊都逐一相符（寫檔前又重驗一次，仍全符）。原 PR 淨變更 15 檔＝13 檔＋2 個 raw config；新分支多出的只有 spec。main `d93db8ac..3da9aa49` 改的 11 檔與這 13 檔沒有重疊。

## 窄審1 · 焦點 oracle

### 原失敗是真的，而且是 oracle 少算一個合法來源

- 原 CI log `failed-run-40689065437.log:119558`：`{"captures":1,"scopeEntries":1,"opener":"BODY","expected":"information-event-drawer","active":"information-event-drawer-close","valid":false}`，指向 spec `1484:58`；同 step `1 failed / 16 passed`。
- 本機原 head（`1184-header-more` 樹，HEAD=24b3af15、乾淨）`before.log:17` 重現同一行。
- main 3da（`prefix-1589-main-witness` 樹，乾淨）PASS。我另外讀了它的 replay：資訊抽屜與持倉兩條都是 `opener: BODY` → `active` 是 parent container。所以 main 沒有繼承，BODY 時落在 parent；PR 加了繼承（`overlayIsolation.js:214`、`:223`、`:270-271`），BODY 時改成回 close。原 spec 三版 blob 相同（`50ab8915…`），舊 oracle `BODY→parent` 是針對 main 行為寫的，PR 沒有同步。

### delta 有沒有放寬或倒推

沒有。

- 舊：`available(opener) ? opener : parent`。新（spec `:1472-1477`）：`available(opener) ? opener : available(pendingLauncher) ? pendingLauncher : parent`，最後仍是 `active === expected` 的 exact identity（`:1487`）。任一狀態下只有一個 expected，不是「parent 裡任一 control 都算」。
- 中間層的來源是 `:1423` 在**第一次** Ctrl+K 之前抓的 DOM `activeElement`，不是讀 manager。前一行 `:1414` 已斷言它就是 close，中間只有 `captureClosed`（只截圖、讀狀態，不移焦）。第一個 palette 的 trigger 正是這一刻的 activeElement（CmdK 沒有傳 `trigger`，`CmdKPalette.jsx` 的 `useOverlayIsolation` 只給 container／initialFocus／restoreFocus），所以這個 reference 就是會排隊的 launcher。
- 對 main 行為而言，新 oracle 反而更嚴：BODY 且 close 還有效時，回 parent 會變紅。

### 契約對照（原文）

- NAV §12：「新 owner 仍優先使用自己的 trigger、activation 與有效 activeElement，只有均無時承接原排隊中的 launcher。」
- NAV §9c 巢狀：「parent owner 仍存在時……回 parent scope 開搜尋前的有效 control，失效則回 parent dialog container（`tabIndex=-1`）」；同節也寫「允許暫時卸載造成的 BODY 焦點」。
- OVERLAY §2：「不能因設 inert 導致焦點落到 BODY，再把 BODY 當 trigger。」OVERLAY §4：「trigger 已移除／disabled／hidden 時回該 parent 的 dialog container」，以及「新 owner 接手、快速重開……取消舊 restoration；不可搶焦點」。

**反駁「BODY 是否反而應回 parent」**：不應該。快速重開時的 BODY 是第一個 palette 卸載造成的暫時狀態，不是使用者選的位置；把它當成「沒有開搜尋前的 control」，等於 OVERLAY §2 禁止的「把 BODY 當 trigger」。close 還有效，所以 9c 要求回 close；只有 close 失效才回 parent。main 的 parent 結果是較鬆的近似，不是契約要求。繼承也沒有違反「取消舊 restoration、不可搶焦」：舊的 rAF 確實被 `cancelRestoration()` 取消（`:215`），只是把目標交給新 owner，它在自己關閉時才還焦。

**反駁「close 是否只是 initialFocus 碰巧命中」**：資訊抽屜不是。`InformationEventDrawer.jsx:93` 的 `initialFocus` 是 `panelRef.current`，也就是 `information-event-drawer` 容器本身（`:138-139`），不是 close。CI 那次落在 close，只能來自繼承。持倉的 `initialFocus` 是 close-top（`HoldingDetailPane.jsx:1710`、`:1919-1922`），那條路自身無法分辨；但 main replay 顯示持倉 BODY 時落在容器，表示 manager 沒有任何路徑會在這個流程把焦點補回 initialFocus（`restore()` 有 parent 時只做 `focus(trigger) || focus(parent.dialog())`，`:287`；MutationObserver 只在 `!restoration` 且焦點在 owner 外才 `focusInitial`，`:243`）。

### 新 native witness 有沒有咬住 inheritance 與 priority

有。

- `:1540` 起：fixture 在 route-fulfilled 的空白頁直接 import `/src/lib/overlayIsolation.js`（與 `:185`、`:942` 既有 native 測試同一種 import 方式；CI 那步跑整份檔案，`package.json:168`）。parent 的 `initialFocus` 是 `#initial`，launcher 是另一顆 `#launcher`，並斷言 launcher 真的有焦點（`:1566`）、第一層卸載後是 BODY（`:1573`）。
- expected 由 scenario 對 fixture 節點直接決定（pending／settled→launcher，active→new-target，removed／disabled／hidden→parent），不讀 manager；比對 `document.activeElement === expected`（`:1605`），並驗 root 仍 inert，最後釋放後 inert 移除。
- 同一個 browser task 內做「關前 owner→移除 DOM→開後 owner」（`:1593`），rAF 和 MutationObserver 都插不進來，pending 分支是確定的，不靠時序運氣。`frames()` 預設 25 frames（`:350`），超過 20-frame 重試上限，符合 OVERLAY §4 oracle。
- 我照 source 逐步推過六個 scenario：pending 靠 `inheritedTrigger`；active 靠 activeElement 那一層；removed／disabled／hidden 在 `focus()` 的 `overlayTargetAvailable` 被擋下，落到 `parent.dialog()`；settled 是先讓第一次還焦完成，再走一般 activeElement 路徑。都與 expected 一致。
- 反證收據：`mutation.py` 用字面替換做兩個 mutant，跑完 `write_bytes(original)` 再 assert 相等。`mutation-receipt.json` 的 `sourceSha256` 等於 freeze。
  - no-inheritance：`{"scenario":"pending","expected":"launcher","actual":"parent","exactIdentity":false,...}`（`mutation-no-inheritance.log`）
  - inherited-first：`{"scenario":"active","expected":"new-target","actual":"launcher","exactIdentity":false,...}`（`mutation-inherited-first.log`）
  - `restored-green.log`：還原後 `1 passed`；`after-ready.log`：3 個目標測試 `3 passed`。
- explicit `trigger` 與 `activation` 對 inherited 的優先序，由原 PR 的 jsdom 測試 `tests/design-fidelity/overlay.test.jsx:225-227`（`it.each(['explicit','active','activation'])`）涵蓋；native 再補 activeElement 那層。`unit.log` 3 檔 58 tests passed。

### coverage 要誠實講的一點（不扣分，但要記）

產品 e2e 實際走到哪一層，取決於時序。`after-ready` 那次：資訊抽屜 `opener` 是 close（走第一層，沒走 pending）；持倉是 `opener: BODY`、`pendingLauncher: holding-detail-pane-close-top`（走了 pending，但那顆剛好也是持倉的 initialFocus）。所以產品 e2e 這一輪沒有「確定」走到有鑑別力的 pending 分支，真正咬住 inheritance 與 priority 的是 native witness 和兩個 mutant。三者合起來是完整的；但不能只拿產品 e2e 綠燈說「繼承已驗證」。

## 回應 diagnosis 內的 Codex 初判與 Pi 反駁

- Codex 初判原文：「原測試1468只從第二次keydown及之後focusin推導expected，BODY時直接選parent，漏掉第一次開搜尋前仍有效的pending launcher。」→ **同意**，有 main 與原 head 兩邊 replay 佐證，不是只靠推論。
- Codex 初判原文：「這不是容許任意parent control。」→ **同意**，新 oracle 仍是單一 expected 加 exact identity。
- Pi 原文 1：「第二次 keydown 的 `BODY` 不足以推出應回 parent container。」→ **同意**，理由見上方 OVERLAY §2／NAV 9c。
- Pi 原文 2：「parent 的 MutationObserver／`focusInitial()` 可能自行把焦點送到第一個 control……即使拿掉 `inheritedTrigger`，仍可能碰巧回到同一顆 close button。」→ **在這個流程裡已排除**：main（沒有繼承）實測兩條都落在容器；資訊抽屜的 initialFocus 是容器不是 close；no-inheritance mutant 實測落 parent。Pi 擔心的情況只在持倉那條無法自證，已由非 initial launcher 的 native witness 補上。
- Pi 原文 3：「前兩者只驗 truthiness，沒有驗有效性。失效、已卸載或屬於舊 palette 的節點，可能遮蔽有效 activeElement／pending launcher。」→ **不在本修復範圍，也不構成本輪缺陷**。NAV §12 字面就是「自己的 trigger、activation 與有效 activeElement」，「有效」只修飾 activeElement；`activation` 在下一個 frame 就清掉（`:34-36`）；失效的 explicit trigger 在還焦時會被 `focus()` 擋下，落到 parent container 或 fallback，不會還到失效節點。這是原 PR 已簽的設計，本輪 bytes 未變；要改寬成「explicit 失效再看 pending」須先改 LOCK，另案。
- Pi 原文 4：「`captures: 1`、`scopeEntries: 1` 也不能證明真的跑到 pending inheritance 分支。」→ **同意**，所以我上面把產品 e2e 的時序依賴明寫出來，pending 的證據以 native＋mutant 為準。
- Pi 的四列必要驗證表與「暫時移除 `inheritedTrigger`，pending 案必須失敗；恢復後成功」→ 六個 scenario 加兩個 mutant 加還原綠燈，**全數有對應收據**。Pi 另提的「先斷言它有效且位於 parent」，spec 是靠 `:1414` 斷言 close 有焦點來滿足，沒有另外寫一行；在現行流程中等價，不列缺陷。

## 窄審2 · raw ledger

全部用 repo 原生 `hash`／`json`／`activeEvents`／`subjectFresh`／`validReview` 重算（腳本在 scratchpad，只讀，不寫檔）。

### main 前綴與 baseline

- dispositions 66 筆；把現檔截成前 63 筆、用原生 `json()` 重新序列化，**bytes 等於 `git show 3da9aa49:config/raw-number-ratchet-dispositions.json`**。`version／policyVersion／live／helperEntries／proposals` 與 main 相同。現檔本身就是 canonical `json()` 輸出。
- baseline：原生 `inventory(universe().scans)` 重生，bytes 等於現檔。`version／policyVersion／scope／entries／total／fileCount／families／perFile` 8 個 key 與 main 深度相等；total 628、C 352；fileCoverage 435→436（新增 `useHeaderMoreActions.js`），改變的 4 筆 sourceHash 都等於現檔 bytes（Header.jsx `c3800edf…`、useHeaderMoreActions.js `39385838…`、useWeeklyReportClipboard.js `474e59cd…`、overlayIsolation.js `4b3d744f…`）。
- 原生報告 `raw-unsigned.json`：status FAIL（預期，因為三筆未簽），baseCommit `3da9aa49…`，`inventory.total` 628，families `{"C":352,"D":230,"other":46}`，`delta.newSites` 是空的，`inputs.sources` 對上述 4 檔的 sourceHash 等於現 bytes，violations 與 `raw-report-summary.json` 逐字相同，共 12 筆：
  - 三個 AsOfLabel 單位各一筆 `UNOBSERVABLE_ON_NULL` 和一筆 `REVIEW_REQUIRED`，都是 BLOCKED，因為還沒簽；
  - 6 筆 DashboardPanel `STALE_EVIDENCE` warning（`dispositionSummary.stale` 同六個 id）。這是原 R6 已記的既有 warning，drift 原因多了 `overlayIsolation.js` 與 `resolution-map`。我沒有審，也沒有簽這 6 筆。

### 三個新 subject 逐筆判定

共同已核（三筆都成立）：
- `action: revalidate`。`priorEvent` 是 main 裡該 censusId 的現行 active event（main index 60／61／62，即 #1587 的三筆），現 ledger 的 active 已換成新 event，鏈是線性的。
- 跟 prior 相比，只有 `eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`（換成 `docs/audits/issue-1184-header-more-raw-review.md`）、`cross_model_review`（null）這 5 個欄位不同。manifest 內只有 `files` 裡 NAV 一筆的 hash 和 `resolutionHash` 不同，16 個檔名與順序相同。`override`、`machineFindings`、`kind`、`targetRefs`、`contractRefs`、`witnessRefs`、`fromEvidenceHash` 都與 prior 逐欄相等。
- `eventId` 用 `hash([prior.eventId,'issue-1184-ci-repair-main-integration',hash(subjectManifest)])` 重算，相同；`subjectManifestHash = hash(subjectManifest)` 與 `raw-subjects.json` 相同。
- `subjectFresh(event)` 回 `[]`；prior 在現樹是 `[NAV, 'resolution-map']`，所以確實需要 revalidate。16 個 manifest 檔另外用 sha256 對現 bytes 獨立核過，全符。`resolutionHash` 等於原生 `hash(u.resolution)` `18b5f67d…`。
- override：`findingHash` 用 `hash({code, positions})` 重算相同；positions 與原生報告裡的 UON positions 逐字相同；rationale 有值。
- UON 理由在現 source 成立：三個 span 依 UTF-16 offset 切出來分別是 `toNullableNumber(match[1])`、`[2]`、`[3]`（`asOfPresentation.js:54-56`）。`:46` 的 `String(value || '').trim()` 加上 `:47` 的 `if (!raw) return null`，會把 null／空字串／false／0 擋在 regex 之前；capture 是 `\d{4}`／`\d{1,2}`／`\d{2}`，必定是非空數字串，`toNullableNumber`（`numericUtils.js:26` 起）對非空數字串的結果與 `Number()` 相同。所以這是等價 mutant，不是藏起來的 null→0。`asOfPresentation.js`、`AsOfLabel.jsx`、`numericUtils.js`、package 檔與 `scripts/lib` 對 main 都沒有 diff。
- 簽字沒有被沿用：在記憶體裡把原 R6 的 `cross_model_review` 套到新 event，`validReview` 回 false；套 main prior event 的簽字也回 false；未簽狀態回 false；只有填入正確新 `subjectManifestHash` 的模擬簽字回 true（只在記憶體，沒寫檔）。

| censusId | eventId | priorEvent | subjectManifestHash | 判定 |
|---|---|---|---|---|
| 9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828 | d4ffae2963f8422247ace5af14be88a40e2e9bafa567492df94b6e66bc20a81b | 0ae5b1fe17ad6680530336d528370b96a0a43475126f8f8699563ff7dfd007ca | adda87db6101c018c20c338df540510aa095c806da82260699edf9e76807be99 | **ACCEPT** |
| a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd | 5fa7613a798337b6d25df8c2b78b7c740eef0a7340f33b269d68e9c837701ce9 | 39ece68ec9c0024c5bf0a29051214f1d200f035f2a560090f47431d59adb7e43 | 4e5506de3da4ba35c958ee9177f95fa508bcaa09b574775aeb7e2b15bb9a64cb | **ACCEPT** |
| b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6 | 4541c10eecd40267c14c6cba817041043ee0879d9daf94487c3fb35ab4be3fc6 | 2299092a781141dd53ece4cebc634f87d817bcae8b0cdbf988aac1839700e69d | 2aff066ff1865c9b4c38ad9c732320b8e9bd60794f7d14b04deae5ca33248b59 | **ACCEPT** |

### 簽字前主責要做的事（不是本輪缺陷，是順序）

1. 稽核檔 `docs/audits/issue-1184-header-more-raw-review.md` 現在保留原 bytes，內容只有 R6 對**舊** subject（`4c39f135…`／`d6b2de10…`／`020dbe79…`）的表，還寫著「原 60 筆事件」。`validReview` 只檢查 evidenceRef 檔存在（`raw-number-state.mjs:383`），不讀內容，所以機器不會擋。但如果不先把本 R1 原文追加進去就簽，簽字會指向一份只證明舊 subject 的文件。必須先追加本報告原文（只追加，不改 R6 段落），再填三筆 `cross_model_review`：`reviewerModel: "claude-opus-5-5"`、`implementerModel: "Codex GPT"`、上表各自的 `subjectManifestHash`、`verdict: "ACCEPT"`、`evidenceRef` 指向該稽核檔。稽核檔不在 16 檔 manifest 內，追加不會讓 hash 作廢；但 `feature-preservation.json` 的 audit 那一列之後會合法地變成 `sameOriginalBytes: false`，要在交接裡說明，不要當成保留失敗。
2. commit 後對 HEAD 重量 bytes（注意 hook 改寫），再跑原 CLI 的 ordinary 與 `CI=true`。預期 exit 0、628 debt、C=352，6 筆 DashboardPanel warning 保留。本報告沒有跑「帶簽字的完整 checker」，exit 0 是從 `validReview` 加原 R6 引用的 code path 推出來的，要以主責重跑的收據為準。

## 界線

1. 本輪只審 spec delta 與 3 筆 raw subject。13 個非 raw 交付檔只核 bytes 保留，沒有重審 UI 行為；原 R6／R7 原文在舊樹 `.tmp/1184/` 與原 audit，本報告不重簽它們。
2. `after.log` 是 server 沒起來時的無效跑（`net::ERR_CONNECTION_REFUSED`），不當作證據；有效的是 `after-ready.log`。
3. `integration.log`（Codex 的整合跑，已結束）：`38 passed / 1 failed`，失敗是 `tests/e2e/headerMoreActions.spec.mjs:108`（landscape：取消選檔後 `header-saved-status` 預期 `"✅ 本機備份已匯出"`，實際 `""`）。該 spec 與 Header.jsx 對原 head bytes 不變，不在本窄審範圍。我只看到狀態訊息有 `setTimeout(() => setSaved(''), timeout)` 的自動清除（例：`src/hooks/usePortfolioPersistence.js:178`），可能是 3 workers 負載下訊息先過期的時序問題，但**這只是猜測，我沒有重現**。PR 前主責要先重現並歸因：是 flake 就修測試的等待條件，是回歸就修產品。不能帶著這筆紅推替代 PR，也不能拿本報告的 ACCEPT 蓋過它。
4. 本機測試全部不算 required 綠；替代 PR 尚未推出，也沒有合併、部署。最終仍以 exact head 的 GitHub required checks 為準。
5. Pi 沒有核 exact commit 也沒有實跑，diagnosis 已註明它不算跨模型簽字。本報告是 Claude 這一方的獨立複審；Codex 那方的簽字要它自己寫，我不代簽。


# Codex 回應 Claude R1 原文

已完整讀 claude-r1.md，採納兩個窄審的correctness/regression-safety/coverage均10與三個exact subject ACCEPT；只對列明的新subject簽字，不把它當整個UI重審、CI成功或部署驗收。
採納「產品自然e2e未必每次確定走pending，真正鑑別證據是noninitial native witness＋兩個mutation」。不以close結果本身或產品綠燈單獨自證inheritance。
採納audit必先追加本輪完整原文，再填新簽字；main63event前綴完整保留，原R6原文與舊subject保全，不拿舊簽字搬到新subject。

我反駁／收窄Claude的地方：R1界線3把landscape紅單的3workers負載／toast到期稱為可能原因，不能憑猜測直接標成flake而rerun洗綠。因此另外查完整producer：useLocalBackupWorkflow.js exportLocalBackup成功flashSaved(APP_TOAST_MESSAGES.backupExported)，useSavedToast.js依timeout清空，取消路徑useHeaderMoreActions.js只restorePicker、不呼handler；並保存原trace實際before/after狀態及操作時間，見toast-trace-actions.json。改的是測試前置等待上一個toast完成生命週期，原取消後exact等值斷言完全保留；四viewport另真跑，不改產品延長toast，也不宣稱重新跑綠就證明負載因素。這是查明既有時間耦合後修測試，不是採用未驗猜測。
R1原tree在Claude退出前未改；toast-test-change.json保留時序。R2將獨立複核此小增量與R1簽字綁定。
Pi關於失效explicit/activation優先序的疑慮，採納R1的scope界線：本輪沒有改這些既有契約與產品bytes，不額外宣稱所有priority候選都已有效性驗證。


# 2026-10-29(Thu) final delta / binding review - Claude R2 original

# #1589 final delta review · Claude R2（R1 之後的增量）

- 審查者：Claude Code，reviewerModel `claude-opus-5-5`。只讀；沒有改 production、config、測試或 audit，沒有 commit／push／merge／部署，也沒有派工。只寫了本檔，另外在 scratchpad 放一支只讀的重算腳本。
- 執行 root：`/home/chenkuichen/app/test.worktrees/prefix-1589`，host `jcv-code-dev`，HEAD `3da9aa4974275320ad9882ed7465f38755be3240`。shared-context check PASS，revision 107。
- 寫檔日期：2026-10-29(Thu)。
- 先讀了 `claude-r1.md`（sha256 `2b9e50cb…`，就是 R1 原文）和 Codex 的 `response-r1.md` 原文，沒有只看 brief。

## 結論

| 範圍 | correctness | regression-safety | coverage | 判定 |
|---|---|---|---|---|
| `tests/e2e/headerMoreActions.spec.mjs` 相對原 `24b3af15` 的 2 行增量 | 10 | 10 | 10 | **ACCEPT** |
| R1 接受的 focus oracle／native cases／兩個 mutation／restored-green 是否仍對應現在 source | 10 | 10 | 10 | **仍成立** |
| 三筆 raw subject 的 R1 簽字填寫與 audit 原文收錄 | 10 | 10 | 10 | **ACCEPT** |

本審查只覆蓋上面三項：R1 之後新增的 toast 測試增量，以及 R1 簽字有沒有正確綁上去。不重審 #1184 UI，不重簽 R6／R7，也不是 required CI 或完整 static。`full-static.log` 現在只有 `[static-slot] all 2 slots busy, waiting (0s)`，也就是還沒跑出結果，我沒有把它算成任何證據。

## 現在 bytes（sha256）

`final-review-source.json` 列的 16 檔，我逐一對現檔重算，全部相符。`git diff --name-only 3da9aa49`（工作樹對 main）剛好也是這 16 檔，沒有別的檔案混進來。

| 檔案 | sha256 | 對原 head `24b3af15` |
|---|---|---|
| config/raw-number-ratchet-baseline.json | 6a88dd9e24af28a37baac37af7677a810d7bc2cd61f80b68df628e8d3dd3f1a1 | 不同（R1 已審，在 main 上重生） |
| config/raw-number-ratchet-dispositions.json | cff2f98766853291a052930c9ceba5dda215f84e11932a419e23cc81454f34b6 | 不同（R1 已審的 `94a2f397…` 加上三筆簽字） |
| docs/audits/issue-1184-header-more-raw-review.md | 1a1e101b49e9375f73f47ffcfee1cfb4536dd78871079b6f8db44e73488ba543 | 不同（只有尾端追加） |
| NAV-HEADER-DESIGN-LOCK.md | 02c793f320ae5421d66d4ac5b2c646a9e554151147a4e2daa49bd1079d3e6b61 | 相同 |
| scripts/check-fidelity-skips.mjs | bd3fa187da13871f398f5a30c25d30e8d52a8d213b12a75a7ddb1df38d4bfc1b | 相同 |
| src/components/Header.jsx | c3800edf6136f4a1814184dc88dce85b68f861ec8d6ef7d403f1f83282efa001 | 相同 |
| src/hooks/useHeaderMoreActions.js | 39385838e1f5f8c4986b88d9f8bede41837377b934a8378b7ee9280cfca93a6f | 相同 |
| src/hooks/useWeeklyReportClipboard.js | 474e59cd22575c51ee2908b7bd5a2df5cf8b9b8e1d96621e2199f75b44687ceb | 相同 |
| src/lib/overlayIsolation.js | 4b3d744f6df1593d4d404286643359bb9a1d31246a7489c4b519c22eeecd46f7 | 相同 |
| tests/design-fidelity/nav.test.jsx | 4f1760e814842811bfca2dc9b0aff8517bb4202fa201161c29cbbebbe26158c4 | 相同 |
| tests/design-fidelity/overlay.test.jsx | 4bf1e8b9900ad18cfaf5895c10a5f9f7f7bfedd85008b8fbb44053ae5e22f558 | 相同 |
| tests/e2e/drawerBackgroundInert.spec.mjs | 13881956c491c6feee21c1e003d781077e68fe9e5203cedf9446e8a300a75454 | 不同（就是 R1 審過的 bytes） |
| tests/e2e/fixtures/global-tap-target-inventory.json | 43120836f68e9e0f0a719cdc2e3d1f7b3d87f02fb641e8c6fc3f93f445b1bad5 | 相同 |
| tests/e2e/headerMoreActions.spec.mjs | 4c853584909eef3c200c700e9cd39c25c522a7d799a047f0b2ab0d70b5eaa076 | 不同（本輪 toast 增量） |
| tests/e2e/weeklyExportLive.spec.mjs | 1d09920f6fdbd35c7db5ec1ce3a62465e1ccf224d8c748dfb46c56a156c44b95 | 相同 |
| tests/hooks/useWeeklyReportClipboard.test.jsx | e58d9ebb63f3e2278247cf8236f37d7d0f44fe309a4e5166fe990f2f74de115d | 相同 |

另外讀到的檔案：`src/hooks/useSavedToast.js`、`src/constants.js`、`src/hooks/useLocalBackupWorkflow.js`、`src/lib/appMessages.js`、`playwright.config.mjs`。這幾個對原 head 和 main 都沒有 diff，都不在 16 檔裡。

`feature-preservation.json` 的 13 檔裡，對原 head bytes 改了的只有兩檔：`headerMoreActions.spec.mjs`（toast 增量）和 audit（追加）。其餘 11 檔與原 head 逐 byte 相同，所以**沒有改任何產品修法**。7 個 src 檔都等於原 head。

## 一、toast 增量

### 原失敗是什麼、時間對不對得上

- `integration.log`：39 個測試、3 workers，結果 `38 passed / 1 failed`。失敗的是 `headerMoreActions.spec.mjs:74:5 › landscape`，原檔 `:108` 的 `toBe(statusBefore)`，`Expected: "✅ 本機備份已匯出"`、`Received: ""`。
- 訊息的來源：`useLocalBackupWorkflow.js:250` 在 `downloadJson(...)` 之後同步呼叫 `flashSaved(APP_TOAST_MESSAGES.backupExported)`。`useSavedToast.js:16` 預設 timeout 是 `STATUS_MESSAGE_TIMEOUT_MS.DEFAULT`，也就是 `constants.js:68` 的 3000ms；到時間就由 `:26-29` 的 `setTimeout` 執行 `setSaved('')`。
- `toast-trace-actions.json`（原失敗 trace）的時間：匯出按鈕在 `83921.363` 開始點擊，`84874.408` 點擊完成；`85416.703` 讀到 statusBefore，這時文字還在；`87103.522`–`87244.8` 送出空的選檔；`87924.88` 讀到空字串。從點擊完成算到比對已經過了 3050ms，比 3000ms 的到期時間還長；就算訊息是在點擊一開始就設好，也是在 `86921` 左右到期。**所以這個紅燈的成因就是訊息自己到期，不是取消清掉了訊息。** Codex 的反駁「不能憑猜測直接標成 flake」是對的，現在有 trace 數字佐證，不再是我 R1 說的「只是猜測」。

### 增量的內容

`git diff 24b3af15 -- tests/e2e/headerMoreActions.spec.mjs` 只新增 2 行，加在原註解 `:102` 之後：

```js
      // Let the preceding export toast expire before measuring cancellation itself.
      await expect(page.getByTestId('header-saved-status')).toHaveText('', { timeout: 10000 })
```

原本的斷言一個字都沒改，只是行號往後移兩行：
- 原 `:104` → 現 `:106`：`const statusBefore = await page.locator('[data-testid="header-saved-status"]').textContent()`
- 原 `:106` → 現 `:108`：`await expect(page.getByTestId('backup-import')).toBeFocused()`
- 原 `:107` → 現 `:109`：`expect(...localStorage.getItem('pf-me-holdings-v2')).toBe(before)`
- 原 `:108-110` → 現 `:110-112`：`expect(await page.locator('[data-testid="header-saved-status"]').textContent()).toBe(statusBefore)`

`toast-test-change.json` 記的 `oldSha256 b6fba935…` 等於 `git show 24b3af15:` 的 bytes，`newSha256 4c853584…` 等於現檔。`toast-after-r1.py` 是等 R1 的 process 結束才寫檔：`claude-r1.md` 的 mtime 是 02:22:58，`toast-test-change.json` 是 02:23:16。所以 R1 審的時候樹沒有變。

### 契約（原文）

NAV LOCK 契約 12（`:373`），12a 第 `:389` 行：「取消不觸發匯入、不改資料、不跳通知，保留目前模式的開關狀態，回當下仍有效的匯入控制項，失效則回當下頁首操作 toggle」。`:415` 也要求「取消不通知／不修改資料」。

### 反駁 1：等訊息清空，會不會蓋掉取消路徑的通知？

不會，反而比原本嚴。

- 先等空字串，`statusBefore` 就固定是 `''`。之後 `:110-112` 用 `Object.is` 比對，取消如果跳出任何非空文字（例如「已取消」），一定紅燈。原本的基準線來自一個 3 秒後會自己消失的訊息，等於「期望值從會自己變的來源取」，所以才會在負載下誤報。
- 取消路徑本身不寫訊息：`useHeaderMoreActions.js:124-127` 沒有選到檔就 `restorePicker()` 後直接 return，不呼叫 handler。`:111-115` 的 `cancel` listener 只做 `restorePicker`。`:103-110` 的 `restorePicker` 只有還焦。Header 和這個 hook 裡 grep `flashSaved|clearSaved|setSaved|notifySaved` 是零筆，Header 只從 props 拿到 `saved`（`Header.jsx:766-777` 印 `String(saved || '')`），所以沒有自己改訊息的管道。就算 handler 被誤呼叫，`useLocalBackupWorkflow.js:271` 也是 `if (!file) return`，在任何 `flashSaved` 之前就返回。jsdom 的 `nav.test.jsx:714-715` 另外斷言 `cancel` 事件之後 `importLocalBackup` 沒被呼叫。
- 要誠實講的一點：原本的寫法在不忙的時候，還能抓到「取消把既有訊息清掉」這種回歸（訊息 → `''`）；新的寫法 `''` → `''` 抓不到。我不因此扣分，原因有三個：（a）契約寫的是「不跳通知」，不是「不清除既有訊息」；（b）原寫法抓到的紅燈和訊息自然到期長得一模一樣，紅了也無法指向產品缺陷，這次的整合跑就是例子；（c）要清訊息，產品必須在上面兩道結構性防線都改掉，或是 Header 新增寫入 API。如果之後想補這層，可以另外加一個 jsdom 案例：帶 `saved="X"` render，送出空 files 的 `change`，斷言 handler 沒被呼叫、文字還是 X。這只是可選的加固，不是本輪的條件。
- 會不會因為等待太早通過而變成假綠？不會。`:250` 的 `flashSaved` 和觸發下載是同一個 task，等 Playwright 存完下載檔再讀檔，訊息早就 render 了；原 trace 在 `85416` 也確實讀到了訊息。退一步說，就算等待在訊息出現之前就通過，結果也是 `statusBefore` 與比對值不同，也就是紅燈，不會變成假綠。

### 反駁 2：該不該改產品 timeout？

不該。

- `STATUS_MESSAGE_TIMEOUT_MS.DEFAULT` 是所有沒指定 timeout 的 `flashSaved` 共用的（例如 `useLocalBackupWorkflow.js:237`、`:250`、`:253`）。為了一支測試去改它，會改到全站狀態訊息的停留時間。
- LOCK 沒有要求匯出成功的訊息常駐。`:417` 寫的是「已出現但未清除的結果關閉後仍在桌面可見」，前提就是訊息會被清除。
- 延長時間也只是把競速往後推：只要負載夠重，任何有限的 timeout 都可能被超過。正確的修法是讓測試的基準線不再依賴計時器，這次的增量就是這樣做的。

### 等待上限與副作用

- `toHaveText('', { timeout: 10000 })`：10 秒涵蓋 DEFAULT 3000ms，也涵蓋最長的 `EXTENDED: 6000`（`constants.js:64-72`）。如果背景一直有新訊息進來，就會超時變紅，等於有問題就擋下，不會放行。
- 測試總時限是 120000ms（`playwright.config.mjs:18`），多等最多 10 秒的餘裕足夠。
- 等待放在取消之前，不影響後面「非法 JSON」和「確認匯入」的斷言（`:113-134`）。那兩段原本就用 `toContainText` 等新訊息出現，不依賴舊訊息。

### 實跑證據

- `toast-regression.log`：`Running 4 tests using 1 worker`，desktop／narrow-desktop／phone／landscape 四個都是 `:74:5`，結果 `4 passed (55.8s)`；`toast-runner.log` 是 `toast-regression-exit 0`；`toast-prettier.log` 顯示這支 spec 符合 prettier 格式。
- 跑在 `PORTFOLIO_BASE_URL=http://127.0.0.1:3188`。我查了監聽 3188 的 pid 2940674：cwd 是 `/home/chenkuichen/app/test.worktrees/prefix-1589`，02:03:11 啟動。`vite.log` 的 stack 路徑也是這棵樹。所以測到的就是現在這份 source。

## 二、R1 接受的 focus／native／mutation 仍對應現在 source

- `src/lib/overlayIsolation.js` 現在是 `4b3d744f…`，等於 `mutation-receipt.json` 的 `sourceSha256`，也等於 `review-source-freeze.json`，而且 `restoredExact: true`。
- `tests/e2e/drawerBackgroundInert.spec.mjs` 現在是 `13881956…`，等於 freeze。`git diff 24b3af15 -- spec` 的 sha256 是 `6efdd942…`，等於 `focus-oracle.patch`。所以 R1 引用的 `:1414`、`:1423`、`:1472-1477`、`:1487`、`:1540`、`:1566`、`:1573`、`:1593`、`:1605` 都還是同一份 bytes。
- `restored-green.log` 跑的是 `drawerBackgroundInert.spec.mjs:1540:1 › native pending-owner handoff preserves exact launchers and parent fallback`，結果 `1 passed`；現檔 `:1540` 還是同一個 test 標題。兩個 mutant 的失敗場景（no-inheritance 在 `pending`、inherited-first 在 `active`）綁的也是同一個 `sourceSha256`。
- `integration.log` 裡 drawerBackgroundInert 的 18 個案例全數通過，唯一的失敗就是上面那個 toast。
- 產品修法沒動：7 個 src 檔都與原 head 逐 byte 相同（見上表）。

## 三、raw 簽字與 audit 收錄

全部用 repo 原生的 `hash`、`json`、`activeEvents`、`subjectFresh`、`validReview`、`reader`、`universe` 重算（腳本在 scratchpad，只讀不寫）。

- dispositions 共 66 筆，是 canonical `json()` 輸出。前 63 筆重新序列化之後，bytes 等於 `git show 3da9aa49:config/raw-number-ratchet-dispositions.json`；events 以外的頂層 key 也與 main 相同。**main 的 63 筆事件完整保留。**
- staged 版本（`94a2f397…`，就是 R1 審過的那份）和現檔比，前 63 筆相同；後 3 筆只有 `cross_model_review` 從 `null` 變成簽字物件，其他欄位逐欄相同。
- 三筆簽字逐筆核對：

| index | eventId | priorEvent（main index） | 簽字 subjectManifestHash | validReview | subjectFresh |
|---|---|---|---|---|---|
| 63 | d4ffae2963f8422247ace5af14be88a40e2e9bafa567492df94b6e66bc20a81b | 0ae5b1fe…（60） | adda87db6101c018c20c338df540510aa095c806da82260699edf9e76807be99 | true | [] |
| 64 | 5fa7613a798337b6d25df8c2b78b7c740eef0a7340f33b269d68e9c837701ce9 | 39ece68e…（61） | 4e5506de3da4ba35c958ee9177f95fa508bcaa09b574775aeb7e2b15bb9a64cb | true | [] |
| 65 | 4541c10eecd40267c14c6cba817041043ee0879d9daf94487c3fb35ab4be3fc6 | 2299092a…（62） | 2aff066ff1865c9b4c38ad9c732320b8e9bd60794f7d14b04deae5ca33248b59 | true | [] |

  - 三筆簽字的內容都是 `reviewerModel: "claude-opus-5-5"`、`implementerModel: "Codex GPT"`、`verdict: "ACCEPT"`、`evidenceRef: "docs/audits/issue-1184-header-more-raw-review.md"`。`subjectManifestHash` 各自等於 `hash(subjectManifest)`，也等於 `raw-subjects.json`，也等於 R1 原文表格裡我簽的值。
  - 三筆都是該 censusId 現在的 active event；prior 是 main 當時的 active event，鏈是線性的。
  - 簽字沒有從舊 subject 搬過來：我在記憶體裡把 main prior event 的簽字套到新 event 上（三筆 prior 的 subject 分別是 `c1da4d50…`、`f2bb3902…`、`46f7ee12…`），`validReview` 回 false；把 hash 換成全 0 也回 false。
  - 16 個 manifest 檔裡**沒有** `headerMoreActions.spec.mjs`，也沒有 audit。所以 toast 增量和 audit 追加都不會讓這三個 subject 過期，現樹 `subjectFresh` 是空的。resolutionHash `18b5f67d…` 與 R1 相同。
- audit 收錄：原檔 bytes（`638bab82…`）在原 head 和 index 都相同。現檔逐 byte 等於「原檔 + `\n\n# 2026-10-29(Thu) CI repair / linear replacement · Claude R1 原文\n\n` + `claude-r1.md` 全文 + `\n\n` + `response-r1.md` 全文」。R6 的段落沒有被改，`bound-r1.json` 的 `reportSha256`／`originalAuditPrefixSha256` 也和我重算的一致。檔案裡沒有 `<!-- append-only -->` 標記，所以不受 `check:append-only-prettier-stable` 管。
- 本檔（R2）還沒被收進 audit。要收的話照同樣方式只追加；audit 不在 manifest 裡，追加不會讓簽字失效。這三筆簽字是 Claude 這一方的（R1 加上 R2 確認），Codex 那方要自己簽，我不代簽。

## 主責 PR 前必做（不是本輪缺陷，是順序和收據）

1. **commit 之後對 HEAD 再量 bytes。** 這棵樹的 `core.hooksPath` 是 `.husky/_`，但這個目錄不存在，所以現在 commit 不會跑 lint-staged，bytes 會原樣進去。如果 hook 被啟用（例如跑過 `npx husky`），`*.{json,md}` 會被 `prettier --write` 改寫：audit 用 `prettier --check` 是 FAIL，會改 91 行，連原 R6 的表格一起改；dispositions 也是 FAIL，main 上同一檔同樣 FAIL，會改約 1050 行。這是既有狀態，不是本輪增量造成的；但只要 commit 後 HEAD 的 blob sha 和 `final-review-source.json` 不一致，就要停下來，不能推。
2. **在最終 bytes 上重跑一次 `integration.log` 那組 39 個測試、3 workers。** 原失敗是在這個負載下出現的，而 `toast-regression.log` 是 1 worker、只跑 4 個。修法本身不靠時序：等清空之後計時器已經歸零，沒有還在等的清除，所以我不扣分。但動態的說法要從外面實際觀察才算數，而且 `headerMoreActions.spec.mjs` 沒有接到任何 required CI：`package.json` 和 `.github/workflows/` 裡 grep 零筆，`playwright.config.mjs:17` 的 CI retry 也碰不到它。這支 spec 的證據只能靠本機實跑。
3. required checks 和完整 static 都由主責實跑，最後以 exact head 的 GitHub required checks 為準。本報告不代替任何一項。

## 界線

- 只審 R1 之後的 toast 增量，以及 R1 簽字、R1 證據對現在 source 的綁定。13 個非 raw 檔只核 bytes，沒有重審 UI 行為。
- 我沒有跑任何 mutation：改產品 source 會影響同一個 3188 server 上主責正在跑的 static／e2e，而且 brief 是只讀。「取消跳通知一定紅」是從 `Object.is('', 非空字串)` 直接推出來的，沒有另外實跑反證。
- 6 筆 DashboardPanel `STALE_EVIDENCE` warning 的處理同 R1，沒有審也沒有簽。


# Codex 回應 Claude R2 原文

已完整讀claude-r2.md；採納toast兩行增量、R1焦點證據仍綁現bytes、新三subject簽字與audit原文收錄三項各10/10/10 ACCEPT。
採納在原3workers負載下完整重跑39案的要求；本輪 integration-final.log 真39/39 PASS（7.3m），browser-source-binding.json 證16檔before/after雜湊全相同。這是後來取得的主責新收據，不回填成Claude親自實跑。
採納commit後核對bytes及普通/CI=true原生raw checker；不安裝或啟用額外hook，不以不存在的.husky/_假稱hook有跑；不格式化main與原件本來就未符合Prettier的dispositions，避免改歷史事件bytes。

我反駁／收窄Claude的地方：R2稱「取消如果跳出任何非空文字，一定紅燈」過強。現有等值斷言觀察的是讀取時的DOM，不是連續收集所有瞬時通知；不能外推為任意短暫通知皆可觀察。本輪接受範圍是fixture中先清空舊toast、取消後的穩定DOM與資料及focus，以及source明確無取消通知producer；不宣稱全站、任意短時訊息監測。原文保留，不偷偷改掉這句。
R2「full-static還在slot排隊」是其讀取時的快照，後續主責已看到真正開始與raw-number REVIEW_ACCEPTED；最後完整結果只看full-static.log/終態，不把審查快照當最新執行狀態。
R2不重簽整個UI、不代替required CI，也不替六筆Dashboard warning重新簽字；採納這些界線。本報告及R2原文只會append audit；raw manifest不含audit，其他15檔需保持其審查雜湊。

另更正R2的數量敘述：「7個src檔」不是本PR差異清單的數量；原PR實際變更的src路徑是Header.jsx、useHeaderMoreActions.js、useWeeklyReportClipboard.js、overlayIsolation.js共4個，均逐bytes保留。其他實讀的既有producer也未改，但不混算成PR changed files。以git diff -z及feature-preservation.json的真實路徑為準。

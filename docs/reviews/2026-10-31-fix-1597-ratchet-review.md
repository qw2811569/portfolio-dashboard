# #1597 retirement／subject 補證 · 獨立 Claude 審查 R1

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）。實作方：Codex（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-10-31(Sat) 18:44–18:55 CST；主機 jcv-code-dev（開發機）；shared-context check PASS rev 115。
- 審查對象：HEAD `c98d93ebba0abd73c0f506d3acbabf06dbbf0675`（merge e9d6cfbe4 + main）加上 staged 三檔；staged tree `d7de80f6fb283f1e74e9a0eb49f3bb0979722798`。base `2981bbacdffc21fb3210f37b9d16a914217030c2`。
- staged `config/raw-number-ratchet-dispositions.json` sha256 `6341e8c3d54755df4b64ec39311d33f4f94ff8a623126cf2c8a37085a2d7a266`（工作樹等於 index；base 版 sha256 `5c71ab2793166ad44a94d11406b579a6b19eb80859ca8abc4ecf02078d12ea8e`）。
- 產品、測試、工具檔的工作樹與 HEAD 相同（`git diff --quiet HEAD -- src tests scripts package-lock.json docs/design-handoff` 通過），所以 manifest 內的 bytes 就是 HEAD bytes。

## 結論

十筆 subject 全部 **ACCEPT**。新的 `buildCompletionWorkflowCue` 沒有承接原本的 `Number(...) || 0` 債：原生 strict K 對該 operand 歸零，新路徑的計數來源是陣列長度，不是可能為 null 的欄位。資料不足的情況會進「狀態待確認」，不會被當成「0 檔缺件」。

另外有兩個不在十筆 subject 裡的 P3 finding：F1 是 merge 時 `package.json` 默默掉了一個 script，F2 是目標價重整按鈕的新條件只測到「不出現」那一半。這兩項都不影響十筆簽字，但整個 PR 的 regression-safety／coverage 還不到 10，見最後的分數。

## Methodology

方法標記：`static-diff` + `native-replay`（本機、CI=1）+ `independent-hash-recompute`。

1. 原生 checker 重跑：在目前 tree（已有十筆新 event、還沒簽字）用 `evaluate(root,{mode:'report',baseRef:base},{CI:'1'})` 跑 report 模式。這個模式不寫檔，跑了 103 秒，結果 exit 1。完整 report 有 389 MB，只抽出十筆 censusId 相關的 violations、mappings 與 KLedger events，放在 scratchpad。
2. 讀了 `raw-before-final.json`（簽字前的原生負件）、`subjects.json`、`prepare-evidence.mjs`、`tap-semantic-resolution.json`，以及原生 checker 的這幾段：`scripts/check-raw-number-ratchet.mjs:261-596`、`scripts/lib/raw-number-retirement.mjs:669-708`（conservation）、`scripts/lib/raw-number-state.mjs:337-386`（subjectFresh／validReview）、`scripts/lib/raw-number-source.mjs:16-23`（TOOL_FILES）。
3. 獨立重算 hash：用 Python 自己實作 `json(v)=JSON.stringify(v,null,2)+"\n"` 與 sha256，沒有沿用 JS 的 hash 函式，也沒有抄 `subjects.json` 的數字。重算範圍有四項：
   - 每筆 `hash(subjectManifest)`
   - `eventId=hash([censusId, priorEvent, 'fix-1597-20261031', subjectManifestHash])`
   - manifest 內每個檔案對 `git show HEAD:<file>` 的 hash
   - 三筆 AsOf override 的 `findingHash=hash({code, positions})`，positions 取自本次原生 report
4. 讀 base..HEAD diff 和 `git show --cc c98d93ebb`。衝突檔共 7 個：package.json、Header.jsx、HoldingsPanel.jsx、usePortfolioDerivedData.js、holdings.test.jsx、nav.test.jsx、global-tap-target-inventory.json。另外讀了 NAV-HEADER LOCK 契約 11／12、HOLDINGS LOCK 契約 13。
5. 我自己跑的唯讀驗證都沒有寫 repo 檔，跑完 `git status` 仍只有原本 staged 的三檔：
   - `node scripts/check-global-tap-target-inventory.mjs`（不帶 --write）：PASS，246 candidates／434 reachable files。
   - `vitest run tests/components/dashboardMetricMeaning.test.jsx tests/components/dashboardReadings.test.jsx tests/hooks/usePortfolioPanelsContextComposer.test.js`：155/155，這組是六筆 Dashboard 的 witness。
   - `vitest run tests/scripts/verify-chain-wiring.test.js`：101/101。

**這次沒做的事**：沒跑完整 `verify:local:static`，沒跑原生 `update:raw-number-ratchet`（baseline 還是 STALE_BASELINE，要簽字後才更新），沒有自己重跑瀏覽器。瀏覽器只看了實作方的 `browser.log` 末行「37 passed (4.7m)」，那是對方的收據，不是我的。GitHub exact-head CI、正式部署都沒有證據，不能拿這份報告代證。

## 原生 checker：簽字前 vs 目前 tree

| | raw-before-final（還沒加 event） | 目前 tree（十筆 event、沒簽字） |
|---|---|---|
| C_RETIREMENT_REQUIRED | 1（7d88b45e） | 0 |
| SUBJECT_MANIFEST_INCOMPLETE | 6（Dashboard） | 0 |
| STALE_EVIDENCE | 9 | 0 |
| UNOBSERVABLE_ON_NULL（BLOCKED） | 3（AsOf） | 3（AsOf；override 要等 review 有效才生效，條件見 `check-raw-number-ratchet.mjs:570-581` 的 `accepted`） |
| REVIEW_REQUIRED | — | 10 |
| C_RETIREMENT_TRANSFERRED／growth 新債 | 0 | 0 |
| STALE_BASELINE | 1 | 1（等原生 update） |

目前 tree 剩下的 blocker 只有「缺簽字」與「override 等簽字」兩種，沒有 manifest 缺檔、沒有過期、也沒有 K 轉移。

## 逐項反駁與採納

### A. `buildCompletionWorkflowCue` 是不是在轉移原本的 Number 債？結論：不是，反駁成立

- 被刪的原碼在 base `src/hooks/useAppRuntime.js:119`：`const count = Number(context.refreshBacklogCount) || 0`，owner 是 `buildHeaderWorkflowCue`。這個欄位的 producer 從頭到尾都是整數，見 `src/hooks/usePortfolioPanelsContextComposer.js:418` 的 `const refreshBacklogCount = actionableRefreshRows.length`。所以這行 coercion 實際上只在欄位不存在時，把缺值變成 0。
- 新路徑：`useAppRuntime.js:557-564` 呼叫 `buildCompletionWorkflowCue(completionData)`，該函式在 `src/lib/holdingCompletion.js:279-291`，只用 `!data.count` 判斷真假，沒有 Number()／一元 +／算術轉型。`data.count` 來自 `holdingCompletion.js:256-258`，是 `summary.rows.length`，而 `rows` 只收已確認缺件的列（`missing`）。
- 資料不足時不會變成 0：沒有讀完的歷史、scope 不符或無法判斷適用性，會落到 `holdingCompletion.js:226-239` 的 `unknown`；qty 非法也會被標成 unknown（同檔 `:188`）。status 會印「補齊狀態尚未確認。」（`:259-266`），不印零缺件的成功句。witness `tests/lib/holdingCompletion.test.js:49-52` 驗了「history=null 時 count=0、unknown=1、status 為尚未確認、cue 是 null」。這符合 NAV-HEADER 契約 11.3「沒有已確認缺件時不產生新的缺件提醒」，以及 HOLDINGS 契約 13.2「未知不算已確認缺件」。
- 原本的目標價計數還在，而且跟 base 一模一樣：`OperatingContextCard.jsx:110/132/304/411` 的 `refreshBacklogCount` 在 base 就是這樣寫。本 PR 只把 `:412` 的徽章文案改成契約 11.2 規定的逐字「還有 N 檔尚未取得目標價」，沒有新增任何轉型。
- 新增的 src 行我全部掃過 `Number(`、`|| 0`、`?? 0`、`parseInt`／`parseFloat`、一元 + 和 `Math.`。只有三種命中：
  - `toNullableNumber`：canonical nullable helper，不算債。
  - `Math.min`：用在 code 排序。
  - `HoldingCompletionDetails.jsx:70` 的 header 高度 `|| 0`：找不到頁首元素時捲動偏移量用 0，是版面幾何，不是顯示給使用者的資料數字，也不在 raw Number K 帳內。

### B. strict K（原生 KLedger，目前 tree）

`7d88b45e`：strict=true，r=1，R_H=1。
- PR_BASE 等式：全域同 operand 的使用點 base 有 1 處，head 剩 0 處，0 ≤ 1−1，成立。
- B0_CUMULATIVE 等式：origin `useAppRuntime.js`／`buildHeaderWorkflowCue` 在 B0 有 1 處，head 剩 0 處，0 ≤ 1−1，成立。
- 結果 findings=[]，mapping 是 `unmapped`、holder 是 null。決策 §退場寫「code-deleted 僅允許 unmapped」，這筆合法。

其餘九筆的 originHead 都是 0，findings 都是 []。5804c4be／cf480c27 兩筆的 B0=2、R_H=2，因為同一個 owner 底下有兩個 operand 相同的單位，兩筆都已退場，數字相符。

### C. 實際 imports 與 manifest 完整性

- `holdingCompletion.js:2-8` import 了七個模組：`dashboardMetricMeaning.js`、`instrumentTypes.js`、`contracts/index.mjs`、`targetEligibility.js`、`numericUtils.js`、`portfolioReadings.js`、`finmindPromptRuntime.js`。這七個都在 7d88b45e 的 293 檔 manifest 內，`useCompletionFocusIntent.js`、`HoldingCompletionDetails.jsx`、`Header.jsx`、兩份 LOCK、四個 witness、TOOL_FILES 和 `package-lock.json` 也都在。
- 原生 report 沒有 `SUBJECT_MANIFEST_INCOMPLETE`。所需檔案集合由 checker 自己從 `sourceClosure` 和 receipt 推出來（`check-raw-number-ratchet.mjs:516-537`），不是讀作者列的清單。
- 十筆 manifest 都已排序、沒有重複，也都不含 dispositions 本身（不能自我引用）、本輪 review 檔或 evidence 檔。所以之後回填 review 原文或 cross_model_review，不會讓這些 hash 失效。

### D. oracle、resolution 與 subject bytes

- 十筆的 `resolutionHash` 都等於本次原生 report 的 `f1182d25aa7d12ac86a76da318b80739ebb23ac256a927935f5197105f9a414a`。
- 十筆的 `oracleHash` 都等於原生 `retirementOracle` 對目前 tree 算出的值。九筆 revalidate 的 oracle 也和前一筆 event 相同，代表 M1–M4 的判定沒有變。
- manifest 裡每個檔案的 hash 我都對 HEAD blob 重算過，沒有任何一個不符：Dashboard 每筆 171 檔、7d88b45e 293 檔、AsOf 每筆 16 檔。

### E. 帳本只追加的要求

- staged events 共 85 筆，前 75 筆和 main 的 75 筆逐字相同。
- `live` 從 352 筆變 351 筆，只少了 `7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6`，其餘筆數、內容、順序都不變。
- `version`、`policyVersion`、`helperEntries`、`proposals` 都和 main 相同。
- 九筆 revalidate 的 `priorEvent` 都是 main 裡該 censusId 的最後一筆 event。和前一筆相比只有五個欄位不同：`eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`、`cross_model_review`（設為 null）。`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`override`、`machineFindings` 全部逐字相同。

### F. 六筆 Dashboard：採納初判，補一個措辭修正

- origin `src/components/overview/DashboardPanel.jsx` 和 witness `tests/components/dashboardMetricMeaning.test.jsx` 的 bytes 都和 base 相同。
- 和前一筆 manifest 相比：新增 `HoldingCompletionDetails.jsx`、`holdingCompletion.js` 兩檔；變動 `OperatingContextCard.jsx`、`HoldingsPanel.jsx`、`portfolioReadings.js` 三檔；resolution-map 也變了。沒有刪檔，oracle 不變。
- 措辭修正：evidence 文件寫「既有 holdings dependency」，但實際依賴是從 witness 端進來的。`tests/components/dashboardMetricMeaning.test.jsx:8` 直接 import `HoldingsPanel`，而 DashboardPanel 的產品 import 沒有碰持倉面板。結論不受影響，但準確的說法應該是 witness closure 變大了。
- 這個 witness 我自己跑了，155/155 通過。代表 HoldingsPanel 加上新區段後，Dashboard 的口徑測試沒有壞。

### G. 三筆 AsOf：採納初判

- manifest 的檔案集合和每檔 hash 都和前一筆完全相同，只有 `resolutionHash` 不同。原因是 `HoldingCompletionDetails.jsx:4` 新 import 了 `AsOfLabel.jsx`，整張 resolution-map 因此改變。
- AsOf 的 source 和 witness receipt 都和 base 相同：`AsOfLabel.jsx`、`asOfPresentation.js`、`tests/fixtures/header-price-sync/as-of-{9d2aaf63,a2586c95,b11eb37e}.json`。
- override 和前一筆逐字相同。`findingHash` 等於本次原生 finding 的 `hash({code:'UNOBSERVABLE_ON_NULL',positions})`，positions 的集合和順序也相同，而且位置都落在 manifest 內的 `src/lib/asOfPresentation.js`。
- 機器 witness 本次仍然是 UNOBSERVABLE。它沒有被改報成 M3_KILLED；rationale 寫「regex 會先擋掉 null／空字串這類 NULL_ZERO 輸入，才輪到數字擷取」，這個理由仍成立。

### H. merge 衝突解法

- **Header「更多操作」＋桌面提醒**：merge-base 時桌面沒有提醒；branch 新增了桌面提醒，main 新增了「更多操作」。合併後 `Header.jsx:2171` 是 `headerNoticeControl`，`:2189` 是 `header-desktop-more-toggle`，兩個都在，後者的容器靠 `marginLeft:'auto'` 推到最右邊。契約 12 的週報／備份 panel 和 result 原樣保留，契約 11 的 `header-completion-details-action`、遮罩分支、`另有 N 檔…` 也都在。兩個 fidelity 測試檔在 `--cc` 裡沒有任何一邊被刪掉的行，屬於純加法合併。
- **組合 identity**：`usePortfolioDerivedData.js` 裡兩個 writer（`:1029/1041`、`:1184/1214`）都會寫 `completionPortfolioId`，finalEntry 另外寫 main 的 `finmindPortfolioId`（`:1192`）。讀取端兩道條件都在：`:1297` 先篩 `completionPortfolioId === activePortfolioId`，`:1304` 再排除 `finmindPortfolioId` 不等於目前組合的列。target-only writer 沒有寫 `finmindPortfolioId`，但 `:1304` 的條件是 `!= null &&`，所以不會誤擋。兩邊的 identity 一致。
- **FinMind 降級訊息和 completion 並存**：`HoldingsPanel.jsx:330` 的 `FinmindFailureRows` 和 `:508` 的 `HoldingCompletionDetails` 都在。completion 區段的位置符合契約 13.1：在 glance header 之後、`HoldingsFilterChipBar` 之前。
- **package 兩個 gate**：`verify:local:static` 結尾是 `check:launcher-deny-read && check:finmind-history && check:holding-completion`，兩個都在；`package.json:207/208` 兩個定義也都在。`verify-chain-wiring` 101/101。但另外掉了一個 script，見 F1。
- **tap inventory**：原生 check 唯讀跑 PASS。`tap-semantic-resolution.json` 寫的兩個舊 workflow control 換成新 action，和 Header 現況一致：`header-completion-details-action`，以及 `typeof onRefresh==='function'` 時才出現的「重新整理目標價」。

## Findings

### F1（P3 · regression-safety · merge 解法）`test:e2e:holding-completion` 在 merge 時掉了

- 證據：`e9d6cfbe4:package.json:207` 有 `"test:e2e:holding-completion": "… playwright test tests/e2e/headerPnlVisible.spec.mjs --grep 881 …"`。`git show --cc c98d93ebb -- package.json` 裡這行是 `- `（只存在 parent1），結果檔沒有它，main 也沒有。
- 影響：在 HEAD `git grep` 找不到任何呼叫者，CI 不會斷。#881 的瀏覽器測試仍經 `package.json:108` 的 `test:e2e:header-pnl`（整支 spec）由 `:107` 的 `verify:local:build` 執行，所以覆蓋沒有消失。問題在於 PR 原本要給的獨立入口被默默刪掉，而 evidence 文件只寫了「保留兩個 gate」，沒有交代這行。
- 修法：補回該行，或在 evidence 文件明寫刪除及理由。`package.json` 不在十筆 manifest 內，修了不會讓十筆簽字失效。

### F2（P3 · coverage）目標價重整按鈕的新條件只測到一半

- 證據：`useAppRuntime.js:564` 的 `onRefresh: completionData.targetCount > 0 ? triggerDataRefresh : null`，是把 base 的「一律有按鈕」改成「有缺目標價才有」。現有測試只驗「沒有按鈕」：`tests/e2e/headerPnlVisible.spec.mjs:495` 驗只缺財報時沒有按鈕；`tests/design-fidelity/nav.test.jsx:604` 那一條根本沒傳 `onRefresh`，它的 `toBeNull` 本來就一定成立，不構成驗證。
- 影響：如果把這行改成一律 `null`，使用者就失去「重新整理目標價」，但現有測試全部照樣通過。全 repo 只有上面兩處斷言出現這個字串。
- 修法：補一支 runtime 層正向測試，驗「缺目標價時按鈕存在，點下去會呼叫 refresh」。**注意放的位置**：`nav.test.jsx`、`headerPnlVisible.spec.mjs`、`holdingCompletion.test.js`、`useCompletionReadingsLifecycle.test.jsx` 都在 7d88b45e 的 manifest 裡，改這四檔要重跑 prepare 並重簽 7d88b45e。另開新測試檔再登記進 `check:holding-completion`（只改 `package.json`），就不會影響十筆簽字。

### 已檢查、不算 finding

- 原生 `dispositionSummary.stale` 裡有一筆 `c43f0930…`，位在 `src/hooks/useTrackedStocksSync.js`。這個檔本 PR 沒有改（`git diff --quiet base HEAD` 通過），是 main 本來就有的，不在本案範圍。
- Z1k（witness 和產品共用 oracle helper 而替自己作證）只適用於會跑 consumer witness 的退場。十筆裡的 code-deleted 不跑 mutant（`check-raw-number-ratchet.mjs:345-347`）；AsOf 走的是既有逐筆 override。所以本案沒有新增這種形狀的依賴。

## 分數

| 範圍 | correctness | regression-safety | coverage |
|---|---|---|---|
| #1597 ratchet packet（十筆 subject、帳本只追加、override、manifest、oracle） | 10 | 10 | 10 |
| 整個 base..HEAD diff（含 merge 解法） | 10 | 9.5（F1） | 9.5（F2） |

十筆 subject 的簽字只對這十個 exact hash 有效。整個 PR 依鐵律 6 還不算 LGTM：F1 要補回或明確揭露；F2 要補正向測試，或由雙方明文同意列為 follow-up。依上面的檔案位置處理，兩項都不需要重簽十筆。

## 十筆 exact hash 裁決

| censusId | eventId（自己重算） | subjectManifestHash（自己重算） | 裁決 |
|---|---|---|---|
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | 1960136321e2c14832ba98b5db189cb27d945438b135bdc6d232424dab54325a | 6f3a23944904166ed4a6fd5ed822ac57b2526cdec3de90d6c153a0a8883c09d2 | ACCEPT |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | f1c34f4fa7844e422710fcbbbcf512b8722882c216d79b3782359377c714ab11 | da7233ad892659ad8d062bae7925a1dfa3fa8d6b495db2ab725442942e8381b4 | ACCEPT |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | c8cac0faebc606781a10d15deb4c752824ee81ee2e2b2d5f89360b95bbc57061 | 9f8cad9c635da094bcb833158042f2126023d37f171e53caff9cbcc08aed16a1 | ACCEPT |
| 7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6 | 6b1d6b0a7489c8e96726170e6638a710514a9ebf706c01b1556deb2aec46dca7 | 5371bf1e010ae655e4768be4c11a2c936c7aaef69ce6ff7a84eaa0b89b489bcf | ACCEPT（code-deleted 刪除裁決） |
| 9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828 | c3d7b1cb4589a7908993f7a3c9985fb2584cb7afa42774372841613ab724552e | cb49b3150213ed726cbf43f8f5c397d0c407331d58bcfe7a4b1925424de098f3 | ACCEPT（含原 UNOBSERVABLE_ON_NULL override） |
| a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd | fd0545e87f6f06b8373fe8589ed34d150232e67899506f276e07ce721910bc25 | 5cb0dc18e32a56f89b664fb73e50c1cc1855201233b47b01fdac2a050cc3aea2 | ACCEPT（含原 UNOBSERVABLE_ON_NULL override） |
| b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6 | 651492ac12fd44fdf02b6aa6a1f8e5f09a7b5448c0f7a75fab43d65fab398257 | b6ffb24ff8f36e0677761709edf824968569b593873e7b8808b999c38b58def5 | ACCEPT（含原 UNOBSERVABLE_ON_NULL override） |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | 7c1e75bb54c8ab8149dcaeeab336fdb8bc2372a35c4db61f3aa72fde5ce23225 | 3d1c90ef01c60af5aa49aad7d7346d48ec8ad6588cef014f9379d8b5939a9121 | ACCEPT |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | 3914c16fcd8f11fbf3729ab840ca758c08bca116421d908727a6e250e180c27f | 0619d3d4c19c3b4b5d65cf76ba6feada90ac2557674a16676d12302dcee2fcce | ACCEPT |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | 85cc8a98d093f885abaa80c6093839fc7f8f5b7645d789dcef0e465ce89f42fa | a79a8f07ae45e4bdbf25458a3120af571bc5e49775335660a7184bf1e7eb8073 | ACCEPT |

十筆 eventId 都和 staged dispositions 裡的值相符。這份簽字綁的是上面這些 exact hash：只要 manifest 內任何一個檔案的 bytes、resolution-map 或 oracle 有變動，對應那筆就要重新 prepare、重新簽字。回填 `cross_model_review` 的時候，`reviewerModel` 請照原樣填 `claude-opus-5-5`；review 文件要收錄本報告原文，不可改寫成摘要後代簽。

## Codex 採納與驗收界線

主責已讀完上述原文；只採納逐筆 exact event／subject 核可。保留 main 75 筆事件與原負件，原生 updater／static／required CI 分別驗收。

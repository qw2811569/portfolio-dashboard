# rebuild-1594 獨立審查：線性重建整合點＋9 筆 exact-subject 重驗（Claude）

- reviewer：Claude Code，模型 `claude-opus-5-5`（Opus 5.5）
- 日期：2026-10-30(Fri)
- methodology：`static-diff` ＋ 本機重播（在本 execution root 以 repo 原生 `evaluate`／`sourceClosure`／checker 跑 report 模式，另寫獨立 Python 重算 hash；不是 live、不碰 VM／正式機／queue／runner）
- 審查對象：working tree `/home/chenkuichen/app/test.worktrees/rebuild-1594-20261030`，HEAD＝main `91cce70d8ba2c0ffbeb07272f2b952902d158d10`，原 PR head `869af2e965f415eb734546f04bebb40c60d9d4f5`（merge-base `5c21bea905ec0d2c4858ed4811a611799e5e5098`）。
- 注意：index 與 working tree 不同（`config/raw-number-ratchet-dispositions.json` 與三份 as-of fixture 是 `MM`，index 仍是原 PR bytes）。本審查只認 **working tree bytes**；binder 必須 stage working tree 版本。

## 判定

**ACCEPT**（範圍：9 筆 revalidate 事件的 exact subject，以及線性重建的整合正確性）。

| 維度 | 分數 | 依據摘要 |
|---|---|---|
| correctness | 10 | 66 筆前綴逐筆同 JSON；9 筆 priorEvent＝main 生效 tip；9 個 subjectManifestHash 獨立重算一致；原生 evaluate 寫入後只剩待簽 `REVIEW_REQUIRED` 與可覆寫 `UNOBSERVABLE_ON_NULL`，findingHash 與 override 完全相同 |
| regression-safety | 10 | 20 個 production／test 檔＝原 PR bytes，且 main 在 `5c21bea..91cce70` 沒碰這 20 檔（重疊只有 3 個 generated 檔）；baseline 570 key 的 count 與 identity 與 main **完全相等**（不只 ≤）；tap inventory 244 entries 與 main 逐字相同 |
| coverage | 10 | 9 筆逐筆核 prior 鏈到 retire、sourceClosure、oracle、finding、override、退役意圖；main 期間所有 src 改動逐檔判斷與本 PR 的交互；witness 與相鄰測試實跑 |

分數只對上面範圍。**不**替以下事項簽：完整 `verify:local:static`（尚未跑）、e2e 36/36（實際是 35/36＋單格重跑過，見 F3）、原 PR 產品行為本身（bytes 未變，沿用先前 10/10/10 審查；本輪只審它跟新 main 的整合）。

## 1. 我反駁初判的地方

1. **「count 相等」本身不夠**：總數 628／C 352 相等擋不住「一個 key 減、另一個 key 增」。我改逐 key 比：working 570 key 與 main、原 PR 的 key 集合相同，每個 key 的 count 與 identity（file／owner／calleeForm／bindingKind／bindingIdentity／family／callOrReferenceHash）**全部相等**，沒有任何 key 比 main 低或高。差異只在 `fileCoverage`：9 個 PR 檔（含 2 個新檔）的 sourceHash 更新，且全部等於 working tree 實際 bytes。所以這裡比初判「均 <= main」更強：完全相等。原生 evaluate（report 模式、`CI=1`）寫入後沒有 `NEW_SITE`／`ORPHAN_C`／`*CONSERVATION*`。
2. **「patch 同 bytes」可能吃掉 main 的 hunk**：只有在 main 期間也改了同一檔時才會。`git diff 5c21bea 91cce70 --name-only` 與本輪改動檔取交集，只有 `config/raw-number-ratchet-baseline.json`、`config/raw-number-ratchet-dispositions.json`、`tests/e2e/fixtures/global-tap-target-inventory.json` 三個 generated 檔，都已原生重產。20 個 production／test 檔沒有任何 main hunk 會被蓋掉。
3. **真正會被「數量相等」藏住的整合退化在 ledger，不在 source**：`.tmp/rebuild-1594/auto-merged-dispositions.json`（git 文字自動合併的結果，84 筆）會讓原 PR 分支已簽的 18 筆尾巴最後生效，於是 AsOf 三筆的生效 tip 變成原 PR 的 `4b8a5e27…`／`479e02c8…`／`a94c643f…`，**把 main 在 #1614 簽好的 `a51005bb…`／`2ad8274c…`／`6b598a62…` 靜默蓋掉**，而且事件數、key 數都不會變。重建版正確地丟掉原 PR 尾巴、改接 main tip（逐筆見 §3），原 PR 18 筆 eventId 在 working dispositions 裡出現 0 次。這是初判沒點出、但已被重建避開的退化路徑。
4. **reachable 數字兩套對不上**：integration-proof 寫 433→436，inventory 寫 428→430。兩者是不同圖：前者是 literal import graph（含 api），後者是 Vite 解析的 src inventory。多出來的第三個是 `api/_lib/finmind-errors.js`：它是無 import、無 env 的 leaf（檔頭註解即寫明），瀏覽器安全；src 匯入 `api/_lib` 已有前例（`src/lib/dataAdapters/finmindClient.js:25` 匯入 `retry-with-backoff.js`）。main 期間沒改這個檔。`check-global-tap-target-inventory` 與 `check:unreachable-src-modules` 我在本 root 重跑都 PASS（244 candidates／430 reachable）。
5. **「AsOf 只改 manifest」的比較對象錯了一半**：`witness-refresh.json` 的 `before` 是原 PR（＝index）bytes，不是 main bytes；`refresh-witnesses.mjs` 是拿原 PR 版做 non-manifest 比對。我另外對 **main bytes** 比：三份 fixture 對 main 也只差 `sourceManifest`／`sourceManifestHash`，其他 17 個欄位（含 `mutantHash`、`status`、`killed`、`boundaries`、`consumerManifest`、`manifestHash`）逐字相同。順帶發現 main 自己的 fixture 對 main tree 已有 21 個 sourceManifest 項目過期（main 靠 `priorApproved` 路徑容忍，`scripts/check-raw-number-ratchet.mjs:433`、`:483`）；新事件 eventId 不同、走不到 `priorApproved`，所以必須重產，重產後 471 項全部等於 working tree。
6. **e2e 不是 36/36**：見 F3。

## 2. 新 main 整合面（main..working diff 以外，main 期間改了什麼、跟本 PR 有沒有交互）

main `5c21bea..91cce70` 的 src 改動逐檔判斷：

- `src/hooks/usePortfolioPanelsContextComposer.js:636`：持倉新聞空狀態改讀 `holdingNewsEmptyCopyByCode`。走 sharedNewsFeed，不經過 `dossier.finmind`；本 PR 的 `mergeFinmindHistory` 對 news 只保留 adapter 原資料，無交集。
- `src/hooks/useTrackedStocksSyncStatus.js:77`、`src/lib/trackedStocksSync.js`、`src/lib/portfolioUtils.js`、`src/hooks/usePortfolioManagement.js`：新投組 `trackedStocksLocalOnly` 不上傳。跟本 PR 的 `finmindPortfolioId` 隔離（`src/hooks/usePortfolioDerivedData.js:1176`、`:1283`）是兩條獨立 guard，沒有共用狀態。
- `src/lib/overlayIsolation.js`、`src/components/Header.jsx`、`src/hooks/useHeaderMoreActions.js`：焦點回復與 header 更多操作。`FinmindFailureRows` 只有 `div`，不是 overlay、不產生 tap target；inventory 244 entries 與 main 逐字相同即是證據。
- `src/components/chips/ChipsPanel.jsx`、`src/lib/sharedNewsFeed.js`、`src/hooks/useSharedNewsFeed.js`、`src/hooks/useWeeklyReportClipboard.js`、`src/hooks/useTrackedStocksSync.js`：與 FinMind dossier 合併、失敗列、daily confirmation 無呼叫關係（`git grep` 本 PR 新 API 的呼叫者只在 Holdings／Dashboard／accuracyGateUi／finmindPromptRuntime／usePortfolioDerivedData）。
- main 期間 `api/` 沒有任何改動。

本 PR 路徑逐項（bytes 與先前審過的 head 相同，這裡只確認在新 main 上仍成立）：

- code × dataset 保留：`readFinmindHistory` 以 `stock_id`／`code` 過濾，`mergeFinmindHistory` 兩個呼叫點都傳 `d.code`（`usePortfolioDerivedData.js:804`、`:1304`、`:1305`、`:1310`）。
- 來源日：日期全部可解析才取最大值，否則 `null`，畫面寫「來源日期未知」，不拿今天補。
- schema：route 回應 schema／code／dataset 不符→`degraded`＋`upstream-schema-error`，`finmindClient.js:1095` 提前 return，不寫 cache；raw custom fetch 直接丟 `FinMindApiError(upstream_schema_error)`，不寫 cache。
- daily-confirmation：dataset 狀態有失敗即 `pending`＋原因；健康的官方來源路由 fallback（`source=finmind`、freshness live/cached、`fallbackReason` 以 `twse-`／`tpex-` 開頭）不算失敗。

實跑（本 root，working tree bytes）：

- `npx vitest run tests/components/dashboardMetricMeaning.test.jsx tests/components/dashboardReadings.test.jsx tests/hooks/usePortfolioPanelsContextComposer.test.js tests/lib/finmindPromptRuntime.test.js tests/lib/backtestRuntime.test.js tests/lib/dataAdapters/finmindValuationAdapter.test.js tests/lib/dataAdapters/finmindMethods.provenance.test.js tests/hooks/useTrackedStocksSyncStatus.test.jsx` → 8 檔／227 項 PASS（含 6 筆 code-deleted 的 witness 檔、composer、daily confirmation、custom fetch 呼叫端）。
- `node scripts/check-global-tap-target-inventory.mjs` → PASS 244／430。`npm run check:unreachable-src-modules` → PASS。
- 主責的 `check:finmind-history` 6 檔／277 項 PASS（`.tmp/rebuild-1594/finmind-history.log`，exit 0）——我讀了 log，沒有重跑。

## 3. 9 筆逐筆核對

共通（9 筆都成立，獨立 Python＝`sha256(JSON.stringify(v,null,2)+"\n")`，另與原生 `evaluate` 結果交叉）：

- working dispositions：`version`／`policyVersion`／`live`／`helperEntries`／`proposals` 與 main 相同；`events[0:66]` 與 main 逐筆 JSON 相同；共 75 筆；生效事件恰好是這 9 筆尾巴。
- 每筆：`action=revalidate`、`cross_model_review=null`、`reviewRefs=["docs/reviews/2026-10-30-rebuild-1594-ratchet-review.md"]`；`censusId`／`kind`／`fromEvidenceHash`／`targetRefs`／`contractRefs`／`witnessRefs`／`machineFindings`／`override` 與 prior 逐字相同（意圖沒被改寫）。
- `subjectManifest` 鍵序＝`policyVersion, files, resolutionHash, oracleHash`；files 已排序；不含 dispositions 自身；每個 file hash 等於 working tree bytes 的 SHA-256；`oracleHash` 與 prior 相同且等於原生 `retirementOracle` 現算值；`resolutionHash`＝`bb0cb1eb7f9d76480704aeacf53b92348f2f8657d0a30928b06e7776779494ae`＝原生現算值。
- `eventId`＝`hash([priorEvent, "rebuild-1594-revalidation", subjectManifestHash])`，9 筆都對。
- prior 鏈一路追到 `retire`，鏈上每筆都是 `claude-opus-5-5`／`Codex GPT` ACCEPT；新 tip 之後沒有任何同 censusId 事件。
- 原生 evaluate 寫入前（`raw-before-projection.json`）是 6×(`SUBJECT_MANIFEST_INCOMPLETE`＋`STALE_EVIDENCE`)＋3×(`UNOBSERVABLE_ON_NULL`＋`STALE_EVIDENCE`)；寫入後只剩 9×`REVIEW_REQUIRED`＋3×`UNOBSERVABLE_ON_NULL`，`STALE_EVIDENCE`／`SUBJECT_MANIFEST_INCOMPLETE` 全消失。

| censusId | kind | eventId | priorEvent（main tip） | subjectManifestHash | 檔數 | 與 prior 比的變動 |
|---|---|---|---|---|---|---|
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | migrated-nullable | `ba35f060351498a6dd94742113a7b948981261fae9333026b613d6cc62393e84` | `a51005bb4c92adcb47d32eb6a0fcc0e136407c3512964bc10ef580b07be3ad53` | `6650564987c8098a11bd2f7253488878af6dfe07519a8baeabfb39fd39e9d3f2` | 16 | 只有 `as-of-9d2aaf63.json` hash |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | migrated-nullable | `06f98a8720ec5e9b30b4693713d3d1cdd21ab0e149c8e0ae618dfbf9581e65e8` | `2ad8274cdd6edf7a8bf2a8292e4c8a963dc7ff95409b88ac619c090517d5d79d` | `c2e4e54cc1d2b0dff36a1ecdeca091db09cac1df62eaedcd2c95be6c168b6814` | 16 | 只有 `as-of-a2586c95.json` hash |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | migrated-nullable | `c73f6732d56278444bca7280d332d4699bb5cedd3d06a7aa794edf825dcc3b8a` | `6b598a62171b1fb4e7dde8c3044a2424f9044bab913e963b06437edc88354d55` | `ceeec2688e1bdc14901f2ecbb0defa76dca70a126b250e75d68aed4a8cbaa3db` | 16 | 只有 `as-of-b11eb37e.json` hash |
| `438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19` | code-deleted | `4676bf12544e4b2dae2bec0da5badfafc94481617d7ae76f730dcd708c67cc09` | `7543f32eed85a9f72124b8b3128bcb9b2193a1ee960739e3e736191b4c0d59e5` | `e79c1bcd0567e19ef38c5172a6b91b4250937047978dd48141ac3ea36050c864` | 169 | ＋3 檔（見下）＋閉包內 hash 更新 |
| `5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582` | code-deleted | `bbb3dac6e1f1882738b22e43e44b1d58df9cadf6e88887a84137d0bc8b0407ba` | `0fcccbfdfb8581be61d631e0264929ce97983524a4e1ba8bd2f86371e1086776` | `a75fda261bb99a23fb9de87e76d92200033de93365182002caeb1fb6295b257c` | 169 | 同上 |
| `711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0` | code-deleted | `d38b68191bd7591b7c920e685cf521f3ba853ee6d08e11399c41b1b94daf78c4` | `40447c73202ab80bd538f0ec395c06d0411e9498c7554a44ccf6e94bb0971a86` | `ff29ebb38f66f82dd3f94c3604fa624c27db942b8f59a77988a833a3c2e14f9b` | 169 | 同上 |
| `cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0` | code-deleted | `92dede1b86a88126f9e3833ad389a785c0c31686fdc1b4e5964a29aeda7c8aae` | `ca1cfb1112a4b1febab6f08829507fce108e52908a76103ba51e93d89aa329fe` | `43c3dcf68670897111fc5f5fb053b9bfa62374b75265a93a71c5c8e1c3121d14` | 169 | 同上 |
| `d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca` | code-deleted | `8373d9c8ef7873b17b6d4e95e9d6dc7060314131844450cce68de1f9b7c0969d` | `ad97d91fef02b744d4300a06fb231b767c28e3f25e684a71e9c0a6c1dcd53b7e` | `9ee981fb530a23382ca1a3b1eb8611130ff4534bc1b9faef7618c6bf59a902bd` | 169 | 同上 |
| `fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7` | code-deleted | `38db8779de16c05f7d20f384ffde639162f0c3d610528d73230fe175da55026f` | `dc776038a52e4b5b7d15ed05cedef62e94812d40cfc7392c69f19c3a67a50bb5` | `47bad842f5399b380296849b66f53e1dc675250bb29a15bc386878f3a0f3ed91` | 169 | 同上 |

### 3a. 三筆 AsOf（migrated-nullable）意圖重判

- 退役目標是 `src/lib/asOfPresentation.js` `parseAsOfMonthDay` 裡的 `toNullableNumber(match[1..3])`（span 1763–1789／1806–1832／1847–1873，我切出原文確認）。本 PR 與 main 期間都沒改 `asOfPresentation.js`、`AsOfLabel.jsx`。
- `UNOBSERVABLE_ON_NULL` 仍是本質：三個 capture 都是 `\d+`，NULL_ZERO 類輸入在 regex 就被擋（第 46–52 行先 `trim`、空字串 return、不匹配 return），健康版與 mutant 輸出必然相同。原生重跑 `status=UNOBSERVABLE_ON_NULL`、`killed=[]`、兩邊 exit 0。
- 本 PR 新增的 consumer（`FinmindFailureRows` 傳 `history.sourceDate` 給 `AsOfLabel`）只在 `sourceDate` 為真值時才渲染 AsOfLabel，否則寫「來源日期未知」；`sourceDate` 來自 `normalizeTradingDayKey`。沒有新的 null 路徑進 parser，所以 override rationale 在新 consumer 下仍成立。
- override：`code=UNOBSERVABLE_ON_NULL`，`findingHash` 我用原生 `hash({code, positions})` 從寫入後的 violation 重算＝`b0a5be72…`／`d3495cca…`／`2478f2f0…`，與三筆 override 逐字相同；`positions` 與原生 finding JSON 相同；position 的檔案 `src/lib/asOfPresentation.js` 在 16 檔 manifest 內。簽字後原生判定會走 `REVIEW_ACCEPTED`。沒有任何 KILLED 宣稱。

### 3b. 六筆 Dashboard（code-deleted）意圖重判

- 退役的是舊 `buildWeeklyHitRateHelper` 裡 `Number(details.fallbackCount)`、`Number(details.scoredEntries)`、`Number(details.assessmentHits)`、`Number(details?.scoredEntries)`、`Number(details.assessmentTotal)`、`Number(details?.consideredEntries)` 六個 C 單位。
- working tree `git grep buildWeeklyHitRateHelper -- src api` 零筆；這些欄位現在只出現在 `src/lib/dashboardMetricMeaning.js`、`src/lib/dashboardWeeklyHitRate.js` 等既有位置（本 PR 與 main 期間都沒改），沒有以 `Number(details.*)` 形式回來。原生 conservation：`r=0`、`H=[]`、`findings=[]`、mapping `unmapped`，oracle 不變。
- 本 PR 新碼（`finmindHistory.js`、`FinmindFailureRows.jsx`、DashboardPanel 的兩段 diff）沒有任何 `Number(` 呼叫，數值一律走 `toNullableNumber`，不會重新製造這類 C 單位。
- 「code-deleted」意圖在新 main 上仍然成立。這 6 筆 stale 的唯一原因是 DashboardPanel 的 import 閉包長出 3 個檔（`api/_lib/finmind-errors.js`、`src/components/common/FinmindFailureRows.jsx`、`src/lib/finmindHistory.js`）並更新閉包內 hash；新 manifest 已補齊，`sourceClosure` 原生重算的 required set 與 manifest 檔案集合相等。
- witness `tests/components/dashboardMetricMeaning.test.jsx` 在本 root 實跑通過（見 §2）。

## 4. Findings

- **F1（收據標籤錯，低，不擋 subject）** `.tmp/rebuild-1594/integration-proof.mjs:10` 用原生 `hash(now)`，但 `now` 是 Buffer；`scripts/lib/raw-number-inventory.mjs:44-47` 只有字串才直接雜湊，Buffer 會先 `JSON.stringify` 成 `{type:"Buffer",data:[…]}` 再雜湊。所以 `integration-proof.json` 的 `originalPatchBytesPreserved[].sha256` **不是檔案 SHA-256**（例：`FinmindFailureRows.jsx` 記 `c14ecfd7…`，`sha256sum` 實為 `19a4f66d…`）。byte 保留的結論本身是對的（同一行用 `Buffer.equals` 比，我也獨立比過）。修法：改 `hash(now.toString('utf8'))` 或 `createHash('sha256').update(now)`，或把欄位改名；binder 對 final-source 時只用 `reviewed-source-manifest.json`（25 項我逐項驗過＝working tree SHA-256），不要用這份。
- **F2（收據比較對象，低，不擋 subject）** `.tmp/rebuild-1594/refresh-witnesses.mjs:14` 的 `before` 與 non-manifest 比對都是對原 PR（index）bytes，不是 main bytes。對 main 的比對我已補做且成立（§1-5）。修法：收據加記 main bytes 的 hash 與對 main 的 non-manifest 比對結果，並註明 refresh 同時吸收了 main 自身 21 項 sourceManifest 漂移。
- **F3（e2e 證據界線，驗收邊界）** `.tmp/rebuild-1594/e2e-results.json`：35 過、1 失敗（`api-timeout/zero/1280/demoinsider`，`tests/e2e/finmindDegraded.spec.mjs:126` 的 `page.goto` 等 `domcontentloaded` 60 秒逾時，畫面停在啟動骨架，失敗發生在任何產品斷言之前）；`e2e-rerun-results.json` 單格重跑 1/1 過（9.9 秒）。原 PR 那一輪也是「35 過＋1 格導航逾時、單獨重跑過」，同型態已出現 2/2 輪，原因未定。vite log 在失敗窗口（14:48:16–14:49:23）內沒有 page reload 事件，所以不能歸因於產物寫進被監看目錄。**另需揭露：我自己的原生 evaluate（14:47:09–14:48:26）與 vitest（14:49:12–14:49:26）跟這格的時間重疊，可能加重機器負載，不能排除是誘因之一。** 結論：只能寫「35/36＋1 格重跑過」，不得寫 36/36。這是原 PR spec bytes 的既有 flake，不是本次重建引入；建議依鐵律 2 記進 improvements 另案追，不在本 PR 修。
- **F4（歷史文件，資訊）** `docs/reviews/2026-10-29-fix-1594-ratchet-review.md` 描述的是 81 筆 ledger 與舊 9 筆重綁簽字，這些事件在重建後的 ledger 已不存在。可以保留當歷史，但 PR body 與新 review 文件不能把它當成目前有效的簽字證據；`pr-body.md` 現在寫「保留原 PR 審查歷史」，措辭可接受。
- **F5（既有行為觀察，不屬本次範圍）** `src/lib/dataAdapters/finmindClient.js:1095` 只對 `scope === 'route'` 的 degraded 提前 return；`upstream` scope 遇 schema 異常會帶著 `degraded` 狀態走到 `:1116`，在沒有舊 cache 時把 `[]` 寫進 cache。main 原本對非陣列 `data` 也會寫 `[]`，對 code 不符甚至會寫錯 code 的列，所以本 PR 是改善不是退化。若要「schema 異常一律不寫 cache」需另開單。

## 5. 驗收界線

1. 本簽只綁上表 9 個 `(eventId, subjectManifestHash)`，前提是 main＝`91cce70d8ba2c0ffbeb07272f2b952902d158d10`、`resolutionHash`＝`bb0cb1eb7f9d76480704aeacf53b92348f2f8657d0a30928b06e7776779494ae`。`resolutionHash` 是整張 import 解析圖的 hash，main 只要再前進並改到任何 import，9 筆全部會再 stale，需要重新出 subject 與新簽字，不能沿用本簽。
2. 9 份 manifest 內沒有任何 `config/` 檔，所以 binder 改 dispositions、`--update` 重產 baseline／inventory 不會讓 subject 過期；但若 `--update` 動到任何 manifest 內的 source／fixture／測試檔（共 169＋16 項），本簽失效。binder 綁簽後請用原生 `validReview`／evaluate 再確認 9 筆變成 `REVIEW_ACCEPTED`（AsOf 三筆的 `UNOBSERVABLE_ON_NULL` 也應轉為 `REVIEW_ACCEPTED`），而不是只比 hash。
3. `cross_model_review.implementerModel` 必須是非 Anthropic family（例如 Codex／GPT），否則 `independentModels` 不成立；`evidenceRef` 必須是 `docs/reviews/2026-10-30-rebuild-1594-ratchet-review.md` 且該檔可讀（目前是 pending 佔位內容）。
4. 尚未發生、我沒有簽 PASS 的：完整 `verify:local:static`、原生 `--update` 後的 `check:raw-number-ratchet` 全綠、CI exact-head。e2e 只到 35/36＋1 格重跑過（F3）。
5. 我沒改任何 source、沒 commit、沒 push、沒碰 queue／runner／VM；只寫了本檔與 `claude-approval.json`，另在 scratchpad 放了自己的驗證腳本。working tree `git status` 前後同為 27 行。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 91cce70d8ba2c0ffbeb07272f2b952902d158d10. Original 66 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

## Codex response to findings

Adopt F1 and F2: integration-proof now records SHA256 of raw file bytes (Python hashlib; generator uses createHash), with original-PR byte equality still independently asserted. witness-refresh.json records original-PR, main and candidate raw SHA256 and confirms all non-manifest fields exactly match main. These receipt-only corrections do not alter any reviewed subject or source.

Adopt F3/F4: e2e is 35 passed plus one page.goto timeout, followed by exact-case 1/1 PASS. Preserve both runs and all 72 per-run screenshots; cause remains unconfirmed, and reviewer load overlap is disclosed. Old review documents remain historical, with this new report as the active subject review. F5 is pre-existing upstream-scope behavior and is not changed by this narrowly authorized rebuild. No production fix is deferred from a finding introduced by this reconstruction.

No rejection of a substantive Claude finding is invented. F1 is now resolved in receipts, so its description in the preserved original report is an observation of the earlier receipt version. Full static, final head review, and native CI remain separate evidence.

# PR #1594 窄審：截圖 delta＋merge 衝突＋9 筆收據重綁（Claude）

- reviewer：Claude Code，模型 `claude-opus-5-5`（Opus 5.5）
- 日期：2026-10-29(Thu)
- methodology：`static-diff`（另以 repo 自己的 checker 在隔離 clone 做本機重播，見 §4；不是 live、不碰 VM／正式）
- 範圍：只審 `git diff HEAD -- tests/e2e/finmindDegraded.spec.mjs`、merge `640faa68e9637566bc4950c2ee3d7b46a33dbc97`（old `25ce6ea52086fd760e3dc5bf727cbadcc99d84ff` + main `5c21bea905ec0d2c4858ed4811a611799e5e5098`）的衝突處理、三份 as-of witness 重生，以及 `.tmp/fix-1594/revalidation-subjects.json` 的 9 筆重綁。不審產品行為、不推導視覺無回歸。
- 判定：**ACCEPT**。correctness 10／regression-safety 10／coverage 10（僅對上述窄範圍）。

## 1. 截圖 delta

變更：`captureEvidence(testInfo, name, {}, (path) => page.screenshot({ path, fullPage: true }), () => {})` 換成 `savePageScreenshot(page, testInfo, name)`。

- **必要性已實證**：在隔離 clone 放回 HEAD 版 spec，`node scripts/check-e2e-evidence-output.mjs` 紅：`tests/e2e/finmindDegraded.spec.mjs:169 .screenshot 帶 path 卻沒經過 guardScreenshotOptions(…)`；換回工作樹版本後 OK（50 個帶 path 的 `.screenshot` 全經 guard）。舊寫法違反 D6 gate「參數是沒有 `path` 的物件字面值，或唯一參數就是 `guardScreenshotOptions(…)`」，不是可有可無的重構。gate 本身沒有被改（`guard-unchanged.json` 四檔 originMainExact；我也確認 clone 裡跑的是 HEAD 版 checker）。
- **行為等價**（`tests/e2e/support/qaHelpers.mjs:107-116`、`evidenceOutput.mjs` `captureEvidence`）：
  - 輸出路徑同一個：都由 `evidenceTarget` 決定 `testInfo.outputPath('screenshots', fileName)`，`fileName` 不變。
  - `fullPage: true` 保留：`{ fullPage: true, ...options, path }`，`options` 是預設 `{}`。
  - 錯誤傳播不變：`captureEvidence` `await capture(...)`，拍照丟錯直接冒到 test；`record` 只在成功後呼叫。
  - `rootDir`：舊版是呼叫當下的 `process.cwd()`，新版是 `qaHelpers` 載入時的 `process.cwd()`；spec 不 `chdir`，兩者相同。
  - 多出的只有兩件：capture 內再過一次 `guardScreenshotOptions`（目錄 verdict 有快取、再查一次最終檔不是別名，只會更嚴）；`recordShot` 把收據路徑寫進 `qaHelpers` 模組內的 `evidenceByTestId` Map。spec 沒呼叫 `finalizeQaEvidence`，所以這份 Map 只留在記憶體、不寫任何檔。
- **反駁點「helper import 是否引入非 localhost 流量」——沒有**：`qaHelpers.mjs` 頂層只有常數與 `resolve()`（第 6–20 行），第 135 行以後沒有任何頂層敘述；沒有 fetch、沒有 server、沒有 `page.route`。它 export 的 `PORTFOLIO_BASE_URL` 預設值是正式機 IP `http://34.80.207.76`，但本 spec 沒 import 它，自己的 `baseURL` 仍在第 5–7 行以 `^http://127\.0\.0\.1:\d+$` fail closed；每個 test 的 `page.route('**/*')` 仍把非 127.0.0.1 一律 abort。截圖本身不發請求。
- **沒有讀回受版控圖片**：spec 裡沒有 `toHaveScreenshot`、`readFile`、`fetch(`（grep 零筆），D2 的基準比對與本檔無關；D3 是 UX 旁路，本檔也不適用。舊版同樣沒讀回。

## 2. merge 衝突（`config/raw-number-ratchet-dispositions.json`）

以 merge-base `d93db8ac37d397345f4aa78e7684d675205ea8cf` 逐筆比對（JSON 深比較）：

| 版本 | events |
|---|---|
| merge-base | 60 |
| main `5c21bea9` | 63（前 60＝base） |
| branch `25ce6ea5` | 69（前 60＝base） |
| merge `640faa68` | 72：`[:63]`＝main 原樣、`[63:]`＝branch 的 9 筆原樣 |
| 工作樹 | 81：`[:72]`＝merge 原樣，再追加 9 筆 |

- `version`／`policyVersion`／`live`（352）／`helperEntries`／`proposals` 在 main、branch、merge、工作樹四者完全相同。81 個 `eventId` 無重複。**沒有丟任何事件，原 prefix 未改。**
- 其他檔：兩邊都改的只有 `config/raw-number-ratchet-baseline.json` 與 dispositions；branch 獨改 23 檔、main 獨改 10 檔，merge 裡每一檔都等於改它那一側的 blob（我第一次比對時中文路徑被 git 引號跳脫、誤報 `OVERLAY-DESIGN-LOCK.md` 不同；改用 `core.quotePath=false` 重比，兩邊 blob 都是 `cb13da75…`，是我的工具誤報，不是 merge 問題）。
- **反駁點「main+branch 的 append 順序是否沿用失效簽字」——有一個分叉，但沒有沿用**：
  - main 與 branch 對同 3 個 subject（`9d2aaf63…`、`a2586c95…`、`b11eb37e…`）各自追加了 revalidate，而且 `priorEvent` 相同（main `0ae5b1fe…`／`39ece68e…`／`2299092a…` 與 branch `68b01669…`／`a36a4ea8…`／`34bf5c31…` 都指向 `766ad04b…`／`aa8e61b5…`／`53321c33…`）。
  - `activeEvents`（`scripts/lib/raw-number-state.mjs`）是「同 censusId 最後一筆生效」，`priorEvent` 只要求存在；所以 main 先、branch 後的順序讓 branch 那 3 筆在 merge 時生效，main 那 3 筆留在歷史裡、不再生效。這個分叉在 schema 上合法，兩組之間的差別只有 witness 檔 hash、`resolutionHash` 與各自的 review（override 完全相同）。
  - 合併後這 9 筆生效事件（含 branch 3 筆＋6 筆 code-deleted）全部 `STALE_EVIDENCE`（`.tmp/fix-1594/ratchet.log`），也就是舊簽字已經失效；新追加的 9 筆 `cross_model_review` 都是 `null`，`priorEvent` 指向 merge 時真正生效的那筆。**沒有任何舊簽字（2026-10-28 那份或 main 的）被搬到新事件上。**

## 3. 三份 as-of witness

`tests/fixtures/header-price-sync/as-of-{9d2aaf63,a2586c95,b11eb37e}.json`：HEAD→工作樹只差三個欄位——`sourceManifest[21]`（`src/components/AppPanels.jsx`）、`sourceManifest[35]`（`src/components/chips/ChipsPanel.jsx`）兩個 `sourceHash`，以及 `sourceManifestHash`。兩個檔都是 main `3da9aa497`（#884／#1587）改的，merge 裡與 main 同 blob。我用 repo 的 `hash()` 重算：三份各 470 筆 `sourceManifest` 全部等於工作樹檔案現值（0 筆過期），`sourceManifestHash` 重算＝`0daa73752861b5cb47ffbe9b856859a5341e8afd25db0292c2a0e3b9c80f8263`，`status` 仍是 `UNOBSERVABLE_ON_NULL`、`killed` 仍是空。與 `.tmp/fix-1594/asof-refresh.json` 一致。

## 4. 9 筆重綁逐筆核對

在 scratchpad 用 `git clone --shared` 做隔離 clone（checkout `640faa68`，覆上工作樹的 5 個改動檔與 review 檔），直接 import repo 的 `evaluate()`，`CI=1`：

- 未簽字、base＝main `5c21bea9`：`FAIL`，628 debt／C＝352，違規只剩 9 筆 `REVIEW_REQUIRED` 與 3 筆 `UNOBSERVABLE_ON_NULL`（等簽字才能套 override）；**沒有 STALE、沒有 growth／conservation**。
- 模擬簽字（`reviewerModel: claude-opus-5-5`、`implementerModel: Codex GPT`、`subjectManifestHash` 取該事件現值）後：base＝main 與 base＝merge 兩種都 `exit 0`、`REVIEW_ACCEPTED`，剩下的 3 筆 `UNOBSERVABLE_ON_NULL` 全部 `REVIEW_ACCEPTED`——代表從舊事件帶過來的 override，它的 `findingHash`／`positions` 對現在重算出的 finding 仍完全相符。
- 我沒有跑 `.tmp/fix-1594/bind-review.mjs`（它會寫真工作樹）；模擬只寫在 clone 裡。

逐筆共同結果（9／9 全部成立）：`eventId`＝`hash([priorEvent, 'fix-1594-revalidation', subjectManifestHash])`；`priorEvent`＝merge 時該 censusId 生效的事件；工作樹裡現在生效的就是這筆；與 prior 相比只差 `eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`、`cross_model_review`（`override`、`witnessRefs`、`contractRefs`、`targetRefs`、`machineFindings`、`kind`、`fromEvidenceHash` 原樣）；manifest 檔案清單不增不減，每個檔 hash＝工作樹現值；`oracleHash` 與權威 KLedger 相同且未變；`resolutionHash`＝本次 report 的 resolution；`reviewRefs`＝`docs/reviews/2026-10-29-fix-1594-ratchet-review.md`；`cross_model_review`＝`null`。

| # | censusId | kind | 相對 prior 的 manifest 差異 | override |
|---|---|---|---|---|
| 1 | `9d2aaf63…` | migrated-nullable | witness `as-of-9d2aaf63.json` hash＋resolutionHash | UNOBSERVABLE_ON_NULL（原樣，sim 接受） |
| 2 | `a2586c95…` | migrated-nullable | witness `as-of-a2586c95.json` hash＋resolutionHash | UNOBSERVABLE_ON_NULL（原樣，sim 接受） |
| 3 | `b11eb37e…` | migrated-nullable | witness `as-of-b11eb37e.json` hash＋resolutionHash | UNOBSERVABLE_ON_NULL（原樣，sim 接受） |
| 4 | `438efe5d…` | code-deleted | 只有 resolutionHash | 無 |
| 5 | `5804c4be…` | code-deleted | 只有 resolutionHash | 無 |
| 6 | `711455cf…` | code-deleted | 只有 resolutionHash | 無 |
| 7 | `cf480c27…` | code-deleted | 只有 resolutionHash | 無 |
| 8 | `d447b928…` | code-deleted | 只有 resolutionHash | 無 |
| 9 | `fae265ee…` | code-deleted | 只有 resolutionHash | 無 |

## 5. Findings

沒有 blocking finding。以下是界線與觀察，都不影響本窄範圍的 ACCEPT：

1. **[觀察] 簽字只蓋 subjectManifest**：`cross_model_review.subjectManifestHash` 只是 `hash(subjectManifest)`，不含 `override`／`witnessRefs`／`contractRefs`。這 9 筆的那些欄位是從 prior 原樣複製的；我已確認逐欄相同，且 gate 用現值重算 finding hash 後接受 override。我的接受涵蓋這個事實，但這不是 hash 鎖住的。
2. **[界線] CI base 競態**：CI 以 `pull_request.base.sha` 為 base 做 append-only 比對。main 若在合併前再追加 dispositions 事件，本 PR 的第 64 筆起會與 main 不符而 `APPEND_ONLY_VIOLATION`，要重新 merge／重生，不能沿用本次簽字。
3. **[e2e，不冒稱綠]** `.tmp/fix-1594/e2e-results.json`：完整 36 格跑一次是 **35 過、1 失敗**，失敗的是 `upstream-schema-error/known/1280/me`，原因是 `TimeoutError: page.goto: Timeout 60000ms exceeded`（在截圖之前的導航，不是斷言或截圖失敗）；單獨重跑那一格通過（`e2e-rerun-results.json` 1/1）。所以現況是「35＋1 重跑」，不是一次跑完 36/36；仍以 exact-head required CI 為準。
4. **[觀察，非本 PR delta]** `vite.log` 顯示 Playwright 的 trace 寫進 `.tmp/fix-1594/playwright-artifacts/`（在 vite 監看的 repo 樹內），觸發了 4 次 `page reload`。時間點都在那格失敗結束之後（失敗 06:15:48Z 起、67 秒；reload 在 14:17:04 等），我不認定它是失敗原因；但輸出放在 vite 監看範圍內本身會干擾頁面，建議之後 `--output` 放 repo 外或 vite ignored 的目錄。
5. **[觀察]** 審查時 `.tmp/fix-1594/static.log` 停在 `check:raw-number-ratchet` 剛開始，還沒有結論；我沒有引用它當證據。
6. **[工具契約]** brief 指定的 approval 形狀只有 `{verdict, reviewerModel, approved}`，但 `bind-review.mjs` 還會讀 `approval.sourceReport` 並比對 `sourceReportSha256`，缺了就會丟錯（fail closed）。我在 `claude-approval.json` 多寫這兩個欄位，指向本檔與本檔的 sha256；本檔之後被改任何一個 byte，binder 就會拒絕。

## 6. 逐筆接受（新簽字，無舊簽字沿用）

我接受下列 9 筆，每一筆都只綁它自己的 exact `subjectManifestHash`；這是本輪重新逐筆核對後的新接受，不繼承 `docs/reviews/2026-10-28-finmind-1478-ratchet-review.md` 或 main 任何事件上的舊簽字：

1. 接受 eventId `4b8a5e27ea9fbe7959140c15ebf40bca61aafd1dbbaa9284e9add7bf3e47746c`，subjectManifestHash `75eca30a298ae748f885fa1c8152aa087a01988ff90167eb3975ddca4b949b3f`（censusId `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`）。
2. 接受 eventId `479e02c8f6b59240df58e0beb307b7d1be169e0bad45b5197d583bb60c3bdab3`，subjectManifestHash `a4ba582175841febb8618eef5db9cd561c9eb390a54d1b6a8635a67b2a9f97f0`（censusId `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`）。
3. 接受 eventId `a94c643fb2a283245c91c996447cb217f713f8c166ab06b04e57ed28c83e400b`，subjectManifestHash `29c2674683a5103b649476770ba3a935881a97f4c2bbfc1f32b1d153d2c51a17`（censusId `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`）。
4. 接受 eventId `56265b70d5673e5995ac597814217b7a68d4bf663b98377793afc1758a665fd6`，subjectManifestHash `7d6765707f030368e21f84f2b82534a5f975e52465bc0baa80ddb5512b7dfe55`（censusId `438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19`）。
5. 接受 eventId `b59878aaddda1ac9e8dd6fc58293d33b787e5bb48281c510068479080b4f88df`，subjectManifestHash `4ac0b5b67af51141de22bd2bf3ff24e08ce312b68708d5290fb5866e17c2e9fa`（censusId `5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582`）。
6. 接受 eventId `9e8a82dd01ebec28b1c593a047bfa896358f82cf0bbe2e55f1510cf9fa01808f`，subjectManifestHash `93d7f1369aa00c17358059b070d10cda0a6a728832dff54c6f46194f28b45a7d`（censusId `711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0`）。
7. 接受 eventId `47e7e836cfb17b7293f534c6b27cb0b34d7d303856bf5131e549813bc72657b2`，subjectManifestHash `157d965de00cad6e14b72ffa7eba4b8aed064861e2e1d9bf6a815cbe49071f86`（censusId `cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0`）。
8. 接受 eventId `166931538de113bcb45cc2e6935b9c707324ab7c790f99c233472752ae715b9b`，subjectManifestHash `fbcb23db7b5112ed7716f51661be1979efdc18b82d03e22e9b94888d3a133e28`（censusId `d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca`）。
9. 接受 eventId `31da652ef804f8b16acacd2f0568ef2c5c151fa1f4bfd7a2be9d7d17777d99d5`，subjectManifestHash `cd159f229fd5ee2fe222337b2b30c4f911107ca0c36f8531b7d966d191763c0e`（censusId `fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7`）。

接受的前提：binder 綁定時這 9 筆的 `subjectManifest` 與 manifest 內每個檔的 bytes 都還是本次審的值；任何一筆變了，這份接受對那筆就不成立。原 checker 與 exact-head required CI 是另外的驗收，本檔不取代它們。

## 7. 分數

- correctness：10——delta 行為等價且是 gate 必需；merge 72 筆無損；9 筆 manifest／oracle／resolution 全對現值。
- regression-safety：10——沒有新增非 localhost 流量、沒有改 gate／helper、沒有沿用失效簽字；分叉事件保留在歷史、不生效。
- coverage：10——evidence gate 舊紅新綠實測；ratchet 未簽／簽字兩態、兩種 base 都在隔離 clone 實跑；witness 470×3 筆逐一重算。e2e 是 35＋1 重跑（見 finding 3），我沒有把它當成一次 36/36。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 640faa68e9637566bc4950c2ee3d7b46a33dbc97. Original 72 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

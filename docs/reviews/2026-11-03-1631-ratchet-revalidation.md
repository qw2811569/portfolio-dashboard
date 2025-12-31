# #1631 raw-number ratchet revalidation · 獨立 Claude 審查

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）。實作方：Codex（OpenAI）；base..head 三個 commit（`8c8a03122`、`39c1f5cfe`、`b095dbfd0`）作者都是 `AI Codex`。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。Pi（`gpt-6.1-sol`）和 Codex 同家族，它的語意複核不算簽字。
- 審查時間：2026-11-03(Tue) 01:41–02:01 CST；主機 jcv-code-dev（開發機）；shared-context check PASS rev 123。不在 N1 時段（14:00–17:45）。
- 審查對象：exact head `b095dbfd09cfa972e6d9d3e570a0c03de2f2e85a`；PR base `8d758f0e2cf145854a57829bb0e46e1f20f6988e`（#1643）。
- 草稿：`.tmp/impl-1631-resume/revalidation-draft-r2.json`（sha256 `71c7099f010d2e01be52007866c951fa454e44a99f520384deab782e936eb612`，`DRAFT_NOT_APPROVED_NOT_APPLIED`）。
- 批准 artifact：`.tmp/impl-1631-resume/claude-ratchet/approved.json`（sha256 `5a8cc2faa4a7025af1fee1a2ea1c260461598ffc837883fe3b4328e2212fa074`）。和草稿相比，每筆 event 只改 `cross_model_review` 的 `reviewerModel`（`claude-opus-5-5`）與 `verdict`（`ACCEPT`）；另加 `status` 與 `approval` 兩個頂層欄位。十筆 event 的 hash `a0fcda3a398f88b0b0ee793b9f18b7feb29499b0ad4392a97351b2f2b855c0f8`，就是模擬套用時用的那一份。
- 收據根：`.tmp/impl-1631-resume/claude-ratchet/`。

## 結論

十筆 subject 全部 **ACCEPT**。

紅燈的原因不是本 PR 加了債。十筆既有退場單位的證據指紋過期，來源有兩個：

- 七筆刪除型退場（code-deleted）：manifest 裡的 `src/lib/analysisStatus.js` 被 base 的 #1643 改過，只多了一行 `RUNNING: 'running'` 列舉值。
- 全部十筆：resolution-map 改變。resolution-map 是整個 src import 關係圖的 hash，本 PR 新增三個檔（`DailyConnectedPanel.jsx`、`DailyHitRateHistory.jsx`、`useDailyHitRateHistory.js`），它就一定會變。

AsOf 三筆只差 resolution-map，可是它們本來就靠 UNOBSERVABLE_ON_NULL override 才能過；證據一過期，checker 就不再承認 override，所以這三筆是 BLOCKED，不只是 warning。

我在自己的隔離 checkout 用 CI=1 重跑原生 checker，草稿的每個 hash 都重算過。M1–M4 oracle 十筆都沒變，K 守恆沒有 finding，債務列 569 列逐列相同（0 增債）。把十筆 ACCEPT 事件接上帳本後，原生 `update` 與 `check` 都 exit 0；`update` 寫出的 baseline 和作者草稿逐 byte 相同。兩條反證（同家族簽字、竄改一個 hash）都會讓 check 變紅，證明這份簽字真的有作用。

## Methodology

方法標記：`native-replay`（本機、CI=1、base 8d758f0e2）＋`independent-hash-recompute`＋`native-apply-simulation`＋`negative-control`＋`static-diff`（只看 src 新增行與 AsOf／origin owner 的 source）。

1. 隔離 checkout：`/home/chenkuichen/app/test.worktrees/review-1631-ratchet-claude`，detached 在 b095dbfd0，`node_modules` 是指向 impl-1631 實體目錄的 symlink。依賴 freeze 由我在 impl-1631 重產：`npm ls --all --json` exit 0，sha256 `5927e60d093536fc5436a13c6c968bc0e4a6b6bdfb805263f46370fbac6dda44`（和 `.tmp/impl-1631/npm-ls.json`、#1635 的 freeze 逐 byte 相同）。`package-lock.json` sha256 `9f55787e…`，等於原生 report 的 `lockHash`。Node v24.13.1；espree 10.4.0、eslint-scope 8.4.0、eslint-visitor-keys 4.2.1。
2. 原生 report（帳本還沒套新事件）：
   - 指令：`CI=1 bash scripts/with-static-slot.sh node scripts/check-raw-number-ratchet.mjs --report --base 8d758f0e2…`。這是原生 CLI，沒有經過我寫的任何程式，也沒有讀作者的 `ratchet-current-input-r2.json`。
   - 結果：exit 1、status FAIL，耗時 71 秒，14 個 violation。完整 stdout sha256 `70d037aacf28c775179091e0277657b87da955d321b7f1f86e6f9d197f403dcd`（壓縮檔 `native-report-pre.json.gz`）；精簡版 `native-report-pre.compact.json` sha256 `189a28906022d14584ef80fe81e607950f778b3b0c2bb0a276ddae71ae276bb1`。
   - 14 個 violation 和作者的數量、代碼、censusId 完全相同：STALE_BASELINE 1、STALE_EVIDENCE warning 7、STALE_EVIDENCE BLOCKED 3、UNOBSERVABLE_ON_NULL BLOCKED 3。
3. 獨立重算：`verify-draft.mjs`（sha256 `f4646ba05e36e11992ee5d666de5df4e8d9cd8593ba2907895986a3f8c41d2d6`）。它不 import checker 的任何模組，自己用 `JSON.stringify(v,null,2)+"\n"` 加 sha256 實作 hash，manifest 檔案 bytes 一律讀隔離 checkout。輸出 `draft-recompute.json`（sha256 `0a9b52f529954d45a4cc88b1b7bd2222bc4977fdf93a28ac713bb9715c91ac7a`），0 個問題。
4. 套用模擬（只在隔離 checkout）：
   - `apply-sim.mjs` 先確認帳本等於原始 HEAD 帳本（sha256 `2658b87e…`），再把批准候選的十個 event 依序接到尾端，並在 evidenceRef 路徑放一個 stub 檔。`validReview` 只檢查這個路徑存在，內容不進任何 hash。
   - 接著跑原生 `--update`、`check`、`--report`，三個都 CI=1、base 8d758f0e2。
   - 模擬時的帳本 sha256 `d59708d9735d4744e59205977cdf022f4ea1755211fd578f360335366aa0f350`；產生的 baseline sha256 `95ea773aac00efa1744a077f3a80c7925ee90af87dd6abab14f54907850775ac`。
5. 反證：同一個候選改成兩種壞版本，各跑一次原生 check（細節見 §G）。跑完用 `git checkout` 還原帳本。

**這次沒做的事**：沒在 impl-1631 套用帳本或 baseline（那是主責的工作）；沒跑完整 `verify:local:static`；沒看 UI；沒有 GitHub exact-head CI、瀏覽器或正式部署的證據，不能拿這份報告代證。

## 原生 checker：套用前 vs 套用後（模擬）

|                       | HEAD 帳本（未套用）                                                                    | 接上十筆 ACCEPT 後                                    |
| --------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| STALE_EVIDENCE        | 10（Dashboard 6 筆＋useAppRuntime 1 筆是 warning；AsOf 3 筆有並存 finding 而 BLOCKED） | 0                                                     |
| UNOBSERVABLE_ON_NULL  | 3（AsOf，BLOCKED）                                                                     | 3（REVIEW_ACCEPTED，沿用既有精確 override）           |
| STALE_BASELINE        | 1                                                                                      | 0（update 已寫 baseline）                             |
| conservation findings | 0                                                                                      | 0                                                     |
| exitCode              | report 1                                                                               | update 0／check 0／report 0（status REVIEW_ACCEPTED） |

模擬後 `dispositionSummary.stale` 只剩 `c43f0930…`。它是 live pending 單位，位在 `src/hooks/useTrackedStocksSync.js`，這個檔 base..head 沒有改，是 main 原本就有的（#1635 審查也記過），不在本案範圍。

## 逐項核對

### A. manifest 的檔案 hash

- 十筆 manifest 共 1,369 個條目（6×171、1×295、3×16）。每個檔都用隔離 checkout 的 bytes 重算，沒有不符；沒有缺檔，也沒有 `.env*` 或 dispositions 本身。
- 和前一筆 event 相比，檔案集合完全相同：沒有新增，也沒有移除。
- 真正改變 hash 的檔只有一個：七筆 code-deleted 的 `src/lib/analysisStatus.js`。AsOf 三筆的 16 個檔 bytes 全部沒變。
- `git diff 8d758f0e2 HEAD -- src/lib/analysisStatus.js` 是空的，所以這個漂移來自 base 的 #1643，不是本 PR 造成的。
- 原生 report 套用前後都沒有 SUBJECT_MANIFEST_INCOMPLETE。也就是說，checker 自己從 `sourceClosure` 與 receipt 推出來的最低集合，manifest 都已涵蓋。

### B. oracle 與 resolutionHash

- 十筆的 `oracleHash` 三方相同：等於前一筆 event、等於草稿，也等於本次原生 `retirementOracle`。STALE 的 dependencies 裡沒有 `M1-M4-oracle` 或 `policy`。
- 十筆的 `resolutionHash` 都等於本次原生的 `6195f6da818933978a899a23f03806d4f6336eddc0788b696f6f4cc5128bfc35`，模擬後重算也是同一個值。

### C. 帳本只追加

- 每筆新 event 和前一筆相比，只有 `eventId`、`action`、`priorEvent`、`subjectManifest`、`reviewRefs`（尾端只追加本檔）、`cross_model_review` 不同。`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 都和前一筆逐字相同。
- 每筆 `priorEvent` 都等於該 censusId 目前 active 的 eventId（#1635 簽過的那筆）。
- eventId 照草稿公式 `hash(['1631-revalidation-draft', 'b095dbfd0…', priorEvent, subjectManifest])` 自己重算，十筆都相同，也都沒有和既有 95 筆 event 撞號。
- 套用後原生 `validateDispositions` 沒有丟 APPEND_ONLY_VIOLATION 或 SCHEMA_ERROR：前 95 筆和 base 逐字相同，`live`（351）、`helperEntries`、`proposals` 都沒有動。census 檔 base..head 沒有改。

### D. AsOf 三筆的 UNOBSERVABLE override

- 三筆 override 和前一筆 event 逐字相同。本次原生 finding 的 `hash({code, positions})` 分別是 `b0a5be72…`、`d3495cca…`、`2478f2f0…`，都等於各自的 `findingHash`；positions 的集合與順序也相同，而且都落在 manifest 內的 `src/lib/asOfPresentation.js`。這三個值和 #1635 簽過的相同。
- 為什麼 null 走不到這裡：退場目標是 `src/lib/asOfPresentation.js` 的 `parseAsOfMonthDay`，三個位置是 `toNullableNumber(match[1])`、`match[2]`、`match[3]`。`match` 來自 `/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/` 或 `/^(\d{4})(\d{2})(\d{2})$/`，所以三個群組一定是非空的數字字串。null、空字串、空白、false 都會在比對 regex 之前就 `return null`。把目標換回 `Number(...)` 的 mutant 因此不會改變任何輸出，機器量不到差異（UNOBSERVABLE）是正確的，不是 witness 沒寫好。
- 本 PR 新增的 consumer 是 `DailyHitRateHistory.jsx`，它把 `resolvedTradingDay: hasRows ? projection.resolvedTradingDay : null` 傳給 `AsOfLabel`。傳 null 時，`String(null || '')` 會變成空字串，在 regex 之前就回傳 null，所以不會走到這三個位置。全 src 只有 `AsOfLabel.jsx` 呼叫 `parseAsOfMonthDay`。
- 模擬後三筆都是 REVIEW_ACCEPTED（判定條件見 `scripts/check-raw-number-ratchet.mjs` 中的 `accepted`：`reviewed && !fresh.length && overridable`，而且 findingHash 與 positions 要完全相同）。沒有新增任何 override、白名單或全域豁免。

### E. 七筆 code-deleted 的刪除裁決（鐵律 17）

- 七筆的 origin owner 是 `DashboardPanel.jsx` 的 `buildWeeklyHitRateHelper`（6 筆），以及 `useAppRuntime.js` 的 `buildHeaderWorkflowCue`（1 筆）。這兩個函式名稱在 head 的整個 src 都已不存在。
- 原生 conservation：七筆都是 `strict`、`r=0`；origin owner 在 B 與 H 的 K 帳都是空的，findings 也是空的。R_H 有兩筆是 2（`5804c4be`、`cf480c27` 共用同一個 B0 operand），其餘是 1。mapping 全是 `unmapped`，所以不會觸發 CODE_DELETED_NOT_ADMISSIBLE。
- #1643 對 `analysisStatus.js` 的唯一改動是在 `ANALYSIS_STATUS` 凍結物件加 `RUNNING: 'running'`，不碰任何數字轉換。

### F. baseline 草稿與 0 增債

`.tmp/impl-1631-resume/ratchet-generated-baseline-draft-r2.json`，sha256 `95ea773aac00efa1744a077f3a80c7925ee90af87dd6abab14f54907850775ac`：

- 和本次原生 inventory（拿掉 `references`／`occurrences`）逐 byte 相同。模擬時原生 `update` 寫出的 baseline 也和草稿逐 byte 相同。
- 和 base／head 已提交的 baseline（sha256 `6569ca99…`，兩者相同）比：
  - `entries` 569 列逐列相同。沒有任何 key 新增、缺少、放寬或收緊；`total` 627、`families`（C 351／D 230／other 46）、`perFile` 也都相同。原生 `delta.newSites` 是空的。
  - `fileCoverage` 只有兩種變化。一是新增三個零債檔：`DailyConnectedPanel.jsx`、`DailyHitRateHistory.jsx`、`useDailyHitRateHistory.js`。二是 8 個本 PR 改過的檔，只換了 sourceHash：reports 下 7 檔加上 `src/lib/dailyReportComposer.js`。沒有移除任何 coverage。

### G. 反證：簽字不是空轉

兩次都在 baseline 已更新、只換帳本的情況下跑原生 check（CI=1）：

| 反證                                                       | check exit | 原生 violation                                               |
| ---------------------------------------------------------- | ---------- | ------------------------------------------------------------ |
| 同家族簽字：十筆 `reviewerModel` 改成 `gpt-6.1-sol`        | 1          | REVIEW_REQUIRED BLOCKED ×10、UNOBSERVABLE_ON_NULL BLOCKED ×3 |
| 竄改 hash：第一筆 code-deleted 的 `files[0].hash` 換成假值 | 1          | STALE_EVIDENCE BLOCKED ×1、REVIEW_REQUIRED BLOCKED ×1        |

- 第一條證明：只要簽字方和實作方同家族，checker 就不承認這份 review，AsOf 的 override 也隨之失效。
- 第二條證明：簽字綁的是整個 manifest 的 hash，任何一個檔案 hash 被改，簽字就失效。

### H. 有限模型以外（N1）的抽查

- 原生 checker 只驗有限 AST 帳本，不證明所有 null→0 路徑都已消除（canonical decision FIX2 N1）。所以我另外抽查了 base..head 在 src 新增的程式行。
- 命中率都從布林陣列的計數算出來（`Math.round(hitCount / hits.length * 100)`）。沒有 assessments 的那天，走既有的 `parseHitRate`，拿不到就是 null。平均只取 `rate !== null` 的列。`scoredCount` 是 0 的時候寫成 null。顯示端遇到 null 印「無法評分」，不會印 0%。
- `Math.max(0, maxBack ?? 0)` 是回溯的天數上限：日期解析不了的時候只查最後一個交易日，結果是少找到資料，不會捏造數字給使用者。
- 這是抽查，不是 producer→consumer 的完整審核。

## 十筆 exact hash 裁決

| censusId                                                         | kind              | manifest 檔數 | priorEvent                                                       | eventId（自己重算）                                              | subjectManifestHash（自己重算）                                  | oracleHash 前 16 碼 | 裁決                                           |
| ---------------------------------------------------------------- | ----------------- | ------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------- | ---------------------------------------------- |
| 9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828 | migrated-nullable | 16            | 20b7e6673055d4107b4d4881841884c1a36d44642c17872b790d033c54ad3f81 | 3e5d80a7a0a065f1330e13dee9ffe5f59bd967bae0a0f4977d104c16254be3a6 | 77196424cb3e9ebe18639f6466a9b7f776cc3d1fbe22a3aa26b2ee21d8794d8a | 60884523a24f4aea    | ACCEPT（沿用原 UNOBSERVABLE_ON_NULL override） |
| a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd | migrated-nullable | 16            | 4f9c5fab3c4edcd817206d8c1f042c2c8184f7644fa6801cabaa5e2e72c1ac21 | aab4545222d30cb39d829afb779207ac35baca66bec6c77d616e26671d416b84 | 9410bd369ed390030fdcce3003d29094589489ad76fc9b7f48c7780711a22db5 | 18b948f930947937    | ACCEPT（沿用原 UNOBSERVABLE_ON_NULL override） |
| b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6 | migrated-nullable | 16            | 9ecbf0d5f99f6053f707f09221b5e20ceb7b15abb570fed174ef926097a086f8 | f3f3296f9949d500f966820150b14b77cd8984a87e091e7734cf6c4d67d8e3e2 | 01d2ab04b1cad45d927ad9c763a06e071b94550c864b637146dd74ca35fc1925 | 46523528a1d6121e    | ACCEPT（沿用原 UNOBSERVABLE_ON_NULL override） |
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | code-deleted      | 171           | c22f95bc9ab3b719cf05393c02dfe25454dfd0bee94939fed13f410c7214ab3c | 0363f48c46da545182e023a66954846e25d946dc1d1ca16276a1f9bee18f189c | bc39926ec04559bc7bd3c9a5658434119dc32874df88f3f453f51d2dab7a31fa | 8b20a64d28f1eece    | ACCEPT（刪除裁決）                             |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | code-deleted      | 171           | dd88946fd07bdb1aeb33dfbec1f7dc3fc83617ec140fbafe950afaba0ddc7288 | dca50bd3024d43d110d870b3ca075677420c05cbf94cb69db78224d6d8f92c63 | 5782c5c40a21435e69cbc1a74e071b8b5a24cd91174d6b73a4e116adfc82cfd1 | 01830e9129fe5983    | ACCEPT（刪除裁決）                             |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | code-deleted      | 171           | 640ecac58ed84f6eb2591ca796ae74f41eba635639347639e8a944f8c787e0d3 | 0b9dfc402e342bb8335a53f10585c3b36b4ea85f0d978bc6ec203cefd72dc3d7 | cb3641284b586bb4a686c98ef9bfddb3e395c441d85b3cafff6c6ca6dd63ecff | 376855238c2dc1a7    | ACCEPT（刪除裁決）                             |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | code-deleted      | 171           | 39e9f00c71ce1c5f5cf7345c6d25d908cad8e8ea464e6e1ed5e28165c038b9dc | a119846b6b86b4b0d5100d3e1da34e1a127b6caaa3c0286e50cb1b2359723056 | 67b5852256e7770bc1bffc9d677febf29a2a8911552d70b7c495c1024c764722 | 5616c32859c68e9f    | ACCEPT（刪除裁決）                             |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | code-deleted      | 171           | 499601e54533544cf25ef6f24e04c3c1ff33f049da5925757257e31ecccaa6c3 | 90f89493a85c8578f4cfb6d02e8dd9a585cf377c54301b6c589a39512053a7f1 | a202d12c04ae268f432914fe2c8c5f5af661c620cc4ba5389d9c42e9be4d96aa | a4d7cc020980b437    | ACCEPT（刪除裁決）                             |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | code-deleted      | 171           | 2c0dedd1ac314d1c358ad98bb863202b9e65332e7542dcad32da909ce0cfe97b | 713b84bd6c9c783d4402a674ec151fc61c2fc073a5c5237e28000263e81c7062 | 773310b5d1236c4215a04e95dd8053bd6f0390b6fe87e789553998103c25cac3 | 1a36af65814eaa69    | ACCEPT（刪除裁決）                             |
| 7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6 | code-deleted      | 295           | b7b7d0aa64122d4a8d9702847fdea8fced0637253cb12d7490c3af3171c9b73d | 816f9221a466259dcba80ff52280ad92653753b07bfeee05e525bfcdfd05a6e4 | 96546f396dbf5ce49383981ff6b6245c26f8401582ca28482105fc8786c18299 | a8595373de1201ec    | ACCEPT（刪除裁決）                             |

- 這份簽字只綁上面這些 exact hash。manifest 內任何一個檔案的 bytes、resolution-map 或 oracle 有變動，對應那筆就要重新 prepare、重新簽字。新增或刪除任何 src 檔都會改 resolution-map，所以會讓十筆一起失效。
- 回填 `cross_model_review` 時照批准 artifact 原樣：`reviewerModel` `claude-opus-5-5`、`implementerModel` `Codex`、`verdict` `ACCEPT`、`subjectManifestHash` 照表、`evidenceRef` 本檔。

## 主責套用後，我要讀回的值

套用後，下列各項只要有一項不符，這份核准就不成立：

- `config/raw-number-ratchet-dispositions.json`：前 95 筆和 b095dbfd0 相同，後 10 筆和批准 artifact 的 events 逐字相同、順序相同（events hash `a0fcda3a398f88b0b0ee793b9f18b7feb29499b0ad4392a97351b2f2b855c0f8`）。如果用 `JSON.stringify(v,null,2)+"\n"` 序列化，整檔 sha256 應為 `d59708d9735d4744e59205977cdf022f4ea1755211fd578f360335366aa0f350`。
- `config/raw-number-ratchet-baseline.json` sha256 `95ea773aac00efa1744a077f3a80c7925ee90af87dd6abab14f54907850775ac`，而且是原生 `update:raw-number-ratchet` 寫出來的。
- 套用的 commit 不能動到任何 manifest 內的檔，也不能新增或刪除 src 檔；否則 resolution-map 或 file hash 會變，簽字跟著失效。這兩個 config 檔與本檔以外的產品改動，都要先重跑 prepare 再送審。
- 主責的原生 `check:raw-number-ratchet`（帶 base）要在最終 head 上 exit 0，並附收據。

## 界線

- 沒讀任何 `.env*`；搜尋都排除 `':!.env*' ':!**/.env*'`。開工清單第 3 步有做：本 repo 的 `agent-bridge-standalone/data/tasks.json` 不存在（等於空佇列）；P2 的 `jcv-agent-bridge/agent-bridge-standalone/data/tasks.json` 內容是 `{}`。
- 沒動 runner、queue-head、safety journal、VM、正式機、merge-backlog；沒 fetch 主 checkout；沒 force push、沒設 STATIC_SLOTS；沒有 commit／push。所有原生 run 都走 `with-static-slot.sh`，開跑時 load 介於 2.7 和 5.3 之間。
- 在 impl-1631 只寫了本檔與 `.tmp/impl-1631-resume/claude-ratchet/` 下的收據。managed config、產品與測試都沒有碰。隔離 checkout 的帳本已用 `git checkout` 還原；baseline 與 evidenceRef stub 保留模擬時的狀態，那棵樹不會被合併。
- 原生 checker 驗的是有限 AST 帳本與綁定證據，不證明任意 JavaScript 寫法的 null→0 路徑都已消除（見 canonical decision `docs/decisions/2026-10-16-raw-number-ast-ratchet.md` FIX2 N1）。機器只驗結構與 hash，不能鑑真人身分。
- 本檔是 Claude 單方的簽字。主責須讀原文逐條回應，我不代簽 Codex。

## 追加：0fd27 review-fix 後的 baseline 原生複驗（2026-11-03）

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）；時間 2026-11-03(Tue) 03:55–04:12 CST；主機 jcv-code-dev；shared-context check PASS rev 123；不在 N1 時段。
- exact head `0fd27e658285f7f78b13a303f766cd6da9c3b61a`（作者 `AI Codex`）；PR base `8d758f0e2cf145854a57829bb0e46e1f20f6988e`。
- 方法：`native-replay`（CI=1、明確 base）＋`independent-hash-recompute`＋`negative-control`＋`native-base-control`。隔離 checkout `/home/chenkuichen/app/test.worktrees/review-1631-ratchet-fix`（detached 0fd27，`node_modules` symlink 到 impl-1631）。每個原生指令開跑前都等 load < 6，並經 `with-static-slot.sh`。依賴 freeze `npm ls --all --json` exit 0，sha256 `5927e60d093536fc5436a13c6c968bc0e4a6b6bdfb805263f46370fbac6dda44`。
- 收據根：`.tmp/impl-1631-resume/claude-baseline-fix/`（`approval.md`、`run-log.txt`、`baseline-field-diff.json`、`native-report-pre.json.gz`）。

### 原生結果

- `--report`（0fd27 原樣）exit 1：只有 `STALE_BASELINE` 一個擋件；AsOf 三筆 `UNOBSERVABLE_ON_NULL` 都是 `REVIEW_ACCEPTED`。report stdout sha256 `0ccf25c56623c30362c1621c8b2c8a9cb03429fd1a6432fc5fa3716503867c97`。
- `--update` exit 0：只寫 baseline，帳本不變。
- check exit 0：`REVIEW_ACCEPTED 627 debt; C=351`。
- 反證：把候選裡一個 sourceHash 改回舊值，check exit 1 `STALE_BASELINE`。跑完已放回候選原 bytes。

### 為什麼只需要刷新 coverage hash

- 0fd27 只改了 6 個受管 src 檔的內容，沒有新增或刪除檔，也沒有 import 變動。原生 `resolutionHash` 仍是 `6195f6da818933978a899a23f03806d4f6336eddc0788b696f6f4cc5128bfc35`，與十筆 event 相同。
- 十筆 manifest 共 1,369 條，用 0fd27 bytes 重算 sha256，0 不符。0fd27 改的 12 個檔都不在任何 manifest 或 target／contract／witness refs 裡。
- 十筆原生 `oracleHash` 等於帳本；K 守恆 findings 0；`delta.newSites` 空；AsOf 三筆 findingHash 重算後等於既有 override。
- 原生 prepare 在 0fd27 只要求 `c43f0930…`（`src/hooks/useTrackedStocksSync.js` 的 live pending 單位）。同一指令在 base 8d758f0e2 也要求它，而且那個檔 base..0fd27 沒有變。這是 main 既有狀態，不是 #1631 造成，不需要新增 event。

### 候選 baseline 與批准

- 候選：`.tmp/impl-1631-resume/claude-baseline-fix/approved-baseline.json`，由原生 `--update` 寫出、原 bytes 複製，sha256 `48be7eb2ba01ddff31700827fcf47753eecd9035f81dc734ebbfcaea1f1bd0f6`。
- 和 0fd27 已提交 baseline（`95ea773a…`）相比，只有 6 個 fileCoverage sourceHash 不同：`DailyPartialState.jsx`、`DailyReadyMetaDisclosure.jsx`、`DailyReadyState.jsx`、`DailyReportStateRouter.jsx`、`DailyWaitingState.jsx`、`useDailyHitRateHistory.js`，新值都等於檔案原 bytes 的 sha256。`entries` 569 列逐列相同，`total` 627、`families`（C 351／D 230／other 46）、`perFile`、`fileCount` 139 也都相同。fileCoverage 446 檔沒有增減。
- 帳本仍是 sha256 `d59708d9735d4744e59205977cdf022f4ea1755211fd578f360335366aa0f350`。沒有新增 event、override、allowance，oracle 也沒有減弱。
- **明文批准：ACCEPT。** 批准範圍只限把 `config/raw-number-ratchet-baseline.json` 換成上面這份 sha256 `48be7eb2…` 的 bytes。套用 commit 若另外改到 src，就要重跑原生 check／update 再送審。主責在最終 head 上跑原生 `check:raw-number-ratchet`（帶 base）要 exit 0，並附收據。
- 我沒有在 impl-1631 套用這份 baseline，也沒有 commit、push；沒看 UI；沒有 GitHub exact-head CI 或部署證據。本節是 Claude 單方簽字，不代簽 Codex。

## 追加：r7 窄修（2daae004c）後的 baseline 原生複驗（2026-11-07）

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）；時間 2026-11-07(Sat) 22:45–23:05 CST；主機 jcv-code-dev；shared-context check PASS rev 124。
- exact head `2daae004c18ac0f0b4f837fbabeac65924c0ff67`（538f78323、d6c409498、2daae004c 作者都是 `AI Codex`）；PR base `f4750f4d724b2f6435faf8fc70a99e7185faee23`。
- 方法：`native-replay`（CI=1、明確 base）＋`independent-hash-recompute`＋`negative-control`＋`static-diff`。隔離樹是 `git clone --shared` 到 `/tmp/review-1631-r7-eb1tfA/tree`（detached 2daae004c，`node_modules` symlink 到 impl-1631），用完已刪。每個原生指令都經 `with-static-slot.sh`，開跑時 load 9.7–11.4。依賴 freeze `npm ls --all --json` exit 0，sha256 `5927e60d093536fc5436a13c6c968bc0e4a6b6bdfb805263f46370fbac6dda44`（與上輪相同）。
- 收據根：`.tmp/impl-1631-resume/claude-baseline-fix-r7/`（`approval.md`、`run-log.txt`、`baseline-field-diff.json`、`manifest-recompute.json`、`override-oracle-check.json`、`native-report-pre.json.gz`）。

### 原生結果

- `--report`（2daae004c 原樣）exit 1：只有 `STALE_BASELINE` 一個擋件；AsOf 三筆 `UNOBSERVABLE_ON_NULL` 都是 `REVIEW_ACCEPTED`。report stdout sha256 `2346ccabecedbd9a735e74b232e879a18361b53265a89c73bbbccb88ef15ed97`。
- `--update` exit 0：只寫 baseline，帳本不變。
- check exit 0：`REVIEW_ACCEPTED 627 debt; C=351`。
- 反證：把候選裡 `DailyReportStateRouter.jsx` 的 sourceHash 改回舊值，check exit 1 `STALE_BASELINE`。跑完已放回候選原 bytes。

### 為什麼只需要刷新 coverage hash

- 相對上輪批准點 `f1a696f9f`，src 只改 `DailyConnectedPanel.jsx`、`DailyReportStateRouter.jsx` 兩檔內容；沒有新增或刪除檔，import 來源沒有增刪（Router 只從 `'react'` 多取 `useRef`）。`config/`、`scripts/`、`package*.json`、canonical decision、ratchet fixtures 都沒動。原生 `resolutionHash` 仍是 `6195f6da818933978a899a23f03806d4f6336eddc0788b696f6f4cc5128bfc35`，與 10 筆 active event 相同。
- 10 筆 active event 的 manifest 用 2daae004c bytes 重算，0 不符；這輪改到的 9 個檔都不在任何 manifest 或 target／contract／witness／review refs 裡。
- 10 筆原生 `oracleHash` 以 censusId 對上帳本，全相同；K findings 0；`delta.newSites` 空；AsOf 三筆 `hash({code, positions})` 重算後等於既有 override `findingHash`。
- 兩個改動檔在舊 baseline 就是零債，新 head 的原生 inventory 對它們仍是 0 列。人工讀 diff：N1 只加布林 ref 與 effect，N3 只刪 `key: portfolioId` 與它的來源變數，沒有數值轉型寫法。
- `dispositionSummary.stale` 只有 `c43f0930…`（`src/hooks/useTrackedStocksSync.js` 的 live pending 單位，不在任何 event）。這個檔 base..head 沒變，上輪也出現同一筆，是 main 既有狀態，不需要新增 event。

### 候選 baseline 與批准

- 候選：`.tmp/impl-1631-resume/claude-baseline-fix-r7/approved-baseline.json`，由原生 `--update` 寫出、原 bytes 複製，sha256 `6063b623835d89b05444f92b6c7cca5b835e3010e19e096838c00ce351bf894e`。與作者草稿 `.tmp/impl-1631-resume/r7/final/baseline-draft.json` 逐 byte 相同。
- 和 2daae004c 已提交 baseline（`48be7eb2…`）相比，只有 2 個 fileCoverage sourceHash 不同：`DailyConnectedPanel.jsx` → `6d688fe4050dee46377639d75a883b73f88ff31fb05db2ca4eb892dc3a25bf9f`、`DailyReportStateRouter.jsx` → `55be242e85f0f478b7f4499f3f674eb573613507c1529896cff5fd5e952f0bd9`，新值都等於檔案原 bytes 的 sha256。`entries` 569 列逐列相同，`total` 627、`families`（C 351／D 230／other 46）、`perFile`、`fileCount` 139 也都相同；fileCoverage 446 檔沒有增減。
- 帳本仍是 sha256 `d59708d9735d4744e59205977cdf022f4ea1755211fd578f360335366aa0f350`。沒有新增 event、override、allowance，oracle 也沒有減弱。
- **明文批准：ACCEPT。** 批准範圍只限把 `config/raw-number-ratchet-baseline.json` 換成上面這份 sha256 `6063b623…` 的 bytes。套用 commit 若另外改到 src，就要重跑原生 check／update 再送審。主責在最終 head 上跑原生 `check:raw-number-ratchet`（帶 base）要 exit 0，並附收據。
- 我沒有在 impl-1631 套用這份 baseline，也沒有 commit、push；沒看 UI；沒跑完整 static；沒有 GitHub exact-head CI 或部署證據。本節是 Claude 單方簽字，不代簽 Codex。

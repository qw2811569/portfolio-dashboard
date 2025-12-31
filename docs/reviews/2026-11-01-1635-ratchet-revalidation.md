# #1635 raw-number ratchet revalidation · 獨立 Claude 審查

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic）。實作方：Codex GPT（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-11-02(Mon) 01:49–02:20 CST；主機 jcv-code-dev（開發機）；shared-context check PASS rev 121。
- 審查對象：exact head `531042f820f3ddd433cb763b96717ed1faf80c46`；PR base `58c2c324e345df384944fcd73e07c70ceeed4ef1`。production bytes 定案在 `47d852747e99165bba4a9961064141e4c1adb6fb`，47d..531042f 只新增 `tests/lib/holdingCompletion.referenceDisplay.test.jsx` 兩條測試（0 行刪除）。
- 草稿：`.tmp/impl-1635-tests/revalidation-draft.json`（sha256 `3622d80dbde50ff675bae13eb191b1170a65807de3fed14c71bdbc32729c8c35`，`DRAFT_NOT_APPROVED_NOT_APPLIED`）。
- 批准 artifact：`.tmp/impl-1635-tests/revalidation-approved.json`（sha256 `7a984214cfdd20cc6456bb06c96c6dcd715a2fe82483e5bf1e3b30450772eb1f`）。和草稿相比，每筆 event 只改 `cross_model_review`；另加 `status` 與 `approval` 兩個頂層欄位。
- 收據根：`.tmp/impl-1635-tests/claude-mutation-r3/`。source 審查全文（分數、逐條回簽、mutation 收據）在 `.tmp/impl-1635-tests/claude-review.md`。

## 結論

十筆 subject 全部 **ACCEPT**。原生 checker 在我自己的隔離 checkout 重跑，結果和草稿一致：十筆都只是證據檔的 bytes 或 resolution-map 改變，M1–M4 oracle 沒有變，K 守恆沒有 finding，也沒有新增或放寬任何債務額度。把這十筆 ACCEPT 事件接上帳本後，原生 `update` 與 `check` 都 exit 0；`update` 產生的 baseline 和作者草稿逐 byte 相同。

source 本身本輪也 ACCEPT（correctness 10／regression-safety 10／coverage 10）：R2 唯一的扣分是 F4b、F5b 兩行防線沒有 repo 測試，現在兩條新測試各自會讓對應的 mutant 變紅。

## Methodology

方法標記：`static-diff` + `native-replay`（本機、CI=1、base 58c2c324e）+ `native-apply-simulation` + `independent-hash-recompute` + `local-exact-head-vitest`。

1. 隔離 checkout：`/home/chenkuichen/app/test.worktrees/review-1635-mutants-r3`，detached 在 531042f，`node_modules` 指向 impl-1635 的實體目錄。依賴 freeze 由我在 impl-1635 實體目錄重產：`npm ls --all --json` exit 0，輸出和 `.tmp/impl-1635/npm-ls-all.json` 逐 byte 相同（sha256 `5927e60d093536fc5436a13c6c968bc0e4a6b6bdfb805263f46370fbac6dda44`）。Node v24.13.1。
2. 原生 report（帳本還沒套新事件）：
   - 指令：`bash scripts/with-static-slot.sh env CI=1 node .tmp/impl-1635-tests/claude-mutation-r3/native-ratchet.mjs <isolated> report <out>`。`native-ratchet.mjs` 直接呼叫 `scripts/check-raw-number-ratchet.mjs` 的 `evaluate()`，沒有讀作者的 `ratchet-current-input-r2.json`。
   - 結果：exitCode 1、status FAIL，耗時 59 秒，共 15 個 violation。compact 輸出 sha256 `378805c86e83270e13d81ef33280cab52f0437da2fed7ab7fbcf4de389404e90`。
3. 獨立重算：`verify_revalidation_r3.py`（Python 自己實作 `JSON.stringify(v,null,2)+"\n"` 與 sha256，檔案 bytes 一律取 `git show 531042f:<file>`）。第一版有兩條檢查寫得太嚴而報錯，原輸出保留在 `verify-draft-v1-overstrict.json`：
   - 一條是：有其他 finding 並存的 STALE 本來就是 BLOCKED，不是 warning。
   - 另一條是：有債務的檔只改了 sourceHash，債務列完全沒變。
   - 修正後的第二版 0 個問題，輸出 `verify-draft.json`（sha256 `71a03cf2521fe00c0b61a04f4b23150c636beaa5565083dccf8df3ab1bf523dc`）。
4. 套用模擬（只在隔離 checkout）：
   - 用 `apply-sim.mjs` 把批准 artifact 的十個 event 依序接到 HEAD 帳本尾端，並在 evidenceRef 路徑放一個 stub 檔；`validReview` 只檢查這個路徑存在，內容不進任何 hash。
   - 接著跑原生 `update` 與 `check`，跑完 `git checkout` 還原，`git status` 乾淨。
   - 模擬時的帳本 sha256 `2658b87e2a22247f44efd2d054ced6067c1eafbadc4c4706244bc9e2ed7fb442`，產生的 baseline sha256 `c54f5b4c00ee6955d725edd28a71ea6d12051b7daf7d111c624a55abeff7e7e9`。

**這次沒做的事**：沒在 impl-1635 套用帳本或 baseline（那是主責的工作）；沒跑完整 `verify:local:static`；沒有 GitHub exact-head CI、瀏覽器重跑或正式部署的證據，不能拿這份報告代證。

## 原生 checker：套用前 vs 套用後（模擬）

|                             | HEAD 帳本（未套用）                                                                           | 接上十筆 ACCEPT 後                          |
| --------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------- |
| STALE_EVIDENCE              | 10（6 筆 Dashboard 為 historical warning；7d88b45e 與 3 筆 AsOf 因有並存 finding 而 BLOCKED） | 0                                           |
| SUBJECT_MANIFEST_INCOMPLETE | 1（7d88b45e：`FinmindFailureRows.jsx`、`completionLegacyTargets.js`）                         | 0                                           |
| UNOBSERVABLE_ON_NULL        | 3（AsOf，BLOCKED）                                                                            | 3（REVIEW_ACCEPTED，既有 override）         |
| STALE_BASELINE              | 1                                                                                             | 0（update 已寫 baseline）                   |
| conservation findings       | 0                                                                                             | 0                                           |
| exitCode                    | 1                                                                                             | update 0／check 0（status REVIEW_ACCEPTED） |

模擬後 `dispositionSummary.stale` 只剩 `c43f0930…`，位在 `src/hooks/useTrackedStocksSync.js`；這個檔 base..HEAD 沒有改，是 main 原本就有的（#1597 審查也記過），不在本案範圍。

## 逐項核對

### A. 十筆 current file hashes

- 十筆 manifest 共 1,369 個條目（6×171、1×295、3×16），每個檔都對 `git show 531042f:<file>` 重算過，沒有不符。
- 每筆都已排序、沒有重複；不含 dispositions 本身、`docs/reviews/` 或 `.env*`。
- 兩個新測試檔（`tests/lib/holdingCompletion.referenceDisplay.test.jsx`、`tests/hooks/usePortfolioPersistence.completionReferences.test.jsx`）不在任何一筆 manifest 內，所以只加測試的 531042f 不會讓 47d 時的 file hash 失效。

### B. minimum closure

- 7d88b45e 的 `requiredFiles` 是原生 checker 自己用 `sourceClosure` 與 receipt 推出來的（`scripts/check-raw-number-ratchet.mjs:508-537`），不是讀作者的清單。它在套用前只報缺兩個檔，草稿剛好補上這兩個檔，沒有多也沒有少。
- 其餘九筆沒有缺檔，manifest 檔案集合也和前一筆 event 相同。
- 套用後，十筆都沒有 SUBJECT_MANIFEST_INCOMPLETE。

### C. native oracle 與 resolutionHash

- 十筆的 `oracleHash` 都三方相同：等於前一筆 event、等於草稿、也等於本次原生 `retirementOracle`。STALE 的 dependencies 裡沒有 `M1-M4-oracle` 或 `policy`。
- 十筆的 `resolutionHash` 都等於本次原生 `30a942b32456a616fdc61541618297f3a43ab98c859c0756bd6d38235261e912`，模擬後重算也是同一個值。
- 原生報出的 stale 檔清單，和 manifest 相對前一筆真正變動的檔案逐筆相同（resolution-map 另計）：
  - Dashboard 六筆：`HoldingCompletionDetails.jsx`、`holdingCompletion.js`。
  - 7d88b45e：上面兩檔，加上 `usePortfolioDerivedData.js`、`usePortfolioPersistence.js`、`tests/lib/holdingCompletion.test.js`。
  - AsOf 三筆：只有 resolution-map。

### D. override 與 finding positions

- 三筆 AsOf 的 override 和前一筆 event 逐字相同。本次原生 finding 的 `hash({code, positions})` 分別是 `b0a5be72…`、`d3495cca…`、`2478f2f0…`，都等於各自的 `findingHash`，positions 的集合與順序也相同，而且都落在 manifest 內的 `src/lib/asOfPresentation.js`。
- 模擬後這三筆變成 REVIEW_ACCEPTED（判定條件見 `check-raw-number-ratchet.mjs:566-577` 的 `accepted`）。
- 除此之外沒有任何新 finding，也沒有新增任何 override 或全域豁免。

### E. conservation／M1–M4

- 套用前與套用後兩次原生 run，十筆的 conservation findings 都是空的。
- baseline entries 和 base 逐列相同：569 列，沒有新增 key、缺少 key、放寬或收緊的 multiplicity；`total`、`families`、`perFile` 也相同。所以 K 帳沒有任何增長或轉移。
- 七筆 code-deleted 的 mapping 都是 `unmapped`。

### F. 帳本只追加

模擬後的帳本：

- 前 85 筆 event 和 HEAD 逐字相同，新增 10 筆，`action` 全是 `revalidate`。
- 每筆 `priorEvent` 都是該 censusId 目前 active 的 event，也就是 #1597 簽過的那筆。
- `version`、`policyVersion`、`live`（351）、`helperEntries`、`proposals` 都和 HEAD 相同。`config/raw-number-c-census.json` base..HEAD 沒有改。
- 每筆新 event 和前一筆相比，只有 `eventId`、`action`、`priorEvent`、`subjectManifest`、`reviewRefs`（尾端只追加本檔）、`cross_model_review` 不同。

### G. 7d88b45e 的 witness 改動沒有放寬

- `tests/lib/holdingCompletion.test.js` 在本 PR 改了 18 行，全部都在 `#881 attributes financial failures…` 這一條：函式從 `readCompletionFinancialError` 改名成 `readCompletionFinancialErrors`，回傳值從單一錯誤改成逐 dataset 的錯誤表。
  - 「沒有錯誤」的期望從 `toBeNull()` 改成 `toEqual({})`。
  - 「有錯誤」的期望從 `toEqual(timeout)` 改成 `toEqual({ revenue: timeout })`，期望值反而更具體。
- #1597 簽字時引用的那條斷言（`tests/lib/holdingCompletion.test.js:49-52`）逐字沒變：`history=null` 時 count=0、unknown=1、status 是「補齊狀態尚未確認。」、cue 是 null。

### H. baseline 草稿（待 apply，不等於 static 0）

`.tmp/impl-1635/ratchet-generated-baseline-draft-r2.json`，sha256 `c54f5b4c00ee6955d725edd28a71ea6d12051b7daf7d111c624a55abeff7e7e9`：

- 和本次原生 inventory 比，`entries`、`fileCoverage`、`total`、`fileCount`、`families`、`perFile`、`scope`、`version`、`policyVersion` 全部相同。模擬時原生 `update` 寫出的 baseline 也和草稿逐 byte 相同。
- 和 base baseline（sha256 `348804121d02eda67729055b4930f70a34a0da85b288b8c9d0e46cedc284cfc7`）比：
  - `entries` 逐列相同，沒有任何 key 或 multiplicity 變寬、變窄、新增或缺少。
  - `fileCoverage` 只有兩種變化。一是新增零債檔 `src/lib/completionLegacyTargets.js`。二是 4 檔的 sourceHash 改變：`HoldingCompletionDetails.jsx`、`usePortfolioDerivedData.js`、`usePortfolioPersistence.js`、`holdingCompletion.js`。
  - 這 4 檔裡只有 `usePortfolioDerivedData.js` 有債務列，它的債務列逐字沒變，只是 sourceHash 換了。
  - 沒有移除任何 coverage。新增與變動的 sourceHash 都等於 531042f 的 bytes。

## 十筆 exact hash 裁決

| censusId                                                         | kind              | manifest 檔數 | priorEvent                                                       | eventId（自己重算）                                              | subjectManifestHash（自己重算）                                  | 裁決                                             |
| ---------------------------------------------------------------- | ----------------- | ------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------ |
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | code-deleted      | 171           | 1960136321e2c14832ba98b5db189cb27d945438b135bdc6d232424dab54325a | c22f95bc9ab3b719cf05393c02dfe25454dfd0bee94939fed13f410c7214ab3c | b7457067b8874c01345c554007e395a3529b373b72abf3b9629ef49515950b6f | ACCEPT                                           |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | code-deleted      | 171           | f1c34f4fa7844e422710fcbbbcf512b8722882c216d79b3782359377c714ab11 | dd88946fd07bdb1aeb33dfbec1f7dc3fc83617ec140fbafe950afaba0ddc7288 | 38ad762c8b0b1fd038055159cbb1d4bb35c7787dbef869533f74fdde3cf8ddb9 | ACCEPT                                           |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | code-deleted      | 171           | c8cac0faebc606781a10d15deb4c752824ee81ee2e2b2d5f89360b95bbc57061 | 640ecac58ed84f6eb2591ca796ae74f41eba635639347639e8a944f8c787e0d3 | 1eb5db9527745a29b785829dc7265865596e860a37dadd939638571ba7d0624a | ACCEPT                                           |
| 7d88b45eeacf7a23646223cf8b88b76d2e785e444d3cfa746b05070fea497aa6 | code-deleted      | 295           | 6b1d6b0a7489c8e96726170e6638a710514a9ebf706c01b1556deb2aec46dca7 | b7b7d0aa64122d4a8d9702847fdea8fced0637253cb12d7490c3af3171c9b73d | 1f80c86ef40550e7d89cf05e14e5a05df62c656df855d3dc096fc2e245c45544 | ACCEPT（code-deleted 刪除裁決；manifest 補兩檔） |
| 9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828 | migrated-nullable | 16            | c3d7b1cb4589a7908993f7a3c9985fb2584cb7afa42774372841613ab724552e | 20b7e6673055d4107b4d4881841884c1a36d44642c17872b790d033c54ad3f81 | dbc71bf16b16ea378018d8c4cd52c4d34f46a04390898243da74c17a711d2dd3 | ACCEPT（含原 UNOBSERVABLE_ON_NULL override）     |
| a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd | migrated-nullable | 16            | fd0545e87f6f06b8373fe8589ed34d150232e67899506f276e07ce721910bc25 | 4f9c5fab3c4edcd817206d8c1f042c2c8184f7644fa6801cabaa5e2e72c1ac21 | 378072fd012bd2f36db21255d839e3671d3fcbff84b10919b4fee3a9972e5d3a | ACCEPT（含原 UNOBSERVABLE_ON_NULL override）     |
| b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6 | migrated-nullable | 16            | 651492ac12fd44fdf02b6aa6a1f8e5f09a7b5448c0f7a75fab43d65fab398257 | 9ecbf0d5f99f6053f707f09221b5e20ceb7b15abb570fed174ef926097a086f8 | 0ebe69bbe44bcd0abd0c3bb0cd8104201f3a6cb2e4437479e4eb02e6ae9f9cc4 | ACCEPT（含原 UNOBSERVABLE_ON_NULL override）     |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | code-deleted      | 171           | 7c1e75bb54c8ab8149dcaeeab336fdb8bc2372a35c4db61f3aa72fde5ce23225 | 39e9f00c71ce1c5f5cf7345c6d25d908cad8e8ea464e6e1ed5e28165c038b9dc | a28b0b08ca5a9cd91f884686408bdddc1585a359ad9fad024f659f043da79325 | ACCEPT                                           |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | code-deleted      | 171           | 3914c16fcd8f11fbf3729ab840ca758c08bca116421d908727a6e250e180c27f | 499601e54533544cf25ef6f24e04c3c1ff33f049da5925757257e31ecccaa6c3 | f13f552c1b7b6ede2586d21fac39d6631d035088fbc384b7167bc8e2b3e0ea2c | ACCEPT                                           |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | code-deleted      | 171           | 85cc8a98d093f885abaa80c6093839fc7f8f5b7645d789dcef0e465ce89f42fa | 2c0dedd1ac314d1c358ad98bb863202b9e65332e7542dcad32da909ce0cfe97b | cb5ec667ca49f462792ba2679be0ac4d99ccb077dd7879059a4a356a83d3410e | ACCEPT                                           |

- eventId 用的公式是 `hash(['1635-revalidation-draft', '531042f…', priorEvent, subjectManifest])`，十筆都和草稿相同，也都不和既有 event 撞號。
- 這份簽字只綁上面這些 exact hash：manifest 內任何一個檔案的 bytes、resolution-map 或 oracle 有變動，對應那筆就要重新 prepare、重新簽字。
- 回填 `cross_model_review` 時照批准 artifact 原樣：`reviewerModel` `claude-opus-5-5`、`implementerModel` `Codex GPT`、`verdict` `ACCEPT`、`evidenceRef` 本檔。

## 主責套用後，第二階段我會讀回的值

套用後，我會對最終 head 讀回下列各項。只要有一項不符，就不完成核准：

- `config/raw-number-ratchet-dispositions.json`：前 85 筆和 HEAD 相同，後 10 筆和批准 artifact 的 events 逐字相同（events hash `d9f9c66512aa87934400f354963679b8e39c4ff60220f98e1186fdf70a0cc057`）。如果主責的 resolver 用 `JSON.stringify(v,null,2)+"\n"` 序列化，整檔 sha256 應為 `2658b87e2a22247f44efd2d054ced6067c1eafbadc4c4706244bc9e2ed7fb442`。
- `config/raw-number-ratchet-baseline.json` sha256 `c54f5b4c00ee6955d725edd28a71ea6d12051b7daf7d111c624a55abeff7e7e9`，並由原生 update CLI 產生。
- 除了這兩個 config 檔與本檔之外，最終 head 相對 531042f 沒有其他改動。主責的相關 tests、mutation 與完整 `verify:local:static` 都要有 exit 0 收據。

## 界線

- 沒讀任何 `.env*`；搜尋都排除 `':!.env*' ':!**/.env*'`；略過開工清單第 3 步。
- 沒動 runner、queue-head、safety journal、VM、正式機、merge-backlog；沒 fetch 主 checkout；沒有 commit／push。
- 在 impl-1635 只寫了本檔與 `.tmp/impl-1635-tests/` 下的收據；managed config 與 baseline 都沒有碰。
- 原生 checker 驗的是有限 AST 帳本與綁定證據，不證明任意 JavaScript 寫法的 null→0 路徑都已消除（見 canonical decision `docs/decisions/2026-10-16-raw-number-ast-ratchet.md` FIX2 N1）。機器只驗結構與 hash，不能鑑真人身分。
- 本檔是 Claude 單方的簽字。主責須讀原文逐條回應，我不代簽主責。

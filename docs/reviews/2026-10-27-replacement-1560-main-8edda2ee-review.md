# round2-1560 Stage1：9 個新 subject 窄審（Claude）

- 審核方：Claude Code，實際模型 `claude-opus-5-5`（Opus 5.5，1M context；Anthropic 家族）
- 實作方：依 brief 為主責（Codex GPT）；我從檔案無法鑑別實作者身分
- 審核時間：2026-10-27(Tue) 12:17 +0800；host `jcv-code-dev`，physical cwd `/home/chenkuichen/app/test`；shared-context check PASS rev 103
- 執行根：`/home/chenkuichen/app/test.worktrees/shepherd-pr-1560-main-8edda2ee-20261027`，HEAD＝main `8edda2eec467594e3d3bbce8d76cfdf6d9f47de3`；候選全在工作樹（未 commit）
- 來源：#1564 head `3c918afb37954754f2e06609d5df7b58698bf974`，oldBase `cfda883796180882856e52a95ec34d113840e01d`（oldBase 是 head 的 ancestor，中間只有 3c918afb 一顆）
- methodology：`local-exec`。`CI=1 node scripts/check-raw-number-ratchet.mjs --report --base 8edda2ee…`（report 模式只寫 stdout，輸出放我的 scratch）；用 repo 自己的 `hash`／`reader`／`sourceClosure`／`universe` 獨立重算 subject hash、檔案新鮮度、witness closure、main↔工作樹全域 resolution 差；`node scripts/check-global-tap-target-inventory.mjs`（不帶 --write）。**沒有**跑完整 static、browser、prepush、exact-head GitHub CI（brief 指定由 Codex 另驗）。
- 不寫檔證明：我所有動作前後 `git status --short` 不變；dispositions `9be01d3a…`、baseline `21e03de7…`、tap `69b14a96…` 前後 sha256 不變。
- 審查當下 bytes：dispositions `9be01d3ad8c4909394d35d2659ca0b3a758ad354136fad03f116026c2dd0721a`；三份 AsOf receipt `bc92a3cb…`／`ad997da1…`／`e75bc0ed…`；original-net.patch `c8fc93e2…`；revalidation-subjects.json `43314380…`。

## 結論

**全部 ACCEPT；整體 correctness 10／regression-safety 10／coverage 10。** 9 筆逐一：

| #   | censusId                                                           | kind              | eventId                                                            | priorEvent（main 同 census 最新） | **subjectManifestHash**                                            | 裁決   | C／R／Cov  |
| --- | ------------------------------------------------------------------ | ----------------- | ------------------------------------------------------------------ | --------------------------------- | ------------------------------------------------------------------ | ------ | ---------- |
| 24  | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | migrated-nullable | `d8452c2d6df0c0f2e93f0c662b3ec8e536a5b3d449855561abea0001aecb4abd` | `3611964977dc…`                   | `9ed7cc4b60e4e8e228e11443fc11094732db7d8de0b0fc74e13cd85d72eba001` | ACCEPT | 10／10／10 |
| 25  | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | migrated-nullable | `e4c131ed5dc1f4d86f89f679a794dc8935e4fbb31a9d4f223e2fc386927aed70` | `121d7db2c7e5…`                   | `bff9b9abcbc4ba5971b8c79a3d9486d0d192d52c81038ec27a4de7f053708926` | ACCEPT | 10／10／10 |
| 26  | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | migrated-nullable | `6c4b0c7e8641919aacfbb9eb703fd7c3572c86a6e947d76ee179f922cb607ad3` | `d4307e798b30…`                   | `6cecc7dc58bfe6410331000dafe2b1235eef6f8d698348d72367cea3585dccb4` | ACCEPT | 10／10／10 |
| 27  | `438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19` | code-deleted      | `e866aa7c3e7f7849ca004ba3496968eba43aa0dd1cd58b85270401b0d175ec46` | `7f37a035cdbb…`                   | `f66ce7086a0e351e2888cc9e56b36bd7629f066a298be27c465ab3a44d890fb5` | ACCEPT | 10／10／10 |
| 28  | `5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582` | code-deleted      | `8faec799499a0cec798732467c57efc33522b9a4b621ab18ee4775089db9216c` | `dca4126f446f…`                   | `f8c40ab783a88427ac9cf4f5637e0a3f68dbee856fcabc9f69a890c15f9e09ae` | ACCEPT | 10／10／10 |
| 29  | `711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0` | code-deleted      | `82137978d4ad483a065536309f8e5d020532fdce86423c2017c5b053e2738b9f` | `6f0d26aee9ea…`                   | `6fec7848e1c7bb3e42aab4f74bbb6bcfa88c89793a858e1a4f5963a7749afe09` | ACCEPT | 10／10／10 |
| 30  | `cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0` | code-deleted      | `cc73a08f5e1537eb7dd3ed238d370476d49d5e1d9d2ab9726c9d14cb75a43170` | `9786c3d90a13…`                   | `62706141cef4c681a9f5645eaa2593b5eeddd5b988dd7363b9e836ad5a672e23` | ACCEPT | 10／10／10 |
| 31  | `d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca` | code-deleted      | `4537c8cc6b4ec28f85d76da941b4faa27b655680f39ab6937322c9a9f32068e3` | `bc4555398a04…`                   | `f16fec1dbfa9818ea1dc647b5e385e88a1aa1d8c180ea6cbf65d42cd959698b7` | ACCEPT | 10／10／10 |
| 32  | `fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7` | code-deleted      | `cdc14973599494af9d266fbb1ec4b9faf1c4c0e9c369d17bad40600ad3b3f7f9` | `22f0a8d89956…`                   | `c16bc5789047af4b84f33b1ba2bb6f7e39aed490e258d55f2ae56ed903a3014a` | ACCEPT | 10／10／10 |

我的 ACCEPT 只綁上表這 9 個 exact subjectManifestHash。簽字由主責綁進 `cross_model_review`（reviewerModel `claude-opus-5-5`、verdict ACCEPT、subjectManifestHash 照上表、evidenceRef 必須同時在該 event 的 reviewRefs 且可讀）；subjectManifest 任一 byte 改動就不適用本簽字。

## 1. netpatch 與 main 保全

- `git diff cfda8837..3c918afb` 我重產，和 `original-net.patch` 逐 byte 相同；21 檔。
- 工作樹相對 main 只差這 21 檔（`git diff --name-only 8edda2ee` 恰好 21，未追蹤只有待綁 review 檔）；所以 main 自己的 23 檔改動（D3 dashboard、hooks、新元件、測試、review 文件）完全沒被碰。
- 只有 PR 改的 17 檔：工作樹 blob 與 3c918afb 同檔逐一相同（chips source／tests／decision／兩份 1530 review／三份現行 receipt／六份 history-1530 receipt）。
- 兩邊都改的 4 檔：`raw-number-ratchet-baseline.json`、`package.json` 我用 `git merge-file`（main／oldBase／head）重做三方合併，結果與工作樹逐 byte 相同；package.json 只多了 `tests/api/chips-day-completeness.test.js` 進 `check:chips-core-winner-contract`。dispositions 與 tap 見下。

## 2. dispositions：main 24 前綴與 9 筆 prior

- 工作樹 events 前 24 筆和 main 24 筆 JSON 完全相等；version／policyVersion／live（352）／helperEntries／proposals（6）也和 main 相等。
- 新 9 筆 priorEvent 全部指向 main 同 census 的最新 event（AsOf→21–23，D3→15–20），鏈是線性的、沒有分叉。
- 每筆新 event 除 eventId／priorEvent／subjectManifest／reviewRefs／cross_model_review 外，其餘欄位（kind、fromEvidenceHash、targetRefs、contractRefs、witnessRefs、machineFindings、override）和 prior 完全相同——沒有新增 override 種類、沒有擴大 positions。
- prior 9 筆的 cross_model_review.subjectManifestHash 都等於 hash(prior.subjectManifest)，即 prior 簽字本身完好。

## 3. subject hash／closure／freshness／oracle

- subjectManifestHash：我用 repo 的 `hash()` 對工作樹每筆 event 重算，9 筆都和 `revalidation-subjects.json` 相同。
- freshness：9 筆 subject 所有檔案的 hash 都等於工作樹現值。
- 檔案集合：9 筆與 prior 相比，檔案清單完全相同（AsOf 16 檔、D3 166 檔，無增減）。AsOf 只有自己那份 receipt 的 hash 變了（main 版 → 原 chips patch 版）；D3 六筆所有檔案 hash 都沒變。
- resolutionHash：全部由 `cfb01cd6…`（main）變 `364b41a5…`。我用 `universe()` 分別算 main 與工作樹的全域 resolution：差異只有 7 條、全部起點在 chips 檔（新增 chipsCoreWinner→chipsCoreDomain／chipsDayCompleteness、chipsDayCompleteness→chipsCoreDomain／chipsCoreObservation／market、chipsCoreDomain→chipsSourceResult；移除 chipsCoreWinner→chipsSourceResult）。也就是說 hash 變的唯一原因是新 chips import，沒有一條碰到 AsOf 或 D3 的檔案。
- oracle：9 筆 oracleHash 都等於 prior，也等於 checker 本輪重算（KLedger.events）。
- checker 本輪結果：`FAIL`，但違規只有 9×`REVIEW_REQUIRED` 與 3×`UNOBSERVABLE_ON_NULL`（後者因未簽字而 override 不生效）。沒有 STALE_EVIDENCE、M1-M4-oracle、SUBJECT_MANIFEST_INCOMPLETE、EVIDENCE_ORIGIN_MISMATCH、CLAIMED_UNIT_IS_LIVE、CODE_DELETED_NOT_ADMISSIBLE、成長、STALE_BASELINE、BASE_DRIFT；`delta.newSites` 0；dispositionSummary live 352／retired 9／stale []。這和「未簽應 REVIEW_REQUIRED」的預期一致。

## 4. 反駁題：新 chips import／witness 會不會讓 NULL 理由或 D3 判定失效？

**NULL 理由（3 筆 AsOf）沒有失效。**

- checker 對 witness 的新鮮度只看 closure：`AsOfLabel.jsx`＋consumer module＋target。我照同一邏輯用 `sourceClosure` 重算，三筆 closure 都是同 4 檔（AsOfLabel.jsx、asOfPresentation.js、numericUtils.js、as-of-consumer.mjs），**不含任何 chips 檔**；這 4 檔在 main 與工作樹 bytes 相同；receipt 的 sourceManifest 對這 4 檔全部新鮮，sourceManifestHash／manifestHash 自洽。
- receipt 整份 464 檔 sourceManifest 裡有 6 檔（HoldingsPanel、DashboardPanel、四個 hooks）和工作樹不符，那是 main #1563 改的檔；它們不在 closure 內，checker 不檢查，main 現行 21–23 筆用的 main receipt 也一樣有 11 檔不符卻是現行綠的先例。不構成新失效，我只記下來。
- `CI=1` 下 checker 實際重跑了 consumer witness：三筆都沒 KILLED，產生的 UNOBSERVABLE_ON_NULL finding 的 hash 與 positions 和 override 的 `findingHash`（`b0a5be72…`／`d3495cca…`／`2478f2f0…`）及 positions（asOfPresentation.js `[1763,1789]`／`[1806,1832]`／`[1847,1873]`）**逐一相等**。所以簽字後 override 會精確接住同一 finding，不會變寬。
- 理由本身（regex 先擋掉 NULL_ZERO 輸入，數字轉換碰不到）只取決於 asOfPresentation.js 的 regex，那檔沒動。

**D3 已刪 unit 判定沒有失效。**

- 六筆 subject 166 檔全部 hash 不變，DashboardPanel.jsx 在 main 與工作樹相同；新 chips 程式碼沒有新 raw site（newSites 0），checker 對六筆都沒有 CLAIMED_UNIT_IS_LIVE／CODE_DELETED_NOT_ADMISSIBLE／conservation finding。唯一變化是全域 resolution，而差異的 7 條邊都不在 D3 subject 內。

**不是「只是 metadata 就放行」**：上面每一條都是重算或 checker 實跑的結果，不是讀 prepare.log 抄過來。

## 5. tap inventory

- 原 PR 對 tap 只改 `reachableFiles` 422→424（候選 238 不變）。工作樹相對 main 也只改 `reachableFiles` 424→426（候選 239 不變）——+2 正好是兩個新 chips 檔，其餘 control entries 是 main 的。
- 原工具唯讀重跑：`PASS 239 candidates (68 JSX, 171 createElement) across 426 reachable files`，exit 0。

## 6. 需要主責知道的一件事（不擋簽字，請寫進綁定的 review 檔）

原 #1564 head 的 dispositions 在 main 15 筆後追加了 6 筆 PR 側 event（`3c1b76af…`、`fd3833fd…`、`588e8f33…`、`19c89b53…`、`7a81c575…`、`2e8cc7a9…`，含 Claude 對 `2313601c…`／`960ba9bc…` 等舊 subject 的 ACCEPT），當時刻意當作「main/PR sibling 歷史」保留。這次的工作樹**沒有帶這 6 筆**，改成直接接在 main 24 筆後面新增 9 筆。

我判斷這可以接受，理由：(a) checker 只驗每個 census 現行那一筆，舊 event 不參與判定；(b) 這 6 筆從沒進過 main；(c) main 自己的 #1563 取代 #1550 時也是同一做法——#1523／#1550 PR 側的 D3 event（`3b3ee7ff…`、`459c2a94…` 等）沒有進 main，只留 review 文件；(d) 證據沒有消失：兩份 1530 review 文件逐 byte 帶進來，main／PR 兩組舊 receipt 都在 history-1530，原 #1560／#1564 分支保留。

但這和原 PR review 文件寫的「main/PR 歷史都保留」不同，綁定的 review 檔應明寫「這 6 筆 event 不帶入、為什麼、原物件在哪個 commit 可還原」，免得之後有人讀到舊 review 以為 ledger 裡還有它們。

## 7. 界線

- 只審等價／整合與 9 個新 subject；chips DC 功能本身不重審（沿用原 PR 已審）。
- 沒有跑完整 static／browser／prepush／GitHub required CI，也沒簽 CI；原 ratchet CLI 簽後的正式結果與 exact-head CI 由 Codex 另驗。
- 這份是 Stage1。等主責寫出 head-ready.json 後，Stage2 對 committed exact SHA 另寫 `claude-final-head.md`。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 8edda2eec467594e3d3bbce8d76cfdf6d9f47de3. Original 24 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

## Codex history integration receipt

採納 Stage1 第6節：原 #1564 的六個未合入 main 事件不寫入此新 ledger。原始完整物件可由 `git show 3c918afb37954754f2e06609d5df7b58698bf974:config/raw-number-ratchet-dispositions.json` 還原；#1560／#1564 原 PR 與 branch 保留，兩份既有1530審查及 history-1530/main、history-1530/pr 原件逐byte保留。新 ledger 以 main24事件為原樣前綴，僅追加本輪九個新hash的revalidate；不把舊語意簽字移到新subject。

Stage1 的 unsigned FAIL 是簽字前負收據，不是本提交的CLI結果。主責實填上述九個精確簽字後會另跑原始CLI，最後exact-head與CI由各自收據證明。

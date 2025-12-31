# #1554 scoped receipt 三筆重簽核可紀錄

三筆收據已獲 Claude Code 的附條件跨模型核可；checker 的文件與測試修正仍須完成原生檢查及最終複審。這份紀錄保留核可原文，不將第一輪的 REVISE 當成整體最終通過。

## 1. 原件與範圍

- 真正審查者：Claude Code，claude-opus-5-5；實作方：Codex GPT。原始報告為 claude-l3-review-r1.md，SHA256：508bc818158796d9f560b7695f0f151be4b073dbd4ee57a9a43125b9a2abe62e。
- 審查 HEAD：8e72bcbea64ce96bfe14968ce8d74b34503bd756；PR base：a992c3f68afccc6b2d201889fca676996fe63637。草稿 SHA256：61d841216194b34923212aadf40f52964afb3ea0478d57cb92a742cf3f910251。
- 第一輪整體評分為 correctness 10／regression-safety 9／coverage 9，結論 REVISE；以下第 3 節的三筆收據另獲 APPROVE（附條件）。

## 2. 與呼叫端無關的核可理由

v1 不觀察往內的 import／新產品呼叫者，因此本次不能依賴「呼叫端不會傳 null」核可。三筆都位於 parseAsOfMonthDay 自身的防線之後：空字串先回傳 null，其餘輸入必須整串符合只收數字的 regex，才會把三個 capture 送入 toNullableNumber。UNOBSERVABLE_ON_NULL 的理由來自受審程式自己的檢查，與呼叫者傳入什麼無關；第 3 節保留 Claude 的原始逐筆判定。

只要改到任一 manifest 綁定的檔案，以下核可即失效；目前新增的文件與測試不在該集合內。正式驗證與 GitHub 同提交 CI 仍須依附加條件取得，不能由本文件的存在代替。

<!-- prettier-ignore-start -->

## 3. 三筆重簽候選

**manifest 的 canonical 方式**：照 repo 的 `hash()`，也就是 `sha256(JSON.stringify(subjectManifest, null, 2) + "\n")`。key 順序依草稿：`policyVersion, files, resolutionScope, resolutionRoots, resolutionHash, oracleHash`。這三個值也就是 `cross_model_review.subjectManifestHash` 要填的值。

| eventId | censusId | priorEvent（PD-2） | subjectManifest sha256 | resolutionHash | oracleHash | 決定 |
| --- | --- | --- | --- | --- | --- | --- |
| `33714f9431db34a70723ef2b737f418ff4ed20576975068c33fb7a9bf47a9899` | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `ce402e2d6a1fb1d4903596ac6bfbaf401fb3fe894abb5551dc8f15230640a56c` | `9724f8df64902645fbd9afc706f50a947379050f5c26b1ff71943cbec40e62c3` | `433217ab6db83188c87186e191511eba1e9cbfd4e25efa9a94f7def199f060d5` | `60884523a24f4aea5f47eee673c46b699d4323bdd542527347e7535429e72649` | **APPROVE**（附條件） |
| `23bfedc99351d06ff11712e34bca2c82fd88d61bb5bd7aff5c027c55544e0671` | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `b1049156e9d7eb910b2de9aaf09c36fd86ebbf2f5438480dbf613ab25269babf` | `b4bc08c8c23a166076c0a4d22520c8b55c91239f58a2979e0bd861ee12ceb2c1` | `dc4d885e46480501ec7c228498b8a31290296bec9efda4cc75cdeae60285fee5` | `18b948f9309479375c14acd5a2d498d8d8fddbb4bfcbf4cbed13d8535c43c5be` | **APPROVE**（附條件） |
| `43a57d698859e840cc3a9a09fc7a8e9bf49830761c75b1652f4733070d6bd2b5` | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `07ca5eef891dc49ffc9184ecf614f0dddd291a3edf00996b079e8d43e44e0f00` | `5b8d08ca7d746521b503fae84bb8e1fbc3c1247b82cd02a6144fd58b82c99155` | `de3fd4dcf02348516255372cb3f7a955c01e7e62c44872ec11694b999d7231d5` | `46523528a1d6121eeb52b764c4e8fe10b8498f8ce65b1c94d4e7e70ff442ba07` | **APPROVE**（附條件） |

### 理由

以下 81 項全由我自己寫的 `verify-draft.mjs` 檢查，結果 0 個問題。這支腳本不 import 任何 `scripts/lib/raw-number-*`；檔案 bytes 一律用 `git cat-file` 從 commit 物件讀；解析器直接用 espree；resolve、排序、去重和 hash 都是自己寫的。

- **priorEvent**：照 main 帳本的事件順序重播出每個 censusId 目前的 active event，三筆的 priorEvent 都等於它，而且都是 PD-2 新增的三筆（第 115–117 筆）。`fromEvidenceHash` 同時等於 PD-2 那筆和 census unit 的 `evidenceHash`。新 eventId 不跟帳本既有的重複。
- **和 PD-2 那筆的差異**：`kind`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 完全相同，event 的 key 順序也相同。`reviewRefs` 是 PD-2 那份加上 `docs/reviews/2026-11-13-1554-scoped-ratchet-revalidation.md`。`cross_model_review` 還是 null，沒有預先簽字。
- **檔案**：三筆各列 16 個檔，hash 都等於 HEAD 的 bytes。和 PD-2 簽過的 manifest 相比，只有 PD-12 改到的四個工具檔不同：`scripts/check-raw-number-ratchet.mjs`、`raw-number-source.mjs`、`raw-number-state.mjs`、`test-raw-number-ratchet-mutations.mjs`。`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、NAV-HEADER LOCK、三份 witness JSON、`as-of-consumer.mjs` 和 `package-lock.json` 都沒變（`git diff a992c3f68 8e72bcbea -- src/ tests/fixtures/header-price-sync/ <LOCK> package-lock.json` 為空）。
- **roots**：我照 checker 的規則自己重推一次，不抄作者的清單。種子是 unit、target 和 helper、targetRefs、9 個 TOOL_FILES、lock、contractRefs、witnessRefs、HEAD 的 witness module closure，以及 BASE 中 PD-2 prior 的 refs、它們在 base 的 closure、base 的 witness closure。PD-2 是舊格式，所以沒有繼承的 roots。最後在 HEAD 算 closure，得到的 16 個檔和三筆 `resolutionRoots` 完全相同，而且每個 root 都列在 files 裡。
- **resolutionHash**：我自己算出來的 projection 每筆 49 條邊，hash 和草稿三筆都相同。正式程式的 projection 與我的獨立實作在真實程式碼上互相印證。
- **eventId**：照 recipe `sha256(json(["#1554-scoped-revalidate", censusId, priorEvent, manifestHash]))` 重算，三筆都相同。
- **PD-2 合併前後的 manifest**：和合併前的草稿 `revalidation-draft.pre-pd2.json` 相比，三筆 manifest 的 sha 完全相同。兩份草稿只差 priorEvent／eventId（改接 PD-2）和 reviewRefs。同一組 roots 在 `a992c3f68^1` 和 `a992c3f68` 算出的 scoped hash 也相同（例如第一筆兩邊都是 `0fd738ae…`）。在同一段期間，全域 `inputs.resolutionHash` 從 `80bee4a9…` 變成 `59a39288…`。作者「只有全域 hash 變了」的說法成立。
- **真實歷史重播**（我自己加做的）：用同樣 16 個 roots 重算，#1170 PR3b（`9824a6d60 → b3292dfe0`）和 #1385 PR-C'（`e4fc61f97 → d5b995175`）前後的 scoped projection 都相同（48 條邊），root 檔的 bytes 也都沒變。如果當時就用 v1，這兩次卡隊都不會發生。
- **oracleHash**：三筆都等於 PD-2 那筆的 oracleHash。也等於作者在 HEAD `8e72bcbea` 跑的原生 report 裡 `KLedger.events[].oracleHash`，我用 jq 從 `.tmp/pd12/production-after-pd2-before-approval.json` 讀出來比對過。PD-12 沒改 `raw-number-retirement.mjs` 和 `raw-number-inventory.mjs`，`src/` 也和 main 相同。
- **為什麼收據現在過期**：同一份原生 report 顯示，三筆的 STALE dependencies 正好就是那四個工具檔，沒有 `resolution-map`，也沒有 `SUBJECT_MANIFEST_INCOMPLETE`。所以過期純粹是 PD-12 改了工具 bytes，跟 import 圖無關。
- **語意**：三筆 override 的位置是 `asOfPresentation.js` 的 `[1763,1789]`、`[1806,1832]`、`[1847,1873]`，在 HEAD 依序對到 `toNullableNumber(match[1])`、`toNullableNumber(match[2])`、`toNullableNumber(match[3])`。`parseAsOfMonthDay` 先做 `String(value || '').trim()`，空字串直接回 null；剩下的必須整串吻合只收數字的 regex，三個 capture 才會送進 `toNullableNumber`。所以 `UNOBSERVABLE_ON_NULL` 跟呼叫端傳什麼無關，符合 M1 要求 v1 收據必須具備的條件。檔案 bytes 從 PD-2 審查到現在沒變，#1385 的語意判定照舊成立。
- **帳本不變式**：HEAD 和 main 的帳本 bytes 相同（117 筆，sha256 `3e616653deae97ccdd72b7a23643030f8cf49b8753a2c05cf0bd64dac9db1fbc`，等於草稿的 `originalLedgerHash`）。main 前 114 筆用 JSON 比對等於合併前的帳本，`live`、`helperEntries`、`proposals` 都沒變。census bytes 在合併前、main、HEAD 三處相同，B0 是 `1b214cd52a1bb317367b9d99073960cf8a130420`。

### 核可的附加條件（任一條不成立，核可就作廢）

1. 只在帳本現有 117 筆的尾端追加這三筆。和草稿相比只能改一處：把 `cross_model_review` 填成前例格式，即 `reviewerModel: "claude-opus-5-5"`、`implementerModel: "Codex GPT"`、`subjectManifestHash` 用上表的值、`verdict: "ACCEPT"`、`evidenceRef: "docs/reviews/2026-11-13-1554-scoped-ratchet-revalidation.md"`。eventId 不改。evidenceRef 指的文件要和帳本放在同一個 commit，內容至少包含本文件第 3 節的原文。
2. 最終 head 的 16 個 root 檔 bytes 必須和 manifest 相同。Part A 的修正只能改 `docs/` 和 `tests/fixtures`、`tests/scripts`。只要 TOOL_FILE（包括 `scripts/test-raw-number-ratchet-mutations.mjs`）、`package-lock.json` 或上面列的 src／witness 檔有任何改動，核可就失效，必須重推重簽。checker 遇到這種情況本來也會判 STALE。
3. 套用後在最終 head、帶 PR base 跑原生 `--update`，再跑 check 和 `--report`。預期結果：
   - 三筆 `UNOBSERVABLE_ON_NULL` 都是 `REVIEW_ACCEPTED`，這三個 censusId 沒有任何 STALE；
   - 只剩 7 筆原有的舊格式 `STALE_EVIDENCE` warning（438efe5d、5804c4be、711455cf、7d88b45e、cf480c27、d447b928、fae265ee）；
   - 不符合就停。
4. 最終 exact-head 的 GitHub CI 要綠。

<!-- prettier-ignore-end -->

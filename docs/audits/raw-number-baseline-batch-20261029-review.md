# 四支 baseline batch：exact-subject 複審（第一階段）

- reviewer model：`claude-opus-5-5`（Claude Code）；implementer：Codex GPT（`prepare-minimum-revalidation.mjs` 產生候選事件）
- methodology：`static-diff`（另在本機用原生 gate `check` 模式重放兩次：候選原樣＋隔離 clone 內模擬簽字；兩次都不是 CI，也不是最終 head 核可）
- 審查對象：execution root `HEAD e0bb942ca5c01709db47d83ed070b2162a676e69` 的工作樹，加上未提交的 `config/raw-number-ratchet-dispositions.json`（sha256 在審前審後相同，期間沒有被改）；base／main `9876d2f8e1fc4f829f526785169d4949ab03bad6`
- 範圍：只審三筆 AsOf revalidate subject。不審 raw baseline（本輪還沒更新）、tap inventory 重產、六筆 Dashboard warning、整合後的 exact head

## 結論：三筆都 ACCEPT

| ledger idx | censusId                                                                                       | eventId                                                            | priorEvent（main 上的 active tip）                                 | subjectManifestHash                                                | 判定       |
| ---------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------- |
| 63         | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`（match[1]，span 1763–1789） | `a51005bb4c92adcb47d32eb6a0fcc0e136407c3512964bc10ef580b07be3ad53` | `0ae5b1fe17ad6680530336d528370b96a0a43475126f8f8699563ff7dfd007ca` | `1cb835fdce51870ad74a295e06931be9cd28c7e13c89111016d860b787f27334` | **ACCEPT** |
| 64         | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`（match[2]，span 1806–1832） | `2ad8274cdd6edf7a8bf2a8292e4c8a963dc7ff95409b88ac619c090517d5d79d` | `39ece68ec9c0024c5bf0a29051214f1d200f035f2a560090f47431d59adb7e43` | `bdab1a93cb244e84fbf8f54123d1ec60679b596f0e7ccd7316e25d75fb4971fc` | **ACCEPT** |
| 65         | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`（match[3]，span 1847–1873） | `6b598a62171b1fb4e7dde8c3044a2424f9044bab913e963b06437edc88354d55` | `2299092a781141dd53ece4cebc634f87d817bcae8b0cdbf988aac1839700e69d` | `c7623d634e88f17aa55ab0ccefc438707169e4f282905bd55879fbed5c5d1615` | **ACCEPT** |

三維分數（三筆相同）：correctness **10**／regression-safety **10**／coverage **10**。

Codex 寫入 `cross_model_review` 時要用的欄位：`reviewerModel: "claude-opus-5-5"`、`implementerModel` 必須讓 `modelFamily` 判成 openai（例如 `"Codex GPT"`）、`verdict: "ACCEPT"`、`subjectManifestHash` 照上表逐筆填、`evidenceRef: "docs/audits/raw-number-baseline-batch-20261029-review.md"`（這個路徑已在三筆的 `reviewRefs` 裡）。那個檔現在只有一行 `Pending ...` 佔位字。gate 只檢查檔案存在，但簽字落地前請把本檔的判定寫進去，不要留著 Pending 字樣就簽。

## 我自己重算的項目（沒有拿 brief 或 subjects 檔當答案）

1. **manifest 檔案集合（sourceClosure）**：從 census 讀 unit file，三筆都是 `src/components/common/AsOfLabel.jsx`，owner `parseAsOfMonthDay`。種子是 unit file、targetRefs、contractRefs、witnessRefs、`TOOL_FILES`、`package-lock.json`，再加 receipt `consumerManifest` 的 witness closure，跟 gate 的 `requiredFiles` 算法一樣（`scripts/check-raw-number-ratchet.mjs:508-536`）。算出來三筆各 16 個檔，逐檔 sha256 和 ledger 完全相同（`filesEqualRecomputed: true`）。
   - 過程中有一個發現：只拿 `asOfPresentation.js` 當種子會少一檔，變 15 個。原因是 unit 的原始位置在 `AsOfLabel.jsx`（屬於 migrated-nullable，mapping=`unmapped`），所以第 16 個檔就是它。gate 的 `RETIREMENT_EVIDENCE_REQUIRED` 也要求 manifest 裡一定要有 unit file（`:547`），所以這一檔是必要的，不是多塞進來的。
2. **subjectManifestHash／eventId**：用 `hash(subjectManifest)` 重算，三筆都等於上表的值，跟 subjects 檔一致。用 `hash([priorEvent, 'baseline-batch-four-20261029-revalidation', smHash])` 重算 eventId，三筆都相符。
3. **resolutionHash**：自己跑 `universe()`，main 算出 `abe88ec452a858511c93751640310168df15c3ae022e3175b712222eaf55912a`，剛好等於 prior 三筆的值，代表 prior 在 main 上是新鮮的。HEAD 算出 `0dcdd016eb977938f51522be1a319b19aea3e7ed92f3aae8d258e8b2e06fffd5`，等於新事件的值。原生 gate 的 `report.inputs.resolutionHash` 也是同一個值。
4. **oracleHash**：原生 gate 的 KLedger 三筆分別是 `60884523…`、`18b948f9…`、`46523528…`，跟新舊事件都相同（`M1-M4-oracle` 沒有漂移）。
5. **沿用欄位**：`censusId／kind／fromEvidenceHash／targetRefs／contractRefs／witnessRefs／machineFindings／override` 跟 prior 逐欄比對 JSON 完全相同。`fromEvidenceHash` 也等於 census unit 的 `evidenceHash`。頂層只有 `eventId／action(revalidate)／priorEvent／subjectManifest／reviewRefs／cross_model_review(null)` 不同。`subjectManifest` 裡只有 LOCK 的 hash 和 `resolutionHash` 兩項變了。
6. **ledger 前綴**：工作樹 ledger 有 66 筆，前 63 筆和 main 逐筆 JSON 相同，`events` 以外的欄位（`live／helperEntries／proposals` 等）也相同。census 和 raw baseline 跟 main 沒有差異。
7. **原生 gate 重放**（`evaluate(root,{mode:'check',baseRef:main},{CI:'1'})`；TMPDIR 指到 scratchpad，跑完後工作樹 status 和 sha 都沒變）：

   | 情境                                                 | 三筆 AsOf                                                                                                                   | 其他                                                            | exit                                                  |
   | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- |
   | 候選原樣（`cross_model_review: null`）               | 每筆 `UNOBSERVABLE_ON_NULL BLOCKED`＋`REVIEW_REQUIRED BLOCKED`。沒有 `STALE_EVIDENCE`，也沒有 `SUBJECT_MANIFEST_INCOMPLETE` | `STALE_BASELINE` ×1；DashboardPanel `STALE_EVIDENCE warning` ×6 | 1                                                     |
   | 隔離 clone 內只補上 `cross_model_review`（上述欄位） | 每筆只剩 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED`                                                                             | 同上                                                            | 1（只剩 `STALE_BASELINE`，因為本輪還沒更新 baseline） |

   gate 輸出的 finding 用 `hash({code, positions})` 重算：`b0a5be72…`／`d3495cca…`／`2478f2f0…`，三筆都等於 override 的 `findingHash`，positions 也逐字相同。所以 `accepted` 的每個條件（reviewed、`!fresh.length`、可 override、findingHash／positions 相符、positions 檔在 manifest 內，見 `:566-577`）都由實際輸出證實成立，不是只靠讀 code 推論。

## override（`UNOBSERVABLE_ON_NULL`）逐 unit 語意複核

- 三個 target 是 `src/lib/asOfPresentation.js:54-56` 的 `toNullableNumber(match[1|2|3])`，mutant 是 `Number(match[N])`（receipt `mutantKind: exclusive-T-revert`）。
- 走不到：`:46-47` 先做 `String(value || '').trim()`，空字串直接 return null。所以 NULL_ZERO 的四種輸入（null、''、' '、false）都碰不到數字轉換那一行。
- 走得到的情況也分不出差異：`:49-52` 兩個 regex 的三個 capture 都是必填的 ASCII 數字（`\d{4}`、`\d{1,2}`、`\d{2}`），`match[N]` 一定是非空數字字串。`toNullableNumber` 遇到字串會 trim 後做 `Number()`，結果有限就回傳（`src/lib/numericUtils.js:34-38`），結果和 `Number(match[N])` 永遠相同。所以這是語意等價的 mutant，觀察不到差異是事實，不是測試漏洞。
- receipt `status: UNOBSERVABLE_ON_NULL`、`killed: []`，healthy 和 mutant 的 exit 都是 0。這三筆仍然是 **UNOBSERVABLE，不是 KILLED**，任何地方都不能寫成 `M3_KILLED`。

## 反駁 prompt：四支同時改 import／overlay／tracked local-only，會不會讓 AsOf 裁決或 override 失效？

證據顯示不會：

- **closure 實際內容**：16 個檔裡有 15 個和 prior（idx 60–62）的 hash 相同，包含所有 JS（`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、consumer、九個 tool 檔）、`package-lock.json` 和三份 witness receipt。只有 `NAV-HEADER-DESIGN-LOCK.md` 變了。batch 的 diffstat（main..HEAD，37 檔）完全沒有碰到這 15 個檔。
- **LOCK diff 的內容**：只改了前言的「契約 12 待還欠債」那一段，以及契約 12／12c 的狀態字樣（桌面「更多操作」從「待落地」改成「已實作」）。契約 10、R1–R6、AsOf／收盤日相關條文一字未動。
- **全域 import 邊**：main→HEAD 新增 5 條邊、刪除 0 條：`Header.jsx→useHeaderMoreActions.js`、`useHeaderMoreActions.js→overlayIsolation.js`、`useHeaderMoreActions.js→react`、`useTrackedStocksSyncStatus.js→constants.js`、`trackedStocksSync.js→constants.js`。碰到 AsOfLabel／asOfPresentation／numericUtils 的邊是 **0** 條。resolutionHash 會變，是因為 gate 把整張 resolution map 都當證據（`scripts/lib/raw-number-state.mjs:351-352`），不是 AsOf 的依賴變了。
- **使用 AsOf 的檔有被 batch 改到**：`Header.jsx`（#1608）和 `ChipsPanel.jsx`（#1612）都會 import AsOf 模組，也都被改了。但兩份 diff 裡帶 `AsOf|asOf|formatAsOf|parseAsOf|priceSync|截至` 的 +/- 行是 0。而且它們是呼叫端，不在 unit closure 裡，所以 `parseAsOfMonthDay` 遇到 null 時怎麼處理，不受呼叫端影響。
- **overlay／tracked 改動實際影響到哪裡**：只讓六筆 DashboardPanel 的 STALE dependencies 多出 `overlayIsolation.js／trackedStocksSync.js／useTrackedStocksSyncStatus.js／portfolioUtils.js`。那六筆本來就因為 `finmindClient.js／twseMarginAdapter.js` 而是 historical warning，跟 AsOf 三筆沒有交集。
- **span 和 findingHash**：`asOfPresentation.js` 的 blob 沒變，三個 span 切出來的字串分別是 `toNullableNumber(match[1])`、`toNullableNumber(match[2])`、`toNullableNumber(match[3])`，gate 重算的 findingHash 和 override 相同（第 7 點）。
- **fork 簽字**：#1608 head 和 #1603 head 各自在 main tip 上接了 3 筆 revalidate。#1608 那 3 筆綁的 resolution 是 `18b5f67d…`，跟合併後的 `0dcdd016…` 不同。兩邊都宣告同一個 priorEvent，resolver 判 `ambiguous concurrent event transition` 是對的。新事件直接接在 main tip 後面，`cross_model_review` 留 null，沒有拼接任何 fork 的簽字。

## 初判採納與否

- 「closure 實際 source 皆未動」：**採納，但要說得更精確**。所有 JS／tool／receipt 都沒動；closure 裡唯一變動的是 contract 檔 NAV LOCK（md）。
- 「NAV LOCK 更新及 global resolution 變更需要本輪新簽，不能沿用舊簽」：**採納**。這兩項都在 `subjectManifest` 裡，prior 簽字綁的是 idx 60–62 的 manifest hash（`c1da4d50…`／`f2bb3902…`／`46f7ee12…`），fork 簽字綁的是別的 resolution，都對不上 `validReview` 的 `r.subjectManifestHash === hash(event.subjectManifest)`（`raw-number-state.mjs:381`）。

## 簽字界線與失效條件

- 本 ACCEPT 綁上表三個 subjectManifestHash。以下任一情況發生，這份簽字就作廢，要重產重審：16 個檔任一個的 bytes 改變；`src` 的 import 邊有任何增減（resolution 是全域的）；oracle 漂移；任何 PR 的修正輪改變 ledger 前綴。
- 不代表 raw baseline 已更新、不代表 CI 綠、不代表整合後的 exact head 可以合併、不代表 raw-number closure 完成。

## 範圍外，留給最終整合複審

- 原生 gate 的 `dispositionSummary.stale` 有 7 筆，比 warning 多一筆 `c43f0930ea1176822652867d96d107c6300708ad3a5131e369f7d0d8947709c7`。它是 live unit，位置 `src/hooks/useTrackedStocksSync.js`（#1603 有改這個檔）。`check` 模式不會為它出 violation，但 `closure` 模式會出 `CLOSURE_STALE`。我沒有驗證它在 main 上是不是本來就 stale。
- `tests/e2e/fixtures/global-tap-target-inventory.json` 和 #1608 head 的 bytes 不同，是重新產生的，不是照抄。對帳在 `tap-original-selector-reconciliation.json`，我沒有審。
- 審查期間工作樹多了一個未追蹤檔 `docs/audits/raw-number-baseline-batch-20261029-key-comparison.json`（23:33，Codex 並行產生的）。它不在 `src/`，也不在任何 subject manifest 裡，不影響本次三筆的結論。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 9876d2f8e1fc4f829f526785169d4949ab03bad6. Original 63 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

## Codex response to the original review

Adopt the three exact-subject ACCEPT verdicts and their stated limits. The native updater was run once after approval binding and returned REVIEW_ACCEPTED, exit 0, 628 debt/C352. Main history, all debt allowances, witnesses and overrides remain unchanged.

Reject the stage1 note that the final tap inventory differs from #1608: after excluding #1597, both bytes and parsed JSON are exactly equal to head a22eadd94ae34c115edb8447cc6113ec0c969f85. The final native tap checker passes 244 candidates / 428 reachable files; receipt is .tmp/baseline-batch/tap-final-proof.json. No claim relies on the earlier attempted five-member inventory.

Confirm the c43f0930 live pending unit is fresh on main and stale on both original #1603 and this candidate, with identical #1603/candidate evidenceHash and span. It stays live pending and retains its raw debt; this batch does not claim --closure C. The ordinary existing gate accepts this state. Receipt: .tmp/baseline-batch/live-stale-proof.json.

Browser evidence: 63/65 in the bootstrapped fixture run, followed by 2/2 passing reruns after Vite dependency reload settled; these are separate receipts, not a fabricated single 65/65 run. Local synthetic fixtures only. Four-member related tests: 12 files / 440 tests passed.

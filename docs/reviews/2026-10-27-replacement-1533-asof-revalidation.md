# Replacement #1533 · AsOf 三筆 revalidate 跨模型複審（Claude）

- reviewer model：`claude-opus-5-5`（Claude Opus 5.5，Anthropic）；implementer：Codex（`prepare-revalidation.mjs`），兩者不同模型家族。
- 樹：`/home/chenkuichen/app/test.worktrees/shepherd-pr-1533-20261027`；base／merge-base＝main `cfda883796180882856e52a95ec34d113840e01d`（＝目前 origin/main）。
- 範圍：只審本輪三筆 revalidate 的 exact subject 與整合。不重審 #1533 原功能，不跑完整 static／browser，不重簽原 main 事件；原 main 簽字不沿用，以下每項都是本輪重做。
- 我沒有改任何產品檔、dispositions、fixture 或 assertion，也沒有 commit／push；四棵樹 `git status` 在我跑前跑後相同。

## 判定（三筆都 ACCEPT）

| censusId                                                           | eventId                                                            | priorEvent（main 現行）                                            | subjectManifestHash                                                | 判定       |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `6dce52eab8dfedc5a33ef4b8e52ad5c9918b574d685b0f34d1c9f996509317a6` | `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408` | `2fd58c3303d648974ff770e98c16776e36db4acf814b55871c3918be29fbe4e8` | **ACCEPT** |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `8782fdf022134ad55f39d838467ac7fc0d2b4d36df7e48bad1a82ebfe5fd46b9` | `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012` | `a361ea5af5c1a6e096324c7fca69557efe211c289d7c4778313c1642056fb73e` | **ACCEPT** |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `c72a6900249d57c9a97a6de229af8b2d41174cba223d3f3220740b408105cd6c` | `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc` | `8ffcece71aa320362a2b797cded149502a0ef360170e1415fa4816bf5df21fbd` | **ACCEPT** |

分數：correctness **10**／regression-safety **10**／coverage **10**（只算本輪 subject 範圍）。

## 本輪變動

本樹 HEAD 仍是 base `cfda883796180882856e52a95ec34d113840e01d`，原 #1533 產品淨變更是 **staged、未 commit**；ratchet 讀工作樹，所以下列結論綁的是目前工作樹 bytes（我核過 16 個 subject 檔工作樹＝index）。

三筆 subject 的 16 個檔 hash 全部與 main prior 相同（含 NAV LOCK），只有 `resolutionHash` 由 `f30bc11b…` 換成 `30303de9cf725e04e18a8c5a12573dbd59a87810a57429eff6065da9eb98329b`。我獨立重算兩邊 resolution map：`+7／−1` 條 import 邊：

- `+ src/components/trade/TradePanel.jsx → src/lib/datetime.js`
- `+ src/components/trade/TradePanel.jsx → src/lib/ownerTargetReport.js`
- `+ src/hooks/usePortfolioDossierActions.js → src/lib/ownerTargetReport.js`
- `+ src/lib/ownerTargetReport.js → src/lib/datetime.js`
- `+ src/lib/ownerTargetReport.js → src/lib/numericUtils.js`
- `+ src/lib/ownerTargetReport.js → src/lib/targetEligibility.js`
- `+ src/lib/ownerTargetReport.js → src/lib/targetReportMerge.js`
- `− src/hooks/usePortfolioDossierActions.js → src/lib/targetReportMerge.js`

## 我獨立驗了什麼

1. **append-only 與 main 前綴**：dispositions 是 canonical JSON；`version／policyVersion／live／helperEntries／proposals` 與 main 逐字相同；`events[0..14]` 與 main 15 筆逐字相同，只追加 3 筆，總數 18；`validateDispositions(head, census, main)` 通過，沒有 `APPEND_ONLY_VIOLATION`。
2. **prior 鏈**：main `activeEvents` 正好 3 筆，三筆新事件的 `priorEvent` 都指向各自 censusId 在 main 的現行事件（`5472868c…`／`63084e8a…`／`c5ecf8ad…`）。這三筆 prior 都是 `ACCEPT`，而且綁的 subject hash 正確。
3. **欄位邊界**：與 prior 比，`censusId／kind／fromEvidenceHash／targetRefs／contractRefs／witnessRefs／machineFindings／override` 逐字相同，key 順序相同。只有 `eventId／action(revalidate)／priorEvent／subjectManifest／reviewRefs`（指向 `docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md`）不同，`cross_model_review` 為 null。override 沒改，也沒有把 UNOBSERVABLE 改稱 KILLED：

- `9d2aaf63`：findingHash `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247`，positions `asOfPresentation.js` `parseAsOfMonthDay` span `[1763, 1789]`
- `a2586c95`：findingHash `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2`，positions `asOfPresentation.js` `parseAsOfMonthDay` span `[1806, 1832]`
- `b11eb37e`：findingHash `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4`，positions `asOfPresentation.js` `parseAsOfMonthDay` span `[1847, 1873]`

4. **hash 公式**：三個 `hash(subjectManifest)` 我自己重算，與 `revalidation-subjects.json`、`prepare.log` 一致；`eventId == hash([priorEventId, "replacement-1533-revalidation", hash(subjectManifest)])` 也成立。
5. **檔案 freshness**：16 個 subject 檔都由工作樹與 index 各算一次，兩邊都等於 manifest；`policyVersion` 沒變；檔案清單與順序和 prior 相同。
6. **閉包完整**：以 checker 同樣的種子（unit 檔、target、contractRefs、witnessRefs、TOOL_FILES、package-lock，再加 witness consumer 閉包）重算 `sourceClosure`，所有必要檔都已在 manifest 內，不會出 `SUBJECT_MANIFEST_INCOMPLETE`。
7. **gate 實跑（模擬簽字）**：用唯讀攔截的方式，只在記憶體把本表三組 `cross_model_review`（reviewer `claude-opus-5-5`、implementer `Codex GPT`、verdict `ACCEPT`、evidenceRef 指向本樹 review 檔）塞進 dispositions，沒有寫檔；再以 `CI=1`、`--base cfda883` 跑 `evaluate(report)`。結果整體 `REVIEW_ACCEPTED`，resolutionHash＝`30303de9cf725e04e18a8c5a12573dbd59a87810a57429eff6065da9eb98329b`；三筆 K-ledger oracleHash 依序 `60884523…`／`18b948f9…`／`46523528…`，與 subject 相同；違規只剩三筆 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED`，findingHash 與 positions 跟 override 逐字相同；其他 censusId 0 筆違規，也沒有 STALE／INCOMPLETE／REVIEW_REQUIRED。
8. **反證**（在 #1538 樹跑一次，證明上面那次模擬真的會擋錯）：把第二筆 subjectManifestHash 換成 64 個 0，結果 `FAIL`，該筆 `REVIEW_REQUIRED` 與 `UNOBSERVABLE_ON_NULL` 都是 BLOCKED，另兩筆仍 ACCEPTED。
9. **consumer witness 直接重跑**：checker 在 `CI=1` 下遇到 UNOBSERVABLE receipt 不會重跑 consumer（main 舊審查 R1 已更正過這點），所以我另外直接呼叫 `runConsumerWitness`，唯讀、暫存在 scratch：

- `9d2aaf63`：UNOBSERVABLE_ON_NULL，healthyExit 0、mutantExit 0，mutantHash `58dddd2d…` 與 receipt 相同（True）
- `a2586c95`：UNOBSERVABLE_ON_NULL，healthyExit 0、mutantExit 0，mutantHash `ff7fae4e…` 與 receipt 相同（True）
- `b11eb37e`：UNOBSERVABLE_ON_NULL，healthyExit 0、mutantExit 0，mutantHash `98f1609b…` 與 receipt 相同（True）

## 使用條件與範圍界線

- 這三個 hash 綁的是目前工作樹 bytes。主責 commit 時只能多加 dispositions 的 `cross_model_review` 與 review 檔內容，這兩個都不在 subject 內；其他 bytes 一動就要重驗。
- `evidenceRef` 指的 `docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md` 目前是 untracked 的占位檔，必須連同 dispositions 一起 commit，CI 才讀得到。
- 四棵候選都追加同一份 dispositions，#1538／#1541／#1540 又都改 NAV LOCK，#1533 則改 resolution。所以任一支先合進 main，其他幾支綁的 NAV hash 或 resolutionHash 就會過期，gate 會報 `STALE_EVIDENCE`，需要另做新一輪 revalidate 與新簽字；本簽字不跨 base 沿用。
- CI 在 exact head 上的 required checks 由主責另外驗收；本報告不代表 CI 綠，也不代表可合併。

**反駁初判（新 import edges）**：我實際找了能讓理由失效的路徑，四條都不成立。

1. 新邊裡唯一碰到 AsOf 閉包的是 `ownerTargetReport.js → numericUtils.js`，方向是「別人來引用 numericUtils」，不是 numericUtils 去引用新東西。numericUtils bytes 與 prior 相同；`ownerTargetReport.js` 只 `import { toNullableNumber }`，沒有 `Object.assign`／`defineProperty`／`globalThis`／改 `Number` 原型，ESM export 綁定也改不動，所以 `toNullableNumber` 行為不變。
2. witness runtime 閉包（`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`as-of-consumer.mjs`）在 main 與本樹集合相同、bytes 相同。
3. `AsOfLabel`／`asOfPresentation` 的引用者 main 與本樹都是同一組 16 條；#1533 改的 `TradePanel`、`HoldingDrillPane`、`usePortfolioDossierActions` 等都不在裡面，也沒有任何 `AsOf／截至／parseAsOfMonthDay` 文字變動，所以沒有新消費者把新值送進 `parseAsOfMonthDay`。
4. 就算輸入範圍真的變了，理由本身也不靠輸入範圍：`parseAsOfMonthDay` 先用 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$` 比對，沒命中就 `return null`；命中時 capture 一定是非空純數字字串。這種字串上 `toNullableNumber(s)` 與 `Number(s)` 一樣（都是 `Number(trim(s))` 且有限）；連 `00`／`0000` 這類 0 值，後面的 `year < 1900`、`month < 1`、`day < 1` 也都會擋成 null。所以把 target 換回 `Number(...)` 的 mutant 輸出必然相同，UNOBSERVABLE 是真的觀察不到，不是 witness 漏測。

結論：新邊只換掉全域 resolution 指紋，沒有改到三筆 NULL 理由依賴的任何 bytes 或資料流。

## 主責可填的 cross_model_review（只限上表三個 hash）

- `9d2aaf63`：`{"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":"2fd58c3303d648974ff770e98c16776e36db4acf814b55871c3918be29fbe4e8","verdict":"ACCEPT","evidenceRef":"docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md"}`
- `a2586c95`：`{"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":"a361ea5af5c1a6e096324c7fca69557efe211c289d7c4778313c1642056fb73e","verdict":"ACCEPT","evidenceRef":"docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md"}`
- `b11eb37e`：`{"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":"8ffcece71aa320362a2b797cded149502a0ef360170e1415fa4816bf5df21fbd","verdict":"ACCEPT","evidenceRef":"docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md"}`

## Codex 回應與執行界線

已讀上述Claude原文，採納僅此三個精確subject的ACCEPT10/10/10；只填新三筆簽字，不改main十五事件、finding/override/witness/斷言或checker。記憶體模擬只作複核定位，主責另跑原始CLI並於commit後逐subject與來源版本重驗；新head required CI另驗，不跨base沿用本簽字。

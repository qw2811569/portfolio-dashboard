# round2-1533-main-ff8f528d · Stage 1 exact-subject 跨模型窄審（Claude）

- reviewer actual model：`claude-opus-5-5`（Claude Opus 5.5，Anthropic family）；implementer：Codex（OpenAI family）。兩者不同模型家族，符合 `scripts/lib/raw-number-state.mjs` `independentModels`。
- 樹：`/home/chenkuichen/app/test.worktrees/shepherd-pr-1533-main-ff8f528d-20261027`，HEAD＝base/main `ff8f528d424833f38815bd77cd553320f56a89fe`，產品變更 staged、dispositions 與 tap inventory 為工作樹 unstaged；source＝#1569 head `0a6ef401f67b8950e3322b0f9d056f760060ef35`，oldBase `cfda883796180882856e52a95ec34d113840e01d`（=merge-base(source, main)，main 的 ancestor）。
- 權威：該樹 `docs/decisions/2026-10-25-optimistic-merge.md` 合併契約 5（重疊即疊最新 main 重驗、新 PR 不繼承舊核可）＋ raw ratchet 簽字規則（`validReview`：不同家族、`subjectManifestHash === hash(subjectManifest)`、evidenceRef 在 reviewRefs 且檔存在；`subjectFresh`：檔 hash、policy、resolution map；checker 另比 oracle 與 closure）。
- 綁定 bytes：`git diff ff8f528d…`（工作樹）sha256 `73515f4eac0684be0367a41a57d847bdf04ab6696d7c3390b28b5abb5019e945`＝證據 `candidate.patch`。`original-net.patch` sha256 `c5e8f8cf…3493`＝`git diff cfda8837…0a6ef401` 重算值。
- 我只寫本報告與自己的 scratch；沒改產品、dispositions、fixture、簽字，沒 commit／push，沒跑完整 static／browser 或原 raw CLI。

## 判定：9 筆全部 ACCEPT

| # | censusId | eventId（新） | priorEvent（main 現行 active） | subjectManifestHash | 判定 |
|---|---|---|---|---|---|
| 1 | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `19db44117487e4ef6983ff20a6685dec908019cdd50a16c396ab70f3aa7246f5` | `e2671ef667296418f40148bf66fabfb34bc70c47c5e366a3b053aa06f19b24bb` | `f2395d1d6902bb269525fd4b469d0c5541c51d9b61ac588399fec9cac9918656` | **ACCEPT** |
| 2 | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `f20670e36478cba817dda095df2dc9b1615fadf0dd2693aeed4dd4ce078cd886` | `df760e73e317f4aa64824dcc590eaefeb369e74374fe0ba50b8b2ad2e53e0751` | `315fd46592f75e25a46ad74827b4ef359f44885e32a4167515520251225397b8` | **ACCEPT** |
| 3 | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `2363db524c5864ad707cc872f8af12350c4cca930478162704a604ba7f55e585` | `c45b520620b5075cd09372d925b2306dd1e584d5f5895bd7382560d7b2e6d82e` | `e1f6939746fe95bec63ae158672c19ba7dc550ac82a98de96ed153f91ea2a001` | **ACCEPT** |
| 4 | `438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19` | `7543f32eed85a9f72124b8b3128bcb9b2193a1ee960739e3e736191b4c0d59e5` | `860e0424112c3fdd5a523b8fdd5b3348290311e8348fd9432622d856477603a7` | `027a8551a57060d6116069097815dfd6442b2e704ca6016166f0cd7eeb81ddc8` | **ACCEPT** |
| 5 | `5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582` | `0fcccbfdfb8581be61d631e0264929ce97983524a4e1ba8bd2f86371e1086776` | `6fffb9c16cd8d0942afa72cc6b7c4605f4c1984dde3238c7c0dca5f415dcbeaa` | `5cbb8a4205568d6848ee36eabed3058d4673f998ade17d6be2d89f87e650010f` | **ACCEPT** |
| 6 | `711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0` | `40447c73202ab80bd538f0ec395c06d0411e9498c7554a44ccf6e94bb0971a86` | `6ad8496fca2452fcc8719a06bba175409554534773bc57b72a6e4759c707a3eb` | `9dd14eca0c599be630f5dfbbeb8a55a346658bec878e39feae1356c137b2369b` | **ACCEPT** |
| 7 | `cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0` | `ca1cfb1112a4b1febab6f08829507fce108e52908a76103ba51e93d89aa329fe` | `9cad56ea24f9fd200973042e2fc1f55752f7e27c8dc2c65edc5602f6250314cd` | `0844830583fcd003f1fd48ca2d43b19245d50bc89f042fa4faeb13d2ede7a7c1` | **ACCEPT** |
| 8 | `d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca` | `ad97d91fef02b744d4300a06fb231b767c28e3f25e684a71e9c0a6c1dcd53b7e` | `d6c0c18647e21a7b652aa7a8146cda966dd8425d497eeb29f7bf7e3ebeed6e9b` | `4161d1c6d33fbe6a246665a04a0bcb9d34e0964cace1d3712e6790df7304f2e4` | **ACCEPT** |
| 9 | `fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7` | `dc776038a52e4b5b7d15ed05cedef62e94812d40cfc7392c69f19c3a67a50bb5` | `bfdbec3101a58e34b23372986256a4bb27c21fbc092550a3d8e1ccc192b2f032` | `354742e781b42cc390cbe6bf1a7581b3bb60d086cbca0ad732950d390b11e58e` | **ACCEPT** |

分數（只算本輪等價／整合／9 個新 subject 範圍）：correctness **10**／regression-safety **10**／coverage **10**。

## 逐項驗證（我自己從 git 與工具 library 重算，不是讀 brief）

### Ledger（dispositions）

- main 42 事件逐筆 JSON 等於工作樹前 42 筆；`version`／`policyVersion`／`live`／`helperEntries`／`proposals` 全等於 main。工作樹共 51 筆，eventId 無重複。
- 9 筆新事件：`action=revalidate`，`priorEvent` 都等於 main 該 censusId 現行 active 事件；`censusId／kind／fromEvidenceHash／targetRefs／contractRefs／witnessRefs／machineFindings／override` 九個欄位逐筆等於 prior，只換了 `eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`，`cross_model_review` 目前為 `null`（unsigned，待主責綁簽）。`reviewRefs` 換成新 canonical review 檔，跟 main 既有每輪 revalidate 的作法一致（每輪只放該輪 review）。
- source 的三筆未合事件 `6dce52ea…`、`8782fdf0…`、`c72a6900…` 在工作樹 dispositions 出現 0 次——沒有重播到 main。
- subjectManifestHash：我用 `hash = sha256(JSON.stringify(v,null,2)+"\n")` 重算 9 個 `subjectManifest`，九個值與 `prepare.log`、`revalidation-subjects.json` 逐筆相同，且後者的 eventId／subjectManifest 與工作樹 bytes 一致。

### Freshness

- 每筆 manifest 檔清單已排序、不含 dispositions 自己；每個檔的 hash 等於目前工作樹內容（9 筆皆 0 筆過期）。`policyVersion=raw-number-ast-v2`。
- resolution map：我直接用該樹 `scripts/lib/raw-number-source.mjs` 的 `reader`/`universe`（base=main、head=工作樹，照 checker 兩輪 extra 的算法）重算，head `resolutionHash`＝`b842472617e8c7e58673173d41881bebebe137ff21e38d262f4f5bd3ac35e9a9`，等於 9 筆 manifest 與 `raw-before-projection.json` 的 `inputs.resolutionHash`。main 自己的 resolution 重算＝`445ec80393e7…`，等於 9 筆 prior。
- resolution 差異 +7／−1 條 import 邊，跟 source 那輪完全相同，全部由原 #1533 產品造成（新檔 `ownerTargetReport.js` 的進出邊、`TradePanel→datetime`，及 `usePortfolioDossierActions` 改經 `ownerTargetReport` 不再直接 import `targetReportMerge`）。
- AsOf 三筆（AsOfLabel `parseAsOfMonthDay`）：16 個 subject 檔與 prior 完全相同、無增刪，只有 global resolution 變——就是 brief 說的「無檔變但 resolution 變」。
- D3 六筆（DashboardPanel `buildWeeklyHitRateHelper`，code-deleted）：166 個檔無增刪，hash 變的只有 `src/lib/targetEligibility.js`、`src/lib/targetReportMerge.js`。這兩檔是原 #1533 產品檔，blob＝source，且 main 從 oldBase 到現在沒碰過，所以變動完全來自本 PR、不是整合誤差。

### Closure（沒有移除、也沒有漏檔）

- 9 筆對 prior 都是 `removedFromPrior=[]`、`addedVsPrior=[]`。
- 我用 library `sourceClosure` 對「整個 subject 檔集合」、「unit＋contract＋witness＋TOOL_FILES＋package-lock＋targetRefs 種子」、「witness receipt 的 consumer module 與 dependencies（witness 模式）」三種起點各算一次，結果都已包含在 manifest 裡（缺 0）。也就是說新加的 import 邊沒有把 `ownerTargetReport.js` 等新檔拉進任何 subject 的依賴，collection 是封閉的。

### Oracle 與 override

- 9 筆 `oracleHash` 都等於 prior，也等於 `raw-before-projection.json` 在 head 算出的 `activeKLedger.oracleHash`；AsOf 三筆另外等於 source 那輪的 oracle。
- 改檔前投影：D3 六筆只有 `STALE_EVIDENCE`（warning），沒有其他機器 finding；AsOf 三筆是 `UNOBSERVABLE_ON_NULL`＋`STALE_EVIDENCE`，前者被擋只因為 checker 規定 override 要「已簽且新鮮」才接受。我把投影裡的 finding 去掉 `censusId/path/status/severity` 後重算 hash，三筆既有 override 的 `findingHash`、`positions` 都完全相符、`rationale` 在、positions 的檔都在 manifest 內——簽字後會被接受，override 本身沒改。

### 產品等價與整合

- source 範圍 19 檔＝candidate 範圍 19 檔（`candidate.patch` 檔清單一致，沒有多帶別的功能）。
- 14 個非整合檔（含新檔與舊 review 文件）index blob 逐一等於 source blob；其中 10 個既有檔我另查 main 從 oldBase 到 ff8f528d **都沒碰過**，新的 4 個在 main 不存在——所以拿 source blob 不會蓋掉 main 的任何改動。oldBase..main 三顆 commit（#1563 D3、#1573 chips、#1575 watchlist）碰到的 source 範圍只有 baseline、dispositions、package.json、composer、tap inventory 五檔，都另行整合。
- `package.json`：candidate 相對 main 只有原那一行（`check:target-provenance-writers` 多跑 `tests/hooks/manualTargetReport.test.jsx`），main 新增的 `check:dashboard-metric-meaning`、`check:watchlist-instrument-type`、`chips-day-completeness` 等全部保留。
- composer（反駁你的題目）：我用 `git merge-file`（main 為 ours、oldBase 為 base、source 為 theirs）做三方合併，**無衝突**且結果 bytes 等於 candidate index 版本。candidate 相對 main 只多 `targetDossiers: safeHoldingDossiers,` 一行。
  - 跨 persona：`safeHoldingDossiers` 在 main 仍是同一個定義（`Array.isArray(holdingDossiers) ? holdingDossiers : EMPTY_LIST`），就是 holdings、research、dashboard 等面板已在用的同一份當前組合 dossier；這行沒把別的組合資料帶進來，也已在該 `useMemo` 依賴陣列裡（main 本來就有）。
  - D3 daily/weekly：main 新增的 `confirmedMetricField(portfolioReadings, activePortfolioId, …)` 那幾段一行沒動。
  - main 既有功能：`tradeCapture` spread 在前、新欄位在後，`useTradeCaptureRuntime` 沒有同名 key；main 的 `tests/hooks/usePortfolioPanelsContextComposer.test.js` 與 harness 都不斷言 `trade` 的完整形狀，所以多一個欄位不會讓 main 的測試因 shape 變紅。結論：沒有跨 persona、沒破壞 D3、沒蓋掉 main 功能。
- baseline：`version／policyVersion／scope／entries／total／fileCount／families／perFile` 全等於 main（source 也沒改這些）；`fileCoverage` 相對 main 只變原 8 檔（7 改＋新 `ownerTargetReport.js`），434→435。main 自己改過的 16 檔 coverage 全保留。唯一重疊檔 composer 的 coverage `sourceHash`＝`b2756e9b…6b22`＝candidate 實際檔案 sha256（不是 source 的 `95cee301…`，也不是 main 的 `00d51ad0…`）。
- tap inventory（反駁你的題目）：相對 main 移除 3、加 5、0 筆內容變更；5 筆新增 entry 逐筆等於 source。移除的 3 個 `placeholder=如 205／如 3006／如 元大投顧、FactSet 共識` 就是 `ManualUpdateForms` 的 `tpVal／tpCode／tpFirm` 三個 input——在 candidate 它們仍在，只是原 PR 加了 `aria-label`（目標價（元）／股票代碼／券商），inventory 的識別優先序把 key 從 placeholder 換成 aria-label；scenario 四項完全相同。另 2 筆是新的報告日期／來源 input。main 獨有的 `dashboard-recent-hit-details-toggle`、`watchlist-type-select` 保留。結論：同三個 controls 改識別，不是隱藏刪除；`tap-first-negative.log` 也顯示預設 writer 先拒絕了這 3 個移除，沒有用 accept-removed。
- owner 邊界：candidate 不含 #1171 或 OCR／RSS／snapshot／import 的東西，產品 bytes 與 source 相同；不關 #1170 屬主責 PR 文字，Stage 2 再看。

## 界線（沒做的，不當作已驗）

- 沒跑原 raw ratchet CLI、完整 static、browser；witness 在 CI 的 rerun（`env.CI` 下 `runConsumerWitness`）也沒有手跑——由 Codex 提交後跑原 CLI 與新 required CI 證明。
- 簽字目前全是 `null`、canonical review `docs/reviews/2026-10-27-replacement-1533-main-ff8f528d-review.md` 目前是 3 行 placeholder；舊 `docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md` 沒被任何事件引用，只是歷史。綁簽、原文、三筆舊事件與還原法的披露，留到 Stage 2 對 committed head 驗。
- `verification-environment.json` 記錄 root lock sha256 `9f55787e…`（＝subject 內 package-lock hash）與 shared-deps lock `80191669…` 不同，只聲稱非 root 套件定義相同；這是驗證者環境 manifest，我沒有另外審。
- 沒驗 GitHub required protection、merge queue、任何 VM。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main ff8f528d424833f38815bd77cd553320f56a89fe. Original 42 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

## Codex history integration receipt

The three unmerged source events below remain in original PR #1533 / #1569, branch and immutable commit 0a6ef401f67b8950e3322b0f9d056f760060ef35; they are not replayed into this main ledger. Preserve all 42 main events and other fields, followed by nine newly reviewed revalidations.

| Original eventId | Original subjectManifestHash |
| --- | --- |
| 6dce52eab8dfedc5a33ef4b8e52ad5c9918b574d685b0f34d1c9f996509317a6 | 2fd58c3303d648974ff770e98c16776e36db4acf814b55871c3918be29fbe4e8 |
| 8782fdf022134ad55f39d838467ac7fc0d2b4d36df7e48bad1a82ebfe5fd46b9 | a361ea5af5c1a6e096324c7fca69557efe211c289d7c4778313c1642056fb73e |
| c72a6900249d57c9a97a6de229af8b2d41174cba223d3f3220740b408105cd6c | 8ffcece71aa320362a2b797cded149502a0ef360170e1415fa4816bf5df21fbd |

Restore the complete original events with `git show 0a6ef401f67b8950e3322b0f9d056f760060ef35:config/raw-number-ratchet-dispositions.json` (events indexes 15 through 17). The retained `docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md` is historical text: its ACCEPTs do not approve this new main; no new event uses it as evidenceRef.

## Codex scope and review disposition

Only owner delivery #1170 PR3a is carried forward; issue #1170 stays open. OCR/RSS/snapshot/import and #1171 remain outside this replacement. The three renamed inventory keys still identify the same inputs, and the two main-only controls are preserved.

Read the full Claude original and adopt its nine exact subject approvals and integration facts. A test not asserting the full object shape only describes that test; it does not prove general runtime safety. This narrow acceptance instead relies on original feature equivalence, the exact one-line addition to the unchanged main composer and the explicit source contracts; runtime verification remains the new required CI. No extra full-static/browser gate is introduced.

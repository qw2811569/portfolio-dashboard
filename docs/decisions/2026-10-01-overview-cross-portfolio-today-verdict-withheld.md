# 後台總覽不再印兩個組合的今日相對判斷；compare strip 退役（#1099）

> 🜕 **部分取代**：§4.5 第一點的 assets 保存／PNG 重生敘述已由 [repo image archive decision](./2026-10-13-repo-image-archive.md) 取代；歷史視覺稿定性與其他裁決仍有效。

- **日期**：2026-10-01(Thu)
- **狀態**：Adopted（本檔與 OVERVIEW LOCK 契約 5 先落地；程式改動在 #1099 PR-b，契約 5 於 PR-b merge 時生效）
- **觸發**：issue #1099。一日報酬用「今天的持股數量」回推昨天，今天才買進的部位會把買進前的漲跌算成組合報酬。HPI 鏈處理了 Dashboard hero 與 Daily；剩下後台總覽的 headline 仍拿兩個組合各自這樣算出的 `todayRetPct` 互相比較，印出「A 今天比 B 快」「B 今天更穩」。
- **設計共識**：`.tmp/overview-compare-1099/discussion.md` Round 1–8，Codex／Claude 兩方。Round 8 Codex 原文：「三維設計評分：correctness 10.0／regression-safety 10.0／coverage 10.0。LGTM。」「我明文簽署 Round 7 方案及上述 PR-a 範圍，保留事項：無。」
- **相關**：[2026-08-29-redesign-owner-decisions](./2026-08-29-redesign-owner-decisions.md) D7、D8；[2026-06-14-post-close-data-freshness-contract](./2026-06-14-post-close-data-freshness-contract.md) R4；[2026-09-09-holdings-price-index](./2026-09-09-holdings-price-index.md)；OVERVIEW LOCK（`docs/design-handoff/2026-06-09設計交接檔/project/v2/OVERVIEW-PAGE-DESIGN-LOCK.md`）契約 5。

## 1. 用戶裁決（原文）

問：「#1099 還差最後一塊：後台總覽裡『今天比另一組（我／示範乙）快／更穩』這句，用的是當下持股算的今日報酬……但你 8/29 的 D7 裁決說『後台總覽先不動、先把單人功能做完善』。要怎麼處理？」

答（2026-10-01）：**「現在小修：拿掉這句比較（推薦）」**。該選項的說明：只修正可能誤導的那句，沒有可比的證據就不說誰快；不加任何跨組合新功能；需要先寫 OVERVIEW 的設計契約再改程式；修完 #1099 才能關。

## 2. 與 D7 的關係

D7 說後台總覽（`overview` viewMode）「先不動」，意思是**不開發跨組合新功能**。本檔是拿掉一個可能錯的相對判斷，不新增功能；用戶已明示這個例外。D7 本身不推翻，仍然有效。

## 3. 為什麼這些句子不能留

以下行號以 main `3d32fb89` 為準。

- **比較句**（`src/lib/overviewCompare.js:86-112`）：兩組的 `todayRetPct` 都是「Σ(今日漲跌 × 今天的股數) ÷ Σ(現值 − 今日損益)」（`src/hooks/usePortfolioDerivedData.js:249-264,283-284`，經 `:1470` 進總覽）。今天才買進的部位會把買進前的漲跌算進去（#1099 組成偏差）。兩組各帶自己的偏差，相減之後誰快誰慢可能整個顛倒。沒有「兩組同一觀察日、都已 admitted」的可比證據，就不比。
- **更新承諾**（`:163-164`「今日對比資料還在更新 · 補齊後會自動切換口徑」）：承諾一個之後不會出現的比較，也違反 freshness R4。
- **休市句**（`:157-162`）：`isMarketClosedDay`（`:117-124`）把交易日 09:00 前與 13:30 後也當成休市，所以交易日收盤後也會印「今日休市」，字面不對。
- **盤前句**（`:165-166`）：09:00 前走的是休市分支；開盤時段沒有今日報價的組合又會先被丟掉（`:21-28`；`todayHasPriceData` 只來自 `usePortfolioDerivedData.js:1473`），所以現行資料下實際到不了（Codex Round 2）。
- **填位句**（`:223-233`「N 組先擺一起看」「這裡先看跨組合節奏」）：只重述組合數，沒有判斷依據。
  依 D8（巨大頁名那一條）的判準，大字版位要承載資訊，沒有資訊就不放。

逐句挑要留哪句，每一句都有自己的問題，所以改成**總覽 headline 不再從 compare strip 取任何文字**。

## 4. 裁決

1. 總覽 headline（`overview-dashboard-headline`）只有兩個來源，依序：待處理事件 → 重複部位；兩者都沒有就**不渲染**（`OverviewHeader` 以 truthy 判斷，`src/components/overview/OverviewPanel.jsx:128,254-274`）。總資產與其餘區塊照常。
   - **空資料分支照舊**：沒有組合，或沒有持股且總值為 0 時（`OverviewPanel.jsx:713-743`），`OverviewHeader` 收到的 headline 寫死為 `null`，待處理事件與重複部位只在下方清單呈現。這個分支從沒印過比較句，不屬於本案；空分支要不要也顯示事件 headline，是另一個 UX 問題，本案不改。
2. `OverviewPanel` 的 `compareStrip?.insightText` 後備入口（`OverviewPanel.jsx:745-751`）移除。
3. **runtime compare strip 整條退役**：`buildDashboardCompareStrip` 與只供它用的 helper、`usePortfolioPanelsContextComposer.js` 的計算與傳遞（`:9,311-333,491,527,740`）、`OverviewPanel`／`DashboardPanel` 的 `compareStrip` prop（`DashboardPanel.jsx:1967` 本來就只解構、不渲染）、`usePortfolioDerivedData.js:258-259` 的過時註解。理由：拿掉 headline 後它沒有任何 reader；只拆一半會留下一個「配對兩組 `todayRetPct`」的 producer，最容易被日後接回比較句。這是刪除，依鐵律 17 已經過 Codex 跨模型複審（Round 4 同意退役，Round 8 簽署）；PR-b 的 receipt 另帶 `cross_model_review` 欄。
4. 以後若要做跨組合比較：另寫 decision 與 admission 契約（兩組同一觀察日的可比證據），並修改 OVERVIEW LOCK 契約 5。**不因 HPI 可用就自動開啟。**
5. `docs/portfolio-spec-report/` 是混合目錄，本檔只定性其中的**歷史視覺稿**：
   - `pages/*.html` 與由它們 render 的預覽 PNG 是 2026-Q2 的 mockup，不是現行 UI。HTML portal 已 archive（`docs/NOW.md:71`），`pages/*.html` 與 `assets/` 留著給 render scripts 用。其中 `pages/dashboard.html:48-52` 仍有同一句比較，`assets/mockup-dashboard-preview.png`、`assets/mobile-dashboard-preview.png` 可由 `scripts/render-portfolio-report-previews.mjs` 從它重生。兩者都不改寫、不重生，以免歷史紀錄失真。
     - 2026-10-13(Tue) 註記：本點 assets 留給 render scripts 與兩張 PNG 可重生的兩句，由 [repo image archive decision](./2026-10-13-repo-image-archive.md) 取代；原圖已封存，腳本只寫 ignored run，歷史視覺稿定性與不改寫裁決不變。
   - 同目錄的其他檔不在這個定性裡：`sa.md`／`sd.md` 是 `docs/specs/` SA／SD 的 publish mirror（見兩檔檔頭）；`tokens.css` 仍是 `npm run theme:sync` 的來源（`scripts/sync-theme-from-canonical.mjs:9-14`）。
   - `docs/README.md` 與 `docs/specs/INDEX.md` 的入口照上面的分法改寫。歷史 audit（例如 `docs/audits/2026-04-25-r147-multi-llm-qa.md`）保留原證據，不改。
6. #1099 在 PR-b merge 後關閉。

## 5. 鐵律 11 五欄

**INVARIANT**：後台總覽，以及任何由總覽資料組出、使用者讀得到的 surface，不得輸出兩個組合之間的今日相對判斷或差值（誰快、誰更穩、節奏接近、今日差距 pp），也不得有「更新中／補齊後切換」類承諾。反例：兩組 `todayRetPct` 為 0.72／0.61 時，畫面若出現「快」「更穩」「今日差距」即違反。

**DISCOVERY**（main `3d32fb89`；第一條的輸出依檔案合併行號）：

```
$ git grep -n -E '今天比|今天更穩|今日差距|節奏接近|今日對比資料還在更新|補齊後會自動切換' HEAD -- src api public agent-bridge-standalone scripts docs/portfolio-spec-report archive pages assets tests ':!*.png' ':!*.pdf'
docs/portfolio-spec-report/pages/dashboard.html:50,51
src/lib/anxietyMetrics.js:212,214,220,222
src/lib/overviewCompare.js:91,100,101,109,110,160,164,174
tests/components/dashboardPanel.test.jsx:1165,1166,1175
tests/e2e/mViewCompareStrip.spec.mjs:89
tests/hooks/useAppWorkflowRuntimes.test.jsx:480
tests/lib/overviewCompare.test.js:30,44,45,59,139

$ git grep -n -E 'buildDashboardCompareStrip|buildOverviewDashboardHeadline|compareStrip|insightText|deltaPp|deltaText|summaryText|todayRetPct' HEAD -- api public agent-bridge-standalone scripts docs/portfolio-spec-report archive pages assets | wc -l
0
```

第二條的 0 筆只代表這些 roots 的 tracked source 沒有 symbol 引用；報告頁是手寫字面，要靠第一條字面搜尋。這是 source 結論，不是 live 部署結論。以 selector 讀 headline 的 script／e2e 見 §7。

**SURFACES**（當時的盤點紀錄；現行 gate 範圍見 §6）：

| producer                                                              | 文字／欄位                                          | sink                                                                                | 類型       | 處置                                           |
| --------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------- | ---------------------------------------------- |
| `buildCompareInsight`（`overviewCompare.js:86-112`）                  | 快／更穩／節奏接近                                  | `buildOverviewDashboardHeadline`（`:196-207`）→ composer → `OverviewPanel` headline | HTML       | 移除（strip 退役）                             |
| `buildDashboardCompareStrip` 的部分資料、休市、盤前分支（`:157-167`） | 更新承諾、今日休市、盤前                            | 同上                                                                                | HTML       | 移除                                           |
| 同上（`:173-183`）                                                    | `deltaPp`、`deltaText`、`summaryText`（含今日差距） | 無渲染 consumer；`DashboardPanel` 收 prop 未用                                      | non-render | 移除                                           |
| `buildOverviewDashboardHeadline`（`:223-233`）                        | N 組先擺一起看、這裡先看跨組合節奏                  | headline                                                                            | HTML       | 移除，改為不渲染                               |
| `OverviewPanel.jsx:745-751`                                           | `compareStrip?.insightText` 後備                    | headline                                                                            | HTML       | 移除                                           |
| `docs/portfolio-spec-report/pages/dashboard.html:50-51` → 兩張 PNG    | 同一句比較                                          | 靜態 HTML、生成圖                                                                   | 歷史視覺稿 | 不改；定位見 §4.5                              |
| `src/lib/anxietyMetrics.js:212,214,220,222`                           | 今天比大盤 proxy 快／慢                             | 無 runtime consumer（`config/unreachable-src-modules.json:75`）                     | distinct   | 與大盤比，不是跨組合；gate 以行級 ALLOWED 放行 |
| `DashboardPanel.jsx:650` hero「較昨日收盤」                           | 單組 `todayRetPct`                                  | hero                                                                                | distinct   | 單組值、不是兩組相對判斷；本檔不動             |

**BOUNDARY_MATRIX**（PR-b 測）：`buildOverviewDashboardHeadline` × 事件數 {0, 1, N} × 重複部位 {0, N} × 組合數 {1, 2, 3}；外加今日資料狀態：兩組皆有（差 >0、<0、0、|差|<0.05）×{盤中、收盤後、假日}；一組 `todayHasPriceData:false`；兩組皆 null；`todayRetPct` 為 `'1.5'`／`true`／`[1.5]`／`Date`／NaN／Infinity／空字串／缺欄位。不變式：輸出只可能是事件句、重複部位句或 `null`；任何格都不得含比較、差距、更新承諾或休市字樣。DOM：`overview-dashboard-headline` 只出現事件句、重複部位句或不存在；即使硬塞一個帶 `insightText` 的舊 `compareStrip` prop，也不得進 DOM。空資料分支（沒有組合，或沒有持股且總值為 0）× 待處理事件非空：headline 不存在，`PendingItems` 仍顯示。

**MUTATION_EVIDENCE**（PR-b，由 Codex 驗，實作者不得自證）：還原 `bothLoaded → buildCompareInsight → headline`、還原 `OverviewPanel` 的 `compareStrip?.insightText` 後備、還原「N 組先擺一起看」，各有 distinguishing input，貼 targeted RED → 還原後 GREEN。gate 自測見 §6。

## 6. 審查範圍與機械 gate（分開寫）

- **人工審查範圍**：§5 INVARIANT 適用於所有使用者讀得到的 surface，包括日後新增的 renderer 與新措辭。這部分靠 review 對照 INVARIANT 把關。
- **機械 gate 可偵測的子集**：`check:no-cross-portfolio-today-verdict`（PR-b 新增，接 `verify:local:static`）只擋三類：
  1. `src/` 內的退役 symbol：`buildDashboardCompareStrip`、`compareStrip`、`overviewCompareStrip`。
  2. `src/` 內的已知字面：今天比、今天更穩、今日差距、節奏接近、今日對比資料還在更新、補齊後會自動切換。沒有任何豁免行。（原本 ALLOWED 以「路徑＋精確行內容」放行 `src/lib/anxietyMetrics.js` 的 4 行大盤 proxy；2026-10-08 #1098 退役該模組時一併移除 ALLOWED。）
  3. `tests/e2e/` 內的退役 symbol 與 `dashboard-compare-(strip|summary|insight)` testid 殘留。
  - 自測：原句注入 → 紅；重新 import `buildDashboardCompareStrip` → 紅；原本被放行的大盤 proxy 行（含放回舊路徑）→ 紅（#1098 後）。
- **不宣稱**：換說法（例如「今天領先」）、alias 相減、新 renderer 都擋不住。DOM witness 與 mutation 只證明列出的路徑。gate 的成功訊息照這個範圍寫。
- **不要求改寫的紀錄**：`docs/portfolio-spec-report/pages/*.html` 與其預覽 PNG（歷史視覺稿，§4.5）、`docs/audits/` 與 `docs/archive/` 裡既有的歷史紀錄。它們是紀錄，不是產品畫面。排除的是「改寫它們」這個要求，不是宣稱這些目錄裡沒有現行檔案。

## 7. PR 切法

- **PR-a（docs only，本檔所在的 PR）**：本 decision；`by-topic/product.md` 主條目、`by-topic/ui-fidelity.md` 交叉引用、主索引數量；OVERVIEW LOCK 契約 5（PR-b merge 時生效）；`docs/design-handoff/2026-04-30-dashboard-architecture-and-content.md` 的 §1 headline 來源與 `data` 狀態、§2 derived 清單，以及把誤列的 compare strip 卡移出清單；`docs/README.md`、`docs/specs/INDEX.md` 的報告頁入口照 §4.5 的分法改寫。
- **PR-b（code＋tests＋gate）**：§4 的程式改動、BOUNDARY_MATRIX 單元測試、`tests/design-fidelity/overview.test.jsx` 契約 5 斷言（含空資料分支）、§6 gate，以及下列 reader 處置：
  - `tests/e2e/b5FreshnessDogfood.spec.mjs`：拿掉 builder import 與 `props.compareStrip`，不傳 `dashboardHeadline`，斷言 headline count 為 0；測試名改成描述 as-of 與非盤前的目的；把 375×667 的 `overview-summary-metrics-grid` `gridTemplateColumns` 斷言從 mView 搬進來。這是 component harness，不驗完整 app 路由，receipt 照寫。
  - `tests/e2e/bugHunt.spec.mjs`：`firstExisting` 移除 `dashboard-compare-strip` 候選，保留另外兩個；刪掉 mobile compare strip 分支（刻意退役的東西缺席不是 bug）。
  - `tests/e2e/mViewCompareStrip.spec.mjs`：整支刪除。鐵律 17：Codex Round 4 有條件簽（先把唯一有效的 375px 斷言搬走），Round 6／8 接受搬到 b5 的方案。
  - `scripts/capture-coercion-receipt.mjs:981`、`tests/e2e/globalTapTargets.spec.mjs:153`：總覽載入 marker 從 headline 改成 `overview-summary-metrics-grid`，`overview-empty-state` 為另一支；等待要容許 loading skeleton 過渡。
  - `tests/lib/overviewCompare.test.js`、`tests/hooks/useAppWorkflowRuntimes.test.jsx`、`tests/components/dashboardPanel.test.jsx` 依新契約改寫。

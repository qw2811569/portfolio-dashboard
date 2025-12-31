# 持倉看板互動介面重設計 · Spec

**原始版本**：2026-04-28 Round 19 收斂草案（Round 1-20 multi-LLM 研究產出）
**本次重錨**：2026-08-29 · 依今日 code 逐行重驗（HEAD `34c4d3f1`，`git status --porcelain src/` 空 = 工作樹與 HEAD 一致）
**狀態**：🟢 可動工 · 27 個定位點全部重錨完成 · 8 條需用戶拍板的問題已隔離到 §6（其中 Q4 已由 owner D5 決定，見該題）

**主入口**：[`../research/dashboard-redesign/INDEX.md`](../research/dashboard-redesign/INDEX.md) ｜ **Round notes**：[`../research/dashboard-redesign/rounds/discussion.md`](../research/dashboard-redesign/rounds/discussion.md) ｜ **Pattern matrix**：[`../research/dashboard-redesign/pattern-matrix-v1.md`](../research/dashboard-redesign/pattern-matrix-v1.md) ｜ **給用戶的白話現況**：[`./2026-08-29-redesign-status.md`](./2026-08-29-redesign-status.md)

**前置文件**：

- [`./2026-04-18-portfolio-dashboard-sa.md`](./2026-04-18-portfolio-dashboard-sa.md) — System Analysis（⚠️ 它自己 :142 寫「正式 IA 為 8 頁」，不是舊 spec 引的 9 tab）
- [`./2026-04-18-portfolio-dashboard-sd.md`](./2026-04-18-portfolio-dashboard-sd.md) — 元件 / state owner / data flow

---

## 0. 重錨摘要（先讀這節）

### 0.1 🜕 記號的意思

本檔用 **🜕** 標「2026-04-28 寫下、今天已被 code 推翻」的段落。**原文不刪**：被推翻的整段配方原文存在 [附錄 A](#附錄-a2026-04-28-原文存查被推翻段落)，每段附「為什麼被推翻」。刪掉會讓四個月後的人重犯同一個錯。

### 0.2 這次改掉的五個結構性假設

| #   | 舊 spec 的假設                                                   | 今天的事實                                                                                                                         | 影響                                                                                                                                                                   |
| --- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 有 6 個 route page，`src/pages/` + `useRoute*Page.js` 是實作骨架 | **route 這個概念不存在**。`src/pages/` 目錄無此檔案、`src/App.jsx` 只有 45 行且 `<Route>` 零命中、`grep BrowserRouter src/` 零命中 | 舊 §2 整節作廢，改以**面板**為單位重寫（本檔 §2）                                                                                                                      |
| 2   | 9 tab 已鎖死                                                     | **7 個 flat tab**（`src/lib/navigationTabs.js:9-25`），`research` 的 label 已是「籌碼」                                            | 「9」這個數字沒有活著的來源；連被引為權威的 `sa.md:142` 都寫 8 頁（2026-08-29 的快照；owner D5（2026-08-31 落地）後 `buildPortfolioTabs()` 回 9 個，見 §4.4 NAV-9TAB） |
| 3   | mobile 不抄 bottom tab bar                                       | **bottom tab bar 早就做出來了**，且比 spec 早兩天進 code                                                                           | 見 §4.5 · U 條                                                                                                                                                         |
| 4   | 唯一 CTA 色是 cyan `#5DD9F7`                                     | **cyan 零存在**（`grep -ri 5DD9F7 src/` = 0）。唯一強調色是橘 `#EC662D`                                                            | 見 §4.5 · D 條                                                                                                                                                         |
| 5   | typography 是離散階（display-lg 56px 等）、mobile 斷點 768       | 今天是**流體 clamp**，且 hero 的 mobile step 在 **640px** 不是 768                                                                 | §3.1 / §5 重寫                                                                                                                                                         |

### 0.3 27 個定位點的死活統計

| 狀態      | 數量 | 是誰                                                                                                        |
| --------- | ---- | ----------------------------------------------------------------------------------------------------------- |
| ✅ 已完成 | 4    | AA+DD · RitualStepStrip(F→) · J · P                                                                         |
| 🟢 還在   | 6    | L · EE · X · Z · Y · S                                                                                      |
| 🟡 搬家   | 8    | W · Q · C · HERO-PAD · V · HERO-MOBILE · L-MOBILE · MOTION-60                                               |
| 🔴 死了   | 9    | BB · H · FF · B · D · U · T · NAV-9TAB · ROUTE-6（NAV-9TAB 是 2026-08-29 的分類，D5 後前提已成立，見 §4.4） |

逐條台帳在 §4。**每一行的 file:line 都在 2026-08-29 用 `sed -n '<n>p'` 當場驗過**；**11 處**與上一輪盤點不符的已在 §4.6 列出並更正。

### 0.4 本次的驗證方法，以及沒驗到的

**驗了什麼**：所有 file:line 用 `sed -n '<n>p'` 逐行印出原文比對；所有「零命中／唯一／N 個」量詞逐條 `grep` 反證；所有引用的 commit 用 `git log -1` 確認存在與日期；`git status --porcelain src/` 為空，所以工作樹的 `src/` 與 HEAD `34c4d3f1` 一致，行號對 main 也成立。

**沒驗到的（別把本檔當這些的依據）**：

- **沒開瀏覽器、沒跑任何測試**。本檔全部是靜態 code 讀取。任何 React/runtime 行為（尤其 EE 的「手機開不出 palette」）依鐵律 5 開單前要真裝置點過
- **沒逐檔驗 `tests/design-fidelity/` 8 支是否都以 light token 斷言**（見 §4.2 Y）
- **沒盤 `src/components/ops/` 的掛載點**、`Toast` 的 provider 位置、`useAppRuntime.js`（640 行）的 `panelsData` / `panelsActions` 完整欄位形狀
- 工作樹有大量其他 in-flight 改動（含未追蹤的 `OVERVIEW-PAGE-DESIGN-LOCK.md`），但都不在 `src/` 內

**這裡原本有一個負面宣稱，它是錯的**（2026-08-29 複審抓到，已更正）：

原文寫「`watchlist` / `events` 在 app 內**沒有任何入口**」，依據是 `grep -rn "setTab('events')" src/` 零命中。**那個 grep 問錯問題了**——入口不一定長成 `setTab('events')`。實際活著的鏈：

- `src/components/overview/DashboardPanel.jsx:2177` 掛 `MorningNoteSection`，傳 `onHandoff`
- `src/components/reports/MorningNoteSection.jsx:371` 的事件列 `onClick` 呼叫 `onHandoff(resolveEventHandoff(e))`（button 帶 `data-testid="morning-note-event-row"`）

所以 **`events` 從概覽的晨間筆記進得去**。（以下是 2026-08-29 的狀態；owner D5（2026-08-31 落地）後 `watchlist` 與 `events` 都是導覽列上的分頁，見 §2.1。）`watchlist` 當時仍未找到 in-app 入口，但依同一個教訓，這句話只寫成「**我用下列方式找過、沒找到**」而不是「不存在」：`grep -rn "setTab('watchlist')" src/` 零命中、`grep -rn "watchlist" src/components/overview src/components/reports` 只命中型別與文案。

**教訓**：「某東西不存在」是全稱句，一次 grep 證不了它。這一條差點讓 Q4（兩個孤兒面板怎麼辦）建立在錯誤前提上。

---

## 1. Frame Inversion（保留 · 入口更新）

### 1.1 三大 Inside Contract 是 spec 的 anchor

**不是**「外部 finance dashboard pattern 直接套」，**是**「用 pattern 強化既有 contract」。這條策略判斷今天仍成立，只有程式入口需要換：

| 既有 Contract        | 🜕 舊 spec 寫的入口                           | 今天的入口（已驗）                                                                                                                                                     | 對應 mission  |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **HoldingDossier**   | `src/hooks/useRoute*Page.js` + Holdings 元件 | `src/components/holdings/HoldingsTable.jsx:843`（`'aria-expanded': expanded,` 行內展開）+ `src/components/holdings/HoldingDetailPane.jsx:1985`（`role="dialog"` 抽屜） | #2 漸進披露   |
| **AccuracyGate**     | `DashboardPanel.jsx:777` + sa.md:497         | `src/components/common/AccuracyGateBlock.jsx:28`（已抽成共用元件）+ `src/lib/accuracyGateDisplayConfidence.js:1-47`                                                    | #3 散戶教學   |
| **OperatingContext** | `useRouteOverviewPage.js:18`                 | `src/components/common/OperatingContextCard.jsx:347`（`nextActionLabel &&`）· :362 渲染                                                                                | #1 Zero-click |

> 🜕 舊入口三條全部指向已刪除的檔案（commit `20e5cf55` `refactor(runtime): delete retired route family`，2026-07-27）。

### 1.2 Pattern 是「強化工具」不是「替代品」（保留）

| Outside Pattern       | 強化哪個 Contract                | 今天狀態                    |
| --------------------- | -------------------------------- | --------------------------- |
| L Accordion           | HoldingDossier 漸進展開          | 🟢 還在                     |
| Q Vertical color-bar  | HoldingDossier 雙編碼類別        | 🟡 搬家（通道已被損益佔用） |
| N Target-range slider | HoldingDossier 成本 vs 市價      | 未在本次 27 點內            |
| DD AccuracyGate hint  | AccuracyGate 視覺化              | ✅ 已完成                   |
| AA AI insight tag     | AccuracyGate 後的呈現            | ✅ 已完成                   |
| W Per-card micro-copy | OperatingContext.nextActionLabel | 🟡 搬家                     |
| X Health score badge  | OperatingContext 狀態符號化      | 🟢 還在（動作沒做）         |
| CC StaleBadge         | OperatingContext 新鮮度層        | 未在本次 27 點內            |

---

## 2. 面板配方（取代 🜕 舊「6 Route Page Spec」）

> 🜕 **舊 §2 整節作廢**。原文存 [附錄 A](#附錄-a2026-04-28-原文存查被推翻段落)。作廢理由：它以「route page」為組織單位，而 route family 已在 `20e5cf55` 一次刪光（`src/pages/` 10 支 .jsx、`useRoute*Page.js` **10 支**、`src/lib/routeRuntime.js`），`src/App.routes.jsx` 另在 `ccdfad57` `refactor(runtime): enforce retired route shell absence` 被刪且**加了 gate 擋它回來**（`scripts/check-runtime-entry.mjs`，掛在 `package.json` 的 `verify:local:static`）。照舊 §2 動工的第一步就會去找不存在的檔案。

### 2.0 今天的 IA 事實（四個數字互相不等 · 別用單一數字描述）

- **10 個 panel**：`src/components/AppPanels.jsx:235-296` 的 `panelRegistry`（`grep -c "scope: '"` = 10）
- **9 個 tab**（2026-08-31 起，owner D5）：`src/lib/navigationTabs.js` 的 `buildPortfolioTabs()`
- **6 個 mobile bottom bar 格**：5 tab（`Header.jsx:200` 白名單）+ 1「更多」
- **1 個 viewMode**：`overview`（後台總覽，跨組合唯讀，不是 tab）

~~差集要記住：**`watchlist` / `events` 有 panel、有 URL、沒有 tab**（`useAppShellUiState.js:19-20` 的 back-compat key），nav 上點不到，且 `tabPersistence` 白名單不收它們 —— 停在那裡重整會被彈回舊 tab。~~ **owner D5（2026-08-31 落地）後已不成立**：兩者都在 `buildPortfolioTabs()` 的 9 個 tab 裡；`src/hooks/useAppShellUiState.js` 的 `PATH_DRIVEN_TAB_KEYS` 與 `src/lib/tabPersistence.js` 都從這個 builder 推導，所以導覽點得到、這兩個 key 也被接受（這是讀 source 的結論，沒有另外實測重整）。

### 2.1 `dashboard` 面板（tab 標籤「看板」，桌機顯示「首頁」）

**這是舊 §2.1「Overview · 持倉總覽」的今日對應物** —— 不是今天的 `overview` panel。搞錯會做到錯的面板上。

- 載體：`src/components/overview/DashboardPanel.jsx`，由 `AppPanels.jsx:236-241` 掛 `panelKey: 'dashboard'`
- 已存在：poster hero（`:926` `'data-testid': 'dashboard-poster-hero'`）· sunburst 光暈（`:942`，=P pattern）· confidence chip（`:1039`，=AA+DD）· 四格 helper micro-copy（`:875` `:886` `:899` `:906`，=W）· 兩顆 hero CTA（`:1375` `.btn primary` / `:1386` `.btn ghost`）
- 待做：W 的 registry 統一（§4.3）· KPI strip 每格 micro-copy（`KpiCards.jsx:202` 的 `KpiCard` 沒有 helper 欄位）· HERO-PAD 數值決議
- 設計鎖：`DASHBOARD-PAGE-DESIGN-LOCK.md`，改完跑 `npx vitest run tests/design-fidelity/dashboard`

### 2.2 `holdings` 面板

- 載體：`src/components/holdings/HoldingsPanelChunk.jsx`（lazy chunk）→ `:1012` `<HoldingsTable`
- 已存在：行內 accordion（`HoldingsTable.jsx:843`，=L）· 左緣色條（`:874-884`，但編碼的是**損益方向**不是產業，=Q）· segmented 檢視切換（`HoldingsPanel.jsx:135` + `src/index.css:614` 的 active 整塊填色，=H 的行為）
- 待做：Q 的產業編碼要另找通道（左緣已被佔）· L 的 `<DisclosureCard>` 抽取（先收斂兩套 idiom）· accordion vs full-screen drawer 的取捨表（L-MOBILE）
- 設計鎖：`HOLDINGS-PAGE-DESIGN-LOCK.md`

### 2.3 `log` 面板（交易日誌）

- 載體：`src/components/log/LogPanel.jsx`，`AppPanels.jsx:284-289`
- 已存在：巨型排版位 `.trade-log-title`（`src/index.css:6306-6313`，`clamp(54px, 7.2vw, 92px)/900`），但**版位給了編輯式標題**（`LogPanel.jsx:830-836` 的 `heroTitle`），頁名降級成 11px kicker（`:891`，=C）
- 🜕 舊 §2.3 的「`+` 按鈕 → S Calculator 全螢幕」**在這頁沒有落點**：`grep -c 新增 src/components/log/LogPanel.jsx` = 0，新增交易一律走 `/trade` wizard
- 待做：C 的頁名版位歸屬（需先改 LOCK，見 §6 Q7）
- 設計鎖：`LOG-PAGE-DESIGN-LOCK.md` 第 1 條逐字鎖死四種標題文案

### 2.4 `daily` 面板（收盤分析）

- 載體：`src/components/reports/`，`AppPanels.jsx:266-271`
- ✅ ritual step strip 已完成，且是 **2 步不是 3 步**：主路徑 `DailyRitualStep.jsx:15`（被 `DailyWaitingState.jsx:19` / `DailyPartialState.jsx:24` / `DailyReadyState.jsx:8` 三處 import），legacy fallthrough 是 `DailyV3RitualSurface.jsx:48` 由 `DailyReportStateRouter.jsx:465` 掛
- 🜕 舊 §2.4 畫的「1 Daily Report ─ 2 Analyze ─ **3 Stress**」第三步已被明文禁令刪除（`DAILY-PAGE-SPEC.md:327`「不要把步驟卡改回 3 個」·`UI-UX-SPEC.md:703`「永遠 2 步驟、永遠不加壓力測試」）。**不得回填。**
- confidence chip 第二個 surface 在 `DailyReadyState.jsx:694`

### 2.5 `research` 面板 → 實際渲染 `ChipsPanel`（籌碼）

**這格是全 repo 最容易寫錯 spec 的一點**，三層名字互相錯位：

- tab key = `research`（`navigationTabs.js:21`）
- tab label = `籌碼`（`CHIPS_NAV_LABEL`）
- 渲染元件 = `ChipsPanel`（`src/components/chips/index.js:2`），`AppPanels.jsx:272-277`
- ErrorBoundary title 硬寫 `'籌碼面'`（registry 裡唯一不走 `errorBoundaryCopy` 的例外）
- URL `/chips` 被 alias 回 `research`
- `src/components/research/` 目錄已刪（`20e5cf55`）

> 🜕 舊 §2.5「全組合研究 · weekly brain-evolution ritual」**沒有宿主了**。它引的 `useResearchWorkflow.js` / `knowledgeEvolutionRuntime.js` 那條線所依附的頁面在 `20e5cf55` 一併消失，`src/stores/brainStore.js` 也不存在。這節不是「搬家」是「無家可歸」——要做得先答 §6 Q5。

有一支專職 gate 守這裡的文案：`npm run check:chips-navigation-copy`。

### 2.6 `news` 面板（情報）+ 兩個曾經 nav 點不到的面板（D5 後各有分頁）

- 載體：`src/components/news/NewsPanel.jsx`（232 行）→ `:204` `h(CanonicalNewsSurface, {` → `InformationTimelineSection`
- 🜕 舊 §2.6 的「FF Filter-first rail」**canonical path 上零載體**。唯一還有 rail 的 `NewsFeedSection.jsx:86` 檔頭 `:2` 就寫 `@deprecated Sprint D / A8 (2026-05-11): retired surface`，`grep NewsFeedSection src/` 扣掉自身後零命中，只有兩支 legacy 測試撐著
- 今天實際的控制只有 `NewsTimelineControls.jsx:15` 的 `InformationSegmentedControl`（文字流/時間軸）
- ~~**兩個 nav 點不到的面板**~~ **2026-08-31 已解**：`watchlist` 與 `events` 被折進「情報」是 D5 之前的形狀，兩者現在各有自己的分頁
  - `events` **有 in-app 入口**：概覽的晨間筆記事件列 → `MorningNoteSection.jsx:371` 的 `onHandoff(resolveEventHandoff(e))`（2026-08-29 更正：本節原本寫「只能深連結進入」，是錯的）
  - （2026-08-29 時）`watchlist` **沒找到** in-app 入口；D5 後它是導覽列上的分頁（找法：`grep -rn "setTab('watchlist')" src/` 零命中、`grep -rn watchlist src/components/overview src/components/reports` 只命中型別與文案）。這句是「我這樣找過沒找到」，不是「不存在」
- 設計鎖：`NEWS-PAGE-DESIGN-LOCK.md`

### 2.7 `overview` 面板（後台總覽 · viewMode 不是 tab）

- 進入點：Header 的「後台總覽」鈕 → `usePortfolioManagement.js` 的 `openOverview`，跨組合**唯讀**視圖
- 進去後 Header 整條 nav 與 bottom bar 都不渲染
- 載體：`OverviewPanel.jsx:770` `h(ConcentrationDashboard, ...)` —— X pattern 的分級來源 `getRiskMeta` 就住在這條線上
- ⚠️ 它的設計鎖 `OVERVIEW-PAGE-DESIGN-LOCK.md` **目前未進版控**（`git ls-files` 只回 6 份，磁碟上 7 份）。引用它當契約前要先 commit，否則別人 checkout 找不到檔案

### 2.8 `trade` 面板（上傳成交）

- ✅ 四步序號 wizard 已完成（`TradeWizard.jsx:484` `trade-step-indicator`，steps `:31-36` = `1 · 上傳` / `2 · 解析` / `3 · 預覽` / `4 · 完成`，=J）
- 手動建單在 `TradeWizardStep1Upload.jsx:195` `<div className="trade-manual-grid">` —— 這才是 S pattern 該升級的地方

---

## 3. Cross-cutting 設計 token

### 3.1 🜕 Typography Scale — 舊的離散階與今天的流體體系不相容

> 🜕 舊 §3.1 列了 `text-display-2xl: 96-120px / 800` 等 8 個離散階（原文見附錄 A）。今天 code 走的是 **clamp 流體**，兩者無法逐項對應：

| 今天的實際 token      | 值                                         | 位置                                                                  |
| --------------------- | ------------------------------------------ | --------------------------------------------------------------------- |
| `.hero-num`           | `var(--fs-hero, clamp(96px, 17vw, 240px))` | `src/index.css:1744`                                                  |
| `.hero-num`（mobile） | `clamp(64px, 20vw, 92px)`                  | `src/index.css:5155-5157`（在 `@media (max-width: 640px)` 內，:4781） |
| `.hero-num--dense`    | `clamp(72px, 12vw, 168px)`                 | `src/index.css:1758-1760`（觸發條件是**位數多**不是視窗寬）           |
| `.display-headline`   | `clamp(58px, 5.8vw, 92px)`                 | `src/index.css:1807-1809`                                             |
| `.trade-log-title`    | `clamp(54px, 7.2vw, 92px)`                 | `src/index.css:6306-6313`                                             |
| `--fs-display-xl`     | `clamp(56px, 7.5vw, 104px)`                | `src/index.css:119`                                                   |
| `.caps`               | `var(--fs-caps, 11px)` + uppercase         | `src/index.css:232-239`                                               |

**陷阱**：`--fs-hero` 全 repo **零處定義**（只有兩處 `var()` 使用），所以永遠走 fallback。想在 mobile 改 hero 字級，覆寫 `--fs-hero` 是最小手術，但要先跟 DASHBOARD LOCK 對齊。

### 3.2 🜕 Color Discipline — 這節整段被推翻，見 §4.5 · D 條

> 🜕 舊 §3.2 寫 `accent-info: cyan #5DD9F7 ish /* 1 個 CTA */` 並要「砍掉現有多色階」。原文見附錄 A。

**今天的權威**：`docs/design-handoff/2026-06-09設計交接檔/project/v2/DESIGN-SYSTEM.md:38-40`

```
  /* === Accent · 唯一強調色 === */
  --cta: #ec662d; /* 主橘 · 正向、CTA、highlight */
  --cta-soft: #c8884a; /* 燙金 · 警示、AI miss、weight=高 */
```

「唯一強調色」這個詞在 `docs/` 底下只有本 spec 自己在用（5 次，全在本檔）；`DESIGN-SYSTEM.md:38-40` 是它的權威來源但用詞不同。`src/theme.js:239` 有一條同義的 code 註解：`// 唯一可亮的是 cta 主橘 · 不准被多色稀釋`。

**token 鏈只有一條有 gate**：

- 鏈 A（權威）：`docs/portfolio-spec-report/tokens.css` → `scripts/sync-theme-from-canonical.mjs` → `src/theme.generated.js:17` `cta: '#EC662D',` → `applyThemeVars()` → CSS var。gate = `npm run theme:check`，已掛 `verify:local:static`
- 鏈 B（**無 gate**）：`src/index.css` 的 `:root` 是手抄的第二份 token 表，值目前一致但**沒有任何 script 比對兩者**
- 第三份副本：`AppShellFrame.jsx` 的 shell-scoped `<style>` 又抄了一次字型 var，註解自承靠人工同步

**這是今天 token 體系最大的破口**，任何改色的 spec 動作都要連帶處理鏈 B。順帶：`check:no-deprecated-tokens` 只擋 `C.lavender` / `C.choco` 兩個名字，不擋 hardcode 色碼 —— cyan 之所以歸零是自然汰除，不是有牙齒的 gate 在守。

### 3.3 Layer Discipline（保留 · 落點換）

每面板三層仍成立：Layer 1（≤ 5s）1 hero + 3-5 KPI + 1-2 alert · Layer 2（5-30s）accordion / drawer / 同頁 inline · Layer 3（> 30s）full-screen drawer。

只有一處要改：舊版寫 Layer 3 = 「detail page」——**沒有 page 這個東西**，Layer 3 今天是 `HoldingDetailPane.jsx:1985-1992` 那種 `role="dialog"` + mobile `width: '100vw'` 的全螢幕抽屜。

### 3.4 Motion Discipline（保留 12 動效 · 節奏要收斂）

12 個 canonical 動效清單不變（其中「sunburst breath」已實作，見 §4.1）。要改的是 stagger：今天有**三套互不相干的節奏**（詳見 §4.3 MOTION-60），spec 該給的是統一的 `--stagger-step` token，不是「縮短到 60ms」。

`prefers-reduced-motion` 已全域降級（`src/index.css:5307`），這條不用再寫。

---

## 4. 27 個定位點 · 逐條台帳

> 欄位：**狀態** · **今天的載體 file:line** · **要改什麼** · **規模**。所有行號 2026-08-29 當場 `sed` 驗過。

### 4.1 ✅ 已完成（4 條）· 從待辦移除

| Pattern                  | 做掉它的是誰                                                                     | 今天的載體                                                                                                                                                                                                                                                                                                                                                                                                                                 | 剩下什麼                                                                                                                                                            | 規模    |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| **AA + DD**              | decision `docs/decisions/2026-05-07-v2-accuracy-gate-display-confidence.md`      | `src/lib/accuracyGateDisplayConfidence.js:1-47`（CLEAN 92 / STALE 86 / FALLBACK 78）· `DashboardPanel.jsx:832` 算 · `:1039` 渲染 `editorial-confidence-chip` · gate 本體抽成 `AccuracyGateBlock.jsx:28`，被 **8 個元件** import（HoldingsPanel / HoldingDetailPane / DashboardPanel / DailyReadyState / RitualModeCard / AIInsightSection / DailyAnalysisCtas / DailyReportStateRouter；另有 `common/index.js` barrel 與 2 支 lib 提到它） | 原動作 = 0。**殘留（新的一條，不是原條）**：chip 只出現在 dashboard headline 與 `DailyReadyState.jsx:694`，舊 §2.2 持倉 accordion 與 §2.6 情報卡兩個 surface 還沒接 | small   |
| **RitualStepStrip (F→)** | commit `7b877393`（2026-05-04）`refactor(reports): extract DailyV3RitualSurface` | 主路徑 `DailyRitualStep.jsx:15` · legacy `DailyV3RitualSurface.jsx:48`                                                                                                                                                                                                                                                                                                                                                                     | **不要動**。第三步（壓力測試）是明文禁令                                                                                                                            | none    |
| **J**（NumberedTabs）    | commit `a8f8d698`（2026-05-09）                                                  | `TradeWizard.jsx:484` `<div className="trade-step-indicator" aria-label="成交流程">`，steps `:31-36`                                                                                                                                                                                                                                                                                                                                       | 只剩序號沒零填成 `01.` 的 cosmetic 差異。**建議不做**                                                                                                               | trivial |
| **P**（SunburstHero）    | commit `4dd8bc9f`（2026-04-30）                                                  | `DashboardPanel.jsx:942` `h('div', { className: 'editorial-sunburst' }),` + `src/index.css:1568`（雙層 radial-gradient + `editorial-breath` 7s）                                                                                                                                                                                                                                                                                           | 別重造元件。位置是首頁 poster hero，不是舊 spec 說的「總曝險 hero」——那個版位不存在                                                                                 | none    |

四條的元件名在 code 裡全部零命中（`grep -rnE 'RitualStepStrip|NumberedTabs|SunburstHero' src/ tests/` = 0）——**做出來的形狀跟 spec 命的名不一樣，這正是四個月沒回寫造成的假待辦**。

### 4.2 🟢 還在（6 條）· 載體原地，動作多半沒做

| Pattern                   | 今天的載體                                                                                                                                   | 要改什麼                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 規模     |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **L**（Accordion）        | `HoldingsTable.jsx:843` `'aria-expanded': expanded,`（在 `HoldingRow` 內，同物件有 `role: 'button'` / `onClick` / `onKeyDown`）              | `<DisclosureCard>` 四個月**零進度**（`grep DisclosureCard src/ tests/` = 0）。但規模比舊 spec 寫的大：今天**兩套 idiom 並存** —— 手刻 `aria-expanded`（HoldingsTable / DailyReportSummary / DailyReportSections / SameDayDiffCard / WatchlistRow / HoldingsFilterChipBar / SilentDropLogBadge / Header）與原生 `<details>`（Daily 系列 / EventsGroupSection / EventsTimeline / PrincipleCards / ErrorBoundary），合計 **18 個檔案**（`grep -rl aria-expanded src/components/` 10 + `<details>` 8，去重後 18）。⚠️ 這 18 支裡 `CmdKPalette` 的 `aria-expanded` 是 combobox 不是 disclosure、`NewsFeedSection` 是死碼，真正要收的約 16 支。**先選一套再談抽元件** | medium   |
| **EE**（CmdK hint）       | `CmdKPalette.jsx:271`（快捷鍵 legend，在 `:135` 的 `!isMobile && !open` 三元 render 分支內）                                                 | palette **內部**的引導已做完（`:247` placeholder、`:269-271` legend、`:401` 空結果引導）→ 這半標完成。真正開著的是 palette **外**的可發現性，而且是 bug 不是 polish：**mobile 完全沒有入口**（FAB 有 `!isMobile` gate，`openPalette` 在 src/ 無其他消費者），唯一路徑是實體鍵盤 ⌘K。但 `:269-270` 的 mobile 專屬文案證明 mobile 被當成要用得到                                                                                                                                                                                                                                                                                                                  | small    |
| **X**（Health score）     | `Base.jsx:197` `export function Badge({ children, color = 'default', ... })` + `ConcentrationDashboard.jsx:7` `function getRiskMeta(risk) {` | `healthScore` 在 src/ **零命中**，動作沒做。但方向要改：Badge 已有 9 色分級色票，**不需要再加 `healthScore` prop**；缺的是「指標→等級」映射沒有共用出口（`getRiskMeta` 是檔案內私有 function）。另需裁決 `PortfolioHealthCheck.jsx` —— 它有「投組健檢」語彙但**零 render site**，只有一支測試 render 它                                                                                                                                                                                                                                                                                                                                                         | medium   |
| **Z**（IllustrationHero） | 無                                                                                                                                           | 仍然沒有，**而且要掛的主體也不存在**：它要掛在「持倉健康度 hero」，而那正是 X 沒做出來的東西。今天唯一插畫資產是 `EmptyState.jsx:39` 的 **4 組** 96×96 空狀態線稿（`viewBox: '0 0 96 96'` 命中 4 次），語意不同，別當它是 Z 的載體。**Z 不該跟其他項平行排程**                                                                                                                                                                                                                                                                                                                                                                                                  | redesign |
| **Y**（Dark mode）        | `index.html:2` `<html lang="zh-TW" data-theme="light">` + `src/index.css:124` `[data-theme='light']`                                         | 掛鉤點已長出來，但阻礙在 pipeline 結構性單主題：`scripts/sync-theme-from-canonical.mjs:28` 的 `extractRootBlock()` 只抓 `:root`，canonical tokens.css 裡 dark / `prefers-color-scheme` 零命中。三段工程：(a) canonical 加第二 palette + generator 支援多 block + checksum、(b) 補 `[data-theme='dark']` role token、(c) toggle + 持久化。另有 `tests/design-fidelity/` 8 支測試要一起處理（`ls` 實數 8：a11y-css / chips / daily / dashboard / holdings / log / news / overview；它們是否逐一斷言 light token 我沒逐檔驗，標為**待確認**）                                                                                                                      | redesign |
| **S**（Calculator）       | `TradeWizardStep1Upload.jsx:195` `<div className="trade-manual-grid">`                                                                       | calculator 沒有：今天是 6 欄一般 input，無大字級、無數字鍵盤、無 qty×price 即時運算。**入口也要改寫**：舊 spec 把 S 掛在交易日誌的 `+` CTA，但 LogPanel 沒有新增鈕。正確寫法是「/trade step 1 的手動逐筆升級成 calculator 模式」                                                                                                                                                                                                                                                                                                                                                                                                                                | medium   |

### 4.3 🟡 搬家（8 條）· 載體還在但位置或語意漂了

| Pattern             | 漂移                               | 今天的載體                                                                                                                                                                                                                                 | 要改什麼                                                                                                                                                                                                                                                                                                                                                                                             | 規模    |
| ------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| **W**（micro-copy） | `:512` → `:875`                    | `DashboardPanel.jsx:875` `helper: todayPnlForMetric == null ? '先看持倉總值' : '即時報價推估',`（同陣列另三格 `:886` `:899` `:906`）                                                                                                       | 三件：(1) helper registry **併進既有的 `src/lib/copyTokens.js`**（commit `a06f918a` 已蓋好同型 registry + `SoftStateMessage` + lint rule），不要新開檔；(2) 四格 helper 改成從 registry 取（目前是 inline 字串加兩支 local builder）；(3) `KpiCards.jsx:202` 的 `KpiCard` 簽名**沒有 helper 欄位**，這格是真的沒做要加 prop。⚠️ 語意也漂了：spec 時代是解釋型 micro-copy，今天四條全變成資料來源標籤 | medium  |
| **Q**（色條）       | `:517` → `:874-884`                | `HoldingsTable.jsx:874-884`（`width: 8` / `borderRadius: 999` / `background: barColor`）· `:820` `const barColor = getHoldingRowToneColor(rowTone)` · 語意在 `:167` / `:180`                                                               | **左緣色條已蓋好，但編碼的不是產業是損益方向**（up/down/warning/flat）。直接加產業色 = 同一視覺通道雙重編碼，正是 Q 要避免的反面。兩條路：(a) 保留損益色條，產業改走 meta 行的 `IND_COLOR` 小色點 + icon；(b) 明文決議色條改編產業、損益另找通道。**建議 (a)**。icon 兩條路都還是零                                                                                                                  | small   |
| **C**（巨型頁名）   | 「沒有」→「版位被佔」              | `LogPanel.jsx:891` `<div className="caps trade-log-kicker">交易日誌 · TradeLog{logCountSuffix}</div>`                                                                                                                                      | **不是新建元件**：巨型排版位每頁都有（`.trade-log-title` `src/index.css:6306-6313`、`.display-headline` `:1807-1809`），但 v2 把版位給了編輯式標題（`LogPanel.jsx:830-836`），頁名降到 11px `.caps` kicker。動作是「要不要讓頁名奪回版位」，而 LOG LOCK 第 1 條逐字鎖死四種標題文案 —— 元件反而是最小的一塊                                                                                          | medium  |
| **HERO-PAD**        | 96px → 64/88 · 58/64               | `DashboardPanel.jsx:934` `paddingTop: isMobileFold ? 58 : 64,`                                                                                                                                                                             | 改兩個數字即可對齊 spec，但 DASHBOARD LOCK 管這個 hero。⚠️ 別誤認 `src/index.css:102` 的 `--cta-scroll-safe-margin-top: 96px`，那是捲動安全邊距                                                                                                                                                                                                                                                      | trivial |
| **V**（右下浮動）   | 「Watch/Help」→「⌘K」              | `CmdKPalette.jsx:140` `className="cmd-k-fab"`                                                                                                                                                                                              | 右下浮動槽**已存在但被佔用**：56px fixed 圓鈕裝的是全局搜尋，且 `!isMobile` 手機不出現。Help 今天是 Header 內一般按鈕（`Header.jsx:567` `'data-testid': 'onboarding-help',`），Watch 沒有浮動入口。要加必須先解衝突：桌機撞 cmd-k-fab，手機撞 88px bottom nav                                                                                                                                        | medium  |
| **HERO-MOBILE**     | 離散階 → 流體 clamp                | base `src/index.css:1744`；**真正的 mobile step 在 `src/index.css:5155-5157`**（`@media (max-width: 640px)`，:4781）                                                                                                                       | 舊 spec 的兩個前提都不成立：斷點不是 768 是 640，字級不是離散 56px 是 `clamp(64px, 20vw, 92px)`。改法是覆寫 `--fs-hero`（今天零處定義，永遠走 fallback）                                                                                                                                                                                                                                             | trivial |
| **L-MOBILE**        | 「accordion 取代 modal」→ 兩者並存 | `HoldingsTable.jsx:843`（accordion，含 320ms `grid-template-rows` 動畫）+ **仍在的 modal** `HoldingDetailPane.jsx:1971` `position: 'fixed',` `:1985` `role="dialog"` `:1986` `aria-modal="true"` `:1992` `width: isMobile ? '100vw' : ...` | accordion 那半做了，modal 沒被取代。改寫成「哪些 surface 該 accordion、哪些保留 full-screen drawer」的取捨表                                                                                                                                                                                                                                                                                         | medium  |
| **MOTION-60**       | 一套 → 三套並存                    | `src/index.css:1647` `animation-delay: 80ms;`（`.delay-1`..`.delay-5` = 80/160/240/320/400，**不在任何 media query 內**）· `HoldingsTable.jsx:870` `${Math.min(rowIndex, 8) * 60}ms` · `NewsTimelineViews.jsx:159` `* 28}ms`               | 60ms 已經存在但在錯的地方（逐列、且桌機手機都套）。spec 要改成「統一 `--stagger-step` token + mobile 覆寫」，否則改了 `.delay-*` 也管不到 HoldingsTable                                                                                                                                                                                                                                              | small   |

### 4.4 🔴 死了（9 條）· 載體沒了

> 這 9 條是 2026-08-29 的分類。NAV-9TAB 在 owner D5（2026-08-31 落地）後前提已成立（見該列），所以今天真的死了的是 8 條。

| Pattern                      | 死法                           | 刪除 commit                                                                                                                                                                                                                                          | 處置                                                                                                                                                                                                                                                                                                                                                                   | 規模     |
| ---------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **BB**（Heat map）           | 元件 + 資料層一起沒了          | `20e5cf55`（2026-07-27）`refactor(runtime): delete retired route family` —— 刪 `src/components/research/SeasonalityHeatmap.jsx`（664 行）與 `src/lib/seasonalityMetrics.js`，同 commit 連帶刪 `HoldingsRing.jsx` / `HoldingsByStrategyBreakdown.jsx` | **建議砍掉這格**。「分布視覺化」整條線是萎縮不是搬家；`ConcentrationDashboard` 的產業分布是單投組 HHI 條列，**不能當 BB 的載體**。要重開得先答「跨投組對照掛哪一頁」（舊 spec §2.5 自己把 BB 踢出全組合研究頁卻沒說掛哪）。順手清孤兒：`tests/e2e/mobileNavScrollEnd.spec.mjs:136` 仍導向不存在的 `/portfolio/me/research`、`:138` 仍斷言已刪元件的 testid             | redesign |
| **H**（Split-tile focus）    | **死了兩次**                   | (1) `/research` 被 `/chips` 取代 `7aa3a6c3`（2026-06-10）；(2) 檔案本體刪除 `20e5cf55`                                                                                                                                                               | **要重新設計**。行為活著但散在兩個互不知情的地方且形狀不同：`HoldingsPanel.jsx:135 SegmentedControl`（active 態由 `src/index.css:614` 整塊填 ink）與 `NewsTimelineControls.jsx:15 InformationSegmentedControl`（inline style 自刻一份）。而且 spec 要的切法（個股/ETF/現金）今天不存在，持倉分類走 chip bar 不是 tile。先決定新宿主，再把兩份 segmented 收斂成共用元件 | redesign |
| **FF**（Filter-first rail）  | canonical path 上零載體        | 搬到死碼：`718ae33f`（2026-05-11）後 `NewsFeedSection.jsx:2` 標 `@deprecated ... retired surface ... new wiring must NOT depend on it`                                                                                                               | **要重新設計**。唯一 rail 在 `NewsFeedSection.jsx:86`，production 零 importer。⚠️ 舊 spec 的動作（「擴展到桌機 sticky」）**在 2026-04-28 當天就已經是錯的** —— 桌機 sticky 那時就有了。要做得在 `CanonicalNewsSurface` 上新建（可參考死碼設計但不能 import），並同時裁決那兩支 deprecated 檔刪不刪（**鐵律 17：刪除裁決要跨模型複審**）                                | redesign |
| **B**（左 sidebar）          | 從沒做過，且目的已死           | 目的（「6 route 永遠在場」）隨 `20e5cf55` 消失                                                                                                                                                                                                       | **建議砍掉**。`grep -rni sidebar src/` = 0。今天佔這位子的是 `Header.jsx:1938-1953` 的水平 `<nav aria-label="主要分頁">`（2026-08-29 時 7 格，D5 後 9 格；`overflowX: auto`，沒有「更多」鈕）。要做 sidebar = 改 AppShellFrame 版面骨架 + 搬 Header nav + 重談寬度，且**得先寫 DESIGN-LOCK**                                                                           | redesign |
| **D**（1 cyan CTA）          | 兩個子主張都被推翻             | —                                                                                                                                                                                                                                                    | 見 §4.5                                                                                                                                                                                                                                                                                                                                                                | none     |
| **U**（不抄 bottom nav）     | 做出來的正是它說不要做的       | —                                                                                                                                                                                                                                                    | 見 §4.5                                                                                                                                                                                                                                                                                                                                                                | none     |
| **T**（4-action quick grid） | 從沒做過                       | —                                                                                                                                                                                                                                                    | **要重新設計，而且掛靠頁名先要修**：`grep -rniE 'quickaction\|quick-action\|action-grid\|四宮格' src/` = 0。最接近的是 `DashboardPanel.jsx:1375/:1386` 的 flex 兩顆按鈕，不是 4 格 grid。舊 spec 寫「Overview only」在今天會指到跨組合唯讀的 overview viewMode —— 它真正指的是今天的 `dashboard` tab                                                                   | redesign |
| **NAV-9TAB**（9 tab 已鎖死） | 2026-08-29 前提失效；D5 後成立 | —                                                                                                                                                                                                                                                    | ~~刪掉這個前提~~ **2026-08-31 更新：前提已成立**。owner D5 把觀察股與事件追蹤還成獨立分頁，`buildPortfolioTabs()` 現在回 **9 個**，是唯一活的 tab 來源。`buildGroupedPortfolioTabs()`（曾在 `:34-75`）與 D5 相反且 src/ 零 importer，已隨該 PR **刪除**——不要再照這一格去找它。當時被引為權威的 `sa.md:142`「正式 IA 為 8 頁」也已被 D5 推翻                           | none     |
| **ROUTE-6**（6 route 配方）  | 概念本身不存在                 | `20e5cf55` + `ccdfad57`（後者**加了 gate 擋它回來**）                                                                                                                                                                                                | **整節換掉**（已做，見 §2）。`react-router-dom` 還在 `package.json` 但沒掛任何 Router，只有 **2 個元件**防禦性地用 `useInRouterContext` 探測（`TradeWizardStep4Apply.jsx:57` / `HoldingsPanelChunk.jsx:331`）。詞彙要用 **panel / surface**，數字要對 10 個 panel                                                                                                      | redesign |

### 4.5 ⚠️ 兩條 spec 與現實走反方向的

這兩條特別列出來，因為它們不是「過期」——是 **spec 明文說 A，code 做了 not-A**。這比行號漂移嚴重：照 spec 動工會去拆掉正在用的東西。

#### U · spec 說「不抄 bottom tab bar」，bottom tab bar 早就在跑

- 🜕 舊 §5 原文：「不抄 bottom 4-tab nav（U pattern · 9-tab 已鎖死）」
- 今天：`src/components/Header.jsx:1771` `className: 'mobile-bottomnav',` —— `position: fixed; bottom: 0; zIndex: 50` 的 `<nav data-testid="mobile-bottom-tab-bar">`，`gridTemplateColumns: 'repeat(6, minmax(0, 1fr))'` = 5 個 primary tab（`Header.jsx:200` 白名單 `dashboard/holdings/daily/research/news`）+ 1 顆「更多」抽屜（overflow `trade/log`，`:201`）
- 它還升格成 design token：`src/index.css:89` `--mobile-bottom-nav-height: 88px;`，被 `AppShellFrame` 與 `.route-content` 拿去墊 padding
- **關鍵時序**：commit `87f02a8b` `fix(mobile): add bottom tab navigation` 日期 **2026-04-26**，比 spec 的 2026-04-28 早兩天 —— **這條在寫下的當天就已經是假的**
- 處置：刪掉禁令，改寫成現況描述 + 待收斂項。今天有**兩個不同來源的高度常數**：`--mobile-bottom-nav-height: 88px`（`src/index.css:89`）與 `Header.jsx:119` 的 `calc(70px + env(safe-area-inset-bottom))`（給兩個 mobile sheet 用）。**沒有共同來源，是待收斂的 token**

#### D · spec 說「1 個 cyan CTA」，cyan 不存在且 CTA 不只 1 個

- 🜕 舊 §3.2 原文：`accent-info: cyan #5DD9F7 ish /* 1 個 CTA */`；舊 §5 原文：「D: 1 cyan CTA per page」
- 今天：`grep -ri 5DD9F7 src/` = **0**。唯一強調色是橘 `src/theme.generated.js:17` `cta: '#EC662D',`
- 「1 CTA per page」也被推翻：`DashboardPanel.jsx:1375` `.btn primary` 與 `:1386` `.btn ghost` 同一個 hero 出兩顆；`DESIGN-SYSTEM.md` 定義了 `.btn.primary` / `.btn.cta` 兩種 cta 色按鈕，並給的是**橘色用量百分比預算**而不是「1 個」
- 處置：spec 不再自立一套 color token，改引 `DESIGN-SYSTEM.md:38-40`。cyan 歸零是自然汰除**不是 gate 守出來的**（`check:no-deprecated-tokens` 只擋 `C.lavender` / `C.choco`），所以若真要禁 cyan 回流得另外裝 gate

### 4.6 上一輪盤點的行號更正（本次逐行複驗抓到）

| 項                            | 上一輪寫的                        | 實際                                                                                            | 證據                                                                         |
| ----------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| L-MOBILE 載體                 | `HoldingsTable.jsx:846`           | **:843**                                                                                        | `sed -n '846p'` → `        style: {`；`grep -n aria-expanded` → 唯一命中 843 |
| HERO-MOBILE 載體              | `src/index.css:1744`              | :1744 是**桌機 base rule**；mobile step 在 **:5155-5157**（`@media (max-width: 640px)`，:4781） | `sed -n '5155,5157p'`                                                        |
| BB 孤兒測試                   | `mobileNavScrollEnd.spec.mjs:133` | goto 在 **:136**，testid 斷言在 **:138**                                                        | `grep -n`                                                                    |
| C · `.display-headline` clamp | `src/index.css:1808`              | 選擇器 :1807、font-size **:1809**                                                               | `sed -n '1806,1812p'`                                                        |
| C · `.trade-log-title` clamp  | `src/index.css:6306`              | 選擇器 :6306、clamp **:6310**                                                                   | `sed -n '6306,6316p'`                                                        |
| C · LogPanel heroTitle 字串   | `LogPanel.jsx:830`                | 宣告起 :830、字串 **:836**                                                                      | `sed -n '835,836p'`                                                          |
| FF · canonical 入口           | `NewsPanel.jsx:196`               | import :11、render **:204**                                                                     | `grep -n CanonicalNewsSurface`                                               |
| L-MOBILE · modal 100vw        | `HoldingDetailPane.jsx:1995`      | fixed :1971 · dialog :1985 · aria-modal :1986 · testid :1988 · **100vw :1992**                  | `grep -n`                                                                    |
| 「不准被多色稀釋」出處        | 稱 repo 內零命中                  | **`src/theme.js:239`** 有這條 code 註解（`docs/` 內確實零命中）                                 | `grep -rn`                                                                   |
| DESIGN-LOCK 份數              | 7 份                              | 磁碟 7 份，**`git ls-files` 只有 6 份**（OVERVIEW 未追蹤）                                      | `git ls-files`                                                               |
| `useRoute*Page.js` 支數       | 12 支                             | **10 支**                                                                                       | `git show --diff-filter=D --name-only 20e5cf55`                              |

---

## 5. Web vs Mobile 分流（重寫）

### 5.1 🜕 舊 §5 的三條前提全錯

原文見附錄 A。錯在：(1) 「加左 sidebar = 6 route 永遠在場」——sidebar 零命中、route 不存在；(2) 「不抄 bottom tab bar」——已存在（§4.5 U）；(3) 「Mobile ≤ 768px」——JS 與 CSS 走不同斷點，且 hero 的 mobile step 在 640。

### 5.2 今天真正的斷點事實

**斷不斷點的權威在 JS，不在 CSS**：

```
src/hooks/useIsMobile.js:3
export const MOBILE_MEDIA_QUERY = '(max-width: 768px), (pointer: coarse) and (max-height: 500px)'
```

`useIsMobile()` 決定 Header 走 desktop 分支還是 mobile 分支（桌機水平 nav vs bottom tab bar），以及切頁滑動動畫 class。這是 `matchMedia` 不是 CSS。

`src/index.css` 去重後的實際斷點值：**360 / 600 / 640 / 641(min) / 760 / 768 / 1080 / 1100**，外加三個非寬度查詢（`hover:none + pointer:coarse`、`prefers-reduced-motion`、`pointer:coarse + max-height:500px`）。CSS 側只有一條鏡像了 JS 的複合條件。

index.css 以外還有斷點：`AppShellFrame.jsx` 內嵌 `@media (max-width: 768px)`（與 `index.css` 的 `.route-content` 是同一件事的兩份實作）、`EventsTimeline.jsx` 內嵌 **767**（全 repo 唯一）。

### 5.3 重寫後的分流條款

**桌機**

- 導覽：Header 頂部水平 `<nav>`，9 格（D5 前是 7 格），`overflowX: auto` 溢位，**沒有** sidebar、**沒有**「更多」鈕
- 桌機顯示的字**不是** `navigationTabs` 的 label（走 `normalizeDesktopLabel` 覆寫）。D5 後的基礎字依序是：首頁 / 持倉 / 收盤 / 籌碼 / 情報 / 觀察 / 事件 / 上傳 / 日誌；**持倉與事件各自可帶徽章** ` · N`（`navigationTabs.js` 的 `holdingAlertCount`／`pendingEventsTodayCount` 為正才顯示，超過 99 顯示 ` · 99+`），情報沒有徽章（D5 前是 7 格：首頁 / 持倉 / 收盤 / 籌碼 / 情報[· N] / 上傳 / 日誌，當年的原文）—— `dashboard` 在 navigationTabs 叫「看板」，畫面上是「首頁」
- Hero padding：今天 64/88，spec 若要 96 需改 `DashboardPanel.jsx:934-935` 兩個數字 + 過 DASHBOARD LOCK
- 右下浮動槽：**已被 `cmd-k-fab` 佔用**（§4.3 V）
- CTA：改引 `DESIGN-SYSTEM.md` 的橘色用量預算，不寫「1 個」

**Mobile**

- 導覽：fixed bottom tab bar，6 格（§4.5 U）。**不要再寫「不抄」**
- 頂部 mobile header 只放標題列，**不含任何 tab**
- Hero：`clamp(64px, 20vw, 92px)`，`@media (max-width: 640px)`
- accordion 與 full-screen drawer **並存**，要一張取捨表（§4.3 L-MOBILE）
- stagger：待統一 token（§4.3 MOTION-60）

**待收斂的 token（兩處數值不一致，無共同來源）**：`--mobile-bottom-nav-height: 88px`（`src/index.css:89`）vs `calc(70px + env(safe-area-inset-bottom))`（`Header.jsx:119`）。

### 5.4 capture mode 是骨架的一等公民，不是測試 hack

`?capture=canonical` 會改變真實渲染：splash 立刻顯示（不 debounce）· `<html>` 打 `data-screenshot-parity-capture="1"` 並用 CSS 隱藏 cmd-K FAB / modal / onboarding tour / trade disclaimer · 完全不註冊 keydown listener（⌘K 失效）· CmdKPalette 不掛載 · **bottom tab bar 不渲染** · header 高度走另一組數值。

**本 spec 定義任何 mobile chrome 高度時，必須指明是 capture mode 還是一般模式。**

### 5.5 一個必須知道的死碼

`Header.jsx` 有個 `tabsBlock`（`className: 'seg'`），裡面同時實作了 mobile chip row 與 desktop flex row，但**沒有被渲染**（下方一行 `void tabsBlock`，全檔只有宣告與 void 兩處命中）。看起來像「還有一條 top tab row」的那段是舊 IA 殘骸。**重寫時不要把它當成活的 surface。**

---

## 6. Open Questions

### 6.1 舊 5 條的處置

| #   | 舊 Open Question                        | 處置                                                                                                              |
| --- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | AccuracyGate confidence chip 長什麼樣？ | ✅ **已被回答**（`docs/decisions/2026-05-07-...`）：百分比，且是資料品質推導不是模型 raw confidence。移出待答     |
| 2   | Health score 算法用什麼維度？           | 🔴 **仍待答**，見 Q2                                                                                              |
| 3   | micro-copy 模板庫要寫什麼？             | 🟡 **降級成工程題**：registry 併進 `src/lib/copyTokens.js`（已有同型基礎設施）。文案內容仍需 voice 判斷 → 併入 Q3 |
| 4   | dark mode 上線時程                      | 🔴 **仍待答**，見 Q1                                                                                              |
| 5   | 3D illustration 要不要做？              | 🟡 **前提已消失**：它要掛的 health hero 不存在。**先答 Q2 才有意義**                                              |

### 6.2 需用戶拍板的（只有用戶能決定的）

**Q1 · dark mode 做不做、什麼時候做**
為什麼只有你能決定：這是成本 vs 價值的商業判斷。工程上是三段結構性改動（canonical token 加第二 palette + generator 支援多 block + checksum、`[data-theme='dark']` role token、toggle + 持久化）再加 8 支畫面比對測試要一起處理，不是「加個開關」。
不決定會怎樣：`data-theme` 掛鉤點會一直半吊著；每次改 token 都要多想一次「以後要不要 dark」而不斷付猶豫成本。

**Q2 · 「持倉健康度」這個概念要不要做**
為什麼只有你能決定：這是產品語彙選擇 —— 要不要對散戶說「你的投組健康度 78 分」。這句話一旦說出口就是一種投資意見的表態方式，不是工程問題。
不決定會怎樣：X（health badge）、Z（插畫 hero）兩條連鎖卡住；`PortfolioHealthCheck.jsx` 這支死碼會繼續躺著（它有語彙沒有 render site），既不能刪也不能用。

**Q3 · micro-copy 的語氣模板**
為什麼只有你能決定：這是 voice。今天四條 helper 已經從「解釋型」漂成「資料來源標籤」（`即時報價推估`），這個漂移沒人決議過。
不決定會怎樣：registry 抽出來也只是把一堆不一致的文案集中放，不會變好。

**Q4 · `watchlist` 的歸屬**（2026-08-29 縮小：原本是「兩個孤兒面板」，`events` 已從此題移除）
**已決（owner D5（2026-08-31 落地））**：還它 tab 位，`watchlist` 與 `events` 都是獨立分頁（`docs/decisions/2026-08-29-redesign-owner-decisions.md` D5）。下面是當時的提問，留作歷史。
為什麼只有你能決定：這是 IA 取捨 —— 折進「情報」是刻意的（v2 IA 合併），但今天 `watchlist` 的結果是**深連結進得去、nav 點不到、也沒找到任何 in-app 入口**。要嘛承認它是 sub-surface 並給它一個入口與正確的返回行為，要嘛還它 tab 位。
不決定會怎樣：使用者存了 `/watchlist` 書籤，重整後被丟回別的 tab —— 這是今天就存在的 bug，但修法取決於產品意圖。
（`events` 不在此題內：它從概覽的晨間筆記進得去，`MorningNoteSection.jsx:371`。原本把它算進來，是因為那句「沒有任何入口」的負面宣稱只用一種 grep 就下了結論。）

**Q5 · 「全組合研究 / weekly brain-evolution ritual」還要不要**
為什麼只有你能決定：它的宿主頁面與 `brainStore` 在 `20e5cf55` 一起消失，等於這個功能被沉默地下架了。要復活是一個新功能的成本，不是修 bug。
不決定會怎樣：舊 spec §2.5 會一直掛著一個沒有落點的配方，每次讀 spec 的人都要重新發現一次。

**Q6 · 跨投組對照（BB heat map）掛哪一頁**
為什麼只有你能決定：舊 spec 自己把 BB 踢出全組合研究頁卻沒說掛哪，然後元件被刪了。今天唯一的跨組合視圖是 `overview` viewMode，但它是唯讀後台。
不決定會怎樣：BB 這格會一直以「redesign」狀態掛著，占著 backlog 卻無法排程。

**Q7 · 頁名要不要從編輯式標題手上奪回巨型版位（C pattern）**
為什麼只有你能決定：這是設計方向衝突。v2 handoff 刻意把巨型版位給了編輯式 headline（「所有成交，一覽到底。」），舊 spec 要的是巨型頁名。兩個都合理，但只能有一個。
不決定會怎樣：C 這格卡住，而且它牽動 6 份 tracked DESIGN-LOCK + 對應 fidelity test —— 越晚改成本越高。

### 6.3 不需要你決定的（這些我自己做）

明講出來，免得混進上面當假選項：

- **W 的 registry 併進 `copyTokens.js`**（不新開檔）、`KpiCard` 加 helper prop —— 既有基礎設施照抄
- **Q 的產業編碼改走 meta 行色點**（不搶已被損益佔用的左緣通道）—— 兩條路裡 (a) 明顯較優
- **L 的 idiom 收斂**（手刻 `aria-expanded` vs 原生 `<details>` 二選一）再抽 `<DisclosureCard>` —— 工程一致性問題
- **EE 的 mobile 入口**（Header 掛搜尋鈕接 `cmdk:open`）—— 這是 bug 不是功能決策
- **MOTION-60 統一 `--stagger-step` token**
- **HERO-PAD / HERO-MOBILE 的數值對齊**（走 LOCK 流程）
- **`src/index.css` `:root` 與 canonical tokens.css 的對齊 gate**（今天鏈 B 無 gate，是 token 體系最大破口）
- **BB / ROUTE-6 留下的孤兒測試清理**（`mobileNavScrollEnd.spec.mjs:136,138`）
- **`OVERVIEW-PAGE-DESIGN-LOCK.md` 進版控**
- **兩個 bottom nav 高度常數收斂成單一 token**

需要跨模型複審才能執行的（鐵律 17）：兩支 `@deprecated` news 檔（`NewsFeedSection` / `InformationContextBand`）與 `PortfolioHealthCheck.jsx` 的**刪除**裁決。

---

## 7. 動工順序建議

分三批，理由是依賴關係不是重要性：

**批 1 · 不卡任何人的（可今天開）**
W registry + KpiCard helper prop · EE mobile 入口 · MOTION-60 token 統一 · HERO-PAD / HERO-MOBILE 數值 · 孤兒測試清理 · OVERVIEW LOCK 進版控 · index.css `:root` 對齊 gate。

**批 2 · 要先收斂再動的**
L 的 idiom 二選一 → 抽 `<DisclosureCard>` → L-MOBILE 取捨表（三件事同一條線，不要並行）· Q 的產業色點 · H 的兩份 segmented 收斂 · bottom nav 高度 token 收斂。

**批 3 · 卡在 §6 的**
Q1 → Y · Q2 → X → Z · ~~Q4 → watchlist/events~~（D5 已決，兩者已有分頁）· Q5 → 舊 §2.5 · Q6 → BB · Q7 → C。

**每一批動 UI 前**：找對應 `*-PAGE-DESIGN-LOCK.md`（沒有就先寫）、reply 引契約段落原文、改完 `npx vitest run tests/design-fidelity/<page>`。

---

## 8. 變更紀錄

| 日期       | 變更                                                                                                                                                                                                                                                                                                           | by     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-04-28 | Round 19 spec 草案 · 整合 Round 1-18 全部研究                                                                                                                                                                                                                                                                  | Claude |
| 2026-08-29 | **依今日 code 重錨**。27 個定位點逐行 `sed` 複驗（4 已完成 / 6 還在 / 8 搬家 / 9 死了）；§2「6 Route Page」整節換成面板配方；§3.2 色彩改引 `DESIGN-SYSTEM.md`；§5 依實際斷點重寫；Open Question 1 標為已答、新增 Q4-Q7 四條結構問題；舊版被推翻段落標 🜕 並存查於附錄 A；更正上一輪 11 處行號／量詞報錯（§4.6） | Claude |

---

## 附錄 A：2026-04-28 原文存查（被推翻段落）

> 保留原因：這些是四個月前真實的判斷。刪掉的話，未來的人會在不知道「這條試過而且錯了」的情況下重新提案。每段附推翻理由。

### A.1 🜕 舊 §2「6 Route Page Spec」

**推翻理由**：組織單位（route page）在 `20e5cf55` 被整批刪除，`ccdfad57` 另加 gate 擋它回來。今天的組織單位是 panel registry。

原文六頁配方：**2.1 Overview 持倉總覽**（OperatingContext-driven hero：today P&L 大字 + counter-up 動畫、X health badge、AA AI insight 經 DD gate、`nextActionLabel`、top warnings 帶 CC Freshness 標；KPI strip 3-tile 曝險/持股數/流動性 各帶 W micro-copy；Layer 2 點 KPI 同頁 inline drawer 展開分布圖。明寫移除 O News + ticker chip，因 News/Events 分流）· **2.2 持倉**（G+H Split-tile 個股/ETF/現金整塊變色；Q list 每 row 產業色條+icon+code+name+損益+動作，點開 L accordion 內含 N target-range slider、M stacked ratings bar、AA+DD、CC StaleBadge）· **2.3 交易日誌**（C 巨型頁名；I section-header 按月大字；Q list 買↗綠/賣↘coral 雙編碼；R 純符號 hero +/-；點開 drawer slide-in；`+` 按鈕 D 1 cyan CTA → S Calculator 全螢幕）· **2.4 收盤分析**（盤後 single ritual 非 realtime；三步 ritual 軸「1 Daily Report ─ 2 Analyze ─ 3 Stress」對應 `useRouteDailyPage.js`；E hero 今日大盤強弱；AA「今天最該關注 1 檔」經 DD gate；M stacked ratings bar。明寫移除 F Time-Period Segmented）· **2.5 全組合研究**（weekly brain-evolution ritual：本週預測準度 % + 進化提案數 + AA 一句評語的 hero card；5-day prediction recap M stacked bar；Layer 2 進化提案 list 每條 L accordion 含證據/影響/Approve-Reject-Defer。對應 `useResearchWorkflow.js:255,349` + `knowledgeEvolutionRuntime.js`。明寫 G/BB 不在此頁）· **2.6 情報脈絡**（FF Filter-first rail mobile collapsed；I 按日 section header；E×N news card stack 含 O ticker chip、headline、AA「對你持倉影響」經 DD gate；動效 #8 staggered fade-in）。

逐頁的今日對應與缺口見本檔 §2.1-2.8。

### A.2 🜕 舊 §3.1 Typography Scale

**推翻理由**：今天是 clamp 流體體系，離散階無法逐項對應（見 §3.1 對照表）。

```css
text-display-2xl: 96-120px / 800   /* C 巨型 page title */
text-display-xl:  72px     / 800   /* E hero 主數字 */
text-display-lg:  56px     / 700   /* split-tile 內 KPI */
text-display-md:  40px     / 700   /* Layer 2 次主 */
text-body-lg:     18px     / 500
text-body-md:     14px     / 400
text-caption:     11-12px  / 500
text-tracking-wide-caps: 11px / 600 ALL CAPS
```

### A.3 🜕 舊 §3.2 Color Discipline

**推翻理由**：cyan 在 `src/` 零命中（全 repo 還有 3 個檔命中，都是研究筆記與本 spec 自己，非 runtime）；唯一強調色是橘 `#EC662D`，權威在 `DESIGN-SYSTEM.md:38-40`（見 §4.5 D）。

```css
accent-primary:  yellow   #E5D24A ish   /* 達標 / 主動作 highlight */
accent-warning:  coral    #E97250 ish   /* 警示 / 停損 / diff */
accent-info:     cyan     #5DD9F7 ish   /* 1 個 CTA */
neutral-50..950: 11 階                  /* 背景 + 文字 + border */
/* 砍掉現有多色階 bg-success / bg-danger 等 */
```

### A.4 🜕 舊 §4 實作優先級表（P0 / P1 / P2）

**推翻理由**：表裡 13 個 pointer 有 9 個指向已刪除的檔案或漂掉的行號；三層分類（P0 只需 polish / P1 需擴充 / P2 完全沒有）與今天的死活分布不符 —— P2「完全沒有」那一格裡有 3 個其實已經做完了。逐條重錨見 §4。

原文 P0：W `DashboardPanel.jsx:512` 抽 prop 統一接口 · L 多處分散 accordion 抽 `<DisclosureCard>` · BB `SeasonalityHeatmap.jsx:217` 改 portfolio distribution 變體 · EE `CmdKPalette.jsx` 加教學引導 hint。
原文 P1：H `ResearchPanel.jsx:424` 抽 `focused` prop · Q `HoldingsTable.jsx:517` 加產業色條 leftBorder + icon · X `Base.jsx:183` Badge + Concentration 加 healthScore 分級 prop · AA+DD `DashboardPanel.jsx:777` 加 inline confidence tag UI · FF `NewsPanel.jsx:633` mobile collapsed 擴展到桌機 sticky。
原文 P2（難度）：C `<PageHeroTitle>` 1 · F→ `<RitualStepStrip>` 1 · J `<NumberedTabs>` 1 · P `<SunburstHero>` 2 · Z `<IllustrationHero>` 2 · Y dark mode toggle + token 3 · S `<TradeCalculatorInput>` 3。

### A.5 🜕 舊 §5 Web vs Mobile 分流

**推翻理由**：三條前提全錯（見 §5.1）。

原文桌機：加左 sidebar nav（B）= 6 route 永遠在場 · Layer 1 hero zone padding 96px · D: 1 cyan CTA per page · V: 右下浮動 Watch / Help。
原文 Mobile（≤ 768px）：不抄 bottom 4-tab nav（U pattern · 9-tab 已鎖死）· Hero 縮 1 級（display-lg 56px）· T: 4-action quick grid（Overview only）· accordion 取代 modal · staggered fade 縮短到 60ms 間隔。

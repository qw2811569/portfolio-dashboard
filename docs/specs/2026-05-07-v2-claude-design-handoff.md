# v2 設計與架構升級交接文件

> 來源：Claude Design v2 session (2026-05-07) 給接手工程師 / Claude Code 的 handoff。
> 用途：本檔是 v2 美學工作（PR #16 + 後續）的 **canonical spec**。任何違反此文件的決策必須有覆寫紀錄並標註 supersede。
> 已 committed 至 repo：所有 v2 美學調整必須對齊本檔。

---

## 一、整體脈絡

v2 是「持倉看板」的設計稿，不是產品 MVP。目標是**完整呈現使用者每日 ritual**：開盤前看 → 盤中冷卻 → 收盤後分析 → 輸出 PDF 留檔。檔案結構（mockup 內部）：

```
v2/
├── index.html              # 主入口 · React + Babel inline · 7 個分頁
├── app.jsx                 # Shell · 7 tabs + 桌機/手機/並排切換
├── atoms.jsx               # 共用元件 · useCountUp, fmtMoneyTSX, sparkline
├── data.js                 # window.HOLDINGS / window.PORTFOLIO seed
├── styles.css              # 全域樣式 + 品牌色 + 手機 frame 修正
├── hero.jsx                # Layer 1 · Zero-Click Awareness
├── holdings.jsx            # Layer 2 · 持倉列表 + accordion
├── drawer.jsx              # Layer 3 · 持倉抽屜（HoldingDetailPane）
├── panes.jsx               # 5 大 pane: dashboard/holdings/daily/research/intel
├── timeline.jsx            # /情報 時間軸視角
├── trade-log.jsx           # /trade 上傳精靈 + /log 交易日誌
├── daily-report-print.html # ⭐ 8 頁 PDF 報告（純 HTML，會被 window.open）
├── design-canvas.jsx       # 用於探索的設計畫布（不是產品的一部分）
├── report-explorations.html# 兩款封面的 design canvas（探索用，不是產品）
└── report-styles/          # 兩款封面的 React 版（探索用，不是產品）
```

**關鍵理解：**

- `index.html` 是主產品，使用者真正會看到的 7 個分頁
- `daily-report-print.html` 是使用者按「輸出今日 PDF」會開的新分頁，**已經是純 HTML 寫死的**，不依賴 React
- `report-explorations.html` 和 `report-styles/` 是探索期留下來的 design canvas，**未來可刪除**，不是產品

---

## 二、設計系統決策（CRITICAL · 不要動）

### 2.1 品牌色

```css
--ink: #0b120e /* 主文字、深底 */ --ink-soft: #2a312e /* 次文字 */ --iron: #6b7672
  /* 弱文字、metadata */ --bone: #f4f1ec /* 米白底 · 用在 v2 主介面 */ --bone-soft: #fafaf7
  /* 更淺的米白 · 卡片背景 */ --bone-deep: #e5e2dd /* 分隔線 / dotted border */ --cta: #ec662d
  /* 主橘 · accent / 強調 / 正向 PnL */ --cta-soft: #c8884a /* 燙金感 · 副橘 */ --pos: #2f7a45
  /* 群像表格用的中性綠（cta 已是橘色不能再做正向） */ --neg: #b83a3a /* 群像表格用的負向紅 */;
```

**重要：**

- v2 主介面的「正向」用 `--cta` 橘色（不是綠色），這是品牌決定
- 只有 **PDF 報告 P7 群像成績單**因為要塞 20 檔密集表格，才動用 `--pos / --neg` 紅綠對比 — 這是刻意的例外
- 不要在 main app 加綠色

### 2.2 字型系統（CRITICAL · 已踩過坑）

```css
/* body 預設 */
font-family: 'Noto Sans TC', 'PingFang TC', 'Source Han Sans TC', sans-serif;
font-weight: 600; /* body 預設拉到 600，紮實感 */

/* 段落 p 拉回 */
p {
  font-weight: 500;
} /* 避免長文太重 */

/* 標題 .serif（注意：不是真的 serif） */
.serif {
  font-family: 'Noto Sans TC', 'PingFang TC', sans-serif; /* 中文用無襯線粗黑 */
  font-weight: 900 !important; /* 超粗黑體，是這個產品的視覺 DNA */
  letter-spacing: -0.02em;
}

/* 數字 */
.num {
  font-family: 'IBM Plex Mono', monospace;
  font-feature-settings: 'tnum' 1;
}
```

**踩過的坑（避免再犯）：**

1. ❌ 不要在 component inline style 寫 `fontWeight: 600` 蓋掉 `.serif` 的 900 — 會顯不出粗黑感
   - 已用 script 把 6 個檔案 46 個 inline weight 全部清掉
   - 寫新 component 時，**有 `.serif` className 就不要再寫 `fontWeight`**
2. ❌ 不要把 `.serif` 改成襯線體（如 Source Serif）— 試過了不對味，使用者要的是粗黑無襯線
3. ❌ 不要在 PDF 報告再用 `.serif` 直接套 — PDF 那邊有獨立的 typography（Cormorant Garamond italic + DM Mono）來達成「雜誌節奏」

### 2.3 字級（已調過，不要小於）

| 用途                    | 大小                            | 說明        |
| ----------------------- | ------------------------------- | ----------- |
| Hero 主標題（首頁問候） | `clamp(56px, 7.5vw, 104px)`     | 配 900 黑體 |
| `.display-xl`           | 112px / 800-900 weight          |             |
| `.display-lg`           | 68px                            |             |
| `.display-md`           | 40px                            |             |
| 內文段落                | 14-16px / weight 500            |             |
| Caps（小標籤）          | 11-12px / letter-spacing 0.18em |             |

---

## 三、本次 session 的所有架構變動（mockup 端）

> 以下為 Claude Design 在 mockup repo 端所做的變動紀錄。產品端 repo（`portfolio-dashboard`）對應實作見 PR #16 後續。

### 3.1 hero number 符號統一（atoms.jsx）

**變動：** `fmtMoneyTSX` 把 `+` `−` `$` 全部包在 `<span class="sign">` / `<span class="sym">` 裡，CSS 把符號縮成 0.4em 並 baseline 對齊，主數字保留大字。

**為什麼：** 之前 `+$1,234` 的 `+` 跟 `$` 大小不一致，視覺破碎。

### 3.2 收盤分析重做（panes.jsx · DailyReady）

**變動：原本只有單一 ready 畫面，現在是 3 state：**

| State       | 觸發時機         | 內容                                                                                             |
| ----------- | ---------------- | ------------------------------------------------------------------------------------------------ |
| **WAITING** | 盤中（13:30 前） | 黑底 hero「昨天的判斷，4/5 中」+ 倒數 + 昨日 AI vs 今日盤中對帳 + 今天值得明早看的 3 件事        |
| **PARTIAL** | 13:30–08:30      | 黑底 hero「資料齊了，AI 還沒開工」+ AI 課責表（過去 5 天命中率）+ 今日預覽                       |
| **READY**   | 隔日 08:30+      | 黑底 hero「今天，半導體扛住一檔該賣的」+ 持倉今日表現條 + 總體結論 + 個股拆解 + 「輸出今日 PDF」 |

**3 個 state 共用設計語言：**

- 頂部 2 步驟卡（資料 → AI 分析。**本次明確移除「壓力測試」第三步，焦慮源**）
- 雙欄主視覺：左黑底 hero + 右資訊塊
- 總體結論用 hero 文案語言（粗黑兩行 + cta 橘 highlight）

### 3.3 個股拆解 A + D 整合（panes.jsx · StockBreakdownSection）

**變動：** 個股拆解區加入 filter chip + 摺疊「平靜 N 檔」。

- **Filter chips（D · 編輯式）：** 全部 / 今日異常 / 順風 / 逆風，預設選「今日異常」（直接幫使用者把該注意的浮上來）
- **資訊分層（A · 漸進揭露）：** 篩到顯示完整 hero 卡片，沒篩到的折在底部「另外 N 檔今天平靜 →」可展開

**為什麼：** 持倉常 20 檔，全展開頁面太長，重要的被淹沒。

### 3.4 持倉抽屜清理（drawer.jsx）

**移除：「加入今晚 ritual」按鈕**
**理由：** 這個按鈕邏輯不通 — 使用者已經持有了，不該再「加入觀察」。當下決定移除以降低 UI 噪音。

剩下兩顆按鈕：`查看持倉詳情` + `設提醒`。

### 3.5 手機 frame 防跑版（styles.css）

**問題：** 之前 mobile frame（390px）內，inline `gridTemplateColumns: 'repeat(3, 1fr)'` 等寫死的 grid 全部擠爛。

**解法：** 在 `.frame-mobile` 內套規則，把所有 inline grid 強制收成單欄/可彈性。Step row 例外 — 保留 2 欄但 padding/字級壓縮。

**注意：** 寫新 component 時，**桌機不該繼續 inline 寫死 grid columns**，盡量靠 CSS class 或 `repeat(auto-fit, minmax(...))`，這樣手機版才不用再額外修。

### 3.6 PDF 報告完整重寫（daily-report-print.html）⭐

**架構決策（每個都是經過討論的）：**

| 決策           | 內容                                                             | 為什麼                               |
| -------------- | ---------------------------------------------------------------- | ------------------------------------ |
| **固定 8 頁**  | 永遠 8 頁，沒事可講就把篇幅讓給編輯反思 / 引文 / 留白            | LLM token 預算可預測，使用者建立期待 |
| **主題策展**   | 不再「每檔股票一頁」，改按產業群組敘事（AI / 半導體下游 / 金融） | 20 檔每檔一頁會變 23 頁，偏離訴求    |
| **群像表格**   | 沒事的股票收進 P7 密集表格，按產業分組                           | 「沒事」也要有交代，但不該擾亂主敘事 |
| **卡片風格 2** | 深色塊 + 橘色貢獻數字 + 持有天數                                 | 模板化 LLM 友善，跟主介面語言一致    |
| **無 Chart**   | 全 SVG / CSS 排版，唯一例外是 P6 的 donut（手寫 SVG）            | 不依賴外部圖表庫，PDF 渲染穩定       |
| **封面雙選**   | C 版書脊 + D 版超大 28，使用者切換、`localStorage` 記住          | 一個穩重時尚、一個大膽時尚           |

**8 頁結構：**

```
P1  封面（C 版書脊 / D 版超大 28，工具列切換）
P2  §1 今日場上 · 3 KPI + 編輯導語 + 引文
P3  §2.1 AI 章 · 3 檔卡片 + 敘事 + pull quote
P4  §2.2 半導體下游章 · 3 檔卡片 + 敘事
P5  §2.3 金融章 · 2 檔卡片 + 敘事
P6  §3 持有狀態 · 4 stat block + 產業 donut
P7  §4 群像成績單 · 20 檔按 4 產業分組表格
P8  §5 明日之問 · 大引文 + 4 條觀察點 + 封底簽名
```

**PDF 字型系統（與主介面不同，刻意的）：**

- `Cormorant Garamond` italic — 雜誌頁眉、引文、kicker（給「一份精心編輯的刊物」的氣場）
- `DM Mono` — 頁眉頁腳的小寫 caps、頁碼、編號（替代主介面的 IBM Plex Mono，更窄更編輯）
- `Noto Sans TC` 900 — 大標題（保留主介面的視覺 DNA）
- `Noto Serif TC` — 內文段落（雜誌長文質感）

**封面共用元素（C/D 都有）：**

- 客制化耳語：`An edition prepared for a single reader. — for 你`（橘色 italic）
- 日期 `2025.04.28` + 「收盤分析」（橘色）+ `A Tailwind Day.` italic
- 目錄 5 項（§1–§5）
- Colophon「順 · Shun · 047 / Mon · 28 · IV · MMXXV」

**Print stylesheet：**

- `@page { size: A4; margin: 0; }`
- 工具列在 print 時隱藏
- 沒選的封面 `display: none` 不會被列印

### 3.7 收盤分析輸出 PDF 串接（panes.jsx · DailyReady 底部行動列）

```jsx
<button onClick={() => window.open('daily-report-print.html', '_blank')}>預覽報告</button>
<button onClick={() => window.open('daily-report-print.html', '_blank')}>輸出今日 PDF →</button>
```

使用者按下 → 新分頁打開 print.html → 工具列上方可切 C/D 封面 → 按「列印 / 存為 PDF」 → 瀏覽器列印對話框 → 存 PDF。

---

## 四、設計原則（接手請遵循）

### 4.1 內容原則

1. **不加 filler 內容** — 每個 section 都有理由存在；空則留白，不該硬塞「今日重點」「相關推薦」這種制式區塊
2. **降低焦慮** — 「壓力測試」這類功能不是收盤 ritual 的一部分，刻意拿掉了
3. **AI 要被課責** — PARTIAL 和 WAITING 狀態都有 AI 命中率對帳，不藏拙

### 4.2 視覺原則

1. **粗黑體是視覺 DNA** — `.serif` 一定要 weight 900，不要被 inline style 蓋掉
2. **橘色用得克制** — 只在 highlight、CTA、主標一個轉折詞、數字 accent 上出現，不要大面積
3. **沒有圖表** — 連 PDF 都沒有 chart，只有手寫 SVG donut。如果未來要加 sparkline，用 atoms.jsx 的 `Sparkline` 元件
4. **手機 frame 寬 390px** — 不要 inline 寫死 grid columns，CSS 已有防跑版規則

### 4.3 文案原則（hero 語言）

- 大粗黑兩行：把今日狀態講成一句有戲的話
- 中間用 cta 橘 highlight 一個轉折詞（半導體 / 該賣的 / 扛住）
- 下方 pullquote：用網紅式短句點睛（「明天起，每多抱一天 3013，就少賺一份」）

---

## 五、❌ 接手請不要做的事

1. **不要把 `.serif` 改回襯線字體** — 試過 Source Serif、Fraunces，使用者明確選了粗黑無襯線
2. **不要在主介面加綠色** — 正向用 `--cta` 橘
3. **不要把收盤分析改回 3 步驟** — 「壓力測試」是被刻意拿掉的
4. **不要在 PDF 報告做「每檔股票一頁」** — 已重寫成主題策展，回不去
5. **不要刪掉封面 C 或 D** — 兩款都是使用者選定保留的
6. **不要在 component inline style 寫 fontWeight 蓋住 .serif** — 看 §2.2 踩坑紀錄
7. **不要把 PDF 字型改回主介面的 IBM Plex Mono** — Cormorant Garamond + DM Mono 是刻意選的雜誌 stack

---

## 六、✅ 已完成檢查清單（mockup 端）

| 項目                                    | 狀態 |
| --------------------------------------- | ---- |
| 主介面 7 個分頁切換                     | ✅   |
| 桌機 / 手機 / 並排切換                  | ✅   |
| 持倉抽屜「加入今晚 ritual」移除         | ✅   |
| 收盤分析 3 step → 2 step                | ✅   |
| 收盤 WAITING / PARTIAL / READY 三 state | ✅   |
| 個股拆解 filter chip + 摺疊             | ✅   |
| 手機 frame 防跑版 CSS                   | ✅   |
| PDF 報告 8 頁完整                       | ✅   |
| C / D 雙封面 + localStorage             | ✅   |
| Print stylesheet                        | ✅   |
| 全面渲染檢查（無 console error）        | ✅   |

---

## 七、未來可優化方向（接手可選做）

1. **`report-styles/` 與 `report-explorations.html` 是探索遺留**，可直接刪除
2. **PDF 報告 P3-P5 的主題章節是寫死的範例**，未來要接 LLM 要做模板化（建議 1-3 個主題動態填充）
3. **群像成績單 20 檔現在是寫死資料**，要從 `window.HOLDINGS` 動態渲染
4. **`design-canvas.jsx` 是探索工具**，不是產品的一部分，可在交付前刪除

---

## 八、產品端 repo (`portfolio-dashboard`) 對應 PR

PR #16 (`fix/v2-aesthetic-completion`) 是把 mockup 視覺 / 動畫 / UI 對應導入產品端的工程實作。完整 mapping + Codex mutual QA 紀錄見：

- 視覺 / 動畫 / UI mapping：`.tmp/claude-design-v2/round1-shared.md`
- Phase 1-3 hostile QA：`.tmp/claude-design-v2/phase-qa-shared.md`
- Phase A-F 美學 mutual QA：`.tmp/claude-design-v2/phase-aef-mutual-qa.md`

每項對齊本檔的決策（`.serif` font-family / `.cta` 橘色用法 / 字級階梯 / 不加綠 / 不加圖表 / 手機 grid 防跑版）需在 mutual QA round 評分並驗證。

---

**Last updated**: 2026-05-07
**Source**: Claude Design v2 session handoff
**接手注意**：看完 §2 字型踩坑紀錄與 §5「不要做的事」再開始改動

---

## 九、Active supersede records (產品端覆寫紀錄)

| 條款              | mockup 原意                                           | 產品端決定                                               | Decision doc                                                                                      |
| ----------------- | ----------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| §3 watermark text | mockup `hero.jsx:29` 用 `PORTFOLIO` (Latin uppercase) | 用「持倉看板」（中文 · 對齊 §1 產品名 + 過 locale lint） | [`2026-05-07-v2-watermark-zh-localized.md`](../decisions/2026-05-07-v2-watermark-zh-localized.md) |

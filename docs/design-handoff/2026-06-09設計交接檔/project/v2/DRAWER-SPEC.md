# 持倉抽屜規格 · HoldingDetailPane Spec

> 給接手 Claude Code：使用者點擊任一持倉個股後，從右側滑出的抽屜（drawer）就是本文件規範的對象。  
> 對應檔案：`v2/drawer.jsx` · 元件：`Drawer` / `DrawerBody`  
> 觸發點：`Holdings` 列表中每一列的 `onOpen(stock)` callback

---

## 0. 設計原則（為什麼長這樣）

### 0.1 抽屜的存在理由

主畫面（持倉列表）= **掃描層**：使用者快速看「今天我整體怎樣 / 哪幾檔該注意」  
抽屜 = **單檔深度層**：使用者選定一檔後，**所有他需要做決策的資訊一次給齊**

> ⚠️ 抽屜**不是**「股票詳情頁」（不是 Yahoo 股市那種放盤中走勢圖、技術線、討論區的頁面）。  
> 抽屜是「**這檔的持倉狀態 + 過去判斷紀錄 + 該不該動**」的決策面板。  
> 走勢圖、討論區、即時新聞流——這些都不在抽屜內。

### 0.2 三層資訊架構（CRITICAL）

抽屜的所有 section 對應「決策時需要的三件事」：

| 層                           | 回答的問題                             | 對應 section                        |
| ---------------------------- | -------------------------------------- | ----------------------------------- |
| **Layer 1 · 我現在在哪**     | 賺賠多少、佔比多少、現價               | Identity / P&L / Position           |
| **Layer 2 · 我當初為什麼買** | 買進論述、估值假設                     | Thesis / Valuation                  |
| **Layer 3 · 現在發生什麼**   | 三支柱狀態、近期 ritual 提及、法人動向 | Pillars / Recent / Flow / Freshness |

**接手請保持這三層的順序。** 不要把 Recent 提到上面（會讓人先看到「過去說過什麼」而不是「現在賺賠」）；不要把 Position 推到下面（部位資訊是錨）。

### 0.3 不要做的事

- ❌ 不要加「即時報價」「秒級更新」「閃爍紅綠」——v2 是收盤後 ritual 工具，不是盤中工具
- ❌ 不要加 K 線圖、技術指標——會破壞 editorial 氣質，且使用者要看 K 線會去券商 app
- ❌ 不要加「立即下單」「一鍵買進」按鈕——v2 不是下單介面，下單在 `/trade` 頁
- ❌ 不要加「加入觀察清單」「加入我的最愛」——使用者已經持有了，邏輯不通（這個按鈕在 session 中已被刻意移除）
- ❌ 不要加「分享到社群」——個人化、私密氣質的產品

---

## 1. 抽屜外殼（Shell）

### 1.1 觸發 / 關閉

```
觸發：點擊持倉列表 row → onOpen(stock)
關閉：① 點擊背景遮罩 backdrop
     ② 點擊右上「關閉 ESC」按鈕
     ③ 鍵盤 Esc 鍵
```

### 1.2 視覺規格

| 屬性         | 規格                                          |
| ------------ | --------------------------------------------- |
| 從哪裡滑出   | 螢幕右側                                      |
| 寬度         | 桌機 max-width 720px、手機 100vw              |
| 動畫         | transform translateX 從 100% → 0%，300ms ease |
| 背景遮罩     | `rgba(11,18,14,0.4)`，淡入 200ms              |
| 滑出時 body  | 加 `.drawer-open` className，鎖定背景滾動     |
| 容器 padding | 32px 36px 80px（底部留空避免被瀏海擋）        |

### 1.3 頂部固定列

```
[Caps] 持倉詳情 · HoldingDetailPane              [按鈕] 關閉 ESC
```

- 左側：Caps 樣式小標，告訴使用者這是什麼
- 右側：ghost button「關閉 ESC」，padding 較小（6px 14px、fontSize 12）

---

## 2. Section 列表（由上到下，全部 9 個）

每個 section 都用 `<DSection caps="...">` 包裹，它會：

- 上方間距 `marginTop: 40`
- 內側 `paddingTop: 24` + 上邊框 `1px solid rgba(11,18,14,0.08)`
- Caps 標題 + 下方內容（`marginTop: 16`）

### Section 1 · Identity（身份）

**目的：** 一眼看出這是哪一檔。

**內容：**

```
[小字 num color=iron]   股票代碼（例：702157）
[大標 .serif 32-48px]   股票名稱（例：華星光元大58購）
[小字 13px iron]        產業 · 類型（例：半導體 · 權證）
```

**規則：**

- 名稱用 `.serif` className（自動帶 weight 900）
- **不要在 inline style 寫 fontWeight**（會被 .serif 蓋掉）
- 類型對應：`warrant → 權證`、`etf → ETF`、其他 → `個股`

---

### Section 2 · Layer 1 · P&L Hero（戲劇化主數字）

**目的：** 這檔賺賠多少？這是抽屜最重要的數字，要佔最大視覺權重。

**內容：**

```
[Caps] P&L

[巨大數字 .num 56-96px]    +$48,200    (正向用 .pos 橘)
                            −$12,850    (負向用 .neg 紅)

[次級數字 .num 32-40px]    +12.84%
```

**規則：**

- 主 P&L 數字 fontSize `clamp(56px, 9vw, 96px)`、line-height 0.95
- letterSpacing `-0.04em`（收緊）
- 正向 `+$XXX,XXX`、負向 `−$XXX,XXX`（用半形 minus `−` 不是 hyphen `-`）
- 萬位逗號分隔：`toLocaleString()`
- 百分比小數兩位：`.toFixed(2)`
- 不顯示成本價的差額（那是 Position 的事）

---

### Section 3 · Position（部位）

**目的：** 部位狀態 4 格 + 佔比 1 行。

**內容（2x2 grid）：**

```
持有股數              市值
1,000                 $48,200

成本                  現價
$3.20                 $3.62

──── 14px 間距 ────
[小字 .num iron] 佔總部位 12.4%
```

**規則：**

- 4 格用 `gridTemplateColumns: 'repeat(2, 1fr)'`、gap 24
- 每格元件：`<DCell label="..." value="..." />`
- 佔比 = `stock.market / window.PORTFOLIO.totalMarket * 100`
- 佔比顯示 1 位小數

---

### Section 4 · Thesis（買進論述）· Layer 2

**目的：** 提醒使用者「你當初為什麼買這檔」——對抗事後合理化的關鍵欄位。

**內容：**

```
[Caps] Thesis · 買進論述

[serif 17px、line-height 1.7、color ink-soft、max-width 580]
  主力在 4/15 進場後價量同步推升，距到期 3.5 個月、價內度高。
  預期觸價 4.20 後分批兌現，停利點 3.80。

[ghost button 12px] 編輯論述 →
```

**規則：**

- 文字用 `.serif` className（讓論述有「重量感」）
- 若 stock 沒登記論述：顯示「尚未記下買進理由。建議今晚 ritual 補登，方便日後復盤判斷對錯。」
- 編輯按鈕為 placeholder（v2 還沒做編輯流），但要保留視覺位置
- 不要顯示「買進日期」「買進價」（這些在 Position 裡夠了，重複）

**論述範例（接手如果要做動態文案，照這個味道）：**

- 權證 `702157`：「主力在 4/15 進場後價量同步推升，距到期 3.5 個月、價內度高。預期觸價 4.20 後分批兌現，停利點 3.80。」
- 個股 `3013`：「7 月買進邏輯：IT 訂單回升 + 第三季產能滿載。但 4 月法說毛利下修，邏輯已脫鉤，今晚決策。」

---

### Section 5 · Pillars · 三支柱（Layer 3 · 風險訊號核心）

**目的：** 這檔現在「事件 / 風險 / 基本面」三個維度各自的健康度。

**內容（3 欄並排）：**

```
[彩色頂線] OK / WATCH / RISK
● 事件      OK
無重大事件

◐ 風險      WATCH
輕微回檔

● 基本面    OK
近期已更新
```

**規則：**

- 用 `<Pillar label status note />` 元件
- status 三種：
  | status | 顏色 | symbol | label |
  |---|---|---|---|
  | `ok` | `--cta` 橘 | `●` | OK |
  | `watch` | `--cta-soft` 燙金 | `◐` | WATCH |
  | `risk` | `--negative` 紅 | `◆` | RISK |
- 每欄頂部有 `2px solid` 對應顏色的橫線（重要視覺信號）
- note 文字 13px ink-soft、line-height 1.5
- Grid 用 `gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))'` 自適應

**status 邏輯範例：**

- 事件：有觸發停損 / 法說毛利下修 → risk；有財報週 → watch；無 → ok
- 風險：已破停損 → risk；輕微回檔（pnl < 0）→ watch；其他 → ok
- 基本面：近 14 天無更新 → watch；近期已更新 → ok

---

### Section 6 · Valuation（估值）

> **2026-10-14 修訂（估值三把尺 STANDARD-v1）**：本節主內容改為**主尺三站估值數線**（上車站／下車安全帶／高壓站＋同業參考＋現價），契約以 `HOLDINGS-PAGE-DESIGN-LOCK.md` 契約 11 為準；工程依 `docs/decisions/2026-10-14-valuation-rulers-v1.md`。下方原本的「券商均目標／距目標價／覆蓋家數」三欄降為數線下方的**附註列**，資格、距離與揭露照 HOLDINGS 契約 9；殖利率也是附註（前綴「附註・殖利率」）。現行抽屜的「PER 5 年分位／殖利率分位／PBR 5 年分位」格子在 v1 移除。以下原文保留作附註列的版面規則。

**目的（原文，2026-10-14 起降為附註列）：** 目標價、距離、券商覆蓋（讓使用者知道市場共識）。

**內容（3 欄並排）：**

```
券商均目標    距目標價    覆蓋家數
$1,180        +15%        8
```

**規則：**

- 3 欄 `gridTemplateColumns: 'repeat(3, 1fr)'`、gap 18
- 每格 `<DCell small />`（fontSize 18 而非 22）
- 權證類型（`stock.kind === 'warrant'`）：三格都顯示 `—` 或 `0`、`不適用`
- 若資料不足，欄位顯示 `—` 不要顯示 `0`

---

### Section 7 · Freshness · 資料新鮮度

**目的：** 告訴使用者「我看到的資料是什麼時候的」——v2 對「資料齊不齊」是顯性處理的。

**內容（chip 列）：**

```
[chip] 最新 收盤價   13:31
[chip] 最新 法人     13:50
[chip] 偏舊 基本面   14 天前
[chip] 待補 目標價   不適用
```

**規則：**

- 用 `<FreshChip label status sub />` 元件
- status 三種：
  | status | bg | fg | text |
  |---|---|---|---|
  | `fresh` | `rgba(236,102,45,0.10)` | `--cta` 橘 | 最新 |
  | `stale` | `rgba(60,60,60,0.10)` | `--negative` 紅 | 偏舊 |
  | `missing` | `rgba(11,18,14,0.06)` | `--iron` 灰 | 待補 |
- chip 用 flexbox + `gap: 8`、`flexWrap: 'wrap'`
- 至少要顯示這 4 個欄位：收盤價、法人、基本面、目標價
- sub 是時間戳記，用 `.num` className 顯示

---

### Section 8 · Recent · 近 7 日 ritual 提及

**目的：** 抽屜獨有的功能——把這檔「在過去 ritual 裡被提到的紀錄」串起來，是 v2 的長期記憶價值。

**內容：**

```
[Caps] Recent · 近 7 日 ritual 提及

04/26 五   已連 2 週站不上季線，建議停損
04/24 三   法說毛利下修，邏輯脫鉤
04/22 一   量縮綠 K，警示
```

**規則：**

- 每筆紀錄上方 `1px solid rgba(11,18,14,0.06)` 細分隔線
- 左側日期用 Caps、`width: 80`、`flexShrink: 0`
- 右側內文 fontSize 14 ink-soft、line-height 1.6
- 各筆間 gap 14、用 `flexDirection: 'column'`
- 若沒有提及紀錄：顯示「無特殊提及，列在順風帶」

---

### Section 9 · Flow · 法人動向 · 5 日

**目的：** 5 日法人買賣超的視覺化。

**內容：**

```
[5 根直方圖，72px 高，正向往上、負向往下]
        ▌ ▌
    ▌   ▌ ▌
    ▌   ▌ ▌
─── ▌ ─ ▌ ▌ ───
    ▽

[小字 .num iron] 外資 5 日累計 +13 張
```

**規則：**

- 容器 `display: flex`、`alignItems: 'flex-end'`、`gap: 6`、`height: 72`
- 每根 bar：
  - 正向：`var(--cta)` 橘色，往上長
  - 負向：`var(--negative)` 紅色，往下長
  - 中間 `1px` 灰線當零軸
  - bar height = `Math.abs(value) * 12`
- 不顯示具體數字在 bar 上（保持視覺乾淨），只在下方文字總結

---

## 3. 底部 Actions

### 3.1 三顆按鈕

```
[btn cta]   產業新聞
[btn ghost] 技術線圖
[btn ghost] 編輯論述
```

**規則：**

- 用 `display: flex`、`gap: 8`、`flexWrap: 'wrap'`
- 順序固定：cta button 在最左
- **絕對不要加：** 加入觀察 / 加入最愛 / 立即下單 / 分享 / 刪除部位
- 「產業新聞」可以串到 `/news` 頁面，自動套用 industry filter
- 「技術線圖」「編輯論述」目前是 placeholder，未來功能擴展點

---

## 4. 元件 API

### 4.1 `<DSection caps="...">{children}</DSection>`

Section 容器。caps 是上方標籤文字。

### 4.2 `<DCell label="..." value="..." small />`

數據格。`small` flag 讓 value 從 22px 改成 18px（用在 Valuation 那種 3 欄擠的場景）。

### 4.3 `<Pillar label status note />`

三支柱 chip。status: `'ok' | 'watch' | 'risk'`。

### 4.4 `<FreshChip label status sub />`

新鮮度 chip。status: `'fresh' | 'stale' | 'missing'`。

### 4.5 `<Caps>{text}</Caps>`

定義在 `atoms.jsx`，給 Caps 樣式（11px、letter-spacing 0.18em、uppercase、iron color）。

---

## 5. 響應式 · 手機版（CRITICAL）

手機版抽屜不是「桌機版縮窄」——是另一套節奏。手機使用者單手操作、視線只有一條垂直軸，必須**降資訊密度、加大觸控區、調整 section 比例**。

### 5.1 外殼差異

| 屬性         | 桌機             | 手機                                                     |
| ------------ | ---------------- | -------------------------------------------------------- |
| 抽屜寬度     | max-width 720px  | **100vw（全螢幕覆蓋）**                                  |
| 從哪滑出     | 右側             | 右側（保持一致，不要改成從下方）                         |
| 動畫時間     | 300ms            | **280ms**（手機要更俐落）                                |
| 容器 padding | 32px 36px 80px   | **24px 20px 96px**（左右收緊、底部加大避免瀏海）         |
| 頂部關閉按鈕 | 「關閉 ESC」12px | **「✕」單字符 16px、padding 10px 14px**（觸控區 ≥ 44px） |
| 額外手勢     | 無               | **由上往下滑可關閉**（drag handle 視覺提示）             |
| Drag handle  | 無               | **頂部置中一條 36×4px bone-deep 圓角 bar**               |

### 5.2 各 Section 在手機的調整

#### Section 1 · Identity

- 股票代碼 13px 不變
- 股票名稱字級 `clamp(28px, 7vw, 36px)`（從桌機 32-48 縮）
- 類型那行不變

#### Section 2 · P&L Hero

- 主數字字級 `clamp(48px, 13vw, 72px)`（從桌機 56-96 縮）
- letterSpacing 維持 -0.04em
- 百分比次級數字 `clamp(20px, 5vw, 28px)`
- **不要動三層階級的視覺權重比例**（仍要明顯壓過其他 section）

#### Section 3 · Position

- 維持 2x2 grid 不變（4 格在 390px 內仍可讀）
- gap 從 24 → 18
- DCell 的 value 字級 22 → 19

#### Section 4 · Thesis

- 文字字級 17 → 15
- max-width 拿掉（手機讓它自然撐到容器寬）
- 編輯論述按鈕 padding 加大到 10px 16px（觸控區）

#### Section 5 · Pillars · 三支柱

- **桌機 3 欄並排 → 手機改為單欄垂直堆疊**（每欄獨立一列）
- 雖然 `auto-fit minmax(160px, 1fr)` 會自動處理，但要再壓字級：
  - Caps label 11px 維持
  - note 13px → 12px
- 每欄之間 gap 18 → 14
- 頂部 2px 彩色橫線維持（信號感的 anchor）

#### Section 6 · Valuation

- **桌機 3 欄 → 手機保留 3 欄**（因為都是短字 / 數字）
- 但 DCell `small` 字級 18 → 16
- gap 18 → 12

#### Section 7 · Freshness

- chip 排版不變（flex-wrap）
- 每個 chip padding `8px 14px` → `8px 12px`
- chip 之間 gap 8 維持
- 預期會自然 wrap 成兩行（4 個 chip 在 390px 內擠不下一行）

#### Section 8 · Recent · ritual 提及

- 日期 width 80 → 64
- 日期與內文之間 gap 14 → 10
- 內文字級 14 → 13、line-height 1.6 維持
- **不要把日期改成上下排列**（左日期 / 右內文的對齊感是這 section 的視覺骨架）

#### Section 9 · Flow · 法人動向

- 高度 72 → 56
- bar 之間 gap 6 → 4
- 下方總結文字 12 → 11

### 5.3 底部 Actions 手機規則

```
[btn cta · 全寬]      產業新聞
[btn ghost · 全寬]    技術線圖
[btn ghost · 全寬]    編輯論述
```

**手機與桌機的關鍵差異：**

- 桌機：`flexDirection: 'row'` + `flexWrap: 'wrap'`
- 手機：`flexDirection: 'column'` + 每顆按鈕 `width: 100%`、`padding: 14px 20px`（≥ 44px 觸控高）
- 順序維持：cta button 永遠在最上

### 5.4 手機版滾動行為

- 抽屜內部 `overflow-y: auto`、`-webkit-overflow-scrolling: touch`
- 頂部關閉按鈕**不要 sticky**（在手機 sticky 會壓到內容；改用 drag handle + Esc 替代）
- backdrop 點擊關閉維持有效（可從抽屜邊緣外的窄區域點到）
- 頁面整體仍鎖定 body 滾動（`.drawer-open` 控制）

### 5.5 手機版實作提示

`v2/index.html` 已建立全域規則（在 `.frame-mobile` scope 內）：

- 寫死 `gridTemplateColumns: 'repeat(N, 1fr)'`（N ≥ 3）會被強制改為單欄
- 寫死 `padding: 32px` 等大值會被壓縮

**接手寫新 section 時：**

- ✅ 用 `repeat(auto-fit, minmax(N, 1fr))` 讓 grid 自適應
- ✅ 字級用 `clamp()` 讓桌機手機共用
- ✅ padding/gap 走相對小值，靠手機 frame override
- ❌ 不要寫死 `gridTemplateColumns: '70px 1fr 28px'` 這種寫死的多欄 layout
- ❌ 不要在 component 寫死 `width: 720px`（會破手機）

### 5.6 手機版 vs 桌機版視覺優先級對照表

| 元素      | 桌機優先級 | 手機優先級 | 為什麼                       |
| --------- | ---------- | ---------- | ---------------------------- |
| P&L Hero  | ★★★★★      | ★★★★★      | 兩端都是視覺錨               |
| Identity  | ★★★★       | ★★★★       | 一致                         |
| Position  | ★★★        | ★★★★       | 手機要再強調（沒空間繞）     |
| Thesis    | ★★★★       | ★★★        | 桌機可慢慢讀，手機掃過       |
| Pillars   | ★★★★       | ★★★★★      | 手機更需要狀態信號           |
| Valuation | ★★         | ★★         | 一致                         |
| Freshness | ★★★        | ★★         | 手機可摺疊或縮小             |
| Recent    | ★★★        | ★★★        | 一致                         |
| Flow      | ★★         | ★          | 圖在手機受限，可考慮收成單行 |

> 接手如果硬要在手機把某 section 拿掉，**只能拿掉 Flow**——其他 8 個都是決策時必須看到的資訊。

### 5.7 手機版 Sticky 底部 CTA（可選增強）

如果接手要做進階版手機 UX，可加：

- 底部 sticky 一條工具列（safe-area-inset 處理瀏海）
- 內含「產業新聞」+「技術線圖」+「編輯」三個小 icon button
- 滾動內容區自動補 80px bottom padding 讓最後一筆不被擋

> 這是 nice-to-have，**不是必做**。原本的「全寬按鈕排在最底下」也合格。

---

## 6. 接手檢查清單

改抽屜前過一次：

- [ ] 9 個 section 順序與目的不變
- [ ] 識別 / P&L / Position 永遠在最上面三段
- [ ] Thesis 必須存在（即使沒登記也顯示提示文案）
- [ ] Pillars / Recent / Freshness 構成 Layer 3 訊號
- [ ] 沒有加 K 線圖、即時報價、討論區
- [ ] 沒有加「加入觀察」「立即下單」「分享」按鈕
- [ ] 大標題用 `.serif` className，**不在 inline 寫 fontWeight**
- [ ] 數字用 `.num` className，正向 `.pos` 負向 `.neg`
- [ ] 半形 minus `−` 不用 hyphen `-`
- [ ] DSection / DCell / Pillar / FreshChip / Caps 不要重新發明，沿用既有元件
- [ ] Esc 鍵關閉、backdrop 點擊關閉、右上按鈕關閉，三個入口都要在
- [ ] body `.drawer-open` className 在開合時加移
- [ ] 手機 frame 不會破版

---

## 7. 為什麼這份 spec 必要

過去 Claude Code 接手後抽屜常做錯的方向：

1. **加了股價即時走勢圖**（→ 違反「v2 是收盤工具不是盤中工具」）
2. **底部塞 6 顆按鈕**（→ 違反 Editorial 克制美學）
3. **Pillars 變成評分數字 8.5/10**（→ 違反「狀態而非評分」原則）
4. **Recent 變成「相關新聞」流**（→ 違反「ritual 提及」這個獨有概念）
5. **Thesis 被刪掉**（→ 抽屜失去最重要的「對抗事後合理化」價值）

**接手務必：先讀這份再動手。**

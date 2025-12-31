# UI / UX Spec — 收盤分析儀（v2）

> 給接手的 Claude：照著這份做，可以還原整個產品。**不要去看 `uploads/` 那份，那是凍結的舊版**。本檔以 `v2/` 為唯一真實。

---

## 0. 產品定位（理解這個再開始）

這是一個 **「每日 8 分鐘的盤後 ritual」工具**，不是即時行情 app。
核心信念：

- **不是 feed，是儀式**。AI 不會自動跑分析，要使用者按下「開始」。
- **降低焦慮 > 給更多資訊**。所以拿掉壓力測試、群組指標等會製造焦慮的東西。
- **AI 不藏錯**。命中率公開，錯了要寫進「進化提案」。
- **AI 是復盤工具，不是投資建議**。每季要簽一次免責聲明。

---

## 1. 全域設計系統

### 1.1 Brand tokens（v2/styles.css `:root`）

```css
--bone: #e7e0d6; /* 主背景米色 */
--bone-soft: #fafafa; /* 卡片淺底 */
--bone-deep: #d9d3c7; /* 米深，邊界、step todo bg */
--ink: #0b120e; /* 主文字 / 黑底 hero */
--ink-soft: #2e322e; /* 內文次層 */
--iron: #838585; /* 灰字、caps、metadata */
--cta: #ec662d; /* 主橘 — 唯一 accent */
--cta-soft: #b85522; /* 警告 / 逆風 */
--negative: #3c3c3c; /* 負值（不用紅，用深灰，去焦慮） */
--surface: #f2ede5; /* sticky aside 底 */
```

**配色比重原則**（這是討論過的決議）：

- **米白底 + 墨黑字** 是日常呼吸區（70%）
- **黑底英雄塊** 是強調區（20%），用來放重點宣告（hero / 收盤分析的 lead 卡）
- **CTA 橘** 是唯一 accent（10%），數字漲幅、章節編號、章節底線、按鈕 primary
- **負值用 `--negative` 深灰**，不用紅。這是去焦慮的關鍵設計決策。
- **絕對不用** 紅綠對比、深綠、燙金。

### 1.2 字型

```css
/* body 預設 */
font-family: 'Noto Sans TC', 'PingFang TC', 'Source Han Sans TC', system-ui;
font-weight: 600; /* body 600，p 標籤 500 */

/* 標題：用 .serif class */
.serif {
  font-family: 'Noto Sans TC', 'PingFang TC', 'Source Han Sans TC', sans-serif;
  font-weight: 900 !important; /* 超粗黑體，這是品牌語言 */
  letter-spacing: -0.02em;
}

/* 數字 / metadata：用 .num class */
.num {
  font-family: 'IBM Plex Mono', monospace;
  font-variant-numeric: tabular-nums;
}

/* 小標、metadata、SECTION KICKER：用 <Caps> 元件，永遠大寫、字距 0.18em */
```

**字級階層（hi-fi 桌機）**：

| 元素                                  | 大小                                     | 重量 |
| ------------------------------------- | ---------------------------------------- | ---- |
| Hero 主標 (`.display-xl` / hero h1)   | `clamp(56px, 7.5vw, 104px)`              | 900  |
| Section 大標 (`.serif` h3 in section) | `clamp(40px, 5vw, 72px)`                 | 900  |
| 個股 verdict h4                       | `clamp(22px, 2.4vw, 30px)`               | 900  |
| 內文 p                                | 14-15 / line-height 1.7                  | 500  |
| Caps（kicker / metadata）             | 11px / letter-spacing 0.18em / uppercase | 600  |
| 數字大號（display-md 等）             | 32-40px                                  | 700  |
| 引文 `.pullquote`                     | 17-18 / line-height 1.6 / italic em      | 400  |

**踩過的坑**：JSX inline style 寫 `fontWeight: 600` 會壓掉 `.serif` 的 900。**所有 `.serif` 元素禁用 inline `fontWeight`**，只靠 class 控制。

### 1.3 間距 / 圓角

- 段落區段間距：**`marginTop: 64-80px`**（大區段用 80）
- Card padding：**24-36px**
- Card border-radius：**12-16px**（小卡 12，大 hero 14-16）
- 外框 `.shell`：`max-width: 1180px; padding: 0 32px;`（mobile 20px）

### 1.4 共用 atom（v2/atoms.jsx）

| Component                            | 用途                                             |
| ------------------------------------ | ------------------------------------------------ |
| `<SectionTitle kicker title lead />` | 每個 pane 頂部的標題組合                         |
| `<Caps>`                             | Section kicker / metadata，自動 uppercase + 字距 |
| `<Badge>`                            | 小型 chip（「順」「危險」這種）                  |
| `<DCell label value sub tone>`       | 大數字儀表，用於 Hero / 統計列                   |
| `<Sparkline series>`                 | 純 SVG 折線，無套件                              |

### 1.5 Buttons

```
.btn.primary  → 黑底白字（最強）
.btn.cta      → 橘底白字（行動感）
.btn.ghost    → 透明 + 細邊框（次要）
```

### 1.6 互動微交互

- 路由切換：`pane-fade` class，淡入 200ms
- Tab 切換：黑底膠囊滑動，200ms
- Card hover：底色變 `bone-soft`，無位移
- 數字進場：`useCountUp` hook，1100ms ease-out
- 「現在」時間軸線：`now-pulse` 脈衝動畫（時間軸用）

---

## 2. App Shell（v2/app.jsx）

### 結構

```
┌─ TopBar ─────────────────────────────────────────────────┐
│  持倉看板  [儀表板|持倉|收盤|研究|情報|上傳|日誌]   ⊙ device │
├──────────────────────────────────────────────────────────┤
│                                                          │
│                  <Pane> (active route)                   │
│                                                          │
└──────────────────────────────────────────────────────────┘
```

### 7 個 routes

1. **dashboard** · 儀表板（首頁，hero + 本週三件事）
2. **holdings** · 持倉
3. **daily** · 收盤分析（三 state: waiting / partial / ready）
4. **research** · 研究（每週五 ritual）
5. **news** · 情報（文字流 / 時間軸 雙視角）
6. **trade** · 上傳成交
7. **log** · 交易日誌

### Device toggle（右上角）

- `desktop` / `mobile`（並排：左 desktop frame + 右 mobile frame）
- mobile frame = 寬 390px 的容器，套用 `.frame-mobile` class
- mobile frame 內所有 inline `gridTemplateColumns` 會被 CSS 強制收斂為單欄

### Drawer overlay

- 點任一持倉開抽屜（`drawer.jsx`），右側滑入，寬度 `min(640px, 90vw)`
- 點背景或 Esc 關閉

---

## 3. Page-by-Page Spec

### 3.1 /dashboard · 儀表板首頁

```
┌─ Hero ───────────────────────────────────────────────────┐
│  [PORTFOLIO · 04/28（二） · 13:42]                         │
│                                                          │
│  今天，你的部位順風，                                      │
│  但有一檔該收手。                       ← 大粗黑 900 標題    │
│                                                          │
│  「收盤分析會逐一拆解」                  ← pullquote em 橘   │
│                                                          │
│  ┌─ 4 大儀表 (DCell grid) ──────────────────────────────┐ │
│  │ 今日損益    持倉總值    近期命中    待處理              │ │
│  │ +$18,420   $1,012,452   78%        3                 │ │
│  └──────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
─────────── divider ───────────
[本週 · 你做對了什麼 · KICKER]
三件事，一句話。                         ← section title

[3 卡 RecapItem grid]
702157                3017                3013
華星光元大58購          奇鋐                晟銘電
+157.66%              +35.59%             −21.65%
（橘 top-border）       （橘 top-border）     （灰 top-border = warn tone）
[一句話 body 14px]    [一句話 body 14px]   [一句話 body 14px]
```

**設計重點：**

- Hero 標題是「**判斷句 + 轉折橘字**」格式，AI 會替換主句但保留結構
- 4 大儀表用 `useCountUp` 動畫進場
- RecapItem `top-border` 顏色：tone='up' → cta 橘 / tone='warn' → cta-soft 灰橘

### 3.2 /holdings · 持倉

```
┌─ SectionTitle ──────────────────────────────────────────┐
│  持倉 · HOLDINGS · 5 檔                                   │
│  你的持倉，分層看。                                        │
│  Layer 2 列表 → 點開 Layer 3 抽屜看細節。                  │
└─────────────────────────────────────────────────────────┘

[Filter chips: 全部 / 順風 / 逆風]

┌─ Holding Row × 5 ───────────────────────────────────────┐
│ [代號] [名稱]              [今日 %]  [ 權重 % ]   [↓展開] │
│ 2330   台積電              +3.20%    28%         ›      │
│   ↓ 展開（accordion）                                    │
│   一句 verdict + 兩三 bullet + [展開完整詳情] CTA         │
└─────────────────────────────────────────────────────────┘
```

**互動：**

- Row 整列可點，展開 in-place accordion
- 「展開完整詳情 →」CTA 開 Drawer（Layer 3）
- ⚠️ **不要加「加入觀察」按鈕**（已移除，邏輯不通——使用者已持有）

### 3.3 /holdings → Drawer（Layer 3）

```
┌─ Drawer · 寬 min(640px, 90vw) ────────────────────────┐
│  [關閉 ×]                                              │
│  [代號] [名稱]                                          │
│  [今日 ±%]   [成本 / 現價 / 累計%]                       │
│                                                       │
│  4 大支柱（Pillar）:                                    │
│  事件 / 法人 / 技術 / 風險                               │
│  每柱：[狀態 dot] [一句話]                              │
│                                                       │
│  最近 5 日走勢 sparkline                                 │
│  AI 觀察列表                                            │
│  最近交易記錄                                            │
│                                                       │
│  [展開完整詳情 →]    ← 唯一一顆按鈕                      │
└───────────────────────────────────────────────────────┘
```

**重點：**

- Pillar status：`safe`（橘 dot）/ `watch`（灰）/ `danger`（深灰，不要紅）
- 2330 預設是 `safe` 範例、3013 預設 `danger`

### 3.4 /daily · 收盤分析（最重要的頁）

**三個 state，由 `dailyReportComposer` 推導，目前用 segmented control 切換 demo：**

#### State A — WAITING（盤中、收盤前）

```
[KICKER] 收盤分析 · 每日 ritual · 約 8 分鐘
[H1]    等明早 08:30。
[lead]  今天還沒收盤，現在做沒意義。明早 08:30 後再回來。

[2 步驟卡，全 todo · 不是 3 步驟]
┌─────────────┬─────────────┐
│ STEP 1 todo │ STEP 2 todo │   ← 永遠只有 2 步：資料 / AI 分析
│ 等收盤資料   │ AI 拆解      │   ← ❌ 沒有「壓力測試」
│ 14:30 後    │ 明早 08:30   │
└─────────────┴─────────────┘

[主視覺雙欄 1.15fr / 1fr]
┌─ 黑底 hero ──────────────┬─ 倒數 + 5 日命中率 ──┐
│ ● WAITING · 4/28 13:42  │ 下次 ritual · 倒數    │
│                         │ 17:42:08              │
│ 昨天的判斷，             │ 4/29（三）08:30       │
│ 4/5 中。今天明早再驗。    │ ─────────────────    │
│                         │ 持倉浮動  5日命中率   │
│ 盤還沒收，分析現在做沒    │ +12,840   78%         │
│ 意義。但你可以先看「昨    │                       │
│ 天 AI 對不對」...         │                       │
└─────────────────────────┴───────────────────────┘

[昨天 AI 判斷 · 今日盤中驗證 · 4/5 中]
5 row table:
[2330] [台積電] [順風 · 主升段未走完] [收 1,045 站穩季線] [+3.20%] [✓]
[3017] [奇鋐]   [熱風險 · 不建議追價]  [一日噴 5%]        [+5.40%] [✗]
...

[今天盤中 · 3 件值得明早看的事]
3 卡片 teaser，標 [高/中/低]，「明早 AI 將展開」

[pullquote]
每天一次的儀式，比一天看十次的 feed 更接近真相。

[行動列]
└─ "把今天剩下時間留給生活" + [補登今日成交 →]
```

#### State B — PARTIAL（13:30-14:00、資料剛收齊）

```
[H1] 資料已收齊。
[lead] 今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。

[2 步驟卡：第 1 done / 第 2 todo]
┌────────────┬────────────┐
│ STEP 1 done │ STEP 2 todo │
│ 日報已產出   │ AI 分析      │
│ 13:36·2.4s  │ 待你開始     │
└────────────┴────────────┘

[主視覺雙欄]
┌─ 黑底 hero ──────────────┬─ 今日速覽 (4 列) ────┐
│ 本週 AI 命中 4/5。       │ 加權指數  21,540 +.82%│
│ 今天有 5 件事 等你看。    │ 外資     +96.4 億   │
│                         │ 你的浮動  +18,420    │
│ AI 不會自己跑 — 因為這   │ 你的異常  2 檔      │
│ 是儀式...                │                     │
│ [開始 AI 分析 →]         │                     │
│ [看部位再決定]           │                     │
└─────────────────────────┴─────────────────────┘

[本週 AI 課責 · 5 日 · 4 中 1 錯]
5 row · 日期 / 判斷 / 結果 / ✓✗
"AI 不藏錯。4/28 把奇鋐判為熱風險不建議追價，但今天它仍噴 5.4% — 這條會被記入下週的進化提案。"

[今天 AI 預備分析 · 5 件事 · teaser only]
5 row · [01-05] [tag] [body] [高/中/低]

[總體結論 hero 文案語言]
"資料齊了，剩下的 是你的 8 分鐘。"
[pullquote] em italic 收尾

[行動列] [開始 AI 分析 →]
```

#### State C — READY（已分析）

```
[H1] 盤後三步驟。
[lead] 不是即時 feed，是每天一次的儀式。完成它，明天才看得清。

[2 步驟卡：第 1 done / 第 2 active]
┌────────────┬────────────┐
│ STEP 1 done │ STEP 2 active│
│ 日報已產出   │ 分析中…      │
│ 13:36·2.4s  │ AI 拆解...   │
└────────────┴────────────┘

[主視覺雙欄]
┌─ 黑底 hero ──────────────┬─ 持倉今日表現 (5 條 bar) ─┐
│ AA · 信心 88% (DD ✓)     │ 2330 ━━━━━━━━━ +3.20%   │
│                         │ 3017 ━━━━━━━━━━━ +5.40%  │
│ 大盤站穩季線，          │ 2891 ━━ +1.22%            │
│ 半導體權值股 再度引領    │ 2454 ←━━━━━━━ -2.71%     │
│ 反彈。                   │ 3013 ←━━━━━━━━ -3.10%    │
│                         │                           │
│ 外資 96 億...            │                           │
└─────────────────────────┴───────────────────────────┘

[總體結論 — hero 文案語言]
KICKER: 總體結論 · AccuracyGate ✓ · 信心 88%
H3:    今天，半導體權值
       幫你扛住了一檔該賣的。       ← 橘字「幫你扛住」
[pullquote] 解釋淨效應 +0.82%、3013 的機會成本

[個股拆解 · StockBreakdownSection]
─────────────────────────────────────
[Filter chips · editorial 風]
( 全部 5 ) ( 今日異常 2 ) ( 順風 3 ) ( 逆風 2 )
       ↑ 預設選「今日異常」(直接幫使用者把該注意的浮上來)
chip 樣式：
  - 黑框 / 白底（未選）／ 黑底白字（選中）
  - 每 chip 帶 count badge（小圓 pill 顯示數字）
  - 圓角 999、padding 8px 14px

[符合 filter 的個股 · 完整 hero 卡 × N]
每張卡：
┌─ left meta（1fr）─┬─ right verdict + bullets（1.5fr）──────┐
│ 01  2330         │ AI 判定為 順風，外資買超權值核心，主升   │
│ 台積電（大粗黑）  │ 段未走完。                              │
│ ● 順風 · 加碼有理 │                                         │
│ ───────────────  │ "AI 判讀為 順風。外資買超 96 億有 41%   │
│ 今日 +3.20%      │ 集中在台積電..." (pullquote)            │
│ 權重 28%         │                                         │
│                  │ · 外資買超 39.4 億 · 連 7 買             │
│                  │ · 法人目標價 1,150（中信投顧）           │
│                  │ · 季線 967 已站穩 8 個交易日             │
└─────────────────┴────────────────────────────────────────┘

[沒符合 filter 的 · 摺疊區]
默認收合：
┌─ 虛線框 ──────────────────────────────────────┐
│ KICKER: 另外 N 檔                               │
│ "今天 跟你預期一樣，沒有異動。"                   │
│ 2891 中信金   2454 聯發科                        │
│                                  [展開全部 →]   │
└────────────────────────────────────────────────┘
展開後：
  - 顯示為小列表，不是 hero 卡
  - 上方有「收起 ↑」

[行動列 · 完成]
KICKER: 今日 ritual · 完成
"帶一份今日報告走，明早 08:30 再見。"
[預覽報告] [輸出今日 PDF →]   ← 兩顆都開新分頁去 daily-report-print.html
```

**Tone 對應：**
| signal 字首 | tone | 顏色 |
|---|---|---|
| 順風 | pos | `--cta` 橘 |
| 穩 | neutral | `--iron` 灰 |
| 熱 | warn | `--cta-soft` 灰橘 |
| 逆風 | warn | `--cta-soft` |
| 危險 | neg | `--negative` 深灰 |

### 3.5 /research · 研究（每週五 ritual）

```
[KICKER] 全組合研究 · 每週五 ritual
[H1]    本週 5 天，準了 78%。
[lead]  AI 覆盤過去 5 個交易日的預測，把準的判斷加 weight、錯的記教訓。

[Two-col 2fr / 1fr]
┌─ 本週 5 天預測準度 ──────┬─ 進化提案 ────────┐
│ 04/21 一 ▓▓▓▓▓▓▓▓ 80%  │  3                │
│ 04/22 二 ▓▓▓▓▓▓▓ 72%   │ 條待你 approve     │
│ 04/23 三 ▓▓▓▓▓▓ 65%    │ 14 條維持           │
│ 04/24 四 ▓▓▓▓▓▓▓▓▓ 88% │ 0 條建議刪除        │
│ 04/25 五 ▓▓▓▓▓▓▓▓ 85%  │ [查看提案 →]       │
└─────────────────────────┴───────────────────┘
```

- bar 顏色：≥80 cta 橘 / 70-79 cta-soft / <70 bone-deep

### 3.6 /news · 情報

雙視角，segmented control 切換：

- **stream（文字流）** · 預設
- **timeline（時間軸）** · 多 lane × 過去 1 天 + 未來 7 天

```
[H1] 只挑跟你持倉有關的。
[Segmented · 文字流 / 時間軸]

stream 視角：
─── divider ───
[ 2330 +3.20% ] [ 2454 -2.71% ]   13:42 · 工商時報
外資連 3 日買超台積電 1.4 萬張...   ← serif 大標題
你持倉 2330 將直接受惠...          ← body 14px

timeline 視角：
[Lane pills · 全部 / 法人 / 個股 / 事件]
[時間軸網格] (過去 1 天 + 未來 7 天)
  - 縱軸 = lanes（法人、個股、事件、總經...）
  - 橫軸 = 日期 cell（140px 寬）
  - "NOW" 橘色直線 + 脈衝點 + 雷達掃光
  - Event card：細邊框 + 左側 lane 顏色 3px、過去事件 opacity 0.55
  - mobile 改縱向流：每天一個 sticky header 區塊，事件以 grid 排列
```

### 3.7 /trade · 上傳成交（4 步驟 wizard）

```
Step indicator: 1 上傳 ─ 2 解析 ─ 3 預覽 ─ 4 完成

Step 1 · upload
  3 卡：圖片 / 文字 / 手動
  示範區塊：「已收到 富邦.png · 偵測到 2 筆成交 · 信心 96%」

Step 2 · parse
  6 col table: 日期 / BUY-SELL / 代號名稱 / 股數 / 價格 / 信心%
  +可選備註 textarea

Step 3 · preview
  DiffCard × 2 (代號 / 名稱 / 前 / 後 / Δ)
  3 大數字：新增筆數 / 實現損益 / 新總部位
  使用聲明區塊（簽過 → 橘色「✓ 已簽署」/ 未簽 → 灰色「○ 尚未簽署」）
  按「確認套用」未簽會跳 modal

Step 4 · done
  黑底 ink hero card：「2 筆已記入。日誌與部位都同步好了。」

DisclaimerModal:
  - 全螢幕背景 blur 6px
  - 「這套系統是復盤工具，不是投資建議。」
  - 4 條 bullet
  - 必勾 checkbox 才能按「同意並套用」
  - 簽完 90 天有效
```

### 3.8 /log · 交易日誌

```
[KICKER] 交易日誌 · TradeLog · 6 筆
[H1]    所有成交，一覽到底。

[統計列 4 cell] 今年總筆數 / 本月 / 累積實現損益 / 後台同步

[Filter tabs + 搜尋 input]
全部 / 買 4 / 賣 2

[Two-col 1.4fr / 1fr]
┌─ 列表 ──────────────────┬─ 詳情 (sticky aside) ─┐
│ │ 04/28 BUY 3017 奇鋐    │ 單筆詳情               │
│   1 × $1905              │ BUY 3017               │
│   "法人連 5 日買超..."    │ 奇鋐                   │
│ │ 04/28 SELL 3013 ...    │ 04/28 · 14:08          │
│   ...                    │ ──────────             │
│                          │ 股數 1 / 價格 $1905    │
│                          │ 金額 $1,905            │
│                          │ ──────────             │
│                          │ 備註 / 來源 chip       │
└─────────────────────────┴───────────────────────┘

來源 chip 三色：
  AUDIT (後台)  → 灰
  PARSE (AI)    → 橘
  MANUAL (手動) → 中性
```

---

## 4. PDF 報告 · v2/daily-report-print.html

### 4.1 觸發路徑

`/daily READY 行動列` → 「輸出今日 PDF →」 → `window.open('daily-report-print.html', '_blank')`

### 4.2 8 頁固定結構

| 頁     | 章節                              | 內容                                              |
| ------ | --------------------------------- | ------------------------------------------------- |
| **P1** | 封面                              | C / D 兩款（右上工具列切換，偏好存 localStorage） |
| **P2** | §1 今日場上                       | 3 KPI（P&L / 主貢獻 / 總部位） + 編輯導語 + 引文  |
| **P3** | §2.1 AI 章                        | 台積、聯發科、鴻海（產業敘事）                    |
| **P4** | §2.2 半導體章                     | 奇鋐、世界先進（題材敘事）                        |
| **P5** | §2.3 金融章                       | 中信金（防禦腳）                                  |
| **P6** | §3 異常觀察                       | 3013 晟銘電 — 破停損的長文反思                    |
| **P7** | §4 群像表格                       | 其餘 N 檔今天平靜 → 密集表格（像股票成績單）      |
| **P8** | §5 編輯反思 + 明日預告 + 課責記錄 |

### 4.3 兩款封面

#### C 版 · 黑色窄高條書脊（穩重時尚）

```
┌─ 595 × 842 (A4) · 純白底 ──────────────────────┐
│ [56px 寬黑色窄條貼左] │  [大粗黑 900 主標]          │
│ 縱排 2025.04.28      │  2025.                     │
│      MON              │  04.28                     │
│ ─────                 │  ─────                     │
│  順 (橘)              │  收盤分析  ← 橘字           │
│ ─────                 │                            │
│ 縱排 047              │  [italic 小語] An edition  │
│                       │  prepared for...           │
│                       │  ───────────                │
│                       │  目錄 4 行                  │
└──────────────────────────────────────────────────┘
```

#### D 版 · 極端比例（時尚大膽）

```
┌─ 595 × 842 (A4) · 純白底 ─────────────────────┐
│  [italic 橘色小語] For 你 · An edition...       │
│                                                │
│                                                │
│           28              ← 240px 超大粗黑單一  │
│                              數字（日期的「日」）│
│         [.04            ← 小註腳：月、年        │
│          2025]                                 │
│                                                │
│  ────────────────────────                      │
│  收盤分析  Closing Brief                        │
│  A Tailwind Day. (italic)                      │
│                                                │
│  目錄精簡 4 行                                  │
└────────────────────────────────────────────────┘
```

**兩款共通：**

- 主標 = 「日期 + 收盤分析」，**不是英文**（英文 `A Tailwind Day` 是副標小字）
- 小語永遠提到使用者：`For 你 · An edition prepared for a single reader.`
- 純白底（不用 bone）— 印出來省墨
- accent 只有橘色

### 4.4 切換工具列

`daily-report-print.html` 右上角浮動工具列：

- [C 版] [D 版] toggle
- [關閉] [列印 / 存為 PDF]
- 切換偏好存 localStorage

### 4.5 內頁排版原則（P2-P8）

- **欄寬統一**：A4 595px 寬，內邊距 left 76px / right 76px / top 88px / bottom 76px
- **頁眉**：左 `§ 章節編號` + 中 `章節名` + 右 頁碼（細灰線下方）
- **§ 章節編號**：一律 `cta` 橘色 italic，文字「§ 1」「§ 2.1」這種，讓報告有「論文」感
- **Marginalia**：右側 220px 預留窄欄放旁註小字
- **引文 pullquote**：font-size 24-28、italic、`cta` 橘色 em 強調
- **表格**：細灰線、tabular-nums、第一欄左對齊，數字一律右對齊
- **每頁 `page-break-after: always`**

### 4.6 個股 hero block 樣板（P3-P5）

```
KICKER · 橘色 italic · § 2.1
[超大粗黑 900 標題：個股名 + 一句話判定]
e.g. "台積電：順風的領頭羊。"

[左 sidebar]              [右 main 文章]
代號 · 2330               [pullquote 24px · 引言]
今日 +3.20%
權重 28%                  [body 14px · 多段]
信號 ● 順風 加碼有理        ...
─────                     ─────
法人 +39.4 億             [bullets 簡短列點]
目標價 1,150              · 外資買超 39.4 億 連 7 買
季線 967 已站穩            · 法人目標價 1,150
                          · 季線 967 已站穩 8 個交易日
```

---

## 5. 內容生成原則（給 LLM 用）

### 5.1 文案語言

**hero / 大標題**：

- 「判斷句 + 轉折橘字」格式
- 例：「今天，你的部位順風，**但有一檔該收手**。」
- 例：「大盤站穩季線，**半導體權值股** 再度引領反彈。」
- 例：「今天，半導體權值 **幫你扛住** 了一檔該賣的。」

**pullquote / lead**：

- 引用具體數字 + 解釋意義
- em 強調「人話」金句：「<em>把今天剩下的時間留給生活</em>」
- 結尾留一個明日 hook

**個股 verdict**：

- 「AI 判定為 [tone 字]，[原因 + 建議]。」
- 後面 lead 一段（含 1-2 個數字 highlight 用 em）+ 3 條 bullets

### 5.2 不要做的事

- ❌ 不用紅綠對比、漲紅跌綠
- ❌ 不用 emoji、表情符號
- ❌ 不用「AI 神準」「精準預測」這種推銷語言
- ❌ 不放壓力測試 / 群組指標 / 風險評分
- ❌ 不在 LLM 生成階段製造 20 個股票故事 — 「沒戲就讓篇幅給編輯反思」

### 5.3 LLM-friendly 設計約束

- PDF 8 頁固定篇幅 → token 預算可預測
- 個股「沒事可講」就進 P7 群像表格（一行一檔）
- 章節主題（AI / 半導體 / 金融）由產業群組驅動，不是逐檔展開
- 純 HTML/CSS 排版，不生圖

---

## 6. Mobile 適應

mobile frame `.frame-mobile` 寬 390px。所有 inline `gridTemplateColumns: 'repeat(...)'` 在 mobile frame 內被 CSS 強制收成單欄（除了 step row 保留 2-3 欄、bd-filters 保留 wrap）。

特別處理：

- 黑底 hero 標題 48px → 26px
- pullquote font 縮為 16-17
- 抽屜寬度全螢幕 100vw
- 個股 breakdown 由 grid `1fr 1.5fr` 倒成單欄堆疊
- 時間軸：橫向 lanes 改 mobile 縱向流（sticky day header + 事件清單）

---

## 7. 檔案地圖

```
v2/
├─ index.html              ← 入口，import 所有 React 腳本
├─ styles.css              ← 全域樣式（:root tokens、.serif、.num、shell、mobile overrides）
├─ data.js                 ← PORTFOLIO、HOLDINGS、EVENT_LANES、EVENTS 全 mock 資料
│
├─ atoms.jsx               ← SectionTitle / Caps / Badge / DCell / Sparkline / useCountUp
├─ app.jsx                 ← Shell · 7 routes · device toggle · drawer host
├─ hero.jsx                ← Hero (Layer 1)
├─ holdings.jsx            ← Holdings 列表 + accordion (Layer 2)
├─ drawer.jsx              ← Holding detail drawer (Layer 3)
├─ panes.jsx               ← Dashboard / Holdings / Daily(3 state) / Research / News
├─ timeline.jsx            ← TimelineDesktop / TimelineMobile / LanePills
├─ trade-log.jsx           ← Trade wizard + Log list/detail + Disclaimer modal
│
├─ daily-report-print.html ← PDF 8 頁長報告（C/D 兩款封面）
│
├─ report-styles/          ← 設計探索遺留（C/D 封面草稿，已收斂進 print.html）
│  ├─ main.jsx             (design canvas 入口)
│  ├─ 04-mitpress.jsx      (C 版封面 prototype)
│  └─ 04a-migrant.jsx      (D 版封面 prototype)
└─ report-explorations.html ← 設計 canvas（接手者可忽略）
```

---

## 8. 接手者守則

1. **一切設計決策都記在這份文件，不要自己重新發明。**
2. 改色之前先看 §1.1，這個產品**沒有紅色**。
3. 改字重前看 §1.2，**`.serif` 不能加 inline `fontWeight`**。
4. 加新 pane 之前先看 §2 的 7 個 routes，新增要加 tab 入口。
5. 改 /daily 三 state 之前先讀 §3.4，**永遠 2 步驟、永遠不加壓力測試**。
6. PDF 報告永遠 8 頁固定篇幅（§4.2），LLM 生成不準時把篇幅讓給編輯反思。
7. 「加入觀察」、「壓力測試」**已被刻意移除**，不要復活。
8. **黑底 hero 是強調手段不是裝飾**。每個 pane 至多一塊大黑底 hero。

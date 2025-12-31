# /情報 · NEWS — UI/UX 完整規格

> **範圍：** `panes.jsx · PaneNews` + `timeline.jsx`（TimelineDesktop / TimelineMobile / LanePills / EventCard）+ `data.js · EVENTS / EVENT_LANES` + `styles.css` 的 `.now-pulse / .now-sweep / .event-card`。
> **核心信念：** 不是 Bloomberg、不是 Twitter — 是「**只挑跟你持倉有關的事，按時間軸放好**」。資訊密度 ≠ 焦慮密度。

---

## 0. 頁面定位

| 維度          | 規格                                                            |
| ------------- | --------------------------------------------------------------- |
| 入口          | App nav `/news`（情報）                                         |
| 同層          | dashboard / holdings / daily / research / news                  |
| 兩個視角      | **文字流**（stream，敘事體）／ **時間軸**（timeline，全景座標） |
| 預設視角      | `stream` — 因為「只看跟我有關的三條」是最低噪音入口             |
| Section title | kicker `情報脈絡 · 04 / 28` · title `只挑跟你持倉有關的。`      |

> 關鍵：時間軸不是「更全」的視角，是「**更橫向**」的視角 — 多了未來 7 天 + 8 條軌道。文字流則是「**更精**」的視角 — AI 已挑好 3 條跟你部位最相關。

---

## 1. 視角切換 · Segmented Control

```
┌─────────────────┐
│  文字流  時間軸 │   ← inline-flex pill, padding 4
└─────────────────┘
```

| 規格             | 值                                                                     |
| ---------------- | ---------------------------------------------------------------------- |
| 容器             | `display: inline-flex; padding: 4; bg rgba(11,18,14,0.06); radius 999` |
| 按鈕（active）   | `bg var(--ink); color var(--bone-soft)`                                |
| 按鈕（inactive） | `bg transparent; color var(--ink-soft)`                                |
| Padding          | `8px 20px`                                                             |
| Font             | 12px / inherit family                                                  |
| Transition       | `all 200ms`                                                            |

**禁止：** 加底線 indicator、加 icon、加滑動高亮（保持「兩個態」即可）。

**LanePills 條件出現：** 只有切到 `timeline` 才顯示分類 pills，stream 不需要（AI 已選好）。

---

## 2. 視角 A · 文字流（stream）

### 2.1 結構（每篇）

```
┌─────────────────────────────────────────────┐
│  [2330 +3.20%]  [2454 -2.71%]   13:42 · 工商  │  ← ticker chips + caps time
│                                              │
│  外資連 3 日買超台積電 1.4 萬張，N2 量產時程提前  │  ← H3 serif, 20-26px
│                                              │
│  你持倉 2330 台積電將直接受惠。建議：維持持有，   │  ← body 14px, ink-soft
│  觀察 N2 客戶名單公布。                          │
└─────────────────────────────────────────────┘
   borderTop 1px rgba(11,18,14,0.08) · paddingTop 28
```

### 2.2 Ticker chip 雙色機制（重要 DNA）

| 漲跌         | 規格                                                                           |
| ------------ | ------------------------------------------------------------------------------ |
| `up`         | `bg rgba(236,102,45,0.10); color var(--cta)` ← 橘色（這個產品的「順風」色）    |
| `warn`（跌） | `bg rgba(60,60,60,0.08); color var(--negative)` ← 灰，**不是紅**（不放大焦慮） |
| 共用         | `padding 4 10; radius 999; fontSize 11; .num`                                  |

> ⚠ **紅線**：跌幅 ticker 的 chip 不能用紅色 — 這違反產品「降焦慮」的核心信念。整個 v2 沒有任何紅色 chip。

### 2.3 文案結構（給 LLM 生成參考）

每篇 3 元素，**順序固定**：

1. **Headline** — 客觀事實（外資買超 / 法說指引 / 規格升級），不帶情緒
2. **Body 第一句** — 「你持倉 X 將…」直接連結到使用者部位
3. **Body 第二句** — 動作建議（維持／觀察／分批／停損預警）

> 沒有「請注意」「警告」「立即」這類情緒詞。AI 是冷靜的副駕駛，不是新聞主播。

### 2.4 字級系統

| 元素      | 規格                                                                          |
| --------- | ----------------------------------------------------------------------------- |
| Headline  | `.serif` · `clamp(20px, 2vw, 26px)` · lineHeight 1.35 · letterSpacing -0.01em |
| Body      | 14px · ink-soft · lineHeight **1.7** · maxWidth **720px**                     |
| Caps time | `.caps`（mono · 10-11px · letterSpacing 0.18em）                              |

> Body maxWidth 720px 是**閱讀寬度**鐵律 — 桌機再寬也不能拉滿，否則眼睛追行困難。

### 2.5 入場動畫

每篇套 `className="fade-up" data-delay={i}`：

- `fadeUp` 480ms `cubic-bezier(.2,.7,.2,1)` from `translateY(12px) opacity:0`
- `data-delay={i}` 串接交錯（每篇 +80ms 左右）
- **限制：** 只動 transform / opacity，never animate height / margin

---

## 3. 視角 B · 時間軸（timeline）

### 3.1 全景座標系（核心 DNA）

```
                  昨日   今天    明天    +2d    +3d    +4d    +5d    +6d    +7d
                  04/27  04/28   04/29   04/30  05/01  05/02  05/03  05/04  05/05
                    │      │      │      │      │      │      │      │      │
法說 / 財報   ┃      │   ┃■┃    ┃■┃    ┃■┃                              ┃■┃
除權息       ┃                              ┃■┃                       ┃■┃
央行 / 政策   ┃      │      ┃■┃            ┃■┃            ┃■┃
產業事件     ┃   ┃■┃         ┃■┃                          ┃■┃
法人動向     ┃   ┃■┃   ┃■┃
解禁 / 增減資 ┃                              ┃■┃
AI 偵測      ┃   ┃■■┃ ┃■┃   ← 紅色軌道（C44536），警示但不焦慮
文字新聞     ┃   ┃■┃   ┃■┃
                              ↑
                        NOW · 13:36 雷達紅線（橘色）
```

### 3.2 8 條 Lane 顏色分類（不可亂改）

| Code          | Label         | Color     | 含義                      |
| ------------- | ------------- | --------- | ------------------------- |
| `earnings`    | 法說 / 財報   | `#EC662D` | 品牌橘 — 最高優先級       |
| `dividend`    | 除權息        | `#7C9A85` | 苔綠 — 確定性收益         |
| `policy`      | 央行 / 政策   | `#3D5A6C` | 深藍灰 — 機構肅穆         |
| `industry`    | 產業事件      | `#A87C5A` | 暖棕褐 — 結構性題材       |
| `institution` | 法人動向      | `#5C6B5E` | 暗綠 — 籌碼面             |
| `unlock`      | 解禁 / 增減資 | `#8C7A6B` | 灰褐 — 中性事件           |
| `signal`      | AI 偵測       | `#C44536` | 警示紅 — **唯一可用紅色** |
| `news`        | 文字新聞      | `#9B9B9B` | 中性灰 — 背景資訊         |

> ⚠ 紅色（`#C44536`）只給 AI 偵測 lane，其它任何頁面元素都不能用此色。

### 3.3 桌機版 · 橫向 lanes

#### 網格結構

- 容器 `overflowX: auto`
- `gridTemplateColumns: 120px repeat(9, 140px)`
- Day header 高 ~52px：rel 標籤（昨日/今天/+Nd）+ 大日期 `.num` + 週N
- 每條 lane 高 minHeight 64
- Lane label 區：左側 8×8 色塊 + label，邊框 right 1px rgba(11,18,14,0.08)
- 每格 padding 6 4，分隔線 right 1px rgba(11,18,14,0.04)（極淡）

#### Today column

- `dayLabels(0).rel = '今天'`
- 大日期改用 `var(--cta)` 橘色（其他天用 ink）
- Today 之上覆蓋 NOW 雷達線（見 §4）

#### EventCard（cell 內）

```
┌──────────────────┐
│ 13:42      2330  │  ← time(.num 10) + ticker(lane.color 10)
│ 外資連 3 日買超...│  ← title 11px lineHeight 1.45
└──────────────────┘
```

- bg `#FAFAFA` · border `1px rgba(11,18,14,0.08)` · borderLeft `3px lane.color`
- borderRadius 4
- isPast → `opacity 0.55`（過去事件淡化但保留）
- 同格多事件 → 第二張起 `marginTop: 4`（疊放，不堆橫向）
- impact `high` → title fontWeight 600，否則 500

#### Hover

- `.event-card:hover` → `bg #fff` + `border rgba(11,18,14,0.24)` + `translateY(-1px)` + `shadow 0 4px 12px rgba(11,18,14,0.06)`
- transition `all 180ms`

### 3.4 手機版 · 縱向流

桌機的橫向時間軸在手機完全失效（4-5 條 lane × 9 天無法塞），所以**換成另一套 IA**：

```
昨日 04/27 週日                      6 件
─────────────────────────────────────
13:36  ▌ AI 偵測 · 702157  ●        ← high impact 補橘點
       ▌ 華星光購爆量 +312%...
       ▌ AI 偵測

11:08  ▌ 文字新聞 · 3013
       ▌ 晟銘電法說：IT 訂單能見度...
       ▌ MoneyDJ
─────────────────────────────────────

今天 04/28 週二                      4 件   ← borderBottom 2px var(--cta)
─────────────────────────────────────
...
```

#### 規格

- 按 dayOffset 分群，每群一個 sticky 標頭
- 標頭 `position: sticky; top: 0; bg var(--bone-soft); z-index: 1`
- 今天的標頭 borderBottom `2px solid var(--cta)`（其他天 1px rgba 淡）
- 每件事件 row：`gridTemplateColumns: 48px 4px 1fr; gap 12; padding 12 0`
  - 48px：時間（.num 11px）
  - 4px：lane 色條（borderRadius 2）
  - 1fr：lane label caps + ticker + impact dot + title 13px + source 10px

#### Filter 行為

- 套 `activeLane !== 'all'` → 該 lane 以外整天若無事件，整段不渲染
- 不要 placeholder「沒有事件」

---

## 4. NOW 雷達紅線（時間軸標誌動畫）

> 這是這頁的「招牌動畫」— 必須保留，比任何 hover 動效更重要。

### 4.1 結構

NOW line 在 today 那欄內依時間（`13.6 → 13:36`）的位置 `left: labelCol + dayCol * 0 + (NOW_TIME / 24) * dayCol` 畫一條 1px 橘線，內含三個元素：

| 子元素                    | 規格                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **NOW · 13:36 標籤**      | top -10, left -28；橘底白字小膠囊 padding 2 6 fontSize 10 letterSpacing 0.06em                                 |
| **`.now-pulse` 圓點**     | top 36, left -3, 7×7 圓；持續呼吸光暈 `box-shadow 0→10px` rgba(236,102,45,0.55)→0；1800ms ease-in-out infinite |
| **`.now-sweep` 雷達掃光** | 沿 NOW 線從 -80px 落到 640px；漸層 5px 寬；`7s cubic-bezier(.4,0,.6,1) infinite`；模擬「雷達掃描」的能量條     |

### 4.2 動畫時序（協同）

```
Pulse  ┃ ●○●○●○●○ 1.8s  loop  → 心跳
Sweep  ┃    ↓        ↓    → 7s  loop  → 雷達掃描
```

兩個動畫**獨立 loop、不對齊**，這是刻意 — 自然的隨機感。

### 4.3 效能/紅線

- 動畫元素 `pointerEvents: none` → 不擋點擊
- 只動 `box-shadow` 和 `transform: translateY` → GPU 友善
- `position: absolute; overflow: visible` → 跨越 lane 邊界
- **禁止改 prefers-reduced-motion 時依然 loop**（建議：媒體查詢縮短 sweep 為單次或停留）

---

## 5. Lane Pills（時間軸頂部分類器）

### 5.1 結構

```
[全部]  [法說 / 財報]  [除權息]  [央行 / 政策] ...
   ▲ active
```

### 5.2 規格

| 狀態                 | bg           | color             | border                  |
| -------------------- | ------------ | ----------------- | ----------------------- |
| Active（特例：全部） | `var(--ink)` | `#FAFAFA`         | 1px ink                 |
| Active（lane）       | `lane.color` | `#FAFAFA`         | 1px lane.color          |
| Inactive             | transparent  | `var(--ink-soft)` | 1px rgba(11,18,14,0.12) |

- padding `6 12` · radius 999 · fontSize 11 · fontWeight 600
- 「全部」加 `letterSpacing: 0.05em`
- transition `all 180ms`
- gap 6 · flexWrap

> Pills 只在時間軸顯示。文字流不需要分類（AI 已挑好）。

---

## 6. EventDrawer（事件詳情）

點擊 EventCard / 縱向流項目 → 開 EventDrawer（drawer.jsx 中的 `EventDrawerBody`）。
規格沿用 §HOLDINGS-PAGE-SPEC §6 Drawer 系統（同一條 drawer，body 不同）。

事件 drawer 內必含：

1. Lane label 色塊 + 事件時間 + ticker
2. Headline + source
3. 「為什麼跟你有關」段落（AI 動態填入：對你哪檔部位影響最大）
4. 行動建議（維持／觀察／加減碼）
5. Related events（同 ticker 的近期事件 timeline 縮圖，可選）

---

## 7. 動畫總覽（NEWS 頁專屬）

| §   | 動畫                 | 元素                | 時長 / 緩動                               | 用途                                    |
| --- | -------------------- | ------------------- | ----------------------------------------- | --------------------------------------- |
| 1   | **Pane fade-in**     | section root        | 380ms `cubic-bezier(.2,.7,.2,1)`          | 入場                                    |
| 2   | **fade-up 串接**     | stream `<article>`  | 480ms · stagger by `data-delay`           | stream 篇章逐一現身                     |
| 3   | **NOW 心跳**         | `.now-pulse`        | 1800ms ease-in-out **infinite**           | 時間軸生命跡象                          |
| 4   | **NOW 雷達掃光**     | `.now-sweep`        | 7s `cubic-bezier(.4,0,.6,1)` **infinite** | 時間軸主動畫                            |
| 5   | **EventCard hover**  | `.event-card:hover` | 180ms                                     | translateY(-1) + shadow + bg → 提示可點 |
| 6   | **Segmented switch** | view buttons        | 200ms `all`                               | 文字流 / 時間軸切換色塊滑入             |
| 7   | **Lane pill switch** | LanePills           | 180ms `all`                               | 篩選反饋                                |

### 紅線

1. **不要為 stream 加 hover lift** — stream 是閱讀體，hover 反而打斷
2. **不要為 EventCard 加 ripple / 黑底翻轉** — 一律 translateY + shadow
3. **NOW 動畫絕不可關閉** — 即使 reduced-motion 也保留 pulse（縮成 1 秒一次），sweep 可降為 single shot
4. **不要在切換視角時加滑動** — 純 fade（200ms），保持「兩個獨立空間」概念

---

## 8. 資訊架構決策（接手請理解再改）

### 為什麼 stream 預設？

- 使用者每天打開最常想要的是「**今天哪三條跟我有關**」，不是「未來 7 天有哪些事」
- 時間軸是**進階模式**（盤前 / 週末規劃用），不該強迫每天看

### 為什麼 8 條 lane 不是 5 / 12？

- 5 條太擠（earnings + signal + news 就佔 3 條，剩 2 條塞不下產業/政策/籌碼/事件）
- 12 條太散（使用者 cognitive load 上限是 7±2）
- 8 條剛好覆蓋台股投資人的 mental model：法說 / 配息 / 政策 / 產業 / 籌碼 / 解禁 / AI 警示 / 新聞

### 為什麼過去事件 opacity 0.55 而不是隱藏？

- 「**過去發生過什麼**」是判斷 trend 的關鍵（昨天 AI 偵測到爆量 → 今天股價走到哪？）
- 但要弱化、讓今天和未來成為主角

### 為什麼 NOW 線那麼搶眼？

- 整個時間軸的「**閱讀錨點**」就是 NOW
- 沒有它，使用者要花 2 秒判斷「現在在哪」
- 雷達掃光 + pulse 雙動畫 = 「這個產品是活的、AI 在守著」的潛意識訊號

---

## 9. ❌ 接手請不要動的決策

1. **預設視角是 stream，不是 timeline** — 別調換
2. **跌幅 ticker chip 不能變紅** — 用灰（v2 全站零紅色，除 AI signal lane）
3. **NOW 雷達線的兩個動畫（pulse + sweep）必須同時存在** — 缺一個都失去靈魂
4. **時間軸範圍永遠是 -1 ~ +7（共 9 天）** — 不要擴展到 +14 / +30，會破壞 cell 寬度密度
5. **文字流的 body maxWidth 720px 不能拿掉** — 閱讀寬度鐵律
6. **8 條 lane 的顏色配置是設計過的色相環，不要重排**
7. **stream 和 timeline 是「兩個視角看同一份資料」，不是「兩個不同資料」** — 都從 `window.EVENTS` 拉

---

## 10. 接手檢查清單

```
☐ 切到 /news，預設是 stream，不是 timeline
☐ stream 三篇文章入場有交錯 fade-up
☐ ticker chip 跌幅是灰色（不是紅色）
☐ 切到 timeline，能看到 NOW 雷達線在 today 欄
☐ NOW 線有兩個動畫：pulse 心跳 + sweep 掃光
☐ Lane pills 出現在 timeline 視角，不出現在 stream
☐ EventCard hover 有 translateY(-1) + shadow
☐ 過去事件 opacity 0.55（淡化但可見）
☐ 切手機版，timeline 變縱向流，不再是橫向 grid
☐ 縱向流的 day header 是 sticky
☐ 點任一事件能開 EventDrawer
☐ 視角切換用 segmented control，不是 tab 列
```

— END NEWS-PAGE-SPEC —

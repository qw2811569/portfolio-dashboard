# 持倉頁面規格 · Holdings Page Spec

> 給接手 Claude Code：本文件規範**主畫面的持倉列表頁**——使用者進入 app 主要互動的清單頁。  
> 對應檔案：`v2/holdings.jsx` · 主元件：`Holdings` / `Row` / `RowDetail`  
> 路由：`/holdings`（在 app shell 的分頁切換中）  
> **本文件不含右側抽屜**——抽屜規格獨立在 `DRAWER-SPEC.md`，本頁的「展開完整詳情 →」按鈕觸發抽屜。

---

## 0. 設計原則（為什麼長這樣）

### 0.1 三層資訊架構（CRITICAL · 不要打破）

整個 app 是一個三層資訊金字塔，本頁佔了 Layer 2：

| Layer                  | 在哪                 | 回答的問題     | 互動成本              |
| ---------------------- | -------------------- | -------------- | --------------------- |
| **Layer 1 · Hero**     | 首頁（`/dashboard`） | 我整體今天怎樣 | 0 click（看一眼就走） |
| **Layer 2 · 持倉列表** | **本頁**             | 哪幾檔該注意   | 1 click（展開單檔）   |
| **Layer 3 · 詳情抽屜** | 點「展開完整詳情」   | 這檔該不該動   | 2 click（深度決策）   |

**本頁的職責是「讓使用者快速掃描 20 檔 + 對 1-2 檔做半深入了解」。**  
不是「讓使用者在這裡完成所有決策」（那是 Layer 3 抽屜的事）。

### 0.2 為什麼用 Accordion 而非分頁

過去版本試過「點一檔換到詳情頁」、「彈跳 modal」，都失敗。原因：

1. 換頁→ 失去「20 檔在一起的脈絡感」，使用者會忘記比較
2. Modal → 視覺壓迫，使用者覺得被打斷

**Accordion（行內展開）解法：**

- 行展開時其他行還在原位
- 視覺仍是「一份清單」
- 展開的內容不深，只給「決定要不要再點開抽屜」的線索

### 0.3 預設展開「最該看的一檔」

進入頁面時 `openCode` 預設為 `'702157'`（華星光元大58購）——這是當前最該關注的檔。

> 為什麼預設展開：使用者打開頁面**第一眼就有事可看**，不會面對 20 個收起來的 row 不知所措。

> 為什麼只展一檔：accordion 同時間只展開一個（點新的會自動收舊的）——保持掃描感。

### 0.4 不要做的事

- ❌ 不要加「批量勾選 + 批量操作」（這不是試算表）
- ❌ 不要加列表內 inline 編輯股價、股數（避免使用者誤改部位資料）
- ❌ 不要加「拖曳排序」（已有 sort 下拉，不需要拖）
- ❌ 不要加列表分頁（20 檔不夠多到需要分頁）
- ❌ 不要把 row 改成卡片格狀（卡片格會破壞「一份清單」的編輯氣質）
- ❌ 不要加「收藏 / 觀察清單」按鈕（已持有，邏輯不通）

---

## 1. 頁面結構（由上到下）

```
[SectionTitle]                    Kicker + 大標 + Lead
[Filter Bar]                       6 個 tab + 排序下拉
─── 1px 細線 ───
[Row #1 收起]                      barInner | 代碼 | 名稱+資料 | spark | PnL | ›
[Row #2 展開]
  ├─ row 本身
  └─ acc 摺疊內容（展開時顯示）
       ├─ 成本 vs 現價（軌道圖）
       ├─ 市值佔比（大數字）
       └─ AI 觀察 + [btn] 展開完整詳情 →
[Row #3 收起]
...
[Row #20 收起]
─── footer ───
[Caps] 顯示 N / 20 檔        [btn ghost] 全部摺疊
```

---

## 2. SectionTitle（頁面頂部標題組）

### 2.1 內容

```
[Caps] 持倉 · 20 檔 · 點哪行就展哪行

[serif clamp(36px, 5.5vw, 64px) · weight 900 · letter-spacing -0.02em]
一行就是一檔。

[14-16px · ink-soft · max-width 580px]
預設只展開最該看的一檔，其餘收起。不切頁、不跳轉，全部都在這一頁。
```

### 2.2 規則

- **kicker** 用 `<Caps>`，告訴使用者「這頁在做什麼 + 互動方式」
- **title** 是 editorial 大標——三段式（kicker / title / lead）來自 atoms.jsx 的 `<SectionTitle>`
- **lead** 解釋互動規則，不行銷文案
- **不要加 icon**（破壞 editorial 氣質）

---

## 3. Filter Bar（篩選列）

### 3.1 結構

```
[左側：6 個 tab（橫排）]                              [右側：排序下拉]
[全部 20] [個股 16] [權證 3] [ETF 1] [賺 11] [賠 8]    Caps「排序」 + select
```

### 3.2 Tab 規則

| 屬性          | 規格                                                      |
| ------------- | --------------------------------------------------------- |
| 排版          | flex-row + flex-wrap（手機 2 行排）                       |
| 內容格式      | `[標籤名 數字]` 例：`全部 20`                             |
| 預設 active   | `all`                                                     |
| Active 樣式   | bg `var(--cta)` 橘 + color `var(--bone-soft)`             |
| Inactive 樣式 | bg transparent + color `var(--ink)` + 1px ink-deep border |
| 圓角          | 999（pill 形狀）                                          |
| Padding       | 6px 16px                                                  |
| 字級          | 13px                                                      |
| Hover         | 邊框變深                                                  |

**tab 數字必須來自實際資料 count，不要寫死。**

### 3.3 6 個 tab 的篩選邏輯

| tab  | filter key | 篩選條件             |
| ---- | ---------- | -------------------- |
| 全部 | `all`      | 不篩                 |
| 個股 | `stock`    | `kind === 'stock'`   |
| 權證 | `warrant`  | `kind === 'warrant'` |
| ETF  | `etf`      | `kind === 'etf'`     |
| 賺   | `win`      | `pnl > 0`            |
| 賠   | `loss`     | `pnl < 0`            |

### 3.4 排序下拉

```
Caps「排序」 + <select>
  P&L 絕對值（預設）
  報酬率
  市值
</select>
```

**規則：**

- select 樣式：圓角 999、1px ink-deep border、padding 6px 12px、fontSize 13、background transparent
- 預設 `pnl`，依 `Math.abs(b.pnl) - Math.abs(a.pnl)` 降冪
- `pct` 依 `b.pct - a.pct` 降冪（不取絕對值——讓賺最多的在最上）
- `market` 依 `b.market - a.market` 降冪（大部位在前）

---

## 4. Row（單筆持倉列）

### 4.1 桌機版欄位（左 → 右）

```
[左 8px 彩色直條] [代碼] [名稱+標籤+資料] [Sparkline] [P&L+百分比] [›]
   bar           code    name+meta         spark      number      chev
   訊號色        4 字     主視覺            120×24      右對齊      40px
```

#### 4.1.1 左側彩色直條 `<div className="bar tone" />`

- 寬 8px、高 = row 高度
- 顏色由 `tone` 決定：
  | tone | 條件 | 顏色 |
  |---|---|---|
  | `up` | `pnl > 0` | `var(--cta)` 橘 |
  | `down` | `pnl < 0 && signal !== 'cut'` | `var(--negative)` 紅 |
  | `warning` | `pnl < 0 && signal === 'cut'` | `var(--cta-soft)` 燙金（破停損） |
  | `flat` | `pnl === 0` | `var(--bone-deep)` 米 |

#### 4.1.2 代碼

- `.num` className（用 IBM Plex Mono）
- fontSize 13px、color `var(--iron)`
- 寬度固定欄位（grid template 內固定寬）

#### 4.1.3 名稱 + 標籤 + 資料（中間欄、最寬）

第一行：

```
[serif 18px] 華星光元大58購   [caps] 權證 · 半導體   [pill] 主力進場
```

- 名稱 `.serif` className（自帶 weight 900）、letter-spacing -0.005em
- 類型 + 產業：caps 樣式，10px、iron 色
- 訊號 pill：fontSize 10、padding 2px 8px、bg 由 signal 決定（cut→紅、其他→橘）

第二行：

```
[num 12px iron] 1,000 股 · 成本 3.20 · 現價 3.62
```

#### 4.1.4 Sparkline（迷你走勢圖）

- 大小 ~120×24
- 從 `window.sparkSeries(code, price, pct)` 計算
- 正向用 `var(--cta)`，負向用 `var(--negative)`
- 在手機 frame 自動隱藏（移到 PnL 旁邊變 mini 版）

#### 4.1.5 P&L（右對齊）

```
[num 18px pos/neg]  +$48,200    ← 主數字
[num 12px pos/neg]  +12.84%      ← 百分比
                    ↑ opacity 0.8
```

**重要規則：** `$` 符號要做小：

```jsx
<span
  className="sym"
  style={{
    fontSize: '0.7em',
    verticalAlign: '0.1em',
    opacity: 0.55,
    marginRight: '0.05em',
  }}
>
  $
</span>
```

這個排版細節讓數字本身（48,200）成為視覺主角，符號退居次要——是 v2 的特徵。

#### 4.1.6 Chev（右側展開指示）

- `›` 字符
- 寬 40px 容器、右對齊
- expanded 時旋轉 90deg（變 `⌄`）
- transition 200ms

### 4.2 互動

| 事件                         | 行為                                                                     |
| ---------------------------- | ------------------------------------------------------------------------ |
| 點擊整個 row                 | toggle 展開（accordion），展新檔同時自動收舊檔                           |
| Hover row（桌機）            | 背景變 `rgba(11,18,14,0.03)`                                             |
| Click row 已展開             | 收起該行                                                                 |
| Click 內部「展開完整詳情 →」 | **不觸發 row toggle**（用 `onClick` stopPropagation 或不冒泡），開啟抽屜 |

### 4.3 Row 高度

- 收起時：~72px（含 padding 18px 上下）
- 展開時：72px + acc 動態高度

---

## 5. RowDetail（accordion 展開內容）

展開時的內容區，**只給最關鍵 3 件事**——不要塞滿，留動機讓使用者繼續點抽屜。

### 5.1 三欄結構（auto-fit grid）

```
gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))'
gap: 32
```

### 5.2 第一欄 · 成本 vs 現價（軌道圖）

```
[Caps] 成本 vs 現價

  [軌道：水平軸線、左右兩端是 cost / price]

  ───────●───────────  ← 中央是「成本」黑點
         ↑
  $3.20         $3.62
```

**規則：**

- 軸線 height 2px、bg `var(--bone-deep)`
- 中央 cost 點：黑色 1px×14px 細條（位於 50% 處）
- 偏移 bar：從中央往現價方向延伸
  - 正向：往右、用 `var(--cta)`
  - 負向：往左、用 `var(--negative)`
- bar 寬度：`Math.min(50, Math.abs(inRange) * 0.5) + '%'`（限制在 50% 內避免溢出）
- 上方標 `成本`、下方左右標 `$cost` / `$price`

### 5.3 第二欄 · 市值佔比

```
[Caps] 市值佔比

[num display-md] 12.4 %
                 ↑ 大字

[num 12px iron] 市值 $48,200
```

**規則：**

- 大數字用 `.num.display-md` className
- 百分號小、灰色、跟在數字後面
- 下方一行小字顯示原始市值

### 5.4 第三欄 · AI 觀察（跨整列、底部分隔）

```
─── 細線分隔（borderTop） ───

[Caps] AI 觀察 · 信心 88% · 已過 AccuracyGate

[serif 17px ink-soft line-height 1.65, max-width 680]
標的華星光本週站穩月線、量增 30%。權證價內度高，距到期 3.5 個月。
主力剛進場那天你跟到，沒空軍壓力，抱緊處理。

[btn primary] 展開完整詳情 →
```

**規則：**

- 用 `gridColumn: '1 / -1'` 跨整列
- 上方 `paddingTop: 18` + `borderTop: 1px solid rgba(11,18,14,0.06)`
- AI 文案來自 `insightMap[code]`，無對應時 fallback：「本檔目前沒有特殊訊號。展開可看法人動向與成本／市價落差，或進入詳情頁。」
- 文案用 `.serif`（讓觀察有「重量感」）
- 「展開完整詳情 →」是 cta primary button，**唯一行動**——不要加其他按鈕

### 5.5 不要做的事

- ❌ 不要加 K 線圖、歷史走勢圖（保留給未來「技術線圖」按鈕，不在 inline）
- ❌ 不要加新聞列表（這在 `/news` 頁）
- ❌ 不要加 6 個按鈕（「立即下單」「設提醒」「分享」…）
- ❌ 不要加「編輯買進論述」（這在抽屜內 Layer 3）
- ❌ 不要加 5 個資訊欄位（保持 3 個——成本/市值/AI 觀察）

---

## 6. 頁尾（Footer）

```
[Caps] 顯示 N / 20 檔            [btn ghost] 全部摺疊
```

**規則：**

- left：顯示當前篩選後 row 數 / 總 20
- right：點擊將 `openCode` 設為 `null`、收起所有展開
- 用 `display: flex`、`justifyContent: 'space-between'`、`flexWrap: 'wrap'`、`gap: 16`

---

## 7. 響應式 · 手機版（CRITICAL）

### 7.1 SectionTitle

- title `clamp` 自動縮（從 64 → 36）
- lead 字級 16 → 14
- max-width 自動撐滿容器

### 7.2 Filter Bar

- tab + 排序原本是 row + space-between，**手機改成 column**：
  - 第一行：6 個 tab（會 wrap 成 2 行）
  - 第二行：「排序」 + select
- tab 字級 13 → 12
- tab padding 6px 16px → 5px 14px

### 7.3 Row（最關鍵的手機調整）

桌機 grid 是「彩條 | 代碼 | 名稱欄 | spark | PnL | chev」六欄，手機要重組：

```
[彩條] [代碼+類型]                    [P&L 主數字] [›]
       [名稱（serif）]                [百分比]
       [shares · cost · price]
       [tag pill 若有]

       [Sparkline 改放這裡，全寬 height 36]
```

**手機版規則：**

- `gridTemplateColumns: '8px 1fr auto 24px'`
- 桌機的 sparkline 欄位（120×24 中間欄）**隱藏**：`display: none`（用 `.row-spark` className）
- 開啟手機專屬 sparkline `.row-spark-mobile`：放在 PnL 旁邊或下方，尺寸縮成 ~64×16
- 名稱字級 18 → 16
- 標籤類型 row 自動 wrap
- shares/cost/price 那行 fontSize 12 → 11
- P&L 主數字 18 → 17
- 百分比 12 → 11
- chev 寬 40 → 24

### 7.4 RowDetail accordion

- grid 從 `auto-fit minmax(260px, 1fr)` 自動變單欄
- 每欄之間 gap 32 → 24
- 軌道圖（成本 vs 現價）寬度自動撐滿
- 市值佔比大字 clamp 縮
- AI 觀察文字 17 → 15
- 「展開完整詳情 →」按鈕 padding 加大、變全寬：
  ```
  width: 100%
  padding: 14px 20px  ← ≥ 44px 觸控高
  textAlign: center
  ```

### 7.5 手機觸控優化

- row 整列點擊區 ≥ 56px 高（確保拇指好點）
- accordion 展開動畫 300ms（手機要稍慢一點，避免突兀）
- 「展開完整詳情 →」用 `:active` 加 `transform: scale(0.98)` 反饋

### 7.6 Footer

- 桌機 row（左右）→ 手機 column（上下堆疊）
- 「全部摺疊」按鈕全寬

---

## 7.99 動畫規格（CRITICAL · 接手最常做錯的部分）

> 這頁的動畫**是設計的一部分，不是裝飾**。沒有這些動畫，整頁會變成普通的列表頁，失去 v2「精細、克制、編輯室質感」的觸覺。  
> 過去 Claude Code 接手後最常見的問題：把動畫全部刪掉、或改成 default 的 `transition: all 0.3s` 草率收場。**請勿如此。**

### 動畫設計總原則（先讀這個）

| 原則                              | 為什麼                                                                 |
| --------------------------------- | ---------------------------------------------------------------------- |
| **只動 transform，不動 opacity**  | webview 動畫卡 pending 時會整片消失，避免使用者看到「白屏一秒」        |
| **緩動曲線只用兩種**              | `cubic-bezier(.2,.7,.2,1)`（主要 · 慢出快進）+ `ease-in-out`（呼吸感） |
| **時長分三檔**                    | 微反饋 180-220ms / 列表互動 280-360ms / 入場 380-540ms                 |
| **絕不超過 600ms**                | 過長動畫會讓使用者感覺「卡」                                           |
| **彈跳曲線（spring/bounce）禁用** | 與 editorial 美學衝突，會顯得幼稚                                      |
| **prefers-reduced-motion 必尊重** | 全域已設定 0.01ms 跳過，不要自己加 motion                              |

---

### 動畫 1 · Pane Fade-in（頁面入場）

**觸發：** 切換到持倉頁時，整個 `<section>` 從稍下位置淡入。

**規格：**

```css
.pane-fade {
  animation: paneFade 380ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
@keyframes paneFade {
  from {
    transform: translateY(8px);
  }
  to {
    transform: none;
  }
}
```

**規則：**

- 整個 pane 套 `.pane-fade` className
- **只動 transform**，不動 opacity（避免 webview pending 整片消失）
- 8px 是「察覺得到但不誇張」的位移
- 不要加 `opacity: 0 → 1`（已踩過坑）

---

### 動畫 2 · Row Hover Sweep（列懸停三段式）

**觸發：** 滑鼠移入 row。**這是這頁最重要的動畫**——讓人感覺「這檔在等我點」。

**三件事同時發生：**

```css
/* 1. 整列背景輕微泛橘 */
.row {
  transition: background 220ms ease;
}
.row:hover {
  background: rgba(236, 102, 45, 0.04);
}

/* 2. 左側 ::before 偽元素從寬度 0 → 3px 滑出（重點！） */
.row::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 0;
  background: var(--cta);
  transition: width 280ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.row:hover::before {
  width: 3px;
}

/* 3. expanded 狀態下 ::before 變黑（換到「鎖定」狀態） */
.row.expanded::before {
  width: 3px;
  background: var(--ink);
}
```

**規則：**

- 三件事「協同發生」——背景泛色 + 橘色直條從左邊滑出 + cursor 變 pointer
- ::before 用 `width` 動畫，不要用 `transform: scaleX`（scale 會模糊邊緣）
- 280ms 比背景的 220ms 稍長，視覺上像「橘條追上來」
- expanded 狀態 ::before **不消失，直接變色**——讓使用者知道「我選的這檔還在」

> ⚠️ **接手陷阱：** 若 row 有外層 hover effect（如 box-shadow），請刪掉。視覺只用「左側橘條 + 背景泛色」這兩件事——多了會雜。

---

### 動畫 3 · Chevron Rotation（展開符號旋轉）

**觸發：** Row 展開／收起時，右側 `›` 旋轉 90°。

**規格：**

```css
.row .chev {
  color: var(--iron);
  transition:
    transform 240ms ease,
    color 200ms;
  font-size: 18px;
}
.row.expanded .chev {
  transform: rotate(90deg);
  color: var(--ink);
}
```

**規則：**

- 只旋轉 90°，**不要 180°**（180° 變成 `‹`，邏輯反向）
- 旋轉同時顏色從 iron 變 ink（讓使用者再次確認 active）
- 240ms 比展開動畫（320ms）短一點——chevron 先轉到位、accordion 才完成

---

### 動畫 4 · Accordion Expand（展開展開內容）⭐ 最重要

**觸發：** 點擊 row、展開 RowDetail。

**規格（用 grid trick）：**

```css
.acc {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 320ms cubic-bezier(0.2, 0.7, 0.2, 1);
}
.acc-inner {
  overflow: hidden;
}
.row.expanded + .acc {
  grid-template-rows: 1fr;
}
```

**為什麼用 `grid-template-rows: 0fr → 1fr` 而不是 `max-height`：**

- `max-height` 動畫需要設定一個夠大的值，內容多時會卡頓 / 內容少時會留空白
- `grid-template-rows` 自動撐到實際內容高度，**動畫永遠精確到像素**
- 這是 v2 的進階技巧，不要改回 `max-height`

**完整 markup 結構：**

```jsx
<>
  <div className={'row ' + (open ? 'expanded' : '')}>...</div>
  <div className="acc" aria-hidden={!open}>
    <div className="acc-inner">
      <div className="acc-pad">
        <RowDetail ... />
      </div>
    </div>
  </div>
</>
```

**三層巢狀（不能省）：**

- `.acc` → 動畫容器（grid-template-rows）
- `.acc-inner` → `overflow: hidden`（裁掉收起時溢出的內容）
- `.acc-pad` → 給內容 padding（不要給 .acc 否則動畫不對）

**規則：**

- 320ms · `cubic-bezier(.2,.7,.2,1)` 的「慢出快進」感——展開像「翻開一頁紙」
- 同時間只展開一個（點新的會自動收舊的，由 React state 控制）
- `aria-hidden={!open}` 給輔助科技用，不要刪

> ⚠️ **接手陷阱：** 若改用 `framer-motion` 或 `AnimateHeight` library，會增加 bundle 且效果更差。**保留 CSS-only 的 grid trick。**

---

### 動畫 5 · Tab 切換（Filter Bar）

**觸發：** 點擊 filter tab。

**規格：**

```css
.tab {
  transition: all 200ms ease;
}
.tab:hover {
  color: var(--ink);
  background: rgba(11, 18, 14, 0.04);
}
.tab.active {
  background: var(--ink);
  color: var(--bone-soft);
}
```

**規則：**

- 200ms `ease`（這是少數可以用 `transition: all` 的場景）
- Active tab 變黑底白字——**不要加任何邊框**（破壞 pill 純粹形狀）
- Hover inactive tab：背景變淡灰、文字變黑
- **沒有「滑動 indicator 從一個 tab 滑到下一個」的動畫**（過度設計、雜亂）

---

### 動畫 6 · Sparkline 繪製

**觸發：** Sparkline 進入視窗或 row 展開時。

**規格：**

- 不在 spec 內加動畫——sparkline 是 SVG，繪製本身就有視覺生動性
- 不要加「path 從 0 到 1 描繪」的動畫（與 editorial 風格衝突）
- 不要加「點上下跳動」的動畫
- **保持靜態。**

---

### 動畫 7 · 進入 Drawer 時的主舞台縮放

**觸發：** 點擊「展開完整詳情 →」、抽屜滑入。

**規格：**

```css
body:not(.drawer-open) .stage {
  transition:
    transform 360ms cubic-bezier(0.2, 0.7, 0.2, 1),
    filter 360ms ease;
  transform-origin: center top;
}
/* 抽屜開啟時，主舞台輕微縮小 + 增加濾鏡 */
body.drawer-open .stage {
  /* （由 JS 加 class 觸發，本頁不需要實作，了解協作即可） */
}
```

**規則：**

- 點 detail button → drawer 從右滑入（360ms）+ 主舞台輕微縮放後退
- **本頁負責：** 點 detail button 後呼叫 `onOpen(stock)`，由父層觸發 drawer 邏輯
- 視覺上像「持倉清單退到背景，抽屜佔到前景」——景深感

---

### 動畫 8 · 手機版觸控反饋

**觸發：** 手機 frame 內點擊任何按鈕／row。

**規格：**

```css
/* mobile bottom nav 按鈕 */
.mobile-bottomnav .mtab {
  transition:
    color 200ms,
    transform 140ms;
}
.mobile-bottomnav .mtab:active {
  transform: scale(0.92);
}
```

**規則：**

- Row 點擊：可加 `:active { transform: scale(0.99); transition: 100ms; }`（極輕微「按下」感）
- Button cta primary：點擊瞬間 `transform: scale(0.98)`（80-100ms 快速回彈）
- **不要加「ripple 漣漪」**（Material design 風格，與 editorial 衝突）
- **不要加震動 / 觸覺**（vibrate API 在 v2 不用）

---

### 動畫 9 · 已不在持倉頁但需了解的協作動畫

| 動畫                            | 在哪                  | 與本頁關係               |
| ------------------------------- | --------------------- | ------------------------ |
| `breath` 7s 呼吸光暈            | Hero 頁背景           | 切過來時會看到，不要切壞 |
| `nowPulse` 1.8s 脈衝            | Daily timeline 今日點 | 與抽屜共存               |
| `nowSweep` 7s 掃光              | Daily timeline        | 與抽屜共存               |
| `paneSlideL/R` 320ms 方向感切換 | 手機版分頁切換        | 手機 nav 切到持倉時觸發  |

---

### 動畫接手檢查清單

- [ ] 整 pane 用 `.pane-fade`（380ms · 只動 transform）
- [ ] Row hover：背景泛橘 220ms + ::before 寬度 0→3px / 280ms
- [ ] Row.expanded 時 ::before 從橘變黑、寬度保持 3px
- [ ] Chevron 用 `transform: rotate(90deg)` · 240ms ease
- [ ] Accordion 用 `grid-template-rows: 0fr → 1fr` · 320ms `cubic-bezier(.2,.7,.2,1)`
- [ ] **不要**用 `max-height` 取代 grid trick
- [ ] **不要**用 `framer-motion` 或其他動畫 library
- [ ] **不要**動 opacity（webview 會出問題）
- [ ] **不要**加 ripple、bounce、spring 效果
- [ ] Tab transition 用 `all 200ms ease`
- [ ] Sparkline 保持靜態
- [ ] `prefers-reduced-motion` 全域 0.01ms 不要動

---

## 8. 元件 API

### 8.1 `<Holdings onOpen={handler} />`

主元件。`onOpen(stock)` 是「展開完整詳情」的 callback——觸發父層開抽屜。

### 8.2 `<Row h open onToggle onOpenDetail />`

- `h`：股票 object（含 code/name/pnl/pct/market/cost/price/shares/kind/industry/tag/signal）
- `open`：boolean，是否展開
- `onToggle`：點擊 row 時觸發
- `onOpenDetail`：點擊「展開完整詳情」時觸發

### 8.3 `<RowDetail h onOpenDetail />`

accordion 內容區。

---

## 9. 資料來源

### 9.1 `window.HOLDINGS`

整個持倉陣列（20 檔）。每檔結構：

```js
{
  code: '702157',           // 4-6 位代碼
  name: '華星光元大58購',
  kind: 'stock' | 'warrant' | 'etf',
  industry: '半導體',         // 產業類別
  shares: 1000,              // 股數
  cost: 3.20,                // 平均成本
  price: 3.62,               // 現價
  market: 48200,             // 市值
  pnl: 4200,                 // 損益
  pct: 12.84,                // 報酬率
  tag: '主力進場' | null,     // 訊號標籤（可選）
  signal: 'cut' | 'hold' | null,  // 訊號類別
}
```

### 9.2 `window.PORTFOLIO`

整體部位資料：

```js
{
  totalMarket: 388000,  // 總市值
  todayPnl: 6200,
  ...
}
```

### 9.3 `window.sparkSeries(code, price, pct)`

返回 sparkline 用的 30 天虛擬序列（陣列）。

### 9.4 `insightMap`（在 RowDetail 內）

AI 觀察文案的本地 map，by code。**接手請保留 hardcoded 文案**——這是給 demo 用的，未來要從 AI 服務拉，但不要刪掉內建範例。

---

## 10. 接手檢查清單

改持倉頁前過一次：

- [ ] SectionTitle 維持三段式（kicker / title / lead）
- [ ] 6 個 filter tab + 排序下拉，數量、文案、行為不變
- [ ] Row 是 accordion，**不是換頁、不是 modal**
- [ ] 預設展開 `'702157'`（最該看的一檔）
- [ ] 同時間只展開一個 row（點新的會自動收舊的）
- [ ] Row 左側彩色直條依 tone 變色（up/down/warning/flat）
- [ ] 名稱用 `.serif`、數字用 `.num`，**不在 inline 寫 fontWeight**
- [ ] `$` 符號用 `.sym` 縮小做次要（v2 特徵）
- [ ] 半形 minus `−` 不用 hyphen `-`
- [ ] RowDetail 只有 3 欄（成本對比 / 市值佔比 / AI 觀察）
- [ ] AI 觀察用 `.serif`、唯一 cta 是「展開完整詳情 →」
- [ ] 沒加 K 線圖、新聞列表、批量操作、收藏按鈕
- [ ] 手機 frame 在 390px Row 不破版（spark 隱藏、grid 重組）
- [ ] 「展開完整詳情 →」在手機改全寬 ≥ 44px 觸控高
- [ ] 點 detail 按鈕**不會誤觸 row toggle**（事件處理隔離）

---

## 11. 為什麼這份 spec 必要

過去 Claude Code 接手後持倉頁常做錯的方向：

1. **Row 改成卡片格** → 失去 editorial 清單氣質、視覺被切碎
2. **加了「立即下單」「批量勾選」按鈕** → 違反「持倉頁不是交易頁」的職責邊界
3. **AI 觀察被刪或變成 chip 列** → 失去 v2 的「serif 重量級觀察」這個視覺 DNA
4. **預設全部收起** → 使用者打開頁面面對 20 個 collapsed row 不知道從哪看起
5. **Sparkline 在手機沒處理** → 桌機 120px 寬硬擠到 390px row 內爆版
6. **點 detail 按鈕同時觸發 row toggle** → 點到後 row 收起，使用者看不到自己點開了什麼
7. **動畫被刪光或改成 default `transition: all 0.3s`** → 失去 v2 觸覺質感（**詳見 §7.99**）
8. **Accordion 改成 `max-height` 動畫** → 內容多時卡頓、少時留白（**保留 grid-template-rows 技巧**）
9. **加了 ripple / bounce / spring** → 與 editorial 美學衝突
10. **動了 opacity 入場動畫** → webview pending 時整片消失（**只動 transform**）

**接手務必：先讀這份再動手，特別是 §7.99 動畫規格。**

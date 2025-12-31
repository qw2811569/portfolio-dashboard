# v2 設計系統規格 · Visual Language

> 給接手 Claude Code：這份是**視覺與互動的真實來源**。任何 UI 改動前必須對照本文件。  
> 與 `HANDOFF.md`、`DAILY-PAGE-SPEC.md` 互補：HANDOFF 講「為什麼」，本文講「長什麼樣」。

---

## 1. 設計語言定位

**"Editorial Quiet"** — 編輯式、安靜、有重量

| 像                                            | 不像                                    |
| --------------------------------------------- | --------------------------------------- |
| Apartamento、The Gentlewoman、Migrant Journal | Bloomberg Terminal、TradingView、Notion |
| 紙本雜誌、年鑑、收藏級報告                    | Crypto dashboard、Discord、即時通訊     |
| 一杯黑咖啡 + 早報的儀式感                     | 即時推播、紅綠閃爍、警報音              |

**核心情緒：** 平靜的權威感。使用者點開會「坐下來慢慢看」，不是「立刻反應」。

---

## 2. 色彩系統（CRITICAL · 不要新增顏色）

### 2.1 完整 token

```css
:root {
  /* === 主色 · 由深到淺 === */
  --ink: #0b120e; /* 主文字、深底、最強對比 */
  --ink-soft: #2a312e; /* 次文字、卡片內小標 */
  --iron: #6b7672; /* 弱文字、metadata、Caps */

  /* === 米白系 · 由淺到深 === */
  --bone-soft: #fafaf7; /* 卡片背景、深色塊上的文字 */
  --bone: #f4f1ec; /* 主介面背景 */
  --bone-deep: #e5e2dd; /* 分隔線、dotted、未選中 chip */

  /* === Accent · 唯一強調色 === */
  --cta: #ec662d; /* 主橘 · 正向、CTA、highlight */
  --cta-soft: #c8884a; /* 燙金 · 警示、AI miss、weight=高 */

  /* === 群像表格專用（PDF P7 only） === */
  --pos: #2f7a45; /* 中性綠 */
  --neg: #b83a3a; /* 中性紅 */
  --negative: #b83a3a; /* 主介面危險信號（如 3013 破停損） */
}
```

### 2.2 顏色用法規則

#### ✅ 正確

- 正向 PnL → `--cta` 橘色
- CTA 按鈕（主要動作）→ `--cta` 背景 + `--bone-soft` 文字
- 主標題 highlight 一個轉折詞 → `--cta`
- AI 判錯 / 警示 → `--cta-soft` 燙金
- 主背景 → `--bone`，卡片 → `--bone-soft` 或白
- 黑底卡片 → `--ink`

#### ❌ 錯誤（接手不要做）

- ❌ 用綠色當正向（v2 主介面正向是橘色）
- ❌ 用紅色當「警示」（用 cta-soft 燙金，紅只給 negative=破停損這種程度）
- ❌ 用 cta 橘當警示（橘是正向 + CTA，不能身兼三職）
- ❌ 加新色（淺紫、藍、黃 …）— 找不到地方放

### 2.3 顏色比重

整個畫面顏色面積分布：

```
70-80%   bone / bone-soft / 白    （留白與底）
10-15%   ink / ink-soft           （文字）
3-8%     cta 橘                    （CTA + 1-2 處 highlight）
0-3%     cta-soft 燙金             （警示）
0-5%     ink 黑塊                  （hero block，1-2 個）
< 1%     negative 紅               （破停損這種程度才出現）
```

---

## 3. 字型系統

### 3.1 字型 stack（不要換）

```css
/* body 預設 */
font-family:
  'Noto Sans TC',
  'PingFang TC',
  'Source Han Sans TC',
  -apple-system,
  system-ui,
  sans-serif;

/* .serif（注意：不是真的 serif） */
.serif {
  font-family: 'Noto Sans TC', 'PingFang TC', sans-serif;
  font-weight: 900 !important; /* ← 視覺 DNA，必須 900 */
  letter-spacing: -0.02em;
}

/* .num — 數字 */
.num {
  font-family: 'IBM Plex Mono', monospace;
  font-feature-settings:
    'tnum' 1,
    'zero' 1; /* slashed-zero */
  letter-spacing: -0.01em;
}
```

### 3.2 字重規則

| 元素           | weight  | 為什麼                     |
| -------------- | ------- | -------------------------- |
| body 預設      | 600     | 紮實感（中文 400 太單薄）  |
| `<p>` 段落     | 500     | 長文要可讀，回拉一點       |
| `.serif` 大標  | **900** | 視覺 DNA，超粗黑           |
| Caps（小標籤） | 500-600 | letter-spacing 0.18em 拉開 |
| `.num` 數字    | 500-600 | 等寬字本身已有結構         |

### 3.3 字級規格（rem 為基準 16px）

| 用途                         | 大小                    | 行高 | weight     | className    |
| ---------------------------- | ----------------------- | ---- | ---------- | ------------ |
| Display XL（首頁 hero）      | `clamp(56, 7.5vw, 104)` | 1.02 | 900        | `.serif`     |
| Display LG（READY 總體結論） | `clamp(40, 5vw, 72)`    | 1.02 | 900        | `.serif`     |
| Display MD（黑塊 hero）      | `clamp(32, 3.4vw, 48)`  | 1.18 | 900        | `.serif`     |
| Section title                | 24-32                   | 1.2  | 900        | `.serif`     |
| Card title                   | 18-22                   | 1.3  | 900        | `.serif`     |
| Pullquote                    | 22                      | 1.55 | 400 italic | `.pullquote` |
| Body                         | 14-16                   | 1.7  | 500        | (預設)       |
| Caps                         | 11-12                   | 1.4  | 500-600    | `.caps`      |
| 數字 large                   | 32-64                   | 1.0  | 500        | `.num`       |
| 數字 inline                  | 13-14                   | 1.4  | 500        | `.num`       |

### 3.4 字型踩過的坑（必看）

❌ **不要在 component inline style 寫 `fontWeight`** — 會蓋掉 `.serif` 的 900：

```jsx
// 錯誤
<h3 className="serif" style={{ fontWeight: 600 }}>...</h3>

// 正確
<h3 className="serif">...</h3>
```

❌ **不要把 .serif 改成襯線體** — 試過 Source Serif、Fraunces，使用者明確選了粗黑無襯線。

❌ **數字不要混用** — `.num` 用 IBM Plex Mono；PDF 報告專用 DM Mono；不要混搭。

---

## 4. 間距系統

### 4.1 基準

8px 倍數系統（4px 是極限例外）：

```
4 / 8 / 12 / 14 / 18 / 24 / 32 / 40 / 56 / 64 / 72 / 80 / 96
```

### 4.2 用途規則

| 距離  | 用途                               |
| ----- | ---------------------------------- |
| 4-8   | inline icon 與文字、bar chart 內距 |
| 12-14 | 卡片內元素間                       |
| 18-24 | 卡片內 section 間                  |
| 32-40 | 卡片 padding、相鄰小卡之間         |
| 56-72 | 主 section 之間                    |
| 80-96 | hero 上下 padding、頁面大段落間    |

### 4.3 容器寬度

```css
.shell {
  max-width: 1180px;
  margin: 0 auto;
  padding: 0 32px;
}

@media (max-width: 640px) {
  .shell {
    padding: 0 20px;
  }
}
```

手機 frame（390px）內，shell padding 會自動收緊，**不要再針對手機 inline 寫 padding**。

---

## 5. 圓角與邊框

### 5.1 圓角（border-radius）

```
2px    — 無 (避免)
4-6    — chip 內小元素
8      — 中型按鈕
14     — 卡片、黑塊 hero
22     — chip / pill / signal tag
999    — 圓形（avatar、step number、dot）
```

不要用 16/20/24 這些「中間值」，會讓圓角不一致。

### 5.2 邊框

```
無邊框      — 預設（靠 background 對比區分）
1px solid var(--bone-deep)         — 弱卡片邊（白底 on bone）
1px solid rgba(11,18,14,0.08)      — 半透明邊（柔和）
1px dashed var(--bone-deep)        — 待補資料、placeholder
```

---

## 6. 陰影

**原則：盡量不用陰影。** Editorial 風格靠對比 + 留白，不靠陰影漂浮。

唯一例外：`daily-report-print.html` 的紙張 page 用 `box-shadow: 0 12px 40px rgba(0,0,0,0.10)` 模擬印刷品的紙張感（screen-only，print 時隱藏）。

---

## 7. 元件庫

### 7.1 Button

三種 variant：

```jsx
<button className="btn primary">主動作</button>   // cta 橘背景
<button className="btn cta">次要 cta</button>     // cta 橘文字 + 橘邊
<button className="btn ghost">取消/輔助</button>   // 透明 + ink 邊
```

CSS：

```css
.btn {
  padding: 12px 22px;
  border-radius: 8px;
  font-size: 14px;
  font-weight: 600;
  transition: all 200ms;
  cursor: pointer;
}
.btn.primary {
  background: var(--cta);
  color: var(--bone-soft);
  border: none;
}
.btn.primary:hover {
  background: #d85820;
}
.btn.cta {
  background: transparent;
  color: var(--cta);
  border: 1px solid var(--cta);
}
.btn.ghost {
  background: transparent;
  color: var(--ink);
  border: 1px solid rgba(11, 18, 14, 0.12);
}
```

### 7.2 Caps（小標籤）

```jsx
<Caps>STEP 1 · 14:30 後抓齊</Caps>
```

```css
.caps {
  font-family: 'IBM Plex Mono', monospace;
  font-size: 11px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--iron);
}
```

### 7.3 Pill / Chip

| 用途             | 樣式                                        |
| ---------------- | ------------------------------------------- |
| Filter chip 選中 | `var(--ink)` bg + `var(--bone-soft)` text   |
| Filter chip 未選 | transparent bg + `var(--ink)` border + text |
| Signal pill 順風 | `var(--cta)` bg                             |
| Signal pill 危險 | `var(--negative)` bg + 白字                 |
| Weight pill 高   | `var(--cta-soft)` 燙金                      |
| Weight pill 中   | `var(--bone-deep)`                          |

### 7.4 卡片（Card）

```jsx
<div
  style={{
    background: 'var(--bone-soft)', // 或 #fff
    border: '1px solid rgba(11,18,14,0.08)',
    borderRadius: 14,
    padding: '28px 32px',
  }}
>
  ...
</div>
```

黑底卡片：

```jsx
<div
  style={{
    background: 'var(--ink)',
    color: 'var(--bone-soft)',
    borderRadius: 14,
    padding: '32px 36px 36px',
  }}
>
  ...
</div>
```

### 7.5 Bar chart（水平）

```jsx
<div style={{ height: 8, background: 'var(--bone)', borderRadius: 999, overflow: 'hidden' }}>
  <div
    style={{
      height: '100%',
      width: `${pct}%`,
      background: isPos ? 'var(--cta)' : 'var(--negative)',
      borderRadius: 999,
    }}
  />
</div>
```

### 7.6 Sparkline

定義在 `atoms.jsx`，呼叫：

```jsx
<Sparkline data={[1, 2, 1.5, 3, 2.8]} width={120} height={32} />
```

正向用 `var(--cta)`，負向用 `var(--negative)`。

---

## 8. 互動規範

### 8.1 Transition

```
快速 (hover/click)    — 200ms ease
中速 (state 切換)     — 300ms ease
慢速 (頁面切換)       — 400ms ease
```

### 8.2 Hover 規則

| 元素         | hover 表現                                    |
| ------------ | --------------------------------------------- |
| 按鈕 primary | 背景顏色加深                                  |
| 按鈕 ghost   | 背景變 `rgba(11,18,14,0.04)`                  |
| 卡片可點擊   | 邊框變 `var(--ink)` 或 background `bone-soft` |
| 列表 row     | 背景 `rgba(11,18,14,0.03)`                    |

### 8.3 焦點 / 點擊回饋

不用大 outline，改用：

- 點擊 → `transform: scale(0.98)` 100ms
- 焦點 → 1px solid `var(--cta)` outline-offset 2px

---

## 9. 動畫（節制使用）

僅以下情境用動畫：

1. **數字 count up** — useCountUp hook，hero 主數字載入時 1100ms 跑完
2. **fade-up** — section 進場（delay 階梯：1/2/3/4/5）
3. **pane-fade** — 分頁切換用淡入

**不要做：**

- ❌ 跳動 / 反彈 / 旋轉
- ❌ 滾動視差
- ❌ 連續輪播 / loop
- ❌ 紅色閃爍警示

---

## 10. 響應式規則

### 10.1 三種 frame

| frame   | 寬度                  | 觸發         |
| ------- | --------------------- | ------------ |
| desktop | 1180px max            | 預設         |
| mobile  | 390px                 | toolbar 切換 |
| split   | desktop + mobile 並排 | toolbar 切換 |

### 10.2 手機 frame 內的 CSS 規則

`.frame-mobile` 內所有 inline `gridTemplateColumns` 會被強制：

- `repeat(N, 1fr)` 多欄 → 1fr 單欄（除了 step row 保留 2 欄）
- 字級壓縮 5-15%
- padding 從 32 → 20

**寫新 component 時，桌機不要 inline 寫死 grid columns**，靠 className 或 `repeat(auto-fit, minmax(...))`，這樣手機就不用再修。

---

## 11. PDF 報告專屬視覺（與主介面不同）

`daily-report-print.html` 是獨立視覺世界，刻意設計成「離開 app 進入印刷品」：

| 元素     | 主介面                 | PDF                       |
| -------- | ---------------------- | ------------------------- |
| 內文字型 | Noto Sans TC           | Noto Serif TC             |
| 數字字型 | IBM Plex Mono          | DM Mono                   |
| 雜誌氣質 | 無                     | Cormorant Garamond italic |
| 主標     | .serif (Noto Sans 900) | 同主介面（保留視覺 DNA）  |
| 背景     | bone                   | 純白                      |
| 卡片     | bone-soft / 白         | 白 + 1px ink-deep         |
| 段落間距 | 寬鬆                   | 緊湊（紙本閱讀）          |

---

## 12. 接手檢查清單

改任何 UI 前先過一次：

- [ ] 顏色只用 token 定義的 8 個，不新增
- [ ] 正向用 cta 橘，不用綠
- [ ] 警示用 cta-soft 燙金，不用紅（除了 negative=破停損）
- [ ] 大標題加 className="serif"，**不在 inline 寫 fontWeight**
- [ ] 數字加 className="num"，用 IBM Plex Mono
- [ ] 間距走 8px 倍數
- [ ] 圓角只用 6/8/14/22/999
- [ ] 不加陰影（除非 print only）
- [ ] 不加新動畫（fade-up / count-up 已足夠）
- [ ] 桌機不 inline 寫死 grid columns
- [ ] 手機 frame 在 390px 不破版

---

**最後一句：** 這份設計的價值在「克制」。每多加一個顏色、一個圓角值、一個動畫，都會讓它變得更像 SaaS dashboard，而不是 editorial quiet。寧可簡單，不要加料。

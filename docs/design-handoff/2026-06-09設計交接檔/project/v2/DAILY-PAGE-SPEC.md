# 收盤分析（/daily）· 完整功能與佈局規格

> 給接手 Claude Code：這份文件詳述 v2 收盤分析頁的所有功能、三個 state 切換、每個區塊的佈局與互動。改動時請對照本文件，不要回退已刻意拿掉的功能。

---

## 0. 為什麼有這頁？產品原則

收盤分析 = 使用者每日 ritual（儀式），**不是即時 feed**。原則：

1. **每天一次，不更多** — 不是 push 通知、不是新聞流，是固定每日 8 分鐘的對帳
2. **降低焦慮** — 「壓力測試」這類製造焦慮的功能已**刻意拿掉**，不要加回來
3. **AI 課責** — AI 判錯了要被記錄、被檢討；不藏錯
4. **儀式感是賣點** — 使用者付費買的就是「每天 8 分鐘把昨天看清楚」

---

## 1. 三個 state · 由時間驅動

頁面有一個 `state` local state（`useState`），三選一：

| state     | 觸發時機      | 主軸訊息                   |
| --------- | ------------- | -------------------------- |
| `waiting` | 盤中 13:30 前 | 「現在做沒意義，明早再驗」 |
| `partial` | 13:30–08:30   | 「資料齊了，AI 待你開始」  |
| `ready`   | 隔日 08:30+   | 「8 分鐘把昨天看清楚」     |

**頂部有 demo 用切換器**（3 顆 pill button），讓接手 / 設計者可手動切 state 預覽。**正式版需移除，由時間自動推導 state。**

---

## 2. 三個 state 共用結構

每個 state 都包含這些區塊（順序由上而下）：

```
┌──────────────────────────────────┐
│  SectionTitle (kicker / title / lead)
│  state 切換器（demo 用 3 pill）
├──────────────────────────────────┤
│  頂部 2 步驟卡（grid 2 cols, gap 14）  ← 注意是 2，不是 3
│  ┌─Step 1 ─┐ ┌─Step 2 ─┐
├──────────────────────────────────┤
│  主視覺雙欄（grid 1.15fr / 1fr）
│  ┌─黑底 hero ─┐ ┌─白底資訊塊 ─┐
│  │ 粗黑兩行   │ │ 各 state 不同│
│  │ 橘色 hi-li │ │              │
│  └────────────┘ └──────────────┘
├──────────────────────────────────┤
│  state 專屬主內容（見下）
├──────────────────────────────────┤
│  pullquote 引文（網紅式語錄）
├──────────────────────────────────┤
│  行動列（左 caps + 中標題 / 右 buttons）
└──────────────────────────────────┘
```

**步驟卡（Step）只有 2 個**：

- WAITING：`等收盤資料 (todo)` / `AI 拆解 (todo)`
- PARTIAL：`日報已產出 (done)` / `AI 分析 (todo)`
- READY：`日報已產出 (done)` / `分析中… (active)`

---

## 3. 黑底 Hero 文案規格（共用）

每個 state 的左邊黑塊都是同一個語法：

```jsx
<div
  style={{
    background: 'var(--ink)',
    color: 'var(--bone-soft)',
    padding: '32px 36px 36px',
    borderRadius: 14,
  }}
>
  <Caps style={{ color: 'rgba(250,250,250,0.55)' }}>
    {state} · {date} · {擾動描述}
  </Caps>
  <h3
    className="serif"
    style={{ fontSize: 'clamp(32px, 3.4vw, 48px)', lineHeight: 1.18, letterSpacing: '-0.025em' }}
  >
    第一行文字，
    <br />
    <span style={{ color: 'var(--cta)' }}>橘色 highlight</span>第二行尾。
  </h3>
  <p style={{ fontSize: 14, color: 'rgba(250,250,250,0.65)', lineHeight: 1.7 }}>
    1-2 句解釋為什麼。
  </p>
</div>
```

**三 state 對應主標：**
| state | 主標 |
|---|---|
| WAITING | 「昨天的判斷，**4/5 中**。今天明早再驗。」 |
| PARTIAL | 「本週 AI 命中 4/5。今天**有 5 件事**等你看。」 |
| READY | 「今天，半導體權值**幫你扛住**了一檔該賣的。」 |

橘色（`var(--cta)`）只標一個短詞或一個數字，不要整行。

---

## 4. WAITING state 詳細規格

### 4.1 右側資訊塊（與黑塊並排）

倒數計時 + 持倉浮動 + 5 日命中率：

```
┌──────────────────────────────┐
│ DOWN TO NEXT RITUAL          │
│  17:42:08      ← clamp(40, 5vw, 64)
│  4/29(三) 08:30 · 約 17 小時 │
│ ─────────────────────────── │
│ 持倉浮動·盤中  5 日命中率    │
│ +12,840        78%           │
│ +0.42%         4/5 天        │
└──────────────────────────────┘
```

### 4.2 昨日 AI 判斷 vs 今日盤中驗證

5 列 grid（90px / 1.4fr / 1.6fr / 90px / 28px）：

- 左：股號 + 名稱
- 中左：昨天的 AI 判斷（serif）
- 中右：今日盤中驗證引文
- 右：實際 % 變動（pos/neg）
- 最右：✓ / ✗ 圓點（hit / miss）

5 檔顯示：台積、奇鋐、中信金、聯發科、3013，4 中 1 錯（奇鋐錯）。

### 4.3 今天盤中 3 件值得明早看的事

3 卡 grid（repeat(3, 1fr), gap 14）：

- 卡片：白底、border、padding 24px
- 標題列：左 Caps（法人/個股）+ 右 weight pill（高=橘 / 中=米）
- 主文：serif 18px 引文式
- 底：「明早 AI 將展開」

### 4.4 行動列

```
左區                          右區（buttons）
同時可做                      [看完整昨日分析] [歷史命中率] [補登今日成交 →]
把今天的成交補登好…
```

**歷史命中率（#1631，本人 2026-11-02(Mon) 選 A；UI 另案）**：按鈕逐字「歷史命中率」，留在目前組合的收盤分析 `daily`，就地展開標題「歷史命中率（最多 30 筆）」的區塊並聚焦標題；再點收合、焦點回按鈕，鍵盤可操作，提供 `aria-expanded`／`aria-controls`，區塊 id 常駐。**ready／waiting 均可達**，涵蓋 router 五種 variant：waiting／partial-gate／partial／ready／legacy（含示範乙 ready）。waiting 接原按鈕，其餘行動區加入同名入口且保留原動作，增補 §5.5／§6.4；不受 `canShowHitRate` 或「查看儀式後設」控制，移除跳 `research` 的 fallback，不去籌碼／持倉。

先依 DAILY LOCK 契約 9.2 確認完整盤後資格與來源交易日，再沿用既有 composer 的**日期去重、同日 canonical priority、既有順序、最多 30 筆，非 30 日曆天**；不重定逐項／摘要解析或平均公式。這是 R2 admission，只在現有上游歷史窗內先篩資格；前端 `HISTORY_ENTRY_LIMIT`／伺服器 `ANALYSIS_HISTORY_LIMIT` 目前都是 30 筆 normalized entries，t0／t1 各占一筆，不擴大保留層、不跨窗找第 31 筆。窗內全不合格時用契約 9.4 的非零受限文案；純 composer 31+ fixture 與真上游窗 oracle 分開，詳契約 9.5。合格而無法評分者保留位置、標「無法評分」，不補 0 或另湊 30 筆可評分；有效 0% 仍可評分。逐筆提供完整日期／星期、狀態與彙總來源，摘要標「摘要紀錄，無逐項核對」。限制句只看上游窗內沒有合格版本的去重日期（無日期各筆算），同日合格兄弟版本免列；被擋紀錄依契約 9.2 第一個符合的不合格列分類、各類按序只印一次。狀態先列 stage，缺 stage 視為 legacy「歷史紀錄」；DATA_ONLY 在後面接「 · 盤後數值完整，AI 分析失敗」。資格未知只列限制，不造數字也不冒充零歷史；日期欄位、資格表、計數／取整／平均均以契約 9.2–9.3 為準。

R1–R6／非數字狀態逐字文案依契約 9.4：截至日用共用 **`<AsOfLabel>`** 與所選合格紀錄的最大來源日，缺今日退回最近完整盤後來源；來源日／serverToday／isFallback／`fallbackLag = computeTradingDayLag(resolvedTradingDay, serverToday)` 跟同一 payload，isFallback 與 fallbackLag 一併傳入 `<AsOfLabel>`，不借 hero 日期；落後 3 個交易日時逐字為「截至 M/D · 資料停在 3 個交易日前」，不得寫成前一交易日。僅讀取成功且確認原始歷史真正為零，才顯示「此組合尚無歷史命中率紀錄」，不捏造今日截至日；全無法評分、遮罩後空陣列、資格未知或讀取失敗均不是零歷史。**不得寫「資料更新中」**。

兩個 persona「我」／「示範乙」照現行：都可看組合層級命中率，insider-compressed 仍不顯示個股代碼／名稱／逐項評語，不新增差異或放寬遮罩，切組合與晚到回應須隔離。與看板 5 個去重紀錄日／NAV 的責任對齊、合併舊圖成全頁一圖及 UI fidelity 矩陣統一見契約 9.5；§4.1 waiting hero「5 日命中率」保留原資料來源，與本區「最多 30 筆」各自標明期間、不冒充同一資格口徑。合併平均只限舊 30 筆歷史摘要與柱圖，不刪 hero；若要統一口徑另開 issue；圖表例外見 §8 第 5 項。

---

## 5. PARTIAL state 詳細規格

### 5.1 右側資訊塊：今日速覽

4 行 1-line 數據（不分析、只給數字）：
| 項目 | 數值 | 變化 | tone |
|---|---|---|---|
| 加權指數 | 21,540 | +0.82% | pos |
| 外資買賣超 | +96.4 億 | 連 3 賣轉買 | pos |
| 你的今日浮動 | +18,420 | +0.61% | pos |
| 你的今日異常 | 2 檔 | 聯發科 / 3013 | warn |

`warn` 用 `var(--cta-soft)` 燙金色，不要紅色。

### 5.2 黑塊內含 CTA

PARTIAL 的黑塊比 WAITING 多兩顆按鈕：

- `開始 AI 分析 →`（cta 橘）
- `看部位再決定`（ghost · 透明邊框，邊框 `rgba(250,250,250,0.2)`）

### 5.3 本週 AI 課責 · 5 日

4 列 grid（70px / 1.4fr / 1.6fr / 28px）：日期 / call / result / hit。
最後一列是「奇鋐判錯」，hit=false → ✗ 圓點用 `var(--cta-soft)` 燙金邊框（不是紅）。

下方解釋句：

> AI 不藏錯。4/28 把奇鋐判為熱風險不建議追價，但今天它仍噴 5.4% — 這條會被記入下週的進化提案。

### 5.4 今日 AI 預備分析 · 5 件事

5 卡 teaser（與 WAITING 的 3 件事同樣設計，只是 5 卡）。tag = 異常 / 法人 / 事件 / 個股，weight = 高 / 中。

### 5.5 行動列

```
左區                          右區
今日 ritual · 待開始          [稍後再看] [開始 AI 分析 →]
8 分鐘，由你決定何時開始
```

---

## 6. READY state 詳細規格（最複雜）

### 6.1 右側資訊塊：你的持倉今日表現

5 檔水平 bar 圖：

- grid `64px / 1fr / 64px`
- 左：股號 + 名稱
- 中：水平 bar（正向從左、負向從右），bar 高 8px 圓角
- 右：%（pos/neg 顏色）
- bar 寬度 = `(|pct| / maxAbs) * 100%`

5 檔包含 myPicks：台積、奇鋐、中信金、聯發科、3013。

### 6.2 總體結論（hero 文案語言）

獨立一段，不在黑塊裡：

```jsx
<Caps>總體結論 · AccuracyGate ✓ · 信心 88%</Caps>
<h3 className="serif" style={{ fontSize: 'clamp(40px, 5vw, 72px)', lineHeight: 1.02, letterSpacing: '-0.035em' }}>
  今天，半導體權值<br/>
  <span style={{ color: 'var(--cta)' }}>幫你扛住</span>了一檔該賣的。
</h3>
<p className="pullquote">…淨效應 +0.82%，但若 3013 沒破線，你今天會多賺 0.34%…</p>
```

### 6.3 個股逐檔分析（StockBreakdownSection）

**核心元件**，3 件事：

#### A. Filter chips（segmented · 編輯式）

```
[全部 5] [今日異常 2] [順風 3] [逆風 2]
```

- 黑框圓 chip + 內含 count badge
- 預設選 **「今日異常」**（自動把該注意的浮上來）
- 選中：黑底白字；未選：透明背景 + 黑邊
- 不要做成下拉選單

#### B. 篩到的個股顯示完整 hero 卡

每檔卡片結構：

```
┌────────────────────────────────────────┐
│ [股號]  [名稱·serif·22] [signal pill]  │
│                              [+3.20%]   │ ← num display-md
│ Lead 段落（serif, em 用橘色強調）       │
│ • 重點 1                                │
│ • 重點 2                                │
│ • 重點 3                                │
│ ─────────────────────────────────────── │
│ verdict line（kind = tail/lead）         │
└────────────────────────────────────────┘
```

`signal pill` 顏色：

- 順風 → cta 橘
- 穩 → bone-deep 米灰
- 熱 → cta-soft 燙金
- 逆風 → cta-soft 燙金
- 危險 → negative 深紅

#### C. 沒篩到的折在底部

```
另外 N 檔今天平靜 →   [展開]
```

展開後顯示精簡列表：股號 / 名稱 / pct，不顯示完整 lead。

### 6.4 行動列（READY · 含 PDF 按鈕）

```
左區                          右區
今日 ritual · 完成            [預覽報告] [輸出今日 PDF →]
帶一份今日報告走，明早 08:30 再見。
```

兩顆按鈕都呼叫 `window.open('daily-report-print.html', '_blank')`，新分頁打開 PDF 報告。

---

## 7. 共用元件

### 7.1 Step（panes.jsx 底部）

```jsx
<Step n={1} title="日報已產出" sub="13:36 · 2.4s" state="done" />
```

state = `todo` / `active` / `done`：

- todo：bone-deep 圓 + iron 文字
- active：cta 橘圓 + ink 文字
- done：bone-soft 圓 + cta 文字

### 7.2 SectionTitle（kicker / title / lead）

- kicker：Caps 11px / iron / 全寬
- title：serif 大字（依 state 變）
- lead：14px / ink-soft / max-width 720

### 7.3 pullquote（CSS class）

```css
.pullquote {
  font-family: 'Noto Serif TC', serif;
  font-size: 22px;
  line-height: 1.55;
  font-style: italic;
}
.pullquote em {
  color: var(--cta);
  font-style: normal;
  font-weight: 600;
}
```

---

## 8. 行為規範（接手請遵守）

1. ❌ **不要把步驟卡改回 3 個**（壓力測試已被刻意拿掉）
2. ❌ **不要在 READY 加「壓力測試」「模擬下單」之類焦慮源功能**
3. ❌ **不要把 AI 課責的「✗ miss」用紅色圓點** — 用 cta-soft 燙金（焦慮 vs 反思的差別）
4. ❌ **不要把黑塊改成白底卡片** — 黑塊是這頁的視覺錨
5. ❌ **不要在每個區塊加 chart / sparkline / donut** — 主視覺／持倉表現只有水平 bar 一種圖。唯一例外是 §4.4／DAILY LOCK 契約 9 的同頁收合歷史區，把既有兩處 `DailyHitRateChart` 柱圖合併至本區，全頁只留本區一張命中率圖並提供可讀逐筆清單（其他內容／archive timeline 保留）；標題「歷史命中率（最多 30 筆）」，不寫「30 天」。§4.1 waiting hero 的「5 日命中率」保留原來源並獨立標示期間，歷史區「最多 30 筆」的平均合併不含 hero。例外不擴及其他區塊，也不改主視覺水平 bar。
6. ✅ **保留 3 state 切換器（demo 用）** 直到接上真實時間驅動
7. ✅ **「輸出今日 PDF」按鈕務必綁 `window.open('daily-report-print.html', '_blank')`**
8. ✅ **filter 預設選「今日異常」**，不是「全部」

---

## 9. 互動細節

- 個股拆解卡點擊不展開（已有 lead + bullets，不需更多）
- filter chip 切換有 200ms transition
- state 切換器點擊立即切，無動畫
- 黑塊內按鈕 hover：背景 `rgba(250,250,250,0.08)`
- pullquote 不可點擊
- 整頁 paddingTop 64 / paddingBottom 80
- 所有 section 之間用 `marginTop` 控制節奏：64 / 72 大、40 中、24 小

---

## 10. 字型最終提醒

- `.serif` className → Noto Sans TC weight **900**（不是真的 serif，是粗黑無襯線）
- `.num` className → IBM Plex Mono + tnum 表格數字
- 黑塊內 caps 用 `rgba(250,250,250,0.55)` 不要用 var(--iron)
- **不要在 inline style 寫 `fontWeight`**，會蓋掉 .serif 的 900

---

**結尾：** 這頁是整個產品的核心 ritual。任何改動前先問：「這會讓使用者的儀式感更強，還是更碎？」碎的就拒絕。

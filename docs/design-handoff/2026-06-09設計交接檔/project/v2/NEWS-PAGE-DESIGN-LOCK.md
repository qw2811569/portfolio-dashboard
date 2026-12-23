# NEWS · 情報 視覺契約 · LOCK

**Authority**: `NEWS-PAGE-SPEC.md §2.2` + `panes.jsx` News card render
**Last reconciled**: 2026-10-10(Sat)（#1170 目標日期／來源目標契約，後續 PR 落地）； 2026-06-11 by Claude
**Test**: `tests/design-fidelity/news.test.jsx`

---

## 必過的視覺契約

### 契約 1 · Ticker / impact chip 雙色機制

**Source**: `NEWS-PAGE-SPEC.md:64-69`

| 漲跌（impact）  | bg                      | color             | 語意                         |
| --------------- | ----------------------- | ----------------- | ---------------------------- |
| `up`/positive   | `rgba(236,102,45,0.10)` | `var(--cta)`      | 橘色 = 順風                  |
| `warn`/negative | `rgba(60,60,60,0.08)`   | `var(--negative)` | **灰**（不是紅）= 不放大焦慮 |
| `neutral`       | `bone-deep d6`          | `text-sec` 灰     | 中性                         |

**紅線**（spec line 69）:

> 跌幅 ticker 的 chip 不能用紅色 — 違反產品「降焦慮」的核心信念。整個 v2 沒有任何紅色 chip。

**契約**:

- positive chip `color` 必須是 `TOKENS.cta`（橘） — **禁用** `TOKENS.ink`（黑）
- negative chip `color` 必須是 `TOKENS.negative`（灰） — **禁用** `TOKENS.ink`（黑） / `TOKENS.danger`（紅）
- 三類 chip 共用 `padding 4 10` · `radius 999` · `fontSize 11` · `.num`

**Test selector**:

- `data-testid="news-card-impact-chip"`
- inline style `color` 必須吻合上表

### 契約 2 · 文案結構固定 3 元素

**Source**: `NEWS-PAGE-SPEC.md:73-78`

```
Headline   — 客觀事實，不帶情緒
Body 1     — 「你持倉 X 將…」連結用戶部位
Body 2     — 動作建議（維持／觀察／分批／停損預警）
```

**禁用**: 「請注意」「警告」「立即」這類情緒詞 — AI 是副駕駛，不是新聞主播。

**沒有摘要時（PD wave 1 · 2026-12-23 · asst-pd（Claude Opus 5.6）獨立複核）**：Body 只放那則新聞自己的摘要。沒有摘要就不渲染 Body，不得用固定句或自動組的句子代替。抽屜寫「這則沒有摘要。」。

**串流順序與日期（同上）**：已發生的由新到舊，接著是未來事件（最近的在前），系統提醒在最後。時間欄寫 `M/D HH:MM · 來源`，不知道幾點就只寫 `M/D`。標題連到原文（經 `sanitizeHref`，開新分頁）。超過三天的收進「較早」，預設收合。

### 契約 4 · 持倉 ticker chip 帶 pct + 從 sign 推 tone (HIGH)

**Source**: `NEWS-PAGE-SPEC.md §2.1 mockup line ~50 + §2.2 雙色機制`

從 spec mockup:

```
[2330 +3.20%]  [2454 -2.71%]   13:42 · 工商
```

**契約**:

1. **Ticker chip 文字 = `<code> <pct>`** — 不是只有 code。pct 是「**今日**價格漲跌 %」（不是新聞 impact 嚴重度）。
2. **Tone 從 pct 符號推**：`pct > 0` → `up`（橘）；`pct < 0` → `warn`（灰）。
3. **無 pct 時從「標題情緒」推（不是 event.impact）**：用 `inferImpact(raw)`（src/lib/newsPanelHelpers.js · 已 import）的關鍵字情緒 → `positive` → `up`（橘）、`negative` → `warn`（灰）、`neutral` → `neutral`（`is-neutral` · iron 灰）。`event.impact === 'high'` 僅在 sentiment 為 `neutral` 時 override 成 `warn`（保留向後相容）。
   - 🔴 **不准 fallback 成單一 tone（monochrome）**：原本 `tone = event.impact === 'high' ? 'warn' : 'up'` 在 production 預設態（無 daily report → pct map 為空，且 RSS 新聞 impact 永遠是 `normal`）會讓**每一則** chip 都落 `up`（全橘），把混合情緒的 news stream 壓平成單色。fallback 必須**逐則**從標題情緒推，才能保住每則不同色。
4. 格式：`+3.20%` / `−2.71%`（用 `−` 不是 `-`），2 位小數，sign 前無空格。
5. 「市場」chip（無 stockCodes 的事件）保持 code='市場' + 空 pct，tone 同樣走標題情緒 fallback（非固定 up）。
6. **Tone CSS**：`is-up` = base 橘（cta）· `is-warn` = charcoal 灰（negative #3c3c3c）· `is-neutral` = iron 灰（#6b7672）。三者視覺須可區分；無紅色（§3）。
7. **Test lock**: `tests/design-fidelity/news.test.jsx` 須有「空 pct map（degraded）下 mixed-sentiment stream 仍逐則變色」案——`priceChangePctByCode={}`、正面標題 → up、負面標題 → warn、中性標題 → neutral，且 `new Set(tones).size > 1`。

**Why this matters**: BG drift-audit `wf_9535e63d` 指出 shipped code 把 ticker chip 寫成 `pct: ''` + `tone = event.impact === 'high' ? 'warn' : 'up'`。結果：

- 看不到本日漲跌幅（用戶要的是「我的持倉今天漲還是跌」）
- Tone 跟 event 嚴重度連動而不是價格方向，造成「漲的股票顯示灰 chip」「跌的股票顯示橘 chip」的反語意誤導

**Test selector**:

- 上層需傳 `priceChangePctByCode={ '2330': 3.20, '2454': -2.71 }` 給 `CanonicalNewsSurface`
- Stream ticker 渲染為 `<span class="num news-canonical-ticker is-up">2330 +3.20%</span>`

### 契約 3 · 整個 v2 沒有紅色 chip

**Source**: `NEWS-PAGE-SPEC.md:69` 紅線

任何 chip / pill / badge 都不能用 `TOKENS.danger` / `#ff0000` / hex 紅色系。
Token allowlist：`cta` / `positive` / `negative`(= 灰) / `charcoal` / `ink` / `iron` / `bone-deep`.

---

### 契約 5 · 新聞發布日不等於報告日（#1170）

**Authority**：本人 2026-10-10(Sat) 裁決：「存起來，標『報告日期不明』」；HOLDINGS LOCK 契約 9。以下為後續 RSS writer／consumer PR 目標。

新聞本身的標題、摘要、來源連結與新聞發布時間照留，不因目標缺日／衝突被丟棄。新聞提到的券商目標若無可核對報告日，持倉參考列照存、可見數字與出處，標「報告日期不明」，不入共識、不顯示目標距離。`newsPublishedAt` 只能標新聞發布日；報告發布日與採集時間分開。契約 4 的 ticker 百分比是當日價格漲跌，與券商距離不同，沿用原語意。

**Selector／oracle**：既有 `.news-canonical-ticker` 的 sign／tone 不因目標未知改變；如新聞卡另顯目標資訊，後續新增 `news-target-reference`、`news-target-date-status`、`news-target-source`，逐筆 unknown 標記與連結可見而目標距離不存在。持倉參考列驗 HOLDINGS 契約 9。RSS 的 merged、rss-target、cnyes-aggregate、cmoney-aggregate、rss-plain、per-band 六條分支與 gate 造成的分支轉移都驗「同一批 baseline 新聞索引不因 target gate 減少」與實際 snapshot 落地；封存樣本設計要求不宣稱 production 實測比例。

---

### 契約 6 · FinMind 週日維護提示（PD-8 · 2026-12-03 · 候選修訂，待獨立簽）

**資料鏈**：新聞頁的 FinMind 內容來自 `/api/event-calendar`（`useAutoEventCalendar` → `newsEvents`，FinMind 個股新聞衍生事件）。`/api/news-feed` 的 `coverage.byStock` 是 Google News RSS 的 collector 產物，**沒有 FinMind 來源**，不得因 FinMind 維護改寫其 emptyReason 或文案。

- 只有 event-calendar response 帶 `finmindMaintenance.reason = finmind-maintenance` 時，新聞頁頂端顯示中性提示 `[data-testid="finmind-maintenance-notice"][role="status"]`，沿用頁面既有提示卡（非錯誤色），逐字：`FinMind 維護中（每週日 00:00–07:00）。FinMind 個股新聞事件本輪未更新，以下保留先前已取得的內容。`
- 下一個不帶該欄位的 event-calendar response 或到達其 `resumeAt` 即撤下；不得由前端時鐘自行判定維護。已保存的新聞與其發布日原樣保留（契約 5）。news-feed 的空狀態文案不受影響。
- mutation：無維護欄位仍顯示、`resumeAt` 後仍顯示、把提示寫進 news-feed 空狀態 → 各必紅。

## 違反契約 = PR 拒絕 merge

`tests/design-fidelity/news.test.jsx` 任一案紅燈 → CI 卡 → merge 不過。

---

## Refs

- Decision: `docs/decisions/2026-06-11-design-fidelity-gate.md`
- Spec: `NEWS-PAGE-SPEC.md`

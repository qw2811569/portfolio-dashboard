# Log Page 視覺契約 · LOCK

**Authority**: `trade-log.jsx:628-929` + `styles.css:535-559,599-603`  
**Test**: `tests/design-fidelity/log.test.jsx`  
**Last reconciled**: 2026-07-26 against PR #876 Round 3 date-coverage contract

## 必過的視覺契約

1. **Editorial hero 結構不改版，完整度文案必誠實**
   - 後台紀錄完整且每筆日期明確時，標題固定為「所有成交，一覽到底。」
   - 後台紀錄只載入一部分時，標題改為「先看近期成交，更早紀錄尚未列入。」；不得保留「所有成交」的完整宣稱。
   - 後台紀錄完整但有日期不明時，標題改為「成交都在，部分日期待確認。」
   - 後台紀錄只載入一部分且同時有日期不明時，標題改為「先看近期成交，部分日期也待確認。」
   - lead 固定保留「本機紀錄 + 後台 audit 合併」的資料來源 framing。
   - Selector: `.trade-log-title`, `.trade-log-lead`

2. **統計列維持四格**
   - 順序固定為「今年總筆數 / 本月 / 累積實現損益 / 後台同步」。
   - 數值必由真實資料或 request state 衍生；缺 authoritative count 顯 `—`，不得沿用 mock 數字或把成功 GET 宣稱為即時串流。
   - Selector: `.trade-log-stat-grid > .trade-log-stat`

3. **Desktop list + detail，mobile 真單欄**
   - Desktop 保留 `1.4fr / 1fr` 的 list-detail split。
   - `data-layout="mobile-single-column"` 時 `.trade-log-layout` 必須只有一欄，detail 接在 list 下方；375px 不得把 detail 壓成第二個窄欄。
   - Selector: `[data-testid="trade-log-panel"]`, `[data-testid="trade-log-layout"]`

4. **Audit event 不冒充成交**
   - 有 `appendedTradeLogEntries` 的 audit record 才投影成 BUY/SELL trade row。
   - 沒有 appended trade 的 record 顯示「稽核事件 / AUDIT」，不渲染股數、價格、金額格。
   - Trade 的 qty/price 缺值顯 `—`，不得顯示 `0 × $0`。
   - Selector: `[data-testid="trade-log-entry-button"]`, `[data-testid="trade-log-detail"]`

5. **既有 Editorial Quiet tokens 不漂移**
   - 主標維持 900 粗黑；數字維持 mono；唯一 accent 維持 `--cta`。
   - Audit event 使用既有 `--iron`，不得新增顏色或 card-grid 裝飾。

任一條失守，`tests/design-fidelity/log.test.jsx` 或 `tests/e2e/logPanel.spec.mjs`
必須紅燈，不能只靠人工看圖。

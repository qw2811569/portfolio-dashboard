# 2026-06-11 · Design-fidelity gate · 收住設計漂移的結構性修復

**Status**: ACCEPTED · 2026-06-11
**Trigger**: 用戶 2026-06-10 點出「收盤分析跟 Claude Design 完全不一樣，其他頁也有同樣問題」

---

## 根因（不是「dev 偷懶」）

過去 6 個 sprint，5 個頁面（dashboard / holdings / daily / chips / news）都從 Claude Design 漂走。Audit 抓到的 4 個具體 drift：

| Page          | Design says                               | Code ships                                       | Cause                                |
| ------------- | ----------------------------------------- | ------------------------------------------------ | ------------------------------------ |
| Daily KPIs    | 外資買超/法人目標/季線（**AI 推理證據**） | 今日P&L/ChgPct/部位/日期（**用戶帳戶指標**）     | 替換成現成的 data scope              |
| News tone     | 跌幅 chip = 灰，**不是紅**                | impact='negative' 用黑字                         | 誤讀 `color: var(--negative)` 字面值 |
| Holdings list | row-based 清單 + accordion 展開           | card-grid `repeat(auto-fit, minmax(260px, 1fr))` | 套用其他頁的 grid pattern            |
| Chips radar   | `relation` 強調「跟你部位的連結」         | 一般灰段落 `chip-radar-relation`                 | 忽略 §3.4「降低焦慮」要求            |

**4 個 drift 的共同 pattern**：dev 在 Edit 之前**沒看過 design 的對應段落**——而是憑記憶套用：

1. 套上一頁的 layout pattern（grid / accordion）
2. 套手邊現有的 data scope（todayPnl / changePct）
3. 套通用的字段語意（`color: var(--negative)` ≠ 灰 chip 的設計意圖）

**結構性 gap**：

- ✗ **沒有強制讀 design 的關卡** — CLAUDE.md 寫了「派工前讀 source」但 self-execute 沒這道
- ✗ **沒有 design-fidelity test** — `verify:local` 跑 tsc/lint/test/build/smoke，**零項**檢查 shipped vs design
- ✗ **沒有 per-page 視覺契約** — spec 散在 .md / .jsx / chats/\*.md / .html / PNG，dev grep 一個關鍵字就走人
- ✗ **PR review 不檢查設計** — 沒 reviewer 開 design panes.jsx + 開 component file 並列對比

---

## 修法（不是「下次更仔細」，是「下次想偷懶也做不到」）

### Gate 0：Per-page DESIGN-LOCK.md（**強制讀** 機制）

每個 shipped page 一份 `docs/design-handoff/2026-06-09設計交接檔/project/v2/<PAGE>-DESIGN-LOCK.md`，內容：

```markdown
# <PAGE> 視覺契約 · LOCK

**Authority**: panes.jsx:840-905 + DAILY-PAGE-SPEC.md §3
**Last reconciled**: YYYY-MM-DD by <author> against <design commit>

## 必過的視覺契約

1. KPI strip = 3 cells（不是 4，不是 2）
   - cells = {lbl, val, sub} triple
   - lbl 必須是「市場數據類」: 外資買超 / 法人目標 / 季線 / 殖利率 / 融資餘額 / 停損距離
   - **lbl 禁用**「用戶帳戶類」: 今日P&L / ChgPct / 部位 / 日期 → 那是 dashboard 的事
   - Selector: `[data-testid="stock-breakdown-kpi-grid"] [data-kpi-label]`

2. ...
```

每條契約都有 **selector + 期望值**，可被自動化 assert。

### Gate 1：Design-fidelity unit test

每個 page 一份 `tests/design-fidelity/<page>.test.jsx`，斷言 DESIGN-LOCK 裡的契約：

```js
it('Daily KPI strip uses market-data labels, not user-account metrics', () => {
  render(<DailyReportPanel {...fixtureWithAllEvidence} />)
  const labels = [...document.querySelectorAll('[data-kpi-label]')].map((n) => n.textContent)
  expect(labels).toEqual(expect.arrayContaining(['外資買超', '法人目標', '季線']))
  expect(labels).not.toContain('今日 P&L') // ← 抓到 PR #X 的 drift
  expect(labels).not.toContain('ChgPct')
})
```

**這層的價值**：drift 不會 silent。Code 一旦回退到「塞 todayPnl 進去」，CI 紅燈，merge 卡住。

### Gate 2：CLAUDE.md 加 Edit-UI 紀律

在 §「⚠️ 寫 SA/SD / scope spec 前必做」之後加一條：

```markdown
## ⚠️ 改 UI component 前必做（2026-06-11 新紀律）

1. `cat docs/design-handoff/2026-06-09設計交接檔/project/v2/<PAGE>-DESIGN-LOCK.md`
2. 在 reply 引用相關契約段落（不能 paraphrase，原文 quote）
3. 改完後 `npx vitest run tests/design-fidelity/<page>` 必綠
4. 違反 = Scorecard 扣 0.5
```

### Gate 3：PR template 加 design-fidelity checkbox

`.github/PULL_REQUEST_TEMPLATE.md`：

```markdown
## Design fidelity（UI PR 必勾）

- [ ] 讀過 `<PAGE>-DESIGN-LOCK.md`（quote 相關契約）
- [ ] `tests/design-fidelity/<page>` 綠
- [ ] 螢幕截圖 vs design PNG 比對附在 PR body
```

---

## Rollout

| Phase | Scope                                                | Owner  | Status            |
| ----- | ---------------------------------------------------- | ------ | ----------------- |
| 1     | Daily DESIGN-LOCK + fixture + KPI fix                | Claude | 2026-06-11 starts |
| 2     | Holdings DESIGN-LOCK + table-vs-card 修回            | Claude | queued            |
| 3     | News DESIGN-LOCK + tone chip 修色                    | Claude | queued            |
| 4     | Chips DESIGN-LOCK + radar relation 強調              | Claude | queued            |
| 5     | CLAUDE.md §「改 UI 前必做」+ PR template 加 checkbox | Claude | rollup            |

每 phase 一個 PR，每 PR 都帶該 page 的 fidelity test。

---

## Why 不直接「之後更仔細讀」

歷史教訓：[[feedback-root-cause-repeated-source-drift]] 2026-04-26、[[feedback-must-audit-existing-infra-not-invent-2026-06-05]] 2026-06-05 都規定過「先讀 source」，dev 還是漂。靠紀律不夠，要靠 test gate + 強制 quote。

「下次更仔細讀」= 結構不變、靠人專注 = 第 N+1 輪會再漂。

DESIGN-LOCK + fidelity test = 偷懶也得改測試才能 merge → 改測試前一定要面對設計。

---

## Refs

- 觸發 incident：用戶 2026-06-10 22:43 收盤分析 vs Claude Design 截圖對比
- 4 drift audit：見 [[2026-06-11-design-drift-audit]]（Explore agent 報告）
- 相關 memory：[[feedback_root_cause_repeated_source_drift]] · [[feedback_must_audit_existing_infra_not_invent_2026-06-05]] · [[feedback_verified_mechanism_not_product_value_2026-06-05]]

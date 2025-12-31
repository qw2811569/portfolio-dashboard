# 快速參考指南

> 📌 此檔為次讀文件 · 請先讀根目錄 `README.md`

給接手 AI 與開發者的 1 分鐘版本

---

## 30 秒上手

```bash
npm install
npm run dev
npm run verify:local
```

若只是快速重驗前端白頁：

```bash
npm run smoke:ui
```

---

## Runtime 真相

- 目前真正執行入口：`src/main.jsx -> src/App.jsx`
- `src/App.jsx` 是薄 orchestrator，實際 wiring 在 `useAppRuntime.js` + `AppShellFrame.jsx`
- route migration family 已由 #869 退休；`check:runtime-entry` 會阻止舊 shell 回復
- canonical local origin：`http://127.0.0.1:3002`

## 檔案結構（快速版）

```
src/
├── App.jsx              # production runtime 入口（薄 orchestrator）
├── hooks/               # runtime / state lifecycle
├── components/          # UI 元件 (12 個群組)
├── lib/                 # 純邏輯與 brain runtime
└── utils.js             # 向後相容
```

目前最重要的 runtime hooks：

- `useAppRuntime`
- `useAppRuntimeWorkflows`
- `useAppRuntimeCoreLifecycle`
- `useAppRuntimePortfolioDerivedData`

---

## 快速查找

| 要找什麼                    | 去哪裡                                                                |
| --------------------------- | --------------------------------------------------------------------- |
| 持股計算                    | `lib/holdings.js`                                                     |
| typed holding math baseline | `lib/holdingMath.js`（`@ts-check` + JSDoc，不是 `.ts`）               |
| 事件邏輯                    | `lib/events.js` + `hooks/useEventReviewWorkflow.js`                   |
| 策略大腦                    | `lib/brainRuntime.js` + `hooks/useAppRuntimeWorkflows.js`             |
| UI 元件                     | `components/{feature}/`                                               |
| 狀態管理                    | `hooks/`                                                              |
| API 調用                    | `api/`                                                                |
| boot / hydrate / cloud sync | `hooks/usePortfolioBootstrap.js` + `hooks/usePortfolioPersistence.js` |

---

## 修改原則

- 優先改 `lib/*`、`hooks/*`、`components/*`
- 只有跨 tab orchestration、使用者流程接線、最終 panel 組裝才優先改 `App.jsx`
- 本地 dev 用 `npm run dev`（vite · 2026-04-28 起取代 `vercel dev`）
- 維持 `127.0.0.1:3002`，不要漂去其他 origin

```javascript
// 優先在 lib/hooks 落邏輯

// lib/holdings.js
export function getHoldingMarketValue(item, overridePrice = null) {
  // 修改這裡
}
```

---

## 驗證清單

修改後必須：

- [ ] `npm run verify:local` 通過
- [ ] 若只做小修，至少 `npm run smoke:ui` 通過
- [ ] 若動到 typed module / ts baseline，補看 `npm run typecheck`

---

## 完整文檔

詳細說明請閱讀：

- 🜕 `docs/AI_COLLABORATION_GUIDE.md` - **不是** canonical 規則（該檔 `:3,6` 自稱「次讀文件」、「runtime/reference 文件」）。行為規則的 authority 是 `CLAUDE.md` 三層體系（層1 `CLAUDE.md` → 層2 `docs/decisions/` → 層3 `.claude/skills/`；衝突時層2 贏），見 `docs/decisions/2026-07-25-claude-md-three-layer-slim.md`。這份 guide 讀它的 runtime 操作說明。
- `docs/CANONICAL-INDEX.md` - current truth 索引入口
- `docs/specs/2026-04-18-portfolio-dashboard-sa.md` - 產品與資料流共識

---

最後更新：2026-08-25（typed holding math baseline 由 .ts 更正為 .js；AI_COLLABORATION_GUIDE 不再稱 canonical 規則 · 內容最後一次實質改寫 2026-07-29）

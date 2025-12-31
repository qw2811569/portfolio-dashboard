# Decision · Error Handling

**Date**: 2026-05-03
**最後更新**：2026-10-16(Fri)（#1123 本人裁決 A；client 診斷統一入口與記錄 ownership）
**Charter**: `docs/audits/2026-05-03-codebase-rules-charter.md` · Phase D.1
**Status**: 🟢 active
**Owner**: User（final）· Claude / Codex（execute）

**修訂紀錄**：

- 2026-10-08(Thu) · #1279：只在 D.3 訂正已刪的 `logger.js` 與現有 runtime 入口，保留待裁契約。
- 2026-10-16(Fri) · #1123：[本人裁決 A](https://github.com/qw2811569/portfolio-dashboard/issues/1123#issuecomment-6208892861)：「規範全面改用現有的 `captureClientDiagnostic`（會送 Sentry、不去重），同一錯誤只在最外層記一次；不重建 logger。」本次修訂 §2–§5 與 D.3；僅改文件，未遷移 `src/`、未接 lint。衝突仲裁依 [governance §2](./2026-05-03-code-rules-governance.md#2-規則衝突仲裁)；本次適用 §4 的 docs-only review-window 例外，#1278 的 lint 規則變更另走治理流程。PR 仍須 Claude／Codex 雙方複簽；此紀錄不代替簽字。

---

## 1. 為何要寫這個 decision

per Charter Section 2 root cause #4 + Section 4 Phase D（以下數量為當時 audit baseline）：

- 12 try/catch 散在 `src/components/` · 7 ErrorBoundary in components / 9 全 src · 34 `console.error` 散在 src
- error 沒 type · UI 各自決定怎麼顯示 → 用戶體驗不一致
- LLM 改流程時隨手包 try/catch · 沒有 ownership
- bug 出現時 reviewer / LLM 必 deep-scan 找哪段吃了 error

---

## 2. Three patterns · 何時用哪個

### 共通契約：最外層記一次

Client 錯誤診斷只用 `captureClientDiagnostic(kind, error, context, options)`（`src/lib/runtimeLogger.js`），不重建 `logger.*`。**最外層按失敗的傳播鏈判斷**：實際終止該次錯誤傳播、決定 fallback／錯誤狀態／最終失敗結果的 owner；不是檔案位於最上層，也不是每一個 catch。

| 失敗路徑                                          | 唯一記錄 owner                                                                    | 內層責任                                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| React render／lifecycle error                     | 實際攔住錯誤並顯示 fallback 的既有 ErrorBoundary                                  | throw，讓該 Boundary 呼叫 `captureClientDiagnostic`；不先記錄                  |
| event handler／async／API client 操作，外層有接管 | 決定重試耗盡、fallback 或錯誤狀態並結束傳播的操作邊界                             | throw typed Error，或回傳可辨識的 typed error result；retry 中間失敗不逐次記錄 |
| 未被接管的同步錯誤／Promise rejection             | `bootstrapRuntimeDiagnostics` 安裝的 `window.error`／`unhandledrejection` handler | 不先記錄再讓它落到全域 handler                                                 |

- 內層轉換錯誤時保留 `cause`；回傳 `{ ok: false, error }` 仍是在傳遞失敗，不代表已處理。consumer 必檢查，再選擇繼續傳遞或承擔最終處置；不可把失敗包成成功值。
- owner 呼叫一次後即結束這條失敗路徑，不再 throw／reject 同一個錯誤，也不以未處理的 error result 向外傳播；若還要往上交，記錄責任也一併往上交。重新包裝 Error 不會變成另一個可重複記錄的失敗；後續獨立失敗另判 ownership。
- ErrorBoundary 不會接 event handler 或一般 async rejection；這些路徑須由明確的操作邊界處理，不能以「上面有 Boundary」為由放任失敗。
- **「一次」指 owner 的呼叫責任，不保證保存成功、遠端送達或 Sentry 入庫。這是呼叫端契約，不是去重機制**：每次呼叫都產生新 id；函式不按 error identity／message 去重，也沒有每錯誤節流。batch／sampling 不保證同一錯誤只送一次。

### Pattern A · throw／typed error result（內層預設）

**用途**：client lib／API client／hooks 的 unexpected condition 或 invariant 違反；由外層承擔記錄與顯示。

```js
// src/lib/foo.js
import { ValidationError } from './errorTypes.js'
export function parsePortfolio(raw) {
  if (!raw?.id) throw new ValidationError('portfolio.id missing')
  return raw
}
```

**規則**：

- lib／hook 內預設直接 throw，不為了記錄加 try/catch。
- 用 `errorTypes.js` 的 typed Error subclass（`RouteError` / `DataError` / `ValidationError` / `NetworkError`）；既有 result-style API 可以回傳 typed error，但 consumer 必明確處理。
- 可用的欄位見 §4。診斷 context 在最外層傳給 `captureClientDiagnostic`；只傳必要、非敏感 metadata，不把 raw payload／token 放入診斷。
- 不要內層 `captureClientDiagnostic`／`console.error` 後再 throw（雙重記錄）。

### Pattern B · ErrorBoundary（component 邊界）

**用途**：catch render-time error · 顯示 fallback UI · 由 `componentDidCatch` 呼叫 `captureClientDiagnostic`。

**Where to mount**：

1. App-level：`AppShellFrame` / `PortfolioLayout` 已有
2. Page wrapper：每個 `src/pages/*.jsx` 在 panel mount 處（D.4 task）
3. Sub-panel：god-file 拆完後每 sub-component 一個（Phase 0 拆檔之後）

**規則**：

- 一定走既有 `src/components/ErrorBoundary.jsx` · 不要另開 class。
- `scope` + `title` prop 必填（診斷追查用）。
- fallback UI 由共用 Boundary 管理；目前以 props 顯示文案，並未依 error type switch；不要假設已有型別對應 UI。
- nested Boundary 由真正消費錯誤的那一個記錄；內層已處理就不再上拋讓外層重記。

### Pattern C · try/catch（限定為轉換或終止邊界）

**允許 scope**：

- `src/lib/**`：對外 API／network／IO 邊界，轉 typed Error 往上交；若明確承擔最終 fallback，才按共通契約記錄並結束傳播。
- `src/hooks/api/**`：retry／fallback 邏輯；只有最終消費失敗的 owner 記錄，中間 retry 不記。
- 測試檔（`tests/**`）。

**UI scope**（沿用 D.6 限制）：

- `src/components/**`／`src/pages/**`／`src/hooks/**`（除 `hooks/api/`）不自行包 render recovery；用 Pattern B。
- event handler／async recovery 不受 ErrorBoundary 捕捉；若必須留在上述 UI scope，需說明終止邊界及 ownership，並對現有 `codebase-rules/no-component-trycatch` 依 governance §3 加具理由的例外。page 仍維持 thin wrapper。

**內層轉換範例（不記錄）**：

```js
// src/lib/network.js
import { NetworkError } from './errorTypes.js'
try {
  return await fetch(url).then((r) => r.json())
} catch (cause) {
  throw new NetworkError(`fetch ${url} failed`, { cause })
}
```

**最外層操作邊界範例（消費失敗，不再 throw）**：

```js
import { captureClientDiagnostic } from './runtimeLogger.js'
async function runPortfolioLoad() {
  try {
    const data = await loadPortfolio()
    setLoadState({ status: 'ready', data })
  } catch (error) {
    captureClientDiagnostic('portfolio-load-failed', error, { scope: 'portfolio-load' })
    setLoadState({ status: 'failed' }) // 此處決定最終 UI 狀態，不再傳遞同一失敗
  }
}
```

### captureClientDiagnostic 的實際保證與界線

以下對齊現有 source，並非新增 logger 能力：

- 預設 `{ emitConsole: true, level: 'error' }`；`level: 'warn'` 改用 `console.warn`。`emitConsole: false` 只關 console，不關本機保存或遠端送出。不要用它替一般 info／debug 訊息造一個 error。
- entry 包含 id／kind／timestamp／level／序列化 error／context。`Error` 序列化只保留 name／message／stack，不會自動展開 typed 欄位或 `cause` chain；需要的非敏感欄位由 owner 明確放入第三參數 context。normalization 是截斷／轉型，不是秘密遮罩。
- browser 保存最近 20 筆 sessionStorage 診斷（best effort；storage 失敗不保證持久化）。遠端另有記憶體 queue，不以 20 筆為上限。
- `src/main.jsx` 啟動 `bootstrapRuntimeDiagnostics`，依設定註冊 analytics HTTP／Sentry sinks。只有 remote enabled、有已註冊 sink、通過 sampling 才排入 queue。預設 sample rate 為 1、flush interval 為 3000 ms、batch size 為 10；這是抽樣／批送，不是錯誤去重或 rate limit。
- analytics 預設 POST 到 `API_ENDPOINTS.TELEMETRY`；Sentry 預設 disabled，啟用後還須有注入 client 或 `window.Sentry`。非 web-vital 優先 `captureException`，缺該方法時可退 `captureMessage`；沒有可用 capture 方法就跳過。web-vital 另走 `captureMessage` 並受 `captureWebVitals` 設定控制。
- 回傳 `{ id, delivery }`；`delivery` 的 `sent` 只代表至少一個 sink 回報接收該 entry，不保證 Sentry 後端入庫；HTTP sink 也可能失敗／被 server 拒絕。沒有送出條件或該批未被任何 sink 接收時為 `local-only`。queue 的失敗批次不自動重試；使用者操作 `uploadCachedClientDiagnostics` 可重送快取，沒有 exactly-once 保證。

### Server／Node 界線

`api/` 與 Node runner 不使用 client 診斷入口：沒有 `window` 時，`captureClientDiagnostic` 不保存 browser 診斷、不進遠端 queue，只可能印 console 並回 `local-only`；不能當作 server Sentry logger。

本次不變更 server logging 政策，server 沿用既有 handler／runner 機制：例如 `api/close-price.js` handler 使用帶 scope 的 `console.error` 後回應 HTTP；`scripts/vercel-api-server.mjs` 的外層 catch 也有 server 記錄。這些現有 server 記錄不受下一節 `src/` 禁令約束，也不宣稱有 Sentry 傳送保證。跨 HTTP 的 server request 失敗與 client 操作失敗分屬兩個執行端；「一次」不代表跨端自動去重。統一 server logger 或 server callsite 遷移另案。

---

## 3. console.\* policy

| 類別            | 允許在                       | 替代／定位                                                                                                                                 |
| --------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `console.log`   | 不允許 production            | 刪除一般訊息；必要本機 debug 只留明確 DEV guard，不送錯誤診斷                                                                              |
| `console.warn`  | dev guard 提示允許           | 用 `if (!import.meta.env.PROD)`；真正需追查的 client warning 由最外層用 `captureClientDiagnostic(kind, error, context, { level: 'warn' })` |
| `console.error` | **不允許一般 src/ callsite** | 最外層用 `captureClientDiagnostic`；內層只傳遞 typed error                                                                                 |
| `console.debug` | 不允許 production            | 刪除或限明確 DEV guard；不新增 `logger.debug` 或用診斷 API 假裝 debug logger                                                               |

**例外**：`src/lib/runtimeLogger.js` 自己內部允許（base layer）；明確 `import.meta.env.DEV` guarded 的 dev-only assertion 允許。`api/`／Node 的既有 server 記錄見 §2。

**一般訊息**：上表沿用原有 production console 限制，移除已失效的 `logger.info`／`logger.debug` 替代指示；不是新的一輪全 repo logging 清理，也未授權把一般訊息全部改送診斷。

**契約與 enforcement 分開**：原 `eslint.config.js` 的 `no-console` 是 `['warn', { allow: ['warn', 'error'] }]`，沒有完整執行本表的 production／DEV guard 契約，也未擋 `console.error`。#1278 已接 `client-diagnostics/no-console-error`，詳見 [console-error-lint decision](./2026-10-22-console-error-lint.md)；實作、複審與 CI 紀錄見 PR #1656 及工單。

---

## 4. errorTypes 結構（per D.2 已 ship）

```
AppError (base)
├── RouteError      · 路由 / navigation 失敗（router context missing 等）
├── DataError       · 資料驗證 / parse / schema mismatch
├── ValidationError · user input / form / business rule
└── NetworkError    · fetch / API call / timeout / 5xx
```

`src/lib/errorTypes.js` 現有欄位：`name`／`message`、`kind`（各 subclass 指定）、`userMessage`（有預設值），以及可選的 `httpStatus`／`cause`。**沒有自動建立 `code`／`context` 欄位**；不要依賴舊版文件的欄位保證。轉換既有錯誤時傳 `{ cause }`；最外層如需診斷 kind／httpStatus，明確放入 `captureClientDiagnostic` 的 context。typed error result 是呼叫端契約，不是 errorTypes 已提供的 result wrapper。

---

## 5. Migration plan（D.5）

本次為 decision 修訂；以下是後續 callsite 遷移準則，不代表已改程式：

1. **Audit**：盤點 `src/` 的 `captureClientDiagnostic`、其 alias／注入 callback、`console.error` 與 try/catch；沿傳播鏈找最後 owner，不能只逐字替換 console。
2. **Categorize** 每個 callsite：
   - **Should-throw**：內層刪除記錄，throw／回傳 typed error；確認有 consumer 接管，async 不假設 ErrorBoundary 會接。
   - **Should-fallback**：由唯一的終止邊界用 `captureClientDiagnostic` 一次，產出明確失敗／fallback 狀態，不再 throw 同一失敗。
   - **Genuinely-required**：UI scope 有必要 catch 時留 ownership 註解，依 governance §3 使用 `// eslint-disable-next-line codebase-rules/no-component-trycatch -- <reason>`。
3. **已知落差**：`src/lib/lazyPanelLoader.js` 的 catch 透過注入的 `captureDiagnostic`（預設為 `captureClientDiagnostic`）先記再 throw 的分支，可能再由 ErrorBoundary 記一次；後續須讓傳播分支只交給 Boundary，真正終止於 reload 的分支再判其 owner。本 PR 不修它，也不替現有流程保證一次。`usePortfolioBootstrap.js` 的 `bootstrap-phase` 與 `captureWebVitalMetric` 是既有觀測事件，不是一般 info／debug logger；本次不重寫它們。
4. **Refactor** 一個 commit 一類 · diff < 200 行；驗證一次失敗由哪個 owner 記錄、內層不記、retry 耗盡／async／Boundary 各路徑，再由 #1278 接 lint。server callsite 不機械套用 client API。

---

## 6. Rollback

如果：

- D.5 refactor 後 production error 上升 → 部分 callsite revert + 加 reason 留註解
- ErrorBoundary fallback UI 太醜害 UX 變差 → 改 fallback design 而非整體撤回

---

## 7. Cross-link

- Charter: `docs/audits/2026-05-03-codebase-rules-charter.md` · Section 4 Phase D
- D.2 errorTypes: `src/lib/errorTypes.js`
- D.3 client diagnostic: `src/lib/runtimeLogger.js` 的 `captureClientDiagnostic`；契約與送出條件見 §2，console 定位見 §3。
  - 歷史：`src/lib/logger.js` 已由 #1117 刪除；#1279 只訂正現況。本次 #1123 裁決消除 §2–§5 對已刪 `logger.*` 的依賴，不重建模組。
  - 現有入口：`src/main.jsx` 啟動 bootstrap；`ErrorBoundary.jsx`、`usePortfolioBootstrap.js`、`lazyPanelLoader.js`（經 callback）與全域 `error`／`unhandledrejection` handler 使用診斷 API。這是呼叫點盤點，不是全部合規或線上送達證明。
- D.6 UI catch lint: `eslint-rules/no-component-trycatch.js`；`console.error` enforcement 另見 #1278。
- Governance: `docs/decisions/2026-05-03-code-rules-governance.md` · §2／§4

# 事件預測的「自我進化」迴路是宣告的，沒有接電

**Date**: 2026-08-30
**Status**: ✅ 決議（設計定案，實作待排）
**Owner**: Claude（Codex 複審待補）
> **2026-08-30 決議編號更正**：本檔原本把每週研究覆盤寫成「D5」。決議檔實際有 8 條，
> 決議編號更正：D5 是「觀察股 / 事件還他們分頁」，每週覆盤是 **D6**。編號在同一輪的多支 PR 裡
> 被整個挪錯一格，這裡與 `feat/watchlist-events-own-tabs`（D5）、
> `feat/header-shows-pnl-not-decoration`（D8）一併更正。

**推進自**: [`2026-05-01-events-auto-validated-not-user-reviewed`](./2026-05-01-events-auto-validated-not-user-reviewed.md)

owner 2026-08-29 對「每週研究覆盤還要不要」的裁定（D6，見 [`2026-08-29-redesign-owner-decisions`](./2026-08-29-redesign-owner-decisions.md)）：

> 是主動做，但是不用讓使用者自己按，而是每週五收盤分析後，自我復盤自我進化。

「不用讓使用者自己按」這半 **2026-05-01 已經做到了**：事件走 lifecycle 自動驗證，3 天觀察窗後 `autoReviewEvent` 比對 `pred` 與實際方向，寫入 `status: 'closed'`、`actual`、`correct`、`autoReviewed`。所以 D6 真正新增的只有後半：**彙總 + 回饋**。

## 查到什麼

`src/lib/eventPredictionEngine.js` 的檔頭寫著：

> 事件自動預測引擎 — 不用 AI，用知識庫 + 收盤分析/研究的歷史反饋
> 2. 歷史分析反饋：之前類似事件的預測準確度

**那個迴路不存在。** 兩層都斷：

1. **沒有生產者。** `historicalAccuracy` 這個欄位在 `src/` 與 `api/` 全域只出現三次，全部在 `eventPredictionEngine.js` 自己裡面（型別註解一次、消費兩次）。唯一呼叫端 `src/stores/eventStore.js:45` 傳的是 `contextByStock`，那份 context 從來沒有這個 key。

2. **就算有人傳，它也不影響結果。** `eventPredictionEngine.js:97-100`：

   ```js
   if (context.historicalAccuracy != null && context.historicalAccuracy > 0.6) {
     reasons.push(`歷史同類事件準確度 ${(context.historicalAccuracy * 100).toFixed(0)}%`)
   }
   ```

   它只 `push` 一行說明文字，**沒有動 `score`**。而 `direction` 與 `confidence` 完全由 `score` 決定。也就是說：這個掛勾就算接上電，預測結果一個位元都不會變。

這是「宣告了但沒接電」的完整型態——檔頭宣稱有回饋學習、程式裡有一個看起來在用它的分支、實際上生產端空的、消費端也是裝飾。**讀 code 的人會以為系統在學，它沒有。**

## 決議

D6 的實作範圍就是把這條迴路接上，分三件事，**順序不可換**：

### 1. 先讓宣稱誠實（不需要新資料）

在迴路接上之前，`eventPredictionEngine.js` 的檔頭與 `historicalAccuracy` 分支必須明講它現在**不參與計分**。留著「用歷史反饋」的宣稱而不接電，比沒有這個宣稱更糟——它讓後續每一個讀 code 的人（含 LLM）以為這件事已經做了。

**狀態：已實作**（`fix/prediction-engine-stops-claiming-it-learns`）。同一支 PR 釘了一條
**會自我刪除**的測試：斷言 `historicalAccuracy` 不影響 `direction` / `confidence`。
第 3 步接電那天它必須變紅——這就是下面驗收條件 1 的機械化形式，不必等到那時候
才想起來要驗。另外加了一條語法錨：`eventStore.js` 不含 `historicalAccuracy`，
出現生產者就變紅，逼那個人回到引擎把 score 接好，而不是只餵資料進一個吃不動的洞。

### 2. 週五彙總 runner（鐵律 15）

輸出完全由輸入決定、而且每週會再跑，所以做成可重跑指令並接上 timer，不是散文 SOP：

- **來源**：已 closed 的事件，它們已經帶 `correct`、`actual`、`pred`、事件類型。不需要新的資料收集。
- **分組**：按事件類型（`EVENT_TYPE_BIAS` 的 key）與方向，算命中率與樣本數。
- **輸出**：一份帳本，追加不覆寫，每週一筆。
- **時機**：`Mon..Fri` 的收盤分析之後、週五一次。既有 timer 的慣例見 `deploy/systemd/`。

### 3. 回饋進 score（自我進化）

有了每類型的命中率，`historicalAccuracy` 才有東西可以傳，而且必須**真的動 `score`**，不能只 push 一行字。

**樣本數是硬門檻。** 三個事件算出來的 100% 命中率不是訊號。門檻未達就不調整，且理由要寫出來——「樣本不足，不調整」是誠實的輸出，「預設 0.5」不是。

## 不做

- **不新增使用者要按的按鈕。** 2026-05-01 已經把「使用者手動復盤」從流程裡拿掉，D6 明確延續這個方向。
- **不改 internal schema 名稱**（`review` / `needsReview` / `autoReviewEvent`）。同 2026-05-01 的「刻意不改名」。
- **不夾帶 UI。** 這輪只做資料與引擎；要不要在畫面上呈現週報是另一件事（鐵律 2）。

## 驗收（實作 PR 必須附）

1. **mutation：把回饋係數歸零，預測結果必須有測試變紅。** 如果歸零之後全綠，代表回饋又只是裝飾，跟現況沒有差別——這是本決議要消滅的東西，不能用新版本重演一次。
2. **樣本不足時不調整**，且輸出寫明原因。
3. **帳本是 append-only**，重跑同一週不產生第二筆、也不覆寫前一筆。
4. 週五 timer 的存在要從**被測程序外**觀察（鐵律 16）：`systemctl list-timers` 看得到，不是只有 unit 檔在版控裡。

## 為什麼寫成 decision 而不是直接做

`eventPredictionEngine` 的 docstring 就是一份「以為已經決定好」的散文。這件事三年後再被讀到時，需要知道的是**當初它是斷的**，以及**接上之後要用什麼證明它真的在學**——那兩件事都不會留在 diff 裡。

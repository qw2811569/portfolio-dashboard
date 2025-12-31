# Semantic-class closure gate（鐵律 11）

- **日期**：2026-07-25 升級（Batch 12 retro · Codex+Qwen 同時獨立點名同一根因 · PR #851）· 2026-07-26 自 claude.md 遷出成 canonical
- **狀態**：✅ 生效中 · 層1 一行版在 `CLAUDE.md` §鐵律 11
- **罰則**：五欄任一空白 = NOT DONE，不得宣稱修完、不得 merge

## 歷史教訓

Batch 12c 一個 PR 打 6 輪，每輪都是「上一輪宣稱修完、下一輪發現同一句話在別的 surface 還活著」——`目前 ${price}` 把手動參考價冒充即時報價，R2 修 plain-text、R3 才發現 HTML 卡片、R4 才發現第三份 copy、R6 才修掉型別冒充。宣布 10/10/10 且 merge 之後，retro 又抓到 `WatchlistRow.jsx` / `WatchlistFocus.jsx` **兩個 live surface 仍手刻同一條 provenance ternary**，缺價還用回被汰換掉的 `參考價`。

## 根因（三方共識）

「done」的單位是**被通報的那個檔案位置**，不是**發出同一句 user-facing claim 的等價類**。class-audit 問的是「還有沒有其他 UI」（語義/記憶型，必漏），不是「這個欄位被讀進字串的每一處」（語法型，可窮舉）。

## 規則：修任何「錯誤數值/文案被印給使用者」的 finding，動手前必填五欄

```
INVARIANT:          <一句可被反證的資料／文案契約>
DISCOVERY:          <貼上實際 rg/grep 指令與 output；每個 exported symbol 遞迴追到 sink 為止>
SURFACES:           <producer→sink 全表；逐一標 prompt|HTML|plain/export|non-render；禁止 etc./「應該沒有了」>
BOUNDARY_MATRIX:    <正常值 × 0/null/缺值/惡意型別(true,[1500],Date) × 有日期/無日期 × legacy fallback>
MUTATION_EVIDENCE:  <還原 exact pre-fix expression → targeted test RED（貼 expected/received）→ 復原 GREEN>
```

- **DISCOVERY 錨點必須是語法型**：抓該 claim 的獨一字面（`手動參考價`/`偏舊`/`（截至`）與資料欄位名（`priceSource`/`currentPrice`/`asOf`），排除 canonical module 後**每個 hit 都是嫌疑 surface**，要嘛接進 canonical formatter、要嘛書面寫為何 distinct。「我做過 class-audit / 沒有其他 surface」**沒貼 grep output 一律視為無效聲明**。
- **MUTATION_EVIDENCE 是硬門檻**：新測試若不能在還原 fix 後變紅，它就不是 tooth 而是 coverage theater。fixture 必須是 distinguishing witness（`old(input) !== new(input)`）——只餵乾淨正常值、只斷言「三個 surface 一致」的測試**不算數**（Batch 12c R5 正是這樣混過去的）。
- **每個關掉的 class 要留一支 `check:*` gate**（照既有 `verify:local:static` 慣例），讓下一次手刻分支在 CI 就紅，而不是靠人記得。gate 必須今天就綠（已知合法者進 ALLOWED 並寫理由），但新的手刻要會紅。
- **作者不得自證自己的 tooth**：R5 由 Claude 實作＋自審，兩顆缺陷（假 coverage、`Number()` 裸 coerce）都是別人抓的。實作者交 mutation 證據，**由另一方驗**。

## 成本效益

三方獨立估這條能把該類 PR 從 6 輪壓到 2-3 輪（Qwen「R1 就跑 DISCOVERY 一次撈完」·Codex「R2-R4 應合成一輪」）。

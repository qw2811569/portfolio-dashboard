# Decision · Client console.error lint（#1278）

**Date**：2026-10-22(Thu)
**更新**：2026-11-06(Fri)
**Status**：本人核准（2026-11-06）；實作見 [PR #1656](https://github.com/qw2811569/portfolio-dashboard/pull/1656)
**Owner**：User（決策）／Codex（施工）／Claude（獨立複審）

## 依據與生效界線

- [#1278](https://github.com/qw2811569/portfolio-dashboard/issues/1278)：一般 client callsite 禁止 `console.error`。
- [error-handling §2–§3](./2026-05-03-error-handling.md)：#1123 裁決 A，沿用 `captureClientDiagnostic`，以終止錯誤傳播的操作邊界為唯一 owner，不重建 logger。
- [governance §4](./2026-05-03-code-rules-governance.md#4-規則本身修改--14-day-review-window)：[PR #1498](https://github.com/qw2811569/portfolio-dashboard/pull/1498) 於 2026-10-22(Thu) 提出，14 天 review window 已滿。本人於 2026-11-06(Fri)「同意你們的四題」第 3 題核准採用、從最新 main 重做小 PR。實作由 PR #1656 取代 #1498；複審、CI 與合併狀態以 PR 及工單紀錄為準。

## 規則與例外

`client-diagnostics/no-console-error` 設為 **error**，由真實 `eslint.config.js` 對全部 `src/**/*.{js,jsx}` 執行，包含 root、stores、contexts。

- 擋直接、optional、靜態 computed 的 `console.error`，也擋擷取該 member、destructuring `error`，以及 `window.console`／`globalThis.console`。
- `src/lib/runtimeLogger.js` 是既有 base layer，允許內部 console emitter。
- 同一 execution frame 中明確 `import.meta.env.DEV` 的 `if` consequent、三元 consequent、`&&` 右側允許。否定、else、`||` 或被延後執行的 callback 不因外層 DEV guard 自動放行。
- 有本地 binding 的同名物件不是全域 console。`api/`、Node scripts、tests 不納入 client 政策。
- 此規則不是完整資料流分析：動態計算 property 或先別名化整個 console 物件仍須 reviewer 判斷；不可當成安全沙箱或全 logging 政策的證明。
- 其他 console 方法沿用原 `no-console`，不把一般訊息改送診斷。

## 遷移與隱私

候選基準 main `a9a3e4939615301353dc35bd26b5f57eceab1728`：13 個 hook 檔、28 個 `console.error` callsite；另 1 個 runtime emitter 保留。

每個終止邊界使用固定 kind 及 `new Error(kind)`，context 保留 `errorName: error?.name ?? 'unknown'` 以區分錯誤類別；沒有 exception 的備份寫入失敗只留固定列舉 `status`／`step`。PDF 的 `WeeklyPdfPrepareError` 另投影最多 10 筆 issue 的 `code`／`at`／`codePoints`，保留缺字維護線索。

不傳原 error 的 message／stack／cause、issue 的 `context`／`char`／`from`、投資組合 ID、持股、備份 commit 的 key／written 或研究文字。保留操作種類、錯誤類別與本地呼叫堆疊；runtime normalization 不是秘密遮罩，不能以它代替呼叫端投影。PDF 的失敗 toast 仍依原 error 類型區分。

研究背景同步的內層 `enrichResearchToDossier` 已消費一般失敗並回 false；外層 catch 僅接未被內層處理的 rejection。組合切換／刪除同樣消費其失敗，不再 throw。同一次錯誤不在每層加記錄。StrictMode 的 state updater 重播曾使一次 event review 寫入重複記錄（負件已保存）；候選將該寫入移到操作邊界，以同步更新的 ref 保留同 turn 排隊狀態，React updater 不做 IO。thesis storage helper 是既有最終 storage fallback（消費 exception 並回 boolean），不再把原始 error 往上交。

## Header keyboard feedback 的故障注入

375px e2e 先驗備份及 Markdown 正常下載，再分別把 `URL.createObjectURL` 改成丟出 `fixture output failure`，驗證可見失敗訊息與焦點。兩筆診斷是這兩次刻意注入的失敗；未注入時不應出現。

原斷言只忽略 console 字串包含該錯誤片段的訊息；runtime console 訊息以結構化 entry 輸出，該斷言不能辨認。候選改驗 console 的結構化 argument，在每次故障動作後要求累計恰有一／兩筆指定 kind、固定 error message、error level、精確的 `{ errorName: 'Error' }` context，並在收尾要求完整清單精確相等。未知 kind、重複、未處理 page error 與其他 console error 仍失敗；不是接受所有 runtime prefix。

## 驗證與回退

- `tests/lib/eslint-no-console-error.test.js` 透過真實 config 驗正反例與所有 src 區域，禁止只測孤立 rule。
- hook 隱私測試以私人 marker 注入真正失敗，檢查 console 與 sessionStorage 不含 marker，且一個 owner 只記一次。
- 實跑指定 375px e2e，保存 console argument、原生 AX tree、截圖與 replay 收據。工單所有 checks 另留同 head 收據。
- 複審與 exact-head CI 狀態保存在 PR #1656 及工單，不由本文件記錄。
- 回退：合併後若回歸，經原 PR 流程 revert 本變更（lint config／rule／遷移／測試／文件一併回退），不以大範圍 eslint disable 或放寬錯誤斷言解套。

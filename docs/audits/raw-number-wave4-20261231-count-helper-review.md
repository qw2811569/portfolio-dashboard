# 共用讀法 `parseNonNegativeCount` 審查（第四批，數字退場用）

- reviewer：`gpt-6.3-astra`（Codex，唯讀）；implementer：Gemini
- 審查對象：`src/lib/numericUtils.js`，commit `a2eda392d156cd04e4bbeff5899872b999b9701a`
- 第一輪拒簽，因為題目漏寫一個 `contractRefs`，指紋重算不出來；補上完整登記內容後第二輪簽。下面是第二輪原文

## 判定：parseNonNegativeCount

ACCEPT `9399384daf3ae5ae67d6d365f8d1183c335bddfb946b87748ced061c134f9f02`

依 `scripts/lib/raw-number-retirement.mjs:203–212` 重算，納入兩個 `contractRefs` 後，指定雜湊完全相符。`sourceHash`、`definitionHash`、六個登記檔共 14 處呼叫的 `calleeHash` 與 import binding 均核對通過。

`git diff efa2530 HEAD` 指定七檔均無差異。上一輪函式行為結論維持。

### 函式行為

`src/lib/numericUtils.js:82–86` 先經 `parseFormattedNumber`，只接受解析後的非負安全整數。保留真正的 0，支援合法千分位及全形數字。缺值、布林、負數、非整數及超出安全整數範圍的值回傳 `null`。

直接執行 HEAD 原始碼，26 個案例全部通過。`"1.00000000000000001"` 仍解析為 1，依本輪裁示接受。

### 逐檔結論

| 呼叫檔                                  | 結論                                                   |
| --------------------------------------- | ------------------------------------------------------ |
| `DailyReadyState.jsx:148–153`           | 通過。任一檔數不明即顯示「檔數不明」。                 |
| `DailyReportEvidenceSections.jsx:35–69` | 通過。區分筆數不明、零筆與正數。                       |
| `DailyReportPanel.jsx:149,229–230`      | 通過。正數才構成筆數證據，舊報告缺值保留 `null`。      |
| `DailyV3RitualSurface.jsx:39–48`        | 通過。目標檔數須大於零，有效檔數可為零，缺值顯示不明。 |
| `dailyReportDiff.js:222–229`            | 通過。前後筆數比較可區分未知與零。                     |
| `reportUtils.js:231–254,380,422`        | 通過。欄位不存在才採 fallback，明示無效值不補零。      |

### 上一輪三項歸屬

對照本機 `origin/main`（`6e3f9a67ab9fac3b8dac5de9e860d8b9995dcaff`），三項均為既存行為，本批未改該段。

- 重複持股上游補 0，`usePortfolioDerivedData.js:1637,1642`。
- 研究請求補 0，`researchRequestRuntime.js:10–34`。
- 建報告時補 0，`dailyAnalysisRuntime.js:3258,3275,4091,4175`。

三項仍有後續處理必要，不列為本批新增問題。

### 沒試的事

未跑完整 Vitest、CI、瀏覽器及登記後的 ratchet gate。圖譜未索引，改以指定版本原始碼、AST 與 Git diff 核對。未連外、未接觸正式機、未修改檔案。本次簽字限上述 helper 與六個登記檔。

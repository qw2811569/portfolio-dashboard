# 共用讀法 `parseFormattedNumber` 重新確認（PD-96）

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 審查對象：`src/lib/numericUtils.js`，commit `ff037d26b6c5a548673d0b3636c394c87a6040e6`
- 為什麼要再看：這支讀法本身一個字都沒改。這次多了一個檔用它（`src/hooks/usePortfolioDerivedData.js`，總覽「重複持股」的股數），登記的使用清單變了，所以重簽。
- 跟 44 筆數字紀錄分成兩份文件，因為那些紀錄的指紋會把這份文件的內容算進去；寫在同一份的話，簽完內容一變，指紋就跟著失效。

## 判定：parseFormattedNumber

ACCEPT `c2f703dd976a2cace39da9ab5fc0c03cb9ebd973d90b96542842af72b607bf83`

函式行為沿用以前的審查：讀不到、空白、布林、看不懂的字都回 `null`；真正的 0 保留；支援千分位。

# 共用讀法 `parseFormattedNumber` 重新確認（第四批）

- reviewer：`claude-opus-5-6`（Claude，強度 xhigh，唯讀）；implementer：這支讀法是 Gemini 寫的，這批最後幾個改動是 Codex（`gpt-6.3-astra`）寫的，所以改由第三家模型簽
- 審查對象：`src/lib/numericUtils.js`，commit `8077c9e840c7c403547bad050f8a62c8293c274a`
- 為什麼要再看：讀法本身一個字都沒改；用到它的檔變多了（parseFormattedNumber 13 個），登記的指紋跟著變。
- 跟數字紀錄分成兩份文件，因為那些紀錄的指紋會把這份文件的內容算進去；寫在同一份的話，簽完內容一變，指紋就跟著失效。

## 判定：parseFormattedNumber

ACCEPT `e8501270d456acac5e612998c910e67a5723144de46dd5cd589d8cc6da47aaf8`

函式行為沿用以前的審查：讀不到、空白、布林、看不懂的字都回 `null`；真正的 0 保留；支援千分位。

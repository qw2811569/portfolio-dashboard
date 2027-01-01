# 共用讀法 `parseFormattedNumber`、`parseNonNegativeCount` 重新確認（第三批）

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 審查對象：`src/lib/numericUtils.js`，commit `2a76f705e8d11b190a6064b1de26c86b6e94e9ae`
- 為什麼要再看：這兩支讀法本身一個字都沒改。同一個檔多了一支四捨五入的函式（`roundDecimal`），登記裡的「整個檔的指紋」跟著變；`parseFormattedNumber` 登記的使用檔也變成 11 個。所以兩支都重簽。
- 跟 55 筆數字紀錄分成兩份文件，因為那些紀錄的指紋會把這份文件的內容算進去；寫在同一份的話，簽完內容一變，指紋就跟著失效。

## 判定：parseFormattedNumber

ACCEPT `2e65543ea3f409201134a710b32651db56bfe4e688c17b778eaf72cb0d725e77`

函式行為沿用以前的審查：讀不到、空白、布林、看不懂的字都回 `null`；真正的 0 保留；支援千分位。

## 判定：parseNonNegativeCount

ACCEPT `44c4b15102701f7025e0f0aeb7bf768b74f2c45b157e63fd5a524f9c6a5bbaa0`

函式行為沿用以前的審查：先走 `parseFormattedNumber`，再只收 0 以上的整數，其他回 `null`；真正的 0 保留。

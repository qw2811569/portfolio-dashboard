# 共用讀法 `parseFormattedNumber` 審查（第四批，數字退場用）

- reviewer：`gpt-6.3-astra`（Codex，唯讀）；implementer：Gemini
- 審查對象：`src/lib/numericUtils.js`，commit `efa2530c31548e55b2d0fea0eb7e4353957121d0`
- 下面是審查員的原文，只取這支函式的部分

## 判定：parseFormattedNumber

ACCEPT — subjectManifestHash `80ab1fcdeb153f78354ea1d708159c7d29dc0b70c29f683e12e054c825447907`

獨立重算雜湊吻合。簽字範圍為共用讀法本身，呼叫端另有下列問題。

`src/lib/numericUtils.js:44–73` 先限制型別、去頭尾空白、轉全形數字及符號，再驗證十進位格式與千分位位置，最後由 `toNullableNumber` 檢查有限值。一般缺值、布林、物件、錯誤格式、NaN、Infinity 都回 `null`。真的 `0`、`"0"`、`-0` 都保留。保證在函式內，不靠呼叫端預先檢查。

本機 Node v24.13.1 獨立重跑題列 **43 列、四欄全部吻合**，包含 `-0`、超過安全整數的精度損失、物件及日期。

**逐檔結論**

| 檔案與行號                                   | 輸入及缺值處理                                                                                                              |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `OverviewPanel.jsx:646–647`                  | 重複持股的股數。直接收到 `null` 顯示「股數讀不到」，但上游已可能補零，見下方 major。                                        |
| `TradePanel.jsx:519–533、909–910、1537–1553` | OCR 修正的股數、成交價不合法就阻擋。股數缺值顯示「—」。基本面五個數字欄位保留 `null`。                                      |
| `useLocalBackupWorkflow.js:203、220–225`     | 備份版本有填才驗證，讀不到就拒絕。Schema 版本另驗非負安全整數，缺值拒絕。                                                   |
| `useWatchlistActions.js:39–49`               | 舊現價只用於比較是否變更。新現價另經驗證，舊值讀不到不會直接印成零。                                                        |
| `market.js:34–72、527–543`                   | 報價缺價排除，昨收及漲跌缺值保留 `null`。最佳價格可退回昨收。`getPriceStatus` 補零只回傳 `flat`，未找到直接顯示數字的路徑。 |
| `researchRequestRuntime.js:9–34`             | 研究請求的價格、股數、成本、市值、損益及報酬率。部分欄位仍補零，見下方 minor。                                              |
| `tradeParseUtils.js:78–98`                   | 手動股數及成交價。股數須正整數，成交價須大於零。不合格回 `null`，不能送出。                                                 |

**Major 1 — 重複持股仍會顯示假零。** `src/hooks/usePortfolioDerivedData.js:1642` 先執行 `Number(item.qty) || 0`，再交給 `OverviewPanel.jsx:646`。以合成資料執行原始聚合程式及 React 靜態渲染，`null`、`"—"` 都顯示「0 股」，與真零無法區分。應在聚合時保留 `null`。這是既有上游問題。

**Minor 1 — 研究請求仍會製造零。** `researchRequestRuntime.js:19、28–34` 在股數、價格、成本有效時，缺失的 `pnl`、空白的 `pct` 仍可能變成零，`parsedValue || ...` 也會覆蓋真零。合成輸入已重現。`api/research.js:288–292` 會把結果放進研究提示文字，未證實直接顯示於畫面。建議保留缺值，改用明確的空值判斷。

`"1e3"`、`"0x10"` 可從手動交易文字欄、OCR 修正欄或外部備份進入。手動交易實跑均拒絕。未找到正常產生這兩種字串的資料來源；已解析成數字的 `1e3` 仍是有效的 `1000`。

未跑完整測試套件、瀏覽器或真實資料驗收。

## 處理

Major 1 和 Minor 1 對照 `origin/main` 都是原本就有的，這批沒有改到那兩段；第二輪審查（`raw-number-wave4-20261231-count-helper-review.md`）核對過這個說法。兩件都記進上線後清單，跟下一張數字退場單一起做。

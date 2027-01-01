# 法人五日合計：17 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`12e773aa315821c677600a8bdc9ab61095d6e75c`
- 為什麼要重看：法人五日合計改了幾支被這些紀錄引用的檔，其中 5 筆引用的檔沒變，變的是帳本裡同名轉換的程式碼位置，簽名失效。17 處的程式本身沒有改，也沒有新增裸 `Number()`。
- 其他紀錄引用的檔沒變到會失效，沿用原本的複審文件。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd92-20270101-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

17 筆都 ACCEPT。改回舊寫法，14 處會讓測試變紅；3 處（`1b66463c`、`5a793c3a`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                              | 現在                                                                  | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                 | `229: parseNonNegativeCount(signalMeta?.targetCount)`                 | `e8b29a655e47abe878aeafe53950e49f5ae84b02e5fa9e6c4caab56dee4eaa39` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)`  | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`  | `b658c5da242d1507772be23eef4ae63c7fb3543c35bbcf38ff0b069c2e714a87` |
| `24f162a7` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.pct)`                               | `34: parseFormattedNumber(stock.pct)`                                 | `41f6fad42a5f56f4df477a9c0213ade49b924b22c30c044bfc38383bc7152130` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                  | `230: parseNonNegativeCount(signalMeta?.validCount)`                  | `0ec3f35e56a23cd422cac16b18f09c5bb5f1311c255ec02a5cc95b5c206a28be` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.targetCount)`                       | `39: parseNonNegativeCount(meta?.targetCount)`                        | `31d15855ac09816a7c63167ba0b539e3ef64303ec32734b3dab68384d41a781a` |
| `5c9d448f` | `src/lib/market.js`                                      | `Number(quote.price)`                             | `34: parseFormattedNumber(quote.price)`                               | `0ba9132dd569f3c5ae2344219b03cfdfc590dd55213efb78a66e48b16b29d721` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                  | `422: parseNonNegativeCount(value.finmindDataCount)`                  | `747def109319db02223160e9871de2799edae9ce858eceb72dc5dac60a04bc8b` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.price)`                             | `10: parseFormattedNumber(stock.price)`                               | `4938156ed3314d8126a38c7622ce3e1af5deae6c890a3c87f91d46ee8380c821` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`             | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`             | `1d465953bddb86524150c9d0947c569114d89038fc85b39f205c300c8dd7b441` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.validCount)`                        | `40: parseNonNegativeCount(meta?.validCount)`                         | `3c1674d9a92eb0b132810b8b7b1908cb3bc1ec5410664c0d5d2bc2ee1b589bae` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js`                             | `Number(previousReport?.finmindDataCount)`        | `223: parseNonNegativeCount(previousReport?.finmindDataCount)`        | `8ac9f2051a4c3030e953f90956b817e739a18563056e3bf45af80f6ed9c4febe` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js`                             | `Number(resolvedCurrentReport?.finmindDataCount)` | `222: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)` | `3149c185bc5e55646689a7617437b0c4201f856f0943c95c9792c8aa449c152c` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`                | `47: parseNonNegativeCount(report?.finmindDataCount)`                 | `cd3adbcd8f3dd0eeb59178e438f0f6ddec835b55702a62010cfb212e8692490f` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                 | `149: parseNonNegativeCount(report.finmindDataCount)`                 | `ee98f80a28b0ff6e296de57c797bb0d268e913b8ca5777c4f251522e5fc75e7d` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                 | `35: parseNonNegativeCount(report.finmindDataCount)`                  | `649c3593feac2f55f1652fadad91e6272f52f7904084885e84f9e53112b88088` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`    | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`    | `af75f9dd50a239da94acda35592cce174e7626251f6e99845ac9277e6392e9b9` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                             | `18: parseFormattedNumber(stock.value)`                               | `548b301d4b362bb19ff613f25c66d888c2b148243dafdb1bb7687a9727ae5af9` |

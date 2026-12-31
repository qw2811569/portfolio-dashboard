# 兩台持股同步：22 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`5b816a20706731d48ef23d0b585d072673cf5e2d`
- 為什麼要重看：兩台持股同步改了幾支被這些紀錄引用的檔（清單見 table.json 的 changedSincePrior），簽名失效。22 處的程式本身沒有改，也沒有新增裸 `Number()`。
- 其他紀錄引用的檔沒變到會失效，沿用原本的複審文件。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd91-20261231-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

22 筆都 ACCEPT。改回舊寫法，19 處會讓測試變紅；3 處（`814288d0`、`1b66463c`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                             | 現在                                                                                     | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(payload.version)`                        | `204: parseFormattedNumber(payload.version)`                                             | `07bef52d1cac56c8d2d20b928c60551ed18b103b14928f5910ee912063b2e6ea` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                | `229: parseNonNegativeCount(signalMeta?.targetCount)`                                    | `8c439ba6a8d8362c27ba3de0fc559b36fc51de4171aee39c6fe0e48882915d7e` |
| `20aac556` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`            | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`                                | `8e8cad1f5bc027cd0a11f8c3e3ebdfa51f9a1bc9210b370f313f6b4d9c16143d` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)` | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`                     | `5fe1cdec7424e668e3ffbb11a79fee79515b6375a1add7a1c3532d2c6da2c559` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                           | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)`                          | `13e3e2fd7b004945a7d26b3836ae4ce27c2872455aa959fbb0078c7447792641` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                 | `230: parseNonNegativeCount(signalMeta?.validCount)`                                     | `a89ce2bceeeaf5a001bcf896fb1c27891df66a184f2ae0c52b230861cf089c0e` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`           | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`                               | `64ff7918e98f93db0584f89015705254115bf460977e57c6865080b3f8011cf1` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                 | `422: parseNonNegativeCount(value.finmindDataCount)`                                     | `87c3c78664c83bd49dd3c0fbc77dbc235ced46fdf7600be1a7dda46206180128` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                             | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)`                            | `878dc896c2ac994f7ced552b230316f3f30a9c07bf18ea4a41f8643f9ab1a976` |
| `814288d0` | `src/hooks/useWatchlistActions.js`                       | `Number(comparisonItem.currentPrice)`            | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `a340c3a76a2b793a5bd6973eb3de69c9f8578791bcdda006bdb9fa96d8526a0f` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                              | `11: parseFormattedNumber(stock.qty)`                                                    | `c7b56d60a518ad5fda10f420b70a2034283c8393eb6759ccfc45d9b0283565f3` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`            | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`                                | `1293c5924cbc9c2858c380e2b24e047c672a60694f52f5ebdfd235e52ae3207e` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                          | `646: parseFormattedNumber(portfolio.qty)`                                               | `ed9b7e5647944f27cba7ca4250243258048dfa2e59db083dcf2fc91db55bdbf8` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                   | `1548: parseFormattedNumber(fundamentalDraft.eps)`                                       | `77122d665adf13ee1d49d8ff2adc1a7c66199be654326d13dafd1ff41dc588f5` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                  | `909: parseFormattedNumber(t.qty)`                                                       | `9891c7046f028c9c3e45f65d73100018956f12f20141e3bf1da95b7d5804e679` |
| `d179232d` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                   | `1553: parseFormattedNumber(fundamentalDraft.roe)`                                       | `500645cf841d3f241efd16eedee72f40185c947e182965c54c1ca3090a693191` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])` | `221: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])`                      | `c307c3a6983a52665291672422b9be8ff7be8b3f3ca07e95fc9483c28ef69e73` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`               | `47: parseNonNegativeCount(report?.finmindDataCount)`                                    | `0abb86d2d7162ea7cf08bc9e7161d89dd8b21edb75b90134b0497b8553c944b2` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                | `149: parseNonNegativeCount(report.finmindDataCount)`                                    | `1bc34b097de74dd142d89c1d2f3be3e9b4a2817f8a0c6f8aadd1f84059e614de` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                | `35: parseNonNegativeCount(report.finmindDataCount)`                                     | `810f729bdd1febd56999d78f5742bfb6ad2f3ce679ee371b1ff2b0b539bf543e` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`   | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`                       | `c3930e392bee12350c7160287687c24c3f9f1ab50dd51952d0534a75c8b576ef` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                            | `18: parseFormattedNumber(stock.value)`                                                  | `715181b12bb119de24e16eda7a0406d8d86c6f9d02750574cf357d1071a1f90a` |

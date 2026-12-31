# 兩台持股同步：22 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`1b17f736f992476443aabd66f20de0abf571951d`
- 為什麼要重看：兩台持股同步改了幾支被這些紀錄引用的檔（清單見 table.json 的 changedSincePrior），簽名失效。22 處的程式本身沒有改，也沒有新增裸 `Number()`。
- 其他紀錄引用的檔沒變到會失效，沿用原本的複審文件。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd91-20261231-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

22 筆都 ACCEPT。改回舊寫法，19 處會讓測試變紅；3 處（`814288d0`、`1b66463c`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                             | 現在                                                                                     | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(payload.version)`                        | `204: parseFormattedNumber(payload.version)`                                             | `c57b5fcba9501808de336ef16445552dc2286c95d1e229f2e55eda50f7fe3a34` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                | `229: parseNonNegativeCount(signalMeta?.targetCount)`                                    | `924d52b6c065ba748e0025218200b059e0a6f8bd58ace6f3e19e8aca3f4652f4` |
| `20aac556` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`            | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`                                | `5042fda45cdc5ff9f9816d8b8e4ab85f31a527d0709c122965a009f9413e3248` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)` | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`                     | `3a025fcec3d0a4e009dbf0f68509cd4059982787a004f6ef5e93eb5ce2351e3f` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                           | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)`                          | `996eba68e20246ee2d342b1dda2bccb84ef9ff06ffb822542cbee756ac812819` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                 | `230: parseNonNegativeCount(signalMeta?.validCount)`                                     | `fc9265e3cae5d103c932a057a1114eec943ea974567c6d8b6bb1f06379bb76a0` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`           | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`                               | `f12b7d40d9a4ae617eed12d510cf8fd7f156f711c740fd96ea9d1abc55bdd673` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                 | `422: parseNonNegativeCount(value.finmindDataCount)`                                     | `301075447eb75637242af8f287b98782388dac9de2d417d947b889b53a1643c7` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                             | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)`                            | `16c9edc51a3c855be7fdaaefa80ec413b1b65c386f184342c85804928cab0c86` |
| `814288d0` | `src/hooks/useWatchlistActions.js`                       | `Number(comparisonItem.currentPrice)`            | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `d461ca61f8b273bd29854ce140830da4aa2593a3f65949aeba04a05d0371c347` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                              | `11: parseFormattedNumber(stock.qty)`                                                    | `9121bbc17ae92d3afaaa4d4d93679654cd0070b4f647d7077f6f286275dce6ac` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`            | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`                                | `86784d06e421f2492b03514f0f52ba73958938afe90f9317728709608c1bd5e2` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                          | `646: parseFormattedNumber(portfolio.qty)`                                               | `fa2ba7e6fa8b81a5fa6d64eadc6cd623974771d38a89fe43e70245014dc61be7` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                   | `1548: parseFormattedNumber(fundamentalDraft.eps)`                                       | `7c0a9a394571e394c1a027a47b9a262cd63761a09f1e91163cc5c598f1a9bdad` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                  | `909: parseFormattedNumber(t.qty)`                                                       | `0b3eea0b037f9435d0adb1b3111e405534bf56a0731cdd1f0c69eed10b54cf42` |
| `d179232d` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                   | `1553: parseFormattedNumber(fundamentalDraft.roe)`                                       | `b67f3a008a5dd4024a8a9add2ab5c9b38b565e5e5beaf17ddc0a8f13919294d4` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])` | `221: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])`                      | `e69314fc3735a657c05f7e315c196d4a5aaeb7f13edcfbbef00020a386788bf4` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`               | `47: parseNonNegativeCount(report?.finmindDataCount)`                                    | `0391d4226edd78c6409931c6dbeaab272653a16d7e3590ac2975a2052b324c93` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                | `149: parseNonNegativeCount(report.finmindDataCount)`                                    | `6c20a8e53fa849ec01e255cb7ab72eb1f14602e7707240e034d3c8d3e8bda3a3` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                | `35: parseNonNegativeCount(report.finmindDataCount)`                                     | `e47986884230f044c50f8705c12d4f8dfa7908c4341f1661427c73ed10a73bc3` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`   | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`                       | `873f8902fab9a867f24d7545229fba7dc933539710486aa053f93b9b850f5542` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                            | `18: parseFormattedNumber(stock.value)`                                                  | `f40fd0fd3a41b3d98fe79ddffad2ef38381829c87c1b8a3866501211940345ed` |

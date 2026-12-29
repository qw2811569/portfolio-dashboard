# 第四批 43 筆數字紀錄審查

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：第一輪看 commit `9de3708335faedaaf5cd06084c5e1503c2b1673f`，第二輪看 `c936e6c7d14b729c841abf7106266b2085b52f4c`；舊版：`6e3f9a67ab9fac3b8dac5de9e860d8b9995dcaff`
- 兩支共用讀法另外審：`raw-number-wave4-20261231-helper-review.md`、`raw-number-wave4-20261231-count-helper-review.md`，都是 ACCEPT，指紋沒變
- 方法：逐筆讀新舊程式，從原始碼重算每一筆的檔案指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-wave4-20261231-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）

## 結論

43 筆都 ACCEPT，沒有擋住的：27 筆是上一批的重新確認，16 筆是這批退場。

第一輪之後程式有改（換組合時清掉舊的列印連結、補缺分母的測試），共用證據檔也重做，所以 43 筆的指紋都變了，第二輪全部重算、重簽。除了共用證據檔，只有 7 筆引用的檔案有變：`1b66463c`、`214d5a46`、`3e116ee8`、`e0aa1a9b`、`f9147154`、`f0a788e9`、`8f49d078`。`214d5a46` 的理由照第一輪的意見改寫。

35 處改回舊寫法，31 處會讓測試變紅。另外 4 處看不出差別，審查員逐筆看過，可以接受。手動記成交的數量和價格兩處，證據是在畫面呼叫的地方蓋掉解析結果，沒有改共用讀法的內部；它證明的是送出去的值會不同。

審查員有另外寫理由的 5 筆：

- `814288d0`：`useWatchlistActions.js:39–49` 比較的是已正規化的舊現價。新值無效時清除資料日，新值有效時，舊值缺失的兩種讀法都判為變更。
- `e0aa1a9b`：`DailyReportPanel.jsx:145–157` 只判斷筆數是否大於零。正規化後的未知與真零都不能單獨證明已有基本面資料。
- `1b66463c`：`DailyReportPanel.jsx:223–232` 舊報告升級時，目標檔數缺失不構成有效分母。列印來源另有直接升級路徑，但列印不顯示這個欄位。
- `5a793c3a`：`DailyV3RitualSurface.jsx:39–48` 要求分母大於零。缺失與零都顯示「檔數不明」。此結論限目前正規化後的輸入。
- `214d5a46`：`DailyReadyState.jsx:148–153`。`requestedCodes` 必須保留缺值：`missingCodes` 有效、`requestedCodes` 是 null 或空白時，舊寫法把分母讀成零，會印出沒有依據的完成比例；新寫法顯示「檔數不明」。補了三條缺分母的測試，改回舊寫法共 4 條紅。

其他 38 筆審查員只簽核，沒有另外寫字；每一筆為什麼可以改，寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 動作     | 檔案                                                     | 以前                                              | 現在                                                                                     | 指紋                                                               |
| ---------- | -------- | -------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `02a55623` | 退場     | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(payload.version)`                         | `203: parseFormattedNumber(payload.version)`                                             | `58a4573038341b113667fed54f51d1201d1ee915b3f6aebb4ce2b339ac532f27` |
| `1b66463c` | 退場     | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                 | `229: parseNonNegativeCount(signalMeta?.targetCount)`                                    | `5ae64209d835e042271e5ef51b9a8dc38625ba41525b700ff3276b5b056f2fb9` |
| `20aac556` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`             | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`                                | `076c82973605511f7e63a6872ae26309322579475165f16cd416aa277e0e9d2a` |
| `214d5a46` | 退場     | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)`  | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`                     | `1c5623eec4ecbaf9992b65087c848a644e123d3ddbb1f1d1501652a158311a8b` |
| `214e06eb` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | （已刪除）                                                                               | `dd6a231fd21ebb0151853f65a5d6a53375b0b0c1e7ea8904de6713bb2ec583ae` |
| `21f99653` | 重新確認 | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                            | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(priceRaw)`                          | `7812b6b5aae36cd4397c7be7b7000b97f068e652fd7075e25b50b0ba573e6792` |
| `234644b1` | 退場     | `src/lib/dailyPrintPayload.js`                           | `Number(c.changePct)`                             | `934: toNullableNumber(c?.changePct)`                                                    | `cecd455be98a1db9bf3dd5664f7aa86f39c94af6d2dcb5333774e8213e4a51d2` |
| `24f162a7` | 重新確認 | `src/lib/researchRequestRuntime.js`                      | `Number(stock.pct)`                               | `34: parseFormattedNumber(stock.pct)`                                                    | `c7b4bb2f3f23f8c0c2d4bd51330ec990dae01067bc55450622e9a83706d9a478` |
| `334ea4a3` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | （已刪除）                                                                               | `25aee3c2d4adebf00f72b91f52bab9f404755cdfa63f90e651b5fa5333fc7471` |
| `3e116ee8` | 退場     | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                  | `230: parseNonNegativeCount(signalMeta?.validCount)`                                     | `960b7bbd177d2d918e5bf323612b328108aed3d46cb6059ca1f162f6b6ebb703` |
| `4fbf22fa` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | （已刪除）                                                                               | `055e7f27b79ec3d77c50f9f58b9c37fceb25fc6b63ec6a6bc4a1cb1203f4e2d6` |
| `59d0f04e` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`            | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`                               | `4507ff17a4ca9810d8b5ff188d6196a9261bfda93df693af37fd9c02384315f9` |
| `5a793c3a` | 退場     | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.targetCount)`                       | `39: parseNonNegativeCount(meta?.targetCount)`                                           | `6895e3f24bd1f3831caf09428078bc8d893d0dcfbb9ea6e0ce42a442059ef4ba` |
| `5c9d448f` | 重新確認 | `src/lib/market.js`                                      | `Number(quote.price)`                             | `34: parseFormattedNumber(quote.price)`                                                  | `8f0f69e322dff91561c904152fdcd52d0958958c8af21d22134f2dd492e42f9a` |
| `6f4be37d` | 重新確認 | `src/lib/market.js`                                      | `Number(quote.yesterday)`                         | `35: parseFormattedNumber(quote.yesterday)`                                              | `3c9fe6634ef639049b8fba25b238bd45b62e86e3e6f8a61b17b8c1e9a44606c7` |
| `763781b6` | 退場     | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                  | `422: parseNonNegativeCount(value.finmindDataCount)`                                     | `6188f648bd30a5551e149079b28f96699794ef3adaf2ffe1392f7a34f16df99f` |
| `7cc151a4` | 重新確認 | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                              | `src/lib/tradeParseUtils.js:81: parseFormattedNumber(qtyRaw)`                            | `99fffb705b0514d8038b6043c709f84d1eb9941a74da4f11a3c1b43f0b6abc5f` |
| `805feb1c` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | （已刪除）                                                                               | `79169ba9fe148cc36fb7a66c42cb32a554bfb2a9f4f58c3405ab87589a787eda` |
| `814288d0` | 重新確認 | `src/hooks/useWatchlistActions.js`                       | `Number(comparisonItem.currentPrice)`             | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `f2a817c174d04b3ca00e93b5b6358970ffab4a3f691f4bfc8eb035fe16e4e913` |
| `88d7bba8` | 重新確認 | `src/lib/researchRequestRuntime.js`                      | `Number(stock.price)`                             | `10: parseFormattedNumber(stock.price)`                                                  | `df7313b4c9458c865594210c0e5e440bf836bf41ee3083aaa7e5764a3c33af6a` |
| `8f49d078` | 重新確認 | `src/lib/market.js`                                      | `Number(quote.changePct)`                         | `40: parseFormattedNumber(quote.changePct)`                                              | `473861d8cf922f7bfebff1feca554225d487623f79096f921a24bc4c39013e4e` |
| `924a6da9` | 重新確認 | `src/lib/researchRequestRuntime.js`                      | `Number(stock.pnl)`                               | `28: parseFormattedNumber(stock.pnl)`                                                    | `647e00cff4de00cb7a33aec3bc69673344150a1fe9b8c82a6a3cf8fb89e0dfd7` |
| `98cbd5f4` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | （已刪除）                                                                               | `76ef781580a4949f5c276e5074f3c2f2f55f763d337a21dc399fd2fe52e6cfbf` |
| `a621f6c1` | 重新確認 | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                               | `11: parseFormattedNumber(stock.qty)`                                                    | `4f981581ba566b4c1afdb0bf4c3dc8801b1971ca41e46db678ed15def57f03e6` |
| `a6e5fea7` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`             | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`                                | `ef1d1f5fe3ba9358e6f1c751e3c7abcfb0f35a82191fdbf2a1fe45c5ce222535` |
| `a98cdb3f` | 退場     | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.validCount)`                        | `40: parseNonNegativeCount(meta?.validCount)`                                            | `9fe084d761fc1071025e95f6622146ca30c62eb9694c006e71dc47b785a94d0d` |
| `ac8ce42e` | 退場     | `src/lib/dailyReportDiff.js`                             | `Number(previousReport?.finmindDataCount)`        | `223: parseNonNegativeCount(previousReport?.finmindDataCount)`                           | `537fba113c8686db6dbe76ad62ffe2ba1f1fdc8b54d1f1049f5270a24b438809` |
| `b12ac40b` | 重新確認 | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                           | `646: parseFormattedNumber(portfolio.qty)`                                               | `2874770e6e37dfa91d293b96737fc9190f24bb2a0ed38f1572c714510f19dd33` |
| `b8829c31` | 重新確認 | `src/lib/accuracyGateUi.js`                              | `Number(context.holdingCount)`                    | （已刪除）                                                                               | `61714de6c7bf16d1991aca2ecf25b818beafb3963ab1a348a3bd718a286d7378` |
| `c4a59bb1` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                    | `1548: parseFormattedNumber(fundamentalDraft.eps)`                                       | `c4ec1c56dda92ce811a22c99a7e7a55de6af762ebfb517da8815eb0163721252` |
| `c6435ca8` | 重新確認 | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | （已刪除）                                                                               | `c05b167ae823dbbbbc7da309b87309387ffc2a5ec9b7ed68cc0598167e353e0d` |
| `cd6e5b0c` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                   | `909: parseFormattedNumber(t.qty)`                                                       | `d5cd299ec800b95bb3666e8b17ab937adfae9eec5a9d665843021f40130a8c33` |
| `d179232d` | 重新確認 | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                    | `1553: parseFormattedNumber(fundamentalDraft.roe)`                                       | `43361d4c90229678a88fe15366efc69295d5d600a323f2ec7dd7cb01a4ba70e0` |
| `d3c1ce9a` | 退場     | `src/lib/dailyReportDiff.js`                             | `Number(resolvedCurrentReport?.finmindDataCount)` | `222: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)`                    | `a47b256ba42c9d260b0022bcc0dc04c7700cce9ce2f51394fee1887a722d7812` |
| `d73cf3ff` | 重新確認 | `src/lib/market.js`                                      | `Number(quote.change)`                            | `527: parseFormattedNumber(quote.change)`                                                | `da584bb714818881407f3e609e52d96ed547ad5cc6e1be8d2f618daa28e09455` |
| `d97c8933` | 退場     | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])`  | `220: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])`                      | `6a6e912fe00be4bd4002d96ad5baa37a455146d9503c68ba86832966ad756f4f` |
| `e070fa88` | 退場     | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`                | `47: parseNonNegativeCount(report?.finmindDataCount)`                                    | `81c6f9fa723767e14d98cbcd381284f29533f70357bc1a50501abbf0fe821995` |
| `e0aa1a9b` | 退場     | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                 | `149: parseNonNegativeCount(report.finmindDataCount)`                                    | `34860e43940ccc9b44aabe90dbc79ef9931e3845be0eae91ae8a51c496c81896` |
| `e28afc10` | 退場     | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                 | `35: parseNonNegativeCount(report.finmindDataCount)`                                     | `96622b6b69996730a96d9c04a00ee5f124f3d94115376b36788fedc4a1f3ff96` |
| `e9baf21a` | 退場     | `src/lib/dailyPrintPayload.js`                           | `Number(parsed.expiresAtMs)`                      | （已刪除）                                                                               | `95281dbd674f932eb5b4c427b805832c56e19c92d887570e8cdc8a0eb58502e4` |
| `f0a788e9` | 重新確認 | `src/lib/market.js`                                      | `Number(quote.change)`                            | `39: parseFormattedNumber(quote.change)`                                                 | `f61970fe2f170745bd487cc19f125713ef425b7e70ed2abd062c2bd375676739` |
| `f9147154` | 退場     | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`    | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`                       | `1cf0b045a31d89d51da7d8ba8b73d7757fb6ac2dc12a685c181d323c28ef0637` |
| `fac5ffad` | 重新確認 | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                             | `18: parseFormattedNumber(stock.value)`                                                  | `f4a0a3b8ba69540b78467b954df4b4876f7b1ff8d3e5499372afa3fca8cb4388` |

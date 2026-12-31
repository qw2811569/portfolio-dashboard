# 復原成交：28 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`ece3365a79cabb120ded3e3e62150e547dd41210`
- 為什麼要重看：復原成交改了 9 支被這些紀錄引用的檔，簽名失效。28 處的程式本身沒有改，也沒有新增裸 `Number()`。
- 另外 15 筆引用的檔沒變到會失效，沿用 `raw-number-wave4-20261231-review.md`。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd90-20261231-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

28 筆都 ACCEPT。改回舊寫法，24 處會讓測試變紅；4 處（`814288d0`、`1b66463c`、`e0aa1a9b`、`5a793c3a`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                              | 現在                                                                                     | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(payload.version)`                         | `203: parseFormattedNumber(payload.version)`                                             | `39c8ca22700f2efc082301ae6b17392518916d30110bb497f14e56fefa1caf91` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                 | `229: parseNonNegativeCount(signalMeta?.targetCount)`                                    | `0dba31308b7430325ba0b77f5e0da255192291c8d09cdda6c73e776770e2e7dd` |
| `20aac556` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`             | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`                                | `cfdb756ba5909136ebb6baf0fbd3278d4ae7ce90be9e8a4bb186d338672ea42d` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)`  | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`                     | `9cf866fc7e435b7da72662046b3fd4761f6d951740c8861f0cf5c089dd324451` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                            | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)`                          | `b04fb36891b4054aa73effe6c794757a37ffd3ea1aa9a8148bb522acdf18d3f2` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                  | `230: parseNonNegativeCount(signalMeta?.validCount)`                                     | `6d5875e83ff4e5e30b62a8afa4397f2d8034fcff326a3047e01b9d35a9f1bca6` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`            | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`                               | `7f34840b3be63ff7e439da96792dc35f0e0cd9a1edb42f8ca53ab5845a52fba7` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.targetCount)`                       | `39: parseNonNegativeCount(meta?.targetCount)`                                           | `6dfb7914644a935ce62164ad811b252e62a14b84e47ca6414942e030472bffdf` |
| `5c9d448f` | `src/lib/market.js`                                      | `Number(quote.price)`                             | `34: parseFormattedNumber(quote.price)`                                                  | `ba500a29d5fb77ed9410cf38edc5b4be51293210c33b831e7928d0aa9e0fa841` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                  | `422: parseNonNegativeCount(value.finmindDataCount)`                                     | `63ccbeb180d74676fd44967cdaa08d6d6f5e70e0e8d9633f737a515c6fd5dcea` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                              | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)`                            | `8604819ccfb43e82fcfd5742358d07942e4c7080bb047fa4fa5033ce976d43d0` |
| `814288d0` | `src/hooks/useWatchlistActions.js`                       | `Number(comparisonItem.currentPrice)`             | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `644b48128206195efa88e59ffb826ba7e38aec05711e3e9371e546e296726b58` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.price)`                             | `10: parseFormattedNumber(stock.price)`                                                  | `c16d10c5c8e85e450d26550a3052b68acbb6b106736cb5fc7fc6428efa8da823` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                               | `11: parseFormattedNumber(stock.qty)`                                                    | `408d0578c33f2a8b454be4e9fcc724b43ce5902cb968d81fe28b1d0481f79072` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`             | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`                                | `0f72a404ddffd7c64dd4f28bae9e84b1be8eb05e41f57c7efb11d9fc73d7e072` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.validCount)`                        | `40: parseNonNegativeCount(meta?.validCount)`                                            | `b3c0fa006e8a02fbc6e6f653a4eed8c7da393c52bcca0b88fa16edf266178b94` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js`                             | `Number(previousReport?.finmindDataCount)`        | `223: parseNonNegativeCount(previousReport?.finmindDataCount)`                           | `e9550b46b5ce5a7224bec539e32137f2cef25af15bddaa574851ec41b82ada09` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                           | `646: parseFormattedNumber(portfolio.qty)`                                               | `5ca3c2a66603fd52a5928490e9277b7cc89e175af7f15a86c2728c016f099bea` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                    | `1548: parseFormattedNumber(fundamentalDraft.eps)`                                       | `30786f54c3a29727d8499b719ce635a116ce4baacea91e208553b952f858c016` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                   | `909: parseFormattedNumber(t.qty)`                                                       | `cf529a0db1b14135535c7eac3031688599b00d1d8b74ce7c1448a4f4da504eaa` |
| `d179232d` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                    | `1553: parseFormattedNumber(fundamentalDraft.roe)`                                       | `cd93dc58f9390f7b79500df8ed58579a21b76d51c146e9b6720c6253db949fb1` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js`                             | `Number(resolvedCurrentReport?.finmindDataCount)` | `222: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)`                    | `2f61a084a9e2b0210a9f2b9a0b7bd3caf3fde541f0e742a8405cb4947d4a6e0f` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])`  | `220: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])`                      | `58ce239559d3753908ea611be3017fbd56400f834bf39ea9645999b23ccfa09b` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`                | `47: parseNonNegativeCount(report?.finmindDataCount)`                                    | `639cf0ac6b43fefdfa610f2d079233fb71fd9ece526bc9a4a2bb252a6cdcaf7b` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                 | `149: parseNonNegativeCount(report.finmindDataCount)`                                    | `97a5221fcfc6f13e2d994a286528c87bc87259172bdedb56a0b2bbc491f07165` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                 | `35: parseNonNegativeCount(report.finmindDataCount)`                                     | `2056a243ae01306fd0e5714c431f71990cd1ee1048880b1dbe5d6383dc30a467` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`    | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`                       | `8c1dd6d71c2fd647a8d5751225db78396c5ecc1f8cd0e2fa2ccaa790082fff48` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                             | `18: parseFormattedNumber(stock.value)`                                                  | `51f83524bb76862b113c00bc563167e2601306b242c729eba1628e1c0f2b34fa` |

# #1478 R3 窄審：只收 R2 的 T1／T2，加上 e2e 測試矩陣（Claude Code 跨模型複審）

- Reviewer：Claude Code（Anthropic，claude-opus-5-5）；實作方 Codex（OpenAI）。
- 審查對象：`/home/chenkuichen/app/test.worktrees/wave3-1478`，HEAD＝base `d93db8ac37d397345f4aa78e7684d675205ea8cf`；index tree `9c2f6537eeffb64add94c3df33e6b8c85bc672c5`，worktree＝index（`git diff` 空）。
- 跟 R2 tree `0bc9d7f041a43dfc5b95b076e17961fff77c375a` 的差異實查只有 3 個測試檔：`tests/e2e/finmindDegraded.spec.mjs`、`tests/lib/dataAdapters/finmindClient.quotaFallback.test.js`、`tests/lib/finmindHistory.test.js`。產品 source、config、9 筆 subject 都沒動。
- 範圍：沒有 commit／push／merge／派工，沒有碰 runner／VM／正式／.done／queue-head／.env*／token／P2 data。R2 已驗過的 source 選項沒有重開。**以下結論只限本機 source 與 localhost fixture 證據，不是 CI 或正式驗收。**

## 結論

**ACCEPT，三維 10/10/10。** 9 筆完整清單在 §4。

- correctness **10**：產品 source 跟 R2 bytes 相同（9 筆 manifest 逐檔對 index bytes 0 筆不符，全 worktree 3335 個 tracked 檔前後 sha 相同）。R2 的 correctness 結論沿用，沒有新的反例。
- regression-safety **10**：這輪只改測試。e2e 是擴大不是放寬（§3）；3 個檔 eslint exit 0、prettier 通過。
- coverage **10**：R2 擋下的 T1、T2 兩個反例，我自己重跑後都被新測試殺掉，而且紅燈原因是資料斷言（§1）。

## 1. T1／T2 收尾（我獨立重跑）

腳本：從 `claude-evidence/r2/extra_mut.py` 複製成 `claude-evidence/r3/r3_mut.py`，輸出改到 `claude-evidence/r3/mutants/`，R2 收據沒有覆蓋。另外加了一道保險：還原前先比對檔案是不是還等於我寫入的 mutant bytes，不是就停下不覆蓋（防止跟其他工作者撞檔）。兩次都正常還原。

- 健康基準：兩個測試檔 `52 passed (52)`，exit 0（`claude-evidence/r3/targeted-healthy.log`）。
- **T1 `f1-foreign-rows-poison-cache`：killed。** 紅在 `finmindClient.quotaFallback.test.js:199:59`，`expected ... to deeply equal`，差異是 `PER 20→99`、`stock_id 2330→2454`。也就是外股資料真的被寫進快取時，測試現在看得出來。R2 時同一個 mutant 是 `1 passed | 5 skipped` 存活。修法符合 R2 要求：外股 payload 改用不同 rows（2454／PER 99），後面仍要求讀回原本的 2330／PER 20，而且 fetch 次數不增加（`:199-200`）。
- **T2 `routing-regex-dropped`：killed。** 跑跟 R2 相同的 6 個檔，`1 failed | 295 passed (296)`，紅在 `finmindHistory.test.js:244:34`，`expected true to be false`。R2 時是 `295 passed` 存活。新 case（`:230-246`）是 `source:'finmind'`、`freshness:'live'`、`fallbackReason:'cache-fallback'`，要求 `coreConfirmed === false` 而且 institutional 是 `pending`。因為只把 regex 放寬就變紅，代表這個 case 的 pending 確實是靠「非 twse-／tpex- 原因不能豁免」那條規則，不是碰巧被別的條件擋下。原本 4 個正向 case（twse-／tpex- × live／cached）保留不變。
- R2 列為不阻擋的 `routing-source-dropped`、`routing-exempts-degraded` 沒有變化（source 沒改），仍然不要求。

## 2. 還原與快照

- 跑 mutant 前後：全 worktree 3335 個 tracked 檔 `sha256sum -c` 全部 OK；`git ls-files -s src tests config package.json` digest 前後相同（`42b28af8…`）；`git write-tree` 仍是 `9c2f6537…`；`git diff` 空。
- config 與 3 份 AsOf 收據、`revalidation-subjects.json` 的 sha 在整輪前後不變（`claude-evidence/r3/ratchet-pre.sha`）。

## 3. e2e 修改（主責改的第三個檔）

讀了 R2→R3 的實際 diff：

- 矩陣從 18 格（reason3×history3×width2，375 固定配 `me`、1280 固定配示範乙）變成 36 格（再乘 portfolio2）。每個寬度兩種組合都跑，是超集。
- row locator 拿掉了 `[data-code="2330"]`，因為示範乙壓縮模式本來就不輸出 `data-code`（R2 已驗的 `FinmindFailureRows.jsx:20`）。這不是放寬：`me` 每個面板都另外斷言 `toHaveAttribute('data-code','2330')`；fixture 兩個組合都只持有 2330 一檔，locator 若對到多列，Playwright strict mode 會直接報錯，不會靜默通過。
- 依 `viewModeContract.js`（`INSIDER_LIST` 含 `demoinsider`，`showHoldingsRows` 對 insider-compressed 是 false）：示範乙斷言沒有 `data-code`、沒有 `finmind-history-values`、文字不含 `2330|台積電|外資:|自營商:`；`me` 斷言有 code、known／unknown 有值，**zero 新增斷言值列數量為 0**（R2 沒有這條，是加強）。
- 失敗訊息（含「截至 10/15」或「來源日期未知」）、`dashboard-headline-confidence-chip` 為 0、不含 `前一版|資料更新中|10/17`、`scrollWidth <= innerWidth`，兩個組合都保留。
- 沒有刪掉任何既有斷言。

瀏覽器矩陣：

- 主責的 `browser-r3.log` 是 `36 passed (3.6m)`。`.playwright-artifacts` 裡 36 個資料夾、72 張截圖，時間 22:24–22:28，晚於 spec 修改時間 22:17:47；資料夾名稱（由測試標題決定）跟我這輪跑出來的完全一致，所以確定是本輪的 36 格標題。
- **我自己重跑**（Vite fixture port 3478，`--reporter=list`，輸出到 `claude-evidence/r3/browser-artifacts/`，沒覆蓋主責的截圖或 test-results）：`35 passed, 1 failed (10.4m)`。失敗那格是 `upstream-schema-error/zero/375/me`，原因是 `TimeoutError: page.goto: Timeout 60000ms exceeded`，也就是頁面 60 秒還沒載入完，不是斷言錯。當時機器 load 約 6.9（codebase-memory daemon 吃滿一顆 CPU），每格要 20–40 秒，主責那輪每格約 6 秒。單獨重跑那一格 `1 passed (5.8s)`（`browser-r3-claude-rerun33.log`）。我的瀏覽器跑在我的 mutant 還原之後（mutant 22:33 結束，瀏覽器 22:36 開始），沒有同時改 source。
- 用眼睛看的截圖：`me`／375／known 持倉頁顯示「2330 · 三大法人 / 外資: 12 · 投信: 0 · 自營商: -2 / …截至 10/15…」；示範乙／375／known 持倉頁只顯示「三大法人 / …截至 10/15。本輪未取得資料。」，沒有代碼和數值；示範乙／375／zero 與示範乙／1280／unknown 首頁同樣沒有代碼，失敗訊息和日期狀態都在，首頁沒有信心 chip。

## 4. Ratchet 9 筆（核准清單）

- 3 個測試檔都**不在** 9 筆 subjectManifest，也不在 3 份 AsOf sourceManifest；69 筆 events 裡沒有任何一筆引用它們。
- 重跑 R2 的 `verify-ratchet.mjs`：輸出（`claude-evidence/r3/ratchet-verify.json`）跟 R2 的 `ratchet-verify.json` **整份相同**。前 60 筆跟 base 逐筆相同；新增 9 筆 `priorEvent` 都是 active、`action` 都是 `revalidate`、`cross_model_review` 都是 null；override、oracle、targetRefs／contractRefs／witnessRefs 保留；eventId 公式成立；manifest 每個檔對 index bytes 0 筆不符；閉包重算缺 0 多 0。
- 重跑 `verify-asof.mjs`：跟 R2 相同。3 份都是 470 檔、無重複、0 筆漂移、自身 hash 成立；status 仍是 `UNOBSERVABLE_ON_NULL`、`killed: []`。**3 份都不是 KILLED。**
- 唯讀 `node scripts/check-raw-number-ratchet.mjs --base d93db8ac…`（透過 static-slot）：exit 1，`STALE_BASELINE` 1、`REVIEW_REQUIRED` 9、`UNOBSERVABLE_ON_NULL` 3，628 debt／C=352，跟 R2 類別與數量相同。這是待綁簽字的預期狀態。

核准（本輪新值，與 R2 表逐字相同）：

| censusId | kind | eventId | subjectManifestHash |
|---|---|---|---|
| 9d2aaf63… | migrated-nullable | `68b0166967d7be8c136e9719e3eb795ec08a623be8da6cef9b6e00ccd8ae44db` | `5094b7fa6aaf11acf3d67783cce50b8ffaee1ab8c6669ff7cd6359a7e52982f2` |
| a2586c95… | migrated-nullable | `a36a4ea830d3484ce44d954c9554b472d11818bdc3df10059888b4b02a259df1` | `e7067bc676e38a192bf9d95468f06213d0907bf471b68412a14764e6dd1bdbff` |
| b11eb37e… | migrated-nullable | `34bf5c31eac35f6291480eb2ba9ce990f95ed3e14cd0f562af916acd89ae2b17` | `c68f204309136670e1b0b9fa293bf9521dd6b7cf635f25ea69e187a2bd515d82` |
| 438efe5d… | code-deleted | `c44e382811dacfe45a64bc2d1c6899d1af4710cb9fd4197a58c47778bf0d425d` | `3e07d5165fe536dee58644c2fa0e8d1f44fbafff93664685ac45ace0fcbeca20` |
| 5804c4be… | code-deleted | `9017ebb77c8ae4889d06447f6a4baacaca6399f040e7e766430c9cbb4890a676` | `ea2606eead21ffb6f129e57aaab9d8346da59efa9725433127b4aee9b3937693` |
| 711455cf… | code-deleted | `e09a91367b42ef4159cac82e6952f045423b41ad790bd0a62a70042ec7061362` | `c5c73e4d6d1be4fe2f457982f9a5eeabc41fdb6e7e624f721f2d54ce60aa979d` |
| cf480c27… | code-deleted | `0b2c91421aa7d6c3823532cc4eefaf39f74ff42acaabc0e6aff42d79a373cd29` | `92cba76754f56a93b65471e1fb6c9c5ae4a588d61211077b23c8590051064b2a` |
| d447b928… | code-deleted | `e25662a875cde549f641f0b2b2bf1089380d6d57fe291f0b689bc350527f9db7` | `51aee87be48fa979deb718d2128ad0b91ae430984143d095814a82781ca611f6` |
| fae265ee… | code-deleted | `eb780b5388c34cf024d46dc8fea3cf4294ff507df7f52fe3810abd95142708f0` | `f987dd8c8e1592a2bdc07ffb57281adac84b857f0d09545edf5839d63cbe58c1` |

這份核准只綁上表的 exact subjectManifestHash。任何 manifest 內的檔（含 `package.json`）再變，hash 就會變，核准自動不適用。`cross_model_review` 欄由主責綁定，我沒有代填。

## 5. 結尾

- **done**：讀了 R2 原文與 3 檔實際 diff；2 個測試檔健康 52/52；T1、T2 兩個 mutant 獨立重跑都被資料斷言殺掉並精確還原；e2e diff 逐條核對沒有放寬；瀏覽器 36 格獨立重跑（35 過＋1 格載入逾時，單獨重跑通過）並看了截圖；9 筆 ratchet 與 3 份 AsOf 重算，跟 R2 完全相同；唯讀 ratchet check 類別不變；3 檔 eslint／prettier 通過。
- **changed files**：只有本報告、`.tmp/wave3-1478/claude-r3-approval.json`、`.tmp/wave3-1478/claude-evidence/r3/`。產品、測試、config bytes 沒改；R2 收據沒動。
- **risks**：
  1. 瀏覽器在高負載下會有 `page.goto` 60 秒逾時（我遇到 1/36，重跑通過）。final exact-HEAD 那輪若遇到同樣狀況，先看錯誤是不是 goto 逾時，不要直接當成功能紅燈，也不要把它當綠。
  2. CI、正式、`jcv-compute-valuations` 上線後行為都沒驗；3 份 AsOf 仍是 UNOBSERVABLE，ratchet 只算重新綁定。
  3. 本核准綁的是現在的 bytes；commit 時 prettier hook 若改到 manifest 內任何檔，9 筆 hash 會變，必須重產重審。
- **next best step**：主責用這份 approval 綁 9 筆 → 跑原 raw-number `--update` 與 check → commit 後在 commit 出來的 HEAD 上重跑 static，確認 hash 沒被 hook 改掉 → 開 PR → exact-head 窄審與 final 同 HEAD 瀏覽器 36 格。
- **我反駁 Codex 的地方**：
  1. **R2 收據被覆蓋過。** `claude-evidence/r2/extra/` 裡的 `routing-regex-dropped.log`、`summary.json` 在 22:24:43 被重寫，`f1-foreign-rows-poison-cache.log` 在 22:24:47 被重寫，看起來是直接用我 R2 的腳本、沒改輸出路徑就跑。後來 routing log 與 summary 從 22:23 的備份放回，內容跟 R2 原始一致（log 內 `Start at 22:16:07`）；但 **f1 那份不是原始 bytes**，是用 R2 測試 bytes 重跑出來的（`Start at 22:24:45`，結果同樣是 `1 passed | 5 skipped` 存活）。語意等價、不影響本輪結論（本輪結論只靠我自己的 r3 收據），但請在交接寫明這份是重建的，不要當原始收據引用。
  2. `progress.json` 的 remaining 仍寫「final same-HEAD 18-case」，矩陣已經是 36 格，請改掉，免得 final 驗收只跑一半。
  3. 其餘沒有新異議。T2 的反向 case 沒帶 `error:null, degraded:false`（正向 case 有），兩者都是 falsy、不影響判斷，不要求改。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main d93db8ac37d397345f4aa78e7684d675205ea8cf. Original 60 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

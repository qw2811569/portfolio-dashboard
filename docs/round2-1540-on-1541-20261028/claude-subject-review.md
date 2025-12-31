# Stage1 · Claude exact-subject 審查 · round2-1540-on-1541-20261028

- Reviewer：Anthropic Claude Opus 5.5（model id `claude-opus-5-5[1m]`；ledger 欄位值應寫 `claude-opus-5-5`）
- 審查時間：2026-10-28(Wed)
- 對象：工作樹 `/home/chenkuichen/app/test.worktrees/shepherd-preview-1540-on-1541-20261028`，HEAD＝actual main `5d19c6d3d66b9e615c5f98a56e4a9f7515b98968`，未 commit 的 3 個候選檔
- 範圍：只審 patch 等價性／整合點及 3 筆 exact-subject 綁定（optimistic-merge 契約 5、raw-number 2026-10-16 決策）；不重審 #1184 完整功能

## 結論：3 筆全部 REJECT

分數：correctness 8／regression-safety 9／coverage 9（任一 < 10 不簽）。

ratchet 機械面都對（見下方「已核且通過」），但 3 筆 subject 綁定的 NAV LOCK bytes（`ced1d891…`）**跟原 #1540／#1572 的產品 patch 不等價**：漏了一個 hunk。簽了等於替一份少一段的 LOCK 背書；而補回那段後 NAV hash 會變，這 3 個 subjectManifestHash 也會全部作廢，所以現在不簽。

| eventId | subjectManifestHash | 判定 |
| --- | --- | --- |
| `b6b5663e493d3d3a06e1fd8a284ba9ffe604dc05150388d3d02e10a6a066f258` | `7ff4217fb2b112ad32fa7a3ef1e270a01989d3cd21e7d1f48f0933fd70849178` | REJECT |
| `edb541cbc8d0933f374ec98e4228fb5e62d9a0f0a4e12e6667a36ae2ba56787e` | `9dea5f16e594df93724b996a0e7e7081504f29b5a7aff8218374e9d34c055367` | REJECT |
| `d741d103f75fcd11b8e1293a44a609aa639c21abc5c2f5a486a8712a4f50b50d` | `31cd875c1ed7e01a090fede6cb22af4a64d073521e6782826d595ea68be4c631` | REJECT |

三筆理由相同：manifest 內 `docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md` 的 hash `ced1d891cc636099ecde02ffa16eaf984463cf0512cca057752a4017a76ef1cf` 指向的內容缺原 PR 的 `**Test**` 行修改（F1）。subject 本身的其他欄位無誤。

## F1（阻擋）· 候選 NAV 漏掉原 PR 的 `**Test**` 行 hunk

- 原 root `0425df8c` 第 5 行、#1572 source `ad879d9e` 第 5 行都是：
  `**Test**: \`tests/design-fidelity/nav.test.jsx\`；契約 11 的真輸出驗收延用 \`tests/e2e/weeklyExportLive.spec.mjs\``
  （`original-product.patch` 第 10/13 行、`parent-product.patch` 第 10/13 行都把這行列為 `-`／`+`）
- 候選（index 與工作樹同 bytes）第 6 行仍是 main 原樣：`**Test**: \`tests/design-fidelity/nav.test.jsx\``；`candidate-product.patch` 第 13 行把它當 context，沒有改。
- 原 PR 對 NAV 的 6 處修改（Authority、Last reconciled、Test、intro 欠債段、契約本文、footer）候選只帶了 5 處。`integration-proof.json`／`1540-numbering-proof.json` 只證明本文、intro、footer，沒提 Test 行，所以這處遺漏沒有被揭露。推測是 main 在 Last reconciled 與 Test 之間插了 `#884 reconciliation` 行，整合衝突時這一段取了 main 側。
- 影響：repo 內沒有工具解析 `**Test**:` 行（`git grep` scripts/tests 無命中），所以不會讓任何 gate 變紅；但這是 LOCK 標頭告訴讀者「契約 12 的真輸出驗收在哪支 e2e」的入口，屬靜默的內容遺失，不符「patch 等價」。
- 修法：第 6 行改成
  `**Test**: \`tests/design-fidelity/nav.test.jsx\`；契約 12 的真輸出驗收延用 \`tests/e2e/weeklyExportLive.spec.mjs\``
  （照本次規則 11→12）。改完 NAV hash 會變，3 筆 event 的 subjectManifest 只有 NAV hash 那一列要跟著改，再重算 subjectManifestHash 送 fresh 審查。其餘欄位（resolution／oracle／override／target／witness／fromEvidenceHash）照理不會動，重審可以很快。

## 已核且通過（修 F1 後可沿用為查核方法，不是簽字）

1. **NAV 其餘整合點**（腳本比對 `git show` 各 revision）
   - 契約本文：原 root 本文＝#1572 本文（byte-equal）；候選本文＝原 root 本文把 `契約 11`→`契約 12`、`11a/11b/11c`→`12a/12b/12c` 後 byte-equal，共 5 行不同，全是編號。本文內的 `契約 4／4b／9／9a／9c／10` 引用在 main 都存在，沒被誤改。
   - intro 欠債段、footer、Authority 行：候選＝#1572 對應行做 11→12 後 byte-equal。intro 的兩個引用是 `契約 12`、`契約 12c`。
   - Last reconciled：候選去掉 #1184 那一條後＝main 原行（main 的 19 條都在，含 #881、#1543/#1544、D8）；#1184 那一條＝#1572 對應條做 11→12。
   - main→候選的 diff 只有新增，沒有碰 main 的契約 11（#881）、契約 10 表格的 11a／11b 列、#884 reconciliation 行。全文只剩一處 `### 契約 11`，就是 #881。
   - 小註（不擋）：#1184 條目排在 2026-10-22 條目之後、不是時間序，沿用 #1572 的位置；本文「現況（基準 main `89584ede…`）」是原文照搬，依本輪 byte-equal 要求保留。
2. **ledger**（`config/raw-number-ratchet-dispositions.json`）
   - `version／policyVersion／live／helperEntries／proposals` 跟 main 完全相同；`events` 前 57 筆跟 main 完全相同，只追加 3 筆。
   - 每筆 `priorEvent` 都是該 censusId 在 main 上最後一筆 event（idx 54／55／56）。跟 prior 比只有三處不同：NAV hash `35e01658…`→`ced1d891…`、`reviewRefs` 換成本輪 1540 review 檔、`cross_model_review` 待填（null）。
3. **用 repo 函式重算**（`scripts/lib/raw-number-inventory.mjs` 的 `hash`）
   - 3 個 `hash(subjectManifest)` 都等於上表宣稱值。
   - 3 個 override 的 `findingHash` 都等於 `hash({code:'UNOBSERVABLE_ON_NULL', positions})`。
4. **原生檢查器實跑**：在 scratch 的 `git clone --shared` 副本（actual main＋3 個候選檔原樣複製，hash 已核等於 reanchor-proof）跑 `node scripts/check-raw-number-ratchet.mjs --base 5d19c6d3…`，沒設 CI，所以是 ordinary 模式。
   - 未簽：exit 1。3 個單位只剩 `UNOBSERVABLE_ON_NULL` BLOCKED 與 `REVIEW_REQUIRED` BLOCKED，沒有 `STALE_EVIDENCE`／`SUBJECT_MANIFEST_INCOMPLETE`／oracle 不符。意思是 manifest 新鮮、closed dependencies 齊全、oracle 沒變。
   - 只在 scratch 填入模擬的 cross_model_review 後：exit 0，`REVIEW_ACCEPTED 628 debt; C=352`。3 個單位變 REVIEW_ACCEPTED；6 筆 `DashboardPanel.jsx`（依賴 `src/lib/portfolioUtils.js`）歷史 STALE warning 保留，沒有重簽。
   - 這個模擬只證明機制接得上，不是簽字，也沒有寫回工作樹。
5. **UNOBSERVABLE 理由**：`src/lib/asOfPresentation.js` 的 `parseAsOfMonthDay` 中，span 1763–1789、1806–1832、1847–1873 分別是 `toNullableNumber(match[1..3])`。NULL_ZERO 輸入（null、''、' '、false）在 `String(value || '').trim()` 後是空字串，會在第一個 `return null` 就離開，到不了 capture；capture 本身是 `\d+`，非空。所以 mutant 在 null 類輸入上確實觀察不到，理由成立。actual main 到候選之間，src／tests／scripts／package-lock 沒有變動。

## 界線

- 本報告只回答 patch 等價性與 3 筆 subject 綁定；不代表 #1184 UI／真檔案／瀏覽器已完成，也不關 #1184。UON 仍存在，不宣稱 kill 或 closure。
- 舊 #1572 的 review 與 CI 不轉移。scratch 模擬不是 GitHub CI，也不是 postcommit 原 CLI 收據。
- 因為 REJECT，依 brief 停止：不進入等待 head-ready.json，也不寫 Stage2。沒有改產品檔、ledger 或任何簽字欄。

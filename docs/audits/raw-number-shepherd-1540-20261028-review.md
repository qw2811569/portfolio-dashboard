# Stage1 · Claude exact-subject 審查 · round2-1540-on-1541-20261028-r2（R2）

- Reviewer：Anthropic Claude Opus 5.5（model id `claude-opus-5-5[1m]`；ledger `reviewerModel` 欄位值應寫 `claude-opus-5-5`）
- 審查時間：2026-10-28(Wed)
- 對象：工作樹 `/home/chenkuichen/app/test.worktrees/shepherd-preview-1540-on-1541-20261028`，HEAD＝actual main `5d19c6d3d66b9e615c5f98a56e4a9f7515b98968`（`origin/main` 同值；唯一 parent `008bfed78a5674cd56213841986b9e1da2a512c7`），未 commit 的 3 個候選檔
- 範圍：只審 patch 等價性／整合點及 3 筆 exact-subject 綁定（optimistic-merge 契約 5、raw-number 2026-10-16 決策）；不重審 #1184 完整功能
- 本輪獨立重做，不沿用 R1 簽字；R1 REJECT 原文保留在 `../round2-1540-on-1541-20261028/claude-subject-review.md`，`rejected-candidate/` 仍在

## 結論：3 筆全部 ACCEPT

分數：correctness 10／regression-safety 10／coverage 10。

R1 的 F1（漏 `**Test**` 行）已補回，且照 11→12 規則改號；6 處修改全部到齊並與原 #1540 root、#1572 等價。3 筆 subject 只有 NAV hash 換成 `69c3e314…`，其他欄位不動，hash 用 repo 函式重算一致。

| eventId | subjectManifestHash | 判定 |
| --- | --- | --- |
| `766ad04bcb9a593fa2edd7e1133bf0ebf8a776eb3c12df0524fe95644841e9d3` | `e2d32eddadbde042d51cf033d7af7e6a047bcacaa631a1fb86638eff93eb50dd` | ACCEPT |
| `aa8e61b5190aa7d6c8ac44d6f14642b78d62b8ded111227ed9f2be14ed99035f` | `593b2c68c308f4c32821c1c6d7b1889c17a8c26ef21927969fe0d1c2ec33b16d` | ACCEPT |
| `53321c333151ee26dc17f9b29b2d33f09e095a25b3076eca1f8b5dda135cbff8` | `8d5e94e92c109935724235aff1998bc0a31d1da999fbe6bfc7cbe3f21c379ed3` | ACCEPT |

逐筆理由：

- `766ad04b…`（censusId `9d2aaf63…`，span 1763–1789 `toNullableNumber(match[1])`）：priorEvent `db9cf1cb…` 是該 census 在 main 上最後一筆（idx 54）；與 prior 只差 NAV hash `35e01658…`→`69c3e314…`、`reviewRefs` 換成本輪 1540 review 檔、`cross_model_review` 待填。manifest 每個檔的 hash 等於工作樹實際 bytes；override findingHash `b0a5be72…` 重算相符且與 prior 相同。
- `aa8e61b5…`（censusId `a2586c95…`，span 1806–1832 `toNullableNumber(match[2])`）：priorEvent idx 55，差異同上三處；findingHash `d3495cca…` 重算相符。
- `53321c33…`（censusId `b11eb37e…`，span 1847–1873 `toNullableNumber(match[3])`）：priorEvent idx 56，差異同上三處；findingHash `2478f2f0…` 重算相符。

三筆共同：resolutionHash `b8424726…`、oracleHash、fromEvidenceHash、targetRefs、contractRefs（只有 NAV 一檔）、witnessRefs（`tests/fixtures/header-price-sync/as-of-*.json`）都和 prior 逐字相同。

## 怎麼核的

### 1. NAV 6 處修改到齊（腳本比對 `git show` 各 revision；候選 sha256 `69c3e314…`，index 與工作樹同 bytes）

原 root `0425df8c`（對 base `89584ede`）、#1572 `ad879d9e`（對 base `cfda8837`）各有 6 處邏輯修改；候選對 main 的 6 處逐一對應如下。另外核了 main 在 Authority／Test／footer 三行與原 base 完全相同，所以「把原 PR 的字元級修改套到 main 上」就是候選，不會蓋掉 main 的其他改動。

1. **Authority**：main→候選的字元級修改＝原 root 的修改做 11→12（`與`→`、`，插入 `與桌面更多操作，契約 12`）。
2. **Last reconciled**：main→候選是純插入一條 #1184 條目，內容＝#1572 條目做 11→12；main 原有條目（含 #881 契約 11、#1543/#1544、D8）全部保留。
3. **Test**（R1 漏的那處）：main→候選是純插入 `；契約 12 的真輸出驗收延用 \`tests/e2e/weeklyExportLive.spec.mjs\``，＝原 root／#1572 的插入做 11→12。
4. **intro 欠債段**：候選＝原 root（＝#1572）該段做 11→12，兩處引用是 `契約 12`、`契約 12c`；位置同樣在契約 9 欠債段之後。
5. **契約本文**：原 root 本文＝#1572 本文（byte-equal）；候選本文＝原 root 本文做 11→12 後 byte-equal，差異只有 5 行編號（標題與 12a／12b／12c 小節、12c 引用一處）。本文內其他引用 `契約 3／4／9／9a／9c／10` 在 main 都存在，沒被改；插在 #881 契約 11 之後，編號順序正確。
6. **footer 責任**：字元級修改＝原 root 的修改做 11→12（插入 `手機`、`…由契約 12 負責`）。

保全：

- main→候選的 line opcodes 只有上述 6 處；沒有碰契約 10 表格的 `11a`／`11b` 列與其說明（main 第 318–351 行在候選中逐行不變，只因前面插 2 行而行號 +2）、`#884 reconciliation` 行、#881 的 `### 契約 11`。全文只有一處 `### 契約 11`（#881）、一處 `### 契約 12`（#1184）。
- 其他檔對 NAV 契約 11 的引用（`HOLDINGS-PAGE-DESIGN-LOCK.md` 的「NAV／HEADER 契約 11」）指的是 #881，改號後仍正確；`tests/e2e/weeklyExportLive.spec.mjs`、`watchlistInstrumentType.spec.mjs` 只寫 `#1184`，沒寫契約編號，不受影響。
- 小註（不擋，同 R1）：#1184 的 Last reconciled 條目沿用 #1572 位置（2026-10-22 條目之後），不是嚴格時間序；本文「現況（基準 main `89584ede…`）」是原文照搬，依本輪 byte-equal 要求保留。

### 2. ledger（`config/raw-number-ratchet-dispositions.json`）

- `version／policyVersion／live／helperEntries／proposals` 與 main 深度相等；`events` 前 57 筆與 main 深度相等，只追加 3 筆，都是 `revalidate`／`migrated-nullable`。
- 每筆 `priorEvent` 都是該 censusId 在 main 上最後一筆；manifest 檔案集合與 prior 相同，只有 NAV 一列 hash 變。
- 用 repo 的 `scripts/lib/raw-number-inventory.mjs` `hash` 重算：3 個 `hash(subjectManifest)` 等於上表，也等於 `revalidation-subjects.json` 與 `minimum-subject-scope.json` 的宣稱值（manifest 內容深度相等）。
- 檔案用 `json()` 重序列化後與原 bytes 相同，表示格式沒被手改出差。

### 3. 原生檢查器實跑（隔離副本，不是工作樹）

在 scratch 以 `git clone --shared` 取 actual main，原樣複製 3 個候選檔（`cmp` 相同），未設 `CI`／`GITHUB_ACTIONS`（ordinary 模式），跑 `node scripts/check-raw-number-ratchet.mjs --base 5d19c6d3…`：

- **未簽**：exit 1。3 個 AsOfLabel 單位只剩 `UNOBSERVABLE_ON_NULL` BLOCKED 與 `REVIEW_REQUIRED` BLOCKED；`raw-before-projection.json`（同 actual main）裡那 3 筆 NAV 依賴的 `STALE_EVIDENCE` 已消失。代表 manifest 新鮮、closed dependencies 齊、oracle 沒變；擋住的只剩簽字。
- **只在副本裡模擬填入 3 筆 cross_model_review 後**：exit 0，`REVIEW_ACCEPTED 628 debt; C=352`；3 個單位變 `REVIEW_ACCEPTED`。6 筆 `src/components/overview/DashboardPanel.jsx`（依賴 `src/lib/portfolioUtils.js`）歷史 `STALE_EVIDENCE` warning 保留，與 raw-before 相同，未重簽。
- 這個模擬只證明機制接得上，不是簽字，也沒寫回工作樹。

### 4. UNOBSERVABLE 理由

`src/lib/asOfPresentation.js` 的 `parseAsOfMonthDay`：三個 span 依序是 `toNullableNumber(match[1..3])`。null 類輸入經 `String(value || '').trim()` 變空字串，在 `if (!raw) return null` 就離開，到不了 capture；capture 是 `\d+`，非空。所以這些 mutant 在 null 類輸入上確實觀察不到。main 到候選之間 src／tests／scripts／package-lock 沒變（工作樹只動 3 條路徑）。

## 給主責的提醒（不擋）

- `docs/audits/raw-number-shepherd-1540-20261028-review.md` 目前只有 106 bytes 的 pending 佔位；`validReview` 只要求檔案存在且列在 `reviewRefs`，但依互評規則，commit 前應寫入本報告原文或其完整綁定，再填 `cross_model_review`。
- `cross_model_review.subjectManifestHash` 必須逐筆用上表的值；若之後任何候選 bytes 再變，這 3 個 hash 全部作廢，要重審。

## 界線

- 本報告只回答 patch 等價性與 3 筆 subject 綁定；不代表 #1184 UI／真檔案／瀏覽器已完成，也不關 #1184。UON 仍存在，不宣稱 kill 或 closure。
- 舊 #1572 的 review 與 CI 不轉移。scratch 模擬不是 GitHub CI，也不是 postcommit 原 CLI 收據。
- 沒有改產品檔、ledger 或任何簽字欄；下一步依 brief 等 `head-ready.json` 做 Stage2。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 5d19c6d3d66b9e615c5f98a56e4a9f7515b98968. Original 57 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.

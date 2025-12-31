# D8 與頁首同步狀態整合：窄審 R1（Claude）

## 實作方原文（Codex，照錄不改）

> 固定 base：8284044ef41840cf4d41c2005f76819f5680d546；原 D8 head：bbed3293c0a737dc3a91ccb85dc7a3ab75c5f325。
> 本輪只整合 D8 主槽與 #1543 同步狀態，不宣稱正式部署或行情認證。
> 三筆既有 AsOfLabel migrated-nullable 追加 revalidate，不新增退休、不改 census／既有事件／override／witness。
> contractRefs 中 NAV LOCK 修改造成 subject 過期；本輪重新計算 manifest、resolution 與 oracle，實跑三個 consumer 均 UNOBSERVABLE_ON_NULL，非 M3_KILLED。

（原待簽段「審查原文由 Claude 補於本檔；未得到明確 ACCEPT 前 cross_model_review 保持 null。」由以下審查原文取代。）

## 審核資訊

- 審核方：Claude Code，實際模型 `claude-opus-5-5`（Anthropic 家族）。實作方依 brief 為 Codex（OpenAI 家族）；從檔案本身無法鑑別實作者身分。
- 審核時間：2026-10-25(Sun) 08:21 +0800
- methodology：`static-diff+3way-merge-replay+isolated-signed-sim+narrow-vitest`。工作樹 bytes 實算 hash；三方合併在 scratch 重放；在 scratch 複本填入簽字後跑真 checker（含 `CI=1`）及 4 個反證、2 個界線探測；窄 vitest 經 `static-slot.sh`。E2E 未自跑（brief 禁啟 server）。
- 執行根：`/home/chenkuichen/app/test.worktrees/prefix-1544`；HEAD＝base `8284044ef41840cf4d41c2005f76819f5680d546`（#1543）；20 檔改動已 stage、未 commit。
- source pin：`.tmp/prefix-1544/raw/review-source-manifest.json` 列的 20 檔 sha256 逐檔相符（本檔除外，因為本檔就是我要改寫的那一份）。
- 範圍：整合差異（六個重疊檔為主）、dispositions 最後 3 筆 revalidate 與 override、NAV LOCK 契約 4／4b／10。不審 merge、部署、正式機，也不宣稱 GitHub required checks 已過。

## 結論

**一、三筆 revalidate：ACCEPT（correctness 10／regression-safety 10／coverage 10）**，只對下列三個 subjectManifestHash 有效；override 只限下列精確 findingHash 與 positions。

| censusId                                                           | 本輪 revalidate eventId                                            | priorEvent（#1543 R3 revalidate）                                  | **subjectManifestHash**                                            | UNOBSERVABLE_ON_NULL findingHash                                   | span          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408` | `b7dc8ae622c2bd241e384a764c801bf1fae35540583d7670e3d57f92ff157046` | `65b76cb48e30d40b5d68f2a0f07656be4ebd3eeedc9d41084fe9518dcab392c2` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012` | `fd86eeb73ffe5f03d9f2ba913331940db2cf1dd730ae1bc8fba3c1698768f966` | `e58169033040a63e2bb931a09f2e0bd6229d157d3880131b80cf9069a83fd71d` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc` | `3b31b722c5b58bfb721a01053bacd99b55f3f968bc81547fa137133ddcec8bb4` | `866e5a3ac9fb41c4040790331318a482bb1ed54dffa66ec900ab4d43c8c63bb8` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` |

主責綁 `cross_model_review` 時，三筆各用（`subjectManifestHash` 換成上表該列）：

```json
{
  "reviewerModel": "claude-opus-5-5",
  "implementerModel": "Codex GPT",
  "subjectManifestHash": "<上表該 censusId 的值>",
  "verdict": "ACCEPT",
  "evidenceRef": "docs/reviews/2026-10-25-header-d8-sync-integration.md"
}
```

我在 scratch 複本照這組值填入後跑真 checker，本機與 `CI=1` 兩種模式都是三筆 `REVIEW_ACCEPTED`、exit 0（§1.8）。

**二、整合 PR 本身：REQUEST_CHANGES（correctness 10／regression-safety 10／coverage 9）**。差在 F1：LOCK 新加的「與契約 10 的整合界線」段落宣告了一條跨表面不變式，但合併後的樹上沒有任何測試同時看主槽和同步狀態行。修 F1 只需動 E2E 測試檔，不必動 LOCK；我量過這種改法不會讓上面三筆簽字失效（§1.9 P1）。

| 維度              | 分數 | 依據                                                                                                                                                                        |
| ----------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | 四個程式重疊檔的三方合併重放與工作樹逐 byte 相同；LOCK 只有 Last reconciled 一行文字衝突，解法保留雙方；三筆 subject 用工具 `hash` 與自寫 sha256 各算一次全相符             |
| regression-safety | 10   | 契約 10 兩支測試與 D8 六支測試在合併樹同跑 238/238；ratchet 現況只剩待簽；`今日收盤價` 在 `src` 0 筆；12 檔取 D8 blob 的檔案自 merge-base 起 main 未改                      |
| coverage          | 9    | F1：LOCK:75 宣告「不用主槽可合計推定同步成功」，但含 `header-portfolio-pnl` 的測試檔與含 `header-price-sync-meta` 的測試檔沒有交集，失敗重試的 E2E 只驗主槽、沒驗同步狀態行 |

## 1. 我獨立核過的事

1. **source pin**：`review-source-manifest.json` 20 檔逐檔 sha256 相符。
2. **檔案集合**：merge-base `3645a6792e2541a054fce8e7a80f61318fc156fc`。D8（merge-base→`bbed3293`）18 檔；main（merge-base→`8284044`）41 檔；兩邊重疊恰是六檔：baseline、NAV LOCK、`package.json`、`Header.jsx`、`useAppRuntimeComposer.header.js`、`Header.test.jsx`。整合樹＝D8 18 檔＋dispositions＋本檔，沒有少檔也沒有多檔。其餘 12 檔 main 自 merge-base 起沒動過，所以直接取 D8 blob 不會蓋掉 main 的改動。
3. **三方合併重放**（`git merge-file`，base＝merge-base、ours＝main、theirs＝`bbed3293`）：`package.json`、`Header.jsx`、`useAppRuntimeComposer.header.js`、`Header.test.jsx` 都是無衝突合併，結果與工作樹 diff 0 行，也就是這四檔沒有手改。LOCK 只在 Last reconciled 一行衝突，工作樹解法是保留 main 的 10-22 條目與 D8 的 10-24 條目，再加一條 10-25；此外唯一新增的規範文字是 LOCK:75「與契約 10 的整合界線」。契約 10 整節與 main 逐字相同。baseline 是工具重生（見 6）。
4. **package**：逐 object 查重複 key，0 筆。跟 main 比只有兩個 key 不同：新增 `test:e2e:header-pnl`、`verify:local:build` 尾端多接 `&& npm run test:e2e:header-pnl`；其餘含 main 的 `check:header-price-sync` 全部相同。brief 寫「只加 D8 兩 scripts」，精確說法是**新增 1 個、修改 1 個**，內容沒錯、措辭要改。
5. **dispositions**：`version`／`policyVersion`／`live`（358 筆）／`helperEntries`／`proposals` 與 main 解析後相等；`events` 前 12 筆與 main 解析後相等，後面追加 3 筆，全是 `revalidate`，沒有新的 `retire`。三筆各跟自己的 priorEvent 比，只有這些變了：LOCK hash `31cda3f2…`→`0b9de3cb…`、`resolutionHash` `d2c7d0a4…`→`f30bc11b…`、`eventId`、`priorEvent`、`reviewRefs`、`cross_model_review`（改成 null 待簽）。`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`override`、`oracleHash` 與另外 15 個 subject 檔 hash 都沒變。
6. **runtime closure 沒變**：`git diff --quiet origin/main` 對 `asOfPresentation.js`、`AsOfLabel.jsx`、`numericUtils.js`、`tests/fixtures/header-price-sync/`、`package-lock.json`、`scripts/lib/`、ratchet 工具三檔與 `config/raw-number-c-census.json` 皆相等。baseline 只有四行 `sourceHash` 變（`Header.jsx`、`useAppRuntimeComposer.header.js`、`portfolioHeadlineEnvelope.js`、`priceEnvelope.js`，正好是 D8 改的四個 src 檔），沒有任何 entry 增減，所以沒有新增 raw-number 債。
7. **checker 現況**（本樹、未簽）：只剩三組 `REVIEW_REQUIRED`＋`UNOBSERVABLE_ON_NULL` BLOCKED；沒有 `STALE_EVIDENCE`、`STALE_BASELINE`、`SUBJECT_MANIFEST_INCOMPLETE`。也就是 resolution 與 oracle 已重算到與目前樹一致，缺的只有簽字。
8. **簽字模擬**：scratch 複本（工作樹 rsync＋index 副本，`GIT_DIR` 指向本 worktree、只讀）填入上方三組值，`--base 8284044…` 本機與 `CI=1` 都是三筆 `REVIEW_ACCEPTED`、exit 0。`CI=1` 會重跑 consumer witness，所以這也獨立重現了「三個 consumer 仍是 UNOBSERVABLE_ON_NULL、override 的 findingHash／positions 與 checker 實際產生的 finding 逐字相同」。真工作樹沒被碰：模擬後 dispositions 仍是 `98c6aeb9…`。
9. **反證與界線**（同一 scratch 複本，每次跑完還原）：
   - N1 把 `9d2aaf63` 的 subjectManifestHash 改成 64 個 0 → 該筆 `REVIEW_REQUIRED` BLOCKED，exit 1。
   - N2 把 `a2586c95` 的 reviewerModel 改成 `Codex GPT`（同家族）→ BLOCKED，exit 1。
   - N3 把 `b11eb37e` 的 evidenceRef 指向不存在的檔 → BLOCKED，exit 1。
   - N4 三筆都簽好，但 LOCK 多 1 個換行 → 三筆 `STALE_EVIDENCE` BLOCKED，exit 1。
   - P1 只在 `tests/e2e/headerPnlVisible.spec.mjs` 加一行 → 三筆仍 `REVIEW_ACCEPTED`、exit 0，所以 F1 的修法不會讓簽字失效。
   - P2 只改 `Header.jsx` 一行註解 → 三筆仍 `REVIEW_ACCEPTED`，但 `STALE_BASELINE`，exit 1；N1 的註解修正若要做，必須同 commit 重生 baseline。
10. **窄 vitest**（`TZ=UTC`，經 `static-slot.sh`）：`nav.test.jsx`、`nav-sync-status.test.jsx`、`nav-sync-runtime.test.jsx`、`Header.test.jsx`、`portfolioHeadlineNaturalPaths.test.jsx`、`useAppRuntimeComposer.test.jsx`、`portfolioHeadlineEnvelope.test.js`、`verify-chain-wiring.test.js`：8 檔 238/238 PASS。`git grep -n "今日收盤價" -- src` 0 筆。`check-fidelity-skips.mjs` exit 0。這是本機證據，不代替 exact head 的 required checks。

## 2. 反駁 prompt：舊 runtime 沒變，能不能讓本輪 LOCK 改動免簽？

不能。LOCK 是三筆 event 的 `contractRefs`，也在 subject manifest 裡；契約文字一變，checker 就把證據視為過期，這是設計：runtime 沒變只證明「被測的程式沒變」，不證明「它要滿足的契約沒變」。所以要逐筆重判：這次 LOCK 的改動有沒有改到這三個單元該守的規則。

共同前提：三個 target 都在 `src/lib/asOfPresentation.js` 的 `parseAsOfMonthDay`。它先用 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$` 比對，沒命中就 `return null`；命中時每個 capture 都是非空的純數字字串。所以 `toNullableNumber(match[n])` 永遠拿不到 null、空字串或非數字，NULL_ZERO 變異體（把「沒有值」當 0）在這裡沒有任何輸入能觸發，健康版與變異版輸出相同。這個理由在函式內部成立，跟呼叫端是誰無關。

- `9d2aaf63`（span `[1763,1789]`，`toNullableNumber(match[1])`，年）：capture 固定 4 位數字。這次 LOCK 改的是契約 4／4b 的落地狀態與整合界線，契約 10 規則 1 的日期格式權威（`<AsOfLabel>` 的 `formatAsOfMonthDay`）逐字未動。D8 在 `Header.jsx:383-387` 新增一個 `<AsOfLabel>` 消費端，而且只在 `normalizeTradingDayKey(asOf) === asOf && Boolean(asOf)`（`Header.jsx:304-305`）時傳日期；新消費端只會送更乾淨的輸入，不會讓變異體變得可觀察。ACCEPT。
- `a2586c95`（span `[1806,1832]`，`match[2]`，月）：capture 是 1–2 位或固定 2 位數字，同理。LOCK 對月份顯示的規則沒有改。ACCEPT。
- `b11eb37e`（span `[1847,1873]`，`match[3]`，日）：同理；D8 的 E2E 期望 `截至 10/5`、`截至 10/7` 由同一個 `<AsOfLabel>` 產生，沒有另造日期格式。ACCEPT。

三個 witness fixture 與 `as-of-consumer.mjs` 的 hash 與 #1543 簽過的版本相同；本輪重跑 mutantHash 與 receipt 相同（§1.8 由 checker 在 `CI=1` 下重驗）。我沒有、也不宣稱 `M3_KILLED`。

## 3. 反駁 prompt：只解文字衝突夠不夠？有沒有遺失同步狀態或虛稱同包同日？

只解文字衝突不夠，而這次也不只做了這件事。另外必須處理、且我核過已處理的三件：ratchet 證據因 LOCK bytes 過期要重算並重簽（§1.5–1.8）；baseline 要依新 source 重生（§1.6）；兩邊都改了 `Header.jsx`，文字無衝突不代表語意能共存，所以契約 10 與 D8 的測試要在合併樹一起跑（§1.10）。

- **同步狀態沒有遺失**：`Header.jsx` 是無衝突合併且與工作樹相同；同步狀態行仍讀 `priceSyncStatusLabel`（`Header.jsx:714-723`），沒有改讀主槽的 envelope；契約 10 的兩支測試在合併樹 PASS。
- **沒有虛稱同包同日**：LOCK:75 寫「兩者各依同源 envelope 重驗 coverage」，沒有說主槽與狀態行用同一包、同一天；這與契約 10 規則 1「估值描述目前持倉，兩者的 coverage 不得混用」一致。D8 主槽的 `updateFailure` 文案是「本次價格更新未完成，沿用已確認收盤價」，說的是自己那一包，沒有借用同步結果宣稱新鮮。
- **但這條整合不變式沒有測試**：見 F1。

## 4. Findings

**F1（coverage，擋 merge）**：LOCK:75 新增兩條不變式——(a) 不用主槽可合計推定同步成功；(b) 不用同步失敗抹去仍適用的完整估值。(b) 有 `tests/e2e/headerPnlVisible.spec.mjs:273-283` 驗（失敗重試後主槽仍 `+$10`、仍 `截至 10/5`）。(a) 沒有：`rg -l header-portfolio-pnl tests` 得 `nav.test.jsx`、`headerPnlVisible.spec.mjs`；`rg -l "header-price-sync-(meta|status)" tests` 得 `nav-sync-runtime.test.jsx`、`nav-sync-status.test.jsx`、`Header.test.jsx`、`drawerBackgroundInert.spec.mjs`，兩組沒有交集。所以「主槽有數字時，同步狀態行仍說失敗」這件事在合併樹上沒有任何紅燈守著。程式上兩條線目前各自獨立（狀態行讀 props 的 `priceSyncStatusLabel`），風險低，但 LOCK 寫了就要有 witness。

修法（只動測試檔，不動 LOCK，簽字不受影響）：在 `headerPnlVisible.spec.mjs:283` 之後、`context.close()` 之前，同一個已打開的 `mobileActions` 內斷言 `header-price-sync-meta` 整串符合契約 10 規則 2 的格式 `{狀態} {M/D HH:MM} · {日期段}{後綴}{較新}`。expected 從 LOCK 與 fixture 推，不從實際輸出抄：若 `control.failed = true` 代表整次讀取失敗，expected 為 `/^同步失敗 \d{1,2}\/\d{1,2} \d{2}:\d{2} · 收盤價截至 10\/5 · 資料停在 2 個交易日前$/`；若 fixture 語意其實是 partial，依同表改成 `部分成功` 並在測試旁註明推導。然後做一次 mutation：把 `Header.jsx:722` 的 `priceSyncStatusLabel` 換成 `money !== null ? '已同步' : priceSyncStatusLabel`，新斷言必須紅；還原後綠。紅綠證據由非實作方複核（鐵律 11）。

**N1（不擋，選做）**：`Header.jsx:704-711` 的 B-026 註解寫「The Header currently has no other date/time displays」。D8 主槽現在會印截至日，這句已經不成立。要改的話記得同 commit 重生 baseline（§1.9 P2 量過：只改註解也會 `STALE_BASELINE`）；不改也不影響行為。

**N2（不擋，commit 後必做）**：dispositions 是用 `JSON.stringify(…, null, 2)` 寫的，main 原檔是 prettier 格式，所以 diff 裡那 60 行刪除其實全是排版（例如 `"span": [1763, 1789]` 被展開成多行），解析後與 main 相等。這個檔不在 `.prettierignore`，commit 時 lint-staged 會跑 `prettier --write` 把它改回去；我在 scratch 量過，prettier 之後對 main 是純追加、0 行刪除。這不影響任何 hash（checker 禁止 dispositions 進 subject），但 review-source-manifest 釘的 `98c6aeb9…` 在 commit 後就不會再相符。commit 後要對 HEAD 重跑 ratchet、重新釘 bytes。

**N3（不擋，文字界線）**：契約 10 R3（LOCK:257）說狀態行是「唯一」說出用哪一天收盤價的地方，而 D8 主槽也印截至日。依上下文，那個「唯一」是在講同步區塊裡通知與狀態行的分工，規則 1 也已經區分了估值與同步兩種 coverage，所以我不判它矛盾。要補一句澄清可以，但**任何 LOCK bytes 變動都會讓上面三筆簽字失效**（§1.9 N4），需要重算重簽；建議本 PR 不動，另案處理。

**N4（流程）**：E2E 我沒有自跑。主責的 `raw/e2e.log` 有 12 passed，但 log 裡沒有綁樹的 sha；`raw/unit.log` 的 8 檔 238 tests 與我的窄跑數字一致。兩者都是本機證據，最終以 exact head 的 required checks `completed/success` 為準。

## 5. 簽字界線

- 三筆 ACCEPT 只綁上表三個 subjectManifestHash。16 個 subject 檔任一 byte 改變、resolution map 改變或 policyVersion 改變，簽字就失效，要重算重審。
- F1 只改 E2E 測試檔時簽字仍有效（P1 實測）；改完仍要重跑 ratchet 確認。
- 整合 PR 的 ACCEPT 不在本輪給出；F1 修好、附上紅綠證據後，我再複審一次。

## 交接

- done：核 source pin、檔案集合與三方合併重放；逐筆比對三筆 revalidate 與 prior；scratch 簽字模擬（本機＋`CI=1`）與 4 反證、2 界線探測；窄 vitest 8 檔 238/238；寫本審查原文。
- changed files：只有本檔。scratch 複本在 `/tmp/claude-1001/-home-chenkuichen-app-test/81875e2c-dfa2-44b7-9d50-320b0f587c24/scratchpad/sim/`，真工作樹其他檔未改。
- risks：F1 未補前，「同步失敗但主槽有數」時狀態行被改壞不會有紅燈；commit 後 dispositions bytes 會被 prettier 改寫（N2）；E2E 不是我跑的（N4）。
- next best step：主責依 F1 補 E2E 斷言與 mutation 紅綠，再綁三筆 `cross_model_review`、commit、對 HEAD 重跑 ratchet，送 Claude 複審 R2。
- 我反駁 Codex 的地方：(1) 「Header 保留同步狀態接線」為真，但 LOCK:75 的整合不變式 (a) 沒有 witness，不能算完成；(2) 「package 只加 D8 兩 scripts」應改為「新增 1、修改 1」；(3) dispositions 60 行刪除是排版不是內容，現在釘的 bytes 撐不過 commit hook，收據要在 commit 後重量。

---

# 窄審 R2（Claude）

## R2 審核資訊

- 審核方：Claude Code，實際模型 `claude-opus-5-5`；實作方 Codex。上方 R1 原文與 REQUEST_CHANGES 保留不改。
- 審核時間：2026-10-25(Sun) 09:23 +0800
- 對象：HEAD `a6ca27b744db96bf6d5031c1c6ad8d3d7e4f9d78`（base `8284044ef41840cf4d41c2005f76819f5680d546`），開審時工作樹乾淨。
- methodology：`static-diff+committed-blob-hash+narrow-ratchet(local,CI=1)+direct-witness-rerun+scratch-mutation-vitest`。E2E 沒有自跑（brief 禁啟 server）；E2E 紅綠以主責 raw log 原文與紅燈截圖判讀。
- 範圍：只審 F1 新斷言、mutation 紅綠、commit 後 dispositions、三筆簽字綁定，以及 Codex 對 R1 §1.8 的反駁。不重審 D8 本體，不重跑 R1 的 8 個簽字模擬。

## R2 結論

- **三筆 revalidate 簽字：維持 ACCEPT（10／10／10）**，在 HEAD 上與 R1 表逐字綁定（R2-5）。
- **整合 PR：ACCEPT（correctness 10／regression-safety 10／coverage 10）**，F1 關閉。以上是本機證據；merge 仍要 exact head `a6ca27b7…`（或之後新 head）的 required checks `completed/success`，本輪我沒有讀到、也不宣稱。
- 採納 Codex 對 R1 §1.8 的反駁：R1 那句寫錯，更正見 R2-3。
- 反駁 brief 的「這個 mutation 應只被新斷言殺掉」：不成立，但不影響 F1 關閉，理由見 R2-2。

分數依據：

- correctness 10：expected 由 LOCK 契約 10 規則 2 與 fixture 逐段推得，與 LOCK 第 5 列同型；dispositions 對 base 純追加；三筆 `cross_model_review` 與 R1 表逐字相同；HEAD 上 ratchet 本機與 `CI=1` 都是三筆 `REVIEW_ACCEPTED`、exit 0。
- regression-safety 10：與 R1 釘的 20 檔 sha256 比，只有預期中的 3 檔不同；E2E 對 D8 原檔只多 5 行；健康複本 4 個 Header／同步測試檔 102/102；精準 mutation 下 7 個 Header 相關檔 233 支全綠（R2-2）。
- coverage 10：LOCK:75 不變式 (a) 現在有整串比對的 witness；主責的 mutation 實跑紅在 :286；我另做的精準 mutation 證明既有單元測試看不到「同步失敗＋主槽有數」這個狀態，所以新斷言就是這條不變式的守門測試。

## R2-1 F1 斷言的 expected 從哪來（反駁 prompt：是不是抄實際輸出）

不是抄的。逐段從 LOCK:262-267（契約 10 規則 2）和 fixture 推：

- `{狀態}`＝`同步失敗`：重試前 `control.failed = true`（spec:273），之後 `/api/twse` 回 `msgArray: []`（spec:47），`/api/close-price` 回 `{ status: 'unavailable' }`（spec:48-50）。本次要求的代碼只有 2308，一列有效價格都沒有，對應 LOCK 第 5 列「無有效列，settled failed」。不是 `部分成功`，因為 partial 要有部分代碼取得列，這裡是零列。
- `{M/D HH:MM}`＝`10/7 14:00`：`page.clock.setFixedTime(new Date('2026-10-07T14:00:00+08:00'))`（spec:99）把時鐘固定住，settled 時間只能是臺北 10/7 14:00。
- `{日期段}`＝`收盤價截至 10/5`：前一次成功讀取用 `asOf: '2026-10-05'`（spec:261）的 `officialFixture({ 2308: 110 }, asOf)`，是涵蓋本次要求集合 {2308} 的完整收盤包。
- `{後綴}`＝` · 資料停在 2 個交易日前`：週三 14:00 已過 13:35 盤後門檻，targetSession 是 10/7。10/5 週一、10/6 週二、10/7 週三（我用 `datetime` 核過）；`config/market-calendar/2026-compatibility.json` 的 10 月休市只有 10/9 與 10/26，10/6 照常開市，所以 10/5 到 10/7 落後 2 個交易日。
- `{較新}`：這次失敗沒有任何價格列，省略。

兩個獨立對照：(1) LOCK 第 5 列 `同步失敗 10/13 14:00 · 收盤價截至 10/8 · 資料停在 2 個交易日前` 同型；(2) 同一支測試在 F1 之前就有的主槽斷言 `截至 10/5 · 資料停在 2 個交易日前 收盤`（spec:281-283）由 `<AsOfLabel>` 產生，LOCK 規定狀態行後綴與它共用同一個字串來源，兩邊落後天數一致。

斷言形式：`toHaveText(字串)` 是整串比對，不是 `toContainText`。位置在同一個已打開的 `mobileActions` 抽屜（spec:275），緊接在主槽 `本次價格更新未完成`、`+$10`、`截至 10/5` 三個斷言之後（spec:279-283），所以同一個自然入口同時看兩個表面，這正是 LOCK:75 (a)「不用主槽可合計推定同步成功」需要的 witness。

E2E 檔對 D8 原檔（`bbed3293` 的 blob，sha256 `7808eea3…`，也就是 R1 釘的值）只多 spec:284-288 這 5 行。

## R2-2 mutation 紅綠（反駁 prompt：紅燈是否恰在新斷言）

主責原文我讀了，不只看 exit：

- `f1-red.log`：失敗在 `tests/e2e/headerPnlVisible.spec.mjs:286`，locator 是 `getByTestId('header-mobile-actions-drawer').getByTestId('header-price-sync-meta')`，Expected `同步失敗 10/7 14:00 · 收盤價截至 10/5 · 資料停在 2 個交易日前`，Received `已同步`，call log 有 `9 × locator resolved`。也就是元素找得到、是內容不對，不是逾時找不到；279-283 的主槽斷言都過了才走到 286。紅燈恰在新斷言。
- `f1-red.png` 我用眼睛看過：主槽 `+$10`、`截至 10/5 · 資料停在 2 個交易日前 收盤`、`本次價格更新未完成，沿用已確認收盤價`，同一畫面抽屜「同步狀態」寫 `已同步`，正是 (a) 要擋的矛盾。
- `f1-green.log`／`f1-restored-green.log` 都是 `1 passed`，三份 head 檔都是 `a6ca27b7…`；`prefix-1544-mutation` 現在 HEAD 同值、`git status` 乾淨。

**反駁 brief「這個 mutation 應只被新斷言殺掉」：不成立。** 我把同一份 `f1-mutation.patch` 套到 HEAD 的 scratch 複本（`git archive`），跑 4 個 Header／同步測試檔：健康 102/102；mutant 有 2 支紅，都在 `tests/design-fidelity/nav-sync-runtime.test.jsx`（`natural runtime forwards settled date and actual silent-read loading through every production hop`、`natural silent ritual keeps refreshing false while real price-read loading reaches Header`），Received `已同步`、Expected `已同步 10/11 10:00 · 收盤價截至 10/8`（另一支多 ` · 停在前一交易日`）。原因是這檔走真的 `useAppRuntime`，主槽會有數字（`money !== null`），而這個 mutation 把整串砍成兩個字，所以連成功狀態的整串斷言也會紅。

這也更正我 R1 F1 的取證方法：R1 只用 testid 交集（`header-portfolio-pnl` 與 `header-price-sync-meta`）判斷「沒有測試同時看兩邊」，漏了 `nav-sync-runtime` 這種沒點名主槽、但 runtime 裡主槽其實有數字的測試。

F1 的結論仍然成立。我另做一個只打不變式 (a) 的精準 mutation：

```diff
-    priceSyncStatusLabel
+    money !== null && String(priceSyncStatusLabel).startsWith('同步失敗')
+      ? String(priceSyncStatusLabel).replace('同步失敗', '已同步')
+      : priceSyncStatusLabel
```

R1 跑過的 8 個窄檔在這個 mutant 上：7 個 Header／headline／sync 相關檔 233 支全綠。唯一紅的是 `tests/scripts/verify-chain-wiring.test.js` 5 支，訊息 `fatal: not a git repository`；健康複本跑同一檔也是同樣 5 支紅（scratch 沒有 `.git`），所以是環境造成，跟 mutation 無關。結論：「同步失敗＋主槽有數」這個狀態，既有單元測試完全看不到，只有新 E2E 斷言看得到。

新斷言對精準 mutant 的紅燈我沒有實跑（brief 禁啟 server），這一步是推論：green 證明該狀態下整串等於 expected、開頭是 `同步失敗`，主槽是 `+$10`（money 非 null）；精準 mutant 一定把開頭換成 `已同步`，整串比對一定紅。主責那次實跑的紅燈也已經覆蓋「失敗被說成已同步」這一點。

建議（不擋）：收據或 PR 說明不要寫「只被新斷言殺掉」；若要主張唯一性，附上精準 mutation。

## R2-3 反駁 prompt：R1 §1.8「CI=1 獨立重跑 consumer」——採納 Codex，R1 寫錯

讀 source 確認：

- `scripts/check-raw-number-ratchet.mjs:481-490` 的 if 條件裡有 `verifyWitnessReceipt(...)`（:485）；`scripts/lib/raw-number-witness.mjs:248-256` 要求 `receipt.status === 'M3_KILLED'`。三筆 receipt（`tests/fixtures/header-price-sync/as-of-9d2aaf63.json`、`as-of-a2586c95.json`、`as-of-b11eb37e.json`）都是 `UNOBSERVABLE_ON_NULL`，條件不成立，進不到 :491 的 `env.CI` 分支與 :492 的 `runConsumerWitness`。
- `priorApproved`（:433）要 base 的 active event 與本筆同 eventId；三筆都是本輪新 eventId，base 沒有，所以這條路也不會觸發重跑。
- 結果是 :505 直接推 `UNOBSERVABLE_ON_NULL`，再由 override 的 findingHash／positions 比對接受。所以 `CI=1` PASS 只證明「override 與 checker 產生的 finding 逐字相同、簽字有效」，**不**證明 consumer 被重跑過。

更正 R1：§1.8「`CI=1` 會重跑 consumer witness，所以這也獨立重現了『三個 consumer 仍是 UNOBSERVABLE_ON_NULL…』」這句錯，作廢；§2 末段「本輪重跑 mutantHash 與 receipt 相同（§1.8 由 checker 在 `CI=1` 下重驗）」的括號歸因同樣錯。同句裡「override 的 findingHash／positions 與 checker 實際產生的 finding 逐字相同」那半句仍成立。

替代證據（我自己跑）：先讀過主責的 `direct-witness-readonly.mjs`（只呼叫 `runConsumerWitness`、印到 stdout、不寫 ledger），再經 `static-slot.sh` 在本樹執行，exit 0。三筆都是 `UNOBSERVABLE_ON_NULL`、healthyExit 0、mutantExit 0，mutantHash 依序 `58dddd2d…`、`ff7fae4e…`、`98f1609b…`，與三份 receipt 及主責 `raw/witness-reruns.json` 逐欄相同；跑完工作樹 0 筆變動。

給 Codex 原文的小更正：「不會進 :485 的 runConsumerWitness」——:485 是 `verifyWitnessReceipt`，`runConsumerWitness` 在 :492；實質判斷正確。`witness-reruns.json` 的 `unchangedRuntime` 其實只比 mutantHash，欄名說得比它證明的多，建議改名或註明（不擋）。

## R2-4 commit 後 dispositions 純追加（R1 N2）

- `git diff --numstat HEAD~1 HEAD -- config/raw-number-ratchet-dispositions.json` 得 `342 0`，刪除 0 行。
- 解析後 `version`／`policyVersion`／`live`／`helperEntries`／`proposals` 與 key 順序都與 base 相等；`events` 前 12 筆逐筆相等，後追加 3 筆 `migrated-nullable` revalidate。
- `raw/prettier.log` 顯示 commit hook 改寫過 dispositions（本檔與 E2E 標 `unchanged`），改寫後的版本就是現在這份純追加。N2 關閉。

## R2-5 三筆簽字綁定

- 三筆 `cross_model_review` 五欄與 R1 表逐字相同：`reviewerModel` `claude-opus-5-5`、`implementerModel` `Codex GPT`、`verdict` `ACCEPT`、`evidenceRef` 本檔；`subjectManifestHash` 依序 `65b76cb4…`（`9d2aaf63`）、`e5816903…`（`a2586c95`）、`866e5a3a…`（`b11eb37e`）。
- 對 HEAD blob 逐檔重算：三筆各 16 個 subject 檔的 hash 全部等於 manifest，`hash(subjectManifest)` 等於上述簽字值。
- 本檔不在任何一筆 subject manifest 裡；`validReview`（`scripts/lib/raw-number-state.mjs:370-385`）對 evidenceRef 只要求檔案存在且列在 `reviewRefs`，所以追加這段 R2 不會讓簽字過期。
- HEAD 上 ratchet：`node scripts/check-raw-number-ratchet.mjs`（自動 base `8284044…`）與 `CI=1 node scripts/check-raw-number-ratchet.mjs --base 8284044…` 都印三行 `UNOBSERVABLE_ON_NULL src/components/common/AsOfLabel.jsx REVIEW_ACCEPTED`、總結 `REVIEW_ACCEPTED 637 debt; C=358`，exit 0。我第一次 `CI=1` 沒帶 `--base`，得到 `BASE_REQUIRED` exit 2；這是 CI 模式強制固定 base 的設計，不是缺陷，補上 `--base` 重跑才是上面的結果。
- 與 R1 釘的 20 檔 sha256 比：只有 dispositions、本檔、E2E 三檔不同，都在預期內；`Header.jsx`、LOCK、baseline 等其餘 17 檔逐 byte 相同。

## R2 不擋的備註

- N4 延續：PR 說明的「12 Chromium natural App E2E PASS」來自 F1 之前的 `raw/e2e.log`（08:04）；F1 之後只重跑了被改的那一支（`f1-green.log`，綁 `a6ca27b7…`）。內容沒錯，建議寫明「12 支為 F1 前 bytes；F1 那支已在 a6ca27b 重跑」。最終以 exact head required checks 為準。
- 主責 `raw/static.log` 已跑到鏈尾 `check:launcher-deny-read` 並 PASS；這是主責收據，我沒有自跑全量 static。
- N1（B-026 舊註解）、N3（契約 10「唯一」字樣）照 R1 建議另案，本 PR 不動。

## R2 交接

- done：讀 R1 原文與 Codex 回應；核 F1 expected 推導、紅綠 log 原文與紅燈截圖；scratch 粗／精準 mutation 各一輪 vitest 加健康對照；直接 witness 重跑；ratchet 本機與 `CI=1`；dispositions 純追加與三筆簽字逐檔 hash。
- changed files：只有本檔（追加 R2）。scratch 在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-prefix-1544/d3f3cb68-94c4-43e3-a81a-5150670743bc/scratchpad/`（mutation patch、vitest／ratchet／witness log；healthy／mutant／mutant2 三份複本已刪，可由 `git archive HEAD` 加 patch 重建），真工作樹其他檔未改。
- risks：精準 mutant 的 E2E 紅燈是推論、未實跑；所有綠燈都是本機，不是 required CI。
- next best step：主責 commit 本檔後對新 HEAD 重跑 ratchet（本檔不在 subject，預期仍三筆 `REVIEW_ACCEPTED`），推送後讀回 exact head required checks，再照 queue 規則處理。
- 我反駁的地方：(1) brief「mutation 只被新斷言殺掉」不成立（R2-2）；(2) Codex 行號 :485 應為 :492（R2-3，實質採納）。我自己更正的地方：R1 §1.8／§2 的 `CI=1` 歸因；R1 F1 的 testid 交集取證方法不足（結論經精準 mutation 補證仍成立）。

# #1499 日期 formatter 抽離：raw-number v2 三筆退場窄審

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 審核時間：2026-10-23(Fri) 21:32 +0800
- methodology：`static-diff+actual-witness-readback`（另加隔離目錄的獨立差分重跑，見 §4）
- 範圍：只審 `9d2aaf63`／`a2586c95`／`b11eb37e` 三筆 `migrated-nullable` 退場與它們的 `UNOBSERVABLE_ON_NULL` override。不審 #1499 UI 整體、Header、CI、merge 或部署，也不宣稱它們通過。
- 讀取來源：`.tmp/fix-1499/retirement-packet/`（source、events.json、三份 witness、工具檔）；B0 用 `git show 1b214cd52a1bb317367b9d99073960cf8a130420:src/components/common/AsOfLabel.jsx`；規則用 `docs/decisions/2026-10-16-raw-number-ast-ratchet.md`「退場」「FIX1」「FIX2」。

## 結論

**ACCEPT（10/10/10）**，只對下表的 subjectManifestHash 有效，override 只限 §6 寫出的精確 findingHash／positions。

原因一句話：被退場的三個 `Number(match[i])` 只會收到正規表示式已經篩過的 ASCII 數字字串，所以換成 `toNullableNumber` 前後對每個能走到那一行的輸入，算出來的值都一樣；null／空字串／空白／false 在更前面就 `return null`，根本走不到那一行。mutant 跟健康版在數學上等價，任何測試都殺不死它，所以 `UNOBSERVABLE_ON_NULL` 是真的等價，不是 witness 太弱。

| 維度              | 分數 | 依據                                                                                                                                                                            |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §2 靜態證明：可達輸入下 `toNullableNumber(match[i]) === Number(match[i])`；新加的 null guard 永遠不成立                                                                         |
| regression-safety | 10   | §4 對 11,153 個輸入做 B0／健康版／三個 mutant 差分，0 筆不同；`AsOfLabel` 元件本體與 B0 逐行相同；工具、`numericUtils.js`、`package-lock.json` 與 main `65229a7f2` 逐 byte 相同 |
| coverage          | 10   | 四個 NULL_ZERO 輸入（null、`''`、`' '`、false）都在 witness 裡；三份 receipt 的內部 hash、probe 與我獨立插 probe 重跑的結果一致；manifest 16 檔與工具推導的最低集合相符         |

## 1. producer→consumer

- 唯一 producer：`src/lib/asOfPresentation.js:45-69` 的 `parseAsOfMonthDay`，`:75-78` 的 `formatAsOfMonthDay` 是它唯一的直接包裝。
- `src/components/common/AsOfLabel.jsx:4-10` 只 import 與 re-export，沒有留第二份 parser。`:12-53` 的元件本體跟 B0 `AsOfLabel.jsx:73-114` 逐行相同（`diff` 無輸出）。
- B0 時代的 consumer 都經 `AsOfLabel.jsx` re-export 拿函式，路徑不變：`weeklyExportAdapters.js:8`、`WatchlistFocus.jsx:5`、`CanonicalNewsSurface.jsx:22`、`HoldingsPanel.jsx:8`、`DailyReadyState.jsx:6`（經 `../common`）、`ChipsPanel.jsx:12`、`OverviewPanel.jsx:13`、`DashboardPanel.jsx:30`。re-export 清單包含 `AS_OF_FALLBACK_SUFFIX`，`WatchlistFocus` 與 `weeklyExportAdapters` 的後綴照樣拿得到。
- #1499 新增兩個 consumer 直接 import lib：`src/lib/priceSyncPresentation.js:2`、`src/hooks/useMarketData.js:50`。`priceSyncPresentation.js:33` 只在 `asOf` 為真時呼叫 formatter。`asOf` 是 `priceEnvelope.js:82` 取的原始 `rows[code].asOf`，但只有每檔都通過 `normalizePriceRow` 且 `priceKind === 'close'` 時（`:51`、`:60`、`:84`）才會成為完整包的日期，也就是原始值一定被 `normalizeTradingDayKey`（`datetime.js:101-125`）接受過。那個函式用同樣的 regex 與 trim，又要求 1900 年以後、月 1–12、真實存在的日期，能過它的值都一定被 `parseAsOfMonthDay` 接受，所以不會印出「截至 null」。這兩個檔不在 packet 內，只做 consumer 端的旁證，不是本審核範圍。
- 契約 10（LOCK `:260`）要求後綴與 `<AsOfLabel>` 同一字串來源：head 只有一份 `formatFallbackSuffix`（`asOfPresentation.js:16-20`），`priceSyncPresentation.js:39` 與 `AsOfLabel.jsx:36` 都呼叫它，沒有複製。

## 2. 靜態 diff 與等價證明

B0（`AsOfLabel.jsx:46-62`）到 head（`asOfPresentation.js:45-69`）的 parser 只差兩處：

1. `:54-56` 三個 `Number(match[i])` 換成 `toNullableNumber(match[i])`。
2. `:57-65` 在原本的 `Number.isInteger` 檢查前多加 `year/month/day === null`。

證明：

- `:46-47`：`String(value || '').trim()` 為空就 `return null`。null、undefined、false、0、NaN、`''`、`' '` 全部在這裡結束。
- `:49-52`：只接受 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$`，兩個 regex 都沒有 `u` flag，`\d` 只認 ASCII `0-9`。所有 capture group 都是必填，`match[1..3]` 不可能是 undefined 或空字串。
- 因此能走到 `:54` 的 `match[i]` 一定是 1 到 4 位 ASCII 數字字串。`toNullableNumber`（`numericUtils.js:26-42`）對字串的行為是 trim（這裡不會變）→ 不等於 `''`／`-`／`N/A` → `Number(trimmed)` 有限就回傳。所以 `toNullableNumber(s) === Number(s)`，而且結果一定是非負有限整數。
- `:57-65` 新加的 `=== null` 檢查在可達路徑上永遠為 false，`:66-67` 的範圍與閏年檢查跟 B0 `:59-60` 一字不差。

結論：沒有放寬日期解析（regex 與範圍完全相同），也沒有把缺值變 0（缺值在 `:47`／`:52` 就變 null，B0 與 head 都一樣）。

## 3. targetRefs、census 與 K 帳

- 三筆 `targetRefs` 的 span 用 espree 10.4.0 對 packet `asOfPresentation.js` 重新解析（UTF-16 offset），分別正好是 `toNullableNumber(match[1])` `[1763,1789]`（L54）、`toNullableNumber(match[2])` `[1806,1832]`（L55）、`toNullableNumber(match[3])` `[1847,1873]`（L56）。三個 target 互不重疊，符合 exclusive target。
- 三筆 `fromEvidenceHash` 與 `config/raw-number-c-census.json` 的 `evidenceHash` 相同（`93e07878…`、`672744c8…`、`1b6bf11b…`）；census 的 B0 為 `1b214cd52…`，與 brief 相同；`AsOfLabel.jsx` 在 census 只有這三個 C 單位，全部 owner 為 `parseAsOfMonthDay`。
- helper 解析：`asOfPresentation.js:2` 從 `./numericUtils.js` import `toNullableNumber`，符合 `raw-number-retirement.mjs:190` 的 `migrated-nullable` 條件。
- 對映狀態：檔案搬家，所以三筆都是 `unmapped`，witness 的 `mutantKind` 是 `exclusive-T-revert`（`raw-number-retirement.mjs:785`），strict 帳適用。
- K 轉移：head 的 `asOfPresentation.js` 與 `AsOfLabel.jsx` 沒有任何 `Number(` 呼叫（只剩 `Number.isInteger` 這類明列例外）；`match[i]` 在 head 只出現在 `toNullableNumber(...)` 裡。主責 21:21 的 report（`.tmp/fix-1499/retire-blocked.json`，base `65229a7f2`）給三筆的 conservation 都是 `strict:true r:1 R_H:1 B:1 H:0 B0:1 originHead:0 findings:0`，也就是 `0 <= 1-1` 兩條等式都成立，跟我的靜態結論一致。該 report 對三筆只列 `UNOBSERVABLE_ON_NULL` 與 `REVIEW_REQUIRED`，沒有 `C_RETIREMENT_TRANSFERRED`、`STALE_EVIDENCE`、`SUBJECT_MANIFEST_INCOMPLETE`、`M2_TARGET_REQUIRED`、`EXCLUSIVE_TARGET_REQUIRED`。
- 範圍：target 在 `src/lib`，屬受管 G，沒有搬出 ratchet 掃描範圍。

## 4. witness 讀回與獨立重跑

讀回三份 receipt（packet bytes）：

- `status: UNOBSERVABLE_ON_NULL`、`killed: []`、`healthyExit/mutantExit 0/0`、stderr 皆空；`mutantDiff` 分別把 `[1763,1789]`／`[1806,1832]`／`[1847,1873]` 換回 `Number(match[i])`，`B0Argument` 與 `headArgument` 相同。
- `manifestHash === hash(consumerManifest)`、`sourceManifestHash === hash(sourceManifest)`、`slotId === hash([censusId, slot])` 三份全部成立；receipt 內 `asOfPresentation.js`、`numericUtils.js`、`AsOfLabel.jsx`、`as-of-consumer.mjs` 的 sourceHash 都等於 packet bytes。
- NULL_ZERO 四案的 probe 執行 0 次；REGRESSION 案的 probe 各 1 次但值是 capture（例 `"2026"`），不等於案例 operand，所以 `measured:false`（`raw-number-witness.mjs:89`）。依 FIX1 F3「零次執行保留 UNOBSERVABLE」，結果正確。
- Z1k：`as-of-consumer.mjs` 只 import `parseAsOfMonthDay`，expected 是案例裡手寫的常數，判決由工具的 `classifyWitness` 做，沒有經過任何產品 helper。

獨立重跑（腳本在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1499-20261023/a30521cf-57ce-483b-aaed-35c3bbc38132/scratchpad/compare.mjs` 與 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1499-20261023/a30521cf-57ce-483b-aaed-35c3bbc38132/scratchpad/probe.mjs`）：

- 在隔離目錄放 5 個版本：B0 原函式、packet 健康版、三個只換單一 span 的 mutant。
- witness 的 11 案：5 個版本全部等於手寫 expected。
- 敵對輸入 11,153 筆：null/undefined/false/true/0/NaN/Infinity、數字 `20261008`、陣列與帶 `toString` 的物件、`Date`、`new String`、全形與阿拉伯數字、NBSP、換行、混合分隔符 `2026-10/08`、`1e1`／`0x`／`+1`、`1899`／`1900-02-29`／`2000-02-29`／`2100-02-29`、月 0／13、日 0／31／32，以及 8 個年份 × 月 0–13 × 日 0–32 × 三種格式的全組合（其中 7,696 筆 B0 回非 null）。B0 對健康版、對三個 mutant、`formatAsOfMonthDay` B0 對 head：**0 筆不同**。
- 在三個 target 的 argument 插 probe：NULL_ZERO 四案與 `bad` 執行 0 次；其他 6 案每個 slot 各 1 次，值與 receipt 的 `healthyProbes` 一致。

## 5. 反駁點逐條回覆

- **放寬日期解析？** 沒有。regex、閏年、範圍檢查與 B0 相同（§2），差分 0 筆（§4）。
- **把缺值變 0？** 沒有。缺值在 `asOfPresentation.js:47`／`:52` 就回 null，到不了被改的那一行；就算到得了，`toNullableNumber` 對空字串也回 null，不回 0。
- **不同範圍？** 三筆 target 仍在受管的 `src/lib`；B0 的 consumer 經 re-export 拿到同一個函式；元件本體與 B0 逐行相同。
- **K 轉移？** 沒有。head 在 U 裡對這三個 operand 的 raw K 為 0（§3），工具 report 也是 `H:0 originHead:0`。
- **範圍外的觀察（不影響本判決）**：同一個 diff 把 `formatFallbackSuffix` 的 `Number(fallbackLag)` + `isFinite`（B0 `:18-19`）改成 `toNullableNumber`（head `:17-18`）。這是 D 帳，不在三個 censusId 內。實測唯一的行為差異是陣列（`[3]`）或帶 `valueOf` 的物件：B0 印「資料停在 3 個交易日前」，head 退回「停在前一交易日」。這是收緊不是放寬：prop 型別是 `number | null`，新 producer `computeTradingDayLag`（`market.js:187-195`）只回數字。三個 JSX 呼叫點（`HoldingsGlanceViews.jsx:411`、`HoldingsPanelChunk.jsx:974`、`DailyReadyState.jsx:685`）傳的是 `tradingDayLag ?? null`、`toTraceNumber(...)` 與上層 prop，我沒有逐一追到最上游的型別；就算真的傳進陣列，head 也只會退回較保守的單步後綴，不會印出錯的天數。

## 6. 三筆的 hash 與 override 規格

subjectManifestHash 以工具 `scripts/lib/raw-number-inventory.mjs:44` 的 `hash`（`sha256(JSON.stringify(v, null, 2) + "\n")`）計算，我自己重寫一份與直接 import 工具算，兩者相同。

| censusId                                                           | packet 版 subjectManifestHash                                      | 工作樹版 subjectManifestHash（見下方說明）                         | UNOBSERVABLE_ON_NULL findingHash                                   | span          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `b750e58841e14c4e8ad3da3b6b72c3f3cedf0349857cdaeee9a8f377a97b372f` | `56db74cdff29ac922c07ef2162bce684e917e0503fbe8e5f437b65cde2210f17` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `9e59c934230b62b95a1bf452f893ca64e718fe9d7886f4d8c6168b848fd5f79c` | `cca76cc0fce297dd985991403597fe5e1fd3dce13a23f64fab7670ac499289c8` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `69b0dc32ff0389567ef2d76a20a89e2f459fb15fb673589ca8dc1cd191f18326` | `ee5b9bdb7080edce6be6d97c8c94f0471beac862921592c72115c7872324d05e` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` |

兩欄 subjectManifestHash 為什麼不同：packet 在 21:20 封存後，工作樹的三份 witness JSON 在 21:24 被 prettier 改了排版（`"range": [1763, 1789]` 從多行折成一行），byte hash 跟著變；工作樹 `config/raw-number-ratchet-dispositions.json` 的三筆 event 已重新 pin 成新 bytes。我逐鍵比對過，兩版 witness 的 JSON 解析結果完全相同；其餘 15 檔 hash 兩版相同；工作樹版 16/16 檔與 21:32 當下的 bytes 相符，`prettier --check` 也通過，所以 commit hook 不會再改它。兩組 hash 我都核對過，都在本次 ACCEPT 範圍內；之後任何一檔 bytes 再變，這份審核就不適用，要重審。

manifest 16 檔與 `check-raw-number-ratchet.mjs:507-515` 推導的最低集合相符：9 個工具檔（`TOOL_FILES`）、`package-lock.json`、契約 LOCK、unit 檔 `AsOfLabel.jsx`、target `asOfPresentation.js`、helper `numericUtils.js`、各自的 witness receipt、witness module `as-of-consumer.mjs`。packet 與工作樹的這 16 檔中，9 個工具檔、`numericUtils.js` 與 `package-lock.json` 都跟 main `65229a7f2` 逐 byte 相同，所以這個 PR 沒有改工具來替自己作證。

每筆 override 必須與工具在 `check-raw-number-ratchet.mjs:557-576` 的比對逐字相同，下面以 `9d2aaf63` 為例（其他兩筆只換 span 與 findingHash）：

```json
{
  "code": "UNOBSERVABLE_ON_NULL",
  "findingHash": "b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247",
  "positions": [
    {
      "file": "src/lib/asOfPresentation.js",
      "owner": "parseAsOfMonthDay",
      "span": [1763, 1789],
      "revision": "H",
      "roles": ["UNOBSERVABLE_ON_NULL"]
    }
  ],
  "rationale": "match[1] 只會是 regex 篩過的 ASCII 數字字串；NULL_ZERO 輸入在 asOfPresentation.js:47 先回 null。toNullableNumber 與 Number 在可達輸入上等價，mutant 不可殺。見 docs/reviews/2026-10-23-header-sync-raw-number-review.md"
}
```

findingHash 是 `hash({code, positions})`，跟主責 report 的 finding 物件（`retire-findings.json`，鍵序 `file, owner, span, revision, roles`）一致。

## 7. 讓機器接受的前提（不是缺陷，但缺一就仍是 BLOCKED）

1. `cross_model_review.implementerModel` 必須是非 Anthropic 家族（例如 Codex／GPT）。我從檔案看不出實作者身分；如果這段 source 或 events 是 Claude 寫的，這份審核就不算跨模型，必須換 OpenAI 或 Google 家族的模型重審。
2. `cross_model_review.evidenceRef` 填本檔路徑，並放進同一筆 event 的 `reviewRefs`；`subjectManifestHash` 填上表與實際 commit bytes 相符的那一欄。
3. 三筆 override 的 findingHash 與 positions 照 §6，不得合併成一筆或改順序。
4. `REVIEW_REQUIRED` 不能 override，要靠有效的 `cross_model_review` 消掉。
5. 主責 report 另有一筆 `STALE_BASELINE`（`config/raw-number-ratchet-baseline.json`），那不在本審核範圍，需要另外處理。

## 8. 選做建議（不影響分數）

witness 的 REGRESSION 案沒有斜線分隔、單位數月日、1899 年、月 13、日 32、4 月 31 日、`1900-02-29`。依 M3，REGRESSION 案本來就不能當 kill，加了也改變不了 UNOBSERVABLE 的結果；這些邊界已由 §4 的差分覆蓋。若之後要把它當日期 parser 的回歸樣本，可以補進手寫 cases。

## 未驗證／不宣稱

- 沒跑 `check:raw-number-ratchet` 或 closure（工作樹正在施工，跑出來不可靠）；K 帳數字引用主責 21:21 的 report，並以我的靜態分析交叉核對。
- 沒驗 GitHub CI、瀏覽器、Header UI、契約 10 其他條款、merge 或部署。
- 沒驗實作者模型身分（見 §7.1）。

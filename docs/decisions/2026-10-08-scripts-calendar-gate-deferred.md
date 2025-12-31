# scripts 日期寫法的全樹分類 gate：條文已三方鎖定，本人決定先不做（#25-B）

- **日期**：2026-10-08(Thu)
- **狀態**：Deferred（本人 2026-10-08 選「先不做」）。條文 v4 三方明文簽字：Claude R31、Codex R32、Pi R33（Pi 與 Codex 同模型，跨模型那一方是 Claude）；討論全文 `.tmp/scripts-utc-today-r20/discussion.md` R20–R34（本機，不進 git）。
- **相關**：#25 拆出的 A（五支已知 bug 的修法，PR #1267；它的決策檔隨那支 PR 進版控，**不受本決定影響**）；[2026-06-14-post-close-data-freshness-contract](2026-06-14-post-close-data-freshness-contract.md)。
- **取代**：PR #1254（head `752431a7`）的全樹 gate 與 manifest 三方一致不合併（R21–R25）；關閉該 PR 前依鐵律 17 由 Codex 跨模型確認。

## 1. 這是什麼

#25 的另一半（B）：一支 gate 盤點 `scripts/` 全樹每一處「把時間轉成日期」的寫法，每一處都要有分類（台北日、UTC 日桶、事實日、完整時間……）與 consumer，未審即紅；對明列的語法子集做小型自動反證（例如「現在」被標成事實日就紅）。原版 #1254 想用資料流分析自動證明安全，三輪審查找不完反例（R21 F1–F6），三方改成「有界盤點＋綁原始碼版本的人工審查＋小型語法反證」，條文寫成附錄的 v4。

## 2. 為什麼現在不做

v4 §5：要讓「未審即紅」有意義，審查的「批准」必須是實作者偽造不了的。現況三個 agent 共用同一個 GitHub 帳號與同一台機器的權限，CI 分不出誰批的；GitHub 對這個 private repo 的 rulesets／分支保護 API 都回 403（升級 Pro 或改 public 才查得到），能不能做「不可繞過的合併關卡」也未知。三方的技術推薦是 P4（隔離的非實作者審查服務自動簽章、本人一次性設定與委任），替代是 P2（本人每批自己按）；P1′（agent 互審、不驗身分）與 P3（只警告）都不能叫 B 完成。

本人 2026-10-08 被問（白話版）：「要真的擋住，需要一個 AI 自己沒辦法偽造的核准……你要怎麼處理？（已經修好的 5 個這類 bug 不受影響，照常上線。）」三個選項是先不做／做一次性設定／每次自己按，本人選 **先不做**。

## 3. 這代表什麼（照實說）

- **已知的 5 處**由 A（#1267）修好並有程序外 witness 與 mutation 證據。
- **之後新寫進 `scripts/` 的「拿 UTC 日當今天」不會被自動攔下**，只靠 AI 互審把關。這不是「這類問題已關閉」。A 的決策文件（PR #1267）§4 列的其他同類候選（`audit-data-coverage.mjs`、`generate-gap-report.js` 等）仍未修、未驗。
- 附錄條文保留為之後重啟的起點：本人若改選 P4 或 P2，照 v4 §5 完成設定與驗收後，依 v4 §1–§9 實作，不用重新談判條文。條文內容若要改，要三方對新版重新簽。

## 4. 重啟條件

本人決定建 P4 或 P2 並完成 v4 §5 的設定（隔離入口、不可繞過的合併關卡、writer 管理權限分開）。在那之前不實作、不合併任何 B 的 gate。

## 附錄：鎖定條文 v4（sha256 `e7f27a1c0ff94e217d887cae2ddaa876fd7ab454cdf6a5d8729d9afd41c398bf`，內容照錄：標題降兩級，prettier 只補了表格對齊用的空白與分隔線長度）

### #25-B scope lock v4（草稿；待 Codex、Pi 對同一版 sha256 表態；三方簽同一版才 lock）

- 起草：Claude，2026-10-08。依據：discussion.md R23（Pi 裁決）、R24（Codex）、R25（Claude）、R26（Pi 對 v1 的 M1–M8）、R27（Claude）、**R28（Codex 對 v2 的修句與 P4）**、R29（Claude 回應）、**R30（Pi 對 v3 的 T1／T2）**、R31（Claude）。
- v1（`0797d486…`）、v2（`051cc11e…`）、v3（`3f6f5565…`）**都沒有 lock**。v3 逐字採用 Codex R28 的替換句（§2.2、§2.2-7(d)、§2.3、§3 遮蔽、§4、§5、§6、§7-F4），§5 加入 P4；v4 再逐字採用 Pi R30 的 T1（§8）並依 T2 改寫 §5 的證據段。
- 本文件只鎖**契約與驗收方式**，不含實作。

#### 0. 保證（照 Pi R23 §2 原句）

> 在明列的 tracked scripts、副檔名與偵測語法內，候選都有分類與 consumer；明列子集可自動發現部分矛盾；子集以外沒有自動安全結論，須有綁定原始碼版本的非實作者審查，或受控的另案例外。沒有證明任意 JS 值不是 now，也沒有證明全部 scripts 時區正確。

剩餘風險：人工會看錯；例外仍可能有 bug；跨檔來源可能漏列；完全動態的隱藏 sink（`eval` 字串、`d[method]()` 動態屬性）不保證看見；§5 未決前，「審查」由誰做無法被機器核對。

#### 1. 三件事分開（Pi R23 §4.1；Codex R24 §4）

| 層         | 做什麼                                                                         | 不做什麼                                                       |
| ---------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Discovery  | 依 §2 把候選入列；**不依** `origin.now`／資料流決定入不入列。                  | 不推導任意值來源                                               |
| Auto check | 只對 §3 明列形狀給 `known-now`／`literal-input`／`unknown`；§3 硬拒成立就紅。  | `unknown`／external 不等於非 now；同 statement 無關 now 只提示 |
| Review     | 每個候選要有 §4 receipt＋§5 批准；**未審即紅**（不是警告）。`deferred` 走 §6。 | 自動形狀吻合不等於已審                                         |

資料流分析第一版**退出必跑路徑**；若保留只作非阻擋 diagnostic，其錯、空、失敗都不影響 exit code。parser／讀檔失敗仍紅，不吞成零候選。

#### 2. Discovery（M1）

##### 2.1 範圍

- 檔案：受測 SHA 的 `git ls-files -z -- scripts`。`.js` `.mjs`（ES module）、`.cjs`（CommonJS sloppy）走 typescript parser；`.sh`、`.py` 走 §2.3 文字偵測。
- 明列不掃：`.json`、`.md`（資料與文件）。`scripts/` 出現**任何其他副檔名或無副檔名檔**→ 紅（`unsupported-extension`），直到本表擴充並三方接受；不靜默略過。
- 不在範圍：`api/`、`src/`、`tests/`（各有自己的防線或另案）。

##### 2.2 JS 語法表（每列一個正例 fixture＋一個負例 fixture）

1. ISO／JSON：`.toISOString()`、`.toJSON()` 直接後接 `slice|substring|substr(0, 4|7|10)`、`split('T')[0]`、`split('T').at(0)`。透明括號、跨行、字面計算屬性（`d['toISOString']()`）等價。
2. **任意 receiver** 的 `split('T')[0]`／`split('T').at(0)`：一律入列，不論 receiver 是否已知 Date（Pi M1：`const iso = d.toISOString(); iso.split('T')[0]` 不得漏）。
3. **任意 receiver** 的 `slice|substring|substr(0, 4|7|10)`：receiver 不明就入列（分類可為 `not-a-date`，人工確認）。
4. getter：`get(UTC)?(FullYear|Month|Date|Day)()`；模板字串、`padStart`、月份 `+1` 不使 site 消失。
5. locale／Intl：`toLocaleDateString`、`toLocaleString`、`toLocaleTimeString`、`Intl.DateTimeFormat(...)`（建立本身入列）、`.format(...)`、`.formatToParts(...)`。
6. `Date.UTC(...)`、`new Date(<任何>)` 只在接到 1–5 的鏈上時才算候選。
7. regex：觸發形狀＝(a) 字面 regex 或 `new RegExp(<字串字面>)`，其 source 含 `\d{4}` 後接 `-`／`/`，或含 `\d{2}-\d{2}`；(b) 以 (a) 作參數或 receiver 的 `match`／`matchAll`／`exec`／`test`／`replace`／`replaceAll`／`split`／`search`；(c) 同檔 `const X = <(a)>` 的 X 被 (b) 使用；(d)（R28 原句）對 `match／matchAll／replace／replaceAll／split／search` 看第一個參數；對 `exec／test` 看 receiver。該 regex 位置是識別字，且不能解析到同檔 (a)/(c) 的字面 regex 時，入列為 `regex-unknown`；`exec／test` 不把被比對字串當 regex 位置。字面 regex 與 `new RegExp` 字串先按語法解碼取得 source，再比對 (a) 的有限形狀；每種位置各有固定正反例。

**非日期排除（R28 原句）**：非日期排除只適用於第 2、3 列：receiver 是數字字面或沒有元素、沒有 spread 的空陣列字面 `[]` 才排除；其他字串字面與陣列字面均入列，再由審查者決定是否為 `not-a-date`。不新增任意日期字串解析器；其餘列不套用此排除。（v2 的字串排除會排到 `'10/08/2026'.slice(0, 10)`，與「日期字面不排除」自相衝突；陣列排除會倒退舊 gate `752431a7:scripts/check-script-calendar-contract.mjs:1855–1858` 的 `[...iso].slice(0, 10)`。）

##### 2.3 shell／python／embedded（有界文字偵測，不宣稱完整 parser）

（以下四條為 R28 原句；接受過列成本，不要求完整 shell／Python／embedded JS parser。）

- `.sh`／`.py` 掃原始文字，不以 `#` 截斷行內容；註解或字串中命中也保守入列，可經人工分類 `not-a-date`。先把 backslash＋換行視為空白；偵測不做 shell 展開、import alias 或動態字串求值。
- `.sh` 的 date detector：同一個上述邏輯行內的 word-boundary `date` 與 `-u`、`TZ=… date`，或 `date` 後的 `+FMT`；FMT 日期碼至少保留舊 DAY_SPEC 的有限集合 `%[-_0^#]?[YFmdDxjaAuwbBeGVUhCgy]`，並含 `%y`（依據 `752431a7:scripts/check-script-calendar-contract.mjs:1916–1922`）。這是文字命中，不宣稱已證明 date 指令會執行。
- `.py` 與 `.sh` 內嵌 Python：`strftime`、`datetime.now／utcnow／today`、`date.today`、`time.strftime／localtime／gmtime`，方法名、點與左括號間允許空白及換行；`isoformat()` 後接 `[:10]／[0:10]` 的空白變形同列。對這些固定詞形以外的 alias 不作偵測保證。
- `.sh` 的 embedded JS detector 不判斷是否位於 `node -e` 或 heredoc，保守掃全部原始文字中的有限方法名 token：`toISOString`、`toJSON`、`slice`、`substring`、`substr`、`split`、`get(UTC)?(FullYear|Month|Date|Day)`、`toLocaleDateString／toLocaleString／toLocaleTimeString`、`DateTimeFormat`、`format`、`formatToParts`。點呼叫與引號字面計算屬性都命中；不要求完整鏈在同一行、不推 now。固定 fixture 至少有 `node -e`、quoted／unquoted heredoc、跨行、字面計算屬性、含 `#` 的字串／regex、純註解及非日期切片；純註解與非日期切片是入列後人工 `not-a-date` 的綠對照。
- 完整 timestamp（含時分秒的格式）與日桶分開分類；都入列。

##### 2.4 明列排除（三方接受才算）

`eval`／`new Function` 字串內部、完全動態屬性名、跨檔 helper 的內部**沿 caller 展開**。helper 檔本身若在 §2.1 範圍內，其內部日期 sink 照常入列；caller 的 receipt 仍須人工宣告依賴（§4 `deps`）。

##### 2.5 遷移

`752431a7` 的 `config/script-calendar-candidates.json` 181 個候選逐筆對照到新清單；允許有對照的拆分／合併；刪除須證明來源已移除或符合 §2.2 排除／§2.4，由非實作者審查。新增保守候選給理由，總數不必等於 181。對照收據是 M7 必交。

#### 3. Auto check 表（M2）

| 形狀（有效 API 例）                                                                                                                                                                    | 結果            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Date 方法的 receiver 直接是 `new Date()`（無參數）或 `new Date(Date.now())`：`new Date().toISOString().slice(0, 10)`、`new Date().getUTCDate()`、`new Date().toLocaleDateString(l, o)` | `known-now`     |
| Intl 的 format 直接鏈：`new Intl.DateTimeFormat(l, o).format()`（無參數）、`.format(Date.now())`、`.format(new Date())`，`formatToParts` 同                                            | `known-now`     |
| Date 方法 receiver 是 `new Date(<字串字面>)` 或 `new Date(Date.UTC(<全字面>))`；字串字面直接作 §2.2-2/3 receiver                                                                       | `literal-input` |
| 其他（變數、參數、跨檔、alias、`globalThis.Date`）                                                                                                                                     | `unknown`       |

**時區**（只看直接字面 options）：`toLocale*String(l, OPTIONS)` 的第二參數、`new Intl.DateTimeFormat(l, OPTIONS)` 的第二參數；`format`／`formatToParts` 本身不帶時區，只從同一直接鏈的 constructor 取得。OPTIONS 是物件字面、無 spread、無計算 key、無重複 key、`timeZone` 是字串字面 → `'Asia/Taipei'` 為台北、`'UTC'` 為 UTC、其他字面為「其他時區」（只走人工）。**缺 options、缺 `timeZone`、spread、重複 key、非字面值 → 時區 unknown**，不推成台北也不推成 UTC。UTC getter／ISO 切片 → UTC。本機 getter（`getFullYear` 等）→ 主機時區，不推斷。

**硬拒（只對 `known-now`，所有路徑共同適用）**：

1. `known-now` 被分類為 `source-fact-day` 或 `date-only-arithmetic` → 紅（Intl／locale 路徑同樣適用）。
2. `known-now`＋UTC 被分類為 `taipei-day`／`taipei-day-indirect` → 紅。
3. `known-now`＋台北被分類為 `utc-day-bucket` → 紅。

`literal-input` 不自動核准任何分類。合法 UTC 日桶經有效審查可綠；不禁用 now 或 UTC getter。

**遮蔽（R28 原句）**：只要 AST 在該檔任一位置找到名為 `Date`／`Intl` 的 binding 宣告，包括變數／解構、參數、catch binding、import、函式或 class，該檔相應 Date／Intl auto 形狀全部降為 `unknown`；不判斷該宣告對各 site 是否真的可見。物件 property key 不當 binding。`globalThis.Date` 仍 unknown。每列 auto 形狀與每種 unknown 對照（缺 options、spread、重複 key、遮蔽）各一個固定 fixture。

#### 4. Review receipt（M3）

每個候選一筆：

```json
{
  "key": "<file>#<occurrence-locator>",
  "file": "scripts/x.mjs",
  "fileSha256": "<候選所在檔完整 bytes 的 sha256>",
  "analysis": "known-now|literal-input|unknown",
  "category": "taipei-day|taipei-day-indirect|utc-day-bucket|date-only-arithmetic|full-instant|source-fact-day|not-a-date|deferred",
  "consumer": "<值流到哪：檔案路徑或具名輸出面>",
  "reason": "<來源與時區理由>",
  "deps": [{ "path": "api/_lib/y.js", "sha256": "…" }],
  "deferred": null,
  "decisionDigest": "<見下>",
  "approval": "<見 §5；不進 digest>"
}
```

- **批准 payload**＝`key, file, fileSha256, analysis, category, consumer, reason, deps, deferred`（`deferred` 結構見 §6）。規範化（R28 原句）：payload 各層物件的 key 遞迴排序，再序列化為無空白 UTF-8 JSON；`deps` 先依 path 排序且拒絕重複 path；不得省略必填欄位，`deferred` 明確為 `null` 或 §6 物件。`approval` 與 `decisionDigest` 不進 payload。`decisionDigest`＝該字串的 sha256。
- 必填驗證：`category` 屬列舉；`consumer`、`reason` 非空白；`deps` 每筆 path 存在、sha256 相符。
- `analysis`（R28 原句）：僅為已鎖定語意的 `known-now／literal-input／unknown` enum，必須等於當前工具按本契約所得的值。值改變即重算 payload 並取得新批准；只有工具版本改變、enum 語意與全部 payload 未變時，不另要求重批。當前 §3 硬拒每次重算，不受歷史批准豁免；若 enum 語意或分類政策改變，先修訂並重鎖契約，再決定相關批准的遷移。
- 失效（任一成立就紅）：`fileSha256` 不等於現值；deps 不符；`decisionDigest` 重算不符；**重算吻合但沒有涵蓋該 digest 的有效批准**（Pi M3：自洽不等於已批准；刷新 hash 就要新批准）；receipt 缺失、重複、孤兒；讀檔或解析失敗。
- 不再有 `reviewMode`（v1 的 `auto-literal` 名稱暗示免審；Pi M3）。**所有候選都要批准**，`analysis` 只是給審查者看的輸入。

#### 5. 批准（M4）——技術推薦已收斂到 P4；要不要建由本人決定

**證據分層**（Pi R30 T2 原句為底，第三個 endpoint 改附 Claude 的收據）：依 v2 與討論中的既有環境描述，三個 agent 共用 GitHub 帳號 qw2811569、同機同 UID；這不是由 collaborators 列表單獨推出。R28 記錄 2026-10-08(Thu) 的唯讀 GitHub 查詢：repo 為 private，當時 gh 憑證有 admin 權限，collaborators 只回傳 qw2811569；4 個 Environments 的 protection_rules 均空；rulesets 與 branches/main/protection 回 HTTP 403 及 upgrade 訊息。`rules/branches/main` 是 Claude R31 另行唯讀查詢（收據 `.tmp/scripts-utc-today-r20/r31-gh-protection-receipt.json`，同時重查前兩個 endpoint），三個都回同樣的 403；它不是 R28 收據。403 表示查不到保護設定，不能證明保護不存在、有效或失效，也不能由 repo `updated_at` 推定轉 private 的時間。在共用憑證及管理面仍可由實作者控制、且未提供外部隔離入口證據的現行前提下，不能宣稱已能機器驗證非實作者批准或強制合併關卡。

**共同必要條文（R28 原句）**：

> 可信批准不只驗 approval 身分或字串；取得批准的入口、批准 payload、有效性／撤銷及最終 exact-head 合併關卡均須可核對，且實作者不能修改其信任錨、審查政策或繞過檢查。若 writer 憑證仍能更改或解除這些控制，不宣稱防偽造的 B 已完成。P4 可用受控、隔離的非實作者 reviewer 簽章替代逐批人類批准；其部署／權限與相應驗收契約另經本人授權。

選項（擋得住／擋不住／代價）：

- **P4｜隔離的非實作者 reviewer 自動審查並簽章（三方技術推薦：Codex R28 提出、Claude R29 同意、Pi R30 接受）**：一個實作者碰不到的審查服務（例如本人 Mac 上，**未驗證本人 Mac 已有此能力**）自己從 GitHub 取 exact head 的 source 與 payload，交非實作模型實審（Codex 實作交 Claude Code 審、Claude 實作交 Codex 審；Pi 不擔此職），對批次 digest 簽章；可信關卡自己重算 digest、驗簽、驗覆蓋，用獨立 GitHub App 對 exact head 出 check。簽章 envelope 綁 repo、PR、reviewed head、有序 digest 清單、reviewer／policy revision、原文 hash、唯一批准 id 與撤銷狀態。
  - 擋得住：writer 自寫 reviewer 名字或批准文字、改 payload 沿用舊批准、換 PR／repo／head 偷渡、任意 PR 改 allowlist、重放已撤銷批准、偽造同名 check。
  - 擋不住：reviewer 看錯、依賴漏列、有限 discovery 外的 sink、審查 prompt injection（可能產生「有效但錯誤」的批准，不一定是偽簽）、可信服務或本人控制面失陷。
  - **與 P2 的差異（Pi R30）**：P4 是本人一次**委任**批准權給隔離 reviewer，之後不再逐批保留最後授權／否決；防 writer 偽造在隔離成立時與 P2 同級，但不是同一個人類授權保證，也未證明本人的持續維護成本較低。
  - 本人一次性設定：reviewer 運行位置與隔離私鑰；writer 與 reviewer／驗證 App 分開的最低權限；**撤銷實作者環境現有的共用 admin 憑證**；信任名單更新入口；真正擋合併的關卡——依上面 403，private repo 可能需要 GitHub Pro 或改 public，這是本人的成本／方案決定。之後只有政策變更、撤銷、故障或審查分歧才需本人。
- **P2｜本人用隔離身分逐批批准**：同 P4 的關卡要求，但批准由本人按（或用只有本人有的 key 手簽）。防偽造同 P4；P2 給的是授權不是技術正確性——Pi R26 原意是「非實作者審內容＋隔離授權者核准」，不是本人看懂分類（Codex R28 §3(1)）。代價：每批都要本人操作。
- **P1′｜agent 交叉審查、明文標示非身分驗證（R28 原句）**：在既有批准原文與其中的 digest 清單未被重寫時，內容變更會使舊批准不適用；但批准原文可被作者重寫，CI 不能驗其真的來自非實作者，故無對抗作者偽造的保證，也不能稱 B 完成。若本人選它，須另名另契約並改寫 §8 驗收（不能同時承諾「偽造 approval 全紅」）。
- **P3｜停在 Discovery＋Auto check（未審只警告）**：不履行「未審即紅」，是另一案，不能填進 B 的簽字欄。

**本人未決定並完成 P4 或 P2 的設定前，B 不實作、不合併；A（PR #1267）不受影響。** 本人若兩種隔離都不建，B 維持未完成，是否另做 P1′／P3 由本人改目標。

#### 6. deferred 治理（M5）

`deferred` 物件（進 payload）：`{ baselineId|null, originalCategory, contradiction|null, scope, owner, issue }`。

- **baseline（以下四條為 R28 原句）**：baseline 成員固定來自 752431a7 的 40 個 deferred 舊 key，逐筆保存舊 file／fingerprint、當時完整 fileSha256 與原 followup。首次遷移由非實作者核對並補建 originalCategory、contradiction 與 scope，綁定目前 candidate key／完整 fileSha256／deps 取得 §5 批准；補建的判斷不能標成歷史資料原已有的事實。舊 followup 原文保留；新建或實質修改例外須具名 owner 及 GitHub issue。
- baseline 檔的變更需批准，但不能增添不屬於該 40 筆的舊身分。批准必須涵蓋 baseline 項目的成員／對照／原矛盾與範圍；可把 baseline 項目內容 digest 納入 deferred payload，或以已批准且 hash 相符的 baseline 檔列入 deps，不只驗 baselineId 字串。
- 工具每次照 §3 計算當前硬拒，以 originalCategory 評估 deferred，不能用作者填 contradiction=null 覆蓋已算出的硬拒。原則上矛盾紅；只有有效 baseline 批准涵蓋的原矛盾、同一候選與同一例外範圍可承接為綠，仍列 deferred-with-contradiction。新 deferred 的已確認矛盾，以及超出 baseline 原授權的額外矛盾／範圍，一律紅，普通新批准也不能解除。
- bytes／deps／分類／例外內容變動先使舊批准失效；經新審查、新批准確認仍為同一歷史例外、同一矛盾與範圍後，可以續接 baselineId。不得複用舊 hash 或藉搬移／改來源擴大例外；不要求舊檔永遠不能改，也不要求修完全部 40 處。
- **新增、修改、轉入、轉出** deferred：都要 §5 批准，必填 `owner`、`issue`（GitHub issue 編號）、`originalCategory`、`scope`。
- `needs-review` 不是 deferred。CLI 分開印：自動檢查、已批准、未審、deferred（其中有矛盾者另列）數；不只印 OK。

#### 7. F1–F6 測試矩陣（M6）

每項三欄：入列／未審紅／正確人工決定後綠（錯誤用途仍拒）。

| finding                                | 處置                                | 固定 witness（含綠對照）                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F1 參數寫入承接到 body 同名 var        | 不建拷貝時點模型；日期 getter 入列  | 原例入列、未審紅；分類為 `source-fact-day` 時審查拒（真 now 不能當事實日）；正確 consumer 審後綠；**外層歷史讀取**綠對照                                                                                                                                                                   |
| F2 catch 解構 default                  | 日期候選與 default 所在 source 必審 | 未審紅；now fallback 標事實日被拒；**歷史 default**（字面日期 default）審後綠                                                                                                                                                                                                              |
| F3 同步 static block throw             | 不做 exception effect               | 入列、未審紅；**未執行 method** 綠對照                                                                                                                                                                                                                                                     |
| F4 `Function` 括號／alias              | 動態程式碼不自動安全                | （R28 原句）括號版與無括號版的可見 Date／Intl 子集結果相同；`Function` 結果在字串外被可見日期 getter／formatter／切片使用時，該候選走人工；只有 `Function` 字串內存在、字串外無可見日期 sink 的情況仍屬 §2.4 排除，不承諾另產候選。**local shadow** 降 unknown，經有效審查的歷史輸入可綠。 |
| F5 callback missing／undefined default | 五類 host 都入列、未審紅            | global、import、receiver、同檔 HOF、非 Promise `new` 各至少一個 missing 與一個 `undefined` witness；整體 default 與欄位 default 全矩陣至少各一次；不得只做 setTimeout                                                                                                                      |
| F6 catch 參數截住 var initializer      | 不建寫入目標模型                    | catch 內與外層讀取都入列；合法已審不被舊提示誤紅                                                                                                                                                                                                                                           |

「unsupported 被標成 auto-safe」是 blocker。

#### 8. 驗收收據（M7）

實作交付（可信 B，即 P4 或 P2）必附：（Pi R30 T1 原句）每條新硬規則至少一顆有效 mutation，由非實作者重驗：原版對預寫 oracle 為綠；削弱該規則的 mutation 令相應測試變紅，且不是解析、安裝或環境啟動失敗冒充殺死；還原後重新驗綠並核對原始 source hash，附 mutation 錨點與紅綠收據。另附：預寫 oracle（expected 不從 actual 取）；真 tracked scripts 掃描＋授權的真 Git fixture（不用 R21 adapter 代替，唯讀 git 設 `GIT_OPTIONAL_LOCKS=0`，不碰受保護 index）；181 遷移對照與 40 baseline 承接收據；§5 批准接線的負例（只刷 fileSha256、改 category／reason、刪 dep、改 deferred、偽造 approval、錯人／錯 PR／缺 digest／撤銷／API 失敗）全紅、有效批准綠；CLI、測試、`package.json`、CI 接線與 `verify:local:static` 整合；exact SHA；Claude、Codex 明示簽字。

#### 9. 結案與停損（M8）

- 下一輪 Codex 審查只驗：盤點、明列子集、receipt／批准／例外治理、B 自己的 package／CI 接線與 regression（A 另案不免除 B 的靜態整合）。每個 finding 指明違反本文件哪一條、exact SHA、可重建 witness、預寫 expected。舊提示的漏／誤報、候選已正確送審 → informational。
- **一輪完整實作審＋一輪限 finding closure；第二輪仍有任何 scope 內 blocker → 停止 B merge**，不等「同類第三次」。新 scope 內違約要揭露但不自動開第三輪；停後由本人決定下一個設計階段。A 的已驗成果保留且獨立。

#### 簽字（同一版 sha256）

- Claude：
- Pi：
- Codex：

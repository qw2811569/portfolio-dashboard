# 作廢標記雙向 parity：文件本身要說自己死了，索引說了不算

- 日期：2026-08-23
- 狀態：Claude 實作 + Codex 跨模型複審（鐵律 17）
- 觸發：用戶「所以過期的文件要刪減，不然老是誤會，不要 solo」
- Gate：`npm run check:decisions-indexed`（rev 4）· 掛在 `verify:local:static`

---

## 1. 事故

2026-08-23 我（Claude）要決定派工給 Codex 時走不走 VM 上的 agent-bridge。ripgrep 落在
`2026-05-05-agent-bridge-dogfood-revival.md` §S8（第 76 行），那一段寫「主機執行 = 預設」，
於是我花了一整個工作循環讓 VM 具備跑 Codex 的能力，最後撞上 `codex: command not found`。

**同一份文件的後段**（2026-05-28 三方共識那節）早就寫了「不採用主機執行，改回本機」。
前段沒有任何作廢標記。用戶一句「bridge 那邊只是接收訊息，不是嗎」就推翻了我——他記得的是後段。

修正 PR #1009 在被推翻那段就地補了 🜕。但那只修一個點；掃過全 corpus 才看到這是一個 class。

## 2. 全 corpus 實測（2026-08-23，111 份）

| 症狀 | 份數 |
| --- | --- |
| 索引標了 🜕/⚰️、本文完全沒有警語 | 5 |
| 本文標了、索引沒標（主地圖說謊） | 1 |
| 兩邊都標了但**符號不同**（索引說部分死、本文說整份死） | 3 |
| 小計不一致 | **9 / 111** |

另外查到一個 gate 抓不到、但同源的錯：`🜕` 這個符號在 corpus 裡**同時存在兩種相反用法**——
四份當「我被別人取代了」用，兩份當「我取代了別人」用。連有回頭查索引的人也分不出眼前這份是死是活。

## 3. 裁定

### 3.1 語意釘死（方向）

**🜕/⚰️ 描述的是「這一份自己還活不活」**：🜕 = 有段落已死，⚰️ = 整份已死。
**取代別人不用標**——去標被取代的那一份。

依此重掃，`2026-08-21-ep46-publication-timeline-correction` 的 🜕 是方向反了（沒有人取代它），已拿掉；
它取代的 `2026-08-15-biaotai-selection-a2-provisional` §EP46 override 才是該標的，已就地標。
同理 `2026-08-09-biaotai-quadrant-share-ratio`（⭐ authority）有三處數值被 08-14／08-15 明文取代，
兩邊皆未標——已補 `⭐🜕` 與本文 banner。**⭐ 與 🜕 可以並存**：它仍是先讀的 authority，只是有段落已死。

### 3.2 標記必須雙向、exact

`set(索引 marker cell 的 🜕/⚰️) === set(本文 \`>\` 警語行的 🜕/⚰️)`，兩側任一缺失都紅。

- **只標索引沒用**：ripgrep 落在第 76 行的人不會回頭看索引。這就是本次事故的機制。
- **只標本文也不行**：主地圖是三方開新討論前唯一的入口，它說謊比沒說更貴。
- **exact 不是 subset**：三份檔的本文 banner 寫 ⚰️（整份死）而索引寫 🜕（部分死），
  subset 判準會全部放行。實際上是 banner 過度宣稱——那三份的「精神」都還活著，
  照 banner 做的人會把還活著的規則一起丟掉。

### 3.3 banner 位置

整份死 → banner 放檔頭。**部分死 → banner 放在被推翻的那一段正上方**，不是檔頭。
檔頭 banner 對 §76 的讀者無效，這是 3.2 第一點的同一個理由。

### 3.4 banner 不重述會漂的事實

修這輪時發現三份既有 banner 自己就過期了：裡面寫死 `bigstock 35.236.155.62` 與
`jcv-dev 104.199.144.170`，兩個現在都不對。banner 一律改成指向 canonical
（CLAUDE.md §專案 gotcha / 取代它的 decision link），不自己抄一份數字。

## 4. Gate 覆蓋邊界（誠實）

`check:decisions-indexed` rev 4 擋的是「**標了但兩邊不一致**」。
它擋不到「**一份過期文件從頭到尾沒人去標**」——沒有機械訊號能判斷一段散文是否仍然成立。
這是本 gate 的真實破口，不是實作瑕疵；Codex round 1 的 §4 針對這點提對策。

## 5. 跨模型複審結果（Codex round 1 / Claude round 2）

原文：`.tmp/decision-doc-staleness/codex-round1.md`（Codex 獨立掃 109 份）、
`claude-round1.md`（Claude，看到 Codex 交付前封檔）、`claude-round2.md`（逐條回應）。

### 5.1 本 gate 的已知天花板（Codex §4.1，我同意並入案）

> 「手改 index marker + 手貼 body banner，再用 parity 保證兩份一樣，只是讓兩個人工來源同步，
> 不能保證兩者都真……短期在現制上補 banner + 雙向 parity 合理，長期若停在這裡，
> 確實會長成第二個說謊來源。」

終態應該是 decision 本體的 machine-readable frontmatter（`authority` / `lifecycle` /
`superseded_by` / `dead_scope` / `last_verified`）當單一真源，index 與人看的 banner 都由它生成。
**本 PR 的雙向 parity 是通往那個終態的過渡棚架，不是終點。**

同源缺陷：marker cell 把兩個正交維度（authority × lifecycle）塞成互斥 emoji。
證據是本 PR 自己——為了標 `2026-08-09-biaotai-quadrant-share-ratio`（⭐ authority 但三處已死），
只能在 cell 硬塞 `⭐🜕`。資料模型不夠用時的手工繞道。

### 5.2 刪除：本輪淨 0 份，理由入案

用戶說的是「**刪減**」。兩個模型獨立掃完共 33 個 finding（PARTIAL 29 / ARCHIVE 3 / DELETE 1）。
唯一的 DELETE 候選 `2026-06-04-runDailyAnalysis-stub-rationale.md` 走完兩輪對抗：

1. **Codex 提名** DELETE（conditional，要求 incoming refs 原子更新）。
2. **Claude 以非執行模型身分否決**（鐵律 17）：`2026-07-26-runtime-authority-dead-family.md:22`
   回頭指著它當 authority，`:25` 的 supersession 寫成「若最終接受選項 A」的條件句，判定選項未定案。
3. **Codex 反駁，並附我沒查到的證據**：`2026-08-02-deepening-candidates-chain.md` §5 明載
   選項 A 的 on-record acceptance 已於 2026-08-02 取得（量體 41 檔／約 8,797 LOC／34 tests
   已如實告知），route family 隨後由 `ccdfad57` / `20e5cf55` 實際刪除。
4. **Claude 逐條實查後撤回否決**：`docs/specs/2026-04-18-portfolio-dashboard-sa.md` §9.3 確實承接了
   舊檔的 invariant（「mutation 不得另建 route-local isolated owner」「未來 router 不得復刻已退休的
   page / hook family」），`src/App.routes.jsx`、`src/pages/PortfolioLayout.jsx` 在 `ccdfad57` 中確實被刪。
   我原本的否決理由「選項未定案」是**只讀了 7/26 那份、沒往後讀 8/2 那份**——與本決議在治理的
   毛病同型，只是換我當事人。

**裁決：DELETE，與五個 incoming ref 同一 commit 執行。** 這是本輪唯一的實體刪除。
真正的產出仍是「哪些檔在騙人」，刪除只是其中一種處置。

### 5.3 這一輪關掉的事故 class 有多寬

#1009 只標了 5/5 那份的 §S8 就宣告收尾。Codex 逐行複掃指出同檔另有三處，
我另查到第四、第五處（`## A.5 拓撲` 的 bigstock dispatcher、`:335` 的舊 IP dashboard）。
**五個 grep 落點，原本只關了一個。** 鐵律 16：同一 semantic class 連續兩次穿過修法就要重審模型——
這裡是同一次修法只覆蓋了 1/5 的落點。

### 5.4 判準更正：「後段有日期標題」不算指路（Codex round 3）

我在判「同檔後段推翻前段」時，把**後段自帶日期標題**（`## 2026-08-07 現況註記`）
一律當成正確做法，據此判 13 個候選全部乾淨。Codex 逐筆複審後判 **5 個有真問題**，並先推翻判準：

> 後段修訂要保護的是**早段搜尋落點**。「後段有日期標題」只幫助**已經讀到後段的人**，
> 不提供任何 reverse edge。

**正確判準（三選一即可）**：

1. 被推翻的 claim **就地**劃線／標歷史；
2. claim **前方**有 forward pointer，指向後段 anchor；
3. **檔頭**有足以涵蓋該 claim 的 current-state warning。

這條與本決議 §3.3（部分死的 banner 要放被推翻那一段正上方，不是檔頭）是同一個原理的兩種說法：
**保護對象是落點，不是讀完全文的人。** 我在稽核這個病的同一輪，用了帶著同一個病的尺。

五個真問題的處置見 PR #1013、#1014；其中最危險的是
`2026-07-26-runtime-authority-dead-family.md:214`——它用「不在 emitted chunks ⇒ 已 tree-shake ⇒
test-only API」判某模組是死的，而同檔 `:493-500` 證實該方法有 false negative，
**舉的反例正好就是同一個檔案**。照 `:214` 動手可能刪掉 module 卻留下 re-export，直接 build break。

### 5.5 還沒做的（round 2 待辦）

- Codex 的 33 條處置：本 PR 只做機械層 + 事故那份。判斷層 29 條 PARTIAL / 3 條 ARCHIVE 未動。
- `2026-07-22-podcast-total-return-basis.md:4` 宣告 supersede 一個**不存在**的
  `2026-07-21-podcast-return-adjusted-basis.md`（同日只有 `-go-environment-faithful-evidence`）。
  證據鏈斷在被取代那一端，兩種修法不同（補考古 vs 改連結），需先查 git history。
- Codex §4.4 的七條 fail-closed 機制，我全盤接受第 4 條（exact manifest ratchet），
  第 5 條（volatile claim TTL）保留：本 repo 前例是 TTL 到期後把日期往後推一格
  （`2026-04-16-vm-migration-url-plan` 的「due 2026-05-15」逾期 100 天沒擋住任何人），
  所以 TTL 過期時不得只允許改日期，必須同時附實查 witness。

# #941 PR-1：raw Number AST ratchet foundation

核准來源：Codex R3b（SHA256 `e024162c65f4da40856c7267ca6e858fb6df146421c65372f8b63ace418fd41a`）、Claude R5 回簽、arbiter D1–D4／m1／m2。設計原件在 `.tmp/triage-decisions-20261015/`；可執行的有限契約與手寫 oracle 固化於本 PR 的工具與 fixtures。本文件記錄 PR-1，沒有宣告 #941 結案。

## 範圍與帳務

受管 G 為 `src/components`、`src/hooks`、`src/pages`、`src/lib` 的 js/jsx/mjs/cjs；TS、symlink、未知 AST／child、無法讀取的 source 均 fail closed。W 為其餘 src source。退場 universe U 從全部 src supported source 遞迴 import/re-export/literal dynamic import/static require 建立，涵蓋 repo 內被引用的 src 外 source；B/H 取路徑聯集。套件與 assets 是明列邊界，模組不在 scanner 內執行。

`espree`、`eslint-scope`、`eslint-visitor-keys` 直接解析，不受 ESLint ignores／disable 影響。AST call 帳與 global reference 帳逐 acquisition token 對帳。callee binding、直接／optional／qualified form 分開；shadowed/member/取得點 escape 為 other。C 只認 argument spine 的 MemberExpression；D 包含 Identifier／logical／conditional／assignment／update／算術。其他支援 expression 明列 reason。Number predicates、常數讀取、typeof 與 known-non-Number root property 有窄例外；Number.parseInt/parseFloat 只豁免直接呼叫。

Debt key 使用 file、named owner、callee form、binding identity、family、call/reference AST hash；同 key 用 multiplicity。位置、格式、guard 與 sibling 不給新額度。evidence 另含 statement、slot、guards。新增 D 同 report 發 #942 trigger，不自動開 issue。

三份檔案權限不同：

- `raw-number-ratchet-baseline.json`：v2 generated inventory，含零債 fileCoverage。
- `raw-number-c-census.json`：固定 B0 的逐 C 單位名冊，origin digest 可重算；PR-1 全 pending。
- `raw-number-ratchet-dispositions.json`：live／helper entries 與 append-only events／proposals。pending、nullable 與 intentional 都仍是 live debt，prepare 不批准退場。

同 policy v2 的 allowance 是逐 key `min(stored_B, rescan_B)`。v1 遷移必同 B 重跑凍結 regex 精確舊帳，再與 AST 依 callee token span 雙帳分流；假 token 下降不能買真 call。source bootstrap 只允許從未有 baseline 的歷史。只有可信 v2 fileCoverage 上的 base syntax error 能窄 degraded；該檔 C 退場不可 override，closure 必紅。

## 退場

M1 以 frozen B0 statement 的 multi-hole pattern 找唯一 statement／holder 配對；歧義不得取第一個。先認存活 raw call，再驗退場。mapped 槽位可共用同一 const/T，unmapped 各需 exclusive target，既有 helper 不得借用。

migrated-nullable resolve 到 `src/lib/numericUtils.js` 的真正 export；named-helper 另需 definition、source、usage binding、contract 與跨模型 review 的精確 pin。code-deleted 僅允許 unmapped，或 mapped 而 origin owner/operand strict K 已為零，永遠需跨模型刪除裁決。

M3 的 mapped mutant 僅在 holder 就是目標單一運算元（或持有可重用純 target 的單一 const Identifier）時恢復 `Number(B0 argument)`；複合 holder 一律 UNOBSERVABLE_ON_NULL，不把旁支差異算 kill；unmapped 恢復 exclusive T。健康版先符合手寫 consumer expected，逐單位在隔離 root 執行真正 consumer。只有 null／空字串／空白／false 的可歸因輸出差異是 NULL_ZERO kill；其他 regression boundaries、throw、import error、timeout 不能代替。無法 materialize 或 NULL_ZERO 不可觀察須逐 unit review，不得換 mutant。CI 對事件的 consumer receipt 重跑 witness。

M4 的普通 K 含 Number、unary、算術/位元、Math 及已解析 raw wrapper 參數；strict 再加 binary+、relational。每個 argument 使用點計一次，兩個 wrapper callsite 不得只算 definition。canonical／reviewed nullable helper 才豁免 raw wrapper。

全部本輪退場需 `K_H(U,h) <= K_B(U,h) - r(h)`。code-deleted（含 mapped）與 unmapped migrated-nullable/named-helper 另需 `K_H(origin file,owner,h) <= K_B0(origin file,owner,h) - R_H`（strict）。R_H 是 origin 群組當下所有已退場的唯一 censusId，包含歷史、mapped 與所有 kind；revalidation 不重扣 r，不以新 PR base 清洗 B0。違反保留 `C_RETIREMENT_TRANSFERRED`，只有指定 finding/hash/positions 的非實作方 review 可記 REVIEW_ACCEPTED。L10 保守誤紅須逐位置覆蓋，沒有全域豁免。

Subject manifest 綁來源與 resolution／oracle，review 綁 manifest hash。接受 Arbiter 補裁 · PR-1 實作複審 F2：歷史 unit 只有證據依賴漂移且 M1/M2/M3/M4／存活條件仍成立，普通 check 才可 warning，closure 紅。M2 消失或 K 增加一律 BLOCKED；與同 PR 有無其他 claims 無關。歷史 witness 的 receipt 與 module 一律用 base 核准 bytes；witness closure 減去 base 與 head 產品 closure 交集後的檔案也用 base bytes（head 新增產品引用不得解除凍結，base 原是產品但 head 已移除引用的 helper 亦凍結），其餘產品檔用 head 重跑後才能判定機器條件；head 的 witness 依賴變動仍算 STALE，不能拿改過的 witness 自證；本輪錯誤不得被 stale 路徑吞掉。機器驗證結構與 hashes，不能鑑真人身分，Claude 的 exact staged/head 複審仍必要。

## 執行入口與驗收界線

`check:raw-number-ratchet`、`report:raw-number-ratchet` 不寫；report stdout 為單一 deterministic JSON。`update:raw-number-ratchet` 全驗後只原子替換 generated baseline。`prepare:raw-number-dispositions` 只追加 pending proposal；`refresh:raw-number-ratchet` 在 review required 時停止。所有 mode 支援固定 `--base`；CI 必帶 PR base 或 dispatch source_base。無 root/scope/ignore 旁路。

0 為該 mode 通過；1 為增債、stale baseline、退場／review／closure 未完；2 為 base/schema/parse/IO/coverage/tool error。update 有 exclusive owner lock、input 重驗、同目錄 temp/fsync/atomic rename；PID 需連 Linux boot/start identity 核對，只清自身 dead-owner orphan，foreign sentinel 留存。

static raw 段落順序固定 check → targeted fixtures → finite mutations → finite-flow check，經真 `ci-static-without-launcher` wrapper。fixtures 建真 Git history，expected 手寫，另有外部 consumer/render、SIGKILL、兩乾淨 root、filter singleton 與 child recorder witness。mutation 只認指定 assertion，INVALID 不算 kill。實測 static budget 依 CI step budgets 的 `max(2,ceil(1.3*seconds/60))` 校準，job 上限為各步加 reserve 3。

PR-1 不遷移產品 source，不關 #941。有限 K/一跳 alias/M1 不證任意 JS 值流，跨函式物件流、reflection/runtime imports、U 外資料流、equality/template coercion 是明列殘餘，逐產品批次由非實作方查 producer→consumer。下一步為 Claude 敵對 mutation 複審；GitHub exact-head CI、瀏覽器與正式服務驗收各自另需證據。

## FIX1：Claude R1 的修正與明列界線

**接受補裁（F2）**。合法的 `T(row.a)` 抽成 `g(row.a)`、`g(v) => T(v)`，雖 null 行為不變，有限 M2 模型仍會要求 revalidation。fixture 具體重現此保守誤擋；可用逐位置 M2／MUTANT override 配真正跨模型 review 處理，每條 finding 各別授權，不會吞掉 K 增長。此成本沒有達到「無法用 override 處理」的推翻條件，故沒有退回重議。

F1 不增加語法形狀白名單：callee 只能落在可解析 definition、已審 helper、明列 global 或直接外部 package binding 集合。集合外 callee 的實參（含 aggregate 中的 operand）進普通與 strict 的 `unresolved-callee` K 帳；循環 wrapper 的參數也保守記帳。此保守規則只涵蓋未解析 callee；可解析 callee 仍有 N1 已知漏判，不能宣稱集合外新語法一定紅。跨函式值流仍是有限模型的界線，保守帳務不是語意無 coercion 的證明。

F3 用 runner 在健康 target argument 及原槽位 mutant 的 Number argument 插 probe，不重算 argument；每 case 各一次且量測值相同、屬 NULL_ZERO、與 observe 回報相符、有預期輸出差異才可 kill。零次或多次執行保留 UNOBSERVABLE，不能拿任一次 falsy 值背書。E10 真正送入 invalid string 時為 UNOBSERVABLE_ON_NULL。

F4 exclusive identity 是 target file＋range；跨檔 target 有自己的 AST／mutant.file。原檔刪除以 manifest 的 `hash('missing')` 綁定。F5 審核與實作比模型家族（Anthropic／OpenAI／Google），家族不明、同家族別名、混合標籤均不接受；兩個方向都有正向 fixture。

F6 manifest 最低集合由 runner 推導：origin（含刪除標記）、所有 target、其 import closure 的 helper definition、policy 工具、package-lock、contractRefs／witnessRefs、witness module 與遞迴 source imports／明列 dependencies。缺一即 SUBJECT_MANIFEST_INCOMPLETE；作者加列的檔仍驗 freshness。package dependency bundle 仍須另外 freeze，沒有把 hash 當審核人身分鑑真。

F7 先按同 file／owner 的完整 live raw debt identity 配唯一候選，再保留剩下的 statement 給退場匹配，不靠 ordinal。未改產品 source 的本機量測：361 mapped、0 AMBIGUOUS（R1 為 328／33）；日期片段不另開 intentional 白名單。重複同 identity 的真正歧義仍 fail closed。

F8 每個退場 case 都斷言完整 code 集合；R1 MA–MH 與 MN／ML 的等價 mutant 接入既有 mutation runner。L8 的 code-deleted 在同 owner 尚有相同 operand 轉換時依 D4 應紅，保留明文 oracle；不能因守恆不紅就叫它健康退場。F14 findings 綁精確 file／owner／span／roles，override 的 positions 必須集合與順序完全相同並在 manifest 內；錯 hash／錯位置均紅。

F11 新增 `npm run bootstrap:raw-number-census -- --base <PR-base-SHA>`，只允許 base 歷史尚未引入 census，且拒絕覆寫已審 disposition/helper/proposal。可重跑產生 census、全 pending dispositions、baseline；每檔原子寫入，中途失敗時讀者 fail closed，重跑完成。任何 PR 先合都須 rebase 到最新 PR base 再重產，不能修改舊 census 洗白。espree 精確 10.4.0；acorn、acorn-jsx、esrecurse、estraverse 連同 scope／visitor keys 都檢查版本，policy relabel 必審。

**F12 已知限制**：尚未新增名為 MIGRATION_UNACCOUNTED 的雙帳 finding。現在 v1 舊 regex 帳先精確重掃核對，再用 AST base 重算逐 key 額度，沒有把註解 token 下降換成新 call 額度；既有雙帳 fixture 釘住這條安全性。AST 側 newly-visible 14 筆已由 base AST allowance 計入，v1 遷移路徑只執行一次；分類的獨立稽核訊號留待後續，不宣稱設計 §9 該項已完成。

**Linux 限制（F13）**：CLI 和 fixture runner 明確只支援 Linux（flock、/proc）；其他平台回 UNSUPPORTED_PLATFORM，不會默默略過。macOS 本機完整 static 目前不支援此段，需在 Linux 開發環境跑。

**F9／F10**：兩個 generated JSON 排除 prettier，md 先格式化；stage 後使用 repo 內 prettier --check 保持可審 bytes。FIX4 的 32 分 static budget 依 R4 對 FIX3 的 1333–1444 秒推估上界暫定；FIX4 新增成本尚待 exact-head CI readback；合併後讀回 exact-head CI 耗時並照 `docs/decisions/2026-10-04-ci-step-budgets.md` 重校。本次沒有 commit/push/CI，不能把本機資料當作 CI 驗收。

## FIX2：保證範圍與已知限制（R2 範圍裁決）

接受限縮。PR-1 在明定解析範圍內建立 AST debt-key 帳本、綁定證據並偵測指定漂移；已偵測的不支援或證據不足情況阻擋機器接受。PASS 僅表示此有限契約通過，不證明任意 JavaScript 寫法的 null→0 路徑均已消除。全部 361 C 維持 pending，本 PR 沒有退場事件，也不關閉 #941。

N1 是已知語意漏判：callee 可解析時，複合參數、aggregate 實參、wrapper alias／重新賦值、arguments／rest 與 wrapper 內 aggregate 呼叫等仍可能讓假退場被機器放行。11 個 fixture 明寫「known limitation machine accepts」，普通與 CI=true 預期 exit 0；它們展示限制，不算安全通過案例。PR-2 必須由非實作方模型逐筆審 producer→consumer 的 diff、證據與未決項；這個 review 也不構成任意 JS 的完整性證明。N1 不再補第三輪轉型形狀解析器，改由 follow-up 評估模型。

N2 凍結歷史核准 witness／receipt 與非產品 closure，以 head 產品重驗；新 revalidate event 用本輪證據，不沿用舊核准。N3 複合 holder 的機器 witness 一律 UNOBSERVABLE，不能產生 M3_KILLED；既有逐 finding/hash/positions 的人工跨模型 override 仍保留並明示 REVIEW_ACCEPTED。N4 witness closure 拒絕非字面 import（WITNESS_ERROR），sandbox 只複製產品與 witness 可推導／明列 closure。這是載入邊界，不是任意依賴安全證明。

N6 的 M04/M06/M09/M10/M11 各有指定 assertion 的反證 mutant。N7 直接 bare package call 邊界只允許 react、react-dom（含 client/server）、zustand、react-router-dom、zod；其他 package 必保守入 unresolved K，新增邊界要另審。N8 static 暫估 32 分，23 步總和 151、reserve 3、job 154；最終仍需 exact-head GitHub completed job 及 budget readback。

N5 不在 PR-1 改 D4：同 owner 還有相同 operand K-use 的 mapped 部分刪除仍阻擋，unmapped 改寫可放行的差異保留為已知缺口。PR-2 開始遷移前必交 arbiter 補裁；也需更正設計表 L8 的機器必要條件。此任務交付只到 staged tree、證據及 follow-up 草稿，不宣稱 Claude R3 已簽字或 CI／部署完成。

## FIX3：Claude R3 的有限契約修正（歷史；凍結與預算由 FIX4 更新）

R3-F1：`productFiles` 由固定 PR base 的產品 closure 推導，凍結集合為 base witness closure 減 base product closure。核准當時 witness-only 的檔案即使被 head 產品新增 import 也繼續讀 base；receipt 亦獨立從 base 取得。產品 bytes 仍用 head，這不是完整 base 環境重播。R3 Y1a–d 與 Y6a–c 對照覆蓋 numericUtils 回歸、head 新增 owner/helper import、新 revalidate 不沿用舊核准、非產品 helper 與 receipt cases 凍結。N2 的因果證據使用 numericUtils 形 fixture；R2 B5 同時受 N3 擋住，不能隔離證明 N2。

R3-F2：單一 Identifier 例外必須 `singleConst(parsed, holder) === target`，比較解析後 AST 節點身分；只有純 target init 可歸因。Y2a/b 複合 const init 回 UNOBSERVABLE，Y2c 純 const 與原雙槽共用 target 正向案例保留。此門檻不證明任意 alias、副作用或 JS 語意；N1 不擴張。

R3-F3 選擇實作 Node permission：witness 子程序帶 `--permission --allow-fs-read=<realpath sandbox root>`（CI Node 20 用同等的 `--experimental-permission`，依 runtime 支援旗標選擇，不降級為無限制執行；[Node 20 官方文件](https://nodejs.org/download/release/latest-v20.x/docs/api/permissions.html)），不放行 filesystem write、child process、worker 或 addons。Linux／本輪 Node v24.13.1 的 Y4b `/proc/<ppid>/cwd` 及 Y4d 字面絕對 import 由子程序實際回 `ERR_ACCESS_DENIED`，receipt INVALID、CLI 阻擋；不將 runtime error 當 kill。路徑採 realpath，避免 symlink 路徑連 driver 都讀不到。這限制一般 Node 檔案 API 的讀取範圍，不是完整作業系統沙箱或惡意 JS 安全邊界；未聲稱網路隔離、任意依賴安全或跨 Node 版本保證。不支援 permission 的 runtime 會使 witness INVALID 而不降級為無限制執行；全 pending 的 PR-1 本身不需執行 consumer witness，完整 fixture gate 仍驗這條能力。

R3-F5：R3 M01–M08 與 F1/F2/F3 回退 mutant 接入既有 finite mutation runner，分別要求指定 assertion 變紅；保留健康控制與 INVALID 不計 kill。Y4a 驗未綁來源不入 sandbox、Y5a 驗 namespace 未列 package 必進 K；另涵蓋非字面 Identifier/template import 與舊工具不可歸因 receipt 的本機 verifier。fixture／mutation 僅證這些有限情境，不能視為一般語意證明。

FIX3 當時預算為 26／145／148、reserve 3，依 FIX2 推估；現行 FIX4 預算見下節與預算 decision §3，須以 exact-head CI completed/success job 與 step readback 重校。本輪只 stage，不 commit/push，FIX4 尚待 Claude exact-tree 複審與 GitHub CI 驗收。

FIX3 基底更新：main 的 `7653116d5` 新增三個 valuation B1 API 檔與 offline static gate，不能只換 census 的 B0。實作工作樹已 fast-forward 到既有該 commit，再三方恢復 staged 變更，未建立新 commit；保留 package.json 雙方 static 指令的完整相對順序與兩組 prettierignore 新增項。以此 base 重產後仍為 641 debt／361 C 全 pending。FIX3 當時的 26 分亦包含這個新增入口，尚無 exact-head CI 成功樣本，仍須依 readback 重校。

## FIX4：Claude R4 收尾

R4-F1：歷史 receipt 讀 base，witness module 一律凍結讀 base；其他 witness closure 只排除 base ∩ head 產品 closure。Z1j（產品 helper 在 head 已移除引用）、Z1d（產品在核准當時已 import witness module）都須普通／CI=true 為 1/1；Z1i 純漂移維持 0/0＋STALE warning。

**已知限制 Z1k**：witness 若經產品 helper 判決，且 helper 在 head 仍是產品，PR-B 改該 helper 仍可能替自己作證；FIX2／FIX3／FIX4 都不保證攔住這種形狀。PR-A 跨模型審核必須確認 witness 只經 unit 入口碰到產品，不能把 witness 與產品共用 oracle helper 當成獨立證據。

R4-F2：`const t=JSON.stringify({v:T(row.a)??0,k:row.k});return String(t)` 必須 UNOBSERVABLE_ON_NULL、無 kill、普通／CI=true 1/1；純 target 身分比對弱化為任意 CallExpression init 的 R4-M03 接入 finite runner 並由指定 assertion 殺死。R4-F3：`all` 固定 106 列（原 102＋FIX4 四列），少任何 suite 就紅。F1 兩個回退也列入 finite runner。

R4-F4／F5：static 32 分、23 步總和 151、reserve 3、job 154；workflow 註解與測試、migration digest 同步。依 R4 對 FIX3 的 CI static 1333–1444 秒推估採上界，`ceil(1.3 × 1444 / 60) = 32`。FIX4 新增回歸仍須合併後讀回 exact-head CI 耗時重校，本機完整 static 不等於 CI 成功樣本。

凍結讀取僅用於 consumer witness 的重跑 sandbox；主 scanner、產品 AST 與 K 帳仍從 head 取料。此為 base witness 與 head 產品的混合 closure，不是完整歷史依賴快照：仍共用的產品 helper 也可能有 export／介面或依賴拓樸漂移；不得由凍結規則宣稱消除此類語意缺口。

FIX4 基底：遠端 `refs/heads/fix/issue-941-ratchet-c` 查無已推送分支，rebase 到本輪 `origin/main` 的 `3bbb71bea185ec451d0c1b40d83a2fb6163168c6`，三方恢復原 staged patch；未建立新 commit。census 以此 base 重產，641 debt／361 C 全 pending。保留 `6bab4db` 的 verify-chain-wiring 變更與後續 main 的 decision 索引更新；索引總數校正 150。

FIX4 的 Y6b 保留原本 witness-only helper 對照，另在同一 row 加入 head 產品新 import 該 helper 的重驗。舊 head-only closure mutant 改由此 helper 情境驗殺；Y1b 的 module 已被另一條無條件凍結保護，不能再當減法規則的獨立反證。列數仍為106、finite mutants仍56；沒有移除存活 mutant 或將其算成 KILLED。

## PD-12：subject outgoing resolution v1

新收據可明列 `resolutionScope: "subject-outgoing/v1"` 與 canonical `resolutionRoots`。roots 與最低 manifest 集合只由 checker 依 origin、實際 target、test/evidence/contract/witness、consumer module/dependencies、policy tools 與 package lock 推導；作者提供的 manifest 或 target refs 只能增加綁定，不能刪除機器發現的需求。核准於 BASE 的 consumer identity 會額外保留，即使 HEAD 已刪除也不消失；新 revalidation 則先讀 HEAD identity，避免同路徑的舊 receipt 蓋過新 consumer。

hash 綁定排序、去重的 `{roots,edges}`；edge 是 roots 的正向 literal import closure，並保留 package、asset、null/unresolved boundary，local resolution failure 繼續 fail closed。checker 同時重算 roots、edges 與 required manifest membership，所以 roots 不能取代實際檔案 bytes。沒有 scope 的既有 receipt 仍使用全 repository resolution hash，不自動升級；未知 scope、非 canonical roots 或缺 trusted context 一律拒絕。

這只縮小「哪個 import 拓樸變化令單一 subject 過期」，不改 full universe、K、inventory、B0、append-only ledger、oracle 或跨模型 review。有限保證仍限於 scanner 支援的 literal import/re-export/dynamic import/require 正向 closure，不涵蓋 reflection、runtime-computed import 或任意 JavaScript 值流。

PD-12 收尾契約：scoped roots 使用最低必需檔案的正向 closure；過去已批准的 BASE witness module、明列 dependencies 及遞迴 closure 仍由 BASE bytes 推導，連同 HEAD 的現行依賴一起保留。更換 receipt 路徑、刪除 consumer 或改 HEAD import 都不能讓已批准的必要 consumer 從 expected roots 消失。這不反向納入共用 helper 的其他 importer。`subjectManifest.files` 的額外項目仍逐檔驗 bytes，roots 和 edges 的 hash 不取代最低檔案集合檢查。

v1 也不觀察受審程式往內的引用邊：origin unit、它的 re-export 路徑或受審函式增加新的產品呼叫者，收據都不會因此過期。用 v1 簽署的 override（包括 `UNOBSERVABLE_ON_NULL`、M2、MUTANT）與 intentional-exact 的 `inputContract`，理由必須由受審程式自己的防線保證，與呼叫端傳入什麼無關，審查文件也必須明寫；如果理由依賴「呼叫端不會傳 null」或其他呼叫端契約，就繼續使用舊全域 receipt，保留必要 consumer／契約的 bytes 綁定與人審，不能宣稱 v1 會提醒呼叫端改動。#1170「共用 numericUtils 多了其他 importer」的區別仍成立；#1385 另有受審函式自己的新呼叫者，兩者不能混為同一個保證。

BASE 已核可的 v1 `resolutionRoots` 會永遠繼承，因此 roots 只增不減、曾經依賴的檔案會持續綁定；只有 reopen 後重新 retire 才能縮小集合，保守誤報範圍可能隨歷史增大。

舊格式雖保留全域 resolution hash，其 `SUBJECT_MANIFEST_INCOMPLETE` 最低集合也會經 `subjectContext` 擴大到 BASE 已核可 prior 的 evidence／test／witness closure；目前正式舊收據沒有新增此違規，七筆既有 stale 警告的原因維持原樣。

scoped `intentional-exact` 也使用相同最低集合，並將 `oracleHash` 重算為 `hash({censusId,evidenceHash,inputContract,boundaryCases,testRefs})`，鍵的順序如列示；其中 unit identity／當下 evidenceHash 由 checker 取得，其餘是 receipt 中受約束的契約、邊界與測試聲明。既有無 scope receipt 不改用此 recipe。這驗證聲明未脫離已簽 manifest，不證明邊界測試聲明本身是真的；真正的獨立 reviewer 仍須確認契約與 consumer。

驗證採獨立 fixture oracle，直接使用 espree 與自己的路徑解析、排序、去重及 SHA256 recipe，不 import 正式 projection／sourceClosure／imports／resolveImport。簡單 fixture 的 consumer edges 另以手寫集合核對；真 CLI 經既有 `ci-static-without-launcher.mjs` 執行，fixture chain 只跑本任務 gate，不冒稱整份 repository CI。舊 suites 保留原全域 receipt，用新增 scoped suites 驗證版本差異，避免只改舊 expected 配新實作。有限原生控制不等於任意 JS 模組解析或語意安全證明，完整 static 仍以 PR exact-head CI 為準。

PD-12 R1 修正：BASE 中已經獨立核可的 scoped `resolutionRoots` 是後續重簽必須繼承的既有要求，與 checker 從 HEAD 重新推導的最低集合合併；不繼承 HEAD 作者自填的 roots，也不將舊全域 manifest files 重新解釋成 roots。這讓「移除一條 witness import 後完成重簽 → base 推進 → 不改任何 bytes」維持有效，並保留歷史已綁依賴的 bytes 檢查。LINEAGE_OVERRIDE 在套用前就從 alternative holder 推導真 target 與 named-helper 的 definition／contract／review 檔案，與 retirement 共用同一個 targetRequirements 函式，避免完整 manifest 在兩個入口得到不同 canonical roots。

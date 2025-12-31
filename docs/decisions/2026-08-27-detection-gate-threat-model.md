# 2026-08-27（星期四）· 偵測型 gate 的 threat model 要寫明；停止條件要包含 threat model 本身

**狀態**：已決議（兩方 · Claude 起草 → Codex 對詰 → Claude 依反駁改寫）
**觸發**：五支 gate PR（#1035 / #1038 / #1039 / #1040 / #1041）連續兩輪換模型仍被打穿
**原始討論**：`.tmp/honesty-sweep-fixes/`（草案 + `codex-decision-review.md`，不進版控）
**前提**：Qwen 2026-08-22 起由用戶停用，本輪是**兩方**不是三方

---

## 觸發事實

| 輪次                            | 舊繞法擋住 | 新形狀打穿 |
| ------------------------------- | ---------- | ---------- |
| round 1（在舊模型上加 pattern） | —          | 19         |
| round 2（換模型）               | 33 / 36    | 53         |

換模型是**有效的**——round 1 的 36 條繞法擋掉 33 條。但新模型又被 53 條新形狀打穿，
而且形狀是同一個 class 往下一層：

    round 1  regex 認 import           → `;import` 繞過
    round 2  TypeScript AST 認 import  → `(removeContract)(file)` 繞過
                                        （callee 不是裸 Identifier，整個呼叫不進分析結果）

    round 1  五欄投影雜湊              → 加一個 status 欄位繞過
    round 2  整列 canonical 雜湊       → JSON 重複 key **半個**繞過
                                        （見下方「重複 key 的實測」——只騙得了人，騙不了工具）

    round 1  temp root 名字 allowlist  → 換個目錄名繞過
    round 2  manifest 宣告 + 集合相等  → 宣告端零把關，`claim --owns` 想宣告多大就多大

---

## D1 · 這個梯子不會停，但停止的理由不是「這裡沒有攻擊者」

**梯子不會停**成立：偵測型 gate 對「刻意規避」結構性地贏不了——
攻擊者選寫法，gate 事後追認寫法，每換一個模型只是把繞法推深一層。

**但「這裡沒有攻擊者」是錯的**，這是本輪草案被 Codex 打掉的核心前提。
正確的說法是：

> 目前沒有已知的 hostile 第二位人類 maintainer；**但系統存在供應鏈攻擊面**。

證據（Codex 唯讀查證，file:line）：

- PR head 會被 checkout 到 `[self-hosted, jcv-dev]` 執行，CI 還會跑 repo script、
  `npm ci` 與測試（`.github/workflows/ci.yml:409` · `runs-on: [self-hosted, jcv-dev]`）。
- 該 VM 的 webhook / Agent Bridge / worker 目前共用 root-equivalent 身分；
  既有決議已經把「跑 PR code 的 self-hosted runner」列為需隔離的 code-writing plane
  （`docs/decisions/2026-07-18-vm-privilege-isolation.md:9`）。
- 攻擊者可以是 compromised account、dependency lifecycle、第三方 Action、
  PATH binary、prompt-injected agent——**不必是另一位真人**。
- webhook 本身有 HMAC 且只接受 main 的 push（`scripts/vm-deploy-webhook.mjs:929`），
  不是直接 PR→deploy 漏洞；但 **PR code 在 merge 前就已於 live VM 執行**，
  merge 後又會自動進部署路徑。

**所以停止 round 3 的理由不是「沒有對手」，是「這五支 repo checker 本來就不是
放對手的地方」。** 真正需要對手級保證的第一道 gate 在 PR checkout 之外：
隔離／ephemeral runner、無 production socket/credential/mount、低權限 identity、
第三方 Action 鎖完整 commit SHA、deploy 由另一個 trusted identity 做 promotion。
那是另一份決議的範圍，本檔只記「不要拿同 repo 的 checker 冒充 security boundary」。

---

## D2 · 繞法分**四**類，不是兩類

草案寫「意外可達 / 刻意規避」兩類。Codex 的反駁：**意圖無法觀測**，
用意圖當分類軸會把大量正常寫法誤判成「刻意」。改成四類：

| 類  | 定義                             | 處置                                 |
| --- | -------------------------------- | ------------------------------------ |
| 1   | 正常開發／正式設定／真實並行可達 | **硬門檻，必修**                     |
| 2   | 無效 witness（測法本身是錯的）   | 丟掉，**不能算任何一方的證據**       |
| 3   | 明顯針對 checker 改寫            | 記進 PR body 誠實邊界，不追 round 3  |
| 4   | 供應鏈／同 trust-domain 對手     | repo gate 處理不了，**升到外部邊界** |

第 2 類是草案完全沒有的格子，而它很重要：一個錯的 mutation 既不證明 gate 有洞，
也不證明 gate 沒洞，只是噪音。

### 三條指定項目的逐條判定（草案全歸「刻意」，三條都被推翻或修正）

| 項目                     | 判定                       | 原因                                                                                                                                                                                                                                                                                                 |
| ------------------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1041 漏 `.jsx/.ts/.tsx` | **第 1 類 · 硬門檻**       | 326 這個數字成立：324 個 `.jsx`、2 個 `.d.ts`。目前未證明其中已有 codex spawn callsite，但新增 TS/JSX worker 是正常演進。擴 glob 時要依副檔名選正確的 TypeScript `ScriptKind`，並確認 CI path filter 會觸發。                                                                                        |
| #1040 `stat -f '%a' /`   | **第 2 類 · 無效 witness** | macOS 的 `%a` 是 `/` 的 `st_atime`，不是 free blocks。即使是正常 porting typo，也應該被行為測試判錯，不能加進 PRIMITIVES。該組真正的正常漏項是 Python `shutil.disk_usage('/').free`。                                                                                                                |
| #1035 `^tests/` 豁免     | **第 1 類 · 硬門檻**       | `tests/fixtures/atomic-write-kill-probe.mjs:12-25` 已經正常 import `writeContractAtomic` 並真的寫檔——`tests/` 不是由構造保證無 mutation capability。應依 production entrypoint 的 dependency closure 判斷，不能按目錄整棵豁免。（本輪已改成 exact manifest，症狀算修掉，但**不能倒推舊豁免合理**。） |

其他被 Codex 點名誤分成「刻意」的正常寫法（節錄）：

- #1035：helper 正常命名為 `clear`；production helper 放在 `scripts`/`tests` 之外；
  已授權 writer 寫出形式合法但語意放行的空 contract；local verifier 忽略未 staged 的新檔。
- #1038：新增 `status`／owner 欄位；authority unavailable 仍 exit 0；文件 spacing 或位置改變。
- #1039：正式的 `--keep`（**candidate 上的假設性選項，head 沒有**）；CI 設 `TMPDIR`；每輪漏 60 MiB；正常清舊檔抵銷新殘骸；APFS clone/hardlink。
- #1040：`shutil.disk_usage`；正常改 entrypoint 名；TTL `-1`；建立 reservation 後 crash；
  remote dispatch 卻量本機磁碟。
- #1041：`execa`、`createRequire`、dynamic import、npm script、`bash -c`、`type -P codex`、
  正式 remote branch、Bash 版本 lane 綠色 skip。

---

## D3 · 每一支偵測型 gate 的檔頭要寫明 threat model 一句話

沒寫的，讀者會以為它是 security boundary，然後在它上面疊信任。
一句話要同時說明**它擋什麼**與**它不擋什麼**，例如：

    這支擋的是「不小心把 X 寫成 Y」。它不是 security boundary——
    同 trust domain 的 code 可以繞過它，那條線在 <外部邊界的位置>。

---

## D4 · 真的需要對手級保證時用結構，不用偵測；但「這五支都不需要」是錯的

草案第 3 條說「目前這五支都不需要結構」。Codex **不同意**，逐支給了結構性修法。

**先把兩件事切開**（2026-08-28 Codex R15 指出這一節讀起來自相矛盾：D1／D5 規定
第 1 類必須硬擋，這裡卻列出一堆缺口然後標「不擋本批」）：

|                                                         | 處置                                                                                                |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **第 1 類（正常可達）**                                 | R14／R15 兩輪點名的**全部在本批修掉了**，逐條有 mutation。清單見下方「兩輪對抗打出來的第 1 類缺口」 |
| **結構性硬化**（能力封閉、TOCTOU 鎖、registry receipt） | 下表，**真的是待開**——它們不是「正常可達的缺口」，是「即使沒有缺口也該有的結構」                    |

下表只剩第二類：

| PR    | 結構性修法                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 狀態                                                                                                                                                                                                                               |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1035 | producer-safe module 不 export delete；clearer-only module 才持有 delete。Stop guard 縮成 `recordIntervention(expectedStateHash)` 這類合法 transition API，不直接拿 raw writer。**若要防惡意的同 process code，module split 不夠**，還需要外部 process／identity／IPC。                                                                                                                                                                                     | 待開                                                                                                                                                                                                                               |
| #1040 | preflight 有 TOCTOU：平行 agent 可以同時過水位。需要 host-global reservation + lock，由 parent 持有到 child 結束；remote job 必須在 remote host 做 admission。對 hostile process 則用 quota／cgroup／獨立 volume。                                                                                                                                                                                                                                          | 待開                                                                                                                                                                                                                               |
| #1039 | 要宣稱 clean/ownership receipt，就要 registry mint 的有效 run capability、terminal receipt、audit-before-prune。**若日後加上 `--keep`，它必須叫 `retained` 不能叫 clean**；否則就誠實縮成 advisory lint。（校正：`--keep` 與 `DISPATCH_RUN_ID` 是 workflow candidate 上的東西，PR head `527a1bd9` 的 CLI 只有 `snapshot` 與 `diff`，兩者皆不存在——`git ls-files \| xargs grep -l DISPATCH_RUN_ID` 零命中。不要把 candidate 的缺陷寫成 exact head 的缺陷。） | 待開                                                                                                                                                                                                                               |
| #1041 | 三個 callsite 共用唯一 command builder／wrapper，預設插入 `--ephemeral`，keep-session 是具名 opt-out；AST gate 降級為 discovery 而非 enforcement。                                                                                                                                                                                                                                                                                                          | 待開                                                                                                                                                                                                                               |
| #1038 | strict schema、拒 unknown key 與 duplicate key、authority unavailable 時 machine check 必須 nonzero。（只供人看的話，暫不需要外部密碼學 anchor。）                                                                                                                                                                                                                                                                                                          | **已做**（`validateComplete` 做了 exact key set + duplicate `n` + 整列 canonical sha + **raw byte anchor**；top-level 是裸陣列，結構上沒有 unknown top-level key 的空間；duplicate JSON key 已被 raw anchor 一起關掉，見下方實測） |

### 兩輪對抗打出來的第 1 類缺口（全部在本批修掉）

R14（12 支 head）與 R15（12 支 head）各給一次全 NO-GO。**我沒有反駁任何一條**，
逐條重現、逐條修、逐條留 mutation。第 1 類（正常寫法就會踩到）如下：

| 支    | 缺口                                                                                                                                         | 修法                                                 |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| #1042 | `realpath -m` 是 GNU-only，macOS 上合法值也跑不完                                                                                            | 可攜 resolver                                        |
| #1042 | 上一版 resolver 的字串 fallback **會誤刪正在服務的 release**（symlink 前綴沒解開），而 witness 在刪完之後才響                                | 逐段 `cd -P`；解不出來就在刪任何東西之前 return 65   |
| #1040 | 磁碟閘擋掉 `--help`                                                                                                                          | help/version 先於閘門                                |
| #1040 | `launch-claude-vm.sh` 的 help/version 判斷寫在 command substitution 開的子 shell 裡，`exit 0` 殺不掉外層，**`--help` 會真的 SSH 到 VM 派工** | 判斷搬到最上層；五支 × 兩旗標 × 兩水位 = 20 組零派工 |
| #1039 | collector 吃 `process.cwd()`，從子目錄跑回報 CLEAN                                                                                           | `git rev-parse --show-toplevel`                      |
| #1035 | CLI `init` 無條件蓋掉未結案 contract                                                                                                         | `isSettled` 搬進 lib，兩條路徑共用                   |
| #1038 | 數字 lexeme `1.0000000000000001` 被 `JSON.parse` 捨入回 `1`，canonical 雜湊不變                                                              | raw byte anchor                                      |
| #1031 | `env bash -e scripts/X.sh` 等正常寫法穿透                                                                                                    | 補 env 前綴與旗標串                                  |
| #1031 | scanner 掃 `.vscode/tasks.json`，但該路徑不在任何 CI filter 裡                                                                               | filter 補 `.vscode/**`                               |
| #1033 | `npm run \` 換行、`\|\| echo`、job 層 `continue-on-error`                                                                                    | 攤平接續；swallow 判準反向；讀 job 層                |
| #1030 | `EXTERNAL_ROOTS` 是前綴清單，typo 路徑穿透；帶 title 的連結隱形                                                                              | 逐條宣告目標；補 CommonMark title                    |
| #1034 | 決議文件的表格被 markdown parser 拆成五格                                                                                                    | 跳脫 `\|` + 加 parser gate                           |

**這一節存在的理由**：D1／D5 說第 1 類必須硬擋。上面每一條都擋掉了，
所以「不擋本批 merge」只適用於下表的結構性硬化，不適用於任何第 1 類缺口。

### 重複 key 的實測（草案把它算成完整繞過，那是錯的）

`all-findings-249.json` 的第 1 列注入重複 `sev`。**這一節寫過兩版，第一版已經作廢**——
2026-08-28 Codex R15 指出：#1038 後來加了 raw byte anchor（parse **前**的位元組雜湊），
於是這兩種注入現在都被擋，下面第一版的「穿過」那一列已經不成立。

第一版（只有 canonical anchor 時）：

| 注入                                     | `JSON.parse` 看到 | 當時的 `check`            |
| ---------------------------------------- | ----------------- | ------------------------- |
| `"sev": "P0", "sev": "P3"`（竄改值在後） | `P3`              | rc=1 · canonical sha 不符 |
| `"sev": "P3", "sev": "P0"`（原值在後）   | `P0`              | **rc=0 · 穿過**           |

當時的判定是「第 3 類，不追」，理由是工具讀到的值仍然正確，被騙的只有用眼睛看
原始檔的人。**那個判定被更好的修法推翻了**：#1038 的 raw anchor 是為了擋
數字 lexeme（`1.0000000000000001` 被 `JSON.parse` 捨入回 `1`）而加的，
它順手把重複 key 一起關掉了——因為兩者都是「位元組變了、parse 出來沒變」。

現況（#1038 head `eb4a4fc9` 起）：

| 注入                | `check` | 錯誤訊息歸因             |
| ------------------- | ------- | ------------------------ |
| 竄改值在後          | rc=1    | 「只有位元組層級的差異」 |
| 原值在後            | rc=1    | 「只有位元組層級的差異」 |
| 真的改一個 `sev` 值 | rc=1    | 「內容真的被改過」       |

**這一節留下來不刪，因為它記的是一個方法論教訓**：第 3 類（checker-aware）
不代表「永遠不修」，只代表「不為它單獨開一輪」。當某個第 1 類缺口的正解
順手把它一起關掉時，就關掉——而決議要跟著更新，不能讓文件停在被推翻的那一版。

**同批 merge 的先後順序**：本檔的「現況」欄描述的是 #1038 merge 之後的行為。
若只 merge 本檔而不 merge #1038，上表第二欄會暫時不成立；兩支同批出貨。

---

## D5 · 停止條件：重審的對象包含 threat model 本身

鐵律 16 的原文是「同一 semantic class 連續兩次穿過修法＝停下重審模型」。
本輪的增補：

> **重審的「模型」包含 threat model，不只實作模型。**
> 同一 class 連續兩輪換實作模型仍被打穿 → 停止追 checker-aware 的語法變形，
> 改為重新界定 supported surface、結構 invariant 與外部 trust boundary。
> **但停止 round 3 不豁免仍屬第 1 類（正常可達）的缺口。**

最後一句是本檔最容易被誤用的地方：「梯子不會停」是不再追第 3 類的理由，
不是把第 1 類一起放行的理由。

---

## 沒有進 CLAUDE.md

本檔不升級成鐵律。ratchet 要求同一可反證 invariant 在 ≥2 個獨立執行機會失守
（`docs/decisions/2026-07-25-claude-md-three-layer-slim.md`），本輪是**第一次**。
D5 是鐵律 16 的解釋增補。**pointer 已經實際建立**（2026-08-28 Codex R15 指出原本這句是空話——當時只有 by-topic 索引連過來，鐵律 16 的決議檔本身沒有指標）：見 `2026-07-31-incident-fix-needs-end-to-end-witness.md` 的「↳ 2026-08-27 增補」段。

## 誠實邊界

- 本輪是**兩方**（Claude + Codex），Qwen 2026-08-22 由用戶停用。少一方＝互評樣本更小。
- D4 表格裡「待開」的四支 PR 目前**只有意圖，沒有 issue、沒有 CI gate**。
  這一行本身就是這份決議最可能腐爛的地方。
- D1 說的「外部邊界」（隔離 runner、鎖 Action SHA、trusted identity promotion）
  在本檔只有描述，**沒有任何一項被實作或排期**。

## 2026-11-17(Tue) PD-35 路由修訂

上文的 `[self-hosted, jcv-dev]` 是當時的供應鏈查證收據，保留原文。
本票因 hosted 額度用盡，將 P1 的自架選池改為 `[self-hosted, jcv-code-dev-ci]`，
由開發機承接，避免沿用正式機名稱；這次換標籤不證明 runner 隔離或 live 驗收已完成。
hosted 恢復後，由主責將 `CI_HOSTED_AVAILABLE` 設回 `true`，一般 jobs 回 hosted，
原專用路由與授權門維持原樣。完整修訂與不變的預算界線見
[CI step budgets 的 PD-35 修訂](./2026-10-04-ci-step-budgets.md#2026-11-17tue-pd-35-自架-runner-標籤修訂)。

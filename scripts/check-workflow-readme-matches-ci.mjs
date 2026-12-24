#!/usr/bin/env node
// @ts-check
//
// `.github/README-workflows.md` 裡 marker 包住的 CI 契約表，必須與 `ci.yml` 逐欄一致。
//
// ## 為什麼
//
// 2026-06-03 CI 把 `verify:local` aggregate 拆成四個條件不同的 step，README 沒跟著改，
// 兩個多月一直寫「then runs `npm run verify:local`」。照它把新 gate append 到 aggregate，
// **local 會跑、CI 一個字都不會跑**，PR 帶著空綠燈 merge。這支不是格式檢查，是在擋 stale-green。
//
// ## 為什麼是 marker 表而不是掃全文
//
// 第一版只比對「README 有沒有提到某個 command」，Codex 複審指出三個洞：
//
//   1. `if` 條件抽出來了卻**從來沒比較**——把 `||` 改成 `&&`、加 `continue-on-error: true`
//      或整條 `if: false`，gate 全部回綠。
//   2. 「CI 不跑 aggregate」這個 invariant 被整條移除。移除的理由（否定句會誤報）成立，
//      但不該連 invariant 一起丟掉。
//   3. 只看有沒有出現某字串，等於對自然語言做 regex。
//
// 改法是 Codex 建議的：用 `<!-- ci-contract:begin -->` / `end` 圈出一張機械可讀的表，
// 只解析 marker 之間，其餘散文完全不管（所以標題寫「**不是**跑 aggregate `npm run verify:local`」
// 不會再被誤判）。表內三欄逐一比對 ci.yml 的 YAML：command / 跑不跑 / `if` 原文。
//
// ## 為什麼用 YAML parser 而不是 regex
//
// 第一版用 regex 從 `- name:` 切 step。Codex 複審 + 獨立複驗抓到它整類看不見：
//
//   - **沒有 `name:` 的 step**（`- run: npm run verify:local`）→ 切不出來，checker 回 0
//   - **`run: |` block scalar** → 同上（複驗另外找到的變體，Codex 沒提）
//   - `- run:` 與 name 同行
//
// 也就是說：在 CI 偷加一個沒有 name 的 aggregate step，gate 完全看不到。
// 改用 `yaml` parse `jobs['verify-local'].steps[]` 之後三者一視同仁。
//
// 另加一道 **fail-closed 殘留掃描**：verify-local job 內含 `verify:local` 字樣、
// 長得像命令（`run:` 那一行，或縮排 ≥8 的 `npm run …`）卻沒被解析成 step 的行 → 直接紅。
// parser 漏了什麼，它會叫出來，而不是靜默放行。**不是「任何提到的行」**——散文與註解
// 不算，見 `unparsedVerifyLines()` 的兩條 filter。
//
// ## `if` 不只要一致，還要是活的
//
// 複驗證實：把 ci.yml 與 README **同步**改成恆假的 `if`（例如同一個 output 同時要求
// 'true' 與 'false'），三支 step 全部不跑、CI 一個字不執行，而 gate 照樣綠——
// 因為兩邊字串一致。所以額外擋常數 false 與自相矛盾的條件。
//
// ## 四種「YAML 合法但 CI 其實不跑／不擋」的寫法
//
// Codex Round 3 指出：換成 YAML parser 只解決了「解不解得出 step」，沒解決
// **Actions 與 shell 的執行語意**。以下四種當時全部回 0：
//
//   1. `continue-on-error: ${{ true }}`  —— expression 型，`=== true` 比不到
//      （R15 續：認不得的 expression 也不准算安全，見 `classifyContinueOnError`）
//   2. job-level `if: ${{ false }}`      —— 整個 job 不跑，step 的 if 再正確也沒用
//   3. `run: npm run x || true`          —— shell 吞掉失敗，step 永遠綠
//   4. `run: npm run x && npm run y`     —— 同一行第二個 command 完全沒被看見
//
// 所以除了比對 command / if，還要驗「這個 step 真的會執行、失敗真的會擋」。
//
// ## 吞錯判準的單位：命令與它的巢狀結構（2026-08-28 R15b / R15c）
//
// 這個判準連續三輪被同一個 class 穿過，每一次都是**單位選錯**：
//
//   - R14：拿整個 `run` block 掃 `||` → 隔壁一行 `command -v foo || echo missing`
//     把 verify 判成吞錯（誤報）。
//   - R15a：改成「逐行」→ `||` 跟命令不同行就完全看不見（漏報，而且是回歸）：
//
//         run: |
//           {
//             npm run verify:local:static
//           } || true            # step rc = 0，checker 卻說 OK
//
//   - R15b：改成命令 + 巢狀，但換行仍**無條件**當分隔符。bash 裡緊接在
//     `&&` / `||` / `|` 後面的換行是同一條 and-or list 的隱式接續，不是分隔符，
//     於是兩個方向一起錯：`cmd ||⏎ <guard>`（deploy/install-https.sh:94,96,344,375,377
//     是 `cmd ||⏎ die "…"`）被誤判成吞錯，而 `cmd &&⏎ echo ok || true` 的
//     `|| true` 反而看不見。
//
//   - R15c：換行接續修對了，但**判準的方向還是錯的**——右手邊只認字面
//     `exit <非0>`，於是 `cmd || die "…"`（deploy/install-https.sh 十處）、
//     `cmd || fail`、`cmd || exit`、`cmd || exit $((2))` 全被誣告成吞錯；
//     `if ! cmd; then … exit 1; fi`（tracked shell 25 處）也一樣。
//
// ## 判準的方向（2026-08-28 R15d）
//
// 前四輪都在列舉「什麼算 fail-closed」，沒列到的一律報成吞錯。那條路走不通：
// 判斷 `||` 右手邊會不會讓 step 失敗 = 判斷任意命令的 exit code，不可判定。
// 每補一種形狀就多一種沒補到的形狀，而沒補到的那些**只要真的擋得住，就是對合法 code 說謊**
// （`|| npm run notify` 那種真的會吞掉的，報了才是對的——問題是靜態端分不出這兩者）。
//
// R15d 把預設反過來：**只有可證明會以 0 收尾的右手邊才算吞錯**
// （`true` / `:` / `exit 0` / 純 `echo`、`printf`），其餘一律當成擋得住、不報。
// 這讓漏報變多（見下面「已知漏報」多出來的幾條），換到的是**在下面那三份語料上**
// 對合法 code 零誤報。
// 取捨是刻意的：抓得少但不說謊 > 抓得多但偶爾誣告合法 code——會誤報的 gate 會被關掉，
// 關掉之後漏報就是 100%。
//
// 行不是 shell 的語意單位。**問題本身是「verify 的失敗有沒有傳到 step 的 exit code」**，
// 而那是命令 + 巢狀結構的性質。所以這一版不再列舉形狀，改成：
//
//   1. `tokenizeShell()` 把 run script 切成 token —— 引號、註解、行接續、
//      `( )` / `{ }` 巢狀**只剝這一次**，之後所有判準共用同一份 token 流。
//   2. 對每個 `npm run verify:local*`，照 bash 的 `set -e` 規則往外走：
//      同一條 and-or list 裡後面有沒有 `||` 接住它？沒有的話狀態往外傳給
//      包住它的 `{ }` / `( )`，用群組本身當命令再問一次；一路到 top level
//      還沒被接住 → 失敗會傳出去 → 不算吞錯。
//      接住了也**還要能證明右手邊回 0**（`orBranchSwallows()`），否則一樣不報。
//
//   `{ … } || true` 之所以會吞掉，就是因為 `||` 接的是**群組**，而群組把裡面的
//   失敗吸走了；沿著 owner 往外走就自然涵蓋，不用替每種括號各寫一條 pattern。
//
// GitHub 預設 shell 是 `bash --noprofile --norc -eo pipefail {0}`，`set -e` 是開的
// —— 上面整套推論都建立在這個前提上。所以 `shell:` 一旦被改成不是 bash/sh 的東西，
// 這個模型就不成立，`compare()` 會直接把它報成問題，而不是繼續假裝自己算得準。
//
// ## heredoc 的內文是資料，不是命令（2026-08-28 R15e）
//
// R15d 的 tokenizer 認得引號、註解、行接續、`( )` / `{ }`，就是不認得 heredoc，
// 於是 `cat > f <<'EOF' … EOF` 裡面那段**根本不會執行**的文字被當成程式碼。
// 兩個方向一起錯，第五輪複審端到端量到的是誤報那一邊：
//
//     cat > /tmp/legacy.sh <<'EOF'
//     npm run verify:local:static || true      # ← 這行是資料
//     EOF
//     npm run verify:local:static               # ← 這行才是 step，而且擋得住
//
// 外部 bash 兩種讀法都說擋得住（STUB_RC=42 → step rc=42），R15d 的 `compare()`
// 卻報「verify 的 exit code 傳不到 step」。六種 heredoc 變體五種誤報；
// 另一個方向是幽靈 step：內文裡的 verify 被算成一個真的 step，README 契約表
// 於是對上一個不存在的東西。
//
// 這一條**有公開規格**，所以是修對它、不是砍掉它。POSIX.1-2017 Shell Command
// Language §2.7.4 Here-Document：`<<word` / `<<-word` 之後，從下一行起到「只有
// delimiter 的那一行」為止全部是資料；`word` 帶引號時內文不做展開、不帶引號時做展開，
// 但**兩種情況下內文都不是命令**；`<<-` 剝掉內文與結束行的前導 tab（只有 tab）。
// 實作在 `readHeredocOp()` + `skipHeredocBodies()`，跟註解同一個處理位階：
// 在 tokenizer 裡剝一次，之後所有判準共用。
//
// **殘留掃描要一起修**。`unparsedVerifyLines()` 讀的是原始 YAML 行、不是 token，
// 而 block scalar 把縮排剝掉之後內文行跟真命令長得一模一樣。只修 tokenizer 的話，
// 「內文提到某個 `verify:local`、而 CI 沒有那個 step」會從「README 說不跑但 ci.yml 有」
// 換成「有一行沒被解析成 step」——同一個謊換一種說法。所以殘留掃描改成先用
// `heredocBodyLines()` 把內文行排掉；YAML 解不出來就不排除，維持 fail-closed。
//
// 規格細節每一條都有 bash 實測撐著（形狀矩陣在測試的「R15e · heredoc」describe，
// 期望值由外部 bash + 記帳 stub 產生）：delimiter 只做 quote removal 不做展開；
// 結束行多一個尾隨空白就不算結束行；`<<-` 只剝 tab 不剝空白；沒有引號的 delimiter
// 內文裡 `\` + 換行會把下一行接上來，於是那行 `EOF` 不再單獨成行；
// `<<<` 是 here-string，不吃後面的行。
//
// ## 這支 gate 擋不到什麼（誠實邊界，別當成已經覆蓋）
//
// 這一節的每一條都有可重跑的反例，oracle 見下面「這幾張清單量到什麼程度」。
//
// ### 已知漏報（bash 差分實跑證實真的被吞掉，這支刻意不報）
//
// 前四條是 R15d 換方向換來的代價，其餘在 R15d 之前就漏：
//
//   - `cmd || <看不懂的命令>`：`npm run verify:local:static || npm run notify` → rc=0。
//     要抓它就得判定任意命令的 exit code，而那正是 `|| die` / `|| fail` 誤報的來源。
//   - `if` / `elif` / `while` / `until` 的條件位置：
//     `if npm run verify:local:static; then echo ok; else echo ignored; fi` → rc=0。
//     判斷「分支會不會非 0 收尾」跟上一條是同一個不可判定問題。
//   - `!` 反轉：`! npm run verify:local:static` → rc=0（而且 verify **成功**時 rc=1）。
//   - `cmd || true || exit 1`：no-op 後面還接 `||`，`orBranchSwallows()` 保守回 false → rc=0。
//   - `( cmd || echo x ) || true`：內層 no-op 被外層 `||` 接住，同上 → rc=0。
//   - `cmd || { echo a; rm -rf …; }`：群組裡混了看不懂的命令 → rc=0。
//   - `( cmd || exit 1 ) || true`：`analyzeUnit()` 看到右手邊看不懂就停下來，理由是
//     `{ V || exit 1; } || true` 的 `exit 1` 會結束整個 script（實測 rc=1）。**這個 witness
//     只對 `{ }` 成立**：subshell 的 `exit` 只結束 subshell，外層 `|| true` 接得到
//     （實測 rc42=0 / rc0=0，真的吞掉了），這支照樣不報。
//   - `printf` 的格式字串含 `%`：白名單只認「格式不含 `%` / `$` / 反引號」的形狀，
//     所以連 `printf '100%% done\n'` 這種其實安全的也一起排除（`printf '%d\n' abc` 會回 1，
//     靜態端分不出兩者）。
//   - 帶重導向的 `echo` / `printf`：`cmd || echo failed >> log` 單看這個片段真的回 0。
//     `/[<>]/` 那條 filter 是為了後面接 `grep -q failed log && exit 1` 的守衛（那時整段
//     擋得住），代價就是這一格。
//   - `cmd && <任何東西>` 而且**後面還有別的命令**：bash 的 `set -e` 對「不是 and-or list
//     最後一條」的命令免疫，於是
//         npm run verify:local:static && echo ok
//         echo done
//     rc42=0 / rc0=0 —— verify 的失敗完全不影響 step。（`&& echo ok` 自己是最後一條時
//     rc=42，擋得住；差別只在後面還有沒有東西。）這一格是 R15e 在 repo 外先跑的一份
//     更寬的組合掃描（11 context × 14 guard × 3 suffix = 462 組）掃出來的；進 repo 的
//     第 5 份語料是其中 198 組、**不含這個 guard**，它改由第 1 份語料的 M04b 釘住。
//     06ea486a / 722d4974 / a5bed542 / cfd253a4 逐版實測都漏，不是這一輪弄壞的。
//     要抓它得建模「這條 list 是不是 script 的最後一條」，跟 `||` 那半邊是不同的判準，
//     這一輪不動——多加一條偵測就多一次誣告合法 code 的機會，而前四輪死在誤報不是漏報。
//   - `set +e`：`set +e` + `npm run verify:local:static` + `echo done` → rc=0。
//     模型只讀 `set -e` 的預設狀態，script 自己關掉之後整段推論失效。
//   - shell function：`run_it() { npm run verify:local:static; }` 加 `run_it || true` → rc=0。
//     呼叫端的 `||` 跟定義端不在同一條 and-or list 上，沿 owner 往外走走不到。
//   - 背景執行：`npm run verify:local:static &` → rc=0。job control 沒有建模。
//   - `for` / `case` 沒有建模。
//   - `$( … )` / backtick 內部當成不透明字串，不下探。**沒有引號的 heredoc 內文裡的
//     `$( … )` 其實會執行**（實測 `cat <<EOF` 內文含 `$(npm run verify…)` 時 stub 真的被叫到），
//     但這支把內文整段當資料，所以一樣看不到——跟上一句同源，方向是漏報。
//
// ### 已知誤報
//
// 沒有。**這句話的範圍是下面那五份語料**，不是「所有可能的 shell」。
// R15e 拿掉的兩條（heredoc 內文被當程式碼、`printf` 任何參數都算回 0）在上面各自有
// 對應的漏報條目，不是靜悄悄消失。
// R15c 之前唯一掛帳的那條（`npm run verify:local:static; true`，bash -e 底下 rc=42）
// 在 R15d 拿掉了：它從 06ea486a 就在，但它是對合法 code 說謊，
// 而它想覆蓋的 `set +e` 那一格本來就已經在上面的已知漏報裡。
//
// ### 「報了、但 script 的 rc 不是 0」這一類，講在明處
//
//   被報的形狀是「`verify || <no-op>` 收在一條 and-or list 的結尾」。這只證明
//   **verify 的 exit code 在那裡就被丟掉了**，不證明整個 step 是綠的——script 後面
//   任何一條命令失敗，step 照樣紅：
//
//       npm run verify:local:static || true
//       some-other-command-that-fails      # ← step rc≠0，這支仍然會報
//
//   這不算說謊，因為訊息講的就是「verify 的 exit code 傳不到 step」，
//   對上面這段是真的（verify 成功或失敗，step 的結果一模一樣，差分實跑可證）。
//   訊息刻意**不**寫「step 永遠綠」，就是為了這一類。
//   如果拿「單次 rc≠0 就是不該報」當 oracle，這一類會被算成誤報——
//   所以檔頭三份語料的 oracle 用的是差分，不是單次 rc。
//
// ### 這幾張清單量到什麼程度
//
// 上面幾節是對五份語料量出來的，不是眼睛掃的。共同 oracle 是**外部 bash 實跑**：
// 把 `npm run verify:local*` 換成 PATH 裡一支 `exit $STUB_RC` 的 stub，用 GitHub 的
// 預設 shell `bash --noprofile --norc -eo pipefail` 各跑一次 `STUB_RC=42` 與 `STUB_RC=0`，
// 兩次 rc 相同 → verify 的失敗完全不影響 step → 該報；不同 → 擋得住 → 不該報。
// （只看單次 rc 會在 `V; true` 這種地方判錯方向，所以取差分。）R15e 起 stub 還會把
// 每一次呼叫記進 `$VERIFY_LOG`，所以「verify 到底有沒有被執行」也是外部量到的，
// 不是問實作——heredoc 內文那一類要靠它才判得出來。每一次都用全新的 cwd，
// 不然 `|| touch .failed` 那種把失敗記在檔案裡的守衛會被前一次的殘留讀成「吞掉了」。
//
//   1. 87 條手寫語料（54 條合法守衛 + 20 條真吞錯 + 13 條已知漏報），
//      另加 2 條「兩個 oracle 讀法不同」的。前 74 條（54 + 20）的期望值 R15e 起由
//      測試自己跑 bash 復驗（`第 1 份語料的期望值由外部 bash 復驗` 那支測試會一起檢查
//      「語料有沒有標錯邊」）；13 條已知漏報與 2 條 oracle 不一致是釘住現況，
//      反例指令寫在各自的註解裡。
//   2. repo 自己的 shell：每一支 tracked `.sh`／`.bash`（63 支）與每一個 workflow
//      `run:` block（45 個）＝ 108 個當前文，後面接一條 top-level 的 verify（必定
//      fail-closed）或 `verify || true`（必定被吞掉），兩個方向各掃一次。
//      oracle 是結構型的：一段 script 的 exit code 就是它最後一條 top-level 命令的
//      exit code，不需要執行 repo 腳本。
//   3. repo 自己的**守衛位置**：把 tracked shell 裡**每一行第一個** `||` 的右手邊原文
//      抓出來，接到 verify 後面（`verify || <repo 的守衛>`）。第 2 份只把 verify
//      **接在 repo body 後面**，repo 的守衛 idiom 從來沒有套到 verify 身上，
//      結構上看不到 CLASS A；第 3 份才會。規模：**抽出 115 種、過 `bash -n` 的 64 種**
//      （R15d 當時過濾**前**是 106 種；R15d 的檔頭與 commit message 把過濾前的數當成實跑數，灌水 1.7 倍，
//      現在這兩個數字由測試機械比對，repo 增減一條就會紅）。
//      期望值 R15e 起由外部 bash 差分產生，不再是測試檔裡自己再寫一次白名單——
//      那種寫法 expected 與 actual 同源，對「白名單漏掉一種會回非 0 的形狀」零鑑別力。
//      這一份的 bash 跑在**只有 stub 的 PATH** 下（右手邊是 repo 原文，不能真的執行
//      `rm` 之類的東西），所以 `die` / `log` / `bad` 這些片段裡沒有定義的函式一律 127；
//      它量的是「片段自己證不證得出回 0」，不是「在原檔的上下文裡回不回 0」。
//   4. heredoc 形狀矩陣（48 條）與 `printf` 白名單邊界（8 條擋得住 + 5 條真吞錯 + 2 條
//      已知漏報 = 15 條），R15e 新增。
//      期望值全部由外部 bash + 記帳 stub 產生。形狀是先問「這個 class 的哪個子情形
//      最像真實用法」再挑的：tracked shell 有 24 支檔案用到 heredoc（測試機械比對；#1117 把 `scripts/backtest.sh` 的 Node heredoc 抽成 tracked module 後從 18 降為 17；#1152 新增 launch-claude.sh 與 launch-claude-interactive.test.sh 後 19；#1078 加入容量 gate 程序外測試後為 23；#1361 compose-agent-brief.sh 的 stdin marker 掃描再增為 24），用法是
//      `cat > f <<EOF` 寫檔、`cat <<'EOF'` 印使用說明、`cat >&2 <<EOF` 印錯誤、
//      `$(cat <<EOF … EOF)` 組 payload。R15d 那兩支測試只釘住「內文只有裸 verify」，
//      而那正好是複審量的六種變體裡唯一不誤報的那個。
//
//   5. context × guard × suffix 組合掃描（11 × 9 × 2 = 198 組），R15e 新增。
//      前四輪每一輪都是「複審點名一種形狀 → 補一種 pattern」，而會出事的是**組合**：
//      heredoc 前文把後面的守衛遮掉。兩個方向都斷言（誤報 0、漏報 0）。
//      （`<<<` 被誤認成 `<<`、整份 script 從此被當成內文吃掉——那是我這一輪自己寫出來的
//      bug。發現它的是 repo 外那份形狀語料的「偵測數 ≠ bash 實跑次數」那一欄：
//      誤報方向的斷言看不見它，因為症狀是**漏報**。現在 repo 裡由第 4 份的 H36b
//      （here-string 後面接真吞錯）與這一份的 ctx7 各釘一次。）
//
// 五份都是 `tests/scripts/check-workflow-readme-matches-ci.test.js` 裡的 describe，
// 會跟著測試跑（「R15d · 判準方向反轉」「R15c · 真 repo 全掃」
// 「R15d/e · repo 自己的守衛位置」「R15e · heredoc」「R15e · `printf`」
// 「R15e · context × guard × suffix」）。
//
//   - 同一個 command 出現在**兩個 step**時，`compare()` 的 `byCmd` 只留最後一個
//     來比 `if` 欄；`continue-on-error` 與吞錯是逐 step 掃的，不受影響。
//
// Run: node scripts/check-workflow-readme-matches-ci.mjs

import { isMainModule } from './lib/is-main-module.mjs'
import { readFileSync } from 'node:fs'
import YAML from 'yaml'
import process from 'node:process'

const CI = '.github/workflows/ci.yml'
const README = '.github/README-workflows.md'
const BEGIN = '<!-- ci-contract:begin -->'
const END = '<!-- ci-contract:end -->'
export const VERIFY_SEGMENT_JOBS = Object.freeze([
  'verify-static',
  'verify-tests',
  'verify-browser',
])

function targetVerifyJobNames(doc) {
  const jobs = doc?.jobs ?? {}
  if (VERIFY_SEGMENT_JOBS.some((name) => Object.hasOwn(jobs, name))) {
    for (const name of [...VERIFY_SEGMENT_JOBS, 'verify-local']) {
      if (!Object.hasOwn(jobs, name)) throw new Error(`${CI}: 找不到 ${name} job`)
    }
    return [...VERIFY_SEGMENT_JOBS, 'verify-local']
  }
  if (!jobs['verify-local']) throw new Error(`${CI}: 找不到 verify-local job`)
  return ['verify-local']
}

/**
 * 從 ci.yml 抓 verify-local（或拆成三段後的 verify-static / verify-tests / verify-browser / verify-local）底下的 `npm run verify:local*` step。
 * @returns {{command: string, if: string|null, continueOnErrorRisk: 'on'|'off'|'unknown'}[]}
 */
export function ciVerifySteps(yamlText) {
  const doc = YAML.parse(yamlText)
  const names = targetVerifyJobNames(doc)
  const steps = []
  for (const jobName of names) {
    const job = doc.jobs[jobName]
    const jobIf = job.if === undefined || job.if === null ? null : String(job.if).trim()
    // 2026-08-27 Codex R14：job 層的 `continue-on-error` 原本沒讀，
    // 只讀 step 層。job 層設 true，底下每個 step 都永遠綠。
    const jobRisk = classifyContinueOnError(job['continue-on-error'])
    // 吞錯模型建立在 `set -e` 上（見檔頭）。shell 的解析順序跟 Actions 一致：
    // step > job defaults > workflow defaults。
    const defaultShell = job?.defaults?.run?.shell ?? doc?.defaults?.run?.shell

    for (const step of job.steps || []) {
      const stepRisk = classifyContinueOnError(step?.['continue-on-error'])
      const risk =
        jobRisk === 'on' || stepRisk === 'on'
          ? 'on'
          : jobRisk === 'unknown' || stepRisk === 'unknown'
            ? 'unknown'
            : 'off'
      const riskWhere = stepRisk === 'off' ? 'job' : 'step'
      const riskRaw = riskWhere === 'job' ? job['continue-on-error'] : step['continue-on-error']
      const shell = step?.shell ?? defaultShell

      const rawRun = String(step?.run ?? '')
      for (const found of runVerifyCommands(rawRun)) {
        steps.push({
          command: found.command,
          if: step.if === undefined || step.if === null ? null : String(step.if).trim(),
          jobIf,
          continueOnErrorRisk: risk,
          continueOnErrorRaw: String(riskRaw ?? '').trim(),
          continueOnErrorWhere: riskWhere,
          shell: shell === undefined || shell === null ? null : String(shell).trim(),
          swallowed: found.swallowed,
          raw: found.raw,
        })
      }
    }
  }
  return steps
}

/**
 * `continue-on-error` 的三態分類。回 `'on'` / `'off'` / `'unknown'`。
 *
 * 2026-08-28 Codex R15(a)：上一版回 boolean，**認不得的 expression 回 `false`**，
 * 也就是「看不懂＝安全」。反例：
 *
 *     continue-on-error: ${{ github.event_name == 'pull_request' }}
 *
 * 這在 PR event 上求值成 true，step 失敗不擋 PR；checker 卻整條放行。
 * 這跟同一支檔案上一輪自己立的原則（「沒見過的形狀＝擋」）互相矛盾。
 *
 * GitHub 的 expression 在 runtime 才求值，靜態端**不可能**判定它恆假；
 * 所以只有能證明為假的形狀才回 `'off'`，其餘一律 `'unknown'`，由呼叫端當成會放行來處理。
 *
 * 注意 `${{ !cancelled() }}` 這種以前被硬編成「假」的：拿它當 `continue-on-error`，
 * 在任何沒被取消的 run 裡都是 **true**。硬編成假本身就是一個假陰性，一併拿掉。
 * （job 層 `if: ${{ !cancelled() }}` 是另一條路徑，走 `deadCondition`，不受影響。）
 */
export function classifyContinueOnError(v) {
  if (v === undefined || v === null) return 'off'
  if (v === true) return 'on'
  if (v === false) return 'off'
  const t = String(v).trim()
  if (t === '') return 'off'
  if (/^true$/iu.test(t)) return 'on'
  if (/^false$/iu.test(t)) return 'off'
  const inner = /^\$\{\{(.*)\}\}$/su.exec(t)
  if (inner) {
    const body = inner[1].trim()
    if (/^true$/iu.test(body)) return 'on'
    if (/^always\(\)$/iu.test(body)) return 'on'
    if (/^false$/iu.test(body)) return 'off'
  }
  return 'unknown'
}

/**
 * 這支 gate 的失敗傳遞模型只在 `set -e` 底下成立（見檔頭）。
 * GitHub 的預設與 `shell: bash` / `shell: sh` 都帶 `-e`；其餘一律回 false，
 * 由 `compare()` 報成「我不能對這個 shell 下判斷」而不是靜默放行。
 */
export function shellIsModeled(shell) {
  if (shell === undefined || shell === null) return true
  const s = String(shell).trim()
  return s === '' || s === 'bash' || s === 'sh'
}

// ---------------------------------------------------------------------------
// shell tokenizer + 吞錯分析
// ---------------------------------------------------------------------------

const WORD_BREAK = /[\s;|&()]/u
const SEP_AFTER_BRACE = /[\s;]/u

/**
 * 把 shell script 切成 token。**引號、註解、行接續、`( )` / `{ }` 巢狀只在這裡剝一次**，
 * 之後每一條判準都吃同一份 token 流——偵測視窗與證據視窗共用同一套剝離，
 * 才不會出現「註解裡寫了 `|| true` 被當成真的吞錯」這種事（反過來也一樣：
 * `--tag=#x` 裡的 `#` 不是註解，因為它不在詞首）。
 *
 * token = `{ kind: 'word'|'op'|'open'|'close', text, start, end, owner, match? }`
 *   - `text`：word 已去引號（`'a b'` → `a b`）；op 已正規化（`;;` → `;`）
 *   - `owner`：包住它的 open token index（`-1` = top level）
 *   - `match`：open ↔ close 的對應 index
 */
/** `$( … )` 的結束 offset（括號配對；內部不下探）。word 分支與雙引號分支共用同一份。 */
function endOfCmdSub(src, at) {
  let depth = 0
  for (let j = at + 1; j < src.length; j++) {
    if (src[j] === '(') depth++
    else if (src[j] === ')' && --depth === 0) return j + 1
  }
  return src.length
}

/**
 * 裸算術命令 `(( … ))` 的結束 offset。
 *
 * **不能直接用 `endOfCmdSub`**：那支從 `at + 1` 起算深度，因為它的 `at` 指在 `$(`
 * 的 `$` 上。裸 `((` 的 `at` 指在第一個 `(`，用同一支會少算一層，
 * 在第一個 `)` 就收工、留一個孤兒 `)` 在外面。
 * 這裡從 `at` 起算，兩個 `(` 都數得到。
 *
 * @param {string} src @param {number} at
 */
function endOfArith(src, at) {
  let depth = 0
  for (let j = at; j < src.length; j++) {
    if (src[j] === '(') depth++
    else if (src[j] === ')' && --depth === 0) return j + 1
  }
  return src.length
}

/** backtick command substitution 的結束 offset。 */
function endOfBacktick(src, at) {
  const close = src.indexOf('`', at + 1)
  return close < 0 ? src.length : close + 1
}

/** heredoc 的 delimiter 詞在哪裡結束（未被引號包住的這些字元會斷詞）。 */
const HEREDOC_DELIM_BREAK = /[\s;|&()<>]/u

/**
 * 讀 `<<` / `<<-` 後面的 delimiter。POSIX Shell Command Language §2.7.4：
 * delimiter 只做 **quote removal**、不做參數展開（`<<$D` 的 delimiter 就是字面的 `$D`，
 * 實測 `D=EOF; cat <<$D` 之後那行 `EOF` 不會結束內文）；`word` 帶引號時內文不展開，
 * 也因此不吃反斜線折行；`<<-` 額外剝掉內文與結束行的前導 **tab**（只有 tab，空白不算）。
 * @returns {{end: number, delim: string, stripTabs: boolean, quoted: boolean}}
 */
function readHeredocOp(src, at) {
  let i = at + 2
  const stripTabs = src[i] === '-'
  if (stripTabs) i++
  while (src[i] === ' ' || src[i] === '\t') i++ // `cat << EOF`：運算子與 delimiter 之間可以有空白
  let delim = ''
  let quoted = false
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') {
      quoted = true
      delim += src[i + 1] ?? ''
      i += 2
      continue
    }
    if (ch === "'") {
      quoted = true
      const close = src.indexOf("'", i + 1)
      delim += src.slice(i + 1, close < 0 ? src.length : close)
      i = close < 0 ? src.length : close + 1
      continue
    }
    if (ch === '"') {
      quoted = true
      i++
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\') {
          delim += src[i + 1] ?? ''
          i += 2
          continue
        }
        delim += src[i]
        i++
      }
      i++
      continue
    }
    if (HEREDOC_DELIM_BREAK.test(ch)) break
    delim += ch
    i++
  }
  return { end: i, delim, stripTabs, quoted }
}

/** 一行是不是以**奇數個**反斜線收尾（偶數個是跳脫過的字面反斜線，不接續）。 */
const endsWithOddBackslash = (line) => /(?:^|[^\\])(?:\\\\)*\\$/u.test(line)

/**
 * 吃掉 `pos` 之後依序排隊的每一份 heredoc 內文。
 * 結束行的判準（POSIX §2.7.4 + 實測）：整行**只有** delimiter，多一個前導或尾隨空白都不算
 * （`EOF ` 不是結束行，實測會一路吃到檔尾）；`<<-` 先剝前導 tab 再比。
 * delimiter 沒引號時，內文的 `\` + 換行會被 bash 接成同一行，於是下一行的 `EOF` 不再單獨成行
 * （實測：`foo\` 換行 `EOF` → 內文沒結束）。
 * @returns {number} 最後一份內文結束後的 offset
 */
function skipHeredocBodies(src, pos, pending) {
  let i = pos
  for (const h of pending) {
    for (;;) {
      if (i >= src.length) return src.length
      let nl = src.indexOf('\n', i)
      if (nl < 0) nl = src.length
      let line = src.slice(i, nl)
      let end = nl < src.length ? nl + 1 : src.length
      while (!h.quoted && endsWithOddBackslash(line) && end < src.length) {
        let nl2 = src.indexOf('\n', end)
        if (nl2 < 0) nl2 = src.length
        line = line.slice(0, -1) + src.slice(end, nl2)
        end = nl2 < src.length ? nl2 + 1 : src.length
      }
      i = end
      if ((h.stripTabs ? line.replace(/^\t+/u, '') : line) === h.delim) break
    }
  }
  return i
}

/**
 * @param {string} src
 * @param {[number, number][]} [bodies] 有給的話，把每一份 heredoc 內文的 `[start, end)` 推進去
 */
export function tokenizeShell(src, bodies) {
  const toks = []
  const stack = []
  const owner = () => (stack.length ? stack[stack.length - 1] : -1)
  const push = (kind, text, start, end) => {
    toks.push({ kind, text, start, end, owner: owner() })
    return toks.length - 1
  }
  const atCmdStart = () => {
    const t = toks[toks.length - 1]
    if (!t) return true
    if (t.kind === 'op' || t.kind === 'open') return true
    // `if ( … ); then` / `then { … } || true`：保留字後面也是命令起點。
    // 少了這一條，`then` 後面的 `{` 會被當成普通的詞，整個群組認不出來，
    // 收尾的 `|| true` 就跟著隱形（實測是 false negative，不是美觀問題）。
    return isReservedAt(toks, toks.length - 1)
  }
  let i = 0
  const n = src.length
  let sep = true // 前一個字元是分隔（起點／空白／換行／operator／括號）
  /** 這一行已經宣告、但內文還沒開始（要等下一個換行）的 heredoc。 */
  const pendingHeredocs = []

  while (i < n) {
    const c = src[i]
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2 // 行接續：反斜線與換行整個吃掉，前後仍是同一條命令
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i++
      sep = true
      continue
    }
    if (c === '#' && sep) {
      while (i < n && src[i] !== '\n') i++ // 註解吃到行尾（不含換行，換行照樣是分隔符）
      continue
    }
    if (c === '\n') {
      // `&&` / `||` / `|` 收尾的換行是**同一條 and-or list 的隱式接續**，不是分隔符。
      // 這跟下面已經在做的顯式接續（`\` + 換行）是同一件事的兩種寫法；上一版只剝了顯式那種，
      // 於是 `cmd ||⏎ exit 1` 的右手邊看不見（誤報），`cmd &&⏎ echo ok || true` 的
      // `|| true` 也看不見（漏報）。repo 自己就有這個寫法：deploy/install-https.sh:94,96,344,375,377
      // 五行都是 `<test> ||⏎    die "…"`（不是 `|| exit 1`——R15c 的檔頭把出處寫錯了，R15d 更正）。
      const prev = toks[toks.length - 1]
      const implicitCont =
        prev &&
        prev.kind === 'op' &&
        (prev.text === '||' || prev.text === '&&' || prev.text === '|')
      if (!implicitCont) push('op', '\n', i, i + 1)
      i++
      // 內文從**換行的下一個字元**開始，跟這個換行是不是隱式接續無關：
      // 實測 `cat <<EOF ||`⏎ 的內文照樣從下一行起算（`||` 接續的是命令，不是輸入流）。
      if (pendingHeredocs.length) {
        const bodyStart = i
        i = skipHeredocBodies(src, i, pendingHeredocs)
        if (bodies) bodies.push([bodyStart, i])
        pendingHeredocs.length = 0
      }
      sep = true
      continue
    }
    const two = src.slice(i, i + 2)
    if (two === '||' || two === '&&') {
      push('op', two, i, i + 2)
      i += 2
      sep = true
      continue
    }
    if (two === ';;') {
      push('op', ';', i, i + 2)
      i += 2
      sep = true
      continue
    }
    if (c === ';' || c === '|' || (c === '&' && src[i + 1] !== '>')) {
      push('op', c, i, i + 1)
      i++
      sep = true
      continue
    }
    // `((` 不是子 shell，是**算術命令**——讓路給下面那條把它當不透明字串吃掉的分支。
    // 沒有這個 `src[i + 1] !== '('` 的話，`(( delay = 1 << r ))` 的第一個 `(` 會在這裡
    // 被當成子 shell 開頭消耗掉，於是那條算術分支永遠走不到，位移的 `<<` 照樣被
    // 讀成 heredoc 運算子（2026-08-28：我第一版就是漏了這裡，補完算術分支還是 0 steps）。
    if (c === '(' && src[i + 1] !== '(' && sep && atCmdStart()) {
      stack.push(push('open', '(', i, i + 1))
      i++
      sep = true
      continue
    }
    if (c === ')' && stack.length && toks[stack[stack.length - 1]].text === '(') {
      const open = stack.pop()
      const idx = push('close', ')', i, i + 1)
      toks[open].match = idx
      toks[idx].match = open
      i++
      sep = true
      continue
    }
    // `{` / `}` 只有在**自己就是一個詞**的時候才是群組；`${VAR}` / `a{b,c}` 不是。
    if (c === '{' && sep && atCmdStart() && (i + 1 >= n || SEP_AFTER_BRACE.test(src[i + 1]))) {
      stack.push(push('open', '{', i, i + 1))
      i++
      sep = true
      continue
    }
    if (c === '}' && sep && stack.length && toks[stack[stack.length - 1]].text === '{') {
      const open = stack.pop()
      const idx = push('close', '}', i, i + 1)
      toks[open].match = idx
      toks[idx].match = open
      i++
      sep = true
      continue
    }

    // word
    const start = i
    let text = ''
    while (i < n) {
      const ch = src[i]
      if (ch === '\\') {
        if (src[i + 1] === '\n') {
          i += 2
          continue
        }
        text += src[i + 1] ?? ''
        i += 2
        continue
      }
      if (ch === "'") {
        const close = src.indexOf("'", i + 1)
        text += src.slice(i + 1, close < 0 ? n : close)
        i = close < 0 ? n : close + 1
        continue
      }
      if (ch === '"') {
        i++
        while (i < n && src[i] !== '"') {
          if (src[i] === '\\') {
            if (src[i + 1] === '\n') {
              i += 2
              continue
            }
            text += src[i + 1] ?? ''
            i += 2
            continue
          }
          // 雙引號**裡面**的 `$( … )` / backtick 還是 command substitution，它裡面的 `"`
          // 不是這個字串的結尾。少了這兩段，quote 狀態會從這裡起整段翻轉，後面所有 token
          // 都算錯——實例：scripts/dispatch-supervise.test.sh:85
          // `check "a" "b" "$(grep -o '"s": "[a-z]*"' f | cut -d'"' -f4)"`。
          if (src[i] === '$' && src[i + 1] === '(') {
            const end = endOfCmdSub(src, i)
            text += src.slice(i, end)
            i = end
            continue
          }
          if (src[i] === '`') {
            const end = endOfBacktick(src, i)
            text += src.slice(i, end)
            i = end
            continue
          }
          text += src[i]
          i++
        }
        i++
        continue
      }
      if (ch === '$' && src[i + 1] === '(') {
        const end = endOfCmdSub(src, i)
        text += src.slice(i, end) // command substitution 當不透明字串，不下探
        i = end
        continue
      }
      // 算術**命令** `(( … ))`：內容是算式不是命令列，而算式裡的 `<<` 是**左移**。
      //
      // 2026-08-28 複審 FP-A：沒有這一條的話，`(( delay = 1 << r ))` 的位移會被
      // `readHeredocOp()` 當成 heredoc 運算子、把 `r` 當 delimiter，
      // 從下一行起整個 run block 被吃成內文——**真的 verify step 直接消失**，
      // 於是 `compare()` 反過來誣告「README 說會跑 verify:local:static，但 ci.yml 沒有」。
      // `$(( … ))` 因為上面那條 `$(` 分支走 endOfCmdSub 當不透明字串而倖免，
      // 裸 `(( … ))` 沒有人接。兩者是同一種東西，這裡讓它們走同一條路。
      //
      // 判斷式要求下一個字元是 `(` 且**前一個不是 `$`**——`$((` 已經被上面接走了，
      // 這裡只處理裸的那種；子 shell `( … )` 不匹配，維持原行為。
      if (ch === '(' && src[i + 1] === '(' && src[i - 1] !== '$') {
        const end = endOfArith(src, i)
        text += src.slice(i, end)
        i = end
        continue
      }
      if (ch === '`') {
        const end = endOfBacktick(src, i)
        text += src.slice(i, end)
        i = end
        continue
      }
      // `<<` / `<<-` 開一份 heredoc：**delimiter 之後、下一行起的內文全是資料不是命令**
      // （POSIX §2.7.4）。運算子與 delimiter 原文照抄進這個詞（`<` 會讓 `isNoopCommand()`
      // 直接否決，形狀跟修法前一致），真正的差別是把內文登記起來、換行時整段跳過。
      // `<<<` 是 here-string（單一個詞、不吃後面的行），不能算進來——**要從這串 `<` 的
      // 第一個字元判斷**：只看 `src[i+2] !== '<'` 的話，`<<<` 的第 2、3 個 `<` 會被當成
      // 一組 `<<`，把後面那個字串當 delimiter，整份 script 從此被當成 heredoc 內文吃掉
      // （我第一版就是這樣，語料 A25 抓到：`cat <<< "…"` 之後的 verify 整條消失）。
      if (ch === '<' && src[i - 1] !== '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
        const h = readHeredocOp(src, i)
        text += src.slice(i, h.end)
        i = h.end
        pendingHeredocs.push(h)
        continue
      }
      // 重導向裡的 `&` 不是 operator：`2>&1`、`&>log`
      if (ch === '&' && text === '' && src[i + 1] === '>') {
        text += '&>'
        i += 2
        continue
      }
      if (ch === '&' && /[<>]$/u.test(text)) {
        text += '&'
        i++
        continue
      }
      if (WORD_BREAK.test(ch)) break
      text += ch
      i++
    }
    if (i === start) i++ // 防呆：不可能推進時強制前進，避免無窮迴圈
    push('word', text, start, i)
    sep = false
  }
  // 沒收尾的括號：讓掃描走到檔尾就停，不要拿 undefined 去索引
  for (const open of stack) toks[open].match = toks.length
  return toks
}

/**
 * `||` 右手邊「**確定回 0、而且什麼都沒記下來**」的命令頭。
 *
 * 2026-08-28 R15d：這是整支檔案的判準方向第一次被反轉。前四輪都在列舉
 * 「什麼算 fail-closed」（`exit 1` / `exit $?` / `{ …; exit 1; }` …），
 * 沒列到的一律當成吞錯——於是 `cmd || die "…"`、`cmd || fail`、`cmd || exit`
 * 這些**擋得住**的守衛全被誣告成「把失敗吞掉了」。判斷任意命令的 exit code
 * 不可判定，所以列舉 fail-closed 這條路走不通，只會一輪補一種形狀。
 *
 * 反過來就會收斂：只有能證明會以 0 收尾的右手邊才算吞錯，其餘一律當成擋得住。
 * 代價是漏報變多（見檔頭「已知漏報」），換到的是**在檔頭那三份語料上**對合法 code 零誤報。
 */
const LIST_SEP = new Set([';', '\n', '&'])
const TESTED_KEYWORD = new Set(['if', 'elif', 'while', 'until'])
const BLOCK_KEYWORD = new Set(['then', 'do', 'else', 'fi', 'done', 'esac', 'in'])

/** 跳過巢狀群組後的下一個 index。 */
const stepOver = (toks, j) => (toks[j].kind === 'open' ? (toks[j].match ?? toks.length) + 1 : j + 1)

/**
 * 從 `cur` 這個單位往右找**同一條 and-or list** 上接住它的第一個 `||`。
 * `&&` 與 `|` 不結束 list（`a && b || c` 裡 a 失敗照樣掉進 c）；`;` `\n` `&` 才結束。
 * @returns {number} `||` 的 token index，沒有回 -1
 */
function firstOrAfter(toks, cur) {
  let j = stepOver(toks, cur)
  while (j < toks.length) {
    const t = toks[j]
    if (t.kind === 'open') {
      j = (t.match ?? toks.length) + 1
      continue
    }
    if (t.kind === 'close') return -1
    if (t.kind === 'op') {
      if (t.text === '||') return j
      if (t.text === '&&' || t.text === '|') {
        j++
        continue
      }
      return -1
    }
    j++
  }
  return -1
}

/**
 * `j` 是不是「命令起點上的保留字」。兩個地方在用，兩個都有 mutation 證明有牙：
 *
 *   - `atCmdStart()`：`if { …; } || true; then` 裡的 `{` 要被認成群組，
 *     不然 `||` 接不到任何東西 → 真吞錯漏報。
 *   - `listStart()`：往回掃證據視窗時要停在 `then` / `fi` 前面，
 *     不然 raw 會把保留字一起印出來。
 */
function isReservedAt(toks, j) {
  const t = toks[j]
  if (t.kind !== 'word') return false
  const prev = toks[j - 1]
  const atCmdStart = !prev || prev.kind === 'op' || prev.kind === 'open'
  return atCmdStart && (TESTED_KEYWORD.has(t.text) || BLOCK_KEYWORD.has(t.text))
}

/** `cur` 所屬 and-or list 在同層的起點 token index。 */
function listStart(toks, cur) {
  let j = cur - 1
  let start = cur
  while (j >= 0) {
    const t = toks[j]
    if (t.kind === 'close') {
      // 群組整個是**一條命令**：起點要記在 `(` / `{` 上，然後跳過群組內容。
      // 只跳不記的話 `( a; b ) && npm run x` 的起點會停在 `&&`，
      // 證據視窗就從一個懸空的 operator 開始；連跳都不跳的話更糟——
      // 會走進群組裡，raw 直接印出隔壁命令的尾巴。
      start = t.match ?? 0
      j = start - 1
      continue
    }
    if (t.kind === 'open') return start
    if (t.kind === 'op' && LIST_SEP.has(t.text)) return start
    if (isReservedAt(toks, j)) return start
    start = j
    j--
  }
  return start
}

/**
 * `printf` 只有在**格式字串本身證得了不會出錯**時才算回 0。
 *
 * R15d 版是頭字比對、任何參數都當成回 0，而 docstring 自己寫的是「正常情況回 0」——
 * 白名單沒跟著那個 hedge 保守，於是誣告了擋得住的守衛。外部 bash 實測
 * （`npm run verify:local:static || <這條>`，STUB_RC=42 / 0 差分）：
 *
 *     printf '%d\n' notanumber → rc=1     printf                  → rc=2（usage error）
 *     printf '%'                → rc=1     printf '%z' x           → rc=1
 *     printf '%*d' notnum 1     → rc=1     printf "$fmt" abc（fmt='%d'）→ rc=1
 *     printf -v out '%d' abc    → rc=1     （而且 `-v` 把輸出寫進變數＝留下痕跡）
 *
 * 所以四個條件：format 這個 operand 要存在、不以 `-` 開頭（擋 `-v`）、
 * 不含 `%`（沒有轉換規格就沒有轉換錯誤）、不含 `$` 或反引號（展開後才知道是不是 `%d`，
 * 靜態端證不了）。代價是 `printf '100%% done\n'` 這種其實安全的形狀也被排除 → 漏報，
 * 方向是保守的。`echo` 不受影響：實測 `echo` / `echo -n` / `echo -e 'a\tb'` / `echo -- x` /
 * `echo "$fmt" abc`（fmt='%d'）/ `echo $(exit 3)` / `echo \`exit 3\`` 一律 rc=0
 * （命令替換的失敗不會變成 `echo` 的 exit code；`echo` 也不解讀格式）。
 */
function printfIsProvableNoop(words) {
  if (words.length < 2) return false
  const fmt = words[1]
  return !fmt.startsWith('-') && !/[%$`]/u.test(fmt)
}

/**
 * 一條命令是不是**可證明**回 0 且不留下任何痕跡。
 * 名單短是刻意的：名單外的東西一律當成「可能擋得住」，不報。
 *
 *   - `true` / `:`      —— 定義就是回 0
 *   - `echo …`          —— 沒有重導向時，寫成功就是 0
 *   - `printf …`        —— 只有 `printfIsProvableNoop()` 認得的形狀（見上）
 *   - `exit 0`          —— script 直接以 0 收尾
 *
 * 帶重導向的一律不算：`cmd || echo failed >> log` 把失敗**寫進檔案**，
 * 後面很可能 `grep -q failed log && exit 1`，那是 fail-closed（實測 rc=1）。
 */
function isNoopCommand(words) {
  if (words.length === 0) return false
  // `>` / `<` 出現在任何一個詞裡 → 這條命令有副作用，失敗可能被記在別處
  if (words.some((w) => /[<>]/u.test(w))) return false
  const head = words[0]
  if (head === 'true' || head === ':') return words.length === 1
  if (head === 'echo') return true
  if (head === 'printf') return printfIsProvableNoop(words)
  if (head === 'exit') return words.length === 2 && words[1] === '0'
  return false
}

/**
 * `j` 之後這條 and-or list 是不是就結束了。
 * 沒結束（後面還接 `&&` / `||` / `|`）就不能宣稱失敗被丟掉——
 * `V || echo x && exit 1` 的 `echo` 回 0，`&& exit 1` 照樣會跑（實測 rc=1）。
 * 群組的 `)` / `}` 不是結束，要繼續看外層有沒有人接住（`( V || true ) && exit 1`）。
 */
function endsAndOrList(toks, j) {
  while (j < toks.length) {
    const t = toks[j]
    if (t.kind === 'close') {
      j++
      continue
    }
    if (t.kind === 'op') return LIST_SEP.has(t.text)
    return false
  }
  return true
}

/** 群組（`{ … }` / `( … )`）裡**每一條**命令都是 no-op。任何看不懂的東西 → false。 */
function groupIsAllNoop(toks, openIdx) {
  const end = toks[openIdx].match ?? toks.length
  let words = []
  let seen = false
  for (let j = openIdx + 1; j < end; j++) {
    const t = toks[j]
    if (t.kind !== 'op') {
      if (t.kind !== 'word') return false // 巢狀群組 → 看不懂 → 當成擋得住
      words.push(t.text)
      continue
    }
    if (t.text !== ';' && t.text !== '\n') return false // pipeline / and-or → 看不懂
    if (words.length) {
      if (!isNoopCommand(words)) return false
      seen = true
      words = []
    }
  }
  if (words.length) {
    if (!isNoopCommand(words)) return false
    seen = true
  }
  return seen
}

/**
 * `||` 的右手邊是不是**可證明**把左邊的失敗丟掉。
 * 這個函式是整支 gate 唯一會回 `swallowed: true` 的地方，所以它的預設必須是 false：
 * 看不懂 = 不報。回 true 的只有三種形狀（單一 no-op 命令 / 全是 no-op 的群組 /
 * `exit 0`），而且必須收在 and-or list 的結尾。
 */
function orBranchSwallows(toks, from) {
  const head = toks[from]
  if (!head) return false // `||` 右手邊是空的：bash 連 parse 都不會過，不是我們該講話的地方
  if (head.kind === 'open') {
    if (!groupIsAllNoop(toks, from)) return false
    return endsAndOrList(toks, (head.match ?? toks.length) + 1)
  }
  const words = []
  let j = from
  while (j < toks.length) {
    const t = toks[j]
    if (t.kind === 'op' || t.kind === 'close') break
    if (t.kind === 'open') return false
    words.push(t.text)
    j++
  }
  if (!isNoopCommand(words)) return false
  return endsAndOrList(toks, j)
}

/**
 * 一條命令的失敗會不會傳到 script 的 exit code。**單位是命令 + 它的巢狀結構**，
 * 不是行——見檔頭「吞錯判準的單位」。
 * @returns {{swallowed: boolean, from: number, to: number}}
 */
function analyzeUnit(toks, unitStart) {
  let cur = unitStart
  // `owner` 一定小於 `cur`（open token 排在它包住的內容前面），所以往外走必定收斂，
  // 不需要人工上限——上限那條 return 只會變成沒有人走得到的裝飾。
  for (;;) {
    const or = firstOrAfter(toks, cur)
    if (or >= 0) {
      if (orBranchSwallows(toks, or + 1)) {
        return { swallowed: true, from: listStart(toks, cur), to: or + 1 }
      }
      // 右手邊看不懂 → 當成擋得住，而且**不再往外找**：`{ V || exit 1; } || true`
      // 裡的 `exit 1` 會直接結束 script，外層那個 `|| true` 根本跑不到（實測 rc=1）。
      // **這個 witness 只對 `{ }` 成立**：同一段程式碼也套在 `( V || exit 1 ) || true` 上，
      // 而 subshell 的 `exit` 只結束 subshell，外層 `|| true` 接得到（實測 rc42=0 / rc0=0
      // ——真的吞掉了，這支照樣不報）。已列進檔頭的已知漏報。
      return { swallowed: false, from: cur, to: cur }
    }
    const owner = toks[cur].owner
    if (owner < 0) return { swallowed: false, from: cur, to: cur }
    cur = owner
  }
}

/**
 * 一段 script 裡所有 heredoc **內文行**的原文（trim 過、去空行）。
 * 殘留掃描要用它把「長得像命令、其實是資料」的行排掉——內文行在 `run: |` block 裡
 * 跟真命令長得一模一樣，不排掉的話「內文提到某個 verify:local」的合法 workflow 會被報紅。
 */
export function heredocBodyLines(runText) {
  const src = String(runText ?? '')
  /** @type {[number, number][]} */
  const bodies = []
  tokenizeShell(src, bodies)
  const out = new Set()
  for (const [a, b] of bodies) {
    for (const line of src.slice(a, b).split('\n')) {
      const t = line.trim()
      if (t) out.add(t)
    }
  }
  return out
}

/**
 * 從一段 `run:` script 抓出所有 `npm run verify:local*`，並判斷各自的失敗會不會被吞掉。
 * @returns {{command: string, swallowed: boolean, raw: string}[]}
 */
/**
 * 一段 run 文字裡，讓失敗不會讓步驟紅、或讓步驟沒等結果就結束的三種寫法（ci-time-budget R6 F2）：
 * `|| <no-op>` 吞錯（判準同 `orBranchSwallows`）、`&` 背景化、`set +e`／`set +o errexit` 關掉 errexit。
 * 只數找到幾處，不判斷允不允許——允許的例外由呼叫端自己的政策決定。引號內的文字是一個詞，不會誤算。
 * @param {unknown} runText
 * @returns {{ swallow: number, background: number, errexitOff: number }}
 */
export function shellRisks(runText) {
  const toks = tokenizeShell(String(runText ?? ''))
  let swallow = 0
  let background = 0
  let errexitOff = 0
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]
    if (t.kind === 'op' && t.text === '||' && orBranchSwallows(toks, k + 1)) swallow++
    if (t.kind === 'op' && t.text === '&') background++
    if (t.kind === 'word' && t.text === 'set') {
      const next = toks[k + 1]
      if (next?.kind !== 'word') continue
      if (/^\+[a-zA-Z]*e/u.test(next.text)) errexitOff++
      else if (next.text === '+o' && toks[k + 2]?.text === 'errexit') errexitOff++
    }
  }
  return { swallow, background, errexitOff }
}

export function runVerifyCommands(runText) {
  const src = String(runText ?? '')
  const toks = tokenizeShell(src)
  const out = []
  for (let k = 0; k + 1 < toks.length; k++) {
    if (toks[k].kind !== 'word') continue
    const nodeStatic =
      toks[k].text === 'node' &&
      toks[k + 1].kind === 'word' &&
      toks[k + 1].text === 'scripts/ci-static-without-launcher.mjs'
    const arg = toks[k + 2] ?? { kind: '', text: '' }
    const npmGate =
      toks[k].text === 'npm' &&
      toks[k + 1].kind === 'word' &&
      toks[k + 1].text === 'run' &&
      arg.kind === 'word' &&
      /^(?:verify:local[\w:-]*|test:launcher-smoke)$/u.test(arg.text)
    if (!nodeStatic && !npmGate) continue
    const command = nodeStatic
      ? 'node scripts/ci-static-without-launcher.mjs'
      : `npm run ${arg.text}`
    // R15d：這裡原本是 `pipelineStart(toks, k)`，用來讓 `! cmd` 的 `!` 進得了視窗。
    // `!` 那條判準拿掉之後它就沒有牙了——換成 `k` 之後零差異（2026-08-28 當下是
    // 241 條測試 + 86 條語料；第四輪複審把 `pipelineStart` 復活獨立復驗過同一個結論。
    // 數字是當時的快照，不是承諾——會漂的數字不寫進註解當契約），
    // 所以整個函式刪掉，不留裝飾。理由：`pipelineStart` 停在任何 operator／`(` 上，
    // 而 `firstOrAfter` / `listStart` / `owner` 三個下游本來就會自己走回同一個邊界。
    const cmdStart = k
    const verdict = analyzeUnit(toks, cmdStart)
    // 證據視窗與偵測視窗共用同一份 token：raw 直接從 token 的原始 offset 切，
    // 不會把隔壁行的噪音（或註解）一起帶進訊息裡。
    const from = Math.min(verdict.from, k)
    const endTok = toks[Math.min(verdict.to, toks.length - 1)]
    const raw = src
      .slice(toks[from].start, Math.max(endTok.end, toks[k + (nodeStatic ? 1 : 2)].end))
      .replace(/\s+/gu, ' ')
      .trim()
    out.push({ command, swallowed: verdict.swallowed, raw })
  }
  return out
}

/**
 * fail-closed 殘留掃描：verify-local job 的原始 YAML 區塊裡，**長得像命令**且提到
 * `verify:local` 的行（`run:` 那一行，或縮排 ≥8 的 `npm run …`），都必須有對應的
 * 已解析 step。parser 漏了什麼要叫出來，不能靜默放行。
 * 兩條 filter 是刻意的：沒有它們，`if:` 條件、YAML 註解、散文都會被算成「殘留」。
 */
export function unparsedVerifyLines(yamlText, parsedSteps) {
  const hasSegments = VERIFY_SEGMENT_JOBS.some((name) =>
    new RegExp(`^[ \\t]*${name}:[ \\t]*$`, 'mu').test(yamlText)
  )
  const targetNames = hasSegments ? [...VERIFY_SEGMENT_JOBS, 'verify-local'] : ['verify-local']
  const seen = new Set(parsedSteps.map((s) => s.command))
  const heredocLines = new Set()
  try {
    const doc = YAML.parse(yamlText)
    for (const name of targetNames) {
      for (const st of doc?.jobs?.[name]?.steps ?? []) {
        if (typeof st?.run !== 'string') continue
        for (const l of heredocBodyLines(st.run)) heredocLines.add(l)
      }
    }
  } catch {
    /* 這支的職責是掃殘留，不是驗 YAML；解析失敗由 ciVerifySteps 那邊報 */
  }
  const leftovers = []
  for (const jobName of targetNames) {
    const m = new RegExp(`^([ \\t]*)${jobName}:[ \\t]*$`, 'mu').exec(yamlText)
    if (!m) {
      throw new Error(
        `${CI}: 找不到 ${jobName} job。這支 gate 靠它定位掃描範圍，` +
          '找不到就不能假裝「沒有殘留」——那是把漏檢報成通過。'
      )
    }
    const indent = m[1].length
    const start = m.index
    const rest = yamlText.slice(start)
    const nextJob = rest.slice(1).search(new RegExp(`\\n {${indent}}[a-z][\\w-]*:[ \\t]*\\n`, 'u'))
    const block = nextJob > 0 ? rest.slice(0, nextJob + 1) : rest
    for (const line of block.split('\n')) {
      const hit =
        /\b(?:npm run (?:verify:local[\w:-]*|test:launcher-smoke)|node scripts\/ci-static-without-launcher\.mjs)/u.exec(
          line
        )
      if (!hit) continue
      if (
        !/^\s*(?:-\s*)?run:/u.test(line) &&
        !/^\s{8,}(?:npm run|node scripts\/ci-static-without-launcher\.mjs)/u.test(line)
      )
        continue
      if (seen.has(hit[0])) continue
      if (heredocLines.has(line.trim())) continue
      leftovers.push(line.trim())
    }
  }
  return leftovers
}

/** `if` 是不是恆假／自相矛盾——兩邊字串一致但條件永遠不成立，CI 等於沒跑。 */
export function deadCondition(cond) {
  if (cond == null) return null
  const c = String(cond).trim()
  if (/^false$/iu.test(c)) return '常數 false'
  if (/^\$\{\{\s*!?\s*false\s*\}\}$/u.test(c))
    return /!/u.test(c) ? null : '常數 false（expression 型）'
  if (/^\$\{\{\s*(?:0|''|"")\s*\}\}$/u.test(c)) return '常數 falsy（expression 型）'
  const eqs = [...c.matchAll(/([\w.-]+)\s*==\s*'([^']*)'/gu)]
  const byVar = new Map()
  for (const [, name, val] of eqs) {
    if (!byVar.has(name)) byVar.set(name, new Set())
    byVar.get(name).add(val)
  }
  if (!/\|\|/u.test(c)) {
    for (const [name, vals] of byVar) {
      if (vals.size > 1)
        return `同一個 output \`${name}\` 被 AND 成互斥的值（${[...vals].join(' / ')}）`
    }
  }
  return null
}

/**
 * 解析 marker 之間的契約表。
 * @returns {{command: string, run: boolean, if: string}[]}
 */
export function readmeContract(mdText) {
  const a = mdText.indexOf(BEGIN)
  const b = mdText.indexOf(END)
  if (a < 0 || b < 0 || b < a) throw new Error(`${README}: 找不到 ${BEGIN} / ${END} 區塊`)
  // 只能有一組 marker。原本只取第一組，於是在檔案後面再貼一組講相反話的表
  // 完全不會被看到——讀者看得到後面那組，gate 只讀前面那組。
  if (mdText.indexOf(BEGIN, a + BEGIN.length) >= 0 || mdText.indexOf(END, b + END.length) >= 0) {
    throw new Error(
      `${README}: 出現多組 ${BEGIN} / ${END}。只允許一組——` +
        '多組會讓「gate 讀到的」與「人看到的」是不同的表。'
    )
  }
  const rows = []
  for (const line of mdText.slice(a + BEGIN.length, b).split('\n')) {
    // 只在**未被跳脫**的 `|` 上切；表格內的 `\|` 是 `if` 條件裡的 `||`，不是欄位邊界。
    // （第一版用 split('|')，於是 `a || b` 被切成兩欄，gate 立刻抓到自己讀錯。）
    const cells = line.split(/(?<!\\)\|/u).map((c) => c.trim())
    if (cells.length < 5) continue
    const [, cmd, run, cond] = cells
    if (!/^`(?:npm run |node scripts\/ci-static-without-launcher\.mjs`)/u.test(cmd)) continue
    // `run` 欄只認 YES / NO。原本是 `run.toUpperCase() === 'YES'`——**任何看不懂的字
    // 都靜默變成 NO**。於是把 YES 改成 MAYBE（而 CI 也真的沒那個 step）全綠通過：
    // 契約表寫了一個含糊值，gate 自己決定它是「不跑」。這是 normalize-vs-enumerate
    // 的經典破口：不認得的形狀 default 到 pass。
    const flag = run.toUpperCase()
    if (flag !== 'YES' && flag !== 'NO') {
      throw new Error(
        `${README}: \`${cmd}\` 那一列的「CI 會跑嗎」欄是 \`${run}\`——只接受 YES / NO。` +
          '含糊的值會被當成 NO，等於用一個看不懂的字關掉一條 gate。'
      )
    }
    rows.push({
      command: cmd.replace(/^`|`$/gu, ''),
      run: flag === 'YES',
      if: cond.replace(/^`|`$/gu, '').replace(/\\\|/gu, '|'),
    })
  }
  return rows
}

export function compare(yamlText, mdText) {
  const problems = []
  const steps = ciVerifySteps(yamlText)
  const rows = readmeContract(mdText)

  for (const leftover of unparsedVerifyLines(yamlText, steps)) {
    problems.push(
      `${CI}: verify-local job 裡有一行提到 verify:local 但沒被解析成 step —— ${leftover}`
    )
  }
  for (const s2 of steps) {
    const dead = deadCondition(s2.if)
    if (dead)
      problems.push(
        `\`${s2.command}\` 的 if 永遠不成立（${dead}）——兩邊字串一致也沒用，CI 不會跑它`
      )
    const deadJob = deadCondition(s2.jobIf)
    if (deadJob) {
      problems.push(
        `verify-local **整個 job** 的 if 永遠不成立（${deadJob}）——step 的 if 再正確也不會跑`
      )
    }
    if (s2.swallowed) {
      problems.push(
        `\`${s2.command}\` 的失敗在 run 裡就被 \`||\` 右手邊的 no-op 吞掉了` +
          '（`|| true` / `|| :` / `|| echo …` / `|| exit 0` 之類）——' +
          'verify 的 exit code 傳不到 step，這個 step 擋不住 verify 失敗：' +
          `\n        ${s2.raw}`
      )
    }
    // 2026-08-28 R15b：這一段原本掛在下面的 `for (const row of rows)` 迴圈裡，
    // 而那裡是用 `byCmd` 取 step —— 同一個 command 有兩個 step 時只留最後一個，
    // 風險在前面那個 step 上就整條看不到。continue-on-error 是**每個 step 自己的**
    // 屬性，就該逐 step 掃。
    if (s2.continueOnErrorRisk === 'on') {
      problems.push(`\`${s2.command}\` 在 ci.yml 有 \`continue-on-error: true\`——它失敗不會擋 PR`)
    } else if (s2.continueOnErrorRisk === 'unknown') {
      problems.push(
        `\`${s2.command}\` 的 ${s2.continueOnErrorWhere} 層 continue-on-error 是 ` +
          `\`${s2.continueOnErrorRaw}\`——` +
          '**這個 expression 我看不懂，所以當成「會放行」來處理**：' +
          'GitHub 要到 runtime 才求值，它在某些 event／狀態下可以是 true，' +
          '那時這個 step 失敗不會擋 PR，而靜態檢查沒有辦法反證。' +
          '要嘛拿掉它（或寫成字面 false），要嘛把這個 expression 加進 ' +
          '`classifyContinueOnError()` 的已知恆假清單並附上理由。'
      )
    }
    if (!shellIsModeled(s2.shell)) {
      problems.push(
        `\`${s2.command}\` 的 step 指定了 \`shell: ${s2.shell}\`——` +
          '**吞錯判準假設 GitHub 預設的 `bash -eo pipefail`（`set -e` 開著）**，' +
          '換掉 shell 之後「哪些寫法會吞掉失敗」整組都不一樣，靜態端沒辦法反證。' +
          '要嘛改回預設 shell，要嘛先把這個 shell 的失敗語意補進 `shellIsModeled()`。'
      )
    }
  }
  if (steps.length === 0) problems.push(`${CI}: verify-local job 裡找不到任何 verify:local* step`)
  if (rows.length === 0) problems.push(`${README}: 契約表是空的`)

  const byCmd = new Map(steps.map((s) => [s.command, s]))

  for (const row of rows) {
    const step = byCmd.get(row.command)
    if (row.run && !step) {
      problems.push(`${README} 宣告 CI 會跑 \`${row.command}\`，但 ci.yml 沒有這個 step`)
      continue
    }
    if (!row.run) {
      if (step) problems.push(`${README} 宣告 \`${row.command}\` 不在 CI 跑，但 ci.yml 有這個 step`)
      continue
    }
    const actual = step.if ?? ''
    if (actual !== row.if) {
      problems.push(
        `\`${row.command}\` 的 if 條件不一致：\n` +
          `        ci.yml  : ${actual || '(無)'}\n` +
          `        README  : ${row.if || '(無)'}`
      )
    }
  }

  const declared = new Set(rows.map((r) => r.command))
  for (const s of steps) {
    if (!declared.has(s.command)) {
      problems.push(
        `${README} 的契約表沒提到 CI 會跑 \`${s.command}\`（條件：${s.if ?? '無條件'}）`
      )
    }
  }
  return problems
}

if (isMainModule(import.meta.url)) {
  const problems = compare(readFileSync(CI, 'utf8'), readFileSync(README, 'utf8'))
  if (problems.length === 0) {
    console.log(
      '[check-workflow-readme-matches-ci] OK — README 契約表與 ci.yml 的 command / run / if 逐欄一致。'
    )
    process.exit(0)
  }
  console.error('[check-workflow-readme-matches-ci] FAIL:\n')
  for (const p of problems) console.error(`  - ${p}`)
  process.exit(1)
}

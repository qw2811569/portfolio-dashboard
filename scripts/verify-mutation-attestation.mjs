#!/usr/bin/env node
// @ts-check
//
// mutation attestation 的**受版控** verifier。
//
// 為什麼要有這一支（Codex R45 · R47 的 trust root blocker）：
// 產生證據的整套工具（runner / make-d8 / gate 自測 / provenance 檢查）都住在
// 被 gitignore 的 `.tmp/crawl4ai/`。那表示「工具被換掉」不會出現在任何 diff 裡，
// 而「D8 說它自己驗過了」只是**工具自己說自己沒問題**。
//
// 這支的規則是：**只信 bundle 裡的檔案，不信任何 `.tmp/` 的東西**。
// 它自己住在版控裡、跑在 CI 的 required check 上，所以要換掉它必須改一個 tracked 檔。
//
// 用法：node scripts/verify-mutation-attestation.mjs --bundle <evidence dir>
//
// bundle 裡預期有（前綴由 `*-observed.txt` 推導）：
//   <p>observed.txt <p>caller-exit.txt <p>stages.tsv <p>mutation-receipts.jsonl
//   <p>d8.json <p>final-ignored.txt <p>final-tracked-status.txt <p>evidence-digest.txt
//   <p>provenance.log <p>vitest-full.log <p>eslint.log 以及各階段的 <p><stage>.log
import { readFileSync, existsSync, readdirSync, statSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { formatTaipeiDate } from '../src/lib/datetime.js'

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  return i === -1 ? null : process.argv[i + 1]
}

// ── 外部釘住的期望值（Codex R48 · P0）────────────────────────────────────
// 只驗「bundle 內部自洽」是**schema checker**，不是 trust root：
// 偽造一份自洽的 bundle（148 條縮成一筆 FAKE1、base/tree 全改假、
// 再把 digest 重算一次）照樣 exit 0——實測成立。
// 期望值必須從**外面**傳進來，因為 bundle 是被驗的一方，它說什麼都不算數。
const expectCandidate = arg('candidate')
const expectBase = arg('base')
const expectTree = arg('tree')
const expectDigest = arg('expected-digest')
const expectCases = arg('expected-cases')

const schemaOnly = process.argv.includes('--schema-only')

const bundle = arg('bundle')
if (!bundle || !existsSync(bundle)) {
  console.error(`ABORT: 需要 --bundle <目錄>（收到 ${JSON.stringify(bundle)}）`)
  process.exit(2)
}

/** git blob sha1，自己算，不呼叫 git——CI 上不保證 cwd 是 repo。 */
const blobSha = (file) => {
  const b = readFileSync(file)
  return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex')
}

// ⚠️ 用 `lstat` 不是 `stat`：`stat` 會跟著 symlink 走，於是 bundle 裡放一個
// 指向 `/etc/hosts` 的 top-level symlink 會被當成普通檔案讀進來（Codex R48 實測）。
// bundle 裡不接受 symlink，也不接受子目錄——攤平的一層才數得清。
const entries = readdirSync(bundle, { withFileTypes: true })
const symlinks = entries.filter((e) => e.isSymbolicLink()).map((e) => e.name)
const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
const files = entries.filter((e) => e.isFile()).map((e) => e.name)
const observedName = files.find((f) => /observed\.txt$/.test(f))
if (!observedName) {
  console.error('ABORT: bundle 裡沒有 *-observed.txt —— 推不出這一輪的前綴')
  process.exit(2)
}
const prefix = observedName.slice(0, observedName.length - 'observed.txt'.length)
const P = (suffix) => path.join(bundle, `${prefix}${suffix}`)
const read = (suffix) => readFileSync(P(suffix), 'utf8')

// ⚠️ 沒有外部錨點時，這支只是 schema checker——它能證明 bundle 內部自洽，
// **不能**證明那份 bundle 講的是真的。偽造一份自洽的（case 縮成一筆、
// base/tree 改假、digest 重算）照樣通過（Codex R48 實測）。
// 所以預設要求外部釘住的值；要跑弱模式必須顯式說出來。
// ⚠️ `--candidate` 從「建議」升成**必填**：少了它，這份 bundle 綁不到任何一顆 commit——
// base/tree 對得上只證明「起點與內容對」，不證明「這是那一顆 candidate」。
const digestAck = process.argv.includes('--digest-not-pinned')
if (!schemaOnly && !(expectBase && expectTree && expectCases && expectCandidate)) {
  console.error(
    'ABORT: 缺少外部錨點。attestation 模式需要 --base / --tree / --expected-cases / --candidate。\n' +
      '       只想驗內部自洽請顯式加 --schema-only —— 那不是 attestation，' +
      '它證明不了 bundle 講的是真的。'
  )
  process.exit(2)
}

// ⚠️ `--expected-digest` 缺席**不是**中性的：沒有外部釘住的 digest，
// 「改內容再重算 digest」這條路是開著的。它可以合法地缺席（同一輪自己算的 digest
// 拿來釘自己等於沒釘），但那要**明講**，不能靜默混進 ATTESTED。
if (!schemaOnly && !expectDigest && !digestAck) {
  console.error(
    'ABORT: 沒有 --expected-digest。缺了它，「改 bundle 內容再重算 digest」不會被擋。\n' +
      '       這一輪的 digest 無法自我釘住時，請顯式加 --digest-not-pinned，\n' +
      '       輸出會標示這份 attestation **沒有**涵蓋 digest 的外部釘定。'
  )
  process.exit(2)
}

const fail = []
if (symlinks.length) fail.push(`bundle 裡有 symlink（不接受）：${symlinks.slice(0, 5).join(', ')}`)
if (dirs.length) fail.push(`bundle 裡有子目錄（不接受，攤平的一層才數得清）：${dirs.slice(0, 5).join(', ')}`)
const need = (suffix) => {
  if (!existsSync(P(suffix))) { fail.push(`缺必備檔案：${prefix}${suffix}`); return false }
  return true
}

// ── 1. 觀測檔：status、runner_exit、無重複 key ──────────────────────────
/** @type {Record<string,string>} */
const observed = {}
if (need('observed.txt')) {
  for (const line of read('observed.txt').split('\n')) {
    const m = /^([a-z_]+)=(.*)$/.exec(line)
    if (!m) continue
    if (Object.prototype.hasOwnProperty.call(observed, m[1])) {
      fail.push(`觀測檔有重複的 key「${m[1]}」—— 兩個互相矛盾的宣稱不能取其一`)
    }
    observed[m[1]] = m[2]
  }
  if (observed.status !== 'complete') fail.push(`觀測檔 status=${observed.status ?? '(缺)'}，不是 complete`)
  if (observed.runner_exit !== '0') fail.push(`觀測檔 runner_exit=${observed.runner_exit ?? '(缺)'}，不是 0`)
}

// ── 2. caller-exit 要跟觀測檔講一樣的話 ────────────────────────────────
if (need('caller-exit.txt')) {
  const ce = read('caller-exit.txt').trim()
  if (!/^\d+$/.test(ce)) fail.push(`caller-exit.txt 不是單一 exit code：${JSON.stringify(ce)}`)
  else if (ce !== String(observed.runner_exit)) {
    fail.push(`caller-exit=${ce} 與觀測檔的 runner_exit=${observed.runner_exit} 不一致`)
  }
}

// ── 3. stages：完整序列、全 0、log sha 對得上實際檔案 ────────────────────
const EXPECTED_STAGES = [
  'provenance', 'mutation', 'vitest-full', 'eslint',
  'provenance-selftest', 'gate-selftest', 'd8',
]
if (need('stages.tsv')) {
  const rows = read('stages.tsv').split('\n').filter((l) => l.trim()).map((l) => l.split('\t'))
  const names = rows.map((r) => r[0])
  if (names.join('|') !== EXPECTED_STAGES.join('|')) {
    fail.push(`階段序列不符：實際 ${names.join(' → ')}；預期 ${EXPECTED_STAGES.join(' → ')}`)
  }
  for (const r of rows) {
    if (r.length < 3) { fail.push(`階段 ${r[0]} 欄位不足三欄`); continue }
    if (r[1].trim() !== '0') fail.push(`階段 ${r[0]} 的 exit=${r[1]}，不是 0`)
    const lg = P(`${r[0]}.log`)
    if (!existsSync(lg)) { fail.push(`階段 ${r[0]} 沒有對應的 log 檔`); continue }
    // `d8` 自己那份 log 在 D8 執行的當下還在寫，所以它記的 sha 必然是舊的；
    // 整包的封存由 evidence-digest 負責（下面第 7 條）。
    if (r[0] === 'd8') continue
    const actual = blobSha(lg)
    if (actual !== r[2].trim()) {
      fail.push(`階段 ${r[0]} 記的 log sha=${r[2].trim().slice(0, 12)}… 與實際 ${actual.slice(0, 12)}… 不符`)
    }
  }
}

// ── 4. 收據：結構嚴格 + 逐列重算 ────────────────────────────────────────
const HEX40 = /^[0-9a-f]{40}$/
if (need('mutation-receipts.jsonl')) {
  /** @type {any[]} */
  let rows = []
  try {
    rows = read('mutation-receipts.jsonl').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  } catch (e) {
    fail.push(`收據有行不是合法 JSON：${String(e).slice(0, 80)}`)
  }
  const pre = rows.filter((r) => r.record === 'preflight')
  const post = rows.filter((r) => r.record === 'postflight')
  const cases = rows.filter((r) => r.id)
  if (pre.length !== 1) fail.push(`preflight 必須恰好 1 筆，實際 ${pre.length}`)
  if (post.length !== 1) fail.push(`postflight 必須恰好 1 筆，實際 ${post.length}`)
  if (!cases.length) fail.push('收據裡一筆 case 都沒有')
  // ⚠️ 「postflight 宣告的分母 == 實際列數」擋不住「兩邊一起改小」：
  // 148 條縮成一筆 FAKE1、postflight 也改成 1/1，內部完全自洽（Codex R48 實測）。
  // 真正的錨點只能從外面來。
  if (expectCases && cases.length !== Number(expectCases)) {
    fail.push(`case 列數 ${cases.length} 與外部釘住的 ${expectCases} 不符 —— 收據被截斷且兩邊一起改小也會現形`)
  }
  const q = post[0] ?? {}
  for (const f of ['unexpected_failures', 'baseline_skipped', 'global_dirty_count_after']) {
    if (typeof q[f] !== 'number') fail.push(`postflight 的 ${f} 不是數字（缺欄位不是通過）`)
    else if (q[f] !== 0) fail.push(`postflight 的 ${f}=${q[f]}，不是 0`)
  }
  const killedDecl = /^(\d+)\/(\d+)$/.exec(String(q.killed ?? ''))
  if (!killedDecl) fail.push(`postflight 的 killed 不是 N/M：${q.killed}`)
  else {
    if (Number(killedDecl[2]) !== cases.length) {
      fail.push(`收據被截斷：postflight 宣告 ${killedDecl[2]} 筆，實際 ${cases.length} 筆`)
    }
    if (killedDecl[1] !== killedDecl[2]) fail.push(`killed=${q.killed}，不是全殺`)
  }
  const ids = new Set()
  for (const c of cases) {
    if (ids.has(c.id)) fail.push(`case ID 重複：${c.id}`)
    ids.add(c.id)
    for (const f of ['sha_before', 'sha_mutated', 'sha_restored']) {
      if (!HEX40.test(String(c[f] ?? ''))) fail.push(`case ${c.id} 的 ${f} 不是 40 位 hex`)
    }
    if (c.sha_before === c.sha_mutated) fail.push(`case ${c.id} 的檔案根本沒被改`)
    if (c.sha_before !== c.sha_restored) fail.push(`case ${c.id} 沒有還原`)
    if (c.restored_ok !== true) fail.push(`case ${c.id} 的 restored_ok 不是 true`)
    if (c.verdict !== 'KILLED') fail.push(`case ${c.id} 的 verdict=${c.verdict}`)
    if (typeof c.expect_sig !== 'string' || !c.expect_sig.trim()) {
      fail.push(`case ${c.id} 沒有 expect_sig`)
    }
    // 逐列重算：宣告的那支測試要在失敗清單裡，token 要在它自己的訊息裡。
    if (!Array.isArray(c.failed_msgs)) { fail.push(`case ${c.id} 沒有 failed_msgs`); continue }
    const pairs = c.failed_msgs.filter((e) => e && typeof e === 'object')
    const gateOnly = !c.expect_test
    if (gateOnly) {
      const gm = pairs.filter((e) => e.test === '(gate)').flatMap((e) => e.msgs || [])
      if (!gm.some((m) => String(m).includes(c.expect_sig))) {
        fail.push(`case ${c.id}（gate-only）的 gate 訊息裡找不到宣告的 token`)
      }
    } else {
      const hit = pairs.filter((e) => e.test === c.expect_test)
      if (!hit.length) fail.push(`case ${c.id} 宣告的測試不在失敗清單裡`)
      else if (!hit.some((e) => (e.msgs || []).some((m) => String(m).includes(c.expect_sig)))) {
        fail.push(`case ${c.id} 宣告的測試紅了，但訊息裡沒有宣告的 token`)
      }
    }
  }
}

// ── 5b. 受版控的污染 policy（PR-0c）──────────────────────────────────────
// policy 決定「什麼算違規」。它住在 `.tmp/`（gitignore）的話，改判準不留痕跡。
// 這裡從**版控裡**讀，並且驗 exact `(category, path)`、cardinality 與 expiry。
// `--policy` 讓自測指向它自己的最小 policy。
//
// ⚠️ 預設路徑**不能**用 `process.cwd()`：這支是拿 `--bundle` 去驗別處產生的 bundle，
// 它的 cwd 不必然是被驗的那棵樹。從 repo root 以外呼叫就讀不到 policy——
// 而舊版讀不到時是 `existsSync` 沒中就**靜默當成空 policy**，於是每一條合法路徑
// 都被報成「policy 沒有列」，錯誤訊息把人指去查 policy 內容，
// 真正的問題卻是根本沒讀到（實測：九條全被誤報）。
//
// policy 與 verifier 是同一份出貨單位（同一個 commit 決定「什麼算違規」與「怎麼驗」），
// 所以預設路徑跟著**這支腳本自己**走，不跟著呼叫者的 cwd 走。
const POLICY_PATH =
  arg('policy') ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../config/ignored-pollution-policy.tsv')
if (!existsSync(POLICY_PATH)) {
  // 決定「什麼算違規」的檔案不見了，就沒有任何判準可言。空 policy 不是保守的預設：
  // 沒有 ignored 改動的 bundle 會**直接通過**，而且沒有任何訊號。
  console.error(`ABORT: 找不到污染 policy：${POLICY_PATH}`)
  process.exit(2)
}
/** @type {Array<{cat:string,dir:string|null,base:RegExp|null,full:string|null,issue:string,expiry:string,max:number}>} */
const policy = []
{
  for (const line of readFileSync(POLICY_PATH, 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const [cat, matcher, issue, expiry, max] = line.split('\t')
    if (!cat || !matcher) continue
    let dir = null, base = null, full = null
    if (matcher.startsWith('path:')) full = matcher.slice(5)
    else {
      const m = /^dir:([^|]+)\|base:(.+)$/.exec(matcher)
      if (m) { dir = m[1]; base = new RegExp(m[2]) }
    }
    policy.push({ cat, dir, base, full, issue: issue ?? '', expiry: expiry ?? '', max: Number(max) || 0 })
  }
}
const policyMatch = (cat, p) =>
  policy.find((e) => {
    if (e.cat !== cat) return false
    if (e.full) return e.full === p
    if (!e.dir || !e.base) return false
    // 固定目錄 + **單層** basename：`dir/a/b.json` 不算 `dir` 底下的單層。
    const d = path.posix.dirname(p)
    return d === e.dir && e.base.test(path.posix.basename(p))
  })

// ── 5. hygiene：count 與 path 互算、.tmp/ 外零新增零刪除、無 untracked ────
if (need('final-ignored.txt')) {
  const t = read('final-ignored.txt')
  const kv = Object.fromEntries(t.split('\n').filter((l) => l.includes('\t')).map((l) => l.split('\t')))
  for (const [ck, pk] of [['added_outside_tmp', 'added_path'],
                          ['removed_outside_tmp', 'removed_path'],
                          ['modified_outside_tmp', 'modified_path']]) {
    if (kv[ck] === undefined) { fail.push(`final-ignored 缺 ${ck}`); continue }
    const n = t.split('\n').filter((l) => l.startsWith(`${pk}\t`)).length
    if (Number(kv[ck]) !== n) fail.push(`${ck}=${kv[ck]} 但 ${pk} 有 ${n} 行 —— 對不起來`)
  }
  // 逐條比對 policy：清單外一律擋、cardinality 超過擋、過期擋、清單列了卻沒發生也擋。
  // policy 的 expiry 是台北日曆、含到期日當天（followups #25）：到期日當天仍有效，翌日台北 00:00 起擋。
  // 舊碼比 UTC 日，台北 00:00–08:00 還把昨天到期的條目當有效。
  const today = formatTaipeiDate(new Date())
  /** @type {Record<string, number>} */
  const hits = {}
  for (const [cat, pk] of [['added', 'added_path'], ['removed', 'removed_path'], ['modified', 'modified_path']]) {
    const paths = t.split('\n').filter((l) => l.startsWith(`${pk}\t`)).map((l) => l.split('\t')[1])
    for (const p of paths) {
      if (p.startsWith('.tmp/')) continue
      const e = policyMatch(cat, p)
      if (!e) { fail.push(`${cat} 了 policy 沒有列的 ignored 檔：${p}`); continue }
      const key = `${e.cat}|${e.full ?? `${e.dir}|${e.base}`}`
      hits[key] = (hits[key] ?? 0) + 1
      if (e.expiry && e.expiry < today) {
        fail.push(`policy 條目已過期（${e.expiry}，台北今天 ${today}，追蹤單 ${e.issue}）：${p}`)
      }
    }
  }
  for (const e of policy) {
    const key = `${e.cat}|${e.full ?? `${e.dir}|${e.base}`}`
    const n = hits[key] ?? 0
    if (n > e.max) fail.push(`policy 條目 ${key} 允許 ${e.max} 筆，實際 ${n} 筆 —— cardinality 也是不變式`)
    if (n === 0) fail.push(`policy 條目 ${key} 這一輪零命中 —— 過期的條目會讓人以為還有東西沒修`)
  }
}
if (need('final-tracked-status.txt')) {
  const lines = read('final-tracked-status.txt').split('\n').filter((l) => l.trim())
  const dirty = lines.filter((l) => !l.trim().startsWith('??'))
  if (dirty.length) fail.push(`跑完之後還有 ${dirty.length} 個 tracked 檔是 dirty`)
  const untracked = lines
    .filter((l) => l.trim().startsWith('??'))
    .map((l) => l.trim().slice(2).trim())
    .filter((p) => p && !p.startsWith('.tmp/'))
  if (untracked.length) fail.push(`跑完之後多了 ${untracked.length} 個 .tmp/ 外的 untracked 檔`)
}

// ── 6. D8 收據本身 ────────────────────────────────────────────────────
if (need('d8.json')) {
  let d8 = /** @type {any} */ ({})
  try { d8 = JSON.parse(read('d8.json')) } catch { fail.push('d8.json 不是合法 JSON') }
  // D8 的宣告必須讀回對帳，否則證據在 D8 之後被改、再重算 digest 仍會通過（#1086）。
  // 欄位必填且非空，不能讓被驗方靠刪欄位關掉檢查；schema-only 也要驗內部自洽。
  // 不要求涵蓋每個 bundle 檔：d8.json 自己、evidence-digest.txt 等是在 D8 之後才產生。
  const hashes = d8.artifact_hashes
  if (!Object.prototype.hasOwnProperty.call(d8, 'artifact_hashes')) {
    fail.push('d8.json 缺 artifact_hashes —— 缺欄位不等於通過')
  } else if (hashes === null || typeof hashes !== 'object' || Array.isArray(hashes) ||
             Object.getPrototypeOf(hashes) !== Object.prototype) {
    const kind = hashes === null ? 'null' : Array.isArray(hashes) ? '陣列' : typeof hashes
    fail.push(`d8.json 的 artifact_hashes 不是 plain object（收到 ${kind}）`)
  } else if (!Object.keys(hashes).length) {
    fail.push('d8.json 的 artifact_hashes 是空物件 —— 必須至少宣告一份證據')
  } else {
    for (const [name, sha] of Object.entries(hashes)) {
      if (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || name.startsWith('.')) {
        fail.push(`d8 artifact_hashes 的 key 不是 bundle 內的單層檔名：${JSON.stringify(name)}`)
        continue
      }
      // 不接受隱式型別轉換；宣告必須是恰好 40 位的小寫 hex 字串。
      if (typeof sha !== 'string' || sha.length !== 40 || !HEX40.test(sha)) {
        fail.push(`d8 artifact_hashes 的 ${name} 不是 40 位小寫 hex`)
        continue
      }
      const file = path.join(bundle, name)
      // 先 lstat 再讀 bytes，不能跟著 symlink 讀到 bundle 外，也不能把目錄當檔案。
      let info
      try { info = lstatSync(file) } catch (e) {
        fail.push(`d8 artifact_hashes 列的檔案不存在或無法檢查：${name}（${String(e).slice(0, 120)}）`)
        continue
      }
      if (!info.isFile()) {
        fail.push(`d8 artifact_hashes 列的不是一般檔案（不接受 symlink、目錄）：${name}`)
        continue
      }
      try {
        const actual = blobSha(file)
        if (actual !== sha) {
          fail.push(`d8 artifact_hashes 對不上：${name} 宣告 ${sha.slice(0, 12)}… 實際 ${actual.slice(0, 12)}…`)
        }
      } catch (e) {
        fail.push(`d8 artifact_hashes 無法讀取檔案：${name}（${String(e).slice(0, 120)}）`)
      }
    }
  }
  // ── 外部釘住的值：bundle 說什麼都不算數，要跟外面給的比 ──────────────
  if (expectBase && String(d8.base) !== expectBase) {
    fail.push(`d8.json 的 base=${String(d8.base).slice(0, 12)}… 與外部釘住的 ${expectBase.slice(0, 12)}… 不符`)
  }
  if (expectTree && String(d8.tree) !== expectTree) {
    fail.push(`d8.json 的 tree=${String(d8.tree).slice(0, 12)}… 與外部釘住的 ${expectTree.slice(0, 12)}… 不符`)
  }
  // ⚠️ 舊版是 `expectCandidate && d8.candidate && …`：**把 `d8.candidate` 刪掉
  // 就跳過比對**。缺欄位不是「沒有意見」，是「這份 bundle 沒有宣告它是哪一顆」。
  if (expectCandidate) {
    if (!HEX40.test(String(d8.candidate ?? ''))) {
      fail.push('d8.json 沒有合法的 candidate —— 缺欄位不等於通過')
    } else if (String(d8.candidate) !== expectCandidate) {
      fail.push('d8.json 的 candidate 與外部釘住的不符')
    }
  }
  if (d8.base_is_origin_main !== true) fail.push('d8.json 說 base 不是 origin/main')
  if (!HEX40.test(String(d8.base ?? ''))) fail.push('d8.json 的 base 不是 40 位 hex')
  if (!HEX40.test(String(d8.tree ?? ''))) fail.push('d8.json 的 tree 不是 40 位 hex')
  if (!Number.isInteger(d8.candidate_file_count) || d8.candidate_file_count < 1) {
    fail.push('d8.json 的 candidate_file_count 不合法')
  }
  // `runner_exit_observed_by_caller` 住在 `runner` 這個子物件裡。
  // 它是**從 failure domain 外面**觀察到的 exit，跟 runner 自己說的不是同一件事。
  const rr = d8.runner ?? {}
  if (Number(rr.runner_exit_observed_by_caller ?? -1) !== 0) {
    fail.push(`d8.json 的 runner.runner_exit_observed_by_caller=${rr.runner_exit_observed_by_caller}`)
  }
  for (const f of ['summary_exit', 'unexpected_failures', 'baseline_skipped']) {
    if (typeof rr[f] !== 'number') fail.push(`d8.json 的 runner.${f} 不是數字`)
    else if (rr[f] !== 0) fail.push(`d8.json 的 runner.${f}=${rr[f]}，不是 0`)
  }
  // 觀測 artifact 的 sha 要對得上 bundle 裡那份，否則 D8 引用的是別份觀測。
  if (rr.caller_observation_artifact && rr.caller_observation_sha) {
    // ⚠️ 這個名字來自被驗的 bundle 自己，所以它可以是 `../outside.txt`——
    // `path.join` 會乖乖跟著跳出 bundle，於是 D8 可以引用一份**不在這份證據裡**的觀測。
    // 跟 digest 的路徑規則同一條：只准 bundle 內的單層檔名。
    const obsName = String(rr.caller_observation_artifact)
    if (obsName.includes('/') || obsName.includes('\\') || obsName === '..' || obsName === '.') {
      fail.push(`d8 引用的觀測檔名含路徑分隔符或跳脫：${obsName}`)
    }
    const obsFile = path.join(bundle, obsName)
    if (!existsSync(obsFile)) fail.push(`d8 引用的觀測檔不在 bundle 裡：${rr.caller_observation_artifact}`)
    else if (blobSha(obsFile) !== rr.caller_observation_sha) {
      fail.push('d8 引用的觀測檔 sha 與 bundle 裡那份不符 —— 引用的不是同一份觀測')
    }
  } else {
    fail.push('d8.json 沒有記錄它引用了哪一份觀測檔')
  }
}

// ── 7. evidence digest：雙向對帳 ────────────────────────────────────────
// 只驗「清單裡的都對」不夠——bundle 裡多一個沒被列的檔案照樣過。
if (need('evidence-digest.txt')) {
  const listed = new Map()
  for (const line of read('evidence-digest.txt').split('\n')) {
    const m = /^([0-9a-f]{40})\s\s(.+)$/.exec(line)
    if (m) listed.set(m[2], m[1])
  }
  for (const [rel, sha] of listed) {
    // ⚠️ digest 的條目可以寫成 `../outside.txt` 把 hash 指到 bundle 外面
    //（Codex R48 實測）。正規化後必須仍在 bundle 內，而且不能有路徑分隔符——
    // bundle 是攤平的一層。
    if (rel.includes('/') || rel.includes('\\') || rel.startsWith('.')) {
      fail.push(`digest 的條目不是 bundle 內的單層檔名：${rel}`)
      continue
    }
    const f = path.join(bundle, rel)
    if (!existsSync(f)) { fail.push(`digest 列了但 bundle 裡沒有：${rel}`); continue }
    const actual = blobSha(f)
    if (actual !== sha) fail.push(`digest 對不上：${rel} 實算 ${actual.slice(0, 12)}…`)
  }
  const digestName = `${prefix}evidence-digest.txt`
  for (const f of files) {
    if (f === digestName) continue
    if (!listed.has(f)) fail.push(`bundle 裡有檔案沒被 digest 列到：${f}`)
  }
}

// ⚠️ digest 可以被**重算**：改完 bundle 再算一次，內部就自洽了。
// 所以 digest 自己的 sha 也要從外面釘住，那個值不在 bundle 裡。
if (expectDigest) {
  const dp = P('evidence-digest.txt')
  if (!existsSync(dp)) fail.push('要比對 expected-digest 但 bundle 裡沒有 evidence-digest.txt')
  else {
    const actual = blobSha(dp)
    if (actual !== expectDigest) {
      fail.push(`evidence-digest 的 sha=${actual.slice(0, 12)}… 與外部釘住的 ${expectDigest.slice(0, 12)}… 不符`)
    }
  }
}

if (fail.length) {
  console.error(`[verify-mutation-attestation] ${fail.length} 項不合格：`)
  for (const f of fail) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(
  `[verify-mutation-attestation] ${schemaOnly ? 'SCHEMA-ONLY' : 'ATTESTED'} — ` +
    `bundle ${path.basename(bundle)}（前綴 ${prefix}）通過全部檢查` +
    (schemaOnly
      ? '（只驗內部自洽，證明不了 bundle 講的是真的）'
      : expectDigest
        ? ''
        : '（⚠️ digest 未被外部釘住：這份 attestation 不涵蓋「改內容再重算 digest」那條路）')
)

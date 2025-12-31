#!/usr/bin/env node
// @ts-check
//
// Gate：自媒體／個股研究的**內容**不得回流進這個產品 repo。
//
// 為什麼存在：
// owner 2026-08-04 裁定個股／族群完整分析的研究 corpus 屬韭菜之聲那條線，
// 歸 private repo jcv-self-media，不歸持倉看板。
// 全文：docs/decisions/2026-08-04-research-corpus-belongs-to-self-media.md
//
// 光把 `docs/self-media/` 加進 .gitignore（#947）只擋「巢狀 repo 被 git add -A 夾帶」，
// 擋不住「下次有人又把個股研究寫進 docs/research/<個股>/ 或 docs/archive/**」。
// 本 repo 的教訓是：只改文件不裝 gate 的規則一定會退化——
// docs/podcast/INDEX.md 自承三份 editorial 稿「該在 self-media、暫不動」，
// 那句話在檔案裡躺了好幾個月沒人動。
//
// **為什麼不用檔名關鍵字**：那個方法已被實證會漏。
// `scripts/research/yt/**` 整包是自媒體生產線卻一個品牌字都沒有；
// `test_transcribe_cli.py` 甚至刻意驗證 prompt 裡不含「奎叔／韭菜之聲」。
// 所以改用三層：
//   1. forbidden_trees —— 硬拒（不論 blob／symlink／gitlink）
//   2. protected_roots + product_allowlist —— 受保護目錄下的新東西 fail closed
//   3. corpus_markers —— 防「改塞到別的目錄」，同 subtree 命中 >= 2 種才 hard fail
//   4. legacy_content —— 既有內容綁 blob OID，只准原封不動或刪除
//
// **這道 gate 擋不住什麼**（寫出來，免得被當成比實際更大的保證）：
//   - 把 corpus 的內容貼進一個**已被 allowlist 的**單一產品文件裡
//   - PDF／圖片／壓縮檔等二進位內容（不解析）
//   - 蓄意擴張 policy 的 PR——base-pinning 只強迫它分成兩步、變得看得見，不能判斷意圖
//   - admin bypass、或同一支 PR 同時刪掉 gate 與它的 wiring test
//
// 讀 Git tree／diff，**不 walk filesystem**，所以不受 .gitignore 影響——
// `git add -f` 對 .gitignore 有效，對這支無效。
//
// 用法：
//   node scripts/check-content-boundary.mjs --base <ref>   # 比 base..HEAD 的改動
//   node scripts/check-content-boundary.mjs --cached       # 比 index（pre-commit 用）
//   node scripts/check-content-boundary.mjs                # 無 base 時退化成全樹掃描
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i !== -1 ? process.argv[i + 1] : null
}
const has = (name) => process.argv.includes(name)

const cwd = arg('--cwd') ?? process.cwd()
const base = arg('--base')
const cached = has('--cached')
const policyPath = arg('--policy') ?? path.join(cwd, 'docs/content-boundary-policy.json')

const git = (...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })

/** glob → RegExp。只支援 `**`（跨層）與 `*`（單層），這是 policy 需要的全部。 */
const globToRe = (glob) => {
  let out = ''
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        out += '.*'
        i += 1
        if (glob[i + 1] === '/') i += 1
      } else {
        out += '[^/]*'
      }
    } else if ('\\^$.|?+()[]{}'.includes(c)) {
      out += `\\${c}`
    } else {
      out += c
    }
  }
  return new RegExp(`^${out}$`)
}

/** @returns {{policy: any, allow: RegExp[], legacy: Map<string,string>}} */
const loadPolicy = () => {
  const policy = JSON.parse(readFileSync(policyPath, 'utf8'))
  for (const key of ['forbidden_trees', 'protected_roots', 'product_allowlist', 'corpus_markers', 'legacy_content']) {
    if (!Array.isArray(policy[key])) {
      throw new Error(`policy 缺 ${key}（或不是陣列）：${policyPath}`)
    }
  }
  // 空的 allowlist 會讓所有 protected root 改動都紅；空的 protected_roots 會讓 gate 形同虛設。
  // 兩者都該是設定錯誤而不是「剛好通過」。
  if (policy.protected_roots.length === 0) throw new Error('policy 的 protected_roots 是空的——gate 會 vacuous pass')
  return {
    policy,
    allow: policy.product_allowlist.map(globToRe),
    legacy: new Map(policy.legacy_content.map((e) => [e.path, e.oid])),
  }
}

/** 讀改動：[{status, path, mode, oid}] */
const readChanges = () => {
  const args = cached
    ? ['diff', '--cached', '--raw', '-z', '--find-renames', '--no-color']
    : base
      ? ['diff', '--raw', '-z', '--find-renames', '--no-color', `${base}...HEAD`]
      : null

  if (!args) {
    // 沒有 base：退化成全樹掃描。
    // ⚠ 這個模式**只驗 forbidden_trees 與 legacy OID 漂移**，不套 allowlist／corpus 規則。
    // 理由：那兩條規則問的是「這次**進來**的東西合不合法」，全樹模式下每個既有檔
    // 都會被當成新增，於是對現況直接噴上百條——那是恆擋型假 gate，三天內會被拔掉。
    // 既有內容由 legacy baseline 管，不由 allowlist 重新審一次。
    const out = git('ls-tree', '-r', '-z', 'HEAD')
    return out
      .split('\0')
      .filter(Boolean)
      .map((entry) => {
        const [meta, p] = entry.split('\t')
        const [mode, , oid] = meta.split(/\s+/)
        return { status: 'T', path: p, mode, oid }
      })
  }

  // --raw -z 的格式：`:<srcmode> <dstmode> <srcoid> <dstoid> <status>\0<path>\0[<newpath>\0]`
  const fields = git(...args).split('\0').filter((s) => s !== '')
  const changes = []
  for (let i = 0; i < fields.length; ) {
    const meta = fields[i]
    if (!meta.startsWith(':')) { i += 1; continue }
    const parts = meta.slice(1).split(/\s+/)
    const dstMode = parts[1]
    const dstOid = parts[3]
    const status = parts[4]
    const isRename = status.startsWith('R') || status.startsWith('C')
    const p = fields[i + 1]
    const newPath = isRename ? fields[i + 2] : null
    changes.push({ status: status[0], path: newPath ?? p, mode: dstMode, oid: dstOid, from: isRename ? p : null })
    i += isRename ? 3 : 2
  }
  return changes
}

const { policy, allow, legacy } = loadPolicy()
const isDiffMode = cached || Boolean(base)
const changes = readChanges()
const violations = []

for (const c of changes) {
  const p = c.path

  // 1) forbidden trees —— 不論什麼 mode（blob / symlink 120000 / gitlink 160000）
  if (policy.forbidden_trees.some((t) => p === t.replace(/\/$/, '') || p.startsWith(t))) {
    if (c.status !== 'D') {
      violations.push({
        path: p,
        why: `${p} 在 forbidden_trees 內——那是獨立 private repo 的工作樹，不得進本 repo 版控（mode ${c.mode}）`,
      })
    }
    continue
  }

  // 2) legacy content —— 只准原封不動或刪除
  if (legacy.has(p)) {
    if (c.status === 'D') continue
    if (c.oid === legacy.get(p)) continue
    violations.push({
      path: p,
      why: 'legacy_content 已凍結：只准原封不動或整份刪除（遷移用），不得修改。要動它請先在遷移 PR 裡把它搬走',
    })
    continue
  }

  // 3) protected roots —— 不在 allowlist 的新東西 fail closed
  const inProtected = isDiffMode && policy.protected_roots.some((r) => p.startsWith(r))
  if (inProtected && c.status !== 'D') {
    if (!allow.some((re) => re.test(p))) {
      violations.push({
        path: p,
        why:
          `落在受保護目錄（${policy.protected_roots.find((r) => p.startsWith(r))}）但不在 product_allowlist。` +
          '若這確實是產品資產，請先開一支**只改 policy** 的 PR 把它列入，下一支 PR 才放內容',
      })
      continue
    }
  }
}

// 4) corpus 形狀 —— 防「改塞到別的 docs 子樹」
//    同一 subtree 命中 >= 2 種 marker 才算。單一 marker 不 fail（產品文件可能剛好同名）。
const addedByDir = new Map()
for (const c of isDiffMode ? changes : []) {
  if (c.status === 'D') continue
  if (!c.path.startsWith('docs/')) continue
  // 已凍結的 legacy 內容由 OID 管，不要在這裡重複報一次
  if (legacy.has(c.path)) continue
  const parts = c.path.split('/')
  const dir = parts.slice(0, 3).join('/') // docs/<root>/<subtree>
  if (!addedByDir.has(dir)) addedByDir.set(dir, new Set())
  for (const marker of policy.corpus_markers) {
    const hit = marker.endsWith('/') ? c.path.includes(`/${marker}`) : c.path.endsWith(`/${marker}`)
    if (hit) addedByDir.get(dir).add(marker)
  }
}
for (const [dir, markers] of addedByDir) {
  // ⚠ 刻意**不豁免 allowlist**。豁免的話，只要目標目錄剛好在 allowlist 內
  // （例如 docs/podcast/source-artifacts/**），整包 corpus 就能長驅直入——
  // 那會讓這條退化成第一條規則的影子，而不是獨立的第二道 tooth。
  // 誤報風險由「同一 subtree 要命中 >= 2 種 marker」這個門檻壓住。
  if (markers.size >= 2) {
    violations.push({
      path: dir,
      why:
        `這個子樹同時出現 ${markers.size} 種個股研究 corpus 形狀（${[...markers].join('、')}）——` +
        '個股／族群完整分析歸 jcv-self-media，不進本 repo',
    })
  }
}

const scope = cached ? 'index' : base ? `${base}...HEAD` : 'HEAD 全樹'

if (violations.length) {
  console.error(`[content-boundary] FAIL：${scope} 有 ${violations.length} 項違規`)
  for (const v of violations) {
    console.error(`  ${v.path}`)
    console.error(`      ${v.why}`)
  }
  console.error('')
  console.error('政策：docs/content-boundary-policy.json')
  console.error('依據：docs/decisions/2026-08-04-research-corpus-belongs-to-self-media.md')
  process.exit(1)
}

console.log(
  `[content-boundary] OK — ${scope}：${changes.length} 項改動，` +
    `legacy 凍結 ${legacy.size} 檔，受保護 root ${policy.protected_roots.length} 個`,
)

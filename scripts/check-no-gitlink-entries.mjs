#!/usr/bin/env node
// @ts-check
//
// Gate：版控裡不得存在 gitlink（mode 160000）。
//
// 為什麼這道 gate 存在：
// `docs/self-media/` 是主 repo 工作樹裡的**巢狀獨立 repo**
// （github.com/qw2811569/jcv-self-media，PRIVATE，屬自媒體線不屬持倉看板產品）。
// 2026-08-04 實測，在它被 .gitignore 排除之前：
//   $ git add -An | grep -i self-media
//   warning: adding embedded git repository: docs/self-media
//   add 'docs/self-media/'
// 也就是任何人一個 `git add -A`，那顆 repo 就會以 gitlink 進持倉看板的版控。
//
// 同一批改動已把 `/docs/self-media/` 加進 .gitignore，但 **.gitignore 只防誤 stage，
// 不是邊界**——`git add -f` 照樣穿過去。這支 gate 讀 Git 的 index／tree 判斷，
// 不看 .gitignore，所以 `-f` 對它無效。
//
// **這道 gate 擋不住什麼**（寫出來，免得被當成比實際更大的保證）：
//   - 有人把 `docs/self-media/` 底下的檔案「攤平成一般 blob」commit 進來
//     （那不是 gitlink，是內容回流，屬另一支 content-boundary gate 的射程）
//   - 真正的 submodule 需求。本 repo 目前零 submodule；若日後要用，
//     這支 gate 必須連同 .gitmodules 政策一起重新設計，不是把它拿掉。
//   - admin bypass、同時刪掉 gate 與其 wiring test 的協同改動
//
// 為什麼讀 index 而不是 walk filesystem：
// 未 track 的巢狀 repo 是**現況的正常形狀**（main 上 docs/self-media 就是 untracked）。
// 走檔案系統會把它判成違規＝恆擋型假 gate。本 repo 已記過教訓：誤報跟漏報一樣會殺死 gate。
//
// 用法：
//   node scripts/check-no-gitlink-entries.mjs            # 驗 index（含未 commit 的 staged 內容）
//   node scripts/check-no-gitlink-entries.mjs --ref HEAD # 驗某個 commit 的 tree
import { execFileSync } from 'node:child_process'

const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i !== -1 ? process.argv[i + 1] : null
}

const ref = arg('--ref')
const cwd = arg('--cwd') ?? process.cwd()

/** @returns {string[]} 違規路徑 */
const findGitlinks = () => {
  // -z：路徑用 NUL 分隔，中文路徑不會被 quotePath 轉成八進位跳脫而對不上。
  const out = ref
    ? execFileSync('git', ['ls-tree', '-r', '-z', ref], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    : execFileSync('git', ['ls-files', '-s', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

  const bad = []
  for (const entry of out.split('\0')) {
    if (!entry) continue
    // ls-files -s: "<mode> <oid> <stage>\t<path>"
    // ls-tree -r : "<mode> <type> <oid>\t<path>"
    if (!entry.startsWith('160000 ')) continue
    const tab = entry.indexOf('\t')
    bad.push(tab === -1 ? entry : entry.slice(tab + 1))
  }
  return bad
}

const source = ref ? `tree ${ref}` : 'index'
let bad
try {
  bad = findGitlinks()
} catch (error) {
  console.error(`[no-gitlink-entries] 讀不到 Git ${source}：${error instanceof Error ? error.message : String(error)}`)
  process.exit(2)
}

if (bad.length) {
  console.error(`[no-gitlink-entries] FAIL：${source} 有 ${bad.length} 個 gitlink（mode 160000）`)
  for (const p of bad) console.error(`  ${p}`)
  console.error('')
  console.error('gitlink = 把另一顆 git repo 當成一個 commit 指標 commit 進來。')
  console.error('最常見成因：在 repo root 跑 `git add -A`，把巢狀的 docs/self-media/ 夾帶進去。')
  console.error('解法：`git rm --cached <path>`；那顆 repo 自己 commit／push，不要進主 repo 版控。')
  console.error('本 repo 目前零 submodule；若真的需要 submodule，請先改這支 gate 的政策，不要繞過它。')
  process.exit(1)
}

console.log(`[no-gitlink-entries] OK — ${source} 無 gitlink（mode 160000）`)

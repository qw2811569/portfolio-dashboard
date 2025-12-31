#!/usr/bin/env node
// @ts-check
/**
 * 在推之前，用 CI 那支 gate 的**同一份程式碼**驗 PR body 的 Authorized scope。
 *
 * ## 為什麼需要這支
 *
 * `check-pr-scope.mjs` 從 `GITHUB_EVENT_PATH` 讀 PR body，所以本機直接跑它會得到
 * 「No PR body source is available」——**驗不了**。結果是每次改 scope 都要推上去、
 * 等 CI 告訴你，一次 26 分鐘（拆出 `pr-scope.yml` 之後是秒級，但仍是一次來回）。
 *
 * 2026-08-01 實例：#920 的 scope 加了一行
 *
 *     - `a/verify_report.json` + `b/premium_bridge.json` — …
 *
 * 一個 bullet 兩個 backtick path。gate 的 bullet 正規式只吃**一個**路徑加可選的
 * 「— 理由」，於是 `Invalid Authorized scope bullet at line 64` → **整節作廢**
 * （`0 declaration(s)`）→ 26 個檔案全部變成未宣告 → verify-local 紅。
 * 這件事本機五秒可知，卻花了一輪 CI。
 *
 * ## 這支在做什麼
 *
 * 抓 live PR body（或 `--body-file`），合成一份 `pull_request` 事件 payload，
 * 設 `GITHUB_EVENT_PATH` 之後 spawn **真正的** `check-pr-scope.mjs`。
 * 不重寫任何解析邏輯——重寫就會漂，本機綠 CI 紅比沒有這支更糟。
 *
 * ## 跑法
 *
 *     node scripts/preflight-pr-scope.mjs --pr 920
 *     node scripts/preflight-pr-scope.mjs --pr 920 --body-file /tmp/new-body.md
 *
 * `--body-file` 是**推之前**的用法：先驗草稿過得了 gate，再 `gh pr edit`。
 *
 * exit 0 = scope 宣告涵蓋所有改動檔案，1 = 沒過（原因由 gate 自己印）。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const GH = process.env.GH_BIN || '/opt/homebrew/bin/gh'
const REPOSITORY = 'qw2811569/portfolio-dashboard'

// ROOT 取 **cwd 的** worktree，不是這支腳本所在的 worktree。
// 一支 PR 常常在自己的 worktree 上跑，而這支腳本可能是從別處叫的；
// 用 `import.meta.url` 推 ROOT 會拿另一棵樹的 diff 去驗這支 PR 的 scope。
const toplevel = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' })
if (toplevel.status !== 0) {
  console.error('[preflight-pr-scope] cwd 不在 git worktree 裡')
  process.exit(1)
}
const ROOT = toplevel.stdout.trim()
const GATE = path.join(ROOT, 'scripts/check-pr-scope.mjs')

function parseArgs() {
  const argv = process.argv.slice(2)
  const value = (flag) => {
    const index = argv.indexOf(flag)
    return index === -1 ? null : argv[index + 1]
  }
  const pr = value('--pr')
  if (!pr) {
    throw new Error(
      'usage: node scripts/preflight-pr-scope.mjs --pr <number> [--body-file <path>] ' +
        '[--base-sha <sha> --head-sha <sha>]'
    )
  }
  return {
    pr,
    bodyFile: value('--body-file'),
    // `--base-sha` + `--head-sha` 一起給就完全不碰 `gh`：離線可跑，
    // 測試才能在拋棄式 repo 裡驗真正的 end-to-end 行為，而不是驗 source 長什麼樣。
    baseSha: value('--base-sha'),
    headSha: value('--head-sha'),
  }
}

function gh(args) {
  const result = spawnSync(GH, args, { encoding: 'utf8' })
  if (result.status !== 0) {
    throw new Error(`gh ${args.join(' ')} failed:\n${result.stderr || result.stdout}`)
  }
  return result.stdout
}

function main() {
  const { pr, bodyFile, baseSha: baseOverride, headSha: headOverride } = parseArgs()

  const offline = Boolean(baseOverride && headOverride)
  if (!offline && (baseOverride || headOverride)) {
    console.error('[preflight-pr-scope] --base-sha 與 --head-sha 要嘛都給，要嘛都不給')
    process.exit(1)
  }
  if (offline && !bodyFile) {
    console.error('[preflight-pr-scope] 離線模式（--base-sha/--head-sha）必須配 --body-file')
    process.exit(1)
  }

  const view = offline
    ? { body: null, baseRefName: 'main', baseRefOid: baseOverride, headRefOid: headOverride }
    : JSON.parse(
        gh([
          'pr',
          'view',
          pr,
          '--repo',
          REPOSITORY,
          '--json',
          'body,baseRefName,baseRefOid,headRefOid',
        ])
      )

  // body 可以來自草稿檔：那才是「推之前就知道過不過」的用法。
  const body = bodyFile ? readFileSync(bodyFile, 'utf8') : view.body

  // gate 是拿 base 的**那個 commit**跟 head 比，不是拿 origin/main 的現值。
  // 用現值會在 base 前進之後給出跟 CI 不一樣的答案。
  const baseSha = view.baseRefOid
  const local = spawnSync('git', ['cat-file', '-e', `${baseSha}^{commit}`], { cwd: ROOT })
  if (local.status !== 0 && !offline) {
    // 本機沒有那顆 commit 就抓一次；不抓的話 gate 會 diff 失敗，
    // 而那個失敗看起來會像 scope 有問題。
    spawnSync('git', ['fetch', 'origin', view.baseRefName, '--quiet'], { cwd: ROOT })
  }

  const directory = mkdtempSync(path.join(tmpdir(), 'preflight-pr-scope-'))
  try {
    const eventPath = path.join(directory, 'event.json')
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: 'synchronize',
        pull_request: {
          number: Number(pr),
          body,
          base: { ref: view.baseRefName, sha: baseSha },
          head: { sha: view.headRefOid },
        },
      })
    )

    const result = spawnSync(process.execPath, [GATE, '--base', baseSha], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: 'inherit',
      env: {
        ...process.env,
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: 'pull_request',
      },
    })

    if (result.status !== 0) {
      console.error(
        `\n[preflight-pr-scope] #${pr} 的 scope 宣告過不了 gate。` +
          (bodyFile ? '（用的是草稿檔，還沒送上去）' : '（用的是 live body）')
      )
      console.error(
        '[preflight-pr-scope] 最常見的原因：一個 bullet 塞了兩個 backtick 路徑，' +
          '或有非 bullet 的行——那會讓**整節作廢**，不是只忽略那一行。'
      )
    }
    process.exit(result.status ?? 1)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

main()

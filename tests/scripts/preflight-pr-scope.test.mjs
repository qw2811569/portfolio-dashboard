// Gate：推之前能不能在本機知道 Authorized scope 過不過。
//
// 2026-08-01 的實際代價：#920 的 scope 加了一行
//
//     - `a/verify_report.json` + `b/premium_bridge.json` — …
//
// 一個 bullet 兩個 backtick path。gate 的 bullet 正規式只吃一個路徑加可選的
// 「— 理由」，於是 `Invalid Authorized scope bullet at line 64` → **整節作廢**
// （`0 declaration(s)`）→ 26 個檔案全部變成未宣告 → verify-local 紅。
// 本機五秒可知的事，花了一輪 CI。
//
// 這支測試在拋棄式 git repo 裡跑**真的** preflight（離線模式），驗它會不會
// 在推之前抓到同一個形狀——不是驗 source 長什麼樣。

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/preflight-pr-scope.mjs')
const GATE = path.join(REPO, 'scripts/check-pr-scope.mjs')

const sandboxes = []

afterEach(() => {
  while (sandboxes.length) rmSync(sandboxes.pop(), { recursive: true, force: true })
})

/**
 * 造一個拋棄式 repo：base commit 一份，head commit 改動兩個檔案。
 *
 * gate 是從 repo 裡讀 `scripts/check-pr-scope.mjs` 跑的，所以要把本 repo 的
 * gate 原樣複製進去——複製而不是重寫，重寫就會漂。
 *
 * @returns {{dir: string, base: string, head: string}}
 */
function fixtureRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'preflight-scope-'))
  sandboxes.push(dir)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.com',
        GIT_COMMITTER_NAME: 'fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.com',
      },
    })

  git('init', '-q', '-b', 'main')
  mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  writeFileSync(path.join(dir, 'scripts/check-pr-scope.mjs'), readGate())
  writeFileSync(path.join(dir, 'seed.txt'), 'seed\n')
  git('add', '-A')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD').trim()

  mkdirSync(path.join(dir, 'docs'), { recursive: true })
  writeFileSync(path.join(dir, 'docs/first.md'), 'one\n')
  writeFileSync(path.join(dir, 'docs/second.md'), 'two\n')
  git('add', '-A')
  git('commit', '-qm', 'head')
  const head = git('rev-parse', 'HEAD').trim()

  return { dir, base, head }
}

function readGate() {
  return execFileSync('cat', [GATE], { encoding: 'utf8' })
}

function runPreflight(dir, base, head, body) {
  const bodyFile = path.join(dir, 'body.md')
  writeFileSync(bodyFile, body)
  const result = spawnSync(
    process.execPath,
    [SCRIPT, '--pr', '1', '--body-file', bodyFile, '--base-sha', base, '--head-sha', head],
    { cwd: dir, encoding: 'utf8' }
  )
  return { status: result.status, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}` }
}

const GOOD_BODY = `## Authorized scope

- \`docs/first.md\` — 第一個檔案
- \`docs/second.md\` — 第二個檔案
`

describe('preflight-pr-scope', () => {
  it('宣告齊全時通過', () => {
    const { dir, base, head } = fixtureRepo()
    const result = runPreflight(dir, base, head, GOOD_BODY)

    expect(result.status, result.output).toBe(0)
    expect(result.output).toMatch(/2 touched file\(s\)/)
  })

  it('一個 bullet 塞兩個 backtick 路徑 → 整節作廢（#920 實際踩到的形狀）', () => {
    // 關鍵是 `0 declaration(s)`：不是「少宣告一個」，是**兩個都沒算到**。
    // 這正是它難認的原因——錯在第 3 行，報出來的卻是所有檔案都沒宣告。
    const { dir, base, head } = fixtureRepo()
    const body = `## Authorized scope

- \`docs/first.md\` + \`docs/second.md\` — 兩個擠在同一個 bullet
`
    const result = runPreflight(dir, base, head, body)

    expect(result.status, result.output).not.toBe(0)
    expect(result.output).toMatch(/Invalid Authorized scope bullet/)
    expect(result.output, '沒有印出「整節作廢」的證據').toMatch(/0 declaration\(s\)/)
  })

  it('漏宣告一個檔案會被抓到', () => {
    const { dir, base, head } = fixtureRepo()
    const body = `## Authorized scope

- \`docs/first.md\` — 只宣告了一個
`
    const result = runPreflight(dir, base, head, body)

    expect(result.status, result.output).not.toBe(0)
    expect(result.output).toMatch(/docs\/second\.md/)
  })

  it('離線模式一定要配 --body-file，不能偷偷去讀 live body', () => {
    // 沒有這個檢查的話，離線模式會 fallback 成 `view.body`（null），
    // 而 gate 對 null body 的反應是「沒有 body 來源」——訊息會指向錯的方向。
    const { dir, base, head } = fixtureRepo()
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--pr', '1', '--base-sha', base, '--head-sha', head],
      { cwd: dir, encoding: 'utf8' }
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/必須配 --body-file/)
  })

  it('只給 --base-sha 不給 --head-sha 直接拒絕，不半推半就打網路', () => {
    const { dir, base, head } = fixtureRepo()
    const bodyFile = path.join(dir, 'body.md')
    writeFileSync(bodyFile, GOOD_BODY)
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--pr', '1', '--body-file', bodyFile, '--base-sha', base],
      { cwd: dir, encoding: 'utf8' }
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/要嘛都給，要嘛都不給/)
    expect(head).toBeTruthy()
  })
})

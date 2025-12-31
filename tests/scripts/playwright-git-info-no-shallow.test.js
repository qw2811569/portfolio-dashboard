// @ts-check
// Playwright 在 GitHub Actions 的 PR 事件裡，預設會對 PR 的 base commit 跑 `git fetch --depth=1`，
// 把 self-hosted runner 共用的完整 .git 變 shallow（#1137；2026-10-02 23:35Z 那次）。
// 見證從程序外看：在暫存的完整 clone 裡，用 repo 真正的 playwright.config.mjs 跑一次 Playwright（模擬 PR 事件），
// 之後 `git rev-parse --is-shallow-repository` 必須仍是 false。對照組把 captureGitInfo.diff 打開，同一套流程要變 shallow，
// 證明這個見證真的走到那段 fetch。
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PLAYWRIGHT_CLI = path.join(ROOT, 'node_modules', 'playwright', 'cli.js')

/** @type {string[]} */
const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** @param {string[]} args @param {string} cwd */
const git = (args, cwd) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

/**
 * 建一個 origin（三個 commit）與它的完整 clone；clone 裡放一份設定（匯入 repo 的設定，只換測試目錄與 reporter）
 * 與一支不開瀏覽器的空測試，模擬 PR 事件跑 Playwright。回傳跑完之後 clone 是不是 shallow。
 * @param {'repo' | 'diff-on'} variant repo＝原樣用 repo 的 captureGitInfo；diff-on＝對照組，把 diff 打開
 */
function runPlaywrightInClone(variant) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'pw-shallow-')))
  dirs.push(dir)
  const origin = path.join(dir, 'origin')
  git(['init', '-q', '-b', 'main', origin], dir)
  for (const n of [1, 2, 3]) {
    writeFileSync(path.join(origin, 'f.txt'), `${n}\n`)
    git(['add', 'f.txt'], origin)
    git(['commit', '-q', '-m', `c${n}`], origin)
  }
  const base = git(['rev-parse', 'HEAD~1'], origin)
  const clone = path.join(dir, 'clone')
  git(['clone', '-q', `file://${origin}`, clone], dir)
  expect(git(['rev-parse', '--is-shallow-repository'], clone)).toBe('false')

  symlinkSync(path.join(ROOT, 'node_modules'), path.join(clone, 'node_modules'))
  writeFileSync(
    path.join(clone, 'pw.config.mjs'),
    [
      `import repoConfig from ${JSON.stringify(path.join(ROOT, 'playwright.config.mjs'))}`,
      'export default {',
      '  ...repoConfig,',
      variant === 'diff-on'
        ? '  captureGitInfo: { ...repoConfig.captureGitInfo, diff: true },'
        : '',
      "  testDir: './specs',",
      "  reporter: 'line',",
      "  outputDir: './out',",
      "  projects: [{ name: 'noop' }],",
      '}',
      '',
    ].join('\n')
  )
  mkdirSync(path.join(clone, 'specs'))
  writeFileSync(
    path.join(clone, 'specs', 'noop.spec.mjs'),
    "import { test } from '@playwright/test'\ntest('noop', () => {})\n"
  )
  const event = path.join(dir, 'event.json')
  writeFileSync(
    event,
    JSON.stringify({ pull_request: { title: 't', number: 1, base: { sha: base } } })
  )

  const result = spawnSync(
    process.execPath,
    [PLAYWRIGHT_CLI, 'test', '--config', 'pw.config.mjs'],
    {
      cwd: clone,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_PATH: event,
        CI: '',
        FORCE_COLOR: '0',
      },
      timeout: 120000,
    }
  )
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toMatch(/1 passed/)
  return git(['rev-parse', '--is-shallow-repository'], clone)
}

describe('Playwright 不把 self-hosted runner 共用的 .git 變 shallow（#1137）', () => {
  it('repo 的設定：模擬 PR 事件跑完，clone 仍是完整的', () => {
    expect(runPlaywrightInClone('repo')).toBe('false')
  }, 180000)

  it('對照組：把 captureGitInfo.diff 打開，同一套流程會變 shallow（證明見證有走到那段 fetch）', () => {
    expect(runPlaywrightInClone('diff-on')).toBe('true')
  }, 180000)
})

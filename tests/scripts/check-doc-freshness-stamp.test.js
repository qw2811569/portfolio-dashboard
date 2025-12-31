import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAX_DRIFT_DAYS, runCheck } from '../../scripts/check-doc-freshness-stamp.mjs'

// 2026-08-23 · docs/NOW.md 的檔頭寫 `Last updated: 2026-05-14`，git 上它最後被改是
// 2026-07-26 —— 有人改了內容沒動戳記。它是 CLAUDE.md 規定每個 session 第一個讀的檔。
// 同形狀在 6 份 live 文件成立，最久落後 115 天。

const NOW = new Date('2026-08-23T00:00:00Z')

/** git 假替身：`ls-files` 回檔案清單，`log` 回該檔的最後 commit 日。 */
function fakeGit({ files, commits, shallow = false }) {
  return (args) => {
    if (args[0] === 'rev-parse') return shallow ? 'true\n' : 'false\n'
    if (args[0] === 'ls-files') return files.join('\n') + '\n'
    if (args[0] === 'log') {
      const file = args[args.length - 1]
      return `${commits[file] ?? ''}\n`
    }
    throw new Error(`unexpected git ${args.join(' ')}`)
  }
}

const run = ({ files, commits, texts, shallow = false }) =>
  runCheck('/repo', {
    git: fakeGit({ files, commits, shallow }),
    read: (file) => {
      if (!(file in texts)) throw new Error('ENOENT')
      return texts[file]
    },
    now: NOW,
  })

describe('check-doc-freshness-stamp', () => {
  it('戳記跟著改動走 → 過', () => {
    const r = run({
      files: ['docs/a.md'],
      commits: { 'docs/a.md': '2026-08-20' },
      texts: { 'docs/a.md': '# a\n最後更新：2026-08-19\n' },
    })
    expect(r).toMatchObject({ ok: true, scanned: 1 })
  })

  it('git 改動比戳記晚超過容許值 → 紅，並印出落後天數', () => {
    const r = run({
      files: ['docs/NOW.md'],
      commits: { 'docs/NOW.md': '2026-07-26' },
      texts: { 'docs/NOW.md': '# NOW\nLast updated: 2026-05-14\n' },
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('落後 73 天')
    expect(r.errors.join('\n')).toContain('docs/NOW.md')
  })

  it(`剛好 ${MAX_DRIFT_DAYS} 天 → 過；再多一天 → 紅（邊界兩側都驗）`, () => {
    const at = (commit) =>
      run({
        files: ['docs/a.md'],
        commits: { 'docs/a.md': commit },
        texts: { 'docs/a.md': '最後更新：2026-08-01\n' },
      }).ok
    expect(at('2026-08-08')).toBe(true)
    expect(at('2026-08-09')).toBe(false)
  })

  it('戳記比最後 commit 新 → 過（未 commit 的本機編輯就長這樣，報紅會殺掉 gate）', () => {
    const r = run({
      files: ['docs/a.md'],
      commits: { 'docs/a.md': '2026-07-01' },
      texts: { 'docs/a.md': '最後更新：2026-08-23\n' },
    })
    expect(r.ok).toBe(true)
  })

  it('戳記寫到未來 → 紅', () => {
    const r = run({
      files: ['docs/a.md'],
      commits: { 'docs/a.md': '2026-08-20' },
      texts: { 'docs/a.md': '最後更新：2026-09-01\n' },
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('在未來')
  })

  it('docs/archive/ 排除（2026-04-19 一次性搬檔，落後是搬檔造成的）', () => {
    const r = run({
      files: ['docs/archive/2026-Q2/old.md'],
      commits: { 'docs/archive/2026-Q2/old.md': '2026-04-19' },
      texts: { 'docs/archive/2026-Q2/old.md': '最後更新：2026-03-24\n' },
    })
    expect(r).toMatchObject({ ok: true, scanned: 0 })
  })

  it('沒戳記的一般檔略過，但 NOW.md / CLAUDE.md 掉戳記 → 紅（掉了 gate 就對它失效）', () => {
    expect(
      run({
        files: ['docs/x.md'],
        commits: { 'docs/x.md': '2026-08-20' },
        texts: { 'docs/x.md': '# x\n' },
      }).ok
    ).toBe(true)
    const r = run({
      files: ['docs/NOW.md'],
      commits: { 'docs/NOW.md': '2026-08-20' },
      texts: { 'docs/NOW.md': '# NOW\n沒有戳記\n' },
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('docs/NOW.md')
  })

  it('shallow clone → fail-closed（不然每個檔都「差 0 天」而全綠，量到的東西整個換掉）', () => {
    const r = run({
      files: ['docs/NOW.md'],
      commits: { 'docs/NOW.md': '2026-07-26' },
      texts: { 'docs/NOW.md': 'Last updated: 2026-05-14\n' },
      shallow: true,
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join('\n')).toContain('fetch-depth: 0')
  })

  it('英文 `Last updated:` 與中文「最後更新：」都吃', () => {
    const both = (line) =>
      run({
        files: ['docs/a.md'],
        commits: { 'docs/a.md': '2026-08-20' },
        texts: { 'docs/a.md': line },
      }).scanned
    expect(both('Last updated: 2026-08-19\n')).toBe(1)
    expect(both('最後更新：2026-08-19\n')).toBe(1)
  })
})

// 2026-10-01：#1099 PR-a 在台北早上 07 點改文件、戳記寫台北當天，被判「在未來」——
// 「今天」原本用 UTC 日期，比台北慢一天。git 日期原本也照作者自己的時區（squash 合併是 UTC）。
describe('check-doc-freshness-stamp — 台北日曆', () => {
  it('台北凌晨改文件、戳記寫台北當天 → 過；寫到台北明天 → 仍紅', () => {
    const at = (declared) =>
      runCheck('/repo', {
        git: fakeGit({ files: ['docs/a.md'], commits: { 'docs/a.md': '2026-10-01' } }),
        read: () => `最後更新：${declared}\n`,
        // UTC 09-30 23:30 ＝ 台北 10-01 07:30
        now: new Date('2026-09-30T23:30:00Z'),
      })
    expect(at('2026-10-01')).toMatchObject({ ok: true, scanned: 1 })
    const tomorrow = at('2026-10-02')
    expect(tomorrow.ok).toBe(false)
    expect(tomorrow.errors.join('\n')).toContain('今天 2026-10-01')
  })

  it('真 git：commit 時間記成 UTC 也照台北日期算落後天數（7 天邊界不少算一天）', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'freshness-tz-'))
    const savedTz = process.env.TZ
    try {
      const git = (args, env = {}) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } })
      git(['init', '-q'])
      git(['config', 'user.email', 'witness@example.invalid'])
      git(['config', 'user.name', 'witness'])
      mkdirSync(path.join(repo, 'docs'))
      writeFileSync(path.join(repo, 'docs/a.md'), '# a\n最後更新：2026-09-23\n')
      git(['add', 'docs/a.md'])
      // UTC 09-30 20:00 ＝ 台北 10-01 04:00：台北日期落後 8 天，UTC 日期只算 7 天
      const at = '2026-09-30T20:00:00+00:00'
      git(['commit', '-q', '--no-verify', '-m', 'doc'], {
        GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_DATE: at,
      })
      // 跑 gate 的程序自己在 UTC：gate 必須自己把 git 釘在台北，不能靠機器時區
      process.env.TZ = 'UTC'
      const r = runCheck(repo, { now: new Date('2026-10-01T00:00:00Z') })
      expect(r.scanned).toBe(1)
      expect(r.ok).toBe(false)
      expect(r.errors.join('\n')).toContain('自稱 2026-09-23 / git 2026-10-01（落後 8 天）')
    } finally {
      if (savedTz === undefined) delete process.env.TZ
      else process.env.TZ = savedTz
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

// 真實 commit metadata 與同 tree squash；不是只測 mock 有沒有收到 %cd。
describe('squash author-date rewrite', () => {
  it('舊戳記提早在 PR 報紅；更新戳記後 PR 與同 tree squash 都綠', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'freshness-squash-'))
    try {
      const git = (args, env = {}) =>
        execFileSync('git', args, {
          cwd: repo,
          encoding: 'utf8',
          env: { ...process.env, ...env },
        }).trim()
      git(['init', '-q'])
      git(['config', 'user.email', 'witness@example.invalid'])
      git(['config', 'user.name', 'witness'])
      mkdirSync(path.join(repo, 'docs'))
      const at = (author, committer) => ({
        GIT_AUTHOR_DATE: `${author}T12:00:00+08:00`,
        GIT_COMMITTER_DATE: `${committer}T12:00:00+08:00`,
      })
      const check = (legacy = false) =>
        runCheck(repo, {
          now: new Date('2026-10-23T12:00:00+08:00'),
          ...(legacy
            ? {
                git: (args) =>
                  git(
                    args.map((a) => (a === '--format=%cd' ? '--format=%ad' : a)),
                    { TZ: 'Asia/Taipei' }
                  ),
              }
            : {}),
        })
      writeFileSync(path.join(repo, 'docs/a.md'), 'Last updated: 2026-10-13\n內容\n')
      git(['add', '.'])
      git(['commit', '-q', '--no-verify', '-m', 'PR'], at('2026-10-16', '2026-10-22'))
      const tree = git(['rev-parse', 'HEAD^{tree}'])
      expect(check(true).ok).toBe(true)
      expect(check().ok).toBe(false)
      git(
        ['commit', '-q', '--no-verify', '--amend', '--no-edit', '--reset-author'],
        at('2026-10-22', '2026-10-22')
      )
      expect(git(['rev-parse', 'HEAD^{tree}'])).toBe(tree)
      expect(check(true).ok).toBe(false) // 修前：同 tree 只改 metadata 就翻紅
      expect(check().ok).toBe(false) // 修後：在 PR 已抓到漏更新，不延至 main
      writeFileSync(path.join(repo, 'docs/a.md'), 'Last updated: 2026-10-22\n內容\n')
      git(['add', '.'])
      git(['commit', '-q', '--no-verify', '-m', 'update stamp'], at('2026-10-16', '2026-10-22'))
      expect(check().ok).toBe(true)
      const fixedTree = git(['rev-parse', 'HEAD^{tree}'])
      git(
        ['commit', '-q', '--no-verify', '--amend', '--no-edit', '--reset-author'],
        at('2026-10-23', '2026-10-23')
      )
      expect(git(['rev-parse', 'HEAD^{tree}'])).toBe(fixedTree)
      expect(check().ok).toBe(true)
      git(
        ['commit', '-q', '--no-verify', '--amend', '--no-edit', '--reset-author'],
        at('2026-10-31', '2026-10-31')
      )
      expect(runCheck(repo, { now: new Date('2026-10-31T12:00:00+08:00') }).ok).toBe(false)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

// @vitest-environment node
// PD-1：不可變正式 release 打包腳本與 launchd API 範本測試。

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  assertLocalImportsResolved,
  assertNoForbiddenEntries,
  buildRelease,
  generateSha256Sums,
  stripJsComments,
  verifyRelease,
} from '../../scripts/build-pd-release.mjs'
import { resolveRuntimeReleaseIdentity } from '../../scripts/vercel-api-server-runtime.mjs'

const dailyFiles = [
  'api/_lib/hpi-runner/worker.js',
  'scripts/shioaji/collect_close.py',
  'scripts/cron/run-cron.mjs',
  'scripts/cron/jobs.mjs',
  'scripts/cron/diagnostics.mjs',
  'scripts/cron/in-process.mjs',
  'scripts/cron/snapshot-files.mjs',
  'scripts/lib/taipei-stderr.mjs',
  'scripts/lib/workspace-root.mjs',
  'scripts/lib/chips-correctness-gate.mjs',
  'scripts/lib/roster-group-policies.mjs',
  'scripts/compute-holdings-price-index.mjs',
  'scripts/verify-benchmark-price-return.mjs',
  'scripts/chips-correctness-cron.mjs',
  'scripts/collect-corporate-action-preannouncements.mjs',
  'scripts/deep-scan.mjs',
  'scripts/server-health-report.mjs',
  'agent-bridge-standalone/workers/morning-note-worker.mjs',
  'agent-bridge-standalone/workers/snapshot-worker.mjs',
]
const REPO = process.cwd()
const API_PLIST = path.join(REPO, 'config', 'launchd', 'local.jcv.pd-api.plist.template')
const ENSURE_SERVER = path.join(REPO, 'scripts', 'ensure-server.sh')
const SAMPLE_SHA = '0123456789abcdef0123456789abcdef01234567'

const cleanups = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn()
  }
})

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return fs.realpathSync(dir)
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
}

function createSyntheticRepo() {
  const root = makeTempDir('pd1-repo-')
  // 必要執行期檔案
  writeFile(path.join(root, 'package.json'), '{"name":"pd-fixture","type":"module"}\n')
  writeFile(path.join(root, 'package-lock.json'), '{"name":"pd-fixture","lockfileVersion":3}\n')
  writeFile(path.join(root, 'api', 'healthz.js'), 'import { x } from "../src/lib/helper.js"; export default () => x;\n')
  writeFile(path.join(root, 'api', 'foo.test.js'), 'export const badTest = true;\n')
  writeFile(path.join(root, 'src', 'lib', 'helper.js'), 'import data from "../data/items.json" with { type: "json" }; export const x = data;\n')
  writeFile(path.join(root, 'src', 'lib', 'frontend-only.js'), 'import { useFoo } from "../hooks/useFoo.js"; export const f = useFoo;\n')
  writeFile(path.join(root, 'src', 'hooks', 'useFoo.js'), 'export const useFoo = () => null;\n')
  writeFile(path.join(root, 'src', 'lib', 'knowledge-base', 'kb.json'), '{"ok":true}\n')
  writeFile(path.join(root, 'src', 'data', 'items.json'), '[1,2,3]\n')
  for (const rel of [
    'src/constants.js',
    'src/seedData.js',
    'src/seedDataEvents.js',
    'src/seedDataDemoinsider.js',
    'src/theme.js',
    'src/theme.generated.js',
    'agent-bridge-standalone/server/process-topology.mjs',
    'agent-bridge-standalone/lib/auth-tiers.mjs',
    ...dailyFiles,
    'scripts/cron/run-collect-chips.mjs',
    'scripts/vercel-api-server.mjs',
    'scripts/vercel-api-server-runtime.mjs',
    'scripts/vercel-api-server-topology.mjs',
    'scripts/local-preview-server.mjs',
    'scripts/prod-check.mjs',
    'scripts/set-login-password.py',
    'scripts/ensure-server.sh',
    'scripts/notify-alert.mjs',
    'scripts/lib/github-token.mjs',
    'scripts/lib/is-main-module.mjs',
    'scripts/lib/official-corporate-actions.mjs',
    'scripts/lib/podcast-official-events.mjs',
    'scripts/lib/total-return-calc.mjs',
    'deploy/cd/pd-cd.mjs',
    'config/broker-redaction-env.json',
    'config/launchd/com.portfolio.local-server.plist.template',
    'config/launchd/local.jcv.pd-api.plist.template',
  ]) {
    writeFile(path.join(root, rel), `// fixture: ${rel}\n`)
  }
  // 預先 build 的 dist（含一個應被排除的 .DS_Store 與 .vite manifest）
  writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><title>pd1</title>\n')
  writeFile(path.join(root, 'dist', 'assets', 'app.js'), 'console.log("pd1");\n')
  writeFile(path.join(root, 'dist', '.DS_Store'), 'junk\n')
  writeFile(path.join(root, 'dist', '.vite', 'module-ids.json'), '{}\n')

  // 應被完全排除的開發／機密／測試目錄與檔案
  writeFile(path.join(root, '.codex', 'config.toml'), 'dev=true\n')
  writeFile(path.join(root, '.claude', 'settings.json'), '{}\n')
  writeFile(path.join(root, '.gstack', 'state.json'), '{}\n')
  writeFile(path.join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFile(path.join(root, 'tests', 'unit.test.js'), 'test\n')
  writeFile(path.join(root, 'docs', 'secret.md'), 'doc\n')
  writeFile(path.join(root, '.env.local'), 'FAKE_KEY=should-never-ship\n')
  writeFile(path.join(root, 'data', 'runtime.json'), '{"holding":"private"}\n')
  writeFile(path.join(root, 'blob-backup', 'dump.json'), '{}')
  return root
}

async function freeLoopbackPort() {
  const srv = net.createServer()
  await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port: 0 }, resolve))
  const addr = srv.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  await new Promise((resolve) => srv.close(resolve))
  if (port === 3002 || port === 3000) return freeLoopbackPort()
  return port
}

describe('build-pd-release：不可變 release 打包與驗證', () => {
  it('合成 repo 打包：排除 .codex/.claude/.gstack/tests/docs/.env*/data/測試檔，且通過 SHA256SUMS', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-out-')

    const summary = buildRelease({
      sourceRoot,
      outRoot,
      sha: SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })

    const releaseDir = path.join(outRoot, SAMPLE_SHA)
    expect(summary.releaseDir).toBe(releaseDir)
    expect(summary.targetSha).toBe(SAMPLE_SHA)
    expect(fs.existsSync(path.join(releaseDir, 'dist', 'index.html'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, 'dist', 'release-manifest.json'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, '.jcv-release-manifest.json'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, 'scripts/cron/run-collect-chips.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, 'SHA256SUMS'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, 'src', 'lib', 'helper.js'))).toBe(true)
    expect(fs.existsSync(path.join(releaseDir, 'src', 'data', 'items.json'))).toBe(true)

    // 前端專用、開發、機密、測試項目皆不得存在
    for (const absent of [
      '.codex',
      '.claude',
      '.gstack',
      '.git',
      'tests',
      'docs',
      '.env.local',
      'data',
      'blob-backup',
      'api/foo.test.js',
      'dist/.DS_Store',
      'dist/.vite',
      'src/lib/frontend-only.js',
      'src/hooks',
    ]) {
      expect(fs.existsSync(path.join(releaseDir, absent))).toBe(false)
    }

    expect(() => verifyRelease(releaseDir)).toThrow(/node_modules/)
    expect(verifyRelease(releaseDir, { requireNodeModules: false }).ok).toBe(true)

    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).toBe(0)
  })

  it('verifyRelease 預設要求 node_modules/express/package.json 且擋下外指 node_modules symlink', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-nm-')

    buildRelease({
      sourceRoot,
      outRoot,
      sha: SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    const releaseDir = path.join(outRoot, SAMPLE_SHA)
    expect(() => verifyRelease(releaseDir)).toThrow(/node_modules/)

    // 補齊 node_modules/express/package.json 但尚未更新 SHA256SUMS 時，必須因未納入而失敗
    writeFile(path.join(releaseDir, 'node_modules', 'express', 'package.json'), '{"name":"express"}\n')
    expect(() => verifyRelease(releaseDir)).toThrow(/未納入/)

    // 重新產生含 node_modules 的 SHA256SUMS 後通過驗證
    fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS'), generateSha256Sums(releaseDir), 'utf8')
    expect(verifyRelease(releaseDir).ok).toBe(true)

    // 若 node_modules 本身是指向外部的 symlink，必須失敗
    fs.rmSync(path.join(releaseDir, 'node_modules'), { recursive: true, force: true })
    const outsideNm = makeTempDir('pd1-outside-nm-')
    writeFile(path.join(outsideNm, 'express', 'package.json'), '{"name":"express"}\n')
    fs.symlinkSync(outsideNm, path.join(releaseDir, 'node_modules'))
    expect(() => assertNoForbiddenEntries(releaseDir)).toThrow(/symlink.*node_modules/)
    expect(() => verifyRelease(releaseDir)).toThrow(/symlink.*node_modules/)
  })

  it('SHA256SUMS 涵蓋 node_modules 一般檔案並排除 node_modules 內 symlink，且拒絕竄改或手動塞入 symlink', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-nm-sums-')

    buildRelease({
      sourceRoot,
      outRoot,
      sha: SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    const releaseDir = path.join(outRoot, SAMPLE_SHA)

    // 建立一般檔、隱藏檔與 node_modules 內的 symlink（檔案 symlink 與目錄 symlink）
    writeFile(path.join(releaseDir, 'node_modules', '.package-lock.json'), '{"lockfileVersion":3}\n')
    writeFile(path.join(releaseDir, 'node_modules', 'express', 'package.json'), '{"name":"express"}\n')
    writeFile(path.join(releaseDir, 'node_modules', 'express', 'bin.js'), 'console.log("ok")\n')
    fs.mkdirSync(path.join(releaseDir, 'node_modules', '.bin'), { recursive: true })
    fs.symlinkSync('../express/bin.js', path.join(releaseDir, 'node_modules', '.bin', 'demo-cli'))
    fs.symlinkSync('express', path.join(releaseDir, 'node_modules', 'express-alias'))

    fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS'), generateSha256Sums(releaseDir), 'utf8')
    const sumsText = fs.readFileSync(path.join(releaseDir, 'SHA256SUMS'), 'utf8')
    expect(sumsText).toContain('  node_modules/.package-lock.json\n')
    expect(sumsText).toContain('  node_modules/express/package.json\n')
    expect(sumsText).not.toContain('node_modules/.bin/demo-cli')
    expect(sumsText).not.toContain('express-alias')

    expect(verifyRelease(releaseDir).ok).toBe(true)
    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).toBe(0)

    // 竄改 node_modules 內檔案必須讓 verifyRelease 失敗
    fs.appendFileSync(path.join(releaseDir, 'node_modules', 'express', 'bin.js'), '// tampered\n')
    expect(() => verifyRelease(releaseDir)).toThrow(/SHA256SUMS 驗證失敗.*node_modules\/express\/bin\.js/)
    writeFile(path.join(releaseDir, 'node_modules', 'express', 'bin.js'), 'console.log("ok")\n')

    // node_modules 內出現未納入 SHA256SUMS 的一般檔必須失敗
    writeFile(path.join(releaseDir, 'node_modules', 'express', 'rogue.js'), 'export default 1\n')
    expect(() => verifyRelease(releaseDir)).toThrow(/未納入.*node_modules\/express\/rogue\.js/)
    fs.unlinkSync(path.join(releaseDir, 'node_modules', 'express', 'rogue.js'))

    // 若 SHA256SUMS 手動加入 symlink 項目必須被拒絕
    const binReal = path.join(releaseDir, 'node_modules', 'express', 'bin.js')
    const binHash = crypto.createHash('sha256').update(fs.readFileSync(binReal)).digest('hex')
    fs.appendFileSync(
      path.join(releaseDir, 'SHA256SUMS'),
      `${binHash}  node_modules/.bin/demo-cli\n`
    )
    expect(() => verifyRelease(releaseDir)).toThrow(/symlink.*node_modules\/\.bin\/demo-cli/)
  })

  it.each([...dailyFiles, 'deploy/cd/pd-cd.mjs', 'scripts/set-login-password.py', 'scripts/prod-check.mjs'])(
    '%s 會打包進 release，缺少時 verifyRelease 失敗',
    (file) => {
      const sourceRoot = createSyntheticRepo()
      const outRoot = makeTempDir('pd1-pdcd-')

      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        noPrivateOverlay: true,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
      const releaseDir = path.join(outRoot, SAMPLE_SHA)
      const packagedFile = path.join(releaseDir, file)
      expect(fs.existsSync(packagedFile)).toBe(true)

      fs.unlinkSync(packagedFile)
      expect(() => verifyRelease(releaseDir, { requireNodeModules: false })).toThrow(
        `release 缺少必要檔案：${file}`
      )
      const cli = spawnSync(
        process.execPath,
        [path.join(REPO, 'scripts/build-pd-release.mjs'), '--verify', releaseDir,
          '--allow-no-node-modules', '--allow-no-overlay'],
        { encoding: 'utf8' }
      )
      expect(cli.status).toBe(1)
      expect(cli.stderr).toContain(`release 缺少必要檔案：${file}`)
    }
  )

  it('--dist 必須搭配 --skip-build，否則立即拒絕以免建置與指定 dist 不一致', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-conflict-')
    const fakeDist = makeTempDir('pd1-dist-conflict-')
    writeFile(path.join(fakeDist, 'index.html'), '<!doctype html>\n')

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        dist: fakeDist,
        noPrivateOverlay: true,
        skipBuild: false,
        skipInstall: true,
      })
    ).toThrow(/--dist 必須搭配 --skip-build/)
  })

  it('dirty git worktree 未傳 allowDirty 時拒絕打包，傳入 allowDirty 可打包', () => {
    const repo = createSyntheticRepo()
    const init = spawnSync('git', ['init'], { cwd: repo, encoding: 'utf8' })
    expect(init.status).toBe(0)
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repo, encoding: 'utf8' })
    spawnSync('git', ['add', 'package.json'], { cwd: repo, encoding: 'utf8' })
    const commit = spawnSync('git', ['commit', '-m', 'init'], { cwd: repo, encoding: 'utf8' })
    expect(commit.status).toBe(0)
    const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).stdout.trim()

    // 其餘檔案未進版控 -> dirty
    const outRoot = makeTempDir('pd1-dirty-')
    expect(() =>
      buildRelease({
        sourceRoot: repo,
        outRoot,
        sha: headSha,
        noPrivateOverlay: true,
        skipBuild: true,
        skipInstall: true,
      })
    ).toThrow(/未提交變更/)

    const okSummary = buildRelease({
      sourceRoot: repo,
      outRoot,
      sha: headSha,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    expect(okSummary.targetSha).toBe(headSha)
  })

  it('不可變保證：同 SHA 第二次打包拒絕覆寫且不殘留 staging 目錄', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-immutable-')

    buildRelease({
      sourceRoot,
      outRoot,
      sha: SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        noPrivateOverlay: true,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
    ).toThrow(/已存在/)

    const entries = fs.readdirSync(outRoot)
    expect(entries).toEqual([SAMPLE_SHA])
  })

  it('竄改偵測：修改內容或塞入未登記檔案都會讓 verifyRelease 與 shasum 失敗', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd1-tamper-')
    buildRelease({
      sourceRoot,
      outRoot,
      sha: SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    const releaseDir = path.join(outRoot, SAMPLE_SHA)

    // 塞入未登記檔案
    const extraFile = path.join(releaseDir, 'api', 'rogue.js')
    fs.writeFileSync(extraFile, 'export default () => {}\n')
    expect(() => verifyRelease(releaseDir, { requireNodeModules: false })).toThrow(/未納入/)
    fs.unlinkSync(extraFile)
    expect(verifyRelease(releaseDir, { requireNodeModules: false }).ok).toBe(true)

    // 竄改既有檔案內容
    fs.appendFileSync(path.join(releaseDir, 'dist', 'index.html'), '<!-- tampered -->\n')
    expect(() => verifyRelease(releaseDir, { requireNodeModules: false })).toThrow(/不符|失敗/)
    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).not.toBe(0)
  })

  it('assertNoForbiddenEntries 擋下 .codex/.claude/.gstack/tests/docs/.env.local/oauth.json 與 symlink', () => {
    const envDir = makeTempDir('pd1-env-')
    writeFile(path.join(envDir, '.env.local'), 'SECRET=1')
    expect(() => assertNoForbiddenEntries(envDir)).toThrow(/包含環境憑證檔/)

    for (const rel of [
      '.codex/x',
      '.claude/x',
      '.gstack/x',
      'tests/x.js',
      'docs/x.md',
      '.env.local',
      'oauth.json',
    ]) {
      const dir = makeTempDir('pd1-forbid-')
      writeFile(path.join(dir, rel), 'x')
      expect(() => assertNoForbiddenEntries(dir)).toThrow(/禁止項目/)
    }

    const symDir = makeTempDir('pd1-symlink-')
    const outside = makeTempDir('pd1-outside-')
    writeFile(path.join(outside, 'secret.txt'), 'nope')
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(symDir, 'leak.txt'))
    expect(() => assertNoForbiddenEntries(symDir)).toThrow(/symlink/)
  })

  it('assertLocalImportsResolved 與 stripJsComments 正確處理 regex 字面值內的引號與斜線', () => {
    const dir = makeTempDir('pd1-import-')
    writeFile(path.join(dir, 'api', 'broken.js'), 'import { x } from "./missing-module.js"\nexport default x\n')
    expect(() => assertLocalImportsResolved(dir)).toThrow(/無法解析.*missing-module\.js/su)

    // 迴歸測試：api/_lib/local-env.js 形態的 /^['"]|['"]$/g 不應讓引號狀態失真，註解範例應被剝除
    const regexQuotesDir = makeTempDir('pd1-regex-quotes-')
    writeFile(path.join(regexQuotesDir, 'api', 'ok-helper.js'), 'export const ok = 1;\n')
    writeFile(
      path.join(regexQuotesDir, 'api', 'env-like.js'),
      [
        "const value = rawValue.replace(/^['\"]|['\"]$/g, '')",
        '// import { ghost } from "./commented-nonexistent.js"',
        'import { ok } from "./ok-helper.js"',
        'export default value || ok',
      ].join('\n')
    )
    expect(() => assertLocalImportsResolved(regexQuotesDir)).not.toThrow()

    // 迴歸測試：/https?:\/\// 後方的同行真實 import 仍須被抓到
    const regexSlashDir = makeTempDir('pd1-regex-slash-')
    writeFile(
      path.join(regexSlashDir, 'api', 'slash.js'),
      "const re = /https?:\\/\\//i; const mod = import('./missing-after-regex.js'); export default [re, mod];\n"
    )
    expect(() => assertLocalImportsResolved(regexSlashDir)).toThrow(/missing-after-regex\.js/u)

    const stripped = stripJsComments('const r = /https?:\\/\\//i; /* c */ // tail\nconst s = `${/*c*/ 1}`')
    expect(stripped).toContain('/https?:\\/\\//i')
    expect(stripped).not.toContain('tail')
  })

  it('真實 repo 打包（合成 dist，免 install）通過全部相對模組檢查、身分驗證並可起 local-preview-server 驗證', async () => {
    const outRoot = makeTempDir('pd1-real-')
    const fakeDist = makeTempDir('pd1-dist-')
    writeFile(path.join(fakeDist, 'index.html'), '<!doctype html><title>real-smoke</title>\n')
    writeFile(path.join(fakeDist, 'assets', 'main.js'), 'console.log("ok");\n')

    const summary = buildRelease({
      sourceRoot: REPO,
      outRoot,
      sha: SAMPLE_SHA,
      dist: fakeDist,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })

    expect(summary.sections.api.files).toBeGreaterThanOrEqual(180)
    expect(verifyRelease(summary.releaseDir, { requireNodeModules: false }).ok).toBe(true)
    expect(
      resolveRuntimeReleaseIdentity({
        cwd: summary.releaseDir,
        env: { APP_BUILD_SHA: SAMPLE_SHA },
      })
    ).toEqual({
      gitCommit: SAMPLE_SHA,
      releasePath: fs.realpathSync(summary.releaseDir),
    })

    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: summary.releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).toBe(0)

    const port = await freeLoopbackPort()
    const serverScript = path.join(summary.releaseDir, 'scripts', 'local-preview-server.mjs')
    const distDir = path.join(summary.releaseDir, 'dist')
    const child = spawn(
      process.execPath,
      [serverScript, 'serve', '--root', distDir, '--host', '127.0.0.1', '--port', String(port)],
      { cwd: summary.releaseDir, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    cleanups.push(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await new Promise((resolve) => child.once('exit', resolve))
      }
    })

    await new Promise((resolve, reject) => {
      let stderr = ''
      const timer = setTimeout(() => reject(new Error(`preview server timeout: ${stderr}`)), 10_000)
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        stderr += chunk
        if (stderr.includes('"event":"listening"')) {
          clearTimeout(timer)
          resolve(undefined)
        }
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`preview server exited early (${code}): ${stderr}`))
      })
    })

    const verify = spawnSync(
      process.execPath,
      [
        serverScript,
        'verify',
        '--root',
        distDir,
        '--url',
        `http://127.0.0.1:${port}`,
        '--asset',
        'assets/main.js',
      ],
      { cwd: summary.releaseDir, encoding: 'utf8' }
    )
    expect(verify.status).toBe(0)
  })
})

describe('config/launchd/local.jcv.pd-api.plist.template 與 scripts/ensure-server.sh', () => {
  it('無 .nvm 或開發複本路徑，且替換 placeholder 後通過 plutil -lint 與 plutil -p 檢查', () => {
    const content = fs.readFileSync(API_PLIST, 'utf8')
    expect(content).not.toMatch(/\.nvm|96b7ddec-copy|app\/test|api-release|npx/)
    expect(content).toContain('<string>local.jcv.pd-api</string>')
    expect(content).toContain('__RELEASE_ROOT__/scripts/vercel-api-server.mjs')
    expect(content).toContain('<key>NODE_ENV</key>')
    expect(content).toContain('<string>production</string>')
    expect(content).toContain('<key>DEPLOY_ENV_DIR</key>')
    expect(content).toContain('<key>STORAGE_LOCAL_DATA_DIR</key>')

    if (process.platform === 'darwin') {
      const lint = spawnSync('/usr/bin/plutil', ['-lint', API_PLIST], { encoding: 'utf8' })
      expect(lint.status).toBe(0)

      const tmpDir = makeTempDir('pd1-plist-')
      const rendered = path.join(tmpDir, 'local.jcv.pd-api.plist')
      const replaced = content
        .replaceAll('__NODE_BIN__', '/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node')
        .replaceAll('__NODE_BIN_DIR__', '/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin')
        .replaceAll('__RELEASE_ROOT__', `/Volumes/JCV-Projects/runtime/portfolio-dashboard/releases/${SAMPLE_SHA}`)
        .replaceAll('__TARGET_SHA__', SAMPLE_SHA)
        .replaceAll('__DEPLOY_ENV_DIR__', '/Volumes/JCV-Projects/runtime/portfolio-dashboard/config')
        .replaceAll('__STORAGE_LOCAL_DATA_DIR__', '/Volumes/JCV-Projects/runtime/portfolio-dashboard/data')
        .replaceAll('__HOME__', '/Users/chenkuichen')
        .replaceAll('__API_PORT__', '3000')
        .replaceAll('__LOG_DIR__', '/Volumes/JCV-Projects/runtime/portfolio-dashboard/logs')
      fs.writeFileSync(rendered, replaced, 'utf8')

      const renderedLint = spawnSync('/usr/bin/plutil', ['-lint', rendered], { encoding: 'utf8' })
      expect(renderedLint.status).toBe(0)
      const parsed = spawnSync('/usr/bin/plutil', ['-p', rendered], { encoding: 'utf8' })
      expect(parsed.status).toBe(0)
      expect(parsed.stdout).not.toMatch(/\.nvm|96b7ddec-copy|app\/test|api-release|__[A-Z0-9_]+__/)
    }
  })

  it('ensure-server.sh 優先使用固定 toolchain node（在 command -v 與 ~/.nvm 之前）且仍支援 PD_PREVIEW_NODE 覆寫', () => {
    const src = fs.readFileSync(ENSURE_SERVER, 'utf8')
    const idxOverride = src.indexOf('PD_PREVIEW_NODE')
    const idxToolchain = src.indexOf('/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node')
    const idxCommand = src.indexOf('command -v node')
    const idxNvm = src.indexOf('$HOME/.nvm/versions/node/v24.13.1/bin/node')
    expect(idxOverride).toBeGreaterThan(-1)
    expect(idxToolchain).toBeGreaterThan(idxOverride)
    expect(idxCommand).toBeGreaterThan(idxToolchain)
    expect(idxNvm).toBeGreaterThan(idxCommand)
  })
})

describe('build-pd-release：PD-4 私有覆蓋整合（假對照值）', () => {
  const PD4_SAMPLE_SHA = 'a'.repeat(40)
  function writeFakeOverlay(dir, replaceFiles) {
    const overlayPath = path.join(dir, 'private-overlay.json')
    const payload = {
      schemaVersion: 1,
      strings: {
        zhName: { from: '示範乙', to: '測試甲' },
        enLower: { from: 'demoinsider', to: 'fakeinsider' },
        enPascal: { from: 'Demoinsider', to: 'Fakeinsider' },
        enUpper: { from: 'DEMOINSIDER', to: 'FAKEINSIDER' },
      },
      fileRenames: [
        { from: 'src/seedDataDemoinsider.js', to: 'src/seedDataFakeinsider.js' },
        { from: 'scripts/run-demoinsider-analysis.mjs', to: 'scripts/run-fakeinsider-analysis.mjs' },
      ],
      stockCode: {
        from: '9990',
        to: '1234',
        replaceFiles,
        preserveFiles: ['tests/api/valuation.test.js', 'tests/lib/stockClassifier.test.js'],
      },
    }
    fs.mkdirSync(path.dirname(overlayPath), { recursive: true })
    fs.writeFileSync(overlayPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    fs.chmodSync(overlayPath, 0o600)
    return overlayPath
  }

  it('預設必須套用私有覆蓋：找不到對照檔時 fail closed，且同時指定 --no-private-overlay 會衝突', () => {
    const sourceRoot = createSyntheticRepo()
    const outRoot = makeTempDir('pd4-missing-out-')
    const missingOverlay = path.join(makeTempDir('pd4-missing-cfg-'), 'absent.json')

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
        env: { PD_PRIVATE_OVERLAY_PATH: missingOverlay },
      })
    ).toThrow(/找不到私有對照檔/u)

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        privateOverlay: missingOverlay,
        noPrivateOverlay: true,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
    ).toThrow(/不得同時使用/u)
  })

  it('合成 repo 套用假對照檔：不改動來源 repo、還原檔名與內容、維持 public targetSha 並寫入 overlayDigest 與無洩漏 receipt', () => {
    const sourceRoot = createSyntheticRepo()
    writeFile(
      path.join(sourceRoot, 'src', 'seedDataDemoinsider.js'),
      "// 示範乙 / 9990\nexport const INIT_HOLDINGS_DEMOINSIDER = [{ code: '9990', name: '示範乙' }]\n"
    )
    writeFile(
      path.join(sourceRoot, 'src', 'seedData.js'),
      "export { INIT_HOLDINGS_DEMOINSIDER } from './seedDataDemoinsider.js'\nexport const ID = 'demoinsider'\n"
    )
    writeFile(
      path.join(sourceRoot, 'api', 'healthz.js'),
      'import { INIT_HOLDINGS_DEMOINSIDER } from "../src/seedData.js"; export default () => INIT_HOLDINGS_DEMOINSIDER;\n'
    )
    writeFile(
      path.join(sourceRoot, 'scripts', 'run-demoinsider-analysis.mjs'),
      "console.log('示範乙', '9990', 'demoinsider')\n"
    )

    const outRoot = makeTempDir('pd4-synth-out-')
    const cfgDir = makeTempDir('pd4-synth-cfg-')
    const receiptPath = path.join(makeTempDir('pd4-synth-rcpt-'), 'overlay-receipt.json')
    const overlayPath = writeFakeOverlay(cfgDir, [
      'src/seedDataDemoinsider.js',
      'src/seedData.js',
      'scripts/run-demoinsider-analysis.mjs',
    ])

    const sourceSeedBefore = fs.readFileSync(
      path.join(sourceRoot, 'src', 'seedDataDemoinsider.js'),
      'utf8'
    )

    const summary = buildRelease({
      sourceRoot,
      outRoot,
      sha: PD4_SAMPLE_SHA,
      privateOverlay: overlayPath,
      overlayReceipt: receiptPath,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })

    // 來源 repo 未被改動
    expect(
      fs.readFileSync(path.join(sourceRoot, 'src', 'seedDataDemoinsider.js'), 'utf8')
    ).toBe(sourceSeedBefore)
    expect(fs.existsSync(path.join(sourceRoot, 'src', 'seedDataFakeinsider.js'))).toBe(false)

    // release 目錄內已還原且無舊檔名
    const releaseDir = summary.releaseDir
    expect(fs.existsSync(path.join(releaseDir, 'src', 'seedDataDemoinsider.js'))).toBe(false)
    expect(fs.existsSync(path.join(releaseDir, 'src', 'seedDataFakeinsider.js'))).toBe(true)
    expect(
      fs.readFileSync(path.join(releaseDir, 'src', 'seedDataFakeinsider.js'), 'utf8')
    ).toContain("code: '1234', name: '測試甲'")
    expect(fs.readFileSync(path.join(releaseDir, 'src', 'seedData.js'), 'utf8')).toContain(
      "from './seedDataFakeinsider.js'"
    )

    // manifest 維持公開 targetSha 並附帶 overlayDigest
    const canonical = JSON.parse(
      fs.readFileSync(path.join(releaseDir, '.jcv-release-manifest.json'), 'utf8')
    )
    const publicManifest = JSON.parse(
      fs.readFileSync(path.join(releaseDir, 'dist', 'release-manifest.json'), 'utf8')
    )
    expect(canonical.targetSha).toBe(PD4_SAMPLE_SHA)
    expect(publicManifest.targetSha).toBe(PD4_SAMPLE_SHA)
    expect(canonical.overlayDigest).toMatch(/^[0-9a-f]{64}$/u)
    expect(publicManifest.overlayDigest).toBe(canonical.overlayDigest)
    expect(summary.overlayDigest).toBe(canonical.overlayDigest)

    expect(
      verifyRelease(releaseDir, { requireNodeModules: false, requireOverlayDigest: true }).ok
    ).toBe(true)
    expect(
      resolveRuntimeReleaseIdentity({
        cwd: releaseDir,
        env: { APP_BUILD_SHA: PD4_SAMPLE_SHA, APP_OVERLAY_DIGEST: canonical.overlayDigest },
      })
    ).toEqual({
      gitCommit: PD4_SAMPLE_SHA,
      releasePath: fs.realpathSync(releaseDir),
      overlayDigest: canonical.overlayDigest,
    })

    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).toBe(0)

    // receipt 在 release 外、權限 0600 且絕不含假對照目標值
    expect(fs.statSync(receiptPath).mode & 0o777).toBe(0o600)
    const rawReceipt = fs.readFileSync(receiptPath, 'utf8')
    expect(rawReceipt).not.toContain('測試甲')
    expect(rawReceipt).not.toMatch(/fakeinsider/iu)
    expect(rawReceipt).not.toContain('1234')
    expect(rawReceipt).not.toContain('seedDataFakeinsider')
  })

  it('預先 build 的 --dist 若仍含示範乙，套用私有覆蓋打包時 fail closed', () => {
    const sourceRoot = createSyntheticRepo()
    writeFile(
      path.join(sourceRoot, 'scripts', 'run-demoinsider-analysis.mjs'),
      "console.log('demoinsider')\n"
    )
    const badDist = makeTempDir('pd4-baddist-')
    writeFile(path.join(badDist, 'index.html'), '<!doctype html><title>示範乙</title>\n')

    const outRoot = makeTempDir('pd4-baddist-out-')
    const cfgDir = makeTempDir('pd4-baddist-cfg-')
    const overlayPath = writeFakeOverlay(cfgDir, ['src/seedDataDemoinsider.js'])

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: SAMPLE_SHA,
        dist: badDist,
        privateOverlay: overlayPath,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
    ).toThrow(/殘留檢查失敗/u)
  })

  it('真實 repo 打包（合成 dist，套用假對照檔，免 install）通過相對模組檢查、零殘留且 SHA256SUMS 一致', () => {
    const outRoot = makeTempDir('pd4-real-out-')
    const cfgDir = makeTempDir('pd4-real-cfg-')
    const fakeDist = makeTempDir('pd4-real-dist-')
    const receiptPath = path.join(makeTempDir('pd4-real-rcpt-'), 'overlay-receipt.json')
    writeFile(path.join(fakeDist, 'index.html'), '<!doctype html><title>real-overlay-smoke</title>\n')
    writeFile(path.join(fakeDist, 'assets', 'main.js'), 'console.log("ok");\n')

    const overlayPath = writeFakeOverlay(cfgDir, [
      'src/seedDataDemoinsider.js',
      'src/seedData.js',
      'src/components/Header.jsx',
      'src/lib/viewModeContract.js',
      'src/data/companyProfiles.json',
      'src/data/themeClassification.json',
      'api/_lib/portfolio-policy.js',
      'api/_lib/trade-audit.js',
      'api/_lib/morning-note.js',
      'scripts/run-demoinsider-analysis.mjs',
      'agent-bridge-standalone/workers/morning-note-worker.mjs',
      'agent-bridge-standalone/workers/tw-events-worker.mjs',
    ])

    const summary = buildRelease({
      sourceRoot: REPO,
      outRoot,
      sha: PD4_SAMPLE_SHA,
      dist: fakeDist,
      privateOverlay: overlayPath,
      overlayReceipt: receiptPath,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })

    const releaseDir = summary.releaseDir
    expect(fs.existsSync(path.join(releaseDir, 'src', 'seedDataDemoinsider.js'))).toBe(false)
    expect(fs.existsSync(path.join(releaseDir, 'src', 'seedDataFakeinsider.js'))).toBe(true)
    expect(
      verifyRelease(releaseDir, { requireNodeModules: false, requireOverlayDigest: true }).ok
    ).toBe(true)

    const shasum = spawnSync('shasum', ['-a', '256', '-c', 'SHA256SUMS'], {
      cwd: releaseDir,
      encoding: 'utf8',
    })
    expect(shasum.status).toBe(0)

    const rawReceipt = fs.readFileSync(receiptPath, 'utf8')
    expect(rawReceipt).not.toContain('測試甲')
    expect(rawReceipt).not.toMatch(/fakeinsider/iu)
    expect(rawReceipt).not.toContain('1234')
  })

  it('CLI --verify 預設強制要求已套用私有覆蓋且驗證 overlaySha256 格式與無殘留字樣，--allow-no-overlay 才放行未覆蓋產物', () => {
    const sourceRoot = createSyntheticRepo()
    writeFile(
      path.join(sourceRoot, 'src', 'seedDataDemoinsider.js'),
      "// 示範乙 / 9990\nexport const INIT_HOLDINGS_DEMOINSIDER = [{ code: '9990', name: '示範乙' }]\n"
    )
    writeFile(
      path.join(sourceRoot, 'scripts', 'run-demoinsider-analysis.mjs'),
      "console.log('示範乙', '9990', 'demoinsider')\n"
    )
    const outRootNoOverlay = makeTempDir('pd4-verify-noov-')
    buildRelease({
      sourceRoot,
      outRoot: outRootNoOverlay,
      sha: PD4_SAMPLE_SHA,
      noPrivateOverlay: true,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    const noOverlayReleaseDir = path.join(outRootNoOverlay, PD4_SAMPLE_SHA)
    const cliScript = path.join(REPO, 'scripts', 'build-pd-release.mjs')

    // 未加 --allow-no-overlay 時 CLI --verify 必須失敗
    const strictVerify = spawnSync(
      process.execPath,
      [cliScript, '--verify', noOverlayReleaseDir, '--allow-no-node-modules'],
      { encoding: 'utf8' }
    )
    expect(strictVerify.status).not.toBe(0)
    expect(strictVerify.stderr).toMatch(/缺少 overlayDigest/u)

    // 加 --allow-no-overlay 才通過並印出 overlay=none
    const allowNoOverlayVerify = spawnSync(
      process.execPath,
      [cliScript, '--verify', noOverlayReleaseDir, '--allow-no-node-modules', '--allow-no-overlay'],
      { encoding: 'utf8' }
    )
    expect(allowNoOverlayVerify.status).toBe(0)
    expect(allowNoOverlayVerify.stdout).toContain('overlay=none')

    // 已覆蓋 release：--verify 預設通過並印出 overlay=<64-hex>；若竄改 overlaySha256 或含殘留佔位字樣則失敗
    const outRootOv = makeTempDir('pd4-verify-ov-')
    const cfgDir = makeTempDir('pd4-verify-cfg-')
    const overlayPath = writeFakeOverlay(cfgDir, [
      'src/seedDataDemoinsider.js',
      'scripts/run-demoinsider-analysis.mjs',
    ])
    const receiptPath = path.join(makeTempDir('pd4-verify-rcpt-'), 'receipt.json')
    const summary = buildRelease({
      sourceRoot,
      outRoot: outRootOv,
      sha: PD4_SAMPLE_SHA,
      privateOverlay: overlayPath,
      overlayReceipt: receiptPath,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    const ovVerify = spawnSync(
      process.execPath,
      [cliScript, '--verify', summary.releaseDir, '--allow-no-node-modules'],
      { encoding: 'utf8' }
    )
    expect(ovVerify.status).toBe(0)
    expect(ovVerify.stdout).toContain(`overlay=${summary.overlayDigest}`)

    // 無效 overlaySha256 必須被 verifyRelease 拒絕
    const manifestPath = path.join(summary.releaseDir, '.jcv-release-manifest.json')
    const publicManifestPath = path.join(summary.releaseDir, 'dist', 'release-manifest.json')
    const sumsPath = path.join(summary.releaseDir, 'SHA256SUMS')
    const origManifest = fs.readFileSync(manifestPath, 'utf8')
    const badManifest = JSON.parse(origManifest)
    badManifest.overlaySha256 = 'bad-sha'
    fs.writeFileSync(manifestPath, `${JSON.stringify(badManifest)}\n`, 'utf8')
    expect(() =>
      verifyRelease(summary.releaseDir, { requireNodeModules: false, requireOverlayDigest: true })
    ).toThrow(/overlaySha256 無效/u)

    // 還原 manifest，將 dist/index.html 注入 示範乙 並重簽 SHA256SUMS/manifest，verifyRelease 仍須抓出殘留
    fs.writeFileSync(manifestPath, origManifest, 'utf8')
    const indexPath = path.join(summary.releaseDir, 'dist', 'index.html')
    fs.writeFileSync(indexPath, '<!doctype html><title>示範乙</title>\n', 'utf8')
    const updatedManifest = JSON.parse(origManifest)
    const indexBytes = fs.readFileSync(indexPath)
    const indexSha = crypto.createHash('sha256').update(indexBytes).digest('hex')
    for (const item of updatedManifest.artifacts) {
      if (item.path === 'dist/index.html') {
        item.bytes = indexBytes.length
        item.sha256 = indexSha
      }
    }
    const updatedPublic = JSON.parse(fs.readFileSync(publicManifestPath, 'utf8'))
    updatedPublic.artifactRootHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(updatedManifest.artifacts))
      .digest('hex')
    fs.writeFileSync(manifestPath, `${JSON.stringify(updatedManifest)}\n`, 'utf8')
    fs.writeFileSync(publicManifestPath, `${JSON.stringify(updatedPublic)}\n`, 'utf8')
    fs.writeFileSync(sumsPath, generateSha256Sums(summary.releaseDir), 'utf8')
    expect(() =>
      verifyRelease(summary.releaseDir, { requireNodeModules: false, requireOverlayDigest: true })
    ).toThrow(/殘留檢查失敗/u)
  })

  it('summary 含 1234 位元組數、Vite 8-char hash 或 runId 時不誤報外洩；但實際敏感檔名外洩於 publish 前即中止且不發布目錄', () => {
    const sourceRoot = createSyntheticRepo()
    writeFile(
      path.join(sourceRoot, 'src', 'seedDataDemoinsider.js'),
      "// 示範乙 / 9990\nexport const INIT_HOLDINGS_DEMOINSIDER = [{ code: '9990', name: '示範乙' }]\n"
    )
    writeFile(
      path.join(sourceRoot, 'scripts', 'run-demoinsider-analysis.mjs'),
      "console.log('示範乙', '9990', 'demoinsider')\n"
    )
    const cfgDir = makeTempDir('pd4-sumleak-cfg-')
    const overlayPath = writeFakeOverlay(cfgDir, [
      'src/seedDataDemoinsider.js',
      'scripts/run-demoinsider-analysis.mjs',
    ])

    // 1. Vite chunk hash 與 1234 bytes 大小與含 1234 的 runId 不應誤報失敗
    const goodDist = makeTempDir('pd4-sumleak-gooddist-')
    writeFile(path.join(goodDist, 'index.html'), '<!doctype html><title>ok</title>\n')
    writeFile(path.join(goodDist, 'assets', 'index-a1234bCd.js'), 'x'.repeat(1234))
    const outRootOk = makeTempDir('pd4-sumleak-okout-')
    const receiptOk = path.join(makeTempDir('pd4-sumleak-okrcpt-'), 'receipt.json')
    const okSummary = buildRelease({
      sourceRoot,
      outRoot: outRootOk,
      sha: PD4_SAMPLE_SHA,
      dist: goodDist,
      runId: 'pd-release-2026-12-09T12-34-00-000Z',
      privateOverlay: overlayPath,
      overlayReceipt: receiptOk,
      skipBuild: true,
      skipInstall: true,
      allowDirty: true,
    })
    expect(okSummary.distFiles.some((f) => f.bytes === 1234)).toBe(true)

    // 2. 若 dist/assets 檔名洩漏目標英文 id，須在 publish targetDir 與寫出 receipt 前中止
    const leakDist = makeTempDir('pd4-sumleak-baddist-')
    writeFile(path.join(leakDist, 'index.html'), '<!doctype html><title>ok</title>\n')
    writeFile(path.join(leakDist, 'assets', 'seedDataFakeinsider-abc12345.js'), 'export default 1;\n')
    const outRootBad = makeTempDir('pd4-sumleak-badout-')
    const receiptBad = path.join(makeTempDir('pd4-sumleak-badrcpt-'), 'receipt.json')
    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot: outRootBad,
        sha: PD4_SAMPLE_SHA,
        dist: leakDist,
        privateOverlay: overlayPath,
        overlayReceipt: receiptBad,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
    ).toThrow(/意外包含私有對照/u)
    expect(fs.existsSync(path.join(outRootBad, PD4_SAMPLE_SHA))).toBe(false)
    expect(fs.existsSync(receiptBad)).toBe(false)
  })

  it('receipt 寫入位置無效（pre-build 目錄與 post-renameSync 唯讀父目錄）皆不留下未附 receipt 的 release 目錄', () => {
    const sourceRoot = createSyntheticRepo()
    writeFile(
      path.join(sourceRoot, 'scripts', 'run-demoinsider-analysis.mjs'),
      "console.log('demoinsider')\n"
    )
    const outRoot = makeTempDir('pd4-rollback-out-')
    const cfgDir = makeTempDir('pd4-rollback-cfg-')
    const overlayPath = writeFakeOverlay(cfgDir, ['src/seedDataDemoinsider.js'])
    const badReceiptDir = makeTempDir('pd4-rollback-dir-')

    expect(() =>
      buildRelease({
        sourceRoot,
        outRoot,
        sha: PD4_SAMPLE_SHA,
        privateOverlay: overlayPath,
        overlayReceipt: badReceiptDir,
        skipBuild: true,
        skipInstall: true,
        allowDirty: true,
      })
    ).toThrow(/一般檔案/u)

    expect(fs.existsSync(path.join(outRoot, PD4_SAMPLE_SHA))).toBe(false)

    // 實際觸發 renameSync 之後 writeReceiptFile 失敗的回滾路徑（非 root 帳號下 0o555 父目錄）
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      const readOnlyDir = makeTempDir('pd4-rollback-ro-')
      cleanups.push(() => {
        try {
          fs.chmodSync(readOnlyDir, 0o755)
        } catch {
          // ignore cleanup chmod
        }
      })
      fs.chmodSync(readOnlyDir, 0o555)
      const unwriteableReceipt = path.join(readOnlyDir, 'receipt.json')
      expect(() =>
        buildRelease({
          sourceRoot,
          outRoot,
          sha: PD4_SAMPLE_SHA,
          privateOverlay: overlayPath,
          overlayReceipt: unwriteableReceipt,
          skipBuild: true,
          skipInstall: true,
          allowDirty: true,
        })
      ).toThrow(/EACCES|permission/iu)
      expect(fs.existsSync(path.join(outRoot, PD4_SAMPLE_SHA))).toBe(false)
      expect(fs.existsSync(unwriteableReceipt)).toBe(false)
    }
  })
})

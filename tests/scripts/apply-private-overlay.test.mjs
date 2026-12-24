// @vitest-environment node
// PD-4：正式 release 私有覆蓋工具測試（全程使用假對照值，絕不含真實名稱或代號）。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  applyPrivateOverlay,
  assertNoOverlayValuesLeaked,
  assertNonGitTarget,
  loadPrivateOverlayConfig,
  resolveOverlayPath,
} from '../../scripts/release/apply-private-overlay.mjs'
import { prepareOverlayWorkCopy } from '../../scripts/build-pd-release.mjs'

const REPO = process.cwd()
const CLI_SCRIPT = path.join(REPO, 'scripts', 'release', 'apply-private-overlay.mjs')
const SAMPLE_SHA = 'a'.repeat(40)

const cleanups = []
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) {
    fn()
  }
})

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return fs.realpathSync(dir)
}

function writeFile(filePath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
  fs.chmodSync(filePath, mode)
}

function makeFakeOverlayConfig(overrides = {}) {
  return {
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
      replaceFiles: [
        'src/seedDataDemoinsider.js',
        'src/seedData.js',
        'api/_lib/portfolio-policy.js',
        'scripts/run-demoinsider-analysis.mjs',
      ],
      preserveFiles: ['tests/api/valuation.test.js', 'tests/lib/stockClassifier.test.js'],
    },
    ...overrides,
  }
}

function writeFakeOverlayFile(dir, config = makeFakeOverlayConfig(), mode = 0o600) {
  const overlayPath = path.join(dir, 'private-overlay.json')
  writeFile(overlayPath, `${JSON.stringify(config, null, 2)}\n`, mode)
  return overlayPath
}

function loadDeploySection41OverlayConfig() {
  const deployMd = fs.readFileSync(path.join(REPO, 'DEPLOY.md'), 'utf8')
  const section41 = deployMd.split('### 4.1')[1]?.split('### 4.2')[0] || ''
  const match = section41.match(/```json\s*\n([\s\S]*?)\n```/u)
  if (!match) throw new Error('DEPLOY.md 4.1 JSON example not found')
  const config = JSON.parse(match[1])
  config.strings.zhName.to = '測試甲'
  config.strings.enLower.to = 'fakeinsider'
  config.strings.enPascal.to = 'Fakeinsider'
  config.strings.enUpper.to = 'FAKEINSIDER'
  config.stockCode.to = '1234'
  config.fileRenames = config.fileRenames.map((entry) => ({
    from: entry.from,
    to: entry.to.replace('<Real_Pascal>', 'Fakeinsider').replace('<real_lower>', 'fakeinsider'),
  }))
  return config
}

function createReleaseCopyFixture() {
  const target = makeTempDir('pd4-target-')
  writeFile(
    path.join(target, 'src', 'seedDataDemoinsider.js'),
    "// Persona B · 示範乙 / 9990\nexport const INIT_HOLDINGS_DEMOINSIDER = [{ code: '9990', name: '示範乙' }]\n"
  )
  writeFile(
    path.join(target, 'src', 'seedData.js'),
    "export { INIT_HOLDINGS_DEMOINSIDER } from './seedDataDemoinsider.js'\nexport const META = { 9990: { name: '示範乙' } }\n"
  )
  writeFile(
    path.join(target, 'api', '_lib', 'portfolio-policy.js'),
    "export const MAP = { 9990: 'demoinsider', label: 'Demoinsider', upper: 'DEMOINSIDER', zh: '示範乙' }\n"
  )
  writeFile(
    path.join(target, 'scripts', 'run-demoinsider-analysis.mjs'),
    "const item = { code: '9990', name: '示範乙', id: 'demoinsider' }\n"
  )
  writeFile(
    path.join(target, 'tests', 'api', 'valuation.test.js'),
    "export const preservedFixtureA = { code: '9990' }\n"
  )
  writeFile(
    path.join(target, 'tests', 'lib', 'stockClassifier.test.js'),
    "export const preservedFixtureB = classifyStock('9990')\n"
  )
  writeFile(
    path.join(target, 'src', 'unrelated.js'),
    "export const ids = [19990, 99901, 'a9990', '9990b']\n"
  )
  return target
}

function assertNoFakeTargets(text) {
  expect(text).not.toContain('測試甲')
  expect(text).not.toMatch(/fakeinsider/iu)
  expect(text).not.toContain('1234')
  expect(text).not.toContain('seedDataFakeinsider')
  expect(text).not.toContain('run-fakeinsider-analysis')
}

describe('apply-private-overlay：正式 release 私有覆蓋', () => {
  it('正常還原中文名、三種英文大小寫、檔名、白名單 9990，並產生決定性 digest 與無洩漏 receipt', () => {
    const targetA = createReleaseCopyFixture()
    const targetB = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-cfg-')
    const outDir = makeTempDir('pd4-out-')
    const overlayPath = writeFakeOverlayFile(cfgDir)
    const receiptA = path.join(outDir, 'receipt-a.json')
    const receiptB = path.join(outDir, 'receipt-b.json')

    const resA = applyPrivateOverlay({
      targetDir: targetA,
      overlayPath,
      receiptPath: receiptA,
      publicSha: SAMPLE_SHA,
    })
    const resB = applyPrivateOverlay({
      targetDir: targetB,
      overlayPath,
      receiptPath: receiptB,
      publicSha: SAMPLE_SHA,
    })

    // 檔名還原完成，舊檔名不存在
    expect(fs.existsSync(path.join(targetA, 'src', 'seedDataDemoinsider.js'))).toBe(false)
    expect(fs.existsSync(path.join(targetA, 'scripts', 'run-demoinsider-analysis.mjs'))).toBe(false)
    expect(fs.existsSync(path.join(targetA, 'src', 'seedDataFakeinsider.js'))).toBe(true)
    expect(fs.existsSync(path.join(targetA, 'scripts', 'run-fakeinsider-analysis.mjs'))).toBe(true)

    // 內容與匯入路徑還原完成
    const renamedSeed = fs.readFileSync(path.join(targetA, 'src', 'seedDataFakeinsider.js'), 'utf8')
    expect(renamedSeed).toContain('測試甲')
    expect(renamedSeed).toContain('FAKEINSIDER')
    expect(renamedSeed).toContain("code: '1234'")

    const seedIndex = fs.readFileSync(path.join(targetA, 'src', 'seedData.js'), 'utf8')
    expect(seedIndex).toContain("from './seedDataFakeinsider.js'")
    expect(seedIndex).toContain('1234:')

    const policy = fs.readFileSync(path.join(targetA, 'api', '_lib', 'portfolio-policy.js'), 'utf8')
    expect(policy).toContain("1234: 'fakeinsider'")
    expect(policy).toContain("label: 'Fakeinsider'")
    expect(policy).toContain("upper: 'FAKEINSIDER'")
    expect(policy).toContain("zh: '測試甲'")

    // 既有 2 處 9990 被保留不變；非字界數字未受影響
    expect(
      fs.readFileSync(path.join(targetA, 'tests', 'api', 'valuation.test.js'), 'utf8')
    ).toContain("'9990'")
    expect(
      fs.readFileSync(path.join(targetA, 'tests', 'lib', 'stockClassifier.test.js'), 'utf8')
    ).toContain("'9990'")
    expect(fs.readFileSync(path.join(targetA, 'src', 'unrelated.js'), 'utf8')).toContain(
      '19990, 99901'
    )

    // 決定性 digest
    expect(resA.treeDigest).toBe(resB.treeDigest)
    expect(resA.overlayDigest).toBe(resB.overlayDigest)

    // receipt 權限 0600 且絕不含對照目標值
    expect(fs.statSync(receiptA).mode & 0o777).toBe(0o600)
    const rawReceipt = fs.readFileSync(receiptA, 'utf8')
    assertNoFakeTargets(rawReceipt)

    const parsedReceipt = JSON.parse(rawReceipt)
    expect(parsedReceipt.publicSha).toBe(SAMPLE_SHA)
    expect(parsedReceipt.counts).toEqual({
      zhName: 5,
      enLower: 2,
      enPascal: 2,
      enUpper: 3,
      stockCodeReplaced: 5,
      stockCodePreserved: 2,
      fileRenames: 2,
      filesModified: 4,
      totalReplacements: 17,
    })
    expect(parsedReceipt.preservedStockCodeFiles).toEqual([
      'tests/api/valuation.test.js',
      'tests/lib/stockClassifier.test.js',
    ])
    expect(parsedReceipt.renamedFiles).toHaveLength(2)
  })

  it('未列入白名單的新增 9990 出現會 fail closed 且在中止前不修改任何檔案', () => {
    const target = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-unlisted-cfg-')
    const outDir = makeTempDir('pd4-unlisted-out-')
    const overlayPath = writeFakeOverlayFile(cfgDir)
    const receiptPath = path.join(outDir, 'receipt.json')

    writeFile(path.join(target, 'src', 'new-test-number.js'), "export const num = '9990'\n")
    const beforeSeed = fs.readFileSync(path.join(target, 'src', 'seedData.js'), 'utf8')

    expect(() => applyPrivateOverlay({ targetDir: target, overlayPath, receiptPath })).toThrow(
      /src\/new-test-number\.js/u
    )

    // fail closed 前不得改動任何檔案或寫出 receipt
    expect(fs.readFileSync(path.join(target, 'src', 'seedData.js'), 'utf8')).toBe(beforeSeed)
    expect(fs.existsSync(path.join(target, 'src', 'seedDataDemoinsider.js'))).toBe(true)
    expect(fs.existsSync(receiptPath)).toBe(false)
  })

  it('replaceFiles 與 preserveFiles 重疊時 fail closed', () => {
    const cfgDir = makeTempDir('pd4-overlap-cfg-')
    const badCfg = makeFakeOverlayConfig()
    badCfg.stockCode.preserveFiles.push('src/seedData.js')
    const overlayPath = writeFakeOverlayFile(cfgDir, badCfg)

    expect(() => loadPrivateOverlayConfig(overlayPath)).toThrow(/不得重疊/u)
  })

  it('對照檔權限非 0600、為 symlink、擁有者不符或位於目標目錄／git 庫內時均 fail closed', () => {
    const target = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-sec-cfg-')
    const outDir = makeTempDir('pd4-sec-out-')

    // 1. 權限非 0600
    const badModeOverlay = path.join(cfgDir, 'bad-mode.json')
    writeFile(badModeOverlay, `${JSON.stringify(makeFakeOverlayConfig())}\n`, 0o644)
    expect(() =>
      applyPrivateOverlay({
        targetDir: target,
        overlayPath: badModeOverlay,
        receiptPath: path.join(outDir, 'r1.json'),
      })
    ).toThrow(/0600/u)

    // 2. symlink
    const goodOverlay = writeFakeOverlayFile(cfgDir)
    const symOverlay = path.join(cfgDir, 'sym-overlay.json')
    fs.symlinkSync(goodOverlay, symOverlay)
    expect(() =>
      applyPrivateOverlay({
        targetDir: target,
        overlayPath: symOverlay,
        receiptPath: path.join(outDir, 'r2.json'),
      })
    ).toThrow(/symlink/u)

    // 3. 擁有者不符
    expect(() => loadPrivateOverlayConfig(goodOverlay, { getUid: () => 999999 })).toThrow(
      /擁有者 UID/u
    )

    // 4. 對照檔位於目標目錄內
    const insideOverlay = path.join(target, 'private-overlay.json')
    writeFile(insideOverlay, `${JSON.stringify(makeFakeOverlayConfig())}\n`, 0o600)
    expect(() => loadPrivateOverlayConfig(insideOverlay, { targetDir: target })).toThrow(
      /目標目錄內/u
    )

    // 5. 對照檔位於 git 版本庫內
    const gitDir = makeTempDir('pd4-git-overlay-')
    fs.mkdirSync(path.join(gitDir, '.git'))
    const gitInsideOverlay = writeFakeOverlayFile(gitDir)
    expect(() => loadPrivateOverlayConfig(gitInsideOverlay)).toThrow(/git 版本庫內/u)
  })

  it('目標是 git repository、git worktree 檔案或子目錄時 fail closed', () => {
    const cfgDir = makeTempDir('pd4-git-cfg-')
    const outDir = makeTempDir('pd4-git-out-')
    const overlayPath = writeFakeOverlayFile(cfgDir)

    // 1. 含 .git 目錄
    const gitRepoTarget = createReleaseCopyFixture()
    fs.mkdirSync(path.join(gitRepoTarget, '.git'))
    expect(() => assertNonGitTarget(gitRepoTarget)).toThrow(/git/u)
    expect(() =>
      applyPrivateOverlay({
        targetDir: gitRepoTarget,
        overlayPath,
        receiptPath: path.join(outDir, 'r-dir.json'),
      })
    ).toThrow(/git/u)

    // 2. 含 .git worktree 指標檔
    const gitWorktreeTarget = createReleaseCopyFixture()
    writeFile(path.join(gitWorktreeTarget, '.git'), 'gitdir: /tmp/elsewhere\n')
    expect(() => assertNonGitTarget(gitWorktreeTarget)).toThrow(/git/u)

    // 3. git 樹底下的子目錄
    const parentGit = makeTempDir('pd4-parent-git-')
    fs.mkdirSync(path.join(parentGit, '.git'))
    const nestedTarget = path.join(parentGit, 'release-sub')
    fs.mkdirSync(nestedTarget)
    expect(() => assertNonGitTarget(nestedTarget)).toThrow(/git/u)
  })

  it('殘留未涵蓋大小寫的 demoinsider 或示範乙時 fail closed，且錯誤訊息不洩漏對照目標值', () => {
    const target = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-res-cfg-')
    const outDir = makeTempDir('pd4-res-out-')
    const overlayPath = writeFakeOverlayFile(cfgDir)

    writeFile(path.join(target, 'src', 'mixed-case.js'), "export const x = 'DemoInsider'\n")

    let errMessage = ''
    try {
      applyPrivateOverlay({
        targetDir: target,
        overlayPath,
        receiptPath: path.join(outDir, 'r-res.json'),
      })
    } catch (err) {
      errMessage = err.message
    }
    expect(errMessage).toMatch(/殘留檢查失敗.*mixed-case\.js/su)
    assertNoFakeTargets(errMessage)
  })

  it('receipt 寫入 release 目錄內時拒寫；CLI stdout 與 stderr 絕不洩漏對照值', () => {
    const target = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-cli-cfg-')
    const outDir = makeTempDir('pd4-cli-out-')
    const overlayPath = writeFakeOverlayFile(cfgDir)

    expect(() =>
      applyPrivateOverlay({
        targetDir: target,
        overlayPath,
        receiptPath: path.join(target, 'receipt-inside.json'),
      })
    ).toThrow(/之外/u)

    const okRun = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        '--target',
        target,
        '--overlay',
        overlayPath,
        '--receipt',
        path.join(outDir, 'cli-receipt.json'),
        '--public-sha',
        SAMPLE_SHA,
        '--json',
      ],
      { encoding: 'utf8' }
    )
    expect(okRun.status).toBe(0)
    assertNoFakeTargets(okRun.stdout)
    assertNoFakeTargets(okRun.stderr)

    const badRun = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        '--target',
        target,
        '--overlay',
        overlayPath,
        '--receipt',
        path.join(outDir, 'cli-fail.json'),
      ],
      { encoding: 'utf8' }
    )
    expect(badRun.status).not.toBe(0)
    assertNoFakeTargets(badRun.stdout)
    assertNoFakeTargets(badRun.stderr)
  })

  it('resolveOverlayPath 依序採參數 > PD_PRIVATE_OVERLAY_PATH > 預設家目錄路徑', () => {
    expect(
      resolveOverlayPath({
        overlayPath: '/tmp/explicit.json',
        env: { PD_PRIVATE_OVERLAY_PATH: '/tmp/from-env.json' },
        homedir: '/tmp/home',
      })
    ).toBe('/tmp/explicit.json')

    expect(
      resolveOverlayPath({
        overlayPath: null,
        env: { PD_PRIVATE_OVERLAY_PATH: '/tmp/from-env.json' },
        homedir: '/tmp/home',
      })
    ).toBe('/tmp/from-env.json')

    expect(
      resolveOverlayPath({
        overlayPath: null,
        env: {},
        homedir: '/tmp/home',
      })
    ).toBe('/tmp/home/.config/jcv/portfolio-dashboard/private-overlay.json')
  })

  it('未經 realpath 的別名路徑（如 /tmp vs /private/tmp）、指向目標內的 symlink 父目錄與既有目錄型 receipt 皆須在改檔前 fail closed', () => {
    const target = createReleaseCopyFixture()
    const cfgDir = makeTempDir('pd4-recpath-cfg-')
    const overlayPath = writeFakeOverlayFile(cfgDir)
    const beforeSeed = fs.readFileSync(path.join(target, 'src', 'seedData.js'), 'utf8')

    // 1. symlink 父目錄指向 targetDir 內部
    const linkRoot = makeTempDir('pd4-recpath-link-')
    const linkParent = path.join(linkRoot, 'via-symlink')
    fs.symlinkSync(target, linkParent)
    expect(() =>
      applyPrivateOverlay({
        targetDir: target,
        overlayPath,
        receiptPath: path.join(linkParent, 'receipt.json'),
      })
    ).toThrow(/之外/u)

    // 2. macOS /private/tmp vs /tmp 未正規化別名
    if (target.startsWith('/private/')) {
      const aliasTarget = target.replace(/^\/private/u, '')
      if (fs.existsSync(aliasTarget)) {
        expect(() =>
          applyPrivateOverlay({
            targetDir: target,
            overlayPath,
            receiptPath: path.join(aliasTarget, 'receipt.json'),
          })
        ).toThrow(/之外/u)
      }
    }

    // 3. receipt 指向既有目錄
    const existingDirReceipt = makeTempDir('pd4-recdir-')
    expect(() =>
      applyPrivateOverlay({
        targetDir: target,
        overlayPath,
        receiptPath: existingDirReceipt,
      })
    ).toThrow(/一般檔案/u)

    // 確認以上三例都在修改任何檔案前中止
    expect(fs.readFileSync(path.join(target, 'src', 'seedData.js'), 'utf8')).toBe(beforeSeed)
    expect(fs.existsSync(path.join(target, 'src', 'seedDataDemoinsider.js'))).toBe(true)
  })

  it('fileRenames.to 路徑格式無效時不洩漏目標檔名；from 錯字或非規範佔位字樣一律 fail closed', () => {
    const cfgDir = makeTempDir('pd4-val-cfg-')

    // 1. fileRenames[0].to 格式無效，錯誤訊息不得洩漏目標值
    const badRenameCfg = makeFakeOverlayConfig({
      fileRenames: [{ from: 'src/seedDataDemoinsider.js', to: '/src/seedDataFakeinsider.js' }],
    })
    const badRenamePath = path.join(cfgDir, 'bad-rename.json')
    writeFile(badRenamePath, `${JSON.stringify(badRenameCfg)}\n`, 0o600)
    let renameErr = ''
    try {
      loadPrivateOverlayConfig(badRenamePath)
    } catch (err) {
      renameErr = err.message
    }
    expect(renameErr).toMatch(/fileRenames\[0\]\.to/u)
    assertNoFakeTargets(renameErr)

    // 2. from 錯字（必須與規範佔位符完全一致）
    const badZhCfg = makeFakeOverlayConfig()
    badZhCfg.strings.zhName.from = '示範丙'
    const badZhPath = path.join(cfgDir, 'bad-zh.json')
    writeFile(badZhPath, `${JSON.stringify(badZhCfg)}\n`, 0o600)
    expect(() => loadPrivateOverlayConfig(badZhPath)).toThrow(/必須為 示範乙/u)

    const badEnCfg = makeFakeOverlayConfig()
    badEnCfg.strings.enLower.from = 'demoinsder'
    const badEnPath = path.join(cfgDir, 'bad-en.json')
    writeFile(badEnPath, `${JSON.stringify(badEnCfg)}\n`, 0o600)
    expect(() => loadPrivateOverlayConfig(badEnPath)).toThrow(/必須為 demoinsider/u)

    const badCodeCfg = makeFakeOverlayConfig()
    badCodeCfg.stockCode.from = '9999'
    const badCodePath = path.join(cfgDir, 'bad-code.json')
    writeFile(badCodePath, `${JSON.stringify(badCodeCfg)}\n`, 0o600)
    expect(() => loadPrivateOverlayConfig(badCodePath)).toThrow(/必須為 9990/u)

    // 3. 若操作者誤將 from 與 to 對調，錯誤訊息絕不得印出對調後的真實值
    const swappedCfg = makeFakeOverlayConfig()
    swappedCfg.strings.zhName.from = '測試甲'
    swappedCfg.strings.enLower.from = 'fakeinsider'
    swappedCfg.stockCode.from = '1234'
    for (const [label, mutator] of [
      [
        'zh',
        (c) => {
          c.strings.zhName.from = '測試甲'
        },
      ],
      [
        'en',
        (c) => {
          c.strings.enLower.from = 'fakeinsider'
        },
      ],
      [
        'code',
        (c) => {
          c.stockCode.from = '1234'
        },
      ],
    ]) {
      const cfg = makeFakeOverlayConfig()
      mutator(cfg)
      const p = path.join(cfgDir, `swapped-${label}.json`)
      writeFile(p, `${JSON.stringify(cfg)}\n`, 0o600)
      let msg = ''
      try {
        loadPrivateOverlayConfig(p)
      } catch (err) {
        msg = err.message
      }
      expect(msg).toMatch(/必須為/u)
      assertNoFakeTargets(msg)
    }
  })

  it('assertNoOverlayValuesLeaked 對底線分隔 hex digest 與路徑數字不誤報，但對實際外洩仍攔截', () => {
    const cfgDir = makeTempDir('pd4-leak-cfg-')
    const overlayPath = writeFakeOverlayFile(cfgDir)
    const config = loadPrivateOverlayConfig(overlayPath)

    const hashWithSubstr = `${'a'.repeat(30)}1234${'b'.repeat(30)}`
    expect(() => assertNoOverlayValuesLeaked(`sha_${hashWithSubstr}_ok`, config)).not.toThrow()
    expect(() => assertNoOverlayValuesLeaked('code=1234', config)).toThrow(/私有對照代號/u)

    // CLI 輸出路徑本身含 1234 目錄名時不應在改檔後誤報失敗
    const targetParent = makeTempDir('pd4-run-1234-')
    const target = createReleaseCopyFixture()
    const targetWithDigits = path.join(targetParent, 'release')
    fs.cpSync(target, targetWithDigits, { recursive: true })
    const outDir = makeTempDir('pd4-leak-out-')
    const cli = spawnSync(
      process.execPath,
      [
        CLI_SCRIPT,
        '--target',
        targetWithDigits,
        '--overlay',
        overlayPath,
        '--receipt',
        path.join(outDir, 'r.json'),
      ],
      { encoding: 'utf8' }
    )
    expect(cli.status).toBe(0)
  })

  it('DEPLOY.md 4.1 範例的 replaceFiles 可套用真實 work copy，且移除 scripts/data/seed-security-names.json 時必須失敗並指出檔名', () => {
    const deployConfig = loadDeploySection41OverlayConfig()
    const cfgDir = makeTempDir('pd4-deploy-cfg-')
    const outDir = makeTempDir('pd4-deploy-rcpt-')

    const okOverlayPath = writeFakeOverlayFile(cfgDir, deployConfig)
    const okWorkCopy = prepareOverlayWorkCopy(REPO, deployConfig, { skipBuild: false })
    cleanups.push(() => fs.rmSync(okWorkCopy, { recursive: true, force: true }))
    expect(() =>
      applyPrivateOverlay({
        targetDir: okWorkCopy,
        overlayPath: okOverlayPath,
        receiptPath: path.join(outDir, 'ok-receipt.json'),
      })
    ).not.toThrow()
    const namesText = fs.readFileSync(
      path.join(okWorkCopy, 'scripts', 'data', 'seed-security-names.json'),
      'utf8'
    )
    expect(namesText).toContain('1234')
    expect(namesText).toContain('測試甲')
    expect(namesText).not.toContain('9990')
    expect(namesText).not.toContain('示範乙')

    const missingSeedConfig = {
      ...deployConfig,
      stockCode: {
        ...deployConfig.stockCode,
        replaceFiles: deployConfig.stockCode.replaceFiles.filter(
          (rel) => rel !== 'scripts/data/seed-security-names.json'
        ),
      },
    }
    const badOverlayPath = path.join(cfgDir, 'missing-seed-overlay.json')
    writeFile(badOverlayPath, `${JSON.stringify(missingSeedConfig, null, 2)}\n`, 0o600)
    const badWorkCopy = prepareOverlayWorkCopy(REPO, missingSeedConfig, { skipBuild: false })
    cleanups.push(() => fs.rmSync(badWorkCopy, { recursive: true, force: true }))
    expect(() =>
      applyPrivateOverlay({
        targetDir: badWorkCopy,
        overlayPath: badOverlayPath,
        receiptPath: path.join(outDir, 'bad-receipt.json'),
      })
    ).toThrow(/scripts\/data\/seed-security-names\.json/u)
  })
})

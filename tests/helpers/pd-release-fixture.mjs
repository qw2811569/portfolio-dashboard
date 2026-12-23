import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'

import { buildRelease } from '../../scripts/build-pd-release.mjs'

export function writeFakeOverlay(dir, replaceFiles) {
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

// 用正式打包器與測試對照值，演練及打包測試都不讀本機私有設定。
export function buildTestRelease(root, sha) {
  const outRoot = path.join(root, 'releases')
  const cfgDir = path.join(root, 'config')
  const fakeDist = path.join(root, 'dist')
  const receiptPath = path.join(root, 'overlay-receipt.json')
  fs.mkdirSync(path.join(fakeDist, 'assets'), { recursive: true })
  fs.writeFileSync(
    path.join(fakeDist, 'index.html'),
    '<!doctype html><title>real-overlay-smoke</title>\n'
  )
  fs.writeFileSync(path.join(fakeDist, 'assets', 'main.js'), 'console.log("ok");\n')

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
    'scripts/data/seed-security-names.json',
  ])

  return buildRelease({
    sourceRoot: process.cwd(),
    outRoot,
    sha,
    dist: fakeDist,
    privateOverlay: overlayPath,
    overlayReceipt: receiptPath,
    skipBuild: true,
    skipInstall: true,
    allowDirty: true,
  })
}

// 每個測試檔只打包一次。各次演練獨立複製，自己建立版本身分、前端與校驗碼。
let templateRoot
let templateDir
afterAll(() => {
  if (templateRoot) fs.rmSync(templateRoot, { recursive: true, force: true })
})

/** @param {string} releaseDir */
export function copyDrillRuntime(releaseDir) {
  if (!templateDir) {
    templateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pd-drill-template-'))
    templateDir = buildTestRelease(templateRoot, 'a'.repeat(40)).releaseDir
  }
  for (const name of fs.readdirSync(templateDir)) {
    if (['dist', '.jcv-release-manifest.json', 'SHA256SUMS'].includes(name)) continue
    fs.cpSync(path.join(templateDir, name), path.join(releaseDir, name), { recursive: true })
  }
}

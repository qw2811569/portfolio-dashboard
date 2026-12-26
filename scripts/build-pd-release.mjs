#!/usr/bin/env node
// @ts-check
/**
 * PD 不可變正式 release 打包與驗證腳本（PD-1）。
 *
 * 產出目錄：<outRoot>/<sha>/
 *   - dist/                       預先 build 好的靜態前端（含 dist/release-manifest.json）
 *   - api/                        全部 API handler 與 _lib/（排除 *.test.* / *.spec.*）
 *   - src/                        API 執行期相依的 src/lib/、src/data/ 與指定模組
 *   - scripts/                    vercel-api-server、local-preview-server、ensure-server、shioaji 等
 *   - deploy/cd/pd-cd.mjs         CD preflight / activate / healthcheck / rollback 控制腳本
 *   - agent-bridge-standalone/    process-topology、auth-tiers、快照及晨報 worker
 *   - config/                     broker-redaction-env.json 與 launchd 範本
 *   - package.json, package-lock.json, node_modules/ (npm ci --omit=dev --ignore-scripts)
 *   - .jcv-release-manifest.json  API runtime 身分與檔案清單（0600）
 *   - SHA256SUMS                  release 內全部一般檔案（含 node_modules、排除 symlink）的 SHA-256 總表（0644）
 *
 * 絕不納入：.codex、.claude、.gstack、.git、tests、docs、.env*、oauth.json、*.pem/*.key。
 * 執行期絕不跑 npx 或 npm run build。
 */

import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { isMainModule } from './lib/is-main-module.mjs'
import {
  applyPrivateOverlay,
  assertNoOverlayValuesLeaked,
  assertNoResidualPlaceholders,
  assertReceiptPathOutsideTarget,
  loadPrivateOverlayConfig,
  resolveOverlayPath,
  sanitizeOverlayValues,
  writeReceiptFile,
} from './release/apply-private-overlay.mjs'

export const DEFAULT_REL_OUT_ROOT = path.join('runtime', 'portfolio-dashboard', 'releases')

export const FORBIDDEN_SEGMENTS = new Set([
  '.codex',
  '.claude',
  '.gstack',
  '.git',
  '.agy-context',
  '.qwen',
  '.agents',
  '.vscode',
  '.tmp',
  '.archive',
  '.receipts',
  '.blameprompt',
  '.vercel',
  '.playwright-artifacts',
  '.test-tmp',
  'tests',
  'docs',
  'evals',
  'checkpoints',
  'design-mockups',
  'blob-backup',
  'scratchpad',
  'coordination',
  'logs',
  'playwright-report',
  'test-results',
  'coverage',
])

export const FORBIDDEN_REL_PATHS = new Set(['data', 'agent-bridge-standalone/data'])

const RUNTIME_DIR_ALLOWLIST = [
  { rel: 'api', exts: new Set(['.js', '.mjs', '.cjs', '.json']) },
  { rel: 'src/lib/knowledge-base', exts: new Set(['.json']) },
  { rel: 'src/data', exts: new Set(['.js', '.mjs', '.cjs', '.json']) },
]

const DAILY_FILES = [
  'scripts/pull-gcs-to-local.mjs',
  'scripts/cron/run-cron.mjs',
  'scripts/cron/jobs.mjs',
  'scripts/cron/schedule.mjs',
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
  'scripts/collect-ex-rights.mjs',
  'scripts/deep-scan.mjs',
  'scripts/server-health-report.mjs',
  'agent-bridge-standalone/workers/morning-note-worker.mjs',
  'agent-bridge-standalone/workers/snapshot-worker.mjs',
]

const RUNTIME_FILE_ALLOWLIST = [
  ...DAILY_FILES,
  'package.json',
  'package-lock.json',
  'src/constants.js',
  'src/seedData.js',
  'src/seedDataEvents.js',
  'src/seedDataDemoinsider.js',
  'src/theme.js',
  'src/theme.generated.js',
  'agent-bridge-standalone/server/process-topology.mjs',
  'agent-bridge-standalone/lib/auth-tiers.mjs',
  'scripts/cron/run-collect-chips.mjs',
  'scripts/vercel-api-server.mjs',
  'scripts/vercel-api-server-runtime.mjs',
  'scripts/vercel-api-server-topology.mjs',
  'scripts/local-preview-server.mjs',
  'scripts/prod-check.mjs',
  'scripts/set-login-password.py',
  'scripts/ensure-server.sh',
  'scripts/notify-alert.mjs',
  'scripts/data/seed-security-names.json',
  'scripts/lib/github-token.mjs',
  'scripts/lib/is-main-module.mjs',
  'scripts/lib/official-corporate-actions.mjs',
  'scripts/lib/podcast-official-events.mjs',
  'scripts/lib/total-return-calc.mjs',
  'scripts/shioaji/collect_close.py',
  'deploy/cd/pd-cd.mjs',
  'config/broker-redaction-env.json',
  'config/launchd/com.portfolio.local-server.plist.template',
  'config/launchd/local.jcv.pd-api.plist.template',
]

const REQUIRED_RELEASE_FILES = [
  'api/_lib/hpi-runner/worker.js',
  'scripts/shioaji/collect_close.py',
  ...DAILY_FILES,
  'scripts/cron/run-collect-chips.mjs',
  'dist/index.html',
  'package.json',
  'package-lock.json',
  'deploy/cd/pd-cd.mjs',
  'scripts/local-preview-server.mjs',
  'scripts/prod-check.mjs',
  'scripts/set-login-password.py',
  'scripts/vercel-api-server.mjs',
  'scripts/vercel-api-server-runtime.mjs',
  'scripts/vercel-api-server-topology.mjs',
  'config/broker-redaction-env.json',
]

const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/iu
const SECRET_FILE_RE = /\.(?:pem|key)$/iu
const FULL_SHA_RE = /^[0-9a-f]{40}$/u
const FULL_HASH_RE = /^[0-9a-f]{64}$/u
const JS_EXTS = new Set(['.js', '.mjs', '.cjs'])

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

function compareCodepoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function atomicWriteFile(filePath, content, mode = 0o644) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`
  )
  let fd = null
  try {
    fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, mode)
    fs.fchmodSync(fd, mode)
    fs.writeFileSync(fd, content, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmp, filePath)
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close error on failure path
      }
    }
    try {
      fs.unlinkSync(tmp)
    } catch {
      // ignore cleanup error
    }
    throw error
  }
}

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  /** @type {{
   *   source: string | null,
   *   outRoot: string | null,
   *   sha: string | null,
   *   dist: string | null,
   *   nodeBin: string | null,
   *   npmBin: string | null,
   *   runId: string | null,
   *   verify: string | null,
   *   privateOverlay: string | null,
   *   overlayReceipt: string | null,
   *   noPrivateOverlay: boolean,
   *   skipBuild: boolean,
   *   skipInstall: boolean,
   *   allowDirty: boolean,
   *   allowNoNodeModules: boolean,
   *   allowNoOverlay: boolean,
   *   json: boolean,
   *   help: boolean,
   * }} */
  const opts = {
    source: null,
    outRoot: null,
    sha: null,
    dist: null,
    nodeBin: null,
    npmBin: null,
    runId: null,
    verify: null,
    privateOverlay: null,
    overlayReceipt: null,
    noPrivateOverlay: false,
    skipBuild: false,
    skipInstall: false,
    allowDirty: false,
    allowNoNodeModules: false,
    allowNoOverlay: false,
    json: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--help' || flag === '-h') {
      opts.help = true
      continue
    }
    if (flag === '--no-private-overlay') {
      opts.noPrivateOverlay = true
      continue
    }
    if (flag === '--skip-build') {
      opts.skipBuild = true
      continue
    }
    if (flag === '--skip-install') {
      opts.skipInstall = true
      continue
    }
    if (flag === '--allow-dirty') {
      opts.allowDirty = true
      continue
    }
    if (flag === '--allow-no-node-modules') {
      opts.allowNoNodeModules = true
      continue
    }
    if (flag === '--allow-no-overlay') {
      opts.allowNoOverlay = true
      continue
    }
    if (flag === '--json') {
      opts.json = true
      continue
    }
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      throw new Error(`${flag} 缺少參數值`)
    }
    i += 1
    if (flag === '--source') opts.source = next
    else if (flag === '--out-root') opts.outRoot = next
    else if (flag === '--sha') opts.sha = next
    else if (flag === '--dist') opts.dist = next
    else if (flag === '--node-bin') opts.nodeBin = next
    else if (flag === '--npm-bin') opts.npmBin = next
    else if (flag === '--run-id') opts.runId = next
    else if (flag === '--verify') opts.verify = next
    else if (flag === '--private-overlay') opts.privateOverlay = next
    else if (flag === '--overlay-receipt') opts.overlayReceipt = next
    else throw new Error(`未知參數：${flag}`)
  }
  if (opts.privateOverlay !== null && opts.noPrivateOverlay) {
    throw new Error('--private-overlay 與 --no-private-overlay 不得同時使用')
  }
  return opts
}

/**
 * @param {string} sourceRoot
 * @param {string | null} [explicitSha]
 * @returns {string}
 */
export function resolveTargetSha(sourceRoot, explicitSha = null) {
  if (explicitSha !== null && explicitSha !== undefined) {
    const trimmed = String(explicitSha).trim()
    if (!FULL_SHA_RE.test(trimmed)) {
      throw new Error(`無效的 --sha（必須為 40 字元小寫 hex）：${explicitSha}`)
    }
    return trimmed
  }
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: sourceRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (!FULL_SHA_RE.test(sha)) {
    throw new Error(`git rev-parse HEAD 回傳非 40 字元 SHA：${sha}`)
  }
  return sha
}

/**
 * 若 sourceRoot 為 git worktree，確認工作樹乾淨且 HEAD 與 targetSha 一致（fail closed）。
 * @param {string} sourceRoot
 * @param {string} targetSha
 */
export function assertCleanGitSource(sourceRoot, targetSha) {
  if (!fs.existsSync(path.join(sourceRoot, '.git'))) return
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: sourceRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (head !== targetSha) {
    throw new Error(
      `來源 repo HEAD (${head}) 與目標 SHA (${targetSha}) 不符，請先切換到目標 commit`
    )
  }
  const dirty = execFileSync('git', ['status', '--porcelain'], {
    cwd: sourceRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
  if (dirty) {
    throw new Error(`來源 repo 工作樹有未提交變更，拒絕打包（測試可用 --allow-dirty）：\n${dirty}`)
  }
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function copyRegularFile(srcFile, dstFile) {
  const lst = fs.lstatSync(srcFile)
  if (lst.isSymbolicLink()) {
    throw new Error(`拒絕複製 symlink：${srcFile}`)
  }
  if (!lst.isFile()) {
    throw new Error(`來源不是一般檔案：${srcFile}`)
  }
  fs.mkdirSync(path.dirname(dstFile), { recursive: true })
  fs.copyFileSync(srcFile, dstFile)
  const execBits = lst.mode & 0o111
  fs.chmodSync(dstFile, 0o644 | execBits)
}

function copyFilteredTree(srcDir, dstDir, { allowedExts = null } = {}) {
  if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
    throw new Error(`來源目錄不存在：${srcDir}`)
  }
  const visit = (curSrc, curDst) => {
    const entries = fs
      .readdirSync(curSrc, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const name = entry.name
      if (name.startsWith('.')) continue
      if (FORBIDDEN_SEGMENTS.has(name)) continue
      const srcPath = path.join(curSrc, name)
      const dstPath = path.join(curDst, name)
      if (entry.isSymbolicLink()) {
        throw new Error(`來源目錄包含不允許的 symlink：${srcPath}`)
      }
      if (entry.isDirectory()) {
        visit(srcPath, dstPath)
        continue
      }
      if (!entry.isFile()) continue
      if (TEST_FILE_RE.test(name) || SECRET_FILE_RE.test(name) || name === 'oauth.json') continue
      if (allowedExts && !allowedExts.has(path.extname(name).toLowerCase())) continue
      copyRegularFile(srcPath, dstPath)
    }
  }
  visit(srcDir, dstDir)
}

/**
 * 檢查 release 目錄內不得含有機密、開發工具或測試目錄。
 * 僅檢查相對於 releaseDir 的路徑段，不檢查 releaseDir 的上層目錄名稱。
 * @param {string} releaseDir
 */
export function assertNoForbiddenEntries(releaseDir) {
  const root = path.resolve(releaseDir)
  /** @type {string[]} */
  const violations = []

  const visit = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const rel = toPosix(path.relative(root, abs))

      if (entry.isSymbolicLink()) {
        violations.push(`不允許 symlink：${rel}`)
        continue
      }
      if (rel === 'node_modules') continue

      const segments = rel.split('/')
      if (segments.some((seg) => FORBIDDEN_SEGMENTS.has(seg)) || FORBIDDEN_REL_PATHS.has(rel)) {
        violations.push(`包含禁止目錄或區段：${rel}`)
        continue
      }
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) {
          violations.push(`包含隱藏目錄：${rel}`)
          continue
        }
        visit(abs)
        continue
      }
      if (!entry.isFile()) continue

      const base = entry.name
      if (base === '.env' || base.startsWith('.env.')) {
        violations.push(`包含環境憑證檔：${rel}`)
      } else if (base.startsWith('.') && rel !== '.jcv-release-manifest.json') {
        violations.push(`包含未授權的隱藏檔：${rel}`)
      } else if (base === 'oauth.json' || SECRET_FILE_RE.test(base)) {
        violations.push(`包含機密檔案：${rel}`)
      } else if (TEST_FILE_RE.test(base)) {
        violations.push(`包含測試檔案：${rel}`)
      }
    }
  }

  visit(root)
  if (violations.length > 0) {
    throw new Error(`release 含有禁止項目：\n  - ${violations.join('\n  - ')}`)
  }
}

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'of',
  'yield',
  'await',
  'do',
  'else',
])

/**
 * 剝除 JS 註解（支援字串、模板字串 ${...} 與正規表達式字面值），避免誤把
 * regex 內的引號／斜線或註解內範例當成程式碼或破壞行界線。
 * @param {string} source
 * @returns {string}
 */
export function stripJsComments(source) {
  let out = ''
  let i = 0
  /** @type {'start' | 'punct' | 'ident' | 'value'} */
  let prevTokenType = 'start'
  let prevWord = ''
  /** @type {Array<{ braceDepth: number }>} */
  const templateExprStack = []

  const isIdentStart = (c) => /[A-Za-z_$]/u.test(c)
  const isIdentPart = (c) => /[A-Za-z0-9_$]/u.test(c)

  const readTemplateSegment = () => {
    while (i < source.length) {
      const ch = source[i]
      out += ch
      if (ch === '\\' && i + 1 < source.length) {
        out += source[i + 1]
        i += 2
        continue
      }
      if (ch === '`') {
        i += 1
        prevTokenType = 'value'
        prevWord = ''
        return
      }
      if (ch === '$' && source[i + 1] === '{') {
        out += '{'
        i += 2
        templateExprStack.push({ braceDepth: 0 })
        prevTokenType = 'punct'
        prevWord = ''
        return
      }
      i += 1
    }
  }

  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      out += ch
      i += 1
      continue
    }

    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      out += ' '
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      if (i < source.length) i += 2
      continue
    }

    if (
      ch === '/' &&
      (prevTokenType === 'start' ||
        prevTokenType === 'punct' ||
        (prevTokenType === 'ident' && REGEX_PREFIX_KEYWORDS.has(prevWord)))
    ) {
      out += ch
      i += 1
      let inClass = false
      while (i < source.length) {
        const rc = source[i]
        out += rc
        if (rc === '\\' && i + 1 < source.length) {
          out += source[i + 1]
          i += 2
          continue
        }
        if (rc === '[') inClass = true
        else if (rc === ']' && inClass) inClass = false
        else if (rc === '/' && !inClass) {
          i += 1
          break
        } else if (rc === '\n' || rc === '\r') {
          i += 1
          break
        }
        i += 1
      }
      while (i < source.length && /[A-Za-z]/u.test(source[i])) {
        out += source[i]
        i += 1
      }
      prevTokenType = 'value'
      prevWord = ''
      continue
    }

    if (ch === "'" || ch === '"') {
      const q = ch
      out += ch
      i += 1
      while (i < source.length) {
        const sc = source[i]
        out += sc
        if (sc === '\\' && i + 1 < source.length) {
          out += source[i + 1]
          i += 2
          continue
        }
        i += 1
        if (sc === q) break
      }
      prevTokenType = 'value'
      prevWord = ''
      continue
    }

    if (ch === '`') {
      out += ch
      i += 1
      readTemplateSegment()
      continue
    }

    if (isIdentStart(ch)) {
      let word = ch
      i += 1
      while (i < source.length && isIdentPart(source[i])) {
        word += source[i]
        i += 1
      }
      out += word
      prevTokenType = 'ident'
      prevWord = word
      continue
    }

    if (/[0-9]/u.test(ch)) {
      let num = ch
      i += 1
      while (i < source.length && /[0-9A-Za-z_.]/.test(source[i])) {
        num += source[i]
        i += 1
      }
      out += num
      prevTokenType = 'value'
      prevWord = ''
      continue
    }

    if (ch === '{') {
      if (templateExprStack.length > 0) {
        templateExprStack[templateExprStack.length - 1].braceDepth += 1
      }
      out += ch
      i += 1
      prevTokenType = 'punct'
      prevWord = ''
      continue
    }

    if (ch === '}') {
      out += ch
      i += 1
      if (templateExprStack.length > 0) {
        const top = templateExprStack[templateExprStack.length - 1]
        if (top.braceDepth === 0) {
          templateExprStack.pop()
          readTemplateSegment()
          continue
        }
        top.braceDepth -= 1
      }
      prevTokenType = 'punct'
      prevWord = ''
      continue
    }

    if (ch === ')' || ch === ']') {
      out += ch
      i += 1
      prevTokenType = 'value'
      prevWord = ''
      continue
    }

    if ((ch === '+' && next === '+') || (ch === '-' && next === '-')) {
      out += ch + next
      i += 2
      prevTokenType = 'value'
      prevWord = ''
      continue
    }

    out += ch
    i += 1
    prevTokenType = 'punct'
    prevWord = ''
  }
  return out
}

const RELATIVE_IMPORT_PATTERNS = [
  /\b(?:import|export)\s+(?:[^'"`]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/gu,
  /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/gu,
  /\brequire\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/gu,
]

function resolveLocalTarget(root, fromFile, specifier) {
  const cleanSpec = specifier.split(/[?#]/u)[0]
  const baseTarget = path.resolve(path.dirname(fromFile), cleanSpec)
  if (!isInside(root, baseTarget)) return null
  const candidates = [
    baseTarget,
    `${baseTarget}.js`,
    `${baseTarget}.mjs`,
    `${baseTarget}.cjs`,
    `${baseTarget}.json`,
    path.join(baseTarget, 'index.js'),
    path.join(baseTarget, 'index.mjs'),
  ]
  for (const candidate of candidates) {
    if (!isInside(root, candidate)) continue
    try {
      const st = fs.lstatSync(candidate)
      if (!st.isSymbolicLink() && st.isFile()) return candidate
    } catch {
      // try next candidate
    }
  }
  return null
}

/**
 * 確認 release 內所有 JS/MJS/CJS 的相對 import/require 皆能解析到 release 內的實際檔案。
 * @param {string} releaseDir
 */
export function assertLocalImportsResolved(releaseDir) {
  const root = path.resolve(releaseDir)
  const scanRoots = ['api', 'scripts', 'src', 'agent-bridge-standalone', 'deploy']
  /** @type {string[]} */
  const missing = []

  const visit = (dir) => {
    if (!fs.existsSync(dir)) return
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        visit(abs)
        continue
      }
      if (!entry.isFile() || !JS_EXTS.has(path.extname(entry.name).toLowerCase())) continue
      const stripped = stripJsComments(fs.readFileSync(abs, 'utf8'))
      const relFile = toPosix(path.relative(root, abs))
      for (const re of RELATIVE_IMPORT_PATTERNS) {
        re.lastIndex = 0
        for (const match of stripped.matchAll(re)) {
          const spec = match[1]
          if (!resolveLocalTarget(root, abs, spec)) {
            missing.push(`${relFile} -> ${spec}`)
          }
        }
      }
    }
  }

  for (const relRoot of scanRoots) {
    visit(path.join(root, relRoot))
  }
  if (missing.length > 0) {
    throw new Error(`release 內有無法解析的相對模組匯入：\n  - ${missing.join('\n  - ')}`)
  }
}

/**
 * 收集 release 內所有非 node_modules、非 SHA256SUMS 的一般檔案（回傳 POSIX 相對路徑，依 UTF-8 codepoint 排序）。
 * @param {string} releaseDir
 * @returns {string[]}
 */
export function collectTrackedReleaseFiles(releaseDir) {
  const root = path.resolve(releaseDir)
  /** @type {string[]} */
  const files = []

  const visit = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const rel = toPosix(path.relative(root, abs))
      if (rel === 'node_modules' || rel === 'SHA256SUMS') continue
      if (entry.isSymbolicLink()) {
        throw new Error(`不允許 symlink：${rel}`)
      }
      if (entry.isDirectory()) {
        visit(abs)
      } else if (entry.isFile()) {
        files.push(rel)
      }
    }
  }

  visit(root)
  return files.sort(compareCodepoints)
}

/**
 * 收集應納入 SHA256SUMS 的所有一般檔案（含 node_modules 內一般檔案，排除 symlink 與 SHA256SUMS 本身）。
 * node_modules 內的 symlink（例如 node_modules/.bin/*）予以略過；node_modules 外任何 symlink 一律拒絕。
 * @param {string} releaseDir
 * @returns {string[]}
 */
export function collectSha256SumFiles(releaseDir) {
  const root = path.resolve(releaseDir)
  /** @type {string[]} */
  const files = []

  const visit = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const rel = toPosix(path.relative(root, abs))
      if (rel === 'SHA256SUMS') continue
      if (entry.name === '.git') {
        throw new Error(`不允許 .git：${rel}`)
      }
      const inNodeModules = rel.startsWith('node_modules/')
      if (entry.isSymbolicLink()) {
        if (inNodeModules) continue
        throw new Error(`不允許 symlink：${rel}`)
      }
      if (entry.isDirectory()) {
        visit(abs)
      } else if (entry.isFile()) {
        files.push(rel)
      }
    }
  }

  visit(root)
  return files.sort(compareCodepoints)
}

/**
 * @param {string} releaseDir
 * @returns {string}
 */
export function generateSha256Sums(releaseDir) {
  const root = path.resolve(releaseDir)
  const files = collectSha256SumFiles(root)
  if (files.length === 0) {
    throw new Error(`無法產生 SHA256SUMS：${root} 沒有任何檔案`)
  }
  return `${files.map((rel) => `${sha256File(path.join(root, rel))}  ${rel}`).join('\n')}\n`
}

function writeManifests(
  releaseDir,
  { sha, runId, builtAt, overlayDigest = null, overlaySha256 = null }
) {
  const root = path.resolve(releaseDir)
  const files = collectTrackedReleaseFiles(root).filter(
    (rel) => rel !== '.jcv-release-manifest.json' && rel !== 'dist/release-manifest.json'
  )
  const artifacts = files.map((rel) => {
    const full = path.join(root, rel)
    return {
      path: rel,
      bytes: fs.statSync(full).size,
      sha256: sha256File(full),
    }
  })
  const canonicalManifest = {
    schemaVersion: 1,
    runId,
    targetSha: sha,
    builtAt,
    ...(overlayDigest ? { overlayDigest } : {}),
    ...(overlaySha256 ? { overlaySha256 } : {}),
    artifacts,
  }
  const artifactRootHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(artifacts))
    .digest('hex')
  const publicManifest = {
    schemaVersion: 1,
    runId,
    targetSha: sha,
    builtAt,
    ...(overlayDigest ? { overlayDigest } : {}),
    artifactRootHash,
  }
  atomicWriteFile(
    path.join(root, '.jcv-release-manifest.json'),
    `${JSON.stringify(canonicalManifest)}\n`,
    0o600
  )
  atomicWriteFile(
    path.join(root, 'dist', 'release-manifest.json'),
    `${JSON.stringify(publicManifest)}\n`,
    0o644
  )
}

/**
 * 驗證 release 目錄完整性、SHA256SUMS、manifest 與禁用檔案／斷裂匯入檢查。
 * @param {string} releaseDir
 * @param {{ requireNodeModules?: boolean, requireOverlayDigest?: boolean }} [options]
 */
export function verifyRelease(
  releaseDir,
  { requireNodeModules = true, requireOverlayDigest = false } = {}
) {
  const root = path.resolve(releaseDir)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`release 目錄不存在：${root}`)
  }
  const realRoot = fs.realpathSync(root)
  assertNoForbiddenEntries(root)

  if (requireNodeModules) {
    const nmDir = path.join(root, 'node_modules')
    if (
      !fs.existsSync(nmDir) ||
      fs.lstatSync(nmDir).isSymbolicLink() ||
      !fs.statSync(nmDir).isDirectory()
    ) {
      throw new Error('release 缺少生產依賴目錄 node_modules/')
    }
    const expressPkg = path.join(nmDir, 'express', 'package.json')
    if (!fs.existsSync(expressPkg) || !fs.statSync(expressPkg).isFile()) {
      throw new Error('release 的 node_modules 缺少必要相依 node_modules/express/package.json')
    }
    const realExpress = fs.realpathSync(expressPkg)
    if (!isInside(realRoot, realExpress)) {
      throw new Error('release 的 node_modules 指向 release 目錄之外')
    }
  }

  for (const rel of REQUIRED_RELEASE_FILES) {
    const full = path.join(root, rel)
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`release 缺少必要檔案：${rel}`)
    }
  }

  const canonicalPath = path.join(root, '.jcv-release-manifest.json')
  const publicPath = path.join(root, 'dist', 'release-manifest.json')
  const sumsPath = path.join(root, 'SHA256SUMS')
  if (!fs.existsSync(canonicalPath) || !fs.existsSync(publicPath) || !fs.existsSync(sumsPath)) {
    throw new Error(
      'release 缺少 .jcv-release-manifest.json、dist/release-manifest.json 或 SHA256SUMS'
    )
  }

  const canonical = JSON.parse(fs.readFileSync(canonicalPath, 'utf8'))
  const publicManifest = JSON.parse(fs.readFileSync(publicPath, 'utf8'))
  if (canonical?.schemaVersion !== 1 || !FULL_SHA_RE.test(String(canonical?.targetSha || ''))) {
    throw new Error('.jcv-release-manifest.json 格式或 targetSha 無效')
  }
  if (!Array.isArray(canonical.artifacts) || canonical.artifacts.length === 0) {
    throw new Error('.jcv-release-manifest.json 沒有 artifacts')
  }
  const expectedRootHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical.artifacts))
    .digest('hex')
  if (
    publicManifest?.targetSha !== canonical.targetSha ||
    publicManifest?.runId !== canonical.runId ||
    publicManifest?.artifactRootHash !== expectedRootHash
  ) {
    throw new Error('dist/release-manifest.json 與 .jcv-release-manifest.json 不一致')
  }
  if (canonical.overlayDigest !== undefined) {
    if (!FULL_HASH_RE.test(String(canonical.overlayDigest))) {
      throw new Error('.jcv-release-manifest.json 的 overlayDigest 無效')
    }
    if (
      canonical.overlaySha256 !== undefined &&
      !FULL_HASH_RE.test(String(canonical.overlaySha256))
    ) {
      throw new Error('.jcv-release-manifest.json 的 overlaySha256 無效')
    }
    if (publicManifest?.overlayDigest !== canonical.overlayDigest) {
      throw new Error(
        'dist/release-manifest.json 與 .jcv-release-manifest.json 的 overlayDigest 不一致'
      )
    }
  } else if (requireOverlayDigest) {
    throw new Error('.jcv-release-manifest.json 缺少 overlayDigest')
  } else if (publicManifest?.overlayDigest !== undefined) {
    throw new Error(
      'dist/release-manifest.json 與 .jcv-release-manifest.json 的 overlayDigest 不一致'
    )
  }

  for (const item of canonical.artifacts) {
    const full = path.resolve(root, String(item.path || ''))
    if (!isInside(root, full)) {
      throw new Error(`manifest 項目越界：${item.path}`)
    }
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`manifest 檔案缺失：${item.path}`)
    }
    const stat = fs.statSync(full)
    if (stat.size !== item.bytes || sha256File(full) !== item.sha256) {
      throw new Error(`manifest 雜湊或位元組數不符：${item.path}`)
    }
  }

  const sumsLines = fs.readFileSync(sumsPath, 'utf8').split('\n').filter(Boolean)
  /** @type {Map<string, string>} */
  const recordedSums = new Map()
  for (const line of sumsLines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line)
    if (!match) {
      throw new Error(`SHA256SUMS 格式錯誤：${line}`)
    }
    const [, expectedDigest, relPath] = match
    if (recordedSums.has(relPath)) {
      throw new Error(`SHA256SUMS 重複紀錄：${relPath}`)
    }
    if (
      relPath === 'SHA256SUMS' ||
      relPath.includes('\0') ||
      relPath.includes('\\') ||
      relPath.startsWith('/') ||
      relPath.split('/').includes('..')
    ) {
      throw new Error(`SHA256SUMS 路徑不安全：${relPath}`)
    }
    const full = path.resolve(root, relPath)
    if (!isInside(root, full)) {
      throw new Error(`SHA256SUMS 路徑越界：${relPath}`)
    }
    let lst
    try {
      lst = fs.lstatSync(full)
    } catch {
      throw new Error(`SHA256SUMS 目標不存在：${relPath}`)
    }
    if (lst.isSymbolicLink()) {
      throw new Error(`SHA256SUMS 不允許 symlink：${relPath}`)
    }
    if (!lst.isFile()) {
      throw new Error(`SHA256SUMS 目標不存在：${relPath}`)
    }
    const realFull = fs.realpathSync(full)
    const expectedReal = path.join(realRoot, ...relPath.split('/'))
    if (!isInside(realRoot, realFull) || realFull !== expectedReal) {
      throw new Error(`SHA256SUMS 路徑越界或經由 symlink 跳出：${relPath}`)
    }
    const actualDigest = sha256File(full)
    if (actualDigest !== expectedDigest) {
      throw new Error(`SHA256SUMS 驗證失敗：${relPath}`)
    }
    recordedSums.set(relPath, expectedDigest)
  }

  const actualFiles = collectSha256SumFiles(root)
  for (const rel of actualFiles) {
    if (!recordedSums.has(rel)) {
      throw new Error(`release 含有未納入 SHA256SUMS 的檔案：${rel}`)
    }
  }

  assertLocalImportsResolved(root)
  if (canonical.overlayDigest !== undefined) {
    assertNoResidualPlaceholders(root)
  }

  return {
    ok: true,
    releaseDir: root,
    targetSha: canonical.targetSha,
    verifiedCount: recordedSums.size,
    ...(canonical.overlayDigest ? { overlayDigest: canonical.overlayDigest } : {}),
  }
}

function dirByteSize(dirPath) {
  if (!fs.existsSync(dirPath)) return 0
  let total = 0
  const visit = (cur) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) total += fs.statSync(full).size
    }
  }
  visit(dirPath)
  return total
}

/**
 * 彙整產物統計與大小（不含 node_modules 的邏輯總量，另單獨回報 node_modules 大小）。
 * @param {string} releaseDir
 */
export function summarizeRelease(releaseDir) {
  const root = path.resolve(releaseDir)
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, '.jcv-release-manifest.json'), 'utf8')
  )
  const tracked = collectTrackedReleaseFiles(root)
  /** @type {Record<string, { files: number, bytes: number }>} */
  const sections = {}
  /** @type {Array<{ path: string, bytes: number }>} */
  const distFiles = []
  let trackedBytes = 0

  for (const rel of tracked) {
    const bytes = fs.statSync(path.join(root, rel)).size
    trackedBytes += bytes
    const top = rel.includes('/') ? rel.split('/')[0] : 'root'
    if (!sections[top]) sections[top] = { files: 0, bytes: 0 }
    sections[top].files += 1
    sections[top].bytes += bytes
    if (rel.startsWith('dist/')) {
      distFiles.push({ path: rel, bytes })
    }
  }

  const sumsBytes = fs.existsSync(path.join(root, 'SHA256SUMS'))
    ? fs.statSync(path.join(root, 'SHA256SUMS')).size
    : 0
  const nodeModulesBytes = dirByteSize(path.join(root, 'node_modules'))

  return {
    releaseDir: root,
    targetSha: manifest.targetSha,
    runId: manifest.runId,
    builtAt: manifest.builtAt,
    ...(manifest.overlayDigest ? { overlayDigest: manifest.overlayDigest } : {}),
    fileCount: tracked.length + 1,
    codeAndDistBytes: trackedBytes + sumsBytes,
    nodeModulesBytes,
    totalBytes: trackedBytes + sumsBytes + nodeModulesBytes,
    sections,
    distFiles,
  }
}

function resolveNpmCommand(nodeBin, explicitNpmBin) {
  if (explicitNpmBin) return explicitNpmBin
  const candidate = path.join(path.dirname(nodeBin), 'npm')
  if (fs.existsSync(candidate)) return candidate
  return 'npm'
}

function copyReachableSrcModules(sourceRoot, stagingDir) {
  /** @type {string[]} */
  const queue = []
  const visited = new Set()

  const enqueueDir = (dir) => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) enqueueDir(abs)
      else if (entry.isFile() && JS_EXTS.has(path.extname(entry.name).toLowerCase())) {
        queue.push(abs)
      }
    }
  }

  for (const seedDir of ['api', 'scripts', 'agent-bridge-standalone', 'src']) {
    enqueueDir(path.join(stagingDir, seedDir))
  }

  const srcPrefix = `${path.resolve(sourceRoot, 'src')}${path.sep}`
  while (queue.length > 0) {
    const stagedFile = queue.shift()
    if (!stagedFile || visited.has(stagedFile)) continue
    visited.add(stagedFile)

    const relFromStaging = path.relative(stagingDir, stagedFile)
    const sourceFile = path.join(sourceRoot, relFromStaging)
    if (!fs.existsSync(sourceFile)) continue

    const stripped = stripJsComments(fs.readFileSync(sourceFile, 'utf8'))
    for (const re of RELATIVE_IMPORT_PATTERNS) {
      re.lastIndex = 0
      for (const match of stripped.matchAll(re)) {
        const resolvedSource = resolveLocalTarget(sourceRoot, sourceFile, match[1])
        if (!resolvedSource || !resolvedSource.startsWith(srcPrefix)) continue
        const relSrc = toPosix(path.relative(sourceRoot, resolvedSource))
        if (TEST_FILE_RE.test(path.basename(relSrc))) continue
        const dstFile = path.join(stagingDir, relSrc)
        if (!fs.existsSync(dstFile)) {
          copyRegularFile(resolvedSource, dstFile)
        }
        if (JS_EXTS.has(path.extname(dstFile).toLowerCase()) && !visited.has(dstFile)) {
          queue.push(dstFile)
        }
      }
    }
  }
}

export function prepareOverlayWorkCopy(sourceRoot, overlayConfig, { skipBuild }) {
  const workCopyDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pd-release-overlay-')))
  const rootFiles = ['index.html', 'package.json', 'package-lock.json', 'vite.config.js']
  for (const rel of rootFiles) {
    const srcFile = path.join(sourceRoot, rel)
    if (fs.existsSync(srcFile) && fs.lstatSync(srcFile).isFile()) {
      copyRegularFile(srcFile, path.join(workCopyDir, rel))
    }
  }

  const copyDirs = [
    { rel: 'src', allowedExts: null },
    { rel: 'api', allowedExts: new Set(['.js', '.mjs', '.cjs', '.json']) },
    { rel: 'public', allowedExts: null },
    { rel: 'config', allowedExts: null },
  ]
  for (const dirSpec of copyDirs) {
    const srcSub = path.join(sourceRoot, dirSpec.rel)
    if (fs.existsSync(srcSub) && fs.lstatSync(srcSub).isDirectory()) {
      copyFilteredTree(srcSub, path.join(workCopyDir, dirSpec.rel), {
        allowedExts: dirSpec.allowedExts,
      })
    }
  }

  const extraFiles = [...RUNTIME_FILE_ALLOWLIST]
  if (!skipBuild) {
    extraFiles.push('scripts/lib/vite-module-manifest.mjs')
    extraFiles.push('scripts/data/seed-security-names.json')
  }
  for (const renameEntry of overlayConfig.fileRenames) {
    extraFiles.push(renameEntry.from)
  }

  for (const relFile of new Set(extraFiles)) {
    const srcFile = path.join(sourceRoot, relFile)
    const dstFile = path.join(workCopyDir, relFile)
    if (!fs.existsSync(dstFile) && fs.existsSync(srcFile) && fs.lstatSync(srcFile).isFile()) {
      copyRegularFile(srcFile, dstFile)
    }
  }

  return workCopyDir
}

/**
 * 執行不可變 release 打包並驗證。
 * @param {{
 *   sourceRoot?: string,
 *   outRoot?: string,
 *   sha?: string | null,
 *   dist?: string | null,
 *   nodeBin?: string | null,
 *   npmBin?: string | null,
 *   runId?: string | null,
 *   privateOverlay?: string | null,
 *   overlayReceipt?: string | null,
 *   noPrivateOverlay?: boolean,
 *   skipBuild?: boolean,
 *   skipInstall?: boolean,
 *   allowDirty?: boolean,
 *   json?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   getUid?: (() => number) | null,
 * }} [options]
 */
export function buildRelease(options = {}) {
  const sourceRoot = path.resolve(options.sourceRoot || process.cwd())
  if (
    options.privateOverlay !== undefined &&
    options.privateOverlay !== null &&
    options.noPrivateOverlay
  ) {
    throw new Error('--private-overlay 與 --no-private-overlay 不得同時使用')
  }
  if (options.dist && !options.skipBuild) {
    throw new Error('--dist 必須搭配 --skip-build，避免 npm run build 產物與指定 dist 來源不一致')
  }
  const outRoot = path.resolve(options.outRoot || path.join(sourceRoot, DEFAULT_REL_OUT_ROOT))
  const sha = resolveTargetSha(sourceRoot, options.sha ?? null)
  if (!options.allowDirty) {
    assertCleanGitSource(sourceRoot, sha)
  }
  const targetDir = path.join(outRoot, sha)

  if (fs.existsSync(targetDir)) {
    throw new Error(`不可變 release 目錄已存在，拒絕覆寫：${targetDir}`)
  }

  const useOverlay = !options.noPrivateOverlay
  const jsonOutput = Boolean(options.json)
  let preloadedConfig = null
  let overlayPath = null
  let receiptPath = null
  if (useOverlay) {
    overlayPath = resolveOverlayPath({
      overlayPath: options.privateOverlay ?? null,
      env: options.env || process.env,
    })
    preloadedConfig = loadPrivateOverlayConfig(overlayPath, {
      targetDir,
      getUid: options.getUid ?? null,
    })
    receiptPath = assertReceiptPathOutsideTarget(
      options.overlayReceipt || path.join(outRoot, 'overlay-receipts', `${sha}.json`),
      targetDir
    )
  }

  const nodeBin = options.nodeBin || process.execPath
  const npmBin = resolveNpmCommand(nodeBin, options.npmBin || null)
  const execEnv = {
    ...process.env,
    ...(options.env || {}),
    PATH: `${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || '/usr/bin:/bin'}`,
  }

  const runChild = (cmd, args, cwd) => {
    if (!jsonOutput && !preloadedConfig) {
      execFileSync(cmd, args, { cwd, env: execEnv, stdio: 'inherit' })
      return
    }
    const res = spawnSync(cmd, args, {
      cwd,
      env: execEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const safeOut = preloadedConfig
      ? sanitizeOverlayValues(res.stdout || '', preloadedConfig)
      : res.stdout || ''
    const safeErr = preloadedConfig
      ? sanitizeOverlayValues(res.stderr || '', preloadedConfig)
      : res.stderr || ''
    if (safeOut) {
      if (jsonOutput) process.stderr.write(safeOut)
      else process.stdout.write(safeOut)
    }
    if (safeErr) {
      process.stderr.write(safeErr)
    }
    if (res.error) {
      const msg = preloadedConfig
        ? sanitizeOverlayValues(res.error.message, preloadedConfig)
        : res.error.message
      throw new Error(`執行子程序失敗 (${path.basename(cmd)}): ${msg}`)
    }
    if (res.status !== 0) {
      throw new Error(
        `子程序 ${path.basename(cmd)} ${args.join(' ')} 失敗 (exit=${res.status ?? 'null'})`
      )
    }
  }

  fs.mkdirSync(outRoot, { recursive: true })
  const stagingDir = path.join(outRoot, `.${sha}.staging.${process.pid}.${crypto.randomUUID()}`)
  const builtAt = new Date().toISOString()
  const runId = options.runId || `pd-release-${builtAt.replace(/[:.]/gu, '-')}`
  let workCopyDir = null
  let overlayResult = null
  let writtenReceiptPath = null
  let published = false

  try {
    let effectiveSource = sourceRoot
    if (useOverlay && preloadedConfig && overlayPath && receiptPath) {
      assertReceiptPathOutsideTarget(receiptPath, stagingDir)
      workCopyDir = prepareOverlayWorkCopy(sourceRoot, preloadedConfig, {
        skipBuild: Boolean(options.skipBuild),
      })
      overlayResult = applyPrivateOverlay({
        targetDir: workCopyDir,
        overlayPath,
        receiptPath,
        publicSha: sha,
        writeReceipt: false,
        env: options.env || process.env,
        getUid: options.getUid ?? null,
      })
      effectiveSource = workCopyDir
    }

    if (!options.skipBuild) {
      if (useOverlay && workCopyDir) {
        const srcNodeModules = path.join(sourceRoot, 'node_modules')
        if (!fs.existsSync(srcNodeModules)) {
          throw new Error('來源目錄缺少 node_modules，請先執行 npm ci --ignore-scripts')
        }
        const workNodeModules = path.join(workCopyDir, 'node_modules')
        fs.symlinkSync(srcNodeModules, workNodeModules)
        try {
          runChild(npmBin, ['run', 'build'], workCopyDir)
          runChild(
            nodeBin,
            [
              path.join(sourceRoot, 'scripts', 'check-no-test-fixtures-in-build.mjs'),
              '--root',
              sourceRoot,
              '--dist',
              path.join(workCopyDir, 'dist'),
            ],
            workCopyDir
          )
        } finally {
          try {
            fs.unlinkSync(workNodeModules)
          } catch {
            // ignore unlink error
          }
        }
      } else {
        runChild(npmBin, ['run', 'build'], sourceRoot)
        runChild(
          nodeBin,
          [
            path.join(sourceRoot, 'scripts', 'check-no-test-fixtures-in-build.mjs'),
            '--root',
            sourceRoot,
            '--dist',
            'dist',
          ],
          sourceRoot
        )
      }
    }

    const distSource = options.dist
      ? path.resolve(options.dist)
      : path.join(options.skipBuild ? sourceRoot : effectiveSource, 'dist')
    const indexHtml = path.join(distSource, 'index.html')
    if (!fs.existsSync(indexHtml) || !fs.statSync(indexHtml).isFile()) {
      throw new Error(`找不到前端 build 產物 index.html：${indexHtml}`)
    }

    fs.mkdirSync(stagingDir, { recursive: true })
    copyFilteredTree(distSource, path.join(stagingDir, 'dist'))

    for (const dirSpec of RUNTIME_DIR_ALLOWLIST) {
      const srcSub = path.join(effectiveSource, dirSpec.rel)
      if (fs.existsSync(srcSub)) {
        copyFilteredTree(srcSub, path.join(stagingDir, dirSpec.rel), {
          allowedExts: dirSpec.exts,
        })
      }
    }

    for (const relFile of RUNTIME_FILE_ALLOWLIST) {
      const effectiveRelFile = overlayResult
        ? (overlayResult.renameMap.get(relFile) ?? relFile)
        : relFile
      const srcFile = path.join(effectiveSource, effectiveRelFile)
      if (!fs.existsSync(srcFile)) {
        throw new Error(`找不到必要執行期檔案：${effectiveRelFile}`)
      }
      copyRegularFile(srcFile, path.join(stagingDir, effectiveRelFile))
    }

    copyReachableSrcModules(effectiveSource, stagingDir)

    if (!options.skipInstall) {
      runChild(npmBin, ['ci', '--omit=dev', '--ignore-scripts'], stagingDir)
    }

    assertNoForbiddenEntries(stagingDir)
    assertLocalImportsResolved(stagingDir)
    if (overlayResult) {
      assertNoResidualPlaceholders(stagingDir, overlayResult.config)
    }

    const apiFiles = collectTrackedReleaseFiles(stagingDir).filter((rel) => rel.startsWith('api/'))
    if (apiFiles.length === 0) {
      throw new Error('release 的 api/ 目錄沒有任何檔案')
    }

    writeManifests(stagingDir, {
      sha,
      runId,
      builtAt,
      overlayDigest: overlayResult ? overlayResult.receipt.overlayDigest : null,
      overlaySha256: overlayResult ? overlayResult.receipt.overlaySha256 : null,
    })
    atomicWriteFile(path.join(stagingDir, 'SHA256SUMS'), generateSha256Sums(stagingDir), 0o644)
    verifyRelease(stagingDir, {
      requireNodeModules: !options.skipInstall,
      requireOverlayDigest: Boolean(overlayResult),
    })

    const stagedSummary = summarizeRelease(stagingDir)
    const finalSummary = {
      ...stagedSummary,
      releaseDir: targetDir,
      ...(overlayResult && receiptPath ? { overlayReceiptPath: receiptPath } : {}),
    }
    if (overlayResult) {
      const ignorePaths = [
        finalSummary.releaseDir,
        finalSummary.overlayReceiptPath || '',
        finalSummary.runId || '',
      ]
      const ignorePatterns = [
        /(?:"(?:bytes|fileCount|codeAndDistBytes|nodeModulesBytes|totalBytes|files)":\s*)\d+/gu,
        /\b\d+(?:\.\d+)?\s*(?:B|KiB|MiB)\b/gu,
        /\(\d+\s+B\)/gu,
        /-[A-Za-z0-9_-]{8}(?=\.[^./\s"]+)/gu,
      ]
      assertNoOverlayValuesLeaked(JSON.stringify(finalSummary, null, 2), overlayResult.config, {
        ignorePaths,
        ignorePatterns,
      })
      assertNoOverlayValuesLeaked(formatHumanSummary(finalSummary), overlayResult.config, {
        ignorePaths,
        ignorePatterns,
      })
    }

    if (fs.existsSync(targetDir)) {
      throw new Error(`不可變 release 目錄在打包期間被佔用：${targetDir}`)
    }
    if (overlayResult && receiptPath) {
      fs.mkdirSync(path.dirname(receiptPath), { recursive: true })
    }
    fs.renameSync(stagingDir, targetDir)
    published = true
    if (overlayResult && receiptPath) {
      writtenReceiptPath = writeReceiptFile(
        receiptPath,
        overlayResult.receipt,
        overlayResult.config,
        targetDir
      )
    }
    return writtenReceiptPath
      ? { ...finalSummary, overlayReceiptPath: writtenReceiptPath }
      : finalSummary
  } catch (error) {
    fs.rmSync(stagingDir, { recursive: true, force: true })
    if (published && fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true })
    }
    if (preloadedConfig) {
      const safeMsg = sanitizeOverlayValues(
        error instanceof Error ? error.message : String(error),
        preloadedConfig
      )
      throw new Error(safeMsg)
    }
    throw error
  } finally {
    if (workCopyDir) {
      fs.rmSync(workCopyDir, { recursive: true, force: true })
    }
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function formatHumanSummary(summary) {
  const lines = [`[build-pd-release] OK: ${summary.releaseDir}`, `  SHA: ${summary.targetSha}`]
  if (summary.overlayDigest) {
    lines.push(`  Overlay digest: ${summary.overlayDigest}`)
  }
  if (summary.overlayReceiptPath) {
    lines.push(`  Overlay receipt: ${summary.overlayReceiptPath}`)
  }
  lines.push(
    `  Files (excluding node_modules): ${summary.fileCount}`,
    `  Code + dist size: ${formatBytes(summary.codeAndDistBytes)} (${summary.codeAndDistBytes} B)`,
    `  node_modules size: ${formatBytes(summary.nodeModulesBytes)} (${summary.nodeModulesBytes} B)`,
    `  Total size: ${formatBytes(summary.totalBytes)} (${summary.totalBytes} B)`,
    '  Sections:'
  )
  for (const [name, info] of Object.entries(summary.sections).sort(([a], [b]) =>
    compareCodepoints(a, b)
  )) {
    lines.push(`    - ${name}: ${info.files} files, ${formatBytes(info.bytes)} (${info.bytes} B)`)
  }
  lines.push('  dist/ artifacts:')
  for (const item of summary.distFiles) {
    lines.push(`    - ${item.path}: ${formatBytes(item.bytes)} (${item.bytes} B)`)
  }
  return lines.join('\n')
}

function printHumanSummary(summary) {
  console.log(formatHumanSummary(summary))
}

function printUsage() {
  console.log(`用法：
  node scripts/build-pd-release.mjs [選項]
  node scripts/build-pd-release.mjs --verify <releaseDir> [--json]

選項：
  --source <dir>     來源 repo 目錄（預設目前工作目錄）
  --out-root <dir>   輸出 releases 父目錄（預設 <source>/runtime/portfolio-dashboard/releases）
  --sha <40-hex>     指定 release commit SHA（預設 git rev-parse HEAD）
  --dist <dir>       指定預先 build 的 dist 目錄（預設 <source>/dist）
  --node-bin <path>  指定 Node 執行檔（預設目前 node）
  --npm-bin <path>   指定 npm 執行檔（預設與 node-bin 同目錄之 npm）
  --run-id <id>             指定 manifest runId
  --private-overlay <file>  指定私有對照檔（預設 PD_PRIVATE_OVERLAY_PATH 或 ~/.config/jcv/portfolio-dashboard/private-overlay.json）
  --overlay-receipt <file>  指定 overlay receipt 輸出路徑（預設 <out-root>/overlay-receipts/<sha>.json）
  --no-private-overlay      略過私有覆蓋（僅限開發與 CI 測試）
  --skip-build              跳過 npm run build 與 check:no-test-fixtures-in-build
  --skip-install            跳過 npm ci --omit=dev --ignore-scripts
  --allow-dirty             允許來源 git 工作樹未乾淨時打包（限測試）
  --verify <dir>            驗證既有 release 目錄完整性與 SHA256SUMS（預設要求已套用私有覆蓋）
  --allow-no-overlay        驗證時允許未套用私有覆蓋（僅限 --no-private-overlay 測試產物）
  --allow-no-node-modules   驗證時不檢查 node_modules（限跳過安裝的測試產物）
  --json                    以 JSON 格式輸出結果`)
}

if (isMainModule(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) {
      printUsage()
      process.exit(0)
    }
    if (opts.verify) {
      const result = verifyRelease(opts.verify, {
        requireNodeModules: !opts.allowNoNodeModules,
        requireOverlayDigest: !opts.allowNoOverlay,
      })
      if (opts.json) console.log(JSON.stringify(result, null, 2))
      else
        console.log(
          `[build-pd-release] VERIFY OK: ${result.releaseDir} (${result.verifiedCount} files, sha=${result.targetSha}, overlay=${result.overlayDigest || 'none'})`
        )
      process.exit(0)
    }
    const summary = buildRelease({
      sourceRoot: opts.source || process.cwd(),
      outRoot: opts.outRoot || undefined,
      sha: opts.sha,
      dist: opts.dist,
      nodeBin: opts.nodeBin,
      npmBin: opts.npmBin,
      runId: opts.runId,
      privateOverlay: opts.privateOverlay,
      overlayReceipt: opts.overlayReceipt,
      noPrivateOverlay: opts.noPrivateOverlay,
      skipBuild: opts.skipBuild,
      skipInstall: opts.skipInstall,
      allowDirty: opts.allowDirty,
      json: opts.json,
    })
    if (opts.json) console.log(JSON.stringify(summary, null, 2))
    else printHumanSummary(summary)
  } catch (error) {
    console.error(
      `[build-pd-release] ERROR: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(1)
  }
}

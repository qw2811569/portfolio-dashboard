#!/usr/bin/env node
// @ts-check
/**
 * PD-4：正式 release 私有覆蓋工具（fail closed）。
 *
 * 只作用在「已 checkout / 複製出來的非 git release 複本目錄」：
 *   - 拒絕任何含 .git（目錄、worktree 檔案、symlink 或上層祖先含 .git）的目錄
 *   - 讀取 repo 外的私有對照檔（預設 ~/.config/jcv/portfolio-dashboard/private-overlay.json 或 PD_PRIVATE_OVERLAY_PATH）
 *   - 強制對照檔為 0600 一般檔案、非 symlink、擁有者與目前執行者相同、不在 git 庫或目標目錄內
 *   - 還原中文名、三種大小寫英文 id、指定檔名，以及白名單內的 9990 代號（既有指定檔案保留不換，未知新增直接中止）
 *   - 套用後全樹掃描確認零殘留「示範乙」與不分大小寫「demoinsider」
 *   - 產出不含任何真名／真代號的 JSON receipt 到 release 目錄外，且 stdout/stderr/receipt 絕不洩漏對照目標值
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const DEFAULT_OVERLAY_REL_PATH = path.join(
  '.config',
  'jcv',
  'portfolio-dashboard',
  'private-overlay.json'
)

export const CANONICAL_PLACEHOLDERS = Object.freeze({
  zhName: '示範乙',
  enLower: 'demoinsider',
  enPascal: 'Demoinsider',
  enUpper: 'DEMOINSIDER',
  stockCode: '9990',
})

const FULL_SHA_RE = /^[0-9a-f]{40}$/u
const BINARY_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.eot',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.tgz',
  '.wasm',
  '.mp3',
  '.mp4',
  '.webm',
  '.mov',
])

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

function compareCodepoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath))
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInside(root, target) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function resolveRealPathEvenIfMissing(targetPath) {
  const resolved = path.resolve(targetPath)
  const suffixParts = []
  let current = resolved
  for (;;) {
    try {
      const realBase = fs.realpathSync(current)
      return suffixParts.length > 0 ? path.join(realBase, ...suffixParts) : realBase
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      if (code !== 'ENOENT') throw error
      const parent = path.dirname(current)
      if (parent === current) return resolved
      suffixParts.unshift(path.basename(current))
      current = parent
    }
  }
}

/**
 * 確認 receipt 輸出路徑非 symlink、非目錄／非一般檔，且 realpath 位於 targetDir 之外。
 * @param {string} receiptPath
 * @param {string | null} [targetDir]
 * @returns {string} resolvedReceipt
 */
export function assertReceiptPathOutsideTarget(receiptPath, targetDir = null) {
  if (typeof receiptPath !== 'string' || receiptPath.trim() === '') {
    throw new Error('缺少 --receipt 輸出路徑')
  }
  const resolvedReceipt = path.resolve(receiptPath)
  const receiptLst = lstatExists(resolvedReceipt)
  if (receiptLst) {
    if (receiptLst.isSymbolicLink()) {
      throw new Error(`receipt 輸出路徑不得為 symlink：${resolvedReceipt}`)
    }
    if (!receiptLst.isFile()) {
      throw new Error(`receipt 輸出路徑必須為一般檔案（不能是目錄或其他類型）：${resolvedReceipt}`)
    }
  }
  if (targetDir) {
    const realTarget = resolveRealPathEvenIfMissing(targetDir)
    const realReceipt = resolveRealPathEvenIfMissing(resolvedReceipt)
    if (isInside(realTarget, realReceipt)) {
      throw new Error(`receipt 必須位於 release 目錄之外：${resolvedReceipt}`)
    }
  }
  return resolvedReceipt
}

function atomicWriteFile(filePath, content, mode = 0o644) {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`)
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

function normalizeRelPosixPath(raw, label, { redactValue = false } = {}) {
  const suffix = redactValue ? '' : `：${raw}`
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new Error(`私有對照檔 ${label} 必須為非空相對路徑字串`)
  }
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || raw.endsWith('/')) {
    throw new Error(`私有對照檔 ${label} 路徑格式無效${suffix}`)
  }
  const parts = raw.split('/')
  if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`私有對照檔 ${label} 路徑不得含空段、"." 或 ".."${suffix}`)
  }
  return parts.join('/')
}

function lstatExists(targetPath) {
  try {
    return fs.lstatSync(targetPath)
  } catch (error) {
    if (error && /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function findAncestorGit(startDir) {
  let current = path.resolve(startDir)
  for (;;) {
    const candidate = path.join(current, '.git')
    if (lstatExists(candidate) !== null) {
      return candidate
    }
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
}

function isBinaryBuffer(filePath, buf) {
  const ext = path.extname(filePath).toLowerCase()
  if (BINARY_EXTS.has(ext)) return true
  const sampleLen = Math.min(buf.length, 8192)
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true
  }
  return false
}

function buildWordBoundaryRegex(token) {
  return new RegExp(`(?<![0-9A-Za-z_])${escapeRegex(token)}(?![0-9A-Za-z_])`, 'gu')
}

function countAndReplaceAll(source, needle, replacement) {
  if (!needle || !source.includes(needle)) {
    return { text: source, count: 0 }
  }
  let count = 0
  let out = ''
  let pos = 0
  for (;;) {
    const idx = source.indexOf(needle, pos)
    if (idx === -1) {
      out += source.slice(pos)
      break
    }
    out += source.slice(pos, idx) + replacement
    count += 1
    pos = idx + needle.length
  }
  return { text: out, count }
}

function countRegexMatches(source, regex) {
  regex.lastIndex = 0
  let count = 0
  while (regex.exec(source) !== null) {
    count += 1
  }
  regex.lastIndex = 0
  return count
}

function replaceRegexWithCount(source, regex, replacement) {
  let count = 0
  regex.lastIndex = 0
  const text = source.replace(regex, () => {
    count += 1
    return replacement
  })
  regex.lastIndex = 0
  return { text, count }
}

/**
 * 解析私有對照檔路徑：參數 > 環境變數 PD_PRIVATE_OVERLAY_PATH > ~/.config/jcv/portfolio-dashboard/private-overlay.json
 * @param {{ overlayPath?: string | null, env?: NodeJS.ProcessEnv, homedir?: string }} [options]
 * @returns {string}
 */
export function resolveOverlayPath(options = {}) {
  const { overlayPath = null, env = process.env, homedir = os.homedir() } = options
  if (overlayPath !== null && overlayPath !== undefined) {
    const trimmed = String(overlayPath).trim()
    if (!trimmed) {
      throw new Error('私有對照檔路徑不可為空')
    }
    return path.resolve(trimmed)
  }
  const envPath = String(env?.PD_PRIVATE_OVERLAY_PATH || '').trim()
  if (envPath) {
    return path.resolve(envPath)
  }
  return path.resolve(path.join(homedir, DEFAULT_OVERLAY_REL_PATH))
}

/**
 * 確認目標為非 git、非 symlink 之一般目錄，且樹內與上層均無 .git。
 * @param {string} targetDir
 * @returns {string} realpath of targetDir
 */
export function assertNonGitTarget(targetDir) {
  if (typeof targetDir !== 'string' || targetDir.trim() === '') {
    throw new Error('缺少目標 release 複本目錄 --target')
  }
  const resolved = path.resolve(targetDir)
  const lst = lstatExists(resolved)
  if (!lst) {
    throw new Error(`目標目錄不存在：${resolved}`)
  }
  if (lst.isSymbolicLink()) {
    throw new Error(`目標目錄不得為 symlink：${resolved}`)
  }
  if (!lst.isDirectory()) {
    throw new Error(`目標路徑不是目錄：${resolved}`)
  }

  const realTarget = fs.realpathSync(resolved)
  const ancestorGit = findAncestorGit(realTarget)
  if (ancestorGit) {
    throw new Error(`拒絕作用在 git repository 或 worktree 目錄：${realTarget}（偵測到 ${ancestorGit}）`)
  }
  return realTarget
}

function collectReleaseTextAndAllFiles(realRoot) {
  /** @type {Array<{ rel: string, abs: string, mode: number }>} */
  const allFiles = []
  /** @type {Array<{ rel: string, abs: string, mode: number, text: string }>} */
  const textFiles = []
  /** @type {string[]} */
  const allPaths = []

  const visit = (dir) => {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => compareCodepoints(a.name, b.name))
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      const rel = toPosix(path.relative(realRoot, abs))
      if (entry.name === '.git') {
        throw new Error(`拒絕作用在含有 .git 項目的目錄：${rel}`)
      }
      if (entry.isSymbolicLink()) {
        throw new Error(`目標目錄不得包含 symlink：${rel}`)
      }
      if (rel === 'node_modules') continue
      allPaths.push(rel)
      if (entry.isDirectory()) {
        visit(abs)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(`目標目錄包含非一般檔案項目：${rel}`)
      }
      const st = fs.lstatSync(abs)
      const mode = st.mode & 0o777
      allFiles.push({ rel, abs, mode })
      const buf = fs.readFileSync(abs)
      if (!isBinaryBuffer(abs, buf)) {
        textFiles.push({ rel, abs, mode, text: buf.toString('utf8') })
      }
    }
  }

  visit(realRoot)
  allFiles.sort((a, b) => compareCodepoints(a.rel, b.rel))
  textFiles.sort((a, b) => compareCodepoints(a.rel, b.rel))
  allPaths.sort(compareCodepoints)
  return { allFiles, textFiles, allPaths }
}

/**
 * 檢查並讀取私有對照檔：必須存在、非 symlink、權限 0600、擁有者為本人、不在 targetDir 或任何 git repo 內。
 * 錯誤訊息絕不輸出對照目標值（to）。
 * @param {string} overlayPath
 * @param {{ targetDir?: string | null, getUid?: (() => number) | null }} [options]
 */
export function loadPrivateOverlayConfig(overlayPath, options = {}) {
  const { targetDir = null, getUid = null } = options
  if (typeof overlayPath !== 'string' || overlayPath.trim() === '') {
    throw new Error('缺少私有對照檔路徑')
  }
  const resolved = path.resolve(overlayPath)
  const lst = lstatExists(resolved)
  if (!lst) {
    throw new Error(`找不到私有對照檔：${resolved}`)
  }
  if (lst.isSymbolicLink()) {
    throw new Error(`私有對照檔不得為 symlink：${resolved}`)
  }

  let fd = null
  /** @type {Buffer} */
  let rawBuf
  /** @type {fs.Stats} */
  let fst
  try {
    try {
      fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error)?.code
      if (code === 'ELOOP') {
        throw new Error(`私有對照檔不得為 symlink：${resolved}`)
      }
      throw error
    }
    fst = fs.fstatSync(fd)
    if (!fst.isFile()) {
      throw new Error(`私有對照檔必須是一般檔案：${resolved}`)
    }
    const mode = fst.mode & 0o777
    if (mode !== 0o600) {
      throw new Error(
        `私有對照檔權限必須為 0600，目前為 0${mode.toString(8).padStart(3, '0')}：${resolved}`
      )
    }
    const expectedUid =
      typeof getUid === 'function'
        ? getUid()
        : typeof process.getuid === 'function'
          ? process.getuid()
          : null
    if (expectedUid !== null && fst.uid !== expectedUid) {
      throw new Error(
        `私有對照檔擁有者 UID (${fst.uid}) 與目前執行者 (${expectedUid}) 不符：${resolved}`
      )
    }

    const realOverlay = fs.realpathSync(resolved)
    if (targetDir) {
      const realTarget = resolveRealPathEvenIfMissing(targetDir)
      if (isInside(realTarget, realOverlay)) {
        throw new Error(`私有對照檔不得位於 release 目標目錄內：${resolved}`)
      }
    }
    const ancestorGit = findAncestorGit(path.dirname(realOverlay))
    if (ancestorGit) {
      throw new Error(`私有對照檔不得位於 git 版本庫內（偵測到 ${ancestorGit}）：${resolved}`)
    }

    rawBuf = fs.readFileSync(fd)
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore close error
      }
    }
  }

  const overlaySha256 = sha256Buffer(rawBuf)
  /** @type {any} */
  let parsed
  try {
    parsed = JSON.parse(rawBuf.toString('utf8'))
  } catch {
    throw new Error(`私有對照檔不是合法 JSON：${resolved}`)
  }

  if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) {
    throw new Error('私有對照檔 schemaVersion 必須為 1')
  }

  if (!isPlainObject(parsed.strings)) {
    throw new Error('私有對照檔缺少 strings 物件')
  }
  const requiredStringKeys = ['zhName', 'enLower', 'enPascal', 'enUpper']
  /** @type {Record<string, { from: string, to: string }>} */
  const strings = {}
  for (const key of requiredStringKeys) {
    const entry = parsed.strings[key]
    if (!isPlainObject(entry)) {
      throw new Error(`私有對照檔 strings.${key} 必須為 { from, to } 物件`)
    }
    if (typeof entry.from !== 'string' || entry.from === '') {
      throw new Error(`私有對照檔 strings.${key}.from 必須為非空字串`)
    }
    const expectedFrom = CANONICAL_PLACEHOLDERS[/** @type {'zhName' | 'enLower' | 'enPascal' | 'enUpper'} */ (key)]
    if (entry.from !== expectedFrom) {
      throw new Error(`私有對照檔 strings.${key}.from 必須為 ${expectedFrom}`)
    }
    if (typeof entry.to !== 'string' || entry.to === '') {
      throw new Error(`私有對照檔 strings.${key}.to 必須為非空字串`)
    }
    if (entry.from === entry.to) {
      throw new Error(`私有對照檔 strings.${key}.to 不得等於 from`)
    }
    strings[key] = { from: entry.from, to: entry.to }
  }

  const zhNeedle = strings.zhName.from
  const enNeedleLower = strings.enLower.from.toLowerCase()
  for (const key of requiredStringKeys) {
    const targetVal = strings[key].to
    if (targetVal.includes(zhNeedle) || targetVal.toLowerCase().includes(enNeedleLower)) {
      throw new Error(`私有對照檔 strings.${key}.to 不得包含未還原佔位字串`)
    }
  }

  if (!Array.isArray(parsed.fileRenames) || parsed.fileRenames.length === 0) {
    throw new Error('私有對照檔 fileRenames 必須為非空陣列')
  }
  const seenRenameFrom = new Set()
  const seenRenameTo = new Set()
  /** @type {Array<{ from: string, to: string }>} */
  const fileRenames = parsed.fileRenames.map((item, idx) => {
    if (!isPlainObject(item)) {
      throw new Error(`私有對照檔 fileRenames[${idx}] 必須為 { from, to } 物件`)
    }
    const from = normalizeRelPosixPath(item.from, `fileRenames[${idx}].from`)
    const to = normalizeRelPosixPath(item.to, `fileRenames[${idx}].to`, { redactValue: true })
    if (from === to) {
      throw new Error(`私有對照檔 fileRenames[${idx}].to 不得等於 from`)
    }
    if (to.includes(zhNeedle) || to.toLowerCase().includes(enNeedleLower)) {
      throw new Error(`私有對照檔 fileRenames[${idx}].to 不得包含未還原佔位字串`)
    }
    if (seenRenameFrom.has(from)) {
      throw new Error(`私有對照檔 fileRenames 含重複來源路徑：${from}`)
    }
    if (seenRenameTo.has(to)) {
      throw new Error(`私有對照檔 fileRenames[${idx}].to 目標路徑重複`)
    }
    seenRenameFrom.add(from)
    seenRenameTo.add(to)
    return { from, to }
  })

  if (!isPlainObject(parsed.stockCode)) {
    throw new Error('私有對照檔缺少 stockCode 物件')
  }
  if (typeof parsed.stockCode.from !== 'string' || parsed.stockCode.from.trim() === '') {
    throw new Error('私有對照檔 stockCode.from 必須為非空字串')
  }
  if (parsed.stockCode.from !== CANONICAL_PLACEHOLDERS.stockCode) {
    throw new Error(
      `私有對照檔 stockCode.from 必須為 ${CANONICAL_PLACEHOLDERS.stockCode}`
    )
  }
  if (typeof parsed.stockCode.to !== 'string' || parsed.stockCode.to.trim() === '') {
    throw new Error('私有對照檔 stockCode.to 必須為非空字串')
  }
  if (parsed.stockCode.from === parsed.stockCode.to) {
    throw new Error('私有對照檔 stockCode.to 不得等於 from')
  }
  if (parsed.stockCode.to.includes(parsed.stockCode.from)) {
    throw new Error('私有對照檔 stockCode.to 不得包含 stockCode.from')
  }
  if (!Array.isArray(parsed.stockCode.replaceFiles) || !Array.isArray(parsed.stockCode.preserveFiles)) {
    throw new Error('私有對照檔 stockCode.replaceFiles 與 preserveFiles 必須為陣列')
  }

  /** @type {Set<string>} */
  const replaceSet = new Set()
  const replaceFiles = parsed.stockCode.replaceFiles.map((p, idx) => {
    const norm = normalizeRelPosixPath(p, `stockCode.replaceFiles[${idx}]`)
    if (replaceSet.has(norm)) {
      throw new Error(`私有對照檔 stockCode.replaceFiles 重複：${norm}`)
    }
    replaceSet.add(norm)
    return norm
  })

  /** @type {Set<string>} */
  const preserveSet = new Set()
  const preserveFiles = parsed.stockCode.preserveFiles.map((p, idx) => {
    const norm = normalizeRelPosixPath(p, `stockCode.preserveFiles[${idx}]`)
    if (preserveSet.has(norm)) {
      throw new Error(`私有對照檔 stockCode.preserveFiles 重複：${norm}`)
    }
    if (replaceSet.has(norm)) {
      throw new Error(`私有對照檔 stockCode.replaceFiles 與 preserveFiles 不得重疊：${norm}`)
    }
    preserveSet.add(norm)
    return norm
  })

  const exactSensitive = new Set([
    strings.zhName.to,
    parsed.stockCode.to,
    ...fileRenames.map((r) => r.to),
    ...fileRenames.map((r) => path.posix.basename(r.to)),
  ])
  const insensitiveSensitive = new Set([
    strings.enLower.to,
    strings.enPascal.to,
    strings.enUpper.to,
  ])

  return {
    overlayPath: resolved,
    overlaySha256,
    schemaVersion: 1,
    strings: /** @type {{ zhName: { from: string, to: string }, enLower: { from: string, to: string }, enPascal: { from: string, to: string }, enUpper: { from: string, to: string } }} */ (
      strings
    ),
    fileRenames,
    stockCode: {
      from: parsed.stockCode.from,
      to: parsed.stockCode.to,
      replaceFiles,
      preserveFiles,
      replaceSet,
      preserveSet,
    },
    sensitive: {
      exact: [...exactSensitive].filter(Boolean).sort((a, b) => b.length - a.length),
      insensitive: [...insensitiveSensitive].filter(Boolean).sort((a, b) => b.length - a.length),
    },
  }
}

/**
 * 遮罩文字中任何來自對照檔的敏感值，避免 stderr/error 意外印出真名或真代號。
 * @param {string} text
 * @param {ReturnType<typeof loadPrivateOverlayConfig> | null} config
 * @returns {string}
 */
export function sanitizeOverlayValues(text, config) {
  let out = String(text ?? '')
  if (!config) return out
  for (const val of config.sensitive.exact) {
    if (val && out.includes(val)) {
      out = out.split(val).join('<REDACTED>')
    }
  }
  for (const val of config.sensitive.insensitive) {
    if (!val) continue
    const re = new RegExp(escapeRegex(val), 'giu')
    out = out.replace(re, '<REDACTED>')
  }
  return out
}

/**
 * 確認序列化文字（receipt JSON / stdout）不含任何對照檔的真名、英文 id 或真代號。
 * 檢查 stockCode.to 時先遮罩 40/64 字元 hex digest、ISO 時間戳、呼叫端傳入的外部目錄路徑及選擇性非機密數字模式，避免誤報。
 * @param {string} text
 * @param {ReturnType<typeof loadPrivateOverlayConfig>} config
 * @param {{ ignorePaths?: string[], ignorePatterns?: RegExp[] }} [options]
 */
export function assertNoOverlayValuesLeaked(text, config, options = {}) {
  const source = String(text ?? '')
  const ignorePaths = Array.isArray(options.ignorePaths) ? options.ignorePaths : []
  const ignorePatterns = Array.isArray(options.ignorePatterns) ? options.ignorePatterns : []
  for (const val of config.sensitive.exact) {
    if (!val) continue
    if (val === config.stockCode.to) {
      let stockCheckSource = source
      for (const p of ignorePaths) {
        if (p) stockCheckSource = stockCheckSource.split(p).join('<PATH>')
      }
      for (const pattern of ignorePatterns) {
        if (pattern instanceof RegExp) {
          pattern.lastIndex = 0
          stockCheckSource = stockCheckSource.replace(pattern, '<IGNORED>')
          pattern.lastIndex = 0
        }
      }
      const withoutDigestsAndTimestamps = stockCheckSource
        .replace(/(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/gu, '<SHA256>')
        .replace(/(?<![0-9a-fA-F])[0-9a-fA-F]{40}(?![0-9a-fA-F])/gu, '<SHA1>')
        .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/gu, '<ISO_TS>')
      if (withoutDigestsAndTimestamps.includes(val)) {
        throw new Error('輸出內容或 receipt 意外包含私有對照代號，已中止輸出')
      }
      continue
    }
    if (source.includes(val)) {
      throw new Error('輸出內容或 receipt 意外包含私有對照目標值，已中止輸出')
    }
  }
  for (const val of config.sensitive.insensitive) {
    if (!val) continue
    const re = new RegExp(escapeRegex(val), 'iu')
    if (re.test(source)) {
      throw new Error('輸出內容或 receipt 意外包含私有對照識別字串，已中止輸出')
    }
  }
}

/**
 * 掃描整棵目錄（不含 node_modules），驗證無殘留佔位字串或未還原檔名／目錄名。
 * @param {string} rootDir
 * @param {ReturnType<typeof loadPrivateOverlayConfig> | null} [config]
 */
export function assertNoResidualPlaceholders(rootDir, config = null) {
  const realRoot = fs.realpathSync(path.resolve(rootDir))
  const { textFiles, allPaths } = collectReleaseTextAndAllFiles(realRoot)

  const zhFrom = config?.strings?.zhName?.from || CANONICAL_PLACEHOLDERS.zhName
  const enLowerFrom = config?.strings?.enLower?.from || CANONICAL_PLACEHOLDERS.enLower
  const enInsensitiveRe = new RegExp(escapeRegex(enLowerFrom), 'giu')

  /** @type {string[]} */
  const pathHits = []
  for (const rel of allPaths) {
    enInsensitiveRe.lastIndex = 0
    if (rel.includes(zhFrom) || enInsensitiveRe.test(rel)) {
      pathHits.push(rel)
    }
  }

  /** @type {Array<{ path: string, zhCount: number, enCount: number }>} */
  const contentHits = []
  let residualZhNameCount = 0
  let residualEnInsensitiveCount = 0

  for (const file of textFiles) {
    const zhCount = countRegexMatches(file.text, new RegExp(escapeRegex(zhFrom), 'gu'))
    const enCount = countRegexMatches(file.text, enInsensitiveRe)
    if (zhCount > 0 || enCount > 0) {
      residualZhNameCount += zhCount
      residualEnInsensitiveCount += enCount
      contentHits.push({ path: file.rel, zhCount, enCount })
    }
  }

  if (pathHits.length > 0 || contentHits.length > 0) {
    const details = [
      ...pathHits.map((p) => `未還原路徑：${p}`),
      ...contentHits.map(
        (h) => `殘留佔位字串：${h.path} (zh=${h.zhCount}, enInsensitive=${h.enCount})`
      ),
    ]
    throw new Error(`私有覆蓋殘留檢查失敗（共 ${details.length} 處）：\n  - ${details.join('\n  - ')}`)
  }

  return {
    residualZhNameCount,
    residualEnInsensitiveCount,
  }
}

/**
 * 計算還原後整棵樹的決定性 SHA-256（不含 node_modules）。
 * @param {string} rootDir
 * @returns {string}
 */
export function computeTreeDigest(rootDir) {
  const realRoot = fs.realpathSync(path.resolve(rootDir))
  const { allFiles } = collectReleaseTextAndAllFiles(realRoot)
  if (allFiles.length === 0) {
    throw new Error(`無法計算空目錄的 treeDigest：${realRoot}`)
  }
  const lines = allFiles.map((file) => `${sha256File(file.abs)}  ${file.rel}\n`).join('')
  return crypto.createHash('sha256').update(lines, 'utf8').digest('hex')
}

/**
 * @param {{ overlaySha256: string, treeDigest: string }} input
 * @returns {string}
 */
export function computeOverlayDigest({ overlaySha256, treeDigest }) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ schemaVersion: 1, overlaySha256, treeDigest }))
    .digest('hex')
}

/**
 * 將 receipt 寫入 release 目錄外（0600），寫入前先驗證不含任何對照檔目標值。
 * @param {string} receiptPath
 * @param {Record<string, any>} receipt
 * @param {ReturnType<typeof loadPrivateOverlayConfig>} config
 * @param {string | null} [targetDir]
 * @returns {string}
 */
export function writeReceiptFile(receiptPath, receipt, config, targetDir = null) {
  const resolvedReceipt = assertReceiptPathOutsideTarget(receiptPath, targetDir)
  const jsonText = `${JSON.stringify(receipt, null, 2)}\n`
  assertNoOverlayValuesLeaked(jsonText, config)
  atomicWriteFile(resolvedReceipt, jsonText, 0o600)
  return resolvedReceipt
}

/**
 * 在非 git release 複本上套用私有覆蓋（fail closed）。
 * @param {{
 *   targetDir: string,
 *   overlayPath?: string | null,
 *   receiptPath?: string | null,
 *   publicSha?: string | null,
 *   writeReceipt?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   homedir?: string,
 *   getUid?: (() => number) | null,
 * }} options
 */
export function applyPrivateOverlay(options) {
  const realTarget = assertNonGitTarget(options.targetDir)
  const resolvedOverlayPath = resolveOverlayPath({
    overlayPath: options.overlayPath,
    env: options.env,
    homedir: options.homedir,
  })
  const config = loadPrivateOverlayConfig(resolvedOverlayPath, {
    targetDir: realTarget,
    getUid: options.getUid ?? null,
  })

  if (options.publicSha !== undefined && options.publicSha !== null) {
    const trimmedSha = String(options.publicSha).trim()
    if (!FULL_SHA_RE.test(trimmedSha)) {
      throw new Error(`無效的 --public-sha（必須為 40 字元小寫 hex）：${options.publicSha}`)
    }
  }
  const publicSha = options.publicSha ? String(options.publicSha).trim() : null

  if (options.receiptPath !== undefined && options.receiptPath !== null) {
    assertReceiptPathOutsideTarget(options.receiptPath, realTarget)
  }

  try {
    // Phase 1: Read-only preflight before mutating ANY file
    const { textFiles } = collectReleaseTextAndAllFiles(realTarget)

    for (const renameEntry of config.fileRenames) {
      const fromAbs = path.join(realTarget, renameEntry.from)
      const toAbs = path.join(realTarget, renameEntry.to)
      if (!isInside(realTarget, fromAbs) || !isInside(realTarget, toAbs)) {
        throw new Error(`fileRenames 路徑越界：${renameEntry.from}`)
      }
      const fromLst = lstatExists(fromAbs)
      if (!fromLst || !fromLst.isFile() || fromLst.isSymbolicLink()) {
        throw new Error(`找不到要還原檔名的來源檔案：${renameEntry.from}`)
      }
      if (lstatExists(toAbs) !== null) {
        throw new Error(`fileRenames 目標檔案已存在，拒絕覆寫（來源：${renameEntry.from}）`)
      }
    }

    const stockCodeRe = buildWordBoundaryRegex(config.stockCode.from)
    /** @type {string[]} */
    const unlistedStockCodeFiles = []

    for (const file of textFiles) {
      const matches = countRegexMatches(file.text, stockCodeRe)
      if (matches === 0) continue
      if (
        !config.stockCode.replaceSet.has(file.rel) &&
        !config.stockCode.preserveSet.has(file.rel)
      ) {
        unlistedStockCodeFiles.push(file.rel)
      }
    }

    if (unlistedStockCodeFiles.length > 0) {
      throw new Error(
        `發現未列入 stockCode.replaceFiles 或 stockCode.preserveFiles 的 ${config.stockCode.from} 出現位置（請 HA 判斷並補入對照檔白名單）：\n  - ${unlistedStockCodeFiles.join('\n  - ')}`
      )
    }

    // Phase 2: Mutate text files
    const counts = {
      zhName: 0,
      enLower: 0,
      enPascal: 0,
      enUpper: 0,
      stockCodeReplaced: 0,
      stockCodePreserved: 0,
      fileRenames: 0,
      filesModified: 0,
      totalReplacements: 0,
    }
    /** @type {string[]} */
    const modifiedFiles = []
    /** @type {string[]} */
    const preservedStockCodeFiles = []

    for (const file of textFiles) {
      let cur = file.text
      const zh = countAndReplaceAll(cur, config.strings.zhName.from, config.strings.zhName.to)
      cur = zh.text
      counts.zhName += zh.count

      const enU = countAndReplaceAll(cur, config.strings.enUpper.from, config.strings.enUpper.to)
      cur = enU.text
      counts.enUpper += enU.count

      const enP = countAndReplaceAll(cur, config.strings.enPascal.from, config.strings.enPascal.to)
      cur = enP.text
      counts.enPascal += enP.count

      const enL = countAndReplaceAll(cur, config.strings.enLower.from, config.strings.enLower.to)
      cur = enL.text
      counts.enLower += enL.count

      let scReplaced = 0
      const stockMatches = countRegexMatches(cur, stockCodeRe)
      if (stockMatches > 0) {
        if (config.stockCode.replaceSet.has(file.rel)) {
          const sc = replaceRegexWithCount(cur, stockCodeRe, config.stockCode.to)
          cur = sc.text
          scReplaced = sc.count
          counts.stockCodeReplaced += sc.count
        } else if (config.stockCode.preserveSet.has(file.rel)) {
          counts.stockCodePreserved += stockMatches
          preservedStockCodeFiles.push(file.rel)
        }
      }

      if (cur !== file.text || zh.count + enU.count + enP.count + enL.count + scReplaced > 0) {
        atomicWriteFile(file.abs, cur, file.mode || 0o644)
        counts.filesModified += 1
        modifiedFiles.push(file.rel)
      }
    }

    // Phase 3: Apply file renames
    /** @type {Array<{ from: string, toPathSha256: string, contentSha256: string }>} */
    const renamedFiles = []
    /** @type {Map<string, string>} */
    const renameMap = new Map()

    for (const renameEntry of config.fileRenames) {
      const fromAbs = path.join(realTarget, renameEntry.from)
      const toAbs = path.join(realTarget, renameEntry.to)
      fs.mkdirSync(path.dirname(toAbs), { recursive: true })
      fs.renameSync(fromAbs, toAbs)
      counts.fileRenames += 1
      renameMap.set(renameEntry.from, renameEntry.to)
      renamedFiles.push({
        from: renameEntry.from,
        toPathSha256: crypto.createHash('sha256').update(renameEntry.to, 'utf8').digest('hex'),
        contentSha256: sha256File(toAbs),
      })
    }

    counts.totalReplacements =
      counts.zhName +
      counts.enLower +
      counts.enPascal +
      counts.enUpper +
      counts.stockCodeReplaced

    // Phase 4: Verify no residual placeholders anywhere in target tree
    const verification = assertNoResidualPlaceholders(realTarget, config)

    const treeDigest = computeTreeDigest(realTarget)
    const overlayDigest = computeOverlayDigest({
      overlaySha256: config.overlaySha256,
      treeDigest,
    })

    const receipt = {
      schemaVersion: 1,
      appliedAt: new Date().toISOString(),
      publicSha,
      overlaySha256: config.overlaySha256,
      treeDigest,
      overlayDigest,
      counts,
      modifiedFiles: modifiedFiles.sort(compareCodepoints),
      preservedStockCodeFiles: preservedStockCodeFiles.sort(compareCodepoints),
      renamedFiles: renamedFiles.sort((a, b) => compareCodepoints(a.from, b.from)),
      verification: {
        residualZhNameCount: verification.residualZhNameCount,
        residualEnInsensitiveCount: verification.residualEnInsensitiveCount,
        unlistedStockCodeFileCount: 0,
      },
    }

    const jsonText = `${JSON.stringify(receipt, null, 2)}\n`
    assertNoOverlayValuesLeaked(jsonText, config)

    let writtenReceiptPath = null
    if (options.writeReceipt !== false && options.receiptPath) {
      writtenReceiptPath = writeReceiptFile(options.receiptPath, receipt, config, realTarget)
    }

    return {
      ok: true,
      targetDir: realTarget,
      overlaySha256: config.overlaySha256,
      treeDigest,
      overlayDigest,
      receipt,
      receiptPath: writtenReceiptPath,
      renameMap,
      config,
    }
  } catch (error) {
    const safeMsg = sanitizeOverlayValues(
      error instanceof Error ? error.message : String(error),
      config
    )
    throw new Error(safeMsg)
  }
}

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  /** @type {{
   *   target: string | null,
   *   overlay: string | null,
   *   receipt: string | null,
   *   publicSha: string | null,
   *   json: boolean,
   *   help: boolean,
   * }} */
  const opts = {
    target: null,
    overlay: null,
    receipt: null,
    publicSha: null,
    json: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    if (flag === '--help' || flag === '-h') {
      opts.help = true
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
    if (flag === '--target') opts.target = next
    else if (flag === '--overlay') opts.overlay = next
    else if (flag === '--receipt') opts.receipt = next
    else if (flag === '--public-sha') opts.publicSha = next
    else throw new Error(`未知參數：${flag}`)
  }
  return opts
}

function printUsage() {
  console.log(`用法：
  node scripts/release/apply-private-overlay.mjs --target <dir> --receipt <file> [選項]

選項：
  --target <dir>         已 checkout 的非 git release 複本目錄（必填）
  --overlay <file>       私有對照檔路徑（預設讀 PD_PRIVATE_OVERLAY_PATH 或 ~/.config/jcv/portfolio-dashboard/private-overlay.json）
  --receipt <file>       receipt JSON 輸出路徑（必填，必須位於 --target 目錄之外）
  --public-sha <40-hex>  對應的公開庫 commit SHA（寫入 receipt.publicSha）
  --json                 以 JSON 格式輸出 receipt 摘要
  --help, -h             顯示說明`)
}

function isDirectRun() {
  if (!process.argv[1]) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(self) === fs.realpathSync(process.argv[1])
  } catch {
    return path.resolve(self) === path.resolve(process.argv[1])
  }
}

if (isDirectRun()) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    if (opts.help) {
      printUsage()
      process.exit(0)
    }
    if (!opts.target) {
      throw new Error('缺少必填參數 --target <dir>')
    }
    if (!opts.receipt) {
      throw new Error('缺少必填參數 --receipt <file>（必須位於 release 目錄之外）')
    }
    const result = applyPrivateOverlay({
      targetDir: opts.target,
      overlayPath: opts.overlay,
      receiptPath: opts.receipt,
      publicSha: opts.publicSha,
      writeReceipt: true,
    })

    if (opts.json) {
      const payload = JSON.stringify(result.receipt, null, 2)
      assertNoOverlayValuesLeaked(payload, result.config)
      console.log(payload)
    } else {
      const lines = [
        `[apply-private-overlay] OK: ${result.targetDir}`,
        `  overlaySha256: ${result.overlaySha256}`,
        `  treeDigest: ${result.treeDigest}`,
        `  overlayDigest: ${result.overlayDigest}`,
        `  counts: zhName=${result.receipt.counts.zhName}, enLower=${result.receipt.counts.enLower}, enPascal=${result.receipt.counts.enPascal}, enUpper=${result.receipt.counts.enUpper}, stockCodeReplaced=${result.receipt.counts.stockCodeReplaced}, stockCodePreserved=${result.receipt.counts.stockCodePreserved}, fileRenames=${result.receipt.counts.fileRenames}, filesModified=${result.receipt.counts.filesModified}`,
        `  receipt: ${result.receiptPath}`,
      ].join('\n')
      assertNoOverlayValuesLeaked(lines, result.config, {
        ignorePaths: [result.targetDir, result.receiptPath || ''],
      })
      console.log(lines)
    }
  } catch (error) {
    console.error(
      `[apply-private-overlay] ERROR: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(1)
  }
}

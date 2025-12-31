import { withApiAuth } from './_lib/auth-middleware.js'
// Vercel Serverless Function — 知識庫讀寫
// 本地檔案優先，提供知識查詢與相似度比對
// 知識庫位置：src/lib/knowledge-base/

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, realpathSync } from 'fs'
import { join, resolve, sep } from 'path'

// Phase 4B follow-up — local Taipei-aware helper. Cannot import
// src/lib/datetime.js from api/ (client/server bundling boundary).
// Mirrors api/_lib/finmind-day-cache.js:368.
function formatTaipeiYmd(when = new Date()) {
  const target = when instanceof Date && Number.isFinite(when.getTime()) ? when : new Date()
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(target)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function resolveKnowledgeDataDir({
  env = process.env,
  cwd = process.cwd(),
} = {}) {
  const workspaceRoot = String(env.WORKSPACE_ROOT || '').trim() || cwd
  return resolve(workspaceRoot, 'src/lib/knowledge-base')
}

const DATA_DIR = resolveKnowledgeDataDir()
const RESOLVED_DATA_DIR = resolve(DATA_DIR)
const CATEGORY_SLUG_PATTERN = /^[A-Za-z0-9_-]+$/

// ── 本地檔案讀寫 ──
function knowledgePath(filename) {
  const fullPath = resolve(join(DATA_DIR, filename))
  if (!fullPath.startsWith(`${RESOLVED_DATA_DIR}${sep}`)) {
    throw new Error('Knowledge path escapes data directory')
  }
  // Symlink hardening: the lexical check above only normalizes the path STRING — readFileSync/
  // writeFileSync still follow symlinks. If the resolved target already exists, verify its REAL path
  // (symlinks resolved) is still inside DATA_DIR, so a pre-planted `evil.json -> /outside` symlink cannot
  // read/write outside the knowledge base. Both sides are realpath'd so a symlinked DATA_DIR itself does
  // not cause a false rejection.
  // SCOPE (B2b #16): this closes request-controlled traversal + a pre-planted symlink. It is NOT race-free
  // — a concurrent local writer that swaps the target to a symlink between this check and the I/O could
  // still escape. That requires local filesystem write access to DATA_DIR (an attacker with that can write
  // malicious knowledge directly), so it is outside this HTTP endpoint's threat model; a fully atomic
  // O_NOFOLLOW/fd rewrite is tracked as a defense-in-depth follow-up.
  if (existsSync(fullPath)) {
    const realBase = realpathSync(RESOLVED_DATA_DIR)
    const realTarget = realpathSync(fullPath)
    if (realTarget !== realBase && !realTarget.startsWith(`${realBase}${sep}`)) {
      throw new Error('Knowledge path escapes data directory via symlink')
    }
  }
  return fullPath
}

function isValidCategory(category) {
  return typeof category === 'string' && CATEGORY_SLUG_PATTERN.test(category)
}

function readKnowledge(filename) {
  try {
    const p = knowledgePath(filename)
    if (!existsSync(p)) return null
    return JSON.parse(readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

function writeKnowledge(filename, data) {
  try {
    if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(knowledgePath(filename), JSON.stringify(data, null, 2))
    return true
  } catch (error) {
    console.error('Failed to write knowledge:', error)
    return false
  }
}

// ── 知識查詢 ──
function searchKnowledge(query, category = null) {
  const results = []
  const queryLower = query.toLowerCase()

  // 讀取所有分類
  const files = existsSync(DATA_DIR)
    ? readdirSync(DATA_DIR).filter((f) => f.endsWith('.json') && f !== 'index.json')
    : []

  for (const file of files) {
    const data = readKnowledge(file)
    if (!data || !data.items) continue

    // 如果指定 category，只搜尋該分類
    if (category && data.category !== category) continue

    // 搜尋 items
    for (const item of data.items) {
      const titleMatch = item.title?.toLowerCase().includes(queryLower) ?? false
      const factMatch = item.fact?.toLowerCase().includes(queryLower) ?? false
      const interpretationMatch = item.interpretation?.toLowerCase().includes(queryLower) ?? false
      const actionMatch = item.action?.toLowerCase().includes(queryLower) ?? false
      const tagMatch = item.tags?.some((t) => t.toLowerCase().includes(queryLower)) ?? false

      if (titleMatch || factMatch || interpretationMatch || actionMatch || tagMatch) {
        results.push({
          ...item,
          category: data.category,
          categoryName: data.name,
          matchScore:
            (titleMatch ? 3 : 0) +
            (factMatch ? 2 : 0) +
            (interpretationMatch ? 2 : 0) +
            (actionMatch ? 1 : 0) +
            (tagMatch ? 1 : 0),
        })
      }
    }
  }

  // 按匹配分數排序
  return results.sort((a, b) => b.matchScore - a.matchScore)
}

// ── 獲取相似案例 ──
function getSimilarCases(stockId, limit = 5) {
  const casesData = readKnowledge('strategy-cases.json')
  if (!casesData || !casesData.items) return []

  // 先嘗試 tag 匹配（包含股票代碼或名稱）
  const stockIdLower = String(stockId).toLowerCase()
  const byTag = casesData.items.filter((item) =>
    item.tags?.some((t) => t.toLowerCase().includes(stockIdLower))
  )

  // 若無 tag 命中，回傳高信心度 + 成功案例（通用 fallback）
  const fallback = casesData.items
    .filter((item) => item.outcome === 'success' && (item.confidence ?? 0.7) >= 0.7)
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0))

  return (byTag.length > 0 ? byTag : fallback).slice(0, limit)
}

// ── 添加知識項目 ──
function addKnowledgeItem(category, item) {
  if (!isValidCategory(category)) return false

  const filename = `${category}.json`
  const data = readKnowledge(filename)

  if (!data) {
    console.error(`Category ${category} not found`)
    return false
  }

  // 生成 ID
  const prefix = category
    .split('-')
    .map((w) => w[0])
    .join('')
  const num = String(data.items.length + 1).padStart(3, '0')
  item.id = `${prefix}-${num}`
  item.createdAt = formatTaipeiYmd()

  data.items.push(item)
  data.metadata.itemCount = data.items.length
  data.metadata.lastUpdated = new Date().toISOString()

  return writeKnowledge(filename, data)
}

// ── 獲取知識庫索引 ──
function getKnowledgeIndex() {
  return readKnowledge('index.json')
}

// ── 獲取所有分類統計 ──
function getCategoryStats() {
  const files = existsSync(DATA_DIR)
    ? readdirSync(DATA_DIR).filter((f) => f.endsWith('.json') && f !== 'index.json')
    : []

  const stats = []
  for (const file of files) {
    const data = readKnowledge(file)
    if (data) {
      stats.push({
        category: data.category,
        name: data.name,
        itemCount: data.metadata?.itemCount || 0,
        lastUpdated: data.metadata?.lastUpdated,
      })
    }
  }

  return stats
}

// ── Export handler ──
async function handler(request, response) {
  const { method, query, body } = request

  // CORS headers

  try {
    switch (method) {
      case 'GET': {
        const { action, q, category, stockId } = query

        if (action === 'search') {
          // 搜尋知識
          const results = searchKnowledge(q || '', category)
          return response.status(200).json({ success: true, results })
        }

        if (action === 'similar' && stockId) {
          // 獲取相似案例
          const cases = getSimilarCases(stockId)
          return response.status(200).json({ success: true, cases })
        }

        if (action === 'stats') {
          // 獲取分類統計
          const stats = getCategoryStats()
          return response.status(200).json({ success: true, stats })
        }

        // 預設返回索引
        const index = getKnowledgeIndex()
        return response.status(200).json({ success: true, index })
      }

      case 'POST': {
        const { action, category, item } = body

        if (action === 'add') {
          if (!isValidCategory(category)) {
            return response.status(400).json({ success: false, error: 'Invalid category' })
          }

          // 添加知識項目
          const success = addKnowledgeItem(category, item)
          if (success) {
            return response.status(200).json({ success: true, message: 'Knowledge added' })
          } else {
            return response.status(500).json({ success: false, error: 'Failed to add knowledge' })
          }
        }

        return response.status(400).json({ success: false, error: 'Unknown action' })
      }

      default:
        return response.status(405).json({ success: false, error: 'Method not allowed' })
    }
  } catch (error) {
    console.error('Knowledge API error:', error)
    return response.status(500).json({ success: false, error: error.message })
  }
}

export default withApiAuth(handler)

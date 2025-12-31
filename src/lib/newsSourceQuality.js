// @ts-check
/**
 * Pure source-quality classifier for news/feed rows.
 *
 * This module intentionally has no React, DOM, storage, network, or direct
 * environment access. Runtime callers pass env-like values into
 * readNewsSourceQualityMode().
 */

export const NEWS_SOURCE_QUALITY_MODES = Object.freeze(['off', 'shadow', 'enforce'])

const HARD_FORUM_HOSTS = Object.freeze([
  'cmoney.tw',
  'ptt.cc',
  'dcard.tw',
  'mobile01.com',
  'cnyes.com',
])

const HARD_TITLE_RE = /股市爆料同學會|今日股價與討論/u
const SOFT_MARKET_HYPE_RE = /盤中快報|千張大戶|處置股|注意股|主力|漲停|鎖漲停/u

/**
 * @param {unknown} value
 */
export function decodeHtmlEntities(value) {
  const raw = String(value || '')
  if (!raw.includes('&')) return raw

  return raw.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (entity, token) => {
    const normalized = String(token || '').toLowerCase()
    if (normalized[0] === '#') {
      const isHex = normalized[1] === 'x'
      const digits = normalized.slice(isHex ? 2 : 1)
      const codePoint = Number.parseInt(digits, isHex ? 16 : 10)
      if (Number.isFinite(codePoint)) {
        try {
          return String.fromCodePoint(codePoint)
        } catch {
          return entity
        }
      }
      return entity
    }

    const named = {
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'",
      nbsp: ' ',
    }
    return Object.prototype.hasOwnProperty.call(named, normalized) ? named[normalized] : entity
  })
}

/**
 * @param {unknown} value
 */
export function normalizeNewsSourceQualityMode(value) {
  const mode = String(value || '')
    .trim()
    .toLowerCase()
  return mode === 'shadow' || mode === 'enforce' ? mode : 'off'
}

/**
 * Runtime helper without direct env access. Pass process.env on the server.
 * @param {Record<string, unknown> | null | undefined} env
 */
export function readNewsSourceQualityMode(env = {}) {
  return normalizeNewsSourceQualityMode(env?.NEWS_SOURCE_QUALITY_MODE)
}

/**
 * @param {unknown} mode
 */
export function shouldClassifyNewsSourceQuality(mode) {
  return normalizeNewsSourceQualityMode(mode) !== 'off'
}

/**
 * @param {unknown} mode
 */
export function shouldEnforceNewsSourceQuality(mode) {
  return normalizeNewsSourceQualityMode(mode) === 'enforce'
}

/**
 * @param {unknown} source
 */
function normalizeSource(source) {
  return decodeHtmlEntities(source)
    .trim()
    .replace(/^(rss|api)-/i, '')
}

/**
 * @param {unknown} value
 */
function parseUrl(value) {
  const raw = String(value || '').trim()
  if (!raw) return null

  const candidates = [raw]
  if (/^(?:www\.)?[^/\s]+\.[^/\s]+(?:\/|$)/i.test(raw) && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) {
    candidates.push(`https://${raw}`)
  }

  for (const candidate of candidates) {
    try {
      return new URL(candidate)
    } catch {
      // Try the next candidate.
    }
  }
  return null
}

/**
 * @param {unknown} value
 */
function normalizeHost(value) {
  const parsed = parseUrl(value)
  return String(parsed?.hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
}

/**
 * @param {unknown} value
 */
function extractPath(value) {
  const parsed = parseUrl(value)
  return String(parsed?.pathname || '').trim()
}

/**
 * @param {string} host
 * @param {string} target
 */
function hostMatches(host, target) {
  return host === target || host.endsWith(`.${target}`)
}

/**
 * @param {{
 *   url?: unknown,
 *   publisherUrl?: unknown,
 *   source?: unknown,
 *   title?: unknown,
 * }} input
 * @returns {{ tier: 'hard' | 'soft' | 'editorial-opinion' | 'editorial-summary' | 'clean', qualityFlags: string[] }}
 */
export function classifyNewsSource({ url = '', publisherUrl = '', source = '', title = '' } = {}) {
  const titleText = decodeHtmlEntities(title).trim()
  const sourceText = normalizeSource(source)
  const sourceUrl = publisherUrl || url
  const host = normalizeHost(sourceUrl)
  const path = extractPath(sourceUrl)
  const matchesForumHost = HARD_FORUM_HOSTS.some((target) => hostMatches(host, target))

  if (matchesForumHost && /\/forum(?:\/|$)/i.test(path)) {
    return { tier: 'hard', qualityFlags: ['forum-host-path'] }
  }

  if (HARD_TITLE_RE.test(titleText)) {
    return { tier: 'hard', qualityFlags: ['forum-title-cue'] }
  }

  if (sourceText === '鉅亨號' || host === 'hao.cnyes.com') {
    return { tier: 'editorial-opinion', qualityFlags: [] }
  }

  if (sourceText === 'CMoney投資網誌' || host === 'cmnews.com.tw') {
    return { tier: 'editorial-summary', qualityFlags: [] }
  }

  if (SOFT_MARKET_HYPE_RE.test(titleText)) {
    return { tier: 'soft', qualityFlags: ['market-hype'] }
  }

  return { tier: 'clean', qualityFlags: [] }
}

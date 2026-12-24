// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Matches user-facing copy instructing the owner to clear browser/site data,
 * storage, or cache (which permanently deletes local-only portfolios).
 * Allows negated warnings such as 「不要清除這個網站的資料」 and unrelated copy
 * like 「先清理瀏覽器中舊的列印分頁」.
 */
export const BANNED_CLEAR_BROWSER_DATA_RE =
  /(?:^|[。！？!?\n'"`]|(?:請|先)(?:手動|自行)?)(?:清除|清掉|清空)(?:這個)?(?:瀏覽器|網站)的?(?:資料|空間|快取)/u

function listSourceFiles(dir) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(full))
    } else if (/\.(?:js|jsx|ts|tsx)$/u.test(entry.name)) {
      results.push(full)
    }
  }
  return results
}

/**
 * Strip single-line and block comments while keeping string/template literals intact
 * so commented examples cannot cause false positives.
 */
function stripComments(source) {
  return source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
    (match, literal) => (literal ? literal : '')
  )
}

function findClearBrowserDataHits(rootDir = process.cwd()) {
  const srcDir = path.join(rootDir, 'src')
  const hits = []
  for (const file of listSourceFiles(srcDir)) {
    const raw = readFileSync(file, 'utf8')
    const code = stripComments(raw)
    const lines = code.split('\n')
    for (let i = 0; i < lines.length; i += 1) {
      if (BANNED_CLEAR_BROWSER_DATA_RE.test(lines[i])) {
        hits.push(`${path.relative(rootDir, file)}:${i + 1}: ${lines[i].trim()}`)
      }
    }
  }
  return hits
}

describe('no clear-browser-data copy in src/ (B-fix-5)', () => {
  it('contains zero strings telling users to clear browser or site data/storage/cache', () => {
    expect(findClearBrowserDataHits()).toEqual([])
  })

  it('catches the two retired sentences while allowing negated warnings and tab-close copy', () => {
    // Mutation teeth: reverting either sentence must fail this guard.
    expect(
      BANNED_CLEAR_BROWSER_DATA_RE.test(
        '這台的儲存空間滿了，主機上的清單放不進來。清掉瀏覽器空間再重新整理。'
      )
    ).toBe(true)
    expect(
      BANNED_CLEAR_BROWSER_DATA_RE.test(
        '瀏覽器儲存空間已滿，已嘗試清理舊資料但仍寫不進。請手動清除瀏覽器資料後重試。'
      )
    ).toBe(true)

    // Allowed copy.
    expect(
      BANNED_CLEAR_BROWSER_DATA_RE.test(
        '這台的儲存空間滿了，主機上的清單放不進來。先按「備份」存一份。不要清除這個網站的資料，別的投組只存在這裡。'
      )
    ).toBe(false)
    expect(
      BANNED_CLEAR_BROWSER_DATA_RE.test(
        '這台的儲存空間已滿，今天印不出來。先按「備份」存一份。不要清除這個網站的資料，別的投組只存在這裡。'
      )
    ).toBe(false)
    expect(
      BANNED_CLEAR_BROWSER_DATA_RE.test(
        '今日報告體積超過瀏覽器列印傳遞上限。請改用「預覽報告」直接在頁面內檢視，或先清理瀏覽器中舊的列印分頁再重試。'
      )
    ).toBe(false)
  })
})

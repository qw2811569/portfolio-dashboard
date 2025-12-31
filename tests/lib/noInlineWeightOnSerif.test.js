// @ts-check
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_ROOT = 'src'

function walkJsxFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      walkJsxFiles(path, out)
    } else if (path.endsWith('.jsx')) {
      out.push(path)
    }
  }
  return out
}

function lineNumberFor(source, index) {
  return source.slice(0, index).split('\n').length
}

function findInlineSerifFontWeights(source, filePath) {
  const violations = []
  const classNamePattern = /className\s*(?::|=)\s*(?:\{?\s*)?(['"`])([^'"`]*\bserif\b[^'"`]*)\1/g

  for (const match of source.matchAll(classNamePattern)) {
    const start = match.index || 0
    const tail = source.slice(start, start + 700)
    const nextClassName = tail.slice(1).search(/className\s*(?::|=)/)
    const segment = nextClassName === -1 ? tail : tail.slice(0, nextClassName + 1)
    if (/style\s*(?::|=)[\s\S]*?\bfontWeight\s*:/.test(segment)) {
      violations.push(`${relative(process.cwd(), filePath)}:${lineNumberFor(source, start)}`)
    }
  }

  return violations
}

describe('v2 serif typography contract', () => {
  it('does not put inline fontWeight on JSX elements with .serif className', () => {
    const violations = walkJsxFiles(SRC_ROOT).flatMap((filePath) =>
      findInlineSerifFontWeights(readFileSync(filePath, 'utf8'), filePath)
    )

    expect(violations).toEqual([])
  })
})

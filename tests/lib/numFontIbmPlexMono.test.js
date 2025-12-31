// @ts-check
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..', '..')
const NUM_STACK = "'IBM Plex Mono', 'SF Mono', monospace"

describe('v2 IBM Plex Mono numeric font contract', () => {
  it('loads IBM Plex Mono from the Vite entry HTML', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8')

    expect(html).toContain('IBM+Plex+Mono')
  })

  it('locks --font-num to IBM Plex Mono instead of the serif stack', () => {
    const tokens = readFileSync(join(ROOT, 'docs', 'portfolio-spec-report', 'tokens.css'), 'utf8')
    const generated = readFileSync(join(ROOT, 'src', 'theme.generated.js'), 'utf8')
    const runtimeCss = readFileSync(join(ROOT, 'src', 'index.css'), 'utf8')
    const shell = readFileSync(join(ROOT, 'src', 'components', 'AppShellFrame.jsx'), 'utf8')

    expect(tokens).toContain(`--font-num: ${NUM_STACK}`)
    expect(generated).toContain(`fontNum: "${NUM_STACK}"`)
    expect(runtimeCss).toContain(`--font-num: ${NUM_STACK}`)
    expect(shell).toContain(`--font-num: ${NUM_STACK}`)
    expect(runtimeCss).toMatch(
      /\.num\s*\{[\s\S]*font-family:\s*var\(--font-num,\s*'IBM Plex Mono',\s*'SF Mono',\s*monospace\);[\s\S]*?\}/
    )
    expect(runtimeCss).toMatch(/font-feature-settings:\s*'tnum' 1,\s*'zero' 1;/)
  })

  it('does not keep Source Serif 4 in the numeric token stack', () => {
    const files = [
      'src/index.css',
      'src/theme.generated.js',
      'src/components/AppShellFrame.jsx',
      'docs/portfolio-spec-report/tokens.css',
    ]

    for (const filePath of files) {
      const source = readFileSync(join(ROOT, filePath), 'utf8')
      expect(source, filePath).not.toMatch(/font-?num[^;\n]*Source Serif 4/i)
    }
  })
})

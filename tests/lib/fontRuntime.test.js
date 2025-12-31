import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

describe('runtime font loading', () => {
  it('loads the design-preview font families from the Vite entrypoint', () => {
    const html = readFileSync('index.html', 'utf8')

    expect(html).toContain('fonts.googleapis.com')
    expect(html).toContain('fonts.gstatic.com')
    expect(html).toContain('Source+Serif+4')
    expect(html).toContain('Noto+Serif+TC')
    expect(html).toContain('Noto+Sans+TC')
    expect(html).toContain('IBM+Plex+Mono')
  })

  it('keeps runtime CSS variables aligned with the design font contract', () => {
    const css = readFileSync('src/index.css', 'utf8')
    const shell = readFileSync('src/components/AppShellFrame.jsx', 'utf8')

    expect(css).toContain("@font-face {\n  font-family: 'Source Han Sans TC'")
    expect(css).toContain("@font-face {\n  font-family: 'Source Han Serif TC'")
    expect(css).toContain(
      "src: url('/fonts/SourceHanSansTC-Bold.woff2') format('woff2');\n  font-weight: 600 900"
    )
    expect(css).toContain("--font-serif: 'Source Serif 4', 'Source Han Serif TC'")
    expect(css).toContain("--font-sans: 'Source Han Sans TC', 'Noto Sans TC'")
    expect(css).toContain("--font-mono: 'IBM Plex Mono'")
    expect(css).toContain('font-size: var(--fs-hero, clamp(96px, 17vw, 240px))')
    expect(css).toContain('font-size: var(--fs-display-xl, clamp(56px, 7.5vw, 104px))')
    expect(css).toContain('font-size: var(--fs-display-lg, clamp(44px, 4.8vw, 68px))')
    expect(css).toContain('font-size: var(--fs-display-md, clamp(28px, 2.8vw, 40px))')
    expect(css).toContain('font-weight: 900')
    expect(shell).toContain(
      "--font-serif: 'Source Serif 4', 'Source Han Serif TC', 'Noto Serif TC', serif"
    )
    expect(shell).toContain(
      "--font-sans: 'Source Han Sans TC', 'Noto Sans TC', system-ui, sans-serif"
    )
    expect(shell).toContain("--font-mono: 'IBM Plex Mono', 'SF Mono', ui-monospace, monospace")
    expect(shell).toContain('--font-head: var(--font-sans)')
    expect(shell).toContain("--font-num: 'IBM Plex Mono', 'SF Mono', monospace")
    expect(css).not.toMatch(/--font-body:[^;]*Source Sans 3/)
  })
})

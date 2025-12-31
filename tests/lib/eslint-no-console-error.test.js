import path from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const rule = 'client-diagnostics/no-console-error'
const eslint = new ESLint({ cwd: root, overrideConfigFile: path.join(root, 'eslint.config.js') })
const hits = async (source, file = 'src/hooks/diagnosticFixture.js') =>
  (await eslint.lintText(source, { filePath: path.join(root, file) }))[0].messages.filter(
    (message) => message.ruleId === rule
  )

describe('console.error gate through the real ESLint config (#1278)', () => {
  it.each([
    'console.error("failed")',
    'console["error"]("failed")',
    'console?.error?.("failed")',
    'const report = console.error; report("failed")',
    'const { error: report } = console; report("failed")',
    'globalThis.console.error("failed")',
    'window.console["error"]("failed")',
    'if (!import.meta.env.DEV) console.error("failed")',
    'if (import.meta.env.DEV) {} else console.error("failed")',
    'import.meta.env.DEV || console.error("failed")',
    'if (import.meta.env.DEV || enabled) console.error("failed")',
    'if (import.meta.env.DEV) { exportCallback(() => console.error("failed")) }',
  ])('blocks %s', async (source) => {
    expect(await hits(source)).toMatchObject([{ severity: 2, messageId: 'diagnostic' }])
  })
  it.each([
    'if (import.meta.env.DEV) console.error("assertion")',
    'if (import.meta.env.DEV) { console["error"]("assertion") }',
    'import.meta.env.DEV && console.error("assertion")',
    'import.meta.env.DEV ? console.error("assertion") : undefined',
    'function f(console) { console.error("local object") }',
    'console.warn("warning")',
  ])('allows %s', async (source) => expect(await hits(source)).toEqual([]))
  it.each([
    'src/main.jsx',
    'src/stores/fixture.js',
    'src/contexts/fixture.jsx',
    'src/lib/fixture.js',
    'src/nested/src/lib/runtimeLogger.js',
    'src/components/Fixture.jsx',
    'src/pages/Fixture.jsx',
  ])('enforces all client directories: %s', async (file) => {
    expect(await hits('console.error("failed")', file)).toMatchObject([{ severity: 2 }])
  })
  it.each(['src/lib/runtimeLogger.js', 'api/fixture.js', 'scripts/fixture.js', 'tests/fixture.js'])(
    'leaves the documented base/server/test boundary alone: %s',
    async (file) => expect(await hits('console.error("failed")', file)).toEqual([])
  )
})

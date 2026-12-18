// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import {
  guardError,
  documentedEntries,
  migrationEntries,
  inventoryErrors,
} from '../../scripts/check-entry-guard.mjs'

it('runs the entry guard once in the static verification chain', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  const steps = scripts['verify:local:static'].split(' && ')
  expect(steps.filter((step) => step === 'npm run check:entry-guard')).toHaveLength(1)
  expect(scripts['check:entry-guard'].split(' && ')[0]).toBe('node scripts/check-entry-guard.mjs')
})

const file = 'scripts/cron/example.mjs'
const helper = "import { isMainModule } from '../lib/is-main-module.mjs'\n"
const guard = 'if (isMainModule(import.meta.url)) main()'

it.each([
  'import.meta.url === pathToFileURL(process.argv[1]).href',
  'fileURLToPath(import.meta.url) === path.resolve(process.argv[1])',
  'pathToFileURL(path.resolve(process.argv[1])).href !== import.meta.url',
  'import.meta.url === `file://${process.argv[1]}`',
  'new URL(import.meta.url).pathname === process.argv[1]',
  "new URL(import.meta.url).pathname === process.argv['1']",
  'fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)',
  'process.argv[1].endsWith("example.mjs")',
  'import.meta.main',
])('rejects a custom guard even alongside the right one: %s', (condition) => {
  const source = helper + guard + '\nif (' + condition + ') main()'
  expect(guardError(file, source, false)).toContain(file + ':3')
  expect(guardError(file, source, true)).toContain(file + ':3')
})

it('requires the imported helper and a top-level guard for importable commands', () => {
  expect(guardError(file, helper + guard, false)).toBeUndefined()
  expect(guardError(file, 'main()', true)).toBeUndefined()
  expect(guardError(file, 'console.log(process.argv[1]); main()', true)).toBeUndefined()
  for (const source of [
    '// ' + guard,
    'const sample = ' + JSON.stringify(guard),
    'function isMainModule() { return true }\n' + guard,
    helper.replace('lib/', 'other/') + guard,
    helper + 'if (isMainModule(import.meta.filename)) main()',
    helper + 'function dead() { ' + guard + ' }',
  ])
    expect(guardError(file, source, false)).toContain(file)
})

it('extracts Node launches, including absolute paths, variables, nested paths and continuations', () => {
  const paths = documentedEntries(
    [
      'node scripts/one.mjs --date 2026-12-18',
      '/usr/bin/node --no-warnings "/app/current/scripts/cron/two.mjs"',
      '"${NODE_BIN}" "${RELEASE_ROOT}/scripts/three.mjs"',
      'node \\',
      '  ./scripts/four.mjs',
      'See `scripts/library.mjs` or node_modules/.bin/vitest run tests/scripts/test.mjs',
    ].join('\n')
  )
  expect([...paths]).toEqual([
    'scripts/one.mjs',
    'scripts/cron/two.mjs',
    'scripts/three.mjs',
    'scripts/four.mjs',
  ])
})

it('extracts plist paths and pathlib joins', () => {
  const paths = migrationEntries(`args = [node_bin, f"{cur_str}/scripts/cron/new.mjs"]
    p = root / "scripts" / "jobs" / "worker.mjs"`)
  expect([...paths]).toEqual(['scripts/cron/new.mjs', 'scripts/jobs/worker.mjs'])
})

it('fails closed for every missing source and unlisted launch, including a new runbook', () => {
  const py = 'args = [node_bin, f"{cur_str}/scripts/vercel-api-server.mjs"]'
  const md = 'node scripts/cron/run-cron.mjs'
  const extra = 'node /app/current/scripts/cron/new.mjs'
  expect(inventoryErrors(py, md, [md])).toEqual([])
  for (const errors of [
    inventoryErrors('', md, [md]),
    inventoryErrors(py, '', [md]),
    inventoryErrors(py, md, []),
  ])
    expect(errors).toEqual([expect.stringContaining('no launch paths')])
  for (const errors of [
    inventoryErrors(py.replace('vercel-api-server', 'cron/new'), md, [md]),
    inventoryErrors(py, extra, [md]),
    inventoryErrors(py, md, [md, extra]),
  ])
    expect(errors).toEqual([expect.stringContaining('unlisted entry scripts/cron/new.mjs')])
})

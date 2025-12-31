// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createPreviewRun, validatePreviewOutput } from '../../scripts/lib/preview-output.mjs'

const roots = []
const entries = [
  ['render-report-previews', 4],
  ['render-architecture-preview', 2],
  ['render-portfolio-report-previews', 16],
  ['render-report-with-fonts', 16],
  ['render-portfolio-mobile-top3', 4],
  ['render-badge-comparison', 1],
  ['render-daily-preview', 1],
  ['render-log-preview', 1],
  ['render-trade-preview', 1],
]

function fixture() {
  mkdirSync('.tmp', { recursive: true })
  const root = mkdtempSync(path.resolve('.tmp/preview-output-test-'))
  roots.push(root)
  execFileSync('git', ['init', '--quiet', root])
  writeFileSync(path.join(root, '.gitignore'), '.tmp/\n.playwright-artifacts/\n')
  mkdirSync(path.join(root, 'docs/portfolio-spec-report/assets'), { recursive: true })
  writeFileSync(path.join(root, 'docs/portfolio-spec-report/assets/keep.png'), 'keep')
  execFileSync('git', ['add', '.'], { cwd: root })
  mkdirSync(path.join(root, 'scripts/lib'), { recursive: true })
  for (const [entry] of entries)
    cpSync(`scripts/${entry}.mjs`, path.join(root, `scripts/${entry}.mjs`))
  for (const file of ['preview-output', 'report-previews']) {
    cpSync(`scripts/lib/${file}.mjs`, path.join(root, `scripts/lib/${file}.mjs`))
  }
  // Only the browser edge is replaced; real CLI, git path checks, writes and receipts run in a child.
  writeFileSync(
    path.join(root, 'loader.mjs'),
    `
    export async function resolve(name, context, next) {
      if (name === 'playwright') return { url: new URL('./browser.mjs', import.meta.url).href, shortCircuit: true }
      return next(name, context)
    }
  `
  )
  writeFileSync(
    path.join(root, 'browser.mjs'),
    `
    import { appendFileSync } from 'node:fs'
    const mode = process.env.FAKE_BROWSER_MODE || ''
    let navigations = 0
    function page(options = {}) {
      const handlers = new Map()
      return {
        async goto(url) {
          navigations += 1
          if (mode === 'requestfailed')
            handlers.get('requestfailed')?.({ failure: () => ({ errorText: 'fixture resource failure' }), url: () => url })
          if (mode === 'pageerror') handlers.get('pageerror')?.(new Error('fixture page failure'))
          if (mode === 'resource-http') handlers.get('response')?.({ status: () => 503, url: () => url })
          const failed = mode === 'http' || (mode === 'late-http' && navigations > 1)
          return { ok: () => !failed, status: () => failed ? 503 : 200 }
        },
        on(name, handler) { handlers.set(name, handler) },
        off(name) { handlers.delete(name) }, async close() {}, async waitForTimeout() {}, async waitForFunction() {},
        locator() { return { count: async () => 0, innerText: async () => 'Synthetic report' } },
        async evaluate() { return { loaded: mode !== 'fonts', status: [] } },
        async screenshot(shot) {
          appendFileSync('browser-calls.jsonl', JSON.stringify({ options, shot }) + '\\n')
          if (shot.path) throw new Error('Browser must not receive a filesystem destination')
          const bytes = Buffer.alloc(24); bytes.writeUInt32BE(390, 16); bytes.writeUInt32BE(844, 20)
          return bytes
        },
      }
    }
    const engine = { async launch() { return {
      version: () => 'fixture', async close() {}, async newPage(options) { return page(options) },
      async newContext(options) { return { async close() {}, async newPage() { return page(options) } } },
    } } }
    export const chromium = engine; export const webkit = engine
  `
  )
  return root
}

function run(root, entry, args = [], env = {}) {
  return spawnSync(
    process.execPath,
    ['--experimental-loader', './loader.mjs', `scripts/${entry}.mjs`, ...args],
    {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
      env: {
        ...process.env,
        PORTFOLIO_REPORT_BASE_URL: 'http://127.0.0.1/report/',
        REPORT_RENDER_BASE_URL: 'http://127.0.0.1/report/',
        PORTFOLIO_REPORT_PREVIEW_DIR: '',
        FAKE_BROWSER_MODE: '',
        ...env,
      },
    }
  )
}

function receipts(root) {
  const found = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name === 'receipt.json')
        found.push({ path: p, receipt: JSON.parse(readFileSync(p, 'utf8')) })
    }
  }
  if (existsSync(path.join(root, '.tmp'))) walk(path.join(root, '.tmp'))
  return found
}

function runDirectories(root) {
  const found = []
  function walk(dir) {
    if (!existsSync(dir)) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const target = path.join(dir, entry.name)
      if (entry.name.startsWith('run-')) found.push(target)
      walk(target)
    }
  }
  walk(path.join(root, '.tmp'))
  return found
}

function trackedBytes(root) {
  const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
  return Object.fromEntries(
    paths.map((file) => [file, readFileSync(path.join(root, file)).toString('hex')])
  )
}

function expectFailedWithoutOutput(root, result, before, message) {
  expect(result.error).toBeUndefined()
  expect(result.signal).toBeNull()
  expect(result.status).toBeTypeOf('number')
  expect(result.status).not.toBe(0)
  expect(result.stderr).toMatch(message)
  expect(runDirectories(root)).toEqual([])
  expect(receipts(root)).toEqual([])
  expect(trackedBytes(root)).toEqual(before)
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('preview CLI output boundary', () => {
  it.each(entries)(
    '%s default writes a separate ignored run and rejects a tracked-default mutation',
    (entry, count) => {
      const root = fixture()
      const result = run(root, entry)
      expect(result.status, result.stderr).toBe(0)
      const [{ path: receiptPath, receipt }] = receipts(root)
      expect(receipt.files).toHaveLength(count)
      for (const file of receipt.files) {
        const bytes = readFileSync(path.join(path.dirname(receiptPath), file.filename))
        expect(file.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
      }
      const calls = readFileSync(path.join(root, 'browser-calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse)
      for (const { options, shot } of calls) {
        expect(shot.path).toBeUndefined()
        expect(shot.fullPage).not.toBe(true)
        expect(options.deviceScaleFactor ?? 1).toBe(1)
      }
      expect(
        readFileSync(path.join(root, 'docs/portfolio-spec-report/assets/keep.png'), 'utf8')
      ).toBe('keep')
      // Restore the pre-fix tracked default in the real consumer source, in an isolated copy.
      const file = path.join(root, `scripts/${entry}.mjs`)
      const target = ['render-report-previews', 'render-architecture-preview'].includes(entry)
        ? path.join(root, 'scripts/lib/report-previews.mjs')
        : file
      writeFileSync(
        target,
        readFileSync(target, 'utf8').replace(
          /'\.tmp\/[^']+'/gu,
          "'docs/portfolio-spec-report/assets'"
        )
      )
      const mutated = run(root, entry)
      expect(mutated.status).not.toBe(0)
      expect(mutated.stderr).toMatch(/tracked source tree/)
    }
  )

  it.each([
    ['http', /Report source returned HTTP 503/],
    ['late-http', /Report source returned HTTP 503/],
    ['requestfailed', /Report resource failed:.*fixture resource failure/],
    ['pageerror', /Report resource failed:.*fixture page failure/],
    ['resource-http', /Report resource failed:.*HTTP 503/],
  ])('report failure %s exits and removes the run including partial output', (mode, message) => {
    const root = fixture()
    const before = trackedBytes(root)
    const result = run(root, 'render-report-previews', [], { FAKE_BROWSER_MODE: mode })
    expectFailedWithoutOutput(root, result, before, message)
    if (mode === 'late-http') {
      const calls = readFileSync(path.join(root, 'browser-calls.jsonl'), 'utf8').trim().split('\n')
      expect(calls).toHaveLength(1)
    }
  })

  it.each(['http', 'fonts'])('font renderer failure %s exits without a run or receipt', (mode) => {
    const root = fixture()
    const before = trackedBytes(root)
    const result = run(root, 'render-report-with-fonts', [], { FAKE_BROWSER_MODE: mode })
    expectFailedWithoutOutput(
      root,
      result,
      before,
      /Report source failed|Source Han fonts did not load/
    )
    expect(existsSync(path.join(root, 'browser-calls.jsonl'))).toBe(false)
  })

  it.each([
    ['render-report-previews', 'PORTFOLIO_REPORT_BASE_URL'],
    ['render-architecture-preview', 'PORTFOLIO_REPORT_BASE_URL'],
    ['render-report-with-fonts', 'REPORT_RENDER_BASE_URL'],
  ])('%s rejects invalid source URLs before creating any output', (entry, variable) => {
    for (const url of [
      '',
      'http://fixture-user:fixture-password@127.0.0.1/report/',
      'http://fixture-user@127.0.0.1/report/',
      'http://:fixture-password@127.0.0.1/report/',
      'http://127.0.0.1/report/?fixture=value',
      'http://127.0.0.1/report/#fixture',
      'file:///fixture/report/',
      'invalid-url',
    ]) {
      const root = fixture()
      const before = trackedBytes(root)
      const result = run(root, entry, [], { [variable]: url })
      expectFailedWithoutOutput(root, result, before, /Set |URL|base URL/)
      expect(existsSync(path.join(root, '.tmp'))).toBe(false)
      expect(existsSync(path.join(root, 'browser-calls.jsonl'))).toBe(false)
    }
  })

  it('write revalidates a run directory replaced by a symlink into tracked assets', async () => {
    const root = fixture()
    const before = trackedBytes(root)
    const assets = path.join(root, 'docs/portfolio-spec-report/assets')
    const files = readdirSync(assets)
    const output = await createPreviewRun('.tmp/swapped', root)
    rmSync(output.runDir, { recursive: true })
    symlinkSync(assets, output.runDir)
    await expect(output.write('x.png', Buffer.from('fixture'))).rejects.toThrow(
      /tracked source tree/
    )
    expect(readdirSync(assets)).toEqual(files)
    expect(trackedBytes(root)).toEqual(before)
  })

  it('keeps full-smoke --out and rejects lexical, symlink, nonignored and forced-tracked output', async () => {
    const root = fixture()
    const result = run(root, 'render-portfolio-report-previews', [
      '--out',
      '.playwright-artifacts/full-smoke-previews',
    ])
    expect(result.status, result.stderr).toBe(0)
    expect(readdirSync(path.join(root, '.playwright-artifacts/full-smoke-previews'))).toHaveLength(
      1
    )
    expect(() => validatePreviewOutput(root, 'docs/portfolio-spec-report/assets/new')).toThrow()
    expect(() => validatePreviewOutput(root, 'unignored-output')).toThrow()
    mkdirSync(path.join(root, '.tmp'), { recursive: true })
    symlinkSync(path.join(root, 'docs'), path.join(root, '.tmp/link'))
    expect(() => validatePreviewOutput(root, '.tmp/link/new')).toThrow()
    expect(() => validatePreviewOutput(root, '.tmp/../../outside')).toThrow()
    mkdirSync(path.join(root, '.tmp/forced'), { recursive: true })
    writeFileSync(path.join(root, '.tmp/forced/file'), 'tracked')
    execFileSync('git', ['add', '-f', '.tmp/forced/file'], { cwd: root })
    expect(() => validatePreviewOutput(root, '.tmp/forced')).toThrow(/tracked files/)
    const first = await createPreviewRun('.tmp/repeat', root)
    const second = await createPreviewRun('.tmp/repeat', root)
    expect(first.runDir).not.toBe(second.runDir)
    await first.write('a.png', Buffer.from('one'))
    await expect(first.write('a.png', Buffer.from('two'))).rejects.toThrow()
    await expect(first.write('../escape.png', Buffer.from('bad'))).rejects.toThrow()
  })
})

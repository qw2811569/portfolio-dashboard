// @ts-check

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

const REPO_ROOT = process.cwd()
const SCRIPT = path.join(REPO_ROOT, 'scripts', 'check-finite-flow-ratchet.mjs')
const RULE_URL = pathToFileURL(
  path.join(REPO_ROOT, 'eslint-rules', 'no-isfinite-number-coercion.js')
).href

/** @param {string} cwd @param {string[]} args */
const git = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** @param {string} root */
function initializeRepository(root) {
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['config', 'user.name', 'Finite Flow Ratchet Test'])
  git(root, ['config', 'user.email', 'finite-flow@example.test'])
  mkdirSync(path.join(root, 'src/lib'), { recursive: true })
  mkdirSync(path.join(root, 'config'), { recursive: true })
  writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n')
  writeFileSync(
    path.join(root, 'eslint.config.js'),
    `import rule from ${JSON.stringify(RULE_URL)}\n\n` +
      `export default [{\n` +
      `  files: ['src/*.{js,jsx}', 'src/**/*.{js,jsx}', 'api/**/*.{js,jsx}'],\n` +
      `  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },\n` +
      `  plugins: { 'codebase-rules': { rules: { 'no-isfinite-number-coercion': rule } } },\n` +
      `  rules: { 'codebase-rules/no-isfinite-number-coercion': 'error' },\n` +
      `}]\n`
  )
}

/** @param {string} root @param {number} count */
function writeSourceFixture(root, count) {
  const functions = Array.from(
    { length: count },
    (_, index) =>
      `export function flow${index + 1}(value) {\n` +
      `  const parsed = Number(value)\n` +
      `  return Number.isFinite(parsed) ? parsed : null\n` +
      `}`
  )
  writeFileSync(path.join(root, 'src/lib/example.js'), `${functions.join('\n\n')}\n`)
}

/** @param {string} root @param {string} relativePath @param {{ suppressed?: boolean }} [options] */
function writeAddedFlow(root, relativePath, options = {}) {
  const target = path.join(root, relativePath)
  mkdirSync(path.dirname(target), { recursive: true })
  const suppression = options.suppressed
    ? '  // eslint-disable-next-line codebase-rules/no-isfinite-number-coercion\n'
    : ''
  writeFileSync(
    target,
    `export function addedFlow(value) {\n` +
      suppression +
      `  const parsed = Number(value)\n` +
      `  return Number.isFinite(parsed) ? parsed : null\n` +
      `}\n`
  )
}

/** @param {string} root @param {number} count */
function writeBaseline(root, count) {
  writeFileSync(
    path.join(root, 'config/finite-flow-ratchet-baseline.json'),
    `${JSON.stringify(
      {
        $comment: 'test finite-flow baseline',
        version: 1,
        scope: {
          directories: ['src/lib'],
          rule: 'codebase-rules/no-isfinite-number-coercion',
        },
        total: count,
        fileCount: 1,
        flows: [
          {
            file: 'src/lib/example.js',
            sourceAnchor: 'const parsed = Number(value)',
            guardAnchor: 'Number.isFinite(parsed)',
            count,
          },
        ],
      },
      null,
      2
    )}\n`
  )
}

/** @param {string} root @param {string} message */
function commitAll(root, message) {
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', message])
  return git(root, ['rev-parse', 'HEAD'])
}

describe('finite-flow ratchet CLI', () => {
  it('is wired exactly once into static verification', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'))
    expect(pkg.scripts['check:finite-flow-ratchet']).toBe(
      'node scripts/check-finite-flow-ratchet.mjs'
    )
    const steps = pkg.scripts['verify:local:static'].split('&&').map((step) => step.trim())
    expect(steps.filter((step) => step === 'npm run check:finite-flow-ratchet')).toHaveLength(1)
  })

  it('rejects a PR that adds a finite flow together with its matching baseline entry', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'finite-flow-ratchet-growth-'))
    try {
      initializeRepository(root)
      writeSourceFixture(root, 1)
      writeBaseline(root, 1)
      const baseSha = commitAll(root, 'base finite-flow debt')

      git(root, ['switch', '-q', '-c', 'feature'])
      writeSourceFixture(root, 2)
      writeBaseline(root, 2)
      commitAll(root, 'add source flow and matching baseline entry')

      const result = spawnSync(process.execPath, [SCRIPT, '--base', baseSha], {
        cwd: root,
        encoding: 'utf8',
      })

      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
      expect(result.stderr).toContain('NON-GROWTH FAIL')
      expect(result.stderr).toContain('const parsed = Number(value)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('rejects bootstrap baseline growth when the PR base has source debt but no baseline file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'finite-flow-ratchet-bootstrap-growth-'))
    try {
      initializeRepository(root)
      writeSourceFixture(root, 1)
      const baseSha = commitAll(root, 'base source debt without a ratchet baseline')

      git(root, ['switch', '-q', '-c', 'feature'])
      writeSourceFixture(root, 2)
      writeBaseline(root, 2)
      commitAll(root, 'bootstrap baseline while adding a new source flow')

      const result = spawnSync(process.execPath, [SCRIPT, '--base', baseSha], {
        cwd: root,
        encoding: 'utf8',
      })

      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
      expect(result.stdout).toContain('bootstrap: baseline absent')
      expect(result.stderr).toContain('NON-GROWTH FAIL')
      expect(result.stderr).toContain('const parsed = Number(value)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('rejects a new finite flow hidden by an eslint-disable suppression', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'finite-flow-ratchet-suppressed-growth-'))
    try {
      initializeRepository(root)
      writeSourceFixture(root, 1)
      writeBaseline(root, 1)
      const baseSha = commitAll(root, 'base finite-flow debt')

      git(root, ['switch', '-q', '-c', 'feature'])
      writeAddedFlow(root, 'src/lib/suppressed.js', { suppressed: true })
      commitAll(root, 'hide a new source flow behind eslint-disable')

      const result = spawnSync(process.execPath, [SCRIPT, '--base', baseSha], {
        cwd: root,
        encoding: 'utf8',
      })

      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
      expect(result.stderr).toContain('NEW or changed finite flow')
      expect(result.stderr).toContain('src/lib/suppressed.js')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)

  it('rejects new finite flows in stores, src root files, and api', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'finite-flow-ratchet-expanded-scope-'))
    try {
      initializeRepository(root)
      writeSourceFixture(root, 1)
      writeBaseline(root, 1)
      const baseSha = commitAll(root, 'base finite-flow debt')

      git(root, ['switch', '-q', '-c', 'feature'])
      writeAddedFlow(root, 'src/stores/example.js')
      writeAddedFlow(root, 'src/root-example.js')
      writeAddedFlow(root, 'api/example.js')
      commitAll(root, 'add finite flows outside the old scan scope')

      const result = spawnSync(process.execPath, [SCRIPT, '--base', baseSha], {
        cwd: root,
        encoding: 'utf8',
      })

      expect(result.status, `${result.stdout}\n${result.stderr}`).not.toBe(0)
      expect(result.stderr).toContain('NEW or changed finite flow')
      expect(result.stderr).toContain('src/stores/example.js')
      expect(result.stderr).toContain('src/root-example.js')
      expect(result.stderr).toContain('api/example.js')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30000)
})

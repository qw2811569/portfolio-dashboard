// @ts-check
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { legacyMergeToolsRoot } from './helpers/legacy-merge-tools.mjs'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const invoke = (args) => {
  const root = legacyMergeToolsRoot()
  roots.push(root)
  return spawnSync(process.execPath, [join(root, 'scripts/lib/merge-reverify.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  })
}
function input(text) {
  const root = mkdtempSync(join(tmpdir(), 'reverify-cli-'))
  roots.push(root)
  const path = join(root, 'input.json')
  writeFileSync(path, text)
  return path
}
describe('trusted replacement CLI refuses before preparation', () => {
  it.each([{ args: [] }, { args: ['--unknown'] }])('rejects invalid usage $args', ({ args }) => {
    const r = invoke(args)
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toContain('[merge-reverify] REFUSED:')
  })
  it('rejects duplicate input identity keys instead of choosing one', () => {
    const r = invoke([
      '--input',
      input('{"repo":"other/repo","repo":"qw2811569/portfolio-dashboard"}'),
    ])
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toMatch(/repo.*重複/)
  })
  it('rejects a foreign repository without any GitHub mutation', () => {
    const r = invoke([
      '--input',
      input(
        JSON.stringify({
          repo: 'other/repo',
          pr: 1,
          head: 'a'.repeat(40),
          main: 'b'.repeat(40),
          bodyDigest: 'c'.repeat(64),
        })
      ),
    ])
    expect(r.status, r.stderr).toBe(1)
    expect(JSON.parse(r.stdout)).toMatchObject({
      status: 'blocked',
      ok: false,
      reviewInherited: false,
      ciInherited: false,
    })
  })
})

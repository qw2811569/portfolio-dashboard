// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkDiskWiring,
  shellLines,
  ENTRY_CONTRACTS,
  EXCEPTIONS,
} from '../../scripts/check-launcher-disk-wiring.mjs'

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url))
const checker = resolve(sourceRoot, 'scripts/check-launcher-disk-wiring.mjs')
const roots = []
const cleanEnv = { ...process.env }
for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete cleanEnv[name]
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'disk-wiring-'))
  roots.push(root)
  execFileSync('git', ['init', '-q'], { cwd: root, env: cleanEnv })
  for (const file of new Set([
    'scripts/launch-preflight.sh',
    ...Object.keys(ENTRY_CONTRACTS),
    ...Object.keys(EXCEPTIONS),
  ])) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    copyFileSync(join(sourceRoot, file), join(root, file))
  }
  execFileSync('git', ['add', 'scripts/'], { cwd: root, env: cleanEnv })
  return root
}
function put(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
  execFileSync('git', ['add', '--', file], { cwd: root, env: cleanEnv })
}
function edit(root, file, transform) {
  writeFileSync(join(root, file), transform(readFileSync(join(root, file), 'utf8')))
}
function cli(root, args = []) {
  return spawnSync(process.execPath, [checker, ...args], {
    cwd: root,
    env: cleanEnv,
    encoding: 'utf8',
  })
}
const duplicate = `other_disk_gate() {
  remaining=$(df -Pk "$PWD" | awk 'NR==2 {print $4}')
  [ "$remaining" -ge 10485760 ] || exit 1
}
`
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('launcher disk wiring private tracked fixtures', () => {
  it('real CLI defaults to cwd and supports --root from another cwd', () => {
    const root = fixture()
    const result = cli(root)
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).entries).toHaveLength(8)
    const explicit = cli(tmpdir(), ['--root', root])
    expect(explicit.status, explicit.stderr).toBe(0)
    expect(JSON.parse(explicit.stdout)).toEqual(JSON.parse(result.stdout))
  })
  it('新增未接線的入口：CLI 必須拒絕', () => {
    const root = fixture()
    put(root, 'scripts/launch-new.sh', '#!/bin/bash\ncodex exec "$@"\n')
    const result = cli(root)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('B2 undeclared dispatch entry: scripts/launch-new.sh')
  })
  it.each(['scripts/provider-helper.sh', 'scripts/lib/provider-helper.sh'])(
    'content-derived entry outside launch-* is rejected: %s',
    (file) => {
      const root = fixture()
      put(root, file, 'source "$ROOT/scripts/lib/compose-agent-brief.sh"\n')
      expect(checkDiskWiring(root).problems).toContain(`B2 undeclared dispatch entry: ${file}`)
    }
  )
  it.each(['codex exec "$@"', 'claude --print "$@"', 'gemini -m model "$@"'])(
    'direct provider entry is discovered: %s',
    (command) => {
      const root = fixture()
      put(root, 'scripts/new-provider.sh', command + '\n')
      expect(checkDiskWiring(root).problems).toContain(
        'B2 undeclared dispatch entry: scripts/new-provider.sh'
      )
    }
  )
  it('第二份閘：跨檔重新命名仍須拒絕', () => {
    const root = fixture()
    put(root, 'scripts/another-gate.sh', duplicate)
    expect(checkDiskWiring(root).problems.some((p) => p.startsWith('B1'))).toBe(true)
  })
  it.each(['df', '"df"', "'df'", '/bin/df', '"/bin/df"'])(
    'direct measurement spelling is rejected outside canonical: %s',
    (command) => {
      const root = fixture()
      put(root, 'scripts/alternate-gate.sh', duplicate.replace('$(df ', '$(' + command + ' '))
      expect(checkDiskWiring(root).problems.some((p) => p.startsWith('B1'))).toBe(true)
    }
  )
  it('unclosed or unsupported heredoc never silently hides the remaining source', () => {
    expect(() => shellLines('cat <<MISSING\n' + duplicate)).toThrow('heredoc')
  })
  it('a quoted heredoc marker does not hide subsequent executable code', () => {
    const root = fixture()
    put(root, 'scripts/quoted-marker.sh', 'grep "<<EOF" input\n' + duplicate)
    expect(checkDiskWiring(root).problems.some((p) => p.startsWith('B1'))).toBe(true)
  })
  it('canonical file is counted, including a renamed second implementation', () => {
    const root = fixture()
    edit(root, 'scripts/launch-preflight.sh', (s) => s + duplicate)
    expect(checkDiskWiring(root).problems).toContain(
      'B1 expected one disk measurement/definition; got 2/1'
    )
  })
  it('duplicate canonical definition without a second df is rejected', () => {
    const root = fixture()
    put(root, 'scripts/redefine.sh', 'launch_preflight_require_disk() {\n  return 0\n}\n')
    expect(checkDiskWiring(root).problems.some((p) => p.startsWith('B1'))).toBe(true)
  })
  it('test shell bodies remain subject to duplicate detection', () => {
    const root = fixture()
    put(root, 'scripts/disk.test.sh', duplicate)
    expect(checkDiskWiring(root).problems.some((p) => p.startsWith('B1'))).toBe(true)
  })
  it('comments and heredoc fixtures are data, not providers or disk measurements', () => {
    const root = fixture()
    put(
      root,
      'scripts/notes.sh',
      "# codex exec\n# df -Pk\ncat <<'EOF'\ncodex exec\n" + duplicate + 'EOF\n'
    )
    expect(checkDiskWiring(root).problems).toEqual([])
  })
  it('unknown launch-*.test.sh must be registered with the smoke owner', () => {
    const root = fixture()
    put(root, 'scripts/launch-unregistered.test.sh', 'true\n')
    expect(checkDiskWiring(root).problems).toContain(
      'B2 unregistered launcher smoke test: scripts/launch-unregistered.test.sh'
    )
  })
  it.each(['( GATE || exit 1 )', 'GATE &', 'GATE || true', 'GATE; true', '# GATE', 'true'])(
    'removed or weakened gate fails: %s',
    (replacement) => {
      const root = fixture()
      const file = 'scripts/launch-codex.sh'
      const gate = ENTRY_CONTRACTS[file].gate
      edit(root, file, (s) => s.replace(gate, replacement.replace('GATE', gate)))
      expect(checkDiskWiring(root).problems).toContain(`B2 gate/prelude contract mismatch: ${file}`)
    }
  )
  it('prelude is exact, including undeclared effects and source order', () => {
    const root = fixture()
    const file = 'scripts/launch-codex.sh'
    edit(root, file, (s) =>
      s.replace('REMOTE_DEFAULT=', 'touch /tmp/never-executed\nREMOTE_DEFAULT=')
    )
    expect(checkDiskWiring(root).problems).toContain(`B2 gate/prelude contract mismatch: ${file}`)
  })
  it('named Python exception cannot silently grow', () => {
    const root = fixture()
    edit(root, 'scripts/launcher-deny-read.py', (s) => s + '\n# changed\n')
    expect(checkDiskWiring(root).problems).toContain(
      'B2 exception scope changed: scripts/launcher-deny-read.py'
    )
  })
  it('拿掉低門檻警告：B3 必須拒絕', () => {
    const root = fixture()
    edit(root, 'scripts/launch-preflight.sh', (s) =>
      s.replace(/^.*printf 'launch-preflight WARNING lowered-disk-threshold:.*\n/m, '')
    )
    expect(checkDiskWiring(root).problems).toContain('B3 missing lowered-threshold warning')
  })
  it('only tracked files participate', () => {
    const root = fixture()
    writeFileSync(join(root, 'scripts/launch-untracked.sh'), 'codex exec\n')
    expect(checkDiskWiring(root).problems).toEqual([])
  })
})

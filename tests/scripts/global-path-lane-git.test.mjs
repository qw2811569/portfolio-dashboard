// @vitest-environment node
// @ts-check
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { LaneStore, laneHash } from '../../scripts/lib/global-path-lane.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function largeRepository() {
  const root = mkdtempSync(join(tmpdir(), 'lane-large-git-'))
  roots.push(root)
  const git = (args, options = {}) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000, ...options })
  const checked = (args, options = {}) => {
    const result = git(args, options)
    expect(result.status, result.stderr || result.error?.message).toBe(0)
    return result.stdout.trim()
  }
  checked(['init', '--initial-branch=main', '--object-format=sha1'])
  checked(['config', 'user.name', 'Lane witness'])
  checked(['config', 'user.email', 'lane@example.invalid'])
  checked(['config', 'commit.gpgsign', 'false'])
  // One import builds a real packed graph without thousands of Git processes or working files.
  const commands = [
    'commit refs/heads/main\ncommitter Lane witness <lane@example.invalid> now\ndata 4\nbase\n',
  ]
  for (let i = 0; i < 10000; i++) {
    const content = `blob-${i}`
    commands.push(
      `M 100644 inline objects/${String(i).padStart(5, '0')}-${'x'.repeat(80)}\ndata ${Buffer.byteLength(content)}\n${content}\n`
    )
  }
  commands.push('\ndone\n')
  checked(['fast-import', '--quiet', '--date-format=now'], { input: commands.join('') })
  const base = checked(['rev-parse', 'main'])
  const tree = checked(['rev-parse', 'main^{tree}'])
  const commit = (parent, message) => checked(['commit-tree', tree, '-p', parent, '-m', message])
  const main = commit(base, 'main')
  const held = commit(main, 'held')
  const independent = commit(main, 'independent')
  const dependent = commit(held, 'dependent')
  const graphArgs = ['rev-list', '--objects', '--missing=error', main, independent]
  // This measurement intentionally captures stdout; the admission helper must not do so.
  const listing = git(graphArgs, { maxBuffer: 4 * 1024 * 1024 })
  expect(listing.status, listing.stderr).toBe(0)
  const bytes = Buffer.byteLength(listing.stdout)
  expect(bytes).toBeGreaterThan(1024 * 1024)
  const store = new LaneStore({
    path: join(root, 'lane/state.json'),
    now: () => 1_000_000,
    safety: () => ({ release() {} }),
  })
  store.init()
  store.yield({ pr: 1, head: held, bodyDigest: laneHash('held') }, 'held')
  const objectPath = (sha) => join(root, '.git/objects', sha.slice(0, 2), sha.slice(2))
  const admit = (head = independent) =>
    spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {LaneStore,admitLane} from ${JSON.stringify(new URL('../../scripts/lib/global-path-lane.mjs', import.meta.url).href)};
const store=new LaneStore({path:${JSON.stringify(store.path)},now:()=>1000000,safety:()=>({release(){}})});
try {admitLane(${JSON.stringify({ pr: 2, head, main })},store).assertLive();console.log('admitted')}
catch(e){console.error(e.message);process.exit(e.code||1)}`,
      ],
      { cwd: root, encoding: 'utf8', timeout: 15000 }
    )
  return { git, store, main, held, independent, dependent, graphArgs, objectPath, admit, bytes }
}

describe('admitLane default Git helper with more than 1 MiB of object output', () => {
  it('proves a pruned held head absent without buffering the healthy candidate graph', () => {
    const f = largeRepository()
    rmSync(f.objectPath(f.held))
    const before = readFileSync(f.store.path)
    const ancestor = f.git(['merge-base', '--is-ancestor', f.held, f.main])
    expect(ancestor.status).toBe(128)
    const absent = f.git(['cat-file', '--batch-check'], { input: `${f.held}^{commit}\n` })
    expect(absent.status).toBe(0)
    expect(absent.stdout.trim()).toBe(`${f.held}^{commit} missing`)
    const missingTip = f.git(['rev-list', '--objects', '--missing=error', f.main, f.held])
    expect(missingTip.status).toBe(128)
    const buffered = f.git(f.graphArgs)
    expect(buffered.status).toBeNull()
    expect(buffered.error?.code).toBe('ENOBUFS')
    const start = performance.now()
    const graph = f.git(f.graphArgs, { stdio: ['ignore', 'ignore', 'pipe'] })
    expect(graph.status, graph.stderr).toBe(0)
    const elapsedMs = Math.round(performance.now() - start)
    const result = f.admit()
    console.info({
      case: 'proven absent',
      bytes: f.bytes,
      missingTip: missingTip.status,
      bufferedStatus: buffered.status,
      bufferedError: buffered.error?.code,
      graph: graph.status,
      elapsedMs,
      admission: result.status,
    })
    expect(result.status, result.stderr || result.error?.message).toBe(0)
    expect(result.stdout.trim()).toBe('admitted')
    expect(readFileSync(f.store.path)).toEqual(before)
  }, 30000)

  it('still rejects a candidate containing a present held head', () => {
    const f = largeRepository()
    const before = readFileSync(f.store.path)
    expect(f.git(['cat-file', '-e', `${f.held}^{commit}`]).status).toBe(0)
    expect(f.admit().status).toBe(0)
    const result = f.admit(f.dependent)
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('candidate contains held source #1')
    expect(readFileSync(f.store.path)).toEqual(before)
  }, 30000)

  it.each(['missing', 'present'])(
    'fails closed on a corrupt reachable object even when the held head is %s',
    (heldState) => {
      const f = largeRepository()
      if (heldState === 'missing') rmSync(f.objectPath(f.held))
      // Loose Git objects are read-only; replace this private fixture's object to corrupt it.
      rmSync(f.objectPath(f.main))
      writeFileSync(f.objectPath(f.main), 'corrupt object')
      const before = readFileSync(f.store.path)
      const absent = f.git(['cat-file', '--batch-check'], { input: `${f.held}^{commit}\n` })
      expect(absent.status).toBe(0)
      expect(absent.stdout.includes(' missing')).toBe(heldState === 'missing')
      const graph = f.git(f.graphArgs, { stdio: ['ignore', 'ignore', 'pipe'] })
      expect(graph.status).toBe(128)
      expect(graph.stderr).toMatch(/corrupt|inflate/)
      const result = f.admit()
      console.info({
        case: `corrupt graph, held ${heldState}`,
        bytes: f.bytes,
        graph: graph.status,
        admission: result.status,
      })
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('lane ancestry unreadable')
      expect(readFileSync(f.store.path)).toEqual(before)
    },
    30000
  )
})

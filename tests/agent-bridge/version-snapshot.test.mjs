// @ts-check
/**
 * Tests for the pure version-snapshot helpers (audit item #3).
 *
 * Live `/api/version` route wiring is exercised by integration tests
 * in production. Here we lock the pure helpers so drift detection has
 * deterministic shape.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  readGitSha,
  readPackedRef,
  hashFile,
  readMtimeIso,
  buildVersionSnapshot,
} from '../../agent-bridge-standalone/lib/version-snapshot.mjs'

describe('readGitSha', () => {
  let tmpRoot
  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(tmpdir(), 'version-snapshot-'))
  })
  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('returns "unknown" when .git is absent', () => {
    expect(readGitSha(tmpRoot)).toBe('unknown')
  })

  it('resolves a symbolic ref HEAD to its target SHA (first 12 chars)', async () => {
    await mkdir(path.join(tmpRoot, '.git', 'refs', 'heads'), { recursive: true })
    await writeFile(path.join(tmpRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(
      path.join(tmpRoot, '.git', 'refs', 'heads', 'main'),
      'abcdef0123456789abcdef0123456789abcdef01\n'
    )
    expect(readGitSha(tmpRoot)).toBe('abcdef012345')
  })

  it('returns the SHA directly when HEAD is detached', async () => {
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(
      path.join(tmpRoot, '.git', 'HEAD'),
      'fedcba9876543210fedcba9876543210fedcba98\n'
    )
    expect(readGitSha(tmpRoot)).toBe('fedcba987654')
  })

  it('returns "unknown" when ref file is missing (broken HEAD)', async () => {
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(path.join(tmpRoot, '.git', 'HEAD'), 'ref: refs/heads/dangling\n')
    expect(readGitSha(tmpRoot)).toBe('unknown')
  })

  it('R2 (Codex A1): falls back to .git/packed-refs when loose ref is absent', async () => {
    // Real-world: `git gc` / `git pack-refs --all` packs loose refs.
    // HEAD points at refs/heads/main but the loose file is gone.
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(path.join(tmpRoot, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await writeFile(
      path.join(tmpRoot, '.git', 'packed-refs'),
      [
        '# pack-refs with: peeled fully-peeled sorted',
        'abc123def456abc123def456abc123def456abcd refs/heads/main',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/heads/other',
        '^ffffffffffffffffffffffffffffffffffffffff', // peeled tag line, must skip
      ].join('\n')
    )
    expect(readGitSha(tmpRoot)).toBe('abc123def456')
  })

  it('R2: readPackedRef finds named ref directly', async () => {
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(
      path.join(tmpRoot, '.git', 'packed-refs'),
      '# header\n111222333444555666777888999000aaabbbcccd refs/heads/feature-x\n'
    )
    expect(readPackedRef(path.join(tmpRoot, '.git'), 'refs/heads/feature-x')).toBe('111222333444')
  })

  it('R2: readPackedRef returns "unknown" for missing ref name', async () => {
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(path.join(tmpRoot, '.git', 'packed-refs'), '# header\n')
    expect(readPackedRef(path.join(tmpRoot, '.git'), 'refs/heads/main')).toBe('unknown')
  })

  it('R2: readPackedRef ignores comment / blank / peeled lines', async () => {
    await mkdir(path.join(tmpRoot, '.git'), { recursive: true })
    await writeFile(
      path.join(tmpRoot, '.git', 'packed-refs'),
      [
        '# pack-refs with: peeled',
        '', // blank
        '^deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', // peeled tag
        'cafebabe1234cafebabe1234cafebabe12345678 refs/heads/main',
      ].join('\n')
    )
    expect(readPackedRef(path.join(tmpRoot, '.git'), 'refs/heads/main')).toBe('cafebabe1234')
  })
})

describe('hashFile', () => {
  let tmpRoot
  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(tmpdir(), 'version-snapshot-hash-'))
  })
  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('returns "missing" for nonexistent files', () => {
    expect(hashFile(path.join(tmpRoot, 'nope.html'))).toBe('missing')
  })

  it('returns first 12 chars of sha256 for a real file', async () => {
    const file = path.join(tmpRoot, 'hello.txt')
    await writeFile(file, 'hello world')
    // sha256(hello world) = b94d27b9934d3e08...
    expect(hashFile(file)).toBe('b94d27b9934d')
  })

  it('different content → different hash', async () => {
    const a = path.join(tmpRoot, 'a.txt')
    const b = path.join(tmpRoot, 'b.txt')
    await writeFile(a, 'content A')
    await writeFile(b, 'content B')
    expect(hashFile(a)).not.toBe(hashFile(b))
  })
})

describe('readMtimeIso', () => {
  let tmpRoot
  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(tmpdir(), 'version-snapshot-mtime-'))
  })
  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('returns null for missing files', () => {
    expect(readMtimeIso(path.join(tmpRoot, 'nope.txt'))).toBeNull()
  })

  it('returns ISO timestamp for an existing file', async () => {
    const file = path.join(tmpRoot, 'present.txt')
    await writeFile(file, 'x')
    const iso = readMtimeIso(file)
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
  })
})

describe('buildVersionSnapshot', () => {
  let tmpRoot
  beforeEach(async () => {
    tmpRoot = await mkdtemp(path.join(tmpdir(), 'version-snapshot-int-'))
  })
  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('returns the documented shape with stable types', async () => {
    const serverFile = path.join(tmpRoot, 'server.mjs')
    const dashboardFile = path.join(tmpRoot, 'index.html')
    await writeFile(serverFile, '// server')
    await writeFile(dashboardFile, '<html></html>')
    const startedAt = new Date('2026-06-01T10:00:00Z')

    const snap = buildVersionSnapshot({
      repoRoot: tmpRoot,
      serverFile,
      dashboardFile,
      processStartedAt: startedAt,
      nodeVersion: 'v20.20.2',
    })

    expect(snap.gitSha).toBe('unknown') // tmp dir has no .git
    expect(snap.serverMtime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(snap.dashboardSha).toMatch(/^[a-f0-9]{12}$/)
    expect(snap.dashboardMtime).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(snap.workspaceRoot).toBe(tmpRoot)
    expect(snap.nodeVersion).toBe('v20.20.2')
    expect(snap.processStartedAt).toBe('2026-06-01T10:00:00.000Z')
    expect(snap.snapshotAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('dashboardSha = "missing" when dashboard file absent', async () => {
    const serverFile = path.join(tmpRoot, 'server.mjs')
    await writeFile(serverFile, '// x')
    const snap = buildVersionSnapshot({
      repoRoot: tmpRoot,
      serverFile,
      dashboardFile: path.join(tmpRoot, 'missing.html'),
      processStartedAt: new Date(),
    })
    expect(snap.dashboardSha).toBe('missing')
    expect(snap.dashboardMtime).toBeNull()
  })
})

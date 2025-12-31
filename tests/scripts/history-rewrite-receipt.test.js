// @ts-check
/**
 * History-rewrite receipt runner (D10 retro of PR #1130; Codex R1 / R3 / R5 on #1131): a temp repo
 * with A → B(mixed) → C → D; B is split into B1 + B2 and C, D replayed on top. The manifest is
 * taken at the pre-rewrite head and its digest is the external anchor (posted before rewriting);
 * verify derives the new boundary from the recorded tail count, requires the posted digest, and
 * re-resolves the recorded old tail trees. PASS on the faithful split; FAIL — naming the reason — on
 * no backup, wrong backup, head/head (empty tail), a changed tree, a squashed tail, a moved change, a
 * manifest that is not the posted one (tampered tail, different declaration), a missing digest.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { MANIFEST_SCHEMA, manifestDigest, snapshotManifest, verifyRewrite } from '../../scripts/history-rewrite-receipt.mjs'

const SCRIPT = path.join(process.cwd(), 'scripts/history-rewrite-receipt.mjs')
let repo = ''
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', GIT_AUTHOR_DATE: '2026-09-11T00:00:00Z', GIT_COMMITTER_DATE: '2026-09-11T00:00:00Z' }
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env }).trim()
const commitFiles = (message, files) => {
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(repo, name), body)
  git('add', '-A')
  git('commit', '-q', '-m', message)
  return git('rev-parse', 'HEAD')
}
/** rebuild `commits` on top of `parent` with the SAME trees but different author / message / date: a metadata-only rewrite */
const rebuildWithOtherMetadata = (commits, parent) => {
  let tip = parent
  for (const commit of commits) tip = execFileSync('git', ['commit-tree', `${commit}^{tree}`, '-p', tip, '-m', `rewritten ${commit.slice(0, 7)}`], { cwd: repo, encoding: 'utf8', env: { ...env, GIT_AUTHOR_NAME: 'Someone Else', GIT_AUTHOR_EMAIL: 'else@example.com', GIT_AUTHOR_DATE: '2030-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2030-01-01T00:00:00Z' } }).trim()
  return tip
}
const cli = (...args) => execFileSync('node', [SCRIPT, ...args, '--cwd', repo], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })
/** the CLI in a FRESH child process whose environment already carries `extraEnv` at startup (an inherited variable, not one set after the module loaded) */
const cliWithEnv = (extraEnv, ...args) => execFileSync('node', [SCRIPT, ...args, '--cwd', repo], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...extraEnv } })
/**
 * the CLI's verdict from a fresh child process whose environment already carries `extraEnv`: exit status,
 * signal and the LAST non-empty output line (the runner prints `PASS` or `FAIL <reason>` last, then exits)
 */
const cliVerdict = (extraEnv, ...args) => {
  const result = spawnSync('node', [SCRIPT, ...args, '--cwd', repo], { encoding: 'utf8', env: { ...env, ...extraEnv } })
  const lines = `${result.stdout || ''}\n${result.stderr || ''}`.split('\n').map((line) => line.trim()).filter(Boolean)
  return { status: result.status, signal: result.signal, last: lines[lines.length - 1] || '' }
}
/** a FAIL verdict: exit 1, no signal, and the last line is exactly `FAIL <reason>` matching the pattern */
const expectCliFail = (extraEnv, pattern, ...args) => {
  const verdict = cliVerdict(extraEnv, ...args)
  expect(verdict.signal).toBeNull()
  expect(verdict.status).toBe(1)
  expect(verdict.last).toMatch(/^FAIL /u)
  expect(verdict.last).toMatch(pattern)
  return verdict
}
/** a PASS verdict: exit 0 and the last line is exactly `PASS` */
const expectCliPass = (extraEnv, ...args) => {
  const verdict = cliVerdict(extraEnv, ...args)
  expect(verdict.signal).toBeNull()
  expect(verdict.status).toBe(0)
  expect(verdict.last).toBe('PASS')
  return verdict
}

/** A → B(mixed: x + y) → C → D on `main`; the backup ref points at D */
function seed() {
  git('init', '-q', '-b', 'main')
  const a = commitFiles('A', { base: 'base\n' })
  const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
  const c = commitFiles('C', { x: 'x2\n' })
  const d = commitFiles('D', { z: 'z1\n' })
  git('update-ref', 'refs/rebase-backup/t', d)
  return { a, b, c, d }
}

/** split B into B1 (x) + B2 (y) and replay C, D; returns the new shas */
function splitB({ a, b }) {
  git('checkout', '-q', '--detach', a)
  git('checkout', b, '--', 'x')
  git('commit', '-q', '-m', 'B1 x')
  const b1 = git('rev-parse', 'HEAD')
  git('checkout', b, '--', 'y')
  git('commit', '-q', '-m', 'B2 y')
  const b2 = git('rev-parse', 'HEAD')
  git('rebase', '-q', '--onto', b2, b, 'main')
  return { b1, b2, head: git('rev-parse', 'HEAD') }
}

const snapshot = (old, extra = {}) => snapshotManifest({ cwd: repo, rangeStart: old.a, rangeEnd: old.b, backup: 'refs/rebase-backup/t', ...extra })

describe('scripts/history-rewrite-receipt.mjs', () => {
  beforeEach(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), 'history-receipt-'))
  })
  afterEach(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('PASSes a faithful split: manifest before, derived boundary after, same tree, same range-end tree, C and D keep their trees in order', () => {
    const old = seed()
    const manifest = snapshot(old)
    expect(manifest).toMatchObject({ schema: MANIFEST_SCHEMA, before: { commit: old.d }, backup: { commit: old.d }, rangeStart: { commit: old.a }, rangeEnd: { commit: old.b } })
    expect(manifest.tail.map((entry) => entry.commit)).toEqual([old.c, old.d])
    const fresh = splitB(old)
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: fresh.head })
    expect(result.reason).toBeNull()
    expect(result.ok).toBe(true)
    expect(result.lines.find((line) => line.startsWith('new-boundary'))).toBe(`new-boundary\t${fresh.head}~2\t${fresh.b2}\t${git('rev-parse', `${old.b}^{tree}`)}`)
    expect(result.lines.filter((line) => line.startsWith('tree ok'))).toHaveLength(2)
    // the CLI round-trips the manifest through a file
    const out = path.join(repo, 'manifest.json')
    writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`)
    expect(cli('verify', '--manifest', out, '--after', fresh.head, '--expect-digest', manifestDigest(manifest)).trim().split('\n').pop()).toBe('PASS')
  })

  it('snapshot: the backup ref is REQUIRED and must resolve to before (the Round 27 mistake), the range end must be an ancestor of before', () => {
    const old = seed()
    expect(() => cli('snapshot', '--range-start', old.a, '--range-end', old.b, '--out', path.join(repo, 'm.json'))).toThrow(/--backup is required for snapshot/u)
    expect(() => cli('snapshot', '--range-end', old.b, '--backup', 'refs/rebase-backup/t', '--out', path.join(repo, 'm.json'))).toThrow(/--range-start is required for snapshot/u)
    expect(() => cli('snapshot', '--before', old.d, '--range-start', old.a, '--range-end', old.b, '--backup', 'refs/rebase-backup/t', '--out', path.join(repo, 'm.json'))).toThrow(/--before is not an argument: the snapshot is taken at the current HEAD/u)
    expect(() => snapshot(old, { rangeStart: old.b })).toThrow(/is not a proper ancestor of range end/u)
    expect(() => snapshot(old, { rangeStart: old.c })).toThrow(/is not a proper ancestor of range end/u)
    git('update-ref', 'refs/rebase-backup/t', old.c)
    expect(() => snapshot(old)).toThrow(/^HEAD [0-9a-f]{40} is not the backup refs\/rebase-backup\/t \([0-9a-f]{40}\): a snapshot is taken at the pre-rewrite head, before rewriting$/u)
    git('update-ref', 'refs/rebase-backup/t', old.d)
    git('checkout', '-q', '-b', 'side', old.a)
    const stray = commitFiles('stray', { s: 's\n' })
    git('checkout', '-q', 'main')
    expect(() => snapshot(old, { rangeEnd: stray })).toThrow(/is not an ancestor of before/u)
  })

  it('Codex R3/R5: HEAD == backup is a footgun guard, not a temporal proof — the rewritten checkout cannot snapshot, but a worktree at the backup still can; the posted DIGEST is what anchors time', () => {
    const old = seed()
    const posted = manifestDigest(snapshot(old)) // posted before the rewrite
    const fresh = splitB(old)
    expect(git('rev-parse', 'HEAD')).toBe(fresh.head)
    expect(() => snapshot(old)).toThrow(/^HEAD [0-9a-f]{40} is not the backup refs\/rebase-backup\/t \([0-9a-f]{40}\): a snapshot is taken at the pre-rewrite head, before rewriting$/u)
    // a post-hoc snapshot from a worktree at the backup ref IS possible (git has no clock) …
    const wt = path.join(repo, 'wt-old')
    git('worktree', 'add', '-q', '--detach', wt, 'refs/rebase-backup/t')
    const postHoc = snapshotManifest({ cwd: wt, rangeStart: old.a, rangeEnd: old.b, backup: 'refs/rebase-backup/t' })
    // … and with the SAME facts it hashes to the posted digest: it is the same claim, harmless
    expect(manifestDigest(postHoc)).toBe(posted)
    // a post-hoc snapshot with a DIFFERENT declaration (range end one commit late) is not the posted claim
    const late = snapshotManifest({ cwd: wt, rangeStart: old.a, rangeEnd: old.c, backup: 'refs/rebase-backup/t' })
    expect(manifestDigest(late)).not.toBe(posted)
    const result = verifyRewrite({ cwd: repo, manifest: late, expectDigest: posted, after: fresh.head })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^manifest digest [0-9a-f]{64} != expected [0-9a-f]{64} \(the manifest is not the one posted before the rewrite\)$/u)
    // and a manifest taken at the new head cannot certify the rewrite either: after == before is refused
    git('update-ref', 'refs/rebase-backup/t2', fresh.head)
    const manifest = snapshotManifest({ cwd: repo, rangeStart: old.a, rangeEnd: fresh.b2, backup: 'refs/rebase-backup/t2' })
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: fresh.head }).reason).toBe(`after ${fresh.head} is the pre-rewrite head itself: nothing was rewritten`)
  })

  it('Codex R5 / R19: editing tail[].tree after the rewrite FAILs twice over — the recorded old commit no longer has the recorded tree, and the digest is not the posted one', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    // reorder the tail so the honest verify fails, then "fix" the manifest by copying the new trees in
    git('reset', '-q', '--hard', fresh.b2)
    commitFiles("D' first", { z: 'z1\n' })
    commitFiles("C' second", { x: 'x2\n' })
    const newTail = git('rev-list', '--reverse', `${fresh.b2}..HEAD`).split('\n')
    const tampered = { ...manifest, tail: manifest.tail.map((entry, index) => ({ ...entry, tree: git('rev-parse', `${newTail[index]}^{tree}`) })) }
    expect(tampered.tail.map((entry) => entry.commit)).toEqual(manifest.tail.map((entry) => entry.commit)) // recorded old commits untouched
    const withOwnDigest = verifyRewrite({ cwd: repo, manifest: tampered, expectDigest: manifestDigest(tampered), after: git('rev-parse', 'HEAD') })
    expect(withOwnDigest.ok).toBe(false)
    expect(withOwnDigest.reason).toMatch(/^recorded tree at tail position 1 \([0-9a-f]{40}\) is not the tree of [0-9a-f]{40} \([0-9a-f]{40}\)$/u)
    const withPosted = verifyRewrite({ cwd: repo, manifest: tampered, expectDigest: posted, after: git('rev-parse', 'HEAD') })
    expect(withPosted.reason).toMatch(/^manifest digest .* is not the one posted before the rewrite\)$/u)
  })

  it('verify: --expect-digest is required and must be a sha256 (no digest, no verdict); snapshot prints the digest and every tail row', () => {
    const old = seed()
    const manifest = snapshot(old)
    const printed = cli('snapshot', '--range-start', old.a, '--range-end', old.b, '--backup', 'refs/rebase-backup/t', '--out', path.join(repo, 'posted.json')).trim().split('\n')
    expect(printed).toContain(`manifest-digest\t${manifestDigest(manifest)}`) // the digest is printed at snapshot time
    expect(printed.filter((line) => line.startsWith('tail '))).toEqual(manifest.tail.map((entry, index) => `tail ${index + 1}\t${entry.commit}\t${entry.tree}\tpatch-id(display) ${entry.patchId}`))
    const fresh = splitB(old)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: '', after: fresh.head }).reason).toBe('--expect-digest must be the sha256 posted at snapshot time')
    const out = path.join(repo, 'm.json')
    writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`)
    expect(() => cli('verify', '--manifest', out, '--after', fresh.head)).toThrow(/--expect-digest is required for verify/u)
  })

  it('snapshot: head/head (an empty tail) is refused unless opted in — the first runner passed it silently', () => {
    const old = seed()
    expect(() => snapshot(old, { rangeEnd: old.d })).toThrow(/the tail after the range end is empty/u)
    expect(snapshot(old, { rangeEnd: old.d, allowEmptyTail: true }).tail).toEqual([])
    // the opted-in empty tail round-trips: a metadata-only new head (same tree, other author) PASSes — the receipt
    // then certifies only the final content and the range-start ancestry, as the file header says
    const manifest = snapshot(old, { rangeEnd: old.d, allowEmptyTail: true })
    const posted = manifestDigest(manifest)
    const rewritten = rebuildWithOtherMetadata([old.d], old.c)
    expect(rewritten).not.toBe(old.d)
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rewritten })
    expect(result.ok).toBe(true)
    expect(result.lines.filter((line) => line.startsWith('tree ok'))).toHaveLength(0)
  })

  it('Codex R21: commit metadata is outside the receipt — a metadata-only rewrite of the tail (same trees, other author / message / date, new commit ids) PASSes; content-state faithful, not commit-object faithful', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    const rewritten = rebuildWithOtherMetadata([`${fresh.head}~1`, fresh.head], fresh.b2)
    const newTail = git('rev-list', '--reverse', `${fresh.b2}..${rewritten}`).split('\n')
    expect(newTail).not.toEqual(git('rev-list', '--reverse', `${fresh.b2}..${fresh.head}`).split('\n')) // every commit id changed …
    expect(git('log', '-1', '--format=%an', rewritten)).toBe('Someone Else')
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rewritten })
    expect(result.ok).toBe(true) // … the trees did not
    expect(result.lines.filter((line) => line.startsWith('tree ok'))).toHaveLength(2)
  })

  it('Codex R21: an empty commit in the tail occupies a position (same tree as its predecessor) — the same state sequence PASSes, the change moved ahead of the empty commit FAILs at position 1', () => {
    git('init', '-q', '-b', 'main')
    const a = commitFiles('A', { base: 'base\n' })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    git('commit', '-q', '--allow-empty', '-m', 'E empty')
    const e = git('rev-parse', 'HEAD')
    const c = commitFiles('C', { x: 'x2\n' })
    git('update-ref', 'refs/rebase-backup/t', c)
    const manifest = snapshot({ a, b })
    expect(manifest.tail.map((entry) => entry.tree)).toEqual([git('rev-parse', `${b}^{tree}`), git('rev-parse', `${c}^{tree}`)])
    const posted = manifestDigest(manifest)
    const same = rebuildWithOtherMetadata([e, c], b)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: same }).ok).toBe(true)
    // change first, empty second: position 1 now carries C's tree
    const swapped = rebuildWithOtherMetadata([c, c], b)
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: swapped })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^tail tree mismatch at position 1: /u)
  })

  it('Codex R23: every object id the digest covers is validated as a full id — an abbreviated or foreign value in ANY field fails closed with its own digest, and a backup commit that is another real commit is refused', () => {
    const old = seed()
    const manifest = snapshot(old)
    const fresh = splitB(old)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: fresh.head }).ok).toBe(true)
    const shortened = (oid) => oid.slice(0, 12) // git resolves this; the receipt must not
    const cases = [
      ['before.commit', (m) => { m.before.commit = shortened(m.before.commit) }],
      ['before.tree', (m) => { m.before.tree = shortened(m.before.tree) }],
      ['backup.commit', (m) => { m.backup.commit = 'not-an-object-id' }],
      ['rangeStart.commit', (m) => { m.rangeStart.commit = shortened(m.rangeStart.commit) }],
      ['rangeStart.tree', (m) => { m.rangeStart.tree = shortened(m.rangeStart.tree) }],
      ['rangeEnd.commit', (m) => { m.rangeEnd.commit = shortened(m.rangeEnd.commit) }],
      ['rangeEnd.tree', (m) => { m.rangeEnd.tree = shortened(m.rangeEnd.tree) }],
      ['tail[1].commit', (m) => { m.tail[1].commit = shortened(m.tail[1].commit) }],
      ['tail[1].tree', (m) => { m.tail[1].tree = 'f'.repeat(64) }], // the other format's length
    ]
    for (const [label, mutate] of cases) {
      const copy = JSON.parse(JSON.stringify(manifest))
      mutate(copy)
      const result = verifyRewrite({ cwd: repo, manifest: copy, expectDigest: manifestDigest(copy), after: fresh.head })
      expect(result.ok, label).toBe(false)
      expect(result.reason, label).toBe(`manifest is not a ${MANIFEST_SCHEMA} manifest`)
    }
    // the schema fact: an otherwise valid manifest carrying another schema name, with its own digest, is refused by name
    const otherSchema = JSON.parse(JSON.stringify(manifest))
    otherSchema.schema = 'history-rewrite-receipt-v3'
    expect(verifyRewrite({ cwd: repo, manifest: otherSchema, expectDigest: manifestDigest(otherSchema), after: fresh.head }).reason).toBe(`manifest is not a ${MANIFEST_SCHEMA} manifest`)
    // a full, real, same-length commit id in backup.commit that is not the before commit: refused before any ref is read
    const other = JSON.parse(JSON.stringify(manifest))
    other.backup.commit = old.c
    const result = verifyRewrite({ cwd: repo, manifest: other, expectDigest: manifestDigest(other), after: fresh.head })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^manifest backup commit [0-9a-f]{40} != before [0-9a-f]{40}/u)
    // and the live backup ref is compared against the RECORDED backup commit
    git('update-ref', 'refs/rebase-backup/t', fresh.head)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: fresh.head }).reason).toMatch(/^backup refs\/rebase-backup\/t now resolves to [0-9a-f]{40}, not before [0-9a-f]{40}$/u)
  })

  it('Codex R21: a SHA-256 repository is verified by the same runner — 64-hex object ids are admitted because they match the repository object format, and a manifest from the other format is refused', () => {
    git('init', '-q', '--object-format=sha256', '-b', 'main')
    const a = commitFiles('A', { base: 'base\n' })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    const c = commitFiles('C', { x: 'x2\n' })
    const d = commitFiles('D', { z: 'z1\n' })
    git('update-ref', 'refs/rebase-backup/t', d)
    const manifest = snapshot({ a, b })
    expect(manifest.objectFormat).toBe('sha256')
    for (const entry of manifest.tail) { expect(entry.commit).toMatch(/^[0-9a-f]{64}$/u); expect(entry.tree).toMatch(/^[0-9a-f]{64}$/u) }
    const posted = manifestDigest(manifest)
    const rewritten = rebuildWithOtherMetadata([c, d], b)
    const out = path.join(repo, 'm.json')
    writeFileSync(out, JSON.stringify(manifest))
    expectCliPass({}, 'verify', '--manifest', out, '--after', rewritten, '--expect-digest', posted)
    const sha1Shaped = { ...manifest, objectFormat: 'sha1' }
    expect(verifyRewrite({ cwd: repo, manifest: sha1Shaped, expectDigest: manifestDigest(sha1Shaped), after: rewritten }).reason).toBe('manifest object format sha1 != repository sha256')
  })

  it('verify: the boundary is derived from the recorded tail count, so "both endpoints one commit late" cannot be constructed — and a squashed tail FAILs even with an identical final tree', () => {
    const old = seed()
    const manifest = snapshot(old)
    const fresh = splitB(old)
    git('reset', '-q', '--soft', fresh.b2)
    git('commit', '-q', '-m', 'C+D squashed')
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: git('rev-parse', 'HEAD') })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^range-end tree mismatch: new boundary [0-9a-f]{40} != old range end [0-9a-f]{40}$/u) // HEAD~2 is now B1, not B2
  })

  it('Codex R9: a new boundary with the SAME tree but a different ancestry FAILs — the declared range start must still be an ancestor', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    // rebuild the whole history from an orphan root: identical trees at every step, no shared ancestor
    git('checkout', '-q', '--orphan', 'rebuilt')
    git('rm', '-rq', '--cached', '.')
    for (const name of ['base', 'x', 'y', 'z']) rmSync(path.join(repo, name), { force: true }) // start the orphan history from an empty tree
    commitFiles('A again', { base: 'base\n' })
    commitFiles('B again', { x: 'x1\n', y: 'y1\n' })
    commitFiles('C again', { x: 'x2\n' })
    commitFiles('D again', { z: 'z1\n' })
    const rebuilt = git('rev-parse', 'HEAD')
    expect(git('rev-parse', `${rebuilt}^{tree}`)).toBe(git('rev-parse', `${old.d}^{tree}`)) // same final tree
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rebuilt })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^range start [0-9a-f]{40} is not an ancestor of the new boundary [0-9a-f]{40}: history before the declared stretch changed$/u)
  })

  it('Codex R11 / R13: the manifest digest is pinned by an INDEPENDENT oracle over every verdict-relevant fact (range start included); a manifest that differs ONLY in its declared range start — another real ancestor of the boundary, every other check passing — is not the posted claim', () => {
    // P → A → B → C → D: P is a real ancestor of everything, so `rangeStart: P` is a legal, wider declaration
    git('init', '-q', '-b', 'main')
    const p = commitFiles('P prefix', { prefix: 'p\n' })
    const old = { a: commitFiles('A', { base: 'base\n' }), b: commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' }), c: commitFiles('C', { x: 'x2\n' }), d: commitFiles('D', { z: 'z1\n' }) }
    git('update-ref', 'refs/rebase-backup/t', old.d)
    const manifest = snapshot(old)
    // test-owned oracle: the frozen fact order of manifestDigest, computed here without calling it
    const facts = [manifest.schema, manifest.objectFormat, manifest.before.commit, manifest.before.tree, manifest.backup.ref, manifest.backup.commit, manifest.rangeStart.commit, manifest.rangeStart.tree, manifest.rangeEnd.commit, manifest.rangeEnd.tree, String(manifest.tail.length), ...manifest.tail.map((entry) => `${entry.commit}:${entry.tree}`)]
    const oracle = createHash('sha256').update(facts.join('\n'), 'utf8').digest('hex')
    expect(manifestDigest(manifest)).toBe(oracle)
    // every fact moves the digest
    for (const mutate of [
      (m) => { m.before.commit = 'f'.repeat(40) }, (m) => { m.before.tree = 'f'.repeat(40) }, (m) => { m.backup.ref = 'refs/other' }, (m) => { m.backup.commit = 'f'.repeat(40) },
      (m) => { m.rangeStart.commit = 'f'.repeat(40) }, (m) => { m.rangeStart.tree = 'f'.repeat(40) }, (m) => { m.rangeEnd.commit = 'f'.repeat(40) }, (m) => { m.rangeEnd.tree = 'f'.repeat(40) },
      (m) => { m.tail.pop() }, (m) => { m.tail[0].tree = 'f'.repeat(40) }, (m) => { m.tail[0].commit = 'f'.repeat(40) }, (m) => { m.objectFormat = 'sha256' },
    ]) {
      const copy = JSON.parse(JSON.stringify(manifest))
      mutate(copy)
      expect(manifestDigest(copy)).not.toBe(oracle)
    }
    // the display-only patch-id is NOT a fact: changing it leaves the digest (and the verdict) alone
    const displayOnly = JSON.parse(JSON.stringify(manifest))
    displayOnly.tail[0].patchId = 'f'.repeat(40)
    expect(manifestDigest(displayOnly)).toBe(oracle)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    expect(git('merge-base', '--is-ancestor', p, fresh.b2)).toBe('') // P really is an ancestor of the new boundary
    const wider = { ...JSON.parse(JSON.stringify(manifest)), rangeStart: { ref: 'P', commit: p, tree: git('rev-parse', `${p}^{tree}`) } }
    // the swapped declaration passes EVERY other check — only the digest gate can tell it from the posted claim
    const unposted = verifyRewrite({ cwd: repo, manifest: wider, expectDigest: manifestDigest(wider), after: fresh.head })
    expect(unposted.ok).toBe(true)
    const result = verifyRewrite({ cwd: repo, manifest: wider, expectDigest: posted, after: fresh.head })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^manifest digest .* is not the one posted before the rewrite\)$/u)
  })

  it('Codex R11: a refs/replace graft cannot make an orphan history pass — every git query bypasses the replacement view', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    git('checkout', '-q', '--orphan', 'rebuilt')
    git('rm', '-rq', '--cached', '.')
    for (const name of ['base', 'x', 'y', 'z']) rmSync(path.join(repo, name), { force: true })
    commitFiles('A again', { base: 'base\n' })
    commitFiles('B again', { x: 'x1\n', y: 'y1\n' })
    const orphanBoundary = git('rev-parse', 'HEAD')
    commitFiles('C again', { x: 'x2\n' })
    commitFiles('D again', { z: 'z1\n' })
    const rebuilt = git('rev-parse', 'HEAD')
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rebuilt }).reason).toMatch(/^range start .* is not an ancestor of the new boundary/u)
    // graft the orphan boundary onto the recorded range start through the replacement view …
    git('replace', '--graft', orphanBoundary, old.a)
    expect(execFileSync('git', ['--no-replace-objects', 'rev-parse', `${orphanBoundary}^`], { cwd: repo, encoding: 'utf8', env }).trim()).not.toBe(old.a) // raw: the orphan's parent is still the orphan A
    expect(execFileSync('git', ['rev-parse', `${orphanBoundary}^`], { cwd: repo, encoding: 'utf8', env }).trim()).toBe(old.a) // replace-aware: it now claims A as parent
    // … and the receipt still FAILs, because it reads the raw graph
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rebuilt })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^range start .* is not an ancestor of the new boundary/u)
  })

  it('Codex R13: a refs/replace OBJECT replacement cannot make a wrong final commit pass — tree, tail and boundary are read raw too, not only the ancestry', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: fresh.head }).ok).toBe(true)
    // a wrong after: one more commit that changes the final tree
    const badAfter = commitFiles('E stray', { z: 'z2\n' })
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: badAfter }).ok).toBe(false)
    // replace the bad commit OBJECT with the right one: the replace-aware view of badAfter now has the right tree and tail …
    git('replace', badAfter, fresh.head)
    expect(execFileSync('git', ['rev-parse', `${badAfter}^{tree}`], { cwd: repo, encoding: 'utf8', env }).trim()).toBe(git('rev-parse', `${fresh.head}^{tree}`))
    expect(execFileSync('git', ['--no-replace-objects', 'rev-parse', `${badAfter}^{tree}`], { cwd: repo, encoding: 'utf8', env }).trim()).not.toBe(git('rev-parse', `${fresh.head}^{tree}`))
    // … and the receipt still FAILs on the raw tree
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: badAfter })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/tree/u)
  })

  it('Codex R13: a graft file cannot add parents either — `.git/info/grafts` and an inherited GIT_GRAFT_FILE are both disabled for every query', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    git('checkout', '-q', '--orphan', 'rebuilt')
    git('rm', '-rq', '--cached', '.')
    for (const name of ['base', 'x', 'y', 'z']) rmSync(path.join(repo, name), { force: true })
    commitFiles('A again', { base: 'base\n' })
    commitFiles('B again', { x: 'x1\n', y: 'y1\n' })
    const orphanBoundary = git('rev-parse', 'HEAD')
    commitFiles('C again', { x: 'x2\n' })
    commitFiles('D again', { z: 'z1\n' })
    const rebuilt = git('rev-parse', 'HEAD')
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rebuilt }).ok).toBe(false) // control
    // repo-local graft: the orphan boundary claims A as parent
    writeFileSync(path.join(repo, '.git', 'info', 'grafts'), `${orphanBoundary} ${old.a}\n`)
    expect(execFileSync('git', ['--no-replace-objects', 'rev-parse', `${orphanBoundary}^`], { cwd: repo, encoding: 'utf8', env }).trim()).toBe(old.a) // --no-replace-objects alone does NOT bypass a graft
    const local = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rebuilt })
    expect(local.ok).toBe(false)
    expect(local.reason).toMatch(/^range start .* is not an ancestor of the new boundary/u)
    rmSync(path.join(repo, '.git', 'info', 'grafts'))
    // inherited graft file: the same line from outside the repo, already in the environment when the receipt
    // process STARTS (Codex R15: setting process.env after the module loaded does not exercise inheritance)
    const graftFile = path.join(repo, 'external-grafts')
    writeFileSync(graftFile, `${orphanBoundary} ${old.a}\n`)
    const out = path.join(repo, 'm.json')
    writeFileSync(out, JSON.stringify(manifest))
    expect(execFileSync('git', ['--no-replace-objects', 'rev-parse', `${orphanBoundary}^`], { cwd: repo, encoding: 'utf8', env: { ...env, GIT_GRAFT_FILE: graftFile } }).trim()).toBe(old.a) // git itself honours the inherited graft
    expectCliFail({ GIT_GRAFT_FILE: graftFile }, /range start .* is not an ancestor of the new boundary/u, 'verify', '--manifest', out, '--after', rebuilt, '--expect-digest', posted)
  })

  it('Codex R15: an inherited GIT_DIR cannot point the receipt at another repository — every query reads the repository under --cwd', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    const out = path.join(repo, 'm.json')
    writeFileSync(out, JSON.stringify(manifest))
    expectCliPass({}, 'verify', '--manifest', out, '--after', fresh.head, '--expect-digest', posted)
    // a faithful mirror of the repository as it is now …
    const mirror = path.join(os.tmpdir(), `history-receipt-mirror-${process.pid}-${Date.now()}.git`)
    try {
      execFileSync('git', ['clone', '-q', '--mirror', repo, mirror], { encoding: 'utf8', env })
      // … then the target's backup ref moves: the target must FAIL
      git('update-ref', 'refs/rebase-backup/t', fresh.head)
      expectCliFail({}, /backup .* now resolves to/u, 'verify', '--manifest', out, '--after', fresh.head, '--expect-digest', posted)
      // an inherited GIT_DIR naming the faithful mirror must not turn that into a PASS: the receipt reads --cwd, not GIT_DIR
      expect(execFileSync('git', ['rev-parse', 'refs/rebase-backup/t'], { cwd: repo, encoding: 'utf8', env: { ...env, GIT_DIR: mirror } }).trim()).toBe(old.d) // git itself would follow GIT_DIR to the mirror
      expectCliFail({ GIT_DIR: mirror }, /backup .* now resolves to/u, 'verify', '--manifest', out, '--after', fresh.head, '--expect-digest', posted)
      expectCliFail({ GIT_DIR: mirror, GIT_WORK_TREE: repo }, /backup .* now resolves to/u, 'verify', '--manifest', out, '--after', fresh.head, '--expect-digest', posted)
    } finally {
      rmSync(mirror, { recursive: true, force: true })
    }
  })

  it('Codex R17: a binary-only tail commit is identified by its tree, so a faithful rewrite of it PASSes and one with different bytes FAILs at that position', () => {
    git('init', '-q', '-b', 'main')
    const a = commitFiles('A', { base: 'base\n' })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x00, 0xff, 0x10]))
    git('add', '-A')
    git('commit', '-q', '-m', 'C binary only')
    const c = git('rev-parse', 'HEAD')
    const d = commitFiles('D', { z: 'z1\n' })
    git('update-ref', 'refs/rebase-backup/t', d)
    const manifest = snapshot({ a, b })
    expect(manifest.tail.map((entry) => entry.commit)).toEqual([c, d])
    for (const entry of manifest.tail) expect(entry.tree).toMatch(/^[0-9a-f]{40}$/u)
    const posted = manifestDigest(manifest)
    const fresh = splitB({ a, b })
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: fresh.head }).ok).toBe(true)
    // the same rewrite with different binary bytes in C is not faithful
    git('checkout', '-q', '--detach', fresh.b2)
    writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x00, 0xff, 0x11]))
    git('add', '-A')
    git('commit', '-q', '-m', 'C binary only (changed)')
    writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x00, 0xff, 0x10])) // D restores the final bytes: same final tree, different intermediate
    commitFiles('D', { z: 'z1\n' })
    const changed = git('rev-parse', 'HEAD')
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: changed })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^tail tree mismatch at position 1/u)
  })

  it('Codex R17: a configured textconv cannot make two different raw tails verify — the tail identity is the tree, whatever GIT_CONFIG_COUNT / GIT_CONFIG_GLOBAL / GIT_CONFIG_SYSTEM or the repo config say', () => {
    // the collapse driver: every payload byte-state renders as one of BASE / MIDDLE / FINAL — old and new tails then look identical
    const textconv = path.join(os.tmpdir(), `history-receipt-textconv-${process.pid}-${Date.now()}.sh`)
    writeFileSync(textconv, '#!/bin/sh\ncase "$(od -An -tx1 "$1" | tr -d \' \\n\')" in 00) echo BASE;; 02) echo FINAL;; *) echo MIDDLE;; esac\n', { mode: 0o755 })
    const configFile = path.join(os.tmpdir(), `history-receipt-gitconfig-${process.pid}-${Date.now()}`)
    writeFileSync(configFile, `[diff "collapse"]\n\ttextconv = ${textconv}\n`)
    try {
      git('init', '-q', '-b', 'main')
      writeFileSync(path.join(repo, '.gitattributes'), 'payload.bin diff=collapse\n')
      writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x00]))
      git('add', '-A')
      git('commit', '-q', '-m', 'A')
      const a = git('rev-parse', 'HEAD')
      const b = commitFiles('B', { x: 'x1\n' })
      writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x01]))
      git('add', '-A')
      git('commit', '-q', '-m', 'C payload 01')
      writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x02]))
      git('add', '-A')
      git('commit', '-q', '-m', 'D payload 02')
      const d = git('rev-parse', 'HEAD')
      git('update-ref', 'refs/rebase-backup/t', d)
      // the rewrite keeps B's tree and the final tree, but the intermediate payload byte differs: 09 instead of 01
      git('checkout', '-q', '--detach', b)
      writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x09]))
      git('add', '-A')
      git('commit', '-q', '-m', 'C payload 09')
      writeFileSync(path.join(repo, 'payload.bin'), Buffer.from([0x02]))
      git('add', '-A')
      git('commit', '-q', '-m', 'D payload 02 again')
      const rewritten = git('rev-parse', 'HEAD')
      git('checkout', '-q', 'main')
      for (const [label, extraEnv, configuredView] of [
        ['GIT_CONFIG_COUNT', { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.collapse.textconv', GIT_CONFIG_VALUE_0: textconv }, /-BASE[\s\S]*\+MIDDLE/u],
        ['GIT_CONFIG_GLOBAL', { GIT_CONFIG_GLOBAL: configFile }, /-BASE[\s\S]*\+MIDDLE/u],
        ['GIT_CONFIG_SYSTEM', { GIT_CONFIG_SYSTEM: configFile }, /-BASE[\s\S]*\+MIDDLE/u],
      ]) {
        // the configured view really rewrites the diff: plain git show renders it (BASE → MIDDLE, or the driver's constant hunk)
        const shown = execFileSync('git', ['show', '--format=', `${d}~1`], { cwd: repo, encoding: 'utf8', env: { ...env, ...extraEnv } })
        expect(shown, label).toMatch(configuredView)
        const out = path.join(repo, `m-${label}.json`)
        // snapshot AND verify both start with the configured view in their environment
        const snap = spawnSync('node', [SCRIPT, 'snapshot', '--range-start', a, '--range-end', b, '--backup', 'refs/rebase-backup/t', '--out', out, '--cwd', repo], { encoding: 'utf8', env: { ...env, ...extraEnv } })
        expect(snap.status, label).toBe(0)
        const posted = /manifest-digest\t([0-9a-f]{64})/u.exec(snap.stdout)?.[1]
        expect(posted, label).toMatch(/^[0-9a-f]{64}$/u)
        expectCliFail(extraEnv, /^FAIL tail tree mismatch at position 1/u, 'verify', '--manifest', out, '--after', rewritten, '--expect-digest', posted)
      }
      // the repo's own config is a fourth entrance
      git('config', 'diff.collapse.textconv', textconv)
      expect(git('show', '--format=', `${d}~1`)).toMatch(/-BASE[\s\S]*\+MIDDLE/u)
      const out = path.join(repo, 'm-repo-config.json')
      const snap = spawnSync('node', [SCRIPT, 'snapshot', '--range-start', a, '--range-end', b, '--backup', 'refs/rebase-backup/t', '--out', out, '--cwd', repo], { encoding: 'utf8', env })
      expect(snap.status).toBe(0)
      const posted = /manifest-digest\t([0-9a-f]{64})/u.exec(snap.stdout)?.[1]
      expectCliFail({}, /^FAIL tail tree mismatch at position 1/u, 'verify', '--manifest', out, '--after', rewritten, '--expect-digest', posted)
    } finally {
      rmSync(textconv, { force: true })
      rmSync(configFile, { force: true })
    }
  })

  it('Codex R13: a graft cannot change what the receipt derives from a tail commit — the faithful rewrite still PASSes with a graft re-parenting a tail commit', () => {
    const old = seed()
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: fresh.head }).ok).toBe(true)
    const newC = git('rev-parse', `${fresh.head}~1`)
    writeFileSync(path.join(repo, '.git', 'info', 'grafts'), `${newC} ${old.a}\n`)
    expect(execFileSync('git', ['--no-replace-objects', 'rev-parse', `${newC}^`], { cwd: repo, encoding: 'utf8', env }).trim()).toBe(old.a) // the graft view re-parents C onto A …
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: fresh.head })
    expect(result.ok).toBe(true) // … but every raw query (boundary, chain, tree) ignores it
  })

  it('Codex R19: an intermediate that differs only in whitespace (trailing space vs tab) FAILs at that position with no config at all — a patch-id would have called them equal', () => {
    git('init', '-q', '-b', 'main')
    const a = commitFiles('A', { base: 'base\n' })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    commitFiles('C middle space', { f: 'middle \n' })
    const d = commitFiles('D final', { f: 'final\n' })
    git('update-ref', 'refs/rebase-backup/t', d)
    const manifest = snapshot({ a, b })
    const posted = manifestDigest(manifest)
    expect(execFileSync('git', ['patch-id', '--stable'], { cwd: repo, encoding: 'utf8', input: git('show', '--format=', `${d}~1`) }).split(' ')[0]).toBe(manifest.tail[0].patchId)
    git('checkout', '-q', '--detach', b)
    commitFiles('C middle tab', { f: 'middle\t\n' })
    commitFiles('D final again', { f: 'final\n' })
    const rewritten = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    // same patch-id (whitespace ignored) …
    expect(execFileSync('git', ['patch-id', '--stable'], { cwd: repo, encoding: 'utf8', input: git('show', '--format=', `${rewritten}~1`) }).split(' ')[0]).toBe(manifest.tail[0].patchId)
    // … different tree: the receipt FAILs
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rewritten })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^tail tree mismatch at position 1: /u)
  })

  it('Codex R19: two edits swapped between positions FAIL at position 1 even under diff.context=0 (where their patch-ids coincide), and a faithful rewrite PASSes whatever diff config either phase runs under', () => {
    git('init', '-q', '-b', 'main')
    const body = (alpha, beta) => `${alpha}\n1\n2\n3\n4\n5\n6\n7\n8\n9\n${beta}\n`
    const a = commitFiles('A', { base: 'base\n', f: body('old', 'old') })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    commitFiles('C alpha', { f: body('new', 'old') })
    const d = commitFiles('D beta', { f: body('new', 'new') })
    git('update-ref', 'refs/rebase-backup/t', d)
    const manifest = snapshot({ a, b })
    const posted = manifestDigest(manifest)
    git('checkout', '-q', '--detach', b)
    commitFiles('C beta first', { f: body('old', 'new') })
    commitFiles('D alpha second', { f: body('new', 'new') })
    const swapped = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    const zeroContext = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.context', GIT_CONFIG_VALUE_0: '0' }
    const idOf = (commit, extraEnv) => execFileSync('git', ['patch-id', '--stable'], { cwd: repo, encoding: 'utf8', input: execFileSync('git', ['show', '--format=', commit], { cwd: repo, encoding: 'utf8', env: { ...env, ...extraEnv } }) }).split(' ')[0]
    expect(idOf(`${d}~1`, zeroContext)).toBe(idOf(`${swapped}~1`, zeroContext)) // the lossy identity under zero context …
    expect(idOf(`${d}~1`, {})).not.toBe(idOf(`${swapped}~1`, {}))
    const out = path.join(repo, 'm.json')
    writeFileSync(out, JSON.stringify(manifest))
    expectCliFail(zeroContext, /^FAIL tail tree mismatch at position 1: /u, 'verify', '--manifest', out, '--after', swapped, '--expect-digest', posted) // … does not decide
    // the verdict does not depend on which phase ran under which diff config: snapshot under zero context (HEAD is still the backup here) …
    git('checkout', '-q', 'main')
    const snapZero = spawnSync('node', [SCRIPT, 'snapshot', '--range-start', a, '--range-end', b, '--backup', 'refs/rebase-backup/t', '--out', path.join(repo, 'm0.json'), '--cwd', repo], { encoding: 'utf8', env: { ...env, ...zeroContext } })
    expect(snapZero.status, snapZero.stderr).toBe(0)
    expect(/manifest-digest\t([0-9a-f]{64})/u.exec(snapZero.stdout)?.[1]).toBe(posted) // same facts, same digest, context config or not
    const fresh = splitB({ a, b })
    expectCliPass({}, 'verify', '--manifest', path.join(repo, 'm0.json'), '--after', fresh.head, '--expect-digest', posted)
    expectCliPass(zeroContext, 'verify', '--manifest', out, '--after', fresh.head, '--expect-digest', posted)
  })

  it('Codex R19: an intermediate gitlink change (submodule pointer) is part of the tree — different pointers FAIL at that position even when diff.ignoreSubmodules=all hides them from a patch', () => {
    git('init', '-q', '-b', 'main')
    const a = commitFiles('A', { base: 'base\n' })
    const b = commitFiles('B mixed', { x: 'x1\n', y: 'y1\n' })
    const gitlink = (sha, message) => { git('update-index', '--add', '--cacheinfo', `160000,${sha},sub`); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD') }
    const q1 = '1'.repeat(40)
    const q2 = '2'.repeat(40)
    const q3 = '3'.repeat(40)
    const q4 = '4'.repeat(40)
    gitlink(q1, 'B2 sub q1')
    const b2 = git('rev-parse', 'HEAD')
    gitlink(q2, 'C sub q2')
    const d = gitlink(q4, 'D sub q4')
    git('update-ref', 'refs/rebase-backup/t', d)
    const manifest = snapshotManifest({ cwd: repo, rangeStart: a, rangeEnd: b2, backup: 'refs/rebase-backup/t' })
    const posted = manifestDigest(manifest)
    git('checkout', '-q', '--detach', b2)
    gitlink(q3, 'C sub q3')
    gitlink(q4, 'D sub q4 again')
    const rewritten = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    const hidden = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'diff.ignoreSubmodules', GIT_CONFIG_VALUE_0: 'all' }
    expect(execFileSync('git', ['show', '--format=', `${d}~1`], { cwd: repo, encoding: 'utf8', env: { ...env, ...hidden } }).trim()).toBe('') // the config really hides the change from a patch
    const out = path.join(repo, 'm.json')
    writeFileSync(out, JSON.stringify(manifest))
    expectCliFail(hidden, /^FAIL tail tree mismatch at position 1: /u, 'verify', '--manifest', out, '--after', rewritten, '--expect-digest', posted)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: rewritten }).reason).toMatch(/^tail tree mismatch at position 1: /u)
  })

  it('Codex R19: a merge in the tail is refused on both sides — snapshot throws, verify FAILs — instead of being compared through a first-parent walk', () => {
    const old = seed()
    // a side branch merged into the tail after C: the tail is no longer a linear chain
    git('checkout', '-q', '-b', 'side', old.c)
    commitFiles('side', { s: 's1\n' })
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    const merged = git('rev-parse', 'HEAD')
    git('update-ref', 'refs/rebase-backup/t', merged)
    expect(() => snapshotManifest({ cwd: repo, rangeStart: old.a, rangeEnd: old.b, backup: 'refs/rebase-backup/t' })).toThrow(/^tail is not linear at [0-9a-f]{40}: parents \[[0-9a-f, ]+\], expected exactly \[[0-9a-f]{40}\]$/u)
    // a linear snapshot verified against an after whose tail gained a merge: boundary and final trees line up
    // through the first-parent walk, but the chain between them is not linear
    git('update-ref', 'refs/rebase-backup/t', old.d)
    git('reset', '-q', '--hard', old.d)
    const manifest = snapshot(old)
    const posted = manifestDigest(manifest)
    const fresh = splitB(old)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: fresh.head }).ok).toBe(true)
    git('checkout', '-q', '--detach', fresh.b2)
    git('merge', '-q', '--no-ff', '-m', "merge C' in", `${fresh.head}~1`) // M: parents [B2, C'], tree == C' tree
    git('cherry-pick', fresh.head) // D'' on top of M: final tree == before tree, after~2 == B2
    const withMerge = git('rev-parse', 'HEAD')
    expect(git('rev-parse', `${withMerge}~2`)).toBe(fresh.b2)
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: posted, after: withMerge })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^new tail is not linear at [0-9a-f]{40}: parents \[[0-9a-f]{40}, [0-9a-f]{40}\]/u)
  })

  it('verify: a changed tree FAILs before the chain is looked at', () => {
    const old = seed()
    const manifest = snapshot(old)
    splitB(old)
    writeFileSync(path.join(repo, 'z'), 'z2\n')
    git('commit', '-q', '-am', 'stray edit')
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: git('rev-parse', 'HEAD') })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^tree mismatch: after [0-9a-f]{40} != before [0-9a-f]{40}$/u)
  })

  it('verify: a moved change FAILs (same final tree, same count, same boundary tree, different tree per position)', () => {
    const old = seed()
    const manifest = snapshot(old)
    const fresh = splitB(old)
    git('reset', '-q', '--hard', fresh.b2)
    commitFiles("D' first", { z: 'z1\n' })
    commitFiles("C' second", { x: 'x2\n' })
    const result = verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: git('rev-parse', 'HEAD') })
    expect(result.ok).toBe(false)
    expect(result.reason).toMatch(/^tail tree mismatch at position 1: /u)
  })

  it('verify: the backup ref moving after the snapshot, a too-short after, and a foreign manifest all FAIL closed', () => {
    const old = seed()
    const manifest = snapshot(old)
    const fresh = splitB(old)
    git('update-ref', 'refs/rebase-backup/t', fresh.head)
    expect(verifyRewrite({ cwd: repo, manifest, expectDigest: manifestDigest(manifest), after: fresh.head }).reason).toMatch(/^backup refs\/rebase-backup\/t now resolves to [0-9a-f]{40}, not before [0-9a-f]{40}$/u)
    git('update-ref', 'refs/rebase-backup/t', old.d)
    expect(verifyRewrite({ cwd: repo, manifest: { ...manifest, tail: [...manifest.tail, ...manifest.tail, ...manifest.tail] }, expectDigest: manifestDigest({ ...manifest, tail: [...manifest.tail, ...manifest.tail, ...manifest.tail] }), after: fresh.head }).reason).toBe('after has fewer than 6 commits behind it') // same tree, a tail longer than the history
    expect(verifyRewrite({ cwd: repo, manifest: { schema: 'other' }, expectDigest: 'a'.repeat(64), after: fresh.head }).reason).toBe(`manifest is not a ${MANIFEST_SCHEMA} manifest`)
    // a v1-shaped tail (commit + patch-id, no tree) is not a v2 manifest either, whatever digest it carries: fail closed, never 'undefined tree'
    const v1Shaped = { ...manifest, tail: manifest.tail.map(({ commit, patchId }) => ({ commit, patchId })) }
    expect(verifyRewrite({ cwd: repo, manifest: v1Shaped, expectDigest: manifestDigest(v1Shaped), after: fresh.head }).reason).toBe(`manifest is not a ${MANIFEST_SCHEMA} manifest`)
    const out = path.join(repo, 'm.json')
    const foreign = { ...manifest, backup: { ref: 'refs/nope', commit: manifest.backup.commit } }
    writeFileSync(out, JSON.stringify(foreign))
    expect(() => cli('verify', '--manifest', out, '--after', fresh.head, '--expect-digest', manifestDigest(foreign))).toThrow(/ref does not resolve to a commit: refs\/nope/u)
    expect(readFileSync(out, 'utf8')).toContain('refs/nope') // the manifest file is never rewritten by verify
  })
})

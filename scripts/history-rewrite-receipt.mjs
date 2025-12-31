#!/usr/bin/env node
// @ts-check
//
// History-rewrite receipt (read-only, two phases). After a rebase / commit split / squash on a PR
// branch, proves — from one program, so labels and values share a source — that the final content
// survived, that the history BEFORE a declared range start is untouched (it is still an ancestor),
// that the tree at the declared range end is reproduced, and that the commits AFTER it reproduce the
// same TREE-STATE sequence: a linear chain whose commit trees, position by position, are the recorded
// ones (Codex R19: a patch-id is lossy -- `patch-id --stable` ignores all whitespace, `diff.context=0`
// can merge two edit locations, submodule config can hide a gitlink change -- so it is printed for the
// reviewer but never decides PASS / FAIL).
//
// What it proves and what it does not (Codex R1 / R3 / R5 / R7 / R9 on #1131):
//   - A local git graph has no trusted clock: no program can prove a manifest was taken BEFORE the
//     rewrite (a detached worktree at the backup ref can take one afterwards). The temporal anchor is
//     external and append-only: `snapshot` prints a canonical **manifest digest** and every tail row;
//     the operator posts those rows to the discussion round BEFORE rewriting; `verify` takes that
//     digest back (`--expect-digest`, required) and fails if the manifest it is given hashes to a
//     different canonical fact tuple. Given that anchor, the runner proves consistency; without it, it
//     proves nothing about time — and says so.
//   - `snapshot` refuses to run unless the current HEAD equals the backup ref. That is a footgun
//     guard against snapshotting the wrong checkout, not a temporal proof.
//   - the range (start, end] is the operator's DECLARATION of the stretch about to be rewritten:
//     `--range-start` is the last commit that must survive untouched (the stretch's base), `--range-end`
//     the last commit of the stretch. The runner proves that history up to the range start is an
//     ancestor of the new boundary, that the boundary's tree equals the old range end's tree, and that
//     the tail after it is the same tree-state sequence — never that the declaration matched the intent.
//     The stretch is (start, end]: a LATER range end or an EARLIER range start declares a wider
//     stretch (and a shorter protected tail); both rows are printed for the reviewer.
//   - every git query reads the RAW object graph OF THE REPOSITORY AT --cwd (Codex R11 / R13 / R15):
//     `--no-replace-objects` bypasses any `refs/replace/*` view (a graft there can make a raw orphan
//     history LOOK like a descendant of the recorded range start, or make a wrong final commit LOOK like
//     the right one); `GIT_GRAFT_FILE` is pointed at the null device so neither the repo's
//     deprecated-but-live `.git/info/grafts` nor an inherited graft file can add parents; and the
//     inherited repository-selection variables (`GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`,
//     `GIT_NAMESPACE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`) are dropped so a
//     subprocess cannot be pointed at another repository than the one under --cwd. The tail identity is
//     the TREE of every tail commit (`rev-parse <commit>^{tree}`, a raw object id): starting from the
//     same boundary tree, equal trees at every position mean equal content / mode / gitlink state at
//     every step, and no diff.* / textconv / external-diff / submodule config can move a tree id. The
//     receipt is about the TREE objects (the content state) that get pushed from that repository, not
//     the commit objects. The `patch-id --stable` printed next to each tail row is a reviewer aid only.
//   - commit METADATA is not compared (Codex R21): a new tail commit's parent, author, committer, message,
//     timestamps and signature may all differ from the recorded one — a history rewrite changes them by
//     construction. PASS means content-state faithful, never commit-object faithful.
//   - every object id in the manifest (before, backup, range start / end, each tail row) is validated as a
//     FULL id in the repository's object format (`rev-parse --show-object-format`: SHA-1 = 40 hex, SHA-256 =
//     64 hex) before anything is resolved — git would resolve an abbreviation, the receipt does not; the
//     format is recorded in the manifest and must match at verify; the recorded backup commit must equal the
//     recorded before commit and be what the backup ref resolves to now.
//   - `verify` checks the digest first, then re-resolves every RECORDED old tail commit and requires
//     its recorded tree. That catches exactly one tamper: a recorded commit whose recorded tree no
//     longer matches it. A manifest whose recorded commits AND trees were both replaced hashes to a
//     different digest and is caught only by the posted digest — that is what the digest is for.
//   - the tail must be LINEAR on both sides: every tail commit's only parent is the previous one (the
//     first one's is the boundary). `after~N` walks first parents while `rev-list` lists every reachable
//     commit; a merge in the tail would make the two disagree, so it is refused instead of compared.
//
// Phase 1 — at the pre-rewrite head:
//   node scripts/history-rewrite-receipt.mjs snapshot --range-start <ref> --range-end <ref> --backup <ref> --out <manifest.json>
//   records HEAD (commit + tree), the backup ref (must == HEAD), the range start and end (start must be
//   an ancestor of end, end an ancestor of HEAD; commit + tree each) and the tail after the end: every
//   commit's sha and TREE, in order (plus a display-only `patch-id --stable`); prints the rows and
//   `manifest-digest\t<sha256>` — post ALL of it before rewriting. An empty tail is refused unless
//   --allow-empty-tail is given; a non-linear tail is refused.
// Phase 2 — after the rewrite:
//   node scripts/history-rewrite-receipt.mjs verify --manifest <manifest.json> --after <ref> --expect-digest <sha256>
//   derives the new boundary as `after~<tailCount>` (never caller-supplied) and checks, fail closed:
//     1. the manifest's canonical digest == --expect-digest (the value posted before the rewrite)
//     2. the backup ref still resolves to the recorded before commit; the recorded before, range-start
//        and range-end commits still exist with their recorded trees
//     3. each recorded old tail commit still exists with its recorded tree
//     4. after is not the pre-rewrite head itself (a no-op is not a rewrite to certify)
//     5. tree(after) == tree(before)                       — final content byte-identical
//     6. the range start is an ancestor of after~tailCount  — history before the stretch untouched
//     7. tree(after~tailCount) == tree(old range end)      — the rewritten stretch reproduces the same tree
//     8. the new tail is linear, has the recorded count, and the tree of each new tail commit == the
//        recorded tree at the same position
//
// Output: `label\tref\tcommit\ttree` rows, then one `tree ok\t<old>\t<new>\t<tree>` per tail commit,
// then PASS or FAIL <reason>. Exit 0 only on PASS.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import process from 'node:process'

export const MANIFEST_SCHEMA = 'history-rewrite-receipt-v2'
const OID_HEX_LENGTH = { sha1: 40, sha256: 64 }

function parseArgs(argv) {
  const mode = argv[0]
  if (mode !== 'snapshot' && mode !== 'verify') throw new Error('usage: history-rewrite-receipt.mjs snapshot|verify --… (see file header)')
  const out = { mode, cwd: process.cwd(), allowEmptyTail: false }
  for (let index = 1; index < argv.length; index += 1) {
    const key = argv[index]
    if (key === '--allow-empty-tail') { out.allowEmptyTail = true; continue }
    const value = argv[index + 1]
    if (!key.startsWith('--') || value === undefined) throw new Error(`bad argument ${key}`)
    out[key.slice(2).replace(/-([a-z])/gu, (_m, c) => c.toUpperCase())] = value
    index += 1
  }
  if (mode === 'snapshot' && out.before) throw new Error('--before is not an argument: the snapshot is taken at the current HEAD (checkout the pre-rewrite head first)')
  const required = mode === 'snapshot' ? ['rangeStart', 'rangeEnd', 'backup', 'out'] : ['manifest', 'after', 'expectDigest']
  for (const name of required) if (!out[name]) throw new Error(`--${name.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)} is required for ${mode}`)
  return out
}

// raw object graph of the repository at cwd only: `--no-replace-objects` bypasses any refs/replace/* view
// (Codex R11); GIT_GRAFT_FILE=<null device> disables both `.git/info/grafts` and an inherited graft file
// (Codex R13); the inherited repository-selection variables are dropped so an inherited GIT_DIR cannot
// redirect every query to another repository (Codex R15)
const REPO_SELECTION_ENV = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']
function rawGitEnv(base) {
  const env = { ...base }
  for (const name of REPO_SELECTION_ENV) delete env[name]
  env.GIT_GRAFT_FILE = devNull
  return Object.freeze(env)
}
const RAW_GIT_ENV = rawGitEnv(process.env)
function git(cwd, args, input) {
  return execFileSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'], env: RAW_GIT_ENV }).trim()
}

/** the repository's object format ('sha1' | 'sha256') and the matching object-id pattern */
function objectFormat(cwd) {
  const format = git(cwd, ['rev-parse', '--show-object-format']) || 'sha1'
  if (!OID_HEX_LENGTH[format]) throw new Error(`unsupported repository object format: ${format}`)
  return { format, pattern: new RegExp(`^[0-9a-f]{${OID_HEX_LENGTH[format]}}$`, 'u') }
}

/** resolve a ref to { commit, tree } or throw with the ref named */
function resolveRef(cwd, ref) {
  let commit
  try {
    commit = git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  } catch {
    throw new Error(`ref does not resolve to a commit: ${ref}`)
  }
  return { commit, tree: git(cwd, ['rev-parse', `${commit}^{tree}`]) }
}

function isAncestor(cwd, ancestor, descendant) {
  try {
    execFileSync('git', ['--no-replace-objects', 'merge-base', '--is-ancestor', ancestor, descendant], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: RAW_GIT_ENV })
    return true
  } catch {
    return false
  }
}

/** the commits after `from` up to `to`, oldest first, or throw when they are not one linear chain */
function linearChain(cwd, from, to) {
  const out = git(cwd, ['rev-list', '--reverse', '--parents', `${from}..${to}`])
  const rows = out ? out.split('\n').map((line) => line.split(' ')) : []
  let previous = from
  for (const [commit, ...parents] of rows) {
    if (parents.length !== 1 || parents[0] !== previous) throw new Error(`tail is not linear at ${commit}: parents [${parents.join(', ')}], expected exactly [${previous}]`)
    previous = commit
  }
  return rows.map(([commit]) => commit)
}

// DISPLAY ONLY (Codex R19): a patch-id is lossy (whitespace ignored, hunk context / submodule presentation
// configurable), so it is printed for the reviewer's eye and never compared. Textconv stays off so the
// printed text is the raw patch, not a driver's rendering.
function patchIdForDisplay(cwd, commit) {
  const show = git(cwd, ['show', '--no-textconv', '--full-index', '--no-color', '--format=', commit])
  return git(cwd, ['patch-id', '--stable'], `${show}\n`).split(/\s+/u)[0] || ''
}

/** the canonical identity of a manifest: sha256 over its facts in a fixed field order (labels and the display-only patch-id excluded) */
export function manifestDigest(manifest) {
  const facts = [
    manifest.schema, manifest.objectFormat, manifest.before.commit, manifest.before.tree, manifest.backup.ref, manifest.backup.commit,
    manifest.rangeStart.commit, manifest.rangeStart.tree, manifest.rangeEnd.commit, manifest.rangeEnd.tree, String(manifest.tail.length),
    ...manifest.tail.map((entry) => `${entry.commit}:${entry.tree}`),
  ]
  return createHash('sha256').update(facts.join('\n'), 'utf8').digest('hex')
}

/**
 * Phase 1: record the facts at the CURRENT HEAD. Returns the manifest (also written to `out` by the
 * CLI). On a checkout whose HEAD has moved away from the backup, the footgun guard throws; a worktree
 * checked out at the backup ref can still snapshot post hoc (same facts → same digest), which is why
 * the digest must be posted before rewriting.
 * @param {{ cwd: string, rangeStart: string, rangeEnd: string, backup: string, allowEmptyTail?: boolean }} args
 */
export function snapshotManifest(args) {
  const { format } = objectFormat(args.cwd)
  const before = resolveRef(args.cwd, 'HEAD')
  const backup = resolveRef(args.cwd, args.backup)
  if (backup.commit !== before.commit) throw new Error(`HEAD ${before.commit} is not the backup ${args.backup} (${backup.commit}): a snapshot is taken at the pre-rewrite head, before rewriting`)
  const rangeEnd = resolveRef(args.cwd, args.rangeEnd)
  if (!isAncestor(args.cwd, rangeEnd.commit, before.commit)) throw new Error(`range end ${args.rangeEnd} (${rangeEnd.commit}) is not an ancestor of before ${before.commit}`)
  const rangeStart = resolveRef(args.cwd, args.rangeStart)
  if (rangeStart.commit === rangeEnd.commit || !isAncestor(args.cwd, rangeStart.commit, rangeEnd.commit)) throw new Error(`range start ${args.rangeStart} (${rangeStart.commit}) is not a proper ancestor of range end ${rangeEnd.commit}`)
  const tail = linearChain(args.cwd, rangeEnd.commit, before.commit).map((commit) => ({ commit, tree: git(args.cwd, ['rev-parse', `${commit}^{tree}`]), patchId: patchIdForDisplay(args.cwd, commit) }))
  if (tail.length === 0 && !args.allowEmptyTail) throw new Error('the tail after the range end is empty (the rewrite would touch the head itself); pass --allow-empty-tail to record that deliberately')
  return {
    schema: MANIFEST_SCHEMA,
    objectFormat: format,
    before: { ref: 'HEAD', ...before },
    backup: { ref: args.backup, commit: backup.commit },
    rangeStart: { ref: args.rangeStart, ...rangeStart },
    rangeEnd: { ref: args.rangeEnd, ...rangeEnd },
    tail,
  }
}

/**
 * Phase 2: verify the rewrite against the manifest; the new boundary is derived, never supplied, and
 * the manifest must hash to the digest that was posted before the rewrite.
 * @param {{ cwd: string, manifest: any, after: string, expectDigest: string }} args
 * @returns {{ ok: boolean, lines: string[], reason: string | null }}
 */
export function verifyRewrite(args) {
  const lines = []
  const manifest = args.manifest
  if (!manifest || manifest.schema !== MANIFEST_SCHEMA || !OID_HEX_LENGTH[manifest.objectFormat] || !manifest.before?.commit || !manifest.backup?.ref || !manifest.rangeStart?.tree || !manifest.rangeEnd?.tree || !Array.isArray(manifest.tail)) {
    return { ok: false, lines, reason: `manifest is not a ${MANIFEST_SCHEMA} manifest` }
  }
  const repoFormat = objectFormat(args.cwd)
  if (manifest.objectFormat !== repoFormat.format) return { ok: false, lines, reason: `manifest object format ${manifest.objectFormat} != repository ${repoFormat.format}` }
  // EVERY object id the digest covers must be a full id in the repository's format (Codex R23): git would happily
  // resolve an abbreviated commit, and a fact nobody validates is a fact an operator can post anything for
  const oids = [manifest.before.commit, manifest.before.tree, manifest.backup.commit, manifest.rangeStart.commit, manifest.rangeStart.tree, manifest.rangeEnd.commit, manifest.rangeEnd.tree, ...manifest.tail.flatMap((entry) => [entry?.commit, entry?.tree])]
  if (oids.some((oid) => !repoFormat.pattern.test(String(oid)))) return { ok: false, lines, reason: `manifest is not a ${MANIFEST_SCHEMA} manifest` }
  if (manifest.backup.commit !== manifest.before.commit) return { ok: false, lines, reason: `manifest backup commit ${manifest.backup.commit} != before ${manifest.before.commit} (a snapshot is taken at the backup)` }
  if (!/^[0-9a-f]{64}$/u.test(String(args.expectDigest ?? ''))) return { ok: false, lines, reason: '--expect-digest must be the sha256 posted at snapshot time' }
  const digest = manifestDigest(manifest)
  lines.push(`manifest-digest\t${digest}`)
  if (digest !== args.expectDigest) return { ok: false, lines, reason: `manifest digest ${digest} != expected ${args.expectDigest} (the manifest is not the one posted before the rewrite)` }
  const before = resolveRef(args.cwd, manifest.before.commit)
  lines.push(`before\t${manifest.before.ref}\t${before.commit}\t${before.tree}`)
  const backup = resolveRef(args.cwd, manifest.backup.ref)
  lines.push(`backup\t${manifest.backup.ref}\t${backup.commit}\t${backup.tree}`)
  if (backup.commit !== manifest.backup.commit) return { ok: false, lines, reason: `backup ${manifest.backup.ref} now resolves to ${backup.commit}, not before ${manifest.backup.commit}` }
  if (before.tree !== manifest.before.tree) return { ok: false, lines, reason: `before ${before.commit} tree changed since the snapshot` }
  let rangeStart
  let rangeEnd
  try {
    rangeStart = resolveRef(args.cwd, manifest.rangeStart.commit)
    rangeEnd = resolveRef(args.cwd, manifest.rangeEnd.commit)
  } catch (error) {
    return { ok: false, lines, reason: `a recorded range commit no longer exists: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (rangeStart.tree !== manifest.rangeStart.tree || rangeEnd.tree !== manifest.rangeEnd.tree) return { ok: false, lines, reason: 'a recorded range commit no longer has its recorded tree' }
  for (const [index, recorded] of manifest.tail.entries()) {
    let actual
    try {
      actual = resolveRef(args.cwd, recorded.commit)
    } catch {
      return { ok: false, lines, reason: `recorded old tail commit ${recorded.commit} (position ${index + 1}) no longer resolves` }
    }
    if (actual.tree !== recorded.tree) return { ok: false, lines, reason: `recorded tree at tail position ${index + 1} (${recorded.tree}) is not the tree of ${recorded.commit} (${actual.tree})` }
  }
  const after = resolveRef(args.cwd, args.after)
  lines.push(`after\t${args.after}\t${after.commit}\t${after.tree}`)
  if (after.commit === before.commit) return { ok: false, lines, reason: `after ${after.commit} is the pre-rewrite head itself: nothing was rewritten` }
  if (after.tree !== before.tree) return { ok: false, lines, reason: `tree mismatch: after ${after.tree} != before ${before.tree}` }
  const tailCount = manifest.tail.length
  let boundary
  try {
    boundary = resolveRef(args.cwd, `${after.commit}~${tailCount}`)
  } catch {
    return { ok: false, lines, reason: `after has fewer than ${tailCount} commits behind it` }
  }
  lines.push(`range-start\t${manifest.rangeStart.ref}\t${manifest.rangeStart.commit}\t${manifest.rangeStart.tree}`)
  lines.push(`old-range-end\t${manifest.rangeEnd.ref}\t${manifest.rangeEnd.commit}\t${manifest.rangeEnd.tree}`)
  lines.push(`new-boundary\t${args.after}~${tailCount}\t${boundary.commit}\t${boundary.tree}`)
  if (!isAncestor(args.cwd, manifest.rangeStart.commit, boundary.commit)) return { ok: false, lines, reason: `range start ${manifest.rangeStart.commit} is not an ancestor of the new boundary ${boundary.commit}: history before the declared stretch changed` }
  if (boundary.tree !== manifest.rangeEnd.tree) return { ok: false, lines, reason: `range-end tree mismatch: new boundary ${boundary.tree} != old range end ${manifest.rangeEnd.tree}` }
  let newTail
  try {
    newTail = linearChain(args.cwd, boundary.commit, after.commit)
  } catch (error) {
    return { ok: false, lines, reason: `new ${error instanceof Error ? error.message : String(error)}` }
  }
  if (newTail.length !== tailCount) return { ok: false, lines, reason: `chain length mismatch: recorded ${tailCount} != new ${newTail.length}` }
  for (let index = 0; index < tailCount; index += 1) {
    const recorded = manifest.tail[index]
    const newTree = git(args.cwd, ['rev-parse', `${newTail[index]}^{tree}`])
    if (newTree !== recorded.tree) return { ok: false, lines, reason: `tail tree mismatch at position ${index + 1}: recorded ${recorded.commit} (${recorded.tree}) != ${newTail[index]} (${newTree})` }
    lines.push(`tree ok\t${recorded.commit}\t${newTail[index]}\t${newTree}`)
  }
  return { ok: true, lines, reason: null }
}

if (process.argv[1] && process.argv[1].endsWith('history-rewrite-receipt.mjs')) {
  try {
    const args = parseArgs(process.argv.slice(2))
    if (args.mode === 'snapshot') {
      const manifest = snapshotManifest(args)
      writeFileSync(args.out, `${JSON.stringify(manifest, null, 2)}\n`)
      console.log(`snapshot\tHEAD\t${manifest.before.commit}\t${manifest.before.tree}`)
      console.log(`backup\t${args.backup}\t${manifest.backup.commit}`)
      console.log(`range-start\t${args.rangeStart}\t${manifest.rangeStart.commit}\t${manifest.rangeStart.tree}`)
      console.log(`range-end\t${args.rangeEnd}\t${manifest.rangeEnd.commit}\t${manifest.rangeEnd.tree}`)
      for (const [index, entry] of manifest.tail.entries()) console.log(`tail ${index + 1}\t${entry.commit}\t${entry.tree}\tpatch-id(display) ${entry.patchId}`)
      console.log(`manifest-digest\t${manifestDigest(manifest)}`)
      console.log(`tail\t${manifest.tail.length} commit(s) recorded → ${args.out}; post the rows above (digest included) BEFORE rewriting`)
    } else {
      const manifest = JSON.parse(readFileSync(args.manifest, 'utf8'))
      const result = verifyRewrite({ cwd: args.cwd, manifest, after: args.after, expectDigest: args.expectDigest })
      for (const line of result.lines) console.log(line)
      if (!result.ok) {
        console.log(`FAIL ${result.reason}`)
        process.exit(1)
      }
      console.log('PASS')
    }
  } catch (error) {
    console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

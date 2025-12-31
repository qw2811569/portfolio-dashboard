#!/usr/bin/env node
// @ts-check
/** Small batch coordinator. --manifest config.json --state batch.json; re-invoke for each poll.
 * No automatic single-PR fallback. Runtime operations require explicit --execute.
 * Review evidence content is caller-reviewed; this runner records paths/hashes, not a 10/10 verdict.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
  fsyncSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  checkLocalRepository,
  createClock,
  requiredChecks,
  localRequiredChecks,
  mergeRequiredChecks,
  verifyRequiredChecks,
  readMergeState,
} from './merge-pr.mjs'
import { createPr } from './pr-create.mjs'
import { acquireMergeSafety } from './lib/main-ci-safety.mjs'
import {
  admitLane,
  assertOrdinaryLaneMembers,
  LaneRefusal,
  LaneStore,
} from './lib/global-path-lane.mjs'
import { toolIdentity } from './merge-queue.mjs'
import { readProjected } from './lib/gh-projected.mjs'
import {
  obj,
  arrayOf,
  nullable,
  STRING,
  SAFE_INT,
  SHA,
  enumOf,
} from './lib/strict-json-projection.mjs'
import {
  parseAuthorizedScope,
  evaluateAuthorizedScope,
  listTouchedFiles,
} from './check-pr-scope.mjs'
import {
  digest,
  executeBatch,
  loadState,
  saveState,
  validateManifest,
  reportBatches,
} from './lib/merge-batch-state.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GIT = process.env.GIT_BIN || 'git'
const GH = process.env.GH_BIN || 'gh'
function command(bin, args, cwd = ROOT) {
  const r = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 20 * 1024 * 1024,
  })
  if (r.status !== 0)
    throw new Error(
      `${bin} ${args.slice(0, 2).join(' ')} failed: ${r.stderr || r.error?.message || r.status}`
    )
  return r.stdout.trim()
}
const git = (args, cwd) => command(GIT, args, cwd)
const requireSha = (value) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value))
    throw new Error('invalid SHA readback')
  return value
}
const liveMain = () => requireSha(git(['ls-remote', 'origin', 'refs/heads/main']).split(/\s/)[0])

export function productionPorts(m, statePath) {
  const clock = () => createClock(90_000, 'batch read')
  const readPr = (pr) => {
    const p = readProjected(
      [
        'pr',
        'view',
        String(pr),
        '--repo',
        m.repo,
        '--json',
        'number,headRefOid,baseRefName,state,body,mergeCommit,mergeStateStatus',
      ],
      obj({
        number: SAFE_INT,
        headRefOid: SHA,
        baseRefName: STRING,
        state: enumOf('OPEN', 'CLOSED', 'MERGED'),
        body: STRING,
        mergeCommit: nullable(obj({ oid: SHA })),
        mergeStateStatus: STRING,
      }),
      clock(),
      'batch PR identity'
    )
    return p
  }
  const policy = () => {
    const server = requiredChecks(m.repo, clock())
    const extra = (m.require ?? []).map((context) => ({ context, integrationId: null }))
    if (!server.length && !extra.length)
      throw new Error('empty required policy; supply --manifest require')
    return mergeRequiredChecks(server, [...localRequiredChecks(m.repo), ...extra]).sort((a, b) =>
      a.context.localeCompare(b.context)
    )
  }
  const io = {
    now: () => Date.now(),
    main: liveMain,
    save: (s) => saveState(statePath, s),
    member: readPr,
    scope: (body) => parseAuthorizedScope(body).map((d) => d.pattern),
    evidence: (path) => {
      const bytes = readFileSync(resolve(path))
      if (!bytes.length) throw new Error('empty review evidence')
      return digest(bytes)
    },
    policy: () => digest(JSON.stringify(policy())),
    ci: (head) => {
      const required = policy()
      const result = verifyRequiredChecks(m.repo, head, required, clock())
      return {
        ...result,
        head,
        required,
        policyDigest: digest(JSON.stringify(required)),
        pending: required.some(({ context, integrationId }) => {
          const named = result.runs.filter(
            (r) => r.name === context && (integrationId === null || r.app?.id === integrationId)
          )
          return named.length === 0 || named.some((r) => r.status !== 'completed')
        }),
      }
    },
    integration: (branch) => {
      const prs = readProjected(
        [
          'pr',
          'list',
          '--repo',
          m.repo,
          '--head',
          branch,
          '--base',
          'main',
          '--state',
          'all',
          '--limit',
          '100',
          '--json',
          'number',
        ],
        arrayOf(obj({ number: SAFE_INT })),
        clock(),
        'batch PR lookup'
      )
      if (prs.length > 1) throw new Error('ambiguous integration PR')
      return prs.length ? readPr(prs[0].number) : null
    },
    assemble: (s) => {
      assertOrdinaryLaneMembers(s.members, new LaneStore(), s.base)
      const work = `${statePath}.worktree`
      const branch = `batch/${s.batch}`
      if (existsSync(work))
        throw new Error(
          'unfinished assembly worktree: inspect, preserve evidence, rebuild with new batch/state'
        )
      git(['fetch', 'origin', 'main'])
      if (git(['rev-parse', 'origin/main']) !== s.base)
        throw new Error('main advanced before assembly')
      // No checkout or merge in the caller dirty tree. Existing branch names are refused by git.
      git(['worktree', 'add', '-b', branch, work, s.base])
      const members = s.members.map((member) => {
        git(['fetch', 'origin', `refs/pull/${member.pr}/head`], work)
        if (git(['rev-parse', 'FETCH_HEAD'], work) !== member.head)
          throw new Error('member head changed during fetch')
        const patchDigest = digest(git(['diff', '--binary', `${s.base}...${member.head}`], work))
        try {
          git(
            ['-c', 'core.hooksPath=/dev/null', 'merge', '--no-ff', '--no-edit', member.head],
            work
          )
        } catch (error) {
          throw new Error(
            `member merge failed: STOP; no automatic resolution; preserve worktree: ${error.message}`
          )
        }
        return { ...member, patchDigest }
      })
      const head = requireSha(git(['rev-parse', 'HEAD'], work))
      const tree = requireSha(git(['rev-parse', 'HEAD^{tree}'], work))
      const actualScope = listTouchedFiles(s.base, { cwd: work })

      const ledger = {
        version: 1,
        repo: m.repo,
        batch: s.batch,
        base: s.base,
        head,
        tree,
        policyDigest: s.policyDigest,
        members: members.map(({ ci: _ci, ...member }) => member),
        actualScope,
        conflictResolution: 'none; conflict stops batch',
      }
      const union = [...new Set([...members.flatMap((x) => x.scope), ...actualScope])].sort()
      const body = `批次 ${s.batch}；原審查只沿用未受組合影響的部分。\n\n\`\`\`jcv-batch-ledger\n${JSON.stringify(ledger, null, 2)}\n\`\`\`\n\n## Authorized scope\n${union.map((p) => '- \`' + p + '\` — 成員聯集與實際組合改動').join('\n')}\n`
      const verdict = evaluateAuthorizedScope({ body, touchedFiles: actualScope })
      if (verdict.uncoveredFiles.length || verdict.unusedDeclarations.length)
        throw new Error('integration scope failed')
      const bodyFile = `${statePath}.body.md`
      const bodyFd = openSync(bodyFile, 'w', 0o600)
      try {
        writeFileSync(bodyFd, body)
        fsyncSync(bodyFd)
      } finally {
        closeSync(bodyFd)
      }
      // Persist complete local build before push. If push is ambiguous, resume prepared uses remote head pin in pr:create.
      Object.assign(s, {
        branch,
        work,
        head,
        tree,
        members,
        actualScope,
        body,
        bodyFile,
        phase: 'prepared',
      })
      io.save(s)
      git(['push', 'origin', `${head}:refs/heads/${branch}`], work)
      return { branch, work, head, tree, members, actualScope, body, bodyFile }
    },
    create: (s) => {
      if (io.integration(s.branch))
        throw new Error('branch already has a PR; manual reconciliation')
      const result = createPr(
        {
          title: `batch ${s.batch}: ${s.members.map((x) => '#' + x.pr).join(' + ')}`,
          bodyFile: s.bodyFile,
          base: 'main',
          draft: false,
          dryRun: false,
        },
        {
          cwd: s.work,
          run: (bin, args, cwd) => {
            try {
              return {
                status: 0,
                out: command(bin === '/opt/homebrew/bin/gh' ? GH : bin, args, cwd),
                err: '',
              }
            } catch (e) {
              return { status: 1, out: '', err: e.message }
            }
          },
        }
      )
      if (!result.ok) throw new Error(result.reason)
    },
    mergeable: (pr, head) => {
      const fresh = readMergeState(String(pr), m.repo, clock())
      if (fresh.headRefOid !== head) throw new Error('integration wrong SHA after merge-state read')
      if (fresh.mergeStateStatus === 'UNKNOWN') return null
      return ['CLEAN', 'UNSTABLE', 'HAS_HOOKS'].includes(fresh.mergeStateStatus)
    },
    admitMerge: (pr, head) => {
      const lease = acquireMergeSafety(m.repo)
      try {
        const expected = loadState(statePath)
        const store = new LaneStore()
        const enabled = store.inspect().enabled
        const main = enabled ? liveMain() : undefined
        assertOrdinaryLaneMembers(expected?.members ?? m.members, store, main)
        if (enabled) {
          const admission = admitLane({ pr, head, main }, store)
          // Batch owns only its integration PR. Registered replacements use merge-pr's
          // source-identity/activation/intent protocol, including an already active owner.
          if (admission.generation)
            throw new LaneRefusal(
              'registered replacement requires the merge-pr admission protocol',
              5
            )
          admission.assertLive()
        }
        const latest = io.ci(head)
        if (!expected || latest.policyDigest !== expected.policyDigest || latest.failures.length)
          throw new Error('batch final required policy/CI changed before submission')
        return lease.release
      } catch (error) {
        lease.release()
        throw error
      }
    },
    merge: (pr, head) => {
      try {
        command(GH, [
          'pr',
          'merge',
          String(pr),
          '--repo',
          m.repo,
          '--squash',
          '--match-head-commit',
          head,
        ])
      } catch {
        /* readback determines outcome; never resend */
      }
    },
    readMain: (merge) => {
      git(['fetch', 'origin', 'main'])
      const main = liveMain()
      if (git(['rev-parse', 'origin/main']) !== main || main !== merge)
        throw new Error('main changed/merge not current: STOP')
      return {
        main,
        tree: git(['rev-parse', `${main}^{tree}`]),
        mergeTree: git(['rev-parse', `${merge}^{tree}`]),
        parent: git(['rev-parse', `${merge}^`]),
      }
    },
    close: (pr) => command(GH, ['pr', 'close', String(pr), '--repo', m.repo]),
    comment: (pr, body) =>
      command(GH, ['pr', 'comment', String(pr), '--repo', m.repo, '--body', body]),
    hasComment: (pr, body) => {
      const data = readProjected(
        ['api', `repos/${m.repo}/issues/${pr}/comments?per_page=100`, '--paginate', '--slurp'],
        arrayOf(arrayOf(obj({ body: STRING }))),
        clock(),
        'batch comment readback'
      )

      return data.flat().some((c) => c.body === body)
    },
  }
  return io
}

export function main(args = process.argv.slice(2)) {
  let lock
  let owned = false
  try {
    if (args[0] === '--report') {
      if (args.length < 2) throw new Error('--report requires state paths')
      console.log(
        JSON.stringify(
          reportBatches(
            args.slice(1).map((path) => {
              const s = loadState(resolve(path))
              if (!s) throw new Error('report state missing')
              return s
            })
          ),
          null,
          2
        )
      )
      return 0
    }
    if (
      args.length !== 5 ||
      args[0] !== '--manifest' ||
      args[2] !== '--state' ||
      args[4] !== '--execute'
    )
      throw new Error(
        'usage: npm run pr:batch -- --manifest config.json --state batch.json --execute (one poll)'
      )
    const m = JSON.parse(readFileSync(resolve(args[1]), 'utf8'))
    validateManifest(m)
    const initialSafety = acquireMergeSafety(m.repo)
    initialSafety.release()
    const local = checkLocalRepository(m.repo)
    if (!local.ok) throw new Error(local.reason)
    const files = [
      'scripts/merge-batch.mjs',
      'scripts/lib/merge-batch-state.mjs',
      'scripts/merge-pr.mjs',
      'scripts/lib/gh-projected.mjs',
      'scripts/lib/strict-json-projection.mjs',
      'scripts/lib/gh-read-errors.mjs',
      'scripts/pr-create.mjs',
      'scripts/check-pr-scope.mjs',
      'scripts/merge-queue.mjs',
      'scripts/lib/global-path-lane.mjs',
      'scripts/lib/merge-equivalence.mjs',
      'scripts/global-path-lane.mjs',
      'scripts/lib/main-ci-safety.mjs',
      'scripts/lib/main-ci-lock-holder.mjs',
      'scripts/main-ci-safety.mjs',
    ].map((p) => [resolve(ROOT, p), p])
    const identity = toolIdentity({ files })
    if (!identity.ok) throw new Error(identity.reason)
    const statePath = resolve(args[3])
    mkdirSync(dirname(statePath), { recursive: true })
    lock = `${statePath}.lock`
    const fd = openSync(lock, 'wx', 0o600)
    closeSync(fd)
    owned = true
    const result = executeBatch(m, loadState(statePath), productionPorts(m, statePath))
    console.log(`[merge-batch] ${result.state.phase} ${result.state.notice ?? ''}`)
    return result.code
  } catch (e) {
    const laneWait = e instanceof LaneRefusal && e.retryable === true
    console.error(`[merge-batch] ${laneWait ? 'WAIT' : 'STOP'}: ${e.message}`)
    return laneWait ? 4 : 1
  } finally {
    if (owned && existsSync(lock)) unlinkSync(lock)
  }
}
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exit(main())

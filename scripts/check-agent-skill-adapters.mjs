#!/usr/bin/env node
// @ts-check
/**
 * `.agents/skills/<name>/SKILL.md` must stay a thin discovery adapter for the
 * canonical `.claude/skills/<name>/SKILL.md`.
 *
 * Why this gate exists (2026-08-07):
 *   Codex discovers skills under `.agents/skills`, Claude under `.claude/skills`,
 *   so both entry points are genuinely needed — deleting the `.agents` copies
 *   removes Codex's access. But the repo had been maintaining two FULL copies,
 *   and one had already drifted: `.claude/skills/sector-deep-dive` was rewritten
 *   to stop copying PLAYBOOK conditions (its own text says "抄本不會跟…真的會漂"),
 *   while `.agents/skills/sector-deep-dive` still carried the stale copied list.
 *   A cleanup packet then proposed deleting all three `.agents` files as
 *   "non-authoritative duplicates" — which would have silently broken Codex.
 *
 *   Two full copies drift. One copy breaks an agent. So: canonical + adapter,
 *   with this gate holding the adapter thin.
 *
 * Enforced:
 *   1. Every adapter has a canonical counterpart.
 *   2. `name:` matches the directory and the canonical's `name:`.
 *   3. `description:` is byte-identical to the canonical's. This is the tooth
 *      that matters — the description carries the trigger phrases, so a
 *      canonical whose triggers change drags the adapter with it.
 *   4. The adapter body stays under MAX_BODY_BYTES and points at the canonical.
 *      A body that grows past that is a second SOP being born.
 *
 * NOT enforced: that the canonical has an adapter. Not every Claude skill needs
 * to be reachable from Codex, and forcing one would be busywork.
 *
 * Usage: node scripts/check-agent-skill-adapters.mjs [--root <dir>]
 * Exit 0 clean, 1 on any violation.
 *
 * Tests: tests/scripts/check-agent-skill-adapters.test.mjs
 */

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { argv, exit } from 'node:process'

const MAX_BODY_BYTES = 1200

/** @param {string} src */
function frontmatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { fields: /** @type {Record<string,string>} */ ({}), body: src }
  /** @type {Record<string,string>} */
  const fields = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/)
    if (kv) fields[kv[1]] = kv[2].trim()
  }
  return { fields, body: src.slice(m[0].length) }
}

/** @param {string} root */
export function checkAdapters(root) {
  /** @type {string[]} */
  const problems = []
  const agentsDir = join(root, '.agents', 'skills')
  if (!existsSync(agentsDir)) return problems

  for (const name of readdirSync(agentsDir).sort()) {
    const adapterPath = join(agentsDir, name, 'SKILL.md')
    if (!existsSync(adapterPath) || !statSync(adapterPath).isFile()) continue
    const rel = `.agents/skills/${name}/SKILL.md`
    const canonicalRel = `.claude/skills/${name}/SKILL.md`
    const canonicalPath = join(root, '.claude', 'skills', name, 'SKILL.md')

    if (!existsSync(canonicalPath)) {
      problems.push(`${rel}: no canonical at ${canonicalRel}`)
      continue
    }

    const a = frontmatter(readFileSync(adapterPath, 'utf8'))
    const c = frontmatter(readFileSync(canonicalPath, 'utf8'))

    if (a.fields.name !== name) {
      problems.push(`${rel}: frontmatter name is "${a.fields.name ?? '(missing)'}", expected "${name}"`)
    }
    if (c.fields.name && a.fields.name && a.fields.name !== c.fields.name) {
      problems.push(`${rel}: name "${a.fields.name}" != canonical name "${c.fields.name}"`)
    }
    if (!a.fields.description) {
      problems.push(`${rel}: missing description (Codex needs it to discover the skill)`)
    } else if (a.fields.description !== c.fields.description) {
      problems.push(
        `${rel}: description drifted from ${canonicalRel}. ` +
          `The description carries the trigger phrases — copy the canonical's verbatim.`
      )
    }

    const bodyBytes = Buffer.byteLength(a.body, 'utf8')
    if (bodyBytes > MAX_BODY_BYTES) {
      problems.push(
        `${rel}: body is ${bodyBytes}B (max ${MAX_BODY_BYTES}B). ` +
          `An adapter that long is a second SOP; move the content into ${canonicalRel}.`
      )
    }
    if (!a.body.includes(`.claude/skills/${name}/SKILL.md`)) {
      problems.push(`${rel}: body never points at ${canonicalRel}`)
    }
  }
  return problems
}

const invokedDirectly =
  argv[1] && (argv[1].endsWith('check-agent-skill-adapters.mjs') || argv[1].endsWith('check-agent-skill-adapters'))

if (invokedDirectly) {
  const rootIndex = argv.indexOf('--root')
  const root = rootIndex !== -1 && argv[rootIndex + 1] ? argv[rootIndex + 1] : process.cwd()
  const problems = checkAdapters(root)
  if (problems.length) {
    console.error('[agent-skill-adapters] FAIL')
    for (const p of problems) console.error(`  - ${p}`)
    exit(1)
  }
  const agentsDir = join(root, '.agents', 'skills')
  const n = existsSync(agentsDir)
    ? readdirSync(agentsDir).filter((d) => existsSync(join(agentsDir, d, 'SKILL.md'))).length
    : 0
  console.log(`[agent-skill-adapters] OK · ${n} adapter(s) thin and in sync with their canonical`)
}

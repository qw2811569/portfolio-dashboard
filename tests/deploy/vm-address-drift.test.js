// @ts-check
import { describe, it, expect } from 'vitest'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

/**
 * VM address drift guard.
 *
 * Consensus 2026-06-06 (Claude + Codex + Qwen · `.tmp/vm-config-sot/discussion.md`):
 * after the jcv-dev cross-project migration (104.199.144.170 → 34.80.207.76) we did
 * NOT centralize the VM address into a single config (deferred to the domain/Cloudflare
 * PR — see docs/decisions/2026-04-16-vm-migration-url-plan.md). Instead this test is the
 * cheap baseline guard that prevents the bug class we just cleaned up:
 *
 *   A. a suspended / dead VM IP reappearing in LIVE operational code
 *      ("half-migrated leftover" — exactly the 104.199 residue from PR #359), and
 *   B. a NEW hardcoded current VM IP slipping in without a deliberate reviewer decision.
 *
 * Scope is intentionally narrow: only operational files (scripts / deploy / package.json /
 * workflows / e2e support). Docs, archives, audits, decisions and *.md history are NOT
 * scanned — their IPs are point-in-time records and must stay truthful.
 *
 * This whole guard collapses at the domain migration: when public URLs become a domain,
 * move the then-old IPs into FORBIDDEN_HOSTS and drive CURRENT_ALLOWLIST public-URL
 * counts toward zero.
 */

// Only live operational files. Mirrors the glob used to seed CURRENT_ALLOWLIST.
const OPERATIONAL_GLOB =
  /^(scripts\/.*\.(mjs|js|cjs|sh)|deploy\/.*\.(service|conf)|deploy\/.*\.sh|package\.json|\.github\/workflows\/.*\.yml|tests\/e2e\/support\/.*\.mjs)$/

// Suspended hosts that must NOT appear in live operational code.
const FORBIDDEN_PATTERN = /104\.199\.144\.170|104-199-144-170/

// Files where a suspended host is intentionally kept as a dated migration / history note.
// Allowed ONLY on comment lines in these exact files (see PR #359 cleanup).
const FORBIDDEN_COMMENT_ALLOWLIST = new Set([
  'deploy/nginx-jcv-https.conf',
  'deploy/install-https.sh',
  '.github/workflows/ci.yml',
])

// Current VM hosts (jcv-dev + bigstock), dotted and sslip-hyphen forms.
const CURRENT_PATTERN = /34\.80\.207\.76|34-80-207-76|35\.236\.155\.62|35-236-155-62/g

// Verified occurrence counts per operational file (grep snapshot 2026-06-06).
// A new file, a removed file, or a changed count fails the test on purpose: every
// VM-address change in live code must be a deliberate, reviewed edit to this list.
const CURRENT_ALLOWLIST = {
  'deploy/nginx-jcv-https.conf': 7,
  'scripts/launch-claude-vm.sh': 5,
  // #1517 checker pins launch-claude-vm.sh's exact VM_HOST default line (2026-11-09);
  // a VM-address change must update that declared prelude together with this count.
  'scripts/check-launcher-disk-wiring.mjs': 1,
  'deploy/nginx-jcv.conf': 5,
  'scripts/sync-to-vm-root.mjs': 4,
  'scripts/verify-vm-fullstack.mjs': 3,
  // Shared research uses the same reviewed jcv-dev target (2026-09-13 R12/R14).
  'scripts/lib/publish-shared-research-vm.mjs': 1,
  'scripts/full-smoke.mjs': 3,
  'scripts/backup-to-vm.mjs': 3,
  'tests/e2e/support/qaHelpers.mjs': 2,
  'scripts/verify-vm-bundle.mjs': 2,
  'scripts/dev-deploy-to-vm.sh': 2,
  'deploy/install-https.sh': 3,
  'scripts/sync-todos-to-bridge.sh': 1,
  'scripts/sync-bridge-task.mjs': 1,
  'scripts/server-health-report.mjs': 1,
  'scripts/vm-deploy-webhook.mjs': 1,
  'scripts/screenshot-mobile-preview.mjs': 1,
  'scripts/screenshot-mobile-all-routes.mjs': 1,
  'scripts/push-pending-decision.mjs': 1,
  'scripts/mark-todo-done.mjs': 1,
  'scripts/deep-scan.mjs': 1,
  'package.json': 1,
  'deploy/systemd/jcv-server-health.service': 1,
  'deploy/systemd/jcv-deep-scan.service': 1,
  'deploy/nginx-podcast-cron.conf': 1,
}

/** @returns {string[]} tracked operational files (relative paths). */
function operationalFiles() {
  const out = execSync('git ls-files', { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && OPERATIONAL_GLOB.test(l))
}

/** @param {string} line */
function isCommentLine(line) {
  const t = line.trim()
  return t.startsWith('#') || t.startsWith('//')
}

describe('VM address drift guard', () => {
  const files = operationalFiles()

  it('scans a non-empty operational file set', () => {
    // Guards against a broken glob silently passing everything.
    expect(files.length).toBeGreaterThan(20)
  })

  it('A · no suspended VM IP in live operational code (only dated comment notes)', () => {
    /** @type {string[]} */
    const offenders = []
    for (const file of files) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!FORBIDDEN_PATTERN.test(line)) return
        const allowed = FORBIDDEN_COMMENT_ALLOWLIST.has(file) && isCommentLine(line)
        if (!allowed) offenders.push(`${file}:${i + 1}  ${line.trim()}`)
      })
    }
    expect(
      offenders,
      `Suspended VM IP found in live operational code (migration leftover or dead host hardcoded). ` +
        `Route through env override or remove. Offenders:\n${offenders.join('\n')}`
    ).toEqual([])
  })

  it('B · current VM IP literals appear only at allowlisted counts (deliberate edits)', () => {
    /** @type {string[]} */
    const problems = []
    const seen = new Set()

    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      const count = (content.match(CURRENT_PATTERN) || []).length
      if (count === 0) continue
      seen.add(file)
      const allowed = CURRENT_ALLOWLIST[file]
      if (allowed === undefined) {
        problems.push(`NEW hardcoded VM IP in ${file} (${count}×) — not in allowlist`)
      } else if (allowed !== count) {
        problems.push(
          `${file}: VM IP count drifted ${allowed} → ${count} (update allowlist deliberately)`
        )
      }
    }
    // Allowlisted file that no longer has the IP (or was deleted) must also be reconciled.
    for (const file of Object.keys(CURRENT_ALLOWLIST)) {
      if (!seen.has(file)) {
        problems.push(`${file}: allowlisted but no current VM IP found (remove from allowlist)`)
      }
    }

    expect(
      problems,
      `VM IP drift in live operational code. Each VM-address change must be a deliberate ` +
        `edit to CURRENT_ALLOWLIST in this test (collapses at the domain migration):\n${problems.join('\n')}`
    ).toEqual([])
  })
})

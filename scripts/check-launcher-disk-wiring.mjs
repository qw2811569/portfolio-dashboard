#!/usr/bin/env node
// Static declarations, not a shell interpreter or proof of arbitrary shell semantics.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LAUNCHER_TESTS } from './test-launcher-smoke.mjs'

// Per-file reviewed prelude: changing anything executable before admission needs review.
export const ENTRY_CONTRACTS = {
  'scripts/launch-codex.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent codex "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'REMOTE_DEFAULT="${AGENT_BRIDGE_REMOTE_DEFAULT:-0}"',
      'USE_REMOTE=0',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/launch-claude.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent launch-claude "$_DENY_ROOT" "$@"',
      'if [[ -n "${MODEL_HANDOFF_WORKSPACE_ROOT:-}" ]]; then',
      'WORKSPACE_ROOT="$(cd "$MODEL_HANDOFF_WORKSPACE_ROOT" && pwd -P)"',
      'else',
      'WORKSPACE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'fi',
      'RUNTIME_ROOT="$(cd "${MODEL_HANDOFF_RUNTIME_ROOT:-$WORKSPACE_ROOT}" && pwd -P)"',
      'USE_REMOTE=0',
      'USE_INTERACTIVE=0',
      'source "$RUNTIME_ROOT/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$RUNTIME_ROOT" "$WORKSPACE_ROOT" || exit 1',
  },
  'scripts/launch-gemini.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent launch-gemini "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'REMOTE_DEFAULT="${AGENT_BRIDGE_REMOTE_DEFAULT:-0}"',
      'USE_REMOTE=0',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/launch-gemini-research-scout.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent launch-gemini-research-scout "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'source "$ROOT_DIR/scripts/ai-git-identity.sh"',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/launch-claude-vm.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent launch-claude-vm "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"',
      'SSH_KEY="${GCE_SSH_KEY:-$HOME/.ssh/google_compute_engine}"',
      'VM_HOST="${VM_HOST:-chenkuichen@34.80.207.76}"',
      'CLAUDE_VM_AUTH_MODE="${CLAUDE_VM_AUTH_MODE:-auto}"',
      'CLAUDE_VM_PERMISSION_MODE="${CLAUDE_VM_PERMISSION_MODE:-bypassPermissions}"',
      'CLAUDE_VM_REPO_DIR="${CLAUDE_VM_REPO_DIR:-/home/chenkuichen/app/portfolio-dashboard}"',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/launch-qwen.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent launch-qwen "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'REMOTE_DEFAULT="${AGENT_BRIDGE_REMOTE_DEFAULT:-0}"',
      'USE_REMOTE=0',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/bridge-remote-dispatch.sh': {
    before: [
      'set -euo pipefail',
      '_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"',
      'source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"',
      'launcher_deny_intent bridge-remote-dispatch "$_DENY_ROOT" "$@"',
      'ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"',
      'source "$ROOT_DIR/scripts/lib/resolve-bridge-url.sh"',
      'source "$ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1',
  },
  'scripts/lib/codex-cloud-dispatch.sh': {
    before: [
      'set -euo pipefail',
      'CLOUD_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
      'CLOUD_ROOT_DIR="$(cd "$CLOUD_LIB_DIR/../.." && pwd)"',
      'REDACT="$CLOUD_ROOT_DIR/scripts/redact-secrets-stream.sh"',
      'CLOUD_LEDGER="${CODEX_CLOUD_LEDGER:-$CLOUD_ROOT_DIR/.tmp/codex-cloud/ledger.jsonl}"',
      'CLOUD_BRIEF_MAX_BYTES=120000',
      'source "$CLOUD_ROOT_DIR/scripts/launch-preflight.sh"',
    ],
    gate: 'launch_preflight_dispatch_disk "$CLOUD_ROOT_DIR" || exit 1',
  },
}

// Full-file pins make an existing exception fail closed when its scope changes.
export const EXCEPTIONS = {
  'scripts/launch-preflight.sh': {
    sha256: '7d4133537e0c1ee6f35990b068202ca10a62e230dd8519c1e9bf7b3972eed0ca',
    why: 'shared source-only helper, not a dispatch entry; still scanned and counted by B1',
  },
  'scripts/lib/launcher-deny-intent.sh': {
    sha256: '870edb00e1d44cbce15d503869a6f7df57f08c0803add58487af14f200b47abf',
    why: 'deny routing execs Python run with shared disk admission before provider probes; pin routing scope too',
  },
  'scripts/launcher-deny-read.py': {
    sha256: '5100d895707a43ebf6d4159179f5747e36c0963e0338d263cd755a039e31ce23',
    why: 'non-shell entry: run calls canonical shell disk admission after deny validation and before provider probes/executor; preflight validates only. Native qualification remains source-bound.',
  },
}

// Keep command text (including awk comparisons), remove comments and heredoc data.
// Conservative textual analysis: indirect/obfuscated commands are outside the guarantee.
function unquotedAt(line, end) {
  let quote = ''
  for (let i = 0; i < end; i++) {
    const char = line[i]
    if (char === '\\' && quote !== "'") i++
    else if (char === quote) quote = ''
    else if (!quote && (char === "'" || char === '"')) quote = char
    else if (!quote && char === '#' && (i === 0 || /\s/.test(line[i - 1]))) return false
  }
  return !quote
}

export function shellLines(source) {
  const pending = []
  let delimiter
  const lines = source.split('\n').map((raw) => {
    if (delimiter) {
      if (raw.replace(/^\t+/, '') === delimiter) delimiter = pending.shift()
      return ''
    }
    if (/^\s*#/.test(raw)) return ''
    const line = raw.trim()
    for (const match of line.matchAll(/(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][\w]*)\1/g)) {
      if (unquotedAt(line, match.index)) pending.push(match[2])
    }
    delimiter = pending.shift()
    return line
  })
  if (delimiter || pending.length) throw new Error('unterminated/unsupported shell heredoc')
  return lines
}

export const OUTSIDE_GUARANTEE = [
  'non-shell or outside scripts/: scripts/server-health-report.mjs',
  'non-shell or outside scripts/: scripts/mac-disk-watch.py',
  'non-shell or outside scripts/: scripts/ci-hosted-fallback.mjs',
  'non-shell or outside scripts/: scripts/worktree-new.mjs:151-157',
  'non-shell or outside scripts/: sandbox-gc.mjs:464',
  'outside scripts/: deploy/actions-runner/job-completed-cleanup.sh:42',
  'indirect/obfuscated commands, eval, alternative measurement APIs, generated/untracked files and runtime reachability',
]

export function checkDiskWiring(root = process.cwd()) {
  const env = { ...process.env }
  for (const key of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete env[key]
  const tracked = execFileSync('git', ['ls-files', '-z', '--', 'scripts/'], {
    cwd: root,
    env,
    encoding: 'utf8',
  })
    .split('\0')
    .filter(Boolean)
  const sources = new Map(
    tracked
      .filter((f) => f.endsWith('.sh'))
      .map((f) => [f, shellLines(readFileSync(resolve(root, f), 'utf8'))])
  )
  const problems = []
  const entries = []
  const tests = new Set(LAUNCHER_TESTS)
  const canonical = 'scripts/launch-preflight.sh'
  let measurements = 0
  let definitions = 0
  for (const [file, lines] of sources) {
    let inCanonical = false
    for (const line of lines) {
      if (
        /^(?:launch_preflight_require_disk\s*\(\s*\)|function\s+launch_preflight_require_disk(?:\s*\(\s*\))?)\s*\{/.test(
          line
        )
      ) {
        definitions++
        inCanonical = file === canonical
        if (!inCanonical) problems.push(`B1 duplicate definition: ${file}`)
      } else if (line === '}') inCanonical = false
      // Any additional direct df measurement is rejected, even if only diagnostic.
      // This stronger conservative rule avoids guessing dataflow/variable names.
      const df = [
        ...line.matchAll(
          /(?:^|[;|&($`]\s*|\b(?:if|then|do|command|exec|env)\s+|\b[A-Z_]+=[^\s]+\s+)(['"]?)(?:\/[\w./-]+\/)?df\1(?=\s|$)/g
        ),
      ]
      measurements += df.length
      if (df.length && !inCanonical)
        problems.push(`B1 duplicate disk measurement outside canonical function: ${file}`)
    }
    const executable = lines.filter(Boolean)
    const body = executable.join('\n')
    const named = /^scripts\/launch-[^/]+\.sh$/.test(file)
    const content =
      /(?:\b(?:source|\.)\s+[^\n]*(?:launcher-deny-intent|compose-agent-brief)\.sh|\bcodex\s+(?:exec|cloud)\b|\bclaude\b[^\n]*--print\b|\bgemini\s+-m\b)/.test(
        body
      )
    if (file === canonical) continue // helper checked by B1 and warning contract below
    if (file.endsWith('.test.sh')) {
      if (named && !tests.has(file)) problems.push(`B2 unregistered launcher smoke test: ${file}`)
      continue
    }
    if (!named && !content) continue
    entries.push(file)
    const contract = ENTRY_CONTRACTS[file]
    if (!contract) {
      problems.push(`B2 undeclared dispatch entry: ${file}`)
      continue
    }
    const first = executable.findIndex((line) => line === contract.gate)
    if (
      first < 0 ||
      JSON.stringify(executable.slice(0, first)) !== JSON.stringify(contract.before)
    ) {
      problems.push(`B2 gate/prelude contract mismatch: ${file}`)
    }
    for (const line of executable.filter((l) => l.includes('launch_preflight_dispatch_disk'))) {
      if (line !== contract.gate) problems.push(`B2 noncanonical gate: ${file}: ${line}`)
    }
  }
  // Count canonical implementation too: pasting a renamed copy in that file fails.
  if (measurements !== 1 || definitions !== 1)
    problems.push(`B1 expected one disk measurement/definition; got ${measurements}/${definitions}`)
  for (const file of Object.keys(ENTRY_CONTRACTS)) {
    if (!entries.includes(file))
      problems.push(`B2 declared entry missing from tracked source: ${file}`)
  }
  for (const [file, spec] of Object.entries(EXCEPTIONS)) {
    if (!tracked.includes(file)) {
      problems.push(`B2 exception missing: ${file}`)
      continue
    }
    const hash = createHash('sha256')
      .update(readFileSync(resolve(root, file)))
      .digest('hex')
    if (hash !== spec.sha256) problems.push(`B2 exception scope changed: ${file}`)
  }
  const preflight = sources.get(canonical)?.join('\n') ?? ''
  // Static tripwire only; actual stderr count/numeric boundary is a shell witness.
  if (
    !preflight.includes("printf 'launch-preflight WARNING lowered-disk-threshold:") ||
    !preflight.includes("'BEGIN { exit !(n < 10) }'")
  ) {
    problems.push('B3 missing lowered-threshold warning')
  }
  return {
    problems,
    entries: entries.sort(),
    measurements,
    definitions,
    exceptions: EXCEPTIONS,
    outsideGuarantee: OUTSIDE_GUARANTEE,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2)
    if (args.length && (args.length !== 2 || args[0] !== '--root'))
      throw new Error('usage: check-launcher-disk-wiring.mjs [--root ROOT]')
    const receipt = checkDiskWiring(resolve(args[1] ?? process.cwd()))
    console.log(JSON.stringify(receipt, null, 2))
    process.exitCode = receipt.problems.length ? 1 : 0
  } catch (error) {
    console.error(String(error))
    process.exitCode = 1
  }
}

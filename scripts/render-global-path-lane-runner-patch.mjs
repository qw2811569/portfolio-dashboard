#!/usr/bin/env node
// @ts-check
/** Reproduce the reviewed offline patch; never executes or edits the live driver. */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { laneHash } from './lib/global-path-lane.mjs'
export const DRIVER_BASE_SHA = 'ac8f75ad03b536f27bc3c49920241acab98e7e18e548c69f4ec844303fa976b2'
export function patchedDriver(source) {
  if (laneHash(source) !== DRIVER_BASE_SHA)
    throw Error('reviewed driver baseline changed; review a new offline patch')
  const old =
    '    out=$(cd "$QH" && GH_BIN=/usr/bin/gh timeout 19200 node scripts/merge-queue.mjs --pr "$pr" --wait 300 --receipt-file "$REPO/.tmp/merge-queue-driver.ndjson" 2>&1)\n    rc=$?\n    printf \'%s\\n\' "$out" >> "$LOG"'
  const replacement = `    # Each source has its own journal: a torn row cannot stop unrelated LIST entries.
    receipt_file="$TOOLS/receipts/$pr-$expected_remote.ndjson"
    mkdir -p "$TOOLS/receipts" || exit 1
    entry=$(node "$QH/scripts/lib/global-path-lane-driver.mjs" --entry "$receipt_file" "$pr:$expected_remote") || exit 1
    read -r entry_mode deadline generation <<< "$entry"
    resume_args=()
    if [ "$entry_mode" = resume ]; then
      resume_args=(--lane-generation "$generation")
    elif [ "$entry_mode" != fresh ]; then exit 1; fi
    while true; do
      remaining=$(node "$QH/scripts/lib/global-path-lane-driver.mjs" --remaining "$deadline") || exit 1
      out=$(cd "$QH" && GH_BIN=/usr/bin/gh timeout "$((remaining + 30))" node scripts/merge-queue.mjs --pr "$pr" "\${resume_args[@]}" --wait 300 --deadline "$deadline" --receipt-file "$receipt_file" 2>&1)
      rc=$?
      printf '%s\\n' "$out" >> "$LOG"
      [ "$rc" -eq 7 ] || break
      generation=$(node "$QH/scripts/lib/global-path-lane-driver.mjs" --resume "$receipt_file" "$pr:$expected_remote" "$deadline") || exit 1
      resume_args=(--lane-generation "$generation")
      sleep 30
    done`
  if (source.split(old).length !== 2) throw Error('offline driver invocation anchor changed')
  let result = source.replace(old, replacement)
  const guard = '    if [ "$attempt" -eq 2 ]; then'
  if (result.split(guard).length !== 2) throw Error('offline driver retry anchor changed')
  result = result.replace(
    guard,
    `    # Registered lane failures never enter the legacy text-triggered CI/rebase retry.
    node "$QH/scripts/lib/global-path-lane-driver.mjs" --registered "$receipt_file" "$pr:$expected_remote"
    registered=$?
    if [ "$registered" -ne 1 ]; then
      echo "[driver] STOP registered lane #$pr (rc=$rc); read receipt before retry" >> "$LOG"; exit 1
    fi
${guard}`
  )
  return result
}
export function renderDriverPatch(source) {
  const root = mkdtempSync(join(tmpdir(), 'lane-driver-patch-'))
  try {
    writeFileSync(join(root, 'before'), source)
    writeFileSync(join(root, 'after'), patchedDriver(source))
    const path = '.tmp/tools/queue-with-chain-resolve.sh'
    const r = spawnSync(
      'diff',
      [
        '-u',
        '--label',
        'a/' + path,
        '--label',
        'b/' + path,
        join(root, 'before'),
        join(root, 'after'),
      ],
      { encoding: 'utf8' }
    )
    if (r.status !== 1) throw Error('offline patch diff failed')
    return `diff --git a/${path} b/${path}\n${r.stdout}`
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [source, output] = process.argv.slice(2)
    writeFileSync(output, renderDriverPatch(readFileSync(source, 'utf8')))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

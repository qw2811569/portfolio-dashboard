import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { buildJournalReceipt } from '../../api/_lib/hpi-runner/receipt.js'
import { pickJournalReceipt } from '../../scripts/hpi-journal-receipt.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const script = path.join(repoRoot, 'scripts/hpi-journal-receipt.mjs')
const receipt = buildJournalReceipt({
  runId: null,
  mode: 'shadow',
  targetDate: '2026-09-24',
  stage: 'canary',
  outcome: 'forced_exit',
  detail: '--force-exit 2',
})
const line = JSON.stringify(receipt)
const systemd = [
  'Starting jcv-hpi-manual.service - /usr/bin/node …',
  '[hpi-worker] preflight me: ok',
  'jcv-hpi-manual.service: Main process exited, code=exited, status=2/INVALIDARGUMENT',
]
// G10's stderr line when stdout broke: it carries the receipt, but not as a whole line
const g10 = `[hpi-supervisor] journal write failed (EPIPE: stdout closed); receipt was: ${line}`

describe('hpi-journal-receipt · picking the receipt out of a unit journal', () => {
  it('the one whole-line receipt among systemd and stderr lines', () => {
    expect(pickJournalReceipt([systemd[0], systemd[1], line, systemd[2]].join('\n'))).toEqual({
      ok: true,
      receipt,
    })
  })

  it('a receipt that only reached stderr (G10) is not a receipt', () => {
    expect(pickJournalReceipt([...systemd, g10].join('\n'))).toEqual({
      ok: false,
      reason: 'no journal receipt line',
    })
  })

  it('two receipt lines are an error, not "the last one"', () => {
    expect(pickJournalReceipt([line, ...systemd, line].join('\n'))).toEqual({
      ok: false,
      reason: '2 journal receipt lines, expected exactly one',
    })
  })

  it('a line that claims the schema but is not a valid receipt is an error, not skipped', () => {
    const forged = JSON.stringify({ ...receipt, exitCode: 0 })
    expect(pickJournalReceipt([...systemd, forged].join('\n'))).toMatchObject({
      ok: false,
      reason: expect.stringMatching(
        /^a line claims the receipt schema but is not a valid receipt/u
      ),
    })
  })

  it('from outside: prints the receipt and exits 0, or names the problem and exits 1', () => {
    const good = spawnSync(process.execPath, [script], {
      input: [...systemd, line].join('\n'),
      encoding: 'utf8',
    })
    expect({ status: good.status, stdout: good.stdout }).toEqual({ status: 0, stdout: `${line}\n` })
    const bad = spawnSync(process.execPath, [script], {
      input: [...systemd, g10].join('\n'),
      encoding: 'utf8',
    })
    expect({ status: bad.status, stdout: bad.stdout }).toEqual({ status: 1, stdout: '' })
    // Node may add its own deprecation warnings to stderr; the reason line must be there on its own line
    expect(bad.stderr).toMatch(/^\[hpi-journal-receipt\] no journal receipt line$/mu)
  })

  it('the runbook reads only this invocation: one unit name per run, the same one for systemd-run and journalctl', () => {
    // real journalctl is live-only; this pins the runbook's command shape, and the extractor shows why it matters
    const runbook = readFileSync(path.join(repoRoot, 'docs/runbooks/vm-full-stack-sync.md'), 'utf8')
    const unitLine = runbook.split('\n').find((l) => l.startsWith('UNIT="jcv-hpi-manual-'))
    expect(unitLine).toBe('UNIT="jcv-hpi-manual-$(uuidgen)"')
    const start = runbook.indexOf(unitLine)
    const end = runbook.indexOf('scripts/hpi-journal-receipt.mjs', start)
    expect(end).toBeGreaterThan(start)
    const block = runbook.slice(start, end + 'scripts/hpi-journal-receipt.mjs'.length)
    expect(block).toMatch(/systemd-run --unit="\$UNIT"/u)
    expect(block).toMatch(
      /journalctl -u "\$UNIT" -o cat --no-pager \| node \S+\/scripts\/hpi-journal-receipt\.mjs/u
    )
    expect(runbook).not.toMatch(/journalctl -u jcv-hpi-manual[\s|]/u)
    // one fixed name would accumulate every run's receipt: the second manual run could never be read back
    expect(pickJournalReceipt([line, ...systemd, line].join('\n')).ok).toBe(false)
  })

  it('two manual runs started under the same clock still get different unit names', () => {
    // a `date` that always answers the same second: the old timestamp name collides, the runbook's does not
    const dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-unit-name-'))
    try {
      writeFileSync(path.join(dir, 'date'), '#!/bin/sh\necho 20260928T215835\n')
      chmodSync(path.join(dir, 'date'), 0o755)
      const names = (unitLine) => {
        const out = spawnSync(
          'bash',
          ['-c', `${unitLine}; echo "$UNIT"; ${unitLine}; echo "$UNIT"`],
          {
            encoding: 'utf8',
            env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
          }
        )
        expect(out.status, out.stderr).toBe(0)
        return out.stdout.trim().split('\n')
      }
      const runbook = readFileSync(
        path.join(repoRoot, 'docs/runbooks/vm-full-stack-sync.md'),
        'utf8'
      )
      const [a, b] = names(runbook.split('\n').find((l) => l.startsWith('UNIT="jcv-hpi-manual-')))
      expect(a).toMatch(/^jcv-hpi-manual-[0-9A-Fa-f-]{36}$/u)
      expect(a).not.toBe(b)
      const [c, d] = names('UNIT="jcv-hpi-manual-$(date +%Y%m%dT%H%M%S)"')
      expect(c).toBe(d) // the counter-example this witness must be able to tell apart
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

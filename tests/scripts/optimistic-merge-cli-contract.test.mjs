// @ts-check
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { executeQueue, parseArgs } from '../../scripts/merge-queue.mjs'
import { LaneStore } from '../../scripts/lib/global-path-lane.mjs'

describe('optimistic CLI refusal contracts', () => {
  it('replay rejects a missing output before invoking git or gh', () => {
    const root = mkdtempSync(join(tmpdir(), 'replay-output-'))
    try {
      const calls = join(root, 'calls')
      for (const bin of ['git', 'gh'])
        writeFileSync(join(root, bin), `#!/bin/sh\nprintf unexpected >> '${calls}'\nexit 91\n`, {
          mode: 0o755,
        })
      const r = spawnSync(process.execPath, [resolve('scripts/replay-optimistic-merges.mjs')], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
      })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('--output is required')
      expect(existsSync(calls)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('foreign MERGE_PR_SCRIPT is refused before a fetch can run', () => {
    const root = mkdtempSync(join(tmpdir(), 'merge-tool-override-'))
    try {
      const override = join(root, 'merge-pr.mjs')
      writeFileSync(override, '// another checkout\n')
      const r = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import {toolIdentity} from ${JSON.stringify(resolve('scripts/merge-queue.mjs'))}; console.log(JSON.stringify(toolIdentity()))`,
        ],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            MERGE_PR_SCRIPT: override,
            GIT_BIN: '/nonexistent-must-not-execute',
          },
        }
      )
      expect(r.status, r.stderr).toBe(0)
      expect(JSON.parse(r.stdout)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('canonical merge-pr.mjs'),
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  it('queue receipts unavailable fetched proof inputs and keeps the cause', () => {
    const root = mkdtempSync(join(tmpdir(), 'queue-proof-inputs-'))
    const receipts = []
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const status = executeQueue(parseArgs(['--pr', '1']), {
        laneStore: new LaneStore({ path: join(root, 'lane/state.json') }),
        acquireMergeSafety: () => ({ release() {} }),
        toolIdentity: () => ({ ok: true }),
        optimisticPolicyEnabled: () => true,
        preflight: () => ({ ok: true, branch: 'feature', base: 'main', worktree: '/fixture' }),
        run: (_bin, args) =>
          args[0] === 'fetch'
            ? { status: 1, out: '', err: 'fixture fetch failure' }
            : {
                status: 0,
                out:
                  args[0] === 'ls-remote'
                    ? `${'a'.repeat(40)}\trefs/heads/feature`
                    : 'a'.repeat(40),
                err: '',
              },
        merge: () => {
          throw new Error('no merge when proof inputs are unavailable')
        },
        writeReceipt: (r) => receipts.push(r),
      })
      expect(status).toBe(1)
      expect(receipts).toEqual([
        expect.objectContaining({
          result: 'stopped',
          refusalReason: expect.stringContaining('fixture fetch failure'),
        }),
      ])
      expect(stderr.mock.calls.flat().join(' ')).not.toContain('overlap')
    } finally {
      stderr.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

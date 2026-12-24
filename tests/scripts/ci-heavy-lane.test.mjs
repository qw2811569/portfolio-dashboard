// @ts-check
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import YAML from 'yaml'
import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'

const dirs = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('legacy heavy flag cannot enable scanning or override the hosted opt-in', () => {
  it.each([undefined, '', 'TRUE', '1', 'false', 'true'])(
    'legacy P1_CI_HOSTED_READY=%s cannot scan or override either route',
    (ready) => {
      const workflow = YAML.parse(fs.readFileSync('.github/workflows/ci.yml', 'utf8'))
      const detector = workflow.jobs['detect-paths']
      const command = detector.steps.find((step) => step.id === 'pool').run
      // Execute the actual shell producer; the consumer applies CI_HOSTED_AVAILABLE.
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'heavy-lane-'))
      dirs.push(dir)
      const bin = path.join(dir, 'bin')
      fs.mkdirSync(bin)
      const calls = path.join(dir, 'api-calls')
      for (const tool of ['node', 'gh', 'curl', 'wget']) {
        const file = path.join(bin, tool)
        fs.writeFileSync(file, '#!/bin/bash\nprintf "called\\n" >> "$API_CALLS"\nexit 99\n')
        fs.chmodSync(file, 0o755)
      }
      const output = path.join(dir, 'output')
      const result = spawnSync('/bin/bash', ['-eu', '-o', 'pipefail', '-c', command], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          API_CALLS: calls,
          GITHUB_OUTPUT: output,
          ...(ready === undefined ? {} : { P1_CI_HOSTED_READY: ready }),
        },
      })
      expect(result.status, result.stderr).toBe(0)
      expect(fs.readFileSync(output, 'utf8')).toBe('pool=["self-hosted","jcv-code-dev-ci"]\n')
      expect(fs.existsSync(calls), 'route selection must not invoke API/scanner tools').toBe(false)
      expect(detector.outputs.pool).toBe('${{ steps.pool.outputs.pool }}')
      for (const value of [undefined, '', 'false', 'true'])
        for (const pool of [undefined, '["self-hosted","jcv-code-dev-ci"]'])
          for (const name of [
            'verify-static',
            'verify-tests',
            'verify-browser',
            'verify-local',
            'verify-agent-bridge',
          ]) {
            const selected = evaluate(workflow.jobs[name]['runs-on'], {
              vars: { CI_HOSTED_AVAILABLE: value },
              needs: { 'detect-paths': { outputs: { pool } } },
            })
            expect(selected, `${name}: CI_HOSTED_AVAILABLE=${value}, legacy=${ready}`).toEqual(
              value === 'true' ? 'ubuntu-24.04' : ['self-hosted', 'jcv-code-dev-ci']
            )
          }
      // Only the existing PR Files API action remains; no trusted policy checkout/scan.
      expect(detector.steps.map((step) => step.id)).toEqual(['pool', 'filter'])
      expect(detector.steps[1].uses).toBe('dorny/paths-filter@v3')
    }
  )
})

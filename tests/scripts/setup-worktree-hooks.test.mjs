// @ts-check

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const scriptPath = path.join(repoRoot, 'scripts', 'setup-worktree-hooks.sh')
const templatePath = path.join(repoRoot, '.claude', 'hooks-template.json')
const temporaryRoots = []

const makeTarget = (settings) => {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-worktree-hooks-'))
  temporaryRoots.push(target)
  if (settings !== undefined) {
    fs.mkdirSync(path.join(target, '.claude'))
    fs.writeFileSync(
      path.join(target, '.claude', 'settings.local.json'),
      `${JSON.stringify(settings, null, 2)}\n`
    )
  }
  return target
}

const runSetup = (target) => {
  const result = spawnSync('bash', [scriptPath, target], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  }
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('setup-worktree-hooks 契約', () => {
  it('idempotency：重跑不重複 hook，也不改寫已完成的 settings', () => {
    const target = makeTarget()
    const settingsPath = path.join(target, '.claude', 'settings.local.json')
    const template = JSON.parse(fs.readFileSync(templatePath, 'utf8'))

    const first = runSetup(target)
    expect(first.status, first.stderr).toBe(0)
    const afterFirst = fs.readFileSync(settingsPath, 'utf8')
    expect(JSON.parse(afterFirst).hooks).toEqual(template.hooks)

    const second = runSetup(target)
    expect(second.status, second.stderr).toBe(0)
    expect(second.stdout).toContain('已有完整 hooks')
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(afterFirst)
  })

  it('保留既有 settings 與自訂 hook，只補入 template 缺少的 command', () => {
    const original = {
      permissions: { allow: ['Bash(git status:*)'] },
      localPreference: 'keep-me',
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', command: '/usr/local/bin/custom-pre-hook' }],
          },
        ],
      },
    }
    const target = makeTarget(original)
    const settingsPath = path.join(target, '.claude', 'settings.local.json')

    const result = runSetup(target)
    expect(result.status, result.stderr).toBe(0)

    const installed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
    expect(installed.permissions).toEqual(original.permissions)
    expect(installed.localPreference).toBe('keep-me')
    const bashCommands = installed.hooks.PreToolUse.find((entry) => entry.matcher === 'Bash').hooks
    expect(bashCommands).toContainEqual({
      type: 'command',
      command: '/usr/local/bin/custom-pre-hook',
    })
    expect(bashCommands).toContainEqual(
      expect.objectContaining({ command: '${CLAUDE_PROJECT_DIR}/scripts/claude-code-hook.sh' })
    )
    expect(JSON.parse(fs.readFileSync(`${settingsPath}.bak`, 'utf8'))).toEqual(original)
  })

  it('錯誤路徑：目標不存在時 fail loud，且不得偷偷建立目錄', () => {
    const parent = makeTarget()
    const missingTarget = path.join(parent, 'missing-worktree')

    const result = runSetup(missingTarget)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('目標不存在')
    expect(fs.existsSync(missingTarget)).toBe(false)
  })
})

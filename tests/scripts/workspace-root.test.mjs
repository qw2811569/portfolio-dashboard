// @ts-check
/**
 * deploy v2 起，程式碼跑在 `/var/www/app/current`（symlink 進一個遲早會被
 * `cleanup_releases` 刪掉的 release），狀態卻必須留在 runtime repo。
 *
 * 從 `import.meta.url` 推 root 會讓狀態跟著程式碼走：`data/`、localStorage
 * checkpoint、`alerts.jsonl`、podcast 看板的 index.html 全部落進待刪目錄。那不是
 * entry-guard bug 那種安靜空跑，是資料被刪掉。
 *
 * 兩件事要有 witness：
 *   1. 有宣告 WORKSPACE_ROOT 時必須贏過模組位置（遷移後的行為）
 *   2. 沒宣告時必須跟舊寫法**逐字相同**（本機、測試、非 systemd 呼叫者不變）
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveWorkspaceRoot } from '../../scripts/lib/workspace-root.mjs'

/** 被取代的舊寫法，逐字保留以供對照。 */
function legacyRoot(importMetaUrl, levelsUp) {
  const dir = path.dirname(fileURLToPath(importMetaUrl))
  return levelsUp === 2 ? path.resolve(dir, '..', '..') : path.resolve(dir, '..')
}

const SAMPLES = [
  ['file:///home/chenkuichen/app/portfolio-dashboard/scripts/podcast-cron.mjs', 1],
  ['file:///home/chenkuichen/app/portfolio-dashboard/scripts/render-podcast-dashboard.mjs', 1],
  ['file:///home/chenkuichen/app/portfolio-dashboard/agent-bridge-standalone/workers/snapshot-worker.mjs', 2],
  ['file:///home/chenkuichen/app/portfolio-dashboard/agent-bridge-standalone/workers/morning-note-worker.mjs', 2],
]

describe('resolveWorkspaceRoot', () => {
  let previous

  beforeEach(() => {
    previous = process.env.WORKSPACE_ROOT
    delete process.env.WORKSPACE_ROOT
  })

  afterEach(() => {
    if (previous === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = previous
  })

  it('沒有 WORKSPACE_ROOT 時與舊寫法逐字相同', () => {
    for (const [url, levelsUp] of SAMPLES) {
      expect(resolveWorkspaceRoot(url, levelsUp)).toBe(legacyRoot(url, levelsUp))
    }
  })

  it('有 WORKSPACE_ROOT 時贏過模組位置——這才是遷移後要的行為', () => {
    process.env.WORKSPACE_ROOT = '/home/chenkuichen/app/portfolio-dashboard'
    for (const [, levelsUp] of SAMPLES) {
      // 模組位置換成 release，root 必須不動。
      const fromRelease = `file:///var/www/app/releases/abc-123/${'x/'.repeat(levelsUp)}entry.mjs`
      expect(resolveWorkspaceRoot(fromRelease, levelsUp)).toBe(
        '/home/chenkuichen/app/portfolio-dashboard'
      )
    }
  })

  it('舊寫法在 release 路徑下會把 root 指進 release——被修掉的那個形狀', () => {
    const fromRelease =
      'file:///var/www/app/releases/abc-123/agent-bridge-standalone/workers/snapshot-worker.mjs'
    expect(legacyRoot(fromRelease, 2)).toBe('/var/www/app/releases/abc-123')
    process.env.WORKSPACE_ROOT = '/home/chenkuichen/app/portfolio-dashboard'
    expect(resolveWorkspaceRoot(fromRelease, 2)).toBe('/home/chenkuichen/app/portfolio-dashboard')
  })

  it('從 symlink 路徑啟動又沒宣告 WORKSPACE_ROOT 時 fail closed', () => {
    // 這是全套裡唯一從被測進程**外面**觀察的一支。今天六支 unit 之所以安全，
    // 靠的是每支都宣告了 WORKSPACE_ROOT；拿掉那行，fallback 會把狀態根解成
    // /var/www/app/current，而 cleanup_releases 會刪舊 release —— 資料靜默消失。
    // 所以沒宣告時不能猜，要炸。
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ws-symlink-')))
    const real = path.join(root, 'releases', 'r1', 'scripts')
    mkdirSync(real, { recursive: true })
    const helper = path.join(process.cwd(), 'scripts', 'lib', 'workspace-root.mjs')
    writeFileSync(
      path.join(real, 'entry.mjs'),
      `import { resolveWorkspaceRoot } from ${JSON.stringify(helper)}\n` +
        `try { console.log('ROOT=' + resolveWorkspaceRoot(import.meta.url, 1)) }\n` +
        `catch (error) { console.log('THREW=' + error.message.slice(0, 40)) }\n`
    )
    symlinkSync(path.join(root, 'releases', 'r1'), path.join(root, 'current'))

    const env = { ...process.env }
    delete env.WORKSPACE_ROOT

    const viaSymlink = execFileSync(
      process.execPath,
      [path.join(root, 'current', 'scripts', 'entry.mjs')],
      { encoding: 'utf-8', env }
    )
    expect(viaSymlink.trim()).toContain('THREW=WORKSPACE_ROOT is required')

    // 直接走真實路徑不是部署情境，fallback 仍然適用（本機與測試不受影響）。
    const viaReal = execFileSync(process.execPath, [path.join(real, 'entry.mjs')], {
      encoding: 'utf-8',
      env,
    })
    expect(viaReal.trim()).toBe(`ROOT=${path.join(root, 'releases', 'r1')}`)

    // 有宣告時走 symlink 也正常。
    const declared = execFileSync(
      process.execPath,
      [path.join(root, 'current', 'scripts', 'entry.mjs')],
      { encoding: 'utf-8', env: { ...env, WORKSPACE_ROOT: root } }
    )
    expect(declared.trim()).toBe(`ROOT=${root}`)
  })

  it('空字串與純空白的 WORKSPACE_ROOT 視同未宣告', () => {
    const [url, levelsUp] = SAMPLES[0]
    for (const blank of ['', '   ']) {
      process.env.WORKSPACE_ROOT = blank
      expect(resolveWorkspaceRoot(url, levelsUp)).toBe(legacyRoot(url, levelsUp))
    }
  })

  describe('mac-mini SSD-only 模式：資料目錄已經宣告，狀態根就是它的上一層', () => {
    const release =
      'file:///ssd/runtime/portfolio-dashboard/releases/abc-123/agent-bridge-standalone/workers/snapshot-worker.mjs'

    beforeEach(() => {
      vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '/ssd/runtime/portfolio-dashboard/data')
    })
    afterEach(() => vi.unstubAllEnvs())

    it('不進 release，走不走 symlink 都一樣', () => {
      expect(resolveWorkspaceRoot(release, 2)).toBe('/ssd/runtime/portfolio-dashboard')
      const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ws-ssd-')))
      mkdirSync(path.join(root, 'r1'))
      symlinkSync(path.join(root, 'r1'), path.join(root, 'current'))
      expect(resolveWorkspaceRoot(release, 2, path.join(root, 'current'))).toBe(
        '/ssd/runtime/portfolio-dashboard'
      )
    })

    it('有宣告 WORKSPACE_ROOT 時仍以它為準', () => {
      process.env.WORKSPACE_ROOT = '/srv/state'
      expect(resolveWorkspaceRoot(release, 2)).toBe('/srv/state')
    })

    it.each(['', 'data'])('資料目錄是「%s」時不猜，直接拒絕', (dir) => {
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', dir)
      expect(() => resolveWorkspaceRoot(release, 2)).toThrow('absolute STORAGE_LOCAL_DATA_DIR')
    })
  })
})

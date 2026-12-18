// @vitest-environment node
// @ts-check
/**
 * systemd 會用 `node /var/www/app/current/scripts/<x>.mjs` 執行，而 `current` 是
 * 指向 `/var/www/app/releases/<uuid>-<sha>/` 的 symlink。`import.meta.url` 永遠是
 * 解析後的真實路徑，`process.argv[1]` 則是呼叫者打的那串，兩者不相等 —— 原本的
 * entry guard 因此跳過 `main()`，進程 exit 0 卻什麼都沒做。
 *
 * jcv-dev 上實際發生過：1 秒、零輸出、`ExecMainStatus=0`，systemd 看起來是乾淨的。
 *
 * 這支測試從被測進程**外面**觀察（鐵律 16）：真的建一條 symlink、真的 spawn 一個
 * node 進程走那條 symlink，看 stdout 有沒有東西。斷言函式回傳值抓不到這個形狀。
 */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// vitest 從 repo root 跑；用 cwd 解析比 import.meta.url 穩，後者會被 transform 影響。
const HELPER = join(process.cwd(), 'scripts', 'lib', 'is-main-module.mjs')

it.each([
  ['cron/run-collect-chips.mjs', /^Usage: run-collect-chips\.mjs /],
  ['pull-gcs-to-local.mjs', /^\{"error":"invalid-configuration"\}$/],
])('current/scripts/%s --bogus 會進入參數檢查', (script, message) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'current-cli-')))
  try {
    const release = join(root, 'releases', 'x')
    // 入口是實體檔，只讓 current 改變 argv 路徑。相依模組沿用工作樹。
    mkdirSync(join(release, 'scripts', 'cron'), { recursive: true })
    copyFileSync(join('scripts', script), join(release, 'scripts', script))
    for (const dir of ['api', 'src', 'scripts/lib']) {
      symlinkSync(join(process.cwd(), dir), join(release, dir), 'dir')
    }
    const runtime = 'scripts/vercel-api-server-runtime.mjs'
    symlinkSync(join(process.cwd(), runtime), join(release, runtime), 'file')
    symlinkSync(release, join(root, 'current'), 'dir')
    const entry = join(root, 'current', 'scripts', script)
    const result = spawnSync(process.execPath, [entry, '--bogus'], {
      cwd: root,
      env: { HOME: root },
      encoding: 'utf8',
      timeout: 10_000,
    })
    expect(result.error).toBeUndefined()
    expect({ status: result.status, stdout: result.stdout.trim(), stderr: result.stderr }).toEqual({
      status: 2,
      stdout: expect.stringMatching(message),
      stderr: '',
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function buildFixture() {
  // macOS 的 /var 本身是通往 /private/var 的 symlink，不先 realpath 的話
  // 「真實路徑」那一側也含 symlink，第三支測試會變成環境相依。
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'is-main-module-')))
  const real = join(root, 'releases', 'r1')
  mkdirSync(real, { recursive: true })
  writeFileSync(
    join(real, 'entry.mjs'),
    `import { isMainModule } from ${JSON.stringify(HELPER)}\n` +
      `if (isMainModule(import.meta.url)) console.log('MAIN_RAN')\n`
  )
  writeFileSync(
    join(real, 'entry-legacy.mjs'),
    "import { pathToFileURL } from 'node:url'\n" +
      "if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log('MAIN_RAN')\n"
  )
  const current = join(root, 'current')
  symlinkSync(real, current)
  return { root, real, current }
}

describe('isMainModule — symlink 化的 entry path', () => {
  it('走 symlink 呼叫時 main 仍然執行', () => {
    const { current } = buildFixture()
    const out = execFileSync(process.execPath, [join(current, 'entry.mjs')], { encoding: 'utf-8' })
    expect(out.trim()).toBe('MAIN_RAN')
  })

  it('直接走真實路徑呼叫時也執行', () => {
    const { real } = buildFixture()
    const out = execFileSync(process.execPath, [join(real, 'entry.mjs')], { encoding: 'utf-8' })
    expect(out.trim()).toBe('MAIN_RAN')
  })

  it('舊寫法在 symlink 下靜默空跑（這就是被修掉的形狀）', () => {
    const { current, real } = buildFixture()
    const viaSymlink = execFileSync(process.execPath, [join(current, 'entry-legacy.mjs')], {
      encoding: 'utf-8',
    })
    const viaReal = execFileSync(process.execPath, [join(real, 'entry-legacy.mjs')], {
      encoding: 'utf-8',
    })
    expect(viaSymlink.trim()).toBe('')
    expect(viaReal.trim()).toBe('MAIN_RAN')
  })
})

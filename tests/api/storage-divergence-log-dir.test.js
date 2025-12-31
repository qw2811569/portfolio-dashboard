// @ts-check

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_DIVERGENCE_LOG_DIR,
  resolveDivergenceLogDir,
  appendStorageDivergenceMetric,
} from '../../api/_lib/storage-divergence-log.js'
import { collectDivergenceSummary, collectStorageDiagnostics } from '../../api/__diag/storage.js'

describe('storage divergence log dir externalization (B3-b follow-up)', () => {
  const originalWorkspaceRoot = process.env.WORKSPACE_ROOT
  /** @type {string[]} */
  const tmpDirs = []

  function makeWorkspace(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    tmpDirs.push(dir)
    return dir
  }

  // 這一整組驗的是 `WORKSPACE_ROOT` 這一層的優先順序，所以要先把**更窄**的
  // `STORAGE_DIVERGENCE_LOG_DIR` 拿掉（`tests/setup.js` 會全域設它做 per-worker 隔離，
  // 而窄的贏寬的 —— 見 `resolveDivergenceLogDir()`）。不拿掉的話，
  // 下面每一條「WORKSPACE_ROOT 生效」的斷言都會量到 setup 的那個 tmpdir。
  const originalNarrowLogDir = process.env.STORAGE_DIVERGENCE_LOG_DIR

  // ⚠️ 每一條之前都要刪，不能只在 describe body 刪一次——下面的 afterEach 會把它
  // 還原回去，於是第二條之後又看得到它（實測是第三條紅：resolveDivergenceLogDir()
  // 量到 setup.js 的 tmpdir 而不是這條測試設的 WORKSPACE_ROOT）。
  beforeEach(() => {
    delete process.env.STORAGE_DIVERGENCE_LOG_DIR
  })

  afterEach(() => {
    if (originalNarrowLogDir === undefined) delete process.env.STORAGE_DIVERGENCE_LOG_DIR
    else process.env.STORAGE_DIVERGENCE_LOG_DIR = originalNarrowLogDir
    if (originalWorkspaceRoot === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = originalWorkspaceRoot
    // Leak-safe: remove every tmp dir even if an assertion above threw.
    while (tmpDirs.length) fs.rmSync(String(tmpDirs.pop()), { recursive: true, force: true })
  })

  it('falls back to the legacy code-relative default when WORKSPACE_ROOT is unset', () => {
    expect(resolveDivergenceLogDir({ env: {} })).toBe(DEFAULT_DIVERGENCE_LOG_DIR)
    expect(resolveDivergenceLogDir({ env: { WORKSPACE_ROOT: '   ' } })).toBe(
      DEFAULT_DIVERGENCE_LOG_DIR
    )
  })

  // 新的窄 override（issue #1069）：測試環境要能只把這一份 log 搬走，
  // 不能靠 WORKSPACE_ROOT——那個一設，knowledge / pending-decisions / trade-audit /
  // morning-note 的根目錄會一起被搬到空目錄。
  it('STORAGE_DIVERGENCE_LOG_DIR 優先於 WORKSPACE_ROOT（窄的贏寬的）', () => {
    expect(
      resolveDivergenceLogDir({
        env: { STORAGE_DIVERGENCE_LOG_DIR: '/narrow/logdir', WORKSPACE_ROOT: '/source/repo' },
      })
    ).toBe('/narrow/logdir')
  })

  it('STORAGE_DIVERGENCE_LOG_DIR 是空白時不算宣告，退回 WORKSPACE_ROOT', () => {
    expect(
      resolveDivergenceLogDir({
        env: { STORAGE_DIVERGENCE_LOG_DIR: '   ', WORKSPACE_ROOT: '/source/repo' },
      })
    ).toBe(path.join('/source/repo', 'logs'))
  })

  // 值照字面用（Codex #1264 R1 要求把語意寫死）：不 resolve、不展開 `~`。
  it('STORAGE_DIVERGENCE_LOG_DIR 照字面回傳：相對路徑不 resolve、`~` 不展開', () => {
    expect(resolveDivergenceLogDir({ env: { STORAGE_DIVERGENCE_LOG_DIR: 'rel/logs' } })).toBe(
      'rel/logs'
    )
    expect(resolveDivergenceLogDir({ env: { STORAGE_DIVERGENCE_LOG_DIR: '~/logs' } })).toBe(
      '~/logs'
    )
    expect(resolveDivergenceLogDir({ env: { STORAGE_DIVERGENCE_LOG_DIR: '  /abs/logs  ' } })).toBe(
      '/abs/logs'
    )
  })

  it('兩個都沒有時仍退回 code-relative 預設', () => {
    expect(resolveDivergenceLogDir({ env: { STORAGE_DIVERGENCE_LOG_DIR: '' } })).toBe(
      DEFAULT_DIVERGENCE_LOG_DIR
    )
  })

  it('routes to <WORKSPACE_ROOT>/logs when WORKSPACE_ROOT is set (release-cwd model)', () => {
    expect(resolveDivergenceLogDir({ env: { WORKSPACE_ROOT: '/source/repo' } })).toBe(
      path.join('/source/repo', 'logs')
    )
  })

  it('writer + collectDivergenceSummary agree via the process-env WORKSPACE_ROOT default', async () => {
    const workspace = makeWorkspace('divlog-roundtrip-')
    process.env.WORKSPACE_ROOT = workspace
    const now = new Date('2026-07-20T02:30:00Z')

    // Writer default logDir -> resolveDivergenceLogDir() -> <workspace>/logs.
    await appendStorageDivergenceMetric(
      { store: 'close-price', result: 'divergent', keyspace: 'CLOSE_PRICE' },
      { now }
    )

    // Proof the writer diverted to WORKSPACE_ROOT/logs (not the release-relative DEFAULT dir).
    // Asserted on the resolver value directly rather than "DEFAULT dir is empty": other suites
    // legitimately append to DEFAULT via the real writer default, so a global-empty assertion
    // would flake under full-suite pollution. The isolated-tmp round-trip below is the real proof
    // — the writer writes to exactly one logDir, so a hit here is a miss at DEFAULT.
    expect(resolveDivergenceLogDir()).toBe(path.join(workspace, 'logs'))
    expect(fs.existsSync(path.join(workspace, 'logs', 'storage-divergence-2026-07.jsonl'))).toBe(
      true
    )

    // Reader default logDir -> same resolver -> reads the just-written record back from the same
    // isolated tmp dir (fresh mkdtemp, no cross-suite records), proving writer==reader dir.
    const summary = collectDivergenceSummary({ now })
    expect(summary.tailWindowEntries).toBe(1)
    expect(summary.byStore['close-price']).toBe(1)
    expect(summary.byResult.divergent).toBe(1)
  })

  // ⚠️ 上面那條只驗 `WORKSPACE_ROOT` 那一層。窄 override 的 writer↔reader roundtrip
  // 一直沒有 witness——只驗 resolver 回什麼字串，不證明「writer 真的寫到那裡、
  // reader 真的從那裡讀回來」（Codex R66 · B5 到 10 的條件）。
  // 這裡**同時**給兩個 env 且指到不同目錄，證明贏的是窄的那個。
  it('narrow override 贏過 WORKSPACE_ROOT，而且 writer 與 reader 都走它', async () => {
    const workspace = makeWorkspace('divlog-wide-')
    const narrow = makeWorkspace('divlog-narrow-')
    process.env.WORKSPACE_ROOT = workspace
    process.env.STORAGE_DIVERGENCE_LOG_DIR = narrow
    const now = new Date('2026-07-20T02:30:00Z')

    await appendStorageDivergenceMetric(
      { store: 'tracked-stocks', result: 'divergent', keyspace: 'TRACKED_STOCKS' },
      { now }
    )

    // writer 寫進窄的那個，而且**沒有**寫進寬的那個
    expect(resolveDivergenceLogDir()).toBe(narrow)
    expect(fs.existsSync(path.join(narrow, 'storage-divergence-2026-07.jsonl'))).toBe(true)
    expect(fs.existsSync(path.join(workspace, 'logs', 'storage-divergence-2026-07.jsonl'))).toBe(
      false
    )

    // reader 走同一支 resolver，所以從窄的那個讀得回來
    const summary = collectDivergenceSummary({ now })
    expect(summary.tailWindowEntries).toBe(1)
    expect(summary.byStore['tracked-stocks']).toBe(1)
  })

  it('collectStorageDiagnostics resolves divergence from the INJECTED env, not process.env (DI contract + line-232 flow)', async () => {
    // process.env owns NO WORKSPACE_ROOT; the injected env argument owns it. A resolver that read
    // the process global (the pre-fix bug) would look in DEFAULT and never see this record.
    delete process.env.WORKSPACE_ROOT
    const workspace = makeWorkspace('divlog-di-')
    const now = new Date('2026-07-20T02:30:00Z')

    // Write to the injected workspace explicitly (the writer reads process.env, which is unset here,
    // so seed via an explicit logDir to model "records live under the injected workspace").
    await appendStorageDivergenceMetric(
      { store: 'divlog-di-probe', result: 'divergent' },
      { now, logDir: path.join(workspace, 'logs') }
    )

    const diagnostics = collectStorageDiagnostics({ WORKSPACE_ROOT: workspace }, { now })
    // Flows: line-205 default resolveDivergenceLogDir({ env }) -> line-232 logDir passthrough ->
    // collectDivergenceSummary reading <workspace>/logs. The unique store name is a clean
    // discriminator: DEFAULT-dir pollution never contains it.
    expect(diagnostics.divergenceSummary.byStore['divlog-di-probe']).toBe(1)
    expect(diagnostics.divergenceSummary.tailWindowEntries).toBe(1)
  })
})

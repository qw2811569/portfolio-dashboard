import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const notifyAlertMock = vi.hoisted(() => vi.fn(async () => ({ ok: true })))

vi.mock('../../scripts/notify-alert.mjs', () => ({
  notifyAlert: notifyAlertMock,
}))

process.env.WEBHOOK_TEST_MODE = '1'
// 2026-05-23 (R3, Codex R2 P3): pick a test-local high port so the
// "did `WEBHOOK_TEST_MODE` actually skip listen?" assertion doesn't
// collide with whatever is bound to the canonical port (3010) on the
// runner machine. On jcv-dev (production webhook host), port 3010 is
// always listening — using it for the negative assertion would always
// fail. Previous R2 fix reserved port 3911 via CI workflow env, which
// made a VM-global reservation; Codex flagged the future-collision
// risk. Picking inside the test keeps the choice self-contained.
const WEBHOOK_TEST_PORT = 54000 + Math.floor(Math.random() * 1000)
process.env.WEBHOOK_PORT = String(WEBHOOK_TEST_PORT)
// 2026-07-21: CI runs on the self-hosted jcv-dev runner, where /var/lib/jcv-deploy/v2-active now
// exists (the v2 release-model is active in production). The webhook reads DEPLOY_V2_ACTIVE from that
// marker at import time, which would silently route these legacy-path tests through the durable
// controller (they'd fail with "requires a full 40-character SHA"). Pin the marker to a path that
// never exists so DEPLOY_V2_ACTIVE is deterministically false here; durable-path tests opt in
// explicitly via dependencies.v2Active. Same rationale as the WEBHOOK_PORT override above.
process.env.DEPLOY_V2_MARKER = path.join(os.tmpdir(), 'jcv-deploy-v2-marker-absent-in-tests')

const {
  captureLegacyStashRecovery,
  checkDeepScanGate,
  enqueueDeployment,
  readDurableStateForHealth,
  recentDeployments,
  resolveLegacyStashRecovery,
  runDeployment,
} = await import('../../scripts/vm-deploy-webhook.mjs')

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const NOW = new Date('2026-05-14T00:00:00.000Z')
const tempDirs = []

function deploymentContext() {
  return {
    branch: 'main',
    commit: 'abcdef1234567890',
    delivery: 'delivery-123',
  }
}

function createDeploymentHarness({
  dirtyStdout = '',
  gate = { gated: false, reason: 'pass' },
  failCommandPrefix = '',
  stashShouldFail = false,
} = {}) {
  const commands = []
  const stashOid = 'a'.repeat(40)
  const runCommandImpl = vi.fn(async (command) => {
    commands.push(command)
    if (stashShouldFail && command.startsWith('git stash push')) {
      throw new Error('git stash failed')
    }
    if (failCommandPrefix && command.startsWith(failCommandPrefix)) {
      throw new Error(`${failCommandPrefix} failed`)
    }
  })
  const runCommandCapturedImpl = vi.fn(async (command) => {
    commands.push(command)
    if (command === 'git rev-parse --verify refs/stash') {
      return { stdout: `${stashOid}\n`, stderr: '', code: 0 }
    }
    if (command.startsWith('git stash list --format=')) {
      const stashCommand = commands.find((entry) => entry.startsWith('git stash push -u -m '))
      const stashLabel = stashCommand?.match(/-m '(.+)'$/)?.[1] || 'webhook-deploy-unknown'
      return {
        stdout: `${stashOid}\tstash@{0}\tOn main: ${stashLabel}\n${'b'.repeat(
          40
        )}\tstash@{1}\tOn main: other-stash\n`,
        stderr: '',
        code: 0,
      }
    }
    return { stdout: dirtyStdout, stderr: '', code: 0 }
  })
  const atomicDeployImpl = vi.fn(async () => {
    commands.push('atomicDeploy')
  })
  const checkDeepScanGateImpl = vi.fn(async () => gate)
  const scheduleWebhookReloadImpl = vi.fn((options) => {
    commands.push(`scheduleWebhookReload:${options.appName}`)
  })

  return {
    commands,
    dependencies: {
      runCommandImpl,
      runCommandCapturedImpl,
      atomicDeployImpl,
      checkDeepScanGateImpl,
      scheduleWebhookReloadImpl,
    },
    checkDeepScanGateImpl,
    scheduleWebhookReloadImpl,
  }
}

async function writeReport(report) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vm-deploy-webhook-'))
  tempDirs.push(dir)
  const reportPath = path.join(dir, 'latest.json')
  await writeFile(reportPath, JSON.stringify(report), 'utf8')
  return reportPath
}

describe('scripts/vm-deploy-webhook.mjs', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    notifyAlertMock.mockClear()
    notifyAlertMock.mockResolvedValue({ ok: true })
    recentDeployments.splice(0)
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('dormant compatibility preserves legacy dirty-worktree stash and continue', async () => {
    const { commands, dependencies } = createDeploymentHarness({
      dirtyStdout: ' M scripts/vm-deploy-webhook.mjs\n?? .tmp/deploy-note.txt\n',
    })

    await enqueueDeployment(deploymentContext(), dependencies)

    const stashCommand = commands.find((command) => command.startsWith('git stash push -u -m '))
    const pullIndex = commands.findIndex((command) => command.startsWith('git pull --ff-only '))

    expect(commands).toContain('git status --porcelain')
    expect(stashCommand).toEqual(expect.stringContaining('webhook-deploy-'))
    expect(stashCommand).toEqual(expect.stringContaining('delivery-123'))
    expect(stashCommand).toEqual(expect.stringContaining('abcdef1'))
    expect(commands.indexOf(stashCommand)).toBeGreaterThan(
      commands.indexOf('git status --porcelain')
    )
    expect(commands.indexOf(stashCommand)).toBeLessThan(pullIndex)
    expect(commands).toContain('git rev-parse --verify refs/stash')
    expect(
      commands.filter((command) => command.startsWith('git stash list --format='))
    ).toHaveLength(1)
    expect(commands).toContain('git stash drop stash@{0}')
    expect(commands.indexOf('git stash drop stash@{0}')).toBeGreaterThan(
      commands.indexOf('atomicDeploy')
    )
    expect(recentDeployments[0]).toMatchObject({
      status: 'succeeded',
      stashedAs: null,
      stashRecovery: {
        status: 'dropped',
        ref: 'a'.repeat(40),
        oid: 'a'.repeat(40),
        stashSelector: 'stash@{0}',
        command: null,
      },
    })
  })

  it('enqueueDeployment clean worktree does not stash', async () => {
    const { commands, dependencies } = createDeploymentHarness({ dirtyStdout: '' })

    await enqueueDeployment(deploymentContext(), dependencies)

    expect(commands).toContain('git status --porcelain')
    expect(commands.some((command) => command.startsWith('git stash push'))).toBe(false)
    expect(commands.some((command) => command.startsWith('git stash drop'))).toBe(false)
    expect(recentDeployments[0]).toMatchObject({
      status: 'succeeded',
      stashedAs: null,
    })
  })

  it('G7+G8 C1: deployment syncs nginx after service reload and before webhook self-reload', async () => {
    const { commands, dependencies } = createDeploymentHarness({ dirtyStdout: '' })

    await enqueueDeployment(deploymentContext(), dependencies)

    const syncCommand = commands.find((cmd) => cmd.includes('sync-nginx-podcast-cron.sh'))
    expect(syncCommand).toBeDefined()
    expect(syncCommand).toBe('bash deploy/sync-nginx-podcast-cron.sh')
    const serviceReloadIndex = commands.findIndex((cmd) => cmd.includes('startOrReload'))
    const syncIndex = commands.findIndex((cmd) => cmd.includes('sync-nginx-podcast-cron.sh'))
    const selfReloadIndex = commands.indexOf('scheduleWebhookReload:jcv-deploy-webhook')
    expect(syncIndex).toBeGreaterThan(serviceReloadIndex)
    expect(syncIndex).toBeLessThan(selfReloadIndex)
  })

  it('finishes cleanup and records success before scheduling webhook self-reload', async () => {
    const { commands, dependencies, scheduleWebhookReloadImpl } = createDeploymentHarness({
      dirtyStdout: '',
    })
    let recordAtSelfReload = null
    let successWasLoggedAtSelfReload = false
    scheduleWebhookReloadImpl.mockImplementation((options) => {
      commands.push(`scheduleWebhookReload:${options.appName}`)
      recordAtSelfReload = { ...recentDeployments[0] }
      successWasLoggedAtSelfReload = console.log.mock.calls.some(([message]) =>
        /\[deploy-webhook\] deployment #\d+ succeeded/u.test(message)
      )
    })

    await runDeployment(deploymentContext(), dependencies)

    const awaitedReload = commands.find((command) => command.includes('startOrReload'))
    const selfReloadIndex = commands.indexOf('scheduleWebhookReload:jcv-deploy-webhook')
    expect(awaitedReload).toContain('--only "jcv-api,agent-bridge"')
    expect(awaitedReload).not.toContain('jcv-api,agent-bridge,jcv-deploy-webhook')
    expect(commands.indexOf('bash deploy/sync-nginx-podcast-cron.sh')).toBeLessThan(selfReloadIndex)
    expect(commands.some((command) => command.startsWith('git stash'))).toBe(false)
    expect(recordAtSelfReload).toMatchObject({
      status: 'succeeded',
      finishedAt: NOW.toISOString(),
      stashedAs: null,
    })
    expect(successWasLoggedAtSelfReload).toBe(true)
  })

  it('legacy awaited reload keeps source identity when DEPLOY_RUNTIME_DIR is absent', async () => {
    const { dependencies } = createDeploymentHarness({ dirtyStdout: '' })
    await runDeployment(deploymentContext(), dependencies)

    const awaitedCall = dependencies.runCommandImpl.mock.calls.find(([command]) =>
      command.includes('startOrReload')
    )
    expect(awaitedCall).toBeDefined()
    expect(awaitedCall[1]).toEqual({ cwd: repoRoot })
    expect(awaitedCall[1].env).toBeUndefined()
  })

  it('G7+G8 C1: nginx sync script failure does NOT fail the deployment (non-fatal)', async () => {
    const { dependencies } = createDeploymentHarness({ dirtyStdout: '' })
    // Codex R2 D1 fix: mutate `runCommandImpl` (the production-facing key
    // in the dependency contract), not `runCommand`. Previous version
    // mutated the wrong key and the non-fatal catch was never exercised.
    const originalRunImpl = dependencies.runCommandImpl
    dependencies.runCommandImpl = vi.fn(async (cmd, opts) => {
      if (cmd.includes('sync-nginx-podcast-cron.sh')) {
        throw new Error('nginx sync failed (test stub)')
      }
      return originalRunImpl(cmd, opts)
    })

    await enqueueDeployment(deploymentContext(), dependencies)

    // The stubbed runCommandImpl should have been invoked with the sync
    // command, and the deployment should still have succeeded because the
    // webhook's try/catch downgrades sync failures to a log line.
    const syncCalls = dependencies.runCommandImpl.mock.calls.filter(([cmd]) =>
      cmd.includes('sync-nginx-podcast-cron.sh')
    )
    expect(syncCalls.length).toBe(1)
    expect(recentDeployments[0]).toMatchObject({ status: 'succeeded' })
  })

  it('checkDeepScanGate gates when the report has blocksDeploy=true', async () => {
    const reportPath = await writeReport({
      generatedAt: NOW.toISOString(),
      summary: { blocksDeploy: true, p0Count: 2 },
    })

    const gate = await checkDeepScanGate(reportPath)

    expect(gate).toMatchObject({
      gated: true,
      reason: expect.stringContaining('2 P0 problems'),
    })
  })

  it('checkDeepScanGate does not gate when the report has blocksDeploy=false', async () => {
    const reportPath = await writeReport({
      generatedAt: NOW.toISOString(),
      summary: { blocksDeploy: false },
    })

    const gate = await checkDeepScanGate(reportPath)

    expect(gate).toMatchObject({ gated: false, reason: 'pass' })
  })

  it('checkDeepScanGate does not gate when the report is stale', async () => {
    const staleDate = new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000)
    const reportPath = await writeReport({
      generatedAt: staleDate.toISOString(),
      summary: { blocksDeploy: true, p0Count: 2 },
    })

    const gate = await checkDeepScanGate(reportPath)

    expect(gate).toMatchObject({ gated: false, reason: 'stale-report' })
  })

  it('checkDeepScanGate does not gate when the report file is missing', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'vm-deploy-webhook-missing-'))
    tempDirs.push(dir)

    const gate = await checkDeepScanGate(path.join(dir, 'latest.json'))

    expect(gate).toMatchObject({ gated: false, reason: 'missing-report' })
  })

  it('reports no durable state without creating a missing state directory', async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), 'vm-deploy-health-readonly-'))
    tempDirs.push(parent)
    const root = path.join(parent, 'missing-state-root')

    expect(readDurableStateForHealth(root)).toBeNull()
    expect(existsSync(root)).toBe(false)
  })

  it('runDeployment marks deep-scan blocked deployments failed and skips deploy commands', async () => {
    const reason = 'deep-scan blocksDeploy=true (2 P0 problems @ 2026-05-14T00:00:00.000Z)'
    const { commands, dependencies } = createDeploymentHarness({
      gate: { gated: true, reason },
    })

    await expect(runDeployment(deploymentContext(), dependencies)).rejects.toThrow(
      /deep-scan gate blocked deploy/
    )

    expect(recentDeployments[0]).toMatchObject({
      status: 'failed',
      gatedBy: 'deep-scan',
      gateReason: reason,
      error: `blocked by deep-scan: ${reason}`,
    })
    expect(commands.some((command) => command.startsWith('git fetch '))).toBe(false)
    expect(commands.some((command) => command.startsWith('git pull '))).toBe(false)
    expect(commands.some((command) => command.startsWith('npm ci'))).toBe(false)
  })

  it('runDeployment notifies when the deep-scan gate blocks deploy', async () => {
    const reason = 'deep-scan blocksDeploy=true (1 P0 problems @ 2026-05-14T00:00:00.000Z)'
    const { dependencies } = createDeploymentHarness({
      gate: { gated: true, reason },
    })

    await expect(runDeployment(deploymentContext(), dependencies)).rejects.toThrow(
      /deep-scan gate blocked deploy/
    )

    expect(notifyAlertMock).toHaveBeenCalledTimes(1)
    expect(notifyAlertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/^webhook deploy #\d+ blocked by deep-scan gate$/u),
        severity: 'P1',
        dedupeKey: 'webhook-gate-block-abcdef1',
        labels: expect.arrayContaining(['ops-alert', 'P1', 'webhook-gate']),
        body: expect.stringContaining(reason),
      })
    )
  })

  it('runDeployment does not notify when the deep-scan gate passes', async () => {
    const { dependencies } = createDeploymentHarness({
      gate: { gated: false, reason: 'pass' },
    })

    await runDeployment(deploymentContext(), dependencies)

    expect(notifyAlertMock).not.toHaveBeenCalled()
  })

  it('runDeployment bypasses the deep-scan gate when the commit message has skip marker', async () => {
    const { commands, dependencies, checkDeepScanGateImpl } = createDeploymentHarness({
      gate: { gated: true, reason: 'would block' },
    })

    await runDeployment(
      {
        ...deploymentContext(),
        commitMessage: 'hotfix [skip deep-scan]',
      },
      dependencies
    )

    expect(checkDeepScanGateImpl).not.toHaveBeenCalled()
    expect(commands).toContain('git fetch origin main')
    expect(commands).toContain('atomicDeploy')
    expect(recentDeployments[0]).toMatchObject({
      status: 'succeeded',
      gatedBy: null,
      gateReason: null,
    })
  })

  it('runDeployment checks the deep-scan gate when the commit message has no skip marker', async () => {
    const { dependencies, checkDeepScanGateImpl } = createDeploymentHarness()

    await runDeployment(
      {
        ...deploymentContext(),
        commitMessage: 'regular deploy',
      },
      dependencies
    )

    expect(checkDeepScanGateImpl).toHaveBeenCalledTimes(1)
  })

  it('DEEP_SCAN_REPORT env var overrides the default report path', async () => {
    const customPath = '/tmp/custom-deep-scan-report.json'
    vi.stubEnv('DEEP_SCAN_REPORT', customPath)
    vi.resetModules()
    const mod = await import('../../scripts/vm-deploy-webhook.mjs')
    const { dependencies } = createDeploymentHarness({
      gate: { gated: false, reason: 'pass' },
    })
    const checkSpy = vi.fn().mockResolvedValue({ gated: false, reason: 'pass' })

    await mod.runDeployment(deploymentContext(), {
      ...dependencies,
      checkDeepScanGateImpl: checkSpy,
    })

    expect(checkSpy).toHaveBeenCalledWith(customPath)
  })

  it('aborts deploy and records failure when legacy git stash itself fails', async () => {
    const { commands, dependencies } = createDeploymentHarness({
      dirtyStdout: ' M src/foo.js\n',
      stashShouldFail: true,
      gate: { gated: false, reason: 'missing-report' },
    })

    await expect(runDeployment(deploymentContext(), dependencies)).rejects.toThrow(
      'git stash failed'
    )

    expect(recentDeployments[0]).toMatchObject({
      status: 'failed',
      stashedAs: null,
      error: 'git stash failed',
    })
    const pullIdx = commands.findIndex((command) => command.startsWith('git pull '))
    const stashIdx = commands.findIndex((command) => command.startsWith('git stash '))
    expect(stashIdx).toBeGreaterThanOrEqual(0)
    expect(pullIdx).toBe(-1)
    expect(commands.some((command) => command.startsWith('npm ci'))).toBe(false)
    expect(commands.some((command) => command === 'npm run build')).toBe(false)
    expect(commands).not.toContain('atomicDeploy')
    expect(commands.slice(stashIdx + 1)).toEqual([])
  })

  it('reports an immutable executable recovery ref when legacy deploy fails after stashing', async () => {
    const { commands, dependencies } = createDeploymentHarness({
      dirtyStdout: ' M src/foo.js\n',
      failCommandPrefix: 'git pull --ff-only',
    })

    await expect(runDeployment(deploymentContext(), dependencies)).rejects.toThrow(
      'git pull --ff-only failed'
    )

    expect(commands.some((command) => command.startsWith('git stash push'))).toBe(true)
    expect(commands).toContain('git rev-parse --verify refs/stash')
    expect(commands.some((command) => command.startsWith('git stash drop'))).toBe(false)
    expect(recentDeployments[0]).toMatchObject({
      status: 'failed',
      stashedAs: expect.stringContaining('webhook-deploy-'),
      stashRecovery: {
        status: 'recovery-required',
        ref: 'a'.repeat(40),
        oid: 'a'.repeat(40),
        stashSelector: null,
        command: expect.stringMatching(/^git -C '.+' stash apply a{40}$/u),
      },
    })
  })

  it('persists the legacy stash recovery ref in durable failed state', async () => {
    const stateRoot = await mkdtemp(path.join(os.tmpdir(), 'vm-deploy-stash-state-'))
    tempDirs.push(stateRoot)
    const { dependencies } = createDeploymentHarness({
      dirtyStdout: ' M src/foo.js\n',
      failCommandPrefix: 'git pull --ff-only',
    })

    await expect(
      runDeployment(
        { ...deploymentContext(), commit: 'c'.repeat(40) },
        { ...dependencies, stateRoot }
      )
    ).rejects.toThrow('git pull --ff-only failed')

    expect(readDurableStateForHealth(stateRoot)).toMatchObject({
      state: 'idle',
      lastOutcome: 'failed-legacy',
      error: {
        stashRecovery: {
          status: 'recovery-required',
          oid: 'a'.repeat(40),
          command: expect.stringMatching(/^git -C '.+' stash apply a{40}$/u),
        },
      },
    })
  })

  it('non-mock: the reported immutable stash OID restores the dirty file', async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), 'vm-deploy-stash-recovery-'))
    tempDirs.push(repoDir)
    execFileSync('git', ['init', '-q'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.email', 'codex-test@example.invalid'], { cwd: repoDir })
    execFileSync('git', ['config', 'user.name', 'Codex Test'], { cwd: repoDir })
    await writeFile(path.join(repoDir, 'tracked.txt'), 'baseline\n', 'utf8')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repoDir })
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: repoDir })
    await writeFile(path.join(repoDir, 'tracked.txt'), 'dirty user change\n', 'utf8')
    const label = 'webhook-deploy-recovery-tooth'
    execFileSync('git', ['stash', 'push', '-u', '-m', label], { cwd: repoDir })

    const recovery = await captureLegacyStashRecovery(
      { label },
      {
        repoDir,
        runCommandCapturedImpl: (command, options) =>
          import('../../scripts/vm-deploy-webhook.mjs').then((mod) =>
            mod.runCommandCaptured(command, options)
          ),
      }
    )

    expect(recovery.oid).toMatch(/^[0-9a-f]{40}$/u)
    expect(recovery.ref).toBe(recovery.oid)
    expect(recovery.command).toContain(recovery.oid)
    execFileSync('git', ['stash', 'apply', recovery.oid], { cwd: repoDir })
    expect(readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8')).toBe('dirty user change\n')
  })

  it('source-level: app.listen is gated by WEBHOOK_TEST_MODE env check', () => {
    const source = readFileSync(path.join(repoRoot, 'scripts/vm-deploy-webhook.mjs'), 'utf8')

    // Lock the guard pattern; future regressions to pathToFileURL entry-point
    // checks break under PM2 fork mode and should fail here.
    expect(source).toMatch(/if\s*\(\s*process\.env\.WEBHOOK_TEST_MODE\s*!==\s*['"]1['"]\s*\)/m)
    expect(source).not.toMatch(/import\.meta\.url\s*===\s*pathToFileURL/)
  })

  it('exposes runtime link and immutable control release on deploy health', () => {
    const source = readFileSync(path.join(repoRoot, 'scripts/vm-deploy-webhook.mjs'), 'utf8')
    expect(source).toContain('runtimeLink: DEPLOY_RUNTIME_DIR')
    expect(source).toContain('controlRelease: DEPLOY_REPO_DIR')
  })

  it('runtime: module imported with WEBHOOK_TEST_MODE=1 does NOT bind the webhook PORT', async () => {
    const port = Number(process.env.WEBHOOK_PORT || 3010)
    await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.on('connect', () => {
        socket.end()
        reject(
          new Error(`port ${port} is listening - WEBHOOK_TEST_MODE=1 failed to skip app.listen`)
        )
      })
      socket.on('error', (err) => {
        if (err?.code === 'ECONNREFUSED') resolve()
        else reject(err)
      })
    })
  })

  it('surfaces a failed self-reload on the top-level record (Codex R2 #1 minimum)', async () => {
    const { dependencies, scheduleWebhookReloadImpl } = createDeploymentHarness({ dirtyStdout: '' })
    // Drive the failure path the way a non-zero pm2 exit would, through the real onOutcome wiring.
    scheduleWebhookReloadImpl.mockImplementation(({ onOutcome }) => {
      onOutcome?.({ status: 'failed', reason: 'pm2-nonzero-exit', exitCode: 1 })
      return { status: 'scheduled' }
    })

    await runDeployment(deploymentContext(), dependencies)

    // ops-snapshot copies only the top-level status; nested selfReload is dropped there and the
    // array itself is not restart-durable. Full durability/consumer wiring is fix ⑥. The minimum is
    // that the top-level record does not keep saying "succeeded" after the handoff failed.
    // Reverting `record.status = 'self-reload-failed'` leaves this 'succeeded'.
    expect(recentDeployments[0].status).toBe('self-reload-failed')
    expect(recentDeployments[0].selfReload).toMatchObject({
      status: 'failed',
      reason: 'pm2-nonzero-exit',
    })
  })
})

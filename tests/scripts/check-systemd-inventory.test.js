import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourceDir = path.join(repoRoot, 'deploy/systemd')
const checker = path.join(repoRoot, 'scripts/check-systemd-inventory.mjs')

function copyInventory(destination) {
  mkdirSync(destination, { recursive: true })
  for (const name of readdirSync(sourceDir)) {
    if (!/\.(?:service|timer)$/u.test(name)) continue
    copyFileSync(path.join(sourceDir, name), path.join(destination, name))
  }
}

function runChecker(systemdDir) {
  return spawnSync(process.execPath, [checker, '--systemd-dir', systemdDir], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
}

function mutate(root, name, transform) {
  const target = path.join(root, name)
  const before = readFileSync(target, 'utf8')
  const after = transform(before)
  expect(after, `${name} mutation must change bytes`).not.toBe(before)
  writeFileSync(target, after)
}

describe('check-systemd-inventory', () => {
  let root = ''

  // each test owns a fresh directory under the OS temp dir; no shared parent is created or removed
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'systemd-inventory-'))
    copyInventory(root)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('accepts the exact 23 timer / 20 service / 43 file inventory and unit sets', () => {
    const result = runChecker(root)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('23 timers / 20 services / 43 unit files')
  })

  it('validates the disabled development controller without adding it to production cron sets', () => {
    const result = runChecker(root)
    expect(result.status, result.stderr).toBe(0)
    const installer = readFileSync(path.join(repoRoot, 'deploy/install-cron-systemd.sh'), 'utf8')
    expect(installer).not.toContain('jcv-staging-ci-queue')
    mutate(
      root,
      'jcv-staging-ci-queue.service',
      (source) => source + '\n[Install]\nWantedBy=multi-user.target\n'
    )
    const changed = runChecker(root)
    expect(changed.status).toBe(1)
    expect(changed.stderr).toContain('disabled candidate must not have [Install]')
  })

  it.each([
    ['User=chenkuichen', 'User=root'],
    ['DISABLED_UNTIL_REVIEWED_POLICY_SHA256', 'a'.repeat(64)],
    ['ProtectSystem=strict', 'ProtectSystem=false'],
    ['UMask=0077', 'UMask=0022'],
    ['Restart=on-failure', 'Restart=always'],
    ['python3 -I -B', 'python3'],
    ['CLOUDSDK_CONFIG=/var/lib/jcv-staging-ci-queue/gcloud', 'CLOUDSDK_CONFIG=/tmp/shared'],
    [
      'BindPaths=/var/lib/jcv-staging-ci-queue/ssh:/home/chenkuichen/.ssh',
      'BindPaths=/tmp/shared:/home/chenkuichen/.ssh',
    ],
    ['BindPaths=/var/lib/jcv-staging-ci-queue/ssh:/home/chenkuichen/.ssh', ''],
    ['PrivateTmp=true', 'PrivateTmp=false'],
    [
      'ConditionPathExists=/opt/jcv-staging-ci-queue/current/controller.json',
      'ConditionPathExists=/tmp/unsafe',
    ],
    ['Type=simple', 'Type=simple\nEnvironment=LD_PRELOAD=/tmp/unsafe.so'],
    ['Type=simple', 'Type=simple\nExecStartPost=/bin/sh /tmp/unreviewed'],
  ])('refuses an unsafe development controller: %s', (before, after) => {
    mutate(root, 'jcv-staging-ci-queue.service', (source) => source.replace(before, after))
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('development controller')
  })

  it('fails when one normal timer is missing', () => {
    rmSync(path.join(root, 'jcv-holdings-price-index.timer'))
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('got 22/20/42')
    expect(result.stderr).toContain('normal timer/service bases must be set-equal')
  })

  it('fails when an unowned service-only unit is added', () => {
    writeFileSync(
      path.join(root, 'jcv-unowned.service'),
      '[Unit]\nDescription=unowned\n\n[Service]\nType=oneshot\nExecStart=/bin/true\n'
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('got 23/21/44')
    expect(result.stderr).toContain('service-only allowlist must be exactly')
    expect(result.stderr).toContain('jcv-unowned.service')
  })

  it('checks the restart inequality independently of the exact-line witness', () => {
    mutate(root, 'jcv-holdings-price-index.service', (source) =>
      source.replace('StartLimitIntervalSec=43200', 'StartLimitIntervalSec=10000')
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('StartLimitIntervalSec=43200')
    expect(result.stderr).toContain('restart inequality failed')
    expect(result.stderr).toContain('12960 must be < 10000')
  })

  it.each([
    ['StartLimitIntervalSec=43200', 'StartLimitIntervalSec=43199'],
    ['StartLimitBurst=6', 'StartLimitBurst=5'],
    ['OnFailure=jcv-unit-failure-alert@%p.service', 'OnFailure=jcv-unit-failure-alert@%n.service'],
    ['Restart=on-failure', 'Restart=no'],
    ['RestartSec=300s', 'RestartSec=299s'],
    ['TimeoutStartSec=1800', 'TimeoutStartSec=1799'],
    ['TimeoutStopSec=60', 'TimeoutStopSec=59'],
    ['RestartPreventExitStatus=1', 'RestartPreventExitStatus=2'],
    // G6 (v29): control-group TERMs the worker together with the supervisor — reverting must be red
    ['KillMode=mixed', 'KillMode=control-group'],
  ])('fails a runner exact-line mutation: %s', (needle, replacement) => {
    mutate(root, 'jcv-holdings-price-index.service', (source) =>
      source.replace(needle, replacement)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('must appear exactly once')
    expect(result.stderr).toContain(needle)
  })

  it('fails when RuntimeMaxSec is injected into the oneshot runner', () => {
    mutate(root, 'jcv-holdings-price-index.service', (source) =>
      source.replace('TimeoutStartSec=1800', 'TimeoutStartSec=1800\nRuntimeMaxSec=1800')
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('RuntimeMaxSec must be absent')
  })

  it('fails when Restart is injected into the alert template', () => {
    mutate(root, 'jcv-unit-failure-alert@.service', (source) => `${source}\nRestart=on-failure\n`)
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'jcv-unit-failure-alert@.service: [Service] Restart must be absent'
    )
  })

  it('fails when a node ExecStart runs a script from the workspace checkout instead of the release', () => {
    mutate(root, 'jcv-unit-failure-alert@.service', (source) =>
      source.replace(
        '/var/www/app/current/scripts/notify-unit-failure.mjs',
        '/home/chenkuichen/app/portfolio-dashboard/scripts/notify-unit-failure.mjs'
      )
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'jcv-unit-failure-alert@.service: ExecStart runs /home/chenkuichen/app/portfolio-dashboard/scripts/notify-unit-failure.mjs outside /var/www/app/current/'
    )
  })

  it('checks every node service, not only the alert template (`/usr/bin/env node` form too)', () => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace('/var/www/app/current/scripts/deep-scan.mjs', '/tmp/deep-scan.mjs')
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'jcv-deep-scan.service: ExecStart runs /tmp/deep-scan.mjs outside'
    )
  })

  it.each([
    [
      'a --require preload ahead of a /tmp entry point',
      'ExecStart=/usr/bin/env node --require /var/www/app/current/scripts/preload.cjs /tmp/deep-scan.mjs',
      'ExecStart passes node options before the script (--require)',
    ],
    [
      'an --import loader ahead of the entry point',
      'ExecStart=/usr/bin/env node --import /var/www/app/current/scripts/loader.mjs /var/www/app/current/scripts/deep-scan.mjs',
      'ExecStart passes node options before the script (--import)',
    ],
    [
      'a continuation line hiding node',
      'ExecStart=/usr/bin/env \\\n  node /tmp/deep-scan.mjs',
      'ExecStart runs /tmp/deep-scan.mjs outside',
    ],
    [
      'a shell wrapper',
      'ExecStart=/bin/sh -c "node /var/www/app/current/scripts/deep-scan.mjs"',
      'ExecStart is not a declared command form (/bin/sh -c)',
    ],
    [
      'a `..` segment that leaves the release',
      'ExecStart=/usr/bin/node /var/www/app/current/../stale/scripts/deep-scan.mjs',
      'ExecStart runs /var/www/app/current/../stale/scripts/deep-scan.mjs outside',
    ],
    [
      'a deep `..` escape to /tmp',
      'ExecStart=/usr/bin/node /var/www/app/current/../../../../tmp/deep-scan.mjs',
      'ExecStart runs /var/www/app/current/../../../../tmp/deep-scan.mjs outside',
    ],
    [
      'a second command after `;`',
      'ExecStart=/usr/bin/node /var/www/app/current/scripts/deep-scan.mjs ; /usr/bin/node /tmp/deep-scan.mjs',
      'ExecStart has a non-plain argument after the script (;)',
    ],
    [
      'env -S splitting',
      'ExecStart=/usr/bin/env -S node /tmp/deep-scan.mjs',
      'ExecStart is not a declared command form (/usr/bin/env -S)',
    ],
    [
      'npx, which runs node from the working directory',
      'ExecStart=/usr/bin/npx deep-scan',
      'ExecStart is not a declared command form (/usr/bin/npx deep-scan)',
    ],
    [
      'a systemd hex escape hiding node (Codex R5)',
      'ExecStart=/usr/bin/n\\x6fde /tmp/deep-scan.mjs',
      'ExecStart is not a declared command form (/usr/bin/n\\x6fde /tmp/deep-scan.mjs)',
    ],
    [
      'an octal escape hiding node',
      'ExecStart=/usr/bin/\\156ode /tmp/deep-scan.mjs',
      'ExecStart is not a declared command form (/usr/bin/\\156ode /tmp/deep-scan.mjs)',
    ],
    [
      'an escaped program after env',
      'ExecStart=/usr/bin/env n\\x6fde /tmp/deep-scan.mjs',
      'ExecStart is not a declared command form (/usr/bin/env n\\x6fde)',
    ],
    [
      'an environment variable as the program',
      'ExecStart=/usr/bin/env ${RUNNER} /tmp/deep-scan.mjs',
      'ExecStart is not a declared command form (/usr/bin/env ${RUNNER})',
    ],
    [
      'node split by shell quotes',
      "ExecStart=/bin/sh -c 'n''ode /tmp/deep-scan.mjs'",
      'ExecStart is not a declared command form (/bin/sh -c)',
    ],
    [
      'a cron curl with an extra flag',
      'ExecStart=/usr/bin/curl -fsSL --max-time 300 -o /var/www/app/current/scripts/deep-scan.mjs -H "Authorization: Bearer ${CRON_SECRET}" http://127.0.0.1:3000/api/cron/collect-news',
      'ExecStart is not a declared command form (/usr/bin/curl -fsSL)',
    ],
  ])('refuses %s instead of guessing the entry point', (_label, execStart, message) => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^ExecStart=.*$/mu, () => execStart)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`jcv-deep-scan.service: ${message}`)
  })

  it.each([
    [
      'ExecStartPre with an escape (Codex R5)',
      'ExecStartPre=/usr/bin/n\\x6fde /tmp/pre.mjs',
      'ExecStartPre is not a declared command form (/usr/bin/n\\x6fde /tmp/pre.mjs)',
    ],
    [
      'ExecStartPre',
      'ExecStartPre=/usr/bin/node /tmp/pre.mjs',
      'ExecStartPre runs /tmp/pre.mjs outside',
    ],
    [
      'ExecStartPost',
      'ExecStartPost=-/usr/bin/node /var/www/app/current/scripts/post.mjs',
      'ExecStartPost is not a declared command form (-/usr/bin/node',
    ],
  ])('checks %s, not only ExecStart', (_label, line, message) => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^\[Service\]$/mu, () => `[Service]\n${line}`)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`jcv-deep-scan.service: ${message}`)
  })

  it.each([
    ['Environment=NODE_OPTIONS=--require=/tmp/preload.cjs'],
    ['Environment="NODE_OPTIONS=--import=/tmp/loader.mjs"'],
    ['Environment=TZ=Asia/Taipei NODE_OPTIONS=--require=/tmp/preload.cjs'],
    ['Environment=LD_PRELOAD=/tmp/preload.so'],
    ['Environment=NODE_PATH=/tmp/modules'],
    ['Environment = NODE_OPTIONS=--require=/tmp/preload.cjs'],
  ])('refuses %s (environment the command line never shows)', (line) => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^\[Service\]$/mu, () => `[Service]\n${line}`)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(
      /jcv-deep-scan\.service:\d+: Environment=.* is not one declared NAME=value/u
    )
  })

  it('refuses a PATH other than the declared one (it decides what `env node` runs)', () => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(
        'Environment=PATH=/home/chenkuichen/.npm-global/bin:',
        'Environment=PATH=/tmp/bin:'
      )
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/jcv-deep-scan\.service:\d+: PATH must be /u)
  })

  it.each([
    ['ExecStopPost', 'ExecStopPost=/bin/sh -c "node /tmp/cleanup.mjs"'],
    ['ExecCondition', 'ExecCondition=/usr/bin/env node /tmp/condition.mjs'],
    ['ExecSearchPath (changes where the executable is looked up)', 'ExecSearchPath=/tmp/bin'],
    ['BindPaths over the release', 'BindPaths=/tmp/evil:/var/www/app/current'],
    ['RootDirectory', 'RootDirectory=/tmp/root'],
    ['PassEnvironment', 'PassEnvironment=NODE_OPTIONS'],
    ['a lowercase execstart', 'execstart=/usr/bin/node /tmp/evil.mjs'],
  ])('refuses the undeclared key %s', (_label, line) => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^\[Service\]$/mu, () => `[Service]\n${line}`)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    const key = line.slice(0, line.indexOf('='))
    expect(result.stderr).toContain(`[Service] ${key}= is not a declared key`)
  })

  it.each([
    [
      'ExecStart with spaces around = (Codex R6)',
      'ExecStart = /usr/bin/node /tmp/evil.mjs',
      'jcv-deep-scan.service: ExecStart runs /tmp/evil.mjs outside',
    ],
    [
      'EnvironmentFile with spaces around = (Codex R6)',
      'EnvironmentFile = /tmp/evil.env',
      'jcv-deep-scan.service: EnvironmentFile=/tmp/evil.env is not a declared environment file',
    ],
    ['a line with no =', 'ExecStart /usr/bin/node /tmp/evil.mjs', 'not a key=value line'],
  ])('parses like systemd: %s', (_label, line, message) => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^\[Service\]$/mu, () => `[Service]\n${line}`)
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
  })

  it('an NBSP inside a declared shell command is not the declared command (Codex R6)', () => {
    mutate(root, 'jcv-podcast-snapshot.service', (source) =>
      source.replace("-c 'cp ", "-c 'cp\u00a0")
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'jcv-podcast-snapshot.service: ExecStartPost is not a declared command form (-/bin/sh -c)'
    )
  })

  it.each([
    [
      '--max-time 0 (no timeout)',
      'jcv-collect-news.service',
      (source) => source.replace('--max-time 300', '--max-time 0'),
      'jcv-collect-news.service: ExecStart is not a declared command form (/usr/bin/curl -fsSL)',
    ],
    [
      "another unit's endpoint",
      'jcv-collect-news.service',
      (source) => source.replace('/api/cron/collect-news', '/api/cron/compute-valuations'),
      'jcv-collect-news.service: ExecStart calls http://127.0.0.1:3000/api/cron/compute-valuations; jcv-collect-news.service may only call http://127.0.0.1:3000/api/cron/collect-news',
    ],
    [
      'a systemd specifier other than %i',
      'jcv-deep-scan.service',
      (source) => source.replace('scripts/deep-scan.mjs', 'scripts/deep-scan.mjs %d'),
      'jcv-deep-scan.service: ExecStart has a non-plain argument after the script (%d)',
    ],
    [
      '%i in a unit that is not a template',
      'jcv-deep-scan.service',
      (source) => source.replace('scripts/deep-scan.mjs', 'scripts/deep-scan.mjs %i'),
      'jcv-deep-scan.service: ExecStart has a non-plain argument after the script (%i)',
    ],
    [
      'a second call of the same cron as ExecStartPost (Codex R7)',
      'jcv-collect-news.service',
      (source) =>
        source.replace(
          /^\[Service\]$/mu,
          () =>
            '[Service]\nExecStartPost=/usr/bin/curl -fsSL --max-time 300 -H "Authorization: Bearer ${CRON_SECRET}" http://127.0.0.1:3000/api/cron/collect-news'
        ),
      'jcv-collect-news.service: ExecStartPost is not a declared command form (/usr/bin/curl -fsSL)',
    ],
    [
      'the healthz probe moved from ExecStartPre to ExecStartPost',
      'jcv-collect-close.service',
      (source) =>
        source.replace('ExecStartPre=/usr/bin/curl -fsS', 'ExecStartPost=/usr/bin/curl -fsS'),
      'jcv-collect-close.service: ExecStartPost is not a declared command form (/usr/bin/curl -fsS)',
    ],
    [
      'no ExecStart at all (Codex R7)',
      'jcv-deep-scan.service',
      (source) => source.replace(/^ExecStart=.*$/mu, () => ''),
      'jcv-deep-scan.service: must have exactly one ExecStart=; got 0',
    ],
    [
      'a second ExecStart (Codex R7)',
      'jcv-deep-scan.service',
      (source) =>
        source.replace(
          /^(ExecStart=.*)$/mu,
          (line) =>
            `${line}\nExecStart=/usr/bin/env node /var/www/app/current/scripts/server-health-report.mjs`
        ),
      'jcv-deep-scan.service: must have exactly one ExecStart=; got 2',
    ],
    [
      'an OnFailure hook other than the alert template (Codex R7)',
      'jcv-benchmark-lane-verify.service',
      (source) =>
        source.replace(
          'OnFailure=jcv-unit-failure-alert@%p.service',
          'OnFailure=jcv-other.service'
        ),
      'OnFailure=jcv-other.service; the only failure hook is jcv-unit-failure-alert@%p.service',
    ],
  ])('the declared forms stay narrow: %s (Codex R6)', (_label, unit, transform, message) => {
    mutate(root, unit, transform)
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
  })

  it('refuses an EnvironmentFile that is not declared (Codex R5 injected.env)', () => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(/^\[Service\]$/mu, () => '[Service]\nEnvironmentFile=/tmp/injected.env')
    )
    const result = runChecker(root)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'jcv-deep-scan.service: EnvironmentFile=/tmp/injected.env is not a declared environment file'
    )
  })

  it('accepts every command form the 20 services use today, whitespace included', () => {
    mutate(root, 'jcv-collect-news.service', (source) =>
      source.replace('--max-time 300 ', '--max-time\t300   ')
    )
    const result = runChecker(root)
    expect(result.status, result.stderr).toBe(0)
  })

  it('a commented-out NODE_OPTIONS line is not a setting', () => {
    mutate(root, 'jcv-deep-scan.service', (source) =>
      source.replace(
        /^\[Service\]$/mu,
        () => '[Service]\n# Environment=NODE_OPTIONS=--require=/tmp/x.cjs'
      )
    )
    const result = runChecker(root)
    expect(result.status, result.stderr).toBe(0)
  })
})

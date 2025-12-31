#!/usr/bin/env python3
"""Resident root watchdog: read-only P2/P4 guard, claim lease and owned CI drain.

Runs as jcv-ci-watchdog.service (Type=simple, Restart=always, WatchdogSec) and
loops every five seconds; there is deliberately no timer. Each pass samples P2
(unit file hash, InvocationID, MainPID, NRestarts, MemoryCurrent, local health)
and the policy's P4 units read-only, plus host MemAvailable, and stores the
sample in the root private state where the gateway reads it as the claim
baseline. With an active claim it applies the same ci_fence.decide policy as
the reconciler: lost heartbeat, deadline, observer loss, or a guard breach.
A breach or any probe failure drains only the owned CI task. The watchdog never
starts, stops, restarts or reconfigures P2 or P4: its only systemctl writes are
`stop --no-block` of the identity-checked task unit and `start --no-block` of
jcv-ci-reconcile.service. Without its policy file it stays not-ready, so no
claim is admitted. Thresholds are an initial policy, not a coexistence proof.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import sys
import time
import urllib.error
import urllib.request
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_fence  # noqa: E402
from ci_fence import Refused  # noqa: E402

INTERVAL = 5
MIB = 1024 ** 2
P2_MEMORY_LIMIT = 512 * MIB
P2_MEMORY_OVER_BASELINE = 256 * MIB
P2_MEMORY_SECONDS = 30
HOST_MIN_AVAILABLE = 2 * 1024 ** 3
HOST_SECONDS = 10
HEALTH_FAILURES = 2
RECONCILE_EVERY = 15
UNIT = re.compile(r'[A-Za-z0-9@._-]{1,120}\.service')
IDENTITY = ('unitSha256', 'invocationId', 'mainPid', 'nRestarts')
SHOWN = ['ActiveState', 'SubState', 'MainPID', 'InvocationID', 'NRestarts', 'MemoryCurrent', 'FragmentPath']


def gateway():
    """The sibling reconcile module from the same sealed bundle (observe/stop/trigger)."""
    import importlib.util
    path = Path(__file__).resolve().with_name('staging-ci-reconcile.py')
    loaded = sys.modules.get('staging_ci_reconcile')
    if loaded is not None and Path(loaded.__file__).resolve() == path:
        return loaded
    spec = importlib.util.spec_from_file_location('staging_ci_reconcile', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    sys.modules['staging_ci_reconcile'] = module
    return module


def notify(message):
    """sd_notify without libsystemd: WATCHDOG=1 keeps systemd's watchdog satisfied."""
    address = os.environ.get('NOTIFY_SOCKET')
    if not address:
        return False
    if address.startswith('@'):
        address = '\0' + address[1:]
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM | socket.SOCK_CLOEXEC) as sock:
        sock.connect(address)
        sock.sendall(message.encode())
    return True


def load_policy(layout):
    try:
        policy, _ = ci_fence.read_json(layout.watchdog_policy, 1 << 16, layout)
    except FileNotFoundError:
        raise Refused('watchdog-not-ready', 'watchdog policy is not installed') from None
    p2 = policy.get('p2') if isinstance(policy, dict) else None
    p4 = policy.get('p4') if isinstance(policy, dict) else None
    if not isinstance(policy, dict) or set(policy) != {'schemaVersion', 'p2', 'p4'} or policy['schemaVersion'] != 1 or \
            not isinstance(p2, dict) or set(p2) != {'unit', 'healthUrl'} or not isinstance(p2['unit'], str) or \
            not UNIT.fullmatch(p2['unit']) or not isinstance(p2['healthUrl'], str) or \
            not re.fullmatch(r'http://127\.0\.0\.1:[0-9]{1,5}/[A-Za-z0-9/_.-]*', p2['healthUrl']) or \
            not isinstance(p4, dict) or set(p4) != {'units'} or not isinstance(p4['units'], list) or \
            not all(isinstance(unit, str) and UNIT.fullmatch(unit) for unit in p4['units']) or \
            len(set(p4['units'])) != len(p4['units']):
        raise Refused('watchdog-not-ready', 'watchdog policy is incomplete')
    return policy


def unit_identity(execute, unit):
    """Read-only unit identity; any unreadable field is a probe failure."""
    shown = execute(['/usr/bin/systemctl', 'show', unit, '--property=' + ','.join(SHOWN)], 10)
    fields = dict(x.split('=', 1) for x in shown.stdout.splitlines() if '=' in x)
    if shown.returncode or not set(SHOWN) <= set(fields) or not fields['FragmentPath'].startswith('/'):
        raise OSError('unit identity unreadable: ' + unit)
    memory = fields['MemoryCurrent']
    return {'activeState': fields['ActiveState'], 'subState': fields['SubState'],
            'mainPid': int(fields['MainPID']), 'invocationId': fields['InvocationID'],
            'nRestarts': int(fields['NRestarts']),
            'memoryCurrent': int(memory) if memory.isdigit() else None,
            'unitSha256': hashlib.sha256(Path(fields['FragmentPath']).read_bytes()).hexdigest()}


def health(url):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url, timeout=3) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (OSError, ValueError):
        return None


def mem_available(layout):
    for line in (layout.proc / 'meminfo').read_text().splitlines():
        if line.startswith('MemAvailable:'):
            return int(line.split()[1]) * 1024
    raise OSError('MemAvailable missing')


def identity_of(sample_part):
    return {key: sample_part.get(key) for key in IDENTITY}


class Watchdog:
    def __init__(self, layout=None, execute=None, probe_health=health, recon=None, bundle_sha256=None):
        self.layout = layout or ci_fence.DEFAULT
        self.recon = recon or gateway()
        self.execute = execute or self.recon.execute
        self.probe_health = probe_health
        self.bundle_sha256 = bundle_sha256
        self.previous = None
        self.last_reconcile = None

    def sample(self, claim):
        now = ci_fence.boottime()
        prev = self.previous or {}
        baseline = (claim or {}).get('p2Baseline') or {}
        result = {'schemaVersion': 1, 'bootId': ci_fence.current_boot(self.layout), 'boottime': now,
                  'utc': ci_fence.utc_now(), 'pid': os.getpid(), 'bundleSha256': self.bundle_sha256,
                  'ready': False, 'reason': None, 'probeError': None, 'p2': None, 'p4': None, 'host': None,
                  'healthFailStreak': 0, 'memoryOverSince': None, 'hostLowSince': None, 'healthyStreak': 0,
                  'breach': None}
        try:
            policy = load_policy(self.layout)
        except Refused as refusal:
            result['reason'] = refusal.detail
            return result
        try:
            p2 = unit_identity(self.execute, policy['p2']['unit'])
            p2['health'] = self.probe_health(policy['p2']['healthUrl'])
            p4 = {unit: unit_identity(self.execute, unit) for unit in policy['p4']['units']}
            host = {'memAvailableBytes': mem_available(self.layout)}
        except (OSError, ValueError, KeyError) as error:
            result.update(reason='probe-failure', probeError=type(error).__name__)
            return result
        result.update(p2=p2, p4=p4, host=host)
        result['healthFailStreak'] = 0 if p2['health'] == 200 else prev.get('healthFailStreak', 0) + 1
        base_memory = (baseline.get('p2') or {}).get('memoryCurrent')
        memory = p2['memoryCurrent']
        over = memory is None or memory >= P2_MEMORY_LIMIT or \
            isinstance(base_memory, int) and memory > base_memory + P2_MEMORY_OVER_BASELINE
        result['memoryOverSince'] = (prev.get('memoryOverSince') or now) if over else None
        low = host['memAvailableBytes'] < HOST_MIN_AVAILABLE
        result['hostLowSince'] = (prev.get('hostLowSince') or now) if low else None
        healthy = p2['activeState'] == 'active' and p2['subState'] == 'running' and p2['health'] == 200 and \
            not over and not low
        result['ready'] = healthy
        result['reason'] = None if healthy else 'p2-or-host-unhealthy'
        result['healthyStreak'] = prev.get('healthyStreak', 0) + 1 if healthy else 0
        return result

    @staticmethod
    def breach(sample, claim):
        """Guard verdict against the claim's own baseline; None only when everything matches."""
        if sample['probeError'] is not None or sample['p2'] is None:
            return 'probe-failure' if sample['probeError'] is not None else 'policy-missing'
        baseline = claim.get('p2Baseline') or {}
        if not isinstance(baseline.get('p2'), dict) or identity_of(sample['p2']) != identity_of(baseline['p2']):
            return 'p2-identity'
        if sample['healthFailStreak'] >= HEALTH_FAILURES:
            return 'p2-health'
        if sample['memoryOverSince'] is not None and sample['boottime'] - sample['memoryOverSince'] >= P2_MEMORY_SECONDS:
            return 'p2-memory'
        if sample['hostLowSince'] is not None and sample['boottime'] - sample['hostLowSince'] >= HOST_SECONDS:
            return 'host-memory'
        expected = baseline.get('p4') if isinstance(baseline.get('p4'), dict) else {}
        if set(expected) != set(sample['p4']) or any(
                identity_of(sample['p4'][unit]) != identity_of(expected[unit]) for unit in expected):
            return 'p4-identity'
        return None

    def reconcile_soon(self, actions):
        now = ci_fence.boottime()
        if self.last_reconcile is None or now - self.last_reconcile >= RECONCILE_EVERY:
            self.last_reconcile = now
            actions.append({'reconcile': self.recon.trigger_reconcile()})

    def step(self):
        actions = []
        boot = ci_fence.current_boot(self.layout)
        try:
            state = ci_fence.load_state(self.layout)
        except Refused:
            state = None
        same_boot = state is not None and state['bootId'] == boot
        claim = state['claim'] if same_boot else None
        live = claim is not None and claim['phase'] not in ('CLEAN',)
        sample = self.sample(claim if live else None)
        if live:
            sample['breach'] = self.breach(sample, claim)
        ci_fence.write_atomic(self.layout.watchdog, ci_fence.canonical(sample), 0o600)
        self.previous = sample
        if live and claim['phase'] != 'DRAINING':
            observed = self.recon.observe(self.layout, claim, None, boot)
            observed.pop('slotFree', None)  # only a slot holder may judge prepare liveness
            if sample['breach'] is not None:
                observed['guardBreach'] = sample['breach']
            decision = ci_fence.decide(claim, ci_fence.boottime(), observed)
            if decision is not None:
                moved, stop = ci_fence.apply_decision(self.layout, decision, observed=observed)
                actions.append({'decision': list(decision[:2]), 'committed': moved is not None})
                if stop and moved is not None:
                    actions.append({'stop': self.recon.stop_owned(claim['task'])})
                self.reconcile_soon(actions)
        if not same_boot or not state['bootReconciled'] or live and claim['phase'] in ('DRAINING', 'TERMINAL'):
            self.reconcile_soon(actions)
        return sample, actions

    def run(self, iterations=None, interval=INTERVAL):
        notify('READY=1')
        count = 0
        next_tick = time.monotonic()
        while iterations is None or count < iterations:
            try:
                sample, actions = self.step()
                if actions:
                    print(json.dumps({'utc': sample['utc'], 'breach': sample['breach'], 'actions': actions}),
                          flush=True)
            except Exception as error:  # Unknown pass: no WATCHDOG ping, so systemd restarts us.
                print(json.dumps({'error': type(error).__name__}), flush=True)
                count += 1
                time.sleep(interval)
                continue
            notify('WATCHDOG=1')
            count += 1
            next_tick += interval
            time.sleep(max(0, next_tick - time.monotonic()))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iterations', type=int)
    args = parser.parse_args(argv)
    if os.geteuid() != 0:
        print(json.dumps({'refused': 'root required'}))
        return 2
    recon = gateway()
    bundle = recon.sealed_self(ci_fence.DEFAULT)
    Watchdog(recon=recon, bundle_sha256=bundle.name).run(args.iterations)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

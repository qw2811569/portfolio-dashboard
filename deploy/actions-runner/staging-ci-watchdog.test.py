#!/usr/bin/env python3
"""Resident watchdog witnesses: P2/P4 read-only guard, lease policy, owned CI drain.

Fixture-only (fake systemd and health); thresholds are the initial policy, not
a coexistence measurement. The P2 unit is only ever read: every assertion that
a breach drained CI also asserts no systemctl write touched P2 or P4.
"""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import ci_fence  # noqa: E402


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gateway_tests = load('gateway_fixture', 'staging-ci-reconcile.test.py')
recon = gateway_tests.recon
cleanup_tests = gateway_tests.cleanup_tests
watchdog = load('staging_ci_watchdog', 'staging-ci-watchdog.py')
NOT_ROOT = unittest.skipIf(os.geteuid() == 0, 'static fixture tests never run as root')
P2 = 'jcv-agent-bridge-test.service'
P4 = ['jcv-imap-a.service', 'jcv-imap-b.service', 'jcv-imap-c.service']
MIB = 1024 ** 2


class Probes:
    """Fake read-only systemd show for P2/P4; everything else goes to the fixture host."""

    def __init__(self, root):
        self.root = root
        self.calls = []
        self.fail = False
        self.status = 200
        self.units = {}
        for index, unit in enumerate([P2, *P4]):
            path = root.base / 'etc/systemd/system' / unit
            path.write_text('[Service]\nExecStart=/bin/true # {}\n'.format(unit))
            self.units[unit] = {'ActiveState': 'active', 'SubState': 'running', 'MainPID': str(9354 + index),
                                'InvocationID': 'inv-' + str(index), 'NRestarts': '0',
                                'MemoryCurrent': str(44 * MIB), 'FragmentPath': str(path)}

    def __call__(self, argv, timeout=30):
        argv = list(argv)
        self.calls.append(argv)
        if argv[:2] == ['/usr/bin/systemctl', 'show'] and argv[2] in self.units:
            if self.fail:
                return gateway_tests.done(argv, 1)
            return gateway_tests.done(argv, 0, ''.join(k + '=' + v + '\n' for k, v in self.units[argv[2]].items()))
        return self.root.host.execute(argv, min(timeout, 30))

    def health(self, _url):
        return self.status

    def writes_to_guarded_units(self):
        logged = self.root.host.logged() + self.calls
        return [x for x in logged if x[0] == '/usr/bin/systemctl' and x[1] != 'show' and
                any(unit in x for unit in [P2, *P4])]


@NOT_ROOT
class WatchdogTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        names = mock.patch.multiple(cleanup_tests, TASK=cleanup_tests.TASK, UNIT=cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = gateway_tests.Root(temp.name)
        for patch in self.root.patches():
            patch.start()
            self.addCleanup(patch.stop)
        self.probes = Probes(self.root)
        # Whole seconds keep exact threshold steps across float precision boundaries,
        # while staying on the real boot's timeline for the resident child witnesses.
        self.clock = [float(int(ci_fence.boottime()))]
        clock = mock.patch.object(ci_fence, 'boottime', lambda: self.clock[0])
        clock.start()
        self.addCleanup(clock.stop)
        self.meminfo(8 * 1024 ** 3)
        self.root.layout.watchdog.unlink()  # only the watchdog itself may produce samples now
        self.dog = watchdog.Watchdog(layout=self.root.layout, execute=self.probes, probe_health=self.probes.health,
                                     recon=recon, bundle_sha256=self.root.bundle.name)

    def meminfo(self, available):
        (self.root.host.proc / 'meminfo').write_text('MemTotal: 16000000 kB\nMemAvailable: {} kB\n'
                                                     .format(available // 1024))

    def policy(self):
        self.root.write_private(self.root.layout.watchdog_policy, {
            'schemaVersion': 1, 'p2': {'unit': P2, 'healthUrl': 'http://127.0.0.1:9528/api/health'},
            'p4': {'units': P4}})

    def step(self, seconds=5):
        self.clock[0] += seconds
        return self.dog.step()

    def settle(self):
        self.policy()
        for _ in range(3):
            sample, _ = self.step()
        self.assertTrue(sample['ready'] and sample['healthyStreak'] >= 3, sample)

    def running(self, worker=True):
        """Claim with the watchdog baseline, then a RUNNING allocation with a live observer."""
        self.settle()
        answer = self.root.call('claim', **self.root.claim_fields())
        self.assertTrue(answer['accepted'], answer['refusal'])
        h = self.root.host
        h.prepare()
        h.add_unit()
        h.state['jcv-ci-run-' + self.root.task + '.service'] = {'LoadState': 'loaded', 'ActiveState': 'active'}
        (h.cgroup / ('system.slice/' + h.unit) / 'cgroup.procs').write_text('4321\n' if worker else '')
        (h.proc / '4321').mkdir(exist_ok=True)
        (h.proc / '4321/comm').write_text('Runner.Worker\n')
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=self.clock[0] + 600)

    def renew(self):
        claim = self.root.state()['claim']
        answer = self.root.call('renew', seq=claim['seq'] + 1)
        self.assertTrue(answer['accepted'], answer['refusal'])

    def claim(self):
        return self.root.state()['claim']

    def stops(self):
        return [x for x in self.root.host.logged() if x[:2] == ['/usr/bin/systemctl', 'stop']]

    def assertDrainedOwnOnly(self, reason):
        claim = self.claim()
        self.assertEqual((claim['phase'], claim['drainReason']), ('DRAINING', reason))
        self.assertEqual(self.stops(), [['/usr/bin/systemctl', 'stop', '--no-block', self.root.host.unit]])
        self.assertEqual(self.probes.writes_to_guarded_units(), [])

    def test_without_policy_the_guard_is_not_ready_and_claims_refuse(self):
        for _ in range(4):
            sample, _ = self.step()
        self.assertFalse(sample['ready'])
        self.assertEqual(sample['healthyStreak'], 0)
        answer = self.root.call('claim', **self.root.claim_fields())
        self.assertEqual(answer['refusal']['code'], 'watchdog-not-ready')

    def test_only_a_settled_healthy_guard_admits_a_claim_and_becomes_its_baseline(self):
        self.policy()
        self.step()
        answer = self.root.call('claim', **self.root.claim_fields())
        self.assertEqual(answer['refusal']['code'], 'watchdog-not-ready')  # one sample is not settled
        self.step()
        self.step()
        answer = self.root.call('claim', **self.root.claim_fields())
        self.assertTrue(answer['accepted'], answer['refusal'])
        baseline = self.claim()['p2Baseline']
        self.assertEqual(baseline['p2']['mainPid'], 9354)
        self.assertEqual(sorted(baseline['p4']), sorted(P4))
        self.assertEqual(baseline['p2']['unitSha256'],
                         hashlib.sha256((self.root.base / 'etc/systemd/system' / P2).read_bytes()).hexdigest())

    def test_two_failed_health_probes_drain_only_the_owned_task(self):
        self.running()
        self.probes.status = 503
        self.renew()
        self.step()
        self.assertEqual(self.claim()['phase'], 'RUNNING')  # one failure is tolerated
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:p2-health')

    def test_p2_identity_change_drains(self):
        for field, value in [('InvocationID', 'restarted'), ('NRestarts', '1'), ('MainPID', '1')]:
            with self.subTest(field=field):
                self.setUp()
                self.running()
                self.probes.units[P2][field] = value
                self.renew()
                self.step()
                self.assertDrainedOwnOnly('p2-guard:p2-identity')

    def test_p2_unit_file_change_drains(self):
        self.running()
        (self.root.base / 'etc/systemd/system' / P2).write_text('[Service]\nExecStart=/bin/false\n')
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:p2-identity')

    def test_p2_memory_over_threshold_for_thirty_seconds(self):
        self.running()
        self.probes.units[P2]['MemoryCurrent'] = str(44 * MIB + 300 * MIB)  # > baseline + 256 MiB
        for _ in range(6):  # 25 seconds over: still within the window
            self.renew()
            self.step()
            self.assertEqual(self.claim()['phase'], 'RUNNING')
        self.renew()
        self.step()  # 30 seconds over
        self.assertDrainedOwnOnly('p2-guard:p2-memory')

    def test_p2_memory_recovering_resets_the_window(self):
        self.running()
        for value in [600, 600, 40, 600, 600, 600]:
            self.probes.units[P2]['MemoryCurrent'] = str(value * MIB)
            self.renew()
            self.step()
        self.assertEqual(self.claim()['phase'], 'RUNNING')

    def test_host_memory_low_for_ten_seconds(self):
        self.running()
        self.meminfo(1024 ** 3)
        self.renew()
        self.step()
        self.renew()
        self.step()
        self.assertEqual(self.claim()['phase'], 'RUNNING')
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:host-memory')

    def test_probe_failure_fails_closed(self):
        self.running()
        self.probes.fail = True
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:probe-failure')

    def test_policy_removed_mid_claim_fails_closed(self):
        self.running()
        self.root.layout.watchdog_policy.unlink()
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:policy-missing')

    def test_p4_identity_drift_drains(self):
        self.running()
        self.probes.units[P4[1]]['InvocationID'] = 'moved'
        self.renew()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:p4-identity')

    def test_lost_heartbeat_running_with_worker_is_fenced_not_killed(self):
        self.running(worker=True)
        for _ in range(13):  # 65 seconds without a renew
            self.step()
        claim = self.claim()
        self.assertEqual((claim['phase'], claim['drainReason'], claim['workerObserved']),
                         ('FENCED_RUNNING', 'heartbeat-lost', True))
        self.assertEqual(self.stops(), [])
        self.assertEqual(self.root.call('renew', seq=claim['seq'] + 1)['refusal']['code'], 'phase')
        for _ in range(110):  # past the root-approved run deadline
            self.step()
        self.assertDrainedOwnOnly('deadline')

    def test_lost_heartbeat_running_without_worker_drains(self):
        self.running(worker=False)
        for _ in range(13):
            self.step()
        self.assertDrainedOwnOnly('heartbeat-lost')

    def test_lost_heartbeat_before_run_drains_without_any_stop(self):
        self.settle()
        self.assertTrue(self.root.call('claim', **self.root.claim_fields())['accepted'])
        for _ in range(13):
            sample, actions = self.step()
        self.assertEqual(self.claim()['phase'], 'DRAINING')
        self.assertEqual(self.stops(), [])
        self.assertIn(['/usr/bin/systemctl', 'start', '--no-block', 'jcv-ci-reconcile.service'],
                      self.root.host.logged())

    def test_fenced_running_keeps_its_guard(self):
        self.running(worker=True)
        for _ in range(13):
            self.step()
        self.assertEqual(self.claim()['phase'], 'FENCED_RUNNING')
        self.probes.status = 500
        self.step()
        self.step()
        self.assertDrainedOwnOnly('p2-guard:p2-health')

    def test_dead_watchdog_is_a_failed_probe_for_the_reconciler(self):
        self.running(worker=True)
        holder = os.open(self.root.host.lock, os.O_RDONLY)  # the observer holds the slot
        self.addCleanup(os.close, holder)
        import fcntl
        fcntl.flock(holder, fcntl.LOCK_EX)
        self.clock[0] += 31  # no watchdog pass for longer than the stale limit
        self.renew()
        recon.reconcile_pass(self.root.layout, 'timer')
        self.assertDrainedOwnOnly('p2-guard:watchdog-stale')

    def test_resident_loop_notifies_systemd_from_a_real_child(self):
        self.policy()
        sock_path = self.root.base / 'notify.sock'
        server = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        server.bind(str(sock_path))
        server.settimeout(30)
        self.addCleanup(server.close)
        spec = self.root.base / 'watchdog-child.json'
        spec.write_text(json.dumps({'base': str(self.root.base), 'task': self.root.task}))
        child = subprocess.Popen([sys.executable, '-B', __file__, '--child', str(spec)],
                                 env=dict(os.environ, NOTIFY_SOCKET=str(sock_path)),
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: child.poll() is None and child.kill())
        messages = [server.recv(64).decode() for _ in range(3)]
        child.communicate(timeout=60)
        self.assertEqual(child.returncode, 0)
        self.assertEqual(messages, ['READY=1', 'WATCHDOG=1', 'WATCHDOG=1'])
        sample = json.loads(self.root.layout.watchdog.read_text())
        self.assertTrue(sample['ready'])
        self.assertEqual(sample['healthyStreak'], 2)

    def test_sigkilled_watchdog_restarts_and_the_new_process_fences_the_lost_lease(self):
        """A real resident process is killed; a fresh one (what Restart=always starts) carries on alone."""
        self.settle()
        self.assertTrue(self.root.call('claim', **self.root.claim_fields())['accepted'])
        spec = self.root.base / 'watchdog-child.json'

        def start(iterations):
            spec.write_text(json.dumps({'base': str(self.root.base), 'task': self.root.task,
                                        'iterations': iterations, 'interval': 0.1}))
            child = subprocess.Popen([sys.executable, '-B', __file__, '--child', str(spec)],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            self.addCleanup(lambda: child.poll() is None and child.kill())
            return child

        def sample_of(pid):
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                try:
                    sample = json.loads(self.root.layout.watchdog.read_text())
                except (FileNotFoundError, ValueError):
                    sample = {}
                if sample.get('pid') == pid:
                    return sample
                time.sleep(0.05)
            self.fail('no sample from pid {}'.format(pid))

        first = start(None)  # resident: loops until killed
        sample_of(first.pid)
        first.kill()  # SIGKILL mid-loop; nothing of it survives but its atomic sample
        first.communicate(timeout=10)
        self.assertEqual(self.claim()['phase'], 'CLAIMED')  # its lease was still valid while it ran
        json.loads(self.root.layout.watchdog.read_text())  # never a torn sample
        real_now = time.clock_gettime(time.CLOCK_BOOTTIME)
        self.root.force(leaseDeadline=real_now - 1)  # the controller stopped renewing meanwhile
        second = start(2)
        out, err = second.communicate(timeout=60)
        self.assertEqual(second.returncode, 0, err)
        restarted = json.loads(self.root.layout.watchdog.read_text())
        self.assertEqual(restarted['pid'], second.pid)
        self.assertEqual((self.claim()['phase'], self.claim()['drainReason']), ('DRAINING', 'heartbeat-lost'))
        self.assertLess(restarted['healthyStreak'], recon.HEALTHY_STREAK)  # a fresh guard must settle again
        with mock.patch.object(ci_fence, 'boottime', lambda: restarted['boottime']):
            with self.assertRaises(ci_fence.Refused) as caught:
                recon.watchdog_ready(self.root.layout, restarted['bootId'], self.root.bundle.name)
        self.assertEqual(caught.exception.code, 'watchdog-not-ready')
        self.assertEqual(self.probes.writes_to_guarded_units(), [])


@NOT_ROOT
class ClockIsolationTests(unittest.TestCase):
    def test_memory_window_across_a_boottime_precision_boundary(self):
        """The original seven-step witness must pass even with a fractional uptime seed."""
        script = """
import json
import runpy
import sys
import unittest
from unittest import mock

fixture = runpy.run_path(sys.argv[1])
case = fixture['WatchdogTests']('test_p2_memory_over_threshold_for_thirty_seconds')

def snapshot():
    # Emit the persisted artifacts before unittest removes the disposable root.
    print(json.dumps({'sample': json.loads(case.root.layout.watchdog.read_text()),
                      'claim': json.loads(case.root.layout.state.read_text())['claim']}))

case.tearDown = snapshot
# The fourth over-limit step crosses 2**17; a fractional += 5 clock loses
# its low bit there and measures the seventh step as 29.999999999985448 s.
with mock.patch.object(fixture['ci_fence'], 'boottime', return_value=131040.00000000001):
    result = unittest.TextTestRunner(verbosity=2).run(unittest.TestSuite([case]))
raise SystemExit(not result.wasSuccessful())
"""
        child = subprocess.run([sys.executable, '-B', '-c', script, str(Path(__file__).resolve())],
                               capture_output=True, text=True, timeout=60)
        self.assertEqual(child.returncode, 0, child.stdout + child.stderr)
        self.assertIn('Ran 1 test', child.stderr)
        self.assertNotIn('skipped', child.stderr)
        persisted = json.loads(child.stdout)
        sample, claim = persisted['sample'], persisted['claim']
        self.assertEqual(claim['p2Baseline']['p2']['memoryCurrent'], 44 * MIB)
        self.assertEqual(sample['p2']['memoryCurrent'], 344 * MIB)
        self.assertIsNotNone(sample['memoryOverSince'])
        self.assertEqual(sample['boottime'] - sample['memoryOverSince'], 30)
        self.assertEqual((claim['phase'], claim['drainReason']), ('DRAINING', 'p2-guard:p2-memory'))


def child_main(spec):
    spec = json.loads(Path(spec).read_text())
    os.umask(0o022)
    root = gateway_tests.Root(spec['base'], spec['task'], fresh=False)
    for patch in root.patches():
        patch.start()
    probes = Probes(root)
    (root.host.proc / 'meminfo').write_text('MemAvailable: 8000000 kB\n')
    dog = watchdog.Watchdog(layout=root.layout, execute=probes, probe_health=probes.health, recon=recon,
                            bundle_sha256=root.bundle.name)
    dog.run(iterations=spec.get('iterations', 2), interval=spec.get('interval', 0.2))
    raise SystemExit(0)


if __name__ == '__main__':
    if sys.argv[1:2] == ['--child']:
        child_main(sys.argv[2])
    unittest.main()

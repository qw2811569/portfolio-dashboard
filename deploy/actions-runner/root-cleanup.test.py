#!/usr/bin/env python3
"""Static fault injection for task cleanup and installer rollback.

Temporary trees stand in for /var/lib, /etc/systemd/system, /proc and /sys, and
a fake systemd/umount answers subprocess calls. This is GO-static evidence only:
it does not show real loop devices, cgroups, mount namespaces or systemd. Never
run as root; a missed patch must hit EACCES instead of a host path.
"""

import ast
import re
import errno
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
CONTROLLER = HERE.parent.parent / 'scripts/with-heavy-slot.py'


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


cleanup = load('cleanup_ci_task', 'cleanup-ci-task.py')
installer = load('install_ci_services', 'install-ci-services.py')
preparer = load('prepare_ci_task', 'prepare-ci-task.py')
from ci_artifacts import tree_digest  # noqa: E402
import ci_fence  # noqa: E402  (the same module object the helpers above imported)
BOOT = Path('/proc/sys/kernel/random/boot_id').read_text().strip()


def fence_fixture(base, lock):
    """A reconciled persistent root state for this boot, as the reconciler leaves it."""
    layout = ci_fence.Layout(root=base, trusted_uid=os.getuid(), lock=lock)
    layout.state_dir.mkdir(parents=True, exist_ok=True)
    layout.private.mkdir(exist_ok=True)
    layout.private.chmod(0o700)
    layout.boot_id_path.parent.mkdir(parents=True, exist_ok=True)
    if not layout.boot_id_path.exists():  # a reattaching child keeps a simulated boot
        layout.boot_id_path.write_text(BOOT + '\n')
    if not layout.state_lock.exists():
        layout.state_lock.touch(mode=0o600)
        layout.state_lock.chmod(0o600)
    if not layout.state.exists():
        info = os.stat(lock)
        state = dict(ci_fence.new_state(BOOT, epoch=1), revision=1, bootReconciled=True,
                     lockIdentity=[info.st_dev, info.st_ino])
        ci_fence.write_atomic(layout.state, ci_fence.canonical(state), 0o600)
        ci_fence.publish(layout, ci_fence.summary(layout, state, BOOT))
    return layout

TASK = 'task-0001-abc'
UNIT = 'jcv-heavy-task-' + TASK + '.service'
UNIT_TEXT = '[Service]\nExecStart=/usr/bin/python3 /bundle/ci-task.py\n'
NOT_ROOT = unittest.skipIf(os.geteuid() == 0, 'static fixture tests never run as root')


def sha(data):
    return hashlib.sha256(data if isinstance(data, bytes) else data.encode()).hexdigest()


def done(argv, code=0, out=''):
    return subprocess.CompletedProcess(argv, code, out, '')


class Host:
    """Fake host: proc/sys trees, systemd unit table, mount table, loop devices."""

    def __init__(self, base):
        """Builds the fixture, or reattaches to one a killed child process left behind."""
        self.base = base
        self.proc = base / 'proc'
        self.cgroup = base / 'sys/fs/cgroup'
        self.loops = base / 'sys/block'
        self.tasks = base / 'var/lib/jcv-ci/tasks'
        self.lock = base / 'run/jcv-heavy/slot.lock'
        self.units = base / 'etc/systemd/system'
        self.other_units = [base / 'etc/systemd/system.control', base / 'run/systemd/system.control',
                            base / 'run/systemd/transient', base / 'run/systemd/system']
        self.bundle = base / 'opt/jcv-ci/artifacts' / ('a' * 64)
        self.task = self.tasks / TASK
        for path in [self.cgroup, self.loops, self.tasks, self.lock.parent, self.units, self.bundle,
                     *self.other_units]:
            path.mkdir(parents=True, exist_ok=True)
        (self.bundle / 'ci-task.py').write_text('reviewed\n')
        self.lock.touch()
        self.layout = fence_fixture(base, self.lock)
        self.state_dir = self.layout.state_dir
        self.intent = self.layout.intent  # persistent private journals, not /run
        self.fence = self.layout.fence
        for who in ['self', '1']:
            (self.proc / who / 'ns').mkdir(parents=True, exist_ok=True)
            for kind in ['mnt', 'cgroup', 'pid']:
                if not os.path.lexists(self.proc / who / 'ns' / kind):
                    os.symlink(kind + ':[4026531840]', self.proc / who / 'ns' / kind)
        self.state = {}
        self.mounts = []
        self.calls = []
        self.detached = []
        self.umount_code = self.stop_code = self.reload_code = 0
        self.stop_leaves_group = False
        self.autoclear = True
        self.write_mountinfo()

    def write_mountinfo(self):
        rows = ['1 0 8:1 / / rw shared:1 - ext4 /dev/sda1 rw']
        for number, (point, source, *device) in enumerate(self.mounts, 100):
            device = device[0] if device else '7:' + source[9:] if source.startswith('/dev/loop') else '8:1'
            rows.append(f'{number} 1 {device} / {point.replace(" ", chr(92) + "040")} rw,nosuid,nodev '
                        f'shared:{number} - ext4 {source} rw')
        (self.proc / 'self/mountinfo').write_text('\n'.join(rows) + '\n')

    def set_group(self, group, populated):
        directory = self.cgroup / group.lstrip('/')
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'cgroup.events').write_text(f'populated {populated}\nfrozen 0\n')

    def add_unit(self, active='active', text=UNIT_TEXT):
        path = self.units / UNIT
        path.write_text(text)
        group = '/system.slice/' + UNIT
        self.state[UNIT] = {'LoadState': 'loaded', 'ActiveState': active, 'Result': 'success',
                            'ControlGroup': group if active == 'active' else '',
                            'FragmentPath': str(path), 'DropInPaths': ''}
        if active == 'active':
            self.set_group(group, '1')

    def attach(self, loop, backing):
        directory = self.loops / loop / 'loop'
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'backing_file').write_text(backing + '\n')
        (self.loops / loop / 'dev').write_text('7:' + loop[4:] + '\n')

    def detach(self, name, number, image_id):
        self.detached.append((name, number, image_id))
        (self.loops / name / 'loop/backing_file').unlink()

    def image_id(self):
        info = os.lstat(self.task / 'disk.img')
        return info.st_dev, info.st_ino

    def fence_body(self, task=TASK):
        unit = 'jcv-heavy-task-' + task + '.service'
        return (json.dumps({'schemaVersion': 1, 'task': task, 'unit': unit}, sort_keys=True) + '\n').encode()

    def mount(self, point, loop='loop7', backing=None):
        self.attach(loop, backing or str(self.task / 'disk.img'))
        self.mounts.append([str(point), '/dev/' + loop])
        self.write_mountinfo()

    def prepare(self, unit_hash=True, image=True, root=True, policy=True, extra=()):
        self.task.mkdir(mode=0o700)
        allocation = {'schemaVersion': 1, 'task': TASK, 'unit': UNIT, 'root': str(self.task / 'root'),
                      'image': str(self.task / 'disk.img'), 'bundle': str(self.bundle),
                      'unitSha256': sha(UNIT_TEXT) if unit_hash else None}
        (self.task / 'allocation.json').write_text(json.dumps(allocation))
        if policy:
            (self.task / 'policy').mkdir()
            for name in ['admission.json', 'task.json', 'probe.py']:
                (self.task / 'policy' / name).write_text('{}\n')
        if image:
            (self.task / 'disk.img').write_bytes(b'\0' * 4096)
            os.chmod(self.task / 'disk.img', 0o600)
        if root:
            (self.task / 'root').mkdir()
        for name in ['prepared.json', 'terminal.json', *extra]:
            (self.task / name).write_text('{"started": false}\n')
        return allocation

    def own_intent(self, unit=UNIT):
        self.intent.write_text(json.dumps({'unit': unit}))
        os.chmod(self.intent, 0o600)

    def execute(self, argv, timeout):
        self.calls.append(list(argv))
        assert 0 < timeout <= 30, timeout
        if argv[0] == '/usr/bin/umount':
            assert argv[1:2] == ['--no-canonicalize'] and '-l' not in argv and '--lazy' not in argv
            if self.umount_code:
                return done(argv, self.umount_code)
            source = next(m[1] for m in self.mounts if m[0] == argv[2])
            self.mounts = [m for m in self.mounts if m[0] != argv[2]]
            if self.autoclear and not any(m[1] == source for m in self.mounts):
                (self.loops / source[5:] / 'loop/backing_file').unlink()
            self.write_mountinfo()
            return done(argv)
        assert argv[0] == '/usr/bin/systemctl', argv
        command, unit = argv[1], (argv[2] if len(argv) > 2 else None)
        state = self.state.get(unit)
        if command == 'show':
            shown = state or {'LoadState': 'not-found', 'ActiveState': 'inactive', 'ControlGroup': '',
                              'FragmentPath': '', 'DropInPaths': ''}
            return done(argv, 0, ''.join(f'{k}={shown.get(k, "")}\n' for k in cleanup.SHOWN))
        if command == 'stop':
            if state is None:
                return done(argv, 5)
            if self.stop_code:
                return done(argv, self.stop_code)
            group = state['ControlGroup']
            if state['ActiveState'] == 'active':
                state['ActiveState'] = 'inactive'
            if group and not self.stop_leaves_group:
                shutil.rmtree(self.cgroup / group.lstrip('/'))
            state['ControlGroup'] = ''  # systemd hides the path once inactive
            return done(argv)
        if command == 'reset-failed':
            state['ActiveState'] = 'inactive'
            return done(argv)
        if command == 'daemon-reload':
            for name in list(self.state):
                if not (self.units / name).exists() and self.state[name]['ActiveState'] == 'inactive':
                    del self.state[name]
            return done(argv, self.reload_code)
        raise AssertionError(argv)

    def commands(self):
        return [' '.join(x[:2]) if x[0].endswith('systemctl') else x[0] for x in self.calls]

    def mutations(self):
        return [x for x in self.commands() if x != '/usr/bin/systemctl show']


def run_cleanup(h, account='jcv-ci-task-absent-in-fixture', budget=5, task=TASK, held_lock_fd=None):
    values = {'TASKS': h.tasks, 'LOCK': h.lock, 'UNIT_DIR': h.units, 'OTHER_UNIT_DIRS': h.other_units,
              'CGROUP': h.cgroup, 'PROC': h.proc, 'LOOPS': h.loops, 'TRUST_ANCHOR': h.base,
              'TRUSTED_UID': os.getuid(), 'TASK_ACCOUNT': account, '_execute': h.execute,
              '_detach_loop': h.detach, 'LOOP_SETTLE': 0.5}
    with mock.patch.multiple(cleanup, **values), mock.patch.object(cleanup.os, 'geteuid', return_value=0):
        with mock.patch.object(cleanup.ci_fence, 'DEFAULT', h.layout):
            return cleanup.cleanup_task(task, budget, held_lock_fd)


def controller(h, marker):
    """The real scripts/with-heavy-slot.py on the fixture lock, ordinary (non-unit) mode."""
    return subprocess.run([sys.executable, '-B', str(CONTROLLER), '--source', 'agent', '--lock', str(h.lock),
                           '--state-dir', str(h.state_dir), '--wait', '5', '--timeout', '20', '--', sys.executable, '-c',
                           f'open({str(marker)!r}, "x").close()'],
                          capture_output=True, text=True, timeout=60)


@NOT_ROOT
class CleanupTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.host = Host(Path(temp.name))
        self.account = 'jcv-ci-task-absent-in-fixture'

    def fresh(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        return Host(Path(temp.name))

    def run_cleanup(self, budget=5, task=TASK, held_lock_fd=None, host=None):
        return run_cleanup(host or self.host, self.account, budget, task, held_lock_fd)

    def assertFenced(self, refused=True, host=None):
        h = host or self.host
        self.assertEqual(h.fence.read_bytes(), h.fence_body())
        if refused:  # a fresh real command must not start while the fence exists
            marker = h.base / 'command-ran'
            done_ = controller(h, marker)
            self.assertEqual(done_.returncode, 2, done_.stderr)
            self.assertIn('"event": "cleanup-fenced"', done_.stderr)
            self.assertFalse(marker.exists())

    def assertBlocked(self, result, stage, reason=None):
        self.assertFalse(result['cleanupPassed'], result)
        self.assertEqual(result['blocked']['stage'], stage, result)
        if reason:
            self.assertEqual(result['blocked']['reason'], reason, result)

    def assertKept(self, *names):
        for name in names:
            self.assertTrue(os.path.lexists(self.host.task / name), name)

    def test_prepared_running_task_is_drained_unmounted_and_removed_in_order(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.own_intent()
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertTrue(result['drained'] and result['unmounted'] and result['intentCleared'])
        self.assertEqual(result['removedUnits'], [{'unit': UNIT, 'sha256': sha(UNIT_TEXT)}])
        self.assertEqual(result['removedFiles'][-1], 'allocation.json')  # journal last
        self.assertFalse(h.task.exists() or (h.units / UNIT).exists() or h.intent.exists())
        self.assertFalse(h.mounts or list(h.loops.glob('*/loop/backing_file')))
        self.assertTrue(h.lock.exists() and (h.bundle / 'ci-task.py').exists())
        order = h.commands()
        self.assertLess(order.index('/usr/bin/systemctl stop'), order.index('/usr/bin/umount'))
        self.assertLess(order.index('/usr/bin/umount'), order.index('/usr/bin/systemctl daemon-reload'))
        self.assertEqual(set(result['evidenceSha256']), {'prepared.json', 'terminal.json', 'allocation.json'})
        self.assertLessEqual(result['elapsedSeconds'], 5)
        self.assertEqual(result['fence'], {'path': str(h.fence), 'recovered': False, 'cleared': True})
        self.assertFalse(os.path.lexists(h.fence) or os.path.lexists(h.fence.with_suffix('.tmp')))
        marker = h.base / 'after-cleanup'
        self.assertEqual(controller(h, marker).returncode, 0)  # positive control: unfenced slot admits
        self.assertTrue(marker.exists())

    def test_failed_unit_is_reset_before_its_file_goes(self):
        h = self.host
        h.prepare()
        h.add_unit(active='failed')
        self.assertTrue(self.run_cleanup()['cleanupPassed'])
        self.assertIn('/usr/bin/systemctl reset-failed', h.commands())
        self.assertNotIn(UNIT, h.state)

    def test_partial_prepare_with_only_journal_and_no_unit(self):
        h = self.host
        h.prepare(unit_hash=False, image=False, root=False, policy=False)
        for name in ['prepared.json', 'terminal.json']:
            (h.task / name).unlink()
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertFalse(h.task.exists())
        self.assertNotIn('/usr/bin/systemctl stop', h.commands())  # not-found unit: nothing to stop
        self.assertNotIn('/usr/bin/umount', h.commands())

    def test_partial_prepare_with_unmounted_image(self):
        h = self.host
        h.prepare(unit_hash=False)
        (h.task / 'prepared.json').unlink()
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertFalse(h.task.exists())

    def test_empty_task_directory_before_journal(self):
        self.host.task.mkdir(mode=0o700)
        self.assertTrue(self.run_cleanup()['cleanupPassed'])
        self.assertFalse(self.host.task.exists())

    def test_content_without_journal_is_kept(self):
        h = self.host
        h.task.mkdir(mode=0o700)
        (h.task / 'disk.img').write_bytes(b'\0')
        result = self.run_cleanup()
        self.assertBlocked(result, 'allocation')
        self.assertKept('disk.img')
        self.assertFalse(h.calls)

    def test_unit_without_recorded_hash_is_never_stopped(self):
        h = self.host
        h.prepare(unit_hash=False)
        h.add_unit()
        result = self.run_cleanup()
        self.assertBlocked(result, 'unit-identity', 'task unit exists without an allocation hash; never taken over')
        self.assertEqual(h.mutations(), [])
        self.assertEqual(h.state[UNIT]['ActiveState'], 'active')
        self.assertTrue((h.units / UNIT).exists())
        self.assertKept('allocation.json', 'disk.img')
        self.assertFenced()

    def test_unit_drift_is_refused_before_any_stop(self):
        h = self.host
        h.prepare()
        h.add_unit(text=UNIT_TEXT + 'ExecStartPost=/bin/true\n')
        h.own_intent()
        result = self.run_cleanup()
        self.assertBlocked(result, 'unit-identity', 'task unit drifted from its allocation')
        self.assertEqual(h.mutations(), [])
        self.assertEqual(h.state[UNIT]['ActiveState'], 'active')
        self.assertTrue((h.units / UNIT).exists() and h.intent.exists())
        self.assertKept('allocation.json', 'disk.img')
        self.assertFalse(result['drained'])
        self.assertFenced()  # with-heavy-slot.py checks the fence before it reads any intent

    def test_unit_collisions_are_refused_before_any_stop(self):
        def fragment_elsewhere(h):
            h.state[UNIT]['FragmentPath'] = '/run/systemd/system/' + UNIT

        def dropin_property(h):
            h.state[UNIT]['DropInPaths'] = '/etc/systemd/system/' + UNIT + '.d/override.conf'

        def dropin_directory(h):
            (h.units / (UNIT + '.d')).mkdir()

        def runtime_definition(h):
            (h.other_units[3] / UNIT).write_text(UNIT_TEXT)

        def transient_dropin(h):
            (h.other_units[2] / (UNIT + '.d')).mkdir()

        def stale_load(h):
            h.state[UNIT]['NeedDaemonReload'] = 'yes'

        def loaded_without_file(h):
            (h.units / UNIT).unlink()

        def masked(h):
            h.state[UNIT]['LoadState'] = 'masked'

        cases = {'fragment elsewhere': (fragment_elsewhere, 'task unit is loaded from another path or state'),
                 'drop-in property': (dropin_property, 'task unit has drop-ins or another definition'),
                 'drop-in directory': (dropin_directory, 'task unit has drop-ins or another definition'),
                 'runtime definition': (runtime_definition, 'task unit has drop-ins or another definition'),
                 'transient drop-in': (transient_dropin, 'task unit has drop-ins or another definition'),
                 'stale load': (stale_load, 'loaded task unit differs from its file'),
                 'loaded without file': (loaded_without_file, 'task unit is loaded without its file'),
                 'masked': (masked, 'task unit is loaded from another path or state')}
        for label, (mutate, reason) in cases.items():
            with self.subTest(label):
                h = self.fresh()
                h.prepare()
                h.add_unit()
                mutate(h)
                result = self.run_cleanup(host=h)
                self.assertBlocked(result, 'unit-identity', reason)
                self.assertEqual(h.mutations(), [])
                self.assertEqual(h.state[UNIT]['ActiveState'], 'active')
                self.assertTrue((h.task / 'disk.img').exists())
                self.assertEqual(h.fence.read_bytes(), h.fence_body())

    def test_no_allocation_never_takes_over_an_existing_unit(self):
        h = self.host  # no task directory at all, but a running unit with the task name
        h.add_unit()
        result = self.run_cleanup()
        self.assertBlocked(result, 'unit-identity', 'task unit exists without an allocation hash; never taken over')
        self.assertEqual(h.mutations(), [])
        self.assertEqual(h.state[UNIT]['ActiveState'], 'active')
        self.assertEqual((h.cgroup / ('system.slice/' + UNIT) / 'cgroup.events').read_text()[:11], 'populated 1')
        self.assertTrue((h.units / UNIT).exists())
        self.assertFenced()

    def test_unmount_failure_keeps_image_journal_unit_and_intent(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.own_intent()
        h.umount_code = 32
        result = self.run_cleanup()
        self.assertBlocked(result, 'unmount')
        self.assertTrue(result['drained'])
        self.assertFalse(result['unmounted'])
        self.assertKept('allocation.json', 'disk.img', 'policy/admission.json', 'prepared.json', 'root')
        self.assertTrue(h.intent.exists() and (h.units / UNIT).exists())
        self.assertNotIn('/usr/bin/systemctl daemon-reload', h.commands())
        self.assertEqual(result['fence'], {'path': str(h.fence), 'recovered': False, 'cleared': False})
        self.assertFenced()  # prepared.json is still there, yet nothing new starts

    def test_reader_without_private_access_relies_on_the_published_deny(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.umount_code = 32
        self.assertFalse(self.run_cleanup()['cleanupPassed'])
        self.assertTrue(h.fence.exists())
        h.layout.private.chmod(0o000)  # like a non-root agent facing the 0700 root directory
        self.addCleanup(h.layout.private.chmod, 0o700)
        marker = h.base / 'must-not-run'
        done_ = controller(h, marker)
        self.assertEqual(done_.returncode, 2, done_.stderr)
        self.assertIn('"code": "fence-present"', done_.stderr)  # from the summary, not the file
        self.assertFalse(marker.exists())

    def test_fence_is_durable_before_the_first_mutation(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        seen = []
        real = h.execute

        def watch(argv, timeout):
            if argv[0] != '/usr/bin/systemctl' or argv[1] != 'show':
                seen.append((argv[1] if len(argv) > 1 else argv[0], h.fence.read_bytes()))
            return real(argv, timeout)

        h.execute = watch
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertEqual(seen[0], ('stop', h.fence_body()))
        self.assertTrue(all(body == h.fence_body() for _, body in seen))
        self.assertFalse(h.fence.exists())

    def test_unexpected_exception_keeps_the_fence(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        real = h.execute

        def explode(argv, timeout):
            if argv[0] == '/usr/bin/umount':
                raise subprocess.TimeoutExpired(argv, timeout)
            return real(argv, timeout)

        h.execute = explode
        result = self.run_cleanup()
        self.assertBlocked(result, 'unmount')
        self.assertEqual(result['blocked']['error'], 'TimeoutExpired')
        self.assertFenced()

    def test_foreign_fence_is_never_cleared_or_passed(self):
        for label in ['other task', 'partial bytes', 'symlink']:
            with self.subTest(label):
                h = self.fresh()
                h.prepare()
                h.add_unit()
                if label == 'symlink':
                    (h.base / 'elsewhere.json').write_bytes(h.fence_body())
                    os.symlink(h.base / 'elsewhere.json', h.fence)
                else:
                    h.fence.write_bytes(h.fence_body('task-9999-xyz') if label == 'other task' else b'{"sche')
                before = os.readlink(h.fence) if label == 'symlink' else h.fence.read_bytes()
                result = self.run_cleanup(host=h)
                self.assertBlocked(result, 'lease')
                self.assertEqual(h.calls, [])
                self.assertEqual(os.readlink(h.fence) if label == 'symlink' else h.fence.read_bytes(), before)
                self.assertEqual(h.state[UNIT]['ActiveState'], 'active')
                self.assertTrue((h.task / 'disk.img').exists() and (h.units / UNIT).exists())

    def test_recovery_after_files_removed_clears_own_fence(self):
        h = self.host  # killed after the task directory went, before the fence clear
        h.fence.write_bytes(h.fence_body())
        h.fence.with_suffix('.tmp').write_bytes(b'{"sch')  # a killed run's unused draft
        self.assertFenced()
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertTrue(result['alreadyAbsent'] and result['staleFenceDraftRemoved'])
        self.assertEqual(result['fence'], {'path': str(h.fence), 'recovered': True, 'cleared': True})
        self.assertFalse(h.fence.exists() or h.fence.with_suffix('.tmp').exists())
        marker = h.base / 'after-recovery'
        self.assertEqual(controller(h, marker).returncode, 0)
        self.assertTrue(marker.exists())

    def test_sigkilled_cleanup_keeps_fence_and_same_task_recovers(self):
        h = self.host
        child = subprocess.Popen([sys.executable, '-B', str(Path(__file__).resolve()), '--kill-child', str(h.base)],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: child.poll() is None and child.kill())
        stopping = h.base / 'stop-in-progress'
        deadline = time.monotonic() + 30
        while not stopping.exists():
            if child.poll() is not None:
                self.fail(child.communicate())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        child.kill()  # SIGKILL from outside, in the middle of the drain
        child.communicate(timeout=10)
        self.assertEqual(child.returncode, -9)
        self.assertKept('allocation.json', 'disk.img', 'prepared.json', 'policy/admission.json')
        self.assertTrue((h.units / UNIT).exists())
        self.assertFenced()
        again = Host(h.base)  # the same tree; the fake systemd still shows the unit running
        again.add_unit()
        again.mount(again.task / 'root')
        result = self.run_cleanup(host=again)
        self.assertTrue(result['cleanupPassed'], result)
        self.assertTrue(result['fence']['recovered'] and result['fence']['cleared'])
        self.assertFalse(again.task.exists() or again.fence.exists() or (again.units / UNIT).exists())

    def test_foreign_intent_is_not_taken_over(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.own_intent('jcv-heavy-task-someone-else.service')
        result = self.run_cleanup()
        self.assertBlocked(result, 'lease')
        self.assertFalse(h.calls)
        self.assertTrue(h.intent.exists())
        self.assertKept('allocation.json', 'disk.img')

    def test_integrated_intent_is_cleared_only_for_the_same_task(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.intent.write_text(json.dumps({'unit': UNIT, 'cleanupTask': TASK}))
        h.intent.chmod(0o600)
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertTrue(result['intentCleared'])
        self.assertFalse(h.intent.exists())

    def test_integrated_foreign_task_and_extra_capabilities_are_refused(self):
        for pending in [{'unit': UNIT, 'cleanupTask': 'another-task'},
                        {'unit': UNIT, 'cleanupTask': TASK, 'callback': '/untrusted.py'}]:
            with self.subTest(pending=pending):
                h = self.fresh()
                h.prepare()
                h.add_unit()
                h.intent.write_text(json.dumps(pending))
                h.intent.chmod(0o600)
                result = self.run_cleanup(host=h)
                self.assertBlocked(result, 'lease')
                self.assertEqual(h.mutations(), [])
                self.assertEqual(json.loads(h.intent.read_text()), pending)

    def test_incomplete_intent_write_blocks(self):
        h = self.host
        h.prepare()
        h.intent.with_suffix('.tmp').write_text('{"unit"')
        self.assertBlocked(self.run_cleanup(), 'lease')
        self.assertFalse(h.calls)

    def test_foreign_allocation_is_refused(self):
        h = self.host
        allocation = h.prepare()
        allocation['task'] = 'task-9999-xyz'
        (h.task / 'allocation.json').write_text(json.dumps(allocation))
        self.assertBlocked(self.run_cleanup(), 'allocation')
        self.assertFalse(h.calls)

    def test_unknown_allocation_schema_is_refused(self):
        h = self.host
        allocation = h.prepare()
        allocation['extra'] = True
        (h.task / 'allocation.json').write_text(json.dumps(allocation))
        self.assertBlocked(self.run_cleanup(), 'allocation')

    def test_foreign_image_mounted_on_task_root_is_not_unmounted(self):
        h = self.host
        h.prepare()
        h.mount(h.task / 'root', loop='loop3', backing='/srv/other.img')
        result = self.run_cleanup()
        self.assertBlocked(result, 'unmount')
        self.assertNotIn('/usr/bin/umount', h.commands())
        self.assertKept('disk.img', 'allocation.json')

    def test_submount_inside_task_is_refused(self):
        h = self.host
        h.prepare()
        h.mount(h.task / 'root')
        h.mounts.append([str(h.task / 'root/work'), '/dev/sda1'])
        h.write_mountinfo()
        self.assertBlocked(self.run_cleanup(), 'unmount')
        self.assertNotIn('/usr/bin/umount', h.commands())

    def test_image_also_mounted_elsewhere_is_refused(self):
        h = self.host
        h.prepare()
        h.mount(h.task / 'root')
        h.mounts.append(['/mnt/peek', '/dev/loop7'])
        h.write_mountinfo()
        self.assertBlocked(self.run_cleanup(), 'unmount')
        self.assertNotIn('/usr/bin/umount', h.commands())

    def test_unmounted_loop_of_this_image_is_detached(self):
        h = self.host  # mount failed after the loop attached
        h.prepare()
        h.attach('loop5', str(h.task / 'disk.img'))
        h.attach('loop2', '/var/lib/snapd/snaps/core24_1.snap')  # unrelated: never touched
        h.mounts.append(['/snap/core24/1', '/dev/loop2'])
        h.write_mountinfo()
        image_id = h.image_id()
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertEqual(h.detached, [('loop5', '7:5', image_id)])
        self.assertEqual(result['detachedLoops'], ['/dev/loop5'])
        self.assertTrue((h.loops / 'loop2/loop/backing_file').exists())
        self.assertNotIn('/usr/bin/umount', h.commands())

    def test_loop_left_after_umount_is_detached(self):
        h = self.host
        h.prepare()
        h.mount(h.task / 'root')
        h.autoclear = False
        result = self.run_cleanup()  # waits LOOP_SETTLE for autoclear first
        self.assertTrue(result['cleanupPassed'], result)
        self.assertEqual([x[:2] for x in h.detached], [('loop7', '7:7')])

    def test_loop_detach_needs_exact_unmounted_unclaimed_backing(self):
        def deleted(h):
            h.attach('loop5', str(h.task / 'disk.img') + ' (deleted)')

        def mounted_by_name(h):
            h.attach('loop5', str(h.task / 'disk.img'))
            h.mounts.append(['/mnt/peek', '/dev/loop5'])

        def mounted_by_number(h):
            h.attach('loop5', str(h.task / 'disk.img'))
            h.mounts.append(['/mnt/peek', '/dev/block/7:5', '7:5'])

        def held(h):
            h.attach('loop5', str(h.task / 'disk.img'))
            (h.loops / 'loop5/holders/dm-0').mkdir(parents=True)

        def partition(h):
            h.attach('loop5', str(h.task / 'disk.img'))
            (h.loops / 'loop5/loop5p1').mkdir()

        def no_image(h):
            h.attach('loop5', str(h.task / 'disk.img'))
            (h.task / 'disk.img').unlink()

        for mutate in [deleted, mounted_by_name, mounted_by_number, held, partition, no_image]:
            with self.subTest(mutate.__name__):
                h = self.fresh()
                h.prepare()
                mutate(h)
                h.write_mountinfo()
                result = self.run_cleanup(host=h)
                self.assertBlocked(result, 'unmount')
                self.assertEqual(h.detached, [])
                self.assertTrue((h.loops / 'loop5/loop/backing_file').exists())
                self.assertTrue((h.task / 'allocation.json').exists())
                self.assertEqual(h.fence.read_bytes(), h.fence_body())

    def test_symlinked_journal_is_refused(self):
        h = self.host
        h.prepare()
        real = h.base / 'elsewhere.json'
        os.replace(h.task / 'allocation.json', real)
        os.symlink(real, h.task / 'allocation.json')
        result = self.run_cleanup()
        self.assertBlocked(result, 'allocation')
        self.assertTrue(real.exists())

    def test_symlinked_task_directory_is_refused(self):
        h = self.host
        target = h.base / 'victim'
        target.mkdir()
        (target / 'keep').write_text('host data\n')
        os.symlink(target, h.task)
        self.assertBlocked(self.run_cleanup(), 'lease')
        self.assertTrue((target / 'keep').exists())

    def test_symlink_left_in_unmounted_root_is_not_followed(self):
        h = self.host
        h.prepare()
        victim = h.base / 'host-secret'
        victim.write_text('do not delete\n')
        os.symlink(victim, h.task / 'root/escape')
        result = self.run_cleanup()
        self.assertBlocked(result, 'files')
        self.assertTrue(victim.exists())
        self.assertKept('allocation.json', 'disk.img', 'policy/admission.json', 'root/escape')

    def test_symlink_in_policy_is_refused_before_any_deletion(self):
        h = self.host
        h.prepare()
        (h.task / 'policy/probe.py').unlink()
        os.symlink('/etc/passwd', h.task / 'policy/probe.py')
        self.assertBlocked(self.run_cleanup(), 'files')
        self.assertKept('allocation.json', 'disk.img', 'policy/admission.json', 'prepared.json')

    def test_unknown_entry_is_kept_and_named(self):
        h = self.host
        h.prepare(extra=['jit.b64'])
        result = self.run_cleanup()
        self.assertBlocked(result, 'files')
        self.assertEqual(result['unknownEntries'], ['jit.b64'])
        self.assertKept('allocation.json', 'disk.img', 'policy', 'jit.b64')

    def test_busy_slot_lock_is_not_taken_over(self):
        h = self.host
        h.prepare()
        h.add_unit()
        holder = os.open(h.lock, os.O_RDONLY)
        self.addCleanup(os.close, holder)
        fcntl.flock(holder, fcntl.LOCK_EX)
        result = self.run_cleanup()
        self.assertBlocked(result, 'lease')
        self.assertFalse(h.calls)
        self.assertKept('allocation.json', 'disk.img')

    def test_prepare_rollback_reuses_its_held_slot_descriptor(self):
        h = self.host
        h.prepare(unit_hash=False)
        held = os.open(h.lock, os.O_RDONLY)
        self.addCleanup(os.close, held)
        fcntl.flock(held, fcntl.LOCK_EX)
        self.assertTrue(self.run_cleanup(held_lock_fd=held)['cleanupPassed'])
        os.fstat(held)  # still open: cleanup never closes a borrowed descriptor
        other = os.open(h.lock, os.O_RDONLY)
        self.addCleanup(os.close, other)
        with self.assertRaises(BlockingIOError):
            fcntl.flock(other, fcntl.LOCK_EX | fcntl.LOCK_NB)  # lease still held by the caller

    def test_borrowed_descriptor_must_be_the_slot_inode(self):
        h = self.host
        h.prepare()
        (h.base / 'other.lock').touch()
        wrong = os.open(h.base / 'other.lock', os.O_RDONLY)
        self.addCleanup(os.close, wrong)
        self.assertBlocked(self.run_cleanup(held_lock_fd=wrong), 'lease', 'heavy slot lock was replaced')
        self.assertFalse(h.calls)

    def draft(self, h, name, value):
        (h.task / name).write_text(json.dumps(value, sort_keys=True) + '\n')  # exactly as persist() writes

    def test_complete_first_allocation_draft_is_recovered(self):
        h = self.host
        h.task.mkdir(mode=0o700)  # crash inside the first persist(): only the temporary exists
        self.draft(h, 'allocation.new', {'schemaVersion': 1, 'task': TASK, 'unit': UNIT,
                                         'root': str(h.task / 'root'), 'image': str(h.task / 'disk.img'),
                                         'bundle': str(h.bundle), 'unitSha256': None})
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertEqual(result['allocationSource'], 'allocation.new')
        self.assertEqual(result['removedFiles'], ['allocation.new'])
        self.assertFalse(h.task.exists())

    def test_second_journal_and_receipt_drafts_are_recovered(self):
        h = self.host
        allocation = h.prepare(unit_hash=False)  # second persist() not yet renamed: no unit
        (h.task / 'prepared.json').unlink()
        self.draft(h, 'allocation.new', {**allocation, 'unitSha256': sha(UNIT_TEXT)})
        self.assertTrue(self.run_cleanup()['cleanupPassed'])
        h = self.fresh()
        allocation = h.prepare()  # unit written and loaded, prepared receipt not yet renamed
        h.add_unit()
        (h.task / 'prepared.json').unlink()
        self.draft(h, 'prepared.new', {'task': TASK, 'unit': UNIT, 'root': str(h.task / 'root'),
                                       'bundle': str(h.bundle), 'started': False})
        result = self.run_cleanup(host=h)
        self.assertTrue(result['cleanupPassed'], result)
        self.assertIn('prepared.new', result['removedFiles'])

    def test_incomplete_or_foreign_drafts_are_kept(self):
        first = {'schemaVersion': 1, 'task': TASK, 'unit': UNIT, 'root': '', 'image': '',
                 'bundle': '/opt/jcv-ci/artifacts/' + 'a' * 64, 'unitSha256': None}

        def only(h, data):
            h.task.mkdir(mode=0o700)
            (h.task / 'allocation.new').write_bytes(data)

        def canonical(h, **change):
            value = {**first, 'root': str(h.task / 'root'), 'image': str(h.task / 'disk.img'), **change}
            return (json.dumps(value, sort_keys=True) + '\n').encode()

        cases = {
            'partial first draft': lambda h: only(h, b'{"bundle": "/opt/jcv-ci/arti'),
            'first draft without newline': lambda h: only(h, canonical(h)[:-1]),
            'first draft with a unit hash': lambda h: only(h, canonical(h, unitSha256=sha(UNIT_TEXT))),
            'first draft of another task': lambda h: only(h, canonical(h, task='task-9999-xyz')),
            'second draft of another bundle': lambda h: (
                h.prepare(unit_hash=False),
                self.draft(h, 'allocation.new', {**json.loads((h.task / 'allocation.json').read_text()),
                                                 'bundle': '/opt/other', 'unitSha256': sha(UNIT_TEXT)})),
            'second draft after the hash': lambda h: (
                h.prepare(), self.draft(h, 'allocation.new', json.loads((h.task / 'allocation.json').read_text()))),
            'partial receipt draft': lambda h: (h.prepare(), (h.task / 'prepared.new').write_text('{"partial"')),
            'receipt draft before the hash': lambda h: (
                h.prepare(unit_hash=False),
                self.draft(h, 'prepared.new', {'task': TASK, 'unit': UNIT, 'root': str(h.task / 'root'),
                                               'bundle': str(h.bundle)})),
        }
        for label, build in cases.items():
            with self.subTest(label):
                h = self.fresh()
                build(h)
                before = {x.name: x.read_bytes() for x in h.task.iterdir() if x.is_file()}
                result = self.run_cleanup(host=h)
                self.assertBlocked(result, 'allocation')
                self.assertEqual(h.calls, [])
                self.assertEqual({x.name: x.read_bytes() for x in h.task.iterdir() if x.is_file()}, before)
                self.assertEqual(h.fence.read_bytes(), h.fence_body())

    def test_task_directory_held_by_prepare_or_observer_is_refused(self):
        h = self.host
        h.prepare()
        holder = os.open(h.task, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, holder)
        fcntl.flock(holder, fcntl.LOCK_EX)
        self.assertBlocked(self.run_cleanup(), 'lease')
        self.assertFalse(h.calls)

    def test_replaced_lock_inode_is_refused(self):
        h = self.host
        real_flock = fcntl.flock

        def swap_then_lock(fd, operation):
            real_flock(fd, operation)
            os.replace(h.base / 'fresh.lock', h.lock)

        (h.base / 'fresh.lock').touch()
        with mock.patch.object(cleanup.fcntl, 'flock', swap_then_lock):
            self.assertBlocked(self.run_cleanup(), 'lease')

    def test_cgroup_still_populated_after_stop_blocks_within_budget(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.own_intent()
        h.stop_leaves_group = True  # property empty, but the cgroup still has writers
        result = self.run_cleanup(budget=1.5)
        self.assertBlocked(result, 'drain')
        self.assertLessEqual(result['elapsedSeconds'], 2.0)
        self.assertFalse(result['drained'])
        self.assertNotIn('/usr/bin/umount', h.commands())
        self.assertTrue(h.intent.exists())
        self.assertKept('allocation.json', 'disk.img')

    def test_leftover_cgroup_hidden_from_unit_properties_blocks(self):
        h = self.host
        h.prepare()
        h.add_unit(active='failed')  # systemd shows no ControlGroup, but writers remain
        h.set_group('/system.slice/' + UNIT, '1')
        result = self.run_cleanup(budget=1)
        self.assertBlocked(result, 'drain', 'cleanup budget exhausted')
        self.assertKept('disk.img', 'allocation.json')
        self.assertTrue((h.units / UNIT).exists())

    def test_stop_failure_blocks_within_budget(self):
        h = self.host
        h.prepare()
        h.add_unit()
        h.stop_code = 1
        result = self.run_cleanup(budget=1.5)
        self.assertBlocked(result, 'drain')
        self.assertLessEqual(result['elapsedSeconds'], 2.0)

    def test_live_task_uid_process_outside_cgroup_blocks(self):
        h = self.host
        me = pwd.getpwuid(os.getuid())
        self.account = me.pw_name
        h.prepare()
        (h.proc / '4242').mkdir()
        (h.proc / '4242/status').write_text(f'Name:\tnode\nState:\tS (sleeping)\nUid:\t{me.pw_uid}\t{me.pw_uid}\t'
                                            f'{me.pw_uid}\t{me.pw_uid}\n')
        result = self.run_cleanup(budget=1)
        self.assertBlocked(result, 'drain')
        self.assertKept('disk.img')

    def test_zombie_of_task_uid_does_not_block(self):
        h = self.host
        me = pwd.getpwuid(os.getuid())
        self.account = me.pw_name
        h.prepare()
        (h.proc / '4243').mkdir()
        (h.proc / '4243/status').write_text(f'Name:\tnode\nState:\tZ (zombie)\nUid:\t{me.pw_uid}\t0\t0\t0\n')
        self.assertTrue(self.run_cleanup()['cleanupPassed'])

    def test_private_mount_namespace_is_refused(self):
        h = self.host
        h.prepare()
        (h.proc / 'self/ns/mnt').unlink()
        os.symlink('mnt:[4026532999]', h.proc / 'self/ns/mnt')
        self.assertBlocked(self.run_cleanup(), 'identity')
        self.assertFalse(h.calls)

    def test_absent_task_with_stale_intent_clears_the_wedge(self):
        h = self.host
        h.own_intent()  # controller killed after the unit and task were removed by hand
        result = self.run_cleanup()
        self.assertTrue(result['cleanupPassed'], result)
        self.assertTrue(result['alreadyAbsent'] and result['intentCleared'])
        self.assertFalse(h.intent.exists())

    def test_absent_task_with_orphan_unit_file_is_kept(self):
        h = self.host
        h.add_unit(active='inactive')
        self.assertBlocked(self.run_cleanup(), 'unit-identity',
                           'task unit exists without an allocation hash; never taken over')
        self.assertEqual(h.mutations(), [])
        self.assertTrue((h.units / UNIT).exists())

    def test_rerun_after_success_is_idempotent(self):
        h = self.host
        h.prepare()
        h.add_unit()
        self.assertTrue(self.run_cleanup()['cleanupPassed'])
        again = self.run_cleanup()
        self.assertTrue(again['cleanupPassed'] and again['alreadyAbsent'], again)

    def test_bad_identity_inputs_are_refused(self):
        for task, budget in [('../etc', 5), ('short', 5), ('TASK-0001-ABC', 5), (TASK, 91), (TASK, 0)]:
            with self.subTest(task=task, budget=budget):
                self.assertBlocked(self.run_cleanup(budget=budget, task=task), 'identity')
        self.assertFalse(self.host.calls)

    def test_cli_as_non_root_fails_closed_without_touching_host(self):
        done_ = subprocess.run([sys.executable, str(HERE / 'cleanup-ci-task.py'), '--task', TASK],
                               capture_output=True, text=True, timeout=30)
        self.assertEqual(done_.returncode, 2)
        receipt = json.loads(done_.stdout)
        self.assertEqual(receipt['blocked'], {'stage': 'identity', 'error': 'Blocked',
                                              'reason': 'root controller required'})
        self.assertFalse(receipt['cleanupPassed'])


INSTALL_FILES = ['jcv-ci-egress.socket.in', 'jcv-ci-egress.service.in', 'jcv-ci-release-watch.service.in',
                 'jcv-ci-release-watch.timer.in', 'egress-proxy.py', 'egress-policy.json',
                 'runner-release-watch.py', 'ci_artifacts.py']


def build_bundle(parent, override=None, drop=(), manifest_extra=None):
    staging = parent / 'staging'
    staging.mkdir(parents=True)
    files = {}
    for name in INSTALL_FILES:
        data = (override or {}).get(name)
        if data is None:
            data = (HERE / name).read_bytes() if name.endswith('.in') else ('# ' + name + '\n').encode()
        (staging / name).write_bytes(data)
        if name not in drop:  # dropped: on disk but not reviewed in the manifest
            files[name] = {'sha256': sha(data)}
    for path, data in [('runner/bin/Runner.Worker.dll', b'worker'), ('runner/bin/Runner.Listener', b'listener'),
                       ('node/bin/node', b'node')]:
        (staging / path).parent.mkdir(parents=True, exist_ok=True)
        (staging / path).write_bytes(data)
    manifest = {'schemaVersion': 1, 'files': files, 'workerSha256': sha(b'worker'),
                'runtimeDigests': {name: tree_digest(staging / name) for name in ['runner', 'node']},
                **(manifest_extra or {})}
    body = json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode() + b'\n'
    (staging / 'manifest.json').write_bytes(body)
    bundle = parent / sha(body)
    staging.rename(bundle)
    return bundle


class FakeSystemd:
    def __init__(self, units):
        self.units = units
        self.calls = []
        self.fail_reloads = set()
        self.on_reload = None
        self.fragments = {}

    def __call__(self, *args, timeout=30):
        self.calls.append(args)
        assert 0 < timeout <= 30
        if args[0] == 'daemon-reload':
            number = sum(1 for x in self.calls if x[0] == 'daemon-reload')
            if self.on_reload:
                self.on_reload(number)
            if number in self.fail_reloads:
                raise subprocess.CalledProcessError(1, ['systemctl', 'daemon-reload'])
            return done(list(args))
        if args[0] == 'show':
            path = self.units / args[1]
            loaded = path.exists()
            return done(list(args), 0, f'LoadState={"loaded" if loaded else "not-found"}\n'
                                       f'FragmentPath={self.fragments.get(args[1], str(path)) if loaded else ""}\n')
        raise AssertionError(args)

    def reloads(self):
        return sum(1 for x in self.calls if x[0] == 'daemon-reload')


@NOT_ROOT
class InstallerTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.units = self.base / 'etc/systemd/system'
        self.units.mkdir(parents=True)
        self.receipts = self.base / 'var/lib/jcv-ci/install-receipts'
        self.systemd = FakeSystemd(self.units)
        self.user = pwd.struct_passwd(('jcv-ci-task', 'x', 990, 990, '', '/nonexistent', '/usr/sbin/nologin'))

    def install(self, bundle):
        values = {'UNIT_DIR': self.units, 'RECEIPTS': self.receipts, 'TRUSTED_UID': os.getuid(),
                  'systemctl': self.systemd, 'task_user': lambda: self.user,
                  'assert_root_tree': lambda path: None}
        with mock.patch.multiple(installer, **values), mock.patch.object(installer.os, 'geteuid', return_value=0):
            return installer.install(bundle)

    def failed(self, bundle):
        with self.assertRaises(installer.InstallFailed) as caught:
            self.install(bundle)
        receipt = caught.exception.receipt
        self.assertEqual(json.loads(Path(receipt['receipt']).read_text())['status'], receipt['status'])
        return receipt

    def receipt(self):
        [path] = self.receipts.glob('*.json')
        return json.loads(path.read_text())

    def test_success_writes_exact_units_and_receipt(self):
        bundle = build_bundle(self.base / 'opt')
        result = self.install(bundle)
        self.assertEqual(sorted(os.listdir(self.units)), sorted(installer.UNITS))  # no temp leftovers
        for name in installer.UNITS:
            text = (HERE / (name + '.in')).read_text().replace('@BUNDLE@', str(bundle))
            self.assertEqual((self.units / name).read_text(), text)
            self.assertEqual(os.stat(self.units / name).st_mode & 0o777, 0o644)
        receipt = self.receipt()
        self.assertEqual(receipt['status'], 'installed')
        self.assertEqual([x['unit'] for x in receipt['createdUnits']], installer.UNITS)
        self.assertTrue(receipt['account']['retainedOnRollback'])
        self.assertEqual(self.systemd.reloads(), 1)
        self.assertFalse(result['started'] or result['enabled'] or result['registered'])

    def test_second_unit_write_failure_rolls_back_only_the_first(self):
        bundle = build_bundle(self.base / 'opt')
        real_write = os.write
        receipt_status = []

        def flaky(fd, data):
            target = os.readlink(f'/proc/self/fd/{fd}')
            name = Path(target).name
            if name.startswith('.' + installer.UNITS[0] + '.'):
                receipt_status.append(self.receipt()['status'])  # write-ahead before any unit
            if name.startswith('.' + installer.UNITS[1] + '.'):
                real_write(fd, bytes(data[:7]))
                raise OSError(errno.ENOSPC, 'injected')
            return real_write(fd, data)

        with mock.patch('os.write', flaky):
            receipt = self.failed(bundle)
        self.assertEqual(receipt_status, ['installing'])
        self.assertEqual(os.listdir(self.units), [])  # first removed, partial temp removed, rest never made
        self.assertEqual(receipt['status'], 'rolled-back')
        self.assertEqual(receipt['failure'], 'OSError')
        self.assertEqual([x['unit'] for x in receipt['createdUnits']], installer.UNITS[:1])
        self.assertEqual(receipt['rollback']['removedUnits'], installer.UNITS[:1])
        self.assertTrue(receipt['rollback']['rollbackPassed'])
        self.assertTrue(receipt['account']['retainedOnRollback'])
        self.assertEqual(self.systemd.reloads(), 1)  # only the final rollback reload

    def test_daemon_reload_failure_rolls_back_all_created(self):
        bundle = build_bundle(self.base / 'opt')
        self.systemd.fail_reloads = {1}
        receipt = self.failed(bundle)
        self.assertEqual(os.listdir(self.units), [])
        self.assertEqual(sorted(receipt['rollback']['removedUnits']), sorted(installer.UNITS))
        self.assertEqual(self.systemd.reloads(), 2)
        self.assertEqual(receipt['status'], 'rolled-back')

    def test_drifted_and_replaced_units_are_kept(self):
        bundle = build_bundle(self.base / 'opt')
        victim = self.base / 'admin-file'
        victim.write_text('admin\n')

        def tamper(number):
            if number == 1:
                with open(self.units / installer.UNITS[0], 'a') as file:
                    file.write('# edited by an administrator\n')
                (self.units / installer.UNITS[2]).unlink()
                os.symlink(victim, self.units / installer.UNITS[2])

        self.systemd.on_reload = tamper
        self.systemd.fail_reloads = {1}
        receipt = self.failed(bundle)
        rollback = receipt['rollback']
        self.assertEqual(sorted(rollback['retainedUnits']), sorted([installer.UNITS[0], installer.UNITS[2]]))
        self.assertEqual(sorted(rollback['removedUnits']), sorted([installer.UNITS[1], installer.UNITS[3]]))
        self.assertFalse(rollback['rollbackPassed'])
        self.assertEqual(receipt['status'], 'rollback-incomplete')
        self.assertIn('administrator', (self.units / installer.UNITS[0]).read_text())
        self.assertEqual(victim.read_text(), 'admin\n')
        self.assertEqual(self.systemd.reloads(), 2)

    def test_identical_bytes_on_a_new_inode_are_not_ours(self):
        bundle = build_bundle(self.base / 'opt')

        def replace(number):
            if number == 1:
                path = self.units / installer.UNITS[3]
                (self.base / 'copy').write_bytes(path.read_bytes())
                os.replace(self.base / 'copy', path)

        self.systemd.on_reload = replace
        self.systemd.fail_reloads = {1}
        receipt = self.failed(bundle)
        self.assertEqual(receipt['rollback']['retainedUnits'], [installer.UNITS[3]])

    def test_unit_appearing_mid_install_is_never_overwritten(self):
        bundle = build_bundle(self.base / 'opt')
        real_link = os.link

        def racing(source, target):
            if Path(target).name == installer.UNITS[1]:
                Path(target).write_text('foreign\n')
            return real_link(source, target)

        with mock.patch('os.link', racing):
            receipt = self.failed(bundle)
        self.assertEqual(receipt['failure'], 'FileExistsError')
        self.assertEqual(os.listdir(self.units), [installer.UNITS[1]])
        self.assertEqual((self.units / installer.UNITS[1]).read_text(), 'foreign\n')

    def test_shadowed_unit_after_reload_rolls_back(self):
        bundle = build_bundle(self.base / 'opt')
        self.systemd.fragments[installer.UNITS[3]] = '/run/systemd/system/' + installer.UNITS[3]
        receipt = self.failed(bundle)
        self.assertEqual(receipt['failure'], 'ValueError')
        self.assertEqual(os.listdir(self.units), [])

    def test_existing_unit_or_dropin_refuses_before_any_write(self):
        for existing in [installer.UNITS[2], installer.UNITS[1] + '.d']:
            with self.subTest(existing=existing):
                bundle = build_bundle(self.base / existing)
                path = self.units / existing
                path.write_text('admin\n') if not existing.endswith('.d') else path.mkdir()
                with self.assertRaises(ValueError):
                    self.install(bundle)
                self.assertEqual(os.listdir(self.units), [existing])
                self.assertFalse(self.receipts.exists())
                path.unlink() if path.is_file() else path.rmdir()

    def test_bundle_verification_refuses_before_any_write(self):
        cases = {
            'file drift': lambda b: (b / 'egress-proxy.py').write_text('changed\n'),
            'runtime drift': lambda b: (b / 'node/bin/node').write_bytes(b'other'),
            'extra entry': lambda b: (b / 'unlisted.py').write_text('x\n'),
        }
        for label, mutate in cases.items():
            with self.subTest(label):
                bundle = build_bundle(self.base / label.replace(' ', '-'))
                mutate(bundle)
                with self.assertRaises(ValueError):
                    self.install(bundle)
                self.assertEqual(os.listdir(self.units), [])

    def test_template_checks_refuse_before_any_write(self):
        service = (HERE / 'jcv-ci-egress.service.in').read_text()
        cases = {
            'unlisted template': {'drop': ['jcv-ci-release-watch.timer.in']},
            'unresolved token': {'override': {'jcv-ci-egress.service.in': (service + 'X=@TASK_ROOT@\n').encode()}},
            'unreviewed path': {'override': {'jcv-ci-egress.service.in':
                                             (service + 'ExecStartPre=@BUNDLE@/unlisted.py\n').encode()}},
        }
        for label, options in cases.items():
            with self.subTest(label):
                bundle = build_bundle(self.base / label.replace(' ', '-'), **options)
                with self.assertRaises(ValueError):
                    self.install(bundle)
                self.assertEqual(os.listdir(self.units), [])

    def test_rollback_without_budget_does_not_claim_success(self):
        created = []
        with mock.patch.multiple(installer, UNIT_DIR=self.units, TRUSTED_UID=os.getuid(), systemctl=self.systemd):
            installer.write_unit(installer.UNITS[0], b'[Unit]\n', created)
            result = installer.rollback(created, budget=0)
        self.assertEqual(result['removedUnits'], installer.UNITS[:1])
        self.assertFalse(result['daemonReloaded'] or result['rollbackPassed'])


FENCE_FILES = ['jcv-ci-reconcile.service.in', 'jcv-ci-reconcile.timer.in', 'jcv-ci-watchdog.service.in',
               'jcv-ci-heavy.tmpfiles.in', 'staging-ci-reconcile.py', 'staging-ci-watchdog.py']


@NOT_ROOT
class InstallerFenceTests(unittest.TestCase):
    """`--component fence`: reconcile service/timer, resident watchdog and tmpfiles, create-only."""

    failed = InstallerTests.failed
    receipt = InstallerTests.receipt

    def setUp(self):
        InstallerTests.setUp(self)
        self.tmpfiles = self.base / 'etc/tmpfiles.d'
        self.tmpfiles.mkdir(parents=True)

    def install(self, bundle, component='fence'):
        values = {'UNIT_DIR': self.units, 'TMPFILES_DIR': self.tmpfiles, 'RECEIPTS': self.receipts,
                  'TRUSTED_UID': os.getuid(), 'systemctl': self.systemd, 'task_user': lambda: self.user,
                  'assert_root_tree': lambda path: None}
        with mock.patch.multiple(installer, **values), mock.patch.object(installer.os, 'geteuid', return_value=0):
            return installer.install(bundle, component)

    def bundle(self, label='fence', override=None):
        with mock.patch.object(sys.modules[__name__], 'INSTALL_FILES', INSTALL_FILES + FENCE_FILES):
            return build_bundle(self.base / label, override=override)

    def test_fence_component_installs_exact_units_and_tmpfiles_without_starting(self):
        bundle = self.bundle()
        result = self.install(bundle)
        self.assertEqual(sorted(os.listdir(self.units)), sorted(installer.FENCE_UNITS))
        for name in installer.FENCE_UNITS:
            text = (HERE / (name + '.in')).read_text().replace('@BUNDLE@', str(bundle))
            self.assertEqual((self.units / name).read_text(), text)
        self.assertEqual(os.listdir(self.tmpfiles), ['jcv-ci-heavy.conf'])
        self.assertEqual((self.tmpfiles / 'jcv-ci-heavy.conf').read_bytes(),
                         (HERE / 'jcv-ci-heavy.tmpfiles.in').read_bytes())
        receipt = self.receipt()
        self.assertEqual((receipt['status'], receipt['component']), ('installed', 'fence'))
        self.assertEqual([x['unit'] for x in receipt['createdTmpfiles']], ['jcv-ci-heavy.conf'])
        self.assertEqual(self.systemd.reloads(), 1)
        self.assertFalse(result['started'] or result['enabled'] or result['registered'])
        self.assertTrue(all(call[0] in ('daemon-reload', 'show') for call in self.systemd.calls))

    def test_existing_tmpfiles_definition_refuses_before_any_write(self):
        (self.tmpfiles / 'jcv-ci-heavy.conf').write_text('admin\n')
        with self.assertRaises(ValueError):
            self.install(self.bundle())
        self.assertEqual(os.listdir(self.units), [])
        self.assertEqual((self.tmpfiles / 'jcv-ci-heavy.conf').read_text(), 'admin\n')
        self.assertFalse(self.receipts.exists())

    def test_reload_failure_rolls_back_units_and_tmpfiles(self):
        self.systemd.fail_reloads = {1}
        receipt = self.failed(self.bundle())
        self.assertEqual(os.listdir(self.units), [])
        self.assertEqual(os.listdir(self.tmpfiles), [])
        self.assertIn('jcv-ci-heavy.conf', receipt['rollback']['removedUnits'])
        self.assertTrue(receipt['rollback']['rollbackPassed'])

    def test_rollback_preserves_persistent_fence_state_and_earlier_receipts(self):
        # The installer may only remove the exact unit/tmpfiles inodes this run created. Root
        # state, the op journal, task receipts and earlier install receipts are evidence.
        evidence = {'var/lib/jcv-ci/heavy/private/state.json': b'{"revision":7}\n',
                    'var/lib/jcv-ci/heavy/private/ops/' + 'a' * 32 + '.intent.json': b'{"opId":"a"}\n',
                    'var/lib/jcv-ci/heavy/admission.json': b'{"admit":false}\n',
                    'var/lib/jcv-ci/task-receipts/ci-1-1-1-1/terminal.json': b'{"task":"ci-1-1-1-1"}\n'}
        for relative, data in evidence.items():
            path = self.base / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        self.receipts.mkdir(parents=True, exist_ok=True)
        earlier = self.receipts / '20261010T000000Z-earlier.json'
        earlier.write_text('{"status":"installed"}\n')

        def snapshot():
            return {str(path.relative_to(self.base)): path.read_bytes()
                    for path in sorted((self.base / 'var/lib/jcv-ci').rglob('*')) if path.is_file()}
        before = snapshot()
        self.systemd.fail_reloads = {1}
        receipt = self.failed(self.bundle())
        self.assertTrue(receipt['rollback']['rollbackPassed'])
        self.assertEqual((os.listdir(self.units), os.listdir(self.tmpfiles)), ([], []))
        after = snapshot()
        self.assertEqual({k: v for k, v in after.items() if k in before}, before)  # every byte kept
        self.assertEqual(earlier.read_text(), '{"status":"installed"}\n')
        added = sorted(set(after) - set(before))
        self.assertEqual(len(added), 1)  # only this run's own write-ahead receipt, now rolled back
        self.assertEqual(json.loads(after[added[0]])['status'], 'rolled-back')

    def test_rendered_or_unreviewed_tmpfiles_template_refuses(self):
        for label, text in [('token', b'f /run/jcv-heavy/@TASK@ 0644 root root -\n'),
                            ('bundle path', None)]:
            with self.subTest(label):
                bundle = self.bundle(label.replace(' ', '-'), override={'jcv-ci-heavy.tmpfiles.in': text or
                                     b'd @BUNDLE@ 0755 root root -\n'})
                with self.assertRaises(ValueError):
                    self.install(bundle)
                self.assertEqual(os.listdir(self.tmpfiles), [])

    def test_task_component_is_unchanged_by_the_fence_option(self):
        bundle = build_bundle(self.base / 'task')
        result = self.install(bundle, 'task')
        self.assertEqual(sorted(os.listdir(self.units)), sorted(installer.UNITS))
        self.assertEqual(os.listdir(self.tmpfiles), [])
        self.assertNotIn('component', self.receipt())
        self.assertNotIn('installedTmpfiles', result)


class FenceUnitContractTests(unittest.TestCase):
    """Static unit-file contract only; systemd's own parse and behaviour are native-unverified."""

    def parse(self, name):
        import configparser
        parser = configparser.ConfigParser(interpolation=None, strict=False)
        parser.optionxform = str
        parser.read(HERE / name)
        return parser

    def test_watchdog_is_resident_with_systemd_watchdog_and_no_timer(self):
        unit = self.parse('jcv-ci-watchdog.service.in')['Service']
        self.assertEqual((unit['Type'], unit['Restart'], unit['NotifyAccess']), ('simple', 'always', 'main'))
        self.assertTrue(int(unit['WatchdogSec']) >= 10)
        self.assertIn('staging-ci-watchdog.py', unit['ExecStart'])
        self.assertFalse((HERE / 'jcv-ci-watchdog.timer.in').exists())
        self.assertEqual(self.parse('jcv-ci-watchdog.service.in')['Unit']['StartLimitIntervalSec'], '0')

    def test_reconcile_runs_in_host_namespaces_after_every_boot(self):
        unit = self.parse('jcv-ci-reconcile.service.in')['Service']
        self.assertIn('--operation reconcile --trigger timer', unit['ExecStart'])
        for option in ['PrivateTmp', 'ProtectSystem', 'ProtectHome', 'PrivateMounts', 'PrivateDevices',
                       'ReadOnlyPaths', 'ReadWritePaths', 'TemporaryFileSystem', 'RootDirectory']:
            self.assertNotIn(option, unit)  # cleanup refuses a private mount namespace
        timer = self.parse('jcv-ci-reconcile.timer.in')['Timer']
        self.assertTrue(timer['OnBootSec'] and timer['OnUnitInactiveSec'])
        self.assertEqual(timer['Unit'], 'jcv-ci-reconcile.service')

    def test_tmpfiles_creates_lock_without_replacement_and_private_0700(self):
        lines = [x.split() for x in (HERE / 'jcv-ci-heavy.tmpfiles.in').read_text().splitlines()
                 if x and not x.startswith('#')]
        self.assertIn(['f', '/run/jcv-heavy/slot.lock', '0644', 'root', 'root', '-'], lines)
        self.assertIn(['d', '/var/lib/jcv-ci/heavy/private', '0700', 'root', 'root', '-'], lines)
        self.assertFalse([x for x in lines if x[0] in ('F', 'r', 'R', 'D', 'e', 'x', 'L+', 'w')])


@NOT_ROOT
class PreparationLeaseTests(unittest.TestCase):
    def test_failure_rolls_back_before_releasing_the_lease(self):
        with tempfile.TemporaryDirectory() as directory:
            lock = Path(directory) / 'slot.lock'
            lock.touch()
            real_open = os.open
            options = type('Options', (), {})()
            checked = []

            def fail(args):
                args.created_task = TASK
                raise OSError('controlled partial allocation')

            def rollback(task, budget, held_lock_fd):
                self.assertEqual((task, budget), (TASK, 90))
                self.assertEqual(os.fstat(held_lock_fd).st_ino, lock.stat().st_ino)
                peer = real_open(lock, os.O_RDONLY)
                try:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
                finally:
                    os.close(peer)
                checked.append(True)
                return {'cleanupPassed': True}

            helper = mock.Mock(cleanup_task=rollback)
            with mock.patch.object(preparer.os, 'geteuid', return_value=0), \
                 mock.patch.object(preparer.ci_fence, 'check_entry', return_value=({'claim': None}, 'boot')), \
                 mock.patch.object(preparer.os, 'open', side_effect=lambda *args: real_open(lock, *args[1:])), \
                 mock.patch.object(preparer.Path, 'exists', return_value=False), \
                 mock.patch.object(preparer.Path, 'is_symlink', return_value=False), \
                 mock.patch.object(preparer, '_prepare', side_effect=fail), \
                 mock.patch.object(importlib.util, 'spec_from_file_location') as spec, \
                 mock.patch.object(importlib.util, 'module_from_spec', return_value=helper):
                with self.assertRaises(OSError):
                    preparer.prepare(options)
            self.assertEqual(checked, [True])
            self.assertTrue(options.rollback['cleanupPassed'] and options.rollback['attempted'])
            peer = real_open(lock, os.O_RDONLY)
            try:
                fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(peer)

    def test_untrusted_recovery_artifact_refuses_before_any_allocation(self):
        with tempfile.TemporaryDirectory() as directory:
            lock = Path(directory) / 'slot.lock'
            lock.touch()
            real_open = os.open
            with mock.patch.object(preparer.os, 'geteuid', return_value=0), \
                 mock.patch.object(preparer.ci_fence, 'check_entry', return_value=({'claim': None}, 'boot')), \
                 mock.patch.object(preparer.os, 'open', side_effect=lambda *args: real_open(lock, *args[1:])), \
                 mock.patch.object(preparer.os.path, 'lexists', return_value=True), \
                 mock.patch.object(preparer, 'assert_root_tree', side_effect=ValueError('untrusted artifact')), \
                 mock.patch.object(preparer, '_prepare') as allocate:
                options = type('Options', (), {'bundle': Path(directory), 'task': 'next-0001-abc'})()
                with self.assertRaisesRegex(ValueError, 'untrusted artifact'):
                    preparer.prepare(options)
                allocate.assert_not_called()


@NOT_ROOT
class PreparationRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.lock = self.base / 'slot.lock'
        self.lock.touch()
        self.layout = fence_fixture(self.base, self.lock)
        self.intent = self.layout.intent
        self.fence = self.layout.fence
        files = {name: (HERE / name).read_bytes() for name in
                 ['prepare-ci-task.py', 'cleanup-ci-task.py', 'ci_artifacts.py']}
        manifest = json.dumps({'files': {name: {'sha256': hashlib.sha256(data).hexdigest()}
                                        for name, data in files.items()}}).encode()
        self.bundle = self.base / hashlib.sha256(manifest).hexdigest()
        self.bundle.mkdir()
        for name, data in files.items():
            (self.bundle / name).write_bytes(data)
        (self.bundle / 'manifest.json').write_bytes(manifest)
        self.options = type('Options', (), {'bundle': self.bundle, 'task': 'next-0001-abc'})()
        self.calls = []

    def execute(self, passed=True, sealed=True, retain=False):
        def cleanup_pending(task, held_lock_fd):
            self.calls.append(task)
            self.assertEqual(os.fstat(held_lock_fd).st_ino, self.lock.stat().st_ino)
            peer = os.open(self.lock, os.O_RDONLY)
            try:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(peer)
            if passed and not retain:
                self.intent.unlink(missing_ok=True)
                self.fence.unlink(missing_ok=True)
            return {'cleanupPassed': passed}
        helper = mock.Mock(cleanup_task=cleanup_pending,
            _read_json=lambda path, limit: (json.loads(path.read_text()), 'fixture-digest'))
        with mock.patch.multiple(preparer, LOCK=self.lock, __file__=str(self.bundle/'prepare-ci-task.py') if sealed else str(HERE/'prepare-ci-task.py')), \
             mock.patch.object(preparer.ci_fence, 'DEFAULT', self.layout), \
             mock.patch.object(preparer.os, 'geteuid', return_value=0), \
             mock.patch.object(preparer, 'assert_root_tree'), \
             mock.patch.object(importlib.util, 'spec_from_file_location'), \
             mock.patch.object(importlib.util, 'module_from_spec', return_value=helper), \
             mock.patch.object(preparer, '_prepare', return_value='allocated') as allocate:
            try:
                return preparer.prepare(self.options)
            finally:
                self.allocated = allocate.called

    def test_integrated_intent_recovers_before_new_allocation_under_same_lock(self):
        self.intent.write_text(json.dumps({'unit': UNIT, 'cleanupTask': TASK}))
        self.assertEqual(self.execute(), 'allocated')
        self.assertEqual(self.calls, [TASK])
        self.assertTrue(self.allocated)

    def test_fence_only_recovers_before_new_allocation(self):
        self.fence.write_text(json.dumps({'schemaVersion': 1, 'task': TASK, 'unit': UNIT}))
        self.assertEqual(self.execute(), 'allocated')
        self.assertEqual(self.calls, [TASK])

    def test_conflicting_or_unknown_identity_never_allocates(self):
        for intent, fence in [
            ({'unit': UNIT}, None),
            ({'unit': UNIT, 'cleanupTask': TASK, 'callback': '/untrusted.py'}, None),
            ({'unit': UNIT, 'cleanupTask': TASK}, {'schemaVersion': 1, 'task': 'foreign-task',
                                                  'unit': 'jcv-heavy-task-foreign-task.service'}),
            (None, {'schemaVersion': True, 'task': TASK, 'unit': UNIT}),
        ]:
            with self.subTest(intent=intent, fence=fence):
                self.intent.unlink(missing_ok=True); self.fence.unlink(missing_ok=True)
                if intent is not None: self.intent.write_text(json.dumps(intent))
                if fence is not None: self.fence.write_text(json.dumps(fence))
                with self.assertRaises(ValueError): self.execute()
                self.assertFalse(self.allocated)
                self.assertEqual(self.calls, [])

    def test_blocked_recovery_preserves_journal_and_refuses_allocation(self):
        body = json.dumps({'unit': UNIT, 'cleanupTask': TASK})
        self.intent.write_text(body)
        with self.assertRaisesRegex(ValueError, 'remains blocked'):
            self.execute(passed=False)
        self.assertEqual(self.intent.read_text(), body)
        self.assertFalse(self.allocated)


    def test_unsealed_preparer_never_cleans_or_allocates(self):
        self.intent.write_text(json.dumps({'unit': UNIT, 'cleanupTask': TASK}))
        with self.assertRaisesRegex(ValueError, 'reviewed sealed preparer'):
            self.execute(sealed=False)
        self.assertEqual(self.calls, [])
        self.assertFalse(self.allocated)

    def test_drifted_cleaner_never_cleans_or_allocates(self):
        self.intent.write_text(json.dumps({'unit': UNIT, 'cleanupTask': TASK}))
        (self.bundle / 'cleanup-ci-task.py').write_text('# drift\n')
        with self.assertRaises(ValueError):
            self.execute()
        self.assertEqual(self.calls, [])
        self.assertFalse(self.allocated)

    def test_fresh_identity_cannot_equal_previous_task(self):
        self.options.task = TASK
        self.intent.write_text(json.dumps({'unit': UNIT, 'cleanupTask': TASK}))
        with self.assertRaisesRegex(ValueError, 'fresh task'):
            self.execute()
        self.assertEqual(self.calls, [])
        self.assertFalse(self.allocated)

    def test_incomplete_intent_preserved_without_cleanup(self):
        draft = self.intent.with_suffix('.tmp')
        draft.write_bytes(b'{"unfinished":')
        with self.assertRaisesRegex(ValueError, 'incomplete intent'):
            self.execute()
        self.assertEqual(draft.read_bytes(), b'{"unfinished":')
        self.assertEqual(self.calls, [])
        self.assertFalse(self.allocated)

    def test_false_cleanup_success_cannot_leave_journals(self):
        body = json.dumps({'unit': UNIT, 'cleanupTask': TASK})
        self.intent.write_text(body)
        with self.assertRaisesRegex(ValueError, 'remains blocked'):
            self.execute(retain=True)
        self.assertEqual(self.intent.read_text(), body)
        self.assertFalse(self.allocated)


@NOT_ROOT
class ConsumerRecoveryTests(unittest.TestCase):
    def callback(self, fence, result=None):
        # Execute the actual nested callback, with its closed-over capabilities.
        # No copied validation expression; mutations in source are executed here.
        consumer = ast.parse((HERE / 'run-ci-task.py').read_text())
        main = next(n for n in consumer.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
        recover = next(n for n in main.body if isinstance(n, ast.FunctionDef) and n.name == 'recover')
        cleaner = mock.Mock()
        cleaner._fence_paths.return_value = [Path('/unused-fixture-fence')]
        cleaner._read_json.return_value = (fence, 'fixture-digest')
        cleaner.cleanup_task.return_value = result or {'task': TASK, 'cleanupPassed': True}
        receipt = {}
        persist = mock.Mock()
        scope = {'cleaner': cleaner, 'receipt': receipt, 'receipt_directory': None,
                 'persist': persist, 're': re}
        exec(compile(ast.Module(body=[recover], type_ignores=[]), 'exact-consumer-callback', 'exec'), scope)
        return scope['recover'], cleaner, receipt, persist

    def test_boolean_schema_refuses_before_any_cleanup(self):
        recover, cleaner, receipt, persist = self.callback({'schemaVersion': True, 'task': TASK, 'unit': UNIT})
        with self.assertRaisesRegex(ValueError, 'unknown cleanup fence'):
            recover(None, 123)
        cleaner.cleanup_task.assert_not_called()
        persist.assert_not_called()
        self.assertEqual(receipt, {})

    def test_recovery_outcome_is_persisted_for_previous_identity(self):
        result = {'task': TASK, 'cleanupPassed': True, 'fence': {'recovered': True}}
        recover, cleaner, receipt, persist = self.callback({'schemaVersion': 1, 'task': TASK, 'unit': UNIT}, result)
        recover(None, 123)
        cleaner.cleanup_task.assert_called_once_with(TASK, held_lock_fd=123)
        self.assertEqual(receipt['recoveries'], [result])
        persist.assert_called_once_with(None, receipt)


def kill_child(base):
    """Runs one cleanup that parks inside its drain, for the parent to SIGKILL."""
    os.umask(0o022)
    h = Host(base)
    h.prepare()
    h.add_unit()
    h.mount(h.task / 'root')
    real = h.execute

    def parked(argv, timeout):
        if argv[:2] == ['/usr/bin/systemctl', 'stop']:
            (base / 'stop-in-progress').write_text('')
            time.sleep(60)
        return real(argv, timeout)

    h.execute = parked
    run_cleanup(h, budget=80)
    raise SystemExit('cleanup returned instead of being killed')


if __name__ == '__main__':
    if sys.argv[1:2] == ['--kill-child']:
        kill_child(Path(sys.argv[2]))
    unittest.main()

#!/usr/bin/env python3
"""Unit witnesses for the persistent root fence (ci_fence.py) on disposable trees.

Never run as root: the fixture trusts the test user as its "root" owner.
"""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import ci_fence  # noqa: E402
from ci_fence import Refused  # noqa: E402

BOOT = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
OTHER_BOOT = '11111111-2222-3333-4444-555555555555'
KEY = {'repositoryId': 1186039286, 'runId': 7, 'runAttempt': 1, 'jobId': 9, 'checkRunId': 10}
NOT_ROOT = unittest.skipIf(os.geteuid() == 0, 'static fixture tests never run as root')


def claim(phase='CLAIMED', **override):
    value = {'key': dict(KEY), 'keyDigest': ci_fence.key_digest(KEY), 'kind': 'ci', 'task': 'ci-7-1-9-1',
             'runnerName': 'jcv-staging-7-1-9-1', 'labels': ['jcv-staging-ci', 'jcv-ci-7-1-x'],
             'claimGeneration': 1, 'controllerGeneration': 1, 'rootEpoch': 1, 'bootId': BOOT, 'seq': 1,
             'phase': phase, 'phaseHistory': [], 'leaseDeadline': 100.0, 'claimDeadline': 10000.0,
             'runDeadline': None, 'maxRunSeconds': 3600, 'pins': {}, 'p2Baseline': {}, 'observerUnit': None,
             'drainReason': None, 'workerObserved': None, 'terminal': None, 'cleanup': None, 'outcome': None,
             'evidenceIncomplete': False, 'lastOpId': None, 'lastRenewOpId': None, 'runnerId': None}
    value.update(override)
    return value


class JsonDepthTests(unittest.TestCase):
    def test_json_depth_limit_is_explicit(self):
        for depth in (65, 256, 20000):
            for opening, closing in [('[', ']'), ('{"child":', '}'), ('[{"child":', '}]')]:
                body = opening * depth + '0' + closing * depth
                with self.subTest(depth=depth, opening=opening), self.assertRaises(ValueError):
                    ci_fence.decode(body)

    def test_depth_boundary_strings_and_siblings_are_accepted(self):
        value = {'["\\': '[{' * 20000 + '\\"' + ']}' * 20000, 'siblings': [{}] * 256}
        self.assertEqual(ci_fence.decode(json.dumps(value)), value)
        for opening, closing, count in [('[', ']', 64), ('{"child":', '}', 64), ('[{"child":', '}]', 32)]:
            body = opening * count + '0' + closing * count
            self.assertEqual(ci_fence.decode(body), json.loads(body))

    def test_encoded_json_obeys_the_same_depth_limit(self):
        for encoding in ('utf-8', 'utf-8-sig', 'utf-16', 'utf-16-le', 'utf-16-be',
                         'utf-32', 'utf-32-le', 'utf-32-be'):
            for kind in (bytes, bytearray):
                value = {'text': '中文 \\" [{' * 256}
                with self.subTest(encoding=encoding, kind=kind):
                    self.assertEqual(ci_fence.decode(kind(json.dumps(value, ensure_ascii=False).encode(encoding))), value)
                    body = ('[' * 65 + '0' + ']' * 65).encode(encoding)
                    with self.assertRaises(ValueError): ci_fence.decode(kind(body))

    def test_strict_json_refusals_are_preserved(self):
        for body in ('{"x": 0, "x": 1}', '[NaN]', '[Infinity]', '{', b'"\xff"'):
            with self.subTest(body=body), self.assertRaises(ValueError): ci_fence.decode(body)


@NOT_ROOT
class FenceTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.layout = ci_fence.Layout(root=self.base, trusted_uid=os.getuid())
        for path in [self.layout.lock.parent, self.layout.tasks, self.layout.unit_dir, self.layout.loops,
                     self.layout.boot_id_path.parent, self.layout.proc / 'self', self.layout.state_dir]:
            path.mkdir(parents=True, exist_ok=True)
        self.layout.lock.touch()
        self.layout.boot_id_path.write_text(BOOT + '\n')
        (self.layout.proc / 'self/mountinfo').write_text('1 0 8:1 / / rw - ext4 /dev/sda1 rw\n')

    def reconciled(self, **override):
        with ci_fence.StateLock(self.layout, create=True):
            info = os.stat(self.layout.lock)
            state = dict(ci_fence.new_state(BOOT, epoch=1), bootReconciled=True,
                         lockIdentity=[info.st_dev, info.st_ino], **override)
            return ci_fence.commit(self.layout, None, state)

    # -- schema and transitions --------------------------------------------

    def test_deep_protected_json_is_a_fence_state_refusal(self):
        path = self.layout.state_dir / 'deep.json'
        path.write_text('[' * 256 + '0' + ']' * 256)
        path.chmod(0o600)
        with self.assertRaises(Refused) as caught:
            ci_fence.read_json(path, 4096, self.layout)
        self.assertEqual(caught.exception.code, 'fence-state')
        self.assertEqual(caught.exception.detail, 'unreadable JSON deep.json')

    def test_state_schema_is_exact(self):
        good = dict(ci_fence.new_state(BOOT), revision=1)
        ci_fence.validate_state(good)
        for label, change in {'extra key': {'extra': 1}, 'bool revision': {'revision': True},
                              'bad boot': {'bootId': 'x'}, 'reconciled without lock': {'bootReconciled': True},
                              'bool epoch': {'rootEpoch': True}, 'string quarantine': {'quarantine': 'x'},
                              'claim schema': {'claim': {'phase': 'CLAIMED'}},
                              'claim phase': {'claim': claim('QUARANTINED')},
                              'claim key digest': {'claim': claim(keyDigest='0' * 64)},
                              'claim run budget': {'claim': claim(maxRunSeconds=7201)}}.items():
            with self.subTest(label):
                with self.assertRaises(Refused):
                    ci_fence.validate_state(dict(good, **change))

    def test_fenced_or_finished_phases_never_revive(self):
        for start, target in [('CLEAN', 'CLAIMED'), ('CLEAN', 'RUNNING'), ('DRAINING', 'RUNNING'),
                              ('DRAINING', 'PREPARED'), ('FENCED_RUNNING', 'RUNNING'), ('TERMINAL', 'RUNNING'),
                              ('PREPARED', 'CLAIMED'), ('RUNNING', 'PREPARED'), ('CLAIMED', 'RUNNING')]:
            with self.subTest(start=start, target=target):
                with self.assertRaises(Refused):
                    ci_fence.move(claim(start), target, revision=1)
        moved = ci_fence.move(claim('RUNNING'), 'FENCED_RUNNING', revision=4, reason='heartbeat-lost')
        self.assertEqual(moved['phaseHistory'][-1]['revision'], 5)

    def test_decide_matrix(self):
        now = 200.0
        expired = {'leaseDeadline': 100.0}
        rows = [
            (claim('CLAIMED', **expired), {}, ('DRAINING', 'heartbeat-lost', False)),
            (claim('PREPARED', **expired), {}, ('DRAINING', 'heartbeat-lost', False)),
            (claim('PREPARING', **expired), {'slotFree': False}, ('DRAINING', 'heartbeat-lost', False)),
            (claim('PREPARING', leaseDeadline=900.0), {'slotFree': True}, ('DRAINING', 'prepare-lost', False)),
            (claim('RUNNING', **expired), {'workerAssigned': True}, ('FENCED_RUNNING', 'heartbeat-lost', False)),
            (claim('RUNNING', **expired), {'workerAssigned': None}, ('FENCED_RUNNING', 'heartbeat-lost', False)),
            (claim('RUNNING', **expired), {'workerAssigned': False}, ('DRAINING', 'heartbeat-lost', True)),
            (claim('FENCED_RUNNING', **expired, runDeadline=900.0), {}, None),
            (claim('FENCED_RUNNING', **expired, runDeadline=150.0), {}, ('DRAINING', 'deadline', True)),
            (claim('RUNNING', leaseDeadline=900.0, runDeadline=900.0), {'observerActive': False},
             ('DRAINING', 'observer-lost', True)),
            (claim('TERMINAL'), {'observerActive': False}, ('DRAINING', 'observer-lost', False)),
            (claim('RUNNING', leaseDeadline=900.0, runDeadline=900.0), {'guardBreach': 'p2-health'},
             ('DRAINING', 'p2-guard:p2-health', True)),
            (claim('CLAIMED', leaseDeadline=900.0, claimDeadline=150.0), {}, ('DRAINING', 'deadline', False)),
            (claim('RUNNING', leaseDeadline=900.0, runDeadline=900.0), {'workerAssigned': False}, None),
            (claim('DRAINING', **expired), {'guardBreach': 'x'}, None),
            (claim('CLEAN', **expired), {}, None),
        ]
        for value, observed, expected in rows:
            with self.subTest(phase=value['phase'], observed=observed):
                self.assertEqual(ci_fence.decide(value, now, observed), expected)

    # -- protected files and locks ------------------------------------------

    def test_protected_reads_refuse_symlink_hardlink_writable_and_oversize(self):
        target = self.base / 'value.json'
        target.write_text('{}')
        link = self.base / 'link.json'
        link.symlink_to(target)
        with self.assertRaises(Refused):
            ci_fence.read_protected(link, 100, self.layout)
        hard = self.base / 'hard.json'
        os.link(target, hard)
        with self.assertRaises(Refused):
            ci_fence.read_protected(target, 100, self.layout)
        hard.unlink()
        target.chmod(0o664)
        with self.assertRaises(Refused):
            ci_fence.read_protected(target, 100, self.layout)
        target.chmod(0o644)
        with self.assertRaises(Refused):
            ci_fence.read_protected(target, 1, self.layout)
        with self.assertRaises(Refused):
            ci_fence.read_protected(target, 100, self.layout, private=True)  # 0644 is not private
        self.assertEqual(ci_fence.read_protected(target, 100, self.layout), b'{}')

    def test_state_lock_create_missing_busy_and_replaced(self):
        with self.assertRaises(Refused) as caught:
            with ci_fence.StateLock(self.layout):
                pass
        self.assertEqual(caught.exception.code, 'fence-state-missing')
        with ci_fence.StateLock(self.layout, create=True):
            self.assertEqual(os.stat(self.layout.private).st_mode & 0o777, 0o700)
            self.assertEqual(os.stat(self.layout.state_lock).st_mode & 0o777, 0o600)
            with self.assertRaises(Refused) as caught:
                with ci_fence.StateLock(self.layout, wait=0.1):
                    pass
            self.assertEqual(caught.exception.code, 'state-busy')
        real = ci_fence.fcntl.flock

        def replace_then_lock(fd, operation):
            real(fd, operation)
            replacement = self.layout.private / 'other.lock'
            replacement.touch(mode=0o600)
            os.replace(replacement, self.layout.state_lock)

        with mock.patch.object(ci_fence.fcntl, 'flock', replace_then_lock):
            with self.assertRaises(Refused) as caught:
                with ci_fence.StateLock(self.layout):
                    pass
        self.assertEqual(caught.exception.detail, 'state lock was replaced')

    def test_private_directory_must_stay_0700(self):
        self.reconciled()
        self.layout.private.chmod(0o750)
        with self.assertRaises(Refused):
            ci_fence.ensure_private(self.layout)

    # -- inventory, summary, commit ------------------------------------------

    def test_inventory_sees_every_kind_of_leftover(self):
        self.assertTrue(ci_fence.inventory_clean(ci_fence.inventory(self.layout)))
        def task():
            return self.layout.tasks / 'ci-7-1-9-1'  # the current fixture's tree

        cases = [
            lambda: task().mkdir(),
            lambda: (self.layout.unit_dir / 'jcv-heavy-task-ci-7-1-9-1.service').write_text('x'),
            lambda: (self.layout.unit_dir / 'jcv-heavy-task-ci-7-1-9-1.service.d').mkdir(),
            lambda: self.loop('loop3', str(task() / 'disk.img')),
            lambda: self.mount(str(task() / 'root')),
            lambda: self.private_file('slot.intent.json'),
            lambda: self.private_file('slot.cleanup.tmp'),
            lambda: self.layout.lock.with_suffix('.cleanup.json').write_text('{}'),  # pre-move /run fence
        ]
        for index, make in enumerate(cases):
            with self.subTest(index=index):
                self.setUp()
                make()
                self.assertFalse(ci_fence.inventory_clean(ci_fence.inventory(self.layout)))

    def loop(self, name, backing):
        directory = self.layout.loops / name / 'loop'
        directory.mkdir(parents=True)
        (directory / 'backing_file').write_text(backing + '\n')

    def mount(self, point):
        (self.layout.proc / 'self/mountinfo').write_text(
            '1 0 8:1 / / rw - ext4 /dev/sda1 rw\n100 1 7:3 / {} rw - ext4 /dev/loop3 rw\n'.format(point))

    def private_file(self, name):
        self.layout.private.mkdir(mode=0o700, exist_ok=True)
        (self.layout.private / name).write_text('{}')

    def test_run_inventory_allows_exactly_its_own_allocation(self):
        own = 'ci-7-1-9-1'
        (self.layout.tasks / own).mkdir()
        (self.layout.unit_dir / ('jcv-heavy-task-' + own + '.service')).write_text('x')
        self.loop('loop3', str(self.layout.tasks / own / 'disk.img'))
        self.mount(str(self.layout.tasks / own / 'root'))
        self.assertTrue(ci_fence.inventory_clean(ci_fence.inventory(self.layout), own_task=own))
        self.assertFalse(ci_fence.inventory_clean(ci_fence.inventory(self.layout)))
        self.loop('loop4', str(self.layout.tasks / 'ci-other-1' / 'disk.img'))
        self.assertFalse(ci_fence.inventory_clean(ci_fence.inventory(self.layout), own_task=own))

    def test_summary_admits_only_an_idle_reconciled_current_boot(self):
        state = self.reconciled()
        self.assertTrue(json.loads(self.layout.admission.read_text())['admit'])
        cases = {'boot-mismatch': dict(state, bootId=OTHER_BOOT),
                 'boot-unreconciled': dict(state, bootReconciled=False),
                 'quarantined': dict(state, quarantine={'reason': 'x'}),
                 'claim-active': dict(state, claim=claim())}
        for reason, value in cases.items():
            self.assertEqual(ci_fence.summary(self.layout, value, BOOT)['reason'], reason)
        self.assertEqual(ci_fence.summary(self.layout, None, BOOT)['reason'], 'state-missing')
        self.private_file('slot.cleanup.json')
        self.assertEqual(ci_fence.summary(self.layout, state, BOOT)['reason'], 'cleanup-fence')
        (self.layout.private / 'slot.cleanup.json').unlink()
        self.private_file('slot.intent.json')
        self.assertEqual(ci_fence.summary(self.layout, state, BOOT)['reason'], 'intent-present')

    def test_commit_is_monotonic_private_and_publishes_public_summary(self):
        state = self.reconciled()
        with ci_fence.StateLock(self.layout):
            again = ci_fence.commit(self.layout, state, dict(state, claim=claim()), 'a' * 32)
        self.assertEqual((again['revision'], again['lastOpId']), (state['revision'] + 1, 'a' * 32))
        self.assertEqual(os.stat(self.layout.state).st_mode & 0o777, 0o600)
        self.assertEqual(os.stat(self.layout.admission).st_mode & 0o777, 0o644)
        self.assertEqual(json.loads(self.layout.admission.read_text())['reason'], 'claim-active')
        with self.assertRaises(Refused):
            with ci_fence.StateLock(self.layout):
                ci_fence.commit(self.layout, again, dict(again, claim=claim(phase='BOGUS')))
        self.assertEqual(ci_fence.load_state(self.layout)['revision'], again['revision'])

    def test_deny_publish_survives_missing_private_state(self):
        self.layout.admission.write_text(json.dumps({'admit': True}))
        ci_fence.block_admission(self.layout, 'cleanup-fence')  # no private directory at all
        self.assertEqual(json.loads(self.layout.admission.read_text())['reason'], 'cleanup-fence')
        self.assertIsNone(ci_fence.refresh_admission(self.layout))
        self.assertFalse(json.loads(self.layout.admission.read_text())['admit'])

    def test_entry_check_requires_reconciled_boot_lock_inode_and_no_quarantine(self):
        fd = os.open(self.layout.lock, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        with self.assertRaises(Refused) as caught:
            ci_fence.check_entry(self.layout, fd)
        self.assertEqual(caught.exception.code, 'fence-state-missing')
        state = self.reconciled()
        self.assertEqual(ci_fence.check_entry(self.layout, fd)[1], BOOT)
        for label, value, code in [('boot', dict(state, bootId=OTHER_BOOT), 'boot-mismatch'),
                                   ('unreconciled', dict(state, bootReconciled=False), 'boot-unreconciled'),
                                   ('quarantine', dict(state, quarantine={'reason': 'x'}), 'quarantined'),
                                   ('lock', dict(state, lockIdentity=[1, 2]), 'lock-identity')]:
            with self.subTest(label):
                with self.assertRaises(Refused) as caught:
                    ci_fence.check_entry(self.layout, fd, state=value)
                self.assertEqual(caught.exception.code, code)


class BundleReachabilityTests(unittest.TestCase):
    """Every file a sealed entry point loads, imports or names is itself in the sealed bundle.

    Bundle files are written 0644 (build-ci-bundle.py), so every unit and gateway launch
    must go through /usr/bin/python3 -B; a helper missing from FILES would fail only on
    the real host, after an install, which no offline test could otherwise notice.
    """

    def setUp(self):
        import ast
        import importlib.util
        self.ast = ast
        spec = importlib.util.spec_from_file_location('bundle_builder', HERE / 'build-ci-bundle.py')
        builder = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(builder)
        self.sealed = set(builder.FILES) | {'with-heavy-slot.py'}
        self.source = {name: (HERE / name if name != 'with-heavy-slot.py' else HERE.parent.parent / 'scripts' / name)
                       for name in self.sealed}
        local = {path.name for path in HERE.iterdir() if path.is_file() and '.test.' not in path.name}
        self.local = local | {'with-heavy-slot.py'}

    def test_every_sealed_python_reference_is_sealed(self):
        missing = {}
        for name, path in self.source.items():
            if not name.endswith('.py'):
                continue
            tree = self.ast.parse(path.read_text())
            for node in self.ast.walk(tree):
                wanted = []
                if isinstance(node, self.ast.Import):
                    wanted = [alias.name + '.py' for alias in node.names]
                elif isinstance(node, self.ast.ImportFrom) and node.module and not node.level:
                    wanted = [node.module + '.py']
                elif isinstance(node, self.ast.Constant) and isinstance(node.value, str):
                    wanted = [node.value]
                for target in wanted:
                    if target in self.local and target not in self.sealed:
                        missing.setdefault(name, set()).add(target)
        self.assertEqual(missing, {})

    def test_units_reach_only_sealed_files_through_the_interpreter(self):
        import re
        for name in sorted(self.sealed):
            if not name.endswith('.in') or 'tmpfiles' in name:
                continue
            text = self.source[name].read_text()
            for target in re.findall(r'@BUNDLE@/([^\s]+)', text):
                self.assertIn(target, self.sealed, name)
            for line in text.splitlines():
                if not (line.startswith('ExecStart=') and '@BUNDLE@' in line):
                    continue
                self.assertTrue(line.startswith('ExecStart=/usr/bin/python3 '), line)  # files are 0644
                script = re.search(r'@BUNDLE@/([^\s]+\.py)', line).group(1)
                imports = {node.names[0].name for node in self.ast.walk(self.ast.parse(self.source[script].read_text()))
                           if isinstance(node, self.ast.Import)}
                if {name + '.py' for name in imports} & self.sealed:  # a root import would write __pycache__
                    self.assertIn(' -B ', line, line)

    def test_preparer_installer_and_gateway_name_only_sealed_files(self):
        import importlib.util
        loaded = {}
        for module, file in [('preparer_files', 'prepare-ci-task.py'), ('installer_files', 'install-ci-services.py')]:
            spec = importlib.util.spec_from_file_location(module, HERE / file)
            loaded[file] = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(loaded[file])
        self.assertLessEqual(set(loaded['prepare-ci-task.py'].FILES), self.sealed)
        installer = loaded['install-ci-services.py']
        templates = {unit + '.in' for unit in installer.UNITS + installer.FENCE_UNITS} | set(installer.TMPFILES.values())
        self.assertLessEqual(templates, self.sealed)
        gateway = (HERE / 'staging-ci-reconcile.py').read_text()
        self.assertIn("'/usr/bin/python3', '-B', str(bundle / 'run-ci-task.py')", gateway)


if __name__ == '__main__':
    unittest.main()

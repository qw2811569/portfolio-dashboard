#!/usr/bin/env python3
"""The proof driver against the persistent root fence, on disposable roots.

A. Admission: the driver's own fence_precheck/root_fence_admission/fence_status
   with the real ci_fence and the real staging-ci-reconcile reconcile_pass
   (called in-process instead of through its root-only CLI) on a temporary
   tree. The reconciler, never the driver, creates state and the boot receipt.
B. Sequence: main's real outer Try (body, handlers, finally, final return) and
   every real nested def, spliced from the driver's AST. Only host effects are
   a model ("World"): the sealed preparer refuses while any allocation or
   journal exists (as ci_fence.begin_prepare/recover_pending do), with-heavy-slot
   holds a real flock on the fixture lock, the reconciler cleans unclaimed
   allocations. Negative worlds (a gate that fails open, a reconciler that does
   nothing, ...) must make the driver fail closed. The model is not the gate:
   its fidelity to prepare/cleanup/reconcile is covered by root-cleanup and
   staging-ci-reconcile tests, and native behaviour stays unverified.
C. Order: main() refuses foreign fence state before its output directory and
   reconciles before any fixture exists.
GO-static evidence only. Never run as root.
"""

import ast
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
import ci_fence  # noqa: E402
from ci_artifacts import tree_digest  # noqa: E402

DRIVER = Path(os.environ.get('DRIVER', str(HERE / 'root-proof-driver.py')))
NOT_ROOT = unittest.skipIf(os.geteuid() == 0, 'fixture tests never run as root')
BOOT = '0d5c3f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6'
OTHER_BOOT = '11111111-2222-3333-4444-555555555555'


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


driver = load('driver_fence_under_test', DRIVER)
recon = load('staging_ci_reconcile_for_proof', HERE / 'staging-ci-reconcile.py')


def directory(path, mode=0o755):
    path.mkdir(parents=True, exist_ok=True)
    for part in [path, *path.parents]:
        if not str(part).startswith(str(directory.base)):
            break
        part.chmod(mode if part == path else 0o755 if part != directory.base else 0o700)
    return path


def fence_root(base, boot=BOOT):
    """Installed layout (tmpfiles): lock, public and private directories; nothing reconciled."""
    directory.base = base
    layout = ci_fence.Layout(root=base, trusted_uid=os.getuid())
    for path in [layout.lock.parent, layout.state_dir, layout.tasks, layout.receipts, layout.unit_dir,
                 layout.loops, layout.boot_id_path.parent, layout.proc / 'self']:
        directory(path)
    directory(layout.private, 0o700)
    layout.lock.touch()
    layout.lock.chmod(0o644)
    layout.boot_id_path.write_text(boot + '\n')
    return layout


def identity_of(layout):
    info = os.stat(layout.lock)
    return [info.st_dev, info.st_ino]


def reconcile_runner(layout, calls, refuse=False, noop=False):
    """Stand-in for the CLI's subprocess: the real reconcile_pass, the CLI's answer shape."""
    def run(command, timeout=40):
        if not str(command[2]).endswith('staging-ci-reconcile.py'):
            raise AssertionError('unexpected command %r' % (command,))
        trigger = command[command.index('--trigger') + 1]
        calls.append(trigger)
        if refuse:
            return subprocess.CompletedProcess(command, 2, json.dumps(
                {'accepted': False, 'refusal': {'code': 'fence-state-missing'}}), '')
        result = {'trigger': trigger, 'actions': [], 'cleanups': []} if noop else \
            recon.reconcile_pass(layout, trigger)
        return subprocess.CompletedProcess(command, 0, json.dumps(
            {'schemaVersion': 1, 'operation': 'reconcile', 'accepted': True, 'result': result}), '')
    return run


def inactive(unit):
    return {'LoadState': 'not-found', 'ActiveState': 'inactive'}


def claim_state(layout, boot=BOOT):
    key = {'repositoryId': 1, 'runId': 2, 'runAttempt': 1, 'jobId': 3, 'checkRunId': 4}
    claim = {'key': key, 'keyDigest': ci_fence.key_digest(key), 'kind': 'ci', 'task': 'ci-2-1-3-1',
             'runnerName': 'jcv-staging-2-1-3-1', 'labels': ['jcv-staging-ci', 'x'], 'claimGeneration': 1,
             'controllerGeneration': 1, 'rootEpoch': 1, 'bootId': boot, 'seq': 1, 'phase': 'CLEAN',
             'phaseHistory': [], 'leaseDeadline': 0, 'claimDeadline': 0, 'runDeadline': None,
             'maxRunSeconds': 60, 'pins': {}, 'p2Baseline': None, 'observerUnit': None, 'drainReason': None,
             'workerObserved': None, 'terminal': None, 'cleanup': None, 'outcome': 'completed',
             'evidenceIncomplete': False, 'lastOpId': None, 'lastRenewOpId': None, 'runnerId': None}
    state = dict(ci_fence.new_state(boot, epoch=1), revision=1, bootReconciled=True,
                 lockIdentity=identity_of(layout), claim=claim)
    ci_fence.validate_state(state)
    ci_fence.write_atomic(layout.state, ci_fence.canonical(state), 0o600)
    return state


@NOT_ROOT
class A_Admission(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.layout = fence_root(self.base)
        self.output = directory(self.base / 'out')
        self.bundle = self.base / 'opt/jcv-ci/artifacts' / ('a' * 64)
        self.calls = []
        self.units = {unit: inactive(unit) for unit in driver.FENCE_UNITS}
        patcher = mock.patch.object(driver, 'properties', side_effect=lambda unit: dict(self.units[unit]))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.tmp.cleanup)

    def admit(self, **options):
        with mock.patch.object(driver, 'run', reconcile_runner(self.layout, self.calls, **options)):
            before = driver.fence_precheck(self.layout)
            return before, driver.root_fence_admission(self.bundle, identity_of(self.layout), self.output, self.layout)

    def test_fresh_host_is_admitted_only_through_the_reconcilers_boot_receipt(self):
        before, admitted = self.admit()
        self.assertEqual(self.calls, ['boot'])
        self.assertIsNone(before['stateRevision'])
        status = admitted['status']
        self.assertTrue(status['idle'], status['checks'])
        receipt = json.loads((self.layout.boots / (BOOT + '.json')).read_text())
        self.assertEqual(receipt['lockIdentity'], identity_of(self.layout))
        self.assertEqual(status['bootReceipt'], receipt)
        self.assertIn('boot-reconciled', admitted['reconcile']['actions'])
        self.assertTrue((self.output / 'boot-reconcile.json').exists(), 'raw reconciler answer preserved')

    def test_driver_never_invents_admission_when_the_reconciler_does_nothing(self):
        with self.assertRaisesRegex(ValueError, 'not an idle reconciled boot'):
            self.admit(noop=True)
        self.assertFalse(self.layout.state.exists())
        self.assertFalse(self.layout.admission.exists())

    def test_refused_reconcile_refuses(self):
        with self.assertRaisesRegex(RuntimeError, 'sealed root reconcile refused'):
            self.admit(refuse=True)

    def test_same_boot_needs_the_existing_receipt_and_slot_inode(self):
        self.admit()
        revision = json.loads(self.layout.state.read_text())['revision']
        _, again = self.admit()
        self.assertTrue(again['status']['idle'])
        self.assertEqual(json.loads(self.layout.state.read_text())['revision'], revision, 'no new epoch')
        os.unlink(self.layout.boots / (BOOT + '.json'))
        with self.assertRaisesRegex(ValueError, 'not an idle reconciled boot'):
            self.admit()
        self.assertFalse(driver.fence_status(self.layout, identity_of(self.layout))['checks']['bootReceipt'])

    def test_replaced_slot_inode_quarantines_and_refuses(self):
        self.admit()
        old = identity_of(self.layout)
        replacement = self.layout.lock.with_name('slot.lock.new')  # created first: a new inode number
        replacement.touch()
        replacement.chmod(0o644)
        os.replace(replacement, self.layout.lock)
        self.assertNotEqual(identity_of(self.layout), old)
        with self.assertRaisesRegex(ValueError, 'not an idle reconciled boot'):
            self.admit()
        state = json.loads(self.layout.state.read_text())
        self.assertEqual(state['quarantine']['reason'], 'lock-inode-replaced')
        checks = driver.fence_status(self.layout, identity_of(self.layout))['checks']
        self.assertEqual((checks['noQuarantine'], checks['sameLockInode']), (False, False))

    def test_previous_boot_is_reconciled_by_root_not_by_the_driver(self):
        self.admit()
        self.layout.boot_id_path.write_text(OTHER_BOOT + '\n')
        _, admitted = self.admit()
        self.assertTrue(admitted['status']['idle'])
        self.assertIn('boot-changed', admitted['reconcile']['actions'])
        self.assertTrue((self.layout.boots / (OTHER_BOOT + '.json')).exists())

    def refused_before_mutation(self, message):
        snapshot = {path: path.read_bytes() for path in self.base.rglob('*') if path.is_file()}
        calls = len(self.calls)
        with mock.patch.object(driver, 'run', reconcile_runner(self.layout, self.calls)):
            with self.assertRaisesRegex(ValueError, message):
                driver.fence_precheck(self.layout)
        self.assertEqual(len(self.calls), calls, 'reconciler invoked after a refusal')
        self.assertEqual({path: path.read_bytes() for path in self.base.rglob('*') if path.is_file()}, snapshot)

    def test_missing_state_with_history_refuses(self):
        directory(self.layout.ops, 0o700)
        (self.layout.ops / ('0' * 32 + '.intent.json')).write_text('{}')
        self.refused_before_mutation('history survives without its state')

    def test_unreleased_ci_claim_refuses(self):
        claim_state(self.layout)
        self.refused_before_mutation('holds a CI claim')

    def test_quarantine_refuses(self):
        self.admit()
        state = json.loads(self.layout.state.read_text())
        state['quarantine'] = {'reason': 'reconcile-cleanup-blocked', 'sinceUtc': 'x', 'revision': 9}
        ci_fence.write_atomic(self.layout.state, ci_fence.canonical(state), 0o600)
        self.refused_before_mutation('quarantined')

    def test_foreign_allocation_or_journal_is_never_cleaned(self):
        for kind in ['task', 'unit', 'intent', 'fence', 'legacy-intent']:
            with self.subTest(kind=kind):
                path = {'task': self.layout.tasks / 'task-0001-abc',
                        'unit': self.layout.unit_dir / 'jcv-heavy-task-task-0001-abc.service',
                        'intent': self.layout.intent, 'fence': self.layout.fence,
                        'legacy-intent': self.layout.lock.with_suffix('.intent.json')}[kind]
                path.mkdir() if kind == 'task' else path.write_text('{}')
                self.refused_before_mutation('inventory is not empty')
                self.assertTrue(path.exists(), 'driver cleaned foreign state')
                path.rmdir() if kind == 'task' else path.unlink()

    def test_running_natural_reconciler_refuses(self):
        for unit in driver.FENCE_UNITS:
            with self.subTest(unit=unit):
                self.units[unit] = {'LoadState': 'loaded', 'ActiveState': 'active'}
                self.refused_before_mutation('natural reconciler is running')
                self.units[unit] = inactive(unit)


# ------------------------------------------------------------------ B: sequence

SOURCE = DRIVER.read_bytes()
TREE = ast.parse(SOURCE)
MAIN = next(n for n in TREE.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
TRY = [n for n in MAIN.body if isinstance(n, ast.Try) and n.finalbody][-1]
RETURN = MAIN.body[-1]
assert isinstance(RETURN, ast.Return)
NESTED = [n for n in MAIN.body if isinstance(n, ast.FunctionDef)]
harness_def = copy.deepcopy(MAIN)
harness_def.name = 'harness'
harness_def.args = ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[])
harness_def.body = [copy.deepcopy(TRY), copy.deepcopy(RETURN)]
CODE = compile(ast.fix_missing_locations(ast.Module(body=[harness_def, *map(copy.deepcopy, NESTED)],
                                                    type_ignores=[])), str(DRIVER), 'exec')
MANAGED = ['jcv-ci-egress.socket', 'jcv-ci-egress.service', 'jcv-ci-release-watch.service', 'jcv-ci-release-watch.timer']
INSTALLER = '''class InstallFailed(Exception):
    def __init__(self, receipt):
        super().__init__('NONSECRET install failure')
        self.receipt = receipt
UNITS = %r
def write_unit(name, data, created):
    created.append(name)
def rollback(created):
    # Same receipt shape as install-ci-services.rollback (fidelity: root-cleanup.test.py).
    return {'removedUnits': list(reversed(created)), 'retainedUnits': [], 'missingUnits': [],
            'daemonReloaded': True, 'elapsedSeconds': 0.0, 'rollbackPassed': True}
def install(bundle):
    made = []
    try:
        for name in UNITS:
            write_unit(name, b'', made)
    except OSError as error:
        raise InstallFailed({'schemaVersion': 1, 'status': 'rolled-back', 'bundle': str(bundle),
                             'bundleSha256': bundle.name, 'failure': type(error).__name__,
                             'rollback': rollback(made)})
    return {'createdUnits': list(made)}
''' % (MANAGED,)
UNIT_TEXT = '[Service]\nPrivateNetwork=yes\nProtectHome=yes\n'
NEGATIVE = {'negative-network': {'hostTcpDenied', 'metadataDenied'}, 'negative-home': {'homeDenied'},
            'negative-socket': {'hostSocketDenied'}}
PROBE_CHECKS = ['hostTcpDenied', 'metadataDenied', 'homeDenied', 'hostSocketDenied', 'publicHttpsProxy']


def exit_code(suffix):
    if suffix.endswith('failed') or suffix.startswith('negative-'):
        return 1
    if suffix.endswith('timeout'):
        return 124
    return 0


class Process:
    def __init__(self, world, kind, **fields):
        self.world, self.kind, self.returncode, self.pid = world, kind, None, world.pid()
        self.__dict__.update(fields)

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        if self.returncode is None:
            self.world.finish(self)
        if self.returncode is None:
            raise subprocess.TimeoutExpired(self.kind, timeout)
        return self.returncode

    def send_signal(self, sig):
        self.world.signal(self, sig)

    def terminate(self):
        self.world.stop(self, -signal.SIGTERM)

    def kill(self):
        self.world.stop(self, -signal.SIGKILL)


class Cleaner:
    """In-process sealed cleaner stand-in for blocked_cleanup_control's injected umount refusal."""

    def __init__(self, world):
        self.world = world

    def _execute(self, command, timeout):
        return subprocess.CompletedProcess(command, 0, '', '')

    def cleanup_task(self, task, budget=90):
        self.world.events.append(('inprocess-cleanup', task))
        self.world.write(self.world.layout.fence, {'schemaVersion': 1, 'task': task,
                                                    'unit': 'jcv-heavy-task-' + task + '.service'})
        if self._execute(['/usr/bin/umount', str(self.world.layout.tasks / task / 'root')], 30).returncode:
            return {'task': task, 'cleanupPassed': False, 'blocked': {'stage': 'unmount'}}
        self.world.remove(task)
        return {'task': task, 'cleanupPassed': True}


class World:
    """Host model: allocations, unit table, journals and the kernel lease (a real flock)."""

    def __init__(self, layout, **faults):
        self.layout = layout
        self.faults = faults
        self.units = {}
        self.allocations = {}
        self.started = {}
        self.writers = set()
        self.busy = set()
        self.holder = None
        self.lease = None
        self.queue = []
        self.events = []
        self.peak = 0
        self.serial = 0
        self.last = 0

    # -- basics
    def pid(self):
        self.serial += 1
        return 40000 + self.serial

    def clock(self):
        self.last = max(self.last + 1, int(time.monotonic() * 1e6) + 1)
        return self.last

    def write(self, path, value):
        path.write_text(json.dumps(value))

    def journals(self):
        return {name: path for name, path in self.layout.journals().items() if os.path.lexists(path)}

    def named(self, path):
        if not os.path.lexists(path):
            return None
        value = json.loads(path.read_text())
        return value.get('cleanupTask') or value.get('task') or value['unit'][len('jcv-heavy-task-'):-len('.service')]

    def unit(self, task):
        return 'jcv-heavy-task-' + task + '.service'

    def properties(self, unit):
        return dict(self.units.get(unit, {'LoadState': 'not-found', 'ActiveState': 'inactive', 'MainPID': '0',
                                          'ExecMainStartTimestampMonotonic': '0',
                                          'StateChangeTimestampMonotonic': '0', 'ControlGroup': '',
                                          'DropInPaths': ''}))

    def empty(self, group):
        return not group or not any(row.get('ControlGroup') == group and row['ActiveState'] != 'inactive'
                                    and row['ActiveState'] != 'failed' for row in self.units.values())

    def live(self, pid):
        return pid in self.writers

    # -- the kernel lease
    def acquire(self, process):
        if self.holder is not None:
            return False
        import fcntl
        self.lease = open(self.layout.lock, 'rb')
        fcntl.flock(self.lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.holder = process
        return True

    def release(self, process):
        if self.holder is process:
            self.lease.close()
            self.lease = self.holder = None
            for waiting in list(self.queue):
                self.queue.remove(waiting)
                self.ordinary(waiting)

    # -- allocation
    def allocate(self, task):
        task_dir = self.layout.tasks / task
        (task_dir / 'root').mkdir(parents=True)
        unit = self.unit(task)
        self.write(task_dir / 'allocation.json', {'task': task, 'unit': unit,
                                                  'unitSha256': hashlib.sha256(UNIT_TEXT.encode()).hexdigest()})
        (self.layout.unit_dir / unit).write_text(UNIT_TEXT)
        prepared = {'task': task, 'unit': unit, 'root': str(task_dir / 'root'), 'source': 'agent',
                    'started': False, 'registered': False}
        self.write(task_dir / 'prepared.json', prepared)
        self.units[unit] = {'LoadState': 'loaded', 'ActiveState': 'inactive', 'MainPID': '0',
                            'ExecMainStartTimestampMonotonic': '0', 'StateChangeTimestampMonotonic': '0',
                            'ControlGroup': '', 'DropInPaths': ''}
        self.allocations[task] = {'unit': unit}
        self.peak = max(self.peak, len(self.allocations))
        self.events.append(('allocated', task))
        return prepared

    def start(self, process, task):
        unit = self.unit(task)
        writer = self.pid()
        row = dict(self.units[unit], ActiveState='active', MainPID=str(self.pid()),
                   ExecMainStartTimestampMonotonic=str(self.clock()), ControlGroup='/system.slice/' + unit,
                   CPUQuotaPerSecUSec='2s', MemoryMax=str(8 * 1024 ** 3), MemorySwapMax='0', TasksMax='512',
                   AllowedCPUs='2-3', probeUidObserved=900, writerObserved=True)
        self.units[unit] = row
        self.writers.add(writer)
        suffix = task.split('-', 2)[2]
        failed = NEGATIVE.get(suffix, set())
        probe = {'pid': int(row['MainPID']), 'writerPid': writer, 'uid': 900,
                 'checks': {name: name not in failed for name in PROBE_CHECKS}}
        self.started[unit] = (process, dict(row), probe)
        process.task, process.writer = task, writer
        self.events.append(('started', task))

    def stop_unit(self, task, failed=False):
        unit = self.unit(task)
        row = self.units.get(unit)
        if row and row['ActiveState'] in ('active', 'deactivating'):
            row.update(ActiveState='failed' if failed else 'inactive', MainPID='0',
                       StateChangeTimestampMonotonic=str(self.clock()), ControlGroup='')
        for process, _, probe in [self.started.get(unit, (None, None, {}))]:
            self.writers.discard(probe.get('writerPid'))

    def remove(self, task, by='cleanup'):
        if task not in self.allocations and not os.path.lexists(self.layout.tasks / task):
            return
        self.stop_unit(task)
        shutil.rmtree(self.layout.tasks / task, ignore_errors=True)
        unit = self.unit(task)
        (self.layout.unit_dir / unit).unlink(missing_ok=True)
        self.units[unit] = self.properties('not-a-unit')
        for path in [self.layout.intent, self.layout.fence]:
            if self.named(path) == task:
                path.unlink()
        self.allocations.pop(task, None)
        self.busy.discard(task)
        self.events.append(('removed', task, by))

    # -- commands
    def run(self, command, timeout=40):
        script = Path(str(command[2])).name if len(command) > 2 else ''
        if script == 'prepare-ci-task.py':
            return self.prepare(command)
        if script == 'cleanup-ci-task.py':
            task = command[command.index('--task') + 1]
            if task in self.busy:
                return subprocess.CompletedProcess(command, 2, json.dumps({'cleanupPassed': False}), '')
            self.remove(task)
            return subprocess.CompletedProcess(command, 0, json.dumps({'cleanupPassed': True}), '')
        if script == 'staging-ci-reconcile.py':
            return self.reconcile(command)
        if command[0] == '/usr/bin/systemctl':
            return subprocess.CompletedProcess(command, 0, '', '')
        raise AssertionError('unexpected command %r' % (command,))

    def prepare(self, command):
        task = command[command.index('--task') + 1]
        def refused(kind):
            self.events.append(('prepare-refused', task, kind))
            return subprocess.CompletedProcess(command, 2, json.dumps({'refused': kind, 'started': False,
                'rollback': {'cleanupPassed': False, 'attempted': False}}), '')
        if self.holder is not None:
            return refused('BlockingIOError')
        journals = self.journals()
        if journals:  # recover_pending: the sealed preparer's own recovery
            previous = self.named(self.layout.intent) or self.named(self.layout.fence)
            if previous in self.busy and not self.faults.get('preparer_recovers_busy'):
                return refused('ValueError')
            self.busy.discard(previous)
            self.remove(previous, by='preparer')
        if self.allocations and not self.faults.get('gate_open'):
            leaves = self.faults.get('refusal_leaves')  # a refusal that forgot its own partial allocation
            if leaves == 'task':
                (self.layout.tasks / task).mkdir()
            elif leaves == 'unit':
                (self.layout.unit_dir / self.unit(task)).write_text(UNIT_TEXT)
            return refused('Refused')  # ci_fence.begin_prepare: inventory-dirty
        return subprocess.CompletedProcess(command, 0, json.dumps(self.allocate(task)), '')

    def reconcile(self, command):
        trigger = command[command.index('--trigger') + 1]
        cleanups = []
        if self.holder is None and not self.faults.get('reconcile_noop'):
            targets = set(self.allocations) | {self.named(path) for path in self.journals().values()}
            for task in sorted(target for target in targets if target):
                passed = task not in self.busy
                if passed:
                    self.remove(task, by='reconciler')
                    receipts = directory(self.layout.receipts / task)
                    self.write(receipts / ('reconcile-%s-%d.json' % (trigger, self.serial)),
                               {'task': task, 'cleanup': {'cleanupPassed': True}, 'evidenceIncomplete': True})
                    terminal = receipts / 'terminal.json'
                    if self.faults.get('reconcile_rewrites_terminal') and terminal.exists():
                        self.write(terminal, {'rewritten': True})
                cleanups.append({'task': task, 'cleanupPassed': passed})
        self.events.append(('reconcile', trigger, [row['task'] for row in cleanups]))
        return subprocess.CompletedProcess(command, 0, json.dumps({'schemaVersion': 1, 'operation': 'reconcile',
            'accepted': True, 'result': {'trigger': trigger, 'actions': [], 'cleanups': cleanups}}), '')

    # -- processes
    def popen(self, command, **options):
        command = [str(part) for part in command]
        if command[0] == '/usr/bin/sleep':
            task = Path(options['cwd']).parent.name
            self.busy.add(task)
            return Process(self, 'holder', task=task)
        if command[2].endswith('with-heavy-slot.py'):
            if '--unit' in command:
                return self.managed(command)
            rest = command[command.index('-c') + 2:]
            process = Process(self, 'ordinary', args=rest)
            # Only the drain contender; an early one bypasses both the lease and the journals.
            early = self.faults.get('contender_early') if len(rest) == 3 else None
            if self.holder is not None and not early:
                self.queue.append(process)
            else:
                self.ordinary(process, bypass=bool(early))
            if early == 'misreports':  # started inside the drain but claims a clean, later start
                self.write(Path(rest[2]), {'startedMonotonic': 1e9, 'checks': {'priorUnitStopped': True,
                           'priorCgroupEmpty': True, 'priorWriterGone': True}})
                process.returncode = 0
            return process
        if command[2].endswith('run-ci-task.py'):
            return self.integrated(command[command.index('--task') + 1])
        if command[2] == '-c':
            return self.paused(command[-2], Path(command[-1]))
        raise AssertionError('unexpected process %r' % (command,))

    def managed(self, command):
        unit = command[command.index('--unit') + 1]
        task = unit[len('jcv-heavy-task-'):-len('.service')]
        process = Process(self, 'managed', task=task, integrated=False, code=None)
        if not self.acquire(process):
            raise AssertionError('a managed controller started while the lease was held')
        if os.path.lexists(self.layout.fence) and not self.faults.get('managed_ignores_fence'):
            process.returncode = 2
            self.release(process)
            self.events.append(('managed-refused', task))
            return process
        if os.path.lexists(self.layout.intent):  # with-heavy-slot's own plain-intent recovery
            self.events.append(('managed-recovered', self.named(self.layout.intent)))
        self.write(self.layout.intent, {'unit': unit})
        self.start(process, task)
        return process

    def integrated(self, task):
        process = Process(self, 'integrated', task=task, integrated=True, code=None)
        if not self.acquire(process):
            raise AssertionError('a consumer started while the lease was held')
        if self.journals() or set(self.allocations) != {task}:  # ci_fence.begin_run inventory
            process.returncode = 2
            self.release(process)
            return process
        self.write(self.layout.intent, {'unit': self.unit(task), 'cleanupTask': task})
        directory(self.layout.receipts / task)
        self.start(process, task)
        return process

    def paused(self, task, target):
        """run-ci-task paused in cleanup after unmount and intent removal: the fence remains."""
        process = self.integrated(task)
        self.stop_unit(task)
        self.write(self.layout.receipts / task / 'terminal.json', {'task': task, 'controllerExitCode': 0})
        self.write(self.layout.fence, {'schemaVersion': 1, 'task': task, 'unit': self.unit(task)})
        self.layout.intent.unlink()
        self.write(target, {'intentAbsent': not self.layout.intent.exists(),
                            'fencePresent': self.layout.fence.exists()})
        process.paused = True
        return process

    def ordinary(self, process, bypass=False):
        process.started = self.clock()
        if self.journals() and not self.faults.get('ordinary_ignores_journals') and not bypass:
            process.returncode = 2
            return
        if len(process.args) == 3:  # drain contender: unit, writer, target
            unit, writer, target = process.args
            row = self.properties(unit)
            checks = {'priorUnitStopped': row['ActiveState'] in ['inactive', 'failed'],
                      'priorCgroupEmpty': self.empty(row['ControlGroup']),
                      'priorWriterGone': not self.live(int(writer))}
        else:
            task, unit, target, writer, intent, fence = process.args
            row = self.properties(Path(unit).name)
            checks = {'taskAbsent': not Path(task).exists(), 'unitFileAbsent': not Path(unit).exists(),
                      'intentAbsent': not Path(intent).exists(), 'fenceAbsent': not Path(fence).exists(),
                      'writerGone': not self.live(int(writer)), 'mountAbsent': True, 'loopAbsent': True,
                      'unitNotLoaded': row['LoadState'] == 'not-found' and row['ActiveState'] == 'inactive' and
                                       row['ControlGroup'] == ''}
        self.write(Path(target), {'startedMonotonic': process.started / 1e6, 'checks': checks})
        process.returncode = 0 if all(checks.values()) else 31

    def signal(self, process, sig):
        process.code = 128 + sig
        self.units[self.unit(process.task)]['ActiveState'] = 'deactivating'

    def finish(self, process):
        if process.kind in ('holder', 'ordinary') or getattr(process, 'paused', False):
            return
        task = process.task
        code = process.code if process.code is not None else exit_code(task.split('-', 2)[2])
        self.stop_unit(task, failed=code != 0)
        if process.integrated:
            receipts = self.layout.receipts / task
            receipt = {'task': task, 'controllerExitCode': code}
            self.write(receipts / 'terminal.json', receipt)
            if task in self.busy:
                self.write(self.layout.fence, {'schemaVersion': 1, 'task': task, 'unit': self.unit(task)})
                receipt['cleanup'] = {'cleanupPassed': False}
                code = 2
            else:
                self.remove(task, by='consumer')
                receipt['cleanup'] = {'cleanupPassed': True}
                code = 0 if code == 0 else 2
            self.write(receipts / 'terminal.json', receipt)
        else:
            self.layout.intent.unlink()
        process.returncode = code
        self.release(process)

    def stop(self, process, code):
        if process.returncode is not None:
            return
        process.returncode = code
        if process.kind == 'holder':
            self.busy.discard(process.task)
        self.release(process)  # the kernel drops the lease; intent and the unit stay

    def wait_start(self, unit, process):
        starter, state, probe = self.started.get(unit, (None, None, None))
        if starter is not process:
            raise RuntimeError('controller exited before external witness')
        return dict(state), dict(probe, checks=dict(probe['checks']))


@NOT_ROOT
class B_Sequence(unittest.TestCase):
    def scenario(self, **faults):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        layout = fence_root(base)
        recon.reconcile_pass(layout, 'boot')  # the root reconciler's own boot receipt
        bundle = directory(base / 'opt/jcv-ci/artifacts' / ('b' * 64))
        for name in ['runner', 'node']:
            directory(bundle / name)
            (bundle / name / 'fixture').write_text(name)
        (bundle / 'root-proof-probe.py').write_bytes((HERE / 'root-proof-probe.py').read_bytes())
        (bundle / 'install-ci-services.py').write_text(INSTALLER)
        output = directory(base / 'out')
        home = directory(base / 'home')
        world = World(layout, **faults)
        report = {'schemaVersion': 1, 'passed': False, 'cases': []}
        G = dict(vars(driver))
        G.update(run=world.run, properties=world.properties, empty=world.empty, live=world.live,
                 wait_start=world.wait_start, proxy_kernel_probe=lambda port: {'passed': True},
                 subprocess=SimpleNamespace(Popen=world.popen, CompletedProcess=subprocess.CompletedProcess,
                                            TimeoutExpired=subprocess.TimeoutExpired),
                 bundle=bundle, args=SimpleNamespace(output=output), prefix='proof-000000000000',
                 marker=home / 'NONSECRET', host_socket=base / 'NONSECRET.sock',
                 tcp=SimpleNamespace(getsockname=lambda: ('127.0.0.1', 4242), close=lambda: None),
                 unix=SimpleNamespace(close=lambda: None), home=home, report=report, tasks=[], processes=[],
                 lock=layout.lock, identity=identity_of(layout), layout=layout, managed_units=MANAGED,
                 socket_unit='jcv-ci-egress.socket', p2_before=None,
                 before={name: tree_digest(bundle / name) for name in ['runner', 'node']})
        exec(CODE, G)
        G['partial_prepare_control'] = lambda: report.update(partialPreparation={'model': 'not exercised'})
        G['load_helper'] = lambda name, filename: Cleaner(world)
        error = None
        with mock.patch.object(driver, 'run', world.run), mock.patch.object(driver, 'properties', world.properties):
            try:
                code = G['harness']()
            except Exception as failure:  # main re-raises after its finally wrote the receipt
                code, error = None, failure
        written = json.loads((output / 'receipt.json').read_text())
        return SimpleNamespace(code=code, error=error, receipt=written, world=world, layout=layout, output=output)

    def test_serial_allocation_with_root_recovery_passes(self):
        result = self.scenario()
        self.assertIsNone(result.error, result.receipt.get('failure'))
        self.assertEqual(result.code, 0)
        receipt = result.receipt
        self.assertIs(receipt['passed'], True)
        self.assertEqual([row['kind'] for row in receipt['cases']],
                         ['normal', 'failed', 'timeout', 'cancel', 'cleanup-window-contender',
                          'controller-sigkill-recovery', 'negative-network', 'negative-home', 'negative-socket'])
        self.assertEqual([row['kind'] for row in receipt['handoffCases']],
                         ['normal', 'failed', 'timeout', 'cancel', 'busy-mount-recovery',
                          'fence-only-root-recovery', 'sigkill-root-recovery'])
        world = result.world
        self.assertEqual(world.peak, 1, 'two allocations existed at once')
        refusals = [event[2] for event in world.events if event[0] == 'prepare-refused']
        self.assertEqual(sorted(refusals), ['Refused'] * 5 + ['ValueError'])
        recovered = [event[1] for event in world.events if event[0] == 'removed' and event[2] == 'reconciler']
        self.assertEqual(recovered, ['proof-000000000000-' + name for name in
                                     ['fenced-cleanup', 'handoff-busy', 'handoff-fence-only', 'handoff-kill', 'kill']])
        self.assertFalse([event for event in world.events if event[0] in ('managed-recovered',)
                          or event[0] == 'removed' and event[2] == 'preparer'], 'recovery outside the reconciler')
        order = [event for event in world.events if event[0] in ('allocated', 'removed')]
        live = set()
        for event in order:  # every successor allocates only after the predecessor is gone
            if event[0] == 'allocated':
                self.assertEqual(live, set(), event)
                live.add(event[1])
            else:
                live.discard(event[1])
        self.assertTrue(receipt['rootFenceAfter']['idle'], receipt['rootFenceAfter']['checks'])
        self.assertEqual(world.allocations, {})
        self.assertIs(receipt['blockedCleanup']['allocationRefusal']['checks']['existingAllocationPresent'], True)
        busy = next(row for row in receipt['handoffCases'] if row['kind'] == 'busy-mount-recovery')
        self.assertEqual([row['expectedRefusal'] for row in busy['allocationRefusals']], ['Refused', 'ValueError'])
        self.assertIs(busy['checks']['originalOutcomePreserved'], True)
        for refusal in ['Refused', 'ValueError']:  # both raw preparer answers are kept, not overwritten
            self.assertTrue((result.output / ('handoff-busy-next-refused-%s-prepare.json' % refusal)).exists())

    def as_sealed_report(self, result):
        """The driver's receipt plus the header main() writes before its body (not run by the harness).

        Only the header (identity/bundle/driver/boot/admission/P2) and the partial-preparation row
        (replaced by a model in this harness) are supplied here; every case, hand-off, refusal,
        recovery, teardown and fence-after field is the driver's own output.
        """
        report = copy.deepcopy(result.receipt)
        boot = ci_fence.current_boot(result.layout)
        p2 = {'unit': 'MainPID=9354\n', 'unitSha256': 'c' * 64, 'healthUrl': 'http://127.0.0.1:9528/api/health',
              'healthStatus': 200}
        report.update(purpose='offline-root-replay', bundle='/opt/jcv-ci/artifacts/' + 'b' * 64,
                      driverSha256=hashlib.sha256(DRIVER.read_bytes()).hexdigest(), bootId=boot,
                      machineIdentity={'name': 'jcv-staging', 'id': '1', 'project': 'p', 'zone': 'z/asia-east1-b'},
                      registered=False, githubJobVerification='not attempted',
                      rootFence={'reconcile': {'trigger': 'boot', 'actions': ['initialized', 'boot-reconciled']},
                                 'status': driver.fence_status(result.layout, identity_of(result.layout))},
                      p2Before=dict(p2), p2After=dict(p2), p2Unchanged=True,
                      partialPreparation={'window': 'loop-attached-before-mount', 'cleanup': {'cleanupPassed': True}})
        return report

    def test_the_validator_accepts_exactly_what_this_driver_produces(self):
        # Producer/consumer contract: ci_resources must parse this driver's real rows, not a hand shape.
        import ci_resources
        result = self.scenario()
        identity = {'name': 'jcv-staging', 'id': '1', 'project': 'p'}
        driver_sha = hashlib.sha256(DRIVER.read_bytes()).hexdigest()
        report = self.as_sealed_report(result)
        verdict = ci_resources.evaluate_root_replay(report, 'b' * 64, identity, driver_sha)
        self.assertTrue(verdict['passed'], [k for k, v in verdict['checks'].items() if not v])
        self.assertEqual((verdict['cases'], verdict['handoffCases']), (9, 7))
        for label, mutate in {
                'a refusal witness lost': lambda r: r['handoffCases'][4].pop('allocationRefusals'),
                'a root recovery failed': lambda r: r['cases'][5]['rootRecovery']['checks'].update(allocationGone=False),
                'fence not idle after': lambda r: r['rootFenceAfter']['checks'].update(inventoryClean=False),
                'another driver': lambda r: r.update(driverSha256='0' * 64)}.items():
            with self.subTest(label):
                mutated = copy.deepcopy(report)
                mutate(mutated)
                self.assertFalse(ci_resources.evaluate_root_replay(mutated, 'b' * 64, identity, driver_sha)['passed'])

    def test_a_failed_driver_run_never_satisfies_the_validator(self):
        import ci_resources
        identity = {'name': 'jcv-staging', 'id': '1', 'project': 'p'}
        driver_sha = hashlib.sha256(DRIVER.read_bytes()).hexdigest()
        early = self.fails_closed('root reconciler did not recover the allocation', reconcile_noop=True)
        with self.assertRaisesRegex(ValueError, 'cases missing'):  # it stopped before any hand-off row
            ci_resources.evaluate_root_replay(self.as_sealed_report(early), 'b' * 64, identity, driver_sha)
        late = self.fails_closed('contender violated cleanup lease', contender_early=True)
        verdict = ci_resources.evaluate_root_replay(self.as_sealed_report(late), 'b' * 64, identity, driver_sha)
        failing = {name for name, value in verdict['checks'].items() if not value}
        self.assertFalse(verdict['passed'])
        self.assertTrue({'noCleanupBlocked', 'reportedPassed', 'cases'} <= failing, failing)

    def fails_closed(self, message, **faults):
        result = self.scenario(**faults)
        self.assertIsInstance(result.error, RuntimeError)
        self.assertIn(message, str(result.error))
        self.assertIs(result.receipt['passed'], False)
        self.assertEqual(result.receipt['failure'], 'RuntimeError')
        return result

    def test_gate_that_fails_open_is_caught_and_its_allocation_cleaned(self):
        result = self.fails_closed('allocation was not refused', gate_open=True)
        self.assertEqual(result.world.peak, 2)
        self.assertEqual(result.world.allocations, {}, 'finally left the fail-open allocation behind')

    def test_preparer_recovery_through_a_busy_mount_is_caught(self):
        self.fails_closed('allocation was not refused', preparer_recovers_busy=True)

    def test_reconciler_that_recovers_nothing_is_caught(self):
        self.fails_closed('root reconciler did not recover the allocation', reconcile_noop=True)

    def test_contender_running_inside_the_drain_window_is_caught(self):
        self.fails_closed('contender violated cleanup lease', contender_early=True)

    def test_contender_self_report_is_not_trusted_over_the_drain_observation(self):
        self.fails_closed('contender violated cleanup lease', contender_early='misreports')

    def test_refusal_that_leaves_a_partial_successor_is_caught(self):
        for leaves in ['task', 'unit']:
            with self.subTest(leaves=leaves):
                result = self.fails_closed('allocation was not refused', refusal_leaves=leaves)
                # A tracked task directory is cleaned in finally; an orphan unit file the
                # cleaner cannot own is still seen by the final fence readback.
                self.assertIs(result.receipt['rootFenceAfter']['idle'], leaves == 'task')
                self.assertIs(result.receipt.get('cleanupBlocked', False), leaves == 'unit')

    def test_rewritten_terminal_receipt_is_caught(self):
        self.fails_closed('busy allocation failed', reconcile_rewrites_terminal=True)

    def test_controller_starting_a_fenced_unit_is_caught(self):
        self.fails_closed('fresh controller bypassed blocked teardown', managed_ignores_fence=True)

    def test_ordinary_work_ignoring_journals_is_caught(self):
        self.fails_closed('busy mount did not fence the ordinary waiter', ordinary_ignores_journals=True)


# ------------------------------------------------------------------ C: main order

@NOT_ROOT
class C_MainOrder(unittest.TestCase):
    """main() itself, loaded from a sealed-looking bundle copy so __file__ matches."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        base = Path(tmp.name)
        staging = base / 'staging'
        staging.mkdir()
        files = {}
        for name in ['root-proof-driver.py', 'root-proof-probe.py']:
            data = (HERE / name).read_bytes() if name != 'root-proof-driver.py' else SOURCE
            (staging / name).write_bytes(data)
            files[name] = {'sha256': hashlib.sha256(data).hexdigest()}
        for name in ['runner', 'node']:
            (staging / name).mkdir()
            (staging / name / 'fixture').write_text(name)
        manifest = json.dumps({'files': files, 'runtimeDigests': {
            name: tree_digest(staging / name) for name in ['runner', 'node']}}).encode()
        (staging / 'manifest.json').write_bytes(manifest)
        self.bundle = base / hashlib.sha256(manifest).hexdigest()
        staging.rename(self.bundle)
        self.module = load('driver_in_bundle', self.bundle / 'root-proof-driver.py')
        self.output = base / 'out'
        self.order = []

    def main(self, precheck, admission):
        module = self.module
        replies = {'instance/name': 'jcv-code-dev', 'instance/id': '8145180930410995598',
                   'project/project-id': 'serious-courage-498515-g0',
                   'instance/zone': 'projects/469114804781/zones/asia-east1-b'}
        opener = mock.Mock()

        def open_metadata(request, timeout):
            response = mock.MagicMock()
            response.__enter__.return_value.read.return_value = \
                replies[request.full_url.split('/computeMetadata/v1/')[1]].encode()
            return response
        opener.open.side_effect = open_metadata
        lstat = Path.lstat
        lease = SimpleNamespace(st_mode=0o100644, st_uid=0, st_dev=1, st_ino=2)

        def mkdir(path, *args, **kwargs):
            self.order.append(('mkdir', str(path)))
            if path == self.output:
                return os.mkdir(path)  # the evidence directory is the only real creation
            raise OSError('NONSECRET stop after the recorded step')
        with mock.patch.object(module.os, 'geteuid', return_value=0), \
             mock.patch.object(module.os, 'uname', return_value=SimpleNamespace(nodename='jcv-code-dev.internal')), \
             mock.patch.object(module.os, 'statvfs', return_value=SimpleNamespace(f_bavail=100 * 1024 ** 3, f_frsize=1)), \
             mock.patch.object(module.urllib.request, 'build_opener', return_value=opener), \
             mock.patch.object(module.Path, 'lstat', autospec=True,
                               side_effect=lambda path: lease if str(path) == '/run/jcv-heavy/slot.lock' else lstat(path)), \
             mock.patch.object(module, 'assert_root_tree'), \
             mock.patch.object(module, 'properties', return_value={'LoadState': 'not-found', 'ActiveState': 'inactive',
                                                                  'DropInPaths': ''}), \
             mock.patch.object(module, 'fence_precheck', side_effect=precheck), \
             mock.patch.object(module, 'root_fence_admission', side_effect=admission), \
             mock.patch.object(module.socket, 'socket') as sockets, \
             mock.patch.object(module.Path, 'mkdir', autospec=True, side_effect=mkdir):
            with self.assertRaises((ValueError, OSError)):
                module.main(SimpleNamespace(bundle=self.bundle, output=self.output))
        return sockets

    def test_foreign_fence_state_refuses_before_the_output_directory(self):
        def precheck(layout):
            self.order.append(('precheck', layout is self.module.ci_fence.DEFAULT))
            raise ValueError('NONSECRET busy claim')
        admission = mock.Mock()
        sockets = self.main(precheck, admission)
        self.assertEqual(self.order, [('precheck', True)])
        admission.assert_not_called()
        sockets.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_reconcile_admission_follows_output_and_precedes_every_fixture(self):
        def precheck(layout):
            self.order.append(('precheck', True))
            return {'inventory': 'NONSECRET'}

        def admission(bundle, identity, output, layout):
            self.order.append(('admission', bundle == self.bundle, identity == [1, 2], output == self.output))
            raise ValueError('NONSECRET reconcile refused')
        sockets = self.main(precheck, admission)
        self.assertEqual(self.order, [('precheck', True), ('mkdir', str(self.output)), ('admission', True, True, True)])
        sockets.assert_not_called()


if __name__ == '__main__':
    unittest.main(verbosity=2)

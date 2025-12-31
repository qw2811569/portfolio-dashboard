"""Claude R3 focused witness: real main() try/except/finally and real nested prepare().

The code under test is spliced from the driver's own AST (no re-typed copy):
  * harness(): main's outer Try with its body replaced by BODY(); handlers,
    finalbody and main's final return statement are the driver's own nodes.
  * prepare(): main's nested def (with the stage_recipe/prepare_command/allocate defs
    it now composes), compiled at module level with its free variables
    supplied as globals.
Only host effects (run/properties/empty/installer/sockets/fixtures and the
root fence readback) are fakes.

DRIVER=<path> selects the driver file (default: worktree current bytes).
Against the R2 frozen driver the T1/T2 cases are expected to go red (tooth).
"""
import ast
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest

SOURCES = Path(__file__).resolve().parent
DRIVER = Path(os.environ.get('DRIVER', str(SOURCES / 'root-proof-driver.py')))
sys.path.insert(0, str(SOURCES))  # ci_artifacts for the module-level import only
SOURCE = DRIVER.read_bytes()
print('driver', DRIVER, hashlib.sha256(SOURCE).hexdigest(), file=sys.stderr)

spec = importlib.util.spec_from_file_location('driver_under_test', DRIVER)
MODULE = importlib.util.module_from_spec(spec)
spec.loader.exec_module(MODULE)

TREE = ast.parse(SOURCE)
MAIN = next(n for n in TREE.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
# The outer replay Try is the last top-level Try with a finally (metadata_peer's comes first).
TRY = [n for n in MAIN.body if isinstance(n, ast.Try) and n.finalbody][-1]
assert any(isinstance(n, ast.Expr) and isinstance(n.value, ast.Call) and getattr(n.value.func, 'id', '') == 'partial_prepare_control'
           for n in TRY.body), 'spliced the wrong Try'
RETURN = MAIN.body[-1]
assert isinstance(RETURN, ast.Return)
# prepare() is stage_recipe() (recipe files) + allocate() (the sealed preparer run).
PREPARE = [next(n for n in MAIN.body if isinstance(n, ast.FunctionDef) and n.name == name)
           for name in ['stage_recipe', 'prepare_command', 'allocate', 'prepare']]

harness_def = copy.deepcopy(MAIN)
harness_def.name = 'harness'
harness_def.args = ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[])
spliced = copy.deepcopy(TRY)
spliced.body = [ast.Expr(ast.Call(ast.Name('BODY', ast.Load()), [], []))]
harness_def.body = [spliced, copy.deepcopy(RETURN)]
CODE = compile(ast.fix_missing_locations(ast.Module(body=[harness_def, *map(copy.deepcopy, PREPARE)], type_ignores=[])),
               str(DRIVER), 'exec')

UNITS = ['jcv-ci-egress.socket', 'jcv-ci-egress.service', 'jcv-ci-release-watch.service', 'jcv-ci-release-watch.timer']
# Per-type shapes copied from real systemd 255 output (claude-r3/timer-controlgroup.log,
# host-readonly-r3.log): socket/service always print ControlGroup=, a timer never does.
def shape(unit, **fields):
    row = dict(fields)
    if not unit.endswith('.timer'):
        row.setdefault('ControlGroup', '')
    return row


def clean():
    return {unit: shape(unit, LoadState='loaded', ActiveState='inactive') for unit in UNITS}


def gone():
    return {unit: shape(unit, LoadState='not-found', ActiveState='inactive') for unit in UNITS}


class Fault:
    def __init__(self, faults):
        self.faults = faults

    def __call__(self, stage):
        error = self.faults.get(stage)
        if error is not None:
            raise error


class Fixture:
    def __init__(self, stage, fault):
        self.stage, self.fault = stage, fault

    def close(self):
        self.fault(self.stage)

    def unlink(self, missing_ok=False):
        self.fault(self.stage)

    def rmdir(self):
        self.fault(self.stage)


def namespace(tmp, faults=None, before=None, after=None, rollback=None, tasks=None, processes=None,
              task_cleanup_passed=True, output=None, fence_idle=True):
    fault = Fault(faults or {})
    calls = {'rollback': 0, 'taskCleanup': [], 'fence': [], 'order': []}
    phase = {'after': False}
    before = before or clean()
    after = after or gone()

    def run(command, timeout=40):
        if command[:2] == ['/usr/bin/systemctl', 'stop']:
            fault('factory-stop')
            return subprocess.CompletedProcess(command, 0, '', '')
        if str(command[2]).endswith('cleanup-ci-task.py'):
            calls['taskCleanup'].append(command[-1])
            calls['order'].append('task')
            fault('task')
            return subprocess.CompletedProcess(command, 0, json.dumps({'cleanupPassed': task_cleanup_passed}), '')
        raise AssertionError('unexpected command %r' % (command,))

    def properties(unit):
        fault('properties')
        return dict((after if phase['after'] else before)[unit])

    class Installer:
        def rollback(self, created):
            calls['rollback'] += 1
            fault('rollback')
            phase['after'] = True
            return rollback or {'rollbackPassed': True, 'retainedUnits': [], 'removedUnits': list(created)}

    def fence_status(layout, identity):
        calls['fence'].append((layout, identity))
        calls['order'].append('fence')
        fault('root-fence')
        return {'idle': fence_idle, 'checks': {'inventoryClean': fence_idle}}

    out = output or (tmp / 'out')
    if output is None:
        out.mkdir()
    report = {'passed': False, 'cases': []}
    G = dict(vars(MODULE))
    G.update(run=run, properties=properties, empty=lambda group: not group, installer=Installer(),
             report=report, tasks=list(tasks or []), processes=list(processes or []), bundle=tmp / 'bundle',
             args=SimpleNamespace(output=out), managed_units=UNITS, socket_unit='jcv-ci-egress.socket',
             tcp=Fixture('host-tcp-close', fault), unix=Fixture('host-socket-close', fault),
             host_socket=Fixture('host-socket-remove', fault), marker=Fixture('marker-remove', fault),
             home=Fixture('home-remove', fault), p2_before=None,
             layout=SimpleNamespace(name='NONSECRET fence layout'), identity=[1, 2], fence_status=fence_status)

    def BODY():
        report['installation'] = {'createdUnits': list(UNITS)}
        report['passed'] = True  # body fully succeeded; only cleanup may revoke it

    G['BODY'] = BODY
    exec(CODE, G)
    return G, report, calls, out


def receipt(out):
    path = out / 'receipt.json'
    return json.loads(path.read_text()) if path.exists() else None


STAGES = ['task', 'root-fence', 'factory-stop', 'properties', 'rollback', 'host-tcp-close', 'host-socket-close',
          'host-socket-remove', 'marker-remove', 'home-remove']


class T1TerminalReceipt(unittest.TestCase):
    def test_baseline_success_is_reachable(self):
        with tempfile.TemporaryDirectory() as tmp:
            G, report, calls, out = namespace(Path(tmp), tasks=['proof-x-normal'])
            self.assertEqual(G['harness'](), 0)
            self.assertIs(receipt(out)['passed'], True)
            self.assertEqual(calls['rollback'], 1)

    def test_p2_readback_change_or_failure_revokes_pass(self):
        for after in [{'unit': 'different invocation'}, None]:
            with self.subTest(after=after), tempfile.TemporaryDirectory() as tmp:
                G, report, calls, out = namespace(Path(tmp))
                G['p2_before'] = {'unit': 'original invocation'}
                if after is None:
                    def readback():
                        raise OSError('NONSECRET P2 readback unavailable')
                else:
                    def readback():
                        return after
                G['p2_snapshot'] = readback
                self.assertEqual(G['harness'](), 2)
                self.assertFalse(receipt(out)['p2Unchanged'])
                self.assertEqual(calls['rollback'], 1)

    def test_p2_snapshot_uses_machine_identity_after_lock_identity_assigned(self):
        from unittest import mock
        snapshot = next(n for n in MAIN.body if isinstance(n, ast.FunctionDef) and n.name == 'p2_snapshot')
        reply = mock.Mock(stdout='MainPID=9354\nActiveState=active\nSubState=running\n', returncode=0)
        opener = mock.Mock()
        opener.open.return_value.__enter__ = mock.Mock(return_value=SimpleNamespace(status=200))
        opener.open.return_value.__exit__ = mock.Mock(return_value=False)
        fake_path = mock.Mock()
        fake_path.__truediv__ = mock.Mock(return_value=fake_path)
        fake_path.read_bytes.return_value = b'NONSECRET unit fixture'
        scope = {'identity': [1, 2], 'machine_identity': {'name':'jcv-staging'},
                 'run':mock.Mock(return_value=reply), 'metadata':opener,
                 'Path':mock.Mock(return_value=fake_path), 'hashlib':hashlib}
        exec(compile(ast.Module(body=[snapshot], type_ignores=[]), 'exact-p2-snapshot', 'exec'), scope)
        result = scope['p2_snapshot']()
        self.assertEqual(result['healthStatus'], 200)
        opener.open.assert_called_once_with('http://127.0.0.1:9528/api/health', timeout=3)
        self.assertIn('MainPID=9354', result['unit'])

    def test_every_cleanup_exception_revokes_pass_and_still_writes_receipt(self):
        for stage in STAGES:
            for error in [OSError('NONSECRET fault'), RuntimeError('NONSECRET fault'), KeyboardInterrupt()]:
                with self.subTest(stage=stage, error=type(error).__name__), tempfile.TemporaryDirectory() as tmp:
                    G, report, calls, out = namespace(Path(tmp), faults={stage: error}, tasks=['proof-x-normal'])
                    if isinstance(error, Exception):
                        self.assertEqual(G['harness'](), 2)
                    else:
                        with self.assertRaises(KeyboardInterrupt):
                            G['harness']()
                    written = receipt(out)
                    self.assertIsNotNone(written, 'terminal receipt missing')
                    self.assertIs(written['passed'], False)
                    self.assertIs(written['cleanupBlocked'], True)

    def test_controller_terminate_timeout_blocks(self):
        class Stuck:
            def poll(self):
                return None

            def terminate(self):
                pass

            def wait(self, timeout):
                raise subprocess.TimeoutExpired('controller', timeout)

        with tempfile.TemporaryDirectory() as tmp:
            G, report, calls, out = namespace(Path(tmp), processes=[Stuck()])
            self.assertEqual(G['harness'](), 2)
            self.assertIs(receipt(out)['passed'], False)
            self.assertEqual(calls['rollback'], 0, 'factory removed after a blocked stage')

    def test_receipt_write_failure_never_leaves_a_passing_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / 'absent-output'
            G, report, calls, out = namespace(Path(tmp), output=missing)
            with self.assertRaises(OSError):
                G['harness']()
            self.assertFalse((missing / 'receipt.json').exists())
            self.assertIs(report['passed'], False)


class T2FactoryAndPrepare(unittest.TestCase):
    def factory(self, before=None, after=None, rollback=None, **kwargs):
        with tempfile.TemporaryDirectory() as tmp:
            G, report, calls, out = namespace(Path(tmp), before=before, after=after, rollback=rollback, **kwargs)
            code = G['harness']()
            return code, receipt(out), calls

    def test_failed_or_populated_unit_is_never_deleted(self):
        for unit in UNITS:
            populated = [] if unit.endswith('.timer') else [{'ActiveState': 'inactive', 'ControlGroup': '/system.slice/x'}]
            for state in [{'ActiveState': 'failed'}, {'ActiveState': 'active'}] + populated:
                with self.subTest(unit=unit, state=state):
                    before = clean()
                    before[unit].update(state)
                    code, written, calls = self.factory(before=before)
                    self.assertEqual(calls['rollback'], 0)
                    self.assertEqual((code, written['passed'], written['cleanupBlocked']), (2, False, True))
                    self.assertEqual(written['factoryStatesBefore'][unit]['ActiveState'], state['ActiveState'])

    def test_after_state_must_be_notfound_and_inactive(self):
        for unit in UNITS:
            for state in [{'ActiveState': 'failed'}, {'LoadState': 'loaded'}]:
                with self.subTest(unit=unit, state=state):
                    after = gone()
                    after[unit].update(state)
                    code, written, calls = self.factory(after=after)
                    self.assertEqual(calls['rollback'], 1)
                    self.assertEqual((code, written['passed']), (2, False))

    def test_foreign_retained_unit_blocks(self):
        code, written, calls = self.factory(rollback={'rollbackPassed': False, 'retainedUnits': ['jcv-ci-egress.service']})
        self.assertEqual((code, written['passed'], written['cleanupBlocked']), (2, False, True))

    def test_non_idle_root_fence_revokes_pass_and_keeps_factory(self):
        with tempfile.TemporaryDirectory() as tmp:
            G, report, calls, out = namespace(Path(tmp), tasks=['proof-x-normal'], fence_idle=False)
            self.assertEqual(G['harness'](), 2)
            written = receipt(out)
            self.assertEqual((written['passed'], written['cleanupBlocked']), (False, True))
            self.assertIs(written['rootFenceAfter']['idle'], False)
            self.assertEqual(calls['rollback'], 0, 'factory removed while the root fence was not idle')
            self.assertEqual(calls['order'], ['task', 'fence'], 'fence must be read after task cleanup')
            self.assertEqual(calls['fence'][0][1], [1, 2])

    def test_task_cleanup_refusal_blocks_before_factory_removal(self):
        code, written, calls = self.factory(tasks=['proof-x-normal'], task_cleanup_passed=False)
        self.assertEqual(calls['rollback'], 0)
        self.assertEqual((code, written['passed']), (2, False))

    def prepare(self, outcome):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            (tmp / 'bundle').mkdir()
            (tmp / 'bundle' / 'root-proof-probe.py').write_bytes((SOURCES / 'root-proof-probe.py').read_bytes())
            G, report, calls, out = namespace(tmp)

            def run(command, timeout=40):
                if outcome == 'timeout':
                    raise subprocess.TimeoutExpired(command, timeout)
                return subprocess.CompletedProcess(command, 2, '{"cleanup": "rollback-blocked"}', '')

            G.update(run=run, prefix='proof-000000000000', marker=tmp / 'NONSECRET',
                     tcp=SimpleNamespace(getsockname=lambda: ('127.0.0.1', 4242)))
            with self.assertRaises((subprocess.TimeoutExpired, RuntimeError)):
                G['prepare']('normal')
            return G['tasks']

    def test_failed_or_killed_prepare_is_tracked_for_final_cleanup(self):
        for outcome in ['timeout', 'exit-2']:
            with self.subTest(outcome=outcome):
                self.assertEqual(self.prepare(outcome), ['proof-000000000000-normal'])


if __name__ == '__main__':
    unittest.main(verbosity=2)

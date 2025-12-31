#!/usr/bin/env python3
"""Gateway, persistent fence and reconcile witnesses on a disposable root.

Temporary trees stand in for /run, /var/lib/jcv-ci, /etc/systemd/system, /proc
and /sys; a fake systemd (persisted to the tree, so child processes reattach)
answers subprocess calls. Real CLI child processes are used where the claim is
about a process boundary (SIGKILL, reboot, the actual argv entry). GO-static
evidence only: no real systemd, metadata, cgroup, loop or mount. Never run as root.
"""

import fcntl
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
import threading
import time
import unittest
import uuid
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


cleanup_tests = load('root_cleanup_fixture', 'root-cleanup.test.py')
cleanup = cleanup_tests.cleanup
preparer = cleanup_tests.preparer
recon = load('staging_ci_reconcile', 'staging-ci-reconcile.py')
resources_tests = load('ci_resources_fixture', 'ci-resources.test.py')
REAL_BOOT = cleanup_tests.BOOT
OLD_BOOT = '11111111-2222-3333-4444-555555555555'
NOT_ROOT = unittest.skipIf(os.geteuid() == 0, 'static fixture tests never run as root')
KEY = {'repositoryId': 1186039286, 'runId': 38058985239, 'runAttempt': 1, 'jobId': 114164097149,
       'checkRunId': 114164097150}
IDENTITY = {'projectId': 'jcv-code-dev-20261005', 'instanceId': '3948745368206475401', 'instanceName': 'jcv-staging'}
BUNDLE_FILES = ['staging-ci-reconcile.py', 'ci_fence.py', 'cleanup-ci-task.py', 'prepare-ci-task.py',
                'run-ci-task.py', 'ci_resources.py', 'ci_artifacts.py', 'runner-version.json', 'root-proof-driver.py']
DRIVER_SHA256 = hashlib.sha256((HERE / 'root-proof-driver.py').read_bytes()).hexdigest()


def task_of(generation=1, key=KEY):
    return 'ci-{}-{}-{}-{}'.format(key['runId'], key['runAttempt'], key['jobId'], generation)


def done(argv, code=0, out=''):
    return subprocess.CompletedProcess(argv, code, out, '')


class FakeHost(cleanup_tests.Host):
    """Host fixture whose unit table and mounts persist in the tree for child processes."""

    def __init__(self, base, task):
        cleanup_tests.TASK, cleanup_tests.UNIT = task, 'jcv-heavy-task-' + task + '.service'
        super().__init__(base)
        self.task_id = task
        self.unit = cleanup_tests.UNIT
        saved = base / 'fake-systemd.json'
        if saved.exists():
            data = json.loads(saved.read_text())
            self.state, self.mounts = data['state'], data['mounts']
            self.write_mountinfo()

    def save(self):
        (self.base / 'fake-systemd.json').write_text(json.dumps({'state': self.state, 'mounts': self.mounts}))

    def log(self, argv):
        with (self.base / 'calls.jsonl').open('a') as file:
            file.write(json.dumps(argv) + '\n')

    def logged(self):
        path = self.base / 'calls.jsonl'
        return [json.loads(x) for x in path.read_text().splitlines()] if path.exists() else []

    def execute(self, argv, timeout):
        argv = list(argv)
        self.log(argv)
        if argv[0] == '/usr/bin/systemd-run':
            unit = argv[1].split('=', 1)[1]
            if self.state.get(unit, {}).get('ActiveState') == 'active':
                return done(argv, 1)
            self.state[unit] = {'LoadState': 'loaded', 'ActiveState': 'active', 'ControlGroup': '',
                                'FragmentPath': '', 'DropInPaths': ''}
            self.save()
            return done(argv)
        if argv[:2] == ['/usr/bin/systemctl', 'start']:
            return done(argv)
        if argv[:3] == ['/usr/bin/systemctl', 'stop', '--no-block']:
            argv = argv[:2] + argv[3:]
        result = super().execute(argv, timeout)
        self.save()
        return result


class Root:
    """A disposable root with a reconciled fence, policy, proof and fresh watchdog sample."""

    def __init__(self, base, task=None, fresh=True):
        self.base = Path(base)
        self.task = task or task_of()
        self.host = FakeHost(self.base, self.task)
        self.layout = self.host.layout
        for directory in [self.layout.ops, self.layout.boots, self.layout.keys, self.layout.receipts]:
            directory.mkdir(mode=0o700 if directory.parent == self.layout.private else 0o755, exist_ok=True)
        self.bundle = self.base / 'opt/jcv-ci/artifacts' / self.bundle_name()
        if fresh:
            self.write_policy()
            self.write_release()
            self.write_watchdog()

    def bundle_name(self):
        files = {name: (HERE / name).read_bytes() for name in BUNDLE_FILES}
        manifest = json.dumps({'files': {name: {'sha256': hashlib.sha256(data).hexdigest()}
                                         for name, data in files.items()}}, sort_keys=True).encode()
        name = hashlib.sha256(manifest).hexdigest()
        bundle = self.base / 'opt/jcv-ci/artifacts' / name
        if not bundle.exists():
            bundle.mkdir(parents=True)
            for item, data in files.items():
                (bundle / item).write_bytes(data)
            (bundle / 'manifest.json').write_bytes(manifest)
        return name

    def pin(self, relative, data, mode=0o644):
        path = self.base / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(mode)
        return {'path': str(path), 'sha256': hashlib.sha256(data).hexdigest()}

    def write_policy(self, **override):
        host = {'name': IDENTITY['instanceName'], 'id': IDENTITY['instanceId'], 'project': IDENTITY['projectId']}
        full = json.dumps(resources_tests.full_workload(self.bundle.name, host)).encode()
        full_pin = self.pin('var/lib/jcv-ci/proof-receipts/full8/receipt.json', full)
        policy = {'schemaVersion': 1, 'enabled': True, 'repositoryId': KEY['repositoryId'], **IDENTITY,
                  'bundleSha256': self.bundle.name,
                  'resourceProof': full_pin,  # the FULL8 receipt is also the raw resource proof
                  'rootReceipt': self.pin('var/lib/jcv-ci/proof-receipts/root16/receipt.json', json.dumps(
                      resources_tests.root_replay(self.bundle.name, host, DRIVER_SHA256)).encode()),
                  'fullReceipt': full_pin, 'maxRunSeconds': 7200, **override}
        self.policy = policy
        self.write_private(self.layout.gateway_policy, policy)

    def write_private(self, path, value):
        ci_fence.write_atomic(path, ci_fence.canonical(value), 0o600)

    def write_release(self, allowed=True, age=0):
        version = json.loads((self.bundle / 'runner-version.json').read_text())['version']
        checked = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - age))
        ci_fence.write_atomic(self.layout.release_status, ci_fence.canonical(
            {'allowed': allowed, 'latest': 'v' + version, 'checkedUtc': checked}), 0o600)

    def write_watchdog(self, **override):
        sample = {'schemaVersion': 1, 'bootId': self.boot(), 'boottime': ci_fence.boottime(),
                  'utc': ci_fence.utc_now(), 'ready': True, 'breach': None, 'healthyStreak': 3,
                  'bundleSha256': self.bundle.name,
                  'p2': {'unitSha256': 'a' * 64, 'invocationId': 'inv', 'mainPid': 9354, 'nRestarts': 0,
                         'memoryCurrent': 44314624, 'health': 200},
                  'p4': {}, 'host': {'memAvailableBytes': 8 * 1024 ** 3}, **override}
        self.write_private(self.layout.watchdog, sample)

    def boot(self):
        return self.layout.boot_id_path.read_text().strip()

    def state(self):
        return ci_fence.load_state(self.layout)

    def admission(self):
        return json.loads(self.layout.admission.read_text())

    def patches(self, identity=IDENTITY):
        values = {'TASKS': self.host.tasks, 'LOCK': self.host.lock, 'UNIT_DIR': self.host.units,
                  'OTHER_UNIT_DIRS': self.host.other_units, 'CGROUP': self.host.cgroup, 'PROC': self.host.proc,
                  'LOOPS': self.host.loops, 'TRUST_ANCHOR': self.base, 'TRUSTED_UID': os.getuid(),
                  'TASK_ACCOUNT': 'jcv-ci-task-absent-in-fixture', '_execute': self.host.execute,
                  '_detach_loop': self.host.detach, 'LOOP_SETTLE': 0.2}
        return [mock.patch.object(ci_fence, 'DEFAULT', self.layout),
                mock.patch.multiple(cleanup, **values),
                mock.patch.object(os, 'geteuid', return_value=0),
                mock.patch.multiple(recon, bundle_root=lambda: self.bundle, native_identity=lambda: dict(identity),
                                    execute=lambda argv, timeout=30: self.host.execute(argv, min(timeout, 30)),
                                    cleaner=lambda: cleanup)]

    def request(self, operation, **fields):
        state = self.state()
        body = {'schemaVersion': 1, 'operation': operation, 'opId': uuid.uuid4().hex,
                'issuedUtc': ci_fence.utc_now()}
        if operation != 'status':
            body.update(bootId=self.boot(), rootEpoch=state['rootEpoch'] if state else 1, controllerGeneration=1)
        if operation not in ('status', 'reconcile'):
            body.update(seq=1, key=dict(KEY))
        body.update(fields)
        return self.write_request(body)

    def write_request(self, body, mode=0o600):
        inbox = self.layout.private / 'inbox' / body['opId']
        inbox.mkdir(parents=True, exist_ok=True)
        inbox.chmod(0o700)
        (self.layout.private / 'inbox').chmod(0o700)
        data = json.dumps(body, sort_keys=True).encode()
        path = inbox / 'request.json'
        if path.exists():
            path.unlink()
        path.write_bytes(data)
        path.chmod(mode)
        return body, path, hashlib.sha256(data).hexdigest()

    def claim_fields(self, generation=1, **override):
        pins = {name: self.policy[name] for name in ['projectId', 'instanceId', 'instanceName', 'bundleSha256',
                                                    'resourceProof', 'rootReceipt', 'fullReceipt']}
        pins['admissionSha256'] = self.admission_pin()['sha256']
        fields = {'task': task_of(generation), 'claimGeneration': generation,
                  'runnerName': 'jcv-staging-{}-{}-{}-{}'.format(KEY['runId'], KEY['runAttempt'], KEY['jobId'], generation),
                  'labels': ['jcv-staging-ci', 'jcv-ci-{}-{}-verify-local'.format(KEY['runId'], KEY['runAttempt'])],
                  'maxRunSeconds': 3600, 'pins': pins}
        fields.update(override)
        return fields

    def write_audit(self, name='audit.json', mode=0o600, binding=None, **override):
        """A root-written audit in the private audits directory, copying status's exact binding."""
        if binding is None:
            binding = self.call('status')['result']['audit']['binding']
        audit = {'schemaVersion': 1, 'purpose': recon.AUDIT_PURPOSE, 'binding': binding,
                 'bindingSha256': hashlib.sha256(ci_fence.canonical(binding)).hexdigest(),
                 'reviewer': 'staging-reviewer', 'approvedUtc': ci_fence.utc_now()}
        audit.update(override)
        directory = self.layout.private / 'audits'
        directory.mkdir(mode=0o700, exist_ok=True)
        return self.pin('var/lib/jcv-ci/heavy/private/audits/' + name, json.dumps(audit).encode(), mode)

    def admission_pin(self):
        admission = {'schemaVersion': 1, 'github': {'repository_id': str(KEY['repositoryId']), 'run_id': str(KEY['runId']),
                                                    'run_attempt': str(KEY['runAttempt'])},
                     'checkRunId': str(KEY['checkRunId'])}
        return self.pin('var/lib/jcv-ci/heavy/private/inbox-admission.json', json.dumps(admission).encode(), 0o600)

    def call(self, operation, **fields):
        body, path, digest = self.request(operation, **fields)
        answer, actions = recon.handle(operation, str(path), digest)
        if actions:
            answer['postActions'] = recon.run_actions(actions)
        return answer

    def force(self, **claim_fields):
        """Move the current claim directly (fixture only), keeping the schema valid."""
        with ci_fence.StateLock(self.layout):
            state = self.state()
            claim = dict(state['claim'], **claim_fields)
            ci_fence.commit(self.layout, state, dict(state, claim=claim))


def child_main(spec):
    """A real CLI process on the fixture: argv parsing, journaling and exit code."""
    spec = json.loads(Path(spec).read_text())
    os.umask(0o022)
    root = Root(spec['base'], spec['task'], fresh=False)
    root.policy = json.loads(root.layout.gateway_policy.read_text()) if root.layout.gateway_policy.exists() else None
    if spec.get('pauseIdentity'):
        def slow_identity():
            Path(spec['pauseIdentity']).write_text('paused')
            time.sleep(60)
            return dict(IDENTITY)
        identity_patch = mock.patch.object(recon, 'native_identity', slow_identity)
    else:
        identity_patch = mock.patch.object(recon, 'native_identity', lambda: dict(IDENTITY))
    patches = root.patches()
    if spec.get('pausePolicy'):  # after the permanent intent, before the state lock is taken
        real_policy = recon.load_policy

        def slow_policy(layout):
            Path(spec['pausePolicy']).write_text('paused')
            time.sleep(60)
            return real_policy(layout)
        patches.append(mock.patch.object(recon, 'load_policy', slow_policy))
    for patch in patches:
        patch.start()
    identity_patch.start()
    raise SystemExit(recon.main(spec['argv']))


@NOT_ROOT
class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        names = mock.patch.multiple(cleanup_tests, TASK=cleanup_tests.TASK, UNIT=cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Root(temp.name)
        for patch in self.root.patches():
            patch.start()
            self.addCleanup(patch.stop)

    def claim(self, generation=1, controller=1, **override):
        return self.root.call('claim', controllerGeneration=controller, **self.root.claim_fields(generation, **override))

    def assertRefused(self, answer, code):
        self.assertFalse(answer['accepted'], json.dumps(answer.get('result'))[:300])
        self.assertEqual(answer['refusal']['code'], code, answer['refusal'])

    def phase(self):
        claim = self.root.state()['claim']
        return None if claim is None else claim['phase']

    # -- requests and journal ------------------------------------------------

    def test_claim_is_exact_journaled_and_denies_ordinary_admission(self):
        before = self.root.admission()
        self.assertTrue(before['admit'])
        answer = self.claim()
        self.assertTrue(answer['accepted'], answer)
        self.assertEqual(self.phase(), 'CLAIMED')
        intent, result = recon.journal_paths(self.root.layout, answer['opId'])
        self.assertTrue(intent.exists() and result.exists())
        self.assertEqual(json.loads(result.read_text())['accepted'], True)
        self.assertEqual(self.root.admission()['admit'], False)
        self.assertEqual(self.root.admission()['reason'], 'claim-active')
        self.assertEqual(self.root.state()['claim']['p2Baseline']['p2']['mainPid'], 9354)

    def test_request_file_protection_and_schema(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        with self.assertRaises(ci_fence.Refused) as caught:
            recon.handle('claim', str(path), 'f' * 64)
        self.assertEqual(caught.exception.code, 'request-sha')
        for label, mutate in {'extra field': lambda b: b.update(project='x'),
                              'missing key': lambda b: b.pop('key'),
                              'string run id': lambda b: b['key'].update(runId='1'),
                              'operation differs': lambda b: b.update(operation='renew'),
                              'boolean epoch': lambda b: b.update(rootEpoch=True)}.items():
            with self.subTest(label):
                changed = json.loads(json.dumps(body))
                changed['opId'] = uuid.uuid4().hex
                mutate(changed)
                _, path2, digest2 = self.root.write_request(changed)
                with self.assertRaises(ci_fence.Refused) as caught:
                    recon.handle('claim', str(path2), digest2)
                self.assertEqual(caught.exception.code, 'request-invalid')
        body['opId'] = uuid.uuid4().hex
        _, path3, digest3 = self.root.write_request(body, mode=0o666)
        with self.assertRaises(ci_fence.Refused):
            recon.handle('claim', str(path3), digest3)
        self.assertIsNone(self.phase())

    def test_same_op_replays_and_conflicting_or_unknown_op_refuses(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        first, _ = recon.handle('claim', str(path), digest)
        again, _ = recon.handle('claim', str(path), digest)
        self.assertTrue(first['accepted'] and again['replayed'])
        self.assertEqual(self.root.state()['revision'], self.root.state()['revision'])
        body['maxRunSeconds'] = 60
        _, path2, digest2 = self.root.write_request(body)
        with self.assertRaises(ci_fence.Refused) as caught:
            recon.handle('claim', str(path2), digest2)
        self.assertEqual(caught.exception.code, 'op-conflict')

    def test_sigkilled_gateway_leaves_permanent_intent_and_is_never_reexecuted(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        paused = self.root.base / 'paused'
        spec = self.root.base / 'child.json'
        spec.write_text(json.dumps({'base': str(self.root.base), 'task': self.root.task, 'pauseIdentity': str(paused),
                                    'argv': ['--operation', 'claim', '--request', str(path), '--request-sha256', digest]}))
        child = subprocess.Popen([sys.executable, '-B', __file__, '--child', str(spec)],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: child.poll() is None and child.kill())
        deadline = time.monotonic() + 30
        while not paused.exists():
            if child.poll() is not None:
                self.fail(child.communicate())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        child.kill()  # SIGKILL inside the operation, after its permanent intent
        child.communicate(timeout=10)
        intent, result = recon.journal_paths(self.root.layout, body['opId'])
        self.assertTrue(intent.exists())
        self.assertFalse(result.exists())
        self.assertIsNone(self.phase())  # the claim CAS never happened
        with self.assertRaises(ci_fence.Refused) as caught:
            recon.handle('claim', str(path), digest)
        self.assertEqual(caught.exception.code, 'op-conflict')
        status = self.root.call('status', lookupOpId=body['opId'])
        # The writer is positively gone (its pid no longer runs that process): a reconcile may answer.
        self.assertEqual(status['result']['lookup'], {'intent': True, 'result': None, 'writerAlive': False})
        report = recon.reconcile_pass(self.root.layout, 'timer')
        self.assertEqual(report['orphans'], [{'opId': body['opId'], 'stateCommitted': False}])
        lookup = self.root.call('status', lookupOpId=body['opId'])['result']['lookup']
        self.assertEqual((lookup['result']['accepted'], lookup['result']['refusal']['code'],
                          lookup['result']['requestSha256']), (False, 'interrupted', digest))
        replay, _ = recon.handle('claim', str(path), digest)  # never re-executed: the definitive answer
        self.assertTrue(replay['replayed'] and not replay['accepted'])
        self.assertIsNone(self.phase())

    def test_live_writer_is_never_resolved_however_old_its_intent(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        paused = self.root.base / 'paused'
        spec = self.root.base / 'child.json'
        spec.write_text(json.dumps({'base': str(self.root.base), 'task': self.root.task, 'pausePolicy': str(paused),
                                    'argv': ['--operation', 'claim', '--request', str(path), '--request-sha256', digest]}))
        child = subprocess.Popen([sys.executable, '-B', __file__, '--child', str(spec)],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: child.poll() is None and child.kill())
        deadline = time.monotonic() + 30
        while not paused.exists():
            if child.poll() is not None:
                self.fail(child.communicate())
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        intent, result = recon.journal_paths(self.root.layout, body['opId'])
        writer = json.loads(intent.read_text())['writer']
        self.assertEqual(writer['pid'], child.pid)
        later = ci_fence.boottime() + 86400  # a day later is still not evidence the gateway died
        self.root.write_watchdog(boottime=later)
        with mock.patch.object(ci_fence, 'boottime', return_value=later):
            report = recon.reconcile_pass(self.root.layout, 'timer')
        self.assertEqual(report['orphans'], [])
        self.assertFalse(result.exists())
        self.assertIs(self.root.call('status', lookupOpId=body['opId'])['result']['lookup']['writerAlive'], True)
        with self.assertRaises(ci_fence.Refused) as caught:
            recon.handle('claim', str(path), digest)
        self.assertIn('writer alive: yes', caught.exception.detail)
        child.kill()
        child.communicate(timeout=10)
        self.assertEqual(recon.reconcile_pass(self.root.layout, 'timer')['orphans'],
                         [{'opId': body['opId'], 'stateCommitted': False}])

    def test_reused_pid_or_foreign_boot_writer_is_gone_but_unrecorded_writer_is_unknown(self):
        boot = self.root.boot()
        start = recon.process_start(os.getpid())
        self.assertIs(recon.writer_alive({'pid': os.getpid(), 'startTime': start, 'bootId': boot}, boot), True)
        self.assertIs(recon.writer_alive({'pid': os.getpid(), 'startTime': start + 1, 'bootId': boot}, boot), False)
        self.assertIs(recon.writer_alive({'pid': os.getpid(), 'startTime': start, 'bootId': OLD_BOOT}, boot), False)
        for writer in [None, {'pid': os.getpid()}, {'pid': 0, 'startTime': start, 'bootId': boot}]:
            self.assertIsNone(recon.writer_alive(writer, boot))
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        intent, result = recon.journal_paths(self.root.layout, body['opId'])
        ci_fence.write_once(intent, ci_fence.canonical({'opId': body['opId'], 'operation': 'claim',
                                                        'requestSha256': digest, 'bootId': boot}))
        report = recon.reconcile_pass(self.root.layout, 'timer')
        self.assertEqual((report['orphans'], report['orphansUnknown']), ([], [body['opId']]))
        self.assertFalse(result.exists())

    def test_actual_cli_entry_claims_and_reports_json(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        spec = self.root.base / 'child.json'
        spec.write_text(json.dumps({'base': str(self.root.base), 'task': self.root.task,
                                    'argv': ['--operation', 'claim', '--request', str(path), '--request-sha256', digest]}))
        child = subprocess.run([sys.executable, '-B', __file__, '--child', str(spec)],
                               capture_output=True, text=True, timeout=60)
        self.assertEqual(child.returncode, 0, child.stderr)
        answer = json.loads(child.stdout)
        self.assertTrue(answer['accepted'])
        self.assertEqual(answer['state']['claim']['phase'], 'CLAIMED')
        refused = subprocess.run([sys.executable, '-B', __file__, '--child', str(spec)],
                                 capture_output=True, text=True, timeout=60)
        self.assertEqual(json.loads(refused.stdout)['replayed'], True)

    # -- claim admission -----------------------------------------------------

    def test_claim_refusals_leave_state_unchanged(self):
        cases = {
            'stale epoch': ({'rootEpoch': 2}, 'stale-epoch'),
            'foreign boot': ({'bootId': OLD_BOOT}, 'boot-mismatch'),
            'wrong task name': ({'task': 'ci-1-1-1-1'}, 'key-mismatch'),
            'wrong runner name': ({'runnerName': 'jcv-staging-other'}, 'key-mismatch'),
            'label not unique': ({'labels': ['jcv-staging-ci', 'self-hosted']}, 'key-mismatch'),
            'generation skips': ({'claimGeneration': 2, 'task': task_of(2)}, 'retry-limit'),
            'budget above policy': ({'maxRunSeconds': 7200}, None),
        }
        self.root.write_policy(maxRunSeconds=3600)
        for label, (override, code) in cases.items():
            with self.subTest(label):
                fields = self.root.claim_fields(**{k: v for k, v in override.items()
                                                   if k not in ('rootEpoch', 'bootId')})
                fields.update({k: v for k, v in override.items() if k in ('rootEpoch', 'bootId')})
                answer = self.root.call('claim', **fields)
                self.assertRefused(answer, code or 'pins')
                self.assertIsNone(self.phase())

    def test_client_cannot_raise_the_root_epoch(self):
        answer = self.root.call('claim', rootEpoch=self.root.state()['rootEpoch'] + 1, **self.root.claim_fields())
        self.assertRefused(answer, 'stale-epoch')
        self.assertEqual(self.root.state()['rootEpoch'], 1)

    def test_claim_needs_every_native_gate_input(self):
        cases = {
            'policy missing': lambda root: root.layout.gateway_policy.unlink(),
            'policy disabled': lambda root: root.write_policy(enabled=False),
            'release stale': lambda root: root.write_release(age=3 * 3600),
            'release blocked': lambda root: root.write_release(allowed=False),
            'watchdog stale': lambda root: root.write_watchdog(boottime=ci_fence.boottime() - 60),
            'watchdog breach': lambda root: root.write_watchdog(breach='p2-health'),
            'watchdog unsettled': lambda root: root.write_watchdog(healthyStreak=1),
            'watchdog other boot': lambda root: root.write_watchdog(bootId=OLD_BOOT),
            'proof bytes': lambda root: Path(root.policy['resourceProof']['path']).write_text('{}'),
            'full receipt bytes': lambda root: Path(root.policy['fullReceipt']['path']).write_text('changed'),
            'root receipt content': lambda root: root.write_policy(rootReceipt=root.pin(
                'var/lib/jcv-ci/proof-receipts/root16/bad.json', json.dumps(dict(
                    resources_tests.root_replay(root.bundle.name, {'name': IDENTITY['instanceName'],
                                                                   'id': IDENTITY['instanceId'],
                                                                   'project': IDENTITY['projectId']}),
                    cases=[])).encode())),
            'full receipt for another bundle': lambda root: root.write_policy(fullReceipt=root.pin(
                'var/lib/jcv-ci/proof-receipts/full8/other.json', json.dumps(resources_tests.full_workload(
                    'f' * 64, {'name': IDENTITY['instanceName'], 'id': IDENTITY['instanceId'],
                               'project': IDENTITY['projectId']})).encode())),
        }
        codes = {'policy missing': 'disabled', 'policy disabled': 'disabled', 'release stale': 'release-status',
                 'release blocked': 'release-status', 'proof bytes': 'pins', 'full receipt bytes': 'pins',
                 'root receipt content': 'pins', 'full receipt for another bundle': 'pins'}
        for label, mutate in cases.items():
            with self.subTest(label):
                temp = tempfile.TemporaryDirectory()
                self.addCleanup(temp.cleanup)
                root = Root(temp.name)
                with mock.patch.object(ci_fence, 'DEFAULT', root.layout), \
                        mock.patch.multiple(recon, bundle_root=lambda: root.bundle,
                                            execute=lambda argv, timeout=30: root.host.execute(argv, 30)):
                    mutate(root)
                    fields = root.claim_fields()  # pins follow policy; the content must still pass
                    answer = root.call('claim', **fields)
                    self.assertRefused(answer, codes.get(label, 'watchdog-not-ready'))
                    self.assertIsNone(root.state()['claim'])

    def test_metadata_identity_and_proof_identity_are_exact(self):
        with mock.patch.object(recon, 'native_identity', lambda: dict(IDENTITY, instanceId='1')):
            self.assertRefused(self.claim(), 'identity')
        proof = resources_tests.fixture()
        proof.update(bundle=self.root.bundle.name, identity={'name': 'jcv-staging', 'id': '1', 'project': 'other'})
        self.root.write_policy(resourceProof=self.root.pin('var/lib/jcv-ci/proof-receipts/x/receipt.json',
                                                           json.dumps(proof).encode()))
        self.assertRefused(self.claim(), 'pins')
        self.assertIsNone(self.phase())

    def test_inventory_fence_quarantine_and_busy_claim_refuse(self):
        h = self.root.host
        h.prepare()  # a complete prepared allocation left behind: still refused
        self.assertRefused(self.claim(), 'inventory-dirty')
        shutil.rmtree(h.task)
        h.fence.write_bytes(h.fence_body(self.root.task))
        self.assertRefused(self.claim(), 'inventory-dirty')
        h.fence.unlink()
        self.assertTrue(self.claim()['accepted'])
        self.assertRefused(self.claim(), 'claim-busy')

    # -- renew, generations, cancel, release ----------------------------------

    def test_renew_is_monotonic_and_duplicates_never_extend(self):
        self.assertTrue(self.claim()['accepted'])
        lease = self.root.state()['claim']['leaseDeadline']
        body, path, digest = self.root.request('renew', seq=2)
        first, _ = recon.handle('renew', str(path), digest)
        self.assertTrue(first['accepted'] and first['result']['extended'])
        extended = self.root.state()['claim']['leaseDeadline']
        self.assertGreater(extended, lease)
        replay, _ = recon.handle('renew', str(path), digest)
        self.assertEqual(replay['result']['extended'], False)
        self.assertEqual(self.root.state()['claim']['leaseDeadline'], extended)
        self.assertRefused(self.root.call('renew', seq=2), 'seq-stale')
        self.assertRefused(self.root.call('renew', seq=1), 'seq-stale')
        self.assertEqual(self.root.state()['claim']['leaseDeadline'], extended)

    def test_late_renew_never_revives_and_fences_immediately(self):
        self.assertTrue(self.claim()['accepted'])
        later = ci_fence.boottime() + ci_fence.LEASE_SECONDS + 5
        with mock.patch.object(ci_fence, 'boottime', return_value=later):
            self.assertRefused(self.root.call('renew', seq=2), 'lease-expired')
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['drainReason']), ('DRAINING', 'heartbeat-lost'))
        self.assertRefused(self.root.call('renew', seq=3), 'phase')

    def test_second_controller_fences_the_first(self):
        self.assertTrue(self.claim(controller=1)['accepted'])
        self.assertTrue(self.root.call('cancel', controllerGeneration=2, seq=2, reason='controller-abort',
                                       quarantine=False)['accepted'])
        self.assertRefused(self.root.call('renew', controllerGeneration=1, seq=3), 'generation-stale')
        self.assertEqual(self.root.state()['highestControllerGeneration'], 2)
        self.assertEqual(self.phase(), 'CLEAN')  # no allocation existed

    def test_cancel_paths_and_idempotence(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 3600)
        h.prepare()
        h.add_unit()
        answer = self.root.call('cancel', seq=2, reason='github-cancelled', quarantine=False)
        self.assertTrue(answer['accepted'], answer)
        self.assertEqual(self.phase(), 'DRAINING')
        stops = [x for x in h.logged() if x[:2] == ['/usr/bin/systemctl', 'stop']]
        self.assertEqual(stops, [['/usr/bin/systemctl', 'stop', '--no-block', h.unit]])
        again = self.root.call('cancel', seq=3, reason='github-cancelled', quarantine=False)
        self.assertTrue(again['accepted'] and again['result']['alreadyFenced'])
        self.assertRefused(self.root.call('renew', seq=4), 'phase')

    def test_quarantine_from_unknown_jit_post_blocks_every_new_claim(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertTrue(self.root.call('cancel', seq=2, reason='jit-post-unknown', quarantine=True)['accepted'])
        self.assertTrue(self.root.call('release', seq=3, disposition='terminal', github={'status': 'completed', 'conclusion': 'cancelled',
                                                                 'completedUtc': ci_fence.utc_now()})['accepted'])
        self.assertRefused(self.claim(generation=2), 'quarantined')
        self.assertFalse(self.root.admission()['admit'])
        # Arbitrary protected bytes used to clear this; they are not a review.
        for relative in ['var/lib/jcv-ci/heavy/private/audit.json', 'var/lib/jcv-ci/heavy/private/audits/x.json']:
            loose = self.root.pin(relative, b'{"audited": true}\n', 0o600)
            self.assertRefused(self.root.call('reconcile', quarantineRelease={'audit': loose}), 'audit-invalid')
        self.assertEqual(self.root.state()['quarantine']['reason'], 'cancel:jit-post-unknown')
        released = self.root.call('reconcile', quarantineRelease={'audit': self.root.write_audit()})
        self.assertTrue(released['accepted'], released)
        self.assertEqual(released['result']['auditedRelease']['clearedQuarantine']['reason'], 'cancel:jit-post-unknown')
        self.assertIsNone(released['result']['auditedRelease']['archivedClaim'])
        self.assertIsNone(self.root.state()['quarantine'])
        self.assertEqual(self.root.state()['rootEpoch'], 2)
        self.assertTrue(self.root.admission()['admit'])
        self.assertTrue(self.claim(generation=2)['accepted'])

    def test_release_records_history_and_limits_retries(self):
        for generation in [1, 2, 3]:
            self.assertTrue(self.claim(generation=generation)['accepted'])
            self.assertTrue(self.root.call('cancel', seq=2, reason='wrong-assignment', quarantine=False)['accepted'])
            self.assertTrue(self.root.call('release', seq=3, disposition='terminal', github={'status': 'completed', 'conclusion': 'failure',
                                                                     'completedUtc': ci_fence.utc_now()})['accepted'])
        self.assertRefused(self.claim(generation=4), 'retry-limit')
        history = json.loads((self.root.layout.keys / (ci_fence.key_digest(KEY) + '.json')).read_text())
        self.assertEqual([row['claimGeneration'] for row in history], [1, 2, 3])

    def test_release_retry_after_a_lost_commit_keeps_one_row_per_generation(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertTrue(self.root.call('cancel', seq=2, reason='operator', quarantine=False)['accepted'])
        real = ci_fence.commit
        calls = []

        def die_once(layout, old, new, op_id=None):
            if new['claim'] is None and not calls:
                calls.append(op_id)
                raise OSError('killed after the history write')
            return real(layout, old, new, op_id)

        with mock.patch.object(ci_fence, 'commit', die_once):
            with self.assertRaises(OSError):
                self.root.call('release', seq=3, disposition='terminal', github={'status': 'completed', 'conclusion': 'failure', 'completedUtc': ci_fence.utc_now()})
            self.assertTrue(self.root.call('release', seq=4, disposition='terminal', github={'status': 'completed', 'conclusion': 'failure',
                                                                     'completedUtc': ci_fence.utc_now()})['accepted'])
        history = json.loads((self.root.layout.keys / (ci_fence.key_digest(KEY) + '.json')).read_text())
        self.assertEqual([row['claimGeneration'] for row in history], [1])
        self.assertTrue(self.claim(generation=2)['accepted'])

    def queued_release(self, seq, root=None, **absent):
        root = root or self.root
        claim = root.state()['claim']
        runner = {'runnerName': claim['runnerName'], 'runnerId': claim['runnerId'], 'task': claim['task'],
                  'httpStatus': 404}
        runner.update(absent)
        return root.call('release', seq=seq, disposition='queued-owned-clean',
                         github={'status': 'queued', 'conclusion': None, 'completedUtc': None}, runnerAbsent=runner)

    def fresh_root(self):
        """A separate disposable root (a key allows only three generations)."""
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Root(temp.name)
        patches = [mock.patch.object(ci_fence, 'DEFAULT', root.layout),
                   mock.patch.multiple(recon, bundle_root=lambda: root.bundle,
                                       execute=lambda argv, timeout=30: root.host.execute(argv, 30))]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        return root, patches

    def ran_listener(self, root, spawned, **receipt_override):
        """CLEAN after a started observer whose pinned terminal receipt carries root Worker evidence."""
        state = root.state()
        claim = state['claim']
        terminal = {'task': claim['task'], 'bundleSha256': claim['pins']['bundleSha256'], 'controllerExitCode': 0,
                    'runnerLifecyclePassed': True, 'updateAttempt': False, 'cleanup': {'cleanupPassed': True},
                    'claimBinding': {'keyDigest': claim['keyDigest'], 'rootEpoch': state['rootEpoch'],
                                     'bootId': REAL_BOOT},
                    'workerEvidence': {'workerSeen': spawned, 'basis': 'sampled',
                                       'diagWorkerLogs': [] if spawned is False else None}}
        terminal.update(receipt_override)
        pin = root.pin('var/lib/jcv-ci/task-receipts/' + claim['task'] + '/terminal.json',
                       json.dumps(terminal).encode())
        history = claim['phaseHistory'] + [{'phase': 'PREPARED'}, {'phase': 'RUNNING'}, {'phase': 'DRAINING'},
                                           {'phase': 'CLEAN'}]
        root.force(phaseHistory=history, observerUnit='jcv-ci-run-' + claim['task'] + '.service', terminal=pin,
                   cleanup={'cleanupPassed': True, 'receiptSha256': pin['sha256']}, runnerId=77)
        return pin

    def test_queued_release_is_narrow_and_recorded_factually(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertTrue(self.root.call('cancel', seq=2, reason='superseded', quarantine=False)['accepted'])
        self.assertRefused(self.queued_release(3, runnerName='jcv-staging-someone-else'), 'key-mismatch')
        self.assertRefused(self.queued_release(4, task=task_of(2)), 'key-mismatch')
        answer = self.queued_release(5, runnerId=None)  # never prepared: root has no runner id to compare
        self.assertTrue(answer['accepted'], answer['refusal'])
        self.assertEqual(answer['result']['workerEvidence'], 'never-listener')
        [row] = json.loads((self.root.layout.keys / (ci_fence.key_digest(KEY) + '.json')).read_text())
        self.assertEqual((row['disposition'], row['github'], row['drainReason'], row['workerEvidence']),
                         ('queued-owned-clean', {'status': 'queued', 'conclusion': None, 'completedUtc': None},
                          'cancel:superseded', 'never-listener'))
        self.assertEqual(row['runnerAbsent'], {'runnerName': row['runnerName'], 'runnerId': None, 'task': row['task'],
                                               'httpStatus': 404})
        self.assertTrue(self.claim(generation=2)['accepted'])  # an unsuccessful generation: bounded retry

    def test_queued_release_after_a_listener_needs_roots_no_worker_receipt(self):
        root, _ = self.fresh_root()
        self.assertTrue(root.call('claim', **root.claim_fields())['accepted'])
        self.assertTrue(root.call('cancel', seq=2, reason='timeout', quarantine=False)['accepted'])
        self.ran_listener(root, spawned=False)
        self.assertRefused(self.queued_release(3, root=root, runnerId=78), 'key-mismatch')  # not our runner id
        answer = self.queued_release(4, root=root)
        self.assertTrue(answer['accepted'], answer['refusal'])
        self.assertEqual(answer['result']['workerEvidence'], 'no-worker-observed')

    def test_queued_release_refuses_assigned_unknown_or_running_evidence(self):
        cases = {
            'github-cancelled is a terminal fact': (dict(reason='github-cancelled'), 'phase'),
            'operator cancel is not a queued ending': (dict(reason='operator'), 'phase'),
            'unknown JIT POST goes to quarantine, not release': (dict(reason='jit-post-unknown'), 'phase'),
            'observer lost': (dict(force={'drainReason': 'observer-lost'}), 'phase'),
            'cleanup did not pass': (dict(force={'cleanup': {'cleanupPassed': False, 'receiptSha256': None}}), 'phase'),
            'worker observed': (dict(force={'workerObserved': True}), 'worker-evidence'),
            'fenced running in history': (dict(force={'phaseHistory': [{'phase': 'FENCED_RUNNING'}]}),
                                          'worker-evidence'),
            'listener started, observer died without a receipt': (
                dict(force={'phaseHistory': [{'phase': 'RUNNING'}], 'observerUnit': 'jcv-ci-run-x.service'}),
                'worker-evidence'),
            'heartbeat-lost after the listener started': (
                dict(force={'drainReason': 'heartbeat-lost', 'phaseHistory': [{'phase': 'RUNNING'}],
                            'observerUnit': 'jcv-ci-run-x.service'}), 'worker-evidence'),
            'receipt saw a Worker': (dict(listener=dict(spawned=True)), 'worker-evidence'),
            'receipt could not rule a Worker out': (dict(listener=dict(spawned=None)), 'worker-evidence'),
            'receipt of another claim': (dict(listener=dict(spawned=False, task='ci-other-task-x')),
                                         'worker-evidence'),
            'receipt without worker evidence': (dict(listener=dict(spawned=False, workerEvidence='yes')),
                                                'worker-evidence'),
        }
        for label, (case, code) in cases.items():
            with self.subTest(label):
                root, patches = self.fresh_root()
                self.assertTrue(root.call('claim', **root.claim_fields())['accepted'])
                self.assertTrue(root.call('cancel', seq=2, reason=case.get('reason', 'timeout'),
                                          quarantine=False)['accepted'])
                if 'force' in case:
                    root.force(**case['force'])
                if 'listener' in case:
                    options = dict(case['listener'])
                    self.ran_listener(root, options.pop('spawned'), **options)
                self.assertRefused(self.queued_release(3, root=root), code)
                self.assertIsNotNone(root.state()['claim'])
                self.assertFalse((root.layout.keys / (ci_fence.key_digest(KEY) + '.json')).exists())
                for patch in reversed(patches):
                    patch.stop()
        for label, fields in {'queued with a conclusion': dict(github={'status': 'queued', 'conclusion': 'failure',
                                                                       'completedUtc': None}),
                              'in progress is never queued': dict(github={'status': 'in_progress', 'conclusion': None,
                                                                          'completedUtc': None}),
                              'runner still present': dict(runnerAbsent={'runnerName': 'x', 'runnerId': 1,
                                                                         'task': 'x', 'httpStatus': 200}),
                              'runner 404 not bound to id and task': dict(runnerAbsent={'runnerName': 'x',
                                                                                        'httpStatus': 404}),
                              'status as text': dict(runnerAbsent={'runnerName': 'x', 'runnerId': 1, 'task': 'x',
                                                                   'httpStatus': '404'}),
                              'runner id as text': dict(runnerAbsent={'runnerName': 'x', 'runnerId': '1', 'task': 'x',
                                                                      'httpStatus': 404}),
                              'terminal with runner field': dict(disposition='terminal', github={
                                  'status': 'completed', 'conclusion': 'failure', 'completedUtc': ci_fence.utc_now()})}.items():
            with self.subTest(label):
                body = dict(disposition='queued-owned-clean',
                            github={'status': 'queued', 'conclusion': None, 'completedUtc': None},
                            runnerAbsent={'runnerName': 'x', 'runnerId': 1, 'task': 'x', 'httpStatus': 404})
                body.update(fields)
                _, path, digest = self.root.request('release', seq=9, **body)
                with self.assertRaises(ci_fence.Refused) as caught:
                    recon.handle('release', str(path), digest)
                self.assertEqual(caught.exception.code, 'request-invalid')

    def test_queued_release_before_any_listener_accepts_roots_own_drain(self):
        # A controller that died before preparation leaves a root heartbeat-lost CLEAN claim
        # and a still queued job; root knows no Listener ever ran, so capacity is not held forever.
        self.assertTrue(self.claim()['accepted'])
        with mock.patch.object(ci_fence, 'boottime', return_value=ci_fence.boottime() + ci_fence.LEASE_SECONDS + 5):
            self.root.write_watchdog(boottime=ci_fence.boottime())
            recon.reconcile_pass(self.root.layout, 'timer')
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['drainReason']), ('CLEAN', 'heartbeat-lost'))
        answer = self.queued_release(2)
        self.assertTrue(answer['accepted'], answer['refusal'])
        self.assertEqual(answer['result']['workerEvidence'], 'never-listener')

    # -- audited release (RQ-13) ---------------------------------------------

    def audit_call(self, pin, root=None, **fields):
        return (root or self.root).call('reconcile', quarantineRelease={'audit': pin}, **fields)

    def refused_queued_clean_claim(self, root, spawned=True):
        """An own CLEAN claim whose queued release root refuses: the RQ-13 dead end."""
        self.assertTrue(root.call('claim', **root.claim_fields())['accepted'])
        self.assertTrue(root.call('cancel', seq=2, reason='timeout', quarantine=False)['accepted'])
        self.ran_listener(root, spawned=spawned)
        self.assertRefused(self.queued_release(3, root=root), 'worker-evidence')
        return root.state()['claim']

    def test_status_publishes_the_exact_audit_binding_and_live_blockers(self):
        audit = self.root.call('status')['result']['audit']
        state_bytes = self.root.layout.state.read_bytes()
        self.assertEqual(audit['binding']['stateSha256'], hashlib.sha256(state_bytes).hexdigest())
        self.assertEqual((audit['binding']['revision'], audit['binding']['claim'], audit['binding']['effect']),
                         (self.root.state()['revision'], None, {'clearQuarantine': False, 'archiveClaim': False}))
        self.assertEqual(audit['bindingSha256'], hashlib.sha256(ci_fence.canonical(audit['binding'])).hexdigest())
        self.assertEqual((audit['purpose'], audit['blockers']), (recon.AUDIT_PURPOSE, ['nothing-to-release']))
        self.assertEqual(audit['directory'], str(self.root.layout.private / 'audits'))
        self.assertTrue(self.claim()['accepted'])
        audit = self.root.call('status')['result']['audit']
        self.assertEqual(audit['blockers'], ['claim-live:CLAIMED', 'cleanup-not-passed'])
        self.assertEqual(audit['binding']['claim']['key'], KEY)
        self.assertEqual(audit['binding']['claim']['workerEvidence'], 'never-listener')

    def test_audit_archives_an_own_clean_claim_whose_queued_release_was_refused(self):
        claim = self.refused_queued_clean_claim(self.root)
        epoch = self.root.state()['rootEpoch']
        status = self.root.call('status')['result']['audit']
        self.assertEqual(status['blockers'], [])
        self.assertEqual(status['binding']['effect'], {'clearQuarantine': False, 'archiveClaim': True})
        self.assertEqual(status['binding']['claim']['workerEvidence'], 'spawned')
        pin = self.root.write_audit(binding=status['binding'])
        body, path, digest = self.root.request('reconcile', quarantineRelease={'audit': pin})
        answer, _ = recon.handle('reconcile', str(path), digest)
        self.assertTrue(answer['accepted'], answer['refusal'])
        released = answer['result']['auditedRelease']
        self.assertEqual(released['archivedClaim'], {
            'key': KEY, 'keyDigest': claim['keyDigest'], 'task': claim['task'], 'claimGeneration': 1,
            'runnerName': claim['runnerName'], 'runnerId': 77, 'outcome': claim['outcome'],
            'drainReason': 'cancel:timeout', 'evidenceIncomplete': claim['evidenceIncomplete'],
            'workerEvidence': 'spawned', 'disposition': 'audited', 'success': False, 'retryable': False})
        self.assertEqual((released['auditSha256'], released['bindingSha256'], released['rootEpoch']),
                         (pin['sha256'], status['bindingSha256'], epoch + 1))
        state = self.root.state()
        self.assertEqual((state['claim'], state['quarantine'], state['rootEpoch']), (None, None, epoch + 1))
        self.assertTrue(self.root.admission()['admit'])
        [row] = json.loads((self.root.layout.keys / (claim['keyDigest'] + '.json')).read_text())
        self.assertEqual({name: row[name] for name in ['disposition', 'github', 'released', 'success', 'retryable',
                                                       'outcome', 'evidenceIncomplete', 'workerEvidence', 'opId']},
                         {'disposition': 'audited', 'github': None, 'released': True, 'success': False,
                          'retryable': False, 'outcome': claim['outcome'],
                          'evidenceIncomplete': claim['evidenceIncomplete'], 'workerEvidence': 'spawned',
                          'opId': body['opId']})
        self.assertEqual(row['audit'], {'path': pin['path'], 'sha256': pin['sha256'], 'reviewer': 'staging-reviewer',
                                        'approvedUtc': json.loads(Path(pin['path']).read_text())['approvedUtc'],
                                        'bindingSha256': status['bindingSha256']})
        again, _ = recon.handle('reconcile', str(path), digest)  # the same opId replays, never re-applies
        self.assertTrue(again['replayed'])
        self.assertEqual(again['result']['auditedRelease'], released)
        self.assertEqual(self.root.state()['rootEpoch'], epoch + 1)
        self.assertRefused(self.audit_call(pin), 'audit-reused')  # a new opId with the used audit
        self.assertRefused(self.root.call('claim', **self.root.claim_fields(2)), 'retry-limit')  # audited is final
        self.assertEqual(len(json.loads((self.root.layout.keys / (claim['keyDigest'] + '.json')).read_text())), 1)

    def test_one_audit_archives_a_clean_claim_and_clears_its_quarantine(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertTrue(self.root.call('cancel', seq=2, reason='jit-post-unknown', quarantine=True)['accepted'])
        self.assertRefused(self.queued_release(3), 'phase')  # an unknown POST is never a queued ending
        claim = self.root.state()['claim']
        status = self.root.call('status')['result']['audit']
        self.assertEqual(status['binding']['effect'], {'clearQuarantine': True, 'archiveClaim': True})
        answer = self.audit_call(self.root.write_audit(binding=status['binding']))
        self.assertTrue(answer['accepted'], answer['refusal'])
        released = answer['result']['auditedRelease']
        self.assertEqual(released['clearedQuarantine']['reason'], 'cancel:jit-post-unknown')
        self.assertEqual((released['archivedClaim']['outcome'], released['archivedClaim']['workerEvidence']),
                         ('cancel:jit-post-unknown', 'never-listener'))
        state = self.root.state()
        self.assertEqual((state['claim'], state['quarantine'], state['rootEpoch']), (None, None, 2))
        [row] = json.loads((self.root.layout.keys / (claim['keyDigest'] + '.json')).read_text())
        self.assertEqual((row['disposition'], row['outcome']), ('audited', 'cancel:jit-post-unknown'))

    def test_audit_refusals_leave_every_root_record_unchanged(self):
        def other(binding, **change):
            changed = json.loads(json.dumps(binding))
            changed['claim'].update(change)
            return changed

        def edit(root, **change):
            return root.write_audit(name='edited.json', **change)

        def rebind(root, **change):
            return root.write_audit(name='rebound.json', binding=other(root.call('status')['result']['audit']['binding'],
                                                                         **change))

        def held_slot(root):
            fd = os.open(root.host.lock, os.O_RDONLY)
            self.addCleanup(os.close, fd)
            fcntl.flock(fd, fcntl.LOCK_EX)

        def intent(root, writer):
            op_id = uuid.uuid4().hex
            record = {'opId': op_id, 'operation': 'release', 'requestSha256': 'a' * 64}
            if writer is not None:
                record['writer'] = writer
            ci_fence.write_once(root.layout.ops / (op_id + '.intent.json'), ci_fence.canonical(record))

        def unreconcile(root):
            with ci_fence.StateLock(root.layout):
                state = root.state()
                ci_fence.commit(root.layout, state, dict(state, bootReconciled=False))

        state_moved = []
        cases = {
            'free-form bytes': (lambda r: r.pin('var/lib/jcv-ci/heavy/private/audits/a.json', b'{"audited": true}\n',
                                                0o600), 'audit-invalid'),
            'a passed flag next to a valid audit': (lambda r: edit(r, passed=True), 'audit-invalid'),
            'a transport inbox file': (lambda r: r.pin('var/lib/jcv-ci/heavy/private/inbox/' + 'c' * 32 +
                                                       '/admission.json', Path(r.write_audit()['path']).read_bytes(),
                                                       0o600), 'audit-invalid'),
            'outside the private directory': (lambda r: r.pin('var/lib/jcv-ci/audit.json',
                                                              Path(r.write_audit()['path']).read_bytes(), 0o600),
                                              'audit-invalid'),
            'readable by others': (lambda r: r.write_audit(mode=0o644), 'audit-invalid'),
            'not a .json audit name': (lambda r: r.write_audit(name='audit.json.bak'), 'audit-invalid'),
            'pin of other bytes': (lambda r: dict(r.write_audit(), sha256='f' * 64), 'audit-invalid'),
            'missing file': (lambda r: {'path': str(r.layout.private / 'audits/absent.json'), 'sha256': 'f' * 64},
                             'audit-invalid'),
            'other purpose': (lambda r: edit(r, purpose='staging-ci-queue-quarantine-release'), 'audit-invalid'),
            'blank reviewer': (lambda r: edit(r, reviewer=' '), 'audit-invalid'),
            'approved in the future': (lambda r: edit(r, approvedUtc='2099-01-01T00:00:00Z'), 'audit-invalid'),
            'approval not a date': (lambda r: edit(r, approvedUtc='2026-13-40T00:00:00Z'), 'audit-invalid'),
            'binding digest of other bytes': (lambda r: edit(r, bindingSha256='0' * 64), 'audit-invalid'),
            'older revision': (lambda r: r.write_audit(name='old.json', binding=dict(
                r.call('status')['result']['audit']['binding'],
                revision=r.state()['revision'] - 1)), 'audit-binding'),
            'other key': (lambda r: rebind(r, keyDigest='0' * 64), 'audit-binding'),
            'other generation': (lambda r: rebind(r, claimGeneration=2), 'audit-binding'),
            'false written as 0': (lambda r: rebind(r, evidenceIncomplete=int(r.state()['claim']['evidenceIncomplete'])),
                                   'audit-binding'),
            'other worker evidence': (lambda r: rebind(r, workerEvidence='no-worker-observed'), 'audit-binding'),
            'state moved after the review': (lambda r: (r.write_audit(), state_moved.append(
                r.call('cancel', seq=4, reason='timeout', quarantine=False)['accepted']))[0], 'audit-binding'),
            'cleanup not passed': (lambda r: (r.force(cleanup={'cleanupPassed': False, 'receiptSha256': None}),
                                              r.write_audit())[1], 'audit-blocked', 'cleanup-not-passed'),
            'draining with a passed cleanup record': (lambda r: (r.force(phase='DRAINING'), r.write_audit())[1],
                                                      'audit-blocked', 'claim-live:DRAINING'),
            'boot not reconciled': (lambda r: (unreconcile(r), r.write_audit())[1], 'audit-blocked', 'boot-unreconciled'),
            'observer unit active': (lambda r: (r.host.state.update({'jcv-ci-run-' + r.task + '.service': {
                'LoadState': 'loaded', 'ActiveState': 'active', 'ControlGroup': ''}}), r.host.save(),
                r.write_audit())[2], 'audit-blocked', 'unit-live:jcv-ci-run-{task}.service'),
            'a Worker in a leftover task cgroup': (lambda r: (r.host.set_group('/system.slice/' + r.host.unit, '1'),
                                                              r.write_audit())[1], 'audit-blocked', 'unit-live:jcv-heavy-task-{task}.service'),
            'unknown cgroup population': (lambda r: (r.host.set_group('/system.slice/' + r.host.unit, '?'),
                                                     r.write_audit())[1], 'audit-blocked', 'unit-unknown:jcv-heavy-task-{task}.service'),
            'task directory still present': (lambda r: (r.host.prepare(), r.write_audit())[1], 'audit-blocked', 'task-present,inventory-dirty'),
            'a live gateway writer': (lambda r: (intent(r, recon.writer_identity(r.layout)), r.write_audit())[1],
                                      'audit-blocked', 'writer-alive:[0-9a-f]{{32}}'),
            'an unrecorded gateway writer': (lambda r: (intent(r, None), r.write_audit())[1], 'audit-blocked', 'writer-unknown:[0-9a-f]{{32}}'),
            'slot held by a heavy writer': (lambda r: (r.write_audit(), held_slot(r))[0], 'slot-busy'),
        }
        for label, (make, code, *detail) in cases.items():
            with self.subTest(label):
                root, patches = self.fresh_root()
                self.refused_queued_clean_claim(root)
                pin = make(root)
                before = root.layout.state.read_bytes()
                answer = self.audit_call(pin, root=root)
                self.assertRefused(answer, code)
                if detail:  # exactly the blockers this case creates, nothing hidden behind another one
                    self.assertRegex(answer['refusal']['detail'], '^' + detail[0].format(task=root.task) + '$')
                self.assertEqual(answer['refusal']['retryable'], code == 'slot-busy')
                self.assertEqual(root.layout.state.read_bytes(), before)
                self.assertIsNotNone(root.state()['claim'])
                self.assertFalse((root.layout.keys / (ci_fence.key_digest(KEY) + '.json')).exists())
                self.assertEqual(list(root.layout.ops.glob('audit-*.json')), [])
                for patch in reversed(patches):
                    patch.stop()
        self.assertEqual(state_moved, [True])
        root, patches = self.fresh_root()
        self.assertTrue(root.call('claim', controllerGeneration=2, **root.claim_fields())['accepted'])
        for label, fields, code in [('live claim', {}, 'audit-blocked'),  # claim-live:CLAIMED,cleanup-not-passed
                                    ('stale controller generation', {'controllerGeneration': 1}, 'generation-stale'),
                                    ('other boot', {'bootId': OLD_BOOT}, 'boot-mismatch')]:
            with self.subTest(label):
                answer = self.audit_call(root.write_audit(name=label.replace(' ', '-') + '.json'), root=root,
                                         **dict({'controllerGeneration': 2}, **fields))
                self.assertRefused(answer, code)
                if code == 'audit-blocked':
                    self.assertEqual(answer['refusal']['detail'], 'claim-live:CLAIMED,cleanup-not-passed')
                self.assertEqual(root.state()['claim']['phase'], 'CLAIMED')
        for patch in reversed(patches):
            patch.stop()

    def test_a_dead_writer_does_not_block_and_a_lost_commit_keeps_one_history_row(self):
        claim = self.refused_queued_clean_claim(self.root, spawned=None)
        op_id = uuid.uuid4().hex
        writer = dict(recon.writer_identity(self.root.layout))
        writer['startTime'] += 1  # that process is gone
        ci_fence.write_once(self.root.layout.ops / (op_id + '.intent.json'), ci_fence.canonical(
            {'opId': op_id, 'operation': 'release', 'requestSha256': 'a' * 64, 'writer': writer}))
        pin = self.root.write_audit()
        real = ci_fence.commit

        def die(layout, old, new, op_id=None):
            if new['claim'] is None and old['claim'] is not None:
                raise OSError('killed after the history write')
            return real(layout, old, new, op_id)

        # The killed gateway's own intent names a writer that is gone, as after a real SIGKILL.
        with mock.patch.object(ci_fence, 'commit', die), mock.patch.object(recon, 'writer_identity',
                                                                            return_value=writer):
            with self.assertRaises(OSError):
                self.audit_call(pin)
        self.assertEqual(self.root.state()['claim']['phase'], 'CLEAN')
        self.assertEqual(list(self.root.layout.ops.glob('audit-*.json')), [])  # the audit was not consumed
        answer = self.audit_call(pin)
        self.assertTrue(answer['accepted'], answer['refusal'])
        self.assertEqual(answer['result']['auditedRelease']['archivedClaim']['workerEvidence'], 'unknown')
        rows = json.loads((self.root.layout.keys / (claim['keyDigest'] + '.json')).read_text())
        self.assertEqual([(row['claimGeneration'], row['disposition']) for row in rows], [(1, 'audited')])
        self.assertIn(op_id, [row['opId'] for row in answer['result']['orphans']])  # the dead writer is resolved

    def test_status_reports_identity_bundle_readiness_and_validated_terminal(self):
        answer = self.root.call('status')
        result = answer['result']
        self.assertEqual((result['identity'], result['bundleSha256'], result['inventoryClean'], result['watchdogReady']),
                         (IDENTITY, self.root.bundle.name, True, True))
        host = result['host']
        self.assertEqual({name: host[name] for name in ['identityMatchesPolicy', 'bundleMatchesPolicy', 'bootReconciled',
                                                        'inventoryClean', 'watchdogReady', 'quarantine']},
                         {'identityMatchesPolicy': True, 'bundleMatchesPolicy': True, 'bootReconciled': True,
                          'inventoryClean': True, 'watchdogReady': True, 'quarantine': None})
        self.assertEqual((host['bootId'], host['stateBootId'], host['rootEpoch'], host['policyIdentity']),
                         (REAL_BOOT, REAL_BOOT, self.root.state()['rootEpoch'], IDENTITY))
        self.assertIs(result['terminalPassed'], False)  # no terminal receipt yet
        self.assertIsNone(result['workerEvidence'])  # no claim
        with mock.patch.object(recon, 'native_identity', return_value=dict(IDENTITY, instanceId='9')):
            self.assertIs(self.root.call('status')['result']['host']['identityMatchesPolicy'], False)
        self.root.write_watchdog(breach='p2-health')
        self.assertFalse(self.root.call('status')['result']['watchdogReady'])
        self.root.write_watchdog()
        self.assertTrue(self.claim()['accepted'])
        state = self.root.state()
        terminal = {'task': self.root.task, 'bundleSha256': self.root.bundle.name, 'controllerExitCode': 0,
                    'runnerLifecyclePassed': True, 'updateAttempt': False, 'cleanup': {'cleanupPassed': True},
                    'githubJobVerification': 'pending trusted API readback',
                    'claimBinding': {'keyDigest': state['claim']['keyDigest'], 'rootEpoch': state['rootEpoch'],
                                     'bootId': REAL_BOOT}}
        pin = self.root.pin('var/lib/jcv-ci/task-receipts/' + self.root.task + '/terminal.json',
                            json.dumps(terminal).encode())
        self.root.force(terminal=pin, cleanup={'cleanupPassed': True, 'receiptSha256': pin['sha256']})
        result = self.root.call('status')['result']
        view = result['terminalReceipt']
        self.assertTrue(view['matchesClaim'] and view['cleanupReceiptMatches'] and view['terminalPassed'])
        self.assertIs(result['terminalPassed'], True)
        self.assertEqual(view['githubJobVerification'], 'pending trusted API readback')  # never GitHub success
        for label, change in {'other key': {'claimBinding': dict(terminal['claimBinding'], keyDigest='0' * 64)},
                              'exit not int': {'controllerExitCode': '0'}, 'cleanup blocked': {'cleanup': {}}}.items():
            with self.subTest(label):
                pin = self.root.pin('var/lib/jcv-ci/task-receipts/' + self.root.task + '/' + label + '.json',
                                    json.dumps(dict(terminal, **change)).encode())
                self.root.force(terminal=pin, cleanup={'cleanupPassed': True, 'receiptSha256': pin['sha256']})
                self.assertFalse(self.root.call('status')['result']['terminalReceipt']['terminalPassed'])
                self.assertIs(self.root.call('status')['result']['terminalPassed'], False)
        with self.subTest('cleanup recorded for other bytes'):
            pin = self.root.pin('var/lib/jcv-ci/task-receipts/' + self.root.task + '/terminal.json',
                                json.dumps(terminal).encode())
            self.root.force(terminal=pin, cleanup={'cleanupPassed': True, 'receiptSha256': 'f' * 64})
            view = self.root.call('status')['result']['terminalReceipt']
            self.assertEqual((view['cleanupReceiptMatches'], view['terminalPassed']), (False, False))
        with self.subTest('pinned bytes rewritten'):
            pin = self.root.pin('var/lib/jcv-ci/task-receipts/' + self.root.task + '/terminal.json',
                                json.dumps(terminal).encode())
            self.root.force(terminal=pin, cleanup={'cleanupPassed': True, 'receiptSha256': pin['sha256']})
            Path(pin['path']).write_text(json.dumps(dict(terminal, controllerExitCode=0, extra=1)))
            result = self.root.call('status')['result']
            self.assertEqual((result['terminalReceipt']['readable'], result['terminalPassed']), (False, False))

    def test_refusals_say_whether_a_retry_may_succeed(self):
        self.root.write_watchdog(healthyStreak=0)
        answer = self.claim()
        self.assertEqual((answer['refusal']['code'], answer['refusal']['retryable']), ('watchdog-not-ready', True))
        answer = self.root.call('claim', rootEpoch=5, **self.root.claim_fields())
        self.assertEqual((answer['refusal']['code'], answer['refusal']['retryable']), ('stale-epoch', False))
        self.root.write_watchdog()
        self.assertTrue(self.claim()['accepted'])  # a refused claim retries with a new opId and seq 1

    def test_orphan_with_a_committed_effect_is_still_never_accepted(self):
        body, path, digest = self.root.request('claim', **self.root.claim_fields())
        real = recon.finish_journal
        with mock.patch.object(recon, 'finish_journal', side_effect=OSError('killed before the result')):
            with self.assertRaises(OSError):
                recon.handle('claim', str(path), digest)  # the claim CAS committed, its result was lost
        self.assertEqual(self.phase(), 'CLAIMED')
        intent, result = recon.journal_paths(self.root.layout, body['opId'])
        record = json.loads(intent.read_text())
        record['writer'] = dict(record['writer'], startTime=record['writer']['startTime'] + 1)  # that process is gone
        intent.unlink()
        ci_fence.write_once(intent, ci_fence.canonical(record))
        report = recon.reconcile_pass(self.root.layout, 'timer')
        self.assertEqual(report['orphans'], [{'opId': body['opId'], 'stateCommitted': True}])
        answer = json.loads(result.read_text())
        self.assertIs(answer['accepted'], False)  # an effect is described, never turned into acceptance
        self.assertEqual(answer['refusal'], {'code': 'interrupted', 'retryable': False,
                                             'detail': 'gateway gone before its result; read state, never assume success'})
        self.assertIn('claim.phaseHistory:CLAIMED', answer['effect']['evidence'])
        self.assertEqual((answer['opId'], answer['requestSha256']), (body['opId'], digest))
        self.assertIs(real, recon.finish_journal)

    def test_release_refuses_unknown_conclusion_and_live_claims(self):
        self.assertTrue(self.claim()['accepted'])
        body, path, digest = self.root.request('release', seq=2, disposition='terminal', github={'status': 'completed', 'conclusion': 'unknown',
                                                                       'completedUtc': ci_fence.utc_now()})
        with self.assertRaises(ci_fence.Refused) as caught:
            recon.handle('release', str(path), digest)
        self.assertEqual(caught.exception.code, 'request-invalid')
        self.assertRefused(self.root.call('release', seq=2, disposition='terminal', github={'status': 'completed', 'conclusion': 'success',
                                                                  'completedUtc': ci_fence.utc_now()}), 'phase')

    def test_success_is_final_for_its_key(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertTrue(self.root.call('cancel', seq=2, reason='operator', quarantine=False)['accepted'])
        self.assertTrue(self.root.call('release', seq=3, disposition='terminal', github={'status': 'completed', 'conclusion': 'success',
                                                                 'completedUtc': ci_fence.utc_now()})['accepted'])
        self.assertRefused(self.claim(generation=2), 'retry-limit')

    # -- run launch ------------------------------------------------------------

    def test_run_launches_only_the_sealed_observer_once(self):
        self.assertTrue(self.claim()['accepted'])
        self.assertRefused(self.root.call('run', seq=2), 'phase')
        self.root.force(phase='PREPARED')
        answer = self.root.call('run', seq=3)
        self.assertTrue(answer['accepted'], answer)
        [launch] = [x for x in self.root.host.logged() if x[0] == '/usr/bin/systemd-run']
        self.assertEqual(launch[1], '--unit=jcv-ci-run-' + self.root.task + '.service')
        self.assertEqual(launch[launch.index('-B') + 1], str(self.root.bundle / 'run-ci-task.py'))
        self.assertEqual(launch[launch.index('--claim-key-digest') + 1], ci_fence.key_digest(KEY))
        again = self.root.call('run', seq=4)
        self.assertTrue(again['accepted'] and again['result']['alreadyLaunched'])

    # -- reconcile policy ------------------------------------------------------

    def reconcile(self):
        return recon.reconcile_pass(self.root.layout, 'timer')

    def later(self, seconds):
        """Reconcile at a later root clock, with a guard sample that is fresh at that time."""
        now = ci_fence.boottime() + seconds
        self.root.write_watchdog(boottime=now)
        with mock.patch.object(ci_fence, 'boottime', return_value=now):
            return self.reconcile()

    def test_lost_heartbeat_before_allocation_ends_clean(self):
        self.assertTrue(self.claim()['accepted'])
        with mock.patch.object(ci_fence, 'boottime', return_value=ci_fence.boottime() + 120):
            report = self.reconcile()
        self.assertIn('DRAINING:heartbeat-lost', report['actions'])
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['outcome'], claim['evidenceIncomplete']),
                         ('CLEAN', 'heartbeat-lost', True))

    def test_lost_heartbeat_with_assigned_worker_finishes_fenced_until_deadline(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        h.prepare()
        h.add_unit()
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 600)
        h.state['jcv-ci-run-' + self.root.task + '.service'] = {'LoadState': 'loaded', 'ActiveState': 'active'}
        group = h.cgroup / ('system.slice/' + h.unit)
        (group / 'cgroup.procs').write_text('4321\n')
        (h.proc / '4321').mkdir()
        (h.proc / '4321/comm').write_text('Runner.Worker\n')
        holder = os.open(h.lock, os.O_RDONLY)  # the live observer holds the slot
        self.addCleanup(os.close, holder)
        fcntl.flock(holder, fcntl.LOCK_EX)
        self.later(120)
        self.assertEqual(self.phase(), 'FENCED_RUNNING')
        self.assertFalse([x for x in h.logged() if x[:2] == ['/usr/bin/systemctl', 'stop']])
        self.assertRefused(self.root.call('renew', seq=2), 'phase')
        self.later(900)
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['drainReason']), ('DRAINING', 'deadline'))
        self.assertEqual([x for x in h.logged() if x[:2] == ['/usr/bin/systemctl', 'stop']],
                         [['/usr/bin/systemctl', 'stop', '--no-block', h.unit]])
        self.assertTrue(h.task.exists())  # slot still held: only the observer cleans

    def test_lost_heartbeat_without_worker_drains_and_stops_owned_unit(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        h.prepare()
        h.add_unit()
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 600)
        h.state['jcv-ci-run-' + self.root.task + '.service'] = {'LoadState': 'loaded', 'ActiveState': 'active'}
        (h.cgroup / ('system.slice/' + h.unit) / 'cgroup.procs').write_text('')
        holder = os.open(h.lock, os.O_RDONLY)
        self.addCleanup(os.close, holder)
        fcntl.flock(holder, fcntl.LOCK_EX)
        self.later(120)
        self.assertEqual(self.phase(), 'DRAINING')
        self.assertIn(['/usr/bin/systemctl', 'stop', '--no-block', h.unit], h.logged())

    def test_dead_observer_is_reconciled_with_evidence_incomplete(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.intent.write_text(json.dumps({'unit': h.unit, 'cleanupTask': self.root.task}))
        h.intent.chmod(0o600)
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 600)
        report = self.reconcile()  # observer unit is not active and the slot is free
        self.assertIn('DRAINING:observer-lost', report['actions'])
        self.assertEqual(report['cleanups'], [{'task': self.root.task, 'cleanupPassed': True, 'blocked': None}])
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['outcome'], claim['evidenceIncomplete']),
                         ('CLEAN', 'observer-lost', True))
        self.assertFalse(h.task.exists() or h.intent.exists() or (h.units / h.unit).exists())
        [receipt] = (self.root.layout.receipts / self.root.task).glob('reconcile-*.json')
        self.assertTrue(json.loads(receipt.read_text())['evidenceIncomplete'])
        self.assertRefused(self.claim(generation=2), 'claim-busy')  # until the controller releases

    def test_blocked_cleanup_quarantines_and_no_new_claim(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.umount_code = 32
        self.root.force(phase='DRAINING', drainReason='cancel:operator')
        report = self.reconcile()
        self.assertIn('quarantined', report['actions'])
        self.assertEqual(self.phase(), 'DRAINING')
        self.assertTrue(h.fence.exists() and h.task.exists())
        self.assertFalse(self.root.admission()['admit'])
        self.assertTrue(self.root.call('release', seq=2, disposition='terminal', github={'status': 'completed', 'conclusion': 'cancelled', 'completedUtc':
                                                                  ci_fence.utc_now()})['refusal'])
        h.umount_code = 0
        self.reconcile()  # owned cleanup may finish, the quarantine stays until an audit
        self.assertEqual(self.phase(), 'CLEAN')
        self.assertEqual(self.root.state()['quarantine']['reason'], 'reconcile-cleanup-blocked')

    def test_same_boot_reconcile_keeps_a_bare_offline_allocation_but_claims_stay_refused(self):
        h = self.root.host
        h.prepare()  # an operator's offline proof between prepare and run: no journal yet
        report = self.reconcile()
        self.assertEqual(report['cleanups'], [])
        self.assertTrue(h.task.exists())
        self.assertRefused(self.claim(), 'inventory-dirty')
        h.add_unit()
        h.own_intent(h.unit)  # its managed controller then died: the journal names it
        h.save()
        report = self.reconcile()
        self.assertEqual([row['task'] for row in report['cleanups']], [self.root.task])
        self.assertFalse(h.task.exists() or h.intent.exists())
        self.assertTrue(self.claim()['accepted'])

    def test_offline_preparation_never_recovers_a_live_claims_journal(self):
        h = self.root.host
        self.assertTrue(self.claim()['accepted'])
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 600)
        h.intent.write_text(json.dumps({'unit': h.unit, 'cleanupTask': self.root.task}))
        h.intent.chmod(0o600)
        recovered = []
        options = type('Options', (), {'bundle': self.root.bundle, 'task': 'proof-0001-abc', 'mode': 'agent-proof'})()
        with mock.patch.multiple(preparer, LOCK=h.lock, recover_pending=lambda *a: recovered.append(a)), \
                mock.patch.object(preparer, '_prepare') as allocate:
            with self.assertRaises(ci_fence.Refused) as caught:
                preparer.prepare(options)
        self.assertEqual(caught.exception.code, 'claim-busy')
        self.assertEqual(recovered, [])
        allocate.assert_not_called()
        self.assertTrue(h.intent.exists())

    def test_state_lost_with_history_is_quarantined_not_recreated(self):
        self.assertTrue(self.claim()['accepted'])
        self.root.layout.state.unlink()
        self.reconcile()
        state = self.root.state()
        self.assertEqual(state['quarantine']['reason'], 'state-missing-with-history')
        self.assertEqual(state['rootEpoch'], 0)  # no epoch without an audited release
        self.assertFalse(self.root.admission()['admit'])
        answer = self.root.call('claim', rootEpoch=1, **self.root.claim_fields())
        self.assertRefused(answer, 'stale-epoch')
        loose = self.root.pin('var/lib/jcv-ci/heavy/private/audit.json', b'{"audited": true}\n', 0o600)
        self.assertRefused(self.root.call('reconcile', rootEpoch=0, quarantineRelease={'audit': loose}),
                           'audit-invalid')
        audit = self.root.write_audit()
        self.assertEqual(json.loads(Path(audit['path']).read_text())['binding']['rootEpoch'], 0)
        released = self.root.call('reconcile', rootEpoch=0, quarantineRelease={'audit': audit})
        self.assertTrue(released['accepted'], released['refusal'])
        self.assertEqual((self.root.state()['rootEpoch'], self.root.state()['quarantine']), (1, None))

    def test_recreated_lock_inode_in_the_same_boot_is_quarantined(self):
        h = self.root.host
        old = os.open(h.lock, os.O_RDONLY)  # a live holder keeps the old inode referenced
        self.addCleanup(os.close, old)
        h.lock.unlink()
        h.lock.touch()  # what a second tmpfiles --create after a deletion would do
        self.reconcile()
        self.assertEqual(self.root.state()['quarantine']['reason'], 'lock-inode-replaced')
        marker = h.base / 'must-not-run'
        ran = cleanup_tests.controller(h, marker)
        self.assertEqual(ran.returncode, 2)
        self.assertFalse(marker.exists())

    def test_commit_publishes_deny_before_the_state_write(self):
        self.assertTrue(self.root.admission()['admit'])
        real = ci_fence.write_atomic

        def crash(path, data, mode):
            if Path(path) == self.root.layout.state:
                raise OSError('injected crash before the state write')
            return real(path, data, mode)

        with mock.patch.object(ci_fence, 'write_atomic', crash):
            with self.assertRaises(OSError):
                with ci_fence.StateLock(self.root.layout):
                    state = self.root.state()
                    ci_fence.commit(self.root.layout, state, dict(state, quarantine={'reason': 'x'}))
        self.assertFalse(self.root.admission()['admit'])  # fail-closed even though the state is unchanged
        self.assertIsNone(self.root.state()['quarantine'])


@NOT_ROOT
class RebootTests(unittest.TestCase):
    """G3 faithful simulation: /run cleared, new boot id, leftovers enumerated by real CLI children."""

    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        names = mock.patch.multiple(cleanup_tests, TASK=cleanup_tests.TASK, UNIT=cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        self.base = Path(temp.name)
        self.root = Root(self.base)
        for patch in self.root.patches():
            patch.start()
            self.addCleanup(patch.stop)

    def cli(self, *argv):
        spec = self.base / ('child-' + uuid.uuid4().hex + '.json')
        spec.write_text(json.dumps({'base': str(self.base), 'task': self.root.task, 'argv': list(argv)}))
        child = subprocess.run([sys.executable, '-B', __file__, '--child', str(spec)],
                               capture_output=True, text=True, timeout=120)
        return child.returncode, (json.loads(child.stdout) if child.stdout.strip() else None), child.stderr

    def gateway(self, operation, **fields):
        body, path, digest = self.root.request(operation, **fields)
        return self.cli('--operation', operation, '--request', str(path), '--request-sha256', digest)

    def running_claim_on_old_boot(self):
        """A claim RUNNING on OLD_BOOT with its full allocation, persistent intent and a live observer."""
        h = self.root.host
        layout = self.root.layout
        layout.boot_id_path.write_text(OLD_BOOT + '\n')
        with ci_fence.StateLock(layout):
            state = self.root.state()
            ci_fence.commit(layout, state, dict(state, bootId=OLD_BOOT))
        self.root.write_watchdog(bootId=OLD_BOOT)
        code, answer, error = self.gateway('claim', **self.root.claim_fields())
        self.assertEqual(code, 0, (answer, error))
        self.root.force(phase='RUNNING', observerUnit='jcv-ci-run-' + self.root.task + '.service',
                        runDeadline=ci_fence.boottime() + 3600)
        h.prepare()
        h.add_unit()
        h.mount(h.task / 'root')
        h.intent.write_text(json.dumps({'unit': h.unit, 'cleanupTask': self.root.task}))
        h.intent.chmod(0o600)
        h.save()

    def reboot(self):
        """Kernel and tmpfs state vanish; the persistent tree, image and unit file stay."""
        h = self.root.host
        shutil.rmtree(self.base / 'run')
        (self.base / 'run/jcv-heavy').mkdir(parents=True)
        h.lock.touch()  # tmpfiles `f`: a fresh inode on the new boot
        h.mounts = []
        h.state = {}
        h.write_mountinfo()
        shutil.rmtree(h.cgroup)
        h.cgroup.mkdir()
        for backing in h.loops.glob('*/loop/backing_file'):
            backing.unlink()
        h.save()
        self.root.layout.boot_id_path.write_text(REAL_BOOT + '\n')

    def test_reboot_fences_every_entry_until_reconcile_cleans_leftovers(self):
        h = self.root.host
        self.running_claim_on_old_boot()
        old_epoch = self.root.state()['rootEpoch']
        self.reboot()
        # Nothing in /run remains, yet every entry refuses: no state is not a pass.
        marker = h.base / 'ordinary-before-reconcile'
        ordinary = cleanup_tests.controller(h, marker)
        self.assertEqual(ordinary.returncode, 2)
        self.assertIn('"code": "boot-mismatch"', ordinary.stderr)
        self.assertFalse(marker.exists())
        code, answer, _ = self.gateway('claim', bootId=REAL_BOOT, **self.root.claim_fields(generation=2))
        self.assertEqual((code, answer['refusal']['code']), (2, 'boot-mismatch'))
        fd = os.open(h.lock, os.O_RDONLY)
        try:
            with self.assertRaises(ci_fence.Refused) as caught:
                ci_fence.check_entry(self.root.layout, fd)
            self.assertEqual(caught.exception.code, 'boot-mismatch')
        finally:
            os.close(fd)
        self.assertTrue(h.task.exists() and (h.units / h.unit).exists() and h.intent.exists())
        # The timer-driven reconcile is the natural recovery path (real CLI child).
        code, answer, error = self.cli('--operation', 'reconcile', '--trigger', 'boot')
        self.assertEqual(code, 0, (answer, error))
        self.assertIn('boot-changed', answer['result']['actions'])
        self.assertIn('boot-reconciled', answer['result']['actions'])
        self.assertFalse(h.task.exists() or (h.units / h.unit).exists() or h.intent.exists() or h.fence.exists())
        state = self.root.state()
        claim = state['claim']
        self.assertEqual((claim['phase'], claim['outcome'], claim['evidenceIncomplete']),
                         ('CLEAN', 'boot-interrupted', True))
        info = os.stat(h.lock)
        self.assertEqual((state['bootId'], state['bootReconciled'], state['lockIdentity'], state['rootEpoch']),
                         (REAL_BOOT, True, [info.st_dev, info.st_ino], old_epoch + 1))
        receipt = json.loads((self.root.layout.boots / (REAL_BOOT + '.json')).read_text())
        self.assertEqual(receipt['inventory'], {'tasks': [], 'taskUnits': [], 'loops': [], 'mounts': [],
                                                'journals': []})
        [evidence] = (self.root.layout.receipts / self.root.task).glob('reconcile-*.json')
        self.assertTrue(json.loads(evidence.read_text())['evidenceIncomplete'])
        # Still fenced for claims until the controller reconciles GitHub and releases.
        self.root.write_watchdog()
        code, answer, _ = self.gateway('claim', **self.root.claim_fields(generation=2))
        self.assertEqual(answer['refusal']['code'], 'claim-busy')
        self.assertEqual(cleanup_tests.controller(h, marker).returncode, 2)
        code, answer, _ = self.gateway('release', seq=2, disposition='terminal', github={'status': 'completed', 'conclusion': 'cancelled',
                                                                'completedUtc': ci_fence.utc_now()})
        self.assertEqual(code, 0, answer)
        positive = h.base / 'ordinary-after-release'
        self.assertEqual(cleanup_tests.controller(h, positive).returncode, 0)  # positive control
        self.assertTrue(positive.exists())
        code, answer, _ = self.gateway('claim', **self.root.claim_fields(generation=2))
        self.assertEqual(code, 0, answer)

    def test_reboot_finds_a_complete_prepared_allocation_with_no_journal(self):
        """Only enumeration can find it: PREPARED has no intent/fence yet."""
        h = self.root.host
        self.running_claim_on_old_boot()
        h.intent.unlink()
        self.root.force(phase='PREPARED', observerUnit=None, runDeadline=None)
        h.mounts = []
        h.write_mountinfo()
        h.state = {}
        h.save()
        self.reboot()
        self.assertTrue((h.task / 'prepared.json').exists() and (h.units / h.unit).exists())
        self.assertFalse(h.intent.exists() or h.fence.exists())
        code, answer, error = self.cli('--operation', 'reconcile', '--trigger', 'boot')
        self.assertEqual(code, 0, (answer, error))
        self.assertEqual([row['task'] for row in answer['result']['cleanups']], [self.root.task])
        self.assertFalse(h.task.exists() or (h.units / h.unit).exists())
        state = self.root.state()
        self.assertTrue(state['bootReconciled'])
        self.assertEqual((state['claim']['phase'], state['claim']['outcome']), ('CLEAN', 'boot-interrupted'))

    def test_reboot_with_a_blocked_foreign_leftover_and_no_claim_stays_unreconciled(self):
        h = self.root.host
        layout = self.root.layout
        layout.boot_id_path.write_text(OLD_BOOT + '\n')
        with ci_fence.StateLock(layout):
            state = self.root.state()
            ci_fence.commit(layout, state, dict(state, bootId=OLD_BOOT))
        stray = h.tasks / 'proof-0001-abc'
        stray.mkdir(mode=0o700)
        (stray / 'disk.img').write_bytes(b'\0')  # content without an allocation journal: never deleted
        self.reboot()
        code, answer, error = self.cli('--operation', 'reconcile', '--trigger', 'boot')
        self.assertEqual(code, 0, (answer, error))
        state = self.root.state()
        self.assertIsNone(state['claim'])
        self.assertFalse(state['bootReconciled'])
        self.assertEqual(state['quarantine']['reason'], 'reconcile-cleanup-blocked')
        self.assertTrue((stray / 'disk.img').exists())
        self.assertFalse(self.root.admission()['admit'])

    def test_reboot_with_blocked_leftover_never_issues_an_epoch(self):
        h = self.root.host
        self.running_claim_on_old_boot()
        self.reboot()
        (h.task / 'unexpected-writer-output').write_text('x')  # unknown entry: cleanup keeps everything
        code, answer, _ = self.cli('--operation', 'reconcile', '--trigger', 'boot')
        self.assertEqual(code, 0)
        state = self.root.state()
        self.assertFalse(state['bootReconciled'])
        self.assertEqual(state['quarantine']['reason'], 'reconcile-cleanup-blocked')
        self.assertTrue(h.task.exists())
        self.assertFalse(self.root.admission()['admit'])

    def test_prepare_never_recovers_a_foreign_boot_allocation(self):
        h = self.root.host
        self.running_claim_on_old_boot()
        self.reboot()
        recovered = []
        options = type('Options', (), {'bundle': self.root.bundle, 'task': task_of(2)})()
        with mock.patch.multiple(preparer, LOCK=h.lock), \
                mock.patch.object(preparer.ci_fence, 'DEFAULT', self.root.layout), \
                mock.patch.object(preparer, 'recover_pending', lambda *a: recovered.append(a)), \
                mock.patch.object(preparer, '_prepare') as allocate:
            with self.assertRaises(ci_fence.Refused) as caught:
                preparer.prepare(options)
        self.assertEqual(caught.exception.code, 'boot-mismatch')
        self.assertEqual(recovered, [])
        allocate.assert_not_called()


@NOT_ROOT
class PrepareRunBindingTests(unittest.TestCase):
    """The persistent gate inside prepare/run, with the slot fd actually held."""

    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        names = mock.patch.multiple(cleanup_tests, TASK=cleanup_tests.TASK, UNIT=cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        self.root = Root(temp.name)
        for patch in self.root.patches():
            patch.start()
            self.addCleanup(patch.stop)
        answer = self.root.call('claim', **self.root.claim_fields())
        self.assertTrue(answer['accepted'], answer)
        state = self.root.state()
        self.binding = {'keyDigest': state['claim']['keyDigest'], 'rootEpoch': state['rootEpoch'],
                        'bootId': REAL_BOOT}
        self.admission = json.loads(Path(self.root.admission_pin()['path']).read_text())
        self.admission_sha = self.root.admission_pin()['sha256']
        self.fd = os.open(self.root.host.lock, os.O_RDONLY)
        self.addCleanup(os.close, self.fd)
        fcntl.flock(self.fd, fcntl.LOCK_EX)

    def begin(self, **override):
        values = {'task': self.root.task, 'mode': 'ci', 'binding': self.binding, 'admission': self.admission,
                  'admission_sha256': self.admission_sha,
                  'runner_name': self.root.state()['claim']['runnerName'], 'runner_id': 77}
        values.update(override)
        return ci_fence.begin_prepare(self.root.layout, self.fd, **values)

    def test_prepare_binds_exact_claim_and_job(self):
        cases = {
            'other key': {'binding': dict(self.binding, keyDigest='0' * 64)},
            'old epoch': {'binding': dict(self.binding, rootEpoch=0)},
            'other boot': {'binding': dict(self.binding, bootId=OLD_BOOT)},
            'other task': {'task': task_of(2)},
            'admission bytes': {'admission_sha256': 'b' * 64},
            'admission run': {'admission': dict(self.admission, github=dict(self.admission['github'], run_id='1'))},
            'admission check': {'admission': dict(self.admission, checkRunId='1')},
            'runner name': {'runner_name': 'jcv-staging-other'},
            'runner id missing': {'runner_id': None},
            'runner id zero': {'runner_id': 0},
            'runner id as text': {'runner_id': '77'},
            'runner id boolean': {'runner_id': True},
            'no binding': {'binding': None},
            'offline proof during claim': {'mode': 'agent-proof', 'binding': None},
        }
        for label, override in cases.items():
            with self.subTest(label):
                with self.assertRaises(ci_fence.Refused):
                    self.begin(**override)
                self.assertEqual(self.root.state()['claim']['phase'], 'CLAIMED')
        self.assertEqual(self.begin()['phase'], 'PREPARING')
        self.assertEqual(self.root.state()['claim']['runnerId'], 77)  # what a queued release's 404 must name
        with self.assertRaises(ci_fence.Refused):
            self.begin()  # one preparation per claim

    def test_jit_identity_reads_the_runner_name_and_github_runner_id(self):
        settings = preparer.normalize_jit_settings({'AgentId': '22', 'AgentName': 'jcv-staging-1-1-1-1',
                                                    'Ephemeral': 'True', 'PoolId': '1'})
        self.assertEqual(preparer.jit_identity(settings), ('jcv-staging-1-1-1-1', 22))
        self.assertEqual(preparer.jit_identity({'agentid': 9, 'agentname': 'x'}), ('x', 9))
        for value in [None, '', '0', '-1', '01', '1.0', ' 22', True, 0, 2 ** 53, '99999999999999999']:
            with self.subTest(value=value):
                self.assertIsNone(preparer.jit_identity({'AgentId': value, 'AgentName': 'x'})[1])
        self.assertIsNone(preparer.jit_identity({'AgentName': 'x'})[1])

    def test_prepare_refuses_any_task_directory_even_complete(self):
        h = self.root.host
        h.prepare()  # complete, prepared.json included
        with self.assertRaises(ci_fence.Refused) as caught:
            self.begin()
        self.assertEqual(caught.exception.code, 'inventory-dirty')
        shutil.rmtree(h.task)
        (h.units / h.unit).write_text('[Service]\n')
        with self.assertRaises(ci_fence.Refused):
            self.begin()

    def test_prepare_refuses_wrong_lock_inode_and_quarantine(self):
        other = self.root.base / 'other.lock'
        other.touch()
        fd = os.open(other, os.O_RDONLY)
        self.addCleanup(os.close, fd)
        with self.assertRaises(ci_fence.Refused) as caught:
            ci_fence.begin_prepare(self.root.layout, fd, task=self.root.task, mode='ci', binding=self.binding,
                                   admission=self.admission, admission_sha256=self.admission_sha,
                                   runner_name=self.root.state()['claim']['runnerName'], runner_id=77)
        self.assertEqual(caught.exception.code, 'lock-identity')

    def test_fenced_during_prepare_cannot_become_prepared(self):
        self.begin()
        with mock.patch.object(ci_fence, 'boottime', return_value=ci_fence.boottime() + 120):
            recon.reconcile_pass(self.root.layout, 'timer')  # slot held: prepare is alive
        self.assertEqual(self.root.state()['claim']['phase'], 'DRAINING')
        with self.assertRaises(ci_fence.Refused):
            ci_fence.finish_prepare(self.root.layout, task=self.root.task, binding=self.binding,
                                    prepared_sha256='c' * 64)
        self.assertEqual(ci_fence.fail_prepare(self.root.layout, task=self.root.task, binding=self.binding,
                                               created=False, rollback_passed=True), 'CLEAN')

    def test_prepare_wrapper_commits_prepared_or_rolls_back_to_clean(self):
        h = self.root.host

        def allocate(args):
            ci_fence.begin_prepare(self.root.layout, args.slot_fd, task=args.task, mode='ci', binding=args.binding,
                                   admission=self.admission, admission_sha256=self.admission_sha,
                                   runner_name=self.root.state()['claim']['runnerName'], runner_id=77)
            args.fence_phase = 'PREPARING'
            h.task.mkdir(mode=0o700)
            args.created_task = args.task
            (h.task / 'prepared.json').write_text('{}\n')
            return {'task': args.task}

        os.close(self.fd)
        self.fd = os.open(self.root.base / 'unused.lock', os.O_RDONLY | os.O_CREAT, 0o600)
        options = type('Options', (), {'bundle': self.root.bundle, 'task': self.root.task,
                                       'binding': self.binding})()
        with mock.patch.multiple(preparer, LOCK=h.lock, STATE=h.tasks.parent, _prepare=allocate), \
                mock.patch.object(preparer.ci_fence, 'DEFAULT', self.root.layout):
            self.assertEqual(preparer.prepare(options), {'task': self.root.task})
        self.assertEqual(self.root.state()['claim']['phase'], 'PREPARED')

    def test_run_gate_moves_prepared_to_running_for_its_observer_only(self):
        h = self.root.host
        self.root.force(phase='PREPARED')
        h.prepare()
        h.add_unit(active='inactive')
        observer = 'jcv-ci-run-' + self.root.task + '.service'
        with self.assertRaises(ci_fence.Refused):
            ci_fence.begin_run(self.root.layout, self.fd, task=self.root.task, source='ci', binding=self.binding,
                               observer_unit='session-1.scope')
        with self.assertRaises(ci_fence.Refused):
            ci_fence.begin_run(self.root.layout, self.fd, task=self.root.task, source='agent', binding=None,
                               observer_unit=observer)
        (h.tasks / 'ci-1-1-1-9').mkdir()
        with self.assertRaises(ci_fence.Refused) as caught:
            ci_fence.begin_run(self.root.layout, self.fd, task=self.root.task, source='ci', binding=self.binding,
                               observer_unit=observer)
        self.assertEqual(caught.exception.code, 'inventory-dirty')
        (h.tasks / 'ci-1-1-1-9').rmdir()
        claim = ci_fence.begin_run(self.root.layout, self.fd, task=self.root.task, source='ci',
                                   binding=self.binding, observer_unit=observer)
        self.assertEqual((claim['phase'], claim['observerUnit']), ('RUNNING', observer))
        self.assertLessEqual(claim['runDeadline'] - ci_fence.boottime(), 3600 + ci_fence.RUN_SLACK_SECONDS)
        ci_fence.record_terminal(self.root.layout, task=self.root.task, binding=self.binding,
                                 path='/x/terminal.json', digest='d' * 64)
        self.assertEqual(self.root.state()['claim']['phase'], 'TERMINAL')
        self.assertEqual(ci_fence.record_cleanup(self.root.layout, task=self.root.task, binding=self.binding,
                                                 result={'cleanupPassed': False, 'blocked': {'stage': 'unmount'}},
                                                 receipt_sha256='e' * 64), 'DRAINING')
        self.assertEqual(self.root.state()['quarantine']['reason'], 'cleanup-blocked:unmount')


observer = load('run_ci_task_fixture', 'run-ci-task.py')


def replace_text(path, text):
    """Atomic fixture write: the sampler thread reads these files while the test rewrites them, and
    Path.write_text() truncates first, so a read in between sees '' (int('') -> readErrors=1, #1427)."""
    path = Path(path)
    tmp = path.with_name(path.name + '.tmp')
    tmp.write_text(text)
    os.replace(tmp, path)


class ObserverTelemetryTests(unittest.TestCase):
    """The terminal producer samples the task cgroup and task filesystem from outside."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.group = self.base / 'cgroup/system.slice/jcv-heavy-task-x.service'
        self.group.mkdir(parents=True)
        self.root = self.base / 'root'
        self.root.mkdir()
        self.write(memory=100, peak=150, tasks=3)
        for name, value in [('memory.high', '7516192768\n'), ('memory.max', '8589934592\n'), ('pids.max', '512\n'),
                            ('memory.events', 'high 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n'),
                            ('pids.events', 'max 0\n')]:
            (self.group / name).write_text(value)

    def write(self, memory, peak, tasks, put=replace_text):
        put(self.group / 'memory.current', str(memory) + '\n')
        put(self.group / 'memory.peak', str(peak) + '\n')
        put(self.group / 'pids.current', str(tasks) + '\n')

    def hammer(self, put, seconds):
        sampler = observer.Telemetry(self.group, self.root, interval=0.0005)
        sampler.start()
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.write(memory=900, peak=1000, tasks=40, put=put)
        result = sampler.finish()
        return result['readErrors']

    def gated_gap(self, writer, after_read=None):
        """Run the real background sampler while `writer` holds its write at the unpublished window.
        `writer(hold)` must call hold() at that window; hold() blocks until the sampler thread has
        completed one real read of memory.current that STARTED after the window opened, so the
        writer is never released by an earlier read. Order invariant: eligibility is decided before
        the I/O, and a read that began with the window closed can never acknowledge.
        Causality: `self.gate_acks` records, for every actual `observed.set()` call, which sampler read
        was executing it ((seq, eligible) taken from that read's pre-I/O snapshot) and on which thread.
        The recorder wraps Event.set itself, so it does not depend on the condition that guards the call.
        `after_read(seq, eligible)` (optional) runs on the sampler thread after each such real read
        returned and before it is handed back, to place a deterministic stop there.
        The sampler is always stopped and joined, even when `writer` or hold() raises."""
        sampler = observer.Telemetry(self.group, self.root, interval=0.0005)
        window = threading.Event()
        observed = threading.Event()
        original = sampler._read
        self.gate_log = []  # (seq, started_inside_window) of each sampler-thread read of memory.current
        self.gate_acks = []  # one (seq, eligible, thread) per observed.set() call, in call order
        running = threading.local()  # the read this thread is executing: (seq, eligible), None outside one
        real_set = observed.set

        def set_and_record():
            self.gate_acks.append((*(getattr(running, 'read', None) or (None, None)), threading.current_thread()))
            real_set()

        observed.set = set_and_record
        self.gate_sampler, self.gate_window, self.gate_observed = sampler, window, observed

        def read(name):
            counted = name == 'memory.current' and threading.current_thread() is sampler.thread
            eligible = counted and window.is_set()  # snapshot BEFORE the I/O: this read starts in the window
            seq = len(self.gate_log)
            if counted:
                self.gate_log.append((seq, eligible))
            running.read = (seq, eligible) if counted else None
            try:
                value = original(name)
                if counted and after_read is not None:
                    after_read(seq, eligible)
                return value
            finally:
                if eligible:
                    observed.set()
                running.read = None

        sampler._read = read

        def hold():
            window.set()
            self.assertTrue(observed.wait(10), 'the sampler thread never read inside the write window')

        try:
            sampler.start()
            writer(hold)
        finally:
            result = sampler.finish()
        return result

    def test_witness_truncated_window_is_read_as_a_read_error_deterministically(self):
        path = self.group / 'memory.current'

        def truncating(hold):
            with open(path, 'w') as handle:  # truncated, nothing written yet: the #1427 window
                handle.flush()
                hold()
                handle.write('900\n')

        result = self.gated_gap(truncating)
        self.assertGreaterEqual(result['readErrors'], 1)  # the race is real and the observer reports it

    def test_witness_atomic_window_is_never_seen_by_the_sampler_deterministically(self):
        path = self.group / 'memory.current'

        def atomic(hold):
            tmp = path.with_name(path.name + '.tmp')
            tmp.write_text('900\n')
            hold()  # unpublished: the sampler reads the complete old value
            os.replace(tmp, path)

        result = self.gated_gap(atomic)
        self.assertEqual(result['readErrors'], 0)

    def test_witness_read_started_before_the_window_never_acknowledges_the_hold(self):
        path = self.group / 'memory.current'
        stale_done = threading.Event()
        trace = {}

        def after_read(seq, eligible):
            if seq == 0 and not eligible:  # a complete real read of the old file, finished before the window
                stale_done.set()
                self.assertTrue(self.gate_window.wait(10))  # parked until the window opens, then handed back
                trace['observed_when_stale_returned'] = self.gate_observed.is_set()

        def truncating(hold):
            self.assertTrue(stale_done.wait(10))
            with open(path, 'w') as handle:  # window opens only after the stale read completed
                handle.flush()
                hold()
                trace['gate_log_at_release'] = list(self.gate_log)
                handle.write('900\n')

        result = self.gated_gap(truncating, after_read=after_read)
        self.assertFalse(trace['observed_when_stale_returned'])  # the stale return did not release the writer
        log = trace['gate_log_at_release']
        self.assertEqual(log[0], (0, False))  # the stale read began with the window closed: never eligible
        flags = [eligible for _, eligible in log]
        # The window is never closed again, so the log is [not eligible]* then [eligible]+. Several reads may
        # legitimately start inside the window between observed.set() and the writer waking (one sampling pass
        # reads several files, and under load the writer wakes late), so only the FIRST eligible read is
        # constrained: it exists, it is not the stale seq 0, and every read before it was not eligible.
        first = flags.index(True) if True in flags else None
        self.assertIsNotNone(first, 'released without any read that began inside the window')
        self.assertGreater(first, 0)  # released by a LATER read that began in the window, not by the stale one
        self.assertTrue(all(not eligible for eligible in flags[:first]))
        self.assertTrue(all(flags[first:]))  # once the window is open, every later read began inside it
        self.assertGreaterEqual(result['readErrors'], 1)
        # Causality of the FIRST ack: which read actually called observed.set(). The log above only proves a
        # later eligible read exists; a stale seq 0 could still have acked first and been masked by it.
        self.assertTrue(self.gate_acks, 'the writer was released without any observed.set()')
        ack_seq, ack_eligible, ack_thread = self.gate_acks[0]
        self.assertIs(ack_thread, self.gate_sampler.thread)  # acked from the sampler thread
        self.assertIsNotNone(ack_seq)  # ...while executing a counted read of memory.current
        self.assertNotEqual(ack_seq, 0)  # the stale read never acknowledges
        self.assertTrue(ack_eligible)  # the acking read began inside the window
        self.assertEqual(ack_seq, first)  # and it is the first read that began inside the window

    def test_witness_read_started_before_the_window_atomic_side_stays_clean(self):
        path = self.group / 'memory.current'
        stale_done = threading.Event()

        def after_read(seq, eligible):
            if seq == 0 and not eligible:
                stale_done.set()
                self.assertTrue(self.gate_window.wait(10))

        def atomic(hold):
            self.assertTrue(stale_done.wait(10))
            tmp = path.with_name(path.name + '.tmp')
            tmp.write_text('900\n')
            hold()
            os.replace(tmp, path)

        result = self.gated_gap(atomic, after_read=after_read)
        self.assertEqual(result['readErrors'], 0)

    def test_gated_gap_stops_and_joins_the_sampler_when_the_writer_raises(self):
        class Boom(Exception):
            pass

        def failing(hold):
            raise Boom('writer failed before the window')

        with self.assertRaises(Boom):
            self.gated_gap(failing)
        self.assertFalse(self.gate_sampler.thread.is_alive())

    def test_write_default_publishes_atomically_old_value_until_replace_then_new_value(self):
        sampler = observer.Telemetry(self.group, self.root, interval=10)
        seen = []
        real_replace = os.replace

        def replace(src, dst):
            seen.append(('before', Path(dst).name, sampler.sample()))
            real_replace(src, dst)
            seen.append(('after', Path(dst).name, sampler.sample()))

        with mock.patch.object(os, 'replace', replace):
            self.write(memory=900, peak=1000, tasks=40)  # default `put`, as every fixture call uses it
        self.assertEqual([(when, name) for when, name, _ in seen],
                         [(w, n) for n in ('memory.current', 'memory.peak', 'pids.current')
                          for w in ('before', 'after')])  # each file is published by one replace
        before = {name: row for when, name, row in seen if when == 'before'}
        after = {name: row for when, name, row in seen if when == 'after'}
        self.assertEqual((before['memory.current']['memoryBytes'], before['memory.current']['tasks']), (100, 3))
        self.assertEqual(after['memory.current']['memoryBytes'], 900)
        self.assertEqual(before['memory.peak']['memoryPeakBytes'], 150)
        self.assertEqual(after['memory.peak']['memoryPeakBytes'], 1000)
        self.assertEqual(before['pids.current']['tasks'], 3)
        self.assertEqual(after['pids.current']['tasks'], 40)
        for row in (r for _, _, r in seen):
            self.assertIn('memoryBytes', row)  # never a half-written (read-error) row
        self.assertEqual(sampler.errors, 0)
        self.assertEqual(sampler.sample()['memoryBytes'], 900)
        self.assertEqual(sampler.errors, 0)

    def test_witness_atomic_fixture_write_stress_never_reads_a_partial_file(self):
        # extra evidence only: the deterministic witnesses above carry the claim
        self.assertEqual([self.hammer(replace_text, 0.1) for _ in range(50)], [0] * 50)

    def test_samples_peaks_and_an_explicit_terminal_observation(self):
        sampler = observer.Telemetry(self.group, self.root, interval=0.05)
        sampler.start()
        time.sleep(0.2)
        self.write(memory=900, peak=1000, tasks=40)
        time.sleep(0.2)
        shutil.rmtree(self.group)  # the unit stopped: systemd removed its cgroup
        result = sampler.finish()
        self.assertEqual(result['peaks']['memoryBytes'], 1000)
        self.assertEqual(result['peaks']['tasks'], 40)
        self.assertGreater(result['peaks']['diskUsedBytes'], 0)
        terminal = result['terminalObservation']
        self.assertNotIn('memoryBytes', terminal)
        self.assertIn('disk', terminal)
        self.assertGreater(terminal['elapsedSeconds'], result['lastCgroupSampleElapsed'])
        self.assertEqual(result['effectiveLimits']['pids.max'], '512\n')
        self.assertIsNotNone(result['maxGapSeconds'])
        self.assertEqual(result['readErrors'], 0)
        self.assertEqual(result['scope'], 'sampled lower bounds from outside the task; not continuous compliance')

    def test_read_errors_and_dropped_samples_are_reported_not_hidden(self):
        sampler = observer.Telemetry(self.group, self.root, interval=10, limit=2)
        sampler.sample()
        (self.group / 'memory.current').write_text('not a number\n')
        sampler.sample()
        sampler.sample()
        result = sampler.finish()
        self.assertEqual(result['readErrors'], 3)  # two explicit samples and the terminal one
        self.assertEqual(result['droppedSamples'], 2)
        self.assertEqual(len(result['samples']), 2)

    def test_resource_proof_copy_is_the_exact_pinned_bytes(self):
        proof = self.base / 'proof.json'
        proof.write_bytes(b'{"exact": true}\n')
        task = self.base / 'task'
        (task / 'policy').mkdir(parents=True)
        digest = hashlib.sha256(proof.read_bytes()).hexdigest()
        (task / 'policy/admission.json').write_text(json.dumps({'resourceProof': {'path': str(proof),
                                                                                  'sha256': digest}}))
        receipts = self.base / 'receipts'
        receipts.mkdir()
        copied = observer.copy_resource_proof(task, receipts)
        self.assertTrue(copied['copied'])
        self.assertEqual(Path(copied['copy']).read_bytes(), proof.read_bytes())
        proof.write_bytes(b'{"exact": false}\n')
        other = self.base / 'receipts2'
        other.mkdir()
        self.assertEqual(observer.copy_resource_proof(task, other)['copied'], False)
        self.assertEqual(list(other.iterdir()), [])

    def worker_proc(self, comm):
        proc = self.base / 'proc'
        (proc / '4321').mkdir(parents=True, exist_ok=True)
        (proc / '4321/comm').write_text(comm + '\n')
        return proc

    def test_every_sample_scans_the_task_cgroup_for_a_worker_from_outside(self):
        proc = self.worker_proc('Runner.Listener')
        nested = self.group / 'payload'
        nested.mkdir()
        (self.group / 'cgroup.procs').write_text('4321\n')
        (nested / 'cgroup.procs').write_text('')
        sampler = observer.Telemetry(self.group, self.root, interval=10, proc=proc)
        sampler.sample()
        self.assertEqual(sampler.worker, {'processScans': 1, 'samplesWithWorker': 0, 'scanErrors': 0,
                                          'maxScanGapSeconds': None})
        (nested / 'cgroup.procs').write_text('4321\n')
        (proc / '4321/comm').write_text('Runner.Worker\n')  # in a child cgroup of the task
        sampler.sample()
        (self.group / 'cgroup.procs').write_text('99999\n')  # exited while scanning: not an error
        (nested / 'cgroup.procs').write_text('')
        sampler.sample()
        result = sampler.finish()  # its terminal sample scans the (still present) cgroup once more
        self.assertEqual({k: result['worker'][k] for k in ['processScans', 'samplesWithWorker', 'scanErrors']},
                         {'processScans': 4, 'samplesWithWorker': 1, 'scanErrors': 0})
        self.assertIsInstance(result['worker']['maxScanGapSeconds'], float)
        (self.group / 'cgroup.procs').chmod(0o000)  # unreadable while the cgroup exists: an error, not absence
        if not os.access(self.group / 'cgroup.procs', os.R_OK):
            sampler.scan_worker()
            self.assertEqual(sampler.worker['scanErrors'], 1)

    def test_worker_evidence_is_false_only_on_two_complete_clean_observations(self):
        clean = {'worker': {'processScans': 900, 'samplesWithWorker': 0, 'scanErrors': 0, 'maxScanGapSeconds': 0.25}}
        evidence = observer.worker_evidence(clean, [])
        self.assertIs(evidence['workerSeen'], False)
        self.assertEqual((evidence['basis'], evidence['scope']),
                         ('sampled', 'root observation from outside the task; a lower bound, not proof of absence'))
        seen = dict(clean, worker=dict(clean['worker'], samplesWithWorker=1))
        self.assertIs(observer.worker_evidence(seen, [])['workerSeen'], True)
        self.assertIs(observer.worker_evidence(clean, ['Worker_20261011-000000-utc.log'])['workerSeen'], True)
        single = {'worker': {'processScans': 1, 'samplesWithWorker': 0, 'scanErrors': 0, 'maxScanGapSeconds': None}}
        self.assertIs(observer.worker_evidence(single, [])['workerSeen'], False)  # a Listener alive < one interval
        unknown = {'diag unreadable': (clean, None), 'no telemetry': (None, []),
                   'telemetry error': ({'error': 'OSError'}, []),
                   'scan error': ({'worker': dict(clean['worker'], scanErrors=1)}, []),
                   'never scanned': ({'worker': dict(clean['worker'], processScans=0)}, []),
                   'scans without a measured gap': ({'worker': dict(clean['worker'], maxScanGapSeconds=None)}, []),
                   'scan stalled past the limit': ({'worker': dict(clean['worker'],
                                                                  maxScanGapSeconds=observer.WORKER_GAP_LIMIT + 0.01)},
                                                   []),
                   'gap as text': ({'worker': dict(clean['worker'], maxScanGapSeconds='0.2')}, [])}
        for label, (sampled, logs) in unknown.items():
            with self.subTest(label):
                self.assertIsNone(observer.worker_evidence(sampled, logs)['workerSeen'])

    def test_resident_worker_loop_scans_faster_than_resource_samples_and_bounds_its_gap(self):
        proc = self.worker_proc('Runner.Listener')
        (self.group / 'cgroup.procs').write_text('4321\n')
        sampler = observer.Telemetry(self.group, self.root, interval=5, proc=proc)  # resources every 5 s
        sampler.start()
        time.sleep(0.9)
        replace_text(proc / '4321/comm', 'Runner.Worker\n')  # a Worker living ~1 s, between resource samples
        time.sleep(1.0)
        replace_text(proc / '4321/comm', 'Runner.Listener\n')
        time.sleep(0.4)
        shutil.rmtree(self.group)
        result = sampler.finish()
        self.assertEqual(len(result['samples']), 2)  # only the start and terminal resource samples ran
        self.assertGreaterEqual(result['worker']['samplesWithWorker'], 1)  # the fast loop saw it anyway
        self.assertIsInstance(result['worker']['maxScanGapSeconds'], float)  # measured; its bound is load dependent
        self.assertIs(observer.worker_evidence(result, [])['workerSeen'], True)  # a sighting wins over any gap

    def test_worker_logs_are_listed_without_following_links(self):
        runner = self.base / 'task-root/runner'
        runner.mkdir(parents=True)
        self.assertEqual(observer.worker_logs(runner), [])  # the Listener never wrote diagnostics
        (runner / '_diag').mkdir()
        (runner / '_diag/Runner_20261011-000000-utc.log').write_text('listener\n')
        self.assertEqual(observer.worker_logs(runner), [])
        (runner / '_diag/Worker_20261011-000001-utc.log').write_text('worker\n')
        self.assertEqual(observer.worker_logs(runner), ['Worker_20261011-000001-utc.log'])
        elsewhere = self.base / 'elsewhere'
        elsewhere.mkdir()
        shutil.rmtree(runner / '_diag')
        (runner / '_diag').symlink_to(elsewhere)  # a task could swap its diagnostics for a link
        self.assertIsNone(observer.worker_logs(runner))
        linked = self.base / 'task-root/linked-runner'
        linked.symlink_to(runner)
        self.assertIsNone(observer.worker_logs(linked))


@NOT_ROOT
class ObserverReceiptPinTests(unittest.TestCase):
    """The observer's two terminal.json writes, through run-ci-task's own publish, read back by status."""

    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        names = mock.patch.multiple(cleanup_tests, TASK=cleanup_tests.TASK, UNIT=cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Root(temp.name)
        for patch in self.root.patches():
            patch.start()
            self.addCleanup(patch.stop)
        self.assertTrue(self.root.call('claim', **self.root.claim_fields())['accepted'])
        state = self.root.state()
        observer_unit = 'jcv-ci-run-' + self.root.task + '.service'
        self.root.force(phase='RUNNING', observerUnit=observer_unit, runnerId=77,
                        phaseHistory=state['claim']['phaseHistory'] + [{'phase': 'PREPARED'}, {'phase': 'RUNNING'}],
                        runDeadline=ci_fence.boottime() + 600)
        self.binding = {'keyDigest': state['claim']['keyDigest'], 'rootEpoch': state['rootEpoch'], 'bootId': REAL_BOOT}
        self.directory = self.root.layout.receipts / self.root.task
        self.directory.mkdir(mode=0o755)

    def finish(self, spawned_samples=0, logs=()):
        sampled = {'worker': {'processScans': 50, 'samplesWithWorker': spawned_samples, 'scanErrors': 0,
                              'maxScanGapSeconds': 0.3}}
        receipt = {'task': self.root.task, 'bundleSha256': self.root.bundle.name, 'claimBinding': self.binding,
                   'controllerExitCode': 0, 'runnerLifecyclePassed': True, 'updateAttempt': False,
                   'githubJobVerification': 'pending trusted API readback',
                   'workerEvidence': observer.worker_evidence(sampled, list(logs))}
        first = observer.publish(self.root.layout, self.directory, receipt, task=self.root.task, binding=self.binding,
                                 source='ci', stage='terminal')
        self.assertEqual(self.root.state()['claim']['phase'], 'TERMINAL')
        receipt['cleanup'] = {'cleanupPassed': True}
        final = observer.publish(self.root.layout, self.directory, receipt, task=self.root.task, binding=self.binding,
                                 source='ci', stage='cleanup')
        self.assertNotEqual(first, final)  # the same path now holds other bytes
        return first, final

    def test_terminal_pin_follows_the_rewritten_receipt(self):
        first, final = self.finish()
        claim = self.root.state()['claim']
        self.assertEqual((claim['phase'], claim['outcome'], claim['evidenceIncomplete']), ('CLEAN', 'completed', False))
        self.assertEqual(claim['terminal'], {'path': str(self.directory / 'terminal.json'), 'sha256': final,
                                             'preCleanupSha256': first})
        result = self.root.call('status')['result']
        self.assertTrue(result['terminalReceipt']['readable'], result['terminalReceipt'])
        self.assertIs(result['terminalPassed'], True)
        self.assertEqual(result['workerEvidence'], 'no-worker-observed')  # visible before any release attempt
        answer = self.root.call('release', seq=2, disposition='queued-owned-clean',
                                github={'status': 'queued', 'conclusion': None, 'completedUtc': None},
                                runnerAbsent={'runnerName': claim['runnerName'], 'runnerId': 77, 'task': claim['task'],
                                              'httpStatus': 404})
        self.assertTrue(answer['accepted'], answer['refusal'])  # Listener exited with no Worker seen: still queued
        self.assertEqual(answer['result']['workerEvidence'], 'no-worker-observed')

    def test_a_worker_seen_by_the_observer_blocks_the_queued_branch(self):
        for label, kwargs in {'sampled': dict(spawned_samples=1), 'diagnostics': dict(logs=['Worker_1.log'])}.items():
            with self.subTest(label):
                self.finish(**kwargs)
                claim = self.root.state()['claim']
                answer = self.root.call('release', seq=claim['seq'] + 1, disposition='queued-owned-clean',
                                        github={'status': 'queued', 'conclusion': None, 'completedUtc': None},
                                        runnerAbsent={'runnerName': claim['runnerName'], 'runnerId': 77,
                                                      'task': claim['task'], 'httpStatus': 404})
                self.assertEqual(answer['refusal']['code'], 'worker-evidence')
                terminal = self.root.call('release', seq=claim['seq'] + 2, disposition='terminal',
                                          github={'status': 'completed', 'conclusion': 'failure',
                                                  'completedUtc': ci_fence.utc_now()})
                self.assertTrue(terminal['accepted'])  # only GitHub's exact terminal can end it
                [row] = json.loads((self.root.layout.keys / (claim['keyDigest'] + '.json')).read_text())[-1:]
                self.assertEqual(row['workerEvidence'], 'spawned')
                self.setUp()  # a fresh root and RUNNING claim for the next observation


if __name__ == '__main__':
    if sys.argv[1:2] == ['--child']:
        child_main(sys.argv[2])
    unittest.main()

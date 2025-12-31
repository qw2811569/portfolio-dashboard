#!/usr/bin/env python3
"""The real poller against the real root gateway, end to end, on a disposable root.

Real: scripts/staging-ci-queue-consumer.py Controller, Ledger and Remote.call (argv,
stdin packet, response correlation), the transport's own packet_files() locator check,
the gateway CLI main()/handle() with its journal, every ci_fence transition, the sealed
preparer wrapper (prepare()), the observer's publish() and the cleanup on the fixture host.

Fake (native:false): GitHub REST (an in-memory job/runner), the gcloud SSH hop (an
in-process stand-in that keeps the Remote contract and maps the staging '/' onto the
fixture root), systemd/metadata/cgroups (the gateway fixture's FakeHost), the preparer's
16 GiB image allocation, the root observer process itself (its ci_fence/publish/cleanup
calls are the real ones, driven here at the moments the process would make them) and
the dev-side release-watch file read. Nothing here proves a native staging behaviour.
"""

import base64
import contextlib
import copy
import fcntl
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.dont_write_bytecode = True
NATIVE = False  # methodology: static fixture; no staging, no SSH, no GitHub


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


rt = load('gateway_fixture', HERE / 'staging-ci-reconcile.test.py')
q = load('queue_consumer', HERE.parent.parent / 'scripts/staging-ci-queue-consumer.py')
transport = load('queue_root_request', HERE / 'queue-root-request.py')
ci_fence = rt.ci_fence
recon = rt.recon
KEY = rt.KEY
REPOSITORY = 'qw2811569/portfolio-dashboard'
STAGING_PREFIX = '/var/lib/jcv-ci/'  # what the staging transport and gateway see as '/'
RUNNER_ID = 77


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def jit_config(name, runner_id):
    """The generate-jitconfig shape the sealed preparer decodes: three base64 files."""
    settings = {'AgentId': str(runner_id), 'AgentName': name, 'Ephemeral': 'True', 'PoolId': '1',
                'ServerUrl': 'https://pipelines.invalid/'}
    files = {'.runner': json.dumps(settings), '.credentials': '{"scheme":"OAuth"}', '.credentials_rsaparams': '{}'}
    return base64.b64encode(json.dumps({name: base64.b64encode(body.encode()).decode()
                                        for name, body in files.items()}).encode()).decode()


class GitHub:
    """One queued run/job/check and our runner registrations; every call recorded in order."""

    def __init__(self):
        repo = {'id': q.REPOSITORY_ID, 'full_name': REPOSITORY}
        self.caller, self.callee = b'caller-approved\n', b'callee-approved\n'
        self.kind = {'kind': 'verify-local', 'jobKey': 'verify-local', 'apiName': 'verify-local-staging / verify-local',
                     'callee': '.github/workflows/ci-staging-verify-local.yml', 'sha256': sha256(self.callee)}
        self.flow = {'id': 12, 'path': '.github/workflows/ci.yml', 'events': ['pull_request'],
                     'sha256': sha256(self.caller), 'jobs': [self.kind]}
        head, merge = 'a' * 40, 'b' * 40
        self.run = {'id': KEY['runId'], 'run_attempt': KEY['runAttempt'], 'head_sha': head, 'head_branch': 'topic',
                    'path': self.flow['path'], 'workflow_id': 12, 'event': 'pull_request', 'repository': repo,
                    'head_repository': repo,
                    'referenced_workflows': [{'path': REPOSITORY + '/' + self.kind['callee'] + '@' + merge,
                                              'sha': merge, 'ref': 'refs/pull/5/merge'}]}
        unique = 'jcv-ci-{}-{}-verify-local'.format(KEY['runId'], KEY['runAttempt'])
        self.job = {'id': KEY['jobId'], 'run_id': KEY['runId'], 'status': 'queued', 'conclusion': None,
                    'completed_at': None, 'runner_id': None, 'runner_name': None, 'name': self.kind['apiName'],
                    'labels': ['jcv-staging-ci', unique],
                    'check_run_url': 'https://api.github.com/repos/{}/check-runs/{}'.format(REPOSITORY,
                                                                                         KEY['checkRunId'])}
        self.pr = {'number': 5, 'state': 'open', 'head': {'sha': head, 'repo': repo},
                   'base': {'sha': 'c' * 40, 'repo': repo}}
        self.runners = {}
        self.calls = []
        self.remaining = None

    def source(self, path, sha):
        self.calls.append(('source', path))
        return self.callee if path == self.kind['callee'] else self.caller

    def pages(self, path, key=None, role='discovery', absolute=False):
        self.calls.append(('pages', path))
        if path.startswith('commits/'):
            return [copy.deepcopy(self.pr)]
        if path == 'actions/runners':
            return copy.deepcopy(list(self.runners.values()))
        return [copy.deepcopy(self.job)]

    def get(self, path, role='discovery'):
        self.calls.append(('get', path))
        if path == '':
            return {'id': q.REPOSITORY_ID, 'permissions': {'admin': True}, 'created_at': '2026-10-01T00:00:00Z'}
        if path.startswith('pulls/'):
            return copy.deepcopy(self.pr)
        if path.startswith('actions/jobs/'):
            return copy.deepcopy(self.job)
        if path.startswith('actions/runs/'):
            return copy.deepcopy(self.run)
        if path.startswith('check-runs/'):
            return {'id': KEY['checkRunId'], 'head_sha': self.run['head_sha'], 'status': 'queued', 'app': {'id': 15368}}
        raise AssertionError(path)

    def request(self, path, method='GET', body=None, role='discovery', reserved=False):
        self.calls.append((method, path))
        if path.endswith('/actions/runners/generate-jitconfig'):
            self.runners[RUNNER_ID] = {'id': RUNNER_ID, 'name': body['name'], 'busy': False,
                                       'runner_group_id': body['runner_group_id'],
                                       'labels': [{'name': 'self-hosted', 'type': 'read-only'}] +
                                                 [{'name': x, 'type': 'custom'} for x in body['labels']]}
            return {'runner': {'id': RUNNER_ID, 'name': body['name']},
                    'encoded_jit_config': jit_config(body['name'], RUNNER_ID)}, {}
        runner = int(path.rsplit('/', 1)[1])
        if method == 'DELETE':
            self.runners.pop(runner, None)
            return None, {}
        return copy.deepcopy(self.runners.get(runner)), {}


class Staging:
    """The disposable staging root behind the real Remote: SSH stand-in, transport check, gateway main()."""

    def __init__(self, test, base):
        self.test = test
        self.root = rt.Root(base)
        self.host = self.root.host
        self.executed = []  # (operation, opId, accepted, refusal code, replayed)
        self.events = []  # shared with GitHub: one order across both sides
        self.lose = set()  # operations whose response is lost after the gateway journaled it
        self.allocations = []
        self.read_pinned = recon.read_pinned
        self.load_sealed = recon.load_sealed

    def translate(self, path):
        text = str(path)
        return self.root.base / text.lstrip('/') if text.startswith(STAGING_PREFIX) else Path(text)

    @contextlib.contextmanager
    def gateway(self):
        """Root's fixture world for one gateway invocation (euid 0, FakeHost, fixture layout)."""
        with contextlib.ExitStack() as stack:
            for patch in self.root.patches():
                stack.enter_context(patch)

            def read_pinned(pin, limit, layout):
                return self.read_pinned(dict(pin, path=str(self.translate(pin['path']))), limit, layout)

            def load_sealed(bundle, name):
                module = self.load_sealed(bundle, name)
                if name == 'prepare-ci-task.py':
                    stack.enter_context(mock.patch.multiple(module, LOCK=self.host.lock, STATE=self.root.layout.jcv,
                                                            _prepare=lambda args: self.allocate(module, args)))
                return module

            stack.enter_context(mock.patch.multiple(recon, read_pinned=read_pinned, load_sealed=load_sealed))
            yield

    def allocate(self, preparer, args):
        """Stands in for the 16 GiB image/mount/unit allocation; the gate calls stay real."""
        approved = preparer.checked_blob(self.translate(args.admission), args.admission_sha256)
        files = json.loads(base64.b64decode(preparer.checked_blob(self.translate(args.jit), args.jit_sha256).strip(),
                                            validate=True))
        settings = preparer.normalize_jit_settings(json.loads(base64.b64decode(files['.runner'], validate=True)))
        runner_name, runner_id = preparer.jit_identity(settings)
        if ci_fence.begin_prepare(ci_fence.DEFAULT, args.slot_fd, task=args.task, mode=args.mode,
                                  binding=args.binding, admission=json.loads(approved),
                                  admission_sha256=args.admission_sha256, runner_name=runner_name,
                                  runner_id=runner_id) is not None:
            args.fence_phase = 'PREPARING'
        self.host.prepare()
        args.created_task = args.task
        self.host.add_unit(active='inactive')
        prepared = {'task': args.task, 'unit': self.host.unit, 'imageBytes': 16 * 1024 ** 3,
                    'approvalSha256': args.admission_sha256}
        (self.host.task / 'prepared.json').write_text(json.dumps(prepared) + '\n')
        self.host.save()
        self.allocations.append(args.task)
        return prepared

    def ssh(self, argv, body, timeout, heartbeat=None):
        """`gcloud compute ssh ... sudo -n python3 -B <bundle>/queue-root-request.py` on the fixture root."""
        command = next(x for x in argv if isinstance(x, str) and 'queue-root-request.py --operation ' in x)
        words = command.split()
        operation, digest = words[words.index('--operation') + 1], words[words.index('--packet-sha256') + 1]
        bundle = Path(next(x for x in words if x.endswith('/queue-root-request.py'))).parent
        assert bundle == Path('/opt/jcv-ci/artifacts') / self.root.bundle.name, bundle
        assert digest == sha256(body), 'packet bytes differ from the command digest'
        assert all(b'PRIVATE' not in str(x).encode() and 'encoded_jit' not in str(x) for x in argv)
        directory, request, files = transport.packet_files(transport.decode(body), operation)  # real locators
        self.events.append(('root', operation, request['opId']))
        local = self.translate(directory)
        local.parent.mkdir(mode=0o700, exist_ok=True)
        local.mkdir(mode=0o700, exist_ok=True)
        raw = json.dumps(request, sort_keys=True, separators=(',', ':')).encode() + b'\n'
        for name, data in [*files.items(), ('request.json', raw)]:
            path = local / name
            if path.exists():
                assert path.read_bytes() == data, 'transport bytes differ for a reused opId'
            else:
                path.write_bytes(data)
                path.chmod(0o600)
        output = io.StringIO()
        hangup = signal.getsignal(signal.SIGHUP)
        try:
            with self.gateway(), contextlib.redirect_stdout(output):
                code = recon.main(['--operation', operation, '--request', str(local / 'request.json'),
                                   '--request-sha256', sha256(raw)])
        finally:
            signal.signal(signal.SIGHUP, hangup)
        reply = json.loads(output.getvalue())
        if not isinstance(reply, dict) or reply.get('operation') != operation or reply.get('opId') != request['opId'] \
                or reply.get('requestSha256') != sha256(raw) or type(reply.get('accepted')) is not bool:
            return subprocess.CompletedProcess(argv, 3, json.dumps({'transportRefused': 'ValueError'}).encode(), b'')
        refusal = (reply.get('refusal') or {}).get('code')
        assert code == (0 if reply['accepted'] else 2), (code, reply)
        self.executed.append((operation, request['opId'], reply['accepted'], refusal, reply.get('replayed')))
        if operation in self.lose:
            self.lose.discard(operation)
            raise subprocess.TimeoutExpired(argv, timeout)  # journaled at root, lost on the way back
        return subprocess.CompletedProcess(argv, 3 if refusal == 'op-conflict' else code, json.dumps(reply).encode(),
                                           b'')

    def call(self, operation, **fields):
        """A root-local request (an operator on staging), through the same real handle()."""
        with self.gateway():
            return self.root.call(operation, **fields)

    def journal(self, operation):
        rows = []
        for intent in self.root.layout.ops.glob('*.intent.json'):
            body = json.loads(intent.read_text())
            if body['operation'] == operation:
                rows.append((body['opId'], intent.with_name(body['opId'] + '.result.json').exists()))
        return rows

    # -- the root observer (jcv-ci-run-<task>), at the moments the real process acts

    def start_observer(self):
        [launch] = [x for x in self.host.logged() if x[0] == '/usr/bin/systemd-run']
        unit = launch[1].split('=', 1)[1]
        task = launch[launch.index('--task') + 1]
        binding = {'keyDigest': launch[launch.index('--claim-key-digest') + 1],
                   'rootEpoch': int(launch[launch.index('--root-epoch') + 1]),
                   'bootId': launch[launch.index('--boot-id') + 1]}
        fd = os.open(self.host.lock, os.O_RDONLY)
        fcntl.flock(fd, fcntl.LOCK_EX)
        with self.gateway():
            ci_fence.begin_run(ci_fence.DEFAULT, fd, task=task, source='ci', binding=binding, observer_unit=unit)
        self.host.add_unit(active='active')  # the Listener runs in the task unit's cgroup
        self.host.save()
        return {'fd': fd, 'task': task, 'binding': binding, 'unit': unit}

    def finish_observer(self, observer, worker_samples):
        task, binding = observer['task'], observer['binding']
        state = self.host.state[self.host.unit]
        if state['ControlGroup']:
            shutil.rmtree(self.host.cgroup / state['ControlGroup'].lstrip('/'), ignore_errors=True)
        state.update(ActiveState='inactive', ControlGroup='')  # the task unit exited (or was stopped)
        self.host.save()
        directory = self.root.layout.receipts / task
        directory.mkdir(mode=0o755, exist_ok=True)
        sampled = {'worker': {'processScans': 40, 'samplesWithWorker': worker_samples, 'scanErrors': 0,
                              'maxScanGapSeconds': 0.3}}
        receipt = {'task': task, 'bundleSha256': self.root.bundle.name, 'claimBinding': binding,
                   'controllerExitCode': 0, 'runnerLifecyclePassed': True, 'updateAttempt': False,
                   'githubJobVerification': 'pending trusted API readback',
                   'workerEvidence': rt.observer.worker_evidence(sampled, [])}
        with self.gateway():
            rt.observer.publish(ci_fence.DEFAULT, directory, receipt, task=task, binding=binding, source='ci',
                                stage='terminal')
            receipt['cleanup'] = rt.cleanup.cleanup_task(task, held_lock_fd=observer['fd'])
            rt.observer.publish(ci_fence.DEFAULT, directory, receipt, task=task, binding=binding, source='ci',
                                stage='cleanup')
        self.host.state[observer['unit']].update(ActiveState='inactive')
        self.host.save()
        os.close(observer['fd'])
        return receipt


@unittest.skipIf(os.geteuid() == 0, 'fixture tests never run as root')
class PollerAgainstRealGateway(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o022))
        names = mock.patch.multiple(rt.cleanup_tests, TASK=rt.cleanup_tests.TASK, UNIT=rt.cleanup_tests.UNIT)
        names.start()
        self.addCleanup(names.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.staging = Staging(self, temp.name)
        self.github = GitHub()
        self.staging.events = self.github.calls
        root = self.staging.root
        state = root.state()
        self.policy = {'schemaVersion': 1, 'repositoryId': q.REPOSITORY_ID, 'repository': REPOSITORY,
                       'mode': 'claims', 'workflows': [self.github.flow], 'runnerGroupId': 1,
                       'resourceProof': root.policy['resourceProof'], 'account': 'joyce.lee@cctech-support.com',
                       'runnerVersion': '2.338.0', 'release': {'path': '/var/lib/jcv-ci/release-status.json'},
                       'remote': {'name': rt.IDENTITY['instanceName'], 'project': rt.IDENTITY['projectId'],
                                  'instanceId': rt.IDENTITY['instanceId'], 'bundleSha256': root.bundle.name,
                                  'bootId': state['bootId'], 'epoch': state['rootEpoch'],
                                  'rootReceipt': root.policy['rootReceipt'], 'fullReceipt': root.policy['fullReceipt']}}
        q.remote_identity(self.policy)  # the pins the real consumer would accept
        self.out = io.StringIO()
        for patch in [mock.patch.object(q, 'run_io', self.staging.ssh), mock.patch('sys.stdout', self.out),
                      mock.patch.object(q, 'release_fresh', return_value={})]:  # dev-side release-watch read
            patch.start()
            self.addCleanup(patch.stop)
        self.ledger = q.Ledger(Path(temp.name) / 'ledger')
        self.addCleanup(self.ledger.close)
        self.controller = q.Controller(self.policy, self.ledger, self.github, q.Remote(self.policy, self.ledger))

    # -- helpers

    def row(self):
        rows = self.ledger.active()
        return rows[0] if rows else None

    def done(self):
        return json.loads(self.ledger.db.execute("SELECT payload FROM claims WHERE state='DONE'").fetchone()[0])

    def tick(self):
        try:
            self.controller.tick()
        except q.BudgetPause as pause:
            return type(pause).__name__
        return None

    def root_claim(self):
        claim = self.staging.root.state()['claim']
        return None if claim is None else claim['phase']

    def incidents(self):
        return [json.loads(x)['reason'] for x in self.out.getvalue().splitlines() if '"incident"' in x]

    def registered_and_running(self):
        """claim -> renew -> JIT POST -> prepare (ack lost) -> lookup -> run -> observer RUNNING."""
        claim = self.ledger.claim(q.candidate(self.github, self.policy, self.github.run, self.github.job,
                                              self.github.flow, self.github.kind))
        self.controller.register(claim, admitted=True)
        self.assertEqual((self.row()['state'], self.root_claim()), ('REGISTERED', 'CLAIMED'))
        self.staging.lose = {'prepare'}
        self.assertEqual(self.tick(), 'RootPending')  # unknown outcome: the intent stays pending
        self.assertIn('prepare', self.row()['payload']['pendingRoot'])
        self.assertEqual(self.root_claim(), 'PREPARED')  # root did it; the controller does not know yet
        self.assertIsNone(self.tick())  # lookup resolves it from the journal, then run
        self.assertEqual(self.staging.allocations, [self.staging.root.task])  # never prepared twice
        self.assertEqual(self.staging.journal('prepare'), [(self.row()['payload']['rootAcks']['prepare']['opId'],
                                                            True)])
        self.assertIs(self.row()['payload']['rootAcks']['prepare']['accepted'], True)
        self.assertEqual(self.staging.root.state()['claim']['runnerId'], RUNNER_ID)  # from the exact JIT
        self.assertIsNotNone(self.row()['payload']['listenerStartedAt'])
        self.assertTrue(self.row()['payload'].get('jitErased'))
        observer = self.staging.start_observer()
        self.assertEqual(self.root_claim(), 'RUNNING')
        return observer

    # -- terminal success

    def test_success_needs_github_root_terminal_cleanup_and_runner_404_through_real_root(self):
        observer = self.registered_and_running()
        self.github.job.update(status='in_progress', runner_id=RUNNER_ID, runner_name=self.row()['payload']['runnerName'])
        self.assertIsNone(self.tick())
        self.assertEqual(self.row()['state'], 'RUNNING')
        self.github.job.update(status='completed', conclusion='success', completed_at=q.timestamp())
        self.github.runners.pop(RUNNER_ID)  # an ephemeral runner leaves after its one job
        receipt = self.staging.finish_observer(observer, worker_samples=3)
        self.assertIs(receipt['cleanup']['cleanupPassed'], True)
        claim = self.staging.root.state()['claim']
        self.assertEqual((claim['phase'], claim['outcome'], claim['drainReason'], claim['evidenceIncomplete']),
                         ('CLEAN', 'completed', None, False))
        self.staging.lose = {'release'}
        self.assertEqual(self.tick(), 'RootPending')
        self.assertIsNone(self.root_claim())  # released at root, ack lost
        self.assertIsNone(self.tick())  # resolved from the journal, never re-sent
        self.assertIsNone(self.row())
        done = self.done()
        self.assertEqual((done['success'], done['retryable'], done['githubConclusion']), (True, False, 'success'))
        [release] = self.staging.journal('release')
        self.assertEqual([x for x in self.staging.executed if x[0] == 'release'], [('release', release[0], True,
                                                                                    None, False)])
        [row] = json.loads(next(self.staging.root.layout.keys.glob('*.json')).read_text())
        self.assertEqual((row['disposition'], row['github']['conclusion'], row['workerEvidence']),
                         ('terminal', 'success', 'spawned'))
        answer = self.staging.call('claim', **self.staging.root.claim_fields(2))
        self.assertEqual(answer['refusal']['code'], 'retry-limit')  # success is final at root too
        executed = [x[0] for x in self.staging.executed if x[0] not in ('status', 'renew')]
        self.assertEqual(executed, ['claim', 'prepare', 'run', 'release'])  # each write reached root exactly once

    # -- queued, a Worker seen: root refuses, capacity is held until an audited archive (RQ-13)

    def refused_queued_release(self):
        observer = self.registered_and_running()
        payload = self.row()['payload']
        self.ledger.transition(self.row()['key'], {self.row()['state']}, self.row()['state'],
                               listenerStartedAt=q.timestamp(q.utcnow() - q.timedelta(minutes=10)))
        with mock.patch.object(q, 'CONFIRM_SECONDS', 0):
            self.assertIsNone(self.tick())  # idle listener, job still queued: first sighting only
            self.assertEqual(self.row()['state'], 'PREPARING')
            self.assertIsNone(self.tick())  # confirmed: bounded timeout, root cancel
        self.assertEqual(self.row()['state'], 'DRAINING')
        claim = self.staging.root.state()['claim']
        self.assertEqual((claim['phase'], claim['drainReason']), ('DRAINING', 'cancel:timeout'))
        self.assertIn(['/usr/bin/systemctl', 'stop', '--no-block', self.staging.host.unit], self.staging.host.logged())
        self.staging.finish_observer(observer, worker_samples=1)  # some Worker ran in our task
        self.assertEqual((self.root_claim(), self.staging.root.state()['claim']['outcome']), ('CLEAN', 'cancel:timeout'))
        calls = len(self.github.calls)
        self.assertEqual(self.tick(), 'BudgetPause')  # RootRefused, applied
        row = self.row()
        self.assertEqual((row['state'], row['payload']['reason'], row['payload']['rootRefusal']),
                         ('QUARANTINED', 'root-release-refused', 'worker-evidence'))
        self.assertEqual(self.root_claim(), 'CLEAN')  # the dead end: root still holds the slot
        release = [x for x in self.staging.executed if x[0] == 'release']
        self.assertEqual([x[2:4] for x in release], [(False, 'worker-evidence')])
        self.assertIsNone(self.tick())
        self.assertEqual((self.row()['state'], self.root_claim()), ('QUARANTINED', 'CLEAN'))
        busy = self.staging.call('claim', **self.staging.root.claim_fields(2))
        self.assertEqual(busy['refusal']['code'], 'claim-busy')
        self.assertEqual(payload['runnerId'], RUNNER_ID)
        return self.github.calls[calls:]

    def test_queued_release_with_a_worker_seen_is_refused_then_archived_only_by_a_bound_root_audit(self):
        self.refused_queued_release()
        status = self.staging.call('status')['result']['audit']
        self.assertEqual((status['blockers'], status['binding']['claim']['workerEvidence']), ([], 'spawned'))
        # Arbitrary protected bytes are refused at root, and change nothing.
        loose = self.staging.root.pin('var/lib/jcv-ci/heavy/private/audits/loose.json', b'{"passed": true}\n', 0o600)
        refused = self.staging.call('reconcile', quarantineRelease={'audit': loose})
        self.assertEqual(refused['refusal']['code'], 'audit-invalid')
        self.refused_reconcile = refused
        self.assertEqual(self.root_claim(), 'CLEAN')
        highest = self.staging.root.state()['highestControllerGeneration']
        pin = self.staging.root.write_audit(binding=status['binding'])
        archived = self.staging.call('reconcile', controllerGeneration=highest, quarantineRelease={'audit': pin})
        self.assertTrue(archived['accepted'], archived['refusal'])
        result = archived['result']['auditedRelease']
        self.assertEqual((result['archivedClaim']['key'], result['archivedClaim']['disposition'],
                          result['archivedClaim']['outcome'], result['archivedClaim']['success']),
                         (KEY, 'audited', 'cancel:timeout', False))
        self.assertIsNone(self.root_claim())
        # What the controller can verify through its own Remote: the journaled root receipt names its key.
        looked = self.controller.status(self.row(), lookup=archived['opId'])['result']['lookup']['result']
        self.assertEqual((looked['operation'], looked['accepted'], looked['opId']), ('reconcile', True, archived['opId']))
        record = looked['result']['auditedRelease']['archivedClaim']
        self.assertEqual((record['key'], record['claimGeneration'], record['disposition'], record['retryable']),
                         (q.claim_key(self.row()['payload']), self.row()['generation'], 'audited', False))
        self.staging.root.write_watchdog()  # the resident root watchdog keeps its sample fresh
        self.assertIsNone(self.tick())  # the controller adopts the new epoch, and stays quarantined
        self.assertEqual(self.row()['state'], 'QUARANTINED')
        self.assertEqual(self.ledger.meta('observedRoot')['epoch'], result['rootEpoch'])
        self.assertIn('root-epoch-refreshed', self.incidents())
        again = self.staging.call('claim', **self.staging.root.claim_fields(2))
        self.assertEqual(again['refusal']['code'], 'retry-limit')  # an audited archive is final for this key
        self.archived = archived

    def local_audit(self, path, root_release):
        row = self.row()
        payload = row['payload']
        event = self.ledger.db.execute("SELECT max(id) FROM events WHERE claim_key=? AND state='QUARANTINED'",
                                       (row['key'],)).fetchone()[0]
        audit = {'schemaVersion': 1, 'purpose': q.AUDIT_PURPOSE, 'claimKey': row['key'], 'reason': payload['reason'],
                 'runnerName': payload['runnerName'], 'quarantineEventId': event,
                 'ledgerPayloadSha256': sha256(q.canonical(payload)), 'rootRelease': root_release,
                 'reviewer': 'staging-reviewer', 'approvedUtc': q.timestamp()}
        path.write_text(json.dumps(audit))
        return sha256(path.read_bytes())

    def plain_protected(self):
        """The dev-side audit is a root-protected file on the host; the fixture user reads it plainly."""
        def read(path, expected=None, owner=0, limit=0):
            body = Path(path).read_bytes()
            if expected is not None and sha256(body) != expected:
                raise q.Refused('protected bytes differ')
            return body
        return mock.patch.object(q, 'protected_file', read)

    def test_controller_audit_is_refused_while_root_still_holds_the_claim(self):
        """Before the root archive, a local audit cannot clear the claim nor loop it back to release."""
        self.refused_queued_release()
        path = Path(self.ledger.directory.parent) / 'audit.json'
        self.staging.root.write_watchdog()
        releases = [x for x in self.staging.executed if x[0] == 'release']
        with self.plain_protected():
            for receipt in [None, {'opId': '9' * 32}]:
                with self.subTest(receipt=receipt), \
                        self.assertRaisesRegex(q.Refused, '^root claim must be archived before local audit$'):
                    self.controller.audited_release(path, self.local_audit(path, receipt))
        self.assertEqual((self.row()['state'], self.root_claim()), ('QUARANTINED', 'CLEAN'))
        self.assertIsNone(self.tick())
        self.assertEqual([x for x in self.staging.executed if x[0] == 'release'], releases)  # never re-sent

    def test_controller_records_the_root_archive_by_its_reconcile_receipt(self):
        """Protocol P (root-audit-protocol.md): after the accepted root archive of this exact claim, the
        controller's audit names that reconcile opId; the controller checks the journaled result
        archived its own key and records DONE, never success, never retryable."""
        self.test_queued_release_with_a_worker_seen_is_refused_then_archived_only_by_a_bound_root_audit()
        path = Path(self.ledger.directory.parent) / 'audit.json'
        plain = self.staging.call('reconcile', controllerGeneration=self.staging.root.state()['highestControllerGeneration'])
        self.assertTrue(plain['accepted'], plain['refusal'])  # a real reconcile that archived nothing
        self.staging.root.write_watchdog()
        self.assertIsNone(self.tick())
        with self.plain_protected():
            for label, receipt, refusal in [
                    ('no receipt', None, 'root audited release receipt required'),
                    ('a refused audit', {'opId': self.refused_reconcile['opId']}, 'root audited release receipt not found'),
                    ('a reconcile without an archive', {'opId': plain['opId']}, 'root audited release effect missing'),
                    ('an unknown opId', {'opId': '9' * 32}, 'root audited release receipt not found')]:
                with self.subTest(label), self.assertRaisesRegex(q.Refused, '^' + refusal + '$'):
                    self.controller.audited_release(path, self.local_audit(path, receipt))
                self.assertEqual(self.row()['state'], 'QUARANTINED')
            self.controller.audited_release(path, self.local_audit(path, {'opId': self.archived['opId']}))
        self.assertIsNone(self.row())
        done = self.done()
        self.assertEqual((done['success'], done['retryable'], done['auditedRelease']['sha256']),
                         (False, False, sha256(path.read_bytes())))
        released = self.archived['result']['auditedRelease']
        self.assertEqual(done['auditedRelease']['rootRelease'], {
            'opId': self.archived['opId'], 'auditSha256': released['auditSha256'],
            'bindingSha256': released['bindingSha256'], 'rootEpoch': released['rootEpoch']})
        with self.assertRaises(q.Refused):  # the controller never retries an audited key either
            self.ledger.claim(q.candidate(self.github, self.policy, self.github.run, self.github.job,
                                          self.github.flow, self.github.kind))

    def test_queued_release_reads_the_job_only_after_its_runner_returned_404(self):
        """Protocol G.1 (root-repair-protocol.md): the job read that justifies 'queued' follows our
        runner's exact 404, so a Worker assigned in between is read as in_progress, never released."""
        calls = self.refused_queued_release()  # GitHub calls and root operations, in one order
        release = next(i for i, call in enumerate(calls) if call[:2] == ('root', 'release'))
        endpoint = 'repos/{}/actions/runners/{}'.format(REPOSITORY, RUNNER_ID)
        runner = [i for i, call in enumerate(calls[:release]) if call in (('DELETE', endpoint), ('GET', endpoint))]
        jobs = [i for i, call in enumerate(calls[:release]) if call == ('get', 'actions/jobs/' + str(KEY['jobId']))]
        self.assertEqual([calls[i][0] for i in runner][-2:], ['DELETE', 'GET'])  # deleted, then read back 404
        self.assertTrue(jobs)
        self.assertLess(max(runner), max(jobs))  # the job read the release relies on follows that 404


if __name__ == '__main__':
    unittest.main()

#!/usr/bin/env python3
"""Sealed root gateway and reconciler for the staging CI queue consumer.

The development poller reaches staging root only through this fixed argv:
  staging-ci-reconcile.py --operation OP --request ABS_PATH --request-sha256 SHA
where the request is a root-owned JSON file with an exact per-operation schema.
No shell, no workflow-provided strings, no GitHub or cloud credentials here.
systemd calls `--operation reconcile --trigger timer|boot|watchdog` with no
request: it only reads root's own persistent state and host inventory.

Every mutating operation journals a permanent intent before it changes state,
and every state change is a ci_fence CAS under the persistent state lock.
See .tmp/p1-1307/evidence/queue-consumer-build/root-protocol.md and the
queue-consumer-resume root-repair/root-audit protocols; native systemd/metadata
behaviour here is unverified.
"""

import argparse
import importlib.util
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
from types import SimpleNamespace
import urllib.request
from datetime import datetime, timedelta, timezone
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_fence  # noqa: E402
from ci_fence import Refused  # noqa: E402

OPERATIONS = ('status', 'claim', 'renew', 'prepare', 'run', 'cancel', 'release', 'reconcile')
REQUEST_LIMIT = 16384
OP_ID = re.compile('[0-9a-f]{32}')
UTC = re.compile(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z')
LABEL = re.compile('[a-z0-9-]{1,80}')
CANCEL_REASONS = {'github-cancelled', 'superseded', 'controller-abort', 'timeout', 'wrong-assignment',
                  'operator', 'jit-post-unknown'}
CONCLUSIONS = {'success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', 'stale'}
BASE = {'schemaVersion', 'operation', 'opId', 'issuedUtc'}
COMMON = BASE | {'bootId', 'rootEpoch', 'controllerGeneration', 'seq', 'key'}
SCHEMAS = {
    'status': (BASE, {'key', 'lookupOpId'}),
    'claim': (COMMON | {'task', 'runnerName', 'labels', 'claimGeneration', 'maxRunSeconds', 'pins'}, set()),
    'renew': (COMMON, set()),
    'prepare': (COMMON | {'jit', 'admission'}, set()),
    'run': (COMMON, set()),
    'cancel': (COMMON | {'reason', 'quarantine'}, set()),
    'release': (COMMON | {'github', 'disposition'}, {'runnerAbsent'}),
    'reconcile': (BASE | {'bootId', 'rootEpoch', 'controllerGeneration'}, {'quarantineRelease'}),
}
PIN_KEYS = {'projectId', 'instanceId', 'instanceName', 'bundleSha256', 'admissionSha256',
            'resourceProof', 'rootReceipt', 'fullReceipt'}
POLICY_KEYS = {'schemaVersion', 'enabled', 'repositoryId', 'projectId', 'instanceId', 'instanceName',
               'bundleSha256', 'resourceProof', 'rootReceipt', 'fullReceipt', 'maxRunSeconds'}
# Refusals a controller may retry later with a new opId; every other code is definitive.
RETRYABLE = {'slot-busy', 'watchdog-not-ready', 'release-status', 'state-busy', 'boot-unreconciled', 'claim-busy',
             'inventory-dirty'}
# A queued (never terminal) job may release its CLEAN claim only after one of these endings,
# with root-owned Worker observation plus the controller's 404-before-queued read.
# no-worker-observed is not proof of historical absence; native API consistency remains a gate.
QUEUED_RELEASE_REASONS = {'cancel:wrong-assignment', 'cancel:timeout', 'cancel:controller-abort', 'cancel:superseded',
                          'heartbeat-lost', 'prepare-lost', 'deadline', 'boot'}
QUEUED_RELEASE_OUTCOMES = {'prepare-failed', 'completed'}  # endings without a drain reason
QUEUED_EVIDENCE = {'never-listener', 'no-worker-observed'}
# A human-reviewed, root-written audit (never a transport inbox file) that names one exact
# root state; status publishes the binding it must copy. See root-audit-protocol.md.
AUDIT_PURPOSE = 'staging-ci-root-audited-release'
AUDIT_KEYS = {'schemaVersion', 'purpose', 'binding', 'bindingSha256', 'reviewer', 'approvedUtc'}
AUDIT_NAME = re.compile(r'[A-Za-z0-9_.-]{1,96}\.json')
REVIEWER = re.compile(r'[A-Za-z0-9_.@-][A-Za-z0-9_.@ -]{0,62}[A-Za-z0-9_.@-]|[A-Za-z0-9_.@-]')
AUDIT_FUTURE_SECONDS = 300
AUDIT_CLAIM_FIELDS = ['key', 'keyDigest', 'task', 'claimGeneration', 'controllerGeneration', 'bootId', 'rootEpoch',
                      'phase', 'runnerName', 'runnerId', 'outcome', 'drainReason', 'evidenceIncomplete', 'cleanup',
                      'terminal', 'lastOpId']
PROC = Path('/proc')  # the gateway writer's own process table (never a task's)
WATCHDOG_MAX_AGE = 15
WATCHDOG_STALE = 30
HEALTHY_STREAK = 3
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'}
ACTIVE = {'active', 'activating', 'deactivating', 'reloading'}


def execute(argv, timeout=30):
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=ENV,
                          stdin=subprocess.DEVNULL)


def native_identity():
    """GCE metadata read back on this host; no proxy, short timeout."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    identity = {}
    for key, endpoint in [('instanceName', 'instance/name'), ('instanceId', 'instance/id'),
                          ('projectId', 'project/project-id')]:
        request = urllib.request.Request('http://169.254.169.254/computeMetadata/v1/' + endpoint,
                                         headers={'Metadata-Flavor': 'Google'})
        with opener.open(request, timeout=3) as response:
            identity[key] = response.read(256).decode()
    return identity


def bundle_root():
    return Path(__file__).resolve().parent


def layout():
    return ci_fence.DEFAULT


_SEALED = {}


def load_sealed(bundle, name):
    """A helper from the content-addressed bundle, after its manifest hash matched."""
    key = (str(bundle), name)
    if key in _SEALED:
        return _SEALED[key]
    body = (bundle / 'manifest.json').read_bytes()
    if ci_fence.sha256(body) != bundle.name:
        raise Refused('pins', 'bundle manifest address mismatch')
    manifest = json.loads(body)
    data = (bundle / name).read_bytes()
    if ci_fence.sha256(data) != manifest['files'][name]['sha256']:
        raise Refused('pins', 'sealed helper drift: ' + name)
    spec = importlib.util.spec_from_file_location(name.replace('-', '_').removesuffix('.py'), bundle / name)
    module = importlib.util.module_from_spec(spec)
    module.__dict__['__file__'] = str(bundle / name)
    exec(compile(data, str(bundle / name), 'exec'), module.__dict__)
    _SEALED[key] = module
    return module


def sealed_self(fence_layout):
    """This gateway must itself run from a content-addressed bundle."""
    bundle = bundle_root()
    body = (bundle / 'manifest.json').read_bytes()
    if ci_fence.sha256(body) != bundle.name or bundle.parent != fence_layout.artifacts:
        raise Refused('pins', 'gateway is not running from a sealed bundle')
    manifest = json.loads(body)
    for name, row in manifest['files'].items():
        if '/' in name or ci_fence.sha256((bundle / name).read_bytes()) != row['sha256']:
            raise Refused('pins', 'bundle drift: ' + name)
    return bundle


# ---------------------------------------------------------------- requests

def _pin(value):
    return isinstance(value, dict) and set(value) == {'path', 'sha256'} and isinstance(value['path'], str) and \
        value['path'].startswith('/') and isinstance(value['sha256'], str) and ci_fence.HEX64.fullmatch(value['sha256'])


def validate_request(request, operation):
    if not isinstance(request, dict):
        raise Refused('request-invalid', 'request is not an object')
    required, optional = SCHEMAS[operation]
    if not required <= set(request) <= required | optional:
        raise Refused('request-invalid', 'fields differ from the {} schema'.format(operation))
    if type(request['schemaVersion']) is not int or request['schemaVersion'] != 1 or \
            request['operation'] != operation or not isinstance(request['opId'], str) or \
            not OP_ID.fullmatch(request['opId']) or not isinstance(request['issuedUtc'], str) or \
            not UTC.fullmatch(request['issuedUtc']):
        raise Refused('request-invalid', 'common fields')
    if 'bootId' in request and (not isinstance(request['bootId'], str) or not ci_fence.BOOT.fullmatch(request['bootId'])):
        raise Refused('request-invalid', 'bootId')
    # Epoch 0 exists only before the first reconciled boot or after state loss; only the
    # audited reconcile request may name it (to release that quarantine).
    for name, minimum in [('rootEpoch', 0 if operation == 'reconcile' else 1), ('controllerGeneration', 1),
                          ('seq', 1)]:
        if name in request and not ci_fence._integer(request[name], minimum):
            raise Refused('request-invalid', name)
    if 'key' in request and not ci_fence.valid_key(request['key']):
        raise Refused('request-invalid', 'key')
    if operation == 'status' and 'lookupOpId' in request and \
            (not isinstance(request['lookupOpId'], str) or not OP_ID.fullmatch(request['lookupOpId'])):
        raise Refused('request-invalid', 'lookupOpId')
    if operation == 'claim':
        pins = request['pins']
        if not isinstance(request['task'], str) or not ci_fence.TASK.fullmatch(request['task']) or \
                not isinstance(request['runnerName'], str) or not isinstance(request['labels'], list) or \
                not ci_fence._integer(request['claimGeneration'], 1) or \
                not ci_fence._integer(request['maxRunSeconds'], 60) or request['maxRunSeconds'] > ci_fence.MAX_RUN_SECONDS or \
                not isinstance(pins, dict) or set(pins) != PIN_KEYS or \
                not all(_pin(pins[name]) for name in ['resourceProof', 'rootReceipt', 'fullReceipt']) or \
                not all(isinstance(pins[name], str) and pins[name] for name in ['projectId', 'instanceId', 'instanceName']) or \
                not all(isinstance(pins[name], str) and ci_fence.HEX64.fullmatch(pins[name])
                        for name in ['bundleSha256', 'admissionSha256']):
            raise Refused('request-invalid', 'claim fields')
    if operation == 'prepare' and not (_pin(request['jit']) and _pin(request['admission'])):
        raise Refused('request-invalid', 'prepare file pins')
    if operation == 'cancel' and (request['reason'] not in CANCEL_REASONS or type(request['quarantine']) is not bool):
        raise Refused('request-invalid', 'cancel fields')
    if operation == 'release':
        github = request['github']
        if not isinstance(github, dict) or set(github) != {'status', 'conclusion', 'completedUtc'} or \
                request['disposition'] not in ('terminal', 'queued-owned-clean'):
            raise Refused('request-invalid', 'release fields')
        if request['disposition'] == 'terminal':
            if github['status'] != 'completed' or github['conclusion'] not in CONCLUSIONS or \
                    not isinstance(github['completedUtc'], str) or not UTC.fullmatch(github['completedUtc']) or \
                    'runnerAbsent' in request:
                raise Refused('request-invalid', 'terminal release needs an exact completed conclusion')
        else:
            absent = request.get('runnerAbsent')
            if github != {'status': 'queued', 'conclusion': None, 'completedUtc': None} or \
                    not isinstance(absent, dict) or set(absent) != {'runnerName', 'runnerId', 'task', 'httpStatus'} or \
                    type(absent['httpStatus']) is not int or absent['httpStatus'] != 404 or \
                    not isinstance(absent['runnerName'], str) or not isinstance(absent['task'], str) or \
                    absent['runnerId'] is not None and not ci_fence._integer(absent['runnerId'], 1):
                raise Refused('request-invalid', 'queued release needs the factual queued job and runner 404')
    if operation == 'reconcile' and 'quarantineRelease' in request:
        release = request['quarantineRelease']
        if not isinstance(release, dict) or set(release) != {'audit'} or not _pin(release['audit']):
            raise Refused('request-invalid', 'quarantineRelease')
    return request


def read_pinned(pin, limit, fence_layout):
    path = Path(pin['path'])
    ci_fence.check_ancestors(path, fence_layout)
    data = ci_fence.read_protected(path, limit, fence_layout)
    if ci_fence.sha256(data) != pin['sha256']:
        raise Refused('pins', 'pinned file bytes differ: ' + path.name)
    return data


def load_request(path, digest, operation, fence_layout):
    if not isinstance(digest, str) or not ci_fence.HEX64.fullmatch(digest):
        raise Refused('request-sha', 'request SHA-256 required')
    path = Path(path)
    if not path.is_absolute():
        raise Refused('request-invalid', 'request path must be absolute')
    try:
        data = read_pinned({'path': str(path), 'sha256': digest}, REQUEST_LIMIT, fence_layout)
    except Refused as error:
        raise Refused('request-sha' if error.code == 'pins' else 'request-invalid', error.detail) from None
    try:
        request = ci_fence.decode(data)
    except ValueError as error:
        raise Refused('request-invalid', str(error)) from None
    return validate_request(request, operation)


# ---------------------------------------------------------------- journal

def journal_paths(fence_layout, op_id):
    return fence_layout.ops / (op_id + '.intent.json'), fence_layout.ops / (op_id + '.result.json')


def process_start(pid):
    """Start time (clock ticks since boot) of a live pid, or None when it does not exist."""
    try:
        data = (PROC / str(pid) / 'stat').read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return None
    fields = data[data.rindex(b')') + 2:].split()
    return int(fields[19])  # field 22 of proc_pid_stat(5); fields here start at field 3


def writer_identity(fence_layout):
    pid = os.getpid()
    return {'pid': pid, 'startTime': process_start(pid), 'bootId': ci_fence.current_boot(fence_layout)}


def writer_alive(writer, boot):
    """True while the journaling gateway may still run; False only on positive evidence it is gone."""
    if not isinstance(writer, dict) or set(writer) != {'pid', 'startTime', 'bootId'} or \
            not ci_fence._integer(writer['pid'], 1) or not ci_fence._integer(writer['startTime']) or \
            not isinstance(writer['bootId'], str):
        return None  # no recorded writer: unknown, never assumed gone
    if writer['bootId'] != boot:
        return False  # a reboot ended every process of that boot
    return process_start(writer['pid']) == writer['startTime']


def begin_journal(fence_layout, request, digest):
    """Permanent intent before any mutation; a repeated opId returns its recorded result."""
    intent, result = journal_paths(fence_layout, request['opId'])
    if os.path.lexists(result):
        stored, _ = ci_fence.read_json(result, 1 << 20, fence_layout)
        if stored.get('requestSha256') != digest:
            raise Refused('op-conflict', 'opId reused with different request bytes')
        return dict(stored, replayed=True)
    if os.path.lexists(intent):
        stored, _ = ci_fence.read_json(intent, 1 << 16, fence_layout)
        if stored.get('requestSha256') != digest:
            raise Refused('op-conflict', 'opId reused with different request bytes')
        alive = writer_alive(stored.get('writer'), ci_fence.current_boot(fence_layout))
        raise Refused('op-conflict', 'earlier attempt outcome unknown (writer alive: {}); query status lookupOpId'
                      .format({True: 'yes', False: 'no', None: 'unknown'}[alive]))
    ci_fence.write_once(intent, ci_fence.canonical({
        'opId': request['opId'], 'operation': request['operation'], 'requestSha256': digest,
        'utc': ci_fence.utc_now(), 'boottime': ci_fence.boottime(),
        'bootId': ci_fence.current_boot(fence_layout), 'writer': writer_identity(fence_layout)}))
    return None


def finish_journal(fence_layout, response):
    _, result = journal_paths(fence_layout, response['opId'])
    ci_fence.write_once(result, ci_fence.canonical(response))


# ---------------------------------------------------------------- views

def claim_view(claim, now):
    if claim is None:
        return None
    return {name: claim[name] for name in ['keyDigest', 'key', 'task', 'phase', 'claimGeneration',
                                           'controllerGeneration', 'seq', 'outcome', 'evidenceIncomplete',
                                           'drainReason', 'terminal', 'cleanup', 'observerUnit', 'runnerName',
                                           'runnerId', 'workerObserved']} | {
        'leaseRemainingSeconds': round(claim['leaseDeadline'] - now, 3),
        'runRemainingSeconds': None if claim['runDeadline'] is None else round(claim['runDeadline'] - now, 3)}


def state_view(state):
    if state is None:
        return None
    return {'revision': state['revision'], 'rootEpoch': state['rootEpoch'], 'bootId': state['bootId'],
            'bootReconciled': state['bootReconciled'], 'quarantine': state['quarantine'],
            'highestControllerGeneration': state['highestControllerGeneration'],
            'claim': claim_view(state['claim'], ci_fence.boottime())}


def response(operation, op_id, digest, accepted, state=None, refusal=None, result=None, replayed=False):
    try:
        boot = ci_fence.current_boot(layout())
    except (OSError, Refused):
        boot = None
    return {'schemaVersion': 1, 'operation': operation, 'opId': op_id, 'requestSha256': digest,
            'accepted': accepted, 'replayed': replayed, 'refusal': refusal, 'rootUtc': ci_fence.utc_now(),
            'bootId': boot, 'state': state_view(state), 'result': result or {}}


# ---------------------------------------------------------------- observation helpers

def unit_active(unit):
    shown = execute(['/usr/bin/systemctl', 'show', unit, '--property=ActiveState,LoadState'], 10)
    fields = dict(x.split('=', 1) for x in shown.stdout.splitlines() if '=' in x)
    if shown.returncode or 'ActiveState' not in fields:
        return None
    return fields['ActiveState'] in ACTIVE


def worker_assigned(fence_layout, task):
    """True/False from the task cgroup's processes; None when it cannot be read."""
    shown = execute(['/usr/bin/systemctl', 'show', 'jcv-heavy-task-' + task + '.service',
                     '--property=ControlGroup'], 10)
    group = dict(x.split('=', 1) for x in shown.stdout.splitlines() if '=' in x).get('ControlGroup', '')
    if shown.returncode or not group.startswith('/') or '..' in Path(group).parts:
        return None
    root = fence_layout.cgroup / group.lstrip('/')
    try:
        directories = [root, *[path for path in root.rglob('*') if path.is_dir()]]
        for directory in directories:
            for pid in (directory / 'cgroup.procs').read_text().split():
                try:
                    if (fence_layout.proc / pid / 'comm').read_text().strip().startswith('Runner.Worker'):
                        return True
                except FileNotFoundError:
                    continue  # exited while scanning
    except OSError:
        return None
    return False


def unit_quiet(fence_layout, unit):
    """True only when systemd shows the unit stopped and no cgroup of it holds a process.

    Both the reported ControlGroup and the conventional system.slice path are read, since
    systemd hides the path of an inactive unit; None when either cannot be read.
    """
    shown = execute(['/usr/bin/systemctl', 'show', unit, '--property=ActiveState,ControlGroup'], 10)
    fields = dict(x.split('=', 1) for x in shown.stdout.splitlines() if '=' in x)
    if shown.returncode or 'ActiveState' not in fields:
        return None
    if fields['ActiveState'] in ACTIVE:
        return False
    if fields['ActiveState'] not in ('inactive', 'failed'):
        return None
    groups = {'/system.slice/' + unit}
    if fields.get('ControlGroup'):
        groups.add(fields['ControlGroup'])
    for group in sorted(groups):
        if not group.startswith('/') or '..' in Path(group).parts:
            return None
        try:
            text = (fence_layout.cgroup / group.lstrip('/') / 'cgroup.events').read_text()
        except FileNotFoundError:
            continue  # systemd removed the cgroup after its last process left
        except OSError:
            return None
        populated = dict(x.split(None, 1) for x in text.splitlines() if x.strip()).get('populated')
        if populated != '0':
            return None if populated != '1' else False
    return True


def watchdog_sample(fence_layout):
    try:
        sample, _ = ci_fence.read_json(fence_layout.watchdog, 1 << 20, fence_layout)
        return sample if isinstance(sample, dict) else None
    except (FileNotFoundError, Refused):
        return None


def observe(fence_layout, claim, slot_free, boot):
    observed = {'slotFree': slot_free}
    if claim['phase'] in ('RUNNING', 'FENCED_RUNNING', 'TERMINAL'):
        observed['observerActive'] = unit_active('jcv-ci-run-' + claim['task'] + '.service')
    if claim['phase'] == 'RUNNING':
        observed['workerAssigned'] = worker_assigned(fence_layout, claim['task'])
    sample = watchdog_sample(fence_layout)
    if claim['phase'] in ('RUNNING', 'FENCED_RUNNING') and (
            sample is None or sample.get('bootId') != boot or not isinstance(sample.get('boottime'), (int, float)) or
            ci_fence.boottime() - sample['boottime'] > WATCHDOG_STALE):
        observed['guardBreach'] = 'watchdog-stale'  # A dead guard is a failed probe: fail closed.
    return observed


def cleaner():
    return load_sealed(bundle_root(), 'cleanup-ci-task.py')


def stop_owned(task):
    """Stop only the allocation's identity-checked unit; never any other unit."""
    try:
        return cleaner().stop_owned_unit(task)
    except Exception as error:  # Recorded; reconcile retries, the fence stays.
        return {'stopped': False, 'error': type(error).__name__}


def trigger_reconcile():
    return execute(['/usr/bin/systemctl', 'start', '--no-block', 'jcv-ci-reconcile.service'], 10).returncode == 0


def try_slot(fence_layout):
    """The slot lock without waiting, or None when held / absent."""
    import fcntl
    try:
        fd = os.open(fence_layout.lock, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except FileNotFoundError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return fd
    except BlockingIOError:
        os.close(fd)
        return None


# ---------------------------------------------------------------- shared checks

def entry(fence_layout, request, *, reconciled=True):
    state = ci_fence.load_state(fence_layout)
    if state is None:
        raise Refused('fence-state-missing')
    boot = ci_fence.current_boot(fence_layout)
    if request['bootId'] != boot or state['bootId'] != boot:
        raise Refused('boot-mismatch')
    if reconciled and not state['bootReconciled']:
        raise Refused('boot-unreconciled')
    if request['rootEpoch'] != state['rootEpoch']:
        raise Refused('stale-epoch')
    if request['controllerGeneration'] < state['highestControllerGeneration']:
        raise Refused('generation-stale')
    return state, boot


def claimed(state, request, phases=None, own_generation=False):
    claim = state['claim']
    if claim is None:
        raise Refused('claim-missing')
    if claim['keyDigest'] != ci_fence.key_digest(request['key']):
        raise Refused('key-mismatch')
    if own_generation and request['controllerGeneration'] != claim['controllerGeneration']:
        raise Refused('generation-stale', 'only the claiming controller may continue it')
    if request['seq'] <= claim['seq']:
        raise Refused('seq-stale')
    if phases is not None and claim['phase'] not in phases:
        raise Refused('phase', claim['phase'])
    return claim


def raise_generation(state, request):
    return dict(state, highestControllerGeneration=max(state['highestControllerGeneration'],
                                                       request['controllerGeneration']))


def load_policy(fence_layout):
    try:
        policy, _ = ci_fence.read_json(fence_layout.gateway_policy, 1 << 16, fence_layout)
    except FileNotFoundError:
        raise Refused('disabled', 'gateway policy is not installed') from None
    if not isinstance(policy, dict) or set(policy) != POLICY_KEYS or policy.get('schemaVersion') != 1 or \
            policy.get('enabled') is not True or type(policy.get('repositoryId')) is not int or \
            not all(_pin(policy.get(name)) for name in ['resourceProof', 'rootReceipt', 'fullReceipt']) or \
            not isinstance(policy.get('bundleSha256'), str) or not ci_fence.HEX64.fullmatch(policy['bundleSha256']) or \
            not ci_fence._integer(policy.get('maxRunSeconds'), 60) or policy['maxRunSeconds'] > ci_fence.MAX_RUN_SECONDS:
        raise Refused('disabled', 'gateway policy is disabled or incomplete')
    return policy


def key_history(fence_layout, digest):
    path = fence_layout.keys / (digest + '.json')
    try:
        history, _ = ci_fence.read_json(path, 1 << 20, fence_layout)
    except FileNotFoundError:
        return []
    if not isinstance(history, list):
        raise Refused('fence-state', 'key history schema')
    return history


def release_ready(fence_layout, bundle):
    """Same freshness rule prepare uses: pinned version, allowed, observed within two hours."""
    try:
        release, _ = ci_fence.read_json(fence_layout.release_status, 1 << 16, fence_layout, private=False)
        checked = datetime.strptime(release['checkedUtc'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        version = json.loads((bundle / 'runner-version.json').read_text())['version']
    except (FileNotFoundError, KeyError, TypeError, ValueError):
        raise Refused('release-status', 'release observation missing or unreadable') from None
    age = datetime.now(timezone.utc) - checked
    if release.get('allowed') is not True or release.get('latest') != 'v' + version or \
            age < timedelta(0) or age > timedelta(hours=2):
        raise Refused('release-status', 'runner release observation is stale or blocked')


def watchdog_ready(fence_layout, boot, bundle_sha):
    sample = watchdog_sample(fence_layout)
    if sample is None or sample.get('bootId') != boot or sample.get('ready') is not True or \
            sample.get('breach') is not None or sample.get('bundleSha256') != bundle_sha or \
            not isinstance(sample.get('healthyStreak'), int) or sample['healthyStreak'] < HEALTHY_STREAK or \
            not isinstance(sample.get('boottime'), (int, float)) or \
            not 0 <= ci_fence.boottime() - sample['boottime'] <= WATCHDOG_MAX_AGE:
        raise Refused('watchdog-not-ready', 'no fresh healthy root watchdog sample')
    return {'p2': sample.get('p2'), 'p4': sample.get('p4'), 'host': sample.get('host'),
            'sampleUtc': sample.get('utc')}


# ---------------------------------------------------------------- operations

def policy_identity(fence_layout):
    """The pinned host/bundle from root's gateway policy, readable even while disabled; None if absent."""
    try:
        policy, _ = ci_fence.read_json(fence_layout.gateway_policy, 1 << 16, fence_layout)
    except (FileNotFoundError, Refused):
        return None, None
    if not isinstance(policy, dict):
        return None, None
    identity = {name: policy.get(name) for name in ['projectId', 'instanceId', 'instanceName']}
    if not all(isinstance(value, str) and value for value in identity.values()):
        identity = None
    bundle = policy.get('bundleSha256') if isinstance(policy.get('bundleSha256'), str) else None
    return identity, bundle


def load_state_digest(fence_layout):
    """The validated state and the SHA-256 of exactly the bytes it was read from."""
    try:
        state, digest = ci_fence.read_json(fence_layout.state, 1 << 20, fence_layout)
    except FileNotFoundError:
        return None, None
    return ci_fence.validate_state(state), digest


def audit_directory(fence_layout):
    """Root's private audit directory: the transport only ever writes under private/inbox."""
    return fence_layout.private / 'audits'


def audit_binding(fence_layout, state, state_sha):
    """The exact root state a human audit approves, derived only from root's own records."""
    claim = state['claim']
    view = None
    if claim is not None:
        view = {name: claim[name] for name in AUDIT_CLAIM_FIELDS}
        view['workerEvidence'] = worker_evidence(fence_layout, claim)
    return {'bootId': state['bootId'], 'rootEpoch': state['rootEpoch'], 'revision': state['revision'],
            'stateSha256': state_sha, 'quarantine': state['quarantine'], 'claim': view,
            'effect': {'clearQuarantine': state['quarantine'] is not None, 'archiveClaim': claim is not None}}


def pending_writers(fence_layout, boot, own_op=None):
    """Journalled intents without a result whose gateway may still run (alive) or is unknown."""
    found = []
    for intent_path in sorted(fence_layout.ops.glob('*.intent.json')):
        op_id = intent_path.name[:-len('.intent.json')]
        if op_id == own_op or not OP_ID.fullmatch(op_id) or \
                os.path.lexists(intent_path.with_name(op_id + '.result.json')):
            continue
        try:
            intent, _ = ci_fence.read_json(intent_path, 1 << 16, fence_layout)
        except Refused:
            intent = None
        alive = writer_alive(intent.get('writer') if isinstance(intent, dict) else None, boot)
        if alive is not False:
            found.append(('writer-unknown:' if alive is None else 'writer-alive:') + op_id)
    return found


def audit_blockers(fence_layout, state, boot, own_op=None):
    """Independent live reasons an audited release must not apply now; empty means it may."""
    blockers = []
    claim = state['claim']
    if state['quarantine'] is None and claim is None:
        blockers.append('nothing-to-release')
    if state['bootId'] != boot or not state['bootReconciled']:
        blockers.append('boot-unreconciled')
    if claim is not None:
        if claim['phase'] != 'CLEAN':
            blockers.append('claim-live:' + claim['phase'])
        if not isinstance(claim['cleanup'], dict) or claim['cleanup'].get('cleanupPassed') is not True:
            blockers.append('cleanup-not-passed')
        if os.path.lexists(fence_layout.tasks / claim['task']):
            blockers.append('task-present')
        for unit in ['jcv-heavy-task-' + claim['task'] + '.service', 'jcv-ci-run-' + claim['task'] + '.service']:
            quiet = unit_quiet(fence_layout, unit)
            if quiet is not True:
                blockers.append(('unit-unknown:' if quiet is None else 'unit-live:') + unit)
    if not ci_fence.inventory_clean(ci_fence.inventory(fence_layout)):
        blockers.append('inventory-dirty')
    return blockers + pending_writers(fence_layout, boot, own_op)


def op_status(fence_layout, request):
    state, state_sha = load_state_digest(fence_layout)
    slot = try_slot(fence_layout)
    if slot is not None:
        os.close(slot)
    boot = ci_fence.current_boot(fence_layout)
    result = {'slotBusy': slot is None, 'inventory': ci_fence.inventory(fence_layout),
              'watchdog': watchdog_sample(fence_layout)}
    if 'lookupOpId' in request:
        intent, stored = journal_paths(fence_layout, request['lookupOpId'])
        result['lookup'] = {'intent': os.path.lexists(intent), 'result': None, 'writerAlive': None}
        if os.path.lexists(stored):
            result['lookup']['result'] = ci_fence.read_json(stored, 1 << 20, fence_layout)[0]
        elif result['lookup']['intent']:
            written, _ = ci_fence.read_json(intent, 1 << 16, fence_layout)
            result['lookup']['writerAlive'] = writer_alive(written.get('writer'), boot)
    if 'key' in request and state and state['claim'] and state['claim']['keyDigest'] != ci_fence.key_digest(request['key']):
        result['keyMatchesClaim'] = False
    result['inventoryClean'] = ci_fence.inventory_clean(result['inventory'])
    try:
        result['identity'] = native_identity()
    except (OSError, ValueError) as error:
        result['identity'] = None
        result['identityError'] = type(error).__name__
    try:
        bundle = sealed_self(fence_layout)
        result['bundleSha256'] = bundle.name
    except (OSError, ValueError, KeyError, Refused) as error:
        bundle = None
        result['bundleSha256'] = None
        result['bundleError'] = getattr(error, 'code', type(error).__name__)
    try:
        watchdog_ready(fence_layout, boot, bundle.name if bundle else None)
        result['watchdogReady'] = True
    except Refused:
        result['watchdogReady'] = False
    pinned, pinned_bundle = policy_identity(fence_layout)
    # Root-derived booleans next to their raw inputs; a controller refreshes its observed
    # boot/epoch only when every one of them holds (see root-repair protocol D).
    result['host'] = {'identity': result['identity'], 'policyIdentity': pinned,
                      'identityMatchesPolicy': pinned is not None and result['identity'] == pinned,
                      'bundleSha256': result['bundleSha256'], 'policyBundleSha256': pinned_bundle,
                      'bundleMatchesPolicy': pinned_bundle is not None and result['bundleSha256'] == pinned_bundle,
                      'bootId': boot, 'stateBootId': state['bootId'] if state else None,
                      'rootEpoch': state['rootEpoch'] if state else None,
                      'bootReconciled': bool(state and state['bootId'] == boot and state['bootReconciled']),
                      'quarantine': state['quarantine'] if state else None,
                      'inventoryClean': result['inventoryClean'], 'watchdogReady': result['watchdogReady']}
    result['terminalPassed'] = False
    # Root's own Worker verdict for the current claim: what a queued release would be judged on.
    result['workerEvidence'] = worker_evidence(fence_layout, state['claim']) if state and state['claim'] else None
    if state and state['claim'] and state['claim']['terminal'] is not None:
        result['terminalReceipt'] = terminal_view(fence_layout, state['claim'])
        result['terminalPassed'] = result['terminalReceipt'].get('terminalPassed') is True
    # What an operator copies into a root-written audit; the gateway re-derives and compares it.
    result['audit'] = None
    if state is not None:
        binding = audit_binding(fence_layout, state, state_sha)
        result['audit'] = {'purpose': AUDIT_PURPOSE, 'directory': str(audit_directory(fence_layout)),
                           'binding': binding, 'bindingSha256': ci_fence.sha256(ci_fence.canonical(binding)),
                           'blockers': audit_blockers(fence_layout, state, boot) + (['slot-busy'] if slot is None
                                                                                    else [])}
    return state, result, []


def terminal_view(fence_layout, claim):
    """The observer's task-external terminal receipt, read back and matched to the exact claim.

    Root never infers GitHub success: terminalPassed only covers the root lifecycle
    (controller exit, no update attempt, stable runtime, cleanup) of this exact claim,
    read from the bytes root pinned when it recorded that cleanup.
    """
    try:
        receipt = ci_fence.decode(read_pinned(claim['terminal'], 16 * 1024 ** 2, fence_layout))
        if not isinstance(receipt, dict):
            raise ValueError('terminal receipt is not an object')
    except (OSError, ValueError, Refused) as error:
        return {'locator': claim['terminal'], 'readable': False, 'terminalPassed': False,
                'error': getattr(error, 'code', type(error).__name__)}
    binding = receipt.get('claimBinding') if isinstance(receipt.get('claimBinding'), dict) else {}
    cleanup = receipt.get('cleanup') if isinstance(receipt.get('cleanup'), dict) else {}
    evidence = receipt.get('workerEvidence') if isinstance(receipt.get('workerEvidence'), dict) else None
    matches = receipt.get('task') == claim['task'] and binding.get('keyDigest') == claim['keyDigest'] and \
        binding.get('bootId') == claim['bootId'] and binding.get('rootEpoch') == claim['rootEpoch'] and \
        receipt.get('bundleSha256') == claim['pins']['bundleSha256']
    recorded = claim['cleanup'] if isinstance(claim['cleanup'], dict) else {}
    cleanup_matches = recorded.get('receiptSha256') == claim['terminal']['sha256']
    exit_code = receipt.get('controllerExitCode')
    return {'locator': claim['terminal'], 'readable': True, 'matchesClaim': matches,
            'cleanupReceiptMatches': cleanup_matches,
            'controllerExitCode': exit_code if type(exit_code) is int else None,
            'runnerLifecyclePassed': receipt.get('runnerLifecyclePassed') is True,
            'cleanupPassed': cleanup.get('cleanupPassed') is True,
            'workerEvidence': evidence,
            'terminalPassed': matches and cleanup_matches and type(exit_code) is int and exit_code == 0 and
            receipt.get('runnerLifecyclePassed') is True and receipt.get('updateAttempt') is False and
            cleanup.get('cleanupPassed') is True,
            'githubJobVerification': receipt.get('githubJobVerification')}


def worker_evidence(fence_layout, claim):
    """Root-owned observation of Listener/Worker history for this claim.

    never-listener: the observer never started, so GitHub could not assign the runner.
    no-worker-observed: the observer's pinned receipt saw no Worker in gap-bounded scans
      (an observation, not a proof; the controller's runner 404 precedes its queued read).
    spawned / unknown: anything else; a queued release is never allowed on these.
    """
    phases = {row.get('phase') for row in claim['phaseHistory'] if isinstance(row, dict)}
    if claim['workerObserved'] is True:
        return 'spawned'
    if 'FENCED_RUNNING' in phases:
        return 'unknown'  # fenced because a Worker was assigned or could not be ruled out
    if not phases & {'RUNNING', 'TERMINAL'} and claim['observerUnit'] is None and claim['terminal'] is None:
        return 'never-listener'
    if claim['terminal'] is None:
        return 'unknown'  # the observer died without its receipt
    view = terminal_view(fence_layout, claim)
    if not view['readable'] or not view['matchesClaim'] or not view['cleanupReceiptMatches'] or \
            not isinstance(view['workerEvidence'], dict):
        return 'unknown'
    seen = view['workerEvidence'].get('workerSeen')
    return 'spawned' if seen is True else 'no-worker-observed' if seen is False else 'unknown'


def op_claim(fence_layout, request):
    policy = load_policy(fence_layout)
    with ci_fence.StateLock(fence_layout):
        state, boot = entry(fence_layout, request)
        if state['quarantine'] is not None:
            raise Refused('quarantined', state['quarantine']['reason'])
        if state['claim'] is not None:
            raise Refused('claim-busy')
        named = os.lstat(fence_layout.lock)
        if state['lockIdentity'] != [named.st_dev, named.st_ino]:
            raise Refused('lock-identity')
        found = ci_fence.inventory(fence_layout)
        if not ci_fence.inventory_clean(found):
            raise Refused('inventory-dirty', json.dumps(found, sort_keys=True))
        key = request['key']
        if key['repositoryId'] != policy['repositoryId'] or request['seq'] != 1:
            raise Refused('key-mismatch', 'repository or first sequence differs')
        digest = ci_fence.key_digest(key)
        history = key_history(fence_layout, digest)
        generation = len(history) + 1
        # A success is final; so is a human-audited archive (it records no GitHub fact to retry on).
        if any(row.get('released') is not True or (row.get('github') or {}).get('conclusion') == 'success' or
               row.get('disposition') == 'audited' for row in history) or \
                request['claimGeneration'] != generation or generation > ci_fence.MAX_GENERATIONS:
            raise Refused('retry-limit', 'generation must follow released, unsuccessful attempts')
        prefix = '{}-{}-{}'.format(key['runId'], key['runAttempt'], key['jobId'])
        if request['task'] != 'ci-{}-{}'.format(prefix, generation) or \
                request['runnerName'] != 'jcv-staging-{}-{}'.format(prefix, generation) or \
                len(request['labels']) != 2 or request['labels'][0] != 'jcv-staging-ci' or \
                not isinstance(request['labels'][1], str) or not LABEL.fullmatch(request['labels'][1]) or \
                not request['labels'][1].startswith('jcv-ci-{}-{}-'.format(key['runId'], key['runAttempt'])):
            raise Refused('key-mismatch', 'deterministic task/runner/label identity differs')
        if request['maxRunSeconds'] > policy['maxRunSeconds']:
            raise Refused('pins', 'run budget exceeds policy')
        pins = request['pins']
        expected = {name: policy[name] for name in ['projectId', 'instanceId', 'instanceName', 'bundleSha256',
                                                   'resourceProof', 'rootReceipt', 'fullReceipt']}
        if {name: pins[name] for name in expected} != expected:
            raise Refused('pins', 'request pins differ from root policy')
        identity = native_identity()
        if identity != {name: policy[name] for name in ['projectId', 'instanceId', 'instanceName']}:
            raise Refused('identity', 'metadata identity differs from policy')
        bundle = sealed_self(fence_layout)
        if bundle.name != pins['bundleSha256']:
            raise Refused('pins', 'gateway bundle differs from the pinned artifact')
        resources = load_sealed(bundle, 'ci_resources.py')
        try:
            proof = resources.read_proof(pins['resourceProof']['path'], pins['resourceProof']['sha256'], bundle.name,
                                         expected_identity={'name': pins['instanceName'], 'id': pins['instanceId'],
                                                            'project': pins['projectId']},
                                         trusted_uid=fence_layout.trusted_uid, trust_anchor=fence_layout.root)
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise Refused('pins', 'resource proof refused: ' + type(error).__name__) from None
        host = {'name': pins['instanceName'], 'id': pins['instanceId'], 'project': pins['projectId']}
        # The ROOT16 report must come from this bundle's own sealed driver bytes.
        driver = json.loads((bundle / 'manifest.json').read_bytes())['files'].get('root-proof-driver.py', {})
        replays = {}
        for name, kind in [('rootReceipt', 'root-replay'), ('fullReceipt', 'full-workload')]:
            try:  # content re-derived by the sealed evaluator; never a passed flag or a hash alone
                replays[name] = resources.read_replay_receipt(
                    kind, pins[name]['path'], pins[name]['sha256'], bundle.name, host,
                    trusted_uid=fence_layout.trusted_uid, trust_anchor=fence_layout.root,
                    driver_sha256=driver.get('sha256'))
            except (OSError, ValueError, KeyError, TypeError) as error:
                raise Refused('pins', name + ' refused: ' + (str(error) if isinstance(error, ValueError)
                                                                   else type(error).__name__)) from None
        release_ready(fence_layout, bundle)
        baseline = watchdog_ready(fence_layout, boot, bundle.name)
        now = ci_fence.boottime()
        claim = {'key': key, 'keyDigest': digest, 'kind': 'ci', 'task': request['task'],
                 'runnerName': request['runnerName'], 'labels': request['labels'],
                 'claimGeneration': generation, 'controllerGeneration': request['controllerGeneration'],
                 'rootEpoch': state['rootEpoch'], 'bootId': boot, 'seq': 1, 'phase': 'CLAIMED',
                 'phaseHistory': [{'phase': 'CLAIMED', 'revision': state['revision'] + 1, 'opId': request['opId'],
                                   'utc': ci_fence.utc_now(), 'reason': 'claim'}],
                 'leaseDeadline': now + ci_fence.LEASE_SECONDS, 'claimDeadline': now + ci_fence.CLAIM_SECONDS,
                 'runDeadline': None, 'maxRunSeconds': request['maxRunSeconds'], 'pins': pins,
                 'p2Baseline': baseline, 'observerUnit': None, 'drainReason': None, 'workerObserved': None,
                 'terminal': None, 'cleanup': None, 'outcome': None, 'evidenceIncomplete': False,
                 'lastOpId': request['opId'], 'lastRenewOpId': None, 'runnerId': None}
        state = ci_fence.commit(fence_layout, state, dict(raise_generation(state, request), claim=claim),
                                request['opId'])
        return state, {'claimGeneration': generation, 'resourceProofSha256': proof.get('receiptSha256')}, []


def op_renew(fence_layout, request):
    with ci_fence.StateLock(fence_layout):
        state, _ = entry(fence_layout, request)
        if state['quarantine'] is not None:
            raise Refused('quarantined', state['quarantine']['reason'])
        claim = state['claim']
        if claim is not None and claim['keyDigest'] == ci_fence.key_digest(request['key']) and \
                request['seq'] == claim['seq'] and request['opId'] == claim['lastRenewOpId']:
            return state, {'leaseRemainingSeconds': round(claim['leaseDeadline'] - ci_fence.boottime(), 3),
                           'extended': False}, []
        claim = claimed(state, request, ci_fence.RENEWABLE, own_generation=True)
        now = ci_fence.boottime()
        if not ci_fence.lease_valid(claim, now):
            decision = ci_fence.decide(claim, now, {})
            if decision is not None:
                phase, reason, _ = decision
                fenced = ci_fence.drain(state, reason, op_id=request['opId']) if phase == 'DRAINING' else \
                    dict(state, claim=dict(ci_fence.move(claim, phase, revision=state['revision'],
                                                         op_id=request['opId'], reason=reason), drainReason=reason))
                ci_fence.commit(fence_layout, state, fenced, request['opId'])
            raise Refused('lease-expired', 'a late renew never revives a lost lease')
        claim = dict(claim, leaseDeadline=now + ci_fence.LEASE_SECONDS, seq=request['seq'],
                     lastRenewOpId=request['opId'])
        state = ci_fence.commit(fence_layout, state, dict(state, claim=claim))
        return state, {'leaseRemainingSeconds': ci_fence.LEASE_SECONDS, 'extended': True}, []


def op_prepare(fence_layout, request):
    with ci_fence.StateLock(fence_layout):
        state, boot = entry(fence_layout, request)
        if state['quarantine'] is not None:
            raise Refused('quarantined', state['quarantine']['reason'])
        claim = claimed(state, request, ['CLAIMED'], own_generation=True)
        if not ci_fence.lease_valid(claim, ci_fence.boottime()):
            raise Refused('lease-expired')
        if request['admission']['sha256'] != claim['pins']['admissionSha256']:
            raise Refused('pins', 'admission differs from the claim pin')
        state = ci_fence.commit(fence_layout, state, dict(state, claim=dict(claim, seq=request['seq'],
                                                                          lastOpId=request['opId'])))
    bundle = sealed_self(fence_layout)
    if bundle.name != claim['pins']['bundleSha256']:
        raise Refused('pins', 'gateway bundle differs from the claim')
    for name in ['jit', 'admission']:
        read_pinned(request[name], 1 << 16, fence_layout)
    preparer = load_sealed(bundle, 'prepare-ci-task.py')
    args = SimpleNamespace(task=claim['task'], bundle=bundle, runner=bundle / 'runner', node=bundle / 'node',
                           mode='ci', admission=Path(request['admission']['path']),
                           admission_sha256=request['admission']['sha256'], jit=Path(request['jit']['path']),
                           jit_sha256=request['jit']['sha256'], probe=None, probe_sha256=None,
                           binding={'keyDigest': claim['keyDigest'], 'rootEpoch': state['rootEpoch'],
                                    'bootId': boot, 'opId': request['opId']})
    try:
        prepared = preparer.prepare(args)
    except BlockingIOError:
        raise Refused('slot-busy', 'heavy slot is held; claim stays CLAIMED') from None
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError, Refused) as error:
        detail = error.code if isinstance(error, Refused) else type(error).__name__
        raise Refused('prepare-failed', detail + ' rollback=' + json.dumps(getattr(args, 'rollback', None))) from None
    return ci_fence.load_state(fence_layout), {'prepared': {k: prepared[k] for k in
                                                            ['task', 'unit', 'imageBytes', 'approvalSha256']}}, []


def op_run(fence_layout, request):
    with ci_fence.StateLock(fence_layout):
        state, boot = entry(fence_layout, request)
        if state['quarantine'] is not None:
            raise Refused('quarantined', state['quarantine']['reason'])
        claim = claimed(state, request, ['PREPARED', 'RUNNING'], own_generation=True)
        if not ci_fence.lease_valid(claim, ci_fence.boottime()):
            raise Refused('lease-expired')
        state = ci_fence.commit(fence_layout, state, dict(state, claim=dict(claim, seq=request['seq'],
                                                                          lastOpId=request['opId'])))
    unit = 'jcv-ci-run-' + claim['task'] + '.service'
    if claim['phase'] == 'RUNNING':
        return state, {'observerUnit': unit, 'alreadyLaunched': True}, []
    bundle = sealed_self(fence_layout)
    if bundle.name != claim['pins']['bundleSha256']:
        raise Refused('pins', 'gateway bundle differs from the claim')
    argv = ['/usr/bin/systemd-run', '--unit=' + unit, '--service-type=exec', '--collect', '--quiet',
            '--property=KillMode=mixed', '--property=TimeoutStopSec=240',
            '/usr/bin/python3', '-B', str(bundle / 'run-ci-task.py'), '--task', claim['task'],
            '--timeout', str(claim['maxRunSeconds']), '--wait', '900',
            '--claim-key-digest', claim['keyDigest'], '--root-epoch', str(state['rootEpoch']), '--boot-id', boot]
    launched = execute(argv, 30)
    if launched.returncode:
        if unit_active(unit):
            return state, {'observerUnit': unit, 'alreadyLaunched': True}, []
        raise Refused('launch-failed', 'systemd-run exit {}'.format(launched.returncode))
    return state, {'observerUnit': unit, 'alreadyLaunched': False}, []


def op_cancel(fence_layout, request):
    actions = []
    with ci_fence.StateLock(fence_layout):
        state, _ = entry(fence_layout, request, reconciled=False)
        claim = claimed(state, request)
        old = state
        state = raise_generation(state, request)
        reason = 'cancel:' + request['reason']
        if claim['phase'] in ('DRAINING', 'CLEAN'):
            updated = dict(claim, seq=request['seq'], lastOpId=request['opId'])
            result = {'alreadyFenced': True}
        elif claim['phase'] == 'CLAIMED' and not os.path.lexists(fence_layout.tasks / claim['task']):
            updated = ci_fence.move(claim, 'CLEAN', revision=state['revision'], op_id=request['opId'], reason=reason)
            updated.update(seq=request['seq'], outcome=reason, drainReason=reason,
                           cleanup={'cleanupPassed': True, 'receiptSha256': None})
            result = {'alreadyFenced': False, 'allocation': False}
        else:
            updated = dict(ci_fence.drain(state, reason, op_id=request['opId'])['claim'], seq=request['seq'])
            result = {'alreadyFenced': False, 'allocation': True}
            if claim['phase'] in ('RUNNING', 'FENCED_RUNNING'):
                actions.append(('stop', claim['task']))
            actions.append(('reconcile', None))
        quarantine = state['quarantine']
        if request['quarantine'] and quarantine is None:
            quarantine = {'reason': reason, 'sinceUtc': ci_fence.utc_now(), 'revision': state['revision'] + 1}
        state = ci_fence.commit(fence_layout, old, dict(state, claim=updated, quarantine=quarantine), request['opId'])
        return state, result, actions


def queued_ending(claim):
    reason = claim['drainReason']
    if reason is None:
        return claim['outcome'] in QUEUED_RELEASE_OUTCOMES
    return reason in QUEUED_RELEASE_REASONS or reason.startswith('p2-guard:')


def op_release(fence_layout, request):
    with ci_fence.StateLock(fence_layout):
        state, _ = entry(fence_layout, request, reconciled=False)
        claim = claimed(state, request, ['CLEAN'])
        evidence = worker_evidence(fence_layout, claim)
        if request['disposition'] == 'queued-owned-clean':
            # GitHub still shows the job queued (the controller's factual read, after our exact
            # runner returned 404). Root adds what only it can know: its own allocation ended clean,
            # by a non-terminal ending, with never-listener or bounded no-worker-observed evidence.
            # The latter is an observation, not proof that a Worker never ran.
            absent = request['runnerAbsent']
            if claim['cleanup'] is None or claim['cleanup'].get('cleanupPassed') is not True:
                raise Refused('phase', 'queued release needs a passed cleanup')
            if absent['runnerName'] != claim['runnerName'] or absent['task'] != claim['task'] or \
                    claim['runnerId'] is not None and absent['runnerId'] != claim['runnerId']:
                raise Refused('key-mismatch', 'runner 404 does not name this claim\'s runner')
            if not queued_ending(claim):
                raise Refused('phase', 'queued release refused for ending {}/{}'.format(claim['drainReason'],
                                                                                       claim['outcome']))
            if evidence not in QUEUED_EVIDENCE:
                raise Refused('worker-evidence', 'root cannot rule out a Runner.Worker: ' + evidence)
        history = [row for row in key_history(fence_layout, claim['keyDigest'])
                   if (row.get('claimGeneration'), row.get('task')) != (claim['claimGeneration'], claim['task'])]
        # One row per generation, even if an earlier release attempt died after this write.
        history.append({'claimGeneration': claim['claimGeneration'], 'task': claim['task'],
                        'outcome': claim['outcome'], 'evidenceIncomplete': claim['evidenceIncomplete'],
                        'terminal': claim['terminal'], 'cleanup': claim['cleanup'], 'github': request['github'],
                        'disposition': request['disposition'], 'drainReason': claim['drainReason'],
                        'runnerName': claim['runnerName'], 'runnerId': claim['runnerId'],
                        'runnerAbsent': request.get('runnerAbsent'), 'workerEvidence': evidence,
                        'released': True, 'releasedUtc': ci_fence.utc_now(), 'opId': request['opId']})
        ci_fence.write_atomic(fence_layout.keys / (claim['keyDigest'] + '.json'), ci_fence.canonical(history), 0o600)
        state = ci_fence.commit(fence_layout, state, dict(raise_generation(state, request), claim=None),
                                request['opId'])
        return state, {'released': claim['task'], 'outcome': claim['outcome'], 'workerEvidence': evidence,
                       'evidenceIncomplete': claim['evidenceIncomplete']}, []


def load_audit(fence_layout, pin):
    """A root-written audit in root's private audits directory, with its exact schema.

    Its authority is a human review that root wrote there itself: never a transport inbox
    file (the controller can place bytes there) and never a bare passed flag.
    """
    path = Path(pin['path'])
    if path.parent != audit_directory(fence_layout) or not AUDIT_NAME.fullmatch(path.name):
        raise Refused('audit-invalid', 'an audit lives only in root\'s private audits directory')
    try:
        ci_fence.check_ancestors(path, fence_layout)
        data = ci_fence.read_protected(path, 1 << 16, fence_layout, private=True)
        if ci_fence.sha256(data) != pin['sha256']:
            raise Refused('audit-invalid', 'audit bytes differ from the request pin')
        audit = ci_fence.decode(data)
    except Refused as error:
        raise Refused('audit-invalid', error.detail) from None
    except (OSError, ValueError) as error:
        raise Refused('audit-invalid', 'unreadable audit: ' + type(error).__name__) from None
    if not isinstance(audit, dict) or set(audit) != AUDIT_KEYS or type(audit['schemaVersion']) is not int or \
            audit['schemaVersion'] != 1 or audit['purpose'] != AUDIT_PURPOSE or \
            not isinstance(audit['reviewer'], str) or not REVIEWER.fullmatch(audit['reviewer']) or \
            not isinstance(audit['approvedUtc'], str) or not UTC.fullmatch(audit['approvedUtc']) or \
            not isinstance(audit['binding'], dict) or not isinstance(audit['bindingSha256'], str):
        raise Refused('audit-invalid', 'audit schema')
    try:
        approved = datetime.strptime(audit['approvedUtc'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except ValueError:
        raise Refused('audit-invalid', 'approvedUtc') from None
    if approved > datetime.now(timezone.utc) + timedelta(seconds=AUDIT_FUTURE_SECONDS):
        raise Refused('audit-invalid', 'approved in the future')
    if ci_fence.sha256(ci_fence.canonical(audit['binding'])) != audit['bindingSha256']:
        raise Refused('audit-invalid', 'bindingSha256 does not hash the binding')
    return audit


def audited_release(fence_layout, request):
    """Clear a quarantine and/or archive an own CLEAN claim, exactly as a root audit approved.

    The audit must name the state root holds now (boot, epoch, revision, state bytes,
    quarantine, claim). Root then checks on its own that nothing still runs: clean
    inventory, the claim's task and observer units stopped with empty cgroups, the slot
    free, and no gateway writer alive or unknown. An archived claim keeps its outcome and
    evidenceIncomplete, gets disposition 'audited' (final, never success, no GitHub fact),
    and the epoch advances in the same commit that clears it. A used audit never applies twice.
    """
    pin = request['quarantineRelease']['audit']
    marker = fence_layout.ops / ('audit-' + pin['sha256'] + '.json')
    with ci_fence.StateLock(fence_layout):
        state, _ = entry(fence_layout, request, reconciled=False)
        state, state_sha = load_state_digest(fence_layout)  # the same locked bytes, with their digest
        boot = ci_fence.current_boot(fence_layout)
        audit = load_audit(fence_layout, pin)
        if os.path.lexists(marker):
            raise Refused('audit-reused', 'this audit already released a root state')
        binding = audit_binding(fence_layout, state, state_sha)
        if ci_fence.canonical(audit['binding']) != ci_fence.canonical(binding):
            raise Refused('audit-binding', 'the audit names another root state; re-read status')
        blockers = audit_blockers(fence_layout, state, boot, own_op=request['opId'])
        if blockers:
            raise Refused('audit-blocked', ','.join(blockers))
        claim = state['claim']  # the caller holds the kernel slot: no heavy writer runs meanwhile
        archived = None
        if claim is not None:
            archived = {name: claim[name] for name in ['key', 'keyDigest', 'task', 'claimGeneration', 'runnerName',
                                                       'runnerId', 'outcome', 'drainReason', 'evidenceIncomplete']}
            archived.update(workerEvidence=binding['claim']['workerEvidence'], disposition='audited',
                            success=False, retryable=False)
            history = [row for row in key_history(fence_layout, claim['keyDigest'])
                       if (row.get('claimGeneration'), row.get('task')) != (claim['claimGeneration'], claim['task'])]
            history.append({'claimGeneration': claim['claimGeneration'], 'task': claim['task'],
                            'outcome': claim['outcome'], 'evidenceIncomplete': claim['evidenceIncomplete'],
                            'terminal': claim['terminal'], 'cleanup': claim['cleanup'], 'github': None,
                            'disposition': 'audited', 'drainReason': claim['drainReason'],
                            'runnerName': claim['runnerName'], 'runnerId': claim['runnerId'], 'runnerAbsent': None,
                            'workerEvidence': archived['workerEvidence'], 'released': True, 'success': False,
                            'retryable': False, 'releasedUtc': ci_fence.utc_now(), 'opId': request['opId'],
                            'audit': {'path': pin['path'], 'sha256': pin['sha256'], 'reviewer': audit['reviewer'],
                                      'approvedUtc': audit['approvedUtc'],
                                      'bindingSha256': audit['bindingSha256']}})
            ci_fence.write_atomic(fence_layout.keys / (claim['keyDigest'] + '.json'), ci_fence.canonical(history),
                                  0o600)
        new = ci_fence.commit(fence_layout, state, dict(raise_generation(state, request), quarantine=None, claim=None,
                                                         rootEpoch=state['rootEpoch'] + 1), request['opId'])
        ci_fence.write_once(marker, ci_fence.canonical({'opId': request['opId'], 'auditSha256': pin['sha256'],
                                                        'bindingSha256': audit['bindingSha256'],
                                                        'revision': new['revision'], 'utc': ci_fence.utc_now()}))
        return {'opId': request['opId'], 'auditSha256': pin['sha256'], 'bindingSha256': audit['bindingSha256'],
                'reviewer': audit['reviewer'], 'approvedUtc': audit['approvedUtc'],
                'clearedQuarantine': state['quarantine'], 'archivedClaim': archived,
                'previousRevision': state['revision'], 'rootEpoch': new['rootEpoch']}


def op_reconcile(fence_layout, request):
    released = None
    if 'quarantineRelease' in request:
        slot = try_slot(fence_layout)  # slot -> state, the fence's lock order
        if slot is None:
            raise Refused('slot-busy', 'an audited release needs the free kernel slot')
        try:
            released = audited_release(fence_layout, request)
        finally:
            os.close(slot)
    else:
        with ci_fence.StateLock(fence_layout):
            state, _ = entry(fence_layout, request, reconciled=False)
            ci_fence.commit(fence_layout, state, raise_generation(state, request), request['opId'])
    report = reconcile_pass(fence_layout, 'request', request['opId'])
    if released is not None:
        report['auditedRelease'] = released
    return ci_fence.load_state(fence_layout), report, []


# ---------------------------------------------------------------- reconcile pass

def cleanup_targets(fence_layout, found):
    targets = set(found['tasks'])
    for name in found['taskUnits']:
        if name.endswith('.service'):
            targets.add(name[len('jcv-heavy-task-'):-len('.service')])
    for path in [fence_layout.intent, fence_layout.fence]:
        if os.path.lexists(path):
            try:
                value, _ = ci_fence.read_json(path, 4096, fence_layout)
                task = value.get('cleanupTask') or value.get('task')
            except (Refused, AttributeError):
                task = value = None
            unit = value.get('unit') if isinstance(value, dict) else None
            if task is None and isinstance(unit, str) and unit.startswith('jcv-heavy-task-') and \
                    unit.endswith('.service'):
                task = unit[len('jcv-heavy-task-'):-len('.service')]  # plain managed intent
            if isinstance(task, str):
                targets.add(task)
    return sorted(target for target in targets if ci_fence.TASK.fullmatch(target))


def nonempty(path):
    with os.scandir(path) as entries:
        return any(True for _ in entries)


def committed_evidence(state, op_id, released):
    """Where root state still names this opId; a description of effects, never an acceptance."""
    found = []
    if state is not None:
        claim = state['claim']
        if state['lastOpId'] == op_id:
            found.append('state.lastOpId')
        if claim is not None:
            if claim['lastOpId'] == op_id:
                found.append('claim.lastOpId')
            if claim['lastRenewOpId'] == op_id:
                found.append('claim.lastRenewOpId')
            found += ['claim.phaseHistory:' + str(row.get('phase')) for row in claim['phaseHistory']
                      if isinstance(row, dict) and row.get('opId') == op_id]
    if op_id in released:
        found.append('keyHistory')
    return found


def resolve_orphans(fence_layout, state, boot):
    """A definitive result for intents whose gateway is positively gone (other boot, or pid/start time).

    A live or unidentifiable writer is never resolved: time is not evidence. The answer is
    always a non-acceptance tied to the intent's opId and request SHA; any state effect is
    described, never turned into success.
    """
    resolved, unknown = [], []
    released = set()
    for path in fence_layout.keys.glob('*.json'):
        try:
            released |= {row.get('opId') for row in ci_fence.read_json(path, 1 << 20, fence_layout)[0]}
        except (Refused, AttributeError, TypeError):
            continue
    for intent_path in sorted(fence_layout.ops.glob('*.intent.json')):
        op_id = intent_path.name[:-len('.intent.json')]
        result_path = intent_path.with_name(op_id + '.result.json')
        if os.path.lexists(result_path) or not OP_ID.fullmatch(op_id):
            continue
        intent, _ = ci_fence.read_json(intent_path, 1 << 16, fence_layout)
        alive = writer_alive(intent.get('writer') if isinstance(intent, dict) else None, boot)
        if alive is None:
            unknown.append(op_id)
            continue
        if alive:
            continue  # the gateway is still running it
        evidence = committed_evidence(state, op_id, released)
        answer = {'schemaVersion': 1, 'operation': intent.get('operation'), 'opId': op_id,
                  'requestSha256': intent.get('requestSha256'), 'accepted': False, 'replayed': False,
                  'refusal': {'code': 'interrupted', 'retryable': False,
                              'detail': 'gateway gone before its result; read state, never assume success'},
                  'effect': {'stateCommitted': bool(evidence), 'evidence': evidence},
                  'resolvedByReconcile': True, 'rootUtc': ci_fence.utc_now(), 'bootId': boot,
                  'state': state_view(state), 'result': {}}
        try:
            ci_fence.write_once(result_path, ci_fence.canonical(answer))
        except FileExistsError:
            continue  # the gateway finished meanwhile; its own result stands
        resolved.append({'opId': op_id, 'stateCommitted': bool(evidence)})
    return resolved, unknown


def reconcile_receipt(fence_layout, task, marker, body):
    directory = fence_layout.receipts / task
    try:
        os.mkdir(directory, 0o755)
    except FileExistsError:
        pass
    ci_fence.write_once(directory / ('reconcile-' + marker + '.json'), ci_fence.canonical(body), 0o644)


def reconcile_pass(fence_layout, trigger, op_id=None):
    """Natural recovery: boot change, lease/observer policy, owned cleanup, new epoch."""
    report = {'trigger': trigger, 'actions': [], 'cleanups': []}
    marker = op_id or '{}-{}'.format(trigger, os.urandom(8).hex())
    slot = try_slot(fence_layout)
    stop = None
    try:
        with ci_fence.StateLock(fence_layout, create=True):
            state = ci_fence.load_state(fence_layout)
            boot = ci_fence.current_boot(fence_layout)
            if state is None:
                history = any(nonempty(path) for path in [fence_layout.ops, fence_layout.boots, fence_layout.keys])
                quarantine = {'reason': 'state-missing-with-history', 'sinceUtc': ci_fence.utc_now(),
                              'revision': 1} if history else None
                state = ci_fence.commit(fence_layout, None, ci_fence.new_state(boot, quarantine=quarantine), op_id)
                report['actions'].append('initialized' + ('-quarantined' if history else ''))
            if state['bootId'] != boot:
                old = state
                state = dict(state, bootId=boot, bootReconciled=False, lockIdentity=None)
                claim = state['claim']
                if claim is not None and claim['phase'] != 'CLEAN':
                    state = ci_fence.drain(state, 'boot', op_id=op_id, outcome='boot-interrupted',
                                           evidence_incomplete=True)
                    state['claim'] = dict(state['claim'], outcome='boot-interrupted', evidenceIncomplete=True)
                state = ci_fence.commit(fence_layout, old, state, op_id)
                report['actions'].append('boot-changed')
            elif state['bootReconciled']:
                try:
                    named = os.lstat(fence_layout.lock)
                    replaced = state['lockIdentity'] != [named.st_dev, named.st_ino]
                except FileNotFoundError:
                    replaced = True
                if replaced and state['quarantine'] is None:
                    state = ci_fence.commit(fence_layout, state, dict(state, quarantine={
                        'reason': 'lock-inode-replaced', 'sinceUtc': ci_fence.utc_now(),
                        'revision': state['revision'] + 1}), op_id)
                    report['actions'].append('lock-inode-replaced')
            claim = state['claim']
            if claim is not None and claim['bootId'] == boot:
                observed = observe(fence_layout, claim, slot is not None, boot)
                decision = ci_fence.decide(claim, ci_fence.boottime(), observed)
                if decision is not None:
                    phase, reason, wants_stop = decision
                    old = state
                    if phase == 'DRAINING':
                        state = ci_fence.drain(state, reason, op_id=op_id)
                    else:
                        moved = ci_fence.move(claim, phase, revision=state['revision'], op_id=op_id, reason=reason)
                        state = dict(state, claim=dict(moved, drainReason=reason,
                                                       workerObserved=observed.get('workerAssigned')))
                    state = ci_fence.commit(fence_layout, old, state, op_id)
                    report['actions'].append(phase + ':' + reason)
                    if wants_stop:
                        stop = claim['task']
        if stop is not None:
            report['stop'] = stop_owned(stop)
        with ci_fence.StateLock(fence_layout):
            report['orphans'], report['orphansUnknown'] = resolve_orphans(
                fence_layout, ci_fence.load_state(fence_layout), ci_fence.current_boot(fence_layout))
        if slot is None:
            report['slot'] = 'busy-or-absent'
            return report
        with ci_fence.StateLock(fence_layout):
            state = ci_fence.load_state(fence_layout)
            found = ci_fence.inventory(fence_layout)
        claim = state['claim']
        if not state['bootReconciled'] or claim is not None and claim['phase'] in ('DRAINING', 'TERMINAL'):
            targets = cleanup_targets(fence_layout, found)  # every leftover of a foreign boot or drained claim
        elif claim is None or claim['phase'] == 'CLEAN':
            # Same boot, no live claim: only dead controllers' journals. A bare allocation may be
            # a root operator's offline proof between prepare and run; it keeps claims refused.
            targets = cleanup_targets(fence_layout, dict(found, tasks=[], taskUnits=[]))
        else:
            targets = []  # a live claim's own allocation belongs to its observer
        blocked = []
        for task in targets:
            result = cleaner().cleanup_task(task, held_lock_fd=slot)
            body = {'schemaVersion': 1, 'task': task, 'trigger': trigger, 'opId': op_id,
                    'bootId': state['bootId'], 'utc': ci_fence.utc_now(), 'cleanup': result,
                    'evidenceIncomplete': True,
                    'claimKeyDigest': claim['keyDigest'] if claim is not None and claim['task'] == task else None}
            reconcile_receipt(fence_layout, task, marker, body)
            report['cleanups'].append({'task': task, 'cleanupPassed': result['cleanupPassed'],
                                       'blocked': result.get('blocked')})
            if not result['cleanupPassed']:
                blocked.append(task)
        with ci_fence.StateLock(fence_layout):
            state = ci_fence.load_state(fence_layout)
            claim = state['claim']
            old = state
            if claim is not None and claim['phase'] in ('DRAINING', 'TERMINAL') and claim['task'] not in blocked and \
                    not os.path.lexists(fence_layout.tasks / claim['task']):
                moved = ci_fence.move(claim, 'CLEAN', revision=state['revision'], op_id=op_id, reason='reconcile')
                moved.update(outcome=claim['outcome'] or claim['drainReason'] or 'reconciled',
                             evidenceIncomplete=claim['evidenceIncomplete'] or claim['terminal'] is None or
                             claim['cleanup'] is None,
                             cleanup={'cleanupPassed': True, 'receiptSha256': None})
                state = dict(state, claim=moved)
                report['actions'].append('claim-clean')
            if blocked and state['quarantine'] is None:
                state = dict(state, quarantine={'reason': 'reconcile-cleanup-blocked', 'sinceUtc': ci_fence.utc_now(),
                                                'revision': state['revision'] + 1})
                report['actions'].append('quarantined')
            found = ci_fence.inventory(fence_layout)
            if not state['bootReconciled'] and ci_fence.inventory_clean(found) and \
                    (state['claim'] is None or state['claim']['phase'] == 'CLEAN'):
                held = os.fstat(slot)
                epoch = state['rootEpoch'] + (1 if state['quarantine'] is None else 0)
                receipt = {'schemaVersion': 1, 'bootId': state['bootId'], 'inventory': found,
                           'lockIdentity': [held.st_dev, held.st_ino], 'rootEpoch': epoch,
                           'quarantine': state['quarantine'], 'utc': ci_fence.utc_now(), 'opId': op_id}
                ci_fence.write_once(fence_layout.boots / (state['bootId'] + '.json'), ci_fence.canonical(receipt))
                state = dict(state, bootReconciled=True, lockIdentity=[held.st_dev, held.st_ino], rootEpoch=epoch)
                report['actions'].append('boot-reconciled')
            elif not state['bootReconciled']:
                report['bootPending'] = found
            if state is not old:
                state = ci_fence.commit(fence_layout, old, state, op_id)
        return report
    finally:
        if slot is not None:
            os.close(slot)


# ---------------------------------------------------------------- entry

HANDLERS = {'status': op_status, 'claim': op_claim, 'renew': op_renew, 'prepare': op_prepare, 'run': op_run,
            'cancel': op_cancel, 'release': op_release, 'reconcile': op_reconcile}


def handle(operation, request_path, request_sha256):
    fence_layout = layout()
    request = load_request(request_path, request_sha256, operation, fence_layout)
    # renew runs every 15 seconds; its replay guard is the claim's seq/lastRenewOpId, not a file.
    mutating = operation not in ('status', 'renew')
    if mutating:
        replay = begin_journal(fence_layout, request, request_sha256)
        if replay is not None:
            return replay, []
    try:
        state, result, actions = HANDLERS[operation](fence_layout, request)
        answer = response(operation, request['opId'], request_sha256, True, state, result=result)
    except Refused as refusal:
        actions = []
        try:
            state = ci_fence.load_state(fence_layout)
        except (OSError, Refused):
            state = None
        answer = response(operation, request['opId'], request_sha256, False, state,
                          refusal={'code': refusal.code, 'detail': refusal.detail,
                                   'retryable': refusal.code in RETRYABLE})
    if mutating:
        finish_journal(fence_layout, answer)
    return answer, actions


def run_actions(actions):
    done = []
    for kind, task in actions:
        if kind == 'stop':
            done.append({'stop': task, 'result': stop_owned(task)})
        elif kind == 'reconcile':
            done.append({'reconcile': trigger_reconcile()})
    return done


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--operation', choices=OPERATIONS, required=True)
    parser.add_argument('--request')
    parser.add_argument('--request-sha256')
    parser.add_argument('--trigger', choices=['timer', 'boot', 'watchdog'])
    args = parser.parse_args(argv)
    if os.geteuid() != 0:
        print(json.dumps({'accepted': False, 'refusal': {'code': 'request-invalid', 'detail': 'root required'}}))
        return 2
    if args.operation != 'status':
        signal.signal(signal.SIGHUP, signal.SIG_IGN)  # a dropped transport never interrupts a root mutation
    try:
        if args.trigger is not None:
            if args.operation != 'reconcile' or args.request is not None or args.request_sha256 is not None:
                raise Refused('request-invalid', 'a trigger runs only the local reconcile pass')
            sealed_self(layout())
            answer = {'schemaVersion': 1, 'operation': 'reconcile', 'accepted': True,
                      'result': reconcile_pass(layout(), args.trigger)}
            actions = []
        else:
            if args.request is None or args.request_sha256 is None:
                raise Refused('request-invalid', 'request and its SHA-256 are required')
            answer, actions = handle(args.operation, args.request, args.request_sha256)
    except Refused as refusal:
        answer = {'schemaVersion': 1, 'operation': args.operation, 'accepted': False,
                  'refusal': {'code': refusal.code, 'detail': refusal.detail}}
        actions = []
    except Exception as error:  # Unknown: state may already be fenced; the poller must ask status.
        print(json.dumps({'schemaVersion': 1, 'operation': args.operation, 'accepted': False,
                          'refusal': {'code': 'internal', 'detail': type(error).__name__}}))
        return 3
    if actions:
        answer = dict(answer, postActions=run_actions(actions))
    try:
        print(json.dumps(answer, sort_keys=True), flush=True)
    except BrokenPipeError:
        pass  # The result is journaled; status lookupOpId returns it.
    return 0 if answer.get('accepted') else 2


if __name__ == '__main__':
    raise SystemExit(main())

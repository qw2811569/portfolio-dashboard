#!/usr/bin/env python3
"""Prepare a bounded, root-owned task from already reviewed local artifacts.

No GitHub authentication, registration, task start, or deletion here. A separate
root controller must wrap the resulting unit with with-heavy-slot.py --unit.
Every invocation first passes the persistent root fence (ci_fence): same-boot
reconciled state, the recorded slot inode, no quarantine, then an empty exact
inventory. CI mode additionally moves its exact claim CLAIMED -> PREPARING
before the first allocation write, and PREPARED only after prepared.json.
"""

import argparse
import sys
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from datetime import datetime, timezone, timedelta
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree, task_user, tree_digest
import ci_fence


STATE = Path('/var/lib/jcv-ci')
LOCK = Path('/run/jcv-heavy/slot.lock')
FILES = ['ci-task.py', 'egress-proxy.py', 'egress-policy.json',
         'jcv-ci-task.service.in', 'with-heavy-slot.py', 'ci_artifacts.py', 'runner-version.json',
         'ci_resources.py', 'ci_fence.py']


def checked_directory(path):
    path.mkdir(parents=True, exist_ok=True, mode=0o755)
    for parent in [path, *path.parents]:
        info = parent.lstat()
        if parent.is_symlink() or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('trusted directory has unsafe ownership or permissions')


def checked_blob(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('reviewed source hash mismatch')
    return data


def run(*command):
    subprocess.run(command, check=True, stdin=subprocess.DEVNULL,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                   timeout=60, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'})


def persist(path, value):
    temporary = path.with_suffix('.new')
    with temporary.open('x') as file:
        os.chmod(temporary, 0o600)
        json.dump(value, file, sort_keys=True)
        file.write('\n')
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def normalize_jit_settings(settings):
    """Accept the JIT API's string map without weakening ephemeral admission."""
    if not isinstance(settings, dict):
        raise ValueError('JIT runner settings must be an object')
    names = {key.lower(): key for key in settings}
    ephemeral = settings.get(names.get('ephemeral'))
    # generate-jitconfig currently sends "True"; RunnerSettings also accepts a
    # JSON boolean. Reject false, numeric truthiness and other string forms.
    if len(names) != len(settings) or not (ephemeral is True or
                                          type(ephemeral) is str and ephemeral == 'True'):
        raise ValueError('JIT runner is not ephemeral')
    result = dict(settings)
    result[names['ephemeral']] = True
    if 'disableupdate' in names:
        del result[names['disableupdate']]
    result['disableUpdate'] = True
    return result


def jit_identity(settings):
    """AgentName and the GitHub runner id (AgentId) of a normalized JIT .runner map.

    The API sends AgentId as a decimal string; anything else leaves the id unknown,
    which the root fence refuses before allocation.
    """
    names = {key.lower(): key for key in settings}
    agent_id = settings.get(names.get('agentid'))
    if type(agent_id) is int and 0 < agent_id <= 9007199254740991:
        runner_id = agent_id
    elif isinstance(agent_id, str) and re.fullmatch('[1-9][0-9]{0,15}', agent_id) and \
            int(agent_id) <= 9007199254740991:
        runner_id = int(agent_id)
    else:
        runner_id = None
    return settings.get(names.get('agentname')), runner_id


def resource_admission(bundle, admission):
    """Load only the sealed gate; a caller's passed flag is never sufficient."""
    import types
    proof = admission['resourceProof']
    if not isinstance(proof, dict) or set(proof) != {'path', 'sha256'} or \
            not isinstance(proof['path'], str) or not isinstance(proof['sha256'], str):
        raise ValueError('exact resource proof required before CI allocation')
    gate = bundle / 'ci_resources.py'
    module = types.ModuleType('ci_resources')
    module.__file__ = str(gate)
    # Execute the manifest-checked source, never an unmanifested bytecode cache.
    exec(compile(gate.read_bytes(), module.__file__, 'exec'), module.__dict__)
    return module.read_proof(proof['path'], proof['sha256'], bundle.name)


def _prepare(args):
    if os.geteuid() != 0:
        raise ValueError('root controller required')
    if not re.fullmatch('[a-z0-9-]{8,48}', args.task):
        raise ValueError('invalid task id')
    bundle = args.bundle.resolve(strict=True)
    checked_directory(bundle)
    assert_root_tree(bundle)
    if not re.fullmatch('[0-9a-f]{64}', bundle.name):
        raise ValueError('bundle path is not content addressed')
    manifest_bytes = (bundle / 'manifest.json').read_bytes()
    if hashlib.sha256(manifest_bytes).hexdigest() != bundle.name:
        raise ValueError('bundle manifest address mismatch')
    manifest = json.loads(manifest_bytes)
    for name in FILES:
        path = bundle / name
        info = path.lstat()
        if path.is_symlink() or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('bundle file is not root protected')
        checked_blob(path, manifest['files'][name]['sha256'])
    for path in [args.runner.resolve(strict=True), args.node.resolve(strict=True)]:
        checked_directory(path)
        assert_root_tree(path)
    if {name: tree_digest(path) for name, path in [('runner', args.runner.resolve()),
                                                 ('node', args.node.resolve())]} != manifest['runtimeDigests']:
        raise ValueError('runtime differs from reviewed bundle')
    approved = checked_blob(args.admission, args.admission_sha256)
    resources = None
    if args.mode == 'ci':
        admission = json.loads(approved)
        resources = resource_admission(bundle, admission)
        if type(admission['schemaVersion']) is not int or admission['schemaVersion'] != 1 or len(approved) > 16384:
            raise ValueError('unknown or oversized approval schema')
        for key in ['sha', 'workflow_sha']:
            if not re.fullmatch('[0-9a-f]{40}', admission['github'][key]):
                raise ValueError('approval is not an exact SHA')
        keys = ['repository', 'sha', 'ref', 'workflow_ref', 'workflow_sha',
                'run_id', 'run_attempt', 'event_name', 'repository_id']
        server_keys = ['system.github.job', 'system.workflowFileFullPath', 'system.workflowFileSha']
        for section, required in [('github', keys), ('server', server_keys)]:
            if set(admission[section]) != set(required) or any(
                    not isinstance(admission[section][key], str) or not admission[section][key]
                    for key in required):
                raise ValueError('approval identity fields are invalid')
        check_id = admission['checkRunId']
        if not isinstance(check_id, str) or not re.fullmatch('[1-9][0-9]{0,15}', check_id) or \
                int(check_id) > 9007199254740991:
            raise ValueError('approval check ID is not a safe positive integer')
        expires = datetime.strptime(admission['expiresUtc'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        if expires.strftime('%Y-%m-%dT%H:%M:%SZ') != admission['expiresUtc']:
            raise ValueError('approval expiry is not canonical UTC')
        remaining = expires - datetime.now(timezone.utc)
        if remaining <= timedelta(0) or remaining > timedelta(hours=2):
            raise ValueError('approval expiry is invalid or exceeds two hours')
    probe = None
    jit = None
    if args.mode == 'agent-proof':
        if args.probe is None or args.probe_sha256 is None:
            raise ValueError('reviewed proof required')
        probe = checked_blob(args.probe, args.probe_sha256)
        offline = json.loads(approved)
        if offline != {'schemaVersion': 1, 'purpose': 'offline-root-replay',
                       'bundleSha256': bundle.name, 'probeSha256': args.probe_sha256}:
            raise ValueError('offline proof identity differs from artifact')
    else:
        if args.jit is None:
            raise ValueError('JIT configuration required')
        release = json.loads((STATE / 'release-status.json').read_text())
        checked = datetime.strptime(release['checkedUtc'], '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
        age = datetime.now(timezone.utc) - checked
        version = json.loads((bundle / 'runner-version.json').read_text())['version']
        if release.get('allowed') is not True or release.get('latest') != 'v' + version or \
                age < timedelta(0) or age > timedelta(hours=2):
            raise ValueError('runner release observation is missing, stale or blocked')
        import base64
        if getattr(args, 'jit_sha256', None) is None:
            raise ValueError('exact JIT configuration SHA required')
        jit = json.loads(base64.b64decode(checked_blob(args.jit, args.jit_sha256).strip(), validate=True))
        if set(jit) != {'.runner', '.credentials', '.credentials_rsaparams'}:
            raise ValueError('unexpected JIT configuration file')
        jit = {name: base64.b64decode(value, validate=True) for name, value in jit.items()}
        settings = normalize_jit_settings(json.loads(jit['.runner']))
        jit['.runner'] = json.dumps(settings).encode()
    checked_directory(STATE)
    checked_directory(STATE / 'tasks')
    if os.statvfs(STATE).f_bavail * os.statvfs(STATE).f_frsize < 48 * 1024 ** 3:
        raise ValueError('16 GiB task would breach 32 GiB host reserve')
    if any(not (entry / 'prepared.json').is_file() for entry in (STATE / 'tasks').iterdir()):
        raise ValueError('unfinished allocation must be reconciled before new preparation')
    # Any task directory (even a complete prepared one), unit, loop, mount, intent
    # or fence refuses here; only the root reconciler cleans them. CI binds its claim.
    runner_name = runner_id = None
    if args.mode == 'ci':
        # The claim's runner name, and the GitHub runner id a queued release's 404 must name.
        runner_name, runner_id = jit_identity(settings)
    if ci_fence.begin_prepare(ci_fence.DEFAULT, args.slot_fd, task=args.task, mode=args.mode,
                              binding=getattr(args, 'binding', None),
                              admission=admission if args.mode == 'ci' else None,
                              admission_sha256=args.admission_sha256, runner_name=runner_name,
                              runner_id=runner_id) is not None:
        args.fence_phase = 'PREPARING'
    unit_path = Path('/etc/systemd/system') / ('jcv-heavy-task-' + args.task + '.service')
    if unit_path.exists() or unit_path.is_symlink() or unit_path.with_name(unit_path.name + '.d').exists():
        raise ValueError('task unit already exists; refuse before allocation')
    state = subprocess.run(['/usr/bin/systemctl', 'show', unit_path.name,
                            '--property=LoadState,FragmentPath,DropInPaths'], capture_output=True,
                           text=True, timeout=10, env={'PATH': '/usr/bin:/bin'})
    fields = dict(line.split('=', 1) for line in state.stdout.splitlines() if '=' in line)
    if fields.get('LoadState') != 'not-found' or fields.get('FragmentPath') or fields.get('DropInPaths'):
        raise ValueError('task unit is already loaded from another source')
    task = STATE / 'tasks' / args.task
    task.mkdir(mode=0o700)  # Never reuse another task's image/credentials.
    args.created_task = args.task  # Only this invocation's successful exclusive mkdir.
    root = task / 'root'
    image = task / 'disk.img'
    unit = 'jcv-heavy-task-' + args.task + '.service'
    allocation = {'schemaVersion': 1, 'task': args.task, 'unit': unit,
                  'root': str(root), 'image': str(image), 'bundle': str(bundle),
                  'unitSha256': None}
    persist(task / 'allocation.json', allocation)
    policy = task / 'policy'
    policy.mkdir(mode=0o755)
    (policy / 'admission.json').write_bytes(approved)
    (policy / 'task.json').write_text(json.dumps({'mode': args.mode}) + '\n')
    if args.mode == 'agent-proof':
        (policy / 'probe.py').write_bytes(probe)
    user = task_user()
    with image.open('xb') as file:
        os.chmod(image, 0o600)
        os.posix_fallocate(file.fileno(), 0, 16 * 1024 ** 3)
    if os.statvfs(STATE).f_bavail * os.statvfs(STATE).f_frsize < 32 * 1024 ** 3:
        raise ValueError('host disk reserve changed during allocation')
    run('/usr/sbin/mkfs.ext4', '-q', '-F', '-m', '0', '-N', '262144', str(image))
    root.mkdir(mode=0o755)
    run('/usr/bin/mount', '-o', 'loop,nodev,nosuid', str(image), str(root))
    for name in ['usr', 'etc', 'etc/alternatives', 'etc/ssl/certs', 'proc', 'sys', 'dev', 'run', 'tmp',
                 'tools/node', 'bundle', 'policy', 'work', 'runner', 'runner/bin',
                 'runner/externals']:
        (root / name).mkdir(parents=True, exist_ok=True)
    # systemd would otherwise create this bind parent under the task's 0077 umask.
    (root / 'etc/alternatives').chmod(0o755)
    for name, target in [('lib', 'usr/lib'), ('lib64', 'usr/lib64'), ('bin', 'usr/bin')]:
        (root / name).symlink_to(target)
    for name in ['work', 'runner']:
        os.chown(root / name, user.pw_uid, user.pw_gid)
    (root / 'etc/passwd').write_text(
        f'root:x:0:0:root:/nonexistent:/usr/sbin/nologin\n'
        f'jcv-ci-task:x:{user.pw_uid}:{user.pw_gid}::/work/home:/usr/sbin/nologin\n')
    (root / 'etc/group').write_text(f'root:x:0:\njcv-ci-task:x:{user.pw_gid}:\n')
    (root / 'etc/hosts').write_text('127.0.0.1 localhost\n::1 localhost\n')
    if args.mode == 'ci':
        # JIT data is sensitive. Decode only the expected config files, never log it.
        for name, content in jit.items():
            path = root / 'runner' / name
            path.write_bytes(content)
            os.chmod(path, 0o600)
            os.chown(path, user.pw_uid, user.pw_gid)
    template = (bundle / 'jcv-ci-task.service.in').read_text()
    values = {'TASK_ID': args.task, 'TASK_ROOT': root, 'BUNDLE': bundle, 'POLICY': policy,
              'NODE_ROOT': args.node.resolve(strict=True),
              'RUNNER_BIN': args.runner.resolve(strict=True) / 'bin',
              'RUNNER_EXTERNALS': args.runner.resolve(strict=True) / 'externals'}
    for key, value in values.items():
        if not re.fullmatch(r'[/a-zA-Z0-9._-]+', str(value)):
            raise ValueError('unsafe template value')
        template = template.replace('@' + key + '@', str(value))
    if re.search(r'@[A-Z_]+@', template):
        raise ValueError('unresolved unit template')
    allocation['unitSha256'] = hashlib.sha256(template.encode()).hexdigest()
    persist(task / 'allocation.json', allocation)
    unit_path = Path('/etc/systemd/system') / unit
    import importlib.util
    spec = importlib.util.spec_from_file_location('ci_installer', bundle / 'install-ci-services.py')
    installer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installer)
    created_units = []
    installer.write_unit(unit, template.encode(), created_units)
    run('/usr/bin/systemctl', 'daemon-reload')
    result = {'task': args.task, 'unit': unit, 'imageBytes': image.stat().st_size,
            'root': str(root), 'approvalSha256': args.admission_sha256,
            'bundle': str(bundle), 'runner': str(args.runner.resolve()),
            'node': str(args.node.resolve()), 'source': 'ci' if args.mode == 'ci' else 'agent',
            'started': False, 'registered': False}
    if resources is not None:
        result['resourceProof'] = resources
    persist(task / 'prepared.json', result)
    return result


def recover_pending(args, fd):
    """Trusted preparation reconciles the previous allocation under this lease.

    A newly arriving job must not need a preallocated successor to recover a
    killed consumer. Ordinary CLI work still refuses these journals entirely.
    """
    intent = ci_fence.DEFAULT.intent  # persistent: survives a reboot
    fence = ci_fence.DEFAULT.fence
    if not any(os.path.lexists(path) for path in [intent, fence, intent.with_suffix('.tmp')]):
        return
    bundle = args.bundle.resolve(strict=True)
    assert_root_tree(bundle)
    body = (bundle / 'manifest.json').read_bytes()
    if hashlib.sha256(body).hexdigest() != bundle.name:
        raise ValueError('recovery artifact identity differs')
    manifest = json.loads(body)
    for name in ['prepare-ci-task.py', 'cleanup-ci-task.py', 'ci_artifacts.py']:
        checked_blob(bundle / name, manifest['files'][name]['sha256'])
    if Path(__file__).resolve() != bundle / 'prepare-ci-task.py':
        raise ValueError('recovery requires the reviewed sealed preparer')
    import importlib.util
    spec = importlib.util.spec_from_file_location('pending_cleanup', bundle / 'cleanup-ci-task.py')
    cleaner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cleaner)
    if os.path.lexists(intent.with_suffix('.tmp')):
        raise ValueError('incomplete intent must be reconciled by the operator')
    previous = None
    if os.path.lexists(intent):
        pending, _ = cleaner._read_json(intent, limit=4096)
        if set(pending) != {'unit', 'cleanupTask'} or \
                not isinstance(pending['cleanupTask'], str) or \
                not re.fullmatch('[a-z0-9-]{8,48}', pending['cleanupTask']) or \
                pending['unit'] != 'jcv-heavy-task-' + pending['cleanupTask'] + '.service':
            raise ValueError('unknown previous allocation intent')
        previous = pending['cleanupTask']
    if os.path.lexists(fence):
        pending, _ = cleaner._read_json(fence, limit=4096)
        if set(pending) != {'schemaVersion', 'task', 'unit'} or type(pending['schemaVersion']) is not int or \
                pending['schemaVersion'] != 1 or not isinstance(pending['task'], str) or \
                not re.fullmatch('[a-z0-9-]{8,48}', pending['task']) or \
                pending['unit'] != 'jcv-heavy-task-' + pending['task'] + '.service' or \
                previous is not None and previous != pending['task']:
            raise ValueError('unknown or conflicting cleanup fence')
        previous = pending['task']
    if previous == args.task:
        raise ValueError('a successor must use a fresh task identity')
    result = cleaner.cleanup_task(previous, held_lock_fd=fd)
    if not result['cleanupPassed'] or any(os.path.lexists(path) for path in [intent, fence]):
        raise ValueError('previous allocation cleanup remains blocked')


def prepare(args):
    if os.geteuid() != 0:
        raise ValueError('root controller required')
    # Preparation, rollback and task execution use the same existing inode.
    fd = os.open(LOCK, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        # Boot, recorded lock inode and quarantine come before any recovery:
        # a foreign boot's leftovers belong to the reconciler, never to prepare.
        state, _ = ci_fence.check_entry(ci_fence.DEFAULT, fd)
        claim = state['claim']
        if claim is not None and (getattr(args, 'mode', 'ci') != 'ci' or claim['phase'] != 'CLAIMED'):
            # A live claim's intent/fence is never "recovered" by another preparation.
            raise ci_fence.Refused('claim-busy', 'preparation only for the exact CLAIMED claim')
        recover_pending(args, fd)
        args.slot_fd = fd
        try:
            result = _prepare(args)
            if getattr(args, 'fence_phase', None) == 'PREPARING':
                prepared = (STATE / 'tasks' / args.task / 'prepared.json').read_bytes()
                ci_fence.finish_prepare(ci_fence.DEFAULT, task=args.task, binding=args.binding,
                                        prepared_sha256=hashlib.sha256(prepared).hexdigest())
            return result
        except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError, ci_fence.Refused):
            args.rollback = {'cleanupPassed': False, 'attempted': False}
            if getattr(args, 'created_task', None):
                try:
                    import importlib.util
                    spec = importlib.util.spec_from_file_location('cleanup_ci_task',
                              Path(__file__).with_name('cleanup-ci-task.py'))
                    module = importlib.util.module_from_spec(spec)
                    spec.loader.exec_module(module)
                    args.rollback = module.cleanup_task(args.created_task, budget=90, held_lock_fd=fd)
                    args.rollback['attempted'] = True
                except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
                    args.rollback = {'cleanupPassed': False, 'attempted': True}
            if getattr(args, 'fence_phase', None) == 'PREPARING':
                try:  # CLEAN only when nothing remains; otherwise the claim stays fenced.
                    ci_fence.fail_prepare(ci_fence.DEFAULT, task=args.task, binding=args.binding,
                                          created=bool(getattr(args, 'created_task', None)),
                                          rollback_passed=args.rollback.get('cleanupPassed') is True)
                except (OSError, ci_fence.Refused):
                    pass  # The watchdog/reconciler fence a lost PREPARING claim.
            raise
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task', required=True)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--runner', type=Path, required=True)
    parser.add_argument('--node', type=Path, required=True)
    parser.add_argument('--mode', choices=['ci', 'agent-proof'], required=True)
    parser.add_argument('--admission', type=Path, required=True)
    parser.add_argument('--admission-sha256', required=True)
    parser.add_argument('--jit', type=Path)
    parser.add_argument('--probe', type=Path)
    parser.add_argument('--probe-sha256')
    parser.add_argument('--jit-sha256')
    parser.add_argument('--claim-key-digest')
    parser.add_argument('--root-epoch', type=int)
    parser.add_argument('--boot-id')
    args = parser.parse_args()
    bound = [args.claim_key_digest, args.root_epoch, args.boot_id]
    if any(x is not None for x in bound):
        if any(x is None for x in bound):
            parser.error('a claim binding needs --claim-key-digest, --root-epoch and --boot-id')
        args.binding = {'keyDigest': args.claim_key_digest, 'rootEpoch': args.root_epoch, 'bootId': args.boot_id}
    try:
        print(json.dumps(prepare(args), indent=2))
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError, ci_fence.Refused) as error:
        rollback = getattr(args, 'rollback', {'cleanupPassed': False, 'attempted': False})
        print(json.dumps({'refused': type(error).__name__, 'started': False,
                          'rollback': rollback}), flush=True)
        raise SystemExit(2)

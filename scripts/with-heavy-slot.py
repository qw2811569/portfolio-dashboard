#!/usr/bin/env python3
"""One kernel lock for CI and agent heavy work; no provider credentials.

The lock directory is installed by the host administrator, not by a checkout.
Use a dedicated systemd cgroup for commands which can spawn detached writers.
The file lock alone does not isolate a UID, filesystem, network, or resources.

/run is cleared by a reboot, so admission is decided by the persistent root
fence (deploy/actions-runner/ci_fence.py). On hosts with the root-installed fence marker or persistent state, ordinary work needs the published
admission for this boot and this lock inode; a missing, foreign-boot or denied
summary refuses. Managed root work needs the reconciled state itself. The
controller intent lives in the persistent private directory, never in /run.
"""

import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import time
sys.dont_write_bytecode = True

DEFAULT_LOCK = '/run/jcv-heavy/slot.lock'
DEFAULT_STATE = '/var/lib/jcv-ci/heavy'
DEFAULT_FENCE_MARKER = '/etc/tmpfiles.d/jcv-ci-heavy.conf'
REFUSAL_EVENTS = {'fence-present': 'cleanup-fenced', 'intent-present': 'recovery-required'}


def fence_module():
    """The sealed sibling in a bundle, or the reviewed checkout copy for agent work."""
    here = Path(__file__).resolve()
    for candidate in [here.with_name('ci_fence.py'), here.parent.parent / 'deploy/actions-runner/ci_fence.py']:
        if candidate.is_file():
            loaded = sys.modules.get('ci_fence')
            if loaded is not None and Path(getattr(loaded, '__file__', '')).resolve() == candidate:
                return loaded  # One module: the consumer's gate raises the same Refused class.
            import importlib.util  # lazily: keep startup (signal handlers) as fast as before
            spec = importlib.util.spec_from_file_location('ci_fence', candidate)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            sys.modules.setdefault('ci_fence', module)
            return module
    raise RuntimeError('persistent fence gate is unavailable')


def fence_layout(fence, args, fd):
    lock = str(Path(args.lock))
    state = str(Path(getattr(args, 'state_dir', DEFAULT_STATE)))
    owner = os.fstat(fd).st_uid
    if lock == DEFAULT_LOCK and owner != 0:
        raise fence.Refused('fence-state', 'the shared slot lock must be root owned')
    # Production paths are trusted from /; a caller-chosen fixture from its own parent.
    anchor = '/' if state == DEFAULT_STATE else str(Path(state).parent)
    return fence.Layout(root=anchor, trusted_uid=owner, lock=lock, state_dir=state,
                        boot_id_path='/proc/sys/kernel/random/boot_id')

def persistent_fence_required(args, gate=None):
    """The root-installed marker or any persistent state makes admission mandatory.

    Only an ordinary command on the default unmanaged host retains the old /run
    lock contract. Inaccessible paths count as present; missing admission never
    disables a fence on a managed host. Explicit fixture paths always use it.
    """
    if gate is not None or args.unit or args.lock != DEFAULT_LOCK or \
            str(getattr(args, 'state_dir', DEFAULT_STATE)) != DEFAULT_STATE:
        return True
    for path in (DEFAULT_STATE, DEFAULT_FENCE_MARKER):
        try:
            os.lstat(path)
        except FileNotFoundError:
            continue
        except OSError:
            return True
        return True
    return False


def emit(event, **fields):
    try:
        print(json.dumps({"event": event, "pid": os.getpid(),
                          "monotonic": time.monotonic(), **fields}),
              file=sys.stderr, flush=True)
    except OSError:
        # Losing an observer pipe must not lose the task cleanup/lease.
        sys.stderr = open(os.devnull, 'w')


def managed_command(unit, uid, supplied):
    if uid != 0 or not re.fullmatch(r'jcv-heavy-task-[a-z0-9-]{1,80}\.service', unit):
        raise RuntimeError('a root controller and a dedicated task unit are required')
    if supplied:
        raise ValueError('managed commands are constructed by the controller')
    return ['/usr/bin/systemctl', 'start', '--wait', unit]


def unit_state(unit):
    result = subprocess.run(['/usr/bin/systemctl', 'show', unit,
                             '--property=ActiveState,ControlGroup,LoadState'],
                            capture_output=True, text=True, timeout=5)
    fields = dict(x.split('=', 1) for x in result.stdout.splitlines() if '=' in x)
    if result.returncode or fields.get('LoadState') != 'loaded' or 'ControlGroup' not in fields:
        raise RuntimeError('unknown unit state')
    return fields


def group_empty(group):
    if not group:
        return True  # Only accepted together with observed inactive/failed.
    if not group.startswith('/') or '..' in Path(group).parts:
        raise RuntimeError('invalid cgroup path')
    events = Path('/sys/fs/cgroup') / group.lstrip('/') / 'cgroup.events'
    if not events.exists():
        return True  # Removed cgroup, after systemd stop, has no descendants.
    values = dict(x.split() for x in events.read_text().splitlines())
    if 'populated' not in values:
        raise RuntimeError('unknown cgroup population')
    return values['populated'] == '0'


def stop_unit(unit):
    """The trusted controller stays outside the low-UID task cgroup."""
    # Failure/unknown is not evidence of cleanup. Keep the lease for recovery.
    while True:
        try:
            before = unit_state(unit)
            result = subprocess.run(['/usr/bin/systemctl', 'stop', unit],
                                    capture_output=True, timeout=20)
            state = unit_state(unit)
            if result.returncode == 0 and group_empty(before['ControlGroup']) and \
                    group_empty(state['ControlGroup']) and \
                    state['ActiveState'] in ['inactive', 'failed']:
                return
        except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired):
            pass
        emit('cleanup-blocked', unit=unit)
        time.sleep(1)


def drain(child, unit, grace=3):
    """Managed units cover setsid writers; ordinary mode covers its group only."""
    def remaining():
        try:
            os.killpg(child.pid, 0)
            return [child.pid]
        except ProcessLookupError:
            return []
        except PermissionError:
            return [child.pid]  # Known/possible writer; never treat EPERM as gone.

    for sig in [signal.SIGTERM, signal.SIGKILL]:
        try:
            os.killpg(child.pid, sig)
        except (ProcessLookupError, PermissionError):
            pass
        until = time.monotonic() + grace
        while time.monotonic() < until:
            child.poll()  # reap the leader before checking the group
            if not remaining():
                if unit:
                    stop_unit(unit)
                return
            time.sleep(0.05)
    # Never release a lease while a writer might still be alive.
    emit('cleanup-blocked')
    while remaining():
        child.poll()
        time.sleep(0.2)


def run(args, finalize=None, recover=None, gate=None):
    cleanup_task = getattr(args, 'cleanup_task', None)
    if cleanup_task is not None and (os.geteuid() != 0 or not args.unit or
            not re.fullmatch('[a-z0-9-]{8,48}', cleanup_task) or
            args.unit != 'jcv-heavy-task-' + cleanup_task + '.service' or
            finalize is None or recover is None):
        raise ValueError('integrated cleanup requires the trusted root consumer')
    if args.unit:
        args.command = managed_command(args.unit, os.geteuid(), args.command)
    elif not args.command:
        raise ValueError('a command after -- is required')
    fd = os.open(args.lock, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError('lock must be an existing regular file')
        interrupted = []

        def stop(sig, _frame):
            interrupted.append(sig)

        for sig in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP,
                    signal.SIGQUIT, signal.SIGUSR1, signal.SIGUSR2]:
            signal.signal(sig, stop)
        deadline = time.monotonic() + args.wait
        emit('waiting', source=args.source)
        while True:
            if interrupted:
                return 128 + interrupted[0]
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    emit('wait-timeout', source=args.source)
                    return 75
                time.sleep(0.05)
        fence = fence_module()
        try:
            required = persistent_fence_required(args, gate)
            if required:
                layout = fence_layout(fence, args, fd)
            else:
                layout = fence.Layout(root='/', trusted_uid=os.fstat(fd).st_uid, lock=args.lock,
                                      state_dir=str(Path(args.lock).parent),
                                      boot_id_path='/proc/sys/kernel/random/boot_id')
            if gate is not None:
                gate(fd)  # trusted root consumer: exact claim and allocation inventory
            elif args.unit:
                state, _ = fence.check_entry(layout, fd)
                if state['claim'] is not None:
                    raise fence.Refused('claim-busy', 'managed agent work never overlaps a CI claim')
            elif required:
                fence.check_ordinary(layout, fd)
        except fence.Refused as refusal:
            emit(REFUSAL_EVENTS.get(refusal.code, 'fence-refused'), source=args.source, code=refusal.code)
            return 2
        # This root-owned intent survives SIGKILL/OOM and reboots (persistent
        # private directory). A successor first drains the previous unit while
        # holding the same kernel lock, before admission.
        cleanup_fence = layout.fence
        fenced = os.path.lexists(cleanup_fence)
        if fenced and recover is None:
            emit('cleanup-fenced', source=args.source)
            return 2  # Only the root cleanup entrypoint can reconcile this fence.
        intent = layout.intent
        if fenced and not intent.exists():
            recover(None, fd)  # Trusted consumer validates the fence's fixed schema.
            if cleanup_fence.exists() or cleanup_fence.is_symlink():
                raise RuntimeError('cleanup fence remains after recovery')
        # lexists: a non-root reader cannot stat the 0700 private directory (EACCES);
        # for it the published admission above already decided. Root sees the file.
        if os.path.lexists(intent):
            if os.geteuid() != 0:
                raise RuntimeError('a root controller must recover the previous task')
            try:
                info = intent.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
                    raise ValueError('unprotected controller intent')
                pending = json.loads(intent.read_text())
                managed_command(pending['unit'], 0, [])
                if set(pending) not in [{'unit'}, {'unit', 'cleanupTask'}]:
                    raise ValueError('unknown controller intent')
                if 'cleanupTask' in pending and (not isinstance(pending['cleanupTask'], str) or
                        not re.fullmatch('[a-z0-9-]{8,48}', pending['cleanupTask']) or
                        pending['unit'] != 'jcv-heavy-task-' + pending['cleanupTask'] + '.service'):
                    raise ValueError('cleanup identity differs')
            except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                emit('recovery-blocked')
                return 2  # Preserve intent; refusal must still be cancellable.
            emit('recovering', unit=pending['unit'])
            if 'cleanupTask' in pending:
                if recover is None:
                    emit('recovery-required', source=args.source)
                    return 2  # An ordinary/root fixture cannot erase cleanup intent.
                recover(pending['cleanupTask'], fd)
                if intent.exists():
                    raise RuntimeError('recovery did not finish allocation cleanup')
            else:
                if fenced:
                    emit('cleanup-fenced', source=args.source)
                    return 2
                stop_unit(pending['unit'])
                intent.unlink()
                fence.refresh_admission(layout)
        if args.unit:
            fence.block_admission(layout, 'managed-intent')  # deny before the intent exists
            temp = intent.with_suffix('.tmp')
            with temp.open('x') as file:
                os.chmod(temp, 0o600)
                json.dump({'unit': args.unit, **({'cleanupTask': cleanup_task} if cleanup_task else {})}, file)
                file.flush()
                os.fsync(file.fileno())
            os.replace(temp, intent)
            directory = os.open(intent.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        emit('acquired', source=args.source)
        # Never hand the CI task the controller's lock descriptor.
        child = subprocess.Popen(args.command, start_new_session=True,
                                 pass_fds=() if args.unit else (fd,))
        deadline = time.monotonic() + args.timeout
        code = 2
        try:
            while child.poll() is None and not interrupted and time.monotonic() < deadline:
                time.sleep(0.05)
            if interrupted:
                code = 128 + interrupted[0]
            elif child.poll() is None:
                emit('command-timeout', source=args.source)
                code = 124
            else:
                code = child.returncode
                if code < 0:
                    code = 128 - code
        finally:
            drain(child, args.unit)
            if finalize is not None:
                finalize(fd, code)
            elif args.unit:
                intent.unlink()
                fence.refresh_admission(layout)
        emit('released', source=args.source, exitCode=code)
        return code
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=['ci', 'agent'], required=True)
    parser.add_argument('--lock', default=DEFAULT_LOCK)
    parser.add_argument('--state-dir', default=DEFAULT_STATE,
                        help='persistent root fence directory (fixtures only change it)')
    parser.add_argument('--wait', type=float, default=900)
    parser.add_argument('--timeout', type=float, default=7200)
    parser.add_argument('--unit', help='root controller stops this dedicated system.slice unit before releasing')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command[:1] == ['--']:
        args.command = args.command[1:]
    if args.wait < 0 or args.timeout <= 0:
        parser.error('wait must be nonnegative and timeout positive')
    try:
        return run(args)
    except (OSError, ValueError, RuntimeError) as error:
        # Paths/errors may contain private information; no command/env logging.
        emit('refused', reason=type(error).__name__)
        return 2


if __name__ == '__main__':
    sys.exit(main())

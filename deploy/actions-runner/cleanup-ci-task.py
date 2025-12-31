#!/usr/bin/env python3
"""Bounded root cleanup of one prepared or partially prepared heavy task.

Holds the shared slot lock and the task directory lock. Before anything is
stopped, reset or removed it proves the task unit is this allocation's (file,
hash, load path, no drop-ins) and durably writes a cleanup fence next to the
persistent fence directory (ci_fence: /var/lib/jcv-ci/heavy/private, which a
reboot does not clear); with-heavy-slot.py refuses every command while that
fence exists, and ordinary work also sees the published admission denial.
It then stops only the exact task unit, confirms from outside the task cgroup
that it and the task UID are empty, unmounts or detaches only this task's loop
image, and only then deletes this allocation's unit and files (allocation
journal last). The fence goes only after all of that: a blocked, failed or
killed run keeps it, and only a rerun for the same task can clear it.
"""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import struct
import subprocess
import sys
import time
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import ci_fence  # noqa: E402


TASKS = Path('/var/lib/jcv-ci/tasks')
LOCK = Path('/run/jcv-heavy/slot.lock')
UNIT_DIR = Path('/etc/systemd/system')
# Search path entries that shadow or extend UNIT_DIR, even before a reload.
OTHER_UNIT_DIRS = [Path('/etc/systemd/system.control'), Path('/run/systemd/system.control'),
                   Path('/run/systemd/transient'), Path('/run/systemd/system')]
CGROUP = Path('/sys/fs/cgroup')
PROC = Path('/proc')
LOOPS = Path('/sys/block')
DEV = Path('/dev')
TRUST_ANCHOR = Path('/')
TRUSTED_UID = 0
TASK_ACCOUNT = 'jcv-ci-task'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'}
# Entries prepare/run-ci-task may leave (*.new: prepare's persist() before its
# rename). Anything else is unknown and stays.
TASK_FILES = ['disk.img', 'prepared.json', 'terminal.json', 'allocation.new', 'prepared.new']
POLICY_FILES = {'admission.json', 'task.json', 'probe.py'}
ALLOCATION_KEYS = {'schemaVersion', 'task', 'unit', 'root', 'image', 'bundle', 'unitSha256'}
SHOWN = ['LoadState', 'ActiveState', 'SubState', 'Result', 'ExecMainStatus', 'InvocationID',
         'ControlGroup', 'FragmentPath', 'DropInPaths', 'NeedDaemonReload']
LOOP_SETTLE = 5  # seconds for loop autoclear to follow a umount before an explicit detach
LOOP_CLR_FD = 0x4C01
LOOP_GET_STATUS64 = 0x4C05
LOOP_INFO64 = struct.Struct('=QQQQQIIII64s64s32sQQ')  # <linux/loop.h> struct loop_info64


class Blocked(Exception):
    """Unsafe or unknown state: everything not yet removed stays."""


def _protected(info):
    return info.st_uid == TRUSTED_UID and not info.st_mode & 0o022


def _remaining(deadline):
    left = deadline - time.monotonic()
    if left <= 0:
        raise Blocked('cleanup budget exhausted')
    return left


def _execute(argv, timeout):
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout, env=ENV,
                          stdin=subprocess.DEVNULL)


def _systemctl(deadline, *args, cap=30):
    return _execute(['/usr/bin/systemctl', *args], min(cap, _remaining(deadline)))


def _show(unit, deadline):
    result = _systemctl(deadline, 'show', unit, '--property=' + ','.join(SHOWN), cap=10)
    fields = dict(x.split('=', 1) for x in result.stdout.splitlines() if '=' in x)
    if result.returncode or not {'LoadState', 'ActiveState', 'ControlGroup'} <= set(fields):
        raise Blocked('unknown unit state')
    return fields


def _group_empty(group):
    if not group:
        return True
    if not group.startswith('/') or '..' in Path(group).parts:
        raise Blocked('invalid cgroup path')
    events = CGROUP / group.lstrip('/') / 'cgroup.events'
    try:
        text = events.read_text()
    except FileNotFoundError:
        return True  # systemd removed the cgroup after its last process left.
    values = dict(x.split(None, 1) for x in text.splitlines() if x.strip())
    if values.get('populated') not in ['0', '1']:
        raise Blocked('unknown cgroup population')
    return values['populated'] == '0'


def _task_processes(uid):
    """Any live (non-zombie) process of the shared task UID, host wide."""
    found = []
    for entry in PROC.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            text = (entry / 'status').read_text()
        except (FileNotFoundError, ProcessLookupError):
            continue  # exited while scanning
        fields = dict(x.split(':', 1) for x in text.splitlines() if ':' in x)
        if fields.get('State', '').split()[:1] == ['Z']:
            continue  # a zombie cannot write or pin a mount
        if 'Uid' not in fields or str(uid) in fields['Uid'].split():
            found.append(int(entry.name))
    return found


def _mounts():
    rows = []
    for line in (PROC / 'self/mountinfo').read_text().splitlines():
        head, _, tail = line.partition(' - ')
        fields = head.split()
        point = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m.group(1), 8)), fields[4])
        rows.append({'point': point, 'device': fields[2], 'source': tail.split()[1]})
    return rows


def _loop_backings():
    backings = {}
    for device in LOOPS.glob('loop*'):
        try:
            backings['/dev/' + device.name] = (device / 'loop/backing_file').read_text().rstrip('\n')
        except FileNotFoundError:
            continue  # unattached loop device
    return backings


def _wait(deadline, condition):
    while not condition():
        time.sleep(min(0.2, _remaining(deadline)))


def _read_protected(path, limit, dir_fd=None):
    """Bytes and identity of a root protected regular file, never via a symlink."""
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dir_fd)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not _protected(info) or info.st_size > limit:
            raise Blocked('expected a root protected regular file')
        chunks = []
        while chunk := os.read(fd, 65536):
            chunks.append(chunk)
    finally:
        os.close(fd)
    data = b''.join(chunks)
    if len(data) > limit:
        raise Blocked('protected file grew while reading')
    return data, info


def _parse(data):
    try:
        return json.loads(data)
    except ValueError:
        raise Blocked('incomplete or unreadable journal bytes are kept') from None


def _read_json(path, dir_fd=None, limit=65536):
    data, _ = _read_protected(path, limit, dir_fd)
    return _parse(data), hashlib.sha256(data).hexdigest()


def _read_draft(name, dir_fd):
    """A persist() temporary counts only when its bytes are complete, as prepare writes them."""
    data, _ = _read_protected(name, 1 << 20, dir_fd)
    value = _parse(data)
    if data != (json.dumps(value, sort_keys=True) + '\n').encode():
        raise Blocked('temporary journal is incomplete')
    return value, hashlib.sha256(data).hexdigest()


def _locked(path, flags, message, fd=None):
    """Exclusive lock on path's current inode; a caller's held fd is reused, not closed."""
    borrowed = fd is not None
    if not borrowed:
        fd = os.open(path, flags | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        if not _protected(info):
            raise Blocked(message + ' is not root protected')
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Blocked(message + ' is busy; a live holder is never taken over') from None
        # The lock must still be the inode every controller opens by path.
        again = os.lstat(path)
        if (again.st_dev, again.st_ino) != (info.st_dev, info.st_ino):
            raise Blocked(message + ' was replaced')
        return fd, info
    except BaseException:
        if not borrowed:
            os.close(fd)
        raise


def _fence_paths():
    # Persistent (not /run): a reboot keeps the fence until this cleaner clears it.
    layout = ci_fence.DEFAULT
    return layout.fence, layout.fence.with_suffix('.tmp')


def _fence_body(task_id, unit):
    return (json.dumps({'schemaVersion': 1, 'task': task_id, 'unit': unit}, sort_keys=True) + '\n').encode()


def _fence_matches(task_id, unit):
    """True when an earlier run for this task left its fence; any other fence stays and blocks."""
    fence, _ = _fence_paths()
    if not os.path.lexists(fence):
        return False
    data, _ = _read_protected(fence, 4096)
    if data != _fence_body(task_id, unit):
        raise Blocked('another cleanup fence is pending')
    return True


def _enter_fence(task_id, unit, recovering, result):
    fence, draft = _fence_paths()
    if os.path.lexists(draft):
        # Only a cleanup holding this same lock writes the draft, and nothing is
        # mutated before its link: a leftover is a killed run's unused draft.
        _read_protected(draft, 4096)
        os.unlink(draft)
        result['staleFenceDraftRemoved'] = True
    # Deny ordinary heavy work before the fence exists, never after it.
    ci_fence.block_admission(ci_fence.DEFAULT, 'cleanup-fence')
    if not recovering:
        body = _fence_body(task_id, unit)
        fd = os.open(draft, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            os.fchmod(fd, 0o600)
            view = memoryview(body)
            while view:
                view = view[os.write(fd, view):]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.link(draft, fence)  # complete or absent; EEXIST instead of overwriting
        os.unlink(draft)
    _fsync_dir(fence.parent)
    result['fence'] = {'path': str(fence), 'recovered': recovering, 'cleared': False}


def _leave_fence(task_id, unit, result):
    fence, _ = _fence_paths()
    data, _ = _read_protected(fence, 4096)
    if data != _fence_body(task_id, unit):
        raise Blocked('cleanup fence changed during cleanup')
    os.unlink(fence)
    _fsync_dir(fence.parent)
    result['fence']['cleared'] = True


def _valid_allocation(allocation, task, task_id, unit):
    if not isinstance(allocation, dict) or set(allocation) != ALLOCATION_KEYS or \
            type(allocation['schemaVersion']) is not int or allocation['schemaVersion'] != 1:
        raise Blocked('unknown allocation schema')
    expected = {'task': task_id, 'unit': unit, 'root': str(task / 'root'),
                'image': str(task / 'disk.img')}
    if any(allocation[key] != value for key, value in expected.items()):
        raise Blocked('allocation belongs to another task')
    bundle = allocation['bundle']
    if not isinstance(bundle, str) or not re.fullmatch(r'/[/a-zA-Z0-9._-]+', bundle) or \
            '..' in Path(bundle).parts or Path(bundle).is_relative_to(TASKS):
        raise Blocked('allocation bundle is not a separate absolute path')
    if allocation['unitSha256'] is not None and \
            not re.fullmatch('[0-9a-f]{64}', str(allocation['unitSha256'])):
        raise Blocked('allocation unit hash is malformed')
    return allocation


def _allocation(task_fd, task, task_id, unit):
    try:
        allocation, digest = _read_json('allocation.json', dir_fd=task_fd)
        source = 'allocation.json'
    except FileNotFoundError:
        names = set(os.listdir(task_fd))
        if names - {'allocation.new'}:
            raise Blocked('task directory has content but no allocation journal') from None
        if not names:
            return None, None, None  # prepare stopped before its first journal write
        # prepare's first persist() stopped before its rename: nothing else exists yet.
        allocation, digest = _read_draft('allocation.new', task_fd)
        source = 'allocation.new'
        if _valid_allocation(allocation, task, task_id, unit)['unitSha256'] is not None:
            raise Blocked('a first allocation journal cannot name a unit hash')
    return _valid_allocation(allocation, task, task_id, unit), digest, source


def _check_drafts(task_fd, task, task_id, unit, allocation, source):
    """Every persist() temporary must be complete and continue this allocation, or it stays."""
    names = set(os.listdir(task_fd))
    if 'allocation.new' in names and source == 'allocation.json':
        draft, _ = _read_draft('allocation.new', task_fd)
        _valid_allocation(draft, task, task_id, unit)
        # Only the second persist() overlaps an installed journal: None -> unit hash.
        if allocation['unitSha256'] is not None or draft['unitSha256'] is None or \
                any(draft[key] != allocation[key] for key in ALLOCATION_KEYS - {'unitSha256'}):
            raise Blocked('temporary allocation journal does not continue the installed one')
    if 'prepared.new' in names:
        draft, _ = _read_draft('prepared.new', task_fd)
        if allocation is None or allocation['unitSha256'] is None or not isinstance(draft, dict) or \
                draft.get('task') != task_id or draft.get('unit') != unit or \
                draft.get('root') != str(task / 'root') or draft.get('bundle') != allocation['bundle']:
            raise Blocked('temporary prepared receipt does not match this allocation')


def _image_identity(task_fd):
    try:
        info = os.lstat('disk.img', dir_fd=task_fd)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or not _protected(info):
        raise Blocked('task image is not a root protected regular file')
    return info.st_dev, info.st_ino


def _unit_identity(unit, allocation, deadline, result):
    """Prove the unit is this allocation's before anything stops, resets or removes it."""
    path = UNIT_DIR / unit
    state = _show(unit, deadline)
    if state.get('DropInPaths') or os.path.lexists(UNIT_DIR / (unit + '.d')) or any(
            os.path.lexists(directory / name) for directory in OTHER_UNIT_DIRS
            for name in [unit, unit + '.d']):
        raise Blocked('task unit has drop-ins or another definition')
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        info = None
    known = (state['LoadState'], state['ActiveState']) != ('not-found', 'inactive') or \
        bool(state.get('FragmentPath'))
    recorded = allocation['unitSha256'] if allocation else None
    if recorded is None:
        # prepare records the hash before it creates the unit: this one is not ours.
        if info is not None or known:
            raise Blocked('task unit exists without an allocation hash; never taken over')
        return None
    if info is None:
        if known:
            raise Blocked('task unit is loaded without its file')
        return None  # prepare stopped between its hash journal and the unit write
    loaded = state['LoadState'] == 'loaded'
    if state['LoadState'] not in ['loaded', 'not-found'] or \
            state.get('FragmentPath') != (str(path) if loaded else '') or \
            (not loaded and state['ActiveState'] != 'inactive'):
        raise Blocked('task unit is loaded from another path or state')
    if loaded and state.get('NeedDaemonReload') == 'yes':
        raise Blocked('loaded task unit differs from its file')
    data, opened = _read_protected(path, 1 << 20)
    if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino) or \
            hashlib.sha256(data).hexdigest() != recorded:
        raise Blocked('task unit drifted from its allocation')
    result['unitIdentity'] = {'unit': unit, 'sha256': recorded, 'loadState': state['LoadState']}
    return {'device': info.st_dev, 'inode': info.st_ino, 'sha256': recorded}


def _drain(unit, deadline, result):
    before = _show(unit, deadline)
    groups = {before['ControlGroup'], '/system.slice/' + unit}
    if (before['LoadState'], before['ActiveState']) != ('not-found', 'inactive'):
        while True:
            stopped = _systemctl(deadline, 'stop', unit, cap=30)
            state = _show(unit, deadline)
            groups.add(state['ControlGroup'])
            if stopped.returncode == 0 and state['ActiveState'] in ['inactive', 'failed']:
                break
            time.sleep(min(1, _remaining(deadline)))  # never sleep past the budget
    try:
        uid = pwd.getpwnam(TASK_ACCOUNT).pw_uid
    except KeyError:
        uid = None  # never created, so no task unit could have run as it
    _wait(deadline, lambda: all(_group_empty(x) for x in groups) and
          (uid is None or not _task_processes(uid)))
    state = _show(unit, deadline)
    if state['ActiveState'] not in ['inactive', 'failed'] or not _group_empty(state['ControlGroup']):
        raise Blocked('unit restarted during drain')
    result['unitState'] = {key: state.get(key) for key in SHOWN}
    result['drained'] = True
    return state


def _loop_rows():
    rows = {}
    for device in LOOPS.glob('loop*'):
        try:
            backing = (device / 'loop/backing_file').read_text().rstrip('\n')
        except FileNotFoundError:
            continue  # unattached loop device
        holders = device / 'holders'
        rows[device.name] = {'backing': backing, 'number': (device / 'dev').read_text().strip(),
                             'holders': sorted(os.listdir(holders)) if holders.is_dir() else [],
                             'partitions': sorted(x.name for x in device.glob(device.name + 'p*'))}
    return rows


def _detach_loop(name, number, image_id):
    """Identity check and LOOP_CLR_FD on one exclusive descriptor, so no reuse race."""
    # O_EXCL on a block device fails with EBUSY while it is mounted or claimed.
    fd = os.open(DEV / name, os.O_RDONLY | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        major, minor = (int(x) for x in number.split(':'))
        if not stat.S_ISBLK(info.st_mode) or info.st_rdev != os.makedev(major, minor):
            raise Blocked('loop device node differs from its sysfs entry')
        status = LOOP_INFO64.unpack(fcntl.ioctl(fd, LOOP_GET_STATUS64, bytes(LOOP_INFO64.size)))
        if (status[0], status[1]) != image_id:
            raise Blocked('loop device is not backed by this task image')
        fcntl.ioctl(fd, LOOP_CLR_FD)
    finally:
        os.close(fd)  # the kernel finishes the detach on this last close


def _detach_unmounted(image, image_id, result):
    """A loop backed by exactly this image, mounted nowhere and unclaimed (failed mount)."""
    mounted = {m['device'] for m in _mounts()} | {m['source'] for m in _mounts()}
    for name, row in sorted(_loop_rows().items()):
        if row['backing'] not in [image, image + ' (deleted)']:
            continue  # unrelated attachment: never touched
        if row['backing'] != image or image_id is None:
            raise Blocked('a loop device holds a deleted or unverifiable task image')
        if row['number'] in mounted or '/dev/' + name in mounted or row['holders'] or row['partitions']:
            raise Blocked('task image loop is mounted or claimed elsewhere')
        _detach_loop(name, row['number'], image_id)
        result['detachedLoops'].append('/dev/' + name)


def _unmount(task, image, image_id, deadline, result):
    prefix = str(task) + '/'
    root = str(task / 'root')

    def ours():
        return [m for m in _mounts() if m['point'] == str(task) or m['point'].startswith(prefix)]

    def attached():
        return [d for d, b in _loop_backings().items() if b in [image, image + ' (deleted)']]

    mounts = ours()
    if len(mounts) > 1 or any(m['point'] != root for m in mounts):
        raise Blocked('unexpected mount inside the task directory')
    loops = attached()
    if mounts:
        source = mounts[0]['source']
        if not re.fullmatch('/dev/loop[0-9]+', source) or source not in loops:
            raise Blocked('task root is not backed by this task image')
        if any(m['source'] in loops and m['point'] != root for m in _mounts()):
            raise Blocked('task image is also mounted elsewhere')
        # Never lazy (-l): a detached-but-busy mount would look gone.
        done = _execute(['/usr/bin/umount', '--no-canonicalize', root], min(30, _remaining(deadline)))
        if done.returncode:
            raise Blocked('umount of the task image failed')
        settle = min(deadline, time.monotonic() + LOOP_SETTLE)
        while attached() and time.monotonic() < settle:
            time.sleep(0.2)
        if attached() and not ours():
            _detach_unmounted(image, image_id, result)
    elif loops:
        _detach_unmounted(image, image_id, result)
    _wait(deadline, lambda: not ours() and not attached())
    result['unmounted'] = True


def _check_entry(dir_fd, name, kind):
    info = os.lstat(name, dir_fd=dir_fd)
    if stat.S_IFMT(info.st_mode) != kind or not _protected(info):
        raise Blocked('task entry is not a root protected ' +
                      ('directory' if kind == stat.S_IFDIR else 'regular file'))
    return info


def _open_dir(name, dir_fd):
    return os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=dir_fd)


def _remove_unit(unit, identity, state, deadline, result):
    path = UNIT_DIR / unit
    if os.path.lexists(UNIT_DIR / (unit + '.d')) or state.get('DropInPaths'):
        raise Blocked('task unit has drop-ins')
    if state.get('FragmentPath') not in ['', str(path)]:
        raise Blocked('task unit is loaded from another path')
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        info = None
    if identity is None:
        if info is not None:
            raise Blocked('task unit appeared during cleanup')
        if state['LoadState'] != 'not-found':
            raise Blocked('task unit is loaded without its file')
        return
    if info is None:
        raise Blocked('task unit vanished during cleanup')
    data, opened = _read_protected(path, 1 << 20)
    if (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino) or \
            (info.st_dev, info.st_ino) != (identity['device'], identity['inode']) or \
            hashlib.sha256(data).hexdigest() != identity['sha256']:
        raise Blocked('task unit drifted from its allocation')
    if state['ActiveState'] == 'failed' and _systemctl(deadline, 'reset-failed', unit).returncode:
        raise Blocked('reset-failed refused')
    os.unlink(path)
    _fsync_dir(UNIT_DIR)
    result['removedUnits'].append({'unit': unit, 'sha256': identity['sha256']})
    if _systemctl(deadline, 'daemon-reload').returncode:
        raise Blocked('daemon-reload after unit removal failed')
    after = _show(unit, deadline)
    if (after['LoadState'], after['ActiveState']) != ('not-found', 'inactive'):
        raise Blocked('task unit still loaded after removal')


def _fsync_dir(path, dir_fd=None):
    fd = _open_dir(path, dir_fd)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _remove_files(task_fd, allocation_digest, result):
    names = set(os.listdir(task_fd))
    unknown = names - set(TASK_FILES) - {'policy', 'root', 'allocation.json'}
    if unknown:
        result['unknownEntries'] = sorted(unknown)
        raise Blocked('unknown entries in the task directory')
    # Check everything first so an unknown entry never leaves a half-deleted task.
    plan = []
    policy_fd = None
    try:
        if 'policy' in names:
            _check_entry(task_fd, 'policy', stat.S_IFDIR)
            policy_fd = _open_dir('policy', task_fd)
            policy = set(os.listdir(policy_fd))
            if policy - POLICY_FILES:
                result['unknownEntries'] = sorted('policy/' + x for x in policy - POLICY_FILES)
                raise Blocked('unknown entries in the task policy')
            for name in sorted(policy):
                _check_entry(policy_fd, name, stat.S_IFREG)
        if 'root' in names:
            _check_entry(task_fd, 'root', stat.S_IFDIR)
            root_fd = _open_dir('root', task_fd)
            try:
                if os.listdir(root_fd):
                    raise Blocked('unmounted task root is not empty')
            finally:
                os.close(root_fd)
        for name in TASK_FILES:
            if name in names:
                _check_entry(task_fd, name, stat.S_IFREG)
                plan.append(name)
                if name.endswith(('.json', '.new')):
                    data, _ = _read_protected(name, 1 << 20, task_fd)
                    result['evidenceSha256'][name] = hashlib.sha256(data).hexdigest()
        if policy_fd is not None:
            for name in sorted(os.listdir(policy_fd)):
                os.unlink(name, dir_fd=policy_fd)
                result['removedFiles'].append('policy/' + name)
            os.rmdir('policy', dir_fd=task_fd)
    finally:
        if policy_fd is not None:
            os.close(policy_fd)
    if 'root' in names:
        os.rmdir('root', dir_fd=task_fd)
    for name in plan:
        os.unlink(name, dir_fd=task_fd)
        result['removedFiles'].append(name)
    os.fsync(task_fd)
    if 'allocation.json' in names:
        os.unlink('allocation.json', dir_fd=task_fd)  # journal last: a rerun resumes
        result['removedFiles'].append('allocation.json')
        result['evidenceSha256']['allocation.json'] = allocation_digest


def _cleanup(task_id, budget, deadline, result, held_lock_fd):
    result['stage'] = 'identity'
    if os.geteuid() != 0:
        raise Blocked('root controller required')
    if not isinstance(task_id, str) or not re.fullmatch('[a-z0-9-]{8,48}', task_id):
        raise Blocked('invalid task id')
    if not 0 < budget <= 90:
        raise Blocked('budget must be within 90 seconds')
    for kind in ['mnt', 'cgroup', 'pid']:
        # Unmount and cgroup readings mean nothing from a private namespace.
        if os.readlink(PROC / 'self/ns' / kind) != os.readlink(PROC / '1/ns' / kind):
            raise Blocked('controller is not in the host namespaces')
    for path in [TASKS, *TASKS.parents]:
        if not path.is_relative_to(TRUST_ANCHOR):
            break
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or not _protected(info):
            raise Blocked('task root is not root protected')
    info = LOCK.parent.lstat()
    if not stat.S_ISDIR(info.st_mode) or not _protected(info):
        raise Blocked('lock directory is not root protected')
    try:
        ci_fence.ensure_private(ci_fence.DEFAULT)
    except (OSError, ci_fence.Refused):
        raise Blocked('persistent fence directory is not root private') from None
    unit = 'jcv-heavy-task-' + task_id + '.service'
    task = TASKS / task_id

    result['stage'] = 'lease'
    # A caller already holding the slot (prepare's own rollback) passes its fd:
    # a second descriptor would conflict with it and refuse as busy.
    lock_fd, lock_info = _locked(LOCK, os.O_RDONLY, 'heavy slot lock', held_lock_fd)
    task_fd = tasks_fd = None
    try:
        result['lockInode'] = [lock_info.st_dev, lock_info.st_ino]
        recovering = _fence_matches(task_id, unit)
        intent = ci_fence.DEFAULT.intent  # same persistent path as with-heavy-slot.py
        if os.path.lexists(intent.with_suffix('.tmp')):
            raise Blocked('a controller intent write is incomplete')
        own_intent = None
        if os.path.lexists(intent):
            pending, own_intent = _read_json(intent, limit=4096)
            if pending not in [{'unit': unit}, {'unit': unit, 'cleanupTask': task_id}]:
                raise Blocked('another task intent is pending')
        try:
            task_fd, _ = _locked(task, os.O_RDONLY | os.O_DIRECTORY, 'task directory')
        except FileNotFoundError:
            task_fd = None
        result['stage'] = 'fence'
        # Nothing below runs unfenced: a blocked or killed run keeps every command out.
        _enter_fence(task_id, unit, recovering, result)
        result['stage'] = 'allocation'
        allocation = digest = image_id = None
        if task_fd is not None:
            allocation, digest, source = _allocation(task_fd, task, task_id, unit)
            _check_drafts(task_fd, task, task_id, unit, allocation, source)
            image_id = _image_identity(task_fd)
            result['allocation'] = allocation
            result['allocationSource'] = source
        result['stage'] = 'unit-identity'
        identity = _unit_identity(unit, allocation, deadline, result)
        result['stage'] = 'drain'
        state = _drain(unit, deadline, result)
        result['stage'] = 'unmount'
        _unmount(task, str(task / 'disk.img'), image_id, deadline, result)
        result['stage'] = 'intent'
        if own_intent is not None:
            # with-heavy-slot.py cannot recover an intent whose unit file is gone,
            # so a drained own intent goes before the unit, never after it.
            _, again = _read_json(intent, limit=4096)
            if again != own_intent:
                raise Blocked('intent changed during cleanup')
            os.unlink(intent)
            _fsync_dir(intent.parent)
            result['intentCleared'] = True
        result['stage'] = 'unit'
        _remove_unit(unit, identity, state, deadline, result)
        result['stage'] = 'files'
        if task_fd is None:
            result['alreadyAbsent'] = True
        else:
            _remove_files(task_fd, digest, result)
            tasks_fd = _open_dir(TASKS, None)
            os.rmdir(task_id, dir_fd=tasks_fd)
            os.fsync(tasks_fd)
        if time.monotonic() > deadline:
            raise Blocked('cleanup finished after its budget')  # fence stays; a rerun clears it
        result['stage'] = 'fence-clear'
        _leave_fence(task_id, unit, result)
        result['stage'] = 'done'
        try:
            admission = ci_fence.refresh_admission(ci_fence.DEFAULT)
            result['admission'] = None if admission is None else admission['reason']
        except (OSError, ci_fence.Refused) as error:
            result['admission'] = 'refresh-failed:' + type(error).__name__  # the earlier deny stays
    finally:
        for fd in [tasks_fd, task_fd, None if held_lock_fd is not None else lock_fd]:
            if fd is not None:
                os.close(fd)


def stop_owned_unit(task_id, budget=30):
    """Ask systemd to stop only this allocation's identity-checked unit; removes nothing.

    The watchdog and gateway use it after they durably committed DRAINING. The
    observer that holds the slot still does terminal, drain and cleanup.
    """
    result = {'task': task_id, 'stopped': False}
    if os.geteuid() != 0 or not isinstance(task_id, str) or not re.fullmatch('[a-z0-9-]{8,48}', task_id):
        raise Blocked('root controller and valid task id required')
    deadline = time.monotonic() + budget
    unit = 'jcv-heavy-task-' + task_id + '.service'
    task = TASKS / task_id
    tasks_fd = _open_dir(TASKS, None)
    try:
        task_fd = _open_dir(task_id, tasks_fd)
    except FileNotFoundError:
        task_fd = None
    finally:
        os.close(tasks_fd)
    try:
        allocation = None
        if task_fd is not None:
            allocation, _, _ = _allocation(task_fd, task, task_id, unit)
        identity = _unit_identity(unit, allocation, deadline, result)
    finally:
        if task_fd is not None:
            os.close(task_fd)
    if identity is None:
        result['reason'] = 'no owned unit'
        return result
    stopped = _systemctl(deadline, 'stop', '--no-block', unit, cap=10)
    result.update(stopped=stopped.returncode == 0, unit=unit)
    return result


def cleanup_task(task_id, budget=90, held_lock_fd=None):
    started = time.monotonic()
    result = {'task': task_id, 'drained': False, 'unmounted': False, 'removedUnits': [],
              'removedFiles': [], 'detachedLoops': [], 'evidenceSha256': {}, 'fence': None,
              'elapsedSeconds': 0.0, 'cleanupPassed': False}
    try:
        _cleanup(task_id, budget, started + budget, result, held_lock_fd)
        result['cleanupPassed'] = True
    except Exception as error:  # fail closed: whatever is not yet removed stays
        result['blocked'] = {'stage': result.get('stage'), 'error': type(error).__name__,
                             'reason': str(error) if isinstance(error, Blocked) else None}
    result['elapsedSeconds'] = round(time.monotonic() - started, 3)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task', required=True)
    parser.add_argument('--budget', type=float, default=90)
    args = parser.parse_args()
    receipt = cleanup_task(args.task, args.budget)
    print(json.dumps(receipt, indent=2))
    raise SystemExit(0 if receipt['cleanupPassed'] else 2)

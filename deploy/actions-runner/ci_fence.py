"""Persistent root fence for the shared heavy slot (CI claims and agent work).

The kernel flock on /run/jcv-heavy/slot.lock still serializes heavy work, but
/run is cleared by every boot. Admission authority therefore lives in a
root-owned state under /var/lib/jcv-ci/heavy/private (0700, records 0600): the
root epoch, boot id, lock inode, controller intent, cleanup fence and the one
CI claim with its phase. Every entry reads it; a missing, foreign-boot,
quarantined or fenced state refuses. Only the reconciler issues a new epoch,
after an exact inventory (tasks, task units, loops, mounts, intent, fence) is
empty on the current boot. Non-root heavy work reads a derived public summary
that is published fail-closed: deny before a mutation, allow only after it.

Lock order is slot -> state. A state-lock holder only ever tries the slot with
LOCK_NB, so the two locks cannot deadlock. Deadlines use CLOCK_BOOTTIME and are
compared only on the boot that recorded them.
"""

import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import time
from datetime import datetime, timezone

SCHEMA = 1
LEASE_SECONDS = 60
CLAIM_SECONDS = 3 * 3600
RUN_SLACK_SECONDS = 60
MAX_RUN_SECONDS = 7200
MAX_GENERATIONS = 3
HISTORY_LIMIT = 64
MAX_JSON_DEPTH = 64  # State/claim fixtures reach four container levels.
STATE_LOCK_WAIT = 30
PHASES = ('CLAIMED', 'PREPARING', 'PREPARED', 'RUNNING', 'FENCED_RUNNING', 'TERMINAL', 'DRAINING', 'CLEAN')
RENEWABLE = ('CLAIMED', 'PREPARING', 'PREPARED', 'RUNNING')
LEASED = RENEWABLE
TRANSITIONS = {
    'CLAIMED': {'PREPARING', 'DRAINING', 'CLEAN'},
    'PREPARING': {'PREPARED', 'DRAINING', 'CLEAN'},
    'PREPARED': {'RUNNING', 'DRAINING'},
    'RUNNING': {'FENCED_RUNNING', 'TERMINAL', 'DRAINING'},
    'FENCED_RUNNING': {'TERMINAL', 'DRAINING'},
    'TERMINAL': {'CLEAN', 'DRAINING'},
    'DRAINING': {'CLEAN'},
    'CLEAN': set(),
}
TASK = re.compile('[a-z0-9-]{8,48}')
HEX64 = re.compile('[0-9a-f]{64}')
BOOT = re.compile('[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
KEY_FIELDS = ('repositoryId', 'runId', 'runAttempt', 'jobId', 'checkRunId')
STATE_KEYS = {'schemaVersion', 'revision', 'rootEpoch', 'bootId', 'bootReconciled', 'lockIdentity',
              'highestControllerGeneration', 'quarantine', 'claim', 'lastOpId', 'updatedUtc'}
CLAIM_KEYS = {'key', 'keyDigest', 'kind', 'task', 'runnerName', 'labels', 'claimGeneration',
              'controllerGeneration', 'rootEpoch', 'bootId', 'seq', 'phase', 'phaseHistory',
              'leaseDeadline', 'claimDeadline', 'runDeadline', 'maxRunSeconds', 'pins', 'p2Baseline',
              'observerUnit', 'drainReason', 'workerObserved', 'terminal', 'cleanup', 'outcome',
              'evidenceIncomplete', 'lastOpId', 'lastRenewOpId', 'runnerId'}
ADMISSION_KEYS = {'schemaVersion', 'bootId', 'lockIdentity', 'admit', 'reason', 'revision'}


class Refused(Exception):
    """A gate refusal with a fixed machine code; nothing was changed by it."""

    def __init__(self, code, detail=''):
        super().__init__(code + (': ' + detail if detail else ''))
        self.code = code
        self.detail = detail


class Layout:
    """Every path the fence reads; tests substitute a disposable root."""

    def __init__(self, root='/', trusted_uid=0, lock=None, state_dir=None, boot_id_path=None):
        base = Path(root)
        self.root = base
        self.trusted_uid = trusted_uid
        self.lock = Path(lock) if lock is not None else base / 'run/jcv-heavy/slot.lock'
        self.state_dir = Path(state_dir) if state_dir is not None else base / 'var/lib/jcv-ci/heavy'
        self.jcv = base / 'var/lib/jcv-ci'
        self.tasks = self.jcv / 'tasks'
        self.receipts = self.jcv / 'task-receipts'
        self.release_status = self.jcv / 'release-status.json'
        self.artifacts = base / 'opt/jcv-ci/artifacts'
        self.unit_dir = base / 'etc/systemd/system'
        self.loops = base / 'sys/block'
        self.cgroup = base / 'sys/fs/cgroup'
        self.proc = base / 'proc'
        self.boot_id_path = Path(boot_id_path) if boot_id_path is not None else \
            base / 'proc/sys/kernel/random/boot_id'

    @property
    def admission(self):
        return self.state_dir / 'admission.json'

    @property
    def private(self):
        return self.state_dir / 'private'

    @property
    def state(self):
        return self.private / 'state.json'

    @property
    def state_lock(self):
        return self.private / 'state.lock'

    @property
    def intent(self):
        return self.private / 'slot.intent.json'

    @property
    def fence(self):
        return self.private / 'slot.cleanup.json'

    @property
    def ops(self):
        return self.private / 'ops'

    @property
    def boots(self):
        return self.private / 'boots'

    @property
    def keys(self):
        return self.private / 'keys'

    @property
    def watchdog(self):
        return self.private / 'watchdog.json'

    @property
    def gateway_policy(self):
        return self.private / 'gateway-policy.json'

    @property
    def watchdog_policy(self):
        return self.private / 'watchdog-policy.json'

    def journals(self):
        """Intent/fence and their drafts, plus the pre-move /run locations."""
        legacy = [self.lock.with_suffix(x) for x in ['.intent.json', '.intent.tmp', '.cleanup.json', '.cleanup.tmp']]
        return {'intent': self.intent, 'intentDraft': self.intent.with_suffix('.tmp'),
                'fence': self.fence, 'fenceDraft': self.fence.with_suffix('.tmp'),
                **{'legacy:' + path.name: path for path in legacy}}


DEFAULT = Layout()


def boottime():
    return time.clock_gettime(time.CLOCK_BOOTTIME)


def utc_now():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def check_json_depth(data):
    """Bound container nesting without recursion; strings do not add depth."""
    if isinstance(data, (bytes, bytearray)):
        data = data.decode(json.detect_encoding(data), 'surrogatepass')
    depth = 0
    in_string = escaped = False
    for char in data:
        if in_string:
            if escaped:
                escaped = False
            elif char == '\\':
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char in '[{':
            depth += 1
            if depth > MAX_JSON_DEPTH:
                raise ValueError('JSON nesting too deep')
        elif char in ']}':
            depth -= 1


def decode(data):
    """Strict JSON: duplicate keys and non-finite numbers are refused."""
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate JSON key')
            result[key] = value
        return result

    def constant(_):
        raise ValueError('non-finite JSON value')
    try:
        check_json_depth(data)
        return json.loads(data, object_pairs_hook=pairs, parse_constant=constant)
    except (RecursionError, UnicodeDecodeError):
        raise ValueError('unreadable JSON') from None


def current_boot(layout):
    value = layout.boot_id_path.read_text().strip()
    if not BOOT.fullmatch(value):
        raise Refused('boot-mismatch', 'unreadable boot id')
    return value


def protected(info, layout):
    return info.st_uid == layout.trusted_uid and not info.st_mode & 0o022


def check_ancestors(path, layout):
    """Each existing parent up to the trust anchor is a root protected directory."""
    for parent in Path(path).parents:
        info = os.lstat(parent)
        if not stat.S_ISDIR(info.st_mode) or not protected(info, layout):
            raise Refused('fence-state', 'unprotected ancestor ' + str(parent))
        if parent == layout.root:
            break


def read_protected(path, limit, layout, private=False):
    """Bytes of a root protected regular file, never through a symlink or hard link."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    except OSError as error:
        if error.errno == errno.ELOOP:
            raise Refused('fence-state', 'symlink refused: ' + Path(path).name) from None
        raise
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or not protected(info, layout) or info.st_nlink != 1 or \
                info.st_size > limit or private and info.st_mode & 0o077:
            raise Refused('fence-state', 'not a protected regular file: ' + Path(path).name)
        chunks = []
        while chunk := os.read(fd, 65536):
            chunks.append(chunk)
            if sum(map(len, chunks)) > limit:
                raise Refused('fence-state', 'protected file grew while reading')
    finally:
        os.close(fd)
    return b''.join(chunks)


def read_json(path, limit, layout, private=True):
    data = read_protected(path, limit, layout, private)
    try:
        return decode(data), sha256(data)
    except ValueError:
        raise Refused('fence-state', 'unreadable JSON ' + Path(path).name) from None


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write_fd(fd, data):
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]
    os.fsync(fd)


def write_atomic(path, data, mode):
    """Complete-or-absent replacement with the declared mode applied to the descriptor."""
    path = Path(path)
    temporary = path.with_name('.{}.{}.{}.new'.format(path.name, os.getpid(), os.urandom(4).hex()))
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        _write_fd(fd, data)
    except BaseException:
        os.close(fd)
        os.unlink(temporary)
        raise
    os.close(fd)
    os.replace(temporary, path)
    fsync_dir(path.parent)


def write_once(path, data, mode=0o600):
    """Permanent journal entry: never overwrites (EEXIST instead)."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, mode)
    try:
        os.fchmod(fd, mode)
        _write_fd(fd, data)
    finally:
        os.close(fd)
    fsync_dir(Path(path).parent)


def ensure_private(layout, create=False):
    """The public directory must exist (installed); the private one is 0700."""
    check_ancestors(layout.state_dir / 'x', layout)
    info = os.lstat(layout.state_dir)
    if not stat.S_ISDIR(info.st_mode) or not protected(info, layout):
        raise Refused('fence-state', 'state directory is not root protected')
    if create:
        for directory in [layout.private, layout.ops, layout.boots, layout.keys]:
            try:
                os.mkdir(directory, 0o700)
            except FileExistsError:
                pass
    for directory in [layout.private, layout.ops, layout.boots, layout.keys]:
        if not create and directory != layout.private and not os.path.lexists(directory):
            continue
        info = os.lstat(directory)
        if not stat.S_ISDIR(info.st_mode) or not protected(info, layout) or info.st_mode & 0o077:
            raise Refused('fence-state', 'private directory is not 0700 root')


class StateLock:
    """Exclusive flock on the persistent state.lock inode (never replaced)."""

    def __init__(self, layout, wait=STATE_LOCK_WAIT, create=False):
        self.layout = layout
        self.wait = wait
        self.create = create
        self.fd = None

    def __enter__(self):
        try:
            ensure_private(self.layout, self.create)
        except FileNotFoundError:
            raise Refused('fence-state-missing', 'persistent fence directory is absent') from None
        flags = os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC | (os.O_CREAT if self.create else 0)
        try:
            fd = os.open(self.layout.state_lock, flags, 0o600)
        except FileNotFoundError:
            raise Refused('fence-state-missing', 'state lock is absent') from None
        try:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or not protected(info, self.layout) or info.st_mode & 0o077:
                raise Refused('fence-state', 'state lock is not a private root file')
            deadline = time.monotonic() + self.wait
            while True:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                    break
                except BlockingIOError:
                    if time.monotonic() >= deadline:
                        raise Refused('state-busy', 'state lock wait exhausted') from None
                    time.sleep(0.02)
            again = os.lstat(self.layout.state_lock)
            if (again.st_dev, again.st_ino) != (info.st_dev, info.st_ino):
                raise Refused('fence-state', 'state lock was replaced')
        except BaseException:
            os.close(fd)
            raise
        self.fd = fd
        return self

    def __exit__(self, *_):
        os.close(self.fd)
        self.fd = None
        return False


def key_digest(key):
    return sha256(canonical({name: key[name] for name in KEY_FIELDS}))


def valid_key(key):
    return isinstance(key, dict) and set(key) == set(KEY_FIELDS) and all(
        type(key[name]) is int and 0 < key[name] <= 9007199254740991 for name in KEY_FIELDS)


def _integer(value, minimum=0):
    return type(value) is int and value >= minimum


def _deadline(value, optional=False):
    return optional and value is None or type(value) in (int, float) and value == value and abs(value) < 1e12


def validate_claim(claim):
    if not isinstance(claim, dict) or set(claim) != CLAIM_KEYS:
        raise Refused('fence-state', 'unknown claim schema')
    if not valid_key(claim['key']) or claim['keyDigest'] != key_digest(claim['key']) or \
            claim['kind'] != 'ci' or not isinstance(claim['task'], str) or not TASK.fullmatch(claim['task']) or \
            claim['phase'] not in PHASES or not BOOT.fullmatch(str(claim['bootId'])) or \
            not all(_integer(claim[name], 1) for name in ['claimGeneration', 'controllerGeneration', 'seq']) or \
            not _integer(claim['rootEpoch'], 1) or not isinstance(claim['phaseHistory'], list) or \
            not _deadline(claim['leaseDeadline']) or not _deadline(claim['claimDeadline']) or \
            not _deadline(claim['runDeadline'], True) or type(claim['evidenceIncomplete']) is not bool or \
            not _integer(claim['maxRunSeconds'], 60) or claim['maxRunSeconds'] > MAX_RUN_SECONDS or \
            claim['runnerId'] is not None and not _integer(claim['runnerId'], 1):
        raise Refused('fence-state', 'invalid claim fields')
    return claim


def validate_state(state):
    if not isinstance(state, dict) or set(state) != STATE_KEYS or state['schemaVersion'] != SCHEMA or \
            type(state['schemaVersion']) is not int or not _integer(state['revision'], 1) or \
            not _integer(state['rootEpoch']) or not BOOT.fullmatch(str(state['bootId'])) or \
            type(state['bootReconciled']) is not bool or not _integer(state['highestControllerGeneration']):
        raise Refused('fence-state', 'unknown or invalid state schema')
    lock = state['lockIdentity']
    if lock is not None and not (isinstance(lock, list) and len(lock) == 2 and all(_integer(x) for x in lock)):
        raise Refused('fence-state', 'invalid lock identity')
    if state['bootReconciled'] and lock is None:
        raise Refused('fence-state', 'reconciled boot without a lock identity')
    quarantine = state['quarantine']
    if quarantine is not None and not (isinstance(quarantine, dict) and isinstance(quarantine.get('reason'), str)):
        raise Refused('fence-state', 'invalid quarantine')
    if state['claim'] is not None:
        validate_claim(state['claim'])
    return state


def load_state(layout):
    """The validated state, or None when it was never created."""
    try:
        state, _ = read_json(layout.state, 1 << 20, layout)
    except FileNotFoundError:
        return None
    return validate_state(state)


def journal_present(layout):
    return {name: True for name, path in layout.journals().items() if os.path.lexists(path)}


def summary(layout, state, boot):
    """Admission for ordinary heavy work: only an idle, reconciled, unfenced current boot."""
    reason = None
    journals = journal_present(layout)
    if state is None:
        reason = 'state-missing'
    elif state['bootId'] != boot:
        reason = 'boot-mismatch'
    elif not state['bootReconciled']:
        reason = 'boot-unreconciled'
    elif state['quarantine'] is not None:
        reason = 'quarantined'
    elif state['claim'] is not None:
        reason = 'claim-active'
    elif any(name.startswith('fence') for name in journals):
        reason = 'cleanup-fence'
    elif journals:
        reason = 'intent-present'
    return {'schemaVersion': SCHEMA, 'bootId': boot, 'lockIdentity': state['lockIdentity'] if state else None,
            'admit': reason is None, 'reason': reason or 'admitted',
            'revision': state['revision'] if state else 0}


def publish(layout, value):
    write_atomic(layout.admission, canonical(value), 0o644)


def block_admission(layout, reason):
    """Deny ordinary work before a journal or task mutation; always safe to write."""
    if not os.path.isdir(layout.state_dir):
        return  # Absent summary already refuses every ordinary entry.
    try:
        boot = current_boot(layout)
    except (OSError, Refused):
        boot = '00000000-0000-0000-0000-000000000000'
    deny = {'schemaVersion': SCHEMA, 'bootId': boot, 'lockIdentity': None,
            'admit': False, 'reason': reason, 'revision': 0}
    try:
        with StateLock(layout):
            publish(layout, deny)
    except Refused as error:
        if error.code != 'fence-state-missing':
            raise
        publish(layout, deny)  # No private state can admit anything; deny stays correct.


def refresh_admission(layout):
    """Recompute after a journal removal; admits only from the authoritative state."""
    if not os.path.isdir(layout.state_dir):
        return None
    try:
        with StateLock(layout):
            value = summary(layout, load_state(layout), current_boot(layout))
            publish(layout, value)
            return value
    except Refused as error:
        if error.code == 'fence-state-missing':
            return None  # The earlier deny stays published.
        raise


def commit(layout, old, new, op_id=None):
    """Write the next revision; deny is published before, allow only after."""
    new = dict(new)
    new['revision'] = (old['revision'] if old else 0) + 1
    new['updatedUtc'] = utc_now()
    new['lastOpId'] = op_id if op_id is not None else (old or {}).get('lastOpId')
    validate_state(new)
    after = summary(layout, new, new['bootId'])
    if not after['admit']:
        publish(layout, after)
    write_atomic(layout.state, canonical(new), 0o600)
    if after['admit']:
        try:
            boot = current_boot(layout)
        except (OSError, Refused):
            boot = None
        publish(layout, summary(layout, new, boot) if boot else dict(after, admit=False, reason='boot-mismatch'))
    return new


def new_state(boot, epoch=0, quarantine=None):
    return {'schemaVersion': SCHEMA, 'revision': 0, 'rootEpoch': epoch, 'bootId': boot,
            'bootReconciled': False, 'lockIdentity': None, 'highestControllerGeneration': 0,
            'quarantine': quarantine, 'claim': None, 'lastOpId': None, 'updatedUtc': utc_now()}


def move(claim, phase, *, revision, op_id=None, reason=None, force=False):
    """A new claim dict in the next phase; illegal transitions refuse."""
    if not force and phase not in TRANSITIONS[claim['phase']]:
        raise Refused('phase', '{} -> {}'.format(claim['phase'], phase))
    claim = dict(claim)
    history = list(claim['phaseHistory'])[-(HISTORY_LIMIT - 1):]
    history.append({'phase': phase, 'revision': revision + 1, 'opId': op_id, 'utc': utc_now(), 'reason': reason})
    claim['phase'] = phase
    claim['phaseHistory'] = history
    if op_id is not None:
        claim['lastOpId'] = op_id
    return claim


def drain(state, reason, *, op_id=None, outcome=None, evidence_incomplete=None):
    """DRAINING with its reason recorded; CLEAN claims are never reopened."""
    claim = state['claim']
    if claim is None or claim['phase'] in ('DRAINING', 'CLEAN'):
        return state
    claim = move(claim, 'DRAINING', revision=state['revision'], op_id=op_id, reason=reason)
    claim['drainReason'] = reason
    if outcome is not None:
        claim['outcome'] = outcome
    if evidence_incomplete is not None:
        claim['evidenceIncomplete'] = evidence_incomplete
    return dict(state, claim=claim)


def _lines(path):
    try:
        return path.read_text().splitlines()
    except FileNotFoundError:
        return []


def mounts(layout):
    rows = []
    for line in _lines(layout.proc / 'self/mountinfo'):
        head, _, tail = line.partition(' - ')
        fields = head.split()
        if len(fields) < 5:
            continue
        point = re.sub(r'\\([0-7]{3})', lambda m: chr(int(m.group(1), 8)), fields[4])
        parts = tail.split()
        rows.append({'point': point, 'device': fields[2], 'source': parts[1] if len(parts) > 1 else ''})
    return rows


def inventory(layout):
    """Exact host inventory the reconciler must see empty before a new epoch."""
    tasks_prefix = str(layout.tasks) + '/'
    try:
        tasks = sorted(os.listdir(layout.tasks))
    except FileNotFoundError:
        tasks = []
    try:
        units = sorted(name for name in os.listdir(layout.unit_dir) if name.startswith('jcv-heavy-task-'))
    except FileNotFoundError:
        units = []
    loops = []
    for device in sorted(layout.loops.glob('loop*')):
        try:
            backing = (device / 'loop/backing_file').read_text().rstrip('\n')
        except FileNotFoundError:
            continue
        if backing.startswith(tasks_prefix):
            loops.append({'device': '/dev/' + device.name, 'backing': backing})
    points = sorted(row['point'] for row in mounts(layout)
                    if row['point'] == str(layout.tasks) or row['point'].startswith(tasks_prefix))
    return {'tasks': tasks, 'taskUnits': units, 'loops': loops, 'mounts': points,
            'journals': sorted(journal_present(layout))}


def inventory_clean(value, own_task=None):
    """Empty, or (for a run) exactly one task's own allocation and nothing else."""
    if value['journals']:
        return False
    if own_task is None:
        return not (value['tasks'] or value['taskUnits'] or value['loops'] or value['mounts'])
    own = str(own_task)
    unit = 'jcv-heavy-task-' + own + '.service'
    return value['tasks'] == [own] and set(value['taskUnits']) <= {unit} and all(
        '/' + own + '/' in row['backing'] for row in value['loops']) and all(
        '/' + own + '/' in point + '/' for point in value['mounts'])


def check_entry(layout, fd, state=None, boot=None):
    """Same-boot reconciled state whose recorded lock inode is the one held."""
    state = load_state(layout) if state is None else state
    if state is None:
        raise Refused('fence-state-missing', 'no persistent root state')
    boot = current_boot(layout) if boot is None else boot
    if state['bootId'] != boot:
        raise Refused('boot-mismatch')
    if not state['bootReconciled']:
        raise Refused('boot-unreconciled')
    held = os.fstat(fd)
    named = os.lstat(layout.lock)
    if state['lockIdentity'] != [held.st_dev, held.st_ino] or (named.st_dev, named.st_ino) != (held.st_dev, held.st_ino):
        raise Refused('lock-identity', 'slot lock inode differs from this boot receipt')
    if state['quarantine'] is not None:
        raise Refused('quarantined', state['quarantine']['reason'])
    return state, boot


SUMMARY_CODES = {'cleanup-fence': 'fence-present', 'intent-present': 'intent-present',
                 'managed-intent': 'intent-present'}


def check_ordinary(layout, fd):
    """Ordinary (often non-root) heavy work: the published admission for this boot and lock.

    The summary is mandatory; a reader that can also see the private journals
    (root, or a fixture) refuses on them directly as well.
    """
    held = os.fstat(fd)
    try:
        check_ancestors(layout.admission, layout)
        value = decode(read_protected(layout.admission, 4096, layout))
    except FileNotFoundError:
        raise Refused('fence-state-missing', 'no published admission') from None
    except ValueError:
        raise Refused('fence-state', 'unreadable admission') from None
    if not isinstance(value, dict) or set(value) != ADMISSION_KEYS or value['schemaVersion'] != SCHEMA:
        raise Refused('fence-state', 'admission schema')
    if value['bootId'] != current_boot(layout):
        raise Refused('boot-mismatch', 'admission belongs to another boot')
    if value['admit'] is not True:
        raise Refused(SUMMARY_CODES.get(value['reason'], 'not-admitted'), str(value['reason']))
    if value['lockIdentity'] != [held.st_dev, held.st_ino]:
        raise Refused('lock-identity', 'admission names another slot inode')
    for name, path in layout.journals().items():
        if os.path.lexists(path):  # False when the private directory is unreadable
            raise Refused('intent-present' if name.startswith('intent') or name.endswith('intent.json')
                          else 'fence-present', name)
    return value


def bound_claim(state, binding, task, boot, phases):
    """The claim named by an exact binding, in one of the expected phases."""
    claim = state['claim']
    if claim is None:
        raise Refused('claim-missing')
    if not isinstance(binding, dict) or set(binding) - {'keyDigest', 'rootEpoch', 'bootId', 'opId'} or \
            binding.get('keyDigest') != claim['keyDigest'] or binding.get('rootEpoch') != state['rootEpoch'] or \
            claim['rootEpoch'] != state['rootEpoch'] or binding.get('bootId') != boot or claim['bootId'] != boot:
        raise Refused('key-mismatch', 'binding does not name the current claim')
    if claim['task'] != task:
        raise Refused('key-mismatch', 'task differs from the claim')
    if claim['phase'] not in phases:
        raise Refused('phase', claim['phase'])
    return claim


def lease_valid(claim, now):
    return now <= claim['leaseDeadline'] and now <= claim['claimDeadline']


def begin_prepare(layout, fd, *, task, mode, binding=None, admission=None, admission_sha256=None,
                  runner_name=None, runner_id=None):
    """Inside prepare's slot lease, before any allocation: clean inventory and CLAIMED -> PREPARING."""
    with StateLock(layout):
        state, boot = check_entry(layout, fd)
        found = inventory(layout)
        if not inventory_clean(found):
            raise Refused('inventory-dirty', json.dumps(found, sort_keys=True))
        if mode != 'ci':
            if state['claim'] is not None or binding is not None:
                raise Refused('claim-busy', 'offline proof runs only without a CI claim')
            return None
        claim = bound_claim(state, binding, task, boot, ['CLAIMED'])
        if not lease_valid(claim, boottime()):
            raise Refused('lease-expired')
        key = claim['key']
        github = admission.get('github', {}) if isinstance(admission, dict) else {}
        if admission_sha256 != claim['pins'].get('admissionSha256') or \
                github.get('repository_id') != str(key['repositoryId']) or \
                github.get('run_id') != str(key['runId']) or github.get('run_attempt') != str(key['runAttempt']) or \
                admission.get('checkRunId') != str(key['checkRunId']):
            raise Refused('pins', 'admission does not bind the claimed job')
        if runner_name != claim['runnerName']:
            raise Refused('pins', 'JIT runner name differs from the claim')
        if not _integer(runner_id, 1) or runner_id > 9007199254740991:
            raise Refused('pins', 'JIT runner id (AgentId) is missing or invalid')
        claim = move(claim, 'PREPARING', revision=state['revision'], op_id=binding.get('opId'), reason='prepare')
        claim['runnerId'] = runner_id  # what a queued release's runner 404 must name
        commit(layout, state, dict(state, claim=claim), binding.get('opId'))
        return claim


def finish_prepare(layout, *, task, binding, prepared_sha256):
    """PREPARING -> PREPARED, only if nothing fenced the claim meanwhile."""
    with StateLock(layout):
        state = load_state(layout)
        boot = current_boot(layout)
        if state is None or state['bootId'] != boot or state['quarantine'] is not None:
            raise Refused('boot-mismatch', 'state changed during preparation')
        claim = bound_claim(state, binding, task, boot, ['PREPARING'])
        claim = move(claim, 'PREPARED', revision=state['revision'], op_id=binding.get('opId'),
                     reason='prepared:' + prepared_sha256)
        commit(layout, state, dict(state, claim=claim))


def fail_prepare(layout, *, task, binding, created, rollback_passed):
    """A refused/rolled back preparation ends the claim; an unknown rollback keeps it fenced."""
    with StateLock(layout):
        state = load_state(layout)
        if state is None or state['claim'] is None or state['claim']['task'] != task or \
                state['claim']['keyDigest'] != (binding or {}).get('keyDigest'):
            return None
        claim = state['claim']
        if claim['phase'] not in ('PREPARING', 'DRAINING'):
            return claim['phase']
        if (not created or rollback_passed) and not os.path.lexists(layout.tasks / task):
            claim = move(claim, 'CLEAN', revision=state['revision'], reason='prepare-failed')
            claim['outcome'] = claim['outcome'] or 'prepare-failed'
            claim['cleanup'] = {'cleanupPassed': True, 'receiptSha256': None}
        else:
            if claim['phase'] != 'DRAINING':
                claim = move(claim, 'DRAINING', revision=state['revision'], reason='prepare-rollback-blocked')
            claim['drainReason'] = claim['drainReason'] or 'prepare-rollback-blocked'
            claim['outcome'] = claim['outcome'] or 'prepare-failed'
        commit(layout, state, dict(state, claim=claim))
        return claim['phase']


def begin_run(layout, fd, *, task, source, binding=None, observer_unit=None):
    """Inside the observer's slot lease: exactly this allocation, then PREPARED -> RUNNING."""
    with StateLock(layout):
        state, boot = check_entry(layout, fd)
        found = inventory(layout)
        if not inventory_clean(found, own_task=task):
            raise Refused('inventory-dirty', json.dumps(found, sort_keys=True))
        if source != 'ci':
            if state['claim'] is not None or binding is not None:
                raise Refused('claim-busy', 'offline proof runs only without a CI claim')
            return None
        claim = bound_claim(state, binding, task, boot, ['PREPARED'])
        now = boottime()
        if not lease_valid(claim, now):
            raise Refused('lease-expired')
        if observer_unit != 'jcv-ci-run-' + task + '.service':
            raise Refused('key-mismatch', 'observer is not the gateway launched unit')
        claim = move(claim, 'RUNNING', revision=state['revision'], op_id=binding.get('opId'), reason='run')
        claim['observerUnit'] = observer_unit
        claim['runDeadline'] = now + claim['maxRunSeconds'] + RUN_SLACK_SECONDS
        commit(layout, state, dict(state, claim=claim))
        return claim


def record_terminal(layout, *, task, binding, path, digest):
    """Terminal receipt is persisted outside the task before any cleanup."""
    with StateLock(layout):
        state = load_state(layout)
        claim = (state or {}).get('claim')
        if claim is None or claim['task'] != task or claim['keyDigest'] != binding.get('keyDigest'):
            raise Refused('claim-missing', 'terminal for an unknown claim')
        claim = dict(claim, terminal={'path': str(path), 'sha256': digest})
        if claim['phase'] in ('RUNNING', 'FENCED_RUNNING'):
            claim = move(claim, 'TERMINAL', revision=state['revision'], reason='terminal')
        commit(layout, state, dict(state, claim=claim))


def record_cleanup(layout, *, task, binding, result, receipt_sha256):
    """CLEAN only on a passed cleanup; a blocked one keeps the fence and quarantines."""
    with StateLock(layout):
        state = load_state(layout)
        claim = (state or {}).get('claim')
        if claim is None or claim['task'] != task or (binding is not None and
                                                      claim['keyDigest'] != binding.get('keyDigest')):
            raise Refused('claim-missing', 'cleanup for an unknown claim')
        quarantine = state['quarantine']
        if claim['terminal'] is not None and receipt_sha256 is not None and \
                claim['terminal'].get('sha256') != receipt_sha256:
            # The observer rewrites the same task-external terminal.json with its cleanup
            # result; the pin follows those final bytes (the pre-cleanup digest stays for audit).
            claim = dict(claim, terminal={'path': claim['terminal']['path'], 'sha256': receipt_sha256,
                                          'preCleanupSha256': claim['terminal']['sha256']})
        if result.get('cleanupPassed') is True and not os.path.lexists(layout.tasks / task):
            if claim['phase'] != 'CLEAN':
                claim = move(claim, 'CLEAN', revision=state['revision'], reason='cleanup')
            claim['cleanup'] = {'cleanupPassed': True, 'receiptSha256': receipt_sha256}
            claim['outcome'] = claim['outcome'] or claim['drainReason'] or 'completed'
            claim['evidenceIncomplete'] = claim['evidenceIncomplete'] or claim['terminal'] is None
        else:
            if claim['phase'] not in ('DRAINING', 'CLEAN'):
                claim = move(claim, 'DRAINING', revision=state['revision'], reason='cleanup-blocked')
            claim['cleanup'] = {'cleanupPassed': False, 'receiptSha256': receipt_sha256}
            claim['drainReason'] = claim['drainReason'] or 'cleanup-blocked'
            blocked = (result.get('blocked') or {}).get('stage')
            if quarantine is None:
                quarantine = {'reason': 'cleanup-blocked:' + str(blocked), 'sinceUtc': utc_now(),
                              'revision': state['revision'] + 1}
        commit(layout, state, dict(state, claim=claim, quarantine=quarantine))
        return claim['phase']


def decide(claim, now, observed):
    """Local policy shared by watchdog and reconcile: (phase, reason, stop) or None."""
    phase = claim['phase']
    if phase in ('CLEAN', 'DRAINING'):
        return None
    breach = observed.get('guardBreach')
    if breach:
        return 'DRAINING', 'p2-guard:' + breach, phase in ('RUNNING', 'FENCED_RUNNING')
    if now > claim['claimDeadline'] or claim['runDeadline'] is not None and now > claim['runDeadline']:
        return 'DRAINING', 'deadline', phase in ('RUNNING', 'FENCED_RUNNING')
    if phase in ('RUNNING', 'FENCED_RUNNING', 'TERMINAL') and observed.get('observerActive') is False:
        return 'DRAINING', 'observer-lost', phase != 'TERMINAL'
    if phase == 'PREPARING' and observed.get('slotFree') is True:
        return 'DRAINING', 'prepare-lost', False
    if phase not in LEASED or now <= claim['leaseDeadline']:
        return None
    if phase == 'RUNNING':
        if observed.get('workerAssigned') is False:
            return 'DRAINING', 'heartbeat-lost', True
        return 'FENCED_RUNNING', 'heartbeat-lost', False  # assigned or unknown: finish under deadline
    return 'DRAINING', 'heartbeat-lost', False


def apply_decision(layout, decision, *, observed=None, op_id=None):
    """Commit a decide() result under the state lock; returns (claim, stop) after the commit."""
    with StateLock(layout):
        old = load_state(layout)
        if old is None or old['claim'] is None or old['bootId'] != current_boot(layout):
            return None, False
        claim = old['claim']
        fresh = decide(claim, boottime(), observed or {})
        if fresh is None or fresh[:2] != decision[:2]:
            return claim, False  # Someone already moved it; never act on a stale view.
        phase, reason, stop = fresh
        if phase == 'DRAINING':
            state = drain(old, reason, op_id=op_id)
        else:
            moved = move(claim, phase, revision=old['revision'], op_id=op_id, reason=reason)
            moved['drainReason'] = reason
            state = dict(old, claim=moved)
        if observed and 'workerAssigned' in observed:
            state['claim'] = dict(state['claim'], workerObserved=observed['workerAssigned'])
        commit(layout, old, state, op_id)
        return state['claim'], stop

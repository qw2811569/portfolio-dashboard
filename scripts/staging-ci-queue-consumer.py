#!/usr/bin/env python3
"""Trusted, disabled-by-default queue discovery and durable per-job claims.

Only sealed controller policy can enable discovery or claims. PR bytes never
supply approval. Unknown writes retain the intent and block all new claims.
A transient GitHub or root read never cancels a workload; only a verified
identity change, a definitive GitHub terminal or a bounded local policy does.
"""
import argparse
import base64
from collections import OrderedDict
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time
from urllib.parse import quote
import uuid

sys.dont_write_bytecode = True
REPOSITORY_ID = 1186039286
ACTIVE = ('CLAIMED', 'REGISTERING', 'REGISTERED', 'PREPARING', 'RUNNING',
          'DRAINING', 'CLEAN', 'QUARANTINED', 'FENCED_RUNNING')
EVENTS = {'pull_request', 'workflow_dispatch', 'schedule', 'push'}
STATES = set(ACTIVE) | {'DISCOVERED', 'DONE'}
MODES = {'disabled', 'discovery', 'drain-only', 'claims'}
SHA = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'[0-9a-f]{64}')
BOOT = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
NATIVE_CHECKS = {
    'g1b': {'typedApproval', 'baseAdvanceDiscriminates', 'forbiddenMergeMutationRed'},
    'rootReplay': {'root16', 'sameBundle', 'cleanup', 'rollback'},
    'fullReplay': {'full8', 'capacity', 'cleanup', 'rollback'},
    'labels': {'exactCustomLabels', 'exactAssignedJob'},
    'p2Coexistence': {'healthUnchanged', 'identityUnchanged', 'resourcesWithinBudgets'},
    'cancelRecovery': {'cancelCleanup', 'postUnknownQuarantined', 'bootInventoryGuard'},
}
# Root refusals that leave the claim intact and may be retried with a new opId.
# Both this list and the gateway's own retryable flag must agree.
ROOT_RETRYABLE = {'slot-busy', 'watchdog-not-ready', 'release-status', 'state-busy', 'boot-unreconciled',
                  'claim-busy', 'inventory-dirty'}
NOT_APPLIED = {'seq-stale'}                     # refused before any root commit; resend with a new seq
IDENTITY_REFRESH = {'stale-epoch', 'boot-mismatch'}  # nothing applied; refresh observed root first
UNRESOLVED = {'op-conflict', 'internal'}        # never a definitive outcome
ADMISSION_HOLD = {'disabled', 'pins', 'identity', 'request-invalid', 'request-sha', 'key-mismatch',
                  'lock-identity', 'fence-state', 'fence-state-missing', 'quarantined', 'retry-limit'}
QUEUED_REASONS = {'wrong-assignment', 'timeout', 'controller-abort', 'superseded'}
ROOT_QUEUED_RETRY_REASONS = {'heartbeat-lost', 'prepare-lost', 'boot', 'deadline'}
POST_UNKNOWN = {'jit-post-unknown', 'registration-response-invalid'}
CONCLUSIONS = {'success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'action_required', 'stale'}
RENEWING = {'REGISTERING', 'REGISTERED', 'PREPARING', 'RUNNING'}
OPTIONS = {'idleSeconds': 90, 'terminalGraceSeconds': 600, 'registeredWaitSeconds': 900,
           'maxPreRootAttempts': 5, 'maxRetryableRootRefusals': 20, 'observationFailureLimit': 3,
           'admissionHoldSeconds': 900}
KEEPALIVE_SECONDS = 15
CONFIRM_SECONDS = 30  # an assignment anomaly must persist this long before it cancels anything
CACHE_LIMIT = 256
MAX_JSON_DEPTH = 64  # Policy and GitHub page fixtures reach five container levels.
MEMBERSHIP = re.compile(r'orgs/[A-Za-z0-9_.-]+/actions/runner-groups/[1-9][0-9]*/runners')
AUDIT_PURPOSE = 'staging-ci-queue-quarantine-release'


class Refused(Exception):
    pass


class UnknownWrite(Refused):
    pass


class BudgetPause(Refused):
    """Transient: nothing changed; the next tick retries."""


class RootPending(BudgetPause):
    """A journalled root intent has no definitive result yet: never replay, never race it."""


class Unobservable(BudgetPause):
    """A GitHub object was missing or malformed this tick; it is not evidence of change."""


class NotSent(Refused):
    """The external tool never started, so no byte of the request left this host."""


class Declined(Refused):
    """GitHub definitively rejected a write; nothing was created."""
    def __init__(self, status):
        self.status = status
        super().__init__('GitHub declined write: ' + str(status))


class Superseded(Refused):
    """A verified identity change, distinct from an unavailable API."""


class QuarantineRequired(Refused):
    def __init__(self, reason):
        self.reason = reason
        super().__init__('quarantine required: ' + reason)


class RootRefused(Refused):
    def __init__(self, code, retryable=False):
        self.code, self.retryable = code, retryable
        super().__init__('root operation refused: ' + code)


def utcnow():
    return datetime.now(timezone.utc)


def timestamp(value=None):
    return (value or utcnow()).strftime('%Y-%m-%dT%H:%M:%SZ')


def parse_utc(text):
    if not isinstance(text, str):
        raise Refused('UTC timestamp required')
    try:
        value = datetime.strptime(text, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except ValueError as error:
        raise Refused('invalid UTC timestamp') from error
    if timestamp(value) != text:
        raise Refused('noncanonical UTC timestamp')
    return value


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
    def pairs(rows):
        obj = {}
        for key, value in rows:
            if key in obj:
                raise Refused('duplicate JSON key')
            obj[key] = value
        return obj
    def constant(_):
        raise Refused('nonfinite JSON')
    try:
        check_json_depth(data)
        return json.loads(data, object_pairs_hook=pairs, parse_constant=constant)
    except (ValueError, RecursionError) as error:
        raise Refused('invalid JSON') from error


def positive(value):
    if type(value) is not int or not 0 < value <= 9007199254740991:
        raise Refused('unsafe numeric identity')
    return str(value)


def structural(value):
    """Incident detail: codes, counts and flags only; never a long or free-form string."""
    if value is None or type(value) in (bool, int):
        return value
    if isinstance(value, str) and len(value) <= 128 and re.fullmatch(r'[A-Za-z0-9_.:/@ -]*', value):
        return value
    if isinstance(value, (list, tuple)) and len(value) <= 16:
        return [structural(item) for item in value]
    return '<' + type(value).__name__ + '>'


def run_io(argv, body, timeout, heartbeat=None):
    """Bound external I/O while the independent root lease is renewed."""
    try:
        child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as error:
        raise NotSent('external tool did not start') from error
    started = time.monotonic(); first = True
    try:
        while True:
            remaining = timeout - (time.monotonic() - started)
            if remaining <= 0: raise subprocess.TimeoutExpired(argv, timeout)
            try:
                stdout, stderr = child.communicate(input=body if first else None,
                    timeout=min(KEEPALIVE_SECONDS, remaining) if heartbeat else remaining)
                return subprocess.CompletedProcess(argv, child.returncode, stdout, stderr)
            except subprocess.TimeoutExpired:
                first = False
                if not heartbeat: raise
                try: heartbeat()
                except Exception: pass  # Root owns expiry; a keepalive never kills the pending write.
    except BaseException:
        child.kill(); child.communicate()
        raise


def protected_file(path, expected=None, owner=0, limit=16 * 1024 * 1024):
    path = Path(path)
    if not path.is_absolute():
        raise Refused('absolute protected path required')
    for parent in path.parents:
        info = parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != owner or info.st_mode & 0o022:
            raise Refused('unprotected ancestor')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != owner or info.st_mode & 0o022 or info.st_nlink != 1 or info.st_size > limit:
            raise Refused('unprotected file')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            body = stream.read(limit + 1)
        if len(body) > limit or expected is not None and hashlib.sha256(body).hexdigest() != expected:
            raise Refused('protected bytes differ')
        return body
    finally:
        os.close(fd)


def pin(value):
    return isinstance(value, dict) and set(value) == {'path', 'sha256'} and isinstance(value['path'], str) and \
        value['path'].startswith('/') and isinstance(value['sha256'], str) and DIGEST.fullmatch(value['sha256'])


def remote_identity(policy):
    """Pinned staging identity needed to reconcile any claim, independent of admission."""
    remote = policy.get('remote')
    if not isinstance(remote, dict) or remote.get('name') != 'jcv-staging' or remote.get('project') != 'jcv-code-dev-20261005' or \
            not isinstance(remote.get('bundleSha256'), str) or not DIGEST.fullmatch(remote['bundleSha256']):
        raise Refused('remote identity unpinned')
    # GCE instance ids are unsigned 64-bit (staging is 19 digits): a decimal string, never a JSON number.
    if not isinstance(remote.get('instanceId'), str) or not re.fullmatch('[1-9][0-9]{0,19}', remote['instanceId']):
        raise Refused('remote instance id')
    if not isinstance(remote.get('bootId'), str) or not BOOT.fullmatch(remote['bootId']) or \
            type(remote.get('epoch')) is not int or remote['epoch'] <= 0:
        raise Refused('remote boot or epoch')
    if not pin(remote.get('rootReceipt')) or not pin(remote.get('fullReceipt')) or not pin(policy.get('resourceProof')):
        raise Refused('remote receipt pins')
    positive(policy.get('runnerGroupId'))
    if not isinstance(policy.get('account'), str) or not re.fullmatch(r'[A-Za-z0-9_.@-]+', policy['account']):
        raise Refused('remote account')
    return remote


def policy_bytes(body):
    policy = decode(body)
    if not isinstance(policy, dict) or policy.get('schemaVersion') != 1 or type(policy.get('schemaVersion')) is not int or policy.get('repositoryId') != REPOSITORY_ID:
        raise Refused('policy identity')
    if policy.get('mode') not in MODES:
        raise Refused('unknown policy mode')
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', policy.get('repository', '')):
        raise Refused('repository name')
    workflows = policy.get('workflows')
    if not isinstance(workflows, list):
        raise Refused('workflow inventory')
    seen = set()
    for flow in workflows:
        key = (positive(flow['id']), flow['path'])
        if key in seen or not re.fullmatch(r'\.github/workflows/[A-Za-z0-9_-]+\.yml', flow['path']):
            raise Refused('duplicate or invalid caller')
        seen.add(key)
        if not set(flow['events']) <= EVENTS or not flow['events']:
            raise Refused('unapproved event')
        if not DIGEST.fullmatch(flow['sha256']):
            raise Refused('caller bytes unpinned')
        kinds = set()
        for job in flow['jobs']:
            if not re.fullmatch('[a-z0-9-]{1,48}', job['kind']) or job['kind'] in kinds:
                raise Refused('duplicate or invalid job kind')
            kinds.add(job['kind'])
            if not re.fullmatch(r'\.github/workflows/[A-Za-z0-9_-]+\.yml', job['callee']) or not DIGEST.fullmatch(job['sha256']):
                raise Refused('callee bytes unpinned')
            if not re.fullmatch('[A-Za-z0-9_-]+', job['jobKey']) or not isinstance(job['apiName'], str) or not job['apiName']:
                raise Refused('job mapping missing')
    for name in OPTIONS:
        if name in policy and (type(policy[name]) is not int or not 0 < policy[name] <= 86400):
            raise Refused('policy option out of range')
    membership = policy.get('runnerGroupMembership')
    if membership is not None and (not isinstance(membership, dict) or set(membership) != {'endpoint'} or
                                   not isinstance(membership['endpoint'], str) or not MEMBERSHIP.fullmatch(membership['endpoint'])):
        raise Refused('runner group membership locator')
    if policy['mode'] in {'drain-only', 'claims'} or isinstance(policy.get('remote'), dict):
        remote_identity(policy)
    if policy['mode'] == 'claims':
        gates = policy.get('nativeGates', {})
        required = {'g1b', 'rootReplay', 'fullReplay', 'labels', 'p2Coexistence', 'cancelRecovery'}
        if not isinstance(gates, dict) or set(gates) != required:
            raise Refused('native approval inventory missing')
        for name, gate in gates.items():
            if not isinstance(gate, dict) or set(gate) != {'path', 'sha256'} or not DIGEST.fullmatch(gate['sha256']):
                raise Refused('native approval unpinned')
            receipt = decode(protected_file(gate['path'], gate['sha256']))
            expected_identity = {'name': policy['remote']['name'], 'id': str(policy['remote']['instanceId']),
                                 'project': policy['remote']['project']}
            if not isinstance(receipt, dict) or type(receipt.get('schemaVersion')) is not int or receipt.get('schemaVersion') != 1 or receipt.get('purpose') != 'staging-ci-native-gate' or \
                    receipt.get('gate') != name or receipt.get('methodology') != 'native' or \
                    receipt.get('passed') is not True or receipt.get('bundleSha256') != policy['remote']['bundleSha256'] or \
                    receipt.get('identity') != expected_identity or not isinstance(receipt.get('checks'), dict) or \
                    set(receipt['checks']) != NATIVE_CHECKS[name] or any(value is not True for value in receipt['checks'].values()):
                raise Refused('native approval mismatch')
            observations = receipt.get('observations')
            if not isinstance(observations, list) or not observations: raise Refused('native observations missing')
            seen_observations = set()
            for observation in observations:
                if not isinstance(observation, dict) or set(observation) != {'path', 'sha256'} or \
                        not DIGEST.fullmatch(observation['sha256']) or (observation['path'], observation['sha256']) in seen_observations:
                    raise Refused('native observation identity')
                seen_observations.add((observation['path'], observation['sha256']))
                protected_file(observation['path'], observation['sha256'])
        release = policy.get('release')
        # Freshness is checked before every new claim, never at startup: a stale
        # release blocks admission but must not block cleanup of existing claims.
        if not isinstance(release, dict) or set(release) != {'path'} or not isinstance(release['path'], str) or \
                not release['path'].startswith('/'):
            raise Refused('runner release locator')
        protected_file(policy['resourceProof']['path'], policy['resourceProof']['sha256'])
    return policy


def release_fresh(policy, now=None):
    """The root-protected release-watch observation, re-read for each new claim."""
    release = decode(protected_file(policy['release']['path'], limit=1 << 16))
    if not isinstance(release, dict):
        raise Refused('runner release observation')
    age = (now or utcnow()) - parse_utc(release.get('checkedUtc'))
    if release.get('allowed') is not True or release.get('latest') != 'v' + str(policy.get('runnerVersion')) or \
            not timedelta(0) <= age <= timedelta(hours=2):
        raise Refused('runner release blocked or stale')
    return release


class Ledger:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(mode=0o700, parents=False, exist_ok=True)
        info = self.directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise Refused('private ledger directory required')
        self.lock = os.open(self.directory / 'controller.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            os.close(self.lock)
            raise Refused('another controller owns ledger') from error
        info = os.fstat(self.lock)
        again = os.lstat(self.directory / 'controller.lock')
        if not stat.S_ISREG(info.st_mode) or (info.st_dev, info.st_ino) != (again.st_dev, again.st_ino):
            os.close(self.lock)
            raise Refused('controller inode replaced')
        path = self.directory / 'ledger.sqlite'
        if os.path.lexists(path):
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
                raise Refused('ledger identity')
        old_umask = os.umask(0o077)
        try:
            self.db = sqlite3.connect(path, isolation_level=None)
            if self.db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise Refused('ledger corruption; never recreate')
            # Erased JIT packets must not survive in free pages or the WAL.
            self.db.execute('PRAGMA secure_delete=ON')
            self.db.execute('PRAGMA journal_mode=WAL')
            self.db.execute('PRAGMA synchronous=FULL')
            self.db.executescript('''
              CREATE TABLE IF NOT EXISTS claims (
                claim_key TEXT PRIMARY KEY, state TEXT NOT NULL, payload TEXT NOT NULL,
                generation INTEGER NOT NULL DEFAULT 1, retries INTEGER NOT NULL DEFAULT 0);
              CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY,
                claim_key TEXT NOT NULL, at TEXT NOT NULL, state TEXT NOT NULL, detail TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS requests (at TEXT NOT NULL, role TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
              CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY, at TEXT NOT NULL,
                claim_key TEXT, reason TEXT NOT NULL, detail TEXT NOT NULL);
            ''')
        except BaseException:
            if hasattr(self, 'db'):
                self.db.close()
            os.close(self.lock)
            raise
        finally:
            os.umask(old_umask)
        with self.transaction():
            previous = self.db.execute('SELECT value FROM meta WHERE key=?', ('controllerGeneration',)).fetchone()
            self.generation = 1 if previous is None else int(previous[0]) + 1
            positive(self.generation)
            self.db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', ('controllerGeneration', str(self.generation)))

    @staticmethod
    def inspect(directory):
        """Active claim keys of an existing ledger without creating, migrating or bumping it."""
        directory = Path(directory); path = directory / 'ledger.sqlite'
        if not os.path.lexists(directory) or not os.path.lexists(path):
            return []
        for item in (directory, path):
            info = item.lstat()
            if info.st_uid != os.geteuid() or info.st_mode & 0o077 or stat.S_ISLNK(info.st_mode):
                raise Refused('ledger identity')
        lock = os.open(directory / 'controller.lock', os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            try: fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
            except BlockingIOError as error: raise Refused('another controller owns ledger') from error
            db = sqlite3.connect('file:' + quote(str(path)) + '?mode=ro', uri=True)
            try:
                if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                    raise Refused('ledger corruption; never recreate')
                rows = db.execute("SELECT claim_key FROM claims WHERE state NOT IN ('DONE','DISCOVERED')").fetchall()
            finally:
                db.close()
        finally:
            os.close(lock)
        return [row[0] for row in rows]

    def close(self):
        self.db.close()
        os.close(self.lock)

    @contextmanager
    def transaction(self):
        self.db.execute('BEGIN IMMEDIATE')
        try:
            yield
            self.db.execute('COMMIT')
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def checkpoint(self):
        """Truncate the WAL so erased secrets do not linger in old frames."""
        busy = self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0]
        if busy:
            raise BudgetPause('ledger checkpoint busy')

    def meta(self, name, default=None):
        row = self.db.execute('SELECT value FROM meta WHERE key=?', (name,)).fetchone()
        return default if row is None else decode(row[0])

    def set_meta(self, name, value):
        if value is None:
            self.db.execute('DELETE FROM meta WHERE key=?', (name,))
        else:
            self.db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (name, json.dumps(value, sort_keys=True)))

    def incident(self, record):
        self.db.execute('INSERT INTO incidents(at,claim_key,reason,detail) VALUES (?,?,?,?)',
                        (record['at'], record['claimKey'], record['reason'], json.dumps(record['detail'], sort_keys=True)))

    def active(self):
        rows = self.db.execute("SELECT claim_key,state,payload,generation,retries FROM claims WHERE state NOT IN ('DONE','DISCOVERED')").fetchall()
        return [dict(key=k, state=s, payload=decode(p), generation=g, retries=r) for k,s,p,g,r in rows]

    def claim(self, candidate):
        key = candidate['key']
        with self.transaction():
            previous = self.db.execute('SELECT state,payload,generation,retries FROM claims WHERE claim_key=?', (key,)).fetchone()
            if self.active():
                raise Refused('capacity or duplicate claim')
            generation = 1; retries = 0; carried = {}
            if previous is not None:
                old = decode(previous[1])
                if previous[0] != 'DONE':
                    raise Refused('duplicate or exhausted claim')
                if old.get('abandonedBeforeRoot') is True:
                    # Root never claimed this generation, so its number is reused.
                    abandons = old.get('preRootAbandons', 0) + 1
                    if abandons > old.get('maxPreRootAttempts', OPTIONS['maxPreRootAttempts']):
                        raise Refused('pre-root attempts exhausted')
                    generation = previous[2]; retries = previous[3]; carried['preRootAbandons'] = abandons
                elif old.get('retryable') is True and previous[3] < 2:
                    generation = previous[2] + 1; retries = previous[3] + 1
                else:
                    raise Refused('duplicate or exhausted claim')
                carried['wrongAssignments'] = old.get('wrongAssignments', 0)
            body = dict(candidate, controllerGeneration=self.generation, rootSeq=0, **carried)
            self.db.execute('INSERT OR REPLACE INTO claims(claim_key,state,payload,generation,retries) VALUES (?,?,?,?,?)',
                            (key,'CLAIMED',json.dumps(body,sort_keys=True),generation,retries))
            self.db.execute('INSERT INTO events(claim_key,at,state,detail) VALUES (?,?,?,?)', (key,timestamp(),'CLAIMED','durable before remote or GitHub writes'))
        return self.active()[0]

    def update(self, key, change):
        """Apply change(state, payload) -> (state, updates) in one transaction."""
        with self.transaction():
            row = self.db.execute('SELECT state,payload FROM claims WHERE claim_key=?', (key,)).fetchone()
            if row is None or row[0] in ('DONE', 'DISCOVERED'):
                raise Refused('state CAS failed')
            payload = decode(row[1])
            new, updates = change(row[0], payload)
            if new not in STATES:
                raise Refused('unknown state')
            payload.update(updates)
            self.db.execute('UPDATE claims SET state=?,payload=? WHERE claim_key=?', (new,json.dumps(payload,sort_keys=True),key))
            self.db.execute('INSERT INTO events(claim_key,at,state,detail) VALUES (?,?,?,?)', (key,timestamp(),new,json.dumps({'keys':sorted(updates)})))
        return next((x for x in self.active() if x['key']==key), None)

    def transition(self, key, old, new, **updates):
        def change(state, _):
            if state not in old:
                raise Refused('state CAS failed')
            return new, updates
        if new not in STATES:
            raise Refused('unknown state')
        return self.update(key, change)

    def reserve(self, role, now=None):
        now = now or utcnow()
        with self.transaction():
            rows = [parse_utc(r[0]) for r in self.db.execute('SELECT at FROM requests')]
            if any(t > now for t in rows):
                raise BudgetPause('clock rollback')
            hour = [t for t in rows if now-t < timedelta(hours=1)]
            minute = [t for t in hour if now-t < timedelta(minutes=1)]
            # Monitor/cleanup retain the last five requests in each minute.
            ceiling = 15 if role=='discovery' else 20
            if len(hour)>=1200 or len(minute)>=ceiling:
                raise BudgetPause('API budget exhausted')
            self.db.execute('DELETE FROM requests WHERE at<=?', (timestamp(now-timedelta(hours=1)),))
            self.db.execute('INSERT INTO requests VALUES (?,?)',(timestamp(now),role))


class Github:
    def __init__(self, ledger, repository, binary='/usr/bin/gh', membership=None):
        self.ledger,self.repository,self.binary = ledger,repository,binary
        self.membership = membership
        self.remaining = None
        self.cache = OrderedDict()
        self.heartbeat = None

    def request(self, endpoint, method='GET', body=None, role='discovery', reserved=False):
        base = endpoint.partition('?')[0]
        if not endpoint.startswith('repos/'+self.repository+'/') and endpoint != 'rate_limit' and \
                not (method == 'GET' and self.membership is not None and base == self.membership):
            raise Refused('API outside repository')
        if self.remaining is not None and self.remaining < 1000 and role=='discovery':
            raise BudgetPause('API remaining below reserve')
        if not reserved: self.ledger.reserve(role)
        argv=[self.binary,'api','--include','-X',method,'-H','Accept: application/vnd.github+json','-H','X-GitHub-Api-Version: 2022-11-28',endpoint]
        if method=='GET' and endpoint in self.cache:
            argv += ['-H','If-None-Match: '+self.cache[endpoint][0]]
        if body is not None:
            argv += ['--input','-']
        try:
            result=run_io(argv,None if body is None else json.dumps(body).encode(),30,self.heartbeat)
        except NotSent:
            if method=='GET': raise BudgetPause('API tool unavailable')
            raise
        except (OSError,subprocess.TimeoutExpired,Refused) as error:
            if method!='GET':
                raise UnknownWrite('write outcome unknown') from error
            raise BudgetPause('API unavailable') from error
        header,sep,data=result.stdout.replace(b'\r\n',b'\n').partition(b'\n\n')
        status=re.match(rb'HTTP/[^ ]+ ([0-9]{3})',header)
        if not sep or not status:
            if method!='GET':raise UnknownWrite('write response missing')
            raise BudgetPause('API response missing')
        code=int(status.group(1))
        headers={line.split(':',1)[0].lower():line.split(':',1)[1].strip() for line in header.decode(errors='replace').splitlines()[1:] if ':' in line}
        try:self.remaining=int(headers['x-ratelimit-remaining'])
        except (KeyError,ValueError):self.remaining=None
        if code==304:
            if endpoint not in self.cache: raise BudgetPause('unexpected 304')
            self.cache.move_to_end(endpoint)
            return self.cache[endpoint][1],self.cache[endpoint][2]
        if code>=500:
            if method!='GET':raise UnknownWrite('write server outcome unknown')
            raise BudgetPause('API server error')
        if code in {401,403,429}:
            # Authorization and rate limits reject before processing; nothing was written.
            if method!='GET':raise Declined(code)
            raise BudgetPause('API denied or limited')
        if code==404:
            if method=='POST':raise Declined(code)
            return None,headers
        if not 200<=code<300:
            if method!='GET':raise Declined(code)
            raise Refused('API rejected request')
        try:
            value=decode(data) if data.strip() else None
        except Refused as error:
            if method!='GET':raise UnknownWrite('successful write returned invalid bytes') from error
            raise Unobservable('API returned invalid JSON') from error
        if method=='GET' and headers.get('etag'):
            self.cache[endpoint]=(headers['etag'],value,headers)
            self.cache.move_to_end(endpoint)
            while len(self.cache) > CACHE_LIMIT: self.cache.popitem(last=False)
        return value,headers

    def get(self, suffix, role='discovery'):
        value,_=self.request('repos/'+self.repository+'/'+suffix,role=role)
        if value is None:raise Unobservable('API object not found')
        return value

    def pages(self, suffix, key=None, role='discovery', absolute=False):
        base=suffix if absolute else 'repos/'+self.repository+'/'+suffix
        separator='&' if '?' in base else '?'
        page=1;result=[];seen=set()
        while True:
            data,headers=self.request(base+separator+'per_page=100&page='+str(page),role=role)
            if data is None:raise Unobservable('API collection not found')
            rows=data.get(key) if key is not None and isinstance(data,dict) else data
            if not isinstance(rows,list):raise Unobservable('API page shape')
            for row in rows:
                identity=row.get('id') if isinstance(row,dict) else None
                if identity is None or identity in seen:raise Unobservable('duplicate or missing API page identity')
                seen.add(identity);result.append(row)
            if 'rel="next"' not in headers.get('link',''):return result
            page+=1
            if page>100:raise Refused('pagination unbounded')

    def source(self,path,sha):
        raw=self.get('contents/'+path+'?ref='+sha)
        if raw.get('encoding')!='base64' or raw.get('path')!=path:raise Refused('source locator mismatch')
        return base64.b64decode(raw['content'],validate=False)


def reference(run, job_policy):
    expected=run['repository']['full_name']+'/'+job_policy['callee']
    matches=[]
    for entry in run.get('referenced_workflows',[]):
        prefix,sep,suffix=entry['path'].rpartition('@')
        if prefix==expected:
            if not sep or not SHA.fullmatch(suffix) or suffix!=entry['sha']:
                raise Refused('reference SHA suffix')
            matches.append(entry)
    if len(matches)!=1:raise Refused('callee reference absent or ambiguous')
    return matches[0]


def candidate(api,policy,run,job,flow,kind):
    try:
        return exact_candidate(api,policy,run,job,flow,kind)
    except (KeyError,TypeError,AttributeError,ValueError) as error:
        raise Refused('malformed candidate data') from error


def exact_candidate(api,policy,run,job,flow,kind):
    if run['repository']['id']!=REPOSITORY_ID or run['head_repository']['id']!=REPOSITORY_ID or run['repository']['full_name']!=policy['repository']:
        raise Refused('fork or repository mismatch')
    if run['workflow_id']!=flow['id'] or run['path']!=flow['path'] or run['event'] not in flow['events'] or run['event'] not in EVENTS:
        raise Refused('unapproved caller/event')
    rid=positive(run['id']);attempt=positive(run['run_attempt']);jid=positive(job['id'])
    if not SHA.fullmatch(run['head_sha']):raise Refused('head not exact')
    if job['run_id']!=run['id'] or job['status']!='queued' or job.get('runner_id') not in (None,0) or job['name']!=kind['apiName']:
        raise Refused('job not uniquely available')
    unique='jcv-ci-'+rid+'-'+attempt+'-'+kind['kind']
    if sorted(job['labels'])!=sorted(['jcv-staging-ci',unique]) or len(set(job['labels']))!=2:
        raise Refused('exact unique labels required')
    ref=reference(run,kind)
    sha=ref['sha'];event=run['event'];pr=None
    if event=='pull_request':
        match=re.fullmatch(r'refs/pull/([1-9][0-9]*)/merge',ref['ref'])
        if not match:raise Refused('PR reference mismatch')
        associations=api.pages('commits/'+run['head_sha']+'/pulls')
        eligible=[p for p in associations if p['state']=='open' and p['head']['repo'] is not None and p['head']['repo']['id']==REPOSITORY_ID and p['head']['sha']==run['head_sha'] and p['base']['repo']['id']==REPOSITORY_ID]
        if len(eligible)!=1 or str(eligible[0]['number'])!=match.group(1):raise Refused('PR association ambiguous')
        pr=api.get('pulls/'+match.group(1))
        if pr['state']!='open' or pr['head']['sha']!=run['head_sha'] or pr['head']['repo']['id']!=REPOSITORY_ID or pr['base']['repo']['id']!=REPOSITORY_ID:
            raise Refused('PR moved or closed')
    else:
        expected='refs/heads/'+run['head_branch']
        if event in {'schedule','push'} and expected!='refs/heads/main':raise Refused('non-main scheduled/push event')
        if event=='workflow_dispatch' and expected not in flow.get('dispatchRefs',[]):raise Refused('unapproved dispatch ref')
        if ref['ref']!=expected or sha!=run['head_sha']:raise Refused('non-PR execution mismatch')
    if hashlib.sha256(api.source(flow['path'],sha)).hexdigest()!=flow['sha256'] or hashlib.sha256(api.source(kind['callee'],sha)).hexdigest()!=kind['sha256']:
        raise Refused('workflow bytes unapproved')
    check_url=job['check_run_url']
    prefix='https://api.github.com/repos/'+policy['repository']+'/check-runs/'
    if not check_url.startswith(prefix) or not re.fullmatch('[1-9][0-9]*',check_url[len(prefix):]):raise Refused('check locator invalid')
    check_id=check_url[len(prefix):];positive(int(check_id))
    check=api.get('check-runs/'+check_id)
    if str(check['id'])!=check_id or check['head_sha']!=run['head_sha'] or check['status']!='queued' or check['app']['id']!=15368:
        raise Refused('check-run identity/status mismatch')
    github={'repository':policy['repository'],'repository_id':str(REPOSITORY_ID),'sha':sha,'workflow_sha':sha,'ref':ref['ref'],'workflow_ref':policy['repository']+'/'+flow['path']+'@'+ref['ref'],'run_id':rid,'run_attempt':attempt,'event_name':event}
    server={'system.github.job':kind['jobKey'],'system.workflowFileFullPath':policy['repository']+'/'+kind['callee'],'system.workflowFileSha':sha}
    return {'key':'/'.join([str(REPOSITORY_ID),rid,attempt,jid,check_id]),'runId':run['id'],'runAttempt':run['run_attempt'],'jobId':job['id'],'checkRunId':check_id,'headSha':run['head_sha'],'prNumber':None if pr is None else pr['number'],'prBaseSha':None if pr is None else pr['base']['sha'],'github':github,'server':server,'labels':['jcv-staging-ci',unique],'kind':kind['kind'],'flow':flow,'jobPolicy':kind}


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode() + b'\n'


def claim_key(payload):
    names = ('repositoryId', 'runId', 'runAttempt', 'jobId', 'checkRunId')
    values = (REPOSITORY_ID, payload['runId'], payload['runAttempt'], payload['jobId'], int(payload['checkRunId']))
    for value in values: positive(value)
    return dict(zip(names, values))


class Remote:
    """Bounded stdin transport to the pinned root gateway; no PR shell.

    A correlated response (accepted or refused) is returned; anything that cannot
    be correlated to the exact request is an unknown outcome for a mutation and a
    pause for a read-only status.
    """
    def __init__(self, policy, ledger, binary='/snap/google-cloud-cli/current/bin/gcloud'):
        self.policy, self.ledger, self.binary = policy, ledger, binary
        self.heartbeat = None

    def call(self, operation, packet):
        if operation not in {'status', 'claim', 'prepare', 'run', 'renew', 'cancel', 'release', 'reconcile'}:
            raise NotSent('remote operation outside schema')
        request = packet['request']
        if request['operation'] != operation: raise NotSent('remote operation mismatch')
        remote = self.policy['remote']; bundle = remote['bundleSha256']
        account = self.policy['account']
        if not DIGEST.fullmatch(bundle) or not re.fullmatch(r'[A-Za-z0-9_.@-]+', account):
            raise NotSent('remote command identity')
        unknown = BudgetPause if operation == 'status' else UnknownWrite
        body = canonical(packet)
        command = ('sudo -n /usr/bin/python3 -B /opt/jcv-ci/artifacts/' + bundle
                   + '/queue-root-request.py --operation ' + operation
                   + ' --packet-sha256 ' + hashlib.sha256(body).hexdigest())
        directory = self.ledger.directory if self.ledger is not None else Path('/var/lib/jcv-staging-ci-queue')
        argv = [self.binary, 'compute', 'ssh', 'jcv-staging',
                '--ssh-key-file=' + str(directory / 'ssh-key'),
                '--ssh-flag=-oUserKnownHostsFile=' + str(directory / 'known_hosts'),
                '--project=jcv-code-dev-20261005',
                '--account=' + account, '--zone=asia-east1-b', '--quiet', '--command', command]
        try:
            # Only long root mutations keep the lease alive; a renew inside cancel or
            # release could win the sequence race and turn them into seq-stale.
            result = run_io(argv, body, 240, self.heartbeat if operation in {'prepare', 'run'} else None)
            response = decode(result.stdout)
        except NotSent:
            raise
        except (OSError, subprocess.TimeoutExpired, Refused) as error:
            raise unknown('root operation outcome unknown') from error
        expected = hashlib.sha256(canonical(request)).hexdigest()
        if not isinstance(response, dict) or response.get('schemaVersion') != 1 or \
                response.get('operation') != operation or response.get('opId') != request['opId'] or \
                response.get('requestSha256') != expected or type(response.get('accepted')) is not bool:
            raise unknown('root response identity unknown')  # includes transportPending
        if response['accepted'] is True:
            if result.returncode != 0: raise unknown('root operation result unknown')
            state = response.get('state')
            if operation not in {'status', 'reconcile'} and (not isinstance(state, dict) or
                    response.get('bootId') != request['bootId'] or state.get('bootId') != request['bootId'] or
                    state.get('rootEpoch') != request['rootEpoch']):
                raise UnknownWrite('accepted under an unexpected root identity')
            return response
        refusal = response.get('refusal')
        code = refusal.get('code') if isinstance(refusal, dict) else None
        if result.returncode != 2 or not isinstance(code, str) or not re.fullmatch('[a-z-]{1,64}', code):
            raise unknown('root refusal identity unknown')
        if operation == 'status':
            raise BudgetPause('root status refused: ' + code)
        if code in UNRESOLVED:
            raise UnknownWrite('root outcome unresolved: ' + code)
        return response


class Controller:
    def __init__(self,policy,ledger,api,remote):
        self.policy,self.ledger,self.api,self.remote=policy,ledger,api,remote
        self.last_renew = 0.0
        self.admitted = None
        def keepalive():
            try:
                rows = ledger.active()
                if len(rows) == 1 and time.monotonic() - self.last_renew >= KEEPALIVE_SECONDS:
                    self.heartbeat(rows[0]['key'])
            except Exception:
                pass  # Never let a keepalive failure kill the write it accompanies.
        self.keepalive = keepalive
        if isinstance(api, Github): api.heartbeat = keepalive
        if isinstance(remote, Remote): remote.heartbeat = keepalive

    def option(self, name):
        return self.policy.get(name, OPTIONS[name]) if isinstance(self.policy, dict) else OPTIONS[name]

    def incident(self, kind, key=None, **detail):
        record = {'event': 'incident', 'reason': kind, 'claimKey': key, 'at': timestamp(),
                  'detail': {name: structural(value) for name, value in sorted(detail.items())}}
        if self.ledger is not None:
            self.ledger.incident(record)
        print(json.dumps(record, sort_keys=True), flush=True)
        return record

    def queued_not_retried(self, key, ending):
        # Keep one durable signal per key, including recovery after DONE but before stdout.
        with self.ledger.transaction():
            seen = self.ledger.db.execute("SELECT 1 FROM incidents WHERE claim_key=? AND reason='queued-job-not-retried'", (key,)).fetchone()
            if seen is None:
                self.incident('queued-job-not-retried', key, ending=ending)

    def row(self, key):
        rows = [row for row in self.ledger.active() if row['key'] == key]
        if len(rows) != 1: raise Refused('active claim missing')
        return rows[0]

    def row_or_none(self, key):
        rows = [row for row in self.ledger.active() if row['key'] == key]
        return rows[0] if rows else None

    # ------------------------------------------------------------ GitHub reads

    def exact_job(self, claim):
        """The exact claimed job by id; a missing or odd object is unobservable, not changed."""
        p = claim['payload']
        try:
            job = self.api.get('actions/jobs/' + str(p['jobId']), role='monitor')
        except BudgetPause:
            raise
        except Refused as error:
            raise Unobservable('job read failed') from error
        locator = 'https://api.github.com/repos/' + self.policy['repository'] + '/check-runs/' + str(p['checkRunId'])
        try:
            if job['id'] != p['jobId'] or job['run_id'] != p['runId'] or job['check_run_url'] != locator or \
                    job['name'] != p['jobPolicy']['apiName'] or sorted(job['labels']) != sorted(p['labels']) or \
                    job['status'] not in {'queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending'}:
                self.incident('github-job-identity-anomaly', claim['key'])
                raise Unobservable('job identity anomaly')
        except (KeyError, TypeError) as error:
            raise Unobservable('job shape') from error
        return job

    def fresh(self, claim):
        """Pre-listener freshness: run, job and PR must still be exactly the claimed ones."""
        p = claim['payload']
        try:
            run = self.api.get('actions/runs/' + str(p['runId']), role='monitor')
            job = self.exact_job(claim)
            if run['repository']['id']!=REPOSITORY_ID or run['repository']['full_name']!=self.policy['repository'] or \
                    run['head_repository']['id']!=REPOSITORY_ID or run['id']!=p['runId'] or run['workflow_id']!=p['flow']['id'] or \
                    run['head_sha']!=p['headSha'] or run['run_attempt']!=p['runAttempt']:
                raise Superseded('claim identity moved')
            ref=reference(run,p['jobPolicy'])
            if ref['sha']!=p['github']['sha'] or ref['ref']!=p['github']['ref'] or run['path']!=p['flow']['path'] or run['event']!=p['github']['event_name']:
                raise Superseded('claim workflow identity moved')
            if p['prNumber'] is not None:
                pr=self.api.get('pulls/'+str(p['prNumber']),role='monitor')
                if pr['state']!='open' or pr['head']['sha']!=p['headSha'] or pr['head']['repo']['id']!=REPOSITORY_ID or pr['base']['repo']['id']!=REPOSITORY_ID:
                    raise Superseded('PR head moved')
        except (Superseded, BudgetPause):
            raise
        except (Refused, KeyError, TypeError, AttributeError) as error:
            raise Unobservable('pre-listener read failed') from error
        return run, job

    def observed(self, claim, ok, what='github'):
        """Consecutive unobservable reads are counted; one success resets the streak."""
        p = claim['payload']
        if ok:
            if p.get('observationFailures'):
                self.ledger.update(claim['key'], lambda s, _: (s, {'observationFailures': 0, 'firstUnobservedAt': None}))
            return False
        count = p.get('observationFailures', 0) + 1
        first = p.get('firstUnobservedAt') or timestamp()
        self.ledger.update(claim['key'], lambda s, _: (s, {'observationFailures': count, 'firstUnobservedAt': first}))
        exhausted = count >= self.option('observationFailureLimit') and \
            utcnow() - parse_utc(first) >= timedelta(seconds=60)
        if exhausted:
            self.incident('observation-failures', claim['key'], what=what, count=count)
        return exhausted

    def confirmed(self, claim, name, value):
        """True only when the same anomaly was already seen at least CONFIRM_SECONDS ago.

        GitHub updates runner busy and job status separately; one read of an
        assignment race must never cancel a healthy job.
        """
        seen = dict(claim['payload'].get('anomalies') or {})
        first = seen.get(name)
        if first is not None and first.get('value') == value:
            return utcnow() - parse_utc(first['at']) >= timedelta(seconds=CONFIRM_SECONDS)
        seen[name] = {'value': value, 'at': timestamp()}
        self.ledger.update(claim['key'], lambda s, _: (s, {'anomalies': seen}))
        self.incident('assignment-anomaly-seen', claim['key'], anomaly=name)
        return False

    def clear_anomalies(self, claim):
        if claim['payload'].get('anomalies'):
            self.ledger.update(claim['key'], lambda s, _: (s, {'anomalies': {}}))

    def owned_runner(self, claim):
        """The exact owned registration by id; None only on HTTP 404."""
        p = claim['payload']
        endpoint = 'repos/' + self.policy['repository'] + '/actions/runners/' + positive(p['runnerId'])
        try:
            runner, _ = self.api.request(endpoint, role='monitor')
        except BudgetPause:
            raise
        except Refused as error:
            raise Unobservable('runner read failed') from error
        if runner is None:
            return None
        try:
            custom = sorted(x['name'] for x in runner['labels'] if x['type'] == 'custom')
            if runner['id'] != p['runnerId'] or runner['name'] != p['runnerName'] or custom != sorted(p['labels']) or \
                    type(runner['busy']) is not bool:
                raise QuarantineRequired('runner-ownership-mismatch')
            group = runner.get('runner_group_id')
            if group is not None and group != self.policy['runnerGroupId']:
                raise QuarantineRequired('runner-ownership-mismatch')
        except (KeyError, TypeError) as error:
            raise Unobservable('runner shape') from error
        return runner

    def group_proven(self, runner):
        group = runner.get('runner_group_id')
        if group is not None:
            return type(group) is int and group == self.policy['runnerGroupId']
        membership = self.policy.get('runnerGroupMembership')
        if not membership:
            return False  # Unproven membership keeps the quarantine.
        rows = self.api.pages(membership['endpoint'], key='runners', role='monitor', absolute=True)
        return any(row.get('id') == runner.get('id') and row.get('name') == runner.get('name') for row in rows)

    # ------------------------------------------------------------ root protocol

    def status(self, claim=None, lookup=None):
        request = {'schemaVersion': 1, 'operation': 'status', 'opId': uuid.uuid4().hex, 'issuedUtc': timestamp()}
        if claim is not None: request['key'] = claim_key(claim['payload'])
        if lookup is not None: request['lookupOpId'] = lookup
        response = self.remote.call('status', {'request': request, 'files': {}})
        if response.get('accepted') is not True or not isinstance(response.get('result'), dict) or \
                not isinstance(response.get('state'), dict):
            raise BudgetPause('root status unavailable')
        state = response['state']
        if state.get('claim') is not None and not isinstance(state['claim'], dict):
            raise BudgetPause('root status shape')
        self.refresh_root(response, claim)
        return response

    def observed_root(self):
        value = self.ledger.meta('observedRoot')
        if value is None:
            return {'bootId': self.policy['remote']['bootId'], 'epoch': self.policy['remote']['epoch']}
        return value

    def refresh_root(self, response, claim):
        """Adopt a new root boot/epoch only from a status that proves a reconciled, clean, pinned host."""
        observed = self.observed_root(); state = response['state']; result = response['result']
        if response.get('bootId') == observed['bootId'] and state.get('bootId') == observed['bootId'] and \
                state.get('rootEpoch') == observed['epoch']:
            return
        remote = self.policy['remote']; owned = state.get('claim'); epoch = state.get('rootEpoch')
        ours = claim is not None and owned is not None and owned.get('key') == claim_key(claim['payload'])
        checks = {
            'identity': result.get('identity') == {'projectId': remote['project'], 'instanceId': str(remote['instanceId']),
                                                   'instanceName': remote['name']},
            'bundle': result.get('bundleSha256') == remote['bundleSha256'],
            'bootReconciled': state.get('bootReconciled') is True and isinstance(state.get('bootId'), str) and
                              bool(BOOT.fullmatch(state['bootId'])) and state.get('bootId') == response.get('bootId'),
            'inventoryClean': result.get('inventoryClean') is True,
            'watchdogReady': result.get('watchdogReady') is True,
            'quarantine': state.get('quarantine') is None,
            'epochAdvanced': type(epoch) is int and epoch > observed['epoch'],
            'claimClean': owned is None or ours and owned.get('phase') == 'CLEAN'}
        if not all(checks.values()):
            self.incident('root-identity-changed', None if claim is None else claim['key'],
                          failed=sorted(name for name, value in checks.items() if not value))
            raise BudgetPause('root boot or epoch changed without reconciled clean evidence')
        with self.ledger.transaction():
            self.ledger.set_meta('observedRoot', {'bootId': state['bootId'], 'epoch': epoch,
                                                  'statusOpId': response['opId'], 'refreshedUtc': timestamp()})
        self.incident('root-epoch-refreshed', None if claim is None else claim['key'], epoch=epoch)

    def request(self, operation, p, seq, extra=None):
        observed = self.observed_root()
        request = {'schemaVersion': 1, 'operation': operation, 'opId': uuid.uuid4().hex,
                   'issuedUtc': timestamp(), 'key': claim_key(p), 'bootId': observed['bootId'],
                   'rootEpoch': observed['epoch'], 'controllerGeneration': self.ledger.generation, 'seq': seq}
        request.update(extra or {})
        return request

    def mutate(self, operation, claim, extra=None, files=None):
        """One durable root mutation; a pending one is looked up before any replay."""
        key = claim['key']; row = self.row(key); p = row['payload']
        pending = p.get('pendingRoot', {})
        blocking = sorted(name for name in pending if name != operation)
        if blocking:
            raise RootPending('root ' + blocking[0] + ' unresolved')
        packet = pending.get(operation)
        if packet is None:
            seq = 1 if operation == 'claim' else p.get('rootSeq', 0) + 1
            request = self.request(operation, p, seq, extra)
            encoded = {}
            for name, body in (files or {}).items():
                section = 'admission' if name == 'admission.json' else 'jit'
                request[section] = {'path': '/var/lib/jcv-ci/heavy/private/inbox/' + request['opId'] + '/' + name,
                                    'sha256': hashlib.sha256(body).hexdigest()}
                encoded[name] = base64.b64encode(body).decode()
            packet = {'request': request, 'files': encoded}
            # Every remote intent and sequence is committed before the write.
            self.ledger.update(key, lambda s, q: (s, {'rootSeq': seq, 'pendingRoot': dict(q.get('pendingRoot', {}), **{operation: packet})}))
            try:
                response = self.remote.call(operation, packet)
            except NotSent:
                self.ledger.update(key, lambda s, q: (s, {'pendingRoot': {n: v for n, v in q.get('pendingRoot', {}).items() if n != operation}}))
                raise BudgetPause('root transport did not start')
        else:
            response = self.resolve(row, operation, packet)
        return self.settle(key, operation, packet, response)

    def resolve(self, row, operation, packet):
        """Definitive correlated journal result, a replay of never-journalled bytes, or wait."""
        op_id = packet['request']['opId']
        looked = self.status(row, lookup=op_id)
        lookup = looked['result'].get('lookup')
        if not isinstance(lookup, dict) or type(lookup.get('intent')) is not bool:
            raise BudgetPause('root lookup unavailable')
        stored = lookup.get('result')
        if stored is not None:
            expected = hashlib.sha256(canonical(packet['request'])).hexdigest()
            refusal = stored.get('refusal') if isinstance(stored, dict) else None
            if not isinstance(stored, dict) or stored.get('opId') != op_id or stored.get('operation') != operation or \
                    stored.get('requestSha256') != expected or type(stored.get('accepted')) is not bool or \
                    not stored['accepted'] and (not isinstance(refusal, dict) or not isinstance(refusal.get('code'), str)):
                raise QuarantineRequired('root-journal-mismatch')
            if not stored['accepted'] and refusal['code'] in UNRESOLVED:
                raise RootPending('root journal holds no definitive result')
            return dict(stored, resolvedByLookup=True)
        if lookup['intent']:
            raise RootPending('root intent has no result yet')
        # Never journalled: identical bytes under the same opId are idempotent at the gateway.
        replays = row['payload'].get('pendingReplays', 0) + 1
        self.ledger.update(row['key'], lambda s, _: (s, {'pendingReplays': replays}))
        if replays in (3, 10, 30):
            self.incident('root-replay-repeated', row['key'], operation=operation, count=replays)
        try:
            return self.remote.call(operation, packet)
        except NotSent:
            raise BudgetPause('root transport did not start')

    def settle(self, key, operation, packet, response):
        """Erase the definitive pending packet and apply its effect in the same transaction."""
        accepted = response['accepted'] is True
        refusal = response.get('refusal') if not accepted else None
        code = None if accepted else refusal['code']
        retryable = not accepted and code in ROOT_RETRYABLE and refusal.get('retryable') is True
        result = response.get('result') if isinstance(response.get('result'), dict) else {}
        summary = {'opId': packet['request']['opId'], 'accepted': accepted, 'code': code,
                   'rootUtc': response.get('rootUtc') if isinstance(response.get('rootUtc'), str) else None,
                   'resolvedByReconcile': response.get('resolvedByReconcile') is True, 'result': result}
        def change(state, p):
            pending = {n: v for n, v in p.get('pendingRoot', {}).items() if n != operation}
            acks = dict(p.get('rootAcks', {}), **{operation: summary})
            new, updates = (self.accepted_effect if accepted else self.refused_effect)(operation, state, p, response, code, retryable)
            return new, dict(updates, pendingRoot=pending, rootAcks=acks, pendingReplays=0)
        self.ledger.update(key, change)
        if accepted and operation == 'release':
            final = self.ledger.db.execute('SELECT state,payload FROM claims WHERE claim_key=?', (key,)).fetchone()
            payload = decode(final[1])
            if final[0] == 'DONE' and payload.get('githubStatus') == 'queued' and payload.get('retryable') is not True:
                self.queued_not_retried(key, payload.get('rootDrainReason') or payload.get('reason'))
        if packet.get('files'):
            self.ledger.checkpoint()
        if not accepted:
            if not retryable and code not in NOT_APPLIED:
                self.incident('root-refusal', key, operation=operation, code=code)
            raise RootRefused(code, retryable)
        return response

    def accepted_effect(self, operation, state, p, response, _code, _retryable):
        if operation == 'claim':
            return ('REGISTERING' if state == 'CLAIMED' else state), {
                'rootClaimed': True, 'postStarted': False, 'registrationIntentAt': timestamp(), 'rootRetryableRefusals': 0}
        if operation == 'prepare':
            return state, {'prepareAckAt': timestamp(), 'rootRetryableRefusals': 0}
        if operation == 'run':
            # The idle window starts at the root's own acknowledgment, also when it was recovered from the journal.
            started = timestamp()
            try:
                stamp = parse_utc(response.get('rootUtc'))
                if stamp <= utcnow(): started = timestamp(stamp)
            except Refused:
                pass
            return state, {'listenerStartedAt': started, 'rootRetryableRefusals': 0}
        if operation == 'cancel':
            return state, {'cancelNeeded': False, 'cancelAckAt': timestamp()}
        if operation == 'release':
            owned = response.get('state', {}).get('claim') if isinstance(response.get('state'), dict) else None
            released = (response.get('result') or {}).get('released') == p.get('task') or \
                response.get('resolvedByReconcile') is True and (owned is None or owned.get('key') != claim_key(p))
            if not released or owned is not None and owned.get('key') == claim_key(p):
                return 'QUARANTINED', {'reason': 'root-release-mismatch'}
            return 'DONE', {'success': p.get('successAfterRelease') is True,
                            'retryable': p.get('retryAfterRelease') is True, 'releasedUtc': timestamp()}
        return state, {}

    def refused_effect(self, operation, state, p, _response, code, retryable):
        count = p.get('rootRetryableRefusals', 0) + 1
        if code in IDENTITY_REFRESH:
            return state, {'rootIdentityRefusal': code}
        if state == 'QUARANTINED':
            # Never overwrite why a claim is quarantined (an unknown POST stays an unknown POST).
            if retryable or code in NOT_APPLIED:
                return state, {'rootRetryableRefusals': count, 'rootRefusal': code}
            return state, {'rootRefusal': code, 'cancelNeeded': False if operation == 'cancel' else p.get('cancelNeeded', False)}
        if code == 'generation-stale':
            return 'QUARANTINED', {'reason': 'controller-generation-stale', 'rootRefusal': code}
        if operation == 'claim':
            if retryable and count <= self.option('maxRetryableRootRefusals'):
                return state, {'rootRetryableRefusals': count}
            return 'DONE', {'abandonedBeforeRoot': True, 'reason': 'root-claim-refused', 'rootRefusal': code,
                            'success': False, 'retryable': False, 'maxPreRootAttempts': self.option('maxPreRootAttempts')}
        if retryable or code in NOT_APPLIED:
            if count > self.option('maxRetryableRootRefusals'):
                if operation in {'prepare', 'run'}:
                    return 'DRAINING', {'reason': 'timeout', 'cancelNeeded': True, 'cancelReason': 'timeout',
                                        'cancelQuarantine': False, 'rootRefusal': code}
                return 'QUARANTINED', {'reason': 'root-' + operation + '-not-converging', 'rootRefusal': code}
            if operation == 'prepare' and state == 'PREPARING':
                return 'REGISTERED', {'rootRetryableRefusals': count}
            return state, {'rootRetryableRefusals': count}
        if operation in {'prepare', 'run'}:
            return 'DRAINING', {'reason': 'controller-abort', 'cancelNeeded': True, 'cancelReason': 'controller-abort',
                                'cancelQuarantine': False, 'rootRefusal': code}
        return 'QUARANTINED', {'reason': 'root-' + operation + '-refused', 'rootRefusal': code, 'cancelNeeded': False}

    def heartbeat(self, key):
        """Renew is a non-journalled keepalive: a fresh seq every time, never replayed."""
        row = self.row(key); p = row['payload']
        if row['state'] not in RENEWING or p['controllerGeneration'] != self.ledger.generation or \
                p.get('rootClaimed') is not True or p.get('cancelNeeded'):
            return None
        seq = p.get('rootSeq', 0) + 1
        packet = {'request': self.request('renew', p, seq), 'files': {}}
        self.ledger.update(key, lambda s, _: (s, {'rootSeq': seq}))
        self.last_renew = time.monotonic()
        try:
            response = self.remote.call('renew', packet)
        except (UnknownWrite, NotSent, BudgetPause):
            self.ledger.update(key, lambda s, _: (s, {'renewFailedAt': timestamp()}))
            return None
        if response['accepted'] is not True:
            self.ledger.update(key, lambda s, _: (s, {'renewRefusal': response['refusal']['code']}))
        return response

    # ------------------------------------------------------------ claim lifecycle

    def abandon(self, claim, reason):
        """A claim that root never acknowledged ends without consuming its generation."""
        row = self.row(claim['key'])
        if row['payload'].get('rootClaimed') or row['payload'].get('pendingRoot'):
            raise Refused('root-claimed rows cannot be abandoned')
        self.ledger.transition(row['key'], {'CLAIMED'}, 'DONE', abandonedBeforeRoot=True, reason=reason,
                               success=False, retryable=False, maxPreRootAttempts=self.option('maxPreRootAttempts'))
        self.incident('claim-abandoned-before-root', row['key'], reason=reason)

    def pre_root_pause(self, claim, error):
        attempts = claim['payload'].get('preRootAttempts', 0) + 1
        self.ledger.update(claim['key'], lambda s, _: (s, {'preRootAttempts': attempts}))
        if attempts >= self.option('maxPreRootAttempts'):
            self.abandon(claim, 'pre-root-attempts-exhausted')
        raise error

    def hold_admission(self, code):
        until = timestamp(utcnow() + timedelta(seconds=self.option('admissionHoldSeconds')))
        with self.ledger.transaction():
            self.ledger.set_meta('admissionHold', {'code': code, 'untilUtc': until})
        self.incident('admission-hold', None, code=code, until=until)

    def root_ready(self, root, require_idle=True):
        state = root['state']; result = root['result']; remote = self.policy['remote']
        checks = {'quarantine': state.get('quarantine') is None, 'bootReconciled': state.get('bootReconciled') is True,
                  'inventoryClean': result.get('inventoryClean') is True, 'watchdogReady': result.get('watchdogReady') is True,
                  'slotFree': result.get('slotBusy') is False,
                  'identity': result.get('identity') == {'projectId': remote['project'], 'instanceId': str(remote['instanceId']),
                                                         'instanceName': remote['name']},
                  'bundle': result.get('bundleSha256') == remote['bundleSha256']}
        if require_idle:
            checks['claimFree'] = state.get('claim') is None
        return sorted(name for name, value in checks.items() if not value)

    def admission(self):
        """Fresh preconditions for a NEW claim only; existing claims never wait on them."""
        if self.policy['mode'] != 'claims':
            raise Refused('new claim admission requires claims mode')
        if self.admitted is not None:
            return self.admitted
        hold = self.ledger.meta('admissionHold')
        if hold is not None and utcnow() < parse_utc(hold['untilUtc']):
            raise BudgetPause('admission hold: ' + hold['code'])
        try:
            release_fresh(self.policy)
        except (Refused, OSError) as error:
            self.incident('runner-release-not-fresh', None, error=type(error).__name__)
            raise BudgetPause('runner release not fresh') from error
        if getattr(self.api, 'remaining', None) is not None and self.api.remaining < 1000:
            raise BudgetPause('no claim below API reserve')
        failed = self.root_ready(self.status())
        if failed:
            self.incident('root-not-ready', None, failed=failed)
            raise BudgetPause('root not ready for a new claim')
        self.admitted = True
        return True

    def register(self, claim, admitted=False):
        key = claim['key']; row = self.row(key); p = row['payload']
        if p.get('rootClaimed') or row['state'] != 'CLAIMED':
            return
        try:
            _, job = self.fresh(row)
            if job['status'] != 'queued':
                return self.abandon(row, 'not-queued-before-root')
            if getattr(self.api, 'remaining', None) is not None and self.api.remaining < 1000:
                raise BudgetPause('no registration below API reserve')
            repo = self.api.get('', role='monitor')
            if repo.get('id') != REPOSITORY_ID or (repo.get('permissions') or {}).get('admin') is not True:
                self.hold_admission('registration-permission')
                return self.abandon(row, 'registration-permission-absent')
            if not admitted:
                self.admission()
        except Superseded:
            return self.abandon(row, 'superseded-before-root')
        except BudgetPause as error:
            return self.pre_root_pause(row, error)
        suffix = '{}-{}-{}-{}'.format(p['runId'], p['runAttempt'], p['jobId'], row['generation'])
        name = 'jcv-staging-' + suffix
        # Not yet pinned anywhere: a delayed claim gets a fresh bounded approval.
        approval = {'schemaVersion': 1, 'github': p['github'], 'server': p['server'],
                    'checkRunId': p['checkRunId'], 'expiresUtc': timestamp(utcnow() + timedelta(hours=2)),
                    'resourceProof': self.policy['resourceProof']}
        row = self.ledger.transition(key, {'CLAIMED'}, 'CLAIMED', runnerName=name, approval=approval, task='ci-' + suffix)
        remote = self.policy['remote']
        pins = {'projectId': remote['project'], 'instanceId': str(remote['instanceId']),
                'instanceName': remote['name'], 'bundleSha256': remote['bundleSha256'],
                'admissionSha256': hashlib.sha256(canonical(approval)).hexdigest(),
                'resourceProof': self.policy['resourceProof'], 'rootReceipt': remote['rootReceipt'],
                'fullReceipt': remote['fullReceipt']}
        try:
            self.mutate('claim', row, {'task': 'ci-' + suffix, 'runnerName': name, 'labels': p['labels'],
                                       'claimGeneration': row['generation'],
                                       'maxRunSeconds': self.policy.get('maxRunSeconds', 7200), 'pins': pins})
        except RootRefused as error:
            if not error.retryable and error.code in ADMISSION_HOLD: self.hold_admission(error.code)
            raise
        self.post_registration(self.row(key))

    def drain(self, claim, reason, quarantine=False):
        """Persist the cancel intent first, then deliver it; a crash resumes the same intent."""
        def change(state, _):
            fields = {'cancelNeeded': True, 'cancelReason': reason, 'cancelQuarantine': quarantine}
            if state in {'DRAINING', 'CLEAN', 'QUARANTINED'}:
                return state, fields
            return 'DRAINING', dict(fields, reason=reason)
        row = self.ledger.update(claim['key'], change)
        if reason == 'wrong-assignment':
            self.ledger.update(row['key'], lambda s, q: (s, {'wrongAssignments': q.get('wrongAssignments', 0) + 1}))
        return self.send_cancel(self.row(row['key']))

    def send_cancel(self, claim):
        p = claim['payload']
        return self.mutate('cancel', claim, {'reason': p['cancelReason'], 'quarantine': p.get('cancelQuarantine') is True})

    def quarantine(self, claim, reason, cancel=None):
        def change(state, _):
            fields = {'reason': reason, 'quarantinedAt': timestamp()}
            if cancel is not None:
                fields.update(cancelNeeded=True, cancelReason=cancel, cancelQuarantine=True, rootQuarantined=True)
            return 'QUARANTINED', fields
        row = self.ledger.update(claim['key'], change)
        self.incident('claim-quarantined', row['key'], reason=reason)
        if cancel is not None:
            try:
                self.send_cancel(self.row(row['key']))
            except (UnknownWrite, BudgetPause, RootRefused):
                pass  # The quarantine and cancel intent are durable; the next tick resolves delivery.
        return self.row(row['key'])

    def post_unknown(self, claim, reason='jit-post-unknown'):
        return self.quarantine(claim, reason, cancel='jit-post-unknown')

    def owner_unknown(self, claim):
        same = claim['payload']['controllerGeneration'] == self.ledger.generation
        # A newer controller never cancels the earlier generation's running claim.
        return self.quarantine(claim, 'owner-unknown', cancel='wrong-assignment' if same else None)

    def post_registration(self, claim):
        key = claim['key']; row = self.row(key); p = row['payload']; name = p['runnerName']
        if p['controllerGeneration'] != self.ledger.generation:
            return self.drain(row, 'controller-abort')
        renewed = self.heartbeat(key)
        if not isinstance(renewed, dict) or renewed.get('accepted') is not True:
            raise BudgetPause('root lease not renewed; registration deferred')
        # Root claim is not a stale permit to register a moved job.
        try:
            _, job = self.fresh(self.row(key))
        except Superseded:
            return self.drain(row, 'superseded')
        except Unobservable:
            if self.observed(self.row(key), False): return self.drain(self.row(key), 'controller-abort')
            raise
        self.observed(self.row(key), True)
        if job['status'] != 'queued':
            return self.drain(row, 'superseded')
        if getattr(self.api, 'remaining', None) is not None and self.api.remaining < 1000:
            raise BudgetPause('no registration below API reserve')
        # Pre-reserve the rate token before marking the POST started. No token
        # exhaustion may be confused with an unknown registration outcome.
        if isinstance(self.api, Github):
            self.ledger.reserve('monitor')
        self.ledger.transition(key, {'REGISTERING'}, 'REGISTERING', postStarted=True, postStartedAt=timestamp())
        try:
            value, _ = self.api.request('repos/' + self.policy['repository'] + '/actions/runners/generate-jitconfig',
                method='POST', body={'name': name, 'runner_group_id': self.policy['runnerGroupId'],
                                    'labels': p['labels'], 'work_folder': '_work'}, role='monitor',
                **({'reserved': True} if isinstance(self.api, Github) else {}))
        except NotSent:
            self.ledger.transition(key, {'REGISTERING'}, 'REGISTERING', postStarted=False)
            raise BudgetPause('registration tool did not start')
        except Declined as declined:
            self.ledger.transition(key, {'REGISTERING'}, 'REGISTERING', registrationResolved=True,
                                   registrationDeclined={'httpStatus': declined.status})
            if declined.status in (401, 403):
                self.hold_admission('registration-declined')
            return self.drain(self.row(key), 'controller-abort')
        except UnknownWrite:
            return self.post_unknown(self.row(key))
        runner = value.get('runner') if isinstance(value, dict) else None
        encoded = value.get('encoded_jit_config') if isinstance(value, dict) else None
        if not isinstance(runner, dict) or runner.get('name') != name or type(encoded) is not str or \
                not encoded or len(encoded) > 65536 or type(runner.get('id')) is not int or runner['id'] <= 0:
            return self.post_unknown(self.row(key), 'registration-response-invalid')
        rid = positive(runner['id']); data = encoded.encode()
        private = self.ledger.directory / ('jit-' + rid)
        fd = os.open(private, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            remaining = memoryview(data)
            while remaining: remaining = remaining[os.write(fd, remaining):]
            os.fsync(fd)
        finally: os.close(fd)
        directory = os.open(self.ledger.directory, os.O_RDONLY | os.O_DIRECTORY)
        try: os.fsync(directory)
        finally: os.close(directory)
        self.ledger.transition(key, {'REGISTERING'}, 'REGISTERED', runnerId=runner['id'],
                               jitPrivatePath=str(private), jitSha256=hashlib.sha256(data).hexdigest(), registrationResolved=True,
                               registrationReceivedAt=timestamp())

    def read_jit(self, claim):
        p = claim['payload']; path = Path(p['jitPrivatePath'])
        if path.parent != self.ledger.directory or path.name != 'jit-' + positive(p['runnerId']):
            raise QuarantineRequired('private-jit-locator')
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            info = os.fstat(fd); data = os.read(fd, 65537)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1 or \
                    len(data) > 65536 or hashlib.sha256(data).hexdigest() != p['jitSha256']:
                raise QuarantineRequired('private-jit-bytes')
        finally: os.close(fd)
        return data

    def remove_jit(self, claim):
        p = claim['payload']; name = p.get('jitPrivatePath')
        if name is None or p.get('jitErased'): return
        path = Path(name)
        if path.parent != self.ledger.directory or path.name != 'jit-' + positive(p['runnerId']):
            raise QuarantineRequired('private-jit-locator')
        try: fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        except FileNotFoundError: fd = None
        if fd is not None:
            try:
                info = os.fstat(fd); body = os.read(fd, 65537)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1 or \
                        hashlib.sha256(body).hexdigest() != p['jitSha256']:
                    raise QuarantineRequired('private-jit-bytes')
                again = path.lstat()
                if (again.st_dev, again.st_ino) != (info.st_dev, info.st_ino): raise QuarantineRequired('private-jit-inode')
                path.unlink()
            finally: os.close(fd)
            directory = os.open(self.ledger.directory, os.O_RDONLY | os.O_DIRECTORY)
            try: os.fsync(directory)
            finally: os.close(directory)
        if self.row_or_none(claim['key']) is not None:
            self.ledger.update(claim['key'], lambda s, _: (s, {'jitErased': True}))
        self.ledger.checkpoint()

    def sweep_jit(self):
        """Delete private JIT files that no active claim still needs (e.g. after DONE)."""
        needed = {row['payload'].get('jitPrivatePath') for row in self.ledger.active()}
        for path in self.ledger.directory.glob('jit-*'):
            if str(path) in needed: continue
            info = path.lstat()
            if stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and re.fullmatch('jit-[1-9][0-9]*', path.name):
                path.unlink()

    def prepare(self, claim, root):
        key = claim['key']; p = claim['payload']
        if utcnow() - parse_utc(p['registrationReceivedAt']) > timedelta(seconds=self.option('registeredWaitSeconds')):
            return self.drain(claim, 'timeout')
        if root['result'].get('slotBusy') is not False:
            raise BudgetPause('heavy slot busy; registration kept')
        data = self.read_jit(claim)
        try:
            _, job = self.fresh(claim)
        except Superseded:
            return self.drain(claim, 'superseded')
        except Unobservable:
            if self.observed(claim, False): return self.drain(self.row(key), 'controller-abort')
            raise
        self.observed(claim, True)
        if job['status'] != 'queued':
            return self.drain(claim, 'superseded')
        row = self.ledger.transition(key, {'REGISTERED'}, 'PREPARING', prepareIntentAt=timestamp())
        self.mutate('prepare', row, files={'admission.json': canonical(p['approval']), 'jit.b64': data})
        self.remove_jit(self.row(key))  # Root holds the JIT now; erase the local copy at once.

    def start_listener(self, claim):
        try:
            _, job = self.fresh(claim)
        except Superseded:
            return self.drain(claim, 'superseded')
        except Unobservable:
            if self.observed(claim, False): return self.drain(self.row(claim['key']), 'controller-abort')
            raise
        self.observed(claim, True)
        if job['status'] != 'queued':
            return self.drain(claim, 'superseded')
        self.mutate('run', claim)

    def observe_running(self, claim, owned):
        """Root RUNNING/FENCED_RUNNING: GitHub's exact job decides; reads never cancel workload."""
        key = claim['key']; p = claim['payload']
        same = p['controllerGeneration'] == self.ledger.generation
        try:
            job = self.exact_job(claim)
        except Unobservable:
            self.observed(claim, False)
            return  # Root deadline and P2 guard bound the workload meanwhile.
        self.observed(claim, True)
        rid = job.get('runner_id')
        ours = p.get('runnerId') is not None and rid == p['runnerId'] and job.get('runner_name') in (None, p.get('runnerName'))
        if job['status'] in {'in_progress', 'completed'} and rid not in (None, 0) and not ours:
            if self.confirmed(claim, 'foreign-runner', rid):
                return self.owner_unknown(self.row(key))
            return
        if not same:
            return  # A restarted controller neither renews nor cancels; root fences and finishes.
        if job['status'] == 'completed':
            conclusion = job.get('conclusion')
            if conclusion in {'cancelled', 'timed_out'}:
                return self.drain(claim, 'github-cancelled' if conclusion == 'cancelled' else 'timeout')
            seen = p.get('githubCompletedSeenAt')
            if seen is None:
                self.ledger.update(key, lambda s, _: (s, {'githubCompletedSeenAt': timestamp()}))
                seen = timestamp()
            remaining = owned.get('runRemainingSeconds')
            # Normal completion precedes root terminal/cleanup; wait, but only up to a bound.
            if utcnow() - parse_utc(seen) > timedelta(seconds=self.option('terminalGraceSeconds')) or \
                    type(remaining) in (int, float) and remaining <= 0:
                return self.drain(claim, 'timeout')
            return
        if job['status'] == 'in_progress':
            self.clear_anomalies(claim)
            if claim['state'] != 'RUNNING':
                self.ledger.update(key, lambda s, _: ('RUNNING', {'assignmentConfirmedAt': timestamp()}))
            return
        if job['status'] != 'queued':
            return
        started = p.get('listenerStartedAt')
        if started is None:
            self.ledger.update(key, lambda s, _: (s, {'listenerStartedAt': timestamp()}))
            return
        if utcnow() - parse_utc(started) <= timedelta(seconds=self.option('idleSeconds')):
            return
        try:
            runner = self.owned_runner(claim)
        except Unobservable:
            self.observed(claim, False); return
        # Our own runner took some other job (or left) while ours stays queued: a
        # known owner, so a bounded wrong-assignment, never a global quarantine.
        if runner is None or runner['busy'] is True:
            if self.confirmed(self.row(key), 'own-runner-busy-while-queued', 'gone' if runner is None else 'busy'):
                return self.drain(self.row(key), 'wrong-assignment')
            return
        # An idle listener is no workload, but the assignment may be landing right now.
        if self.confirmed(self.row(key), 'own-runner-idle-while-queued', 'idle'):
            return self.drain(self.row(key), 'timeout')

    def runner_absent(self, claim):
        """Exact evidence that our registration is gone, or None while unprovable."""
        p = claim['payload']
        evidence = {'runnerName': p['runnerName'], 'runnerId': p.get('runnerId'), 'task': p['task'], 'httpStatus': 404}
        if p.get('runnerId') is None:
            if p.get('postStarted') and not p.get('registrationDeclined'):
                return None  # Registration outcome unknown: never claim absence.
            return evidence  # Never registered: no POST, or GitHub declined it.
        runner = self.owned_runner(claim)
        if runner is not None:
            if runner['busy'] is not False:
                return None
            endpoint = 'repos/' + self.policy['repository'] + '/actions/runners/' + positive(p['runnerId'])
            try:
                self.api.request(endpoint, method='DELETE', role='monitor')
            except (UnknownWrite, Declined, NotSent):
                return None  # Re-read next tick; a DELETE is idempotent.
            if self.owned_runner(claim) is not None:
                return None
        self.ledger.update(claim['key'], lambda s, _: (s, {'runnerAbsentAt': timestamp()}))
        return evidence

    def finish(self, claim, root):
        key = claim['key']; p = claim['payload']; owned = root['state']['claim']
        cleanup = owned.get('cleanup')
        if not isinstance(cleanup, dict) or cleanup.get('cleanupPassed') is not True:
            raise QuarantineRequired('root-clean-without-cleanup')
        if claim['state'] not in {'CLEAN', 'QUARANTINED'}:
            claim = self.ledger.update(key, lambda s, _: ('CLEAN', {'rootOutcome': owned.get('outcome'),
                                                                    'rootDrainReason': owned.get('drainReason')}))
        self.remove_jit(claim)
        absent = self.runner_absent(self.row(key))
        if absent is None:
            return
        # The registration must already be gone before reading the queued job:
        # otherwise an assignment could land between that read and the deletion.
        try:
            job = self.exact_job(claim)
        except Unobservable:
            if self.observed(claim, False): raise QuarantineRequired('github-job-unobservable')
            return
        self.observed(claim, True)
        rid = job.get('runner_id')
        ours = p.get('runnerId') is not None and rid == p['runnerId'] and job.get('runner_name') in (None, p.get('runnerName'))
        if job['status'] == 'completed':
            conclusion = job.get('conclusion')
            if conclusion not in CONCLUSIONS or not isinstance(job.get('completed_at'), str):
                return  # GitHub has not settled the exact terminal yet; never invent one.
            parse_utc(job['completed_at'])
            if rid not in (None, 0) and not ours:
                if self.confirmed(self.row(key), 'foreign-runner', rid): raise QuarantineRequired('owner-unknown')
                return
            receipt = root['result'].get('terminalReceipt') if isinstance(root['result'].get('terminalReceipt'), dict) else {}
            # Three separate terminals: GitHub exact job, root workload receipt, cleanup and runner 404.
            success = conclusion == 'success' and ours and owned.get('outcome') == 'completed' and \
                owned.get('drainReason') is None and owned.get('evidenceIncomplete') is False and \
                receipt.get('readable') is True and receipt.get('matchesClaim') is True and \
                receipt.get('terminalPassed') is True and receipt.get('cleanupPassed') is True and \
                receipt.get('locator') == owned.get('terminal') and owned.get('terminal') is not None
            extra = {'github': {'status': 'completed', 'conclusion': conclusion, 'completedUtc': job['completed_at']},
                     'disposition': 'terminal'}
            retry = False
        elif job['status'] == 'queued':
            if rid not in (None, 0):
                if self.confirmed(self.row(key), 'foreign-runner', rid): raise QuarantineRequired('owner-unknown')
                return
            success = False
            extra = {'github': {'status': 'queued', 'conclusion': None, 'completedUtc': None},
                     'disposition': 'queued-owned-clean', 'runnerAbsent': absent}
            p2_guard_stop = any(isinstance(reason, str) and reason.startswith('p2-guard:')
                                for reason in (p.get('reason'), owned.get('drainReason')))
            retry = not p2_guard_stop and \
                (p.get('reason') in QUEUED_REASONS or owned.get('drainReason') in ROOT_QUEUED_RETRY_REASONS) and \
                claim['retries'] < 2 and p.get('wrongAssignments', 0) < 2
            if p.get('wrongAssignments', 0) >= 2:
                self.incident('wrong-assignment-limit', key, count=p['wrongAssignments'])
        else:
            return  # in_progress/waiting: GitHub still owns the outcome.
        if 'release' not in p.get('pendingRoot', {}):
            self.ledger.update(key, lambda s, _: (s, {'successAfterRelease': success, 'retryAfterRelease': retry,
                                                      'githubConclusion': extra['github']['conclusion'],
                                                      'githubStatus': extra['github']['status']}))
        self.mutate('release', self.row(key), extra)

    def scan_late_registration(self, claim, root):
        """A late registration is diagnostic until it is exactly owned and removed; absence proves nothing."""
        key = claim['key']; p = claim['payload']
        runners = self.api.pages('actions/runners', key='runners', role='monitor')
        matches = [r for r in runners if r.get('name') == p.get('runnerName')]
        if not matches:
            return
        if len(matches) > 1:
            self.incident('late-registration-ambiguous', key, count=len(matches)); return
        found = matches[0]
        try:
            custom = sorted(x['name'] for x in found['labels'] if x['type'] == 'custom')
        except (KeyError, TypeError):
            return
        if custom != sorted(p['labels']) or type(found.get('id')) is not int or not self.group_proven(found):
            self.incident('late-registration-unproven', key); return
        self.ledger.update(key, lambda s, _: (s, {'lateRegistration': {'runnerId': found['id']}}))
        owned = root['state'].get('claim')
        if found.get('busy') is not False or owned is not None and owned.get('phase') != 'CLEAN':
            return  # Never blind-delete: root must be clean and the runner idle.
        endpoint = 'repos/' + self.policy['repository'] + '/actions/runners/' + positive(found['id'])
        try:
            self.api.request(endpoint, method='DELETE', role='monitor')
        except (UnknownWrite, Declined, NotSent):
            return
        after, _ = self.api.request(endpoint, role='monitor')
        if after is None:
            self.ledger.update(key, lambda s, _: (s, {'lateRegistrationRemoved': {
                'runnerId': found['id'], 'runnerName': found['name'], 'verifiedUtc': timestamp()}}))
            self.incident('late-registration-removed', key, runnerId=found['id'])

    def quarantined(self, claim, root):
        p = claim['payload']
        if p.get('cancelNeeded'):
            return self.send_cancel(claim)
        self.remove_jit(claim)
        if p.get('reason') in POST_UNKNOWN and not p.get('lateRegistrationRemoved'):
            self.scan_late_registration(claim, root)
        # Never leaves QUARANTINED without an audited release.

    def monitor(self, claim):
        key = claim['key']; row = self.row(key); p = row['payload']
        pending = sorted(p.get('pendingRoot', {}))
        if pending:
            try: self.mutate(pending[0], row)
            except RootRefused: pass  # The definitive refusal is already applied.
            except (RootPending, UnknownWrite):
                # Never replay or race it, but keep the lease: a slow prepare must not be
                # fenced by our own wait. Renew is not a phase change and is never replayed.
                self.keepalive()
                raise
            row = self.row_or_none(key)
            if row is None: return
            p = row['payload']
        if row['state'] == 'CLAIMED' and not p.get('rootClaimed'):
            if self.policy['mode'] != 'claims':
                return self.abandon(row, 'drain-only')
            if p.get('controllerGeneration') != self.ledger.generation:
                return self.abandon(row, 'restart-before-root')
            return self.register(row)
        root = self.status(row)
        owned = root['state'].get('claim')
        if owned is not None and owned.get('key') != claim_key(p):
            raise QuarantineRequired('root-claim-owner-unknown')
        if owned is not None and owned.get('runnerId') is not None and owned['runnerId'] != p.get('runnerId'):
            raise QuarantineRequired('root-runner-mismatch')
        if row['state'] == 'QUARANTINED':
            return self.quarantined(row, root)
        if owned is None:
            ack = p.get('rootAcks', {}).get('release', {})
            if row['state'] == 'CLEAN' and ack.get('accepted') is not False and \
                    (ack.get('result') or {}).get('released') == p.get('task'):
                self.remove_jit(row)
                self.ledger.transition(key, {'CLEAN'}, 'DONE', success=p.get('successAfterRelease') is True,
                                       retryable=p.get('retryAfterRelease') is True)
                return
            raise QuarantineRequired('root-claim-missing')
        if row['state'] == 'REGISTERING' and p.get('postStarted') and p.get('registrationResolved') is not True:
            return self.post_unknown(row)  # A crash after POST started is an unknown registration.
        if p.get('cancelNeeded'):
            return self.send_cancel(row)
        phase = owned.get('phase')
        if phase not in {'CLAIMED', 'PREPARING'} or row['state'] in {'DRAINING', 'CLEAN'}:
            self.remove_jit(row)
        same = p['controllerGeneration'] == self.ledger.generation
        if phase == 'CLEAN':
            return self.finish(row, root)
        if row['state'] in {'DRAINING', 'CLEAN'}:
            return  # Our cancel is acknowledged; root stops and cleans on its own.
        if phase in {'DRAINING', 'TERMINAL'}:
            if row['state'] not in {'DRAINING', 'CLEAN'}:
                self.ledger.update(key, lambda s, _: ('DRAINING', {'rootDrainReason': owned.get('drainReason')}))
            return
        if phase in {'RUNNING', 'FENCED_RUNNING'}:
            if same and phase == 'RUNNING': self.heartbeat(key)
            if phase == 'FENCED_RUNNING' and row['state'] != 'FENCED_RUNNING':
                self.ledger.update(key, lambda s, _: ('FENCED_RUNNING', {}))
            return self.observe_running(self.row(key), owned)
        if not same:
            # A restarted controller never continues an older generation's pre-workload claim.
            return self.drain(row, 'controller-abort')
        self.heartbeat(key)
        row = self.row(key)
        if phase == 'PREPARING':
            return  # Root owns an in-flight prepare; it fences a lost one itself.
        if phase == 'PREPARED':
            if row['payload'].get('listenerStartedAt') is not None:
                return  # Launch acknowledged; the observer moves itself to RUNNING or root fences it.
            return self.start_listener(row)
        if row['state'] == 'REGISTERING':
            return self.post_registration(row)
        if row['state'] == 'PREPARING':
            self.ledger.transition(key, {'PREPARING'}, 'REGISTERED'); return
        if row['state'] == 'REGISTERED':
            return self.prepare(row, root)

    # ------------------------------------------------------------ audited release

    def audited_release(self, path, digest):
        """Narrow operator release of a QUARANTINED claim, bound to exact ledger and root facts."""
        if not DIGEST.fullmatch(digest or ''):
            raise Refused('audit digest required')
        audit = decode(protected_file(path, digest, limit=1 << 16))
        rows = self.ledger.active()
        if len(rows) != 1 or rows[0]['state'] != 'QUARANTINED':
            raise Refused('audit needs exactly one quarantined claim')
        row = rows[0]; p = row['payload']
        event = self.ledger.db.execute("SELECT max(id) FROM events WHERE claim_key=? AND state='QUARANTINED'", (row['key'],)).fetchone()[0]
        expected = {'schemaVersion', 'purpose', 'claimKey', 'reason', 'runnerName', 'quarantineEventId',
                    'ledgerPayloadSha256', 'rootRelease', 'reviewer', 'approvedUtc'}
        if not isinstance(audit, dict) or set(audit) != expected or audit['schemaVersion'] != 1 or \
                type(audit['schemaVersion']) is not int or audit['purpose'] != AUDIT_PURPOSE or \
                audit['claimKey'] != row['key'] or audit['reason'] != p.get('reason') or \
                audit['runnerName'] != p.get('runnerName') or audit['quarantineEventId'] != event or \
                audit['ledgerPayloadSha256'] != hashlib.sha256(canonical(p)).hexdigest() or \
                not isinstance(audit['reviewer'], str) or not re.fullmatch(r'[A-Za-z0-9_.@ -]{1,64}', audit['reviewer']):
            raise Refused('audit does not bind this exact quarantine')
        parse_utc(audit['approvedUtc'])
        if p.get('pendingRoot') or p.get('cancelNeeded'):
            raise Refused('unknown root write still pending; an audit cannot clear it')
        if p.get('reason') in POST_UNKNOWN and not p.get('lateRegistrationRemoved'):
            raise Refused('unknown registration has no removed late owned registration')
        if p.get('reason') == 'controller-generation-stale':
            raise Refused('another controller generation is active at root')
        root = self.status(row)
        owned = root['state'].get('claim')
        if owned is not None and (owned.get('key') != claim_key(p) or owned.get('phase') != 'CLEAN'):
            raise Refused('root claim is not clean')
        failed = self.root_ready(root, require_idle=False)
        failed = [name for name in failed if name != 'slotFree']
        if failed:
            raise Refused('root not reconciled clean: ' + ','.join(failed))
        required = p.get('rootClaimed') is True or p.get('rootQuarantined') is True
        release = audit['rootRelease']
        if required and owned is not None:
            raise Refused('root claim must be archived before local audit')
        root_receipt = None
        if required or release is not None:
            if not isinstance(release, dict) or set(release) != {'opId'} or not re.fullmatch('[0-9a-f]{32}', str(release['opId'])):
                raise Refused('root audited release receipt required')
            looked = self.status(row, lookup=release['opId'])['result'].get('lookup') or {}
            stored = looked.get('result')
            if not isinstance(stored, dict) or stored.get('operation') != 'reconcile' or stored.get('accepted') is not True or \
                    stored.get('opId') != release['opId']:
                raise Refused('root audited release receipt not found')
            detail = (stored.get('result') or {}).get('auditedRelease')
            if not isinstance(detail, dict) or detail.get('opId') != release['opId'] or \
                    not DIGEST.fullmatch(str(detail.get('auditSha256', ''))) or \
                    not DIGEST.fullmatch(str(detail.get('bindingSha256', ''))) or \
                    type(detail.get('rootEpoch')) is not int or detail['rootEpoch'] > root['state']['rootEpoch']:
                raise Refused('root audited release effect missing')
            archived = detail.get('archivedClaim')
            if p.get('rootClaimed') is True or archived is not None:
                if not isinstance(archived, dict) or not isinstance(archived.get('key'), dict) or \
                        canonical(archived['key']) != canonical(claim_key(p)) or \
                        type(archived.get('claimGeneration')) is not int or archived['claimGeneration'] != row['generation'] or \
                        archived.get('task') != p['task'] or archived.get('runnerName') != p['runnerName'] or \
                        archived.get('runnerId') is not None and archived['runnerId'] != p.get('runnerId') or \
                        archived.get('disposition') != 'audited' or archived.get('success') is not False or \
                        archived.get('retryable') is not False:
                    raise Refused('root archive does not bind this claim')
            if p.get('rootQuarantined') is True and not isinstance(detail.get('clearedQuarantine'), dict):
                raise Refused('root quarantine release effect missing')
            root_receipt = {'opId': release['opId'], 'auditSha256': detail['auditSha256'],
                            'bindingSha256': detail['bindingSha256'], 'rootEpoch': detail['rootEpoch']}
        if p.get('runnerId') is not None and self.owned_runner(row) is not None:
            raise Refused('owned registration still present')
        receipt = {'path': str(path), 'sha256': digest, 'releasedUtc': timestamp(), 'rootRelease': root_receipt}
        if owned is not None:
            # Root still holds our clean claim: resume ordinary exact-terminal release.
            self.ledger.transition(row['key'], {'QUARANTINED'}, 'CLEAN', auditedRelease=receipt, reason='audited')
        else:
            self.ledger.transition(row['key'], {'QUARANTINED'}, 'DONE', auditedRelease=receipt, success=False, retryable=False)
        self.remove_jit(row)
        return self.incident('quarantine-audited-release', row['key'], reason=p.get('reason'),
                             rootClaim=owned is not None)

    # ------------------------------------------------------------ discovery

    def discover(self,start,end,status='queued'):
        # Split the REST 1000-result cap. A saturated second remains unknown.
        suffix='actions/runs?status='+status+'&created='+timestamp(start)+'..'+timestamp(end)
        data=self.api.get(suffix+'&per_page=1')
        if data['total_count']>=1000:
            if end-start<=timedelta(seconds=1):raise Refused('saturated discovery window')
            middle=start+(end-start)/2
            return self.discover(start,middle,status)+self.discover(middle,end,status)
        return self.api.pages(suffix,key='workflow_runs')

    def durable_discover(self, start, end, status):
        """Publish a scan only after every page; resume its exact cursor."""
        name = 'scan:' + status
        row = self.ledger.db.execute('SELECT value FROM meta WHERE key=?', (name,)).fetchone()
        cursor = decode(row[0]) if row else {'windows': [[timestamp(start), timestamp(end)]], 'page': 0, 'rows': {}, 'pageIds': []}
        def save():
            self.ledger.db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', (name, json.dumps(cursor, sort_keys=True)))
        while cursor['windows']:
            low, high = cursor['windows'][0]
            suffix = 'actions/runs?status=' + status + '&created=' + low + '..' + high
            if cursor['page'] == 0:
                data = self.api.get(suffix + '&per_page=1')
                count = data.get('total_count') if isinstance(data, dict) else None
                if type(count) is not int or count < 0: raise Refused('discovery count invalid')
                if count >= 1000:
                    left = parse_utc(low); right = parse_utc(high)
                    if right - left <= timedelta(seconds=1): raise Refused('saturated discovery window')
                    midpoint = timestamp(left + (right-left)/2)
                    cursor['windows'][:1] = [[low, midpoint], [midpoint, high]]
                    save(); continue
                cursor['page'] = 1; cursor['pageIds'] = []; save()
            data, headers = self.api.request('repos/' + self.policy['repository'] + '/' + suffix
                + '&per_page=100&page=' + str(cursor['page']))
            rows = data.get('workflow_runs') if isinstance(data, dict) else None
            if not isinstance(rows, list): raise Refused('discovery page invalid')
            for run in rows:
                identity = positive(run['id']) if isinstance(run, dict) else positive(None)
                if identity in cursor['pageIds']: raise Refused('duplicate discovery page identity')
                cursor['pageIds'].append(identity)
                # Overlap at split boundaries is intentional. A new attempt or
                # moved job is revalidated from its full run before any claim.
                cursor['rows'][identity] = run
            if 'rel="next"' in headers.get('link', ''):
                cursor['page'] += 1
                if cursor['page'] > 10: raise Refused('discovery REST cap violated')
            else:
                cursor['windows'].pop(0); cursor['page'] = 0; cursor['pageIds'] = []
            save()
        rows = list(cursor['rows'].values())
        self.ledger.db.execute('DELETE FROM meta WHERE key=?', (name,))
        return rows

    def run_candidates(self, summary, flow):
        run=self.api.get('actions/runs/'+str(summary['id']))
        jobs=self.api.pages('actions/runs/'+str(run['id'])+'/attempts/'+positive(run['run_attempt'])+'/jobs',key='jobs')
        items=[]
        for kind in flow['jobs']:
            matching=[j for j in jobs if isinstance(j,dict) and j.get('name')==kind['apiName']]
            if len(matching)!=1:continue
            try:items.append(candidate(self.api,self.policy,run,matching[0],flow,kind))
            except Unobservable:continue
            except BudgetPause:raise
            except Refused:continue
        return items

    def tick(self):
        self.admitted = None
        claims=self.ledger.active()
        if len(claims)>1:raise Refused('ledger capacity violated')
        self.sweep_jit()
        if claims:
            try:self.monitor(claims[0])
            except QuarantineRequired as required:
                row=self.row_or_none(claims[0]['key'])
                if row is not None and row['state']!='QUARANTINED':self.quarantine(row,required.reason)
                raise BudgetPause('claim quarantined: '+required.reason) from required
            except RootRefused as refusal:
                raise BudgetPause('root refusal applied: '+refusal.code) from refusal
            except UnknownWrite as error:
                # The intent stays journalled; the next tick looks it up before anything else.
                raise RootPending('root mutation outcome unknown') from error
            except (KeyError,TypeError,ValueError,AttributeError) as error:
                self.incident('monitor-internal-error',claims[0]['key'],error=type(error).__name__)
                raise BudgetPause('monitor input malformed') from error
            return []
        if self.policy.get('mode') not in {'discovery','claims'}:
            return []
        stored = self.ledger.db.execute("SELECT value FROM meta WHERE key='discoveryBatch'").fetchone()
        if stored is None:
            end = utcnow(); repo = self.api.get('')
            if repo['id'] != REPOSITORY_ID: raise Refused('discovery repository changed')
            scanned = self.ledger.db.execute("SELECT value FROM meta WHERE key='lastActiveScan'").fetchone()
            statuses = ['queued']
            if scanned is None or end-parse_utc(scanned[0]) >= timedelta(minutes=5):
                statuses += ['waiting', 'requested', 'pending', 'in_progress']
            batch = {'start': repo['created_at'], 'end': timestamp(end), 'statuses': statuses,
                     'scanIndex': 0, 'runs': {}, 'runIndex': 0, 'runFailures': {}}
        else: batch = decode(stored[0])
        batch.setdefault('runFailures', {})
        def save_batch():
            self.ledger.db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)',
                ('discoveryBatch', json.dumps(batch, sort_keys=True)))
        save_batch()
        while batch['scanIndex'] < len(batch['statuses']):
            status = batch['statuses'][batch['scanIndex']]
            rows = self.durable_discover(parse_utc(batch['start']), parse_utc(batch['end']), status)
            for row in rows: batch['runs'][positive(row['id'])] = row
            batch['scanIndex'] += 1; save_batch()
        if len(batch['statuses']) > 1:
            self.ledger.db.execute('INSERT OR REPLACE INTO meta VALUES (?,?)', ('lastActiveScan', batch['end']))
        found = []; runs = list(batch['runs'].values())
        def skip(reason, **detail):
            self.incident(reason, None, **detail)
            batch['runIndex'] += 1; save_batch()
        while batch['runIndex'] < len(runs):
            summary = runs[batch['runIndex']]
            flow=next((f for f in self.policy['workflows'] if isinstance(summary,dict) and f['id']==summary.get('workflow_id') and f['path']==summary.get('path')),None)
            if flow is None:
                batch['runIndex'] += 1; save_batch(); continue
            rid=str(summary.get('id'))
            try:items=self.run_candidates(summary,flow)
            except Unobservable as error:
                # A deleted or malformed run is skipped, never retried forever at one index.
                skip('discovery-run-unobservable', runId=rid, error=type(error).__name__); continue
            except BudgetPause:
                failures=batch['runFailures'].get(rid,0)+1; batch['runFailures'][rid]=failures; save_batch()
                if failures>self.option('observationFailureLimit'):
                    skip('discovery-run-skipped', runId=rid, failures=failures); continue
                raise
            except (Refused,KeyError,TypeError,ValueError,AttributeError) as error:
                skip('discovery-run-invalid', runId=rid, error=type(error).__name__); continue
            for item in items:
                found.append(item)
                if self.policy['mode']!='claims':continue
                self.admission()
                try: claim=self.ledger.claim(item)
                except Refused as error:
                    if str(error) in {'duplicate or exhausted claim', 'pre-root attempts exhausted'}:
                        self.queued_not_retried(item['key'], str(error))
                    continue
                batch['runIndex'] += 1; save_batch()
                try: self.register(claim, admitted=True)
                except RootRefused as refusal:
                    raise BudgetPause('root refusal applied: '+refusal.code) from refusal
                except UnknownWrite as error:
                    raise RootPending('root mutation outcome unknown') from error
                return found
            batch['runIndex'] += 1; save_batch()
        self.ledger.db.execute("DELETE FROM meta WHERE key='discoveryBatch'")
        return found


def line(**fields):
    print(json.dumps(dict(fields, at=utcnow().strftime('%Y-%m-%d(%a) %H:%M:%S UTC')), sort_keys=True), flush=True)


def main(argv=None):
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--policy',type=Path,required=True)
    parser.add_argument('--policy-sha256',required=True)
    parser.add_argument('--state',type=Path,default=Path('/var/lib/jcv-staging-ci-queue'))
    parser.add_argument('--once',action='store_true')
    parser.add_argument('--quarantine-audit',type=Path)
    parser.add_argument('--quarantine-audit-sha256')
    args=parser.parse_args(argv)
    if not DIGEST.fullmatch(args.policy_sha256):raise Refused('policy digest required')
    policy=policy_bytes(protected_file(args.policy,args.policy_sha256))
    has_remote=isinstance(policy.get('remote'),dict)
    if args.quarantine_audit is not None and policy['mode'] not in {'drain-only','claims'}:
        raise Refused('audited release needs drain-only or claims policy')
    if policy['mode'] in {'disabled','discovery'}:
        # Disabled stays inert: never create a ledger, never reach GitHub or staging.
        # Reconciling an existing claim is a write; it needs explicit drain-only.
        active=Ledger.inspect(args.state)
        if active:
            line(event='incident',reason='active-claims-need-drain-only',mode=policy['mode'],claimKeys=structural(active))
            return 2
        if policy['mode']=='disabled':
            line(disabled=True,claims=False);return 0
    ledger=Ledger(args.state)
    try:
        api=Github(ledger,policy['repository'],membership=(policy.get('runnerGroupMembership') or {}).get('endpoint'))
        controller=Controller(policy,ledger,api,Remote(policy,ledger) if has_remote else None)
        if args.quarantine_audit is not None:
            controller.audited_release(args.quarantine_audit,args.quarantine_audit_sha256);return 0
        while True:
            try:
                rows=controller.tick()
                line(mode=policy['mode'],candidates=len(rows),activeClaims=len(ledger.active()))
            except BudgetPause as error:
                line(event='queue-paused',owner='Codex',reason=type(error).__name__,
                     cause=structural(str(error)),activeClaims=len(ledger.active()))
                if args.once:return 2
            except Refused as error:
                line(event='queue-refused',reason=type(error).__name__,cause=structural(str(error)))
                if args.once:return 2
            if args.once:return 0
            time.sleep(15)
    finally:ledger.close()


if __name__=='__main__':
    try:raise SystemExit(main())
    except (Refused,OSError,KeyError,TypeError,sqlite3.Error) as error:
        print(json.dumps({'refused':type(error).__name__}));raise SystemExit(2)

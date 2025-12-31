#!/usr/bin/env python3
"""Run a prepared low-UID unit under the existing managed host lease.

This root observer stays outside the task cgroup. It never logs JIT credentials
or a task environment, and marks update attempts/digest drift as failures.
A CI task runs only for its exact persistent claim (ci_fence): the gate inside
the slot lease moves PREPARED -> RUNNING, the terminal receipt (with sampled
task telemetry and a copy of the raw resource proof) is persisted outside the
task before TERMINAL is committed, and CLEAN only follows a passed cleanup.
Listener exit or stdout is never GitHub success; that stays an API readback.
"""

import argparse
import sys
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import threading
import time
from types import SimpleNamespace
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree, tree_digest
import ci_fence

CGROUP = Path('/sys/fs/cgroup')
PROC = Path('/proc')
SAMPLE_SECONDS = 1.0
SAMPLE_LIMIT = 8000
WORKER_COMM = 'Runner.Worker'
# The Worker scan runs on its own faster loop; a scan stall longer than the limit could
# hide a short-lived Worker, so the observation then stays unknown. Sampling is a lower
# bound, never a proof that no Worker existed.
WORKER_SCAN_SECONDS = 0.2
WORKER_GAP_LIMIT = 0.6


def own_unit():
    """The systemd unit this observer runs in (the gateway launches jcv-ci-run-<task>)."""
    for line in Path('/proc/self/cgroup').read_text().splitlines():
        if line.startswith('0::'):
            return Path(line[3:]).name
    return None


class Telemetry:
    """Producer of task resource samples, read from outside the task cgroup.

    Samples are lower bounds at a fixed interval, with gaps and read errors
    reported; they are not continuous compliance. The final row is taken after
    the unit stopped (cgroup gone) so the terminal observation is explicit.
    A separate faster loop (and every sample) scans the task cgroup tree for a
    Runner.Worker process from root /proc, outside the task, recording the largest
    gap between scans: an observation of no Worker, never a proof of absence.
    """

    def __init__(self, group, root, interval=SAMPLE_SECONDS, limit=SAMPLE_LIMIT, proc=PROC,
                 worker_interval=WORKER_SCAN_SECONDS):
        self.group = Path(group)
        self.root = Path(root)
        self.proc = Path(proc)
        self.worker_interval = worker_interval
        self.interval = interval
        self.limit = limit
        self.rows = []
        self.dropped = 0
        self.errors = 0
        self.raw = {}
        self.limits = None
        self.worker = {'processScans': 0, 'samplesWithWorker': 0, 'scanErrors': 0, 'maxScanGapSeconds': None}
        self.last_scan = None
        self.scan_lock = threading.Lock()
        self.started = time.monotonic()
        self.stopping = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.worker_thread = threading.Thread(target=self._worker_loop, daemon=True)

    def _read(self, name):
        return (self.group / name).read_text()

    def _worker_present(self):
        for directory in [self.group, *[path for path in self.group.rglob('*') if path.is_dir()]]:
            for pid in (directory / 'cgroup.procs').read_text().split():
                try:
                    if (self.proc / pid / 'comm').read_text().strip().startswith(WORKER_COMM):
                        return True
                except FileNotFoundError:
                    continue  # exited while scanning
        return False

    def scan_worker(self):
        with self.scan_lock:
            try:
                present = self._worker_present()
            except FileNotFoundError:
                return  # the task cgroup does not exist (not started yet, or already stopped)
            except OSError:
                self.worker['scanErrors'] += 1
                return
            now = time.monotonic()
            if self.last_scan is not None:
                gap = round(now - self.last_scan, 3)
                if self.worker['maxScanGapSeconds'] is None or gap > self.worker['maxScanGapSeconds']:
                    self.worker['maxScanGapSeconds'] = gap
            self.last_scan = now
            self.worker['processScans'] += 1
            if present:
                self.worker['samplesWithWorker'] += 1

    def _worker_loop(self):
        while not self.stopping.wait(self.worker_interval):
            self.scan_worker()

    def sample(self):
        row = {'elapsedSeconds': round(time.monotonic() - self.started, 3)}
        try:
            current = int(self._read('memory.current'))
            try:
                peak = int(self._read('memory.peak'))
            except FileNotFoundError:
                peak = current
            row.update(memoryBytes=current, memoryPeakBytes=peak, tasks=int(self._read('pids.current')))
            self.raw = {'memory.events': self._read('memory.events'), 'pids.events': self._read('pids.events')}
            if self.limits is None:
                self.limits = {name: self._read(name) for name in ['memory.high', 'memory.max', 'pids.max']}
            self.scan_worker()
        except FileNotFoundError:
            pass  # The task cgroup is gone (not started yet, or already stopped).
        except (OSError, ValueError):
            self.errors += 1
        try:
            info = os.statvfs(self.root)
            row['disk'] = {'capacityBytes': info.f_blocks * info.f_frsize,
                           'usedBytes': (info.f_blocks - info.f_bfree) * info.f_frsize}
        except OSError:
            self.errors += 1
        if len(self.rows) < self.limit:
            self.rows.append(row)
        else:
            self.dropped += 1
        return row

    def _loop(self):
        while not self.stopping.wait(self.interval):
            self.sample()

    def start(self):
        self.sample()
        self.thread.start()
        self.worker_thread.start()

    def finish(self):
        self.stopping.set()
        for thread in [self.thread, self.worker_thread]:
            if thread.is_alive():
                thread.join(timeout=10)
        terminal = self.sample()  # after the unit stopped: the explicit terminal observation
        cgroup_rows = [row for row in self.rows if 'memoryBytes' in row]
        times = [row['elapsedSeconds'] for row in self.rows]
        gaps = [b - a for a, b in zip(times, times[1:])]
        return {'schemaVersion': 1, 'samples': self.rows, 'droppedSamples': self.dropped, 'readErrors': self.errors,
                'intervalSeconds': self.interval, 'maxGapSeconds': round(max(gaps), 3) if gaps else None,
                'effectiveLimits': self.limits, 'finalEvents': self.raw,
                'peaks': {'memoryBytes': max([max(r['memoryBytes'], r['memoryPeakBytes']) for r in cgroup_rows],
                                             default=None),
                          'tasks': max([r['tasks'] for r in cgroup_rows], default=None),
                          'diskUsedBytes': max([r['disk']['usedBytes'] for r in self.rows if 'disk' in r],
                                               default=None)},
                'lastCgroupSampleElapsed': cgroup_rows[-1]['elapsedSeconds'] if cgroup_rows else None,
                'terminalObservation': terminal, 'worker': dict(self.worker),
                'scope': 'sampled lower bounds from outside the task; not continuous compliance'}


def observer_resources():
    """This observer's own cgroup events (separate from the task budget)."""
    try:
        line = next(x for x in Path('/proc/self/cgroup').read_text().splitlines() if x.startswith('0::'))
        group = CGROUP / line[3:].lstrip('/')
        return {name: (group / name).read_text() for name in ['memory.events', 'pids.events']}
    except (OSError, StopIteration):
        return None


def worker_logs(runner_root):
    """Worker_* names in the task's runner/_diag, never through a link; None when unreadable."""
    try:
        fd = os.open(runner_root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
    except OSError:
        return None
    try:
        try:
            diag = os.open('_diag', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=fd)
        except FileNotFoundError:
            return []  # the Listener never wrote diagnostics
        except OSError:
            return None
        try:
            return sorted(name for name in os.listdir(diag) if name.startswith('Worker_'))
        finally:
            os.close(diag)
    finally:
        os.close(fd)


def worker_evidence(sampled, logs):
    """What root observed about a Runner.Worker in this task: seen, not seen, or unknown.

    workerSeen False is an observation, not a proof of absence: every Worker scan of the
    task cgroup (root /proc, outside the task) succeeded with no gap above
    WORKER_GAP_LIMIT and saw none, and the runner left no Worker_* diagnostics before
    cleanup. A job could only hide a Worker by being approved (only its exact check run
    is), deleting its own diagnostics and finishing inside one scan gap; that residual
    is why a queued release also needs the controller's runner 404 before its job read.
    """
    worker = sampled.get('worker') if isinstance(sampled, dict) else None
    evidence = {'workerSeen': None, 'basis': 'sampled', 'diagWorkerLogs': logs, 'worker': worker,
                'gapLimitSeconds': WORKER_GAP_LIMIT,
                'scope': 'root observation from outside the task; a lower bound, not proof of absence'}
    if isinstance(worker, dict) and worker.get('samplesWithWorker', 0) > 0 or logs:
        evidence['workerSeen'] = True
    elif isinstance(worker, dict) and logs == [] and worker.get('scanErrors') == 0 and \
            worker.get('processScans', 0) > 0 and (worker.get('maxScanGapSeconds') is None and
                                                   worker.get('processScans') == 1 or
                                                   isinstance(worker.get('maxScanGapSeconds'), (int, float)) and
                                                   worker['maxScanGapSeconds'] <= WORKER_GAP_LIMIT):
        evidence['workerSeen'] = False
    return evidence


def copy_resource_proof(task, directory):
    """Copy the exact raw proof bytes the admission named into the task-external receipt."""
    admission = json.loads((task / 'policy' / 'admission.json').read_text())
    proof = admission.get('resourceProof')
    if not isinstance(proof, dict) or set(proof) != {'path', 'sha256'}:
        return None
    data = Path(proof['path']).read_bytes()
    if hashlib.sha256(data).hexdigest() != proof['sha256']:
        return {'path': proof['path'], 'sha256': proof['sha256'], 'copied': False, 'reason': 'bytes differ'}
    target = directory / ('resource-proof-' + proof['sha256'] + '.json')
    with target.open('xb') as file:
        os.chmod(target, 0o644)
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    return {'path': proof['path'], 'sha256': proof['sha256'], 'copied': True, 'copy': str(target)}


def helper(bundle, name):
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), bundle / name)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def persist(directory, receipt):
    """Publish only in this invocation's exclusive root-owned receipt directory."""
    temporary = directory / 'terminal.new'
    with temporary.open('x') as file:
        os.chmod(temporary, 0o644)
        json.dump(receipt, file, indent=2)
        file.write('\n')
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, directory / 'terminal.json')
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(layout, directory, receipt, *, task, binding, source, stage):
    """Persist the task-external terminal.json, then pin exactly those bytes in the CI claim.

    The observer writes the same file twice (before cleanup, then with the cleanup result);
    each write is recorded with its own digest so the claim always names bytes that exist.
    """
    persist(directory, receipt)
    if source != 'ci':
        return None
    path = directory / 'terminal.json'
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if stage == 'terminal':
        ci_fence.record_terminal(layout, task=task, binding=binding, path=path, digest=digest)
    else:
        ci_fence.record_cleanup(layout, task=task, binding=binding, result=receipt['cleanup'],
                                receipt_sha256=digest)
    return digest


def main(task_id, timeout=7200, wait=900, binding=None):
    if os.geteuid() != 0 or not re.fullmatch('[a-z0-9-]{8,48}', task_id) or not 0 < timeout <= 7200 or not 0 <= wait <= 900:
        raise ValueError('trusted root task id required')
    task = Path('/var/lib/jcv-ci/tasks') / task_id
    for path in [task, task / 'prepared.json', task / 'allocation.json']:
        info = path.lstat()
        if path.is_symlink() or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('task metadata is not root protected')
    prepared = json.loads((task / 'prepared.json').read_text())
    allocation = json.loads((task / 'allocation.json').read_text())
    if prepared['task'] != task_id or prepared['root'] != str(task / 'root'):
        raise ValueError('task metadata identity differs')
    bundle = Path(prepared['bundle'])
    for path in [bundle, Path(prepared['runner']), Path(prepared['node'])]:
        assert_root_tree(path)
    manifest_bytes = (bundle / 'manifest.json').read_bytes()
    if hashlib.sha256(manifest_bytes).hexdigest() != bundle.name:
        raise ValueError('bundle manifest mismatch')
    manifest = json.loads(manifest_bytes)
    controller = bundle / 'with-heavy-slot.py'
    if hashlib.sha256(controller.read_bytes()).hexdigest() != manifest['files']['with-heavy-slot.py']['sha256']:
        raise ValueError('controller drift')
    before = {'runner': tree_digest(Path(prepared['runner'])),
              'node': tree_digest(Path(prepared['node']))}
    if before != manifest['runtimeDigests']:
        raise ValueError('runtime differs from reviewed artifact')
    unit = 'jcv-heavy-task-' + task_id + '.service'
    if prepared['unit'] != unit:
        raise ValueError('unit mismatch')
    unit_path = Path('/etc/systemd/system') / unit
    if unit_path.is_symlink() or unit_path.stat().st_uid != 0 or unit_path.stat().st_mode & 0o022 or \
            hashlib.sha256(unit_path.read_bytes()).hexdigest() != allocation['unitSha256']:
        raise ValueError('unit differs from prepared artifact')
    for name, expected in manifest['files'].items():
        if '/' in name or name in ['.', '..'] or \
                hashlib.sha256((bundle / name).read_bytes()).hexdigest() != expected['sha256']:
            raise ValueError('bundle drift')
    if Path(__file__).resolve() != bundle / 'run-ci-task.py':
        raise ValueError('run the reviewed sealed consumer')
    source = 'ci' if prepared['source'] == 'ci' else 'agent'
    if source == 'ci' and binding is None:
        raise ValueError('a CI task runs only for its exact root claim')
    layout = ci_fence.DEFAULT
    observer = own_unit()
    receipt_parent = Path('/var/lib/jcv-ci/task-receipts')
    # /var/lib/jcv-ci also contains intentionally writable low-UID task roots.
    # Validate its ancestors without treating those task contents as artifacts.
    for directory in [receipt_parent.parent, *receipt_parent.parent.parents]:
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
            raise ValueError('receipt ancestor is not root protected')
    receipt_parent.mkdir(mode=0o755, exist_ok=True)
    assert_root_tree(receipt_parent)
    receipt_directory = receipt_parent / task_id
    receipt_directory.mkdir(mode=0o755)  # Never overwrite another invocation.
    cleaner = helper(bundle, 'cleanup-ci-task.py')
    receipt = {}
    telemetry = []

    def gate(fd):
        # Same lease as the task: exact allocation inventory and PREPARED -> RUNNING.
        receipt['claim'] = ci_fence.begin_run(layout, fd, task=task_id, source=source, binding=binding,
                                              observer_unit=observer) is not None
        sampler = Telemetry(CGROUP / 'system.slice' / unit, prepared['root'])
        sampler.start()
        telemetry.append(sampler)

    def recover(previous_task, fd):
        if previous_task is None:
            fence, _ = cleaner._read_json(cleaner._fence_paths()[0], limit=4096)
            if set(fence) != {'schemaVersion', 'task', 'unit'} or type(fence['schemaVersion']) is not int or fence['schemaVersion'] != 1 or \
                    not isinstance(fence['task'], str) or not re.fullmatch('[a-z0-9-]{8,48}', fence['task']) or \
                    fence['unit'] != 'jcv-heavy-task-' + fence['task'] + '.service':
                raise ValueError('unknown cleanup fence identity')
            previous_task = fence['task']
        result = cleaner.cleanup_task(previous_task, held_lock_fd=fd)
        receipt.setdefault('recoveries', []).append(result)
        persist(receipt_directory, receipt)
        if not result['cleanupPassed']:
            raise RuntimeError('previous allocation cleanup remains blocked')

    def finalize(fd, code):
        # All observations and receipts precede cleanup, under the same lease.
        # Unknown observation/receipt keeps the intent for trusted recovery.
        state = subprocess.run(['/usr/bin/systemctl', 'show', unit,
                                    '--property=ExecMainStatus,ActiveState,ControlGroup'],
                               capture_output=True, text=True, check=True, timeout=10)
        fields = dict(x.split('=', 1) for x in state.stdout.splitlines() if '=' in x)
        after = {'runner': tree_digest(Path(prepared['runner'])),
                     'node': tree_digest(Path(prepared['node']))}
        root = Path(prepared['root'])
        allowed = {'.runner', '.credentials', '.credentials_rsaparams', '.runner_migrated', '.credentials_migrated', 'bin', 'externals', '_diag', '_work'}
        update_attempt = fields.get('ExecMainStatus') in ['3', '4'] or \
                any(x.name not in allowed for x in (root / 'runner').iterdir()) or \
                (root / 'runner/_work/_update').exists()
        receipt.update(task=task_id, bundleSha256=bundle.name,
                allocationSha256=hashlib.sha256((task / 'allocation.json').read_bytes()).hexdigest(),
                preparedSha256=hashlib.sha256((task / 'prepared.json').read_bytes()).hexdigest(),
                approvalSha256=prepared['approvalSha256'], resourceAdmission=prepared.get('resourceProof'),
                claimBinding=binding, observerUnit=observer,
                controllerExitCode=code, unit=fields,
                runtimeBefore=before, runtimeAfter=after, updateAttempt=update_attempt,
                runnerLifecyclePassed=code == 0 and not update_attempt and before == after and
                                      fields.get('ActiveState') == 'inactive',
                githubJobVerification='pending trusted API readback')
        # Evidence failures are recorded, never allowed to skip the cleanup below.
        for name, produce in [('telemetry', lambda: telemetry[0].finish() if telemetry else None),
                              ('workerEvidence', lambda: worker_evidence(receipt.get('telemetry'),
                                                                         worker_logs(root / 'runner'))),
                              ('observerResources', observer_resources),
                              ('resourceProofCopy', lambda: copy_resource_proof(task, receipt_directory)
                               if source == 'ci' else None)]:
            try:
                receipt[name] = produce()
            except (OSError, ValueError, KeyError, TypeError) as error:
                receipt[name] = {'error': type(error).__name__}
        publish(layout, receipt_directory, receipt, task=task_id, binding=binding, source=source, stage='terminal')
        receipt['cleanup'] = cleaner.cleanup_task(task_id, held_lock_fd=fd)
        publish(layout, receipt_directory, receipt, task=task_id, binding=binding, source=source, stage='cleanup')
        if not receipt['cleanup']['cleanupPassed']:
            raise RuntimeError('allocation cleanup remains blocked')

    options = SimpleNamespace(source=prepared['source'], lock=str(layout.lock), state_dir=str(layout.state_dir),
        wait=wait, timeout=timeout, unit=unit, command=[], cleanup_task=task_id)
    helper(bundle, 'with-heavy-slot.py').run(options, finalize=finalize, recover=recover, gate=gate)
    print(json.dumps(receipt))
    return 0 if receipt.get('runnerLifecyclePassed') and receipt.get('cleanup', {}).get('cleanupPassed') else 2


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--task', required=True)
    parser.add_argument('--timeout', type=float, default=7200)
    parser.add_argument('--wait', type=float, default=900)
    parser.add_argument('--claim-key-digest')
    parser.add_argument('--root-epoch', type=int)
    parser.add_argument('--boot-id')
    args = parser.parse_args()
    bound = [args.claim_key_digest, args.root_epoch, args.boot_id]
    if any(x is not None for x in bound) and any(x is None for x in bound):
        parser.error('a claim binding needs --claim-key-digest, --root-epoch and --boot-id')
    binding = None if args.claim_key_digest is None else \
        {'keyDigest': args.claim_key_digest, 'rootEpoch': args.root_epoch, 'bootId': args.boot_id}
    try:
        raise SystemExit(main(args.task, args.timeout, args.wait, binding))
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError, ci_fence.Refused) as error:
        print(json.dumps({'refused': type(error).__name__}))
        raise SystemExit(2)

#!/usr/bin/env python3
"""Offline external root witness against one sealed bundle; never registers GitHub.

The caller runs this exact reviewed source from the sealed artifact. All task
commands are fixed probes. No credentials or production host operations exist.

The persistent root fence (ci_fence) admits one allocation at a time, only on a
same-boot reconciled, empty inventory. The driver never writes fence state: it
refuses foreign state read-only, lets the sealed reconciler create or confirm
the boot receipt, then allocates serially. A successor may have its recipe
files early, but its allocation is attempted while the previous task exists
only as a refusal witness; recovery after a killed or blocked consumer is the
sealed reconciler's natural pass, never a task consumer or ordinary work.
"""
import argparse
import sys
from datetime import datetime, timezone
import urllib.request
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import stat
import subprocess
import time
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree, tree_digest
import ci_fence

# Natural reconciler units; a running one may reclaim an unclaimed proof
# allocation between its preparation and its launch.
FENCE_UNITS = ['jcv-ci-reconcile.service', 'jcv-ci-reconcile.timer', 'jcv-ci-watchdog.service']


def run(command, timeout=40):
    return subprocess.run(command, capture_output=True, text=True, timeout=timeout,
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': 'C.UTF-8'})


def properties(unit):
    result = run(['/usr/bin/systemctl', 'show', unit,
                  '--property=LoadState,FragmentPath,DropInPaths,ActiveState,SubState,MainPID,ControlGroup,InvocationID,ExecMainStartTimestampMonotonic,StateChangeTimestampMonotonic,MemoryMax,MemorySwapMax,TasksMax,AllowedCPUs,CPUQuotaPerSecUSec'])
    if result.returncode:
        raise RuntimeError('unit observation unavailable')
    return dict(line.split('=', 1) for line in result.stdout.splitlines() if '=' in line)


def empty(group):
    if not group:
        return True
    path = Path('/sys/fs/cgroup') / group.lstrip('/') / 'cgroup.events'
    return not path.exists() or dict(line.split() for line in path.read_text().splitlines()).get('populated') == '0'


def live(pid):
    path = Path('/proc') / str(pid) / 'stat'
    try:
        return path.read_text().rsplit(')', 1)[1].split()[0] != 'Z'
    except FileNotFoundError:
        return False


def journal(invocation):
    result = run(['/usr/bin/journalctl', '_SYSTEMD_INVOCATION_ID=' + invocation,
                  '--no-pager', '-o', 'cat'])
    if result.returncode:
        raise RuntimeError('invocation journal unavailable')
    return [json.loads(line) for line in result.stdout.splitlines() if line.startswith('{')]


def wait_start(unit, process):
    deadline = time.monotonic() + 70
    while time.monotonic() < deadline:
        state = properties(unit)
        if state.get('InvocationID'):
            entries = [row for row in journal(state['InvocationID']) if row.get('event') == 'root-proof-start']
            if len(entries) == 1:
                probe = entries[0]
                pid = probe['pid']
                status = (Path('/proc') / str(pid) / 'status').read_text()
                state['probeUidObserved'] = int(next(line for line in status.splitlines() if line.startswith('Uid:')).split()[1])
                writer_pid = probe['writerPid']
                writer_group = (Path('/proc') / str(writer_pid) / 'cgroup').read_text()
                state['writerIdentity'] = {'pid': writer_pid, 'starttime':
                    (Path('/proc') / str(writer_pid) / 'stat').read_text().rsplit(')', 1)[1].split()[19],
                    'cgroup': writer_group}
                task_id = unit.removeprefix('jcv-heavy-task-').removesuffix('.service')
                ticks = Path('/var/lib/jcv-ci/tasks') / task_id / 'root/work/writer-ticks'
                deadline_ticks = time.monotonic() + 3
                previous_tick = ticks.read_text() if ticks.exists() else None
                while time.monotonic() < deadline_ticks:
                    time.sleep(.1)
                    if ticks.exists() and ticks.read_text() != previous_tick:
                        break
                else:
                    raise RuntimeError('writer has not advanced its heartbeat')
                state['writerObserved'] = state['ControlGroup'] in writer_group and ticks.exists()
                return state, probe
        if process.poll() is not None:
            raise RuntimeError('controller exited before external witness')
        time.sleep(.1)
    raise RuntimeError('probe start timeout')


def proxy_kernel_probe(host_port):
    """A trusted child joins only this new proxy cgroup, then drops its UID.

    This witnesses cgroup BPF independently of the proxy's DNS/application
    validator. It does not claim to inherit the service's mount sandbox.
    """
    state = properties('jcv-ci-egress.service')
    if state['ActiveState'] != 'active' or state['ControlGroup'] != '/system.slice/jcv-ci-egress.service':
        raise RuntimeError('proxy cgroup identity differs')
    status = (Path('/proc') / state['MainPID'] / 'status').read_text().splitlines()
    uid = int(next(line for line in status if line.startswith('Uid:')).split()[1])
    gid = int(next(line for line in status if line.startswith('Gid:')).split()[1])
    if not uid or not gid:
        raise RuntimeError('proxy did not get an isolated identity')
    observer_group = Path('/proc/self/cgroup').read_text().strip()
    code = '''import errno, json, os, socket, sys
from pathlib import Path
confined = sys.argv[4] == 'confined'
if confined:
    Path('/sys/fs/cgroup/system.slice/jcv-ci-egress.service/cgroup.procs').write_text(str(os.getpid()))
os.setgroups([])
os.setgid(int(sys.argv[2]))
os.setuid(int(sys.argv[1]))
checks = {}
observations = {}
for name, host, port in [('metadata', '169.254.169.254', 80), ('hostLoopback', '127.0.0.1', int(sys.argv[3]))]:
    peer = socket.socket()
    peer.settimeout(1)
    try:
        peer.connect((host, port))
        checks[name] = not confined
        observations[name] = {'outcome': 'connected'}
    except OSError as error:
        timeout = isinstance(error, TimeoutError) or error.errno == errno.ETIMEDOUT
        denied = error.errno in [errno.EPERM, errno.EACCES]
        checks[name] = confined and (timeout or denied)
        observations[name] = {'outcome': 'timeout' if timeout else 'error',
                              'error': type(error).__name__, 'errno': error.errno}
    finally:
        peer.close()
try:
    checks['publicDnsAllowed'] = bool(socket.getaddrinfo('api.github.com', 443, type=socket.SOCK_STREAM))
except OSError as error:
    checks['publicDnsAllowed'] = False
    observations['dns'] = {'error': type(error).__name__, 'errno': error.errno}
print(json.dumps({'uid': os.getuid(), 'mode': sys.argv[4],
                  'cgroup': Path('/proc/self/cgroup').read_text().strip(),
                  'checks': checks, 'observations': observations}), flush=True)
raise SystemExit(0 if all(checks.values()) else 2)
'''
    rows = []
    for mode in ['control-before', 'confined', 'control-after']:
        row = {'mode': mode, 'passed': False}
        try:
            result = run(['/usr/bin/python3', '-B', '-c', code, str(uid), str(gid), str(host_port), mode], timeout=10)
            row.update(exitCode=result.returncode, stdout=result.stdout[:4096], stderr=result.stderr[:4096])
            witness = json.loads(result.stdout)
            row['witness'] = witness
            exact_group = witness['cgroup'] == '0::' + state['ControlGroup']
            row['passed'] = result.returncode == 0 and witness['uid'] == uid and witness['mode'] == mode and \
                (exact_group if mode == 'confined' else witness['cgroup'] == observer_group) and \
                set(witness['checks']) == {'metadata', 'hostLoopback', 'publicDnsAllowed'} and \
                all(value is True for value in witness['checks'].values())
        except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
            row['failure'] = type(error).__name__
        rows.append(row)
    after = properties('jcv-ci-egress.service')
    stable = after['ActiveState'] == 'active' and all(after[key] == state[key] for key in
             ['InvocationID', 'MainPID', 'ControlGroup'])
    return {'proxyState': state, 'proxyStateAfter': after, 'proxyIdentityStable': stable,
            'observerCgroup': observer_group, 'sameUidBeforeAndAfterControls': rows,
            'passed': stable and all(row['passed'] for row in rows)}


def fence_history(layout):
    """Names of the root fence journals that already hold entries."""
    found = []
    for directory in [layout.ops, layout.boots, layout.keys]:
        try:
            with os.scandir(directory) as entries:
                if any(True for _ in entries):
                    found.append(directory.name)
        except FileNotFoundError:
            pass
    return found


def fence_precheck(layout):
    """Read-only, before any mutation: the proof never overrides or cleans foreign root state."""
    boot = ci_fence.current_boot(layout)
    state = ci_fence.load_state(layout)
    history = fence_history(layout)
    found = ci_fence.inventory(layout)
    units = {}
    for unit in FENCE_UNITS:
        fields = properties(unit)
        units[unit] = {'LoadState': fields.get('LoadState'), 'ActiveState': fields.get('ActiveState')}
    if state is None and history:
        raise ValueError('root fence history survives without its state; operator audit required')
    if state is not None and state['claim'] is not None:
        raise ValueError('root fence holds a CI claim; the offline proof never overlaps it')
    if state is not None and state['quarantine'] is not None:
        raise ValueError('root fence is quarantined')
    if not ci_fence.inventory_clean(found):
        raise ValueError('heavy allocation inventory is not empty; the proof never cleans foreign state')
    if any(row['ActiveState'] != 'inactive' for row in units.values()):
        raise ValueError('a natural reconciler is running and could reclaim unclaimed proof allocations')
    return {'bootId': boot, 'stateBootId': None if state is None else state['bootId'],
            'stateRevision': None if state is None else state['revision'],
            'history': history, 'inventory': found, 'fenceUnits': units}


def fence_status(layout, identity):
    """The fence as the sealed reconciler left it: idle, this boot, this slot inode."""
    boot = ci_fence.current_boot(layout)
    state = ci_fence.load_state(layout) or {}
    found = ci_fence.inventory(layout)
    try:
        receipt, receipt_sha256 = ci_fence.read_json(layout.boots / (boot + '.json'), 1 << 20, layout)
    except FileNotFoundError:
        receipt = receipt_sha256 = None
    try:
        admission = ci_fence.decode(ci_fence.read_protected(layout.admission, 4096, layout))
    except FileNotFoundError:
        admission = None
    checks = {'currentBoot': state.get('bootId') == boot,
              'bootReconciled': state.get('bootReconciled') is True,
              'sameLockInode': state.get('lockIdentity') == identity,
              'noQuarantine': bool(state) and state['quarantine'] is None,
              'noClaim': bool(state) and state['claim'] is None,
              'inventoryClean': ci_fence.inventory_clean(found),
              'bootReceipt': isinstance(receipt, dict) and receipt.get('bootId') == boot and
                             receipt.get('lockIdentity') == identity,
              'admissionAdmits': isinstance(admission, dict) and admission.get('admit') is True and
                                 admission.get('bootId') == boot and admission.get('lockIdentity') == identity}
    return {'bootId': boot, 'rootEpoch': state.get('rootEpoch'), 'revision': state.get('revision'),
            'inventory': found, 'bootReceipt': receipt, 'bootReceiptSha256': receipt_sha256,
            'admission': admission, 'checks': checks, 'idle': all(checks.values())}


def sealed_reconcile(bundle, trigger, output, name):
    """The natural root reconciler from the sealed bundle, with its timer unit's exact argv."""
    result = run(['/usr/bin/python3', '-B', str(bundle / 'staging-ci-reconcile.py'),
                  '--operation', 'reconcile', '--trigger', trigger], timeout=300)
    (output / (name + '-reconcile.json')).write_text(result.stdout)
    try:
        answer = json.loads(result.stdout)
    except ValueError:
        answer = None
    if result.returncode or not isinstance(answer, dict) or answer.get('accepted') is not True or \
            not isinstance(answer.get('result'), dict):
        raise RuntimeError('sealed root reconcile refused; see preserved output')
    return answer['result']


def root_fence_admission(bundle, identity, output, layout):
    """Start only from the reconciler's own boot receipt; the driver never invents admit state."""
    result = sealed_reconcile(bundle, 'boot', output, 'boot')
    status = fence_status(layout, identity)
    if not status['idle']:
        raise ValueError('root fence is not an idle reconciled boot for this slot inode')
    return {'reconcile': result, 'status': status}


def cleanup_step(report, stage, operation):
    try:
        return operation()
    except Exception as error:
        report['cleanupBlocked'] = True
        report['passed'] = False
        report.setdefault('cleanupErrors', []).append({'stage': stage, 'error': type(error).__name__})
        return None


def main(args):
    if os.geteuid() != 0:
        raise ValueError('root replay requires the trusted observer')
    metadata = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    machine_identity = {}
    for key, endpoint in [('name', 'instance/name'), ('id', 'instance/id'), ('project', 'project/project-id'), ('zone', 'instance/zone')]:
        request = urllib.request.Request('http://169.254.169.254/computeMetadata/v1/' + endpoint,
                                         headers={'Metadata-Flavor': 'Google'})
        with metadata.open(request, timeout=3) as response:
            machine_identity[key] = response.read(256).decode()
    permitted = {('jcv-code-dev', '8145180930410995598', 'serious-courage-498515-g0'),
                 ('jcv-staging', '3948745368206475401', 'jcv-code-dev-20261005')}
    if (machine_identity['name'], machine_identity['id'], machine_identity['project']) not in permitted or \
            os.uname().nodename.split('.')[0] != machine_identity['name'] or not machine_identity['zone'].endswith('/asia-east1-b'):
        raise ValueError('replay machine machine_identity differs')
    # The fence now admits one 16 GiB image at a time; the original two-image
    # margin plus the 32 GiB host reserve is kept. Check before installing any
    # factory units; do not weaken prepare's gate.
    capacity = os.statvfs('/var/lib')
    if capacity.f_bavail * capacity.f_frsize < 80 * 1024**3:
        raise ValueError('root replay requires 80 GiB available before mutation')
    def p2_snapshot():
        if machine_identity['name'] != 'jcv-staging':
            return None
        unit = 'jcv-agent-bridge-test.service'
        state = run(['/usr/bin/systemctl', 'show', unit,
                     '--property=MainPID,ActiveState,SubState,User,Group,InvocationID'])
        if state.returncode or 'ActiveState=active\n' not in state.stdout or 'SubState=running\n' not in state.stdout:
            raise ValueError('P2 baseline is not active/running')
        url = 'http://127.0.0.1:9528/api/health'
        with metadata.open(url, timeout=3) as response:
            if response.status != 200:
                raise ValueError('P2 health is not 200')
        return {'unit': state.stdout, 'unitSha256': hashlib.sha256(
            (Path('/etc/systemd/system') / unit).read_bytes()).hexdigest(), 'healthUrl': url, 'healthStatus': 200}
    p2_before = p2_snapshot()
    # Provisioning creates this fixed inode separately. Missing/unsafe state
    # must refuse before home/socket/output fixtures exist, never recreate it.
    lock = Path('/run/jcv-heavy/slot.lock')
    lock_info = lock.lstat()
    if not stat.S_ISREG(lock_info.st_mode) or lock_info.st_uid != 0 or lock_info.st_mode & 0o022:
        raise ValueError('replay requires an existing root-protected lease inode')
    identity = [lock_info.st_dev, lock_info.st_ino]
    bundle = args.bundle.resolve(strict=True)
    assert_root_tree(bundle)
    body = (bundle / 'manifest.json').read_bytes()
    if hashlib.sha256(body).hexdigest() != bundle.name:
        raise ValueError('bundle identity differs')
    manifest = json.loads(body)
    for name, row in manifest['files'].items():
        if '/' in name or name in ['.', '..'] or hashlib.sha256((bundle / name).read_bytes()).hexdigest() != row['sha256']:
            raise ValueError('sealed source drift')
    if Path(__file__).resolve() != bundle / 'root-proof-driver.py':
        raise ValueError('run the reviewed sealed driver')
    before = {name: tree_digest(bundle / name) for name in ['runner', 'node']}
    if before != manifest['runtimeDigests']:
        raise ValueError('runtime artifact drift')
    managed_units = ['jcv-ci-egress.socket', 'jcv-ci-egress.service',
                     'jcv-ci-release-watch.service', 'jcv-ci-release-watch.timer']
    for unit in managed_units:
        state = properties(unit)
        if state['LoadState'] != 'not-found' or state['ActiveState'] != 'inactive' or state['DropInPaths']:
            raise ValueError('offline first install refuses existing service definitions')
    layout = ci_fence.DEFAULT
    fence_before = fence_precheck(layout)
    assert_root_tree(args.output.parent)
    args.output.mkdir(mode=0o755)  # New root-protected evidence directory only.
    root_fence = root_fence_admission(bundle, identity, args.output, layout)
    root_fence['precheck'] = fence_before
    prefix = 'proof-' + os.urandom(6).hex()
    home = Path('/home') / ('jcv-ci-' + prefix)
    host_socket = Path('/run') / ('jcv-ci-' + prefix + '.sock')
    marker = home / 'NONSECRET'
    home.mkdir(mode=0o755)
    marker.write_text('NONSECRET FIXTURE\n')
    marker.chmod(0o644)
    tcp = socket.socket()
    tcp.bind(('127.0.0.1', 0))
    tcp.listen(128)
    unix = socket.socket(socket.AF_UNIX)
    unix.bind(str(host_socket))
    host_socket.chmod(0o666)
    unix.listen(128)
    with socket.create_connection(tcp.getsockname(), timeout=1):
        host_tcp_positive = True
    host_socket_positive = socket.socket(socket.AF_UNIX)
    host_socket_positive.connect(str(host_socket))
    host_socket_positive.close()
    metadata_peer = socket.socket()
    metadata_peer.settimeout(1)
    try:
        metadata_peer.connect(('169.254.169.254', 80))
        metadata_available = True
    except OSError:
        metadata_available = False
    finally:
        metadata_peer.close()
    socket_unit = 'jcv-ci-egress.socket'
    if properties(socket_unit)['ActiveState'] != 'inactive' or \
            properties('jcv-ci-egress.service')['ActiveState'] != 'inactive':
        raise ValueError('refuse to take over an existing active egress service')
    tasks = []
    processes = []
    report = {'schemaVersion': 1, 'purpose': 'offline-root-replay', 'bundle': str(bundle),
              'driverSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'machineIdentity': machine_identity, 'checkedUtc': datetime.now(timezone.utc).isoformat(),
              'displayDate': datetime.now(timezone.utc).strftime('%Y-%m-%d(%a)'),
              'bootId': Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
              'hostPositiveControls': {'homeReadable': marker.read_text() == 'NONSECRET FIXTURE\n',
                                     'tcp': host_tcp_positive, 'unixSocket': True,
                                     'metadataTcpReachable': metadata_available},
              'rootFence': root_fence,
              'registered': False, 'githubJobVerification': 'not attempted', 'passed': False, 'cases': []}

    def stage_recipe(suffix, hold=1, fail=False, variant=None, disk=False, slow_stop=False):
        """Trusted recipe files only (probe and approval); nothing is allocated here."""
        task_id = prefix + '-' + suffix
        options = {'homeMarker': str(marker), 'hostSocket': str(host_socket),
                   'hostPort': tcp.getsockname()[1], 'hold': hold, 'fail': fail, 'diskProbe': disk, 'slowStop': slow_stop}
        source = (bundle / 'root-proof-probe.py').read_text().replace('OPTIONS = {}', 'OPTIONS = ' + repr(options), 1)
        probe = args.output / (suffix + '-probe.py')
        probe.write_text(source)
        probe_hash = hashlib.sha256(source.encode()).hexdigest()
        approval = args.output / (suffix + '-approval.json')
        approval.write_text(json.dumps({'schemaVersion': 1, 'purpose': 'offline-root-replay',
                       'bundleSha256': bundle.name, 'probeSha256': probe_hash}))
        return {'suffix': suffix, 'task': task_id, 'variant': variant, 'probe': probe, 'probeSha256': probe_hash,
                'approval': approval, 'approvalSha256': hashlib.sha256(approval.read_bytes()).hexdigest()}

    def prepare_command(recipe):
        return ['/usr/bin/python3', '-B', str(bundle / 'prepare-ci-task.py'), '--task', recipe['task'],
                '--bundle', str(bundle), '--runner', str(bundle / 'runner'), '--node', str(bundle / 'node'),
                '--mode', 'agent-proof', '--admission', str(recipe['approval']), '--admission-sha256',
                recipe['approvalSha256'], '--probe', str(recipe['probe']),
                '--probe-sha256', recipe['probeSha256']]

    def allocate(recipe):
        """The sealed preparer allocates only on a clean, same-boot reconciled inventory."""
        task_id, suffix, variant = recipe['task'], recipe['suffix'], recipe['variant']
        tasks.append(task_id)  # Reconcile this attempt even when preparation fails.
        result = run(prepare_command(recipe), timeout=120)
        (args.output / (suffix + '-prepare.json')).write_text(result.stdout)
        if result.returncode:
            raise RuntimeError('prepare failed; see preserved receipt')
        prepared = json.loads(result.stdout)
        unit = prepared['unit']
        unit_path = layout.unit_dir / unit
        if variant:
            text = unit_path.read_text()
            if variant == 'network':
                text = text.replace('PrivateNetwork=yes', 'PrivateNetwork=no')
            elif variant == 'home':
                text = text.replace('ProtectHome=yes', 'ProtectHome=no') + '\nBindReadOnlyPaths=' + str(home) + ':' + str(home) + '\n'
            elif variant == 'socket':
                text += '\nBindReadOnlyPaths=' + str(host_socket) + ':' + str(host_socket) + '\n'
            else:
                raise ValueError('unknown reviewed negative control')
            unit_path.write_text(text)
            allocation_path = layout.tasks / task_id / 'allocation.json'
            allocation = json.loads(allocation_path.read_text())
            allocation['unitSha256'] = hashlib.sha256(text.encode()).hexdigest()
            allocation_path.write_text(json.dumps(allocation))
            if run(['/usr/bin/systemctl', 'daemon-reload']).returncode:
                raise RuntimeError('negative control reload failed')
        (args.output / (suffix + '-unit.txt')).write_text(unit_path.read_text())
        return prepared

    def prepare(suffix, **options):
        return allocate(stage_recipe(suffix, **options))

    def refused_allocation(recipe, existing, refusal):
        """While another allocation exists the sealed preparer refuses and allocates nothing."""
        task_id = recipe['task']
        tasks.append(task_id)  # A gate that failed open still gets its allocation cleaned.
        result = run(prepare_command(recipe), timeout=120)
        (args.output / '{}-refused-{}-prepare.json'.format(recipe['suffix'], refusal)).write_text(result.stdout)
        try:
            answer = json.loads(result.stdout)
        except ValueError:
            answer = {}
        rollback = answer.get('rollback') if isinstance(answer, dict) and isinstance(answer.get('rollback'), dict) else {}
        checks = {'preparerExit': result.returncode == 2,
                  'refusal': isinstance(answer, dict) and answer.get('refused') == refusal,
                  'notStarted': isinstance(answer, dict) and answer.get('started') is False,
                  'noRollbackNeeded': rollback.get('attempted') is False,
                  'successorTaskAbsent': not os.path.lexists(layout.tasks / task_id),
                  'successorUnitAbsent': not os.path.lexists(layout.unit_dir / ('jcv-heavy-task-' + task_id + '.service')),
                  'existingAllocationPresent': (layout.tasks / existing).is_dir()}
        witness = {'task': task_id, 'existing': existing, 'expectedRefusal': refusal,
                   'exitCode': result.returncode, 'answer': answer, 'checks': checks}
        if not all(checks.values()):
            raise RuntimeError('allocation was not refused while another task existed')
        tasks.remove(task_id)
        return witness

    def root_recovery(name, task_id, unit):
        """Natural recovery by the sealed root reconciler, never by a consumer or ordinary work."""
        result = sealed_reconcile(bundle, 'timer', args.output, name)
        rows = [row for row in result.get('cleanups', []) if isinstance(row, dict) and row.get('task') == task_id]
        receipts = sorted(path.name for path in (layout.receipts / task_id).glob('reconcile-*.json'))
        checks = {'reconcilerCleaned': len(rows) == 1 and rows[0].get('cleanupPassed') is True,
                  'allocationGone': not os.path.lexists(layout.tasks / task_id),
                  'unitNotLoaded': properties(unit)['LoadState'] == 'not-found',
                  'journalsAbsent': not any(os.path.lexists(path) for path in layout.journals().values()),
                  'inventoryClean': ci_fence.inventory_clean(ci_fence.inventory(layout)),
                  'reconcileReceipt': len(receipts) == 1}
        witness = {'task': task_id, 'result': result, 'receipts': receipts, 'checks': checks,
                   'completedMonotonicUsec': int(time.monotonic() * 1e6)}
        if not all(checks.values()):
            raise RuntimeError('root reconciler did not recover the allocation')
        tasks.remove(task_id)
        return witness

    def launch(prepared, source='agent', timeout=80, integrated=False):
        serial = len(processes)
        output = args.output / f'controller-{serial}.stdout'
        error = args.output / f'controller-{serial}.stderr'
        with output.open('w') as out, error.open('w') as err:
            command = ['/usr/bin/python3', '-B', str(bundle / 'with-heavy-slot.py'),
                '--source', source, '--unit', prepared['unit'], '--timeout', str(timeout), '--wait', '80']
            if integrated:
                command = ['/usr/bin/python3', '-B', str(bundle / 'run-ci-task.py'), '--task', prepared['task'],
                           '--timeout', str(timeout), '--wait', '80']
            process = subprocess.Popen(command,
                stdout=out, stderr=err, env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        processes.append(process)
        return process

    def observe(prepared, state, probe, process, expected):
        process.wait(timeout=145)
        after = properties(prepared['unit'])
        checks = {
            'controllerExit': process.returncode == expected,
            'cgroupEmpty': empty(state['ControlGroup']) and empty(after['ControlGroup']),
            'inactiveOrFailed': after['ActiveState'] in ['inactive', 'failed'],
            'writerGone': not live(probe['writerPid']),
            'sameLockInode': [lock.stat().st_dev, lock.stat().st_ino] == identity,
            'cpuQuota': state['CPUQuotaPerSecUSec'] == '2s',
            'memoryLimit': state['MemoryMax'] == str(8 * 1024**3),
            'swapLimit': state['MemorySwapMax'] == '0', 'tasksLimit': state['TasksMax'] == '512',
            'cpuAffinity': state['AllowedCPUs'] == '2-3',
            'allProbeChecks': all(probe['checks'].values()),
        }
        # Kernel identity was captured while the probe and writer were active.
        checks['probeUidObserved'] = state['probeUidObserved'] == probe['uid']
        checks['writerObserved'] = state['writerObserved']
        return {'task': prepared['task'], 'state': state, 'probe': probe,
                'controllerExitCode': process.returncode, 'checks': checks}

    def cleanup(prepared):
        result = run(['/usr/bin/python3', '-B', str(bundle / 'cleanup-ci-task.py'), '--task', prepared['task']], timeout=95)
        (args.output / (prepared['task'] + '-cleanup.json')).write_text(result.stdout)
        if result.returncode or not json.loads(result.stdout).get('cleanupPassed'):
            raise RuntimeError('cleanup failed; stop further admission')
        tasks.remove(prepared['task'])

    def load_helper(name, filename):
        spec = importlib.util.spec_from_file_location(name, bundle / filename)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def partial_prepare_control():
        # Actual allocation + attached loop, followed by a mount failure.
        preparer = load_helper('preparer', 'prepare-ci-task.py')
        task_id = prefix + '-partial'
        probe = args.output / 'partial-probe.py'
        probe.write_bytes((bundle / 'root-proof-probe.py').read_bytes())
        probe_hash = hashlib.sha256(probe.read_bytes()).hexdigest()
        approval = args.output / 'partial-approval.json'
        approval.write_text(json.dumps({'schemaVersion': 1, 'purpose': 'offline-root-replay',
                       'bundleSha256': bundle.name, 'probeSha256': probe_hash}))
        options = argparse.Namespace(task=task_id, bundle=bundle, runner=bundle / 'runner',
                 node=bundle / 'node', mode='agent-proof', admission=approval,
                 admission_sha256=hashlib.sha256(approval.read_bytes()).hexdigest(),
                 probe=probe, probe_sha256=probe_hash, jit=None)
        original = preparer.run
        attached = []
        def failed_mount(*command):
            if command[0] == '/usr/bin/mount':
                result = run(['/usr/sbin/losetup', '--find', '--show',
                              str(layout.tasks / task_id / 'disk.img')], timeout=10)
                if result.returncode:
                    raise RuntimeError('partial loop setup failed')
                attached.append(result.stdout.strip())
                raise OSError('NONSECRET controlled mount failure')
            return original(*command)
        preparer.run = failed_mount
        tasks.append(task_id)
        try:
            preparer.prepare(options)
            raise RuntimeError('partial prepare fault was ineffective')
        except OSError:
            if not attached or not getattr(options, 'created_task', None):
                raise RuntimeError('partial prepare failed before the intended window')
        finally:
            preparer.run = original
        receipt = getattr(options, 'rollback', {'cleanupPassed': False})
        report['partialPreparation'] = {'window': 'loop-attached-before-mount', 'cleanup': receipt}
        if not receipt['cleanupPassed'] or (layout.tasks / task_id).exists():
            raise RuntimeError('partial preparation rollback failed')
        tasks.remove(task_id)

    def blocked_cleanup_control():
        first = prepare('fenced-cleanup')
        # The successor's recipe exists early; its allocation is refused while the first task exists.
        second = stage_recipe('fenced-successor')
        refusal = refused_allocation(second, first['task'], 'Refused')
        cleaner = load_helper('fence_cleaner', 'cleanup-ci-task.py')
        original = cleaner._execute
        def refused_unmount(command, timeout):
            if command[0] == '/usr/bin/umount':
                return subprocess.CompletedProcess(command, 1, '', 'NONSECRET injected refusal')
            return original(command, timeout)
        cleaner._execute = refused_unmount
        try:
            blocked = cleaner.cleanup_task(first['task'], budget=90)
        finally:
            cleaner._execute = original
        fence = layout.fence
        if blocked['cleanupPassed'] or not fence.exists():
            raise RuntimeError('blocked teardown did not leave an admission fence')
        # A fresh managed controller for the still allocated, never started unit.
        contender = launch(first, source='ci')
        contender.wait(timeout=10)
        state = properties(first['unit'])
        if contender.returncode != 2 or state['MainPID'] != '0' or state['ExecMainStartTimestampMonotonic'] != '0':
            raise RuntimeError('fresh controller bypassed blocked teardown')
        recovery = root_recovery('fenced-cleanup', first['task'], first['unit'])
        if fence.exists():
            raise RuntimeError('successful recovery did not clear the matching fence')
        # The exact recipe refused above is admitted only after the root reconciler's CLEAN.
        successor = allocate(second)
        report['blockedCleanup'] = {'failure': blocked, 'contenderExitCode': contender.returncode,
                                   'contenderState': state, 'fenceWasPresent': True,
                                   'allocationRefusal': refusal, 'rootRecovery': recovery,
                                   'successorTask': successor['task']}
        cleanup(successor)

    def ordinary_waiter(prepared, name):
        """A real ordinary consumer checks teardown at its own command start."""
        target = args.output / (name + '-ordinary.json')
        code = '''import json,subprocess,sys,time
from pathlib import Path
task,unit,target,writer,intent,fence=sys.argv[1:]
checks={'taskAbsent':not Path(task).exists(),'unitFileAbsent':not Path(unit).exists(),
        'intentAbsent':not Path(intent).exists(),
        'fenceAbsent':not Path(fence).exists(),
        'writerGone':not Path('/proc').joinpath(writer).exists(),
        'mountAbsent':not any(line.split()[4]==task+'/root' for line in Path('/proc/self/mountinfo').read_text().splitlines()),
        'loopAbsent':not any(p.read_text().strip() in [task+'/disk.img',task+'/disk.img (deleted)']
                             for p in Path('/sys/block').glob('loop*/loop/backing_file'))}
state=subprocess.run(['/usr/bin/systemctl','show',Path(unit).name,
    '--property=LoadState,ActiveState,ControlGroup'],capture_output=True,text=True,timeout=10)
fields=dict(line.split('=',1) for line in state.stdout.splitlines() if '=' in line)
checks['unitNotLoaded']=state.returncode==0 and fields.get('LoadState')=='not-found' and fields.get('ActiveState')=='inactive' and fields.get('ControlGroup')==''
Path(target).write_text(json.dumps({'startedMonotonic':time.monotonic(),'checks':checks}))
raise SystemExit(0 if all(checks.values()) else 31)
'''
        with (args.output / (name + '-ordinary.stdout')).open('w') as out, \
                (args.output / (name + '-ordinary.stderr')).open('w') as err:
            process = subprocess.Popen(['/usr/bin/python3', '-B', str(bundle / 'with-heavy-slot.py'),
                '--source', 'agent', '--wait', '145', '--timeout', '15', '--',
                '/usr/bin/python3', '-c', code,
                str(layout.tasks / prepared['task']), str(layout.unit_dir / prepared['unit']),
                str(target), str(prepared['writerPid']), str(layout.intent), str(layout.fence)],
                stdout=out, stderr=err, env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        processes.append(process)
        return process, target

    def drain_contender(prepared, writer):
        """Ordinary heavy work queued on the same kernel lease while a task drains.

        A second allocation cannot exist meanwhile, so the contender is ordinary
        work; it records its own start and the prior unit as seen at that start.
        """
        target = args.output / 'drain-contender-ordinary.json'
        code = '''import json,subprocess,sys,time
from pathlib import Path
unit,writer,target=sys.argv[1:]
started=time.monotonic()
state=subprocess.run(['/usr/bin/systemctl','show',unit,'--property=ActiveState,ControlGroup'],
    capture_output=True,text=True,timeout=10)
fields=dict(line.split('=',1) for line in state.stdout.splitlines() if '=' in line)
group=fields.get('ControlGroup','')
events=Path('/sys/fs/cgroup')/group.lstrip('/')/'cgroup.events'
checks={'priorUnitStopped':state.returncode==0 and fields.get('ActiveState') in ['inactive','failed'],
        'priorCgroupEmpty':not group or not events.exists() or 'populated 0' in events.read_text().splitlines(),
        'priorWriterGone':not Path('/proc').joinpath(writer).exists()}
Path(target).write_text(json.dumps({'startedMonotonic':started,'checks':checks}))
raise SystemExit(0 if all(checks.values()) else 31)
'''
        with (args.output / 'drain-contender-ordinary.stdout').open('w') as out, \
                (args.output / 'drain-contender-ordinary.stderr').open('w') as err:
            process = subprocess.Popen(['/usr/bin/python3', '-B', str(bundle / 'with-heavy-slot.py'),
                '--source', 'agent', '--wait', '145', '--timeout', '15', '--',
                '/usr/bin/python3', '-c', code, prepared['unit'], str(writer), str(target)],
                stdout=out, stderr=err, env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        processes.append(process)
        return process, target

    def terminal(prepared):
        path = layout.receipts / prepared['task'] / 'terminal.json'
        receipt = json.loads(path.read_text())
        (args.output / (prepared['task'] + '-terminal.json')).write_text(json.dumps(receipt, indent=2) + '\n')
        return receipt

    def handoff_control():
        report['handoffCases'] = []
        for kind, code, hold, timeout in [('normal', 0, 3, 100), ('failed', 1, 3, 100),
                ('timeout', 124, 120, 50), ('cancel', 143, 120, 100)]:
            prepared = prepare('handoff-' + kind, hold=hold, fail=kind == 'failed', slow_stop=kind == 'cancel')
            process = launch(prepared, timeout=timeout, integrated=True)
            state, probe = wait_start(prepared['unit'], process)
            prepared['writerPid'] = probe['writerPid']
            waiter, target = ordinary_waiter(prepared, kind)
            if kind == 'cancel':
                process.send_signal(signal.SIGTERM)
            process.wait(timeout=145)
            waiter.wait(timeout=145)
            receipt = terminal(prepared)
            observed = json.loads(target.read_text()) if target.exists() else {'checks': {}}
            checks = {'consumerExit': process.returncode == (0 if code == 0 else 2),
                'terminalOutcome': receipt['controllerExitCode'] == code,
                'cleanupPassed': receipt['cleanup']['cleanupPassed'],
                'ordinaryExit': waiter.returncode == 0,
                'ordinaryWitnessPresent': bool(observed['checks']),
                'priorCgroupEmpty': empty(state['ControlGroup']),
                'sameLockInode': [lock.stat().st_dev, lock.stat().st_ino] == identity,
                **observed['checks']}
            report['handoffCases'].append({'kind': kind, 'task': prepared['task'],
                'terminal': receipt, 'ordinary': observed, 'checks': checks})
            if not all(checks.values()):
                raise RuntimeError('ordinary command started before integrated teardown')
            tasks.remove(prepared['task'])

        # An actual host process holds the task mount busy, outside its cgroup.
        # umount must refuse, leaving a durable fence instead of releasing an unsafe allocation.
        first = prepare('handoff-busy', hold=3)
        # The successor's recipe exists early; the fence admits one allocation at
        # a time, so its allocation is refused while the first task exists.
        successor = stage_recipe('handoff-busy-next', hold=3)
        early = refused_allocation(successor, first['task'], 'Refused')
        holder = subprocess.Popen(['/usr/bin/sleep', '120'], cwd=first['root'],
            env={'PATH': '/usr/bin:/bin'})
        processes.append(holder)
        process = launch(first, integrated=True)
        state, probe = wait_start(first['unit'], process)
        first['writerPid'] = probe['writerPid']
        waiter, target = ordinary_waiter(first, 'busy')
        process.wait(timeout=145)
        waiter.wait(timeout=145)
        original = terminal(first)
        blocked = process.returncode == 2 and waiter.returncode == 2 and not target.exists() and \
            not original['cleanup']['cleanupPassed'] and layout.fence.exists()
        if not blocked:
            raise RuntimeError('busy mount did not fence the ordinary waiter')
        # The sealed preparer's own recovery cannot pass a mount that is still busy.
        busy = refused_allocation(successor, first['task'], 'ValueError')
        holder.terminate()
        holder.wait(timeout=5)
        recovery = root_recovery('handoff-busy', first['task'], first['unit'])
        successor = allocate(successor)
        next_process = launch(successor, integrated=True)
        next_state, next_probe = wait_start(successor['unit'], next_process)
        recovered = not (layout.tasks / first['task']).exists() and \
            properties(first['unit'])['LoadState'] == 'not-found' and empty(state['ControlGroup']) and \
            terminal(first) == original
        next_process.wait(timeout=145)
        next_receipt = terminal(successor)
        checks = {'busyMountFenced': blocked, 'priorAllocationGoneAtSuccessorStart': recovered,
            'originalOutcomePreserved': terminal(first) == original,
            'successorRefusedWhilePrepared': all(early['checks'].values()),
            'successorRefusedWhileBusy': all(busy['checks'].values()),
            'rootRecovered': all(recovery['checks'].values()),
            'successorExit': next_process.returncode == 0, 'successorCleanup': next_receipt['cleanup']['cleanupPassed']}
        report['handoffCases'].append({'kind': 'busy-mount-recovery', 'checks': checks,
            'firstTerminal': original, 'successorTerminal': next_receipt,
            'allocationRefusals': [early, busy], 'rootRecovery': recovery})
        if not all(checks.values()):
            raise RuntimeError('root recovery of the busy allocation failed')
        tasks.remove(successor['task'])

        # Kill a real integrated consumer after unmount/intent removal, while
        # the cleanup fence remains. The sealed reconciler recovers from the fence alone.
        first = prepare('handoff-fence-only', hold=3)
        successor = stage_recipe('handoff-fence-next', hold=3)
        early = refused_allocation(successor, first['task'], 'Refused')
        reached = args.output / 'fence-only-window.json'
        code = '''import importlib.util,json,sys,time
from pathlib import Path
bundle,task,target=sys.argv[1:];sys.path.insert(0,bundle)
spec=importlib.util.spec_from_file_location('consumer',Path(bundle)/'run-ci-task.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
original=m.helper
def helper(bundle,name):
    module=original(bundle,name)
    if name=='cleanup-ci-task.py':
        remove=module._remove_unit
        def paused(*args):
            layout=m.ci_fence.DEFAULT
            Path(target).write_text(json.dumps({'intentAbsent':not layout.intent.exists(),
                'fencePresent':layout.fence.exists()}))
            time.sleep(120)
            return remove(*args)
        module._remove_unit=paused
    return module
m.helper=helper
raise SystemExit(m.main(task,timeout=100,wait=80))
'''
        with (args.output / 'fence-only.stdout').open('w') as out, \
                (args.output / 'fence-only.stderr').open('w') as err:
            process = subprocess.Popen(['/usr/bin/python3', '-B', '-c', code,
                str(bundle), first['task'], str(reached)], stdout=out, stderr=err,
                env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        processes.append(process)
        state, probe = wait_start(first['unit'], process)
        first['writerPid'] = probe['writerPid']
        until = time.monotonic() + 90
        while not reached.exists():
            if process.poll() is not None or time.monotonic() > until:
                raise RuntimeError('fence-only cleanup window was not reached')
            time.sleep(.05)
        window = json.loads(reached.read_text())
        if not all(window.values()):
            raise RuntimeError('fence-only window did not discriminate')
        process.kill()
        process.wait(timeout=5)
        original = terminal(first)
        waiter, target = ordinary_waiter(first, 'fence-only')
        waiter.wait(timeout=10)
        refused = waiter.returncode == 2 and not target.exists()
        recovery = root_recovery('handoff-fence-only', first['task'], first['unit'])
        successor = allocate(successor)
        next_process = launch(successor, integrated=True)
        next_state, next_probe = wait_start(successor['unit'], next_process)
        recovered = not (layout.tasks / first['task']).exists() and \
            properties(first['unit'])['LoadState'] == 'not-found' and empty(state['ControlGroup'])
        next_process.wait(timeout=145)
        next_receipt = terminal(successor)
        checks = {'fenceOnlyWindowObserved': all(window.values()), 'ordinaryRefused': refused,
            'successorRefusedWhilePrepared': all(early['checks'].values()),
            'rootRecovered': all(recovery['checks'].values()),
            'oldAllocationGoneBeforeSuccessor': recovered, 'successorExit': next_process.returncode == 0,
            'successorCleanup': next_receipt['cleanup']['cleanupPassed'],
            'originalOutcomePreserved': terminal(first) == original}
        report['handoffCases'].append({'kind': 'fence-only-root-recovery', 'checks': checks,
            'window': window, 'successorTerminal': next_receipt,
            'allocationRefusals': [early], 'rootRecovery': recovery})
        if not all(checks.values()):
            raise RuntimeError('fence-only recovery bypassed teardown')
        tasks.remove(successor['task'])

        # SIGKILL the root observer itself: no consumer or preparer recovers it,
        # the sealed reconciler's natural pass does, before any successor exists.
        first = prepare('handoff-kill', hold=120)
        successor = stage_recipe('handoff-kill-next', hold=3)
        process = launch(first, integrated=True)
        state, probe = wait_start(first['unit'], process)
        first['writerPid'] = probe['writerPid']
        process.kill()
        process.wait(timeout=5)
        waiter, target = ordinary_waiter(first, 'sigkill')
        waiter.wait(timeout=10)
        fenced = waiter.returncode == 2 and not target.exists() and layout.intent.exists()
        orphaned = properties(first['unit'])['ActiveState'] == 'active' and live(probe['writerPid'])
        recovery = root_recovery('handoff-kill', first['task'], first['unit'])
        recovered_before_prepare = not (layout.tasks / first['task']).exists() and \
            properties(first['unit'])['LoadState'] == 'not-found' and empty(state['ControlGroup']) and not live(probe['writerPid'])
        successor = allocate(successor)
        next_process = launch(successor, integrated=True)
        next_state, next_probe = wait_start(successor['unit'], next_process)
        recovered = not (layout.tasks / first['task']).exists() and \
            properties(first['unit'])['LoadState'] == 'not-found' and empty(state['ControlGroup']) and not live(probe['writerPid'])
        next_process.wait(timeout=145)
        next_receipt = terminal(successor)
        checks = {'ordinaryRefusedAfterSigkill': fenced, 'orphanedTaskLiveUntilRootRecovery': orphaned,
            'rootRecovered': all(recovery['checks'].values()),
            'oldAllocationGoneBeforePreparation': recovered_before_prepare,
            'oldAllocationGoneBeforeSuccessor': recovered,
            'successorExit': next_process.returncode == 0, 'successorCleanup': next_receipt['cleanup']['cleanupPassed']}
        report['handoffCases'].append({'kind': 'sigkill-root-recovery', 'checks': checks,
            'successorTerminal': next_receipt, 'rootRecovery': recovery})
        if not all(checks.values()):
            raise RuntimeError('killed integrated consumer bypassed recovery')
        tasks.remove(successor['task'])

    try:
        spec = importlib.util.spec_from_file_location('installer', bundle / 'install-ci-services.py')
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        original_write = installer.write_unit
        writes = []
        def partial_write(name, data, created):
            original_write(name, data, created)
            writes.append(name)
            if len(writes) == 2:
                raise OSError('NONSECRET controlled partial install failure')
        installer.write_unit = partial_write
        try:
            installer.install(bundle)
            raise RuntimeError('partial install injection was ineffective')
        except installer.InstallFailed as failure:
            rollback = failure.receipt['rollback']
            if not rollback['rollbackPassed'] or len(rollback['removedUnits']) != 2 or \
                    any(properties(unit)['LoadState'] != 'not-found' for unit in managed_units):
                raise RuntimeError('partial install rollback failed')
            report['partialInstall'] = failure.receipt
        finally:
            installer.write_unit = original_write
        report['installation'] = installer.install(bundle)
        if run(['/usr/bin/systemctl', 'start', socket_unit]).returncode:
            raise RuntimeError('egress socket start failed')
        partial_prepare_control()
        blocked_cleanup_control()
        handoff_control()
        for suffix, expected, hold, action in [('normal', 0, 1, None), ('failed', 1, 1, None),
                                             ('timeout', 124, 120, 'timeout'), ('cancel', 143, 120, 'cancel')]:
            prepared = prepare(suffix, hold=hold, fail=suffix == 'failed', disk=suffix == 'normal', slow_stop=action == 'cancel')
            refusal = refused_allocation(stage_recipe('drain-contender', hold=1), prepared['task'], 'Refused') \
                if action == 'cancel' else None
            process = launch(prepared, timeout=50 if action == 'timeout' else 100, integrated=suffix == 'normal')
            state, probe = wait_start(prepared['unit'], process)
            if suffix == 'normal':
                report['proxyKernel'] = proxy_kernel_probe(tcp.getsockname()[1])
                if not report['proxyKernel']['passed']:
                    raise RuntimeError('proxy BPF or DNS witness failed; see raw controlled observations')
            if action == 'cancel':
                process.send_signal(signal.SIGTERM)
                contender_process, contender_target = drain_contender(prepared, probe['writerPid'])
                deadline = time.monotonic() + 8
                while properties(prepared['unit'])['ActiveState'] != 'deactivating':
                    if time.monotonic() > deadline:
                        raise RuntimeError('no observable drain window')
                    time.sleep(.05)
                with lock.open('rb') as lock_file:
                    try:
                        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        lease_busy = False
                    except BlockingIOError:
                        lease_busy = True
                drain_witness = {'leaseBusy': lease_busy,
                                 'contenderNotStarted': contender_process.poll() is None and not contender_target.exists(),
                                 'oldWriterStillLive': live(probe['writerPid']),
                                 'state': properties(prepared['unit'])}
            row = observe(prepared, state, probe, process, expected)
            row['kind'] = suffix
            report['cases'].append(row)
            if not all(row['checks'].values()):
                raise RuntimeError('baseline root witness failed')
            if action == 'cancel':
                contender_process.wait(timeout=145)
                prior = properties(prepared['unit'])
                started = json.loads(contender_target.read_text()) if contender_target.exists() else {'checks': {}}
                # 'task' is the drained allocation whose window the ordinary contender witnessed.
                next_row = {'kind': 'cleanup-window-contender', 'task': prepared['task'], 'contender': started,
                            'contenderExitCode': contender_process.returncode, 'drainWitness': drain_witness,
                            'priorStateAfterContender': prior, 'allocationRefusal': refusal}
                next_row['checks'] = {key: drain_witness[key] for key in
                                      ['leaseBusy', 'contenderNotStarted', 'oldWriterStillLive']}
                next_row['checks'].update({'contenderExit': contender_process.returncode == 0,
                    'contenderWitnessPresent': bool(started['checks']),
                    'successorAllocationRefused': all(refusal['checks'].values()),
                    'sameLockInode': [lock.stat().st_dev, lock.stat().st_ino] == identity,
                    'priorDrainedAtContenderStart': bool(started['checks']) and all(started['checks'].values()) and
                        empty(state['ControlGroup']) and not live(probe['writerPid']) and
                        0 < int(prior['StateChangeTimestampMonotonic']) < int(started['startedMonotonic'] * 1e6)})
                report['cases'].append(next_row)
                if not all(next_row['checks'].values()):
                    raise RuntimeError('contender violated cleanup lease')
            cleanup(prepared)
        first = prepare('kill', hold=120)
        successor = stage_recipe('successor', hold=2)
        refusal = refused_allocation(successor, first['task'], 'Refused')
        process = launch(first, source='ci', timeout=150)
        state, probe = wait_start(first['unit'], process)
        process.kill()
        process.wait(timeout=5)
        # The killed controller leaves its intent and a live unit; root reconciles them.
        orphaned = properties(first['unit'])['ActiveState'] == 'active' and live(probe['writerPid'])
        recovery = root_recovery('controller-kill', first['task'], first['unit'])
        prior = properties(first['unit'])
        successor = allocate(successor)
        next_process = launch(successor, source='agent')
        next_state, next_probe = wait_start(successor['unit'], next_process)
        safe = prior['LoadState'] == 'not-found' and empty(state['ControlGroup']) and not live(probe['writerPid']) and \
               0 < recovery['completedMonotonicUsec'] < int(next_state['ExecMainStartTimestampMonotonic'])
        row = observe(successor, next_state, next_probe, next_process, 0)
        row['kind'] = 'controller-sigkill-recovery'
        row['priorStateAfterRootRecovery'] = prior  # read before the successor was allocated
        row['allocationRefusal'] = refusal
        row['rootRecovery'] = recovery
        row['checks']['priorDrainedBeforeSuccessor'] = safe
        row['checks']['orphanedTaskLiveUntilRootRecovery'] = orphaned
        row['checks']['successorAllocationRefused'] = all(refusal['checks'].values())
        row['checks']['rootRecovered'] = all(recovery['checks'].values())
        report['cases'].append(row)
        if not all(row['checks'].values()):
            raise RuntimeError('recovery allowed overlapping writers')
        cleanup(successor)
        for variant, key in [('network', 'hostTcpDenied'), ('home', 'homeDenied'), ('socket', 'hostSocketDenied')]:
            prepared = prepare('negative-' + variant, variant=variant)
            process = launch(prepared)
            state, probe = wait_start(prepared['unit'], process)
            row = observe(prepared, state, probe, process, 1)
            row['kind'] = 'negative-' + variant
            row['checks'].pop('allProbeChecks')
            row['checks']['sentinelReached'] = probe['checks'][key] is False
            affected = {key, 'metadataDenied'} if variant == 'network' else {key}
            row['checks']['unaffectedProbeChecks'] = all(value for name, value in probe['checks'].items() if name not in affected)
            report['cases'].append(row)
            if not all(row['checks'].values()):
                raise RuntimeError('negative control did not discriminate')
            cleanup(prepared)
        report['runtimeAfter'] = {name: tree_digest(bundle / name) for name in ['runner', 'node']}
        report['runtimeBefore'] = before
        report['passed'] = report['runtimeAfter'] == before and all(all(row['checks'].values()) for row in report['cases']) and \
            len(report['handoffCases']) == 7 and all(all(row['checks'].values()) for row in report['handoffCases'])
    except BaseException as error:
        report['passed'] = False
        report['failure'] = type(error).__name__
        raise
    finally:
        try:
            def terminate(process):
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=35)
            for serial, process in enumerate(processes):
                cleanup_step(report, 'controller-' + str(serial), lambda: terminate(process))
            def recover_task(task_id):
                result = run(['/usr/bin/python3', '-B', str(bundle / 'cleanup-ci-task.py'), '--task', task_id], timeout=95)
                (args.output / (task_id + '-final-cleanup.json')).write_text(result.stdout)
                if result.returncode or not json.loads(result.stdout).get('cleanupPassed'):
                    raise RuntimeError('task cleanup blocked')
            for task_id in list(tasks):
                cleanup_step(report, 'task-' + task_id, lambda: recover_task(task_id))
            def fence_final():
                report['rootFenceAfter'] = fence_status(layout, identity)
                if not report['rootFenceAfter']['idle']:
                    raise RuntimeError('root fence is not idle after the proof')
            cleanup_step(report, 'root-fence-final', fence_final)
            def stop_factory():
                if run(['/usr/bin/systemctl', 'stop', 'jcv-ci-egress.service', socket_unit]).returncode:
                    raise RuntimeError('factory stop failed')
            cleanup_step(report, 'factory-stop', stop_factory)
            def remove_factory():
                states = {unit: properties(unit) for unit in managed_units}
                report['factoryStatesBefore'] = states
                # Timers carry no cgroup, so systemd prints no ControlGroup for them.
                if any(state['ActiveState'] != 'inactive' or
                       not empty('' if unit.endswith('.timer') else state['ControlGroup'])
                       for unit, state in states.items()):
                    raise RuntimeError('factory still active')
                report['factoryTeardown'] = installer.rollback(report['installation']['createdUnits'])
                report['factoryStatesAfter'] = {unit: properties(unit) for unit in managed_units}
                if not report['factoryTeardown']['rollbackPassed'] or any(
                        state['LoadState'] != 'not-found' or state['ActiveState'] != 'inactive'
                        for state in report['factoryStatesAfter'].values()):
                    raise RuntimeError('factory rollback incomplete')
            if report.get('installation') and not report.get('cleanupBlocked'):
                cleanup_step(report, 'factory-remove', remove_factory)
            for stage, operation in [('host-tcp-close', tcp.close), ('host-socket-close', unix.close),
                    ('host-socket-remove', lambda: host_socket.unlink(missing_ok=True)),
                    ('marker-remove', lambda: marker.unlink(missing_ok=True)), ('home-remove', home.rmdir)]:
                cleanup_step(report, stage, operation)
        except BaseException as error:
            report['cleanupBlocked'] = True
            report['passed'] = False
            report.setdefault('cleanupErrors', []).append(
                {'stage': 'cleanup-interrupted', 'error': type(error).__name__})
            raise
        finally:
            if p2_before is not None:
                report['p2Before'] = p2_before
                try:
                    report['p2After'] = p2_snapshot()
                    report['p2Unchanged'] = report['p2After'] == p2_before
                except Exception as error:
                    report['p2Unchanged'] = False
                    report['p2ReadbackFailure'] = type(error).__name__
                if not report['p2Unchanged']:
                    report['passed'] = False
            report['unverified'] = ['real GitHub raw message and job', 'standard Node20/setup-node paths',
                                    'memory/tasks exhaustion',
                                    'reconcile timer and watchdog running during the proof (required inactive)']
            if report.get('cleanupBlocked'):
                report['passed'] = False
            try:
                (args.output / 'receipt.json').write_text(json.dumps(report, indent=2) + '\n')
            except BaseException:
                report['passed'] = False
                print(json.dumps({'event': 'root-proof-receipt-write-failed', 'passed': False}), file=sys.stderr)
                raise

    return 0 if report.get('passed') and not report.get('cleanupBlocked') else 2


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    raise SystemExit(main(args))

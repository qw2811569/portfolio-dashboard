"""Exact replay resource admission, separate from live job monitoring.

Budgets include page cache. Tasks/disk are sampled lower bounds; missing
terminal observations, effective limits or inconsistent peaks refuse admission.
"""

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat

GIB = 1024 ** 3
BUDGETS = {'memoryBytes': 7 * GIB, 'tasks': 448, 'diskUsedBytes': 14 * GIB}
MEMORY_EVENTS = ('high', 'max', 'oom', 'oom_kill', 'oom_group_kill')
MAX_JSON_DEPTH = 64  # Replay receipt fixtures reach six container levels.


def positive(value):
    if type(value) is not int or value <= 0:
        raise ValueError('missing or invalid resource measurement')
    return value


def object_value(value):
    if not isinstance(value, dict):
        raise ValueError('invalid resource object')
    return value


def raw_limit(value):
    if not isinstance(value, str) or not re.fullmatch('[0-9]+\n?', value):
        raise ValueError('missing or invalid effective limit')
    return positive(int(value))


def events(raw, required):
    if not isinstance(raw, str):
        raise ValueError('missing resource events')
    result = {}
    for line in raw.splitlines():
        pair = line.split()
        if len(pair) != 2 or pair[0] in result or not re.fullmatch('[0-9]+', pair[1]):
            raise ValueError('invalid or duplicate resource event')
        result[pair[0]] = int(pair[1])
    if not set(required).issubset(result):
        raise ValueError('incomplete resource events')
    return result


def evaluate(receipt, bundle):
    object_value(receipt)
    if not isinstance(bundle, str) or not re.fullmatch('[0-9a-f]{64}', bundle) or receipt.get('bundle') != bundle:
        raise ValueError('resource proof belongs to another artifact')
    identity = object_value(receipt['identity'])
    if set(identity) != {'name', 'id', 'project'} or identity.get('name') != 'jcv-staging' or any(
            not isinstance(identity.get(key), str) or not identity[key] for key in ('id', 'project')):
        raise ValueError('resource proof is not from staging')
    peaks = object_value(receipt['peaks'])
    measured = {key: positive(peaks[key]) for key in BUDGETS}
    limits = {key: raw_limit(receipt[key]) for key in ('memory.high', 'memory.max', 'pids.max')}
    if limits != {'memory.high': 7 * GIB, 'memory.max': 8 * GIB, 'pids.max': 512}:
        raise ValueError('effective task limits differ from admission policy')
    task_memory = events(receipt['memory.events'], MEMORY_EVENTS)
    task_pids = events(receipt['pids.events'], ('max',))
    observer = object_value(receipt['observerResources'])
    observer_memory = events(observer['memory.events'], MEMORY_EVENTS)
    observer_pids = events(observer['pids.events'], ('max',))
    cleanup = object_value(receipt['cleanup'])
    rollback = object_value(receipt['rollback'])
    samples = receipt['samples']
    if not isinstance(samples, list) or not samples:
        raise ValueError('resource proof has no samples')
    disks = []
    resource_samples = []
    previous = -1
    last_resource = None
    for index, row in enumerate(samples):
        object_value(row)
        elapsed = row['elapsedSeconds']
        if type(elapsed) not in (int, float) or elapsed < 0 or elapsed > 7400 or not math.isfinite(elapsed) or elapsed <= previous:
            raise ValueError('invalid or nonmonotonic resource timestamp')
        previous = elapsed
        keys = {'memoryBytes', 'memoryPeakBytes', 'tasks'}
        if keys.intersection(row):
            positive(row['memoryPeakBytes'])
            for key in ('memoryBytes', 'tasks'):
                if type(row[key]) is not int or row[key] < 0:
                    raise ValueError('invalid current cgroup measurement')
            resource_samples.append(row)
            last_resource = index
        if 'disk' in row:
            disk = object_value(row['disk'])
            capacity = positive(disk['capacityBytes'])
            used = positive(disk['usedBytes'])
            if not 15 * GIB <= capacity <= 16 * GIB or used > capacity:
                raise ValueError('task disk capacity or measurement differs')
            disks.append(disk)
    if not disks or not resource_samples:
        raise ValueError('missing task disk or cgroup samples')
    derived = {'memoryBytes': max(max(row['memoryBytes'], row['memoryPeakBytes']) for row in resource_samples),
               'tasks': max(row['tasks'] for row in resource_samples),
               'diskUsedBytes': max(row['usedBytes'] for row in disks)}
    if last_resource == len(samples) - 1:
        raise ValueError('missing terminal observation after the task cgroup')
    gap = samples[last_resource + 1]['elapsedSeconds'] - samples[last_resource]['elapsedSeconds']
    checks = {
        'taskPeakLimits': all(measured[key] <= limit for key, limit in BUDGETS.items()),
        'taskMemoryEvents': all(task_memory[key] == 0 for key in MEMORY_EVENTS),
        'taskPidsEvents': task_pids['max'] == 0,
        'observerOomEvents': all(observer_memory[key] == 0 for key in ('oom', 'oom_kill', 'oom_group_kill')),
        'observerPidsEvents': observer_pids['max'] == 0,
        'diskSampleHeadroom': all(row['usedBytes'] <= BUDGETS['diskUsedBytes'] and
                                  row['capacityBytes'] - row['usedBytes'] >= 2 * GIB for row in disks),
        'peaksMatchSamples': measured == derived,
        'terminalGapBounded': gap <= 2,
        'replayComplete': receipt.get('passed') is True and receipt.get('capacityPassed') is True and
                          cleanup.get('cleanupPassed') is True and rollback.get('rollbackPassed') is True,
    }
    return {'schemaVersion': 1, 'passed': all(checks.values()), 'checks': checks,
            'bundleSha256': bundle, 'budgets': dict(BUDGETS), 'taskPeaks': measured,
            'derivedPeaks': derived, 'lastCgroupSampleElapsed': resource_samples[-1]['elapsedSeconds'],
            'terminalGapSeconds': gap, 'effectiveLimits': limits,
            'taskMemoryEvents': task_memory, 'observerMemoryEvents': observer_memory,
            'includesPageCache': True, 'tasksAndDiskAreSampledLowerBounds': True,
            'memoryMarginBytes': BUDGETS['memoryBytes'] - measured['memoryBytes'],
            'identity': identity,
            'scope': 'exact replay capacity admission; sampled disk/tasks and bounded terminal gap, not continuous live monitoring'}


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
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError('duplicate resource JSON key')
            result[key] = value
        return result
    def constant(_):
        raise ValueError('non-finite resource JSON value')
    try:
        check_json_depth(data)
        return json.loads(data, object_pairs_hook=pairs, parse_constant=constant)
    except RecursionError:
        raise ValueError('resource JSON nesting too deep') from None


ROOT_CASES = ('normal', 'failed', 'timeout', 'cancel', 'cleanup-window-contender', 'controller-sigkill-recovery',
              'negative-network', 'negative-home', 'negative-socket')
# Hand-off kinds of the fence-serial driver: recovery is the sealed root reconciler's, never a consumer's.
HANDOFF_CASES = ('normal', 'failed', 'timeout', 'cancel', 'busy-mount-recovery', 'fence-only-root-recovery',
                 'sigkill-root-recovery')
# Rows whose successor allocation must have been refused while the earlier task existed,
# and whose earlier task only the sealed reconciler recovered.
REFUSAL_ROWS = {('cases', 'cleanup-window-contender'): 'allocationRefusal',
                ('cases', 'controller-sigkill-recovery'): 'allocationRefusal',
                ('handoffCases', 'busy-mount-recovery'): 'allocationRefusals',
                ('handoffCases', 'fence-only-root-recovery'): 'allocationRefusals'}
RECOVERY_ROWS = {('cases', 'controller-sigkill-recovery'), ('handoffCases', 'busy-mount-recovery'),
                 ('handoffCases', 'fence-only-root-recovery'), ('handoffCases', 'sigkill-root-recovery')}
FULL_STAGES = ('npm-ci', 'static', 'tests', 'playwright-install', 'a11y', 'hpi', 'e2e-evidence',
               'build-health-smoke-browser')
# The effective cgroup limits are part of the resource gate; the round6 FULL8 producer
# (.tmp/p1-1307/round6-workload-driver.py) never recorded them, so its receipts are incomplete here.
FULL_KEYS = {'at', 'bundle', 'capacityPassed', 'cleanup', 'controllerExit', 'identity', 'memory.events',
             'memory.high', 'memory.max', 'pids.max',
             'observerResources', 'outcomes', 'p2After', 'p2Before', 'p2Unchanged', 'passed', 'peaks', 'pids.events',
             'rejectedLogs', 'rollback', 'samples', 'task', 'terminal'}


# Named check sets of the reviewed fence-serial root-proof-driver.py, listed by hand from its
# source (observe(), handoff_control(), refused_allocation(), root_recovery(), fence_status()).
# An arbitrary all-true dictionary is not evidence of the omitted checks; a producer change
# must change these sets in the same reviewed change (root-proof-fence.test.py holds the contract).
OBSERVE_CHECKS = frozenset(('controllerExit', 'cgroupEmpty', 'inactiveOrFailed', 'writerGone', 'sameLockInode',
                            'cpuQuota', 'memoryLimit', 'swapLimit', 'tasksLimit', 'cpuAffinity', 'allProbeChecks',
                            'probeUidObserved', 'writerObserved'))
NEGATIVE_CHECKS = OBSERVE_CHECKS - {'allProbeChecks'} | {'sentinelReached', 'unaffectedProbeChecks'}
CASE_CHECKS = {
    **{kind: OBSERVE_CHECKS for kind in ('normal', 'failed', 'timeout', 'cancel')},
    'cleanup-window-contender': frozenset(('leaseBusy', 'contenderNotStarted', 'oldWriterStillLive', 'contenderExit',
                                           'contenderWitnessPresent', 'successorAllocationRefused', 'sameLockInode',
                                           'priorDrainedAtContenderStart')),
    'controller-sigkill-recovery': OBSERVE_CHECKS | {'priorDrainedBeforeSuccessor', 'orphanedTaskLiveUntilRootRecovery',
                                                     'successorAllocationRefused', 'rootRecovered'},
    **{kind: NEGATIVE_CHECKS for kind in ('negative-network', 'negative-home', 'negative-socket')},
}
ORDINARY_HANDOFF_CHECKS = frozenset(('consumerExit', 'terminalOutcome', 'cleanupPassed', 'ordinaryExit',
                                     'ordinaryWitnessPresent', 'priorCgroupEmpty', 'sameLockInode', 'taskAbsent',
                                     'unitFileAbsent', 'intentAbsent', 'fenceAbsent', 'writerGone', 'mountAbsent',
                                     'loopAbsent', 'unitNotLoaded'))
HANDOFF_CHECKS = {
    **{kind: ORDINARY_HANDOFF_CHECKS for kind in ('normal', 'failed', 'timeout', 'cancel')},
    'busy-mount-recovery': frozenset(('busyMountFenced', 'priorAllocationGoneAtSuccessorStart',
                                      'originalOutcomePreserved', 'successorRefusedWhilePrepared',
                                      'successorRefusedWhileBusy', 'rootRecovered', 'successorExit',
                                      'successorCleanup')),
    'fence-only-root-recovery': frozenset(('fenceOnlyWindowObserved', 'ordinaryRefused',
                                           'successorRefusedWhilePrepared', 'rootRecovered',
                                           'oldAllocationGoneBeforeSuccessor', 'successorExit', 'successorCleanup',
                                           'originalOutcomePreserved')),
    'sigkill-root-recovery': frozenset(('ordinaryRefusedAfterSigkill', 'orphanedTaskLiveUntilRootRecovery',
                                        'rootRecovered', 'oldAllocationGoneBeforePreparation',
                                        'oldAllocationGoneBeforeSuccessor', 'successorExit', 'successorCleanup')),
}
REFUSAL_CHECKS = frozenset(('preparerExit', 'refusal', 'notStarted', 'noRollbackNeeded', 'successorTaskAbsent',
                            'successorUnitAbsent', 'existingAllocationPresent'))
RECOVERY_CHECKS = frozenset(('reconcilerCleaned', 'allocationGone', 'unitNotLoaded', 'journalsAbsent',
                             'inventoryClean', 'reconcileReceipt'))
FENCE_CHECKS = frozenset(('currentBoot', 'bootReconciled', 'sameLockInode', 'noQuarantine', 'noClaim',
                          'inventoryClean', 'bootReceipt', 'admissionAdmits'))


def named_true(checks, required):
    """Exactly the reviewed check names, each literally true; no extra, missing or truthy value."""
    return isinstance(checks, dict) and bool(required) and set(checks) == set(required) and \
        all(value is True for value in checks.values())


def p2_unchanged(receipt):
    before, after = object_value(receipt['p2Before']), object_value(receipt['p2After'])
    return receipt.get('p2Unchanged') is True and before == after and before.get('healthStatus') == 200 and \
        isinstance(before.get('unitSha256'), str) and re.fullmatch('[0-9a-f]{64}', before['unitSha256']) is not None


def rollback_clean(rollback):
    """An installer rollback that removed what it created and kept nothing of its own."""
    rollback = object_value(rollback)
    return rollback.get('rollbackPassed') is True and rollback.get('retainedUnits') == [] and \
        rollback.get('missingUnits') == [] and rollback.get('daemonReloaded') is True


def fence_idle(status, boot=None):
    """root-proof-driver fence_status(): idle on a reconciled boot, recomputed from its checks."""
    status = object_value(status)
    return named_true(status.get('checks'), FENCE_CHECKS) and status.get('idle') is True and \
        (boot is None or status.get('bootId') == boot)


def evaluate_root_replay(report, bundle, identity, driver_sha256=None):
    """ROOT16 from the fence-serial root-proof-driver.py: every row re-derived, never its passed flag.

    Bound to the exact bundle, host and sealed driver bytes. A producer change must update
    this list in the same reviewed change (root-proof-fence.test.py feeds the driver's own
    report through this function).
    """
    object_value(report)
    machine = object_value(report.get('machineIdentity'))
    cases, handoff = report.get('cases'), report.get('handoffCases')
    if not isinstance(cases, list) or not isinstance(handoff, list):
        raise ValueError('root replay cases missing')
    rows = {('cases', row.get('kind')): row for row in map(object_value, cases)}
    rows.update({('handoffCases', row.get('kind')): row for row in map(object_value, handoff)})
    fence = object_value(report.get('rootFence'))
    boot = report.get('bootId')
    blocked = object_value(report.get('blockedCleanup'))

    def refused(row, name):
        value = row.get(name)
        values = value if isinstance(value, list) else [value]
        return bool(values) and all(isinstance(item, dict) and named_true(item.get('checks'), REFUSAL_CHECKS)
                                    for item in values)

    def recovered(value):
        return isinstance(value, dict) and named_true(value.get('checks'), RECOVERY_CHECKS)

    checks = {
        'purpose': report.get('schemaVersion') == 1 and report.get('purpose') == 'offline-root-replay',
        'bundle': report.get('bundle') == '/opt/jcv-ci/artifacts/' + bundle,
        'driver': isinstance(driver_sha256, str) and report.get('driverSha256') == driver_sha256,
        'identity': {key: machine.get(key) for key in ('name', 'id', 'project')} == identity,
        'notRegistered': report.get('registered') is False and report.get('githubJobVerification') == 'not attempted',
        'cases': len(cases) == len(ROOT_CASES) and sorted(row.get('kind') for row in cases) == sorted(ROOT_CASES) and
                 all(named_true(row.get('checks'), CASE_CHECKS.get(row.get('kind'), frozenset())) and
                     str(row.get('task', '')).startswith('proof-') for row in cases),
        'handoffCases': len(handoff) == len(HANDOFF_CASES) and
                        sorted(row.get('kind') for row in handoff) == sorted(HANDOFF_CASES) and
                        all(named_true(row.get('checks'), HANDOFF_CHECKS.get(row.get('kind'), frozenset()))
                            for row in handoff),
        'allocationRefusals': all(refused(rows.get(key, {}), name) for key, name in REFUSAL_ROWS.items()),
        'rootRecoveries': all(recovered(rows.get(key, {}).get('rootRecovery')) for key in RECOVERY_ROWS),
        'rootFenceAdmission': isinstance(boot, str) and fence_idle(fence.get('status'), boot) and
                              isinstance(object_value(fence.get('reconcile')).get('actions'), list),
        'rootFenceAfter': fence_idle(report.get('rootFenceAfter'), boot),
        'runtimeStable': isinstance(report.get('runtimeBefore'), dict) and bool(report['runtimeBefore']) and
                         report.get('runtimeAfter') == report['runtimeBefore'],
        'p2Unchanged': p2_unchanged(report),
        'partialPreparation': object_value(object_value(report.get('partialPreparation')).get('cleanup'))
                              .get('cleanupPassed') is True,
        'partialInstall': object_value(report.get('partialInstall')).get('status') == 'rolled-back' and
                          object_value(report['partialInstall']).get('bundleSha256') == bundle and
                          rollback_clean(object_value(report['partialInstall']).get('rollback')),
        'factoryTeardown': rollback_clean(report.get('factoryTeardown')),
        'proxyKernel': object_value(report.get('proxyKernel')).get('passed') is True,
        'blockedCleanup': blocked.get('fenceWasPresent') is True and blocked.get('contenderExitCode') == 2 and
                          object_value(blocked.get('failure')).get('cleanupPassed') is False and
                          refused(blocked, 'allocationRefusal') and recovered(blocked.get('rootRecovery')),
        'noCleanupBlocked': not report.get('cleanupBlocked') and 'failure' not in report,
        'reportedPassed': report.get('passed') is True,
    }
    return {'kind': 'root-replay', 'passed': all(checks.values()), 'checks': checks, 'bundleSha256': bundle,
            'cases': len(cases), 'handoffCases': len(handoff)}


def evaluate_full_workload(receipt, bundle, identity, driver_sha256=None):
    """FULL8 workload receipt: exact ordered stages, terminal and cleanup, plus the resource gate."""
    object_value(receipt)
    missing = FULL_KEYS - set(receipt)
    if missing:
        raise ValueError('full workload receipt is incomplete: ' + ','.join(sorted(missing)))
    if 'failure' in receipt:
        raise ValueError('full workload receipt records a failure')
    outcomes, terminal = receipt['outcomes'], object_value(receipt['terminal'])
    cleanup = object_value(receipt['cleanup'])
    if not isinstance(outcomes, list):
        raise ValueError('full workload outcomes missing')
    checks = {
        'bundle': receipt['bundle'] == bundle,
        'identity': receipt['identity'] == identity,
        'stages': [object_value(row).get('stage') for row in outcomes] == list(FULL_STAGES) and
                  all(type(row.get('exitCode')) is int and row['exitCode'] == 0 and
                      type(row.get('elapsedSeconds')) in (int, float) and math.isfinite(row['elapsedSeconds']) and
                      row['elapsedSeconds'] >= 0 for row in outcomes),
        'controllerExit': type(receipt['controllerExit']) is int and receipt['controllerExit'] == 0,
        'noRejectedLogs': receipt['rejectedLogs'] == [],
        'terminal': terminal.get('task') == receipt['task'] and terminal.get('bundleSha256') == bundle and
                    terminal.get('controllerExitCode') == 0 and type(terminal.get('controllerExitCode')) is int and
                    terminal.get('runnerLifecyclePassed') is True and
                    terminal.get('updateAttempt') is False and isinstance(terminal.get('runtimeBefore'), dict) and
                    terminal.get('runtimeBefore') == terminal.get('runtimeAfter') and
                    object_value(terminal.get('cleanup')).get('cleanupPassed') is True,
        'cleanup': cleanup.get('cleanupPassed') is True and cleanup.get('task') == receipt['task'],
        'rollback': rollback_clean(receipt['rollback']),
        'p2Unchanged': p2_unchanged(receipt),
        'resources': evaluate(receipt, bundle)['passed'],
        'reportedPassed': receipt['passed'] is True and receipt['capacityPassed'] is True,
    }
    return {'kind': 'full-workload', 'passed': all(checks.values()), 'checks': checks, 'bundleSha256': bundle,
            'stages': len(outcomes)}


def read_protected_json(path, expected_sha256, require_root=True, trusted_uid=0, trust_anchor=None):
    """Exact bytes of protected evidence, decoded strictly (shared by every receipt reader)."""
    path = Path(path)
    if not isinstance(expected_sha256, str) or not re.fullmatch('[0-9a-f]{64}', expected_sha256):
        raise ValueError('evidence SHA required')
    if require_root:
        if not path.is_absolute():
            raise ValueError('evidence must be an absolute trusted path')
        for parent in path.parents:
            info = parent.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != trusted_uid or info.st_mode & 0o022:
                raise ValueError('evidence ancestor is not root protected')
            if trust_anchor is not None and parent == Path(trust_anchor):
                break
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16 * 1024 ** 2 or \
                require_root and (info.st_uid != trusted_uid or info.st_mode & 0o022):
            raise ValueError('evidence is not protected regular evidence')
        with os.fdopen(fd, 'rb', closefd=False) as file:
            data = file.read(16 * 1024 ** 2 + 1)
    finally:
        os.close(fd)
    if len(data) > 16 * 1024 ** 2 or hashlib.sha256(data).hexdigest() != expected_sha256:
        raise ValueError('evidence bytes differ')
    return decode(data)


def read_replay_receipt(kind, path, expected_sha256, bundle, expected_identity, trusted_uid=0, trust_anchor=None,
                        driver_sha256=None):
    """ROOT16 or FULL8 receipt content, re-derived and bound to the exact bundle, host and driver."""
    value = read_protected_json(path, expected_sha256, True, trusted_uid, trust_anchor)
    evaluator = {'root-replay': evaluate_root_replay, 'full-workload': evaluate_full_workload}[kind]
    result = evaluator(value, bundle, expected_identity, driver_sha256)
    result['receiptSha256'] = expected_sha256
    if not result['passed']:
        raise ValueError(kind + ' receipt fails: ' + ','.join(k for k, v in result['checks'].items() if not v))
    return result


def read_proof(path, expected_sha256, bundle, require_root=True, expected_identity=None,
               trusted_uid=0, trust_anchor=None):
    """Exact raw proof bytes, evaluated here; an expected identity must match exactly.

    The root gateway pins project/instance/name at claim time; a proof replayed
    on another host (or a dev VM) is refused even when every budget passes.
    trusted_uid/trust_anchor exist only so disposable fixtures can stand in for
    root; production callers keep uid 0 and the full ancestor chain.
    """
    path = Path(path)
    if not isinstance(expected_sha256, str) or not re.fullmatch('[0-9a-f]{64}', expected_sha256):
        raise ValueError('resource proof SHA required')
    if require_root:
        if not path.is_absolute():
            raise ValueError('resource proof must be an absolute trusted path')
        for parent in path.parents:
            info = parent.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_uid != trusted_uid or info.st_mode & 0o022:
                raise ValueError('resource proof ancestor is not root protected')
            if trust_anchor is not None and parent == Path(trust_anchor):
                break
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16 * 1024 ** 2 or \
                require_root and (info.st_uid != trusted_uid or info.st_mode & 0o022):
            raise ValueError('resource proof is not protected regular evidence')
        with os.fdopen(fd, 'rb', closefd=False) as file:
            data = file.read(16 * 1024 ** 2 + 1)
        if len(data) > 16 * 1024 ** 2 or hashlib.sha256(data).hexdigest() != expected_sha256:
            raise ValueError('resource proof bytes differ')
        result = evaluate(decode(data), bundle)
        result['receiptSha256'] = expected_sha256
        if not result['passed']:
            raise ValueError('resource proof fails admission budgets or events')
        if expected_identity is not None and result['identity'] != expected_identity:
            raise ValueError('resource proof identity differs from the pinned staging host')
        return result
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--receipt', type=Path, required=True)
    parser.add_argument('--receipt-sha256', required=True)
    parser.add_argument('--bundle-sha256', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(read_proof(args.receipt, args.receipt_sha256,
                                   args.bundle_sha256, require_root=False)))
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(json.dumps({'passed': False, 'refused': type(error).__name__}))
        raise SystemExit(2)

"""Capacity admission negative controls. No VM or root mutations."""

import hashlib
import os
import stat
import subprocess
import configparser
import importlib.util
import json
import py_compile
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ci_resources as resources

spec = importlib.util.spec_from_file_location('preparer', HERE / 'prepare-ci-task.py')
preparer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preparer)
BUNDLE = 'a' * 64


def fixture():
    return {'bundle': BUNDLE, 'identity': {'name': 'jcv-staging', 'id': '1', 'project': 'fixture'},
            'memory.high': '7516192768\n', 'memory.max': '8589934592\n', 'pids.max': '512\n',
            'passed': True, 'capacityPassed': True,
            'cleanup': {'cleanupPassed': True}, 'rollback': {'rollbackPassed': True},
            'peaks': {'memoryBytes': 6 * 1024**3, 'tasks': 282, 'diskUsedBytes': 7 * 1024**3},
            'memory.events': 'low 0\nhigh 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n',
            'pids.events': 'max 0\n',
            'observerResources': {'memory.events': 'high 0\nmax 21988\noom 0\noom_kill 0\noom_group_kill 0\n',
                                  'pids.events': 'max 0\n'},
            'samples': [{'elapsedSeconds': 1.0, 'memoryBytes': 6 * 1024**3, 'memoryPeakBytes': 6 * 1024**3,
                         'tasks': 282, 'disk': {'capacityBytes': 16 * 1024**3, 'usedBytes': 7 * 1024**3}},
                        {'elapsedSeconds': 1.5}]}


IDENTITY = {'name': 'jcv-staging', 'id': '1', 'project': 'fixture'}
P2 = {'unit': 'MainPID=9354\n', 'unitSha256': 'c' * 64, 'healthUrl': 'http://127.0.0.1:9528/api/health',
      'healthStatus': 200}


DRIVER = 'e' * 64
BOOT = '0d5c3f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6'
CLEAN_ROLLBACK = {'removedUnits': ['jcv-ci-egress.socket'], 'retainedUnits': [], 'missingUnits': [],
                  'daemonReloaded': True, 'elapsedSeconds': 0.4, 'rollbackPassed': True}


def named(required):
    return {name: True for name in sorted(required)}


def fence_status(boot=BOOT):
    return {'bootId': boot, 'rootEpoch': 1, 'checks': named(resources.FENCE_CHECKS), 'idle': True}


def refusal(task='proof-x-next'):
    return {'task': task, 'checks': named(resources.REFUSAL_CHECKS)}


def recovery(task='proof-x-first'):
    return {'task': task, 'checks': named(resources.RECOVERY_CHECKS)}


def root_replay(bundle=BUNDLE, identity=IDENTITY, driver=DRIVER):
    """Shape of the fence-serial root-proof-driver.py ROOT16 report, fixture values.

    root-proof-fence.test.py feeds the driver's own produced report through the same
    evaluator, so this hand-made shape cannot drift from the producer unnoticed.
    """
    report = {'schemaVersion': 1, 'purpose': 'offline-root-replay', 'bundle': '/opt/jcv-ci/artifacts/' + bundle,
              'driverSha256': driver, 'bootId': BOOT,
              'machineIdentity': dict(identity, zone='projects/1/zones/asia-east1-b'), 'registered': False,
              'githubJobVerification': 'not attempted', 'passed': True,
              'rootFence': {'reconcile': {'trigger': 'boot', 'actions': ['initialized', 'boot-reconciled']},
                            'status': fence_status(), 'precheck': {}},
              'rootFenceAfter': fence_status(),
              'cases': [{'task': 'proof-x-' + kind, 'kind': kind, 'checks': named(resources.CASE_CHECKS[kind])}
                        for kind in resources.ROOT_CASES],
              'handoffCases': [{'task': 'proof-x-h-' + kind, 'kind': kind,
                                'checks': named(resources.HANDOFF_CHECKS[kind])} for kind in resources.HANDOFF_CASES],
              'runtimeBefore': {'runner': 'r', 'node': 'n'}, 'runtimeAfter': {'runner': 'r', 'node': 'n'},
              'p2Before': dict(P2), 'p2After': dict(P2), 'p2Unchanged': True,
              'partialPreparation': {'window': 'loop-attached-before-mount', 'cleanup': {'cleanupPassed': True}},
              'partialInstall': {'status': 'rolled-back', 'bundleSha256': bundle, 'rollback': dict(CLEAN_ROLLBACK)},
              'factoryTeardown': dict(CLEAN_ROLLBACK),
              'proxyKernel': {'passed': True},
              'blockedCleanup': {'failure': {'cleanupPassed': False}, 'fenceWasPresent': True, 'contenderExitCode': 2,
                                 'allocationRefusal': refusal(), 'rootRecovery': recovery()}}
    rows = {(section, row['kind']): row for section in ['cases', 'handoffCases'] for row in report[section]}
    for key, name in resources.REFUSAL_ROWS.items():
        rows[key][name] = [refusal(), refusal()] if name.endswith('s') else refusal()
    for key in resources.RECOVERY_ROWS:
        rows[key]['rootRecovery'] = recovery()
    return report


def full_workload(bundle=BUNDLE, identity=IDENTITY):
    """Shape of the FULL8 workload receipt plus the resource gate's effective-limit fields.

    The frozen round6 native receipts lack memory.high/memory.max/pids.max (their producer
    predates the merged gate); see test_frozen_native_full_receipts_are_incomplete.
    """
    receipt = fixture()
    receipt.update(bundle=bundle, identity=dict(identity), task='workload-x', at='2026-10-10(Sat) 04:12:34 UTC',
                   controllerExit=0, rejectedLogs=[], p2Before=dict(P2), p2After=dict(P2), p2Unchanged=True,
                   cleanup={'task': 'workload-x', 'cleanupPassed': True}, rollback=dict(CLEAN_ROLLBACK),
                   outcomes=[{'stage': stage, 'exitCode': 0, 'elapsedSeconds': 1.5, 'at': 'x'}
                             for stage in resources.FULL_STAGES],
                   terminal={'task': 'workload-x', 'bundleSha256': bundle, 'controllerExitCode': 0,
                             'runnerLifecyclePassed': True, 'updateAttempt': False,
                             'runtimeBefore': {'runner': 'r'}, 'runtimeAfter': {'runner': 'r'},
                             'cleanup': {'cleanupPassed': True}})
    return receipt


class JsonDepthTests(unittest.TestCase):
    def test_json_depth_limit_is_explicit(self):
        for depth in (65, 256, 20000):
            for opening, closing in [('[', ']'), ('{"child":', '}'), ('[{"child":', '}]')]:
                # The mixed form has two containers per repetition.
                body = opening * depth + '0' + closing * depth
                with self.subTest(depth=depth, opening=opening), self.assertRaises(ValueError):
                    resources.decode(body)

    def test_depth_boundary_strings_and_siblings_are_accepted(self):
        value = {'["\\': '[{' * 20000 + '\\"' + ']}' * 20000, 'siblings': [{}] * 256}
        self.assertEqual(resources.decode(json.dumps(value)), value)
        for opening, closing, count in [('[', ']', 64), ('{"child":', '}', 64), ('[{"child":', '}]', 32)]:
            body = opening * count + '0' + closing * count
            self.assertEqual(resources.decode(body), json.loads(body))

    def test_encoded_json_obeys_the_same_depth_limit(self):
        for encoding in ('utf-8', 'utf-8-sig', 'utf-16', 'utf-16-le', 'utf-16-be',
                         'utf-32', 'utf-32-le', 'utf-32-be'):
            for kind in (bytes, bytearray):
                value = {'text': '中文 \\" [{' * 256}
                with self.subTest(encoding=encoding, kind=kind):
                    self.assertEqual(resources.decode(kind(json.dumps(value, ensure_ascii=False).encode(encoding))), value)
                    body = ('[' * 65 + '0' + ']' * 65).encode(encoding)
                    with self.assertRaises(ValueError): resources.decode(kind(body))

    def test_moderately_deep_json_is_a_structured_cli_refusal(self):
        nested = '[' * 256 + '0' + ']' * 256
        body = json.dumps(fixture())[:-1] + ', "nested": ' + nested + '}'
        json.loads(body)  # Valid JSON below Python 3.12's recursion failure depth.
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(body)
            result = subprocess.run([sys.executable, '-B', str(HERE/'ci_resources.py'),
                '--receipt', str(path), '--receipt-sha256', hashlib.sha256(path.read_bytes()).hexdigest(),
                '--bundle-sha256', BUNDLE], capture_output=True, text=True, timeout=10)
            self.assertEqual((result.returncode, result.stderr), (2, ''))
            self.assertEqual(json.loads(result.stdout), {'passed': False, 'refused': 'ValueError'})


class ReplayReceiptTests(unittest.TestCase):
    """ROOT16/FULL8 content is re-derived; a passed flag never stands in for the checks."""

    def test_real_shapes_are_accepted_for_their_exact_bundle_and_host(self):
        self.assertTrue(resources.evaluate_root_replay(root_replay(), BUNDLE, IDENTITY, DRIVER)['passed'])
        self.assertTrue(resources.evaluate_full_workload(full_workload(), BUNDLE, IDENTITY)['passed'])

    def test_root_replay_negatives(self):
        def failing_case(r): r['cases'][2]['checks']['writerGone'] = False
        def missing_case(r): r['cases'].pop()
        def missing_handoff(r): r['handoffCases'] = r['handoffCases'][:6]
        def empty_checks(r): r['handoffCases'][0]['checks'] = {}
        def other_bundle(r): r['bundle'] = '/opt/jcv-ci/artifacts/' + 'b' * 64
        def other_host(r): r['machineIdentity']['id'] = '2'
        def registered(r): r['registered'] = True
        def runtime_drift(r): r['runtimeAfter'] = {'runner': 'other', 'node': 'n'}
        def p2_changed(r): r['p2After']['unitSha256'] = 'd' * 64
        def rollback_failed(r): r['partialInstall']['rollback']['rollbackPassed'] = False
        def contender_ran(r): r['blockedCleanup']['contenderExitCode'] = 0
        def proxy_failed(r): r['proxyKernel']['passed'] = False
        def truthy_not_true(r): r['cases'][0]['checks']['cgroupEmpty'] = 1
        def reported_failed(r): r['passed'] = False
        def other_driver(r): r['driverSha256'] = 'f' * 64
        def pre_fence_handoff_names(r):  # the integrated-recovery driver of the frozen native receipts
            for row in r['handoffCases']:
                row['kind'] = row['kind'].replace('-root-recovery', '-integrated-recovery')
        def duplicated_case(r): r['cases'].append(dict(r['cases'][0]))
        def admission_not_idle(r): r['rootFence']['status']['checks']['inventoryClean'] = False
        def admission_other_boot(r): r['rootFence']['status']['bootId'] = '11111111-2222-3333-4444-555555555555'
        def fence_after_not_idle(r): r['rootFenceAfter']['idle'] = False
        def refusal_failed(r): r['handoffCases'][4]['allocationRefusals'][1]['checks']['refusal'] = False
        def refusal_missing(r): del r['cases'][4]['allocationRefusal']
        def recovery_failed(r): r['handoffCases'][6]['rootRecovery']['checks']['allocationGone'] = False
        def recovery_missing(r): del r['cases'][5]['rootRecovery']
        def blocked_refusal_failed(r): r['blockedCleanup']['allocationRefusal']['checks']['preparerExit'] = False
        def blocked_teardown_passed(r): r['blockedCleanup']['failure']['cleanupPassed'] = True
        def partial_install_other_bundle(r): r['partialInstall']['bundleSha256'] = 'b' * 64
        def teardown_retained(r): r['factoryTeardown']['retainedUnits'] = ['jcv-ci-egress.service']
        def cleanup_blocked(r): r['cleanupBlocked'] = True
        def failure_recorded(r): r['failure'] = 'RuntimeError'
        def p2_restarted(r): r['p2After']['unit'] = 'MainPID=9999\n'
        def alien_case_checks(r):  # every row's checks replaced by an all-true but foreign dictionary
            for row in r['cases']:
                row['checks'] = {'notAProducerCheck': True}
        def case_check_missing(r): del r['cases'][0]['checks']['writerGone']
        def case_check_extra(r): r['cases'][1]['checks']['unreviewed'] = True
        def negative_with_probe_checks(r): r['cases'][6]['checks']['allProbeChecks'] = True
        def handoff_check_missing(r): del r['handoffCases'][0]['checks']['unitNotLoaded']
        def handoff_check_alien(r): r['handoffCases'][5]['checks'] = {'rootRecovered': True}
        def refusal_check_missing(r): del r['cases'][4]['allocationRefusal']['checks']['existingAllocationPresent']
        def recovery_check_extra(r): r['handoffCases'][6]['rootRecovery']['checks']['x'] = True
        def fence_check_missing(r): del r['rootFenceAfter']['checks']['noClaim']
        mutations = [failing_case, missing_case, missing_handoff, empty_checks, other_bundle, other_host, registered,
                     runtime_drift, p2_changed, rollback_failed, contender_ran, proxy_failed, truthy_not_true,
                     reported_failed, other_driver, pre_fence_handoff_names, duplicated_case, admission_not_idle,
                     admission_other_boot, fence_after_not_idle, refusal_failed, refusal_missing, recovery_failed,
                     recovery_missing, blocked_refusal_failed, blocked_teardown_passed, partial_install_other_bundle,
                     teardown_retained, cleanup_blocked, failure_recorded, p2_restarted, alien_case_checks,
                     case_check_missing, case_check_extra, negative_with_probe_checks, handoff_check_missing,
                     handoff_check_alien, refusal_check_missing, recovery_check_extra, fence_check_missing]
        self.assertEqual([row['kind'] for row in root_replay()['cases']][4], 'cleanup-window-contender')
        self.assertEqual([row['kind'] for row in root_replay()['cases']][5], 'controller-sigkill-recovery')
        self.assertEqual([row['kind'] for row in root_replay()['handoffCases']][4], 'busy-mount-recovery')
        self.assertEqual([row['kind'] for row in root_replay()['handoffCases']][6], 'sigkill-root-recovery')
        for mutate in mutations:
            with self.subTest(mutate.__name__):
                report = root_replay()
                mutate(report)
                self.assertFalse(resources.evaluate_root_replay(report, BUNDLE, IDENTITY, DRIVER)['passed'])
        with self.subTest('no sealed driver digest to bind'):
            self.assertFalse(resources.evaluate_root_replay(root_replay(), BUNDLE, IDENTITY, None)['passed'])

    def test_named_check_sets_cover_exactly_the_reviewed_kinds(self):
        self.assertEqual(set(resources.CASE_CHECKS), set(resources.ROOT_CASES))
        self.assertEqual(set(resources.HANDOFF_CHECKS), set(resources.HANDOFF_CASES))
        self.assertEqual(len(resources.OBSERVE_CHECKS), 13)  # observe() in the driver
        self.assertNotIn('allProbeChecks', resources.CASE_CHECKS['negative-home'])

    def test_passed_flag_alone_is_never_enough(self):
        report = root_replay()
        report['cases'][0]['checks']['writerGone'] = False
        report['passed'] = True
        self.assertFalse(resources.evaluate_root_replay(report, BUNDLE, IDENTITY, DRIVER)['passed'])
        receipt = full_workload()
        receipt['outcomes'][3]['exitCode'] = 1
        receipt['passed'] = True
        self.assertFalse(resources.evaluate_full_workload(receipt, BUNDLE, IDENTITY)['passed'])

    def test_full_workload_negatives(self):
        def reordered(r): r['outcomes'][0], r['outcomes'][1] = r['outcomes'][1], r['outcomes'][0]
        def seven_stages(r): r['outcomes'].pop()
        def boolean_exit(r): r['outcomes'][0]['exitCode'] = False
        def controller_failed(r): r['controllerExit'] = 1
        def rejected_log(r): r['rejectedLogs'] = ['x.log']
        def other_terminal_task(r): r['terminal']['task'] = 'workload-y'
        def update_attempt(r): r['terminal']['updateAttempt'] = True
        def terminal_cleanup(r): r['terminal']['cleanup']['cleanupPassed'] = False
        def rollback(r): r['rollback']['rollbackPassed'] = False
        def p2_unhealthy(r): r['p2After']['healthStatus'] = 503
        def other_host(r): r['identity']['project'] = 'other'
        def over_budget(r):
            r['peaks']['tasks'] = 448 + 1
            r['samples'][0]['tasks'] = 449
        def cleanup_other_task(r): r['cleanup']['task'] = 'workload-y'
        def rollback_retained(r): r['rollback']['retainedUnits'] = ['jcv-ci-egress.socket']
        def rollback_not_reloaded(r): r['rollback']['daemonReloaded'] = False
        def terminal_exit_bool(r): r['terminal']['controllerExitCode'] = False
        def p2_invocation_changed(r): r['p2After']['unit'] = 'MainPID=1\n'
        for mutate in [reordered, seven_stages, boolean_exit, controller_failed, rejected_log, other_terminal_task,
                       update_attempt, terminal_cleanup, rollback, p2_unhealthy, other_host, over_budget,
                       cleanup_other_task, rollback_retained, rollback_not_reloaded, terminal_exit_bool,
                       p2_invocation_changed]:
            with self.subTest(mutate.__name__):
                receipt = full_workload()
                mutate(receipt)
                self.assertFalse(resources.evaluate_full_workload(receipt, BUNDLE, IDENTITY)['passed'])
        for label, mutate, message in [
                ('failed run', lambda r: r.update(failure='x'), 'records a failure'),
                ('missing limits (the round6 native producer)', lambda r: r.pop('memory.high'), 'memory.high'),
                ('missing pids limit', lambda r: r.pop('pids.max'), 'pids.max')]:
            with self.subTest(label):
                receipt = full_workload()
                mutate(receipt)
                with self.assertRaisesRegex(ValueError, message):  # typed refusal, never a KeyError crash
                    resources.evaluate_full_workload(receipt, BUNDLE, IDENTITY)

    def test_reader_binds_bytes_and_raises_on_any_failed_check(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'root.json'
            body = json.dumps(root_replay()).encode()
            path.write_bytes(body)
            path.chmod(0o644)
            digest = hashlib.sha256(body).hexdigest()
            result = resources.read_replay_receipt('root-replay', path, digest, BUNDLE, IDENTITY,
                                                   trusted_uid=os.getuid(), trust_anchor=directory,
                                                   driver_sha256=DRIVER)
            self.assertEqual((result['cases'], result['handoffCases']), (9, 7))
            with self.assertRaisesRegex(ValueError, 'driver'):
                resources.read_replay_receipt('root-replay', path, digest, BUNDLE, IDENTITY,
                                              trusted_uid=os.getuid(), trust_anchor=directory,
                                              driver_sha256='f' * 64)
            with self.assertRaises(ValueError):
                resources.read_replay_receipt('root-replay', path, 'e' * 64, BUNDLE, IDENTITY,
                                              trusted_uid=os.getuid(), trust_anchor=directory,
                                              driver_sha256=DRIVER)
            with self.assertRaises(ValueError):
                resources.read_replay_receipt('full-workload', path, digest, BUNDLE, IDENTITY,
                                              trusted_uid=os.getuid(), trust_anchor=directory)


class ResourceTests(unittest.TestCase):
    def test_valid_task_with_observer_reclaim_is_accepted(self):
        self.assertTrue(resources.evaluate(fixture(), BUNDLE)['passed'])

    def test_hard_limits_fail_before_kernel_limit(self):
        for key, value in [('memoryBytes', 8 * 1024**3), ('tasks', 512), ('diskUsedBytes', 16 * 1024**3)]:
            with self.subTest(key=key):
                receipt = fixture(); receipt['peaks'][key] = value
                if key == 'memoryBytes':
                    receipt['samples'][0]['memoryBytes'] = value; receipt['samples'][0]['memoryPeakBytes'] = value
                elif key == 'tasks': receipt['samples'][0]['tasks'] = value
                else: receipt['samples'][0]['disk']['usedBytes'] = value
                self.assertFalse(resources.evaluate(receipt, BUNDLE)['checks']['taskPeakLimits'])

    def test_each_budget_boundary(self):
        for key, limit in [('memoryBytes', 7 * 1024**3), ('tasks', 448), ('diskUsedBytes', 14 * 1024**3)]:
            receipt = fixture(); receipt['peaks'][key] = limit
            if key == 'memoryBytes':
                receipt['samples'][0]['memoryBytes'] = limit; receipt['samples'][0]['memoryPeakBytes'] = limit
            elif key == 'tasks': receipt['samples'][0]['tasks'] = limit
            else: receipt['samples'][0]['disk']['usedBytes'] = limit
            self.assertTrue(resources.evaluate(receipt, BUNDLE)['passed'])
            receipt['peaks'][key] += 1
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['checks']['taskPeakLimits'])

    def test_every_task_event_is_rejected_independently(self):
        for key in ('high', 'max', 'oom', 'oom_kill', 'oom_group_kill'):
            receipt = fixture()
            receipt['memory.events'] = receipt['memory.events'].replace(key + ' 0\n', key + ' 1\n')
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'], key)
        receipt = fixture(); receipt['pids.events'] = 'max 1\n'
        self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])

    def test_observer_oom_or_pids_failure_is_rejected(self):
        for key in ('oom', 'oom_kill', 'oom_group_kill'):
            receipt = fixture()
            receipt['observerResources']['memory.events'] = receipt['observerResources']['memory.events'].replace(key+' 0\n', key+' 1\n')
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        receipt = fixture(); receipt['observerResources']['pids.events'] = 'max 1\n'
        self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])

    def test_missing_duplicate_negative_or_bool_data_refused(self):
        for raw in ['', 'max 0\n', 'high 0\nmax 0\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n',
                    'high -1\nmax 0\noom 0\noom_kill 0\noom_group_kill 0\n']:
            receipt = fixture(); receipt['memory.events'] = raw
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        for value in [True, 0, -1, 1.5, '1', None]:
            receipt = fixture(); receipt['peaks']['memoryBytes'] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)

    def test_disk_samples_and_peak_must_agree(self):
        for capacity, used in [(16 * 1024**3, 15 * 1024**3), (15 * 1024**3, 14 * 1024**3)]:
            receipt = fixture(); receipt['samples'][0]['disk'].update(capacityBytes=capacity, usedBytes=used)
            receipt['peaks']['diskUsedBytes'] = used
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        receipt = fixture(); receipt['peaks']['diskUsedBytes'] = 1
        self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        for samples in [[], [{}]]:
            receipt = fixture(); receipt['samples'] = samples
            with self.assertRaises((ValueError, KeyError)): resources.evaluate(receipt, BUNDLE)

    def test_effective_limits_host_and_terminal_gap_are_required(self):
        for key in ('memory.high', 'memory.max', 'pids.max', 'identity'):
            receipt = fixture(); del receipt[key]
            with self.assertRaises((ValueError, KeyError)): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['memory.high'] = 'max\n'
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['identity']['name'] = 'jcv-code-dev'
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['samples'][-1]['elapsedSeconds'] = 99
        result = resources.evaluate(receipt, BUNDLE)
        self.assertEqual(result['terminalGapSeconds'], 98)
        self.assertFalse(result['passed'])

    def test_peaks_cannot_underreport_resource_samples(self):
        for key, value in [('memoryBytes', 8 * 1024**3), ('memoryPeakBytes', 8 * 1024**3), ('tasks', 600)]:
            receipt = fixture(); receipt['samples'][0][key] = value
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        for value in [float('nan'), float('inf'), True, -1, 10**1000]:
            receipt = fixture(); receipt['samples'][0]['elapsedSeconds'] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)

    def test_post_cgroup_observation_is_required_and_cleanup_time_is_separate(self):
        receipt = fixture(); receipt['samples'].pop()
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['samples'].append({'elapsedSeconds': 20.0})
        result = resources.evaluate(receipt, BUNDLE)
        self.assertTrue(result['passed'])
        self.assertEqual(result['terminalGapSeconds'], 0.5)

    def test_deep_json_is_a_structured_cli_refusal(self):
        nested = '[' * 20000 + '0' + ']' * 20000
        body = json.dumps(fixture())[:-1] + ', "nested": ' + nested + '}'
        with self.assertRaises(ValueError): resources.decode(body)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(body)
            result = subprocess.run([sys.executable, '-B', str(HERE/'ci_resources.py'),
                '--receipt', str(path), '--receipt-sha256', hashlib.sha256(path.read_bytes()).hexdigest(),
                '--bundle-sha256', BUNDLE], capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stderr, '')
            self.assertEqual(json.loads(result.stdout), {'passed': False, 'refused': 'ValueError'})

    def test_gap_boundary_anchor_exact_limits_and_order_are_pinned(self):
        receipt = fixture(); receipt['samples'][-1]['elapsedSeconds'] = 3.0
        self.assertTrue(resources.evaluate(receipt, BUNDLE)['passed'])
        receipt['samples'][-1]['elapsedSeconds'] = 3.01
        self.assertFalse(resources.evaluate(receipt, BUNDLE)['checks']['terminalGapBounded'])
        receipt = fixture(); receipt['samples'].insert(0, {**receipt['samples'][0], 'elapsedSeconds': 0.1})
        receipt['samples'][-1]['elapsedSeconds'] = 2.5
        result = resources.evaluate(receipt, BUNDLE)
        self.assertEqual((result['lastCgroupSampleElapsed'], result['terminalGapSeconds']), (1.0, 1.5))
        for key, raw in [('memory.high', '8589934592\n'), ('memory.max', '7516192768\n'), ('pids.max', '1024\n')]:
            receipt = fixture(); receipt[key] = raw
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        for value in (1.0, 0.5):
            receipt = fixture(); receipt['samples'][-1]['elapsedSeconds'] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)

    def test_cli_refuses_missing_limit_as_structured_key_error(self):
        receipt = fixture(); del receipt['memory.high']
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(json.dumps(receipt))
            result = subprocess.run([sys.executable, '-B', str(HERE/'ci_resources.py'), '--receipt', str(path),
                '--receipt-sha256', hashlib.sha256(path.read_bytes()).hexdigest(), '--bundle-sha256', BUNDLE],
                capture_output=True, text=True, timeout=10)
            self.assertEqual((result.returncode, result.stderr), (2, ''))
            self.assertEqual(json.loads(result.stdout), {'passed': False, 'refused': 'KeyError'})

    def test_invalid_objects_duplicate_or_nonfinite_json_refused(self):
        for key, value in [('cleanup', []), ('rollback', 'x'), ('observerResources', None)]:
            receipt = fixture(); receipt[key] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        for raw in ['{"peaks": {}, "peaks": {}}', '{"other": NaN}', '{"other": Infinity}']:
            with self.assertRaises(ValueError): resources.decode(raw)

    def test_builder_and_template_deliver_the_high_boundary(self):
        spec = importlib.util.spec_from_file_location('builder', HERE/'build-ci-bundle.py')
        builder = importlib.util.module_from_spec(spec); spec.loader.exec_module(builder)
        self.assertTrue(set(preparer.FILES).issubset(set(builder.FILES) | {'with-heavy-slot.py'}))
        policy = configparser.ConfigParser(interpolation=None, strict=False)
        policy.read(HERE/'jcv-ci-task.service.in')
        def size(raw): return int(raw[:-1]) * 1024**3
        high = size(policy['Service']['MemoryHigh']); maximum = size(policy['Service']['MemoryMax'])
        self.assertEqual(high, 7 * 1024**3)
        self.assertLess(high, maximum)
        self.assertEqual(maximum, 8 * 1024**3)
        self.assertEqual(policy['Service']['TasksMax'], '512')

    def test_unchecked_bytecode_cannot_replace_the_sealed_gate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); gate = root/'ci_resources.py'
            gate.write_bytes((HERE/'ci_resources.py').read_bytes())
            original = hashlib.sha256(gate.read_bytes()).hexdigest()
            marker = root/'cache-executed'
            fake = root/'fake.py'
            fake.write_text('from pathlib import Path\n'
                + 'def read_proof(*args):\n'
                + '    Path(' + repr(str(marker)) + ').touch()\n'
                + '    return {"passed": True}\n')
            cached = Path(importlib.util.cache_from_source(str(gate)))
            cached.parent.mkdir()
            py_compile.compile(str(fake), cfile=str(cached), doraise=True,
                invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
            self.assertEqual(hashlib.sha256(gate.read_bytes()).hexdigest(), original)
            with self.assertRaises(ValueError):
                preparer.resource_admission(root, {'resourceProof': {'path': str(root/'absent.json'), 'sha256': 'a'*64}})
            self.assertFalse(marker.exists())

    def test_identity_formats_samples_and_peak_consistency_are_pinned(self):
        for key, value in [('id', ''), ('id', True), ('project', ''), ('project', None)]:
            receipt = fixture(); receipt['identity'][key] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['identity']['extra'] = True
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); del receipt['identity']['id']
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        for value in [' 7516192768', '+7516192768', '7_516_192_768', '٧٥١٦١٩٢٧٦٨', 7516192768, True]:
            receipt = fixture(); receipt['memory.high'] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['samples'][0]['elapsedSeconds'] = -0.5
        with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        for key, value in [('memoryBytes', -1), ('memoryBytes', True), ('tasks', True)]:
            receipt = fixture(); receipt['samples'][0][key] = value
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['samples'].insert(1, {'elapsedSeconds': 1.1, 'memoryPeakBytes': 8*1024**3})
        with self.assertRaises((ValueError, KeyError)): resources.evaluate(receipt, BUNDLE)
        receipt = fixture(); receipt['peaks']['memoryBytes'] += 1
        self.assertFalse(resources.evaluate(receipt, BUNDLE)['checks']['peaksMatchSamples'])
        receipt = fixture(); receipt['bundle'] = 'not-a-digest'
        with self.assertRaises(ValueError): resources.evaluate(receipt, 'not-a-digest')
        for capacity in [14*1024**3, 17*1024**3]:
            receipt = fixture(); receipt['samples'][0]['disk']['capacityBytes'] = capacity
            with self.assertRaises(ValueError): resources.evaluate(receipt, BUNDLE)

    def test_single_link_and_absolute_trusted_path_are_required(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(json.dumps(fixture()))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            alias = path.with_name('alias'); os.link(path, alias)
            with self.assertRaises(ValueError): resources.read_proof(path, digest, BUNDLE, require_root=False)
            alias.unlink()
            old = Path.cwd()
            try:
                os.chdir(directory)
                real_fstat = os.fstat
                def owner(fd):
                    info = real_fstat(fd)
                    return SimpleNamespace(st_mode=info.st_mode & ~0o022, st_nlink=info.st_nlink, st_size=info.st_size, st_uid=0)
                protected = lambda _: SimpleNamespace(st_mode=stat.S_IFDIR | 0o755, st_uid=0)
                with mock.patch.object(os, 'fstat', side_effect=owner), mock.patch.object(Path, 'lstat', protected):
                    self.assertTrue(resources.read_proof(path, digest, BUNDLE)['passed'])
                    with self.assertRaisesRegex(ValueError, 'absolute'): resources.read_proof(Path('receipt.json'), digest, BUNDLE)
            finally:
                os.chdir(old)

    def test_no_manual_pass_flag_can_override_failed_replay(self):
        for key in ('passed', 'capacityPassed'):
            receipt = fixture(); receipt[key] = 1
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        for key in ('cleanup', 'rollback'):
            receipt = fixture(); receipt[key] = {}
            self.assertFalse(resources.evaluate(receipt, BUNDLE)['passed'])
        with self.assertRaises(ValueError): resources.evaluate(fixture(), 'b' * 64)

    def test_exact_bytes_symlink_and_root_protection(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(json.dumps(fixture()))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertTrue(resources.read_proof(path, digest, BUNDLE, require_root=False)['passed'])
            with self.assertRaises(ValueError): resources.read_proof(path, '0'*64, BUNDLE, require_root=False)
            link = path.with_name('link'); link.symlink_to(path)
            with self.assertRaises(OSError): resources.read_proof(link, digest, BUNDLE, require_root=False)
            with self.assertRaises(ValueError): resources.read_proof(path, digest, BUNDLE)

    def test_failed_gate_oversize_and_fifo_are_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'
            receipt = fixture(); receipt['memory.events'] = receipt['memory.events'].replace('high 0', 'high 1')
            valid = json.dumps(fixture()).encode()
            oversized = valid + b' '*(16 * 1024**2 + 1 - len(valid))
            for body in [json.dumps(receipt).encode(), oversized]:
                path.write_bytes(body)
                with self.assertRaises(ValueError):
                    resources.read_proof(path, hashlib.sha256(body).hexdigest(), BUNDLE, require_root=False)
            fifo = path.with_name('fifo'); os.mkfifo(fifo)
            with self.assertRaisesRegex(ValueError, 'not protected regular'):
                resources.read_proof(fifo, '0'*64, BUNDLE, require_root=False)

    def test_owner_and_ancestor_guards_have_separate_negative_controls(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/'receipt.json'; path.write_text(json.dumps(fixture()))
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            real_lstat = Path.lstat; real_fstat = os.fstat
            def converted(info, uid=0, mode=None):
                return os.stat_result((info.st_mode if mode is None else mode, info.st_ino, info.st_dev,
                    info.st_nlink, uid, info.st_gid, info.st_size, info.st_atime, info.st_mtime, info.st_ctime))
            for defect in [None, 'ancestor-owner', 'ancestor-mode', 'file-owner', 'file-mode']:
                def ancestor(p):
                    info = real_lstat(p)
                    if p == path.parent and defect == 'ancestor-owner': return converted(info, uid=1001)
                    if p == path.parent and defect == 'ancestor-mode': return converted(info, mode=stat.S_IFDIR|0o777)
                    return converted(info, mode=stat.S_IFDIR|0o755)
                def file_info(fd):
                    info = real_fstat(fd)
                    if defect == 'file-owner': return converted(info, uid=1001)
                    if defect == 'file-mode': return converted(info, mode=stat.S_IFREG|0o666)
                    return converted(info, mode=stat.S_IFREG|0o644)
                with mock.patch.object(Path, 'lstat', ancestor), mock.patch.object(os, 'fstat', file_info):
                    if defect is None:
                        self.assertTrue(resources.read_proof(path, digest, BUNDLE)['passed'])
                    else:
                        with self.assertRaises(ValueError): resources.read_proof(path, digest, BUNDLE)

    def test_real_preparer_rejects_missing_proof_before_allocation(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            builder_spec = importlib.util.spec_from_file_location('builder_fixture', HERE/'build-ci-bundle.py')
            builder = importlib.util.module_from_spec(builder_spec); builder_spec.loader.exec_module(builder)
            files = {name: (HERE.parent.parent/'scripts'/name if name == 'with-heavy-slot.py' else HERE/name).read_bytes()
                     for name in [*builder.FILES, 'with-heavy-slot.py']}
            manifest = {'files': {name: {'sha256': hashlib.sha256(body).hexdigest()}
                                  for name, body in files.items()},
                        'runtimeDigests': {'runner': 'runner-digest', 'node': 'node-digest'}}
            body = json.dumps(manifest).encode()
            bundle = base/hashlib.sha256(body).hexdigest(); bundle.mkdir()
            for name, data in files.items():
                (bundle/name).write_bytes(data); (bundle/name).chmod(0o644)
            (bundle/'manifest.json').write_bytes(body)
            runner = base/'runner'; runner.mkdir()
            node = base/'node'; node.mkdir()
            admission = base/'admission.json'
            admission.write_text(json.dumps({'schemaVersion': 1}))
            options = SimpleNamespace(task='resource-gate-task', bundle=bundle, runner=runner,
                node=node, admission=admission, admission_sha256=hashlib.sha256(admission.read_bytes()).hexdigest(),
                mode='ci')
            real_lstat = Path.lstat
            def protected(path):
                value = real_lstat(path)
                return SimpleNamespace(st_uid=0, st_mode=value.st_mode)
            with mock.patch.object(preparer.os, 'geteuid', return_value=0), \
                 mock.patch.object(preparer, 'checked_directory'), \
                 mock.patch.object(preparer, 'assert_root_tree'), \
                 mock.patch.object(preparer, 'tree_digest', side_effect=lambda p: p.name+'-digest'), \
                 mock.patch.object(Path, 'lstat', protected), \
                 mock.patch.object(preparer, 'run') as write:
                with self.assertRaisesRegex(KeyError, 'resourceProof'):
                    preparer._prepare(options)
                write.assert_not_called()
                self.assertFalse(hasattr(options, 'created_task'))
                marker = base/'unreviewed-gate-ran'
                admission.write_text(json.dumps({'schemaVersion': 1, 'resourceProof':
                    {'path': '/unused/receipt.json', 'sha256': 'b'*64}}))
                options.admission_sha256 = hashlib.sha256(admission.read_bytes()).hexdigest()
                (bundle/'ci_resources.py').write_text('from pathlib import Path\nPath('+repr(str(marker))+').touch()\ndef read_proof(*a, **k): return {"passed": True}\n')
                with self.assertRaisesRegex(ValueError, 'reviewed source hash mismatch'):
                    preparer._prepare(options)
                self.assertFalse(marker.exists())
                write.assert_not_called()

    def test_admission_calls_sealed_gate_not_passed_flag(self):
        proof = {'path': '/var/lib/jcv-ci/proof-receipts/task/receipt.json', 'sha256': 'b'*64}
        with tempfile.TemporaryDirectory() as directory:
            bundle = Path(directory)/BUNDLE; bundle.mkdir()
            marker = bundle/'called.json'
            (bundle/'ci_resources.py').write_text('import json\nfrom pathlib import Path\n'
                + 'def read_proof(*args):\n'
                + '    Path(' + repr(str(marker)) + ').write_text(json.dumps(args))\n'
                + '    raise ValueError("gate refusal")\n')
            with self.assertRaisesRegex(ValueError, 'gate refusal'):
                preparer.resource_admission(bundle, {'resourceProof': proof, 'passed': True})
            self.assertEqual(json.loads(marker.read_text()), [proof['path'], proof['sha256'], BUNDLE])
        for admission in [{}, {'resourceProof': {'passed': True}}, {'resourceProof': {**proof, 'passed': True}}]:
            with self.assertRaises((KeyError, ValueError)): preparer.resource_admission(Path('/sealed')/BUNDLE, admission)


if __name__ == '__main__':
    unittest.main()

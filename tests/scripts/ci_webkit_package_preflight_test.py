#!/usr/bin/env python3
"""Exercise preflight refusal with fake read-only tools, never invoke package mutation."""
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts/ci-webkit-package-preflight.py'


class PackagePreflightTest(unittest.TestCase):
    def run_case(self, case, expected_code, expected_field=None):
        with tempfile.TemporaryDirectory(prefix='visual-package-test-') as directory:
            root = pathlib.Path(directory)
            (root / 'config').mkdir()
            shutil.copyfile(ROOT / 'config/ci-webkit-packages.json', root / 'config/ci-webkit-packages.json')
            if case == 'drift':
                with (root / 'config/ci-webkit-packages.json').open('a') as stream:
                    stream.write(' ')
            tools = root / 'bin'
            tools.mkdir()
            (tools / 'apt-get').write_text('''#!/bin/sh
[ "$1" = '-s' ] && [ "$2" = '--no-upgrade' ] || exit 99
case "$PLAN_CASE" in
 outside) echo 'Inst outside-fixture (1 fixture)' ;;
 removal) echo 'Remv existing-fixture [1]' ;;
 foreign) echo 'Inst libatomic1:i386 (1 fixture)' ;;
 native) echo 'Inst libatomic1:amd64 (1 fixture)' ;;
 configure) echo 'Conf outside-fixture (1 fixture)' ;;
 solver) exit 100 ;;
esac
''')
            (tools / 'dpkg-query').write_text('''#!/bin/sh
if [ "$#" = 1 ]; then echo 'fixture 1'; exit 0; fi
if [ "$PLAN_CASE" = missing ] && [ "$3" = libatomic1 ]; then exit 1; fi
[ "$2" = '-f=${db:Status-Status}' ] || exit 99
printf installed
''')
            (tools / 'dpkg').write_text('#!/bin/sh\nprintf amd64\n')
            (tools / 'git').write_text('#!/bin/sh\nprintf aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n')
            for path in tools.iterdir():
                path.chmod(0o755)
            # Classification fixtures do not need to rehash the host's entire APT index.
            # The fingerprint reader has its own unreadable-file test below.
            probe = (
                'import importlib.util,os; '
                f's=importlib.util.spec_from_file_location("preflight", {str(SCRIPT)!r}); '
                'm=importlib.util.module_from_spec(s); s.loader.exec_module(m); '
                'm.environment_evidence=lambda:dict(environmentHashes={},environmentReadErrors=({"fixture":"PermissionError"} if os.environ["PLAN_CASE"]=="evidence" else {}),aptReleaseDates={}); '
                'm.main()'
            )
            run = subprocess.run(['python3', '-c', probe], cwd=root, capture_output=True, text=True,
                                 env={**os.environ, 'PATH': str(tools) + ':' + os.environ['PATH'],
                                      'WEBKIT_PACKAGE_EVIDENCE_DIR': str(root / 'job/evidence'),
                                      'PLAN_CASE': case, 'RUNNER_NAME': 'fixture-only',
                                      'GITHUB_RUN_ID': 'fixture-run', 'GITHUB_RUN_ATTEMPT': '1',
                                      'VISUAL_HEAD_SHA': 'a' * 40})
            self.assertEqual(run.returncode, expected_code, run.stdout + run.stderr)
            record_path = root / 'job/evidence/native-package-plan.json'
            if case == 'drift':
                self.assertFalse(record_path.exists())
                self.assertIn('Approved package manifest drift', run.stderr)
                return
            record = json.loads(record_path.read_text())
            self.assertFalse(record['mutationPerformed'])
            self.assertEqual(record['runnerName'], 'fixture-only')
            self.assertEqual(record['githubRunId'], 'fixture-run')
            self.assertEqual(record['githubRunAttempt'], '1')
            self.assertEqual(record['headSha'], 'a' * 40)
            self.assertEqual(record['eventHeadSha'], 'a' * 40)
            self.assertTrue(record['hostname'])
            self.assertRegex(record['bootId'], r'^[a-f0-9-]{36}$')
            self.assertIn('aptReleaseDates', record)
            if case == 'evidence':
                self.assertIn('WEBKIT_PACKAGE_EVIDENCE_INCOMPLETE', run.stderr)

            self.assertEqual(record['aptSimulationArgv'][1], '-s')
            self.assertNotIn('-s', record['aptArgv'])
            self.assertIn('--no-upgrade', record['aptArgv'])
            if expected_field:
                self.assertTrue(record[expected_field], record)
            return record

    def test_outside(self):
        self.run_case('outside', 1, 'outsideApprovedList')

    def test_removal(self):
        self.run_case('removal', 1, 'removedPackages')

    def test_missing(self):
        self.run_case('missing', 1, 'missingApprovedPackages')

    def test_solver_failure(self):
        record = self.run_case('solver', 1)
        self.assertEqual(record['aptSimulationExit'], 100)

    def test_manifest_drift(self):
        self.run_case('drift', 1)

    def test_foreign_architecture(self):
        record = self.run_case('foreign', 1, 'outsideApprovedList')
        self.assertEqual(record['outsideApprovedList'], ['libatomic1:i386'])

    def test_native_architecture(self):
        self.run_case('native', 0)

    def test_incomplete_evidence_rejects(self):
        self.run_case('evidence', 1, 'environmentReadErrors')

    def test_configuration_outside_scope(self):
        self.run_case('configure', 1, 'outsideApprovedList')

    def test_unreadable_fingerprint_is_recorded(self):
        spec = importlib.util.spec_from_file_location('preflight', SCRIPT)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        real = pathlib.Path.read_bytes

        def read(path):
            if str(path) == '/var/lib/dpkg/status':
                raise PermissionError('fixture-only')
            return real(path)

        with patch.object(pathlib.Path, 'read_bytes', read):
            evidence = module.environment_evidence()
        self.assertEqual(evidence['environmentReadErrors']['/var/lib/dpkg/status'], 'PermissionError')


if __name__ == '__main__':
    unittest.main()

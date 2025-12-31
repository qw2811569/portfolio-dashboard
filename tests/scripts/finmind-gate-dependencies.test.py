"""Offline subprocess checks: no network, credential loading or gate CLI."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / 'scripts/lib/finmind-gate-dependencies.py'


class DependenciesTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.state = self.root / 'state'
        self.state.mkdir()
        self.pin = self.root / 'pin'
        self.pin.mkdir()
        self.source = self.pin / 'entry.mjs'
        self.source.write_bytes(b'// approved source\n')
        self.config = {'version': 1, 'state': 'PROPOSED_NOT_ACTIVE', 'entries': [
            {'entry': 'P1:entry.mjs', 'sourcePath': str(self.source),
             'sourceSha256': hashlib.sha256(self.source.read_bytes()).hexdigest()}]}
        (self.state / 'config.json').write_text(json.dumps(self.config))
        (self.state / 'ledger.jsonl').write_bytes(b'{"type":"activate"}\n')
        (self.state / 'lock').touch()
        # Saved status is ACTIVE; source health must still independently fail.
        (self.root / 'status.json').write_text('{"state":"ACTIVE"}')

    def run_helper(self, *args):
        return subprocess.run(['python3', '-I', '-B', str(HELPER), '--state-dir',
                               str(self.state), *args], capture_output=True, text=True,
                               env={**os.environ, "HOME": str(self.root / "home")})

    def test_missing_pin_red_despite_active_status_and_state_unchanged(self):
        before = {p.name: p.read_bytes() for p in self.state.iterdir()}
        self.source.unlink()
        self.pin.rmdir()
        result = self.run_helper('--health', '--expect-count', '1')
        self.assertEqual(result.returncode, 1)
        self.assertFalse(json.loads(result.stdout)['ok'])
        self.assertEqual(json.loads((self.root / 'status.json').read_text())['state'], 'ACTIVE')
        self.assertEqual(before, {p.name: p.read_bytes() for p in self.state.iterdir()})

    def test_config_dependency_retained_without_any_process(self):
        result = self.run_helper('--candidate', str(self.pin))
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout.strip(), 'FINMIND_GATE_CONFIG_DEPENDENCY')
        self.assertEqual(self.run_helper('--candidate', str(self.root / 'unrelated')).returncode, 0)

    def test_sha_drift_red(self):
        self.source.write_bytes(b'// changed\n')
        result = self.run_helper('--health', '--expect-count', '1')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stdout)['entries'][0]['reason'], 'SHA_MISMATCH')

    def test_parent_and_alias_retained(self):
        alias = self.root / 'alias'
        alias.symlink_to(self.pin, target_is_directory=True)
        for candidate in (self.root, alias):
            self.assertEqual(self.run_helper('--candidate', str(candidate)).returncode, 1)

    def test_bad_config_and_missing_config_fail_closed(self):
        config = self.state / 'config.json'
        config.write_text('{')
        self.assertEqual(self.run_helper('--candidate', str(self.pin)).returncode, 2)
        config.unlink()
        self.assertEqual(self.run_helper('--candidate', str(self.pin)).returncode, 2)

    def test_non_object_json_fails_closed(self):
        for value in ([], None, 1, "registry"):
            (self.state / 'config.json').write_text(json.dumps(value))
            for args in (('--candidate', str(self.pin)), ('--health', '--expect-count', '1')):
                result = self.run_helper(*args)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(json.loads(result.stdout)['reason'], 'GATE_DEPENDENCIES_UNTRUSTED')
                self.assertEqual(result.stderr, '')

    def test_forbidden_source_not_read(self):
        self.config['entries'][0]['sourcePath'] = str(self.root / '.env.local')
        (self.state / 'config.json').write_text(json.dumps(self.config))
        self.assertEqual(self.run_helper('--health', '--expect-count', '1').returncode, 2)

    def test_healthy_source(self):
        result = self.run_helper('--health', '--expect-count', '1')
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout)['matched'], 1)


if __name__ == '__main__':
    unittest.main()

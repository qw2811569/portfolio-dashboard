#!/usr/bin/python3
"""External disk witnesses; source-copy fake provider, no native qualification claim."""
import argparse
import ast
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parent.parent


class DenyDiskGate(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='deny-disk-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.repo = self.base / 'repo with spaces'
        self.bin = self.base / 'bin'
        for name in ('bin', 'home', 'tmp', 'execution', 'denied', 'state'):
            (self.base / name).mkdir(mode=0o700)
        source = (SOURCE / 'scripts/launcher-deny-read.py').read_text()
        tree = ast.parse(source)
        names = next(ast.literal_eval(n.value) for n in tree.body
                     if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'SOURCES' for t in n.targets))
        for name in names:
            dest = self.repo / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SOURCE / name, dest)
        # Keep parse_args, prepare and run intact. Only external qualification,
        # host/profile discovery and the privileged executor use synthetic seams.
        # No real provider, sudo, namespace or credential discovery is reachable.
        replacements = {
            'state_root': "def state_root():\n    return Path(os.environ['FIXTURE_BASE']) / 'state'\n",
            'host_fingerprint': 'def host_fingerprint():\n    return {}\n',
            'verify_evidence': 'def verify_evidence(*args):\n    return {}\n',
            'profile_binding': '''def profile_binding(probe=True):
    cli = str(Path(os.environ['FIXTURE_BASE']) / 'bin/codex')
    if probe:
        subprocess.run([cli, '--version'], check=True)
    return {'cli': cli, 'native': cli, 'node': '/usr/bin/python3'}
''',
            'execute_plan': '''def execute_plan(plan, raw_brief, state, refs, provider_argv=None):
    return subprocess.run([plan['profile']['cli'], 'exec', raw_brief], check=False).returncode
''',
        }
        lines = source.splitlines(keepends=True)
        for node in reversed(tree.body):
            if isinstance(node, ast.FunctionDef) and node.name in replacements:
                lines[node.lineno - 1:node.end_lineno] = [replacements[node.name]]
        (self.repo / 'scripts/launcher-deny-read.py').write_text(''.join(lines))
        self.provider = self.base / 'provider-marker'
        self.probe = self.base / 'probe-marker'
        self.df = self.base / 'df-marker'
        self.write_bin('codex', '''#!/usr/bin/python3 -I
import os, sys
from pathlib import Path
base = Path(os.environ['FIXTURE_BASE'])
if sys.argv[1:] == ['--version']:
    (base / 'probe-marker').touch()
    sys.exit(0)
(base / 'provider-marker').write_text(repr(sys.argv[1:]))
sys.exit(37)
''')
        self.write_bin('df', '''#!/usr/bin/python3 -I
import os, sys
from pathlib import Path
base = Path(os.environ['FIXTURE_BASE'])
with (base / 'df-marker').open('a') as out:
    out.write(repr(sys.argv[1:]) + '\\n')
mode = os.environ.get('DF_MODE', 'high')
if mode == 'fail': sys.exit(7)
print('Filesystem 1024-blocks Used Available Capacity Mounted on')
print('/dev/fake 200000000 1 ' + ('1048576' if mode == 'low' else '104857600') + ' 1% /')
''')
        self.brief = self.base / 'brief.md'
        self.brief.write_text('<!-- JCV_DENY_READ_REQUIRED:v1 -->\nSynthetic disk witness.\n')
        import hashlib
        manifest = {'schemaVersion': 1, 'provider': 'codex', 'mode': 'linux-local-deny-directories',
                    'executionRoot': str(self.base / 'execution'),
                    'brief': {'path': str(self.brief), 'sha256': hashlib.sha256(self.brief.read_bytes()).hexdigest()},
                    'denyRead': [{'path': str(self.base / 'denied'), 'knownAliases': []}]}
        self.manifest = self.base / 'manifest.json'
        self.manifest.write_text(json.dumps(manifest))
        self.env = dict(PATH=f'{self.bin}:/usr/bin:/bin', HOME=str(self.base / 'home'),
                        TMPDIR=str(self.base / 'tmp'), FIXTURE_BASE=str(self.base), GC_MIN_GB='10')

    def write_bin(self, name, source):
        path = self.bin / name
        path.write_text(source)
        path.chmod(0o700)

    def launch(self, mode, route='shell', extra=None):
        for path in (self.provider, self.probe, self.df):
            path.unlink(missing_ok=True)
        args = ['--local', '--manifest', str(self.manifest), str(self.brief)]
        command = (['/bin/bash', str(self.repo / 'scripts/launch-codex.sh')] if route == 'shell'
                   else ['/usr/bin/python3', '-I', str(self.repo / 'scripts/launcher-deny-read.py'), route])
        proc = subprocess.run([*command, *args], cwd=self.base / 'execution',
                              env={**self.env, 'DF_MODE': mode, **(extra or {})}, input='',
                              capture_output=True, text=True, timeout=15)
        print(json.dumps({'route': route, 'disk': mode, 'exitCode': proc.returncode,
                          'providerStarted': self.provider.exists(), 'probeStarted': self.probe.exists(),
                          'dfCalled': self.df.exists(), 'stderr': proc.stderr}), flush=True)
        return proc

    def test_low_disk(self):
        for route in ('shell', 'run'):
            with self.subTest(route=route):
                proc = self.launch('low', route)
                self.assertNotEqual(proc.returncode, 0)
                self.assertFalse(self.provider.exists(), 'low disk reached fake provider')
                self.assertFalse(self.probe.exists(), 'low disk reached provider version probe')
                self.assertIn('available 1.000000 GiB < required 10.000000 GiB', proc.stderr)

    def test_high_disk(self):
        for route in ('shell', 'run'):
            with self.subTest(route=route):
                proc = self.launch('high', route)
                self.assertEqual(proc.returncode, 37, proc.stderr)
                self.assertTrue(self.provider.exists())
                self.assertTrue(self.probe.exists())
                self.assertTrue(self.df.exists())

    def test_df_failure(self):
        proc = self.launch('fail')
        self.assertNotEqual(proc.returncode, 0)
        self.assertFalse(self.provider.exists())
        self.assertFalse(self.probe.exists())
        self.assertIn('launch-preflight: df failed', proc.stderr)

    def test_preflight_has_no_provider(self):
        proc = self.launch('low', 'preflight')
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertFalse(self.provider.exists())
        self.assertFalse(self.probe.exists())
        self.assertFalse(self.df.exists())

    def test_unsupported_provider_rejected_before_df(self):
        shutil.copyfile(SOURCE / 'scripts/launch-claude.sh', self.repo / 'scripts/launch-claude.sh')
        proc = subprocess.run(['/bin/bash', str(self.repo / 'scripts/launch-claude.sh'),
                               '--local', '--manifest', str(self.manifest), str(self.brief)],
                              env={**self.env, 'DF_MODE': 'low'}, input='', text=True,
                              capture_output=True, timeout=15)
        self.assertEqual(proc.returncode, 2, proc.stderr)
        self.assertIn('DENY_UNSUPPORTED_MODE', proc.stderr)
        self.assertFalse(self.df.exists())
        self.assertFalse(self.provider.exists())

    def test_source_binding_still_rejects_drift(self):
        spec = importlib.util.spec_from_file_location('deny_disk_core', SOURCE / 'scripts/launcher-deny-read.py')
        core = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(core)
        core.ROOT = self.repo
        sources = core.source_binding()
        profiles = self.base / 'state/profiles'
        profiles.mkdir()
        for name, value in {
            'current': {'tierS': 's', 'tierP': 'p'},
            's': {'id': 's', 'level': 'NATIVE_SYNTHETIC', 'status': 'PASS', 'sources': sources, 'host': {}},
            'p': {'id': 'p', 'tierS': 's', 'level': 'REAL_PROVIDER_SYNTHETIC', 'status': 'PASS',
                  'sources': sources, 'host': {}, 'profile': {}},
        }.items():
            (profiles / (name + '.json')).write_text(json.dumps(value))
        self.assertEqual(core.verify_evidence(self.base / 'state', sources, {}, {}), {'tierS': 's', 'tierP': 'p'})
        with (self.repo / 'scripts/launch-preflight.sh').open('a') as stream:
            stream.write('\n# synthetic source drift\n')
        with self.assertRaises(core.DenyError) as caught:
            core.verify_evidence(self.base / 'state', core.source_binding(), {}, {})
        self.assertEqual(caught.exception.detector, 'DENY_EVIDENCE_DRIFT')
        self.assertEqual(caught.exception.code, 3)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument('--source-root', type=Path, default=SOURCE)
    args, remaining = parser.parse_known_args()
    SOURCE = args.source_root.resolve()
    unittest.main(argv=[sys.argv[0], *remaining], verbosity=2)

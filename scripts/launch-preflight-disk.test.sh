#!/usr/bin/env bash
# External process witnesses only; isolated HOME/repo/providers, no credentials/network.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
python3 - "$ROOT_DIR" <<'PY'
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SOURCE = Path(sys.argv[1])

class DiskGate(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='launch-disk-gate.')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.repo = self.base / 'repo with spaces'
        self.bin = self.base / 'bin'
        self.bin.mkdir()
        for name in ['home', 'tmp', 'cwd', 'output', 'cache', 'execution', 'workspace']:
            (self.base / name).mkdir()
        names = ['launch-codex.sh', 'launch-claude.sh', 'launch-gemini.sh',
                 'launch-gemini-research-scout.sh', 'launch-claude-vm.sh',
                 'launch-qwen.sh', 'launch-preflight.sh', 'gemini-common.sh',
                 'ai-git-identity.sh', 'redact-secrets-stream.sh', 'bridge-remote-dispatch.sh',
                 'lib/codex-cloud-dispatch.sh', 'lib/compose-agent-brief.sh',
                 'lib/launcher-deny-intent.sh',
                 'lib/resolve-bridge-url.sh', 'lib/model-handoff-identity.sh',
                 'lib/agent-data-integrity-preamble.md']
        for name in names:
            dest = self.repo / 'scripts' / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(SOURCE / 'scripts' / name, dest)
        (self.repo / 'scripts/ai-status.sh').write_text('exit 0\n')
        key = self.repo / '.tmp/secrets/GEMINI_API_KEY.txt'
        key.parent.mkdir(parents=True)
        key.write_text('synthetic-test-key\n')
        self.brief = self.base / 'brief.md'
        self.brief.write_text('DISK_GATE_BRIEF\n')
        self.ssh_key = self.base / 'synthetic-key'
        self.ssh_key.touch()
        provider = '''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
with open(os.environ['WITNESS'], 'a') as out:
    out.write(json.dumps([Path(sys.argv[0]).name] + sys.argv[1:]) + '\\n')
name = Path(sys.argv[0]).name
if name in ('codex', 'claude', 'qwen', 'ssh'):
    sys.stdin.read()
if name == 'codex' and sys.argv[1:3] == ['cloud', 'exec']:
    print('task_e_' + 'a' * 32)
elif name == 'curl':
    print('{"done":true,"exitCode":0}')
'''
        provider = provider.replace("os.environ['WITNESS']", repr(str(self.base / 'calls')))
        (self.bin / 'node').symlink_to(shutil.which('node'))
        for name in ['codex', 'claude', 'gemini', 'qwen', 'ssh', 'curl', 'ollama']:
            self.write_bin(name, provider)
        self.write_bin('df', '''#!/usr/bin/env python3
import json, os, sys
with open(os.environ['DF_WITNESS'], 'a') as out:
    out.write(json.dumps(sys.argv[1:]) + '\\n')
mode = os.environ.get('DF_MODE', 'high')
if mode == 'fail': sys.exit(7)
if mode == 'empty': sys.exit(0)
if mode == 'malformed': print('header\\nbad output'); sys.exit(0)
if mode == 'extra': print('header\\n/dev/test 200000000 1 104857600 1% /\\nextra'); sys.exit(0)
low = mode == 'low' or sys.argv[-1] == os.environ.get('LOW_PATH')
print('Filesystem 1024-blocks Used Available Capacity Mounted on')
print('/dev/test 200000000 1 ' + ('1048575' if low else os.environ.get('DF_KIB', '104857600')) + ' 1% /')
''')
        self.env = dict(PATH=f'{self.bin}:/usr/bin:/bin', HOME=str(self.base / 'home'),
                        TMPDIR=str(self.base / 'tmp'), WITNESS=str(self.base / 'calls'),
                        DF_WITNESS=str(self.base / 'df-calls'),
                        AGENT_BRIDGE_REMOTE_DEFAULT='0',
                        AGENT_BRIDGE_REMOTE_URL='https://example.test/agent-bridge',
                        AGENT_BRIDGE_REMOTE_TOKEN='synthetic-test-value',
                        GEMINI_API_KEY='synthetic-test-value', GCE_SSH_KEY=str(self.ssh_key),
                        CODEX_LAST_MESSAGE=str(self.base / 'output/new/final.md'),
                        CODEX_CLOUD_LEDGER=str(self.base / 'output/ledger.jsonl'))

    def write_bin(self, name, source):
        p = self.bin / name
        p.write_text(source)
        p.chmod(0o755)

    def run_launch(self, script, args=(), extra=None, stdin=''):
        for path in ['calls', 'df-calls']:
            (self.base / path).unlink(missing_ok=True)
        proc = subprocess.run(['/bin/bash', str(self.repo / 'scripts' / script), *map(str, args)],
                              cwd=self.base / 'cwd', env={**self.env, **(extra or {})},
                              input=stdin, text=True, capture_output=True, timeout=15)
        p = self.base / 'calls'
        calls = [json.loads(line) for line in p.read_text().splitlines()] if p.exists() else []
        return proc, calls

    def assert_blocked(self, result, message):
        proc, calls = result
        self.assertNotEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertEqual(calls, [], calls)
        self.assertIn(message, proc.stderr)

    def routes(self):
        return [
            ('launch-codex.sh', ['--local', self.brief], 'codex', 'exec'),
            ('launch-codex.sh', ['--local', 'inline prompt'], 'codex', 'exec'),
            ('launch-codex.sh', ['--local'], 'codex', 'exec'),
            ('launch-claude.sh', ['--local', self.brief], 'claude', '--print'),
            ('launch-claude.sh', ['--local', 'inline prompt'], 'claude', '--print'),
            ('launch-claude.sh', ['--local'], 'claude', '--print'),
            ('launch-gemini.sh', ['--local', self.brief], 'gemini', '--approval-mode'),
            ('launch-gemini-research-scout.sh', ['scout prompt'], 'gemini', '-m'),
            # Historical Qwen code is covered with a stub; no model is dispatched.
            ('launch-qwen.sh', ['--local', self.brief], 'qwen', '-m'),
            ('launch-codex.sh', ['--cloud', 'exec', '--env', 'environment123', '--branch', 'main', self.brief], 'codex', 'cloud'),
            ('lib/codex-cloud-dispatch.sh', ['exec', '--env', 'environment123', '--branch', 'main', self.brief], 'codex', 'cloud'),
            ('launch-codex.sh', ['--remote-vm', self.brief], 'curl', '-fsS'),
            ('launch-gemini.sh', ['--remote-vm', self.brief], 'curl', '-fsS'),
            ('launch-qwen.sh', ['--remote-vm', self.brief], 'curl', '-fsS'),
            ('launch-claude.sh', ['--remote-vm', self.brief], 'ssh', '-i'),
            ('launch-claude-vm.sh', [self.brief], 'ssh', '-i'),
            ('bridge-remote-dispatch.sh', ['--agent', 'codex', '--no-wait', self.brief], 'curl', '-fsS'),
        ]

    def test_all_routes_low_high_and_df_failure(self):
        for script, args, provider, first_arg in self.routes():
            with self.subTest(script=script, args=args):
                self.assert_blocked(self.run_launch(script, args, {'GC_FAKE_AVAIL_GB': '1'}), 'available 1.000000 GiB < required 10.000000 GiB')
                self.assert_blocked(self.run_launch(script, args, {'DF_MODE': 'fail'}), 'df failed')
                proc, calls = self.run_launch(script, args, stdin='DISK_GATE_STDIN\n')
                self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
                self.assertTrue(calls, proc.stderr)
                self.assertEqual(calls[-1][:2], [provider, first_arg])

    def test_each_filesystem_is_checked(self):
        extra = dict(CODEX_HOME=str(self.base / 'cache'),
                     MODEL_HANDOFF_EXECUTION_ROOT=str(self.base / 'execution'),
                     MODEL_HANDOFF_WORKSPACE_ROOT=str(self.base / 'workspace'))
        for path in [self.repo, self.base / 'cwd', self.base / 'tmp', self.base / 'home',
                     self.base / 'output', self.base / 'cache', self.base / 'execution', self.base / 'workspace']:
            with self.subTest(path=path):
                self.assert_blocked(self.run_launch('launch-codex.sh', ['--local', self.brief],
                                                   {**extra, 'LOW_PATH': str(path)}), 'low disk')
        # Verify actual df argv uses -Pk and the output's existing ancestor.
        proc, calls = self.run_launch('launch-codex.sh', ['--local', self.brief])
        self.assertEqual(proc.returncode, 0, proc.stderr)
        probes = [json.loads(line) for line in (self.base / 'df-calls').read_text().splitlines()]
        self.assertIn(['-Pk', str(self.base / 'output')], probes)

    def test_df_parser_and_fake_cannot_raise_capacity(self):
        for mode in ['empty', 'malformed', 'extra']:
            self.assert_blocked(self.run_launch('launch-codex.sh', ['--local', self.brief], {'DF_MODE': mode}), 'invalid df')
        self.assert_blocked(self.run_launch('launch-codex.sh', ['--local', self.brief],
                                           {'DF_MODE': 'low', 'GC_FAKE_AVAIL_GB': '999999'}), 'low disk')
        for kib, blocked in [('10485759', True), ('10485760', False), ('10485761', False)]:
            result = self.run_launch('launch-codex.sh', ['--local', self.brief], {'DF_KIB': kib})
            if blocked:
                self.assert_blocked(result, 'low disk')
            else:
                self.assertEqual(result[0].returncode, 0, result[0].stderr)
                self.assertTrue(result[1])

    def test_numeric_settings_and_dangling_symlink_fail_closed(self):
        for value in ['', '-1', 'NaN', '1e3', '1+2', '9999999', '$(touch nope)']:
            self.assert_blocked(self.run_launch('launch-codex.sh', ['--local', self.brief], {'GC_MIN_GB': value}), 'GC_MIN_GB')
        proc, calls = self.run_launch('launch-codex.sh', ['--local', self.brief],
                                      {'GC_MIN_GB': '0.5', 'GC_FAKE_AVAIL_GB': '0.5'})
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertTrue(calls)
        link = self.base / 'broken'
        link.symlink_to(self.base / 'missing')
        self.assert_blocked(self.run_launch('launch-codex.sh', ['--local', self.brief],
                                           {'CODEX_LAST_MESSAGE': str(link / 'final.md')}), 'dangling symlink')

    def test_lowered_threshold_warning_numeric_and_once_per_dispatch_chain(self):
        marker = 'launch-preflight WARNING lowered-disk-threshold:'
        for minimum in ['10', '10.0', '010', '10.000000', '11']:
            proc, calls = self.run_launch('launch-codex.sh', ['--local', self.brief], {'GC_MIN_GB': minimum})
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertNotIn(marker, proc.stderr)
        # Each fresh launcher must warn, despite repeated require_disk calls.
        for script, args, provider, first_arg in self.routes():
            with self.subTest(script=script, args=args):
                proc, calls = self.run_launch(script, args, {'GC_MIN_GB': '9.999999',
                                                           '_launch_preflight_warning_pid': '-1'}, stdin='brief\n')
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(proc.stderr.count(marker), 1, proc.stderr)
                self.assertNotIn(marker, proc.stdout)
                self.assertTrue(calls)
        proc, calls = self.run_launch('launch-codex.sh', ['--local', self.brief],
                                     {'GC_MIN_GB': '0.5', 'GC_FAKE_AVAIL_GB': '0.1'})
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(calls, [])
        self.assertEqual(proc.stderr.count(marker), 1, proc.stderr)
        self.assertIn('low disk', proc.stderr)

    def test_lowering_after_initial_admission_warns_at_recheck(self):
        preflight = self.repo / 'scripts/launch-preflight.sh'
        program = 'source "$1"; launch_preflight_dispatch_disk "$2"; GC_MIN_GB=9.999999; launch_preflight_dispatch_disk "$2"; launch_preflight_dispatch_disk "$2"'
        proc = subprocess.run(['/bin/bash', '-c', program, 'recheck', str(preflight), str(self.repo)],
                              cwd=self.base / 'cwd', env=self.env, text=True,
                              capture_output=True, timeout=15)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stderr.count('launch-preflight WARNING lowered-disk-threshold:'), 1, proc.stderr)

    def test_identity_and_interactive_reject_before_provider(self):
        for script, args in [('launch-codex.sh', ['--local', self.brief]),
                             ('launch-claude.sh', ['--local', self.brief]),
                             ('launch-claude.sh', ['--local', '--interactive', self.brief])]:
            self.assert_blocked(self.run_launch(script, args, {'GC_FAKE_AVAIL_GB': '1',
                                                              'MODEL_HANDOFF_IDENTITY_FD': '3'}), 'low disk')

    def test_mutation_removing_comparison_turns_low_case_red(self):
        p = self.repo / 'scripts/launch-preflight.sh'
        source = p.read_text()
        needle = 'exit !(gb >= min)'
        self.assertEqual(source.count(needle), 1)
        p.write_text(source.replace(needle, 'exit 0'))
        result = self.run_launch('launch-codex.sh', ['--local', self.brief], {'GC_FAKE_AVAIL_GB': '1'})
        with self.assertRaises(AssertionError):
            self.assert_blocked(result, 'low disk')
        self.assertEqual(result[0].returncode, 0, result[0].stderr)
        self.assertEqual(result[1][0][:2], ['codex', 'exec'])
        print('MUTATION KILLED: comparison removed -> low-space oracle RED; external codex exec argv witnessed')

unittest.main(argv=[sys.argv[0]], verbosity=2)
PY

# Deny routing and direct Python run use source-copy fake providers only.
/usr/bin/python3 -I "$ROOT_DIR/scripts/test-launcher-deny-disk.py"

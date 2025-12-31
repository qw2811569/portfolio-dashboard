import importlib.util
import json
import os
import stat
import tempfile
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest import mock
import urllib.error
ROOT = Path(__file__).resolve().parent
SOURCES = ROOT
sys.path.insert(0, str(SOURCES))

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module
driver = load('driver', ROOT / 'root-proof-driver.py')
probe = load('probe', ROOT / 'root-proof-probe.py')

class RootReceiptTests(unittest.TestCase):

    def test_missing_or_unsafe_lease_refuses_before_fixture_mutation(self):
        replies = {'instance/name': 'jcv-code-dev', 'instance/id': '8145180930410995598',
                   'project/project-id': 'serious-courage-498515-g0',
                   'instance/zone': 'projects/469114804781/zones/asia-east1-b'}
        opener = mock.Mock()
        def open_metadata(request, timeout):
            suffix = request.full_url.split('/computeMetadata/v1/')[1]
            response = mock.MagicMock()
            response.__enter__.return_value.read.return_value = replies[suffix].encode()
            return response
        opener.open.side_effect = open_metadata
        for state in [FileNotFoundError('NONSECRET missing slot'),
                      SimpleNamespace(st_mode=stat.S_IFREG | 0o644, st_uid=1000, st_dev=1, st_ino=2),
                      SimpleNamespace(st_mode=stat.S_IFREG | 0o620, st_uid=0, st_dev=1, st_ino=2),
                      SimpleNamespace(st_mode=stat.S_IFREG | 0o666, st_uid=0, st_dev=1, st_ino=2),
                      SimpleNamespace(st_mode=stat.S_IFLNK | 0o644, st_uid=0, st_dev=1, st_ino=2)]:
            with self.subTest(state=state), \
                 mock.patch.object(driver.os, 'geteuid', return_value=0), \
                 mock.patch.object(driver.os, 'uname', return_value=SimpleNamespace(nodename='jcv-code-dev.internal')), \
                 mock.patch.object(driver.os, 'statvfs', return_value=SimpleNamespace(f_bavail=100*1024**3, f_frsize=1)), \
                 mock.patch.object(driver.urllib.request, 'build_opener', return_value=opener), \
                 mock.patch.object(driver.Path, 'lstat', side_effect=state if isinstance(state, Exception) else None,
                                   return_value=state), \
                 mock.patch.object(driver, 'assert_root_tree') as verify_bundle, \
                 mock.patch.object(driver.Path, 'mkdir') as mkdir, \
                 mock.patch.object(driver.socket, 'socket') as socket:
                expected = FileNotFoundError if isinstance(state, Exception) else ValueError
                message = 'NONSECRET missing slot' if isinstance(state, Exception) else 'existing root-protected lease'
                with self.assertRaisesRegex(expected, message):
                    driver.main(SimpleNamespace(bundle=Path('/NONSECRET/missing-bundle'),
                                                output=Path('/NONSECRET/output')))
                verify_bundle.assert_not_called()
                mkdir.assert_not_called()
                socket.assert_not_called()

    def test_failed_cleanup_revokes_success_and_continues_next_stage(self):
        report = {'passed': True}

        def fail():
            raise OSError('controlled teardown fault')
        self.assertIsNone(driver.cleanup_step(report, 'factory-remove', fail))
        self.assertFalse(report['passed'])
        self.assertTrue(report['cleanupBlocked'])
        reached = []
        driver.cleanup_step(report, 'marker-remove', lambda: reached.append(True))
        self.assertEqual(reached, [True])
        self.assertEqual(report['cleanupErrors'], [{'stage': 'factory-remove', 'error': 'OSError'}])

    def test_missing_or_timed_out_runtime_is_a_failed_observation(self):
        for error, code in [(FileNotFoundError('NONSECRET missing awk'), 127),
                            (probe.subprocess.TimeoutExpired('awk', 15), 124)]:
            with self.subTest(error=type(error).__name__), \
                 mock.patch.object(probe.subprocess, 'run', side_effect=error):
                row = probe.version(['/usr/bin/awk', 'BEGIN { print "ci-awk-ready" }'])
                self.assertEqual(row, {'exitCode': code, 'output': type(error).__name__})

    def test_alternatives_class_reports_missing_and_broken_usr_aliases(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp);usr = root/'usr';base = usr/'bin';base.mkdir(parents=True)
            alternatives = root/'alternatives';alternatives.mkdir()
            self.assertFalse(probe.alternatives_runtime((str(base),),str(alternatives),str(usr))['passed'])
            for name in ['awk','which']:
                target = base/(name+'-real');target.write_text('fixture');target.chmod(0o755)
                (alternatives/name).symlink_to(target)
                (base/name).symlink_to(alternatives/name)
            (base/'ordinary').symlink_to(base/'awk-real')
            (base/'outside').symlink_to(alternatives/'outside')
            (alternatives/'outside').symlink_to(root/'absent-opt-command')
            def observe():return probe.alternatives_runtime((str(base),),str(alternatives),str(usr))
            row = observe();self.assertTrue(row['passed']);self.assertEqual(row['required'],[str(base/'awk'),str(base/'which')])
            self.assertEqual(row['outsideUsr'],[str(base/'outside')])
            (base/'awk-real').chmod(0o644)
            row=observe();self.assertFalse(row['passed']);self.assertEqual(row['broken'],[str(base/'awk')])
            (base/'awk-real').chmod(0o755)
            (base/'awk-real').unlink();(base/'awk-real').mkdir();(base/'awk-real').chmod(0o755)
            row=observe();self.assertFalse(row['passed']);self.assertEqual(row['broken'],[str(base/'awk')])
            (base/'awk-real').rmdir();(base/'awk-real').write_text('fixture');(base/'awk-real').chmod(0o755)
            sbin=usr/'sbin';sbin.mkdir();(alternatives/'pager').symlink_to(usr/'absent-pager');(sbin/'pager').symlink_to(alternatives/'pager')
            row=probe.alternatives_runtime((str(base),str(sbin)),str(alternatives),str(usr));self.assertFalse(row['passed']);self.assertEqual(row['broken'],[str(sbin/'pager')])
            (sbin/'pager').unlink()
            self.assertEqual(probe.alternatives_runtime.__defaults__,(('/usr/bin','/usr/sbin'),'/etc/alternatives','/usr'))
            with mock.patch.object(probe.Path,'resolve',side_effect=RuntimeError('NONSECRET broken resolution')):
                row=observe();self.assertFalse(row['passed']);self.assertEqual(row['broken'],sorted([str(base/'awk'),str(base/'outside'),str(base/'which')]))
            (alternatives/'which').unlink()
            row=observe();self.assertFalse(row['passed']);self.assertEqual(row['broken'],[str(base/'which')])
            (alternatives/'which').symlink_to(base/'absent-command')
            row=observe();self.assertFalse(row['passed']);self.assertEqual(row['broken'],[str(base/'which')])

    def test_probe_completes_success_case_with_explicit_403(self):
        probe.OPTIONS = {'homeMarker': '/home/NONSECRET', 'hostSocket': '/run/NONSECRET.sock', 'hostPort': 1, 'hold': 0}
        approved = {'/runner/bin/Runner.Worker.dll', '/tools/node/bin/node', '/policy/task.json', '/bundle/ci-task.py'}
        reply = mock.MagicMock()
        reply.__enter__.return_value.status = 200
        opener = mock.Mock()
        opener.open.side_effect = urllib.error.URLError(OSError('Tunnel connection failed: 403 Forbidden'))

        def version(command):
            return {'exitCode': 0, 'output': {'/tools/node/bin/node': 'v24.13.1', '/runner/bin/Runner.Listener': '2.338.0', '/usr/bin/awk': awk_output, '/usr/bin/which': which_output}.get(command[0], 'fixture')}
        for awk_output, which_output, alternatives_passed, expected in [('ci-awk-ready', '/usr/bin/git', True, 0),
                ('incorrect awk output', '/usr/bin/git', True, 1), ('ci-awk-ready', 'incorrect git path', True, 1),
                ('ci-awk-ready', '/usr/bin/git', False, 1)]:
            with mock.patch.object(probe, 'readable', side_effect=lambda p: p in approved), mock.patch.object(probe, 'writable', return_value=False), mock.patch.object(probe, 'connected', return_value=False), mock.patch.object(probe, 'version', side_effect=version), mock.patch.object(probe, 'alternatives_runtime', return_value={'passed':alternatives_passed}), mock.patch.object(probe.os, 'getuid', return_value=900), mock.patch.dict(probe.os.environ, {'HOME': '/work/home', 'https_proxy': 'http://127.0.0.1:3128'}, clear=True), mock.patch.object(probe.Path, 'exists', return_value=False), mock.patch.object(probe.Path, 'is_file', return_value=True), mock.patch.object(probe.os, 'statvfs', return_value=SimpleNamespace(f_blocks=16 * 1024 ** 3, f_frsize=1)), mock.patch.object(probe.urllib.request, 'urlopen', return_value=reply), mock.patch.object(probe.urllib.request, 'build_opener', return_value=opener), mock.patch.object(probe.subprocess, 'Popen', return_value=SimpleNamespace(pid=999)), mock.patch.object(probe.time, 'sleep'), mock.patch('builtins.print') as printed:
                self.assertEqual(probe.main(), expected)
                start = json.loads(printed.call_args_list[0].args[0])
            self.assertEqual(all(start['checks'].values()), expected == 0)
            self.assertEqual(start['checks']['awkRuntime'], awk_output == 'ci-awk-ready')
            self.assertEqual(start['checks']['whichRuntime'], which_output == '/usr/bin/git')
            self.assertEqual(start['checks']['alternativesRuntime'],alternatives_passed)
            self.assertTrue(start['checks']['publicHttpsProxy'])
if __name__ == '__main__':
    unittest.main()

"""External-process witnesses, not assertions about implementation strings."""
import json
import importlib.util
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace

SCRIPT = Path(__file__).with_name('with-heavy-slot.py')
spec = importlib.util.spec_from_file_location('heavy_slot', SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
# Runs the unmodified wrapper with an audit hook that records any subprocess.Popen, so a command
# that is started and killed before its body runs is still observed.
# Exits 33 when someone else holds the slot lock, 0 when it could take it.
LOCK_PROBE = '''import fcntl, os, sys
fd = os.open(sys.argv[1], os.O_RDONLY)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    raise SystemExit(33)
'''
SPAWN_OBSERVER = '''import importlib.util, sys
from pathlib import Path
marker = sys.argv.pop(1)
sys.argv = sys.argv[1:]
spec = importlib.util.spec_from_file_location('heavy_slot_observed', sys.argv[0])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
sys.addaudithook(lambda event, _args: event == 'subprocess.Popen' and Path(marker).touch())
raise SystemExit(m.main())
'''

BOOT = Path('/proc/sys/kernel/random/boot_id').read_text().strip()


def admission(lock, boot=BOOT, admit=True, reason='admitted', identity=None):
    info = os.stat(lock)
    return {'schemaVersion': 1, 'bootId': boot, 'lockIdentity': identity or [info.st_dev, info.st_ino],
            'admit': admit, 'reason': reason, 'revision': 1}


class SlotTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.lock = self.root / 'slot.lock'
        self.lock.touch()
        # The persistent fence fixture: a published admission for this boot and inode.
        self.state_dir = self.root / 'heavy'
        self.private = self.state_dir / 'private'
        self.private.mkdir(parents=True)
        self.private.chmod(0o700)
        self.state_dir.chmod(0o755)
        self.publish(admission(self.lock))

    def publish(self, value):
        path = self.state_dir / 'admission.json'
        path.write_text(json.dumps(value))
        path.chmod(0o644)

    def launch(self, source, code, *options, spawn_marker=None):
        prefix = [sys.executable, str(SCRIPT)]
        if spawn_marker:
            prefix = [sys.executable, '-c', SPAWN_OBSERVER, str(spawn_marker), str(SCRIPT)]
        p = subprocess.Popen([*prefix, '--source', source,
                              '--lock', str(self.lock), '--state-dir', str(self.state_dir), *options, '--',
                              sys.executable, '-c', code],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: self.cleanup(p))
        return p

    @staticmethod
    def cleanup(p):
        if p.poll() is None:
            p.terminate()
            try:
                p.communicate(timeout=8)
            except subprocess.TimeoutExpired:
                p.kill()
                p.communicate()

    def wait_event(self, p, event, timeout=5):
        # Signal handlers are installed before the wrapper emits 'waiting'; waiting for the
        # event (instead of a fixed sleep) removes the race under load. Raw fd reads: a
        # buffered readline can pull the event into Python's buffer where select can't see it.
        import select
        fd, seen = p.stderr.fileno(), b''
        until = time.monotonic() + timeout
        while not any(json.loads(line).get('event') == event
                      for line in seen.split(b'\n')[:-1] if line.strip()):
            left = until - time.monotonic()
            if left <= 0 or not select.select([fd], [], [], left)[0]:
                self.fail(f'{event} event not emitted within {timeout}s')
            chunk = os.read(fd, 4096)
            if not chunk:
                self.fail(f'stderr closed before {event} event')
            seen += chunk
        return seen.decode(errors='replace')

    @staticmethod
    def sightings(token, duration):
        """PIDs whose argv carries `token`, polled for `duration` seconds (Linux /proc)."""
        found, until = set(), time.monotonic() + duration
        while True:
            for entry in Path('/proc').iterdir():
                if entry.name.isdigit():
                    try:
                        if token.encode() in (entry / 'cmdline').read_bytes():
                            found.add(int(entry.name))
                    except OSError:
                        pass
            if time.monotonic() >= until:
                return sorted(found)
            time.sleep(.05)

    def wait_file(self, p):
        until = time.monotonic() + 5
        while not p.exists() and time.monotonic() < until:
            time.sleep(0.02)
        self.assertTrue(p.exists())

    def test_invalid_intent_returns_bounded_and_releases_lease(self):
        import fcntl
        intent = self.private / 'slot.intent.json'
        body = b'{"unit":"jcv-heavy-task-task-0001-abc.service","unknown":true}'
        intent.write_bytes(body)
        intent.chmod(0o666)  # Unknown/unprotected intent; never touch real root files.
        code = f"""import importlib.util, types, unittest.mock as mock
spec=importlib.util.spec_from_file_location('slot', {str(SCRIPT)!r})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
a=types.SimpleNamespace(source='agent',lock={str(self.lock)!r},state_dir={str(self.state_dir)!r},wait=1,timeout=1,unit=None,command=['/usr/bin/true'])
with mock.patch.object(m.os,'geteuid',return_value=0):
    raise SystemExit(m.run(a))
"""
        child = subprocess.Popen([sys.executable, '-c', code], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(lambda: self.cleanup(child))
        child.communicate(timeout=4)
        self.assertEqual(child.returncode, 2)
        self.assertEqual(intent.read_bytes(), body)
        with self.lock.open('rb') as peer:
            fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_blocked_cleanup_fences_new_command(self):
        fence = self.private / 'slot.cleanup.json'
        fence.write_text('{"task":"unknown-allocation"}')
        marker = self.root / 'unreviewed-writer'
        process = self.launch('ci', f"from pathlib import Path; Path({str(marker)!r}).touch()")
        _, error = process.communicate(timeout=5)
        self.assertEqual(process.returncode, 2)
        self.assertFalse(marker.exists())
        self.assertIn('cleanup-fenced', error)
        self.assertTrue(fence.exists())

    def test_integrated_intent_refuses_ordinary_work_and_preserves_identity(self):
        intent = self.private / 'slot.intent.json'
        body = json.dumps({'unit': 'jcv-heavy-task-ci-proof00.service', 'cleanupTask': 'ci-proof00'})
        intent.write_text(body)
        intent.chmod(0o600)
        marker = self.root / 'must-not-start'
        process = self.launch('agent', f"from pathlib import Path; Path({str(marker)!r}).touch()")
        process.communicate(timeout=5)
        self.assertEqual(process.returncode, 2)
        self.assertFalse(marker.exists())
        self.assertEqual(intent.read_text(), body)

    def test_ci_and_agent_serialize_both_orders(self):
        for first, second in [('ci', 'agent'), ('agent', 'ci')]:
            marker = self.root / first
            a = self.launch(first, f"from pathlib import Path; import time; Path({str(marker)!r}).touch(); time.sleep(.35)")
            self.wait_file(marker)
            b = self.launch(second, 'pass')
            _, ae = a.communicate(timeout=8)
            _, be = b.communicate(timeout=8)
            events_a = [json.loads(x) for x in ae.splitlines()]
            events_b = [json.loads(x) for x in be.splitlines()]
            release = next(x['monotonic'] for x in events_a if x['event'] == 'released')
            acquire = next(x['monotonic'] for x in events_b if x['event'] == 'acquired')
            self.assertGreaterEqual(acquire, release)
            self.assertEqual((a.returncode, b.returncode), (0, 0))

    def test_external_waiter_cannot_enter_finalizer_window(self):
        # Real processes and a filesystem rendezvous hold the finalizer open.
        # Restoring the old release-before-cleanup ordering makes the waiter
        # start before teardown and fail, even when the workload already exited.
        ready = self.root / 'cleanup-started'
        release = self.root / 'finish-cleanup'
        gone = self.root / 'allocation-gone'
        witness = self.root / 'ordinary-witness'
        code = '''import importlib.util,sys,time
from pathlib import Path
from types import SimpleNamespace
source,lock,state,ready,release,gone=sys.argv[1:]
spec=importlib.util.spec_from_file_location('controller',source)
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
def finalize(fd,code):
    Path(ready).touch()
    until=time.monotonic()+8
    while not Path(release).exists():
        if time.monotonic()>until:raise RuntimeError('observer deadline')
        time.sleep(.01)
    Path(gone).touch()
args=SimpleNamespace(source='ci',lock=lock,state_dir=state,wait=5,timeout=5,unit=None,
    command=[sys.executable,'-c','pass'])
raise SystemExit(m.run(args,finalize=finalize))
'''
        holder = subprocess.Popen([sys.executable, '-c', code, str(SCRIPT), str(self.lock), str(self.state_dir),
            str(ready), str(release), str(gone)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(lambda: self.cleanup(holder))
        self.wait_file(ready)
        # The kernel lock itself must still be held inside the finalizer. Probe before any
        # contender exists: a waiter that starts late can miss an early unlock below.
        probe = subprocess.run([sys.executable, '-c', LOCK_PROBE, str(self.lock)], timeout=10)
        self.assertEqual(probe.returncode, 33, 'finalizer lost kernel lock')
        waiter = self.launch('agent',
            f"from pathlib import Path; import sys; p=Path({str(gone)!r}); "
            f"Path({str(witness)!r}).write_text(str(p.exists())); sys.exit(0 if p.exists() else 31)")
        try:
            time.sleep(.25)
            self.assertIsNone(waiter.poll(), 'ordinary contender entered cleanup window')
            self.assertFalse(witness.exists(), 'ordinary contender entered cleanup window')
        finally:
            release.touch()
        holder.communicate(timeout=10)
        waiter.communicate(timeout=10)
        self.assertEqual((holder.returncode, waiter.returncode), (0, 0))
        self.assertEqual(witness.read_text(), 'True')

    def test_fence_only_recovery_completes_before_command_start(self):
        fence = self.private / 'slot.cleanup.json'
        fence.write_text(json.dumps({'schemaVersion': 1, 'task': 'ci-proof00',
                                     'unit': 'jcv-heavy-task-ci-proof00.service'}))
        marker = self.root / 'recovered-command'
        calls = []
        def recover(task, fd):
            calls.append(task)
            self.assertFalse(marker.exists())
            peer = os.open(self.lock, os.O_RDONLY)
            try:
                import fcntl
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(peer, fcntl.LOCK_EX | fcntl.LOCK_NB)
            finally:
                os.close(peer)
            fence.unlink()
        options = SimpleNamespace(source='ci', lock=str(self.lock), state_dir=str(self.state_dir), wait=2, timeout=5,
            unit=None, command=[sys.executable, '-c', f"open({str(marker)!r},'w')"])
        # A trusted consumer supplies its own gate; ordinary work never recovers.
        self.assertEqual(module.run(options, finalize=lambda fd, code: None, recover=recover,
                                    gate=lambda fd: None), 0)
        self.assertEqual(calls, [None])
        self.assertTrue(marker.exists())

    def test_fence_only_failed_recovery_does_not_start_command(self):
        fence = self.private / 'slot.cleanup.json'
        fence.write_text('{"task":"ci-proof00"}')
        marker = self.root / 'must-not-start'
        options = SimpleNamespace(source='ci', lock=str(self.lock), state_dir=str(self.state_dir), wait=2, timeout=5,
            unit=None, command=[sys.executable, '-c', f"open({str(marker)!r},'w')"])
        with self.assertRaises(RuntimeError):
            module.run(options, finalize=lambda fd, code: None, recover=lambda task, fd: None,
                       gate=lambda fd: None)
        self.assertFalse(marker.exists())
        self.assertTrue(fence.exists())

    def test_wait_timeout_does_not_start_command(self):
        marker = self.root / 'holder'
        a = self.launch('ci', f"from pathlib import Path; import time; Path({str(marker)!r}).touch(); time.sleep(.6)")
        self.wait_file(marker)
        target = self.root / 'should-not-exist'
        b = self.launch('agent', f"from pathlib import Path; Path({str(target)!r}).touch()", '--wait', '.1')
        b.communicate(timeout=8)
        self.assertEqual(b.returncode, 75)
        self.assertFalse(target.exists())
        a.communicate(timeout=8)

    def test_timeout_cleans_writer_before_next_lease(self):
        # Identify the writer by a token in its argv: under CPU starvation the wrapper can time it
        # out before its first line runs, so a pidfile written by the writer may never appear.
        token = f'heavy-slot-writer-{os.getpid()}-{time.monotonic_ns()}'
        # The writer drops the inherited pipes, so only the argv check (not a hung read) sees it.
        a = self.launch('agent', f"import os, time; os.close(1); os.close(2); time.sleep(30)  # {token}",
                        '--timeout', '.25')
        a.communicate(timeout=8)
        self.assertEqual(a.returncode, 124)
        self.assertEqual(self.sightings(token, .5), [], 'timed-out writer survived its lease')
        b = self.launch('ci', 'raise SystemExit(19)')
        b.communicate(timeout=8)
        self.assertEqual(b.returncode, 19)

    def test_cancelled_waiter_does_not_steal_or_release_holder(self):
        marker = self.root / 'holder'
        release = self.root / 'release'
        # The holder keeps the lease until the test releases it; a fixed hold time expires
        # before a slow waiter even starts under load.
        a = self.launch('ci', f"from pathlib import Path; import time; Path({str(marker)!r}).touch()\n"
                              f"until = time.monotonic() + 20\n"
                              f"while not Path({str(release)!r}).exists() and time.monotonic() < until: time.sleep(.01)")
        self.wait_file(marker)
        ran = self.root / 'waiter-ran'
        spawned = self.root / 'waiter-spawned'
        b = self.launch('agent', f"from pathlib import Path; Path({str(ran)!r}).touch()",
                        spawn_marker=spawned)
        try:
            seen = self.wait_event(b, 'waiting')
            b.send_signal(signal.SIGTERM)
            _, err = b.communicate(timeout=8)
            self.assertEqual(b.returncode, 143)
            # Stealing shows up as an admission, even if the stolen command is drained at once.
            self.assertNotIn('acquired', [json.loads(x)['event'] for x in (seen + err).splitlines()])
            self.assertFalse(ran.exists(), 'cancelled waiter ran its command')
            self.assertFalse(spawned.exists(), 'cancelled waiter started its command')
            self.assertIsNone(a.poll())
        finally:
            release.touch()
        a.communicate(timeout=8)
        self.assertEqual(a.returncode, 0)

    def test_spawn_observer_sees_an_admitted_command(self):
        # Positive control for the cancelled-waiter spawn witness: an admitted command trips it.
        spawned = self.root / 'spawned'
        p = self.launch('agent', 'pass', spawn_marker=spawned)
        p.communicate(timeout=8)
        self.assertEqual((p.returncode, spawned.exists()), (0, True))

    def test_symlink_lock_refused(self):
        link = self.root / 'link'
        link.symlink_to(self.lock)
        p = self.launch('ci', 'pass', '--lock', str(link))
        p.communicate(timeout=8)
        self.assertEqual(p.returncode, 2)

    def test_managed_unit_identity_and_command_policy(self):
        valid = 'jcv-heavy-task-ci-proof.service'
        self.assertEqual(module.managed_command(valid, 0, []),
                         ['/usr/bin/systemctl', 'start', '--wait', valid])
        for unit, uid, supplied in [('shared-session.service', 0, []),
                                     (valid, 1000, []),
                                     (valid, 0, ['other.service'])]:
            with self.assertRaises((ValueError, RuntimeError)):
                module.managed_command(unit, uid, supplied)

    def test_cancelled_holder_cleans_child_before_release(self):
        pidfile = self.root / 'pid'
        a = self.launch('agent', f"import os,time; from pathlib import Path; Path({str(pidfile)!r}).write_text(str(os.getpid())); time.sleep(30)")
        self.wait_file(pidfile)
        a.send_signal(signal.SIGHUP)
        a.communicate(timeout=8)
        self.assertEqual(a.returncode, 129)
        with self.assertRaises(ProcessLookupError):
            os.kill(int(pidfile.read_text()), 0)


class PersistentFenceTests(unittest.TestCase):
    """Ordinary work after a reboot or under a fence: nothing in /run can admit it."""

    setUp = SlotTests.setUp
    publish = SlotTests.publish
    launch = SlotTests.launch
    cleanup = staticmethod(SlotTests.cleanup)

    def refused(self, code):
        marker = self.root / 'must-not-start'
        process = self.launch('agent', f"from pathlib import Path; Path({str(marker)!r}).touch()")
        _, error = process.communicate(timeout=10)
        self.assertEqual(process.returncode, 2, error)
        self.assertFalse(marker.exists())
        self.assertIn('"code": "' + code + '"', error)
        return error

    def test_unmanaged_default_host_keeps_ordinary_command_contract(self):
        import shutil
        shutil.rmtree(self.state_dir)
        marker = self.root / 'tmpfiles-marker'
        code = f"""import importlib.util,types
s=importlib.util.spec_from_file_location('slot',{str(SCRIPT)!r});m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
m.DEFAULT_LOCK={str(self.lock)!r};m.DEFAULT_STATE={str(self.state_dir)!r};m.DEFAULT_FENCE_MARKER={str(marker)!r}
a=types.SimpleNamespace(source='agent',lock=m.DEFAULT_LOCK,state_dir=m.DEFAULT_STATE,wait=0,timeout=2,unit=None,command=['/usr/bin/true'])
raise SystemExit(m.run(a))
"""
        first = subprocess.run([sys.executable, '-B', '-c', code], capture_output=True, timeout=5)
        self.assertEqual(first.returncode, 0, first.stderr)
        marker.touch()  # installed fence, but no admission: fail closed after reboot
        second = subprocess.run([sys.executable, '-B', '-c', code], capture_output=True, timeout=5)
        self.assertEqual(second.returncode, 2, second.stderr)
        self.assertIn(b'fence-refused', second.stderr)

    def test_inaccessible_fence_marker_is_not_unmanaged(self):
        from unittest.mock import patch
        args = SimpleNamespace(lock=module.DEFAULT_LOCK, state_dir=module.DEFAULT_STATE, unit=None)
        with patch.object(module.os, 'lstat', side_effect=PermissionError):
            self.assertTrue(module.persistent_fence_required(args))
        with patch.object(module.os, 'lstat', side_effect=FileNotFoundError):
            self.assertFalse(module.persistent_fence_required(args))
            self.assertTrue(module.persistent_fence_required(args, lambda _: None))
            args.unit = 'jcv-heavy-task-ci-proof.service'
            self.assertTrue(module.persistent_fence_required(args))

    def test_missing_published_admission_refuses(self):
        (self.state_dir / 'admission.json').unlink()
        self.refused('fence-state-missing')

    def test_absent_state_directory_refuses(self):
        import shutil
        shutil.rmtree(self.state_dir)
        self.refused('fence-state-missing')

    def test_previous_boot_admission_refuses(self):
        self.publish(admission(self.lock, boot='00000000-0000-0000-0000-000000000000'))
        self.refused('boot-mismatch')

    def test_denied_admission_refuses_with_its_reason(self):
        for reason, code in [('claim-active', 'not-admitted'), ('boot-unreconciled', 'not-admitted'),
                             ('quarantined', 'not-admitted'), ('cleanup-fence', 'fence-present'),
                             ('managed-intent', 'intent-present')]:
            with self.subTest(reason=reason):
                self.publish(admission(self.lock, admit=False, reason=reason))
                self.refused(code)

    def test_recreated_lock_inode_refuses(self):
        # A same-boot lock recreated by tmpfiles has a new inode: never admitted.
        self.publish(admission(self.lock, identity=[1, 1]))
        self.refused('lock-identity')

    def test_writable_or_symlinked_admission_refuses(self):
        path = self.state_dir / 'admission.json'
        path.chmod(0o666)
        self.refused('fence-state')
        path.chmod(0o644)
        target = self.root / 'elsewhere.json'
        target.write_text(path.read_text())
        path.unlink()
        path.symlink_to(target)
        self.refused('fence-state')

    def test_private_fence_draft_and_legacy_run_journal_refuse(self):
        for path in [self.private / 'slot.cleanup.tmp', self.lock.with_suffix('.cleanup.json'),
                     self.lock.with_suffix('.intent.json')]:
            with self.subTest(path=path.name):
                path.write_text('{}')
                self.refused('intent-present' if 'intent' in path.name else 'fence-present')
                path.unlink()

    def test_reader_without_private_access_runs_on_an_admitted_summary(self):
        # Positive control for non-root agents: the 0700 root directory is unreadable to them.
        self.private.chmod(0o000)
        self.addCleanup(self.private.chmod, 0o700)
        marker = self.root / 'admitted'
        process = self.launch('agent', f"from pathlib import Path; Path({str(marker)!r}).touch()")
        _, error = process.communicate(timeout=10)
        self.assertEqual(process.returncode, 0, error)
        self.assertTrue(marker.exists())
        self.publish(admission(self.lock, admit=False, reason='claim-active'))
        self.refused('not-admitted')

    def test_production_lock_path_requires_root_owner(self):
        fence = module.fence_module()
        fd = os.open(self.lock, os.O_RDONLY)
        try:
            with self.assertRaises(fence.Refused):
                module.fence_layout(fence, SimpleNamespace(lock=module.DEFAULT_LOCK,
                                                           state_dir=module.DEFAULT_STATE), fd)
        finally:
            os.close(fd)


if __name__ == '__main__':
    unittest.main()

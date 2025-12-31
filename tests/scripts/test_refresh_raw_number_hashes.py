#!/usr/bin/env python3
"""Process-level refresh contract tests in disposable Git repositories."""
import json
import os
import ctypes
from contextlib import contextmanager
from pathlib import Path
import subprocess
import tempfile
import unittest
import signal
import time
import sys

SCRIPT = Path(__file__).resolve().parents[2] / 'scripts/refresh-raw-number-hashes.py'
READY_TIMEOUT = Path(__file__).resolve().parent / 'fixtures/refresh_ready_timeout.py'


@contextmanager
def timeout_process_tree(root):
    """Adopt and finally reap timeout-fixture descendants on Linux."""
    libc = ctypes.CDLL(None, use_errno=True) if sys.platform == 'linux' else None
    previous = ctypes.c_int()
    if libc is not None:
        if libc.prctl(37, ctypes.byref(previous), 0, 0, 0) or libc.prctl(36, 1, 0, 0, 0):
            raise OSError(ctypes.get_errno(), 'cannot enable fixture child subreaper')
    try:
        yield
    finally:
        group = root / '.group'
        if group.exists():
            pgid = int(group.read_text())
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            if libc is not None:
                while True:
                    try:
                        os.waitpid(-pgid, 0)
                    except ChildProcessError:
                        break
        if libc is not None:
            libc.prctl(36, previous.value, 0, 0, 0)


def remaining_fixture_processes(pids, pgid):
    if sys.platform == 'linux':
        while True:
            try:
                if os.waitpid(-pgid, os.WNOHANG)[0] == 0:
                    break
            except ChildProcessError:
                break
    remaining = []
    for pid in pids:
        try:
            os.kill(pid, 0)
            remaining.append(pid)
        except ProcessLookupError:
            pass
    try:
        os.killpg(pgid, 0)
        remaining.append(f'process group {pgid}')
    except ProcessLookupError:
        pass
    return remaining


def dependencies(root):
    lock = {'lockfileVersion': 3, 'packages': {}}
    (root / 'package-lock.json').write_text(json.dumps(lock))
    shared = root.parent / (root.name + '.worktrees') / '_shared-deps-main'
    (shared / 'node_modules').mkdir(parents=True)
    (shared / 'package-lock.json').write_text(json.dumps(lock))
    return shared


class RefreshTests(unittest.TestCase):
    def exercise(self, mode, dirty=None, fold=False):
        with tempfile.TemporaryDirectory(prefix='ratchet-refresh-') as directory:
            root = Path(directory) / 'repo'
            root.mkdir()
            shared = dependencies(root)
            baseline = root / 'config/raw-number-ratchet-baseline.json'
            baseline.parent.mkdir()
            value = {'version': 2, 'policyVersion': 'raw-number-ast-v2',
                     'fileCoverage': [{'file': 'src/lib/a.js', 'sourceHash': 'a' * 64}],
                     'entries': [{'debtKey': 'frozen', 'count': 1}], 'total': 1}
            baseline.write_text(json.dumps(value, indent=2) + '\n')
            # A real repository-owned npm generator/checker; no shell fake for npm/git.
            (root / 'package.json').write_text(json.dumps({'scripts': {
                'update:raw-number-ratchet': 'node fixture.cjs update',
                'check:raw-number-ratchet': 'node fixture.cjs check'}}))
            (root / 'fixture.cjs').write_text('''
const fs = require('node:fs');
const p = 'config/raw-number-ratchet-baseline.json';
const j = JSON.parse(fs.readFileSync(p));
const m = process.env.REFRESH_TEST_MODE;
const original = process.env.REFRESH_TEST_ORIGINAL_ROOT;
if (process.argv[2] === 'update' && m === 'midrun') {
  fs.writeFileSync(original + '/' + p, JSON.stringify({...j,total:2})+'\\n');
}
if (process.argv[2] === 'update' && m === 'midrun-head') {
  require('node:child_process').execFileSync('git', ['-C', original, 'commit', '--allow-empty', '-qm', 'concurrent']);
}
if ((process.argv[2] === 'update' && ['hang', 'timeout'].includes(m)) || (process.argv[2] === 'check' && m === 'check-timeout')) {
  if (m === 'hang') {
    fs.writeFileSync(original + '/.ready', String(process.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  }
  const child = require('node:child_process').spawn(process.execPath, ['-e',
    "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)"],
    {stdio: ['ignore', 'ignore', 'ignore', 'ipc']});
  child.once('message', () => {
    fs.writeFileSync(original + '/.ready.tmp', JSON.stringify([process.pid, child.pid]));
    fs.renameSync(original + '/.ready.tmp', original + '/.ready');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  });
  return;
}

if (process.argv[2] === 'check') {
  if (m === 'check-mutates') fs.writeFileSync('package.json', '{}');
  process.exit(m === 'check-fail' ? 1 : 0);
}
if (!['noop', 'reorder-only', 'format-only'].includes(m)) j.fileCoverage[0].sourceHash = 'b'.repeat(64);
if (m === 'debt') j.entries[0].count++;
if (m === 'bool') j.total = true;
if (m === 'other-file') fs.writeFileSync('package.json', '{}');
if (m === 'new-file') j.fileCoverage.push({file:'src/lib/new.js',sourceHash:'c'.repeat(64)});
if (m === 'metadata') j.policyVersion = 'unreviewed';
if (m === 'bad-hash') j.fileCoverage[0].sourceHash = 'not-a-sha';
if (m === 'duplicate') j.fileCoverage.push({...j.fileCoverage[0]});
if (m === 'reorder' || m === 'reorder-only') {
  const rows = Object.entries(j).reverse();
  for (const key of Object.keys(j)) delete j[key];
  for (const [key,value] of rows) j[key] = value;
}
let text = JSON.stringify(j,null,m === 'format-only' ? 0 : 2)+'\\n';
if (m === 'cleanup-fail') require('node:child_process').execFileSync('git', ['worktree', 'lock', process.cwd()]);
if (m === 'dup-key') text = text.replace('\"total\": 1', '\"total\": 1, \"total\": 1');
fs.writeFileSync(p, text);
process.exit(m === 'update-fail' ? 1 : 0);
''')
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=root, text=True).strip()
            git('init', '-q')
            git('config', 'user.name', 'Fixture')
            git('config', 'user.email', 'fixture@local')
            git('config', 'core.hooksPath', '/dev/null')
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@local', 'add', '.')
            git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@local',
                '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture')
            base = git('rev-parse', 'HEAD')
            git('update-ref', 'refs/remotes/origin/main', base)
            git('commit', '--allow-empty', '-qm', 'branch change')
            head = git('rev-parse', 'HEAD')
            worktrees_before = git('worktree', 'list', '--porcelain')
            worktree_parent = root.parent / (root.name + '.worktrees')
            self.assertEqual(list(worktree_parent.iterdir()), [shared])
            if dirty:
                baseline.write_text(json.dumps({**value, 'total': 2}) + '\n')
                if dirty == 'source':
                    baseline.write_text(json.dumps(value, indent=2) + '\n')
                    (root / 'fixture.cjs').write_text((root / 'fixture.cjs').read_text() + '// dirty')
                if dirty == 'staged':
                    git('add', str(baseline))
            if mode in ('hook-extra', 'hook-baseline'):
                hooks = root / '.githooks'
                hooks.mkdir()
                hook = hooks / 'pre-commit'
                if mode == 'hook-extra':
                    hook.write_text('#!/bin/sh\nprintf injected > other.js\ngit add other.js\n')
                else:
                    hook.write_text('''#!/bin/sh
node -e "const fs=require('node:fs');const p='config/raw-number-ratchet-baseline.json';const j=JSON.parse(fs.readFileSync(p));j.fileCoverage[0].sourceHash='c'.repeat(64);fs.writeFileSync(p,JSON.stringify(j,null,2)+'\\n')"
git add config/raw-number-ratchet-baseline.json
''')
                hook.chmod(0o755)
                git('config', 'core.hooksPath', str(hooks))
            before = baseline.read_bytes()
            base_arg = base
            if mode == 'base-head': base_arg = head
            if mode == 'base-foreign':
                base_arg = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-m', 'foreign')
            env = {**os.environ, 'REFRESH_TEST_MODE': mode, 'REFRESH_TEST_ORIGINAL_ROOT': str(root)}
            command = ['python3', str(SCRIPT), base_arg] + (['--fold'] if fold else [])
            if mode in ('missing-deps', 'stale-deps'):
                if mode == 'missing-deps': (shared / 'node_modules').rmdir()
                else: (shared / 'package-lock.json').write_text('{"packages":{"node_modules/stale":{"version":"1"}}}')
            if mode in ('timeout', 'check-timeout'):
                command += ['--command-timeout', '1']
                command.insert(1, str(READY_TIMEOUT))
            if mode == 'hang':
                process = subprocess.Popen(command, cwd=root,
                                           env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
                deadline = time.monotonic() + 10
                while not (root / '.ready').exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(.03)
                self.assertTrue((root / '.ready').exists(), 'generator did not reach hang fixture')
                child_pid = int((root / '.ready').read_text())
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=10)
                run = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
                stat = Path(f'/proc/{child_pid}/stat')
                if stat.exists():
                    self.assertEqual(stat.read_text().split(') ', 1)[1].split()[0], 'Z', 'generator child still running')
            elif mode in ('timeout', 'check-timeout'):
                with timeout_process_tree(root):
                    with tempfile.TemporaryFile(mode='w+') as stdout, tempfile.TemporaryFile(mode='w+') as stderr:
                        result = subprocess.run(command, cwd=root, env=env,
                                                stdout=stdout, stderr=stderr, timeout=45)
                        stdout.seek(0)
                        stderr.seek(0)
                        run = subprocess.CompletedProcess(command, result.returncode,
                                                          stdout.read(), stderr.read())
                    self.assertTrue((root / '.ready').exists(), run.stderr)
                    pids = json.loads((root / '.ready').read_text())
                    pgid = int((root / '.group').read_text())
                    deadline = time.monotonic() + 3
                    remaining = remaining_fixture_processes(pids, pgid)
                    while remaining and time.monotonic() < deadline:
                        time.sleep(.02)
                        remaining = remaining_fixture_processes(pids, pgid)
                    self.assertEqual(remaining, [], 'candidate descendants still present after timeout')
            else:
                run = subprocess.run(command, cwd=root,
                                     env=env, capture_output=True, text=True, timeout=15)
            if mode == 'cleanup-fail':
                self.assertNotEqual(run.returncode, 0)
                self.assertIn('candidate cleanup failed before publish', run.stderr)
                self.assertEqual(baseline.read_bytes(), before)
                # Remove only this fixture's deliberately locked candidate after preserving the refusal.
                candidates = [line.removeprefix('worktree ') for line in git('worktree', 'list', '--porcelain').splitlines()
                              if line.startswith('worktree ') and line != 'worktree ' + str(root)]
                self.assertEqual(len(candidates), 1)
                git('worktree', 'unlock', candidates[0])
                git('worktree', 'remove', '--force', candidates[0])
                self.assertEqual(list(worktree_parent.iterdir()), [shared])
            if mode == 'midrun-head' or (fold and mode != 'noop'):
                self.assertNotEqual(git('rev-parse', 'HEAD'), head)
            else:
                self.assertEqual(git('rev-parse', 'HEAD'), head, 'helper must never commit')
            if mode != 'midrun-head' and not fold:
                self.assertEqual(git('worktree', 'list', '--porcelain'), worktrees_before)
            else:
                self.assertEqual(git('worktree', 'list', '--porcelain').count('worktree '), 1)
            self.assertEqual(list(worktree_parent.iterdir()), [shared], 'candidate leaked')
            if mode in ('timeout', 'check-timeout'):
                self.assertIn('timed out after 1s', run.stderr)
                self.assertNotIn('RATCHET_REFRESH_RECEIPT ', run.stdout)
            if mode in ('missing-deps', 'stale-deps'):
                self.assertIn(str(shared / 'node_modules'), run.stderr)
                self.assertIn('npm ci --ignore-scripts --prefix', run.stderr)
            if mode in ('hash', 'noop') and not dirty:
                self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
                if mode == 'noop':
                    self.assertEqual(baseline.read_bytes(), before)
                else:
                    expected = json.loads(before)
                    expected['fileCoverage'][0]['sourceHash'] = 'b' * 64
                    self.assertEqual(json.loads(baseline.read_bytes()), expected)
                self.assertEqual(git('diff', '--cached'), '')
                receipt = json.loads(next(line.removeprefix('RATCHET_REFRESH_RECEIPT ') for line in run.stdout.splitlines() if line.startswith('RATCHET_REFRESH_RECEIPT ')))
                self.assertEqual(receipt['preFoldSha'], head)
                self.assertEqual(receipt['postFoldSha'], git('rev-parse', 'HEAD'))
                if fold:
                    self.assertEqual(receipt['foldedPaths'], [] if mode == 'noop' else ['config/raw-number-ratchet-baseline.json'])
                    self.assertEqual(git('status', '--porcelain', '--untracked-files=no'), '')
                    self.assertEqual(git('show', 'HEAD:config/raw-number-ratchet-baseline.json'), baseline.read_text().strip())
                    if mode != 'noop':
                        self.assertEqual(receipt['changedCoverageFiles'][0]['file'], 'src/lib/a.js')
            else:
                self.assertNotEqual(run.returncode, 0, run.stdout + run.stderr)
                if fold:
                    self.assertNotIn('RATCHET_REFRESH_RECEIPT ', run.stdout)
                elif mode == 'midrun':
                    self.assertEqual(json.loads(baseline.read_bytes())['total'], 2, 'concurrent user change must survive')
                else:
                    self.assertEqual(baseline.read_bytes(), before, 'refusal must preserve exact bytes')

    def test_deadlines_and_dependencies(self):
        for mode in ('timeout', 'check-timeout', 'missing-deps', 'stale-deps'):
            with self.subTest(mode=mode): self.exercise(mode)

    def test_signal_during_cleanup_still_kills_group(self):
        with tempfile.TemporaryDirectory(prefix='ratchet-signal-') as directory:
            root = Path(directory)
            child = "import signal,time,os;from pathlib import Path;signal.signal(signal.SIGTERM, lambda *_: Path('.cleaning').write_text(str(os.getpid())));time.sleep(60)"
            harness = ("import runpy,signal,sys; n=runpy.run_path(sys.argv[1]); "
                       "signal.signal(signal.SIGTERM,n['interrupted']); "
                       "n['candidate_command']([sys.executable,'-c',sys.argv[2],'unused','cleanup-test'],sys.argv[3],1)")
            process = subprocess.Popen(['python3', '-c', harness, str(SCRIPT), child, str(root)],
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                deadline = time.monotonic() + 5
                while not (root / '.cleaning').exists() and process.poll() is None and time.monotonic() < deadline:
                    time.sleep(.02)
                self.assertTrue((root / '.cleaning').exists())
                child_pid = int((root / '.cleaning').read_text())
                process.send_signal(signal.SIGTERM)
                stdout, stderr = process.communicate(timeout=8)
                self.assertNotEqual(process.returncode, 0, stdout + stderr)
                stat = Path(f'/proc/{child_pid}/stat')
                if stat.exists():
                    self.assertEqual(stat.read_text().split(') ', 1)[1].split()[0], 'Z')
            finally:
                if process.poll() is None:
                    process.kill()
                    process.communicate(timeout=3)

    def test_hash_and_noop(self):
        for mode in ('hash', 'noop'):
            with self.subTest(mode=mode): self.exercise(mode)

    def test_refuse_and_restore(self):
        for mode in ('debt', 'new-file', 'metadata', 'bad-hash', 'duplicate',
                     'update-fail', 'check-fail', 'bool', 'other-file', 'check-mutates',
                     'midrun', 'midrun-head', 'base-head', 'base-foreign', 'dup-key', 'hang', 'reorder', 'reorder-only', 'format-only', 'cleanup-fail'):
            with self.subTest(mode=mode): self.exercise(mode)

    def test_real_fold_checks_committed_bytes_and_hook_injection(self):
        self.exercise('hash', fold=True)
        self.exercise('noop', fold=True)
        for mode in ('hook-extra', 'hook-baseline'):
            with self.subTest(mode=mode): self.exercise(mode, fold=True)

    def test_dirty_baseline_preserved(self):
        for dirty in ('staged', 'unstaged', 'source'):
            with self.subTest(dirty=dirty): self.exercise('hash', dirty)


def extra_case(mode):
    helper = SCRIPT
    FIX = r'''
    const fs = require('node:fs');
    const p = 'config/raw-number-ratchet-baseline.json';
    const j = JSON.parse(fs.readFileSync(p));
    const m = process.env.M;
    if (process.argv[2] === 'check') process.exit(0);
    j.fileCoverage[0].sourceHash = 'b'.repeat(64);
    if (m === 'other-nonscript') fs.writeFileSync('README.md', 'touched\n');
    fs.writeFileSync(p, JSON.stringify(j, null, 2) + '\n');
    '''
    with tempfile.TemporaryDirectory(prefix='ratchet-extra-') as d:
        root = Path(d) / 'repo'
        root.mkdir()
        dependencies(root)
        def git(*a, check=True):
            return subprocess.run(['git', *a], cwd=root, text=True, capture_output=True, check=check).stdout.strip()
        git('init', '-q'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@l'); git('config', 'core.hooksPath', '/dev/null')
        (root / 'package.json').write_text(json.dumps({'scripts': {'update:raw-number-ratchet': 'node fixture.cjs update', 'check:raw-number-ratchet': 'node fixture.cjs check'}}))
        (root / 'fixture.cjs').write_text(FIX); (root / 'README.md').write_text('r\n')
        value = {'version': 2, 'policyVersion': 'raw-number-ast-v2', 'fileCoverage': [{'file': 'src/lib/a.js', 'sourceHash': 'a' * 64}], 'entries': [], 'total': 0}
        bl = root / 'config/raw-number-ratchet-baseline.json'
        with_baseline_at_base = mode not in ('na', 'creation')
        if with_baseline_at_base:
            bl.parent.mkdir(); bl.write_text(json.dumps(value, indent=2) + '\n')
        git('add', '.'); git('commit', '-qm', 'A')
        older = git('rev-parse', 'HEAD')
        git('commit', '--allow-empty', '-qm', 'B')
        base = git('rev-parse', 'HEAD')
        git('update-ref', 'refs/remotes/origin/main', base)
        if mode == 'creation':
            bl.parent.mkdir(); bl.write_text(json.dumps(value, indent=2) + '\n'); git('add', '.')
        if mode == 'removal':
            git('rm', '-q', str(bl))
        git('commit', '--allow-empty', '-qm', 'C')
        head = git('rev-parse', 'HEAD')
        if mode == 'post-commit-blob':
            hooks = root / '.githooks'; hooks.mkdir()
            (hooks / 'pre-commit').write_text("#!/bin/sh\nnode -e \"const fs=require('fs');const p='config/raw-number-ratchet-baseline.json';const j=JSON.parse(fs.readFileSync(p));j.fileCoverage[0].sourceHash='c'.repeat(64);fs.writeFileSync(p,JSON.stringify(j,null,2)+'\\n')\"\ngit add config/raw-number-ratchet-baseline.json\n")
            (hooks / 'post-commit').write_text("#!/bin/sh\ngit reset -q --hard HEAD\n")
            for h in hooks.iterdir(): h.chmod(0o755)
            git('config', 'core.hooksPath', str(hooks))
        if mode == 'post-commit-parent':
            hooks = root / '.githooks'; hooks.mkdir()
            (hooks / 'post-commit').write_text(f"#!/bin/sh\nn=$(git commit-tree HEAD^{{tree}} -p {older} -m reparent) && git update-ref HEAD $n\n")
            for h in hooks.iterdir(): h.chmod(0o755)
            git('config', 'core.hooksPath', str(hooks))
        if mode == 'post-commit-extra':
            hooks = root / '.githooks'; hooks.mkdir()
            (hooks / 'pre-commit').write_text("#!/bin/sh\nprintf injected > other.js\ngit add other.js\n")
            (hooks / 'post-commit').write_text("#!/bin/sh\ngit reset -q --hard HEAD\n")
            for h in hooks.iterdir(): h.chmod(0o755)
            git('config', 'core.hooksPath', str(hooks))
        if mode == 'mode-change':
            hooks = root / '.githooks'; hooks.mkdir()
            (hooks / 'pre-commit').write_text("#!/bin/sh\nchmod +x config/raw-number-ratchet-baseline.json\ngit add config/raw-number-ratchet-baseline.json\n")
            (hooks / 'post-commit').write_text("#!/bin/sh\ngit reset -q --hard HEAD\n")
            for h in hooks.iterdir(): h.chmod(0o755)
            git('config', 'core.hooksPath', str(hooks))
        if mode == 'clean-only':
            hooks = root / '.githooks'; hooks.mkdir()
            hook = hooks / 'post-commit'
            hook.write_text('#!/bin/sh\nprintf dirty >> README.md\n')
            hook.chmod(0o755)
            git('config', 'core.hooksPath', str(hooks))
        if mode == 'non-main-base':
            git('update-ref', 'refs/remotes/origin/review-target', base)
            git('update-ref', 'refs/remotes/origin/main', older)
        base_arg = older if mode == 'older-ancestor' else base
        fold = ['--fold'] if mode.startswith('post-commit') or mode in ('mode-change', 'clean-only') else ([] if mode in ('older-ancestor','other-nonscript','na','creation','removal','non-main-base') else ['--fold'])
        extra_args = ['--base-ref', 'origin/review-target'] if mode == 'non-main-base' else []
        r = subprocess.run(['python3', str(helper), base_arg, *fold, *extra_args], cwd=root, text=True, capture_output=True, env={**os.environ, 'M': mode})
        receipt = [l for l in r.stdout.splitlines() if l.startswith('RATCHET_REFRESH_RECEIPT')]
        return {'mode': mode, 'rc': r.returncode, 'stderr': r.stderr.strip()[-160:], 'receipt': receipt[-1][24:] if receipt else None,
                          'headMoved': git('rev-parse', 'HEAD') != head, 'tree': git('ls-tree', 'HEAD', 'config/raw-number-ratchet-baseline.json'),
                          'headParent': git('rev-parse', 'HEAD^', check=False), 'status': git('status', '--porcelain', '--untracked-files=no')}


class IsolatedGuardTests(unittest.TestCase):
    def test_each_post_fold_guard_and_base_shape(self):
        expected = {
            'creation': 'baseline creation/removal', 'removal': 'baseline creation/removal',
            'older-ancestor': 'captured target-ref merge-base',
            'post-commit-parent': 'files or parents', 'post-commit-extra': 'files or parents',
            'post-commit-blob': 'does not match verified bytes',
            'mode-change': 'baseline file mode', 'clean-only': 'tracked tree/index must be clean',
        }
        for mode, reason in expected.items():
            with self.subTest(mode=mode):
                result = extra_case(mode)
                self.assertNotEqual(result['rc'], 0, result)
                self.assertIsNone(result['receipt'], result)
                self.assertIn(reason, result['stderr'], result)
        for mode, status in (('na', 'not_applicable'), ('non-main-base', 'verified')):
            with self.subTest(mode=mode):
                result = extra_case(mode)
                self.assertEqual(result['rc'], 0, result)
                self.assertEqual(json.loads(result['receipt'])['status'], status)
                self.assertFalse(result['headMoved'])


if __name__ == '__main__':
    unittest.main()

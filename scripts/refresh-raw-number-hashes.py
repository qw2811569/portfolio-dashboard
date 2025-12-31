#!/usr/bin/env python3
"""Regenerate with the repository's CLI; accept only existing sourceHash changes.

Run after rebase in a clean tree. Never approves debt or adds coverage.
--fold amends only the verified baseline and checks the resulting commit before returning.
"""
import argparse
import copy
import json
import os
import tempfile
import shutil
import signal
import hashlib
import time
from pathlib import Path
import subprocess
import sys

# 2026-10-23 isolated generator+checker witnesses: 60.491s / 81.113s combined.
# Each command gets 180s (>2x the slower combined time), independently of slot wait.
COMMAND_TIMEOUT_SECONDS = 180

BASELINE = Path('config/raw-number-ratchet-baseline.json')


def without_hashes(value):
    value = copy.deepcopy(value)
    if value.get('version') != 2 or value.get('policyVersion') != 'raw-number-ast-v2':
        raise ValueError('unsupported baseline schema')
    coverage = value.get('fileCoverage')
    if not isinstance(coverage, list) or not coverage:
        raise ValueError('missing coverage')
    files = set()
    for row in coverage:
        if not isinstance(row, dict) or not isinstance(row.get('file'), str):
            raise ValueError('invalid coverage row')
        if row['file'] in files:
            raise ValueError('duplicate coverage file')
        files.add(row['file'])
        source_hash = row.pop('sourceHash', None)
        if not isinstance(source_hash, str) or len(source_hash) != 64 or any(
                ch not in '0123456789abcdef' for ch in source_hash):
            raise ValueError('invalid sourceHash')
    return value


def strict_json(raw):
    def pairs(items):
        obj = {}
        for key, value in items:
            if key in obj:
                raise ValueError('duplicate JSON key')
            obj[key] = value
        return obj
    def invalid(value):
        raise ValueError('non-finite JSON value: ' + value)
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=invalid)


def canonical(value):
    return json.dumps(value, separators=(',', ':'), allow_nan=False)


def interrupted(signum, _frame):
    # Let finally reap the candidate command and remove its worktree.
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, signal.SIG_IGN)
    raise SystemExit(128 + signum)


def candidate_command(args, candidate, timeout):
    process = subprocess.Popen(args, cwd=candidate, start_new_session=True, stdout=sys.stderr)
    try:
        code = process.wait(timeout=timeout)
        if code:
            raise subprocess.CalledProcessError(code, args)
    except subprocess.TimeoutExpired:
        raise ValueError(f'candidate {args[4]} timed out after {timeout}s') from None
    finally:
        # A first SIGTERM during cleanup must not skip the final group SIGKILL.
        signals = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
        previous_mask = signal.pthread_sigmask(signal.SIG_BLOCK, signals)
        try:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait(timeout=3)
        finally:
            try:
                # npm may have exited while a descendant still holds output pipes.
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            finally:
                signal.pthread_sigmask(signal.SIG_SETMASK, previous_mask)



def main():
    started = time.monotonic()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base')
    parser.add_argument('--fold', action='store_true')
    parser.add_argument('--command-timeout', type=int, default=COMMAND_TIMEOUT_SECONDS,
                        help='candidate command seconds (1..180; may only shorten the limit)')
    parser.add_argument('--base-ref', default='origin/main')
    options = parser.parse_args()
    if not 1 <= options.command_timeout <= COMMAND_TIMEOUT_SECONDS:
        raise ValueError('--command-timeout must be 1..180 seconds')
    fold = options.fold
    root = Path(subprocess.check_output(['git', 'rev-parse', '--show-toplevel'], text=True).strip())
    os.chdir(root)
    if len(options.base) != 40 or any(ch not in '0123456789abcdef' for ch in options.base):
        raise ValueError('base must be a captured full commit SHA')
    base = subprocess.check_output(
        ['git', 'rev-parse', '--verify', options.base + '^{commit}'], text=True).strip()
    subprocess.run(['git', 'merge-base', '--is-ancestor', base, 'HEAD'], check=True)
    head_at_start = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    target_base = subprocess.check_output(
        ['git', 'merge-base', 'HEAD', options.base_ref], text=True).strip()
    if base == head_at_start or base != target_base:
        raise ValueError('base must be the captured target-ref merge-base below HEAD')
    def clean():
        if subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=no'], text=True):
            raise ValueError('tracked tree/index must be clean')
    clean()
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    base_has_baseline = subprocess.run(['git', 'cat-file', '-e', f'{base}:{BASELINE}'], capture_output=True).returncode == 0
    if not base_has_baseline and not BASELINE.exists():
        print('RATCHET_REFRESH_RECEIPT ' + json.dumps({'status': 'not_applicable', 'baseSha': base,
              'preFoldSha': head, 'postFoldSha': head, 'foldedPaths': [], 'changedCoverageFiles': []}))
        return
    if not base_has_baseline or not BASELINE.is_file():
        raise ValueError('baseline creation/removal requires explicit review')
    before = BASELINE.read_bytes()
    frozen = canonical(without_hashes(strict_json(before)))
    common = Path(subprocess.check_output(
        ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], text=True).strip())
    repository = common.parent
    parent = repository.parent / (repository.name + '.worktrees')
    parent_existed = parent.exists()
    shared = parent / '_shared-deps-main'
    dependency_error = (f'shared dependency prerequisite {shared / "node_modules"} missing or stale; '
                        f'refresh {shared}/package.json and package-lock.json from this PR, '
                        f'then run npm ci --ignore-scripts --prefix {shared} (do not reuse a stale lock)')
    try:
        if not (shared / 'node_modules').is_dir():
            raise ValueError(dependency_error)
        expected = strict_json(Path('package-lock.json').read_bytes())['packages']
        actual = strict_json((shared / 'package-lock.json').read_bytes())['packages']
        # Root dependency ranges can change without changing any installed package.
        if {k: v for k, v in expected.items() if k} != {k: v for k, v in actual.items() if k}:
            raise ValueError(dependency_error)
    except (OSError, KeyError, ValueError) as error:
        raise ValueError(dependency_error) from error
    parent.mkdir(parents=True, exist_ok=True)
    candidate = Path(tempfile.mkdtemp(prefix='ratchet-candidate-', dir=parent))
    candidate_removed = False
    try:
        subprocess.run(['git', 'worktree', 'add', '--quiet', '--detach', str(candidate), head], check=True)
        (candidate / 'node_modules').symlink_to('../_shared-deps-main/node_modules')
        candidate_command(['npm', 'run', '--ignore-scripts', '-s', 'update:raw-number-ratchet', '--', '--base', base], candidate, options.command_timeout)
        after = (candidate / BASELINE).read_bytes()
        if frozen != canonical(without_hashes(strict_json(after))):
            raise ValueError('generator changed debt, coverage or metadata beyond sourceHash')
        changed = subprocess.check_output(
            ['git', 'diff', '--name-only', 'HEAD'], cwd=candidate, text=True).splitlines()
        if any(file != str(BASELINE) for file in changed):
            raise ValueError('generator changed other tracked files')
        candidate_command(['npm', 'run', '--ignore-scripts', '-s', 'check:raw-number-ratchet', '--', '--base', base], candidate, options.command_timeout)
        checked = subprocess.check_output(['git', 'diff', '--name-only', 'HEAD'], cwd=candidate, text=True).splitlines()
        if any(file != str(BASELINE) for file in checked) or (candidate / BASELINE).read_bytes() != after:
            raise ValueError('checker changed candidate inputs')
        removed = subprocess.run(['git', 'worktree', 'remove', '--force', str(candidate)], capture_output=True)
        if removed.returncode:
            raise ValueError(f'candidate cleanup failed before publish: {candidate}: ' + removed.stderr.decode(errors='replace').strip())
        candidate_removed = True
        clean()
        if subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() != head or BASELINE.read_bytes() != before:
            raise ValueError('source changed while generating candidate')
        changed_coverage = [
            {'file': a['file'], 'before': a['sourceHash'], 'after': b['sourceHash']}
            for a, b in zip(strict_json(before)['fileCoverage'], strict_json(after)['fileCoverage'])
            if a['sourceHash'] != b['sourceHash']]
        if before != after and not changed_coverage:
            raise ValueError('generator changed formatting without sourceHash changes')
        if before != after:
            # No original-tree mutation until the isolated candidate passes every check.
            fd, temporary = tempfile.mkstemp(prefix='.ratchet-hashes-', dir=BASELINE.parent)
            try:
                with os.fdopen(fd, 'wb') as stream:
                    stream.write(after)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.chmod(temporary, BASELINE.stat().st_mode & 0o777)
                os.replace(temporary, BASELINE)
            finally:
                if os.path.exists(temporary): os.unlink(temporary)
    finally:
        removed = subprocess.run(['git', 'worktree', 'remove', '--force', str(candidate)], capture_output=True) if not candidate_removed else None
        if removed is not None and removed.returncode:
            print(f'[ratchet-hashes] WARNING candidate cleanup failed: {candidate}: ' +
                  removed.stderr.decode(errors='replace').strip(), file=sys.stderr)
        # A failed add may have left only the empty directory, not a worktree.
        if candidate.exists() and not (candidate / '.git').exists():
            shutil.rmtree(candidate)
        if not parent_existed:
            try: parent.rmdir()
            except OSError: pass
    post_fold = head
    folded_paths = []
    if fold and before != after:
        try:
            parents_before = subprocess.check_output(['git', 'rev-list', '--parents', '-n', '1', head], text=True).split()[1:]
            subprocess.run(['git', 'commit', '--amend', '--no-edit', '--only', '--', str(BASELINE)], check=True, stdout=sys.stderr)
            post_fold = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
            folded_paths = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', head, post_fold], text=True).splitlines()
            parents_after = subprocess.check_output(['git', 'rev-list', '--parents', '-n', '1', post_fold], text=True).split()[1:]
            if folded_paths != [str(BASELINE)] or parents_before != parents_after:
                raise ValueError('amend changed files or parents beyond the verified baseline')
            clean()
            committed = subprocess.check_output(['git', 'show', f'HEAD:{BASELINE}'])
            if committed != after:
                raise ValueError('amended baseline does not match verified bytes')
            mode_before = subprocess.check_output(['git', 'ls-tree', head, '--', str(BASELINE)]).split()[0]
            mode_after = subprocess.check_output(['git', 'ls-tree', post_fold, '--', str(BASELINE)]).split()[0]
            if mode_before != mode_after:
                raise ValueError('amend changed baseline file mode')
        except BaseException:
            current = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
            print(f'[ratchet-hashes] FOLD_REFUSED preFoldSha={head} postFoldSha={current}', file=sys.stderr)
            subprocess.run(['git', 'diff', '--stat', head, 'HEAD'], stdout=sys.stderr)
            subprocess.run(['git', 'diff', '--stat', 'HEAD', '--', str(BASELINE)], stdout=sys.stderr)
            raise
    receipt = {'status': 'verified', 'baseSha': base, 'preFoldSha': head, 'postFoldSha': post_fold,
               'foldedPaths': folded_paths, 'changedCoverageFiles': changed_coverage,
               'baselineSha256Before': hashlib.sha256(before).hexdigest(),
               'baselineSha256After': hashlib.sha256(after).hexdigest(),
               'elapsedSeconds': round(time.monotonic() - started, 3)}
    print('RATCHET_REFRESH_RECEIPT ' + json.dumps(receipt, separators=(',', ':')))


if __name__ == '__main__':
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, interrupted)
    try:
        main()
    except Exception as error:
        print(f'[ratchet-hashes] refuse: {error}', file=sys.stderr)
        sys.exit(1)

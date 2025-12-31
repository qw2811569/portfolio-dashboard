#!/usr/bin/env python3
"""Seal reviewed local artifacts into a new root-owned content-addressed tree.

No units installed, no task start, no credentials, and no runner registration.
The caller supplies the independent review's exact source and Worker digests.
"""

import argparse
import sys
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import stat
import tarfile
import tempfile
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree, tree_digest


FILES = ['ci-task.py', 'egress-proxy.py', 'egress-policy.json', 'ci_artifacts.py', 'ci_resources.py',
         'prepare-ci-task.py', 'run-ci-task.py', 'install-ci-services.py',
         'cleanup-ci-task.py', 'root-proof-driver.py', 'root-proof-probe.py',
         'runner-release-watch.py', 'runner-version.json',
         'jcv-ci-task.service.in', 'jcv-ci-egress.socket.in', 'jcv-ci-egress.service.in',
         'jcv-ci-release-watch.service.in', 'jcv-ci-release-watch.timer.in',
         # Persistent root fence, gateway/reconciler, resident watchdog and their units.
         'ci_fence.py', 'staging-ci-reconcile.py', 'staging-ci-watchdog.py', 'queue-root-request.py',
         'jcv-ci-reconcile.service.in', 'jcv-ci-reconcile.timer.in', 'jcv-ci-watchdog.service.in',
         'jcv-ci-heavy.tmpfiles.in']
PARENT = Path('/opt/jcv-ci/artifacts')


def checked(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('reviewed artifact bytes differ')
    return data


def extract(data, root):
    root.mkdir(mode=0o755)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        # Python data filter ignores archive owner and rejects escaping links
        # and special files. A root caller creates fresh root-owned entries.
        archive.extractall(root, filter='data')
    for entry in [root, *root.rglob('*')]:
        if not entry.is_symlink():
            os.chmod(entry, stat.S_IMODE(entry.lstat().st_mode) & ~0o022)


def build(args):
    if os.geteuid() != 0:
        raise ValueError('root artifact builder required')
    approval_bytes = checked(args.sources, args.sources_sha256)
    approved = json.loads(approval_bytes)
    builder = checked(Path(__file__), approved['deploy/actions-runner/build-ci-bundle.py'])
    inputs = {}
    for name in FILES:
        key = 'deploy/actions-runner/' + name
        inputs[name] = checked(args.checkout / key, approved[key])
    inputs['with-heavy-slot.py'] = checked(args.checkout / 'scripts/with-heavy-slot.py',
                                         approved['scripts/with-heavy-slot.py'])
    version = json.loads(inputs['runner-version.json'])
    runner_bytes = checked(args.runner, version['packageSha256'])
    node_bytes = checked(args.node, version['nodeSha256'])
    worker = checked(args.worker, args.worker_sha256)
    PARENT.mkdir(parents=True, exist_ok=True, mode=0o755)
    assert_root_tree(PARENT)
    staging = Path(tempfile.mkdtemp(prefix='.new-', dir=PARENT))
    try:
        for name, data in inputs.items():
            path = staging / name
            path.write_bytes(data)
            os.chmod(path, 0o644)
        extract(runner_bytes, staging / 'runner')
        node_container = staging / 'node-archive'
        extract(node_bytes, node_container)
        entries = list(node_container.iterdir())
        if len(entries) != 1 or entries[0].name != 'node-v' + version['nodeVersion'] + '-linux-x64':
            raise ValueError('unexpected Node runtime layout')
        entries[0].rename(staging / 'node')
        node_container.rmdir()
        (staging / 'runner/bin/Runner.Worker.dll').write_bytes(worker)
        os.chmod(staging / 'runner/bin/Runner.Worker.dll', 0o644)
        os.chmod(staging, 0o755)
        assert_root_tree(staging)
        manifest = {'schemaVersion': 1, 'sourceApprovalSha256': args.sources_sha256,
                    'builderSha256': hashlib.sha256(builder).hexdigest(),
                    'runnerVersion': version,
                    'files': {name: {'sha256': hashlib.sha256(data).hexdigest()}
                              for name, data in inputs.items()},
                    'workerSha256': args.worker_sha256,
                    'runtimeDigests': {name: tree_digest(staging / name) for name in ['runner', 'node']}}
        body = json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode() + b'\n'
        address = hashlib.sha256(body).hexdigest()
        (staging / 'manifest.json').write_bytes(body)
        os.chmod(staging / 'manifest.json', 0o644)
        target = PARENT / address
        if target.exists():
            raise ValueError('artifact already exists; do not overwrite')
        staging.rename(target)
        return {'bundle': str(target), 'manifestSha256': address,
                'runtimeDigests': manifest['runtimeDigests'], 'unitsInstalled': False,
                'registered': False, 'started': False}
    finally:
        if staging.exists():
            shutil.rmtree(staging)  # Only this builder's unsealed fresh directory.


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['checkout', 'sources', 'runner', 'node', 'worker']:
        parser.add_argument('--' + name, type=Path, required=True)
    parser.add_argument('--sources-sha256', required=True)
    parser.add_argument('--worker-sha256', required=True)
    print(json.dumps(build(parser.parse_args()), indent=2))

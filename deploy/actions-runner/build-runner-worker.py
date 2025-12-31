#!/usr/bin/env python3
"""Build the pinned Worker using reviewed NuGet locks and source provenance.

No downloads, registration, root installation, or package replacement. Keep the
pristine and patched outputs separate; ship only an independently reviewed DLL.
"""

import argparse
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile


HERE = Path(__file__).resolve().parent


def build(args):
    version = json.loads((HERE / 'runner-version.json').read_text())
    source_bytes = args.archive.read_bytes()
    if hashlib.sha256(source_bytes).hexdigest() != version['sourceSha256']:
        raise ValueError('source archive mismatch')
    if set(version['lockDigests']) != {'Sdk', 'Runner.Sdk', 'Runner.Common', 'Runner.Worker'}:
        raise ValueError('reviewed lock digests required')
    args.output.mkdir(parents=True, exist_ok=False)
    with tarfile.open(fileobj=io.BytesIO(source_bytes)) as archive:
        archive.extractall(args.output / 'source', filter='data')
    root = next((args.output / 'source').iterdir())
    env = {**os.environ, 'DOTNET_CLI_TELEMETRY_OPTOUT': '1'}
    actual = subprocess.check_output([str(args.dotnet), '--version'], cwd=root / 'src',
                                     text=True, env=env).strip()
    if actual != version['sdkVersion']:
        raise ValueError('SDK version mismatch')
    for project, expected in version['lockDigests'].items():
        lock = args.locks / project / 'packages.lock.json'
        lock_bytes = lock.read_bytes()
        if hashlib.sha256(lock_bytes).hexdigest() != expected:
            raise ValueError('reviewed dependency lock mismatch')
        (root / 'src' / project / 'packages.lock.json').write_bytes(lock_bytes)
    constants = (
        'namespace GitHub.Runner.Sdk { public static class BuildConstants { '
        'public static class Source { public static readonly string CommitHash="' + version['commit'] + '"; } '
        'public static class RunnerPackage { public static readonly string PackageName="linux-x64"; '
        'public static readonly string Version="' + version['version'] + '"; } } }\n')
    (root / 'src/Runner.Sdk/BuildConstants.cs').write_text(constants)
    patch_receipt = None
    if not args.pristine:
        spec = importlib.util.spec_from_file_location('runner_patch', HERE / 'patch-runner-admission.py')
        patch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(patch)
        patch_receipt = patch.apply(root)
    project = root / 'src/Runner.Worker/Runner.Worker.csproj'
    properties = ['-p:PackageRuntime=linux-x64', '-p:Version=' + version['version'],
                  '-p:SourceRevisionId=' + version['commit'],
                  '-p:PathMap=' + str(root.resolve()) + '=/jcv-actions-runner',
                  '-p:EnableSourceControlManagerQueries=false', '-p:EnableSourceLink=false']
    restore = [str(args.dotnet), 'restore', str(project), '-r', 'linux-x64',
               '--locked-mode', *properties]
    subprocess.run(restore, env=env, check=True)
    publish = args.output.resolve() / 'publish'
    command = [str(args.dotnet), 'publish', str(project), '-c', 'Release',
               '-r', 'linux-x64', '--no-restore', *properties, '-o', str(publish)]
    subprocess.run(command, env=env, check=True)
    receipt = {'version': version, 'pristine': args.pristine, 'patch': patch_receipt,
               'restoreCommand': restore, 'buildCommand': command,
               'workerSha256': hashlib.sha256((publish / 'Runner.Worker.dll').read_bytes()).hexdigest(),
               'registered': False, 'rootInstalled': False}
    (args.output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, required=True)
    parser.add_argument('--dotnet', type=Path, required=True)
    parser.add_argument('--locks', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--pristine', action='store_true')
    print(json.dumps(build(parser.parse_args()), indent=2))

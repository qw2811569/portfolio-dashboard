#!/usr/bin/env python3
"""Read-only native package evidence; never grants a CI job package privileges."""
import datetime
import email.utils
import hashlib
import json
import os
import pathlib
import socket
import subprocess
import sys

EXPECTED = 'de2fd5e992fd78faefcdc398b1b8cd6beffc47e68f5bd5d6e4fcef450fb2c3f2'
APT_ARGV = ['apt-get', '--no-upgrade', 'install', '-y', '--no-install-recommends']


def environment_evidence():
    paths = {pathlib.Path(name) for name in [
        '/var/lib/dpkg/status', '/var/lib/dpkg/arch', '/etc/os-release',
        '/etc/apt/sources.list', '/etc/apt/preferences', '/etc/apt/apt.conf',
        '/opt/jcv-ci/packages.json', '/opt/jcv-ci/sudo-deps-check.py',
        '/opt/jcv-ci/dpkg-freeze.txt', '/var/log/jcv-ci-bootstrap.log',
    ]}
    errors, hashes, dates = {}, {}, {}
    for directory in ['/etc/apt/sources.list.d', '/etc/apt/preferences.d',
                      '/etc/apt/apt.conf.d', '/var/lib/apt/lists']:
        parent = pathlib.Path(directory)
        try:
            members = list(parent.iterdir())
            hashes[directory] = {'members': sorted(path.name for path in members)}
            for path in members:
                if path.is_file() and path.name != 'lock':
                    paths.add(path)
        except FileNotFoundError:
            hashes[directory] = {'missing': True}
        except OSError as error:
            errors[directory] = type(error).__name__
    for path in sorted(paths):
        try:
            data = path.read_bytes()
            hashes[str(path)] = {'sha256': hashlib.sha256(data).hexdigest()}
            if path.name.endswith('_InRelease'):
                values = [line[6:] for line in data.decode().splitlines() if line.startswith('Date: ')]
                dates[str(path)] = [email.utils.parsedate_to_datetime(value).astimezone(
                    datetime.timezone.utc).strftime('%Y-%m-%d(%a) %H:%M:%S UTC') for value in values]
        except FileNotFoundError:
            hashes[str(path)] = {'missing': True}
        except (OSError, ValueError, UnicodeError) as error:
            errors[str(path)] = type(error).__name__
    return {'environmentHashes': hashes, 'environmentReadErrors': errors, 'aptReleaseDates': dates}


def classify_plan(text, packages, architecture):
    planned = [line.split()[1] for line in text.splitlines() if line.startswith('Inst ')]
    configured = [line.split()[1] for line in text.splitlines() if line.startswith('Conf ')]
    removed = [line.split()[1] for line in text.splitlines() if line.startswith('Remv ')]

    def approved(name):
        base, separator, arch = name.partition(':')
        return base in packages and (not separator or arch == architecture)

    return {'plannedPackages': planned, 'configuredPackages': configured,
            'removedPackages': removed,
            'outsideApprovedList': sorted({name for name in planned + configured if not approved(name)})}


def main():
    source = pathlib.Path('config/ci-webkit-packages.json').read_bytes()
    if hashlib.sha256(source).hexdigest() != EXPECTED:
        raise RuntimeError('Approved package manifest drift')
    packages = json.loads(source)
    if len(packages) != 72 or len(set(packages)) != 72:
        raise RuntimeError('Approved package count drift')
    output = pathlib.Path(os.environ['WEBKIT_PACKAGE_EVIDENCE_DIR'])
    output.mkdir(parents=True, exist_ok=True)
    freeze = subprocess.run(['dpkg-query', '-W'], capture_output=True, text=True, check=True)
    (output / 'dpkg-freeze-before.txt').write_text(freeze.stdout)
    architecture = subprocess.run(['dpkg', '--print-architecture'], capture_output=True,
                                  text=True, check=True).stdout.strip()
    apt_argv = [*APT_ARGV, *packages]
    simulation_argv = [apt_argv[0], '-s', *apt_argv[1:]]
    plan = subprocess.run(simulation_argv, capture_output=True, text=True,
                          env={**os.environ, 'LC_ALL': 'C'})
    (output / 'apt-plan-before.txt').write_text(plan.stdout + plan.stderr)
    missing = []
    for package in packages:
        status = subprocess.run(['dpkg-query', '-W', '-f=${db:Status-Status}', package],
                                capture_output=True, text=True)
        if status.returncode or status.stdout != 'installed':
            missing.append(package)
    head = subprocess.run(['git', 'rev-parse', 'HEAD'], capture_output=True, text=True)
    boot_path = pathlib.Path('/proc/sys/kernel/random/boot_id')
    try:
        boot = {'bootId': boot_path.read_text().strip()}
    except OSError as error:
        boot = {'bootReadError': type(error).__name__}
    record = {
        'checkedAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%d(%a) %H:%M:%S UTC'),
        'manifestSha256': EXPECTED, 'approvedCount': len(packages),
        'dpkgFreezeSha256': hashlib.sha256(freeze.stdout.encode()).hexdigest(),
        'aptArgv': apt_argv, 'aptSimulationArgv': simulation_argv,
        'aptSimulationExit': plan.returncode,
        **classify_plan(plan.stdout, packages, architecture),
        'missingApprovedPackages': missing, 'mutationPerformed': False,
        'architecture': architecture, **environment_evidence(),
        'runnerName': os.environ.get('RUNNER_NAME'), 'githubRunId': os.environ.get('GITHUB_RUN_ID'),
        'githubRunAttempt': os.environ.get('GITHUB_RUN_ATTEMPT'),
        'headSha': head.stdout.strip() if head.returncode == 0 else None,
        'eventHeadSha': os.environ.get('VISUAL_HEAD_SHA'), 'hostname': socket.gethostname(), **boot,
    }
    (output / 'native-package-plan.json').write_text(json.dumps(record, indent=2) + '\n')
    print(json.dumps(record, indent=2), flush=True)
    if plan.returncode:
        sys.exit('WEBKIT_PACKAGE_SIMULATION_FAILED: inspect native evidence; no installation')
    if record['environmentReadErrors'] or 'bootReadError' in record:
        sys.exit('WEBKIT_PACKAGE_EVIDENCE_INCOMPLETE: inspect native evidence; no installation')
    if record['removedPackages'] or record['outsideApprovedList']:
        sys.exit('WEBKIT_PACKAGE_SCOPE_BLOCKED: read-only plan requires operator review; no installation')
    if missing:
        sys.exit('WEBKIT_BOOTSTRAP_REQUIRED: approved dependencies missing; no installation')


if __name__ == '__main__':
    main()

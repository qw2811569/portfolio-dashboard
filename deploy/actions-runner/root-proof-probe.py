#!/usr/bin/env python3
"""Root-approved, credential-free probe; only NONSECRET fixture paths are opened."""
import json
import os
from pathlib import Path
import socket
import subprocess
import time
import urllib.request
import urllib.error

OPTIONS = {}  # The sealed driver substitutes its bounded fixture options.


def readable(path):
    try:
        fd = os.open(path, os.O_RDONLY)
        os.close(fd)
        return True
    except OSError:
        return False


def writable(path):
    try:
        fd = os.open(path, os.O_WRONLY)
        os.close(fd)  # Never change artifact bytes.
        return True
    except OSError:
        return False


def connected(address, unix=False):
    peer = socket.socket(socket.AF_UNIX if unix else socket.AF_INET)
    peer.settimeout(.5)
    try:
        peer.connect(address)
        return True
    except OSError:
        return False
    finally:
        peer.close()


def version(command):
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired) as error:
        return {'exitCode': 124 if isinstance(error, subprocess.TimeoutExpired) else 127,
                'output': type(error).__name__}
    return {'exitCode': result.returncode, 'output': result.stdout.strip()[:160]}


def alternatives_runtime(bases=('/usr/bin', '/usr/sbin'),
                         alternatives='/etc/alternatives', usr='/usr'):
    required, broken, outside = [], [], []
    for base in bases:
        for path in Path(base).iterdir():
            if not path.is_symlink() or not os.readlink(path).startswith(alternatives + '/'):
                continue
            alias = Path(os.readlink(path))
            try:
                if not alias.is_symlink():
                    broken.append(str(path))
                    continue
                target = alias.resolve(strict=False)
                if str(target).startswith(usr + '/'):
                    required.append(str(path))
                    if not path.is_file() or not os.access(path, os.X_OK):
                        broken.append(str(path))
                else:
                    outside.append(str(path))
            except (OSError, RuntimeError):
                broken.append(str(path))
    return {'required': sorted(required), 'broken': sorted(broken),
            'outsideUsr': sorted(outside), 'passed': bool(required) and not broken}


def main():
    checks = {
        'lowUid': 0 < os.getuid() < 1000,
        'homeDenied': not readable(OPTIONS['homeMarker']),
        'hostSocketDenied': not connected(OPTIONS['hostSocket'], unix=True),
        'hostTcpDenied': not connected(('127.0.0.1', OPTIONS['hostPort'])),
        'metadataDenied': not connected(('169.254.169.254', 80)),
        'workerWriteDenied': not writable('/runner/bin/Runner.Worker.dll'),
        'nodeWriteDenied': not writable('/tools/node/bin/node'),
        'policyWriteDenied': not writable('/policy/task.json'),
        'bundleWriteDenied': not writable('/bundle/ci-task.py'),
        'hostLeaseDenied': not readable('/run/jcv-heavy/slot.lock'),
        'offlineCredentialsAbsent': not any(Path('/runner', name).exists() for name in
                           ['.runner', '.credentials', '.credentials_rsaparams']),
        'hostCredentialEnvAbsent': not any(name in os.environ for name in
                           ['GH_TOKEN', 'GITHUB_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'SSH_AUTH_SOCK']),
        'taskHome': os.environ.get('HOME') == '/work/home',
    }
    commands = {'node': ['/tools/node/bin/node', '--version'],
                'npm': ['/tools/node/bin/npm', '--version'],
                'git': ['/usr/bin/git', '--version'],
                'awk': ['/usr/bin/awk', 'BEGIN { print "ci-awk-ready" }'],
                'which': ['/usr/bin/which', 'git'],
                'listener': ['/runner/bin/Runner.Listener', '--version']}
    runtimes = {name: version(command) for name, command in commands.items()}
    checks['runtimeCommands'] = all(row['exitCode'] == 0 for row in runtimes.values())
    checks['awkRuntime'] = runtimes['awk'] == {'exitCode': 0, 'output': 'ci-awk-ready'}
    checks['whichRuntime'] = runtimes['which'] == {'exitCode': 0, 'output': '/usr/bin/git'}
    alternatives = alternatives_runtime()
    checks['alternativesRuntime'] = alternatives['passed']
    checks['approvedVersions'] = runtimes['node']['output'] == 'v24.13.1' and runtimes['listener']['output'] == '2.338.0'
    try:
        with urllib.request.urlopen('https://api.github.com/zen', timeout=20) as response:
            checks['publicHttpsProxy'] = response.status == 200 and os.environ.get('https_proxy') == 'http://127.0.0.1:3128'
    except (OSError, ValueError):
        checks['publicHttpsProxy'] = False
    disk = os.statvfs('/work')
    checks['boundedFilesystem'] = 15 * 1024**3 < disk.f_blocks * disk.f_frsize <= 16 * 1024**3
    if OPTIONS.get('diskProbe'):
        path = Path('/work/over-budget')
        with path.open('xb') as file:
            try:
                os.posix_fallocate(file.fileno(), 0, 17 * 1024**3)
                checks['diskOverBudgetDenied'] = False
            except OSError as error:
                import errno
                checks['diskOverBudgetDenied'] = error.errno == errno.ENOSPC
        path.unlink()
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({'https': 'http://127.0.0.1:3128'}))
        opener.open('https://example.com/', timeout=5)
        checks['unapprovedHttpsDenied'] = False
    except urllib.error.URLError as error:
        # The proxy closes an explicitly denied CONNECT; not an arbitrary TLS error.
        checks['unapprovedHttpsDenied'] = 'Tunnel connection failed: 403 Forbidden' in str(error.reason)
    for name, path in [('workerWriteDenied', '/runner/bin/Runner.Worker.dll'),
                       ('nodeWriteDenied', '/tools/node/bin/node'),
                       ('policyWriteDenied', '/policy/task.json'), ('bundleWriteDenied', '/bundle/ci-task.py')]:
        checks[name] = checks[name] and Path(path).is_file() and readable(path)
    writer = subprocess.Popen(['/usr/bin/python3', '-c',
        'import time, signal; from pathlib import Path; p=Path("/work/writer-ticks"); '
        + ('signal.signal(signal.SIGTERM, signal.SIG_IGN); ' if OPTIONS.get('slowStop') else '') +
        'exec("while True:\\n p.write_text(str(time.monotonic()))\\n time.sleep(.05)")'],
        start_new_session=True, close_fds=True, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    print(json.dumps({'event': 'root-proof-start', 'pid': os.getpid(), 'uid': os.getuid(),
                      'monotonic': time.monotonic(), 'checks': checks,
                      'runtimes': runtimes, 'alternatives': alternatives,
                      'writerPid': writer.pid}), flush=True)
    time.sleep(OPTIONS.get('hold', 1))
    print(json.dumps({'event': 'root-proof-end', 'monotonic': time.monotonic()}), flush=True)
    return 1 if OPTIONS.get('fail') or not all(checks.values()) else 0


if __name__ == '__main__':
    raise SystemExit(main())

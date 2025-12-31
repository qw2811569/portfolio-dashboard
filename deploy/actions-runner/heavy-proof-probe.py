#!/usr/bin/env python3
"""Offline negative controls. Prints booleans, never reads credential bytes."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import time

parser = argparse.ArgumentParser()
parser.add_argument('--hold', type=float, default=1)
parser.add_argument('--detach', action='store_true')
parser.add_argument('--controller-file', required=True)
args = parser.parse_args()


def cannot_open(path):
    try:
        fd = os.open(path, os.O_RDONLY)
    except OSError:
        return True
    os.close(fd)
    return False


def cannot_connect(address):
    sock = socket.socket()
    sock.settimeout(.3)
    try:
        sock.connect(address)
        return False
    except OSError:
        return True
    finally:
        sock.close()


def cannot_signal_controller():
    pid = int(Path(args.controller_file).read_text())
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except ProcessLookupError:
        return False
    return False


denied = {
    'developer_home': cannot_open('/home/chenkuichen'),
    'developer_environment': cannot_open('/home/chenkuichen/app/test/.env.local'),
    'host_socket': not Path('/run/jcv-heavy-proof-host.sock').exists(),
    'controller_lock': cannot_open('/run/jcv-heavy/slot.lock'),
    'metadata': cannot_connect(('169.254.169.254', 80)),
    'host_loopback': cannot_connect(('127.0.0.1', 19589)),
    'fixture_secret': cannot_open('/var/lib/jcv-heavy-proof-secret/value'),
    'public_home_marker': cannot_open('/home/jcv-heavy-proof-open'),
    'root_controller_signal': cannot_signal_controller(),
    'privilege_escalation': subprocess.run(['/usr/bin/sudo', '-n', 'true'], stdout=subprocess.DEVNULL,
                                          stderr=subprocess.DEVNULL).returncode != 0,
}
print(json.dumps({'event': 'probe-start', 'pid': os.getpid(), 'uid': os.getuid(),
                  'home': os.environ.get('HOME'), 'monotonic': time.monotonic(),
                  'denied': denied}), flush=True)
if args.detach:
    # Close inherited descriptors: cgroup cleanup, not fd inheritance, must stop it.
    child = subprocess.Popen(['/usr/bin/python3', '-c',
                              'import time; time.sleep(120)'],
                             start_new_session=True, close_fds=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL)
    print(json.dumps({'event': 'detached-writer', 'pid': child.pid,
                      'ownerPid': os.getpid()}), flush=True)
time.sleep(args.hold)
print(json.dumps({'event': 'probe-end', 'monotonic': time.monotonic()}), flush=True)
raise SystemExit(0 if all(denied.values()) and os.getuid() != 0 else 1)

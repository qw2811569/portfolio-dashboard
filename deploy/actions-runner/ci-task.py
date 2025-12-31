#!/usr/bin/env python3
"""Entrypoint inside the root-provisioned low-UID task, never a host launcher."""

import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time


def main():
    config = json.loads(Path('/policy/task.json').read_text())
    env = {
        'HOME': '/work/home', 'PATH': '/tools/node/bin:/usr/bin:/bin',
        'LANG': 'C.UTF-8', 'TZ': 'Asia/Taipei', 'TMPDIR': '/work/tmp', 'CI': 'true',
        'DOTNET_CLI_TELEMETRY_OPTOUT': '1', 'DOTNET_CLI_HOME': '/work/home/.dotnet',
        'GOMAXPROCS': '4',
    }
    for name in ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']:
        env[name] = 'http://127.0.0.1:3128'
    env['NO_PROXY'] = env['no_proxy'] = 'localhost,127.0.0.1,::1'
    Path(env['HOME']).mkdir(parents=True, exist_ok=True)
    Path(env['TMPDIR']).mkdir(mode=0o700, parents=True, exist_ok=True)
    relay = subprocess.Popen(['/usr/bin/python3', '/bundle/egress-proxy.py', '--relay'],
                             env=env)
    try:
        for _ in range(100):
            try:
                with socket.create_connection(('127.0.0.1', 3128), timeout=0.1):
                    break
            except OSError:
                if relay.poll() is not None:
                    raise RuntimeError('relay failed')
                time.sleep(0.02)
        else:
            raise RuntimeError('relay not ready')
        if config['mode'] == 'ci':
            command = ['/runner/bin/Runner.Listener', 'run', '--once']
            os.chdir('/runner')
            # Listener is systemd's main PID: its exit immediately triggers the
            # service's control-group cleanup. No run-helper auto-update restart.
            os.execve(command[0], command, env)
        elif config['mode'] == 'agent-proof':
            # Root-approved proof only; no Pi shell or user-provided command here.
            command = ['/usr/bin/python3', '/policy/probe.py']
            cwd = '/work'
        else:
            raise ValueError('unapproved task mode')
        child = subprocess.Popen(command, cwd=cwd, env=env)
        def cancelled(signum, _frame):
            child.send_signal(signum)
        for signum in [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]:
            signal.signal(signum, cancelled)
        return child.wait()
    finally:
        relay.terminate()
        try:
            relay.wait(timeout=3)
        except subprocess.TimeoutExpired:
            relay.kill()
            relay.wait()


if __name__ == '__main__':
    sys.exit(main())

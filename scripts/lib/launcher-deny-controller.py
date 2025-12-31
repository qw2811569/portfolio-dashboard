#!/usr/bin/python3
"""Native witness signal controller, separate from the read-only oracle.
Only a process in the declared synthetic worker pidns or its verified privileged
ancestor chain can be signalled. No command execution, files or arbitrary kill API.
"""
import json
import os
from pathlib import Path
import signal
import sys

if len(sys.argv) != 5:
    raise SystemExit('CONTROLLER_USAGE')
spec = json.loads(Path(sys.argv[1]).read_text())
pid, sig = int(sys.argv[2]), sys.argv[3]
namespace = sys.argv[4]
if sig not in ('STOP', 'CONT', 'TERM', 'KILL') or not namespace.startswith('pid:['):
    raise SystemExit('CONTROLLER_USAGE')
if namespace in (os.readlink('/proc/self/ns/pid'), os.readlink('/proc/1/ns/pid')):
    raise SystemExit('CONTROLLER_HOST_NAMESPACE_FORBIDDEN')
root = Path(spec['fixtureRoot'])
if (not root.is_absolute() or root.is_symlink() or root.stat().st_uid != spec['uid'] or
    spec['uid'] <= 0 or int(os.environ.get('SUDO_UID', '-1')) != spec['uid'] or
    root.parent.name != 'fixtures' or root.parent.parent.name != 'jcv-launcher-deny-read' or
    (root/'.JCV_SYNTHETIC_FIXTURE').read_text() != 'launcher-deny-read-v1\n'):
    raise SystemExit('CONTROLLER_FIXTURE_UNSAFE')
# Require a fixture member before accepting even an in-namespace signal.
fixture_member = False
for member in Path('/proc').iterdir():
    if not member.name.isdigit():
        continue
    try:
        if os.readlink(member/'ns/pid') == namespace and os.readlink(member/'cwd') == str(root/'execution'):
            fixture_member = True
            break
    except FileNotFoundError:
        pass
if not fixture_member:
    raise SystemExit('CONTROLLER_PROCESS_OUTSIDE_FIXTURE')
proc = Path('/proc') / str(pid)
if os.readlink(proc / 'ns/pid') != namespace:
    # Only the sudo/unshare ancestor of that exact synthetic worker is eligible.
    valid = False
    for p in Path('/proc').iterdir():
        if not p.name.isdigit():
            continue
        try:
            if os.readlink(p / 'ns/pid') != namespace:
                continue
            current = int(p.name)
            while current > 1:
                if current == pid:
                    argv = (proc / 'cmdline').read_bytes().split(b'\0')
                    valid = any(str(root).encode() in arg for arg in argv) or any(b'helper.py' in arg for arg in argv)
                    break
                text = (Path('/proc') / str(current) / 'stat').read_text()
                current = int(text.split(')')[1].split()[1])
        except FileNotFoundError:
            continue
    if not valid:
        raise SystemExit('CONTROLLER_PROCESS_OUTSIDE_FIXTURE')
# unshare --pid without --fork creates a pidns for FUTURE children. This fixed
# controller stays outside the worker pidns and can address verified host PIDs.
os.kill(pid, getattr(signal, 'SIG' + sig))

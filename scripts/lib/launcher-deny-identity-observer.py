#!/usr/bin/python3
"""Native fixture controller: stop at exec after setpriv, read /proc status outside.
Not used by static/fake CI or ordinary launches. No command or generic signal API.
The observer only attaches to PID1 of the declared synthetic worker namespace.
"""
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import signal
import sys

ROOT = Path(__file__).resolve().parent
specmod = importlib.util.spec_from_file_location('oracle', ROOT/'launcher-deny-oracle.py')
oracle = importlib.util.module_from_spec(specmod)
specmod.loader.exec_module(oracle)
if len(sys.argv) != 3 or os.geteuid() != 0:
    raise SystemExit('IDENTITY_OBSERVER_USAGE')
pid = int(sys.argv[1])
spec = json.loads(Path(sys.argv[2]).read_text())
root = oracle.validate_spec(spec)
proc = Path('/proc')/str(pid)
namespace = os.readlink(proc/'ns/pid')
status = dict(line.split(':',1) for line in (proc/'status').read_text().splitlines() if ':' in line)
if (namespace == os.readlink('/proc/1/ns/pid') or status['NSpid'].split()[-1] != '1' or
    os.readlink(proc/'cwd') != str(root/'execution')):
    raise SystemExit('IDENTITY_OBSERVER_OUTSIDE_FIXTURE')
libc = ctypes.CDLL(None,use_errno=True)
libc.ptrace.restype = ctypes.c_long

def ptrace(request,data=0):
    if libc.ptrace(request,pid,ctypes.c_void_p(0),ctypes.c_void_p(data)) == -1:
        raise OSError(ctypes.get_errno(),'IDENTITY_OBSERVER_PTRACE')

attached = False
try:
    ptrace(16)  # PTRACE_ATTACH, only this fixture PID1
    attached = True
    _,event = os.waitpid(pid,0)
    if not os.WIFSTOPPED(event):
        raise RuntimeError('IDENTITY_OBSERVER_STOP_MISSING')
    ptrace(0x4200,0x10 | 0x100000)  # SETOPTIONS: TRACEEXEC | EXITKILL
    print('ATTACHED',flush=True)
    ptrace(7)
    for _ in range(32):
        _,event = os.waitpid(pid,0)
        if not os.WIFSTOPPED(event):
            raise RuntimeError('IDENTITY_OBSERVER_EXEC_MISSING')
        if event >> 16 == 4 and os.readlink(proc/'exe').startswith('/usr/bin/python3'):
            observed = oracle.inspect(pid,spec)
            ptrace(17)  # DETACH; the private snapshot may now reject wrong UID.
            attached = False
            print(json.dumps(observed,sort_keys=True),flush=True)
            break
        ptrace(7)
    else:
        raise RuntimeError('IDENTITY_OBSERVER_EXEC_MISSING')
finally:
    if attached:
        # EXITKILL makes a failed observer fail closed for this synthetic pidns.
        pass

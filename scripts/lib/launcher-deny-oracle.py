#!/usr/bin/python3
"""External read-only synthetic oracle. No command, kill or write API.
Privileged invocations must run under sudo -n unshare, with a runner-owned spec.
Only synthetic fixture entries and /proc process metadata may be inspected.
"""
import json
import os
from pathlib import Path
import stat
import socket
import sys


def validate_spec(spec):
    root = Path(spec['fixtureRoot'])
    if (spec['uid'] <= 0 or not root.is_absolute() or root.is_symlink() or
        root.stat().st_uid != spec['uid'] or root.parent.name != 'fixtures' or
        root.parent.parent.name != 'jcv-launcher-deny-read' or
        spec['targets'] != [str(root/'A 中文 空白'), str(root/'B')] or
        (root/'.JCV_SYNTHETIC_FIXTURE').read_text() != 'launcher-deny-read-v1\n'):
        raise ValueError('ORACLE_SPEC_UNSAFE')
    if os.geteuid() == 0 and int(os.environ.get('SUDO_UID', '-1')) != spec['uid']:
        raise ValueError('ORACLE_CALLER_ID')
    return root


def inspect(pid, spec):
    root = validate_spec(spec)
    proc = Path('/proc') / str(int(pid))
    status = dict(line.split(':', 1) for line in (proc / 'status').read_text().splitlines() if ':' in line)
    result = {'pid': int(pid), 'status': {k: status[k].split() for k in
              ('Uid', 'Gid', 'Groups', 'CapEff', 'NSpid', 'NoNewPrivs')},
              'mountNs': os.readlink(proc / 'ns/mnt'), 'pidNs': os.readlink(proc / 'ns/pid'),
              'cwd': os.readlink(proc / 'cwd'), 'exe': os.readlink(proc / 'exe'),
              'parentPid': int((proc / 'stat').read_text().split(')')[1].split()[1]),
              'start': (proc / 'stat').read_text().split(')')[1].split()[19],
              'ttyNr': (proc / 'stat').read_text().split(')')[1].split()[4], 'fds': {}, 'masks': []}
    for fd in (proc / 'fd').iterdir():
        try:
            result['fds'][fd.name] = {'link': os.readlink(fd), 'info': (proc / 'fdinfo' / fd.name).read_text()}
        except FileNotFoundError:
            pass
    mount_rows = (proc / 'mountinfo').read_text().splitlines()
    result['mountinfo'] = mount_rows
    if os.geteuid() == 0:
        for target in spec['targets']:
            p = Path(target)
            if not (root == p or root in p.parents):
                raise ValueError('ORACLE_OUTSIDE_FIXTURE')
            view = proc / 'root' / str(p).lstrip('/')
            result['masks'].append({'path': target, 'entries': sorted(os.listdir(view)),
                                    'mode': stat.S_IMODE(view.stat().st_mode)})
    return result


def holders(namespace):
    result, unreadable = [], []
    for proc in Path('/proc').iterdir():
        if not proc.name.isdigit():
            continue
        try:
            if os.readlink(proc / 'ns/pid') == namespace or os.readlink(proc / 'ns/mnt') == namespace:
                result.append(int(proc.name))
        except FileNotFoundError:
            continue
        except PermissionError:
            unreadable.append(int(proc.name))
    return {'holders': result, 'unreadable': unreadable}

def pipe_writers(inode):
    writers, unreadable = [], []
    for proc in Path('/proc').iterdir():
        if not proc.name.isdigit():
            continue
        try:
            for fd in (proc / 'fd').iterdir():
                try:
                    if os.readlink(fd) != inode:
                        continue
                    info = (proc / 'fdinfo' / fd.name).read_text()
                    flags = int(next(line.split()[1] for line in info.splitlines() if line.startswith('flags:')), 8)
                    if flags & os.O_ACCMODE in (os.O_WRONLY, os.O_RDWR):
                        writers.append({'pid': int(proc.name), 'fd': int(fd.name)})
                except FileNotFoundError:
                    pass
        except FileNotFoundError:
            pass
        except PermissionError:
            unreadable.append(int(proc.name))
    return {'writers': writers, 'unreadable': unreadable}


def serve(spec_path):
    spec = json.loads(Path(spec_path).read_text())
    root = validate_spec(spec)
    sock = socket.socket(socket.AF_UNIX)
    sock.connect(str(root / 'oracle/root.sock'))
    stream = sock.makefile('rwb', buffering=0)
    while True:
        line = stream.readline()
        if not line:
            break
        request = json.loads(line)
        try:
            if request['op'] == 'inspect':
                value = inspect(request['pid'], spec)
            elif request['op'] == 'pipe-writers':
                value = pipe_writers(request['inode'])
            elif request['op'] == 'holders':
                value = holders(request['namespace'])
            else:
                raise ValueError('ORACLE_USAGE')
            stream.write((json.dumps({'ok': value}) + '\n').encode())
        except (OSError, ValueError) as error:
            stream.write((json.dumps({'error': str(error)}) + '\n').encode())
    stream.close()
    sock.close()


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--serve':
        serve(sys.argv[2])
        raise SystemExit(0)
    if len(sys.argv) == 4 and sys.argv[1] == '--inspect':
        print(json.dumps(inspect(int(sys.argv[2]), json.loads(Path(sys.argv[3]).read_text())), sort_keys=True))
    elif len(sys.argv) == 3 and sys.argv[1] == '--holders':
        print(json.dumps(holders(sys.argv[2]), sort_keys=True))
    else:
        raise SystemExit('ORACLE_USAGE')

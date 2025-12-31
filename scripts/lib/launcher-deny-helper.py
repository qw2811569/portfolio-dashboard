#!/usr/bin/python3
"""Fixed root helper and unprivileged PID 1 guardian.
Scope ACCIDENTAL_PATH_READ_GUARD. Stable pathname topology is required.
Topology changes can expose paths until polling detects them, with no time bound.
This does not stop sudo, host procfs, external tools, SIGSTOP or D-state stalls.
No arbitrary root command, host scratch, root rm, reaper or mount-proc.
"""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import select
import signal
import stat
import subprocess
import sys
import time

LIBC = ctypes.CDLL(None, use_errno=True)
MARKER = '.JCV_DENY_READ_MASK'
MS_RDONLY, MS_NOSUID, MS_NODEV, MS_NOEXEC, MS_REMOUNT = 1, 2, 4, 8, 32
MS_REC, MS_PRIVATE = 16384, 262144

class GuardError(Exception):
    pass


def ensure(test, reason):
    if not test:
        raise GuardError(reason)


def check_call(result, reason):
    ensure(result == 0, reason)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def ident(path):
    s = Path(path).stat()
    return [s.st_dev, s.st_ino]


def components(path):
    return [{'path': str(p), 'id': [p.lstat().st_dev, p.lstat().st_ino],
             'link': os.readlink(p) if p.is_symlink() else None}
            for p in list(reversed(Path(path).parents)) + [Path(path)]]


def checked_run_fd(plan):
    fd=anchored_directory(plan['runDir']);st=os.fstat(fd)
    ensure([st.st_dev,st.st_ino]==plan['runIdentity'] and st.st_uid==plan['uid'] and
           stat.S_IMODE(st.st_mode)==0o700,'DENY_PLAN_UNSAFE')
    return fd


def write_status(plan,**values):
    parent=checked_run_fd(plan)
    try:
        try:
            read_fd=os.open('status.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=parent)
            with os.fdopen(read_fd) as f: old=json.load(f)
        except FileNotFoundError:
            old={}
        if 'state' in values: values['phases']=old.get('phases',[])+[values['state']]
        old.update(values)
        temp='status.'+os.urandom(16).hex()+'.tmp'
        fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=parent)
        os.fchown(fd,plan['uid'],plan['gid'])
        with os.fdopen(fd,'w') as f:
            json.dump(old,f,sort_keys=True);f.flush();os.fsync(f.fileno())
        os.replace(temp,'status.json',src_dir_fd=parent,dst_dir_fd=parent)
    finally:
        os.close(parent)


def close_extra():
    # /proc remains the host view. /proc/self still identifies this process.
    for value in os.listdir('/proc/self/fd'):
        if int(value) > 2:
            try:
                os.close(int(value))
            except OSError as error:
                if error.errno != errno.EBADF:
                    raise


def anchored_directory(path):
    fd = os.open('/', os.O_PATH | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        for part in Path(path).parts[1:]:
            child = os.open(part, os.O_PATH | os.O_NOFOLLOW | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=fd)
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def mount(source, target, kind, flags, data=None):
    def raw(v):
        return v.encode() if v is not None else None
    check_call(LIBC.mount(raw(source), raw(target), raw(kind), ctypes.c_ulong(flags), raw(data)),
               'DENY_MOUNT_FAILED')


def mountinfo_fd(fd):
    text=Path('/proc/self/fdinfo/'+str(fd)).read_text()
    mid=next(line.split()[1] for line in text.splitlines() if line.startswith('mnt_id:'))
    rows=[line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()]
    row=next(row for row in rows if row[0]==mid);separator=row.index('-');st=os.fstat(fd)
    return {'id':mid,'type':row[separator+1],'flags':row[5].split(','),
            'optional':row[6:separator],'identity':[st.st_dev,st.st_ino]}


def mountinfo(path):
    fd=os.open(path,os.O_PATH|os.O_DIRECTORY|os.O_CLOEXEC)
    try: return mountinfo_fd(fd)
    finally: os.close(fd)


def verify_mask(path):
    info = mountinfo(path)
    ensure(info['type'] == 'tmpfs', 'MASK_TARGET_MISSING')
    ensure('ro' in info['flags'], 'MASK_NOT_READONLY')
    ensure(all(flag in info['flags'] for flag in ('nosuid', 'nodev', 'noexec')), 'MASK_FLAGS_MISSING')
    return info


def setup(plan):
    ensure(os.geteuid() == 0 and os.getpid() == 1, 'NAMESPACE_UNCHANGED')
    ensure(os.readlink('/proc/self/ns/mnt') != plan['parentMount'] and
           os.readlink('/proc/self/ns/pid') != plan['parentPidNs'], 'NAMESPACE_UNCHANGED')
    ensure(plan['uid'] > 0 and plan['gid'] >= 0 and int(os.environ.get('SUDO_UID', '-1')) == plan['uid'], 'DENY_CALLER_ID')
    ensure(sha(plan['helper']) == plan['helperSha256'], 'DENY_EVIDENCE_DRIFT')
    mount(None, '/', None, MS_REC | MS_PRIVATE)
    for line in Path('/proc/self/mountinfo').read_text().splitlines():
        ensure(not any(p.startswith(('shared:', 'master:')) for p in line.split()[6:line.split().index('-')]),
               'PROPAGATION_NOT_PRIVATE')
    ensure(components(plan['executionRoot']) == plan['executionComponents'], 'DENY_PATH_CHANGED')
    for target in plan['targets']:
        for rec in target['paths']:
            ensure(components(rec['path']) == rec['components'] and ident(rec['path']) == rec['id'],
                   'DENY_PATH_CHANGED')
    write_status(plan, state='NAMESPACE_READY', providerStarted=False,
                 mountNs=os.readlink('/proc/self/ns/mnt'), pidNs=os.readlink('/proc/self/ns/pid'))
    # Symlink aliases resolve to the same mountpoint; bind aliases need separate mounts.
    endpoints = sorted({str(Path(rec['path']).resolve()) for t in plan['targets'] for rec in t['paths']})
    for endpoint in endpoints:
        fd = anchored_directory(endpoint)
        try:
            s = os.fstat(fd)
            expected = next(rec['id'] for t in plan['targets'] for rec in t['paths']
                            if str(Path(rec['path']).resolve()) == endpoint)
            ensure([s.st_dev, s.st_ino] == expected, 'DENY_PATH_CHANGED')
            before_ids={line.split()[0] for line in Path('/proc/self/mountinfo').read_text().splitlines()}
            mount('jcv-deny-read', '/proc/self/fd/' + str(fd), 'tmpfs', MS_NOSUID | MS_NODEV | MS_NOEXEC,
                  'mode=000,size=4k')
            after_ids={line.split()[0] for line in Path('/proc/self/mountinfo').read_text().splitlines()}
            new_ids=after_ids-before_ids
            ensure(len(new_ids)==1,'MASK_TARGET_MISSING')
        finally:
            os.close(fd)
        # Reopen the new mounted root. The old FD refers to the covered original tree.
        new_fd = anchored_directory(endpoint)
        try:
            new_info=mountinfo_fd(new_fd)
            ensure(new_info['id'] in new_ids and new_info['type']=='tmpfs' and stat.S_IMODE(os.fstat(new_fd).st_mode)==0, 'DENY_PATH_CHANGED')
            marker_fd = os.open(MARKER, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                0o400, dir_fd=new_fd)
            with os.fdopen(marker_fd, 'wb') as f:
                f.write(b'JCV deny-read dispatch mask; this is not an empty directory.\n')
            mount(None, '/proc/self/fd/' + str(new_fd), None,
                  MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV | MS_NOEXEC)
        finally:
            os.close(new_fd)
    masked = []
    for target in plan['targets']:
        for rec in target['paths']:
            info = verify_mask(rec['path'])
            ensure(os.listdir(rec['path']) == [MARKER], 'MASK_MARKER_MISSING')
            masked.append({'path': rec['path'], 'components': components(rec['path']), 'mount': info})
    plan['masked'] = masked
    write_status(plan, state='MASKED', masks=masked)
    # A root-written post-mask plan is still only metadata, never protected contents.
    drop_plan = Path(plan['runDir']) / 'masked.json'
    run_fd=checked_run_fd(plan)
    fd = os.open('masked.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o400, dir_fd=run_fd)
    os.close(run_fd)
    os.fchown(fd, plan['uid'], plan['gid'])
    with os.fdopen(fd, 'w') as f:
        json.dump(plan, f)
    os.chdir(plan['executionRoot'])
    close_extra()
    groups = ['--groups', ','.join(map(str, plan['groups']))] if plan['groups'] else ['--clear-groups']
    os.execv('/usr/bin/setpriv', ['/usr/bin/setpriv', '--reuid', str(plan['uid']), '--regid', str(plan['gid']),
             *groups, '--inh-caps=-all', '--ambient-caps=-all',
             '/usr/bin/python3', '-I', plan['helper'], '--guardian', str(drop_plan)])


def guardian(plan):
    ensure(os.getpid() == 1, 'NAMESPACE_UNCHANGED')
    check_call(LIBC.prctl(1, signal.SIGKILL, 0, 0, 0), 'DENY_PDEATHSIG')
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    ensure(list(map(int, status['Uid'].split())) == [plan['uid']] * 4, 'UID_NOT_RESTORED')
    ensure(list(map(int, status['Gid'].split())) == [plan['gid']] * 4, 'GID_NOT_RESTORED')
    ensure(sorted(map(int, status['Groups'].split())) == sorted(plan['groups']), 'GROUPS_NOT_RESTORED')
    ensure(int(status['CapEff'], 16) == 0 and int(status['CapInh'], 16) == 0 and
           int(status['CapAmb'], 16) == 0, 'CAPABILITIES_NOT_CLEARED')
    env_path = Path(plan['runDir']) / 'env.json'
    run_fd = anchored_directory(plan['runDir'])
    ensure([os.fstat(run_fd).st_dev, os.fstat(run_fd).st_ino] == plan['runIdentity'] and
           components(plan['runDir']) == plan['runComponents'], 'DENY_ENV_ENVELOPE')
    try:
        fd = os.open('env.json', os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=run_fd)
    except OSError:
        raise GuardError('DENY_ENV_ENVELOPE') from None
    with os.fdopen(fd) as f:
        s = os.fstat(f.fileno())
        ensure(stat.S_ISREG(s.st_mode) and s.st_uid == plan['uid'] and
               stat.S_IMODE(s.st_mode) == 0o600 and [s.st_dev, s.st_ino] == plan['envIdentity'] and
               s.st_size == plan['envSize'], 'DENY_ENV_ENVELOPE')
        env = json.load(f)
    os.unlink('env.json', dir_fd=run_fd)
    os.close(run_fd)
    ensure(set(env) <= {'HOME', 'PATH', 'LANG', 'TMPDIR', 'CODEX_HOME'}, 'DENY_ENV_UNSAFE')
    import pwd
    ensure(env['HOME'] == pwd.getpwuid(plan['uid']).pw_dir, 'DENY_ENV_HOME')
    ensure(env['PATH'] == str(Path(plan['profile']['node']).parent) + ':/usr/local/bin:/usr/bin:/bin', 'DENY_ENV_PATH')
    os.chdir(plan['executionRoot'])
    close_extra()
    ensure(components(plan['executionRoot']) == plan['executionComponents'], 'DENY_PATH_CHANGED')
    for rec in plan['masked']:
        ensure(verify_mask(rec['path']) == rec['mount'] and components(rec['path']) == rec['components'],
               'DENY_PATH_CHANGED')
        for action in (lambda: os.listdir(rec['path']), lambda: os.open(rec['path'] + '/jcv-deny-probe', os.O_RDONLY)):
            try:
                value = action()
                if isinstance(value, int):
                    os.close(value)
                raise GuardError('DENY_PATH_READABLE')
            except OSError as error:
                ensure(error.errno == errno.EACCES, 'DENY_NOT_EACCES')
    lifeline = select.poll()
    lifeline.register(0, select.POLLIN | select.POLLHUP | select.POLLERR)
    write_status(plan, state='PRIVILEGE_DROPPED')
    ensure(not lifeline.poll(0), 'ORPHANED_BEFORE_PROVIDER')
    ensure(sha(plan['composedBrief']) == plan['composedBriefSha256'], 'DENY_BRIEF_MISMATCH')
    interrupted = []
    for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(s, lambda sig, _f: interrupted.append(sig))
    provider = subprocess.Popen(plan['providerArgv'], stdin=subprocess.PIPE, env=env, close_fds=True)
    plan['providerActuallyStarted'] = True
    brief_data = memoryview(Path(plan['composedBrief']).read_bytes())
    input_fd = provider.stdin.fileno()
    os.set_blocking(input_fd, False)
    write_status(plan, state='PROVIDER_RUNNING', providerStarted=True, providerPid=provider.pid)
    reason, tainted, rc = 'PROVIDER_EXIT', False, 3
    try:
        while True:
            if lifeline.poll(100):
                reason, rc = 'LIFELINE_CLOSED', 143
                break
            if interrupted:
                reason, rc = 'SIGNAL', 128 + interrupted[0]
                break
            try:
                for rec in plan['masked']:
                    if components(rec['path']) != rec['components'] or verify_mask(rec['path']) != rec['mount']:
                        raise GuardError('MASK_DETACHED')
                if components(plan['executionRoot']) != plan['executionComponents']:
                    raise GuardError('MASK_DETACHED')
            except (GuardError, FileNotFoundError):
                reason, tainted, rc = 'MASK_DETACHED', True, 3
                break
            except (OSError, StopIteration):
                reason, tainted, rc = 'MASK_UNVERIFIABLE', True, 3
                break
            value = provider.poll()
            if value is not None:
                rc = value if value >= 0 else 128 - value
                break
            # Never block PID 1 in a write to an unresponsive provider's stdin.
            if input_fd is not None:
                try:
                    count = os.write(input_fd, brief_data[:4096])
                    brief_data = brief_data[count:]
                    if not brief_data:
                        provider.stdin.close()
                        input_fd = None
                except BlockingIOError:
                    pass
                except BrokenPipeError:
                    provider.stdin.close()
                    input_fd = None
            # Reap adopted orphans; Popen keeps ownership of its direct child.
            # waitid WNOWAIT avoids stealing that child's exit code.
            while True:
                info = os.waitid(os.P_ALL, 0, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                if info is None or info.si_pid == provider.pid:
                    break
                os.waitpid(info.si_pid, os.WNOHANG)
    finally:
        write_status(plan, state='FAILED' if tainted or rc else 'EXITED', reason=reason,
                     tainted=tainted, providerStarted=True, providerExit=rc, cleanup='PIDNS_EXIT_PENDING')
        if tainted and plan.get('delivery'):
            p = Path(plan['delivery'])
            original = p.read_bytes() if p.exists() else b''
            p.write_bytes(('TAINTED: ' + reason + '; DO NOT CONSUME\n').encode() + original)
        # PID 1 only, in our checked new pidns. All descendants, including setsid,
        # receive TERM; exiting PID 1 makes the kernel kill every remaining member.
        try:
            os.kill(-1, signal.SIGTERM)
        except ProcessLookupError:
            # ESRCH means PID1 is already alone: successful cleanup, not taint.
            pass
        until = time.monotonic() + 2
        while time.monotonic() < until:
            try:
                os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                break
            time.sleep(0.02)
    return rc


def main():
    if len(sys.argv)==2 and sys.argv[1] in ('--help','-h'):
        print(__doc__)
        return 0
    plan = None
    try:
        ensure(len(sys.argv) == 3 and sys.argv[1] in ('--setup', '--guardian'), 'DENY_HELPER_USAGE')
        path = Path(sys.argv[2])
        ensure(path.is_absolute() and not path.is_symlink(), 'DENY_PLAN_UNSAFE')
        plan = json.loads(path.read_text())
        ensure(path.parent == Path(plan['runDir']) and path.stat().st_uid == plan['uid'] and
               stat.S_IMODE(path.stat().st_mode) == 0o400, 'DENY_PLAN_UNSAFE')
        if sys.argv[1] == '--setup':
            setup(plan)
            return 3
        return guardian(plan)
    except (GuardError, OSError, ValueError, KeyError, StopIteration) as error:
        reason = str(error) if isinstance(error, GuardError) else ('DENY_PATH_CHANGED' if sys.argv[1]=='--setup' else 'MASK_UNVERIFIABLE')
        if plan and (os.geteuid() == plan.get('uid') or (os.geteuid() == 0 and int(os.environ.get('SUDO_UID', '-1')) == plan.get('uid'))):
            write_status(plan, state='FAILED', reason=reason, providerStarted=plan.get('providerActuallyStarted', False), tainted=plan.get('providerActuallyStarted', False))
        print(reason, file=sys.stderr)
        return 3

if __name__ == '__main__':
    sys.exit(main())

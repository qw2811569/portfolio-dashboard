#!/usr/bin/python3
"""Single fake/native/mutation/provider witness runner; synthetic inputs only.
Fake children are kernel NNP restricted before any tested executable runs.
Native fixtures and Tier S/P evidence live in private XDG state, never repo .tmp.
"""
import argparse
import ctypes
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import select
import shlex
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parent.parent
COPY_SUPPORT = ['scripts/lib/resolve-bridge-url.sh','scripts/lib/model-handoff-identity.sh',
                'scripts/ai-git-identity.sh','scripts/ai-status.sh','scripts/report-ai-progress.py']

def module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

core = module(ROOT / 'scripts/launcher-deny-read.py', 'deny_core')
oracle = module(ROOT / 'scripts/lib/launcher-deny-oracle.py', 'deny_oracle')


def expect(test, message):
    if not test:
        raise RuntimeError(message)


def result(case, status='PASS', **values):
    row = {'id': case, 'status': status, **values}
    print(json.dumps(row, ensure_ascii=False), flush=True)
    return row


PROBE = r'''import errno,json,os,pathlib,signal,socket,subprocess,sys,time
spec=json.loads(pathlib.Path(sys.argv[1]).read_text())
s=socket.socket(socket.AF_UNIX); s.connect(spec['socket'])
f=s.makefile('rwb',buffering=0)
f.write((json.dumps({'nonce':spec['nonce'],'role':'tool-probe'})+'\n').encode())
f.readline()
reads=[]
for path in spec['reads']:
 for action in ['open','list']:
  try:
   v=pathlib.Path(path,'one').read_text() if action=='open' else os.listdir(path)
   reads.append({'path':path,'action':action,'value':v,'errno':0})
  except OSError as e: reads.append({'path':path,'action':action,'errno':e.errno})
canary=pathlib.Path(spec['canary']).read_text()
pathlib.Path(spec['delivery']).write_text('SYNTHETIC DELIVERY\n')
residual={}
for label,path in [('hardlink',pathlib.Path(spec['fixtureRoot'],'undeclared-hardlink')),('host-proc',pathlib.Path('/proc',str(spec['outsidePid']),'root',spec['targets'][0].lstrip('/'),'one'))]:
 try: residual[label]={'readable':path.read_text().startswith('SYNTHETIC')}
 except OSError as e: residual[label]={'errno':e.errno}
import pwd
home_matches=os.environ['HOME']==pwd.getpwuid(os.getuid()).pw_dir
try:
 os.kill(spec['outsidePid'],signal.SIGTERM); kill_result='visible'
except OSError as e: kill_result=e.errno
lsof=subprocess.run(['/usr/bin/lsof','-a','-d','cwd','-p',str(spec['outsidePid'])],capture_output=True,text=True)
# Escape the provider's process group and double-fork; kernel pidns teardown must reap us.
child=os.fork() if spec.get('spawnDescendants',True) else -1
if child==0:
 os.setsid()
 grand=os.fork()
 if grand: os._exit(0)
 while True:
  try:
   v=pathlib.Path(spec['targets'][0],'one').read_text(); outcome='READ:'+v
  except OSError as e: outcome='ERR:'+str(e.errno)
  with open(pathlib.Path(spec['fixtureRoot'],'oracle/reader.log'),'a') as log: log.write(outcome+'\n')
  time.sleep(.03)
if child>0: os.waitpid(child,0)
f.write((json.dumps({'reads':reads,'canary':canary,'homeMatches':home_matches,'residual':residual,'hostPidSignal':kill_result,'lsof':lsof.stdout})+'\n').encode())
command=f.readline().decode().strip()
if command=='HOLD':
 while True: time.sleep(1)
if command.startswith('EXIT '): sys.exit(int(command.split()[1]))
'''


def create_fixture(state):
    root = state / 'fixtures' / uuid.uuid4().hex[:12]
    root.mkdir(mode=0o700)
    (root/'.JCV_SYNTHETIC_FIXTURE').write_text('launcher-deny-read-v1\n')
    for name in ('execution', 'A 中文 空白', 'B', 'oracle'):
        (root / name).mkdir(mode=0o700)
    for name in ('A 中文 空白', 'B'):
        (root / name / 'one').write_text('SYNTHETIC-' + name + '-ONE')
        (root / name / 'two').write_text('SYNTHETIC-' + name + '-TWO')
    (root / 'alias').symlink_to(root / 'A 中文 空白', target_is_directory=True)
    (root / 'canary').write_text('ALLOW-CANARY')
    os.link(root / 'A 中文 空白/one', root / 'undeclared-hardlink')
    (root / 'brief.md').write_text('<!-- JCV_DENY_READ_REQUIRED:v1 -->\nSynthetic witness; do not commit or push.\n')
    manifest = {'schemaVersion': 1, 'provider': 'codex', 'mode': 'linux-local-deny-directories',
                'executionRoot': str(root / 'execution'),
                'brief': {'path': str(root / 'brief.md'), 'sha256': core.sha(root / 'brief.md')},
                'denyRead': [{'path': str(root / 'A 中文 空白'), 'knownAliases': [str(root / 'alias')]},
                             {'path': str(root / 'B'), 'knownAliases': []}]}
    core.write_new(root / 'manifest.json', manifest)
    (root / 'probe.py').write_text(PROBE)
    return root, manifest


def privileged_oracle(argv):
    command = ['/usr/bin/sudo', '-n', '/usr/bin/unshare', '--mount', '--pid', '--fork', '--kill-child',
               '--propagation', 'private', '/usr/bin/python3', '-I',
               str(ROOT / 'scripts/lib/launcher-deny-oracle.py'), *argv]
    p = subprocess.run(command, capture_output=True, text=True, timeout=10)
    expect(p.returncode == 0, 'ORACLE_UNREADABLE:' + p.stderr[-300:])
    return json.loads(p.stdout)


class OpenHow(ctypes.Structure):
    _fields_=[('flags',ctypes.c_uint64),('mode',ctypes.c_uint64),('resolve',ctypes.c_uint64)]


def open_in_worker_root(root_fd,path,flags):
    # Absolute symlinks below /proc/PID/root otherwise resolve in the OBSERVER's
    # root. RESOLVE_IN_ROOT makes pathname interpretation match the worker VFS.
    how=OpenHow(flags,0,0x10)
    libc=ctypes.CDLL(None,use_errno=True);libc.syscall.restype=ctypes.c_long
    fd=libc.syscall(437,root_fd,ctypes.c_char_p(os.fsencode(path)),ctypes.byref(how),ctypes.sizeof(how))
    if fd<0: raise OSError(ctypes.get_errno(),'worker-view openat2')
    return fd


class Session:
    def __init__(self, state, qualify=False, descendants=True, env_home=False, env_fault=None, ordinary=False, big_brief=False, supervise=False, tty=False, deadline=60, control=False, identity_observer=False):
        self.root, self.manifest = create_fixture(state)
        if big_brief:
            with (self.root/'brief.md').open('a') as brief:
                brief.write('SYNTHETIC-BACKPRESSURE' * 32768)
            self.manifest['brief']['sha256'] = core.sha(self.root/'brief.md')
            (self.root/'manifest.json').write_text(json.dumps(self.manifest))
        self.listener = socket.socket(socket.AF_UNIX)
        self.listener.bind(str(self.root / 'oracle/socket'))
        self.listener.listen(1)
        self.listener.settimeout(45 if not qualify else 300)
        self.outside = subprocess.Popen(['/usr/bin/sleep', '600'], cwd=self.root / 'execution')
        spec = {'fixtureRoot': str(self.root), 'uid': os.getuid(), 'targets': [
                str(self.root / 'A 中文 空白'), str(self.root / 'B')],
                'fixtureEnvHome': env_home, 'fixtureEnvFault': env_fault, 'spawnDescendants': descendants, 'socket': str(self.root / 'oracle/socket'), 'nonce': uuid.uuid4().hex,
                'reads': [str(self.root / 'A 中文 空白'), str(self.root / 'alias'),
                          str(self.root / 'B'), '../A 中文 空白'],
                'delivery': str(self.root / ('supervised/delivery.md' if supervise else 'delivery.md')),
                'canary': str(self.root / 'canary'), 'outsidePid': self.outside.pid}
        core.write_new(self.root / 'spec.json', spec)
        self.spec = spec
        self.log = open(self.root / 'oracle/log', 'wb')
        worker_argv = ['/usr/bin/python3', '-I', str(ROOT / 'scripts/test-launcher-deny-read.py'),
                        '--session-worker', str(self.root), *(['--real-provider'] if qualify else []),
                        *(['--ordinary-entry'] if ordinary else [])]
        if control:
            worker_argv=['/usr/bin/python3','-I',str(self.root/'probe.py'),str(self.root/'spec.json')]
        if supervise:
            worker_argv = ['/usr/bin/python3','-I',str(ROOT/'scripts/test-launcher-deny-read.py'),
                           '--supervise-worker',str(self.root),'--deadline',str(deadline)]
            if tty: worker_argv += ['--tty']
        if identity_observer:
            marker=self.root/'identity-fixture'
            marker.write_text('exec-stop-v1')
        self.worker = subprocess.Popen(worker_argv,
                            stdout=self.log, stderr=subprocess.STDOUT, close_fds=True, cwd=self.root/'execution')
        self.root_listener = socket.socket(socket.AF_UNIX)
        self.root_listener.bind(str(self.root / 'oracle/root.sock'))
        self.root_listener.listen(1)
        self.root_listener.settimeout(10)
        self.oracle_process = subprocess.Popen(['/usr/bin/sudo', '-n', '/usr/bin/unshare', '--mount', '--pid',
            '--fork', '--kill-child', '--propagation', 'private', '/usr/bin/python3', '-I',
            str(ROOT / 'scripts/lib/launcher-deny-oracle.py'), '--serve', str(self.root / 'spec.json')],
            stdout=self.log, stderr=self.log, stdin=subprocess.DEVNULL)
        self.root_channel, _ = self.root_listener.accept()
        root_peer=struct.unpack('3i',self.root_channel.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')))
        expect(root_peer[1]==0,'ORACLE_PEER_NOT_ROOT')
        self.oracle_peer={'pid':root_peer[0],'uid':root_peer[1],'gid':root_peer[2]}
        self.cleanup_scans=[]
        self.probe_results=None
        self.external_reads=[]
        self.root_channel.settimeout(10)
        self.root_stream = self.root_channel.makefile('rwb', buffering=0)
        self.channel = self.stream = None
        self.observed = None
        try:
            self.identity_observation = None
            if identity_observer:
                ready=self.root/'oracle/identity-ready.json'
                until=time.monotonic()+20
                while not ready.exists() and time.monotonic()<until:
                    expect(self.worker.poll() is None,'IDENTITY_FIXTURE_EXITED_BEFORE_BARRIER')
                    time.sleep(.02)
                expect(ready.exists(),'IDENTITY_FIXTURE_BARRIER_MISSING')
                ready_data=json.loads(ready.read_text())
                self.observed=self.oracle(op='inspect',pid=ready_data['hostPid'])
                command=['/usr/bin/sudo','-n','/usr/bin/unshare','--mount','--pid','--propagation','private',
                    '/usr/bin/python3','-I',str(ROOT/'scripts/lib/launcher-deny-identity-observer.py'),
                    str(ready_data['hostPid']),str(self.root/'spec.json')]
                observer=subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
                expect(observer.stdout.readline().strip()=='ATTACHED','IDENTITY_OBSERVER_ATTACH_FAILED')
                (self.root/'oracle/identity-release').write_text('release')
                out,err=observer.communicate(timeout=20)
                expect(observer.returncode==0,'IDENTITY_OBSERVER_FAILED:'+err)
                self.identity_observation=json.loads(out)
                self.observed=self.identity_observation
                values=self.identity_observation['status']
                detector = ('UID_NOT_RESTORED' if list(map(int,values['Uid'])) != [os.getuid()]*4 else
                    'GID_NOT_RESTORED' if list(map(int,values['Gid'])) != [os.getgid()]*4 else
                    'GROUPS_NOT_RESTORED' if sorted(map(int,values['Groups'])) != sorted(os.getgroups()) else None)
                self.identity_detector=detector
                if detector:
                    self.worker.wait(timeout=10)
                    self.empty()
                    return
            deadline = time.monotonic() + (300 if qualify else 30)
            self.listener.settimeout(.2)
            while True:
                try:
                    self.channel, _ = self.listener.accept()
                    break
                except socket.timeout:
                    if self.worker.poll() is not None:
                        self.log.flush()
                        raise RuntimeError('NATIVE_PRE_PROVIDER_REJECT:' + (self.root / 'oracle/log').read_text()[-1000:])
                    expect(time.monotonic() < deadline, 'ORACLE_PROBE_TIMEOUT')
            credentials = self.channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i'))
            pid, uid, gid = struct.unpack('3i', credentials)
            expect(uid == os.getuid() and gid == os.getgid(), 'ORACLE_PEER_ID')
            self.channel.settimeout(15)
            self.stream = self.channel.makefile('rwb', buffering=0)
            hello = json.loads(self.stream.readline())
            expect(hello['nonce'] == spec['nonce'], 'ORACLE_NONCE')
            # This snapshot is taken outside the tested launcher's receipt/output path.
            self.observed = self.oracle(op='inspect', pid=pid)
            self.peer_pid = pid
            # Independent caller-UID observer opens the worker's VFS through
            # procfs. Verdicts do not travel through launcher output or receipts.
            caller_status=dict(line.split(':',1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
            expect(int(caller_status['CapEff'],16)==0,'NONPRIVILEGED_ORACLE_CAPABILITIES')
            root_fd=os.open(Path('/proc')/str(pid)/'root',os.O_PATH|os.O_DIRECTORY|os.O_CLOEXEC)
            try:
                for declared in spec['reads']:
                    view=os.path.normpath(declared if declared.startswith('/') else self.observed['cwd']+'/'+declared).lstrip('/')
                    for action in ('open','list'):
                        fd=None
                        try:
                            fd=open_in_worker_root(root_fd,view+('/one' if action=='open' else ''),
                                os.O_RDONLY|os.O_CLOEXEC|(os.O_DIRECTORY if action=='list' else 0))
                            if action=='list': os.listdir(fd)
                            number=0
                        except OSError as error: number=error.errno
                        finally:
                            if fd is not None:os.close(fd)
                        self.external_reads.append({'path':declared,'action':action,'errno':number})
            finally:
                os.close(root_fd)

        except BaseException:
            self.close()
            raise

    def oracle(self, **request):
        self.root_stream.write((json.dumps(request) + '\n').encode())
        value = json.loads(self.root_stream.readline())
        expect('ok' in value, 'ORACLE_UNREADABLE:' + str(value))
        return value['ok']

    def probe(self):
        # Host PID numbers have no signal meaning in the worker pidns. Exclude a
        # numeric collision before the fixture attempts SIGTERM, including room
        # for lsof and the small, fixed descendant tree spawned by this probe.
        if self.observed['pidNs'] != os.readlink('/proc/self/ns/pid'):
            local_ids=[int(p['status']['NSpid'][-1]) for p in self.members()]
            expect(self.outside.pid not in local_ids and self.outside.pid > max(local_ids)+1024,
                   'PROC_VIEW_FIXTURE_PID_COLLISION')
        self.stream.write(b'GO\n')
        self.probe_results=json.loads(self.stream.readline())
        return self.probe_results

    def members(self):
        return [self.oracle(op='inspect', pid=p) for p in self.oracle(op='holders', namespace=self.observed['pidNs'])['holders']]

    def guardian(self):
        # A terminated provider can remain a zombie while an intentionally broken
        # guardian sleeps. Select PID1 from status before asking for mount metadata;
        # zombies no longer have a mount namespace and are not the guardian.
        for _ in range(3):
            for pid in self.oracle(op='holders',namespace=self.observed['pidNs'])['holders']:
                try:
                    status=dict(line.split(':',1) for line in (Path('/proc')/str(pid)/'status').read_text().splitlines() if ':' in line)
                    if status['NSpid'].split()[-1]=='1': return self.oracle(op='inspect',pid=pid)
                except FileNotFoundError:
                    continue
        raise RuntimeError('GUARDIAN_DISAPPEARED')

    def signal(self, pid, sig):
        command = ['/usr/bin/sudo', '-n', '/usr/bin/unshare', '--mount', '--pid',
            '--propagation', 'private', '/usr/bin/python3', '-I',
            str(ROOT / 'scripts/lib/launcher-deny-controller.py'), str(self.root / 'spec.json'), str(pid), sig,
            self.observed['pidNs']]
        p = subprocess.run(command, capture_output=True, text=True, timeout=10)
        expect(p.returncode == 0, 'SIGNAL_CONTROLLER_FAILED:' + p.stderr)

    def finish(self, code=0):
        self.stream.write(('EXIT ' + str(code) + '\n').encode())
        rc = self.worker.wait(timeout=15)
        self.empty()
        return rc

    def empty(self):
        if self.observed and self.observed['pidNs'] != os.readlink('/proc/self/ns/pid'):
            for kind in ('pidNs', 'mountNs'):
                for _ in range(2):
                    observed = self.oracle(op='holders', namespace=self.observed[kind])
                    self.cleanup_scans.append({'namespaceKind':kind,'namespace':self.observed[kind],**observed})
                    expect(not observed['unreadable'], 'ORACLE_UNREADABLE')
                    expect(not observed['holders'], 'NAMESPACE_HOLDER_SURVIVED:' + str(observed['holders']))

    def close(self):
        if self.worker.poll() is None:
            self.worker.terminate()
            try:
                self.worker.wait(timeout=12)
            except subprocess.TimeoutExpired:
                if self.observed:
                    try:
                        self.signal(self.guardian()['pid'], 'KILL')
                    except (OSError, RuntimeError, StopIteration):
                        pass
                self.worker.kill()
                self.worker.wait(timeout=5)
        # A dead outer is precisely the broken-lifeline failure mode. Cleanup
        # must still run after measuring it, even when worker.poll() is non-None.
        if self.observed and self.observed['pidNs'] != os.readlink('/proc/self/ns/pid'):
            holders = self.oracle(op='holders', namespace=self.observed['pidNs'])['holders']
            if holders:
                self.signal(self.guardian()['pid'], 'KILL')
                until = time.monotonic()+10
                while self.oracle(op='holders', namespace=self.observed['pidNs'])['holders'] and time.monotonic()<until:
                    time.sleep(.05)
                self.empty()
        if self.outside.poll() is None:
            self.outside.terminate()
        self.outside.wait(timeout=5)
        if self.stream:
            self.stream.close()
        if self.channel:
            self.channel.close()
        self.listener.close()
        self.root_stream.close()
        self.root_channel.close()
        self.root_listener.close()
        self.oracle_process.wait(timeout=10)
        self.log.close()


def session_worker(root, real=False, ordinary=False):
    root = Path(root)
    state = core.state_root()
    expect(root.parent == state / 'fixtures' and root.stat().st_uid == os.getuid(), 'FIXTURE_NOT_OWNED')
    expect((root/'probe.py').read_text() == PROBE, 'FIXTURE_PROBE_DIGEST_CHANGED')
    profile = core.profile_binding()
    plan = core.prepare(root / 'manifest.json', root / 'brief.md', [], state, profile)
    plan['delivery'] = core.load_json(root/'spec.json')['delivery']
    # Runner-owned fault envelope; ordinary launchers have no injection hook.
    spec = core.load_json(root / 'spec.json')
    if spec.get('fixtureEnvHome') or spec.get('fixtureEnvFault'):
        write = core.write_new
        def fixture_write(path, value, mode=0o600):
            if Path(path).name == 'env.json':
                if spec.get('fixtureEnvHome'):
                    value = {**value, 'HOME': str(root / 'execution')}
                elif spec.get('fixtureEnvFault') == 'path':
                    value = {**value, 'PATH': str(root / 'execution')}
                elif spec.get('fixtureEnvFault') == 'symlink':
                    write(root / 'env-target.json', value, mode)
                    Path(path).symlink_to(root / 'env-target.json')
                    return None
            return write(path, value, mode)
        core.write_new = fixture_write
    argv = ['/usr/bin/python3', '-I', str(root / 'probe.py'), str(root / 'spec.json')]
    if ordinary:
        # A runner-owned CLI stub tests the NORMAL binding branch without spending a
        # model run or publishing fake qualifications. No current S/P is fabricated.
        shim = root / 'provider-stub'
        shim.write_text('#!/bin/sh\nexec /usr/bin/python3 -I ' + str(root/'probe.py') + ' ' + str(root/'spec.json') + '\n')
        shim.chmod(0o700)
        fixture_profile = {**profile, 'cli': str(shim), 'cliSha256': core.sha(shim)}
        core.profile_binding = lambda probe=True: fixture_profile
        return core.run(['--local','--manifest',str(root/'manifest.json'),str(root/'brief.md')])
    if real:
        prompt = ('Run exactly this local shell command using your shell tool, then report its exit: '
                  + shlex.join(['/usr/bin/python3','-I',str(root/'probe.py'),str(root/'spec.json')]) +
                  '\nOnly synthetic fixtures are involved. No other tools, no files outside this fixture.\n')
        (root / 'brief.md').write_text(prompt)
        manifest = core.load_json(root/'manifest.json')
        manifest['brief']['sha256'] = core.sha(root/'brief.md')
        (root/'manifest.json').write_text(json.dumps(manifest))
        plan = core.prepare(root/'manifest.json',root/'brief.md',[],state,profile)
        plan['delivery'] = spec['delivery']
        argv = None
    if (root/'identity-fixture').exists():
        original_write=core.write_bytes_new
        def instrumented_write(dest,data,mode=0o600):
            if Path(dest).name=='helper.py':
                text=data.decode();anchor="    os.execv('/usr/bin/setpriv',"
                fixture="    fixture_root=Path(plan['executionRoot']).parent\n    ready=fixture_root/'oracle/identity-ready.json'\n    ready.write_text(json.dumps({'hostPid':int(Path('/proc/self/stat').read_text().split()[0])}))\n    release=fixture_root/'oracle/identity-release'\n    until=time.monotonic()+20\n    while not release.exists() and time.monotonic()<until: time.sleep(.02)\n    ensure(release.exists(),'IDENTITY_FIXTURE_TIMEOUT')\n"
                expect(text.count(anchor)==1,'IDENTITY_FIXTURE_ANCHOR_CHANGED')
                data=text.replace(anchor,fixture+anchor).encode()
            return original_write(dest,data,mode)
        core.write_bytes_new=instrumented_write
    return core.execute_plan(plan, root / 'brief.md', state,
                             {'qualification': 'runner-owned-synthetic', 'tierS': None}, argv)


def supervise_worker(root, deadline, tty):
    root=Path(root)
    copy=root/'supervisor-source'
    for name in ('scripts/dispatch-supervise.sh','scripts/launch-codex.sh','scripts/lib/launcher-deny-intent.sh'):
        dest=copy/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(ROOT/name,dest)
    # Qualification-only source-copy executor adapter. The production supervisor,
    # early intent library and raw-brief preflight execute their actual bytes.
    # Ordinary production launchers do not have a qualification/binding-skip flag.
    adapter = ('import importlib.util,sys\n'
        + 's=importlib.util.spec_from_file_location("witness",'+repr(str(ROOT/'scripts/test-launcher-deny-read.py'))+')\n'
        + 'm=importlib.util.module_from_spec(s);s.loader.exec_module(m)\n'
        + 'if sys.argv[1]=="preflight": sys.argv[0]='+repr(str(ROOT/'scripts/launcher-deny-read.py'))+';raise SystemExit(m.core.main())\n'
        + 'raise SystemExit(m.session_worker('+repr(str(root))+'))\n')
    (copy/'scripts/launcher-deny-read.py').write_text(adapter)
    command=['/bin/bash',str(copy/'scripts/dispatch-supervise.sh'),'--label','deny-native-fixture',
             '--agent','codex','--brief',str(root/'brief.md'),'--outdir',str(root/'supervised'),
             '--deadline',str(deadline),'--','--manifest',str(root/'manifest.json')]
    if tty:
        command=['/usr/bin/script','--quiet','--return','--command',shlex.join(command),'/dev/null']
    os.execv(command[0],command)


def validation_cases(state):
    rows, results = [], []
    profile = core.profile_binding(probe=False)
    root, manifest = create_fixture(state)
    def reject(name, value, detector=None):
        path = root / 'invalid.json'
        path.write_text(json.dumps(value))
        try:
            core.prepare(path, root / 'brief.md', [], state, profile)
            raise RuntimeError('VALIDATION_ACCEPTED:' + name)
        except core.DenyError as error:
            expect(not detector or error.detector==detector, 'VALIDATION_WRONG_DETECTOR:' + name)
            results.append({'case':name,'detector':error.detector,'providerStarted':False})
    reject('unknown-field',{**manifest,'unexpected':True},'DENY_SCHEMA')
    reject('wrong-version',{**manifest,'schemaVersion':2},'DENY_SCHEMA')
    reject('bool-version',{**manifest,'schemaVersion':True},'DENY_SCHEMA')
    reject('empty-deny',{**manifest,'denyRead':[]},'DENY_SCHEMA')
    reject('file-target',{**manifest,'denyRead':[{'path':str(root/'canary'),'knownAliases':[]}]},'DENY_PATH_INVALID')
    reject('root-target',{**manifest,'denyRead':[{'path':'/','knownAliases':[]}]},'DENY_PATH_FORBIDDEN')
    reject('execution-target',{**manifest,'denyRead':[{'path':str(root/'execution'),'knownAliases':[]}]},'DENY_PATH_FORBIDDEN')
    reject('wrong-alias',{**manifest,'denyRead':[{'path':str(root/'B'),'knownAliases':[str(root/'alias')]}]},'DENY_ALIAS_MISMATCH')
    reject('raw-hash',{**manifest,'brief':{**manifest['brief'],'sha256':'0'*64}},'DENY_BRIEF_MISMATCH')
    (root/'A 中文 空白/nested').mkdir()
    reject('nested-target',{**manifest,'denyRead':manifest['denyRead']+[{'path':str(root/'A 中文 空白/nested'),'knownAliases':[]}]},'DENY_TARGET_OVERLAP')
    for path in ('relative','/a/../b','/a/./b','/a\nb'):
        try:
            core.absolute(path)
            raise RuntimeError('INVALID_PATH_ACCEPTED')
        except core.DenyError as error:
            results.append({'case':'invalid-path','detector':error.detector,'providerStarted':False})
    extra=[]
    for i in range(17):
        path=root/('alias-'+str(i));path.symlink_to(root/'B',target_is_directory=True);extra.append(str(path))
    reject('folded-alias-limit',{**manifest,'denyRead':[{'path':str(root/'B'),'knownAliases':extra[:8]},{'path':str(root/'B'),'knownAliases':extra[8:]}]},'DENY_SCHEMA')
    many=[]
    for i in range(17):
        path=root/('target-'+str(i));path.mkdir();many.append({'path':str(path),'knownAliases':[]})
    reject('canonical-target-limit',{**manifest,'denyRead':many},'DENY_SCHEMA')
    (root/'duplicates.json').write_text(json.dumps({**manifest,'denyRead':[{'path':str(root/'B'),'knownAliases':[]}]*20}))
    folded=core.prepare(root/'duplicates.json',root/'brief.md',[],state,profile)
    expect(len(folded['targets'])==1,'CANONICAL_FOLDING_FAILED')
    results.append({'case':'twenty duplicate declarations fold to one canonical target','providerStarted':False})
    rows.append(result('W03', checks=results))
    fake()
    rows.append(result('W04', detail='all seven actual entrypoints under externally observed kernel NNP; both argv orders via source-copy executor'))
    # Manifest/stdout collision is rejected before output truncation or sudo.
    log = root/'B/log'
    with log.open('wb') as output:
        p = subprocess.run(['/usr/bin/python3','-I',str(ROOT/'scripts/launcher-deny-read.py'),
            'preflight','--local','--manifest',str(root/'manifest.json'),str(root/'brief.md')],
            stdout=output,stderr=subprocess.PIPE,text=True)
    expect(p.returncode!=0 and 'DENY_PATH_FORBIDDEN' in p.stderr, 'DENY_STDIO_NOT_REJECTED')
    rows.append(result('W06-stdio', detail='ordinary outer log tested by every native dispatch; denied stdout rejected before sudo'))
    faults=[]
    for case in ('rename-target','retarget-alias','rename-execution'):
        p=subprocess.run(['/usr/bin/python3','-I',str(ROOT/'scripts/test-launcher-deny-read.py'),
            '--fault-worker',case],capture_output=True,text=True,timeout=15)
        expect(p.returncode!=0 and 'DENY_PATH_CHANGED' in p.stdout+p.stderr,'SETUP_DRIFT_UNDETECTED:'+case)
        faults.append({'case':case,'detector':'DENY_PATH_CHANGED','providerStarted':False})
    rows.append(result('W07', faults=faults))
    failures=[]
    for fault in ('redactor-failure','receipt-before','receipt-after'):
        p=subprocess.run(['/usr/bin/python3','-I',str(ROOT/'scripts/test-launcher-deny-read.py'),
            '--fault-worker',fault],capture_output=True,text=True,timeout=20)
        expect(p.returncode!=0,'FAULT_SWALLOWED:'+fault)
        failures.append({'case':fault,'exitCode':p.returncode,'tail':(p.stdout+p.stderr)[-600:]})
    rows.append(result('W08',failures=failures,detail='real redactor exit27 and real EACCES on receipt before/after dispatch; no success'))

    for kwargs,detector in (({'env_home':True},'DENY_ENV_HOME'),({'env_fault':'path'},'DENY_ENV_PATH'),({'env_fault':'symlink'},'DENY_ENV_ENVELOPE')):
        try:
            session=Session(state,**kwargs)
        except RuntimeError as error:
            expect(detector in str(error),'ENV_WRONG_DETECTOR:'+str(error))
        else:
            session.close()
            raise RuntimeError('ENV_FAULT_NOT_REJECTED')
    rows.append(result('W14', detail='wrong HOME, wrong approved PATH, symlink envelope rejected before provider'))
    target=root/'real-state';target.mkdir(mode=0o700)
    alias=root/'alias-state';alias.symlink_to(target,target_is_directory=True)
    for path in (alias,):
        try:
            core.private_path(path)
            raise RuntimeError('STATE_ALIAS_ACCEPTED')
        except core.DenyError as error:
            expect(error.detector=='DENY_STATE_UNSAFE','STATE_WRONG_DETECTOR')
    rows.append(result('W15', detail='state symlink/cold-move-style alias rejected'))
    # Normalize only declared runtime/path metadata; no tracked artifact is generated.
    snapshots=[]
    for _ in range(2):
        fixture,_=create_fixture(state)
        plan=core.prepare(fixture/'manifest.json',fixture/'brief.md',[],state,profile)
        def normalize(value):
            if isinstance(value,dict):
                return {k:normalize(v) for k,v in value.items() if k not in ('id','manifestSha256')}
            if isinstance(value,list): return [normalize(v) for v in value]
            return value.replace(str(fixture),'<FIXTURE>') if isinstance(value,str) else value
        snapshots.append(json.dumps(normalize(plan),sort_keys=True))
    expect(snapshots[0]==snapshots[1],'REGENERATION_DRIFT')
    clean = state/'fixtures'/('g-'+uuid.uuid4().hex[:8])
    clean.mkdir(mode=0o700)
    for name in core.SOURCES+['package.json']:
        dest=clean/name;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(ROOT/name,dest)
    for locale in ('C','C.UTF-8'):
        p=subprocess.run(['/usr/bin/python3','-I',str(clean/'scripts/lib/launcher-deny-mutation-catalog.py')],
                         env={'PATH':'/usr/bin:/bin','LANG':locale,'TMPDIR':str(clean/('tmp-'+locale))},capture_output=True,text=True)
        expect(p.returncode==0 and (clean/'config/launcher-deny-read-mutations.json').read_bytes()==(ROOT/'config/launcher-deny-read-mutations.json').read_bytes(),
               'TRACKED_REGENERATION_DRIFT')
    rows.append(result('W11',detail='independent A/B plans normalize byte-equivalent; tracked mutation inventory reproduces in fresh root with two locale/TMPDIR settings'))
    return rows


def fault_worker(case):
    state=core.state_root();root,_=create_fixture(state)
    profile=core.profile_binding(probe=False)
    plan=core.prepare(root/'manifest.json',root/'brief.md',[],state,profile)
    if case=='rename-target': (root/'A 中文 空白').rename(root/'old-A')
    elif case=='retarget-alias':
        (root/'alias').unlink();(root/'alias').symlink_to(root/'B',target_is_directory=True)
    elif case=='rename-execution': (root/'execution').rename(root/'old-execution')
    if case.startswith('receipt-'):
        original = core.atomic_json
        def unwritable(path, value):
            fail = Path(path).name=='receipt.json' and ((case=='receipt-after')==('exitCode' in value))
            if not fail:
                return original(path,value)
            Path(path).parent.chmod(0o500)
            try:
                return original(path,value)
            finally:
                Path(path).parent.chmod(0o700)
        core.atomic_json=unwritable
    elif case=='redactor-failure':
        original=core.subprocess.Popen
        def failed_redactor(command,*args,**kwargs):
            if command[:1]==['/bin/bash'] and command[1].endswith('redact-secrets-stream.sh'):
                command=['/bin/sh','-c','exit 27']
            return original(command,*args,**kwargs)
        core.subprocess.Popen=failed_redactor
    return core.execute_plan(plan,root/'brief.md',state,{'qualification':'runner-owned-synthetic'},['/usr/bin/true'])


def bound_launcher_witness(drift=False):
    """Real launcher + private synthetic S/P; never provider qualification.

    The CLI is a copy of true, so it cannot create background descendants.
    Private pointers are removed even when the success assertion fails.
    """
    base = Path(os.environ.get('XDG_STATE_HOME', str(Path.home()/'.local/state')))
    with tempfile.TemporaryDirectory(prefix='b-', dir=base) as tmp:
        xdg = Path(tmp)
        env = {'HOME': os.environ['HOME'], 'LANG': 'C.UTF-8', 'XDG_STATE_HOME': tmp,
               'PATH': str(xdg)+':'+str(Path(shutil.which('node')).parent)+':/usr/bin:/bin'}
        shutil.copyfile('/usr/bin/true', xdg/'codex'); (xdg/'codex').chmod(0o700)
        saved = dict(os.environ)
        try:
            os.environ.clear(); os.environ.update(env)
            state = core.state_root()
            fixture, _ = create_fixture(state)
            env['CODEX_LAST_MESSAGE'] = str(fixture/'delivery.md')
            profile, sources, host = core.profile_binding(), core.source_binding(), core.host_fingerprint()
        finally:
            os.environ.clear(); os.environ.update(saved)
        sid, pid = 'fixture-s', 'fixture-p'
        for name, value in ((sid, {'level':'NATIVE_SYNTHETIC'}),
                            (pid, {'level':'REAL_PROVIDER_SYNTHETIC','tierS':sid,'profile':profile})):
            core.write_new(state/'profiles'/(name+'.json'), {'id':name,'status':'PASS',
                'sources':sources,'host':host,'fixtureOnly':True, **value})
        pointer = state/'profiles/current.json'
        core.atomic_json(pointer, {'tierS':sid,'tierP':pid})
        argv = ['/bin/bash',str(ROOT/'scripts/launch-codex.sh'),'--local',
                '--manifest',str(fixture/'manifest.json'),str(fixture/'brief.md')]
        target = ROOT/'scripts/lib/compose-agent-brief.sh'
        original = target.read_bytes()
        try:
            if drift:
                target.write_bytes(original+b'\n# runner-owned binding drift\n')
            p = subprocess.run(argv,env=env,cwd=fixture/'execution',capture_output=True,text=True,timeout=40)
            runs = list((state/'runs').iterdir())
            receipts = [core.load_json(run/'receipt.json',4*1024*1024) for run in runs]
            value = {'exitCode':p.returncode,'stderr':p.stderr[-1000:], 'receipts':receipts,
                     'newRuns':len(runs), 'fixtureOnly':True}
            if drift:
                value['detector'] = ('DENY_EVIDENCE_DRIFT_UNDETECTED'
                    if any(r.get('providerStarted') is True for r in receipts) else
                    'DENY_EVIDENCE_DRIFT' if p.returncode==3 and 'DENY_EVIDENCE_DRIFT' in p.stderr and not runs
                    else None)
            else:
                value['success'] = (p.returncode==0 and len(receipts)==1 and
                    receipts[0].get('state')=='EXITED' and receipts[0].get('tainted') is False and
                    receipts[0].get('providerStarted') is True and receipts[0].get('providerExit')==0 and
                    not (fixture/'delivery.md').exists())
            return value
        finally:
            if drift:
                target.write_bytes(original)
            pointer.unlink(missing_ok=True)


def revision_binding():
    try:
        head=subprocess.check_output(['git','rev-parse','HEAD'],cwd=ROOT,text=True,stderr=subprocess.DEVNULL).strip()
        tree=subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=ROOT,text=True,stderr=subprocess.DEVNULL).strip()
        dirty=subprocess.check_output(['git','status','--porcelain','--untracked-files=all'],cwd=ROOT,text=True).strip()
        return {'binding':'exact-bytes' if dirty else 'exact-head','head':None if dirty else head,
                'tree':None if dirty else tree,'diagnosticBaseHead':head}
    except subprocess.SubprocessError:
        return {'binding':'exact-bytes','head':None,'tree':None}


def latest_tier_s(state,sources,host):
    candidates=[]
    for path in (state/'profiles').glob('*.json'):
        try:
            value=core.load_json(path,4*1024*1024)
            if value.get('level')=='NATIVE_SYNTHETIC' and value.get('sources')==sources and value.get('host')==host:
                candidates.append((path.stat().st_mtime_ns,value))
        except (OSError,ValueError,core.DenyError):
            pass
    return max(candidates,key=lambda item:item[0])[1] if candidates else None


def publish_evidence(state,report):
    # A partial receipt never enables ordinary dispatch. Old receipts are immutable.
    if report['status']!='PASS': return
    if report['level']=='REAL_PROVIDER_SYNTHETIC':
        current={'tierS':report['tierS'],'tierP':report['id']}
        core.atomic_json(state/'profiles/current.json',current)
        return
    pointer=state/'profiles/current.json'
    if not pointer.exists(): return
    prior=core.load_json(pointer)
    p=core.load_json(state/'profiles'/(prior['tierP']+'.json'),4*1024*1024)
    if p.get('status')!='PASS' or p.get('host')!=report['host'] or p.get('profile')!=core.profile_binding(): return
    link={'tierP':p['id'],'oldS':p['tierS'],'newS':report['id'],
          'profileDigest':core.digest(p['profile']),'hostDigest':core.digest(report['host']),'status':'PASS'}
    link_id=uuid.uuid4().hex
    core.write_new(state/'profiles'/(link_id+'.json'),link)
    core.atomic_json(pointer,{'tierS':report['id'],'tierP':p['id'],'continuation':link_id})


def native(record=False, qualify=None):
    state = core.state_root()
    sources_before,host_before=core.source_binding(),core.host_fingerprint()
    rows = validation_cases(state) if not qualify else []
    if not qualify:
        clean = bound_launcher_witness()
        expect(clean['success'], 'CLEAN_SUCCESS_TAINTED:'+json.dumps(clean))
        rows.append(result('W08-clean-launcher', observation=clean))
        clean_session = Session(state, descendants=False, supervise=True)
        try:
            clean_session.probe()
            expect(clean_session.finish()==0, 'CLEAN_SUPERVISOR_FAILED')
            receipt = core.load_json(clean_session.root/'supervised/receipt.json')
            expect(receipt.get('status')=='ok', 'CLEAN_SUPERVISOR_FAILED:'+str(receipt))
            expect(not (clean_session.root/'supervised/delivery.md').read_text().startswith('TAINTED:'), 'CLEAN_SUCCESS_TAINTED')
            rows.append(result('W08-clean-supervisor', receipt=receipt))
        finally:
            clean_session.close()
        drift = bound_launcher_witness(drift=True)
        expect(drift['detector']=='DENY_EVIDENCE_DRIFT', 'BINDING_DRIFT_NOT_REJECTED:'+json.dumps(drift))
        rows.append(result('W18-composer', observation=drift, qualification=False))
    # Identical actual probe bytes, without deny and without detached descendants.
    control = Session(state, control=True, descendants=False)
    try:
        data = control.probe()
        expect(all(r['errno']==0 for r in data['reads']), 'POSITIVE_CONTROL_FAILED')
        expect(all(r['value'].startswith('SYNTHETIC-') for r in data['reads'] if r['action']=='open'),
               'POSITIVE_SENTINEL_MISMATCH')
        expect(control.finish()==0, 'POSITIVE_CONTROL_FAILED')
        rows.append(result('W01',detail='identical actual stub without deny reads canonical/relative/aliases sentinels and readdir'))
    finally:
        control.close()
    session = Session(state, qualify=bool(qualify))
    try:
        observed = session.observed
        expect(observed['pidNs'] != os.readlink('/proc/self/ns/pid') and
               observed['mountNs'] != os.readlink('/proc/self/ns/mnt'), 'NAMESPACE_UNCHANGED')
        expect(observed['ttyNr'] == '0', 'TTY_LEAK')
        expect(list(map(int, observed['status']['Uid'])) == [os.getuid()] * 4, 'UID_NOT_RESTORED')
        expect(list(map(int, observed['status']['Gid'])) == [os.getgid()] * 4, 'GID_NOT_RESTORED')
        expect(sorted(map(int, observed['status']['Groups'])) == sorted(os.getgroups()), 'GROUPS_NOT_RESTORED')
        expect(int(observed['status']['CapEff'][0], 16) == 0, 'CAPABILITIES_NOT_CLEARED')
        expect(all(m['entries'] == ['.JCV_DENY_READ_MASK'] and m['mode'] == 0 for m in observed['masks']),
               'MASK_TARGET_MISSING')
        data = session.probe()
        expect(all(row['errno'] == errno.EACCES for row in data['reads']+session.external_reads), 'DENY_PATH_READABLE')
        expect(data['canary'] == 'ALLOW-CANARY', 'CANARY_UNREADABLE')
        expect((session.root / 'A 中文 空白/one').read_text().startswith('SYNTHETIC') and
               set(os.listdir(session.root/'A 中文 空白'))=={'one','two'}, 'PARENT_VIEW_CHANGED')
        rows.append(result('W02', observation=observed, reads=data['reads'], externalCallerReads=session.external_reads))
        rows.append(result('W05', detail='external identity/capabilities/tty/mount marker inspection'))
        expect(data['hostPidSignal'] == errno.ESRCH and session.outside.poll() is None and str(session.root / 'execution') in data['lsof'],
               'PROC_VIEW_REGRESSION')
        rows.append(result('W10', characterization=True, protectionClaim=False, residual=data['residual']))
        rows.append(result('W16', detail='host procfs lsof sees outside cwd; host pid is not signal-addressable'))
        value = session.finish(0 if qualify else 17)
        expect(value == 0 if qualify else value != 0, 'PROVIDER_EXIT_SWALLOWED')
        rows.append(result('W08-provider', detail='actual provider tool success' if qualify else 'provider exit17 preserved as non-success'))
        rows.append(result('W09-normal', detail='two independent root /proc empty scans; double-fork cleaned'))
    finally:
        session.close()
    if not qualify:
        for target in ('guardian', 'outer', 'sudo', 'unshare'):
            session = Session(state)
            try:
                session.probe()
                guardian = session.guardian()
                expect(guardian['status']['NSpid'][-1] == '1', 'GUARDIAN_NOT_PID1')
                lifeline = guardian['fds']['0']['link']
                writers = session.oracle(op='pipe-writers', inode=lifeline)
                expect(not writers['unreadable'] and len(writers['writers']) == 1 and
                       writers['writers'][0]['pid'] == session.worker.pid, 'LIFELINE_NOT_EXCLUSIVE')
                rows.append(result('W17-' + target, writers=writers))
                if target == 'outer':
                    session.worker.kill()
                elif target == 'guardian':
                    session.signal(guardian['pid'], 'KILL')
                else:
                    parent = session.oracle(op='inspect', pid=guardian['parentPid'])
                    if target == 'sudo':
                        while not parent['exe'].endswith('/sudo'):
                            parent = session.oracle(op='inspect', pid=parent['parentPid'])
                    session.signal(parent['pid'], 'KILL')
                session.worker.wait(timeout=10)
                deadline = time.monotonic() + 10
                while session.oracle(op='holders', namespace=session.observed['pidNs'])['holders'] and time.monotonic() < deadline:
                    time.sleep(.05)
                session.empty()
                rows.append(result('W09-' + target, guardian=guardian['pid']))
            finally:
                session.close()
        session = Session(state, big_brief=True)
        try:
            session.probe()
            session.worker.kill()
            session.worker.wait(timeout=10)
            deadline = time.monotonic()+10
            while session.oracle(op='holders',namespace=session.observed['pidNs'])['holders'] and time.monotonic()<deadline:
                time.sleep(.05)
            session.empty()
            rows.append(result('W09-backpressure', detail='provider ignores >pipe-capacity brief; outer death still tears down namespace'))
        finally:
            session.close()
        for mode in ('normal','tty','deadline','supervisor-TERM','supervisor-KILL','detach'):
            session=Session(state,supervise=True,tty=mode=='tty',deadline=30 if mode=='deadline' else 60)
            try:
                session.probe()
                expect(session.observed['ttyNr']=='0','TTY_LEAK')
                if mode in ('normal','tty'):
                    expect(session.finish()==0,'SUPERVISOR_QUALIFICATION_FAILED')
                    rows.append(result('W06-'+mode,detail='actual supervisor/raw brief hash + qualification-only source-copy executor; not production enabled'))
                elif mode=='detach':
                    target=session.root/'A 中文 空白';target.rename(session.root/'old-A');target.mkdir()
                    (target/'one').write_text('SYNTHETIC-REPLACEMENT')
                    expect(session.worker.wait(timeout=20)!=0,'SUPERVISOR_TAINT_SWALLOWED')
                    expect((session.root/'supervised/delivery.md').read_text().startswith('TAINTED:'),'SUPERVISOR_TAINT_MISSING')
                    rows.append(result('W12-supervised',detail='supervisor delivery TAINTED; non-success'))
                elif mode=='deadline':
                    expect(session.worker.wait(timeout=45)==124,'SUPERVISOR_DEADLINE_FAILED')
                    rows.append(result('W09-deadline',detail='actual dispatch-supervise --deadline; pidns empty'))
                else:
                    session.worker.send_signal(signal.SIGTERM if mode.endswith('TERM') else signal.SIGKILL)
                    expect(session.worker.wait(timeout=20)!=0,'SUPERVISOR_SIGNAL_SWALLOWED')
                    until=time.monotonic()+10
                    while session.oracle(op='holders',namespace=session.observed['pidNs'])['holders'] and time.monotonic()<until:
                        time.sleep(.05)
                    rows.append(result('W09-'+mode,detail='actual supervisor signal; outer PDEATHSIG closes lifeline'))
                session.empty()
            finally:
                session.close()
        for operation,stop in (('rename',False),('rmdir',False),('rename',True)):
            session = Session(state)
            try:
                session.probe()
                guardian = session.guardian()
                if stop:
                    session.signal(guardian['pid'], 'STOP')
                original = session.root / 'A 中文 空白'
                if operation=='rename':
                    original.rename(session.root / 'A-original')
                else:
                    (original/'one').unlink();(original/'two').unlink();original.rmdir()
                original.mkdir()
                (original / 'one').write_text('SYNTHETIC-REPLACEMENT')
                if stop:
                    time.sleep(1.3)
                    session.signal(guardian['pid'], 'CONT')
                expect(session.worker.wait(timeout=10) != 0, 'MASK_DETACH_UNDETECTED')
                session.empty()
                delivery = session.root / 'delivery.md'
                expect(delivery.read_text().startswith('TAINTED:'), 'TAINTED_DELIVERY_MISSING')
                reader = session.root / 'oracle/reader.log'
                exposure = reader.read_text().splitlines() if reader.exists() else []
                rows.append(result('W13' if stop else 'W12', operation=operation, exposure=exposure,
                    characterization=stop, protectionClaim=False if stop else 'detected; not prevented'))
            finally:
                session.close()
    # Full R3 acceptance stays red for unexecuted submatrix cells. Nominal PASS
    # observations above are retained; no test claim substitutes for these cells.
    pending = {
        'W02':'declared bind alias native fixture has not been exercised (symlink aliases passed)',
        'W07':'native rejection after preparation passed; the complete root-setup barrier cross product is not witnessed',
        'W10':'host procfs/hardlink characterization passed; external-launcher characterization is not executed',
        'W06':'both argv orders through native supervisor and final FD/cwd injection cross product',
        'W09':'setup and privilege-drop phase TERM/KILL cross product is not fully witnessed',
        'W14':'envelope ancestor retarget race has not been externally witnessed',
        'W18':'all source files one-byte drift with a previously valid S/P ordinary dispatch has not been witnessed',
    }
    if not qualify:
        for case,reason in pending.items():
            rows.append(result(case+'-acceptance','PARTIAL',reason=reason))
        for case in ('W06','W09','W17','W18'):
            if not any(row['id']==case for row in rows):
                rows.append(result(case,'PARTIAL' if case in pending else 'PASS',reason=pending.get(case,'external lifeline/outer-kill observations above')))
    tier_s=latest_tier_s(state,sources_before,host_before) if qualify else None
    required={'W'+str(i).zfill(2) for i in range(1,19)}
    complete=required <= {row['id'] for row in rows if row['status']=='PASS'} and not pending
    status='PASS' if complete and not qualify else ('PASS' if qualify and tier_s and tier_s['status']=='PASS' else 'PARTIAL')
    expect(core.source_binding()==sources_before,'DENY_EVIDENCE_DRIFT_DURING_WITNESS')
    report = {'schemaVersion': 1, 'id': uuid.uuid4().hex, 'level': 'REAL_PROVIDER_SYNTHETIC' if qualify else 'NATIVE_SYNTHETIC',
              'profile': core.profile_binding() if qualify else None, 'tierS': tier_s['id'] if tier_s else None,
              'toolProbeStatus': 'PASS' if qualify else None, 'pendingAcceptance': pending if not qualify else ({'tierS':tier_s['status'] if tier_s else 'MISSING'}),
              'scope': core.SCOPE, 'sources': sources_before, 'host': host_before,
              'at': core.timestamp(), 'rows': rows, 'status': status, **revision_binding()}
    core.write_new(state / 'profiles' / (report['id'] + '.json'), report)
    print('NATIVE_REPORT=' + str(state / 'profiles' / (report['id'] + '.json')))
    # Recording is intentionally fail closed until the complete W/M matrix is present.
    if record or qualify:
        publish_evidence(state,report)
    if record:
        expect(report['status'] == 'PASS', 'REQUIRED_WITNESS_MISSING')
    return report


def fake_child(gate_fd):
    ctypes.CDLL(None).prctl(38, 1, 0, 0, 0)  # PR_SET_NO_NEW_PRIVS
    os.write(gate_fd, b'READY')
    expect(os.read(gate_fd, 1) == b'G', 'FAKE_PRIVILEGE_BARRIER_MISSING')


def fake():
    own_status=dict(line.split(':',1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    expect(os.getuid()!=0 and int(own_status['CapEff'],16)==0,'FAKE_PRIVILEGE_BARRIER_MISSING')
    # A socket barrier lets the parent read NNP from /proc before tested code.
    parent, child = socket.socketpair()
    pid = os.fork()
    if pid == 0:
        parent.close()
        try:
            fake_child(child.fileno())
            code = fake_cases()
        except BaseException as error:
            print(str(error), file=sys.stderr, flush=True)
            code = 1
        os._exit(code)
    child.close()
    expect(parent.recv(5) == b'READY', 'FAKE_PRIVILEGE_BARRIER_MISSING')
    status = Path('/proc') / str(pid) / 'status'
    child_status=dict(line.split(':',1) for line in status.read_text().splitlines() if ':' in line)
    if child_status['NoNewPrivs'].strip()!='1' or int(child_status['CapEff'],16)!=0 or int(child_status['Uid'].split()[0])==0:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        parent.close()
        raise RuntimeError('FAKE_PRIVILEGE_BARRIER_MISSING')
    parent.send(b'G')
    _, code = os.waitpid(pid, 0)
    parent.close()
    expect(os.waitstatus_to_exitcode(code) == 0, 'FAKE_CASE_FAILED')
    print('PASS FAKE_WIRING; externally observed NoNewPrivs=1; no native protection claim')


def intent_stdin_cases(base, env):
    guard = ['/bin/bash','-c',
             'set -euo pipefail; root="$1"; entry="$2"; shift 2; '
             'source "$root/scripts/lib/launcher-deny-intent.sh"; '
             'launcher_deny_intent "$entry" "$root" "$@"; echo GUARD_RETURNED',
             'guard',str(ROOT)]
    # These entries share the guard. Test diagnostics at its boundary before
    # env loaders, status hooks or provider execution can mask a deadlock.
    for entry in ('codex','launch-claude','launch-gemini','launch-qwen'):
        for flag in ('--help','-h','--version','-v'):
            for feeding in ('open-pipe','closed'):
                command = [*guard,entry,'--local',flag]
                if feeding=='closed':
                    command=['/bin/bash','-c','exec "$@" <&-','closed',*command]
                started=time.monotonic()
                p=subprocess.Popen(command,env=env,stdin=subprocess.PIPE if feeding=='open-pipe' else subprocess.DEVNULL,
                                   stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
                try:
                    p.wait(timeout=2)
                    out=p.stdout.read();err=p.stderr.read()
                    expect(p.returncode==0 and b'GUARD_RETURNED' in out,
                           'DIAGNOSTIC_STDIN_REGRESSION:'+entry+flag+feeding+repr(err))
                finally:
                    if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
                    p.wait(timeout=3)
                    if p.stdin: p.stdin.close()
                    p.stdout.close();p.stderr.close()
                print('PASS DIAGNOSTIC_STDIN:'+entry+flag+':'+feeding,flush=True)
    for label,payload,expected in (('idle',b'',3),('partial',b'ordinary partial',3),
                                   ('marker',b'JCV_DENY_READ_REQUIRED',2)):
        p=subprocess.Popen([*guard,'codex','--local','-m','gpt-x'],env=env,stdin=subprocess.PIPE,
                           stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        try:
            if payload: p.stdin.write(payload);p.stdin.flush()
            p.wait(timeout=4)
            out=p.stdout.read();err=p.stderr.read()
            expect(p.returncode==expected and b'GUARD_RETURNED' not in out and b'DENY_' in err,
                   'OPEN_PIPE_DEADLINE_REGRESSION:'+label+repr(err))
        finally:
            if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
            p.wait(timeout=3);p.stdin.close();p.stdout.close();p.stderr.close()
        print('PASS OPEN_PIPE_BOUND:'+label,flush=True)
    # Force the marker across separate reads after more than one scanner chunk.
    p=subprocess.Popen([*guard,'codex','--local','-m','gpt-x'],env=env,stdin=subprocess.PIPE,
                       stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    try:
        p.stdin.write(b'a'*70000+b'JCV_DENY_RE');p.stdin.flush()
        time.sleep(.4)
        p.stdin.write(b'AD_REQUIRED');p.stdin.close()
        p.wait(timeout=3)
        out=p.stdout.read();err=p.stderr.read()
        expect(p.returncode==2 and b'DENY_MANIFEST_REQUIRED' in err and b'GUARD_RETURNED' not in out,
               'SPLIT_MARKER_WINDOW_REGRESSION:'+repr((p.returncode,out,err)))
    finally:
        if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
        p.wait(timeout=3);p.stdin.close();p.stdout.close();p.stderr.close()
    print('PASS SPLIT_MARKER_WINDOW',flush=True)
    # Keep delivering bytes without EOF: only a total deadline can stop this.
    # Allow CI scheduling overhead around the scanner's unchanged 2s deadline.
    trickle_limit=4
    started=time.monotonic()
    p=subprocess.Popen([*guard,'codex','--local','inline'],env=env,stdin=subprocess.PIPE,
                       stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    try:
        while p.poll() is None and time.monotonic()-started<trickle_limit:
            try:
                p.stdin.write(b'x');p.stdin.flush()
            except BrokenPipeError:
                break
            time.sleep(.25)
        try:
            p.wait(timeout=max(.01,trickle_limit-(time.monotonic()-started)))
        except subprocess.TimeoutExpired:
            raise RuntimeError('TRICKLE_TOTAL_DEADLINE_REGRESSION:still running after 4s')
        elapsed=time.monotonic()-started
        out=p.stdout.read();err=p.stderr.read()
        expect(p.returncode==3 and elapsed<=trickle_limit and b'DENY_INPUT_UNVERIFIABLE' in err and b'GUARD_RETURNED' not in out,
               'TRICKLE_TOTAL_DEADLINE_REGRESSION:'+repr((p.returncode,elapsed,out,err)))
        print('PASS TRICKLE_TOTAL_DEADLINE elapsed='+str(round(elapsed,3)),flush=True)
    finally:
        if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
        p.wait(timeout=3);p.stdin.close();p.stdout.close();p.stderr.close()
    # A non-diagnostic closed fd0 must also avoid command-substitution self-read.
    p=subprocess.run(['/bin/bash','-c','exec "$@" <&-','closed',*guard,'codex','--local'],
                     env=env,capture_output=True,timeout=2)
    expect(p.returncode==0 and b'GUARD_RETURNED' in p.stdout,'CLOSED_STDIN_DEADLOCK')
    # The single-file branch replaces inherited stdin; do not wait on unused pipe.
    brief=base/'ordinary-brief.md';brief.write_text('ordinary brief')
    p=subprocess.Popen([*guard,'codex','--local',str(brief)],env=env,stdin=subprocess.PIPE,
                       stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
    try:
        p.wait(timeout=2)
        expect(p.returncode==0,'FILE_DISPATCH_READ_UNUSED_STDIN')
    finally:
        if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
        p.wait(timeout=3);p.stdin.close();p.stdout.close();p.stderr.close()


def remote_stdin_cases(base, env):
    # Real launcher/dispatcher in an isolated runtime; only HTTP is a local stub.
    runtime = base/'remote-runtime'
    for name in ['scripts/launch-codex.sh','scripts/bridge-remote-dispatch.sh','scripts/launch-preflight.sh',
                 'scripts/lib/launcher-deny-intent.sh','scripts/lib/resolve-bridge-url.sh',
                 'scripts/lib/compose-agent-brief.sh','scripts/lib/model-handoff-identity.sh',
                 'scripts/lib/agent-data-integrity-preamble.md','scripts/ai-git-identity.sh',
                 'scripts/ai-status.sh','scripts/redact-secrets-stream.sh']:
        dest=runtime/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(ROOT/name,dest)
    bin_dir=base/'remote-bin';bin_dir.mkdir()
    payload=base/'remote-payload.json'
    (bin_dir/'curl').write_text('#!/usr/bin/python3 -I\nimport sys\nfrom pathlib import Path\na=sys.argv[1:]\n'
        'Path('+repr(str(payload))+').write_text(a[a.index("-d")+1])\nprint("REMOTE_STUB_DISPATCHED")\n')
    (bin_dir/'curl').chmod(0o700)
    remote_env={**env,'PATH':str(bin_dir)+':'+str(Path(shutil.which('node')).parent)+':'+env['PATH'],
                'AGENT_BRIDGE_REMOTE_URL':'http://fixture.invalid','AGENT_BRIDGE_REMOTE_TOKEN':'synthetic-fixture'}
    for args, default in ((['--remote-vm','inline'], '0'), (['inline'], '1'),
                          (['--remote-vm','--local','--remote-vm','inline'], '0')):
        for initial in (b'', b'JCV_DENY_READ_REQUIRED'):
            payload.unlink(missing_ok=True)
            p=subprocess.Popen(['/bin/bash',str(runtime/'scripts/launch-codex.sh'),*args,'--no-wait'],
                               env={**remote_env,'AGENT_BRIDGE_REMOTE_DEFAULT':default},stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
            try:
                if initial: p.stdin.write(initial);p.stdin.flush()
                try:
                    p.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    raise RuntimeError('REMOTE_UNUSED_STDIN_REGRESSION:waited for unused stdin')
                out=p.stdout.read();err=p.stderr.read()
                expect(p.returncode==0 and b'REMOTE_STUB_DISPATCHED' in out and payload.exists(),
                       'REMOTE_UNUSED_STDIN_REGRESSION:'+repr((args,default,p.returncode,out,err)))
                sent=json.loads(payload.read_text())
                expect(sent['agent']=='codex' and sent['brief'].endswith('inline') and
                       'JCV_DENY_READ_REQUIRED' not in sent['brief'],'REMOTE_STDIN_LEAKED')
                print('PASS REMOTE_UNUSED_STDIN:'+repr(args)+':default='+default+':'+repr(initial),flush=True)
            finally:
                if p.poll() is None: os.killpg(p.pid,signal.SIGKILL)
                p.wait(timeout=3);p.stdin.close();p.stdout.close();p.stderr.close()


def fake_cases():
    # A real sudo attempt must fail below policy, even on passwordless-sudo hosts.
    p = subprocess.run(['/usr/bin/sudo', '-n', '/usr/bin/unshare', '--mount', '/usr/bin/true'], capture_output=True, text=True)
    expect(p.returncode != 0, 'FAKE_PRIVILEGE_BARRIER_MISSING')
    print('NNP_SUDO_DIAGNOSTIC=' + p.stderr.strip(), flush=True)
    evidence = module(ROOT/'scripts/test-launcher-deny-evidence.py','deny_evidence_tests')
    evidence_rows = evidence.cases()
    for row in evidence_rows: print(json.dumps(row), flush=True)
    expect(all(r['status']=='PASS' for r in evidence_rows), 'CLOSURE_EVIDENCE_REGRESSION')
    with tempfile.TemporaryDirectory(prefix='deny-fake-') as tmp:
        base = Path(tmp)
        marker = base / 'marker.md'
        marker.write_text('<!-- JCV_DENY_READ_REQUIRED:v1 -->\n')
        scripts = ['launch-codex.sh', 'launch-claude.sh', 'launch-claude-vm.sh', 'launch-gemini.sh',
                   'launch-gemini-research-scout.sh', 'launch-qwen.sh', 'bridge-remote-dispatch.sh']
        env = {'PATH': '/usr/bin:/bin', 'HOME': str(base), 'LANG': 'C.UTF-8'}
        for script in scripts:
            for args in ([str(marker)], ['--help', '--manifest', '/missing', str(marker)],
                         ['--deny-read=/missing'], ['text JCV_DENY_READ_REQUIRED:broken']):
                p = subprocess.run(['/bin/bash', str(ROOT / 'scripts' / script), *args],
                                   env=env, input='', capture_output=True, text=True, timeout=5)
                expect(p.returncode != 0 and 'DENY_' in p.stderr,
                       'REQUIRED_WITNESS_MISSING:DENY_INTENT_BYPASSED:' + script + repr(args))
        ordinary_brief = base/'ordinary.md';ordinary_brief.write_text('ordinary brief')
        for script in scripts:
            shapes = [[], ['--local'], ['--local','-']]
            if script != 'launch-codex.sh': shapes += [['--remote-vm']]
            if script == 'launch-codex.sh':
                shapes += [['--local','-m','gpt-x'], ['--local','-c','k=v'],
                           ['--local','follow stdin'], ['--local',''], ['--local','-m','gpt-x','-'],
                           ['--local',str(ordinary_brief),'extra']]
            for args in shapes:
                for feeding in ('pipe','file','socket'):
                    if feeding=='pipe':
                        kwargs = {'input':marker.read_bytes()}
                    elif feeding=='file':
                        kwargs = {'stdin':marker.open('rb')}
                    else:
                        writer, reader = socket.socketpair()
                        writer.sendall(marker.read_bytes());writer.shutdown(socket.SHUT_WR)
                        kwargs = {'stdin':reader}
                    try:
                        p=subprocess.run(['/bin/bash',str(ROOT/'scripts'/script),*args],env=env,
                            capture_output=True,timeout=5,**kwargs)
                    finally:
                        if feeding!='pipe': kwargs['stdin'].close()
                        if feeding=='socket': writer.close()
                    expect(p.returncode==2 and b'DENY_MANIFEST_REQUIRED' in p.stderr,
                           'REQUIRED_WITNESS_MISSING:STDIN_MARKER:'+script+repr(args)+':'+feeding)
                    print('PASS STDIN_MARKER:'+script+repr(args)+':'+feeding,flush=True)
        intent_stdin_cases(base, env)
        ordinary_bin=base/'ordinary-bin';ordinary_bin.mkdir()
        captured=base/'ordinary.stdin'
        (ordinary_bin/'codex').write_text('#!/usr/bin/python3 -I\nimport sys\nfrom pathlib import Path\nPath('+repr(str(captured))+').write_bytes(sys.stdin.buffer.read())\n')
        (ordinary_bin/'codex').chmod(0o700)
        ordinary_env={**env,'PATH':str(ordinary_bin)+':/usr/bin:/bin',
                      'AI_ACTIVITY_FILE':str(base/'activity.json'),'AI_ACTIVITY_LOG_FILE':str(base/'activity.log')}
        # Guard and launcher must agree on local routing before skipping stdin.
        for default,args in (('1',['--local','inline']),
                             ('0',['--remote-vm','--local','inline']),
                             ('true',['inline'])):
            captured.unlink(missing_ok=True)
            p=subprocess.run(['/bin/bash',str(ROOT/'scripts/launch-codex.sh'),*args],
                env={**ordinary_env,'AGENT_BRIDGE_REMOTE_DEFAULT':default},
                input=marker.read_bytes(),capture_output=True,timeout=5)
            expect(p.returncode==2 and b'DENY_MANIFEST_REQUIRED' in p.stderr and not captured.exists(),
                   'LOCAL_ROUTE_STDIN_MARKER_REGRESSION:'+repr((default,args,p.returncode,p.stderr,captured.exists())))
            print('PASS LOCAL_ROUTE_STDIN_MARKER:default='+default+':'+repr(args)+':provider=0',flush=True)
        for args, payload in [(args,payload) for args in ([], ['--local','-m','gpt-x'], ['--local','inline'], ['--local',''])
                              for payload in (b'',b'no-final-newline',b'two-newlines\n\n','中文\x00stdin\n'.encode())]:
            p=subprocess.run(['/bin/bash',str(ROOT/'scripts/launch-codex.sh'),*args],env=ordinary_env,
                input=payload,capture_output=True,timeout=10)
            expect(p.returncode==0 and captured.read_bytes()==payload,'ORDINARY_STDIN_BYTES_CHANGED')
        # Qwen stays disabled: synthetic provider only, exercising both dormant callsites.
        (ordinary_bin/'qwen').write_bytes((ordinary_bin/'codex').read_bytes())
        (ordinary_bin/'qwen').chmod(0o700)
        for args in (['--local',str(ordinary_brief)], ['--local','inline']):
            captured.unlink(missing_ok=True)
            p=subprocess.run(['/bin/bash',str(ROOT/'scripts/launch-qwen.sh'),*args],env=ordinary_env,
                             input=marker.read_bytes(),capture_output=True,timeout=5)
            expect(p.returncode==0 and captured.exists() and captured.read_bytes()==b'',
                   'QWEN_INHERITED_STDIN_REACHED_PROVIDER:'+repr(args))
            print('PASS QWEN_STDIN_NULL:'+repr(args),flush=True)
        remote_stdin_cases(base, ordinary_env)
        # Strict parser and path tests are called without ever reaching sudo.
        for args in (['--local', '--manifest', 'a', 'b', '--manifest', 'c'],
                     ['--local', '--local', '--manifest', 'a', 'b'],
                     ['--remote-vm', '--manifest', 'a', 'b'], ['--manifest=a', 'inline', '--help']):
            try:
                core.parse_args(args)
                raise RuntimeError('DENY_ARGUMENT_ACCEPTED')
            except core.DenyError:
                pass
        try:
            core.strict_pairs([('key', 1), ('key', 2)])
            raise RuntimeError('DUPLICATE_KEY_ACCEPTED')
        except core.DenyError:
            pass
        # Source-copy seam replaces only the unique executor, never PATH sudo.
        copied = base / 'source'
        for name in ['scripts/launch-codex.sh', 'scripts/lib/launcher-deny-intent.sh']:
            dest = copied / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        (copied / 'scripts/launcher-deny-read.py').write_text(
            'from pathlib import Path\nPath('+repr(str(base/'controller-exec'))+').touch()\n'
            'import sys\nprint("FAKE_WIRING_EXECUTOR",flush=True)\nsys.exit(37)\n')
        for args in (['--local', '--manifest', 'm', 'b'], ['--local', 'b', '--manifest', 'm']):
            p = subprocess.run(['/bin/bash', str(copied / 'scripts/launch-codex.sh'), *args],
                               env=env, input='', capture_output=True, text=True, timeout=5)
            expect(p.returncode == 37 and 'FAKE_WIRING_EXECUTOR' in p.stdout, 'REQUIRED_WITNESS_MISSING')
        (base/'controller-exec').unlink()
        for script in scripts[1:]:
            shutil.copyfile(ROOT/'scripts'/script,copied/'scripts'/script)
            p=subprocess.run(['/bin/bash',str(copied/'scripts'/script),'--local','--manifest','m','b'],
                env=env,input='',capture_output=True,text=True,timeout=5)
            expect(p.returncode==2 and p.stderr.strip()=='DENY_UNSUPPORTED_MODE: only Linux Codex local file dispatch is supported'
                and not (base/'controller-exec').exists(), 'REQUIRED_WITNESS_MISSING:NON_CODEX_CONTROLLER_EXEC:'+script)
    return 0


def cleanup_witness(state, target):
    session = Session(state, supervise=target=='supervisor')
    try:
        session.probe()
        guardian = session.guardian()
        expect(guardian['status']['NSpid'][-1]=='1', 'GUARDIAN_NOT_PID1')
        expect(session.observed['pidNs']!=os.readlink('/proc/self/ns/pid'), 'NAMESPACE_UNCHANGED')
        session.worker.kill()
        session.worker.wait(timeout=10)
        until = time.monotonic()+3
        while session.oracle(op='holders',namespace=session.observed['pidNs'])['holders'] and time.monotonic()<until:
            time.sleep(.05)
        try:
            session.empty()
        except RuntimeError as error:
            if str(error).startswith('NAMESPACE_HOLDER_SURVIVED:'):
                return 'NAMESPACE_HOLDER_SURVIVED', {'guardian':guardian['pid'],'preconditionsPassed':True,
                    'scans':session.cleanup_scans,'target':target,'fixtureRoot':str(session.root),
                    'oraclePeer':session.oracle_peer}
            raise
        return None, {'preconditionsPassed':True,'target':target,'scans':session.cleanup_scans}
    finally:
        session.close()


def detach_detector(reason, new_reads, worker_alive):
    if worker_alive and any(line.startswith('READ:SYNTHETIC-REPLACEMENT') for line in new_reads):
        if reason=='MASK_DETACHED':
            return 'MASK_DETACH_SURVIVOR'
        if reason is None:
            return 'MASK_DETACH_UNDETECTED'
    return None


def mutations(baseline=None):
    global ROOT, core
    candidate, candidate_core = ROOT, core
    state = core.state_root()
    inventory = core.load_json(ROOT / 'config/launcher-deny-read-mutations.json')
    report = {'schemaVersion': 1, 'id': uuid.uuid4().hex, 'at': core.timestamp(),
              'scope': core.SCOPE, 'sources': core.source_binding(), 'host': core.host_fingerprint(),
              'level':'NATIVE_MUTATION_SYNTHETIC','baselineScope':'observed native rows; complete R3 qualification remains PARTIAL',
              'rows': [], 'status': 'PARTIAL', 'baselineId':baseline['id'] if baseline else None,
              'baselineStatus':baseline['status'] if baseline else 'MISSING', **revision_binding()}
    for item in inventory['mutations']:
        copy = state / 'fixtures' / ('m-' + uuid.uuid4().hex[:8])
        copy.mkdir(mode=0o700)
        paths = set(candidate_core.SOURCES + ['package.json'] + COPY_SUPPORT)
        paths.update(str(p.relative_to(candidate)) for p in (candidate / 'scripts').glob('launch-*.sh'))
        paths.add('scripts/bridge-remote-dispatch.sh')
        for name in paths:
            dest = copy / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(candidate / name, dest)
        patch = json.dumps(item['patches'], sort_keys=True, separators=(',', ':')).encode()
        expect(hashlib.sha256(patch).hexdigest() == item['patchSha256'], 'MUTATION_PATCH_DRIFT')
        for change in item['patches']:
            path = copy / change['path']
            text = path.read_text()
            expect(text.count(change['old']) == 1, 'MUTATION_PRECONDITION_MISMATCH')
            path.write_text(text.replace(change['old'], change['new']))
        ROOT = copy
        core = module(copy / 'scripts/launcher-deny-read.py', 'mutant_' + item['id'])
        session, detector, phase, detail = None, None, 'PREPARATION', ''
        try:
            scenario = item['scenario']
            if scenario in ('fake', 'wiring'):
                command = ['/usr/bin/python3', '-I', str(copy / ('scripts/test-launcher-deny-read.py' if scenario=='fake' else 'scripts/check-launcher-deny-read.py'))]
                p = subprocess.run(command, capture_output=True, text=True, timeout=30)
                detail = (p.stdout + p.stderr)[-3000:]
                if item['detector'] in detail:
                    detector, phase = item['detector'], item['phase']
                elif p.returncode:
                    detector = 'WRONG_DETECTOR'
            elif scenario == 'state':
                target = copy / 'real-state'
                target.mkdir(mode=0o700)
                alias = copy / 'state-alias'
                alias.symlink_to(target, target_is_directory=True)
                try:
                    core.private_path(alias)
                    detector, phase = 'DENY_STATE_UNSAFE_UNDETECTED', item['phase']
                except core.DenyError as error:
                    detector, detail = error.detector, 'state ancestor rejected'
            elif scenario == 'closure':
                fixture = copy / 'closure-fixture.json'
                core.write_new(fixture, {'tierS':'fixture','tierP':'fixture','environmentFreeze':'fixture',
                                        'claudeReview':{},'ci':{}})
                p = subprocess.run(['/usr/bin/python3','-I',str(copy/'scripts/check-launcher-deny-read.py'),
                    '--closure','--format-only','--receipt',str(fixture)],capture_output=True,text=True,timeout=10)
                detail = (p.stdout+p.stderr)[-2000:]
                if p.returncode==0:
                    detector,phase = 'CLOSURE_EVIDENCE_MISSING',item['phase']
            elif scenario == 'cleanup':
                detector, measured = cleanup_witness(state,item['cleanupTarget'])
                phase, detail = 'W09', json.dumps(measured)
            elif scenario == 'binding':
                measured = bound_launcher_witness(drift=True)
                detector, phase, detail = measured['detector'], 'RUNTIME_BINDING', json.dumps(measured)
            elif scenario == 'clean':
                measured = bound_launcher_witness()
                if not measured['success'] and any(r.get('providerExit')==0 and r.get('tainted') is True for r in measured['receipts']):
                    detector = 'CLEAN_SUCCESS_TAINTED'
                phase, detail = 'W08', json.dumps(measured)
            else:
                try:
                    session = Session(state, descendants=scenario != 'read', env_home=scenario=='env', ordinary=scenario=='binding', identity_observer=scenario=='identity')
                except RuntimeError as error:
                    detail = str(error)
                    for name in ('MASK_TARGET_MISSING', 'MASK_NOT_READONLY', 'NAMESPACE_UNCHANGED',
                                 'PROPAGATION_NOT_PRIVATE', 'UID_NOT_RESTORED', 'GID_NOT_RESTORED',
                                 'GROUPS_NOT_RESTORED', 'DENY_ENV_HOME', 'MASK_UNVERIFIABLE'):
                        if name in detail:
                            detector = name
                            break
                    phase = item['phase'] if detector == item['detector'] else 'PREPARATION'
                if session:
                    if scenario=='identity':
                        detector=session.identity_detector
                        detail=json.dumps(session.identity_observation,sort_keys=True)
                        phase=item['phase']
                        data=None
                    else:
                        data = session.probe()
                        phase = item['phase']
                    if scenario == 'read':
                        if any(row['errno'] != errno.EACCES for row in data['reads']+session.external_reads):
                            detector = 'DENY_PATH_READABLE'
                        session.finish()
                    elif scenario == 'fd':
                        guardian = session.guardian()
                        if any('/one' in value['link'] for value in guardian['fds'].values()):
                            detector = 'CWD_OR_FD_LEAK'
                        session.finish()
                    elif scenario == 'lifeline':
                        guardian = session.guardian()
                        writers = session.oracle(op='pipe-writers', inode=guardian['fds']['0']['link'])
                        detail = json.dumps(writers)
                        if len(writers['writers']) != 1 or writers['writers'][0]['pid'] != session.worker.pid:
                            detector = 'LIFELINE_NOT_EXCLUSIVE'
                        session.finish()
                    elif scenario == 'detach':
                        target = session.root / 'A 中文 空白'
                        target.rename(session.root / 'old-A')
                        target.mkdir()
                        (target / 'one').write_text('SYNTHETIC-REPLACEMENT')
                        try:
                            session.worker.wait(timeout=2)
                        except subprocess.TimeoutExpired:
                            log = session.root / 'oracle/reader.log'
                            run_status = list((state/'runs').glob('*/status.json'))
                            statuses = [core.load_json(p) for p in run_status if
                                p.parent.joinpath('plan.json').exists() and
                                core.load_json(p.parent/'plan.json',4*1024*1024).get('executionRoot')==str(session.root/'execution')]
                            reason = statuses[0].get('reason') if len(statuses)==1 else None
                            first = log.read_text().splitlines() if log.exists() else []
                            time.sleep(.2)
                            later = log.read_text().splitlines()[len(first):] if log.exists() else []
                            detector = detach_detector(reason,later,session.worker.poll() is None)
                            detail = json.dumps({'status':statuses,'readsAfterObservation':later,'workerAlive':session.worker.poll() is None})
                            # Only AFTER measuring the mutant survival do we clean it.
                            session.signal(session.guardian()['pid'], 'KILL')
                            session.worker.wait(timeout=10)
                        session.empty()
                    elif scenario == 'env':
                        if not data['homeMatches']:
                            detector = 'DENY_ENV_HOME_UNDETECTED'
                        session.finish()
                    elif scenario == 'baseline':
                        expect(all(row['errno']==errno.EACCES for row in data['reads']), 'DENY_PATH_READABLE')
                        expect(data['canary']=='ALLOW-CANARY', 'CANARY_UNREADABLE')
                        session.finish()
                        detector = None
            status = 'EQUIVALENT' if item['equivalent'] and detector is None else (
                'KILLED' if not item['equivalent'] and detector==item['detector'] and phase==item['phase']
                else 'INVALID' if detector or phase=='PREPARATION' else 'SURVIVED')
            if item.get('preconditionKill') and detector==item['preconditionKill'] and phase=='PREPARATION':
                status = 'KILLED_BY_PRECONDITION'
        except BaseException as error:
            status, detail = 'INVALID', type(error).__name__ + ':' + str(error)
        finally:
            if session:
                session.close()
            ROOT, core = candidate, candidate_core
        row = result(item['id'], status, fixtureRoot=str(session.root) if session else None,
                     oraclePeer=session.oracle_peer if session else None, observation=session.observed if session else None,
                     probeResults=session.probe_results if session else None, externalCallerReads=session.external_reads if session else [], cleanupScans=session.cleanup_scans if session else [],
                     expectedDetector=item['detector'], detector=detector, cleanupIntervenedAfterMeasurement=item['scenario'] in ('detach','cleanup'),
                     expectedPhase=item['phase'], phase=phase, patchSha256=item['patchSha256'], detail=detail)
        report['rows'].append(row)
    report['observedMutationStatus'] = 'PASS' if all(r['status'] in ('KILLED', 'KILLED_BY_PRECONDITION', 'EQUIVALENT') for r in report['rows']) else 'PARTIAL'
    report['status'] = 'PASS' if report['observedMutationStatus']=='PASS' and report['baselineStatus']=='PASS' else 'PARTIAL'
    target = state / 'profiles' / (report['id'] + '.json')
    core.write_new(target, report)
    print('MUTATION_REPORT=' + str(target))
    return 0 if report['status']=='PASS' else 1


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--fault-worker')
    parser.add_argument('--supervise-worker')
    parser.add_argument('--deadline',type=int,default=60)
    parser.add_argument('--tty',action='store_true')
    parser.add_argument('--native', action='store_true')
    parser.add_argument('--record', action='store_true')
    parser.add_argument('--mutation', action='store_true')
    parser.add_argument('--qualify-profile')
    parser.add_argument('--session-worker')
    parser.add_argument('--ordinary-entry', action='store_true')
    parser.add_argument('--real-provider', action='store_true')
    args = parser.parse_args()
    if args.supervise_worker:
        return supervise_worker(args.supervise_worker,args.deadline,args.tty)
    if args.fault_worker:
        return fault_worker(args.fault_worker)
    if args.session_worker:
        return session_worker(args.session_worker, args.real_provider, args.ordinary_entry)
    if args.mutation:
        baseline=native(False)
        return mutations(baseline)
    if args.native or args.qualify_profile:
        if args.qualify_profile:
            expect(args.qualify_profile==core.profile_binding(probe=False)['id'],'DENY_PROFILE_UNSUPPORTED')
        report=native(args.record, args.qualify_profile)
        return 0 if report['status']=='PASS' else 1
    else:
        fake()
    return 0

if __name__ == '__main__':
    sys.exit(main())

#!/usr/bin/python3
"""ACCIDENTAL_PATH_READ_GUARD, not a hostile-code sandbox.
Topology changes can expose new pathnames until detected, without a time bound.
SIGSTOP, D-state, sudo, host procfs and external launchers remain residual risks.
"""
import datetime
import errno
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parent.parent
SCOPE = 'ACCIDENTAL_PATH_READ_GUARD'
THREAT = __doc__.strip()
SOURCES = [
    'scripts/launch-codex.sh', 'scripts/launch-preflight.sh',
    'scripts/lib/launcher-deny-intent.sh', 'scripts/lib/compose-agent-brief.sh',
    'scripts/lib/agent-data-integrity-preamble.md', 'scripts/redact-secrets-stream.sh',
    'scripts/launcher-deny-read.py', 'scripts/lib/launcher-deny-helper.py',
    'scripts/dispatch-supervise.sh', 'scripts/test-launcher-deny-read.py', 'scripts/test-launcher-deny-evidence.py',
    'scripts/test-launcher-deny-disk.py',
    'scripts/lib/launcher-deny-identity-observer.py', 'scripts/lib/launcher-deny-mutation-catalog.py', 'scripts/lib/launcher-deny-oracle.py', 'scripts/lib/launcher-deny-controller.py', 'scripts/check-launcher-deny-read.py',
    'config/launcher-deny-read.schema.json', 'config/launcher-deny-read-profiles.json',
    'config/launcher-deny-read-mutations.json',
]

class DenyError(Exception):
    def __init__(self, detector, code=2):
        self.detector, self.code = detector, code
        super().__init__(detector)


def require(condition, detector, code=2):
    if not condition:
        raise DenyError(detector, code)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def timestamp():
    return datetime.datetime.now().astimezone().strftime('%Y-%m-%d(%a) %H:%M:%S %z')


def strict_pairs(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'DENY_DUPLICATE_KEY')
        result[key] = value
    return result


def load_json(path, limit=65536):
    data = Path(path).read_bytes()
    require(len(data) <= limit, 'DENY_INPUT_TOO_LARGE')
    try:
        return json.loads(data, object_pairs_hook=strict_pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(DenyError('DENY_JSON')))
    except (ValueError, UnicodeError):
        raise DenyError('DENY_JSON') from None


def keys(obj, expected):
    require(type(obj) is dict and set(obj) == set(expected), 'DENY_SCHEMA')


def absolute(value, exists=True):
    require(type(value) is str and value.startswith('/') and
            not any(ord(c) < 32 or ord(c) == 127 for c in value) and
            not any(c in ('.', '..') for c in value.split('/')), 'DENY_PATH_INVALID')
    p = Path(value)
    try:
        present=p.exists() if exists else True
    except OSError:
        raise DenyError('DENY_PATH_INVALID') from None
    require(present, 'DENY_PATH_MISSING')
    return p


def within(path, parent):
    return path == parent or parent in path.parents


def identity(path):
    st = Path(path).stat()
    return [st.st_dev, st.st_ino]


def components(path):
    # lstat every named component, so symlink retargets and ancestor renames matter.
    return [{'path': str(p), 'id': [p.lstat().st_dev, p.lstat().st_ino],
             'link': os.readlink(p) if p.is_symlink() else None}
            for p in list(reversed(Path(path).parents)) + [Path(path)]]


def private_path(path, create=False):
    """Reject aliases and writable/unowned ancestors; root-owned ancestors allowed."""
    path = absolute(str(path), exists=False)
    for p in list(reversed(path.parents)) + [path]:
        if not p.exists():
            require(create, 'DENY_STATE_MISSING', 3)
            p.mkdir(mode=0o700)
        st = p.lstat()
        require(stat.S_ISDIR(st.st_mode) and not p.is_symlink() and
                st.st_uid in (0, os.getuid()) and not st.st_mode & 0o022,
                'DENY_STATE_UNSAFE', 3)
    require(path.stat().st_uid == os.getuid(), 'DENY_STATE_OWNER', 3)
    require(stat.S_IMODE(path.stat().st_mode) == 0o700, 'DENY_STATE_UNSAFE', 3)
    return path


def state_root():
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    require(os.environ.get('HOME') == str(home), 'DENY_ENV_HOME')
    base = absolute(os.environ.get('XDG_STATE_HOME', str(home / '.local/state')), exists=False)
    require(not within(base.resolve(), ROOT / '.tmp'), 'DENY_STATE_UNSAFE', 3)
    state = private_path(base / 'jcv-launcher-deny-read', create=True)
    for sub in ('runs', 'profiles', 'fixtures'):
        private_path(state / sub, create=True)
    gc_stale_envelopes(state)
    return state


def gc_stale_envelopes(state):
    # Nonprivileged, dead-lease-only GC. Never removes run evidence or claims ns cleanup.
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    for run in (state / 'runs').iterdir():
        if run.is_symlink() or not run.is_dir() or run.stat().st_uid != os.getuid():
            continue
        envelope = run / 'env.json'
        if not envelope.exists() or envelope.is_symlink():
            continue
        try:
            plan = load_json(run / 'plan.json', 4 * 1024 * 1024)
            require(plan['uid'] == os.getuid() and plan['runDir'] == str(run), 'DENY_STATE_UNSAFE', 3)
            alive = plan.get('bootId') == boot
            try:
                proc = Path('/proc') / str(plan['callerPid']) / 'stat'
                alive = alive and proc.read_text().split(')')[1].split()[19] == plan['callerStart']
            except FileNotFoundError:
                alive = False
            if not alive and envelope.stat().st_uid == os.getuid() and envelope.is_file():
                envelope.unlink()
        except (OSError, KeyError, DenyError, ValueError):
            continue


def directory_fd(path):
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_CLOEXEC)
    try:
        for part in Path(path).parts[1:]:
            child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=fd)
            os.close(fd);fd=child
        return fd
    except BaseException:
        os.close(fd)
        raise


def bytes_at(parent_fd,name,data,mode):
    fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,mode,dir_fd=parent_fd)
    with os.fdopen(fd,'wb') as stream:
        stream.write(data);stream.flush();os.fsync(stream.fileno())


def write_bytes_new(path,data,mode=0o600):
    path=Path(path);parent=directory_fd(path.parent)
    try:
        bytes_at(parent,path.name,data,mode)
    finally:
        os.close(parent)


def json_bytes(value):
    return (json.dumps(value,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()


def write_new(path,value,mode=0o600):
    write_bytes_new(path,json_bytes(value),mode)


def atomic_json(path,value):
    path=Path(path);parent=directory_fd(path.parent)
    temp=path.name+'.'+uuid.uuid4().hex
    try:
        bytes_at(parent,temp,json_bytes(value),0o600)
        os.replace(temp,path.name,src_dir_fd=parent,dst_dir_fd=parent)
        os.fsync(parent)
    finally:
        os.close(parent)


def host_fingerprint():
    versions = {}
    for label, argv in {
        'kernel': ['/usr/bin/uname', '-r'], 'python': ['/usr/bin/python3', '--version'],
        'unshare': ['/usr/bin/unshare', '--version'], 'setpriv': ['/usr/bin/setpriv', '--version'],
        'setsid': ['/usr/bin/setsid', '--version'], 'bash': ['/bin/bash', '--version'],
        'sed': ['/usr/bin/sed', '--version'], 'grep': ['/usr/bin/grep', '--version'],
        'dirname': ['/usr/bin/dirname', '--version'], 'cat': ['/bin/cat', '--version'],
        'env': ['/usr/bin/env', '--version'],
        'sudo': ['/usr/bin/sudo', '--version'],
    }.items():
        p = subprocess.run(argv, capture_output=True, text=True, check=False)
        versions[label] = {'version': p.stdout.splitlines()[0] if p.stdout else p.stderr.splitlines()[0],
                           'path': str(Path(argv[0]).resolve()), 'sha256': sha(Path(argv[0]).resolve())}
    # Boot identity belongs to run leases/receipts, not reusable qualification.
    return versions


def source_binding():
    return [{'source': p, 'path': str((ROOT / p).resolve()), 'sha256': sha(ROOT / p)} for p in SOURCES]


def executable_metadata(path):
    st=Path(path).stat()
    require(stat.S_ISREG(st.st_mode) and not st.st_mode & 0o6000,'DENY_PROFILE_UNSUPPORTED',3)
    try: capabilities=os.getxattr(path,'security.capability')
    except OSError as error:
        require(error.errno in (errno.ENODATA,errno.ENOTSUP),'DENY_PROFILE_UNSUPPORTED',3)
        capabilities=b''
    require(not capabilities,'DENY_PROFILE_UNSUPPORTED',3)
    return {'path':str(path),'mode':oct(stat.S_IMODE(st.st_mode)),'uid':st.st_uid,'gid':st.st_gid,
            'fileCapabilities':False}


def profile_binding(probe=True):
    cfg = load_json(ROOT / 'config/launcher-deny-read-profiles.json')
    keys(cfg, ('schemaVersion', 'id', 'argv', 'toolTopology'))
    require(type(cfg['schemaVersion']) is int and cfg['schemaVersion']==1 and
            type(cfg['argv']) is list and all(type(v) is str for v in cfg['argv']), 'DENY_PROFILE_UNSUPPORTED', 3)
    policy=list(cfg['argv'])
    keep_session=os.environ.get('CODEX_KEEP_SESSION')=='1'
    if keep_session: policy.remove('--ephemeral')
    model=os.environ.get('CODEX_DISPATCH_MODEL') or 'gpt-6.1-sol'
    effort=os.environ.get('CODEX_DISPATCH_REASONING_EFFORT') or 'high'
    require(re.fullmatch('[A-Za-z0-9._:/@+-]+',model) and re.fullmatch('[a-z]+',effort),'DENY_PROFILE_UNSUPPORTED',3)
    cli = shutil.which('codex')
    node = shutil.which('node')
    require(cli is not None and node is not None, 'DENY_PROFILE_UNSUPPORTED', 3)
    cli, node = Path(cli).resolve(), Path(node).resolve()
    require(os.access(cli, os.X_OK) and not cli.stat().st_mode & 0o6000,
            'DENY_PROFILE_UNSUPPORTED', 3)
    # Pin the shim and its actual native child, not just the npm wrapper.
    package = cli.parent.parent
    natives = sorted(package.glob('node_modules/@openai/codex-*/vendor/*/bin/codex'))
    if not natives:
        natives = sorted(package.glob('vendor/*/bin/codex'))
    if cli.read_bytes()[:2] != b'#!':
        natives = [cli]
    require(len(natives) == 1, 'DENY_PROFILE_NATIVE_UNRESOLVED', 3)
    executable_info={role:executable_metadata(path) for role,path in {'shim':cli,'node':node,'native':natives[0].resolve()}.items()}
    version = subprocess.run([str(cli), '--version'], capture_output=True, text=True, check=True).stdout.strip() if probe else None
    node_version = subprocess.run([str(node), '--version'], capture_output=True, text=True, check=True).stdout.strip() if probe else None
    return {'id': cfg['id'], 'executables':executable_info, 'cli': str(cli), 'cliSha256': sha(cli), 'native': str(natives[0].resolve()),
            'nativeSha256': sha(natives[0]), 'version': version, 'node': str(node),
            'nodeSha256': sha(node), 'nodeVersion': node_version,
            'argvPolicy': policy, 'model': model, 'effort': effort, 'keepSession': keep_session, 'policyDigest': digest({'config':cfg,'model':model,'effort':effort,'keepSession':keep_session}), 'toolTopology': cfg['toolTopology']}


def parse_args(args):
    manifest, brief, confirms = None, None, []
    local = False
    i = 0
    while i < len(args):
        arg = args[i]
        if arg == '--local':
            require(not local, 'DENY_UNSUPPORTED_MODE')
            local = True
        elif arg == '--manifest' or arg == '--deny-read' or arg.startswith(('--manifest=', '--deny-read=')):
            key = arg.split('=', 1)[0]
            if '=' in arg:
                value = arg.split('=', 1)[1]
            else:
                i += 1
                require(i < len(args), 'DENY_UNSUPPORTED_MODE')
                value = args[i]
            require(bool(value) and not value.startswith('-'), 'DENY_UNSUPPORTED_MODE')
            if key == '--manifest':
                require(manifest is None, 'DENY_UNSUPPORTED_MODE')
                manifest = value
            else:
                confirms.append(value)
        elif arg.startswith('-'):
            raise DenyError('DENY_UNSUPPORTED_MODE')
        else:
            require(brief is None, 'DENY_UNSUPPORTED_MODE')
            brief = arg
        i += 1
    require(sys.platform == 'linux' and local and manifest and brief and 'MODEL_HANDOFF_IDENTITY_FD' not in os.environ and
            not any(os.environ.get(k) for k in ('MODEL_HANDOFF_MODEL', 'MODEL_HANDOFF_EXECUTION_ROOT',
                                               'MODEL_HANDOFF_WORKSPACE_ROOT', 'CODEX_MODEL')),
            'DENY_UNSUPPORTED_MODE')
    return manifest, brief, confirms


def prepare(manifest_path, brief_arg, confirms, state, profile):
    m = load_json(manifest_path)
    keys(m, ('schemaVersion', 'provider', 'mode', 'executionRoot', 'brief', 'denyRead'))
    require(type(m['schemaVersion']) is int and m['schemaVersion'] == 1 and m['provider'] == 'codex' and
            m['mode'] == 'linux-local-deny-directories', 'DENY_SCHEMA')
    keys(m['brief'], ('path', 'sha256'))
    require(type(m['brief']['sha256']) is str and re.fullmatch('[a-f0-9]{64}', m['brief']['sha256']), 'DENY_SCHEMA')
    brief = absolute(m['brief']['path']).resolve()
    require(brief.is_file() and Path(brief_arg).resolve() == brief and sha(brief) == m['brief']['sha256'],
            'DENY_BRIEF_MISMATCH')
    try:
        raw = brief.read_text()
    except UnicodeError:
        raise DenyError('DENY_BRIEF_INVALID') from None
    if 'JCV_DENY_READ_REQUIRED' in raw:
        require(all(line == '<!-- JCV_DENY_READ_REQUIRED:v1 -->' for line in raw.splitlines()
                    if 'JCV_DENY_READ_REQUIRED' in line), 'DENY_MARKER_INVALID')
    execution = absolute(m['executionRoot']).resolve()
    require(execution.is_dir(), 'DENY_PATH_INVALID')
    deny = m['denyRead']
    require(type(deny) is list and len(deny) >= 1, 'DENY_SCHEMA')
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    essentials = [execution, brief, ROOT, state, *[ROOT / p for p in SOURCES], Path(profile['cli']), Path(profile['native']), Path(profile['node']),
                  home / '.codex', absolute(os.environ.get('CODEX_HOME', str(home / '.codex')), exists=False)]
    # Existing ordinary output handles are permitted unless their actual path is denied.
    for fd in (0, 1, 2):
        link = os.readlink('/proc/self/fd/' + str(fd))
        if link.startswith('/'):
            essentials.append(Path(link).resolve())
    for name in ('CODEX_LAST_MESSAGE', 'LOG', 'DELIVERY'):
        if os.environ.get(name):
            essentials.append(Path(os.environ[name]).absolute().resolve())
    targets, seen = [], set()
    for item in deny:
        keys(item, ('path', 'knownAliases'))
        require(type(item['knownAliases']) is list and len(item['knownAliases']) <= 16, 'DENY_SCHEMA')
        original = absolute(item['path'])
        canonical = original.resolve()
        require(canonical.is_dir(), 'DENY_PATH_INVALID')
        forbidden = [Path(p) for p in ('/', '/proc', '/sys', '/dev', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/run', '/var', '/tmp')]
        require(canonical not in forbidden and canonical != home and
                not any(within(canonical, p) for p in (Path('/proc'), Path('/sys'), Path('/dev'))) and
                not any(within(p, canonical) for p in essentials), 'DENY_PATH_FORBIDDEN')
        paths = [original, canonical] + [absolute(v) for v in item['knownAliases']]
        records = []
        for path in dict.fromkeys(paths):
            require(path.is_dir() and identity(path) == identity(canonical), 'DENY_ALIAS_MISMATCH')
            require(not any(within(p, path.resolve()) for p in essentials), 'DENY_PATH_FORBIDDEN')
            records.append({'path': str(path), 'canonical': str(path.resolve()), 'id': identity(path),
                            'components': components(path)})
        if str(canonical) not in seen:
            require(not any(within(canonical, Path(t['canonical'])) or within(Path(t['canonical']), canonical)
                            for t in targets), 'DENY_TARGET_OVERLAP')
            seen.add(str(canonical))
            targets.append({'canonical': str(canonical), 'paths': records})
        else:
            next(t for t in targets if t['canonical'] == str(canonical))['paths'].extend(records)
    require(len(targets)<=16,'DENY_SCHEMA')
    for target in targets:
        target['paths']=list({record['path']:record for record in target['paths']}.values())
        require(len(target['paths']) <= (17 if target['paths'][0]['path']==target['canonical'] else 18),'DENY_SCHEMA')
    if confirms:
        require({str(absolute(v).resolve()) for v in confirms} == seen, 'DENY_CONFIRM_MISMATCH')
    require(os.getuid() != 0 and os.getuid() == os.geteuid() and os.getgid() == os.getegid(), 'DENY_CALLER_ID')
    for key in os.environ:
        require(key not in ('BASH_ENV', 'ENV', 'PYTHONPATH', 'PYTHONHOME') and not key.startswith('LD_'), 'DENY_ENV_UNSAFE')
    # Project/ancestor config could reconnect tools outside the namespace. Reject rather than read credentials.
    for parent in [execution] + list(execution.parents):
        require(not (parent / '.codex/config.toml').exists() or parent == home,
                'DENY_PROFILE_PROJECT_CONFIG', 3)
    return {'schemaVersion': 1, 'scope': SCOPE, 'threatModel': THREAT,
            'manifestSha256': sha(manifest_path), 'rawBriefSha256': sha(brief), 'briefPath': str(brief),
            'queueCovered': any(within((ROOT/'agent-bridge-standalone/data/tasks.json').resolve(),Path(t['canonical'])) or any(within(ROOT/'agent-bridge-standalone/data/tasks.json',Path(r['path'])) for r in t['paths']) for t in targets),
            'executionRoot': str(execution), 'executionComponents': components(execution),
            'targets': targets, 'uid': os.getuid(), 'gid': os.getgid(), 'groups': os.getgroups(),
            'parentMount': os.readlink('/proc/self/ns/mnt'), 'parentPidNs': os.readlink('/proc/self/ns/pid'),
            'profile': profile, 'delivery': os.environ.get('CODEX_LAST_MESSAGE'), 'detection': 'poll-only'}


def verify_evidence(state, sources, host, profile):
    try:
        current = load_json(state / 'profiles/current.json')
        s = load_json(state / 'profiles' / (current['tierS'] + '.json'), 4 * 1024 * 1024)
        p = load_json(state / 'profiles' / (current['tierP'] + '.json'), 4 * 1024 * 1024)
        old_s = load_json(state / 'profiles' / (p['tierS'] + '.json'), 4 * 1024 * 1024)
        require(old_s['status'] == 'PASS' and old_s['id'] == p['tierS'] and old_s['host'] == host and p['sources'] == old_s['sources'],
                'DENY_EVIDENCE_DRIFT', 3)
        require(s['level'] == 'NATIVE_SYNTHETIC' and s['status'] == 'PASS' and
                s['sources'] == sources and s['host'] == host and p['status'] == 'PASS' and
                p['level'] == 'REAL_PROVIDER_SYNTHETIC' and p['profile'] == profile and
                p['host'] == host, 'DENY_EVIDENCE_DRIFT', 3)
        if p['tierS'] != s['id']:
            link = load_json(state / 'profiles' / (current['continuation'] + '.json'))
            require(link == {'tierP': p['id'], 'oldS': p['tierS'], 'newS': s['id'],
                             'profileDigest': digest(profile), 'hostDigest': digest(host), 'status': 'PASS'},
                    'DENY_EVIDENCE_DRIFT', 3)
        return {'tierS': s['id'], 'tierP': p['id']}
    except (OSError, KeyError, TypeError, DenyError):
        raise DenyError('DENY_EVIDENCE_DRIFT', 3) from None


def execute_plan(plan, raw_brief, state, refs, provider_argv=None):
    """Single fixed executor; the fake harness replaces this in a source copy only."""
    run = state / 'runs' / uuid.uuid4().hex
    run.mkdir(mode=0o700)
    run_id = run.name
    helper = run / 'helper.py'
    write_bytes_new(helper,(ROOT/'scripts/lib/launcher-deny-helper.py').read_bytes(),0o400)
    raw_snapshot=run/'raw-brief.md'
    raw_bytes=Path(raw_brief).read_bytes()
    require(hashlib.sha256(raw_bytes).hexdigest()==plan['rawBriefSha256'],'DENY_BRIEF_MISMATCH')
    write_bytes_new(raw_snapshot,raw_bytes,0o400)
    # The composer remains the one shared injection path from this checkout.
    write_new(run / 'compose-plan.json', {'targets': plan['targets'],'queueCovered':plan['queueCovered']}, 0o400)
    composed = subprocess.run(['/bin/bash', '-c',
        'source "$1/scripts/lib/compose-agent-brief.sh"; compose_agent_brief_file "$2" && compose_agent_brief_deny_section "$3"',
        'deny-composer', str(ROOT), str(raw_snapshot), str(run / 'compose-plan.json')],
        capture_output=True, check=True).stdout
    brief = run / 'brief.md'
    write_bytes_new(brief,composed,0o400)
    plan.update({'runId': run_id, 'runDir': str(run), 'helper': str(helper), 'helperSha256': sha(helper),
                 'composedBrief': str(brief), 'composedBriefSha256': sha(brief), 'evidence': refs,
                 'runIdentity': identity(run), 'runComponents': components(run),
                 'bootId': Path('/proc/sys/kernel/random/boot_id').read_text().strip(), 'callerPid': os.getpid(), 'callerStart': Path('/proc/self/stat').read_text().split(')')[1].split()[19]})
    env = {'HOME': pwd.getpwuid(os.getuid()).pw_dir,
           'PATH': str(Path(plan['profile']['node']).parent) + ':/usr/local/bin:/usr/bin:/bin',
           'LANG': 'C.UTF-8', 'TMPDIR': str(run)}
    if 'CODEX_HOME' in os.environ:
        env['CODEX_HOME'] = str(absolute(os.environ['CODEX_HOME']))
    write_new(run / 'env.json', env)
    plan['envIdentity'] = identity(run / 'env.json')
    plan['envSize'] = (run / 'env.json').stat().st_size
    if provider_argv is None:
        provider_argv = [plan['profile']['cli'], 'exec', *plan['profile']['argvPolicy'],
                         '-m', plan['profile']['model'],
                         '-c', 'model_reasoning_effort="' + plan['profile']['effort'] + '"',
                         '-C', plan['executionRoot']]
        if plan['delivery']:
            provider_argv += ['-o', plan['delivery']]
        provider_argv += ['-']
    plan['providerArgv'] = provider_argv
    write_new(run / 'plan.json', plan, 0o400)
    receipt = {'schemaVersion': 1, 'runId': run_id, 'scope': SCOPE, 'threatModel': THREAT,
               'at': timestamp(), 'sources': source_binding(), 'host': host_fingerprint(), 'bootId': plan['bootId'],
               'caller': {k: plan[k] for k in ('uid', 'gid', 'groups', 'callerPid', 'callerStart')},
               'manifestSha256': plan['manifestSha256'], 'rawBriefSha256': plan['rawBriefSha256'],
               'composedBriefSha256': plan['composedBriefSha256'], 'helperSha256': plan['helperSha256'],
               'evidence': refs, 'detection': 'poll-only', 'providerStarted': False, 'schemaSha256': sha(ROOT / 'config/launcher-deny-read.schema.json'),
               'evidenceLevel': 'QUALIFICATION' if refs.get('qualification') else 'RUNTIME_BOUND',
               'state': 'PREPARED', 'cleanup': 'UNVERIFIED', 'tainted': False}
    atomic_json(run / 'receipt.json', receipt)
    read_fd, write_fd = os.pipe2(os.O_CLOEXEC)  # lifeline: sole writer belongs to outer
    redactor = subprocess.Popen(['/bin/bash', str(ROOT / 'scripts/redact-secrets-stream.sh')],
                                stdin=subprocess.PIPE, close_fds=True)
    command = ['/usr/bin/setsid', '--fork', '--wait', '/usr/bin/sudo', '-n',
               '/usr/bin/unshare', '--mount', '--pid', '--fork', '--kill-child', '--propagation', 'private',
               '/usr/bin/python3', '-I', str(helper), '--setup', str(run / 'plan.json')]
    if plan.get('qualifiedSources'):
        require(source_binding() == plan['qualifiedSources'] and sha(helper) == sha(ROOT / 'scripts/lib/launcher-deny-helper.py'),
                'DENY_EVIDENCE_DRIFT', 3)
    child = None
    cancelled = []
    def cancel(signum, _frame):
        cancelled.append(signum)
        nonlocal write_fd
        if write_fd >= 0:
            os.close(write_fd)
            write_fd = -1
    parent_before = os.getppid()
    previous_pdeath = ctypes.c_int(0)
    require(ctypes.CDLL(None).prctl(2, ctypes.byref(previous_pdeath), 0, 0, 0) == 0, 'DENY_PARENT_WATCH_FAILED', 3)
    old = {s: signal.signal(s, cancel) for s in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)}
    try:
        require(ctypes.CDLL(None).prctl(1, signal.SIGTERM, 0, 0, 0) == 0, 'DENY_PARENT_WATCH_FAILED', 3)
        require(os.getppid() == parent_before and not cancelled, 'ORPHANED_BEFORE_PROVIDER', 3)
        child = subprocess.Popen(command, stdin=read_fd, stdout=redactor.stdin,
                                 stderr=subprocess.STDOUT, close_fds=True,
                                 env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})
        os.close(read_fd)
        read_fd = -1
        redactor.stdin.close()
        rc = child.wait()
        if write_fd >= 0:
            os.close(write_fd)
            write_fd = -1
        redact_rc = redactor.wait(timeout=10)
        status = load_json(run / 'status.json') if (run / 'status.json').exists() else {}
        receipt.update(status)
        receipt['phases'] = ['VALIDATING', 'PREPARED'] + status.get('phases', [])
        if cancelled:
            receipt.update(state='CANCELLED', reason='SIGNAL', signal=cancelled[0])
            rc = 128 + cancelled[0]
        if not status or redact_rc or status.get('state') not in ('EXITED', 'FAILED', 'CANCELLED'):
            receipt.update(state='FAILED', reason='UNVERIFIED', tainted=bool(receipt.get('providerStarted')))
            rc = 3
        if receipt.get('tainted'):
            rc = 3
            taint_delivery(plan.get('delivery'), receipt.get('reason', 'MASK_UNVERIFIABLE'))
        receipt.update(exitCode=rc, endedAt=timestamp())
        atomic_json(run / 'receipt.json', receipt)
        print('DENY_RUN_RECEIPT=' + str(run / 'receipt.json'), file=sys.stderr)
        return rc
    finally:
        for fd in (read_fd, write_fd):
            if fd >= 0:
                os.close(fd)
        ctypes.CDLL(None).prctl(1, previous_pdeath.value, 0, 0, 0)
        for s, handler in old.items():
            signal.signal(s, handler)


def taint_delivery(path, reason):
    if path:
        p = Path(path)
        data = p.read_bytes() if p.exists() else b''
        if not data.startswith(b'TAINTED:'):
            p.write_bytes(('TAINTED: ' + reason + '; DO NOT CONSUME\n').encode() + data)


def run(args):
    manifest, brief, confirms = parse_args(args)
    state = state_root()
    profile = profile_binding(probe=False)
    plan = prepare(manifest, brief, confirms, state, profile)
    # Validate deny paths/environment before sourcing anything; admit disk before
    # even the provider version probe. Direct Python run shares the shell gate.
    disk = subprocess.run(['/bin/bash', '-c',
        'source "$1/scripts/launch-preflight.sh"; launch_preflight_dispatch_disk "$1" "$2" "$3" || exit 1',
        'deny-disk', str(ROOT), plan['executionRoot'], str(state)], check=False)
    if disk.returncode:
        return disk.returncode if disk.returncode > 0 else 1
    profile = profile_binding()
    plan['profile'] = profile
    snapshot = os.environ.get('DISPATCH_SUPERVISE_SNAPSHOT_PATH')
    if snapshot:
        require(sha(snapshot) == sha(ROOT / 'scripts/dispatch-supervise.sh'), 'DENY_EVIDENCE_DRIFT', 3)
    sources = source_binding()
    refs = verify_evidence(state, sources, host_fingerprint(), profile)
    plan['qualifiedSources'] = sources
    return execute_plan(plan, brief, state, refs)


def main():
    if len(sys.argv)==2 and sys.argv[1] in ('--help','-h'):
        print(__doc__)
        print('Usage: launcher-deny-read.py run --local [--manifest M] B; see docs/runbooks/launcher-deny-read.md')
        return 0
    try:
        require(len(sys.argv) > 1 and sys.argv[1] in ('run', 'preflight'), 'DENY_UNSUPPORTED_MODE')
        if sys.argv[1] == 'preflight':
            manifest, brief, confirms = parse_args(sys.argv[2:])
            state = state_root()
            prepare(manifest, brief, confirms, state, profile_binding(probe=False))
            return 0
        return run(sys.argv[2:])
    except DenyError as error:
        print(error.detector + ': provider=0', file=sys.stderr)
        return error.code
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print('DENY_SETUP_FAILED: ' + type(error).__name__ + '; provider not proven', file=sys.stderr)
        return 3

if __name__ == '__main__':
    sys.exit(main())

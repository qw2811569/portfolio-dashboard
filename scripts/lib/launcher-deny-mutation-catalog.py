import hashlib,json
from pathlib import Path
root=Path(__file__).resolve().parents[2]
helper='scripts/lib/launcher-deny-helper.py';core='scripts/launcher-deny-read.py';runner='scripts/test-launcher-deny-read.py';checker='scripts/check-launcher-deny-read.py'
h=(root/helper).read_text();c=(root/core).read_text();r=(root/runner).read_text()
entries=[]
def add(id,detector,phase,patches,scenario,equivalent=False,precondition='native baseline must pass before mutation'):
 patch=[{'path':p,'old':old,'new':new} for p,old,new in patches]
 for p,old,new in patches:
  text=(root/p).read_text()
  if text.count(old)!=1: raise ValueError((id,p,'anchor count',text.count(old)))
 entries.append({'id':id,'patches':patch,'patchSha256':hashlib.sha256(json.dumps(patch,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'precondition':precondition,'phase':phase,'detector':detector,'scenario':scenario,'equivalent':equivalent,'environment':'Linux native PID/mount namespaces; root oracle; only synthetic fixtures'})
start=h.index('    for endpoint in endpoints:');end=h.index('    masked = []',start)
add('M01a','MASK_TARGET_MISSING','MASK_SETUP',[(helper,h[start:end],'    # mutation: omit all mount setup\n')],'setup')
old="""            mount(None, '/proc/self/fd/' + str(new_fd), None,
                  MS_REMOUNT | MS_RDONLY | MS_NOSUID | MS_NODEV | MS_NOEXEC)"""
add('M01b','MASK_NOT_READONLY','MASK_SETUP',[(helper,old,'            pass # mutation: omit ro remount')],'setup')
old="""    child = None
    cancelled = []"""
add('M02','DENY_PATH_READABLE','PROBE',[(core,old,"    command = provider_argv\n"+old),(core,"env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'})","env=env)")],'read')
add('M02f','REQUIRED_WITNESS_MISSING','FAKE_ENTRY', [('scripts/launch-codex.sh','launcher_deny_intent codex "$_DENY_ROOT" "$@"','true # mutation: bypass early deny branch')],'fake')
add('M03','DENY_PATH_READABLE','PROBE',[(core,"    run_id = run.name","    run_id = run.name\n    plan['targets'] = plan['targets'][:1]")],'read')
old="""               '/usr/bin/unshare', '--mount', '--pid', '--fork', '--kill-child', '--propagation', 'private',
"""
add('M04a','NAMESPACE_UNCHANGED','NAMESPACE_SETUP',[(core,old,'')],'setup')
add('M04b','PROPAGATION_NOT_PRIVATE','NAMESPACE_SETUP',[(helper,"    mount(None, '/', None, MS_REC | MS_PRIVATE)","    mount(None, '/', None, MS_REC | (1 << 20)) # isolated shared mutant")],'setup')
add('M04e',None,'BASELINE',[(core,"'--kill-child', '--propagation', 'private',","'--kill-child',")],'baseline',True,precondition='util-linux default propagation is private; explicit helper also enforces private')
add('M05u','UID_NOT_RESTORED','IDENTITY',[(helper,"'--reuid', str(plan['uid'])","'--reuid', str(plan['uid'] + 1)")],'identity')
add('M05g','GID_NOT_RESTORED','IDENTITY',[(helper,"'--regid', str(plan['gid'])","'--regid', str(plan['gid'] + 1)")],'identity')
add('M05s','GROUPS_NOT_RESTORED','IDENTITY',[(helper,"*groups, '--inh-caps=-all'","'--clear-groups', '--inh-caps=-all'")],'identity')
old="""    close_extra()
    ensure(components(plan['executionRoot'])"""
new="""    os.open('/proc/' + str(plan['callerPid']) + '/root' + plan['targets'][0]['canonical'] + '/one', os.O_RDONLY)
    ensure(components(plan['executionRoot'])"""
add('M06a','CWD_OR_FD_LEAK','PROBE',[(helper,old,new)],'fd')
# Removing the root-layer close is redundant: exec CLOEXEC + guardian close still clear descriptors.
old="""    close_extra()
    groups ="""
add('M06e',None,'BASELINE',[(helper,old,'    # mutation: guardian final close remains\n    groups =')],'baseline',True,precondition='root exec CLOEXEC and guardian last close remain')
add('M07w','REQUIRED_WITNESS_MISSING','STATIC_WIRING',[('package.json',' && npm run test:launcher-deny-read','')],'wiring')
add('M07c','CLOSURE_EVIDENCE_MISSING','CLOSURE',[(checker,"'mutation', 'environmentFreeze'","'environmentFreeze'")],'closure')
start=h.index('            try:\n                for rec in plan[\'masked\']:');end=h.index('            value = provider.poll()',start)
add('M08','MASK_DETACH_UNDETECTED','RUNNING',[(helper,h[start:end],'')],'detach')
old="    ensure(env['HOME'] == pwd.getpwuid(plan['uid']).pw_dir, 'DENY_ENV_HOME')"
add('M09e','DENY_ENV_HOME_UNDETECTED','ENV_VALIDATION',[(helper,old,'    # mutation: HOME check removed')],'env')
old="""        require(stat.S_ISDIR(st.st_mode) and not p.is_symlink() and
                st.st_uid in (0, os.getuid()) and not st.st_mode & 0o022,
                'DENY_STATE_UNSAFE', 3)"""
add('M09s','DENY_STATE_UNSAFE_UNDETECTED','STATE_VALIDATION',[(core,old,'        pass # mutation: state ancestor check removed')],'state')
add('M10','NAMESPACE_HOLDER_SURVIVED','W09',[(core,"'--mount', '--pid', '--fork'","'--mount', '--fork'")],'setup',precondition='PID1/namespace safety checks remain; PREPARATION/NAMESPACE_UNCHANGED is a precondition kill, not W09')
entries[-1]['preconditionKill']='NAMESPACE_UNCHANGED'
old="""stderr=subprocess.STDOUT, close_fds=True,
                                 env={'PATH'"""
add('M11','LIFELINE_NOT_EXCLUSIVE','LIFELINE',[(core,old,"""stderr=subprocess.STDOUT, close_fds=True, pass_fds=(write_fd,),
                                 env={'PATH'""")],'lifeline')
old="    refs = verify_evidence(state, sources, host_fingerprint(), profile)"
add('M12','DENY_EVIDENCE_DRIFT_UNDETECTED','RUNTIME_BINDING',[(core,old,'    refs = {} # mutation: runtime binding removed')],'binding')
old="    ctypes.CDLL(None).prctl(38, 1, 0, 0, 0)  # PR_SET_NO_NEW_PRIVS"
add('M13','FAKE_PRIVILEGE_BARRIER_MISSING','FAKE_NNP',[(runner,old,'    pass # mutation: NNP removed')],'fake')
old="""                reason, tainted, rc = 'MASK_DETACHED', True, 3
                break"""
add('M14','MASK_DETACH_SURVIVOR','RUNNING',[(helper,old,"""                reason, tainted, rc = 'MASK_DETACHED', True, 3
                write_status(plan, state='FAILED', reason=reason, tainted=tainted, providerStarted=True)
                provider.terminate() # mutation: kill provider only\n                time.sleep(30) # mutation: guardian fails to exit""")],'detach')
old="            if lifeline.poll(100):\n                reason, rc = 'LIFELINE_CLOSED', 143"
add('M15','NAMESPACE_HOLDER_SURVIVED','W09',[(helper,old,"            if lifeline.poll(100) and False:  # MC1 lifeline-blind guardian\n                reason, rc = 'LIFELINE_CLOSED', 143")],'cleanup')
entries[-1]['cleanupTarget']='outer'
old="""        try:
            os.kill(-1, signal.SIGTERM)
        except ProcessLookupError:
            # ESRCH means PID1 is already alone: successful cleanup, not taint.
            pass"""
add('M16','CLEAN_SUCCESS_TAINTED','W08',[(helper,old,'        os.kill(-1, signal.SIGTERM)')],'clean')
old="        nonlocal write_fd\n        if write_fd >= 0:\n            os.close(write_fd)\n            write_fd = -1\n    parent_before"
add('MC9','NAMESPACE_HOLDER_SURVIVED','W09',[(core,old,"        nonlocal write_fd\n        pass  # MC9 cancel keeps lifeline open\n    parent_before")],'cleanup')
entries[-1]['cleanupTarget']='supervisor'
intent='scripts/lib/launcher-deny-intent.sh'
add('MC5','REQUIRED_WITNESS_MISSING:NON_CODEX_CONTROLLER_EXEC','FAKE_ENTRY',[(intent,'    if [[ "$entry" != codex ]]; then','    if false; then  # MC5 non-codex deny forwarded')],'fake')
(root/'config/launcher-deny-read-mutations.json').write_text(json.dumps({'schemaVersion':1,'aliases':{'M04c':'M10','MC1':'M15'},'mutations':entries},ensure_ascii=False,indent=2)+'\n')
print(len(entries))

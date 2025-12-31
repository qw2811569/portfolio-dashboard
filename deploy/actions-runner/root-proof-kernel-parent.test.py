"""Claude R6 review: drive the REAL proxy_kernel_probe parent gate with faked child results."""
import importlib.util, json, os, subprocess, sys
from pathlib import Path
D = Path(__file__).resolve().parent
sys.path.insert(0, str(D))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('drv', D / 'root-proof-driver.py')
drv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drv)
ME = os.getuid()
OBS = Path('/proc/self/cgroup').read_text().strip()
PROXY = '/system.slice/jcv-ci-egress.service'
BASE = {'ActiveState': 'active', 'ControlGroup': PROXY, 'MainPID': str(os.getpid()), 'InvocationID': 'inv-1'}

def child(mode, **over):
    w = {'uid': ME, 'mode': mode, 'cgroup': '0::' + PROXY if mode == 'confined' else OBS, 'checks': {'metadata': True, 'hostLoopback': True, 'publicDnsAllowed': True}, 'observations': {}}
    rc = 0
    for k, v in over.items():
        if k == 'rc':
            rc = v
        elif k in w['checks']:
            w['checks'][k] = v
        else:
            w[k] = v
    if not all(w['checks'].values()):
        rc = 2
    return subprocess.CompletedProcess([], rc, json.dumps(w) + '\n', '')

def case(name, per_mode=None, after=None):
    per_mode = per_mode or {}
    seen = []

    def fake_run(cmd, timeout=40):
        mode = cmd[-1]
        seen.append(mode)
        return child(mode, **per_mode.get(mode, {}))
    states = [dict(BASE), dict(BASE, **after or {})]
    drv.run = fake_run
    drv.properties = lambda unit: states.pop(0)
    out = drv.proxy_kernel_probe(41000)
    print(json.dumps({'case': name, 'passed': out['passed'], 'stable': out['proxyIdentityStable'], 'rows': [(r['mode'], r['passed']) for r in out['sameUidBeforeAndAfterControls']], 'order': seen}))
    return out['passed']
expect = {'all-good': (True, {}, None), 'network-outage-control-before-metadata': (False, {'control-before': {'metadata': False}}, None), 'network-outage-control-after-loopback': (False, {'control-after': {'hostLoopback': False}}, None), 'dns-fail-confined-only': (False, {'confined': {'publicDnsAllowed': False}}, None), 'dns-fail-control': (False, {'control-after': {'publicDnsAllowed': False}}, None), 'confined-connected': (False, {'confined': {'hostLoopback': False}}, None), 'confined-wrong-cgroup': (False, {'confined': {'cgroup': '0::/system.slice/other.service'}}, None), 'control-inside-proxy-cgroup': (False, {'control-before': {'cgroup': '0::' + PROXY}}, None), 'wrong-uid': (False, {'confined': {'uid': 0}}, None), 'mode-swap': (False, {'control-after': {'mode': 'confined'}}, None), 'extra-check-key': (False, {'confined': {'checks': {'metadata': True, 'hostLoopback': True, 'publicDnsAllowed': True, 'x': True}}}, None), 'nonzero-exit-all-true': (False, {'confined': {'rc': 1}}, None), 'proxy-restarted-invocation': (False, {}, {'InvocationID': 'inv-2'}), 'proxy-restarted-mainpid': (False, {}, {'MainPID': '1'}), 'proxy-inactive-after': (False, {}, {'ActiveState': 'activating'}), 'proxy-cgroup-moved': (False, {}, {'ControlGroup': '/system.slice/x.service'})}
bad = 0
for name, (want, per, after) in expect.items():
    got = case(name, per, after)
    if got is not want:
        bad += 1
        print('UNEXPECTED', name, got)

def boom(cmd, timeout=40):
    raise subprocess.TimeoutExpired(cmd, timeout)
drv.run = boom
st = [dict(BASE), dict(BASE)]
drv.properties = lambda u: st.pop(0)
o = drv.proxy_kernel_probe(41000)
print(json.dumps({'case': 'child-timeout', 'passed': o['passed'], 'failures': [r.get('failure') for r in o['sameUidBeforeAndAfterControls']]}))
bad += o['passed'] is not False
print('UNEXPECTED_TOTAL', bad, 'CASES', len(expect) + 1)
raise SystemExit(0 if bad == 0 else 2)

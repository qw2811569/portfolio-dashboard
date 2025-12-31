#!/usr/bin/python3
"""Closure adversarial fixtures. Routing uses real temporary Git history; GitHub is simulated; no qualification claim."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent


def load(root, name):
    spec = importlib.util.spec_from_file_location(name, root/('scripts/'+name+'.py'))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def routing_fixture(base):
    repo = base/'repo'
    repo.mkdir()
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo, text=True, stderr=subprocess.PIPE).strip()
    git('init', '-q')
    git('config', 'user.name', 'Fixture')
    git('config', 'user.email', 'fixture@example.invalid')
    for name in ('.github/workflows/ci.yml', 'config/ci-runner-migration.json', 'config/ci-verify-local-steps.json'):
        path = repo/name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('original routing\n')
    git('add', '.')
    git('commit', '-qm', 'reviewed activation base')
    activation = git('rev-parse', 'HEAD')
    (repo/'application.txt').write_text('ordinary candidate\n')
    git('add', '.')
    git('commit', '-qm', 'unchanged routing candidate')
    head, tree = git('rev-parse', 'HEAD'), git('rev-parse', 'HEAD^{tree}')
    changed = {}
    for scope in ('.github/workflows', 'config/ci-runner-migration.json', 'config/ci-verify-local-steps.json'):
        path = repo/('.github/workflows/ci.yml' if scope=='.github/workflows' else scope)
        path.write_text('jobs: {verify-local: {steps: [{run: true}]}}\n')
        git('add', '.')
        git('commit', '-qm', 'noop routing '+scope)
        changed[scope] = git('rev-parse', 'HEAD')
        git('checkout', '-q', '--detach', head)
    git('checkout', '-q', '--detach', activation)
    (repo/'sibling.txt').write_text('non-ancestor, same routing\n')
    git('add', '.')
    git('commit', '-qm', 'sibling')
    sibling = git('rev-parse', 'HEAD')
    git('checkout', '-q', '--detach', head)
    return repo, activation, head, tree, sibling, changed


def routing_cases(checker, activation, head, sibling, changed):
    rows = []
    cases = [('F3-routing-unchanged', activation, head, None),
             ('F3-routing-base-equals-head', head, head, 'CI_ROUTING_BASE_REQUIRED'),
             ('F3-routing-non-ancestor', sibling, head, 'NOT_ANCESTOR')]
    cases += [('N4-A1-committed-ci-noop' if scope=='.github/workflows' else 'F7-committed-route-edit:'+scope,
               activation, candidate, 'CI_ROUTING_CHANGED') for scope,candidate in changed.items()]
    real_output = subprocess.check_output
    for name, base, candidate, expected in cases:
        detector = None
        with patch.object(checker.subprocess, 'check_output', wraps=real_output) as calls:
            try:
                checker.check_ci_routing(base, candidate)
            except ValueError as error:
                detector = str(error)
            except subprocess.CalledProcessError as error:
                detector = 'NOT_ANCESTOR' if error.cmd==['git','merge-base','--is-ancestor',base,candidate] else str(error)
        diffs = [c.args[0] for c in calls.call_args_list if c.args[0][:2]==['git','diff']]
        expected_diffs = [] if expected in ('CI_ROUTING_BASE_REQUIRED','NOT_ANCESTOR') else [
            ['git','diff','--name-only',base,candidate,'--',*checker.ROUTING_PATHS]]
        passed = detector==expected and diffs==expected_diffs
        rows.append({'id':name,'status':'PASS' if passed else 'FAIL', 'detector':detector,
                     'expectedDetector':expected,'diffArgv':diffs,'expectedDiffArgv':expected_diffs})
    return rows


def cases(root=ROOT):
    checker = load(root,'check-launcher-deny-read')
    core = load(root,'launcher-deny-read')
    rows = []
    with tempfile.TemporaryDirectory(prefix='deny-evidence-') as tmp:
        base = Path(tmp)
        repo, activation, head, tree, sibling, changed = routing_fixture(base)
        checker.ROOT = repo
        rows.extend(routing_cases(checker, activation, head, sibling, changed))
        sources = [{'source':'fixture','path':'/fixture','sha256':'c'*64}]
        s = {'id':'s','status':'PASS','binding':'exact-head','head':head,'tree':tree,'sources':sources,
             'rows':[{'id':w,'status':'PASS'} for w in checker.REQUIRED_W]}
        p = {'tierS':'s','status':'PASS'}
        m = {'status':'PASS','binding':'exact-head','head':head,'tree':tree,'sources':sources,
             'rows':[{'id':w,'status':'KILLED'} for w in checker.REQUIRED_M]}
        review = base/'review.md'
        review.write_text('Reviewed-head: '+head+'\nClaude sign-off: YES\n')
        evidence = {'head':head,'tree':tree,'status':'PASS','tierS':str(base/'s.json'),
                    'tierP':str(base/'p.json'),'mutation':str(base/'m.json'),'environmentFreeze':str(base/'freeze.json'),
                    'claudeReview':{'path':str(review),'sha256':hashlib.sha256(review.read_bytes()).hexdigest(),
                                    'head':head,'signoff':'YES'},
                    'ci':{'runId':123,'head':head,'status':'completed/success'}}
        run = {'id':123,'run_attempt':1,'head_sha':head,'path':'.github/workflows/ci.yml','status':'completed','conclusion':'success',
               'jobs':[{'name':'verify-local','head_sha':head,'status':'completed','conclusion':'success'}]}
        def run_case(name, change=None, reject=True):
            ss, pp, mm, ee, rr = map(copy.deepcopy,(s,p,m,evidence,run))
            if change:
                change(ss,pp,mm,ee,rr)
            for dest,value in ((base/'s.json',ss),(base/'p.json',pp),(base/'m.json',mm),(base/'closure.json',ee)):
                dest.write_text(json.dumps(value))
            real_output = subprocess.check_output
            def output(argv, **kwargs):
                if argv[:2]==['gh','api']:
                    if '--slurp' in argv: return json.dumps([{'jobs':rr['jobs']}])
                    return json.dumps(rr)
                if argv[0]=='git':
                    return real_output(argv, **kwargs)
                raise RuntimeError('UNEXPECTED_FIXTURE_COMMAND:'+repr(argv))
            rejected = False
            with patch.object(checker.subprocess,'check_output',side_effect=output):
                try:
                    checker.closure(head,str(base/'closure.json'), activation)
                except (ValueError,KeyError):
                    rejected = True
            passed = rejected==reject
            rows.append({'id':name,'status':'PASS' if passed else 'FAIL','rejected':rejected})
        run_case('closure-valid',reject=False)
        run_case('F6-mutation-old-head',lambda s,p,m,e,r:m.update(head='d'*40))
        run_case('F6-mutation-old-sources',lambda s,p,m,e,r:m.update(sources=[]))
        run_case('F6-mutation-dirty',lambda s,p,m,e,r:m.update(binding='exact-bytes',head=None))
        run_case('F6-review-tampered',lambda s,p,m,e,r:e['claudeReview'].update(sha256='0'*64))
        run_case('F6-ci-other-head',lambda s,p,m,e,r:r.update(head_sha='d'*40))
        run_case('F6-ci-failed',lambda s,p,m,e,r:r.update(conclusion='failure'))
        run_case('F6-ci-other-workflow',lambda s,p,m,e,r:r.update(path='.github/workflows/other.yml'))
        run_case('F6-ci-skipped-job',lambda s,p,m,e,r:r['jobs'][0].update(conclusion='skipped'))
        # Normal static must not pin unrelated future CI edits to this PR's base.
        rejected = False
        with patch.object(checker, 'ROOT', root), patch.object(checker, 'check_ci_routing', side_effect=ValueError('STATIC_ROUTE_FREEZE')):
            try:
                checker.check()
            except ValueError:
                rejected = True
        rows.append({'id':'N3-normal-static-no-routing-pin','status':'FAIL' if rejected else 'PASS'})
        # Exercise the audit CLI: an explicitly empty base must not become wiring-only success.
        command = [sys.executable, str(root/'scripts/check-launcher-deny-read.py'), '--routing-base', '']
        proc = subprocess.run(command, capture_output=True, text=True, timeout=10)
        rows.append({'id':'F5-empty-routing-base-audit',
                     'status':'PASS' if proc.returncode==1 and 'CI_ROUTING_BASE_REQUIRED' in proc.stdout else 'FAIL',
                     'returncode':proc.returncode,'output':proc.stdout})
    rows.append({'id':'F5-reboot-reuse','status':'PASS' if 'bootId' not in core.host_fingerprint() else 'FAIL'})
    return rows


if __name__=='__main__':
    rows=cases(Path(sys.argv[1]).resolve() if len(sys.argv)>1 else ROOT)
    print(json.dumps(rows,indent=2))
    raise SystemExit(0 if all(r['status']=='PASS' for r in rows) else 1)

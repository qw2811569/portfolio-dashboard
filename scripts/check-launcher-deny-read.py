#!/usr/bin/python3
"""Static wiring and explicit closure. Format-only never certifies runtime evidence."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent
REQUIRED_W = {'W' + str(i).zfill(2) for i in range(1, 19)}
REQUIRED_M = {'M01a','M01b','M02','M02f','M03','M04a','M04b','M04e','M05u','M05g','M05s',
              'M06a','M06e','M07w','M07c','M08','M09e','M09s','M10','M11','M12','M13','M14',
              'M15','M16','MC5','MC9'}
# Routing is checked only against an explicitly reviewed activation base.
ROUTING_PATHS = ['.github/workflows', 'config/ci-runner-migration.json', 'config/ci-verify-local-steps.json']


def expect(test, detector):
    if not test:
        raise ValueError(detector)


def check():
    pkg = json.loads((ROOT / 'package.json').read_text())['scripts']
    expect('npm run check:launcher-deny-read' in pkg['verify:local:static'], 'REQUIRED_WITNESS_MISSING')
    expect('npm run test:launcher-deny-read' in pkg['test:launcher-smoke'], 'REQUIRED_WITNESS_MISSING')
    entries = []
    for p in list((ROOT / 'scripts').glob('launch-*.sh')) + [ROOT / 'scripts/bridge-remote-dispatch.sh']:
        if p.name.endswith('.test.sh') or p.name == 'launch-preflight.sh':
            continue
        text = p.read_text()
        expect('launcher_deny_intent ' in text, 'ENTRY_INVENTORY_MISSING:' + p.name)
        before = text[:text.index('launcher_deny_intent ')]
        expect(not any(v in before for v in ('ai-status.sh', 'gemini_init_env', 'launch_preflight_load_env_local')),
               'DENY_EARLY_GUARD_MISSING')
        entries.append(p.name)
    for name in ('schema', 'profiles', 'mutations'):
        json.loads((ROOT / ('config/launcher-deny-read' + ('.schema' if name == 'schema' else '-' + name) + '.json')).read_text())
    mutations = json.loads((ROOT / 'config/launcher-deny-read-mutations.json').read_text())['mutations']
    expect({m['id'] for m in mutations} == REQUIRED_M and len(mutations) == len(REQUIRED_M), 'MUTATION_INVENTORY_MISSING')
    for m in mutations:
        patch = json.dumps(m['patches'], sort_keys=True, separators=(',', ':')).encode()
        expect(hashlib.sha256(patch).hexdigest() == m['patchSha256'], 'MUTATION_PATCH_DRIFT')
        expect(all(key in m for key in ('precondition', 'phase', 'detector', 'equivalent', 'environment')),
               'MUTATION_CONTRACT_MISSING')
    print('PASS launcher-deny-read static wiring (not native evidence); entries=' + str(len(entries)))


def check_ci_routing(base, head=None):
    expect(isinstance(base, str) and re.fullmatch(r'[0-9a-f]{40}', base), 'CI_ROUTING_BASE_REQUIRED')
    if head is not None:
        expect(base != head, 'CI_ROUTING_BASE_REQUIRED')
        subprocess.check_output(['git','merge-base','--is-ancestor',base,head],cwd=ROOT)
        # Compare the actual committed candidate, including additions/deletions.
        changed = subprocess.check_output(['git','diff','--name-only',base,head,'--',*ROUTING_PATHS],
                                          cwd=ROOT,text=True)
        expect(not changed.strip(), 'CI_ROUTING_CHANGED')
        return
    names = subprocess.check_output(['git','ls-tree','-r','--name-only',base,*ROUTING_PATHS],cwd=ROOT,text=True).splitlines()
    actual = {str(p.relative_to(ROOT)) for scope in ROUTING_PATHS for p in
              ((ROOT/scope).rglob('*') if (ROOT/scope).is_dir() else [ROOT/scope]) if p.is_file()}
    expect(actual == set(names), 'CI_ROUTING_CHANGED')
    for name in names:
        data = subprocess.check_output(['git','show',base+':'+name],cwd=ROOT)
        expect(data == (ROOT/name).read_bytes(), 'CI_ROUTING_CHANGED')


def validate_references(evidence):
    for field in ('tierS', 'tierP', 'mutation', 'environmentFreeze', 'claudeReview', 'ci'):
        expect(field in evidence, 'CLOSURE_EVIDENCE_MISSING')


def validate_closure_artifacts(head, evidence):
    validate_references(evidence)
    s = json.loads(Path(evidence['tierS']).read_text())
    p = json.loads(Path(evidence['tierP']).read_text())
    m = json.loads(Path(evidence['mutation']).read_text())
    expect(s.get('status') == p.get('status') == m.get('status') == 'PASS', 'CLOSURE_EVIDENCE_MISSING')
    expect(REQUIRED_W <= {r['id'] for r in s['rows'] if r['status']=='PASS'}, 'CLOSURE_EVIDENCE_MISSING')
    expect(REQUIRED_M == {r['id'] for r in m['rows']}, 'CLOSURE_EVIDENCE_MISSING')
    expect(all(r['status'] in ('KILLED','KILLED_BY_PRECONDITION','EQUIVALENT') for r in m['rows']), 'CLOSURE_EVIDENCE_MISSING')
    expect(p['tierS'] == s['id'] and s['binding']=='exact-head' and s['head']==head,
           'CLOSURE_EVIDENCE_MISSING')
    expect(m.get('binding')=='exact-head' and m.get('head')==head and m.get('sources')==s.get('sources')
           and bool(m.get('sources')) and m.get('tree')==s.get('tree'), 'CLOSURE_MUTATION_BINDING')
    review = evidence['claudeReview']
    data = Path(review['path']).read_bytes()
    expect(hashlib.sha256(data).hexdigest()==review['sha256'], 'CLOSURE_REVIEW_DRIFT')
    text = data.decode()
    expect(re.search(r'^Reviewed-head: '+re.escape(head)+r'\s*$',text,re.M) and
           re.search(r'^Claude sign-off: YES\s*$',text,re.M), 'CLOSURE_REVIEW_BINDING')
    run_id = str(evidence['ci']['runId'])
    expect(re.fullmatch(r'[1-9][0-9]*',run_id), 'CLOSURE_CI_BINDING')
    run = json.loads(subprocess.check_output(['gh','api','repos/qw2811569/portfolio-dashboard/actions/runs/'+run_id],cwd=ROOT,text=True,timeout=30))
    expect(str(run.get('id'))==run_id and run.get('head_sha')==head and run.get('status')=='completed' and
           run.get('conclusion')=='success' and run.get('path')=='.github/workflows/ci.yml', 'CLOSURE_CI_BINDING')
    attempt = str(run.get('run_attempt',''))
    expect(re.fullmatch(r'[1-9][0-9]*',attempt), 'CLOSURE_CI_BINDING')
    pages = json.loads(subprocess.check_output(['gh','api','--paginate','--slurp',
        'repos/qw2811569/portfolio-dashboard/actions/runs/'+run_id+'/attempts/'+attempt+'/jobs?per_page=100'],
        cwd=ROOT,text=True,timeout=30))
    jobs = [job for page in pages for job in page['jobs'] if job.get('name')=='verify-local']
    expect(len(jobs)==1 and jobs[0].get('head_sha')==head and jobs[0].get('status')=='completed' and
           jobs[0].get('conclusion')=='success', 'CLOSURE_CI_REQUIRED_JOB')


def closure(head, receipt, routing_base=None):
    expect(head and receipt, 'CLOSURE_EVIDENCE_MISSING')
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    dirty = subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=all'], cwd=ROOT, text=True)
    # node_modules is gitignored; runner outputs live outside the source tree.
    expect(actual == head and not dirty.strip(), 'CLOSURE_CLEAN_HEAD_REQUIRED')
    check_ci_routing(routing_base, head)
    evidence = json.loads(Path(receipt).read_text())
    expect(evidence.get('head') == head and evidence.get('status') == 'PASS' and
           evidence.get('tree') == subprocess.check_output(['git','rev-parse','HEAD^{tree}'],cwd=ROOT,text=True).strip(),
           'CLOSURE_EVIDENCE_MISSING')
    validate_closure_artifacts(head, evidence)
    print('PASS explicit closure for ' + head)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--closure', action='store_true')
    parser.add_argument('--format-only', action='store_true')
    parser.add_argument('--routing-base', help='full reviewed activation base SHA; required for closure')
    parser.add_argument('--head')
    parser.add_argument('--receipt')
    args = parser.parse_args()
    try:
        if args.closure:
            if args.format_only:
                expect(len(REQUIRED_W) == 18 and len(REQUIRED_M) == 27, 'CLOSURE_FORMAT_INVALID')
                if args.receipt:
                    validate_references(json.loads(Path(args.receipt).read_text()))
                print('PASS closure format only; runtime evidence NOT checked')
            else:
                closure(args.head, args.receipt, args.routing_base)
        else:
            check()
            if args.routing_base is not None:
                check_ci_routing(args.routing_base)
                print('PASS explicit CI routing audit against ' + args.routing_base)
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(str(error))
        raise SystemExit(1)

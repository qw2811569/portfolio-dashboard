#!/usr/bin/env python3
"""Behavioral boundaries for discovery, identity, durable intents and budgets."""
import base64
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
SOURCE = Path(__file__).with_name('staging-ci-queue-consumer.py')
spec = importlib.util.spec_from_file_location('queue_consumer', SOURCE)
q = importlib.util.module_from_spec(spec); spec.loader.exec_module(q)
ROOT_DIR = SOURCE.parent.parent / 'deploy/actions-runner'
JIT = 'PRIVATE-JIT-' + 'x' * 200
GATEWAY = None


def gateway():
    """The real gateway request schema, so the fixture root cannot drift from it."""
    if GATEWAY is None:
        sys.path.insert(0, str(ROOT_DIR))
        loader = importlib.util.spec_from_file_location('gateway', ROOT_DIR / 'staging-ci-reconcile.py')
        module = importlib.util.module_from_spec(loader); loader.loader.exec_module(module)
        globals()['GATEWAY'] = module
    return GATEWAY


class FakeApi:
    def __init__(self, run, job, pr, caller, callee):
        self.run,self.job,self.pr,self.caller,self.callee=run,job,pr,caller,callee
        self.calls=[]; self.runners={}; self.listed=[]; self.members=[]; self.post='ok'
        self.failures={}; self.remaining=None
    def fail(self, path):
        for prefix, error in self.failures.items():
            if path.startswith(prefix): raise error
    def source(self,path,sha):
        self.calls.append(('source',path,sha))
        return self.callee if path.endswith('callee.yml') else self.caller
    def pages(self,path,key=None,role='discovery',absolute=False):
        self.calls.append(('pages',path)); self.fail(path)
        if path.startswith('commits/'):return [self.pr]
        if path=='actions/runners':return copy.deepcopy(list(self.runners.values())+self.listed)
        if absolute:return copy.deepcopy(self.members)
        return [self.job]
    def get(self,path,role='discovery'):
        self.calls.append(('get',path)); self.fail(path)
        if path.startswith('pulls/'):return copy.deepcopy(self.pr)
        if path.startswith('actions/jobs/'):return copy.deepcopy(self.job)
        if path.startswith('actions/runs/'):return copy.deepcopy(self.run)
        if path=='':return {'id':q.REPOSITORY_ID,'permissions':{'admin':True},'created_at':'2026-10-01T00:00:00Z'}
        return {'id':int(path.rsplit('/',1)[1]),'head_sha':self.run['head_sha'],'status':'queued','app':{'id':15368}}
    def request(self,path,method='GET',body=None,role='discovery',reserved=False):
        self.calls.append(('request',path,method)); self.fail(path)
        if path.endswith('generate-jitconfig'):
            if self.post=='unknown':raise q.UnknownWrite('simulated POST ambiguity')
            if self.post=='declined':raise q.Declined(422)
            if self.post=='notsent':raise q.NotSent('simulated tool absence')
            self.runners[77]={'id':77,'name':body['name'],'busy':False,'runner_group_id':body['runner_group_id'],
                              'labels':[{'name':'self-hosted','type':'read-only'}]+[{'name':x,'type':'custom'} for x in body['labels']]}
            return {'runner':{'id':77,'name':body['name']},'encoded_jit_config':JIT},{}
        rid=int(path.rsplit('/',1)[1])
        if method=='DELETE':self.runners.pop(rid,None);return None,{}
        return copy.deepcopy(self.runners.get(rid)),{}


class FakeRoot:
    """Gateway-shaped responses behind the real Remote transport parser."""
    VIEW = ['keyDigest','key','task','phase','claimGeneration','controllerGeneration','seq','outcome',
            'evidenceIncomplete','drainReason','terminal','cleanup','observerUnit','runnerId','workerObserved',
            'workerEvidence','leaseRemainingSeconds','runRemainingSeconds']
    def __init__(self, policy):
        remote=policy['remote']
        self.boot=remote['bootId'];self.epoch=remote['epoch'];self.reconciled=True;self.quarantine=None;self.highest=0
        self.claim=None;self.journal={};self.intents=set();self.calls=[];self.requests=[];self.script={}
        self.slot_busy=False;self.watchdog=True;self.inventory=True;self.receipt=None;self.run_phase='RUNNING'
        self.identity={'projectId':remote['project'],'instanceId':str(remote['instanceId']),'instanceName':remote['name']}
        self.bundle=remote['bundleSha256']
    def state(self):
        claim=None if self.claim is None else {name:copy.deepcopy(self.claim[name]) for name in self.VIEW}
        return {'revision':1,'rootEpoch':self.epoch,'bootId':self.boot,'bootReconciled':self.reconciled,
                'quarantine':self.quarantine,'highestControllerGeneration':self.highest,'claim':claim}
    def reply(self,op,request,accepted,refusal=None,result=None):
        return {'schemaVersion':1,'operation':op,'opId':request['opId'],'requestSha256':hashlib.sha256(q.canonical(request)).hexdigest(),
                'accepted':accepted,'replayed':False,'refusal':refusal,'rootUtc':q.timestamp(),'bootId':self.boot,
                'state':self.state(),'result':result or {}}
    def refuse(self,op,request,code,retryable=False):
        return self.reply(op,request,False,{'code':code,'detail':'fixture','retryable':retryable})
    def done(self,response,code):
        return subprocess.CompletedProcess([],code,json.dumps(response).encode(),b'')
    def transport(self,argv,body,timeout,heartbeat=None):
        packet=json.loads(body);request=packet['request'];op=request['operation']
        assert argv[argv.index('--command')+1].endswith('--packet-sha256 '+hashlib.sha256(body).hexdigest())
        gateway().validate_request(request,op)
        self.calls.append(op);self.requests.append(request)
        steps=self.script.get(op) or []
        behaviour=steps.pop(0) if steps else 'ok'
        if behaviour=='not-sent':raise q.NotSent('fixture')
        if behaviour=='lose-before':raise subprocess.TimeoutExpired(argv,timeout)
        if op=='status':return self.done(self.status(request),0)
        if op!='renew' and request['opId'] in self.journal:
            stored=self.journal[request['opId']];return self.done(dict(stored,replayed=True),0 if stored['accepted'] else 2)
        if op!='renew' and request['opId'] in self.intents:
            return self.done(self.refuse(op,request,'op-conflict'),2)
        if behaviour=='pending':
            self.intents.add(request['opId'])
            return self.done({'transportPending':True,'operation':op,'opId':request['opId']},3)
        response=self.refuse(op,request,behaviour[1],behaviour[2]) if isinstance(behaviour,tuple) else self.apply(op,request)
        if op!='renew':self.journal[request['opId']]=response;self.intents.add(request['opId'])
        if behaviour=='lose-after':raise subprocess.TimeoutExpired(argv,timeout)
        return self.done(response,0 if response['accepted'] else 2)
    def status(self,request):
        result={'slotBusy':self.slot_busy,'inventory':{},'watchdog':None,'inventoryClean':self.inventory,
                'identity':self.identity,'bundleSha256':self.bundle,'watchdogReady':self.watchdog}
        if 'lookupOpId' in request:
            op=request['lookupOpId']
            result['lookup']={'intent':op in self.intents or op in self.journal,'result':self.journal.get(op)}
        if self.claim is not None and self.receipt is not None:result['terminalReceipt']=copy.deepcopy(self.receipt)
        return self.reply('status',request,True,result=result)
    def apply(self,op,request):
        if request['bootId']!=self.boot:return self.refuse(op,request,'boot-mismatch')
        if request['rootEpoch']!=self.epoch:return self.refuse(op,request,'stale-epoch')
        if request['controllerGeneration']<self.highest:return self.refuse(op,request,'generation-stale')
        if op!='renew':self.highest=max(self.highest,request['controllerGeneration'])
        c=self.claim
        if op=='claim':
            if self.quarantine:return self.refuse(op,request,'quarantined')
            if c is not None:return self.refuse(op,request,'claim-busy',True)
            self.claim={'key':request['key'],'keyDigest':'d'*64,'task':request['task'],'runnerName':request['runnerName'],
                        'phase':'CLAIMED','claimGeneration':request['claimGeneration'],'controllerGeneration':request['controllerGeneration'],
                        'seq':1,'outcome':None,'evidenceIncomplete':False,'drainReason':None,'terminal':None,'cleanup':None,
                        'observerUnit':None,'runnerId':None,'workerObserved':None,'workerEvidence':'never-listener',
                        'leaseRemainingSeconds':60,'runRemainingSeconds':None}
            return self.reply(op,request,True,result={'claimGeneration':request['claimGeneration']})
        if c is None or c['key']!=request['key']:return self.refuse(op,request,'claim-missing')
        if request['seq']<=c['seq']:return self.refuse(op,request,'seq-stale')
        if op in ('renew','prepare','run') and request['controllerGeneration']!=c['controllerGeneration']:
            return self.refuse(op,request,'generation-stale')
        c['seq']=request['seq']
        if op=='renew':
            if c['phase'] not in ('CLAIMED','PREPARING','PREPARED','RUNNING'):return self.refuse(op,request,'phase')
            return self.reply(op,request,True,result={'extended':True})
        if op=='prepare':
            if self.slot_busy:return self.refuse(op,request,'slot-busy',True)
            if c['phase']!='CLAIMED':return self.refuse(op,request,'phase')
            c['phase']='PREPARED'
            return self.reply(op,request,True,result={'prepared':{'task':c['task'],'unit':'u','imageBytes':1,'approvalSha256':'a'*64}})
        if op=='run':
            if c['phase'] not in ('PREPARED','RUNNING'):return self.refuse(op,request,'phase')
            # The gateway's own name for "listener ran, no Worker observed" (it changed once already).
            c['phase']=self.run_phase;c['runRemainingSeconds']=7000
            c['workerEvidence']=sorted(gateway().QUEUED_EVIDENCE-{'never-listener'})[0]
            return self.reply(op,request,True,result={'observerUnit':'jcv-ci-run-'+c['task']+'.service','alreadyLaunched':False})
        if op=='cancel':
            reason='cancel:'+request['reason']
            if request['quarantine'] and self.quarantine is None:self.quarantine={'reason':reason,'sinceUtc':q.timestamp(),'revision':1}
            if c['phase'] in ('DRAINING','CLEAN'):return self.reply(op,request,True,result={'alreadyFenced':True})
            c['drainReason']=reason
            if c['phase']=='CLAIMED':c.update(phase='CLEAN',outcome=reason,cleanup={'cleanupPassed':True,'receiptSha256':None})
            else:c['phase']='DRAINING'
            return self.reply(op,request,True,result={'alreadyFenced':False})
        if op=='release':
            if c['phase']!='CLEAN':return self.refuse(op,request,'phase')
            if request['disposition']=='queued-owned-clean':
                absent=request['runnerAbsent']
                if absent['runnerName']!=c['runnerName'] or absent['task']!=c['task']:return self.refuse(op,request,'key-mismatch')
                if not gateway().queued_ending(c):return self.refuse(op,request,'phase')
                if c['workerEvidence'] not in gateway().QUEUED_EVIDENCE:return self.refuse(op,request,'worker-evidence')
            task=c['task'];outcome=c['outcome'];self.claim=None
            return self.reply(op,request,True,result={'released':task,'outcome':outcome,'evidenceIncomplete':False})
        raise AssertionError(op)
    def finish_workload(self,drain=None):
        """The root observer path: terminal receipt first, then cleanup to CLEAN."""
        c=self.claim;c['phase']='CLEAN';c['drainReason']=drain;c['outcome']=drain or 'completed'
        c['terminal']={'path':'/var/lib/jcv-ci/task-receipts/'+c['task']+'/terminal.json','sha256':'e'*64}
        c['cleanup']={'cleanupPassed':True,'receiptSha256':'c'*64}
        self.receipt={'locator':copy.deepcopy(c['terminal']),'readable':True,'matchesClaim':True,'cleanupReceiptMatches':True,
                      'controllerExitCode':0,'runnerLifecyclePassed':True,'cleanupPassed':True,'workerEvidence':{'workerSeen':True},
                      'terminalPassed':True,'githubJobVerification':'pending'}
    def clean(self):
        c=self.claim;c['phase']='CLEAN';c['outcome']=c['outcome'] or c['drainReason'] or 'completed'
        c['cleanup']={'cleanupPassed':True,'receiptSha256':'c'*64}


def fixture():
    head='a'*40;merge='b'*40;repo={'id':q.REPOSITORY_ID,'full_name':'qw2811569/portfolio-dashboard'}
    caller=b'caller-approved';callee=b'callee-approved'
    kind={'kind':'verify-local','jobKey':'verify-local','apiName':'verify-local-staging / verify-local','callee':'.github/workflows/callee.yml','sha256':hashlib.sha256(callee).hexdigest()}
    flow={'id':12,'path':'.github/workflows/caller.yml','events':['pull_request'],'sha256':hashlib.sha256(caller).hexdigest(),'jobs':[kind]}
    pin={'path':'/protected/receipt.json','sha256':'e'*64}
    policy={'schemaVersion':1,'repositoryId':q.REPOSITORY_ID,'repository':repo['full_name'],'mode':'discovery','workflows':[flow],'runnerGroupId':1,
            'resourceProof':pin,'account':'joyce.lee@cctech-support.com','runnerVersion':'2.338.0',
            'remote':{'name':'jcv-staging','project':'jcv-code-dev-20261005','instanceId':'3948745368206475401',
                      'bundleSha256':'f'*64,'bootId':'12345678-1234-1234-1234-123456789abc','epoch':1,
                      'rootReceipt':pin,'fullReceipt':pin}}
    run={'id':101,'run_attempt':2,'head_sha':head,'head_branch':'topic','path':flow['path'],'workflow_id':12,'event':'pull_request','repository':repo,'head_repository':repo,'referenced_workflows':[{'path':repo['full_name']+'/'+kind['callee']+'@'+merge,'sha':merge,'ref':'refs/pull/5/merge'}]}
    job={'id':202,'run_id':101,'status':'queued','runner_id':None,'name':kind['apiName'],'labels':['jcv-staging-ci','jcv-ci-101-2-verify-local'],'check_run_url':'https://api.github.com/repos/'+repo['full_name']+'/check-runs/333'}
    pr={'number':5,'state':'open','head':{'sha':head,'repo':repo},'base':{'sha':'c'*40,'repo':repo},'merge_commit_sha':'d'*40}
    return policy,run,job,pr,flow,kind,FakeApi(run,job,pr,caller,callee)


def ago(seconds):
    return q.timestamp(q.utcnow()-timedelta(seconds=seconds))


def age_anomalies(h, seconds=q.CONFIRM_SECONDS+5):
    row=h.row();seen={k:dict(v,at=ago(seconds)) for k,v in (row['payload'].get('anomalies') or {}).items()}
    h.ledger.transition(row['key'],{row['state']},row['state'],anomalies=seen)


class Harness:
    """Real Ledger, Controller and Remote parser over fixture GitHub and gateway-shaped root."""
    def __init__(self, test, directory=None):
        self.test=test
        if directory is None:
            temp=tempfile.TemporaryDirectory();test.addCleanup(temp.cleanup);directory=Path(temp.name)/'ledger'
        self.dir=directory
        self.policy,self.run,self.job,self.pr,self.flow,self.kind,self.api=fixture()
        self.policy['mode']='claims';self.policy['release']={'path':'/protected/release.json'}
        self.root=FakeRoot(self.policy)
        # A fresh release-watch observation unless a test says otherwise (it is root-protected on a host).
        for patcher in [patch.object(q,'run_io',self.root.transport),patch('sys.stdout',new_callable=io.StringIO),
                        patch.object(q,'release_fresh',return_value={})]:
            started=patcher.start();test.addCleanup(patcher.stop)
            if isinstance(started,io.StringIO):self.out=started
        self.ledger=None;self.open();test.addCleanup(self.close)
    def open(self):
        self.ledger=q.Ledger(self.dir)
        self.controller=q.Controller(self.policy,self.ledger,self.api,q.Remote(self.policy,self.ledger))
    def close(self):
        if self.ledger is not None:self.ledger.close();self.ledger=None
    def restart(self):
        self.close();self.open()
    def claim(self):
        return self.ledger.claim(q.candidate(self.api,self.policy,self.run,self.job,self.flow,self.kind))
    def row(self):
        rows=self.ledger.active();return rows[0] if rows else None
    def done(self):
        return json.loads(self.ledger.db.execute("SELECT payload FROM claims WHERE state='DONE' ORDER BY rowid DESC").fetchone()[0])
    def tick(self):
        try:self.controller.tick()
        except q.BudgetPause:pass
        return self.row()
    def incidents(self):
        return [json.loads(x) for x in self.out.getvalue().splitlines() if x.startswith('{') and '"incident"' in x]
    def registered(self):
        claim=self.claim();self.controller.register(claim,admitted=True)
        self.test.assertEqual(self.row()['state'],'REGISTERED');return self.row()
    def running(self):
        self.registered();self.tick()
        self.test.assertEqual(self.root.claim['phase'],'PREPARED')
        self.tick();self.test.assertEqual(self.root.claim['phase'],'RUNNING')
        self.job.update(status='in_progress',runner_id=77,runner_name=self.row()['payload']['runnerName'])
        self.tick();self.test.assertEqual(self.row()['state'],'RUNNING');return self.row()
    def posts(self):
        return [x for x in self.api.calls if x[0]=='request' and x[2]=='POST']
    def cancels(self):
        return [r['reason'] for r in self.root.requests if r['operation']=='cancel']


class JsonDepthTests(unittest.TestCase):
    def test_json_depth_limit_is_explicit(self):
        for depth in (65, 256, 20000):
            for opening, closing in [('[', ']'), ('{"child":', '}'), ('[{"child":', '}]')]:
                body = opening * depth + '0' + closing * depth
                with self.subTest(depth=depth, opening=opening), self.assertRaisesRegex(q.Refused, '^invalid JSON$'):
                    q.decode(body)

    def test_depth_boundary_strings_and_siblings_are_accepted(self):
        value = {'["\\': '[{' * 20000 + '\\"' + ']}' * 20000, 'siblings': [{}] * 256}
        self.assertEqual(q.decode(json.dumps(value)), value)
        for opening, closing, count in [('[', ']', 64), ('{"child":', '}', 64), ('[{"child":', '}]', 32)]:
            body = opening * count + '0' + closing * count
            self.assertEqual(q.decode(body), json.loads(body))

    def test_encoded_json_obeys_the_same_depth_limit(self):
        for encoding in ('utf-8', 'utf-8-sig', 'utf-16', 'utf-16-le', 'utf-16-be',
                         'utf-32', 'utf-32-le', 'utf-32-be'):
            for kind in (bytes, bytearray):
                value = {'text': '中文 \\" [{' * 256}
                with self.subTest(encoding=encoding, kind=kind):
                    self.assertEqual(q.decode(kind(json.dumps(value, ensure_ascii=False).encode(encoding))), value)
                    body = ('[' * 65 + '0' + ']' * 65).encode(encoding)
                    with self.assertRaisesRegex(q.Refused, '^invalid JSON$'): q.decode(kind(body))


class Identity(unittest.TestCase):
    def test_actual_merge_reference_and_caller_workflow_ref(self):
        p,r,j,pr,f,k,api=fixture();value=q.candidate(api,p,r,j,f,k)
        self.assertEqual(value['github']['sha'],'b'*40)
        self.assertEqual(value['github']['workflow_sha'],'b'*40)
        self.assertEqual(value['github']['workflow_ref'],'qw2811569/portfolio-dashboard/.github/workflows/caller.yml@refs/pull/5/merge')
        self.assertEqual(value['server']['system.workflowFileFullPath'],'qw2811569/portfolio-dashboard/.github/workflows/callee.yml')
        self.assertNotEqual(value['github']['sha'],pr['merge_commit_sha'])
        self.assertNotEqual(value['github']['sha'],r['head_sha'])
    def test_base_advance_does_not_change_pinned_execution(self):
        p,r,j,pr,f,k,api=fixture();first=q.candidate(api,p,r,j,f,k)
        pr['base']['sha']='e'*40;pr['merge_commit_sha']='f'*40
        second=q.candidate(api,p,r,j,f,k)
        self.assertEqual(first['github'],second['github'])
        self.assertEqual(second['github']['sha'],'b'*40)
    def test_reference_ambiguity_foreign_repo_suffix_and_bad_sha_refuse(self):
        for edit in ['duplicate','foreign','suffix','empty','headRef']:
            p,r,j,pr,f,k,api=fixture()
            if edit=='duplicate':r['referenced_workflows'].append(copy.deepcopy(r['referenced_workflows'][0]))
            elif edit=='foreign':r['referenced_workflows'][0]['path']='other/repo/'+k['callee']+'@'+'b'*40
            elif edit=='suffix':r['referenced_workflows'][0]['path']=r['referenced_workflows'][0]['path'][:-1]+'z'
            elif edit=='empty':r['referenced_workflows']=[]
            else:r['referenced_workflows'][0]['ref']='refs/heads/topic'
            with self.subTest(edit=edit),self.assertRaises(q.Refused):q.candidate(api,p,r,j,f,k)
    def test_fork_moved_head_attempt_labels_workflow_bytes_check_are_rejected(self):
        for edit in ['fork','moved','labels','extra','source','check','jobBusy','head','deletedFork']:
            p,r,j,pr,f,k,api=fixture()
            if edit=='fork':r['head_repository']={'id':999}
            elif edit=='moved':pr['head']['sha']='d'*40
            elif edit=='labels':j['labels']=['jcv-staging-ci']
            elif edit=='extra':j['labels'].append('self-hosted')
            elif edit=='source':api.callee=b'unapproved'
            elif edit=='check':j['check_run_url']='https://api.github.com/repos/foreign/repo/check-runs/333'
            elif edit=='jobBusy':j['status']='in_progress'
            elif edit=='deletedFork':r['head_repository']=None  # malformed data is a refusal, never a crash
            else:r['head_sha']='bad'
            with self.subTest(edit=edit),self.assertRaises(q.Refused):q.candidate(api,p,r,j,f,k)
    def test_dispatch_schedule_and_main_push_have_exact_reference(self):
        for event in ['workflow_dispatch','schedule','push']:
            p,r,j,pr,f,k,api=fixture();r['event']=event;f['events']=[event];f['dispatchRefs']=['refs/heads/main'];r['head_branch']='main'
            ref=r['referenced_workflows'][0];ref['ref']='refs/heads/main';ref['sha']=r['head_sha'];ref['path']=p['repository']+'/'+k['callee']+'@'+r['head_sha']
            self.assertEqual(q.candidate(api,p,r,j,f,k)['github']['sha'],r['head_sha'])
            r['head_branch']='topic'
            with self.assertRaises(q.Refused):q.candidate(api,p,r,j,f,k)
    def test_disabled_default_and_native_passed_boolean_not_approval(self):
        policy=q.policy_bytes((SOURCE.parent.parent/'config/staging-ci-queue-policy.json').read_bytes())
        self.assertEqual(policy['mode'],'disabled');self.assertEqual(policy['workflows'],[])
        policy['mode']='claims';policy['nativeGates']={'passed':True}
        with self.assertRaises(q.Refused):q.policy_bytes(json.dumps(policy))
    def test_duplicate_json_and_nonfinite_reject(self):
        for value in ['{"x":1,"x":2}','{"x":NaN}']:
            with self.assertRaises(q.Refused):q.decode(value)
    def test_drain_only_requires_pinned_remote_and_release_is_a_locator_not_a_snapshot(self):
        policy,*_=fixture();policy['mode']='drain-only'
        self.assertEqual(q.policy_bytes(json.dumps(policy))['mode'],'drain-only')
        for edit in ['remote','boot','account','numericInstance','badInstance']:
            broken=copy.deepcopy(policy)
            if edit=='remote':broken['remote']=None
            elif edit=='boot':broken['remote']['bootId']='not-a-boot'
            elif edit=='numericInstance':broken['remote']['instanceId']=3948745368206475401  # JSON number loses it elsewhere
            elif edit=='badInstance':broken['remote']['instanceId']='0123'
            else:broken['account']='bad account;'
            with self.subTest(edit=edit),self.assertRaises(q.Refused):q.policy_bytes(json.dumps(broken))
        gates=copy.deepcopy(policy);gates['mode']='claims';gates['nativeGates']={}
        gates['release']={'path':'/protected/release.json','sha256':'0'*64}
        with self.assertRaises(q.Refused):q.policy_bytes(json.dumps(gates))


class Discovery(unittest.TestCase):
    def test_saturated_second_refuses_not_skips(self):
        class Saturated:
            def get(self, path):return {'total_count':1001}
        controller=q.Controller({},None,Saturated(),None)
        start=datetime(2026,10,10,tzinfo=timezone.utc)
        with self.assertRaises(q.Refused):controller.discover(start,start+timedelta(seconds=1))
    def test_capped_window_is_split_and_both_pages_consumed(self):
        class Split:
            def __init__(self):self.gets=0;self.windows=[]
            def get(self,path):
                self.gets+=1
                return {'total_count':1200 if self.gets==1 else 600}
            def pages(self,path,key):self.windows.append(path);return [{'id':len(self.windows)}]
        api=Split();controller=q.Controller({},None,api,None)
        start=datetime(2026,10,10,tzinfo=timezone.utc)
        result=controller.discover(start,start+timedelta(hours=2))
        self.assertEqual([r['id'] for r in result],[1,2]);self.assertEqual(len(api.windows),2)
    def test_real_gh_adapter_counts_etag_304_and_refuses_incomplete_page(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);ledger=q.Ledger(root/'ledger')
            fake=root/'gh'; count=root/'count'
            program = ('#!' + sys.executable + '\nimport pathlib,sys\n'
                       + 'p=pathlib.Path(' + repr(str(count)) + ')\n'
                       + 'n=int(p.read_text()) if p.exists() else 0\n'
                       + 'p.write_text(str(n+1))\n'
                       + 'responses=' + repr([
                           'HTTP/1.1 200 OK\nETag: frozen\nX-RateLimit-Remaining: 4000\n\n{"value":1}',
                           'HTTP/1.1 304 Not Modified\nX-RateLimit-Remaining: 3999\n\n'
                       ]) + '\nprint(responses[min(n,1)])\n')
            fake.write_text(program)
            fake.chmod(0o700)
            api=q.Github(ledger,'qw2811569/portfolio-dashboard',str(fake))
            try:
                first,_=api.request('repos/qw2811569/portfolio-dashboard/actions/runs')
                second,_=api.request('repos/qw2811569/portfolio-dashboard/actions/runs')
                self.assertEqual(first,second)
                self.assertEqual(ledger.db.execute('SELECT count(*) FROM requests').fetchone()[0],2)
            finally:ledger.close()
    def test_discovery_skips_deleted_or_malformed_run_and_bounds_transient_failures(self):
        # CR-07: one deleted run must not pin the cursor forever; a 5xx run is skipped after a bound.
        for failure in ['deleted','malformed','transient']:
            with self.subTest(failure=failure):
                h=Harness(self);h.policy['mode']='discovery'
                second=copy.deepcopy(h.run);second['id']=303
                class Batch(FakeApi):
                    def get(api,path,role='discovery'):
                        if path=='actions/runs/101':
                            api.calls.append(('get',path))
                            if failure=='deleted':raise q.Unobservable('API object not found')
                            if failure=='malformed':return {'id':101}
                            raise q.BudgetPause('API server error')
                        return FakeApi.get(api,path,role)
                api=Batch(h.run,h.job,h.pr,h.api.caller,h.api.callee)
                h.controller.api=api
                summaries=[{'id':101,'workflow_id':12,'path':h.flow['path']},{'id':303,'workflow_id':12,'path':h.flow['path']}]
                batch={'start':'2026-10-01T00:00:00Z','end':'2026-10-10T00:00:00Z','statuses':['queued'],'scanIndex':1,
                       'runs':{'101':summaries[0],'303':summaries[1]},'runIndex':0,'runFailures':{}}
                for _ in range(6):
                    h.ledger.db.execute("INSERT OR REPLACE INTO meta VALUES ('discoveryBatch',?)",(json.dumps(batch),))
                    try:h.controller.tick()
                    except q.BudgetPause:pass
                    stored=h.ledger.meta('discoveryBatch')
                    if stored is None or stored['runIndex']>0:break
                    batch=stored
                gets=[x for x in api.calls if x==('get','actions/runs/303')]
                self.assertTrue(gets,'later run never examined')
                reasons=[x['reason'] for x in h.incidents()]
                self.assertTrue({'discovery-run-unobservable','discovery-run-invalid','discovery-run-skipped'}&set(reasons))
                if failure=='transient':
                    self.assertEqual(sum(x==('get','actions/runs/101') for x in api.calls),h.controller.option('observationFailureLimit')+1)


class Durability(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.dir=Path(self.temp.name)/'ledger';self.ledger=q.Ledger(self.dir)
    def tearDown(self):self.ledger.close();self.temp.cleanup()
    def claim(self):
        p,r,j,pr,f,k,api=fixture();return q.candidate(api,p,r,j,f,k)
    def test_two_controller_and_cas_refuse(self):
        with self.assertRaises(q.Refused):q.Ledger(self.dir)
        claim=self.ledger.claim(self.claim())
        with self.assertRaises(q.Refused):self.ledger.transition(claim['key'],{'RUNNING'},'DONE')
        self.assertEqual(self.ledger.active()[0]['state'],'CLAIMED')
    def test_requests_budget_persists_reserves_monitor_and_counts_304(self):
        now=datetime(2026,10,10,14,0,tzinfo=timezone.utc)
        for _ in range(15):self.ledger.reserve('discovery',now)
        with self.assertRaises(q.BudgetPause):self.ledger.reserve('discovery',now)
        for _ in range(5):self.ledger.reserve('monitor',now)
        with self.assertRaises(q.BudgetPause):self.ledger.reserve('monitor',now)
        self.ledger.close();self.ledger=q.Ledger(self.dir)
        with self.assertRaises(q.BudgetPause):self.ledger.reserve('monitor',now)
        with self.assertRaises(q.BudgetPause):self.ledger.reserve('monitor',now-timedelta(seconds=1))
        self.ledger.reserve('monitor',now+timedelta(seconds=61))
    def test_corrupt_db_is_not_recreated(self):
        self.ledger.close();path=self.dir/'ledger.sqlite';path.write_bytes(b'corrupt original')
        with self.assertRaises(Exception):q.Ledger(self.dir)
        self.assertEqual(path.read_bytes(),b'corrupt original')
        # tearDown can close the already-closed handle safely only once.
        self.ledger.close=lambda:None
    def test_killed_external_controller_leaves_intent_for_restart(self):
        self.ledger.close()
        code="import importlib.util,os,sys; s=importlib.util.spec_from_file_location('q',sys.argv[1]);q=importlib.util.module_from_spec(s);s.loader.exec_module(q); l=q.Ledger(sys.argv[2]); l.claim({'key':'1186039286/1/1/2/3'});l.transition('1186039286/1/1/2/3',{'CLAIMED'},'REGISTERING',runnerName='owned');os.kill(os.getpid(),9)"
        child=subprocess.run([sys.executable,'-B','-c',code,str(SOURCE),str(self.dir)],capture_output=True)
        self.assertEqual(child.returncode,-9)
        self.ledger=q.Ledger(self.dir)
        self.assertEqual(self.ledger.active()[0]['state'],'REGISTERING')
        with self.assertRaises(q.Refused):self.ledger.claim({'key':'new'})
    def test_finite_retry_requires_known_cleanup_and_never_fourth_generation(self):
        for generation in (1,2,3):
            row=self.ledger.claim({'key':'k'})
            self.assertEqual(row['generation'],generation)
            self.ledger.transition('k',{'CLAIMED'},'DONE',success=False,retryable=True)
        with self.assertRaises(q.Refused):self.ledger.claim({'key':'k'})
        previous=self.ledger.generation;self.ledger.close();self.ledger=q.Ledger(self.dir)
        self.assertEqual(self.ledger.generation,previous+1)
        with self.assertRaises(q.Refused):self.ledger.claim({'key':'k'})
    def test_abandoned_before_root_reuses_generation_with_a_bound(self):
        self.ledger.claim({'key':'k'})
        for attempt in range(1,6):
            self.ledger.transition('k',{'CLAIMED'},'DONE',abandonedBeforeRoot=True,maxPreRootAttempts=5,success=False,retryable=False)
            if attempt==6:break
            if attempt<=5:
                row=self.ledger.claim({'key':'k'});self.assertEqual(row['generation'],1)
        self.ledger.transition('k',{'CLAIMED'},'DONE',abandonedBeforeRoot=True,maxPreRootAttempts=5,success=False,retryable=False)
        with self.assertRaises(q.Refused):self.ledger.claim({'key':'k'})
    def test_budget_paused_discovery_resumes_page_two_after_restart(self):
        p,*_=fixture()
        class Pages:
            def __init__(self):self.calls=[];self.paused=False
            def get(self,path):return {'total_count':2}
            def request(self,path):
                self.calls.append(path)
                if '&page=1' in path:return {'workflow_runs':[{'id':1}]},{'link':'<next>; rel="next"'}
                if not self.paused:self.paused=True;raise q.BudgetPause('partial scan')
                return {'workflow_runs':[{'id':2}]},{}
        api=Pages();controller=q.Controller(p,self.ledger,api,None)
        start=datetime(2026,10,1,tzinfo=timezone.utc);end=datetime(2026,10,10,tzinfo=timezone.utc)
        with self.assertRaises(q.BudgetPause):controller.durable_discover(start,end,'queued')
        self.ledger.close();self.ledger=q.Ledger(self.dir);controller=q.Controller(p,self.ledger,api,None)
        self.assertEqual([v['id'] for v in controller.durable_discover(start,end,'queued')],[1,2])
        self.assertEqual(sum('&page=1' in path for path in api.calls),1)
        self.assertEqual(sum('&page=2' in path for path in api.calls),2)
    def test_duplicate_discovery_page_is_not_a_complete_scan(self):
        p,*_=fixture()
        class Pages:
            def get(self,path):return {'total_count':200}
            def request(self,path):return {'workflow_runs':[{'id':1}]},{'link':'<next>; rel="next"'}
        controller=q.Controller(p,self.ledger,Pages(),None)
        with self.assertRaises(q.Refused):controller.durable_discover(datetime(2026,10,1,tzinfo=timezone.utc),datetime(2026,10,10,tzinfo=timezone.utc),'queued')
        self.assertIsNotNone(self.ledger.db.execute("SELECT value FROM meta WHERE key='scan:queued'").fetchone())
    def test_etag_cache_is_bounded(self):
        # CR-19: a resident controller must not grow its ETag cache forever.
        api=q.Github(self.ledger,'qw2811569/portfolio-dashboard')
        def fake(argv,body,timeout,heartbeat=None):
            return subprocess.CompletedProcess(argv,0,b'HTTP/1.1 200 OK\nETag: e\nX-RateLimit-Remaining: 4000\n\n{"v":1}',b'')
        with patch.object(q,'run_io',fake),patch.object(q.Ledger,'reserve',lambda *a,**k:None):
            for index in range(q.CACHE_LIMIT+40):
                api.request('repos/qw2811569/portfolio-dashboard/actions/runs/'+str(index+1))
        self.assertEqual(len(api.cache),q.CACHE_LIMIT)
        self.assertNotIn('repos/qw2811569/portfolio-dashboard/actions/runs/1',api.cache)


class Transport(unittest.TestCase):
    def test_remote_sdk_binary_and_ssh_writes_stay_in_private_state(self):
        with tempfile.TemporaryDirectory() as t:
            ledger=q.Ledger(Path(t)/'state')
            self.addCleanup(ledger.close)
            p,*_=fixture();remote=q.Remote(p,ledger)
            request={'schemaVersion':1,'operation':'status','opId':'a'*32,'issuedUtc':'2026-10-10T15:00:00Z'}
            packet={'request':request,'files':{}};seen=[]
            def external(argv,body,timeout,heartbeat):
                seen.append(argv)
                response={'schemaVersion':1,'operation':'status','opId':'a'*32,'accepted':True,
                          'requestSha256':hashlib.sha256(q.canonical(request)).hexdigest(),'result':{}}
                return subprocess.CompletedProcess(argv,0,q.canonical(response),b'')
            with patch.object(q,'run_io',external):self.assertTrue(remote.call('status',packet)['accepted'])
            self.assertEqual(seen[0][0],'/snap/google-cloud-cli/current/bin/gcloud')
            self.assertIn('--ssh-key-file='+str(ledger.directory/'ssh-key'),seen[0])
            self.assertIn('--ssh-flag=-oUserKnownHostsFile='+str(ledger.directory/'known_hosts'),seen[0])
            self.assertFalse(any('/.ssh/' in arg for arg in seen[0]))

    def test_remote_packet_hash_identity_and_secret_never_in_argv(self):
        p,*_=fixture()
        remote=q.Remote(p,None)
        request={'schemaVersion':1,'operation':'prepare','opId':'a'*32,'issuedUtc':'2026-10-10T15:00:00Z',
                 'bootId':p['remote']['bootId'],'rootEpoch':1}
        packet={'request':request,'files':{'jit.b64':'PRIVATE-JIT'}}
        seen=[]
        def external(argv,body,timeout,heartbeat):
            seen.append((argv,body))
            reply={'schemaVersion':1,'operation':'prepare','opId':'a'*32,
                   'requestSha256':hashlib.sha256(q.canonical(request)).hexdigest(),'accepted':True,
                   'bootId':p['remote']['bootId'],'state':{'bootId':p['remote']['bootId'],'rootEpoch':1}}
            return subprocess.CompletedProcess(argv,0,json.dumps(reply).encode(),b'')
        with patch.object(q,'run_io',external):self.assertTrue(remote.call('prepare',packet)['accepted'])
        self.assertIn(b'PRIVATE-JIT',seen[0][1]);self.assertNotIn('PRIVATE-JIT',' '.join(seen[0][0]))
        self.assertIn('/queue-root-request.py',' '.join(seen[0][0]))
        self.assertNotIn('--request-stdin',' '.join(seen[0][0]))
        def tamper(argv,body,timeout,heartbeat):
            r=external(argv,body,timeout,heartbeat);v=json.loads(r.stdout);v['requestSha256']='0'*64
            return subprocess.CompletedProcess(argv,0,json.dumps(v).encode(),b'')
        with patch.object(q,'run_io',tamper),self.assertRaises(q.UnknownWrite):remote.call('prepare',packet)
    def test_correlated_refusal_returned_unresolved_and_pending_are_unknown_status_pauses(self):
        p,*_=fixture();remote=q.Remote(p,None)
        request={'schemaVersion':1,'operation':'cancel','opId':'b'*32,'issuedUtc':'2026-10-10T15:00:00Z',
                 'bootId':p['remote']['bootId'],'rootEpoch':1}
        digest=hashlib.sha256(q.canonical(request)).hexdigest()
        def answer(code,rc,body=None):
            def fake(argv,data,timeout,heartbeat):
                reply=body or {'schemaVersion':1,'operation':'cancel','opId':'b'*32,'requestSha256':digest,'accepted':False,
                               'refusal':{'code':code,'detail':'x','retryable':code=='slot-busy'}}
                return subprocess.CompletedProcess(argv,rc,json.dumps(reply).encode(),b'')
            return fake
        with patch.object(q,'run_io',answer('slot-busy',2)):
            self.assertEqual(remote.call('cancel',{'request':request,'files':{}})['refusal']['code'],'slot-busy')
        for case in [answer('op-conflict',2),answer('internal',2),answer(None,3,{'transportPending':True,'operation':'cancel','opId':'b'*32})]:
            with patch.object(q,'run_io',case),self.assertRaises(q.UnknownWrite):remote.call('cancel',{'request':request,'files':{}})
        status=dict(request,operation='status');[status.pop(k) for k in ('bootId','rootEpoch')]
        with patch.object(q,'run_io',answer(None,3,{'transportRefused':'OSError'})),self.assertRaises(q.BudgetPause):
            remote.call('status',{'request':status,'files':{}})
        def missing(*_):raise q.NotSent('gcloud absent')
        with patch.object(q,'run_io',missing),self.assertRaises(q.NotSent):remote.call('cancel',{'request':request,'files':{}})


class Lifecycle(unittest.TestCase):
    def test_happy_path_success_requires_three_terminals_and_runner404(self):
        h=Harness(self);h.running()
        self.assertEqual(h.root.calls.count('claim'),1);self.assertEqual(len(h.posts()),1)
        h.root.finish_workload()
        h.job.update(status='completed',conclusion='success',completed_at=ago(5))
        h.tick()
        self.assertIsNone(h.row());done=h.done()
        self.assertIs(done['success'],True);self.assertIs(done['retryable'],False)
        self.assertNotIn(77,h.api.runners)
        release=[r for r in h.root.requests if r['operation']=='release'][0]
        self.assertEqual(release['disposition'],'terminal');self.assertEqual(release['github']['conclusion'],'success')
        self.assertEqual(h.cancels(),[])
    def test_success_withheld_unless_every_terminal_piece_is_proven(self):
        edits={'terminalFalse':lambda h:h.root.receipt.update(terminalPassed=False),
               'unreadable':lambda h:h.root.receipt.update(readable=False),
               'locator':lambda h:h.root.receipt.update(locator={'path':'/other','sha256':'e'*64}),
               'claimMismatch':lambda h:h.root.receipt.update(matchesClaim=False),
               'noReceipt':lambda h:setattr(h.root,'receipt',None),
               'outcome':lambda h:h.root.claim.update(outcome='cancel:timeout'),
               'evidence':lambda h:h.root.claim.update(evidenceIncomplete=True),
               'conclusion':lambda h:h.job.update(conclusion='failure'),
               'otherRunner':lambda h:h.job.update(runner_id=None)}
        for name,edit in edits.items():
            with self.subTest(edit=name):
                h=Harness(self);h.running();h.root.finish_workload()
                h.job.update(status='completed',conclusion='success',completed_at=ago(5))
                edit(h);h.tick()
                self.assertIsNone(h.row());self.assertIs(h.done()['success'],False)
    def test_cr01_pre_root_pause_keeps_claim_then_bounded_abandon_reuses_generation(self):
        h=Harness(self);claim=h.claim()
        h.api.remaining=999
        for attempt in range(1,5):
            with self.assertRaises(q.BudgetPause):h.controller.register(h.row(),admitted=True)
            self.assertEqual(h.row()['state'],'CLAIMED');self.assertEqual(h.row()['payload']['preRootAttempts'],attempt)
        self.assertEqual(h.root.calls,[])  # nothing was ever sent to root
        with self.assertRaises(q.BudgetPause):h.controller.register(h.row(),admitted=True)
        self.assertIsNone(h.row());self.assertIs(h.done()['abandonedBeforeRoot'],True)
        self.assertNotIn('QUARANTINED',[r[0] for r in h.ledger.db.execute('SELECT state FROM events')])
        h.api.remaining=None
        again=h.claim();self.assertEqual(again['generation'],1)
        h.controller.register(again,admitted=True)
        self.assertEqual(h.row()['state'],'REGISTERED')
    def test_cr01_definitive_root_claim_refusal_abandons_and_holds_admission(self):
        h=Harness(self);h.claim();h.root.script['claim']=[('refuse','pins',False)]
        with self.assertRaises(q.RootRefused):h.controller.register(h.row(),admitted=True)
        self.assertIsNone(h.row());self.assertEqual(h.done()['rootRefusal'],'pins')
        self.assertEqual(h.ledger.meta('admissionHold')['code'],'pins')
        self.assertEqual(h.posts(),[])
        with self.assertRaises(q.BudgetPause):h.controller.admission()
    def test_cr02_transient_or_deleted_reads_never_cancel_running_workload(self):
        for failure in ['job404','job5xx','jobMalformed','prMoved','runMoved']:
            with self.subTest(failure=failure):
                h=Harness(self);h.running()
                if failure=='job404':h.api.failures['actions/jobs/']=q.Unobservable('API object not found')
                elif failure=='job5xx':h.api.failures['actions/jobs/']=q.BudgetPause('API server error')
                elif failure=='jobMalformed':h.job.pop('labels')
                elif failure=='prMoved':h.pr['head']['sha']='d'*40
                else:h.run['run_attempt']=3
                for _ in range(5):h.tick()
                self.assertEqual(h.cancels(),[]);self.assertEqual(h.row()['state'],'RUNNING')
                self.assertEqual(h.root.claim['phase'],'RUNNING')
    def test_cr03_github_success_before_root_terminal_waits_then_bounded_timeout(self):
        h=Harness(self);h.running()
        h.job.update(status='completed',conclusion='success',completed_at=ago(1))
        for _ in range(3):h.tick()
        self.assertEqual(h.cancels(),[]);self.assertEqual(h.root.claim['phase'],'RUNNING')
        h.ledger.transition(h.row()['key'],{'RUNNING'},'RUNNING',githubCompletedSeenAt=ago(h.controller.option('terminalGraceSeconds')+5))
        h.tick();self.assertEqual(h.cancels(),['timeout'])
    def test_cr03_github_cancelled_and_timed_out_forward_their_own_reason(self):
        for conclusion,reason in [('cancelled','github-cancelled'),('timed_out','timeout')]:
            with self.subTest(conclusion=conclusion):
                h=Harness(self);h.running()
                h.job.update(status='completed',conclusion=conclusion,completed_at=ago(1))
                h.tick();self.assertEqual(h.cancels(),[reason]);self.assertEqual(h.root.claim['phase'],'DRAINING')
                h.root.clean();h.tick()
                self.assertIsNone(h.row());done=h.done()
                self.assertIs(done['success'],False);self.assertIs(done['retryable'],False)
    def test_cr04_retryable_prepare_and_claim_refusals_never_quarantine(self):
        h=Harness(self);h.registered();h.root.script['prepare']=[('refuse','slot-busy',True)]
        h.tick()
        self.assertEqual(h.row()['state'],'REGISTERED');self.assertEqual(h.root.claim['phase'],'CLAIMED')
        self.assertEqual(h.cancels(),[])
        h.tick();self.assertEqual(h.root.claim['phase'],'PREPARED')
        prepares=[r for r in h.root.requests if r['operation']=='prepare']
        self.assertEqual(len(prepares),2);self.assertNotEqual(prepares[0]['opId'],prepares[1]['opId'])
        self.assertGreater(prepares[1]['seq'],prepares[0]['seq'])
        g=Harness(self);g.claim();g.root.script['claim']=[('refuse','watchdog-not-ready',True)]
        with self.assertRaises(q.RootRefused):g.controller.register(g.row(),admitted=True)
        self.assertEqual(g.row()['state'],'CLAIMED')
        g.tick()
        claims=[r for r in g.root.requests if r['operation']=='claim']
        self.assertEqual([r['seq'] for r in claims],[1,1]);self.assertNotEqual(claims[0]['opId'],claims[1]['opId'])
        self.assertEqual(g.row()['state'],'REGISTERED')
    def test_cr04_definitive_prepare_failure_drains_then_queued_release_is_retryable(self):
        h=Harness(self);h.registered();h.root.script['prepare']=[('refuse','prepare-failed',False)]
        h.tick();self.assertEqual(h.row()['state'],'DRAINING');self.assertIs(h.row()['payload']['cancelNeeded'],True)
        h.tick();self.assertEqual(h.cancels(),['controller-abort'])
        h.tick()  # root claim CLEAN by cancel without allocation; runner removed then queued release
        self.assertIsNone(h.row());done=h.done()
        self.assertIs(done['retryable'],True);self.assertIs(done['success'],False)
        release=[r for r in h.root.requests if r['operation']=='release'][0]
        self.assertEqual(release['disposition'],'queued-owned-clean')
        self.assertEqual(release['github'],{'status':'queued','conclusion':None,'completedUtc':None})
        self.assertEqual(h.claim()['generation'],2)
    def test_root_refused_queued_release_fails_closed_not_fabricated(self):
        # Our runner took another job and its Worker ran; root cannot rule the Worker out, so the
        # queued release is refused. The poller must not invent a terminal; it quarantines for audit.
        h=Harness(self);h.registered();h.tick();h.tick()
        h.api.runners[77]['busy']=True
        h.ledger.transition(h.row()['key'],{h.row()['state']},h.row()['state'],listenerStartedAt=ago(200))
        h.tick();age_anomalies(h);h.tick();self.assertEqual(h.cancels(),['wrong-assignment'])
        h.root.clean();h.root.claim['workerEvidence']='assigned';h.api.runners[77]['busy']=False
        for _ in range(3):h.tick()
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.row()['payload']['reason'],'root-release-refused')
        releases=[r for r in h.root.requests if r['operation']=='release']
        self.assertEqual(len(releases),1);self.assertEqual(releases[0]['github']['status'],'queued')
    def test_cr05_restart_with_root_running_never_renews_or_cancels(self):
        for event in ['plain','prMoved','idleQueued']:
            with self.subTest(event=event):
                h=Harness(self);h.running();h.restart()
                before=len(h.root.requests)
                if event=='prMoved':h.pr['head']['sha']='d'*40
                if event=='idleQueued':
                    h.job.update(status='queued',runner_id=None,runner_name=None)
                    h.ledger.transition(h.row()['key'],{'RUNNING'},'RUNNING',listenerStartedAt=ago(3600))
                for _ in range(3):h.tick()
                sent=[r['operation'] for r in h.root.requests[before:]]
                self.assertNotIn('renew',sent);self.assertNotIn('cancel',sent)
                h.root.finish_workload();h.job.update(status='completed',conclusion='success',completed_at=ago(1),runner_id=77,runner_name=h.row()['payload']['runnerName'])
                h.tick();self.assertIsNone(h.row())
    def test_cr05_cr08_restart_before_post_drains_without_posting_then_retries(self):
        h=Harness(self);claim=h.claim()
        h.root.script['claim']=['lose-after']
        with self.assertRaises(q.UnknownWrite):h.controller.register(claim,admitted=True)
        h.restart()
        h.tick()  # lookup recovers the claim ack; the new generation aborts instead of POSTing
        self.assertEqual(h.posts(),[]);self.assertEqual(h.cancels(),['controller-abort'])
        h.tick();self.assertIsNone(h.row());self.assertIs(h.done()['retryable'],True)
        self.assertEqual(h.claim()['generation'],2)
    def test_cr06_disabled_is_inert_and_active_ledger_requires_drain_only(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp);policy=json.loads((SOURCE.parent.parent/'config/staging-ci-queue-policy.json').read_text())
            def write(value):
                path=base/'policy.json';path.write_text(json.dumps(value));return path,hashlib.sha256(path.read_bytes()).hexdigest()
            def plain(path,expected=None,owner=0,limit=0):
                body=Path(path).read_bytes()
                if expected is not None and hashlib.sha256(body).hexdigest()!=expected:raise q.Refused('protected bytes differ')
                return body
            state=base/'state';path,digest=write(policy)
            with patch.object(q,'protected_file',plain),patch('sys.stdout',new_callable=io.StringIO) as out:
                self.assertEqual(q.main(['--policy',str(path),'--policy-sha256',digest,'--state',str(state),'--once']),0)
                self.assertFalse(state.exists())
                ledger=q.Ledger(state);p,r,j,pr,f,k,api=fixture();ledger.claim(q.candidate(api,p,r,j,f,k))
                generation=ledger.generation;ledger.close()
                before=(state/'ledger.sqlite').read_bytes()
                self.assertEqual(q.main(['--policy',str(path),'--policy-sha256',digest,'--state',str(state),'--once']),2)
                self.assertIn('active-claims-need-drain-only',out.getvalue())
                ledger=q.Ledger(state);self.assertEqual(ledger.generation,generation+1);ledger.close()
                drain=copy.deepcopy(p);drain['mode']='drain-only';path,digest=write(drain)
                calls=[]
                with patch.object(q.Controller,'monitor',lambda self,claim:calls.append(claim['key'])),patch.object(q.Controller,'durable_discover',lambda *a:self.fail('drain-only discovered')):
                    self.assertEqual(q.main(['--policy',str(path),'--policy-sha256',digest,'--state',str(state),'--once']),0)
                self.assertEqual(len(calls),1)
                watch=copy.deepcopy(p);watch['mode']='discovery';path,digest=write(watch)
                self.assertEqual(q.main(['--policy',str(path),'--policy-sha256',digest,'--state',str(state),'--once']),2)
            self.assertTrue(before)
    def test_drain_only_abandons_pre_root_claim_without_external_writes(self):
        for release in (None, {'path':'/protected/release.json'}):
            for restart in (False, True):
                with self.subTest(release=release,restart=restart):
                    h=Harness(self);h.claim()
                    h.policy.update(mode='drain-only',release=release)
                    if restart:h.restart()
                    before=list(h.api.calls)
                    for _ in range(4):h.tick()
                    self.assertIsNone(h.row());self.assertIs(h.done()['abandonedBeforeRoot'],True)
                    self.assertEqual(h.done()['reason'],'drain-only')
                    self.assertEqual(h.root.calls,[]);self.assertEqual(h.posts(),[])
                    self.assertEqual(h.api.calls,before)
                    h.policy['mode']='claims'
                    again=h.claim();self.assertEqual(again['generation'],1)
    def test_restart_before_root_abandons_without_consuming_retry_generation(self):
        h=Harness(self);h.claim();h.restart()
        before=list(h.api.calls)
        h.controller.monitor(h.row())
        self.assertIsNone(h.row());self.assertEqual(h.done()['reason'],'restart-before-root')
        self.assertIs(h.done()['abandonedBeforeRoot'],True)
        self.assertEqual(h.root.calls,[]);self.assertEqual(h.posts(),[]);self.assertEqual(h.api.calls,before)
        self.assertEqual(h.claim()['generation'],1)
    def test_admission_refuses_non_claims_even_when_cached(self):
        for mode in ('drain-only','disabled','discovery'):
            for cached in (None,True):
                with self.subTest(mode=mode,cached=cached):
                    h=Harness(self);h.policy.update(mode=mode,release=None)
                    h.controller.admitted=cached
                    before=list(h.api.calls)
                    with self.assertRaisesRegex(q.Refused,'requires claims mode'):h.controller.admission()
                    self.assertEqual(h.root.calls,[]);self.assertEqual(h.api.calls,before)
    def test_root_pre_listener_endings_retry_only_after_accepted_release(self):
        for reason in ('heartbeat-lost','prepare-lost','boot','deadline'):
            with self.subTest(reason=reason):
                h=Harness(self);h.registered();h.restart()
                h.root.claim.update(phase='CLEAN',drainReason=reason,outcome=reason,
                                    cleanup={'cleanupPassed':True,'receiptSha256':None})
                h.api.runners.pop(77,None);h.tick()
                self.assertIsNone(h.row());self.assertIs(h.done()['retryable'],True)
                self.assertEqual(h.done()['rootDrainReason'],reason)
                release=[r for r in h.root.requests if r['operation']=='release'][-1]
                self.assertEqual(release['disposition'],'queued-owned-clean')
                self.assertEqual(h.claim()['generation'],2)
        h=Harness(self);h.registered();h.restart()
        h.root.claim.update(phase='CLEAN',drainReason='heartbeat-lost',outcome='heartbeat-lost',
                            cleanup={'cleanupPassed':True,'receiptSha256':None})
        h.api.runners.pop(77,None);h.root.script['release']=[('refuse','worker-evidence',False)]
        h.tick();self.assertEqual(h.row()['state'],'QUARANTINED')
        with self.assertRaises(q.Refused):h.claim()
    def test_p2_guard_queued_stop_is_nonretryable_and_signalled_once(self):
        h=Harness(self);h.registered();h.restart()
        h.root.claim.update(phase='CLEAN',drainReason='p2-guard:load',outcome='p2-guard:load',
                            cleanup={'cleanupPassed':True,'receiptSha256':None})
        h.api.runners.pop(77,None);h.tick()
        self.assertIsNone(h.row());self.assertIs(h.done()['retryable'],False)
        self.assertEqual([x['reason'] for x in h.incidents()].count('queued-job-not-retried'),1)
        key=h.done()['key']
        for _ in range(3):h.controller.queued_not_retried(key,'exhausted')
        self.assertEqual([x['reason'] for x in h.incidents()].count('queued-job-not-retried'),1)
        self.assertEqual(h.ledger.db.execute("SELECT count(*) FROM incidents WHERE claim_key=? AND reason='queued-job-not-retried'",(key,)).fetchone()[0],1)
    def test_rediscovered_exhausted_queued_key_emits_one_durable_incident(self):
        h=Harness(self);claim=h.claim();item=copy.deepcopy(claim['payload'])
        h.ledger.transition(claim['key'],{'CLAIMED'},'DONE',success=False,retryable=False,githubStatus='queued')
        with patch.object(h.controller,'durable_discover',return_value=[h.run]), \
                patch.object(h.controller,'run_candidates',return_value=[item]):
            for _ in range(3):h.tick()
        self.assertEqual(h.posts(),[]);self.assertNotIn('claim',h.root.calls)
        self.assertEqual([x['reason'] for x in h.incidents()].count('queued-job-not-retried'),1)
        self.assertEqual(h.ledger.db.execute("SELECT count(*) FROM incidents WHERE claim_key=? AND reason='queued-job-not-retried'",(claim['key'],)).fetchone()[0],1)
    def test_p2_guard_overrides_retryable_local_or_root_endings(self):
        pairs=[(reason,'p2-guard:load') for reason in sorted(q.QUEUED_REASONS)]
        pairs += [('p2-guard:load',reason) for reason in sorted(q.ROOT_QUEUED_RETRY_REASONS)]
        for local_reason,root_reason in pairs:
            with self.subTest(local=local_reason,root=root_reason):
                h=Harness(self);h.registered();h.restart()
                h.ledger.update(h.row()['key'],lambda state,p:(state,{'reason':local_reason}))
                h.root.claim.update(phase='CLEAN',drainReason=root_reason,outcome=root_reason,
                                    cleanup={'cleanupPassed':True,'receiptSha256':None})
                h.api.runners.pop(77,None);h.tick()
                self.assertIsNone(h.row());self.assertIs(h.done()['retryable'],False)
                self.assertEqual([x['reason'] for x in h.incidents()].count('queued-job-not-retried'),1)
                with self.assertRaises(q.Refused):h.claim()
    def test_root_queued_recovery_stops_after_two_retry_generations(self):
        h=Harness(self)
        for generation in (1,2,3):
            claim=h.claim();self.assertEqual(claim['generation'],generation)
            h.controller.register(claim,admitted=True);h.restart()
            h.root.claim.update(phase='CLEAN',drainReason='heartbeat-lost',outcome='heartbeat-lost',
                                cleanup={'cleanupPassed':True,'receiptSha256':None})
            h.api.runners.pop(77,None);h.tick()
            self.assertIsNone(h.row());self.assertIs(h.done()['retryable'],generation<3)
        with self.assertRaises(q.Refused):h.claim()
        self.assertEqual([x['reason'] for x in h.incidents()].count('queued-job-not-retried'),1)
    def test_restarted_running_claim_ignores_aged_idle_and_github_cancel(self):
        for event in ('aged-idle','github-cancelled'):
            with self.subTest(event=event):
                h=Harness(self);h.running();h.restart();before=len(h.root.requests)
                if event=='aged-idle':
                    h.job.update(status='queued',runner_id=None,runner_name=None)
                    h.ledger.transition(h.row()['key'],{'RUNNING'},'RUNNING',listenerStartedAt=ago(3600))
                else:h.job.update(status='completed',conclusion='cancelled',completed_at=ago(1))
                h.tick();age_anomalies(h);h.tick();h.tick()
                self.assertEqual(h.cancels(),[])
                self.assertEqual(h.root.claim['phase'],'RUNNING')
                self.assertNotIn('renew',[r['operation'] for r in h.root.requests[before:]])
    def test_accepted_mutation_under_foreign_epoch_is_unknown_and_keeps_intent(self):
        h=Harness(self);claim=h.claim();transport=h.root.transport
        def wrong_epoch(argv,body,timeout,heartbeat=None):
            result=transport(argv,body,timeout,heartbeat)
            reply=json.loads(result.stdout)
            if reply.get('accepted') is True and reply['operation']=='claim':
                reply['state']['rootEpoch']+=1
            return subprocess.CompletedProcess(argv,result.returncode,json.dumps(reply).encode(),result.stderr)
        with patch.object(q,'run_io',side_effect=wrong_epoch):
            with self.assertRaises(q.UnknownWrite):h.controller.register(claim,admitted=True)
        row=h.row();self.assertEqual(row['state'],'CLAIMED')
        self.assertIn('claim',row['payload']['pendingRoot']);self.assertIsNot(row['payload'].get('rootClaimed'),True)
        self.assertEqual(h.posts(),[])
        self.assertEqual(h.root.claim['phase'],'CLAIMED')  # remote applied, acknowledgment cannot advance ledger
        h.tick();self.assertEqual(h.root.calls.count('claim'),1)  # recover only through exact journal lookup
        self.assertNotIn('claim',h.row()['payload'].get('pendingRoot',{}))
    def test_cr06_retried_pre_root_claim_rechecks_release_freshness(self):
        h=Harness(self);h.claim()
        with patch.object(q,'release_fresh',side_effect=q.Refused('runner release blocked or stale')):
            h.tick();h.tick()
        self.assertNotIn('claim',h.root.calls);self.assertEqual(h.row()['state'],'CLAIMED')
        with patch.object(q,'release_fresh',return_value={}):h.tick()
        self.assertEqual(h.root.calls.count('claim'),1);self.assertEqual(h.row()['state'],'REGISTERED')
    def test_cr06_stale_release_blocks_new_claims_but_not_cleanup(self):
        h=Harness(self);h.running()
        with patch.object(q,'release_fresh',side_effect=q.Refused('runner release blocked or stale')):
            h.root.finish_workload();h.job.update(status='completed',conclusion='success',completed_at=ago(1))
            h.tick();self.assertIsNone(h.row());self.assertIs(h.done()['success'],True)
            with self.assertRaises(q.BudgetPause):h.controller.admission()
        with patch.object(q,'release_fresh',return_value={}):
            h.controller.admitted=None;self.assertTrue(h.controller.admission())
    def test_cr09_idle_from_run_ack_recovered_from_journal_then_timeout(self):
        h=Harness(self);h.registered();h.tick()
        h.root.script['run']=['lose-after']
        h.tick();self.assertIn('run',h.row()['payload']['pendingRoot'])
        h.tick()  # lookup returns the journalled run ack; idle starts at root time, not now
        p=h.row()['payload'];self.assertNotIn('run',p.get('pendingRoot',{}))
        self.assertEqual(p['listenerStartedAt'],p['rootAcks']['run']['rootUtc'])
        self.assertEqual(h.root.calls.count('run'),1)
        h.tick();self.assertEqual(h.cancels(),[])
        h.ledger.transition(h.row()['key'],{h.row()['state']},h.row()['state'],listenerStartedAt=ago(200))
        h.tick();self.assertEqual(h.cancels(),[])  # first idle read only arms the confirmation
        age_anomalies(h);h.tick();self.assertEqual(h.cancels(),['timeout'])
    def test_cr09_own_runner_busy_while_job_queued_is_bounded_wrong_assignment(self):
        h=Harness(self);h.registered();h.tick();h.tick()
        h.api.runners[77]['busy']=True
        h.ledger.transition(h.row()['key'],{h.row()['state']},h.row()['state'],listenerStartedAt=ago(200))
        h.tick();h.tick();self.assertEqual(h.cancels(),[])  # busy+queued can be GitHub's own assignment lag
        age_anomalies(h);h.tick();self.assertEqual(h.cancels(),['wrong-assignment'])
        self.assertIsNone(h.root.quarantine);self.assertEqual(h.row()['state'],'DRAINING')
        h.root.clean();h.api.runners[77]['busy']=False
        h.tick();self.assertIsNone(h.row());done=h.done()
        self.assertIs(done['retryable'],True);self.assertEqual(done['wrongAssignments'],1)
        # A second misassignment of the same key stops retrying and raises an incident.
        h.claim();h.controller.register(h.row(),admitted=True);h.tick();h.tick()
        h.api.runners[77]['busy']=True
        h.ledger.transition(h.row()['key'],{h.row()['state']},h.row()['state'],listenerStartedAt=ago(200))
        h.tick();age_anomalies(h);h.tick();h.root.clean();h.api.runners[77]['busy']=False;h.tick()
        done=h.done();self.assertIs(done['retryable'],False);self.assertEqual(done['wrongAssignments'],2)
        self.assertIn('wrong-assignment-limit',[x['reason'] for x in h.incidents()])
        with self.assertRaises(q.Refused):h.claim()
    def test_cr10_keepalive_failure_never_kills_the_writer(self):
        with tempfile.TemporaryDirectory() as temp:
            marker=Path(temp)/'written'
            program='import time,pathlib;time.sleep(0.6);pathlib.Path('+repr(str(marker))+').write_text("done");print("ok")'
            beats=[]
            def failing():beats.append(1);raise KeyError('renew exploded')
            with patch.object(q,'KEEPALIVE_SECONDS',0.1):
                result=q.run_io([sys.executable,'-c',program],None,10,failing)
            self.assertEqual(result.returncode,0);self.assertEqual(marker.read_text(),'done');self.assertGreater(len(beats),1)
    def test_cr11_root_intent_without_result_is_never_replayed_or_raced(self):
        h=Harness(self);h.running()
        h.job.update(status='completed',conclusion='cancelled',completed_at=ago(1))
        h.root.script['cancel']=['pending']
        h.tick();self.assertIn('cancel',h.row()['payload']['pendingRoot'])
        for _ in range(3):h.tick()
        self.assertEqual(h.root.calls.count('cancel'),1)
        self.assertEqual([r for r in h.root.requests if r['operation'] not in ('status',)][-1]['operation'],'cancel')
        self.assertNotEqual(h.row()['state'],'QUARANTINED')
    def test_cr11_slow_pending_prepare_keeps_the_lease_without_replaying(self):
        h=Harness(self);h.registered();h.root.script['prepare']=['pending']
        h.tick();self.assertIn('prepare',h.row()['payload']['pendingRoot'])
        renews=h.root.calls.count('renew');h.controller.last_renew=0
        h.tick()
        self.assertEqual(h.root.calls.count('prepare'),1);self.assertGreater(h.root.calls.count('renew'),renews)
        self.assertEqual(h.cancels(),[])
    def test_cr11_journalled_result_resolves_without_replay_and_unjournalled_replays_identical_bytes(self):
        h=Harness(self);h.running()
        h.job.update(status='completed',conclusion='cancelled',completed_at=ago(1))
        h.root.script['cancel']=['lose-after']
        h.tick();h.tick()
        self.assertEqual(h.root.calls.count('cancel'),1);self.assertNotIn('cancel',h.row()['payload'].get('pendingRoot',{}))
        g=Harness(self);g.running()
        g.job.update(status='completed',conclusion='cancelled',completed_at=ago(1))
        g.root.script['cancel']=['lose-before']
        g.tick();g.tick()
        cancels=[r for r in g.root.requests if r['operation']=='cancel']
        self.assertEqual(len(cancels),2);self.assertEqual(q.canonical(cancels[0]),q.canonical(cancels[1]))
        self.assertEqual(g.root.claim['phase'],'DRAINING')
    def test_uncorrelated_journal_result_quarantines_instead_of_being_trusted(self):
        h=Harness(self);h.running()
        h.job.update(status='completed',conclusion='cancelled',completed_at=ago(1))
        h.root.script['cancel']=['lose-after']
        h.tick();op=h.row()['payload']['pendingRoot']['cancel']['request']['opId']
        h.root.journal[op]=dict(h.root.journal[op],requestSha256='0'*64)
        h.tick()
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.row()['payload']['reason'],'root-journal-mismatch')
        self.assertIn('cancel',h.row()['payload']['pendingRoot'])
    def test_cr12_renew_and_malformed_monitor_input_do_not_quarantine(self):
        h=Harness(self);h.running()
        h.root.script['renew']=['lose-before','lose-before']
        h.tick();h.tick()
        self.assertEqual(h.row()['state'],'RUNNING');self.assertIn('renewFailedAt',h.row()['payload'])
        with patch.object(q.Controller,'observe_running',side_effect=KeyError('odd')):h.tick()
        self.assertEqual(h.row()['state'],'RUNNING')
        self.assertIn('monitor-internal-error',[x['reason'] for x in h.incidents()])
    def test_cr14_jit_erased_from_ledger_pages_wal_and_private_file(self):
        h=Harness(self);h.registered()
        jit_path=Path(h.row()['payload']['jitPrivatePath']);self.assertTrue(jit_path.exists())
        h.tick();self.assertEqual(h.root.claim['phase'],'PREPARED')
        self.assertFalse(jit_path.exists());self.assertIs(h.row()['payload']['jitErased'],True)
        secrets=[JIT.encode(),base64.b64encode(JIT.encode()),base64.b64encode(JIT.encode())[:40]]
        for name in os.listdir(h.dir):
            body=(h.dir/name).read_bytes()
            for secret in secrets:self.assertNotIn(secret,body,name)
        self.assertNotIn(JIT,h.out.getvalue())
    def test_assignment_lag_resolves_without_cancel(self):
        # Runner busy while the job still reads queued, then the job reads in_progress on our runner.
        h=Harness(self);h.registered();h.tick();h.tick()
        h.api.runners[77]['busy']=True
        h.ledger.transition(h.row()['key'],{h.row()['state']},h.row()['state'],listenerStartedAt=ago(200))
        h.tick();self.assertIn('own-runner-busy-while-queued',h.row()['payload']['anomalies'])
        h.job.update(status='in_progress',runner_id=77,runner_name=h.row()['payload']['runnerName'])
        h.tick();self.assertEqual(h.row()['state'],'RUNNING');self.assertEqual(h.row()['payload']['anomalies'],{})
        age_anomalies(h);h.tick();self.assertEqual(h.cancels(),[])
    def test_cr15_job_taken_by_unknown_runner_quarantines_owner_unknown(self):
        h=Harness(self);h.registered();h.tick();h.tick()
        h.job.update(status='in_progress',runner_id=999,runner_name='somebody-else')
        h.tick();h.tick()
        self.assertEqual(h.cancels(),[]);self.assertNotEqual(h.row()['state'],'QUARANTINED')  # one race read is not proof
        age_anomalies(h);h.tick()
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.row()['payload']['reason'],'owner-unknown')
        self.assertEqual(h.cancels(),['wrong-assignment']);self.assertIsNotNone(h.root.quarantine)
        for _ in range(3):h.tick()
        self.assertEqual(h.row()['state'],'QUARANTINED')
    def test_cr16_late_registration_needs_name_labels_and_proven_group(self):
        for case in ['groupMismatch','groupAbsent','membership','busy']:
            with self.subTest(case=case):
                h=Harness(self);h.claim();h.api.post='unknown'
                h.controller.register(h.row(),admitted=True)
                self.assertEqual(h.row()['state'],'QUARANTINED')
                late={'id':55,'name':h.row()['payload']['runnerName'],'busy':False,'runner_group_id':1,
                      'labels':[{'name':x,'type':'custom'} for x in h.row()['payload']['labels']]}
                if case=='groupMismatch':late['runner_group_id']=2
                if case in ('groupAbsent','membership'):late.pop('runner_group_id')
                if case=='membership':
                    h.policy['runnerGroupMembership']={'endpoint':'orgs/o/actions/runner-groups/1/runners'}
                    h.api.members=[{'id':55,'name':late['name']}]
                if case=='busy':late['busy']=True
                h.api.runners[55]=late
                h.tick();h.tick()
                removed=h.row()['payload'].get('lateRegistrationRemoved')
                if case=='membership':
                    self.assertEqual(removed['runnerId'],55);self.assertNotIn(55,h.api.runners)
                else:
                    self.assertIsNone(removed);self.assertIn(55,h.api.runners)
                self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(len(h.posts()),1)
    def test_cr17_release_ack_lost_is_resolved_from_journal_atomically(self):
        h=Harness(self);h.running();h.root.finish_workload()
        h.job.update(status='completed',conclusion='success',completed_at=ago(1))
        h.root.script['release']=['lose-after']
        h.tick();self.assertEqual(h.row()['state'],'CLEAN');self.assertIn('release',h.row()['payload']['pendingRoot'])
        self.assertIsNone(h.root.claim)
        h.restart();h.tick()
        self.assertIsNone(h.row());self.assertIs(h.done()['success'],True)
        self.assertEqual(h.root.calls.count('release'),1)
        states=[r[0] for r in h.ledger.db.execute("SELECT state FROM events ORDER BY id DESC LIMIT 1")]
        self.assertEqual(states,['DONE'])
    def test_post_unknown_never_reposts_and_negative_lookups_never_release(self):
        h=Harness(self);h.claim();h.api.post='unknown'
        h.controller.register(h.row(),admitted=True)
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.cancels(),['jit-post-unknown'])
        self.assertIsNotNone(h.root.quarantine)
        h.restart()
        for _ in range(4):h.tick()
        self.assertEqual(len(h.posts()),1);self.assertEqual(h.row()['state'],'QUARANTINED')
        with self.assertRaises(q.Refused):h.ledger.claim({'key':'other'})
    def test_refused_cancel_never_rewrites_why_a_post_is_unknown(self):
        h=Harness(self);h.claim();h.api.post='unknown';h.root.script['cancel']=[('refuse','claim-missing',False)]
        h.controller.register(h.row(),admitted=True)
        p=h.row()['payload']
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(p['reason'],'jit-post-unknown')
        self.assertEqual(p['rootRefusal'],'claim-missing');self.assertIs(p['cancelNeeded'],False)
        h.tick();self.assertEqual(h.row()['payload']['reason'],'jit-post-unknown')
    def test_cr02_pre_listener_unobservable_is_not_superseded_and_is_bounded(self):
        for failure in [q.Unobservable('API object not found'),q.Refused('API rejected request'),KeyError('repository')]:
            with self.subTest(failure=type(failure).__name__):
                self.pre_listener_failure(failure)
    def pre_listener_failure(self,failure):
        h=Harness(self);h.registered()
        h.api.failures['actions/runs/']=failure
        for _ in range(3):h.tick()
        self.assertEqual(h.cancels(),[]);self.assertEqual(h.row()['state'],'REGISTERED')
        self.assertNotIn('prepare',h.root.calls)
        h.ledger.transition(h.row()['key'],{'REGISTERED'},'REGISTERED',firstUnobservedAt=ago(120))
        h.tick();self.assertEqual(h.cancels(),['controller-abort'])
        self.assertEqual(h.row()['payload']['reason'],'controller-abort')
    def test_cr08_no_registration_without_a_renewed_lease(self):
        h=Harness(self);h.claim();h.root.script['renew']=[('refuse','lease-expired',False)]
        with self.assertRaises(q.BudgetPause):h.controller.register(h.row(),admitted=True)
        self.assertEqual(h.posts(),[]);self.assertIs(h.row()['payload']['postStarted'],False)
    def test_declined_or_unsent_post_is_definitive_not_quarantine(self):
        h=Harness(self);h.claim();h.api.post='notsent'
        with self.assertRaises(q.BudgetPause):h.controller.register(h.row(),admitted=True)
        self.assertEqual(h.row()['state'],'REGISTERING');self.assertIs(h.row()['payload']['postStarted'],False)
        h.api.post='declined';h.tick()
        self.assertEqual(h.row()['state'],'DRAINING');self.assertEqual(h.cancels(),['controller-abort'])
        self.assertIsNone(h.root.quarantine)
    def test_audited_release_binds_exact_facts_and_never_clears_unknowns(self):
        h=Harness(self);h.claim();h.api.post='unknown'
        h.controller.register(h.row(),admitted=True)
        with tempfile.TemporaryDirectory() as temp:
            audit_path=Path(temp)/'audit.json'
            def plain(path,expected=None,owner=0,limit=0):
                body=Path(path).read_bytes()
                if expected is not None and hashlib.sha256(body).hexdigest()!=expected:raise q.Refused('protected bytes differ')
                return body
            def audit(**edit):
                row=h.row();p=row['payload']
                event=h.ledger.db.execute("SELECT max(id) FROM events WHERE claim_key=? AND state='QUARANTINED'",(row['key'],)).fetchone()[0]
                value={'schemaVersion':1,'purpose':q.AUDIT_PURPOSE,'claimKey':row['key'],'reason':p['reason'],
                       'runnerName':p['runnerName'],'quarantineEventId':event,
                       'ledgerPayloadSha256':hashlib.sha256(q.canonical(p)).hexdigest(),
                       'rootRelease':{'opId':'9'*32},'reviewer':'Claude Code','approvedUtc':q.timestamp()}
                value.update(edit);audit_path.write_text(json.dumps(value))
                return hashlib.sha256(audit_path.read_bytes()).hexdigest()
            with patch.object(q,'protected_file',plain):
                with self.assertRaisesRegex(q.Refused,'removed late owned registration'):
                    h.controller.audited_release(audit_path,audit())
                late={'id':55,'name':h.row()['payload']['runnerName'],'busy':False,'runner_group_id':1,
                      'labels':[{'name':x,'type':'custom'} for x in h.row()['payload']['labels']]}
                h.api.runners[55]=late;h.tick()
                self.assertIn('lateRegistrationRemoved',h.row()['payload'])
                def boolean():
                    audit_path.write_text(json.dumps({'passed':True}));return hashlib.sha256(audit_path.read_bytes()).hexdigest()
                for bad in [None,{'ledgerPayloadSha256':'0'*64},{'reason':'operator'},{'quarantineEventId':1},{'rootRelease':None}]:
                    with self.subTest(bad=bad),self.assertRaises(q.Refused):
                        h.controller.audited_release(audit_path,boolean() if bad is None else audit(**bad))
                with self.assertRaisesRegex(q.Refused,'root not reconciled clean'):
                    h.controller.audited_release(audit_path,audit())
                # Root operator archives this exact claim and clears its quarantine (epoch+1).
                claim=copy.deepcopy(h.root.claim);quarantine=copy.deepcopy(h.root.quarantine)
                h.root.quarantine=None;h.root.epoch+=1;h.root.claim=None
                detail={'opId':'9'*32,'auditSha256':'a'*64,'bindingSha256':'b'*64,'rootEpoch':h.root.epoch,
                        'clearedQuarantine':quarantine,'archivedClaim':{
                            'key':claim['key'],'task':claim['task'],'claimGeneration':claim['claimGeneration'],
                            'runnerName':claim['runnerName'],'runnerId':claim['runnerId'],
                            'disposition':'audited','success':False,'retryable':False}}
                stored={'schemaVersion':1,'operation':'reconcile','opId':'9'*32,'requestSha256':'0'*64,
                        'accepted':True,'refusal':None,'state':h.root.state(),'result':{'auditedRelease':detail}}
                h.root.journal['9'*32]=stored
                for change in ('missing','foreign-key','generation','task','name','success','retry','quarantine','digest'):
                    broken=copy.deepcopy(detail)
                    if change=='missing':broken=None
                    if change=='foreign-key':broken['archivedClaim']['key']['jobId']+=1
                    if change=='generation':broken['archivedClaim']['claimGeneration']+=1
                    if change=='task':broken['archivedClaim']['task']='some-other-task'
                    if change=='name':broken['archivedClaim']['runnerName']='somebody-else'
                    if change=='success':broken['archivedClaim']['success']=True
                    if change=='retry':broken['archivedClaim']['retryable']=True
                    if change=='quarantine':broken['clearedQuarantine']=None
                    if change=='digest':broken['bindingSha256']='not-a-digest'
                    stored['result']['auditedRelease']=broken
                    with self.subTest(change=change),self.assertRaises(q.Refused):
                        h.controller.audited_release(audit_path,audit())
                    self.assertEqual(h.row()['state'],'QUARANTINED')
                stored['result']['auditedRelease']=detail
                self.assertEqual(h.controller.audited_release(audit_path,audit())['reason'],'quarantine-audited-release')
                self.assertIsNone(h.row());self.assertIs(h.done()['success'],False)
                self.assertEqual(h.ledger.meta('observedRoot')['epoch'],2)
    def test_audit_never_clears_a_pending_root_write(self):
        h=Harness(self);h.claim();h.api.post='unknown';h.root.script['cancel']=['pending']
        h.controller.register(h.row(),admitted=True)
        self.assertIn('cancel',h.row()['payload']['pendingRoot'])
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'audit.json';path.write_text('{}')
            with patch.object(q,'protected_file',lambda p,e=None,owner=0,limit=0:Path(p).read_bytes()):
                p=h.row()['payload']
                event=h.ledger.db.execute("SELECT max(id) FROM events WHERE state='QUARANTINED'").fetchone()[0]
                path.write_text(json.dumps({'schemaVersion':1,'purpose':q.AUDIT_PURPOSE,'claimKey':h.row()['key'],'reason':p['reason'],
                    'runnerName':p['runnerName'],'quarantineEventId':event,'ledgerPayloadSha256':hashlib.sha256(q.canonical(p)).hexdigest(),
                    'rootRelease':None,'reviewer':'x','approvedUtc':q.timestamp()}))
                with self.assertRaisesRegex(q.Refused,'pending'):
                    h.controller.audited_release(path,hashlib.sha256(path.read_bytes()).hexdigest())
    def test_root_epoch_refresh_only_from_reconciled_clean_pinned_status(self):
        breaks={'watchdog':lambda r:setattr(r,'watchdog',False),'inventory':lambda r:setattr(r,'inventory',False),
                'unreconciled':lambda r:setattr(r,'reconciled',False),'identity':lambda r:r.identity.update(instanceId='13'),
                'bundle':lambda r:setattr(r,'bundle','0'*64),'quarantine':lambda r:setattr(r,'quarantine',{'reason':'x'}),
                'rollback':lambda r:setattr(r,'epoch',0),'claimNotClean':lambda r:r.claim.update(phase='DRAINING')}
        for name,edit in list(breaks.items())+[('clean',None)]:
            with self.subTest(case=name):
                h=Harness(self);h.running()
                # Staging rebooted mid-run: root reconciled, marked it boot-interrupted and cleaned it.
                h.root.boot='87654321-4321-4321-4321-cba987654321';h.root.epoch=2
                h.root.clean();h.root.claim['drainReason']='boot';h.root.claim['outcome']='boot-interrupted'
                h.root.claim['evidenceIncomplete']=True
                if edit:edit(h.root)
                h.job.update(status='completed',conclusion='failure',completed_at=ago(1))
                h.tick()
                observed=h.ledger.meta('observedRoot')
                if edit:
                    self.assertIsNone(observed);self.assertIsNotNone(h.row())
                    self.assertNotIn('release',[r['operation'] for r in h.root.requests])
                else:
                    self.assertEqual(observed['epoch'],2)
                    self.assertIsNone(h.row());self.assertIs(h.done()['success'],False)
                    release=[r for r in h.root.requests if r['operation']=='release'][0]
                    self.assertEqual((release['bootId'],release['rootEpoch']),(h.root.boot,2))
    def test_external_sigkill_during_post_restart_quarantines_without_repost(self):
        with tempfile.TemporaryDirectory() as temp:
            base=Path(temp);directory=base/'ledger';marker=base/'gh-count'
            fake=base/'gh'
            fake.write_text('#!'+sys.executable+'\nimport pathlib,time\np=pathlib.Path('+repr(str(marker))+')\n'
                            'n=int(p.read_text()) if p.exists() else 0\np.write_text(str(n+1))\ntime.sleep(60)\n')
            fake.chmod(0o700)
            child_code=('import importlib.util,sys\n'
                        's=importlib.util.spec_from_file_location("t",sys.argv[1]);t=importlib.util.module_from_spec(s);s.loader.exec_module(t)\n'
                        'q=t.q;p,r,j,pr,f,k,api=t.fixture();p["mode"]="claims"\n'
                        'l=q.Ledger(sys.argv[2]);row=l.claim(q.candidate(api,p,r,j,f,k))\n'
                        'row=l.transition(row["key"],{"CLAIMED"},"REGISTERING",rootClaimed=True,postStarted=False,'
                        'runnerName="jcv-staging-101-2-202-1",task="ci-101-2-202-1",registrationIntentAt=q.timestamp())\n'
                        'class C(q.Controller):\n    def fresh(self,claim):return None,{"status":"queued"}\n'
                        '    def heartbeat(self,key):return {"accepted":True}\n'
                        'C(p,l,q.Github(l,p["repository"],sys.argv[3]),None).post_registration(row)\n')
            child=subprocess.Popen([sys.executable,'-B','-c',child_code,str(Path(__file__).resolve()),str(directory),str(fake)],
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,start_new_session=True)
            try:
                deadline=time.monotonic()+20
                while not marker.exists() and time.monotonic()<deadline:time.sleep(0.05)
                self.assertTrue(marker.exists(),'POST never started')
            finally:
                os.killpg(child.pid,signal.SIGKILL);child.wait()
            h=Harness(self,directory)
            p=h.row()['payload'];self.assertIs(p['postStarted'],True)
            h.root.claim={'key':q.claim_key(p),'keyDigest':'d'*64,'task':p['task'],'runnerName':p['runnerName'],'phase':'CLAIMED',
                          'claimGeneration':1,'controllerGeneration':p['controllerGeneration'],'seq':1,'outcome':None,
                          'evidenceIncomplete':False,'drainReason':None,'terminal':None,'cleanup':None,'observerUnit':None,
                          'runnerId':None,'workerObserved':None,'workerEvidence':'never-listener',
                          'leaseRemainingSeconds':60,'runRemainingSeconds':None}
            h.ledger.transition(h.row()['key'],{'REGISTERING'},'REGISTERING',rootSeq=1)
            for _ in range(3):h.tick()
            self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.row()['payload']['reason'],'jit-post-unknown')
            self.assertEqual(marker.read_text(),'1');self.assertEqual(h.posts(),[])
            self.assertEqual(h.cancels(),['jit-post-unknown'])
    def test_another_controller_generation_at_root_quarantines(self):
        h=Harness(self);h.registered();h.root.highest=999  # a newer controller already wrote at root
        h.tick()
        self.assertEqual(h.row()['state'],'QUARANTINED');self.assertEqual(h.row()['payload']['reason'],'controller-generation-stale')
        with tempfile.TemporaryDirectory() as temp:
            path=Path(temp)/'a.json';path.write_text('{}')
            with patch.object(q,'protected_file',lambda p,e=None,owner=0,limit=0:Path(p).read_bytes()),self.assertRaises(q.Refused):
                h.controller.audited_release(path,hashlib.sha256(b'{}').hexdigest())
    def test_orphan_private_jit_is_swept_each_tick(self):
        h=Harness(self);h.running()
        orphan=h.dir/'jit-99';orphan.write_text(JIT);orphan.chmod(0o600)
        h.tick();self.assertFalse(orphan.exists());self.assertEqual(h.row()['state'],'RUNNING')
    def test_incidents_are_structural_and_secret_free(self):
        record=q.Controller({},None,None,None).incident('x',None,secret=JIT,code='slot-busy',count=3,flags=['a','b'])
        self.assertEqual(record['detail'],{'secret':'<str>','code':'slot-busy','count':3,'flags':['a','b']})


class RealGateway:
    """The root worker's own disposable root and the real gateway handle(), behind the real Remote parser.

    Root's fixture patches (euid 0, fake systemd, fixture layout) are active only inside one
    gateway call, so the poller's own ledger checks still run as this user. The request bytes
    are written exactly as queue-root-request.py writes them (canonical JSON + newline).
    """
    def __init__(self, test):
        if os.geteuid()==0:test.skipTest('fixture never runs as root')
        test.addCleanup(os.umask,os.umask(0o022))  # root's tree must not be group-writable
        loader=importlib.util.spec_from_file_location('root_gateway_fixture',ROOT_DIR/'staging-ci-reconcile.test.py')
        self.rt=importlib.util.module_from_spec(loader);loader.loader.exec_module(self.rt)
        guard=patch.multiple(self.rt.cleanup_tests,TASK=self.rt.cleanup_tests.TASK,UNIT=self.rt.cleanup_tests.UNIT)
        guard.start();test.addCleanup(guard.stop)
        temp=tempfile.TemporaryDirectory();test.addCleanup(temp.cleanup)
        self.root=self.rt.Root(temp.name);self.calls=[];self.lose=set()
    def handle(self,request):
        from contextlib import ExitStack
        with ExitStack() as stack:
            for patcher in self.root.patches():stack.enter_context(patcher)
            inbox=self.root.layout.private/'inbox';inbox.mkdir(mode=0o700,exist_ok=True);inbox.chmod(0o700)
            directory=inbox/request['opId'];directory.mkdir(mode=0o700,exist_ok=True)
            raw=q.canonical(request);path=directory/'request.json'
            if path.exists():path.unlink()
            path.write_bytes(raw);path.chmod(0o600)
            answer,actions=self.rt.recon.handle(request['operation'],str(path),hashlib.sha256(raw).hexdigest())
            if actions:answer=dict(answer,postActions=self.rt.recon.run_actions(actions))
        return json.loads(json.dumps(answer,sort_keys=True))
    def transport(self,argv,body,timeout,heartbeat=None):
        request=json.loads(body)['request'];op=request['operation'];self.calls.append(op)
        answer=self.handle(request)
        if op in self.lose:self.lose.discard(op);raise subprocess.TimeoutExpired(argv,timeout)
        return subprocess.CompletedProcess(argv,0 if answer['accepted'] else 2,json.dumps(answer).encode(),b'')


@unittest.skipIf(os.geteuid()==0,'fixture tests never run as root')
class RealGatewayLifecycle(unittest.TestCase):
    """Poller against the real root state machine for status/claim/renew/cancel/release (no prepare/run)."""
    def setUp(self):
        self.gw=RealGateway(self);key=self.gw.rt.KEY;root=self.gw.root
        self.h=Harness(self)
        policy,run,job,flow,kind=self.h.policy,self.h.run,self.h.job,self.h.flow,self.h.kind
        run.update(id=key['runId'],run_attempt=key['runAttempt'])
        unique='jcv-ci-{}-{}-verify-local'.format(key['runId'],key['runAttempt'])
        job.update(id=key['jobId'],run_id=key['runId'],labels=['jcv-staging-ci',unique],
                   check_run_url='https://api.github.com/repos/'+policy['repository']+'/check-runs/'+str(key['checkRunId']))
        identity=self.gw.rt.IDENTITY
        policy['remote']=dict(policy['remote'],project=identity['projectId'],instanceId=identity['instanceId'],
                              name=identity['instanceName'],bundleSha256=root.bundle.name,bootId=root.boot(),
                              epoch=root.state()['rootEpoch'],rootReceipt=root.policy['rootReceipt'],
                              fullReceipt=root.policy['fullReceipt'])
        policy['resourceProof']=root.policy['resourceProof']
        q.remote_identity(policy)  # the real 19-digit instance id must be a valid pin
        swap=patch.object(q,'run_io',self.gw.transport);swap.start();self.addCleanup(swap.stop)
        self.h.api.post='declined'  # no JIT: claim -> definitive decline -> cancel -> queued release
    def claim(self):
        claim=self.h.ledger.claim(q.candidate(self.h.api,self.h.policy,self.h.run,self.h.job,self.h.flow,self.h.kind))
        self.h.controller.register(claim,admitted=True)
        return self.h.row()
    def test_declined_registration_cancels_and_releases_queued_through_real_root(self):
        row=self.claim()
        self.assertEqual(row['state'],'DRAINING');self.assertEqual(self.gw.root.state()['claim']['phase'],'CLEAN')
        self.assertEqual(self.gw.root.state()['claim']['drainReason'],'cancel:controller-abort')
        self.h.tick()
        self.assertIsNone(self.h.row());done=self.h.done()
        self.assertIs(done['retryable'],True);self.assertIs(done['success'],False)
        self.assertIsNone(self.gw.root.state()['claim'])
        history=json.loads(next(self.gw.root.layout.keys.glob('*.json')).read_text())
        self.assertEqual(history[0]['disposition'],'queued-owned-clean');self.assertEqual(history[0]['workerEvidence'],'never-listener')
        self.assertEqual(history[0]['github'],{'status':'queued','conclusion':None,'completedUtc':None})
        self.assertEqual(self.gw.calls[:3],['claim','renew','cancel'])
        # The real root accepts the next generation only after that release.
        self.h.api.post='declined';row=self.claim()
        self.assertEqual(row['generation'],2);self.assertEqual(self.gw.root.state()['claim']['claimGeneration'],2)
    def test_lost_acknowledgments_resolve_from_the_real_journal_without_replay(self):
        self.gw.lose={'claim'}
        claim=self.h.ledger.claim(q.candidate(self.h.api,self.h.policy,self.h.run,self.h.job,self.h.flow,self.h.kind))
        with self.assertRaises(q.UnknownWrite):self.h.controller.register(claim,admitted=True)
        self.assertIn('claim',self.h.row()['payload']['pendingRoot'])
        self.gw.lose={'cancel','release'}
        for _ in range(8):
            if self.h.tick() is None:break
        self.assertIsNone(self.h.row());self.assertIs(self.h.done()['retryable'],True)
        for op in ('claim','cancel','release'):self.assertEqual(self.gw.calls.count(op),1,op)
        self.assertIsNone(self.gw.root.state()['claim'])
    def test_real_retryable_refusal_keeps_the_claim_and_definitive_one_abandons(self):
        self.gw.root.write_watchdog(ready=False)
        claim=self.h.ledger.claim(q.candidate(self.h.api,self.h.policy,self.h.run,self.h.job,self.h.flow,self.h.kind))
        with self.assertRaises(q.RootRefused) as raised:self.h.controller.register(claim,admitted=True)
        self.assertEqual(raised.exception.code,'watchdog-not-ready');self.assertTrue(raised.exception.retryable)
        self.assertEqual(self.h.row()['state'],'CLAIMED')
        self.gw.root.write_watchdog();self.gw.root.write_policy(enabled=False)
        with self.assertRaises(q.RootRefused) as raised:self.h.controller.register(self.h.row(),admitted=True)
        self.assertEqual(raised.exception.code,'disabled');self.assertIsNone(self.h.row())
        self.assertIs(self.h.done()['abandonedBeforeRoot'],True);self.assertEqual(self.h.ledger.meta('admissionHold')['code'],'disabled')
    def test_real_journal_intent_without_result_is_never_replayed(self):
        real=self.gw.rt.recon.finish_journal
        def die(layout,answer):
            if answer['operation']=='cancel':raise OSError('killed before the result')
            return real(layout,answer)
        claim=self.h.ledger.claim(q.candidate(self.h.api,self.h.policy,self.h.run,self.h.job,self.h.flow,self.h.kind))
        original=self.gw.transport
        def transport(argv,body,timeout,heartbeat=None):
            try:return original(argv,body,timeout,heartbeat)
            except OSError:
                return subprocess.CompletedProcess(argv,3,json.dumps({'schemaVersion':1,'accepted':False,'refusal':{'code':'internal'}}).encode(),b'')
        with patch.object(q,'run_io',transport),patch.object(self.gw.rt.recon,'finish_journal',die):
            with self.assertRaises(q.UnknownWrite):self.h.controller.register(claim,admitted=True)
            self.assertIn('cancel',self.h.row()['payload']['pendingRoot'])
            for _ in range(3):self.h.tick()
        self.assertEqual(self.gw.calls.count('cancel'),1);self.assertIn('cancel',self.h.row()['payload']['pendingRoot'])
        self.assertNotEqual(self.h.row()['state'],'QUARANTINED')


if __name__=='__main__':unittest.main()

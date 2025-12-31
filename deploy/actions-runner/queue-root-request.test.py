#!/usr/bin/env python3
"""Transport boundaries; disposable file fixtures, no root or VM operations."""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
sys.dont_write_bytecode = True
sys.path.insert(0,str(Path(__file__).resolve().parent))
SOURCE=Path(__file__).with_name('queue-root-request.py')
spec=importlib.util.spec_from_file_location('transport',SOURCE)
t=importlib.util.module_from_spec(spec);spec.loader.exec_module(t)


class Transport(unittest.TestCase):
    def packet(self):
        op='a'*32; files={'admission.json':b'{"immutable":true}\n','jit.b64':b'private-jit-no-stdout'}
        request={'operation':'prepare','opId':op}
        for name,body in files.items():
            request['admission' if name=='admission.json' else 'jit']={
                'path':str(t.INBOX/op/name),'sha256':hashlib.sha256(body).hexdigest()}
        return {'request':request,'files':{n:base64.b64encode(b).decode() for n,b in files.items()}},files
    def test_exact_root_locators_and_bytes(self):
        packet,expected=self.packet();directory,request,files=t.packet_files(packet,'prepare')
        self.assertEqual(directory,t.INBOX/('a'*32))
        self.assertEqual(files,expected)
        self.assertNotIn('encodedJitConfig',request)
    def test_wrong_operation_locator_digest_inventory_and_base64_refuse(self):
        for mode in ['operation','path','digest','extra','missing','base64','opid','field']:
            packet,_=self.packet()
            if mode=='operation':packet['request']['operation']='run'
            if mode=='path':packet['request']['jit']['path']='/tmp/untrusted'
            if mode=='digest':packet['request']['jit']['sha256']='0'*64
            if mode=='extra':packet['files']['../../secret']=packet['files']['jit.b64']
            if mode=='missing':packet['files'].pop('admission.json')
            if mode=='base64':packet['files']['jit.b64']='!invalid!'
            if mode=='opid':packet['request']['opId']='../../escape'
            if mode=='field':packet['extra']=True
            with self.subTest(mode=mode),self.assertRaises(ValueError):t.packet_files(packet,'prepare')
    def test_non_prepare_does_not_accept_any_files(self):
        packet,_=self.packet();packet['request']['operation']='run'
        with self.assertRaises(ValueError):t.packet_files(packet,'run')
    def test_duplicate_keys_nonfinite_rejected_before_schema(self):
        for body in [b'{"a":1,"a":2}',b'{"a":NaN}']:
            with self.assertRaises(ValueError):t.decode(body)
    def test_publish_fsync_mode_and_symlink_no_overwrite(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);t.publish(root,'owned',b'first')
            self.assertEqual((root/'owned').stat().st_mode&0o777,0o600)
            target=root/'other';target.write_bytes(b'preserve');(root/'linked').symlink_to(target)
            with self.assertRaises(OSError):t.publish(root,'linked',b'secret')
            self.assertEqual(target.read_bytes(),b'preserve')
            # A nonroot-owned existing request must never be overwritten or
            # treated as a root replay, even if its bytes happen to match.
            if os.geteuid()!=0:
                with self.assertRaises(ValueError):t.publish(root,'owned',b'first')
            with self.assertRaises(ValueError):t.publish(root,'owned',b'changed')
    def test_timeout_does_not_kill_gateway_and_reobservation_does_not_duplicate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); marker = root / 'complete'
            program = 'import time,pathlib,json; time.sleep(.15); pathlib.Path(' + repr(str(marker)) + ').write_text("done"); print(json.dumps({"accepted":True}))'
            argv = [sys.executable, '-B', '-c', program]
            self.assertIsNone(t.gateway_output(root, argv, timeout=.01))
            self.assertIsNone(t.gateway_output(root, [sys.executable, '-c', 'raise Exception("duplicate")'], timeout=.01))
            until = time.monotonic() + 5
            while not marker.exists() and time.monotonic() < until:
                time.sleep(.01)
            self.assertTrue(marker.exists(), 'timeout must leave the independent writer alive')
            while time.monotonic() < until:
                value = t.gateway_output(root, argv, timeout=.01)
                if value is not None: break
                time.sleep(.01)
            self.assertEqual(value, {'accepted': True})
            self.assertEqual((root / 'gateway.stderr').read_bytes(), b'')

    def test_killed_transport_leaves_gateway_writing_private_result(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); marker = root / 'complete'; ready = root / 'ready'
            writer = 'import pathlib,time,json; pathlib.Path(' + repr(str(ready)) + ').write_text("ready"); time.sleep(.2); pathlib.Path(' + repr(str(marker)) + ').write_text("done"); print(json.dumps({"accepted":True}))'
            program = 'import importlib.util,pathlib,sys; sys.path.insert(0,sys.argv[1]); s=importlib.util.spec_from_file_location("t",sys.argv[2]);t=importlib.util.module_from_spec(s);s.loader.exec_module(t);t.gateway_output(pathlib.Path(sys.argv[3]),[sys.executable,"-B","-c",sys.argv[4]])'
            observer = subprocess.Popen([sys.executable, '-B', '-c', program, str(SOURCE.parent), str(SOURCE), str(root), writer])
            try:
                until = time.monotonic() + 5
                while not ready.exists() and time.monotonic() < until:
                    time.sleep(.01)
                self.assertTrue(ready.exists(), 'gateway must start before killing observer')
                observer.kill(); observer.wait(timeout=2)
                while not marker.exists() and time.monotonic() < until:
                    time.sleep(.01)
                self.assertTrue(marker.exists(), 'observer SIGKILL must not kill gateway')
                while time.monotonic() < until:
                    value = t.gateway_output(root, [], timeout=.01)
                    if value is not None: break
                    time.sleep(.01)
                self.assertEqual(value, {'accepted': True})
            finally:
                if observer.poll() is None: observer.kill(); observer.wait()

    def lookup_fixture(self, directory):
        packet, files = self.packet()
        target, original, _ = t.packet_files(packet, 'prepare')
        original['rootEpoch'] = 1
        packet['request'] = original
        target.mkdir(mode=0o700)
        raw = json.dumps(original, sort_keys=True, separators=(',', ':')).encode() + b'\n'
        for name, body in {'packet.json': json.dumps(packet).encode(), 'request.json': raw, **files}.items():
            t.publish(target, name, body)
        request = {'operation': 'status', 'lookupOpId': original['opId']}
        stored = {'opId': original['opId'], 'operation': 'prepare', 'accepted': True,
                  'requestSha256': hashlib.sha256(raw).hexdigest()}
        reply = {'result': {'lookup': {'result': stored}}}
        return target, request, reply

    def test_lookup_collects_exact_completed_private_inputs_after_lost_observer(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(t, 'INBOX', Path(directory)):
            target, request, reply = self.lookup_fixture(directory)
            self.assertIn(b'private-jit', (target/'jit.b64').read_bytes())
            self.assertTrue(t.collect_lookup(request, reply))
            self.assertFalse(target.exists())
            self.assertFalse(t.collect_lookup(request, reply))

    def test_lookup_pending_mismatched_hash_or_internal_never_collects(self):
        for mode in ('pending', 'hash', 'internal', 'interrupted', 'malformed-refusal'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory, patch.object(t, 'INBOX', Path(directory)):
                target, request, reply = self.lookup_fixture(directory)
                if mode == 'pending': reply['result']['lookup']['result'] = None
                if mode == 'hash': reply['result']['lookup']['result']['requestSha256'] = '0'*64
                if mode in ('internal', 'interrupted'):
                    reply['result']['lookup']['result'].update(accepted=False, refusal={'code': mode})
                if mode == 'malformed-refusal': reply['result']['lookup']['result'].update(accepted=False)
                self.assertFalse(t.collect_lookup(request, reply))
                self.assertIn(b'private-jit', (target/'jit.b64').read_bytes())

    def test_interrupted_inputs_only_collect_after_later_clean_reconciled_epoch(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(t, 'INBOX', Path(directory)):
            target, request, reply = self.lookup_fixture(directory)
            reply['result']['lookup']['result'].update(accepted=False, refusal={'code': 'interrupted'}, resolvedByReconcile=True)
            reply['result'].update(inventoryClean=True, slotBusy=False)
            reply['state'] = {'rootEpoch': 1, 'bootReconciled': True, 'quarantine': None, 'claim': None}
            self.assertFalse(t.collect_lookup(request, reply))
            reply['state']['rootEpoch'] = 2
            reply['result']['slotBusy'] = True
            self.assertFalse(t.collect_lookup(request, reply))
            reply['result']['slotBusy'] = False
            self.assertTrue(t.collect_lookup(request, reply))
            self.assertFalse(target.exists())

    def test_lookup_extra_or_symlink_files_preserve_all_private_inputs(self):
        for mode in ('extra', 'symlink'):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory() as directory, patch.object(t, 'INBOX', Path(directory)):
                target, request, reply = self.lookup_fixture(directory)
                if mode == 'extra': (target/'unexpected').touch()
                else: (target/'response.json').symlink_to(target/'jit.b64')
                with self.assertRaises((OSError, ValueError)): t.collect_lookup(request, reply)
                self.assertIn(b'private-jit', (target/'jit.b64').read_bytes())

    def test_cli_refuses_nonroot_without_exposing_stdin(self):
        if os.geteuid()==0:self.skipTest('real uid must be nonroot')
        secret=b'PRIVATE-JIT-NEVER-PRINT'
        result=subprocess.run([sys.executable,'-B',str(SOURCE),'--operation','prepare',
            '--packet-sha256',hashlib.sha256(secret).hexdigest()],input=secret,capture_output=True)
        self.assertEqual(result.returncode,3)
        self.assertNotIn(secret,result.stdout+result.stderr)
        self.assertIn(b'transportRefused',result.stdout)


if __name__=='__main__':unittest.main()

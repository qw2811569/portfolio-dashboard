#!/usr/bin/env python3
"""Publish bounded stdin packets for the sealed root gateway, never shell code.

This transport does not grant admission. The gateway independently validates
pins, epoch, boot, ownership and each operation before any task mutation.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree
from ci_resources import decode

INBOX = Path('/var/lib/jcv-ci/heavy/private/inbox')
MAX_PACKET = 128 * 1024
OPERATIONS = {'status','claim','prepare','run','renew','cancel','release','reconcile'}
NAMES = {'admission.json','jit.b64'}
_PENDING_CHILDREN = {}


def checked_parent(path):
    for parent in [path,*path.parents]:
        info=parent.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid!=0 or info.st_mode&0o022:
            raise ValueError('transport parent is not root protected')


def sealed_bundle():
    bundle=Path(__file__).resolve().parent
    if not re.fullmatch('[0-9a-f]{64}',bundle.name):
        raise ValueError('transport must be in content-addressed bundle')
    assert_root_tree(bundle)
    body=(bundle/'manifest.json').read_bytes()
    if hashlib.sha256(body).hexdigest()!=bundle.name:
        raise ValueError('transport bundle address differs')
    manifest=decode(body)
    for name in ['queue-root-request.py','staging-ci-reconcile.py','ci_fence.py','ci_resources.py','ci_artifacts.py']:
        if hashlib.sha256((bundle/name).read_bytes()).hexdigest()!=manifest['files'][name]['sha256']:
            raise ValueError('transport gateway bytes differ')
    return bundle


def publish(directory,name,body):
    path=directory/name
    if os.path.lexists(path):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
        try:
            info=os.fstat(fd)
            with os.fdopen(fd,'rb',closefd=False) as stream:old=stream.read(MAX_PACKET+1)
            if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_mode&0o077 or info.st_nlink!=1 or old!=body:
                raise ValueError('existing transport bytes differ')
        finally:os.close(fd)
        return
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        remaining=memoryview(body)
        while remaining:remaining=remaining[os.write(fd,remaining):]
        os.fsync(fd)
    finally:os.close(fd)
    parent=os.open(directory,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(parent)
    finally:os.close(parent)


def packet_files(packet,operation):
    if not isinstance(packet,dict) or set(packet)!={'request','files'} or not isinstance(packet['request'],dict) or not isinstance(packet['files'],dict):
        raise ValueError('transport packet schema')
    request=packet['request'];files=packet['files']
    if request.get('operation')!=operation or not re.fullmatch('[0-9a-f]{32}',request.get('opId','')):
        raise ValueError('transport operation identity')
    if set(files)!=(NAMES if operation=='prepare' else set()):
        raise ValueError('transport file inventory')
    directory=INBOX/request['opId']
    decoded={}
    for name,encoded in files.items():
        if not isinstance(encoded,str):raise ValueError('transport content type')
        body=base64.b64decode(encoded,validate=True)
        if len(body)>MAX_PACKET:raise ValueError('transport file too large')
        section='admission' if name=='admission.json' else 'jit'
        expected={'path':str(directory/name),'sha256':hashlib.sha256(body).hexdigest()}
        if request.get(section)!=expected:raise ValueError('transport locator differs')
        decoded[name]=body
    return directory,request,decoded


def gateway_output(directory, argv, timeout=180):
    """A lost transport leaves the gateway alive; incomplete output is pending."""
    for key, process in list(_PENDING_CHILDREN.items()):
        if process.poll() is not None: del _PENDING_CHILDREN[key]
    output = directory / 'response.json'
    errors = directory / 'gateway.stderr'
    if not os.path.lexists(output):
        out_fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            err_fd = os.open(errors, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            try:
                child = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out_fd,
                                         stderr=err_fd, start_new_session=True)
            finally:
                os.close(err_fd)
        finally:
            os.close(out_fd)
        try:
            child.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            _PENDING_CHILDREN[str(directory)] = child
            return None
    for path in [output, errors]:
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1 or info.st_size > 1 << 20:
            raise ValueError('gateway output file identity')
    # A second observer must not launch a second mutation while the first
    # writer is filling this file. The root journal decides its final outcome.
    try:
        return decode(output.read_bytes())
    except ValueError:
        return None


def private_bytes(path, limit=MAX_PACKET):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
            raise ValueError('private inbox file identity')
        with os.fdopen(fd, 'rb', closefd=False) as stream:
            body = stream.read(limit + 1)
        if len(body) > limit:
            raise ValueError('private inbox file too large')
        return body
    finally:
        os.close(fd)


def collect_lookup(request, reply):
    """Reclaim a lost observer's inbox only from its exact durable gateway result.

    No time-based collection: pending/internal/conflicting writes retain inputs.
    Interrupted operations need a later reconciled epoch with no remaining claim.
    The main entry checked the root-protected inbox parent before this call.
    """
    op_id = request.get('lookupOpId')
    if request.get('operation') != 'status' or not re.fullmatch('[0-9a-f]{32}', str(op_id)):
        return False
    result = reply.get('result') or {}
    stored = (result.get('lookup') or {}).get('result')
    if not isinstance(stored, dict) or stored.get('opId') != op_id or type(stored.get('accepted')) is not bool:
        return False
    directory = INBOX / op_id
    try:
        info = directory.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise ValueError('private inbox directory identity')
    body = private_bytes(directory / 'packet.json')
    target, original, files = packet_files(decode(body), stored.get('operation'))
    raw = private_bytes(directory / 'request.json')
    if target != directory or raw != json.dumps(original, sort_keys=True, separators=(',', ':')).encode() + b'\n' or \
            hashlib.sha256(raw).hexdigest() != stored.get('requestSha256'):
        return False
    if not stored['accepted']:
        code = (stored.get('refusal') or {}).get('code')
        if not isinstance(code, str) or not re.fullmatch('[a-z-]{1,64}', code):
            return False
        if code in {'internal', 'op-conflict'}:
            return False
        if code == 'interrupted':
            state = reply.get('state') or {}
            if stored.get('resolvedByReconcile') is not True or result.get('inventoryClean') is not True or \
                    result.get('slotBusy') is not False or state.get('bootReconciled') is not True or state.get('quarantine') is not None or \
                    state.get('claim') is not None or type(state.get('rootEpoch')) is not int or \
                    type(original.get('rootEpoch')) is not int or state['rootEpoch'] <= original['rootEpoch']:
                return False
    expected = {'packet.json': body, 'request.json': raw, **files}
    names = set(path.name for path in directory.iterdir())
    if not set(expected) <= names or not names <= set(expected) | {'response.json', 'gateway.stderr'}:
        raise ValueError('private inbox inventory')
    for name in names:
        found = private_bytes(directory / name, 1 << 20)
        if name in expected and found != expected[name]:
            raise ValueError('private inbox bytes differ')
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        for name in names:
            (directory / name).unlink()
        os.fsync(fd)
    finally:
        os.close(fd)
    directory.rmdir()
    fd = os.open(INBOX, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)
    return True


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--operation',choices=sorted(OPERATIONS),required=True)
    parser.add_argument('--packet-sha256',required=True)
    args=parser.parse_args()
    if os.geteuid()!=0 or not re.fullmatch('[0-9a-f]{64}',args.packet_sha256):
        raise ValueError('trusted root transport required')
    bundle=sealed_bundle()
    body=sys.stdin.buffer.read(MAX_PACKET+1)
    if len(body)>MAX_PACKET or hashlib.sha256(body).hexdigest()!=args.packet_sha256:
        raise ValueError('transport packet bytes differ')
    directory,request,files=packet_files(decode(body),args.operation)
    checked_parent(INBOX.parent)
    INBOX.mkdir(mode=0o700,exist_ok=True);checked_parent(INBOX)
    directory.mkdir(mode=0o700,exist_ok=True);checked_parent(directory)
    publish(directory,'packet.json',body)
    for name,data in files.items():publish(directory,name,data)
    raw=json.dumps(request,sort_keys=True,separators=(',',':')).encode()+b'\n'
    publish(directory,'request.json',raw)
    argv=['/usr/bin/python3','-B',str(bundle/'staging-ci-reconcile.py'),'--operation',args.operation,'--request',str(directory/'request.json'),'--request-sha256',hashlib.sha256(raw).hexdigest()]
    output=directory/'response.json';errors=directory/'gateway.stderr'
    reply = gateway_output(directory, argv)
    if reply is None:
        print(json.dumps({'transportPending':True,'operation':args.operation,'opId':request['opId']}))
        return 3
    response_body=output.read_bytes()
    if not isinstance(reply,dict) or reply.get('operation')!=args.operation or reply.get('opId')!=request['opId'] or \
            reply.get('requestSha256')!=hashlib.sha256(raw).hexdigest() or type(reply.get('accepted')) is not bool:
        raise ValueError('gateway response identity')
    returncode=0 if reply['accepted'] else 2
    if not reply['accepted'] and (reply.get('refusal') or {}).get('code') == 'op-conflict':
        returncode = 3  # The original writer may still need these private inputs.
    # Gateway intent/result is durable. Known terminal transport results do not
    # need another permanent copy of request or JIT bytes. Unknown stays private.
    if returncode in (0,2) and (reply.get('refusal') or {}).get('code') not in {'internal', 'interrupted'}:
        known={'packet.json':body,'request.json':raw,'response.json':response_body,'gateway.stderr':errors.read_bytes(),**files}
        if set(p.name for p in directory.iterdir())==set(known):
            for name,data in known.items():
                path=directory/name;info=path.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_mode&0o077 or path.read_bytes()!=data:
                    return 3
            for name in known:(directory/name).unlink()
            directory.rmdir()
    if args.operation == 'status' and reply['accepted']:
        try:
            collect_lookup(request, reply)
        except (OSError, ValueError):
            pass  # Preserve suspect bytes; collection never changes a root verdict.
    print(json.dumps(reply))  # Cleanup precedes a potentially broken observer pipe.
    return returncode


if __name__=='__main__':
    try:raise SystemExit(main())
    except (OSError,ValueError,KeyError,subprocess.SubprocessError) as error:
        print(json.dumps({'transportRefused':type(error).__name__}));raise SystemExit(3)

#!/usr/bin/env python3
"""Install exact reviewed service templates without starting or enabling them.

The whole bundle (files, runtime trees, Worker) and every rendered template are
verified before the first write. A unit name only ever appears complete
(temporary file + link, never overwrite). If a later write, daemon-reload or
load check fails, the units this run created whose identity and bytes are
unchanged are removed within 90 seconds and systemd reloads; drifted units and
the shared task account stay and are listed in the receipt.

`--component fence` installs the persistent-fence units (reconcile service and
timer, resident watchdog) and the tmpfiles definition for the per-boot slot
lock and the persistent fence directories, with the same create-only/rollback
rules. Nothing is started, enabled, or applied (no systemd-tmpfiles run here).
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import stat
import subprocess
import sys
import time
# A root import would otherwise write __pycache__ into the sealed bundle, which
# verify_bundle() then refuses as an entry outside the manifest.
sys.dont_write_bytecode = True
from ci_artifacts import assert_root_tree, task_user, tree_digest


UNITS = ['jcv-ci-egress.socket', 'jcv-ci-egress.service',
         'jcv-ci-release-watch.service', 'jcv-ci-release-watch.timer']
FENCE_UNITS = ['jcv-ci-reconcile.service', 'jcv-ci-reconcile.timer', 'jcv-ci-watchdog.service']
TMPFILES = {'jcv-ci-heavy.conf': 'jcv-ci-heavy.tmpfiles.in'}
UNIT_DIR = Path('/etc/systemd/system')
TMPFILES_DIR = Path('/etc/tmpfiles.d')
RECEIPTS = Path('/var/lib/jcv-ci/install-receipts')
ROLLBACK_BUDGET = 90
TRUSTED_UID = 0
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'}


class InstallFailed(Exception):
    def __init__(self, receipt):
        super().__init__('install rolled back')
        self.receipt = receipt


def systemctl(*args, timeout=30):
    return subprocess.run(['/usr/bin/systemctl', *args], check=True, timeout=timeout, env=ENV,
                          capture_output=True, text=True, stdin=subprocess.DEVNULL)


def verify_bundle(bundle):
    bundle = bundle.resolve(strict=True)
    assert_root_tree(bundle)
    body = (bundle / 'manifest.json').read_bytes()
    if hashlib.sha256(body).hexdigest() != bundle.name or not re.fullmatch(r'[/a-zA-Z0-9._-]+', str(bundle)):
        raise ValueError('invalid content-addressed bundle')
    manifest = json.loads(body)
    if type(manifest.get('schemaVersion')) is not int or manifest['schemaVersion'] != 1:
        raise ValueError('unknown bundle schema')
    files = manifest['files']
    for name, expected in files.items():
        if '/' in name or name in ['.', '..'] or \
                hashlib.sha256((bundle / name).read_bytes()).hexdigest() != expected['sha256']:
            raise ValueError('service bundle drift')
    if set(os.listdir(bundle)) != set(files) | {'manifest.json', 'runner', 'node'}:
        raise ValueError('bundle entries differ from its manifest')
    if {name: tree_digest(bundle / name) for name in ['runner', 'node']} != manifest['runtimeDigests'] or \
            hashlib.sha256((bundle / 'runner/bin/Runner.Worker.dll').read_bytes()).hexdigest() != \
            manifest['workerSha256']:
        raise ValueError('bundle runtime differs from its manifest')
    return bundle, files


def render(bundle, files, units=None):
    templates = {}
    for name in UNITS if units is None else units:
        if name + '.in' not in files:
            raise ValueError('service template is not in the reviewed manifest')
        text = (bundle / (name + '.in')).read_text().replace('@BUNDLE@', str(bundle))
        if re.search(r'@[A-Z_]+@', text):
            raise ValueError('unresolved service template')
        # Every substituted bundle path must name a reviewed manifest file.
        for target in re.findall(re.escape(str(bundle)) + r'(/[^\s]*)?', text):
            if target[1:] not in files:
                raise ValueError('service template references an unreviewed bundle path')
        templates[name] = text.encode()
    return templates


def fsync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save_receipt(receipt, path):
    RECEIPTS.mkdir(parents=True, exist_ok=True, mode=0o755)
    assert_root_tree(RECEIPTS)
    if path is None:
        path = RECEIPTS / '{}-{}-{}-{}.json'.format(
            time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()), receipt['bundleSha256'][:16],
            os.getpid(), os.urandom(4).hex())
        if os.path.lexists(path):
            raise ValueError('install receipt already exists')
    temp = path.with_name('.' + path.name + '.tmp')
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o644)
    try:
        os.fchmod(fd, 0o644)
        os.write(fd, (json.dumps(receipt, indent=2) + '\n').encode())
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(temp, path)
    fsync_directory(RECEIPTS)
    return path


def render_tmpfiles(bundle, files):
    """Fixed text from the reviewed manifest; no substitution, no bundle path."""
    definitions = {}
    for name, template in TMPFILES.items():
        if template not in files:
            raise ValueError('tmpfiles template is not in the reviewed manifest')
        text = (bundle / template).read_text()
        if '@' in text or str(bundle) in text:
            raise ValueError('tmpfiles template must not be rendered')
        definitions[name] = text.encode()
    return definitions


def write_unit(name, data, created, directory=None):
    directory = UNIT_DIR if directory is None else directory
    final = directory / name
    temp = directory / '.{}.{}.jcv-install'.format(name, os.getpid())  # not a unit name
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o644)
    try:
        os.fchmod(fd, 0o644)
        view = memoryview(data)
        while view:
            view = view[os.write(fd, view):]
        os.fsync(fd)
        info = os.fstat(fd)
    except BaseException:
        os.close(fd)
        os.unlink(temp)
        raise
    os.close(fd)
    try:
        os.link(temp, final)  # EEXIST instead of overwriting a unit made meanwhile
        record = {'unit': name, 'sha256': hashlib.sha256(data).hexdigest(),
                  'device': info.st_dev, 'inode': info.st_ino}
        if directory != UNIT_DIR:
            record['path'] = str(final)
        created.append(record)
    finally:
        os.unlink(temp)


def record_path(record):
    return Path(record['path']) if 'path' in record else UNIT_DIR / record['unit']


def unchanged(record):
    """Only this run's inode with the bytes it wrote; never follow a link."""
    fd = os.open(record_path(record), os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        info = os.fstat(fd)
        chunks = []
        while chunk := os.read(fd, 65536):
            chunks.append(chunk)
    finally:
        os.close(fd)
    return stat.S_ISREG(info.st_mode) and info.st_uid == TRUSTED_UID and \
        (info.st_dev, info.st_ino) == (record['device'], record['inode']) and \
        hashlib.sha256(b''.join(chunks)).hexdigest() == record['sha256']


def rollback(created, budget=ROLLBACK_BUDGET):
    started = time.monotonic()
    result = {'removedUnits': [], 'retainedUnits': [], 'missingUnits': [], 'daemonReloaded': False}
    for record in reversed(created):
        try:
            same = unchanged(record)
        except FileNotFoundError:
            result['missingUnits'].append(record['unit'])
            continue
        except OSError:
            same = False  # e.g. replaced by a symlink: not ours to touch
        if same:
            try:
                os.unlink(record_path(record))
                result['removedUnits'].append(record['unit'])
                continue
            except FileNotFoundError:
                result['missingUnits'].append(record['unit'])
                continue
            except OSError:
                pass
        result['retainedUnits'].append(record['unit'])
    try:
        for directory in sorted({str(record_path(record).parent) for record in created} | {str(UNIT_DIR)}):
            fsync_directory(Path(directory))
        left = budget - (time.monotonic() - started)
        if left > 0:
            systemctl('daemon-reload', timeout=min(30, left))
            result['daemonReloaded'] = True
    except (OSError, subprocess.SubprocessError):
        pass
    result['elapsedSeconds'] = round(time.monotonic() - started, 3)
    result['rollbackPassed'] = result['daemonReloaded'] and not result['retainedUnits'] and \
        result['elapsedSeconds'] <= budget
    return result


def verify_loaded(units=None):
    for name in UNITS if units is None else units:
        shown = systemctl('show', name, '--property=LoadState,FragmentPath', timeout=10).stdout
        fields = dict(x.split('=', 1) for x in shown.splitlines() if '=' in x)
        if fields.get('LoadState') != 'loaded' or fields.get('FragmentPath') != str(UNIT_DIR / name):
            raise ValueError('installed unit is not the loaded definition')


def install(bundle, component='task'):
    if os.geteuid() != 0:
        raise ValueError('root installer required')
    if component not in ('task', 'fence'):
        raise ValueError('unknown install component')
    units = UNITS if component == 'task' else FENCE_UNITS
    bundle, files = verify_bundle(bundle)
    templates = render(bundle, files, units)
    tmpfiles = render_tmpfiles(bundle, files) if component == 'fence' else {}
    if any(os.path.lexists(UNIT_DIR / name) or os.path.lexists(UNIT_DIR / (name + '.d'))
           for name in units):
        raise ValueError('refuse to overwrite an existing unit')
    if any(os.path.lexists(TMPFILES_DIR / name) for name in tmpfiles):
        raise ValueError('refuse to overwrite an existing tmpfiles definition')
    try:
        pwd.getpwnam('jcv-ci-task')
        account_existed = True
    except KeyError:
        account_existed = False
    user = task_user()
    receipt = {'schemaVersion': 1, 'status': 'installing', 'bundle': str(bundle),
               'bundleSha256': bundle.name,
               'intendedUnits': {name: hashlib.sha256(data).hexdigest() for name, data in templates.items()},
               'createdUnits': [],
               **({'component': component,
                   'intendedTmpfiles': {name: hashlib.sha256(data).hexdigest() for name, data in tmpfiles.items()},
                   'createdTmpfiles': []} if component != 'task' else {}),
               # Shared low-UID account: never removed by rollback, so never "fully restored".
               'account': {'name': 'jcv-ci-task', 'uid': user.pw_uid, 'gid': user.pw_gid,
                           'createdByThisRun': not account_existed, 'retainedOnRollback': True},
               'started': False, 'enabled': False, 'registered': False}
    path = save_receipt(receipt, None)  # write-ahead: a killed install still names its units
    try:
        for name, data in templates.items():
            write_unit(name, data, receipt['createdUnits'])
        for name, data in tmpfiles.items():
            write_unit(name, data, receipt['createdTmpfiles'], TMPFILES_DIR)
        fsync_directory(UNIT_DIR)
        systemctl('daemon-reload')
        verify_loaded(units)
    except BaseException as error:
        receipt['status'] = 'rolled-back'
        receipt['failure'] = type(error).__name__
        receipt['rollback'] = rollback(receipt['createdUnits'] + receipt.get('createdTmpfiles', []))
        if not receipt['rollback']['rollbackPassed']:
            receipt['status'] = 'rollback-incomplete'
        save_receipt(receipt, path)
        receipt['receipt'] = str(path)
        if isinstance(error, Exception):
            raise InstallFailed(receipt) from error
        raise
    receipt['status'] = 'installed'
    save_receipt(receipt, path)
    return {'bundle': str(bundle), 'installedUnits': units, 'taskUid': user.pw_uid,
            **({'installedTmpfiles': sorted(tmpfiles)} if tmpfiles else {}),
            'taskGid': user.pw_gid, 'receipt': str(path), 'createdUnits': receipt['createdUnits'],
            'account': receipt['account'], 'started': False, 'enabled': False, 'registered': False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, required=True)
    parser.add_argument('--component', choices=['task', 'fence'], default='task')
    try:
        arguments = parser.parse_args()
        print(json.dumps(install(arguments.bundle, arguments.component), indent=2))
    except InstallFailed as failed:
        print(json.dumps(failed.receipt, indent=2), flush=True)
        raise SystemExit(2)
    except (ValueError, OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print(json.dumps({'refused': type(error).__name__, 'started': False}), flush=True)
        raise SystemExit(2)

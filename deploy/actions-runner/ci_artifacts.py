"""Root ownership and deterministic tree identity for trusted task artifacts."""

import hashlib
import json
import os
from pathlib import Path
import pwd
import stat
import subprocess


def protected(info):
    return info.st_uid == 0 and not info.st_mode & 0o022


def task_user():
    try:
        user = pwd.getpwnam('jcv-ci-task')
    except KeyError:
        subprocess.run(['/usr/sbin/useradd', '--system', '--user-group',
                        '--home-dir', '/nonexistent', '--shell', '/usr/sbin/nologin',
                        'jcv-ci-task'], check=True, timeout=30,
                       env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin'},
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        user = pwd.getpwnam('jcv-ci-task')
    if not 0 < user.pw_uid < 1000 or user.pw_gid == 0 or user.pw_dir != '/nonexistent' or \
            user.pw_shell != '/usr/sbin/nologin' or \
            set(os.getgrouplist(user.pw_name, user.pw_gid)) != {user.pw_gid}:
        raise ValueError('task account has unexpected privilege or identity')
    return user


def assert_root_tree(root):
    root = Path(root)
    for path in [root, *root.parents]:
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or not protected(info):
            raise ValueError('artifact ancestor is not root protected')
    for path in root.rglob('*'):
        info = path.lstat()
        if stat.S_ISLNK(info.st_mode):
            if info.st_uid != 0 or not path.resolve(strict=True).is_relative_to(root):
                raise ValueError('artifact symlink escapes protected tree')
        elif not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)) or not protected(info):
            raise ValueError('artifact entry is not root protected')


def tree_digest(root):
    root = Path(root)
    rows = []
    for path in [root, *sorted(root.rglob('*'))]:
        info = path.lstat()
        row = [str(path.relative_to(root)), info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)]
        if stat.S_ISLNK(info.st_mode):
            row += ['symlink', os.readlink(path)]
        elif stat.S_ISREG(info.st_mode):
            # Chunked sha256 instead of hashlib.file_digest (3.11+): the current CI host runs an
            # older Python; the digest bytes are identical.
            digest = hashlib.sha256()
            with path.open('rb') as file:
                for chunk in iter(lambda: file.read(1 << 20), b''):
                    digest.update(chunk)
            row += ['file', info.st_size, digest.hexdigest()]
        elif stat.S_ISDIR(info.st_mode):
            row += ['directory']
        else:
            raise ValueError('special artifact entry refused')
        rows.append(row)
    return hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()

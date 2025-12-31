#!/usr/bin/env python3
"""Read-only source health and cleanup guard; never invoke the gate or load credentials.

Config is immutable: its state stays PROPOSED_NOT_ACTIVE even after activation.
Keep every configured source until a separate retirement removes the dependency;
expiry, pause, missing sources and absence of processes never authorize cleanup.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
from datetime import datetime
from zoneinfo import ZoneInfo


DEFAULT_STATE = Path.home() / '.local/state/jcv-finmind-research'


def read_config(state_dir=DEFAULT_STATE, required=False):
    root = Path(state_dir)
    if not os.path.lexists(root):
        if required:
            raise ValueError('GATE_STATE_MISSING')
        return None
    config = root / 'config.json'
    if not stat.S_ISREG(config.lstat().st_mode):
        raise ValueError('GATE_CONFIG_NOT_REGULAR')
    data = json.loads(config.read_bytes())
    if not isinstance(data, dict):
        raise ValueError('GATE_CONFIG_INVALID')
    entries = data.get('entries')
    if data.get('version') != 1 or not isinstance(entries, list) or not entries:
        raise ValueError('GATE_CONFIG_INVALID')
    seen = set()
    for e in entries:
        if not isinstance(e, dict):
            raise ValueError('GATE_ENTRY_INVALID')
        source, sha, entry = e.get('sourcePath'), e.get('sourceSha256'), e.get('entry')
        if (not isinstance(source, str) or not os.path.isabs(source)
                or not isinstance(sha, str) or len(sha) != 64
                or any(c not in '0123456789abcdef' for c in sha)
                or not isinstance(entry, str) or entry in seen):
            raise ValueError('GATE_ENTRY_INVALID')
        # A corrupt registry must never turn the health tool into a secret reader.
        if (Path(source).suffix not in ('.mjs', '.js', '.py')
                or any(p.startswith('.env') or p in ('.pi', 'credentials', 'secrets')
                       for p in Path(source).parts)):
            raise ValueError('GATE_SOURCE_TYPE_INVALID')
        seen.add(entry)
    return data


def inside(child, parent):
    return child == parent or parent in child.parents


def _retention_reason(candidate, state_dir):
    data = read_config(state_dir)
    if data is None:
        return None
    literal = Path(os.path.abspath(candidate))
    resolved = literal.resolve()
    # Protect the registry itself too: moving it would detach cleanup from policy.
    sources = [str(Path(state_dir).absolute())] + [e['sourcePath'] for e in data['entries']]
    for source in sources:
        dependency = Path(os.path.abspath(source))
        if inside(dependency, literal) or inside(dependency.resolve(), resolved):
            return 'FINMIND_GATE_CONFIG_DEPENDENCY'
    return None


def retention_reason(candidate, state_dir=DEFAULT_STATE):
    for root in dict.fromkeys((str(DEFAULT_STATE), str(state_dir))):
        reason = _retention_reason(candidate, root)
        if reason:
            return reason
    return None


def health(state_dir=DEFAULT_STATE, expected_count=20):
    data = read_config(state_dir, required=True)
    rows = []
    for e in data['entries']:
        row = dict(e)
        try:
            p = Path(e['sourcePath'])
            if not stat.S_ISREG(p.lstat().st_mode):
                raise ValueError('SOURCE_NOT_REGULAR')
            row['actualSha256'] = hashlib.sha256(p.read_bytes()).hexdigest()
            row['ok'] = row['actualSha256'] == e['sourceSha256']
            row['reason'] = 'MATCH' if row['ok'] else 'SHA_MISMATCH'
        except (OSError, ValueError):
            row.update(ok=False, reason='SOURCE_MISSING_OR_UNREADABLE')
        rows.append(row)
    return {
        'at': datetime.now(ZoneInfo('Asia/Taipei')).strftime('%Y-%m-%d(%a) %H:%M:%S %z'),
        'ok': len(rows) == expected_count and all(r['ok'] for r in rows),
        'expectedCount': expected_count, 'count': len(rows),
        'matched': sum(r['ok'] for r in rows),
        'stateNotEvaluated': True, 'ledgerWritten': False, 'httpRequests': 0,
        'entries': rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state-dir', default=str(DEFAULT_STATE))
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--candidate')
    group.add_argument('--health', action='store_true')
    parser.add_argument('--expect-count', type=int, default=20)
    args = parser.parse_args()
    try:
        if args.candidate:
            reason = retention_reason(args.candidate, args.state_dir)
            if reason:
                print(reason)
                return 1
            return 0
        result = health(args.state_dir, args.expect_count)
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result['ok'] else 1
    except (OSError, ValueError, TypeError, KeyError):
        print(json.dumps({'ok': False, 'reason': 'GATE_DEPENDENCIES_UNTRUSTED'}))
        return 2


if __name__ == '__main__':
    sys.exit(main())

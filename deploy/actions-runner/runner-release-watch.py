#!/usr/bin/env python3
"""Fail closed on a new runner release; never download or install an update."""

from datetime import datetime, timezone
import json
from pathlib import Path
import urllib.request


VERSION = 'v' + json.loads(Path(__file__).with_name('runner-version.json').read_text())['version']
STATE = Path('/var/lib/jcv-ci/release-status.json')


def main():
    now = datetime.now(timezone.utc)
    result = {'schemaVersion': 1, 'expected': VERSION,
              'checkedUtc': now.strftime('%Y-%m-%dT%H:%M:%SZ'),
              'displayDate': now.strftime('%Y-%m-%d(%a)'), 'allowed': False}
    try:
        request = urllib.request.Request('https://api.github.com/repos/actions/runner/releases/latest',
                                         headers={'User-Agent': 'jcv-runner-release-watch'})
        with urllib.request.urlopen(request, timeout=10) as response:
            latest = json.load(response)
        result['latest'] = latest['tag_name']
        result['allowed'] = latest['tag_name'] == VERSION
    except (OSError, ValueError, KeyError):
        result['error'] = 'release-lookup-unavailable'
    STATE.parent.mkdir(parents=True, exist_ok=True)
    temporary = STATE.with_suffix('.tmp')
    temporary.write_text(json.dumps(result, indent=2) + '\n')
    temporary.replace(STATE)
    print(json.dumps(result))
    return 0 if result['allowed'] else 2


if __name__ == '__main__':
    raise SystemExit(main())

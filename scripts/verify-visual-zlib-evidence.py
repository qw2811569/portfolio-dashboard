#!/usr/bin/env python3
"""Owner-approved Debian revision-only freeze deltas; never changes a host.

Expected inventory comes from the pinned first-green ZIP, not the candidate run.
This reader supplements the original 91022319 verifier; its REJECT stays valid.
"""
import argparse
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
import subprocess
import zipfile

FIRST_ZIP = '772cf467b8038595919faad31ff3a2d377ae9b03be63dda9b3e5f75ddcecfc7f'
BASELINE = 'ee3d87a7333dec957df0f3a8f468902eb8e7cd93b9282bdd3ce890010db60baf'
ROOT_RECEIPT = '85e8ba31a6277e47f5605663cd8e9f4ac33bf2b5d531fd60ceb228ddb474232e'
COMPARISON_BASE = '3da9aa4974275320ad9882ed7465f38755be3240'
INTEGRATION_REF = '0b3111e22971af4fd2c9e8ea384f536813bfa170'
CSS = 'b9178025cda13074871041685e3bc0df7cea83e7211632042f91c1651def024a'
FIRST_HEAD = '5784c3a2f7f8053a3564dbdc594e0f1c988692ca'
PRODUCER_REF = '242dc936e816cf032818e0a4eedc184a6cdd94e1'
PRODUCERS = ('scripts/ci-webkit-package-preflight.py', 'tests/scripts/ci_webkit_package_preflight_test.py')
READER = 'scripts/verify-visual-zlib-evidence.py'
HEAD_SCOPE = {'docs/runbooks/visual-regression-gate.md', 'tests/canonical-canvas/visualGateConfig.test.mjs',
              'tests/scripts/visual_zlib_evidence_test.py', READER, *PRODUCERS}


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def load(path):
    return json.loads(path.read_bytes())


def members(path):
    with zipfile.ZipFile(path) as archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        require(len(entries) == len({entry.filename for entry in entries}), 'duplicate ZIP member')
        require(all(not PurePosixPath(e.filename).is_absolute() and
                    '..' not in PurePosixPath(e.filename).parts for e in entries), 'unsafe ZIP path')
        return {entry.filename: archive.read(entry) for entry in entries}


def unique(files, name):
    found = [raw for key, raw in files.items() if PurePosixPath(key).name == name]
    require(len(found) == 1, 'missing/duplicate ' + name)
    return found[0]


def inventory(raw):
    rows = [line.split('\t') for line in raw.decode().splitlines()]
    require(len(rows) == 904 and all(len(row) == 2 for row in rows), 'invalid 904-row freeze')
    require(len({row[0] for row in rows}) == 904, 'duplicate package')
    return dict(rows)


def parse_debian_version(version):
    """Debian Policy 5.6.12: split epoch first and revision at the last hyphen.

    Missing epoch means zero. Native versions have no Debian revision, so
    they cannot qualify for a revision-only change. Compare upstream literally.
    """
    epoch, separator, rest = version.partition(':')
    if separator:
        require(re.fullmatch(r'[0-9]+', epoch), 'STOP_INVALID_DEBIAN_VERSION: ' + version)
        epoch = epoch.lstrip('0') or '0'
    else:
        epoch, rest = '0', version
    upstream, hyphen, revision = rest.rpartition('-')
    if not hyphen:
        upstream, revision = rest, None
    require(re.fullmatch(r'[0-9][A-Za-z0-9.+~\-]*', upstream) and
            (revision is None or re.fullmatch(r'[A-Za-z0-9+.~]+', revision)),
            'STOP_INVALID_DEBIAN_VERSION: ' + version)
    return epoch, upstream, revision


def trusted_baseline(baseline):
    require(sha(baseline) == BASELINE, 'untrusted first-green baseline')
    inventory(baseline)
    return baseline


def check_freeze(actual, baseline):
    versions, wanted = inventory(actual), inventory(baseline)
    require(versions.keys() == wanted.keys(), 'STOP_UNAPPROVED_FREEZE_DELTA: package/architecture set')
    deltas = []
    for key in sorted(wanted):
        old, new = parse_debian_version(wanted[key]), parse_debian_version(versions[key])
        if wanted[key] == versions[key]:
            continue
        require(old[0] == new[0] and old[1] == new[1] and
                old[2] is not None and new[2] is not None and old[2] != new[2],
                'STOP_UNAPPROVED_FREEZE_DELTA: ' + key + ' ' + wanted[key] + ' -> ' + versions[key])
        package, separator, architecture = key.partition(':')
        deltas.append({'package': package, 'architecture': architecture if separator else 'unqualified',
                       'from': wanted[key], 'to': versions[key]})
    # dpkg-query bytes must retain row order, tabs and the final newline.
    expected = ''.join(key + '\t' + versions[key] + '\n' for key in wanted).encode()
    require(actual == expected, 'STOP_UNAPPROVED_FREEZE_DELTA: freeze serialization')
    return versions, deltas


def check_head_scope(changed, integration=()):
    require(set(changed) == HEAD_SCOPE | set(integration), 'head file scope mismatch: ' +
            json.dumps(sorted(set(changed) ^ (HEAD_SCOPE | set(integration)))))


def check_integration_scope(repo, head):
    """Exact reviewed transplant tree outside six files; no wildcard exemption."""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo)

    def tree(ref):
        return {entry.split(b'\t', 1)[1].decode(): entry.split(b'\t', 1)[0].decode()
                for entry in git('ls-tree', '-r', '-z', '--full-tree', ref).split(b'\0') if entry}

    def changed(left, right):
        return {path for path in left.keys() | right.keys() if left.get(path) != right.get(path)}

    first, reference, candidate, base = map(tree, (FIRST_HEAD, INTEGRATION_REF, head, COMPARISON_BASE))
    merge_base = git('merge-base', FIRST_HEAD, COMPARISON_BASE).decode().strip()
    require(git('merge-base', INTEGRATION_REF, head).decode().strip() == INTEGRATION_REF,
            'candidate is not a descendant of reviewed integration')
    require(git('merge-base', COMPARISON_BASE, INTEGRATION_REF).decode().strip() == COMPARISON_BASE,
            'integration is not based on pinned main')
    integration = changed(first, reference) - HEAD_SCOPE
    require(integration <= changed(tree(merge_base), base), 'integration paths not in main merge-base delta')
    require(not (changed(base, reference) - HEAD_SCOPE - changed(tree(merge_base), first)),
            'integration alters main outside original Visual paths')
    require(not (changed(reference, candidate) - HEAD_SCOPE), 'unapproved integration tree drift')
    check_head_scope(changed(first, candidate), integration)
    return [{'path': path, 'entry': candidate.get(path),
             'reason': 'preserve pinned main entry' if candidate.get(path) == base.get(path)
                       else 'reviewed integration of original Visual path; content pinned by INTEGRATION_REF'}
            for path in sorted(integration)]


def verify(folder, first_zip, root_receipt, head, attempt, repo, pr):
    require(sha(first_zip.read_bytes()) == FIRST_ZIP, 'untrusted first-green ZIP')
    first_files = members(first_zip)
    baseline = unique(first_files, 'dpkg-freeze-before.txt')
    require(unique(first_files, 'dpkg-freeze.txt') == baseline, 'first-green freeze drift')
    trusted_baseline(baseline)
    native = load(root_receipt)
    require(sha(json.dumps(native, sort_keys=True, separators=(',', ':')).encode()) == ROOT_RECEIPT,
            'untrusted native root receipt')
    require(native['dpkgAfterSha256'] == BASELINE, 'native baseline mismatch')
    receipt, run, jobs = (load(folder / name) for name in ('receipt.json', 'run.json', 'jobs.json'))
    require(receipt['schema'] == 'visual-native-green-red-green-evidence/v1' and
            receipt['expected'] == 'green', 'not a green collector receipt')
    require(run['head_sha'] == receipt['head'] == head and len(head) == 40, 'head mismatch')
    require(run['event'] == 'pull_request' and run['path'] == '.github/workflows/visual-canonical-gate.yml'
            and run['status'] == 'completed' and run['conclusion'] == 'success', 'run not successful PR Visual')
    require(run['pull_requests'] and {row['number'] for row in run['pull_requests']} == {pr}, 'unexpected PR')
    job = next(job for job in jobs['jobs'] if job['id'] == receipt['job'])
    require(job['run_id'] == run['id'] == receipt['run'] and
            job['run_attempt'] == run['run_attempt'] == receipt['attempt'] == attempt, 'run/attempt mismatch')
    require(job['name'] == 'daily-waiting' and job['status'] == 'completed' and
            job['conclusion'] == 'success' and job['runner_name'] == 'jcv-ci-1' and
            job['runner_id'] > 0 and {'self-hosted', 'jcv-ci-1'} <= set(job['labels']), 'wrong native job')
    require(job['steps'] and all(step['conclusion'] == 'success' for step in job['steps']), 'incomplete job steps')
    archive = folder / 'artifact.zip'
    digest = sha(archive.read_bytes())
    artifact = next(a for a in load(folder / 'artifacts.json')['artifacts'] if a['id'] == receipt['artifactId'])
    require(artifact['digest'] == 'sha256:' + digest and receipt['artifactSha256'] == digest,
            'artifact digest mismatch')
    require(not artifact['expired'] and artifact['name'] == 'visual-daily-waiting-regression' and
            artifact['workflow_run']['head_sha'] == head and artifact['workflow_run']['id'] == run['id'] and
            job['started_at'] <= artifact['created_at'] <= job['completed_at'], 'artifact provenance mismatch')
    files = members(archive)
    require({key: sha(raw) for key, raw in files.items()} == receipt['memberSha256'], 'member hashes mismatch')
    before = unique(files, 'dpkg-freeze-before.txt')
    require(unique(files, 'dpkg-freeze.txt') == before, 'freeze samples differ')
    versions, deltas = check_freeze(before, baseline)
    baseline_versions = inventory(baseline)
    packages = native['verifiedPackages']
    require(len(packages) == len({row[0] for row in packages}) == 270, 'native package set mismatch')
    for name, status, version, arch in packages:
        require(status == 'installed' and arch in ('amd64', 'all'), 'invalid native status/architecture')
        require([baseline_versions[key] for key in (name, name + ':' + arch) if key in baseline_versions] == [version],
                'native baseline package mismatch: ' + name)
    plan = json.loads(unique(files, 'native-package-plan.json'))
    require(plan['dpkgFreezeSha256'] == sha(before) and plan['manifestSha256'] == native['allowlistAfterSha256']
            and plan['approvedCount'] == 72 and plan['architecture'] == 'amd64' and
            plan['aptSimulationExit'] == 0 and plan['mutationPerformed'] is False and plan['bootId'], 'package plan mismatch')
    for key in ('missingApprovedPackages', 'plannedPackages', 'configuredPackages', 'removedPackages',
                'outsideApprovedList', 'environmentReadErrors'):
        require(not plan[key], 'package plan not empty: ' + key)
    require(str(plan['githubRunId']) == str(run['id']) and int(plan['githubRunAttempt']) == attempt and
            plan['headSha'] == plan['eventHeadSha'] == head and plan['runnerName'] == job['runner_name'], 'plan identity mismatch')
    revisions = dict(line.split('=', 1) for line in unique(files, 'revisions.txt').decode().splitlines())
    require(revisions == receipt['revisions'] and revisions['head'] == head and
            revisions['comparison_base'] == COMPARISON_BASE, 'comparison revisions mismatch')
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=repo)

    css = git('show', head + ':src/index.css')
    require(sha(css) == CSS, 'CSS not restored')
    integration = check_integration_scope(repo, head)
    for path in PRODUCERS:
        require(git('show', head + ':' + path) == git('show', PRODUCER_REF + ':' + path), 'producer drift: ' + path)
    require(git('show', head + ':' + READER) == Path(__file__).read_bytes(), 'reader is not the head copy')
    result = json.loads(unique(files, 'results.json'))

    def tests(suites):
        return [test for suite in suites for spec in suite.get('specs', []) for test in spec['tests']] + [
            test for suite in suites for test in tests(suite.get('suites', []))]

    all_tests = tests(result['suites'])
    require(sorted(t['projectName'] for t in all_tests) == ['canonical-chromium', 'canonical-webkit'], 'browser set mismatch')
    require(result['stats']['expected'] == 2 and all(result['stats'][key] == 0 for key in
            ('unexpected', 'skipped', 'flaky')), 'not two green comparisons')
    require(all(len(t['results']) == 1 and t['results'][0]['status'] == 'passed' and
                t['results'][0]['retry'] == 0 for t in all_tests), 'retry/nonpass result')
    return {'schema': 'visual-revision-approved-evidence/v2', 'status': 'ACCEPT_REVISION_ONLY_FREEZE',
            'head': head, 'pr': pr, 'integrationRef': INTEGRATION_REF, 'integrationFiles': integration, 'run': run['id'], 'attempt': attempt, 'job': job['id'], 'runner': job['runner_id'],
            'artifact': artifact['id'], 'artifactSha256': digest, 'trustedFirstZipSha256': FIRST_ZIP,
            'rootReceiptCanonicalSha256': ROOT_RECEIPT, 'baselineSha256': BASELINE,
            'verifiedFreezeSha256': sha(before), 'rows': 904, 'matchedNativePackages': 270,
            'allowedRevisionDeltas': deltas, 'freezeRule': 'same-epoch-and-upstream/revision-only-v1',
            'readerSha256': sha(Path(__file__).read_bytes()), 'comparisonBase': COMPARISON_BASE,
            'boundary': 'Explicit PR for the fixed PR1512 successor integration only; two freeze samples before screenshot comparison; 72 statuses directly queried; '
                        '270 names/versions matched to trusted baseline; all 904 current versions validated by revision rule; '
                        'unqualified dpkg keys retain inherited architecture, no fresh architecture/status claim; upgrade source unproven; '
                        'original verifier REJECT preserved; required checks/ready separately verified'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--folder', type=Path, required=True)
    parser.add_argument('--first-zip', type=Path, required=True)
    parser.add_argument('--root-receipt', type=Path, required=True)
    parser.add_argument('--head', required=True)
    parser.add_argument('--attempt', type=int, required=True)
    parser.add_argument('--pr', type=int, required=True)
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    print(json.dumps(verify(args.folder, args.first_zip, args.root_receipt, args.head, args.attempt, args.repo, args.pr), indent=2))

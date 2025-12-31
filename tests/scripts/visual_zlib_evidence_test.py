#!/usr/bin/env python3
"""Host-independent hostile inventory cases; native ZIP replay is a separate receipt."""
import importlib.util
from pathlib import Path
import unittest
import subprocess
import tempfile
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('reader', Path(__file__).resolve().parents[2] /
                                             'scripts/verify-visual-zlib-evidence.py')
reader = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(reader)


class ZlibEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.expected = (''.join(f'fixture-{i}\t1\n' for i in range(903)) +
                         'zlib1g:amd64\t1:1.3.dfsg-3.1ubuntu2.3\n').encode()

    def test_exact_inventory(self):
        versions, deltas = reader.check_freeze(self.expected, self.expected)
        self.assertEqual(versions['zlib1g:amd64'], '1:1.3.dfsg-3.1ubuntu2.3')
        self.assertEqual(deltas, [])

    def test_real_zlib_revision_delta(self):
        baseline = self.expected.replace(b'1:1.3.dfsg-3.1ubuntu2.3', b'1:1.3.dfsg-3.1ubuntu2.2')
        _, deltas = reader.check_freeze(self.expected, baseline)
        self.assertEqual(deltas, [{'package': 'zlib1g', 'architecture': 'amd64',
                                  'from': '1:1.3.dfsg-3.1ubuntu2.2', 'to': '1:1.3.dfsg-3.1ubuntu2.3'}])

    def test_real_brotli_and_zlib_deltas(self):
        baseline = self.expected.replace(b'fixture-23\t1\n', b'libbrotli1:amd64\t1.1.0-2build2\n')
        actual = baseline.replace(b'1.1.0-2build2', b'1.1.0-2ubuntu0.1').replace(
            b'1:1.3.dfsg-3.1ubuntu2.3', b'1:1.3.dfsg-3.1ubuntu2.4')
        _, deltas = reader.check_freeze(actual, baseline)
        self.assertEqual(deltas, [
            {'package': 'libbrotli1', 'architecture': 'amd64', 'from': '1.1.0-2build2', 'to': '1.1.0-2ubuntu0.1'},
            {'package': 'zlib1g', 'architecture': 'amd64', 'from': '1:1.3.dfsg-3.1ubuntu2.3', 'to': '1:1.3.dfsg-3.1ubuntu2.4'}])

    def test_upstream_delta_same_major_rejected(self):
        actual = self.expected.replace(b'1:1.3.dfsg-3.1ubuntu2.3', b'1:1.3.1.dfsg-3.1ubuntu2.4')
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED_FREEZE_DELTA'):
            reader.check_freeze(actual, self.expected)

    def test_epoch_delta_rejected(self):
        actual = self.expected.replace(b'1:1.3.dfsg-3.1ubuntu2.3', b'2:1.3.dfsg-3.1ubuntu2.4')
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED_FREEZE_DELTA'):
            reader.check_freeze(actual, self.expected)

    def test_native_version_delta_rejected(self):
        for version in (b'2', b'1-1'):
            actual = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t' + version + b'\n')
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
                reader.check_freeze(actual, self.expected)

    def test_revision_to_native_rejected(self):
        baseline = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t1.2-1\n')
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
            reader.check_freeze(baseline.replace(b'1.2-1', b'1.2'), baseline)

    def test_epoch_spelling_only_rejected(self):
        for old, new in [(b'1.2-1', b'0:1.2-1'), (b'1:1.2-1', b'01:1.2-1')]:
            baseline = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t' + old + b'\n')
            with self.subTest(old=old), self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
                reader.check_freeze(baseline.replace(old, new), baseline)

    def test_malformed_versions_even_unchanged_rejected(self):
        for version in (b'', b'bad', b'1:', b':1', b'x:1-2', b'1.0-', b'1.0-2_1', b'1.0 2',
                        b'1:1:1-2', b'1.0/2', b'1.0-2:3', '1.0-修正'.encode()):
            actual = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t' + version + b'\n')
            with self.subTest(version=version), self.assertRaisesRegex(ValueError, 'STOP_INVALID_DEBIAN_VERSION'):
                reader.check_freeze(actual, actual)

    def test_debian_components(self):
        for version, parts in [('1.2.3', ('0', '1.2.3', None)),
                               ('01:1.2-rc1-2ubuntu0.1', ('1', '1.2-rc1', '2ubuntu0.1')),
                               ('0:1.2~rc1+dfsg-1+b2', ('0', '1.2~rc1+dfsg', '1+b2'))]:
            with self.subTest(version=version):
                self.assertEqual(reader.parse_debian_version(version), parts)

    def test_epoch_default_zero_and_leading_zero_semantics(self):
        for old, new in [(b'1.2-1', b'0:1.2-2'), (b'01:1.2-1', b'1:1.2-2')]:
            baseline = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t' + old + b'\n')
            actual = baseline.replace(old, new)
            with self.subTest(old=old):
                _, deltas = reader.check_freeze(actual, baseline)
                self.assertEqual(len(deltas), 1)
                self.assertEqual(deltas[0]['architecture'], 'unqualified')

    def test_last_hyphen_upstream_delta_rejected(self):
        baseline = self.expected.replace(b'fixture-23\t1\n', b'fixture-23\t1.2-a-1\n')
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
            reader.check_freeze(baseline.replace(b'1.2-a-1', b'1.2-b-2'), baseline)

    def test_architecture_qualification_change_rejected(self):
        for key in (b'zlib1g', b'zlib1g:arm64'):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
                reader.check_freeze(self.expected.replace(b'zlib1g:amd64', key), self.expected)

    def test_wrong_architecture(self):
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
            reader.check_freeze(self.expected.replace(b'zlib1g:amd64', b'zlib1g:i386'), self.expected)

    def test_package_set_swap(self):
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
            reader.check_freeze(self.expected.replace(b'fixture-23\t', b'foreign\t'), self.expected)

    def test_added_package_rejected(self):
        with self.assertRaises(ValueError):
            reader.check_freeze(self.expected + b'foreign\t1\n', self.expected)

    def test_removed_package_rejected(self):
        with self.assertRaises(ValueError):
            reader.check_freeze(self.expected.replace(b'fixture-23\t1\n', b''), self.expected)

    def test_duplicate_missing_or_extra(self):
        cases = [self.expected.replace(b'fixture-23\t', b'fixture-24\t'),
                 self.expected.replace(b'fixture-23\t1\n', b''), self.expected + b'foreign\t1\n']
        for actual in cases:
            with self.subTest(actual=actual[:30]), self.assertRaises(ValueError):
                reader.check_freeze(actual, self.expected)

    def test_reject_actual_as_baseline(self):
        with self.assertRaisesRegex(ValueError, 'untrusted first-green baseline'):
            reader.trusted_baseline(self.expected)

    def test_reject_byte_drift(self):
        with self.assertRaisesRegex(ValueError, 'STOP_UNAPPROVED'):
            reader.check_freeze(self.expected.rstrip(b'\n'), self.expected)

    def test_exact_head_scope(self):
        reader.check_head_scope(reader.HEAD_SCOPE)

    def test_added_spec_rejected(self):
        with self.assertRaisesRegex(ValueError, 'head file scope mismatch'):
            reader.check_head_scope(reader.HEAD_SCOPE | {'tests/visual/canonical/daily-waiting.spec.mjs'})

    def test_missing_file_rejected(self):
        with self.assertRaisesRegex(ValueError, 'head file scope mismatch'):
            reader.check_head_scope(reader.HEAD_SCOPE - {reader.READER})


class IntegrationScopeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name)
        self.git('init', '-q')
        self.git('config', 'user.name', 'Scope fixture')
        self.git('config', 'user.email', 'scope@example.invalid')
        self.base = self.commit({'main-only': 'old', 'shared': 'old',
                                 'reader': 'old', 'reader-test': 'old',
                                 'visual-only': 'old', 'stable': 'same'}, 'baseline')
        self.first = self.commit({'shared': 'first visual', 'reader': 'first reader',
                                  'reader-test': 'first tests', 'visual-only': 'first visual'}, 'first green')
        self.git('checkout', '-q', self.base)
        self.main = self.commit({'main-only': 'main', 'shared': 'main', 'main-add': 'new'}, 'main')
        self.reference = self.commit({'shared': 'reviewed merged visual', 'reader': 'new reader',
                                      'reader-test': 'new tests', 'visual-only': 'first visual'}, 'reviewed reference')
        patcher = patch.multiple(reader, FIRST_HEAD=self.first, INTEGRATION_REF=self.reference,
                                 COMPARISON_BASE=self.main, HEAD_SCOPE={'reader', 'reader-test'})
        patcher.start()
        self.addCleanup(patcher.stop)

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo,
                                       stderr=subprocess.DEVNULL).decode().strip()

    def commit(self, changes, message):
        for name, value in changes.items():
            path = self.repo / name
            if value is None:
                path.unlink()
            else:
                path.write_text(value)
        self.git('add', '-A')
        self.git('commit', '-qm', message)
        return self.git('rev-parse', 'HEAD')

    def test_reviewed_main_and_overlap_reasons(self):
        rows = reader.check_integration_scope(self.repo, self.reference)
        reasons = {r['path']: r['reason'] for r in rows}
        self.assertEqual(set(reasons), {'main-only', 'main-add', 'shared'})
        self.assertEqual(reasons['main-only'], 'preserve pinned main entry')
        self.assertEqual(reasons['shared'],
                         'reviewed integration of original Visual path; content pinned by INTEGRATION_REF')
        allowed = self.commit({'reader': 'approved change'}, 'reader delta')
        self.assertEqual(reader.check_integration_scope(self.repo, allowed), rows)

    def test_candidate_modifies_reviewed_integration(self):
        bad = self.commit({'main-only': 'third bytes'}, 'foreign content')
        with self.assertRaisesRegex(ValueError, 'unapproved integration tree drift'):
            reader.check_integration_scope(self.repo, bad)

    def test_candidate_adds_foreign_path(self):
        bad = self.commit({'foreign': 'foreign'}, 'foreign path')
        with self.assertRaisesRegex(ValueError, 'unapproved integration tree drift'):
            reader.check_integration_scope(self.repo, bad)

    def test_reference_modifies_main_only_content(self):
        bad = self.commit({'main-only': 'third bytes'}, 'bad reference content')
        with patch.object(reader, 'INTEGRATION_REF', bad), self.assertRaisesRegex(
                ValueError, 'integration alters main outside original Visual paths'):
            reader.check_integration_scope(self.repo, bad)

    def test_reference_reverts_main_only_content(self):
        bad = self.commit({'main-only': 'old'}, 'revert main')
        with patch.object(reader, 'INTEGRATION_REF', bad), self.assertRaisesRegex(
                ValueError, 'integration alters main outside original Visual paths'):
            reader.check_integration_scope(self.repo, bad)

    def test_reference_path_outside_main_delta(self):
        bad = self.commit({'foreign': 'foreign'}, 'unowned reference path')
        with patch.object(reader, 'INTEGRATION_REF', bad), self.assertRaisesRegex(
                ValueError, 'integration paths not in main merge-base delta'):
            reader.check_integration_scope(self.repo, bad)

    def test_same_tree_sibling_is_not_descendant(self):
        self.git('checkout', '-q', self.main)
        self.git('read-tree', self.reference)
        self.git('checkout-index', '-af')
        self.git('commit', '-qm', 'same tree, different history')
        sibling = self.git('rev-parse', 'HEAD')
        self.assertEqual(self.git('rev-parse', sibling + '^{tree}'),
                         self.git('rev-parse', self.reference + '^{tree}'))
        with self.assertRaisesRegex(ValueError, 'candidate is not a descendant'):
            reader.check_integration_scope(self.repo, sibling)

    def test_reference_not_based_on_pinned_main(self):
        self.git('checkout', '-q', self.base)
        self.git('read-tree', self.main)
        self.git('checkout-index', '-af')
        self.git('commit', '-qm', 'same main tree, different history')
        sibling_main = self.git('rev-parse', 'HEAD')
        with patch.object(reader, 'COMPARISON_BASE', sibling_main), self.assertRaisesRegex(
                ValueError, 'integration is not based on pinned main'):
            reader.check_integration_scope(self.repo, self.reference)

    def test_missing_required_six_file_change(self):
        bad = self.commit({'reader-test': 'first tests'}, 'omit required delta')
        with self.assertRaisesRegex(ValueError, 'head file scope mismatch'):
            reader.check_integration_scope(self.repo, bad)

    def test_mode_only_candidate_drift(self):
        self.git('update-index', '--chmod=+x', 'main-only')
        self.git('commit', '-qm', 'mode-only change')
        with self.assertRaisesRegex(ValueError, 'unapproved integration tree drift'):
            reader.check_integration_scope(self.repo, self.git('rev-parse', 'HEAD'))

    def test_candidate_deletes_integration_path(self):
        bad = self.commit({'main-add': None}, 'delete integration path')
        with self.assertRaisesRegex(ValueError, 'unapproved integration tree drift'):
            reader.check_integration_scope(self.repo, bad)

    def test_reference_drops_visual_only_change(self):
        for content in ('old', 'third bytes'):
            self.git('checkout', '-q', self.reference)
            bad = self.commit({'visual-only': content}, 'drop original Visual patch')
            with self.subTest(content=content), patch.object(reader, 'INTEGRATION_REF', bad), \
                    self.assertRaisesRegex(ValueError, 'integration paths not in main merge-base delta'):
                reader.check_integration_scope(self.repo, bad)

    def test_candidate_deletes_stable_path(self):
        bad = self.commit({'stable': None}, 'delete unchanged path')
        with self.assertRaisesRegex(ValueError, 'unapproved integration tree drift'):
            reader.check_integration_scope(self.repo, bad)

    def test_declared_integration_does_not_open_other_paths(self):
        integration = {'main-only'}
        reader.check_head_scope(reader.HEAD_SCOPE | integration, integration)
        with self.assertRaisesRegex(ValueError, 'head file scope mismatch'):
            reader.check_head_scope(reader.HEAD_SCOPE | integration | {'foreign'}, integration)


if __name__ == '__main__':
    unittest.main()

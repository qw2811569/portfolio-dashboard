#!/usr/bin/env python3
"""Exercise actual JIT API string flags and refuse non-ephemeral settings."""

import copy
import importlib.util
import json
from pathlib import Path
import sys
import unittest

SOURCES = Path(__file__).resolve().parent
sys.path.insert(0, str(SOURCES))
sys.dont_write_bytecode = True
SPEC = importlib.util.spec_from_file_location('prepare_under_test', SOURCES / 'prepare-ci-task.py')
PREPARE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PREPARE)


class JitSettingsTests(unittest.TestCase):
    def test_actual_api_string_map_becomes_ephemeral_without_losing_identity(self):
        original = {'AgentId': '22', 'AgentName': 'NONSECRET bootstrap', 'Ephemeral': 'True',
                    'DisableUpdate': 'True', 'WorkFolder': '_work', 'UseV2Flow': 'true',
                    'GitHubUrl': 'https://github.com/OWNER/REPO'}
        before = copy.deepcopy(original)
        result = PREPARE.normalize_jit_settings(original)
        self.assertIs(result['Ephemeral'], True)
        self.assertIs(result['disableUpdate'], True)
        self.assertNotIn('DisableUpdate', result)
        for key in ['AgentId', 'AgentName', 'WorkFolder', 'UseV2Flow', 'GitHubUrl']:
            self.assertEqual(result[key], original[key])
        self.assertEqual(original, before)
        self.assertIs(json.loads(json.dumps(result))['Ephemeral'], True)

    def test_previously_supported_json_boolean_still_works(self):
        result = PREPARE.normalize_jit_settings({'ephemeral': True, 'disableUpdate': False})
        self.assertIs(result['ephemeral'], True)
        self.assertIs(result['disableUpdate'], True)

    def test_noncanonical_or_false_flags_are_refused(self):
        for value in [False, 'False', 'false', 'true', 'TRUE', '', None, 0, 1, 1.0, '1', [], {}]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                PREPARE.normalize_jit_settings({'Ephemeral': value})

    def test_missing_ephemeral_is_refused(self):
        with self.assertRaises(ValueError):
            PREPARE.normalize_jit_settings({'DisableUpdate': 'True'})

    def test_case_colliding_flags_are_refused(self):
        for settings in [{'Ephemeral': 'True', 'ephemeral': True},
                         {'Ephemeral': 'True', 'DisableUpdate': 'True', 'disableUpdate': True}]:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                PREPARE.normalize_jit_settings(settings)

    def test_wrong_settings_shape_is_refused(self):
        for settings in [[], None, True, 'True']:
            with self.subTest(settings=settings), self.assertRaises(ValueError):
                PREPARE.normalize_jit_settings(settings)

    def test_update_is_disabled_even_when_server_flag_is_false_or_missing(self):
        for flag in ['False', False, None]:
            with self.subTest(flag=flag):
                settings = {'Ephemeral': 'True'}
                if flag is not None:
                    settings['DisableUpdate'] = flag
                self.assertIs(PREPARE.normalize_jit_settings(settings)['disableUpdate'], True)


if __name__ == '__main__':
    unittest.main()

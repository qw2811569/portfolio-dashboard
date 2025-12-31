#!/usr/bin/env python3
"""Run the driver's exact child witness against controlled socket outcomes."""
import ast
import contextlib
import errno
import io
import json
from pathlib import Path
import os
import socket
import sys
import unittest
from unittest import mock

TREE = ast.parse(Path(__file__).with_name('root-proof-driver.py').read_text())
FUNCTION = next(node for node in TREE.body if isinstance(node, ast.FunctionDef) and node.name == 'proxy_kernel_probe')
CHILD_CODE = next(node.value.value for node in FUNCTION.body if isinstance(node, ast.Assign)
                  and any(isinstance(target, ast.Name) and target.id == 'code' for target in node.targets))


class KernelWitnessTests(unittest.TestCase):
    def witness(self, mode, outcome):
        peers = [mock.Mock(), mock.Mock()]
        for peer in peers:
            if outcome != 'connected':
                peer.connect.side_effect = outcome
        output = io.StringIO()
        group = '0::/system.slice/jcv-ci-egress.service' if mode == 'confined' else '0::/user.slice/control'
        with mock.patch.object(socket, 'socket', side_effect=peers), \
             mock.patch.object(socket, 'getaddrinfo', return_value=[('public DNS fixture',)]), \
             mock.patch.object(os, 'setgroups'), mock.patch.object(os, 'setgid'), \
             mock.patch.object(os, 'setuid'), mock.patch.object(os, 'getuid', return_value=61251), \
             mock.patch.object(sys, 'argv', ['-c', '61251', '61251', '41000', mode]), \
             mock.patch('pathlib.Path') as path, contextlib.redirect_stdout(output):
            path.return_value.read_text.return_value = group
            with self.assertRaises(SystemExit) as exited:
                exec(compile(CHILD_CODE, '<trusted-kernel-witness>', 'exec'), {})
            joined = path.return_value.write_text.call_count
        self.assertEqual(joined, int(mode == 'confined'))
        return exited.exception.code, json.loads(output.getvalue())

    def test_packet_drop_timeout_is_denied_inside_the_proxy_cgroup(self):
        code, result = self.witness('confined', socket.timeout())
        self.assertEqual(code, 0)
        self.assertTrue(result['checks']['metadata'] and result['checks']['hostLoopback'])
        self.assertEqual(result['observations']['metadata']['outcome'], 'timeout')

    def test_same_timeout_refuses_a_positive_control(self):
        for mode in ['control-before', 'control-after']:
            with self.subTest(mode=mode):
                code, result = self.witness(mode, socket.timeout())
                self.assertEqual(code, 2)
                self.assertFalse(result['checks']['metadata'])

    def test_successful_connection_refuses_the_confined_witness(self):
        code, result = self.witness('confined', 'connected')
        self.assertEqual(code, 2)
        self.assertFalse(result['checks']['hostLoopback'])

    def test_same_uid_positive_controls_require_actual_success(self):
        for mode in ['control-before', 'control-after']:
            with self.subTest(mode=mode):
                code, result = self.witness(mode, 'connected')
                self.assertEqual(code, 0)
                self.assertTrue(all(result['checks'].values()))

    def test_other_connection_errors_are_not_credited_as_filtering(self):
        for error in [OSError(errno.ECONNREFUSED, 'refused'), OSError(errno.EHOSTUNREACH, 'unreachable')]:
            with self.subTest(error=error.errno):
                code, result = self.witness('confined', error)
                self.assertEqual(code, 2)
                self.assertFalse(result['checks']['metadata'])


if __name__ == '__main__':
    unittest.main()

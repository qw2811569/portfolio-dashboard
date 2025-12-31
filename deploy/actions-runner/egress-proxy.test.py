#!/usr/bin/env python3
import asyncio
import importlib.util
from pathlib import Path
import socket
import unittest
from unittest.mock import AsyncMock, patch


spec = importlib.util.spec_from_file_location('egress_proxy',
                                            Path(__file__).with_name('egress-proxy.py'))
proxy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(proxy)


class DestinationTests(unittest.TestCase):
    def test_exact_and_subdomain(self):
        for host in ['api.github.com', 'x.actions.githubusercontent.com']:
            self.assertEqual(proxy.destination(f'CONNECT {host}:443 HTTP/1.1'.encode(),
                             ['api.github.com', '*.actions.githubusercontent.com']), host)

    def test_refuses_bypass_forms(self):
        lines = ['CONNECT api.github.com.evil.test:443 HTTP/1.1',
                 'CONNECT evilapi.github.com:443 HTTP/1.1',
                 'CONNECT api.github.com:80 HTTP/1.1',
                 'CONNECT 169.254.169.254:443 HTTP/1.1',
                 'CONNECT [::1]:443 HTTP/1.1', 'GET https://api.github.com HTTP/1.1',
                 'CONNECT api.github.com:443 HTTP/1.0',
                 'CONNECT api.github.com.:443 HTTP/1.1',
                 'CONNECT user@api.github.com:443 HTTP/1.1']
        for line in lines:
            with self.subTest(line=line), self.assertRaises(ValueError):
                proxy.destination(line.encode(), ['api.github.com'])

    def test_wildcard_boundary(self):
        for host in ['xactions.githubusercontent.com', 'actions.githubusercontent.com',
                     'x.actions.githubusercontent.com.evil.test']:
            with self.subTest(host=host), self.assertRaises(ValueError):
                proxy.destination(f'CONNECT {host}:443 HTTP/1.1'.encode(),
                                  ['*.actions.githubusercontent.com'])

    def test_private_and_special_addresses(self):
        for address in ['127.0.0.1', '169.254.169.254', '10.1.2.3', '192.168.1.1',
                        '100.100.100.200', '0.0.0.0', '224.0.0.1', '::1',
                        'fe80::1', 'fc00::1', '::ffff:127.0.0.1',
                        '64:ff9b::7f00:1', '2002:7f00:1::']:
            with self.subTest(address=address):
                self.assertFalse(proxy.public_address(address))
        self.assertTrue(proxy.public_address('1.1.1.1'))


class ResolveTests(unittest.IsolatedAsyncioTestCase):
    async def test_mixed_private_answer_rejected(self):
        loop = asyncio.get_running_loop()
        answers = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('1.1.1.1', 443)),
                   (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 443))]
        with patch.object(loop, 'getaddrinfo', AsyncMock(return_value=answers)), \
             patch.object(loop, 'sock_connect', AsyncMock()) as connect:
            with self.assertRaises(ValueError):
                await proxy.connect_public('api.github.com')
            connect.assert_not_awaited()

    async def test_validated_sockaddr_is_used_once(self):
        loop = asyncio.get_running_loop()
        answer = (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('1.1.1.1', 443))
        with patch.object(loop, 'getaddrinfo', AsyncMock(return_value=[answer])) as resolve, \
             patch.object(loop, 'sock_connect', AsyncMock()) as connect, \
             patch.object(proxy.asyncio, 'open_connection', AsyncMock(return_value=(None, None))) as opened:
            await proxy.connect_public('api.github.com')
            resolve.assert_awaited_once()
            self.assertEqual(connect.await_args.args[1], answer[4])
            self.assertEqual(set(opened.await_args.kwargs), {'sock'})
            opened.await_args.kwargs['sock'].close()


if __name__ == '__main__':
    unittest.main()

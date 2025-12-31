#!/usr/bin/env python3
"""CONNECT-only public HTTPS egress; no request headers or bodies are logged.

A task with PrivateNetwork reaches this host proxy only through a bind-mounted
UNIX socket and its own loopback relay. This is not an HTTPS exfiltration filter.
"""

import argparse
import asyncio
import ipaddress
import json
import re
import sys
import socket


DOMAIN = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}')
CONNECTIONS = asyncio.Semaphore(128)


def destination(line, allowed):
    fields = line.decode('ascii').strip().split(' ')
    if len(fields) != 3 or fields[0] != 'CONNECT' or fields[2] != 'HTTP/1.1':
        raise ValueError('method')
    host, port = fields[1].rsplit(':', 1)
    host = host.lower()
    if port != '443' or len(host) > 253 or not DOMAIN.fullmatch(host):
        raise ValueError('destination')
    if not any(host == item or (item.startswith('*.') and host.endswith(item[1:])
                               and len(host) > len(item) - 1) for item in allowed):
        raise ValueError('host')
    return host


def public_address(address):
    value = ipaddress.ip_address(address)
    if isinstance(value, ipaddress.IPv6Address) and value.ipv4_mapped:
        value = value.ipv4_mapped
    if isinstance(value, ipaddress.IPv6Address) and (value in ipaddress.ip_network('64:ff9b::/96') or
                                                    value in ipaddress.ip_network('2002::/16')):
        return False
    return value.is_global and not value.is_multicast


async def connect_public(host):
    loop = asyncio.get_running_loop()
    answers = await loop.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not answers or any(not public_address(x[4][0]) for x in answers):
        raise ValueError('address')
    for family, kind, protocol, _, address in answers:
        peer = socket.socket(family, kind, protocol)
        peer.setblocking(False)
        try:
            # Connect the exact validated sockaddr, never resolve hostname again.
            await asyncio.wait_for(loop.sock_connect(peer, address), 10)
            return await asyncio.open_connection(sock=peer)
        except (OSError, asyncio.TimeoutError):
            peer.close()
    raise ValueError('connect')


async def tunnel(reader, writer, direction):
    transferred = 0
    try:
        while data := await reader.read(65536):
            transferred += len(data)
            if transferred > 2 * 1024 ** 3:
                raise ValueError('connection-budget')
            writer.write(data)
            await writer.drain()
    finally:
        print(json.dumps({'event': 'egress-bytes', 'direction': direction,
                          'bytes': transferred, 'overBudget': transferred > 2 * 1024 ** 3}), flush=True)


async def forward(client_reader, client_writer, connect):
    upstream_writer = None
    copies = []
    try:
        upstream_reader, upstream_writer = await connect()
        copies = [asyncio.create_task(tunnel(client_reader, upstream_writer, 'outbound')),
                  asyncio.create_task(tunnel(upstream_reader, client_writer, 'inbound'))]
        try:
            _, pending = await asyncio.wait(copies, timeout=7200,
                                            return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            await asyncio.gather(*copies, return_exceptions=True)
        finally:
            for task in copies:
                if not task.done():
                    task.cancel()
    except (OSError, ValueError, asyncio.TimeoutError):
        pass
    finally:
        for writer in [upstream_writer, client_writer]:
            if writer:
                writer.close()
                try:
                    await writer.wait_closed()
                except OSError:
                    pass


async def proxy(reader, writer, allowed):
    if CONNECTIONS.locked():
        writer.close()
        return
    async with CONNECTIONS:
        async def open_upstream():
            header = await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 10)
            if len(header) > 8192:
                raise ValueError('header-budget')
            try:
                host = destination(header.split(b'\r\n', 1)[0], allowed)
                peer = await connect_public(host)
            except ValueError as error:
                # Observable denial without logging request data, hostnames or credentials.
                writer.write(b'HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
                await writer.drain()
                print(json.dumps({'event': 'egress-denied', 'reason': str(error)}), flush=True)
                raise
            try:
                writer.write(b'HTTP/1.1 200 Connection established\r\n\r\n')
                await writer.drain()
            except BaseException:
                peer[1].close()
                await peer[1].wait_closed()
                raise
            return peer
        try:
            await forward(reader, writer, open_upstream)
        except (UnicodeError, asyncio.IncompleteReadError, asyncio.LimitOverrunError):
            writer.close()


async def serve(args):
    if args.relay:
        async def relay(reader, writer):
            await forward(reader, writer, lambda: asyncio.open_unix_connection(args.socket))
        server = await asyncio.start_server(relay, '127.0.0.1', args.port, limit=8192)
    else:
        with open(args.policy) as file:
            allowed = json.load(file)['hosts']
        listener = socket.socket(fileno=args.listen_fd)
        server = await asyncio.start_unix_server(
            lambda r, w: proxy(r, w, allowed), sock=listener, limit=8192)
    async with server:
        await server.serve_forever()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--relay', action='store_true')
    parser.add_argument('--socket', default='/run/egress.sock')
    parser.add_argument('--port', type=int, default=3128)
    parser.add_argument('--policy')
    parser.add_argument('--listen-fd', type=int, default=3)
    asyncio.run(serve(parser.parse_args()))

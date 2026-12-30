"""The only public registration transport for this Windows candidate.

Pinned to aiohttp 3.14.5. The TCP peer can only be the admitted, dedicated
IPv4 loopback listener. CONNECT is owned by aiohttp; no raw request builder.
"""
import asyncio
import re
import socket
import ssl

import aiohttp
from yarl import URL

from fold40_trust import acquire, require, PEER, LOOPBACK

HOST = '0.peerjs.com'
ENDPOINT = URL('wss://0.peerjs.com/peerjs')
PROXY = URL('http://127.0.0.1:28797')


def system_tls():
    # Do not use SSL_CERT_FILE, SSL_CERT_DIR or SSLKEYLOGFILE from the process environment.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    for cert, encoding, purposes in ssl.enum_certificates('ROOT'):
        if encoding == 'x509_asn' and (purposes is True or ssl.Purpose.SERVER_AUTH.oid in purposes):
            ctx.load_verify_locations(cadata=cert)
    require(ctx.cert_store_stats()['x509_ca'] > 0)
    return ctx


def secure(ctx):
    require(ctx.verify_mode == ssl.CERT_REQUIRED and ctx.check_hostname
            and ctx.minimum_version >= ssl.TLSVersion.TLSv1_2 and ctx.keylog_filename is None)


class OnlyProxy(aiohttp.TCPConnector):
    """One dial, one CONNECT, one verified Upgrade, no alternate address family."""

    def __init__(self, grant, current, tls, params):
        self.grant, self.current, self.tls, self.params = grant, current, tls, params
        self.dead = self.requested = self.dialed = self.allocated = self.upgraded = False
        self.tcp = self.wss = None
        super().__init__(family=socket.AF_INET, local_addr=(LOOPBACK, 0), use_dns_cache=False,
                         limit=1, force_close=True, socket_factory=self.new_socket)

    def abort(self):
        self.dead = True
        for transport in (self.wss, self.tcp):
            if transport is not None:
                transport.abort()

    def check(self):
        require(not self.dead and self.current())
        self.grant.check()

    def check_tls(self):
        self.check()
        secure(self.tls)
        require(self.wss is not None and not self.wss.is_closing())
        obj = self.wss.get_extra_info('ssl_object')
        require(obj is not None and obj.context is self.tls and obj.server_hostname == HOST
                and obj.version() in ('TLSv1.2', 'TLSv1.3') and obj.getpeercert(binary_form=True))

    def new_socket(self, info):
        self.check()
        require(self.dialed and not self.allocated and info[0] == socket.AF_INET
                and info[1] == socket.SOCK_STREAM and info[4] == PEER)
        self.allocated = True
        return socket.socket(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)

    async def _resolve_host(self, host, port, traces=None):
        require((host, port) == PEER)
        return [dict(hostname=host, host=LOOPBACK, port=port, family=socket.AF_INET,
                     proto=socket.IPPROTO_TCP, flags=socket.AI_NUMERICHOST)]

    def validate_destination(self, req):
        self.check()
        secure(self.tls)
        # aiohttp 3.14.5 inserts Host into the formerly empty proxy_headers
        # while constructing CONNECT. Reject any additional or duplicate field.
        expected = [('host', HOST)] if self.dialed else []
        require(req.method == 'GET' and req.url == ENDPOINT.with_query(self.params)
                and req.proxy == PROXY and not req.proxy_auth
                and [(k.lower(), v) for k, v in (req.proxy_headers or {}).items()] == expected
                and req.server_hostname == HOST and req.ssl is self.tls and req.is_ssl()
                and req.headers.getall('Host', []) == [HOST]
                and not any(k in req.headers for k in ('Authorization', 'Proxy-Authorization', 'Cookie')))

    async def _create_connection(self, req, traces, timeout):
        require(not self.requested)
        self.validate_destination(req)
        self.requested = True
        # A missing proxy must never dispatch to the origin's direct route.
        transport, proto = await self._create_proxy_connection(req, traces, timeout)
        self.wss = transport
        try:
            self.check_tls()
            self.grant.owner(transport.get_extra_info('socket'))
            return proto
        except BaseException:
            self.abort()
            raise

    async def _create_direct_connection(self, req, traces, timeout, *, client_error):
        # aiohttp calls this ONLY for the TCP leg of its CONNECT implementation.
        # The server-side accepted TCP row must match before *any* CONNECT bytes.
        self.check()
        require(self.requested and not self.dialed and req.url == PROXY and not req.proxy
                and req.method == 'GET' and not req.is_ssl()
                and req.headers.getall('Host', []) == [HOST])
        req.headers.clear()
        req.headers['Host'] = HOST
        self.grant.owner()
        self.dialed = True
        transport, proto = await super()._create_direct_connection(
            req, traces, timeout, client_error=client_error)
        self.tcp = transport
        try:
            self.check()
            require(self.allocated and not transport.is_closing() and transport.get_extra_info('peername') == PEER)
            self.grant.owner(transport.get_extra_info('socket'))
            return transport, proto
        except BaseException:
            self.abort()
            raise

    async def _start_tls_connection(self, underlying_transport, req, timeout, **kwargs):
        require(underlying_transport is self.tcp and self.wss is None)
        self.validate_destination(req)
        self.grant.owner(underlying_transport.get_extra_info('socket'))
        return await super()._start_tls_connection(underlying_transport, req, timeout, **kwargs)

    async def before_upgrade(self, session, ctx, params):
        self.check_tls()
        require(not self.upgraded and params.method == 'GET' and params.url == ENDPOINT.with_query(self.params))
        self.grant.owner(self.wss.get_extra_info('socket'))
        self.upgraded = True

    async def refuse(self, *_):
        self.abort()
        raise OSError('Unexpected signal route')


async def _run(discovery, registration, current, grant):
    require(current() and aiohttp.__version__ == '3.14.5')
    grant.check()
    require(re.fullmatch('fdh-[0-9a-f]{48}', discovery.channel.host)
            and re.fullmatch('[0-9a-f]{48}', registration))
    params = {'key': 'peerjs', 'id': discovery.channel.host, 'token': registration, 'version': '1.5.5'}
    tls = system_tls()
    secure(tls)
    connector = OnlyProxy(grant, current, tls, params)
    trace = aiohttp.TraceConfig()
    trace.on_request_redirect.append(connector.refuse)
    trace.on_connection_reuseconn.append(connector.refuse)
    trace.on_request_headers_sent.append(connector.before_upgrade)
    timeout = aiohttp.ClientTimeout(total=None, sock_connect=6)

    async def exchange():
        ws = None
        try:
            async with asyncio.timeout(12):
                ws = await client.ws_connect(
                    ENDPOINT, params=params, proxy=PROXY, ssl=tls, server_hostname=HOST,
                    compress=0, max_msg_size=160*1024, autoping=False, autoclose=False,
                    timeout=aiohttp.ClientWSTimeout(ws_close=1))
            connector.check_tls()
            require(connector.upgraded)
            await discovery.connected(ws, connector.check_tls)
        finally:
            connector.abort()
            if ws is not None:
                await ws.close()

    async def monitor():
        try:
            while True:
                connector.check()
                await asyncio.sleep(.2)
        finally:
            connector.abort()

    async with aiohttp.ClientSession(connector=connector, trust_env=False, cookie_jar=aiohttp.DummyCookieJar(),
                                     timeout=timeout, trace_configs=[trace]) as client:
        client._retry_connection = False
        tasks = (asyncio.create_task(exchange()), asyncio.create_task(monitor()))
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            discovery.status = 'unavailable'
            connector.abort()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


async def register(discovery, registration, current):
    # Never pass URLs, proxy response text or authentication material to the UI or logs.
    try:
        grant = await acquire()
        try:
            return await _run(discovery, registration, current, grant)
        finally:
            grant.close()
    except asyncio.CancelledError:
        raise
    except Exception:
        pass
    raise OSError('Dedicated signaling unavailable')

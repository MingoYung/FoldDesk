"""Private stdio protocol between the tray application and its unprivileged media process."""
import asyncio
import ctypes
import ipaddress
import json
import msvcrt
import socket
import sys
import threading
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from aiohttp import web

from direct_identity import HostIdentity
from direct_media import DirectSession
from native_stream import NativeTurboSession
from discovery import Discovery, STUN
from least_privilege import H, close, get_process, open_token, require, standard
from microphone import MicrophoneError, VirtualCableSink, list_virtual_outputs


def check_parent_channel():
    token = H()
    require(open_token(get_process(), 8, ctypes.byref(token)))
    try:
        if not standard(token):
            raise ValueError('Fold Desk 主机需要以普通用户权限启动。')
    finally:
        close(token)
    file_type = ctypes.windll.kernel32.GetFileType
    for stream in (sys.stdin, sys.stdout):
        if file_type(H(msvcrt.get_osfhandle(stream.fileno()))) != 3:
            raise ValueError('此入口需要从 Fold Desk 桌面程序打开。')


def public_origin(value, local, allowed_v6=()):
    if not value:
        return ''
    parts = urlsplit(value)
    if (len(value) > 320 or parts.scheme != 'https' or not parts.hostname or parts.username is not None
            or parts.password is not None or parts.query or parts.fragment or parts.path not in ('', '/')
            or not all(32 < ord(c) < 127 for c in value) or '\\' in value):
        raise ValueError('请输入完整的公网 HTTPS 地址。')
    port = parts.port if parts.port is not None else 443
    if not 1 <= port <= 65535:
        raise ValueError('公网端口无效。')
    try:
        remote = ipaddress.ip_address(parts.hostname)
    except ValueError:
        if '.' not in parts.hostname or parts.hostname.endswith('.local'):
            raise ValueError('请使用公网地址或动态域名。')
    else:
        allowed = {local, *(str(a) for a in allowed_v6)}
        if not remote.is_global or remote.is_multicast or (remote.version == 6 and str(remote) not in allowed):
            raise ValueError('公网 IPv6 应为所选网卡上的公网地址。IPv4 需为已有映射的公网地址。')
    return 'https://' + parts.netloc


def emit(message):
    print(json.dumps(message, ensure_ascii=True, separators=(',', ':')), flush=True)


def read_commands(loop, queue):
    try:
        for line in sys.stdin:
            action = line.strip()
            if action in ('qr', 'route-qr', 'clear', 'pause', 'resume', 'revoke', 'quit', 'status', 'send-file', 'discovery-on', 'discovery-off','reader-on','reader-off'):
                loop.call_soon_threadsafe(queue.put_nowait, action)
            if action == 'quit':
                return
    except (OSError, ValueError):
        pass
    finally:
        if not loop.is_closed():
            loop.call_soon_threadsafe(queue.put_nowait, 'quit')


async def resolve_public(hostname):
    if not hostname:
        return None
    try:
        result = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(
            hostname, None, family=socket.AF_INET, type=socket.SOCK_DGRAM), 4)
    except (OSError, TimeoutError):
        return None
    for _, _, _, _, (addr, _) in result:
        address = ipaddress.ip_address(addr)
        if address.is_global and not address.is_multicast:
            return str(address)
    return None


async def run_managed(args, *, service_factory, choose_address, companion_addresses):
    check_parent_channel()
    address = choose_address(args.listen)
    companions = companion_addresses(address)
    bracketed = f'[{address}]' if ':' in address else address
    lan = f'https://{bracketed}:{args.port}'
    wan = public_origin(args.wan, address, allowed_v6=companions)
    if not wan and ipaddress.ip_address(address).is_global:
        wan = lan
    wan_host = urlsplit(wan).hostname if wan else None
    try:
        ipaddress.ip_address(wan_host)
        public_host = None
    except (ValueError, TypeError):
        public_host = wan_host if ':' not in address else None
    active_companion_lan = ''
    try:
        devices = list_virtual_outputs()
    except (MicrophoneError, OSError):
        devices = []
    audio = next((d for d in devices if d.startswith('CABLE Input (')), None)
    if not audio and len(devices) == 1:
        audio = devices[0]
    sink = VirtualCableSink(audio) if audio else None
    identity = HostIdentity(args.state_dir)
    mapped = None
    runner = None
    error = ''
    paused = args.paused
    discovery_enabled = args.discovery
    discovery = None
    next_start = 0
    commands = asyncio.Queue()
    endpoints = dict(lan=lan, wan=wan, name=socket.gethostname(), discovery=discovery_enabled)

    async def refresh_mapping():
        nonlocal mapped
        while public_host:
            mapped = await resolve_public(public_host)
            await asyncio.sleep(60)

    def session(stun_url=None):
        return DirectSession(bind_ip=address, media_port=args.media_port, public_ip=mapped,
                             stun_url=stun_url,
                             secondary=companions if stun_url and active_companion_lan else (),
                             bitrate_kbps=identity.data['bitrate'], audio_sink=sink,
                             on_bitrate=lambda v: identity.update('bitrate', v))

    def turbo_session():
        return NativeTurboSession(bind_ip=address, audio_sink=sink, bitrate_kbps=identity.data['bitrate'],
                                  on_bitrate=lambda v: identity.update('bitrate', v))

    service = service_factory(identity, session, notify=lambda _: None, endpoints=endpoints,
                      make_turbo_session=turbo_session)

    from notice_memory import attach
    attach(service.notices)

    async def sync_discovery(active):
        nonlocal discovery
        now = datetime.now(timezone.utc)
        valid_identity = identity.cert.not_valid_before_utc <= now < identity.cert.not_valid_after_utc
        paired_hash = identity.data['phone'] if active and discovery_enabled and valid_identity else ''
        if discovery and discovery.pair != paired_hash:
            await discovery.stop()
            discovery = None
        if paired_hash and discovery is None:
            discovery = Discovery(service, address, lambda: session(STUN))
            discovery.start()

    def state():
        paired = bool(identity.data['phone'])
        return dict(kind='state', status=('paused' if paused else 'error' if error else
                    service.phase), paired=paired,
                    standby=bool(service.session and service.session.standby.paused),
                    standbyUntil=service.session.standby.display_until_ms if service.session else 0,
                    readerAllowed=bool(service.reader.enabled),reading=bool(service.session and service.session.standby.lane),
                    fileStage=service.session.outbox.stage if service.session else "",
                    deviceName=identity.data.get('deviceName') or ('已配对手机' if paired else ''),
                    microphone=bool(sink), lan=lan, companionLan=active_companion_lan, wan=wan, error=error,
                    discoveryStatus=(discovery.status if discovery else
                        'off' if not discovery_enabled or paused else 'unpaired' if not paired else 'unavailable'))

    async def start():
        nonlocal runner, error, next_start, active_companion_lan
        candidate = web.AppRunner(service.application(), access_log=None, shutdown_timeout=2)
        try:
            await candidate.setup()
            await web.TCPSite(candidate, address, args.port, ssl_context=identity.ssl_context()).start()
        except (OSError, RuntimeError):
            await candidate.cleanup()
            active_companion_lan = ''
            error = '无法监听所选地址。请检查网卡和端口，或关闭仍在运行的旧版 Fold Desk。'
            next_start = time.monotonic() + 12
            return
        bound_companions = []
        for comp in companions:
            try:
                await web.TCPSite(candidate, comp, args.port, ssl_context=identity.ssl_context()).start()
                bound_companions.append(comp)
            except (OSError, RuntimeError):
                pass
        if bound_companions:
            first_comp = bound_companions[0]
            comp_host = f'[{first_comp}]' if ':' in first_comp else first_comp
            active_companion_lan = f'https://{comp_host}:{args.port}'
        else:
            active_companion_lan = ''
        runner, error = candidate, ''

    async def stop():
        nonlocal runner, active_companion_lan
        service.code = None
        active_companion_lan = ''
        if runner:
            try:
                await runner.cleanup()
            finally:
                runner = None
        await service.stop_session()

    previous = None
    mapping = asyncio.create_task(refresh_mapping())
    try:
        threading.Thread(target=read_commands, args=(asyncio.get_running_loop(), commands), daemon=True).start()
        while True:
            if not paused and not runner and time.monotonic() >= next_start:
                await start()
            await sync_discovery(runner is not None and not paused)
            status = state()
            if status != previous:
                emit(status)
                previous = status
            try:
                command = await asyncio.wait_for(commands.get(), 0.8)
            except TimeoutError:
                continue
            if command == 'quit':
                break
            if command == 'qr' and runner and not identity.data['phone']:
                code = service.new_code()
                emit(dict(kind='invite', fingerprint=identity.fingerprint, code=code,
                          expiresAt=int((time.time() + 299) * 1000), **endpoints))
            elif command == 'route-qr' and runner and identity.data['phone']:
                emit(dict(kind='route', fingerprint=identity.fingerprint, **endpoints))
            elif command == 'clear':
                service.code = None
            elif command in ('reader-on','reader-off'):
                service.reader.change(command=='reader-on')
                previous=None
            elif command == 'revoke':
                await service.revoke()
            elif command in ('discovery-on', 'discovery-off'):
                discovery_enabled = command == 'discovery-on'
                endpoints['discovery'] = discovery_enabled
            elif command == 'pause':
                paused, error = True, ''
                await stop()
            elif command == 'resume':
                paused, next_start = False, 0
            elif (command == 'send-file' and service.phase == 'connected' and service.session
                  and not service.session.standby.paused):
                service.session.outbox.command({'op': 'open'})
            elif command == 'status':
                previous = None
    finally:
        await sync_discovery(False)
        mapping.cancel()
        await asyncio.gather(mapping, return_exceptions=True)
        try:
            await stop()
        finally:
            if service.notices.memory:
                service.notices.memory.close()
            identity.close()


"""FoldDesk personal Windows host. Start locally and keep its console open."""
import argparse
import asyncio
from collections import deque
import hmac
import ipaddress
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import threading
import time
import unicodedata

from aiohttp import web

from direct_identity import HostIdentity
from harness_notice import HarnessNoticeHub
from standby import StandbyAlerts
from harness_lane import Access
from phone_image import PhoneImages
from phone_video import PhoneVideos
from layout_backups import LayoutBackups


_RFC1918_V4 = (
    ipaddress.IPv4Network('10.0.0.0/8'),
    ipaddress.IPv4Network('172.16.0.0/12'),
    ipaddress.IPv4Network('192.168.0.0/16'),
)


def _address_sort_key(item):
    _, if_index, raw = item
    ip = ipaddress.ip_address(raw)
    is_v6 = 1 if ip.version != 4 else 0
    is_non_rfc1918 = 0 if (ip.version == 4 and any(ip in net for net in _RFC1918_V4)) else 1
    return (is_v6, is_non_rfc1918, if_index, raw)


def physical_interface_addresses():
    """Return active physical NIC addresses ordered with stable LAN IPv4 first."""
    command = (
        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"
        "$items=@(foreach($n in (Get-NetAdapter -Physical -ErrorAction Stop)){"
        "if($n.Status -ne 'Up'){continue};"
        "foreach($a in (Get-NetIPAddress -InterfaceIndex $n.ifIndex -AddressState Preferred)){"
        "if($a.SkipAsSource){continue};"
        "if($a.AddressFamily -eq 'IPv6' -and $a.SuffixOrigin -eq 'Random'){continue};"
        "[pscustomobject]@{name=$n.Name;ifIndex=[int]$n.ifIndex;address=$a.IPAddress}}});"
        "ConvertTo-Json -InputObject $items -Compress"
    )
    shell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    run = subprocess.run([str(shell), '-NoProfile', '-NonInteractive', '-Command', command],
                         capture_output=True, check=True, timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    items = json.loads(run.stdout.decode('utf-8-sig'))
    rows = []
    for i in items:
        ip = ipaddress.ip_address(i['address'])
        if ip.is_link_local or ip.is_loopback or ip.is_multicast or ip.is_unspecified:
            continue
        if ip.version == 6 and not ip.is_global:
            continue
        rows.append((i['name'], int(i['ifIndex']), str(ip)))
    rows.sort(key=_address_sort_key)
    return rows


def physical_addresses():
    return [(name, address) for name, _, address in physical_interface_addresses()]


def companion_addresses(primary_ip):
    """Return stable opposite-family addresses on the same physical NIC as primary_ip."""
    target = ipaddress.ip_address(primary_ip)
    if target.is_loopback:
        return []
    try:
        rows = physical_interface_addresses()
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    target_str = str(target)
    if_index = next((idx for _, idx, addr in rows if addr == target_str), None)
    if if_index is None:
        return []
    return [addr for _, idx, addr in rows
            if idx == if_index and ipaddress.ip_address(addr).version != target.version]


def choose_address(requested):
    if requested and ipaddress.ip_address(requested).is_loopback:
        return requested
    available = physical_addresses()
    if requested:
        if requested not in [addr for _, addr in available]:
            raise ValueError('请选择当前已连接的物理网卡 IP。')
        return requested
    if not available:
        raise ValueError('找不到已连接的物理网卡。')
    for index, (name, address) in enumerate(available, 1):
        print(f'  {index}. {name}   {address}')
    return available[pick(len(available), '用于直连的网卡地址')][1]


def pick(count, name):
    if count == 1:
        return 0
    while True:
        label = input(f'{name}，请输入编号 [1-{count}]：').strip()
        if label.isdecimal() and 1 <= int(label) <= count:
            return int(label) - 1


@web.middleware
async def native_request(request, handler):
    # Only the app's native, pinned TLS client participates in authorization.
    if request.headers.get('Origin') or request.headers.get('Sec-Fetch-Site'):
        raise web.HTTPForbidden(text='仅接受已配置的手机应用请求。')
    response = await handler(request)
    response.headers['Cache-Control'] = 'no-store'
    return response


async def body(request):
    if request.content_type != 'application/json':
        raise web.HTTPUnsupportedMediaType()
    try:
        async with asyncio.timeout(10):
            message = await request.json()
    except (ValueError, UnicodeError, TimeoutError):
        raise web.HTTPBadRequest(text='无效的 JSON 请求。')
    if not isinstance(message, dict):
        raise web.HTTPBadRequest()
    return message


class Service:
    def __init__(self, identity, make_session, notify=print, endpoints=None, make_turbo_session=None):
        self.identity = identity
        self.make_session = make_session
        self.make_turbo_session = make_turbo_session
        self.notify = notify
        self.endpoints = endpoints or {}
        self.code = None
        self.deadline = 0
        self.failures = deque()
        self.session = None
        self.session_id = None
        self.watcher = None
        self.notices = HarnessNoticeHub(self.identity)
        self.images = PhoneImages(self)
        self.videos = PhoneVideos(self)
        self.layouts = LayoutBackups(self)
        self.reader=Access(identity)

    def new_code(self):
        if self.identity.data['phone']:
            raise ValueError('已有配对手机。要更换，请先用 R 撤销旧手机。')
        self.code = secrets.token_hex(8).upper()
        self.deadline = time.monotonic() + 300
        self.failures.clear()
        return '-'.join(self.code[i:i+4] for i in range(0, len(self.code), 4))

    async def pair(self, request):
        msg = await body(request)
        now = time.monotonic()
        while self.failures and self.failures[0] <= now - 60:
            self.failures.popleft()
        if len(self.failures) >= 10:
            raise web.HTTPTooManyRequests(headers={'Retry-After': '60'})
        code = msg.get('code')
        if (self.identity.data['phone'] or not self.code or now >= self.deadline
                or not isinstance(code, str) or not code.isascii()
                or not hmac.compare_digest(code.strip().replace('-', '').upper(), self.code)):
            self.failures.append(now)
            raise web.HTTPForbidden(text='配对码无效或已过期。')
        token = self.identity.pair(self.device_name(msg))
        self.notices.on_pair_changed(self.identity.data['phone'])
        self.code = None
        self.notify('已配对一台手机。以后连接会使用该手机的凭据。')
        return web.json_response({'token': token, 'discovery': self.endpoints.get('discovery', False)})

    def require_phone(self, request):
        auth = request.headers.get('Authorization', '')
        if not auth.startswith('Bearer ') or not self.identity.authorize(auth[7:]):
            raise web.HTTPUnauthorized(text='手机授权无效。')

    @staticmethod
    def device_name(message):
        name = message.get('deviceName')
        if not isinstance(name, str):
            return ''
        return ''.join(c for c in name if not unicodedata.category(c).startswith('C')).strip()[:80]

    async def offer(self, request):
        self.require_phone(request)
        msg = await body(request)
        self.require_phone(request)
        return web.json_response(await self.negotiate(msg, self.make_session))

    async def retire_for_switch(self, ticket):
        # Only invoked after normal phone authentication. No queue, saved MRU or replay.
        old = self.session
        proof = getattr(old, "switch_ticket", None)
        if (not proof or not isinstance(ticket, str) or not ticket.isascii()
                or len(ticket) != 32 or not hmac.compare_digest(ticket, proof)):
            return
        old.switch_ticket = None
        await self.stop_session(old)

    async def stream(self, request):
        self.require_phone(request)
        if self.make_turbo_session is None:
            raise web.HTTPNotFound(text='此主机未启用极速原生视频通道。')
        paired_phone = self.identity.data['phone']
        await self.retire_for_switch(request.headers.get("X-FoldDesk-Switch"))
        existing = self.session
        if existing and (existing.closed.is_set() or existing.phase == 'releasing' or existing.expired):
            await self.stop_session(existing)
        if not paired_phone or self.identity.data['phone'] != paired_phone:
            raise web.HTTPUnauthorized(text='手机授权无效。')
        if self.session:
            if self.session.phase == 'connecting':
                raise web.HTTPConflict(text='电脑正在核对连接，稍后自动重试。', headers={'Retry-After': '2'})
            if self.session.phase == 'releasing':
                raise web.HTTPConflict(text='电脑正在结束上一次会话。', headers={'Retry-After': '1'})
            raise web.HTTPConflict(text='已配对手机正在使用电脑。')
        try:
            session = self.make_turbo_session()
            if hasattr(session, 'set_screen_mode'):
                session.set_screen_mode(request.headers.get('X-FoldDesk-Screen','1080'))
        except (ValueError, RuntimeError, OSError) as exc:
            self.notify(f'无法准备极速桌面会话：{exc}')
            raise web.HTTPServiceUnavailable(text='电脑端无法准备媒体设备。') from exc
        sid = secrets.token_urlsafe(24)
        self.session, self.session_id = session, sid
        if hasattr(session,'standby') and hasattr(session,'_send_json'):
            session.standby.alerts=StandbyAlerts(self.notices,session._send_json)
            session.standby.attach_reader(self.reader,session._send_json)
        self.watcher = asyncio.create_task(self.watch(session))
        name = self.device_name({'deviceName': request.headers.get('X-FoldDesk-Device', '')})
        if name and name != self.identity.data.get('deviceName'):
            try:
                self.identity.update('deviceName', name)
            except OSError:
                pass
        self.notify('已为配对手机建立极速硬件直连通道。按 X 可立即断开。')
        try:
            return await session.serve_websocket(request)
        finally:
            if self.session is session:
                await self.stop_session(session)

    async def negotiate(self, msg, make_session):
        if msg.get('type') != 'offer' or not isinstance(msg.get('sdp'), str) or not msg['sdp'].startswith('v=0'):
            raise web.HTTPBadRequest(text='无效的会话描述。')
        paired_phone = self.identity.data['phone']
        await self.retire_for_switch(msg.get("switch"))
        existing = self.session
        if existing and (existing.closed.is_set() or existing.phase == 'releasing' or existing.expired):
            await self.stop_session(existing)
        if not paired_phone or self.identity.data['phone'] != paired_phone:
            raise web.HTTPUnauthorized(text='手机授权无效。')
        if self.session:
            # A healthy, authenticated session keeps its slot. A new offer can
            # wait briefly when the phone has only left a negotiation behind.
            if self.session.phase == 'connecting':
                raise web.HTTPConflict(text='电脑正在核对连接，稍后自动重试。', headers={'Retry-After': '2'})
            if self.session.phase == 'releasing':
                raise web.HTTPConflict(text='电脑正在结束上一次会话。', headers={'Retry-After': '1'})
            raise web.HTTPConflict(text='已配对手机正在使用电脑。')
        try:
            session = make_session()
            if hasattr(session, 'set_screen_mode'):
                session.set_screen_mode(msg.get('screen','1080'))
        except (ValueError, RuntimeError, OSError) as exc:
            self.notify(f'无法准备桌面会话：{exc}')
            raise web.HTTPServiceUnavailable(text='电脑端无法准备媒体设备。') from exc
        sid = secrets.token_urlsafe(24)
        self.session, self.session_id = session, sid
        if hasattr(session,'standby') and hasattr(session,'_send'):
            session.standby.alerts=StandbyAlerts(self.notices,session._send)
            session.standby.attach_reader(self.reader,session._send)
        self.watcher = asyncio.create_task(self.watch(session))
        try:
            async with asyncio.timeout(22):
                answer = await session.answer(msg['sdp'])
            if self.session is not session or session.closed.is_set():
                raise ValueError('会话已经结束。')
        except BaseException as exc:
            if self.session is session:
                await self.stop_session(session)
            if isinstance(exc, (KeyboardInterrupt, SystemExit, asyncio.CancelledError)):
                raise
            self.notify(f'媒体协商未完成（{type(exc).__name__}）。')
            raise web.HTTPBadRequest(text='媒体协商未完成，请检查直连地址和 UDP 端口。') from exc
        name = self.device_name(msg)
        if name and name != self.identity.data.get('deviceName'):
            try:
                self.identity.update('deviceName', name)
            except OSError:
                self.notify('已建立连接，手机名称未能保存。')
        self.notify('已为配对手机建立加密媒体协商。按 X 可立即断开。')
        return {'id': sid, 'type': 'answer', 'sdp': answer, **self.endpoints}

    async def watch(self, session):
        await session.closed.wait()
        self.clear_session(session)

    def clear_session(self, session):
        if self.session is session:
            self.images.ticket = None
            self.session, self.session_id = None, None
            self.notify('手机会话已结束。')

    @property
    def phase(self):
        return self.session.phase if self.session else 'ready'

    async def close_request(self, request):
        self.require_phone(request)
        data = await body(request)
        self.require_phone(request)
        if self.session is not None:
            sid = data.get('id')
            if not isinstance(sid, str) or not sid.isascii() or not hmac.compare_digest(sid,self.session_id):
                raise web.HTTPNotFound()
            await self.stop_session()
        return web.json_response({'closed': True})

    async def stop_session(self, session=None):
        if session is None:
            session = self.session
        if session:
            await session.close()
            self.clear_session(session)

    async def revoke(self):
        self.identity.update_fields({'phone': '', 'deviceName': ''})
        self.notices.on_pair_changed('')
        self.reader.change(False)
        self.code = None
        await self.stop_session()
        self.notify('已撤销手机授权。')

    async def notice_pull(self, request):
        self.require_phone(request)
        msg = await body(request)
        self.require_phone(request)
        result = await self.notices.handle_http_pull(msg, lambda: self.require_phone(request))
        return web.json_response(result)

    async def notice_ack(self, request):
        self.require_phone(request)
        msg = await body(request)
        self.require_phone(request)
        result = await self.notices.handle_http_ack(msg)
        return web.json_response(result)

    def application(self):
        app = web.Application(client_max_size=128 * 1024, middlewares=[native_request],
                              handler_args={'keepalive_timeout': 15, 'max_field_size': 4096})
        app.add_routes([web.post('/pair', self.pair), web.post('/offer', self.offer),
                        web.get('/stream', self.stream),
                        web.post('/close', self.close_request),
                        web.post('/image/prepare', self.images.start),
                        web.post('/image/upload', self.images.upload),
                        web.post('/video/upload', self.videos.upload),
                        web.post('/layouts', self.layouts.handle),
                        web.post('/notice/pull', self.notice_pull),
                        web.post('/notice/ack', self.notice_ack)])
        self.notices.attach_app(app)
        return app


async def serve(service, address, port, commands):
    runner = web.AppRunner(service.application(), access_log=None, shutdown_timeout=3)
    await runner.setup()
    try:
        await web.TCPSite(runner, address, port, ssl_context=service.identity.ssl_context()).start()
        host = f'[{address}]' if ':' in address else address
        print(f'本机信令地址  https://{host}:{port}')
        print(f'证书 SHA-256  {service.identity.fingerprint}')
        if not service.identity.data['phone']:
            print(f'首次配对码（5 分钟内有效）  {service.new_code()}')
        print('P 生成配对码，I 查看本次直连端点，X 断开，R 撤销手机，Q 退出。输入后按回车。', flush=True)
        while True:
            cmd = await commands.get()
            if cmd == 'Q':
                break
            if cmd == 'R':
                await service.revoke()
            elif cmd == 'X':
                await service.stop_session()
            elif cmd == 'I':
                route = service.session.selected_route() if service.session else None
                print(f'主机进程 PID {os.getpid()}，监听地址 {address}。')
                if route:
                    print(json.dumps(route, ensure_ascii=False), flush=True)
                else:
                    print('还没有已建立的 ICE 路径。', flush=True)
            elif cmd == 'P':
                try:
                    print(f'新配对码（5 分钟内有效）  {service.new_code()}', flush=True)
                except ValueError as exc:
                    print(exc, flush=True)
    finally:
        await runner.cleanup()
        await service.stop_session()


def console_reader(loop, commands):
    while True:
        try:
            cmd = input().strip().upper()
        except (EOFError, OSError):
            cmd = 'Q'
        if not loop.is_closed():
            loop.call_soon_threadsafe(commands.put_nowait, cmd)
        if cmd == 'Q':
            return


async def run(args):
    from direct_media import DirectSession
    from native_stream import NativeTurboSession
    from microphone import VirtualCableSink, list_virtual_outputs, MicrophoneError
    try:
        outputs = list_virtual_outputs()
    except MicrophoneError as exc:
        outputs = []
        print(f'手机麦克风输出不可用：{exc}')
    if args.list_audio:
        print('\n'.join(outputs) if outputs else '没有已识别的虚拟音频线。')
        return
    address = choose_address(args.listen)
    audio = args.audio_device
    if audio is None and outputs and not args.non_interactive:
        for index, name in enumerate(outputs, 1):
            print(f'  {index}. {name}')
        choice = input('选择手机麦克风使用的虚拟音频线编号，仅试桌面请直接回车：').strip()
        if choice:
            if not choice.isdecimal() or not 1 <= int(choice) <= len(outputs):
                raise ValueError('无效的音频设备编号。')
            audio = outputs[int(choice) - 1]
    sink = VirtualCableSink(audio) if audio else None
    if sink is None:
        print('桌面和键鼠可用。使用手机麦克风需要配置 Windows 虚拟音频线。')
    identity = HostIdentity(args.state_dir)
    try:
        def session():
            return DirectSession(bind_ip=address, media_port=args.media_port, stun_url=args.stun,
                                 public_ip=args.public_ip, public_udp_port=args.public_udp_port,
                                 bitrate_kbps=identity.data['bitrate'], audio_sink=sink,
                                 on_bitrate=lambda value: identity.update('bitrate', value))
        def turbo_session():
            return NativeTurboSession(bind_ip=address, audio_sink=sink, bitrate_kbps=identity.data['bitrate'],
                                      on_bitrate=lambda value: identity.update('bitrate', value))
        service = Service(identity, session, make_turbo_session=turbo_session)
        commands = asyncio.Queue()
        print(f'媒体绑定 {address}，UDP {args.media_port}。')
        if not args.non_interactive:
            approve = input('按回车允许已配对手机连接此桌面，或输入 Q 退出：').strip()
            if approve.upper() == 'Q':
                return
        threading.Thread(target=console_reader, args=(asyncio.get_running_loop(), commands), daemon=True).start()
        await serve(service, address, args.port, commands)
    finally:
        identity.close()


def main():
    if sys.stdout and not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--listen', help='IPv4/IPv6 of an active physical interface, or loopback for local tests')
    parser.add_argument('--port', type=int, default=47989)
    parser.add_argument('--media-port', type=int, default=47990)
    parser.add_argument('--public-ip', help='Public IPv4 of a UDP port mapping already configured on your router')
    parser.add_argument('--public-udp-port', type=int, help='External UDP port mapped to --media-port')
    parser.add_argument('--audio-device')
    parser.add_argument('--desktop', action='store_true', help='Managed by the Fold Desk tray application over private pipes')
    parser.add_argument('--paused', action='store_true', help='Start the managed worker with network access paused')
    parser.add_argument('--discovery', action='store_true', help='Use direct public signaling only after local pairing')
    parser.add_argument('--wan', default='', help='Previously configured public HTTPS origin for paired devices')
    parser.add_argument('--list-audio', action='store_true')
    parser.add_argument('--check-permissions', action='store_true',
                        help='Check foreground desktop privileges without listening or capturing')
    parser.add_argument('--stun', help='Optional stun:host:port for discovering a public UDP mapping')
    parser.add_argument('--non-interactive', action='store_true', help='Skip the initial console selection prompt')
    parser.add_argument('--state-dir', type=Path, default=Path(os.environ['LOCALAPPDATA']) / 'FoldDesk' / 'Direct')
    args = parser.parse_args()
    if not (1 <= args.port <= 65535 and 1024 <= args.media_port <= 65535):
        parser.error('信令端口应为 1–65535，媒体端口应为 1024–65535。')
    if args.stun and (not args.stun.startswith('stun:') or any(c in args.stun for c in '@/?#')):
        parser.error('请输入 stun:host:port。')
    if args.public_udp_port is not None and (not args.public_ip or not 1 <= args.public_udp_port <= 65535):
        parser.error('公网 UDP 端口需在 1–65535 范围，并配合 --public-ip 使用。')
    if args.public_ip:
        try:
            public_ip = ipaddress.IPv4Address(args.public_ip)
            if not public_ip.is_global or public_ip.is_multicast:
                raise ValueError()
        except ValueError:
            parser.error('--public-ip 需要现有端口映射的公网单播 IPv4 地址。')
    try:
        if args.desktop:
            from desktop_worker import run_managed
            asyncio.run(run_managed(args, service_factory=Service, choose_address=choose_address,
                                    companion_addresses=companion_addresses))
            return 0
        if not args.list_audio:
            from least_privilege import prepare_foreground
            if prepare_foreground(sys.argv[1:], check_only=args.check_permissions):
                return 0
        asyncio.run(run(args))
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
        print(f'无法启动：{exc}', file=sys.stderr)
        if len(sys.argv) == 1 and sys.stdin.isatty():
            input('按回车退出。')
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

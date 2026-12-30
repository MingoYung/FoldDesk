"""Windows integration fixture for the released phone app, using real pinned TLS and WebRTC."""
import argparse
import asyncio
import ipaddress
import tempfile
from pathlib import Path
from urllib.parse import urlencode

import qrcode
from aiohttp import web
from test_direct_media import Motion, FakeAudio, FakeInput
from direct_host import Service
from direct_identity import HostIdentity
from direct_media import DirectSession


async def run(args):
    ip = ipaddress.ip_address(args.bind)
    if ip.is_unspecified or ip.is_multicast or ip.version != 4:
        raise ValueError("请选择一个具体的本机 IPv4 地址")
    with tempfile.TemporaryDirectory(prefix="fold-desk-qa-") as folder:
        identity = HostIdentity(folder)
        device, audio = FakeInput(), FakeAudio()
        clips = []

        def session():
            video = Motion()
            clips.append(video)
            return DirectSession(bind_ip=str(ip), media_port=0, video_source=video,
                                 input_device=device, audio_sink=audio)

        service = Service(identity, session, notify=lambda _: None)
        runner = web.AppRunner(service.application(), access_log=None)
        created = False
        try:
            await runner.setup()
            await web.TCPSite(runner, str(ip), 0, ssl_context=identity.ssl_context()).start()
            endpoint = f"https://{ip}:{runner.addresses[0][1]}"
            name = "Fold Desk 测试电脑"
            service.endpoints.update(name=name, lan=endpoint, wan="")
            code = service.new_code()
            uri = "folddesk://pair?" + urlencode(dict(v=1, name=name, lan=endpoint,
                                                     fp=identity.fingerprint, code=code))
            with args.qr.open("xb") as output:
                created = True
                qrcode.make(uri).save(output, format="PNG")
            print(f"测试二维码已写入 {args.qr}，五分钟有效。按 Ctrl+C 关闭测试。", flush=True)
            previous = None
            deadline = asyncio.get_running_loop().time() + args.seconds
            while asyncio.get_running_loop().time() < deadline:
                connected = bool(service.session and service.session.pc.connectionState == "connected")
                state = (bool(identity.data["phone"]), connected, len(device.events), audio.opens, audio.closes)
                if state != previous:
                    print(f"已配对={state[0]} 已连接={connected} 输入事件={state[2]} "
                          f"合成桌面帧={sum(clip.n for clip in clips)} 收音启停={state[3]}/{state[4]}", flush=True)
                    previous = state
                await asyncio.sleep(.25)
        finally:
            await service.stop_session()
            await runner.cleanup()
            identity.close()
            if created:
                args.qr.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="127.0.0.1", help="测试适配器的具体 IPv4，默认仅本机")
    parser.add_argument("--qr", required=True, type=Path, help="新建的本地 PNG 文件，退出时删除")
    parser.add_argument("--seconds", default=600, type=int, choices=range(1, 3601), metavar="1..3600")
    try:
        asyncio.run(run(parser.parse_args()))
    except KeyboardInterrupt:
        pass

"""Authenticated loopback reproduction for a phone returning without its old transport."""
import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import aiohttp
from aiohttp import web

import session_recovery as sr

ROOT = Path(__file__).resolve().parents[1]
JAVA = Path(sys.argv[1]).resolve() / 'bin'
OLD = '--old' in sys.argv
HOLD = '--hold' in sys.argv


def compile_model(tmp):
    package = ROOT / 'android-live/src/cn/folddesk/live'
    model = tmp / 'ReturningPhone.java'
    model.write_text("""package cn.folddesk.live;
public class ReturningPhone {
    public static void main(String[] args) throws Exception {
        ResumeTicket t = new ResumeTicket();
        t.record("loopback", new java.io.BufferedReader(new java.io.InputStreamReader(System.in)).readLine());
        t.pause("loopback",1000""" + ("" if OLD else ",300") + """);
        System.out.print(t.forReturn("loopback",1000+Long.parseLong(args[0])));
    }
}
""", encoding='utf-8')
    subprocess.run([JAVA/'javac.exe','-encoding','UTF-8','--release','8','-d',tmp,package/'ResumeTicket.java',model],check=True)


async def case(tmp, delay, real=False):
    port = sr.free_port()
    sandbox = tmp / str(delay)
    sandbox.mkdir()
    identity = sr.HostIdentity(sandbox)
    service = sr.Service(identity, lambda: sr.DirectSession(bind_ip='127.0.0.1', media_port=port,
                         video_source=sr.Motion(), input_device=sr.FakeInput()), notify=lambda _: None)
    runner = web.AppRunner(service.application(), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
    url = f'https://127.0.0.1:{runner.addresses[0][1]}'
    pin = aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
    peers = []
    try:
        async with aiohttp.ClientSession(trust_env=False) as client:
            async def post(path, data):
                async with client.post(url + path, ssl=pin, json=data) as r:
                    return r.status, await r.json() if r.ok else None, r.headers.get("Retry-After")

            _, pair, _ = await post('/pair', {'code': service.new_code()})
            client.headers['Authorization'] = 'Bearer ' + pair['token']
            first, ctl, data = await sr.phone()
            peers.append(first)
            packets = []
            @ctl.on('message')
            def receive(msg):
                packets.append(json.loads(msg))
            _, answer, _ = await post('/offer', data)
            await first.setRemoteDescription(sr.RTCSessionDescription(answer['sdp'], 'answer'))
            await sr.wait_for(lambda: ctl.readyState == 'open' and service.phase == 'connected')
            ctl.send(json.dumps({'type':'ping'}))
            await sr.wait_for(lambda: any('switch' in msg for msg in packets))
            proof = next(m['switch'] for m in packets if 'switch' in m)
            second, control, offer = await sr.phone()
            peers.append(second)
            old = service.session
            assert (await post('/offer', offer))[0] == 409 and service.session is old
            ctl.send(json.dumps(dict(type='standby', id=1, seconds=300)))
            await sr.wait_for(lambda: old.standby.paused and any(m.get('paused') for m in packets))
            if real:
                print('Standby started, real wait',delay,'ms',flush=True)
                await asyncio.sleep(delay / 1000)
            assert old.standby.paused and not old.expired
            assert (await post('/offer',dict(offer,switch='z'*32)))[0] == 409 and service.session is old
            value = subprocess.run([JAVA/'java.exe','-cp',tmp,'cn.folddesk.live.ReturningPhone',str(delay)],
                                   input=proof.encode(),capture_output=True,check=True).stdout.decode()
            if value:
                offer['switch'] = value
            start = time.monotonic()
            code, result, retry = await post('/offer', offer)
            print('return ms', delay, 'valid proof', bool(value), 'HTTP', code, 'retry', retry, flush=True)
            if OLD and delay >= 45000:
                assert code == 409 and not retry and not value and service.session is old
                return
            assert code == 200 and old.closed.is_set() and value
            await second.setRemoteDescription(sr.RTCSessionDescription(result['sdp'], 'answer'))
            await sr.wait_for(lambda: control.readyState == 'open' and service.phase == 'connected')
            assert (await post('/offer',offer))[0]==409
            assert (await post('/close',{'id':answer['id']}))[0]==404
            print('PASS new control open, protected against replay and stale close, ms',round((time.monotonic()-start)*1000))
    finally:
        await service.stop_session()
        await asyncio.gather(*(peer.close() for peer in peers))
        await runner.cleanup()
        identity.close()


async def main():
    with tempfile.TemporaryDirectory() as d:
        tmp=Path(d)
        compile_model(tmp)
        for delay in ([65000] if HOLD else [20000,45000,90000,298000]):
            await case(tmp,delay,HOLD)


if __name__=='__main__':
    asyncio.run(main())

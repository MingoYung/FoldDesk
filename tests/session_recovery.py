"""Verify abandoned sessions and bounded shutdown on one real loopback UDP port."""
import asyncio
import json
from pathlib import Path
import sys
import tempfile
import time

import aiohttp
from aiohttp import web
from aiortc import RTCBundlePolicy, RTCConfiguration, RTCPeerConnection, RTCSessionDescription

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'host'))
from direct_host import Service
from direct_identity import HostIdentity
from direct_media import CONTROL_IDLE, HANDSHAKE_IDLE, SHUTDOWN_LIMIT, DirectSession, bind_gatherer
from test_direct_media import Motion, FakeInput, free_port, wait_for


async def phone():
    pc = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
    pc.addTransceiver('video', direction='recvonly')
    control = pc.createDataChannel('control')
    bind_gatherer(pc.sctp.transport.transport.iceGatherer, '127.0.0.1', 0, None, None)
    await pc.setLocalDescription(await pc.createOffer())
    return pc, control, {'type': 'offer', 'sdp': pc.localDescription.sdp}


async def verify(folder):
    port = free_port()
    identity = HostIdentity(folder)
    service = Service(identity, lambda: DirectSession(bind_ip='127.0.0.1', media_port=port,
                      video_source=Motion(), input_device=FakeInput()), notify=lambda _: None)
    runner = web.AppRunner(service.application(), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
    origin = f'https://127.0.0.1:{runner.addresses[0][1]}'
    pin = aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
    peers = []
    try:
        async with aiohttp.ClientSession(trust_env=False) as client:
            async def post(path, payload, token=None):
                headers = {'Authorization': 'Bearer ' + token} if token else {}
                async with client.post(origin + path, ssl=pin, headers=headers, json=payload) as response:
                    result = await response.json() if response.ok else await response.text()
                    return response.status, result, response.headers.get('Retry-After')

            _, pair, _ = await post('/pair', {'code': service.new_code()})
            token = pair['token']
            abandoned, _, offer = await phone()
            peers.append(abandoned)
            status, discarded, _ = await post('/offer', offer, token)
            assert status == 200 and service.phase == 'connecting'
            waiting, channel, offer = await phone()
            peers.append(waiting)
            status, _, retry = await post('/offer', offer, token)
            assert status == 409 and retry == '2'
            start = time.monotonic()
            await wait_for(lambda: service.phase == 'ready', HANDSHAKE_IDLE + 2)
            assert time.monotonic() - start <= HANDSHAKE_IDLE + 2

            status, entered, _ = await post('/offer', offer, token)
            assert status == 200
            await waiting.setRemoteDescription(RTCSessionDescription(entered['sdp'], 'answer'))
            await wait_for(lambda: channel.readyState == 'open' and service.phase == 'connected')
            channel.send(json.dumps({'type': 'ping'}))
            assert (await post('/close', {'id': discarded['id']}, token))[0] == 404
            duplicate, _, duplicate_offer = await phone()
            peers.append(duplicate)
            status, _, retry = await post('/offer', duplicate_offer, token)
            assert status == 409 and retry is None and service.phase == 'connected'
            print('Abandoned answer expired, same UDP port accepted reconnect, active control kept its slot.')

            # A disconnecting client can cancel its HTTP wait while media is
            # stopping. Stall only the isolated teardown dependency.
            active = service.session
            normal_drain = active._drain
            started = asyncio.Event()
            async def pending_drain():
                started.set()
                await asyncio.Event().wait()
            active._drain = pending_drain
            channel.send(json.dumps({'type': 'disconnect'}))
            await asyncio.wait_for(started.wait(), 3)
            waiter = asyncio.create_task(service.stop_session(active))
            await asyncio.sleep(0)
            waiter.cancel()
            await asyncio.gather(waiter, return_exceptions=True)
            assert service.phase == 'releasing'
            await wait_for(lambda: service.phase == 'ready', SHUTDOWN_LIMIT + 1)
            status, _, _ = await post('/offer', duplicate_offer, token)
            assert status == 200
            await normal_drain()
            await wait_for(lambda: service.phase == 'ready', HANDSHAKE_IDLE + 2)
            assert service.session_id is None
            print('Caller cancellation left cleanup running, stuck teardown released UDP, and another offer succeeded.')

            silent, channel, offer = await phone()
            peers.append(silent)
            status, response, _ = await post('/offer', offer, token)
            assert status == 200
            await silent.setRemoteDescription(RTCSessionDescription(response['sdp'], 'answer'))
            await wait_for(lambda: channel.readyState == 'open' and service.phase == 'connected')
            await wait_for(lambda: service.phase == 'ready', CONTROL_IDLE + 2)
            print('A peer with no further control heartbeat released the slot within the configured idle deadline.')
    finally:
        await service.stop_session()
        await asyncio.gather(*(pc.close() for pc in peers), return_exceptions=True)
        await runner.cleanup()
        identity.close()


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        asyncio.run(verify(folder))

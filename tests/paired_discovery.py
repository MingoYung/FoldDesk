"""One paired phone, four normal FD2 calls, in-process Peer signaling and loopback DTLS/VP8."""
import asyncio
import base64
import hashlib
import ipaddress
import json
from pathlib import Path
import secrets
import socket
import sys
import tempfile
import time
from types import SimpleNamespace


def only_loopback(event, args):
    if event in ('socket.connect', 'socket.bind', 'socket.sendto'):
        address = args[1]
        if not isinstance(address, tuple):
            raise PermissionError('QA only accepts local IP connections')
        host = address[0]
    elif event in ('socket.getaddrinfo', 'socket.gethostbyname', 'socket.gethostbyaddr'):
        host = args[0]
    else:
        return
    if isinstance(host, bytes):
        host = host.decode('ascii')
    if host is None or host == 'localhost':
        return
    try:
        allowed = ipaddress.ip_address(host).is_loopback
    except ValueError:
        allowed = False
    if not allowed:
        raise PermissionError('QA only accepts loopback IPs, without external DNS')


sys.addaudithook(only_loopback)
import aiohttp
from aiohttp import web
from aiortc import RTCBundlePolicy, RTCConfiguration, RTCPeerConnection, RTCSessionDescription

HOST_DIR = Path(__file__).resolve().parents[1] / 'host'
sys.path.insert(0, str(HOST_DIR))
from direct_host import Service
from direct_identity import HostIdentity
from direct_media import DirectSession, bind_gatherer
from discovery import Discovery, PairChannel, PROOF, attach_sdp, public_sdp
sys.path.insert(0, str(HOST_DIR.parent / 'tests'))
from test_direct_media import FakeAudio, FakeInput, Motion, free_port, wait_for


def local_session():
    return DirectSession(bind_ip='127.0.0.1', media_port=free_port(), stun_url=None,
                         video_source=Motion(), input_device=FakeInput(), audio_sink=FakeAudio())


class LocalRendezvous:
    def __init__(self):
        self.inbox = asyncio.Queue()
        self.outbox = asyncio.Queue()

    async def receive_json(self):
        return {'type': 'OPEN'}

    async def receive(self, timeout):
        return await asyncio.wait_for(self.inbox.get(), timeout)

    async def send_json(self, value):
        if value['type'] != 'HEARTBEAT':
            await self.outbox.put(value)


async def sample_video(track, control):
    samples = []
    for rate in (500, 1500, 3000):
        control.send(json.dumps({'type':'bitrate', 'kbps':rate}))
        start = next_heartbeat = time.monotonic()
        frames = 0
        while time.monotonic() - start < 20:
            if time.monotonic() >= next_heartbeat:
                control.send(json.dumps({'type':'ping'}))
                next_heartbeat = time.monotonic() + 2
            frame = await asyncio.wait_for(track.recv(), 4)
            assert frame.width > 0 and frame.height > 0
            frames += 1
        samples.append({'kbps':rate,'frames':frames,'durationSeconds':round(time.monotonic()-start,2)})
    return samples


async def verify(folder, sustained=False):
    identity = HostIdentity(folder)
    decoded_frames, samples = 0, []
    service = Service(identity, local_session, notify=lambda _: None, endpoints={'discovery': True})
    runner = web.AppRunner(service.application(), access_log=None)
    await runner.setup()
    receiver = None
    try:
        await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
        url = 'https://127.0.0.1:' + str(runner.addresses[0][1])
        pin = aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
        async with aiohttp.ClientSession(trust_env=False) as client:
            async with client.post(url + '/pair', ssl=pin, json={'code': service.new_code(), 'deviceName': 'QA phone'}) as reply:
                assert reply.status == 200
                paired = await reply.json()
                token = paired['token']
                assert paired['discovery'] is True
        key = PairChannel(hashlib.sha256(token.encode('ascii')).hexdigest(), identity.fingerprint)
        host = Discovery(service, '127.0.0.1', local_session)
        phone = 'fdp-' + secrets.token_hex(16)
        seq = 0
        for phase in range(2):
            wire = LocalRendezvous()
            receiver = asyncio.create_task(host.connected(wire))
            for _ in range(2):
                seq += 1
                call = 'fdc-' + secrets.token_hex(16)
                pc = RTCPeerConnection(RTCConfiguration(iceServers=[], bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
                pc.addTransceiver('video', direction='recvonly')
                control = pc.createDataChannel('control')
                tracks, responses = [], []
                pc.on('track', tracks.append)
                control.on('message', lambda raw: responses.append(json.loads(raw)))
                bind_gatherer(pc.sctp.transport.transport.iceGatherer, '127.0.0.1', 0, None, None)
                try:
                    await pc.setLocalDescription(await pc.createOffer())
                    sdp = pc.localDescription.sdp
                    data = {'type':'offer', 'sdp':sdp, 'seq':seq, 'issued':int(time.time()), 'token':token}
                    nonce = secrets.token_bytes(12)
                    box = key.phone_key.encrypt(nonce, json.dumps(data).encode('utf-8'), key.context(phone, call, 'offer'))
                    pub = attach_sdp(sdp, base64.b64encode(nonce + box).decode('ascii'))
                    assert pub.index(PROOF) < pub.index('m=') and pub.count(PROOF) == 1
                    packet = {'type':'OFFER','src':phone,'payload':{'type':'media','connectionId':call,
                              'sdp':{'type':'offer','sdp':pub}}}
                    wire_data = json.dumps(packet)
                    assert token not in wire_data and '127.0.0.1' not in wire_data and identity.fingerprint not in wire_data
                    await wire.inbox.put(SimpleNamespace(type=aiohttp.WSMsgType.TEXT, data=wire_data))
                    reply = await asyncio.wait_for(wire.outbox.get(), 8)
                    assert reply['dst'] == phone and reply['type'] == 'ANSWER'
                    outer = reply['payload']['sdp']['sdp']
                    assert outer.index(PROOF) < outer.index('m=') and 'a=candidate:' not in outer
                    field, = [line[len(PROOF):] for line in outer.splitlines() if line.startswith(PROOF)]
                    raw = base64.b64decode(field, validate=True)
                    answer = json.loads(key.host_key.decrypt(raw[:12], raw[12:], key.context(phone,call,'answer')))
                    assert answer['type'] == 'answer' and answer['seq'] == seq
                    assert public_sdp(answer['sdp']) == public_sdp(outer)
                    assert answer['id'] == service.session_id and identity.data['discoveryCounter'] == seq
                    await pc.setRemoteDescription(RTCSessionDescription(answer['sdp'], 'answer'))
                    await wait_for(lambda: len(tracks) > 0 and control.readyState == 'open')
                    frame = await asyncio.wait_for(tracks[0].recv(), 4)
                    assert frame.width == 896 and frame.height == 512
                    decoded_frames += 1
                    route = service.session.selected_route()
                    assert route['localAddress'] == route['remoteAddress'] == '127.0.0.1'
                    assert route['protocol'] == 'udp'
                    control.send(json.dumps({'type':'ping'}))
                    await wait_for(lambda: any(r.get('microphone') == 'off' for r in responses))
                    if sustained and seq == 4:
                        samples = await sample_video(tracks[0], control)
                    control.send(json.dumps({'type':'disconnect'}))
                    await wait_for(lambda: service.session is None)
                finally:
                    await pc.close()
            assert host.status == 'ready'
            await wire.inbox.put(SimpleNamespace(type=aiohttp.WSMsgType.CLOSE, data=None))
            try:
                await receiver
            except OSError:
                pass
            else:
                raise AssertionError('Closed local signaling link was not reported')
            receiver = None
            if phase == 0:
                # On ordinary restart, preserve the last accepted sequence without printing its identity.
                identity.close()
                identity = HostIdentity(folder)
                assert identity.data['discoveryCounter'] == seq and identity.authorize(token)
                service.identity = identity
                host = Discovery(service, '127.0.0.1', local_session)
        await service.revoke()
        assert not host.current() and not identity.authorize(token) and not identity.data['phone']
        assert token.encode('ascii') not in identity.path.read_bytes()
        assert b'PRIVATE KEY' not in identity.path.read_bytes()
        fingerprint = identity.fingerprint
    finally:
        if receiver is not None:
            receiver.cancel()
            await asyncio.gather(receiver, return_exceptions=True)
        await service.stop_session()
        await runner.cleanup()
        identity.close()
    reopened = HostIdentity(folder)
    try:
        assert reopened.fingerprint == fingerprint and not reopened.authorize(token)
    finally:
        reopened.close()
    assert decoded_frames == 4
    return decoded_frames, samples


async def main():
    started = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix='fold-desk-discovery-isolated-') as folder:
        sustained = '--sustained' in sys.argv
        async with asyncio.timeout(110 if sustained else 45):
            decoded, samples = await verify(folder, sustained)
    print(json.dumps({'ok': True, 'protocol':'FD2', 'authorizedPhones': 1, 'serialNormalSessions': 4,
                      'simulatedRendezvousReopen': 1, 'realHttpsPairing': 'loopback',
                      'directVp8FramesDecoded': decoded + sum(s['frames'] for s in samples),
                      'qualitySamples':samples, 'controlDisconnects': 4, 'persistentCounter': True,
                      'media': 'generated frames over real WebRTC/UDP', 'network': 'loopback-only',
                      'revocationPersisted': True, 'seconds': round(time.perf_counter() - started, 3)}))


if __name__ == '__main__':
    asyncio.run(main())

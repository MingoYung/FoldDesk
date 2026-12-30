"""Loopback only. Exercise Windows UDP close with the last send still pending."""
import asyncio
import socket
import sys
import time

from aiortc import RTCIceGatherer

import session_recovery as sr


async def pending_send(address, family, count):
    gatherer = RTCIceGatherer(iceServers=[])
    sr.bind_gatherer(gatherer, address, 0, None, None)
    await gatherer.gather()
    protocol, = gatherer._connection._protocols
    port = protocol.local_candidate.port
    with socket.socket(family, socket.SOCK_DGRAM) as receiver:
        receiver.bind((address, 0))
        for i in range(count):
            if i:
                gatherer = RTCIceGatherer(iceServers=[])
                sr.bind_gatherer(gatherer, address, port, None, None)
                await gatherer.gather()
                protocol, = gatherer._connection._protocols
            async def send_then_close():
                await protocol.send_data(b"last", receiver.getsockname()[:2])
                await gatherer._connection.close()

            close = asyncio.create_task(send_then_close())
            done, _ = await asyncio.wait([close], timeout=.65)
            if not done:
                protocol.transport.abort()
                await asyncio.wait_for(close, 1)
                raise AssertionError(f"UDP {address} close hung after the last packet, round {i+1}")
            close.result()
            with socket.socket(family, socket.SOCK_DGRAM) as probe:
                probe.bind((address, port))
    print('PASS', address, count, 'pending sends, closes and immediate rebinds', flush=True)


async def repeat_idle(count):
    port = sr.free_port()
    elapsed = []
    for i in range(count):
        phone, control, offer = await sr.phone()
        host = sr.DirectSession(bind_ip='127.0.0.1', media_port=port,
                                video_source=sr.Motion(), input_device=sr.FakeInput())
        try:
            answer = await host.answer(offer["sdp"])
            await phone.setRemoteDescription(sr.RTCSessionDescription(answer, 'answer'))
            await sr.wait_for(lambda: control.readyState == 'open' and host.phase == 'connected')
            host._expires = time.monotonic() - .01
            start = time.monotonic()
            await asyncio.wait_for(host.closed.wait(), 3)
            elapsed.append(time.monotonic() - start)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
                probe.bind(('127.0.0.1', port))
        finally:
            await host.close()
            await phone.close()
    print('PASS', count, 'real RTC idle expirations with immediate rebind. Max including watchdog',
          round(max(elapsed), 3), 's')


async def run():
    count = 64 if '--stress' in sys.argv else 4
    await pending_send('127.0.0.1', socket.AF_INET, count)
    if socket.has_ipv6:
        await pending_send('::1', socket.AF_INET6, count)
    await repeat_idle(64 if '--stress' in sys.argv else 3)


if __name__ == '__main__':
    asyncio.run(run())

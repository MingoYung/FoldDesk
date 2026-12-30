"""Exercise the real TLS listener, state and single-phone controls using a fake media session."""
import asyncio
import json
from pathlib import Path
import ssl
import sys
import tempfile

import aiohttp
from aiohttp import web

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'host'))
from direct_host import Service
from direct_identity import HostIdentity


class SyntheticSession:
    def __init__(self):
        self.closed = asyncio.Event()
        self.phase = 'connected'
        self.expired = False

    async def answer(self, sdp):
        if sdp == 'v=0 invalid':
            raise ValueError()
        return 'v=0 test-answer'

    async def close(self):
        self.closed.set()


async def check(folder):
    identity = HostIdentity(folder)
    service = Service(identity, SyntheticSession, notify=lambda _: None)
    runner = web.AppRunner(service.application(), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
    url = f'https://127.0.0.1:{runner.addresses[0][1]}'
    pin = aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))
    code = service.new_code()
    try:
        async with aiohttp.ClientSession(trust_env=False) as client:
            async def post(path, msg, headers=None):
                async with client.post(url + path, ssl=pin, json=msg, headers=headers) as response:
                    text = await response.text()
                    return response.status, json.loads(text) if response.status == 200 else text
            try:
                await client.post(url + '/pair', ssl=aiohttp.Fingerprint(bytes(32)), json={'code': code})
            except aiohttp.ServerFingerprintMismatch:
                pass
            else:
                raise AssertionError('Mismatched host pin was accepted')
            assert (await post('/pair', {'code': code}, {'Origin': 'https://example.test'}))[0] == 403
            assert (await post('/offer', {'type':'offer','sdp':'v=0'}))[0] == 401
            assert (await post('/pair', {'code': 'wrong'}))[0] == 403
            service.deadline = 0
            assert (await post('/pair', {'code': code}))[0] == 403
            code = service.new_code()
            for _ in range(10):
                assert (await post('/pair', {'code': 'wrong'}))[0] == 403
            assert (await post('/pair', {'code': code}))[0] == 429
            code = service.new_code()
            status, info = await post('/pair', {'code':code})
            assert status == 200
            token = info['token']
            header = {'Authorization':'Bearer ' + token}
            assert (await post('/pair', {'code':code}))[0] == 403
            assert (await post('/offer', {'type':'offer','sdp':'v=0 invalid'}, header))[0] == 400
            offer = {'type':'offer','sdp':'v=0 test'}
            result = await asyncio.gather(post('/offer', offer, header), post('/offer', offer, header))
            assert sorted(x[0] for x in result) == [200,409]
            sid = next(info['id'] for status, info in result if status == 200)
            assert (await post('/close', {'id':'not-the-session'}, header))[0] == 404
            assert (await post('/close', {'id':sid}, header))[0] == 200
            assert (await post('/offer', offer, header))[0] == 200
            session = service.session
            await service.revoke()
            assert session.closed.is_set()
            assert (await post('/offer', offer, header))[0] == 401
            assert token.encode() not in identity.path.read_bytes()
            assert b'PRIVATE KEY' not in identity.path.read_bytes()
    finally:
        await runner.cleanup()
        identity.close()
    reopened = HostIdentity(folder)
    try:
        assert reopened.fingerprint == identity.fingerprint and not reopened.authorize(token)
    finally:
        reopened.close()
    print('PASS pinned TLS, DPAPI identity, origin, OTP expiry/limit/single use, '
          'exclusive session, negotiation recovery, revocation and persistence')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as folder:
        asyncio.run(check(folder))

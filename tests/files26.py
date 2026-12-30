"""Exercise the local file picker, consent and saved acknowledgements in isolation."""
import asyncio
import base64
import hashlib
from pathlib import Path
import shutil
import sys
import uuid
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'host'))
from phone_receive import LIMIT, Outbox, request_choice

async def verify(folder):
    exe=Path(shutil.copyfile(Path(sys.argv[1]).resolve(),folder/'TestSelect.exe'))
    source=folder/'全角，标点 · test.bin'
    async def pick():
        return await request_choice(exe)

    async def reject():
        assert await pick() is None

    async def stream(size):
        with source.open('wb') as f:
            if size:
                f.write(bytes(range(251))[:size])
                f.truncate(size)
                f.seek(size-1)
                f.write(b'!')
        count = pos = 0
        digest = hashlib.sha256()
        key = None

        async def receive(msg):
            nonlocal count, pos, key
            op=msg['op']
            if op=='choosing':
                key=msg['id']
            assert msg['id']==key
            if op=='offer':
                assert msg['name']==source.name and msg['size']==size
                out.command(dict(op='next', id='0'*32, at=0))
                assert out.answers.empty()
                out.command(dict(op='next', id=key, at=0))
            elif op=='part':
                assert msg['at']==pos
                chunk=base64.b64decode(msg['data'], validate=True)
                digest.update(chunk)
                count+=1
                pos+=len(chunk)
                if msg['wait']:
                    out.command(dict(op='next', id=key, at=pos))
            elif op=='end':
                assert msg['sha']==digest.hexdigest() and msg['size']==pos==size
            else:
                assert op=='choosing'

        out=Outbox(receive, pick)
        out.command(dict(op='open'))
        await out.job
        assert out.stage=='sent' and out.receipt==key and out.job is None
        with source.open('rb') as f:
            assert hashlib.file_digest(f,'sha256').digest()==digest.digest()
        out.command(dict(op='saved',id='a'))
        assert out.stage=='sent'
        out.command(dict(op='saved',id=key))
        assert out.stage=='saved' and out.receipt is None
        out.command(dict(op='cancel',id=key))
        assert out.stage=='saved'
        await out.close()
        print('PASS',size,'bytes',count,'parts, verified digest, consent and receipt')

    for size in (0, 1, 36865, LIMIT):
        await stream(size)
    with source.open('r+b') as f:
        f.truncate(LIMIT+1)
    await reject()
    source.write_bytes(b'xyz')
    for fixture in ('fake.lnk','cancel.fixture'):
        path=folder/fixture
        path.touch()
        await reject()
        path.unlink()
    (folder/'subfolder').mkdir()
    await reject()
    (folder/'subfolder').rmdir()
    test,name,size=await pick()
    try:
        assert name==source.name and size==3
        try:
            await asyncio.wait_for(test.proc.stdout.read(1),.18)
        except asyncio.TimeoutError:
            pass
        else:
            raise AssertionError('received data before user consent')
    finally:
        await test.close()
    print('PASS rejected oversized, folder, link, cancellation and confirmed no pre-consent bytes')
    with source.open('wb') as f:
        f.truncate(2*1024*1024)
    packets=[]
    def partial(packet):
        packets.append(packet['op'])
        if packet['op']=='offer':
            box.command(dict(op='next',id=packet['id'],at=0))
        elif packet['op']=='part' and packet['wait']:
            box.suspend()
    box=Outbox(partial,pick)
    box.command(dict(op='open'))
    await asyncio.wait_for(asyncio.gather(box.job,return_exceptions=True),6)
    assert packets.count('part')==8 and 'end' not in packets and box.stage=='cancelled'
    await box.close()
    print('PASS cancel during 2 MiB transfer closes the picker and pipe before another window')
    source.write_bytes(b'xyz')
    seen=[]
    out=Outbox(seen.append,pick)
    out.command(dict(op='open'))
    out.suspend()
    await asyncio.gather(out.job,return_exceptions=True)
    assert out.stage=='cancelled' and not seen
    out.command(dict(op='open'))
    for _ in range(200):
        if out.stage=='confirming':break
        await asyncio.sleep(.025)
    assert [m['op'] for m in seen]==['choosing','offer']
    out.command(dict(op='cancel',id=out.key))
    await asyncio.gather(out.job,return_exceptions=True)
    assert out.stage=='cancelled'
    out.command(dict(op='open'))
    out.command(dict(op='open'))
    for _ in range(240):
        if out.stage=='confirming':
            break
        await asyncio.sleep(.025)
    assert [m['op'] for m in seen]==['choosing','offer']*2
    out.command(dict(op='next',id=out.key,at=1))
    await out.job
    assert seen[-1]['op']=='error' and out.receipt is None
    await out.close()
    print('PASS reject invalid paths, cap+1, early cancel, fast reopen, duplicate click, no consent, offset error')

# A Windows 0700 temporary directory created by an elevated admin is intentionally
# inaccessible to the restricted child. Inherit the local build folder permissions.
tmp=Path(sys.argv[1]).resolve().parent/('choice-'+uuid.uuid4().hex)
tmp.mkdir()
try:
    asyncio.run(verify(tmp))
finally:
    for name in ['TestSelect.exe','全角，标点 · test.bin','fake.lnk','cancel.fixture']:
        for retry in range(40):
            try:
                (tmp/name).unlink(missing_ok=True)
                break
            except PermissionError:
                if retry==39:raise
                time.sleep(.05)
    if (tmp/'subfolder').exists():
        (tmp/'subfolder').rmdir()
    tmp.rmdir()

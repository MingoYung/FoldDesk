"""Check release PairChannel against host without a network. Run with the JDK 17 home and org.json jar arguments."""
import asyncio, hashlib, json, os, secrets, subprocess, sys, tempfile
from pathlib import Path
from types import SimpleNamespace
tests=Path(__file__).resolve().parent
src=tests.parent/'android-live/src/cn/folddesk/live'
sys.path.insert(0,str(tests.parent/'host'))
from discovery import Discovery
from harness_notice import HarnessNoticeHub

async def run(work,jdk,jar):
    flags=getattr(subprocess,'CREATE_NO_WINDOW',0)
    subprocess.run([jdk/'bin/javac','-encoding','UTF-8','-cp',jar,'-d',work,src/'PinnedHttps.java',src/'PairChannel.java',tests/'PairInterop19.java'],check=True,creationflags=flags)
    token=secrets.token_hex(32)
    identity=SimpleNamespace(data={'phone':hashlib.sha256(token.encode()).hexdigest()},fingerprint='ab'*32)
    hub=HarnessNoticeHub(identity,enable_ipc=False)
    host=Discovery(SimpleNamespace(identity=identity,notices=hub),None,lambda: (_ for _ in ()).throw(AssertionError('desktop started')))
    host.status='ready'
    await hub._handle_publish(dict(event='ask',source="Codex",title='fake-private',body='fake-private',taskId='fake-private',stage='fake-private',waitSeconds=0))
    proc=await asyncio.create_subprocess_exec(jdk/'bin/java','-cp',str(work)+os.pathsep+str(jar),'cn.folddesk.live.PairInterop19',
        stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE,creationflags=flags)
    try:
        proc.stdin.write((token+'\n').encode())
        for op in ['hello','poll','ack']:
            packet=json.loads(await asyncio.wait_for(proc.stdout.readline(),5))
            assert packet['dst']==host.channel.host
            reply=await asyncio.wait_for(host.message(packet),3)
            assert reply and reply['dst']==packet['src']
            reply['src']=host.channel.host
            proc.stdin.write((json.dumps(reply)+'\n').encode())
            await proc.stdin.drain()
        assert await asyncio.wait_for(proc.wait(),5)==0 and not hub._pending and host.owned_session is None
        print('PASS Java PairChannel to Python Discovery through pipes: hello, filtered ask, ack, no desktop')
    finally:
        proc.stdin.close()
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as w:asyncio.run(run(Path(w),Path(sys.argv[1]).resolve(),Path(sys.argv[2]).resolve()))

"""Exercise real JVM TLS probes against two local identities and one stalled socket."""
import asyncio
import os
from pathlib import Path
import sys
import tempfile
from aiohttp import web
from aiohttp.test_utils import TestServer

root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'host'))
from direct_identity import HostIdentity

async def main():
    jdk=Path(sys.argv[1]).resolve()/'bin'
    jar=Path(sys.argv[2]).resolve()
    src=root/'android-live/src/cn/folddesk/live'
    with tempfile.TemporaryDirectory() as folder:
        tmp=Path(folder)
        units=['PinnedHttps','ComputerProfile','DirectRoutes','SignalSockets','RouteRace','NoticeRecovery','NoticeLabel']
        compiler=await asyncio.create_subprocess_exec(str(jdk/'javac.exe'),'-encoding','UTF-8','--release','8','-cp',str(jar),'-d',folder,
            *(str(src/(x+'.java')) for x in units),str(root/'tests/RouteRace27.java'),str(root/'tests/NoticeLabelTest.java'))
        assert await compiler.wait()==0
        cp=folder+os.pathsep+str(jar)
        java=[str(jdk/'java.exe'),'-ea','-cp',cp]
        checks=await asyncio.create_subprocess_exec(*java,'cn.folddesk.live.NoticeLabelTest')
        assert await checks.wait()==0
        good,bad=HostIdentity(tmp/'good'),HostIdentity(tmp/'other')
        servers=[TestServer(web.Application(),host='127.0.0.1') for _ in range(2)]
        async def wait(reader,writer):
            try:
                await asyncio.wait_for(reader.read(),8)
            except (ConnectionError,asyncio.TimeoutError):
                pass
            finally:
                writer.close()
        block=await asyncio.start_server(wait,'127.0.0.1',0)
        try:
            for s,peer in zip(servers,[good,bad]):
                await s.start_server(ssl=peer.ssl_context())
            urls=['https://127.0.0.1:'+str(port) for port in [servers[0].port,servers[1].port,block.sockets[0].getsockname()[1]]]
            run=await asyncio.create_subprocess_exec(*java,'cn.folddesk.live.RouteRace27',*urls,good.fingerprint)
            assert await asyncio.wait_for(run.wait(),35)==0
        finally:
            block.close()
            await block.wait_closed()
            for s in servers:await s.close()
            good.close()
            bad.close()

if __name__=='__main__':asyncio.run(main())

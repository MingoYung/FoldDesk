"""Run on Windows with an isolated, temporary host, JDK17 and ffmpeg."""
import asyncio, sys, tempfile, hashlib, json, subprocess, struct, io, ssl
from pathlib import Path
from types import SimpleNamespace
import av, aiohttp
from aiohttp.test_utils import TestServer
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'host'))
from direct_host import Service
from direct_identity import HostIdentity
from phone_video import video_extension, file_drop, deliver_video
from unittest.mock import patch

async def check(jdk):
    with tempfile.TemporaryDirectory() as working:
        p=Path(working)
        j=ROOT/'android-live/src/cn/folddesk/live'
        subprocess.run([jdk/'javac','-encoding','UTF-8','-d',p,ROOT/'tests/VideoWire.java',
                        j/'PinnedHttps.java',j/'DesktopAvc.java'],check=True)
        pro=[str(jdk/'java'),'-cp',str(p),'cn.folddesk.live.VideoWire']
        def ff(*args):
            return subprocess.check_output(['ffmpeg','-v','error','-nostdin',*args])
        clip=p/'phone.mp4'
        ff('-f','lavfi','-i','testsrc2=size=640x360:rate=30','-t','4','-c:v','libx264',
           '-g','30','-bf','0','-preset','ultrafast','-movflags','+faststart',clip)
        src=clip.read_bytes()
        assert len(src)>200000
        for ext in ('mp4','mov','3gp'):
            path=p/('verify.'+ext)
            ff('-i',clip,'-c','copy',path)
            with path.open('rb') as inp:assert video_extension(inp,path.stat().st_size)=='.'+ext
        print('PASS real MP4 MOV 3GP video tracks',len(src))
        raw=p/'a.h264'
        ff('-i',clip,'-c:v','copy','-bsf:v','h264_mp4toannexb',raw)
        with av.open(str(raw)) as container:
            packets=[bytes(pkt) for pkt in container.demux(video=0) if pkt.size]
        (p/'wire').write_bytes(struct.pack('>I',len(packets))+b''.join(struct.pack('>I',len(x))+x for x in packets))
        assert len(packets)==120
        out=p/'b.h264'
        subprocess.run([*pro,'avc',p/'wire',out],check=True)
        def decode(path):return ff('-i',path,'-f','hash','-hash','sha256','-')
        assert decode(out)==decode(raw)
        print('PASS recording AVC 120 frames decoded with identical pixels, sequence and format change stops')
        identity=HostIdentity(p/'identity')
        token=identity.pair('temporary')
        host=Service(identity,None,notify=lambda *_:None)
        host.session=SimpleNamespace(phase='connected',closed=asyncio.Event())
        host.videos.parent=p/'received'
        calls=[]
        def receive(session, action, target, final, age):
            assert session is host.session and target == (42, 88) and final.read_bytes() == src
            assert final.suffix == '.mp4' and final.parent == host.videos.parent/'Fold Desk'
            assert age < 40
            calls.append(action)
            if mode == 'busy': raise OSError('occupied')
            return 'copied' if action == 'copy' else 'pasteRequested'
        host.videos.capture=lambda action:(42, 88)
        host.videos.output=receive
        server=TestServer(host.application(),host='127.0.0.1')
        try:
            await server.start_server(ssl=identity.ssl_context())
            addr=f'https://127.0.0.1:{server.port}'
            for mode in ('pin','cancel','ok','copy','paste','busy'):
                host.videos.last=-10
                proc=await asyncio.create_subprocess_exec(*pro,mode,clip,
                    stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
                pin='0'*64 if mode=='pin' else identity.fingerprint
                reply,_=await asyncio.wait_for(proc.communicate(f'{addr}\n{pin}\n{token}\n'.encode()),40)
                assert proc.returncode==0
                await asyncio.sleep(.15)
                saved=list(host.videos.parent.glob('Fold Desk/*'))
                if mode in ('ok','copy','paste','busy'):
                    result=json.loads(reply)
                    assert result.get('clipboard') == {'ok':None,'paste':'pasteRequested','copy':'copied','busy':'unavailable'}[mode]
                    assert result['state']=='saved'
                    path=host.videos.parent/'Fold Desk'/result['name']
                    assert path in saved and path.read_bytes()==src
                    assert result['sha256']==hashlib.sha256(src).hexdigest()
                    assert decode(path)==decode(clip)
                else:assert not saved
                print('PASS pinned TLS',mode)
            assert calls==['copy','paste','copy']
            assert len(saved)==4
            with patch('desktop_access.unlocked',return_value=True), \
                 patch('phone_video.publish_clipboard',return_value=9) as send, \
                 patch('phone_video.paste_if_requested',return_value={'state':'pasteRequested'}) as paste:
                session=host.session
                assert deliver_video(session,'paste',None,path,1)=='unavailable' and not send.called
                assert deliver_video(session,'paste',(42,88),path,41)=='copied' and not paste.called
                assert deliver_video(session,'copy',(42,88),path,1)=='copied' and not paste.called
                assert deliver_video(session,'paste',(42,88),path,1)=='pasteRequested'
                paste.assert_called_once_with(session,'paste',88,9)
                assert send.call_args.kwargs['expected']==42 and send.call_args.args[0]==15
                data=file_drop(path.with_name('测试 文件🎬.mp4'))
                assert struct.unpack('<IiiII',data[:20])==(20,0,0,0,1)
                assert data[20:].decode('utf-16-le')==str(path.with_name('测试 文件🎬.mp4'))+'\0\0'
            print('PASS Unicode CF_HDROP, exact local path, stale target, copy-only, paste guard')
            async with aiohttp.ClientSession() as client:
                async def post(data,code,auth=token):
                    host.videos.last=-10
                    async with client.post(addr+'/video/upload',data=data,ssl=False,
                          headers={'Authorization':'Bearer '+auth,'X-FoldDesk-Video':'sha256-v1'}) as res:
                        assert res.status==code,res.status
                key='X-FoldDesk-Video-Action'
                for actions in (['invalid'],['copy','paste'],[]):
                    host.videos.last=-10
                    headers=[('Authorization','Bearer '+token),('X-FoldDesk-Video','sha256-v1')]+[(key,a) for a in actions]
                    async with client.post(addr+'/video/upload',data=src+hashlib.sha256(src).digest(),ssl=False,headers=headers) as res:
                        assert res.status==(400 if actions else 200),res.status
                        if not actions:assert 'clipboard' not in await res.json()
                saved=list(host.videos.parent.glob('Fold Desk/*'))
                assert len(saved)==5 and calls==['copy','paste','copy']
                print('PASS unknown/duplicate action refused, absent action only saves')
                await post(src+bytes(32),400)
                await post(bytes(600)+hashlib.sha256(bytes(600)).digest(),400)
                await post(src,401,'revoked')
                host.session.closed.set()
                await post(src,409)
                assert list(host.videos.parent.glob('Fold Desk/*'))==saved
            print('PASS wrong digest, wrong type, unpaired, ended session denied, no partial files')
        finally:
            host.session=None
            await server.close()
            identity.close()

if __name__=='__main__':asyncio.run(check(Path(sys.argv[1])))

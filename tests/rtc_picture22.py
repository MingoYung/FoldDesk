"""Synthetic RTC endpoint for the packaged phone UI, no real clipboard, inputs or capture."""
import asyncio, json, sys, struct
from standby22 import DirectSession, Screen, free_port, FakeInput

async def main():
    fake=FakeInput()
    host=DirectSession(bind_ip='127.0.0.1',media_port=free_port(),video_source=Screen(),input_device=fake)
    history=[]
    def output(session, action, target, png, dib):
        assert (target==42)==(action=='paste')
        assert struct.unpack('>II',png[16:24])==(768,540)
        assert (dib is None)==(action=='save')
        history.append(action)
        return dict(state=dict(save='saved',copy='copied',paste='pasteRequested')[action],name='test.png')
    host.picture.focus=lambda:42
    host.picture.output=output
    try:
        while True:
            line=await asyncio.to_thread(sys.stdin.readline)
            if not line:break
            msg=json.loads(line)
            if msg['op']=='offer':
                # Only advertise loopback candidates from our isolated test session.
                sdp='\r\n'.join(s if not s.startswith('a=candidate:') else
                       ' '.join(s.split()[:4]+['test.local']+s.split()[5:]) for s in msg['sdp'].splitlines())+'\r\n'
                res=dict(id='fixture',sdp=await host.answer(sdp),usedDiscovery=True)
            elif msg['op']=='stop':break
            else:
                res=dict(phase=host.phase,paused=host.standby.paused,
                         frames=host._video.n,delivered=history,active=host.picture.current is not None)
            print(json.dumps(res),flush=True)
    finally:await host.close()

if __name__=='__main__':asyncio.run(main())

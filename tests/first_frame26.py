"""Exercise production capture/encode/send with a deliberately starved I/O loop."""
import asyncio,struct,sys,threading,time
from pathlib import Path
import av
from unittest.mock import patch
if '--baseline' in sys.argv:
    sys.path.insert(0,str(Path(__file__).resolve().parents[3]/'r0625/FoldDesk/tests'))
from standby22 import Screen, FakeInput, NativeTurboSession, wait_for
import native_stream as ns

class MemorySocket:
    def __init__(self):
        self.closed=False
        self.packets=[]
    async def send_str(self,msg):pass
    async def send_bytes(self,data):
        self.packets.append(data)
        await asyncio.sleep(.035)
    async def close(self):self.closed=True

async def run():
    host=NativeTurboSession(bind_ip='127.0.0.1',capture_factory=Screen,input_device=FakeInput())
    host._loop=asyncio.get_running_loop()
    host._pending_event=asyncio.Event()
    host._ws=ws=MemorySocket()
    arrived=threading.Event()
    enqueue=host._enqueue_video_from_thread
    def offer(pkt,epoch):
        enqueue(pkt,epoch)
        arrived.set()
    host._enqueue_video_from_thread=offer
    try:
        host._sender_task=asyncio.create_task(host._video_sender_loop())
        host._worker_thread=threading.Thread(target=host._capture_loop,daemon=True)
        host._worker_thread.start()
        # Do not run scheduled callbacks until multiple frame periods have elapsed.
        assert arrived.wait(4)
        time.sleep(.15)
        await wait_for(lambda:len(ws.packets)>=6,5)
        seq=[struct.unpack_from(ns.HEADER_FMT,p)[4] for p in ws.packets]
        dec=av.CodecContext.create('h264','r')
        try:
            count=sum(len(dec.decode(av.Packet(p[ns.HEADER_SIZE:]))) for p in ws.packets)
        except av.error.InvalidDataError:count=0
        if '--baseline' in sys.argv:
            assert seq[0]>1 and count==0,(seq,count)
            print('REPRO missed first IDR, sequence',seq,'decoded',count)
        else:
            assert seq==list(range(1,len(seq)+1)) and count==len(seq),(seq,count)
    finally:await host.close()
async def main():
    cycles=1 if '--baseline' in sys.argv else 24
    for i in range(cycles):
        with patch.object(ns,'_probe_h264_backend',return_value=('h264_nvenc',True) if i%2 else ('libx264',False)):
            await run()
    if cycles>1:print('PASS',cycles,'delayed starts, slow sender, H.264 first frame decoded and every sequence contiguous')
if __name__=='__main__':asyncio.run(main())

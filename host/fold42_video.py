"""Volatile, aggregate counters for the current authenticated remote call only.

Keep no RTP content, desktop data, input events, network addresses or device IDs.
Metrics are advisory, never an authorization decision or a latency guarantee.
"""
from collections import deque
import math
import mmap
import os
import struct
import sys
import time
import zlib

_CURRENT = None
_MAP = None
# 4-byte tag, 14 unsigned counters and a CRC over the first 60 bytes.
_FORMAT = '<4s14I'
_BACKENDS = {'libvpx':1, 'h264_nvenc':2, 'h264_amf':3, 'h264_qsv':4, 'libx264':5}


def _p95(sample):
    if not sample:
        return 0
    return sorted(sample)[math.ceil(.95*len(sample))-1]


class StreamMetrics:
    def __init__(self):
        global _CURRENT
        _CURRENT=self
        self.start=int(time.time())
        self.capture_times=deque(maxlen=150)
        self.stream=deque(maxlen=150)
        self.family=0
        self.total=0

    def capture(self,elapsed):
        self.capture_times.append(round(elapsed*1000))

    def encoded(self,elapsed,size,packets,rate):
        self.stream.append((time.perf_counter(),round(elapsed*1000),size+80*packets,rate))
        self.total+=1

    def snapshot(self,session,ended):
        captures=tuple(self.capture_times)
        stream=tuple(self.stream)
        encoder=session._encoder
        backend=_BACKENDS.get(getattr(encoder,'backend_name','libvpx'),0)
        if not ended:
            pair=session.selected_route()
            if pair:
                self.family=6 if ':' in pair['localAddress'] else 4
        fps10=0
        peak=average=target=enc95=0
        if stream:
            target=stream[-1][-1]//1000
            peak=max(sample[2] for sample in stream)
            enc95=_p95([sample[1] for sample in stream])
            if len(stream)>1:
                duration=max(.001,stream[-1][0]-stream[0][0])
                fps10=round(10*(len(stream)-1)/duration)
                average=round(8*sum(x[2] for x in stream[1:])/duration/1000)
        stamp=int(time.time())
        return (self.start,stamp,int(ended),self.family,backend,target,self.total,
                fps10,_p95(captures),enc95,peak,average,len(stream),len(captures))

    def publish(self,session,ended=False):
        global _MAP
        if sys.platform!='win32' or self is not _CURRENT:
            return
        try:
            if _MAP is None:
                _MAP=mmap.mmap(-1,64,tagname='Local\\FoldDesk.N100.Video.'+str(os.getpid()))
            body=struct.pack(_FORMAT,b'VID1',*self.snapshot(session,ended))
            _MAP[:]=body+struct.pack('<I',zlib.crc32(body))
        except Exception:
            # A diagnostic failure must not affect control, teardown or media.
            pass

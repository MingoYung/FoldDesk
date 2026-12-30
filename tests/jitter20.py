"""Deterministic mono PCM callbacks. No sound hardware or recordings."""
import sys, struct
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
import microphone

def simulate(prime,rate=16000,channels=1):
    # Each received 20 ms packet has a unique non-zero word. Deliver in order, sometimes in bursts.
    late=[0,12,35,10,4,42,13,0,34,8,0,0,5,16,12,4,28,5,2,0]
    order=[20*i+late[i%len(late)] for i in range(250)]
    ring=microphone._AudioBuffer(int(rate*(.26 if prime else .12))*2*channels,prime=int(rate*.05)*channels*2 if prime else 0)
    pos=0; heard=[]; previous=0;holes=0;begin=None
    with patch.object(microphone.time,'monotonic',lambda:now/1000):
        for now in range(0,5500,10):
            while pos<len(order) and order[pos]<=now:
                pos+=1
                ring.push(struct.pack('<h',pos)*(rate//50*channels))
            data=bytearray(rate//100*channels*2)
            ring.fill(data)
            val=struct.unpack_from('<h',data)[0]
            assert data==struct.pack('<h',val)*(rate//100*channels)
            if val:
                if begin is None:begin=now
                heard.append(val);previous=val
            elif previous and previous<len(order):holes+=1
    assert heard==[j for i in range(1,251) for j in (i,i)] and not ring.dropped
    ring.clear()
    assert not any(ring.data)
    return begin,holes

for layout in [(16000,1),(44100,2),(48000,2)]:
    old=simulate(False,*layout)
    new=simulate(True,*layout)
    assert old[1]>0 and new[1]==0 and new[0]<=80
    print('PASS 5s synthetic PCM',layout,'first playout (ms) and mid-speech empty 10ms blocks',old,'->',new)
r=microphone._AudioBuffer(8320,1600)
r.push(b'\x03'*640)
r.clear()
out=bytearray(320);r.fill(out)
assert not any(out) and not any(r.data)
print('PASS cancel drains first partial burst')

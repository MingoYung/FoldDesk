"""Run with -B. No driver, registry, display changes, network, or subprocesses."""
from io import BytesIO
from pathlib import Path
import sys
import threading
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
from virtual_screen import MODES, DisplayLease, screen_mode

class Child:
    def __init__(self,result):
        self.stdin=BytesIO()
        self.stdout=BytesIO(result)
        self.live=True
    def poll(self):return None if self.live else 1
    def wait(self,timeout):
        assert self.stdin.closed
        self.live=False
        return 0

def main():
    launched=[]
    paths=0
    def run(path,mode):
        nonlocal paths
        assert paths==0 and mode in MODES and path=='known'
        paths=1
        child=Child(b'READY\n')
        launched.append(child)
        return child
    def lease(mode, launch=run):
        return DisplayLease(mode,probe=lambda:paths,helper=lambda:'known',launch=launch)
    for value in [None,True,[],'',{},'off','restore','/run','1','*']:
        assert screen_mode(value)=='off'
        assert not lease(value).refresh()
    for paths in [-1,1,2]:
        assert not lease('1080').refresh()
    assert not launched
    for idx,mode in enumerate(MODES,1):
        paths=0
        cur=lease(mode)
        assert cur.refresh() and cur.active and cur.exact
        assert not cur.refresh(True) and len(launched)==idx
        paths=2
        assert cur.refresh(True) and not cur.active and not launched[-1].live
        cur.close()
    paths=0
    cur=lease('1440')
    assert cur.refresh()
    cur.close()
    assert not launched[-1].live
    paths=0
    cur=lease('2160',lambda *_:Child(b'NOT_READY'))
    assert not cur.refresh() and not cur.active
    cur=lease('1080')
    cur.stop.set()
    assert not cur.refresh()
    assert len(launched)==len(MODES)+1
    print('PASS virtual display lease: no mutation for existing/unknown topology, 10 modes, single lease, unplug, hot attach, failure and cancellation')
if __name__=='__main__':main()

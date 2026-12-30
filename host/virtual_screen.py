"""Lease a display for a live capture only. No software-device or elevation APIs here."""
import ctypes
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

MODES = ('1080','1440','2160','inner','innerWide','wide','outer','tablet','tabletTall','portrait')


def screen_mode(value):
    return value if isinstance(value,str) and value in MODES else 'off'


def active_paths():
    # An unknown topology, including the Windows secure desktop, must not trigger PnP.
    if sys.platform!='win32':
        return -1
    paths, modes = ctypes.c_uint(128), ctypes.c_uint(512)
    a,b = ctypes.create_string_buffer(128*128),ctypes.create_string_buffer(512*128)
    try:
        result = ctypes.windll.user32.QueryDisplayConfig(2,ctypes.byref(paths),a,ctypes.byref(modes),b,None)
        return paths.value if result==0 else -1
    except OSError:
        return -1


def helper_path():
    if not getattr(sys,'frozen',False) or sys.platform!='win32':
        return None
    import winreg
    try:
        folder=Path(sys.executable).resolve().parent
        if folder!=(Path(os.environ['ProgramFiles'])/'FoldDesk').resolve():
            return None
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r'SOFTWARE\MikeTheTech\VirtualDisplayDriver') as key:
            if (winreg.QueryValueEx(key,'FoldDeskOwner')[0]!='1'
                    or Path(winreg.QueryValueEx(key,'VDDPATH')[0])!=folder/'Display'):
                return None
        return folder/'FoldDeskDisplay.exe'
    except (OSError,KeyError):
        return None


def spawn(path, mode):
    return subprocess.Popen([str(path),'--lease',mode],stdin=subprocess.PIPE,
          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW,
          close_fds=True,cwd=path.parent)


class DisplayLease:
    def __init__(self, mode, stop=None, *, probe=active_paths, helper=helper_path, launch=spawn):
        self.mode=screen_mode(mode)
        self.stop=stop or threading.Event()
        self.probe,self.launch=probe,launch
        self.path=helper() if self.mode!='off' else None
        self.process=None
        self.next_check=0
        self.retry=0
        self.exact=False
        self.active=False
        self.headless=False

    def close(self):
        p,self.process=self.process,None
        self.exact=self.active=False
        if p is None:return
        try:
            p.stdin.close()
            p.wait(timeout=1.5)
        except (OSError,subprocess.TimeoutExpired):
            # Only our unprivileged console child. A broken pipe also ends the display lease.
            try:p.kill()
            except OSError:pass
        finally:
            p.stdout.close()

    def refresh(self, force=False):
        """Return True to rebuild the capturer when a display appeared or disappeared."""
        now=time.monotonic()
        if not self.path or self.stop.is_set() or (not force and now<self.next_check):
            return False
        self.next_check=now+.85
        count=self.probe()
        if count<0:
            return False
        old=self.active
        if self.process is not None:
            if self.process.poll() is None and count==1:
                return False
            self.close()
        if count!=0 or now<self.retry:
            return old
        self.headless=True
        self.retry=now+25
        try:
            p=self.launch(self.path,self.mode)
            self.process=p
            reply=[]
            def ready():
                try:reply.append(p.stdout.readline(20).strip())
                except (OSError,ValueError):reply.append(b'')
            reader=threading.Thread(target=ready,daemon=True)
            reader.start()
            deadline=time.monotonic()+19
            while reader.is_alive() and time.monotonic()<deadline and not self.stop.wait(.04):
                pass
            if (not self.stop.is_set() and reply and reply[0] in (b'READY',b'FALLBACK')
                    and p.poll() is None and self.probe()==1):
                self.active=True
                self.exact=reply[0]==b'READY'
                return True
        except OSError:
            pass
        self.close()
        return old

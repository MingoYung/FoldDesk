"""Foreground-only chat on an existing paired media control channel."""
import asyncio
import base64
import hashlib
import inspect
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from harness_source import Catalog

KEY = re.compile(r'[0-9A-F]{24}')


class Access:
    def __init__(self, identity):
        self.identity=identity
        self.version=0
        self.allowed=False
        self.bound=''
        self.busy=False
        self.pending=None
        self.marker=None
        if getattr(identity,'folder',None):
            self.marker=Path(identity.folder)/'reader-v1'
            try:
                if self.marker.is_file() and not self.marker.is_symlink():
                    with self.marker.open('rb') as f:
                        if self.binding() and f.read(65)==self.binding().encode():
                            self.allowed=True
                            self.bound=self.binding()
            except OSError:
                pass

    def binding(self):
        paired=self.identity.data.get('phone','')
        return hashlib.sha256(('reader:'+paired).encode()).hexdigest() if paired else ''

    @property
    def enabled(self):
        return self.allowed and self.bound and self.bound==self.binding()

    def change(self,on):
        self.version+=1
        self.allowed=False
        self.bound=''
        if self.pending:
            self.pending.cancel()
        if not self.marker:
            return
        try:
            if on and self.binding():
                with tempfile.NamedTemporaryFile(dir=self.marker.parent,delete=False) as f:
                    f.write(self.binding().encode())
                os.replace(f.name,self.marker)
                self.allowed=True
                self.bound=self.binding()
            else:
                self.marker.unlink(missing_ok=True)
        except OSError:
            self.allowed=False


async def fill(session,text):
    # One short-lived Windows UIA client. No text in arguments or logs,
    # no focus stealing, arbitrary commands, clipboard, global keys or shell.
    if sys.platform!='win32' or not getattr(sys,'frozen',False):
        return 'target'
    exe=Path(sys.executable).with_name('Fold Desk.exe')
    req=json.dumps(dict(app=session.source,title=session.title,text=text),ensure_ascii=True).encode('ascii')
    p=await asyncio.create_subprocess_exec(str(exe),'--chat-input',stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.DEVNULL,stderr=asyncio.subprocess.DEVNULL,creationflags=0x8000000)
    try:
        await asyncio.wait_for(p.communicate(req),4)
        return {0:'sent',2:'draft',3:'occupied',4:'target'}.get(p.returncode,'uncertain')
    finally:
        if p.returncode is None:
            try: p.kill()
            except ProcessLookupError: pass
            await p.wait()


class Lane:
    def __init__(self,gate,active,send,catalog=None,writer=fill):
        self.gate,self.active,self.send=gate,active,send
        self.generation=gate.version
        self.catalog=catalog or Catalog()
        self.writer=writer
        self.serial=0
        self.last_send=0
        self.request=None
        self.selection=''
        self.buffer=None
        self.burst=[]

    def valid(self):
        return self.active() and self.gate.version==self.generation and self.gate.enabled

    def stop(self):
        if self.request:
            self.request.cancel()
        self.buffer=None
        self.selection=''

    def receive(self,m):
        req=m.get('req')
        if type(req) is not int or not self.serial<req<=2147483647:
            return
        if self.request and not self.request.done():
            return
        now=time.monotonic()
        self.burst=[t for t in self.burst if now-t<1]
        if len(self.burst)>=24:
            return
        self.burst.append(now)
        self.serial=req
        self.request=asyncio.create_task(self.respond(m))

    async def respond(self,m):
        try:
            if not self.valid():
                result=dict(error='access')
            else:
                result=await self.answer(m)
            if not self.valid():
                result=dict(error='access')
            data=base64.b64encode(json.dumps(result,ensure_ascii=False,separators=(',',':')).encode()).decode()
            for offset in range(0,len(data),5400):
                if not self.active() or (not self.valid() and result.get('error')!='access'):
                    return
                packet=dict(type='harness',id=m['id'],req=m['req'],offset=offset,
                            data=data[offset:offset+5400],end=offset+5400>=len(data))
                sent=self.send(packet)
                if inspect.isawaitable(sent):
                    await sent
        except asyncio.CancelledError:
            raise
        except Exception:
            if self.active():
                try:
                    result=self.send(dict(type='harness',id=m['id'],req=m['req'],error='unavailable'))
                    if inspect.isawaitable(result):
                        await result
                except Exception:
                    pass

    async def answer(self,m):
        op=m.get('op')
        if op=='list':
            items=await asyncio.to_thread(self.catalog.scan)
            return dict(sessions=[s.public() for s in items.values()])
        key=m.get('key')
        if not isinstance(key,str) or not KEY.fullmatch(key):
            return dict(error='gone')
        if op=='view':
            if key!=self.selection:
                self.buffer=None
            self.selection=key
            return await asyncio.to_thread(self.catalog.view,key,m.get('revision'))
        if key!=self.selection or op not in ('part','send'):
            return dict(error='target')
        seq=m.get('seq')
        chunk=m.get('data')
        if (type(seq) is not int or not 0<=seq<=18 or not isinstance(chunk,str) or not 1<=len(chunk)<=768
                or not chunk.isascii()):
            self.buffer=None
            return dict(error='invalid')
        if seq==0:
            self.buffer=([],time.monotonic())
        if not self.buffer or len(self.buffer[0])!=seq or time.monotonic()-self.buffer[1]>30:
            self.buffer=None
            return dict(error='invalid')
        self.buffer[0].append(chunk)
        if op=='part':
            return dict(next=seq+1)
        parts,self.buffer=self.buffer[0],None
        try:
            text=base64.b64decode(''.join(parts),validate=True).decode('utf8')
        except (ValueError,UnicodeError):
            return dict(error='invalid')
        if (not text.strip() or len(text)>3000 or re.search(r'[\x00-\x08\x0b-\x1f\x7f]',text)):
            return dict(error='invalid')
        # The mobile client never supplies the desktop title or process name.
        items=await asyncio.to_thread(self.catalog.scan,True)
        s=items.get(key)
        if not s or not s.title or s.title.endswith('…') or sum(
                a.title==s.title and a.source==s.source for a in items.values())!=1:
            return dict(error='target')
        current=await asyncio.to_thread(self.catalog.view,key)
        if not current.get('revision') or current['revision']!=m.get('revision'):
            return dict(error='changed')
        if s.stage=='wait':
            return dict(error='approval')
        if not self.valid() or self.selection!=key:
            return dict(error='access')
        if self.gate.busy or time.monotonic()-self.last_send<1:
            return dict(error='busy')
        self.gate.busy=True
        self.last_send=time.monotonic()
        self.gate.pending=asyncio.create_task(self.writer(s,text))
        try:
            return dict(result=await self.gate.pending)
        finally:
            self.gate.pending=None
            self.gate.busy=False

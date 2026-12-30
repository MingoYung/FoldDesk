"""Local, opt-in, paired conversation projection. No raw log or path on the wire."""
from __future__ import annotations
import hashlib
import json
import os
import re
import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from session_labels import clean_title

GUID = re.compile('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')
STAGES = {'start','progress','done','fail','wait'}
AG = ('antigravity','antigravity-ide','antigravity-unified-session','antigravity-cli')
MAX_AGE = 24*3600
TAIL = 3*1024*1024
MAX_LINE = 256*1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inside(root, path):
    """Only accept ordinary local files and folders, never follow redirects."""
    try:
        if not path.is_relative_to(root) or '..' in path.relative_to(root).parts:
            return False
        for node in (path, *path.parents):
            if node.is_symlink() or (hasattr(node,'is_junction') and node.is_junction()):
                return False
            if node == root:
                return True
    except OSError:
        pass
    return False


def tail(path, limit=TAIL):
    with path.open('rb') as f:
        length = f.seek(0,2)
        f.seek(max(0,length-limit))
        if length > limit:
            f.readline(limit)
        data = f.read(min(limit,length-f.tell()))
    for line in data.split(b'\n')[:-1]:
        if not (1 < len(line) <= MAX_LINE and line.startswith(b'{')):
            continue
        try:
            obj = json.loads(line)
            if type(obj) is dict:
                yield obj
        except (ValueError, UnicodeError, RecursionError):
            continue


def public_text(role, text):
    if role not in ('assistant','user') or not isinstance(text,str):
        return
    # Never project developer/system bootstrap, instructions, reasoning, tool
    # I/O, embedded attachment bytes or synthetic transcript scaffolding.
    text = text.strip()
    if role == 'user' and '# My request:' in text and text.startswith('# Files mentioned'):
        text = text.split('# My request:',1)[1].strip()
    if (not text or text.startswith(('<environment_context>', '<permissions instructions>',
            '<INSTRUCTIONS>', '<turn_aborted>', '<user_instructions>', '# AGENTS.md',
            '<send_user_message_question_reply>', '<codex_delegation>', '<system-reminder>',
            '<additional_context>', '<app-context>', '<skill>', '<image name=', '<image>',
            'CODEX_CONTINUITY_HANDOFF'))):
        return
    if re.search(r'(?i)(?:-----BEGIN [^-]*PRIVATE KEY-----|data:[^\s]{1,80};base64,|Bearer\s+[a-z0-9._/-]{16,}|sk-[a-z0-9_-]{24,})',text):
        text = '〔包含敏感字段或内嵌附件，请在电脑查看〕'
    text = re.sub(r'[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]','',text.replace('\r\n','\n'))
    text = text.encode('utf8','replace').decode('utf8')
    if text:
        return dict(role=role,text=text[:9000]+('…〔长消息已截断〕' if len(text)>9000 else ''))


def messages(path, source):
    rows=[]
    for row in tail(path):
        if source == 'Codex':
            msg=row.get('payload')
            if row.get('type')!='response_item' or not isinstance(msg,dict) or msg.get('type')!='message':
                continue
            role=msg.get('role')
            if role not in ('user','assistant') or msg.get('phase') not in (None,'commentary','final_answer'):
                continue
            parts=msg.get('content')
            if not isinstance(parts,list):
                continue
            kind='output_text' if role=='assistant' else 'input_text'
            text='\n'.join(p['text'] for p in parts if type(p) is dict and p.get('type')==kind and isinstance(p.get('text'),str))
        else:
            kind=row.get('type')
            if kind not in ('USER_INPUT','PLANNER_RESPONSE'):
                continue
            role='user' if kind=='USER_INPUT' else 'assistant'
            text=row.get('content')
        visible=public_text(role,text)
        if visible:
            rows.append(visible)
    selected=[]
    budget=43000
    for item in reversed(rows[-80:]):
        size=len(json.dumps(item,ensure_ascii=False).encode())
        if size > budget:
            break
        selected.append(item)
        budget-=size
    return list(reversed(selected))


@dataclass(frozen=True)
class Session:
    source: str
    sid: str
    title: str
    stamp: int
    stage: str
    path: Path

    @property
    def key(self):
        return digest((self.source+'|'+self.sid).encode())[:24].upper()

    def public(self):
        return dict(key=self.key,code=self.key[:8],source=self.source,
                    title=self.title or '未命名会话',stage=self.stage,at=self.stamp)


class Catalog:
    def __init__(self, home=None, hooks=None):
        self.home=Path(home or Path.home())
        self.hooks=Path(hooks or (Path(os.environ.get('LOCALAPPDATA',self.home))/'FoldDesk'/'HookStatus'))
        self.known={}
        self.next_scan=0
        self.selected=None
        self.content=None

    def recent(self):
        if not self.hooks.is_dir() or not inside(self.hooks.parent,self.hooks):
            return {}
        now=time.time()
        statuses={}
        for path in self.hooks.glob('*.state'):
            if not re.fullmatch('[A-F0-9]{24}',path.stem) or not inside(self.hooks,path):
                continue
            try:
                if now-path.stat().st_mtime>MAX_AGE:
                    continue
                with path.open('rb') as f:
                    fields=f.read(513).decode('ascii').split('|')
                if len(fields)!=4 or fields[1] not in STAGES:
                    continue
                stamp=int(fields[0])
                if -60<=now-stamp<=MAX_AGE:
                    statuses[path.stem]=(stamp,fields[1])
            except (ValueError,OSError):
                continue
        return statuses

    def index(self,statuses):
        # The previous hook already records an opaque ID and stage. Read only
        # matching session *metadata*, never enumerate arbitrary files for the peer.
        if not statuses:
            return
        codex=self.home/'.codex'
        idx=codex/'session_index.jsonl'
        if inside(self.home,idx) and idx.is_file():
            for item in tail(idx,8*1024*1024):
                sid=item.get('id')
                if type(sid) is str and GUID.fullmatch(sid):
                    yield 'Codex',sid,item.get('thread_name'),None
        for folder in (codex,*(self.home/'.gemini'/part for part in AG)):
            if not inside(self.home,folder) or not folder.is_dir():
                continue
            dbs=sorted(folder.glob('state_*.sqlite'),reverse=True)[:2] if folder==codex else [folder/'conversation_summaries.db']
            for file in dbs:
                if not file.is_file() or not inside(self.home,file):
                    continue
                try:
                    with closing(sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=.08)) as db:
                        db.execute('PRAGMA trusted_schema=OFF')
                        db.execute('PRAGMA query_only=ON')
                        if folder==codex:
                            for sid,title,name in db.execute('SELECT id,title,rollout_path FROM threads WHERE archived=0 ORDER BY updated_at DESC LIMIT 300'):
                                if type(sid) is str and GUID.fullmatch(sid) and type(name) is str:
                                    yield 'Codex',sid,title,Path(name.removeprefix('\\\\?\\'))
                        else:
                            for sid,title in db.execute('SELECT conversation_id,title FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 300'):
                                if type(sid) is str and GUID.fullmatch(sid):
                                    yield 'Antigravity',sid,title,folder/'brain'/sid/'.system_generated'/'logs'/'transcript.jsonl'
                except (sqlite3.Error,OSError,ValueError):
                    continue

            if folder!=codex and inside(self.home,folder/'brain'):
                # A fresh local session may not yet have a summary row. Only
                # list hook-matched directories; never read unrelated transcripts.
                try:
                    for entry in (folder/'brain').iterdir():
                        sid=entry.name
                        if GUID.fullmatch(sid) and digest(('Antigravity|'+sid).encode())[:24].upper() in statuses:
                            yield 'Antigravity',sid,None,entry/'.system_generated'/'logs'/'transcript.jsonl'
                except OSError:
                    continue

    def scan(self, force=False):
        if not force and time.monotonic()<self.next_scan:
            return self.known
        statuses=self.recent()
        found={}
        names={}
        base=self.home/'.codex'/'sessions'
        for source,sid,raw,name in self.index(statuses):
            key=digest((source+'|'+sid).encode())[:24].upper()
            if key not in statuses:
                continue
            if source=='Codex':
                if name is None:
                    if raw:names[key]=raw
                    if key in found:
                        name=found[key].path
                    else:
                        # UUIDv7 dates can cross local midnight.
                        from datetime import datetime
                        try:
                            date=int(sid.replace('-','')[:12],16)/1000
                            for delta in (0,86400,-86400):
                                day=base/datetime.fromtimestamp(date+delta).strftime('%Y/%m/%d')
                                if inside(self.home,day):
                                    name=next(day.glob('rollout-*-'+sid+'.jsonl'),None)
                                    if name:
                                        break
                        except (ValueError,OSError,OverflowError):
                            continue
                if not name or not name.is_relative_to(base) or not re.fullmatch('rollout-[0-9T:-]+-'+sid+r'\.jsonl',name.name):
                    continue
            if not inside(self.home,name) or not name.is_file():
                continue
            if key in found and raw is None:
                continue
            title=clean_title(names.get(key,raw))
            found[key]=Session(source,sid,title,*statuses[key],name)
        self.known={s.key:s for s in sorted(found.values(),key=lambda s:-s.stamp)[:32]}
        self.next_scan=time.monotonic()+5
        return self.known

    def view(self,key,version=''):
        s=self.scan().get(key)
        if not s or not inside(self.home,s.path):
            return dict(error='gone')
        stat=s.path.stat()
        stamp=(s.key,stat.st_mtime_ns,stat.st_size)
        if stamp!=self.selected:
            rows=messages(s.path,s.source)
            rev=digest(json.dumps(rows,ensure_ascii=False).encode())[:20]
            self.selected,self.content=stamp,(rows,rev)
        rows,rev=self.content
        return dict(session=s.public(),revision=rev,**({} if rev==version else {'messages':rows}))

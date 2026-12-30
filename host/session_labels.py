"""Resolve only the title of a named harness session. No transcript or preview access."""
import hashlib
import json
import re
import sqlite3
import unicodedata
from contextlib import closing
from pathlib import Path

_GUID = re.compile('[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}')
_CODE = re.compile('[A-F0-9]{8}')


def clean_title(name):
    if not isinstance(name,str):
        return ''
    # Collapse newlines and drop directional controls. Avoid reflecting paths or URLs.
    text=' '.join(''.join(ch for ch in name if ch.isspace() or unicodedata.category(ch)[0]!='C').split())
    if re.search(r'(?i)(?:[a-z]:[\\/]|(?:https?|file)://|(?:^|\s)(?:sk-[a-zA-Z0-9_-]{12,}|Bearer\s))',text):
        return ''
    return text if len(text)<=48 else text[:47]+'…'


def _codex(home, sid):
    index=home/'.codex'/'session_index.jsonl'
    # This append-only metadata index can contain renames and partial last lines.
    result=''
    with index.open('rb') as stream:
        stream.seek(max(0,index.stat().st_size-8*1024*1024))
        for line in stream:
            if sid.encode() not in line or len(line)>65536:
                continue
            try:
                row=json.loads(line)
            except (ValueError,UnicodeError,RecursionError):
                continue
            if isinstance(row,dict) and row.get('id')==sid:
                result=clean_title(row.get('thread_name'))
    return result


def _gravity(home, sid):
    matches=[]
    for folder in ('antigravity','antigravity-ide','antigravity-cli','antigravity-unified-session'):
        path=home/'.gemini'/folder/'conversation_summaries.db'
        try:
            if not path.is_file() or path.is_symlink():
                continue
            with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.08)) as db:
                db.execute('PRAGMA trusted_schema=OFF')
                db.execute('PRAGMA query_only=ON')
                row=db.execute('SELECT title,last_modified_time FROM conversation_summaries WHERE conversation_id=? LIMIT 1',(sid,)).fetchone()
                if row and clean_title(row[0]):
                    matches.append((str(row[1]),clean_title(row[0])))
        except (OSError,sqlite3.Error,ValueError):
            continue
    return max(matches)[1] if matches else ''


def resolve(source, reference, home=None):
    if source not in ('Codex','Antigravity') or not isinstance(reference,str):
        return '', ''
    if reference.startswith('short-') and _CODE.fullmatch(reference[6:]):
        return reference[6:], ''
    if not _GUID.fullmatch(reference):
        return '', ''
    code=hashlib.sha256((source+'|'+reference).encode()).hexdigest()[:8].upper()
    try:
        directory=Path(home).resolve() if home else Path.home()
        return code, (_codex if source=='Codex' else _gravity)(directory,reference)
    except (OSError,ValueError,RuntimeError):
        return code, ''


def status_fields(item, with_label):
    """Limit both status routes to the same explicit field list."""
    source=item.get('source')
    answer=dict(id=item['id'],event=item['event'],createdAtMs=item['createdAtMs'],
                expiresAtMs=item['expiresAtMs'],source=source if source in ('Codex','Antigravity') else 'Fold Desk')
    if item.get('systemNotice') is True:
        answer['systemNotice']=True
    code=item.get('sessionCode')
    if with_label and isinstance(code,str) and _CODE.fullmatch(code) and answer['source']!='Fold Desk':
        answer.update(sessionCode=code,sessionTitle=clean_title(item.get('sessionTitle')))
    return answer

"""Local synthetic testing. Do not access actual sessions or send to a phone."""
import asyncio, json, secrets, sqlite3, tempfile, time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import standby22, release19
from harness_notice import HarnessNoticeHub
from standby import StandbyAlerts
from session_labels import resolve, status_fields, clean_title

sid='00000000-0000-4000-8000-000000000023'
def seed(home):
    p=home/'.codex/session_index.jsonl'
    p.parent.mkdir()
    p.write_text(''.join(json.dumps(dict(id=sid,thread_name=name,preview='private'))+'\n'
                        for name in ('更名前','后台通知与切网验收'))+'{',encoding='utf8')
    path=home/'.gemini/antigravity/conversation_summaries.db'
    path.parent.mkdir(parents=True)
    c=sqlite3.connect(path)
    c.execute('CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, last_modified_time INT, preview TEXT)')
    c.execute('INSERT INTO conversation_summaries VALUES (?,?,1,?)',(sid,'手机图片粘贴','private'))
    c.commit()
    c.close()
    code,title=resolve('Codex',sid,home)
    other,ag=resolve('Antigravity',sid,home)
    assert title=='后台通知与切网验收' and ag=='手机图片粘贴' and code!=other
    assert resolve('Antigravity',sid[:-1]+'4',home)[1]==''
    assert resolve('Codex','private',home)==('','') and resolve('Codex','short-1234FDE0',home)==('1234FDE0','')
    assert not clean_title('https://example.test/private') and not clean_title('C:/private')
    assert len(clean_title('标题'*32))==48 and clean_title('很\n长\u202e标题')=='很 长标题'
    print('PASS latest title, both metadata stores, fallback, control/length/path cleanup')

def hub():
    return HarnessNoticeHub(SimpleNamespace(data={'phone':secrets.token_hex(32)},fingerprint=secrets.token_hex(32)),enable_ipc=False)

async def publish(h,event='ask',source='Codex',task=None,**extra):
    return await h._handle_publish(dict(event=event,source=source,sessionRef=sid,title='状态',body='固定消息',
        taskId=task or 'fd-'+secrets.token_hex(16),waitSeconds=0,**extra))

async def direct():
    h=hub()
    await asyncio.gather(*(publish(h,idempotencyKey='shared',task='fd-'+'a'*32) for i in range(2)))
    assert len(h._pending)==1
    await publish(h,'done')
    await publish(h,'ask','Antigravity')
    batch=await h.handle_http_pull(dict(waitSeconds=0,limit=8,notificationsEnabled=True),lambda:None)
    a,b,c=batch['notices']
    assert a['taskId']!=b['taskId'] and a['sessionCode']==b['sessionCode']!=c['sessionCode']
    assert a['sessionTitle']==b['sessionTitle']=='后台通知与切网验收' and c['sessionTitle']=='手机图片粘贴'
    assert sid not in str(batch) and 'private' not in str(batch) and 'sessionCode' not in status_fields(a,False)
    print('PASS direct two turns, stable session numbers, per-source separation, raw references absent')

async def standby(name,session,send,frames,events,screen,device,seconds):
    wait_for=standby22.wait_for
    await wait_for(lambda:len(frames)>2 and any(m.get('standbyV')==1 for m in events))
    h=hub()
    session.standby.alerts=StandbyAlerts(h,session._send_json if name=='WSS' else session._send)
    await send(type='standby',id=1,seconds=10,noticeMask=16)
    await wait_for(lambda:dict(type='standbyAck',id=1,paused=True) in events,2)
    deadline=session._expires
    await publish(h,'start')
    await publish(h)
    await asyncio.sleep(.4)
    n=screen.n
    await wait_for(lambda:any(x['type']=='standbyNotice' for x in events),4)
    alert,=[x for x in events if x['type']=='standbyNotice']
    a=alert['item']
    assert a['event']=='ask' and a['sessionTitle']=='后台通知与切网验收' and a['sessionCode']==resolve('Codex',sid)[0]
    assert 'body' not in a and 'taskId' not in a and sid not in str(alert) and alert['epoch']==h._epoch
    await send(type='noticeAck',id=2,noticeId=a['id'])
    await send(type='noticeAck',id=1,noticeId=next(iter(h._pending)))
    await asyncio.sleep(.1)
    assert len(h._pending)==2
    await send(type='noticeAck',id=1,noticeId=a['id'])
    await wait_for(lambda:a['id'] not in h._pending,1)
    assert screen.n==n and deadline==session._expires and session.standby.paused
    await send(type='resume',id=1)
    await wait_for(lambda:screen.n>n,3)
    assert not session.standby.alerts.task and len(h._pending)==1
    for k in range(2,8):
        await send(type='standby',id=k,seconds=10)
        await wait_for(lambda:dict(type='standbyAck',id=k,paused=True) in events,2)
        assert not session.standby.alerts.task
        await asyncio.sleep(.14)
        start=len(frames)
        await send(type='resume',id=k)
        await wait_for(lambda:len(frames)>start+1,4)
    print('PASS',name,'standby, no capture, event filter, wrong ACK ignored, correct ACK, same deadline, resume')

async def main():
    with tempfile.TemporaryDirectory() as tmp:
        home=Path(tmp)
        seed(home)
        with patch('session_labels.Path.home',return_value=home):
            await direct()
            await release19.notices(True)
            with patch.object(standby22,'exercise',standby):
                await asyncio.gather(standby22.rtc(10),standby22.turbo(10))

if __name__=='__main__':asyncio.run(main())

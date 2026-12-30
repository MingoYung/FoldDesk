"""Two real media transports with synthetic metadata, chat, audio, desktop and input."""
import asyncio,base64,json,sqlite3,tempfile,time,sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'host'))
import standby22 as bus
from harness_lane import Access
from harness_source import Catalog,digest
from test_direct_media import wait_for

CA='018cb019-1234-7777-8abc-000000000001'
AG='04a7c5a7-2111-4222-8111-000000000002'

def fixture(root):
    a=root/'.codex'
    h=root/'hook'
    g=root/'.gemini'/'antigravity'
    cfile=a/'sessions'/'2024'/'01'/'01'/('rollout-2024-01-01T01-00-00-'+CA+'.jsonl')
    afile=g/'brain'/AG/'.system_generated'/'logs'/'transcript.jsonl'
    cfile.parent.mkdir(parents=True);afile.parent.mkdir(parents=True);h.mkdir()
    for app,sid in (('Codex',CA),('Antigravity',AG)):
        (h/(digest((app+'|'+sid).encode())[:24].upper()+'.state')).write_text(str(int(time.time()))+'|progress|fake|')
    def database(folder,name,table,columns,record):
        db=sqlite3.connect(folder/name)
        db.execute(f'CREATE TABLE {table} ({columns})')
        db.execute(f'INSERT INTO {table} VALUES('+','.join('?' for v in record)+')',record)
        db.commit();db.close()
    database(a,'state_5.sqlite','threads','id,title,rollout_path,archived,updated_at',(CA,'会话甲',str(cfile),0,123))
    database(g,'conversation_summaries.db','conversation_summaries','conversation_id,title,last_modified_time',(AG,'会话乙',123))
    payload=lambda role,txt,kind:dict(type='response_item',payload=dict(type='message',role=role,content=[dict(type=kind,text=txt)]))
    cfile.write_text(''.join(json.dumps(row,ensure_ascii=False)+'\n' for row in [
        payload('system','PRIVATE_SYSTEM','input_text'),payload('developer','PRIVATE_GUIDE','input_text'),
        payload('user','# AGENTS.md PRIVATE_GUIDE','input_text'),payload('user','第一条问题','input_text'),
        dict(type='response_item',payload=dict(type='function_call_output',output='PRIVATE_TOOL')),
        dict(type='response_item',payload=dict(type='reasoning',summary='PRIVATE_REASON')),
        payload('assistant','<script>不是脚本</script>'+'📱中文'*2100,'output_text')
    ])+'{"partial"',encoding='utf-8')
    afile.write_text(''.join(json.dumps(row,ensure_ascii=False)+'\n' for row in [
        dict(type='USER_INPUT',content='手机问题'),dict(type='SYSTEM_MESSAGE',content='PRIVATE_SYSTEM'),
        dict(type='GENERIC',content='PRIVATE_ACTION'),dict(type='PLANNER_RESPONSE',content='回答',thinking='PRIVATE_REASON',tool_calls=['PRIVATE_TOOL'])
    ]),encoding='utf-8')
    user=SimpleNamespace(data={'phone':'a'*64},folder=root)
    return Catalog(root,h),Access(user),afile

async def exercise(name,session,send,frames,events,screen,device,seconds):
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp); catalog,gate,afile=fixture(root)
        sender=getattr(session,'_send_json',None) or session._send
        session.standby.attach_reader(gate,sender)
        await wait_for(lambda:len(frames)>2)
        await send(type='standby',id=1,seconds=30,reader=1)
        await wait_for(lambda:any(r.get('denied') for r in events))
        assert not session.standby.paused
        gate.change(True)
        assert Access(gate.identity).enabled
        await send(type='standby',id=2,seconds=30,reader=1)
        await wait_for(lambda:any(r.get('reader')==1 for r in events))
        lane=session.standby.lane
        assert lane
        lane.catalog=catalog
        writes=[]
        async def writer(s,text):
            writes.append((s.source,text))
            return 'sent'
        lane.writer=writer
        await asyncio.sleep(.28)
        n=screen.n
        async def call(req,op,**kw):
            await send(type='harness',id=2,req=req,op=op,**kw)
            def collect():return [p for p in events if p.get('type')=='harness' and p.get('req')==req]
            await wait_for(lambda:collect() and collect()[-1].get('end'),3)
            result=b''
            for p in collect():
                assert p['offset']==len(result) and len(json.dumps(p))<8192
                result+=p['data'].encode()
            raw=base64.b64decode(result)
            assert all(x not in raw for x in (b'PRIVATE_',str(tmp).encode(),CA.encode(),AG.encode()))
            return json.loads(raw)
        menu=(await call(1,'list'))['sessions']
        assert len(menu)==2,menu
        ca,ag=[next(x['key'] for x in menu if x['source']==src) for src in ('Codex','Antigravity')]
        assert (await call(2,'view',key='../'))['error']=='gone'
        a=await call(3,'view',key=ca)
        assert len(a['messages'])==2 and len(a['messages'][1]['text'])>6000
        assert 'messages' not in await call(4,'view',key=ca,revision=a['revision'])
        b=await call(5,'view',key=ag)
        assert [e['text'] for e in b['messages']]==['手机问题','回答']
        text='中文，English 123'
        part=base64.b64encode(text.encode()).decode()
        assert (await call(6,'send',key=ca,seq=0,data=part,revision=a['revision']))['error']=='target'
        with afile.open('a',encoding='utf8') as f:f.write('{"type":"PLANNER_RESPONSE","content":"更新"}\n')
        assert (await call(7,'send',key=ag,seq=0,data=part,revision=b['revision']))['error']=='changed'
        c=await call(8,'view',key=ag)
        assert len(c['messages'])==3
        assert (await call(9,'part',key=ag,seq=0,data=part[:4]))=={'next':1}
        assert (await call(10,'send',key=ag,seq=1,data=part[4:],revision=c['revision']))['result']=='sent'
        await send(type='harness',id=2,req=10,op='send',key=ag,seq=0,data=part,revision=c['revision'])
        await send(type='key',code='KeyA',down=True)
        await send(type='microphone',enabled=True)
        await asyncio.sleep(.18)
        assert writes==[('Antigravity',text)] and not device.events
        assert screen.n==n and session.standby.paused
        gate.change(False)
        assert (await call(11,'view',key=ag))==dict(error='access')
        gate.change(True)
        assert (await call(12,'list'))==dict(error='access')
        await send(type='standby',id=3,seconds=60)
        await wait_for(lambda:session.standby.last_id==3)
        deadline=session._expires
        await send(type='harness',id=2,req=13,op='view',key=ag)
        await asyncio.sleep(.12)
        assert session._expires==deadline and not session.standby.lane and session.standby.paused
        assert not any(r.get('req')==13 for r in events)
        await send(type='resume',id=3)
        await wait_for(lambda:screen.n>n+1)
        gate.identity.data['phone']='b'*64
        assert not gate.enabled and not Access(gate.identity).enabled
        # Meet the capture helper's teardown contract, exercising repeated transitions.
        for i in range(10,16):
            await send(type='standby',id=i,seconds=30)
            await wait_for(lambda:session.standby.paused)
            before=len(frames);await send(type='resume',id=i)
            await wait_for(lambda:len(frames)>before+1)
        print('PASS',name,'paired consent, two sources, chunks, live update, focus gate, stale/duplicate/revoke, no media or desktop control during chat, background and six resumes')


async def main():
    with patch.object(bus,'exercise',exercise):
        await bus.turbo(3)
        await bus.rtc(3)


if __name__=='__main__':asyncio.run(main())

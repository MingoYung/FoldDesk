"""Health from inbound phone traffic. No IPC, real events, profiles or user data."""
import asyncio
from notice23 import hub

async def main():
    h=hub()
    now=100.0
    h._clock=lambda:now
    assert h._handle_health()['lastRequestAgeSeconds'] is None
    task=asyncio.create_task(h.handle_http_pull(dict(waitSeconds=20),lambda:None))
    await asyncio.sleep(.02)
    now+=15
    assert h._handle_health()['pullActive']
    h._pull_wake.set()
    await asyncio.sleep(.02)
    view=h._handle_health()
    assert view['phoneOnline'] and view['lastRequestAgeSeconds']==15
    task.cancel()
    await asyncio.gather(task,return_exceptions=True)
    view=h._handle_health()
    assert not view['pullActive'] and not view['phoneOnline'] and view['lastRequestAgeSeconds']==15
    await h._handle_publish(dict(event='progress',source='Codex',title='状态',body='合成测试',
        taskId='synthetic-check',waitSeconds=0))
    notice=(await h.handle_http_pull(dict(waitSeconds=0),lambda:None))['notices'][0]
    assert h._handle_health()['pendingCount']==1 and h._handle_health()['lastDeliveryAgeSeconds'] is None
    now+=3
    await h.handle_http_ack(dict(ackIds=[notice['id']]))
    now+=9
    view=h._handle_health()
    assert not view['phoneOnline'] and view['lastDeliveryAgeSeconds']==9 and not view['pendingCount']
    print('PASS no synthetic keepalive from host retries, cancellation or timeout, only a confirmed ID counts')
if __name__=='__main__':asyncio.run(main())

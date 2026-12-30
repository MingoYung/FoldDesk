"""Offline synthetic registration, DPAPI, receipts and race tests for optional HMS."""
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import sys
import tempfile
import time
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'host'))
from configure_push import provision, set_work_approval
from harness_notice import HarnessNoticeHub, MAX_PENDING_NOTICES
from huawei_push import (Fallback, Sender, Project, TOKEN_URL, SEND_URL,
                         MAX_IDLE, config_path, load_project)
from notice_lane import NoticeLane

APP = '100000000'
PROJECT = Project(APP, '100000001', 'private-test-secret')
DEVICE = dict(app=APP, token='fixture-device-1234')
EVENTS = ['ask', 'done', 'fail', 'progress', 'start']


class Rig:
    def __init__(self):
        self.clock = 20000
        self.ident = SimpleNamespace(data={'phone': 'fixture-pair'})
        self.hub = HarnessNoticeHub(self.ident, enable_ipc=False, clock=lambda: self.clock)
        self.calls = []
        self.oauth = 0
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()
        self.outcome = 'ok'
        self.hub.fallback = Fallback(self.hub, Sender(PROJECT, self.fake_post), delay=.004)

    async def fake_post(self, url, **args):
        if url == TOKEN_URL:
            self.oauth += 1
            self.entered.set()
            await self.release.wait()
            assert args['data'] == dict(grant_type='client_credentials', client_id=PROJECT.client,
                                        client_secret=PROJECT.secret)
            if self.outcome == 'invalid':
                return dict(access_token=None)
            return dict(access_token='fixture-auth', expires_in=3600)
        assert url == SEND_URL.format(APP)
        assert args['headers'] == {'Authorization': 'Bearer fixture-auth'}
        self.calls.append(args['json'])
        if self.outcome == 'timeout':
            raise TimeoutError()
        return {'code': '80000000' if self.outcome == 'ok' else '80300010'}

    async def pull(self, device=DEVICE, events=EVENTS, enabled=True):
        return await self.hub.handle_http_pull(dict(androidPush=device, events=events,
                     waitSeconds=0, notificationsEnabled=enabled), lambda: None)

    async def publish(self, event='done', key='fixture'):
        reply = await self.hub._handle_publish(dict(event=event, title='PRIVATE-TITLE',
                    taskId='PRIVATE-TASK', stage='PRIVATE-STAGE', source='Codex',
                    body='PRIVATE-BODY', waitSeconds=0, idempotencyKey=key))
        return self.hub._records[reply['noticeId']]

    async def ack(self, rec):
        await self.hub.handle_http_ack(dict(ackIds=[rec.notice_id], notificationsEnabled=True))

    async def finish(self):
        await asyncio.wait_for(asyncio.gather(*tuple(self.hub.fallback.tasks)), 3)


def provision_test():
    with tempfile.TemporaryDirectory() as base:
        folder = Path(base)
        assert load_project(folder) is None
        provision(folder, PROJECT)
        assert load_project(folder) == PROJECT
        path = config_path(folder)
        assert PROJECT.secret.encode() not in path.read_bytes()
        try:
            provision(folder, PROJECT)
        except FileExistsError:
            pass
        else:
            raise AssertionError('duplicate config')
        before = path.read_bytes()
        for app, flag in [('100000009', True), (APP, 'true')]:
            try:
                set_work_approval(folder, app, flag)
            except ValueError:
                pass
            else:
                raise AssertionError('unverified approval')
            assert path.read_bytes() == before
        set_work_approval(folder, APP, True)
        assert load_project(folder) == Project(APP, PROJECT.client, PROJECT.secret, True)
        assert PROJECT.secret.encode() not in path.read_bytes()
        set_work_approval(folder, APP, False)
        assert load_project(folder) == PROJECT
        path.write_bytes(b'bad')
        assert load_project(folder) is None
    print('PASS isolated DPAPI round-trip, no plaintext, no clobber, corrupted configuration')


async def work_category():
    for approved in (False, True):
        rig = Rig()
        rig.hub.fallback.sender.project = Project(APP, PROJECT.client, PROJECT.secret, approved)
        await rig.pull()
        for event in ('ask', 'done', 'fail'):
            rec = await rig.publish(event, event)
            await rig.finish()
            android = rig.calls[-1]['message']['android']
            if event == 'ask':
                assert android['notification']['title'] == 'Fold Desk'
                assert android['notification']['body'] == '有任务等你确认，打开 Fold Desk 查看。'
            if approved and event == 'ask':
                assert android['category'] == 'WORK'
            else:
                assert 'category' not in android
            assert 'category' not in android['notification']
            assert rec.state == 'queued'
            await rig.ack(rec)
        assert len(rig.calls) == 3
    print('PASS approved WORK only on the reviewed ask template, old/unapproved status unchanged')


async def positive():
    rig = Rig()
    assert (await rig.pull())['pushState'] == 'ready'
    for event in EVENTS:
        rec = await rig.publish(event, event)
        assert await rig.publish(event, event) is rec
        rec.session_title, rec.session_code = 'PRIVATE-SESSION', 'ABC00001'
        await rig.finish()
        assert rec.state == 'queued' and rec.notice_id in rig.hub._pending
        assert rec.vendor_accepted == (event in ('ask', 'done', 'fail'))
        batch = await rig.pull()
        assert batch['notices'][0].get('systemNotice', False) == rec.vendor_accepted
        assert batch['notices'][0]['sessionTitle'] == rec.session_title
        if rec.vendor_accepted:
            msg = rig.calls[-1]['message']
            raw = json.dumps(msg)
            for forbidden in ('PRIVATE', 'Codex', rec.notice_id, rec.session_code, PROJECT.secret):
                assert forbidden not in raw
            assert msg['token'] == [DEVICE['token']]
            android = msg['android']
            assert android['ttl'] == '300s'
            notice = android['notification']
            assert notice['notify_id'] == 0x40000000 | int(rec.notice_id[-7:], 16)
            assert notice['click_action'] == {'type':1, 'action':'cn.folddesk.live.PUSH_INBOX'}
        await rig.ack(rec)
        assert rec.state == 'delivered'
    assert len(rig.calls) == 3 and rig.oauth == 1
    print('PASS three allowed statuses, OAuth cache, privacy, stable ID, dedup, phone-only receipt')


async def guard_cases():
    for value in (None, False, {}, {'app':'wrong', 'token':DEVICE['token']},
                  dict(app=APP, token='bad\nvalue'), dict(app=APP, token='X'*2049)):
        rig = Rig()
        await rig.pull(value)
        await rig.publish()
        await rig.finish()
        assert not rig.calls and not rig.oauth
    for mode in ('ack', 'disable', 'revoke', 'permission', 'expire', 'filter', 'aged', 'legacy', 'shutdown'):
        rig = Rig()
        await rig.pull()
        rec = await rig.publish()
        if mode == 'ack':
            await rig.ack(rec)
        if mode == 'disable':
            await rig.pull(False)
        if mode == 'revoke':
            rig.ident.data['phone'] = 'other-phone'
            rig.hub.on_pair_changed('other-phone')
        if mode == 'permission':
            await rig.pull(enabled=False)
        if mode == 'expire':
            rig.clock = rec.expires_mono
        if mode == 'filter':
            await rig.pull(events=['ask'])
        if mode == 'aged':
            rig.clock += MAX_IDLE+1
            rec.expires_mono = rig.clock+30
        if mode == 'legacy':
            batch = await rig.hub.handle_http_pull({'waitSeconds': 0, 'notificationsEnabled': True},lambda:None)
            assert 'pushState' not in batch
        if mode == 'shutdown':
            await rig.hub._on_app_cleanup(None)
        await asyncio.gather(*tuple(rig.hub.fallback.tasks), return_exceptions=True)
        assert rig.oauth == 0 and not rig.calls
    rig = Rig()
    await rig.pull()
    rig.release.clear()
    rec = await rig.publish()
    await asyncio.wait_for(rig.entered.wait(), 2)
    await rig.ack(rec)
    rig.release.set()
    await rig.finish()
    assert not rig.calls
    print('PASS invalid registrations, prior and mid-OAuth ACK, disable, re-pair, permissions, expiry, filter, idle, legacy, stop')


async def faults():
    for result in ('timeout','invalid','declined'):
        rig = Rig()
        await rig.pull()
        rig.outcome = result
        rec = await rig.publish()
        await rig.finish()
        assert not rec.vendor_inflight and not rec.vendor_accepted and rec.state=='queued'
        assert (await rig.pull())['notices'][0]['id']==rec.notice_id
        await rig.ack(rec)
        assert len(rig.calls) == (0 if result=='invalid' else 1)
        rig.outcome = 'ok'
        rec = await rig.publish(key='another')
        await rig.finish()
        assert rec.vendor_accepted and rig.oauth==(2 if result=='invalid' else 1)
    print('PASS timeout, invalid OAuth, refused send, no ambiguous resend, direct route and next message recover')


async def lane_case():
    rig = Rig()
    owner = SimpleNamespace(status='ready', current=lambda:True, service=SimpleNamespace(notices=rig.hub))
    lane = NoticeLane(owner)
    async def packet(op, **kw):
        return await lane.response('phone','fixture-call',dict(op=op,purpose='status-v1',
                           issued=int(time.time()),request='e'*32,**kw))
    hello = await packet('hello')
    assert await packet('poll',proof='wrong',events=EVENTS,androidPush=DEVICE) is None
    assert not rig.hub.fallback.device
    await rig.publish()
    answer = await packet('poll',proof=hello['proof'],events=EVENTS,androidPush=DEVICE)
    assert answer['pushState']=='ready' and DEVICE['token'] not in json.dumps(answer)
    await packet('ack',proof=answer['proof'],ackIds=[answer['notices'][0]['id']])
    assert not rig.hub._pending
    await rig.publish('ask', 'ask')
    await rig.finish()
    answer = await packet('poll',proof=lane.claim[2],events=EVENTS,androidPush=DEVICE)
    assert answer['notices'][0]['systemNotice'] and 'PRIVATE' not in json.dumps(answer)
    print('PASS authenticated status route, invalid proof, registration, receipt, status-only and no token echo')


async def burst():
    for i in range(16):
        rig = Rig()
        await rig.pull(dict(app=APP,token='fixture-old-device'))
        await rig.pull()
        rig.release.clear()
        records = await asyncio.gather(*(rig.publish(key=str(k)) for k in range(MAX_PENDING_NOTICES)))
        await asyncio.wait_for(rig.entered.wait(), 2)
        await asyncio.gather(*(rig.ack(r) for r in records[::2]))
        rig.release.set()
        await rig.finish()
        assert len(rig.calls)==MAX_PENDING_NOTICES//2 and rig.oauth==1
        assert all(m['message']['token']==[DEVICE['token']] for m in rig.calls)
        assert all(r.vendor_accepted == (k%2==1) for k,r in enumerate(records))
        await rig.hub._on_app_cleanup(None)
    print('PASS 16 x 64 tasks, registration rotation, half acknowledged while waiting, no duplicate attempt')


async def main():
    with patch('aiohttp.ClientSession',side_effect=AssertionError('network forbidden')):
        provision_test()
        await work_category()
        await positive()
        await guard_cases()
        await faults()
        await lane_case()
        await burst()


if __name__=='__main__':
    asyncio.run(main())

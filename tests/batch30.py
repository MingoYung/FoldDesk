"""Run without a phone or external endpoints. Real Windows user-scope DPAPI, synthetic values only."""
import asyncio
import json
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch

from push29 import APP, DEVICE, EVENTS, PROJECT, Rig, HarnessNoticeHub, NoticeLane, provision
from huawei_push import MAX_IDLE, TOKEN_URL, VendorError, post_json
from direct_identity import protect

PENDING = {"state": "pending"}
NEW = dict(DEVICE, token="rotated-fixture-only")


def restored(folder, pair="fixture-pair"):
    rig = Rig()
    rig.ident.folder = folder
    rig.ident.data["phone"] = pair
    rig.hub = HarnessNoticeHub(rig.ident, clock=lambda: rig.clock)
    rig.hub.fallback.delay = .002
    rig.hub.fallback.sender.post = rig.fake_post
    return rig


async def health(r):
    return await r.hub.handle_ipc_request({"op":"health"})


async def terminal():
    for delta in (-1, 0, 1):
        for query in (None, "health", "status"):
            r = Rig()
            rec = await r.publish("ask")
            await r.pull()
            r.clock = rec.expires_mono + delta
            if query:
                await r.hub.handle_ipc_request(dict(op=query, noticeId=rec.notice_id))
            await r.ack(rec)
            await r.finish()
            assert not r.calls
            assert rec.state == ("delivered" if delta < 0 else "expired")
            assert ((await health(r))["lastDeliveryAgeSeconds"] is None) == (delta >= 0)
    print("PASS R1 nine TTL x no query, health or status permutations including exact equality")


async def restart(folder):
    provision(folder, PROJECT)
    r = restored(folder)
    assert not (await health(r))["pushBound"]
    await r.pull(events=["ask"])
    path = r.hub.fallback.store.path
    sealed = path.read_bytes()
    assert all(x.encode() not in sealed for x in (DEVICE["token"], "fixture-pair", PROJECT.secret))
    data = json.loads(protect(sealed, decrypt=True))
    assert set(data) == {"v","app","pairHash","token","events","updatedAtWall","expiresAtWall"}
    epoch = (await health(r))["hostEpoch"]
    await r.hub._on_app_cleanup(None)
    r = restored(folder)
    h = await health(r)
    assert h["pushBound"] and h["pushRestored"] and not h["phoneOnline"]
    assert h["hostEpoch"] != epoch and not h["pullActive"] and h["lastRequestAgeSeconds"] is None
    a = await r.publish("ask")
    await r.publish("done","filter")
    await r.finish()
    assert a.vendor_accepted and len(r.calls)==1 and not (await health(r))["phoneOnline"]
    t = r.hub.fallback.until
    r.clock += 60
    await r.pull(PENDING,events=["ask"])
    assert r.hub.fallback.until == t and path.read_bytes() == sealed
    b = await r.publish("ask","pending")
    await r.finish()
    assert b.vendor_accepted and len(r.calls)==2
    await r.pull(PENDING,events=["fail"])
    assert json.loads(protect(path.read_bytes(),decrypt=True))["events"] == ["fail"]
    assert r.hub.fallback.until == t
    await r.hub._on_app_cleanup(None)
    r = restored(folder)
    assert r.hub._phone_events=={"fail"}
    await r.pull(NEW)
    assert json.loads(protect(path.read_bytes(),decrypt=True))["token"]==NEW["token"]
    await r.hub._on_app_cleanup(None)
    r = restored(folder,"new-pair")
    assert not (await health(r))["pushBound"] and not path.exists()
    print("PASS DPAPI restore without phone poll, independent liveness, pending without renewal, filter, rotation, pair isolation")
    for mode in ("off","missing","bad_pending","permission","ack_disabled","revoke","idle"):
        await r.pull()
        if mode=="off":
            await r.pull(False)
        elif mode=="missing":
            await r.hub.handle_http_pull(dict(waitSeconds=0,notificationsEnabled=True),lambda:None)
        elif mode=="bad_pending":
            await r.pull(dict(PENDING,token="not-a-device"))
        elif mode=="permission":
            await r.pull(PENDING,enabled=False)
        elif mode=="ack_disabled":
            await r.hub.handle_http_ack(dict(ackIds=[],notificationsEnabled=False))
        elif mode=="revoke":
            r.ident.data["phone"]="repaired"
            r.hub.on_pair_changed("repaired")
        else:
            r.clock += MAX_IDLE
            await r.pull(PENDING)
        assert not (await health(r))["pushBound"] and not path.exists(),mode
    for mode in ("corrupt","oversized","expired","rollback","lifetime","wrong_app","wrong_events"):
        now=int(time.time())
        d = dict(data,updatedAtWall=now-1,expiresAtWall=now+15)
        if mode=="expired":
            d.update(expiresAtWall=now)
        if mode=="rollback":
            d.update(updatedAtWall=now+10)
        if mode=="lifetime":
            d.update(expiresAtWall=now+MAX_IDLE)
        if mode=="wrong_app":
            d.update(app="999991")
        if mode=="wrong_events":
            d.update(events=["private"])
        path.write_bytes(b"x"*20000 if mode=="oversized" else b"bad" if mode=="corrupt" else
                         protect(json.dumps(d).encode()))
        r = restored(folder)
        assert not (await health(r))["pushBound"] and not path.exists(),mode
        await r.hub._on_app_cleanup(None)
    r = restored(folder)
    await r.pull()
    with patch("push_device.os.replace",side_effect=OSError()):
        await r.pull(NEW)
    assert not path.exists() and (await health(r))["pushCacheFault"]
    assert (await r.pull())["pushState"]=="ready"
    await r.pull(False)
    print("PASS missing/off/malformed/poll+ack permission/revoke/TTL, corruption, size, clock, app, events and atomic write failure")


async def reschedule():
    r = Rig()
    await r.pull(PENDING)
    a = await r.publish("ask","first")
    b = await r.publish("ask","confirmed")
    c = await r.publish("done","old")
    d = await r.publish("ask","blocked")
    await r.hub.handle_http_ack(dict(blocked=[dict(id=d.notice_id,reason="channel_blocked")]))
    await r.pull()
    await r.pull()
    await r.ack(b)
    await r.finish()
    assert len(r.calls)==1 and a.vendor_accepted and not any(x.vendor_attempted for x in (b,c,d))
    r=Rig()
    await r.pull()
    r.release.clear()
    a=await r.publish("ask")
    await asyncio.wait_for(r.entered.wait(),2)
    await r.pull(NEW)
    r.release.set()
    await r.finish()
    assert len(r.calls)==1 and a.vendor_attempts==1 and r.calls[0]["message"]["token"]==[NEW["token"]]
    r=Rig()
    await r.pull(False)
    old=await r.publish("ask","during-opt-out")
    await r.pull()
    await r.finish()
    assert not old.vendor_attempted and not r.calls
    print("PASS R2 limited ask backfill, no resend on ACK, blocked, status or duplicate poll. R3 pre-send rotation")


async def codes(folder):
    for outcome, count, oauth, accepted in (
            ("refresh",2,2,True),("401",2,2,True),("twice",2,2,False),("invalid",1,1,False),
            ("refused",1,1,False),("500",1,1,False),("timeout",1,1,False),("untrusted",1,1,False)):
        r = restored(folder)
        await r.pull()
        calls=[]
        async def send(url, **args):
            if url == TOKEN_URL:
                return await r.fake_post(url,**args)
            calls.append(args["json"])
            if len(calls)>1 and outcome!="twice":
                return {"code":"80000000"}
            if outcome=="401":
                raise VendorError(401)
            if outcome=="500":
                raise VendorError(500,"80200001")
            if outcome=="timeout":
                raise TimeoutError("PRIVATE-EXCEPTION")
            return {"code":{"refresh":"80200001","twice":"80200001","invalid":"80300007",
                            "refused":"80300010","untrusted":"PRIVATE-CODE"}[outcome],
                    "msg":"PRIVATE-ERROR"}
        r.hub.fallback.sender.post=send
        rec=await r.publish("ask")
        await r.finish()
        h=await health(r)
        status=await r.hub.handle_ipc_request(dict(op="status",noticeId=rec.notice_id))
        assert len(calls)==count==status["pushAttempts"] and r.oauth==oauth, outcome
        assert status["vendorAccepted"]==accepted and not status["phoneConfirmed"]
        assert status["status"]=="queued" and h["lastPushAgeSeconds"]==0
        assert all(s not in json.dumps(h) + json.dumps({k:v for k,v in status.items() if "push" in k.lower()})
                   for s in (DEVICE["token"],"fixture-pair","PRIVATE",PROJECT.secret,"fixture-auth"))
        if count == 2:
            assert status["pushRefreshReason"] == ("401" if outcome=="401" else "80200001")
        if outcome == "500":
            assert r.hub.fallback.sender._until > 0
        if outcome=="invalid":
            assert h["lastPushCode"]=="80300007" and not h["pushBound"]
            assert not r.hub.fallback.store.path.exists()
            assert (await r.pull())["pushState"]=="invalid_token" and not (await health(r))["pushBound"]
            await r.pull(NEW)
            assert (await health(r))["pushBound"] and r.hub.fallback.sender._until > 0
        else:
            assert (await r.pull())["pushState"]=="ready"
            assert (await health(r))["lastPushCode"]==h["lastPushCode"]
            if outcome=="refused":
                assert h["lastPushCode"]=="80300010" and r.hub.fallback.sender._until>0
            if outcome in ("timeout","untrusted"):
                assert h["lastPushCode"] is None and r.hub.fallback.sender._until>0
        assert len(calls)==count
        await r.pull(False)
        await r.hub._on_app_cleanup(None)
    print("PASS R5 sanitized IPC, 80200001/401 refresh once, repeat rejection, invalidation, 80300010, 500, timeout and no raw error")


async def race():
    for mode in ("ack","expire","disable","rotate","fresh-rotation","retry-ack"):
        r=Rig()
        await r.pull()
        calls=[]
        async def post(url,**args):
            if url==TOKEN_URL:
                if r.oauth and mode=="retry-ack":
                    await r.ack(rec)
                return await r.fake_post(url,**args)
            calls.append(args["json"])
            if mode=="ack":
                await r.ack(rec)
            elif mode=="expire":
                r.clock=rec.expires_mono
            elif mode=="disable":
                await r.pull(False)
            elif mode=="rotate":
                await r.pull(NEW)
                return dict(code="80300007")
            elif mode=="fresh-rotation":
                await r.pull(NEW)
                raise TimeoutError()
            return dict(code="80200001")
        r.hub.fallback.sender.post=post
        rec=await r.publish("ask")
        await asyncio.gather(*tuple(r.hub.fallback.tasks),return_exceptions=True)
        assert len(calls)==1 and rec.vendor_attempts==1 and not rec.vendor_inflight,mode
        if "rotat" in mode:
            assert r.hub.fallback.device==NEW["token"] and r.hub.fallback.state=="ready"
        if mode=="disable":
            assert not r.hub.fallback.device
    print("PASS no extra send on ACK before/during refresh, expiry, disable, stale invalid-token and ambiguous rotation")


async def wire():
    r=Rig()
    lane=NoticeLane(SimpleNamespace(status="ready",current=lambda:True, service=SimpleNamespace(notices=r.hub)))
    async def packet(op,**kw):
        return await lane.response("phone","test-call",dict(op=op,purpose="status-v1",
            issued=int(time.time()),request="e"*32,**kw))
    answer=await packet("hello")
    a=await r.publish("ask","off")
    answer=await packet("poll",proof=answer["proof"],events=EVENTS,androidPush=DEVICE,notificationsEnabled=False)
    assert (await health(r))["phoneNotificationsEnabled"] is False and answer["blockedAck"]
    assert not (await health(r))["pushBound"]
    answer=await packet("ack",proof=answer["proof"],ackIds=[],notificationsEnabled=False,
                        blocked=[dict(id=a.notice_id,reason="channel_blocked")])
    assert answer["proof"] and a.state=="queued" and a.blocked_reason=="channel_blocked"
    b=await r.publish("done","on")
    answer=await packet("poll",proof=answer["proof"],events=EVENTS,androidPush=DEVICE,notificationsEnabled=True)
    assert (await health(r))["pushBound"] and (await health(r))["phoneNotificationsEnabled"]
    assert "pushBound" not in answer and "hostEpoch" not in answer
    answer=await packet("ack",proof=answer["proof"],notificationsEnabled=False,ackIds=[b.notice_id],
                        blocked=[dict(id=a.notice_id,reason="permission_denied")])
    assert not (await health(r))["pushBound"] and (await health(r))["phoneNotificationsEnabled"] is False
    assert a.state=="queued" and b.state=="delivered"
    for mode in ("unknown","private","duplicate","badbool","oversize"):
        r=Rig()
        lane=NoticeLane(SimpleNamespace(status="ready",current=lambda:True,service=SimpleNamespace(notices=r.hub)))
        a=await r.publish("done",mode)
        answer=await packet("hello")
        answer=await packet("poll",proof=answer["proof"],events=EVENTS,androidPush=PENDING)
        entry=dict(id=a.notice_id,reason="notify_failed")
        ids=[]
        if mode=="unknown":entry["id"]="ntc_"+"b"*24
        if mode=="private":entry["reason"]="PRIVATE"
        if mode=="duplicate":ids=[a.notice_id]
        if mode=="oversize":ids=[a.notice_id]*9
        assert await packet("ack",proof=answer["proof"],notificationsEnabled=0 if mode=="badbool" else True,
                            ackIds=ids,blocked=[entry]) is None
        assert not a.blocked_reason and a.state=="queued"
    print("PASS authenticated NoticeLane poll and ACK, blocked-only, mixed, old default and malformed reports")


async def transport():
    class Reply:
        status=401
        raw=b'{"code":"80200001","msg":"PRIVATE"}'
        async def __aenter__(self):return self
        async def __aexit__(self,*args):pass
        def post(self,*args,**kw):
            assert not kw["allow_redirects"]
            return self
        async def iter_chunked(self,n):
            for p in range(0,len(self.raw),n):
                yield self.raw[p:p+n]
    reply=Reply()
    reply.content=reply
    with patch("aiohttp.ClientSession",return_value=reply):
        for raw,code in [(reply.raw,"80200001"),(b"bad",None),(b"X"*16385,None)]:
            reply.raw=raw
            try:
                await post_json("https://test.invalid")
                raise AssertionError()
            except VendorError as e:
                assert e.http==401 and e.code==code and "PRIVATE" not in str(e)
    print("PASS HTTP non-200, malformed, oversize and suppressed vendor details")


async def main():
    with tempfile.TemporaryDirectory() as folder, patch("aiohttp.ClientSession",side_effect=AssertionError("offline")):
        await terminal()
        await restart(Path(folder))
        await reschedule()
        await codes(Path(folder))
        await race()
        await wire()
        await transport()


if __name__ == "__main__":
    asyncio.run(main())

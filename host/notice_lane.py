"""Optional, authenticated, status-only long poll. No media or control session."""
import hmac
import re
import secrets
import time
from aiohttp import web
from session_labels import status_fields


BLOCK_REASONS = frozenset({"permission_denied", "notifications_disabled", "channel_blocked",
                           "notification_service_unavailable", "notify_failed", "not_posted_by_system",
                           "filtered_by_user"})


class NoticeLane:
    def __init__(self, owner):
        self.owner = owner
        self.claim = None
        self.ids = set()
        self.recent = {}
        self.generation = 0

    def guard(self):
        if not self.owner.current() or self.owner.status != 'ready':
            raise web.HTTPUnauthorized()

    async def response(self, phone, call, data):
        # Called only after PairChannel.open authenticated the paired device and call.
        self.guard()
        if data.get('purpose') != 'status-v1':
            return
        now = time.monotonic()
        issued = data.get('issued')
        nonce = data.get('request')
        if (type(issued) is not int or abs(time.time()-issued)>90 or not isinstance(nonce,str)
                or not re.fullmatch('[a-f0-9]{32}',nonce)):
            return
        mode = data.get('op')
        answer = {'request': nonce, 'purpose': 'status-v1'}
        if mode == 'hello':
            self.recent = {k:v for k,v in self.recent.items() if now-v < 190}
            if call in self.recent or len(self.recent)>=48:
                return
            self.recent[call] = now
            self.generation += 1
            # Supersede a long poll from before the handover. Its response must
            # never replace this call's proof or consume a waiting notification.
            if self.generation > 1:
                self.owner.service.notices._pull_wake.set()
            self.ids.clear()
        else:
            claim, proof = self.claim, data.get('proof')
            if (not claim or claim[:2] != (phone, call) or now>claim[3] or not isinstance(proof,str)
                    or not proof.isascii() or not hmac.compare_digest(claim[2], proof)):
                return
            self.claim = None
            generation = self.generation
            def check_call():
                self.guard()
                if self.generation != generation:
                    raise web.HTTPUnauthorized()
            hub = self.owner.service.notices
            enabled = data.get('notificationsEnabled', True)
            if type(enabled) is not bool:
                return
            if mode == 'poll':
                req = dict(waitSeconds=16, limit=8, events=data.get('events'), notificationsEnabled=enabled)
                if 'androidPush' in data:
                    req['androidPush'] = data['androidPush']
                    if data.get('pushReport') == 1:
                        req['pushReport'] = 1
                batch = await hub.handle_http_pull(req, check_call)
                check_call()
                events = []
                for item in batch['notices']:
                    # Older phones continue to get only the status envelope.
                    events.append(status_fields(item, data.get('labels')==1))
                self.ids = {entry['id'] for entry in events}
                answer.update(epoch=batch['epoch'], notices=events, blockedAck=True)
                if 'pushState' in batch:
                    answer['pushState'] = batch['pushState']
                if 'pushReport' in batch:
                    answer['pushReport'] = batch['pushReport']
            elif mode == 'ack':
                ids = data.get('ackIds')
                blocked = data.get('blocked', [])
                if (not isinstance(ids, list) or not isinstance(blocked, list)
                        or not 1 <= len(ids) + len(blocked) <= 8):
                    return
                seen = set()
                for entry in blocked:
                    if (not isinstance(entry, dict) or set(entry) != {'id', 'reason'}
                            or not isinstance(entry['reason'], str) or entry['reason'] not in BLOCK_REASONS):
                        return
                for nid in ids + [entry['id'] for entry in blocked]:
                    if not isinstance(nid, str) or nid not in self.ids or nid in seen:
                        return
                    seen.add(nid)
                await hub.handle_http_ack(dict(ackIds=ids, blocked=blocked, notificationsEnabled=enabled))
                check_call()
                self.ids.clear()
            else:
                return
        self.guard()
        answer['proof'] = secrets.token_hex(16)
        self.claim = (phone, call, answer['proof'], time.monotonic()+45)
        return answer

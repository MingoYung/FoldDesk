"""Comprehensive isolated QA for Fold Desk 0.6.2 Harness -> Phone Notifications.

Exercises the real host TLS service, real Win32 SDDL-protected Named Pipe IPC,
and the compiled folddesk-notify.exe CLI using strictly synthetic identities
and temporary state directories (never touches production Fold Desk state).
"""
import argparse
import asyncio
import ctypes
from ctypes import wintypes
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

import aiohttp
from aiohttp import web

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'host'))
from direct_host import Service
from direct_identity import HostIdentity
import harness_notice
import harness_pipe


class DummySession:
    def __init__(self):
        self.closed = asyncio.Event()
        self.phase = 'connected'
        self.expired = False

    async def answer(self, sdp):
        return 'v=0 synthetic'

    async def close(self):
        self.closed.set()


def inspect_pipe_sddl(pipe_name):
    """Verify the live Named Pipe kernel DACL allows ONLY the current user SID."""
    adv = ctypes.WinDLL('advapi32', use_last_error=True)
    k32 = ctypes.WinDLL('kernel32', use_last_error=True)

    GetNamedSecurityInfoW = adv.GetNamedSecurityInfoW
    GetNamedSecurityInfoW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
        ctypes.POINTER(wintypes.LPVOID), ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID), ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
    ]
    GetNamedSecurityInfoW.restype = wintypes.DWORD

    ConvertSDToStringSDW = adv.ConvertSecurityDescriptorToStringSecurityDescriptorW
    ConvertSDToStringSDW.argtypes = [
        wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD,
        ctypes.POINTER(wintypes.LPWSTR), ctypes.POINTER(wintypes.DWORD),
    ]
    ConvertSDToStringSDW.restype = wintypes.BOOL

    LocalFree = k32.LocalFree
    LocalFree.argtypes = [wintypes.HLOCAL]
    LocalFree.restype = wintypes.HLOCAL

    SE_KERNEL_OBJECT = 6
    DACL_SECURITY_INFORMATION = 0x00000004
    sd = wintypes.LPVOID()
    dacl = wintypes.LPVOID()
    # Open handle directly with READ_CONTROL to query kernel security descriptor.
    CreateFileW = k32.CreateFileW
    CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    CreateFileW.restype = wintypes.HANDLE
    GetSecurityInfo = adv.GetSecurityInfo
    GetSecurityInfo.argtypes = [
        wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
        ctypes.POINTER(wintypes.LPVOID), ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID), ctypes.POINTER(wintypes.LPVOID),
        ctypes.POINTER(wintypes.LPVOID),
    ]
    GetSecurityInfo.restype = wintypes.DWORD
    CloseHandle = k32.CloseHandle
    CloseHandle.argtypes = [wintypes.HANDLE]
    CloseHandle.restype = wintypes.BOOL

    READ_CONTROL = 0x00020000
    OPEN_EXISTING = 3
    h = CreateFileW(pipe_name, READ_CONTROL, 0, None, OPEN_EXISTING, 0, None)
    if h == ctypes.c_void_p(-1).value or not h:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        rc = GetSecurityInfo(h, SE_KERNEL_OBJECT, DACL_SECURITY_INFORMATION,
                             None, None, ctypes.byref(dacl), None, ctypes.byref(sd))
        if rc != 0:
            raise ctypes.WinError(rc)
        try:
            str_ptr = wintypes.LPWSTR()
            if not ConvertSDToStringSDW(sd, 1, DACL_SECURITY_INFORMATION, ctypes.byref(str_ptr), None):
                raise ctypes.WinError(ctypes.get_last_error())
            try:
                return str_ptr.value
            finally:
                LocalFree(str_ptr)
        finally:
            LocalFree(sd)
    finally:
        CloseHandle(h)


async def run_cli(cli_exe, args, *, stdin_bytes=None):
    proc = await asyncio.create_subprocess_exec(
        str(cli_exe), *args,
        stdin=asyncio.subprocess.PIPE if stdin_bytes is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    out, err = await asyncio.wait_for(proc.communicate(stdin_bytes), timeout=35)
    text_out = out.decode('utf-8')
    text_err = err.decode('utf-8')
    parsed = None
    stripped = text_out.strip()
    if stripped.startswith('{'):
        parsed = json.loads(stripped)
    return proc.returncode, parsed, text_out, text_err


async def run_suite(cli_exe, report_json):
    results = {}
    sid_text, _, _ = harness_pipe.current_user_sid()

    # 1. Guide consistency between CLI output and desktop/ui/harness-guide-data.js
    rc, _, guide_stdout, _ = await run_cli(
        cli_exe, ['guide', '--exe-path', r'C:\Program Files\FoldDesk\folddesk-notify.exe'])
    assert rc == 0, f'guide failed: {rc}'
    ui_data_js = (ROOT / 'desktop' / 'ui' / 'harness-guide-data.js').read_text(encoding='utf-8')
    m = re.search(r'text:\s*\r?\n?(".*?")\s*\r?\n?\s*\};', ui_data_js, re.S)
    assert m, 'Could not parse embedded text in desktop/ui/harness-guide-data.js'
    ui_guide_text = json.loads(m.group(1))
    assert guide_stdout.replace('\r\n', '\n') == ui_guide_text.replace('\r\n', '\n'), (
        'CLI guide output and desktop/ui/harness-guide-data.js diverged!')
    # Verify release-team audit requirements in the guide text
    assert 'phoneConfirmed=false' in guide_stdout and '不确认任何一条消息已送达' in guide_stdout
    assert 'phoneConfirmed=true' in guide_stdout and '不保证用户本人已看到或阅读' in guide_stdout
    assert 'waitTimedOut=true' in guide_stdout and 'waitTimedOut=false' in guide_stdout
    assert 'idempotency_conflict' in guide_stdout and 'retryAfterSeconds' in guide_stdout
    results['guide_sync_and_semantics'] = {
        'pass': True,
        'bytes': len(guide_stdout.encode('utf-8')),
    }

    # 2. Host unavailable (non-running state dir)
    with tempfile.TemporaryDirectory(prefix='fd-notify-dead-') as dead_dir:
        rc, data, _, _ = await run_cli(cli_exe, ['health', '--state-dir', dead_dir])
        assert rc == 3 and data['status'] == 'host_unavailable' and data['phoneConfirmed'] is False
        rc2, data2, _, _ = await run_cli(cli_exe, [
            'send', '--state-dir', dead_dir, '--event', 'start', '--title', '离线检查', '--no-wait'])
        assert rc2 == 3 and data2['status'] == 'host_unavailable' and data2['queued'] is False
    results['host_unavailable'] = {'pass': True, 'exitCode': 3}

    # 3. Full live host + pinned TLS + Win32 Named Pipe suite
    fake_now = [time.monotonic()]
    with tempfile.TemporaryDirectory(prefix='fd-notify-main-') as folder:
        identity = HostIdentity(folder)
        service = Service(identity, DummySession, notify=lambda _: None)
        # Swap hub clock cleanly to allow deterministic TTL expiry verification later.
        service.notices._clock = lambda: fake_now[0]
        runner = web.AppRunner(service.application(), access_log=None)
        await runner.setup()
        await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
        port = runner.addresses[0][1]
        url = f'https://127.0.0.1:{port}'
        pin = aiohttp.Fingerprint(bytes.fromhex(identity.fingerprint))

        try:
            # 3a. Verify kernel SDDL DACL on Named Pipe restricts strictly to current user SID
            sddl = inspect_pipe_sddl(service.notices.pipe_name)
            assert sddl.startswith('D:P(') and sddl.count('(') == 1, f'Unexpected pipe SDDL: {sddl}'
            trustee = sddl.rsplit(';', 1)[-1].rstrip(')')
            assert trustee == sid_text or (trustee == 'LA' and sid_text.endswith('-500')), (
                f'Pipe DACL trustee {trustee} does not match current user {sid_text}: {sddl}')
            for forbidden in ('WD', 'BU', 'AU', 'AN', 'BG', 'BA', 'SY'):
                assert f';;;{forbidden})' not in sddl, f'Forbidden SID {forbidden} in pipe SDDL: {sddl}'
            results['pipe_dacl_current_user_only'] = {'pass': True, 'sddl': sddl, 'userSid': sid_text}

            # 3b. Unpaired host rejects send & reports unpaired on health
            rc, h_unpaired, _, _ = await run_cli(cli_exe, ['health', '--state-dir', folder])
            assert rc == 4 and h_unpaired['status'] == 'unpaired' and h_unpaired['paired'] is False
            assert h_unpaired['phoneConfirmed'] is False
            rc, s_unpaired, _, _ = await run_cli(cli_exe, [
                'send', '--state-dir', folder, '--event', 'start', '--title', '未配对拦截', '--no-wait'])
            assert rc == 4 and s_unpaired['status'] == 'unpaired' and s_unpaired['queued'] is False
            results['unpaired_rejection'] = {'pass': True, 'exitCode': 4}

            async with aiohttp.ClientSession(trust_env=False) as http:
                async def phone_post(path, payload, token=None, headers=None, ssl_opt=None):
                    hdrs = dict(headers or {})
                    if token is not None:
                        hdrs['Authorization'] = 'Bearer ' + token
                    async with http.post(url + path, ssl=(ssl_opt or pin), json=payload, headers=hdrs) as resp:
                        txt = await resp.text()
                        return resp.status, (json.loads(txt) if resp.status == 200 else txt)

                # Pair Phone A
                code_a = service.new_code()
                st, pair_a = await phone_post('/pair', {'code': code_a, 'deviceName': 'Synthetic Phone A'})
                assert st == 200
                token_a = pair_a['token']

                # 3c. Security checks on /notice/pull & /notice/ack
                assert (await phone_post('/notice/pull', {'waitSeconds': 0}))[0] == 401
                assert (await phone_post('/notice/pull', {'waitSeconds': 0}, token='wrong'))[0] == 401
                assert (await phone_post('/notice/pull', {'waitSeconds': 0}, token=token_a,
                                         headers={'Origin': 'https://evil.example'}))[0] == 403
                assert (await phone_post('/notice/ack', {'ackIds': []}))[0] == 401
                try:
                    await phone_post('/notice/pull', {'waitSeconds': 0}, token=token_a,
                                     ssl_opt=aiohttp.Fingerprint(bytes(32)))
                except aiohttp.ServerFingerprintMismatch:
                    pass
                else:
                    raise AssertionError('Bad TLS pin was accepted on /notice/pull')
                results['tls_auth_origin_guard'] = {'pass': True}

                # 3d. health ready != phoneConfirmed (Release team audit item!)
                rc, h_ready, _, _ = await run_cli(cli_exe, ['health', '--state-dir', folder])
                assert rc == 0 and h_ready['status'] == 'ready' and h_ready['paired'] is True
                assert h_ready['queued'] is False and h_ready['phoneConfirmed'] is False
                assert h_ready['phoneOnline'] is False
                # Verify health does not leak token or private key or fingerprint
                raw_h = json.dumps(h_ready)
                assert token_a not in raw_h and identity.fingerprint not in raw_h
                results['health_readiness_distinct_from_delivery'] = {
                    'pass': True,
                    'exitCode': rc,
                    'status': h_ready['status'],
                    'phoneConfirmed': h_ready['phoneConfirmed'],
                    'queued': h_ready['queued'],
                }

                # 3e. Queued (--no-wait) vs Wait-Timeout (--wait 1) vs Phone-Confirmed (delivered)
                rc1, q_nowait, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder,
                    '--event', 'start', '--task-id', 'job-42',
                    '--title', '开始构建\u202E测试', '--stage', '步骤1', '--progress', '10',
                    '--body', '第一行\nhttps://example.invalid/no-open',
                    '--source', 'qa-harness', '--idempotency-key', 'job-42:start', '--no-wait',
                ])
                assert rc1 == 10 and q_nowait['status'] == 'queued'
                assert q_nowait['queued'] is True and q_nowait['phoneConfirmed'] is False
                assert q_nowait['waitTimedOut'] is False
                id1 = q_nowait['noticeId']

                # Advance real/fake clock slightly while testing wait timeout
                async def tick_clock_for(seconds):
                    end = time.monotonic() + seconds
                    while time.monotonic() < end:
                        fake_now[0] = time.monotonic()
                        await asyncio.sleep(0.05)

                fake_now[0] = time.monotonic()
                tick_task = asyncio.create_task(tick_clock_for(1.5))
                rc2, q_timeout, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder,
                    '--event', 'progress', '--task-id', 'job-42',
                    '--title', '测试阶段进度', '--stage', '步骤2', '--progress', '55',
                    '--idempotency-key', 'job-42:p55', '--wait', '0.6',
                ])
                await tick_task
                assert rc2 == 10 and q_timeout['status'] == 'queued'
                assert q_timeout['queued'] is True and q_timeout['phoneConfirmed'] is False
                assert q_timeout['waitTimedOut'] is True
                id2 = q_timeout['noticeId']

                # Phone pulls both queued notices -> verify BiDi override stripped & URL stays plain text
                st, pulled = await phone_post('/notice/pull', {
                    'waitSeconds': 0, 'limit': 16, 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200 and len(pulled['notices']) == 2
                epoch_a = pulled['epoch']
                assert pulled['notices'][0]['id'] == id1
                assert '\u202e' not in pulled['notices'][0]['title'].lower()
                assert pulled['notices'][0]['title'] == '开始构建测试'
                assert pulled['notices'][1]['id'] == id2 and pulled['notices'][1]['progress'] == 55

                # Phone ACKs ONLY id1 (not id2) -> verify exact per-noticeId confirmation
                st, ack1 = await phone_post('/notice/ack', {
                    'ackIds': [id1], 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200 and ack1['confirmed'] == [id1] and ack1['pendingCount'] == 1

                rc_st1, st1, _, _ = await run_cli(cli_exe, ['status', '--state-dir', folder, '--id', id1])
                assert rc_st1 == 0 and st1['status'] == 'delivered' and st1['phoneConfirmed'] is True
                rc_st2, st2, _, _ = await run_cli(cli_exe, ['status', '--state-dir', folder, '--id', id2])
                assert rc_st2 == 10 and st2['status'] == 'queued' and st2['phoneConfirmed'] is False
                results['queued_vs_timeout_vs_delivered'] = {
                    'pass': True,
                    'noWait': {'exitCode': rc1, 'waitTimedOut': q_nowait['waitTimedOut']},
                    'waitTimeout': {'exitCode': rc2, 'waitTimedOut': q_timeout['waitTimedOut']},
                    'confirmed': {'exitCode': rc_st1, 'phoneConfirmed': st1['phoneConfirmed']},
                    'unconfirmed': {'exitCode': rc_st2, 'phoneConfirmed': st2['phoneConfirmed']},
                }

                # 3f. Disconnect & retry delivery for unacked id2
                fake_now[0] += 2.5
                st, pulled_retry = await phone_post('/notice/pull', {
                    'waitSeconds': 0, 'limit': 16, 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200 and [n['id'] for n in pulled_retry['notices']] == [id2]
                st, ack2 = await phone_post('/notice/ack', {
                    'ackIds': [id2], 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200 and ack2['pendingCount'] == 0
                results['disconnect_and_retry_redelivery'] = {'pass': True}

                # 3g. Live long-poll push + real-time CLI exitCode 0 confirmation + stdin-json
                async def phone_live_consumer():
                    st_p, data_p = await phone_post('/notice/pull', {
                        'waitSeconds': 8, 'limit': 16, 'notificationsEnabled': True
                    }, token=token_a)
                    assert st_p == 200 and len(data_p['notices']) == 1
                    nid = data_p['notices'][0]['id']
                    st_a, _ = await phone_post('/notice/ack', {
                        'ackIds': [nid], 'notificationsEnabled': True
                    }, token=token_a)
                    assert st_a == 200
                    return data_p['notices'][0]

                stdin_payload = json.dumps({
                    'event': 'done',
                    'taskId': 'job-42',
                    'title': '全部构建通过',
                    'stage': '发布验收',
                    'progress': 100,
                    'body': '第一行：编译通过\n第二行：测试全绿',
                    'idempotencyKey': 'job-42:done',
                    'waitSeconds': 8,
                }, ensure_ascii=False).encode('utf-8')
                consumer_task = asyncio.create_task(phone_live_consumer())
                await asyncio.sleep(0.1)
                rc_done, res_done, _, _ = await run_cli(
                    cli_exe, ['send', '--state-dir', folder, '--stdin-json'], stdin_bytes=stdin_payload)
                delivered_wire = await consumer_task
                assert rc_done == 0 and res_done['status'] == 'delivered' and res_done['phoneConfirmed'] is True
                assert delivered_wire['body'] == '第一行：编译通过\n第二行：测试全绿'
                results['live_longpoll_and_stdin_json'] = {'pass': True, 'noticeId': res_done['noticeId']}

                # 3h. Idempotency dedup hit vs payload conflict
                rc_dup, res_dup, _, _ = await run_cli(
                    cli_exe, ['send', '--state-dir', folder, '--stdin-json'], stdin_bytes=stdin_payload)
                assert rc_dup == 0 and res_dup['deduplicated'] is True
                assert res_dup['noticeId'] == res_done['noticeId'] and res_dup['phoneConfirmed'] is True

                rc_conf, res_conf, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder,
                    '--event', 'done', '--task-id', 'job-42',
                    '--title', '篡改后的不同标题', '--idempotency-key', 'job-42:done', '--no-wait',
                ])
                assert rc_conf == 2 and res_conf['status'] == 'idempotency_conflict' and res_conf['ok'] is False
                results['idempotency_dedup_and_conflict'] = {'pass': True}

                # 3i. Phone permission denied -> NEVER marked delivered, recovers when permission restored
                async def phone_permission_denied_consumer():
                    st_p, data_p = await phone_post('/notice/pull', {
                        'waitSeconds': 6, 'limit': 16, 'notificationsEnabled': False
                    }, token=token_a)
                    assert st_p == 200 and len(data_p['notices']) == 1
                    nid = data_p['notices'][0]['id']
                    st_a, _ = await phone_post('/notice/ack', {
                        'ackIds': [],
                        'blocked': [{'id': nid, 'reason': 'permission_denied'}],
                        'notificationsEnabled': False,
                    }, token=token_a)
                    assert st_a == 200
                    return nid

                perm_task = asyncio.create_task(phone_permission_denied_consumer())
                await asyncio.sleep(0.1)
                rc_blk, res_blk, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'fail',
                    '--title', '权限未给测试', '--wait', '6', '--idempotency-key', 'perm-case-1',
                ])
                blocked_id = await perm_task
                assert rc_blk == 10 and res_blk['status'] == 'queued'
                assert res_blk['phoneConfirmed'] is False and res_blk['phoneBlockedReason'] == 'permission_denied'
                assert res_blk['phoneNotificationsEnabled'] is False
                # Now phone restores notification permission -> immediate redelivery & ACK
                st, redelivered = await phone_post('/notice/pull', {
                    'waitSeconds': 0, 'limit': 16, 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200 and [n['id'] for n in redelivered['notices']] == [blocked_id]
                st, _ = await phone_post('/notice/ack', {
                    'ackIds': [blocked_id], 'notificationsEnabled': True
                }, token=token_a)
                assert st == 200
                rc_rec, res_rec, _, _ = await run_cli(cli_exe, ['status', '--state-dir', folder, '--id', blocked_id])
                assert rc_rec == 0 and res_rec['status'] == 'delivered' and res_rec['phoneConfirmed'] is True
                results['phone_permission_denied_and_recovery'] = {'pass': True}

                # 3j. Input validation rejections
                rc_bad1, bad1, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'bogus', '--title', 'x', '--no-wait'])
                assert rc_bad1 == 2 and bad1['status'] == 'invalid_argument'
                rc_bad2, bad2, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'progress', '--title', 'a' * 121, '--no-wait'])
                assert rc_bad2 == 2 and bad2['status'] == 'invalid_argument'
                rc_bad3, bad3, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'progress', '--title', 'ok',
                    '--body', '\n'.join(f'line {i}' for i in range(9)), '--no-wait'])
                assert rc_bad3 == 2 and bad3['status'] == 'invalid_argument'
                results['validation_guards'] = {'pass': True}

                # 3k. TTL expiration -> exitCode 11 (expired)
                rc_ttl, res_ttl, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'progress', '--title', '短TTL测试',
                    '--ttl', '30', '--no-wait', '--idempotency-key', 'ttl-expire-1',
                ])
                assert rc_ttl == 10
                fake_now[0] += 35.0
                rc_exp, res_exp, _, _ = await run_cli(
                    cli_exe, ['status', '--state-dir', folder, '--id', res_ttl['noticeId']])
                assert rc_exp == 11 and res_exp['status'] == 'expired' and res_exp['phoneConfirmed'] is False
                results['ttl_expiry'] = {'pass': True, 'exitCode': rc_exp}

                # 3l. Concurrent multi-process CLI stress (12 simultaneous folddesk-notify.exe processes)
                conc_count = 12
                acked_ids = []

                async def phone_drain_concurrent():
                    deadline = time.monotonic() + 12.0
                    while len(acked_ids) < conc_count and time.monotonic() < deadline:
                        fake_now[0] = time.monotonic()
                        st_p, d_p = await phone_post('/notice/pull', {
                            'waitSeconds': 2, 'limit': 32, 'notificationsEnabled': True
                        }, token=token_a)
                        assert st_p == 200
                        batch = [n['id'] for n in d_p['notices']]
                        if batch:
                            st_a, _ = await phone_post('/notice/ack', {
                                'ackIds': batch, 'notificationsEnabled': True
                            }, token=token_a)
                            assert st_a == 200
                            acked_ids.extend(batch)

                drain_task = asyncio.create_task(phone_drain_concurrent())
                cli_tasks = [
                    run_cli(cli_exe, [
                        'send', '--state-dir', folder,
                        '--event', 'progress', '--task-id', f'conc-{i}',
                        '--title', f'并发通知 {i}', '--progress', str(min(100, i * 8)),
                        '--idempotency-key', f'conc-key-{i}', '--wait', '10',
                    ])
                    for i in range(conc_count)
                ]
                conc_results = await asyncio.gather(*cli_tasks)
                await drain_task
                assert len(set(acked_ids)) == conc_count
                for rc_i, d_i, _, _ in conc_results:
                    assert rc_i == 0 and d_i['status'] == 'delivered' and d_i['phoneConfirmed'] is True
                results['multiprocess_concurrency'] = {'pass': True, 'processes': conc_count}

                # 3m. Revocation & re-pairing NEVER leaks history to new phone
                for idx in range(3):
                    rc_q, _, _, _ = await run_cli(cli_exe, [
                        'send', '--state-dir', folder, '--event', 'progress',
                        '--title', f'旧手机未发消息 {idx}', '--no-wait',
                    ])
                    assert rc_q == 10
                await service.revoke()
                assert (await phone_post('/notice/pull', {'waitSeconds': 0}, token=token_a))[0] == 401
                assert (await phone_post('/notice/ack', {'ackIds': []}, token=token_a))[0] == 401
                rc_after_rev, d_rev, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', folder, '--event', 'start', '--title', '撤销后拒绝', '--no-wait'])
                assert rc_after_rev == 4 and d_rev['status'] == 'unpaired'

                # Re-pair Phone B -> must see ZERO old notices and fresh epoch
                code_b = service.new_code()
                st, pair_b = await phone_post('/pair', {'code': code_b, 'deviceName': 'Synthetic Phone B'})
                assert st == 200
                token_b = pair_b['token']
                st, pull_b = await phone_post('/notice/pull', {
                    'waitSeconds': 0, 'limit': 32, 'notificationsEnabled': True
                }, token=token_b)
                assert st == 200 and pull_b['notices'] == [] and pull_b['pendingCount'] == 0
                assert pull_b['epoch'] != epoch_a
                rc_old_q, d_old_q, _, _ = await run_cli(cli_exe, [
                    'status', '--state-dir', folder, '--id', res_done['noticeId']])
                assert rc_old_q == 2 and d_old_q['status'] == 'not_found'
                results['revocation_and_repair_no_history_leak'] = {'pass': True}

                # Only the phone chooses. Reject invalid selections before touching the queue.
                async def pull_selected(types, wait=0):
                    return await phone_post('/notice/pull', dict(waitSeconds=wait, events=types), token=token_b)
                async def publish_sample(kind):
                    rc, sent, _, _ = await run_cli(cli_exe, [
                        'send', '--state-dir', folder, '--event', kind, '--title', kind, '--no-wait'])
                    assert rc == 10, sent
                    return sent['noticeId']
                sample = {kind: await publish_sample(kind) for kind in ('progress','start','fail','done')}
                for bad in ([], None, 'done', ['bad'], [1], ['start','start'], [[]]):
                    assert (await pull_selected(bad))[0] == 400
                assert service.session is None
                st, selected = await pull_selected(['done'])
                assert st == 200 and [x['id'] for x in selected['notices']] == [sample['done']]
                assert selected['pendingCount'] == 1
                for kind in ('start','progress','fail'):
                    rc, check, _, _ = await run_cli(cli_exe, [
                        'status','--state-dir',folder,'--id',sample[kind]])
                    assert rc == 12 and check['status']=='filtered' and not check['phoneConfirmed'] and not check['queued']
                st, resp = await phone_post('/notice/ack', {'ackIds': list(sample.values())}, token=token_b)
                assert st == 200 and resp['confirmed'] == [sample['done']]
                waiter = asyncio.create_task(pull_selected(['start','fail'], 4))
                await asyncio.sleep(.07)
                await publish_sample('progress')
                target = await publish_sample('fail')
                st, got = await waiter
                assert st == 200 and [n['id'] for n in got['notices']] == [target]
                assert service.session is None
                await phone_post('/notice/ack', {'ackIds':[target]}, token=token_b)
                earlier = asyncio.create_task(pull_selected(['done'], 3))
                await asyncio.sleep(.11)
                later = asyncio.create_task(pull_selected(['progress'], 3))
                await asyncio.sleep(.11)
                last = await publish_sample('progress')
                assert (await earlier)[1]['notices'] == []
                assert [n['id'] for n in (await later)[1]['notices']] == [last]
                assert service.session is None
                results['completion_only_and_change_during_pull'] = dict(filtered=3, desktopSession=False, passed=True)
        finally:
            await runner.cleanup()
            identity.close()

    # 4. Isolated Queue Limit (64) & Rate Limit (60/min) verification via real CLI + Pipe
    with tempfile.TemporaryDirectory(prefix='fd-notify-limits-') as limit_dir:
        identity = HostIdentity(limit_dir)
        identity.pair('Limit Phone')
        service = Service(identity, DummySession, notify=lambda _: None)
        runner = web.AppRunner(service.application(), access_log=None)
        await runner.setup()
        await web.TCPSite(runner, '127.0.0.1', 0, ssl_context=identity.ssl_context()).start()
        try:
            # 4a. Rate limit: 60 publishes allowed in 60s, 61st returns exitCode 6 + retryAfterSeconds
            for i in range(60):
                rc, d, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', limit_dir, '--event', 'progress',
                    '--title', f'限流计数 {i}', '--no-wait',
                ])
                assert rc == 10 and d['queued'] is True, f'Failed at {i}: rc={rc} d={d}'
            rc_rl, d_rl, _, _ = await run_cli(cli_exe, [
                'send', '--state-dir', limit_dir, '--event', 'progress',
                '--title', '第61条应限流', '--no-wait',
            ])
            assert rc_rl == 6 and d_rl['status'] == 'rate_limited'
            assert isinstance(d_rl.get('retryAfterSeconds'), int) and d_rl['retryAfterSeconds'] >= 1

            # 4b. Queue cap (64): reset rate limiter window and push 4 more -> 64 total, 65th -> exitCode 5 queue_full
            service.notices._ipc_publish_limit.events.clear()
            for i in range(4):
                rc, d, _, _ = await run_cli(cli_exe, [
                    'send', '--state-dir', limit_dir, '--event', 'progress',
                    '--title', f'队列填满 {60 + i}', '--no-wait',
                ])
                assert rc == 10 and d['pendingCount'] == 61 + i
            rc_full, d_full, _, _ = await run_cli(cli_exe, [
                'send', '--state-dir', limit_dir, '--event', 'progress',
                '--title', '第65条应队满', '--no-wait',
            ])
            assert rc_full == 5 and d_full['status'] == 'queue_full' and d_full['pendingCount'] == 64
            results['rate_limit_and_queue_cap'] = {
                'pass': True,
                'rateLimitExit': rc_rl,
                'retryAfterSeconds': d_rl['retryAfterSeconds'],
                'queueFullExit': rc_full,
                'queueLimit': 64,
            }
        finally:
            await runner.cleanup()
            identity.close()

    if report_json:
        report_json.parent.mkdir(parents=True, exist_ok=True)
        report_json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
    print('PASS ALL harness_notice_qa checks:', ', '.join(results.keys()))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cli', required=True, type=Path, help='Path to compiled folddesk-notify.exe')
    parser.add_argument('--report', type=Path, help='Optional JSON output report path')
    a = parser.parse_args()
    asyncio.run(run_suite(a.cli.resolve(strict=True), a.report))

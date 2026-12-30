"""Ultra-low-latency native H.264 Annex-B + JSON control stream over Pinned TLS WebSocket.

Bypasses Python aiortc RTP/SRTP overhead and browser WebRTC jitter buffers on LAN direct routes,
delivering ~15-30ms glass-to-glass latency with DXGI Desktop Duplication + RTX NVENC (DPB=1).
"""
import asyncio
import secrets
from phone_receive import Outbox
from standby import Standby
import desktop_access
from fractions import Fraction
import json
import logging
import queue
import socket
import struct
import sys
import threading
import time

from aiohttp import WSMsgType, web
import av
import numpy as np

from virtual_screen import DisplayLease, screen_mode
from desktop_audio import AudioRouter
from direct_input import InputState, WindowsInput
from direct_media import (
    _h264_options,
    _probe_h264_backend,
    resize,
    valid_bitrate,
)


HEADER_FMT = "!BBHHIHQ"
HEADER_SIZE = struct.calcsize(HEADER_FMT)  # 20 bytes
MSG_VIDEO_H264 = 0x01
FLAG_KEYFRAME = 0x01
CONTROL_IDLE_SEC = 30.0
DEFAULT_TURBO_AUTO_KBPS = 6000
MAX_WRITE_BUFFER_BYTES = 262144


def _split_annex_b_no_filler(raw: bytes) -> bytes:
    """Keep Annex-B 4-byte start codes while stripping NAL type 12 (filler data)."""
    if not raw:
        return b""
    out = bytearray()
    i = 0
    n = len(raw)
    while True:
        idx = raw.find(b"\x00\x00\x01", i)
        if idx == -1:
            break
        start = idx + 3
        nxt = raw.find(b"\x00\x00\x01", start)
        if nxt == -1:
            nal = raw[start:n]
        elif nxt > 0 and raw[nxt - 1] == 0:
            nal = raw[start:nxt - 1]
        else:
            nal = raw[start:nxt]
        if nal and (nal[0] & 0x1F) != 12:
            out += b"\x00\x00\x00\x01"
            out += nal
        if nxt == -1:
            break
        i = nxt
    return bytes(out)


class _GdiFallbackCapture:
    """Fallback when DXGI duplication is unavailable (e.g. headless VM / non-Windows)."""

    def __init__(self):
        if sys.platform == "win32":
            from desktop_capture import WindowsDesktopCapture
            self._cap = WindowsDesktopCapture()
        else:
            import mss
            self._cap = mss.mss(with_cursor=True)

    def acquire_frame(self, timeout_ms=16, force_return=False):
        primary = next(m for m in self._cap.monitors[1:] if m["left"] == 0 and m["top"] == 0)
        shot = self._cap.grab(primary)
        expected = shot.width * shot.height * 4
        frame = av.VideoFrame(shot.width, shot.height, "bgra")
        if len(shot.raw) == expected and frame.planes[0].line_size == shot.width * 4:
            frame.planes[0].update(shot.raw)
        else:
            pixels = np.frombuffer(shot.raw, dtype=np.uint8).reshape(shot.height, shot.width, 4)
            frame = av.VideoFrame.from_ndarray(pixels, format="bgra")
        return frame, True

    def close(self):
        try:
            self._cap.close()
        except Exception:
            pass


class _TurboH264Encoder:
    """Zero-drop, DPB=1, GPU-BGRA hardware H.264 encoder dedicated to the capture worker thread."""

    def __init__(self, kbps, fps=60):
        chosen = _probe_h264_backend() or ("libx264", False)
        self.backend_name, self.is_hardware = chosen
        self.fps = fps if self.is_hardware else 30
        self.virtual_limit=1920
        self.mode = kbps
        self.codec = None
        self._frame_seq = 0
        self._keyframe_requested = True

    @property
    def target_rate(self):
        return self.mode * 1000 if self.mode else DEFAULT_TURBO_AUTO_KBPS * 1000

    @property
    def applied_bitrate(self):
        return self.codec.bit_rate if self.codec else self.target_rate

    def request_keyframe(self):
        self._keyframe_requested = True

    def _open(self, backend, width, height, rate, pix_fmt):
        codec = av.CodecContext.create(backend, "w")
        codec.width, codec.height = width, height
        codec.bit_rate = rate
        codec.pix_fmt = pix_fmt
        codec.framerate = Fraction(self.fps, 1)
        codec.time_base = Fraction(1, self.fps)
        codec.gop_size = self.fps * 10
        codec.max_b_frames = 0
        codec.qmin, codec.qmax = 10, 51
        opts = _h264_options(backend, rate)
        # Allow modest peak headroom on LAN so scrolling text never blurs or stalls.
        opts["maxrate"] = str(max(rate, int(rate * 1.4)))
        opts["bufsize"] = str(max(rate // 2, 250_000))
        codec.options = opts
        return codec

    def configure(self, frame, rate, want_fmt):
        try:
            self.codec = self._open(self.backend_name, frame.width, frame.height, rate, want_fmt)
        except Exception:
            if self.backend_name != "libx264":
                self.backend_name = "libx264"
                self.is_hardware = False
                self.fps = 30
                self.codec = self._open("libx264", frame.width, frame.height, rate, "yuv420p")
            else:
                raise
        self._frame_seq = 0
        self._keyframe_requested = True

    def encode(self, frame):
        rate = self.target_rate
        limit = 720 if rate < 800_000 else 1280 if rate < 1_800_000 else self.virtual_limit if self.is_hardware else 1920
        use_gpu_bgra = (
            self.backend_name == "h264_nvenc"
            and frame.format.name == "bgra"
            and max(frame.width, frame.height) <= limit
            and frame.width % 2 == 0
            and frame.height % 2 == 0
        )
        want_fmt = "bgra" if use_gpu_bgra else "yuv420p"
        if not use_gpu_bgra and (max(frame.width, frame.height) > limit or frame.format.name != "yuv420p"):
            frame = resize(frame, limit)
        codec = self.codec
        if (not codec
                or (frame.width, frame.height) != (codec.width, codec.height)
                or codec.pix_fmt != want_fmt
                or codec.bit_rate != rate):
            # Retire the previous hardware context before opening its replacement.
            codec = self.codec = None
            self.configure(frame, rate, want_fmt)
            if self.codec.pix_fmt == "yuv420p" and frame.format.name != "yuv420p":
                frame = resize(frame, limit)
        is_key = self._keyframe_requested
        frame.pts = self._frame_seq
        frame.time_base = Fraction(1, self.fps)
        self._frame_seq += 1
        frame.pict_type = av.video.frame.PictureType.I if is_key else av.video.frame.PictureType.NONE
        try:
            raw = b"".join(bytes(pkt) for pkt in self.codec.encode(frame))
        except Exception:
            if self.backend_name != "libx264":
                self.backend_name = "libx264"
                self.is_hardware = False
                self.fps = 30
                if frame.format.name != "yuv420p":
                    frame = resize(frame, limit)
                self.configure(frame, rate, "yuv420p")
                is_key = True
                frame.pts = 0
                frame.time_base = Fraction(1, self.fps)
                self._frame_seq = 1
                frame.pict_type = av.video.frame.PictureType.I
                raw = b"".join(bytes(pkt) for pkt in self.codec.encode(frame))
            else:
                raise
        self._keyframe_requested = False
        annex_b = _split_annex_b_no_filler(raw)
        return annex_b, frame.width, frame.height, is_key


class NativeTurboSession:
    """Single paired-phone ultra-low-latency stream session matching Service's session contract."""

    def __init__(self, *, bind_ip, bitrate_kbps=0, on_bitrate=None,
                 capture_factory=None, input_device=None, audio_sink=None):
        if not valid_bitrate(bitrate_kbps):
            raise ValueError("不支持的桌面码率。")
        self.bind_ip = str(bind_ip)
        self.closed = asyncio.Event()
        self.outbox = Outbox(self._send_json)
        self.switch_ticket = secrets.token_hex(16)
        self._closing = False
        self._close_task = None
        self._ws = None
        self._transport = None
        self._on_bitrate = on_bitrate
        self._capture_factory = capture_factory
        self._screen_mode="off"
        self._input = InputState(input_device if input_device is not None else WindowsInput())
        self._encoder = _TurboH264Encoder(bitrate_kbps, fps=60)
        self._capture_kind = "unknown"
        self._expires = time.monotonic() + CONTROL_IDLE_SEC
        self.standby = Standby()
        self._stop_worker = threading.Event()
        self._worker_thread = None
        self._loop = None
        self._send_lock = asyncio.Lock()
        # Reserve the slot on the producer thread, before scheduling the I/O
        # wakeup. H.264 frames depend on their predecessors, including the IDR.
        self._video_queue = queue.Queue(maxsize=1)
        self._pending_event = None
        self._sender_task = None
        self._watch_task = None
        self._peer_ip = ""
        self._peer_port = 0
        self._local_ip = ""
        self._local_port = 0
        self.audio = AudioRouter(audio_sink, self._schedule_status, self._send_audio)
        self._frames_sent = 0
        self._bytes_sent = 0

    @property
    def expired(self):
        return time.monotonic() >= self._expires

    @property
    def phase(self):
        if self._closing or self.expired:
            return "releasing"
        if self._ws is not None and not self._ws.closed:
            return "connected"
        return "connecting"

    def selected_route(self):
        if self._ws is None or self._ws.closed:
            return None
        return {
            "localAddress": self._local_ip or self.bind_ip,
            "localPort": self._local_port,
            "remoteAddress": self._peer_ip,
            "remotePort": self._peer_port,
            "protocol": "tls-tcp",
            "candidateType": "host",
        }

    def set_bitrate(self, kbps):
        if not valid_bitrate(kbps):
            raise ValueError("码率须为自动或 500–12000 kbps 的整数。")
        if kbps != self._encoder.mode:
            if self._on_bitrate:
                self._on_bitrate(kbps)
            self._encoder.mode = kbps
            self._encoder.request_keyframe()
        self._schedule_status()

    def _status_payload(self):
        return {
            "type": "status", "standbyV": 1, **self.standby.reader_status(), "repairV": 1, "switch": self.switch_ticket, "fileReceive": True,
            "transport": "turbo",
            "bitrateKbps": self._encoder.mode,
            "encoderKbps": self._encoder.applied_bitrate // 1000,
            "videoCodec": "h264",
            "videoEncoder": self._encoder.backend_name,
            "capture": self._capture_kind,
            "fps": self._encoder.fps,
            **self.audio.status(),
            "textInput": True,
            "relativePointer": True,
        }

    async def _send_audio(self, packet):
        ws = self._ws
        if self.standby.paused or self._closing or ws is None or ws.closed or self._is_backed_up() or self._send_lock.locked():
            return
        async with self._send_lock:
            await asyncio.wait_for(ws.send_bytes(b'\x02'+packet), 0.5)

    async def _send_json(self, payload):
        ws = self._ws
        if self._closing or ws is None or ws.closed:
            return
        text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
        async with self._send_lock:
            if payload.get('type')=='standbyNotice' and (not self.standby.paused or payload['id']!=self.standby.last_id):
                return
            if self.standby.paused and payload.get('type') not in ('standbyAck', 'pong', 'standbyNotice','harness'):
                return
            if not self._closing and not ws.closed:
                try:
                    await ws.send_str(text)
                except Exception:
                    self._trigger_close()

    def _schedule_status(self):
        if self._loop and not self._loop.is_closed() and not self._closing:
            asyncio.create_task(self._send_json(self._status_payload()))

    def _is_backed_up(self):
        tr = self._transport
        if tr is None:
            return False
        try:
            return tr.get_write_buffer_size() > MAX_WRITE_BUFFER_BYTES
        except Exception:
            return False

    def _enqueue_video_from_thread(self, packet_bytes, epoch):
        if self._closing or self._loop is None or self._loop.is_closed():
            return
        self._video_queue.put_nowait((epoch, packet_bytes))
        try:
            self._loop.call_soon_threadsafe(self._pending_event.set)
        except RuntimeError:
            self._take_video()

    def _take_video(self):
        try:
            frame = self._video_queue.get_nowait()
            self._video_queue.task_done()
            return frame
        except queue.Empty:
            return None

    def _open_capture(self, *, prefer_dxgi=True):
        if self._capture_factory is not None:
            self._capture_kind = "custom"
            return self._capture_factory()
        if prefer_dxgi and sys.platform == "win32":
            try:
                from dxgi_capture import DxgiDesktopCapture
                cap = DxgiDesktopCapture()
                self._capture_kind = "dxgi"
                return cap
            except Exception as exc:
                logging.getLogger(__name__).warning("DXGI capture unavailable (%s); falling back to GDI.", exc)
        self._capture_kind = "gdi"
        return _GdiFallbackCapture()

    def set_screen_mode(self, value):
        self._screen_mode=screen_mode(value)

    def _capture_loop(self):
        capture = None
        seq = 0
        origin = time.monotonic()
        startup_flushes = 2
        dxgi_recoveries = 0
        frame_interval = 1.0 / max(15, self._encoder.fps)
        lease=DisplayLease(self._screen_mode if self._capture_factory is None else "off", self._stop_worker)
        def acquire_display(force=False):
            changed=lease.refresh(force)
            self._encoder.virtual_limit=({"1440":2560, "2160":3840}.get(lease.mode,1920)
                                        if lease.active and lease.exact else 1920)
            return changed
        try:
            acquire_display(True)
            if self._stop_worker.is_set():return
            capture = self._open_capture(prefer_dxgi=True)
            if self._loop and not self._loop.is_closed():
                self._loop.call_soon_threadsafe(self._schedule_status)
            epoch = 0
            while not self._stop_worker.is_set() and not self._closing:
                self.standby.capture.wait()
                if self._stop_worker.is_set() or self._closing:
                    break
                if epoch != self.standby.revision:
                    epoch = self.standby.revision
                    self._encoder.request_keyframe()
                    startup_flushes = 2
                if acquire_display():
                    capture.close()
                    capture=self._open_capture(prefer_dxgi=True)
                    self._encoder.request_keyframe()
                t_loop = time.perf_counter()
                frame_interval = 1.0 / max(15, self._encoder.fps)
                if self._is_backed_up() or self._video_queue.full():
                    # Wait for the reliable TCP link to drain before encoding the next frame.
                    # Never drop an already-encoded P-frame and never trigger an IDR keyframe storm.
                    self._stop_worker.wait(0.008)
                    continue
                force_now = self._encoder._keyframe_requested or startup_flushes > 0
                timeout_ms = 8 if force_now else 16
                try:
                    frame, changed = capture.acquire_frame(timeout_ms=timeout_ms, force_return=force_now)
                except PermissionError:
                    # Distinguish genuine lock screen / UAC / Winlogon from transient DWM overlay flips.
                    if self._capture_factory is not None or not desktop_access.unlocked():
                        if self._loop and not self._loop.is_closed():
                            self._loop.call_soon_threadsafe(
                                lambda: asyncio.create_task(self._send_json({
                                    "type": "error",
                                    "message": "桌面采集已结束，请确认 Windows 会话已解锁后重新连接。",
                                }))
                            )
                            self._loop.call_soon_threadsafe(self._trigger_close)
                        return
                    logging.getLogger(__name__).warning(
                        "Transient DXGI access lost on Default desktop; recovering capture seamlessly."
                    )
                    try:
                        capture.close()
                    except Exception:
                        pass
                    capture = None
                    if self._stop_worker.wait(0.08):
                        return
                    if not desktop_access.unlocked():
                        if self._loop and not self._loop.is_closed():
                            self._loop.call_soon_threadsafe(
                                lambda: asyncio.create_task(self._send_json({
                                    "type": "error",
                                    "message": "桌面采集已结束，请确认 Windows 会话已解锁后重新连接。",
                                }))
                            )
                            self._loop.call_soon_threadsafe(self._trigger_close)
                        return
                    acquire_display(True)
                    dxgi_recoveries += 1
                    capture = self._open_capture(prefer_dxgi=(dxgi_recoveries <= 3))
                    self._encoder.request_keyframe()
                    if self._loop and not self._loop.is_closed():
                        self._loop.call_soon_threadsafe(self._schedule_status)
                    continue
                if frame is None or self.standby.paused or epoch != self.standby.revision:
                    continue
                if not changed and not force_now:
                    continue
                annex_b, width, height, is_key = self._encoder.encode(frame)
                if not annex_b:
                    continue
                enc_us10 = min(65535, int((time.perf_counter() - t_loop) * 10000))
                pts_us = max(0, int((time.monotonic() - origin) * 1_000_000))
                flags = FLAG_KEYFRAME if is_key else 0
                seq = (seq + 1) & 0xFFFFFFFF
                header = struct.pack(
                    HEADER_FMT, MSG_VIDEO_H264, flags, width, height, seq, enc_us10, pts_us
                )
                self._enqueue_video_from_thread(header + annex_b, epoch)
                if startup_flushes > 0:
                    startup_flushes -= 1
                # Gentle pacing for non-DXGI fallback (DXGI AcquireNextFrame already paces to DWM vsync).
                if self._capture_kind != "dxgi":
                    elapsed = time.perf_counter() - t_loop
                    remain = frame_interval - elapsed
                    if remain > 0.001:
                        self._stop_worker.wait(remain)
        except Exception as exc:
            logging.getLogger(__name__).warning("Turbo capture loop stopped: %s", exc)
            if self._loop and not self._loop.is_closed():
                self._loop.call_soon_threadsafe(self._trigger_close)
        finally:
            # The capture thread is the sole owner of the encoder. Releasing its
            # context here is safe even on cancellation, failed sends and lease
            # expiry, irrespective of any remaining references to the session.
            self._encoder.codec = None
            try:
                if capture is not None:
                    capture.close()
            finally:
                lease.close()

    async def _video_sender_loop(self):
        ws = self._ws
        evt = self._pending_event
        while not self._closing and ws is not None and not ws.closed:
            await evt.wait()
            evt.clear()
            pending = self._take_video()
            if pending is None:
                continue
            epoch, pkt = pending
            async with self._send_lock:
                if self.standby.paused or epoch != self.standby.revision:
                    continue
                if self._closing or ws.closed:
                    break
                try:
                    await ws.send_bytes(pkt)
                    self._frames_sent += 1
                    self._bytes_sent += len(pkt)
                except Exception:
                    self._trigger_close()
                    break

    async def _watchdog(self):
        while not self._closing:
            await asyncio.sleep(1.0)
            if self.expired:
                self._trigger_close()
                return

    async def _handle_control(self, raw):
        if self._closing or self.expired:
            self._trigger_close()
            return
        kind = None
        try:
            if not isinstance(raw, str) or len(raw) > 1024 or len(raw.encode("utf-8")) > 1024:
                raise ValueError("控制消息过大或格式错误。")
            msg = json.loads(raw)
            if not isinstance(msg, dict):
                raise ValueError("控制消息须为 JSON 对象。")
            kind = msg.get("type")
            transition = self.standby.command(msg)
            if transition:
                if transition == 'reader':
                    self._expires=time.monotonic()+30
                elif transition == 'denied':
                    await self._send_json({'type':'standbyAck','id':msg.get('id'),'paused':False,'denied':True})
                elif transition == 'pause':
                    self._expires = time.monotonic() + msg['seconds']
                    self._take_video()
                    self._input.release()
                    self.outbox.suspend()
                    self.audio.enable(False)
                    self.audio.change(dict(watch=False, output='pc'))
                    await self._send_json(self.standby.reply())
                elif transition == 'resume':
                    self._expires = time.monotonic() + CONTROL_IDLE_SEC
                    await self._send_json(self.standby.reply())
                    await self._send_json(self._status_payload())
                elif transition == 'ping':
                    await self._send_json({'type':'pong'})
                return
            if kind == "download":
                self.outbox.command(msg)
            elif kind == "bitrate":
                self.set_bitrate(msg.get("kbps"))
            elif kind == "ping":
                t = msg.get("t")
                if isinstance(t, (int, float)):
                    await self._send_json({"type": "pong", "t": t})
                await self._send_json(self._status_payload())
            elif kind == "keyframe":
                self._encoder.request_keyframe()
            elif kind == "microphone":
                self.audio.enable(msg.get("enabled"))
            elif kind == "audioRoute":
                self.audio.change(msg)
            elif kind == "disconnect":
                self._trigger_close()
            else:
                self._input.handle(msg)
            self._expires = time.monotonic() + CONTROL_IDLE_SEC
        except (ValueError, TypeError, OverflowError, RecursionError, OSError) as exc:
            err_code = (
                "bitrate" if kind == "bitrate"
                else ("input_rejected" if isinstance(exc, OSError) else "invalid")
            )
            message = str(exc) if isinstance(exc, (OSError, ValueError)) and str(exc) else "无法执行此控制消息。"
            await self._send_json({"type": "error", "code": err_code, "message": message})

    async def serve_websocket(self, request):
        self._loop = asyncio.get_running_loop()
        self._pending_event = asyncio.Event()
        ws = web.WebSocketResponse(compress=False, max_msg_size=65536, autoping=True)
        await ws.prepare(request)
        self._ws = ws
        self._transport = request.transport
        if self._transport is not None:
            sock = self._transport.get_extra_info("socket")
            if sock is not None:
                try:
                    sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, MAX_WRITE_BUFFER_BYTES)
                except OSError:
                    pass
            peer = self._transport.get_extra_info("peername")
            if peer:
                self._peer_ip, self._peer_port = str(peer[0]), int(peer[1])
            sockname = self._transport.get_extra_info("sockname")
            if sockname:
                self._local_ip = str(sockname[0])
                self._local_port = int(sockname[1])

        self._expires = time.monotonic() + CONTROL_IDLE_SEC
        self._sender_task = asyncio.create_task(self._video_sender_loop())
        self._watch_task = asyncio.create_task(self._watchdog())
        self._worker_thread = threading.Thread(
            target=self._capture_loop, name="turbo-capture-nvenc", daemon=True
        )
        self._worker_thread.start()

        try:
            async for msg in ws:
                if self._closing:
                    break
                if msg.type == WSMsgType.TEXT:
                    await self._handle_control(msg.data)
                elif msg.type == WSMsgType.BINARY and not self.standby.paused:
                    self.audio.receive(msg.data)
                elif msg.type in (WSMsgType.CLOSE, WSMsgType.CLOSING, WSMsgType.CLOSED, WSMsgType.ERROR):
                    break
        finally:
            await self.close()
        return ws

    def _trigger_close(self):
        if not self._closing:
            self._closing = True
            self._stop_worker.set()
            self.standby.stop_notices()
            self.standby.capture.set()
            if self._pending_event is not None:
                self._pending_event.set()
            if self._close_task is None and self._loop and not self._loop.is_closed():
                self._close_task = asyncio.create_task(self._finish_close())

    async def close(self):
        self._closing = True
        self._stop_worker.set()
        self.standby.stop_notices()
        self.standby.capture.set()
        if self._pending_event is not None:
            self._pending_event.set()
        if self._close_task is None:
            self._close_task = asyncio.create_task(self._finish_close())
        await asyncio.shield(self._close_task)

    async def _finish_close(self):
        try:
            self._input.release()
            await self.outbox.close()
            await self.audio.close()
            for task in (self._sender_task, self._watch_task):
                if task is not None and not task.done():
                    task.cancel()
            tasks = [t for t in (self._sender_task, self._watch_task) if t is not None]
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            if self._ws is not None and not self._ws.closed:
                try:
                    await asyncio.wait_for(self._ws.close(), timeout=1.5)
                except Exception:
                    pass
            if self._worker_thread is not None and self._worker_thread.is_alive():
                await asyncio.to_thread(self._worker_thread.join, 2.0)
        finally:
            self._take_video()
            self.standby.alerts = None
            self._transport = self._ws = None
            self.closed.set()

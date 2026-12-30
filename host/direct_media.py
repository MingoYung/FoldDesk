"""WebRTC media for one paired phone. The signalling caller authorizes the session."""
import asyncio
import secrets
import threading
from phone_receive import Outbox
from standby import Standby, PausableVideo
from phone_image import ChannelImage
import ipaddress
import json
import logging
import os
import socket
import struct
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction

import av
import ifaddr
import mss
import numpy as np
from aioice.candidate import Candidate, candidate_foundation, candidate_priority
from aioice.ice import StunProtocol, server_reflexive_candidate
from aioice.stun import TransactionError
from aiortc import (RTCBundlePolicy, RTCConfiguration, RTCIceServer, RTCPeerConnection,
                    RTCRtpSender, RTCSessionDescription, VideoStreamTrack)
from aiortc.codecs import is_rtx
from aiortc.codecs.h264 import H264Encoder
from aiortc.codecs.vpx import Vp8Encoder, number_of_threads
from aiortc.mediastreams import MediaStreamError, VIDEO_TIME_BASE, convert_timebase
from aiortc.sdp import H264Profile, SessionDescription, parse_h264_profile_level_id

from desktop_audio import AudioRouter
from direct_input import InputState, WindowsInput


MIN_BITRATE_KBPS = 500
MAX_BITRATE_KBPS = 12000
PUBLIC_STUN_HOST = 'eu-0.turn.peerjs.com'
HANDSHAKE_IDLE = 15
CONTROL_IDLE = 16
SHUTDOWN_LIMIT = 4


def valid_bitrate(kbps):
    return type(kbps) is int and (kbps == 0 or MIN_BITRATE_KBPS <= kbps <= MAX_BITRATE_KBPS)


def resize(frame, max_edge, short_edge=None):
    scale = min(1.0, max_edge / max(frame.width, frame.height))
    if short_edge:
        scale = min(scale, short_edge / min(frame.width, frame.height))
    width = max(2, 2 * int(frame.width * scale / 2))
    height = max(2, 2 * int(frame.height * scale / 2))
    if frame.width == width and frame.height == height:
        if frame.format.name == 'yuv420p':
            return frame
        return frame.reformat(format='yuv420p')
    return frame.reformat(width=width, height=height, format='yuv420p', interpolation='BILINEAR')


from virtual_screen import DisplayLease, screen_mode

class DesktopVideoTrack(VideoStreamTrack):
    """Capture the primary display on one GDI-owning thread, after DTLS is up."""
    def __init__(self, target_fps=30):
        super().__init__()
        self._worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="desktop-capture")
        self._capture = None
        self._origin = None
        self._next = 0.0
        self.target_fps = target_fps
        self.prefer_raw_bgra = False
        self.telemetry = None
        self.screen_mode="off"
        self._lease=None

    def _frame(self):
        if self._lease is None:
            self._lease=DisplayLease(self.screen_mode)
        if self._lease.refresh() and self._capture is not None:
            self._capture.close()
            self._capture=None
        if self.readyState!="live":raise MediaStreamError
        if self._capture is None:
            if sys.platform == 'win32':
                from desktop_capture import WindowsDesktopCapture
                self._capture = WindowsDesktopCapture()
            else:
                self._capture = mss.mss(with_cursor=True)
        primary = next(m for m in self._capture.monitors[1:] if m["left"] == 0 and m["top"] == 0)
        shot = self._capture.grab(primary)
        expected = shot.width * shot.height * 4
        frame = av.VideoFrame(shot.width, shot.height, "bgra")
        if len(shot.raw) == expected and frame.planes[0].line_size == shot.width * 4:
            frame.planes[0].update(shot.raw)
        else:
            pixels = np.frombuffer(shot.raw, dtype=np.uint8).reshape(shot.height, shot.width, 4)
            frame = av.VideoFrame.from_ndarray(pixels, format="bgra")
        if self.prefer_raw_bgra and shot.width <= 1920 and shot.height <= 1080 and shot.width % 2 == 0 and shot.height % 2 == 0:
            return frame
        return resize(frame, 1920, 1080)

    def _remote_frame(self, deadline):
        # Wait only on this track's existing capture worker. A late frame replaces
        # the missed deadline. Do not accumulate work or change Windows timer policy.
        wait = deadline - time.perf_counter()
        if wait > 0:
            time.sleep(wait)
        if self.readyState != "live":
            raise MediaStreamError
        started = time.perf_counter()
        image = self._frame()
        return image, started, time.perf_counter()

    async def recv(self):
        if self.readyState != "live":
            raise MediaStreamError
        loop = asyncio.get_running_loop()
        if self.telemetry is not None and sys.platform == "win32":
            if self._origin is None:
                self._origin = self._next = time.perf_counter()
            fps = max(15, min(60, int(self.target_fps or 30)))
            frame, start, finish = await loop.run_in_executor(self._worker, self._remote_frame, self._next)
            self.telemetry.capture(finish - start)
            self._next = max(self._next + 1 / fps, start + .85 / fps)
            frame.pts = round((start - self._origin) * 90000)
            frame.time_base = Fraction(1, 90000)
            return frame
        if self._origin is None:
            self._origin = self._next = loop.time()
        await asyncio.sleep(max(0, self._next - loop.time()))
        fps = max(15, min(60, int(self.target_fps or 30)))
        self._next = max(self._next + 1 / fps, loop.time())
        frame = await loop.run_in_executor(self._worker, self._frame)
        frame.pts = round((loop.time() - self._origin) * 90000)
        frame.time_base = Fraction(1, 90000)
        return frame

    def stop(self):
        if self.readyState == "ended":
            return
        super().stop()
        if self._lease:self._lease.stop.set()
        def finish():
            try:
                if self._capture is not None:
                    self._capture.close()
            finally:
                if self._lease:self._lease.close()
        self._worker.submit(finish)
        self._worker.shutdown(wait=False)


_H264_BACKENDS = (
    ("h264_nvenc", True),
    ("h264_amf", True),
    ("h264_qsv", True),
    ("libx264", False),
)
_H264_BACKEND_CACHE = None
_H264_BACKEND_PROBED = False


def _h264_options(backend, rate):
    buf = str(max(rate // 2, 200_000))
    cap = str(rate)
    if backend == "h264_nvenc":
        return {
            "profile": "baseline",
            "preset": "p1",
            "tune": "ull",
            "zerolatency": "1",
            "rc": "vbr",
            "delay": "0",
            "bf": "0",
            "refs": "1",
            "dpb_size": "1",
            "forced-idr": "1",
            "repeat-headers": "1",
            "bufsize": buf,
            "maxrate": cap,
        }
    if backend == "h264_amf":
        return {
            "profile": "constrained_baseline",
            "usage": "ultralowlatency",
            "quality": "speed",
            "rc": "vbr_peak",
            "header_insertion_mode": "idr",
            "bufsize": buf,
            "maxrate": cap,
        }
    if backend == "h264_qsv":
        return {
            "profile": "baseline",
            "preset": "veryfast",
            "look_ahead": "0",
            "bufsize": buf,
            "maxrate": cap,
        }
    return {
        "profile": "baseline",
        "preset": "ultrafast",
        "tune": "zerolatency",
        "bframes": "0",
        "repeat-headers": "1",
        "bufsize": buf,
        "maxrate": cap,
    }


def _probe_h264_backend():
    global _H264_BACKEND_CACHE, _H264_BACKEND_PROBED
    if _H264_BACKEND_PROBED:
        return _H264_BACKEND_CACHE
    _H264_BACKEND_PROBED = True
    sample = av.VideoFrame(320, 180, "yuv420p")
    sample.pts = 0
    sample.time_base = Fraction(1, 30)
    sample.pict_type = av.video.frame.PictureType.I
    for name, is_hw in _H264_BACKENDS:
        try:
            codec = av.CodecContext.create(name, "w")
            codec.width, codec.height = 320, 180
            codec.bit_rate = 1_000_000
            codec.pix_fmt = "yuv420p"
            codec.framerate = Fraction(30, 1)
            codec.time_base = Fraction(1, 30)
            codec.gop_size = 300
            codec.max_b_frames = 0
            codec.options = _h264_options(name, 1_000_000)
            raw = b"".join(bytes(p) for p in codec.encode(sample))
            nals = list(H264Encoder._split_bitstream(raw))
            sps = next((n for n in nals if n and (n[0] & 0x1F) == 7), None)
            has_pps = any(n and (n[0] & 0x1F) == 8 for n in nals)
            has_idr = any(n and (n[0] & 0x1F) == 5 for n in nals)
            if sps and len(sps) >= 4 and sps[1] == 0x42 and has_pps and has_idr:
                _H264_BACKEND_CACHE = (name, is_hw)
                return _H264_BACKEND_CACHE
        except Exception:
            continue
    return None


class _SessionEncoder:
    """aiortc cancels its sender without waiting for executor work already running.
    Never reset FFmpeg in the middle of an encode or keep an ended session's codec.
    """
    def __init__(self):
        super().__init__()
        self._state_lock = threading.Lock()
        self._encoding = False
        self._retired = False

    def encode(self, frame, force_keyframe=False):
        with self._state_lock:
            if self._retired or self._encoding:
                return [], 0
            self._encoding = True
        try:
            return self._encode_desktop(frame, force_keyframe)
        finally:
            with self._state_lock:
                self._encoding = False
                retired = self._retired
            if retired:
                self.reset()

    def retire(self):
        with self._state_lock:
            if self._retired:
                return
            self._retired = True
            idle = not self._encoding
        if idle:
            self.reset()


class HardwareH264Encoder(_SessionEncoder, H264Encoder):
    """Low-latency Constrained Baseline H.264 encoder (NVENC/AMF/QSV/libx264)."""
    codec_name = "h264"

    def __init__(self, kbps, backend=None, fps=30, remote=False):
        super().__init__()
        chosen = backend if backend is not None else (_probe_h264_backend() or ("libx264", False))
        self.backend_name, self.is_hardware = chosen
        self.remote = remote
        self.telemetry = None
        self._fps = max(15, min(60, int(fps or 30)))
        self.mode = kbps
        self.estimate = 2_400_000
        self._previous_mode = None
        self._send_after = 0.0
        self._keyframe_requested = True
        self._frame_seq = 0
        self._last_reconfig = 0.0

    @property
    def target_bitrate(self):
        return self._H264Encoder__target_bitrate

    @target_bitrate.setter
    def target_bitrate(self, estimate):
        # The aiortc sender passes authenticated RTCP REMB here.
        self.estimate = max(250_000, min(12_000_000, estimate))

    @property
    def applied_bitrate(self):
        codec = self.codec
        return codec.bit_rate if codec else self.mode * 1000 or self.estimate

    def _open_codec(self, backend, width, height, rate, pix_fmt="yuv420p"):
        codec = av.CodecContext.create(backend, "w")
        codec.width, codec.height = width, height
        codec.bit_rate = rate
        codec.pix_fmt = pix_fmt
        codec.framerate = Fraction(self._fps, 1)
        codec.time_base = Fraction(1, self._fps)
        codec.gop_size = self._fps * 10
        codec.max_b_frames = 0
        codec.qmin, codec.qmax = 10, 51
        opts = _h264_options(backend, rate)
        if self.remote and backend == "h264_nvenc":
            # Bound large refresh frames without starving text edges. The VBV is
            # a rate-control budget, not a queue that delays five output frames.
            opts.update({"preset": "p4", "rc": "cbr", "multipass": "qres",
                         "rc-lookahead": "0", "ldkfs": "1",
                         "bufsize": str(max(64_000, rate * 5 // self._fps))})
        codec.options = opts
        return codec

    def configure(self, frame, rate, pix_fmt="yuv420p"):
        try:
            self.codec = self._open_codec(self.backend_name, frame.width, frame.height, rate, pix_fmt)
        except Exception:
            if self.backend_name != "libx264":
                self.backend_name = "libx264"
                self.is_hardware = False
                self.codec = self._open_codec("libx264", frame.width, frame.height, rate, "yuv420p")
            else:
                raise
        self._keyframe_requested = True
        self._frame_seq = 0
        self._last_reconfig = time.monotonic()

    def _encode_desktop(self, frame, force_keyframe=False):
        mode = self.mode
        rate = mode * 1000 if mode else self.estimate
        self._H264Encoder__target_bitrate = rate
        now = time.monotonic()
        changed = mode != self._previous_mode
        if changed:
            self._send_after = now
            self._previous_mode = mode
        self._keyframe_requested |= force_keyframe
        # Only enforce software skip cap at low bitrates (< 1.8 Mbps) where encoder QP hits floor.
        if rate < 1_800_000 and self._send_after > now + 0.055:
            return [], 0
        encoding_started = time.perf_counter()
        stamp = convert_timebase(frame.pts, frame.time_base, VIDEO_TIME_BASE)
        limit = 720 if rate < 800_000 else 1280 if rate < 1_800_000 else 1920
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
        bitrate_drift = abs(rate - codec.bit_rate) / codec.bit_rate if codec else 1.0
        auto_reconfig = mode == 0 and bitrate_drift > 0.25 and (now - self._last_reconfig) >= 2.0
        manual_reconfig = mode != 0 and bitrate_drift > 0.1
        if (not codec or changed
                or (frame.width, frame.height) != (codec.width, codec.height)
                or codec.pix_fmt != want_fmt
                or manual_reconfig or auto_reconfig):
            codec = self.codec = None
            self.configure(frame, rate, want_fmt)
            if self.codec.pix_fmt == "yuv420p" and frame.format.name != "yuv420p":
                frame = resize(frame, limit)
        frame.pts = self._frame_seq
        frame.time_base = Fraction(1, self._fps)
        self._frame_seq += 1
        frame.pict_type = (
            av.video.frame.PictureType.I
            if self._keyframe_requested
            else av.video.frame.PictureType.NONE
        )
        try:
            raw = b"".join(bytes(packet) for packet in self.codec.encode(frame))
        except Exception:
            if self.backend_name != "libx264":
                self.backend_name = "libx264"
                self.is_hardware = False
                if frame.format.name != "yuv420p":
                    frame = resize(frame, limit)
                self.configure(frame, rate, "yuv420p")
                frame.pts = 0
                frame.time_base = Fraction(1, self._fps)
                self._frame_seq = 1
                frame.pict_type = av.video.frame.PictureType.I
                raw = b"".join(bytes(packet) for packet in self.codec.encode(frame))
            else:
                raise
        self._keyframe_requested = False
        if not raw:
            return [], 0
        # Drop NAL type 12 (filler data) to avoid wasting Wi-Fi airtime.
        nals = [n for n in self._split_bitstream(raw) if n and (n[0] & 0x1F) != 12]
        if not nals:
            return [], 0
        payloads = self._packetize(nals)
        wire_bytes = sum(len(p) for p in payloads)
        if self.telemetry is not None:
            self.telemetry.encoded(time.perf_counter() - encoding_started, wire_bytes, len(payloads), rate)
        self._send_after = min(now + 0.14, max(self._send_after, now - 0.06) + 8 * wire_bytes / rate)
        return payloads, stamp


class DesktopEncoder(_SessionEncoder, Vp8Encoder):
    """Pinned aiortc 1.17.2 VP8 packetization, keyframes and libvpx CBR."""
    codec_name = "vp8"
    backend_name = "libvpx"

    def __init__(self, kbps, fps=30):
        super().__init__()
        self._fps = max(15, min(60, int(fps or 30)))
        self.mode = kbps
        self.estimate = 2_400_000
        self._previous_mode = None
        self._send_after = 0.0
        self._keyframe_requested = False

    @property
    def target_bitrate(self):
        return self._Vp8Encoder__target_bitrate

    @target_bitrate.setter
    def target_bitrate(self, estimate):
        # The aiortc sender passes authenticated RTCP REMB here.
        self.estimate = max(250_000, min(6_000_000, estimate))

    @property
    def applied_bitrate(self):
        codec = self.codec
        return codec.bit_rate if codec else self.mode * 1000 or self.estimate

    def configure(self, frame, rate):
        codec = av.CodecContext.create('libvpx', 'w')
        codec.width, codec.height = frame.width, frame.height
        codec.bit_rate = rate
        codec.pix_fmt = 'yuv420p'
        codec.framerate = Fraction(self._fps, 1)
        codec.time_base = Fraction(1, self._fps)
        codec.gop_size = 3000
        codec.qmin, codec.qmax = 2, 56
        codec.options = {
            'bufsize': str(rate), 'minrate': str(rate), 'maxrate': str(rate),
            'cpu-used': '-10', 'deadline': 'realtime', 'lag-in-frames': '0',
            'noise-sensitivity': '0', 'static-thresh': '0', 'error-resilient': '1',
            'overshoot-pct': '15', 'undershoot-pct': '100', 'partitions': '0',
        }
        codec.thread_count = number_of_threads(frame.width * frame.height, os.cpu_count() or 1)
        self.codec = codec

    def _encode_desktop(self, frame, force_keyframe=False):
        # Publish one value for bit_rate, minrate, maxrate and bufsize for this whole frame.
        mode = self.mode
        rate = mode * 1000 if mode else self.estimate
        self._Vp8Encoder__target_bitrate = rate
        now = time.monotonic()
        changed = mode != self._previous_mode
        if changed:
            self._send_after = now
            self._previous_mode = mode
        self._keyframe_requested |= force_keyframe
        # libvpx can overshoot by several times on noise or fast animation. Skip BEFORE
        # encoding when previous frames exhausted the budget, preserving VP8 references.
        if self._send_after > now + .035:
            return [], 0
        limit = 720 if rate < 800_000 else 1280 if rate < 1_800_000 else 1920
        if max(frame.width, frame.height) > limit:
            frame = resize(frame, limit)
        codec = self.codec
        if (not codec or changed or (frame.width, frame.height) != (codec.width, codec.height)
                or abs(rate - codec.bit_rate) / codec.bit_rate > .1):
            self.configure(frame, rate)
        payloads, stamp = Vp8Encoder.encode(self, frame, self._keyframe_requested)
        self._keyframe_requested = False
        self._send_after = min(now + .15, max(self._send_after, now - .08) + 8 * sum(map(len, payloads)) / rate)
        return payloads, stamp


class _WindowsUdp(StunProtocol):
    async def close(self):
        # On Windows a pending UDP send can leave Proactor in is_closing()
        # without ever delivering connection_lost to aioice. Give the final
        # datagrams a chance to drain, then release only this retiring socket.
        fallback = asyncio.get_running_loop().call_later(.125, self.transport.abort)
        try:
            await super().close()
        finally:
            fallback.cancel()


class _WindowsUdp6(_WindowsUdp):
    """Keep ICE pair addresses as (ip, port); give Windows a full sockaddr_in6 at send time."""

    @staticmethod
    def _wire(addr):
        if len(addr) == 2 and ':' in addr[0]:
            return (addr[0], addr[1], 0, 0)
        return addr

    def send_stun(self, message, addr):
        return super().send_stun(message, self._wire(addr))

    async def send_data(self, data, addr):
        return await super().send_data(data, self._wire(addr))


def bind_gatherer(gatherer, bind_ip, port, public_ip, public_port, on_transport=None, secondary=()):
    """One chosen physical adapter, one UDP port. ICE can nominate either family."""
    connection = gatherer._connection

    async def bind_one(component, bind_ip, port, expected_adapter=None):
        loop = asyncio.get_running_loop()
        family = socket.AF_INET6 if ":" in bind_ip else socket.AF_INET
        endpoint = socket.socket(family, socket.SOCK_DGRAM)
        index = None
        try:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                endpoint.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            if family == socket.AF_INET6:
                endpoint.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
            if sys.platform == "win32":
                adapter = next((a for a in ifaddr.get_adapters()
                                if any((i.ip if isinstance(i.ip, str) else i.ip[0]) == bind_ip for i in a.ips)), None)
                if adapter is None or adapter.index is None:
                    raise OSError("所选网卡地址已变化。")
                index = adapter.index
                if expected_adapter is not None and index != expected_adapter:
                    raise OSError("备用地址不再属于主网卡。")
                # Windows UNICAST_IF is 31 for both families. IPv4 takes network byte order.
                if family == socket.AF_INET:
                    endpoint.setsockopt(socket.IPPROTO_IP, 31, struct.pack("!I", adapter.index))
                else:
                    endpoint.setsockopt(socket.IPPROTO_IPV6, 31, struct.pack("=I", adapter.index))
            endpoint.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1024 * 1024)
            endpoint.bind((bind_ip, port))
            endpoint.setblocking(False)
            protocol_type = StunProtocol
            if sys.platform == 'win32':
                protocol_type = _WindowsUdp6 if family == socket.AF_INET6 else _WindowsUdp
            transport, protocol = await loop.create_datagram_endpoint(lambda: protocol_type(connection), sock=endpoint)
        except BaseException:
            endpoint.close()
            raise
        connection._protocols.append(protocol)
        if on_transport:
            on_transport(transport)
        address, actual_port = transport.get_extra_info("sockname")[:2]
        host = Candidate(foundation=candidate_foundation("host", "udp", address),
                         component=component, transport="udp", priority=candidate_priority(component, "host"),
                         host=address, port=actual_port, type="host")
        protocol.local_candidate = host
        return protocol, host, index

    async def gather_selected(component, addresses, timeout=5):
        loop = asyncio.get_running_loop()
        protocol, host, adapter_index = await bind_one(component, bind_ip, port)
        address, actual_port = host.host, host.port
        candidates = [host]
        # Companion addresses are obtained from the same physical NIC, after
        # authenticated discovery only. Never bind to a wildcard, TUN or new port.
        if secondary and adapter_index is not None and connection.stun_server:
            primary = ipaddress.ip_address(address)
            for raw in secondary:
                try:
                    other = ipaddress.ip_address(raw)
                    if (primary.version == other.version or other.is_loopback or other.is_link_local
                            or other.is_multicast or other.is_unspecified or other.is_reserved
                            or (other.version == 6 and (not other.is_global or other.ipv4_mapped))):
                        continue
                    extra, candidate, _ = await bind_one(component, str(other), actual_port, adapter_index)
                except (OSError, ValueError):
                    continue
                candidates.append(candidate)
                break
        if public_ip:
            candidates.append(Candidate(foundation=candidate_foundation("srflx", "udp", public_ip),
                                        component=component, transport="udp", priority=candidate_priority(component, "srflx"),
                                        host=public_ip, port=public_port, type="srflx",
                                        related_address=address, related_port=actual_port))
        if connection.stun_server and ipaddress.ip_address(address).version == 4:
            try:
                server = connection.stun_server
                if server == (PUBLIC_STUN_HOST, 3478):
                    from fold41_stun import permitted, reflect
                    reflected = await reflect(protocol, permitted(), timeout)
                    if reflected is None:
                        return candidates
                else:
                    reflected, _ = await asyncio.wait_for(
                        server_reflexive_candidate(protocol, server), timeout)
                if (reflected.host, reflected.port) != (public_ip, public_port):
                    candidates.append(reflected)
            except (OSError, TimeoutError, TransactionError):
                pass
        return candidates

    connection.get_component_candidates = gather_selected


def _is_supported_h264_codec(codec):
    if codec.mimeType.lower() != "video/h264":
        return False
    try:
        if int(codec.parameters.get("packetization-mode", "0")) != 1:
            return False
        profile, _ = parse_h264_profile_level_id(str(codec.parameters.get("profile-level-id", "42E01F")))
        return profile in (H264Profile.PROFILE_BASELINE, H264Profile.PROFILE_CONSTRAINED_BASELINE)
    except (ValueError, TypeError):
        return False


def _offer_prefers_h264(raw):
    parsed = SessionDescription.parse(raw)
    video = next((m for m in parsed.media if m.kind == "video"), None)
    if video is None:
        return False
    for codec in video.rtp.codecs:
        if _is_supported_h264_codec(codec):
            return True
        if codec.mimeType.lower() == "video/vp8":
            return False
    return False


def direct_offer(raw):
    if not isinstance(raw, str) or not 1 <= len(raw) <= 131072:
        raise ValueError("无效或过大的 SDP。")
    parsed = SessionDescription.parse(raw)
    kinds = [m.kind for m in parsed.media]
    if sorted(kinds) not in (["application", "video"], ["application", "audio", "video"]):
        raise ValueError("会话须含一条视频和一个控制通道，可选一条麦克风音轨。")
    mids = {m.rtp.muxId for m in parsed.media}
    if len(mids) != len(kinds) or not any(g.semantic == "BUNDLE" and set(g.items) == mids for g in parsed.group):
        raise ValueError("直连模式要求音视频与控制通道共用同一 UDP 连接。")
    # The mobile peer may advertise passive TCP candidates alongside UDP; never dial them.
    direct_lines = []
    has_direct = False
    hidden_address = False
    for line in raw.splitlines():
        if line.startswith("a=candidate:"):
            fields = line.split()
            if len(fields) < 8 or fields[6].lower() != "typ":
                raise ValueError("无效的 ICE 候选。")
            if fields[7].lower() == "relay":
                raise ValueError("此会话要求点对点直连，不接受 TURN 中继。")
            if fields[2].lower() != "udp" or fields[7].lower() not in ("host", "srflx", "prflx"):
                continue
            has_direct = True
            if fields[4].lower().endswith(".local"):
                # Do not bind the OS-wide mDNS multicast service. The controlling phone
                # checks our advertised address, and ICE authenticates its peer-reflexive pair.
                hidden_address = True
                continue
            try:
                ipaddress.ip_address(fields[4])
            except ValueError:
                raise ValueError("ICE 候选地址必须为 IP 或本地 mDNS 名称。") from None
        direct_lines.append(line)
    if not has_direct:
        raise ValueError("手机未提供可用的 UDP 直连候选。")
    if hidden_address:
        direct_lines = [line for line in direct_lines if line != "a=end-of-candidates"]
    video = next(m for m in parsed.media if m.kind == "video")
    has_video_codec = any(
        c.mimeType.lower() == "video/vp8" or _is_supported_h264_codec(c)
        for c in video.rtp.codecs
    )
    if video.direction not in ("recvonly", "sendrecv") or not video.rtcp_mux or not has_video_codec:
        raise ValueError("手机须支持接收 H.264 或 VP8 桌面画面。")
    return "\r\n".join(direct_lines) + "\r\n"


class DirectSession:
    def __init__(self, *, bind_ip, bitrate_kbps=1500, stun_url=None, media_port=47990,
                 public_ip=None, public_udp_port=None, audio_sink=None, on_bitrate=None,
                 video_source=None, input_device=None, secondary=()):
        address = ipaddress.ip_address(bind_ip)
        if address.is_unspecified or address.is_multicast:
            raise ValueError("须选择网卡的单播 IP 地址。")
        if type(media_port) is not int or not (media_port == 0 or 1024 <= media_port <= 65535):
            raise ValueError("媒体端口须为 1024–65535，或 0 自动分配。")
        if public_ip is not None:
            outside = ipaddress.ip_address(public_ip)
            if outside.version != 4 or not outside.is_global or outside.is_multicast or not media_port or address.version != 4:
                raise ValueError("手动端口映射需要公网单播 IPv4、本机 IPv4 和固定媒体端口。")
            if public_udp_port is None:
                public_udp_port = media_port
        if public_udp_port is not None and (not public_ip or type(public_udp_port) is not int or not 1 <= public_udp_port <= 65535):
            raise ValueError("手动映射的公网 UDP 端口无效。")
        if stun_url is not None and (not isinstance(stun_url, str) or not stun_url.startswith("stun:")):
            raise ValueError("仅支持显式配置的 STUN 服务。")
        if not valid_bitrate(bitrate_kbps):
            raise ValueError("不支持的桌面码率。")
        self.bind_ip, self.media_port = str(address), media_port
        self.secondary = tuple(secondary) if stun_url else ()
        self._public_discovery = bool(stun_url)
        self._media_status = None
        self._latency = None
        self.public_ip, self.public_udp_port = public_ip, public_udp_port
        servers = [RTCIceServer(stun_url)] if stun_url else []
        self.pc = RTCPeerConnection(RTCConfiguration(iceServers=servers, bundlePolicy=RTCBundlePolicy.MAX_BUNDLE))
        self.closed = asyncio.Event()
        self._close_task = None
        self.standby = Standby()
        self.picture = ChannelImage(self)
        self._video_sender = None
        self._refresh_after = 0.0
        self.outbox = Outbox(self._send)
        self.switch_ticket = secrets.token_hex(16)
        self._closing = False
        self._media_transports = []
        self._answer_started = False
        self._bitrate_kbps = bitrate_kbps
        self._encoder = DesktopEncoder(bitrate_kbps)
        self._on_bitrate = on_bitrate
        self._video = video_source if video_source is not None else DesktopVideoTrack()
        self._input = InputState(input_device if input_device is not None else WindowsInput())
        self.audio = AudioRouter(audio_sink, self._status)
        self._watch = self._channel = None
        self.pc.on("datachannel", self._attach)
        self.pc.on("connectionstatechange", self._state_changed)
        self.pc.on("track", self._track)
        self._video.on("ended", self._screen_ended)

    async def answer(self, offer_sdp):
        if self._answer_started or self.closed.is_set():
            raise ValueError("此会话已使用。")
        self._answer_started = True
        try:
            direct_sdp = direct_offer(offer_sdp)
            if self._public_discovery:
                from fold41_status import MediaStatus
                self._media_status = MediaStatus(offer_sdp)
                self.pc.on('iceconnectionstatechange', self._ice_status)
            # aiortc selects its common codec list while processing the remote offer.
            # Prefer low-latency hardware H.264 when the mobile peer offers H.264 first,
            # while remaining 100% compatible with VP8-first / 0.6.1 peers.
            video = self.pc.addTransceiver("video", direction="sendonly")
            caps = RTCRtpSender.getCapabilities("video")
            h264_backend = _probe_h264_backend() if _offer_prefers_h264(direct_sdp) else None
            if h264_backend is not None:
                if isinstance(self._video, DesktopVideoTrack):
                    self._video.target_fps = 30
                    self._video.prefer_raw_bgra = h264_backend[0] == "h264_nvenc"
                enc_fps = getattr(self._video, "target_fps", 30)
                self._encoder = HardwareH264Encoder(self._bitrate_kbps, backend=h264_backend,
                                                    fps=enc_fps, remote=self._public_discovery)
                h264_caps = sorted(
                    [c for c in caps.codecs if c.mimeType.lower() == "video/h264"],
                    key=lambda c: 0 if str(c.parameters.get("profile-level-id", "")).lower().startswith("42e0") else 1,
                )
                video.setCodecPreferences(h264_caps + [c for c in caps.codecs if is_rtx(c)])
            else:
                if isinstance(self._video, DesktopVideoTrack):
                    self._video.target_fps = 30
                enc_fps = getattr(self._video, "target_fps", 30)
                self._encoder = DesktopEncoder(self._bitrate_kbps, fps=enc_fps)
                video.setCodecPreferences([c for c in caps.codecs if c.mimeType.lower() == "video/vp8" or is_rtx(c)])
            if self._public_discovery:
                from fold42_video import StreamMetrics
                self._latency = StreamMetrics()
                if isinstance(self._video, DesktopVideoTrack):
                    self._video.telemetry = self._latency
                if isinstance(self._encoder, HardwareH264Encoder):
                    self._encoder.telemetry = self._latency
            if any(line.startswith("m=audio ") for line in direct_sdp.splitlines()):
                audio = self.pc.addTransceiver("audio", direction="sendrecv" if self.audio.sink is not None else "sendonly")
                caps = RTCRtpSender.getCapabilities("audio")
                audio.setCodecPreferences([c for c in caps.codecs if c.mimeType.lower() == "audio/opus"])
            await self.pc.setRemoteDescription(RTCSessionDescription(sdp=direct_sdp, type="offer"))
            if self._closing:
                raise ValueError("会话已经结束。")
            for transceiver in self.pc.getTransceivers():
                if transceiver.kind == "video":
                    transceiver.direction = "sendonly"
                    self._video_sender = transceiver.sender
                    transceiver.sender.replaceTrack(PausableVideo(self._video, self.standby))
                    transceiver.sender._RTCRtpSender__encoder = self._encoder
                else:
                    transceiver.sender.replaceTrack(self.audio.track)
                    transceiver.direction = "sendrecv" if self.audio.sink is not None else "sendonly"
            gatherers = {t.sender.transport.transport.iceGatherer for t in self.pc.getTransceivers()}
            gatherers.add(self.pc.sctp.transport.transport.iceGatherer)
            if len(gatherers) != 1:
                raise ValueError("未能为整场会话共用一个物理网卡端口。")
            bind_gatherer(gatherers.pop(), self.bind_ip, self.media_port, self.public_ip,
                           self.public_udp_port, self._remember_transport, self.secondary)
            await self.pc.setLocalDescription(await self.pc.createAnswer())
            if self._media_status is not None:
                self._media_status.local(self.pc.localDescription.sdp)
            self._expires = time.monotonic() + HANDSHAKE_IDLE
            self._watch = asyncio.create_task(self._watchdog())
            return self.pc.localDescription.sdp
        except BaseException:
            await self.close()
            raise

    def set_screen_mode(self, value):
        if isinstance(self._video,DesktopVideoTrack):
            self._video.screen_mode=screen_mode(value)

    def set_bitrate(self, kbps):
        if not valid_bitrate(kbps):
            raise ValueError("码率须为自动或 500–12000 kbps 的整数。")
        if kbps != self._encoder.mode:
            if self._on_bitrate:
                self._on_bitrate(kbps)
            self._encoder.mode = kbps
        self._status()

    def _remember_transport(self, transport):
        self._media_transports.append(transport)
        if self._closing:
            transport.abort()

    @property
    def expired(self):
        return self._expires is not None and time.monotonic() >= self._expires

    @property
    def phase(self):
        if self._closing or self.expired:
            return 'releasing'
        if self._channel is not None and self._channel.readyState == 'open' and self.selected_route():
            return 'connected'
        return 'connecting'

    def selected_route(self):
        """Local inspection of the nominated ICE pair. Never report guessed or signalled routes."""
        if self.pc.connectionState != "connected" or self.pc.sctp is None:
            return None
        connection = self.pc.sctp.transport.transport.iceGatherer._connection
        pair = connection._nominated.get(1)
        if pair is None:
            return None
        local, remote = pair.local_candidate, pair.remote_candidate
        return {"localAddress": local.host, "localPort": local.port,
                "remoteAddress": remote.host, "remotePort": remote.port,
                "protocol": local.transport.lower(), "candidateType": remote.type}

    def _send(self, payload):
        if self.standby.paused and payload.get('type') not in ('standbyAck', 'pong', 'standbyNotice','harness'):
            return
        if not self._closing and self._channel is not None and self._channel.readyState == "open":
            self._channel.send(json.dumps(payload, ensure_ascii=False, separators=(",", ":")))

    def _status(self):
        if self.standby.paused:
            return
        self._send({"type": "status", "standbyV": 1, **self.standby.reader_status(), "repairV": 1, "imageV": 1, "switch": self.switch_ticket, "fileReceive": True, "bitrateKbps": self._encoder.mode,
                    "encoderKbps": self._encoder.applied_bitrate // 1000, **self.audio.status(),
                    "textInput": True, "relativePointer": True,
                    "videoCodec": getattr(self._encoder, "codec_name", "vp8"),
                    "videoEncoder": getattr(self._encoder, "backend_name", "libvpx")})

    def _attach(self, channel):
        if (self._closing or self._channel is not None or channel.label != "control" or not channel.ordered
                or channel.maxRetransmits is not None or channel.maxPacketLifeTime is not None):
            channel.close()
            return
        self._channel = channel
        if self._media_status is not None:
            self._media_status.note('control')
        self._expires = time.monotonic() + CONTROL_IDLE
        channel.on("close", self._disconnected)
        channel.on("message", self._message)
        self._status()

    def _message(self, raw):
        if self._closing or self.expired:
            self._disconnected()
            return
        try:
            if isinstance(raw, bytes):
                if not self.standby.paused:
                    self.picture.chunk(raw)
                return
            if not isinstance(raw, str) or len(raw) > 1024 or len(raw.encode('utf-8')) > 1024:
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
                    self._send({'type':'standbyAck','id':msg.get('id'),'paused':False,'denied':True})
                elif transition == 'pause':
                    self._expires = time.monotonic() + msg['seconds']
                    self._input.release()
                    self.outbox.suspend()
                    self.picture.cancel()
                    self._microphone(False)
                    self.audio.change(dict(watch=False, output='pc'))
                    self._send(self.standby.reply())
                elif transition == 'resume':
                    self._expires = time.monotonic() + CONTROL_IDLE
                    if self._video_sender is not None:
                        self._video_sender._send_keyframe()
                    self._send(self.standby.reply())
                    self._status()
                elif transition == 'ping':
                    self._send({'type': 'pong'})
                return  # No heartbeat or unrelated input can extend the deadline.
            if kind == "image":
                self.picture.command(msg)
            elif kind == "download":
                self.outbox.command(msg)
            elif kind == "bitrate":
                self.set_bitrate(msg.get("kbps"))
            elif kind == "audioRoute":
                self.audio.change(msg)
            elif kind == "microphone":
                self._microphone(msg.get("enabled"))
            elif kind == "keyframe":
                # An authenticated receiver can request a fresh reference picture.
                # Never let repeated UI events turn into an unbounded IDR storm.
                now = time.monotonic()
                if self._video_sender is not None and now >= self._refresh_after:
                    self._refresh_after = now + 1.0
                    self._video_sender._send_keyframe()
            elif kind == "ping":
                self._status()
            elif kind == "disconnect":
                self._disconnected()
            else:
                self._input.handle(msg)
            self._expires = time.monotonic() + CONTROL_IDLE
        except (ValueError, TypeError, OverflowError, RecursionError, OSError) as exc:
            err_code = "bitrate" if locals().get("kind") == "bitrate" else ("input_rejected" if isinstance(exc, OSError) else "invalid")
            if isinstance(exc, OSError):
                message = str(exc) if str(exc) else "Windows 无法接受输入或保存设置，请检查桌面权限和主机状态。"
            elif isinstance(exc, ValueError):
                message = str(exc)
            else:
                message = "无法执行此控制消息。"
            self._send({"type": "error", "code": err_code, "message": message})

    def _track(self, track):
        self.audio.bind(track)

    def _microphone(self, enabled):
        if enabled and self.audio.source is None:
            raise ValueError("未协商手机音轨。")
        self.audio.enable(enabled)

    def _disconnected(self):
        if self._close_task is None:
            # Set the flag before yielding. No new input may race the release.
            self._closing = True
            self.picture.cancel()
            self.standby.stop_notices()
            self._close_task = asyncio.create_task(self._close())

    def _ice_status(self):
        if self._media_status is not None:
            if self.pc.iceConnectionState in ('completed', 'connected'):
                self._media_status.note('ice')
            elif self.pc.iceConnectionState == 'failed':
                self._media_status.note('failed')

    def _state_changed(self):
        if self._media_status is not None:
            if self.pc.connectionState == 'connected':
                self._media_status.note('dtls')
            elif self.pc.connectionState == 'failed':
                self._media_status.note('failed')
        if self.pc.connectionState in ("failed", "disconnected", "closed"):
            self._disconnected()

    def _screen_ended(self):
        if not self._closing:
            self._send({"type":"error", "message":"桌面采集已结束，请确认 Windows 会话已解锁后重新连接。"})
            self._disconnected()

    async def _watchdog(self):
        while True:
            await asyncio.sleep(1)
            if self._latency is not None and not self._closing and not self.standby.paused:
                self._latency.publish(self)
            if self.expired:
                self._disconnected()
                return

    async def close(self):
        self._disconnected()
        await asyncio.shield(self._close_task)

    async def _drain(self):
        await self.outbox.close()
        await self.audio.close()
        tasks = [self._watch] if self._watch is not None else []
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.pc.close()

    async def _close(self):
        if self._latency is not None:
            self._latency.publish(self, ended=True)
        if self._media_status is not None:
            self._media_status.note('ended')
        try:
            self._input.release()
            cleanup = asyncio.create_task(self._drain())
            try:
                done, _ = await asyncio.wait((cleanup,), timeout=SHUTDOWN_LIMIT)
                if done and not cleanup.cancelled():
                    cleanup.result()
                elif not done:
                    cleanup.cancel()
                    logging.getLogger(__name__).warning('Media shutdown exceeded its deadline.')
            except Exception as error:
                logging.getLogger(__name__).warning('Media shutdown ended with %s.', type(error).__name__)
        finally:
            try:
                if self._media_transports:
                    # Also discard buffered packets if the ICE stack never finished stopping.
                    for wire in self._media_transports:
                        if sys.platform == "win32" or not wire.is_closing():
                            wire.abort()
                    self._media_transports.clear()
                    await asyncio.sleep(0)
                self._video.stop()
            finally:
                self.standby.alerts = None
                try:
                    self._encoder.retire()
                finally:
                    self.closed.set()

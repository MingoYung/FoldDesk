"""Foreground Windows gateway for FoldDesk. Transport is upstream websockify."""
import argparse
import hashlib
import ipaddress
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
from urllib.parse import unquote, urlsplit


HOST_DIR = Path(__file__).resolve().parent
SITE = HOST_DIR.parent / "site"
WHEEL = HOST_DIR / "vendor" / "websockify-0.13.0-py3-none-any.whl"
WHEEL_SHA256 = "ac497a8dafc7f51d28ca989f01cdf5f8add663a497d425a56b159dcb8d6a314c"
RFB_VERSION = b"RFB 003.008\n"
LOCAL_HOSTS = {"127.0.0.1:8787", "localhost:8787"}


def preflight():
    # Inspect all listeners owned by the process that provides the VNC port.
    # A second LAN-facing listener of that process is a direct route around this gateway.
    script = """
    $ErrorActionPreference = 'Stop'
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)
    $rfb = @($listeners | Where-Object LocalPort -eq 5900)
    if (-not ($rfb | Where-Object LocalAddress -eq '127.0.0.1')) { exit 2 }
    $owners = @($rfb.OwningProcess)
    foreach ($entry in $listeners) {
        if ($owners -contains $entry.OwningProcess) {
            if (-not [Net.IPAddress]::IsLoopback([Net.IPAddress]::Parse($entry.LocalAddress))) { exit 3 }
        }
    }
    """
    powershell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    result = subprocess.run([str(powershell), "-NoProfile", "-NonInteractive", "-Command", script],
                            timeout=12, capture_output=True)
    if result.returncode == 2:
        raise ValueError("Start a password-protected VNC server on 127.0.0.1:5900 first.")
    if result.returncode == 3:
        raise ValueError("The VNC process listens on a non-loopback interface. Set loopback-only in VNC.")
    if result.returncode:
        raise ValueError("Could not verify the Windows listening addresses. Gateway refused to start.")
    with socket.create_connection(("127.0.0.1", 5900), timeout=4) as client:
        with client.makefile("rb") as stream:
            if stream.read(len(RFB_VERSION)) != RFB_VERSION:
                raise ValueError("Expected RFB 3.8 from the fixed VNC endpoint.")
            client.sendall(RFB_VERSION)
            count = stream.read(1)
            if not count or count[0] not in (1, 2):
                raise ValueError("Expected VNC password authentication on port 5900.")
            methods = stream.read(count[0])
            if len(methods) != count[0] or sorted(methods) not in ([2], [2, 16]):
                raise ValueError("Only VNC password authentication with optional Tight is supported.")


def phone_address(value):
    address = ipaddress.ip_address(value)
    if not any(address in network for network in (
        ipaddress.ip_network("100.64.0.0/10"), ipaddress.ip_network("fd7a:115c:a1e0::/48")
    )):
        raise ValueError("Use the phone's Tailscale IP from the Devices screen.")
    return str(address)


def parse_settings():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tailnet-host", help="Exact machine.tailnet.ts.net name")
    parser.add_argument("--tailnet-login", help="Exact ASCII Tailscale login name of the phone owner")
    parser.add_argument("--phone-ip", action="append", type=phone_address, default=[])
    args = parser.parse_args()
    if any((args.tailnet_host, args.tailnet_login, args.phone_ip)):
        if not all((args.tailnet_host, args.tailnet_login, args.phone_ip)):
            parser.error("Tailnet access requires host, login, and at least one phone IP.")
        if not re.fullmatch(r"[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\.[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?\.ts\.net",
                            args.tailnet_host):
            parser.error("Use the exact lowercase .ts.net host, without a scheme or port.")
        if not re.fullmatch(r"[!-~]{1,254}", args.tailnet_login):
            parser.error("Use the account's exact ASCII Tailscale login.")
    return args


def trusted_origin(headers, settings):
    def single(name):
        values = headers.get_all(name, [])
        return values[0] if len(values) == 1 else None

    host = single("Host")
    if host in LOCAL_HOSTS:
        # Reject proxy traffic on the local-only route, even in local test mode.
        if any(name.lower().startswith(("forwarded", "x-forwarded-", "tailscale-")) for name in headers):
            return None
        return "http://" + host
    if settings.tailnet_host and host == settings.tailnet_host:
        if (single("X-Forwarded-Host") == host and single("X-Forwarded-Proto") == "https"
                and single("Tailscale-User-Login") == settings.tailnet_login
                and single("X-Forwarded-For") in settings.phone_ip
                and "Tailscale-Funnel-Request" not in headers):
            return "https://" + host
    return None


def serve(settings):
    if hashlib.sha256(WHEEL.read_bytes()).hexdigest() != WHEEL_SHA256:
        raise ValueError("Bundled websockify checksum mismatch.")
    sys.path.insert(0, str(WHEEL))
    from websockify.websocketproxy import LibProxyServer, ProxyRequestHandler

    class RequestHandler(ProxyRequestHandler):
        extensions_map = {**ProxyRequestHandler.extensions_map, ".js": "text/javascript",
                          ".css": "text/css", ".woff2": "font/woff2", ".wasm": "application/wasm"}

        def handle_upgrade(self):
            origin = trusted_origin(self.headers, settings)
            if not origin or self.headers.get_all("Origin", []) != [origin]:
                self.send_error(403)
                return
            if self.path != "/websockify":
                self.send_error(404)
                return
            try:
                preflight()
            except (ValueError, OSError, subprocess.SubprocessError) as exc:
                print(f"Connection refused: {exc}", flush=True)
                self.send_error(503)
                return
            super().handle_upgrade()

        def send_head(self):
            if not trusted_origin(self.headers, settings):
                self.send_error(403)
                return None
            parts = urlsplit(self.path)
            path = unquote(parts.path)
            if (parts.scheme or parts.netloc or not path.startswith("/")
                    or any(p.startswith(".") for p in path.split("/"))
                    or any(c in path for c in (":", "\\", "\0"))):
                self.send_error(404)
                return None
            candidate = Path(self.translate_path(self.path)).resolve()
            if not candidate.is_relative_to(SITE):
                self.send_error(404)
                return None
            return super().send_head()

        def end_headers(self):
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "SAMEORIGIN")
            headers = getattr(self, "headers", None)
            origin = trusted_origin(headers, settings) if headers is not None else None
            ws_origin = origin.replace("http", "ws", 1) if origin else "'none'"
            self.send_header("Content-Security-Policy",
                             "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                             "img-src 'self' data: blob:; frame-src 'self'; frame-ancestors 'self'; "
                             "object-src 'none'; base-uri 'none'; form-action 'none'; "
                             f"connect-src 'self' {ws_origin}")
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

    class Gateway(LibProxyServer):
        unix_listen = None  # upstream LibProxyServer omits this TCP handler attribute in 0.13
        daemon_threads = True
        allow_reuse_address = False
        file_only = True

        def server_bind(self):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            super().server_bind()

    preflight()
    if not (SITE / "index.html").is_file():
        raise ValueError("Missing site/index.html. Keep host/ next to the built site/ directory.")
    with Gateway(RequestHandlerClass=RequestHandler, listen_host="127.0.0.1", listen_port=8787,
                 target_host="127.0.0.1", target_port=5900, web=str(SITE)) as server:
        print("FoldDesk is ready at http://127.0.0.1:8787/  (Ctrl+C to stop)", flush=True)
        if settings.tailnet_host:
            print(f"Authorized private origin: https://{settings.tailnet_host}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    try:
        serve(parse_settings())
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"FoldDesk: {error}")

"""The foreground Windows host's TLS identity and single-phone authorization."""
import base64
import ctypes
from ctypes import wintypes
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import msvcrt
import os
from pathlib import Path
import secrets
import ssl
import tempfile

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID


class Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.c_void_p)]


def protect(data, decrypt=False):
    """Use the interactive Windows user's DPAPI key, with no machine-wide flag."""
    source = ctypes.create_string_buffer(data)
    incoming = Blob(len(data), ctypes.cast(source, ctypes.c_void_p))
    outgoing = Blob()
    crypto = ctypes.WinDLL('crypt32', use_last_error=True)
    operation = crypto.CryptUnprotectData if decrypt else crypto.CryptProtectData
    operation.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    operation.restype = wintypes.BOOL
    if not operation(ctypes.byref(incoming), None, None, None, None, 1, ctypes.byref(outgoing)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(outgoing.data, outgoing.size)
    finally:
        free = ctypes.windll.kernel32.LocalFree
        free.argtypes = [ctypes.c_void_p]
        free.restype = ctypes.c_void_p
        free(outgoing.data)


def new_identity():
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(timezone.utc)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'FoldDesk personal host')])
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(hours=1)).not_valid_after(now + timedelta(days=730))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(key, hashes.SHA256()))
    return {'certificate': cert.public_bytes(serialization.Encoding.PEM).decode('ascii'),
            'key': key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                     serialization.NoEncryption()).decode('ascii'),
            'phone': '', 'bitrate': 0}


class HostIdentity:
    def __init__(self, folder):
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self.lock = (self.folder / 'host.lock').open('a+b')
        try:
            self.lock.seek(0)
            msvcrt.locking(self.lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            self.lock.close()
            raise ValueError('同一配置的电脑端已经在运行。') from exc
        self.path = self.folder / 'identity.dpapi'
        try:
            if self.path.exists():
                self.data = json.loads(protect(self.path.read_bytes(), decrypt=True))
            else:
                self.data = new_identity()
                self.save()
            self.cert = x509.load_pem_x509_certificate(self.data['certificate'].encode('ascii'))
        except Exception:
            self.close()
            raise

    @property
    def fingerprint(self):
        return self.cert.fingerprint(hashes.SHA256()).hex().upper()

    def save(self):
        encrypted = protect(json.dumps(self.data).encode('utf-8'))
        with tempfile.NamedTemporaryFile(dir=self.folder, delete=False) as pending:
            try:
                pending.write(encrypted)
                pending.flush()
                os.fsync(pending.fileno())
                pending.close()
                os.replace(pending.name, self.path)
            finally:
                pending.close()
                Path(pending.name).unlink(missing_ok=True)

    def update(self, field, value):
        self.update_fields({field: value})

    def update_fields(self, changes):
        previous = self.data.copy()
        self.data.update(changes)
        try:
            self.save()
        except Exception:
            self.data = previous
            raise

    def authorize(self, token):
        stored = self.data['phone']
        return bool(stored and token and len(token) <= 128 and
                    hmac.compare_digest(stored, hashlib.sha256(token.encode()).hexdigest()))

    def pair(self, device_name=''):
        token = secrets.token_urlsafe(32)
        self.update_fields({'phone': hashlib.sha256(token.encode()).hexdigest(),
                            'deviceName': device_name, 'discoveryCounter': 0})
        return token

    def ssl_context(self):
        key = serialization.load_pem_private_key(self.data['key'].encode(), password=None)
        password = base64.urlsafe_b64encode(os.urandom(32))
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.BestAvailableEncryption(password))
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        with tempfile.TemporaryDirectory(dir=self.folder) as tmp:
            chain = Path(tmp) / 'chain.pem'
            chain.write_bytes(self.data['certificate'].encode('ascii') + pem)
            ctx.load_cert_chain(chain, password=password)
        return ctx

    def close(self):
        self.lock.close()

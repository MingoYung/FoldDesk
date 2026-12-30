"""A bounded registration lease. Never store a notice, an OAuth grant or a pairing credential."""
import json
import os
from pathlib import Path
import re
import tempfile

MAX_IDLE = 24 * 3600


def valid_token(value):
    return isinstance(value, str) and re.fullmatch(r"[!-~]{8,2048}", value) is not None


class DeviceStore:
    """Only accessed by the notice loop. The project and identity files are read elsewhere."""
    def __init__(self, folder):
        self.path = Path(folder) / "push-device.dpapi"
        self.fault = False

    def clear(self):
        try:
            if self.path.parent.resolve() != self.path.parent:
                raise ValueError()
            self.path.unlink(missing_ok=True)
            self.fault = False
        except Exception:
            self.fault = True

    def restore(self, app, pair, events, now):
        try:
            if not self.path.exists():
                return
            if (self.path.resolve() != self.path or not self.path.is_file()
                    or not 0 < self.path.stat().st_size <= 16384):
                raise ValueError()
            from direct_identity import protect
            data = json.loads(protect(self.path.read_bytes(), decrypt=True))
            start, end, selected = data["updatedAtWall"], data["expiresAtWall"], data["events"]
            if (data["v"] != 1 or not pair or data["pairHash"] != pair or data["app"] != app
                    or type(start) is not int or type(end) is not int or not 0 < start <= now < end
                    or end - start > MAX_IDLE or not valid_token(data["token"])
                    or not isinstance(selected, list) or not selected or len(set(selected)) != len(selected)
                    or not set(selected) <= events):
                raise ValueError()
            return data["token"], frozenset(selected), start, end
        except Exception:
            self.clear()
            self.fault = True

    def save(self, app, pair, events, token, start, end):
        tmp = None
        try:
            if self.path.resolve() != self.path:
                raise ValueError()
            from direct_identity import protect
            sealed = protect(json.dumps(dict(v=1, app=app, pairHash=pair, events=sorted(events),
                                             token=token, updatedAtWall=start, expiresAtWall=end)).encode())
            with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as handle:
                tmp = Path(handle.name)
                handle.write(sealed)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp, self.path)
            self.fault = False
        except Exception:
            # Never leave the previous token or broader subscription eligible for restore.
            self.clear()
            self.fault = True
            if tmp:
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass

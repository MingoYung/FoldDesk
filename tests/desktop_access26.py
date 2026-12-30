"""Synthetic Win32 handles, no input events or desktop switch."""
import sys
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'host'))
import desktop_access
from direct_input import WindowsInput

def info(handle, key, buf, size, needed):
    assert handle==7 and key==2
    if name=='failed':
        return False
    if name=='exception':
        raise OSError()
    buf.value=name
    return True

device=object.__new__(WindowsInput)
device._get_fg_window=Mock(return_value=0)
opened=Mock(return_value=7)
closed=Mock()
with patch.object(desktop_access.sys,'platform','win32'), patch.object(desktop_access,'_api',return_value=(opened,info,closed)):
    for _ in range(100):
        for name in ('Default','Winlogon','failed','exception','','DEFAULT','other'):
            ok=name.lower()=='default'
            assert desktop_access.unlocked() is ok
            try:
                device._guard_input_target()
                assert ok
            except PermissionError:
                assert not ok
    assert closed.call_count==1400 and device._get_fg_window.call_count==200
    opened.return_value=None
    assert not desktop_access.unlocked() and closed.call_count==1400
print('PASS 1400 desktop checks, input blocked on failed queries, lock screen and access errors, every opened handle closed')

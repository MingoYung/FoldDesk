"""Aggregate, in-memory status of the last authenticated remote media negotiation.
Nothing here is an access decision. No ICE strings, addresses, device IDs, keys or pixels.
"""
import ipaddress
import mmap
import os
import struct
import sys
import time

_STATUS = None
_CURRENT = None
KEYS = ('phone4','phone6','phoneLan','phoneMdns','host4','host6','hostLan','ice','dtls','control','ended','failed')


def kinds(sdp):
    result=set()
    for line in sdp.splitlines():
        if not line.startswith('a=candidate:'):
            continue
        fields=line.split()
        if len(fields)<8 or fields[2].lower()!='udp' or fields[7].lower() not in ('host','srflx','prflx'):
            continue
        if fields[4].lower().endswith('.local'):
            result.add('Mdns')
            continue
        try:
            a=ipaddress.ip_address(fields[4])
        except ValueError:
            continue
        if a.is_unspecified or a.is_multicast or a.is_loopback or a.is_link_local:
            continue
        result.add(str(a.version) if a.is_global and not a.is_reserved else 'Lan')
    return result


class MediaStatus:
    def __init__(self, sdp):
        global _CURRENT
        _CURRENT=self
        self.flags=set()
        self.started=int(time.time())
        self.note(*('phone'+k for k in kinds(sdp)))

    def local(self,sdp):
        self.note(*('host'+k for k in kinds(sdp)))

    def note(self,*names):
        global _STATUS
        if self is not _CURRENT or 'ended' in self.flags:
            return
        self.flags.update(k for k in names if k in KEYS)
        if sys.platform!='win32':
            return
        try:
            if _STATUS is None:
                _STATUS=mmap.mmap(-1,16,tagname='Local\\FoldDesk.N100.Ice.'+str(os.getpid()))
            mask=sum((1<<i) for i,k in enumerate(KEYS) if k in self.flags)
            _STATUS[:]=struct.pack('<4sIII',b'ICE1',self.started,mask,mask ^ 0xffffffff)
        except (OSError,ValueError):
            # Missing status must not abort an authenticated call.
            return

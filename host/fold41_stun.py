"""Per-invitation STUN selection. Optional providers require an explicit local grant.
The selector has no URL/host parameter. Third party addresses are never stored.
"""
import asyncio
import ipaddress
import socket
import stat
import sys

from aioice.ice import server_reflexive_candidate
from aioice.stun import TransactionError

ORIGINAL=('eu-0.turn.peerjs.com',3478)
CF=('stun.cloudflare.com',3478)
GOOGLE=('stun.l.google.com',19302)


def permitted():
    # No change of provider unless the private local setting was explicitly configured.
    if sys.platform=='win32':
        try:
            from fold40_win import WindowsScope
            setting=WindowsScope().root/'stun.opt-in'
            data=setting.lstat()
            if (stat.S_ISREG(data.st_mode) and data.st_nlink==1 and data.st_size<=64 and
                    not data.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                with setting.open('rb') as f:
                    seen=f.read(65)
                if seen==b'cloudflare':
                    return (CF,)
                if seen==b'cloudflare-with-google-backup':
                    return (CF,GOOGLE)
        except (ValueError,OSError):
            pass
    return (ORIGINAL,)


def valid4(host):
    try:
        ip=ipaddress.IPv4Address(host)
        return ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_unspecified)
    except (ValueError,TypeError):
        return False


async def reflect(protocol, hosts, budget=5):
    """Bound the whole lookup instead of restarting the budget on each DNS result."""
    loop=asyncio.get_running_loop()
    until=loop.time()+min(5.0,max(0,budget))
    for index,(host,port) in enumerate(hosts):
        left=(until-loop.time())/(len(hosts)-index)
        if left<=0:
            break
        try:
            async with asyncio.timeout(left):
                records=await asyncio.wait_for(loop.getaddrinfo(host,port,family=socket.AF_INET,
                                                   type=socket.SOCK_DGRAM),min(left,1.6))
                address=next((r[4][0] for r in records if valid4(r[4][0])),None)
                if not address:
                    continue
                result,_=await server_reflexive_candidate(protocol,(address,port))
                if (result.type=='srflx' and result.transport.lower()=='udp' and
                        result.component==1 and valid4(result.host) and 0<result.port<=65535):
                    return result
        except (OSError, TimeoutError, ValueError, KeyError, TransactionError):
            continue
    return None

package cn.folddesk.live;

import java.io.IOException;
import java.util.List;

/** An in-memory ordering hint, never authorization. Every connection verifies its own identity. */
final class DirectRoutes {
    private Object network;
    private String peer, address;
    private long at;
    synchronized void success(Object net,String pin,String endpoint,long now){
        network=net;
        peer=pin;
        address=endpoint;
        at=now;
    }
    synchronized String recent(Object net,String pin,List<String> candidates,long now) {
        return net.equals(network) && pin.equals(peer) && now>=at && now-at<120000L &&
                candidates.contains(address) ? address : null;
    }
    synchronized void failed(Object net,String pin,String endpoint){
        if(net.equals(network) && pin.equals(peer) && endpoint.equals(address))address=null;
    }
    static String select(List<String> candidates,PinnedHttps.Open open,String pin,RouteRace.Guard guard) throws Exception{
        if(candidates.isEmpty())throw new PinnedHttps.Unreachable("没有可用的电脑地址",new IOException());
        try{
            return RouteRace.first(candidates,address->PinnedHttps.checkIdentity(open,address,pin),guard,5000);
        }catch(IOException err){
            guard.check();
            if(err instanceof PinnedHttps.Unreachable)throw err;
            throw new PinnedHttps.Unreachable("无法直连电脑，请核对地址、端口与网络",err);
        }
    }
}

package cn.folddesk.live;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import javax.net.SocketFactory;

/** Race TCP connects only. The caller authenticates exactly one transport. */
final class SignalSockets {
    private SignalSockets(){}
    private static final class Endpoint {
        final InetAddress address;
        final Socket socket;
        Endpoint(InetAddress addr,Socket sock){address=addr;socket=sock;}
    }
    static List<InetAddress> order(InetAddress[] resolved){
        return order(resolved,false);
    }
    private static List<InetAddress> order(InetAddress[] resolved,boolean media){
        LinkedHashSet<InetAddress> safe=new LinkedHashSet<>();
        for(InetAddress addr:resolved) {
            if(addr.isAnyLocalAddress() || addr.isMulticastAddress())continue;
            if(!media && (addr.isLoopbackAddress() || addr.isLinkLocalAddress() || addr.isSiteLocalAddress()))continue;
            safe.add(addr);
        }
        List<InetAddress> result=new ArrayList<>(safe);
        if(!result.isEmpty()){
            Class<?> family=result.get(0).getClass();
            for(int i=1;i<result.size();i++){
                if(result.get(i).getClass()!=family){
                    result.add(1,result.remove(i));
                    break;
                }
            }
        }
        return result;
    }
    static Socket connect(SocketFactory factory,InetAddress[] resolved,RouteRace.Guard guard) throws Exception {
        return connect(factory,order(resolved),443,guard);
    }
    static Socket media(SocketFactory factory,InetAddress[] resolved,int port,RouteRace.Guard guard) throws Exception {
        return connect(factory,order(resolved,true),port,guard);
    }
    private static Socket connect(SocketFactory factory,List<InetAddress> addresses,int port,RouteRace.Guard guard) throws Exception {
        List<Endpoint> endpoints=new ArrayList<>();
        Endpoint chosen=null;
        try{
            for(InetAddress addr:addresses){
                if(endpoints.size()==6)break;
                endpoints.add(new Endpoint(addr,factory.createSocket()));
            }
            if(endpoints.isEmpty())throw new IOException("没有可用的网络地址");
            chosen=RouteRace.first(endpoints,item->item.socket.connect(
                    new InetSocketAddress(item.address,port),3500),guard,5200);
            return chosen.socket;
        }finally{
            for(Endpoint e:endpoints)if(e!=chosen)try{e.socket.close();}catch(IOException ignored){}
        }
    }
}

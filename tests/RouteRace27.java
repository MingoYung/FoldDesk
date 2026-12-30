package cn.folddesk.live;

import java.io.IOException;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.net.SocketFactory;
import org.json.JSONObject;

public final class RouteRace27 {
    static long ms(long start){return (System.nanoTime()-start)/1000000L;}
    static final RouteRace.Guard LIVE=()->{};
    static final class MockSocket extends Socket {
        volatile boolean discarded;
        volatile int port;
        public void connect(SocketAddress a,int timeout)throws IOException {
            port=((InetSocketAddress)a).getPort();
            if(((InetSocketAddress)a).getAddress() instanceof Inet6Address){
                try{Thread.sleep(3500);}catch(InterruptedException stop){throw new IOException();}
            }
        }
        public synchronized void close(){discarded=true;}
    }
    static class Factory extends SocketFactory {
        final List<MockSocket> made=new ArrayList<>();
        public Socket createSocket(){
            MockSocket s=new MockSocket();made.add(s);return s;
        }
        public Socket createSocket(String h,int p){throw new AssertionError();}
        public Socket createSocket(String h,int p,InetAddress a,int n){throw new AssertionError();}
        public Socket createSocket(InetAddress h,int p){throw new AssertionError();}
        public Socket createSocket(InetAddress h,int p,InetAddress a,int n){throw new AssertionError();}
    }

    static void socketTests()throws Exception{
        Factory sockets=new Factory();
        // Synthetic TEST-NET addresses and a factory without real sockets.
        InetAddress a=InetAddress.getByName("2001:db8::1"),b=InetAddress.getByName("2001:db8::2");
        InetAddress v4=InetAddress.getByName("192.0.2.1");
        InetAddress[] ips={InetAddress.getByName("127.0.0.1"),a,b,v4,a,InetAddress.getByName("192.168.1.1")};
        assert SignalSockets.order(ips).equals(Arrays.asList(a,v4,b));
        long start=System.nanoTime();
        Socket winner=SignalSockets.connect(sockets,ips,LIVE);
        assert ms(start)<1550;
        assert winner==sockets.made.get(1);
        for(MockSocket s:sockets.made)assert s.discarded==(s!=winner);
        winner.close();
        Factory media=new Factory();
        long first=System.nanoTime();
        Socket live=SignalSockets.media(media,new InetAddress[]{a,b,InetAddress.getByName("192.168.1.1")},47989,LIVE);
        assert ms(first)<1550 && live==media.made.get(1) && media.made.get(1).port==47989;
        for(MockSocket s:media.made)assert s.discarded==(s!=live);
        live.close();
        System.out.println("PASS WSS dual-stack media socket fallback with LAN address and original port, ms "+ms(first));
        AtomicBoolean cancelled=new AtomicBoolean();
        Factory aborted=new Factory();
        try{
            long t=System.nanoTime();
            SignalSockets.connect(aborted,ips,()->{
                if(ms(t)>=40){cancelled.set(true);throw new IOException("aborted");}
            });
            throw new AssertionError();
        }catch(IOException e){assert cancelled.get()&&e.getMessage().equals("aborted");}
        for(MockSocket s:aborted.made)assert s.discarded;
        System.out.println("PASS simulated IPv6 stall, IPv4 fallback, losers closed, cancellation and network filters");
    }

    static void routeTests(String good,String bad,String stalled,String pin)throws Exception{
        PinnedHttps.Open open=url->url.openConnection(Proxy.NO_PROXY);
        JSONObject p=new JSONObject().put("lan",stalled).put("endpoint",bad).put("wan",good);
        List<String> candidates=ComputerProfile.ordered(p,false,null);
        // Warm the VM. A different leaf at a working address must never win.
        PinnedHttps.checkIdentity(open,good,pin);
        try{DirectRoutes.select(Collections.singletonList(bad),open,pin,LIVE);throw new AssertionError();}
        catch(PinnedHttps.Unreachable ok){}
        long start=System.nanoTime();
        String old=ComputerProfile.reachable(p,false,address->{PinnedHttps.checkIdentity(open,address,pin);return address;});
        long sequential=ms(start);
        assert old.equals(good);
        start=System.nanoTime();
        String best=DirectRoutes.select(candidates,open,pin,LIVE);
        long elapsed=ms(start);
        assert best.equals(good) && elapsed<sequential && elapsed<2200;
        DirectRoutes memo=new DirectRoutes();
        memo.success("home",pin,best,100);
        assert memo.recent("other",pin,candidates,101)==null;
        assert memo.recent("home","another",candidates,101)==null;
        assert memo.recent("home",pin,Collections.singletonList(stalled),101)==null;
        assert memo.recent("home",pin,candidates,120100)==null;
        AtomicInteger transactions=new AtomicInteger();
        for(int i=0;i<2000;i++){
            String selected=memo.recent("home",pin,candidates,101+i);
            String result=ComputerProfile.reachable(p,false,selected,address->{
                if(!good.equals(address))throw new AssertionError();
                transactions.incrementAndGet();return address;
            });
            assert result.equals(good);
        }
        assert transactions.get()==2000;
        memo.failed("home",pin,best);
        assert memo.recent("home",pin,candidates,5000)==null;
        try{
            ComputerProfile.reachable(p,false,good,address->{transactions.incrementAndGet();throw new IOException("post");});
            throw new AssertionError();
        }catch(IOException e){assert e.getMessage().equals("post")&&transactions.get()==2001;}
        System.out.println("PASS loopback pinned TLS, stalled first address, wrong certificate second, valid third. Serial "+sequential+" ms, staggered "+elapsed+" ms");
        System.out.println("PASS 2000 preferred attempts, no transaction replay, network/peer/TTL isolation");
    }
    public static void main(String[] args)throws Exception{
        socketTests();
        long t=System.nanoTime();
        try {
            RouteRace.bounded(()->{Thread.sleep(10000);return 1;},()->{
                if(ms(t)>65)throw new IOException("cancelled");
            },5000);
            throw new AssertionError();
        }catch(IOException stopped){assert stopped.getMessage().equals("cancelled") && ms(t)<1200;}
        long timeout=System.nanoTime();
        try {
            RouteRace.bounded(()->{Thread.sleep(10000);return 1;},LIVE,170);
            throw new AssertionError();
        }catch(java.net.SocketTimeoutException stopped){assert ms(timeout)<1200;}
        assert RouteRace.bounded(()->42,LIVE,1000)==42;
        System.out.println("PASS cancel and timeout during resolution, next operation usable");
        routeTests(args[0],args[1],args[2],args[3]);
        for(int i=0;i<300;i++){
            int winner=RouteRace.first(Arrays.asList(0,1,2),i0->{
                if(i0!=2)throw new IOException("early refusal");
            },LIVE,2000);
            assert winner==2;
        }
        assert NoticeRecovery.retryDelay(2000)==500 && NoticeRecovery.retryDelay(15000)==15000;
        System.out.println("PASS 300 refusal sequences, early retry, capped backoff preserved");
    }
}

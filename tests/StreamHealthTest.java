package cn.folddesk.live;

public final class StreamHealthTest {
    private static void check(boolean ok){if(!ok)throw new AssertionError();}
    public static void main(String[] args){
        StreamHealth h=new StreamHealth();
        long now=100000;
        h.reset(now);
        check(h.standbyAlive(now+24000) && h.standbyAlive(now+29999));
        check(!h.standbyAlive(now+30000) && !h.standbyAlive(now-1));
        check(h.recent(now+3499) && !h.recent(now+3500));
        check(!h.expired(now+5500) && h.expired(now+5501));
        for(int i=0;i<100;i++) {
            for(int step=1;step<=11;step++){
                h.picture(now+step*1000L);
                check(!h.expired(now+step*1000L+900L));
            }
            check(h.expired(now+12000));
            now+=11999;
            h.pong(now);
            check(h.recent(now) && !h.expired(now+1));
        }
        h.picture(now+5000);
        check(!h.expired(now+7500) && h.expired(now+7501));
        h.reset(now+10000);
        check(!h.expired(now+15000) && h.expired(now+16000));
        System.out.println("PASS 100 WSS delayed heartbeats with video, stalled media, 12s cap and resume");
    }
}

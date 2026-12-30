package cn.folddesk.live;

/** Monotonic deadlines for the independent receiver. No network or media ownership. */
final class NoticeRecovery {
    private long preferUntil;
    // One fast retry after a previously successful poll, then back off normally.
    static long retryDelay(long backoffMs){return backoffMs==2000L ? 500L : backoffMs;}
    private Object signalNetwork;
    private String signalPeer;
    boolean preferSignal(Object net,String peer,long now) {
        return net.equals(signalNetwork) && peer.equals(signalPeer) && now<preferUntil;
    }
    void usedSignal(Object net,String peer,long now) {
        if (!preferSignal(net,peer,now)) {
            signalNetwork=net;
            signalPeer=peer;
            preferUntil=now+90000L;
        }
    }
    void reset(){signalNetwork=null;signalPeer=null;preferUntil=0;}
    // Keep evidence of long network gaps even when one good reply arrives
    // just before the user switches back. No server addresses or message content.
    private long started, lastOk, largest;
    private int posted;
    void begin(long now){started=lastOk=now;largest=0;posted=0;}
    void poll(long now){
        if(started==0)return;
        largest=Math.max(largest,now-lastOk);lastOk=now;
    }
    void delivered(){if(started!=0)posted++;}
    String end(long now){
        if(started==0)return "";
        long gap=Math.max(largest,now-lastOk);
        String detail=(gap>=55000L?"，最长 "+gap/1000+" 秒未收到电脑回应":"")+
                (posted>0?"，系统确认显示 "+posted+" 条":"");
        started=0;
        return detail;
    }

    // A reconnect on return must not hide a failed background interval.
    static String summary(long duration,boolean restarted,boolean stopped,boolean limited,
                          boolean vpn,long gap,int polls) {
        if(duration<15000L)return "";
        if(restarted)return "上次退后台后应用进程已重启";
        if(stopped)return "上次在后台时接收服务已停止";
        if(limited)return "上次在后台时系统限制了联网";
        if(vpn)return "上次在后台时检测到 VPN，已暂停直连";
        if(gap>55000L)return "上次在后台时接收检查暂停了 "+gap/1000L+" 秒";
        if(polls==0)return duration>55000L?"上次在后台时服务仍在运行，电脑没有回应":"上次在后台期间没有收到电脑回应";
        return "上次在后台时收到电脑回应 "+polls+" 次";
    }
    // A receiving service can outlive the activity. Never interrupt a healthy
    // long poll, event posting, rate-limit delay or signal negotiation on app switch.
    static boolean renew(long now,long started,boolean connecting,boolean waitingForReply,
                         boolean background) {
        if (stalled(now,started,connecting)) return true;
        return background && !connecting && waitingForReply && started>0 && now-started>=27000L;
    }
    static boolean stalled(long now,long since,boolean negotiating) {
        return since>0 && now-since>=(negotiating?55000L:35000L);
    }
}

package cn.folddesk.live;

/** UI updates the window. The notice receiver may read its deadline. elapsedRealtime includes time spent in deep sleep. */
final class StandbyWindow {
    private long serial;
    private volatile long deadline;
    private boolean confirmed;

    long begin(long now,int seconds) {
        if(seconds<1 || seconds>1800)throw new IllegalArgumentException();
        deadline=now+seconds*1000L;
        confirmed=false;
        return ++serial;
    }
    boolean active(){return deadline!=0;}
    boolean within(long now){return active() && now<deadline;}
    boolean matches(long turn){return active() && serial==turn;}
    void confirm(long turn){if(matches(turn))confirmed=true;}
    boolean confirmed(){return confirmed;}
    void clear(){deadline=0;confirmed=false;}
}

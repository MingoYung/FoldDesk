package cn.folddesk.live;

/** Monotonic times for a single pinned websocket. Frames never count as a pong. */
final class StreamHealth {
    private volatile long reply;
    private volatile long frame;

    long reset(long now) {
        frame=0;
        reply=now;
        return now;
    }
    void pong(long now) {reply=now;}
    void picture(long now) {frame=now;}
    // Standby has a 12 s ping interval and the peer releases idle controls after 30 s.
    boolean standbyAlive(long now){return reply>0 && now>=reply && now-reply<30000L;}
    boolean recent(long now) {return reply>0 && now-reply<3500L;}
    boolean expired(long now) {
        long silence=now-reply;
        // Bound a one-way failure even while the picture is still arriving.
        return silence>5500L && (silence>=12000L || frame==0 || now-frame>2500L);
    }
}

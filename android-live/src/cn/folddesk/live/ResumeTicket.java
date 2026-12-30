package cn.folddesk.live;

/** Only a previous, paused session may authorize replacing itself. The host
 * still authenticates the phone and checks its own single-use session proof. */
final class ResumeTicket {
    interface Cache {
        // Called on the bridge worker. Edits below enqueue work without blocking the UI.
        Entry read();
        void save(Entry e);
        void remove();
    }
    static final class Entry {
        final String peer, ticket;
        final long start, end;
        Entry(String peer,String ticket,long start,long end) {
            this.peer=peer; this.ticket=ticket; this.start=start; this.end=end;
        }
        boolean valid(String pin,long now) {
            return peer!=null && peer.equals(pin) && !peer.isEmpty() && isTicket(ticket) &&
                    start>=0 && now>=start && now<end && end-start<=1800000L;
        }
    }
    private static boolean isTicket(String s){return s!=null && s.matches("[0-9a-f]{32}");}
    private Cache cache;
    private boolean cold=true, saved;
    private Entry current;

    synchronized void attach(Cache store) { if(cache==null)cache=store; }

    private void discardSaved() {
        if((cold || saved) && cache!=null)cache.remove();
        cold=saved=false;
    }
    synchronized void clear() {
        current=null;
        discardSaved();
    }
    synchronized void record(String fingerprint,String value) {
        if(fingerprint==null || fingerprint.isEmpty() || !isTicket(value))return;
        discardSaved();
        current=new Entry(fingerprint,value,0,0);
    }
    synchronized void pause(String fingerprint,long now,int seconds) {
        if(current==null || !current.peer.equals(fingerprint) || current.end!=0 ||
                seconds<0 || seconds>1800 || now<0)return;
        // Without standby, retain only the original short, in-process teardown grace.
        current=new Entry(fingerprint,current.ticket,now,now+(seconds==0?45000L:seconds*1000L));
        if(seconds>0 && cache!=null){
            saved=true;
            cache.save(current);
        }
    }
    String forReturn(String fingerprint,long now) {
        Cache backing;
        synchronized(this) {backing=cold?cache:null;}
        // Never perform a keystore read while holding the lifecycle lock.
        Entry restored=backing==null?null:backing.read();
        synchronized(this){
            if(cold){
                cold=false;
                saved=restored!=null;
                current=restored;
            }
            if(current==null || current.end==0)return "";
            if(!current.valid(fingerprint,now)){clear();return "";}
            return current.ticket;
        }
    }
}

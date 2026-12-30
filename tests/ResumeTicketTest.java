package cn.folddesk.live;
public final class ResumeTicketTest {
    private static void check(boolean ok) { if(!ok) throw new AssertionError(); }
    static final String TOKEN="0123456789abcdef0123456789abcdef";
    static class Memory implements ResumeTicket.Cache {
        ResumeTicket.Entry entry;
        public ResumeTicket.Entry read(){return entry;}
        public void save(ResumeTicket.Entry e){entry=e;}
        public void remove(){entry=null;}
    }
    static ResumeTicket cold(Memory memory) {
        ResumeTicket t=new ResumeTicket();
        t.attach(memory);
        return t;
    }
    public static void main(String[] ignored) {
        Memory memory=new Memory();
        ResumeTicket t=cold(memory);
        t.record("one","not-a-ticket"); t.pause("one",1000,300);
        check(t.forReturn("one",1500).isEmpty() && memory.entry==null);
        for(int seconds=60;seconds<=1800;seconds+=60) {
            t=cold(memory);
            t.record("one",TOKEN);
            check(t.forReturn("one",1000).isEmpty());
            t.pause("one",6000,seconds);
            long end=6000+seconds*1000L;
            check(TOKEN.equals(t.forReturn("one",51001)));
            check(TOKEN.equals(cold(memory).forReturn("one",end-1)));
            t.pause("one",30000,1800);
            check(cold(memory).forReturn("one",end).isEmpty());
            check(memory.entry==null && t.forReturn("one",end).isEmpty());
        }
        t.record("one",TOKEN); t.pause("one",60000,300);
        check(cold(memory).forReturn("other",61000).isEmpty() && memory.entry==null);
        t.record("one",TOKEN); t.pause("one",61000,300);
        check(cold(memory).forReturn("one",60999).isEmpty() && memory.entry==null);
        t.record("one",TOKEN); t.pause("other",61000,300);
        check(t.forReturn("one",65001).isEmpty());
        t.pause("one",70000,300); t.clear();
        check(cold(memory).forReturn("one",70001).isEmpty() && memory.entry==null);
        t.record("one",TOKEN); t.pause("one",70000,0);
        check(memory.entry==null && TOKEN.equals(t.forReturn("one",114999)));
        check(t.forReturn("one",115000).isEmpty());
        t.record("one",TOKEN); t.pause("one",70000,300);
        t.record("one",TOKEN); // confirmed return now owns the live link
        check(memory.entry==null && t.forReturn("one",72000).isEmpty());
        t.pause("one",80000,60);
        check(TOKEN.equals(t.forReturn("one",139999)));
        check(t.forReturn("one",140000).isEmpty());
        Memory concurrent=new Memory(){
            @Override public ResumeTicket.Entry read(){
                holder.clear();
                return new ResumeTicket.Entry("one",TOKEN,6000,66000);
            }
        };
        holder=cold(concurrent);
        check(holder.forReturn("one",7000).isEmpty());
        System.out.println("PASS 1-30 min, process recreation, fixed expiry, clock rollback, peer mismatch, disarm + pending read, no storage when disabled");
    }
    private static ResumeTicket holder;

}

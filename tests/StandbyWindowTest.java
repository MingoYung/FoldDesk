package cn.folddesk.live;

public final class StandbyWindowTest {
    private static void check(boolean ok){if(!ok)throw new AssertionError();}
    public static void main(String[] args) {
        StandbyWindow s=new StandbyWindow();
        check(!s.active() && !s.within(0));
        long first=s.begin(42,300);
        check(s.active() && !s.confirmed());
        s.confirm(first);
        check(s.confirmed() && s.within(300041) && !s.within(300042));
        s.clear();
        check(!s.active() && !s.confirmed());
        long second=s.begin(400000,1800);
        s.confirm(first);
        check(!s.matches(first) && !s.confirmed() && s.matches(second));
        check(s.within(2199999) && !s.within(2200000));
        s.clear();
        for(int bad:new int[]{0,-1,1801,Integer.MAX_VALUE}) {
            try{s.begin(42,bad);throw new AssertionError();}
            catch(IllegalArgumentException expected){check(!s.active());}
        }
        System.out.println("StandbyWindow OK");
    }
}

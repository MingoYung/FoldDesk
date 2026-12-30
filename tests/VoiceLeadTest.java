package cn.folddesk.live;

import java.util.Arrays;

/** Pure JVM fixtures. No Android runtime, microphone, or connection. */
public final class VoiceLeadTest {
    static byte[] packet(int word) {
        byte[] block = new byte[641];
        block[0]=2;
        for(int i=1;i<block.length;i+=2) {
            block[i]=(byte)word;
            block[i+1]=(byte)(word>>8);
        }
        return block;
    }
    static void check(boolean ok){ if(!ok) throw new AssertionError(); }
    static boolean empty(byte[] b){return Arrays.equals(b,new byte[641]);}
    public static void main(String[] args) {
        VoiceLead ring=new VoiceLead();
        byte[][] first=new byte[65][];
        for(int i=0;i<first.length;i++){
            first[i]=packet(1000+i);
            check(ring.next(first[i],i*20,false)==null);
            check(ring.count()==Math.min(20,i+1));
        }
        for(int i=0;i<45;i++) check(empty(first[i]));
        for(int i=65;i<115;i++){
            byte[] out=ring.next(packet(1000+i),i*20,true);
            check(Arrays.equals(out,packet(1000+i-20)));
        }
        ring.clear();
        check(ring.count()==0);
        byte[] old=packet(-2345);
        ring.next(old,3000,false);
        check(Arrays.equals(ring.next(packet(953),3500,true),packet(953)) && empty(old));
        old=packet(431);
        ring.next(old,4000,false);
        ring.clear();
        check(empty(old));
        for(int i=0;i<18;i++)ring.next(packet(-20),4500+20*i,false);
        ring.next(packet(-2200),4860,false);
        ring.next(packet(400),4880,false);
        check(Arrays.equals(ring.next(packet(200),4900,true),packet(-2200)));
        check(ring.count()==2);
        ring.clear();
        try{ring.next(new byte[641],5000,false);throw new AssertionError();}
        catch(IllegalArgumentException expected){}
        System.out.println("PASS JVM 20x20 ms, idle isolation, FIFO, stale and cleared bytes, silence catch-up, invalid input");
    }
}

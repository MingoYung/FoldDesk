package cn.folddesk.live;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Arrays;

/** One decoder access unit per packet. Discard preroll; never splice different tracks. */
final class DesktopAvc {
    interface Track {
        void open(int width,int height,byte[] sps,byte[] pps) throws Exception;
        void write(byte[] annex,boolean key,long us) throws Exception;
    }
    static final class Changed extends IOException {}
    private final Track track;
    private byte[] sps,pps;
    int width,height,frames,sequence;
    long firstUs,lastUs;
    DesktopAvc(Track track){this.track=track;}
    private static int prefix(byte[] a,int i) {
        if(i+2>=a.length || a[i]!=0 || a[i+1]!=0)return 0;
        if(a[i+2]==1)return 3;
        return i+3<a.length && a[i+2]==0 && a[i+3]==1?4:0;
    }
    private static int next(byte[] a,int pos){
        for(;pos<a.length;pos++)if(prefix(a,pos)>0)return pos;
        return a.length;
    }
    void submit(byte[] a,int w,int h,int seq,long pts)throws Exception{
        if(w<2||h<2||w>8192||h>8192||a.length>4*1024*1024||pts<0)throw new IOException();
        if(frames>0 && (w!=width||h!=height||seq!=sequence+1||pts<firstUs))throw new Changed();
        boolean isIdr=false,picture=false;
        ByteArrayOutputStream sample=new ByteArrayOutputStream(a.length);
        for(int p=next(a,0);p<a.length;){
            int offset=p+prefix(a,p);
            if(offset>=a.length)throw new IOException();
            int end=next(a,offset);
            int type=a[offset]&31;
            if(type==7||type==8){
                if(end-offset>65535)throw new IOException();
                byte[] bytes=new byte[4+end-offset];
                bytes[3]=1;
                System.arraycopy(a,offset,bytes,4,end-offset);
                if(frames>0 && !Arrays.equals(type==7?sps:pps,bytes))throw new Changed();
                if(type==7)sps=bytes;else pps=bytes;
            }else if(type==1||type==5){
                isIdr|=type==5;
                picture=true;
                sample.write(0);sample.write(0);sample.write(0);sample.write(1);
                sample.write(a,offset,end-offset);
            }
            p=end;
        }
        sequence=seq;
        if(!picture)return;
        if(frames==0){
            if(!isIdr||sps==null||pps==null)return;
            track.open(w,h,sps,pps);
            firstUs=pts;width=w;height=h;
        }
        lastUs=frames==0?0:Math.max(lastUs+1,pts-firstUs);
        track.write(sample.toByteArray(),isIdr,lastUs);
        frames++;
    }
}

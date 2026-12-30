package cn.folddesk.live;

import java.util.Arrays;

/** 20 x 20 ms. Owned by one foreground capture. All operations under the SessionAudio lock. */
final class VoiceLead {
    private final byte[][] frames=new byte[20][];
    private final long[] at=new long[20];
    private int head,size;
    private void drop(){
        Arrays.fill(frames[head],(byte)0);
        frames[head]=null;
        at[head]=0;
        head=(head+1)%frames.length;
        size--;
    }
    private boolean quiet(){
        byte[] b=frames[head];
        for(int i=1;i<641;i+=2)
            if(Math.abs((int)(short)((b[i]&255)|(b[i+1]<<8)))>88)return false;
        return true;
    }
    byte[] next(byte[] input,long time,boolean transmit){
        if(input.length!=641||input[0]!=2)throw new IllegalArgumentException();
        while(size>0 && (time-at[head]>420||time<at[head]))drop();
        if(!transmit && size==frames.length)drop();
        if(!transmit){
            int tail=(head+size)%frames.length;
            frames[tail]=input;at[tail]=time;size++;return null;
        }
        // Recover latency during pauses without changing pitch or clipping voiced blocks.
        while(size>1 && quiet() && at[head]<time-40)drop();
        if(size==0)return input;
        byte[] out=frames[head];
        frames[head]=null;at[head]=0;head=(head+1)%frames.length;
        int tail=(head+size-1)%frames.length;
        frames[tail]=input;at[tail]=time;
        return out;
    }
    void clear(){while(size>0)drop();head=0;}
    int count(){return size;}
}

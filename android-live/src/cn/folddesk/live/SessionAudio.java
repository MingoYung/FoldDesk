package cn.folddesk.live;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.os.SystemClock;
import java.nio.ByteBuffer;

/** One foreground, authenticated TLS session. No file, network, device or permission changes. */
final class SessionAudio {
    interface Events {
        void send(byte[] data);
        void failed(boolean microphone);
    }
    private final Events events;
    private volatile AudioRecord input;
    private volatile AudioTrack speaker;
    private volatile long lastStatus;
    private long lastFrame;
    private boolean silenced;
    private volatile boolean auto, requested, guarding;
    private boolean transmitting;
    private final VoiceLead lead=new VoiceLead();
    private boolean closed;
    SessionAudio(Events events) { this.events=events; }
    // Control heartbeats keep running even if a vendor AudioRecord.read stalls.
    // Never classify ordinary quiet speech by its amplitude.
    synchronized boolean status(boolean demand) {
        lastStatus=SystemClock.elapsedRealtime();
        if(input!=null && lastStatus-lastFrame>2600) {
            stopMic();
            events.failed(true);
        }
        boolean muted=false;
        if(input!=null && android.os.Build.VERSION.SDK_INT>=29)try {
            android.media.AudioRecordingConfiguration config=input.getActiveRecordingConfiguration();
            muted=config!=null && config.isClientSilenced();
        } catch(RuntimeException ignored) {}
        if(silenced!=muted)lead.clear();
        silenced=muted;
        if(muted)demand=false;
        if(guarding && requested && !demand){transmitting=false;lead.clear();}
        requested=demand;
        if(auto && !demand && !guarding) stopMic();
        return muted;
    }
    synchronized void voiceRequest(boolean enable){
        if(!guarding || input==null || closed || (enable && (!requested ||
                SystemClock.elapsedRealtime()-lastStatus>4000)))throw new IllegalStateException();
        if(!enable)lead.clear();
        transmitting=enable;
    }

    synchronized void microphone(boolean automatic,boolean guard) {
        if(closed || input!=null || lastStatus==0 || SystemClock.elapsedRealtime()-lastStatus>4000 ||
            (automatic && !requested && !guard))throw new IllegalStateException();
        int config=AudioFormat.CHANNEL_IN_MONO, format=AudioFormat.ENCODING_PCM_16BIT;
        int bytes=Math.max(3200,AudioRecord.getMinBufferSize(16000,config,format));
        AudioRecord record=openInput(config,format,bytes);
        try{
            if(record.getState()!=AudioRecord.STATE_INITIALIZED)throw new IllegalStateException();
            auto=automatic;guarding=guard;transmitting=false;lead.clear();
            record.startRecording();
            if(record.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING)throw new IllegalStateException();
            lastFrame=SystemClock.elapsedRealtime();
            silenced=false;
            input=record;
            new Thread(()->read(record),"FoldDesk-voice").start();
        }catch(RuntimeException ex){input=null;record.release();throw ex;}
    }
    private AudioRecord openInput(int config,int format,int bytes) {
        try{
            AudioRecord voice=new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,16000,config,format,bytes);
            if(voice.getState()==AudioRecord.STATE_INITIALIZED)return voice;
            voice.release();
        }catch(IllegalArgumentException invalidSource){}
        // Some phones do not expose a working communications source. Same explicit grant.
        return new AudioRecord(MediaRecorder.AudioSource.MIC,16000,config,format,bytes);
    }
    private void read(AudioRecord record) {
        AcousticEchoCanceler aec=null;
        try{
            try{
                if(AcousticEchoCanceler.isAvailable())aec=AcousticEchoCanceler.create(record.getAudioSessionId());
                if(aec!=null)aec.setEnabled(true);
            }catch(RuntimeException ignored){}
            try{android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO);}catch(RuntimeException ignored){}
            while(input==record && SystemClock.elapsedRealtime()-lastStatus<4500 && (guarding || !auto || requested)){
                byte[] packet=new byte[641];packet[0]=2;
                int at=1;
                while(at<packet.length && input==record){
                    int n=record.read(packet,at,packet.length-at);
                    if(n<=0)throw new IllegalStateException();
                    at+=n;
                }
                synchronized(this){
                    long now=SystemClock.elapsedRealtime();
                    if(input!=record || now-lastStatus>=4500){java.util.Arrays.fill(packet,(byte)0);break;}
                    lastFrame=now;
                    if(silenced){java.util.Arrays.fill(packet,(byte)0);continue;}
                    if(guarding)packet=lead.next(packet,now,requested && transmitting);
                    if(packet!=null && (!auto || requested) && (!guarding || transmitting))events.send(packet);
                }
            }
        }catch(RuntimeException ignored){}
        finally{
            boolean failed;
            synchronized(this){failed=input==record;if(failed){input=null;guarding=false;transmitting=false;lead.clear();}}
            if(aec!=null)try{aec.release();}catch(RuntimeException ignored){}
            try{record.stop();}catch(RuntimeException ignored){}
            record.release();
            if(failed)events.failed(true);
        }
    }
    synchronized void stopMic(){
        AudioRecord record=input;input=null;guarding=false;transmitting=false;lead.clear();
        if(record!=null)try{record.stop();}catch(RuntimeException ignored){}
    }
    synchronized void playback(boolean enable) {
        if(!enable){
            AudioTrack old=speaker;speaker=null;
            if(old!=null){
                try{old.pause();old.flush();}catch(RuntimeException ignored){}
                old.release();
            }
            return;
        }
        if(closed)throw new IllegalStateException();
        if(speaker!=null)return;
        int config=AudioFormat.CHANNEL_OUT_MONO, format=AudioFormat.ENCODING_PCM_16BIT;
        AudioTrack next=new AudioTrack.Builder()
            .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(new AudioFormat.Builder().setSampleRate(24000)
                    .setChannelMask(config).setEncoding(format).build())
            .setBufferSizeInBytes(Math.max(3840,AudioTrack.getMinBufferSize(24000,config,format)))
            .setTransferMode(AudioTrack.MODE_STREAM).build();
        try{next.play();speaker=next;}catch(RuntimeException ex){next.release();throw ex;}
    }
    synchronized void receive(ByteBuffer source){
        if(speaker==null || source.remaining()!=961)return;
        source.get();
        try{
            if(speaker.write(source,960,AudioTrack.WRITE_NON_BLOCKING)>=0)return;
        }catch(RuntimeException ignored){}
        playback(false);events.failed(false);
    }
    boolean active(){return input!=null || speaker!=null;}
    synchronized void close(){closed=true;stopMic();playback(false);}
}

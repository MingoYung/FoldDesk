package cn.folddesk.live;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.os.SystemClock;
import android.provider.MediaStore;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** A user-started, video-only recording of the received desktop, before local rendering. */
final class DesktopRecording implements DesktopAvc.Track {
    interface Updates { void state(String id,String state,String message); }
    private final ContentResolver resolver;
    private final File base;
    private final NativeStreamClient source;
    private final Updates updates;
    private final ScheduledThreadPoolExecutor writer=new ScheduledThreadPoolExecutor(1);
    private final DesktopAvc avc=new DesktopAvc(this);
    private final AtomicInteger queued=new AtomicInteger();
    final String id=UUID.randomUUID().toString();
    private final boolean mp4;
    private final String name;
    private Uri uri;
    private ParcelFileDescriptor descriptor;
    private File privateMovie;
    private MediaMuxer muxer;
    private FileOutputStream webm;
    private int track;
    private long start,bytes;
    private boolean closing,failed;
    private String finishReason="";
    private long chunks;
    DesktopRecording(Context context,NativeStreamClient owner,Updates listener) {
        resolver=context.getApplicationContext().getContentResolver();
        base=context.getExternalFilesDir(Environment.DIRECTORY_MOVIES);
        source=owner;
        updates=listener;
        mp4=owner!=null;
        name="FoldDesk-"+new SimpleDateFormat("yyyyMMdd-HHmmss",Locale.US).format(new Date())+
            "-"+id.substring(0,5)+(mp4?".mp4":".webm");
        writer.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
        writer.setContinueExistingPeriodicTasksAfterShutdownPolicy(false);
    }
    boolean matches(NativeStreamClient s){return source==s;}
    synchronized void begin(){
        writer.execute(()->{
            try{
                if(base==null||!base.isDirectory()||!room())throw new IOException();
                if(Build.VERSION.SDK_INT>=29){
                    ContentValues data=new ContentValues();
                    data.put(MediaStore.MediaColumns.DISPLAY_NAME,name);
                    data.put(MediaStore.MediaColumns.MIME_TYPE,mp4?"video/mp4":"video/webm");
                    data.put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_MOVIES+"/Fold Desk");
                    data.put(MediaStore.MediaColumns.IS_PENDING,1);
                    uri=resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,data);
                    if(uri==null)throw new IOException();
                    descriptor=resolver.openFileDescriptor(uri,"rw");
                }else{
                    privateMovie=new File(base,name);
                    if(!privateMovie.createNewFile())throw new IOException();
                    descriptor=ParcelFileDescriptor.open(privateMovie,ParcelFileDescriptor.MODE_READ_WRITE);
                }
                if(descriptor==null)throw new IOException();
                if(mp4)source.sendText("{\"type\":\"keyframe\"}");
                else webm=new FileOutputStream(descriptor.getFileDescriptor());
            }catch(Exception e){fail();}
        });
        health=writer.scheduleAtFixedRate(()->{
            try{
                if(start==0){
                    if(++waits>=6){finish("没有收到可录制的画面");return;}
                    if(mp4)source.sendText("{\"type\":\"keyframe\"}");
                }else if(SystemClock.elapsedRealtime()-start>=3600000 || !room())finish("已达到时长或存储限制");
            }catch(Exception e){finish("存储不可用");}
        },1,1,TimeUnit.SECONDS);
    }
    private ScheduledFuture<?> health;
    private int waits;
    private boolean room(){return new StatFs(base.getAbsolutePath()).getAvailableBytes()>128L*1024*1024;}
    private synchronized void fail(){failed=true;finish("录制失败，请检查手机可用空间");}
    synchronized void frame(NativeStreamClient client,ByteBuffer data,int pos,int n,int w,int h,int seq,long pts){
        if(closing || client!=source || !mp4 || n<=0)return;
        if(queued.get()+n>12*1024*1024||writer.getQueue().size()>120){finish("手机写入较慢，录像已提前结束");return;}
        byte[] copy=new byte[n];
        ByteBuffer view=data.duplicate();
        view.position(pos);view.get(copy);
        queued.addAndGet(n);
        writer.execute(()->{
            try{
                if(!failed && !trackEnded){
                    avc.submit(copy,w,h,seq,pts);
                    if(start==0 && avc.frames>0)started();
                    if(bytes>=2000000000L)finish("已达到单段 2 GB 上限");
                }
            }catch(DesktopAvc.Changed e){trackEnded=true;finish("画面规格变化，请重新开始录制");}
            catch(Exception e){fail();}
            finally{queued.addAndGet(-n);}
        });
    }
    private boolean trackEnded;
    synchronized boolean append(long index,byte[] data){
        if(closing||mp4||index!=chunks||data.length==0||data.length>65536)return false;
        if(chunks==0 && (data.length<4 || ByteBuffer.wrap(data).getInt()!=0x1a45dfa3))return false;
        if(queued.get()+data.length>8*1024*1024){finish("手机写入较慢，录像已提前结束");return false;}
        chunks++;
        queued.addAndGet(data.length);
        writer.execute(()->{
            try{
                if(failed)return;
                webm.write(data);
                bytes+=data.length;
                if(start==0)started();
                if(bytes>=2000000000L)finish("已达到单段 2 GB 上限");
            }catch(Exception e){fail();}
            finally{queued.addAndGet(-data.length);}
        });
        return true;
    }
    private synchronized void started(){
        start=SystemClock.elapsedRealtime();
        if(!closing)updates.state(id,"recording","");
    }
    @Override public void open(int width,int height,byte[] sps,byte[] pps)throws Exception{
        MediaFormat format=MediaFormat.createVideoFormat("video/avc",width,height);
        format.setByteBuffer("csd-0",ByteBuffer.wrap(sps));
        format.setByteBuffer("csd-1",ByteBuffer.wrap(pps));
        muxer=new MediaMuxer(descriptor.getFileDescriptor(),MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
        track=muxer.addTrack(format);
        muxer.start();
    }
    @Override public void write(byte[] data,boolean key,long us){
        MediaCodec.BufferInfo info=new MediaCodec.BufferInfo();
        info.set(0,data.length,us,key?MediaCodec.BUFFER_FLAG_KEY_FRAME:0);
        muxer.writeSampleData(track,ByteBuffer.wrap(data),info);
        bytes+=data.length;
    }
    synchronized boolean isClosing(){return closing;}
    synchronized void finish(String reason){
        if(closing)return;
        closing=true;
        finishReason=reason;
        long stop=SystemClock.elapsedRealtime();
        // Keep the serial queue alive until all accepted frames and the finalizer
        // have run. Some Android runtimes discard queued zero-delay work on shutdown.
        if(health!=null)health.cancel(false);
        writer.execute(()->{
            try{seal(stop);}
            finally{writer.shutdown();}
        });
    }
    private void seal(long stop){
        boolean good=!failed && start>0 && bytes>0;
        if(muxer!=null){
            try {
                if(good){
                    MediaCodec.BufferInfo end=new MediaCodec.BufferInfo();
                    end.set(0,0,Math.max(avc.lastUs+33333,(stop-start)*1000),MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                    muxer.writeSampleData(track,ByteBuffer.allocate(0),end);
                }
                muxer.stop();
            }catch(Exception ex){good=false;}
            finally{try{muxer.release();}catch(Exception e){good=false;}}
        }
        try{if(webm!=null)webm.close();}catch(Exception e){good=false;}
        try{if(descriptor!=null)descriptor.close();}catch(Exception e){good=false;}
        if(uri!=null){
            if(good)try{
                ContentValues values=new ContentValues();
                values.put(MediaStore.MediaColumns.IS_PENDING,0);
                good=resolver.update(uri,values,null,null)==1;
            }catch(Exception e){good=false;}
            if(!good)try{resolver.delete(uri,null,null);}catch(Exception ignored){}
        }
        if(!good && privateMovie!=null)try{privateMovie.delete();}catch(SecurityException ignored){}
        String dest=uri!=null?"手机相册 · Movies / Fold Desk":"应用专属 Movies 文件夹";
        String result=(finishReason.isEmpty()?"":finishReason+"。")+(good?"已保存到"+dest+" / "+name:"没有生成录像，请重试");
        updates.state(id,good?"saved":"error",result);
    }
}

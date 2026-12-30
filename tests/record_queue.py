"""Use actual DesktopRecording + DesktopAvc sources. Substitute Android media and storage APIs only."""
from pathlib import Path
from tempfile import TemporaryDirectory
from subprocess import run
import sys
if __name__=='__main__':
    jdk=Path(sys.argv[1])
    root=Path(__file__).resolve().parent
    src=root.parent/'android-live/src/cn/folddesk/live'
    with TemporaryDirectory() as tmp:
        fixtures={
          'android.content.Context':'''public Context getApplicationContext(){return this;}
            public ContentResolver getContentResolver(){return new ContentResolver();}
            public java.io.File getExternalFilesDir(String d){return new java.io.File(".");}''',
          'android.content.ContentValues': 'public void put(String k,Object v){}',
          'android.content.ContentResolver':'''public static volatile boolean fail; public static int published,removed;
            public android.net.Uri insert(android.net.Uri u,ContentValues c){return new android.net.Uri();}
            public android.os.ParcelFileDescriptor openFileDescriptor(android.net.Uri u,String m)throws Exception{return new android.os.ParcelFileDescriptor();}
            public int update(android.net.Uri u,ContentValues v,String x,String[] y){if(fail)return 0;published++;return 1;}
            public int delete(android.net.Uri u,String x,String[] y){removed++;return 1;}''',
          'android.net.Uri':'',
          'android.os.Build':'public static class VERSION { public static int SDK_INT=34; }',
          'android.os.Environment':'public static String DIRECTORY_MOVIES="Movies";',
          'android.os.ParcelFileDescriptor':'''public static int closed; public static int MODE_READ_WRITE=1;
            private java.io.FileOutputStream out;
            public ParcelFileDescriptor()throws Exception{out=new java.io.FileOutputStream("fixture.tmp");}
            public java.io.FileDescriptor getFileDescriptor()throws Exception{return out.getFD();}
            public static ParcelFileDescriptor open(java.io.File f,int m)throws Exception{return new ParcelFileDescriptor();}
            public void close()throws Exception{out.close();closed++;}''',
          'android.os.StatFs':'public StatFs(String p){} public long getAvailableBytes(){return 800000000;}',
          'android.os.SystemClock':'public static long elapsedRealtime(){return System.currentTimeMillis();}',
          'android.provider.MediaStore':'''public static class MediaColumns {
            public static final String DISPLAY_NAME="",MIME_TYPE="",RELATIVE_PATH="",IS_PENDING=""; }
            public static class Video{public static class Media{public static final android.net.Uri EXTERNAL_CONTENT_URI=new android.net.Uri();}}''',
          'android.media.MediaFormat':'''public static MediaFormat createVideoFormat(String typ,int w,int h){return new MediaFormat();}
            public void setByteBuffer(String k,java.nio.ByteBuffer d){}''',
          'android.media.MediaCodec':'''public static int BUFFER_FLAG_KEY_FRAME=1,BUFFER_FLAG_END_OF_STREAM=4;
            public static class BufferInfo {public void set(int a,int b,long c,int d){}}''',
          'android.media.MediaMuxer':'''public static class OutputFormat {public static int MUXER_OUTPUT_MPEG_4=0;}
            public static volatile boolean fail; public static int closed,stops,samples;
            public MediaMuxer(java.io.FileDescriptor fd,int m){}
            public int addTrack(MediaFormat m){return 1;} public void start(){}
            public void writeSampleData(int n,java.nio.ByteBuffer buf,MediaCodec.BufferInfo info){if(buf.remaining()>0)samples++;}
            public void stop(){stops++;if(fail)throw new IllegalStateException();}
            public void release(){closed++;}''',
          'cn.folddesk.live.NativeStreamClient':'public void sendText(String msg){}'
        }
        t=Path(tmp)
        files=[]
        for key,body in fixtures.items():
            package,_,name=key.rpartition('.')
            f=t/(name+'.java')
            f.write_text(f'package {package}; public class {name} '+'{'+body+'}',encoding='utf-8')
            files.append(f)
        harness=t/'QueueTest.java'
        harness.write_text('''package cn.folddesk.live;
    import android.content.*;import android.media.MediaMuxer;import android.os.ParcelFileDescriptor;
    import java.util.concurrent.*;import java.nio.*;import java.util.*;
    public class QueueTest {
      public static void main(String[] args)throws Exception{
        var field=DesktopRecording.class.getDeclaredField("writer");
        field.setAccessible(true);
        var context=new Context();
        byte[] video={0,0,0,1,103,3,0,0,0,1,104,5,0,0,0,1,101,4};
        byte[] web={(byte)0x1a,0x45,(byte)0xdf,(byte)0xa3,1,2,3};
        for(int i=0;i<70;i++){
          int scenario=i%7;
          boolean mp4=scenario!=4;
          MediaMuxer.fail=scenario==2;
          ContentResolver.fail=scenario==3;
          NativeStreamClient src=mp4?new NativeStreamClient():null;
          List<String> replies=new CopyOnWriteArrayList<>();
          var sink=new DesktopRecording(context,src,(id,st,msg)->replies.add(st));
          var writer=(ScheduledThreadPoolExecutor)field.get(sink);
          var gate=new CountDownLatch(1);
          int samples=MediaMuxer.samples, releases=MediaMuxer.closed;
          try{
            if (scenario!=6)writer.execute(()->{try{gate.await();}catch(Exception e){throw new RuntimeException(e);}});
            sink.begin();
            if(scenario!=1){
              if(mp4) for(int seq=0;seq<4;seq++)sink.frame(src,ByteBuffer.wrap(video),0,video.length,640,360,seq,seq*33333);
              else if(!sink.append(0,web))throw new Error("no WebM data");
            }
            if(scenario==6){for(int n=0;n<500&&replies.isEmpty();n++)Thread.sleep(2);assert replies.equals(List.of("recording"));}
            sink.finish("");
            if(scenario!=6)assert !writer.isShutdown():"writer closed with frames and finalizer still queued";
            for(int n=0;n<5;n++)sink.finish("duplicate");
            if(mp4)sink.frame(src,ByteBuffer.wrap(video),0,video.length,640,360,4,140000);else assert !sink.append(1,web);
          }finally{gate.countDown();}
          assert writer.awaitTermination(3,TimeUnit.SECONDS):"queue leak";
          String expected=scenario==1||scenario==2||scenario==3?"error":"saved";
          assert replies.equals(scenario==6?List.of("recording",expected):List.of(expected)):replies;
          assert ParcelFileDescriptor.closed==i+1;
          if(mp4&&scenario!=1){assert MediaMuxer.samples==samples+4;assert MediaMuxer.closed==releases+1;}
        }
        assert ContentResolver.published==40&&ContentResolver.removed==30;
        System.out.println("PASS 70 real recorder queue cycles with Android stubs: MP4 + WebM, pending frames, duplicate stop, late packets, no frame, muxer failure, publish failure, single terminal event, clean termination");
      }
    }''',encoding='utf-8')
        run([jdk/'javac','-encoding','UTF-8','-d',t,*files,src/'DesktopRecording.java',src/'DesktopAvc.java',harness],check=True,cwd=t)
        run([jdk/'java','-ea','-cp',t,'cn.folddesk.live.QueueTest'],cwd=t,check=True,timeout=30)

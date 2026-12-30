package cn.folddesk.live;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.zip.Deflater;
import java.util.zip.DeflaterOutputStream;
import org.json.JSONObject;

/** A foreground-only selection. Neither paths nor image contents go to persistent storage. */
final class PhoneImage {
    static final int PICK=113, VIDEO=115;
    private static final class Item {
        final Uri uri;
        final String id=UUID.randomUUID().toString();
        Bitmap bitmap;
        final boolean video;
        long bytes;
        Item(Uri uri,boolean video) {this.uri=uri;this.video=video;}
    }
    private volatile Item current;
    private static final class Packed {
        final byte[] bytes;
        final JSONObject meta;
        Packed(byte[] b, JSONObject m){bytes=b;meta=m;}
    }
    private volatile Packed packed;
    void dropPacked(){packed=null;}
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    void execute(Runnable task) {worker.execute(task);}
    boolean pending(){return current!=null;}
    Object selection(){return current;}
    void choose(Uri uri){choose(uri,false);}
    void choose(Uri uri,boolean video){
        clear();
        if(uri!=null && "content".equals(uri.getScheme()))current=new Item(uri,video);
    }
    void clear(){
        Item old=current;
        current=null;
        dropPacked();
        if(old!=null && !worker.isShutdown())worker.execute(()->{
            if(old.bitmap!=null)old.bitmap.recycle();
            old.bitmap=null;
        });
    }
    void dispose(){clear();worker.shutdown();}
    void pick(Activity a,boolean video){
        Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(video?"video/*":"image/*").putExtra(Intent.EXTRA_LOCAL_ONLY,true);
        a.startActivityForResult(i,video?VIDEO:PICK);
    }
    void clipboard(Activity a)throws IOException{
        ClipboardManager c=a.getSystemService(ClipboardManager.class);
        ClipData clip=c==null?null:c.getPrimaryClip();
        if(clip!=null && clip.getItemCount()>0){
            Uri uri=clip.getItemAt(0).getUri();
            if(uri!=null && "content".equals(uri.getScheme())){choose(uri);return;}
        }
        throw new IOException("剪贴板中没有可读图片，请从相册选择");
    }
    private static InputStream open(ContentResolver r,Uri uri)throws IOException{
        InputStream in=r.openInputStream(uri);
        if(in==null)throw new IOException("图片已不可用，请重新选择");
        return in;
    }
    private static Bitmap decode(ContentResolver r,Uri uri)throws IOException{
        BitmapFactory.Options opt=new BitmapFactory.Options();
        opt.inJustDecodeBounds=true;
        try(InputStream in=open(r,uri)){BitmapFactory.decodeStream(in,null,opt);}
        int w=opt.outWidth,h=opt.outHeight;
        if(w<=0||h<=0||w>32768||h>32768||(long)w*h>160000000L)
            throw new IOException("图片尺寸不可用，请选择常规图片");
        int sample=1;
        while(((w+sample-1L)/sample)*((h+sample-1L)/sample)>8000000L ||
                Math.max(w,h)>4096*sample)sample*=2;
        opt.inJustDecodeBounds=false;
        opt.inSampleSize=sample;
        opt.inScaled=false;
        opt.inPreferredConfig=Bitmap.Config.ARGB_8888;
        int rotation=0;
        boolean flip=false;
        try(InputStream in=open(r,uri)){
            ExifInterface exif=new ExifInterface(in);
            int o=exif.getAttributeInt(ExifInterface.TAG_ORIENTATION,1);
            rotation=(o==3||o==4)?180:(o==5||o==8)?270:(o==6||o==7)?90:0;
            flip=o==2||o==4||o==5||o==7;
        }catch(IOException ignored){}
        Bitmap source;
        try(InputStream in=open(r,uri)){source=BitmapFactory.decodeStream(in,null,opt);}
        if(source==null)throw new IOException("图片格式不支持，请换一张图片");
        w=source.getWidth();h=source.getHeight();
        if((long)w*h>8000000L || Math.max(w,h)>4096){source.recycle();throw new IOException("图片过大，请缩小后重试");}
        if(rotation==0 && !flip && !source.hasAlpha())return source;
        boolean swap=rotation%180!=0;
        Bitmap target=Bitmap.createBitmap(swap?h:w,swap?w:h,Bitmap.Config.ARGB_8888);
        Canvas canvas=new Canvas(target);
        canvas.drawColor(Color.WHITE);
        Matrix m=new Matrix();
        m.postTranslate(-w/2f,-h/2f);
        if(flip)m.postScale(-1,1);
        m.postRotate(rotation);
        m.postTranslate(target.getWidth()/2f,target.getHeight()/2f);
        canvas.drawBitmap(source,m,null);source.recycle();
        return target;
    }
    JSONObject preview(Activity a,Object item)throws Exception{
        Item p=(Item)item;
        if(p==null || p!=current)return new JSONObject();
        if(p.video) {
            ContentResolver r=a.getContentResolver();
            final String size=android.provider.OpenableColumns.SIZE;
            long bytes=-1;
            try(android.database.Cursor c=r.query(p.uri,new String[]{size},null,null,null)){
                if(c!=null && c.moveToFirst() && c.getColumnIndex(size)>=0 && !c.isNull(c.getColumnIndex(size)))
                    bytes=c.getLong(c.getColumnIndex(size));
            }
            if(bytes<0)try(android.content.res.AssetFileDescriptor fd=r.openAssetFileDescriptor(p.uri,"r")){
                if(fd!=null)bytes=fd.getLength();
            }
            if(bytes<128 || bytes>2000000000L)throw new IOException("请选择大小已知且不超过 2 GB 的本地视频");
            try(InputStream src=open(r,p.uri)){
                byte[] h=new byte[12]; new java.io.DataInputStream(src).readFully(h);
                if(h[4]!=102 || h[5]!=116 || h[6]!=121 || h[7]!=112)
                    throw new IOException("请选择 MP4、MOV 或 3GP 视频");
            }
            if(current!=p)return new JSONObject();
            p.bytes=bytes;
            return new JSONObject().put("id",p.id).put("kind","video").put("bytes",bytes);
        }
        if(p.bitmap==null)p.bitmap=decode(a.getContentResolver(),p.uri);
        if(p!=current)return new JSONObject();
        int w=p.bitmap.getWidth(),h=p.bitmap.getHeight();
        float s=Math.min(1f,160f/Math.max(w,h));
        Bitmap thumb=Bitmap.createScaledBitmap(p.bitmap,Math.max(1,Math.round(w*s)),Math.max(1,Math.round(h*s)),true);
        ByteArrayOutputStream buf=new ByteArrayOutputStream();
        thumb.compress(Bitmap.CompressFormat.JPEG,85,buf);
        if(thumb!=p.bitmap)thumb.recycle();
        return new JSONObject().put("id",p.id).put("width",w).put("height",h)
            .put("thumb",Base64.encodeToString(buf.toByteArray(),Base64.NO_WRAP));
    }
    JSONObject video(Activity a,Object item,JSONObject args,JSONObject profile,String addr,
                     PinnedHttps.Open net,PinnedHttps.ImageGuard guard,PinnedHttps.Progress progress)throws Exception{
        Item p=(Item)item;
        if(p==null || p!=current || !p.video || !p.id.equals(args.optString("id")) || p.bytes<128)
            throw new IOException("视频已失效，请重新选择");
        String action=args.optString("action","save");
        try(InputStream in=open(a.getContentResolver(),p.uri)){
            JSONObject result=new JSONObject(PinnedHttps.uploadVideo(net,addr,profile.getString("fingerprint"),
                  profile.getString("token"),in,p.bytes,action,guard,progress));
            if(!"saved".equals(result.optString("state")) || p.bytes!=result.optLong("bytes")
                    || !result.optString("name").matches("Phone-[0-9]{8}-[0-9]{6}-[0-9a-f]{16}[.](mp4|mov|3gp)"))
                throw new IOException("电脑未确认接收，请先查看电脑");
            if(result.has("clipboard")){
                String clip=result.optString("clipboard");
                if("save".equals(action)||!("unavailable".equals(clip)||"copied".equals(clip)
                        ||("paste".equals(action)&&"pasteRequested".equals(clip))))
                    throw new IOException("电脑未确认复制，请查看已保存的视频");
            }
            if(current==p)clear();
            return result;
        }
    }
    private Packed encode(Object item,JSONObject args,PinnedHttps.ImageGuard guard)throws Exception{
        Item p=(Item)item;
        String action=args.getString("action");
        if(p==null||p!=current||p.bitmap==null||!p.id.equals(args.optString("id"))||
                !(action.equals("copy")||action.equals("save")||action.equals("paste")))
            throw new IOException("图片已失效，请重新选择");
        guard.check();
        Bitmap bitmap=p.bitmap;
        int w=bitmap.getWidth(),h=bitmap.getHeight();
        int[] row=new int[w];
        byte[] rgb=new byte[w*3];
        ByteArrayOutputStream data=new ByteArrayOutputStream();
        Deflater deflater=new Deflater(2);
        try(DeflaterOutputStream out=new DeflaterOutputStream(data,deflater,32768)){
            for(int y=0;y<h;y++){
                if((y&63)==0)guard.check();
                if(current!=p)throw new IOException("图片发送已取消");
                bitmap.getPixels(row,0,w,0,y,w,1);
                for(int i=0,j=0;i<w;i++){
                    int c=row[i];rgb[j++]=(byte)(c>>>16);rgb[j++]=(byte)(c>>>8);rgb[j++]=(byte)c;
                }
                out.write(rgb);
            }
        }finally{deflater.end();}
        byte[] body=data.toByteArray();
        StringBuilder hash=new StringBuilder();
        for(byte b:MessageDigest.getInstance("SHA-256").digest(body))
            hash.append(Integer.toHexString(256+(b&255)).substring(1));
        JSONObject meta=new JSONObject().put("action",action).put("digest",hash.toString())
            .put("width",w).put("height",h).put("bytes",body.length);
        guard.check();
        return new Packed(body,meta);
    }
    JSONObject block(String op,Object item,JSONObject args,PinnedHttps.ImageGuard guard)throws Exception{
        Item p=(Item)item;
        guard.check();
        if(p==null || current!=p || !p.id.equals(args.optString("id")) || p.video)
            throw new IOException("图片已变化，请重新选择");
        if("imagePack".equals(op)){
            dropPacked();
            Packed value=encode(item,args,guard);
            packed=value;
            try{guard.check();}catch(IOException error){dropPacked();throw error;}
            return value.meta;
        }
        if("imageFree".equals(op)){
            dropPacked();
            if(args.optBoolean("done") && p==current)clear();
            return new JSONObject();
        }
        Packed value=packed;
        if(value==null || !"imageBlock".equals(op))throw new IOException("图片发送已停止");
        int at=args.getInt("offset");
        if(at<0 || at>=value.bytes.length || at%49152!=0)throw new IOException("图片分段有误");
        int n=Math.min(49152,value.bytes.length-at);
        return new JSONObject().put("data",Base64.encodeToString(value.bytes,at,n,Base64.NO_WRAP));
    }
    JSONObject send(Object item,JSONObject args,JSONObject profile,String addr,PinnedHttps.Open net,
                    PinnedHttps.ImageGuard guard)throws Exception{
        Item p=(Item)item;
        Packed value=encode(item,args,guard);
        JSONObject meta=value.meta;
        byte[] body=value.bytes;
        String pin=profile.getString("fingerprint"), auth=profile.getString("token");
        String ticket=new JSONObject(PinnedHttps.postImage(net,addr,pin,auth,meta.toString().getBytes(StandardCharsets.UTF_8),null,guard)).getString("ticket");
        JSONObject result=new JSONObject(PinnedHttps.postImage(net,addr,pin,auth,body,ticket,guard));
        String state=result.getString("state");
        if(!state.equals("saved")&&!state.equals("copied")&&!state.equals("pasteRequested"))
            throw new IOException("电脑未确认接收，请先查看电脑");
        if(current==p)clear();
        return result;
    }
    static String safeMessage(IOException error){
        String msg=error.getMessage();
        if(msg!=null && msg.matches("[一-鿿0-9A-Za-z ，、。./]+"))return msg;
        return "本次传图未确认，请检查电脑或重选图片";
    }
}

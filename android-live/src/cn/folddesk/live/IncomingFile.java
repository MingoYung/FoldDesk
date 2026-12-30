package cn.folddesk.live;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import org.json.JSONObject;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.Locale;

/** One worker-owned MediaStore row. Never publish a partial or mismatched file. */
final class IncomingFile {
    private final ContentResolver files;
    private Uri pending;
    private OutputStream stream;
    private MessageDigest digest;
    private String id;
    private long length, written;

    IncomingFile(Context context){files=context.getContentResolver();}
    static String safe(String name)throws IOException {
        if(name==null || name.trim().isEmpty() || name.startsWith(".") ||
           name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length>220 ||
           name.matches("(?s).*[\\p{Cc}\\p{Cf}/\\\\:*?\"<>|].*"))throw new IOException();
        return name.trim();
    }
    JSONObject handle(JSONObject msg,java.util.function.BooleanSupplier active)throws IOException {
        if(Build.VERSION.SDK_INT<29)throw new IOException("接收文件需要 Android 10 或更高版本");
        try{
            String key=msg.getString("id"), op=msg.getString("op");
            if(!active.getAsBoolean()||!key.matches("[0-9a-f]{32}")) throw new IOException();
            if("start".equals(op)){
                if(pending!=null)throw new IOException();
                length=msg.getLong("size");
                if(length<0 || length>536870912L)throw new IOException();
                String name=safe(msg.getString("name"));
                ContentValues meta=new ContentValues();
                meta.put(MediaStore.MediaColumns.DISPLAY_NAME,name);
                meta.put(MediaStore.MediaColumns.MIME_TYPE,"application/octet-stream");
                meta.put(MediaStore.MediaColumns.RELATIVE_PATH,"Download/Fold Desk");
                meta.put(MediaStore.MediaColumns.IS_PENDING,1);
                pending=files.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,meta);
                if(pending==null)throw new IOException();
                stream=new BufferedOutputStream(java.util.Objects.requireNonNull(files.openOutputStream(pending,"w")),65536);
                digest=MessageDigest.getInstance("SHA-256");
                written=0; id=key;
            }else if(!key.equals(id) || pending==null)throw new IOException();
            else if("part".equals(op)){
                String b64=msg.getString("data");
                if(b64.length()>6144 || msg.getLong("at")!=written)throw new IOException();
                byte[] block=Base64.getDecoder().decode(b64);
                if(block.length==0 || block.length>4608 || written+block.length>length)throw new IOException();
                stream.write(block); digest.update(block); written+=block.length;
            }else if("end".equals(op)){
                if(written!=length || length!=msg.getLong("size"))throw new IOException();
                StringBuilder actual=new StringBuilder();
                for(byte b:digest.digest())actual.append(String.format(Locale.ROOT,"%02x",b&255));
                if(!actual.toString().equals(msg.getString("sha")))throw new IOException();
                stream.close();stream=null;
                ContentValues ready=new ContentValues();
                ready.put(MediaStore.MediaColumns.IS_PENDING,0);
                if(!active.getAsBoolean() || files.update(pending,ready,null,null)!=1)throw new IOException();
                pending=null; id=null; digest=null;
            }else if("cancel".equals(op)) cancel();
            else throw new IOException();
            return new JSONObject().put("at",written);
        }catch(Exception failure){
            cancel();
            throw new IOException("文件未保存，请检查下载空间和连接后重新发送");
        }
    }
    void cancel(){
        if(stream!=null)try{stream.close();}catch(Exception ignored){}
        if(pending!=null)try{files.delete(pending,null,null);}catch(Exception ignored){}
        stream=null; pending=null; digest=null; id=null;
    }
}

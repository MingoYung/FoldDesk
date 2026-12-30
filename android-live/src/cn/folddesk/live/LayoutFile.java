package cn.folddesk.live;

import android.content.ContentResolver;
import android.content.Intent;
import android.net.Uri;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Explicit document picker only. No directory grants, permanent permissions or caller paths. */
final class LayoutFile {
    static final int PICK = 116;
    private static final int MAX = 65536;
    private int request;
    private byte[] pending;

    boolean picking() { return request != 0; }

    void start(MainActivity owner, int id, JSONObject args) throws Exception {
        if (picking() || !owner.active()) throw new IOException();
        byte[] data = null;
        if (args.has("doc")) {
            JSONObject doc = args.getJSONObject("doc");
            if (doc.getInt("version")!=1 || doc.getJSONArray("keys").length()>80) throw new IOException();
            data = doc.toString().getBytes(StandardCharsets.UTF_8);
            if (data.length>MAX) throw new IOException();
        }
        Intent pick = new Intent(data==null ? Intent.ACTION_OPEN_DOCUMENT : Intent.ACTION_CREATE_DOCUMENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.setType("application/json");
        if (data!=null) pick.putExtra(Intent.EXTRA_TITLE, "Fold Desk-"+System.currentTimeMillis()+".json");
        owner.startActivityForResult(pick,PICK);
        request=id;
        pending=data;
    }

    interface Reply { void send(int id, JSONObject result, String error); }

    void finish(MainActivity owner, Uri uri, Reply callback) {
        if (!picking()) return;
        int id=request;
        byte[] data=pending;
        request=0;
        pending=null;
        owner.phoneImage.execute(()->{
            try {
                JSONObject result=new JSONObject().put("cancelled",uri==null);
                if (uri!=null) {
                    if (!"content".equals(uri.getScheme())) throw new IOException();
                    ContentResolver resolver=owner.getContentResolver();
                    if (data!=null) {
                        try (OutputStream out=resolver.openOutputStream(uri,"wt")) {
                            if (out==null) throw new IOException();
                            out.write(data);
                        }
                    } else {
                        try (InputStream in=resolver.openInputStream(uri)) {
                            if (in==null) throw new IOException();
                            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                            byte[] buf=new byte[4096];
                            int n;
                            while ((n=in.read(buf))!=-1) {
                                if (n==0 || bytes.size()+n>MAX) throw new IOException();
                                bytes.write(buf,0,n);
                            }
                            String text=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes.toByteArray())).toString();
                            if (!text.trim().startsWith("{")) throw new IOException();
                            result.put("data",text);
                        }
                    }
                }
                callback.send(id,result,null);
            } catch (Exception e) {
                callback.send(id,null,data==null?"无法导入，请选择 Fold Desk 布局文件":"文件未保存，请重试");
            }
        });
    }
}

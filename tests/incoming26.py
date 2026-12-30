"""Run production IncomingFile against a private, in-memory MediaStore on the JVM."""
from pathlib import Path
import subprocess
import sys
import tempfile

root=Path(__file__).resolve().parents[1]
jdk=Path(sys.argv[1]).resolve()/'bin'
jar=Path(sys.argv[2]).resolve()
source=root/'android-live/src/cn/folddesk/live/IncomingFile.java'
assert source.is_file() and jar.is_file()
files={
    'android.net.Uri':'public final class Uri {}',
    'android.os.Build':'public final class Build { public static class VERSION {public static int SDK_INT=35;} }',
    'android.provider.MediaStore':"""
public class MediaStore {
    public static class MediaColumns {
        public static final String DISPLAY_NAME="name",MIME_TYPE="type",RELATIVE_PATH="path",IS_PENDING="pending";
    }
    public static class Downloads {public static final android.net.Uri EXTERNAL_CONTENT_URI=new android.net.Uri();}
}""",
    'android.content.ContentValues':'public final class ContentValues extends java.util.HashMap<String,Object> {}',
    'android.content.Context':"""
public class Context {
    private final ContentResolver store=new ContentResolver();
    public ContentResolver getContentResolver(){return store;}
}""",
    'android.content.ContentResolver':"""
import java.io.OutputStream;
import android.net.Uri;
public class ContentResolver {
    public int removed,published;
    public long bytes;
    public boolean pending,fail;
    public Uri insert(Uri u,ContentValues meta){
        assert !pending && meta.get("pending").equals(1) && meta.get("path").equals("Download/Fold Desk");
        bytes=0;pending=true;
        return new Uri();
    }
    public OutputStream openOutputStream(Uri u,String mode){
        assert pending && mode.equals("w");
        return new OutputStream(){
            public void write(int b){bytes++;}
            public void write(byte[] b,int start,int len){bytes+=len;}
        };
    }
    public int update(Uri u,ContentValues v,String where,String[] args){
        assert pending && v.get("pending").equals(0);
        if(fail)return 0;
        pending=false;published++;return 1;
    }
    public int delete(Uri u,String where,String[] args){
        assert pending;
        pending=false;removed++;return 1;
    }
}""",
    'cn.folddesk.live.IncomingCheck':"""
import android.content.*;
import java.util.*;
import java.io.*;
import java.security.MessageDigest;
import org.json.JSONObject;
public class IncomingCheck {
    static final int CAP=536870912;
    static final Context c=new Context();
    static final ContentResolver files=c.getContentResolver();
    static final IncomingFile inbox=new IncomingFile(c);
    static JSONObject msg(String op)throws Exception {
        return new JSONObject().put("id","0123456789abcdef0123456789abcdef").put("op",op);
    }
    static void transfer(int n,String mode)throws Exception {
        JSONObject start=msg("start").put("name",mode.equals("name")?"../bad":"第 2 段，测试.bin").put("size",n);
        inbox.handle(start,()->true);
        assert files.pending;
        MessageDigest d=MessageDigest.getInstance("SHA-256");
        byte[] block=new byte[4608];
        for(int at=0;at<n;) {
            int len=Math.min(n-at,block.length);
            block[0]=(byte)(at/4608);
            byte[] part=Arrays.copyOf(block,len);
            d.update(part);
            JSONObject data=msg("part").put("at",mode.equals("order")?at+1:at)
                 .put("data",Base64.getEncoder().encodeToString(part));
            int next=inbox.handle(data,()->true).getInt("at");
            assert next==at+len;
            at=next;
        }
        StringBuilder sha=new StringBuilder();
        for(byte b:d.digest())sha.append(String.format(Locale.ROOT,"%02x",b&255));
        JSONObject end=msg("end").put("size",n).put("sha",mode.equals("sha")?"bad":sha.toString());
        files.fail=mode.equals("storage");
        int[] calls={0};
        inbox.handle(end,()->++calls[0]==1 || !mode.equals("background"));
        assert files.bytes==n && !files.pending;
    }
    public static void main(String[] args)throws Exception {
        for(String mode:new String[]{"name","size","order","sha","storage","background"}){
            try {transfer(mode.equals("size")?CAP+1:5,mode);throw new AssertionError(mode);}
            catch(IOException expected){assert !files.pending && files.published==0;}
        }
        for(int n:new int[]{0,1,36865,CAP})transfer(n,"ok");
        assert files.published==4 && files.removed==4;
        System.out.println("PASS JVM MediaStore double, 512 MiB, empty and Unicode names, size, order, digest, publish error and foreground loss, cleaned partial rows");
    }
}"""}
with tempfile.TemporaryDirectory() as td:
    directory=Path(td)
    sources=[]
    for name,text in files.items():
        p=directory/(name.replace('.','/')+'.java')
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_text('package '+name.rsplit('.',1)[0]+';\n'+text,encoding='utf-8')
        sources.append(str(p))
    subprocess.run([jdk/'javac.exe','--release','8','-encoding','UTF-8','-cp',jar,'-d',directory,source,*sources],
                   cwd=directory,check=True)
    subprocess.run([jdk/'java.exe','-Xmx96m','-ea','-cp',str(jar)+';'+str(directory),'cn.folddesk.live.IncomingCheck'],
                   cwd=directory,check=True)

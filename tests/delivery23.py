"""Run the shipped Java delivery gate with a deterministic fake Android notification service."""
import pathlib,subprocess,tempfile,sys
java=pathlib.Path(sys.argv[1])/'bin'
src=pathlib.Path(__file__).resolve().parent.parent/'android-live/src/cn/folddesk/live'
stubs={
 'Context.java':'package android.content; public class Context {}',
 'JSONObject.java':"""package org.json;
import java.util.*;
public class JSONObject {
    private final Map<String,String> fields=new HashMap<>();
    public JSONObject put(String k,String v){fields.put(k,v);return this;}
    public JSONObject put(String k,boolean v){return put(k,Boolean.toString(v));}
    public boolean optBoolean(String k){return "true".equals(fields.get(k));}
    public String optString(String k,String v){return fields.getOrDefault(k,v);}
}
""",
 'Delivery23.java':"""package cn.folddesk.live;
import android.content.Context;
import org.json.JSONObject;
import java.util.concurrent.*;
class NoticeStore {
    static boolean on=true,delivered=false;
    static boolean remembered(Context c){return on;}
    static int filter(Context c){return 16;}
    static boolean isDuplicate(Context c,String epoch,String id){return delivered;}
    static void postingResult(boolean ok){}
    static void receivedVia(String s){}
    static void recordDelivered(Context c,String epoch,JSONObject item){delivered=true;}
}
class NoticeTransport {
    static boolean selected(int mask,String event){return mask==16 && "ask".equals(event);}
    static String sanitizeSingleLine(String s,int max){return s;}
}
class NoticeChannels {
    static int posts;
    static boolean accept;
    static class PostResult {
        boolean posted;
        static PostResult ok(){PostResult r=new PostResult(); r.posted=true; return r;}
        static PostResult blocked(String why){return new PostResult();}
    }
    static PostResult postTaskNotice(Context ctx,JSONObject row) throws Exception {
        if (!row.optBoolean("systemNotice") || !row.optString("title","").equals("Codex · 测试标题") ||
                !row.optString("body","").startsWith("#CAFE0123 · ")) throw new AssertionError();
        ++posts; Thread.sleep(25); return accept?PostResult.ok():PostResult.blocked("failed");
    }
}
public class Delivery23 {
    static boolean offer(String event,boolean status) throws Exception {
        JSONObject i=new JSONObject().put("id","ntc_000000000000000000000000").put("event",event)
            .put("source","Codex").put("sessionCode","CAFE0123").put("sessionTitle","测试标题")
            .put("body","not for status delivery").put("systemNotice",true);
        return NoticeDelivery.post(new Context(),"0000000000000000",i,status,"fixture").posted;
    }
    public static void main(String[] args)throws Exception{
        NoticeStore.on=false;
        if(offer("ask",true)) throw new AssertionError();
        NoticeStore.on=true;
        if(offer("done",true) || NoticeChannels.posts!=0 || offer("ask",true) || NoticeStore.delivered)throw new AssertionError();
        NoticeChannels.accept=true;
        ExecutorService pool=Executors.newFixedThreadPool(2);
        try {
            Future<Boolean> a=pool.submit(()->offer("ask",false)),b=pool.submit(()->offer("ask",true));
            if(!a.get() || !b.get() || !NoticeStore.delivered || NoticeChannels.posts!=2)throw new AssertionError();
        } finally { pool.shutdownNow(); }
        System.out.println("PASS disabled, event filter, no ACK on failure, retry, concurrent direct and standby, one successful post");
    }
}
"""}
with tempfile.TemporaryDirectory() as td:
    folder=pathlib.Path(td)
    for filename,content in stubs.items():(folder/filename).write_text(content,encoding='utf8')
    subprocess.run([java/'javac.exe','--release','8','-encoding','UTF-8','-d',folder,src/'NoticeLabel.java',
                    src/'NoticeDelivery.java',*[folder/k for k in stubs]],check=True)
    subprocess.run([java/'java.exe','-cp',folder,'cn.folddesk.live.Delivery23'],check=True)

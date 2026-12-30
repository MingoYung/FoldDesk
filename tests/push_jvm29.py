"""Run the production SystemPush class in an offline JVM with synthetic Android state."""
from pathlib import Path
import subprocess
import sys
import tempfile

src = Path(__file__).resolve().parents[1]/'android-live/src/cn/folddesk/live'
jdk = Path(sys.argv[1]).resolve()/'bin'
jar = Path(sys.argv[2]).resolve()
stubs = {
'Context.java': """package android.content;
public class Context {
    public static final int MODE_PRIVATE=0;
    final java.util.Map<String,SharedPreferences> all=new java.util.HashMap<>();
    public Context getApplicationContext(){return this;}
    public SharedPreferences getSharedPreferences(String key,int mode){return all.computeIfAbsent(key,k->new SharedPreferences());}
}""",
'SharedPreferences.java': """package android.content;
import java.util.concurrent.ConcurrentHashMap;
public class SharedPreferences {
    final ConcurrentHashMap<String,Boolean> store=new ConcurrentHashMap<>();
    final ConcurrentHashMap<String,String> strings=new ConcurrentHashMap<>();
    public String getString(String k,String d){return strings.getOrDefault(k,d);}
    public SharedPreferences putString(String k,String v){strings.put(k,v);return this;}
    public SharedPreferences clear(){strings.clear();store.clear();return this;}
    public boolean commit(){return true;}
    public boolean getBoolean(String k,boolean d){return store.getOrDefault(k,d);}
    public SharedPreferences edit(){return this;}
    public SharedPreferences putBoolean(String k,boolean v){store.put(k,v);return this;}
    public SharedPreferences remove(String k){store.remove(k);return this;}
    public void apply(){}
}""",
'Base64.java': """package android.util;
public class Base64 {
    public static final int NO_WRAP=2;
    public static byte[] decode(String s,int flags){return java.util.Base64.getDecoder().decode(s);}
    public static String encodeToString(byte[] b,int flags){return java.util.Base64.getEncoder().encodeToString(b);}
}""",
'SystemClock.java': """package android.os;
public class SystemClock {
    public static long ms=100000;
    public static long elapsedRealtime(){return ms;}
}""",
'PushTest.java': """package cn.folddesk.live;
import android.content.Context;
import org.json.JSONObject;
import java.util.concurrent.*;

class NoticeStore {
    static boolean wanted=true;
    static boolean remembered(Context c){return wanted;}
    static void routeChange(Context c){}
}
class NoticeChannels {
    boolean canPostTasks=true;
    static final NoticeChannels instance=new NoticeChannels();
    static NoticeChannels checkPermissions(Context c){return instance;}
}

class HmsAndroid implements SystemPush.Provider {
    static volatile int requested,deleted;
    static volatile boolean fail=false;
    static CountDownLatch gate=new CountDownLatch(1);
    public String id(){return "100000000";}
    public String acquire(Context app)throws Exception{
        requested++;
        if(!gate.await(4,TimeUnit.SECONDS))throw new AssertionError();
        if(fail)throw new IllegalStateException();
        return "fixture-token-"+requested;
    }
    public void revoke(Context app)throws Exception{deleted++;}
}

public class PushTest {
    static Context app=new Context();
    static String pair="fixture-pair-key";
    static String sent;
    static JSONObject status()throws Exception{
        JSONObject data=new JSONObject();
        SystemPush.snapshot(app,data);
        if(data.toString().contains("fixture-token"))throw new AssertionError();
        return data;
    }
    static JSONObject poll(boolean permission)throws Exception{
        sent=SystemPush.bind(app,"{\\"other\\":1}",permission,"fixture-pin",pair);
        JSONObject request=new JSONObject(sent);
        assert request.getInt("other")==1;
        return request;
    }
    interface Goal {boolean ready()throws Exception;}
    static void waitFor(Goal g)throws Exception{
        for(int i=0;i<400;i++){if(g.ready())return; Thread.sleep(5);}
        throw new AssertionError("timed out");
    }
    static void cold()throws Exception{
        synchronized(SystemPush.class){
            for(String name:new String[]{"peer","token","rejected","state","obtained","expires","refreshAfter","working","dirty"}){
                java.lang.reflect.Field f=SystemPush.class.getDeclaredField(name);
                f.setAccessible(true);
                if(f.getType()==String.class)f.set(null,"");
                else if(f.getType()==long.class)f.setLong(null,0);
                else f.setBoolean(null,false);
            }
        }
    }
    static void lease()throws Exception{
        android.content.SharedPreferences sealed=app.getSharedPreferences("vendor-device-v1",0);
        assert !sealed.getString("ciphertext","").isEmpty();
        assert !sealed.getString("ciphertext","").contains("fixture");
        assert app.getSharedPreferences("device",0).getString("ciphertext","").isEmpty();
        String p=PushCache.scope("fixture-pin",pair);
        JSONObject raw=new ProfileStore(app,"vendor-device-v1").get();
        assert !raw.toString().contains(pair) && raw.getString("peer").equals(p);
        assert PushCache.read(app,"100000000",p,raw.getLong("at")+PushCache.MAX_AGE-1)!=null;
        HmsAndroid.gate=new CountDownLatch(1);
        cold();
        assert poll(true).getJSONObject("androidPush").getString("token").equals("fixture-token-4");
        waitFor(()->HmsAndroid.requested==5);
        String old=sent;
        SystemPush.received(app,"fixture-token-new");
        SystemPush.response(app,new JSONObject().put("pushState","invalid_token"),old);
        assert poll(true).getJSONObject("androidPush").getString("token").equals("fixture-token-new");
        SystemPush.response(app,new JSONObject().put("pushState","invalid_token"),sent);
        assert sealed.getString("ciphertext","").isEmpty();
        SystemPush.received(app,"fixture-token-new");
        assert "pending".equals(poll(true).getJSONObject("androidPush").getString("state"));
        SystemPush.received(app,"fixture-token-fresh");
        assert poll(true).getJSONObject("androidPush").getString("token").equals("fixture-token-fresh");
        pair="different-pair";
        assert "pending".equals(poll(true).getJSONObject("androidPush").getString("state"));
        assert sealed.getString("ciphertext","").isEmpty();
        long now=System.currentTimeMillis();
        for(String mode:new String[]{"time","future","corrupt","app","pair"}){
            PushCache.write(app,"100000000",p,"fixture-token-safe",now);
            if(mode.equals("corrupt"))sealed.putString("ciphertext","bad").commit();
            assert PushCache.read(app,mode.equals("app")?"100000001":"100000000",
                mode.equals("pair")?"other":p,mode.equals("time")?now+PushCache.MAX_AGE:
                mode.equals("future")?now-1:now)==null;
            assert sealed.getString("ciphertext","").isEmpty();
        }
        SystemPush.received(app,"fixture-token-live");
        poll(true);
        assert !poll(false).getBoolean("androidPush");
        assert sealed.getString("ciphertext","").isEmpty();
        HmsAndroid.gate.countDown();
        System.out.println("PASS encrypted store with test AES key, cold read, pending, expiry, corruption, stale reply, invalid token, pair and permission");
    }
    static void run()throws Exception {
        assert status().getBoolean("pushAvailable") && !status().getBoolean("pushOn");
        assert !poll(true).getBoolean("androidPush") && HmsAndroid.requested==0;
        NoticeChannels.instance.canPostTasks=false;
        try{ SystemPush.configure(app,true); throw new AssertionError(); }
        catch(IllegalStateException expected){}
        NoticeChannels.instance.canPostTasks=true;
        SystemPush.configure(app,true);
        waitFor(()->HmsAndroid.requested==1);
        for(int i=0;i<150;i++)assert "pending".equals(poll(true).getJSONObject("androidPush").getString("state"));
        SystemPush.configure(app,false);
        HmsAndroid.gate.countDown();
        waitFor(()->HmsAndroid.deleted==1);
        SystemPush.received(app,"fixture-token-late");
        assert !poll(true).getBoolean("androidPush");
        assert HmsAndroid.requested==1;
        SystemPush.configure(app,true);
        waitFor(()->"registering".equals(status().getString("pushState")));
        JSONObject msg=poll(true).getJSONObject("androidPush");
        assert msg.getString("token").equals("fixture-token-2") && msg.getString("app").equals("100000000");
        SystemPush.response(app,new JSONObject(),sent);
        assert "not_configured".equals(status().getString("pushState"));
        SystemPush.response(app,new JSONObject().put("pushState","ready"),sent);
        assert "ready".equals(status().getString("pushState"));
        assert new JSONObject(sent).getInt("pushReport")==1;
        JSONObject report=new JSONObject().put("ttl",120).put("age",9).put("result","accepted")
                .put("code","80000000").put("text","PRIVATE-FIXTURE");
        JSONObject ack=new JSONObject().put("pushState","ready").put("pushReport",report);
        SystemPush.response(app,ack,sent);
        assert "accepted".equals(status().getString("pushResult")) && status().getLong("pushAge")==9;
        assert "80000000".equals(status().getString("pushCode")) && !status().toString().contains("PRIVATE");
        android.os.SystemClock.ms+=121000;
        assert "expired".equals(status().getString("pushState")) && !status().has("pushResult");
        report.put("code","PRIVATE-FIXTURE").put("result","unavailable");
        SystemPush.response(app,ack,sent);
        assert "unavailable".equals(status().getString("pushResult")) && !status().has("pushCode");
        SystemPush.response(app,new JSONObject().put("pushState","unavailable"),sent);
        assert !status().has("pushResult");
        SystemPush.received(app,msg.getString("token"));
        assert "registering".equals(status().getString("pushState"));
        poll(true);
        SystemPush.response(app,new JSONObject().put("pushState","ready"),sent);
        assert "ready".equals(status().getString("pushState"));
        assert !poll(false).getBoolean("androidPush");
        SystemPush.received(app,"fixture-token-updated");
        assert poll(true).getJSONObject("androidPush").getString("token").equals("fixture-token-updated");
        SystemPush.configure(app,false);
        waitFor(()->HmsAndroid.deleted==2);
        HmsAndroid.fail=true;
        SystemPush.configure(app,true);
        waitFor(()->"unavailable".equals(status().getString("pushState")));
        for(int i=0;i<200;i++)SystemPush.foreground(app);
        assert HmsAndroid.requested==3;
        HmsAndroid.fail=false;
        android.os.SystemClock.ms+=120001;
        SystemPush.foreground(app);
        waitFor(()->"registering".equals(status().getString("pushState")));
        assert HmsAndroid.requested==4;
        poll(true);
        lease();
        SystemPush.configure(app,false);
        waitFor(()->HmsAndroid.deleted==3);
        assert !poll(true).getBoolean("androidPush");
        System.out.println("PASS opt-in, permission, token rotation, 350 polls/launches, late callbacks, SDK error and bounded retry");
    }
    public static void main(String[] args){
        try{run();}catch(Throwable t){t.printStackTrace();System.exit(1);}
        System.exit(0);
    }
}"""
}
with tempfile.TemporaryDirectory() as base:
    temp = Path(base)
    for name, text in stubs.items():
        (temp/name).write_text(text, encoding='utf-8')
    # Exercise the actual AES-GCM, AAD and preference format. Substitute only AndroidKeyStore's key source.
    store = (src/'ProfileStore.java').read_text('utf-8')
    store = '\n'.join(line for line in store.splitlines() if not line.startswith('import android.security.'))
    store = store[:store.index('    private SecretKey key()')] + """
    private static SecretKey ephemeral;
    private SecretKey key() throws Exception {
        if(ephemeral==null)ephemeral=KeyGenerator.getInstance("AES").generateKey();
        return ephemeral;
    }
""" + store[store.index('    JSONObject get()'):]
    (temp/'ProfileStore.java').write_text(store,encoding='utf-8')
    subprocess.run([jdk/'javac.exe','-encoding','UTF-8','--release','8','-cp',jar,'-d',temp,
                    src/'SystemPush.java',src/'PushCache.java',*temp.glob('*.java')], check=True)
    subprocess.run([jdk/'java.exe','-ea','-cp',str(temp)+';'+str(jar),
                    'cn.folddesk.live.PushTest'],check=True,timeout=15)

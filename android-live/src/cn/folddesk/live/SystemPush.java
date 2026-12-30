package cn.folddesk.live;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.SystemClock;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** The standard APK contains no vendor SDK. Optional code can return only
 * a device registration, never a remote-control instruction or a pairing credential. */
final class SystemPush {
    interface Provider {
        String id();
        String acquire(Context app) throws Exception;
        void revoke(Context app) throws Exception;
    }
    private static final Provider provider=load();
    private static final ExecutorService worker=Executors.newSingleThreadExecutor();
    private static String token="", state="off";
    private static String peer="", rejected="";
    private static long refreshAfter, obtained, expires;
    // Only short-lived, paired diagnostics. Never cache the acknowledgement as delivery.
    private static String pushResult="", pushCode="";
    private static long resultAt, boundUntil;
    private static void clearReport(){
        pushResult=pushCode="";
        boundUntil=resultAt=0;
    }
    private static boolean dirty;
    private static boolean working;
    private static int generation;

    private static Provider load(){
        try{
            return (Provider)Class.forName("cn.folddesk.live.HmsAndroid").getDeclaredConstructor().newInstance();
        }catch(ReflectiveOperationException | LinkageError | RuntimeException absent){return null;}
    }
    private static SharedPreferences prefs(Context c){
        return c.getApplicationContext().getSharedPreferences("vendor-opt-in",Context.MODE_PRIVATE);
    }
    private static boolean enabled(Context c){
        return provider!=null && prefs(c).getBoolean("enabled",false);
    }
    private static boolean valid(String s){return s!=null && s.matches("[!-~]{8,2048}");}

    static synchronized void snapshot(Context c,JSONObject out)throws Exception{
        if(provider!=null)out.put("pushAvailable",true).put("pushOn",enabled(c))
                .put("pushState",enabled(c)?state:"off");
        if(enabled(c)){
            long now=SystemClock.elapsedRealtime();
            if(boundUntil!=0 && now>=boundUntil && "ready".equals(state))out.put("pushState","expired");
            if(boundUntil>now && !pushResult.isEmpty() && now>=resultAt && now-resultAt<86400000L){
                out.put("pushResult",pushResult).put("pushAge", (now-resultAt)/1000L);
                if(!pushCode.isEmpty())out.put("pushCode",pushCode);
            }
        }
    }

    static synchronized void configure(Context c,boolean on){
        if(provider==null){if(!on)PushCache.clear(c);return;}
        Context app=c.getApplicationContext();
        if(on && (!NoticeStore.remembered(app) || !NoticeChannels.checkPermissions(app).canPostTasks))
            throw new IllegalStateException("请先开启任务通知并允许显示");
        boolean prior=enabled(app);
        if(prior==on){if(!on)PushCache.clear(c);return;}
        forget(app);
        rejected="";
        prefs(app).edit().putBoolean("enabled",on).putBoolean("deletePending",!on).apply();
        state=on?"requesting":"off";
        if(on)ensure(app);
        else scheduleDelete(app);
        NoticeStore.routeChange(app);
    }

    private static void forget(Context c){
        generation++;
        clearReport();
        token=""; peer=""; refreshAfter=obtained=expires=0;
        working=false; dirty=false;
        PushCache.clear(c);
    }
    static synchronized void permissionLost(Context c){
        if(enabled(c)){
            forget(c);
            state="unavailable";
        }
    }

    private static synchronized void scheduleDelete(Context app){
        if(provider==null || working || enabled(app) || !prefs(app).getBoolean("deletePending",false))return;
        int turn=generation;
        working=true;
        worker.execute(()->{
            try{
                synchronized(SystemPush.class){if(turn!=generation || enabled(app))return;}
                provider.revoke(app);
                synchronized(SystemPush.class){
                    if(turn==generation)prefs(app).edit().remove("deletePending").apply();
                }
            }catch(Exception | LinkageError ignored){ /* Retry after the next launch. */ }
            finally{ synchronized(SystemPush.class){if(turn==generation)working=false;} }
        });
    }
    static void foreground(Context c){
        if(provider==null)return;
        Context app=c.getApplicationContext();
        if(enabled(app) && !NoticeChannels.checkPermissions(app).canPostTasks)permissionLost(app);
        else if(enabled(app))ensure(app);
        else scheduleDelete(app);
    }

    private static synchronized void ensure(Context app){
        long now=SystemClock.elapsedRealtime();
        if(working || !enabled(app) || now<refreshAfter || !NoticeStore.remembered(app)
                || !NoticeChannels.checkPermissions(app).canPostTasks)return;
        int turn=generation;
        working=true;
        if(token.isEmpty())state="requesting";
        worker.execute(()->{
            String next=null;
            try{next=provider.acquire(app);}catch(Exception | LinkageError ignored){}
            synchronized(SystemPush.class){
                if(turn!=generation)return;
                working=false;
                if(valid(next) && !next.equals(rejected))received(app,next);
                else{
                    if(token.isEmpty())state="unavailable";
                    refreshAfter=SystemClock.elapsedRealtime()+120000;
                }
            }
        });
    }
    static synchronized void received(Context c,String value){
        if(!enabled(c) || !NoticeStore.remembered(c) || !valid(value) || value.equals(rejected)
                || !NoticeChannels.checkPermissions(c).canPostTasks)return;
        rejected="";
        obtained=System.currentTimeMillis();
        expires=SystemClock.elapsedRealtime()+PushCache.MAX_AGE;
        dirty=true;
        refreshAfter=SystemClock.elapsedRealtime()+12L*3600000;
        if(!token.equals(value))clearReport();
        if(!token.equals(value) || "unavailable".equals(state)){
            state="registering";
            token=value;
            NoticeStore.routeChange(c);
        }
    }
    // Runs in the notification worker. A cache hit does not postpone the next HMS refresh.
    static synchronized String bind(Context c,String original,boolean permission,String pin,String pair)throws Exception{
        if(provider==null)return original;
        JSONObject request=new JSONObject(original);
        if(!permission || !enabled(c) || !NoticeStore.remembered(c)){
            if(!permission && enabled(c))permissionLost(c);
            return request.put("androidPush",false).toString();
        }
        String scope=PushCache.scope(pin,pair);
        long now=System.currentTimeMillis(), elapsed=SystemClock.elapsedRealtime();
        if(!peer.isEmpty() && !peer.equals(scope)){
            forget(c);
            rejected="";
        }
        if(peer.isEmpty()){
            peer=scope;
            if(token.isEmpty()){
                JSONObject data=PushCache.read(c,provider.id(),peer,now);
                if(data!=null && !rejected.equals(data.getString("token"))){
                    token=data.getString("token");
                    obtained=data.getLong("at");
                    expires=elapsed+PushCache.MAX_AGE-(now-obtained);
                    state="registering";
                }
            }
        }
        if(!token.isEmpty() && (now<obtained || now-obtained>=PushCache.MAX_AGE || elapsed>=expires)){
            clearReport();
            token=""; dirty=false; refreshAfter=0;
            PushCache.clear(c);
        }
        ensure(c.getApplicationContext());
        if(!valid(token))return request.put("androidPush",new JSONObject().put("state","pending")).toString();
        if(dirty){
            PushCache.write(c,provider.id(),peer,token,obtained);
            dirty=false;
        }
        return request.put("pushReport",1).put("androidPush",new JSONObject().put("app",provider.id()).put("token",token)).toString();
    }
    static synchronized void response(Context c,JSONObject reply,String sent)throws Exception{
        if(!enabled(c) || token.isEmpty())return;
        JSONObject original=new JSONObject(sent);
        JSONObject request=original.optJSONObject("androidPush");
        if(request==null || !token.equals(request.optString("token")))return;
        clearReport();
        JSONObject report=reply.optJSONObject("pushReport");
        if(report!=null && original.optInt("pushReport")==1){
            long now=SystemClock.elapsedRealtime();
            long ttl=report.optLong("ttl",-1), age=report.optLong("age",-1);
            if(ttl>=0 && ttl<=86400)boundUntil=now+ttl*1000L;
            String name=report.optString("result","");
            if(age>=0 && age<86400 && ("accepted".equals(name) || "declined".equals(name) || "unavailable".equals(name))) {
                pushResult=name;
                resultAt=now-age*1000L;
                String code=report.optString("code","");
                if(code.matches("[0-9]{8}"))pushCode=code;
            }
        }
        switch(reply.optString("pushState","")){
            case "ready": case "accepted": state="ready";break;
            case "declined": case "unavailable": state="unavailable"; break;
            case "invalid_token":
                rejected=token;
                forget(c);
                state="unavailable";
                ensure(c.getApplicationContext());
                break;
            case "unbound": state="mismatch";break;
            default: state="not_configured";
        }
    }
    private SystemPush(){}
}

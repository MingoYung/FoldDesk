package cn.folddesk.live;

import android.content.Context;
import android.provider.Settings;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Short-lived, application-private standby record, separate from pairing.
 * Only the paused peer, proof and lifetime are saved. No commands or media. */
final class StandbyReturnStore implements ResumeTicket.Cache {
    private final Context app;
    private final ProfileStore cache;
    private final ExecutorService edits=Executors.newSingleThreadExecutor();

    StandbyReturnStore(Context context) {
        app=context.getApplicationContext();
        cache=new ProfileStore(app,"standby-return-v1");
    }
    private int boot() {
        return Settings.Global.getInt(app.getContentResolver(),Settings.Global.BOOT_COUNT,-1);
    }
    public ResumeTicket.Entry read() {
        try {
            JSONObject data=cache.get();
            if(data.length()==0)return null;
            int count=boot();
            if(count>=0 && count==data.getInt("boot"))
                return new ResumeTicket.Entry(data.getString("peer"),data.getString("proof"),
                        data.getLong("start"),data.getLong("end"));
        } catch(Exception ignored) { /* Discard unreadable state without altering pairing. */ }
        remove();
        return null;
    }
    public void save(ResumeTicket.Entry e) {
        edits.execute(()->{
            try {
                int count=boot();
                if(count>=0){
                    cache.save(new JSONObject().put("boot",count).put("start",e.start).put("end",e.end)
                            .put("peer",e.peer).put("proof",e.ticket));
                    return;
                }
            } catch(Exception ignored) { /* Memory-only recovery remains available. */ }
            erase();
        });
    }
    private void erase(){
        try {cache.forget();} catch(Exception ignored) {}
    }
    public void remove(){edits.execute(this::erase);}
}

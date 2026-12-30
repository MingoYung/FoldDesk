package cn.folddesk.live;

import android.content.Context;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import android.util.Base64;
import org.json.JSONObject;

/** A distinct AES-GCM purpose. The pairing token itself never enters this record. */
final class PushCache {
    static final long MAX_AGE=24L*3600000;
    private static final String PURPOSE="vendor-device-v1";

    static String scope(String pin,String pair) throws Exception {
        if(pin.isEmpty() || pair.isEmpty())throw new IllegalArgumentException("missing peer");
        MessageDigest digest=MessageDigest.getInstance("SHA-256");
        digest.update(pin.getBytes(StandardCharsets.UTF_8));
        digest.update((byte)0);
        return Base64.encodeToString(digest.digest(pair.getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);
    }
    static void clear(Context c) {
        try{new ProfileStore(c,PURPOSE).forget();}
        catch(Exception ignored){ /* A missing cache never blocks a poll. */ }
    }
    static JSONObject read(Context c,String app,String peer,long now) {
        try{
            JSONObject data=new ProfileStore(c,PURPOSE).get();
            if(data.length()==0)return null;
            long at=data.getLong("at");
            if(at>0 && now>=at && now-at<MAX_AGE && app.equals(data.getString("app"))
                    && peer.equals(data.getString("peer")) && data.getString("token").matches("[!-~]{8,2048}"))
                return data;
        }catch(Exception ignored){}
        clear(c);
        return null;
    }
    static void write(Context c,String app,String peer,String token,long at) {
        try{
            new ProfileStore(c,PURPOSE).save(new JSONObject().put("app",app).put("peer",peer)
                    .put("token",token).put("at",at));
        }catch(Exception ignored){clear(c);}
    }
    private PushCache(){}
}

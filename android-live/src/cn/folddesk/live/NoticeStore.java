package cn.folddesk.live;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashSet;

/**
 * Tracks honest live runtime status and per-pairing deduplication/history for Harness notices.
 * Runtime service status is strictly in-process and defaults to "stopped", so after a system kill
 * or force-stop Fold Desk never falsely claims notifications are still being received.
 */
final class NoticeStore {
    private static final String PREFS = "folddesk_notice";
    private static final int MAX_DEDUP = 128;
    private static final int MAX_RECENT = 15;

    static final String STATE_STOPPED = "stopped";
    static final String STATE_STARTING = "starting";
    static final String STATE_CONNECTED = "connected";
    static final String STATE_RECONNECTING = "reconnecting";
    static final String STATE_PERMISSION_NEEDED = "permission_needed";
    static final String STATE_VPN_BLOCKED = "vpn_blocked";
    static final String STATE_REVOKED = "revoked";
    static final String STATE_UNPAIRED = "unpaired";
    static final String STATE_ERROR = "error";

    private static final Object LOCK = new Object();
    private static volatile boolean running = false;
    private static volatile String state = STATE_STOPPED;
    private static volatile String detail = "开启后，手机能直连电脑时就可以接收提醒。";
    private static volatile String lastError = "";
    private static volatile int receivedCount = 0;
    private static volatile long lastNoticeAtMs = 0L;
    private static volatile long lastPollOkAtMs = 0L;
    private static long checkedAt, nudgedAt;
    static final String AWAY_SINCE="lastBackgroundStart", AWAY_RESULT="lastBackgroundResult";
    private static long backgroundTick, maxGap;
    private static int polls;
    private static final NoticeRecovery interval=new NoticeRecovery();
    private static boolean limitedNetwork, sawVpn, sawStop;
    private static void tick(long now) {
        if(backgroundTick==0)return;
        maxGap=Math.max(maxGap,now-backgroundTick);
        backgroundTick=now;
    }
    static void observeTick(){
        synchronized(LOCK){tick(android.os.SystemClock.elapsedRealtime());}
    }
    static void observedBlock(){
        synchronized(LOCK){if(backgroundTick!=0)limitedNetwork=true;}
    }
    static boolean inBackground(){
        synchronized(LOCK){return backgroundTick!=0;}
    }
    static void enterBackground(Context ctx){
        synchronized(LOCK){
            if(!remembered(ctx) || backgroundTick!=0)return;
            backgroundTick=android.os.SystemClock.elapsedRealtime();
            interval.begin(backgroundTick);
            polls=0;maxGap=0;limitedNetwork=false;sawStop=!running;sawVpn=STATE_VPN_BLOCKED.equals(state);
            prefs(ctx).edit().putLong(AWAY_SINCE,System.currentTimeMillis()).apply();
        }
    }
    static void leaveBackground(Context ctx){
        synchronized(LOCK){
            SharedPreferences p=prefs(ctx);
            long start=p.getLong(AWAY_SINCE,0);
            if(start<=0)return;
            long now=android.os.SystemClock.elapsedRealtime();
            tick(now);
            String reason=NoticeRecovery.summary(System.currentTimeMillis()-start,backgroundTick==0,
                    sawStop||!running,limitedNetwork,sawVpn,maxGap,polls);
            String extra=interval.end(now);
            if(!reason.isEmpty() && !sawStop && !limitedNetwork && !sawVpn && maxGap<=55000L && polls>0)
                reason+=extra;
            backgroundTick=0;
            SharedPreferences.Editor edit=p.edit().remove(AWAY_SINCE);
            if(remembered(ctx) && !reason.isEmpty())edit.putString(AWAY_RESULT,reason);
            edit.apply();
        }
    }
    private static volatile String lastVia="";
    static void receivedVia(String via){lastVia=via;}
    private static volatile boolean postFailed;
    static void postingResult(boolean ok) { postFailed=!ok; }
    private static boolean stalled(long now) {
        return running && checkedAt!=0 && now-checkedAt>55000;
    }
    static void checkReceiver(Context ctx,boolean restored) {
        boolean wake;
        synchronized(LOCK) {
            long now=android.os.SystemClock.elapsedRealtime();
            wake=running && (restored || (stalled(now) && now-nudgedAt>55000));
            if(wake)nudgedAt=now;
        }
        if(wake) routeChange(ctx);
    }

    private NoticeStore() {}

    static void remember(Context ctx,boolean wanted) {
        if(!wanted)SystemPush.configure(ctx,false);
        synchronized(LOCK) {
            SharedPreferences.Editor edit=prefs(ctx).edit().putBoolean("resumeAfterOpen",wanted);
            if(!wanted){backgroundTick=0;edit.remove(AWAY_SINCE).remove(AWAY_RESULT);}
            edit.apply();
        }
    }
    static boolean remembered(Context ctx) {
        return prefs(ctx).getBoolean("resumeAfterOpen",false);
    }

    static boolean isRunning() {
        return running;
    }

    static void updateRuntime(boolean isRunning, String nextState, String nextDetail, String error) {
        synchronized (LOCK) {
            if(isRunning && !running) {
                checkedAt=android.os.SystemClock.elapsedRealtime();
                nudgedAt=0;
            }
            if(backgroundTick!=0) {
                if (!isRunning)sawStop=true;
                if(STATE_VPN_BLOCKED.equals(nextState))sawVpn=true;
            }
            running = isRunning;
            state = nextState == null ? STATE_STOPPED : nextState;
            detail = nextDetail == null ? "" : nextDetail;
            lastError = error == null ? "" : error;
        }
    }

    static void markPollOk() {
        synchronized (LOCK) {
            if(backgroundTick!=0){
                polls++;
                long now=android.os.SystemClock.elapsedRealtime();
                tick(now);
                interval.poll(now);
            }
            lastPollOkAtMs = System.currentTimeMillis();
            checkedAt=android.os.SystemClock.elapsedRealtime();
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static final String FILTER_KEY = "noticeEvents.v1";
    static final String AWAY_KEY="noticeStatusAway.v1";
    static void routeChange(Context ctx){prefs(ctx).edit().putLong("routeChange",android.os.SystemClock.elapsedRealtime()).apply();}
    static void setAway(Context ctx, boolean value){prefs(ctx).edit().putBoolean(AWAY_KEY,value).apply();}
    static boolean away(Context ctx){return prefs(ctx).getBoolean(AWAY_KEY,false);}
    static int filter(Context ctx) {
        int mask=prefs(ctx).getInt(FILTER_KEY, NoticeTransport.COMPLETION_ONLY);
        return prefs(ctx).getBoolean("noticeEvents.v2",false)?mask:mask|16;
    }

    static void saveFilter(Context ctx, JSONArray events) throws Exception {
        if (events.length() < 1 || events.length() > 5) throw new IllegalArgumentException();
        java.util.List<String> values = new java.util.ArrayList<>();
        for (int i=0; i<events.length(); i++) values.add(events.getString(i));
        prefs(ctx).edit().putInt(FILTER_KEY, NoticeTransport.selection(values)).putBoolean("noticeEvents.v2",true).apply();
    }

    static void observePreferences(Context ctx, SharedPreferences.OnSharedPreferenceChangeListener receiver, boolean on) {
        if (on) prefs(ctx).registerOnSharedPreferenceChangeListener(receiver);
        else prefs(ctx).unregisterOnSharedPreferenceChangeListener(receiver);
    }

    static JSONArray history(Context ctx) {
        synchronized (LOCK) { return parseArray(prefs(ctx).getString("recent","[]")); }
    }

    static void syncEpoch(Context ctx, String epoch) {
        if (epoch == null || epoch.isEmpty()) return;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(ctx);
            String current = sp.getString("epoch", "");
            if (!epoch.equals(current)) {
                sp.edit()
                    .putString("epoch", epoch)
                    .remove("dedup")
                    .remove("recent")
                    .commit();
                receivedCount = 0;
                lastNoticeAtMs = 0L;
            }
        }
    }

    static boolean isDuplicate(Context ctx, String epoch, String noticeId) {
        if (noticeId == null || noticeId.isEmpty()) return false;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(ctx);
            if (epoch != null && !epoch.isEmpty() && !epoch.equals(sp.getString("epoch", ""))) {
                return false;
            }
            JSONArray arr = parseArray(sp.getString("dedup", "[]"));
            for (int i = 0; i < arr.length(); i++) {
                if (noticeId.equals(arr.optString(i))) return true;
            }
            return false;
        }
    }

    static void recordDelivered(Context ctx, String epoch, JSONObject notice) {
        String id = notice.optString("id", "");
        if (id.isEmpty()) return;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(ctx);
            String savedEpoch = sp.getString("epoch", "");
            boolean sameEpoch = epoch != null && !epoch.isEmpty() && epoch.equals(savedEpoch);

            LinkedHashSet<String> dedup = new LinkedHashSet<>();
            if (sameEpoch) {
                JSONArray prev = parseArray(sp.getString("dedup", "[]"));
                for (int i = 0; i < prev.length(); i++) {
                    String item = prev.optString(i, "");
                    if (!item.isEmpty()) dedup.add(item);
                }
            }
            dedup.add(id);
            while (dedup.size() > MAX_DEDUP) {
                String first = dedup.iterator().next();
                dedup.remove(first);
            }
            JSONArray nextDedup = new JSONArray();
            for (String item : dedup) nextDedup.put(item);

            JSONArray recent = sameEpoch ? parseArray(sp.getString("recent", "[]")) : new JSONArray();
            JSONArray nextRecent = new JSONArray();
            JSONObject summary = new JSONObject();
            try {
                summary.put("id", id);
                String code=notice.optString("sessionCode","");
                if(NoticeLabel.valid(notice.optString("source",""),code))summary.put("sessionCode",code);
                summary.put("event", NoticeTransport.sanitizeSingleLine(notice.optString("event", "progress"), 16));
                summary.put("title", NoticeTransport.sanitizeSingleLine(notice.optString("title", ""), 120));
                summary.put("body", NoticeTransport.sanitizeBody(notice.optString("body", ""), 300, 5));
                summary.put("taskId", NoticeTransport.sanitizeSingleLine(notice.optString("taskId", ""), 64));
                summary.put("stage", NoticeTransport.sanitizeSingleLine(notice.optString("stage", ""), 80));
                summary.put("source", NoticeTransport.sanitizeSingleLine(notice.optString("source", ""), 48));
                if (notice.has("progress") && !notice.isNull("progress")) {
                    int p = notice.optInt("progress", -1);
                    if (p >= 0 && p <= 100) summary.put("progress", p);
                }
                summary.put("receivedAtMs", System.currentTimeMillis());
            } catch (Exception ignored) {}
            nextRecent.put(summary);
            for (int i = 0; i < recent.length() && nextRecent.length() < MAX_RECENT; i++) {
                JSONObject old = recent.optJSONObject(i);
                if (old != null && !id.equals(old.optString("id"))) {
                    nextRecent.put(old);
                }
            }

            sp.edit()
                .putString("epoch", epoch == null ? "" : epoch)
                .putString("dedup", nextDedup.toString())
                .putString("recent", nextRecent.toString())
                .commit();

            receivedCount++;
            if(backgroundTick!=0)interval.delivered();
            lastNoticeAtMs = System.currentTimeMillis();
        }
    }

    static void clearHistory(Context ctx) {
        synchronized (LOCK) {
            prefs(ctx).edit().remove("recent").commit();
        }
    }

    static void clearAllForUnpair(Context ctx, String nextState, String nextDetail) {
        SystemPush.configure(ctx,false);
        synchronized (LOCK) {
            prefs(ctx).edit().clear().commit();
            running = false;
            state = nextState == null ? STATE_UNPAIRED : nextState;
            detail = nextDetail == null ? "" : nextDetail;
            lastError = "";
            receivedCount = 0;
            lastNoticeAtMs = 0L;
            lastPollOkAtMs = 0L;
            checkedAt=nudgedAt=backgroundTick=0;
            lastVia="";
            postFailed=false;
        }
    }

    static JSONObject snapshot(Context ctx, boolean paired, NoticeChannels.PermissionSnapshot perm) throws Exception {
        synchronized (LOCK) {
            SharedPreferences sp = prefs(ctx);
            JSONArray recent = paired ? parseArray(sp.getString("recent", "[]")) : new JSONArray();
            String effectiveState = state;
            String effectiveDetail = detail;
            if (!paired && !running) {
                effectiveState = STATE_UNPAIRED;
                effectiveDetail = "请先配对电脑，再手动开启任务进度通知接收。";
            } else if (!running && STATE_CONNECTED.equals(effectiveState)) {
                effectiveState = STATE_STOPPED;
                effectiveDetail = "通知接收服务当前未运行（可能已手动停止或被系统终止）。";
            }
            JSONObject out = new JSONObject();
            out.put("away",away(ctx));
            out.put("events", new JSONArray(NoticeTransport.names(filter(ctx))));
            out.put("running", running);
            out.put("wanted",remembered(ctx));
            out.put("decided",sp.contains("resumeAfterOpen"));
            out.put("stalled",stalled(android.os.SystemClock.elapsedRealtime()));
            out.put("postFailed",postFailed);
            out.put("state", effectiveState);
            out.put("detail", effectiveDetail);
            out.put("lastError", lastError);
            out.put("paired", paired);
            out.put("permissionGranted", perm.runtimeGranted);
            out.put("systemNotificationsEnabled", perm.systemEnabled);
            out.put("channelEnabled", perm.channelEnabled);
            out.put("canPostTasks", perm.canPostTasks);
            out.put("blockReason", perm.blockReason());
            out.put("sdkInt", android.os.Build.VERSION.SDK_INT);
            out.put("receivedCount", receivedCount);
            out.put("lastNoticeAtMs", lastNoticeAtMs);
            out.put("lastPollOkAtMs", lastPollOkAtMs);
            out.put("lastVia",lastVia);
            out.put("backgroundCheck",paired?sp.getString(AWAY_RESULT,""):"");
            out.put("recent", recent);
            return out;
        }
    }

    private static JSONArray parseArray(String raw) {
        if (raw == null || raw.isEmpty()) return new JSONArray();
        try {
            return new JSONArray(raw);
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }
}

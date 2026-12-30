package cn.folddesk.live;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.JSONObject;

/**
 * Self-contained bridge helper for wiring Harness task progress notifications into
 * LiveBridge & MainActivity with minimal hook lines and zero interference with
 * remote-desktop, keyboard, orientation, or media code.
 */
final class NoticeBridge {
    static final int REQ_POST_NOTIFICATIONS = 93;

    interface Reply {
        void send(int id, JSONObject data, String error);
    }

    private final MainActivity activity;
    private final ProfileStore store;
    private final Reply reply;
    private int pendingEnableId = 0;
    private boolean blocked;
    private long nextStart, nextRefresh;

    NoticeBridge(MainActivity activity, ProfileStore store, Reply reply) {
        this.activity = activity;
        this.store = store;
        this.reply = reply;
    }

    static boolean handles(String op) {
        return "noticeStatus".equals(op) || "noticeTest".equals(op)
                || "noticePrefs".equals(op) || "noticeSettings".equals(op) || "noticeReturn".equals(op)
                || "noticeEnable".equals(op)
                || "noticeDisable".equals(op)
                || "noticeClear".equals(op);
    }

    static void stopForUnpair(Context ctx) {
        if (ctx == null) return;
        Context app = ctx.getApplicationContext();
        try {
            app.stopService(new android.content.Intent(app, NoticeService.class));
        } catch (RuntimeException ignored) {}
        NoticeStore.clearAllForUnpair(app, NoticeStore.STATE_UNPAIRED, "已解除电脑配对，通知接收已停止且历史已清空。");
    }

    void handleOnUiThread(int id, String op, String args) {
        try {
            if ("noticeReturn".equals(op)) {
                boolean reopen=activity.active() && activity.returnToNotices;
                if(reopen)activity.returnToNotices=false;
                reply.send(id,new JSONObject().put("reopen",reopen),null);
                return;
            }
            if ("noticeSettings".equals(op)) {
                if(!activity.active() || !isPaired()) {reply.send(id,null,"请先配对电脑");return;}
                String target=new JSONObject(args).optString("target");
                if(!openSettings(target)) {reply.send(id,null,"未能打开设置，请到系统设置中搜索 Fold Desk");return;}
                activity.returnToNotices=true;
                reply.send(id,new JSONObject(),null);
                return;
            }
            if ("noticePrefs".equals(op)) {
                if (!activity.active() || !isPaired()) {
                    reply.send(id,null,"请先打开 Fold Desk 并配对电脑");
                    return;
                }
                JSONObject preferences=new JSONObject(args);
                if(preferences.opt("push") instanceof Boolean)
                    SystemPush.configure(activity,preferences.getBoolean("push"));
                NoticeStore.saveFilter(activity,preferences.getJSONArray("events"));
                if(preferences.opt("away") instanceof Boolean)
                    NoticeStore.setAway(activity,preferences.getBoolean("away"));
                reply.send(id,buildSnapshot(),null);
                return;
            }
            if ("noticeTest".equals(op)) {
                if(!activity.active() || !isPaired() || !NoticeStore.isRunning()){
                    reply.send(id,null,"请先开启任务通知");return;
                }
                new Thread(()->{
                    boolean ok=false;
                    try{
                        JSONObject test=new JSONObject().put("id","local-test").put("event","done")
                                .put("title","Fold Desk 通知测试").put("body","手机通知可用。这条测试由手机本地发出。");
                        ok=NoticeChannels.postTaskNotice(activity,test).posted;
                    }catch(Exception ignored){}
                    final boolean posted=ok;
                    NoticeStore.postingResult(ok);
                    activity.runOnUiThread(()->reply.send(id,new JSONObject(),posted?null:"系统未确认显示，请检查手机通知设置"));
                },"FoldDesk-test-notification").start();
                return;
            }
            if ("noticeStatus".equals(op)) {
                if(activity.active() && pendingEnableId==0 && NoticeStore.remembered(activity) && isPaired()){
                    boolean canPost=NoticeChannels.checkPermissions(activity).canPostTasks;
                    boolean restored=blocked && canPost;
                    blocked=!canPost;
                    if(canPost) {
                        long now=android.os.SystemClock.elapsedRealtime();
                        // Only an explicit in-app tap can restart a healthy long poll.
                        boolean refresh=now>=nextRefresh && args!=null && !args.isEmpty()
                                && Boolean.TRUE.equals(new JSONObject(args).opt("refresh"));
                        if(refresh)nextRefresh=now+5000L;
                        if(!NoticeStore.isRunning() && (restored || refresh || now>=nextStart)){
                            startReceiverAndReply(id);
                            return;
                        }
                        if(refresh && NoticeStore.isRunning()){
                            activity.startForegroundService(NoticeService.startIntent(activity)
                                    .setAction(NoticeService.ACTION_RETRY));
                        }else NoticeStore.checkReceiver(activity,restored);
                    }
                }
                reply.send(id, buildSnapshot(), null);
                return;
            }
            if ("noticeClear".equals(op)) {
                NoticeStore.clearHistory(activity);
                reply.send(id, buildSnapshot(), null);
                return;
            }
            if ("noticeDisable".equals(op)) {
                NoticeStore.remember(activity,false);
                pendingEnableId = 0;
                try {
                    activity.stopService(new android.content.Intent(activity, NoticeService.class));
                } catch (RuntimeException ignored) {}
                NoticeStore.updateRuntime(false, NoticeStore.STATE_STOPPED,
                        "已手动关闭任务通知接收，当前不会在后台接收通知。", "");
                reply.send(id, buildSnapshot(), null);
                return;
            }
            if ("noticeEnable".equals(op)) {
                if (!activity.active()) {
                    reply.send(id, null, "请在前台打开 Fold Desk 后再手动开启任务通知");
                    return;
                }
                if (!isPaired()) {
                    reply.send(id, null, "请先配对电脑，再开启任务通知接收");
                    return;
                }
                NoticeChannels.ensureChannels(activity);
                NoticeStore.remember(activity,true);
                if (Build.VERSION.SDK_INT >= 33
                        && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
                    if (pendingEnableId != 0) {
                        reply.send(id, null, "正在等待系统通知权限确认");
                        return;
                    }
                    pendingEnableId = id;
                    activity.requestPermissions(
                            new String[]{Manifest.permission.POST_NOTIFICATIONS},
                            REQ_POST_NOTIFICATIONS);
                    return;
                }
                startReceiverAndReply(id);
            }
        } catch (Exception err) {
            reply.send(id, null, "无法更新任务通知状态");
        }
    }

    void onPermissionResult(boolean granted) {
        int id = pendingEnableId;
        pendingEnableId = 0;
        if (id == 0) return;
        if (!granted) {
            NoticeStore.updateRuntime(false, NoticeStore.STATE_PERMISSION_NEEDED,
                    "未授予系统通知权限，任务通知接收保持关闭。可在系统应用通知设置中允许后再开启。",
                    "permission_denied");
            try {
                reply.send(id, buildSnapshot(), null);
            } catch (Exception err) {
                reply.send(id, null, "未授予系统通知权限");
            }
            return;
        }
        // onRequestPermissionsResult runs just before onResume(); defer to the main looper
        // so MainActivity is back in RESUMED foreground state before calling startForegroundService().
        android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
        main.post(() -> {
            if (activity.isFinishing() || activity.isDestroyed()) return;
            if (activity.active()) {
                startReceiverAndReply(id);
            } else {
                main.postDelayed(() -> {
                    if (!activity.isFinishing() && !activity.isDestroyed()) {
                        startReceiverAndReply(id);
                    }
                }, 120L);
            }
        });
    }

    boolean awaitingPermissionDialog() {
        return pendingEnableId != 0;
    }

    private void startReceiverAndReply(int id) {
        try {
            nextStart=android.os.SystemClock.elapsedRealtime()+30000L;
            if(NoticeStore.isRunning()){reply.send(id,buildSnapshot(),null);return;}
            NoticeChannels.PermissionSnapshot perm = NoticeChannels.checkPermissions(activity);
            if (!perm.canPostTasks) {
                blocked=true;
                NoticeStore.updateRuntime(false, NoticeStore.STATE_PERMISSION_NEEDED,
                        "系统通知总开关或任务通知渠道已关闭，请在 Android 系统应用设置中开启通知后再打开。",
                        perm.blockReason());
                reply.send(id, buildSnapshot(), null);
                return;
            }
            if (!activity.active()) {
                reply.send(id, null, "请回到 Fold Desk 前台界面后再开启任务通知");
                return;
            }
            if(!NoticeStore.remembered(activity)){reply.send(id,buildSnapshot(),null);return;}
            activity.startForegroundService(NoticeService.startIntent(activity));
            NoticeStore.updateRuntime(true, NoticeStore.STATE_STARTING,
                    "正在启动任务通知前台接收服务…", "");
            reply.send(id, buildSnapshot(), null);
        } catch (Exception err) {
            NoticeStore.updateRuntime(false, NoticeStore.STATE_ERROR,
                    "系统限制导致无法启动前台通知服务，请回到应用重试。", "start_fgs_failed");
            reply.send(id, null, "无法启动任务通知接收服务");
        }
    }

    private boolean isPaired() {
        try {
            return store.get().has("token");
        } catch (Exception ignored) {
            return false;
        }
    }

    private boolean openSettings(String target) {
        String pkg=activity.getPackageName();
        android.net.Uri uri=android.net.Uri.fromParts("package",pkg,null);
        android.content.Intent app=new android.content.Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,uri);
        android.content.Intent page;
        switch(target) {
            case "notifications":
                page=new android.content.Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,pkg);
                break;
            case "channel":
                page=new android.content.Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,pkg)
                        .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID,NoticeChannels.CHANNEL_TASKS);
                break;
            case "data":
                page=new android.content.Intent(android.provider.Settings.ACTION_IGNORE_BACKGROUND_DATA_RESTRICTIONS_SETTINGS,uri);
                break;
            case "power":
                page=new android.content.Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                break;
            case "app": page=app;break;
            default:return false;
        }
        try{activity.startActivity(page);return true;}
        catch(RuntimeException ignored){
            try{activity.startActivity(app);return true;}catch(RuntimeException unavailable){return false;}
        }
    }
    private JSONObject buildSnapshot() throws Exception {
        JSONObject result=NoticeStore.snapshot(activity, isPaired(), NoticeChannels.checkPermissions(activity));
        SystemPush.snapshot(activity,result);
        try{
            android.os.PowerManager power=activity.getSystemService(android.os.PowerManager.class);
            android.net.ConnectivityManager net=activity.getSystemService(android.net.ConnectivityManager.class);
            result.put("optimized",!power.isIgnoringBatteryOptimizations(activity.getPackageName()));
            result.put("metered",net.isActiveNetworkMetered());
            result.put("limited",net.getRestrictBackgroundStatus()==android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED);
        }catch(RuntimeException ignored){}
        try{
            if(Build.VERSION.SDK_INT>=28)
                result.put("restricted",activity.getSystemService(android.app.ActivityManager.class).isBackgroundRestricted());
            android.app.NotificationChannel channel=activity.getSystemService(android.app.NotificationManager.class)
                    .getNotificationChannel(NoticeChannels.CHANNEL_TASKS);
            if(channel!=null)result.put("quiet",channel.getImportance()<android.app.NotificationManager.IMPORTANCE_DEFAULT
                    || (channel.getSound()==null && !channel.shouldVibrate()));
        }catch(RuntimeException ignored){}
        result.put("huawei","HUAWEI".equalsIgnoreCase(Build.MANUFACTURER) || "HUAWEI".equalsIgnoreCase(Build.BRAND));
        if(result.optBoolean("paired"))result.put("discovery",ComputerProfile.useDiscovery(store.get()));
        return result;
    }
}

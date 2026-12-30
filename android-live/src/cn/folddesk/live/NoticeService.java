package cn.folddesk.live;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.IBinder;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * User-initiated Android foreground service (type: remoteMessaging on Android 14+)
 * that receives plain-text Harness task progress notices over Fold Desk's existing
 * pinned-certificate, Bearer-authenticated direct channel.
 *
 * Design guarantees:
 * - Only a user-enabled receiver may resume after process reclamation. No boot receiver.
 * - Visible ongoing notification with 1-tap "停止接收" action.
 * - Independent from remote desktop, WebRTC, input, screen capture, and microphone.
 * - Never fakes delivery: only sends /notice/ack after Android OS accepts & holds the notification.
 * - Handles Android 14/15 onTimeout() cleanly and stops honestly on revocation/unpair/timeout.
 */
public final class NoticeService extends Service {
    static final String ACTION_START = "cn.folddesk.live.action.NOTICE_START";
    static final String ACTION_RETRY = "cn.folddesk.live.action.NOTICE_RETRY";
    static final String ACTION_STOP = "cn.folddesk.live.action.NOTICE_STOP";
    private static final String APP_VERSION = "0.6.33";

    private final AtomicBoolean stopping = new AtomicBoolean(false);
    private final Object wakeLock = new Object();
    private volatile NoticeTransport.CancelHandle activeCancel;
    private volatile Thread worker;
    private final android.os.Handler monitor=new android.os.Handler(android.os.Looper.getMainLooper());
    private final NoticeRecovery recovery=new NoticeRecovery();
    private final DirectRoutes noticeRoute=new DirectRoutes();
    private volatile long requestStart;
    private volatile boolean negotiating,waitingForReply;
    private boolean overdue(long now) {
        return NoticeRecovery.renew(now,requestStart,negotiating,waitingForReply,NoticeStore.inBackground());
    }
    // App switches and recoveries are handled by the service itself, with no
    // activity, WebView, running desktop session or extra connection required.
    private final Runnable backgroundCheck=()->{
        if(stopping.get() || !NoticeStore.remembered(this) || !NoticeStore.inBackground())return;
        if(worker==null || !worker.isAlive())ensureWorkerStarted();
        else wakeWorker(overdue(android.os.SystemClock.elapsedRealtime()));
    };
    private final Runnable checkProgress=new Runnable(){
        @Override public void run(){
            if(stopping.get() || !NoticeStore.remembered(NoticeService.this))return;
            NoticeStore.observeTick();
            Thread current=worker;
            NoticeTransport.CancelHandle call=activeCancel;
            if(current==null || !current.isAlive()){
                ensureWorkerStarted();
            }else if(call!=null && !call.isCancelled() && overdue(android.os.SystemClock.elapsedRealtime())){
                DiscoveryClient signal=remote;
                if(call==activeCancel && !stopping.get()){
                    NoticeStore.updateRuntime(true,NoticeStore.STATE_RECONNECTING,
                            "通知请求超时，正在后台重连。","poll_timeout");
                    updateOngoingText("通知连接超时 · 正在后台恢复");
                    call.cancel();
                    if(signal!=null)new Thread(()->{

                        if(signal!=null && signal==remote && call==activeCancel)signal.close();
                    },"FoldDesk-notice-timeout").start();
                }
            }
            monitor.postDelayed(this,8000L);
        }
    };

    static void resumeIfEnabled(Context ctx) {
        if (!NoticeStore.remembered(ctx) || NoticeStore.isRunning()) return;
        try {
            if (!NoticeChannels.checkPermissions(ctx).canPostTasks || !new ProfileStore(ctx).get().has("token")) return;
            ctx.startForegroundService(startIntent(ctx));
            NoticeStore.updateRuntime(true,NoticeStore.STATE_STARTING,"正在恢复任务通知接收…","");
        } catch(Exception err) {
            NoticeStore.updateRuntime(false,NoticeStore.STATE_ERROR,"系统未能启动任务通知接收，请重试。","start_fgs_failed");
        }
    }
    // Wake a stalled receiver when Android permits traffic again, even if
    // the user stays in another app. No polling alarm, wake lock or boot start.
    private boolean signalsRegistered;
    private final android.content.BroadcastReceiver powerChange=new android.content.BroadcastReceiver(){
        @Override public void onReceive(Context context, Intent intent){
            if(stopping.get() || !NoticeStore.remembered(context))return;
            NoticeStore.observeTick();
            long elapsed=android.os.SystemClock.elapsedRealtime();
            boolean stuck=overdue(elapsed);
            if(worker==null || !worker.isAlive())ensureWorkerStarted();
            else wakeWorker(stuck);
        }
    };
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback routeWatch;
    private ConnectivityManager.NetworkCallback vpnWatch;
    private ProfileStore profileStore;
    private String lastServiceStatus = "";
    // Keep a strong reference. A switch to another app wakes the independent receiver.
    private final android.content.SharedPreferences.OnSharedPreferenceChangeListener onPrefs =
            (prefs,key) -> {
                if (NoticeStore.FILTER_KEY.equals(key)||NoticeStore.AWAY_KEY.equals(key)||"routeChange".equals(key)) {
                    wakeWorker(true);
                } else if (NoticeStore.AWAY_SINCE.equals(key)){
                    monitor.removeCallbacks(backgroundCheck);
                    if(NoticeStore.inBackground())monitor.postDelayed(backgroundCheck,1500L);
                }
            };

    static Intent startIntent(Context ctx) {
        Intent i = new Intent(ctx, NoticeService.class);
        i.setAction(ACTION_START);
        return i;
    }

    static Intent stopIntent(Context ctx) {
        Intent i = new Intent(ctx, NoticeService.class);
        i.setAction(ACTION_STOP);
        return i;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        profileStore = new ProfileStore(this);
        connectivity = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        NoticeChannels.ensureChannels(this);
        NoticeStore.observePreferences(this,onPrefs,true);
        android.content.IntentFilter filter=new android.content.IntentFilter(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        filter.addAction(android.os.PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED);
        filter.addAction(android.os.PowerManager.ACTION_POWER_SAVE_MODE_CHANGED);
        filter.addAction(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED);
        try {
            if(Build.VERSION.SDK_INT>=33)registerReceiver(powerChange,filter,Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(powerChange,filter);
            signalsRegistered=true;
        }catch(RuntimeException ignored){}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            NoticeStore.remember(this,false);
            shutdownNow(NoticeStore.STATE_STOPPED, "已手动停止任务通知接收。", "");
            return START_NOT_STICKY;
        }

        // Satisfy startForegroundService contract immediately before any early exit.
        enterForeground("正在启动任务通知接收…");

        boolean retry=ACTION_RETRY.equals(action);
        if ((!ACTION_START.equals(action) && !retry) || !NoticeStore.remembered(this)) {
            shutdownNow(NoticeStore.STATE_STOPPED,"任务通知已关闭。","");
            return START_NOT_STICKY;
        }
        NoticeChannels.PermissionSnapshot perm = NoticeChannels.checkPermissions(this);
        if (!perm.canPostTasks) {
            SystemPush.permissionLost(this);
            shutdownNow(NoticeStore.STATE_PERMISSION_NEEDED,
                    "未授予 Android 系统通知权限，未启动后台通知接收。", perm.blockReason());
            return START_NOT_STICKY;
        }

        try {
            JSONObject profile = profileStore.get();
            if (!profile.has("token")) {
                shutdownNow(NoticeStore.STATE_UNPAIRED, "尚未配对电脑，无法开启任务通知接收。", "");
                return START_NOT_STICKY;
            }
        } catch (Exception err) {
            shutdownNow(NoticeStore.STATE_ERROR, "无法读取已配对电脑信息，请重新打开应用核对。", "");
            return START_NOT_STICKY;
        }

        stopping.set(false);
        NoticeStore.updateRuntime(true, NoticeStore.STATE_STARTING,
                "正在连接已配对电脑的任务通知通道…", "");
        registerNetworkWatches();
        // A manual refresh can interrupt the long poll, never an in-progress
        // notification post or its acknowledgement.
        if(retry)wakeWorker(waitingForReply);
        ensureWorkerStarted();
        monitor.removeCallbacks(checkProgress);
        monitor.postDelayed(checkProgress,8000L);
        return START_STICKY;
    }

    @Override
    public void onTimeout(int startId) {
        shutdownNow(NoticeStore.STATE_STOPPED,
                "系统已按前台服务时长限制停止通知接收，请重新打开 Fold Desk 手动开启。", "fgs_timeout");
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        shutdownNow(NoticeStore.STATE_STOPPED,
                "系统已按前台服务时长限制停止通知接收，请重新打开 Fold Desk 手动开启。", "fgs_timeout");
    }

    private void enterForeground(String statusText) {
        Notification notif = NoticeChannels.buildServiceNotification(this, statusText);
        lastServiceStatus = statusText;
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NoticeChannels.SERVICE_NOTIF_ID, notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING);
        } else {
            startForeground(NoticeChannels.SERVICE_NOTIF_ID, notif);
        }
    }

    private void updateOngoingText(String statusText) {
        if (stopping.get() || statusText == null || statusText.equals(lastServiceStatus)) return;
        lastServiceStatus = statusText;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && nm.areNotificationsEnabled()) {
            try {
                nm.notify(NoticeChannels.SERVICE_NOTIF_ID, NoticeChannels.buildServiceNotification(this, statusText));
            } catch (RuntimeException ignored) {}
        }
    }

    private synchronized void registerNetworkWatches() {
        if (connectivity == null || routeWatch != null) return;
        routeWatch = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { wakeWorker(true); }
            @Override public void onLost(Network n) { wakeWorker(true); }
            private Network blockedRoute, validated;
            @Override public void onBlockedStatusChanged(Network n,boolean blocked) {
                // The initial 'not blocked' callback is not a network switch.
                if(blocked){
                    blockedRoute=n;
                    NoticeStore.observedBlock();
                    wakeWorker(true);
                }else if(n.equals(blockedRoute)){
                    blockedRoute=null;
                    wakeWorker(true);
                }
            }
            @Override public void onCapabilitiesChanged(Network n, NetworkCapabilities c) {
                if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    wakeWorker(true);
                    return;
                }
                boolean ready=c!=null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                if(ready && !n.equals(validated)){
                    validated=n;
                    // A default route can be announced before DHCP/DNS works.
                    // Wake backoff once when usable, without cancelling a valid long poll.
                    if(requestStart==0)wakeWorker(false);
                }else if(!ready && n.equals(validated))validated=null;
            }
        };
        vpnWatch = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network n) { wakeWorker(true); }
            @Override public void onLost(Network n) { wakeWorker(false); }
        };
        try {
            connectivity.registerDefaultNetworkCallback(routeWatch);
            connectivity.registerNetworkCallback(new NetworkRequest.Builder()
                    .removeCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .addTransportType(NetworkCapabilities.TRANSPORT_VPN).build(), vpnWatch);
        } catch (RuntimeException ignored) {}
    }

    private synchronized void unregisterNetworkWatches() {
        if (connectivity == null) return;
        if (routeWatch != null) {
            try { connectivity.unregisterNetworkCallback(routeWatch); } catch (RuntimeException ignored) {}
            routeWatch = null;
        }
        if (vpnWatch != null) {
            try { connectivity.unregisterNetworkCallback(vpnWatch); } catch (RuntimeException ignored) {}
            vpnWatch = null;
        }
    }

    private void wakeWorker(boolean cancelInFlight) {
        if (cancelInFlight) {
            NoticeTransport.CancelHandle c = activeCancel;
            if (c != null) c.cancel();
        }
        synchronized (wakeLock) {
            wakeLock.notifyAll();
        }
    }

    private synchronized void ensureWorkerStarted() {
        if (worker != null && worker.isAlive()) {
            wakeWorker(false);
            return;
        }
        worker = new Thread(this::pollLoop, "folddesk-notice-worker");
        worker.setDaemon(true);
        worker.start();
    }

    private Network requireDirectNetwork() throws IOException {
        if (connectivity == null) throw new IOException("系统网络服务不可用");
        Network net = connectivity.getActiveNetwork();
        NetworkCapabilities cap = net == null ? null : connectivity.getNetworkCapabilities(net);
        if (cap == null || !cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                || cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
            throw new VpnOrOfflineException(cap != null && cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN));
        }
        for (Network available : connectivity.getAllNetworks()) {
            NetworkCapabilities c = connectivity.getNetworkCapabilities(available);
            if (c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                throw new VpnOrOfflineException(true);
            }
        }
        return net;
    }

    private static final class VpnOrOfflineException extends IOException {
        final boolean isVpn;
        VpnOrOfflineException(boolean isVpn) {
            super(isVpn ? "检测到应用可见的 VPN，已暂停通知接收" : "等待手机 Wi-Fi 或直连网络恢复");
            this.isVpn = isVpn;
        }
    }

    private boolean isCellular(Network net) {
        NetworkCapabilities caps = connectivity == null ? null : connectivity.getNetworkCapabilities(net);
        return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
    }

    // Worker-owned, deliberately unrelated to the activity, decoder or media session.
    private volatile DiscoveryClient remote;
    private Network route;
    private String remotePin;
    private long nextDirect;
    private void closeStatus() {
        if(remote!=null)remote.close();
        remote=null;route=null;remotePin=null;nextDirect=0;
    }
    private void pollLoop() {
        try { receiveLoop(); }
        catch (RuntimeException unexpected) {
            if (!stopping.get()) NoticeStore.updateRuntime(true,NoticeStore.STATE_RECONNECTING,
                    "任务接收中断，正在后台恢复。","worker_stopped");
        }
        finally {
            closeStatus();
            // checkProgress restarts a failed worker only after this thread exits.
        }
    }
    private void receiveLoop() {
        long backoffMs = 2000L;
        boolean handshake = true;
        while (!stopping.get()) {
            NoticeTransport.CancelHandle cancel = new NoticeTransport.CancelHandle();
            negotiating=false;
            requestStart=android.os.SystemClock.elapsedRealtime();
            waitingForReply=true;
            activeCancel = cancel;
            try {
                JSONObject profile = profileStore.get();
                if (!profile.has("token") || !profile.has("fingerprint")) {
                    NoticeStore.clearAllForUnpair(this, NoticeStore.STATE_UNPAIRED, "未配对电脑，通知接收已停止。");
                    stopSelfSafely();
                    return;
                }
                String token = profile.getString("token");
                String pin = profile.getString("fingerprint");
                Network net = requireDirectNetwork();
                boolean cellular = isCellular(net);
                NoticeChannels.PermissionSnapshot perm = NoticeChannels.checkPermissions(this);
                final int filter = NoticeStore.filter(this);
                String baseBody = NoticeTransport.pullJsonPayload(handshake ? 0 : 20, 16, perm.canPostTasks, APP_VERSION, filter);
                String pullBody = SystemPush.bind(this,baseBody,perm.canPostTasks,pin,token);

                final String[] usedEndpoint = new String[1];
                boolean allowed = NoticeStore.away(this) && ComputerProfile.useDiscovery(profile);
                long now=android.os.SystemClock.elapsedRealtime();
                if(remote!=null && (!allowed || !net.equals(route) || !pin.equals(remotePin) || now>=nextDirect))
                    closeStatus();
                boolean onlyHome=cellular && profile.optString("wan").isEmpty() && profile.optString("manual").isEmpty()
                        && PinnedHttps.isPrivateLanEndpoint(profile.optString("endpoint"));
                String rawReply=null;
                if(onlyHome && !allowed){
                    updateOngoingText("当前网络无法直连电脑 · 等待家中 Wi-Fi 或开启外网状态提醒");
                    NoticeStore.updateRuntime(true,NoticeStore.STATE_RECONNECTING,"当前手机网络没有可直连的电脑地址。请开启外网状态提醒和外网直连，或连接家中 Wi-Fi。","");
                    sleepInterruptible(15000L,true);
                    continue;
                }
                if(!allowed)recovery.reset();
                if(remote==null && !(allowed && (onlyHome || recovery.preferSignal(net,pin,now)))){
                    List<String> choices=ComputerProfile.ordered(profile,cellular,null);
                    String preferred=noticeRoute.recent(net,pin,choices,now);
                    if(!profile.optString("manual").isEmpty() && !profile.optString("manual").equals(preferred))
                        preferred=null;
                    try{
                        RouteRace.Guard direct=()->{
                            if(stopping.get() || cancel.isCancelled() || !net.equals(requireDirectNetwork()))
                                throw new IOException("网络已变更");
                        };
                        if(preferred==null && choices.size()>1){
                            preferred=DirectRoutes.select(choices,url->net.openConnection(url,Proxy.NO_PROXY),pin,direct);
                        }
                        rawReply = ComputerProfile.reachable(profile, cellular, preferred, address -> {
                            direct.check();
                            requestStart=android.os.SystemClock.elapsedRealtime();
                            String resp;
                            try {
                                resp=NoticeTransport.post(url -> net.openConnection(url,Proxy.NO_PROXY),
                                        address,pin,NoticeTransport.PATH_PULL,pullBody,token,26000,cancel);
                            }catch(NoticeTransport.LegacyFilter old){
                                // A pre-0.6.19 host rejects the new filter before consuming anything.
                                if((filter&16)==0 || (filter&15)==0 || !net.equals(requireDirectNetwork()) ||
                                        cancel.isCancelled())throw old;
                                String oldBody=NoticeTransport.pullJsonPayload(20,16,perm.canPostTasks,APP_VERSION,filter&15);
                                resp=NoticeTransport.post(url -> net.openConnection(url,Proxy.NO_PROXY),
                                        address,pin,NoticeTransport.PATH_PULL,oldBody,token,26000,cancel);
                            }
                            usedEndpoint[0]=address;
                            return resp;
                        });
                        direct.check();
                        noticeRoute.success(net,pin,usedEndpoint[0],android.os.SystemClock.elapsedRealtime());
                        recovery.reset();
                    }catch(PinnedHttps.Unreachable | java.net.SocketException missing) {
                        if(preferred!=null)noticeRoute.failed(net,pin,preferred);
                        if(!allowed || cancel.isCancelled())throw missing;
                    }
                }
                DiscoveryClient.Guard guard=()->{
                    if(stopping.get() || cancel.isCancelled() || !NoticeStore.away(this)
                            || !NoticeStore.remembered(this) || !net.equals(requireDirectNetwork()))
                        throw new IOException("外网状态提醒已暂停");
                };
                boolean viaSignal=rawReply==null;
                if(viaSignal){
                    guard.check();
                    if(!allowed)throw new IOException("外网状态提醒已关闭");
                    requestStart=android.os.SystemClock.elapsedRealtime();
                    if(remote==null){
                        negotiating=true;
                        remote=DiscoveryClient.notices(token,pin);
                        remotePin=pin;route=net;
                        nextDirect=onlyHome?Long.MAX_VALUE:now+300000L;
                    }
                    JSONObject response=remote.exchange(net,"poll",new JSONObject(pullBody),guard);
                    negotiating=false;
                    recovery.usedSignal(net,pin,android.os.SystemClock.elapsedRealtime());
                    JSONArray batch=response.getJSONArray("notices");
                    if(batch.length()>8)throw new IOException();
                    rawReply=response.toString();
                }
                waitingForReply=false;
                if (stopping.get() || !NoticeStore.remembered(this)) return;
                if (cancel.isCancelled() || filter != NoticeStore.filter(this)) continue;
                requestStart=android.os.SystemClock.elapsedRealtime();
                backoffMs = 2000L;
                JSONObject reply = new JSONObject(rawReply);
                SystemPush.response(this,reply,pullBody);
                handshake = false;
                NoticeStore.markPollOk();
                String epoch = reply.optString("epoch", "");
                NoticeStore.syncEpoch(this, epoch);

                NoticeChannels.PermissionSnapshot afterPullPerm = NoticeChannels.checkPermissions(this);
                if (afterPullPerm.canPostTasks) {
                    String statusLine = viaSignal?"外网提醒已连接 · 仅收会话标识和任务状态":"电脑直连正常 · 等待任务通知";
                    NoticeStore.updateRuntime(true, NoticeStore.STATE_CONNECTED, statusLine, "");
                    updateOngoingText(statusLine);
                } else {
                    String warn = "系统通知已关闭，消息暂存在电脑端";
                    NoticeStore.updateRuntime(true, NoticeStore.STATE_PERMISSION_NEEDED, warn, afterPullPerm.blockReason());
                    updateOngoingText(warn);
                }

                JSONArray notices = reply.optJSONArray("notices");
                if (notices != null && notices.length() > 0 && !stopping.get()) {
                    List<String> ackIds = new ArrayList<>();
                    List<NoticeTransport.BlockedItem> blocked = new ArrayList<>();
                    for (int i = 0; i < notices.length(); i++) {
                        if (stopping.get() || cancel.isCancelled() || !NoticeStore.remembered(this)) break;
                        JSONObject item = notices.optJSONObject(i);
                        if (item == null) continue;
                        String nid = item.optString("id", "");
                        if (nid.isEmpty()) continue;
                        NoticeChannels.PostResult res = NoticeDelivery.post(this,epoch,item,viaSignal,
                                viaSignal?"外网提醒":"局域网或 HTTPS 直连");
                        if (res.posted) ackIds.add(nid);
                        else blocked.add(new NoticeTransport.BlockedItem(nid,res.blockReason));
                    }
                    if (!ackIds.isEmpty() || !blocked.isEmpty()) {
                        NoticeChannels.PermissionSnapshot ackPerm = NoticeChannels.checkPermissions(this);
                        String ackBody = NoticeTransport.ackJsonPayload(ackIds, blocked, ackPerm.canPostTasks);
                        String ackAddr = usedEndpoint[0];
                        if(viaSignal && (!ackIds.isEmpty() || reply.optBoolean("blockedAck",false))) {
                            remote.exchange(net,"ack",new JSONObject(ackBody),guard);
                        } else if (ackAddr != null && net.equals(requireDirectNetwork()) && !cancel.isCancelled()) {
                            NoticeTransport.post(
                                    url -> net.openConnection(url, Proxy.NO_PROXY),
                                    ackAddr, pin, NoticeTransport.PATH_ACK, ackBody, token, 6000, cancel);
                        }
                    }
                }
            } catch (NoticeTransport.AuthRevoked revoked) {
                NoticeStore.clearAllForUnpair(this, NoticeStore.STATE_REVOKED,
                        "电脑已撤销本手机授权，通知接收已停止且历史记录已清除。");
                stopSelfSafely();
                return;
            } catch (NoticeTransport.RateLimited limited) {
                if (stopping.get()) return;
                NoticeStore.updateRuntime(true, NoticeStore.STATE_RECONNECTING,
                        limited.getMessage(), "rate_limited");
                requestStart=0;
                sleepInterruptible(limited.retryAfterSeconds * 1000L, false);
            } catch (VpnOrOfflineException netErr) {
                closeStatus();
                if (stopping.get()) return;
                handshake = true;
                String st = netErr.isVpn ? NoticeStore.STATE_VPN_BLOCKED : NoticeStore.STATE_RECONNECTING;
                String text = netErr.getMessage();
                NoticeStore.updateRuntime(true, st, text, netErr.isVpn ? "vpn_active" : "offline");
                updateOngoingText(text);
                sleepInterruptible(backoffMs, true);
                backoffMs = Math.min(backoffMs * 2L, 15000L);
            } catch (Exception err) {
                boolean lostSignal=remote!=null;
                closeStatus();
                if (stopping.get()) return;
                handshake = true;
                if (cancel.isCancelled()) continue;
                // On the same Wi-Fi the PC may now be directly reachable again.
                // Never stick to a failing mailbox for the whole preference lifetime.
                if(lostSignal)recovery.reset();
                String text = "暂未连上已配对电脑（断网暂存，恢复直连后自动补发）";
                NoticeStore.updateRuntime(true, NoticeStore.STATE_RECONNECTING, text,
                        "waiting_for_route");
                updateOngoingText(text);
                sleepInterruptible(NoticeRecovery.retryDelay(backoffMs), true);
                backoffMs = Math.min(backoffMs * 2L, 15000L);
            } finally {
                waitingForReply=false;
                activeCancel = null;
                if(cancel.isCancelled()) {closeStatus();handshake=true;}
            }
        }
    }

    private void sleepInterruptible(long ms, boolean wakeOnChange) {
        requestStart=0;
        long deadline = android.os.SystemClock.elapsedRealtime() + Math.max(200L, ms);
        synchronized (wakeLock) {
            while (!stopping.get()) {
                if(wakeOnChange && activeCancel!=null && activeCancel.isCancelled())return;
                long remain = deadline - android.os.SystemClock.elapsedRealtime();
                if (remain <= 0L) break;
                try {
                    wakeLock.wait(remain);
                    if (wakeOnChange) return;
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    private void shutdownNow(String finalState, String finalDetail, String error) {
        stopping.set(true);
        unregisterNetworkWatches();
        wakeWorker(true);
        NoticeStore.updateRuntime(false, finalState, finalDetail, error);
        stopSelfSafely();
    }

    private void stopSelfSafely() {
        stopping.set(true);
        unregisterNetworkWatches();
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (RuntimeException ignored) {}
        stopSelf();
    }

    @Override
    public void onDestroy() {
        monitor.removeCallbacks(checkProgress);
        monitor.removeCallbacks(backgroundCheck);
        if(signalsRegistered)try{unregisterReceiver(powerChange);}catch(RuntimeException ignored){}
        NoticeStore.observePreferences(this,onPrefs,false);
        stopping.set(true);
        unregisterNetworkWatches();
        wakeWorker(true);
        if (NoticeStore.isRunning()) {
            NoticeStore.updateRuntime(false, NoticeStore.STATE_STOPPED,
                    "任务通知接收服务已停止，当前不会接收新通知。", "");
        }
        super.onDestroy();
    }
}
